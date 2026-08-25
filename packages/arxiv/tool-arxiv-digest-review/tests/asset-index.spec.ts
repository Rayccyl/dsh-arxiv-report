import { describe, expect, it } from 'vitest'
import { createArxivDigestRunId } from '../src/run.ts'
import {
  ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
  ARXIV_DIGEST_ASSET_INDEX_VERSION,
  arxivDigestFigureDirectory,
  parseArxivDigestAssetIndex,
  renderArxivDigestEvidencePanel,
  serializeArxivDigestAssetIndex,
  type ArxivDigestAssetIndexV1,
} from '../src/asset-index.ts'

const runId = createArxivDigestRunId('2026-08-19T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')
const generatedAt = '2026-08-19T00:00:00.000Z'

function index(overrides: Partial<ArxivDigestAssetIndexV1> = {}): ArxivDigestAssetIndexV1 {
  return {
    schema: ARXIV_DIGEST_ASSET_INDEX_SCHEMA,
    version: ARXIV_DIGEST_ASSET_INDEX_VERSION,
    generatedAt,
    runId,
    assets: [{
      paperId: '2608.00001v2',
      figureId: 'figure-001',
      kind: 'paper-figure',
      status: 'archived',
      locator: 'main.tex:12',
      sourcePath: 'figures/result.png',
      archivePath: 'figures/2608.00001v2/figure-001.png',
      sha256: 'a'.repeat(64),
      mediaType: 'image/png',
    }],
    ...overrides,
  }
}

describe('arXiv digest asset index', () => {
  it('serializes a stable document with one trailing newline', () => {
    const text = serializeArxivDigestAssetIndex(index())
    expect(text.endsWith('\n')).toBe(true)
    expect(text.endsWith('\n\n')).toBe(false)
    expect(serializeArxivDigestAssetIndex(parseArxivDigestAssetIndex(text))).toBe(text)
    expect(JSON.parse(text).assets[0]).toEqual(index().assets[0])
  })

  it('rejects malformed schema, timestamps, hashes, duplicate ids, and unsafe paths', () => {
    const cases: unknown[] = [
      { ...index(), version: 2 },
      { ...index(), generatedAt: '2026-08-19T00:00:00Z' },
      { ...index(), assets: [{ ...index().assets[0], sha256: 'A'.repeat(64) }] },
      { ...index(), assets: [index().assets[0], index().assets[0]] },
      { ...index(), assets: [{ ...index().assets[0], archivePath: '../figure.png' }] },
      { ...index(), assets: [{ ...index().assets[0], sourcePath: 'C:\\figure.png' }] },
      { ...index(), assets: [{ ...index().assets[0], archivePath: '/tmp/figure.png' }] },
      { ...index(), assets: [{ ...index().assets[0], archivePath: 'figures/./figure.png' }] },
    ]
    for (const value of cases) expect(() => parseArxivDigestAssetIndex(JSON.stringify(value))).toThrow('invalid arXiv digest asset index')
    expect(() => parseArxivDigestAssetIndex('{')).toThrow('not valid JSON')
  })

  it('requires archived entries to carry exact payload metadata and unarchived entries to omit it', () => {
    expect(() => parseArxivDigestAssetIndex(JSON.stringify({ ...index(), assets: [{ ...index().assets[0], archivePath: undefined }] }))).toThrow('archived assets require')
    expect(() => parseArxivDigestAssetIndex(JSON.stringify({ ...index(), assets: [{ ...index().assets[0], status: 'not-available', archivePath: undefined, sha256: undefined, diagnostic: 'not retained' }] }))).not.toThrow()
    expect(() => parseArxivDigestAssetIndex(JSON.stringify({ ...index(), assets: [{ ...index().assets[0], status: 'not-available', diagnostic: 'not retained' }] }))).toThrow('unarchived assets must not contain')
    expect(() => parseArxivDigestAssetIndex(JSON.stringify({ ...index(), assets: [{ ...index().assets[0], status: 'failed', archivePath: undefined, sha256: undefined, diagnostic: 'failed' }] }))).not.toThrow()
  })

  it('accepts evidence panels and all registered media types', () => {
    const assets = (['application/pdf', 'image/png', 'image/jpeg', 'application/postscript', 'image/svg+xml'] as const).map((mediaType, index) => ({
      paperId: '2608.00001v2', figureId: `figure-${index + 1}`, kind: 'evidence-panel' as const, status: 'not-available' as const, locator: 'source', mediaType, diagnostic: 'not retained',
    }))
    expect(parseArxivDigestAssetIndex(JSON.stringify(index({ assets }))).assets).toEqual(assets)
  })

  it('derives safe figure directories and labels generated fallback SVGs as evidence panels', () => {
    expect(arxivDigestFigureDirectory('2608.00001v2')).toBe('figures/2608.00001v2')
    expect(arxivDigestFigureDirectory('2608:00001/v2')).toBe('figures/2608-00001-v2')
    const svg = renderArxivDigestEvidencePanel('2608.00001v2')
    expect(svg).toContain('Evidence panel')
    expect(svg).toContain('No paper figure was referenced')
    expect(svg).toContain('2608.00001v2')
  })
})
