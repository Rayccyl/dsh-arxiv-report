import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import {
  createArxivDigestManifest,
  serializeArxivDigestEvidence,
  serializeArxivDigestManifest,
  ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
  ARXIV_DIGEST_ASSET_INDEX_VERSION,
  serializeArxivDigestAssetIndex,
  buildArxivDigestQualityInput,
  serializeArxivDigestQualityInput,
  sha256Text,
  renderArxivDigestMarkdown,
  renderArxivDigestTex,
  type ArxivDigestEvidenceV3,
  ArxivDigestRunId,
} from '@deepseek-ai/dsh-tool-arxiv-digest-review'
import { parseArxivDigestArtifactSelector, validateArxivDigestArtifacts } from '../src/validation.ts'

const roots: string[] = []
const startDate = '2026-08-01'
const endDate = '2026-08-07'
const runId = ArxivDigestRunId('20260818T000000.000Z-123e4567-e89b-12d3-a456-426614174000')
const runDirectory = `arxiv-digests/${startDate}_${endDate}/${runId}`
const reportName = 'report.md'
const reportTexName = 'report.tex'
const pdfName = 'report.pdf'
const evidenceName = 'evidence.json'
const qualityInputName = 'quality-input.json'
const assetIndexName = 'asset-index.json'
const manifestName = 'manifest.json'
const reportPath = `${runDirectory}/${reportName}`
const reportTexPath = `${runDirectory}/${reportTexName}`
const pdfPath = `${runDirectory}/${pdfName}`
const evidencePath = `${runDirectory}/${evidenceName}`
const qualityInputPath = `${runDirectory}/${qualityInputName}`
const assetIndexPath = `${runDirectory}/${assetIndexName}`
const manifestPath = `${runDirectory}/${manifestName}`
const assetPayloadPath = `${runDirectory}/figures/2608.00001/figure-001.png`
const validPdf = new TextEncoder().encode('%PDF-1.7\narchive digest\n%%EOF\n')

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function session(cwd: string): Session {
  const id = SessionId('digest-delivery-test')
  return Session.create(id, undefined, { version: 0, id, createdAt: 0, cwd })
}

function evidence(markdownSha256: string): ArxivDigestEvidenceV3 {
  return {
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: '2026-08-18T00:00:00.000Z',
    run: { runId, kind: 'initial' },
    request: {
      dateRange: { startDate, endDate },
      queries: ['agents'],
      categories: ['cs.AI'],
    },
    discovery: {
      queries: [],
      discoveredPapers: 0,
      selectedPapers: 0,
      agentsStarted: 0,
      truncated: false,
    },
    selector: {
      status: 'completed',
      candidates: [],
      results: [],
      selectedPaperKeys: [],
      maxReviewPapers: 8,
      reviewCapApplied: false,
    },
    papers: [],
    p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
    revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
    report: { markdownSha256 },
  }
}

