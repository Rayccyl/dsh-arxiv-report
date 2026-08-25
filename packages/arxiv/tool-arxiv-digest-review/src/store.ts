/** Session-workspace persistence for one finalized arXiv digest report, evidence, and run manifest. */

import type { Context } from '@deepseek-ai/cordis'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { ArxivDigestEvidenceV3 } from './artifact.ts'
import { serializeArxivDigestEvidence } from './artifact.ts'
import {
  ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
  ARXIV_DIGEST_ASSET_INDEX_VERSION,
  serializeArxivDigestAssetIndex,
  sha256AssetBytes,
  type ArxivDigestAssetPayload,
  type ArxivDigestFigureAsset,
} from './asset-index.ts'
import { createArxivDigestManifest, serializeArxivDigestManifest, sha256Text } from './manifest.ts'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from './quality.ts'
import { finalizeArxivDigestReport } from './report.ts'
import { renderArxivDigestPdf, renderArxivDigestTex, type ArxivDigestPdfRenderConfig, type ArxivDigestPdfRenderResult } from './render.ts'
import { validateArxivDigestRunId, type ArxivDigestRunId } from './run.ts'

/** Paths and integrity metadata for one persisted digest artifact set. */
export interface PersistedArxivDigestArtifacts {
  /** Unique identifier for this digest execution. */
  readonly runId: ArxivDigestRunId
  /** Session-workspace path containing the human-readable Markdown report. */
  readonly reportPath: string
  /** Session-workspace path containing the deterministic TeX report. */
  readonly reportTexPath: string
  /** Session-workspace path containing the PDF when a renderer completed successfully. */
  readonly pdfPath: string | null
  /** Session-workspace path containing the canonical evidence JSON. */
  readonly evidencePath: string
  /** Session-workspace path containing the quality-policy input JSON. */
  readonly qualityInputPath: string
  /** Session-workspace path containing the visual asset-index JSON. */
  readonly assetIndexPath: string
  /** Session-workspace path containing the canonical run manifest JSON. */
  readonly manifestPath: string
  /** SHA-256 of the exact UTF-8 Markdown bytes written to `reportPath`. */
  readonly markdownSha256: string
  /** SHA-256 of the exact UTF-8 TeX bytes written to `reportTexPath`. */
  readonly texSha256: string
  /** SHA-256 of validated PDF bytes, if a renderer completed successfully. */
  readonly pdfSha256: string | null
  /** Durable result of the bounded PDF rendering phase. */
  readonly render: Omit<ArxivDigestPdfRenderResult, 'pdfBytes' | 'pdfSha256'>
  /** SHA-256 of the exact UTF-8 evidence JSON bytes written to `evidencePath`. */
  readonly evidenceSha256: string
  /** SHA-256 of the exact UTF-8 quality-policy input JSON bytes written to `qualityInputPath`. */
  readonly qualityInputSha256: string
  /** SHA-256 of the exact UTF-8 asset-index JSON bytes written to `assetIndexPath`. */
  readonly assetIndexSha256: string
}

/**
 * Return the fixed workspace-relative directory for one digest run.
 * @param evidence - Evidence whose inclusive date range names the archive partition.
 * @param runId - Run identifier that names the leaf directory.
 * @returns Workspace-relative nested archive directory.
 */
export function arxivDigestRunDirectory(evidence: Pick<ArxivDigestEvidenceV3, 'request'>, runId: string): string {
  const { startDate, endDate } = evidence.request.dateRange
  return `arxiv-digests/${startDate}_${endDate}/${validateArxivDigestRunId(runId)}`
}

/** Result of independently persisting one canonical evidence artifact. */
export interface PersistedArxivDigestEvidence {
  /** Session-workspace path containing the canonical evidence JSON. */
  readonly evidencePath: string
  /** SHA-256 of the exact UTF-8 evidence JSON bytes written to `evidencePath`. */
  readonly evidenceSha256: string
}

/**
 * Serialize and persist the evidence artifact for one run without rendering a report or manifest.
 * @param ctx - Context providing filesystem and sandbox-policy services.
 * @param session - Calling session whose immutable cwd owns the artifact.
 * @param evidence - Complete evidence artifact to serialize.
 * @param runId - Identifier that must equal `evidence.run.runId`.
 * @param signal - Optional cancellation signal for path resolution and writes.
 * @returns Written evidence path and exact UTF-8 SHA-256.
 */
export async function persistArxivDigestEvidenceArtifact(
  ctx: Context,
  session: Session,
  evidence: ArxivDigestEvidenceV3,
  runId: ArxivDigestRunId,
  signal?: AbortSignal,
): Promise<PersistedArxivDigestEvidence> {
  const cwd = session.header.cwd
  if (cwd === undefined) throw new Error('arXiv digest evidence persistence requires a session cwd')
  if (evidence.run.runId !== runId) throw new Error('arXiv digest evidence runId does not match persistence runId')
  const directory = arxivDigestRunDirectory(evidence, runId)
  const evidencePath = `${directory}/evidence.json`
  const resolveOptions = { cwd, ...(signal === undefined ? {} : { signal }) }
  const evidenceTarget = await ctx.fs.resolve(evidencePath, resolveOptions)
  const evidenceText = serializeArxivDigestEvidence(evidence)
  const evidenceSha256 = sha256Text(evidenceText)
  const sandboxPolicy = ctx.sandboxPolicy.resolve({ session })
  await ctx.fs.writeText(evidenceTarget, evidenceText, undefined, signal, sandboxPolicy)
  return { evidencePath: evidenceTarget.displayPath, evidenceSha256 }
}

