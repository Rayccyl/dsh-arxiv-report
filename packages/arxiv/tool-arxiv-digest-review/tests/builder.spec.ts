import { describe, expect, it } from 'vitest'
import type { ArxivDiscoveryResult, ArxivPaper } from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivDigestObservedAttempts, ArxivDigestWorkflowReviewItem } from '../src/builder.ts'
import { buildArxivDigestEvidence } from '../src/builder.ts'
import { createArxivDigestRunId } from '../src/run.ts'

const runId = createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')

const searchQuery = 'all:agents AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]'
const dateRange = { startDate: '2026-08-01', endDate: '2026-08-07' }
const paper: ArxivPaper = {
  arxivId: '2608.00001',
  version: 2,
  title: 'Bounded agent workflows',
  summary: 'A study of bounded agent orchestration.',
  authors: ['A. Author'],
  submittedAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-02T00:00:00.000Z',
  categories: ['cs.AI'],
  primaryCategory: 'cs.AI',
  absUrl: 'https://arxiv.org/abs/2608.00001',
  pdfUrl: 'https://arxiv.org/pdf/2608.00001',
  provenance: [{ term: 'agents', category: 'cs.AI', searchQuery, dateRange, pageStart: 0 }],
}
const discovery: ArxivDiscoveryResult = {
  request: {
    dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
    queries: ['agents'],
    categories: ['cs.AI'],
  },
  queries: [{ term: 'agents', category: 'cs.AI', searchQuery, dateRange, pageStart: 0, pageSize: 10, requestedAt: '2026-08-17T07:59:00.000Z', returnedCount: 1, pageFull: false }],
  papers: [paper],
  truncated: true,
  truncationReasons: ['max-pages-per-query'],
}
const completedReview = {
  recommendation: 'include' as const,
  relevance: 'Direct match.',
  summary: 'Useful bounded workflow evidence.',
  sourceStatus: 'checked' as const,
  evidenceStatus: 'verified' as const,
  evidenceNotes: ['Repository was reachable.'],
  caveats: [],
  citations: [
    { source: 'abstract' as const, locator: paper.absUrl, supports: 'Scope.' },
    { source: 'source' as const, locator: 'main.tex', supports: 'Method.' },
    { source: 'external' as const, locator: 'https://github.com/acme/project', supports: 'Project link.' },
  ],
}
function workflowPaper(value: ArxivPaper) {
  return {
    arxivId: value.arxivId,
    ...(value.version === undefined ? {} : { version: value.version }),
    title: value.title,
    summary: value.summary,
    authors: [...value.authors],
    submittedAt: value.submittedAt,
    updatedAt: value.updatedAt,
    categories: [...value.categories],
    ...(value.primaryCategory === undefined ? {} : { primaryCategory: value.primaryCategory }),
    absUrl: value.absUrl,
    ...(value.pdfUrl === undefined ? {} : { pdfUrl: value.pdfUrl }),
    provenance: value.provenance.map(item => ({ ...item })),
  }
}

const review: ArxivDigestWorkflowReviewItem = {
  paper: workflowPaper(paper),
  status: 'completed',
  review: completedReview,
}
const attempts: ArxivDigestObservedAttempts = {
  sourceAttempts: [{
    state: 'retrieved',
    sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
    format: 'gzip-tar',
    compressedBytes: 120,
    decompressedBytes: 420,
    entriesSeen: 3,
    retainedTextBytes: 300,
    files: [{ path: 'main.tex', byteLength: 300 }],
    truncated: false,
  }],
  evidenceAttempts: [{
    state: 'completed',
    sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
    evidence: [{
      kind: 'github',
      url: 'https://github.com/acme/project',
      sourcePath: 'main.tex',
      state: 'fetched',
      finalUrl: 'https://github.com/acme/project/',
      statusCode: 200,
      contentKind: 'html',
      bodyTruncated: false,
      releasePendingLanguage: false,
    }],
    truncated: false,
  }],
}


