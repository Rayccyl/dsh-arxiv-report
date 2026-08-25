import { describe, expect, it } from 'vitest'
import {
  ARXIV_DIGEST_QUALITY_INPUT_SCHEMA,
  ARXIV_DIGEST_QUALITY_INPUT_VERSION,
  buildArxivDigestQualityInput,
  createInitialArxivDigestP5Evidence,
  parseArxivDigestP5Evidence,
  parseArxivDigestQualityInput,
  serializeArxivDigestQualityInput,
  type ArxivDigestQualityInputV1,
} from '../src/quality.ts'
import type { ArxivDigestEvidenceV3 } from '../src/artifact.ts'
import { createArxivDigestRunId } from '../src/run.ts'

const runId = createArxivDigestRunId('2026-08-18T00:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')
const paper = {
  arxivId: '2608.00001',
  version: 2,
  title: 'Bounded agent workflows',
  summary: 'A bounded workflow study.',
  authors: ['A. Author'],
  submittedAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-02T00:00:00.000Z',
  categories: ['cs.AI'],
  primaryCategory: 'cs.AI',
  absUrl: 'https://arxiv.org/abs/2608.00001v2',
  pdfUrl: 'https://arxiv.org/pdf/2608.00001v2',
  provenance: [],
} as const
const paperId = '2608.00001v2'

function input(overrides: Partial<ArxivDigestQualityInputV1> = {}): ArxivDigestQualityInputV1 {
  return {
    schema: ARXIV_DIGEST_QUALITY_INPUT_SCHEMA,
    version: ARXIV_DIGEST_QUALITY_INPUT_VERSION,
    generatedAt: '2026-08-18T00:00:00.000Z',
    runId,
    dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
    queries: ['agents'],
    categories: ['cs.AI'],
    papers: [{ paper, status: 'failed' }],
    evidenceRecords: [],
    assets: [],
    implementationCards: [],
    clarificationCandidates: [],
    ...overrides,
  }
}