/** Exact visual assets to archive with one finalized digest report. */
export interface ArxivDigestAssetArchive {
  /** Asset index entries in deterministic output order. */
  readonly assets: readonly ArxivDigestFigureAsset[]
  /** Exact bytes for every `archived` asset entry. */
  readonly payloads: readonly ArxivDigestAssetPayload[]
}

const EMPTY_ASSET_ARCHIVE: ArxivDigestAssetArchive = { assets: [], payloads: [] }

/** Optional deployment-owned PDF renderer settings for artifact persistence. */
export interface ArxivDigestArtifactRenderOptions {
  /** Renderer commands and bounds. Omit only for standalone evidence fixtures. */
  readonly config: ArxivDigestPdfRenderConfig
}

function unconfiguredRender(): Omit<ArxivDigestPdfRenderResult, 'pdfBytes' | 'pdfSha256'> {
  return { status: 'unavailable', renderer: null, attempts: [] }
}

/**
 * Finalize and persist one report, evidence, quality-policy input, and manifest set under the calling session's workspace root.
 * The manifest is written last as the completed run record.
 * @param ctx - Context providing filesystem and sandbox-policy services.
 * @param session - Calling session whose immutable cwd owns the artifacts.
 * @param draft - Evidence whose report hash may still be null.
 * @param runId - Identifier that must equal `draft.run.runId`.
 * @param sourceAssets - Visual asset index entries and exact bytes to archive.
 * @param renderOptions - Deployment-owned renderer commands and bounds.
 * @param signal - Optional cancellation signal for path resolution and writes.
 * @returns Written paths and the exact Markdown SHA-256.
 */
