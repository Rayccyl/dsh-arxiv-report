/** Deterministic TeX projection and bounded PDF rendering for arXiv digest artifacts.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/render
 */

import { createHash } from 'node:crypto'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { arxivDigestPaperKey, type ArxivDigestEvidenceV3 } from './artifact.ts'
import type { ArxivDigestFigureAsset } from './asset-index.ts'

/** Renderer selected for one PDF attempt. */
export type ArxivDigestPdfRenderer = 'xelatex' | 'pandoc'
/** Terminal state recorded for an attempted PDF renderer. */
export type ArxivDigestPdfRenderStatus = 'rendered' | 'unavailable' | 'failed' | 'invalid-output' | 'timed-out' | 'cancelled'

/** One bounded renderer diagnostic retained in the run manifest. */
export interface ArxivDigestPdfRenderAttempt {
  /** Renderer considered in fixed preference order. */
  readonly renderer: ArxivDigestPdfRenderer
  /** Workspace-relative input used by this renderer. */
  readonly inputPath: string
  /** SHA-256 of the exact renderer input bytes. */
  readonly inputSha256: string
  /** Whether the renderer executable resolved in the mounted execution world. */
  readonly availability: 'available' | 'unavailable'
  /** Resolved executable path when available. */
  readonly executablePath: string | null
  /** First non-empty line emitted by `--version`, or null when unavailable or unreported. */
  readonly toolVersion: string | null
  /** Final outcome of this attempt. */
  readonly status: ArxivDigestPdfRenderStatus
  /** PDF destination when a valid PDF was produced. */
  readonly outputPath: string | null
  /** SHA-256 of the validated PDF bytes when an output was produced. */
  readonly outputSha256: string | null
  /** Process exit code, when a renderer process was started. */
  readonly exitCode: number | null
  /** Process termination signal, when a renderer process was started. */
  readonly signal: NodeJS.Signals | null
  /** Whether retained stdout lost an earlier prefix. */
  readonly stdoutLossy: boolean
  /** Whether retained stderr lost an earlier prefix. */
  readonly stderrLossy: boolean
  /** Bounded renderer diagnostic; null for a successful render. */
  readonly diagnostic: string | null
}

/** Final rendering state and its ordered renderer diagnostics. */
export interface ArxivDigestPdfRenderResult {
  /** Final state of the PDF rendering phase. */
  readonly status: ArxivDigestPdfRenderStatus
  /** Renderer that produced the official PDF, if any. */
  readonly renderer: ArxivDigestPdfRenderer | null
  /** Validated PDF bytes; absent unless `status` is `rendered`. */
  readonly pdfBytes: Uint8Array | null
  /** SHA-256 of `pdfBytes`; absent unless `status` is `rendered`. */
  readonly pdfSha256: string | null
  /** Ordered diagnostic records for every renderer considered. */
  readonly attempts: readonly ArxivDigestPdfRenderAttempt[]
}

/** Deployment-owned limits and executable names for PDF rendering. */
export interface ArxivDigestPdfRenderConfig {
  /** Configured XeLaTeX executable name or absolute path. */
  readonly xelatexCommand: string
  /** Configured Pandoc executable name or absolute path. */
  readonly pandocCommand: string
  /** Maximum time one renderer lookup/version/render sequence may consume. */
  readonly timeoutMs: number
  /** TERM-to-KILL grace passed to the subprocess capability. */
  readonly graceMs: number
  /** Retained byte cap for each renderer stdout and stderr stream. */
  readonly outputMaxBytes: number
  /** Inclusive byte cap accepted for one rendered PDF. */
  readonly maxPdfBytes: number
}

/** Resolved artifact locations used by the renderer. */
export interface ArxivDigestPdfRenderInput {
  /** Session cwd used for filesystem target resolution. */
  readonly cwd: string
  /** Resolved run directory shared by filesystem and subprocess providers. */
  readonly runTarget: FsTarget
  /** Workspace-relative Markdown report path. */
  readonly markdownPath: string
  /** Exact UTF-8 Markdown content hash. */
  readonly markdownSha256: string
  /** Workspace-relative TeX report path. */
  readonly texPath: string
  /** Exact UTF-8 TeX content hash. */
  readonly texSha256: string
  /** Workspace-relative staging path a renderer may overwrite. */
  readonly stagingPdfPath: string
  /** Workspace-relative official PDF path, recorded only after validation. */
  readonly pdfPath: string
  /** Optional caller cancellation. */
  readonly signal?: AbortSignal
}

