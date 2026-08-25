# `@deepseek-ai/dsh-arxiv-digest-clarification`

English | [中文](README.zh.md)

This package owns the bounded configuration, durable case state, restricted Mail.app adapter, and structured reply interpretation used by arXiv digest clarification. The opt-in scheduler reconciler imports persisted review candidates into run-local `clarification.json`, sends one fixed-template message per case, deterministically associates replies, and interprets a persisted reply without modifying digest artifacts.

## Configuration

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `false` | Explicitly allow the scheduler to reconcile fixed-template Mail.app clarification. |
| `recipient` | unset | Fixed recipient required when enabled. |
| `allowedReplySender` | unset | One allowed sender required for deterministic reply association. |
| `interpretationAgent` | unset | Existing provider/model/maxTokens structured-interpretation route required when enabled. |

Enabled configuration requires macOS, two non-empty email-like addresses, and all three interpretation-route fields. Validation has no external effect and reports stable diagnostic codes.

## Durable case state

- Input comes only from persisted `quality-input.json`; this package neither reanalyzes papers nor changes quality artifacts.
- `synchronizeClarificationCasesFromQualityInput()` creates exactly one `queued` case for each `runId + paperId + field` identity with a supported evidence gap.
- `clarification.json` is a versioned parser-validated document in the existing digest run directory. Guarded creation, synchronization, and `updateClarificationFile()` reread after expected filesystem observation races before replacing an observed version.
- Cases use random opaque UUID case IDs and independent 128-bit uppercase-hex mail tokens. The durable parser rejects duplicate case IDs, tokens, and paper-field identities, as well as state fields incompatible with the lifecycle.

## Scheduler integration

The scheduler holds the completed run's weekly lease while it reconciles that run, then scans completed historical scheduler jobs in deterministic range and run-ID order under their own leases. A reconciliation imports candidates, scans Inbox, writes an associated reply as `answered`, interprets unprocessed answered replies, expires `sent` cases only after a successful Inbox scan, and finally sends `queued` cases. Inbox failure records a diagnostic without expiring `sent` cases. A send error is terminal `error`; an interpretation error retains the durable reply and `answered` state. There is no automatic retry queue, late-reply reopening, report amendment, or quality conclusion.

## Mail.app adapter

- `ClarificationMailAppAdapter` invokes a fixed AppleScript through the no-shell native command runner. Recipient, subject, body, and allowed sender are argv values; dynamic content is never interpolated into shell text or AppleScript source.
- The subject contains the random `[DSH-CLARIFY:<token>]` marker. The body uses a fixed field-specific question and bounded persisted evidence summary. A queued case becomes `sent` only after Mail.app accepts the command.
- Inbox reads pass only the configured `allowedReplySender` and retain `subject`, `sender`, `date received`, `content`, and optional message ID. Correlation requires exact sender, token marker, and inclusive `sentAt`–`deadlineAt` date bounds; multiple matches select the earliest received message.
- A successful send does not create a transport or thread identifier. Inbox failures are reported to the scheduler and recorded as poll diagnostics while sent cases remain `sent`.

## Model interpretation

- `interpretClarificationReply()` starts exactly one existing `workflowEngine` schema child. It accepts only an already-`answered` case, and the model-visible JSON contains the fixed field question, supported field, bounded evidence summary, and the one persisted reply's sender, subject, received time, and text. It does not contain a paper title, paper ID, token, other mailbox messages, report artifacts, or tools-derived evidence.
- The fixed prompt marks reply fields as untrusted data. It asks only for the user's statement, forbids URL verification, mail, browsing, tool use, and quality conclusions, and requests the durable `ClarificationInterpretation` schema.
- Reply text is capped at 32 KiB, evidence context at 8 KiB, and reply metadata is separately capped before the child starts. Persisted model values, summaries, and support excerpts are also byte-bounded.
- The scheduler creates one isolated workflow parent with the exact configured `interpretationAgent` provider, model, and `maxTokens`; the schema child inherits that output cap and receives the provider/model override. A valid `unusable` result is a semantic reading. A workflow, request, or schema failure leaves the case `answered`, preserves its original reply, and records `interpretationError` without sending mail or creating a quality conclusion.

For a SiliconFlow Qwen small-model deployment, compose the existing pi-ai adapter with an OpenAI-compatible route and keep the key outside the repository:

```yaml
llm-pi-ai:
  providers:
    siliconflow-qwen:
      apiKeyEnv: SILICONFLOW_API_KEY
      api: openai-completions
      baseURL: https://api.siliconflow.cn/v1
      models:
        - id: Qwen/Qwen3.5-4B

clarification:
  enabled: true
  recipient: digest@example.test
  allowedReplySender: research@example.test
  interpretationAgent:
    provider: siliconflow-qwen
    model: Qwen/Qwen3.5-4B
    maxTokens: 512
```

`SILICONFLOW_API_KEY` is absent in the repository environment, so focused tests replace the workflow route and no live provider smoke is claimed. Set an uncommitted key to verify the configured route against an isolated, non-production case; this package does not verify user-provided values or modify quality conclusions.

## Model Experience

None, as a normal scheduler poll adds no model-facing request. An answered case contributes one bounded, isolated structured-output request whose model receives only the permitted reply context and returns a structured user statement.

#### KV Cache effect

None for the package's scheduler integration. Each reply uses one isolated structured-output request; the package does not retain a model conversation or cache.

## Known Limitations and Deferred Work

- **No live SiliconFlow smoke without a local key** — set an uncommitted `SILICONFLOW_API_KEY` to verify the configured provider route against the deployment; tests use a workflow fake and never send email.
- **macOS only** — enabled configuration is intentionally rejected on non-macOS hosts rather than silently disabling the feature.
- **No independent verification** — a provided value remains a user statement until the existing evidence workflow verifies it.
- **No reopening or amendment** — late replies do not reopen terminal cases, rerun a review, or amend a report.
