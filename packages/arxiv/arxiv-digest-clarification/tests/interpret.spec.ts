import { describe, expect, it } from 'vitest'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { WorkflowRun, WorkflowStartRequest } from '@deepseek-ai/dsh-workflow'
import { WorkflowRunId, type WorkflowResult } from '@deepseek-ai/dsh-workflow'
import {
  CLARIFICATION_INTERPRETATION_WORKFLOW_SCRIPT,
  DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES,
  buildClarificationInterpretationInput,
  createClarificationCase,
  interpretAndRecordClarificationReply,
  interpretClarificationReply,
  markClarificationCaseAnswered,
  markClarificationCaseSent,
  validateClarificationInterpretation,
  type ClarificationCase,
} from '../src/index.ts'

const interpretationAgent = {
  provider: 'siliconflow-qwen',
  model: 'Qwen/Qwen3.5-4B',
  maxTokens: 512,
} as const
const candidate = {
  paperId: '2401.12345',
  title: 'A bounded clarification paper',
  field: 'code' as const,
  evidenceSummary: 'The public record does not identify a source repository.',
}
const caseIdentity = () => ({
  caseId: '123e4567-e89b-12d3-a456-426614174000' as never,
  token: '123E4567E89B12D3A456426614174000' as never,
})

function answeredCase(overrides: Partial<ClarificationCase['reply']> = {}): ClarificationCase {
  const queued = createClarificationCase(candidate, '2026-08-19T00:00:00.000Z', caseIdentity())
  const sent = markClarificationCaseSent(queued, '2026-08-19T01:00:00.000Z', '2026-08-20T01:00:00.000Z')
  return markClarificationCaseAnswered(sent, {
    messageId: 'message-1',
    from: 'research@example.test',
    subject: `[DSH-CLARIFY:${sent.token}] reply`,
    receivedAt: '2026-08-19T02:00:00.000Z',
    text: 'Yes, the public repository is https://example.test/repo. Please use that link.',
    ...overrides,
  })
}

function parent(options: AgentOptions = interpretationAgent): Agent {
  return { options } as Agent
}

class StubWorkflow {
  readonly requests: WorkflowStartRequest[] = []
  disposed = 0

  constructor(private readonly settled: WorkflowResult) {}

  start(request: WorkflowStartRequest): WorkflowRun {
    this.requests.push(request)
    return {
      id: WorkflowRunId('clarification-interpretation'),
      meta: request.meta,
      result: Promise.resolve(this.settled),
      cancel: () => {},
      dispose: async () => { this.disposed += 1 },
    }
  }
}

function completed(value: unknown): WorkflowResult {
  return { stopReason: 'completed', value, agentsStarted: 1 }
}

