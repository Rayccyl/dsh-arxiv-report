/** Deterministic figure-asset inventory for one arXiv digest run. @module @deepseek-ai/dsh-tool-arxiv-digest-review/asset-index */

import { createHash } from 'node:crypto'
import { validateArxivDigestRunId, type ArxivDigestRunId } from './run.ts'

/** Stable asset-index schema identifier. */
export const ARXIV_DIGEST_ASSET_INDEX_SCHEMA = 'dsh.arxiv-digest.asset-index'
/** Current asset-index schema version. */
export const ARXIV_DIGEST_ASSET_INDEX_VERSION = 1

/** One stored or unavailable visual source referenced by TeX. */
export interface ArxivDigestFigureAsset {
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Stable per-paper figure identifier. */
  readonly figureId: string
  /** Whether the record is an original paper figure or an explicitly labeled fallback panel. */
  readonly kind: 'paper-figure' | 'evidence-panel'
  /** Whether the figure was archived, unavailable from retained source, or failed validation. */
  readonly status: 'archived' | 'not-available' | 'failed'
  /** TeX file and line that referenced the figure, or the source-analysis locator for a panel. */
  readonly locator: string
  /** Archive-relative source path when the TeX reference resolved to a retained source file. */
  readonly sourcePath?: string
  /** Run-relative archive path when this asset was written. */
  readonly archivePath?: string
  /** SHA-256 of the exact archived bytes when the asset was written. */
  readonly sha256?: string
  /** Registered media type. */
  readonly mediaType: 'image/svg+xml' | 'application/pdf' | 'image/png' | 'image/jpeg' | 'application/postscript'
  /** Bounded explanation when no archive file exists. */
  readonly diagnostic?: string
}

/** Machine-readable inventory of visual assets associated with one digest run. */
export interface ArxivDigestAssetIndexV1 {
  /** Stable asset-index schema identifier. */
  readonly schema: typeof ARXIV_DIGEST_ASSET_INDEX_SCHEMA
  /** Exact asset-index schema version. */
  readonly version: typeof ARXIV_DIGEST_ASSET_INDEX_VERSION
  /** UTC time shared by the digest run. */
  readonly generatedAt: string
  /** Digest execution that owns the listed assets. */
  readonly runId: ArxivDigestRunId
  /** Assets in review-paper and source-order sequence. */
  readonly assets: readonly ArxivDigestFigureAsset[]
}

/** Bytes for one archived visual asset. The durable index stores only its hash and path. */
export interface ArxivDigestAssetPayload {
  /** Run-relative destination path. */
  readonly archivePath: string
  /** Exact bytes to write. */
  readonly bytes: Uint8Array
}

const SHA256 = /^[0-9a-f]{64}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const MEDIA_TYPES = ['image/svg+xml', 'application/pdf', 'image/png', 'image/jpeg', 'application/postscript'] as const

function invalid(path: string, message: string): never {
  throw new Error(`invalid arXiv digest asset index at ${path}: ${message}`)
}

function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'must be an object')
  const result = value as Record<string, unknown>
  const allowed = new Set([...required, ...optional])
  for (const key of required) if (!(key in result)) invalid(`${path}.${key}`, 'is required')
  for (const key of Object.keys(result)) if (!allowed.has(key)) invalid(`${path}.${key}`, 'is not allowed')
  return result
}

function nonEmpty(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(path, 'must be a non-empty string')
  return value
}

function relativePath(value: unknown, path: string): string {
  const result = nonEmpty(value, path)
  if (result.startsWith('/') || result.includes('\\') || result.split('/').some(part => part === '' || part === '.' || part === '..')) {
    invalid(path, 'must be a non-absolute normalized POSIX path')
  }
  return result
}

function literal<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(path, `must equal one of ${allowed.join(', ')}`)
  return value as T
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : nonEmpty(value, path)
}

