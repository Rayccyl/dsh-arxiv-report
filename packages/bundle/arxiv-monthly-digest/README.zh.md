# `@deepseek-ai/dsh-arxiv-monthly-digest`

[English](README.md) | 中文

这是 [arXiv digest 能力系列](../../arxiv/README.md)的可选 profile patch 层。该包位于 dsh CLI 的安装闭包中，但随附的 `web` 和 `headless` profile 模板不会启用它。它插入 arXiv 与 delivery Service Definition、固定 origin 的本地提供方、直接检索／源码／证据工具、有界评审和投递 Consumer；它不是独立 profile，也不提供 base 工具、工作流、文件系统、sandbox policy、subagent 或 email Provider。

## 加入 profile

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-arxiv-monthly-digest
```

该层必须位于提供其 Consumer 所需服务的 [`@deepseek-ai/dsh-base`](../base/README.md) 之后。`dsh plugin` 会把安装的 bundle 追加到 profile 的有序 bundle 列表；手工维护 `dsh.profile.bundles` 时必须保持相同顺序。

bundle 按 package 声明的默认值挂载 arXiv packages，其中 `arxiv-digest-scheduler` 默认 `enabled: false`，嵌套 clarification 也默认关闭。后续 profile 或 launcher patch 可以按 row id 指向 `arxiv-digest-local`、`tool-arxiv-digest`、`tool-arxiv-digest-review`、`tool-arxiv-digest-delivery` 或 `arxiv-digest-scheduler`，替换其完整 `config`；patch config 不会深度合并。delivery Service Definition 已存在，但部署必须添加例如 `@deepseek-ai/dsh-delivery-mail-macos` 的 Provider，delivery 才能接受消息。

`arxiv-digest-local` 只从固定的官方 arXiv origin 检索和获取源码。`arxiv_digest_review` 仍然是手动触发的；显式启用并配置 workspace 以及 query 或 category 后，opt-in scheduler 可以为最近一个完整的 UTC 周运行同一套报告 workflow。启用嵌套的仅 macOS clarification 选项后，scheduler 还能同步持久化的资产证据缺口 case，为每个 queued case 发送一次固定澄清邮件，读取并关联回复，再用配置的小模型路由判读一封 durable reply。该 clarification effect 与报告 delivery 分离，绝不会调用 delivery Consumer 或 Provider。scheduler 状态保存在周度 artifact 旁的 `scheduler-job.json`、`scheduler.lock.json` 和 run-local `clarification.json`；普通 delivery 仍然经过 approval-gated。bundle 不获取 PDF、不自带 email Provider，也不会默认启用任一 scheduler effect。

## Model Experience

### 组合后的 tool schema 与 prompt

#### 模型可见内容

bundle 挂载 [`arxiv_digest_discover`、`arxiv_digest_source` 和 `arxiv_digest_verify_evidence` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest)、[`arxiv_digest_review schema`](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-review) 以及 [`arxiv_digest_delivery_preview` 和 `arxiv_digest_deliver schema`](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-delivery)，并组合三个 Consumer prompt section。preview 只读；delivery 仍 approval-gated，并在已验证 artifact pair 旁记录幂等 receipt。review 的完整研究数据保留在 artifact pair 中，返回给 parent model 的只有路径、完整性元数据、计数和截断状态。

#### Token effect

bundle 启用时，五个 tool schema 和三个 prompt section 会增加固定 request-prefix 成本。tool execution 会追加由各 Consumer 限定的、依赖数据的结果；review tool 只追加有界的 artifact 摘要。Scheduler reconciliation 由 deployment 负责，不增加 model-facing tool 或 prompt。

#### KV Cache effect

只要 bundle row 和 Consumer config 不变，组合后的 prefix 保持稳定。添加、删除或 patch bundle 可能使受影响的 prefix 失效；tool result 会在 history 后续追加。完成的 review 会在一个周度 run 目录下保存 `report.md`、`report.tex`、`quality-input.json`、`asset-index.json` 和 `manifest.json`。只有配置的 renderer 生成有效 PDF 后才会创建 `report.pdf`；不可用、失败、取消、超时或无效渲染不会留下正式 PDF，并通过 tool result 的 `renderStatus` 和 manifest 的 `render.status` 暴露。scheduler 使用同一套报告路径。Clarification 判读在隔离 parent 中运行，不增加 model-visible bundle prefix。

## 已知限制与后续工作

- scheduler 默认关闭，使用按范围划分的持久化跨进程 lease，并且只在 Cordis runtime 活跃时轮询；它不安装 cron。
- clarification 是 opt-in、仅 macOS 的能力，需要已登录的 Mail.app 会话和配置的判读路由；它可以发送固定澄清邮件，但绝不自动投递完整报告。
- delivery 需要显式组合 Provider，并保持 approval-gated。后续 patch 会替换目标 row 的完整 `config`，不会把字段与 bundle 默认值深度合并。
