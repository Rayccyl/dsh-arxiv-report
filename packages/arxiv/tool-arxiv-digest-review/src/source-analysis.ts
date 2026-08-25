/** Deterministic TeX source analysis for implementation cards and visual-asset inventory.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/source-analysis
 */

import { createHash } from 'node:crypto'
import { dirname, extname, posix } from 'node:path'
import type { ArxivSourceResult } from '@deepseek-ai/dsh-arxiv-digest'
import { arxivDigestPaperKey, type ArxivDigestEvidencePaper } from './artifact.ts'
import {
  arxivDigestFigureDirectory,
  renderArxivDigestEvidencePanel,
  sha256AssetBytes,
  type ArxivDigestAssetPayload,
  type ArxivDigestFigureAsset,
} from './asset-index.ts'
import type { ArxivDigestEvidenceId, ArxivDigestEvidenceRecord, ArxivDigestImplementationCardSummary } from './quality.ts'

/** Complete P5-C analysis output for one successfully retrieved source archive. */
export interface ArxivDigestSourceAnalysis {
  /** Implementation-card projection or an isolated source-analysis failure. */
  readonly implementationCard: ArxivDigestImplementationCardSummary
  /** Source-backed observations added to the canonical evidence document. */
  readonly evidenceRecords: readonly ArxivDigestEvidenceRecord[]
  /** Figure inventory records added to asset-index.json. */
  readonly figureAssets: readonly ArxivDigestFigureAsset[]
  /** Exact bytes for archived entries. */
  readonly assetPayloads: readonly ArxivDigestAssetPayload[]
}

type PaperType = ArxivDigestImplementationCardSummary['paperType']

interface SourceLine {
  readonly path: string
  readonly line: number
  readonly text: string
  readonly appendix: boolean
}

interface GraphicReference {
  readonly path: string
  readonly line: number
  readonly target: string
}

/** Analyze a retained official arXiv source archive without network or filesystem access.
 * @param paper - Selected paper metadata used for identifiers and card classification.
 * @param source - Retained source text and official visual assets.
 * @param observedAt - UTC timestamp attached to generated evidence records.
 * @returns Deterministic implementation card, TeX evidence, figure index records, and payload bytes.
 */
export function analyzeArxivDigestSource(
  paper: ArxivDigestEvidencePaper,
  source: ArxivSourceResult,
  observedAt: string,
): ArxivDigestSourceAnalysis {
  const paperId = arxivDigestPaperKey(paper)
  try {
    const main = selectMainTex(source)
    const tree = includeTree(source, main)
    const card = implementationCard(paper, source, tree)
    const evidenceRecords = cardEvidence(paperId, source, tree, observedAt)
    const figures = figureAssets(paperId, source, tree.graphics)
    return { implementationCard: card, evidenceRecords, ...figures }
  } catch (error) {
    const diagnostic = boundedError(error)
    return {
      implementationCard: {
        paperId,
        paperType: paperType(paper),
        fields: {},
        locators: {},
        status: 'failed',
        diagnostic,
      },
      evidenceRecords: [{
        evidenceId: evidenceIdFor(paperId, 0),
        paperId,
        kind: 'tex-source-analysis',
        sourceType: 'tex',
        source: source.sourceUrl,
        summary: `TeX source analysis failed: ${diagnostic}`,
        observedAt,
        status: 'failed',
      }],
      figureAssets: [],
      assetPayloads: [],
    }
  }
}

function selectMainTex(source: ArxivSourceResult): string {
  const texFiles = source.files.filter(file => /\.(?:tex|ltx)$/i.test(file.path)).sort((left, right) => left.path.localeCompare(right.path))
  const main = texFiles.find(file => /\\documentclass(?:\[[^\]]*\])?\s*\{[^}]+\}/.test(stripComments(file.text)))
    ?? texFiles.find(file => /\\begin\s*\{document\}/.test(stripComments(file.text)))
  if (main === undefined) throw new Error('no retained main TeX file contains \\documentclass or \\begin{document}')
  return main.path
}

function includeTree(
  source: ArxivSourceResult,
  main: string,
): { readonly lines: readonly SourceLine[]; readonly graphics: readonly GraphicReference[] } {
  const files = new Map(source.files.map(file => [file.path, file]))
  const lines: SourceLine[] = []
  const graphics: GraphicReference[] = []
  const visited = new Set<string>()
  const visit = (path: string, appendix: boolean): void => {
    if (visited.has(path)) return
    const file = files.get(path)
    if (file === undefined) throw new Error(`included TeX file "${path}" is not retained`)
    visited.add(path)
    let inAppendix = appendix
    for (const [offset, raw] of stripComments(file.text).split(/\r?\n/).entries()) {
      const line = offset + 1
      if (/\\appendix\b/.test(raw)) inAppendix = true
      lines.push({ path, line, text: raw, appendix: inAppendix })
      for (const target of commandArguments(raw, 'input').concat(commandArguments(raw, 'include'))) visit(resolveTexPath(path, target), inAppendix)
      for (const target of commandArguments(raw, 'includegraphics')) graphics.push({ path, line, target })
    }
  }
  visit(main, false)
  return { lines, graphics }
}

