import { describe, expect, it } from 'vitest'
import { ArxivDigestError } from '@deepseek-ai/dsh-arxiv-digest'
import { ArxivDigestLocalProvider, normalizeDateRange, toSearchQuery, toSubmittedDateClause } from '@deepseek-ai/dsh-arxiv-digest-local'
import type { ArxivDigestLocalLimits } from '@deepseek-ai/dsh-arxiv-digest-local'

const limits: ArxivDigestLocalLimits = { requestTimeoutMs: 1000, requestIntervalMs: 1, retryCount: 0, retryBaseDelayMs: 1, maxResponseBytes: 10_000, maxResultsPerQuery: 10, maxPagesPerQuery: 10, maxRequestsPerDiscovery: 100, maxResultsPerDiscovery: 1_000, maxSourceCompressedBytes: 10_000, maxSourceDecompressedBytes: 20_000, maxSourceEntries: 10, maxSourceEntryBytes: 5_000, maxSourceRetainedTextBytes: 8_000, maxSourceRetainedAssetBytes: 8_000, userAgent: 'test-agent' }
const atom = '<?xml version="1.0"?><feed><entry><id>http://arxiv.org/abs/2608.00001v2</id><updated>2026-08-01T00:00:00Z</updated><published>2026-08-01T00:00:00Z</published><title> A title\n here </title><summary> A summary\n here </summary><author><name>Ada</name></author><category term="cs.AI"/><primary_category term="cs.AI"/><link rel="alternate" href="https://arxiv.org/abs/2608.00001v2"/><link title="pdf" href="https://arxiv.org/pdf/2608.00001v2"/></entry></feed>'
function atomPage(ids: readonly string[], totalResults = ids.length): string {
  const entries = ids.map(id => `<entry><id>http://arxiv.org/abs/${id}</id><updated>2026-08-01T00:00:00Z</updated><published>2026-08-01T00:00:00Z</published><title>${id}</title><summary>Summary for ${id}</summary><author><name>Ada</name></author><category term="cs.AI"/><primary_category term="cs.AI"/><link rel="alternate" href="https://arxiv.org/abs/${id}"/><link title="pdf" href="https://arxiv.org/pdf/${id}"/></entry>`).join('')
  return `<?xml version="1.0"?><feed><totalResults>${totalResults}</totalResults>${entries}</feed>`
}

describe('date range translation', () => {
  it('uses inclusive UTC date bounds and rejects invalid calendar ranges', () => {
    expect(normalizeDateRange({ startDate: '2024-02-29', endDate: '2024-02-29' })).toEqual({ startDate: '2024-02-29', endDate: '2024-02-29' })
    expect(toSubmittedDateClause({ startDate: '2026-07-01', endDate: '2026-07-31' })).toBe('submittedDate:[202607010000 TO 202607312359]')
    expect(toSearchQuery('agents', 'cs.AI', { startDate: '2026-07-01', endDate: '2026-07-31' })).toBe('(all:agents) AND (cat:cs.AI) AND submittedDate:[202607010000 TO 202607312359]')
    expect(toSearchQuery('agents', '', { startDate: '2026-07-01', endDate: '2026-07-31' })).toBe('(all:agents) AND submittedDate:[202607010000 TO 202607312359]')
    expect(toSearchQuery('', 'cs.AI', { startDate: '2026-07-01', endDate: '2026-07-31' })).toBe('(cat:cs.AI) AND submittedDate:[202607010000 TO 202607312359]')
    expect(() => normalizeDateRange({ startDate: '2026-02-29', endDate: '2026-03-01' })).toThrow(ArxivDigestError)
    expect(() => normalizeDateRange({ startDate: '2026-08-02', endDate: '2026-08-01' })).toThrow('startDate must be on or before endDate')
  })
})

