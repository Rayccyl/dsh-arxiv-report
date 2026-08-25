/** Weekly, report-only scheduler Consumer for arXiv digest review workflows. */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-loop'
import { SessionId } from '@deepseek-ai/dsh-session'
import { runArxivDigestReview, validateArxivDigestRunId } from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import {
  ClarificationMailAppAdapter,
  correlateClarificationReply,
  interpretAndRecordClarificationReply,
  markClarificationCaseAnswered,
  markClarificationCaseError,
  markClarificationCaseSent,
  markClarificationCaseUnknown,
  recordClarificationInterpretationError,
  recordClarificationPollDiagnostic,
  resolveClarificationConfig,
  synchronizeClarificationCasesFromQualityInput,
  updateClarificationFile,
  type ClarificationCase,
  type ClarificationConfig,
  type ClarificationFile,
  type ResolvedClarificationConfig,
} from '@deepseek-ai/dsh-arxiv-digest-clarification'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-workflow'
import { ClarificationConfigSchema } from '@deepseek-ai/dsh-arxiv-digest-clarification'
import { arxivDigestSchedulerWeekDirectory, parseArxivDigestSchedulerJob, previousCompleteUtcWeek, type ArxivDigestSchedulerJob, type ArxivDigestWeekRange } from './domain.ts'
import {
  acquireArxivDigestSchedulerLease,
  loadOrCreateArxivDigestSchedulerJob,
  transitionStoredArxivDigestSchedulerJob,
  type ArxivDigestSchedulerLease,
} from './store.ts'

export * from './domain.ts'
export * from './store.ts'

/** Cordis plugin name. */
export const name = 'arxiv-digest-scheduler'
/** Services used to create isolated workflow parents and persist scheduler and clarification state. */
export const inject = ['agentLoop', 'fs', 'sandboxPolicy', 'arxivDigest', 'workflowEngine', 'subprocess']
/** Poll cadence used by an enabled scheduler unless deployment config replaces it. */
export const DEFAULT_CHECK_INTERVAL_MS = 60_000
/** Cross-process lock lease duration used by an enabled scheduler unless deployment config replaces it. */
export const DEFAULT_LOCK_LEASE_MS = 900_000
/** Review admission bound used by an enabled scheduler unless deployment config replaces it. */
export const DEFAULT_MAX_REVIEW_PAPERS = 8
/** P5-B supported-source link cap used by an enabled scheduler unless deployment config replaces it. */
export const DEFAULT_MAX_P5_EVIDENCE_LINKS = 20
/** Default configured executable for the preferred PDF renderer. */
export const DEFAULT_XELATEX_COMMAND = 'xelatex'
/** Default configured executable for the Markdown PDF fallback. */
export const DEFAULT_PANDOC_COMMAND = 'pandoc'
/** Default maximum time for one PDF renderer sequence. */
export const DEFAULT_RENDER_TIMEOUT_MS = 120_000
/** Default subprocess TERM-to-KILL grace for PDF rendering. */
export const DEFAULT_RENDER_GRACE_MS = 5_000
/** Default retained output cap per PDF renderer stream. */
export const DEFAULT_RENDER_OUTPUT_MAX_BYTES = 65_536
/** Default accepted PDF byte cap. */
export const DEFAULT_MAX_RENDERED_PDF_BYTES = 50_000_000

