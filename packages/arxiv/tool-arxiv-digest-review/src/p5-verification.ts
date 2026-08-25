/** Bounded P5-B verification of supported release pages through `ctx.web`.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/p5-verification
 */

import { createHash } from 'node:crypto'
import type { ArxivSourceFile, ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import { extractExternalEvidenceCandidates } from '@deepseek-ai/dsh-tool-arxiv-digest'
import type { ExternalEvidenceCandidate, ExternalEvidenceKind, ExternalEvidenceLink } from '@deepseek-ai/dsh-tool-arxiv-digest'
import type { WebRuntime } from '@deepseek-ai/dsh-web'
import type {
  ArxivDigestAssetField,
  ArxivDigestAssetObservation,
  ArxivDigestAssetStatus,
  ArxivDigestEvidenceId,
  ArxivDigestEvidenceRecord,
  ArxivDigestEvidenceSourceType,
} from './quality.ts'
import { arxivDigestPaperKey, type ArxivDigestEvidencePaper } from './artifact.ts'

const ASSET_FIELDS: readonly ArxivDigestAssetField[] = ['code', 'data', 'weights', 'projectUrl']
const RELEASE_PENDING = new RegExp(
  String.raw`\b(?:coming soon|(?:code (?:will be|is planned to be)|to be) released|release plan|will release (?:the )?(?:code|data|model|weights?))\b`,
  'i',
)
const README = /\bREADME(?:\.md)?\b/i
const SUBSTANTIVE_CODE = new RegExp(
  String.raw`(?:^|[\s/"'>])(?:src|lib|scripts|examples|tests|package\.json|pyproject\.toml|requirements\.txt|setup\.py|cargo\.toml|go\.mod)(?:$|[\s/"'<])`,
  'im',
)
const SUBSTANTIVE_HUGGING_FACE = /\b(?:safetensors|pytorch_model|model\.safetensors|dataset viewer|parquet|jsonl|download files?)\b/i

interface AssetClaim {
  readonly field: ArxivDigestAssetField
  readonly status: ArxivDigestAssetStatus
  readonly evidenceId: ArxivDigestEvidenceId
}

/** One P5-B result for a paper whose source archive was retrieved. */
export interface ArxivDigestP5SourceVerification {
  /** Raw, bounded observations in deterministic retrieval order. */
  readonly evidenceRecords: readonly ArxivDigestEvidenceRecord[]
  /** Normalized independent release states supported by the observations. */
  readonly assets: readonly ArxivDigestAssetObservation[]
}

/**
 * Record a failed source retrieval without turning a single-paper failure into a digest failure.
 * @param paper - Canonical paper metadata for the failed retrieval.
 * @param observedAt - UTC time shared by this digest run.
 * @param error - Provider failure to retain as bounded diagnostic text.
 * @returns One failure record and four independently unknown assets.
 */
export function createArxivDigestP5SourceFailure(
  paper: ArxivDigestEvidencePaper,
  observedAt: string,
  error: unknown,
): ArxivDigestP5SourceVerification {
  const paperId = arxivDigestPaperKey(paper)
  const evidenceId = evidenceIdFor(paperId, 0)
  const detail = errorDetail(error, 'ARXIV_SOURCE_FAILURE')
  const record: ArxivDigestEvidenceRecord = {
    evidenceId,
    paperId,
    kind: 'source-retrieval',
    sourceType: 'arxiv',
    source: paper.absUrl,
    summary: `Source retrieval failed (${detail.code}): ${detail.message}`,
    observedAt,
    status: 'failed',
  }
  return { evidenceRecords: [record], assets: unknownAssets(paperId, [evidenceId], 'Source retrieval failed; supported release pages were not inspected.') }
}

/**
 * Inspect direct source links and one supported project-page hop through the configured Web capability.
 * The caller owns source retrieval; provider response size and timeout limits remain owned by `ctx.web`.
 * @param web - Existing selected Web capability.
 * @param paper - Canonical paper metadata that owns every emitted record.
 * @param source - Official bounded arXiv source result.
 * @param maxLinks - Maximum unique source or discovered supported links inspected for one paper.
 * @param observedAt - UTC time shared by this digest run.
 * @param signal - Cancellation signal forwarded unchanged to source-page fetches.
 * @returns Raw observations and normalized code, data, weights, and project URL states.
 */
export async function verifyArxivDigestP5Source(
  web: Pick<WebRuntime, 'fetch'>,
  paper: ArxivDigestEvidencePaper,
  source: ArxivSourceResult,
  maxLinks: number,
  observedAt: string,
  signal?: AbortSignal,
): Promise<ArxivDigestP5SourceVerification> {
  const paperId = arxivDigestPaperKey(paper)
  const records: ArxivDigestEvidenceRecord[] = []
  const claims: AssetClaim[] = []
  let nextEvidence = 0
  const addRecord = (value: Omit<ArxivDigestEvidenceRecord, 'evidenceId' | 'paperId' | 'observedAt'>): ArxivDigestEvidenceRecord => {
    const record: ArxivDigestEvidenceRecord = {
      evidenceId: evidenceIdFor(paperId, nextEvidence++),
      paperId,
      observedAt,
      ...value,
    }
    records.push(record)
    return record
  }

  addRecord({
    kind: 'source-archive',
    sourceType: 'arxiv',
    source: source.sourceUrl,
    summary: `Retained ${source.files.length} source files from the official arXiv archive.`,
    contentSha256: sha256(source.files.map(file => `${file.path}\n${file.text}`).join('\n')),
    status: 'confirmed',
  })

  const extracted = extractExternalEvidenceCandidates(source.files, maxLinks)
  if (extracted.truncated) {
    const record = addRecord({
      kind: 'link-discovery',
      sourceType: 'arxiv',
      source: source.sourceUrl,
      summary: `The configured ${maxLinks}-link source cap omitted additional links.`,
      status: 'truncated',
    })
    for (const field of ASSET_FIELDS) claims.push({ field, status: 'unknown', evidenceId: record.evidenceId })
  }

  const queue: QueuedCandidate[] = extracted.links.map(candidate => ({ candidate, discoverySourceType: 'arxiv' }))
  const seen = new Set(queue.map(({ candidate }) => candidate.url))
  let projectDiscoveryTruncated = false
  for (let offset = 0; offset < queue.length; offset++) {
    if (signal?.aborted) throw signal.reason
    const queued = queue[offset]
    if (queued === undefined) continue
    const { candidate } = queued
    if (!isSupportedCandidate(candidate)) {
      const record = addRecord({
        kind: 'unsupported-link',
        sourceType: queued.discoverySourceType,
        source: candidate.url,
        locator: candidate.sourcePath,
        summary: 'No P5-B inspector is configured for this source host.',
        status: 'unsupported',
      })
      claims.push({ field: 'projectUrl', status: 'unknown', evidenceId: record.evidenceId })
      continue
    }

    const inspected = await inspectSupportedPage(web, candidate, signal)
    const record = addRecord(inspected.record)
    claims.push({ field: 'projectUrl', status: inspected.projectStatus, evidenceId: record.evidenceId })
    const field = assetField(candidate)
    claims.push({ field, status: inspected.assetStatus, evidenceId: record.evidenceId })

    if (inspected.discoverableText === undefined) continue
    const discovered = extractExternalEvidenceCandidates([{
      path: inspected.record.source,
      text: inspected.discoverableText,
      byteLength: Buffer.byteLength(inspected.discoverableText),
    } satisfies ArxivSourceFile], maxLinks)
    for (const link of discovered.links) {
      if (seen.has(link.url)) continue
      if (queue.length >= maxLinks) {
        if (!projectDiscoveryTruncated) {
          const truncation = addRecord({
            kind: 'project-link-discovery',
            sourceType: sourceType(candidate.kind),
            source: inspected.record.source,
            summary: `The configured ${maxLinks}-link cap omitted discovered project links.`,
            status: 'truncated',
          })
          for (const assetField of ASSET_FIELDS) claims.push({ field: assetField, status: 'unknown', evidenceId: truncation.evidenceId })
          projectDiscoveryTruncated = true
        }
        break
      }
      seen.add(link.url)
      queue.push({ candidate: link, discoverySourceType: 'project-page' })
    }
  }

  return { evidenceRecords: records, assets: normalizeAssets(paperId, claims, records, observedAt) }
}

interface QueuedCandidate {
  readonly candidate: ExternalEvidenceCandidate
  readonly discoverySourceType: 'arxiv' | 'project-page'
}

interface InspectedSupportedPage {
  readonly record: Omit<ArxivDigestEvidenceRecord, 'evidenceId' | 'paperId' | 'observedAt'>
  readonly assetStatus: ArxivDigestAssetStatus
  readonly projectStatus: ArxivDigestAssetStatus
  readonly discoverableText?: string
}

async function inspectSupportedPage(
  web: Pick<WebRuntime, 'fetch'>,
  candidate: ExternalEvidenceLink,
  signal?: AbortSignal,
): Promise<InspectedSupportedPage> {
  try {
    const result = await web.fetch({ url: candidate.url }, signal)
    const pageSourceType = sourceType(candidate.kind)
    const source = result.url
    const text = result.body.content
    if (result.truncated) {
      return {
        record: {
          kind: 'supported-page', sourceType: pageSourceType, source, locator: candidate.sourcePath,
          summary: `Fetched HTTP ${result.statusCode}, but the Web provider truncated the ${result.body.kind} response.`,
          contentSha256: sha256(text), status: 'truncated',
        },
        assetStatus: 'unknown', projectStatus: 'unknown',
      }
    }
    if (result.statusCode === 404) {
      return {
        record: {
          kind: 'supported-page', sourceType: pageSourceType, source, locator: candidate.sourcePath,
          summary: 'The supported page returned HTTP 404.', contentSha256: sha256(text), status: 'notFound',
        },
        assetStatus: 'notFound', projectStatus: 'notFound',
      }
    }
    if (result.statusCode < 200 || result.statusCode >= 300) {
      return {
        record: {
          kind: 'supported-page', sourceType: pageSourceType, source, locator: candidate.sourcePath,
          summary: `The supported page returned HTTP ${result.statusCode}; release contents were not classified.`,
          contentSha256: sha256(text), status: 'unknown',
        },
        assetStatus: 'unknown', projectStatus: 'unknown',
      }
    }
    const status = classifySupportedPage(candidate.kind, text)
    return {
      record: {
        kind: 'supported-page', sourceType: pageSourceType, source, locator: candidate.sourcePath,
        summary: pageSummary(candidate.kind, status), contentSha256: sha256(text), status: 'confirmed',
      },
      assetStatus: status,
      projectStatus: status === 'releasePending' ? 'releasePending' : 'substantive',
      discoverableText: text,
    }
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    const detail = errorDetail(error, 'WEB_FETCH_FAILURE')
    return {
      record: {
        kind: 'supported-page', sourceType: sourceType(candidate.kind), source: candidate.url, locator: candidate.sourcePath,
        summary: `Supported-page retrieval failed (${detail.code}): ${detail.message}`, status: 'failed',
      },
      assetStatus: 'unknown', projectStatus: 'unknown',
    }
  }
}

function classifySupportedPage(kind: ExternalEvidenceKind, text: string): ArxivDigestAssetStatus {
  if (RELEASE_PENDING.test(text)) return 'releasePending'
  if (kind === 'huggingface') {
    if (SUBSTANTIVE_HUGGING_FACE.test(text)) return 'substantive'
    return README.test(text) ? 'placeholder' : 'unknown'
  }
  if (SUBSTANTIVE_CODE.test(text)) return 'substantive'
  return README.test(text) ? 'placeholder' : 'unknown'
}

function pageSummary(kind: ExternalEvidenceKind, status: ArxivDigestAssetStatus): string {
  const host = kind === 'gitee' ? 'Gitee' : kind === 'gitcode' ? 'GitCode' : kind === 'github' ? 'GitHub' : 'Hugging Face'
  switch (status) {
    case 'substantive': return `${host} page contains bounded indicators of substantive published release contents.`
    case 'placeholder': return `${host} page exposes README-style content without bounded indicators of substantive release contents.`
    case 'releasePending': return `${host} page explicitly states that a release is pending.`
    case 'unknown': return `${host} page was reachable, but bounded inspection could not classify release contents.`
    case 'notFound': return `${host} page was not found.`
  }
}

function assetField(candidate: ExternalEvidenceLink): ArxivDigestAssetField {
  if (candidate.kind !== 'huggingface') return 'code'
  return new URL(candidate.url).pathname.startsWith('/datasets/') ? 'data' : 'weights'
}


function isSupportedCandidate(candidate: ExternalEvidenceCandidate): candidate is ExternalEvidenceLink {
  return candidate.kind !== 'unsupported'
}

function sourceType(kind: ExternalEvidenceKind): ArxivDigestEvidenceSourceType {
  switch (kind) {
    case 'github': return 'github'
    case 'huggingface': return 'huggingface'
    case 'gitcode': return 'gitcode'
    case 'gitee': return 'gitee'
  }
}

function normalizeAssets(
  paperId: string,
  claims: readonly AssetClaim[],
  records: ArxivDigestEvidenceRecord[],
  observedAt: string,
): ArxivDigestAssetObservation[] {
  return ASSET_FIELDS.map((field) => {
    const relevant = claims.filter(claim => claim.field === field)
    const evidenceIds = relevant.map(claim => claim.evidenceId)
    const statuses = new Set(relevant.map(claim => claim.status))
    let status = normalizedStatus(statuses)
    if (statuses.has('substantive') && statuses.has('releasePending')) {
      const first = relevant[0]
      if (first === undefined) throw new Error('P5-B conflict requires supporting observations')
      const record: ArxivDigestEvidenceRecord = {
        evidenceId: evidenceIdFor(paperId, records.length), paperId, observedAt,
        kind: 'asset-conflict', sourceType: 'project-page', source: records[0]?.source ?? '',
        summary: `Supported sources disagree on whether ${field} is substantive or release pending.`, status: 'conflicting',
      }
      records.push(record)
      evidenceIds.push(record.evidenceId)
      status = 'unknown'
    }
    return {
      paperId,
      field,
      status,
      evidenceIds,
      summary: `Bounded supported-source verification recorded ${status} for ${field}.`,
    }
  })
}

function normalizedStatus(statuses: ReadonlySet<ArxivDigestAssetStatus>): ArxivDigestAssetStatus {
  if (statuses.has('substantive')) return 'substantive'
  if (statuses.has('releasePending')) return 'releasePending'
  if (statuses.has('placeholder')) return 'placeholder'
  if (statuses.has('notFound')) return 'notFound'
  return 'unknown'
}

function unknownAssets(paperId: string, evidenceIds: readonly ArxivDigestEvidenceId[], summary: string): ArxivDigestAssetObservation[] {
  return ASSET_FIELDS.map(field => ({ paperId, field, status: 'unknown', evidenceIds, summary }))
}

function evidenceIdFor(paperId: string, ordinal: number): ArxivDigestEvidenceId {
  return `p5b-${paperId}-${ordinal}` as ArxivDigestEvidenceId
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function errorDetail(error: unknown, fallbackCode: string): { readonly code: string; readonly message: string } {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as Readonly<Record<string, unknown>>
    const code = typeof candidate['code'] === 'string' ? candidate['code'] : fallbackCode
    const message = error instanceof Error ? error.message : String(error)
    return { code, message }
  }
  return { code: fallbackCode, message: String(error) }
}