describe('official Atom discovery', () => {
  it('uses the fixed official endpoint, preserves query provenance, and deduplicates papers', async () => {
    const requested: URL[] = []
    const fetchImpl: typeof fetch = async (input) => {
      requested.push(new URL(input instanceof Request ? input.url : input.toString()))
      return new Response(atom, { status: 200, headers: { 'content-type': 'application/atom+xml' } })
    }
    const provider = new ArxivDigestLocalProvider(limits, fetchImpl)
    const result = await provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-03' }, queries: ['agent', 'reasoning'], categories: ['cs.AI'] })
    expect(requested).toHaveLength(2)
    expect(requested[0]!.origin + requested[0]!.pathname).toBe('https://export.arxiv.org/api/query')
    expect(requested[0]!.searchParams.get('search_query')).toBe('(all:agent) AND (cat:cs.AI) AND submittedDate:[202608010000 TO 202608032359]')
    expect(result.papers).toHaveLength(1)
    expect(result.papers[0]).toMatchObject({ arxivId: '2608.00001', version: 2, title: 'A title here', summary: 'A summary here', authors: ['Ada'], primaryCategory: 'cs.AI' })
    expect(result.papers[0]!.provenance).toHaveLength(2)
    expect(result.queries.map(query => query.returnedCount)).toEqual([1, 1])
  })

  it('executes keyword-only and category-only discovery without adding an empty predicate', async () => {
    const requested: URL[] = []
    const provider = new ArxivDigestLocalProvider(limits, async (input) => {
      requested.push(new URL(input instanceof Request ? input.url : input.toString()))
      return new Response(atom)
    })

    const keywordOnly = await provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-03' }, queries: ['agent'], categories: [] })
    const categoryOnly = await provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-03' }, queries: [], categories: ['cs.AI'] })

    expect(requested.map(url => url.searchParams.get('search_query'))).toEqual([
      '(all:agent) AND submittedDate:[202608010000 TO 202608032359]',
      '(cat:cs.AI) AND submittedDate:[202608010000 TO 202608032359]',
    ])
    expect(keywordOnly.queries[0]).toMatchObject({ term: 'agent', category: '' })
    expect(categoryOnly.queries[0]).toMatchObject({ term: '', category: 'cs.AI' })
  })

  it('fetches bounded pages and records exact offsets and page fullness', async () => {
    const requested: URL[] = []
    const provider = new ArxivDigestLocalProvider({ ...limits, maxResultsPerQuery: 1, maxPagesPerQuery: 3 }, async (input) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      requested.push(url)
      return new Response(url.searchParams.get('start') === '0' ? atomPage(['2608.00001v1'], 2) : atomPage(['2608.00002v1'], 2))
    })
    const result = await provider.discover({
      dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' },
      queries: ['agent'],
      categories: ['cs.AI'],
    })
    expect(requested.map(url => [url.searchParams.get('start'), url.searchParams.get('max_results')])).toEqual([['0', '1'], ['1', '1']])
    expect(result.queries.map(query => ({
      pageStart: query.pageStart,
      pageSize: query.pageSize,
      returnedCount: query.returnedCount,
      pageFull: query.pageFull,
    }))).toEqual([
      { pageStart: 0, pageSize: 1, returnedCount: 1, pageFull: true },
      { pageStart: 1, pageSize: 1, returnedCount: 1, pageFull: true },
    ])
    expect(result.truncated).toBe(false)
  })

  it('splits a busy date range while preserving the public range and internal provenance', async () => {
    const requested: URL[] = []
    const provider = new ArxivDigestLocalProvider({ ...limits, maxResultsPerQuery: 1, maxPagesPerQuery: 1 }, async (input) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      requested.push(url)
      const query = url.searchParams.get('search_query') ?? ''
      return query.includes('202608010000 TO 202608042359')
        ? new Response(atomPage(['2608.00001v1'], 2))
        : new Response(atomPage(['2608.00002v1'], 1))
    })
    const result = await provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-04' }, queries: ['agent'], categories: ['cs.AI'] })
    expect(result.request.dateRange).toEqual({ startDate: '2026-08-01', endDate: '2026-08-04' })
    expect(result.queries.map(query => query.dateRange)).toEqual([
      { startDate: '2026-08-01', endDate: '2026-08-04' },
      { startDate: '2026-08-01', endDate: '2026-08-02' },
      { startDate: '2026-08-03', endDate: '2026-08-04' },
    ])
    expect(result.papers[0]?.provenance[0]).toMatchObject({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-04' }, pageStart: 0 })
    expect(requested).toHaveLength(3)
    expect(result.truncated).toBe(false)
  })

  it('retains the highest explicit paper version and merges stable provenance', async () => {
    const provider = new ArxivDigestLocalProvider(limits, async (input) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      return new Response(url.searchParams.get('search_query')?.includes('reasoning') ? atomPage(['2608.00001v3']) : atomPage(['2608.00001v1']))
    })
    const result = await provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['agent', 'reasoning'], categories: ['cs.AI'] })
    expect(result.papers[0]).toMatchObject({ arxivId: '2608.00001', version: 3 })
    expect(result.papers[0]?.provenance).toHaveLength(2)
    expect(result.papers[0]?.provenance.map(item => item.term)).toEqual(['agent', 'reasoning'])
  })

  it('reports single-day, request, and result budgets as truncation', async () => {
    const busy = new ArxivDigestLocalProvider({ ...limits, maxResultsPerQuery: 1, maxPagesPerQuery: 1 }, async () => new Response(atomPage(['2608.00001v1'], 2)))
    const singleDay = await busy.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['agent'], categories: ['cs.AI'] })
    expect(singleDay.truncated).toBe(true)
    expect(singleDay.truncationReasons).toEqual(['max-pages-per-query', 'minimum-date-range'])

    const requestBudget = new ArxivDigestLocalProvider({ ...limits, maxResultsPerQuery: 1, maxRequestsPerDiscovery: 1 }, async () => new Response(atomPage(['2608.00001v1'], 2)))
    const requestLimited = await requestBudget.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['agent'], categories: ['cs.AI'] })
    expect(requestLimited.truncationReasons).toEqual(['max-requests-per-discovery'])

    const resultBudget = new ArxivDigestLocalProvider({ ...limits, maxResultsPerQuery: 2, maxResultsPerDiscovery: 1 }, async () => new Response(atomPage(['2608.00001v1'], 2)))
    const resultLimited = await resultBudget.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['agent'], categories: ['cs.AI'] })
    expect(resultLimited.truncationReasons).toEqual(['max-results-per-discovery'])
  })

  it('rejects a response whose streamed bytes exceed the configured cap', async () => {
    const provider = new ArxivDigestLocalProvider({ ...limits, maxResponseBytes: 3 }, async () => new Response(atom))
    await expect(provider.discover({ dateRange: { startDate: '2026-08-01', endDate: '2026-08-01' }, queries: ['agent'], categories: ['cs.AI'] })).rejects.toMatchObject({ code: 'ARXIV_RESPONSE_TOO_LARGE' })
  })
})

