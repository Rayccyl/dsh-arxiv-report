/** P5 evidence records, release-status inputs, and quality-input serialization.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/quality
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ArxivDigestEvidencePaper, ArxivDigestEvidenceV3, ArxivDigestEvidencePaperItem } from './artifact.ts'
import type { ArxivDigestRunId } from './run.ts'

/** Stable P5 quality-input artifact schema identifier. */
export const ARXIV_DIGEST_QUALITY_INPUT_SCHEMA = 'dsh.arxiv-digest.quality-input'
/** Current P5 quality-input artifact format version. */
export const ARXIV_DIGEST_QUALITY_INPUT_VERSION = 1

/** Branded identifier for one persisted evidence observation. */
export type ArxivDigestEvidenceId = Branded<'ArxivDigestEvidenceId'>

/** Supported evidence source classes in the P5 artifact. */
export type ArxivDigestEvidenceSourceType =
  | 'arxiv'
  | 'project-page'
  | 'github'
  | 'gitcode'
  | 'gitee'
  | 'huggingface'
  | 'tex'

/** Normalized result of observing one supported release asset. */
export type ArxivDigestAssetStatus =
  | 'substantive'
  | 'placeholder'
  | 'releasePending'
  | 'notFound'
  | 'unknown'

/** Asset fields whose evidence is tracked independently. */
export type ArxivDigestAssetField = 'code' | 'data' | 'weights' | 'projectUrl'

/** One bounded, replayable observation from a source. */
export interface ArxivDigestEvidenceRecord {
  /** Stable identifier for this observation within one run. */
  readonly evidenceId: ArxivDigestEvidenceId
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Supported observation kind, such as `release-link` or `tex-locator`. */
  readonly kind: string
  /** Source class used for the observation. */
  readonly sourceType: ArxivDigestEvidenceSourceType
  /** URL or run-relative source path. */
  readonly source: string
  /** Optional file, section, line, README region, or API locator. */
  readonly locator?: string
  /** Short observation summary; not a model-generated fact assertion. */
  readonly summary: string
  /** UTC time at which the observation was recorded. */
  readonly observedAt: string
  /** SHA-256 of retained source content when available. */
  readonly contentSha256?: string
  /** Observation outcome. */
  readonly status: 'confirmed' | 'conflicting' | 'unknown' | 'notFound' | 'unsupported' | 'failed' | 'truncated'
}

/** Independent normalized status for one paper asset field. */
export interface ArxivDigestAssetObservation {
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Asset field represented by this observation. */
  readonly field: ArxivDigestAssetField
  /** Normalized status for the field. */
  readonly status: ArxivDigestAssetStatus
  /** Evidence observations supporting or explaining the status. */
  readonly evidenceIds: readonly ArxivDigestEvidenceId[]
  /** Short status explanation. */
  readonly summary: string
}

/** P5 source-analysis summary used by a future quality policy. */
export interface ArxivDigestImplementationCardSummary {
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Paper type used to select applicable fields. */
  readonly paperType: 'work' | 'survey' | 'dataset' | 'benchmark' | 'resource' | 'release-pending' | 'unknown'
  /** A–G implementation-card fields that were actually observed. */
  readonly fields: Readonly<Record<string, string>>
  /** Locators back each populated field. */
  readonly locators: Readonly<Record<string, string>>
  /** Whether source analysis completed for this paper. */
  readonly status: 'completed' | 'failed' | 'not-available'
  /** Failure or truncation diagnostic when analysis was incomplete. */
  readonly diagnostic?: string
}

/** A P5 input record that a later P6 clarification workflow may ask about. */
export interface ArxivDigestClarificationCandidate {
  /** Version-qualified arXiv paper identity. */
  readonly paperId: string
  /** Paper title copied from the canonical evidence metadata. */
  readonly title: string
  /** Fixed asset field; this is not a free-form question. */
  readonly field: ArxivDigestAssetField
  /** Short evidence summary for a fixed future clarification template. */
  readonly evidenceSummary: string
}

