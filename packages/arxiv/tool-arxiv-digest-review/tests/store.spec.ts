import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { ArxivDigestEvidenceV3 } from '../src/artifact.ts'
import { createArxivDigestRunId } from '../src/run.ts'
import { persistArxivDigestArtifacts, persistArxivDigestEvidenceArtifact, type ArxivDigestAssetArchive } from '../src/store.ts'
import { parseArxivDigestEvidence } from '../src/artifact.ts'
import { sha256Text } from '../src/manifest.ts'
import { parseArxivDigestAssetIndex, sha256AssetBytes } from '../src/asset-index.ts'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from '../src/quality.ts'

const roots: string[] = []
const validPdf = new TextEncoder().encode('%PDF-1.7\nrendered digest\n%%EOF\n')

const figureBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
const assetArchive: ArxivDigestAssetArchive = {
  assets: [{
    paperId: '2608.00001v2',
    figureId: 'figure-1',
    kind: 'paper-figure',
    status: 'archived',
    locator: 'paper/main.tex:12',
    sourcePath: 'paper/figure.png',
    archivePath: 'figures/2608.00001v2/figure-1.png',
    sha256: sha256AssetBytes(figureBytes),
    mediaType: 'image/png',
  }],
  payloads: [{ archivePath: 'figures/2608.00001v2/figure-1.png', bytes: figureBytes }],
}

const runId = createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')

