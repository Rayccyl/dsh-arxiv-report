/** Versioned durable evidence format for one arXiv digest review. @module @deepseek-ai/dsh-tool-arxiv-digest-review/artifact */

import type { ArxivDiscoveryTruncationReason } from '@deepseek-ai/dsh-arxiv-digest'
import { parseArxivDigestP5Evidence, type ArxivDigestP5Evidence } from './quality.ts'
import { validateArxivDigestRunId, type ArxivDigestRunId } from './run.ts'

/** Stable artifact format identifier. */
export const ARXIV_DIGEST_EVIDENCE_SCHEMA = 'dsh.arxiv-digest.evidence'
/** Current artifact format version. */
export const ARXIV_DIGEST_EVIDENCE_VERSION = 3
/** Source and external-link extraction revision recorded in v3 artifacts. */
export const ARXIV_DIGEST_EXTRACTOR_REVISION = '1'
/** Per-paper structured review prompt revision recorded in v3 artifacts. */
export const ARXIV_DIGEST_REVIEW_PROMPT_REVISION = '1'
/** Deterministic Markdown renderer revision recorded in v3 artifacts. */
export const ARXIV_DIGEST_REPORT_RENDERER_REVISION = '1'

/** Exact query execution retained for discovery provenance. */
export interface ArxivDigestEvidenceQuery {
  /** Original search term. */
  readonly term: string
  /** Original arXiv category predicate. */
  readonly category: string
  /** Exact query sent to arXiv. */
  readonly searchQuery: string
  /** Inclusive UTC date range used by this page. */
  readonly dateRange?: { readonly startDate: string; readonly endDate: string }
  /** Zero-based page offset sent to arXiv. */
  readonly pageStart?: number
  /** Number of entries requested for this page. */
  readonly pageSize?: number
  /** UTC time immediately before the query. */
  readonly requestedAt: string
  /** Number of entries returned by the query. */
  readonly returnedCount: number
  /** Whether this page filled its requested result allowance. */
  readonly pageFull?: boolean
}

/** Query that matched one paper. */
export interface ArxivDigestPaperProvenance {
  /** Original search term. */
  readonly term: string
  /** Original arXiv category predicate. */
  readonly category: string
  /** Exact query sent to arXiv. */
  readonly searchQuery: string
  /** Inclusive UTC date range used by the matching page. */
  readonly dateRange?: { readonly startDate: string; readonly endDate: string }
  /** Zero-based page offset of the matching page. */
  readonly pageStart?: number
}

/** Complete normalized paper metadata retained in the artifact. */
export interface ArxivDigestEvidencePaper {
  /** Stable arXiv identifier without a version suffix. */
  readonly arxivId: string
  /** E-print version when arXiv returned one. */
  readonly version?: number
  /** Normalized paper title. */
  readonly title: string
  /** Normalized abstract. */
  readonly summary: string
  /** Listed author names. */
  readonly authors: readonly string[]
  /** Original submission timestamp. */
  readonly submittedAt: string
  /** Latest update timestamp returned by arXiv. */
  readonly updatedAt: string
  /** All returned arXiv categories. */
  readonly categories: readonly string[]
  /** Primary arXiv category when returned. */
  readonly primaryCategory?: string
  /** Canonical arXiv abstract URL. */
  readonly absUrl: string
  /** Canonical arXiv PDF URL when returned. */
  readonly pdfUrl?: string
  /** Every executed query that matched the paper. */
  readonly provenance: readonly ArxivDigestPaperProvenance[]
}

/** One claim citation produced by the structured paper review. */
export interface ArxivDigestReviewCitation {
  /** Evidence class named by the review. */
  readonly source: 'abstract' | 'source' | 'external'
  /** Abstract URL, archive path, or external URL supporting the claim. */
  readonly locator: string
  /** Claim supported by the locator. */
  readonly supports: string
}

/** Structured review for one successfully completed child. */
export interface ArxivDigestPaperReview {
  /** Digest inclusion recommendation. */
  readonly recommendation: 'include' | 'exclude' | 'uncertain'
  /** Relevance assessment. */
  readonly relevance: string
  /** Evidence-aware paper summary. */
  readonly summary: string
  /** Whether retained source was inspected. */
  readonly sourceStatus: 'checked' | 'unavailable' | 'not-checked'
  /** External release-evidence verification outcome. */
  readonly evidenceStatus: 'verified' | 'not-found' | 'incomplete' | 'not-checked'
  /** Additional external-evidence observations. */
  readonly evidenceNotes: readonly string[]
  /** Review qualifications and missing evidence. */
  readonly caveats: readonly string[]
  /** Locators supporting substantive review claims. */
  readonly citations: readonly ArxivDigestReviewCitation[]
}

/** Retained source-file metadata; file text is deliberately omitted from the durable artifact. */
export interface ArxivDigestSourceFileEvidence {
  /** Archive-relative POSIX path. */
  readonly path: string
  /** Retained source bytes before UTF-8 decoding. */
  readonly byteLength: number
}

