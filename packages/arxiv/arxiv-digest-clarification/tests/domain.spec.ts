import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLARIFICATION_DEADLINE_MS,
  ClarificationConfigError,
  appendMissingClarificationCases,
  createClarificationCase,
  createClarificationFile,
  markClarificationCaseAnswered,
  markClarificationCaseError,
  markClarificationCaseSent,
  markClarificationCaseUnknown,
  parseClarificationFile,
  recordClarificationInterpretation,
  recordClarificationInterpretationError,
  resolveClarificationConfig,
  serializeClarificationFile,
  synchronizeClarificationCasesFromQualityInput,
  validateClarificationConfig,
  type ClarificationCandidate,
  type ClarificationCase,
  type ClarificationConfig,
  type ClarificationFile,
} from '../src/index.ts'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'

const enabled = {
  enabled: true,
  recipient: ' digest@example.test ',
  allowedReplySender: ' research@example.test ',
  interpretationAgent: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 512 },
} as const
const candidate: ClarificationCandidate = {
  paperId: '2401.12345',
  title: 'A bounded clarification paper',
  field: 'code',
  evidenceSummary: 'The public record does not identify a source repository.',
}
const createdAt = '2026-08-19T00:00:00.000Z'
const sentAt = '2026-08-19T01:00:00.000Z'
const deadlineAt = '2026-08-20T01:00:00.000Z'
const caseIdentity = () => ({
  caseId: '123e4567-e89b-12d3-a456-426614174000' as never,
  token: '123E4567E89B12D3A456426614174000' as never,
})

const invalidEnabledConfigs: readonly (readonly [ClarificationConfig, ClarificationConfigError['code']])[] = [
  [{ enabled: true, allowedReplySender: enabled.allowedReplySender, interpretationAgent: enabled.interpretationAgent }, 'CONFIG_RECIPIENT_REQUIRED'],
  [{ ...enabled, recipient: 'not-an-address' }, 'CONFIG_RECIPIENT_INVALID'],
  [{ enabled: true, recipient: enabled.recipient, interpretationAgent: enabled.interpretationAgent }, 'CONFIG_ALLOWED_REPLY_SENDER_REQUIRED'],
  [{ ...enabled, allowedReplySender: 'not-an-address' }, 'CONFIG_ALLOWED_REPLY_SENDER_INVALID'],
  [{ enabled: true, recipient: enabled.recipient, allowedReplySender: enabled.allowedReplySender }, 'CONFIG_INTERPRETATION_AGENT_REQUIRED'],
  [{ ...enabled, interpretationAgent: { model: 'deepseek-chat', maxTokens: 512 } }, 'CONFIG_INTERPRETATION_AGENT_PROVIDER_REQUIRED'],
  [{ ...enabled, interpretationAgent: { provider: 'deepseek', maxTokens: 512 } }, 'CONFIG_INTERPRETATION_AGENT_MODEL_REQUIRED'],
  [{ ...enabled, interpretationAgent: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 0 } }, 'CONFIG_INTERPRETATION_AGENT_MAX_TOKENS_REQUIRED'],
]

function queuedCase(overrides: Partial<ClarificationCase> = {}): ClarificationCase {
  return { ...createClarificationCase(candidate, createdAt, caseIdentity()), ...overrides }
}

function qualityInput(candidates: readonly ClarificationCandidate[]) {
  return serializeArxivDigestQualityInput(buildArxivDigestQualityInput({
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: createdAt,
    request: {
      runId: '20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000' as never,
      dateRange: { startDate: '2026-08-10', endDate: '2026-08-16' },
      queries: ['agents'],
      categories: [],
      maxPapers: 1,
    },
    run: {
      runId: '20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000' as never,
      kind: 'initial',
      parentRunId: null,
    },
    papers: [...new Map(candidates.map(item => [item.paperId, item])).values()].map(item => ({
      status: 'completed',
      paper: {
        arxivId: item.paperId,
        version: undefined,
        title: item.title,
        authors: [],
        abstract: 'abstract',
        categories: ['cs.AI'],
        submittedAt: createdAt,
        updatedAt: createdAt,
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
    })),
    p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [...candidates] },
    report: { markdown: '# report', markdownSha256: null },
  } as never))
}

