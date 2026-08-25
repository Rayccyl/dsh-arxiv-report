/** Versioned run manifest for one arXiv digest artifact set. */

import { createHash } from 'node:crypto'
import {
  arxivDigestPaperKey,
  type ArxivDigestEvidenceRun,
  type ArxivDigestEvidenceV3,
} from './artifact.ts'
import { validateArxivDigestRunId, type ArxivDigestRunId } from './run.ts'
import type { ArxivDigestPdfRenderAttempt, ArxivDigestPdfRenderResult, ArxivDigestPdfRenderStatus, ArxivDigestPdfRenderer } from './render.ts'

/** Stable manifest format identifier. */
export const ARXIV_DIGEST_MANIFEST_SCHEMA = 'dsh.arxiv-digest.manifest'
/** Current manifest format version. */
export const ARXIV_DIGEST_MANIFEST_VERSION = 5

/** Hashes and workspace-relative paths for one digest run's artifacts. */
export interface ArxivDigestManifestArtifacts {
  /** Workspace-relative Markdown report path. */
  readonly reportPath: string
  /** Workspace-relative TeX report path. */
  readonly reportTexPath: string
  /** Workspace-relative official PDF path, if a renderer completed successfully. */
  readonly pdfPath: string | null
  /** Workspace-relative canonical evidence JSON path. */
  readonly evidencePath: string
  /** Workspace-relative quality-policy input JSON path. */
  readonly qualityInputPath: string
  /** Workspace-relative manifest path. */
  readonly manifestPath: string
  /** Workspace-relative visual asset index path. */
  readonly assetIndexPath: string
  /** SHA-256 of the exact UTF-8 Markdown bytes. */
  readonly reportSha256: string
  /** SHA-256 of the exact UTF-8 TeX report bytes. */
  readonly reportTexSha256: string
  /** SHA-256 of validated PDF bytes, if a renderer completed successfully. */
  readonly pdfSha256: string | null
  /** PDF renderer diagnostic records. */
  readonly render: Omit<ArxivDigestPdfRenderResult, 'pdfBytes' | 'pdfSha256'>
  /** SHA-256 of the exact UTF-8 evidence JSON bytes. */
  readonly evidenceSha256: string
  /** SHA-256 of the exact UTF-8 quality-policy input JSON bytes. */
  readonly qualityInputSha256: string
  /** SHA-256 of the exact UTF-8 asset-index JSON bytes. */
  readonly assetIndexSha256: string
}

/** Compact per-paper processing result retained for run selection and retries. */
export interface ArxivDigestManifestPaperStatus {
  /** Version-qualified paper identity. */
  readonly paperKey: string
  /** Terminal state reached by this run's review child. */
  readonly status: 'completed' | 'failed'
}

/** Durable version-five manifest for one completed arXiv digest run. */
export interface ArxivDigestManifestV5 {
  /** Stable manifest format identifier. */
  readonly schema: typeof ARXIV_DIGEST_MANIFEST_SCHEMA
  /** Exact manifest format version. */
  readonly version: typeof ARXIV_DIGEST_MANIFEST_VERSION
  /** Unique identifier for this digest execution. */
  readonly runId: ArxivDigestRunId
  /** UTC time at which the run artifacts were assembled. */
  readonly generatedAt: string
  /** Completion state of the artifact set. */
  readonly status: 'completed'
  /** Initial-run or failed-paper-rerun lineage. */
  readonly run: ArxivDigestEvidenceRun
  /** Normalized discovery request. */
  readonly request: ArxivDigestEvidenceV3['request']
  /** Discovery and review counts retained for run selection. */
  readonly counts: Pick<ArxivDigestEvidenceV3['discovery'], 'discoveredPapers' | 'selectedPapers' | 'agentsStarted' | 'truncated'>
  /** Terminal review statuses for exactly the papers in this run. */
  readonly papers: readonly ArxivDigestManifestPaperStatus[]
  /** Paths and integrity hashes for the artifact set. */
  readonly artifacts: ArxivDigestManifestArtifacts
}

