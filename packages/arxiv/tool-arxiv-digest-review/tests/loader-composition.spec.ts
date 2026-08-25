// Proves the shipped Consumer composes through a real cordis.yml and the real
// worker-thread engine. Only arXiv I/O and child-model execution are fixtures.
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import Include, { applyEntryPatches, entryListSchema, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import * as yaml from 'js-yaml'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-loop'
import ArxivDigestRuntime from '@deepseek-ai/dsh-arxiv-digest'
import DeliveryRuntime from '@deepseek-ai/dsh-delivery'
import type { ArxivDigestProvider, ArxivPaper } from '@deepseek-ai/dsh-arxiv-digest'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import { CallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type {
  SubagentCapabilities,
  SubagentProvider,
  SubagentResult,
  SubagentRun,
  SubagentStartRequest,
} from '@deepseek-ai/dsh-subagent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WebRuntime from '@deepseek-ai/dsh-web'
import WorkerThreadWorkflowEngine from '@deepseek-ai/dsh-workflow-worker-thread'
import * as ToolArxivDigest from '@deepseek-ai/dsh-tool-arxiv-digest'
import * as ToolArxivDigestDelivery from '@deepseek-ai/dsh-tool-arxiv-digest-delivery'
import * as ArxivDigestScheduler from '@deepseek-ai/dsh-arxiv-digest-scheduler'
import { parseArxivDigestEvidence } from '../src/artifact.ts'
import { parseArxivDigestManifest } from '../src/manifest.ts'
import type { ArxivDigestArtifactResult } from '../src/index.ts'
import * as ToolArxivDigestReview from '../src/index.ts'

let root: string | undefined
let context: Context | undefined
let discoveryUnavailable = false
let selectorFailure = false
let schedulerCancellation = false
let schedulerMaintenanceStarted = Promise.withResolvers<undefined>()
let deliveryCalls = 0

// The scheduler runs the *previous complete UTC week* relative to "now".
// These were hard-coded to a fixed week (2026-08-10..16) when the suite was
// written, which breaks once the calendar moves past it. Compute them at
// runtime so the suite passes on any date.
const schedulerRange = ArxivDigestScheduler.previousCompleteUtcWeek(new Date())
const schedulerWeekDirectory = ArxivDigestScheduler.arxivDigestSchedulerWeekDirectory(schedulerRange)

const papers: ArxivPaper[] = [
  {
    arxivId: '2608.00001', version: 2, title: 'Bounded agent workflows', summary: 'A study of bounded agent orchestration.', authors: ['A. Author'],
    submittedAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-02T00:00:00Z', categories: ['cs.AI'],
    primaryCategory: 'cs.AI', absUrl: 'https://arxiv.org/abs/2608.00001', pdfUrl: 'https://arxiv.org/pdf/2608.00001', provenance: [],
  },
  {
    arxivId: '2608.00002', title: 'Unstructured child output', summary: 'A child that does not complete its structured review.', authors: ['B. Author'],
    submittedAt: '2026-08-03T00:00:00Z', updatedAt: '2026-08-03T00:00:00Z', categories: ['cs.LG'],
    absUrl: 'https://arxiv.org/abs/2608.00002', provenance: [],
  },
  {
    arxivId: '2608.00003', title: 'Review cap overflow', summary: 'A paper beyond the deployment review cap.', authors: ['C. Author'],
    submittedAt: '2026-08-04T00:00:00Z', updatedAt: '2026-08-04T00:00:00Z', categories: ['cs.AI'],
    absUrl: 'https://arxiv.org/abs/2608.00003', provenance: [],
  },
]

const discoveryProvider: ArxivDigestProvider = {
  id: 'fixture-arxiv',
  available: () => !discoveryUnavailable,
  async discover(request) {
    const start = request.dateRange.startDate.replaceAll('-', '')
    const end = request.dateRange.endDate.replaceAll('-', '')
    return {
      request,
      queries: [{
        term: request.queries[0] ?? '',
        category: request.categories[0] ?? '',
        searchQuery: `all:"agent workflows" AND cat:cs.AI AND submittedDate:[${start}0000 TO ${end}2359]`,
        dateRange: request.dateRange,
        pageStart: 0,
        pageSize: 100,
        requestedAt: '2026-08-17T00:00:00.000Z',
        returnedCount: papers.length,
        pageFull: false,
      }],
      papers,
      truncated: false,
    }
  },
  async retrieveSource(request) {
    const text = 'The deterministic loader fixture retains no external release URL.'
    return {
      request,
      sourceUrl: `https://export.arxiv.org/e-print/${request.arxivId}${request.version === undefined ? '' : `v${request.version}`}`,
      requestedAt: '2026-08-17T00:00:00.000Z',
      format: 'plain-text',
      compressedBytes: Buffer.byteLength(text),
      decompressedBytes: Buffer.byteLength(text),
      entriesSeen: 0,
      retainedTextBytes: Buffer.byteLength(text),
      retainedAssetBytes: 0,
      assets: [],
      files: [{ path: 'main.tex', text, byteLength: Buffer.byteLength(text) }],
    }
  },
}

const ArxivFixture = {
  name: 'arxiv-digest-loader-fixture',
  inject: ['arxivDigest'],
  apply(ctx: Context): void { ctx.arxivDigest.registerProvider(discoveryProvider) },
}

const completedReview = {
  recommendation: 'include',
  relevance: 'Matches agent workflow research.',
  summary: 'A bounded structured review.',
  sourceStatus: 'not-checked',
  evidenceStatus: 'not-checked',
  evidenceNotes: [],
  caveats: [],
  citations: [{
    source: 'abstract',
    locator: 'https://arxiv.org/abs/2608.00001',
    supports: 'The abstract supports the relevance claim.',
  }],
}

class ReviewChildProvider implements SubagentProvider {
  readonly name = 'review-fixture'
  readonly capabilities: SubagentCapabilities = { outputSchema: true, depthLimit: true, toolFilter: true, persona: true }
  readonly inheritsParentContext = false
  readonly requests: SubagentStartRequest[] = []
  private reviewStarts = 0
  private bothReviewsStarted = Promise.withResolvers<undefined>()

  reset(): void {
    this.requests.length = 0
    this.reviewStarts = 0
    this.bothReviewsStarted = Promise.withResolvers<undefined>()
  }

  async start(request: SubagentStartRequest): Promise<SubagentRun> {
    const startIndex = this.requests.push(request)
    if (startIndex === 1) {
      return {
        id: SessionId(`review-fixture-child-${startIndex}`),
        localAgent: undefined,
        result: selectorFailure
          ? Promise.resolve({ output: [], stopReason: 'error' })
          : Promise.resolve({ output: [], structured: {
            selections: [
              { paperKey: '2608.00001v2', decision: 'include', reason: 'Relevant candidate.', citations: [{ source: 'abstract', locator: 'https://arxiv.org/abs/2608.00001', supports: 'Abstract scope.' }] },
              { paperKey: '2608.00002', decision: 'include', reason: 'Relevant candidate.', citations: [{ source: 'abstract', locator: 'https://arxiv.org/abs/2608.00002', supports: 'Abstract scope.' }] },
              { paperKey: '2608.00003', decision: 'exclude', reason: 'Not selected.', citations: [{ source: 'abstract', locator: 'https://arxiv.org/abs/2608.00003', supports: 'Abstract scope.' }] },
            ],
            selectedPaperKeys: ['2608.00001v2', '2608.00002'],
          }, stopReason: 'completed' }),
        dispose: () => Promise.resolve(),
      }
    }
    const reviewIndex = this.reviewStarts++
    if (this.reviewStarts === 2) this.bothReviewsStarted.resolve(undefined)
    const result = this.bothReviewsStarted.promise.then<SubagentResult>(() => reviewIndex === 0
      ? { output: [], structured: completedReview, stopReason: 'completed' }
      : { output: [], stopReason: 'error' })
    return {
      id: SessionId(`review-fixture-child-${startIndex}`),
      localAgent: undefined,
      result,
      dispose: () => Promise.resolve(),
    }
  }
}

const childProvider = new ReviewChildProvider()
const SchedulerAgentLoopFixture = {
  name: 'scheduler-agent-loop-loader-fixture',
  apply(ctx: Context): void {
    ctx.provide('agentLoop', {
      createAgent: async (_context: Context, options: { readonly sessionId: SessionId }): Promise<AgentHandle> => {
        if (root === undefined) throw new Error('scheduler fixture workspace was not initialized')
        const session = Session.create(options.sessionId, undefined, {
          version: 0,
          id: options.sessionId,
          createdAt: 0,
          cwd: root,
        })
        let maintenanceController: AbortController | undefined
        const agent = {
          id: options.sessionId,
          options: {},
          session,
          cancel: () => { maintenanceController?.abort(new Error('scheduler fixture disposed')) },
          runMaintenance: async <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
            const controller = new AbortController()
            maintenanceController = controller
            if (schedulerCancellation) {
              schedulerMaintenanceStarted.resolve(undefined)
              return await new Promise<T>((_resolve, reject) => {
                controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
              })
            }
            return await operation(controller.signal)
          },
        }
        return { agent: agent as never, dispose: async () => {} }
      },
    } as never)
  },
}
const DeliverySentinelFixture = {
  name: 'scheduler-delivery-sentinel-fixture',
  inject: ['delivery'],
  apply(ctx: Context): void {
    ctx.delivery.registerProvider({
      id: 'scheduler-delivery-sentinel',
      available: () => true,
      deliver: async () => {
        deliveryCalls += 1
        return { transport: 'sentinel', acceptedAt: '2026-08-19T00:00:00.000Z' }
      },
    })
  },
}
const ChildFixture = {
  name: 'review-child-loader-fixture',
  inject: ['subagents'],
  apply(ctx: Context): void { ctx.subagents.registerProvider(childProvider) },
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  childProvider.reset()
  discoveryUnavailable = false
  selectorFailure = false
  schedulerCancellation = false
  schedulerMaintenanceStarted = Promise.withResolvers<undefined>()
  deliveryCalls = 0
})

