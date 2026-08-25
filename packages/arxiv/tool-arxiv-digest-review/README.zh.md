# @deepseek-ai/dsh-tool-arxiv-digest-review

[English](README.md) | 中文

该 Consumer 注册 `arxiv_digest_review`，这是一个手动前台操作：先按日期范围检索，再启动一个固定 selector 子 agent 和每篇入选论文各自的 workflow 评审子 agent。调用方只能提供包含端点的 UTC 日期范围，以及至少一个非空查询词或 arXiv 分类。workflow script、结构化评审字段、子 agent 上限与协作式超时由部署拥有；模型输入不能替换脚本，也不能选择 workflow provider 或模型。

工具调用 `ctx.arxivDigest.discover()`，保留完整的实际查询 provenance，把完整的检索论文元数据交给固定的 selector 子 agent，再把 selector 按相关性排序后的有界子集交给 `ctx.workflowEngine`。每个子 agent 接收一篇论文，以及在源码文本有帮助时使用 `arxiv_digest_source`、在论文引用代码、数据、权重或其他发布页面时使用 `arxiv_digest_verify_evidence` 的指令。单个子 agent 失败会保留为 `failed` 评审项，不会让已完成的同级结果失败。workflow 级错误或取消会让工具失败，dispose 始终等待运行达到静止状态。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `true` | 注册 prompt section 与工具。 |
| `maxReviewPapers` | `8` | 每次调用最多选择的论文数和子 agent 数。 |
| `timeoutMs` | `600000` | 整个前台工具执行的协作式超时。 |
| `maxP5EvidenceLinks` | `20` | 每篇入选论文从直接源码和一跳受支持项目页链接中检查的最大数量。 |
| `xelatexCommand` | `xelatex` | 首选 TeX 渲染器可执行文件。 |
| `pandocCommand` | `pandoc` | 仅在 XeLaTeX 不可用时使用的 Markdown fallback 可执行文件。 |
| `renderTimeoutMs` | `120000` | 单个渲染器序列的查找、版本探测和渲染的最大时间。 |
| `renderGraceMs` | `5000` | 传给渲染子进程的 TERM 到 KILL 宽限时间。 |
| `renderOutputMaxBytes` | `65536` | 每个渲染器进程保留的 stdout/stderr 字节上限。 |
| `maxRenderedPdfBytes` | `50000000` | 接受的 PDF 最大字节数。 |

## Digest 产物

每次成功调用都会在调用会话工作区下创建按运行区分的产物集。日期范围和 run id 都是目录组成部分，因此重复的周度运行不会互相覆盖：

```text
arxiv-digests/<startDate>_<endDate>/<runId>/
  report.md
  report.tex
  report.pdf                 # present only after validated PDF rendering
  report.rendered.pdf        # non-official renderer staging file, if retained
  report.rendered.aux/.log   # XeLaTeX working files, if retained
  evidence.json
  quality-input.json
  figures/<paperId>/<figureId>.<extension>
  asset-index.json
  manifest.json
```

版本 3 evidence JSON 是规范的机器可读记录。它包含归一化请求、完整检索 query 与候选论文元数据、selector 状态、每个候选论文按顺序对齐且带摘要引用的 selector 结论、按相关性排序的入选 key、配置的评审上限及其状态、入选论文评审、从子工具真实结果观察到的权威源码／外部证据尝试、P5 evidence record、相互独立的 `code`、`data`、`weights` 和 `projectUrl` asset observation、implementation card 摘要、固定字段的 clarification candidate、extractor／prompt／renderer revision，以及 Markdown 精确字节的 SHA-256。保留的源码正文不会持久化；源码证据只保留 archive 相对路径和字节数。provider discovery 截断和 `reviewCapApplied` 是两个独立事实：后者表示原本可评审的候选超出 `maxReviewPapers`，而 selector 可以主动少选论文。

Markdown 报告是该 evidence 的确定性投影，并以 `## Selector` 区段列出每个候选的结论、引用和深度评审状态。单独调用 `arxiv_digest_verify_evidence` 会写入自己的核查 evidence artifact，不会在这个 digest 运行目录中增加文件。

完成的评审只有在观察到该论文对应的子工具尝试时，才能引用源码或外部证据。摘要引用不要求子工具调用。子 agent 不能通过在结构化评审中声称执行过工具来建立 provenance。

工具依次写入确定性的 Markdown 与 TeX 投影、evidence JSON、quality-input JSON、保留的视觉资源字节、asset-index JSON，最后写入 manifest JSON；manifest 是该运行的最终完成记录。`report.md` 与 `report.tex` 始终由同一份 evidence 和 asset index 生成。优先使用 XeLaTeX；只有 XeLaTeX 不可用时才尝试 Pandoc。渲染器先写入 staging PDF，只有进程在边界内完成、文件以 `%PDF-` 开头、末尾 1 KiB 内存在 `%%EOF` 且未超过配置的字节上限时，才写入正式 `report.pdf`。每次渲染尝试记录可用性、可执行文件路径、版本输出、输入/输出 hash、退出事实、有界诊断、超时/取消状态和 lossy-output 标记。失败或取消不会留下正式 PDF。Manifest V5 记录这些渲染事实以及所有持久化产物的 SHA-256。renderer staging 和 XeLaTeX 工作文件可能保留在运行目录中，但 manifest 不会命名它们，它们也绝不是正式报告。即使检索结果为空，也会写入文本产物和空 asset index。`quality-input.json` 是规范 evidence 面向未来质量 workflow 的稳定投影，不包含评分、阈值、权重或质量精选结论。