/** Input used to assemble a manifest after report and evidence bytes are ready. */
export interface CreateArxivDigestManifestInput {
  /** Completed evidence document paired with this manifest. */
  readonly evidence: ArxivDigestEvidenceV3
  /** Workspace-relative Markdown report path. */
  readonly reportPath: string
  /** Workspace-relative TeX report path. */
  readonly reportTexPath: string
  /** Workspace-relative official PDF path, if a renderer completed successfully. */
  readonly pdfPath: string | null
  /** Workspace-relative canonical evidence JSON path. */
  readonly evidencePath: string
  /** Workspace-relative quality-policy input JSON path. */
  readonly qualityInputPath: string
  /** Workspace-relative manifest path. */
  readonly manifestPath: string
  /** Workspace-relative visual asset index path. */
  readonly assetIndexPath: string
  /** SHA-256 of the exact UTF-8 Markdown bytes. */
  readonly reportSha256: string
  /** SHA-256 of the exact UTF-8 TeX report bytes. */
  readonly reportTexSha256: string
  /** SHA-256 of validated PDF bytes, if a renderer completed successfully. */
  readonly pdfSha256: string | null
  /** PDF renderer diagnostic records. */
  readonly render: Omit<ArxivDigestPdfRenderResult, 'pdfBytes' | 'pdfSha256'>
  /** SHA-256 of the exact UTF-8 evidence JSON bytes. */
  readonly evidenceSha256: string
  /** SHA-256 of the exact UTF-8 quality-policy input JSON bytes. */
  readonly qualityInputSha256: string
  /** SHA-256 of the exact UTF-8 asset-index JSON bytes. */
  readonly assetIndexSha256: string
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const SHA256 = /^[0-9a-f]{64}$/

type JsonRecord = Record<string, unknown>

function invalid(path: string, message: string): never {
  throw new Error(`invalid arXiv digest manifest at ${path}: ${message}`)
}

function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'must be an object')
  const result = value as JsonRecord
  const allowed = new Set([...required, ...optional])
  for (const key of required) if (!(key in result)) invalid(`${path}.${key}`, 'is required')
  for (const key of Object.keys(result)) if (!allowed.has(key)) invalid(`${path}.${key}`, 'is not allowed')
  return result
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(path, 'must be a non-empty string')
  return value
}

function relativePath(value: unknown, path: string): string {
  const result = nonEmptyString(value, path)
  if (result.startsWith('/') || result.includes('\\') || result.split('/').some(part => part === '' || part === '.' || part === '..')) {
    invalid(path, 'must be a non-absolute normalized POSIX path')
  }
  return result
}

function date(value: unknown, path: string): string {
  const result = nonEmptyString(value, path)
  if (!DATE.test(result)) invalid(path, 'must use YYYY-MM-DD')
  return result
}

function timestamp(value: unknown, path: string): string {
  const result = nonEmptyString(value, path)
  if (!UTC_TIMESTAMP.test(result) || Number.isNaN(Date.parse(result))) invalid(path, 'must be a UTC ISO-8601 timestamp')
  return result
}

function integer(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid(path, 'must be a safe integer >= 0')
  return value as number
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean')
  return value
}

function sha256(value: unknown, path: string): string {
  const result = nonEmptyString(value, path)
  if (!SHA256.test(result)) invalid(path, 'must be a lowercase SHA-256 hex digest')
  return result
}

function literal<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    invalid(path, `must be one of ${allowed.join(', ')}`)
  }
  return value as T
}

function run(value: unknown, path: string, runId: ArxivDigestRunId): ArxivDigestEvidenceRun {
  const item = record(value, path, ['kind'], ['runId', 'parentRunId', 'paperKeys'])
  if (item['kind'] === 'initial') {
    if ('parentRunId' in item || 'paperKeys' in item) invalid(path, 'initial run must not contain retry fields')
    return { runId, kind: 'initial' }
  }
  if (item['kind'] !== 'failed-paper-rerun') invalid(`${path}.kind`, 'must be initial or failed-paper-rerun')
  if (!('parentRunId' in item) || !('paperKeys' in item)) invalid(path, 'failed-paper-rerun requires parentRunId and paperKeys')
  const parentRunId = validateArxivDigestRunId(nonEmptyString(item['parentRunId'], `${path}.parentRunId`))
  if (parentRunId === runId) invalid(`${path}.parentRunId`, 'must differ from runId')
  if (!Array.isArray(item['paperKeys']) || item['paperKeys'].length === 0) invalid(`${path}.paperKeys`, 'must be a non-empty array')
  const paperKeys = item['paperKeys'].map((value, index) => nonEmptyString(value, `${path}.paperKeys[${index}]`))
  if (new Set(paperKeys).size !== paperKeys.length) invalid(`${path}.paperKeys`, 'must not contain duplicates')
  return { runId, kind: 'failed-paper-rerun', parentRunId, paperKeys }
}

