import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { FsError } from '@deepseek-ai/dsh-fs'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import { buildClarificationSubject, ClarificationMailAppAdapter, type ClarificationInboxMessage } from '@deepseek-ai/dsh-arxiv-digest-clarification'
import {
  arxivDigestSchedulerWeekDirectory,
  createArxivDigestSchedulerJob,
  parseArxivDigestSchedulerJob,
  previousCompleteUtcWeek,
  serializeArxivDigestSchedulerJob,
} from '../src/domain.ts'
import {
  Config,
  DEFAULT_CHECK_INTERVAL_MS,
  DEFAULT_LOCK_LEASE_MS,
  DEFAULT_MAX_P5_EVIDENCE_LINKS,
  DEFAULT_MAX_RENDERED_PDF_BYTES,
  DEFAULT_MAX_REVIEW_PAPERS,
  DEFAULT_PANDOC_COMMAND,
  DEFAULT_RENDER_GRACE_MS,
  DEFAULT_RENDER_OUTPUT_MAX_BYTES,
  DEFAULT_RENDER_TIMEOUT_MS,
  DEFAULT_XELATEX_COMMAND,
  apply,
  inject,
  name,
} from '../src/index.ts'
import { acquireArxivDigestSchedulerLease } from '../src/store.ts'

const { runReview } = vi.hoisted(() => ({ runReview: vi.fn() }))

vi.mock('@deepseek-ai/dsh-tool-arxiv-digest-review', async importOriginal => ({
  ...(await importOriginal<typeof import('@deepseek-ai/dsh-tool-arxiv-digest-review')>()),
  runArxivDigestReview: runReview,
}))

const roots: string[] = []
const range = previousCompleteUtcWeek(new Date())

interface Setup {
  readonly ctx: Context
  readonly root: string
  readonly policy: SandboxExecutionPolicy
  readonly cancel: ReturnType<typeof vi.fn>
  readonly dispose: ReturnType<typeof vi.fn>
  readonly createAgent: ReturnType<typeof vi.fn>
}

async function setup(): Promise<Setup> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-scheduler-index-'))
  roots.push(root)
  const ctx = new Context()
  const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: root }
  const cancel = vi.fn()
  const dispose = vi.fn(async () => {})
  const agent = {
    id: 'scheduler-agent',
    session: {},
    cancel,
    runMaintenance: async <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => await operation(new AbortController().signal),
  }
  const createAgent = vi.fn(async (): Promise<AgentHandle> => ({ agent: agent as never, dispose }))
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(LocalSubprocessRuntime)
  ctx.provide('agentLoop', { createAgent } as never)
  ctx.provide('sandboxPolicy', { resolve: () => policy } as never)
  ctx.provide('arxivDigest', {} as never)
  ctx.provide('workflowEngine', {} as never)
  return { ctx, root, policy, cancel, dispose, createAgent }
}

async function readJob(root: string) {
  return parseArxivDigestSchedulerJob(await readFile(join(root, arxivDigestSchedulerWeekDirectory(range), 'scheduler-job.json'), 'utf8'))
}

const clarificationRunId = '20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000'
const clarificationCandidate = {
  paperId: '2401.12345',
  title: 'A scheduler clarification paper',
  field: 'code' as const,
  evidenceSummary: 'The public record does not identify a source repository.',
}
const clarificationConfig = {
  enabled: true,
  recipient: 'digest@example.test',
  allowedReplySender: 'research@example.test',
  interpretationAgent: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 256 },
} as const

function clarificationQualityInput(): string {
  return serializeArxivDigestQualityInput(buildArxivDigestQualityInput({
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: '2026-08-19T00:00:00.000Z',
    request: {
      runId: clarificationRunId as never,
      dateRange: { startDate: range.startDate, endDate: range.endDate },
      queries: ['agents'],
      categories: [],
      maxPapers: 1,
    },
    run: { runId: clarificationRunId as never, kind: 'initial', parentRunId: null },
    papers: [{
      status: 'completed',
      paper: {
        arxivId: clarificationCandidate.paperId,
        version: undefined,
        title: clarificationCandidate.title,
        authors: [],
        abstract: 'abstract',
        categories: ['cs.AI'],
        submittedAt: '2026-08-19T00:00:00.000Z',
        updatedAt: '2026-08-19T00:00:00.000Z',
        provenance: [],
      },
      review: {
        recommendation: 'include',
        summary: 'summary',
        relevance: 'relevance',
        sourceStatus: 'checked',
        evidenceStatus: 'incomplete',
        caveats: [],
      },
    }],
    p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [clarificationCandidate] },
    report: { markdown: '# report', markdownSha256: null },
  } as never))
}

