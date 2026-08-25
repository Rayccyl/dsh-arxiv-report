# arXiv Digest

[English](arxiv-digest.md) | 中文

arXiv digest family 是一个可选的 [capability seam](../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md)，与 agent-loop 主干分离。官方 arXiv 访问拆分为 Service Definition（[dsh-arxiv-digest](../../packages/arxiv/arxiv-digest)，`ctx.arxivDigest`）、Service Provider（[dsh-arxiv-digest-local](../../packages/arxiv/arxiv-digest-local)，固定官方 origin 的 Atom API 与 e-print 获取）和 Consumer（[dsh-tool-arxiv-digest](../../packages/arxiv/tool-arxiv-digest)，检索、源码和外部证据工具）。[dsh-tool-arxiv-digest-review](../../packages/arxiv/tool-arxiv-digest-review) 是第二个 Consumer，它组合 `ctx.arxivDigest`、`ctx.workflowEngine`、`ctx.fs` 和 `ctx.sandboxPolicy`，提供有界手动评审与声明的会话工作区产物。Consumer 复用已有的网络、workflow 和文件系统提供方。

来源：[`packages/arxiv/arxiv-digest/src/types.ts`](../../packages/arxiv/arxiv-digest/src/types.ts)、[`packages/arxiv/tool-arxiv-digest-review/src/index.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/index.ts)、[`packages/arxiv/tool-arxiv-digest-review/src/artifact.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/artifact.ts), [`packages/arxiv/tool-arxiv-digest-review/src/manifest.ts`](../../packages/arxiv/tool-arxiv-digest-review/src/manifest.ts)

## 日期范围语义

公开请求包含 `YYYY-MM-DD` 格式的 `dateRange.startDate` 和 `dateRange.endDate`。两个日期都使用 UTC 并包含端点。本地提供方把它们精确映射为：

```text
submittedDate:[YYYYMMDD0000 TO YYYYMMDD2359]
```

例如，2026 年 7 月对应 `2026-07-01` 至 `2026-07-31`，会转换成 `submittedDate:[202607010000 TO 202607312359]`。公开接口刻意使用日期范围而不是月份选择器，因此部分周期请求、补跑和精确重跑都保持显式。

## 检索执行与 provenance

提供方只针对 `https://export.arxiv.org/api/query` 按 submitted date 降序执行每个 query／category 组合。它以稳定 offset 请求分页，并记录每条实际 API `searchQuery`、内部两端包含的 UTC 日期范围、offset、请求页大小、时间、返回数，以及该页是否填满请求大小。`maxPagesPerQuery` 约束一个 term/category/内部日期范围分段；`maxRequestsPerDiscovery` 统计整个操作中的逻辑分页请求；`maxResultsPerDiscovery` 在去重前统计原始 Atom 条目。重试不消耗请求预算。

分段达到页数上限时，提供方会二分 UTC 日期范围并独立执行所得范围；单个日期仍超限时会标记为截断。达到页数、请求或原始结果上限会记录精确的截断原因。规范 evidence JSON 保留这些原因和每条分页记录。论文按 bare arXiv id 去重：显式版本取最高版本，版本相同时保留首次元数据，并按首次出现顺序保留所有匹配分页 provenance。Atom 元数据会归一化为标题、摘要、作者、日期、分类、规范摘要 URL、可选 PDF URL 和版本。

提供方拒绝重定向，限制流式响应与解压字节，并应用可配置请求间隔、超时和针对 429／503 的有界重试。它只获取固定 origin 的 `https://export.arxiv.org/e-print/<validated-id-and-version>` 响应，在内存中完整解码 gzip／tar，拒绝路径穿越和不安全的非文件条目，并在压缩、解压、条目和保留文本上限内只保留 allowlist 文本。

外部核查仍然位于 arXiv 提供方之外。`arxiv_digest_verify_evidence` 获取一次保留源码，提取并归一化 host 恰为 `github.com`、`huggingface.co`、`gitcode.com` 或 `gitee.com` 的 HTTPS 引用，在网络 I/O 前限制唯一链接数，然后顺序调用已配置的 `ctx.web.fetch()` 提供方。它在 fetch 前拒绝凭据、非 HTTPS 链接、仿冒 host 和任意项目主页域名。结果保留首次引用的源码路径、最终 URL、HTTP 状态、正文类型、截断状态、结构化 web 失败，以及常见待发布措辞的确定性信号。页面可访问只作为在线证据，不会被分类为代码、数据集或权重已经实质发布。

## 评审编排

`arxiv_digest_review` 是手动前台操作。模型只提供包含端点的日期范围，以及至少一个非空查询词或分类。部署通过 workflow 组装固定 workflow 提供方与子模型；Consumer 固定 workflow 脚本和结构化评审 schema，`maxReviewPapers` 与 `timeoutMs` 则限制单次调用。工具把完整检索候选交给固定 selector 子 agent；它为每个候选按顺序返回带摘要引用的 include、exclude 或 uncertain 结论，并按主题相关性排序入选 key。只有这些入选 key 会进入深度评审。

固定脚本通过 `parallel()` 先启动一个 selector 子 agent，再为每篇入选论文启动一个结构化评审子 agent。每个子 agent 接收有界论文投影、共享主题，以及在源码检查有帮助时使用 `arxiv_digest_source`、在论文引用发布页面时使用 `arxiv_digest_verify_evidence` 的指令。失败或没有返回结构化输出的子 agent 会成为 `failed` 项，不会丢弃已完成的同级结果。workflow 级失败或取消会让父工具失败，dispose 会等待 workflow 运行达到完全停稳。