/** Successful bounded source retrieval. */
export interface ArxivDigestSourceRetrieved {
  /** Successful attempt discriminator. */
  readonly state: 'retrieved'
  /** Official arXiv e-print URL contacted. */
  readonly sourceUrl: string
  /** Decoded response representation. */
  readonly format: 'gzip-tar' | 'tar' | 'gzip-text' | 'plain-text'
  /** Bytes received before decompression. */
  readonly compressedBytes: number
  /** Bytes after decompression. */
  readonly decompressedBytes: number
  /** Archive entries inspected. */
  readonly entriesSeen: number
  /** Total bytes retained across source files. */
  readonly retainedTextBytes: number
  /** Retained source file locations and byte counts. */
  readonly files: readonly ArxivDigestSourceFileEvidence[]
  /** Whether tool output omitted retained source because of its output cap. */
  readonly truncated: boolean
}

/** Failed bounded source retrieval. */
export interface ArxivDigestSourceFailed {
  /** Failed attempt discriminator. */
  readonly state: 'failed'
  /** Machine-routable failure code. */
  readonly errorCode: string
  /** Human-readable failure detail. */
  readonly errorMessage: string
}

/** One observed source-tool attempt. */
export type ArxivDigestSourceAttempt = ArxivDigestSourceRetrieved | ArxivDigestSourceFailed

/** External release evidence fetched successfully. */
export interface ArxivDigestExternalEvidenceFetched {
  /** Allowlisted hosting service. */
  readonly kind: 'github' | 'huggingface' | 'gitcode' | 'gitee'
  /** Normalized URL extracted from source. */
  readonly url: string
  /** First retained source path citing the URL. */
  readonly sourcePath: string
  /** Successful fetch discriminator. */
  readonly state: 'fetched'
  /** Final URL after allowed redirects. */
  readonly finalUrl: string
  /** HTTP response status. */
  readonly statusCode: number
  /** Retained response representation. */
  readonly contentKind: 'html' | 'text'
  /** Whether the web provider truncated the response body. */
  readonly bodyTruncated: boolean
  /** Whether the retained body explicitly says that release is pending. */
  readonly releasePendingLanguage: boolean
}

/** External release evidence that could not be fetched. */
export interface ArxivDigestExternalEvidenceFailed {
  /** Allowlisted hosting service. */
  readonly kind: 'github' | 'huggingface' | 'gitcode' | 'gitee'
  /** Normalized URL extracted from source. */
  readonly url: string
  /** First retained source path citing the URL. */
  readonly sourcePath: string
  /** Failed fetch discriminator. */
  readonly state: 'failed'
  /** Machine-routable failure code. */
  readonly errorCode: string
  /** Human-readable failure detail. */
  readonly errorMessage: string
}

/** One external release-evidence fetch result. */
export type ArxivDigestExternalEvidence = ArxivDigestExternalEvidenceFetched | ArxivDigestExternalEvidenceFailed

/** Successful external-evidence tool execution. */
export interface ArxivDigestEvidenceCompleted {
  /** Successful attempt discriminator. */
  readonly state: 'completed'
  /** Official arXiv source URL inspected for links. */
  readonly sourceUrl: string
  /** Allowlisted external URLs and their fetch outcomes. */
  readonly evidence: readonly ArxivDigestExternalEvidence[]
  /** Whether the external-link cap omitted additional links. */
  readonly truncated: boolean
}

/** Failed external-evidence tool execution. */
export interface ArxivDigestEvidenceFailed {
  /** Failed attempt discriminator. */
  readonly state: 'failed'
  /** Machine-routable failure code. */
  readonly errorCode: string
  /** Human-readable failure detail. */
  readonly errorMessage: string
}

/** One observed external-evidence tool attempt. */
export type ArxivDigestEvidenceAttempt = ArxivDigestEvidenceCompleted | ArxivDigestEvidenceFailed

/** Artifact entry for one completed paper review. */
export interface ArxivDigestCompletedPaper {
  /** Full discovered paper metadata. */
  readonly paper: ArxivDigestEvidencePaper
  /** Completed review discriminator. */
  readonly status: 'completed'
  /** Structured review returned by the child. */
  readonly review: ArxivDigestPaperReview
  /** Source-tool attempts observed for this paper. */
  readonly sourceAttempts: readonly ArxivDigestSourceAttempt[]
  /** External-evidence tool attempts observed for this paper. */
  readonly evidenceAttempts: readonly ArxivDigestEvidenceAttempt[]
}

/** Artifact entry for one failed paper review. */
export interface ArxivDigestFailedPaper {
  /** Full discovered paper metadata. */
  readonly paper: ArxivDigestEvidencePaper
  /** Failed review discriminator. */
  readonly status: 'failed'
  /** Source-tool attempts observed before failure. */
  readonly sourceAttempts: readonly ArxivDigestSourceAttempt[]
  /** External-evidence tool attempts observed before failure. */
  readonly evidenceAttempts: readonly ArxivDigestEvidenceAttempt[]
}

/** Citation supporting a selector decision from the candidate's abstract metadata. */
export interface ArxivDigestSelectorCitation {
  /** Selector evidence class. Selector children cannot inspect source or external pages. */
  readonly source: 'abstract'
  /** Canonical abstract URL of the candidate paper. */
  readonly locator: string
  /** Selection claim supported by the abstract. */
  readonly supports: string
}

