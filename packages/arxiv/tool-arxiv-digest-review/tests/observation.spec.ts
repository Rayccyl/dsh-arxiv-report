import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ArxivPaper } from '@deepseek-ai/dsh-arxiv-digest'
import { CallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import type { WorkflowRunInfo } from '@deepseek-ai/dsh-workflow'
import { observeArxivDigestWorkflow } from '../src/observation.ts'

const paper: ArxivPaper = {
  arxivId: '2608.00001',
  version: 2,
  title: 'Observed paper',
  summary: 'Abstract',
  authors: ['A'],
  submittedAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-02T00:00:00Z',
  categories: ['cs.AI'],
  absUrl: 'https://arxiv.org/abs/2608.00001',
  provenance: [],
}

function runInfo(id = 'run-1'): WorkflowRunInfo {
  return {
    id: WorkflowRunId(id),
    meta: { name: 'arxiv-digest-review', description: 'fixture' },
  }
}

function child(id = 'child-1'): Agent {
  const session = Session.create(SessionId(id))
  return { id: session.id, session } as unknown as Agent
}

function exec(name: string, agent: Agent, args: unknown): ToolExecution {
  return {
    callId: CallId(`${name}-call`),
    rootCallId: CallId(`${name}-call`),
    name,
    arguments: args,
    agent,
    signal: new AbortController().signal,
    token: Symbol('tool-execution'),
  } as unknown as ToolExecution
}

const sourceResult: ToolExecutionResult = {
  isError: false,
  value: {
    sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
    format: 'tar',
    compressedBytes: 100,
    decompressedBytes: 200,
    entriesSeen: 1,
    retainedTextBytes: 80,
    files: [{ path: 'main.tex', text: 'body', byteLength: 4 }],
    truncated: false,
  },
  content: [],
}

const evidenceFailure: ToolExecutionResult = {
  isError: true,
  error: { message: 'web unavailable', info: { name: 'HarnessError', code: 'WEB_DOWN' } },
  content: [],
}

describe('arXiv digest workflow observation', () => {
  it('buffers tool results and child starts until the workflow run is bound', () => {
    const ctx = new Context()
    const observation = observeArxivDigestWorkflow(ctx, [paper])
    const agent = child()

    ctx.emit('tools/result', exec('arxiv_digest_source', agent, { arxivId: paper.arxivId, version: 2 }), sourceResult)
    ctx.emit('workflow/agent-start', runInfo(), { seq: 1, label: 'arxiv:selector', childId: SessionId('selector-1') })
    ctx.emit('workflow/agent-start', runInfo(), { seq: 2, label: 'arxiv:2608.00001v2', childId: agent.id })
    ctx.emit('tools/result', exec('arxiv_digest_verify_evidence', agent, { arxivId: paper.arxivId, version: 2 }), evidenceFailure)
    observation.bind(WorkflowRunId('run-1'))

    expect(observation.finish([paper])).toEqual({
      '2608.00001v2': {
        sourceAttempts: [{
          state: 'retrieved',
          sourceUrl: 'https://export.arxiv.org/e-print/2608.00001v2',
          format: 'tar',
          compressedBytes: 100,
          decompressedBytes: 200,
          entriesSeen: 1,
          retainedTextBytes: 80,
          files: [{ path: 'main.tex', byteLength: 4 }],
          truncated: false,
        }],
        evidenceAttempts: [{ state: 'failed', errorCode: 'WEB_DOWN', errorMessage: 'web unavailable' }],
      },
    })
    observation.dispose()
  })

  it('accepts a selector-free failed-paper rerun with review sequence one', () => {
    const ctx = new Context()
    const observation = observeArxivDigestWorkflow(ctx, [paper], { selectorRequired: false })
    const agent = child()

    observation.bind(WorkflowRunId('run-1'))
    ctx.emit('workflow/agent-start', runInfo(), { seq: 1, label: 'arxiv:2608.00001v2', childId: agent.id })

    expect(observation.finish([paper])).toEqual({
      '2608.00001v2': { sourceAttempts: [], evidenceAttempts: [] },
    })
    observation.dispose()
  })

  it('rejects a child tool call for a different paper', () => {
    const ctx = new Context()
    const observation = observeArxivDigestWorkflow(ctx, [paper])
    const agent = child()
    observation.bind(WorkflowRunId('run-1'))
    ctx.emit('workflow/agent-start', runInfo(), { seq: 1, label: 'arxiv:selector', childId: SessionId('selector-1') })
    ctx.emit('workflow/agent-start', runInfo(), { seq: 2, label: 'arxiv:2608.00001v2', childId: agent.id })
    ctx.emit('tools/result', exec('arxiv_digest_source', agent, { arxivId: '2608.99999' }), sourceResult)

    expect(() => observation.finish([paper])).toThrow('called arxiv_digest_source for 2608.99999')
    observation.dispose()
  })

  it('rejects child labels that do not preserve selected-paper order', () => {
    const ctx = new Context()
    const { version: _version, ...paperWithoutVersion } = paper
    const second: ArxivPaper = { ...paperWithoutVersion, arxivId: '2608.00002' }
    const observation = observeArxivDigestWorkflow(ctx, [paper, second])
    observation.bind(WorkflowRunId('run-1'))
    ctx.emit('workflow/agent-start', runInfo(), { seq: 1, label: 'arxiv:selector', childId: SessionId('selector-1') })
    ctx.emit('workflow/agent-start', runInfo(), {
      seq: 3,
      label: 'arxiv:2608.00001v2',
      childId: SessionId('child-1'),
    })

    expect(() => observation.finish([paper])).toThrow('sequence 3, expected 2')
    observation.dispose()
  })
})
