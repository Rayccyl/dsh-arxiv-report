/** Bounded in-memory parsing for official arXiv e-print responses. @module @deepseek-ai/dsh-arxiv-digest-local/source */

import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'
import { ArxivDigestError } from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivSourceAsset, ArxivSourceFile, ArxivSourceRequest, ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivDigestLocalLimits } from './provider.ts'

/** Fixed official origin for e-print/source retrieval. */
export const ARXIV_EPRINT_URL = 'https://export.arxiv.org/e-print/'

/**
 * Validate one arXiv id and optional version before it becomes part of an official URL path.
 * @param request - candidate id and version.
 * @returns normalized accepted request.
 */
export function normalizeSourceRequest(request: ArxivSourceRequest): ArxivSourceRequest {
  const arxivId = request.arxivId.trim()
  if (!/^(?:\d{4}\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{7})$/i.test(arxivId)) {
    throw new ArxivDigestError('arxivId must be a bare modern or legacy arXiv identifier', 'ARXIV_INVALID_SOURCE_ID')
  }
  if (request.version !== undefined && (!Number.isInteger(request.version) || request.version < 1)) {
    throw new ArxivDigestError('version must be a positive integer', 'ARXIV_INVALID_SOURCE_VERSION')
  }
  return { arxivId, ...(request.version === undefined ? {} : { version: request.version }) }
}

/**
 * Construct the fixed official source URL for a validated arXiv request.
 * @param request - accepted source request.
 * @returns official e-print URL.
 */
export function toEprintUrl(request: ArxivSourceRequest): URL {
  const normalized = normalizeSourceRequest(request)
  return new URL(`${ARXIV_EPRINT_URL}${normalized.arxivId}${normalized.version === undefined ? '' : `v${normalized.version}`}`)
}

/**
 * Decode one bounded official e-print response without materializing files on disk.
 * @param request - accepted source request.
 * @param sourceUrl - exact fixed-origin URL used for retrieval.
 * @param requestedAt - UTC request timestamp.
 * @param compressed - bytes received from the response stream.
 * @param limits - archive retention and expansion limits.
 * @returns retained allowlisted source text and visual assets plus archive provenance.
 */
export async function parseSourceResponse(
  request: ArxivSourceRequest,
  sourceUrl: string,
  requestedAt: string,
  compressed: Uint8Array,
  limits: ArxivDigestLocalLimits,
): Promise<ArxivSourceResult> {
  const gzip = compressed[0] === 0x1f && compressed[1] === 0x8b
  const decompressed = gzip ? decompress(compressed, limits.maxSourceDecompressedBytes) : compressed
  if (!gzip && decompressed.byteLength > limits.maxSourceDecompressedBytes) {
    throw new ArxivDigestError(`arXiv source exceeded ${limits.maxSourceDecompressedBytes} decompressed bytes`, 'ARXIV_SOURCE_DECOMPRESSED_TOO_LARGE')
  }
  if (isTar(decompressed)) {
    const archive = await readTar(decompressed, limits)
    return {
      request,
      sourceUrl,
      requestedAt,
      format: gzip ? 'gzip-tar' : 'tar',
      compressedBytes: compressed.byteLength,
      decompressedBytes: decompressed.byteLength,
      ...archive,
    }
  }
  const source = retainTextFile(plainTextPath(request.arxivId), decompressed, limits)
  return {
    request,
    sourceUrl,
    requestedAt,
    format: gzip ? 'gzip-text' : 'plain-text',
    compressedBytes: compressed.byteLength,
    decompressedBytes: decompressed.byteLength,
    entriesSeen: 0,
    retainedTextBytes: source.byteLength,
    retainedAssetBytes: 0,
    files: [source],
    assets: [],
  }
}

function decompress(payload: Uint8Array, maxBytes: number): Uint8Array {
  try {
    const result = gunzipSync(payload, { maxOutputLength: maxBytes + 1 })
    if (result.byteLength > maxBytes) {
      throw new ArxivDigestError(`arXiv source exceeded ${maxBytes} decompressed bytes`, 'ARXIV_SOURCE_DECOMPRESSED_TOO_LARGE')
    }
    return result
  } catch (error) {
    if (error instanceof ArxivDigestError) throw error
    if (isOutputLimitError(error)) throw new ArxivDigestError(`arXiv source exceeded ${maxBytes} decompressed bytes`, 'ARXIV_SOURCE_DECOMPRESSED_TOO_LARGE', { cause: error })
    throw new ArxivDigestError('arXiv source is not valid gzip data', 'ARXIV_SOURCE_MALFORMED_GZIP', { cause: error })
  }
}

function isOutputLimitError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE'
}

function isTar(payload: Uint8Array): boolean {
  return payload.byteLength >= 512 && new TextDecoder().decode(payload.subarray(257, 262)) === 'ustar'
}