type SchedulerScenario = 'success' | 'provider-unavailable' | 'selector-failure' | 'cancellation'

async function boot(scheduler?: SchedulerScenario): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-review-loader-'))
  const configPath = join(root, 'cordis.yml')
  const baseEntries: EntryOptions[] = [
    { id: 'system-prompt', name: '@deepseek-ai/dsh-system-prompt' },
    { id: 'tools', name: '@deepseek-ai/dsh-tools' },
    { id: 'web', name: '@deepseek-ai/dsh-web' },
    { id: 'fs-local', name: '@deepseek-ai/dsh-fs-local', config: { cwd: root } },
    { id: 'subprocess-local', name: '@deepseek-ai/dsh-subprocess-local' },
    {
      id: 'sandbox-policy',
      name: '@deepseek-ai/dsh-sandbox-policy',
      config: { mode: 'workspace-write', workspaceRoot: root },
    },
    { id: 'subagent', name: '@deepseek-ai/dsh-subagent' },
    { id: 'review-child-fixture', name: '@test/review-child-fixture' },
    { id: 'scheduler-agent-loop-fixture', name: '@test/scheduler-agent-loop-fixture' },
    { id: 'scheduler-delivery-sentinel-fixture', name: '@test/scheduler-delivery-sentinel-fixture' },
    {
      id: 'workflow-worker-thread',
      name: '@deepseek-ai/dsh-workflow-worker-thread',
      config: { provider: 'review-fixture', maxConcurrentAgents: 2 },
    },
  ]
  const bundlePatchPath = fileURLToPath(
    new URL('../../../bundle/arxiv-monthly-digest/cordis.patch.yml', import.meta.url),
  )
  const bundlePatches = yaml.load(await readFile(bundlePatchPath, 'utf8'), {
    schema: entryListSchema,
  }) as PatchOptions[]
  discoveryUnavailable = scheduler === 'provider-unavailable'
  selectorFailure = scheduler === 'selector-failure'
  schedulerCancellation = scheduler === 'cancellation'
  const fixturePatches: PatchOptions[] = [
    { id: 'arxiv-digest-local', disabled: true },
    { insert: [{ id: 'arxiv-fixture', name: '@test/arxiv-fixture' }] },
    {
      id: 'tool-arxiv-digest-review',
      config: { maxReviewPapers: 2, timeoutMs: 30000 },
    },
    ...(scheduler === undefined ? [] : [{
      id: 'arxiv-digest-scheduler',
      config: {
        enabled: true,
        workspace: root,
        queries: ['agent workflows'],
        categories: ['cs.AI'],
        checkIntervalMs: 60_000,
        lockLeaseMs: 120_000,
        maxReviewPapers: 2,
        xelatexCommand: 'dsh-xelatex-unavailable',
        pandocCommand: 'dsh-pandoc-unavailable',
      },
    }]),
  ]
  const entries = applyEntryPatches(baseEntries, [...bundlePatches, ...fixturePatches], (message) => {
    throw new Error(`unexpected bundle patch warning: ${message}`)
  })
  await writeFile(configPath, yaml.dump(entries, { schema: entryListSchema, noRefs: true }))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-web', WebRuntime],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocess],
    ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
    ['@deepseek-ai/dsh-arxiv-digest', ArxivDigestRuntime],
    ['@deepseek-ai/dsh-delivery', DeliveryRuntime],
    ['@test/arxiv-fixture', ArxivFixture],
    ['@test/scheduler-agent-loop-fixture', SchedulerAgentLoopFixture],
    ['@test/scheduler-delivery-sentinel-fixture', DeliverySentinelFixture],
    ['@deepseek-ai/dsh-tool-arxiv-digest', ToolArxivDigest],
    ['@deepseek-ai/dsh-tool-arxiv-digest-delivery', ToolArxivDigestDelivery],
    ['@deepseek-ai/dsh-arxiv-digest-scheduler', ArxivDigestScheduler],
    ['@deepseek-ai/dsh-subagent', SubagentRuntime],
    ['@test/review-child-fixture', ChildFixture],
    ['@deepseek-ai/dsh-workflow-worker-thread', WorkerThreadWorkflowEngine],
    ['@deepseek-ai/dsh-tool-arxiv-digest-review', ToolArxivDigestReview],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