/** Deployment-owned schedule, workspace, query, locking, and child-agent settings. */
export interface Config {
  /** Starts polling for the most recently completed UTC week. Disabled is the safe unconfigured default. */
  enabled?: boolean
  /** Workspace that owns reports, durable job state, and lock documents. */
  workspace?: string
  /** At least one non-empty search term or category is required when enabled. */
  queries?: string[]
  /** At least one non-empty category or search term is required when enabled. */
  categories?: string[]
  /** Poll interval used to notice a newly completed UTC week. */
  checkIntervalMs?: number
  /** Lease length renewed while a review or clarification reconciliation is active; it fences other scheduler processes. */
  lockLeaseMs?: number
  /** Maximum papers admitted after workflow selection. */
  maxReviewPapers?: number
  /** Maximum source and supported project links P5-B inspects for one paper. */
  maxP5EvidenceLinks?: number
  /** Configured XeLaTeX executable name or absolute path. */
  xelatexCommand?: string
  /** Configured Pandoc executable name or absolute path. */
  pandocCommand?: string
  /** Maximum time for one PDF renderer lookup/version/render sequence. */
  renderTimeoutMs?: number
  /** TERM-to-KILL grace passed to PDF renderer subprocesses. */
  renderGraceMs?: number
  /** Retained byte cap for each PDF renderer output stream. */
  renderOutputMaxBytes?: number
  /** Inclusive byte cap accepted for one rendered PDF. */
  maxRenderedPdfBytes?: number
  /** Provider/model route for the isolated review workflow parent and its child agents. */
  agent?: AgentOptions
  /** Explicit opt-in for fixed-template clarification mail and bounded reply interpretation. */
  clarification?: ClarificationConfig
}

/** Scheduler config schema. */
export const Config: z<Config> = z.object({
  enabled: z.boolean().default(false),
  workspace: z.string().default(''),
  queries: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  checkIntervalMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_CHECK_INTERVAL_MS),
  lockLeaseMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_LOCK_LEASE_MS),
  maxReviewPapers: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_REVIEW_PAPERS),
  maxP5EvidenceLinks: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_P5_EVIDENCE_LINKS),
  xelatexCommand: z.string().min(1).default(DEFAULT_XELATEX_COMMAND),
  pandocCommand: z.string().min(1).default(DEFAULT_PANDOC_COMMAND),
  renderTimeoutMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_RENDER_TIMEOUT_MS),
  renderGraceMs: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_RENDER_GRACE_MS),
  renderOutputMaxBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_RENDER_OUTPUT_MAX_BYTES),
  maxRenderedPdfBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_RENDERED_PDF_BYTES),
  // Preserve omission so the deployment's agent-default route remains authoritative.
  agent: z.object({
    provider: z.string(),
    model: z.string(),
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  }).default(undefined as unknown as { provider: string; model: string; maxTokens: number }),
  clarification: ClarificationConfigSchema.default({ enabled: false }),
})

type ResolvedConfig = Required<Omit<Config, 'agent' | 'clarification'>> & {
  readonly agent: AgentOptions
  readonly clarification: ResolvedClarificationConfig
}

interface CompletedClarificationRun {
  readonly range: ArxivDigestWeekRange
  readonly runId: string
  readonly runDirectory: string
}

