import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ArxivDigestRuntime from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivDigestProvider } from '@deepseek-ai/dsh-arxiv-digest'

describe('arxiv digest runtime', () => {
  it('requires exactly one usable provider', async () => {
    const ctx = new Context(); const runtime = new ArxivDigestRuntime(ctx)
    await expect(runtime.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['q'], categories: ['cs.AI'] })).rejects.toMatchObject({ code: 'ARXIV_PROVIDER_UNAVAILABLE' })
  })

  it('delegates source retrieval through the sole usable provider', async () => {
    const ctx = new Context(); const runtime = new ArxivDigestRuntime(ctx)
    const provider: ArxivDigestProvider = {
      id: 'test', available: () => true,
      discover: async () => ({ request: { dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: [], categories: [] }, queries: [], papers: [], truncated: false }),
      retrieveSource: async request => ({ request, sourceUrl: 'https://export.arxiv.org/e-print/2608.00001', requestedAt: '2026-08-17T00:00:00.000Z', format: 'plain-text', compressedBytes: 1, decompressedBytes: 1, entriesSeen: 0, retainedTextBytes: 1, retainedAssetBytes: 0, assets: [], files: [{ path: '2608.00001.tex', text: 'x', byteLength: 1 }] }),
    }
    runtime.registerProvider(provider)
    await expect(runtime.retrieveSource({ arxivId: '2608.00001' })).resolves.toMatchObject({ files: [{ path: '2608.00001.tex' }] })
  })
})
