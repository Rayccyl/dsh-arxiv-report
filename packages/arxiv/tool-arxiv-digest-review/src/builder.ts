/**
 * Build a versioned arXiv digest evidence artifact from authoritative workflow inputs.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/builder
 */

import type { ArxivDiscoveryResult, ArxivPaper, ArxivPaperProvenance } from '@deepseek-ai/dsh-arxiv-digest'
import {
  ARXIV_DIGEST_EVIDENCE_SCHEMA,
  arxivDigestPaperKey,
  ARXIV_DIGEST_EVIDENCE_VERSION,
  ARXIV_DIGEST_EXTRACTOR_REVISION,
  ARXIV_DIGEST_REPORT_RENDERER_REVISION,
  ARXIV_DIGEST_REVIEW_PROMPT_REVISION,
} from './artifact.ts'
import { createInitialArxivDigestP5Evidence, type ArxivDigestP5Evidence } from './quality.ts'
import type {
  ArxivDigestEvidenceAttempt,
  ArxivDigestEvidencePaper,
  ArxivDigestEvidenceRun,
  ArxivDigestEvidenceV3,
  ArxivDigestPaperReview,
  ArxivDigestSourceAttempt,
  ArxivDigestSelectorOutcome,
} from './artifact.ts'

/** Paper fields passed into and returned by the deployment-owned review workflow. */
export interface ArxivDigestWorkflowPaper {
  /** Stable arXiv identifier without a version suffix. */
  readonly arxivId: string
  /** E-print version when present. */
  readonly version?: number
  /** Normalized title. */
  readonly title: string
  /** Normalized abstract. */
  readonly summary: string
  /** Listed author names. */
  readonly authors: readonly string[]
  /** Original submission timestamp. */
  readonly submittedAt: string
  /** Last Atom update timestamp. */
  readonly updatedAt: string
  /** All returned categories. */
  readonly categories: readonly string[]
  /** Atom primary category when returned. */
  readonly primaryCategory?: string
  /** Canonical abstract URL. */
  readonly absUrl: string
  /** Canonical PDF URL when returned. */
  readonly pdfUrl?: string
  /** Discovery queries that found this paper. */
  readonly provenance: readonly ArxivPaperProvenance[]
}

/** One structured workflow result aligned with a selected paper. */
export type ArxivDigestWorkflowReviewItem =
  | { readonly paper: ArxivDigestWorkflowPaper; readonly status: 'completed'; readonly review: ArxivDigestPaperReview }
  | { readonly paper: ArxivDigestWorkflowPaper; readonly status: 'failed' }

/** Authoritative child-tool attempts observed while reviewing one paper. */
export interface ArxivDigestObservedAttempts {
  /** Source retrieval attempts in execution order. */
  readonly sourceAttempts: readonly ArxivDigestSourceAttempt[]
  /** External-evidence attempts in execution order. */
  readonly evidenceAttempts: readonly ArxivDigestEvidenceAttempt[]
}

/** Inputs needed to assemble one v3 evidence artifact. */
export interface BuildArxivDigestEvidenceInput {
  /** Candidate metadata used to validate the papers reviewed by this execution. */
  readonly discovery: ArxivDiscoveryResult
  /** Original discovery summary retained by a failed-paper rerun without rediscovery. */
  readonly inheritedDiscovery?: Pick<ArxivDigestEvidenceV3['discovery'], 'queries' | 'truncationReasons' | 'discoveredPapers' | 'truncated'>
  /** Complete selector outcome, including all discovery candidates. */
  readonly selector: ArxivDigestSelectorOutcome
  /** Papers admitted to review in workflow order. */
  readonly selectedPapers: readonly ArxivPaper[]
  /** Number of child agents started by the workflow. */
  readonly agentsStarted: number
  /** Workflow results in selected-paper order. */
  readonly reviews: readonly ArxivDigestWorkflowReviewItem[]
  /** Observed child-tool attempts keyed by arXiv id and optional version. */
  readonly attemptsByPaper: Readonly<Record<string, ArxivDigestObservedAttempts>>
  /** UTC artifact assembly timestamp. */
  readonly generatedAt: string
  /** Execution identity and optional failed-paper retry ancestry. */
  readonly run: ArxivDigestEvidenceRun
  /** P5 observations assembled by later evidence and source-analysis stages. */
  readonly p5?: ArxivDigestP5Evidence
}

