/** Idempotency and durable receipt records for arXiv digest delivery. */

import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { DeliveryReceipt } from '@deepseek-ai/dsh-delivery'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  ArxivDigestDeliveryError,
  type ArxivDigestValidatedArtifacts,
} from './validation.ts'

/** Filename stored beside the verified digest artifact pair. */
export const DELIVERY_RECEIPT_FILENAME = 'delivery-receipt.json'
/** Receipt document schema identifier. */
export const DELIVERY_RECEIPT_SCHEMA = 'dsh.arxiv-digest.delivery-receipt'
/** Current receipt document version. */
export const DELIVERY_RECEIPT_VERSION = 1

/** Stable processing states recorded for one delivery attempt. */
export type DeliveryAttemptStatus =
  | 'pending'
  | 'accepted'
  | 'approval-not-approved'
  | 'provider-not-called'
  | 'provider-accepted-client-timeout'
  | 'send-failed'

/** Canonical message and artifact identity used to derive an idempotency key. */
export interface DeliveryIdentity {
  /** Completed digest run identifier. */
  readonly runId: string
  /** Recipient addresses after trimming, in canonical order. */
  readonly to: readonly string[]
  /** Trimmed subject line. */
  readonly subject: string
  /** Attached artifact names and verified hashes. */
  readonly attachments: readonly DeliveryAttachmentIdentity[]
}

/** One attached artifact identity in a delivery record. */
export interface DeliveryAttachmentIdentity {
  /** Safe artifact basename. */
  readonly name: string
  /** SHA-256 hash verified from the manifest and bytes. */
  readonly sha256: string
}

/** One persisted delivery attempt. */
export interface DeliveryAttempt {
  /** Time at which this attempt was started. */
  readonly attemptedAt: string
  /** Stable outcome of this attempt. */
  readonly status: DeliveryAttemptStatus
  /** Delivery service id after provider acceptance. */
  readonly deliveryId?: string
  /** Provider identity after provider acceptance. */
  readonly provider?: string
  /** Provider transport after provider acceptance. */
  readonly transport?: string
  /** Provider acceptance time after provider acceptance. */
  readonly acceptedAt?: string
  /** Safe delivery error code when the attempt did not reach acceptance. */
  readonly errorCode?: string
}

/** One identity-keyed delivery history. */
export interface DeliveryRecord {
  /** Server-generated idempotency key. */
  readonly idempotencyKey: string
  /** Inputs covered by the key. */
  readonly identity: DeliveryIdentity
  /** All attempts in chronological order. */
  readonly attempts: readonly DeliveryAttempt[]
  /** Status of the final attempt. */
  readonly latestStatus: DeliveryAttemptStatus
}

/** Durable receipt document stored in the completed run archive. */
export interface DeliveryReceiptDocument {
  /** Document schema identifier. */
  readonly schema: typeof DELIVERY_RECEIPT_SCHEMA
  /** Document schema version. */
  readonly version: typeof DELIVERY_RECEIPT_VERSION
  /** Completed digest run identifier. */
  readonly runId: string
  /** Independent delivery identities sharing this run archive. */
  readonly records: readonly DeliveryRecord[]
}

/** Delivery metadata returned when an accepted attempt is reused. */
export interface AcceptedDelivery {
  /** Delivery service identifier. */
  readonly deliveryId: string
  /** Provider identity. */
  readonly provider: string
  /** Provider transport identity. */
  readonly transport: string
  /** Provider acceptance timestamp. */
  readonly acceptedAt: string
}

const SHA256 = /^[0-9a-f]{64}$/
const ATTEMPT_STATUSES: readonly DeliveryAttemptStatus[] = [
  'pending',
  'accepted',
  'approval-not-approved',
  'provider-not-called',
  'provider-accepted-client-timeout',
  'send-failed',
]
const locks = new Map<string, Promise<void>>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`receipt ${field} must be a non-empty string`)
  return value
}

