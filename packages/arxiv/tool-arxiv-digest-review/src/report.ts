/** Deterministic Markdown rendering and integrity hashing for arXiv digest evidence. */

import { createHash } from 'node:crypto'
import { arxivDigestPaperKey } from './artifact.ts'
import type { ArxivDigestFigureAsset } from './asset-index.ts'
import { appendArxivDigestMarkdownAssets } from './render.ts'
import type {
  ArxivDigestEvidenceAttempt,
  ArxivDigestEvidencePaperItem,
  ArxivDigestEvidenceV3,
  ArxivDigestSourceAttempt,
} from './artifact.ts'

/** One rendered Markdown report paired with evidence containing its exact byte hash. */
export interface FinalizedArxivDigestReport {
  /** Exact Markdown text, including its trailing newline. */
  readonly markdown: string
  /** Evidence with `report.markdownSha256` populated from the Markdown bytes. */
  readonly evidence: ArxivDigestEvidenceV3 & { readonly report: { readonly markdownSha256: string } }
}

function inline(value: string): string {
  return value.replaceAll(/\s+/g, ' ').replaceAll(/[\\`*_[\]{}()<>#+\-.!|]/g, '\\$&')
}

function list(values: readonly string[]): string {
  return values.length === 0 ? 'none' : values.map(inline).join(', ')
}

function renderSourceAttempt(lines: string[], attempt: ArxivDigestSourceAttempt, index: number): void {
  if (attempt.state === 'failed') {
    lines.push(`  - ${index + 1}. failed — ${inline(attempt.errorCode)} — ${inline(attempt.errorMessage)}`)
    return
  }
  const files = attempt.files.length === 0
    ? 'no retained files'
    : attempt.files.map(file => `${inline(file.path)} (${file.byteLength} bytes)`).join(', ')
  lines.push(
    `  - ${index + 1}. retrieved ${inline(attempt.format)} from ${inline(attempt.sourceUrl)}; ${files}; truncated: ${String(attempt.truncated)}`,
  )
}

function renderEvidenceAttempt(lines: string[], attempt: ArxivDigestEvidenceAttempt, index: number): void {
  if (attempt.state === 'failed') {
    lines.push(`  - ${index + 1}. failed — ${inline(attempt.errorCode)} — ${inline(attempt.errorMessage)}`)
    return
  }
  lines.push(`  - ${index + 1}. completed from ${inline(attempt.sourceUrl)}; truncated: ${String(attempt.truncated)}`)
  for (const item of attempt.evidence) {
    const outcome = item.state === 'failed'
      ? `failed ${inline(item.errorCode)} — ${inline(item.errorMessage)}`
      : `fetched ${item.statusCode} as ${inline(item.contentKind)} at ${inline(item.finalUrl)}`
    lines.push(`    - ${inline(item.kind)} — ${inline(item.url)} — source ${inline(item.sourcePath)} — ${outcome}`)
  }
}


function renderSelector(lines: string[], evidence: ArxivDigestEvidenceV3): void {
  const resultByKey = new Map(evidence.selector.results.map(result => [result.paperKey, result]))
  const reviewed = new Map(evidence.papers.map(item => [arxivDigestPaperKey(item.paper), item.status]))
  lines.push(
    '## Selector',
    '',
    `- Status: **${evidence.selector.status}**`,
    `- Candidates: ${evidence.selector.candidates.length}`,
    `- Selected for deep review: ${evidence.selector.selectedPaperKeys.length}`,
    `- Maximum deep reviews: ${evidence.selector.maxReviewPapers}`,
    `- Review cap applied: ${String(evidence.selector.reviewCapApplied)}`,
    '',
  )
  if (evidence.selector.candidates.length === 0) {
    lines.push('- none', '')
    return
  }
  for (const [index, candidate] of evidence.selector.candidates.entries()) {
    const key = arxivDigestPaperKey(candidate)
    const result = resultByKey.get(key)
    if (result === undefined) throw new Error(`selector report projection is missing ${key}`)
    lines.push(
      `${index + 1}. **${inline(key)}** — ${inline(result.decision)} — ${inline(result.reason)}`,
      `   - Deep review: **${reviewed.get(key) ?? 'not-selected'}**`,
      `   - Citation: ${result.citations.map(citation => `${inline(citation.locator)} (${inline(citation.supports)})`).join('; ')}`,
    )
  }
  lines.push('')
}

function renderPaper(lines: string[], item: ArxivDigestEvidencePaperItem, index: number): void {
  const { paper } = item
  const version = paper.version === undefined ? paper.arxivId : `${paper.arxivId}v${paper.version}`
  lines.push(
    `### ${index + 1}. ${inline(paper.title)}`,
    '',
    `- arXiv: ${inline(version)}`,
    `- Abstract: ${inline(paper.absUrl)}`,
    `- Authors: ${list(paper.authors)}`,
    `- Submitted: ${inline(paper.submittedAt)}`,
    `- Updated: ${inline(paper.updatedAt)}`,
    `- Categories: ${list(paper.categories)}`,
    `- Review status: **${item.status}**`,
  )
  if (item.status === 'completed') {
    lines.push(
      `- Recommendation: **${item.review.recommendation}**`,
      `- Relevance: ${inline(item.review.relevance)}`,
      `- Summary: ${inline(item.review.summary)}`,
      `- Source status: **${item.review.sourceStatus}**`,
      `- External evidence status: **${item.review.evidenceStatus}**`,
      `- Evidence notes: ${list(item.review.evidenceNotes)}`,
      `- Caveats: ${list(item.review.caveats)}`,
      '',
      '#### Citations',
      '',
    )
    if (item.review.citations.length === 0) lines.push('- none')
    for (const citation of item.review.citations) {
      lines.push(`- ${citation.source} — ${inline(citation.locator)} — ${inline(citation.supports)}`)
    }
  }
  lines.push('', '#### Observed source attempts', '')
  if (item.sourceAttempts.length === 0) lines.push('- none')
  item.sourceAttempts.forEach((attempt, attemptIndex) => renderSourceAttempt(lines, attempt, attemptIndex))
  lines.push('', '#### Observed external-evidence attempts', '')
  if (item.evidenceAttempts.length === 0) lines.push('- none')
  item.evidenceAttempts.forEach((attempt, attemptIndex) => renderEvidenceAttempt(lines, attempt, attemptIndex))
  lines.push('')
}

/**
 * Render a stable Markdown report using only fields stored in one evidence artifact.
 * @param evidence - Complete evidence artifact; its stored Markdown hash is ignored.
 * @param assets - Archived figure assets rendered as relative Markdown references.
 * @returns Exact Markdown text with one trailing newline.
 */
export function renderArxivDigestMarkdown(evidence: ArxivDigestEvidenceV3, assets: readonly ArxivDigestFigureAsset[] = []): string {
  const { startDate, endDate } = evidence.request.dateRange
  const lines = [
    `# arXiv Digest: ${startDate} to ${endDate}`,
    '',
    `- Generated at: ${inline(evidence.generatedAt)}`,
    `- Queries: ${list(evidence.request.queries)}`,
    `- Categories: ${list(evidence.request.categories)}`,
    `- Papers: ${evidence.discovery.selectedPapers} selected of ${evidence.discovery.discoveredPapers} discovered`,
    `- Review agents started: ${evidence.discovery.agentsStarted}`,
    `- Discovery truncated: ${String(evidence.discovery.truncated)}`,
    '',
    '## Executed queries',
    '',
  ]
  if (evidence.discovery.queries.length === 0) lines.push('- none')
  for (const [index, query] of evidence.discovery.queries.entries()) {
    lines.push(
      `${index + 1}. ${inline(query.term)} / ${inline(query.category)}`,
      `   - Query: ${inline(query.searchQuery)}`,
      `   - Requested at: ${inline(query.requestedAt)}`,
      `   - Returned: ${query.returnedCount}`,
    )
  }
  renderSelector(lines, evidence)
  lines.push('## Papers', '')
  if (evidence.papers.length === 0) lines.push('No papers were selected.', '')
  evidence.papers.forEach((item, index) => renderPaper(lines, item, index))
  return appendArxivDigestMarkdownAssets(`${lines.join('\n').trimEnd()}\n`, assets)
}

/**
 * Render Markdown and attach its exact UTF-8 SHA-256 to a new evidence object.
 * @param evidence - Draft evidence; its existing report hash is ignored.
 * @param assets - Archived figure assets rendered as relative Markdown references.
 * @returns The rendered Markdown and final evidence object.
 */
export function finalizeArxivDigestReport(
  evidence: ArxivDigestEvidenceV3,
  assets: readonly ArxivDigestFigureAsset[] = [],
): FinalizedArxivDigestReport {
  const markdown = renderArxivDigestMarkdown(evidence, assets)
  const markdownSha256 = createHash('sha256').update(markdown, 'utf8').digest('hex')
  return { markdown, evidence: { ...evidence, report: { markdownSha256 } } }
}
