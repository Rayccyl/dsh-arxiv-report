/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-arxiv-monthly-digest`.
 * @module @deepseek-ai/dsh-arxiv-monthly-digest/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-arxiv-monthly-digest'

/** Cordis companion plugin name. */
export const name = 'arxiv-monthly-digest-bundle-invariant'
/** Service required before the companion can register. */
export const inject = ['invariants']

// No runtime invariant: the package is a static patch-list carrier. Each
// inserted plugin owns its service registrations, events, and invariants.
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
