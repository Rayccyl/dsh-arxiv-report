/** Durable weekly arXiv digest scheduler vocabulary and UTC calendar helpers. */

/** One inclusive UTC date range representing a completed ISO week. */
export interface ArxivDigestWeekRange {
  /** Monday in `YYYY-MM-DD` form. */
  readonly startDate: string
  /** Sunday in `YYYY-MM-DD` form. */
  readonly endDate: string
}

/** Current durable lifecycle state of one weekly digest job. */
export type ArxivDigestSchedulerJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

/** Persisted state for one canonical weekly date range. */
export interface ArxivDigestSchedulerJob {
  /** Fixed schema discriminator. */
  readonly schema: 'arxiv-digest-scheduler-job'
  /** Fixed document version. */
  readonly version: 1
  /** Inclusive week this job owns. */
  readonly dateRange: ArxivDigestWeekRange
  /** Current lifecycle state. */
  readonly status: ArxivDigestSchedulerJobStatus
  /** UTC creation timestamp. */
  readonly createdAt: string
  /** UTC time of the last state transition. */
  readonly updatedAt: string
  /** Completed review run id, when the review reached artifact persistence. */
  readonly runId?: string
  /** Non-sensitive failure description for operator inspection. */
  readonly error?: string
}

/** Return the complete UTC Monday–Sunday week immediately before the week containing `now`.
 * @param now - Instant used only for its UTC calendar date.
 * @returns The prior complete Monday–Sunday range.
 */
export function previousCompleteUtcWeek(now: Date): ArxivDigestWeekRange {
  const current = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const weekday = current.getUTCDay()
  const daysSinceMonday = (weekday + 6) % 7
  const end = new Date(current)
  end.setUTCDate(end.getUTCDate() - daysSinceMonday - 1)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - 6)
  return { startDate: utcDate(start), endDate: utcDate(end) }
}

/** Return the stable workspace partition for one canonical week.
 * @param range - Completed UTC Monday–Sunday range.
 * @returns Workspace-relative directory that owns its job, lock, and run artifacts.
 */
export function arxivDigestSchedulerWeekDirectory(range: ArxivDigestWeekRange): string {
  assertRange(range)
  return `arxiv-digests/${range.startDate}_${range.endDate}`
}

/** Serialize one validated scheduler job as a canonical pretty JSON document.
 * @param job - Durable scheduler state to validate and serialize.
 * @returns Newline-terminated JSON suitable for guarded filesystem persistence.
 */
export function serializeArxivDigestSchedulerJob(job: ArxivDigestSchedulerJob): string {
  return `${JSON.stringify(validateArxivDigestSchedulerJob(job), null, 2)}\n`
}

/** Parse and validate one durable scheduler job document.
 * @param text - JSON document read from the scheduler state file.
 * @returns Validated durable scheduler state.
 */
export function parseArxivDigestSchedulerJob(text: string): ArxivDigestSchedulerJob {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error('invalid arXiv digest scheduler job: document is not valid JSON', { cause: error })
  }
  return validateArxivDigestSchedulerJob(value)
}

/** Validate a scheduler job received from a durable file or same-process transition.
 * @param value - Parsed durable value or in-memory transition result.
 * @returns Validated scheduler state with only legal fields for its lifecycle state.
 */
export function validateArxivDigestSchedulerJob(value: unknown): ArxivDigestSchedulerJob {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('document must be an object')
  const record = value as Record<string, unknown>
  if (record.schema !== 'arxiv-digest-scheduler-job') invalid('schema must equal "arxiv-digest-scheduler-job"')
  if (record.version !== 1) invalid('version must equal 1')
  if (record.dateRange === null || typeof record.dateRange !== 'object' || Array.isArray(record.dateRange)) invalid('dateRange must be an object')
  const rawRange = record.dateRange as Record<string, unknown>
  const range = { startDate: date(rawRange.startDate, 'dateRange.startDate'), endDate: date(rawRange.endDate, 'dateRange.endDate') }
  assertRange(range)
  const status = statusOf(record.status)
  const createdAt = timestamp(record.createdAt, 'createdAt')
  const updatedAt = timestamp(record.updatedAt, 'updatedAt')
  const runId = optionalText(record.runId, 'runId')
  const error = optionalText(record.error, 'error')
  if (status === 'completed' && runId === undefined) invalid('completed jobs require runId')
  if (status !== 'completed' && runId !== undefined) invalid('only completed jobs may contain runId')
  if (status === 'failed' && error === undefined) invalid('failed jobs require error')
  if (status !== 'failed' && error !== undefined) invalid('only failed jobs may contain error')
  return {
    schema: 'arxiv-digest-scheduler-job', version: 1, dateRange: range, status, createdAt, updatedAt,
    ...(runId === undefined ? {} : { runId }), ...(error === undefined ? {} : { error }),
  }
}