async function setup(report = '# Digest\n', options: { extraRun?: boolean; withAsset?: boolean; renderedPdf?: Uint8Array } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-delivery-'))
  roots.push(root)
  const assetBytes = Uint8Array.from([137, 80, 78, 71, 13, 10])
  const seedEvidence = evidence('0'.repeat(64))
  const assetIndexText = serializeArxivDigestAssetIndex({
    schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
    version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
    generatedAt: seedEvidence.generatedAt,
    runId: seedEvidence.run.runId,
    assets: options.withAsset ? [{ paperId: '2608.00001v2', figureId: 'figure-001', kind: 'paper-figure', status: 'archived', locator: 'main.tex:4', sourcePath: 'figures/plot.png', archivePath: 'figures/2608.00001/figure-001.png', sha256: createHash('sha256').update(assetBytes).digest('hex'), mediaType: 'image/png' }] : [],
  })
  const assetIndexDocument = JSON.parse(assetIndexText) as { assets: ArxivDigestEvidenceV3['p5']['assets'] }
  const reportText = report === '# Digest\n'
    ? renderArxivDigestMarkdown(seedEvidence, assetIndexDocument.assets as never)
    : report
  const reportHash = createHash('sha256').update(reportText).digest('hex')
  const evidenceDocument = evidence(reportHash)
  const evidenceText = serializeArxivDigestEvidence(evidenceDocument)
  const reportTexText = renderArxivDigestTex(evidenceDocument, assetIndexDocument.assets as never)
  const pdfSha256 = options.renderedPdf === undefined ? null : sha256Bytes(options.renderedPdf)
  const render = options.renderedPdf === undefined
    ? { status: 'unavailable' as const, renderer: null, attempts: [] }
    : {
      status: 'rendered' as const,
      renderer: 'xelatex' as const,
      attempts: [{
        renderer: 'xelatex' as const,
        inputPath: reportTexPath,
        inputSha256: sha256Text(reportTexText),
        availability: 'available' as const,
        executablePath: '/tools/xelatex',
        toolVersion: 'XeLaTeX test',
        status: 'rendered' as const,
        outputPath: pdfPath,
        outputSha256: pdfSha256,
        exitCode: 0,
        signal: null,
        stdoutLossy: false,
        stderrLossy: false,
        diagnostic: null,
      }],
    }
  const manifest = createArxivDigestManifest({
    evidence: evidenceDocument,
    reportPath,
    reportTexPath,
    pdfPath: options.renderedPdf === undefined ? null : pdfPath,
    evidencePath,
    qualityInputPath,
    assetIndexPath,
    manifestPath,
    reportSha256: reportHash,
    reportTexSha256: sha256Text(reportTexText),
    pdfSha256,
    render,
    evidenceSha256: sha256Text(evidenceText),
    qualityInputSha256: sha256Text(serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidenceDocument))),
    assetIndexSha256: sha256Text(assetIndexText),
  })
  await mkdir(join(root, runDirectory), { recursive: true })
  await writeFile(join(root, reportPath), reportText)
  await writeFile(join(root, reportTexPath), reportTexText)
  const qualityInputText = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidenceDocument))
  await writeFile(join(root, evidencePath), evidenceText)
  await writeFile(join(root, qualityInputPath), qualityInputText)
  await writeFile(join(root, assetIndexPath), assetIndexText)
  if (options.renderedPdf !== undefined) await writeFile(join(root, pdfPath), options.renderedPdf)
  if (options.withAsset) {
    await mkdir(join(root, runDirectory, 'figures', '2608.00001'), { recursive: true })
    await writeFile(join(root, assetPayloadPath), assetBytes)
  }
  await writeFile(join(root, manifestPath), serializeArxivDigestManifest(manifest))
  if (options.extraRun) {
    const duplicateRunId = `${runId.slice(0, -1)}1`
    const duplicateDirectory = `arxiv-digests/${startDate}_${endDate}/${duplicateRunId}`
    await mkdir(join(root, duplicateDirectory), { recursive: true })
    await writeFile(join(root, `${duplicateDirectory}/report.md`), reportText)
    await writeFile(join(root, `${duplicateDirectory}/report.tex`), reportTexText)
    await writeFile(join(root, `${duplicateDirectory}/evidence.json`), evidenceText)
    const duplicateAssetIndexPath = `${duplicateDirectory}/asset-index.json`
    const duplicateAssetIndexText = serializeArxivDigestAssetIndex({
      schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
      version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
      generatedAt: evidenceDocument.generatedAt,
      runId: duplicateRunId as never,
      assets: [],
    })
    await writeFile(join(root, `${duplicateDirectory}/quality-input.json`), qualityInputText)
    await writeFile(join(root, duplicateAssetIndexPath), duplicateAssetIndexText)
    await writeFile(join(root, `${duplicateDirectory}/manifest.json`), serializeArxivDigestManifest({
      ...manifest,
      runId: duplicateRunId as never,
      run: { ...manifest.run, runId: duplicateRunId as never },
      artifacts: {
        ...manifest.artifacts,
        reportPath: `${duplicateDirectory}/report.md`,
        reportTexPath: `${duplicateDirectory}/report.tex`,
        pdfPath: null,
        evidencePath: `${duplicateDirectory}/evidence.json`,
        qualityInputPath: `${duplicateDirectory}/quality-input.json`,
        assetIndexPath: duplicateAssetIndexPath,
        assetIndexSha256: sha256Text(duplicateAssetIndexText),
        manifestPath: `${duplicateDirectory}/manifest.json`,
      },
    }))
  }
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: root })
  return { ctx, root }
}

