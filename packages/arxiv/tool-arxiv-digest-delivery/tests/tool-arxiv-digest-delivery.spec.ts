import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import DeliveryRuntime from '@deepseek-ai/dsh-delivery'
import type { DeliveryProvider, EmailDeliveryRequest } from '@deepseek-ai/dsh-delivery'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { CallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import {
  ArxivDigestRunId,
  createArxivDigestManifest,
  serializeArxivDigestEvidence,
  serializeArxivDigestManifest,
  ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
  ARXIV_DIGEST_ASSET_INDEX_VERSION,
  serializeArxivDigestAssetIndex,
  buildArxivDigestQualityInput,
  serializeArxivDigestQualityInput,
  sha256Text,
  renderArxivDigestMarkdown,
  renderArxivDigestTex,
  type ArxivDigestEvidenceV3,
} from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import { ArxivDigestDeliveryError } from '../src/validation.ts'
import * as ToolArxivDigestDelivery from '../src/index.ts'

const roots: string[] = []
const startDate = '2026-08-01'
const endDate = '2026-08-07'
const runId = ArxivDigestRunId('20260818T000000.000Z-123e4567-e89b-12d3-a456-426614174000')
const runDirectory = `arxiv-digests/${startDate}_${endDate}/${runId}`
const reportName = 'report.md'
const reportTexName = 'report.tex'
const evidenceName = 'evidence.json'
const qualityInputName = 'quality-input.json'
const assetIndexName = 'asset-index.json'
const manifestName = 'manifest.json'
const reportPath = `${runDirectory}/${reportName}`
const reportTexPath = `${runDirectory}/${reportTexName}`
const evidencePath = `${runDirectory}/${evidenceName}`
const qualityInputPath = `${runDirectory}/${qualityInputName}`
const assetIndexPath = `${runDirectory}/${assetIndexName}`
const manifestPath = `${runDirectory}/${manifestName}`
const receipt = { id: 'delivery-1', provider: 'test', transport: 'test', acceptedAt: '2026-08-18T00:00:00.000Z' }

function session(cwd: string): Session {
  const id = SessionId('digest-delivery-tool-test')
  return Session.create(id, undefined, { version: 0, id, createdAt: 0, cwd })
}

function evidence(markdownSha256: string): ArxivDigestEvidenceV3 {
  return {
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: '2026-08-18T00:00:00.000Z',
    run: { runId, kind: 'initial' },
    request: {
      dateRange: { startDate, endDate },
      queries: ['agents'],
      categories: ['cs.AI'],
    },
    discovery: {
      queries: [],
      discoveredPapers: 0,
      selectedPapers: 0,
      agentsStarted: 0,
      truncated: false,
    },
    selector: {
      status: 'completed',
      candidates: [],
      results: [],
      selectedPaperKeys: [],
      maxReviewPapers: 8,
      reviewCapApplied: false,
    },
    papers: [],
    p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
    revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
    report: { markdownSha256 },
  }
}

async function setup(options: {
  approval?: 'allowed-once' | 'rejected' | (() => Promise<'allowed-once' | 'rejected'>)
  provider?: DeliveryProvider
  writeArtifacts?: boolean
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-delivery-tool-'))
  roots.push(root)
  const seedEvidence = evidence('0'.repeat(64))
  const assetIndexText = serializeArxivDigestAssetIndex({
    schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
    version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
    generatedAt: seedEvidence.generatedAt,
    runId: seedEvidence.run.runId,
    assets: [],
  })
  const assetIndexDocument = JSON.parse(assetIndexText) as { assets: ArxivDigestEvidenceV3['p5']['assets'] }
  const report = renderArxivDigestMarkdown(seedEvidence, assetIndexDocument.assets as never)
  const reportHash = createHash('sha256').update(report).digest('hex')
  const evidenceDocument = evidence(reportHash)
  const evidenceText = serializeArxivDigestEvidence(evidenceDocument)
  const reportTex = renderArxivDigestTex(evidenceDocument, assetIndexDocument.assets as never)
  const qualityInputText = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidenceDocument))
  const manifest = createArxivDigestManifest({
    evidence: evidenceDocument,
    reportPath,
    reportTexPath,
    pdfPath: null,
    evidencePath,
    qualityInputPath,
    assetIndexPath,
    manifestPath,
    reportSha256: reportHash,
    reportTexSha256: sha256Text(reportTex),
    pdfSha256: null,
    render: { status: 'unavailable', renderer: null, attempts: [] },
    evidenceSha256: sha256Text(evidenceText),
    qualityInputSha256: sha256Text(qualityInputText),
    assetIndexSha256: sha256Text(assetIndexText),
  })
  if (options.writeArtifacts !== false) {
    await mkdir(join(root, runDirectory), { recursive: true })
    await writeFile(join(root, reportPath), report)
    await writeFile(join(root, reportTexPath), reportTex)
    await writeFile(join(root, evidencePath), evidenceText)
    await writeFile(join(root, qualityInputPath), qualityInputText)
    await writeFile(join(root, assetIndexPath), assetIndexText)
    await writeFile(join(root, manifestPath), serializeArxivDigestManifest(manifest))
  }

  const ctx = new Context()
  const approvalRequest = vi.fn(async () => typeof options.approval === 'function' ? options.approval() : options.approval ?? 'allowed-once')
  Object.defineProperty(ctx, 'approval', { value: { request: approvalRequest } })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  const delivery = new DeliveryRuntime(ctx)
  const deliver = vi.fn(async (_request: EmailDeliveryRequest, _signal?: AbortSignal) => receipt)
  const provider = options.provider ?? {
    id: 'test',
    available: () => true,
    deliver,
  }
  delivery.registerProvider(provider)
  const toolFiber = await ctx.plugin(ToolArxivDigestDelivery)
  const parentSession = session(root)
  const parent = { id: parentSession.id, options: {}, session: parentSession } as unknown as Agent
  return { ctx, root, reportHash, approvalRequest, deliver, parent, toolFiber }
}

