/** Model-facing approval-gated delivery of verified arXiv digest artifacts. */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { DeliveryError } from '@deepseek-ai/dsh-delivery'
import type { DeliveryReceipt } from '@deepseek-ai/dsh-delivery'
import type {} from '@deepseek-ai/dsh-delivery'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import {
  acceptedAttempt,
  appendDeliveryAttempt,
  createDeliveryIdempotencyKey,
  createDeliveryIdentity,
  findDeliveryRecord,
  readDeliveryReceipt,
  withDeliveryLock,
  writeDeliveryReceipt,
  type DeliveryAttemptStatus,
  type DeliveryIdentity,
  type DeliveryReceiptDocument,
} from './receipt.ts'
import { ArxivDigestDeliveryError, parseArxivDigestArtifactSelector, validateArxivDigestArtifacts } from './validation.ts'

export * from './receipt.ts'
export * from './validation.ts'

/** Cordis plugin name. */ export const name = 'tool-arxiv-digest-delivery'
/** Required artifact, prompt, tool, approval, and receipt filesystem services. */ export const inject = ['tools', 'systemPrompt', 'fs', 'delivery', 'sandboxPolicy']
/** Default maximum size read from each digest artifact and receipt. */ export const DEFAULT_MAX_ARTIFACT_BYTES = 20_000_000

/** Tool enablement and artifact validation bounds. */
export interface Config {
  /** Whether to register the delivery tools. */
  enabled?: boolean
  /** Maximum bytes read from one report, evidence, or receipt file. */
  maxArtifactBytes?: number
}

/** Plugin config schema. */
export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  maxArtifactBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_ARTIFACT_BYTES),
})

type ResolvedConfig = Required<Config>

type SelectorArgs = {
  runId?: string
  reportSha256?: string
  evidenceSha256?: string
}

type DeliveryArgs = SelectorArgs & {
  to: string[]
  subject: string
  text: string
}

type PreviewArgs = SelectorArgs & {
  to: string[]
  subject: string
}

/** One attachment shown by the preview and delivery result. */
export interface ArxivDigestDeliveryAttachment {
  /** Safe artifact basename. */
  readonly name: string
  /** SHA-256 hash verified from the artifact bytes. */
  readonly sha256: string
}

/** Model-visible metadata returned after an accepted delivery. */
export interface ArxivDigestDeliveryResult {
  /** Delivery service identifier. */
  readonly deliveryId: string
  /** Provider transport identity. */
  readonly transport: string
  /** Provider acceptance timestamp. */
  readonly acceptedAt: string
  /** Number of recipients accepted. */
  readonly recipientCount: number
  /** Selected completed digest run identifier. */
  readonly runId: string
  /** Server-generated idempotency key. */
  readonly idempotencyKey: string
  /** Whether a prior accepted delivery was reused. */
  readonly reused: boolean
  /** Attached artifact names, never absolute paths. */
  readonly attachments: ArxivDigestDeliveryAttachment[]
}

/** Model-visible preview that never calls approval or an external provider. */
export interface ArxivDigestDeliveryPreview {
  /** Selected completed digest run identifier. */
  readonly runId: string
  /** Server-generated idempotency key. */
  readonly idempotencyKey: string
  /** Normalized recipients. */
  readonly recipients: string[]
  /** Trimmed subject. */
  readonly subject: string
  /** Verified attachment names and hashes. */
  readonly attachments: ArxivDigestDeliveryAttachment[]
  /** Existing durable status, when this identity has a recorded attempt. */
  readonly existingStatus?: DeliveryAttemptStatus
}

function parseSelector(args: SelectorArgs) {
  return parseArxivDigestArtifactSelector(args)
}

function normalizedRecipients(to: string[]): string[] {
  const values = to.map(value => value.trim()).filter(Boolean)
  if (values.length === 0) throw new Error('to must contain at least one recipient')
  return values
}

function parseDeliveryArgs(args: DeliveryArgs): DeliveryArgs & { selector: ReturnType<typeof parseSelector> } {
  const to = normalizedRecipients(args.to)
  const subject = args.subject.trim()
  if (subject.length === 0) throw new Error('subject must not be empty')
  if (args.text.trim().length === 0) throw new Error('text must not be empty')
  return { ...args, to, subject, selector: parseSelector(args) }
}

