# @deepseek-ai/dsh-tool-arxiv-digest-review

English | [中文](README.zh.md)

This Consumer registers `arxiv_digest_review`, a manual foreground operation that combines date-range discovery with a fixed selector child and one review child per selected paper. The caller supplies only an inclusive UTC date range and at least one non-empty query term or arXiv category. The deployment owns the workflow script, structured review fields, child-agent cap, and cooperative timeout; model input cannot replace the script or select a workflow provider or model.

The tool calls `ctx.arxivDigest.discover()`, retains complete executed-query provenance, passes the complete discovered paper metadata to a fixed selector child, and then passes the selector-ranked bounded subset to `ctx.workflowEngine`. Each child receives one paper and instructions to use `arxiv_digest_source` when source text matters and `arxiv_digest_verify_evidence` when the paper cites code, data, weights, or another release page. A failed child remains a `failed` review item instead of failing completed siblings. Workflow-level error or cancellation fails the tool, and disposal always waits for the run to reach quiescence.

## Config

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `true` | Register the prompt section and tool. |
| `maxReviewPapers` | `8` | Maximum selected papers and child agents per call. |
| `timeoutMs` | `600000` | Cooperative timeout for the complete foreground tool execution. |
| `maxP5EvidenceLinks` | `20` | Maximum direct-source and one-hop supported project links inspected for each selected paper. |
| `xelatexCommand` | `xelatex` | Preferred TeX renderer executable. |
| `pandocCommand` | `pandoc` | Markdown fallback executable, used only when XeLaTeX is unavailable. |
| `renderTimeoutMs` | `120000` | Maximum lookup, version probe, and render time for one renderer sequence. |
| `renderGraceMs` | `5000` | TERM-to-KILL grace passed to renderer subprocesses. |
| `renderOutputMaxBytes` | `65536` | Retained stdout/stderr cap per renderer process. |
| `maxRenderedPdfBytes` | `50000000` | Maximum accepted PDF size. |

## Digest artifacts

Every successful call creates a run-specific artifact set under the calling session's workspace. The date range and run id are directory components, so repeated weekly runs never overwrite one another:

```text
arxiv-digests/<startDate>_<endDate>/<runId>/
  report.md
  report.tex
  report.pdf                 # present only after validated PDF rendering
  report.rendered.pdf        # non-official renderer staging file, if retained
  report.rendered.aux/.log   # XeLaTeX working files, if retained
  evidence.json
  quality-input.json
  figures/<paperId>/<figureId>.<extension>
  asset-index.json
  manifest.json
```

Version-three evidence JSON is the canonical machine-readable record. It contains the normalized request, complete discovery queries and candidate metadata, selector status, every aligned selector decision with abstract citations, selector-ranked selected keys, the configured review cap and cap state, selected-paper reviews, authoritative source and external-evidence attempts observed from child tool results, P5 evidence records, independent `code`, `data`, `weights`, and `projectUrl` asset observations, implementation-card summaries, fixed-field clarification candidates, extractor/prompt/renderer revisions, and the exact Markdown SHA-256. Retained source text is not persisted; source evidence keeps only archive-relative paths and byte lengths. Provider discovery truncation and `reviewCapApplied` are separate facts: the latter means otherwise eligible candidates exceeded `maxReviewPapers`, while the selector may intentionally select fewer papers.

The Markdown report is a deterministic projection of this evidence and includes a `## Selector` section for every candidate’s decision, citation, and deep-review status. Standalone `arxiv_digest_verify_evidence` calls write their own verification-evidence artifacts; they do not add files to this digest run directory.

A completed review may cite source or external evidence only when a matching child tool attempt was observed for that paper. Abstract citations require no child tool call. A child cannot establish provenance by returning claimed tool results inside its structured review.

The tool writes deterministic Markdown and TeX projections, evidence JSON, quality-input JSON, retained visual bytes, asset-index JSON, and then manifest JSON; the manifest is the final completion record for the run. `report.md` and `report.tex` are always written from the same evidence and asset index. XeLaTeX is preferred; Pandoc is attempted only when XeLaTeX is unavailable. A renderer writes a staging PDF, and the official `report.pdf` appears only after bounded process completion, `%PDF-` header validation, `%%EOF` validation, and the configured byte cap. Renderer attempts retain availability, executable path, version output, input/output hashes, exit facts, bounded diagnostics, timeout/cancellation state, and lossy-output flags. Failed or cancelled rendering never leaves an official PDF. Manifest V5 records these renderer facts and the SHA-256 values for all durable artifacts. Renderer staging and XeLaTeX working files may remain in the run directory, but the manifest never names them and they are never an official report. Empty discovery still writes the text artifacts and an empty asset index. `quality-input.json` is a stable projection of canonical evidence for a future quality workflow. It carries no score, threshold, weight, or quality-selection conclusion.