function commandArguments(line: string, command: string): string[] {
  const expression = new RegExp(String.raw`\\${command}(?:\s*\[[^\]]*\])?\s*\{([^}]*)\}`, 'g')
  const matches: string[] = []
  for (const match of line.matchAll(expression)) {
    const value = match[1]?.trim()
    if (value !== undefined && value.length > 0) matches.push(value)
  }
  return matches
}

function resolveTexPath(from: string, target: string): string {
  const resolved = resolveRelative(from, extname(target) === '' ? `${target}.tex` : target)
  if (!/\.(?:tex|ltx)$/i.test(resolved)) throw new Error(`included file "${target}" is not a TeX file`)
  return resolved
}

function resolveRelative(from: string, target: string): string {
  if (target.includes('\\') || target.startsWith('/') || /^[A-Za-z]:/.test(target)) throw new Error(`source reference "${target}" is not a relative POSIX path`)
  const resolved = posix.normalize(posix.join(dirname(from), target))
  if (resolved === '.' || resolved.startsWith('../') || resolved.includes('/../') || resolved.startsWith('/')) throw new Error(`source reference "${target}" escapes the archive`)
  return resolved
}

function implementationCard(
  paper: ArxivDigestEvidencePaper,
  source: ArxivSourceResult,
  tree: { readonly lines: readonly SourceLine[] },
): ArxivDigestImplementationCardSummary {
  const type = paperType(paper)
  const mainPath = tree.lines[0]?.path
  if (mainPath === undefined) throw new Error('main TeX file has no retained lines')
  const fields: Record<string, string> = { metadata: `Main TeX: ${mainPath}; retained source files: ${source.files.length}.` }
  const locators: Record<string, string> = { metadata: locator(tree.lines[0] as SourceLine) }
  for (const [field, keywords] of fieldKeywords(type)) {
    const match = tree.lines.find(line => keywords.some(keyword => keyword.test(line.text)))
    if (match === undefined) continue
    fields[field] = excerpt(match.text)
    locators[field] = locator(match)
  }
  return { paperId: arxivDigestPaperKey(paper), paperType: type, fields, locators, status: 'completed' }
}