function parsePreviewArgs(args: PreviewArgs): PreviewArgs & { selector: ReturnType<typeof parseSelector> } {
  const to = normalizedRecipients(args.to)
  const subject = args.subject.trim()
  if (subject.length === 0) throw new Error('subject must not be empty')
  return { ...args, to, subject, selector: parseSelector(args) }
}

function selectorLabel(args: SelectorArgs): string {
  if (args.runId !== undefined && args.runId.trim() !== '') return `run ${args.runId.trim()}`
  if (args.reportSha256 !== undefined && args.reportSha256.trim() !== '') return `report ${args.reportSha256.trim()}`
  return `evidence ${args.evidenceSha256?.trim() ?? ''}`
}

function attachmentList(identity: DeliveryIdentity): ArxivDigestDeliveryAttachment[] {
  return identity.attachments.map(attachment => ({ name: attachment.name, sha256: attachment.sha256 }))
}

function renderResult(value: ArxivDigestDeliveryResult): string {
  return [
    `Delivered the arXiv digest to ${value.recipientCount} recipient${value.recipientCount === 1 ? '' : 's'}.`,
    `Delivery id: ${value.deliveryId}`,
    `Run id: ${value.runId}`,
    `Idempotency key: ${value.idempotencyKey}`,
    `Transport: ${value.transport}`,
    `Accepted at: ${value.acceptedAt}`,
    `Attachments: ${value.attachments.map(attachment => attachment.name).join(', ')}`,
    ...(value.reused ? ['Reused a prior accepted delivery.'] : []),
  ].join('\n')
}

function renderPreview(value: Pick<ArxivDigestDeliveryPreview, 'runId' | 'idempotencyKey' | 'recipients' | 'subject' | 'attachments'> & { readonly existingStatus?: string }): string {
  return [
    'Delivery preview (nothing was sent).',
    `Run id: ${value.runId}`,
    `Idempotency key: ${value.idempotencyKey}`,
    `Recipients: ${value.recipients.join(', ')}`,
    `Subject: ${value.subject}`,
    `Attachments: ${value.attachments.map(attachment => `${attachment.name} (${attachment.sha256})`).join(', ')}`,
    ...(value.existingStatus === undefined ? [] : [`Existing status: ${value.existingStatus}`]),
  ].join('\n')
}

function deliveryFailureStatus(error: unknown): DeliveryAttemptStatus {
  if (!(error instanceof DeliveryError)) return 'send-failed'
  switch (error.code) {
    case 'DELIVERY_NOT_APPROVED':
      return 'approval-not-approved'
    case 'DELIVERY_PROVIDER_UNAVAILABLE':
    case 'DELIVERY_PROVIDER_AMBIGUOUS':
      return 'provider-not-called'
    case 'DELIVERY_ABORTED':
      return error.phase === 'provider' ? 'provider-accepted-client-timeout' : 'provider-not-called'
    case 'DELIVERY_FAILED':
      return 'send-failed'
    /* v8 ignore next 3 -- DeliveryErrorCode is a closed same-process union. */
    default: {
      const code: never = error.code
      throw new Error(`unreachable delivery error code: ${String(code)}`)
    }
  }
}

function safeFailure(error: unknown): never {
  if (error instanceof DeliveryError) {
    if (error.code === 'DELIVERY_FAILED') throw new Error('delivery provider failed; no message was accepted')
    throw error
  }
  throw new Error('delivery provider failed; no message was accepted')
}

function retryUnsafe(message: string): never {
  throw new ArxivDigestDeliveryError(message, 'ARXIV_DELIVERY_RETRY_UNSAFE')
}

function pendingAttempt(attemptedAt: string) {
  return { attemptedAt, status: 'pending' as const }
}

function failureAttempt(status: DeliveryAttemptStatus, attemptedAt: string, error: unknown) {
  const errorCode = error instanceof DeliveryError ? error.code : 'DELIVERY_FAILED'
  return { attemptedAt, status, errorCode }
}

