/** Guarded filesystem persistence and cross-process lease locking for weekly digest jobs. */

import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsTarget, FsVersion } from '@deepseek-ai/dsh-fs'
import {
  arxivDigestSchedulerWeekDirectory,
  createArxivDigestSchedulerJob,
  parseArxivDigestSchedulerJob,
  serializeArxivDigestSchedulerJob,
  transitionArxivDigestSchedulerJob,
  type ArxivDigestSchedulerJob,
  type ArxivDigestSchedulerJobStatus,
  type ArxivDigestWeekRange,
} from './domain.ts'

interface LockDocument { readonly version: 1; readonly owner: string; readonly expiresAt: string }
interface StoredJob { readonly job: ArxivDigestSchedulerJob; readonly version: FsVersion }

/** Handle for a lease the caller must release after its weekly job settles. */
export interface ArxivDigestSchedulerLease {
  /** Renew before the expiration time to preserve exclusive ownership.
   * @param now - Current wall-clock time used to calculate the renewed expiry.
   * @returns Whether this owner still held the observed lock version.
   */
  renew(now: Date): Promise<boolean>
  /** Delete-free release: expiration makes the guarded lock safely reclaimable.
   * @returns Nothing; it only disables later local renewal attempts.
   */
  release(): void
}

/** Read one weekly state record, creating its initial pending record exactly once when absent.
 * @param ctx - Context that exposes the filesystem capability.
 * @param workspace - Workspace that owns scheduler files.
 * @param policy - Filesystem policy for the scheduler workspace.
 * @param range - Canonical completed UTC week to load.
 * @param now - UTC timestamp for a newly created state record.
 * @param signal - Cancellation signal for filesystem work.
 * @returns The existing or atomically created pending job.
 */
export async function loadOrCreateArxivDigestSchedulerJob(
  ctx: Context,
  workspace: string,
  policy: SandboxExecutionPolicy,
  range: ArxivDigestWeekRange,
  now: string,
  signal: AbortSignal,
): Promise<ArxivDigestSchedulerJob> {
  const target = await stateTarget(ctx, workspace, range, signal)
  const existing = await readJob(ctx, target, signal)
  if (existing !== undefined) return existing.job
  const initial = createArxivDigestSchedulerJob(range, now)
  try {
    await ctx.fs.writeText(target, serializeArxivDigestSchedulerJob(initial), { kind: 'createIfAbsent' }, signal, policy)
    return initial
  } catch (error) {
    if (!isObservationRace(error)) throw error
    const raced = await readJob(ctx, target, signal)
    if (raced === undefined) throw new Error('arXiv digest scheduler job disappeared during creation race')
    return raced.job
  }
}

/** Move a weekly job to a legal state with an optimistic version guard.
 * @param ctx - Context that exposes the filesystem capability.
 * @param workspace - Workspace that owns scheduler files.
 * @param policy - Filesystem policy for the scheduler workspace.
 * @param range - Canonical completed UTC week to update.
 * @param status - Requested legal successor state.
 * @param now - UTC timestamp for the transition.
 * @param details - Required run or failure detail for terminal states.
 * @param signal - Cancellation signal for filesystem work.
 * @returns The durable successor state after its guarded write.
 */
export async function transitionStoredArxivDigestSchedulerJob(
  ctx: Context,
  workspace: string,
  policy: SandboxExecutionPolicy,
  range: ArxivDigestWeekRange,
  status: ArxivDigestSchedulerJobStatus,
  now: string,
  details: { readonly runId?: string; readonly error?: string },
  signal: AbortSignal,
): Promise<ArxivDigestSchedulerJob> {
  const target = await stateTarget(ctx, workspace, range, signal)
  const existing = await readJob(ctx, target, signal)
  if (existing === undefined) throw new Error('arXiv digest scheduler state is absent after lock acquisition')
  const next = transitionArxivDigestSchedulerJob(existing.job, status, now, details)
  await ctx.fs.writeText(target, serializeArxivDigestSchedulerJob(next), { kind: 'replaceIfVersion', version: existing.version }, signal, policy)
  return next
}

/** Acquire one lease per weekly range, atomically rejecting another live scheduler process.
 * @param ctx - Context that exposes the filesystem capability.
 * @param workspace - Workspace that owns scheduler files.
 * @param policy - Filesystem policy for the scheduler workspace.
 * @param range - Canonical completed UTC week to lock.
 * @param owner - Unique scheduler process identity written into the lease.
 * @param leaseMs - Duration of a live lease before it becomes reclaimable.
 * @param now - Current wall-clock time for the initial expiry calculation.
 * @param signal - Cancellation signal for filesystem work.
 * @returns A renewable exclusive lease, or `undefined` when a live owner exists.
 */
