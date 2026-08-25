/** Wire-safe values for the approval-gated delivery capability. @module @deepseek-ai/dsh-delivery/types */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CallId } from '@deepseek-ai/dsh-llm'

/** One host file attached to a delivery. The provider owns path validation. */
export interface DeliveryAttachment {
  /** Absolute path in the provider's execution world. */
  readonly path: string
}

/** One email delivery request. */
export interface EmailDeliveryRequest {
  /** One or more recipient addresses. */
  readonly to: readonly string[]
  /** Subject line. */
  readonly subject: string
  /** Plain-text message body. */
  readonly text: string
  /** Files to attach, in presentation order. */
  readonly attachments: readonly DeliveryAttachment[]
}

/** Context required to bind one delivery to a live agent and approval audit pair. */
export interface DeliveryExecution {
  /** Agent acting on behalf of the user. */
  readonly agent: Agent
  /** Model-facing tool or command that requested delivery. */
  readonly toolName: string
  /** Exact tool call when delivery came from a tool. */
  readonly callId?: CallId
  /** Caller lifetime. */
  readonly signal?: AbortSignal
}

/** Provider-specific result after the external delivery has been accepted. */
export interface DeliveryProviderReceipt {
  /** Provider transport identity. */
  readonly transport: string
  /** Provider acceptance time in UTC. */
  readonly acceptedAt: string
}

/** Stable result returned by the delivery service. */
export interface DeliveryReceipt extends DeliveryProviderReceipt {
  /** Stable provider identity that accepted the delivery. */
  readonly provider: string
  /** Unique identity for this delivery attempt. */
  readonly id: string
  /** Recipients supplied to the provider. */
  readonly to: readonly string[]
  /** Attachment paths supplied to the provider. */
  readonly attachments: readonly string[]
}

/** One swappable delivery backend. */
export interface DeliveryProvider {
  /** Stable provider identity used in ambiguity diagnostics. */
  readonly id: string
  /** Whether this provider can execute in the current host. */
  available(): boolean
  /** Perform one already-authorized delivery. */
  deliver(request: EmailDeliveryRequest, signal?: AbortSignal): Promise<DeliveryProviderReceipt>
}

/** Closed service error codes. */
export type DeliveryErrorPhase =
  | 'provider-selection'
  | 'approval'
  | 'provider'

/** Closed service error codes. */
export type DeliveryErrorCode =
  | 'DELIVERY_PROVIDER_UNAVAILABLE'
  | 'DELIVERY_PROVIDER_AMBIGUOUS'
  | 'DELIVERY_NOT_APPROVED'
  | 'DELIVERY_ABORTED'
  | 'DELIVERY_FAILED'

/** Typed failure raised by the delivery service. */
export class DeliveryError extends Error {
  /**
   * @param message - Operator-facing failure description.
   * @param code - Stable delivery failure code.
   * @param outcome - Approval outcome when the failure came from a denied request.
   */
  constructor(
    message: string,
    readonly code: DeliveryErrorCode,
    readonly outcome?: string,
    readonly phase?: DeliveryErrorPhase,
  ) {
    super(message)
    this.name = 'DeliveryError'
  }
}