function evidence(): ArxivDigestEvidenceV3 {
  return {
    schema: 'dsh.arxiv-digest.evidence',
    version: 3,
    generatedAt: '2026-08-18T00:00:00.000Z',
    run: { runId, kind: 'initial' },
    request: { dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' }, queries: ['agents'], categories: ['cs.AI'] },
    discovery: { queries: [], discoveredPapers: 1, selectedPapers: 1, agentsStarted: 1, truncated: false },
    selector: { status: 'completed', candidates: [paper], results: [], selectedPaperKeys: [paperId], maxReviewPapers: 1, reviewCapApplied: false },
    papers: [{
      paper,
      status: 'completed',
      review: {
        recommendation: 'include', relevance: 'Relevant.', summary: 'Summary.', sourceStatus: 'checked', evidenceStatus: 'verified',
        evidenceNotes: [], caveats: ['Caveat.'], citations: [],
      },
      sourceAttempts: [], evidenceAttempts: [],
    }],
    p5: {
      evidenceRecords: [{
        evidenceId: 'e1' as never, paperId, kind: 'release-link', sourceType: 'project-page', source: 'https://example.test/project',
        summary: 'Observed project link.', observedAt: '2026-08-18T00:00:00.000Z', status: 'truncated',
      }],
      assets: [
        { paperId, field: 'code', status: 'substantive', evidenceIds: ['e1' as never], summary: 'Code is present.' },
        { paperId, field: 'data', status: 'placeholder', evidenceIds: [], summary: 'Placeholder only.' },
        { paperId, field: 'weights', status: 'releasePending', evidenceIds: [], summary: 'Release pending.' },
        { paperId, field: 'projectUrl', status: 'notFound', evidenceIds: [], summary: 'No project URL found.' },
      ],
      implementationCards: [],
      clarificationCandidates: [],
    },
    revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
    report: { markdownSha256: null },
  }
}

describe('arXiv digest P5 quality input', () => {
  it('round-trips stable JSON with one trailing newline', () => {
    const serialized = serializeArxivDigestQualityInput(input())
    expect(serialized.endsWith('\n')).toBe(true)
    expect(serialized.endsWith('\n\n')).toBe(false)
    expect(serializeArxivDigestQualityInput(parseArxivDigestQualityInput(serialized))).toBe(serialized)
  })

  it('rejects malformed JSON and unsupported schema versions', () => {
    expect(() => parseArxivDigestQualityInput('{')).toThrow('JSON')
    expect(() => parseArxivDigestQualityInput(JSON.stringify({ ...input(), version: 2 }))).toThrow('unsupported version')
    expect(() => parseArxivDigestQualityInput(JSON.stringify({ ...input(), schema: 'other' }))).toThrow('schema')
  })

  it('rejects duplicate evidence ids and dangling evidence references', () => {
    const record = { evidenceId: 'e1', paperId, kind: 'x', sourceType: 'tex', source: 'src/main.tex', summary: 'x', observedAt: '2026-08-18T00:00:00.000Z', status: 'unknown' } as never
    expect(() => parseArxivDigestQualityInput(JSON.stringify(input({ evidenceRecords: [record, record] })))).toThrow('unique')
    expect(() => parseArxivDigestQualityInput(JSON.stringify(input({ assets: [{ paperId, field: 'code', status: 'unknown', evidenceIds: ['missing' as never], summary: 'x' }] })))).toThrow('evidenceRecords')
  })

  it('keeps code, data, weights, and projectUrl statuses independent', () => {
    const parsed = parseArxivDigestP5Evidence({
      evidenceRecords: [],
      assets: [
        { paperId, field: 'code', status: 'substantive', evidenceIds: [], summary: 'code' },
        { paperId, field: 'data', status: 'placeholder', evidenceIds: [], summary: 'data' },
        { paperId, field: 'weights', status: 'releasePending', evidenceIds: [], summary: 'weights' },
        { paperId, field: 'projectUrl', status: 'notFound', evidenceIds: [], summary: 'url' },
      ],
      implementationCards: [], clarificationCandidates: [],
    }, new Map([[paperId, paper.title]]))
    expect(parsed.assets.map(asset => [asset.field, asset.status])).toEqual([
      ['code', 'substantive'], ['data', 'placeholder'], ['weights', 'releasePending'], ['projectUrl', 'notFound'],
    ])
  })

  it('creates four baseline unknown asset records per paper', () => {
    const created = createInitialArxivDigestP5Evidence([paper])
    expect(created.assets).toHaveLength(4)
    expect(created.assets.map(asset => asset.field)).toEqual(['code', 'data', 'weights', 'projectUrl'])
    expect(created.assets.every(asset => asset.status === 'unknown' && asset.evidenceIds.length === 0)).toBe(true)
  })

  it('accepts truncated evidence observations', () => {
    const built = buildArxivDigestQualityInput(evidence())
    expect(built.evidenceRecords[0]?.status).toBe('truncated')
    expect(built.assets.map(asset => asset.status)).toEqual(['substantive', 'placeholder', 'releasePending', 'notFound'])
  })

  it('rejects clarification candidates with non-fixed fields or non-canonical titles', () => {
    const candidate = { paperId, title: paper.title, field: 'code', evidenceSummary: 'Needs confirmation.' }
    expect(() => parseArxivDigestQualityInput(JSON.stringify(input({ clarificationCandidates: [{ ...candidate, extra: true }] as never })))).toThrow('not allowed')
    expect(() => parseArxivDigestQualityInput(JSON.stringify(input({ clarificationCandidates: [{ ...candidate, title: 'Other' }] as never })))).toThrow('canonical paper title')
  })

  it('projects review and P5 observations without quality policy conclusions', () => {
    const serialized = serializeArxivDigestQualityInput(buildArxivDigestQualityInput(evidence()))
    expect(serialized).toContain('"recommendation": "include"')
    expect(serialized).not.toMatch(/"(?:score|threshold|weight|quality|selected)"\s*:/)
    expect(serialized).not.toContain('high-quality')
  })
})