/** Minimal subprocess/filesystem surface used by the renderer and its unit tests. */
export interface ArxivDigestPdfRendererRuntime {
  /** Mounted filesystem shared with the subprocess execution world. */
  readonly fs: Pick<FileSystem, 'resolve' | 'processPath' | 'readBytes'>
  /** Managed subprocess service. */
  readonly subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>
}

interface RenderAbort {
  readonly signal: AbortSignal
  readonly timedOut: () => boolean
  readonly cancelled: () => boolean
  readonly dispose: () => void
}

interface CollectedOutput {
  readonly stdout: string
  readonly stderr: string
  readonly stdoutLossy: boolean
  readonly stderrLossy: boolean
}

function tex(value: string): string {
  return value
    .replaceAll('\\', '\\textbackslash{}')
    .replaceAll('&', '\\&')
    .replaceAll('%', '\\%')
    .replaceAll('$', '\\$')
    .replaceAll('#', '\\#')
    .replaceAll('_', '\\_')
    .replaceAll('{', '\\{')
    .replaceAll('}', '\\}')
    .replaceAll('~', '\\textasciitilde{}')
    .replaceAll('^', '\\textasciicircum{}')
    .replaceAll(/\s+/g, ' ')
}

function texPath(path: string): string {
  return `\\detokenize{${path}}`
}

function archivedAssets(assets: readonly ArxivDigestFigureAsset[]): readonly ArxivDigestFigureAsset[] {
  return assets.filter((asset): asset is ArxivDigestFigureAsset & { readonly archivePath: string } => asset.status === 'archived' && asset.archivePath !== undefined)
}

function renderFigureSection(lines: string[], assets: readonly ArxivDigestFigureAsset[]): void {
  lines.push('## Visual assets', '')
  if (assets.length === 0) {
    lines.push('- none', '')
    return
  }
  for (const asset of assets) {
    const identity = `${asset.paperId} / ${asset.figureId}`
    if (asset.status === 'archived' && asset.archivePath !== undefined) {
      lines.push(`### ${identity}`, '', `![${asset.kind}: ${asset.locator}](${asset.archivePath})`, '')
      continue
    }
    lines.push(`- ${identity} — ${asset.status} — ${asset.locator}${asset.diagnostic === undefined ? '' : ` — ${asset.diagnostic}`}`)
  }
  lines.push('')
}

/**
 * Append deterministic visual-asset references to a Markdown report.
 * @param markdown - Base report generated from evidence.
 * @param assets - Asset-index entries in durable output order.
 * @returns Markdown with one trailing newline.
 */
export function appendArxivDigestMarkdownAssets(markdown: string, assets: readonly ArxivDigestFigureAsset[]): string {
  const lines = [markdown.trimEnd(), '']
  renderFigureSection(lines, assets)
  return `${lines.join('\n').trimEnd()}\n`
}

/**
 * Render a deterministic TeX report from evidence and the same asset-index entries used by Markdown.
 * @param evidence - Finalized evidence artifact.
 * @param assets - Asset-index entries in durable output order.
 * @returns Exact TeX text with one trailing newline.
 */
