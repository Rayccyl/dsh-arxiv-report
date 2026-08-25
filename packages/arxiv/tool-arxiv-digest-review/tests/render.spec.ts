import { describe, expect, it, vi } from 'vitest'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import {
  isValidArxivDigestPdf,
  renderArxivDigestPdf,
  type ArxivDigestPdfRenderConfig,
  type ArxivDigestPdfRendererRuntime,
} from '../src/render.ts'

const ROOT = '/workspace'
const RUN_PATH = `${ROOT}/arxiv-digests/2026-08-01_2026-08-07/2026-08-19T000000000Z-00000000`
const RUN_DIRECTORY = 'arxiv-digests/2026-08-01_2026-08-07/2026-08-19T000000000Z-00000000'
const MARKDOWN_PATH = `${RUN_DIRECTORY}/report.md`
const TEX_PATH = `${RUN_DIRECTORY}/report.tex`
const STAGING_PDF_PATH = `${RUN_DIRECTORY}/report.rendered.pdf`
const PDF_PATH = `${RUN_DIRECTORY}/report.pdf`
const STAGING_PROCESS_PATH = `${ROOT}/${STAGING_PDF_PATH}`
const VALID_PDF = new TextEncoder().encode('%PDF-1.7\nrendered digest\n%%EOF\n')

function target(displayPath: string): FsTarget {
  return { displayPath } as FsTarget
}

function config(overrides: Partial<ArxivDigestPdfRenderConfig> = {}): ArxivDigestPdfRenderConfig {
  return {
    xelatexCommand: 'xelatex',
    pandocCommand: 'pandoc',
    timeoutMs: 1_000,
    graceMs: 50,
    outputMaxBytes: 4_096,
    maxPdfBytes: 1_000_000,
    ...overrides,
  }
}

function input(signal?: AbortSignal) {
  return {
    cwd: ROOT,
    runTarget: target(RUN_PATH),
    markdownPath: MARKDOWN_PATH,
    markdownSha256: 'a'.repeat(64),
    texPath: TEX_PATH,
    texSha256: 'b'.repeat(64),
    stagingPdfPath: STAGING_PDF_PATH,
    pdfPath: PDF_PATH,
    ...(signal === undefined ? {} : { signal }),
  }
}

interface ScriptedProcess {
  readonly outcome?: SubprocessOutcome
  readonly pdfBytes?: Uint8Array
  readonly stdout?: string
  readonly stderr?: string
}

interface FakeRenderer {
  runtime: ArxivDigestPdfRendererRuntime
  readonly specs: SubprocessSpawnSpec[]
  readonly resolveCalls: string[]
  readonly files: Map<string, Uint8Array>
  process: (spec: SubprocessSpawnSpec) => ScriptedProcess
  resolve: (command: string, signal: AbortSignal | undefined) => Promise<string>
}

function reader(text: string) {
  return { readFrom: () => ({ text, nextOffset: 0, lossy: false }) }
}

function handle(_spec: SubprocessSpawnSpec, process: ScriptedProcess): SubprocessHandle {
  const collected = { stdout: reader(process.stdout ?? ''), stderr: reader(process.stderr ?? '') }
  return {
    pid: 1,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    collected,
    done: Promise.resolve(process.outcome ?? { exitCode: 0, signal: null }),
    terminate: () => {},
    waitForExit: async () => true,
  }
}

function fakeRenderer(): FakeRenderer {
  const specs: SubprocessSpawnSpec[] = []
  const resolveCalls: string[] = []
  const files = new Map<string, Uint8Array>()
  const fake: FakeRenderer = {
    specs,
    resolveCalls,
    files,
    process: spec => spec.argv.includes('--version')
      ? { stdout: `${spec.argv[0]} version 1.0\n` }
      : { pdfBytes: VALID_PDF },
    resolve: async command => `/tools/${command}`,
    runtime: undefined as unknown as ArxivDigestPdfRendererRuntime,
  }
  fake.runtime = {
    fs: {
      resolve: async (path, options) => target(path.startsWith('/') ? path : `${options?.cwd ?? ROOT}/${path}`),
      processPath: value => value.displayPath,
      readBytes: async (value) => {
        const bytes = files.get(value.displayPath)
        if (bytes === undefined) throw new Error(`missing fake file: ${value.displayPath}`)
        return bytes
      },
    },
    subprocess: {
      resolveExecutable: async (command, _environment, signal) => {
        resolveCalls.push(command)
        return await fake.resolve(command, signal)
      },
      spawn: (spec) => {
        specs.push(spec)
        const scripted = fake.process(spec)
        if (!spec.argv.includes('--version') && scripted.pdfBytes !== undefined) files.set(STAGING_PROCESS_PATH, scripted.pdfBytes)
        return handle(spec, scripted)
      },
    },
  }
  return fake
}

function waitForAbort(signal: AbortSignal | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal === undefined) {
      reject(new Error('renderer did not receive an abort signal'))
      return
    }
    if (signal.aborted) {
      resolve('renderer aborted')
      return
    }
    signal.addEventListener('abort', () => resolve('renderer aborted'), { once: true })
  })
}