function acceptedResult(
  receipt: DeliveryReceipt,
  identity: DeliveryIdentity,
  idempotencyKey: string,
  reused: boolean,
): ArxivDigestDeliveryResult {
  return {
    deliveryId: receipt.id,
    runId: identity.runId,
    idempotencyKey,
    transport: receipt.transport,
    acceptedAt: receipt.acceptedAt,
    recipientCount: receipt.to.length,
    reused,
    attachments: attachmentList(identity),
  }
}

function receiptToDeliveryReceipt(record: NonNullable<ReturnType<typeof findDeliveryRecord>>, identity: DeliveryIdentity): DeliveryReceipt {
  const accepted = [...record.attempts].reverse().find(attempt => attempt.status === 'accepted')
  if (accepted?.deliveryId === undefined
    || accepted.provider === undefined
    || accepted.transport === undefined
    || accepted.acceptedAt === undefined) {
    retryUnsafe('a prior delivery was accepted but its durable metadata is incomplete; do not retry automatically')
  }
  return {
    id: accepted.deliveryId,
    provider: accepted.provider,
    transport: accepted.transport,
    acceptedAt: accepted.acceptedAt,
    to: identity.to,
    attachments: identity.attachments.map(attachment => attachment.name),
  }
}

async function updateReceipt(
  ctx: Context,
  session: Parameters<typeof readDeliveryReceipt>[1],
  target: Parameters<typeof writeDeliveryReceipt>[2],
  document: DeliveryReceiptDocument,
  signal: AbortSignal,
): Promise<void> {
  await writeDeliveryReceipt(ctx, session, target, document, signal)
}