function asset(value: unknown, path: string): ArxivDigestFigureAsset {
  const item = record(value, path, ['paperId', 'figureId', 'kind', 'status', 'locator', 'mediaType'], ['sourcePath', 'archivePath', 'sha256', 'diagnostic'])
  const status = literal(item['status'], `${path}.status`, ['archived', 'not-available', 'failed'] as const)
  const archivePath = item['archivePath'] === undefined ? undefined : relativePath(item['archivePath'], `${path}.archivePath`)
  const sha256 = item['sha256'] === undefined ? undefined : nonEmpty(item['sha256'], `${path}.sha256`)
  if (sha256 !== undefined && !SHA256.test(sha256)) invalid(`${path}.sha256`, 'must be a lowercase SHA-256 hex digest')
  if (status === 'archived' && (archivePath === undefined || sha256 === undefined)) invalid(path, 'archived assets require archivePath and sha256')
  if (status !== 'archived' && (archivePath !== undefined || sha256 !== undefined)) invalid(path, 'unarchived assets must not contain archivePath or sha256')
  const sourcePath = item['sourcePath'] === undefined ? undefined : relativePath(item['sourcePath'], `${path}.sourcePath`)
  const diagnostic = optionalString(item['diagnostic'], `${path}.diagnostic`)
  return {
    paperId: nonEmpty(item['paperId'], `${path}.paperId`),
    figureId: nonEmpty(item['figureId'], `${path}.figureId`),
    kind: literal(item['kind'], `${path}.kind`, ['paper-figure', 'evidence-panel'] as const),
    status,
    locator: nonEmpty(item['locator'], `${path}.locator`),
    ...(sourcePath === undefined ? {} : { sourcePath }),
    ...(archivePath === undefined ? {} : { archivePath }),
    ...(sha256 === undefined ? {} : { sha256 }),
    mediaType: literal(item['mediaType'], `${path}.mediaType`, MEDIA_TYPES),
    ...(diagnostic === undefined ? {} : { diagnostic }),
  }
}

/** Build a stable run-relative figure directory name from a version-qualified paper id.
 * @param paperId - Version-qualified arXiv paper identifier.
 * @returns Run-relative directory for the paper's visual assets.
 */
export function arxivDigestFigureDirectory(paperId: string): string {
  const normalized = paperId.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '')
  if (normalized.length === 0) throw new Error('arXiv digest figure directory requires a non-empty paper id')
  return `figures/${normalized}`
}

/** Compute the SHA-256 of exact asset bytes.
 * @param bytes - Exact retained or archived asset bytes.
 * @returns Lowercase SHA-256 hexadecimal digest.
 */
export function sha256AssetBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Construct deterministic SVG fallback content for a paper with no TeX figure reference.
 * @param paperId - Version-qualified arXiv paper identifier shown in the panel.
 * @returns UTF-8 SVG text explicitly labeled as an evidence panel.
 */
export function renderArxivDigestEvidencePanel(paperId: string): string {
  const label = escapeXml(`No paper figure was referenced in retained TeX for ${paperId}.`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="960" height="180" viewBox="0 0 960 180" role="img" aria-label="${label}">\n  <rect width="960" height="180" fill="#f6f8fa"/>\n  <rect x="1" y="1" width="958" height="178" fill="none" stroke="#d0d7de"/>\n  <text x="48" y="82" fill="#24292f" font-family="Arial, sans-serif" font-size="22">Evidence panel</text>\n  <text x="48" y="122" fill="#57606a" font-family="Arial, sans-serif" font-size="16">${label}</text>\n</svg>\n`
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ?? character)
}

/** Parse and validate one persisted asset-index JSON document.
 * @param text - UTF-8 JSON text from asset-index.json.
 * @returns Strictly validated asset-index document.
 */
export function parseArxivDigestAssetIndex(text: string): ArxivDigestAssetIndexV1 {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error('invalid arXiv digest asset index: document is not valid JSON', { cause: error })
  }
  const root = record(value, '$', ['schema', 'version', 'generatedAt', 'runId', 'assets'])
  if (root['schema'] !== ARXIV_DIGEST_ASSET_INDEX_SCHEMA) invalid('$.schema', `must equal ${ARXIV_DIGEST_ASSET_INDEX_SCHEMA}`)
  if (root['version'] !== ARXIV_DIGEST_ASSET_INDEX_VERSION) invalid('$.version', `unsupported version ${String(root['version'])}`)
  const generatedAt = nonEmpty(root['generatedAt'], '$.generatedAt')
  if (!TIMESTAMP.test(generatedAt) || Number.isNaN(Date.parse(generatedAt))) invalid('$.generatedAt', 'must be a UTC ISO-8601 millisecond timestamp')
  const runId = validateArxivDigestRunId(nonEmpty(root['runId'], '$.runId'))
  if (!Array.isArray(root['assets'])) invalid('$.assets', 'must be an array')
  const assets = root['assets'].map((item, index) => asset(item, `$.assets[${index}]`))
  const keys = new Set<string>()
  for (const [index, item] of assets.entries()) {
    const key = `${item.paperId}:${item.figureId}`
    if (keys.has(key)) invalid(`$.assets[${index}]`, 'must not duplicate a paper figure id')
    keys.add(key)
  }
  return { schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA, version: ARXIV_DIGEST_ASSET_INDEX_VERSION, generatedAt, runId, assets }
}

/** Validate and serialize an asset index with fixed field order and a trailing newline.
 * @param index - Asset-index document to validate and serialize.
 * @returns Canonical JSON text with exactly one trailing newline.
 */
export function serializeArxivDigestAssetIndex(index: ArxivDigestAssetIndexV1): string {
  return `${JSON.stringify(parseArxivDigestAssetIndex(JSON.stringify(index)), null, 2)}\n`
}
