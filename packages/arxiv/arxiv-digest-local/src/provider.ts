/** Official arXiv Atom provider.
 * @module @deepseek-ai/dsh-arxiv-digest-local/provider
 */

import { XMLParser } from 'fast-xml-parser'
import { ArxivDigestError } from '@deepseek-ai/dsh-arxiv-digest'
import { normalizeSourceRequest, parseSourceResponse, toEprintUrl } from './source.ts'
import type { ArxivDateRange, ArxivDigestProvider, ArxivDiscoveryRequest, ArxivDiscoveryResult, ArxivExecutedQuery, ArxivPaper, ArxivPaperProvenance, ArxivSourceRequest, ArxivSourceResult, ArxivDiscoveryTruncationReason } from '@deepseek-ai/dsh-arxiv-digest'

/** The only origin P2 discovery may contact. */
export const ARXIV_API_URL = 'https://export.arxiv.org/api/query'
/** Stable registry id for the official local provider. */
export const LOCAL_ARXIV_DIGEST_PROVIDER_ID = 'arxiv-official'

/** Transport and response limits for one provider instance. */
export interface ArxivDigestLocalLimits {
  readonly requestTimeoutMs: number
  readonly requestIntervalMs: number
  readonly retryCount: number
  readonly retryBaseDelayMs: number
  readonly maxResponseBytes: number
  readonly maxResultsPerQuery: number
  readonly maxPagesPerQuery: number
  readonly maxRequestsPerDiscovery: number
  readonly maxResultsPerDiscovery: number
  readonly maxSourceCompressedBytes: number
  readonly maxSourceDecompressedBytes: number
  readonly maxSourceEntries: number
  readonly maxSourceEntryBytes: number
  readonly maxSourceRetainedTextBytes: number
  readonly maxSourceRetainedAssetBytes: number
  readonly userAgent: string
}

/**
 * Strictly validate and normalize an inclusive UTC calendar-date range.
 * @param range - candidate inclusive UTC dates.
 * @returns normalized accepted dates.
 */
export function normalizeDateRange(range: ArxivDateRange): ArxivDateRange {
  const start = dateParts(range.startDate, 'startDate')
  const end = dateParts(range.endDate, 'endDate')
  if (Date.UTC(...start) > Date.UTC(...end)) throw new ArxivDigestError('startDate must be on or before endDate', 'ARXIV_INVALID_DATE_RANGE')
  return { startDate: range.startDate, endDate: range.endDate }
}

/**
 * Map an inclusive UTC date range to the arXiv API's submittedDate range clause.
 * @param range - accepted or candidate inclusive UTC dates.
 * @returns an exact arXiv submitted-date clause.
 */
export function toSubmittedDateClause(range: ArxivDateRange): string {
  const normalized = normalizeDateRange(range)
  return `submittedDate:[${normalized.startDate.replaceAll('-', '')}0000 TO ${normalized.endDate.replaceAll('-', '')}2359]`
}

/**
 * Construct one exact arXiv API query from request terms.
 * @param term - optional request search term; an empty string omits the text predicate.
 * @param category - optional request category predicate; an empty string omits the category predicate.
 * @param range - inclusive UTC date constraint.
 * @returns an exact API `search_query` string.
 */
export function toSearchQuery(term: string, category: string, range: ArxivDateRange): string {
  return [
    ...(term === '' ? [] : [`(all:${term})`]),
    ...(category === '' ? [] : [`(cat:${category})`]),
    toSubmittedDateClause(range),
  ].join(' AND ')
}

/** Local provider for arXiv's public Atom API. */
export class ArxivDigestLocalProvider implements ArxivDigestProvider {
  readonly id = LOCAL_ARXIV_DIGEST_PROVIDER_ID
  private nextRequestAt = 0

  /** @param limits - validated transport limits. @param fetchImpl - injectable request primitive for tests. */
  constructor(private readonly limits: ArxivDigestLocalLimits, private readonly fetchImpl: typeof fetch = fetch) {}

  /** The provider needs no credential and always targets the fixed public origin. */
  available(): boolean { return true }

