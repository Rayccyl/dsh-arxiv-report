/** Validation of the verified arXiv digest artifact set used for delivery. */

import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  parseArxivDigestAssetIndex,
  parseArxivDigestEvidence,
  buildArxivDigestQualityInput,
  parseArxivDigestManifest,
  parseArxivDigestQualityInput,
  serializeArxivDigestAssetIndex,
  serializeArxivDigestQualityInput,
  validateArxivDigestRunId,
  renderArxivDigestMarkdown,
  renderArxivDigestTex,
  isValidArxivDigestPdf,
  type ArxivDigestEvidenceV3,
  type ArxivDigestManifestV5,
  type ArxivDigestRunId,
} from '@deepseek-ai/dsh-tool-arxiv-digest-review'

/** Stable validation failures exposed by the arXiv delivery consumer. */
export type ArxivDigestDeliveryErrorCode =
  | 'ARXIV_DELIVERY_WORKSPACE_UNAVAILABLE'
  | 'ARXIV_DELIVERY_ARTIFACT_MISSING'
  | 'ARXIV_DELIVERY_ARTIFACT_UNSAFE'
  | 'ARXIV_DELIVERY_ARTIFACT_INVALID'
  | 'ARXIV_DELIVERY_ARTIFACT_MISMATCH'
  | 'ARXIV_DELIVERY_SELECTOR_INVALID'
  | 'ARXIV_DELIVERY_RUN_NOT_FOUND'
  | 'ARXIV_DELIVERY_RUN_AMBIGUOUS'
  | 'ARXIV_DELIVERY_RECEIPT_INVALID'
  | 'ARXIV_DELIVERY_RETRY_UNSAFE'
  | 'ARXIV_DELIVERY_IDEMPOTENCY_CONFLICT'

/** Typed validation failure that does not expose provider diagnostics. */
export class ArxivDigestDeliveryError extends Error {
  /**
   * @param message - Safe model-facing failure description.
   * @param code - Stable validation failure code.
   */
  constructor(message: string, readonly code: ArxivDigestDeliveryErrorCode) {
    super(message)
    this.name = 'ArxivDigestDeliveryError'
  }
}

/** Exact manifest selector accepted by digest delivery. */
export type ArxivDigestArtifactSelector =
  | { readonly kind: 'runId'; readonly value: ArxivDigestRunId }
  | { readonly kind: 'reportSha256'; readonly value: string }
  | { readonly kind: 'evidenceSha256'; readonly value: string }

/** Raw model arguments used to choose one completed digest run. */
export interface ArxivDigestArtifactSelectorInput {
  /** Exact run identifier from a completed review result. */
  readonly runId?: string
  /** Exact report SHA-256 recorded in a completed run manifest. */
  readonly reportSha256?: string
  /** Exact evidence SHA-256 recorded in a completed run manifest. */
  readonly evidenceSha256?: string
}

const SHA256 = /^[0-9a-f]{64}$/

function fail(message: string, code: ArxivDigestDeliveryErrorCode): never {
  throw new ArxivDigestDeliveryError(message, code)
}

/**
 * Parse one and only one exact digest artifact selector.
 * @param input - Raw selector arguments supplied by the model.
 * @returns Validated selector with a branded run identifier when selected.
 */
export function parseArxivDigestArtifactSelector(input: ArxivDigestArtifactSelectorInput): ArxivDigestArtifactSelector {
  const candidates = [
    input.runId === undefined || input.runId.trim() === '' ? undefined : { kind: 'runId' as const, value: input.runId.trim() },
    input.reportSha256 === undefined || input.reportSha256.trim() === '' ? undefined : { kind: 'reportSha256' as const, value: input.reportSha256.trim() },
    input.evidenceSha256 === undefined || input.evidenceSha256.trim() === '' ? undefined : { kind: 'evidenceSha256' as const, value: input.evidenceSha256.trim() },
  ].filter((value): value is NonNullable<typeof value> => value !== undefined)
  if (candidates.length !== 1) {
    fail('supply exactly one of runId, reportSha256, or evidenceSha256', 'ARXIV_DELIVERY_SELECTOR_INVALID')
  }
  const candidate = candidates[0]
  if (candidate === undefined) {
    fail('supply exactly one of runId, reportSha256, or evidenceSha256', 'ARXIV_DELIVERY_SELECTOR_INVALID')
  }
  if (candidate.kind === 'runId') {
    try {
      return { kind: candidate.kind, value: validateArxivDigestRunId(candidate.value) }
    } catch (_error: unknown) {
      fail('runId is not a valid completed digest identifier', 'ARXIV_DELIVERY_SELECTOR_INVALID')
    }
  }
  if (!SHA256.test(candidate.value)) {
    fail(`${candidate.kind} must be a lowercase SHA-256 hex digest`, 'ARXIV_DELIVERY_SELECTOR_INVALID')
  }
  return candidate
}

