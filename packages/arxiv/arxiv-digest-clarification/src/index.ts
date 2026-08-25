/** Configuration and phase contracts for bounded arXiv digest clarification. */

import type { ClarificationConfig, ResolvedClarificationConfig } from './domain.ts'
import { validateClarificationConfig } from './domain.ts'
import z from '@deepseek-ai/schemastery'

export * from './domain.ts'
export * from './interpretation-limits.ts'
export * from './interpret.ts'
export * from './mail-app.ts'
export * from './store.ts'

/** Cordis plugin name reserved for the clarification capability. */
export const name = 'arxiv-digest-clarification'
/** P6-A has no runtime service dependency; later phases will use the scheduler-owned filesystem and model routes. */
export const inject: readonly string[] = []

/** Loader schema for the scheduler's nested clarification configuration. */
export const ClarificationConfigSchema: z<ClarificationConfig> = z.object({
  enabled: z.boolean().default(false),
  recipient: z.string().default(undefined as unknown as string),
  allowedReplySender: z.string().default(undefined as unknown as string),
  interpretationAgent: z.object({
    provider: z.string(),
    model: z.string(),
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  }).default(undefined as unknown as { provider: string; model: string; maxTokens: number }),
})

/**
 * Validate the package configuration without registering an external effect.
 * @param config - Nested scheduler configuration.
 * @returns The normalized configuration accepted by the future reconciler.
 */
export function resolveClarificationConfig(config: ClarificationConfig): ResolvedClarificationConfig {
  return validateClarificationConfig(config)
}

/**
 * P6-B plugin entry point. The explicit state synchronizer remains scheduler-owned, so mounting this package
 * does not register mail, filesystem, or model effects.
 */
export function apply(_ctx: unknown, _config: ClarificationConfig): void {
  // Scheduler integration owns the later reconciliation effect.
}
