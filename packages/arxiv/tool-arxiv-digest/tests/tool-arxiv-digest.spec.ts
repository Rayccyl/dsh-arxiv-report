import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ArxivDigestRuntime from '@deepseek-ai/dsh-arxiv-digest'
import type { ArxivDigestProvider } from '@deepseek-ai/dsh-arxiv-digest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WebRuntime, { WebError } from '@deepseek-ai/dsh-web'
import type { WebFetchProvider } from '@deepseek-ai/dsh-web'
import { formatDiscoveryOutput, parseDiscoveryArgs } from '../src/index.ts'
import * as ToolArxivDigest from '../src/index.ts'

describe('arxiv digest tool arguments', () => {
  it('trims topic values, accepts either search dimension, and rejects neither dimension', () => {
    expect(parseDiscoveryArgs({ startDate: '2026-08-01', endDate: '2026-08-02', queries: [' agent '], categories: [' cs.AI '] })).toEqual({ startDate: '2026-08-01', endDate: '2026-08-02', queries: ['agent'], categories: ['cs.AI'] })
    expect(parseDiscoveryArgs({ startDate: '2026-08-01', endDate: '2026-08-02', queries: [' agent '], categories: [' '] })).toEqual({ startDate: '2026-08-01', endDate: '2026-08-02', queries: ['agent'], categories: [] })
    expect(parseDiscoveryArgs({ startDate: '2026-08-01', endDate: '2026-08-02', queries: [' '], categories: [' cs.AI '] })).toEqual({ startDate: '2026-08-01', endDate: '2026-08-02', queries: [], categories: ['cs.AI'] })
    expect(() => parseDiscoveryArgs({ startDate: '2026-08-01', endDate: '2026-08-02', queries: [' '], categories: [' '] })).toThrow('queries or categories')
  })

  it('renders papers and exact executed queries within a bounded output model', () => {
    const output = formatDiscoveryOutput({ papers: [{ arxivId: '2608.00001', title: 'Agents', submittedAt: '2026-08-01T00:00:00Z', absUrl: 'https://arxiv.org/abs/2608.00001' }], queries: [{ searchQuery: '(all:agent)', dateRange: { startDate: '2026-08-01', endDate: '2026-08-02' }, pageStart: 0, pageSize: 10, returnedCount: 1, pageFull: false }], truncated: true })
    expect(output).toContain('[2608.00001](https://arxiv.org/abs/2608.00001)')
    expect(output).toContain('`(all:agent)`')
    expect(output).toContain('Result cap reached')
  })
})

import { formatSourceOutput, parseSourceArgs, projectSourceFiles } from '@deepseek-ai/dsh-tool-arxiv-digest'

describe('arxiv digest source tool', () => {
  it('trims source ids and projects files within the model output caps', () => {
    expect(parseSourceArgs({ arxivId: ' 2608.00001 ', version: 2 })).toEqual({ arxivId: '2608.00001', version: 2 })
    expect(() => parseSourceArgs({ arxivId: ' ' })).toThrow('arxivId')
    expect(projectSourceFiles([
      { path: 'main.tex', text: 'abcd', byteLength: 4 },
      { path: 'refs.bib', text: 'efgh', byteLength: 4 },
    ], 1, 3)).toEqual({ files: [{ path: 'main.tex', text: 'abc', byteLength: 4 }], truncated: true })
  })

  it('renders source provenance and the output-cap warning', () => {
    const output = formatSourceOutput({ sourceUrl: 'https://export.arxiv.org/e-print/2608.00001', format: 'gzip-tar', compressedBytes: 10, decompressedBytes: 20, entriesSeen: 1, retainedTextBytes: 4, files: [{ path: 'main.tex', text: 'test' }], truncated: true })
    expect(output).toContain('Source: https://export.arxiv.org/e-print/2608.00001')
    expect(output).toContain('### main.tex')
    expect(output).toContain('Source output cap reached')
  })
})