  /** Execute bounded paginated query/category pairs, splitting busy date ranges and deduplicating by bare arXiv id. */
  async discover(request: ArxivDiscoveryRequest, signal?: AbortSignal): Promise<ArxivDiscoveryResult> {
    const dateRange = normalizeDateRange(request.dateRange)
    const papers = new Map<string, ArxivPaper>()
    const queries: ArxivExecutedQuery[] = []
    const terms = request.queries.length === 0 ? [''] : request.queries
    const categories = request.categories.length === 0 ? [''] : request.categories
    const truncationReasons = new Set<ArxivDiscoveryTruncationReason>()
    let requestCount = 0
    let rawResultCount = 0
    let stop = false

    for (const term of terms) {
      for (const category of categories) {
        const ranges: ArxivDateRange[] = [dateRange]
        while (ranges.length > 0 && !stop) {
          const currentRange = ranges.shift()
          if (currentRange === undefined) break
          let pageStart = 0
          let pageCount = 0
          let exhausted = false
          while (!exhausted && !stop) {
            if (pageCount >= this.limits.maxPagesPerQuery) {
              const split = splitDateRange(currentRange)
              if (split === undefined) {
                truncationReasons.add('max-pages-per-query')
                truncationReasons.add('minimum-date-range')
                break
              }
              ranges.unshift(split[0], split[1])
              break
            }
            if (requestCount >= this.limits.maxRequestsPerDiscovery) {
              truncationReasons.add('max-requests-per-discovery')
              stop = true
              break
            }
            const remainingResults = this.limits.maxResultsPerDiscovery - rawResultCount
            if (remainingResults <= 0) {
              truncationReasons.add('max-results-per-discovery')
              stop = true
              break
            }
            const pageSize = Math.min(this.limits.maxResultsPerQuery, remainingResults)
            const searchQuery = toSearchQuery(term, category, currentRange)
            const requestedAt = new Date().toISOString()
            const page = await this.query(searchQuery, pageStart, pageSize, signal)
            requestCount += 1
            rawResultCount += page.entries.length
            pageCount += 1
            const pageFull = page.entries.length >= pageSize
            queries.push({
              term,
              category,
              searchQuery,
              dateRange: currentRange,
              pageStart,
              pageSize,
              requestedAt,
              returnedCount: page.entries.length,
              pageFull,
            })
            const provenance: ArxivPaperProvenance = { term, category, searchQuery, dateRange: currentRange, pageStart }
            for (const entry of page.entries) mergePaper(papers, { ...entry, provenance: [provenance] })
            exhausted = !pageFull || (page.totalResults !== undefined && pageStart + page.entries.length >= page.totalResults)
            if (exhausted) break
            pageStart += pageSize
            if (pageCount >= this.limits.maxPagesPerQuery) {
              const split = splitDateRange(currentRange)
              if (split === undefined) {
                truncationReasons.add('max-pages-per-query')
                truncationReasons.add('minimum-date-range')
                break
              }
              ranges.unshift(split[0], split[1])
              break
            }
            if (requestCount >= this.limits.maxRequestsPerDiscovery) {
              truncationReasons.add('max-requests-per-discovery')
              stop = true
              break
            }
            if (rawResultCount >= this.limits.maxResultsPerDiscovery) {
              truncationReasons.add('max-results-per-discovery')
              stop = true
            }
          }
        }
      }
    }
    const truncation = [...truncationReasons]
    return {
      request: { ...request, dateRange },
      queries,
      papers: [...papers.values()],
      truncated: truncation.length > 0,
      ...(truncation.length === 0 ? {} : { truncationReasons: truncation }),
    }
  }

  /** Retrieve one fixed-origin e-print/source response and retain only bounded text. */
  async retrieveSource(request: ArxivSourceRequest, signal?: AbortSignal): Promise<ArxivSourceResult> {
    const normalized = normalizeSourceRequest(request)
    const sourceUrl = toEprintUrl(normalized)
    const requestedAt = new Date().toISOString()
    for (let attempt = 0; ; attempt += 1) {
      await this.throttle(signal)
      try {
        const response = await this.fetchWithTimeout(sourceUrl, signal)
        if (!response.ok) {
          await response.body?.cancel()
          if ((response.status === 429 || response.status === 503) && attempt < this.limits.retryCount) {
            await wait(this.limits.retryBaseDelayMs * 2 ** attempt, signal)
            continue
          }
          throw new ArxivDigestError(`arXiv e-print endpoint responded with HTTP ${response.status}`, 'ARXIV_SOURCE_HTTP_ERROR')
        }
        return await parseSourceResponse(normalized, sourceUrl.href, requestedAt, await readResponseBytes(response, this.limits.maxSourceCompressedBytes, 'ARXIV_SOURCE_COMPRESSED_TOO_LARGE'), this.limits)
      } catch (error) {
        if (error instanceof ArxivDigestError || signal?.aborted) throw error
        if (attempt >= this.limits.retryCount) throw new ArxivDigestError('arXiv source request failed', 'ARXIV_SOURCE_REQUEST_FAILED', { cause: error })
        await wait(this.limits.retryBaseDelayMs * 2 ** attempt, signal)
      }
    }
  }

