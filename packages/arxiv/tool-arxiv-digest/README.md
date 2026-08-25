# @deepseek-ai/dsh-tool-arxiv-digest

English | [中文](README.zh.md)

This Consumer registers `arxiv_digest_discover`, `arxiv_digest_source`, and `arxiv_digest_verify_evidence`. Discovery requires inclusive UTC `startDate`/`endDate` and at least one non-empty query term or arXiv category. Source retrieval and evidence verification accept only a bare arXiv id and optional version. The suite calls `ctx.arxivDigest` for official source data and `ctx.web` for external verification; it never chooses either provider and never accepts an arbitrary evidence URL.

The tool bounds model-visible discovery papers with `maxPapers`. It bounds source output independently with `maxSourceFiles` and `maxSourceCharacters`, while retaining the fixed source URL and archive metrics for evidence. `maxEvidenceLinks` caps unique links before any external request. `timeoutMs` applies cooperatively to each operation. Providers own network and archive limits; this consumer owns model input, model output, the external-host allowlist, and verification scope.

Evidence verification scans retained source text for normalized HTTPS links on exactly `github.com`, `huggingface.co`, `gitcode.com`, and `gitee.com`, preserving the first source path that cited each URL. It rejects credentials, non-HTTPS schemes, lookalike hosts, and non-allowlisted project homepages before calling `ctx.web.fetch()` sequentially. Results report response metadata, structured web failures, body truncation, and a deterministic `releasePendingLanguage` signal for common phrases such as “coming soon” or “code will be released.” A reachable page is liveness evidence only, not proof that code, data, or weights were substantively released.

Every standalone `arxiv_digest_verify_evidence` call requires the calling agent session to have a `cwd` and writes a versioned verification-evidence artifact at `arxiv-digest-verifications/<arxivId-or-legacy-id>/<verificationId>/evidence.json`. The artifact records the id/version request, source URL and archive metrics, retained source-file paths and byte lengths, allowlisted external verification outcomes, and truncation state. The structured result returns its path and exact SHA-256. It writes neither a report nor a manifest, and it is distinct from the review Consumer’s complete digest evidence v2 artifact.

## Model Experience

### Discovery, source, and evidence tools

#### What the model sees

The model sees all three schemas and one stable prompt section when this plugin is loaded. `arxiv_digest_discover` returns a bounded paper projection and exact executed `searchQuery` values. `arxiv_digest_source` returns a bounded allowlisted-text projection, source URL, response format, and archive metrics. `arxiv_digest_verify_evidence` returns source-attributed external links plus fetch metadata and release-pending language signals without copying fetched page bodies into the result.

#### Token effect

The three tool schemas and prompt section add a fixed request prefix. Each execution appends a data-dependent result bounded by `maxPapers`, `maxSourceFiles`, `maxSourceCharacters`, or `maxEvidenceLinks` through the ordinary tool-result pipeline.

#### KV Cache effect

The schemas and prompt remain prefix-stable while the plugin configuration stays unchanged. Tool results append later in history and do not alter an already reusable request prefix.

## Known Limitations and Deferred Work

- **Closed verification hosts** — automatic verification covers GitHub, Hugging Face, GitCode, and Gitee only; arbitrary project homepages require a separate explicit web operation.
- **Liveness, not release classification** — P2.3 does not claim that an HTTP success proves a substantive repository, dataset, or weights release.
- **Verification evidence only** — the standalone tool writes no Markdown report or manifest; complete digest evidence and reporting belong to the review Consumer.
- **No delivery reliability or weekly scheduler** — P4.5 preview, idempotency, receipts, and retry state, plus P4.6 weekly scheduling, remain separate work.