/** Install a poller that produces at most one report-only workflow for each completed UTC week.
 * @param ctx - Plugin context that owns lifecycle, agent, filesystem, and workflow services.
 * @param config - Deployment-owned weekly schedule and review settings.
 * @returns Nothing; the poller is registered as a managed Cordis effect when enabled.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = validateConfig({
    enabled: config.enabled ?? false,
    workspace: config.workspace ?? '',
    queries: config.queries ?? [],
    categories: config.categories ?? [],
    checkIntervalMs: config.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS,
    lockLeaseMs: config.lockLeaseMs ?? DEFAULT_LOCK_LEASE_MS,
    maxReviewPapers: config.maxReviewPapers ?? DEFAULT_MAX_REVIEW_PAPERS,
    maxP5EvidenceLinks: config.maxP5EvidenceLinks ?? DEFAULT_MAX_P5_EVIDENCE_LINKS,
    xelatexCommand: config.xelatexCommand ?? DEFAULT_XELATEX_COMMAND,
    pandocCommand: config.pandocCommand ?? DEFAULT_PANDOC_COMMAND,
    renderTimeoutMs: config.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS,
    renderGraceMs: config.renderGraceMs ?? DEFAULT_RENDER_GRACE_MS,
    renderOutputMaxBytes: config.renderOutputMaxBytes ?? DEFAULT_RENDER_OUTPUT_MAX_BYTES,
    maxRenderedPdfBytes: config.maxRenderedPdfBytes ?? DEFAULT_MAX_RENDERED_PDF_BYTES,
    agent: config.agent ?? {},
    clarification: resolveClarificationConfig(config.clarification ?? { enabled: false }),
  })
  if (!resolved.enabled) return
  ctx.effect(() => {
    const stopping = new AbortController()
    let active: Promise<void> | undefined
    let queued = false
    const drive = (): void => {
      if (queued || stopping.signal.aborted) return
      queued = true
      active = runScheduledWeek(ctx, resolved, stopping.signal)
        .catch((error: unknown) => { console.error('SCHEDULER DEBUG:', error); ctx.logger.warn(`arXiv digest scheduler: ${error instanceof Error ? error.message : String(error)}`) })
        .finally(() => { queued = false })
    }
    drive()
    const interval = setInterval(drive, resolved.checkIntervalMs)
    return async () => {
      clearInterval(interval)
      stopping.abort(new Error('arXiv digest scheduler disposed'))
      await active
    }
  }, 'arxiv-digest-scheduler.lifecycle()')
}

async function runScheduledWeek(ctx: Context, config: ResolvedConfig, signal: AbortSignal): Promise<void> {
  const range = previousCompleteUtcWeek(new Date())
  const handle = await ctx.agentLoop.createAgent(ctx, {
    sessionId: SessionId(`arxiv-digest-scheduler-${randomUUID()}`),
    agentOptions: config.agent,
    meta: { cwd: config.workspace },
    signal,
  })
  const policy = ctx.sandboxPolicy.resolve({ session: handle.agent.session })
  try {
    const now = new Date().toISOString()
    const job = await loadOrCreateArxivDigestSchedulerJob(ctx, config.workspace, policy, range, now, signal)
    const lease = await acquireArxivDigestSchedulerLease(
      ctx, config.workspace, policy, range, handle.agent.id, config.lockLeaseMs, new Date(), signal,
    )
    if (lease !== undefined) await runExclusiveWeek(ctx, config, handle, policy, range, job, lease, signal)
  } finally {
    await handle.dispose()
  }
  if (config.clarification.enabled && !signal.aborted) {
    await reconcileHistoricalClarificationRuns(ctx, config, policy, range, signal)
  }
}

async function runExclusiveWeek(
  ctx: Context,
  config: ResolvedConfig,
  handle: AgentHandle,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>,
  range: ArxivDigestWeekRange,
  initial: ArxivDigestSchedulerJob,
  lease: ArxivDigestSchedulerLease,
  outerSignal: AbortSignal,
): Promise<void> {
  let current = initial
  let renewTimer: ReturnType<typeof setInterval> | undefined
  const abort = new AbortController()
  const cancelParent = (): void => { abort.abort(outerSignal.reason); handle.agent.cancel({ kind: 'disposed' }) }
  outerSignal.addEventListener('abort', cancelParent, { once: true })
  try {
    renewTimer = renewLease(ctx, lease, config.lockLeaseMs, cancelParent)
    if (current.status === 'completed') {
      await reconcileCompletedRun(ctx, config, policy, range, current.runId as string, abort.signal)
      return
    }
    if (current.status === 'failed') return
    if (current.status === 'running') {
      current = await transitionStoredArxivDigestSchedulerJob(ctx, config.workspace, policy, range, 'failed', new Date().toISOString(), { error: 'previous scheduler lease expired before completion' }, abort.signal)
      return
    }
    if (current.status === 'cancelled') current = await transitionStoredArxivDigestSchedulerJob(ctx, config.workspace, policy, range, 'pending', new Date().toISOString(), {}, abort.signal)
    current = await transitionStoredArxivDigestSchedulerJob(ctx, config.workspace, policy, range, 'running', new Date().toISOString(), {}, abort.signal)
    const result = await handle.agent.runMaintenance(async (maintenanceSignal) => {
      const linked = AbortSignal.any([abort.signal, maintenanceSignal])
      return await runArxivDigestReview(ctx, {
        parent: handle.agent,
        request: { startDate: range.startDate, endDate: range.endDate, queries: config.queries, categories: config.categories },
        maxReviewPapers: config.maxReviewPapers,
        maxP5EvidenceLinks: config.maxP5EvidenceLinks,
        renderConfig: {
          xelatexCommand: config.xelatexCommand,
          pandocCommand: config.pandocCommand,
          timeoutMs: config.renderTimeoutMs,
          graceMs: config.renderGraceMs,
          outputMaxBytes: config.renderOutputMaxBytes,
          maxPdfBytes: config.maxRenderedPdfBytes,
        },
        signal: linked,
      })
    })
    current = await transitionStoredArxivDigestSchedulerJob(ctx, config.workspace, policy, range, 'completed', new Date().toISOString(), { runId: result.runId }, abort.signal)
    await reconcileCompletedRun(ctx, config, policy, range, current.runId as string, abort.signal)
  } catch (error) {
    if (current.status === 'running') {
      const status = abort.signal.aborted || outerSignal.aborted ? 'cancelled' : 'failed'
      const details = status === 'failed' ? { error: error instanceof Error ? error.message : String(error) } : {}
      try {
        await transitionStoredArxivDigestSchedulerJob(
          ctx, config.workspace, policy, range, status, new Date().toISOString(), details, new AbortController().signal,
        )
      } catch (transitionError) {
        ctx.logger.warn(`arXiv digest scheduler: unable to record ${status}: ${transitionError instanceof Error ? transitionError.message : String(transitionError)}`)
      }
    }
    if (!abort.signal.aborted && !outerSignal.aborted) throw error
  } finally {
    if (renewTimer !== undefined) clearInterval(renewTimer)
    outerSignal.removeEventListener('abort', cancelParent)
    lease.release()
  }
}

async function reconcileHistoricalClarificationRuns(
  ctx: Context,
  config: ResolvedConfig,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>,
  currentRange: ArxivDigestWeekRange,
  outerSignal: AbortSignal,
): Promise<void> {
  for (const run of await completedClarificationRuns(ctx, config.workspace, outerSignal)) {
    if (sameRange(run.range, currentRange)) continue
    if (outerSignal.aborted) return
    const lease = await acquireArxivDigestSchedulerLease(
      ctx, config.workspace, policy, run.range, `arxiv-digest-clarification-${randomUUID()}`, config.lockLeaseMs, new Date(), outerSignal,
    )
    if (lease === undefined) continue
    const abort = new AbortController()
    const cancel = (): void => { abort.abort(outerSignal.reason) }
    outerSignal.addEventListener('abort', cancel, { once: true })
    const renewTimer = renewLease(ctx, lease, config.lockLeaseMs, cancel)
    try {
      await reconcileClarificationRun(ctx, config, policy, run.runDirectory, abort.signal)
    } finally {
      clearInterval(renewTimer)
      outerSignal.removeEventListener('abort', cancel)
      lease.release()
    }
  }
}

async function reconcileCompletedRun(
  ctx: Context,
  config: ResolvedConfig,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>,
  range: ArxivDigestWeekRange,
  runId: string,
  signal: AbortSignal,
): Promise<void> {
  if (!config.clarification.enabled) return
  validateArxivDigestRunId(runId)
  await reconcileClarificationRun(ctx, config, policy, join(config.workspace, arxivDigestSchedulerWeekDirectory(range), runId), signal)
}

async function reconcileClarificationRun(
  ctx: Context,
  config: ResolvedConfig,
  policy: ReturnType<Context['sandboxPolicy']['resolve']>,
  runDirectory: string,
  signal: AbortSignal,
): Promise<void> {
  if (!config.clarification.enabled) return
  const clarification = config.clarification
  const mail = new ClarificationMailAppAdapter()
  let file = await synchronizeClarificationCasesFromQualityInput(ctx, runDirectory, policy, new Date().toISOString(), signal)
  let inboxSucceeded = false
  try {
    const messages = await mail.readInbox(clarification.allowedReplySender, signal)
    inboxSucceeded = true
    for (const caseRecord of file.cases) {
      if (caseRecord.status !== 'sent') continue
      const reply = correlateClarificationReply(caseRecord, messages, clarification.allowedReplySender)
      if (reply === undefined) continue
      file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => replaceClarificationCase(
        current,
        caseRecord.caseId,
        value => markClarificationCaseAnswered(value, reply),
      ))
    }
  } catch (error: unknown) {
    file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => recordClarificationPollDiagnostic(
      current,
      new Date().toISOString(),
      clarificationDiagnostic(error),
    ))
  }

  let interpretationHandle: AgentHandle | undefined
  try {
    for (const caseRecord of file.cases) {
      if (caseRecord.status !== 'answered' || caseRecord.interpretation !== undefined || caseRecord.interpretationError !== undefined) continue
      const latest = requireClarificationCase(file, caseRecord.caseId)
      let interpreted: ClarificationCase
      try {
        if (interpretationHandle === undefined) {
          interpretationHandle = await ctx.agentLoop.createAgent(ctx, {
            sessionId: SessionId(`arxiv-digest-clarification-${randomUUID()}`),
            agentOptions: clarification.interpretationAgent,
            meta: { cwd: runDirectory },
            signal,
          })
        }
        const handle = interpretationHandle
        interpreted = await handle.agent.runMaintenance(async maintenanceSignal => await interpretAndRecordClarificationReply({
          caseRecord: latest,
          parent: handle.agent,
          interpretationAgent: clarification.interpretationAgent,
          workflow: ctx.workflowEngine,
          signal: AbortSignal.any([signal, maintenanceSignal]),
        }))
      } catch (_error: unknown) {
        interpreted = recordClarificationInterpretationError(latest, 'WORKFLOW_FAILED: structured interpretation parent could not start')
      }
      file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => replaceClarificationCase(
        current,
        caseRecord.caseId,
        () => interpreted,
      ))
    }
  } finally {
    if (interpretationHandle !== undefined) await interpretationHandle.dispose()
  }

  if (inboxSucceeded) {
    const now = Date.now()
    for (const caseRecord of file.cases) {
      if (caseRecord.status !== 'sent' || caseRecord.deadlineAt === undefined || Date.parse(caseRecord.deadlineAt) > now) continue
      file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => replaceClarificationCase(
        current,
        caseRecord.caseId,
        value => markClarificationCaseUnknown(value),
      ))
    }
  }

  for (const caseRecord of file.cases) {
    if (caseRecord.status !== 'queued') continue
    try {
      const receipt = await mail.send(caseRecord, clarification.recipient, signal)
      file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => replaceClarificationCase(
        current,
        caseRecord.caseId,
        value => markClarificationCaseSent(value, receipt.sentAt, receipt.deadlineAt),
      ))
    } catch (error: unknown) {
      file = await updateClarificationFile(ctx, runDirectory, policy, signal, current => replaceClarificationCase(
        current,
        caseRecord.caseId,
        value => markClarificationCaseError(value, clarificationDiagnostic(error)),
      ))
    }
  }
}

async function completedClarificationRuns(
  ctx: Context,
  workspace: string,
  signal: AbortSignal,
): Promise<readonly CompletedClarificationRun[]> {
  const archive = await ctx.fs.resolve('arxiv-digests', { cwd: workspace, signal })
  const archiveInfo = await ctx.fs.stat(archive, signal)
  if (archiveInfo === undefined) return []
  if (archiveInfo.type !== 'directory') throw new Error('arXiv digest clarification archive root is not a directory')
  const runs: CompletedClarificationRun[] = []
  for (const entry of await ctx.fs.listDir(archive, signal)) {
    if (entry.type !== 'directory') continue
    const jobTarget = await ctx.fs.resolve(`arxiv-digests/${entry.name}/scheduler-job.json`, { cwd: workspace, signal })
    const jobInfo = await ctx.fs.stat(jobTarget, signal)
    if (jobInfo === undefined) continue
    if (jobInfo.type !== 'file') throw new Error(`arXiv digest clarification scheduler state is not a regular file: ${entry.name}`)
    const job = parseArxivDigestSchedulerJob(await ctx.fs.readText(jobTarget, signal))
    if (arxivDigestSchedulerWeekDirectory(job.dateRange) !== `arxiv-digests/${entry.name}`) {
      throw new Error(`arXiv digest clarification scheduler state range does not match archive directory: ${entry.name}`)
    }
    if (job.status !== 'completed' || job.runId === undefined) continue
    const runId = validateArxivDigestRunId(job.runId)
    runs.push({ range: job.dateRange, runId, runDirectory: join(workspace, arxivDigestSchedulerWeekDirectory(job.dateRange), runId) })
  }
  return runs.sort((left, right) => {
    const rangeOrder = left.range.startDate.localeCompare(right.range.startDate) || left.range.endDate.localeCompare(right.range.endDate)
    return rangeOrder === 0 ? left.runId.localeCompare(right.runId) : rangeOrder
  })
}

function renewLease(
  ctx: Context,
  lease: ArxivDigestSchedulerLease,
  leaseMs: number,
  cancel: () => void,
): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void lease.renew(new Date()).then((renewed) => {
      if (!renewed) cancel()
    }).catch((error: unknown) => {
      ctx.logger.warn(`arXiv digest scheduler: lock renewal failed: ${error instanceof Error ? error.message : String(error)}`)
      cancel()
    })
  }, Math.max(1, Math.floor(leaseMs / 2)))
}

function replaceClarificationCase(
  file: ClarificationFile,
  caseId: ClarificationCase['caseId'],
  update: (caseRecord: ClarificationCase) => ClarificationCase,
): ClarificationFile {
  let found = false
  const cases = file.cases.map((caseRecord) => {
    if (caseRecord.caseId !== caseId) return caseRecord
    found = true
    return update(caseRecord)
  })
  if (!found) throw new Error(`arXiv clarification case is unavailable: ${caseId}`)
  return { ...file, cases }
}

function requireClarificationCase(file: ClarificationFile, caseId: ClarificationCase['caseId']): ClarificationCase {
  const caseRecord = file.cases.find(value => value.caseId === caseId)
  if (caseRecord === undefined) throw new Error(`arXiv clarification case is unavailable: ${caseId}`)
  return caseRecord
}

function clarificationDiagnostic(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sameRange(left: ArxivDigestWeekRange, right: ArxivDigestWeekRange): boolean {
  return left.startDate === right.startDate && left.endDate === right.endDate
}

function validateConfig(config: ResolvedConfig): ResolvedConfig {
  const clarification = resolveClarificationConfig(config.clarification)
  if (!config.enabled) return { ...config, clarification }
  const workspace = config.workspace.trim()
  if (workspace.length === 0) throw new Error('arXiv digest scheduler: workspace is required when enabled')
  const queries = config.queries.map(value => value.trim()).filter(Boolean)
  const categories = config.categories.map(value => value.trim()).filter(Boolean)
  if (queries.length === 0 && categories.length === 0) throw new Error('arXiv digest scheduler: queries or categories must contain at least one non-empty value when enabled')
  if (config.lockLeaseMs <= config.checkIntervalMs) throw new Error('arXiv digest scheduler: lockLeaseMs must exceed checkIntervalMs')
  return { ...config, workspace, queries, categories, clarification }
}
