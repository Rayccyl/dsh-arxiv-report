# arXiv 周度 Digest 插件：当前任务总览

> **状态：已完成。** 本插件已将原始月度 skill（`/Users/qypl/.hermes/profiles/eai_leader/skills/research/arxiv-monthly-digest/`）迁移为 DeepSeek Harness 中可定时运行的 arXiv **周度**研究 digest；周度研究产物与后台邮件澄清能力均已实现。本文仅保留系统目标、现状、维护边界和未来另行立项的事项。

## 1. 总目标

每次运行处理最近一个完整的 UTC 周一至周日，输出一份可复核的研究报告，而不是单纯的论文链接列表：

```text
周度论文发现
  → 筛选、分类与研究分析
  → 外部证据核查、源码深读与图片归档
  → report.md / report.tex / report.pdf
  → evidence.json / quality-input.json / asset-index.json / manifest.json
  → 对有限的资产证据缺口进行后台邮件澄清
  → （未来另行设计）基于已验证输入判断论文质量
```

重要信息必须能追溯到论文、公开来源，或被明确标为未知。模型推测、用户邮件中的说法和“未找到”都不能被写成已确认事实。

## 2. 当前产物与主要组件

每个周度 run 在下列目录中保存报告和研究资产：

```text
arxiv-digests/<startDate>_<endDate>/<runId>/
  report.md
  report.tex
  report.pdf                 # 仅在可用 renderer 成功时存在
  evidence.json
  quality-input.json
  asset-index.json
  clarification.json
  figures/
  source-analysis/
  manifest.json
```

| 位置 | 职责 |
|---|---|
| `packages/arxiv/tool-arxiv-digest-review/` | 周度 review、报告、证据、源码/图片资产、manifest 和质量输入的 owner。 |
| `packages/arxiv/arxiv-digest-scheduler/` | disabled-by-default 的周度调度、run lease，以及后台澄清 reconciliation。 |
| `packages/delivery/delivery/` | 普通报告投递；保留其在线人工审批语义。 |
| `packages/delivery/delivery-macos/` | Mail.app 的受控 macOS 外发实现；澄清能力复用安全的调用方式。 |
| `packages/workflow/workflow-worker-thread/` | 对已确定关联的邮件回复执行 schema 限制的小模型解释。 |

实现、排障或扩展前，应以当前代码和其 README/JSDoc 为准；本文不替代代码事实。

## 3. 已实现的后台邮件澄清能力

当已持久化的研究证据无法确认公开资产信息时，后台任务可向预配置的固定用户发送一次固定模板澄清邮件。它只支持下列字段：

```text
code | data | weights | projectUrl
```

每个 case 只对应一个 `paperId + field`。发送后的回复由确定性规则关联，再交给外接小模型解释为结构化的**用户声明**。用户提供的 URL 或事实仍须由后续证据流程独立验证；该能力本身不作论文质量判断。

核心运行语义：

- 仅在显式启用的、已登录 macOS 会话中通过 Mail.app 运行；它是 scheduler 的后台任务，不是实时问答。
- 每个 run 使用 `clarification.json` 保存 case；不引入邮箱数据库、IMAP cursor 或通用邮件服务。
- 每个 `runId + paperId + field` 至多自动创建并发送一次；状态为 `queued`、`sent`、`answered`、`unknown` 或 `error`。
- 只有在成功扫描 Inbox 后，已过 24 小时且没有有效回复的 `sent` case 才变为 `unknown`；扫描失败不会伪造超时。
- 回复归属必须同时满足允许的发件人、主题中的 `[DSH-CLARIFY:<token>]` 和时间窗口。模型不参与找信、归属、收件人选择或事实验证。
- 回复由小模型理解，不能靠脚本正则直接抽取自然语言结论。模型失败只记录解释诊断，不额外发送邮件，也不改变研究事实。

## 4. 维护与变更边界

后续维护不得在无新设计批准的情况下把该能力泛化为：

- SMTP、IMAP、POP3、OAuth、凭据集成，或 Linux/headless 邮件支持；
- 多账户、地址簿、附件、CC/BCC、草稿、邮件 UI 或通用邮箱/thread graph；
- 自动重试、多轮邮件、迟到回复自动重开、自动 amendment 或自动重跑报告；
- 通用 workflow suspend/resume，或 `ReportClaim` 与澄清 case 的绑定；
- 由邮件内容或模型直接判断论文是否高质量；
- 绕过 `packages/delivery/delivery/` 中普通报告投递的人工审批语义。

任何扩大范围的需求都应先单独形成产品和架构设计，再开始实现。

## 5. 未来工作（未开发）

唯一已知但**尚未立项实现**的后续方向是质量判断 workflow：它应消费经独立验证的 `quality-input.json`、证据和澄清结果，依据届时明确的规则产出质量判断。该 workflow 的规则、责任边界、输出、调度和是否影响报告均未定义；不得将其推断为当前插件已经具备的行为。

## 6. 后续修改的最低要求

涉及 packages、调度、持久化、邮件、子进程或 lifecycle 的改动，先阅读：

```text
docs/architecture.md
packages/AGENTS.md
docs/defensive-patterns.md
```

遵循仓库的 Cordis capability、lease/guarded 文件写入、README/JSDoc、双语文档、Agent Note 和窄范围测试要求。不要把 fake Mail.app、fixture 或 keyless snapshot 描述成真实外部环境验证；真实 Mail.app 或模型 smoke 未运行时，应明确记录为未验证环境项。
