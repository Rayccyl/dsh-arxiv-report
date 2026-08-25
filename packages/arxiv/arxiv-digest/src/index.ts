/** Service Definition for date-range arXiv discovery (`ctx.arxivDigest`). @module @deepseek-ai/dsh-arxiv-digest */

import { Context, Service } from '@deepseek-ai/cordis'
import type { ArxivDigestProvider, ArxivDiscoveryRequest, ArxivDiscoveryResult, ArxivSourceRequest, ArxivSourceResult } from './types.ts'
import { ArxivDigestError } from './types.ts'

export { ArxivDigestError } from './types.ts'
export type { ArxivDateRange, ArxivDigestProvider, ArxivDiscoveryRequest, ArxivDiscoveryResult, ArxivDiscoveryTruncationReason, ArxivExecutedQuery, ArxivPaper, ArxivPaperProvenance, ArxivSourceAsset, ArxivSourceFile, ArxivSourceRequest, ArxivSourceResult } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { arxivDigest: ArxivDigestRuntime }
}

/** Date-range arXiv discovery service and provider registry. */
export class ArxivDigestRuntime extends Service {
  private providers = new Map<string, ArxivDigestProvider>()

  constructor(ctx: Context) { super(ctx, 'arxivDigest') }

  /**
   * Register one discovery provider and return a fiber-scoped remover.
   * @param provider - provider registered by its stable id.
   * @returns a remover scoped to the registering fiber.
   */
  registerProvider(provider: ArxivDigestProvider): () => void {
    if (this.providers.has(provider.id)) throw new ArxivDigestError(`an arXiv digest provider with id "${provider.id}" is already registered`, 'ARXIV_DUPLICATE_PROVIDER')
    const providers = this.providers
    const dispose = this.ctx.effect(function* () {
      providers.set(provider.id, provider)
      yield () => providers.delete(provider.id)
    }, 'arxivDigest.registerProvider()')
    return () => void dispose()
  }

  /**
   * Resolve the only usable provider and discover papers.
   * @param request - date range, terms, and category predicates.
   * @param signal - optional caller cancellation signal.
   * @returns normalized paper results with exact query provenance.
   */
  async discover(request: ArxivDiscoveryRequest, signal?: AbortSignal): Promise<ArxivDiscoveryResult> {
    return await this.resolveProvider().discover(request, signal)
  }

  /**
   * Retrieve source text and retained visual assets through the sole usable provider.
   * @param request - bare arXiv id and optional e-print version.
   * @param signal - optional caller cancellation signal.
   * @returns bounded retained source files and retrieval provenance.
   */
  async retrieveSource(request: ArxivSourceRequest, signal?: AbortSignal): Promise<ArxivSourceResult> {
    return await this.resolveProvider().retrieveSource(request, signal)
  }

  private resolveProvider(): ArxivDigestProvider {
    const usable = [...this.providers.values()].filter(provider => provider.available())
    if (usable.length === 0) throw new ArxivDigestError('no usable arXiv digest provider is registered', 'ARXIV_PROVIDER_UNAVAILABLE')
    if (usable.length > 1) throw new ArxivDigestError(`multiple usable arXiv digest providers are registered (${usable.map(provider => provider.id).join(', ')})`, 'ARXIV_PROVIDER_AMBIGUOUS')
    const [provider] = usable
    if (provider === undefined) throw new ArxivDigestError('no usable arXiv digest provider is registered', 'ARXIV_PROVIDER_UNAVAILABLE')
    return provider
  }
}

export default ArxivDigestRuntime
