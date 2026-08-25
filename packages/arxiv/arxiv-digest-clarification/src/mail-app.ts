/** Fixed-template Mail.app send and restricted Inbox correlation for clarification cases. */

import { runNativeCommand, type NativeCommandRunner } from '@deepseek-ai/dsh-native-command'
import type { ClarificationCase, ClarificationField, ClarificationReply } from './domain.ts'

/** The only external mail client supported by arXiv clarification. */
export const CLARIFICATION_MAIL_CLIENT = 'Mail.app'

/** Product-fixed response window measured from accepted send time. */
export const CLARIFICATION_DEADLINE_MS = 24 * 60 * 60 * 1000

/** Maximum stdout accepted from the restricted Inbox query. */
export const MAX_CLARIFICATION_INBOX_BYTES = 1_048_576

/**
 * Build the exact marker used in every clarification subject and correlation query.
 * @param token - Opaque case token copied into the subject marker.
 * @returns The fixed subject marker containing the supplied token.
 */
export function clarificationSubjectToken(token: ClarificationCase['token']): string {
  return `[DSH-CLARIFY:${token}]`
}

/** Mail.app fields returned by the restricted Inbox query. */
export interface ClarificationInboxMessage {
  /** Optional Mail.app message identifier. */
  readonly messageId?: string
  /** Sender address reported by Mail.app. */
  readonly from: string
  /** Subject reported by Mail.app. */
  readonly subject: string
  /** Date received reported by Mail.app. */
  readonly receivedAt: string
  /** Plain-text message content, bounded before persistence. */
  readonly text: string
}

/** Result of a successful fixed-template send. */
export interface ClarificationSendReceipt {
  /** Timestamp captured after Mail.app accepted the send. */
  readonly sentAt: string
  /** Product-calculated deadline for Inbox correlation. */
  readonly deadlineAt: string
  /** Subject passed to Mail.app. */
  readonly subject: string
  /** Plain-text body passed to Mail.app. */
  readonly body: string
}

/** Testable native command and clock hooks. */
export interface ClarificationMailAppInternals {
  /** Host platform override. */
  readonly platform?: NodeJS.Platform
  /** No-shell command runner override. */
  readonly run?: NativeCommandRunner
  /** UTC clock override. */
  readonly now?: () => string
}

/** Fixed AppleScript send program; all dynamic values arrive through argv. */
export const CLARIFICATION_SEND_SCRIPT = String.raw`on run argv
  set recipientAddress to item 1 of argv
  set messageSubject to item 2 of argv
  set messageBody to item 3 of argv
  tell application "Mail"
    set newMessage to make new outgoing message with properties {subject:messageSubject, content:messageBody}
    tell newMessage
      make new to recipient at end of to recipients with properties {address:recipientAddress}
    end tell
    send newMessage
  end tell
  return "sent"
end run`

/** Fixed AppleScript Inbox program; only the configured sender and required fields are read. */
export const CLARIFICATION_INBOX_SCRIPT = String.raw`on run argv
  set allowedSender to item 1 of argv
  set outputText to "["
  set firstRecord to true
  tell application "Mail"
    repeat with mailboxMessage in messages of inbox
      set messageSender to sender of mailboxMessage as text
      if messageSender is allowedSender then
        set messageSubject to subject of mailboxMessage as text
        set messageReceivedAt to date received of mailboxMessage as text
        set messageContent to content of mailboxMessage as text
        set messageIdText to ""
        try
          set messageIdText to id of mailboxMessage as text
        end try
        if firstRecord is false then set outputText to outputText & ","
        set firstRecord to false
        set outputText to outputText & "{\"messageId\":\"" & my jsonEscape(messageIdText) & "\",\"from\":\"" & my jsonEscape(messageSender) & "\",\"subject\":\"" & my jsonEscape(messageSubject) & "\",\"receivedAt\":\"" & my jsonEscape(messageReceivedAt) & "\",\"text\":\"" & my jsonEscape(messageContent) & "\"}"
      end if
    end repeat
  end tell
  return outputText & "]"
end run

on jsonEscape(value)
  set escaped to value as text
  set escaped to my replaceText(escaped, "\\", "\\\\")
  set escaped to my replaceText(escaped, "\"", "\\\"")
  set escaped to my replaceText(escaped, return, "\\r")
  set escaped to my replaceText(escaped, linefeed, "\\n")
  return escaped
end jsonEscape

on replaceText(theText, searchString, replacementString)
  set AppleScript's text item delimiters to searchString
  set textItems to every text item of theText
  set AppleScript's text item delimiters to replacementString
  set replacedText to textItems as text
  set AppleScript's text item delimiters to ""
  return replacedText
end replaceText`

