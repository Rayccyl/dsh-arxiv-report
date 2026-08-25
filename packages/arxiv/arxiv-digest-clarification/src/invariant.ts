/** Package-owned invariant companion. @module @deepseek-ai/dsh-arxiv-digest-clarification/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-arxiv-digest-clarification'
/** Cordis companion plugin name. */
export const name = 'arxiv-digest-clarification-invariant'
/** Required invariant registry. */
export const inject = ['invariants']
// No runtime invariant: P6-B exposes an explicit durable-state synchronizer but registers no runtime contribution.
const install: InvariantInstaller = () => {}
/** Register package ownership.
 * @param ctx - Context carrying `invariants`.
 * @returns Registration disposer.
 */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
