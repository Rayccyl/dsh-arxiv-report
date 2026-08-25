# @deepseek-ai/dsh-tool-arxiv-digest-delivery

[English](README.md) | 中文

这个 Consumer 注册 `arxiv_digest_delivery_preview` 和 `arxiv_digest_deliver`，用于处理已经完成的 arXiv digest。preview 只读；delivery 是受审批保护的前台操作。调用方必须提供一个已完成运行的 selector（`runId`、`reportSha256` 或 `evidenceSha256` 三选一）、明确的收件人、主题和纯文本正文。工具从当前会话工作区派生两个附件；模型输入不能提供任意路径，也不能选择投递 Provider。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `true` | 注册 prompt section 和投递工具。 |
| `maxArtifactBytes` | `20000000` | 单个已验证产物读取的最大字节数。 |

## 产物集

一次完成的评审会在调用会话工作区写入按运行区分的报告、evidence JSON 和 manifest：

```text
arxiv-digests/<startDate>_<endDate>/<runId>/
  report.md
  evidence.json
  manifest.json
  delivery-receipt.json # after the first delivery attempt
```

工具扫描固定的 `arxiv-digests/<startDate>_<endDate>/<runId>/manifest.json` 布局，并要求 selector 三选一：run id、报告 SHA-256 或 evidence SHA-256。随后只使用选中 manifest 中的工作区相对路径，并要求这些路径与 manifest 所在运行目录精确一致。manifest、evidence JSON 和报告必须是绝对会话工作区内的普通文件且不是符号链接；三者的 hash 和日期请求必须一致，才会进入审批。产物缺失、过大、格式错误、selector 歧义、内容不匹配或越出工作区，都会在审批前失败。

## 投递与审批

工具在产物验证后才调用共享的 [`dsh-delivery` 服务](../../delivery/delivery/README.md)。该服务针对明确的收件人、主题和附件数量请求一次性审批，并且只有在结果为 `allowed-once` 后才调用 Provider。审批拒绝和 Provider 失败不会调用后续 Provider，也不会向模型暴露 Mail.app 诊断信息。

准备发送前应使用 `arxiv_digest_delivery_preview`。它会校验选中的产物对，并返回收件人、主题、附件 basename 与 hash、run id 和幂等 key，但绝不请求审批、调用 Provider，或创建／变更回执。`arxiv_digest_deliver` 会把每次尝试记录到选中产物旁的私有 `delivery-receipt.json`。成功结果只暴露选中的 run id、生成的投递 id、Provider transport、接受时间、收件人数、幂等 key 以及附件名称和 hash。结果不会返回报告正文、evidence 内容、账户详情、原生命令参数或绝对路径。模型可以请求一次投递，但外部副作用仍由审批服务和部署选定的 Provider 控制；这个 Consumer 不直接发送邮件，也不接受 Provider 专属输入。

## 模型体验

### 系统提示词

#### 模型会看到什么

插件增加一条指引：先 preview 投递，再只在用户明确要求发送已经完成的 digest 时使用 `arxiv_digest_deliver`。

##### arXiv digest 投递指引

```markdown
Use arxiv_digest_delivery_preview to show the verified run, recipients, subject, attachment hashes, and idempotency key without sending. Use arxiv_digest_deliver only after the user explicitly asks to send a completed arXiv digest. Supply exactly one selector (runId, reportSha256, or evidenceSha256), explicit recipients, a subject, and plain-text message. The tool attaches only the verified report/evidence pair selected from the current session workspace; delivery remains approval-gated.
```

#### Token 影响

插件启用期间，每个父请求会增加少量固定的 prompt section 成本。

#### KV Cache 影响

插件配置和文本不变时，该 section 保持前缀稳定。加载或释放插件可能使这一 section 的复用失效。

### 工具 schema 与结果

#### 模型会看到什么

生成的 [`arxiv_digest_delivery_preview` 和 `arxiv_digest_deliver` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-delivery) 接受一个 selector 字段（`runId`、`reportSha256` 或 `evidenceSha256` 三选一）、收件人和主题；delivery 还接受正文。两者均不包含附件路径参数。preview 返回无副作用的已验证身份；delivery 返回有界回执元数据、选中的 run id 以及附件名称和 hash；产物内容和回执记录仍保存在会话工作区中。

#### Token 影响

schema 增加固定的父请求前缀。每次成功调用只追加有界的 receipt 摘要，不随报告和 evidence 大小增长。

#### KV Cache 影响

插件配置不变时，schema 和工具名保持前缀稳定。工具结果追加在请求前缀之后。

## 已知限制与后续工作

- **手动前台执行** — 调用方会等待产物验证和投递；周期调度属于独立能力。
- **由 manifest 选择产物** — 只能附加当前会话工作区中一个已完成运行的产物集，且 selector 必须唯一确定该运行。
- **需要 Provider** — 部署必须组合一个可用 Provider，例如选择性启用的 macOS Mail.app Provider。
- **不确定后的回执核对** — `pending` 尝试或 Provider 阶段中断可能已经被接受，会阻止自动重试；操作员必须先核对。审批拒绝、Provider 尚未调用和明确的 Provider 失败可以重试。