function cardEvidence(
  paperId: string,
  source: ArxivSourceResult,
  tree: { readonly lines: readonly SourceLine[] },
  observedAt: string,
): readonly ArxivDigestEvidenceRecord[] {
  const records: ArxivDigestEvidenceRecord[] = []
  for (const line of tree.lines) {
    if (!/(?:\\(?:sub)*section\*?\s*\{|\\appendix\b|\\(?:input|include)\b)/.test(line.text)) continue
    const index = records.length
    records.push({
      evidenceId: evidenceIdFor(paperId, index),
      paperId,
      kind: line.appendix ? 'tex-appendix-locator' : 'tex-section-locator',
      sourceType: 'tex',
      source: source.sourceUrl,
      locator: locator(line),
      summary: line.appendix ? 'Retained appendix source locator.' : 'Retained TeX section or include locator.',
      observedAt,
      contentSha256: sha256(line.text),
      status: 'confirmed',
    })
  }
  return records
}

function figureAssets(paperId: string, source: ArxivSourceResult, graphics: readonly GraphicReference[]): Pick<ArxivDigestSourceAnalysis, 'figureAssets' | 'assetPayloads'> {
  if (graphics.length === 0) {
    const bytes = new TextEncoder().encode(renderArxivDigestEvidencePanel(paperId))
    const archivePath = `${arxivDigestFigureDirectory(paperId)}/evidence-panel.svg`
    return {
      figureAssets: [{ paperId, figureId: 'evidence-panel', kind: 'evidence-panel', status: 'archived', locator: source.sourceUrl, archivePath, sha256: sha256AssetBytes(bytes), mediaType: 'image/svg+xml' }],
      assetPayloads: [{ archivePath, bytes }],
    }
  }
  const sourceAssets = new Map(source.assets.map(asset => [asset.path, asset]))
  const figureAssets: ArxivDigestFigureAsset[] = []
  const assetPayloads: ArxivDigestAssetPayload[] = []
  for (const [index, graphic] of graphics.entries()) {
    const figureId = `figure-${String(index + 1).padStart(3, '0')}`
    const candidates = graphicCandidates(graphic.path, graphic.target)
    const retained = candidates.map(path => sourceAssets.get(path)).find(asset => asset !== undefined)
    const firstCandidate = candidates[0]
    if (firstCandidate === undefined) throw new Error('figure reference produced no source candidates')
    const path = retained?.path ?? firstCandidate
    const mediaType = retained?.mediaType ?? mediaTypeFor(extname(path).toLowerCase())
    const locator = `${graphic.path}:${graphic.line}`
    if (retained !== undefined) {
      const archivePath = `${arxivDigestFigureDirectory(paperId)}/${figureId}${extname(retained.path).toLowerCase()}`
      const bytes = Uint8Array.from(retained.bytes)
      figureAssets.push({ paperId, figureId, kind: 'paper-figure', status: 'archived', locator, sourcePath: retained.path, archivePath, sha256: sha256AssetBytes(bytes), mediaType })
      assetPayloads.push({ archivePath, bytes })
    } else {
      figureAssets.push({ paperId, figureId, kind: 'paper-figure', status: 'not-available', locator, mediaType, diagnostic: `No retained source asset resolves \\includegraphics{${graphic.target}}.` })
    }
  }
  return { figureAssets, assetPayloads }
}

function graphicCandidates(from: string, target: string): readonly string[] {
  const base = resolveRelative(from, target)
  if (extname(base) !== '') return [base]
  return ['.pdf', '.png', '.jpg', '.jpeg', '.svg', '.eps'].map(extension => `${base}${extension}`)
}

function mediaTypeFor(extension: string): ArxivDigestFigureAsset['mediaType'] {
  switch (extension) {
    case '.svg': return 'image/svg+xml'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.eps': return 'application/postscript'
    default: return 'application/pdf'
  }
}

function paperType(paper: ArxivDigestEvidencePaper): PaperType {
  const text = `${paper.title}\n${paper.summary}`.toLowerCase()
  if (/\bsurvey\b/.test(text)) return 'survey'
  if (/\b(?:dataset|corpus|data collection)\b/.test(text)) return 'dataset'
  if (/\b(?:benchmark|leaderboard|evaluation suite)\b/.test(text)) return 'benchmark'
  if (/\b(?:toolkit|library|resource)\b/.test(text)) return 'resource'
  return 'work'
}

function fieldKeywords(type: PaperType): readonly [string, readonly RegExp[]][] {
  const common: readonly [string, readonly RegExp[]][] = [
    ['positioning', [/\\(?:sub)*section\*?\s*\{[^}]*?(?:introduction|overview|background)/i]],
    ['motivation', [/(?:motivat|challenge|problem statement)/i]],
    ['experiments', [/(?:experiment|evaluation|results|benchmark)/i]],
    ['limitations', [/(?:limitation|failure case|ethical)/i]],
  ]
  if (type === 'dataset') return [...common, ['collection', [/(?:data collection|annotation|dataset construction)/i]], ['splits', [/(?:train|validation|test) split/i]]]
  if (type === 'benchmark') return [...common, ['tasks', [/(?:task|protocol|metric)/i]], ['baselines', [/(?:baseline|comparison)/i]]]
  if (type === 'survey') return [...common, ['coverage', [/(?:taxonomy|scope|survey)/i]], ['methodology', [/(?:search strategy|inclusion criteria|methodology)/i]]]
  if (type === 'resource') return [...common, ['interfaces', [/(?:api|installation|usage|toolkit)/i]], ['reproducibility', [/(?:repository|code|reproducib)/i]]]
  return [...common, ['architecture', [/(?:architecture|model|network|module)/i]], ['training', [/(?:optimization|optimizer|learning rate|batch size)/i]], ['inference', [/(?:inference|decoding|generation|latency)/i]], ['reproducibility', [/(?:implementation|hyperparameter|repository|code availability)/i]]]
}

function stripComments(text: string): string {
  return text.replace(/(^|[^\\])%.*/gm, '$1')
}

function excerpt(text: string): string {
  const result = text.replace(/\\(?:sub)*section\*?\s*\{([^}]*)\}/g, '$1').replace(/\\[A-Za-z]+(?:\[[^\]]*\])?\{([^}]*)\}/g, '$1').replace(/\s+/g, ' ').trim()
  return result.length <= 320 ? result : `${result.slice(0, 317)}...`
}

function locator(line: SourceLine): string {
  return `${line.path}:${line.line}`
}

function evidenceIdFor(paperId: string, index: number): ArxivDigestEvidenceId {
  return createHash('sha256').update(`p5c:${paperId}:tex:${index}`, 'utf8').digest('hex') as ArxivDigestEvidenceId
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.length <= 300 ? message : `${message.slice(0, 297)}...`
}