function parseStatus(value: unknown): DeliveryAttemptStatus {
  if (typeof value !== 'string' || !ATTEMPT_STATUSES.includes(value as DeliveryAttemptStatus)) {
    throw new Error('receipt attempt status is invalid')
  }
  return value as DeliveryAttemptStatus
}

function parseIdentity(value: unknown): DeliveryIdentity {
  if (!isRecord(value) || !Array.isArray(value.to) || !Array.isArray(value.attachments)) throw new Error('receipt identity is invalid')
  const to = value.to.map(item => requiredString(item, 'recipient'))
  const attachments = value.attachments.map((item) => {
    if (!isRecord(item)) throw new Error('receipt attachment identity is invalid')
    const name = requiredString(item.name, 'attachment name')
    const sha256 = requiredString(item.sha256, 'attachment hash')
    if (!SHA256.test(sha256)) throw new Error('receipt attachment hash is invalid')
    return { name, sha256 }
  })
  return { runId: requiredString(value.runId, 'run id'), to, subject: requiredString(value.subject, 'subject'), attachments }
}

function parseAttempt(value: unknown): DeliveryAttempt {
  if (!isRecord(value)) throw new Error('receipt attempt is invalid')
  const status = parseStatus(value.status)
  const attempt: DeliveryAttempt = {
    attemptedAt: requiredString(value.attemptedAt, 'attempt time'),
    status,
    ...(value.deliveryId === undefined ? {} : { deliveryId: requiredString(value.deliveryId, 'delivery id') }),
    ...(value.provider === undefined ? {} : { provider: requiredString(value.provider, 'provider') }),
    ...(value.transport === undefined ? {} : { transport: requiredString(value.transport, 'transport') }),
    ...(value.acceptedAt === undefined ? {} : { acceptedAt: requiredString(value.acceptedAt, 'accepted time') }),
    ...(value.errorCode === undefined ? {} : { errorCode: requiredString(value.errorCode, 'error code') }),
  }
  if (status === 'accepted' && (attempt.deliveryId === undefined || attempt.provider === undefined || attempt.transport === undefined || attempt.acceptedAt === undefined)) {
    throw new Error('accepted receipt attempt is missing provider metadata')
  }
  return attempt
}

function parseDocument(value: unknown): DeliveryReceiptDocument {
  if (!isRecord(value)
    || value.schema !== DELIVERY_RECEIPT_SCHEMA
    || value.version !== DELIVERY_RECEIPT_VERSION
    || !Array.isArray(value.records)) {
    throw new Error('receipt schema or version is invalid')
  }
  const documentRunId = requiredString(value.runId, 'run id')
  const recordKeys = new Set<string>()
  const records = value.records.map((item) => {
    if (!isRecord(item) || !Array.isArray(item.attempts)) throw new Error('receipt record is invalid')
    const idempotencyKey = requiredString(item.idempotencyKey, 'idempotency key')
    if (recordKeys.has(idempotencyKey)) throw new Error('receipt contains duplicate idempotency keys')
    recordKeys.add(idempotencyKey)
    const identity = parseIdentity(item.identity)
    if (identity.runId !== documentRunId) throw new Error('receipt identity run id does not match document run id')
    const attempts = item.attempts.map(parseAttempt)
    if (attempts.length === 0) throw new Error('receipt record has no attempts')
    const latestStatus = parseStatus(item.latestStatus)
    if (latestStatus !== attempts[attempts.length - 1]?.status) throw new Error('receipt latest status is inconsistent')
    return {
      idempotencyKey,
      identity,
      attempts,
      latestStatus,
    }
  })
  return { schema: DELIVERY_RECEIPT_SCHEMA, version: DELIVERY_RECEIPT_VERSION, runId: documentRunId, records }
}

function canonicalIdentity(identity: DeliveryIdentity): string {
  return JSON.stringify({
    runId: identity.runId,
    to: [...identity.to],
    subject: identity.subject,
    attachments: identity.attachments.map(attachment => ({ name: attachment.name, sha256: attachment.sha256 })),
  })
}

/** Create the server-owned idempotency key for one delivery identity.
 * @param identity - Canonical recipients, subject, run, and attachment hashes.
 * @returns The stable idempotency key for the identity.
 */