describe('arxiv digest external evidence', () => {
  it('extracts only normalized allowlisted HTTPS links with source provenance', () => {
    expect(ToolArxivDigest.extractExternalEvidenceLinks([
      { path: 'main.tex', text: String.raw`\url{https://github.com/acme/project} https://github.com.evil.example/acme/project https://user:secret@github.com/acme/private`, byteLength: 1 },
      { path: 'appendix.tex', text: String.raw`https://huggingface.co/acme/model\_v2. https://github.com/acme/project#readme`, byteLength: 1 },
    ], 10)).toEqual({
      links: [
        { kind: 'github', url: 'https://github.com/acme/project', sourcePath: 'main.tex' },
        { kind: 'huggingface', url: 'https://huggingface.co/acme/model_v2', sourcePath: 'appendix.tex' },
      ],
      truncated: false,
    })
  })

  it('retains unsupported normalized HTTPS links for downstream P5-B evidence while preserving the allowlisted extractor', () => {
    const files = [{
      path: 'main.tex',
      text: 'https://example.org/project https://github.com/acme/project',
      byteLength: 1,
    }]

    expect(ToolArxivDigest.extractExternalEvidenceCandidates(files, 2)).toEqual({
      links: [
        { kind: 'unsupported', url: 'https://example.org/project', sourcePath: 'main.tex' },
        { kind: 'github', url: 'https://github.com/acme/project', sourcePath: 'main.tex' },
      ],
      truncated: false,
    })
    expect(ToolArxivDigest.extractExternalEvidenceLinks(files, 2)).toEqual({
      links: [{ kind: 'github', url: 'https://github.com/acme/project', sourcePath: 'main.tex' }],
      truncated: false,
    })
  })

  it('caps unique evidence links before network verification', () => {
    expect(ToolArxivDigest.extractExternalEvidenceLinks([
      { path: 'main.tex', text: 'https://github.com/a/one https://gitee.com/b/two https://gitcode.com/c/three', byteLength: 1 },
    ], 2)).toEqual({
      links: [
        { kind: 'github', url: 'https://github.com/a/one', sourcePath: 'main.tex' },
        { kind: 'gitee', url: 'https://gitee.com/b/two', sourcePath: 'main.tex' },
      ],
      truncated: true,
    })
  })

  it('preserves structured web failures per link', async () => {
    const link = { kind: 'github' as const, url: 'https://github.com/acme/project', sourcePath: 'main.tex' }
    const web = { fetch: vi.fn(async () => { throw new WebError('blocked', 'WEB_BLOCKED_URL') }) }

    await expect(ToolArxivDigest.verifyExternalEvidenceLinks(web, [link])).resolves.toEqual([{
      ...link,
      state: 'failed',
      errorCode: 'WEB_BLOCKED_URL',
      errorMessage: 'blocked',
    }])
  })

  it('rejects malformed standalone evidence versions and request versions', () => {
    const valid = {
      schema: 'dsh.arxiv-digest.verification-evidence', version: 1, verificationId: 'v1', generatedAt: '2026-08-17T00:00:00.000Z',
      request: { arxivId: '2608.00001' }, source: { sourceUrl: 'https://export.arxiv.org/e-print/2608.00001', requestedAt: '2026-08-17T00:00:00.000Z', format: 'plain-text', compressedBytes: 1, decompressedBytes: 1, entriesSeen: 0, retainedTextBytes: 1, retainedAssetBytes: 0, assets: [], files: [] }, evidence: [], truncated: false,
    }
    expect(() => ToolArxivDigest.parseArxivDigestVerificationEvidence(JSON.stringify({ ...valid, version: 2 }))).toThrow('unsupported')
    expect(() => ToolArxivDigest.parseArxivDigestVerificationEvidence(JSON.stringify({ ...valid, request: { arxivId: '2608.00001', version: null } }))).toThrow('request')
  })

  it('retrieves source once and verifies extracted links through ctx.web', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ArxivDigestRuntime)
    await ctx.plugin(WebRuntime)
    const root = await mkdtemp(join(tmpdir(), 'dsh-arxiv-verify-'))
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
    const sourceProvider: ArxivDigestProvider = {
      id: 'test-arxiv',
      available: () => true,
      discover: async request => ({ request, queries: [], papers: [], truncated: false }),
      retrieveSource: async request => ({
        request,
        sourceUrl: 'https://export.arxiv.org/e-print/2608.00001',
        requestedAt: '2026-08-17T00:00:00.000Z',
        format: 'plain-text', compressedBytes: 1, decompressedBytes: 1, entriesSeen: 0, retainedTextBytes: 1, retainedAssetBytes: 0, assets: [],
        files: [{ path: 'main.tex', text: 'Code: https://github.com/acme/project', byteLength: 1 }],
      }),
    }
    const fetch = vi.fn<WebFetchProvider['fetch']>(async request => ({
      url: request.url,
      statusCode: 200,
      body: { kind: 'html', content: '<p>Code will be released soon.</p>' },
      truncated: false,
    }))
    ctx.arxivDigest.registerProvider(sourceProvider)
    ctx.web.registerFetchProvider({ id: 'test-web', available: () => true, fetch })
    await ctx.plugin(ToolArxivDigest, { maxEvidenceLinks: 5 })

    const verifySessionId = SessionId('verify-session')
    const verifySession = Session.create(verifySessionId, undefined, { version: 0, id: verifySessionId, createdAt: 0, cwd: root })
    const agent = { id: verifySession.id, options: {}, session: verifySession } as unknown as Agent
    const result = await ctx.tools.execute({
      name: 'arxiv_digest_verify_evidence',
      arguments: { arxivId: '2608.00001' },
      callId: 'call-1' as never,
      agent,
      signal: new AbortController().signal,
    })

    expect(result.isError).toBe(false)
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith({ url: 'https://github.com/acme/project' }, expect.any(AbortSignal))
    expect(result.value).toMatchObject({
      sourceUrl: 'https://export.arxiv.org/e-print/2608.00001',
      truncated: false,
      evidence: [{
        kind: 'github',
        url: 'https://github.com/acme/project',
        sourcePath: 'main.tex',
        state: 'fetched',
        finalUrl: 'https://github.com/acme/project',
        statusCode: 200,
        contentKind: 'html',
        releasePendingLanguage: true,
      }],
      evidencePath: expect.stringContaining('/arxiv-digest-verifications/2608.00001/'),
      evidenceSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const evidencePath = (result.value as { evidencePath: string }).evidencePath
    const stored = JSON.parse(await readFile(evidencePath, 'utf8')) as { schema: string; version: number; evidence: unknown[] }
    expect(stored).toMatchObject({ schema: 'dsh.arxiv-digest.verification-evidence', version: 1 })
    expect(stored.evidence).toHaveLength(1)
    const parsed = ToolArxivDigest.parseArxivDigestVerificationEvidence(await readFile(evidencePath, 'utf8'))
    expect(parsed.request).toEqual({ arxivId: '2608.00001' })
    expect(ToolArxivDigest.serializeArxivDigestVerificationEvidence(parsed)).toBe(await readFile(evidencePath, 'utf8'))
    await rm(root, { recursive: true, force: true })
  })
})
