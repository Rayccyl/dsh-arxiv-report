/** Guarded `clarification.json` persistence derived solely from persisted quality input. */

import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsTarget, FsVersion } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { parseArxivDigestQualityInput } from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import {
  appendMissingClarificationCases,
  createClarificationCaseIdentity,
  createClarificationFile,
  parseClarificationFile,
  serializeClarificationFile,
  type ClarificationCaseIdentity,
  type ClarificationFile,
} from './domain.ts'

/** Filename written once per digest run by the clarification store. */
export const CLARIFICATION_FILE_NAME = 'clarification.json'
/** Filename produced by the existing review artifact writer and consumed here. */
export const QUALITY_INPUT_FILE_NAME = 'quality-input.json'

/**
 * Return the run-relative durable clarification filename.
 * @param runDirectory - Existing run directory containing evidence artifacts.
 * @returns Path to the clarification document.
 */
export function clarificationFilePath(runDirectory: string): string {
  const directory = runDirectory.trim()
  if (directory.length === 0) throw new Error('arXiv clarification run directory is required')
  return `${directory}/${CLARIFICATION_FILE_NAME}`
}

interface StoredClarificationFile {
  readonly file: ClarificationFile
  readonly version: FsVersion
}

/**
 * Apply one pure successor function to an existing clarification document with a version guard.
 * @param ctx - Context exposing the filesystem capability.
 * @param runDirectory - Existing digest run directory containing `clarification.json`.
 * @param policy - Filesystem policy that owns the run directory.
 * @param signal - Cancellation signal for filesystem reads and guarded writes.
 * @param update - Pure function producing the next parser-valid durable document.
 * @returns The durable document after the guarded update, retrying only filesystem observation races.
 */
export async function updateClarificationFile(
  ctx: Context,
  runDirectory: string,
  policy: SandboxExecutionPolicy,
  signal: AbortSignal,
  update: (file: ClarificationFile) => ClarificationFile,
): Promise<ClarificationFile> {
  const directory = runDirectory.trim()
  if (directory.length === 0) throw new Error('arXiv clarification run directory is required')
  const target = await ctx.fs.resolve(clarificationFilePath(directory), { signal })
  for (;;) {
    const stored = await readClarificationFile(ctx, target, signal)
    if (stored === undefined) throw new Error('arXiv clarification document is unavailable after synchronization')
    const next = update(stored.file)
    if (next === stored.file) return stored.file
    try {
      await ctx.fs.writeText(target, serializeClarificationFile(next), { kind: 'replaceIfVersion', version: stored.version }, signal, policy)
      return next
    } catch (error) {
      if (isObservationRace(error)) continue
      throw error
    }
  }
}

/**
 * Read persisted `quality-input.json`, then atomically create or extend the run-local clarification document.
 * @param ctx - Context exposing the filesystem capability.
 * @param runDirectory - Existing digest run directory containing immutable quality input.
 * @param policy - Filesystem policy that owns the run directory.
 * @param createdAt - UTC timestamp assigned to newly appended queued cases.
 * @param signal - Cancellation signal for filesystem reads and guarded writes.
 * @param createIdentity - Random identity source, injectable only for deterministic tests.
 * @returns Durable clarification state after every missing candidate has one queued case.
 */
export async function synchronizeClarificationCasesFromQualityInput(
  ctx: Context,
  runDirectory: string,
  policy: SandboxExecutionPolicy,
  createdAt: string,
  signal: AbortSignal,
  createIdentity: () => ClarificationCaseIdentity = createClarificationCaseIdentity,
): Promise<ClarificationFile> {
  const directory = runDirectory.trim()
  if (directory.length === 0) throw new Error('arXiv clarification run directory is required')
  const qualityInput = await readQualityInput(ctx, directory, signal)
  const target = await ctx.fs.resolve(clarificationFilePath(directory), { signal })
  for (;;) {
    const stored = await readClarificationFile(ctx, target, signal)
    if (stored === undefined) {
      const initial = appendMissingClarificationCases(
        createClarificationFile(qualityInput.runId),
        qualityInput.clarificationCandidates,
        createdAt,
        createIdentity,
      ).file
      try {
        await ctx.fs.writeText(target, serializeClarificationFile(initial), { kind: 'createIfAbsent' }, signal, policy)
        return initial
      } catch (error) {
        if (isObservationRace(error)) continue
        throw error
      }
    }
    if (stored.file.runId !== qualityInput.runId) throw new Error(`arXiv clarification run id does not match quality input: ${stored.file.runId} !== ${qualityInput.runId}`)
    const next = appendMissingClarificationCases(stored.file, qualityInput.clarificationCandidates, createdAt, createIdentity).file
    if (next === stored.file) return stored.file
    try {
      await ctx.fs.writeText(target, serializeClarificationFile(next), { kind: 'replaceIfVersion', version: stored.version }, signal, policy)
      return next
    } catch (error) {
      if (isObservationRace(error)) continue
      throw error
    }
  }
}

async function readQualityInput(ctx: Context, runDirectory: string, signal: AbortSignal) {
  const target = await ctx.fs.resolve(`${runDirectory}/${QUALITY_INPUT_FILE_NAME}`, { signal })
  const info = await ctx.fs.stat(target, signal)
  if (info === undefined) throw new Error(`arXiv clarification quality input is unavailable: ${QUALITY_INPUT_FILE_NAME}`)
  if (info.type !== 'file') throw new Error('arXiv clarification quality input path is not a regular file')
  return parseArxivDigestQualityInput(await ctx.fs.readText(target, signal))
}

async function readClarificationFile(ctx: Context, target: FsTarget, signal: AbortSignal): Promise<StoredClarificationFile | undefined> {
  const info = await ctx.fs.stat(target, signal)
  if (info === undefined) return undefined
  if (info.type !== 'file') throw new Error('arXiv clarification path is not a regular file')
  return { file: parseClarificationFile(await ctx.fs.readText(target, signal)), version: info.version }
}

function isObservationRace(error: unknown): boolean {
  return error instanceof FsError && (error.code === 'FS_NOT_OBSERVED' || error.code === 'FS_STALE_VERSION')
}