export function createDeliveryIdempotencyKey(identity: DeliveryIdentity): string {
  return `dsh.arxiv-digest.delivery.${createHash('sha256').update(canonicalIdentity(identity)).digest('hex')}`
}

/** Build a canonical identity from validated artifacts and model-facing delivery fields.
 * @param artifacts - Validated report/evidence artifact metadata.
 * @param to - Recipient addresses supplied by the caller.
 * @param subject - Subject supplied by the caller.
 * @returns The normalized delivery identity.
 */
export function createDeliveryIdentity(artifacts: ArxivDigestValidatedArtifacts, to: readonly string[], subject: string): DeliveryIdentity {
  return {
    runId: artifacts.manifestDocument.runId,
    to: to.map(value => value.trim()).filter(Boolean).sort(),
    subject: subject.trim(),
    attachments: [
      { name: artifacts.basenames[0], sha256: artifacts.reportSha256 },
      { name: artifacts.basenames[1], sha256: artifacts.evidenceSha256 },
    ],
  }
}

/** Return the durable receipt path for a validated run.
 * @param session - Session owning the completed run.
 * @param artifacts - Validated artifact manifest metadata.
 * @returns The absolute receipt path.
 */
export function deliveryReceiptPath(session: Session, artifacts: ArxivDigestValidatedArtifacts): string {
  const cwd = session.header.cwd
  if (cwd === undefined) throw new Error('delivery receipt requires a session workspace')
  return join(cwd, dirname(artifacts.manifestDocument.artifacts.manifestPath), DELIVERY_RECEIPT_FILENAME)
}

/** Read and validate the receipt beside a run, returning an empty document when absent.
 * @param ctx - Context providing filesystem access.
 * @param session - Session owning the completed run.
 * @param artifacts - Validated artifact manifest metadata.
 * @param maxBytes - Maximum receipt size.
 * @param signal - Caller cancellation signal.
 * @returns The resolved receipt target and validated document.
 */
export async function readDeliveryReceipt(
  ctx: Context,
  session: Session,
  artifacts: ArxivDigestValidatedArtifacts,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ readonly target: FsTarget; readonly document: DeliveryReceiptDocument }> {
  const path = deliveryReceiptPath(session, artifacts)
  const info = await ctx.fs.lstat(path, undefined, signal)
  const target = await ctx.fs.resolve(path, { signal })
  if (info === undefined) return { target, document: emptyDeliveryReceipt(artifacts.manifestDocument.runId) }
  if (info.type !== 'file') throw new ArxivDigestDeliveryError('delivery receipt is not a regular file', 'ARXIV_DELIVERY_RECEIPT_INVALID')
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await ctx.fs.readBytes(target, signal, maxBytes))
    const document = parseDocument(JSON.parse(text) as unknown)
    if (document.runId !== artifacts.manifestDocument.runId) throw new Error('receipt run id does not match the selected archive')
    for (const record of document.records) {
      if (record.idempotencyKey !== createDeliveryIdempotencyKey(record.identity)) throw new Error('receipt idempotency key does not match its identity')
    }
    return { target, document }
  } catch (error: unknown) {
    if (error instanceof ArxivDigestDeliveryError) throw error
    throw new ArxivDigestDeliveryError('delivery receipt failed schema validation', 'ARXIV_DELIVERY_RECEIPT_INVALID')
  }
}

/** Create an empty receipt document for a completed run.
 * @param runId - Completed digest run identifier.
 * @returns An empty receipt document for the run.
 */
export function emptyDeliveryReceipt(runId: string): DeliveryReceiptDocument {
  return { schema: DELIVERY_RECEIPT_SCHEMA, version: DELIVERY_RECEIPT_VERSION, runId, records: [] }
}

/** Find one record by its server-generated identity key.
 * @param document - Validated receipt document.
 * @param idempotencyKey - Identity key to find.
 * @returns The matching record, if present.
 */
