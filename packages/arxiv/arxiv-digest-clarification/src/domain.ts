/** Domain state, parser, and configuration vocabulary for bounded arXiv clarification. */

import { randomUUID } from 'node:crypto'
import type { AgentOptions } from '@deepseek-ai/dsh-agent'
import type { Branded } from '@deepseek-ai/dsh-brand'
import {
  validateArxivDigestRunId,
  type ArxivDigestClarificationCandidate,
  type ArxivDigestRunId,
} from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import {
  DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES,
  DEFAULT_MAX_INTERPRETATION_SUPPORT_BYTES,
  DEFAULT_MAX_INTERPRETATION_VALUE_BYTES,
  DEFAULT_MAX_REPLY_BYTES,
} from './interpretation-limits.ts'

/** Supported evidence-gap fields. */
export type ClarificationField = 'code' | 'data' | 'weights' | 'projectUrl'
/** Candidate copied from the persisted review quality input. */
export type ClarificationCandidate = ArxivDigestClarificationCandidate
/** Opaque identifier for one durable clarification case. */
export type ClarificationCaseId = Branded<'ArxivDigestClarificationCaseId'>
/** Opaque token copied into a fixed clarification-mail subject. */
export type ClarificationCaseToken = Branded<'ArxivDigestClarificationCaseToken'>
/** Durable status of one clarification case. */
export type ClarificationStatus = 'queued' | 'sent' | 'answered' | 'unknown' | 'error'
/** Current durable clarification artifact format. */
export const CLARIFICATION_FILE_FORMAT_VERSION = 1

/** One message deterministically associated with a sent clarification case. */
export interface ClarificationReply {
  /** Optional Mail.app message identifier. */
  readonly messageId?: string
  /** Exact received time reported by Mail.app. */
  readonly receivedAt: string
  /** Sender address that matched the configured reply sender. */
  readonly from: string
  /** Subject that contained the exact clarification token. */
  readonly subject: string
  /** Bounded plain-text message content retained for interpretation. */
  readonly text: string
}

/** Existing structured-output interpretation of an associated user reply. */
export type ClarificationInterpretation =
  | {
    /** The user stated a value that requires independent verification. */
    readonly status: 'provided'
    /** URL or other value the user claimed to provide, when extractable. */
    readonly value?: string
    /** Model confidence in the semantic reading. */
    readonly confidence: 'high' | 'medium' | 'low'
    /** Concise account of the user statement. */
    readonly summary: string
    /** Short supporting excerpt or reference to the reply. */
    readonly support?: string
    /** A provided value is never treated as verified evidence. */
    readonly needsVerification: true
  }
  | {
    /** The reply does not supply a value suitable for independent verification. */
    readonly status: 'not-public' | 'release-pending' | 'unknown' | 'contradicts-existing-evidence' | 'unusable'
    /** Model confidence in the semantic reading. */
    readonly confidence: 'high' | 'medium' | 'low'
    /** Concise account of the user statement. */
    readonly summary: string
    /** Short supporting excerpt or reference to the reply. */
    readonly support?: string
    /** These readings do not create a value to verify. */
    readonly needsVerification: false
  }

/** One durable clarification case created from exactly one supported evidence gap. */
export interface ClarificationCase {
  /** Random opaque case identifier. */
  readonly caseId: ClarificationCaseId
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Single missing asset field. */
  readonly field: ClarificationField
  /** Random opaque subject token; never derived from the paper identity. */
  readonly token: ClarificationCaseToken
  /** Bounded context copied from persisted evidence input. */
  readonly evidenceSummary: string
  /** Current state of this case. */
  readonly status: ClarificationStatus
  /** UTC creation timestamp. */
  readonly createdAt: string
  /** UTC time after Mail.app accepted the fixed-template send. */
  readonly sentAt?: string
  /** UTC deadline calculated from the accepted send time. */
  readonly deadlineAt?: string
  /** Original associated reply, once read from Mail.app. */
  readonly reply?: ClarificationReply
  /** Structured reading of the original reply. */
  readonly interpretation?: ClarificationInterpretation
  /** First-send failure only. */
  readonly error?: string
  /** Diagnostic retained when model interpretation fails after reply persistence. */
  readonly interpretationError?: string
}

/** Last failed Inbox-poll diagnostic retained without changing sent case state. */
export interface ClarificationPollDiagnostic {
  /** UTC time at which the failed poll finished. */
  readonly at: string
  /** Bounded operator-facing diagnostic. */
  readonly message: string
}

