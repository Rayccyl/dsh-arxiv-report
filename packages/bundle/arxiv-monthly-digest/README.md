# `@deepseek-ai/dsh-arxiv-monthly-digest`

English | [中文](README.zh.md)

An opt-in profile patch layer for the [arXiv digest capability family](../../arxiv/README.md). The package is in the dsh CLI installation closure, but the shipped `web` and `headless` profile templates do not enable it. It inserts the arXiv and delivery Service Definitions, the fixed-origin local provider, the direct discovery/source/evidence tools, and the bounded review and delivery Consumers; it is not a standalone profile and contributes no base tool, workflow, filesystem, sandbox-policy, subagent, or email Provider.

## Add to a profile

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-arxiv-monthly-digest
```

The layer must follow [`@deepseek-ai/dsh-base`](../base/README.md), which supplies the services its Consumers use. `dsh plugin` appends the installed bundle to the profile's ordered bundle list; a manually maintained `dsh.profile.bundles` list must preserve the same order.

The bundle mounts the arXiv packages with their declared defaults, including `arxiv-digest-scheduler` with `enabled: false` and nested clarification disabled. A later profile or launcher patch may target `arxiv-digest-local`, `tool-arxiv-digest`, `tool-arxiv-digest-review`, `tool-arxiv-digest-delivery`, or `arxiv-digest-scheduler` by row id to replace its complete `config`; patch configs are not deep-merged. The delivery Service Definition is present, but a deployment must add a Provider such as `@deepseek-ai/dsh-delivery-mail-macos` before delivery can accept a message.

`arxiv-digest-local` searches and retrieves source only from the fixed official arXiv origins. `arxiv_digest_review` remains manually triggered, while the opt-in scheduler can run the same report workflow for the most recently completed UTC Monday–Sunday week when explicitly enabled and configured with a workspace plus query or category. With its nested macOS-only clarification option enabled, the scheduler can synchronize persisted asset-gap cases, send one fixed clarification message per queued case, read and correlate replies, and use the configured small-model route to interpret one durable reply. This clarification effect is separate from report delivery and never calls the delivery Consumer or Provider. Scheduler state is stored beside the weekly digest artifacts in `scheduler-job.json`, `scheduler.lock.json`, and run-local `clarification.json`; ordinary delivery remains approval-gated. The bundle does not retrieve PDFs, include an email Provider, or enable either scheduler effect by default.

## Model Experience

### Composed tool schemas and prompts

#### What the model sees

The bundle mounts the [`arxiv_digest_discover`, `arxiv_digest_source`, and `arxiv_digest_verify_evidence` schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest), the [`arxiv_digest_review` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-review), and the [`arxiv_digest_delivery_preview` and `arxiv_digest_deliver` schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-delivery), together with three Consumer prompt sections. Preview is read-only; delivery remains approval-gated and records idempotent receipt state beside the verified artifact pair. Review results keep full research data in the artifact pair and return only paths, integrity metadata, counts, and truncation state to the parent model.

#### Token effect

The five tool schemas and three prompt sections add a fixed request-prefix cost while the bundle is active. Tool executions append data-dependent results bounded by the mounted Consumers; the review tool appends only its bounded artifact summary. Scheduler reconciliation is deployment-owned and adds no model-facing tool or prompt.

#### KV Cache effect

The composed prefix remains stable while the bundle rows and Consumer configurations are unchanged. Adding, removing, or patching the bundle can invalidate the affected prefix; tool results append later in history. A completed review stores `report.md`, `report.tex`, `quality-input.json`, `asset-index.json`, and `manifest.json` under one weekly run directory. `report.pdf` is created only after a configured renderer produces a valid PDF; unavailable, failed, cancelled, timed-out, or invalid rendering leaves no formal PDF and is exposed as `renderStatus` in the tool result and `render.status` in the manifest. The scheduler uses this same report path. Clarification interpretation runs in an isolated parent and does not add a model-visible bundle prefix.

## Known Limitations and Deferred Work

- The scheduler is disabled by default, uses a durable per-range cross-process lease, and polls only while its Cordis runtime is active; it does not install cron.
- Clarification is opt-in, macOS-only, and requires a logged-in Mail.app session plus a configured interpretation route; it sends fixed clarification mail but never performs automatic report delivery.
- Delivery requires an explicitly composed Provider and remains approval-gated. Later patches replace a targeted row's complete `config`; they do not deep-merge individual fields with the bundle defaults.