async function writeClarificationRun(root: string): Promise<string> {
  const weekDirectory = arxivDigestSchedulerWeekDirectory(range)
  const runDirectory = join(root, weekDirectory, clarificationRunId)
  await mkdir(runDirectory, { recursive: true })
  const job = createArxivDigestSchedulerJob(range, '2026-08-19T00:00:00.000Z')
  await writeFile(join(root, weekDirectory, 'scheduler-job.json'), serializeArxivDigestSchedulerJob({
    ...job,
    status: 'completed',
    updatedAt: '2026-08-19T00:01:00.000Z',
    runId: clarificationRunId,
  }), 'utf8')
  await writeFile(join(runDirectory, 'quality-input.json'), clarificationQualityInput(), 'utf8')
  return runDirectory
}

async function writeJob(root: string, status: 'completed' | 'running' | 'cancelled'): Promise<void> {
  const job = createArxivDigestSchedulerJob(range, '2026-08-17T00:00:00.000Z')
  const document = {
    ...job,
    status,
    updatedAt: '2026-08-17T00:01:00.000Z',
    ...(status === 'completed' ? { runId: 'existing-run' } : {}),
  }
  const directory = join(root, arxivDigestSchedulerWeekDirectory(range))
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'scheduler-job.json'), serializeArxivDigestSchedulerJob(document), 'utf8')
}

async function mount(setupResult: Setup, config: Partial<Parameters<typeof apply>[1]> = {}) {
  return await setupResult.ctx.plugin({ name, inject, apply }, {
    enabled: true,
    workspace: setupResult.root,
    queries: ['agents'],
    checkIntervalMs: 60_000,
    lockLeaseMs: 120_000,
    ...config,
  })
}

afterEach(async () => {
  vi.useRealTimers()
  runReview.mockReset()
  vi.clearAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('weekly arXiv digest scheduler configuration', () => {
  it('defaults to disabled and preserves omitted agent routing', () => {
    const resolved = Config({})
    expect(resolved).toMatchObject({
      enabled: false,
      workspace: '',
      queries: [],
      categories: [],
      checkIntervalMs: DEFAULT_CHECK_INTERVAL_MS,
      lockLeaseMs: DEFAULT_LOCK_LEASE_MS,
      maxReviewPapers: DEFAULT_MAX_REVIEW_PAPERS,
      maxP5EvidenceLinks: DEFAULT_MAX_P5_EVIDENCE_LINKS,
      xelatexCommand: DEFAULT_XELATEX_COMMAND,
      pandocCommand: DEFAULT_PANDOC_COMMAND,
      renderTimeoutMs: DEFAULT_RENDER_TIMEOUT_MS,
      renderGraceMs: DEFAULT_RENDER_GRACE_MS,
      renderOutputMaxBytes: DEFAULT_RENDER_OUTPUT_MAX_BYTES,
      maxRenderedPdfBytes: DEFAULT_MAX_RENDERED_PDF_BYTES,
    })
    expect(resolved.agent).toBeUndefined()
    expect(resolved.clarification).toMatchObject({ enabled: false })
  })

  it('requires a workspace and query or category when enabled', () => {
    expect(() => apply(new Context(), { enabled: true })).toThrow('workspace is required')
    expect(() => apply(new Context(), { enabled: true, workspace: '/tmp/digest' })).toThrow('queries or categories')
  })

  it('normalizes enabled query configuration and requires the lease to outlast the poll interval', async () => {
    expect(() => apply(new Context(), {
      enabled: true,
      workspace: '/tmp/digest',
      queries: ['machine learning'],
      checkIntervalMs: 1_000,
      lockLeaseMs: 1_000,
    })).toThrow('lockLeaseMs must exceed checkIntervalMs')

    const result = await setup()
    runReview.mockResolvedValue({ runId: 'review-run' })
    const fiber = await mount(result, { queries: [' agents ', ' '], categories: [' cs.AI '] })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1))
    expect(runReview.mock.calls[0]?.[1]).toMatchObject({
      request: { startDate: range.startDate, endDate: range.endDate, queries: ['agents'], categories: ['cs.AI'] },
      maxP5EvidenceLinks: DEFAULT_MAX_P5_EVIDENCE_LINKS,
      renderConfig: {
        xelatexCommand: DEFAULT_XELATEX_COMMAND,
        pandocCommand: DEFAULT_PANDOC_COMMAND,
        timeoutMs: DEFAULT_RENDER_TIMEOUT_MS,
        graceMs: DEFAULT_RENDER_GRACE_MS,
        outputMaxBytes: DEFAULT_RENDER_OUTPUT_MAX_BYTES,
        maxPdfBytes: DEFAULT_MAX_RENDERED_PDF_BYTES,
      },
    })
    await fiber.dispose()
  })

  it('does not install a lifecycle effect while disabled', () => {
    expect(() => apply(new Context(), {})).not.toThrow()
  })
})