async function readTar(payload: Uint8Array, limits: ArxivDigestLocalLimits): Promise<Pick<ArxivSourceResult, 'entriesSeen' | 'retainedTextBytes' | 'retainedAssetBytes' | 'files' | 'assets'>> {
  const reader = extract()
  reader.end(payload)
  const files: ArxivSourceFile[] = []
  const assets: ArxivSourceAsset[] = []
  let entriesSeen = 0
  let retainedTextBytes = 0
  let retainedAssetBytes = 0
  try {
    for await (const entry of reader) {
      entriesSeen += 1
      if (entriesSeen > limits.maxSourceEntries) {
        throw new ArxivDigestError(`arXiv source exceeded ${limits.maxSourceEntries} archive entries`, 'ARXIV_SOURCE_TOO_MANY_ENTRIES')
      }
      const { name, size = 0, type } = entry.header
      assertSafePath(name)
      if (type === 'directory') continue
      if (type !== undefined && type !== 'file' && type !== 'contiguous-file') {
        throw new ArxivDigestError(`arXiv source entry "${name}" has unsafe type ${type}`, 'ARXIV_SOURCE_UNSAFE_ENTRY')
      }
      if (!Number.isSafeInteger(size) || size < 0 || size > limits.maxSourceEntryBytes) {
        throw new ArxivDigestError(`arXiv source entry "${name}" exceeds ${limits.maxSourceEntryBytes} bytes`, 'ARXIV_SOURCE_ENTRY_TOO_LARGE')
      }
      const retained = isRetainedSourcePath(name)
      const retainedAsset = isRetainedAssetPath(name)
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of entry) {
        bytes += chunk.byteLength
        if (bytes > limits.maxSourceEntryBytes) {
          throw new ArxivDigestError(`arXiv source entry "${name}" exceeds ${limits.maxSourceEntryBytes} bytes`, 'ARXIV_SOURCE_ENTRY_TOO_LARGE')
        }
        if (retained || retainedAsset) chunks.push(chunk)
      }
      if (retained || retainedAsset) {
        const entryPayload = Buffer.concat(chunks, bytes)
        if (retained) {
          if (retainedTextBytes + bytes > limits.maxSourceRetainedTextBytes) {
            throw new ArxivDigestError(`arXiv source retained text exceeded ${limits.maxSourceRetainedTextBytes} bytes`, 'ARXIV_SOURCE_RETAINED_TEXT_TOO_LARGE')
          }
          files.push({ path: name, text: new TextDecoder().decode(entryPayload), byteLength: bytes })
          retainedTextBytes += bytes
        } else {
          if (retainedAssetBytes + bytes > limits.maxSourceRetainedAssetBytes) {
            throw new ArxivDigestError(`arXiv source retained assets exceeded ${limits.maxSourceRetainedAssetBytes} bytes`, 'ARXIV_SOURCE_RETAINED_ASSETS_TOO_LARGE')
          }
          assets.push({ path: name, bytes: Uint8Array.from(entryPayload), byteLength: bytes, mediaType: mediaTypeFor(name) })
          retainedAssetBytes += bytes
        }
      }
    }
  } catch (error) {
    if (error instanceof ArxivDigestError) throw error
    throw new ArxivDigestError('arXiv source is not a valid tar archive', 'ARXIV_SOURCE_MALFORMED_TAR', { cause: error })
  }
  return { entriesSeen, retainedTextBytes, retainedAssetBytes, files, assets }
}

function assertSafePath(path: string): void {
  if (path.length === 0 || path.includes('\0') || path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').includes('..')) {
    throw new ArxivDigestError(`arXiv source entry has unsafe path "${path}"`, 'ARXIV_SOURCE_UNSAFE_PATH')
  }
}

function isRetainedSourcePath(path: string): boolean {
  return /\.(?:tex|ltx|sty|cls|bib|bbl|txt|md)$/i.test(path)
}

function isRetainedAssetPath(path: string): boolean {
  return /\.(?:pdf|png|jpe?g|eps|svg)$/i.test(path)
}

function mediaTypeFor(path: string): ArxivSourceAsset['mediaType'] {
  switch (path.slice(path.lastIndexOf('.')).toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.eps': return 'application/postscript'
    case '.svg': return 'image/svg+xml'
    default: return 'application/pdf'
  }
}

function plainTextPath(arxivId: string): string {
  return `${arxivId.replace('/', '-')}.tex`
}

function retainTextFile(path: string, payload: Uint8Array, limits: ArxivDigestLocalLimits): ArxivSourceFile {
  if (payload.byteLength > limits.maxSourceEntryBytes) {
    throw new ArxivDigestError(`arXiv source entry "${path}" exceeds ${limits.maxSourceEntryBytes} bytes`, 'ARXIV_SOURCE_ENTRY_TOO_LARGE')
  }
  if (payload.byteLength > limits.maxSourceRetainedTextBytes) {
    throw new ArxivDigestError(`arXiv source retained text exceeded ${limits.maxSourceRetainedTextBytes} bytes`, 'ARXIV_SOURCE_RETAINED_TEXT_TOO_LARGE')
  }
  return { path, text: new TextDecoder().decode(payload), byteLength: payload.byteLength }
}
