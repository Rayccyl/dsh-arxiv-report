/** Authoritative child-tool observation for one arXiv digest review workflow. */

import type { Context } from '@deepseek-ai/cordis'
import type { ArxivPaper } from '@deepseek-ai/dsh-arxiv-digest'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { WorkflowAgentInfo, WorkflowRunId, WorkflowRunInfo } from '@deepseek-ai/dsh-workflow'
import {
  parseArxivDigestEvidenceAttempt,
  parseArxivDigestSourceAttempt,
} from './artifact.ts'
import type {
  ArxivDigestEvidenceAttempt,
  ArxivDigestSourceAttempt,
} from './artifact.ts'
import type { ArxivDigestObservedAttempts } from './builder.ts'

/** Prefix carried by review-child labels. */
export const ARXIV_DIGEST_CHILD_LABEL_PREFIX = 'arxiv:'
/** Fixed label of the workflow child that selects candidates before review fan-out. */
export const ARXIV_DIGEST_SELECTOR_LABEL = 'arxiv:selector'

interface PendingToolResult {
  readonly exec: Readonly<ToolExecution>
  readonly result: Readonly<ToolExecutionResult>
}

interface ReviewChildStart {
  readonly paper: string
  readonly agent: WorkflowAgentInfo
}

/** Observation options for the workflow variants that use this helper. */
export interface ArxivDigestWorkflowObservationOptions {
  /** Require the initial selector child and selector-offset sequence numbers. */
  readonly selectorRequired?: boolean
}

/** Live observation handle for one not-yet-bound or active workflow run. */
export interface ArxivDigestWorkflowObservation {
  /** Bind the listeners to the run returned by `workflowEngine.start()`. */
  bind(runId: WorkflowRunId): void
  /** Return observed attempts after validating selector and review-child execution. */
  finish(selectedPapers: readonly ArxivPaper[]): Readonly<Record<string, ArxivDigestObservedAttempts>>
  /** Remove both operation-local event listeners. */
  dispose(): void
}

function paperKey(paper: Pick<ArxivPaper, 'arxivId' | 'version'>): string {
  return `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`
}

