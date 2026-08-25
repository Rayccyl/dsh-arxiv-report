import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import {
  acquireArxivDigestSchedulerLease,
  loadOrCreateArxivDigestSchedulerJob,
  transitionStoredArxivDigestSchedulerJob,
} from '../src/store.ts'
import {
  arxivDigestSchedulerWeekDirectory,
  createArxivDigestSchedulerJob,
  serializeArxivDigestSchedulerJob,
} from '../src/domain.ts'

const roots: string[] = []
const range = { startDate: '2026-08-10', endDate: '2026-08-16' }

async function setup(): Promise<{
  readonly root: string
  readonly first: Context
  readonly second: Context
  readonly policy: SandboxExecutionPolicy
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-scheduler-'))
  roots.push(root)
  const first = new Context()
  const second = new Context()
  await Promise.all([
    first.plugin(LocalFileSystem, { cwd: root }),
    second.plugin(LocalFileSystem, { cwd: root }),
  ])
  return { root, first, second, policy: { mode: 'workspace-write', workspaceRoot: root } }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('weekly arXiv digest scheduler persistence', () => {
  it('creates one pending state document across concurrent scheduler instances', async () => {
    const { root, first, second, policy } = await setup()
    const [left, right] = await Promise.all([
      loadOrCreateArxivDigestSchedulerJob(first, root, policy, range, '2026-08-17T00:00:00.000Z', new AbortController().signal),
      loadOrCreateArxivDigestSchedulerJob(second, root, policy, range, '2026-08-17T00:00:01.000Z', new AbortController().signal),
    ])

    expect(left.status).toBe('pending')
    expect(right.status).toBe('pending')
    expect(left.createdAt).toBe(right.createdAt)
  })

  it('admits exactly one active lease and safely reclaims an expired lease', async () => {
    const { root, first, second, policy } = await setup()
    const signal = new AbortController().signal
    const [left, right] = await Promise.all([
      acquireArxivDigestSchedulerLease(first, root, policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal),
      acquireArxivDigestSchedulerLease(second, root, policy, range, 'scheduler-b', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal),
    ])
    expect([left, right].filter(Boolean)).toHaveLength(1)

    const contender = left === undefined ? first : second
    const active = await acquireArxivDigestSchedulerLease(contender, root, policy, range, 'scheduler-c', 1_000, new Date('2026-08-17T00:00:00.500Z'), signal)
    expect(active).toBeUndefined()

    const reclaimed = await acquireArxivDigestSchedulerLease(contender, root, policy, range, 'scheduler-c', 1_000, new Date('2026-08-17T00:00:01.000Z'), signal)
    expect(reclaimed).toBeDefined()
    expect(await (left ?? right)!.renew(new Date('2026-08-17T00:00:01.001Z'))).toBe(false)
  })

  it('uses the observed document version as the durable transition guard', async () => {
    const { root, first, policy } = await setup()
    const signal = new AbortController().signal
    await loadOrCreateArxivDigestSchedulerJob(first, root, policy, range, '2026-08-17T00:00:00.000Z', signal)
    const target = await first.fs.resolve(`${arxivDigestSchedulerWeekDirectory(range)}/scheduler-job.json`, { cwd: root, signal })
    const observed = await first.fs.stat(target, signal)
    expect(observed?.type).toBe('file')
    if (observed?.type !== 'file') throw new Error('expected scheduler state file')

    await transitionStoredArxivDigestSchedulerJob(first, root, policy, range, 'running', '2026-08-17T00:01:00.000Z', {}, signal)
    const stale = createArxivDigestSchedulerJob(range, '2026-08-17T00:00:00.000Z')
    await expect(first.fs.writeText(
      target,
      serializeArxivDigestSchedulerJob(stale),
      { kind: 'replaceIfVersion', version: observed.version },
      signal,
      policy,
    )).rejects.toMatchObject({ code: 'FS_STALE_VERSION' } satisfies Partial<FsError>)
  })
})

describe('scheduler persistence failure paths', () => {
  it('reads existing state and requires state before a transition', async () => {
    const { root, first, policy } = await setup()
    const signal = new AbortController().signal
    const created = await loadOrCreateArxivDigestSchedulerJob(first, root, policy, range, '2026-08-17T00:00:00.000Z', signal)
    expect(await loadOrCreateArxivDigestSchedulerJob(first, root, policy, range, '2026-08-17T00:01:00.000Z', signal)).toEqual(created)
    await expect(transitionStoredArxivDigestSchedulerJob(first, root, policy, { startDate: '2026-08-17', endDate: '2026-08-23' }, 'running', '2026-08-17T00:01:00.000Z', {}, signal))
      .rejects.toThrow('state is absent')
  })

  it('rejects a state or lock directory in place of the scheduler documents', async () => {
    const { root, first, policy } = await setup()
    const signal = new AbortController().signal
    const directory = join(root, arxivDigestSchedulerWeekDirectory(range))
    await mkdir(join(directory, 'scheduler-job.json'), { recursive: true })
    await expect(loadOrCreateArxivDigestSchedulerJob(first, root, policy, range, '2026-08-17T00:00:00.000Z', signal))
      .rejects.toThrow('job path is not a regular file')
    await rm(join(directory, 'scheduler-job.json'), { recursive: true })
    await mkdir(join(directory, 'scheduler.lock.json'), { recursive: true })
    await expect(acquireArxivDigestSchedulerLease(first, root, policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal))
      .rejects.toThrow('not a regular file')
  })

  it('renews a held lease, stops renewing when released, and rejects corrupt locks', async () => {
    const { root, first, policy } = await setup()
    const signal = new AbortController().signal
    const lease = await acquireArxivDigestSchedulerLease(first, root, policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal)
    if (lease === undefined) throw new Error('expected initial lease')
    expect(await lease.renew(new Date('2026-08-17T00:00:00.500Z'))).toBe(true)
    lease.release()
    expect(await lease.renew(new Date('2026-08-17T00:00:00.750Z'))).toBe(false)

    await writeFile(join(root, arxivDigestSchedulerWeekDirectory(range), 'scheduler.lock.json'), '{"version":1,"owner":"","expiresAt":"not-a-time"}\n', 'utf8')
    await expect(acquireArxivDigestSchedulerLease(first, root, policy, range, 'scheduler-b', 1_000, new Date('2026-08-17T00:00:02.000Z'), signal))
      .rejects.toThrow('invalid arXiv digest scheduler lock')
  })
})

describe('scheduler persistence guarded-write races', () => {
  const signal = new AbortController().signal
  const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/workspace' }
  const target = {} as never

  function fakeContext(options: {
    readonly stat: () => Promise<unknown>
    readonly readText?: () => Promise<string>
    readonly writeText: () => Promise<{ readonly version: unknown }>
  }): Context {
    return {
      fs: {
        resolve: async () => target,
        stat: options.stat,
        readText: options.readText ?? (async () => ''),
        writeText: options.writeText,
      },
    } as unknown as Context
  }

  it('propagates a non-race state-creation error and reports a vanished creation race', async () => {
    const unavailable = fakeContext({
      stat: async () => undefined,
      writeText: async () => { throw new Error('storage unavailable') },
    })
    await expect(loadOrCreateArxivDigestSchedulerJob(unavailable, '/workspace', policy, range, '2026-08-17T00:00:00.000Z', signal))
      .rejects.toThrow('storage unavailable')

    const disappeared = fakeContext({
      stat: async () => undefined,
      writeText: async () => { throw new FsError('lost creation race', 'FS_NOT_OBSERVED') },
    })
    await expect(loadOrCreateArxivDigestSchedulerJob(disappeared, '/workspace', policy, range, '2026-08-17T00:00:00.000Z', signal))
      .rejects.toThrow('disappeared during creation race')
  })

  it('surfaces malformed observed locks and rejects a non-file observed lock', async () => {
    const nonFile = fakeContext({
      stat: async () => ({ type: 'directory' }),
      writeText: async () => { throw new FsError('lock exists', 'FS_NOT_OBSERVED') },
    })
    await expect(acquireArxivDigestSchedulerLease(nonFile, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal))
      .rejects.toThrow('lock path is not a regular file')

    const malformed = fakeContext({
      stat: async () => ({ type: 'file', version: 'version' }),
      readText: async () => '{"version":1,"owner":1,"expiresAt":"2026-08-17T00:00:00.000Z"}',
      writeText: async () => { throw new FsError('lock exists', 'FS_NOT_OBSERVED') },
    })
    await expect(acquireArxivDigestSchedulerLease(malformed, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:01.000Z'), signal))
      .rejects.toThrow('invalid arXiv digest scheduler lock')
  })

  it('treats a lock that disappears after a creation race as unavailable and validates its version', async () => {
    const disappeared = fakeContext({
      stat: async () => undefined,
      writeText: async () => { throw new FsError('lock exists', 'FS_NOT_OBSERVED') },
    })
    expect(await acquireArxivDigestSchedulerLease(disappeared, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal)).toBeUndefined()

    const nonObject = fakeContext({
      stat: async () => ({ type: 'file', version: 'version' }),
      readText: async () => 'null',
      writeText: async () => { throw new FsError('lock exists', 'FS_NOT_OBSERVED') },
    })
    await expect(acquireArxivDigestSchedulerLease(nonObject, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:01.000Z'), signal))
      .rejects.toThrow('invalid arXiv digest scheduler lock')

    const wrongVersion = fakeContext({
      stat: async () => ({ type: 'file', version: 'version' }),
      readText: async () => '{"version":2,"owner":"scheduler","expiresAt":"2026-08-17T00:00:00.000Z"}',
      writeText: async () => { throw new FsError('lock exists', 'FS_NOT_OBSERVED') },
    })
    await expect(acquireArxivDigestSchedulerLease(wrongVersion, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:01.000Z'), signal))
      .rejects.toThrow('invalid arXiv digest scheduler lock')
  })

  it('propagates non-race lease renewal failures', async () => {
    let writes = 0
    const ctx = fakeContext({
      stat: async () => undefined,
      writeText: async () => {
        writes += 1
        if (writes === 1) return { version: 'first' }
        throw new Error('lock storage unavailable')
      },
    })
    const lease = await acquireArxivDigestSchedulerLease(ctx, '/workspace', policy, range, 'scheduler-a', 1_000, new Date('2026-08-17T00:00:00.000Z'), signal)
    if (lease === undefined) throw new Error('expected lease')
    await expect(lease.renew(new Date('2026-08-17T00:00:00.500Z'))).rejects.toThrow('lock storage unavailable')
  })
})