const roots: string[] = []
const policy = (root: string): SandboxExecutionPolicy => ({ mode: 'workspace-write', workspaceRoot: root })

async function setupQualityInput(candidates: readonly ClarificationCandidate[] = [candidate]): Promise<{
  readonly root: string
  readonly runDirectory: string
  readonly first: Context
  readonly second: Context
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-clarification-'))
  roots.push(root)
  const runDirectory = join(root, 'arxiv-digests/2026-08-10_2026-08-16/20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000')
  await mkdir(runDirectory, { recursive: true })
  await writeFile(join(runDirectory, 'quality-input.json'), qualityInput(candidates), 'utf8')
  const first = new Context()
  const second = new Context()
  await Promise.all([
    first.plugin(LocalFileSystem, { cwd: root }),
    second.plugin(LocalFileSystem, { cwd: root }),
  ])
  return { root, runDirectory, first, second }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('arXiv digest clarification configuration', () => {
  it('defaults to disabled without inspecting the host platform', () => {
    expect(resolveClarificationConfig({})).toEqual({ enabled: false })
  })

  it('normalizes a complete macOS configuration', () => {
    expect(validateClarificationConfig(enabled, { platform: 'darwin' })).toEqual({
      enabled: true,
      recipient: 'digest@example.test',
      allowedReplySender: 'research@example.test',
      interpretationAgent: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 512 },
    })
  })

  it.each(invalidEnabledConfigs)('reports %s for invalid enabled configuration', (config, code) => {
    expect(() => validateClarificationConfig(config, { platform: 'darwin' })).toThrow(expect.objectContaining({ code }))
  })

  it('rejects enabled configuration outside macOS', () => {
    expect(() => validateClarificationConfig(enabled, { platform: 'linux' })).toThrow(expect.objectContaining({ code: 'CONFIG_UNSUPPORTED_PLATFORM' }))
  })

  it('reserves a fixed one-day response window and run-local durable filename', async () => {
    const { clarificationFilePath } = await import('../src/index.ts')
    expect(CLARIFICATION_DEADLINE_MS).toBe(86_400_000)
    expect(clarificationFilePath('arxiv-digests/2026-08-10_2026-08-16/run')).toBe('arxiv-digests/2026-08-10_2026-08-16/run/clarification.json')
    expect(() => clarificationFilePath('   ')).toThrow('run directory is required')
  })
})