P5-B 为每篇入选论文保留官方 arXiv source archive hash、直接受支持链接，以及通过 `ctx.web` 发现的一跳受支持项目页观察；对不支持的 host、获取失败、截断、未找到页面和相互冲突的 release observation 保留原始状态，而不推断是否已发布。GitHub、GitCode 和 Gitee 页面会归类为仅 README 的 placeholder、substantive release 或 release-pending；Hugging Face 的 dataset 与 model/weights 页面分别保持为独立的 `data` 和 `weights` asset。一篇论文的 source retrieval 失败会为该论文记录四个 `unknown` asset，但不会阻止其余论文持久化。

P5-C 以确定性方式选择保留的 main TeX，跟随安全的 `\input` 与 `\include` 引用，记录 section 和 appendix locator，并为每篇入选论文生成一张 implementation card。它只归档来自官方 arXiv source archive 且已保留的 PDF、PNG、JPEG、EPS 和 SVG 字节；不会获取图像 URL。`asset-index.json` 为每个归档资源记录 run 相对路径、media type 和 SHA-256。引用的视觉资源缺失时标记为 `not-available`，不合成资源字节。保留的 TeX 没有 figure 引用时，工具生成明确标为“Evidence panel”的 SVG，而不是原论文图。单篇 source analysis 失败只记录该论文，不会丢弃其他论文的产物。

会话必须带有 `cwd`；文件系统解析失败、sandbox policy 拒绝或任一写入失败都会让工具失败。runId 由 UTC 生成时间和 UUID 组成，因此同一日期范围的重复运行会保留为不同产物。投递回执、preview 记录、幂等 key 和重试状态仍属于 P4.5 待实现范围。

`arxiv_digest_rerun_failed` 只接受 `runId`。它会校验归档 manifest、evidence、quality input 投影、报告字节、hash、日期范围、论文状态和 provenance，然后只针对初始运行中的失败论文启动子运行。它不会重新 discovery，也不会启动 selector。子运行生成新的 `runId`，记录 `parentRunId` 和带版本的 `paperKeys`，写入新的嵌套归档产物，并保持父运行字节不变。重跑运行本身不能再次作为重跑 parent。

## 渲染意图

待完成调用使用通用 search 卡片，以请求日期范围为标题，并把查询词／分类列表作为原始输入。完成结果只向模型暴露 Markdown 报告、TeX 报告、可选 PDF、evidence、quality input、asset index 和 manifest 路径、各自的 SHA-256、渲染状态、发现／选择／启动数量及截断警告。完整检索元数据、评审和观察保存在持久化产物中，不进入父模型历史。

## 模型体验

### 系统提示词

#### 模型会看到什么

插件注册范围内的每个父请求都会收到以下指引。作用域工具可见性可以隐藏 schema，但不会移除这个独立注册的 section。

##### arXiv digest 评审指引

```markdown
Use arxiv_digest_review when the user wants a bounded, evidence-aware review of papers discovered by inclusive UTC date range. Supply at least one non-empty search term or arXiv category; the tool owns complete discovery, LLM selection, fan-out, source inspection, evidence verification, and per-paper failure isolation. Preserve query provenance and report truncation.
```

#### Token 影响

插件启用时，每个父请求增加少量固定指引成本。

#### KV Cache 影响

插件作用域和指引文本不变时保持前缀稳定。插件启用或 dispose 可能使该 prompt section 的复用失效。

### 工具 schema 与结果

#### 模型会看到什么

工具可见时，生成的 [`arxiv_digest_review` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-arxiv-digest-review) 只接受日期、查询词和分类。结果包含产物路径、Markdown/TeX/PDF、evidence、quality input 与 asset index hash、渲染状态、数量及截断状态；模型后续只能通过另行授权的文件系统工具读取产物。

#### Token 影响

schema 会增加固定的父请求前缀。每次执行只追加不依赖论文摘要或评审长度的有界摘要；完整数据写入持久化产物。

#### KV Cache 影响

schema、可见性和工具名不变时保持前缀稳定。工具结果追加到后续历史中，不会改变已经可复用的父请求前缀。

### 逐篇子请求

#### 模型会看到什么

每篇入选论文都会启动一个独立的结构化模型请求，包含共享部署提示词与工具、固定评审 schema 和指令、请求主题，以及该论文的有界元数据与摘要。子 agent 可以调用另行注册的 arXiv 源码和证据工具；本包不会绕过它们的限制或 provider 策略。

#### Token 影响

最多运行 `maxReviewPapers` 个子请求。每个请求包含固定评审指令／schema 成本，以及依赖数据的系统提示词、论文摘要、工具调用和结构化响应 token。

#### KV Cache 影响

各子请求彼此独立。部署组装稳定时，共享系统提示词与工具 schema 前缀可以保持可复用；每篇论文的用户内容不同，并追加在该前缀之后。

## 已知限制与后续工作

- **仅支持手动前台执行** — 调用方会等待检索、全部子评审和产物写入完成；后台任务和周期调度属于后续独立能力。
- **PDF 依赖部署渲染器** — 本包不获取 arXiv PDF；只有部署提供 XeLaTeX，或在 XeLaTeX 不可用时提供 Pandoc，且输出通过格式检查时才生成本地报告 PDF。
- **没有投递** — 本包不操作邮件客户端，也不发送报告；preview、幂等 key、持久化 delivery receipt 和安全重试属于 delivery 的 P4.5 待实现范围。
- **workflow 选择有界** — 固定 selector 子 agent 会基于主题相关性对完整检索候选排序，并且可以少于 `maxReviewPapers` 篇；该上限仍限制评审子 agent 数量，selector 本身是额外的一个有界子 agent。
- **重跑按论文进行** — `arxiv_digest_rerun_failed` 只重跑带完整归档 provenance 的失败论文；delivery receipt、幂等 key、preview 和周期调度仍属于独立的待实现能力。