export function findDeliveryRecord(document: DeliveryReceiptDocument, idempotencyKey: string): DeliveryRecord | undefined {
  return document.records.find(record => record.idempotencyKey === idempotencyKey)
}

/** Append one attempt to a receipt document, preserving all prior attempts.
 * @param document - Existing validated receipt document.
 * @param identity - Canonical identity for the attempt.
 * @param idempotencyKey - Server-generated identity key.
 * @param attempt - Attempt outcome to append.
 * @returns The updated receipt document.
 */
export function appendDeliveryAttempt(
  document: DeliveryReceiptDocument,
  identity: DeliveryIdentity,
  idempotencyKey: string,
  attempt: DeliveryAttempt,
): DeliveryReceiptDocument {
  const index = document.records.findIndex(record => record.idempotencyKey === idempotencyKey)
  if (index < 0) {
    return {
      ...document,
      records: [...document.records, { idempotencyKey, identity, attempts: [attempt], latestStatus: attempt.status }],
    }
  }
  const record = document.records[index]
  if (record === undefined || canonicalIdentity(record.identity) !== canonicalIdentity(identity)) {
    throw new ArxivDigestDeliveryError('delivery idempotency key conflicts with its recorded identity', 'ARXIV_DELIVERY_IDEMPOTENCY_CONFLICT')
  }
  const records = [...document.records]
  records[index] = { ...record, attempts: [...record.attempts, attempt], latestStatus: attempt.status }
  return { ...document, records }
}

/** Return the accepted provider metadata from the final accepted attempt.
 * @param record - Delivery record to inspect.
 * @returns Accepted provider metadata, if the record is accepted and complete.
 */
export function acceptedDelivery(record: DeliveryRecord): AcceptedDelivery | undefined {
  if (record.latestStatus !== 'accepted') return undefined
  const attempt = [...record.attempts].reverse().find(value => value.status === 'accepted')
  if (attempt?.deliveryId === undefined
    || attempt.provider === undefined
    || attempt.transport === undefined
    || attempt.acceptedAt === undefined) return undefined
  return { deliveryId: attempt.deliveryId, provider: attempt.provider, transport: attempt.transport, acceptedAt: attempt.acceptedAt }
}

/** Convert a service receipt into a persisted accepted attempt.
 * @param receipt - Provider receipt returned by the delivery service.
 * @param attemptedAt - Attempt start timestamp.
 * @returns A persisted accepted attempt.
 */
export function acceptedAttempt(receipt: DeliveryReceipt, attemptedAt: string): DeliveryAttempt {
  return {
    attemptedAt,
    status: 'accepted',
    deliveryId: receipt.id,
    provider: receipt.provider,
    transport: receipt.transport,
    acceptedAt: receipt.acceptedAt,
  }
}

/** Serialize a receipt document without exposing it through the model result.
 * @param document - Validated receipt document.
 * @returns Stable pretty-printed JSON with one trailing newline.
 */
export function serializeDeliveryReceipt(document: DeliveryReceiptDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`
}

/** Write a receipt atomically under the session's resolved filesystem policy.
 * @param ctx - Context providing filesystem and sandbox policy services.
 * @param session - Session owning the receipt.
 * @param target - Resolved receipt target.
 * @param document - Receipt document to persist.
 * @param signal - Caller cancellation signal.
 * @returns A promise that resolves after the atomic write completes.
 */
export async function writeDeliveryReceipt(
  ctx: Context,
  session: Session,
  target: FsTarget,
  document: DeliveryReceiptDocument,
  signal: AbortSignal,
): Promise<void> {
  await ctx.fs.writeText(target, serializeDeliveryReceipt(document), undefined, signal, ctx.sandboxPolicy.resolve({ session }))
}

/** Serialize operations for one run/key pair inside this harness process.
 * @param key - Process-local lock key.
 * @param operation - Operation that owns the lock while it runs.
 * @returns The operation result.
 */
export async function withDeliveryLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  const chain = previous.then(() => current)
  locks.set(key, chain)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (locks.get(key) === chain) locks.delete(key)
  }
}
