/** Package-owned invariant companion for `@deepseek-ai/dsh-arxiv-digest`. @module @deepseek-ai/dsh-arxiv-digest/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
const PACKAGE_NAME = '@deepseek-ai/dsh-arxiv-digest'
/** Cordis companion plugin name. */ export const name = 'arxiv-digest-invariant'
/** Service required before ownership can be registered. */ export const inject = ['invariants']
// No runtime invariant: provider membership is private effect-owned state, and calls expose no independent event or durable data relation.
const install: InvariantInstaller = () => {}
/** Register the package invariant companion. @param ctx - Context carrying `invariants`. @returns Registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
