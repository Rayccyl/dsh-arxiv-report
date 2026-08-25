import { describe, expect, it, vi } from 'vitest'
import type { ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import { WebError } from '@deepseek-ai/dsh-web'
import {
  createArxivDigestP5SourceFailure,
  verifyArxivDigestP5Source,
} from '../src/p5-verification.ts'

const observedAt = '2026-08-19T00:00:00.000Z'
const paper = {
  arxivId: '2608.00001',
  version: 2,
  title: 'Bounded release verification',
  summary: 'A bounded release-verification paper.',
  authors: ['A. Author'],
  submittedAt: '2026-08-10T00:00:00.000Z',
  updatedAt: '2026-08-11T00:00:00.000Z',
  categories: ['cs.AI'],
  primaryCategory: 'cs.AI',
  absUrl: 'https://arxiv.org/abs/2608.00001v2',
  pdfUrl: 'https://arxiv.org/pdf/2608.00001v2',
  provenance: [],
} as const

function source(text: string): ArxivSourceResult {
  return {
    request: { arxivId: paper.arxivId, version: paper.version },
    sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
    requestedAt: observedAt,
    format: 'plain-text',
    compressedBytes: text.length,
    decompressedBytes: text.length,
    entriesSeen: 0,
    retainedTextBytes: text.length,
    retainedAssetBytes: 0,
    assets: [],
    files: [{ path: 'main.tex', text, byteLength: text.length }],
  }
}

function assetStatuses(result: Awaited<ReturnType<typeof verifyArxivDigestP5Source>>): Record<string, string> {
  return Object.fromEntries(result.assets.map(asset => [asset.field, asset.status]))
}

describe('P5-B supported release verification', () => {
  it('discovers one supported project-page hop and independently verifies Hugging Face data and weights', async () => {
    const fetch = vi.fn(async ({ url }: { readonly url: string }) => {
      if (url === 'https://github.com/acme/project') return {
        url: 'https://github.com/acme/project', statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: 'README.md src package.json https://huggingface.co/datasets/acme/data https://huggingface.co/acme/model' },
      }
      if (url === 'https://huggingface.co/datasets/acme/data') return {
        url, statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: 'Dataset viewer parquet' },
      }
      if (url === 'https://huggingface.co/acme/model') return {
        url, statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: 'model.safetensors' },
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const result = await verifyArxivDigestP5Source({ fetch }, paper, source('https://github.com/acme/project'), 4, observedAt)

    expect(assetStatuses(result)).toEqual({ code: 'substantive', data: 'substantive', weights: 'substantive', projectUrl: 'substantive' })
    expect(fetch.mock.calls.map(([request]) => request.url)).toEqual([
      'https://github.com/acme/project',
      'https://huggingface.co/datasets/acme/data',
      'https://huggingface.co/acme/model',
    ])
    expect(result.evidenceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceType: 'github', source: 'https://github.com/acme/project', locator: 'main.tex', status: 'confirmed', contentSha256: expect.any(String) }),
      expect.objectContaining({ sourceType: 'huggingface', source: 'https://huggingface.co/datasets/acme/data', locator: 'https://github.com/acme/project', status: 'confirmed', contentSha256: expect.any(String) }),
    ]))
  })

  it('records README-only, release-pending, and conflicting supported code observations without guessing a code release', async () => {
    const bodies: Record<string, string> = {
      'https://github.com/acme/readme': 'README.md',
      'https://gitcode.com/acme/pending': 'Code will be released soon.',
      'https://gitee.com/acme/substantive': 'README.md src package.json',
    }
    const fetch = vi.fn(async ({ url }: { readonly url: string }) => ({
      url,
      statusCode: 200,
      truncated: false,
      body: { kind: 'html' as const, content: bodies[url] ?? '' },
    }))

    const result = await verifyArxivDigestP5Source(
      { fetch },
      paper,
      source('https://github.com/acme/readme https://gitcode.com/acme/pending https://gitee.com/acme/substantive'),
      4,
      observedAt,
    )

    expect(assetStatuses(result)).toMatchObject({ code: 'unknown', data: 'unknown', weights: 'unknown', projectUrl: 'unknown' })
    expect(result.evidenceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceType: 'github', status: 'confirmed', summary: expect.stringContaining('README-style') }),
      expect.objectContaining({ sourceType: 'gitcode', status: 'confirmed', summary: expect.stringContaining('release is pending') }),
      expect.objectContaining({ sourceType: 'gitee', status: 'confirmed', summary: expect.stringContaining('substantive') }),
      expect.objectContaining({ kind: 'asset-conflict', sourceType: 'project-page', status: 'conflicting' }),
    ]))
  })

  it('preserves unsupported, provider failure, truncation, and not-found observations', async () => {
    const fetch = vi.fn(async ({ url }: { readonly url: string }) => {
      if (url === 'https://github.com/acme/fails') throw new WebError('blocked by provider', 'WEB_BLOCKED_URL')
      if (url === 'https://gitee.com/acme/missing') return {
        url, statusCode: 404, truncated: false, body: { kind: 'html' as const, content: 'not found' },
      }
      if (url === 'https://huggingface.co/acme/truncated') return {
        url, statusCode: 200, truncated: true, body: { kind: 'html' as const, content: 'partial model.safetensors' },
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const result = await verifyArxivDigestP5Source(
      { fetch },
      paper,
      source('https://example.org/project https://github.com/acme/fails https://gitee.com/acme/missing https://huggingface.co/acme/truncated'),
      5,
      observedAt,
    )

    expect(result.evidenceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'unsupported-link', source: 'https://example.org/project', sourceType: 'arxiv', status: 'unsupported' }),
      expect.objectContaining({ source: 'https://github.com/acme/fails', status: 'failed', summary: expect.stringContaining('WEB_BLOCKED_URL') }),
      expect.objectContaining({ source: 'https://gitee.com/acme/missing', status: 'notFound' }),
      expect.objectContaining({ source: 'https://huggingface.co/acme/truncated', status: 'truncated' }),
    ]))
    expect(assetStatuses(result)).toMatchObject({ code: 'notFound', weights: 'unknown', projectUrl: 'notFound' })
  })

  it('records unsupported links found on a project page and stops discovery at the per-paper cap', async () => {
    const fetch = vi.fn(async ({ url }: { readonly url: string }) => {
      if (url === 'https://github.com/acme/project') return {
        url, statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: 'src https://example.org/project https://huggingface.co/acme/model https://gitee.com/acme/omitted' },
      }
      if (url === 'https://huggingface.co/acme/model') return {
        url, statusCode: 200, truncated: false, body: { kind: 'html' as const, content: 'model.safetensors' },
      }
      throw new Error(`unexpected URL ${url}`)
    })

    const discovered = await verifyArxivDigestP5Source({ fetch }, paper, source('https://github.com/acme/project'), 3, observedAt)
    expect(fetch.mock.calls.map(([request]) => request.url)).toEqual(['https://github.com/acme/project', 'https://huggingface.co/acme/model'])
    expect(discovered.evidenceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'unsupported-link', source: 'https://example.org/project', sourceType: 'project-page', locator: 'https://github.com/acme/project', status: 'unsupported' }),
      expect.objectContaining({ kind: 'project-link-discovery', status: 'truncated' }),
    ]))

    const capFetch = vi.fn(async ({ url }: { readonly url: string }) => ({
      url, statusCode: 200, truncated: false,
      body: { kind: 'html' as const, content: url === 'https://github.com/acme/capped' ? 'src https://huggingface.co/acme/one https://gitee.com/acme/omitted' : 'model.safetensors' },
    }))
    const capped = await verifyArxivDigestP5Source({ fetch: capFetch }, paper, source('https://github.com/acme/capped'), 2, observedAt)
    expect(capFetch.mock.calls.map(([request]) => request.url)).toEqual(['https://github.com/acme/capped', 'https://huggingface.co/acme/one'])
    expect(capped.evidenceRecords.filter(record => record.kind === 'project-link-discovery')).toHaveLength(1)
  })

  it('isolates an arXiv source failure as one failed observation and four unknown assets', () => {
    const result = createArxivDigestP5SourceFailure(paper, observedAt, new Error('e-print unavailable'))

    expect(result.evidenceRecords).toEqual([
      expect.objectContaining({ paperId: '2608.00001v2', sourceType: 'arxiv', source: paper.absUrl, status: 'failed', summary: expect.stringContaining('e-print unavailable') }),
    ])
    expect(result.assets).toHaveLength(4)
    expect(assetStatuses(result)).toEqual({ code: 'unknown', data: 'unknown', weights: 'unknown', projectUrl: 'unknown' })
    expect(result.assets.every(asset =>
      asset.evidenceIds.length === 1 && asset.evidenceIds[0] === result.evidenceRecords[0]?.evidenceId,
    )).toBe(true)
  })
})