export async function persistArxivDigestArtifacts(
  ctx: Context,
  session: Session,
  draft: ArxivDigestEvidenceV3,
  runId: ArxivDigestRunId,
  sourceAssets: ArxivDigestAssetArchive = EMPTY_ASSET_ARCHIVE,
  renderOptions?: ArxivDigestArtifactRenderOptions,
  signal?: AbortSignal,
): Promise<PersistedArxivDigestArtifacts> {
  const cwd = session.header.cwd
  if (cwd === undefined) throw new Error('arXiv digest artifact persistence requires a session cwd')
  if (draft.run.runId !== runId) throw new Error('arXiv digest evidence runId does not match persistence runId')

  const finalized = finalizeArxivDigestReport(draft, sourceAssets.assets)
  const directory = arxivDigestRunDirectory(finalized.evidence, runId)
  const resolveOptions = { cwd, ...(signal === undefined ? {} : { signal }) }
  const reportPath = `${directory}/report.md`
  const reportTexPath = `${directory}/report.tex`
  const pdfPath = `${directory}/report.pdf`
  const stagingPdfPath = `${directory}/report.rendered.pdf`
  const evidencePath = `${directory}/evidence.json`
  const qualityInputPath = `${directory}/quality-input.json`
  const assetIndexPath = `${directory}/asset-index.json`
  const manifestPath = `${directory}/manifest.json`
  const reportTarget = await ctx.fs.resolve(reportPath, resolveOptions)
  const reportTexTarget = await ctx.fs.resolve(reportTexPath, resolveOptions)
  const pdfTarget = await ctx.fs.resolve(pdfPath, resolveOptions)
  const qualityInputTarget = await ctx.fs.resolve(qualityInputPath, resolveOptions)
  const assetIndexTarget = await ctx.fs.resolve(assetIndexPath, resolveOptions)
  const manifestTarget = await ctx.fs.resolve(manifestPath, resolveOptions)
  const runTarget = await ctx.fs.resolve(directory, resolveOptions)
  const assetIndexText = serializeArxivDigestAssetIndex({
    schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
    version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
    generatedAt: finalized.evidence.generatedAt,
    runId,
    assets: sourceAssets.assets,
  })
  const assetIndexSha256 = sha256Text(assetIndexText)
  const texText = renderArxivDigestTex(finalized.evidence, sourceAssets.assets)
  const texSha256 = sha256Text(texText)
  const assetTargets = await resolveAssetPayloads(ctx, sourceAssets, directory, runTarget, resolveOptions)
  const qualityInputText = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(finalized.evidence))
  const qualityInputSha256 = sha256Text(qualityInputText)
  const evidenceText = serializeArxivDigestEvidence(finalized.evidence)
  const evidenceSha256 = sha256Text(evidenceText)
  const sandboxPolicy = ctx.sandboxPolicy.resolve({ session })

  await ctx.fs.writeText(reportTarget, finalized.markdown, undefined, signal, sandboxPolicy)
  const persistedEvidence = await persistArxivDigestEvidenceArtifact(ctx, session, finalized.evidence, runId, signal)
  await ctx.fs.writeText(qualityInputTarget, qualityInputText, undefined, signal, sandboxPolicy)
  for (const { target, payload } of assetTargets) {
    await ctx.fs.writeBytes(target, payload.bytes, undefined, signal, sandboxPolicy)
  }
  await ctx.fs.writeText(assetIndexTarget, assetIndexText, undefined, signal, sandboxPolicy)
  await ctx.fs.writeText(reportTexTarget, texText, undefined, signal, sandboxPolicy)
  const rendered = renderOptions === undefined
    ? { ...unconfiguredRender(), pdfBytes: null, pdfSha256: null } satisfies ArxivDigestPdfRenderResult
    : await renderArxivDigestPdf({ fs: ctx.fs, subprocess: ctx.subprocess }, {
      cwd,
      runTarget,
      markdownPath: reportPath,
      markdownSha256: finalized.evidence.report.markdownSha256,
      texPath: reportTexPath,
      texSha256,
      stagingPdfPath,
      pdfPath,
      ...(signal === undefined ? {} : { signal }),
    }, renderOptions.config)
  if (rendered.pdfBytes !== null) await ctx.fs.writeBytes(pdfTarget, rendered.pdfBytes, undefined, signal, sandboxPolicy)
  const render = { status: rendered.status, renderer: rendered.renderer, attempts: rendered.attempts }
  const manifest = createArxivDigestManifest({
    evidence: finalized.evidence,
    reportPath,
    reportTexPath,
    pdfPath: rendered.pdfBytes === null ? null : pdfPath,
    evidencePath,
    qualityInputPath,
    assetIndexPath,
    manifestPath,
    reportSha256: finalized.evidence.report.markdownSha256,
    reportTexSha256: texSha256,
    pdfSha256: rendered.pdfSha256,
    render,
    evidenceSha256,
    qualityInputSha256,
    assetIndexSha256,
  })
  await ctx.fs.writeText(manifestTarget, serializeArxivDigestManifest(manifest), undefined, signal, sandboxPolicy)

  return {
    runId,
    reportPath: reportTarget.displayPath,
    reportTexPath: reportTexTarget.displayPath,
    pdfPath: rendered.pdfBytes === null ? null : pdfTarget.displayPath,
    evidencePath: persistedEvidence.evidencePath,
    qualityInputPath: qualityInputTarget.displayPath,
    assetIndexPath: assetIndexTarget.displayPath,
    manifestPath: manifestTarget.displayPath,
    markdownSha256: finalized.evidence.report.markdownSha256,
    texSha256,
    pdfSha256: rendered.pdfSha256,
    render,
    evidenceSha256: persistedEvidence.evidenceSha256,
    qualityInputSha256,
    assetIndexSha256,
  }
}

async function resolveAssetPayloads(
  ctx: Context,
  sourceAssets: ArxivDigestAssetArchive,
  directory: string,
  runTarget: FsTarget,
  resolveOptions: { readonly cwd: string; readonly signal?: AbortSignal },
): Promise<readonly { readonly payload: ArxivDigestAssetPayload; readonly target: FsTarget }[]> {
  const archived = new Map<string, ArxivDigestFigureAsset>()
  for (const asset of sourceAssets.assets) {
    if (asset.status !== 'archived') continue
    if (asset.archivePath === undefined || asset.sha256 === undefined) {
      throw new Error(`arXiv digest archived asset ${asset.paperId}:${asset.figureId} is missing its archive path or hash`)
    }
    if (archived.has(asset.archivePath)) throw new Error(`arXiv digest assets duplicate archive path: ${asset.archivePath}`)
    archived.set(asset.archivePath, asset)
  }
  const payloads = new Map<string, ArxivDigestAssetPayload>()
  for (const payload of sourceAssets.payloads) {
    if (payloads.has(payload.archivePath)) throw new Error(`arXiv digest asset payloads duplicate archive path: ${payload.archivePath}`)
    const asset = archived.get(payload.archivePath)
    if (asset === undefined || asset.sha256 === undefined) throw new Error(`arXiv digest asset payload has no archived index entry: ${payload.archivePath}`)
    if (sha256AssetBytes(payload.bytes) !== asset.sha256) throw new Error(`arXiv digest asset payload hash does not match its index entry: ${payload.archivePath}`)
    payloads.set(payload.archivePath, payload)
  }
  if (payloads.size !== archived.size) throw new Error('arXiv digest archived asset index and payloads do not match')
  const targets: { payload: ArxivDigestAssetPayload; target: FsTarget }[] = []
  for (const [archivePath, payload] of payloads) {
    const target = await ctx.fs.resolve(`${directory}/${archivePath}`, resolveOptions)
    if (!ctx.fs.contains(runTarget, target)) throw new Error(`arXiv digest asset path escapes its run directory: ${archivePath}`)
    targets.push({ payload, target })
  }
  return targets
}