const sourceLimits: ArxivDigestLocalLimits = {
  ...limits,
  maxSourceCompressedBytes: 10_000,
  maxSourceDecompressedBytes: 20_000,
  maxSourceEntries: 10,
  maxSourceEntryBytes: 5_000,
  maxSourceRetainedTextBytes: 8_000,
  maxSourceRetainedAssetBytes: 8_000,
}

/** Build a fetch response from Node bytes without depending on Buffer's DOM typing. */
function sourceResponse(payload: Uint8Array): Response {
  return new Response(Uint8Array.from(payload))
}

async function gzipTar(entries: readonly { name: string; content?: string | Uint8Array; type?: 'file' | 'symlink' }[]): Promise<Buffer> {
  const { gzipSync } = await import('node:zlib')
  const { pack } = await import('tar-stream')
  const archive = pack()
  const chunks: Buffer[] = []
  const collect = (async () => { for await (const chunk of archive) chunks.push(chunk) })()
  for (const entry of entries) {
    const content = entry.content instanceof Uint8Array ? Buffer.from(entry.content) : entry.content ?? ''
    archive.entry({ name: entry.name, type: entry.type, ...(entry.type === 'symlink' ? { linkname: 'target.tex' } : {}) }, content)
  }
  archive.finalize()
  await collect
  return gzipSync(Buffer.concat(chunks))
}

