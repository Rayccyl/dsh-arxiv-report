# @deepseek-ai/dsh-arxiv-digest-local

English | [中文](README.zh.md)

This Service Provider registers one anonymous provider against fixed official endpoints: `https://export.arxiv.org/api/query` for Atom discovery and `https://export.arxiv.org/e-print/<validated-id-and-version>` for source retrieval. Discovery turns an inclusive UTC `{ startDate, endDate }` into `submittedDate:[YYYYMMDD0000 TO YYYYMMDD2359]`, fetches bounded pages for every query/category pair, splits overfull UTC ranges, parses Atom, and deduplicates papers by bare arXiv id while retaining exact page provenance.

## Configuration

`requestTimeoutMs`, `requestIntervalMs`, `retryCount`, `retryBaseDelayMs`, `maxResponseBytes`, `maxResultsPerQuery`, `maxPagesPerQuery`, `maxRequestsPerDiscovery`, `maxResultsPerDiscovery`, `maxSourceCompressedBytes`, `maxSourceDecompressedBytes`, `maxSourceEntries`, `maxSourceEntryBytes`, `maxSourceRetainedTextBytes`, `maxSourceRetainedAssetBytes`, and `userAgent` are validated deployment settings. Endpoints are intentionally not configurable. The provider rejects redirects, caps response and decompression bytes, throttles requests, and retries only transient 429/503 responses.

Source retrieval retains allowlisted text and only PDF, PNG, JPEG, EPS, and SVG visual bytes from the same official e-print archive. `maxSourceRetainedAssetBytes` is an independent aggregate cap for those binary bytes, so figures cannot consume the retained-text allowance. Retained assets stay in memory for the caller and are never written by this provider; every other archive entry remains unretained.

`maxResultsPerQuery` is a page size. `maxPagesPerQuery` applies to one term/category/internal-date-range segment, `maxRequestsPerDiscovery` counts logical page requests across the whole discovery operation, and `maxResultsPerDiscovery` counts raw Atom entries before deduplication. Retries do not consume the request budget. A full page records its offset, requested size, returned count, and `pageFull`; a limit produces `truncated` with its specific reason. When a segment reaches its page limit, the provider bisects its UTC calendar-date range until it can continue or reaches a single day. A bare arXiv id is the stable deduplication key: the highest explicit version wins, ties retain the first metadata, and every matching page provenance remains in first-seen order.

## Model Experience

Indirectly, through `dsh-tool-arxiv-digest`, which owns every model-visible schema, prompt, and result.

#### KV Cache effect

No direct invalidation; provider requests and parsing never enter the model request prefix.

## Known Limitations and Deferred Work

- **No PDF inspection** — P2.2 reads official e-print/source responses only.
- **Finite discovery only** — a single UTC day that still exceeds a configured page, request, or raw-result limit remains truncated; the evidence records the limiting reason and executed pages.