/** Versioned durable document owned by one digest run. */
export interface ClarificationFile {
  /** Exact persisted format version. */
  readonly formatVersion: typeof CLARIFICATION_FILE_FORMAT_VERSION
  /** Digest run whose immutable quality input produced the cases. */
  readonly runId: ArxivDigestRunId
  /** Cases for unique `runId + paperId + field` identities. */
  readonly cases: readonly ClarificationCase[]
  /** Most recent failed Inbox-poll diagnostic, if any. */
  readonly lastPollDiagnostic?: ClarificationPollDiagnostic
}

/** Random identity values needed to create one testable queued case. */
export interface ClarificationCaseIdentity {
  /** Random opaque case identifier. */
  readonly caseId: ClarificationCaseId
  /** Random opaque Mail.app correlation token. */
  readonly token: ClarificationCaseToken
}

/** Stable configuration failure categories exposed to deployment diagnostics. */
export type ClarificationConfigErrorCode =
  | 'CONFIG_RECIPIENT_REQUIRED'
  | 'CONFIG_ALLOWED_REPLY_SENDER_REQUIRED'
  | 'CONFIG_INTERPRETATION_AGENT_REQUIRED'
  | 'CONFIG_INTERPRETATION_AGENT_PROVIDER_REQUIRED'
  | 'CONFIG_INTERPRETATION_AGENT_MODEL_REQUIRED'
  | 'CONFIG_INTERPRETATION_AGENT_MAX_TOKENS_REQUIRED'
  | 'CONFIG_RECIPIENT_INVALID'
  | 'CONFIG_ALLOWED_REPLY_SENDER_INVALID'
  | 'CONFIG_UNSUPPORTED_PLATFORM'

/** One operator-facing clarification configuration diagnostic. */
export interface ClarificationConfigDiagnostic {
  /** Stable diagnostic code for tests and deployment reporting. */
  readonly code: ClarificationConfigErrorCode
  /** Config field that needs correction, when applicable. */
  readonly field?: string
  /** Human-readable correction message. */
  readonly message: string
}

/** Error raised when enabled clarification configuration cannot run safely. */
export class ClarificationConfigError extends Error {
  /** Stable configuration diagnostic code. */
  readonly code: ClarificationConfigErrorCode
  /** Configuration field that needs correction, when applicable. */
  readonly field: string | undefined

  /**
   * @param diagnostic - Stable deployment diagnostic.
   */
  constructor(diagnostic: ClarificationConfigDiagnostic) {
    super(diagnostic.message)
    this.name = 'ClarificationConfigError'
    this.code = diagnostic.code
    this.field = diagnostic.field
  }
}

/** Configuration accepted by the scheduler's clarification subsection. */
export interface ClarificationConfig {
  /** Explicit opt-in for automatic clarification mail and inbox reconciliation. */
  readonly enabled?: boolean
  /** Fixed recipient for every clarification case. */
  readonly recipient?: string
  /** Sole sender address accepted for reply correlation. */
  readonly allowedReplySender?: string
  /** Provider/model/token route for the existing structured-output child path. */
  readonly interpretationAgent?: AgentOptions
}

/** Fully resolved clarification configuration used by later reconciliation code. */
export type ResolvedClarificationConfig = {
  readonly enabled: false
} | {
  readonly enabled: true
  readonly recipient: string
  readonly allowedReplySender: string
  readonly interpretationAgent: AgentOptions
}

/** Host hooks used to make platform validation deterministic in tests. */
export interface ClarificationConfigValidationOptions {
  /** Host platform; defaults to the current Node platform. */
  readonly platform?: NodeJS.Platform
}

const EMAIL = /^\S+@\S+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN = /^[0-9A-F]{32}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/**
 * Validate and normalize deployment configuration before any clarification effect is registered.
 * @param config - User or loader supplied configuration.
 * @param options - Optional host override for deterministic validation.
 * @returns Resolved configuration with required values present when enabled.
 * @throws ClarificationConfigError when enabled configuration is incomplete or unsupported.
 */
