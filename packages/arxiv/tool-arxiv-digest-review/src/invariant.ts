/** Package-owned invariant companion.
 * @module @deepseek-ai/dsh-tool-arxiv-digest-review/invariant
 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
const PACKAGE_NAME = '@deepseek-ai/dsh-tool-arxiv-digest-review'
/** Cordis companion plugin name. */ export const name = 'tool-arxiv-digest-review-invariant'
/** Required invariant registry. */ export const inject = ['invariants']
// No runtime invariant: this Consumer owns no relationship beyond registry effects.
const install: InvariantInstaller = () => {}
/** Register package ownership.
 * @param ctx - Context carrying `invariants`.
 * @returns Registration disposer.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