/** The three verified files supplied to the delivery capability. */
export interface ArxivDigestValidatedArtifacts {
  /** Canonical report target. */
  readonly report: FsTarget
  /** Canonical evidence target. */
  readonly evidence: FsTarget
  /** Canonical manifest target used for selection. */
  readonly manifest: FsTarget
  /** Parsed and version-checked manifest. */
  readonly manifestDocument: ArxivDigestManifestV5
  /** Canonical TeX report target. */
  readonly reportTex: FsTarget
  /** Canonical PDF report target when rendering completed successfully. */
  readonly pdf: FsTarget | null
  /** Parsed and version-checked evidence. */
  readonly evidenceDocument: ArxivDigestEvidenceV3
  /** SHA-256 hash verified for the report bytes. */
  readonly reportSha256: string
  /** SHA-256 hash verified for the evidence bytes. */
  readonly evidenceSha256: string
  /** Basenames safe to return in a tool result. */
  readonly basenames: readonly [string, string]
}

interface ReadArtifact {
  readonly target: FsTarget
  readonly bytes: Uint8Array
}

interface CandidateManifest extends ReadArtifact {
  readonly filename: string
  readonly document: ArxivDigestManifestV5
}

async function readArtifact(
  ctx: Context,
  cwd: string,
  pathValue: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ReadArtifact> {
  const path = join(cwd, pathValue)
  if (!isAbsolute(path)) fail('digest artifact path is not absolute', 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  const pathInfo = await ctx.fs.lstat(path, undefined, signal)
  if (pathInfo === undefined) fail(`digest artifact is missing: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_MISSING')
  if (pathInfo.type !== 'file') fail(`digest artifact is not a regular file: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  const target = await ctx.fs.resolve(path, { signal })
  const workspace = await ctx.fs.resolve(cwd, { signal })
  if (!ctx.fs.contains(workspace, target)) {
    fail(`digest artifact is outside the session workspace: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  }
  const info = await ctx.fs.stat(target, signal)
  if (info?.type !== 'file') fail(`digest artifact is not a regular file: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  if (info.size !== undefined && info.size > maxBytes) {
    fail(`digest artifact exceeds the configured size limit: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
  try {
    return { target, bytes: await ctx.fs.readBytes(target, signal, maxBytes) }
  } catch (error: unknown) {
    if (error instanceof ArxivDigestDeliveryError) throw error
    fail(`digest artifact could not be read: ${pathValue}`, 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
}

function decodeUtf8(bytes: Uint8Array, filename: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (_error: unknown) {
    fail(`digest artifact is not valid UTF-8: ${filename}`, 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function validateAssetIndex(
  ctx: Context,
  cwd: string,
  assetIndex: ReadArtifact,
  assetIndexPath: string,
  evidence: ArxivDigestEvidenceV3,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ReturnType<typeof parseArxivDigestAssetIndex>> {
  const filename = basename(assetIndex.target.displayPath)
  const text = decodeUtf8(assetIndex.bytes, filename)
  let document: ReturnType<typeof parseArxivDigestAssetIndex>
  try {
    document = parseArxivDigestAssetIndex(text)
  } catch (_error: unknown) {
    fail(`arXiv digest asset index failed schema validation: ${filename}`, 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
  if (text !== serializeArxivDigestAssetIndex(document) || document.runId !== evidence.run.runId) {
    fail('asset index does not match the canonical digest run', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  }
  const runDirectory = dirname(assetIndexPath)
  const runTarget = await ctx.fs.resolve(join(cwd, runDirectory), { signal })
  for (const asset of document.assets) {
    if (asset.status !== 'archived') continue
    if (asset.archivePath === undefined || asset.sha256 === undefined) {
      fail('asset index archived entry is incomplete', 'ARXIV_DELIVERY_ARTIFACT_INVALID')
    }
    const payload = await readArtifact(ctx, cwd, `${runDirectory}/${asset.archivePath}`, maxBytes, signal)
    if (!ctx.fs.contains(runTarget, payload.target) || sha256(payload.bytes) !== asset.sha256) {
      fail(`asset bytes do not match the asset index: ${asset.archivePath}`, 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
    }
  }
  return document
}

function parseManifest(text: string, filename: string): ArxivDigestManifestV5 {
  try {
    return parseArxivDigestManifest(text)
  } catch (_error: unknown) {
    fail(`arXiv digest manifest failed schema validation: ${filename}`, 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
}

async function listManifests(
  ctx: Context,
  cwd: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<CandidateManifest[]> {
  const archivePath = 'arxiv-digests'
  const archiveInfo = await ctx.fs.lstat(join(cwd, archivePath), undefined, signal)
  if (archiveInfo === undefined) return []
  if (archiveInfo.type !== 'directory') {
    fail('arXiv digest archive root is not a directory', 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  }
  const archiveTarget = await ctx.fs.resolve(archivePath, { cwd, signal })
  const manifests: CandidateManifest[] = []
  const dateRangePattern = /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/
  for (const rangeEntry of await ctx.fs.listDir(archiveTarget, signal)) {
    if (!dateRangePattern.test(rangeEntry.name)) continue
    const rangePath = `${archivePath}/${rangeEntry.name}`
    const rangeInfo = await ctx.fs.lstat(join(cwd, rangePath), undefined, signal)
    if (rangeInfo?.type !== 'directory') {
      fail(`arXiv digest date-range archive is not a directory: ${rangePath}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
    }
    const rangeTarget = await ctx.fs.resolve(rangePath, { cwd, signal })
    for (const runEntry of await ctx.fs.listDir(rangeTarget, signal)) {
      let runId: ArxivDigestRunId
      try {
        runId = validateArxivDigestRunId(runEntry.name)
      } catch (_error: unknown) {
        continue
      }
      const runPath = `${rangePath}/${runId}`
      const runInfo = await ctx.fs.lstat(join(cwd, runPath), undefined, signal)
      if (runInfo?.type !== 'directory') {
        fail(`arXiv digest run archive is not a directory: ${runPath}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
      }
      const manifestPath = `${runPath}/manifest.json`
      const manifestInfo = await ctx.fs.lstat(join(cwd, manifestPath), undefined, signal)
      if (manifestInfo === undefined) continue
      if (manifestInfo.type !== 'file') {
        fail(`arXiv digest manifest is not a regular file: ${manifestPath}`, 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
      }
      const artifact = await readArtifact(ctx, cwd, manifestPath, maxBytes, signal)
      const document = parseManifest(decodeUtf8(artifact.bytes, manifestPath), manifestPath)
      const expectedPrefix = `${rangePath}/${runId}/`
      if (document.runId !== runId
        || document.request.dateRange.startDate + '_' + document.request.dateRange.endDate !== rangeEntry.name
        || document.artifacts.manifestPath !== manifestPath
        || document.artifacts.reportPath !== `${expectedPrefix}report.md`
        || document.artifacts.reportTexPath !== `${expectedPrefix}report.tex`
        || document.artifacts.pdfPath !== (document.artifacts.render.status === 'rendered' ? `${expectedPrefix}report.pdf` : null)
        || document.artifacts.evidencePath !== `${expectedPrefix}evidence.json`
        || document.artifacts.qualityInputPath !== `${expectedPrefix}quality-input.json`
        || document.artifacts.assetIndexPath !== `${expectedPrefix}asset-index.json`) {
        fail(`manifest paths do not match their archive directory: ${manifestPath}`, 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
      }
      manifests.push({ ...artifact, filename: manifestPath, document })
    }
  }
  return manifests
}

function matches(document: ArxivDigestManifestV5, selector: ArxivDigestArtifactSelector): boolean {
  switch (selector.kind) {
    case 'runId': return document.runId === selector.value
    case 'reportSha256': return document.artifacts.reportSha256 === selector.value
    case 'evidenceSha256': return document.artifacts.evidenceSha256 === selector.value
  }
}

function selectManifest(candidates: readonly CandidateManifest[], selector: ArxivDigestArtifactSelector): CandidateManifest {
  const matchesFound = candidates.filter(candidate => matches(candidate.document, selector))
  if (matchesFound.length === 0) fail('no completed arXiv digest matched the requested selector', 'ARXIV_DELIVERY_RUN_NOT_FOUND')
  if (matchesFound.length > 1) fail('the requested selector matched more than one completed arXiv digest', 'ARXIV_DELIVERY_RUN_AMBIGUOUS')
  return matchesFound[0] as CandidateManifest
}

/**
 * Resolve, read, and verify the canonical report, evidence, and quality-policy input selected by one completed manifest.
 * @param ctx - Context providing the filesystem capability.
 * @param session - Session whose cwd owns the artifacts.
 * @param selector - Exact run id or artifact hash selector.
 * @param maxBytes - Maximum bytes read from each artifact.
 * @param signal - Caller-owned cancellation signal.
 * @returns Verified filesystem targets, manifest, and parsed evidence.
 */
export async function validateArxivDigestArtifacts(
  ctx: Context,
  session: Session,
  selector: ArxivDigestArtifactSelector,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ArxivDigestValidatedArtifacts> {
  const cwd = session.header.cwd
  if (cwd === undefined || !isAbsolute(cwd)) {
    fail('arXiv digest delivery requires an absolute session workspace', 'ARXIV_DELIVERY_WORKSPACE_UNAVAILABLE')
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    fail('arXiv digest artifact size limit is invalid', 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
  const selected = selectManifest(await listManifests(ctx, cwd, maxBytes, signal), selector)
  const report = await readArtifact(ctx, cwd, selected.document.artifacts.reportPath, maxBytes, signal)
  const reportTex = await readArtifact(ctx, cwd, selected.document.artifacts.reportTexPath, maxBytes, signal)
  const evidence = await readArtifact(ctx, cwd, selected.document.artifacts.evidencePath, maxBytes, signal)
  const qualityInput = await readArtifact(ctx, cwd, selected.document.artifacts.qualityInputPath, maxBytes, signal)
  const assetIndex = await readArtifact(ctx, cwd, selected.document.artifacts.assetIndexPath, maxBytes, signal)
  const reportHash = sha256(report.bytes)
  const reportTexHash = sha256(reportTex.bytes)
  const evidenceHash = sha256(evidence.bytes)
  const qualityInputHash = sha256(qualityInput.bytes)
  const assetIndexHash = sha256(assetIndex.bytes)
  const evidenceName = basename(evidence.target.displayPath)
  const evidenceText = decodeUtf8(evidence.bytes, evidenceName)
  let evidenceDocument: ArxivDigestEvidenceV3
  try {
    evidenceDocument = parseArxivDigestEvidence(evidenceText)
    const qualityInputText = decodeUtf8(qualityInput.bytes, basename(qualityInput.target.displayPath))
    const qualityInputDocument = parseArxivDigestQualityInput(qualityInputText)
    if (qualityInputText !== serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidenceDocument))
      || qualityInputDocument.runId !== evidenceDocument.run.runId) {
      fail('quality-policy input does not match the canonical evidence record', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
    }
  } catch (_error: unknown) {
    fail('arXiv digest evidence failed schema validation', 'ARXIV_DELIVERY_ARTIFACT_INVALID')
  }
  if (evidenceDocument.request.dateRange.startDate !== selected.document.request.dateRange.startDate
    || evidenceDocument.request.dateRange.endDate !== selected.document.request.dateRange.endDate) {
    fail('manifest and evidence date ranges do not match', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  }
  if (selected.document.artifacts.reportSha256 !== reportHash
    || selected.document.artifacts.evidenceSha256 !== evidenceHash
    || selected.document.artifacts.qualityInputSha256 !== qualityInputHash
    || selected.document.artifacts.assetIndexSha256 !== assetIndexHash) {
    fail('artifact bytes do not match the selected manifest hashes', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  }
  const assetIndexDocument = await validateAssetIndex(
    ctx,
    cwd,
    assetIndex,
    selected.document.artifacts.assetIndexPath,
    evidenceDocument,
    maxBytes,
    signal,
  )
  const reportText = decodeUtf8(report.bytes, basename(report.target.displayPath))
  const reportTexText = decodeUtf8(reportTex.bytes, basename(reportTex.target.displayPath))
  if (evidenceDocument.report.markdownSha256 === null || evidenceDocument.report.markdownSha256 !== reportHash
    || reportText !== renderArxivDigestMarkdown(evidenceDocument, assetIndexDocument.assets)
    || reportTexText !== renderArxivDigestTex(evidenceDocument, assetIndexDocument.assets)
    || selected.document.artifacts.reportTexSha256 !== reportTexHash) {
    fail('report bytes do not match the canonical evidence and asset index', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  }
  const officialPdfPath = `${dirname(selected.document.artifacts.reportPath)}/report.pdf`
  const pdfInfo = await ctx.fs.lstat(join(cwd, officialPdfPath), undefined, signal)
  let pdf: ReadArtifact | undefined
  if (selected.document.artifacts.render.status === 'rendered') {
    if (selected.document.artifacts.pdfPath !== officialPdfPath || selected.document.artifacts.pdfSha256 === null) {
      fail('rendered manifest has an unsafe PDF path or missing hash', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
    }
    pdf = await readArtifact(ctx, cwd, selected.document.artifacts.pdfPath, maxBytes, signal)
    if (!isValidArxivDigestPdf(pdf.bytes) || sha256(pdf.bytes) !== selected.document.artifacts.pdfSha256) {
      fail('rendered PDF does not match the selected manifest', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
    }
  } else if (selected.document.artifacts.pdfPath !== null || selected.document.artifacts.pdfSha256 !== null || pdfInfo !== undefined) {
    fail('non-rendered digest must not contain an official PDF', 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  }
  return {
    report: report.target,
    reportTex: reportTex.target,
    pdf: pdf?.target ?? null,
    evidence: evidence.target,
    manifest: selected.target,
    manifestDocument: selected.document,
    evidenceDocument,
    reportSha256: reportHash,
    evidenceSha256: evidenceHash,
    basenames: [basename(report.target.displayPath), basename(evidence.target.displayPath)],
  }
}
