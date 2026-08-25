/** External-evidence extraction and verification for arXiv source text. @module @deepseek-ai/dsh-tool-arxiv-digest/evidence */

import type { ArxivSourceFile } from '@deepseek-ai/dsh-arxiv-digest'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebRuntime } from '@deepseek-ai/dsh-web'

/** Closed public hosts that the verification tool may contact automatically. */
export type ExternalEvidenceKind = 'github' | 'huggingface' | 'gitcode' | 'gitee'

/** One normalized HTTPS link with the source file that first cited it. */
export interface ExternalEvidenceCandidate {
  /** Classified supported host, or `unsupported` when no P5-B inspector exists for the host. */
  readonly kind: ExternalEvidenceKind | 'unsupported'
  /** Normalized HTTPS URL without credentials or fragment. */
  readonly url: string
  /** arXiv source path containing the first occurrence. */
  readonly sourcePath: string
}

/** One normalized link hosted by a service the evidence tool can retrieve. */
export interface ExternalEvidenceLink extends ExternalEvidenceCandidate {
  /** Classified allowlisted host. */
  readonly kind: ExternalEvidenceKind
}

/** One completed or failed verification attempt. */
export type ExternalEvidenceVerification = ExternalEvidenceFetched | ExternalEvidenceFailed

/** Fetch metadata and bounded deterministic signals for one link. */
export interface ExternalEvidenceFetched extends ExternalEvidenceLink {
  /** Successful provider execution, including non-2xx HTTP responses. */
  readonly state: 'fetched'
  /** Final URL after provider-approved redirects. */
  readonly finalUrl: string
  /** Returned HTTP status. */
  readonly statusCode: number
  /** Provider-classified response body kind. */
  readonly contentKind: 'html' | 'text'
  /** Whether the web provider truncated the decoded body. */
  readonly bodyTruncated: boolean
  /** Whether the fetched body contains common unreleased-artifact wording. */
  readonly releasePendingLanguage: boolean
}

/** Structured web retrieval failure for one link. */
export interface ExternalEvidenceFailed extends ExternalEvidenceLink {
  /** Provider execution failed before a response could be represented. */
  readonly state: 'failed'
  /** Machine-routable web error code. */
  readonly errorCode: string
  /** Human-readable web error message. */
  readonly errorMessage: string
}

const EVIDENCE_HOSTS: Readonly<Record<string, ExternalEvidenceKind>> = {
  'github.com': 'github',
  'huggingface.co': 'huggingface',
  'gitcode.com': 'gitcode',
  'gitee.com': 'gitee',
}
const URL_CANDIDATE = /https:\/\/[^\s<>{}"']+/gi
const RELEASE_PENDING = /\b(?:coming soon|(?:code (?:will be|is planned to be)|to be) released|release plan|will release (?:the )?code)\b/i

/**
 * Extract normalized HTTPS links from retained source text, including unsupported
 * hosts so downstream evidence can record the explicit unsupported state.
 * @param files - bounded source files returned by `ctx.arxivDigest`.
 * @param maxLinks - maximum unique links retained for inspection.
 * @returns first-citation provenance and whether additional unique links were omitted.
 */
export function extractExternalEvidenceCandidates(files: readonly ArxivSourceFile[], maxLinks: number): {
  links: ExternalEvidenceCandidate[]
  truncated: boolean
} {
  const links: ExternalEvidenceCandidate[] = []
  const seen = new Set<string>()
  for (const file of files) {
    for (const match of file.text.matchAll(URL_CANDIDATE)) {
      const normalized = normalizeEvidenceCandidate(match[0])
      if (normalized === undefined || seen.has(normalized.url)) continue
      if (links.length === maxLinks) return { links, truncated: true }
      seen.add(normalized.url)
      links.push({ ...normalized, sourcePath: file.path })
    }
  }
  return { links, truncated: false }
}

/**
 * Extract normalized allowlisted HTTPS links from retained source text.
 * @param files - bounded source files returned by `ctx.arxivDigest`.
 * @param maxLinks - maximum unique links retained for verification.
 * @returns first-citation provenance and whether additional unique links were omitted.
 */
export function extractExternalEvidenceLinks(files: readonly ArxivSourceFile[], maxLinks: number): {
  links: ExternalEvidenceLink[]
  truncated: boolean
} {
  const links: ExternalEvidenceLink[] = []
  const seen = new Set<string>()
  for (const file of files) {
    for (const match of file.text.matchAll(URL_CANDIDATE)) {
      const normalized = normalizeEvidenceCandidate(match[0])
      if (normalized === undefined || normalized.kind === 'unsupported' || seen.has(normalized.url)) continue
      if (links.length === maxLinks) return { links, truncated: true }
      seen.add(normalized.url)
      links.push({
        kind: normalized.kind as ExternalEvidenceKind,
        url: normalized.url,
        sourcePath: file.path,
      })
    }
  }
  return { links, truncated: false }
}

/**
 * Verify links sequentially through the configured web capability.
 * @param web - selected `ctx.web` runtime.
 * @param links - normalized links from retained arXiv source.
 * @param signal - caller cancellation signal.
 * @returns per-link response metadata or structured web failure.
 */
export async function verifyExternalEvidenceLinks(
  web: Pick<WebRuntime, 'fetch'>,
  links: readonly ExternalEvidenceLink[],
  signal?: AbortSignal,
): Promise<ExternalEvidenceVerification[]> {
  const evidence: ExternalEvidenceVerification[] = []
  for (const link of links) {
    if (signal?.aborted) throw signal.reason
    try {
      const result = await web.fetch({ url: link.url }, signal)
      evidence.push({
        ...link,
        state: 'fetched',
        finalUrl: result.url,
        statusCode: result.statusCode,
        contentKind: result.body.kind,
        bodyTruncated: result.truncated,
        releasePendingLanguage: RELEASE_PENDING.test(result.body.content),
      })
    } catch (error) {
      if (signal?.aborted) throw signal.reason
      if (!isWebError(error)) throw error
      evidence.push({ ...link, state: 'failed', errorCode: error.code, errorMessage: error.message })
    }
  }
  return evidence
}

function isWebError(error: unknown): error is WebError {
  return typeof error === 'object'
    && error !== null
    && typeof (error as Readonly<Record<string, unknown>>)['code'] === 'string'
    && typeof (error as Readonly<Record<string, unknown>>)['message'] === 'string'
}

function normalizeEvidenceCandidate(candidate: string): Pick<ExternalEvidenceCandidate, 'kind' | 'url'> | undefined {
  const unescaped = trimTrailingPunctuation(candidate.replaceAll(/\\([_#%&])/g, '$1'))
  if (unescaped.includes('\\')) return undefined
  let url: URL
  try { url = new URL(unescaped) } catch { return undefined }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return undefined
  const kind = EVIDENCE_HOSTS[url.hostname.toLowerCase()] ?? 'unsupported'
  url.hostname = url.hostname.toLowerCase()
  url.hash = ''
  return { kind, url: url.href }
}

function trimTrailingPunctuation(value: string): string {
  return value.replace(/[.,;:!?\])]+$/g, '')
}
