# @deepseek-ai/dsh-delivery

English | [中文](README.zh.md)

Approval-gated external delivery capability. `ctx.delivery` resolves exactly one available provider, asks `ctx.approval` for a one-shot decision, and invokes the provider only after `allowed-once`. Providers never receive a model-facing approval bypass; callers supply the live agent and tool identity so the approval audit remains attached to the requesting session. The service receipt includes the stable provider id, transport, acceptance time, recipients, and attachment paths; typed failures distinguish provider selection, approval, and provider stages.

The first supported request is plain-text email with bounded absolute-file attachments. This package owns the delivery request and provider seam, not Mail.app, SMTP credentials, recipient policy, or report-specific artifact validation.

## Model Experience

None, as this package is a service seam; model-facing schemas belong to delivery Consumers.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **Email only** — the initial seam has no chat, webhook, or notification provider.
- **One available provider** — composition fails when zero or multiple providers are usable.