describe('official e-print source retrieval', () => {
  it('uses the fixed e-print endpoint and retains only allowlisted source text and visual bytes in memory', async () => {
    const requested: URL[] = []
    const payload = await gzipTar([
      { name: 'paper/main.tex', content: '\\documentclass{article}\nHello' },
      { name: 'paper/refs.bib', content: '@article{one}' },
      { name: 'paper/figure.png', content: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'paper/archive.zip', content: 'not retained' },
    ])
    const provider = new ArxivDigestLocalProvider(sourceLimits, async (input) => {
      requested.push(new URL(input instanceof Request ? input.url : input.toString()))
      return sourceResponse(payload)
    })
    const result = await provider.retrieveSource({ arxivId: '2608.00001', version: 2 })
    expect(requested[0]!.href).toBe('https://export.arxiv.org/e-print/2608.00001v2')
    expect(result).toMatchObject({ format: 'gzip-tar', sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2', entriesSeen: 4 })
    expect(result.files).toEqual([
      { path: 'paper/main.tex', text: '\\documentclass{article}\nHello', byteLength: 29 },
      { path: 'paper/refs.bib', text: '@article{one}', byteLength: 13 },
    ])
    expect(result.assets).toEqual([{ path: 'paper/figure.png', bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), byteLength: 4, mediaType: 'image/png' }])
    expect(result.retainedAssetBytes).toBe(4)
  })

  it('retains every allowlisted visual format with exact bytes and inferred media types', async () => {
    const payload = await gzipTar([
      { name: 'main.tex', content: '\\documentclass{article}' },
      { name: 'figures/one.png', content: Uint8Array.from([1]) },
      { name: 'figures/two.jpg', content: Uint8Array.from([2]) },
      { name: 'figures/three.eps', content: Uint8Array.from([3]) },
      { name: 'figures/four.svg', content: Uint8Array.from([4]) },
      { name: 'figures/five.pdf', content: Uint8Array.from([5]) },
      { name: 'figures/ignored.gif', content: Uint8Array.from([6]) },
    ])
    const provider = new ArxivDigestLocalProvider(sourceLimits, async () => sourceResponse(payload))
    const result = await provider.retrieveSource({ arxivId: '2608.00001' })
    expect(result.assets).toEqual([
      { path: 'figures/one.png', bytes: Uint8Array.from([1]), byteLength: 1, mediaType: 'image/png' },
      { path: 'figures/two.jpg', bytes: Uint8Array.from([2]), byteLength: 1, mediaType: 'image/jpeg' },
      { path: 'figures/three.eps', bytes: Uint8Array.from([3]), byteLength: 1, mediaType: 'application/postscript' },
      { path: 'figures/four.svg', bytes: Uint8Array.from([4]), byteLength: 1, mediaType: 'image/svg+xml' },
      { path: 'figures/five.pdf', bytes: Uint8Array.from([5]), byteLength: 1, mediaType: 'application/pdf' },
    ])
    expect(result.retainedAssetBytes).toBe(5)
  })

  it('rejects unsafe archive paths and link entries', async () => {
    const traversal = await gzipTar([{ name: '../escape.tex', content: 'escape' }])
    const symlink = await gzipTar([{ name: 'link.tex', type: 'symlink' }])
    const traversalProvider = new ArxivDigestLocalProvider(sourceLimits, async () => sourceResponse(traversal))
    const symlinkProvider = new ArxivDigestLocalProvider(sourceLimits, async () => sourceResponse(symlink))
    await expect(traversalProvider.retrieveSource({ arxivId: 'hep-th/9901001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_UNSAFE_PATH' })
    await expect(symlinkProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_UNSAFE_ENTRY' })
  })

  it('enforces compressed, decompressed, per-entry, retained-text, and independent retained-asset limits', async () => {
    const payload = await gzipTar([{ name: 'main.tex', content: 'x'.repeat(200) }])
    const assetPayload = await gzipTar([{ name: 'main.tex', content: '\\documentclass{article}' }, { name: 'figure.png', content: Uint8Array.from([1, 2, 3, 4]) }])
    const compressedProvider = new ArxivDigestLocalProvider(
      { ...sourceLimits, maxSourceCompressedBytes: 3 },
      async () => sourceResponse(payload),
    )
    const decompressedProvider = new ArxivDigestLocalProvider(
      { ...sourceLimits, maxSourceDecompressedBytes: 3 },
      async () => sourceResponse(payload),
    )
    const entryProvider = new ArxivDigestLocalProvider(
      { ...sourceLimits, maxSourceEntryBytes: 3 },
      async () => sourceResponse(payload),
    )
    const retainedProvider = new ArxivDigestLocalProvider(
      { ...sourceLimits, maxSourceRetainedTextBytes: 3 },
      async () => sourceResponse(payload),
    )
    const assetProvider = new ArxivDigestLocalProvider(
      { ...sourceLimits, maxSourceRetainedAssetBytes: 3 },
      async () => sourceResponse(assetPayload),
    )
    await expect(compressedProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_COMPRESSED_TOO_LARGE' })
    await expect(decompressedProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_DECOMPRESSED_TOO_LARGE' })
    await expect(entryProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_ENTRY_TOO_LARGE' })
    await expect(retainedProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_RETAINED_TEXT_TOO_LARGE' })
    await expect(assetProvider.retrieveSource({ arxivId: '2608.00001' })).rejects.toMatchObject({ code: 'ARXIV_SOURCE_RETAINED_ASSETS_TOO_LARGE' })
  })
})
