# @deepseek-ai/dsh-tool-arxiv-digest-delivery

English | [中文](README.zh.md)

This Consumer registers `arxiv_digest_delivery_preview` and `arxiv_digest_deliver` for a completed arXiv digest. Preview is read-only; delivery is an approval-gated foreground operation. The caller supplies exactly one completed-run selector (`runId`, `reportSha256`, or `evidenceSha256`), explicit recipients, a subject, and plain-text message content. The tool derives both attachments from the current session workspace; model input cannot provide arbitrary paths or choose a delivery provider.

## Config

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `true` | Register the prompt section and delivery tool. |
| `maxArtifactBytes` | `20000000` | Maximum bytes read from either verified artifact. |

## Artifact set

A completed review writes a run-specific report, evidence JSON, and manifest in the calling session workspace:

```text
arxiv-digests/<startDate>_<endDate>/<runId>/
  report.md
  evidence.json
  manifest.json
  delivery-receipt.json # after the first delivery attempt
```

The tool scans the fixed `arxiv-digests/<startDate>_<endDate>/<runId>/manifest.json` layout and requires exactly one selector: the run id, the report SHA-256, or the evidence SHA-256. It then follows only the selected manifest's workspace-relative paths and requires them to match that manifest directory exactly. The manifest, evidence JSON, and report must be regular, non-symbolic-link files within the absolute session workspace; their hashes and date request must agree before approval. Missing, oversized, malformed, ambiguous, mismatched, or out-of-workspace artifacts fail before approval.

## Delivery and approval

The tool calls the shared [`dsh-delivery` service](../../delivery/delivery/README.md) only after artifact validation. That service requests one-shot approval for the exact recipients, subject, and attachment count, and invokes a provider only after `allowed-once`. Approval denial and provider failure do not invoke a later provider or expose Mail.app diagnostics to the model.

Use `arxiv_digest_delivery_preview` before preparing a send. It validates the selected artifact pair and returns recipients, subject, attachment basenames and hashes, run id, and idempotency key, but never requests approval, invokes a provider, or creates or changes a receipt. `arxiv_digest_deliver` records every attempt in the private `delivery-receipt.json` beside the selected artifacts. A successful result exposes only the selected run id, generated delivery id, provider transport, acceptance time, recipient count, idempotency key, and attachment names and hashes. It never returns the report body, evidence contents, account details, native command arguments, or absolute paths. The model can request a delivery, but the external side effect remains controlled by the approval service and the deployment-selected provider; this Consumer does not send mail directly or accept provider-specific input.

## Model Experience

### System prompt

#### What the model sees

The plugin adds one instruction to preview a delivery before preparing it and to use `arxiv_digest_deliver` only when the user explicitly asks to send a completed digest.

##### arXiv digest delivery guidance

```markdown
Use arxiv_digest_delivery_preview to show the verified run, recipients, subject, attachment hashes, and idempotency key without sending. Use arxiv_digest_deliver only after the user explicitly asks to send a completed arXiv digest. Supply exactly one selector (runId, reportSha256, or evidenceSha256), explicit recipients, a subject, and plain-text message. The tool attaches only the verified report/evidence pair selected from the current session workspace; delivery remains approval-gated.
```

#### Token effect

The prompt section adds a small fixed cost to each parent request while the plugin is active.

#### KV Cache effect

The section remains prefix-stable while the plugin configuration and text stay unchanged. Loading or disposing the plugin may invalidate reuse from this section.

### Tool schema and result

#### What the model sees

The generated [`arxiv_digest_delivery_preview` and `arxiv_digest_deliver` schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-delivery) accept one optional selector field at a time (`runId`, `reportSha256`, or `evidenceSha256`), recipients, and subject; delivery also accepts message text. Neither has an attachment-path parameter. Preview returns the verified identity without side effects. Delivery returns bounded receipt metadata, the selected run id, and attachment names and hashes; artifact contents and receipt records remain in the session workspace.

#### Token effect

The schema adds a fixed parent-request prefix. Each successful call appends only a bounded receipt summary, independent of report and evidence size.

#### KV Cache effect

The schema and tool name remain prefix-stable while the plugin configuration stays unchanged. Tool results append after the request prefix.

## Known Limitations and Deferred Work

- **Manual foreground execution** — the caller waits for artifact validation and delivery; recurring scheduling belongs to a separate capability.
- **Manifest-selected artifact source** — only a completed run in the current session workspace can be attached, and the selector must identify exactly one run.
- **Provider required** — a deployment must compose one usable provider such as the opt-in macOS Mail.app provider.
- **Receipt reconciliation after uncertainty** — a `pending` attempt or a provider-stage interruption may have been accepted and blocks automatic retry. An operator must reconcile it before another send. Approval denial, provider selection before invocation, and explicit provider failure remain retryable.
