/** Model-facing arXiv discovery, source, and external-evidence tools. @module @deepseek-ai/dsh-tool-arxiv-digest */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ArxivSourceFile } from '@deepseek-ai/dsh-arxiv-digest'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { persistArxivDigestVerificationEvidence, type ArxivDigestVerificationEvidenceV1 } from './verification-artifact.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { extractExternalEvidenceLinks, verifyExternalEvidenceLinks } from './evidence.ts'

export { extractExternalEvidenceCandidates, extractExternalEvidenceLinks, verifyExternalEvidenceLinks } from './evidence.ts'
export type { ExternalEvidenceCandidate, ExternalEvidenceFetched, ExternalEvidenceFailed, ExternalEvidenceKind, ExternalEvidenceLink, ExternalEvidenceVerification } from './evidence.ts'
export { arxivDigestVerificationDirectory, parseArxivDigestVerificationEvidence, persistArxivDigestVerificationEvidence, serializeArxivDigestVerificationEvidence } from './verification-artifact.ts'
export type { ArxivDigestVerificationEvidenceV1, ArxivDigestVerificationSource, PersistedArxivDigestVerificationEvidence } from './verification-artifact.ts'

/** Cordis plugin name. */ export const name = 'tool-arxiv-digest'
/** Required tool, prompt, discovery, and safe web services. */ export const inject = ['tools', 'systemPrompt', 'arxivDigest', 'web', 'fs', 'sandboxPolicy']
/** Default cap on papers copied into a tool result. */ export const DEFAULT_MAX_PAPERS = 30
/** Default cap on source files copied into one tool result. */ export const DEFAULT_MAX_SOURCE_FILES = 20
/** Default cap on source characters copied into one tool result. */ export const DEFAULT_MAX_SOURCE_CHARACTERS = 100_000
/** Default cap on external links verified for one source archive. */ export const DEFAULT_MAX_EVIDENCE_LINKS = 20
/** Cooperative call timeout for official discovery. */ export const DEFAULT_TIMEOUT_MS = 90_000
/** Tool exposure and output bounds. */
export interface Config {
  /** Whether to register the arXiv digest tool suite. */
  enabled?: boolean
  /** Maximum number of deduplicated papers copied into one tool result. */
  maxPapers?: number
  /** Cooperative timeout for one discovery or source-retrieval call in milliseconds. */
  timeoutMs?: number
  /** Maximum retained source files copied into one source tool result. */
  maxSourceFiles?: number
  /** Maximum source characters copied into one source tool result. */
  maxSourceCharacters?: number
  /** Maximum unique allowlisted links fetched by one evidence verification call. */
  maxEvidenceLinks?: number
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  maxPapers: z.number().default(DEFAULT_MAX_PAPERS),
  timeoutMs: z.number().default(DEFAULT_TIMEOUT_MS),
  maxSourceFiles: z.number().default(DEFAULT_MAX_SOURCE_FILES),
  maxSourceCharacters: z.number().default(DEFAULT_MAX_SOURCE_CHARACTERS),
  maxEvidenceLinks: z.number().default(DEFAULT_MAX_EVIDENCE_LINKS),
})
type ResolvedConfig = Required<Config>

/**
 * Validate the tool inputs beyond its JSON Schema.
 * @param args - schema-validated tool arguments.
 * @returns trimmed accepted arguments.
 */
export function parseDiscoveryArgs(args: {
  startDate: string
  endDate: string
  queries: string[]
  categories: string[]
}): {
  startDate: string
  endDate: string
  queries: string[]
  categories: string[]
} {
  const queries = args.queries.map(value => value.trim()).filter(Boolean)
  const categories = args.categories.map(value => value.trim()).filter(Boolean)
  if (queries.length === 0 && categories.length === 0) throw new Error('queries or categories must contain at least one non-empty value')
  if (queries.length > 10) throw new Error('queries may contain at most 10 terms')
  if (categories.length > 20) throw new Error('categories may contain at most 20 categories')
  return { startDate: args.startDate, endDate: args.endDate, queries, categories }
}

/**
 * Render the bounded discovery result for the model.
 * @param value - projected tool result.
 * @returns bounded markdown result text.
 */