/** One selector decision retained for every discovered candidate. */
export interface ArxivDigestSelectorResult {
  /** Version-qualified candidate identity. */
  readonly paperKey: string
  /** Selector conclusion for this candidate. */
  readonly decision: 'include' | 'exclude' | 'uncertain'
  /** Reason for the selector conclusion. */
  readonly reason: string
  /** Abstract locations supporting the selector conclusion. */
  readonly citations: readonly ArxivDigestSelectorCitation[]
}

/** Complete selector outcome, including candidates that did not enter review. */
export interface ArxivDigestSelectorOutcome {
  /** Whether selection ran or was inherited by a failed-paper rerun. */
  readonly status: 'completed' | 'inherited'
  /** Every candidate passed to the selector, in discovery order. */
  readonly candidates: readonly ArxivDigestEvidencePaper[]
  /** One decision for every candidate, in the same order as `candidates`. */
  readonly results: readonly ArxivDigestSelectorResult[]
  /** Candidates admitted to deep review, in review order. */
  readonly selectedPaperKeys: readonly string[]
  /** Configured maximum number of deep reviews. */
  readonly maxReviewPapers: number
  /** Whether the configured review cap excluded otherwise reviewable candidates. */
  readonly reviewCapApplied: boolean
}

/** One selected paper and all evidence observed while reviewing it. */
export type ArxivDigestEvidencePaperItem = ArxivDigestCompletedPaper | ArxivDigestFailedPaper

/** Identity and ancestry for one digest execution. */
export type ArxivDigestEvidenceRun =
  | {
    /** Unique identifier for this digest execution. */
    readonly runId: ArxivDigestRunId
    /** First review of a newly discovered candidate set. */
    readonly kind: 'initial'
  }
  | {
    /** Unique identifier for this digest execution. */
    readonly runId: ArxivDigestRunId
    /** Review of only papers that failed in an earlier execution. */
    readonly kind: 'failed-paper-rerun'
    /** Run whose failed paper entries supplied this retry scope. */
    readonly parentRunId: ArxivDigestRunId
    /** Version-qualified paper identities retried by this run, in workflow order. */
    readonly paperKeys: readonly string[]
  }

/** Durable version-three evidence document for one bounded digest review. */
export interface ArxivDigestEvidenceV3 {
  /** Stable artifact format identifier. */
  readonly schema: typeof ARXIV_DIGEST_EVIDENCE_SCHEMA
  /** Exact artifact format version. */
  readonly version: typeof ARXIV_DIGEST_EVIDENCE_VERSION
  /** UTC time at which the artifact was assembled. */
  readonly generatedAt: string
  /** Execution identity and optional failed-paper retry ancestry. */
  readonly run: ArxivDigestEvidenceRun
  /** Normalized discovery request. */
  readonly request: {
    /** Inclusive UTC submitted-date range. */
    readonly dateRange: { readonly startDate: string; readonly endDate: string }
    /** Normalized search terms. */
    readonly queries: readonly string[]
    /** Normalized arXiv category predicates. */
    readonly categories: readonly string[]
  }
  /** Discovery execution and selection outcome. */
  readonly discovery: {
    /** Every successfully executed arXiv query. */
    readonly queries: readonly ArxivDigestEvidenceQuery[]
    /** Provider limits that prevented complete discovery, when recorded by the provider. */
    readonly truncationReasons?: readonly ArxivDiscoveryTruncationReason[]
    /** Number of deduplicated papers returned by discovery. */
    readonly discoveredPapers: number
    /** Number of papers admitted to review. */
    readonly selectedPapers: number
    /** Number of review children started. */
    readonly agentsStarted: number
    /** Whether the provider reached a configured discovery cap. */
    readonly truncated: boolean
  }
  /** LLM selector input, decisions, and deep-review scope. */
  readonly selector: ArxivDigestSelectorOutcome
  /** Selected papers in review order. */
  readonly papers: readonly ArxivDigestEvidencePaperItem[]
  /** P5 evidence observations and independent asset states. */
  readonly p5: ArxivDigestP5Evidence
  /** Revisions needed to interpret and reproduce derived content. */
  readonly revisions: {
    /** Source and external-link extraction revision. */
    readonly extractor: string
    /** Structured review prompt revision. */
    readonly reviewPrompt: string
    /** Deterministic Markdown renderer revision. */
    readonly reportRenderer: string
  }
  /** Rendered report integrity metadata. */
  readonly report: {
    /** SHA-256 of exact UTF-8 Markdown bytes, or null before rendering. */
    readonly markdownSha256: string | null
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const SHA256 = /^[0-9a-f]{64}$/

type JsonRecord = Record<string, unknown>

function invalid(path: string, message: string): never {
  throw new Error(`invalid arXiv digest evidence at ${path}: ${message}`)
}

function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'must be an object')
  const result = value as JsonRecord
  const allowed = new Set([...required, ...optional])
  for (const key of required) if (!(key in result)) invalid(`${path}.${key}`, 'is required')
  for (const key of Object.keys(result)) if (!allowed.has(key)) invalid(`${path}.${key}`, 'is not allowed')
  return result
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(path, 'must be a non-empty string')
  return value
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array')
  return value.map((item, index) => string(item, `${path}[${index}]`))
}

