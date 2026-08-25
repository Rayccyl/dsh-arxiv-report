import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ArxivDigestEvidenceV3 } from '../src/artifact.ts'
import { createArxivDigestRunId } from '../src/run.ts'
import { finalizeArxivDigestReport, renderArxivDigestMarkdown } from '../src/report.ts'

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
    queries: [{
      term: 'agents',
      category: 'cs.AI',
      searchQuery: 'all:agents AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
      requestedAt: '2026-08-17T07:59:00.000Z',
      returnedCount: 2,
    }],
    discoveredPapers: 2,
    selectedPapers: 2,
    agentsStarted: 2,
    truncated: false,
  },
  selector: { status: 'completed', candidates: [], results: [], selectedPaperKeys: [], maxReviewPapers: 8, reviewCapApplied: false },
  papers: [
    {
      paper: {
        arxivId: '2608.00001',
        version: 2,
        title: 'Bounded *agent* workflows',
        summary: 'A study of bounded agent orchestration.',
        authors: ['A. Author'],
        submittedAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-02T00:00:00.000Z',
        categories: ['cs.AI'],
        primaryCategory: 'cs.AI',
        absUrl: 'https://arxiv.org/abs/2608.00001',
        pdfUrl: 'https://arxiv.org/pdf/2608.00001',
        provenance: [{
          term: 'agents',
          category: 'cs.AI',
          searchQuery: 'all:agents AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
        }],
      },
      status: 'completed',
      review: {
        recommendation: 'include',
        relevance: 'Direct match.',
        summary: 'Useful bounded workflow evidence.',
        sourceStatus: 'checked',
        evidenceStatus: 'verified',
        evidenceNotes: ['Repository was reachable.'],
        caveats: [],
        citations: [{ source: 'source', locator: 'main.tex', supports: 'Method description.' }],
      },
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
      evidenceAttempts: [],
    },
    {
      paper: {
        arxivId: '2608.00002',
        title: 'Failed child',
        summary: 'No review was returned.',
        authors: ['B. Author'],
        submittedAt: '2026-08-03T00:00:00.000Z',
        updatedAt: '2026-08-03T00:00:00.000Z',
        categories: ['cs.AI'],
        absUrl: 'https://arxiv.org/abs/2608.00002',
        provenance: [{
          term: 'agents',
          category: 'cs.AI',
          searchQuery: 'all:agents AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
        }],
      },
      status: 'failed',
      sourceAttempts: [],
      evidenceAttempts: [],
    },
  ],
  p5: { evidenceRecords: [], assets: [], implementationCards: [], clarificationCandidates: [] },
  revisions: { extractor: '1', reviewPrompt: '1', reportRenderer: '1' },
  report: { markdownSha256: null },
}


Object.assign(evidence, {
  selector: {
    status: 'completed',
    candidates: evidence.papers.map(item => item.paper),
    results: evidence.papers.map(item => ({
      paperKey: `${item.paper.arxivId}${item.paper.version === undefined ? '' : `v${item.paper.version}`}`,
      decision: 'include' as const,
      reason: 'Relevant candidate.',
      citations: [{ source: 'abstract' as const, locator: item.paper.absUrl, supports: 'Abstract scope.' }],
    })),
    selectedPaperKeys: evidence.papers.map(item => `${item.paper.arxivId}${item.paper.version === undefined ? '' : `v${item.paper.version}`}`),
    maxReviewPapers: 8,
    reviewCapApplied: false,
  },
})

describe('arXiv digest Markdown report', () => {
  it('renders a stable human-readable report only from evidence fields', () => {
    const markdown = renderArxivDigestMarkdown(evidence)
    expect(markdown).toContain('# arXiv Digest: 2026-08-01 to 2026-08-07')
    expect(markdown).toContain('### 1. Bounded \\*agent\\* workflows')
    expect(markdown).toContain('- Recommendation: **include**')
    expect(markdown).toContain('- source — main\\.tex — Method description\\.')
    expect(markdown).toContain('### 2. Failed child')
    expect(markdown).toContain('- Review status: **failed**')
    expect(markdown.endsWith('\n')).toBe(true)
  })

  it('does not render the stored report hash and produces identical bytes when only that hash differs', () => {
    const withHash = { ...evidence, report: { markdownSha256: 'a'.repeat(64) } }
    expect(renderArxivDigestMarkdown(withHash)).toBe(renderArxivDigestMarkdown(evidence))
    expect(renderArxivDigestMarkdown(withHash)).not.toContain('aaaaaaaa')
  })

  it('hashes the exact UTF-8 Markdown bytes and returns final evidence without mutating the draft', () => {
    const finalized = finalizeArxivDigestReport(evidence)
    const expected = createHash('sha256').update(finalized.markdown, 'utf8').digest('hex')
    expect(finalized.evidence.report.markdownSha256).toBe(expected)
    expect(evidence.report.markdownSha256).toBeNull()
    expect(renderArxivDigestMarkdown(finalized.evidence)).toBe(finalized.markdown)
  })
})