function record(value: unknown, description: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${description} must be an object`)
  }
  return value as Readonly<Record<string, unknown>>
}

function toolPaperKey(value: unknown): string {
  const args = record(value, 'observed arXiv tool arguments')
  if (typeof args['arxivId'] !== 'string' || args['arxivId'].length === 0) {
    throw new Error('observed arXiv tool arguments require a non-empty arxivId')
  }
  const version = args['version']
  if (version !== undefined && (!Number.isInteger(version) || (version as number) <= 0)) {
    throw new Error('observed arXiv tool arguments version must be a positive integer')
  }
  return `${args['arxivId']}${version === undefined ? '' : `v${String(version)}`}`
}

function failureCode(result: Extract<ToolExecutionResult, { isError: true }>): string {
  return result.error.info?.code ?? 'TOOL_FAILURE'
}

function sourceAttempt(result: Readonly<ToolExecutionResult>): ArxivDigestSourceAttempt {
  if (result.isError) {
    return parseArxivDigestSourceAttempt({
      state: 'failed',
      errorCode: failureCode(result),
      errorMessage: result.error.message,
    })
  }
  const value = record(result.value, 'arxiv_digest_source result')
  if (!Array.isArray(value['files'])) throw new Error('arxiv_digest_source result files must be an array')
  const files = value['files'].map((candidate) => {
    const file = record(candidate, 'arxiv_digest_source result file')
    return { path: file['path'], byteLength: file['byteLength'] }
  })
  return parseArxivDigestSourceAttempt({ ...value, files, state: 'retrieved' })
}

function evidenceAttempt(result: Readonly<ToolExecutionResult>): ArxivDigestEvidenceAttempt {
  if (result.isError) {
    return parseArxivDigestEvidenceAttempt({
      state: 'failed',
      errorCode: failureCode(result),
      errorMessage: result.error.message,
    })
  }
  return parseArxivDigestEvidenceAttempt({
    ...record(result.value, 'arxiv_digest_verify_evidence result'),
    state: 'completed',
  })
}

/**
 * Observe authoritative source and external-evidence tool results for one review workflow.
 * Install this before starting the workflow so synchronous start events cannot be missed.
 * @param ctx - Context emitting workflow lifecycle and final tool-result events.
 * @param candidates - Every discovery candidate available to the selector.
 * @param options - Whether this workflow includes the selector phase.
 * @returns A handle that binds to the returned workflow run and snapshots attempts.
 */
export function observeArxivDigestWorkflow(
  ctx: Context,
  candidates: readonly ArxivPaper[],
  options: ArxivDigestWorkflowObservationOptions = {},
): ArxivDigestWorkflowObservation {
  const selectorRequired = options.selectorRequired ?? true
  const candidateKeys = new Set(candidates.map(paperKey))
  if (candidateKeys.size !== candidates.length) throw new Error('arXiv digest discovery contains duplicate paper ids or versions')
  const attempts = new Map<string, { sourceAttempts: ArxivDigestSourceAttempt[]; evidenceAttempts: ArxivDigestEvidenceAttempt[] }>(
    candidates.map(paper => [paperKey(paper), { sourceAttempts: [], evidenceAttempts: [] }] as const),
  )
  const starts: { info: WorkflowRunInfo; agent: WorkflowAgentInfo }[] = []
  const childPapers = new Map<string, string>()
  const reviewChildren = new Map<string, ReviewChildStart>()
  const pendingResults = new Map<string, PendingToolResult[]>()
  let selectorChildId: string | undefined
  let runId: WorkflowRunId | undefined
  let failure: Error | undefined
  let disposed = false

  const fail = (error: unknown): void => {
    if (failure !== undefined) return
    failure = error instanceof Error ? error : new Error(String(error))
  }

  const acceptToolResult = (paper: string, pending: PendingToolResult): void => {
    try {
      const calledPaper = toolPaperKey(pending.exec.arguments)
      if (calledPaper !== paper) {
        throw new Error(`review child for ${paper} called ${pending.exec.name} for ${calledPaper}`)
      }
      const target = attempts.get(paper)
      if (target === undefined) throw new Error(`observed tool result for unselected paper ${paper}`)
      if (pending.exec.name === 'arxiv_digest_source') target.sourceAttempts.push(sourceAttempt(pending.result))
      else target.evidenceAttempts.push(evidenceAttempt(pending.result))
    } catch (error: unknown) {
      fail(error)
    }
  }

  const acceptStart = (agent: WorkflowAgentInfo): void => {
    try {
      if (agent.label === ARXIV_DIGEST_SELECTOR_LABEL) {
        if (agent.seq !== 1) throw new Error(`arXiv digest selector has sequence ${agent.seq}, expected 1`)
        if (selectorChildId !== undefined) throw new Error('arXiv digest review started duplicate selector child')
        if (childPapers.has(agent.childId)) throw new Error(`arXiv digest review reused child id ${agent.childId}`)
        if ((pendingResults.get(agent.childId)?.length ?? 0) > 0) {
          throw new Error('arXiv digest selector called a review evidence tool')
        }
        selectorChildId = agent.childId
        return
      }
      if (!agent.label.startsWith(ARXIV_DIGEST_CHILD_LABEL_PREFIX)) {
        throw new Error(`arXiv digest review child ${agent.seq} has unexpected label ${agent.label}`)
      }
      const paper = agent.label.slice(ARXIV_DIGEST_CHILD_LABEL_PREFIX.length)
      if (!candidateKeys.has(paper)) throw new Error(`arXiv digest review child references undiscovered paper ${paper}`)
      if (reviewChildren.has(paper)) throw new Error(`arXiv digest review started duplicate child for ${paper}`)
      if (childPapers.has(agent.childId) || agent.childId === selectorChildId) {
        throw new Error(`arXiv digest review reused child id ${agent.childId}`)
      }
      reviewChildren.set(paper, { paper, agent })
      childPapers.set(agent.childId, paper)
      for (const pending of pendingResults.get(agent.childId) ?? []) acceptToolResult(paper, pending)
      pendingResults.delete(agent.childId)
    } catch (error: unknown) {
      fail(error)
    }
  }

  const offStart = ctx.on('workflow/agent-start', (info, agent) => {
    if (runId === undefined) {
      starts.push({ info, agent })
      return
    }
    if (info.id === runId) acceptStart(agent)
  })
  const offResult = ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'arxiv_digest_source' && exec.name !== 'arxiv_digest_verify_evidence') return
    const childId = exec.agent?.session.header.id
    if (childId === undefined) return
    const paper = childPapers.get(childId)
    if (paper !== undefined) {
      acceptToolResult(paper, { exec, result })
      return
    }
    const buffered = pendingResults.get(childId) ?? []
    buffered.push({ exec, result })
    pendingResults.set(childId, buffered)
  })

  return {
    bind(id) {
      if (runId !== undefined) throw new Error('arXiv digest workflow observation is already bound')
      runId = id
      for (const start of starts) if (start.info.id === id) acceptStart(start.agent)
      starts.length = 0
    },
    finish(selectedPapers) {
      if (runId === undefined) throw new Error('arXiv digest workflow observation was not bound')
      if (failure !== undefined) throw failure
      if (selectorRequired && selectorChildId === undefined) throw new Error('arXiv digest workflow did not start a selector child')
      const selectedKeys = selectedPapers.map(paperKey)
      const uniqueSelectedKeys = new Set(selectedKeys)
      if (uniqueSelectedKeys.size !== selectedKeys.length) throw new Error('arXiv digest selector selected duplicate papers')
      for (const key of selectedKeys) {
        if (!candidateKeys.has(key)) throw new Error(`arXiv digest selector selected undiscovered paper ${key}`)
      }
      if (reviewChildren.size !== selectedPapers.length) {
        throw new Error('arXiv digest review children do not match selector output')
      }
      for (const [index, paper] of selectedPapers.entries()) {
        const key = paperKey(paper)
        const reviewChild = reviewChildren.get(key)
        if (reviewChild === undefined) throw new Error(`arXiv digest selector did not start review child for ${key}`)
        const expectedSeq = index + (selectorRequired ? 2 : 1)
        if (reviewChild.agent.seq !== expectedSeq) {
          throw new Error(`arXiv digest review child ${key} has sequence ${reviewChild.agent.seq}, expected ${expectedSeq}`)
        }
      }
      if (pendingResults.size > 0) throw new Error('arXiv digest workflow emitted an unassigned review evidence result')
      return Object.fromEntries(selectedPapers.map((paper) => {
        const key = paperKey(paper)
        const value = attempts.get(key)
        if (value === undefined) throw new Error(`observed attempts missing selected paper ${key}`)
        return [key, { sourceAttempts: [...value.sourceAttempts], evidenceAttempts: [...value.evidenceAttempts] }]
      }))
    },
    dispose() {
      if (disposed) return
      disposed = true
      offResult()
      offStart()
    },
  }
}