父级会观察权威的子级 `tools/result` 事件，收集源码与外部证据尝试。完成的评审只有在匹配的观察结果属于同一篇论文时，才能引用源码或外部证据；结构化子输出不能伪造 provenance。摘要引用不要求子工具调用。

## 运行产物

每次成功调用都会在调用会话 `cwd` 下创建 `arxiv-digests/<startDate>_<endDate>/<runId>/`。目录始终包含确定性的 `report.md`、`report.tex`、`evidence.json`、`quality-input.json`、`asset-index.json`、保留的视觉资源和 `manifest.json`；只有本地渲染通过验证后才包含 `report.pdf`。缺少 `cwd`、文件系统解析失败、sandbox policy 拒绝或任何产物写入失败都会让工具失败。同一日期范围的重复调用使用不同的 UTC 时间戳与 UUID run id。delivery 只会在投递尝试后写入私有 `delivery-receipt.json`；它不是 review artifact。

Evidence V3 是规范的机器可读记录。它保留归一化请求、实际执行的 query provenance、selector 结果、论文评审、观察到的源码和外部证据尝试、P5 evidence 与 asset observation、implementation card、澄清候选、revision 以及精确 Markdown SHA-256。`quality-input.json` 是未来质量 workflow 的稳定投影，不包含评分、阈值、权重或质量精选结论。`asset-index.json` 用路径、媒体类型、状态、locator 和 SHA-256 规范地标识保留的视觉字节。

Manifest V5 最后写入。它记录每个持久化产物的工作区相对路径和 hash，以及 PDF 渲染结果。归档、重跑和 delivery 验证会从 evidence 与 asset index 重新计算 Markdown 和 TeX。XeLaTeX 先接收 TeX 投影；只有 XeLaTeX 不可用时 Pandoc 才接收 Markdown。渲染器先写 staging 文件，只有进程在配置边界内完成且字节通过 `%PDF-` 和 `%%EOF` 检查时才存在正式 PDF。失败、取消、无效或不可用的渲染器不会创建正式 PDF。renderer staging 和 XeLaTeX 工作文件可能保留在运行目录中，但 manifest 不会命名它们，它们也绝不是正式报告。该 family 不获取 arXiv PDF。

`arxiv_digest_rerun_failed` 会校验初始运行，只为其中的失败论文创建子运行。子运行记录 `parentRunId` 和带版本的 `paperKeys`，跳过 discovery 与 selector，且绝不修改父运行产物。可选 scheduler 保持默认关闭和 report-only。它选择最近一个完整结束的 UTC 周一至周日，持久化 job state 与跨进程 lease，并把部署拥有的 renderer 配置传入 review；它绝不调用 delivery。

## Profile 组合包

[`@deepseek-ai/dsh-arxiv-monthly-digest`](../../packages/bundle/arxiv-monthly-digest/README.md) 是该能力系列的可选 profile patch 层。它位于 dsh CLI 的安装闭包中，但不在随附的 `web` 和 `headless` 模板内。可用以下命令把它添加到现有 profile：

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-arxiv-monthly-digest
```

该组合包层位于 `dsh-base` 之后，并按各包默认值插入六条 arXiv 与 delivery 配置行。后续 profile patch 可以按条目 id 定位并替换其完整 `config`；config 不做深度合并。该组合包不包含 delivery Provider。

## 模型体验

`arxiv_digest_discover` 要求日期范围以及至少一个非空查询词或分类，然后返回有上限的论文列表及实际执行的精确 clause。`arxiv_digest_review` 会先获取完整检索元数据，再由固定 workflow selector 生成结论并应用深度评审上限。`arxiv_digest_source` 暴露有上限的保留源码文本。`arxiv_digest_verify_evidence` 接受相同的 arXiv id／版本输入而不是外部 URL，返回不含抓取页面正文、带源码归属且有上限的核查元数据，并写入独立核查 evidence artifact。评审工具执行部署限制的 fan-out，并返回产物路径、完整性元数据、数量和 discovery 截断状态。`arxiv_digest_delivery_preview` 会校验选中的已完成产物对，但不请求审批或调用 Provider。`arxiv_digest_deliver` 会核对 manifest／evidence／报告的 hash，记录持久化尝试，并且只在审批通过时投递；它要求恰好一个可用的 delivery Provider。工具从不选择提供方或模型。检索或评审达到上限时，拆分日期范围或缩小查询词；证据链接达到上限时，将核查记录为不完整。
<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxarxivdigest--arxivdigestruntime"></a>

### `ctx.arxivDigest` — `ArxivDigestRuntime`

Date-range arXiv discovery service and provider registry.

```ts cordis-catalog
/**
 * Register one discovery provider and return a fiber-scoped remover.
 * @param provider - provider registered by its stable id.
 * @returns a remover scoped to the registering fiber.
 */
registerProvider(provider: ArxivDigestProvider): () => void

/**
 * Resolve the only usable provider and discover papers.
 * @param request - date range, terms, and category predicates.
 * @param signal - optional caller cancellation signal.
 * @returns normalized paper results with exact query provenance.
 */
async discover(request: ArxivDiscoveryRequest, signal?: AbortSignal): Promise<ArxivDiscoveryResult>

/**
 * Retrieve source text and retained visual assets through the sole usable provider.
 * @param request - bare arXiv id and optional e-print version.
 * @param signal - optional caller cancellation signal.
 * @returns bounded retained source files and retrieval provenance.
 */
async retrieveSource(request: ArxivSourceRequest, signal?: AbortSignal): Promise<ArxivSourceResult>
```

Source: [`packages/arxiv/arxiv-digest/src/index.ts:15`](../../packages/arxiv/arxiv-digest/src/index.ts)
<!-- END GENERATED cordis-surface -->
