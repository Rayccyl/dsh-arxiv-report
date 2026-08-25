/** Package-owned invariant companion.
 * @module @deepseek-ai/dsh-arxiv-digest-local/invariant
 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
const PACKAGE_NAME = '@deepseek-ai/dsh-arxiv-digest-local'
/** Cordis companion plugin name. */ export const name = 'arxiv-digest-local-invariant'
/** Required invariant registry. */ export const inject = ['invariants']
// No runtime invariant: provider registration is an effect owned by `arxivDigest`; HTTP and archive parsing validate results per call.
const install: InvariantInstaller = () => {}
/** Register package ownership.
 * @param ctx - Context carrying `invariants`.
 * @returns Registration disposer.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