/** P5-only additions attached to the canonical evidence document. */
export interface ArxivDigestP5Evidence {
  /** Versioned P5 evidence observations. */
  readonly evidenceRecords: readonly ArxivDigestEvidenceRecord[]
  /** Independent release status per supported asset field. */
  readonly assets: readonly ArxivDigestAssetObservation[]
  /** TeX/source-analysis summaries, when available. */
  readonly implementationCards: readonly ArxivDigestImplementationCardSummary[]
  /** Candidate gaps for a future clarification workflow. */
  readonly clarificationCandidates: readonly ArxivDigestClarificationCandidate[]
}

/** Stable machine-readable input for a future quality policy. */
export interface ArxivDigestQualityInputV1 {
  /** Stable artifact schema identifier. */
  readonly schema: typeof ARXIV_DIGEST_QUALITY_INPUT_SCHEMA
  /** Exact artifact format version. */
  readonly version: typeof ARXIV_DIGEST_QUALITY_INPUT_VERSION
  /** UTC time at which this projection was assembled. */
  readonly generatedAt: string
  /** Digest run identity. */
  readonly runId: ArxivDigestRunId
  /** Inclusive UTC request range. */
  readonly dateRange: { readonly startDate: string; readonly endDate: string }
  /** Search criteria retained for policy context. */
  readonly queries: readonly string[]
  /** Category criteria retained for policy context. */
  readonly categories: readonly string[]
  /** Canonical paper metadata and existing review output. */
  readonly papers: readonly ArxivDigestQualityPaper[]
  /** P5 evidence observations. */
  readonly evidenceRecords: readonly ArxivDigestEvidenceRecord[]
  /** Independent asset status records. */
  readonly assets: readonly ArxivDigestAssetObservation[]
  /** Source-analysis summaries. */
  readonly implementationCards: readonly ArxivDigestImplementationCardSummary[]
  /** Future P6 input candidates; no case is created here. */
  readonly clarificationCandidates: readonly ArxivDigestClarificationCandidate[]
}