/** Build the first durable record for a canonical weekly job.
 * @param range - Completed UTC Monday–Sunday range the job owns.
 * @param now - UTC creation timestamp.
 * @returns Initial pending durable job state.
 */
export function createArxivDigestSchedulerJob(range: ArxivDigestWeekRange, now: string): ArxivDigestSchedulerJob {
  assertRange(range)
  timestamp(now, 'now')
  return { schema: 'arxiv-digest-scheduler-job', version: 1, dateRange: range, status: 'pending', createdAt: now, updatedAt: now }
}

/** Apply one legal lifecycle transition without mutating the prior durable snapshot.
 * @param prior - Existing validated durable state.
 * @param status - Requested legal successor state.
 * @param now - UTC timestamp for the successor state.
 * @param details - Required terminal-state metadata, when applicable.
 * @returns New validated scheduler state.
 */
export function transitionArxivDigestSchedulerJob(
  prior: ArxivDigestSchedulerJob,
  status: ArxivDigestSchedulerJobStatus,
  now: string,
  details: { readonly runId?: string; readonly error?: string } = {},
): ArxivDigestSchedulerJob {
  timestamp(now, 'now')
  const valid = prior.status === 'pending'
    ? status === 'running' || status === 'cancelled'
    : prior.status === 'running'
      ? status === 'completed' || status === 'failed' || status === 'cancelled'
      : prior.status === 'cancelled'
        ? status === 'pending'
        : false
  if (!valid) throw new Error(`invalid arXiv digest scheduler transition: ${prior.status} -> ${status}`)
  if (status === 'completed' && details.runId === undefined) throw new Error('completed arXiv digest scheduler job requires runId')
  if (status === 'failed' && details.error === undefined) throw new Error('failed arXiv digest scheduler job requires error')
  return {
    schema: prior.schema, version: prior.version, dateRange: prior.dateRange, status, createdAt: prior.createdAt, updatedAt: now,
    ...(status === 'completed' ? { runId: details.runId as string } : {}),
    ...(status === 'failed' ? { error: details.error as string } : {}),
  }
}

function utcDate(value: Date): string { return value.toISOString().slice(0, 10) }
function date(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(`${field} must be a YYYY-MM-DD date`)
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid(`${field} must be a YYYY-MM-DD date`)
  return value
}
function timestamp(value: unknown, field: string): string { if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) invalid(`${field} must be an ISO timestamp`); return value }
function optionalText(value: unknown, field: string): string | undefined { if (value === undefined) return undefined; if (typeof value !== 'string' || value.length === 0) invalid(`${field} must be a non-empty string when present`); return value }
function statusOf(value: unknown): ArxivDigestSchedulerJobStatus { if (value === 'pending' || value === 'running' || value === 'completed' || value === 'failed' || value === 'cancelled') return value; invalid('status is not supported') }
function invalid(message: string): never { throw new Error(`invalid arXiv digest scheduler job: ${message}`) }
function assertRange(range: ArxivDigestWeekRange): void {
  date(range.startDate, 'startDate')
  date(range.endDate, 'endDate')
  if (range.startDate > range.endDate) throw new Error('arXiv digest scheduler week startDate must not be after endDate')
  if (daysBetween(range.startDate, range.endDate) !== 6) throw new Error('arXiv digest scheduler range must contain exactly seven UTC dates')
  const startWeekday = new Date(`${range.startDate}T00:00:00.000Z`).getUTCDay()
  const endWeekday = new Date(`${range.endDate}T00:00:00.000Z`).getUTCDay()
  if (startWeekday !== 1 || endWeekday !== 0) throw new Error('arXiv digest scheduler range must start on Monday and end on Sunday')
}
function daysBetween(start: string, end: string): number { return Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000) }
