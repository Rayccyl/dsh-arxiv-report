# @deepseek-ai/dsh-arxiv-digest-local

[English](README.md) | 中文

该 Service Provider 针对固定官方端点注册一个匿名提供方：Atom 检索使用 `https://export.arxiv.org/api/query`，源码获取使用 `https://export.arxiv.org/e-print/<validated-id-and-version>`。检索将两端包含的 UTC `{ startDate, endDate }` 转为 `submittedDate:[YYYYMMDD0000 TO YYYYMMDD2359]`，为每个 query/category 对获取有界分页、切分结果过多的 UTC 日期范围、解析 Atom，并按 bare arXiv id 去重同时保留精确的分页 provenance。

## 配置

`requestTimeoutMs`、`requestIntervalMs`、`retryCount`、`retryBaseDelayMs`、`maxResponseBytes`、`maxResultsPerQuery`、`maxPagesPerQuery`、`maxRequestsPerDiscovery`、`maxResultsPerDiscovery`、`maxSourceCompressedBytes`、`maxSourceDecompressedBytes`、`maxSourceEntries`、`maxSourceEntryBytes`、`maxSourceRetainedTextBytes`、`maxSourceRetainedAssetBytes` 与 `userAgent` 是经过验证的部署设置。端点有意不可配置。提供方拒绝重定向、限制响应及解压字节、节流请求，并且只重试瞬态的 429/503 响应。

source retrieval 会保留 allowlist 文本，以及同一官方 e-print archive 中的 PDF、PNG、JPEG、EPS 和 SVG 视觉资源字节。`maxSourceRetainedAssetBytes` 是这些二进制字节的独立聚合上限，因此图片不会占用保留文本的额度。provider 只在内存中向调用方返回保留资源，不会自行写入磁盘；其他 archive entry 都不会保留。

`maxResultsPerQuery` 是单页大小.`maxPagesPerQuery` 约束一个 term/category/内部日期范围分段，`maxRequestsPerDiscovery` 统计整个检索操作中的逻辑分页请求，`maxResultsPerDiscovery` 在去重前统计原始 Atom 条目。重试不消耗请求预算。每个满页会记录 offset、请求大小、返回数和 `pageFull`；达到上限会以具体原因标记 `truncated`。分段达到页数上限时，提供方按 UTC 日历日期二分，直到可以继续或缩小至单日。bare arXiv id 是稳定去重键：显式版本取最高版本，版本相同时保留首次元数据，并按首次出现顺序合并每个匹配页的 provenance。

## Model Experience

通过 `dsh-tool-arxiv-digest` 间接提供；该包拥有每项模型可见的 schema、prompt 与结果。

#### KV Cache effect

提供方网络请求和解析不进入模型请求前缀。

## 已知限制与延后工作

- **不检查 PDF** — P2.2 只读取官方 e-print/source 响应。
- **检索始终受限** — 单个 UTC 日仍超出配置的页数、请求或原始结果上限时保持截断；evidence 会记录限制原因和已执行分页。