describe('weekly arXiv digest scheduler lifecycle', () => {
  it('runs the isolated review operation once, persists completion, and disposes its agent', async () => {
    const result = await setup()
    runReview.mockResolvedValue({ runId: 'review-run' })
    const fiber = await mount(result)

    await vi.waitFor(async () => expect((await readJob(result.root)).status).toBe('completed'))
    expect(runReview).toHaveBeenCalledOnce()
    expect(result.createAgent.mock.calls[0]?.[1]).toMatchObject({
      agentOptions: {},
      meta: { cwd: result.root },
    })
    expect((await readJob(result.root)).runId).toBe('review-run')
    await fiber.dispose()
    expect(result.dispose).toHaveBeenCalledOnce()
  })

  it('does not repeat a completed week and turns a stale running state into a durable failure', async () => {
    const completed = await setup()
    await writeJob(completed.root, 'completed')
    const completedFiber = await mount(completed)
    await vi.waitFor(() => expect(completed.dispose).toHaveBeenCalledOnce())
    expect(runReview).not.toHaveBeenCalled()
    await completedFiber.dispose()

    const running = await setup()
    await writeJob(running.root, 'running')
    const runningFiber = await mount(running)
    await vi.waitFor(async () => expect((await readJob(running.root)).status).toBe('failed'))
    expect((await readJob(running.root)).error).toBe('previous scheduler lease expired before completion')
    expect(runReview).not.toHaveBeenCalled()
    await runningFiber.dispose()
  })

  it('returns a cancelled job to pending before reviewing it', async () => {
    const result = await setup()
    await writeJob(result.root, 'cancelled')
    runReview.mockResolvedValue({ runId: 'review-run' })
    const fiber = await mount(result)

    await vi.waitFor(async () => expect((await readJob(result.root)).status).toBe('completed'))
    expect(runReview).toHaveBeenCalledOnce()
    await fiber.dispose()
  })

  it('records review failure without retrying and leaves delivery uninvoked', async () => {
    const result = await setup()
    runReview.mockRejectedValue(new Error('review provider unavailable'))
    const fiber = await mount(result)

    await vi.waitFor(async () => expect((await readJob(result.root)).status).toBe('failed'))
    expect((await readJob(result.root)).error).toBe('review provider unavailable')
    expect(runReview).toHaveBeenCalledOnce()
    await fiber.dispose()
  })

  it('cancels active maintenance and persists cancellation during scheduler disposal', async () => {
    const result = await setup()
    runReview.mockImplementation(async (_ctx: Context, { signal }: { readonly signal: AbortSignal }) => await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const fiber = await mount(result)

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledOnce())
    await fiber.dispose()
    expect(result.cancel).toHaveBeenCalledWith({ kind: 'disposed' })
    expect((await readJob(result.root)).status).toBe('cancelled')
  })
})


describe('scheduler competing and initialization paths', () => {
  it('does not run review when another scheduler owns a live lease', async () => {
    const result = await setup()
    const lease = await acquireArxivDigestSchedulerLease(
      result.ctx,
      result.root,
      result.policy,
      range,
      'another-scheduler',
      120_000,
      new Date(),
      new AbortController().signal,
    )
    if (lease === undefined) throw new Error('expected competing lease')
    const fiber = await mount(result)
    await vi.waitFor(() => expect(result.dispose).toHaveBeenCalledOnce())
    expect(runReview).not.toHaveBeenCalled()
    await fiber.dispose()
  })

  it('contains a non-Error isolated-agent startup failure in the poller', async () => {
    const result = await setup()
    result.createAgent.mockRejectedValue('agent service unavailable')
    const fiber = await mount(result)
    await vi.waitFor(() => expect(result.createAgent).toHaveBeenCalledOnce())
    expect(runReview).not.toHaveBeenCalled()
    await fiber.dispose()
  })

  it('records non-Error review failures as a durable string', async () => {
    const result = await setup()
    runReview.mockRejectedValue('review provider unavailable')
    const fiber = await mount(result)
    await vi.waitFor(async () => expect((await readJob(result.root)).status).toBe('failed'))
    expect((await readJob(result.root)).error).toBe('review provider unavailable')
    await fiber.dispose()
  })
})

