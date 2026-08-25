# @deepseek-ai/dsh-arxiv-digest

English | [中文](README.zh.md)

`ArxivDigestRuntime` (`ctx.arxivDigest`) is the Service Definition for read-only arXiv digest discovery and e-print/source retrieval. It owns request/result vocabulary, exact-query provenance, provider selection, and `ArxivDigestError`; providers own HTTP, Atom parsing, and archive decoding, while the tool package owns model schemas and presentation.

## Service API

`registerProvider(provider)` registers a provider under a stable id and returns its fiber-scoped disposer. `discover(request, signal?)` and `retrieveSource(request, signal?)` each require exactly one usable provider, otherwise they throw `ARXIV_PROVIDER_UNAVAILABLE` or `ARXIV_PROVIDER_AMBIGUOUS`.

A discovery request has `{ dateRange: { startDate, endDate }, queries, categories }`. Dates use `YYYY-MM-DD`, UTC, and inclusive endpoints. At least one non-empty query term or category is required. Result entries retain every executed exact `searchQuery` and every query/category pair that found each deduplicated bare arXiv id. A source request has a bare modern or legacy `arxivId` and an optional positive version; its result records the fixed source URL, retrieval timestamp, archive metrics, and retained text files.

## Model Experience

Indirectly, through `dsh-tool-arxiv-digest`, which owns every model-visible schema, prompt, and result.

#### KV Cache effect

No direct invalidation; this registry adds no model request prefix.

## Known Limitations and Deferred Work

- **No artifacts or delivery** — persistence and delivery APIs are later work.
- **Single-provider auto-selection** — P2.2 runs only when exactly one provider is usable.