const evidence: ArxivDigestEvidenceV3 = {
  schema: 'dsh.arxiv-digest.evidence',
  version: 3,
  generatedAt: '2026-08-17T08:00:00.000Z',
  run: { runId, kind: 'initial' },
  request: {
    dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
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
  selector: { status: 'completed', candidates: [], results: [], selectedPaperKeys: [], maxReviewPapers: 8, reviewCapApplied: false },
  papers: [],
  p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
  revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
  report: { markdownSha256: null },
}

function session(cwd?: string): Session {
  const id = SessionId('artifact-session')
  return Session.create(id, undefined, {
    version: 0,
    id,
    createdAt: 0,
    ...(cwd === undefined ? {} : { cwd }),
  })
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-artifact-'))
  roots.push(root)
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  return { ctx, root }
}

function outputReader() {
  return { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }
}

function successfulHandle(done: Promise<{ readonly exitCode: number; readonly signal: null }>): SubprocessHandle {
  const reader = outputReader()
  return {
    pid: 1,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    collected: { stdout: reader, stderr: reader },
    done,
    terminate: () => {},
    waitForExit: async () => true,
  }
}

function installSuccessfulPdfRenderer(ctx: Context, root: string): void {
  Object.defineProperty(ctx, 'subprocess', {
    value: {
      resolveExecutable: async () => '/tools/xelatex',
      spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
        if (spec.argv.includes('--version')) return successfulHandle(Promise.resolve({ exitCode: 0, signal: null }))
        const stagingPath = join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.rendered.pdf')
        return successfulHandle(writeFile(stagingPath, validPdf).then(() => ({ exitCode: 0, signal: null })))
      },
    },
  })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('arXiv digest artifact persistence', () => {
  it('persists only canonical evidence when the standalone producer is called', async () => {
    const { ctx, root } = await setup()
    const result = await persistArxivDigestEvidenceArtifact(ctx, session(root), evidence, runId)

    expect(result.evidencePath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/evidence.json'))
    expect(result.evidenceSha256).toBe(sha256Text(await readFile(result.evidencePath, 'utf8')))
    expect(parseArxivDigestEvidence(await readFile(result.evidencePath, 'utf8'))).toEqual(evidence)
    await expect(access(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.md'))).rejects.toThrow()
    await expect(access(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/manifest.json'))).rejects.toThrow()
  })

  it('rejects standalone evidence persistence before resolving when run identity or cwd is invalid', async () => {
    const { ctx, root } = await setup()
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await expect(persistArxivDigestEvidenceArtifact(ctx, session(root), evidence, createArxivDigestRunId('2026-08-17T08:00:01.000Z', '123e4567-e89b-12d3-a456-426614174000'))).rejects.toThrow('runId')
    await expect(persistArxivDigestEvidenceArtifact(ctx, session(), evidence, runId)).rejects.toThrow('session cwd')
    expect(resolve).not.toHaveBeenCalled()
  })

  it('writes Markdown before canonical evidence in the session workspace and returns paths and hash', async () => {
    const { ctx, root } = await setup()
    const writes: string[] = []
    const originalText = ctx.fs.writeText.bind(ctx.fs)
    const originalBytes = ctx.fs.writeBytes.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'writeText').mockImplementation(async (target, ...args) => {
      writes.push(basename(target.displayPath))
      return await originalText(target, ...args)
    })
    vi.spyOn(ctx.fs, 'writeBytes').mockImplementation(async (target, ...args) => {
      writes.push(basename(target.displayPath))
      return await originalBytes(target, ...args)
    })

    const result = await persistArxivDigestArtifacts(ctx, session(root), evidence, runId, assetArchive)

    expect(writes).toEqual(['report.md', 'evidence.json', 'quality-input.json', 'figure-1.png', 'asset-index.json', 'report.tex', 'manifest.json'])
    expect(result.reportPath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.md'))
    expect(result.evidencePath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/evidence.json'))
    expect(result.assetIndexPath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/asset-index.json'))
    expect(result.manifestPath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/manifest.json'))
    const markdown = await readFile(result.reportPath, 'utf8')
    const reportTex = await readFile(result.reportTexPath, 'utf8')
    const evidenceText = await readFile(result.evidencePath, 'utf8')
    const stored = JSON.parse(evidenceText) as ArxivDigestEvidenceV3
    const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')) as { artifacts: { reportPath: string; evidencePath: string; qualityInputPath: string; assetIndexPath: string; manifestPath: string; reportSha256: string; evidenceSha256: string; qualityInputSha256: string; assetIndexSha256: string }; status: string }
    const qualityInput = await readFile(result.qualityInputPath, 'utf8')
    const assetIndex = await readFile(result.assetIndexPath, 'utf8')
    expect(stored.report.markdownSha256).toBe(result.markdownSha256)
    expect(manifest.status).toBe('completed')
    expect(manifest.artifacts).toEqual({
      reportPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.md',
      reportTexPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.tex',
      pdfPath: null,
      evidencePath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/evidence.json',
      qualityInputPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/quality-input.json',
      assetIndexPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/asset-index.json',
      manifestPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/manifest.json',
      reportSha256: result.markdownSha256,
      reportTexSha256: sha256Text(reportTex),
      pdfSha256: null,
      render: { status: 'unavailable', renderer: null, attempts: [] },
      evidenceSha256: result.evidenceSha256,
      qualityInputSha256: result.qualityInputSha256,
      assetIndexSha256: result.assetIndexSha256,
    })
    expect(result.markdownSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.evidenceSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.qualityInputSha256).toBe(sha256Text(qualityInput))
    expect(result.assetIndexSha256).toBe(sha256Text(assetIndex))
    expect(parseArxivDigestAssetIndex(assetIndex).assets).toEqual(assetArchive.assets)
    expect(await readFile(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/figures/2608.00001v2/figure-1.png'))).toEqual(Buffer.from(figureBytes))
    expect(qualityInput).toBe(serializeArxivDigestQualityInput(buildArxivDigestQualityInput(stored)))
    expect(markdown).toContain('# arXiv Digest: 2026-08-01 to 2026-08-07')
    expect(reportTex).toContain('\\documentclass[11pt]{article}')
    expect(result.pdfPath).toBeNull()
    expect(result.render.status).toBe('unavailable')
  })

  it('writes a validated rendered PDF before committing the manifest', async () => {
    const { ctx, root } = await setup()
    installSuccessfulPdfRenderer(ctx, root)
    const writes: string[] = []
    const originalBytes = ctx.fs.writeBytes.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'writeBytes').mockImplementation(async (target, ...args) => {
      writes.push(basename(target.displayPath))
      return await originalBytes(target, ...args)
    })

    const result = await persistArxivDigestArtifacts(ctx, session(root), evidence, runId, assetArchive, {
      config: {
        xelatexCommand: 'xelatex',
        pandocCommand: 'pandoc',
        timeoutMs: 1_000,
        graceMs: 50,
        outputMaxBytes: 4_096,
        maxPdfBytes: 1_000_000,
      },
    })
    const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')) as {
      artifacts: { pdfPath: string | null; pdfSha256: string | null; render: { status: string; renderer: string | null } }
    }

    expect(result.pdfPath).toBe(join(root, 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.pdf'))
    expect(await readFile(result.pdfPath!)).toEqual(Buffer.from(validPdf))
    expect(writes).toEqual(['figure-1.png', 'report.pdf'])
    expect(manifest.artifacts).toMatchObject({
      pdfPath: 'arxiv-digests/2026-08-01_2026-08-07/20260817T080000.000Z-123e4567-e89b-12d3-a456-426614174000/report.pdf',
      pdfSha256: result.pdfSha256,
      render: { status: 'rendered', renderer: 'xelatex' },
    })
  })

  it('fails before resolving or writing when the calling session has no cwd', async () => {
    const { ctx } = await setup()
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await expect(persistArxivDigestArtifacts(ctx, session(), evidence, runId)).rejects.toThrow('session cwd')
    expect(resolve).not.toHaveBeenCalled()
  })

  it('never writes the evidence commit marker when the Markdown write fails', async () => {
    const { ctx, root } = await setup()
    const write = vi.spyOn(ctx.fs, 'writeText').mockRejectedValueOnce(new Error('report write failed'))
    await expect(persistArxivDigestArtifacts(ctx, session(root), evidence, runId)).rejects.toThrow('report write failed')
    expect(write).toHaveBeenCalledTimes(1)
  })
})