/** One paper projection in quality-input.json. */
export interface ArxivDigestQualityPaper {
  /** Canonical paper metadata. */
  readonly paper: ArxivDigestEvidencePaper
  /** Existing review classification, if review completed. */
  readonly review?: {
    readonly recommendation: 'include' | 'exclude' | 'uncertain'
    readonly summary: string
    readonly relevance: string
    readonly sourceStatus: 'checked' | 'unavailable' | 'not-checked'
    readonly evidenceStatus: 'verified' | 'not-found' | 'incomplete' | 'not-checked'
    readonly caveats: readonly string[]
  }
  /** Whether the per-paper review itself failed. */
  readonly status: 'completed' | 'failed'
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const SHA256 = /^[0-9a-f]{64}$/
const PAPER_ID = /^[^\s/]+(?:v\d+)?$/

function invalid(path: string, message: string): never {
  throw new Error(`invalid arXiv digest quality input at ${path}: ${message}`)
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

function optionalNonEmpty(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined
  return nonEmpty(value, path)
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array')
  return value.map((item, index) => nonEmpty(item, `${path}[${index}]`))
}

function date(value: unknown, path: string): string {
  const result = nonEmpty(value, path)
  if (!DATE.test(result)) invalid(path, 'must be YYYY-MM-DD')
  return result
}

function timestamp(value: unknown, path: string): string {
  const result = nonEmpty(value, path)
  if (!UTC_TIMESTAMP.test(result) || Number.isNaN(Date.parse(result))) invalid(path, 'must be an ISO UTC timestamp')
  return result
}

function literal<const Values extends readonly string[]>(value: unknown, path: string, values: Values): Values[number] {
  if (typeof value !== 'string' || !values.includes(value)) invalid(path, `must be one of ${values.join(', ')}`)
  return value as Values[number]
}

function paperId(value: unknown, path: string): string {
  const result = nonEmpty(value, path)
  if (!PAPER_ID.test(result)) invalid(path, 'must be a version-qualified paper id')
  return result
}

function sha256(value: unknown, path: string): string {
  const result = nonEmpty(value, path)
  if (!SHA256.test(result)) invalid(path, 'must be a lowercase SHA-256')
  return result
}

function evidenceId(value: unknown, path: string): ArxivDigestEvidenceId {
  return nonEmpty(value, path) as ArxivDigestEvidenceId
}

function evidenceRecord(value: unknown, path: string): ArxivDigestEvidenceRecord {
  const item = record(value, path, ['evidenceId', 'paperId', 'kind', 'sourceType', 'source', 'summary', 'observedAt', 'status'], ['locator', 'contentSha256'])
  const contentSha256 = item['contentSha256'] === undefined ? undefined : sha256(item['contentSha256'], `${path}.contentSha256`)
  return {
    evidenceId: evidenceId(item['evidenceId'], `${path}.evidenceId`),
    paperId: paperId(item['paperId'], `${path}.paperId`),
    kind: nonEmpty(item['kind'], `${path}.kind`),
    sourceType: literal(item['sourceType'], `${path}.sourceType`, ['arxiv', 'project-page', 'github', 'gitcode', 'gitee', 'huggingface', 'tex'] as const),
    source: nonEmpty(item['source'], `${path}.source`),
    ...(item['locator'] === undefined ? {} : { locator: nonEmpty(item['locator'], `${path}.locator`) }),
    summary: nonEmpty(item['summary'], `${path}.summary`),
    observedAt: timestamp(item['observedAt'], `${path}.observedAt`),
    ...(contentSha256 === undefined ? {} : { contentSha256 }),
    status: literal(item['status'], `${path}.status`, ['confirmed', 'conflicting', 'unknown', 'notFound', 'unsupported', 'failed', 'truncated'] as const),
  }
}

function asset(value: unknown, path: string): ArxivDigestAssetObservation {
  const item = record(value, path, ['paperId', 'field', 'status', 'evidenceIds', 'summary'])
  const evidenceIds = strings(item['evidenceIds'], `${path}.evidenceIds`).map((entry, index) => evidenceId(entry, `${path}.evidenceIds[${index}]`))
  return {
    paperId: paperId(item['paperId'], `${path}.paperId`),
    field: literal(item['field'], `${path}.field`, ['code', 'data', 'weights', 'projectUrl'] as const),
    status: literal(item['status'], `${path}.status`, ['substantive', 'placeholder', 'releasePending', 'notFound', 'unknown'] as const),
    evidenceIds,
    summary: nonEmpty(item['summary'], `${path}.summary`),
  }
}

function implementationCard(value: unknown, path: string): ArxivDigestImplementationCardSummary {
  const item = record(value, path, ['paperId', 'paperType', 'fields', 'locators', 'status'], ['diagnostic'])
  const fields = stringMap(item['fields'], `${path}.fields`)
  const locators = stringMap(item['locators'], `${path}.locators`)
  const diagnostic = optionalNonEmpty(item['diagnostic'], `${path}.diagnostic`)
  return {
    paperId: paperId(item['paperId'], `${path}.paperId`),
    paperType: literal(item['paperType'], `${path}.paperType`, ['work', 'survey', 'dataset', 'benchmark', 'resource', 'release-pending', 'unknown'] as const),
    fields,
    locators,
    status: literal(item['status'], `${path}.status`, ['completed', 'failed', 'not-available'] as const),
    ...(diagnostic === undefined ? {} : { diagnostic }),
  }
}

function stringMap(value: unknown, path: string): Readonly<Record<string, string>> {
  const item = record(value, path, [])
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(item)) result[nonEmpty(key, `${path} key`)] = nonEmpty(entry, `${path}.${key}`)
  return result
}

function candidate(value: unknown, path: string): ArxivDigestClarificationCandidate {
  const item = record(value, path, ['paperId', 'title', 'field', 'evidenceSummary'])
  return {
    paperId: paperId(item['paperId'], `${path}.paperId`),
    title: nonEmpty(item['title'], `${path}.title`),
    field: literal(item['field'], `${path}.field`, ['code', 'data', 'weights', 'projectUrl'] as const),
    evidenceSummary: nonEmpty(item['evidenceSummary'], `${path}.evidenceSummary`),
  }
}

function paper(value: unknown, path: string): ArxivDigestQualityPaper {
  const item = record(value, path, ['paper', 'status'], ['review'])
  const paperValue = item['paper']
  if (typeof paperValue !== 'object' || paperValue === null || Array.isArray(paperValue)) invalid(`${path}.paper`, 'must be canonical paper metadata')
  const canonical = paperValue as ArxivDigestEvidencePaper
  if (typeof canonical.arxivId !== 'string' || typeof canonical.title !== 'string') invalid(`${path}.paper`, 'must contain canonical paper metadata')
  const reviewValue = item['review']
  if (reviewValue === undefined) return { paper: canonical, status: literal(item['status'], `${path}.status`, ['completed', 'failed'] as const) }
  const reviewItem = record(reviewValue, `${path}.review`, ['recommendation', 'summary', 'relevance', 'sourceStatus', 'evidenceStatus', 'caveats'])
  return {
    paper: canonical,
    status: literal(item['status'], `${path}.status`, ['completed', 'failed'] as const),
    review: {
      recommendation: literal(reviewItem['recommendation'], `${path}.review.recommendation`, ['include', 'exclude', 'uncertain'] as const),
      summary: nonEmpty(reviewItem['summary'], `${path}.review.summary`),
      relevance: nonEmpty(reviewItem['relevance'], `${path}.review.relevance`),
      sourceStatus: literal(reviewItem['sourceStatus'], `${path}.review.sourceStatus`, ['checked', 'unavailable', 'not-checked'] as const),
      evidenceStatus: literal(reviewItem['evidenceStatus'], `${path}.review.evidenceStatus`, ['verified', 'not-found', 'incomplete', 'not-checked'] as const),
      caveats: strings(reviewItem['caveats'], `${path}.review.caveats`),
    },
  }
}

/**
 * Parse and validate a P5 quality-input artifact.
 * @param text - UTF-8 JSON text.
 * @returns Validated quality input.
 */
export function parseArxivDigestQualityInput(text: string): ArxivDigestQualityInputV1 {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`invalid arXiv digest quality input JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const item = record(value, '$', ['schema', 'version', 'generatedAt', 'runId', 'dateRange', 'queries', 'categories', 'papers', 'evidenceRecords', 'assets', 'implementationCards', 'clarificationCandidates'])
  if (item['schema'] !== ARXIV_DIGEST_QUALITY_INPUT_SCHEMA) invalid('$.schema', `must equal ${ARXIV_DIGEST_QUALITY_INPUT_SCHEMA}`)
  if (item['version'] !== ARXIV_DIGEST_QUALITY_INPUT_VERSION) invalid('$.version', `unsupported version ${String(item['version'])}`)
  const range = record(item['dateRange'], '$.dateRange', ['startDate', 'endDate'])
  if (!Array.isArray(item['papers'])) invalid('$.papers', 'must be an array')
  const parsedPapers = item['papers'].map((entry, index) => paper(entry, `$.papers[${index}]`))
  const paperTitles = new Map<string, string>()
  for (const [index, entry] of parsedPapers.entries()) {
    const key = `${entry.paper.arxivId}${entry.paper.version === undefined ? '' : `v${entry.paper.version}`}`
    if (paperTitles.has(key)) invalid(`$.papers[${index}].paper`, 'must not duplicate a paper identity')
    paperTitles.set(key, entry.paper.title)
  }
  const p5 = parseArxivDigestP5Evidence({
    evidenceRecords: item['evidenceRecords'],
    assets: item['assets'],
    implementationCards: item['implementationCards'],
    clarificationCandidates: item['clarificationCandidates'],
  }, paperTitles)
  return {
    schema: ARXIV_DIGEST_QUALITY_INPUT_SCHEMA,
    version: ARXIV_DIGEST_QUALITY_INPUT_VERSION,
    generatedAt: timestamp(item['generatedAt'], '$.generatedAt'),
    runId: nonEmpty(item['runId'], '$.runId') as ArxivDigestRunId,
    dateRange: { startDate: date(range['startDate'], '$.dateRange.startDate'), endDate: date(range['endDate'], '$.dateRange.endDate') },
    queries: strings(item['queries'], '$.queries'),
    categories: strings(item['categories'], '$.categories'),
    papers: parsedPapers,
    evidenceRecords: p5.evidenceRecords,
    assets: p5.assets,
    implementationCards: p5.implementationCards,
    clarificationCandidates: p5.clarificationCandidates,
  }
}

/**
 * Serialize a quality-input artifact with stable property order and one trailing newline.
 * @param input - Validated quality input.
 * @returns Stable UTF-8 JSON text.
 */
export function serializeArxivDigestQualityInput(input: ArxivDigestQualityInputV1): string {
  return `${JSON.stringify(input, null, 2)}\n`
}

/**
 * Create an empty P5 state for a newly introduced artifact pipeline.
 * @returns Empty P5 state with no quality conclusion.
 */
export function createEmptyArxivDigestP5Evidence(): ArxivDigestP5Evidence {
  return { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] }
}

/**
 * Create one independent unknown asset status for every P5-supported field and paper.
 * @param papers - Included paper identities and titles.
 * @returns P5 evidence state before deeper observation.
 */
export function createInitialArxivDigestP5Evidence(papers: readonly Pick<ArxivDigestEvidencePaper, 'arxivId' | 'version' | 'title'>[]): ArxivDigestP5Evidence {
  return {
    evidenceRecords: [],
    assets: papers.flatMap((paper) => {
      const paperId = `${paper.arxivId}${paper.version === undefined ? '' : `v${paper.version}`}`
      return (['code', 'data', 'weights', 'projectUrl'] as const).map(field => ({
        paperId,
        field,
        status: 'unknown' as const,
        evidenceIds: [],
        summary: 'No P5 observation was recorded for this asset.',
      }))
    }),
    implementationCards: [],
    clarificationCandidates: [],
  }
}

/**
 * Parse P5 evidence additions and check their internal references and paper ownership.
 * @param value - Candidate P5 evidence value.
 * @param papers - Included papers keyed by version-qualified paper id.
 * @returns Validated P5 evidence additions.
 */
export function parseArxivDigestP5Evidence(value: unknown, papers: ReadonlyMap<string, string>): ArxivDigestP5Evidence {
  const item = record(value, '$.p5', ['evidenceRecords', 'assets', 'implementationCards', 'clarificationCandidates'])
  const evidenceRecordsValue = item['evidenceRecords']
  const assetsValue = item['assets']
  const implementationCardsValue = item['implementationCards']
  const clarificationCandidatesValue = item['clarificationCandidates']
  if (!Array.isArray(evidenceRecordsValue)) invalid('$.p5.evidenceRecords', 'must be an array')
  if (!Array.isArray(assetsValue)) invalid('$.p5.assets', 'must be an array')
  if (!Array.isArray(implementationCardsValue)) invalid('$.p5.implementationCards', 'must be an array')
  if (!Array.isArray(clarificationCandidatesValue)) invalid('$.p5.clarificationCandidates', 'must be an array')
  const evidenceRecords = evidenceRecordsValue.map((entry: unknown, index: number) => evidenceRecord(entry, `$.p5.evidenceRecords[${index}]`))
  const ids = new Set<string>()
  for (const [index, entry] of evidenceRecords.entries()) {
    if (ids.has(entry.evidenceId)) invalid(`$.p5.evidenceRecords[${index}].evidenceId`, 'must be unique')
    if (!papers.has(entry.paperId)) invalid(`$.p5.evidenceRecords[${index}].paperId`, 'must reference an included paper')
    ids.add(entry.evidenceId)
  }
  const assets = assetsValue.map((entry: unknown, index: number) => asset(entry, `$.p5.assets[${index}]`))
  const assetKeys = new Set<string>()
  for (const [index, entry] of assets.entries()) {
    if (!papers.has(entry.paperId)) invalid(`$.p5.assets[${index}].paperId`, 'must reference an included paper')
    if (entry.evidenceIds.some((id: ArxivDigestEvidenceId) => !ids.has(id))) invalid(`$.p5.assets[${index}].evidenceIds`, 'must reference evidenceRecords')
    const key = `${entry.paperId}:${entry.field}`
    if (assetKeys.has(key)) invalid(`$.p5.assets[${index}]`, 'must not duplicate a paper asset field')
    assetKeys.add(key)
  }
  const implementationCards = implementationCardsValue.map((entry: unknown, index: number) => implementationCard(entry, `$.p5.implementationCards[${index}]`))
  const implementationIds = new Set<string>()
  for (const [index, entry] of implementationCards.entries()) {
    if (!papers.has(entry.paperId)) invalid(`$.p5.implementationCards[${index}].paperId`, 'must reference an included paper')
    if (implementationIds.has(entry.paperId)) invalid(`$.p5.implementationCards[${index}].paperId`, 'must be unique')
    implementationIds.add(entry.paperId)
  }
  const clarificationCandidates = clarificationCandidatesValue.map((entry: unknown, index: number) => candidate(entry, `$.p5.clarificationCandidates[${index}]`))
  const candidateKeys = new Set<string>()
  for (const [index, entry] of clarificationCandidates.entries()) {
    const title = papers.get(entry.paperId)
    if (title === undefined) invalid(`$.p5.clarificationCandidates[${index}].paperId`, 'must reference an included paper')
    if (entry.title !== title) invalid(`$.p5.clarificationCandidates[${index}].title`, 'must equal canonical paper title')
    const key = `${entry.paperId}:${entry.field}`
    if (candidateKeys.has(key)) invalid(`$.p5.clarificationCandidates[${index}]`, 'must not duplicate a paper asset field')
    candidateKeys.add(key)
  }
  return { evidenceRecords, assets, implementationCards, clarificationCandidates }
}

/**
 * Project existing digest evidence into future-policy input without assigning a quality score.
 * @param evidence - Existing canonical digest evidence.
 * @returns Stable quality-input projection.
 */
export function buildArxivDigestQualityInput(evidence: ArxivDigestEvidenceV3): ArxivDigestQualityInputV1 {
  return {
    schema: ARXIV_DIGEST_QUALITY_INPUT_SCHEMA,
    version: ARXIV_DIGEST_QUALITY_INPUT_VERSION,
    generatedAt: evidence.generatedAt,
    runId: evidence.run.runId,
    dateRange: { ...evidence.request.dateRange },
    queries: [...evidence.request.queries],
    categories: [...evidence.request.categories],
    papers: evidence.papers.map(toQualityPaper),
    evidenceRecords: [...evidence.p5.evidenceRecords],
    assets: [...evidence.p5.assets],
    implementationCards: [...evidence.p5.implementationCards],
    clarificationCandidates: [...evidence.p5.clarificationCandidates],
  }
}

function toQualityPaper(item: ArxivDigestEvidencePaperItem): ArxivDigestQualityPaper {
  if (item.status === 'failed') return { paper: item.paper, status: 'failed' }
  return {
    paper: item.paper,
    status: 'completed',
    review: {
      recommendation: item.review.recommendation,
      summary: item.review.summary,
      relevance: item.review.relevance,
      sourceStatus: item.review.sourceStatus,
      evidenceStatus: item.review.evidenceStatus,
      caveats: [...item.review.caveats],
    },
  }
}
