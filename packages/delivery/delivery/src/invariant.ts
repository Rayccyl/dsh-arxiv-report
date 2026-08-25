/** Package-owned invariant companion for the delivery Service Definition. @module @deepseek-ai/dsh-delivery/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-delivery'
/** Cordis companion plugin name. */
export const name = 'delivery-invariant'
/** Required invariant registry. */
export const inject = ['invariants']
/** No runtime invariant: provider registration and approval audit are owned by the service and provider plugins. */
const install: InvariantInstaller = () => {}
/** Register package ownership. @param ctx - Context carrying the invariant registry. @returns Registration disposer. */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
