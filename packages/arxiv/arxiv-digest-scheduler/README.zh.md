# `@deepseek-ai/dsh-arxiv-digest-scheduler`

[English](README.md) | 中文

这是一个默认关闭的 Consumer，用于为最近一个已经完整结束的 UTC 周（一周一至周日）运行现有的 arXiv digest review workflow。它通常生成 review 的 `report.md`、`evidence.json` 和 `manifest.json` artifact。其单独 opt-in 的 clarification 配置在 macOS 上启用后，还会为已完成 run 执行固定收件人的澄清邮件 reconciliation。它绝不会调用 delivery Consumer 或 delivery Provider。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `false` | 启动周度轮询器。组合包默认安全关闭。 |
| `workspace` | `""` | 保存周度 artifact 和 scheduler 状态的 workspace。启用时必填。 |
| `queries` | `[]` | 传给 review workflow 的检索词。 |
| `categories` | `[]` | 传给 review workflow 的 arXiv 分类。 |
| `checkIntervalMs` | `60000` | 检查最近完整周的轮询间隔。 |
| `lockLeaseMs` | `900000` | 跨进程 lease 时长，必须大于 `checkIntervalMs`。 |
| `maxReviewPapers` | `8` | 传给现有 review Consumer 的评审上限。 |
| `agent` | deployment 默认值 | 可选的隔离 review parent agent provider/model/token 路由。 |
| `clarification` | `{ enabled: false }` | 独立 opt-in 的固定收件人 macOS Mail.app reconciliation 与有界回复判读。 |

当 `enabled` 为 `true` 时，`workspace` 不能为空，并且至少要配置一个非空 query 或 category。scheduler 每次轮询都计算最近一个已经完整结束的 UTC 周；例如在 2026 年 8 月 20 日（周四），范围是 2026 年 8 月 10 日至 16 日。它不会使用当前尚未结束的周，也不提供 month 参数。`clarification` 也默认独立关闭。启用它前，必须配置固定 `recipient`、唯一的 `allowedReplySender`、`interpretationAgent` provider/model/maxTokens 路由，并在 macOS 上运行。

## 持久化状态与 lease

每个规范化周度范围在配置的 workspace 中拥有一个目录：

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

`scheduler-job.json` 记录 `pending`、`running`、`completed`、`failed` 或 `cancelled`。completed job 必须包含 review `runId`；failed job 必须包含供操作人员查看的错误。后续轮询可以把 cancelled job 重新置为 `pending`。过期的 running job 会记录为带 lease 过期错误的 `failed`；当前实现不会自动重试。

`scheduler.lock.json` 是由受保护文件实现的 lease。第一个进程以原子方式创建它；lease 有效期间，其他进程不能运行或 reconciliation 同一周。review 与 clarification 工作期间，持有者会续期 lease。如果续期时观察到的文件版本已经失效，owner 会取消活动工作，而不是允许两个 owner 继续运行。过期 lease 可以基于观察到的版本被接管。release 只把本地 lease 标记为 inactive，并保留文件等待安全过期，避免删除后来 owner 已经取得的锁。

scheduler 使用受保护的文件系统 intent 来创建和替换状态文件。它不使用进程内 Map 作为并发机制，因此不同 scheduler 实例也共享同一套保护。

## Review 与 clarification reconciliation

对于被接纳的周度任务，scheduler 创建隔离的 review parent，并调用非 model-facing 的 `runArxivDigestReview()` operation。它围绕该 operation 写入持久化 job 状态，并等待 disposal 完成活动任务。已完成的当前 run 会在仍持有该周 lease 时完成 reconciliation。每次已启用的轮询随后都会发现历史 completed job，按 start date、end date、run ID 排序，并在 reconciliation 前取得每个范围自己的 lease；不存在 workspace 范围的 clarification 全局锁。

在一个 run 内，reconciliation 先从已持久化的 `quality-input.json` 导入支持的候选项，再为 `sent` case 读取 Mail.app Inbox。它先将关联回复持久化为 `answered`，再启动一个与 `clarification.interpretationAgent` 路由完全相同的独立 parent；既有 schema-child workflow 只判读这份 durable reply。Inbox 失败会记录 poll diagnostic 并保持 `sent` case 不变。只有成功扫描 Inbox 后，未回复且已到 deadline 的 `sent` case 才能过期为 `unknown`。最后，每个 `queued` case 通过固定模板 Mail.app adapter 只发送一次；发送失败会变为终态 `error`，不会自动重试。判读失败会保留回复和 `answered` 状态及其诊断；迟到回复不会重新打开终态 case。

## Delivery 边界

scheduler 没有 model-facing tool 或 schema。它不实现 cron、PDF 或 LaTeX 提取、通用邮件传输或自动报告投递。clarification mail 是与 delivery 分离的、范围有限的仅 macOS effect：它只向配置的收件人发送固定问题，绝不会调用 approval-gated delivery Consumer 或 delivery Provider。delivery 仍由独立 Consumer 以显式且 approval-gated 的方式执行。

## 后果

scheduler 特意设计为 opt-in。clarification 关闭时，它保留原有的只生成报告行为；启用后，它可以产生上文限定的无人值守 Mail.app effect，但不会把用户声明变成已验证证据或质量结论。每个范围自己的 lease 会序列化 owner，而不会阻塞无关周。

## Model Experience

scheduler 本身无 model-facing prompt 或 tool schema。clarification 判读只为一封持久化回复使用一个隔离的既有 structured-output child。

#### KV Cache effect

scheduler 本身没有 KV Cache effect。review Consumer 和每个隔离的 interpretation child 继续遵循其原有的 request-prefix 行为。

## 已知限制与后续工作

- **仅由运行时轮询** — package 只在其 Cordis runtime 活跃时轮询；部署仍须保证进程存活，且它不安装 cron job。
- **澄清仅支持 macOS** — 启用 clarification 会有意拒绝非 macOS 主机，并依赖可用且已登录的 Mail.app 会话。
- **不自动重试或重新打开** — 失败 review 保持持久化，澄清发送失败是终态，迟到回复不会重新打开终态 case。
- **不自动投递或独立验证** — 计划生成的报告仍需显式且 approval-gated 的 delivery action；判读回复在独立 evidence 工作验证前都只是用户声明。
