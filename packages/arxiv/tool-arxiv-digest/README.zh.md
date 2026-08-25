# @deepseek-ai/dsh-tool-arxiv-digest

中文 | [English](README.md)

该 Consumer 注册 `arxiv_digest_discover`、`arxiv_digest_source` 和 `arxiv_digest_verify_evidence`。检索要求包含端点的 UTC `startDate`/`endDate`，以及至少一个非空查询词或 arXiv 分类。源码获取和证据核查只接受裸 arXiv id 与可选版本。整套工具通过 `ctx.arxivDigest` 获取官方源码数据，通过 `ctx.web` 核查外部链接；它不选择任一提供方，也不接受任意证据 URL。

工具通过 `maxPapers` 限制模型可见的检索论文数。它以 `maxSourceFiles` 和 `maxSourceCharacters` 独立限制源码输出，同时为证据保留固定源码 URL 与 archive 指标。`maxEvidenceLinks` 在任何外部请求前限制唯一链接数。`timeoutMs` 协作式地应用于每种操作。提供方拥有网络与 archive 限制；该 Consumer 拥有模型输入、模型输出、外部 host allowlist 与核查范围。

证据核查会扫描已保留源码文本，只提取并归一化 host 恰为 `github.com`、`huggingface.co`、`gitcode.com` 或 `gitee.com` 的 HTTPS 链接，并保留首次引用每个 URL 的源码路径。它在顺序调用 `ctx.web.fetch()` 前拒绝凭据、非 HTTPS scheme、仿冒 host 和不在 allowlist 中的项目主页。结果报告响应元数据、结构化 web 失败、正文截断状态，以及针对 “coming soon” 或 “code will be released” 等常见措辞的确定性 `releasePendingLanguage` 信号。页面可访问只证明其在线，不证明代码、数据或权重已经实质发布。

每次单独调用 `arxiv_digest_verify_evidence` 都要求调用 agent 的 session 带有 `cwd`，并在 `arxiv-digest-verifications/<arxivId-or-legacy-id>/<verificationId>/evidence.json` 写入带版本的核查 evidence artifact。该 artifact 记录 id／版本请求、源码 URL 与 archive 指标、保留源码文件的路径和字节数、allowlist 外部核查结果及截断状态。结构化结果返回其路径和精确 SHA-256。它不会写入报告或 manifest，且不同于 review Consumer 的完整 digest evidence v2 artifact。

## 模型体验

### 检索、源码与证据工具

#### 模型会看到什么

插件加载后，模型会看到三个 schema 和一个稳定的 prompt section。`arxiv_digest_discover` 返回有上限的论文投影与实际执行的精确 `searchQuery` 值。`arxiv_digest_source` 返回有上限的 allowlist 文本投影、源码 URL、响应格式与 archive 指标。`arxiv_digest_verify_evidence` 返回带源码归属的外部链接、fetch 元数据和待发布措辞信号，不把抓取页面正文复制进结果。

#### Token 影响

三个工具 schema 与 prompt section 会增加固定请求前缀。每次执行会通过普通工具结果管线追加依赖数据的结果，其范围由 `maxPapers`、`maxSourceFiles`、`maxSourceCharacters` 或 `maxEvidenceLinks` 限制。

#### KV Cache 影响

插件配置不变时，schema 与 prompt 保持前缀稳定。工具结果追加在后续历史中，不会改变已经可复用的请求前缀。

## 已知限制与后续工作

- **封闭核查 host** — 自动核查只覆盖 GitHub、Hugging Face、GitCode 和 Gitee；任意项目主页需要单独且显式的 web 操作。
- **只判断在线状态，不分类发布质量** — P2.3 不会声称 HTTP 成功就证明存在实质性的代码仓库、数据集或权重发布。
- **仅有核查 evidence** — 单独工具不会写入 Markdown 报告或 manifest；完整 digest evidence 与报告由 review Consumer 负责。
- **没有投递可靠性或周度 scheduler** — P4.5 的 preview、幂等、回执和重试状态，以及 P4.6 的周度调度，仍是独立后续工作。
