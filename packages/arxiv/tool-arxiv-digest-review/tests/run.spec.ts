import { describe, expect, it } from 'vitest'
import { createArxivDigestRunId, validateArxivDigestRunId } from '../src/run.ts'

describe('arXiv digest run identity', () => {
  it('creates a deterministic filesystem-safe id from UTC time and UUID', () => {
    const runId = createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')
    expect(runId).toBe('20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000')
    expect(validateArxivDigestRunId(runId)).toBe(runId)
  })

  it('rejects non-canonical timestamps, UUIDs, and path-injection characters', () => {
    expect(() => createArxivDigestRunId('2026-08-17T08:00:00Z', '123e4567-e89b-12d3-a456-426614174000')).toThrow('timestamp')
    expect(() => createArxivDigestRunId('2026-02-29T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')).toThrow('timestamp')
    expect(() => createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-42661417400')).toThrow('UUID')
    expect(() => validateArxivDigestRunId('../report')).toThrow('run id')
  })
})
