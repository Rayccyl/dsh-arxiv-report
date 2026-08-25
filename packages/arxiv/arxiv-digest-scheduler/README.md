# `@deepseek-ai/dsh-arxiv-digest-scheduler`

English | [中文](README.zh.md)

A disabled-by-default Consumer that runs the existing arXiv digest review workflow for the most recently completed UTC Monday–Sunday week. It normally produces the review `report.md`, `evidence.json`, and `manifest.json` artifacts. When its separately opt-in clarification configuration is enabled on macOS, it also reconciles fixed-recipient clarification mail for completed runs. It never invokes the delivery Consumer or a delivery Provider.

## Configuration

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `false` | Start the weekly poller. Disabled is the safe bundle default. |
| `workspace` | `""` | Workspace containing weekly artifacts and scheduler state. Required when enabled. |
| `queries` | `[]` | Search terms passed to the review workflow. |
| `categories` | `[]` | arXiv categories passed to the review workflow. |
| `checkIntervalMs` | `60000` | Poll interval for noticing the most recently completed week. |
| `lockLeaseMs` | `900000` | Cross-process lease duration. It must exceed `checkIntervalMs`. |
| `maxReviewPapers` | `8` | Review cap passed to the existing review Consumer. |
| `agent` | deployment default | Optional provider/model/token route for the isolated review parent agent. |
| `clarification` | `{ enabled: false }` | Independently opt-in fixed-recipient macOS Mail.app reconciliation and bounded reply interpretation. |

When `enabled` is `true`, `workspace` must be non-empty and at least one non-empty query or category must be configured. The scheduler computes the last fully completed UTC week on every poll; on Thursday, August 20, 2026, that range is August 10–16, 2026. It never uses the current incomplete week and it does not expose a month parameter. `clarification` is independently disabled by default. When it is enabled, a fixed `recipient`, one `allowedReplySender`, an `interpretationAgent` provider/model/maxTokens route, and macOS are required before the poller registers effects.

## Durable state and leases

Each canonical weekly range owns a directory in the configured workspace:

```text
arxiv-digests/<startDate>_<endDate>/
  scheduler-job.json
  scheduler.lock.json
  <runId>/
    report.md
    evidence.json
    manifest.json
    quality-input.json
    clarification.json
```

`scheduler-job.json` records `pending`, `running`, `completed`, `failed`, or `cancelled`. Completed jobs include the review `runId`; failed jobs include an operator-readable error. A cancelled job may be returned to `pending` by a later poll. A stale `running` job is recorded as `failed` with a lease-expiration error; this implementation does not automatically retry it.

`scheduler.lock.json` is a guarded file lease. The first process atomically creates it; another process cannot run or reconcile the same week while the lease is live. Review and clarification work renew the lease. If renewal loses the observed file version, the owner cancels its active work instead of allowing two owners to continue. Expired leases can be reclaimed with an observed-version write. Release marks the local lease inactive and leaves the file for safe expiry rather than deleting a lock that another owner may already have acquired.

The scheduler uses guarded filesystem intents for creation and replacement. It does not use an in-process map as its concurrency mechanism, so separate scheduler instances share the same protection.

## Review and clarification reconciliation

For an admitted week, the scheduler creates an isolated review parent and calls the non-model-facing `runArxivDigestReview()` operation. It writes durable job status around that operation and waits for disposal to settle active work. A completed current run is reconciled while its weekly lease is still held. On every enabled poll, the scheduler then discovers completed historical jobs, sorts them by start date, end date, and run ID, and takes each range's own lease before reconciling it. There is no workspace-wide clarification lock.

Within one run, reconciliation first imports supported candidates from persisted `quality-input.json`, then reads Mail.app Inbox for `sent` cases. It persists an associated reply as `answered` before starting a separate parent whose route exactly matches `clarification.interpretationAgent`; the existing schema-child workflow interprets only that durable reply. Inbox failure records a poll diagnostic and leaves `sent` cases unchanged. Only a successful Inbox scan may expire unanswered `sent` cases as `unknown`. Finally, every `queued` case is sent once through the fixed-template Mail.app adapter; a send failure is terminal `error` and is not retried automatically. Interpretation failure preserves the reply and `answered` state with its diagnostic, and a late reply does not reopen a terminal case.

## Delivery boundary

The scheduler has no model-facing tool or schema. It does not implement cron, PDF or LaTeX extraction, generic email transport, or automatic report delivery. Clarification mail is a narrow macOS-only effect distinct from delivery: it sends only a fixed question to the configured recipient and never calls the approval-gated delivery Consumer or a delivery Provider. Delivery remains an explicit approval-gated operation selected by a separate Consumer.

## Consequences

The scheduler is deliberately opt-in. With clarification disabled, it retains the original report-only behavior. With clarification enabled, it can make the limited unattended Mail.app effects documented above, but it does not turn a user statement into verified evidence or a quality conclusion. Per-range leases serialize ownership without blocking unrelated weeks.

## Model Experience

None, as the scheduler adds no model-facing prompt or tool schema. Clarification interpretation uses one isolated existing structured-output child for one persisted reply.

#### KV Cache effect

None for the scheduler itself. The review Consumer and each isolated interpretation child retain their normal request-prefix behavior.

## Known Limitations and Deferred Work

- **Runtime-owned polling only** — the package polls while its Cordis runtime is active; deployment must still arrange process uptime, and it does not install a cron job.
- **macOS clarification only** — enabled clarification intentionally rejects non-macOS hosts and depends on an available logged-in Mail.app session.
- **No automatic retry or reopening** — a failed review remains durable, a clarification send failure is terminal, and a late reply does not reopen a terminal case.
- **No automatic delivery or independent verification** — scheduled reports require an explicit approval-gated delivery action, and interpreted replies remain user statements until separate evidence work verifies them.
