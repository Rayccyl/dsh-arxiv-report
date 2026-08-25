# arXiv 能力系列

[English](README.md) | 中文

本组包含可选的 arXiv digest 能力系列。产品语义是周度，但公开工具使用包含端点的 UTC 日期范围，因此也能表达周度补回和重跑。它把带有限分页与日期切分、保留每次请求 provenance 的官方检索，有上限的官方源码检查，复用现有 web 能力的 allowlist 外部链接核查，为每篇入选论文启动一个结构化子 agent 的手动前台评审工作流，以及经过审批保护的已完成产物对投递组合起来。成功评审会在调用会话工作区中写入规范 evidence JSON 与确定性 Markdown 报告。可选的 [`arxiv-monthly-digest`](../bundle/arxiv-monthly-digest/README.md) 组合包会在 `dsh-base` 之后挂载本能力系列；scheduler 和嵌套 clarification 默认关闭，不检查 PDF，不自带投递 Provider，也绝不自动投递完整报告。

| 包 | 角色 |
|---|---|
| [`arxiv-digest/`](arxiv-digest/README.md) | Service Definition：`ctx.arxivDigest`、检索／源码词汇、提供方选择和错误代码 |
| [`arxiv-digest-local/`](arxiv-digest-local/README.md) | Service Provider：固定 origin 的官方 Atom 检索和 e-print/source 获取 |
| [`tool-arxiv-digest/`](tool-arxiv-digest/README.md) | Consumer：面向模型的检索、有上限源码与 allowlist 外部证据工具 |
| [`tool-arxiv-digest-review/`](tool-arxiv-digest-review/README.md) | Consumer：通过 workflow 能力执行有上限的手动评审，使用部署固定的脚本并隔离单篇论文失败 |
| [`tool-arxiv-digest-delivery/`](tool-arxiv-digest-delivery/README.md) | Consumer：通过审批保护的 delivery 能力投递已验证的产物对 |
| [`arxiv-digest-scheduler/`](arxiv-digest-scheduler/README.md) | Consumer：默认关闭、带持久化状态和跨进程 lease 的周度报告生成 |

## 已知限制与延后工作

- 检索通过有限分页和 UTC 日期切分，在配置预算内尽量获取请求候选集合；evidence 记录 query provenance 和提供方截断状态。
- selector 接收完整候选集合，为每个候选输出对齐的决策和 abstract citation，持久化 selected keys 与评审上限状态，然后才启动有上限的评审 fan-out。
- 源码获取只在内存中保留 allowlist 文本；不检查 PDF，也不落地解压目录树。
- 外部核查报告在线状态与待发布措辞，不判断代码仓库、数据集或权重发布是否实质可用；独立核查会写入独立 evidence artifact，不写 report 或 manifest。
- 产品语义是周度。可选 scheduler 目标是最近一个完整的 UTC 周，并持久化 job、lease 与 review artifact；它默认关闭。单独 opt-in 的 macOS clarification reconciler 可以在按范围 lease 下发送固定澄清邮件并判读有界回复，但绝不自动投递完整报告。delivery preview 只读；delivery 身份按 run、规范化收件人集合、主题和已验证附件 hash 幂等，每次尝试都有持久化回执和保守的重试处理。
- 该组合包会组合 delivery Service Definition、Consumer 以及默认关闭的周度 scheduler，但不自带投递 Provider。