/** Register the verified arXiv artifact preview and delivery tools.
 * @param ctx - Target context.
 * @param config - Tool enablement and artifact limits.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  if (!resolved.enabled) return
  ctx.systemPrompt.section({
    name: 'tool:arxiv_digest_delivery',
    order: 114,
    text: 'Use arxiv_digest_delivery_preview before arxiv_digest_deliver when preparing a send. Preview only shows recipients, subject, attachment names and hashes, runId, and idempotency key; it never asks for approval, calls a provider, or writes a receipt. Use arxiv_digest_deliver only after the user explicitly asks to send a completed arXiv digest. Supply exactly one selector (runId, reportSha256, or evidenceSha256), the recipient, subject, and message text. The tool attaches only the verified report/evidence pair selected from the current session workspace; it never accepts arbitrary attachment paths. Delivery is approval-gated and repeated accepted identities are not sent again.',
  })

  ctx.tools.register(defineTool({
    name: 'arxiv_digest_delivery_preview',
    description: 'Preview a verified arXiv digest delivery without approval, provider invocation, or receipt writes. Exactly one runId or artifact SHA-256 selects the attachment pair.',
    parameters: {
      runId: { type: 'string', description: 'Exact completed digest run identifier.' },
      reportSha256: { type: 'string', description: 'Exact lowercase SHA-256 of a completed digest report.' },
      evidenceSha256: { type: 'string', description: 'Exact lowercase SHA-256 of a completed digest evidence JSON.' },
      to: { type: 'array', required: true, description: 'Explicit email recipients.', items: { type: 'string' } },
      subject: { type: 'string', required: true, description: 'Email subject.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', required: true },
          idempotencyKey: { type: 'string', required: true },
          recipients: { type: 'array', required: true, items: { type: 'string' } },
          subject: { type: 'string', required: true },
          attachments: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', required: true }, sha256: { type: 'string', required: true } } } },
          existingStatus: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderPreview(value) }],
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('arXiv digest delivery preview requires a calling agent')
      const request = parsePreviewArgs(args)
      const artifacts = await validateArxivDigestArtifacts(ctx, agent.session, request.selector, resolved.maxArtifactBytes, exec.signal)
      const identity = createDeliveryIdentity(artifacts, request.to, request.subject)
      const idempotencyKey = createDeliveryIdempotencyKey(identity)
      const { document } = await readDeliveryReceipt(ctx, agent.session, artifacts, resolved.maxArtifactBytes, exec.signal)
      const record = findDeliveryRecord(document, idempotencyKey)
      return {
        runId: identity.runId,
        idempotencyKey,
        recipients: [...request.to],
        subject: identity.subject,
        attachments: attachmentList(identity),
        ...(record === undefined ? {} : { existingStatus: record.latestStatus as DeliveryAttemptStatus }),
      } satisfies ArxivDigestDeliveryPreview
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Preview arXiv digest delivery (${selectorLabel(args)})`, rawInput: args.to.join(', ') }),
  }))

  ctx.tools.register(defineTool({
    name: 'arxiv_digest_deliver',
    description: 'Send a verified arXiv digest report and its evidence JSON to explicit recipients after approval. Exactly one runId or artifact SHA-256 selects the attachment pair; arbitrary file paths are not accepted. A previously accepted identity is reused without another send.',
    parameters: {
      runId: { type: 'string', description: 'Exact completed digest run identifier.' },
      reportSha256: { type: 'string', description: 'Exact lowercase SHA-256 of a completed digest report.' },
      evidenceSha256: { type: 'string', description: 'Exact lowercase SHA-256 of a completed digest evidence JSON.' },
      to: { type: 'array', required: true, description: 'Explicit email recipients.', items: { type: 'string' } },
      subject: { type: 'string', required: true, description: 'Email subject.' },
      text: { type: 'string', required: true, description: 'Plain-text email body.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deliveryId: { type: 'string', required: true },
          runId: { type: 'string', required: true },
          idempotencyKey: { type: 'string', required: true },
          transport: { type: 'string', required: true },
          acceptedAt: { type: 'string', required: true },
          recipientCount: { type: 'integer', required: true },
          reused: { type: 'boolean', required: true },
          attachments: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', required: true }, sha256: { type: 'string', required: true } } } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('arXiv digest delivery requires a calling agent')
      const request = parseDeliveryArgs(args)
      const artifacts = await validateArxivDigestArtifacts(ctx, agent.session, request.selector, resolved.maxArtifactBytes, exec.signal)
      const identity = createDeliveryIdentity(artifacts, request.to, request.subject)
      const idempotencyKey = createDeliveryIdempotencyKey(identity)
      return withDeliveryLock(`${agent.session.id}:${idempotencyKey}`, async () => {
        const receiptState = await readDeliveryReceipt(ctx, agent.session, artifacts, resolved.maxArtifactBytes, exec.signal)
        const existing = findDeliveryRecord(receiptState.document, idempotencyKey)
        if (existing?.latestStatus === 'accepted') {
          return acceptedResult(receiptToDeliveryReceipt(existing, identity), identity, idempotencyKey, true)
        }
        if (existing?.latestStatus === 'pending' || existing?.latestStatus === 'provider-accepted-client-timeout') {
          retryUnsafe('a prior delivery attempt may have reached the provider; do not retry automatically')
        }

        const attemptedAt = new Date().toISOString()
        let document = appendDeliveryAttempt(receiptState.document, identity, idempotencyKey, pendingAttempt(attemptedAt))
        await updateReceipt(ctx, agent.session, receiptState.target, document, new AbortController().signal)
        let delivery: DeliveryReceipt
        try {
          delivery = await ctx.delivery.deliver({
            to: request.to,
            subject: request.subject,
            text: request.text,
            attachments: [
              { path: ctx.fs.processPath(artifacts.report) },
              { path: ctx.fs.processPath(artifacts.evidence) },
            ],
          }, {
            agent,
            toolName: 'arxiv_digest_deliver',
            callId: exec.callId,
            signal: exec.signal,
          })
        } catch (error: unknown) {
          const status = deliveryFailureStatus(error)
          document = appendDeliveryAttempt(document, identity, idempotencyKey, failureAttempt(status, attemptedAt, error))
          await updateReceipt(ctx, agent.session, receiptState.target, document, new AbortController().signal)
          if (status === 'provider-accepted-client-timeout') retryUnsafe('the provider call was interrupted after approval and may have been accepted; do not retry automatically')
          safeFailure(error)
        }
        try {
          document = appendDeliveryAttempt(document, identity, idempotencyKey, acceptedAttempt(delivery, attemptedAt))
          await updateReceipt(ctx, agent.session, receiptState.target, document, new AbortController().signal)
        } catch (_error: unknown) {
          retryUnsafe('the provider accepted the delivery but its durable receipt could not be confirmed; do not retry automatically')
        }
        return acceptedResult(delivery, identity, idempotencyKey, false)
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Deliver arXiv digest (${selectorLabel(args)})`, rawInput: args.to.join(', ') }),
  }))
}