export function renderArxivDigestTex(evidence: ArxivDigestEvidenceV3, assets: readonly ArxivDigestFigureAsset[]): string {
  const { startDate, endDate } = evidence.request.dateRange
  const lines = [
    '\\documentclass[11pt]{article}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{graphicx}',
    '\\usepackage[T1]{fontenc}',
    '\\begin{document}',
    `\\section*{arXiv Digest: ${tex(startDate)} to ${tex(endDate)}}`,
    `Generated at: ${tex(evidence.generatedAt)}\\\\`,
    `Queries: ${tex(evidence.request.queries.join(', ') || 'none')}\\\\`,
    `Categories: ${tex(evidence.request.categories.join(', ') || 'none')}\\\\`,
    `Papers: ${evidence.discovery.selectedPapers} selected of ${evidence.discovery.discoveredPapers} discovered.`,
    '\\section*{Papers}',
  ]
  if (evidence.papers.length === 0) lines.push('No papers were selected.')
  for (const [index, item] of evidence.papers.entries()) {
    const key = arxivDigestPaperKey(item.paper)
    lines.push(`\\subsection*{${index + 1}. ${tex(item.paper.title)}}`, `arXiv: ${tex(key)}\\\\`, `Review status: ${tex(item.status)}\\\\`)
    if (item.status === 'completed') {
      lines.push(`Recommendation: ${tex(item.review.recommendation)}\\\\`, `Summary: ${tex(item.review.summary)}\\\\`, `Caveats: ${tex(item.review.caveats.join('; ') || 'none')}`)
    }
  }
  lines.push('\\section*{Visual assets}')
  const archived = archivedAssets(assets)
  if (assets.length === 0) lines.push('None.')
  for (const asset of assets) {
    lines.push(`\\subsection*{${tex(asset.paperId)} / ${tex(asset.figureId)}}`, `Status: ${tex(asset.status)}\\\\`, `Locator: ${tex(asset.locator)}\\\\`)
    if (asset.status === 'archived' && asset.archivePath !== undefined) {
      lines.push(`\\includegraphics[width=\\linewidth]{${texPath(asset.archivePath)}}`)
      continue
    }
    if (asset.diagnostic !== undefined) lines.push(`Diagnostic: ${tex(asset.diagnostic)}\\\\`)
  }
  if (archived.length === 0 && assets.length > 0) lines.push('No archived visual asset is available for embedding.')
  lines.push('\\end{document}', '')
  return lines.join('\n')
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function createRenderAbort(outer: AbortSignal | undefined, timeoutMs: number): RenderAbort {
  const controller = new AbortController()
  let didTimeout = false
  let didCancel = outer?.aborted ?? false
  const cancel = () => {
    didCancel = true
    controller.abort()
  }
  if (outer !== undefined) outer.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    cancelled: () => didCancel,
    dispose: () => {
      clearTimeout(timer)
      if (outer !== undefined) outer.removeEventListener('abort', cancel)
    },
  }
}

function output(handle: SubprocessHandle): CollectedOutput {
  const stdout = handle.collected.stdout?.readFrom(0)
  const stderr = handle.collected.stderr?.readFrom(0)
  return {
    stdout: stdout?.text ?? '',
    stderr: stderr?.text ?? '',
    stdoutLossy: stdout?.lossy ?? false,
    stderrLossy: stderr?.lossy ?? false,
  }
}

function summary(value: string): string | null {
  const result = value.replaceAll(/\s+/g, ' ').trim()
  return result.length === 0 ? null : result
}

function versionLine(collected: CollectedOutput): string | null {
  const line = `${collected.stdout}\n${collected.stderr}`.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0)
  return line === undefined ? null : line
}

function abortStatus(abort: RenderAbort): ArxivDigestPdfRenderStatus | undefined {
  if (abort.timedOut()) return 'timed-out'
  if (abort.cancelled()) return 'cancelled'
  return undefined
}

function diagnosticFrom(error: unknown, collected?: CollectedOutput, outcome?: SubprocessOutcome): string {
  const text = collected === undefined ? undefined : summary(collected.stderr) ?? summary(collected.stdout)
  if (text !== undefined && text !== null) return text
  if (error instanceof Error && error.message.length > 0) return error.message
  if (outcome !== undefined) return `renderer exited with code ${String(outcome.exitCode)} and signal ${String(outcome.signal)}`
  return 'renderer did not produce a diagnostic'
}

/**
 * Check the bounded PDF framing required before promoting one renderer output.
 * @param bytes - Candidate PDF bytes from the renderer staging path.
 * @returns Whether the bytes have a PDF header and an EOF marker in their final KiB.
 */
export function isValidArxivDigestPdf(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  const header = new TextDecoder().decode(bytes.subarray(0, 8))
  if (!header.startsWith('%PDF-')) return false
  const tail = new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 1024)))
  return tail.includes('%%EOF')
}