export async function acquireArxivDigestSchedulerLease(
  ctx: Context,
  workspace: string,
  policy: SandboxExecutionPolicy,
  range: ArxivDigestWeekRange,
  owner: string,
  leaseMs: number,
  now: Date,
  signal: AbortSignal,
): Promise<ArxivDigestSchedulerLease | undefined> {
  const target = await lockTarget(ctx, workspace, range, signal)
  const publish = async (expected: { readonly kind: 'createIfAbsent' } | { readonly kind: 'replaceIfVersion'; readonly version: FsVersion }, at: Date): Promise<ArxivDigestSchedulerLease | undefined> => {
    const document = lockDocument(owner, leaseMs, at)
    try {
      let version = (await ctx.fs.writeText(target, serializeLock(document), expected, signal, policy)).version
      let released = false
      return {
        async renew(renewedAt: Date): Promise<boolean> {
          if (released) return false
          try {
            version = (await ctx.fs.writeText(target, serializeLock(lockDocument(owner, leaseMs, renewedAt)), { kind: 'replaceIfVersion', version }, signal, policy)).version
            return true
          } catch (error) {
            if (isObservationRace(error)) return false
            throw error
          }
        },
        release(): void { released = true },
      }
    } catch (error) {
      if (!isObservationRace(error)) throw error
      return undefined
    }
  }
  const fresh = await publish({ kind: 'createIfAbsent' }, now)
  if (fresh !== undefined) return fresh
  const observed = await readLock(ctx, target, signal)
  if (observed === undefined || Date.parse(observed.document.expiresAt) > now.getTime()) return undefined
  return await publish({ kind: 'replaceIfVersion', version: observed.version }, now)
}

async function stateTarget(ctx: Context, workspace: string, range: ArxivDigestWeekRange, signal: AbortSignal): Promise<FsTarget> {
  return await ctx.fs.resolve(`${arxivDigestSchedulerWeekDirectory(range)}/scheduler-job.json`, { cwd: workspace, signal })
}
async function lockTarget(ctx: Context, workspace: string, range: ArxivDigestWeekRange, signal: AbortSignal): Promise<FsTarget> {
  return await ctx.fs.resolve(`${arxivDigestSchedulerWeekDirectory(range)}/scheduler.lock.json`, { cwd: workspace, signal })
}
async function readJob(ctx: Context, target: FsTarget, signal: AbortSignal): Promise<StoredJob | undefined> {
  const info = await ctx.fs.stat(target, signal)
  if (info === undefined) return undefined
  if (info.type !== 'file') throw new Error('arXiv digest scheduler job path is not a regular file')
  return { job: parseArxivDigestSchedulerJob(await ctx.fs.readText(target, signal)), version: info.version }
}
async function readLock(
  ctx: Context,
  target: FsTarget,
  signal: AbortSignal,
): Promise<{ readonly document: LockDocument; readonly version: FsVersion } | undefined> {
  const info = await ctx.fs.stat(target, signal)
  if (info === undefined) return undefined
  if (info.type !== 'file') throw new Error('arXiv digest scheduler lock path is not a regular file')
  return { document: parseLock(await ctx.fs.readText(target, signal)), version: info.version }
}
function lockDocument(owner: string, leaseMs: number, now: Date): LockDocument {
  return {
    version: 1,
    owner,
    expiresAt: new Date(now.getTime() + leaseMs).toISOString(),
  }
}
function serializeLock(value: LockDocument): string { return `${JSON.stringify(value)}\n` }
function parseLock(text: string): LockDocument {
  const value: unknown = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid arXiv digest scheduler lock')
  }
  const record = value as Record<string, unknown>
  if (record.version !== 1
    || typeof record.owner !== 'string'
    || record.owner.length === 0
    || typeof record.expiresAt !== 'string'
    || Number.isNaN(Date.parse(record.expiresAt))) {
    throw new Error('invalid arXiv digest scheduler lock')
  }
  return { version: 1, owner: record.owner, expiresAt: record.expiresAt }
}
function isObservationRace(error: unknown): boolean {
  return error instanceof FsError
    && (error.code === 'FS_NOT_OBSERVED' || error.code === 'FS_STALE_VERSION')
}