const selector = () => parseArxivDigestArtifactSelector({ runId })

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('arXiv digest delivery artifact validation', () => {
  it('selects the canonical pair by run id and verifies both manifest hashes', async () => {
    const { ctx, root } = await setup()
    const result = await validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal)
    expect(result.basenames).toEqual(['report.md', 'evidence.json'])
    expect(result.manifestDocument.runId).toBe(runId)
    expect(ctx.fs.contains(await ctx.fs.resolve(root), result.report)).toBe(true)
  })

  it('selects a completed pair by either artifact hash', async () => {
    const { ctx, root } = await setup()
    const manifest = JSON.parse(
      await ctx.fs.readText(await ctx.fs.resolve(join(root, manifestPath))),
    ) as { artifacts: { reportSha256: string; evidenceSha256: string } }
    const report = await validateArxivDigestArtifacts(
      ctx,
      session(root),
      parseArxivDigestArtifactSelector({ reportSha256: manifest.artifacts.reportSha256 }),
      1_000_000,
      new AbortController().signal,
    )
    expect(report.manifestDocument.runId).toBe(runId)
    const evidence = await validateArxivDigestArtifacts(
      ctx,
      session(root),
      parseArxivDigestArtifactSelector({ evidenceSha256: manifest.artifacts.evidenceSha256 }),
      1_000_000,
      new AbortController().signal,
    )
    expect(evidence.manifestDocument.runId).toBe(runId)
  })

  it('accepts a valid rendered PDF recorded by the manifest', async () => {
    const { ctx, root } = await setup('# Digest\n', { renderedPdf: validPdf })
    const result = await validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal)

    expect(result.pdf?.displayPath).toBe(join(root, pdfPath))
    expect(await readFile(join(root, pdfPath))).toEqual(Buffer.from(validPdf))
  })

  it('rejects a TeX report whose manifest hash was rewritten after tampering', async () => {
    const { ctx, root } = await setup()
    const alteredTex = '% not the canonical TeX projection\n'
    await writeFile(join(root, reportTexPath), alteredTex)
    const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8')) as { artifacts: { reportTexSha256: string } }
    manifest.artifacts.reportTexSha256 = sha256Text(alteredTex)
    await writeFile(join(root, manifestPath), serializeArxivDigestManifest(manifest as never))

    await expectCode(validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects a Markdown report whose evidence and manifest hashes were rewritten after tampering', async () => {
    const { ctx, root } = await setup()
    const alteredReport = '# altered but internally hashed\n'
    const alteredEvidence = evidence(sha256Text(alteredReport))
    const alteredEvidenceText = serializeArxivDigestEvidence(alteredEvidence)
    const alteredQualityInput = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(alteredEvidence))
    const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8')) as {
      artifacts: { reportSha256: string; evidenceSha256: string; qualityInputSha256: string }
    }
    manifest.artifacts.reportSha256 = sha256Text(alteredReport)
    manifest.artifacts.evidenceSha256 = sha256Text(alteredEvidenceText)
    manifest.artifacts.qualityInputSha256 = sha256Text(alteredQualityInput)
    await writeFile(join(root, reportPath), alteredReport)
    await writeFile(join(root, evidencePath), alteredEvidenceText)
    await writeFile(join(root, qualityInputPath), alteredQualityInput)
    await writeFile(join(root, manifestPath), serializeArxivDigestManifest(manifest as never))

    await expectCode(validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects an absent rendered PDF and an unexpected non-rendered PDF', async () => {
    const rendered = await setup('# Digest\n', { renderedPdf: validPdf })
    await rm(join(rendered.root, pdfPath))
    await expectCode(validateArxivDigestArtifacts(rendered.ctx, session(rendered.root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISSING')

    const unavailable = await setup()
    await writeFile(join(unavailable.root, pdfPath), validPdf)
    await expectCode(validateArxivDigestArtifacts(unavailable.ctx, session(unavailable.root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects a tampered asset index and tampered archived payload', async () => {
    const indexCase = await setup()
    await writeFile(join(indexCase.root, assetIndexPath), '{}')
    await expectCode(validateArxivDigestArtifacts(indexCase.ctx, session(indexCase.root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')

    const payloadCase = await setup('# Digest\n', { withAsset: true })
    await writeFile(join(payloadCase.root, assetPayloadPath), Uint8Array.from([0]))
    await expectCode(validateArxivDigestArtifacts(payloadCase.ctx, session(payloadCase.root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects an asset index whose run id does not match the evidence run', async () => {
    const { ctx, root } = await setup()
    const mismatched = serializeArxivDigestAssetIndex({ schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA, version: ARXIV_DIGEST_ASSET_INDEX_VERSION, generatedAt: '2026-08-18T00:00:00.000Z', runId: ArxivDigestRunId('20260817T000000.000Z-123e4567-e89b-12d3-a456-426614174000'), assets: [] })
    await writeFile(join(root, assetIndexPath), mismatched)
    const manifestText = await readFile(join(root, manifestPath), 'utf8')
    const manifest = JSON.parse(manifestText) as { artifacts: { assetIndexSha256: string } }
    manifest.artifacts.assetIndexSha256 = sha256Text(mismatched)
    await writeFile(join(root, manifestPath), serializeArxivDigestManifest(manifest as never))
    await expectCode(validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects a mismatched report hash before delivery', async () => {
    const { ctx, root } = await setup()
    await writeFile(join(root, reportPath), '# changed\n')
    await expectCode(validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_MISMATCH')
  })

  it('rejects a symbolic-link artifact before resolving it', async () => {
    const { ctx, root } = await setup()
    const linkedReportPath = join(root, reportPath)
    const realPath = join(root, 'real-report.md')
    await rm(linkedReportPath)
    await writeFile(realPath, '# Digest\n')
    await symlink(realPath, linkedReportPath)
    await expectCode(validateArxivDigestArtifacts(ctx, session(root), selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_ARTIFACT_UNSAFE')
  })

  it('rejects an unmatched or ambiguous selector', async () => {
    const { ctx, root } = await setup()
    await expectCode(
      validateArxivDigestArtifacts(
        ctx,
        session(root),
        parseArxivDigestArtifactSelector({ reportSha256: 'c'.repeat(64) }),
        1_000_000,
        new AbortController().signal,
      ),
      'ARXIV_DELIVERY_RUN_NOT_FOUND',
    )
    const duplicate = await setup('# Digest\n', { extraRun: true })
    const reportHash = createHash('sha256').update(await readFile(join(duplicate.root, reportPath))).digest('hex')
    await expectCode(
      validateArxivDigestArtifacts(
        duplicate.ctx,
        session(duplicate.root),
        parseArxivDigestArtifactSelector({ reportSha256: reportHash }),
        1_000_000,
        new AbortController().signal,
      ),
      'ARXIV_DELIVERY_RUN_AMBIGUOUS',
    )
  })

  it('rejects a session without an absolute workspace', async () => {
    const { ctx, root } = await setup()
    const id = SessionId('missing-workspace')
    const noWorkspace = Session.create(id, undefined, { version: 0, id, createdAt: 0 })
    await expectCode(validateArxivDigestArtifacts(ctx, noWorkspace, selector(), 1_000_000, new AbortController().signal), 'ARXIV_DELIVERY_WORKSPACE_UNAVAILABLE')
    expect(root).toBeTruthy()
  })
})