function unavailableAttempt(
  renderer: ArxivDigestPdfRenderer,
  inputPath: string,
  inputSha256: string,
  diagnostic: string,
): ArxivDigestPdfRenderAttempt {
  return {
    renderer,
    inputPath,
    inputSha256,
    availability: 'unavailable',
    executablePath: null,
    toolVersion: null,
    status: 'unavailable',
    outputPath: null,
    outputSha256: null,
    exitCode: null,
    signal: null,
    stdoutLossy: false,
    stderrLossy: false,
    diagnostic,
  }
}

async function executeRenderer(
  runtime: ArxivDigestPdfRendererRuntime,
  renderer: ArxivDigestPdfRenderer,
  command: string,
  inputPath: string,
  inputSha256: string,
  args: (executable: string, runPath: string, inputProcessPath: string, stagingPdfProcessPath: string) => readonly string[],
  input: ArxivDigestPdfRenderInput,
  config: ArxivDigestPdfRenderConfig,
  abort: RenderAbort,
): Promise<{ readonly attempt: ArxivDigestPdfRenderAttempt; readonly pdfBytes: Uint8Array | null }> {
  let executable: string
  try {
    executable = await runtime.subprocess.resolveExecutable(command, undefined, abort.signal)
  } catch (error: unknown) {
    const status = abortStatus(abort)
    if (status !== undefined) {
      return {
        attempt: { ...unavailableAttempt(renderer, inputPath, inputSha256, diagnosticFrom(error)), status, availability: 'unavailable' },
        pdfBytes: null,
      }
    }
    return { attempt: unavailableAttempt(renderer, inputPath, inputSha256, diagnosticFrom(error)), pdfBytes: null }
  }

  const runPath = runtime.fs.processPath(input.runTarget)
  const inputTarget = await runtime.fs.resolve(inputPath, { cwd: input.cwd, signal: abort.signal })
  const stagingTarget = await runtime.fs.resolve(input.stagingPdfPath, { cwd: input.cwd, signal: abort.signal })
  const inputProcessPath = runtime.fs.processPath(inputTarget)
  const stagingPdfProcessPath = runtime.fs.processPath(stagingTarget)
  let toolVersion: string | null = null
  try {
    const version = runtime.subprocess.spawn({
      argv: [executable, '--version'],
      cwd: runPath,
      stdio: { stdin: 'ignore', stdout: { maxBytes: config.outputMaxBytes }, stderr: { maxBytes: config.outputMaxBytes } },
      graceMs: config.graceMs,
      signal: abort.signal,
    })
    await version.done
    toolVersion = versionLine(output(version))
  } catch {
    // A renderer may still produce a PDF when its version flag is unavailable.
  }
  const abortedBeforeSpawn = abortStatus(abort)
  if (abortedBeforeSpawn !== undefined) {
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: abortedBeforeSpawn, outputPath: null, outputSha256: null, exitCode: null, signal: null,
        stdoutLossy: false, stderrLossy: false, diagnostic: 'renderer did not start before cancellation',
      },
      pdfBytes: null,
    }
  }

  let handle: SubprocessHandle
  try {
    handle = runtime.subprocess.spawn({
      argv: args(executable, runPath, inputProcessPath, stagingPdfProcessPath),
      cwd: runPath,
      stdio: { stdin: 'ignore', stdout: { maxBytes: config.outputMaxBytes }, stderr: { maxBytes: config.outputMaxBytes } },
      graceMs: config.graceMs,
      signal: abort.signal,
    })
  } catch (error: unknown) {
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: abortStatus(abort) ?? 'failed', outputPath: null, outputSha256: null, exitCode: null, signal: null,
        stdoutLossy: false, stderrLossy: false, diagnostic: diagnosticFrom(error),
      },
      pdfBytes: null,
    }
  }

  let outcome: SubprocessOutcome
  try {
    outcome = await handle.done
  } catch (error: unknown) {
    const collected = output(handle)
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: abortStatus(abort) ?? 'failed', outputPath: null, outputSha256: null, exitCode: null, signal: null,
        stdoutLossy: collected.stdoutLossy, stderrLossy: collected.stderrLossy, diagnostic: diagnosticFrom(error, collected),
      },
      pdfBytes: null,
    }
  }
  const collected = output(handle)
  const status = abortStatus(abort)
  if (status !== undefined || outcome.exitCode !== 0) {
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: status ?? 'failed', outputPath: null, outputSha256: null, exitCode: outcome.exitCode, signal: outcome.signal,
        stdoutLossy: collected.stdoutLossy, stderrLossy: collected.stderrLossy, diagnostic: diagnosticFrom(undefined, collected, outcome),
      },
      pdfBytes: null,
    }
  }
  try {
    const pdfBytes = await runtime.fs.readBytes(stagingTarget, abort.signal, config.maxPdfBytes)
    if (!isValidArxivDigestPdf(pdfBytes)) {
      return {
        attempt: {
          renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
          status: 'invalid-output', outputPath: null, outputSha256: null, exitCode: outcome.exitCode, signal: outcome.signal,
          stdoutLossy: collected.stdoutLossy, stderrLossy: collected.stderrLossy, diagnostic: 'renderer output is empty or is not a complete PDF document',
        },
        pdfBytes: null,
      }
    }
    const outputSha256 = sha256Bytes(pdfBytes)
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: 'rendered', outputPath: input.pdfPath, outputSha256, exitCode: outcome.exitCode, signal: outcome.signal,
        stdoutLossy: collected.stdoutLossy, stderrLossy: collected.stderrLossy, diagnostic: null,
      },
      pdfBytes,
    }
  } catch (error: unknown) {
    return {
      attempt: {
        renderer, inputPath, inputSha256, availability: 'available', executablePath: executable, toolVersion,
        status: abortStatus(abort) ?? 'invalid-output', outputPath: null, outputSha256: null, exitCode: outcome.exitCode, signal: outcome.signal,
        stdoutLossy: collected.stdoutLossy, stderrLossy: collected.stderrLossy, diagnostic: diagnosticFrom(error, collected, outcome),
      },
      pdfBytes: null,
    }
  }
}

