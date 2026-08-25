import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import DeliveryRuntime from '@deepseek-ai/dsh-delivery'
import type { DeliveryProvider, EmailDeliveryRequest } from '@deepseek-ai/dsh-delivery'

const request: EmailDeliveryRequest = {
  to: ['reader@example.com'],
  subject: 'Digest',
  text: 'See attached.',
  attachments: [{ path: '/tmp/report.md' }],
}

const execution = (signal?: AbortSignal) => ({ agent: {} as Agent, toolName: 'deliver', ...(signal === undefined ? {} : { signal }) })
const receipt = { transport: 'test', acceptedAt: '2026-08-18T00:00:00.000Z' }

describe('delivery runtime', () => {
  it('requires exactly one available provider', async () => {
    const ctx = new Context()
    const runtime = new DeliveryRuntime(ctx)
    await expect(runtime.deliver(request, execution())).rejects.toMatchObject({ code: 'DELIVERY_PROVIDER_UNAVAILABLE', phase: 'provider-selection' })

    const provider: DeliveryProvider = { id: 'test', available: () => true, deliver: async () => receipt }
    runtime.registerProvider(provider)
    const second: DeliveryProvider = { id: 'other', available: () => true, deliver: async () => receipt }
    expect(() => runtime.registerProvider(second)).not.toThrow()
    await expect(runtime.deliver(request, execution())).rejects.toMatchObject({ code: 'DELIVERY_PROVIDER_AMBIGUOUS', phase: 'provider-selection' })
  })

  it('asks for approval before invoking the provider and returns stable metadata', async () => {
    const ctx = new Context()
    const approval = { request: vi.fn(async () => 'allowed-once' as const) }
    Object.defineProperty(ctx, 'approval', { value: approval })
    const runtime = new DeliveryRuntime(ctx)
    const deliver = vi.fn(async () => receipt)
    runtime.registerProvider({ id: 'test', available: () => true, deliver })

    await expect(runtime.deliver(request, execution())).resolves.toMatchObject({
      provider: 'test', transport: 'test', acceptedAt: receipt.acceptedAt, to: request.to, attachments: ['/tmp/report.md'],
    })
    expect(approval.request).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'deliver',
      reason: 'Send an email to reader@example.com with subject "Digest" and 1 attachment.',
    }))
    expect(deliver).toHaveBeenCalledWith(request, undefined)
  })

  it('classifies cancellation before approval as an approval-stage interruption', async () => {
    const ctx = new Context()
    const approval = { request: vi.fn(async () => 'allowed-once' as const) }
    Object.defineProperty(ctx, 'approval', { value: approval })
    const runtime = new DeliveryRuntime(ctx)
    const deliver = vi.fn(async () => receipt)
    runtime.registerProvider({ id: 'test', available: () => true, deliver })
    const controller = new AbortController()
    controller.abort()

    await expect(runtime.deliver(request, execution(controller.signal))).rejects.toMatchObject({ code: 'DELIVERY_ABORTED', phase: 'approval' })
    expect(approval.request).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('does not call a provider when approval is not granted', async () => {
    const ctx = new Context()
    Object.defineProperty(ctx, 'approval', { value: { request: vi.fn(async () => 'rejected' as const) } })
    const runtime = new DeliveryRuntime(ctx)
    const deliver = vi.fn(async () => receipt)
    runtime.registerProvider({ id: 'test', available: () => true, deliver })

    await expect(runtime.deliver(request, execution())).rejects.toMatchObject({ code: 'DELIVERY_NOT_APPROVED', outcome: 'rejected', phase: 'approval' })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('classifies provider failures and provider-stage cancellation separately', async () => {
    const ctx = new Context()
    Object.defineProperty(ctx, 'approval', { value: { request: vi.fn(async () => 'allowed-once' as const) } })
    const runtime = new DeliveryRuntime(ctx)
    const controller = new AbortController()
    const deliver = vi.fn(async (_request: EmailDeliveryRequest, signal?: AbortSignal) => {
      controller.abort()
      signal?.throwIfAborted()
      return receipt
    })
    runtime.registerProvider({ id: 'test', available: () => true, deliver })

    await expect(runtime.deliver(request, execution(controller.signal))).rejects.toMatchObject({ code: 'DELIVERY_ABORTED', phase: 'provider' })
    expect(deliver).toHaveBeenCalledOnce()

    deliver.mockImplementationOnce(async () => { throw new Error('provider detail') })
    await expect(runtime.deliver(request, execution())).rejects.toMatchObject({ code: 'DELIVERY_FAILED', phase: 'provider' })
  })

})