function integer(value: unknown, path: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) invalid(path, `must be a safe integer >= ${minimum}`)
  return value as number
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean')
  return value
}

function literal<const Values extends readonly string[]>(value: unknown, path: string, values: Values): Values[number] {
  if (typeof value !== 'string' || !values.includes(value)) invalid(path, `must be one of ${values.join(', ')}`)
  return value as Values[number]
}

function date(value: unknown, path: string): string {
  const result = string(value, path)
  if (!DATE.test(result)) invalid(path, 'must use YYYY-MM-DD')
  return result
}

function timestamp(value: unknown, path: string): string {
  const result = string(value, path)
  if (!UTC_TIMESTAMP.test(result) || Number.isNaN(Date.parse(result))) invalid(path, 'must be a UTC ISO-8601 timestamp')
  return result
}

function optionalPositiveInteger(value: unknown, path: string): number | undefined {
  return value === undefined ? undefined : integer(value, path, 1)
}

/** Construct the stable paper identity used by retry records and manifest status summaries. */
/**
 * Return the version-qualified identity used to correlate one paper across artifacts.
 * @param paper - Paper metadata containing its stable identifier and optional version.
 * @returns Bare arXiv identifier with a `vN` suffix when a version is present.
 */
export function arxivDigestPaperKey(paper: Pick<ArxivDigestEvidencePaper, 'arxivId' | 'version'>): string {
  return `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`
}

function paperKey(value: unknown, path: string): string {
  return string(value, path)
}

function run(value: unknown, path: string): ArxivDigestEvidenceRun {
  const item = record(value, path, ['runId', 'kind'], ['parentRunId', 'paperKeys'])
  const runId = validateArxivDigestRunId(string(item['runId'], `${path}.runId`))
  const kind = literal(item['kind'], `${path}.kind`, ['initial', 'failed-paper-rerun'] as const)
  if (kind === 'initial') {
    if ('parentRunId' in item || 'paperKeys' in item) invalid(path, 'initial run must not contain retry fields')
    return { runId, kind }
  }
  if (!('parentRunId' in item) || !('paperKeys' in item)) invalid(path, 'failed-paper-rerun requires parentRunId and paperKeys')
  const parentRunId = validateArxivDigestRunId(string(item['parentRunId'], `${path}.parentRunId`))
  if (parentRunId === runId) invalid(`${path}.parentRunId`, 'must differ from runId')
  if (!Array.isArray(item['paperKeys']) || item['paperKeys'].length === 0) invalid(`${path}.paperKeys`, 'must be a non-empty array')
  const paperKeys = item['paperKeys'].map((entry, index) => paperKey(entry, `${path}.paperKeys[${index}]`))
  if (new Set(paperKeys).size !== paperKeys.length) invalid(`${path}.paperKeys`, 'must not contain duplicates')
  return { runId, kind, parentRunId, paperKeys }
}

function dateRange(value: unknown, path: string): { readonly startDate: string; readonly endDate: string } {
  const item = record(value, path, ['startDate', 'endDate'])
  return { startDate: date(item['startDate'], `${path}.startDate`), endDate: date(item['endDate'], `${path}.endDate`) }
}

function query(value: unknown, path: string): ArxivDigestEvidenceQuery {
  const item = record(value, path, ['term', 'category', 'searchQuery', 'requestedAt', 'returnedCount'], ['dateRange', 'pageStart', 'pageSize', 'pageFull'])
  const range = item['dateRange'] === undefined ? undefined : dateRange(item['dateRange'], `${path}.dateRange`)
  const pageStart = item['pageStart'] === undefined ? undefined : integer(item['pageStart'], `${path}.pageStart`)
  const pageSize = item['pageSize'] === undefined ? undefined : integer(item['pageSize'], `${path}.pageSize`, 1)
  const pageFull = item['pageFull'] === undefined ? undefined : boolean(item['pageFull'], `${path}.pageFull`)
  return {
    term: string(item['term'], `${path}.term`),
    category: string(item['category'], `${path}.category`),
    searchQuery: string(item['searchQuery'], `${path}.searchQuery`),
    ...(range === undefined ? {} : { dateRange: range }),
    ...(pageStart === undefined ? {} : { pageStart }),
    ...(pageSize === undefined ? {} : { pageSize }),
    requestedAt: timestamp(item['requestedAt'], `${path}.requestedAt`),
    returnedCount: integer(item['returnedCount'], `${path}.returnedCount`),
    ...(pageFull === undefined ? {} : { pageFull }),
  }
}

function provenance(value: unknown, path: string): ArxivDigestPaperProvenance {
  const item = record(value, path, ['term', 'category', 'searchQuery'], ['dateRange', 'pageStart'])
  const range = item['dateRange'] === undefined ? undefined : dateRange(item['dateRange'], `${path}.dateRange`)
  const pageStart = item['pageStart'] === undefined ? undefined : integer(item['pageStart'], `${path}.pageStart`)
  return {
    term: string(item['term'], `${path}.term`),
    category: string(item['category'], `${path}.category`),
    searchQuery: string(item['searchQuery'], `${path}.searchQuery`),
    ...(range === undefined ? {} : { dateRange: range }),
    ...(pageStart === undefined ? {} : { pageStart }),
  }
}