export function validateClarificationConfig(
  config: ClarificationConfig,
  options: ClarificationConfigValidationOptions = {},
): ResolvedClarificationConfig {
  const enabled = config.enabled ?? false
  if (!enabled) return { enabled: false }
  const recipient = requiredText(config.recipient, 'recipient', 'CONFIG_RECIPIENT_REQUIRED', 'a fixed recipient is required when clarification is enabled')
  const allowedReplySender = requiredText(config.allowedReplySender, 'allowedReplySender', 'CONFIG_ALLOWED_REPLY_SENDER_REQUIRED', 'an allowed reply sender is required when clarification is enabled')
  if (!EMAIL.test(recipient)) throw configError('CONFIG_RECIPIENT_INVALID', 'recipient', `invalid clarification recipient address: ${recipient}`)
  if (!EMAIL.test(allowedReplySender)) throw configError('CONFIG_ALLOWED_REPLY_SENDER_INVALID', 'allowedReplySender', `invalid clarification reply sender address: ${allowedReplySender}`)
  const route = config.interpretationAgent
  if (route === undefined) throw configError('CONFIG_INTERPRETATION_AGENT_REQUIRED', 'interpretationAgent', 'an interpretationAgent route is required when clarification is enabled')
  const provider = requiredText(route.provider, 'interpretationAgent.provider', 'CONFIG_INTERPRETATION_AGENT_PROVIDER_REQUIRED', 'interpretationAgent.provider is required when clarification is enabled')
  const model = requiredText(route.model, 'interpretationAgent.model', 'CONFIG_INTERPRETATION_AGENT_MODEL_REQUIRED', 'interpretationAgent.model is required when clarification is enabled')
  const maxTokens = route.maxTokens
  if (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw configError('CONFIG_INTERPRETATION_AGENT_MAX_TOKENS_REQUIRED', 'interpretationAgent.maxTokens', 'interpretationAgent.maxTokens must be a positive safe integer when clarification is enabled')
  }
  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') throw configError('CONFIG_UNSUPPORTED_PLATFORM', undefined, `arXiv clarification requires macOS Mail.app; current platform is ${platform}`)
  return { enabled: true, recipient, allowedReplySender, interpretationAgent: { provider, model, maxTokens } }
}

/**
 * Create a newly queued clarification case from one immutable review candidate.
 * @param candidate - Persisted quality-input candidate to represent.
 * @param createdAt - UTC time at which this durable case is first written.
 * @param identity - Random opaque values, injectable for deterministic tests.
 * @returns A queued case with no irreversible mail or reply state.
 */
export function createClarificationCase(
  candidate: ClarificationCandidate,
  createdAt: string,
  identity = createClarificationCaseIdentity(),
): ClarificationCase {
  return {
    caseId: clarificationCaseId(identity.caseId),
    paperId: requiredPersistentText(candidate.paperId, 'clarification candidate paperId'),
    field: clarificationField(candidate.field),
    token: clarificationCaseToken(identity.token),
    evidenceSummary: requiredPersistentText(candidate.evidenceSummary, 'clarification candidate evidenceSummary'),
    status: 'queued',
    createdAt: clarificationTimestamp(createdAt, 'clarification case createdAt'),
  }
}

/**
 * Create random opaque values for a clarification case.
 * @param caseUuid - UUID used for the durable case identifier.
 * @param tokenUuid - UUID whose 128 random bits become the mail correlation token.
 * @returns Validated case identifier and token.
 */
export function createClarificationCaseIdentity(caseUuid = randomUUID(), tokenUuid = randomUUID()): ClarificationCaseIdentity {
  return {
    caseId: clarificationCaseId(caseUuid),
    token: clarificationCaseToken(tokenUuid.replaceAll('-', '').toUpperCase()),
  }
}

/**
 * Create the empty durable document for one run.
 * @param runId - Run identity taken from validated `quality-input.json`.
 * @returns Versioned empty clarification state.
 */
export function createClarificationFile(runId: ArxivDigestRunId): ClarificationFile {
  return { formatVersion: CLARIFICATION_FILE_FORMAT_VERSION, runId: validateArxivDigestRunId(runId), cases: [] }
}

/**
 * Append only the clarification candidates not already represented in the durable document.
 * @param file - Existing valid document.
 * @param candidates - Persisted quality-input candidates for the same run.
 * @param createdAt - UTC timestamp for each newly created case.
 * @param createIdentity - Random identity source, injectable for deterministic tests.
 * @returns Updated document and exactly the new queued cases.
 */
