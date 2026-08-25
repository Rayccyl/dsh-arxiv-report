# `@deepseek-ai/dsh-arxiv-digest-clarification`

[English](README.md) | 中文

该 package 拥有 arXiv digest 澄清功能的有限配置、持久化 case 状态、受限 Mail.app adapter 与结构化回复判读。opt-in scheduler reconciler 会把已持久化的 review 候选项导入 run-local `clarification.json`，为每个 case 发送一封固定模板邮件，确定性地关联回复，并在不修改 digest artifact 的前提下判读一封已持久化的回复。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `false` | 显式允许 scheduler reconciliation 固定模板 Mail.app 澄清。 |
| `recipient` | 未设置 | 启用时必填的固定收件人。 |
| `allowedReplySender` | 未设置 | 启用时用于确定性关联的唯一允许回复发件人。 |
| `interpretationAgent` | 未设置 | 启用时必填的现有 provider/model/maxTokens structured interpretation 路由。 |

启用配置必须同时满足：运行主机是 macOS、两个地址都是非空且符合当前 email-like 校验、判读路由的三个字段都存在。配置校验没有外部副作用，并报告稳定的诊断码。

## 持久化 case 状态

- 输入只来自已持久化的 `quality-input.json`；本 package 不重新分析论文，也不修改 quality artifact。
- `synchronizeClarificationCasesFromQualityInput()` 会为每个带支持证据缺口的 `runId + paperId + field` 标识严格创建一个 `queued` case。
- `clarification.json` 是已有 digest run 目录中的、带版本且经 parser 校验的文档。guarded create、synchronization 与 `updateClarificationFile()` 都会在预期的文件系统 observation race 后重新读取，再替换已观察的版本。
- case 使用随机 opaque UUID case ID 和相互独立的 128-bit 大写十六进制邮件 token。持久化 parser 会拒绝重复的 case ID、token、论文-字段标识，以及不符合生命周期的状态字段。

## Scheduler 集成

scheduler 在仍持有 completed run 的周度 lease 时对该 run 执行 reconciliation，随后按确定性的范围与 run ID 顺序扫描历史 completed scheduler job，并在各自 lease 下处理它们。一次 reconciliation 依次导入候选项、扫描 Inbox、把关联回复写成 `answered`、判读未处理的 answered reply、仅在 Inbox 成功扫描后让 `sent` case 过期，最后发送 `queued` case。Inbox 失败会记录 diagnostic，而不会让 `sent` case 过期。发送错误是终态 `error`；判读错误会保留 durable reply 和 `answered` 状态。不提供自动重试队列、迟到回复重开、报告 amendment 或质量结论。

## Mail.app adapter

- `ClarificationMailAppAdapter` 通过无 shell 的 native command runner 调用固定 AppleScript。收件人、主题、正文和允许的发件人都作为 argv 传入；动态内容不会插入 shell 文本或 AppleScript 源码。
- 主题包含随机的 `[DSH-CLARIFY:<token>]` 标记。正文使用固定的字段问题和有界的持久化 evidence summary。只有 Mail.app 接受命令后，queued case 才能变为 `sent`。
- Inbox 读取只传入配置的 `allowedReplySender`，并只保留 `subject`、`sender`、`date received`、`content` 和可选 message ID。关联必须同时满足精确发件人、token 标记和包含边界的 `sentAt`–`deadlineAt` 日期窗口；多封匹配邮件选择收到时间最早的一封。
- 发送成功不会创建 transport 或 thread ID。Inbox 失败会返回给 scheduler，并记录为 poll diagnostic；sent case 保持 `sent`。

## 模型判读

- `interpretClarificationReply()` 恰好启动一个既有 `workflowEngine` schema child。它只接受已处于 `answered` 的 case；模型可见 JSON 只含固定字段问题、支持字段、有界 evidence summary，以及唯一已持久化回复的发件人、主题、接收时间和正文。它不含论文标题、论文 ID、token、其他收件箱邮件、报告 artifact 或工具取得的证据。
- 固定 prompt 将回复字段标为不可信数据。它只要求判读用户声明，禁止 URL 验证、发邮件、浏览、工具使用和质量结论，并请求持久化的 `ClarificationInterpretation` schema。
- 回复正文上限为 32 KiB，evidence context 上限为 8 KiB，子进程启动前还会分别限制回复元数据。持久化的模型 value、summary 和 support excerpt 同样受字节上限约束。
- scheduler 用与配置的 `interpretationAgent` 完全一致的 provider、model 和 `maxTokens` 创建一个隔离 workflow parent；schema child 继承该输出上限，并获得 provider/model override。有效的 `unusable` 是语义判读结果。workflow、请求或 schema 失败会让 case 保持 `answered`、保留原始回复，并写入 `interpretationError`；它不会发邮件或产生质量结论。

若部署使用 SiliconFlow Qwen 小模型，可将现有 pi-ai adapter 组合为 OpenAI-compatible route，并将密钥保留在仓库之外：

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

`SILICONFLOW_API_KEY` 未设置时，focused test 会替换既有 workflow route，不能声称进行了 live provider smoke。设置未提交的 key 后，可在隔离、非生产 case 上验证已配置 route；本 package 不会验证用户提供的值或修改质量结论。

## Model Experience

普通 scheduler poll 无 model-facing 输入。一个 answered case 会产生一次有界、隔离的 structured-output request；模型只接收允许的回复上下文，并返回结构化用户声明。

#### KV Cache effect

scheduler integration 不产生 KV Cache effect。每封回复只使用一次隔离的 structured-output request；package 不保留模型对话或 cache。

## 已知限制与后续工作

- **没有本地 key 时不进行 live SiliconFlow smoke** — 设置未提交的 `SILICONFLOW_API_KEY` 才能针对部署验证配置的 provider route；测试使用 workflow fake，绝不发送邮件。
- **仅支持 macOS** — 启用配置在非 macOS 主机上会明确失败，而不是静默关闭。
- **不负责独立验证** — 用户提供的值在既有 evidence workflow 验证前都只是用户声明。
- **不重新打开或 amendment** — 迟到回复不会重新打开终态 case、重跑 review 或修改报告。