function paper(value: unknown, path: string): ArxivDigestEvidencePaper {
  const item = record(value, path, [
    'arxivId', 'title', 'summary', 'authors', 'submittedAt', 'updatedAt', 'categories', 'absUrl', 'provenance',
  ], ['version', 'primaryCategory', 'pdfUrl'])
  const version = optionalPositiveInteger(item['version'], `${path}.version`)
  const primaryCategory = item['primaryCategory'] === undefined ? undefined : string(item['primaryCategory'], `${path}.primaryCategory`)
  const pdfUrl = item['pdfUrl'] === undefined ? undefined : string(item['pdfUrl'], `${path}.pdfUrl`)
  if (!Array.isArray(item['provenance'])) invalid(`${path}.provenance`, 'must be an array')
  return {
    arxivId: string(item['arxivId'], `${path}.arxivId`),
    ...(version === undefined ? {} : { version }),
    title: string(item['title'], `${path}.title`),
    summary: string(item['summary'], `${path}.summary`),
    authors: strings(item['authors'], `${path}.authors`),
    submittedAt: timestamp(item['submittedAt'], `${path}.submittedAt`),
    updatedAt: timestamp(item['updatedAt'], `${path}.updatedAt`),
    categories: strings(item['categories'], `${path}.categories`),
    ...(primaryCategory === undefined ? {} : { primaryCategory }),
    absUrl: string(item['absUrl'], `${path}.absUrl`),
    ...(pdfUrl === undefined ? {} : { pdfUrl }),
    provenance: item['provenance'].map((entry, index) => provenance(entry, `${path}.provenance[${index}]`)),
  }
}

function citation(value: unknown, path: string): ArxivDigestReviewCitation {
  const item = record(value, path, ['source', 'locator', 'supports'])
  return {
    source: literal(item['source'], `${path}.source`, ['abstract', 'source', 'external'] as const),
    locator: string(item['locator'], `${path}.locator`),
    supports: string(item['supports'], `${path}.supports`),
  }
}

function selectorCitation(value: unknown, path: string): ArxivDigestSelectorCitation {
  const item = record(value, path, ['source', 'locator', 'supports'])
  return {
    source: literal(item['source'], `${path}.source`, ['abstract'] as const),
    locator: string(item['locator'], `${path}.locator`),
    supports: string(item['supports'], `${path}.supports`),
  }
}

function selectorResult(value: unknown, path: string): ArxivDigestSelectorResult {
  const item = record(value, path, ['paperKey', 'decision', 'reason', 'citations'])
  if (!Array.isArray(item['citations'])) invalid(`${path}.citations`, 'must be an array')
  return {
    paperKey: paperKey(item['paperKey'], `${path}.paperKey`),
    decision: literal(item['decision'], `${path}.decision`, ['include', 'exclude', 'uncertain'] as const),
    reason: string(item['reason'], `${path}.reason`),
    citations: item['citations'].map((entry, index) => selectorCitation(entry, `${path}.citations[${index}]`)),
  }
}

function selector(value: unknown, path: string): ArxivDigestSelectorOutcome {
  const item = record(value, path, ['status', 'candidates', 'results', 'selectedPaperKeys', 'maxReviewPapers', 'reviewCapApplied'])
  const status = literal(item['status'], `${path}.status`, ['completed', 'inherited'] as const)
  if (!Array.isArray(item['candidates'])) invalid(`${path}.candidates`, 'must be an array')
  if (!Array.isArray(item['results'])) invalid(`${path}.results`, 'must be an array')
  if (!Array.isArray(item['selectedPaperKeys'])) invalid(`${path}.selectedPaperKeys`, 'must be an array')
  const candidates = item['candidates'].map((entry, index) => paper(entry, `${path}.candidates[${index}]`))
  const results = item['results'].map((entry, index) => selectorResult(entry, `${path}.results[${index}]`))
  const candidateKeys = candidates.map(arxivDigestPaperKey)
  if (new Set(candidateKeys).size !== candidateKeys.length) invalid(`${path}.candidates`, 'must not contain duplicate paper identities')
  if (results.length !== candidates.length) invalid(`${path}.results`, 'must contain one result per candidate')
  if (!results.every((result, index) => result.paperKey === candidateKeys[index])) invalid(`${path}.results`, 'must match candidates in order')
  const selectedPaperKeys = item['selectedPaperKeys'].map((entry, index) => paperKey(entry, `${path}.selectedPaperKeys[${index}]`))
  if (new Set(selectedPaperKeys).size !== selectedPaperKeys.length) invalid(`${path}.selectedPaperKeys`, 'must not contain duplicates')
  const candidateKeySet = new Set(candidateKeys)
  if (!selectedPaperKeys.every(key => candidateKeySet.has(key))) invalid(`${path}.selectedPaperKeys`, 'must reference candidates')
  const candidateByKey = new Map(candidates.map(candidate => [arxivDigestPaperKey(candidate), candidate]))
  const resultByKey = new Map(results.map(result => [result.paperKey, result]))
  for (const result of results) {
    const candidate = candidateByKey.get(result.paperKey)
    if (candidate === undefined) invalid(`${path}.results`, 'must reference candidates')
    if (result.citations.length === 0) invalid(`${path}.results`, 'each candidate must have at least one citation')
    for (const [index, selectorCitation] of result.citations.entries()) {
      if (selectorCitation.locator !== candidate.absUrl) invalid(`${path}.results[${results.indexOf(result)}].citations[${index}].locator`, 'must equal the candidate abstract URL')
    }
  }
  for (const key of selectedPaperKeys) {
    if (resultByKey.get(key)?.decision === 'exclude') invalid(`${path}.selectedPaperKeys`, 'must not contain excluded candidates')
  }
  const maxReviewPapers = integer(item['maxReviewPapers'], `${path}.maxReviewPapers`, 1)
  if (selectedPaperKeys.length > maxReviewPapers) invalid(`${path}.selectedPaperKeys`, 'must not exceed maxReviewPapers')
  const reviewCapApplied = boolean(item['reviewCapApplied'], `${path}.reviewCapApplied`)
  const eligibleKeys = results.filter(result => result.decision !== 'exclude').map(result => result.paperKey)
  if (reviewCapApplied !== (eligibleKeys.length > maxReviewPapers)) invalid(`${path}.reviewCapApplied`, 'must match the eligible candidate count')
  if (status === 'completed' && !reviewCapApplied
    && (selectedPaperKeys.length !== eligibleKeys.length || !eligibleKeys.every(key => selectedPaperKeys.includes(key)))) {
    invalid(`${path}.selectedPaperKeys`, 'must include every eligible candidate when the review cap is not applied')
  }
  return {
    status,
    candidates,
    results,
    selectedPaperKeys,
    maxReviewPapers,
    reviewCapApplied,
  }
}

