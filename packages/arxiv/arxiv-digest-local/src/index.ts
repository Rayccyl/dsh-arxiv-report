/** Register the fixed-origin official arXiv discovery provider. @module @deepseek-ai/dsh-arxiv-digest-local */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-arxiv-digest'
import { ArxivDigestLocalProvider } from './provider.ts'
import type { ArxivDigestLocalLimits } from './provider.ts'

export { ARXIV_API_URL, ArxivDigestLocalProvider, LOCAL_ARXIV_DIGEST_PROVIDER_ID, normalizeDateRange, toSearchQuery, toSubmittedDateClause } from './provider.ts'
export { ARXIV_EPRINT_URL, normalizeSourceRequest, toEprintUrl } from './source.ts'
export type { ArxivDigestLocalLimits } from './provider.ts'
/** Cordis plugin name. */ export const name = 'arxiv-digest-local'
/** Required capability seam. */ export const inject = ['arxivDigest']
/** Default identity sent to arXiv. */ export const DEFAULT_USER_AGENT = 'deepseek-harness/0.1 arxiv-digest'
/** Provider transport limits. */
export interface Config {
  /** Maximum duration of one official API request in milliseconds. */
  requestTimeoutMs?: number
  /** Minimum delay between official API requests in milliseconds. */
  requestIntervalMs?: number
  /** Number of retry attempts after a transient 429 or 503 response. */
  retryCount?: number
  /** Initial retry delay in milliseconds before exponential backoff. */
  retryBaseDelayMs?: number
  /** Maximum streamed Atom response size in bytes. */
  maxResponseBytes?: number
  /** Maximum Atom entries requested for one page. */
  maxResultsPerQuery?: number
  /** Maximum pages fetched for one term/category/date-range segment. */
  maxPagesPerQuery?: number
  /** Maximum logical paginated discovery requests in one run; retries do not consume this budget. */
  maxRequestsPerDiscovery?: number
  /** Maximum Atom entries retained from all discovery pages before deduplication. */
  maxResultsPerDiscovery?: number
  /** Maximum e-print response bytes accepted before gzip decompression. */
  maxSourceCompressedBytes?: number
  /** Maximum e-print bytes accepted after gzip decompression. */
  maxSourceDecompressedBytes?: number
  /** Maximum archive entries inspected in one e-print response. */
  maxSourceEntries?: number
  /** Maximum bytes accepted from one archive entry or plain-text response. */
  maxSourceEntryBytes?: number
  /** Maximum total allowlisted source bytes retained in memory. */
  maxSourceRetainedTextBytes?: number
  /** Independent aggregate cap for retained figure bytes. */
  maxSourceRetainedAssetBytes?: number
  /** User-Agent header sent to the official arXiv API. */
  userAgent?: string
}

export const Config: z<Config> = z.object({
  requestTimeoutMs: z.number().default(30_000),
  requestIntervalMs: z.number().default(3_000),
  retryCount: z.number().default(2),
  retryBaseDelayMs: z.number().default(1_000),
  maxResponseBytes: z.number().default(2_000_000),
  maxResultsPerQuery: z.number().default(100),
  maxPagesPerQuery: z.number().default(10),
  maxRequestsPerDiscovery: z.number().default(100),
  maxResultsPerDiscovery: z.number().default(1_000),
  maxSourceCompressedBytes: z.number().default(10_000_000),
  maxSourceDecompressedBytes: z.number().default(50_000_000),
  maxSourceEntries: z.number().default(2_000),
  maxSourceEntryBytes: z.number().default(2_000_000),
  maxSourceRetainedTextBytes: z.number().default(10_000_000),
  maxSourceRetainedAssetBytes: z.number().default(20_000_000),
  userAgent: z.string().default(DEFAULT_USER_AGENT),
})
type ResolvedConfig = Required<Config>
function positiveInteger(name: string, value: number): void { if (!Number.isInteger(value) || value < 1) throw new Error(`arxiv-digest-local: ${name} must be a positive integer`) }
/** Validate config and register the only official arXiv origin provider. @param ctx - Target context. @param config - Provider limits. */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  positiveInteger('requestTimeoutMs', resolved.requestTimeoutMs); positiveInteger('requestIntervalMs', resolved.requestIntervalMs); positiveInteger('retryBaseDelayMs', resolved.retryBaseDelayMs); positiveInteger('maxResponseBytes', resolved.maxResponseBytes); positiveInteger('maxResultsPerQuery', resolved.maxResultsPerQuery); positiveInteger('maxPagesPerQuery', resolved.maxPagesPerQuery); positiveInteger('maxRequestsPerDiscovery', resolved.maxRequestsPerDiscovery); positiveInteger('maxResultsPerDiscovery', resolved.maxResultsPerDiscovery); positiveInteger('maxSourceCompressedBytes', resolved.maxSourceCompressedBytes); positiveInteger('maxSourceDecompressedBytes', resolved.maxSourceDecompressedBytes); positiveInteger('maxSourceEntries', resolved.maxSourceEntries); positiveInteger('maxSourceEntryBytes', resolved.maxSourceEntryBytes); positiveInteger('maxSourceRetainedTextBytes', resolved.maxSourceRetainedTextBytes); positiveInteger('maxSourceRetainedAssetBytes', resolved.maxSourceRetainedAssetBytes)
  if (!Number.isInteger(resolved.retryCount) || resolved.retryCount < 0) throw new Error('arxiv-digest-local: retryCount must be a non-negative integer')
  const limits: ArxivDigestLocalLimits = resolved
  ctx.arxivDigest.registerProvider(new ArxivDigestLocalProvider(limits))
}
