import { describe, expect, it } from 'vitest'
import type { ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import { analyzeArxivDigestSource } from '../src/source-analysis.ts'
import type { ArxivDigestEvidencePaper } from '../src/artifact.ts'

const observedAt = '2026-08-19T00:00:00.000Z'
const paper: ArxivDigestEvidencePaper = {
  arxivId: '2608.00001', version: 2, title: 'A model architecture with experiments', summary: 'We study training and evaluation.', authors: ['A. Author'],
  submittedAt: observedAt, updatedAt: observedAt, categories: ['cs.AI'], primaryCategory: 'cs.AI', absUrl: 'https://arxiv.org/abs/2608.00001', pdfUrl: 'https://arxiv.org/pdf/2608.00001', provenance: [],
}

function source(files: ArxivSourceResult['files'], assets: ArxivSourceResult['assets'] = []): ArxivSourceResult {
  return { request: paper.version === undefined ? { arxivId: paper.arxivId } : { arxivId: paper.arxivId, version: paper.version }, sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2', requestedAt: observedAt, format: 'gzip-tar', compressedBytes: 10, decompressedBytes: 20, entriesSeen: files.length + assets.length, retainedTextBytes: files.reduce((sum, file) => sum + file.byteLength, 0), retainedAssetBytes: assets.reduce((sum, asset) => sum + asset.byteLength, 0), files, assets }
}

function file(path: string, text: string) { return { path, text, byteLength: new TextEncoder().encode(text).byteLength } }
function asset(path: string, bytes: Uint8Array, mediaType: ArxivSourceResult['assets'][number]['mediaType']) { return { path, bytes, byteLength: bytes.byteLength, mediaType } }

describe('arXiv TeX source analysis', () => {
  it('selects the main TeX file, follows nested includes, captures appendix locators, and archives exact image bytes', () => {
    const bytes = Uint8Array.from([137, 80, 78, 71])
    const result = analyzeArxivDigestSource(paper, source([
      file('main.tex', String.raw`% \documentclass{commented}
\documentclass{article}
\begin{document}
\section{Introduction}
\input{sections/method}
\appendix
\include{appendix}
\end{document}`),
      file('sections/method.tex', String.raw`\subsection{Architecture}
The model uses a transformer.
\includegraphics[width=0.5\textwidth]{figures/plot}`),
      file('appendix.tex', String.raw`\section{Training Details}
We use batch size 32 and learning rate 1e-4.`),
    ], [asset('sections/figures/plot.png', bytes, 'image/png')]), observedAt)
    expect(result.implementationCard.status).toBe('completed')
    expect(result.implementationCard.fields.architecture).toContain('Architecture')
    expect(result.implementationCard.fields.training).toContain('batch size')
    expect(result.implementationCard.locators.architecture).toBe('sections/method.tex:1')
    expect(result.implementationCard.locators.training).toBe('appendix.tex:2')
    expect(result.figureAssets).toEqual([expect.objectContaining({ kind: 'paper-figure', status: 'archived', sourcePath: 'sections/figures/plot.png', mediaType: 'image/png', locator: 'sections/method.tex:3' })])
    expect(result.assetPayloads).toHaveLength(1)
    expect(result.assetPayloads[0]?.bytes).toEqual(bytes)
    expect(result.evidenceRecords.some(record => record.kind === 'tex-appendix-locator' && record.locator === 'appendix.tex:1')).toBe(true)
  })

  it('does not execute commands in comments and creates only an explicitly labeled panel without figure references', () => {
    const result = analyzeArxivDigestSource(paper, source([
      file('paper.ltx', String.raw`% \documentclass{bad}
\documentclass{article}
% \input{missing}
\begin{document}
\section{Experiments}
\end{document}`),
    ]), observedAt)
    expect(result.implementationCard.status).toBe('completed')
    expect(result.figureAssets).toEqual([expect.objectContaining({ figureId: 'evidence-panel', kind: 'evidence-panel', status: 'archived', mediaType: 'image/svg+xml' })])
    expect(new TextDecoder().decode(result.assetPayloads[0]?.bytes)).toContain('Evidence panel')
  })

  it('records referenced but unretained visual assets without fabricating bytes', () => {
    const result = analyzeArxivDigestSource(paper, source([file('main.tex', String.raw`\documentclass{article}
\begin{document}
\includegraphics{figures/missing}
\end{document}`)]), observedAt)
    expect(result.figureAssets).toEqual([expect.objectContaining({ status: 'not-available', diagnostic: expect.stringContaining('missing') })])
    expect(result.figureAssets[0]).not.toHaveProperty('sourcePath')
    expect(result.figureAssets[0]).not.toHaveProperty('archivePath')
    expect(result.figureAssets[0]).not.toHaveProperty('sha256')
    expect(result.assetPayloads).toEqual([])
  })

  it.each([
    ['missing include', [file('main.tex', String.raw`\documentclass{article}\input{missing}`)]],
    ['path traversal', [file('main.tex', String.raw`\documentclass{article}\input{../outside}`)]],
    ['absolute path', [file('main.tex', String.raw`\documentclass{article}\input{/outside}`)]],
    ['Windows path', [file('main.tex', String.raw`\documentclass{article}\input{sections\\method}`)]],
    ['missing main', [file('notes.tex', 'This is not a main file.')]],
  ])('isolates %s as one paper failure', (_label, files) => {
    const result = analyzeArxivDigestSource(paper, source(files), observedAt)
    expect(result.implementationCard.status).toBe('failed')
    expect(result.implementationCard.diagnostic).toBeTruthy()
    expect(result.evidenceRecords[0]).toEqual(expect.objectContaining({ status: 'failed', kind: 'tex-source-analysis' }))
    expect(result.assetPayloads).toEqual([])
  })
})