export function formatDiscoveryOutput(value: {
  papers: readonly { arxivId: string; title: string; submittedAt: string; absUrl: string }[]
  queries: readonly {
    searchQuery: string
    dateRange: { startDate: string; endDate: string }
    pageStart: number
    pageSize: number
    returnedCount: number
    pageFull: boolean
  }[]
  truncated: boolean
}): string {
  const papers = value.papers.length === 0
    ? 'No papers found.'
    : value.papers.map(paper => (
      `- [${paper.arxivId}](${paper.absUrl}) — ${paper.title} (${paper.submittedAt})`
    )).join('\n')
  const queries = value.queries.map(query => (
    `- ${query.returnedCount}/${query.pageSize} at ${query.pageStart} (${query.dateRange.startDate} to ${query.dateRange.endDate}, full: ${String(query.pageFull)}): \`${query.searchQuery}\``
  )).join('\n')
  return `${papers}\n\nExecuted arXiv queries:\n${queries || '- none'}${value.truncated ? '\n\nResult cap reached; narrow terms or split the date range.' : ''}`
}

/**
 * Validate source-retrieval arguments beyond the tool JSON Schema.
 * @param args - schema-validated source arguments.
 * @returns trimmed arXiv id and optional version.
 */
export function parseSourceArgs(args: { arxivId: string; version?: number }): { arxivId: string; version?: number } {
  const arxivId = args.arxivId.trim()
  if (arxivId.length === 0) throw new Error('arxivId must not be empty')
  return { arxivId, ...(args.version === undefined ? {} : { version: args.version }) }
}

/**
 * Limit source text before it becomes model-visible.
 * @param files - provider-retained source files.
 * @param maxFiles - maximum files copied into the tool result.
 * @param maxCharacters - maximum total characters copied into the tool result.
 * @returns bounded source-file projection and whether data was omitted.
 */
export function projectSourceFiles(files: readonly ArxivSourceFile[], maxFiles: number, maxCharacters: number): {
  files: ArxivSourceFile[]
  truncated: boolean
} {
  const projected: ArxivSourceFile[] = []
  let remaining = maxCharacters
  let truncated = files.length > maxFiles
  for (const file of files.slice(0, maxFiles)) {
    const text = file.text.slice(0, remaining)
    if (text.length < file.text.length) truncated = true
    projected.push({ path: file.path, text, byteLength: file.byteLength })
    remaining -= text.length
    if (remaining === 0) {
      if (files.length > projected.length || file.text.length > text.length) truncated = true
      break
    }
  }
  return { files: projected, truncated }
}

/**
 * Render the bounded source result for the model.
 * @param value - projected source tool result.
 * @returns bounded markdown result text.
 */
export function formatSourceOutput(value: {
  sourceUrl: string
  format: string
  compressedBytes: number
  decompressedBytes: number
  entriesSeen: number
  retainedTextBytes: number
  files: readonly { path: string; text: string }[]
  truncated: boolean
}): string {
  const files = value.files.length === 0 ? 'No allowlisted text files were retained.' : value.files.map(file => `### ${file.path}\n\n\`\`\`text\n${file.text}\n\`\`\``).join('\n\n')
  return `Source: ${value.sourceUrl}\nFormat: ${value.format}; received ${value.compressedBytes} bytes; decompressed ${value.decompressedBytes} bytes; entries ${value.entriesSeen}; retained ${value.retainedTextBytes} bytes.\n\n${files}${value.truncated ? '\n\nSource output cap reached; retrieve a narrower artifact or inspect the recorded evidence.' : ''}`
}

/** One bounded external-evidence result rendered for the model. */
interface EvidenceOutputItem {
  kind: string
  url: string
  sourcePath: string
  state: string
  finalUrl?: string
  statusCode?: number
  bodyTruncated?: boolean
  releasePendingLanguage?: boolean
  errorCode?: string
  errorMessage?: string
}

/**
 * Render external-link verification without treating liveness as proof of released code.
 * @param value - Bounded evidence verification result.
 * @returns Concise Markdown with source provenance and deterministic signals.
 */
export function formatEvidenceOutput(value: {
  sourceUrl: string
  evidence: readonly EvidenceOutputItem[]
  truncated: boolean
}): string {
  const evidence = value.evidence.length === 0
    ? 'No allowlisted external evidence links were found in retained source text.'
    : value.evidence.map(item => item.state === 'fetched'
      ? `- [${item.kind}] ${item.url} (source: ${item.sourcePath}) — HTTP ${item.statusCode ?? 'unknown'}; final ${item.finalUrl ?? item.url}; release-pending language: ${item.releasePendingLanguage === true ? 'yes' : 'no'}${item.bodyTruncated === true ? '; body truncated' : ''}`
      : `- [${item.kind}] ${item.url} (source: ${item.sourcePath}) — fetch failed: ${item.errorCode ?? 'WEB_FAILURE'}: ${item.errorMessage ?? 'unknown web failure'}`).join('\n')
  return `arXiv source: ${value.sourceUrl}\n\n${evidence}${value.truncated ? '\n\nEvidence link cap reached; verification is incomplete.' : ''}\n\nA reachable page is evidence of liveness only, not proof that code, data, or weights were substantively released.`
}

