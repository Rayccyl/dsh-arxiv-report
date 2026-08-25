# @deepseek-ai/dsh-arxiv-digest

[English](README.md) | 中文

`ArxivDigestRuntime`（`ctx.arxivDigest`）是只读 arXiv digest 检索与 e-print/source 获取的 Service Definition。它拥有请求／结果词汇、精确查询 provenance、提供方选择和 `ArxivDigestError`；提供方拥有 HTTP、Atom 解析和归档解码，工具包拥有模型 schema 与呈现。

## Service API

`registerProvider(provider)` 以稳定 id 注册提供方并返回 fiber-scoped disposer。`discover(request, signal?)` 与 `retrieveSource(request, signal?)` 都必须恰好有一个可用提供方，否则抛出 `ARXIV_PROVIDER_UNAVAILABLE` 或 `ARXIV_PROVIDER_AMBIGUOUS`。

检索请求为 `{ dateRange: { startDate, endDate }, queries, categories }`。日期使用 `YYYY-MM-DD`、UTC 且两端包含；至少需要一个非空查询词或分类。结果保留每条精确 `searchQuery`，以及找到每个去重 bare arXiv id 的每个 query/category 对。源码请求使用 bare 现代或旧式 `arxivId` 与可选正整数版本；结果记录固定源码 URL、获取时间、归档指标以及保留的文本文件。

## Model Experience

通过 `dsh-tool-arxiv-digest` 间接提供；该包拥有每项模型可见的 schema、prompt 与结果。

#### KV Cache effect

此 registry 不直接改变模型请求前缀。

## 已知限制与延后工作

- **没有产物或投递** — 持久化和投递 API 属于后续工作。
- **单提供方自动选择** — P2.2 只在恰好一个提供方可用时运行。