  private async query(searchQuery: string, pageStart: number, pageSize: number, signal?: AbortSignal): Promise<AtomPage> {
    const url = new URL(ARXIV_API_URL)
    url.searchParams.set('search_query', searchQuery)
    url.searchParams.set('start', String(pageStart))
    url.searchParams.set('max_results', String(pageSize))
    url.searchParams.set('sortBy', 'submittedDate')
    url.searchParams.set('sortOrder', 'descending')
    for (let attempt = 0; ; attempt += 1) {
      await this.throttle(signal)
      try {
        const response = await this.fetchWithTimeout(url, signal)
        if (!response.ok) {
          await response.body?.cancel()
          if ((response.status === 429 || response.status === 503) && attempt < this.limits.retryCount) {
            await wait(this.limits.retryBaseDelayMs * 2 ** attempt, signal)
            continue
          }
          throw new ArxivDigestError(`arXiv API responded with HTTP ${response.status}`, 'ARXIV_HTTP_ERROR')
        }
        return parseAtom(new TextDecoder().decode(await readResponseBytes(response, this.limits.maxResponseBytes, 'ARXIV_RESPONSE_TOO_LARGE')))
      } catch (error) {
        if (error instanceof ArxivDigestError || signal?.aborted) throw error
        if (attempt >= this.limits.retryCount) throw new ArxivDigestError('arXiv discovery request failed', 'ARXIV_REQUEST_FAILED', { cause: error })
        await wait(this.limits.retryBaseDelayMs * 2 ** attempt, signal)
      }
    }
  }

  private async fetchWithTimeout(url: URL, outerSignal?: AbortSignal): Promise<Response> {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort(new Error('arXiv request timeout'))
    }, this.limits.requestTimeoutMs)
    const abort = () => {
      controller.abort(outerSignal?.reason)
    }
    outerSignal?.addEventListener('abort', abort, { once: true })
    try {
      return await this.fetchImpl(url, { headers: { accept: 'application/atom+xml', 'user-agent': this.limits.userAgent }, redirect: 'error', signal: controller.signal })
    } catch (error) {
      if (controller.signal.aborted && !outerSignal?.aborted) throw new ArxivDigestError('arXiv discovery request timed out', 'ARXIV_REQUEST_TIMEOUT', { cause: error })
      throw error
    } finally {
      clearTimeout(timeout)
      outerSignal?.removeEventListener('abort', abort)
    }
  }

  private async throttle(signal?: AbortSignal): Promise<void> {
    const now = Date.now()
    const delay = Math.max(0, this.nextRequestAt - now)
    this.nextRequestAt = Math.max(now, this.nextRequestAt) + this.limits.requestIntervalMs
    if (delay > 0) await wait(delay, signal)
  }
}

function dateParts(value: string, field: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) throw new ArxivDigestError(`${field} must use YYYY-MM-DD`, 'ARXIV_INVALID_DATE_RANGE')
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new ArxivDigestError(`${field} is not a valid UTC calendar date`, 'ARXIV_INVALID_DATE_RANGE')
  return [year, month - 1, day]
}

async function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(resolve, ms)
    const abort = () => { clearTimeout(timeout); reject(signal?.reason instanceof Error ? signal.reason : new Error('arXiv request aborted')) }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

async function readResponseBytes(response: Response, maxBytes: number, code: string): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) { await reader.cancel(); throw new ArxivDigestError(`arXiv response exceeded ${maxBytes} bytes`, code) }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const result = new Uint8Array(bytes); let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength }
  return result
}

type AtomObject = Record<string, unknown>
interface AtomPage { readonly entries: ArxivPaper[]; readonly totalResults?: number }
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, trimValues: true })

function parseAtom(xml: string): AtomPage {
  let parsed: AtomObject
  try { parsed = parser.parse(xml) as AtomObject } catch (error) { throw new ArxivDigestError('arXiv returned malformed Atom XML', 'ARXIV_MALFORMED_ATOM', { cause: error }) }
  const feed = object(parsed.feed)
  if (feed === undefined) throw new ArxivDigestError('arXiv Atom response has no feed', 'ARXIV_MALFORMED_ATOM')
  const totalResults = nonNegativeInteger(feed.totalResults)
  return { entries: array(feed.entry).map(normalizeEntry), ...(totalResults === undefined ? {} : { totalResults }) }
}