/**
 * Render a PDF through the mounted subprocess and filesystem capabilities without fabricating a PDF on failure.
 * @param runtime - Shared execution-world services.
 * @param input - Resolved report locations and optional cancellation.
 * @param config - Deployment-owned renderer commands and resource bounds.
 * @returns Validated PDF bytes only when one renderer completed successfully, plus durable diagnostics.
 */
export async function renderArxivDigestPdf(
  runtime: ArxivDigestPdfRendererRuntime,
  input: ArxivDigestPdfRenderInput,
  config: ArxivDigestPdfRenderConfig,
): Promise<ArxivDigestPdfRenderResult> {
  const abort = createRenderAbort(input.signal, config.timeoutMs)
  try {
    const xelatex = await executeRenderer(
      runtime, 'xelatex', config.xelatexCommand, input.texPath, input.texSha256,
      (executable, runPath, inputProcessPath) => [
        executable, '-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', '-jobname=report.rendered', `-output-directory=${runPath}`, inputProcessPath,
      ], input, config, abort,
    )
    if (xelatex.attempt.status === 'rendered') {
      return { status: 'rendered', renderer: 'xelatex', pdfBytes: xelatex.pdfBytes, pdfSha256: xelatex.attempt.outputSha256, attempts: [xelatex.attempt] }
    }
    if (xelatex.attempt.status !== 'unavailable') {
      return { status: xelatex.attempt.status, renderer: null, pdfBytes: null, pdfSha256: null, attempts: [xelatex.attempt] }
    }
    const pandoc = await executeRenderer(
      runtime, 'pandoc', config.pandocCommand, input.markdownPath, input.markdownSha256,
      (executable, runPath, inputProcessPath, stagingPdfProcessPath) => [
        executable, inputProcessPath, `--output=${stagingPdfProcessPath}`, `--resource-path=${runPath}`,
      ], input, config, abort,
    )
    if (pandoc.attempt.status === 'rendered') {
      return { status: 'rendered', renderer: 'pandoc', pdfBytes: pandoc.pdfBytes, pdfSha256: pandoc.attempt.outputSha256, attempts: [xelatex.attempt, pandoc.attempt] }
    }
    return { status: pandoc.attempt.status, renderer: null, pdfBytes: null, pdfSha256: null, attempts: [xelatex.attempt, pandoc.attempt] }
  } finally {
    abort.dispose()
  }
}
