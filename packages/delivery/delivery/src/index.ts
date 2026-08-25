/** Approval-gated Service Definition for external report delivery. @module @deepseek-ai/dsh-delivery */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import { DeliveryError } from './types.ts'
import type {
  DeliveryExecution,
  DeliveryProvider,
  DeliveryProviderReceipt,
  DeliveryReceipt,
  EmailDeliveryRequest,
} from './types.ts'

export type {
  DeliveryAttachment,
  DeliveryErrorCode,
  DeliveryErrorPhase,
  DeliveryExecution,
  DeliveryProvider,
  DeliveryProviderReceipt,
  DeliveryReceipt,
  EmailDeliveryRequest,
} from './types.ts'
export { DeliveryError } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    delivery: DeliveryRuntime
  }
}

/** Approval-gated delivery service and provider registry. */
export class DeliveryRuntime extends Service {
  private readonly providers = new Map<string, DeliveryProvider>()

  constructor(ctx: Context) {
    super(ctx, 'delivery')
  }

  /**
   * Register one provider and return a disposer scoped to the registering fiber.
   * @param provider - Provider to register.
   * @returns Disposer for the registration.
   */
  registerProvider(provider: DeliveryProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new DeliveryError(`a delivery provider with id "${provider.id}" is already registered`, 'DELIVERY_PROVIDER_AMBIGUOUS')
    }
    const providers = this.providers
    const dispose = this.ctx.effect(function* () {
      providers.set(provider.id, provider)
      yield () => providers.delete(provider.id)
    }, 'delivery.registerProvider()')
    return () => void dispose()
  }

  /**
   * Ask for one audited approval and then invoke the only available provider.
   * Providers are reached only through this method, after the approval decision.
   * @param request - Email content and attachment paths.
   * @param execution - Live agent and caller lifetime used for approval routing.
   * @returns Provider receipt plus stable delivery metadata.
   * @throws {DeliveryError} When no provider is available, approval is denied, or the provider fails.
   */
  async deliver(request: EmailDeliveryRequest, execution: DeliveryExecution): Promise<DeliveryReceipt> {
    const provider = this.resolveProvider()
    const signal = execution.signal
    if (signal?.aborted) throw new DeliveryError('delivery was cancelled before approval', 'DELIVERY_ABORTED', undefined, 'approval')
    const outcome = await this.ctx.approval.request({
      agent: execution.agent,
      toolName: execution.toolName,
      ...execution.callId === undefined ? {} : { callId: execution.callId },
      reason: this.approvalReason(request),
      ...signal === undefined ? {} : { signal },
    })
    if (outcome !== 'allowed-once') {
      throw new DeliveryError(`delivery was not approved (${outcome})`, 'DELIVERY_NOT_APPROVED', outcome, 'approval')
    }
    if (signal?.aborted) throw new DeliveryError('delivery was cancelled after approval', 'DELIVERY_ABORTED', undefined, 'provider')
    let receipt: DeliveryProviderReceipt
    try {
      receipt = await provider.deliver(request, signal)
    } catch (error: unknown) {
      if (signal?.aborted) throw new DeliveryError('delivery was cancelled', 'DELIVERY_ABORTED', undefined, 'provider')
      const detail = error instanceof Error ? error.message : 'provider failure'
      throw new DeliveryError(`delivery provider failed: ${detail}`, 'DELIVERY_FAILED', undefined, 'provider')
    }
    return {
      id: randomUUID(),
      provider: provider.id,
      transport: receipt.transport,
      acceptedAt: receipt.acceptedAt,
      to: [...request.to],
      attachments: request.attachments.map(attachment => attachment.path),
    }
  }

  private resolveProvider(): DeliveryProvider {
    const usable = [...this.providers.values()].filter(provider => provider.available())
    if (usable.length === 0) throw new DeliveryError('no usable delivery provider is registered', 'DELIVERY_PROVIDER_UNAVAILABLE', undefined, 'provider-selection')
    if (usable.length > 1) throw new DeliveryError(`multiple usable delivery providers are registered (${usable.map(provider => provider.id).join(', ')})`, 'DELIVERY_PROVIDER_AMBIGUOUS', undefined, 'provider-selection')
    const provider = usable[0]
    if (provider === undefined) throw new DeliveryError('no usable delivery provider is registered', 'DELIVERY_PROVIDER_UNAVAILABLE', undefined, 'provider-selection')
    return provider
  }

  private approvalReason(request: EmailDeliveryRequest): string {
    const recipients = request.to.join(', ')
    const attachments = request.attachments.length === 0
      ? 'no attachments'
      : `${request.attachments.length} attachment${request.attachments.length === 1 ? '' : 's'}`
    return `Send an email to ${recipients} with subject "${request.subject}" and ${attachments}.`
  }
}

/** Cordis service export. */
export default DeliveryRuntime
