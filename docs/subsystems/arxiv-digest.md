# arXiv Digest

English | [中文](arxiv-digest.zh.md)

The arXiv digest family is an optional [capability seam](../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md), separate from the agent-loop spine. Official arXiv access is split into Service Definition ([dsh-arxiv-digest](../../packages/arxiv/arxiv-digest), `ctx.arxivDigest`), Service Provider ([dsh-arxiv-digest-local](../../packages/arxiv/arxiv-digest-local), fixed-origin official Atom API and e-print retrieval), and Consumer ([dsh-tool-arxiv-digest](../../packages/arxiv/tool-arxiv-digest), discovery, source, and external-evidence tools). [dsh-tool-arxiv-digest-review](../../packages/arxiv/tool-arxiv-digest-review) is a second Consumer that composes `ctx.arxivDigest`, `ctx.workflowEngine`, `ctx.fs`, and `ctx.sandboxPolicy` for bounded manual review and declared session-workspace artifacts. The Consumers reuse existing network, workflow, and filesystem providers.

Sources: [`packages/arxiv/arxiv-digest/src/types.ts`](../../packages/arxiv/arxiv-digest/src/types.ts), [`packages/arxiv/tool-arxiv-digest-review/src/index.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/index.ts), [`packages/arxiv/tool-arxiv-digest-review/src/artifact.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/artifact.ts), [`packages/arxiv/tool-arxiv-digest-review/src/manifest.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/manifest.ts)

## Date range semantics

The public request has `dateRange.startDate` and `dateRange.endDate` in `YYYY-MM-DD`. Both dates are UTC and inclusive. The local provider maps them exactly to:

```text
submittedDate:[YYYYMMDD0000 TO YYYYMMDD2359]
```

For example, July 2026 is `2026-07-01` through `2026-07-31`, which becomes `submittedDate:[202607010000 TO 202607312359]`. This is deliberately a date range rather than a month selector: partial-period requests, backfills, and exact reruns stay explicit.

## Discovery execution and provenance

The provider executes every query/category pair against only `https://export.arxiv.org/api/query` in submitted-date descending order. It requests pages with a stable offset and records each exact API `searchQuery`, its internal inclusive UTC date range, offset, requested page size, timestamp, returned count, and whether the page filled that size. `maxPagesPerQuery` applies to a term/category/internal-date-range segment; `maxRequestsPerDiscovery` counts logical page requests for the whole operation; `maxResultsPerDiscovery` counts raw Atom entries before deduplication. Retries do not consume the request budget.

When a segment reaches its page limit, the provider bisects its UTC date range and executes the resulting ranges independently; a single day that remains over limit is marked truncated. Reaching a page, request, or raw-result limit records a precise truncation reason. The canonical evidence JSON retains those reasons and every page record. Papers deduplicate by bare arXiv id: the highest explicit version wins, ties keep the first metadata, and all matching page provenance is retained in first-seen order. Atom metadata is normalized to title, summary, authors, dates, categories, canonical abstract URL, optional PDF URL, and version.

The provider rejects redirects, caps streamed response and decompression bytes, applies a configurable interval, timeout, and bounded retry for 429/503. It retrieves only fixed-origin `https://export.arxiv.org/e-print/<validated-id-and-version>` responses, decodes gzip/tar entirely in memory, rejects traversal and unsafe non-file entries, and retains only allowlisted text within configurable compressed, decompressed, entry, and retained-text caps.

External verification remains outside the arXiv provider. `arxiv_digest_verify_evidence` retrieves retained source once, extracts normalized HTTPS citations on exactly `github.com`, `huggingface.co`, `gitcode.com`, and `gitee.com`, caps unique links before I/O, then calls the configured `ctx.web.fetch()` provider sequentially. It rejects credentials, non-HTTPS links, lookalike hosts, and arbitrary project-homepage domains before fetch. The result preserves the first citing source path, final URL, HTTP status, body kind, truncation state, structured web failure, and a deterministic signal for common release-pending wording. A reachable page is treated only as liveness evidence; it is not classified as a substantive code, dataset, or weights release.

## Review orchestration

`arxiv_digest_review` is a manual foreground operation. The model supplies only the inclusive date range and at least one non-empty query term or category. The deployment fixes the workflow provider and child model through workflow composition; the Consumer fixes the workflow script and structured review schema, while `maxReviewPapers` and `timeoutMs` bound one call. The tool passes complete discovery candidates to a fixed selector child, which returns one aligned include, exclude, or uncertain decision with abstract citations for every candidate and ranks selected keys by topic relevance. Only those selected keys enter deep review.

The fixed script starts one selector child and then one structured review child per selected paper through `parallel()`. Each child receives the bounded paper projection, shared topics, and instructions to use `arxiv_digest_source` when source inspection matters and `arxiv_digest_verify_evidence` for cited release pages. A child that fails or omits structured output becomes a `failed` item without discarding completed siblings. Workflow-level failure or cancellation fails the parent tool, and disposal waits for the workflow run to reach quiescence.

The parent observes authoritative child `tools/result` events for source and external-evidence attempts. A completed review may cite source or external evidence only when a matching observed attempt belongs to that paper; structured child output cannot forge provenance. Abstract citations require no child tool call.

## Run artifacts

Every successful call creates `arxiv-digests/<startDate>_<endDate>/<runId>/` below the calling session's `cwd`. The directory always contains deterministic `report.md` and `report.tex`, `evidence.json`, `quality-input.json`, `asset-index.json`, retained visual assets, and `manifest.json`; it contains `report.pdf` only after a validated local render. Missing `cwd`, filesystem resolution failure, sandbox-policy denial, or an artifact write failure fails the tool. Repeated calls for the same date range receive different timestamp-and-UUID run identifiers. Delivery writes its private `delivery-receipt.json` only after a send attempt; it is not a review artifact.

Evidence V3 is the canonical machine-readable record. It retains the normalized request, executed-query provenance, selector results, paper reviews, observed source and external-evidence attempts, P5 evidence and asset observations, implementation cards, clarification candidates, revisions, and the exact Markdown SHA-256. `quality-input.json` is a stable projection for a future quality workflow and carries no score, threshold, weight, or quality-selection conclusion. `asset-index.json` canonically identifies retained visual bytes by path, media type, status, locator, and SHA-256.

Manifest V5 is written last. It records the workspace-relative paths and hashes of every durable artifact, plus the PDF render outcome. Markdown and TeX are recomputed from evidence and the asset index during archive, rerun, and delivery validation. XeLaTeX receives the TeX projection first; Pandoc receives Markdown only when XeLaTeX is unavailable. A renderer writes a staging file, and the official PDF exists only after the process completes within its configured bounds and the bytes pass the `%PDF-` and `%%EOF` checks. Failed, cancelled, invalid, or unavailable renderers do not create an official PDF. Renderer staging and XeLaTeX working files may remain in the run directory, but the manifest never names them and they are never an official report. The family never retrieves arXiv PDFs.

`arxiv_digest_rerun_failed` validates the initial run and creates a child run only for its failed papers. The child records `parentRunId` and version-qualified `paperKeys`, skips discovery and the selector, and never modifies parent artifacts. The optional scheduler remains disabled by default and report-only. It selects the latest fully completed UTC Monday–Sunday week, persists job state and a cross-process lease, and passes deployment-owned renderer settings to review; it never invokes delivery.

## Profile bundle

[`@deepseek-ai/dsh-arxiv-monthly-digest`](../../packages/bundle/arxiv-monthly-digest/README.md) is the opt-in profile patch layer for this family. It is present in the dsh CLI installation closure but absent from the shipped `web` and `headless` templates. Add it to an existing profile with:

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-arxiv-monthly-digest
```

The bundle layer follows `dsh-base` and inserts the arXiv, delivery, and disabled-by-default scheduler rows with their package defaults. A later profile patch may target a row id and replace its complete `config`; configs are not deep-merged. The bundle does not include a delivery Provider. The scheduler does not call delivery.

## Model experience

`arxiv_digest_discover` asks for the date range and at least one non-empty term or category, then returns a bounded paper list and exact executed clauses. `arxiv_digest_review` obtains complete discovery metadata before its fixed workflow selector produces decisions and applies the deep-review cap. `arxiv_digest_source` exposes bounded retained source text. `arxiv_digest_verify_evidence` accepts the same arXiv id/version input rather than an external URL, returns bounded source-attributed verification metadata without fetched page bodies, and writes a separate verification-evidence artifact. The review tool performs deployment-bounded fan-out and returns artifact paths, integrity metadata, counts, and discovery truncation state. `arxiv_digest_delivery_preview` validates a selected completed pair without approval or a provider call. `arxiv_digest_deliver` verifies the manifest/evidence/report hashes, records a durable attempt, and sends only after approval; it requires exactly one available delivery Provider. Tools never select providers or models. Split the date range or narrow queries when discovery or review reaches a cap; record verification as incomplete when evidence links reach a cap.
<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxarxivdigest--arxivdigestruntime"></a>

### `ctx.arxivDigest` — `ArxivDigestRuntime`

Date-range arXiv discovery service and provider registry.

```ts cordis-catalog
/**
 * Register one discovery provider and return a fiber-scoped remover.
 * @param provider - provider registered by its stable id.
 * @returns a remover scoped to the registering fiber.
 */
registerProvider(provider: ArxivDigestProvider): () => void

/**
 * Resolve the only usable provider and discover papers.
 * @param request - date range, terms, and category predicates.
 * @param signal - optional caller cancellation signal.
 * @returns normalized paper results with exact query provenance.
 */
async discover(request: ArxivDiscoveryRequest, signal?: AbortSignal): Promise<ArxivDiscoveryResult>

/**
 * Retrieve source text and retained visual assets through the sole usable provider.
 * @param request - bare arXiv id and optional e-print version.
 * @param signal - optional caller cancellation signal.
 * @returns bounded retained source files and retrieval provenance.
 */
async retrieveSource(request: ArxivSourceRequest, signal?: AbortSignal): Promise<ArxivSourceResult>
```

Source: [`packages/arxiv/arxiv-digest/src/index.ts:15`](../../packages/arxiv/arxiv-digest/src/index.ts)
<!-- END GENERATED cordis-surface -->