/** Register the date-range discovery tool. @param ctx - Target context. @param config - Tool enablement and output limits. */
function hashCallId(callId: string): string {
  let hash = 2166136261
  for (const character of callId) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  if (!Number.isInteger(resolved.maxPapers) || resolved.maxPapers < 1) throw new Error('tool-arxiv-digest: maxPapers must be a positive integer')
  if (!Number.isInteger(resolved.maxSourceFiles) || resolved.maxSourceFiles < 1) throw new Error('tool-arxiv-digest: maxSourceFiles must be a positive integer')
  if (!Number.isInteger(resolved.maxSourceCharacters) || resolved.maxSourceCharacters < 1) throw new Error('tool-arxiv-digest: maxSourceCharacters must be a positive integer')
  if (!Number.isInteger(resolved.maxEvidenceLinks) || resolved.maxEvidenceLinks < 1) throw new Error('tool-arxiv-digest: maxEvidenceLinks must be a positive integer')
  if (!Number.isInteger(resolved.timeoutMs) || resolved.timeoutMs < 1) throw new Error('tool-arxiv-digest: timeoutMs must be a positive integer')
  if (!resolved.enabled) return
  ctx.systemPrompt.section({ name: 'tool:arxiv_digest', order: 112, text: 'Use arxiv_digest_discover for reproducible, read-only arXiv discovery with an inclusive UTC date range. Use arxiv_digest_source only with a returned bare arXiv id when bounded source text will materially improve evidence. Use arxiv_digest_verify_evidence to check allowlisted GitHub, Hugging Face, GitCode, and Gitee links cited by retained source. Treat a reachable page as liveness evidence, not proof of a substantive release. Preserve arXiv URLs and query provenance in research output.' })
  ctx.tools.register(defineTool({
    name: 'arxiv_digest_discover', description: 'Discover arXiv papers submitted within an inclusive UTC date range. The tool searches every query/category pair and returns deduplicated papers with exact query provenance.',
    parameters: {
      startDate: { type: 'string', required: true, description: 'Inclusive UTC start date in YYYY-MM-DD format.' },
      endDate: { type: 'string', required: true, description: 'Inclusive UTC end date in YYYY-MM-DD format.' },
      queries: { type: 'array', required: true, description: 'Research search terms. May be empty only when categories contains a non-empty value.', items: { type: 'string' } },
      categories: { type: 'array', required: true, description: 'arXiv category prefixes, such as cs.AI or eess.SP. May be empty only when queries contains a non-empty value.', items: { type: 'string' } },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      papers: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { arxivId: { type: 'string', required: true }, title: { type: 'string', required: true }, submittedAt: { type: 'string', required: true }, absUrl: { type: 'string', required: true }, categories: { type: 'array', required: true, items: { type: 'string' } } } } },
      queries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { searchQuery: { type: 'string', required: true }, dateRange: { type: 'object', required: true, additionalProperties: false, properties: { startDate: { type: 'string', required: true }, endDate: { type: 'string', required: true } } }, pageStart: { type: 'integer', required: true }, pageSize: { type: 'integer', required: true }, returnedCount: { type: 'integer', required: true }, pageFull: { type: 'boolean', required: true } } } },
      truncated: { type: 'boolean', required: true },
    } }, render: (_args, value) => [{ type: 'text', text: formatDiscoveryOutput(value) }] },
    timeoutMs: resolved.timeoutMs,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = parseDiscoveryArgs(args)
      const result = await ctx.arxivDigest.discover({
        dateRange: { startDate: input.startDate, endDate: input.endDate },
        queries: input.queries,
        categories: input.categories,
      }, exec.signal)
      return {
        papers: result.papers.slice(0, resolved.maxPapers).map(paper => ({
          arxivId: paper.arxivId,
          title: paper.title,
          submittedAt: paper.submittedAt,
          absUrl: paper.absUrl,
          categories: [...paper.categories],
        })),
        queries: result.queries.map(query => ({
          searchQuery: query.searchQuery,
          dateRange: { ...query.dateRange },
          pageStart: query.pageStart,
          pageSize: query.pageSize,
          returnedCount: query.returnedCount,
          pageFull: query.pageFull,
        })),
        truncated: result.truncated || result.papers.length > resolved.maxPapers,
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'search', title: `${args.startDate} to ${args.endDate}`, rawInput: `${args.queries.join(', ')}; ${args.categories.join(', ')}` }),
  }))
  ctx.tools.register(defineTool({
    name: 'arxiv_digest_source', description: 'Retrieve bounded, allowlisted text from the fixed official arXiv e-print endpoint for one bare arXiv id. This tool does not accept arbitrary URLs or write files.',
    parameters: {
      arxivId: { type: 'string', required: true, description: 'Bare modern or legacy arXiv id, such as 2608.00001 or hep-th/9901001.' },
      version: { type: 'integer', description: 'Optional positive e-print version.' },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      sourceUrl: { type: 'string', required: true }, format: { type: 'string', required: true }, compressedBytes: { type: 'integer', required: true }, decompressedBytes: { type: 'integer', required: true }, entriesSeen: { type: 'integer', required: true }, retainedTextBytes: { type: 'integer', required: true },
      files: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true }, text: { type: 'string', required: true }, byteLength: { type: 'integer', required: true } } } },
      truncated: { type: 'boolean', required: true },
    } }, render: (_args, value) => [{ type: 'text', text: formatSourceOutput(value) }] },
    timeoutMs: resolved.timeoutMs,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = parseSourceArgs(args)
      const result = await ctx.arxivDigest.retrieveSource(input, exec.signal)
      const projected = projectSourceFiles(result.files, resolved.maxSourceFiles, resolved.maxSourceCharacters)
      return {
        sourceUrl: result.sourceUrl,
        format: result.format,
        compressedBytes: result.compressedBytes,
        decompressedBytes: result.decompressedBytes,
        entriesSeen: result.entriesSeen,
        retainedTextBytes: result.retainedTextBytes,
        files: projected.files,
        truncated: projected.truncated,
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'search', title: args.arxivId, rawInput: args.version === undefined ? args.arxivId : `${args.arxivId}v${args.version}` }),
  }))
  ctx.tools.register(defineTool({
    name: 'arxiv_digest_verify_evidence', description: 'Retrieve one official arXiv source archive, extract cited HTTPS links on a closed public-host allowlist, and verify them through the configured web capability. Reachability is not proof of a substantive code, data, or weights release.',
    parameters: {
      arxivId: { type: 'string', required: true, description: 'Bare modern or legacy arXiv id, such as 2608.00001 or hep-th/9901001.' },
      version: { type: 'integer', description: 'Optional positive e-print version.' },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      sourceUrl: { type: 'string', required: true },
      evidence: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        kind: { type: 'string', required: true }, url: { type: 'string', required: true }, sourcePath: { type: 'string', required: true }, state: { type: 'string', required: true },
        finalUrl: { type: 'string' }, statusCode: { type: 'integer' }, contentKind: { type: 'string' }, bodyTruncated: { type: 'boolean' }, releasePendingLanguage: { type: 'boolean' }, errorCode: { type: 'string' }, errorMessage: { type: 'string' },
      } } },
      truncated: { type: 'boolean', required: true },
      evidencePath: { type: 'string', required: true },
      evidenceSha256: { type: 'string', required: true },
    } }, render: (_args, value) => [{ type: 'text', text: formatEvidenceOutput(value) }] },
    timeoutMs: resolved.timeoutMs,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = parseSourceArgs(args)
      const source = await ctx.arxivDigest.retrieveSource(input, exec.signal)
      const extracted = extractExternalEvidenceLinks(source.files, resolved.maxEvidenceLinks)
      const evidence = await verifyExternalEvidenceLinks(ctx.web, extracted.links, exec.signal)
      const session = exec.agent?.session
      if (session === undefined) throw new Error('arxiv_digest_verify_evidence requires an agent session to persist evidence')
      const generatedAt = new Date().toISOString()
      const verificationId = `${generatedAt.replaceAll(/[^0-9A-Za-z]/g, '')}-${hashCallId(String(exec.callId))}`
      const artifact: ArxivDigestVerificationEvidenceV1 = {
        schema: 'dsh.arxiv-digest.verification-evidence',
        version: 1,
        verificationId,
        generatedAt,
        request: { ...input },
        source: {
          sourceUrl: source.sourceUrl,
          requestedAt: source.requestedAt,
          format: source.format,
          compressedBytes: source.compressedBytes,
          decompressedBytes: source.decompressedBytes,
          entriesSeen: source.entriesSeen,
          retainedTextBytes: source.retainedTextBytes,
          files: source.files.map(file => ({ path: file.path, byteLength: file.byteLength })),
        },
        evidence,
        truncated: extracted.truncated,
      }
      const persisted = await persistArxivDigestVerificationEvidence(ctx, session, artifact, exec.signal)
      return { sourceUrl: source.sourceUrl, evidence, truncated: extracted.truncated, ...persisted }
    },
    presentCall: args => ({ card: 'generic', kind: 'search', title: args.arxivId, rawInput: args.version === undefined ? args.arxivId : `${args.arxivId}v${args.version}` }),
  }))
}