async function waitForSchedulerJob(status: 'completed' | 'failed' | 'cancelled'): Promise<ArxivDigestScheduler.ArxivDigestSchedulerJob> {
  if (root === undefined) throw new Error('scheduler fixture workspace was not initialized')
  const deadline = Date.now() + 30_000
  const path = join(root, schedulerWeekDirectory, 'scheduler-job.json')
  while (Date.now() < deadline) {
    try {
      const job = ArxivDigestScheduler.parseArxivDigestSchedulerJob(await readFile(path, 'utf8'))
      if (job.status === status) return job
    } catch {
      // The scheduler writes the directory and document in separate guarded operations.
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`scheduler did not reach ${status}`)
}

function schedulerRunPath(job: ArxivDigestScheduler.ArxivDigestSchedulerJob): string {
  if (root === undefined || job.runId === undefined) throw new Error('completed scheduler job omitted run id')
  return join(root, schedulerWeekDirectory, job.runId)
}

function resultText(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

describe('arXiv digest review real Loader composition', () => {
  it('snapshots a completed weekly scheduler artifact set without delivery', async () => {
    const ctx = await boot('success')
    const job = await waitForSchedulerJob('completed')
    if (root === undefined) throw new Error('scheduler fixture workspace was not initialized')
    const runPath = schedulerRunPath(job)
    const files = (await readdir(runPath)).sort()
    const report = await readFile(join(runPath, 'report.md'), 'utf8')
    const evidence = parseArxivDigestEvidence(await readFile(join(runPath, 'evidence.json'), 'utf8'))
    const manifest = parseArxivDigestManifest(await readFile(join(runPath, 'manifest.json'), 'utf8'))
    await expect(access(join(runPath, 'delivery-receipt.json'))).rejects.toThrow()
    expect(deliveryCalls).toBe(0)
    expect(job.dateRange).toEqual({ startDate: schedulerRange.startDate, endDate: schedulerRange.endDate })
    expect(report.split('\n', 1)[0]).toBe(`# arXiv Digest: ${schedulerRange.startDate} to ${schedulerRange.endDate}`)
    expect({
      status: job.status,
      files,
      evidence: {
        runKind: evidence.run.kind,
        discoveredPapers: evidence.discovery.discoveredPapers,
        selectedPapers: evidence.discovery.selectedPapers,
        agentsStarted: evidence.discovery.agentsStarted,
        selectorStatus: evidence.selector.status,
      },
      manifest: {
        status: manifest.status,
        runKind: manifest.run.kind,
        paperStatuses: manifest.papers.map(paper => paper.status),
        renderStatus: manifest.artifacts.render.status,
      },
      deliveryReceipt: false,
    }).toMatchInlineSnapshot(`
      {
        "deliveryReceipt": false,
        "evidence": {
          "agentsStarted": 3,
          "discoveredPapers": 3,
          "runKind": "initial",
          "selectedPapers": 2,
          "selectorStatus": "completed",
        },
        "files": [
          "asset-index.json",
          "evidence.json",
          "manifest.json",
          "quality-input.json",
          "report.md",
          "report.tex",
        ],
        "manifest": {
          "paperStatuses": [
            "completed",
            "failed",
          ],
          "renderStatus": "unavailable",
          "runKind": "initial",
          "status": "completed",
        },
        "status": "completed",
      }
    `)
    await ctx.fiber.dispose()
    context = undefined
  }, 30_000)

  it.each([
    ['provider unavailable', 'provider-unavailable'],
    ['selector failure', 'selector-failure'],
  ] as const)('persists an assembled scheduler failure for %s', async (_label, scenario) => {
    await boot(scenario)
    const job = await waitForSchedulerJob('failed')
    expect(job).toMatchObject({ status: 'failed', dateRange: { startDate: schedulerRange.startDate, endDate: schedulerRange.endDate } })
    expect(job.error).toEqual(expect.any(String))
    expect(job.error).not.toBe('')
    expect(deliveryCalls).toBe(0)
  }, 30_000)

  it('persists assembled scheduler cancellation during Loader lifecycle disposal', async () => {
    const ctx = await boot('cancellation')
    await schedulerMaintenanceStarted.promise
    await ctx.fiber.dispose()
    context = undefined
    const job = await waitForSchedulerJob('cancelled')
    expect(job).toMatchObject({
      status: 'cancelled',
      dateRange: { startDate: schedulerRange.startDate, endDate: schedulerRange.endDate },
    })
    expect(job.runId).toBeUndefined()
    expect(job.error).toBeUndefined()
    expect(deliveryCalls).toBe(0)
  }, 30_000)

  it('loads the model contract and runs bounded structured children through a real worker', async () => {
    const ctx = await boot()
    const schemas = ctx.tools.schemas()
    expect(schemas.map(schema => schema.name)).toEqual(expect.arrayContaining([
      'arxiv_digest_source',
      'arxiv_digest_verify_evidence',
      'arxiv_digest_review',
      'arxiv_digest_deliver',
    ]))
    const reviewSchema = schemas.find(schema => schema.name === 'arxiv_digest_review')
    const deliverySchema = schemas.find(schema => schema.name === 'arxiv_digest_deliver')
    expect(deliverySchema?.parameters).toMatchObject({
      required: ['to', 'subject', 'text'],
      properties: {
        runId: { type: 'string' },
        reportSha256: { type: 'string' },
        evidenceSha256: { type: 'string' },
        to: { type: 'array' },
        subject: { type: 'string' },
        text: { type: 'string' },
      },
    })
    expect(reviewSchema?.parameters).toMatchObject({
      required: ['startDate', 'endDate', 'queries', 'categories'],
      properties: {
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        queries: { type: 'array' },
        categories: { type: 'array' },
      },
    })
    const prompt = await ctx.systemPrompt.assemble()
    expect(prompt.sections.find(section => section.name === 'tool:arxiv_digest_review')?.text)
      .toContain('per-paper failure isolation')
    expect(prompt.sections.find(section => section.name === 'tool:arxiv_digest_delivery')?.text)
      .toContain('approval-gated')

    if (root === undefined) throw new Error('loader fixture workspace was not initialized')
    const id = SessionId('arxiv-review-loader-parent')
    const session = Session.create(id, undefined, { version: 0, id, createdAt: 0, cwd: root })
    const parent = { id: session.id, options: {}, session } as unknown as Agent
    const result = await ctx.tools.execute({
      name: 'arxiv_digest_review',
      arguments: {
        startDate: '2026-08-01',
        endDate: '2026-08-07',
        queries: ['agent workflows'],
        categories: ['cs.AI'],
      },
      callId: CallId('arxiv-review-loader-call'),
      agent: parent,
      signal: new AbortController().signal,
    })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(resultText(result))
    const value = result.value as unknown as ArxivDigestArtifactResult
    expect(value).toMatchObject({
      runId: expect.stringMatching(/^\d{8}T\d{6}\.\d{3}Z-[0-9a-f-]{36}$/),
      reportPath: expect.stringMatching(/arxiv-digests\/2026-08-01_2026-08-07\/\d{8}T\d{6}\.\d{3}Z-[0-9a-f-]{36}\/report\.md$/),
      evidencePath: expect.stringMatching(/arxiv-digests\/2026-08-01_2026-08-07\/\d{8}T\d{6}\.\d{3}Z-[0-9a-f-]{36}\/evidence\.json$/),
      markdownSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      discoveredPapers: 3,
      selectedPapers: 2,
      agentsStarted: 3,
      truncated: false,
    })
    const markdown = await readFile(value.reportPath, 'utf8')
    const evidence = parseArxivDigestEvidence(await readFile(value.evidencePath, 'utf8'))
    expect(createHash('sha256').update(markdown, 'utf8').digest('hex')).toBe(value.markdownSha256)
    expect(evidence).toMatchObject({
      request: {
        dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
        queries: ['agent workflows'],
        categories: ['cs.AI'],
      },
      discovery: {
        queries: [{
          searchQuery: 'all:"agent workflows" AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
          returnedCount: 3,
        }],
        discoveredPapers: 3,
        selectedPapers: 2,
        agentsStarted: 3,
        truncated: false,
      },
      papers: [
        { paper: { arxivId: '2608.00001' }, status: 'completed', review: completedReview },
        { paper: { arxivId: '2608.00002' }, status: 'failed' },
      ],
    })
    expect(resultText(result)).toContain('Saved an arXiv digest for 2 of 3 discovered papers after starting 3 workflow agents.')
    expect(resultText(result)).toContain(`Markdown report: ${value.reportPath}`)
    expect(resultText(result)).not.toContain('A bounded structured review.')
    expect(resultText(result)).not.toContain('The discovery or review cap was reached')
    expect(childProvider.requests).toHaveLength(3)
    expect(childProvider.requests.every(request => request.outputSchema !== undefined)).toBe(true)
    expect(childProvider.requests[0]?.outputSchema).toMatchObject({
      properties: { selections: { type: 'array' }, selectedPaperKeys: { type: 'array' } },
      required: ['selections', 'selectedPaperKeys'],
    })
    expect(childProvider.requests[1]?.prompt[0]).toMatchObject({ type: 'text' })
    expect(JSON.stringify(childProvider.requests[1]?.prompt)).toContain('arxiv_digest_source')
    expect(JSON.stringify(childProvider.requests[1]?.prompt)).toContain('arxiv_digest_verify_evidence')
  }, 30_000)
})