describe('arXiv clarification domain and durable format', () => {
  it('creates random opaque queued cases and deduplicates paper fields', () => {
    const file = createClarificationFile('20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000' as never)
    const first = appendMissingClarificationCases(file, [candidate, candidate], createdAt, caseIdentity)
    expect(first.created).toHaveLength(1)
    expect(first.file.cases[0]).toMatchObject({ paperId: candidate.paperId, field: candidate.field, status: 'queued', createdAt })
    const second = appendMissingClarificationCases(first.file, [candidate], createdAt, caseIdentity)
    expect(second.created).toHaveLength(0)
    expect(second.file).toBe(first.file)
  })

  it('guards the planned lifecycle and preserves the original reply during interpretation', () => {
    const queued = queuedCase()
    const sent = markClarificationCaseSent(queued, sentAt, deadlineAt)
    const reply = { receivedAt: sentAt, from: 'research@example.test', subject: `[DSH-CLARIFY:${sent.token}]`, text: 'The source is available at https://example.test/repo.' }
    const answered = markClarificationCaseAnswered(sent, reply)
    const interpreted = recordClarificationInterpretation(answered, { status: 'provided', value: 'https://example.test/repo', confidence: 'high', summary: 'The user supplied a repository URL.', needsVerification: true })
    expect(interpreted.reply).toEqual(reply)
    expect(interpreted.interpretation?.needsVerification).toBe(true)
    expect(recordClarificationInterpretationError(answered, 'model unavailable').interpretationError).toBe('model unavailable')
    expect(markClarificationCaseUnknown(sent).status).toBe('unknown')
    expect(markClarificationCaseError(queued, 'Mail.app unavailable').status).toBe('error')
    expect(() => markClarificationCaseUnknown(queued)).toThrow('cannot transition')
    expect(() => recordClarificationInterpretation(queued, interpreted.interpretation!)).toThrow('cannot transition')
  })

  it('round-trips the versioned durable document and rejects duplicate identities', () => {
    const sent = markClarificationCaseSent(queuedCase(), sentAt, deadlineAt)
    const file: ClarificationFile = {
      formatVersion: 1,
      runId: '20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000' as never,
      cases: [sent],
      lastPollDiagnostic: { at: sentAt, message: 'temporary inbox failure' },
    }
    expect(parseClarificationFile(serializeClarificationFile(file))).toEqual(file)
    expect(() => parseClarificationFile(JSON.stringify({ ...file, cases: [sent, sent] }))).toThrow('duplicates caseId')
    expect(() => parseClarificationFile(JSON.stringify({ ...file, cases: [{ ...sent, status: 'queued' }] }))).toThrow('queued cases')
    expect(() => parseClarificationFile(JSON.stringify({ ...file, cases: [{ ...sent, reply: { receivedAt: sentAt, from: 'x', subject: 'x', text: 'x'.repeat(32_769) } }] }))).toThrow('UTF-8 bytes')
  })
})

describe('arXiv clarification guarded persistence', () => {
  it('creates one clarification file across concurrent scheduler instances', async () => {
    const { root, runDirectory, first, second } = await setupQualityInput()
    const createIdentity = (() => {
      let counter = 0
      return () => {
        counter += 1
        return {
          caseId: `${counter}23e4567-e89b-12d3-a456-426614174000`.slice(0, 36) as never,
          token: `${counter}23E4567E89B12D3A456426614174000`.slice(0, 32) as never,
        }
      }
    })()
    const [left, right] = await Promise.all([
      synchronizeClarificationCasesFromQualityInput(
        first,
        runDirectory,
        policy(root),
        createdAt,
        new AbortController().signal,
        createIdentity,
      ),
      synchronizeClarificationCasesFromQualityInput(
        second,
        runDirectory,
        policy(root),
        createdAt,
        new AbortController().signal,
        createIdentity,
      ),
    ])
    expect(left.cases).toHaveLength(1)
    expect(right).toEqual(left)
    expect(parseClarificationFile(await first.fs.readText(await first.fs.resolve(`${runDirectory}/clarification.json`)))).toEqual(left)
  })

  it('extends an existing file from newly persisted quality candidates without changing existing cases', async () => {
    const setup = await setupQualityInput()
    const first = await synchronizeClarificationCasesFromQualityInput(
      setup.first,
      setup.runDirectory,
      policy(setup.root),
      createdAt,
      new AbortController().signal,
      caseIdentity,
    )
    const secondCandidate = { ...candidate, paperId: '2401.12346', title: 'Another paper', field: 'data' as const }
    await writeFile(join(setup.runDirectory, 'quality-input.json'), qualityInput([candidate, secondCandidate]), 'utf8')
    const second = await synchronizeClarificationCasesFromQualityInput(
      setup.second,
      setup.runDirectory,
      policy(setup.root),
      sentAt,
      new AbortController().signal,
      () => ({
        caseId: '223e4567-e89b-12d3-a456-426614174000' as never,
        token: '223E4567E89B12D3A456426614174000' as never,
      }),
    )
    expect(second.cases).toHaveLength(2)
    expect(second.cases[0]).toEqual(first.cases[0])
    expect(second.cases[1]).toMatchObject({ paperId: '2401.12346', field: 'data', status: 'queued', createdAt: sentAt })
  })
})
