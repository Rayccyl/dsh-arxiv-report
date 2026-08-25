import { describe, expect, it } from 'vitest'
import { createArxivDigestManifest, parseArxivDigestManifest, serializeArxivDigestManifest, sha256Text } from '../src/manifest.ts'
import { buildArxivDigestQualityInput, serializeArxivDigestQualityInput } from '../src/quality.ts'
import { createArxivDigestRunId } from '../src/run.ts'

const runId = createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')
const evidence = {
  schema: 'dsh.arxiv-digest.evidence' as const,
  version: 3 as const,
  generatedAt: '2026-08-17T08:00:00.000Z',
  run: { runId, kind: 'initial' as const },
  request: {
    dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
    queries: ['agents'],
    categories: ['cs.AI'],
  },
  discovery: {
    queries: [],
    discoveredPapers: 4,
    selectedPapers: 0,
    agentsStarted: 2,
    truncated: true,
  },
  selector: {
    status: 'completed' as const,
    candidates: [],
    results: [],
    selectedPaperKeys: [],
    maxReviewPapers: 8,
    reviewCapApplied: false,
  },
  papers: [],
  p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
  revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
  report: { markdownSha256: 'a'.repeat(64) },
}

describe('arXiv digest run manifest', () => {
  it('round-trips the completed run metadata and exact artifact hashes', () => {
    const report = '# report\n'
    const evidenceText = '{"evidence":true}\n'
    const manifest = createArxivDigestManifest({
      evidence,
      reportPath: 'report.md',
      reportTexPath: 'report.tex',
      pdfPath: null,
      evidencePath: 'evidence.json',
      qualityInputPath: 'quality-input.json',
      assetIndexPath: 'asset-index.json',
      manifestPath: 'manifest.json',
      reportSha256: sha256Text(report),
      reportTexSha256: sha256Text('\\documentclass{article}\\n'),
      pdfSha256: null,
      render: { status: 'unavailable', renderer: null, attempts: [] },
      evidenceSha256: sha256Text(evidenceText),
      qualityInputSha256: sha256Text(serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidence))),
      assetIndexSha256: sha256Text('{}\n'),
    })
    const serialized = serializeArxivDigestManifest(manifest)

    expect(parseArxivDigestManifest(serialized)).toEqual(manifest)
    expect(serializeArxivDigestManifest(parseArxivDigestManifest(serialized))).toBe(serialized)
    expect(manifest).toMatchObject({
      schema: 'dsh.arxiv-digest.manifest',
      version: 5,
      generatedAt: evidence.generatedAt,
      status: 'completed',
      request: evidence.request,
      counts: {
        discoveredPapers: evidence.discovery.discoveredPapers,
        selectedPapers: evidence.discovery.selectedPapers,
        agentsStarted: evidence.discovery.agentsStarted,
        truncated: evidence.discovery.truncated,
      },
      artifacts: {
        reportPath: 'report.md',
        reportTexPath: 'report.tex',
        pdfPath: null,
        evidencePath: 'evidence.json',
        assetIndexPath: 'asset-index.json',
        manifestPath: 'manifest.json',
        reportSha256: sha256Text(report),
        reportTexSha256: sha256Text('\\documentclass{article}\\n'),
        pdfSha256: null,
        render: { status: 'unavailable', renderer: null, attempts: [] },
        evidenceSha256: sha256Text(evidenceText),
        qualityInputPath: 'quality-input.json',
        qualityInputSha256: sha256Text(serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidence))),
        assetIndexSha256: sha256Text('{}\n'),
      },
    })
  })

  it('rebuilds parsed documents in stable field order', () => {
    const manifest = createArxivDigestManifest({
      evidence,
      reportPath: 'report.md',
      reportTexPath: 'report.tex',
      pdfPath: null,
      evidencePath: 'evidence.json',
      qualityInputPath: 'quality-input.json',
      assetIndexPath: 'asset-index.json',
      manifestPath: 'manifest.json',
      reportSha256: 'b'.repeat(64),
      reportTexSha256: 'f'.repeat(64),
      pdfSha256: null,
      render: { status: 'unavailable', renderer: null, attempts: [] },
      evidenceSha256: 'c'.repeat(64),
      qualityInputSha256: 'd'.repeat(64),
      assetIndexSha256: 'e'.repeat(64),
    })
    const unordered = JSON.stringify({
      artifacts: manifest.artifacts,
      counts: manifest.counts,
      request: manifest.request,
      status: manifest.status,
      generatedAt: manifest.generatedAt,
      run: manifest.run,
      papers: manifest.papers,
      runId: manifest.runId,
      version: manifest.version,
      schema: manifest.schema,
    })
    const serialized = serializeArxivDigestManifest(parseArxivDigestManifest(unordered))
    expect(serialized.indexOf('"schema"')).toBeLessThan(serialized.indexOf('"version"'))
    expect(serialized.indexOf('"version"')).toBeLessThan(serialized.indexOf('"runId"'))
    expect(serialized.indexOf('"runId"')).toBeLessThan(serialized.indexOf('"generatedAt"'))
  })

  it('rejects invalid status, hashes, and absolute artifact paths', () => {
    const manifest = createArxivDigestManifest({
      evidence,
      reportPath: 'report.md',
      reportTexPath: 'report.tex',
      pdfPath: null,
      evidencePath: 'evidence.json',
      qualityInputPath: 'quality-input.json',
      assetIndexPath: 'asset-index.json',
      manifestPath: 'manifest.json',
      reportSha256: 'b'.repeat(64),
      reportTexSha256: 'f'.repeat(64),
      pdfSha256: null,
      render: { status: 'unavailable', renderer: null, attempts: [] },
      evidenceSha256: 'c'.repeat(64),
      qualityInputSha256: 'd'.repeat(64),
      assetIndexSha256: 'e'.repeat(64),
    })
    expect(() => parseArxivDigestManifest(JSON.stringify({ ...manifest, status: 'running' })))
      .toThrow('$.status')
    expect(() => parseArxivDigestManifest(JSON.stringify({
      ...manifest,
      artifacts: { ...manifest.artifacts, evidenceSha256: 'not-a-hash' },
    }))).toThrow('evidenceSha256')
    expect(() => parseArxivDigestManifest(JSON.stringify({
      ...manifest,
      artifacts: { ...manifest.artifacts, reportPath: '/tmp/report.md' },
    }))).toThrow('reportPath')
  })
})
