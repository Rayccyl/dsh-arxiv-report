/** Versioned evidence for one standalone external-link verification call. */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type { ArxivSourceRequest, ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { ExternalEvidenceVerification } from './evidence.ts'

/** Stable schema identifier for standalone verification artifacts. */
export const ARXIV_DIGEST_VERIFICATION_EVIDENCE_SCHEMA = 'dsh.arxiv-digest.verification-evidence' as const
/** Current standalone verification artifact version. */
export const ARXIV_DIGEST_VERIFICATION_EVIDENCE_VERSION = 1 as const

/** Persisted source metrics needed to interpret one verification result. */
export interface ArxivDigestVerificationSource {
  readonly sourceUrl: string
  readonly requestedAt: string
  readonly format: ArxivSourceResult['format']
  readonly compressedBytes: number
  readonly decompressedBytes: number
  readonly entriesSeen: number
  readonly retainedTextBytes: number
  readonly files: readonly { readonly path: string; readonly byteLength: number }[]
}

/** Complete versioned evidence produced by `arxiv_digest_verify_evidence`. */
export interface ArxivDigestVerificationEvidenceV1 {
  readonly schema: typeof ARXIV_DIGEST_VERIFICATION_EVIDENCE_SCHEMA
  readonly version: typeof ARXIV_DIGEST_VERIFICATION_EVIDENCE_VERSION
  readonly verificationId: string
  readonly generatedAt: string
  readonly request: ArxivSourceRequest
  readonly source: ArxivDigestVerificationSource
  readonly evidence: readonly ExternalEvidenceVerification[]
  readonly truncated: boolean
}

/** Persisted path and integrity metadata for one standalone verification artifact. */
export interface PersistedArxivDigestVerificationEvidence {
  readonly evidencePath: string
  readonly evidenceSha256: string
}

/** Serialize standalone verification evidence with stable formatting.
 *
 * @param value - Complete versioned verification evidence to serialize.
 * @returns Pretty-printed JSON text with one trailing newline.
 */
export function serializeArxivDigestVerificationEvidence(value: ArxivDigestVerificationEvidenceV1): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Parse a standalone verification artifact and reject unsupported or malformed data.
 *
 * @param text - Complete JSON document text.
 * @returns The validated version-one verification evidence.
 */
export function parseArxivDigestVerificationEvidence(text: string): ArxivDigestVerificationEvidenceV1 {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('invalid arXiv digest verification evidence JSON')
  }
  if (!isRecord(value)
    || value.schema !== ARXIV_DIGEST_VERIFICATION_EVIDENCE_SCHEMA
    || value.version !== ARXIV_DIGEST_VERIFICATION_EVIDENCE_VERSION) {
    throw new Error('unsupported arXiv digest verification evidence schema or version')
  }
  const request = value.request
  if (!isRecord(request) || typeof request.arxivId !== 'string' || request.arxivId.length === 0 || (request.version !== undefined && !isPositiveInteger(request.version))) {
    throw new Error('invalid arXiv digest verification request')
  }
  if (typeof value.verificationId !== 'string' || value.verificationId.length === 0 || typeof value.generatedAt !== 'string') throw new Error('invalid arXiv digest verification identity')
  if (!isRecord(value.source) || typeof value.source.sourceUrl !== 'string' || typeof value.source.requestedAt !== 'string' || !Array.isArray(value.source.files)) throw new Error('invalid arXiv digest verification source')
  if (!value.source.files.every(file => isRecord(file) && typeof file.path === 'string' && isNonNegativeInteger(file.byteLength))) throw new Error('invalid arXiv digest verification source files')
  if (!Array.isArray(value.evidence) || typeof value.truncated !== 'boolean') throw new Error('invalid arXiv digest verification result')
  return value as unknown as ArxivDigestVerificationEvidenceV1
}

/** Return the workspace-relative directory for one standalone verification call.
 *
 * @param arxivId - arXiv identifier used in the paper partition name.
 * @param version - Optional positive arXiv version.
 * @param verificationId - Unique identifier for the verification call.
 * @returns Workspace-relative directory for the standalone artifact.
 */
export function arxivDigestVerificationDirectory(arxivId: string, version: number | undefined, verificationId: string): string {
  const paperKey = `${arxivId}${version === undefined ? '' : `v${version}`}`.replaceAll('/', '_')
  return `arxiv-digest-verifications/${paperKey}/${verificationId}`
}

/** Serialize and persist one standalone verification artifact without a report or manifest.
 *
 * @param ctx - Context providing filesystem and sandbox-policy services.
 * @param session - Calling session whose immutable cwd owns the artifact.
 * @param evidence - Complete verification evidence to serialize.
 * @param signal - Optional cancellation signal for path resolution and writes.
 * @returns Written evidence path and exact UTF-8 SHA-256.
 */
export async function persistArxivDigestVerificationEvidence(
  ctx: Context,
  session: Session,
  evidence: ArxivDigestVerificationEvidenceV1,
  signal?: AbortSignal,
): Promise<PersistedArxivDigestVerificationEvidence> {
  const cwd = session.header.cwd
  if (cwd === undefined) throw new Error('arXiv digest verification evidence persistence requires a session cwd')
  const directory = arxivDigestVerificationDirectory(evidence.request.arxivId, evidence.request.version, evidence.verificationId)
  const evidenceText = serializeArxivDigestVerificationEvidence(evidence)
  const target = await ctx.fs.resolve(`${directory}/evidence.json`, { cwd, ...(signal === undefined ? {} : { signal }) })
  const policy = ctx.sandboxPolicy.resolve({ session })
  await ctx.fs.writeText(target, evidenceText, undefined, signal, policy)
  return { evidencePath: target.displayPath, evidenceSha256: sha256Text(evidenceText) }
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