function execute(
  ctx: Context,
  parent: Agent,
  selector: Record<string, string> = { runId },
  signal: AbortSignal = new AbortController().signal,
) {
  return ctx.tools.execute({
    name: 'arxiv_digest_deliver',
    arguments: {
      ...selector,
      to: [' reader@example.com '],
      subject: 'Digest',
      text: 'Please see the attached digest.',
    },
    callId: CallId('delivery-call-1'),
    agent: parent,
    signal,
  })
}

let previewCallNumber = 0

function preview(ctx: Context, parent: Agent, selector: Record<string, string> = { runId }) {
  previewCallNumber += 1
  return ctx.tools.execute({
    name: 'arxiv_digest_delivery_preview',
    arguments: { ...selector, to: [' reader@example.com '], subject: 'Digest' },
    callId: CallId(`delivery-preview-${previewCallNumber}`),
    agent: parent,
    signal: new AbortController().signal,
  })
}

async function receiptDocument(root: string): Promise<unknown> {
  return JSON.parse(await readFile(join(root, runDirectory, 'delivery-receipt.json'), 'utf8')) as unknown
}

function resultText(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('arXiv digest delivery tool', () => {
  it('registers a selector schema and approval-gated prompt guidance', async () => {
    const { ctx } = await setup()
    const schema = ctx.tools.schemas().find(value => value.name === 'arxiv_digest_deliver')
    const previewSchema = ctx.tools.schemas().find(value => value.name === 'arxiv_digest_delivery_preview')
    expect(schema?.parameters).toMatchObject({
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
    expect(previewSchema?.parameters).toMatchObject({ required: ['to', 'subject'], properties: { runId: { type: 'string' }, to: { type: 'array' }, subject: { type: 'string' } } })
    expect(previewSchema?.parameters.properties).not.toHaveProperty('text')
    expect(schema?.parameters.properties).not.toHaveProperty('attachments')
    expect(schema?.parameters.properties).not.toHaveProperty('path')
    expect((await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'tool:arxiv_digest_delivery')?.text)
      .toContain('exactly one selector')
  })

  it('delivers only the manifest-selected workspace artifact pair after approval', async () => {
    const { ctx, root, approvalRequest, deliver, parent } = await setup()
    const result = await execute(ctx, parent)
    expect(result).toMatchObject({ isError: false })
    if (result.isError) throw new Error(resultText(result))
    const value = result.value
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('delivery result must be an object')
    expect(typeof (value as { readonly deliveryId?: unknown }).deliveryId).toBe('string')
    expect(value).toMatchObject({
      runId,
      transport: receipt.transport,
      acceptedAt: receipt.acceptedAt,
      recipientCount: 1,
      attachments: [
        { name: 'report.md', sha256: expect.any(String) },
        { name: 'evidence.json', sha256: expect.any(String) },
      ],
      reused: false,
      idempotencyKey: expect.stringMatching(/^dsh\.arxiv-digest\.delivery\./),
    })
    expect(resultText(result)).toContain('Attachments: report.md, evidence.json')
    expect(JSON.stringify(result)).not.toContain(root)
    expect(JSON.stringify(result)).not.toContain('Private digest body')
    expect(approvalRequest).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenCalledOnce()
    const call = deliver.mock.calls[0]
    if (call === undefined) throw new Error('delivery provider was not called')
    const request = call[0]
    const signal = call[1]
    expect(request).toMatchObject({ to: ['reader@example.com'] })
    expect(request.attachments.map(attachment => basename(attachment.path))).toEqual(['report.md', 'evidence.json'])
    expect(signal).toBeInstanceOf(AbortSignal)
  })

  it('selects the same pair by report hash', async () => {
    const { ctx, root, reportHash, parent } = await setup()
    const result = await execute(ctx, parent, { reportSha256: reportHash })
    expect(result).toMatchObject({ isError: false })
    expect(root).toContain('dsh-arxiv-delivery-tool-')
  })

  it('validates the manifest-selected artifact set before asking for approval', async () => {
    const { ctx, approvalRequest, deliver, parent } = await setup({ writeArtifacts: false })
    const result = await execute(ctx, parent)
    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain('no completed arXiv digest matched')
    expect(approvalRequest).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('does not invoke the provider when approval is denied', async () => {
    const { ctx, approvalRequest, deliver, parent } = await setup({ approval: 'rejected' })
    const result = await execute(ctx, parent)
    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain('delivery was not approved (rejected)')
    expect(approvalRequest).toHaveBeenCalledOnce()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('does not expose provider diagnostics when delivery fails', async () => {
    const provider: DeliveryProvider = {
      id: 'test',
      available: () => true,
      deliver: vi.fn(async () => { throw new Error('osascript failed at /Users/private/Mail.scpt') }),
    }
    const { ctx, parent } = await setup({ provider })
    const result = await execute(ctx, parent)
    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain('delivery provider failed; no message was accepted')
    expect(resultText(result)).not.toContain('osascript')
    expect(resultText(result)).not.toContain('/Users/private')
  })


  it('previews the verified identity without approval, provider invocation, or a receipt write', async () => {
    const { ctx, root, approvalRequest, deliver, parent } = await setup()
    const result = await preview(ctx, parent)
    expect(result).toMatchObject({ isError: false })
    if (result.isError) throw new Error(resultText(result))
    expect(result.value).toMatchObject({
      runId,
      recipients: ['reader@example.com'],
      subject: 'Digest',
      idempotencyKey: expect.stringMatching(/^dsh\.arxiv-digest\.delivery\./),
      attachments: [
        { name: 'report.md', sha256: expect.any(String) },
        { name: 'evidence.json', sha256: expect.any(String) },
      ],
    })
    expect(resultText(result)).toContain('nothing was sent')
    expect(JSON.stringify(result)).not.toContain(root)
    expect(approvalRequest).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
    await expect(readFile(join(root, runDirectory, 'delivery-receipt.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('persists an accepted receipt and reuses the exact delivery identity', async () => {
    const { ctx, root, approvalRequest, deliver, parent } = await setup()
    const first = await execute(ctx, parent)
    const second = await execute(ctx, parent)
    expect(first).toMatchObject({ isError: false })
    expect(second).toMatchObject({ isError: false })
    if (first.isError || second.isError) throw new Error(resultText(first.isError ? first : second))
    const firstValue = first.value as { deliveryId: string }
    expect(second.value).toMatchObject({ reused: true, deliveryId: firstValue.deliveryId, transport: receipt.transport })
    expect(approvalRequest).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenCalledOnce()
    expect(await receiptDocument(root)).toMatchObject({
      schema: 'dsh.arxiv-digest.delivery-receipt',
      version: 1,
      runId,
      records: [{
        identity: { runId, to: ['reader@example.com'], subject: 'Digest' },
        latestStatus: 'accepted',
        attempts: [expect.objectContaining({ status: 'pending' }), expect.objectContaining({
          status: 'accepted', deliveryId: firstValue.deliveryId, provider: 'test', transport: receipt.transport, acceptedAt: receipt.acceptedAt,
        })],
      }],
    })
  })

  it('records approval denial and allows a subsequent approved retry', async () => {
    const outcomes: ('allowed-once' | 'rejected')[] = ['rejected', 'allowed-once']
    const { ctx, root, approvalRequest, deliver, parent } = await setup({ approval: async () => outcomes.shift() ?? 'allowed-once' })
    const denied = await execute(ctx, parent)
    const retried = await execute(ctx, parent)
    expect(denied).toMatchObject({ isError: true })
    expect(resultText(denied)).toContain('delivery was not approved (rejected)')
    expect(retried).toMatchObject({ isError: false })
    expect(approvalRequest).toHaveBeenCalledTimes(2)
    expect(deliver).toHaveBeenCalledOnce()
    expect(await receiptDocument(root)).toMatchObject({ records: [{ latestStatus: 'accepted', attempts: [
      expect.objectContaining({ status: 'pending' }),
      expect.objectContaining({ status: 'approval-not-approved', errorCode: 'DELIVERY_NOT_APPROVED' }),
      expect.objectContaining({ status: 'pending' }),
      expect.objectContaining({ status: 'accepted' }),
    ] }] })
  })

  it('records provider-not-called when no provider is usable', async () => {
    const provider: DeliveryProvider = { id: 'disabled', available: () => false, deliver: vi.fn(async () => receipt) }
    const { ctx, root, approvalRequest, parent } = await setup({ provider })
    const result = await execute(ctx, parent)
    expect(result).toMatchObject({ isError: true })
    expect(resultText(result)).toContain('no usable delivery provider')
    expect(approvalRequest).not.toHaveBeenCalled()
    expect(await receiptDocument(root)).toMatchObject({ records: [{ latestStatus: 'provider-not-called', attempts: [
      expect.objectContaining({ status: 'pending' }),
      expect.objectContaining({ status: 'provider-not-called', errorCode: 'DELIVERY_PROVIDER_UNAVAILABLE' }),
    ] }] })
  })

  it('rejects receipt records with duplicate keys or a mismatched run id', async () => {
    const { ctx, root, parent } = await setup()
    const delivered = await execute(ctx, parent)
    expect(delivered).toMatchObject({ isError: false })
    const receiptPath = join(root, runDirectory, 'delivery-receipt.json')
    const document = await receiptDocument(root) as {
      records: Array<Record<string, unknown>>
      runId: string
    }
    const receiptTarget = await ctx.fs.resolve(receiptPath)
    await ctx.fs.writeText(receiptTarget, JSON.stringify({ ...document, records: [...document.records, document.records[0]] }))
    const duplicate = await preview(ctx, parent)
    expect(duplicate).toMatchObject({ isError: true })
    expect(resultText(duplicate)).toContain('delivery receipt failed schema validation')

    await ctx.fs.writeText(receiptTarget, JSON.stringify({
      ...document,
      records: document.records.map(record => ({
        ...record,
        identity: { ...(record.identity as Record<string, unknown>), runId: `${runId}-other` },
      })),
    }))
    const mismatched = await preview(ctx, parent)
    expect(mismatched).toMatchObject({ isError: true })
    expect(resultText(mismatched)).toContain('delivery receipt failed schema validation')
  })

  it('records an explicit provider failure and permits a later retry', async () => {
    const providerDeliver = vi.fn(async () => {
      if (providerDeliver.mock.calls.length === 1) throw new Error('provider explicit failure')
      return receipt
    })
    const provider: DeliveryProvider = { id: 'test', available: () => true, deliver: providerDeliver }
    const { ctx, root, approvalRequest, parent } = await setup({ provider })
    const failed = await execute(ctx, parent)
    const retried = await execute(ctx, parent)
    expect(failed).toMatchObject({ isError: true })
    expect(resultText(failed)).toContain('delivery provider failed; no message was accepted')
    expect(retried).toMatchObject({ isError: false })
    expect(approvalRequest).toHaveBeenCalledTimes(2)
    expect(providerDeliver).toHaveBeenCalledTimes(2)
    expect(await receiptDocument(root)).toMatchObject({ records: [{ latestStatus: 'accepted', attempts: expect.arrayContaining([
      expect.objectContaining({ status: 'send-failed', errorCode: 'DELIVERY_FAILED' }),
      expect.objectContaining({ status: 'accepted' }),
    ]) }] })
  })

  it('blocks retry after a provider-stage interruption because acceptance is unknown', async () => {
    const controller = new AbortController()
    const provider: DeliveryProvider = {
      id: 'test',
      available: () => true,
      deliver: vi.fn(async () => {
        controller.abort()
        throw new Error('client disconnected')
      }),
    }
    const { ctx, root, approvalRequest, parent } = await setup({ provider })
    const interrupted = await execute(ctx, parent, { runId }, controller.signal)
    const retried = await execute(ctx, parent)
    expect(interrupted).toMatchObject({ isError: true })
    expect(resultText(interrupted)).toContain('may have been accepted; do not retry automatically')
    expect(retried).toMatchObject({ isError: true })
    expect(resultText(retried)).toContain('may have reached the provider; do not retry automatically')
    expect(approvalRequest).toHaveBeenCalledOnce()
    expect(await receiptDocument(root)).toMatchObject({ records: [{ latestStatus: 'provider-accepted-client-timeout', attempts: expect.arrayContaining([
      expect.objectContaining({ status: 'provider-accepted-client-timeout', errorCode: 'DELIVERY_ABORTED' }),
    ]) }] })
  })

  it('can be disabled without registering the tool or prompt section', async () => {
    const { ctx, toolFiber } = await setup()
    await toolFiber.dispose()
    const disabled = await ctx.plugin(ToolArxivDigestDelivery, { enabled: false })
    expect(disabled.ctx.tools.get('arxiv_digest_deliver')).toBeUndefined()
    expect((await disabled.ctx.systemPrompt.assemble()).sections.some(section => section.name === 'tool:arxiv_digest_delivery')).toBe(false)
  })

  it('keeps validation failures typed', () => {
    expect(new ArxivDigestDeliveryError('safe', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')).toMatchObject({
      name: 'ArxivDigestDeliveryError',
      code: 'ARXIV_DELIVERY_ARTIFACT_MISMATCH',
    })
  })
})