function paperStatuses(value: unknown, path: string): ArxivDigestManifestPaperStatus[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array')
  const statuses = value.map((entry, index) => {
    const item = record(entry, `${path}[${index}]`, ['paperKey', 'status'])
    const status = item['status']
    if (status !== 'completed' && status !== 'failed') invalid(`${path}[${index}].status`, 'must be completed or failed')
    const normalizedStatus: ArxivDigestManifestPaperStatus['status'] = status
    return { paperKey: nonEmptyString(item['paperKey'], `${path}[${index}].paperKey`), status: normalizedStatus }
  })
  if (new Set(statuses.map(status => status.paperKey)).size !== statuses.length) invalid(path, 'must not contain duplicate paper keys')
  return statuses
}

function renderStatus(value: unknown, path: string): ArxivDigestPdfRenderStatus {
  return literal(value, path, ['rendered', 'unavailable', 'failed', 'invalid-output', 'timed-out', 'cancelled'] as const)
}

function renderer(value: unknown, path: string): ArxivDigestPdfRenderer | null {
  if (value === null) return null
  return literal(value, path, ['xelatex', 'pandoc'] as const)
}

function nullableString(value: unknown, path: string): string | null {
  if (value === null) return null
  return nonEmptyString(value, path)
}

function nullableSha256(value: unknown, path: string): string | null {
  if (value === null) return null
  return sha256(value, path)
}

function nullableRelativePath(value: unknown, path: string): string | null {
  if (value === null) return null
  return relativePath(value, path)
}

function renderAttempt(value: unknown, path: string): ArxivDigestPdfRenderAttempt {
  const item = record(value, path, [
    'renderer', 'inputPath', 'inputSha256', 'availability', 'executablePath', 'toolVersion', 'status', 'outputPath', 'outputSha256', 'exitCode', 'signal', 'stdoutLossy', 'stderrLossy', 'diagnostic',
  ])
  const availability = literal(item['availability'], `${path}.availability`, ['available', 'unavailable'] as const)
  const executablePath = nullableString(item['executablePath'], `${path}.executablePath`)
  const toolVersion = nullableString(item['toolVersion'], `${path}.toolVersion`)
  const outputPath = nullableRelativePath(item['outputPath'], `${path}.outputPath`)
  const outputSha256 = nullableSha256(item['outputSha256'], `${path}.outputSha256`)
  const diagnostic = item['diagnostic'] === null ? null : nonEmptyString(item['diagnostic'], `${path}.diagnostic`)
  if (typeof item['exitCode'] !== 'number' && item['exitCode'] !== null) invalid(`${path}.exitCode`, 'must be a number or null')
  if (item['exitCode'] !== null && !Number.isSafeInteger(item['exitCode'])) invalid(`${path}.exitCode`, 'must be a safe integer or null')
  if (item['signal'] !== null && typeof item['signal'] !== 'string') invalid(`${path}.signal`, 'must be a string or null')
  const result: ArxivDigestPdfRenderAttempt = {
    renderer: literal(item['renderer'], `${path}.renderer`, ['xelatex', 'pandoc'] as const),
    inputPath: relativePath(item['inputPath'], `${path}.inputPath`),
    inputSha256: sha256(item['inputSha256'], `${path}.inputSha256`),
    availability,
    executablePath,
    toolVersion,
    status: renderStatus(item['status'], `${path}.status`),
    outputPath,
    outputSha256,
    exitCode: item['exitCode'] as number | null,
    signal: item['signal'] as NodeJS.Signals | null,
    stdoutLossy: boolean(item['stdoutLossy'], `${path}.stdoutLossy`),
    stderrLossy: boolean(item['stderrLossy'], `${path}.stderrLossy`),
    diagnostic,
  }
  if (result.status === 'rendered' && (result.outputPath === null || result.outputSha256 === null)) invalid(path, 'rendered attempts require outputPath and outputSha256')
  if (result.status !== 'rendered' && (result.outputPath !== null || result.outputSha256 !== null)) invalid(path, 'non-rendered attempts must not have output fields')
  if (availability === 'unavailable' && result.status !== 'unavailable') invalid(path, 'unavailable executable must have unavailable status')
  return result
}

function renderResult(value: unknown, path: string): Omit<ArxivDigestPdfRenderResult, 'pdfBytes' | 'pdfSha256'> {
  const item = record(value, path, ['status', 'renderer', 'attempts'])
  if (!Array.isArray(item['attempts'])) invalid(`${path}.attempts`, 'must be an array')
  const attempts = item['attempts'].map((entry, index) => renderAttempt(entry, `${path}.attempts[${index}]`))
  const status = renderStatus(item['status'], `${path}.status`)
  const selectedRenderer = renderer(item['renderer'], `${path}.renderer`)
  if (status === 'rendered' && selectedRenderer === null) invalid(path, 'rendered result requires renderer')
  if (status !== 'rendered' && selectedRenderer !== null) invalid(path, 'non-rendered result must not name a renderer')
  if (attempts.length > 0 && attempts.at(-1)?.status !== status) invalid(path, 'final status must equal the final attempt status')
  if (attempts.length > 2 || attempts.some((attempt, index) => attempt.renderer !== (index === 0 ? 'xelatex' : 'pandoc'))) {
    invalid(`${path}.attempts`, 'must contain XeLaTeX first and Pandoc only as its fallback')
  }
  if (attempts.length === 2 && attempts[0]?.status !== 'unavailable') {
    invalid(`${path}.attempts[1]`, 'Pandoc is allowed only when XeLaTeX is unavailable')
  }
  return { status, renderer: selectedRenderer, attempts }
}