function normalizeEntry(value: unknown): ArxivPaper {
  const entry = object(value)
  if (entry === undefined) throw new ArxivDigestError('arXiv Atom entry is not an object', 'ARXIV_MALFORMED_ATOM')
  const id = requiredString(entry.id, 'id')
  const match = /\/abs\/([^/]+?)(?:v(\d+))?$/.exec(id)
  if (match === null) throw new ArxivDigestError('arXiv Atom entry has an invalid id', 'ARXIV_MALFORMED_ATOM')
  const arxivId = match[1]
  if (arxivId === undefined) throw new ArxivDigestError('arXiv Atom entry has an invalid id', 'ARXIV_MALFORMED_ATOM')
  const links = array(entry.link).map(object).filter((link): link is AtomObject => link !== undefined)
  const absUrl = links.find(link => link['@_rel'] === 'alternate')?.['@_href']
  const pdfUrl = links.find(link => link['@_title'] === 'pdf' || link['@_type'] === 'application/pdf')?.['@_href']
  const primary = object(entry.primary_category)?.['@_term']
  return {
    arxivId, ...match[2] === undefined ? {} : { version: Number(match[2]) },
    title: whitespace(requiredString(entry.title, 'title')), summary: whitespace(requiredString(entry.summary, 'summary')),
    authors: array(entry.author).map(author => requiredString(object(author)?.name, 'author.name')),
    submittedAt: requiredString(entry.published, 'published'), updatedAt: requiredString(entry.updated, 'updated'),
    categories: array(entry.category).map(category => requiredString(object(category)?.['@_term'], 'category.@_term')),
    ...typeof primary === 'string' ? { primaryCategory: primary } : {},
    absUrl: typeof absUrl === 'string' ? absUrl : id,
    ...typeof pdfUrl === 'string' ? { pdfUrl } : {}, provenance: [],
  }
}

function mergePaper(papers: Map<string, ArxivPaper>, next: ArxivPaper): void {
  const existing = papers.get(next.arxivId)
  if (existing === undefined) { papers.set(next.arxivId, next); return }
  const metadata = compareVersions(next.version, existing.version) > 0 ? next : existing
  papers.set(next.arxivId, { ...metadata, provenance: mergeProvenance(existing.provenance, next.provenance) })
}

function compareVersions(left: number | undefined, right: number | undefined): number {
  return (left ?? -1) - (right ?? -1)
}

function mergeProvenance(existing: readonly ArxivPaperProvenance[], next: readonly ArxivPaperProvenance[]): ArxivPaperProvenance[] {
  const merged = [...existing]
  const seen = new Set(existing.map(provenanceKey))
  for (const item of next) {
    const key = provenanceKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  return merged
}

function provenanceKey(value: ArxivPaperProvenance): string {
  return `${value.term}\u0000${value.category}\u0000${value.searchQuery}\u0000${value.dateRange.startDate}\u0000${value.dateRange.endDate}\u0000${value.pageStart}`
}

function splitDateRange(range: ArxivDateRange): [ArxivDateRange, ArxivDateRange] | undefined {
  const [startYear, startMonth, startDay] = dateParts(range.startDate, 'startDate')
  const [endYear, endMonth, endDay] = dateParts(range.endDate, 'endDate')
  const start = Date.UTC(startYear, startMonth, startDay)
  const end = Date.UTC(endYear, endMonth, endDay)
  const days = Math.round((end - start) / 86_400_000) + 1
  if (days <= 1) return undefined
  const leftDays = Math.floor((days - 1) / 2)
  const leftEnd = new Date(start + leftDays * 86_400_000)
  const rightStart = new Date(leftEnd.getTime() + 86_400_000)
  return [
    { startDate: range.startDate, endDate: formatDate(leftEnd) },
    { startDate: formatDate(rightStart), endDate: range.endDate },
  ]
}

function formatDate(value: Date): string {
  return value.toISOString().slice(0, 10)
}
function object(value: unknown): AtomObject | undefined { return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as AtomObject : undefined }
function array(value: unknown): unknown[] { return value === undefined ? [] : Array.isArray(value) ? value : [value] }
function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}
function requiredString(value: unknown, field: string): string { if (typeof value !== 'string' || value.length === 0) throw new ArxivDigestError(`arXiv Atom entry lacks ${field}`, 'ARXIV_MALFORMED_ATOM'); return value }
function whitespace(value: string): string { return value.replaceAll(/\s+/g, ' ').trim() }
