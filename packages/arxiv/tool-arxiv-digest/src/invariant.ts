/** Package-owned invariant companion.
 * @module @deepseek-ai/dsh-tool-arxiv-digest/invariant
 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
const PACKAGE_NAME = '@deepseek-ai/dsh-tool-arxiv-digest'
/** Cordis companion plugin name. */ export const name = 'tool-arxiv-digest-invariant'
/** Required invariant registry. */ export const inject = ['invariants']
// No runtime invariant: tool registrations are effects owned by `tools`; output bounds are enforced
// before each result becomes model-visible.
const install: InvariantInstaller = () => {}
/** Register package ownership.
 * @param ctx - Context carrying `invariants`.
 * @returns Registration disposer.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