function selectorFor(source: ArxivDiscoveryResult, selected: readonly ArxivPaper[] = source.papers) {
  const selectedKeys = new Set(selected.map(value => `${value.arxivId}${value.version === undefined ? '' : `v${value.version}`}`))
  return {
    status: 'completed' as const,
    candidates: source.papers.map(value => workflowPaper(value)),
    results: source.papers.map(value => ({
      paperKey: `${value.arxivId}${value.version === undefined ? '' : `v${value.version}`}`,
      decision: selectedKeys.has(`${value.arxivId}${value.version === undefined ? '' : `v${value.version}`}`) ? 'include' as const : 'exclude' as const,
      reason: selectedKeys.has(`${value.arxivId}${value.version === undefined ? '' : `v${value.version}`}`) ? 'Relevant candidate.' : 'Not selected.',
      citations: [{ source: 'abstract' as const, locator: value.absUrl, supports: 'Abstract scope.' }],
    })),
    selectedPaperKeys: selected.map(value => `${value.arxivId}${value.version === undefined ? '' : `v${value.version}`}`),
    maxReviewPapers: 8,
    reviewCapApplied: false,
  }
}

function build(overrides: Partial<Parameters<typeof buildArxivDigestEvidence>[0]> = {}) {
  return buildArxivDigestEvidence({
    discovery,
    selector: selectorFor(discovery),
    selectedPapers: [paper],
    agentsStarted: 1,
    reviews: [review],
    attemptsByPaper: { '2608.00001v2': attempts },
    generatedAt: '2026-08-17T08:00:00.000Z',
    run: { runId, kind: 'initial' },
    ...overrides,
  })
}

describe('arXiv digest evidence builder', () => {
  it('preserves complete discovery, paper, review, and observed-tool provenance', () => {
    const artifact = build()
    expect(artifact.request).toEqual(discovery.request)
    expect(artifact.discovery).toEqual({
      queries: discovery.queries,
      truncationReasons: ['max-pages-per-query'],
      discoveredPapers: 1,
      selectedPapers: 1,
      agentsStarted: 1,
      truncated: true,
    })
    expect(artifact.papers[0]).toEqual({
      paper,
      status: 'completed',
      review: completedReview,
      sourceAttempts: attempts.sourceAttempts,
      evidenceAttempts: attempts.evidenceAttempts,
    })
    expect(artifact.revisions).toEqual({ extractor: '1', reviewPrompt: '1', reportRenderer: '1' })
    expect(artifact.report.markdownSha256).toBeNull()
  })

  it('retains failed reviews and marks prefix selection truncation', () => {
    const { version: _paperVersion, ...paperWithoutVersion } = paper
    const second: ArxivPaper = { ...paperWithoutVersion, arxivId: '2608.00002', absUrl: 'https://arxiv.org/abs/2608.00002' }
    const expanded = { ...discovery, papers: [paper, second] }
    const failed: ArxivDigestWorkflowReviewItem = {
      paper: workflowPaper(second),
      status: 'failed',
    }
    const artifact = build({
      discovery: expanded,
      selector: selectorFor(expanded, [second]),
      selectedPapers: [second],
      reviews: [failed],
      attemptsByPaper: {},
    })
    expect(artifact.discovery).toMatchObject({ discoveredPapers: 2, selectedPapers: 1, truncated: true })
    expect(artifact.papers).toEqual([{
      paper: second,
      status: 'failed',
      sourceAttempts: [],
      evidenceAttempts: [],
    }])
  })

  it.each([
    { source: 'abstract' as const, locator: 'https://arxiv.org/abs/other', failure: 'abstract citation' },
    { source: 'source' as const, locator: 'missing.tex', failure: 'source citation' },
    { source: 'external' as const, locator: 'https://github.com/other/project', failure: 'external citation' },
  ])('rejects a dangling $source citation', ({ source, locator, failure }) => {
    const bad: ArxivDigestWorkflowReviewItem = {
      paper: review.paper,
      status: 'completed',
      review: { ...completedReview, citations: [{ source, locator, supports: 'unsupported claim' }] },
    }
    expect(() => build({ reviews: [bad] })).toThrow(failure)
  })

  it('rejects workflow paper drift and paper provenance absent from executed queries', () => {
    expect(() => build({ reviews: [{ ...review, paper: { ...review.paper, title: 'Changed title' } }] }))
      .toThrow('workflow paper does not match selected paper')
    const ungrounded: ArxivPaper = { ...paper, provenance: [{ term: 'other', category: 'cs.AI', searchQuery, dateRange, pageStart: 0 }] }
    expect(() => build({ discovery: { ...discovery, papers: [ungrounded] }, selectedPapers: [ungrounded] }))
      .toThrow('paper provenance does not match an executed query')
  })
})
