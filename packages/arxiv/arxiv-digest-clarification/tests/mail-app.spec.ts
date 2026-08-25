import { describe, expect, it, vi } from 'vitest'
import {
  CLARIFICATION_DEADLINE_MS,
  CLARIFICATION_INBOX_SCRIPT,
  CLARIFICATION_SEND_SCRIPT,
  ClarificationMailAppAdapter,
  buildClarificationBody,
  buildClarificationSubject,
  correlateClarificationReply,
  markClarificationCaseSent,
  markClarificationCaseUnknown,
  recordClarificationPollDiagnostic,
  createClarificationCase,
  type ClarificationCase,
} from '../src/index.ts'

const candidate = {
  paperId: '2401.12345',
  title: 'A bounded clarification paper',
  field: 'code' as const,
  evidenceSummary: 'The public record does not identify a source repository.',
}
const createdAt = '2026-08-19T00:00:00.000Z'
const identity = () => ({
  caseId: '123e4567-e89b-12d3-a456-426614174000' as never,
  token: '123E4567E89B12D3A456426614174000' as never,
})

function queuedCase(): ClarificationCase {
  return createClarificationCase(candidate, createdAt, identity())
}

function sentCase(): ClarificationCase {
  return markClarificationCaseSent(queuedCase(), '2026-08-19T01:00:00.000Z', '2026-08-20T01:00:00.000Z')
}

function message(overrides: Partial<{ messageId: string; from: string; subject: string; receivedAt: string; text: string }> = {}) {
  return {
    messageId: 'message-1',
    from: 'research@example.test',
    subject: `[DSH-CLARIFY:${sentCase().token}] reply`,
    receivedAt: '2026-08-19T02:00:00.000Z',
    text: 'The source is available at https://example.test/repo.',
    ...overrides,
  }
}

describe('ClarificationMailAppAdapter', () => {
  it('sends fixed template values through osascript argv and records acceptance only after success', async () => {
    const run = vi.fn(async () => ({ stdout: 'sent\n', stderr: '' }))
    const adapter = new ClarificationMailAppAdapter({ platform: 'darwin', run, now: () => '2026-08-19T01:00:00.000Z' })
    const queued = queuedCase()
    const receipt = await adapter.send(queued, 'digest@example.test')

    expect(receipt).toMatchObject({
      sentAt: '2026-08-19T01:00:00.000Z',
      deadlineAt: '2026-08-20T01:00:00.000Z',
      subject: buildClarificationSubject(queued),
      body: buildClarificationBody(queued),
    })
    expect(run).toHaveBeenCalledWith(
      'osascript',
      ['-e', CLARIFICATION_SEND_SCRIPT, 'digest@example.test', receipt.subject, receipt.body],
      expect.any(AbortSignal),
    )
    expect(CLARIFICATION_SEND_SCRIPT).not.toContain(queued.paperId)
    expect(CLARIFICATION_SEND_SCRIPT).not.toContain(String(queued.token))
    expect(CLARIFICATION_DEADLINE_MS).toBe(86_400_000)
  })

  it('does not mark a queued case sent when Mail.app rejects the command', async () => {
    const adapter = new ClarificationMailAppAdapter({
      platform: 'darwin',
      run: vi.fn(async () => { throw new Error('Not authorized to send Apple events to Mail.') }),
    })
    const queued = queuedCase()
    await expect(adapter.send(queued, 'digest@example.test')).rejects.toThrow('Not authorized')
    expect(queued.status).toBe('queued')
  })

  it('reads only the configured sender through the fixed Inbox script', async () => {
    const run = vi.fn(async () => ({ stdout: JSON.stringify([message()]), stderr: '' }))
    const adapter = new ClarificationMailAppAdapter({ platform: 'darwin', run })
    const messages = await adapter.readInbox('research@example.test')
    expect(messages).toEqual([message()])
    expect(run).toHaveBeenCalledWith('osascript', ['-e', CLARIFICATION_INBOX_SCRIPT, 'research@example.test'], expect.any(AbortSignal))
    expect(CLARIFICATION_INBOX_SCRIPT).not.toContain('research@example.test')
  })

  it('correlates only sender, exact token, and inclusive received-date window, choosing the earliest message', () => {
    const sent = sentCase()
    const selected = correlateClarificationReply(sent, [
      message({ messageId: 'late', receivedAt: '2026-08-19T03:00:00.000Z' }),
      message({ messageId: 'earliest', receivedAt: '2026-08-19T01:00:00.000Z' }),
      message({ messageId: 'wrong-sender', from: 'other@example.test' }),
      message({ messageId: 'wrong-token', subject: '[DSH-CLARIFY:FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF] reply' }),
      message({ messageId: 'before-window', receivedAt: '2026-08-19T00:59:59.999Z' }),
      message({ messageId: 'after-window', receivedAt: '2026-08-20T01:00:00.001Z' }),
    ], 'research@example.test')
    expect(selected).toMatchObject({ messageId: 'earliest', receivedAt: '2026-08-19T01:00:00.000Z' })
  })

  it('leaves a case unchanged when no message matches', () => {
    const sent = sentCase()
    expect(correlateClarificationReply(sent, [message({ from: 'other@example.test' })], 'research@example.test')).toBeUndefined()
    expect(sent.status).toBe('sent')
  })

  it('keeps sent state when Inbox access fails and records a poll diagnostic separately', async () => {
    const adapter = new ClarificationMailAppAdapter({
      platform: 'darwin',
      run: vi.fn(async () => { throw new Error('Not authorized to send Apple events to Mail.') }),
    })
    const sent = sentCase()
    await expect(adapter.readInbox('research@example.test')).rejects.toThrow('Not authorized')
    const file = recordClarificationPollDiagnostic({ formatVersion: 1, runId: '20260819T000000.000Z-123e4567-e89b-12d3-a456-426614174000' as never, cases: [sent] }, '2026-08-19T04:00:00.000Z', 'Not authorized to send Apple events to Mail.')
    expect(file.cases[0]).toEqual(sent)
    expect(file.lastPollDiagnostic?.message).toContain('Not authorized')
    expect(() => markClarificationCaseUnknown(sent)).not.toThrow()
    expect(sent.status).toBe('sent')
  })

  it('rejects malformed Inbox output and oversized reply text', async () => {
    const malformed = new ClarificationMailAppAdapter({ platform: 'darwin', run: vi.fn(async () => ({ stdout: '{', stderr: '' })) })
    await expect(malformed.readInbox('research@example.test')).rejects.toThrow('invalid Mail.app Inbox JSON')
    const oversized = new ClarificationMailAppAdapter({
      platform: 'darwin',
      run: vi.fn(async () => ({ stdout: JSON.stringify([message({ text: 'x'.repeat(32_769) })]), stderr: '' })),
    })
    await expect(oversized.readInbox('research@example.test')).rejects.toThrow('exceeds 32768')
  })
})
