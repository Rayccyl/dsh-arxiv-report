# arXiv 周度研究 Digest 插件（独立仓库）

从 DeepSeek Harness monorepo 抽取的 arXiv digest 插件闭包，形成独立可发布、可迭代的仓库。本仓库只含插件本体与其自有文档，不包含整个 dsh 平台。

## 这是什么

一套按 Cordis 能力接缝拆分的插件系列，为 **embodied AI / 任意 arXiv 研究主题**生成**每周可复核研究周报**，而非单纯论文链接列表。

产物（落在 `arxiv-digests/<startDate>_<endDate>/<runId>/`）：

```
report.md / report.tex / report.pdf（PDF 仅在有 renderer 时生成）
evidence.json / quality-input.json / asset-index.json / manifest.json
figures/ / source-analysis/ / clarification.json
```

## 仓库结构

```
packages/
  arxiv/
    arxiv-digest/                    Service Definition: ctx.arxivDigest
    arxiv-digest-local/              Service Provider: 官方 arXiv Atom 检索与源码获取
    arxiv-digest-clarification/      macOS Mail.app 澄清契约与判读
    arxiv-digest-scheduler/          默认关闭的周度调度 + 跨进程 lease
    tool-arxiv-digest/               模型可检索/源码/外部证据工具
    tool-arxiv-digest-review/        有界评审 workflow，逐篇论文结构化 child
    tool-arxiv-digest-delivery/      审批保护的产物投递
  delivery/
    delivery/                        审批保护的投递能力接缝（连带发布）
  bundle/
    arxiv-monthly-digest/            组合包（profile patch），用户安装入口
docs/
  subsystems/arxiv-digest.*          能力 seam 文档
patches/                             writeBytes 类型补丁（npm 形态用）
scripts/switch-deps.py              link ↔ npm 形态切换脚本
tsconfig.base.json                  自包含编译器配置
pnpm-workspace.yaml                 workspace + allowBuilds + (patchedDependencies)
Plan.md                             插件设计目标与现状
```

## 两种构建形态

本仓库支持两种依赖形态，由 `scripts/switch-deps.py` 一键切换：

### B 形态：link（默认，用于本地迭代）

平台依赖（`@deepseek-ai/dsh-*`、`cordis` 等）以 `link:` 指向本地的 `deepseek-harness` monorepo checkout。家族包之间用 `workspace:^`。

- **优点**：与官方同源，立即编译通过（含 monorepo HEAD 尚未发布的 API，如 `fs.writeBytes`）；9/9 包 build + 绝大多数 test 通过。
- **前提**：本机有 `deepseek-harness` checkout（默认 `../deepseek-harness`，可用 `--monorepo` 指定）。

```sh
python3 scripts/switch-deps.py link            # 切到 link 形态
pnpm install
pnpm -r run build                              # 9/9 通过
pnpm -r run test
```

### A 形态：npm（用于纯 npm 可安装 / 发布演示）

平台依赖用已发布的 npm 版本（`0.1.1-rc.2` 线），`writeBytes` 等尚未发布的 API 通过 `patches/` 下的 pnpm `patchedDependencies` 补齐类型声明。

- **优点**：纯 npm 可解析，`dsh plugin add github:you/repo` 或 `pnpm pack` 后无需 monorepo 即可安装。
- **注意**：patch 只补类型声明（让构建期 tsc 通过）；运行时插件用的是用户 dsh 提供的 `ctx.fs` 实例，用户 dsh 一旦发布含 `writeBytes` 的版本即可原生工作。

```sh
python3 scripts/switch-deps.py npm             # 切到 npm 形态
pnpm install                                   # 自动应用 writeBytes patch
pnpm -r run build                              # 9/9 通过
```

### 切换说明

- 脚本同时管理各包 `package.json` 的依赖形式与 `pnpm-workspace.yaml` 的 `patchedDependencies` 段（link 形态移除、npm 形态启用）。
- `peerDependencies` 始终用 npm 版本号声明兼容范围（pnpm 不接受 `link:` 作 peer），构建期由 `devDependencies` 的 link 或 npm 满足。
- 平台一旦发布 `writeBytes`，删除 `patches/` 和 `patchedDependencies` 段即可，npm 形态零迁移。

## 构建 / 测试

```sh
pnpm install
pnpm run build          # = pnpm -r run build
pnpm run typecheck      # = pnpm -r run typecheck
pnpm run test           # = pnpm -r run test
pnpm run check          # typecheck + test + build
```

## 作为 dsh 插件安装

```sh
dsh plugin --profile <name> add github:you/arxiv-digest-plugin
```

详见 dsh 的 [Package and install a plugin](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md) 文档。git 安装需要 `prepare` 脚本与用户的 `allowBuilds` 授权；如需免授权安装，用 `pnpm pack` 产出 tarball 后 `dsh plugin add ./xxx.tgz`。

## 维护边界

scheduler 与澄清能力默认关闭；delivery 需 Provider；PDF 渲染需可用 renderer。任何扩大范围的需求应先单独形成产品和架构设计。详见 `Plan.md`。
