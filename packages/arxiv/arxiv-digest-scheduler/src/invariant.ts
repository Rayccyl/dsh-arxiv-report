/** Package-owned invariant companion. @module @deepseek-ai/dsh-arxiv-digest-scheduler/invariant */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
const PACKAGE_NAME = '@deepseek-ai/dsh-arxiv-digest-scheduler'
/** Cordis companion plugin name. */ export const name = 'arxiv-digest-scheduler-invariant'
/** Required invariant registry. */ export const inject = ['invariants']
// No runtime invariant: scheduler state is validated at each durable read; no additional event relationship exists.
const install: InvariantInstaller = () => {}
/** Register package ownership. @param ctx - Context carrying `invariants`. @returns Registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
