/** Vocabulary for date-range arXiv discovery through `ctx.arxivDigest`. @module @deepseek-ai/dsh-arxiv-digest/types */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Inclusive UTC calendar-date range used to constrain submitted arXiv papers. */
export interface ArxivDateRange {
  /** UTC start date in `YYYY-MM-DD` form, included in discovery. */
  readonly startDate: string
  /** UTC end date in `YYYY-MM-DD` form, included in discovery. */
  readonly endDate: string
}

/** Model-independent discovery request. Providers run every query/category pair, or omit a predicate whose list is empty. */
export interface ArxivDiscoveryRequest {
  /** Inclusive UTC submitted-date range. */
  readonly dateRange: ArxivDateRange
  /** Search terms, each preserved in query provenance; may be empty when categories are supplied. */
  readonly queries: readonly string[]
  /** arXiv category prefixes, such as `cs.AI` or `eess.SP`; may be empty when queries are supplied. */
  readonly categories: readonly string[]
}

/** Why a discovery stopped before the provider exhausted all matching results. */
export type ArxivDiscoveryTruncationReason =
  | 'max-pages-per-query'
  | 'max-requests-per-discovery'
  | 'max-results-per-discovery'
  | 'minimum-date-range'

/** One executed official arXiv query, retained for reruns and audit. */
export interface ArxivExecutedQuery {
  /** Original search term from the request, or an empty string when the query is category-only. */
  readonly term: string
  /** Original category from the request, or an empty string when the query is keyword-only. */
  readonly category: string
  /** Exact `search_query` sent to arXiv. */
  readonly searchQuery: string
  /** Inclusive UTC date range used by this page; the public request range may be split internally. */
  readonly dateRange: ArxivDateRange
  /** Zero-based page offset sent to arXiv. */
  readonly pageStart: number
  /** Number of entries requested for this page. */
  readonly pageSize: number
  /** UTC ISO-8601 time immediately before the request. */
  readonly requestedAt: string
  /** Number of entries returned by this query. */
  readonly returnedCount: number
  /** Whether this page filled its requested result allowance. */
  readonly pageFull: boolean
}

/** Query provenance for one normalized paper. */
export interface ArxivPaperProvenance {
  /** Search term that found this paper, or an empty string when the query is category-only. */
  readonly term: string
  /** Category predicate that found this paper, or an empty string when the query is keyword-only. */
  readonly category: string
  /** Exact arXiv `search_query` used. */
  readonly searchQuery: string
  /** Inclusive UTC date range used by the matching page. */
  readonly dateRange: ArxivDateRange
  /** Zero-based page offset of the matching page. */
  readonly pageStart: number
}

/** A normalized arXiv Atom entry. `arxivId` deliberately excludes its version suffix. */
export interface ArxivPaper {
  /** Stable arXiv identifier without a `vN` suffix. */
  readonly arxivId: string
  /** Atom-entry version number, when present. */
  readonly version?: number
  /** Atom title with internal whitespace collapsed. */
  readonly title: string
  /** Atom abstract with internal whitespace collapsed. */
  readonly summary: string
  /** Listed author names. */
  readonly authors: readonly string[]
  /** Atom `published` timestamp. */
  readonly submittedAt: string
  /** Atom `updated` timestamp. */
  readonly updatedAt: string
  /** All Atom category terms. */
  readonly categories: readonly string[]
  /** Atom `arxiv:primary_category` term when returned. */
  readonly primaryCategory?: string
  /** Canonical abstract page URL. */
  readonly absUrl: string
  /** Canonical PDF URL when returned by Atom. */
  readonly pdfUrl?: string
  /** Every request query that matched this paper. */
  readonly provenance: readonly ArxivPaperProvenance[]
}

/** Complete discovery outcome for one request. */
export interface ArxivDiscoveryResult {
  /** Accepted request, preserved verbatim for evidence artifacts. */
  readonly request: ArxivDiscoveryRequest
  /** Every successfully executed query. */
  readonly queries: readonly ArxivExecutedQuery[]
  /** Papers deduplicated by bare arXiv id. */
  readonly papers: readonly ArxivPaper[]
  /** True if provider limits prevented complete discovery. */
  readonly truncated: boolean
  /** Machine-readable reasons for provider truncation, when present. */
  readonly truncationReasons?: readonly ArxivDiscoveryTruncationReason[]
}

/** A fixed-origin e-print/source archive request. */
export interface ArxivSourceRequest {
  /** Bare modern or legacy arXiv identifier. */
  readonly arxivId: string
  /** Optional positive e-print version. */
  readonly version?: number
}

/** One retained allowlisted text source file. */
export interface ArxivSourceFile {
  /** Archive-relative POSIX path. */
  readonly path: string
  /** UTF-8-decoded source text. */
  readonly text: string
  /** Source bytes retained before decoding. */
  readonly byteLength: number
}

/** One binary visual asset retained from the official arXiv source archive. */
export interface ArxivSourceAsset {
  /** Archive-relative POSIX path. */
  readonly path: string
  /** Exact bytes retained before any archive write. */
  readonly bytes: Uint8Array
  /** Source bytes retained. */
  readonly byteLength: number
  /** Media type inferred from the allowlisted extension. */
  readonly mediaType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'application/postscript' | 'image/svg+xml'
}

/** Complete, bounded e-print/source retrieval outcome. */
export interface ArxivSourceResult {
  /** Accepted request. */
  readonly request: ArxivSourceRequest
  /** Fixed official e-print URL contacted. */
  readonly sourceUrl: string
  /** UTC ISO-8601 time immediately before the request. */
  readonly requestedAt: string
  /** Decoded response representation. */
  readonly format: 'gzip-tar' | 'tar' | 'gzip-text' | 'plain-text'
  /** Bytes received before decompression. */
  readonly compressedBytes: number
  /** Bytes after gzip decompression, or response bytes when uncompressed. */
  readonly decompressedBytes: number
  /** Archive entries inspected, or zero for a text response. */
  readonly entriesSeen: number
  /** Total bytes retained across source text files. */
  readonly retainedTextBytes: number
  /** Total bytes retained across binary visual assets. */
  readonly retainedAssetBytes: number
  /** Retained allowlisted text files. */
  readonly files: readonly ArxivSourceFile[]
  /** Retained allowlisted visual assets from the same archive. */
  readonly assets: readonly ArxivSourceAsset[]
}

/** Provider registered into `ctx.arxivDigest`. */
export interface ArxivDigestProvider {
  /** Stable provider registry id. */
  readonly id: string
  /** Cheap local usability check that must not contact arXiv. */
  available(): boolean
  /** Discover papers, honoring cancellation. */
  discover(request: ArxivDiscoveryRequest, signal?: AbortSignal): Promise<ArxivDiscoveryResult>
  /** Retrieve bounded e-print/source text and visual assets, honoring cancellation. */
  retrieveSource(request: ArxivSourceRequest, signal?: AbortSignal): Promise<ArxivSourceResult>
}

/** Machine-routable failures from the discovery seam and its providers. */
export class ArxivDigestError extends HarnessError {}