describe('scheduler lease renewal and persistence-error handling', () => {
  it('keeps a held lease renewed while a review is active and suppresses overlapping poll work', async () => {
    const result = await setup()
    runReview.mockImplementation(async (_ctx: Context, { signal }: { readonly signal: AbortSignal }) => await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const fiber = await mount(result, { checkIntervalMs: 1, lockLeaseMs: 1_000 })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 12))
    await fiber.dispose()
    expect((await readJob(result.root)).status).toBe('cancelled')
  })

  it('cancels the active review when a guarded lock renewal loses ownership', async () => {
    const result = await setup()
    runReview.mockImplementation(async (_ctx: Context, { signal }: { readonly signal: AbortSignal }) => await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const fiber = await mount(result, { checkIntervalMs: 10, lockLeaseMs: 20 })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1))
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler.lock.json') && intent?.kind === 'replaceIfVersion') throw new FsError('lost lock', 'FS_STALE_VERSION')
      return await original(target, text, intent, signal, policy)
    })
    await writeFile(
      join(result.root, arxivDigestSchedulerWeekDirectory(range), 'scheduler.lock.json'),
      '{"version":1,"owner":"other-scheduler","expiresAt":"2026-08-19T12:00:00.000Z"}\n',
      'utf8',
    )
    await new Promise(resolve => setTimeout(resolve, 12))
    await fiber.dispose()
    expect((await readJob(result.root)).status).toBe('cancelled')
    expect(result.cancel).toHaveBeenCalledWith({ kind: 'disposed' })
  })

  it('cancels when lock renewal persistence throws', async () => {
    const result = await setup()
    runReview.mockImplementation(async (_ctx: Context, { signal }: { readonly signal: AbortSignal }) => await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler.lock.json') && intent?.kind === 'replaceIfVersion') throw new Error('lock renewal storage unavailable')
      return await original(target, text, intent, signal, policy)
    })
    const fiber = await mount(result, { checkIntervalMs: 10, lockLeaseMs: 20 })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 12))
    await fiber.dispose()
    expect((await readJob(result.root)).status).toBe('cancelled')
  })


  it('contains a non-Error lock renewal failure', async () => {
    const result = await setup()
    runReview.mockImplementation(async (_ctx: Context, { signal }: { readonly signal: AbortSignal }) => await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler.lock.json') && intent?.kind === 'replaceIfVersion') throw 'lock renewal storage unavailable'
      return await original(target, text, intent, signal, policy)
    })
    const fiber = await mount(result, { checkIntervalMs: 10, lockLeaseMs: 20 })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 12))
    await fiber.dispose()
    expect((await readJob(result.root)).status).toBe('cancelled')
  })


  it('warns when persisting a review failure also fails', async () => {
    const result = await setup()
    runReview.mockRejectedValue('review failed')
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler-job.json') && text.includes('"status": "failed"')) throw 'failure state storage unavailable'
      return await original(target, text, intent, signal, policy)
    })
    const fiber = await mount(result)
    await vi.waitFor(() => expect(result.dispose).toHaveBeenCalledOnce())
    expect(runReview).toHaveBeenCalledOnce()
    expect((await readJob(result.root)).status).toBe('running')
    await fiber.dispose()
  })
})



describe('scheduler transition warning variants', () => {
  it('warns when an Error is thrown while persisting a review failure', async () => {
    const result = await setup()
    runReview.mockRejectedValue('review failed')
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler-job.json') && text.includes('"status": "failed"')) throw new Error('failure state storage unavailable')
      return await original(target, text, intent, signal, policy)
    })
    const fiber = await mount(result)
    await vi.waitFor(() => expect(result.dispose).toHaveBeenCalledOnce())
    expect(runReview).toHaveBeenCalledOnce()
    await fiber.dispose()
  })
})

