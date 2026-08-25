import { describe, expect, it } from 'vitest'
import { createArxivDigestRunId } from '../src/run.ts'
import {
  parseArxivDigestEvidence,
  serializeArxivDigestEvidence,
  type ArxivDigestEvidenceV3,
} from '../src/artifact.ts'

const runId = createArxivDigestRunId('2026-08-17T08:00:00.000Z', '123e4567-e89b-12d3-a456-426614174000')

const evidence: ArxivDigestEvidenceV3 = {
  schema: 'dsh.arxiv-digest.evidence',
  version: 3,
  generatedAt: '2026-08-17T08:00:00.000Z',
  run: { runId, kind: 'initial' },
  request: {
    dateRange: { startDate: '2026-08-01', endDate: '2026-08-07' },
    queries: ['agent workflows'],
    categories: ['cs.AI'],
  },
  discovery: {
    queries: [{
      term: 'agent workflows',
      category: 'cs.AI',
      searchQuery: 'all:"agent workflows" AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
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
        title: 'Bounded agent workflows',
        summary: 'A study of bounded agent orchestration.',
        authors: ['A. Author'],
        submittedAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-02T00:00:00.000Z',
        categories: ['cs.AI'],
        primaryCategory: 'cs.AI',
        absUrl: 'https://arxiv.org/abs/2608.00001',
        pdfUrl: 'https://arxiv.org/pdf/2608.00001',
        provenance: [{
          term: 'agent workflows',
          category: 'cs.AI',
          searchQuery: 'all:"agent workflows" AND cat:cs.AI AND submittedDate:[202608010000 TO 202608072359]',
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
        caveats: ['Reachability is not release quality.'],
        citations: [
          { source: 'abstract', locator: 'https://arxiv.org/abs/2608.00001', supports: 'Scope.' },
          { source: 'source', locator: 'main.tex', supports: 'Method.' },
          { source: 'external', locator: 'https://github.com/acme/project', supports: 'Project link.' },
        ],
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
      evidenceAttempts: [{
        state: 'completed',
        sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
        evidence: [
          {
            kind: 'github',
            url: 'https://github.com/acme/project',
            sourcePath: 'main.tex',
            state: 'fetched',
            finalUrl: 'https://github.com/acme/project',
            statusCode: 200,
            contentKind: 'html',
            bodyTruncated: false,
            releasePendingLanguage: false,
          },
          {
            kind: 'huggingface',
            url: 'https://huggingface.co/acme/model',
            sourcePath: 'appendix.tex',
            state: 'failed',
            errorCode: 'WEB_FAILURE',
            errorMessage: 'fixture failure',
          },
        ],
        truncated: false,
      }],
    },
    {
      paper: {
        arxivId: '2608.00002',
        title: 'Failed review',
        summary: 'The child did not return structured output.',
        authors: ['B. Author'],
        submittedAt: '2026-08-03T00:00:00.000Z',
        updatedAt: '2026-08-03T00:00:00.000Z',
        categories: ['cs.LG'],
        absUrl: 'https://arxiv.org/abs/2608.00002',
        provenance: [],
      },
      status: 'failed',
      sourceAttempts: [{ state: 'failed', errorCode: 'ARXIV_SOURCE_FAILURE', errorMessage: 'fixture failure' }],
      evidenceAttempts: [{ state: 'failed', errorCode: 'WEB_FAILURE', errorMessage: 'fixture failure' }],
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

describe('arXiv digest evidence artifact', () => {
  it('round-trips every v3 evidence state through canonical pretty JSON', () => {
    const serialized = serializeArxivDigestEvidence(evidence)
    expect(serialized.endsWith('\n')).toBe(true)
    expect(parseArxivDigestEvidence(serialized)).toEqual(evidence)
    expect(serializeArxivDigestEvidence(parseArxivDigestEvidence(serialized))).toBe(serialized)
  })

  it('rebuilds parsed documents in canonical field order', () => {
    const unordered = JSON.stringify({
      report: evidence.report,
      revisions: evidence.revisions,
      papers: evidence.papers,
      p5: evidence.p5,
      discovery: evidence.discovery,
      request: evidence.request,
      generatedAt: evidence.generatedAt,
      run: evidence.run,
      selector: evidence.selector,
      version: evidence.version,
      schema: evidence.schema,
    })
    const serialized = serializeArxivDigestEvidence(parseArxivDigestEvidence(unordered))
    expect(serialized.indexOf('"schema"')).toBeLessThan(serialized.indexOf('"version"'))
    expect(serialized.indexOf('"version"')).toBeLessThan(serialized.indexOf('"generatedAt"'))
    expect(serialized.indexOf('"generatedAt"')).toBeLessThan(serialized.indexOf('"request"'))
  })

  it('rejects selector provenance and selection-integrity violations', () => {
    const first = evidence.selector.candidates[0]
    const firstResult = evidence.selector.results[0]
    if (first === undefined || firstResult === undefined) throw new Error('selector fixture is incomplete')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      selector: { ...evidence.selector, results: [{ ...firstResult, citations: [{ ...firstResult.citations[0], locator: 'https://arxiv.org/abs/wrong' }] }, ...evidence.selector.results.slice(1)] },
    }))).toThrow('candidate abstract URL')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      selector: { ...evidence.selector, selectedPaperKeys: ['unknown'] },
    }))).toThrow('must reference candidates')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      selector: {
        ...evidence.selector,
        selectedPaperKeys: [evidence.selector.selectedPaperKeys[0], evidence.selector.selectedPaperKeys[0]],
      },
    }))).toThrow('must not contain duplicates')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      selector: { ...evidence.selector, results: [{ ...firstResult, decision: 'exclude' }, ...evidence.selector.results.slice(1)] },
    }))).toThrow('must not contain excluded')
    expect(first.arxivId).toBe('2608.00001')
  })

  it('rejects foreign versions and invalid discriminated states', () => {
    expect(() => parseArxivDigestEvidence(JSON.stringify({ ...evidence, version: 1 })))
      .toThrow('unsupported version 1')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      papers: [{ ...evidence.papers[0], status: 'failed', review: evidence.papers[0]?.status === 'completed' ? evidence.papers[0].review : undefined }],
    }))).toThrow('failed paper must not contain review')
    expect(() => parseArxivDigestEvidence(JSON.stringify({
      ...evidence,
      papers: [{ ...evidence.papers[0], sourceAttempts: [{ state: 'unknown' }] }],
    }))).toThrow('sourceAttempts[0].state')
  })
})