function normalize(value: unknown): ArxivDigestManifestV5 {
  const root = record(value, '$', ['schema', 'version', 'runId', 'generatedAt', 'status', 'run', 'request', 'counts', 'papers', 'artifacts'])
  if (root['schema'] !== ARXIV_DIGEST_MANIFEST_SCHEMA) invalid('$.schema', `must equal ${ARXIV_DIGEST_MANIFEST_SCHEMA}`)
  if (root['version'] !== ARXIV_DIGEST_MANIFEST_VERSION) invalid('$.version', `unsupported version ${String(root['version'])}`)
  if (root['status'] !== 'completed') invalid('$.status', 'must equal completed')

  const runId = validateArxivDigestRunId(nonEmptyString(root['runId'], '$.runId'))
  const runRecord = root['run']
  if (typeof runRecord === 'object' && runRecord !== null && !Array.isArray(runRecord)
    && 'runId' in runRecord && runRecord.runId !== runId) {
    invalid('$.run.runId', 'must equal root runId')
  }
  const execution = run(root['run'], '$.run', runId)
  const request = record(root['request'], '$.request', ['dateRange', 'queries', 'categories'])
  const dateRange = record(request['dateRange'], '$.request.dateRange', ['startDate', 'endDate'])
  if (!Array.isArray(request['queries'])) invalid('$.request.queries', 'must be an array')
  if (!Array.isArray(request['categories'])) invalid('$.request.categories', 'must be an array')
  const counts = record(root['counts'], '$.counts', ['discoveredPapers', 'selectedPapers', 'agentsStarted', 'truncated'])
  const papers = paperStatuses(root['papers'], '$.papers')
  if (papers.length !== integer(counts['selectedPapers'], '$.counts.selectedPapers')) {
    invalid('$.papers', 'must contain exactly selectedPapers entries')
  }
  if (execution.kind === 'failed-paper-rerun' && (papers.length !== execution.paperKeys.length || !papers.every((paper, index) => paper.paperKey === execution.paperKeys[index]))) {
    invalid('$.run.paperKeys', 'must match papers in order')
  }
  const artifacts = record(root['artifacts'], '$.artifacts', [
    'reportPath', 'reportTexPath', 'pdfPath', 'evidencePath', 'qualityInputPath', 'assetIndexPath', 'manifestPath', 'reportSha256', 'reportTexSha256', 'pdfSha256', 'render', 'evidenceSha256', 'qualityInputSha256', 'assetIndexSha256',
  ])
  const parsedRender = renderResult(artifacts['render'], '$.artifacts.render')
  const parsedPdfPath = artifacts['pdfPath'] === null ? null : relativePath(artifacts['pdfPath'], '$.artifacts.pdfPath')
  const parsedPdfSha256 = artifacts['pdfSha256'] === null ? null : sha256(artifacts['pdfSha256'], '$.artifacts.pdfSha256')
  if (parsedRender.status === 'rendered') {
    const selected = parsedRender.attempts.at(-1)
    if (selected === undefined || selected.outputPath !== parsedPdfPath || selected.outputSha256 !== parsedPdfSha256) {
      invalid('$.artifacts', 'rendered output must match the selected renderer attempt')
    }
  } else if (parsedPdfPath !== null || parsedPdfSha256 !== null) {
    invalid('$.artifacts', 'non-rendered output must not name a PDF')
  }

  return {
    schema: ARXIV_DIGEST_MANIFEST_SCHEMA,
    version: ARXIV_DIGEST_MANIFEST_VERSION,
    runId,
    generatedAt: timestamp(root['generatedAt'], '$.generatedAt'),
    status: 'completed',
    run: execution,
    request: {
      dateRange: {
        startDate: date(dateRange['startDate'], '$.request.dateRange.startDate'),
        endDate: date(dateRange['endDate'], '$.request.dateRange.endDate'),
      },
      queries: request['queries'].map((item, index) => nonEmptyString(item, `$.request.queries[${index}]`)),
      categories: request['categories'].map((item, index) => nonEmptyString(item, `$.request.categories[${index}]`)),
    },
    counts: {
      discoveredPapers: integer(counts['discoveredPapers'], '$.counts.discoveredPapers'),
      selectedPapers: integer(counts['selectedPapers'], '$.counts.selectedPapers'),
      agentsStarted: integer(counts['agentsStarted'], '$.counts.agentsStarted'),
      truncated: boolean(counts['truncated'], '$.counts.truncated'),
    },
    papers,
    artifacts: {
      reportPath: relativePath(artifacts['reportPath'], '$.artifacts.reportPath'),
      reportTexPath: relativePath(artifacts['reportTexPath'], '$.artifacts.reportTexPath'),
      pdfPath: parsedPdfPath,
      evidencePath: relativePath(artifacts['evidencePath'], '$.artifacts.evidencePath'),
      qualityInputPath: relativePath(artifacts['qualityInputPath'], '$.artifacts.qualityInputPath'),
      assetIndexPath: relativePath(artifacts['assetIndexPath'], '$.artifacts.assetIndexPath'),
      manifestPath: relativePath(artifacts['manifestPath'], '$.artifacts.manifestPath'),
      reportSha256: sha256(artifacts['reportSha256'], '$.artifacts.reportSha256'),
      reportTexSha256: sha256(artifacts['reportTexSha256'], '$.artifacts.reportTexSha256'),
      pdfSha256: parsedPdfSha256,
      render: parsedRender,
      evidenceSha256: sha256(artifacts['evidenceSha256'], '$.artifacts.evidenceSha256'),
      qualityInputSha256: sha256(artifacts['qualityInputSha256'], '$.artifacts.qualityInputSha256'),
      assetIndexSha256: sha256(artifacts['assetIndexSha256'], '$.artifacts.assetIndexSha256'),
    },
  }
}