P5-B retains each selected paper's official arXiv source-archive hash, direct supported links, and one-hop supported project-page observations through `ctx.web`; it preserves unsupported hosts, failed retrievals, truncation, not-found pages, and conflicting release observations rather than inferring publication. GitHub, GitCode, and Gitee pages are classified as README-only placeholders, substantive releases, or release-pending; Hugging Face dataset and model/weights pages remain independent `data` and `weights` assets. A source retrieval failure records four `unknown` assets for that paper and does not prevent sibling papers from being persisted.

P5-C deterministically selects retained main TeX, follows safe `\input` and `\include` references, records section and appendix locators, and produces one implementation card per selected paper. It archives only PDF, PNG, JPEG, EPS, and SVG bytes retained from the official arXiv source archive; it never fetches image URLs. `asset-index.json` records every archived asset's run-relative path, media type, and SHA-256. A missing referenced visual becomes `not-available` without synthesized bytes. When retained TeX contains no figure reference, the tool creates an SVG explicitly labeled “Evidence panel,” not an original paper figure. A source-analysis failure is recorded for that paper without discarding sibling artifacts.

The session must have a `cwd`, and filesystem resolution, sandbox-policy denial, or any write failure fails the tool. The run id combines the UTC generation timestamp and a UUID, so repeated calls for one date range remain separate. Delivery receipts, preview records, idempotency keys, and retry state remain P4.5 work.

`arxiv_digest_rerun_failed` accepts only a `runId`. It verifies the archived manifest, evidence, quality-input projection, report bytes, hashes, date range, paper statuses, and provenance, then starts a child run only for failed papers from an initial run. It does not call discovery or start a selector. The child run gets a new `runId`, stores `parentRunId` and the version-qualified `paperKeys`, writes a new nested artifact set, and leaves the parent bytes unchanged. A rerun cannot itself be used as a rerun parent.

## Render intent

The pending call is a generic search card titled with the requested date range and carrying the query/category lists as raw input. The completed result exposes only the report, TeX report, optional PDF, evidence, quality-input, asset-index, and manifest paths, their SHA-256 values, renderer status, discovered/selected/started counts, and truncation warning. Full discovery metadata, reviews, and observations remain in durable artifacts instead of entering parent-model history.

## Model Experience

### System prompt

#### What the model sees

Every parent request in this plugin's registration scope receives the guidance below. Scoped tool visibility can hide the schema without removing this independently registered section.

##### arXiv digest review guidance

```markdown
Use arxiv_digest_review when the user wants a bounded, evidence-aware review of papers discovered by inclusive UTC date range. Supply at least one non-empty search term or arXiv category; the tool owns complete discovery, LLM selection, fan-out, source inspection, evidence verification, and per-paper failure isolation. Preserve query provenance and report truncation.
```

#### Token effect

Small fixed guidance cost per parent request while the plugin is active.

#### KV Cache effect

Prefix-stable while the plugin scope and guidance text are unchanged. Activation or disposal may invalidate reuse from this prompt section.

### Tool schema and result

#### What the model sees

When visible, the generated [`arxiv_digest_review` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-review) accepts only dates, queries, and categories. Its result contains artifact paths, report, evidence, quality-input, and asset-index hashes, counts, and truncation state; the model can read the report, evidence, or quality input later through separately authorized filesystem tools.

#### Token effect

The schema adds a fixed parent-request prefix. Each execution appends a bounded summary independent of paper abstracts and review lengths; full data is stored in durable artifacts.

#### KV Cache effect

Prefix-stable while the schema, visibility, and tool name are unchanged. Tool results append later in history and do not alter an already reusable parent-request prefix.

### Per-paper child requests

#### What the model sees

Each selected paper starts an independent structured model request with the shared deployment prompt and tools, the fixed review schema and instructions, the requested topics, and that paper's bounded metadata and abstract. Children may call the separately registered arXiv source and evidence tools; this package does not bypass their limits or provider policy.

#### Token effect

At most `maxReviewPapers` child requests run. Each request has a fixed review instruction/schema cost plus data-dependent system prompt, paper abstract, tool calls, and structured response tokens.

#### KV Cache effect

Child requests are independent. Their shared system-prompt and tool-schema prefix can remain reusable when deployment composition is stable, while the per-paper user content differs and appends after that prefix.

## Known Limitations and Deferred Work

- **Manual foreground execution only** — the caller waits for discovery, every child review, and artifact writes; background jobs and recurring scheduling are separate later capabilities.
- **PDF rendering depends on deployment tools** — the package records unavailable, failed, invalid-output, timed-out, and cancelled renderer states without fabricating a PDF; XeLaTeX and Pandoc must be installed and allowed by the deployment if a PDF is required.
- **No delivery** — this package does not operate an email client or send reports.
- **Workflow selection is bounded** — a fixed selector child ranks the complete discovery candidates by topic relevance and may select fewer than `maxReviewPapers`; the cap still limits review children and the selector itself is an additional bounded child.
- **Reruns are paper-scoped** — `arxiv_digest_rerun_failed` retries only failed papers with complete archived provenance; delivery receipts, idempotency keys, previews, and recurring scheduling remain separate deferred capabilities.
