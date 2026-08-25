import { describe, expect, it } from 'vitest'
import {
  arxivDigestSchedulerWeekDirectory,
  createArxivDigestSchedulerJob,
  parseArxivDigestSchedulerJob,
  previousCompleteUtcWeek,
  serializeArxivDigestSchedulerJob,
  transitionArxivDigestSchedulerJob,
} from '../src/domain.ts'

const range = { startDate: '2026-08-10', endDate: '2026-08-16' }
const createdAt = '2026-08-17T00:00:00.000Z'

describe('weekly arXiv digest scheduler domain', () => {
  it.each([
    ['Monday', '2026-08-17T00:00:00.000Z', range],
    ['Wednesday', '2026-08-19T12:34:56.000Z', range],
    ['Sunday', '2026-08-16T23:59:59.000Z', { startDate: '2026-08-03', endDate: '2026-08-09' }],
  ])('uses the last fully completed UTC Monday–Sunday week on %s', (_day, now, expected) => {
    expect(previousCompleteUtcWeek(new Date(now))).toEqual(expected)
  })

  it('serializes and parses the complete state vocabulary with required terminal metadata', () => {
    const pending = createArxivDigestSchedulerJob(range, createdAt)
    const running = transitionArxivDigestSchedulerJob(pending, 'running', '2026-08-17T00:01:00.000Z')
    const cancelled = transitionArxivDigestSchedulerJob(running, 'cancelled', '2026-08-17T00:02:00.000Z')
    const restarted = transitionArxivDigestSchedulerJob(cancelled, 'pending', '2026-08-17T00:03:00.000Z')
    const completed = transitionArxivDigestSchedulerJob(
      transitionArxivDigestSchedulerJob(restarted, 'running', '2026-08-17T00:04:00.000Z'),
      'completed',
      '2026-08-17T00:05:00.000Z',
      { runId: '20260817T000500.000Z-123e4567-e89b-12d3-a456-426614174000' },
    )
    const failed = transitionArxivDigestSchedulerJob(
      running,
      'failed',
      '2026-08-17T00:06:00.000Z',
      { error: 'workflow unavailable' },
    )

    for (const job of [pending, running, cancelled, restarted, completed, failed]) {
      expect(parseArxivDigestSchedulerJob(serializeArxivDigestSchedulerJob(job))).toEqual(job)
    }
  })

  it('rejects noncanonical ranges and invalid terminal documents', () => {
    expect(() => arxivDigestSchedulerWeekDirectory({ startDate: '2026-08-11', endDate: '2026-08-17' }))
      .toThrow('start on Monday')
    expect(() => arxivDigestSchedulerWeekDirectory({ startDate: '2026-02-30', endDate: '2026-03-08' }))
      .toThrow('YYYY-MM-DD')
    expect(() => parseArxivDigestSchedulerJob(JSON.stringify({
      ...createArxivDigestSchedulerJob(range, createdAt), status: 'completed', updatedAt: '2026-08-17T00:01:00.000Z',
    }))).toThrow('completed jobs require runId')
    expect(() => parseArxivDigestSchedulerJob(JSON.stringify({
      ...createArxivDigestSchedulerJob(range, createdAt), status: 'failed', updatedAt: '2026-08-17T00:01:00.000Z',
    }))).toThrow('failed jobs require error')
  })

  it('accepts only lifecycle transitions that preserve scheduler recovery semantics', () => {
    const pending = createArxivDigestSchedulerJob(range, createdAt)
    expect(() => transitionArxivDigestSchedulerJob(pending, 'completed', '2026-08-17T00:01:00.000Z', { runId: 'run' }))
      .toThrow('pending -> completed')
    const completed = transitionArxivDigestSchedulerJob(
      transitionArxivDigestSchedulerJob(pending, 'running', '2026-08-17T00:01:00.000Z'),
      'completed',
      '2026-08-17T00:02:00.000Z',
      { runId: 'run' },
    )
    expect(() => transitionArxivDigestSchedulerJob(completed, 'pending', '2026-08-17T00:03:00.000Z'))
      .toThrow('completed -> pending')
  })
})

describe('scheduler job document rejection', () => {
  const base = createArxivDigestSchedulerJob(range, createdAt)

  it.each([
    ['non-object document', null, 'document must be an object'],
    ['wrong schema', { ...base, schema: 'other' }, 'schema must equal'],
    ['wrong version', { ...base, version: 2 }, 'version must equal'],
    ['non-object range', { ...base, dateRange: [] }, 'dateRange must be an object'],
    ['invalid status', { ...base, status: 'unknown' }, 'status is not supported'],
    ['invalid timestamp', { ...base, createdAt: 'not-a-time' }, 'createdAt must be an ISO timestamp'],
    ['empty optional run id', { ...base, runId: '' }, 'runId must be a non-empty string'],
    ['non-string optional error', { ...base, error: 1 }, 'error must be a non-empty string'],
    ['run id outside completion', { ...base, runId: 'run' }, 'only completed jobs may contain runId'],
    ['error outside failure', { ...base, error: 'failure' }, 'only failed jobs may contain error'],
    ['non-string date', { ...base, dateRange: { startDate: 1, endDate: '2026-08-16' } }, 'YYYY-MM-DD'],
    ['impossible calendar date', { ...base, dateRange: { startDate: '2026-02-30', endDate: '2026-03-08' } }, 'YYYY-MM-DD'],
    ['reversed range', { ...base, dateRange: { startDate: '2026-08-17', endDate: '2026-08-16' } }, 'must not be after'],
    ['short range', { ...base, dateRange: { startDate: '2026-08-10', endDate: '2026-08-15' } }, 'exactly seven'],
  ])('rejects %s', (_name, document, message) => {
    expect(() => parseArxivDigestSchedulerJob(JSON.stringify(document))).toThrow(message)
  })

  it('rejects malformed JSON and terminal metadata that belongs to another lifecycle state', () => {
    expect(() => parseArxivDigestSchedulerJob('{')).toThrow('document is not valid JSON')
    expect(() => parseArxivDigestSchedulerJob(JSON.stringify({ ...base, status: 'completed', runId: 'run', error: 'failure' })))
      .toThrow('only failed jobs may contain error')
    expect(() => parseArxivDigestSchedulerJob(JSON.stringify({ ...base, status: 'failed', error: 'failure', runId: 'run' })))
      .toThrow('only completed jobs may contain runId')
  })

  it('requires metadata for terminal transition states', () => {
    const running = transitionArxivDigestSchedulerJob(base, 'running', '2026-08-17T00:01:00.000Z')
    expect(() => transitionArxivDigestSchedulerJob(running, 'completed', '2026-08-17T00:02:00.000Z')).toThrow('requires runId')
    expect(() => transitionArxivDigestSchedulerJob(running, 'failed', '2026-08-17T00:02:00.000Z')).toThrow('requires error')
  })
})