describe('arXiv digest PDF renderer', () => {
  it('renders with XeLaTeX first using the run directory, a staging job name, and no shell escape', async () => {
    const fake = fakeRenderer()
    const result = await renderArxivDigestPdf(fake.runtime, input(), config())

    expect(result).toMatchObject({ status: 'rendered', renderer: 'xelatex', pdfBytes: VALID_PDF })
    expect(result.pdfSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(result.attempts).toMatchObject([{ renderer: 'xelatex', status: 'rendered', outputPath: PDF_PATH }])
    expect(fake.resolveCalls).toEqual(['xelatex'])
    expect(fake.specs).toHaveLength(2)
    expect(fake.specs[1]).toMatchObject({
      argv: [
        '/tools/xelatex',
        '-interaction=nonstopmode',
        '-halt-on-error',
        '-no-shell-escape',
        '-jobname=report.rendered',
        `-output-directory=${RUN_PATH}`,
        `${ROOT}/${TEX_PATH}`,
      ],
      cwd: RUN_PATH,
      graceMs: 50,
    })
  })

  it('uses Pandoc only after XeLaTeX is unavailable, with the Markdown report and run resource path', async () => {
    const fake = fakeRenderer()
    fake.resolve = async (command) => {
      if (command === 'xelatex') throw new Error('xelatex is unavailable')
      return '/tools/pandoc'
    }

    const result = await renderArxivDigestPdf(fake.runtime, input(), config())

    expect(result).toMatchObject({ status: 'rendered', renderer: 'pandoc' })
    expect(result.attempts).toMatchObject([
      { renderer: 'xelatex', availability: 'unavailable', status: 'unavailable' },
      { renderer: 'pandoc', availability: 'available', status: 'rendered', outputPath: PDF_PATH },
    ])
    expect(fake.specs).toHaveLength(2)
    expect(fake.specs[1]).toMatchObject({
      argv: ['/tools/pandoc', `${ROOT}/${MARKDOWN_PATH}`, `--output=${STAGING_PROCESS_PATH}`, `--resource-path=${RUN_PATH}`],
      cwd: RUN_PATH,
    })
  })

  it('does not try Pandoc when available XeLaTeX fails', async () => {
    const fake = fakeRenderer()
    fake.process = spec => spec.argv.includes('--version') ? { stdout: 'XeLaTeX 1.0\n' } : { outcome: { exitCode: 1, signal: null }, stderr: 'TeX failed' }

    const result = await renderArxivDigestPdf(fake.runtime, input(), config())

    expect(result).toMatchObject({ status: 'failed', renderer: null })
    expect(result.attempts).toMatchObject([{ renderer: 'xelatex', status: 'failed', diagnostic: 'TeX failed' }])
    expect(fake.resolveCalls).toEqual(['xelatex'])
  })

  it.each<readonly [string, Uint8Array]>([
    ['empty bytes', new Uint8Array()],
    ['non-PDF bytes', new TextEncoder().encode('not a PDF')],
    ['a missing EOF marker', new TextEncoder().encode('%PDF-1.7\ntruncated')],
  ])('rejects %s without publishing it as an official PDF', async (_description, pdfBytes) => {
    const fake = fakeRenderer()
    fake.process = spec => spec.argv.includes('--version') ? { stdout: 'XeLaTeX 1.0\n' } : { pdfBytes }

    const result = await renderArxivDigestPdf(fake.runtime, input(), config())

    expect(result).toMatchObject({ status: 'invalid-output', renderer: null, pdfBytes: null, pdfSha256: null })
    expect(result.attempts).toMatchObject([{ renderer: 'xelatex', status: 'invalid-output', outputPath: null }])
  })

  it('records both unavailable renderers without synthesizing a PDF', async () => {
    const fake = fakeRenderer()
    fake.resolve = async (command) => { throw new Error(`${command} is unavailable`) }

    const result = await renderArxivDigestPdf(fake.runtime, input(), config())

    expect(result).toMatchObject({ status: 'unavailable', renderer: null, pdfBytes: null, pdfSha256: null })
    expect(result.attempts).toMatchObject([
      { renderer: 'xelatex', status: 'unavailable', availability: 'unavailable' },
      { renderer: 'pandoc', status: 'unavailable', availability: 'unavailable' },
    ])
  })

  it('records a renderer timeout and does not fall back after the timeout', async () => {
    vi.useFakeTimers()
    const fake = fakeRenderer()
    fake.resolve = async (_command, signal) => { throw new Error(await waitForAbort(signal)) }

    const pending = renderArxivDigestPdf(fake.runtime, input(), config({ timeoutMs: 10 }))
    await vi.advanceTimersByTimeAsync(10)
    const result = await pending

    expect(result).toMatchObject({ status: 'timed-out', renderer: null, pdfBytes: null })
    expect(result.attempts).toMatchObject([{ renderer: 'xelatex', status: 'timed-out' }])
    expect(fake.resolveCalls).toEqual(['xelatex'])
    vi.useRealTimers()
  })

  it('records caller cancellation and does not fall back after cancellation', async () => {
    const controller = new AbortController()
    const fake = fakeRenderer()
    fake.resolve = async (_command, signal) => { throw new Error(await waitForAbort(signal)) }

    const pending = renderArxivDigestPdf(fake.runtime, input(controller.signal), config())
    controller.abort()
    const result = await pending

    expect(result).toMatchObject({ status: 'cancelled', renderer: null, pdfBytes: null })
    expect(result.attempts).toMatchObject([{ renderer: 'xelatex', status: 'cancelled' }])
    expect(fake.resolveCalls).toEqual(['xelatex'])
  })
})

describe('arXiv digest PDF format check', () => {
  it.each<readonly [string, Uint8Array, boolean]>([
    ['valid PDF', VALID_PDF, true],
    ['empty bytes', new Uint8Array(), false],
    ['non-PDF bytes', new TextEncoder().encode('text'), false],
    ['missing EOF', new TextEncoder().encode('%PDF-1.7\nbody'), false],
  ])('returns %s = %s', (_description, bytes, expected) => {
    expect(isValidArxivDigestPdf(bytes)).toBe(expected)
  })
})