/**
 * Compute the SHA-256 of exact UTF-8 text bytes.
 * @param text - Text to hash.
 * @returns Lowercase SHA-256 hex digest.
 */
export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Assemble a completed manifest from finalized evidence and its exact artifact bytes.
 * @param input - Manifest inputs.
 * @returns Canonical manifest object.
 */
export function createArxivDigestManifest(input: CreateArxivDigestManifestInput): ArxivDigestManifestV5 {
  return normalize({
    schema: ARXIV_DIGEST_MANIFEST_SCHEMA,
    version: ARXIV_DIGEST_MANIFEST_VERSION,
    runId: input.evidence.run.runId,
    generatedAt: input.evidence.generatedAt,
    status: 'completed',
    run: input.evidence.run.kind === 'initial'
      ? { kind: 'initial' }
      : { kind: 'failed-paper-rerun', parentRunId: input.evidence.run.parentRunId, paperKeys: [...input.evidence.run.paperKeys] },
    request: input.evidence.request,
    counts: {
      discoveredPapers: input.evidence.discovery.discoveredPapers,
      selectedPapers: input.evidence.discovery.selectedPapers,
      agentsStarted: input.evidence.discovery.agentsStarted,
      truncated: input.evidence.discovery.truncated,
    },
    papers: input.evidence.papers.map(paper => ({ paperKey: arxivDigestPaperKey(paper.paper), status: paper.status })),
    artifacts: {
      reportPath: input.reportPath,
      reportTexPath: input.reportTexPath,
      pdfPath: input.pdfPath,
      evidencePath: input.evidencePath,
      qualityInputPath: input.qualityInputPath,
      assetIndexPath: input.assetIndexPath,
      manifestPath: input.manifestPath,
      reportSha256: input.reportSha256,
      reportTexSha256: input.reportTexSha256,
      pdfSha256: input.pdfSha256,
      render: input.render,
      evidenceSha256: input.evidenceSha256,
      qualityInputSha256: input.qualityInputSha256,
      assetIndexSha256: input.assetIndexSha256,
    },
  })
}

/**
 * Parse and validate one v5 durable manifest document.
 * @param text - Complete JSON document text.
 * @returns Canonical manifest object.
 */
export function parseArxivDigestManifest(text: string): ArxivDigestManifestV5 {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error('invalid arXiv digest manifest: document is not valid JSON', { cause: error })
  }
  return normalize(value)
}

/**
 * Validate and serialize one v5 manifest with fixed field order and a trailing newline.
 * @param manifest - Candidate manifest.
 * @returns Canonical pretty-printed JSON text.
 */
export function serializeArxivDigestManifest(manifest: ArxivDigestManifestV5): string {
  return `${JSON.stringify(normalize(manifest), null, 2)}\n`
}