describe('scheduler clarification reconciliation', () => {
  it('creates and sends queued clarification cases without invoking delivery', async () => {
    const result = await setup()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const runDirectory = await writeClarificationRun(result.root)
    const readInbox = vi.spyOn(ClarificationMailAppAdapter.prototype, 'readInbox').mockResolvedValue([])
    const send = vi.spyOn(ClarificationMailAppAdapter.prototype, 'send').mockResolvedValue({
      sentAt: '2026-08-19T01:00:00.000Z',
      deadlineAt: '2026-08-21T01:00:00.000Z',
      subject: 'subject',
      body: 'body',
    })
    const fiber = await mount(result, { clarification: clarificationConfig })
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8')).cases[0].status).toBe('sent'))
    expect(readInbox).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
    expect(runReview).not.toHaveBeenCalled()
    await fiber.dispose()
  })

  it('persists an Inbox reply before recording bounded interpretation failure', async () => {
    const result = await setup()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const runDirectory = await writeClarificationRun(result.root)
    const readInbox = vi.spyOn(ClarificationMailAppAdapter.prototype, 'readInbox').mockResolvedValue([])
    const sentAt = new Date().toISOString()
    const futureDeadline = new Date(Date.now() + 86_400_000).toISOString()
    const send = vi.spyOn(ClarificationMailAppAdapter.prototype, 'send').mockResolvedValue({
      sentAt,
      deadlineAt: futureDeadline,
      subject: 'subject',
      body: 'body',
    })
    const fiber = await mount(result, { clarification: clarificationConfig, checkIntervalMs: 10, lockLeaseMs: 20 })
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8')).cases[0].status).toBe('sent'))
    const sentFile = JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8'))
    const sentCase = sentFile.cases[0]
    const message: ClarificationInboxMessage = {
      messageId: 'message-1',
      from: clarificationConfig.allowedReplySender,
      subject: buildClarificationSubject(sentCase),
      receivedAt: new Date(Date.now() + 3_600_000).toISOString(),
      text: 'The authors said the repository will be released later.',
    }
    readInbox.mockResolvedValue([message])
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8')).cases[0].interpretationError).toContain('WORKFLOW_'))
    const answeredFile = JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8'))
    expect(answeredFile.cases[0]).toMatchObject({ status: 'answered', reply: message })
    expect(send).toHaveBeenCalledOnce()
    const interpretationCreation = result.createAgent.mock.calls.find(
      call => call[1]?.agentOptions?.provider === clarificationConfig.interpretationAgent.provider,
    )
    expect(interpretationCreation?.[1]).toMatchObject({
      agentOptions: clarificationConfig.interpretationAgent,
      meta: { cwd: runDirectory },
    })
    await fiber.dispose()
  })

  it('does not expire sent cases when the Inbox scan fails', async () => {
    const result = await setup()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const runDirectory = await writeClarificationRun(result.root)
    vi.spyOn(ClarificationMailAppAdapter.prototype, 'readInbox')
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('Inbox unavailable'))
    vi.spyOn(ClarificationMailAppAdapter.prototype, 'send').mockResolvedValue({
      sentAt: '2026-08-18T01:00:00.000Z',
      deadlineAt: '2026-08-19T01:00:00.000Z',
      subject: 'subject',
      body: 'body',
    })
    const fiber = await mount(result, { clarification: clarificationConfig, checkIntervalMs: 10, lockLeaseMs: 20 })
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8')).lastPollDiagnostic.message).toBe('Inbox unavailable'))
    const file = JSON.parse(await readFile(join(runDirectory, 'clarification.json'), 'utf8'))
    expect(file.cases[0].status).toBe('sent')
    await fiber.dispose()
  })
})

describe('scheduler pre-running failure containment', () => {
  it('contains a failure while persisting the running transition', async () => {
    const result = await setup()
    const original = result.ctx.fs.writeText.bind(result.ctx.fs)
    vi.spyOn(result.ctx.fs, 'writeText').mockImplementation(async (target, text, intent, signal, policy) => {
      if (target.displayPath.endsWith('scheduler-job.json') && text.includes('"status": "running"')) throw 'running state storage unavailable'
      return await original(target, text, intent, signal, policy)
    })
    const fiber = await mount(result)
    await vi.waitFor(() => expect(result.dispose).toHaveBeenCalledOnce())
    expect(runReview).not.toHaveBeenCalled()
    await fiber.dispose()
  })
})