const FIELD_LABELS: Readonly<Record<ClarificationField, string>> = {
  code: 'code repository',
  data: 'dataset',
  weights: 'model weights',
  projectUrl: 'project URL',
}

const FIELD_QUESTIONS: Readonly<Record<ClarificationField, string>> = {
  code: 'If a public code repository exists for this paper, please reply with its URL; otherwise say that it is not public or is not available yet.',
  data: 'If a public dataset exists for this paper, please reply with its URL; otherwise say that it is not public or is not available yet.',
  weights: 'If public model weights exist for this paper, please reply with their URL; otherwise say that they are not public or are not available yet.',
  projectUrl: 'If the project has a public project URL, please reply with it; otherwise say that it is not public or is not available yet.',
}

/**
 * Return the fixed availability question for one supported clarification field.
 * @param field - Supported field selected from persisted quality input.
 * @returns The field-specific fixed question used in both Mail.app and model input.
 */
export function clarificationFieldQuestion(field: ClarificationField): string {
  return FIELD_QUESTIONS[field]
}

/** Restricted Mail.app adapter used only by the later scheduler reconciliation. */
export class ClarificationMailAppAdapter {
  private readonly platform: NodeJS.Platform
  private readonly run: NativeCommandRunner
  private readonly now: () => string

  /**
   * @param internals - Optional host, command, and clock hooks for deterministic tests.
   */
  constructor(internals: ClarificationMailAppInternals = {}) {
    this.platform = internals.platform ?? process.platform
    this.run = internals.run ?? runNativeCommand
    this.now = internals.now ?? (() => new Date().toISOString())
  }

  /**
   * Report whether this adapter can invoke macOS Mail.app.
   * @returns Whether the configured host is macOS.
   */
  available(): boolean {
    return this.platform === 'darwin'
  }

  /**
   * Send one fixed-template clarification message without changing durable case state.
   * @param caseRecord - Queued case whose paper and evidence summary fill the template.
   * @param recipient - Validated fixed recipient from clarification configuration.
   * @param signal - Cancellation signal forwarded to osascript.
   * @returns Acceptance timestamp and the exact fixed-template values sent.
   */
  async send(caseRecord: ClarificationCase, recipient: string, signal?: AbortSignal): Promise<ClarificationSendReceipt> {
    if (caseRecord.status !== 'queued') throw new Error(`clarification case ${caseRecord.caseId} is not queued`)
    if (!this.available()) throw new Error(`arXiv clarification requires macOS Mail.app; current platform is ${this.platform}`)
    if (!/^\S+@\S+$/.test(recipient)) throw new Error(`invalid clarification recipient address: ${recipient}`)
    const subject = buildClarificationSubject(caseRecord)
    const body = buildClarificationBody(caseRecord)
    await this.run('osascript', ['-e', CLARIFICATION_SEND_SCRIPT, recipient, subject, body], signal ?? new AbortController().signal)
    const sentAt = validateTimestamp(this.now(), 'Mail.app acceptedAt')
    return { sentAt, deadlineAt: new Date(Date.parse(sentAt) + CLARIFICATION_DEADLINE_MS).toISOString(), subject, body }
  }

  /**
   * Read only sender-matching Inbox messages from Mail.app.
   * @param allowedReplySender - Exact configured sender passed as an AppleScript argument.
   * @param signal - Cancellation signal forwarded to osascript.
   * @returns Parsed bounded messages from the Inbox.
   */
  async readInbox(allowedReplySender: string, signal?: AbortSignal): Promise<readonly ClarificationInboxMessage[]> {
    if (!this.available()) throw new Error(`arXiv clarification requires macOS Mail.app; current platform is ${this.platform}`)
    if (!/^\S+@\S+$/.test(allowedReplySender)) throw new Error(`invalid clarification reply sender address: ${allowedReplySender}`)
    const result = await this.run('osascript', ['-e', CLARIFICATION_INBOX_SCRIPT, allowedReplySender], signal ?? new AbortController().signal)
    if (Buffer.byteLength(result.stdout, 'utf8') > MAX_CLARIFICATION_INBOX_BYTES) throw new Error(`clarification Inbox output exceeds ${MAX_CLARIFICATION_INBOX_BYTES} bytes`)
    return parseInboxMessages(result.stdout)
  }
}

/**
 * Build the fixed subject for a case.
 * @param caseRecord - Case supplying the paper ID and opaque token.
 * @returns Subject with an exact correlation marker.
 */