export function appendMissingClarificationCases(
  file: ClarificationFile,
  candidates: readonly ClarificationCandidate[],
  createdAt: string,
  createIdentity: () => ClarificationCaseIdentity = createClarificationCaseIdentity,
): { readonly file: ClarificationFile; readonly created: readonly ClarificationCase[] } {
  const timestamp = clarificationTimestamp(createdAt, 'clarification case createdAt')
  const keys = new Set(file.cases.map(caseKey))
  const created: ClarificationCase[] = []
  for (const candidate of candidates) {
    const key = candidateKey(candidate)
    if (keys.has(key)) continue
    const caseRecord = createClarificationCase(candidate, timestamp, createIdentity())
    keys.add(key)
    created.push(caseRecord)
  }
  return created.length === 0
    ? { file, created }
    : { file: { ...file, cases: [...file.cases, ...created] }, created }
}

/**
 * Move a queued case to sent only after Mail.app accepts the fixed-template message.
 * @param caseRecord - Queued durable case.
 * @param sentAt - UTC acceptance time.
 * @param deadlineAt - Product-calculated UTC deadline.
 * @returns Sent successor state.
 */
export function markClarificationCaseSent(caseRecord: ClarificationCase, sentAt: string, deadlineAt: string): ClarificationCase {
  requireTransition(caseRecord, 'sent')
  return {
    ...caseRecord,
    status: 'sent',
    sentAt: clarificationTimestamp(sentAt, 'clarification case sentAt'),
    deadlineAt: clarificationTimestamp(deadlineAt, 'clarification case deadlineAt'),
  }
}

/**
 * Persist a first-send failure without scheduling another automatic attempt.
 * @param caseRecord - Queued durable case.
 * @param error - Bounded operator diagnostic for the first failure.
 * @returns Error terminal state.
 */
export function markClarificationCaseError(caseRecord: ClarificationCase, error: string): ClarificationCase {
  requireTransition(caseRecord, 'error')
  return { ...caseRecord, status: 'error', error: requiredPersistentText(error, 'clarification case error') }
}

/**
 * Persist the one deterministically associated original reply before model interpretation.
 * @param caseRecord - Sent durable case.
 * @param reply - Bounded Mail.app reply selected by deterministic correlation.
 * @returns Answered successor state retaining the original reply.
 */
export function markClarificationCaseAnswered(caseRecord: ClarificationCase, reply: ClarificationReply): ClarificationCase {
  requireTransition(caseRecord, 'answered')
  return { ...caseRecord, status: 'answered', reply: validateClarificationReply(reply) }
}

/**
 * Complete a sent case only after a successful Inbox scan found no associated reply by deadline.
 * @param caseRecord - Sent durable case.
 * @returns Unknown terminal state.
 */
export function markClarificationCaseUnknown(caseRecord: ClarificationCase): ClarificationCase {
  requireTransition(caseRecord, 'unknown')
  return { ...caseRecord, status: 'unknown' }
}

/**
 * Add or replace a structured interpretation without changing the persisted original reply.
 * @param caseRecord - Answered case whose reply is already durable.
 * @param interpretation - Validated structured reading from the existing model route.
 * @returns Answered case with the supplied interpretation and no previous model error.
 */
export function recordClarificationInterpretation(
  caseRecord: ClarificationCase,
  interpretation: ClarificationInterpretation,
): ClarificationCase {
  if (caseRecord.status !== 'answered' || caseRecord.reply === undefined) throw transitionError(caseRecord.status, 'answered')
  const { interpretationError: _previousError, ...withoutPreviousError } = caseRecord
  return { ...withoutPreviousError, interpretation: validateClarificationInterpretation(interpretation) }
}

/**
 * Retain a model failure after the original reply is durable without changing case status.
 * @param caseRecord - Answered case whose reply is already durable.
 * @param error - Bounded interpretation failure diagnostic.
 * @returns Answered case retaining the supplied diagnostic.
 */
export function recordClarificationInterpretationError(caseRecord: ClarificationCase, error: string): ClarificationCase {
  if (caseRecord.status !== 'answered' || caseRecord.reply === undefined) throw transitionError(caseRecord.status, 'answered')
  return { ...caseRecord, interpretationError: requiredPersistentText(error, 'clarification interpretation error') }
}

/**
 * Retain a failed Inbox poll diagnostic without changing any clarification case.
 * @param file - Existing valid durable clarification document.
 * @param at - UTC timestamp at which the poll failed.
 * @param message - Bounded operator-facing failure diagnostic.
 * @returns Document with the latest poll diagnostic.
 */