function paperKey(paper: Pick<ArxivPaper, 'arxivId' | 'version'>): string {
  return arxivDigestPaperKey(paper)
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function discoveredPaperMatches(selected: ArxivPaper, discovered: ArxivPaper): boolean {
  return workflowPaperMatches(selected, discovered)
    && selected.updatedAt === discovered.updatedAt
    && selected.primaryCategory === discovered.primaryCategory
    && selected.pdfUrl === discovered.pdfUrl
    && selected.provenance.length === discovered.provenance.length
    && selected.provenance.every((item, index) => {
      const other = discovered.provenance[index]
      return other !== undefined
        && item.term === other.term
        && item.category === other.category
        && item.searchQuery === other.searchQuery
        && item.pageStart === other.pageStart
        && item.dateRange.startDate === other.dateRange.startDate
        && item.dateRange.endDate === other.dateRange.endDate
    })
}

function workflowPaperMatches(selected: ArxivPaper, workflow: ArxivDigestWorkflowPaper): boolean {
  return selected.arxivId === workflow.arxivId
    && selected.version === workflow.version
    && selected.title === workflow.title
    && selected.summary === workflow.summary
    && sameStrings(selected.authors, workflow.authors)
    && selected.submittedAt === workflow.submittedAt
    && selected.updatedAt === workflow.updatedAt
    && sameStrings(selected.categories, workflow.categories)
    && selected.primaryCategory === workflow.primaryCategory
    && selected.absUrl === workflow.absUrl
    && selected.pdfUrl === workflow.pdfUrl
    && selected.provenance.length === workflow.provenance.length
    && selected.provenance.every((item, index) => {
      const other = workflow.provenance[index]
      return other !== undefined
        && item.term === other.term
        && item.category === other.category
        && item.searchQuery === other.searchQuery
        && item.pageStart === other.pageStart
        && item.dateRange.startDate === other.dateRange.startDate
        && item.dateRange.endDate === other.dateRange.endDate
    })
}

function clonePaper(paper: ArxivPaper): ArxivDigestEvidencePaper {
  return {
    arxivId: paper.arxivId,
    ...(paper.version === undefined ? {} : { version: paper.version }),
    title: paper.title,
    summary: paper.summary,
    authors: [...paper.authors],
    submittedAt: paper.submittedAt,
    updatedAt: paper.updatedAt,
    categories: [...paper.categories],
    ...(paper.primaryCategory === undefined ? {} : { primaryCategory: paper.primaryCategory }),
    absUrl: paper.absUrl,
    ...(paper.pdfUrl === undefined ? {} : { pdfUrl: paper.pdfUrl }),
    provenance: paper.provenance.map(item => ({ ...item })),
  }
}

function cloneReview(review: ArxivDigestPaperReview): ArxivDigestPaperReview {
  return {
    ...review,
    evidenceNotes: [...review.evidenceNotes],
    caveats: [...review.caveats],
    citations: review.citations.map(citation => ({ ...citation })),
  }
}

function cloneAttempts(attempts: ArxivDigestObservedAttempts): ArxivDigestObservedAttempts {
  return {
    sourceAttempts: attempts.sourceAttempts.map(attempt => attempt.state === 'failed'
      ? { ...attempt }
      : { ...attempt, files: attempt.files.map(file => ({ ...file })) }),
    evidenceAttempts: attempts.evidenceAttempts.map(attempt => attempt.state === 'failed'
      ? { ...attempt }
      : { ...attempt, evidence: attempt.evidence.map(item => ({ ...item })) }),
  }
}

function validateProvenance(discovery: ArxivDiscoveryResult, paper: ArxivPaper): void {
  for (const provenance of paper.provenance) {
    const matched = discovery.queries.some(query => query.term === provenance.term
      && query.category === provenance.category
      && query.searchQuery === provenance.searchQuery
      && query.pageStart === provenance.pageStart
      && query.dateRange.startDate === provenance.dateRange.startDate
      && query.dateRange.endDate === provenance.dateRange.endDate)
    if (!matched) throw new Error(`paper provenance does not match an executed query for ${paperKey(paper)}`)
  }
}

function validateCitations(
  paper: ArxivPaper,
  review: ArxivDigestPaperReview,
  attempts: ArxivDigestObservedAttempts,
): void {
  const sourceLocators = new Set<string>()
  const externalLocators = new Set<string>()
  for (const attempt of attempts.sourceAttempts) {
    if (attempt.state === 'retrieved') for (const file of attempt.files) sourceLocators.add(file.path)
  }
  for (const attempt of attempts.evidenceAttempts) {
    if (attempt.state !== 'completed') continue
    for (const evidence of attempt.evidence) {
      sourceLocators.add(evidence.sourcePath)
      externalLocators.add(evidence.url)
      if (evidence.state === 'fetched') externalLocators.add(evidence.finalUrl)
    }
  }
  for (const citation of review.citations) {
    if (citation.source === 'abstract' && citation.locator !== paper.absUrl) {
      throw new Error(`abstract citation is not grounded for ${paperKey(paper)}: ${citation.locator}`)
    }
    if (citation.source === 'source' && !sourceLocators.has(citation.locator)) {
      throw new Error(`source citation is not grounded for ${paperKey(paper)}: ${citation.locator}`)
    }
    if (citation.source === 'external' && !externalLocators.has(citation.locator)) {
      throw new Error(`external citation is not grounded for ${paperKey(paper)}: ${citation.locator}`)
    }
  }
}


function sameEvidencePaper(left: ArxivDigestEvidencePaper, right: ArxivDigestEvidencePaper): boolean {
  return left.arxivId === right.arxivId
    && left.version === right.version
    && left.title === right.title
    && left.summary === right.summary
    && sameStrings(left.authors, right.authors)
    && left.submittedAt === right.submittedAt
    && left.updatedAt === right.updatedAt
    && sameStrings(left.categories, right.categories)
    && left.primaryCategory === right.primaryCategory
    && left.absUrl === right.absUrl
    && left.pdfUrl === right.pdfUrl
    && left.provenance.length === right.provenance.length
    && left.provenance.every((item, index) => {
      const other = right.provenance[index]
      return other !== undefined && item.term === other.term && item.category === other.category
        && item.searchQuery === other.searchQuery && item.pageStart === other.pageStart
        && item.dateRange?.startDate === other.dateRange?.startDate
        && item.dateRange?.endDate === other.dateRange?.endDate
    })
}

function cloneSelector(selector: ArxivDigestSelectorOutcome): ArxivDigestSelectorOutcome {
  return {
    status: selector.status,
    candidates: selector.candidates.map(candidate => ({
      ...candidate,
      authors: [...candidate.authors],
      categories: [...candidate.categories],
      provenance: candidate.provenance.map(item => ({
        ...item,
        ...(item.dateRange === undefined ? {} : { dateRange: { ...item.dateRange } }),
      })),
    })),
    results: selector.results.map(result => ({
      ...result,
      citations: result.citations.map(citation => ({ ...citation })),
    })),
    selectedPaperKeys: [...selector.selectedPaperKeys],
    maxReviewPapers: selector.maxReviewPapers,
    reviewCapApplied: selector.reviewCapApplied,
  }
}

function validateSelector(
  discovery: ArxivDiscoveryResult,
  selector: ArxivDigestSelectorOutcome,
  selectedPapers: readonly ArxivPaper[],
  run: ArxivDigestEvidenceRun,
): void {
  if (selector.status !== (run.kind === 'initial' ? 'completed' : 'inherited')) {
    throw new Error('selector status does not match the digest run kind')
  }
  if (selector.results.length !== selector.candidates.length) {
    throw new Error('selector results must cover every candidate')
  }
  const candidateKeys = selector.candidates.map(arxivDigestPaperKey)
  if (new Set(candidateKeys).size !== candidateKeys.length) throw new Error('selector candidates contain duplicate paper identities')
  if (!selector.results.every((result, index) => result.paperKey === candidateKeys[index])) {
    throw new Error('selector results must remain aligned with candidates')
  }
  const discoveredCandidates = discovery.papers.map(clonePaper)
  if (run.kind === 'initial') {
    if (selector.candidates.length !== discoveredCandidates.length
      || !selector.candidates.every((candidate, index) => {
        const discovered = discoveredCandidates[index]
        return discovered !== undefined && sameEvidencePaper(candidate, discovered)
      })) {
      throw new Error('selector candidates must exactly preserve discovery candidates')
    }
  }
  const selectedKeys = selectedPapers.map(paperKey)
  if (selector.selectedPaperKeys.length !== selectedKeys.length
    || !selector.selectedPaperKeys.every((key, index) => key === selectedKeys[index])) {
    throw new Error('selector selectedPaperKeys must match papers admitted to review')
  }
  const candidateByKey = new Map(selector.candidates.map(candidate => [arxivDigestPaperKey(candidate), candidate]))
  const resultByKey = new Map(selector.results.map(result => [result.paperKey, result]))
  for (const result of selector.results) {
    const candidate = candidateByKey.get(result.paperKey)
    if (candidate === undefined) throw new Error(`selector result references unknown candidate ${result.paperKey}`)
    if (result.reason.trim().length === 0 || result.citations.length === 0) throw new Error(`selector result is missing explanation for ${result.paperKey}`)
    for (const citation of result.citations) {
      if (citation.source !== 'abstract' || citation.locator !== candidate.absUrl || citation.supports.trim().length === 0) {
        throw new Error(`selector citation is not grounded for ${result.paperKey}`)
      }
    }
  }
  if (new Set(selector.selectedPaperKeys).size !== selector.selectedPaperKeys.length) throw new Error('selector selectedPaperKeys contain duplicates')
  if (selector.selectedPaperKeys.length > selector.maxReviewPapers) throw new Error('selector selectedPaperKeys exceed maxReviewPapers')
  for (const key of selector.selectedPaperKeys) {
    if (!candidateByKey.has(key)) throw new Error(`selector selectedPaperKeys reference unknown candidate ${key}`)
    if (resultByKey.get(key)?.decision === 'exclude') throw new Error(`selector selectedPaperKeys include excluded candidate ${key}`)
  }
  const eligible = selector.results.filter(result => result.decision !== 'exclude').map(result => result.paperKey)
  if (selector.reviewCapApplied !== (eligible.length > selector.maxReviewPapers)) {
    throw new Error('selector reviewCapApplied does not describe the eligible candidate count')
  }
  if (run.kind === 'initial' && !selector.reviewCapApplied
    && (eligible.length !== selector.selectedPaperKeys.length || !eligible.every(key => selector.selectedPaperKeys.includes(key)))) {
    throw new Error('selector omitted eligible candidates without a review cap')
  }
  for (const selected of selectedPapers) {
    const candidate = candidateByKey.get(paperKey(selected))
    if (candidate === undefined || !sameEvidencePaper(candidate, clonePaper(selected))) {
      throw new Error(`selected paper does not match selector candidate ${paperKey(selected)}`)
    }
  }
}

function validateSelection(discovery: ArxivDiscoveryResult, selectedPapers: readonly ArxivPaper[]): void {
  const discoveredByKey = new Map(discovery.papers.map((paper, index) => [paperKey(paper), { paper, index }] as const))
  if (discoveredByKey.size !== discovery.papers.length) throw new Error('discovery contains duplicate paper ids or versions')
  const selectedKeys = new Set<string>()
  for (const selected of selectedPapers) {
    const key = paperKey(selected)
    if (selectedKeys.has(key)) throw new Error(`selected papers contain duplicate ${key}`)
    selectedKeys.add(key)
    const discovered = discoveredByKey.get(key)
    if (discovered === undefined || !discoveredPaperMatches(selected, discovered.paper)) {
      throw new Error(`selected paper does not match discovery paper ${key}`)
    }
    validateProvenance(discovery, selected)
  }
}

function validateRunScope(run: ArxivDigestEvidenceRun, selectedPapers: readonly ArxivPaper[]): void {
  if (run.kind === 'initial') return
  const selectedKeys = selectedPapers.map(paperKey)
  if (run.paperKeys.length !== selectedKeys.length || !run.paperKeys.every((key, index) => key === selectedKeys[index])) {
    throw new Error('failed-paper rerun scope does not match selected papers')
  }
}

/**
 * Assemble one v3 evidence artifact without rendering its report.
 * @param input - Discovery, workflow results, and observed tool attempts.
 * @returns A v3 evidence artifact whose P5 asset states are present and Markdown hash is initially null.
 */
export function buildArxivDigestEvidence(input: BuildArxivDigestEvidenceInput): ArxivDigestEvidenceV3 {
  if (input.selectedPapers.length !== input.reviews.length) {
    throw new Error('selected papers and workflow reviews must have equal lengths')
  }
  validateSelection(input.discovery, input.selectedPapers)
  validateRunScope(input.run, input.selectedPapers)
  validateSelector(input.discovery, input.selector, input.selectedPapers, input.run)

  const papers = input.selectedPapers.map((paper, index) => {
    const workflow = input.reviews[index]
    if (workflow === undefined || !workflowPaperMatches(paper, workflow.paper)) {
      throw new Error(`workflow paper does not match selected paper ${paperKey(paper)}`)
    }
    const attempts = cloneAttempts(input.attemptsByPaper[paperKey(paper)] ?? { sourceAttempts: [], evidenceAttempts: [] })
    const shared = {
      paper: clonePaper(paper),
      sourceAttempts: attempts.sourceAttempts,
      evidenceAttempts: attempts.evidenceAttempts,
    }
    if (workflow.status === 'failed') return { ...shared, status: workflow.status } as const
    validateCitations(paper, workflow.review, attempts)
    return { ...shared, status: workflow.status, review: cloneReview(workflow.review) } as const
  })

  return {
    schema: ARXIV_DIGEST_EVIDENCE_SCHEMA,
    version: ARXIV_DIGEST_EVIDENCE_VERSION,
    generatedAt: input.generatedAt,
    run: input.run.kind === 'initial'
      ? { ...input.run }
      : { ...input.run, paperKeys: [...input.run.paperKeys] },
    request: {
      dateRange: { ...input.discovery.request.dateRange },
      queries: [...input.discovery.request.queries],
      categories: [...input.discovery.request.categories],
    },
    discovery: {
      queries: (input.inheritedDiscovery?.queries ?? input.discovery.queries).map(query => ({ ...query })),
      truncationReasons: [...(input.inheritedDiscovery?.truncationReasons ?? input.discovery.truncationReasons ?? [])],
      discoveredPapers: input.inheritedDiscovery?.discoveredPapers ?? input.discovery.papers.length,
      selectedPapers: input.selectedPapers.length,
      agentsStarted: input.agentsStarted,
      truncated: input.inheritedDiscovery?.truncated ?? input.discovery.truncated,
    },
    selector: cloneSelector(input.selector),
    papers,
    p5: input.p5 ?? createInitialArxivDigestP5Evidence(input.selectedPapers),
    revisions: {
      extractor: ARXIV_DIGEST_EXTRACTOR_REVISION,
      reviewPrompt: ARXIV_DIGEST_REVIEW_PROMPT_REVISION,
      reportRenderer: ARXIV_DIGEST_REPORT_RENDERER_REVISION,
    },
    report: { markdownSha256: null },
  }
}
