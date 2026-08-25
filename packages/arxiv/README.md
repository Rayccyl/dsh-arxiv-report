# arXiv capability family

English | [中文](README.zh.md)

This group contains the optional arXiv digest capability family. Its product semantics are weekly, while public tools accept arbitrary inclusive UTC date ranges for weekly runs, backfills, and reruns. It combines bounded official discovery with pagination and date bisection, per-request provenance, bounded source inspection, allowlisted external-link verification through the existing web capability, a manual foreground review workflow with one structured child agent per selected paper, and approval-gated delivery of completed artifact pairs. Successful reviews write a canonical evidence JSON and deterministic Markdown report in the calling session workspace. The opt-in [`arxiv-monthly-digest`](../bundle/arxiv-monthly-digest/README.md) bundle mounts this family after `dsh-base`; its scheduler and nested clarification are disabled by default, does not inspect PDFs, and never performs automatic report delivery.

| Package | Role |
|---|---|
| [`arxiv-digest/`](arxiv-digest/README.md) | Service Definition: `ctx.arxivDigest`, discovery/source vocabulary, provider selection, and error codes |
| [`arxiv-digest-local/`](arxiv-digest-local/README.md) | Service Provider: fixed-origin official Atom discovery and e-print/source retrieval |
| [`tool-arxiv-digest/`](tool-arxiv-digest/README.md) | Consumer: model-facing discovery, bounded source, and allowlisted external-evidence tools |
| [`tool-arxiv-digest-review/`](tool-arxiv-digest-review/README.md) | Consumer: bounded manual review through the workflow capability, with a deployment-fixed script and per-paper failure isolation |
| [`tool-arxiv-digest-delivery/`](tool-arxiv-digest-delivery/README.md) | Consumer: verified artifact-pair delivery through the approval-gated delivery capability |
| [`arxiv-digest-scheduler/`](arxiv-digest-scheduler/README.md) | Consumer: disabled-by-default weekly report generation with durable state and cross-process leases |

## Known Limitations and Deferred Work

- Discovery uses bounded pagination and UTC date bisection to retrieve as much of the requested candidate set as configured budgets allow; evidence records query provenance and any provider truncation.
- The selector receives the complete discovery candidate set, emits an aligned decision and abstract citation for every candidate, persists the selected keys and review-cap state, and only then starts the bounded review fan-out.
- Source retrieval retains only allowlisted text in memory; it does not inspect PDFs or materialize an extraction tree.
- External verification reports liveness and release-pending language, not whether a repository, dataset, or weights release is substantive; standalone verification writes an independent evidence artifact and no report or manifest.
- Product semantics are weekly. The optional scheduler targets the most recently completed UTC Monday–Sunday week and persists job, lease, and review artifacts; it is disabled by default. Its separately opt-in macOS clarification reconciler can send fixed clarification mail and interpret bounded replies under per-range leases, but never performs automatic report delivery. Delivery preview is read-only; delivery identities are idempotent by run, canonical recipient set, subject, and verified attachment hashes, and every attempt has a persisted receipt with conservative retry handling.
- The bundle composes the delivery Service Definition and Consumer plus the disabled-by-default weekly scheduler, but does not ship a delivery Provider.