export function recordClarificationPollDiagnostic(file: ClarificationFile, at: string, message: string): ClarificationFile {
  return {
    ...file,
    lastPollDiagnostic: {
      at: clarificationTimestamp(at, 'clarification poll diagnostic at'),
      message: requiredPersistentText(message, 'clarification poll diagnostic message'),
    },
  }
}

/**
 * Parse and validate the complete versioned durable clarification document.
 * @param text - UTF-8 JSON document read from `clarification.json`.
 * @returns Validated clarification state.
 */
export function parseClarificationFile(text: string): ClarificationFile {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`invalid arXiv clarification JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const document = record(value, '$', ['formatVersion', 'runId', 'cases'], ['lastPollDiagnostic'])
  if (document['formatVersion'] !== CLARIFICATION_FILE_FORMAT_VERSION) invalid('$.formatVersion', `must equal ${CLARIFICATION_FILE_FORMAT_VERSION}`)
  if (!Array.isArray(document['cases'])) invalid('$.cases', 'must be an array')
  const cases = document['cases'].map((item, index) => parseClarificationCase(item, `$.cases[${index}]`))
  assertUniqueCases(cases)
  const diagnostic = document['lastPollDiagnostic'] === undefined ? undefined : parsePollDiagnostic(document['lastPollDiagnostic'], '$.lastPollDiagnostic')
  return {
    formatVersion: CLARIFICATION_FILE_FORMAT_VERSION,
    runId: parseRunId(document['runId']),
    cases,
    ...(diagnostic === undefined ? {} : { lastPollDiagnostic: diagnostic }),
  }
}

/**
 * Serialize clarification state with stable property order and one trailing newline.
 * @param file - Validated durable clarification state.
 * @returns UTF-8 JSON ready for one guarded filesystem write.
 */
export function serializeClarificationFile(file: ClarificationFile): string {
  return `${JSON.stringify(parseClarificationFile(JSON.stringify(file)), null, 2)}\n`
}

function parseClarificationCase(value: unknown, path: string): ClarificationCase {
  const item = record(value, path, ['caseId', 'paperId', 'field', 'token', 'evidenceSummary', 'status', 'createdAt'], ['sentAt', 'deadlineAt', 'reply', 'interpretation', 'error', 'interpretationError'])
  const status = clarificationStatus(item['status'], `${path}.status`)
  const base = {
    caseId: clarificationCaseId(requiredPersistentText(item['caseId'], `${path}.caseId`)),
    paperId: requiredPersistentText(item['paperId'], `${path}.paperId`),
    field: clarificationField(item['field']),
    token: clarificationCaseToken(requiredPersistentText(item['token'], `${path}.token`)),
    evidenceSummary: requiredPersistentText(item['evidenceSummary'], `${path}.evidenceSummary`),
    status,
    createdAt: clarificationTimestamp(item['createdAt'], `${path}.createdAt`),
  } as const
  const sentAt = optionalTimestamp(item['sentAt'], `${path}.sentAt`)
  const deadlineAt = optionalTimestamp(item['deadlineAt'], `${path}.deadlineAt`)
  const reply = item['reply'] === undefined ? undefined : validateClarificationReply(parseReply(item['reply'], `${path}.reply`))
  const interpretation = item['interpretation'] === undefined ? undefined : validateClarificationInterpretation(parseInterpretation(item['interpretation'], `${path}.interpretation`))
  const error = optionalText(item['error'], `${path}.error`)
  const interpretationError = optionalText(item['interpretationError'], `${path}.interpretationError`)
  if (status === 'queued') {
    if (sentAt !== undefined || deadlineAt !== undefined || reply !== undefined || interpretation !== undefined || error !== undefined || interpretationError !== undefined) invalid(path, 'queued cases cannot contain terminal or reply state')
    return base
  }
  if (status === 'sent') {
    if (sentAt === undefined || deadlineAt === undefined || reply !== undefined || interpretation !== undefined || error !== undefined || interpretationError !== undefined) invalid(path, 'sent cases require send times and cannot contain reply or terminal state')
    return { ...base, sentAt, deadlineAt }
  }
  if (status === 'answered') {
    if (sentAt === undefined || deadlineAt === undefined || reply === undefined || error !== undefined) invalid(path, 'answered cases require send times and a reply but no send error')
    return {
      ...base,
      sentAt,
      deadlineAt,
      reply,
      ...(interpretation === undefined ? {} : { interpretation }),
      ...(interpretationError === undefined ? {} : { interpretationError }),
    }
  }
  if (status === 'unknown') {
    if (sentAt === undefined || deadlineAt === undefined || reply !== undefined || interpretation !== undefined || error !== undefined || interpretationError !== undefined) invalid(path, 'unknown cases require send times and cannot contain reply or error state')
    return { ...base, sentAt, deadlineAt }
  }
  if (sentAt !== undefined || deadlineAt !== undefined || reply !== undefined || interpretation !== undefined || error === undefined || interpretationError !== undefined) invalid(path, 'error cases require one send error and cannot contain send or reply state')
  return { ...base, status: 'error', error }
}

function parseReply(value: unknown, path: string): ClarificationReply {
  const item = record(value, path, ['receivedAt', 'from', 'subject', 'text'], ['messageId'])
  const messageId = optionalText(item['messageId'], `${path}.messageId`)
  return {
    receivedAt: clarificationTimestamp(item['receivedAt'], `${path}.receivedAt`),
    from: requiredPersistentText(item['from'], `${path}.from`),
    subject: requiredPersistentText(item['subject'], `${path}.subject`),
    text: boundedReplyText(requiredPersistentText(item['text'], `${path}.text`), `${path}.text`),
    ...(messageId === undefined ? {} : { messageId }),
  }
}

function parseInterpretation(value: unknown, path: string): ClarificationInterpretation {
  const item = record(value, path, ['status', 'confidence', 'summary', 'needsVerification'], ['value', 'support'])
  const status = requiredPersistentText(item['status'], `${path}.status`)
  const confidence = literal(item['confidence'], `${path}.confidence`, ['high', 'medium', 'low'] as const)
  const summary = boundedInterpretationText(requiredPersistentText(item['summary'], `${path}.summary`), DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES, `${path}.summary`)
  const support = optionalBoundedInterpretationText(item['support'], DEFAULT_MAX_INTERPRETATION_SUPPORT_BYTES, `${path}.support`)
  const valueText = optionalBoundedInterpretationText(item['value'], DEFAULT_MAX_INTERPRETATION_VALUE_BYTES, `${path}.value`)
  if (status === 'provided') {
    if (item['needsVerification'] !== true) invalid(`${path}.needsVerification`, 'must be true for provided')
    return {
      status,
      confidence,
      summary,
      ...(valueText === undefined ? {} : { value: valueText }),
      ...(support === undefined ? {} : { support }),
      needsVerification: true,
    }
  }
  if (!['not-public', 'release-pending', 'unknown', 'contradicts-existing-evidence', 'unusable'].includes(status)) invalid(`${path}.status`, 'is unsupported')
  if (item['needsVerification'] !== false) invalid(`${path}.needsVerification`, 'must be false unless a value was provided')
  if (valueText !== undefined) invalid(`${path}.value`, 'is only permitted for provided')
  return { status: status as Exclude<ClarificationInterpretation['status'], 'provided'>, confidence, summary, ...(support === undefined ? {} : { support }), needsVerification: false }
}

function parsePollDiagnostic(value: unknown, path: string): ClarificationPollDiagnostic {
  const item = record(value, path, ['at', 'message'])
  return { at: clarificationTimestamp(item['at'], `${path}.at`), message: requiredPersistentText(item['message'], `${path}.message`) }
}

function validateClarificationReply(reply: ClarificationReply): ClarificationReply {
  return parseReply(reply, 'clarification reply')
}

/**
 * Validate a model interpretation before durable persistence.
 * @param interpretation - Untrusted structured-output value returned by the workflow child.
 * @returns The exact supported interpretation vocabulary with bounded text fields.
 */
export function validateClarificationInterpretation(interpretation: unknown): ClarificationInterpretation {
  return parseInterpretation(interpretation, 'clarification interpretation')
}

function requireTransition(caseRecord: ClarificationCase, target: ClarificationStatus): void {
  const allowed = (caseRecord.status === 'queued' && (target === 'sent' || target === 'error'))
    || (caseRecord.status === 'sent' && (target === 'answered' || target === 'unknown'))
  if (!allowed) throw transitionError(caseRecord.status, target)
}

function transitionError(from: ClarificationStatus, target: ClarificationStatus): Error {
  return new Error(`arXiv clarification case cannot transition from ${from} to ${target}`)
}

function assertUniqueCases(cases: readonly ClarificationCase[]): void {
  const caseIds = new Set<string>()
  const tokens = new Set<string>()
  const keys = new Set<string>()
  for (const caseRecord of cases) {
    const key = caseKey(caseRecord)
    if (caseIds.has(caseRecord.caseId)) invalid('$.cases', `duplicates caseId ${caseRecord.caseId}`)
    if (tokens.has(caseRecord.token)) invalid('$.cases', `duplicates token ${caseRecord.token}`)
    if (keys.has(key)) invalid('$.cases', `duplicates paper field ${key}`)
    caseIds.add(caseRecord.caseId)
    tokens.add(caseRecord.token)
    keys.add(key)
  }
}

function caseKey(caseRecord: Pick<ClarificationCase, 'paperId' | 'field'>): string {
  return `${caseRecord.paperId}\u0000${caseRecord.field}`
}

function candidateKey(candidate: ClarificationCandidate): string {
  return `${candidate.paperId}\u0000${candidate.field}`
}

function parseRunId(value: unknown): ArxivDigestRunId {
  try {
    return validateArxivDigestRunId(requiredPersistentText(value, '$.runId'))
  } catch (error) {
    invalid('$.runId', error instanceof Error ? error.message : String(error))
  }
}

function clarificationCaseId(value: string): ClarificationCaseId {
  if (!UUID.test(value)) throw new Error('arXiv clarification case id is invalid')
  return value as ClarificationCaseId
}

function clarificationCaseToken(value: string): ClarificationCaseToken {
  if (!TOKEN.test(value)) throw new Error('arXiv clarification case token is invalid')
  return value as ClarificationCaseToken
}

function clarificationField(value: unknown): ClarificationField {
  return literal(value, 'clarification field', ['code', 'data', 'weights', 'projectUrl'] as const)
}

function clarificationStatus(value: unknown, path: string): ClarificationStatus {
  return literal(value, path, ['queued', 'sent', 'answered', 'unknown', 'error'] as const)
}

function clarificationTimestamp(value: unknown, path: string): string {
  const timestamp = requiredPersistentText(value, path)
  if (!TIMESTAMP.test(timestamp) || new Date(timestamp).toISOString() !== timestamp) invalid(path, 'must be a UTC ISO-8601 timestamp')
  return timestamp
}

function optionalTimestamp(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : clarificationTimestamp(value, path)
}

function boundedReplyText(value: string, path: string): string {
  if (new TextEncoder().encode(value).byteLength > DEFAULT_MAX_REPLY_BYTES) invalid(path, `must not exceed ${DEFAULT_MAX_REPLY_BYTES} UTF-8 bytes`)
  return value
}

function optionalBoundedInterpretationText(value: unknown, maxBytes: number, path: string): string | undefined {
  const text = optionalText(value, path)
  return text === undefined ? undefined : boundedInterpretationText(text, maxBytes, path)
}

function boundedInterpretationText(value: string, maxBytes: number, path: string): string {
  if (new TextEncoder().encode(value).byteLength > maxBytes) invalid(path, `must not exceed ${maxBytes} UTF-8 bytes`)
  return value
}

function requiredText(value: string | undefined, field: string, code: ClarificationConfigErrorCode, message: string): string {
  if (value === undefined || value.trim().length === 0) throw configError(code, field, message)
  return value.trim()
}

function requiredPersistentText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) invalid(path, 'must be a non-empty string')
  return value.trim()
}

function optionalText(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : requiredPersistentText(value, path)
}

function literal<T extends string>(value: unknown, path: string, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid(path, `must equal one of ${choices.join(', ')}`)
  return value as T
}

function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object')
  const item = value as Record<string, unknown>
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(item)) if (!allowed.has(key)) invalid(`${path}.${key}`, 'is not supported')
  for (const key of required) if (!(key in item)) invalid(`${path}.${key}`, 'is required')
  return item
}

function invalid(path: string, message: string): never {
  throw new Error(`invalid arXiv clarification document at ${path}: ${message}`)
}

function configError(code: ClarificationConfigErrorCode, field: string | undefined, message: string): ClarificationConfigError {
  return new ClarificationConfigError(field === undefined ? { code, message } : { code, field, message })
}