function review(value: unknown, path: string): ArxivDigestPaperReview {
  const item = record(value, path, [
    'recommendation', 'relevance', 'summary', 'sourceStatus', 'evidenceStatus', 'evidenceNotes', 'caveats', 'citations',
  ])
  if (!Array.isArray(item['citations'])) invalid(`${path}.citations`, 'must be an array')
  return {
    recommendation: literal(item['recommendation'], `${path}.recommendation`, ['include', 'exclude', 'uncertain'] as const),
    relevance: string(item['relevance'], `${path}.relevance`),
    summary: string(item['summary'], `${path}.summary`),
    sourceStatus: literal(item['sourceStatus'], `${path}.sourceStatus`, ['checked', 'unavailable', 'not-checked'] as const),
    evidenceStatus: literal(item['evidenceStatus'], `${path}.evidenceStatus`, ['verified', 'not-found', 'incomplete', 'not-checked'] as const),
    evidenceNotes: strings(item['evidenceNotes'], `${path}.evidenceNotes`),
    caveats: strings(item['caveats'], `${path}.caveats`),
    citations: item['citations'].map((entry, index) => citation(entry, `${path}.citations[${index}]`)),
  }
}

function sourceFile(value: unknown, path: string): ArxivDigestSourceFileEvidence {
  const item = record(value, path, ['path', 'byteLength'])
  return { path: string(item['path'], `${path}.path`), byteLength: integer(item['byteLength'], `${path}.byteLength`) }
}

function sourceAttempt(value: unknown, path: string): ArxivDigestSourceAttempt {
  const base = record(value, path, ['state'], [
    'sourceUrl', 'format', 'compressedBytes', 'decompressedBytes', 'entriesSeen', 'retainedTextBytes', 'files', 'truncated',
    'errorCode', 'errorMessage',
  ])
  const state = literal(base['state'], `${path}.state`, ['retrieved', 'failed'] as const)
  if (state === 'failed') {
    const item = record(value, path, ['state', 'errorCode', 'errorMessage'])
    return { state, errorCode: string(item['errorCode'], `${path}.errorCode`), errorMessage: string(item['errorMessage'], `${path}.errorMessage`) }
  }
  const item = record(value, path, [
    'state', 'sourceUrl', 'format', 'compressedBytes', 'decompressedBytes', 'entriesSeen', 'retainedTextBytes', 'files', 'truncated',
  ])
  if (!Array.isArray(item['files'])) invalid(`${path}.files`, 'must be an array')
  return {
    state,
    sourceUrl: string(item['sourceUrl'], `${path}.sourceUrl`),
    format: literal(item['format'], `${path}.format`, ['gzip-tar', 'tar', 'gzip-text', 'plain-text'] as const),
    compressedBytes: integer(item['compressedBytes'], `${path}.compressedBytes`),
    decompressedBytes: integer(item['decompressedBytes'], `${path}.decompressedBytes`),
    entriesSeen: integer(item['entriesSeen'], `${path}.entriesSeen`),
    retainedTextBytes: integer(item['retainedTextBytes'], `${path}.retainedTextBytes`),
    files: item['files'].map((entry, index) => sourceFile(entry, `${path}.files[${index}]`)),
    truncated: boolean(item['truncated'], `${path}.truncated`),
  }
}