describe('clarification reply interpretation', () => {
  it('uses one existing structured-output child with only bounded allowed input fields', async () => {
    const caseRecord = answeredCase()
    const workflow = new StubWorkflow(completed({
      status: 'provided',
      value: 'https://example.test/repo',
      confidence: 'high',
      summary: 'The user states that a public repository is available.',
      support: 'public repository is https://example.test/repo',
      needsVerification: true,
    }))

    const interpretation = await interpretClarificationReply({
      workflow,
      parent: parent(),
      interpretationAgent,
      caseRecord,
    })

    expect(interpretation).toMatchObject({ status: 'provided', needsVerification: true, value: 'https://example.test/repo' })
    expect(workflow.disposed).toBe(1)
    expect(workflow.requests).toHaveLength(1)
    const request = workflow.requests[0]!
    expect(request.maxTotalAgents).toBe(1)
    expect(request.script).toBe(CLARIFICATION_INTERPRETATION_WORKFLOW_SCRIPT)
    expect(request.script).not.toContain(caseRecord.reply!.text)
    expect(request.args).toEqual({
      input: {
        field: 'code',
        question: 'If a public code repository exists for this paper, please reply with its URL; otherwise say that it is not public or is not available yet.',
        evidenceSummary: candidate.evidenceSummary,
        reply: {
          from: 'research@example.test',
          subject: `[DSH-CLARIFY:${caseRecord.token}] reply`,
          receivedAt: '2026-08-19T02:00:00.000Z',
          text: caseRecord.reply!.text,
        },
      },
      route: { provider: 'siliconflow-qwen', model: 'Qwen/Qwen3.5-4B' },
    })
    expect(Object.keys(request.args as Record<string, unknown>)).toEqual(['input', 'route'])
  })

  it('persists semantic unreadability as a valid unusable interpretation', async () => {
    const caseRecord = answeredCase({ text: 'I am not sure what this refers to.' })
    const workflow = new StubWorkflow(completed({
      status: 'unusable',
      confidence: 'high',
      summary: 'The reply does not state whether public code exists.',
      support: 'not sure what this refers to',
      needsVerification: false,
    }))

    const recorded = await interpretAndRecordClarificationReply({
      workflow,
      parent: parent(),
      interpretationAgent,
      caseRecord,
    })

    expect(recorded).toMatchObject({
      status: 'answered',
      reply: caseRecord.reply,
      interpretation: { status: 'unusable', needsVerification: false },
    })
    expect(recorded.interpretationError).toBeUndefined()
  })

  it('retains the original reply and writes an interpretation diagnostic when the workflow fails', async () => {
    const caseRecord = answeredCase()
    const workflow = new StubWorkflow({ stopReason: 'error', value: null, error: 'provider rejected request', agentsStarted: 1 })

    const recorded = await interpretAndRecordClarificationReply({
      workflow,
      parent: parent(),
      interpretationAgent,
      caseRecord,
    })

    expect(recorded).toMatchObject({ status: 'answered', reply: caseRecord.reply })
    expect(recorded.interpretation).toBeUndefined()
    expect(recorded.interpretationError).toBe('WORKFLOW_FAILED: structured interpretation workflow stopped with error')
    expect(workflow.disposed).toBe(1)
  })

  it('retains the original reply when structured output violates the durable interpretation schema', async () => {
    const caseRecord = answeredCase()
    const workflow = new StubWorkflow(completed({
      status: 'provided',
      confidence: 'medium',
      summary: 'The user supplied a link.',
      needsVerification: false,
    }))

    const recorded = await interpretAndRecordClarificationReply({
      workflow,
      parent: parent(),
      interpretationAgent,
      caseRecord,
    })

    expect(recorded.reply).toEqual(caseRecord.reply)
    expect(recorded.interpretation).toBeUndefined()
    expect(recorded.interpretationError).toBe('WORKFLOW_VALUE_INVALID: structured interpretation workflow returned an invalid interpretation')
  })

  it('rejects an incorrectly routed parent before it can start a model workflow', async () => {
    const workflow = new StubWorkflow(completed({
      status: 'unknown',
      confidence: 'low',
      summary: 'unused',
      needsVerification: false,
    }))

    await expect(interpretClarificationReply({
      workflow,
      parent: parent({ ...interpretationAgent, maxTokens: 256 }),
      interpretationAgent,
      caseRecord: answeredCase(),
    })).rejects.toMatchObject({ code: 'PARENT_ROUTE_MISMATCH' })
    expect(workflow.requests).toHaveLength(0)
  })

  it('rejects model-visible text above its configured input cap before a workflow starts', () => {
    const caseRecord = answeredCase({ text: 'x'.repeat(33) })
    expect(() => buildClarificationInterpretationInput(caseRecord, { maxReplyBytes: 32, maxEvidenceSummaryBytes: 8_192 }))
      .toThrow('reply text exceeds its 32-byte interpretation limit')
  })

  it('rejects oversized model output before it can be persisted', () => {
    expect(() => validateClarificationInterpretation({
      status: 'unknown',
      confidence: 'low',
      summary: 'x'.repeat(DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES + 1),
      needsVerification: false,
    })).toThrow(`must not exceed ${DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES} UTF-8 bytes`)
  })
})
