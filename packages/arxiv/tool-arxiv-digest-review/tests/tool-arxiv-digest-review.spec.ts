import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import ArxivDigestRuntime from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivDigestProvider, ArxivPaper } from '@deepseek-ai/dsh-arxiv-digest'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { CallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WebRuntime from '@deepseek-ai/dsh-web'
import { WorkflowEngine, WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import type { WorkflowResult, WorkflowRun, WorkflowStartRequest } from '@deepseek-ai/dsh-workflow'
import { parseArxivDigestEvidence, serializeArxivDigestEvidence, type ArxivDigestEvidenceV3 } from '../src/artifact.ts'
import type { ArxivDigestArtifactResult } from '../src/index.ts'
import { finalizeArxivDigestReport, renderArxivDigestMarkdown } from '../src/report.ts'
import { renderArxivDigestTex } from '../src/render.ts'
import { createArxivDigestManifest, serializeArxivDigestManifest, sha256Text } from '../src/manifest.ts'
import { ARXIV_DIGEST_ASSET_INDEX_SCHEMA, ARXIV_DIGEST_ASSET_INDEX_VERSION, serializeArxivDigestAssetIndex } from '../src/asset-index.ts'
import { createArxivDigestRunId } from '../src/run.ts'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from '../src/quality.ts'
import * as ToolArxivDigestReview from '../src/index.ts'

const roots: string[] = []

class StubWorkflowEngine extends WorkflowEngine {
  readonly requests: WorkflowStartRequest[] = []
  readonly ids: WorkflowRunId[] = []
  disposed = 0
  readonly cancels: (string | undefined)[] = []
  settle!: (result: WorkflowResult) => void

  start(request: WorkflowStartRequest): WorkflowRun {
    this.requests.push(request)
    const id = WorkflowRunId(`review-${this.requests.length}`)
    this.ids.push(id)
    const result = new Promise<WorkflowResult>((resolve) => { this.settle = resolve })
    return {
      id,
      meta: request.meta,
      result,
      cancel: (reason) => { this.cancels.push(reason) },
      dispose: async () => { this.disposed += 1 },
    }
  }

  emitChild(seq: number, label: string, childId: SessionId, runIndex = this.ids.length - 1): void {
    const id = this.ids[runIndex]
    const request = this.requests[runIndex]
    if (id === undefined || request === undefined) throw new Error('workflow run is not available')
    this.emitWorkflowEvent('workflow/agent-start', { id, meta: request.meta }, { seq, label, childId })
  }
}

const papers: ArxivPaper[] = [
  {
    arxivId: '2608.00001', version: 2, title: 'First paper', summary: 'First abstract', authors: ['A'],
    submittedAt: '2026-08-01T00:00:00Z', updatedAt: '2026-08-02T00:00:00Z', categories: ['cs.AI'],
    primaryCategory: 'cs.AI', absUrl: 'https://arxiv.org/abs/2608.00001', pdfUrl: 'https://arxiv.org/pdf/2608.00001', provenance: [],
  },
  {
    arxivId: '2608.00002', title: 'Second paper', summary: 'Second abstract', authors: ['B'],
    submittedAt: '2026-08-03T00:00:00Z', updatedAt: '2026-08-03T00:00:00Z', categories: ['cs.LG'],
    absUrl: 'https://arxiv.org/abs/2608.00002', provenance: [],
  },
  {
    arxivId: '2608.00003', title: 'Third paper', summary: 'Third abstract', authors: ['C'],
    submittedAt: '2026-08-04T00:00:00Z', updatedAt: '2026-08-04T00:00:00Z', categories: ['cs.AI'],
    absUrl: 'https://arxiv.org/abs/2608.00003', provenance: [],
  },
]

function workflowPaper(paper: ArxivPaper) {
  return {
    arxivId: paper.arxivId,
    ...(paper.version === undefined ? {} : { version: paper.version }),
    title: paper.title,
    summary: paper.summary,
    authors: [...paper.authors],
    submittedAt: paper.submittedAt,
    updatedAt: paper.updatedAt,
    categories: [...paper.categories],
    ...(paper.primaryCategory === undefined ? {} : { primaryCategory: paper.primaryCategory }),
    absUrl: paper.absUrl,
    ...(paper.pdfUrl === undefined ? {} : { pdfUrl: paper.pdfUrl }),
    provenance: paper.provenance.map(item => ({ ...item })),
  }
}

const completedReview = {
  recommendation: 'include' as const,
  relevance: 'Direct match',
  summary: 'Useful',
  sourceStatus: 'checked' as const,
  evidenceStatus: 'not-checked' as const,
  evidenceNotes: [],
  caveats: [],
  citations: [{ source: 'source' as const, locator: 'main.tex', supports: 'method' }],
}


function paperWithProvenance(paper: ArxivPaper): ArxivPaper {
  return {
    ...paper,
    provenance: [{
      term: 'agents',
      category: 'cs.AI',
      searchQuery: 'all:agents AND cat:cs.AI',
      dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
      pageStart: 0,
    }],
  }
}

async function writeArchivedInitialRun(root: string, options: {
  runId: string
  failedPaper?: boolean
  failedPaperIndex?: number
  includeProvenance?: boolean
}): Promise<{
  readonly evidencePath: string
  readonly manifestPath: string
  readonly reportPath: string
  readonly evidenceText: string
  readonly manifestText: string
  readonly reportText: string
}> {
  const selected = papers.map(paper => options.includeProvenance === false ? paper : paperWithProvenance(paper))
  const failed = options.failedPaper === false ? -1 : options.failedPaperIndex ?? 2
  const evidenceDraft: ArxivDigestEvidenceV3 = {
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: '2026-08-18T00:00:00.000Z',
    run: { runId: options.runId as ArxivDigestEvidenceV3['run']['runId'], kind: 'initial' },
    request: { dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' }, queries: ['agents'], categories: ['cs.AI'] },
    discovery: {
      queries: [{ term: 'agents', category: 'cs.AI', searchQuery: 'all:agents AND cat:cs.AI', dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' }, pageStart: 0, pageSize: 10, requestedAt: '2026-08-18T00:00:00.000Z', returnedCount: 3, pageFull: false }],
      discoveredPapers: 3, selectedPapers: 3, agentsStarted: 4, truncated: false,
    },
    selector: {
      status: 'completed',
      candidates: selected,
      results: selected.map(paper => ({ paperKey: `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`, decision: 'include' as const, reason: 'Relevant candidate.', citations: [{ source: 'abstract' as const, locator: paper.absUrl, supports: 'Abstract scope.' }] })),
      selectedPaperKeys: selected.map(paper => `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`),
      maxReviewPapers: 8,
      reviewCapApplied: false,
    },
    papers: selected.map((paper, index) => index === failed
      ? { paper, status: 'failed' as const, sourceAttempts: [], evidenceAttempts: [] }
      : { paper, status: 'completed' as const, review: { ...completedReview, citations: [] }, sourceAttempts: [], evidenceAttempts: [] }),
    p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
    revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
    report: { markdownSha256: null },
  }
  const finalized = finalizeArxivDigestReport(evidenceDraft)
  const evidenceText = serializeArxivDigestEvidence(finalized.evidence)
  const runDirectory = `arxiv-digests/2026-08-01_2026-08-07/${options.runId}`
  const reportPath = `${runDirectory}/report.md`
  const reportTexPath = `${runDirectory}/report.tex`
  const evidencePath = `${runDirectory}/evidence.json`
  const qualityInputPath = `${runDirectory}/quality-input.json`
  const assetIndexPath = `${runDirectory}/asset-index.json`
  const manifestPath = `${runDirectory}/manifest.json`
  const assetIndexText = serializeArxivDigestAssetIndex({
    schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
    version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
    generatedAt: finalized.evidence.generatedAt,
    runId: finalized.evidence.run.runId,
    assets: [],
  })
  const reportText = renderArxivDigestMarkdown(finalized.evidence)
  const reportTexText = renderArxivDigestTex(finalized.evidence, [])
  const qualityInputText = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(finalized.evidence))
  const manifestText = serializeArxivDigestManifest(createArxivDigestManifest({
    evidence: finalized.evidence, reportPath, reportTexPath, pdfPath: null, evidencePath, qualityInputPath, assetIndexPath, manifestPath,
    reportSha256: sha256Text(reportText), reportTexSha256: sha256Text(reportTexText), pdfSha256: null, render: { status: 'unavailable', renderer: null, attempts: [] },
    evidenceSha256: sha256Text(evidenceText),
    qualityInputSha256: sha256Text(qualityInputText),
    assetIndexSha256: sha256Text(assetIndexText),
  }))
  await mkdir(join(root, runDirectory), { recursive: true })
  await writeFile(join(root, reportPath), reportText)
  await writeFile(join(root, reportTexPath), reportTexText)
  await writeFile(join(root, evidencePath), evidenceText)
  await writeFile(join(root, qualityInputPath), qualityInputText)
  await writeFile(join(root, assetIndexPath), assetIndexText)
  await writeFile(join(root, manifestPath), manifestText)
  return { evidencePath, manifestPath, reportPath, evidenceText, manifestText, reportText }
}

function executeRerun(ctx: Context, parent: Agent, runId: string) {
  return ctx.tools.execute({
    name: 'arxiv_digest_rerun_failed',
    arguments: { runId },
    callId: CallId(`rerun-${runId}`),
    agent: parent,
    signal: new AbortController().signal,
  })
}

function workflowResult(
  selectedIndexes: readonly number[],
  reviews: unknown = selectedIndexes.map((index) => {
    const paper = papers[index]
    if (paper === undefined) throw new Error(`missing test paper ${index}`)
    return { paper: workflowPaper(paper), status: 'failed' as const }
  }),
  candidatePapers: readonly ArxivPaper[] = papers,
) {
  const selections = candidatePapers.map((paper, index) => ({
    paperKey: `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`,
    decision: selectedIndexes.includes(index) ? 'include' as const : 'exclude' as const,
    reason: selectedIndexes.includes(index) ? 'Relevant candidate.' : 'Not selected for this fixture.',
    citations: [{ source: 'abstract' as const, locator: paper.absUrl, supports: 'Abstract scope.' }],
  }))
  return {
    selections,
    selectedPaperKeys: selectedIndexes.map((index) => {
      const paper = candidatePapers[index]
      if (paper === undefined) throw new Error(`missing test paper ${index}`)
      return `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`
    }),
    reviews,
  }
}

function startWorkflow(engine: StubWorkflowEngine, selectedIndexes: readonly number[]): void {
  engine.emitChild(1, 'arxiv:selector', SessionId('selector-1'))
  for (const [index, paperIndex] of selectedIndexes.entries()) {
    const paper = papers[paperIndex]
    if (paper === undefined) throw new Error(`missing test paper ${paperIndex}`)
    engine.emitChild(index + 2, `arxiv:${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`, SessionId(`child-${index + 1}`))
  }
}

function session(id: string, cwd?: string): Session {
  const sessionId = SessionId(id)
  return Session.create(sessionId, undefined, {
    version: 0,
    id: sessionId,
    createdAt: 0,
    ...(cwd === undefined ? {} : { cwd }),
  })
}

async function setup(options: {
  maxReviewPapers?: number
  found?: ArxivPaper[]
  discoveryTruncated?: boolean
  enabled?: boolean
  sessionCwd?: boolean
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-review-'))
  roots.push(root)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ArxivDigestRuntime)
  await ctx.plugin(WebRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  ctx.tools.register(defineTool({
    name: 'arxiv_digest_source',
    description: 'Deterministic source fixture.',
    parameters: {
      arxivId: { type: 'string', required: true },
      version: { type: 'integer' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sourceUrl: { type: 'string', required: true },
          format: { type: 'string', required: true },
          compressedBytes: { type: 'integer', required: true },
          decompressedBytes: { type: 'integer', required: true },
          entriesSeen: { type: 'integer', required: true },
          retainedTextBytes: { type: 'integer', required: true },
          files: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            path: { type: 'string', required: true }, text: { type: 'string', required: true }, byteLength: { type: 'integer', required: true },
          } } },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: () => [],
    },
    async execute(args) {
      return {
        sourceUrl: `https://export.arxiv.org/e-print/${args.arxivId}${args.version === undefined ? '' : `v${args.version}`}`,
        format: 'tar', compressedBytes: 100, decompressedBytes: 200, entriesSeen: 1, retainedTextBytes: 4,
        files: [{ path: 'main.tex', text: 'body', byteLength: 4 }], truncated: false,
      }
    },
  }))
  const found = options.found ?? papers
  const discover = vi.fn<ArxivDigestProvider['discover']>(async request => ({
    request,
    queries: [{ term: 'agents', category: 'cs.AI', searchQuery: 'all:agents AND cat:cs.AI', dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' }, pageStart: 0, pageSize: 10, requestedAt: '2026-08-17T00:00:00.000Z', returnedCount: found.length, pageFull: false }],
    papers: found,
    truncated: options.discoveryTruncated ?? false,
  }))
  ctx.arxivDigest.registerProvider({
    id: 'test', available: () => true, discover,
    retrieveSource: async () => { throw new Error('review workflow agents own source retrieval') },
  })
  await ctx.plugin(StubWorkflowEngine)
  const toolFiber = ctx.plugin(ToolArxivDigestReview, {
    maxReviewPapers: options.maxReviewPapers ?? 2,
    timeoutMs: 30_000,
    maxP5EvidenceLinks: 4,
    enabled: options.enabled ?? true,
  })
  await toolFiber
  const parentSession = session('caller', options.sessionCwd === false ? undefined : root)
  const parent = { id: parentSession.id, options: {}, session: parentSession } as unknown as Agent
  return { ctx, root, discover, engine: ctx.workflowEngine as StubWorkflowEngine, parent, toolFiber }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function resultText(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

function execute(
  ctx: Context,
  parent?: Agent,
  signal = new AbortController().signal,
  argumentsOverride: Partial<{ startDate: string; endDate: string; queries: string[]; categories: string[] }> = {},
) {
  return ctx.tools.execute({
    name: 'arxiv_digest_review',
    arguments: {
      startDate: '2026-08-01', endDate: '2026-08-07',
      queries: [' agents '], categories: [' cs.AI '],
      script: 'return "model controlled"',
      ...argumentsOverride,
    },
    callId: CallId('call-1'),
    ...(parent === undefined ? {} : { agent: parent }),
    signal,
  })
}

async function executeSource(ctx: Context, child: Agent, arxivId = '2608.00001', version: number | undefined = 2) {
  return await ctx.tools.execute({
    name: 'arxiv_digest_source',
    arguments: { arxivId, ...(version === undefined ? {} : { version }) },
    callId: CallId(`source-${arxivId}`),
    agent: child,
    signal: new AbortController().signal,
  })
}

describe('arxiv digest review tool', () => {
  it('persists bounded reviews and authoritative child-tool evidence without returning full evidence to the model', async () => {
    const { ctx, discover, engine, parent } = await setup({ maxReviewPapers: 2 })
    const controller = new AbortController()
    const pending = execute(ctx, parent, controller.signal)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })

    expect(discover).toHaveBeenCalledWith({
      dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
      queries: ['agents'], categories: ['cs.AI'],
    }, controller.signal)
    const request = engine.requests[0]!
    expect(request.parent).toBe(parent)
    expect(request.signal).toBe(controller.signal)
    expect(request.maxTotalAgents).toBe(3)
    expect(request.script).not.toContain('model controlled')
    expect(request.script).toContain("label: 'arxiv:selector'")
    expect(request.script).toContain("label: 'arxiv:'")
    expect(request.args).toMatchObject({
      topics: { queries: ['agents'], categories: ['cs.AI'] },
      maxReviewPapers: 2,
      papers: [{ arxivId: '2608.00001' }, { arxivId: '2608.00002' }, { arxivId: '2608.00003' }],
    })

    const childSession = session('child-1', parent.session.header.cwd)
    const child = { id: childSession.id, options: {}, session: childSession } as unknown as Agent
    engine.emitChild(1, 'arxiv:selector', SessionId('selector-1'))
    engine.emitChild(2, 'arxiv:2608.00001v2', childSession.id)
    expect((await executeSource(ctx, child)).isError).toBe(false)
    engine.emitChild(3, 'arxiv:2608.00002', SessionId('child-2'))
    engine.settle({
      stopReason: 'completed', agentsStarted: 3,
      value: workflowResult([0, 1], [
        { paper: workflowPaper(papers[0]!), status: 'completed', review: completedReview, sourceAttempts: [{ state: 'forged' }] },
        { paper: workflowPaper(papers[1]!), status: 'failed' },
      ]),
    })

    const result = await pending
    if (result.isError) throw new Error(resultText(result))
    expect(result.isError).toBe(false)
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
    expect(value).not.toHaveProperty('reviews')
    expect(value).not.toHaveProperty('queries')

    const markdown = await readFile(value.reportPath, 'utf8')
    const evidence = parseArxivDigestEvidence(await readFile(value.evidencePath, 'utf8'))
    expect(createHash('sha256').update(markdown, 'utf8').digest('hex')).toBe(value.markdownSha256)
    expect(evidence.report.markdownSha256).toBe(value.markdownSha256)
    expect(evidence.request).toEqual({
      dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
      queries: ['agents'], categories: ['cs.AI'],
    })
    expect(evidence.discovery.queries[0]).toMatchObject({ searchQuery: 'all:agents AND cat:cs.AI', returnedCount: 3 })
    expect(evidence.papers).toMatchObject([
      {
        status: 'completed',
        review: completedReview,
        sourceAttempts: [{ state: 'retrieved', files: [{ path: 'main.tex', byteLength: 4 }] }],
        evidenceAttempts: [],
      },
      { status: 'failed', sourceAttempts: [], evidenceAttempts: [] },
    ])
    expect(evidence.p5.evidenceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceType: 'arxiv', status: 'failed' }),
    ]))
    expect(evidence.p5.assets).toHaveLength(8)
    expect(evidence.p5.assets.every(asset => asset.status === 'unknown')).toBe(true)
    expect(JSON.parse(await readFile(value.qualityInputPath, 'utf8'))).toMatchObject({
      evidenceRecords: evidence.p5.evidenceRecords,
      assets: evidence.p5.assets,
    })
    expect(JSON.stringify(evidence)).not.toContain('body')
    expect(JSON.stringify(evidence)).not.toContain('forged')
    expect(resultText(result)).toContain('Saved an arXiv digest for 2 of 3 discovered papers after starting 3 workflow agents.')
    expect(resultText(result)).toContain(`Markdown report: ${value.reportPath}`)
    expect(resultText(result)).not.toContain('The discovery or review cap was reached; this digest is incomplete.')
    expect(resultText(result)).not.toContain('First abstract')
    expect(engine.disposed).toBe(1)
  })

  it('passes complete discovery metadata to the selector and accepts relevance-ordered non-prefix selection', async () => {
    const { ctx, engine, parent } = await setup({ maxReviewPapers: 2 })
    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    const request = engine.requests[0]!
    const workflowArgs = request.args as { readonly papers: readonly unknown[] }
    expect(workflowArgs.papers).toHaveLength(3)
    expect(workflowArgs.papers[0]).toMatchObject({
      arxivId: '2608.00001', updatedAt: '2026-08-02T00:00:00Z', primaryCategory: 'cs.AI',
      pdfUrl: 'https://arxiv.org/pdf/2608.00001', provenance: [],
    })
    startWorkflow(engine, [2, 0])
    engine.settle({ stopReason: 'completed', agentsStarted: 3, value: workflowResult([2, 0]) })
    const result = await pending
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(resultText(result))
    const evidence = parseArxivDigestEvidence(await readFile((result.value as unknown as ArxivDigestArtifactResult).evidencePath, 'utf8'))
    expect(evidence.papers.map(item => item.paper.arxivId)).toEqual(['2608.00003', '2608.00001'])
  })

  it('reruns only failed papers without discovery or selector and preserves parent lineage', async () => {
    const { ctx, discover, engine, parent, root } = await setup()
    const parentRunId = createArxivDigestRunId('2026-08-18T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174001')
    const archived = await writeArchivedInitialRun(root, { runId: parentRunId, failedPaperIndex: 0 })
    const originalBytes = {
      report: await readFile(join(root, archived.reportPath)),
      evidence: await readFile(join(root, archived.evidencePath)),
      manifest: await readFile(join(root, archived.manifestPath)),
    }
    const pending = executeRerun(ctx, parent, parentRunId)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    const request = engine.requests[0]!
    expect(discover).not.toHaveBeenCalled()
    expect(request.meta.name).toBe('arxiv-digest-rerun-failed')
    expect(request.script).not.toContain('selector')
    expect(request.maxTotalAgents).toBe(1)
    expect(request.args).toMatchObject({ papers: [{ arxivId: '2608.00001', version: 2 }] })
    const retryPaper = paperWithProvenance(papers[0]!)
    engine.emitChild(1, 'arxiv:2608.00001v2', SessionId('retry-child-1'))
    engine.settle({ stopReason: 'completed', agentsStarted: 1, value: { reviews: [{ paper: workflowPaper(retryPaper), status: 'completed', review: { ...completedReview, citations: [] } }] } })
    const result = await pending
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(resultText(result))
    const value = result.value as unknown as ArxivDigestArtifactResult & { parentRunId: string }
    expect(value.parentRunId).toBe(parentRunId)
    expect(value.runId).not.toBe(parentRunId)
    expect(value.selectedPapers).toBe(1)
    const evidence = parseArxivDigestEvidence(await readFile(value.evidencePath, 'utf8'))
    expect(evidence.run).toMatchObject({ kind: 'failed-paper-rerun', parentRunId, paperKeys: ['2608.00001v2'] })
    expect(evidence.papers.map(item => item.paper.arxivId + (item.paper.version === undefined ? '' : `v${item.paper.version}`))).toEqual(['2608.00001v2'])
    const repeated = await executeRerun(ctx, parent, value.runId)
    expect(repeated).toMatchObject({ isError: true })
    expect(resultText(repeated)).toContain('requires an initial run')
    expect(engine.requests).toHaveLength(1)
    expect(await readFile(join(root, archived.reportPath))).toEqual(originalBytes.report)
    expect(await readFile(join(root, archived.evidencePath))).toEqual(originalBytes.evidence)
    expect(await readFile(join(root, archived.manifestPath))).toEqual(originalBytes.manifest)
  })

  it('fails loudly when the parent run has no failed papers or incomplete provenance', async () => {
    const noFailed = await setup()
    const noFailedRunId = createArxivDigestRunId('2026-08-18T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174002')
    await writeArchivedInitialRun(noFailed.root, { runId: noFailedRunId, failedPaper: false })
    const noFailedResult = await executeRerun(noFailed.ctx, noFailed.parent, noFailedRunId)
    expect(noFailedResult).toMatchObject({ isError: true })
    expect(resultText(noFailedResult)).toContain('has no failed papers to rerun')
    expect(noFailed.engine.requests).toHaveLength(0)

    const incomplete = await setup()
    const incompleteRunId = createArxivDigestRunId('2026-08-18T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174003')
    await writeArchivedInitialRun(incomplete.root, { runId: incompleteRunId, includeProvenance: false })
    const incompleteResult = await executeRerun(incomplete.ctx, incomplete.parent, incompleteRunId)
    expect(incompleteResult).toMatchObject({ isError: true })
    expect(resultText(incompleteResult)).toContain('incomplete provenance')
    expect(incomplete.engine.requests).toHaveLength(0)

    const noCwd = await setup({ sessionCwd: false })
    const noCwdResult = await executeRerun(noCwd.ctx, noCwd.parent, incompleteRunId)
    expect(noCwdResult).toMatchObject({ isError: true })
    expect(resultText(noCwdResult)).toContain('requires a session cwd')
    expect(noCwd.engine.requests).toHaveLength(0)
  })

  it('rejects tampered archived report bytes before starting a rerun', async () => {
    const { ctx, engine, parent, root } = await setup()
    const parentRunId = createArxivDigestRunId('2026-08-18T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174004')
    const archived = await writeArchivedInitialRun(root, { runId: parentRunId })
    await writeFile(join(root, archived.reportPath), '# modified report\n')

    const result = await executeRerun(ctx, parent, parentRunId)

    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain('archive integrity check failed')
    expect(engine.requests).toHaveLength(0)
  })

  it('maps workflow errors and cancellations to tool errors while always disposing the run', async () => {
    const { ctx, engine, parent } = await setup()
    const failed = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    engine.settle({ stopReason: 'error', error: 'child infrastructure failed', agentsStarted: 1, value: null })
    expect(await failed).toMatchObject({ isError: true })

    const cancelled = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(2) })
    engine.settle({ stopReason: 'cancelled', error: 'caller stopped', agentsStarted: 1, value: null })
    const result = await cancelled
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('cancelled (caller stopped)')

    const cancelledWithoutReason = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(3) })
    engine.settle({ stopReason: 'cancelled', agentsStarted: 1, value: null })
    const bareResult = await cancelledWithoutReason
    expect(bareResult.isError).toBe(true)
    expect(resultText(bareResult)).toContain('workflow was cancelled')
    expect(engine.disposed).toBe(3)
  })

  it('renders a non-truncated artifact result and exposes exclusive search presentation', async () => {
    const { ctx, engine, parent } = await setup({ found: papers.slice(0, 2) })
    const tool = ctx.tools.get('arxiv_digest_review')
    expect(ctx.tools.executionMode({
      signal: new AbortController().signal,
      callId: CallId('mode'),
      name: 'arxiv_digest_review',
      arguments: { startDate: '2026-08-01', endDate: '2026-08-07', queries: ['agents'], categories: ['cs.AI'] },
    })).toEqual({ kind: 'exclusive' })
    expect(tool?.presentCall?.({
      startDate: '2026-08-01', endDate: '2026-08-07', queries: ['agents'], categories: ['cs.AI'],
    })).toEqual({
      card: 'generic', kind: 'search', title: '2026-08-01 to 2026-08-07', rawInput: 'agents; cs.AI',
    })

    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    startWorkflow(engine, [0, 1])
    engine.settle({ stopReason: 'completed', agentsStarted: 3, value: workflowResult([0, 1], undefined, papers.slice(0, 2)) })
    const result = await pending
    expect(result.isError).toBe(false)
    expect(resultText(result)).toContain('Saved an arXiv digest for 2 of 2 discovered papers after starting 3 workflow agents.')
    expect(resultText(result)).not.toContain('this digest is incomplete')
  })

  it('uses the unknown-error fallback when a workflow fails without a message', async () => {
    const { ctx, engine, parent } = await setup()
    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    engine.settle({ stopReason: 'error', agentsStarted: 0, value: null })
    const result = await pending
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('workflow failed: unknown error')
    expect(engine.disposed).toBe(1)
  })

  it('requires a calling agent before discovery or workflow startup', async () => {
    const { ctx, discover, engine } = await setup()
    const result = await execute(ctx)
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('requires a calling agent')
    expect(discover).not.toHaveBeenCalled()
    expect(engine.requests).toHaveLength(0)
  })

  it('persists an empty artifact pair without starting a workflow', async () => {
    const { ctx, engine, parent } = await setup({ found: [] })
    const result = await execute(ctx, parent)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(resultText(result))
    const value = result.value as unknown as ArxivDigestArtifactResult
    expect(value).toMatchObject({ discoveredPapers: 0, selectedPapers: 0, agentsStarted: 0, truncated: false })
    const evidence = parseArxivDigestEvidence(await readFile(value.evidencePath, 'utf8'))
    expect(evidence.papers).toEqual([])
    expect(await readFile(value.reportPath, 'utf8')).toContain('No papers were selected.')
    expect(engine.requests).toHaveLength(0)
  })

  it('fails before workflow startup when the calling session has no cwd', async () => {
    const { ctx, engine, parent } = await setup({ found: [], sessionCwd: false })
    const result = await execute(ctx, parent)
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('requires a session cwd')
    expect(engine.requests).toHaveLength(0)
  })

  it('fails the tool when artifact persistence fails', async () => {
    const { ctx, engine, parent } = await setup({ found: [] })
    vi.spyOn(ctx.fs, 'writeText').mockRejectedValueOnce(new Error('disk full'))
    const result = await execute(ctx, parent)
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('disk full')
    expect(engine.requests).toHaveLength(0)
  })

  it('rejects citations that are not grounded in observed child-tool results', async () => {
    const { ctx, engine, parent } = await setup({ found: papers.slice(0, 1) })
    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    engine.emitChild(1, 'arxiv:selector', SessionId('selector-1'))
    engine.emitChild(2, 'arxiv:2608.00001v2', SessionId('child-1'))
    engine.settle({
      stopReason: 'completed', agentsStarted: 2,
      value: workflowResult([0], [{
        paper: workflowPaper(papers[0]!), status: 'completed',
        review: { ...completedReview, citations: [{ source: 'external', locator: 'https://github.com/example/repo', supports: 'release' }] },
      }], papers.slice(0, 1)),
    })
    const result = await pending
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('external citation is not grounded')
    expect(engine.disposed).toBe(1)
  })

  it('rejects a review child that calls an arXiv evidence tool for another paper', async () => {
    const { ctx, engine, parent } = await setup({ found: papers.slice(0, 1) })
    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    const childSession = session('child-1', parent.session.header.cwd)
    const child = { id: childSession.id, options: {}, session: childSession } as unknown as Agent
    engine.emitChild(1, 'arxiv:selector', SessionId('selector-1'))
    engine.emitChild(2, 'arxiv:2608.00001v2', childSession.id)
    expect((await executeSource(ctx, child, '2608.99999', undefined)).isError).toBe(false)
    engine.settle({ stopReason: 'completed', agentsStarted: 2, value: workflowResult([0], undefined, papers.slice(0, 1)) })
    const result = await pending
    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('called arxiv_digest_source for 2608.99999')
    expect(engine.disposed).toBe(1)
  })

  it('cancels an active workflow when the parent step aborts', async () => {
    const { ctx, engine, parent } = await setup()
    const controller = new AbortController()
    const pending = execute(ctx, parent, controller.signal)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    controller.abort()
    expect(engine.cancels).toEqual(['arXiv digest review aborted'])
    engine.settle({ stopReason: 'cancelled', agentsStarted: 1, value: null })
    expect(await pending).toMatchObject({ isError: true })
    expect(engine.disposed).toBe(1)
  })

  it.each([
    { queries: ['agents'], categories: ['   '], expected: { queries: ['agents'], categories: [] } },
    { queries: ['   '], categories: ['cs.AI'], expected: { queries: [], categories: ['cs.AI'] } },
  ])('accepts one non-empty topic dimension', async ({ queries, categories, expected }) => {
    const { ctx, discover, engine, parent } = await setup({ found: [] })
    const result = await execute(ctx, parent, undefined, { queries, categories })
    expect(result).toMatchObject({ isError: false })
    expect(discover).toHaveBeenCalledWith({
      dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
      ...expected,
    }, expect.any(AbortSignal))
    expect(engine.requests).toHaveLength(0)
  })

  it.each([
    { queries: ['   '], categories: ['   '], failure: 'queries or categories must contain at least one non-empty value' },
    { queries: Array.from({ length: 11 }, (_, index) => `query-${index}`), categories: ['cs.AI'], failure: 'queries may contain at most 10 terms' },
    { queries: ['agents'], categories: Array.from({ length: 21 }, (_, index) => `cs.${index}`), failure: 'categories may contain at most 20 categories' },
  ])('rejects invalid topic lists before discovery: $failure', async ({ queries, categories, failure }) => {
    const { ctx, discover, engine, parent } = await setup()
    const result = await execute(ctx, parent, undefined, { queries, categories })
    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain(failure)
    expect(discover).not.toHaveBeenCalled()
    expect(engine.requests).toHaveLength(0)
  })

  it('rejects a completed workflow value that does not align with selected papers', async () => {
    const { ctx, engine, parent } = await setup({ discoveryTruncated: true })
    const pending = execute(ctx, parent)
    await vi.waitFor(() => { expect(engine.requests).toHaveLength(1) })
    startWorkflow(engine, [0])
    engine.settle({ stopReason: 'completed', agentsStarted: 2, value: workflowResult([0], [{ status: 'failed' }]) })
    const result = await pending
    expect(result).toMatchObject({ isError: true })
    expect(engine.disposed).toBe(1)
  })

  it('fails loud on invalid deployment bounds and can be disabled', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ArxivDigestRuntime)
    await ctx.plugin(WebRuntime)
    const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-review-config-'))
    roots.push(root)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
    await ctx.plugin(StubWorkflowEngine)
    await expect(ctx.plugin(ToolArxivDigestReview, { maxReviewPapers: 0 })).rejects.toThrow('maxReviewPapers')
    await expect(ctx.plugin(ToolArxivDigestReview, { maxP5EvidenceLinks: 0 })).rejects.toThrow('maxP5EvidenceLinks')
    await expect(ctx.plugin(ToolArxivDigestReview, { timeoutMs: 0 })).rejects.toThrow('timeoutMs')

    const disabled = await setup({ enabled: false })
    expect(disabled.ctx.tools.get('arxiv_digest_review')).toBeUndefined()
  })

  it('unregisters the tool and prompt contribution when its plugin fiber is disposed', async () => {
    const { ctx, toolFiber } = await setup()
    expect(ctx.tools.get('arxiv_digest_review')).toBeDefined()
    expect((await ctx.systemPrompt.assemble()).sections.some(section => section.name === 'tool:arxiv_digest_review')).toBe(true)
    await toolFiber.dispose()
    expect(ctx.tools.get('arxiv_digest_review')).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).sections.some(section => section.name === 'tool:arxiv_digest_review')).toBe(false)
  })
})