/**
 * Validate one standalone observed source-tool attempt.
 * @param value - Candidate attempt value at a tool-result boundary.
 * @returns The validated source attempt.
 */
export function parseArxivDigestSourceAttempt(value: unknown): ArxivDigestSourceAttempt {
  return sourceAttempt(value, '$')
}

function externalEvidence(value: unknown, path: string): ArxivDigestExternalEvidence {
  const base = record(value, path, ['kind', 'url', 'sourcePath', 'state'], [
    'finalUrl', 'statusCode', 'contentKind', 'bodyTruncated', 'releasePendingLanguage', 'errorCode', 'errorMessage',
  ])
  const kind = literal(base['kind'], `${path}.kind`, ['github', 'huggingface', 'gitcode', 'gitee'] as const)
  const url = string(base['url'], `${path}.url`)
  const sourcePath = string(base['sourcePath'], `${path}.sourcePath`)
  const state = literal(base['state'], `${path}.state`, ['fetched', 'failed'] as const)
  if (state === 'failed') {
    const item = record(value, path, ['kind', 'url', 'sourcePath', 'state', 'errorCode', 'errorMessage'])
    return {
      kind,
      url,
      sourcePath,
      state,
      errorCode: string(item['errorCode'], `${path}.errorCode`),
      errorMessage: string(item['errorMessage'], `${path}.errorMessage`),
    }
  }
  const item = record(value, path, [
    'kind', 'url', 'sourcePath', 'state', 'finalUrl', 'statusCode', 'contentKind', 'bodyTruncated', 'releasePendingLanguage',
  ])
  return {
    kind,
    url,
    sourcePath,
    state,
    finalUrl: string(item['finalUrl'], `${path}.finalUrl`),
    statusCode: integer(item['statusCode'], `${path}.statusCode`, 100),
    contentKind: literal(item['contentKind'], `${path}.contentKind`, ['html', 'text'] as const),
    bodyTruncated: boolean(item['bodyTruncated'], `${path}.bodyTruncated`),
    releasePendingLanguage: boolean(item['releasePendingLanguage'], `${path}.releasePendingLanguage`),
  }
}

function evidenceAttempt(value: unknown, path: string): ArxivDigestEvidenceAttempt {
  const base = record(value, path, ['state'], ['sourceUrl', 'evidence', 'truncated', 'errorCode', 'errorMessage'])
  const state = literal(base['state'], `${path}.state`, ['completed', 'failed'] as const)
  if (state === 'failed') {
    const item = record(value, path, ['state', 'errorCode', 'errorMessage'])
    return { state, errorCode: string(item['errorCode'], `${path}.errorCode`), errorMessage: string(item['errorMessage'], `${path}.errorMessage`) }
  }
  const item = record(value, path, ['state', 'sourceUrl', 'evidence', 'truncated'])
  if (!Array.isArray(item['evidence'])) invalid(`${path}.evidence`, 'must be an array')
  return {
    state,
    sourceUrl: string(item['sourceUrl'], `${path}.sourceUrl`),
    evidence: item['evidence'].map((entry, index) => externalEvidence(entry, `${path}.evidence[${index}]`)),
    truncated: boolean(item['truncated'], `${path}.truncated`),
  }
}

/**
 * Validate one standalone observed external-evidence tool attempt.
 * @param value - Candidate attempt value at a tool-result boundary.
 * @returns The validated external-evidence attempt.
 */
export function parseArxivDigestEvidenceAttempt(value: unknown): ArxivDigestEvidenceAttempt {
  return evidenceAttempt(value, '$')
}

function paperItem(value: unknown, path: string): ArxivDigestEvidencePaperItem {
  const base = record(value, path, ['paper', 'status', 'sourceAttempts', 'evidenceAttempts'], ['review'])
  const status = literal(base['status'], `${path}.status`, ['completed', 'failed'] as const)
  if (!Array.isArray(base['sourceAttempts'])) invalid(`${path}.sourceAttempts`, 'must be an array')
  if (!Array.isArray(base['evidenceAttempts'])) invalid(`${path}.evidenceAttempts`, 'must be an array')
  const shared = {
    paper: paper(base['paper'], `${path}.paper`),
    sourceAttempts: base['sourceAttempts'].map((entry, index) => sourceAttempt(entry, `${path}.sourceAttempts[${index}]`)),
    evidenceAttempts: base['evidenceAttempts'].map((entry, index) => evidenceAttempt(entry, `${path}.evidenceAttempts[${index}]`)),
  }
  if (status === 'failed') {
    if ('review' in base) invalid(path, 'failed paper must not contain review')
    return { paper: shared.paper, status, sourceAttempts: shared.sourceAttempts, evidenceAttempts: shared.evidenceAttempts }
  }
  if (!('review' in base)) invalid(`${path}.review`, 'is required for a completed paper')
  return {
    paper: shared.paper,
    status,
    review: review(base['review'], `${path}.review`),
    sourceAttempts: shared.sourceAttempts,
    evidenceAttempts: shared.evidenceAttempts,
  }
}