export function buildClarificationSubject(caseRecord: Pick<ClarificationCase, 'paperId' | 'field' | 'token'>): string {
  return `${clarificationSubjectToken(caseRecord.token)} arXiv ${caseRecord.paperId} ${FIELD_LABELS[caseRecord.field]} availability`
}

/**
 * Build the fixed plain-text clarification body.
 * @param caseRecord - Case supplying only bounded persisted context.
 * @returns Fixed question and evidence summary.
 */
export function buildClarificationBody(caseRecord: Pick<ClarificationCase, 'paperId' | 'field' | 'evidenceSummary' | 'token'>): string {
  return [
    'DeepSeek arXiv digest clarification request',
    '',
    `Paper: arXiv ${caseRecord.paperId}`,
    `Missing field: ${FIELD_LABELS[caseRecord.field]}`,
    `Evidence summary: ${caseRecord.evidenceSummary}`,
    '',
    clarificationFieldQuestion(caseRecord.field),
    '',
    `Please keep ${clarificationSubjectToken(caseRecord.token)} in the subject when replying.`,
    'This reply will be treated as a user statement and checked independently before it is used as evidence.',
  ].join('\n')
}

/**
 * Select the earliest message matching sender, exact token marker, and inclusive date window.
 * @param caseRecord - Sent case whose send and deadline delimit the window.
 * @param messages - Successfully read Inbox messages.
 * @param allowedReplySender - Exact configured sender.
 * @returns The earliest matching reply, or undefined when no message matches all conditions.
 */
export function correlateClarificationReply(
  caseRecord: Pick<ClarificationCase, 'token' | 'sentAt' | 'deadlineAt'>,
  messages: readonly ClarificationInboxMessage[],
  allowedReplySender: string,
): ClarificationReply | undefined {
  if (caseRecord.sentAt === undefined || caseRecord.deadlineAt === undefined) throw new Error('sent clarification case requires sentAt and deadlineAt')
  const start = parseTimestamp(caseRecord.sentAt, 'clarification sentAt')
  const deadline = parseTimestamp(caseRecord.deadlineAt, 'clarification deadlineAt')
  const marker = clarificationSubjectToken(caseRecord.token)
  const matches = messages
    .filter(message => message.from === allowedReplySender && message.subject.includes(marker))
    .map(message => ({ message, receivedAt: parseTimestamp(message.receivedAt, 'Inbox receivedAt') }))
    .filter(({ receivedAt }) => receivedAt >= start && receivedAt <= deadline)
    .sort((left, right) => left.receivedAt - right.receivedAt)
  const selected = matches[0]?.message
  if (selected === undefined) return undefined
  return {
    ...(selected.messageId === undefined ? {} : { messageId: selected.messageId }),
    receivedAt: selected.receivedAt,
    from: selected.from,
    subject: selected.subject,
    text: selected.text,
  }
}

function parseInboxMessages(text: string): readonly ClarificationInboxMessage[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`invalid Mail.app Inbox JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!Array.isArray(value)) throw new Error('Mail.app Inbox result must be an array')
  return value.map((item, index) => parseInboxMessage(item, index))
}

function parseInboxMessage(value: unknown, index: number): ClarificationInboxMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`Mail.app Inbox message ${index} must be an object`)
  const item = value as Record<string, unknown>
  const from = requiredString(item['from'], `Mail.app Inbox message ${index}.from`)
  const subject = requiredString(item['subject'], `Mail.app Inbox message ${index}.subject`)
  const receivedAt = requiredString(item['receivedAt'], `Mail.app Inbox message ${index}.receivedAt`)
  const text = requiredString(item['text'], `Mail.app Inbox message ${index}.text`)
  const rawMessageId = item['messageId']
  const messageId = rawMessageId === undefined || rawMessageId === '' ? undefined : requiredString(rawMessageId, `Mail.app Inbox message ${index}.messageId`)
  if (Buffer.byteLength(text, 'utf8') > 32_768) throw new Error(`Mail.app Inbox message ${index}.text exceeds 32768 UTF-8 bytes`)
  validateTimestamp(receivedAt, `Mail.app Inbox message ${index}.receivedAt`)
  return { ...(messageId === undefined ? {} : { messageId }), from, subject, receivedAt, text }
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

function validateTimestamp(value: string, label: string): string {
  parseTimestamp(value, label)
  return value
}

function parseTimestamp(value: string, label: string): number {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) throw new Error(`${label} must be a valid timestamp`)
  return timestamp
}
