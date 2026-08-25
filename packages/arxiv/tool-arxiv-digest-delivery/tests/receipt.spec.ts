import { describe, expect, it } from 'vitest'
import {
  acceptedDelivery,
  appendDeliveryAttempt,
  createDeliveryIdempotencyKey,
  createDeliveryIdentity,
  emptyDeliveryReceipt,
  withDeliveryLock,
  type DeliveryIdentity,
} from '../src/receipt.ts'
import type { ArxivDigestValidatedArtifacts } from '../src/validation.ts'

const reportSha256 = 'a'.repeat(64)
const evidenceSha256 = 'b'.repeat(64)
const runId = '20260818T000000.000Z-123e4567-e89b-12d3-a456-426614174000'
const artifacts = {
  manifestDocument: { runId },
  basenames: ['report.md', 'evidence.json'],
  reportSha256,
  evidenceSha256,
} as unknown as ArxivDigestValidatedArtifacts

const identity = createDeliveryIdentity(artifacts, [' reader@example.com ', 'owner@example.com'], ' Digest ')
const acceptedAttempt = {
  attemptedAt: '2026-08-19T00:00:00.000Z',
  status: 'accepted' as const,
  deliveryId: 'delivery-1',
  provider: 'mail',
  transport: 'smtp',
  acceptedAt: '2026-08-19T00:00:01.000Z',
}

function keyFor(overrides: Partial<DeliveryIdentity> = {}) {
  return createDeliveryIdempotencyKey({ ...identity, ...overrides })
}

describe('arXiv digest delivery receipt identity', () => {
  it('canonicalizes recipient whitespace and order while retaining the verified attachment hashes', () => {
    expect(identity).toMatchObject({
      runId,
      to: ['owner@example.com', 'reader@example.com'],
      subject: 'Digest',
      attachments: [
        { name: 'report.md', sha256: reportSha256 },
        { name: 'evidence.json', sha256: evidenceSha256 },
      ],
    })
    expect(keyFor()).toBe(createDeliveryIdempotencyKey(createDeliveryIdentity(artifacts, ['owner@example.com', 'reader@example.com'], 'Digest')))
    expect(keyFor({ subject: 'Other' })).not.toBe(keyFor())
    expect(keyFor({ attachments: [{ name: 'report.md', sha256: 'c'.repeat(64) }, ...identity.attachments.slice(1)] })).not.toBe(keyFor())
  })

  it('appends attempts and rejects a conflicting identity for the same key', () => {
    const key = keyFor()
    const initial = appendDeliveryAttempt(emptyDeliveryReceipt(runId), identity, key, { attemptedAt: '2026-08-19T00:00:00.000Z', status: 'pending' })
    const complete = appendDeliveryAttempt(initial, identity, key, acceptedAttempt)
    expect(complete.records[0]?.attempts).toHaveLength(2)
    expect(complete.records[0]?.latestStatus).toBe('accepted')
    expect(acceptedDelivery(complete.records[0]!)).toEqual({ deliveryId: 'delivery-1', provider: 'mail', transport: 'smtp', acceptedAt: acceptedAttempt.acceptedAt })
    expect(() => appendDeliveryAttempt(initial, { ...identity, subject: 'Other' }, key, acceptedAttempt)).toThrowError(/idempotency key conflicts/)
  })

  it('serializes same-key operations instead of invoking them concurrently', async () => {
    const events: string[] = []
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const first = withDeliveryLock('same', async () => {
      events.push('first-start')
      await hold
      events.push('first-end')
    })
    const second = withDeliveryLock('same', async () => {
      events.push('second-start')
    })
    await Promise.resolve()
    expect(events).toEqual(['first-start'])
    release()
    await Promise.all([first, second])
    expect(events).toEqual(['first-start', 'first-end', 'second-start'])
  })
})