function normalize(value: unknown): ArxivDigestEvidenceV3 {
  const root = record(value, '$', ['schema', 'version', 'generatedAt', 'run', 'request', 'discovery', 'selector', 'papers', 'p5', 'revisions', 'report'])
  if (root['schema'] !== ARXIV_DIGEST_EVIDENCE_SCHEMA) invalid('$.schema', `must equal ${ARXIV_DIGEST_EVIDENCE_SCHEMA}`)
  if (root['version'] !== ARXIV_DIGEST_EVIDENCE_VERSION) invalid('$.version', `unsupported version ${String(root['version'])}`)

  const request = record(root['request'], '$.request', ['dateRange', 'queries', 'categories'])
  const range = record(request['dateRange'], '$.request.dateRange', ['startDate', 'endDate'])
  const discovery = record(root['discovery'], '$.discovery', [
    'queries', 'discoveredPapers', 'selectedPapers', 'agentsStarted', 'truncated',
  ], ['truncationReasons'])
  if (!Array.isArray(discovery['queries'])) invalid('$.discovery.queries', 'must be an array')
  const truncationReasons = discovery['truncationReasons']
  if (truncationReasons !== undefined && !Array.isArray(truncationReasons)) invalid('$.discovery.truncationReasons', 'must be an array')
  if (!Array.isArray(root['papers'])) invalid('$.papers', 'must be an array')
  const revisions = record(root['revisions'], '$.revisions', ['extractor', 'reviewPrompt', 'reportRenderer'])
  const report = record(root['report'], '$.report', ['markdownSha256'])
  const markdownSha256 = report['markdownSha256']
  if (markdownSha256 !== null && (typeof markdownSha256 !== 'string' || !SHA256.test(markdownSha256))) {
    invalid('$.report.markdownSha256', 'must be null or a lowercase SHA-256 hex digest')
  }

  const execution = run(root['run'], '$.run')
  const selectorOutcome = selector(root['selector'], '$.selector')
  const paperItems = root['papers'].map((item, index) => paperItem(item, `$.papers[${index}]`))
  const paperKeys = paperItems.map(item => arxivDigestPaperKey(item.paper))
  const p5 = parseArxivDigestP5Evidence(root['p5'], new Map(paperItems.map(item => [arxivDigestPaperKey(item.paper), item.paper.title])))
  if (new Set(paperKeys).size !== paperKeys.length) invalid('$.papers', 'must not contain duplicate paper identities')
  const selectedPapers = integer(discovery['selectedPapers'], '$.discovery.selectedPapers')
  if (selectedPapers !== paperItems.length) invalid('$.discovery.selectedPapers', 'must equal papers.length')
  if (execution.kind === 'failed-paper-rerun') {
    if (execution.paperKeys.length !== paperKeys.length || !execution.paperKeys.every((key, index) => key === paperKeys[index])) {
      invalid('$.run.paperKeys', 'must match papers in order')
    }
  }

  return {
    schema: ARXIV_DIGEST_EVIDENCE_SCHEMA,
    version: ARXIV_DIGEST_EVIDENCE_VERSION,
    generatedAt: timestamp(root['generatedAt'], '$.generatedAt'),
    run: execution,
    request: {
      dateRange: {
        startDate: date(range['startDate'], '$.request.dateRange.startDate'),
        endDate: date(range['endDate'], '$.request.dateRange.endDate'),
      },
      queries: strings(request['queries'], '$.request.queries'),
      categories: strings(request['categories'], '$.request.categories'),
    },
    discovery: {
      queries: discovery['queries'].map((item, index) => query(item, `$.discovery.queries[${index}]`)),
      ...(truncationReasons === undefined ? {} : {
        truncationReasons: truncationReasons.map((item, index) => literal(item, `$.discovery.truncationReasons[${index}]`, [
          'max-pages-per-query', 'max-requests-per-discovery', 'max-results-per-discovery', 'minimum-date-range',
        ] as const)),
      }),
      discoveredPapers: integer(discovery['discoveredPapers'], '$.discovery.discoveredPapers'),
      selectedPapers,
      agentsStarted: integer(discovery['agentsStarted'], '$.discovery.agentsStarted'),
      truncated: boolean(discovery['truncated'], '$.discovery.truncated'),
    },
    selector: selectorOutcome,
    papers: paperItems,
    p5,
    revisions: {
      extractor: string(revisions['extractor'], '$.revisions.extractor'),
      reviewPrompt: string(revisions['reviewPrompt'], '$.revisions.reviewPrompt'),
      reportRenderer: string(revisions['reportRenderer'], '$.revisions.reportRenderer'),
    },
    report: { markdownSha256 },
  }
}

/**
 * Parse and validate one v3 durable evidence document.
 * @param text - Complete JSON document text.
 * @returns A canonical in-memory v3 document.
 */
export function parseArxivDigestEvidence(text: string): ArxivDigestEvidenceV3 {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error('invalid arXiv digest evidence: document is not valid JSON', { cause: error })
  }
  return normalize(value)
}

/**
 * Validate and serialize one v3 evidence document with fixed field order and a trailing newline.
 * @param evidence - Candidate v1 evidence document.
 * @returns Canonical pretty-printed JSON text.
 */
export function serializeArxivDigestEvidence(evidence: ArxivDigestEvidenceV3): string {
  return `${JSON.stringify(normalize(evidence), null, 2)}\n`
}
