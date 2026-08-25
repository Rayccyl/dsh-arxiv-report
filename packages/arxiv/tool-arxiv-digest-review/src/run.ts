/** Run identity utilities for durable arXiv digest artifacts. */

import { randomUUID } from 'node:crypto'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one arXiv digest execution and its persisted artifact pair. */
export type ArxivDigestRunId = Branded<'ArxivDigestRunId'>

const GENERATED_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const RUN_ID = /^\d{8}T\d{6}\.\d{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Brand a validated run identifier.
 * @param runId - Validated run identifier.
 * @returns The same value with the run identifier brand.
 */
export function ArxivDigestRunId(runId: string): ArxivDigestRunId {
  return runId as ArxivDigestRunId
}

/**
 * Create a filesystem-safe unique identifier for one digest execution.
 * @param generatedAt - UTC timestamp used as the human-readable run prefix.
 * @param uuid - UUID suffix; injectable for deterministic tests.
 * @returns A stable identifier for the lifetime of one run.
 */
export function createArxivDigestRunId(generatedAt: string, uuid = randomUUID()): ArxivDigestRunId {
  const match = GENERATED_AT.exec(generatedAt)
  if (match === null || new Date(generatedAt).toISOString() !== generatedAt) {
    throw new Error('arXiv digest run timestamp must be a UTC ISO-8601 timestamp')
  }
  if (!UUID.test(uuid)) throw new Error('arXiv digest run UUID is invalid')
  return ArxivDigestRunId(`${generatedAt.replaceAll('-', '').replaceAll(':', '')}-${uuid}`)
}

/**
 * Validate a persisted run identifier before using it as a path component.
 * @param runId - Candidate run identifier.
 * @returns The accepted run identifier.
 */
export function validateArxivDigestRunId(runId: string): ArxivDigestRunId {
  if (!RUN_ID.test(runId)) throw new Error('arXiv digest run id is invalid')
  return ArxivDigestRunId(runId)
}
