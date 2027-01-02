---
description: NixOS 云容器运行期环境修复（Issue #971）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：无契约改动；admin-api 新增 NixOS 预制工作负载刷新迁移（028 不可变、029 协调编号、字节/值精确匹配、管理员定制跳过、已删除不恢复）；worker-nixos 镜像公开国内镜像默认值、三端一致 PATH、单用户 Nix 受控特权与托管 profile 版本切换清理、flake.lock 与本地 nixpkgs 固定、持久化 GC Root、禁用远端全局 Flake Registry、nix-ld 合并库目录与默认回退、入口空主目录包源配置；CI 先本地加载验证后推送；含实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist；含独立 API 集成测试 spec
type: Permanent
---

# NixOS 云容器运行期环境修复 - 实现方案

**功能名称**：NixOS 云容器运行期环境修复（Issue #971）
**关联 PRD**：[[../../product/draft/20270102-worker-nixos-runtime-fixes.md]]
**关联技术提案**：[[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]
**关联 Issue**：[Deliay/z-agent-gear#971](https://github.com/Deliay/z-agent-gear/issues/971)
**协同 Issue**：[Deliay/z-agent-gear#972](https://github.com/Deliay/z-agent-gear/issues/972)
**实现计划版本**：v1.1（返工修订：修复 API Spec 预设字段/断言错误、nix-ld `ld.so` 与多输出库物化、`WORKER_HOME` 可注入隔离；吸收 `sudo -H`、Chromium 可运行校验、锁文件严格模式与离线外部二进制编译建议）
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-worker-nixos-runtime-fixes`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（「NixOS 容器运行期环境契约（Issue #971 方案）」、核心不变量 #21）与 `01-聚合与实体.md`（CloudWorkload 不变量 Issue #971 方案）。本实现计划不新增/修改领域概念、聚合字段、状态机、权限或持久化结构；实现期仅做代码事实一致性核对，如发现不一致按 `common-rules.md`「代码 > 契约 > 领域模型文档」回写修正领域模型。

> 本计划是 [[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]（技术提案 v1.1，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约语义、默认源口径、设计取舍以技术提案 §2~§6 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-feat-worker-nixos-runtime-fixes-api-spec.md]]。
>
> **上游审核状态与待确认事项落点**：产品与技术方案审核通过、问题清单为空；4 项非阻断建议已在本文 §8.2 统一裁决——① `Dockerfile ENV PATH` 静态路径固化与三端同序（D1）；② 与 Issue #972 的迁移编号/脚本合入协同（D2/D3）；③ CI 验证拆为离线确定性门禁优先 + 网络依赖校验带超时与官方回退（D4/D10）；④ `nix profile list --json` 精确筛选与 `sudo -H env NIXPKGS_ALLOW_UNFREE=1` 透传（D5/D16）。
>
> **实现方案审核返工处理**：3 项阻断问题已修订——① API Spec 按 GraphQL 实际契约（无 `presetKey`、有 `containerKey`）改为按精确 `name` 定位并从 GraphQL 解析 `nixos-container` 依赖、DB `presetKey` 断言移入需 `MONGODB_URI` 子用例，拆分 API-NIX8/8B、修正回归路径与章节引用（§8.2 D18）；② nix-ld `nix-ld-libs` 使用 `pkgs.lib.getLib` 提取多输出库并用 `postBuild` 显式物化 `ld.so`，合并目录与 GC Root 明确保护（D8）；③ `WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"` 可注入，入口测试隔离 `$ZAG_WORKER_HOME`（D9）。5 项非阻断建议亦已吸收：`sudo -H`（D16）、Chromium `--version` 校验与 `playwright.sh` 双导出一致写入（D11）、默认构建 `--no-update-lock-file`（D15）、离线外部二进制 gcc 编译法（D17）、API-NIX7 前台 JWT 拒绝与精确错误文案。

## 1. 目标与范围

### 1.1 目标

按技术提案 §1.2 与 §10 验收标准拆解为可执行任务：

1. **公开国内镜像默认 + 可覆盖**：镜像构建参数、入口回退源、NixOS 预制脚本与 `playwright-nixos` 参数默认值全面去内网化；默认 `NPM_REGISTRY=https://registry.npmmirror.com/`、`NIX_SUBSTITUTERS` 清华 TUNA + `cache.nixos.org` 兜底、`NIXPKGS_URL` 官方 `nixos-25.05` channel 归档；支持构建参数、运行时环境变量与工作负载参数覆盖。
2. **空主目录包源生效**：入口在跳过 nvm 之前独立幂等写入 worker 用户级 `~/.npmrc` 并以 `npm_config_registry` / `pnpm_config_registry` / `NPM_REGISTRY` 透传给 worker 子进程；`agent-gear` 首次安装/周期升级与全部工作负载脚本一致使用当前配置源。
3. **单用户 Nix 受控特权与托管 profile**：`/nix/store`、`/nix/var/nix` 保持 root 属主，不引入 `nix-daemon`；全部 `nix eval` / `nix profile install` / `nix profile remove` 经受控 `sudo` 显式操作托管 profile `/nix/var/nix/profiles/zag-worker`；`nodejs-nixos` 切换前精确移除托管 profile 中已有 `nodejs_*` 条目，目标版本等于系统预装版本时回落系统版本，否则安装目标版本并硬校验 `node -v`；`dotnet-nixos` / `mongodb-nixos` / `playwright-nixos` 安装后硬校验且不再静默吞错。
4. **运行期 nixpkgs 固定与保护**：提交 `flake.lock`；构建期将 `nixpkgs` 映射到本地 store 路径写入 `/etc/nix/registry.json`，并为本地来源与 nix-ld 合并库目录建立持久化 GC Root；`/etc/nix/nix.conf` 禁用远端全局 Flake Registry（仅本地 registry）；`NIXPKGS_URL` 支持覆盖。
5. **三端一致 PATH 与 nix-ld 默认回退**：`Dockerfile ENV PATH`、`/etc/profile`、入口 `WORKER_PATH` 使用同一顺序，托管/用户 profile、`$HOME/.local/bin` 与 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`；nix-ld 运行库以 `pkgs.buildEnv` 物化为真实合并目录 `/run/current-system/sw/share/nix-ld/lib` 并纳入 GC Root，非登录终端清除 `NIX_LD*` 后可运行外部预编译二进制。
6. **存量安全刷新与协同**：迁移 028 保持不可变；新增刷新迁移（计划名 `029-nixos-runtime-refresh`，按 D3 与 #972 协调最终编号与 `playwright-nixos` 最终脚本），按脚本字节与 `playwright_download_host` 默认值精确匹配刷新，管理员定制告警跳过、已删除项不恢复；全新部署 `028 → 刷新迁移` 与存量升级结果一致；不改变 `CloudWorkload` schema 字段类型/索引与 GraphQL 契约。
7. **CI 门禁先验证后推送**：`build-worker-nixos-image.yml` 移除内网断言，改为公开默认/覆盖断言与运行期行为校验；构建并本地加载镜像 → 验证 → 通过后才登录并推送标签。
8. **文档与测试交付**：本实现方案 + 独立 API 集成测试 spec 同分支提交；领域模型仅核对不回改语义。

### 1.2 在范围

- **contract**：无契约变更；`contracts/cloud-host.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md` 均保持原样（无新增字段、错误码、事件或协议字段）。
- **backend（`servers/admin-api`）**：新增 NixOS 预制工作负载刷新迁移与单测、注册到 `src/index.ts` 迁移数组（028 之后）；`nodejs-nixos` / `dotnet-nixos` / `mongodb-nixos` / `playwright-nixos` 当前目标脚本与 `playwright-nixos` 默认下载源常量；结构化迁移日志。其余后端服务零生产代码改动。
- **frontend**：无生产代码改动；`admin-web` 参数默认值展示与 `agent-web` 工作负载展示均数据驱动，不硬编码 NixOS 脚本/默认下载源；回归测试确认无破坏。
- **infra**：`deploy/images/worker-nixos/` 镜像构建期与入口期全部改动（`Dockerfile`、`flake.nix`、新增 `flake.lock`、`entrypoint.sh`、`entrypoint.test.sh`、新增 `verify-image.sh`、`BUILD.md`）；`.github/workflows/build-worker-nixos-image.yml` 构建/验证/推送顺序与断言更新。
- **qa**：`deploy/images/worker-nixos/entrypoint.test.sh`（静态 + 入口 stub 单测）、`servers/admin-api/src/migrations/029-...test.ts`（迁移单测）、`tests/api/src/admin-api/nixos-runtime-refresh.test.ts`（新增 API 集成测试，按独立 spec 落地）、既有后端/管理端回归、镜像构建运行期校验。
- **文档**：本实现方案与独立 API 集成测试 spec；上游 PRD、技术提案与领域模型不修改语义（实现发现代码事实偏差时按规范回写）。

### 1.3 不在范围

- **其他前端/后端生产代码**：`servers/agent-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`apps/agent-web` 零生产代码改动。
- **Ubuntu 镜像与既有行为**：不修改 `deploy/images/worker/`、Ubuntu 预制工作负载、存量 Ubuntu 云容器行为与测试口径；不改 `deploy/images/archiver/`、`aspire/`、`deploy/k8s/`。
- **数据模型/契约/事件**：不修改 `CloudWorkload` schema 字段、类型、索引、GraphQL SDL、WS 事件、内部 REST 协议与错误码；不新增集合/索引/缓存键/Redis 失效链路。
- **权限架构**：不引入多用户 Nix / `nix-daemon`，不放宽 `/nix/store` 与 `/nix/var/nix` 系统属主，不新增凭据或密钥。
- **`agent-gear` 机制**：不预装 `agent-gear` 进镜像，不改变其运行期钉版安装与周期自升级机制。
- **Issue #972 能力补齐**：不实现 Github / Docker / Aspire 完整预制脚本能力补齐，不重复验收 #972；本计划只保证运行期基线、PATH 顺序兼容与 `playwright-nixos` 脚本/迁移协同。
- **前端 UI/E2E**：不新增页面/入口/交互；不新增 `tests/e2e` 用例（无 UI 变更；运行期行为由镜像验证脚本/CI 与既有回归覆盖）。
- **文档语义**：不修改上游已评审 PRD/提案语义；不修改历史迁移 028 及其既有单测。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 前置核对与 RED<br/>核对 main 最新迁移编号与 #972<br/>029 迁移单测 + entrypoint 单测先红"]
    P1["Phase 1 admin-api 刷新迁移<br/>029-nixos-runtime-refresh + 注册 index.ts<br/>脚本/参数精确匹配、定制跳过、缺失不重建"]
    P2["Phase 2 worker-nixos 构建期<br/>flake.nix + flake.lock + nix-ld 合并目录<br/>registry.json + GC Root + 禁用远端 registry + PATH"]
    P3["Phase 3 worker-nixos 入口期<br/>默认公开源 + 空主目录 ~/.npmrc<br/>npm/pnpm env 透传 + 三端 PATH 同序"]
    P4["Phase 4 CI 先验证后推送<br/>verify-image.sh + workflow load→verify→push"]
    P5["Phase 5 API 集成与回归收口<br/>tests/api 新增用例 + 既有回归<br/>全量单测/build/API spec 核对 + 上线单"]

    P0 --> P1
    P0 --> P2
    P2 --> P3
    P1 --> P5
    P3 --> P4
    P4 --> P5
```

- **Phase 0 前置核对（必须最先）**：以最新 `main` 为准核对 `servers/admin-api/src/migrations/` 最大编号与 `#972` 是否已合入/占用 `029` 或改动 `playwright-nixos`；本计划期 `origin/main`（`95e8ce9b`）最新为 `028`，无 `029` 刷新迁移，无已合入 NixOS 刷新脚本（F2）。先写 `029` 迁移单测与 `entrypoint.test.sh` 新增断言并确认 RED（当前实现应失败）。
- **Phase 1 与 Phase 2 可并行**：Phase 1（`admin-api` 数据刷新）只依赖迁移编号裁决与目标脚本文本；Phase 2（镜像构建期）只依赖 `deploy/images/worker-nixos/`。但两者目标脚本必须共享同一事实源（迁移脚本字符串与镜像能力约定），完成后交叉核对。
- **Phase 3 依赖 Phase 2**：入口默认公开源、`WORKER_PATH` 与镜像构建期产出（托管 profile 路径、nix-ld 位置、`/etc/nix` 配置）同源；单测先 RED。
- **Phase 4 依赖 Phase 2/3**：`verify-image.sh` 与 workflow 在镜像构建/入口完成后执行；先离线确定性断言，再网络依赖安装/版本切换断言（D4）。
- **Phase 5 依赖 Phase 1~4**：API 集成测试只依赖 `admin-api` 启动迁移与 GraphQL 输出，可先落地测试文件并以 RED 验证；最终在 Aspire 环境串行通过全部回归、完成上线单核对。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 约定：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 明确不改并给理由；迁移名称中的 `029` 按 §8.2 D3 协调后的最终编号替换。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md` | **零改动** | 不新增/修改 GraphQL 字段、输入类型、错误码、WebSocket 事件与内部 REST 协议；预制脚本与参数默认值属于 `cloudworkloads` 数据而非契约结构 | 提案 §3.1、§4.1；PRD 功能点 5/非功能兼容性 |
| `contracts/observability.md` | **零改动** | 沿用 `service`/`component`/`err` 字段与脱敏口径；迁移使用既有 pino logger，入口继续单行 JSON（`service=zag-worker`、`component=worker-entrypoint`） | 提案 §8.3；`common-rules.md` 可观测性规范 |
| 领域模型 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md` | **核对（语义不改）** | 提案已同步 NixOS 运行期契约与 CloudWorkload 刷新不变量；实现期核对代码事实与领域模型一致，若发现偏差以代码为准回写修正并同分支提交 | `common-rules.md` Domain Model Sync |

### 3.2 backend

| 子项目 | 结论 | 任务与精确文件 |
|---|---|---|
| `servers/admin-api` | **修改（唯一后端落点）** | 1) 新增 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.ts`：声明 `name = '029-nixos-runtime-refresh'`；导出/内置目标脚本常量（`nodejs-nixos` / `dotnet-nixos` / `mongodb-nixos` / `playwright-nixos`）与历史版本匹配常量；`run()` 按 `presetKey` 定位四条 `workloadKind='standard'` 预置项（缺失时仅按精确 `name` 回退且保护非标准/非预置项），仅当库内 `initScript` 字节等于已知历史版本时替换为目标版本；`playwright-nixos` 的 `paramSchema` 中 `playwright_download_host` 默认值仅当命中历史内置值集合时更新为 `https://registry.npmmirror.com/-/binary/playwright`；已是目标版本/默认值跳过；未知脚本或管理员自定义默认值→ `warn` 告警跳过不覆盖；查不到记录→跳过不重建；使用 `logger.child({ component: 'migration/029-nixos-runtime-refresh' })` 结构化日志，禁止 `console`。<br>2) 新增 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.test.ts`：覆盖刷新/幂等/自定义跳过/已删除不恢复/仅处理 4 条 NixOS 标准预置/不改 028。<br>3) 修改 `servers/admin-api/src/index.ts`：import 新迁移并在 `runMigrations([...])` 中注册于 `migration028ContainerWorkloadsAndNixos` 之后（顺序固定 `028 → 029`）。<br>4) **不改** `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts` 与 `028-container-workloads-and-nixos.test.ts`（历史迁移不可变）；**不改** `models/cloud-workload.ts`、`services/cloud-workload.ts`、`graphql/{schemas,resolvers}/cloud-workload.ts`（schema/字段/索引/CRUD 校验零变更）。 |
| `servers/agent-api` | **零改动** | 只读消费 `cloudworkloads` 脚本与参数，无硬编码 NixOS 脚本/默认源；创建/Harness/可见性/工作负载计划规则不变。回归既有单测与 API（`cloud-host-container-selection` 等）即可。 |
| `servers/controller-api` | **零改动** | 不涉及控制器注册/会话/ACP/`session:command`；无协议或缓存变化。 |
| `servers/cloud-controller` | **零改动** | 工作负载执行仍按 `cloudworkloads` 读取脚本并调度；`workload:run` 与 `workload:result` 语义不变；无 schema/索引/事件变更。回归既有单测。 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI、本地控制器、云容器连接协议或安装逻辑。 |

**目标脚本实现要点（供 Phase 1 编码引用，细节语义以提案 §3.4 为准）**：

- 四条脚本统一 `set -euo pipefail`，定位 `SUDO`（`command -v sudo`）、托管 profile 常量 `/nix/var/nix/profiles/zag-worker`、`NIX_BIN="$(command -v nix || echo nix)"`；所有触及 Nix store/DB 的 `nix eval` / `nix profile install` / `nix profile remove` 均经 `sudo -H`（以 root 的 `HOME=/root` 执行，避免在 `/home/worker` 下生成 root 属主 `.cache/nix` 并隔离用户 `~/.config/nix`）显式 `--profile /nix/var/nix/profiles/zag-worker` 执行；失败输出可定位错误到 stderr 并返回非零。
- `nodejs-nixos`：幂等锚点检查当前实际 `node -v`；目标主版本与当前不一致时，先 `sudo -H nix profile list --profile /nix/var/nix/profiles/zag-worker --json` 用 `jq` 精确筛选 `nodejs` 相关条目（仅匹配 `nodejs_<major>` 的条目 key/attrPath/originalUrl，禁止宽泛正则误删 `dotnet`/`mongodb`/`chromium`），逐条 `sudo -H nix profile remove --profile ... <精确条目名>`；若目标主版本等于系统默认预装版本（`/nix/var/nix/profiles/default/bin/node -v` 可解析且主版本一致，如 24），则不保留托管 Node.js 条目并回落系统版本；否则 `sudo -H nix profile install --profile ... "nixpkgs#nodejs_${VERSION}"`；随后 `hash -r`、`command -v node`、硬校验 `node -v` 主版本等于目标，不等于则非零；同步 `npm config set registry "$REGISTRY"` 与 `pnpm config set registry "$REGISTRY"`（`REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"`）；包管理器缺失时走当前镜像源安装（`npm install -g` / `pnpm add -g`）；保持参数 `version`（20/22/24，默认 24）与 `package_manager` 校验语义。
- `dotnet-nixos`：保留幂等锚点 `dotnet --list-sdks | grep -q '^10\.'`；缺失时 `sudo -H nix profile install --profile ... "${DOTNET_NIX_ATTR:-nixpkgs#dotnet-sdk_10}"`；`hash -r` 后 `dotnet --list-sdks` 硬校验 `10.`，失败非零。
- `mongodb-nixos`：保留幂等锚点 `mongod --version`；安装时 `sudo -H env NIXPKGS_ALLOW_UNFREE=1 "$NIX_BIN" --extra-experimental-features 'nix-command flakes' profile install --profile /nix/var/nix/profiles/zag-worker --impure "${MONGODB_NIX_ATTR:-nixpkgs#mongodb}"`（`sudo -H` + `env` 显式透传 unfree，不依赖全局放开或用户 HOME 配置）；`hash -r` 后 `mongod --version` 强制校验。
- `playwright-nixos`：`DOWNLOAD_HOST="${WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST:-${PLAYWRIGHT_DOWNLOAD_HOST:-https://registry.npmmirror.com/-/binary/playwright}}"`（参数/环境覆盖、当前镜像源默认）；`pnpm add -g playwright` 使用当前 `NPM_REGISTRY`；缺失 `chromium` 时 `sudo -H nix profile install --profile /nix/var/nix/profiles/zag-worker nixpkgs#chromium`（移除 `|| true`）；确定托管 profile 下 Chromium 可执行文件真实路径后，幂等写入/收敛 `/etc/profile.d/playwright.sh` 同时包含 `export PLAYWRIGHT_DOWNLOAD_HOST=...` 与 `export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=...` 两项（重复执行不重复/不丢失另一项），当前 shell 导出同名变量；硬校验 `[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]` 且 `"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version` 成功（失败非零），同时 `playwright --version` 校验；与 #972 合入时合并为同一最终脚本（D3）。
- `playwright_download_host` 参数默认值唯一常量 `https://registry.npmmirror.com/-/binary/playwright`；历史匹配集合包含 028 源码中已下架内网默认值（带/不带尾斜杠形态，以 028 常量原文为准）及基线曾出现的历史内置默认值（如 `https://npmmirror.com/mirrors/playwright`，按基线实际存在纳入）；管理员改成其他值不覆盖。

### 3.3 frontend

| 子项目 | 结论 | 核对内容与零改动理由 |
|---|---|---|
| `apps/admin-web` | **零改动** | 工作负载脚本/参数编辑弹窗数据来自 `adminCloudWorkloads`（GraphQL codegen 已含 `paramSchema`）；无 NixOS 脚本或 `playwright_download_host` 默认值硬编码（代码事实 F11）；参数默认值更新后自动展示公开国内镜像地址。不改 `WorkloadFormDialog.tsx` / `WorkloadTable.tsx` / GraphQL 生成物；回归既有 unit/browser 测试即可。 |
| `apps/agent-web` | **零改动** | 不直接展示或硬编码 NixOS 预制脚本/Playwright 下载源默认值；云容器创建/工作负载安装链路只消费既有 GraphQL，无字段变更；GraphQL codegen 无新增字段，生成物不变。回归既有 unit/browser 测试。 |

UI/UX 规范核对：本次无新增页面、布局、字号或交互；不涉及 `ui-ux-standards.md` 的视觉/响应式/溢出要求；工作负载执行日志中的镜像源与错误文案由脚本 stderr 透出，沿用既有执行记录展示。

### 3.4 infra

| 文件 | 改动 | 内容 |
|---|---|---|
| `deploy/images/worker-nixos/flake.nix` | 修改 | 保持 `nixpkgs` input 默认 `https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz`；新增 `packages.<system>.nix-ld-libs = pkgs.buildEnv { name = "zag-nix-ld-libs"; paths = map pkgs.lib.getLib [ pkgs.stdenv.cc.cc.lib pkgs.glibc pkgs.zlib pkgs.openssl pkgs.curl pkgs.libgcc pkgs.icu ]; pathsToLink = [ "/lib" ]; postBuild = ''ln -s ${pkgs.stdenv.cc.bintools.dynamicLinker} $out/lib/ld.so''; }`（必须用 `pkgs.lib.getLib` 提取 `openssl`/`curl` 等多输出包的库输出，避免遗漏 `libssl`/`libcrypto`/`libcurl`；通过 `postBuild` 在合并目录显式物化 `ld.so` 指向动态链接器，满足 nix-ld 2.0+ 默认回退查找 `/run/current-system/sw/share/nix-ld/lib/ld.so`）；`worker-env` 保留既有包集并补入 `pkgs.binutils`（供 `verify-image.sh` 的 `readelf -l` 检查解释器）；新增 `nixpkgsPath = nixpkgs.outPath`（或等价可 `nix eval --raw` 取得本地 store 路径的输出）供构建期写 registry 与 GC Root；保留 `nix-ld-env` 环境脚本。 |
| `deploy/images/worker-nixos/flake.lock` | 新增 | 提交 `nixos-25.05` 锁定结果（`nix flake lock` 生成），保证重复构建可复现；同时支持 `NIXPKGS_URL` 覆盖时以 `--override-input nixpkgs "$NIXPKGS_URL"` 解析。 |
| `deploy/images/worker-nixos/Dockerfile` | 修改 | 1) 默认构建参数去内网化：`NPM_REGISTRY=https://registry.npmmirror.com/`、`PNPM_VERSION=12.16.1`、`NIX_SUBSTITUTERS="https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org"`、`NIX_TRUSTED_PUBLIC_KEYS` 保持官方公钥、新增 `NIXPKGS_URL=https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz`；`ENV NPM_REGISTRY`、`PNPM_VERSION`、`PATH`（按 §8.2 D1 静态绝对路径顺序）。<br>2) 构建期：复制 `flake.nix`/`flake.lock`；默认 `NIXPKGS_URL` 路径使用 `--no-update-lock-file`（锁文件缺失/漂移时快速失败，不在构建容器内静默改写），`NIXPKGS_URL` 覆盖时以 `--override-input nixpkgs "$NIXPKGS_URL" --no-write-lock-file` 解析（D15）；解析 `nixpkgsPath` 得本地 store 路径；安装 `worker-env`（含 `nodejs_24`、`nix-ld`、`docker` 等）与构建 `nix-ld-libs`；生成 `/etc/nix/registry.json`（`version:2`，`flakes:[{from:{type:"indirect",id:"nixpkgs"},to:{type:"path",path:"<本地 store 路径>"}}]`）。<br>3) 在执行 `nix-collect-garbage -d` **之前** 创建持久化 GC Root 目录 `/nix/var/nix/gcroots/zag/`，分别链接 `/nix/var/nix/gcroots/zag/nixpkgs -> <本地 nixpkgs store 路径>` 与 `/nix/var/nix/gcroots/zag/nix-ld-libs -> <nix-ld-libs store 路径>`（`nix-ld-libs` 的 `lib/ld.so` 链接目标 `${pkgs.stdenv.cc.bintools.dynamicLinker}` 位于其引用闭包内，同样受保护）；随后 `nix-collect-garbage -d` 必须保留两者与 `ld.so` 目标。<br>4) nix-ld：将 `nix-ld-libs` 的 `lib` 合并目录物化为真实目录 `/run/current-system/sw/share/nix-ld/lib`（含 `/nix/store/...-zag-nix-ld-libs/lib/ld.so` 与全部合并共享库，区别于冒号列表 `NIX_LD_LIBRARY_PATH`；建议复制/逐文件链接实际文件并确保可读），保留 `/etc/profile.d/nix-ld.sh` 与 `/lib64/ld-linux-x86-64.so.2`（x86_64）/`/lib/ld-linux-aarch64.so.1`（aarch64）shim 入口；nix-ld 2.0+ 在进程无 `NIX_LD*` 时按固定约定回退到 `/run/current-system/sw/share/nix-ld/lib/ld.so` 与该库目录（D8）。<br>5) `/etc/nix/nix.conf`：最终运行期保留 `experimental-features = nix-command flakes`、`filter-syscalls = false`、`substituters = ${NIX_SUBSTITUTERS}`、`trusted-public-keys = ${NIX_TRUSTED_PUBLIC_KEYS}`、`fallback = true`、`connect-timeout = 5`，新增 `flake-registry = /etc/nix/registry.json`（仅本地，禁止访问远端全局注册表，D7）；构建期临时配置仍仅用 `cache.nixos.org`，最终步骤覆盖。<br>6) `/etc/profile` 与 `ENV PATH` 按 D1 同一顺序；保留 `/etc/npmrc` 写入当前 `NPM_REGISTRY` 兼容，但运行期契约不依赖它；保留 `ssh`/sudo/PAM/setuid、`/bin/bash`、`/usr/bin/env`、docker/dockerd 软链、预装 `pnpm@${PNPM_VERSION}`（构建期 `--registry=https://registry.npmjs.org/` 仅用于构建）。<br>7) 不预装 `agent-gear`（静态断言保留）。 |
| `deploy/images/worker-nixos/entrypoint.sh` | 修改 | 1) 默认值：`WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`（生产默认不变，测试/非标准布局可注入隔离，D9）、`NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"`、`NVM_INSTALL_URL="${NVM_INSTALL_URL:-https://gitee.com/mirrors/nvm/raw/master/install.sh}"`、`NVM_SOURCE="${NVM_SOURCE:-https://gitee.com/mirrors/nvm.git}"`、`NVM_NODEJS_ORG_MIRROR="${NVM_NODEJS_ORG_MIRROR:-https://npmmirror.com/mirrors/node}"`；保持可覆盖。<br>2) 新增 `bootstrap_npm_registry()`（在 `bootstrap_home` 之前独立执行，不因系统已有 node 而跳过）：以 `run_as_worker` 幂等写入/收敛 `$WORKER_HOME/.npmrc`（当前 `registry=$NPM_REGISTRY`，保留其他非 registry 用户配置、去除失效旧 registry 行、原子替换、umask 077），失败按 `bootstrap_fail "npm registry configuration failed ..."` 语义处理；不再依赖 `/etc/npmrc` 或 Nix store npm 配置；`run_as_worker` 注入 `HOME="$WORKER_HOME"` 使写入落到注入目录。<br>3) `run_as_worker` / `run_as_worker_exec` 透传 `NPM_REGISTRY`、`npm_config_registry="$NPM_REGISTRY"`、`pnpm_config_registry="$NPM_REGISTRY"`，确保 `agent-gear` 与全部子进程继承当前源。<br>4) `WORKER_PATH` 按 D1 统一顺序（nvm current bin → pnpm global bin → 托管 profile bin → `$WORKER_HOME/.nix-profile/bin` → `$WORKER_HOME/.local/state/nix/profile/bin` → `$WORKER_HOME/.local/bin` → `/run/wrappers/bin` → `/usr/local/sbin` → `/usr/local/bin` → `/nix/var/nix/profiles/default/bin` → 系统目录）；保留 `PNPM_HOME`、nvm/node pnpm 自举分支与 `NPM_REGISTRY` 配置调用（兼容），nvm 分支不再覆盖已写好的用户级配置。<br>5) `write_pnpm_profile` 继续幂等；保留保活、退出码 42、cgroup、周期自升级与单行 JSON 日志契约不变。 |
| `deploy/images/worker-nixos/entrypoint.test.sh` | 修改 | `setup_env()` 注入 `export ZAG_WORKER_HOME="$TEST_DIR/home"` 并创建隔离空目录（如 `mkdir -p "$ZAG_WORKER_HOME"`），所有 `.npmrc` 读写/清理仅作用于 `$ZAG_WORKER_HOME`，绝不触碰宿主 `/home/worker`（解决 CI `runner` 无 `/home/worker` 与本地 `worker` 污染宿主问题，D9）。更新新默认值断言（去内网断言的静态检查改为公开默认/覆盖断言）；新增 T-NIX 用例覆盖：空主目录/系统 node 已存在仍写 `$ZAG_WORKER_HOME/.npmrc` 与透传 `npm_config_registry`/`pnpm_config_registry`；旧 `.npmrc` 残留 registry 被重写为当前源；自定义 `NPM_REGISTRY` 覆盖；`WORKER_PATH` 严格顺序（含托管 profile 与 `/usr/local/bin` 先于默认 profile）；Dockerfile `/etc/profile` 与 `PATH` 静态顺序一致（三端一致）；Dockerfile 无内网域名默认值；保留既有 T-NIX-1~3（更新其中内网默认断言为公开默认断言）。 |
| `deploy/images/worker-nixos/verify-image.sh` | 新增 | 镜像内运行期验证脚本（由 `docker run` 管道/挂载执行，不烘焙进镜像），分节输出明确失败项并退出非零：静态默认/覆盖/dotnet/entrypoint 脚本检查、空 `/home/worker` 默认源生效、自定义源覆盖、受控 `sudo -H nix eval --offline` 本地 registry 命中、GC Root 保护、`nix-collect-garbage -d` 后来源与 nix-ld 合并库仍在（显式断言 `/run/current-system/sw/share/nix-ld/lib/ld.so` 与 `libssl`/`libcurl`/`libz`/`libstdc++` 存在可读）、Node 20/22/24 往返切换（`sudo -H`）、`/usr/local/bin` 与托管 profile 优先级、非登录清空 `NIX_LD*` 运行外部预编译二进制（D17：镜像内用预装 `gcc` 与 `NIX_DONT_SET_RPATH=1`、`-Wl,--dynamic-linker=/lib64/ld-linux-x86-64.so.2`（aarch64 用 `/lib/ld-linux-aarch64.so.1`）链接 `-L /run/current-system/sw/share/nix-ld/lib -lz` 离线编译最小测试 ELF，`readelf -l` 断言解释器命中该路径，再 `env -i` 清除 `NIX_LD*` 执行）、`docker`/`pnpm`/`node`/`gh`/`git` 基础工具与 `agent-gear` 未预装断言。 |
| `deploy/images/worker-nixos/BUILD.md` | 修改 | 更新构建参数表（公开默认值 + `NIXPKGS_URL`）、构建/本地验证命令（含 `verify-image.sh`）、空主目录/覆盖源/受控 Nix/版本切换/GC Root/nix-ld 自验步骤；移除已下架内网源默认说明。 |
| `.github/workflows/build-worker-nixos-image.yml` | 修改 | 1) 保持 `workflow_dispatch` 与 `push` 触发器；运行 `entrypoint.test.sh`；<br>2) 构建步骤拆为「构建并本地加载」：`docker/build-push-action` 设置 `load: true`、`push: false`、保留 tags（本地 tag），不再同时 push；<br>3) 新增 `Verify image` 在本地镜像上执行 `verify-image.sh`（离线确定性门禁优先，网络依赖门禁带超时与重试，D4）；同时执行原有基础工具/空主目录静态检查并移除内网域名断言，改为公开默认/覆盖断言；<br>4) 仅在 Verify 成功后执行 `docker/login-action` 与 `docker push`（标签 `worker-nixos:${{ github.sha }}`、`worker-nixos:latest`）；任一步失败不登录/不推送。 |

### 3.5 qa

| 文件/套件 | 改动 | 内容 |
|---|---|---|
| `deploy/images/worker-nixos/entrypoint.test.sh` | 修改（同上） | 入口静态/单测；TDD RED 先行。 |
| `servers/admin-api/src/migrations/029-nixos-runtime-refresh.test.ts` | 新增 | 迁移单测：存量 4 条旧脚本刷新为目标版本；Playwright 默认参数刷新；二次/重复执行幂等；管理员修改脚本/默认参数告警跳过且不覆盖；已删除项不重建；非 NixOS/Ubuntu/自定义/Harness 不受影响；028 既有测试保持通过；028→029 新部署结果与存量升级字节一致；`admin_migrations` 账本由 runner 集成覆盖（如需要）。 |
| `tests/api/src/admin-api/nixos-runtime-refresh.test.ts` | 新增 | 按独立 API spec 实现 `API-NIX1~NIX9`（fresh 部署 GraphQL/DB 一致性、脚本与参数默认值断言、管理员编辑回读、无内网域名、账本与幂等、两阶段存量升级夹具）。 |
| `tests/api/src/admin-api/cloud-workload.test.ts` | 可选最小对齐 | 若既有 `T-IA` 全局预设计数断言（`toHaveLength(10)`）因 028 已播种 NixOS 预设而失败（F13），仅将其最小更新为按名称/NixOS 预设字段断言（不改业务语义），避免阻塞全量 API 回归；不为本需求新增无关断言。 |
| `servers/admin-api` 单测 | 回归 | `pnpm test` 全量（含 028 不变、`no-console` 守卫、runner 单测）。 |
| `tests/api` 回归 | 回归 | `pnpm --dir tests/api test` 串行（不并行 `tests/e2e`）；既有 admin-api 工作负载/可见性/云容器套件与新增 `nixos-runtime-refresh`。 |
| 镜像构建门禁 | 新增/回归 | `build-worker-nixos-image.yml` 先加载→`verify-image.sh`→推送；本地 `docker build` + `verify-image.sh` 可复现；Ubuntu `entrypoint.test.sh` 零回归（仅运行确认不改文件）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

| 顺序 | RED（先写失败测试） | GREEN（最小实现） | 重构 |
|---|---|---|---|
| 1 | `029-nixos-runtime-refresh.test.ts`：存量旧脚本/旧默认值刷新、幂等、管理员定制跳过、已删除不恢复 | 新增迁移文件与常量并注册 `index.ts` | 抽取历史匹配常量/更新函数，保持 028 零改动 |
| 2 | `entrypoint.test.sh` 新断言（`setup_env` 注入隔离 `ZAG_WORKER_HOME="$TEST_DIR/home"`）：默认公开源、空/旧主目录写/重写 `$ZAG_WORKER_HOME/.npmrc`、env 透传、覆盖源、三端 PATH 顺序 | 更新 `entrypoint.sh`：`WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`、默认值、`bootstrap_npm_registry`、env 透传、`WORKER_PATH` | 保持函数职责单一（`bootstrap_npm_registry` / `bootstrap_home` / `ensure_pnpm` 独立） |
| 3 | `entrypoint.test.sh` 静态断言：Dockerfile 公开默认参数、无内网默认、`/etc/profile` 与 `ENV PATH` 同序 | 更新 `Dockerfile` 构建参数/`ENV PATH`/`/etc/profile` 与入口一致 | 统一静态 PATH 常量文本/文档 |
| 4 | `entrypoint.test.sh`/静态断言：flake.lock、registry.json、GC Root、nix-ld 合并目录、`flake-registry` 本地、脚本受控 `sudo` 与精确删除 | 更新 `flake.nix`/新增 `flake.lock`/`Dockerfile` | 抽取验证脚本 `verify-image.sh`，避免 workflow 内联膨胀 |
| 5 | `verify-image.sh` 在本地镜像上按检查项失败（先验证其能抓回归），再修正镜像 | 镜像构建与 workflow 顺序调整 | 拆分离线确定性检查与网络依赖检查，输出可定位失败项 |
| 6 | `tests/api/src/admin-api/nixos-runtime-refresh.test.ts`（先跑应失败或待迁移刷新通过） | 完成迁移注册并启动 Aspire 后通过 | 复用 `helpers.ts` 管理员登录/Mongo 连接，测试 helper 收敛于同文件或就近 support |

> 规则：一次只推进一个可观察行为；每个 RED 必须真实失败（禁止先写实现再补测试）；任一重构前后运行对应测试；禁止删除断言换取假绿；测试进程隔离宿主 env（`tests/api` 串行、入口单测使用隔离 stub/TEST_DIR）。

### 4.2 DDD 落点与领域模型同步

- **限界上下文**：`40-云资源与Harness`（CloudWorkload 聚合数据刷新与运行期环境契约）。本需求不新增聚合/实体/值对象、不改变状态机/权限/对外契约；增量是既有 `CloudWorkload` 预置项的脚本文本与参数默认值数据收敛，以及部署层（NixOS Worker 镜像/入口）运行期环境契约实现。
- **聚合与不变量**：`CloudWorkload`（写方 `admin-api`）不变量——预制脚本/参数刷新只对历史内置版本精确匹配执行，管理员定制保持、已删除不恢复、028 不可变、重复执行幂等；执行记录 `cloudworkloadlogs` 保存脚本快照不回溯。领域模型事实已由提案同步至 `docs/knowledges/domain/40-云资源与Harness/`。
- **代码分层落点**：`admin-api` 迁移属于数据/基础设施迁移（`src/migrations/`），不侵入 `services/cloud-workload.ts` 领域校验与 GraphQL resolver；不新增仓储/领域服务；镜像与入口属于部署基础设施（`deploy/images/worker-nixos/`）。运行期环境契约通过脚本与镜像构建断言守护，不引入新的应用层代码或跨上下文事件。
- **领域模型同步核对（实现期）**：核对 `40-云资源与Harness/00-上下文概览.md` 的 NixOS 运行期契约、核心不变量 #21 与 `01-聚合与实体.md` 的 CloudWorkload 不变量；如实现细节（如最终迁移编号、PATH 列表、registry 配置）与文档描述存在偏差且属于可验证事实，按 `common-rules.md` 以代码为准回写领域模型并同分支提交（若仅编号按 #972 协调顺延，同步更新文档中的暂记编号）。

## 5. 测试矩阵

| 编号 | 层级/落点 | 验证行为 | 预期 |
|---|---|---|---|
| T-MIG29-1 | admin-api 单测 `029-...test.ts` | 存量 4 条 NixOS 旧脚本（028 内置原文）运行迁移后变为目标版本；`playwright_download_host` 默认值更新为公开镜像 | 4 条 `initScript` 字节等于目标常量；默认值为 `https://registry.npmmirror.com/-/binary/playwright`；`name`/`presetKey`/`dependsOnWorkloadIds`/schema 结构不变 |
| T-MIG29-2 | 同上 | 重复执行迁移 / 已是目标版本 | 无写入、无错误、无重复记录、结果稳定 |
| T-MIG29-3 | 同上 | 管理员改写某条脚本、或把 Playwright 默认值改为自定义地址，再执行迁移 | 该字段保持管理员值；输出 `warn` 结构化日志（含 `presetKey`/`workloadId`）；其他未定制项照常刷新 |
| T-MIG29-4 | 同上 | 删除某条预置项、或仅存在非 NixOS/Ubuntu/自定义/Harness/容器项 | 已删除项不重建；无关项脚本与参数完全不变；数量不变 |
| T-MIG29-5 | 同上 | 全新部署路径：028 先播种后执行 029 | 最终 4 条脚本与默认值与存量升级路径字节一致；028 原文件/测试未修改 |
| T-NIX-1 | 入口单测 `entrypoint.test.sh` | Dockerfile/flake/entrypoint 静态默认值 | 包含 `https://registry.npmmirror.com/`、TUNA + `cache.nixos.org`；不包含已下架内网域名默认值；保留预装工具、不预装 `agent-gear`；`flake.lock` 存在 |
| T-NIX-2 | 入口单测（隔离 `ZAG_WORKER_HOME="$TEST_DIR/home"`） | 空主目录 + 系统预装 node 命中跳过 nvm | 仍写 `$ZAG_WORKER_HOME/.npmrc` 含当前 `NPM_REGISTRY`（不触碰宿主 `/home/worker`）；`setpriv_env` 含 `NPM_REGISTRY`、`npm_config_registry`、`pnpm_config_registry`；未触发 curl/npm install pnpm |
| T-NIX-3 | 入口单测（隔离 `ZAG_WORKER_HOME`） | 旧 `$ZAG_WORKER_HOME/.npmrc` 含失效内网 registry；传入自定义 `NPM_REGISTRY` | 配置被幂等重写为当前值（不残留旧 registry 行、保留无关配置）；子进程源为覆盖值；失败走 `bootstrap_fail` 语义；宿主 `/home/worker/.npmrc` 不被读写 |
| T-NIX-4 | 入口单测 | 三端 PATH 顺序 | `WORKER_PATH`、Dockerfile `ENV PATH`、`/etc/profile` 的静态顺序一致：nvm → pnpm → `zag-worker/bin` → 用户 profiles → `.local/bin` → wrappers → `/usr/local/sbin` → `/usr/local/bin` → default profile → 系统目录 |
| T-NIX-5 | 入口单测 | 单行 JSON 日志、agent-gear 安装/自升级、退出码 42 既有行为 | 保持通过（既有 T-NIX-2/3 更新默认源 stub 后回归） |
| T-SCRIPT-1 | 迁移单测/静态断言 | `nodejs-nixos` 脚本 | 受控 `sudo -H nix profile ...`、先 `nix profile list --json` + `jq` 精确移除 `nodejs` 条目、目标=系统版本回落、安装后 `node -v` 硬校验、默认 registry 公开、包管理器路径保留 |
| T-SCRIPT-2 | 同上 | `dotnet-nixos` / `mongodb-nixos` | 受控 `sudo -H` 安装到托管 profile；dotnet `10.` 硬校验；mongodb 保留 `--impure` 且 `sudo -H env NIXPKGS_ALLOW_UNFREE=1` 透传，`mongod --version` 硬校验 |
| T-SCRIPT-3 | 同上 | `playwright-nixos` | 默认下载源公开镜像且支持参数/环境覆盖；`pnpm add -g playwright`；受控 `sudo -H` 安装 chromium 且无 `|| true`；`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向托管 profile 可执行文件并硬校验可执行且 `--version` 成功；`/etc/profile.d/playwright.sh` 同时幂等包含两个导出；`playwright --version` |
| T-IMG-STATIC | 镜像 CI `verify-image.sh`（离线） | `/etc/nix/nix.conf` 默认 TUNA + `cache.nixos.org`、`flake-registry=/etc/nix/registry.json`、`/etc/nix/registry.json` 指向存在本地 store、GC Root 链接（`nixpkgs`、`nix-ld-libs`）存在、`/run/current-system/sw/share/nix-ld/lib/ld.so` 及 `libssl`/`libcurl`/`libz`/`libstdc++` 存在可读、`/lib64` 或 `/lib` shim 存在、`/etc/profile.d/nix-ld.sh` 存在、`/etc/npmrc` 默认公开源、PATH 三端一致 | 全部通过；不含已下架内网地址 |
| T-IMG-EMPTYHOME | 镜像 CI（离线/本地） | 空 `/home/worker` tmpfs 启动入口 bootstrap | 默认 `~/.npmrc` 与 `npm_config_registry`/`pnpm_config_registry` 为公开国内源；自定义 `NPM_REGISTRY` 覆盖生效；`NIX_SUBSTITUTERS` 覆盖写入 `/etc/nix/nix.conf`（通过 build-arg 验证或覆盖构建） |
| T-IMG-NIX | 镜像 CI（离线优先） | `su - worker -c "sudo -H nix eval --offline --raw nixpkgs#lib.version"` / `sudo -H nix flake metadata nixpkgs --json` | 解析到本地 store 路径、不访问远端 registry；以 root `HOME=/root` 读取 `/etc/nix` 配置，不写 `/home/worker/.cache/nix`；worker 直接 store 操作不作为契约（受控 sudo 路径通过） |
| T-IMG-GC | 镜像 CI | 容器内 `nix-collect-garbage -d` 后检查 GC Root 来源与 nix-ld 合并库目录 | `nixpkgs`、`nix-ld-libs` 路径仍存在、可解析；`ld.so` 与 `libssl`/`libcurl`/`libz`/`libstdc++` 等关键库文件完整可读 |
| T-IMG-SWITCH | 镜像 CI（网络依赖，带超时/官方回退） | 以受控 `sudo -H` 方式按 `nodejs-nixos` 同等清理/安装步骤 24→20→22→24 往返 | 每次 `command -v node` 与 `node -v` 主版本等于目标；无同名文件冲突；无关 profile 包（如预装/已装 dotnet/mongodb/chromium 条目）不被误删 |
| T-IMG-I18N | 镜像 CI（离线） | 镜像内 `gcc` + `NIX_DONT_SET_RPATH=1` + `-Wl,--dynamic-linker=/lib64/ld-linux-x86-64.so.2`（aarch64 `/lib/ld-linux-aarch64.so.1`）+ `-L /run/current-system/sw/share/nix-ld/lib -lz` 编译最小 ELF，`readelf -l` 确认解释器路径；非登录终端 `env -i PATH=<ENV PATH> HOME=/home/worker` 清空 `NIX_LD*` 执行该二进制；检查 PATH 顺序 `command -v` | 编译与运行均成功（依赖合并库 `libz` 与默认回退 `ld.so`）；托管 profile 与 `/usr/local/bin` 优先于 `/nix/var/nix/profiles/default/bin` |
| T-IMG-BASE | 镜像 CI（离线） | `id worker`、`sudo id` root、`node -v` 24、`pnpm -v` 12.16.1、`docker`/`dockerd`/`buildx`/`git`/`gh`、`agent-gear` 未预装 | 与既有基线一致，Ubuntu 无关 |
| T-CI | workflow 审阅/运行 | 构建 `load: true, push: false` → `verify-image.sh` 成功后才 `docker login` + push | 验证失败时镜像不进入 registry；日志含验证失败项 |
| T-API-NIX1~9 | `tests/api/src/admin-api/nixos-runtime-refresh.test.ts` | 见独立 API spec §4（含 API-NIX8 无 DB 与 API-NIX8B 需 `MONGODB_URI` 拆分、API-NIX7 前台 JWT 拒绝） | 全部通过；GraphQL 契约/权限/可见性零回归 |
| T-REG | 全量回归 | admin-api 单测（含 028 与 no-console）、agent-api/cloud-controller 相关单测、`tests/api` 串行、`entrypoint.test.sh`（Ubuntu 与 NixOS） | 全绿；Ubuntu 镜像文件零 diff |
| T-FRONT | 前端回归 | `apps/admin-web`、`apps/agent-web` 现有 unit/browser/`build`/`graphql:check` | 零回归（无源码改动） |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

- **无集合字段类型、索引与结构变更**。仅更新 `cloudworkloads` 中 4 条 NixOS 预置标准工作负载的数据：
  - `initScript`：按历史版本字节精确匹配替换为目标脚本；
  - `playwright-nixos.paramSchema` 中 `key='playwright_download_host'` 的 `defaultValue`：按历史内置值精确匹配替换为 `https://registry.npmmirror.com/-/binary/playwright`；
  - `name`/`presetKey`/`dependsOnWorkloadIds`/`isPreset`/`workloadKind`/`visibility`/`visibleTenantIds` 及 `paramSchema` 其他字段/顺序/类型不变。
- `admin_migrations` 新增一条执行记录（`name='029-nixos-runtime-refresh'`，最终编号按 D3）；`cloudhosts`/`cloudcontainers`/`cloudworkloadlogs` 无结构或历史数据修改（执行日志仍保存执行时脚本快照）。
- 不新增/修改索引：`cloudworkloads` 既有索引（`name` unique、`presetKey` partial unique、依赖索引、`workloadKind`、`harnessKey`/`containerKey` partial unique、visibility）保持；不调用 `syncIndexes`/`createIndex`。

### 6.2 迁移执行顺序

1. 全新部署：`001...028`（028 不可变，播种 7 条 NixOS 预设含当前旧脚本与旧 Playwright 默认值）→ `029-nixos-runtime-refresh`（同一次启动 `runMigrations([...])` 中紧随 028 执行，刷新 4 条目标脚本与 1 个参数默认值）。最终结果与存量升级字节一致。
2. 存量升级：已执行 `028` 的库仅运行未执行的 `029`；仅刷新字节/值匹配历史版本的预置项；管理员定制项跳过并告警；已删除项跳过不重建；`028` 账本与文件不动。
3. 迁移失败/重试语义：沿用 runner（获取锁 → 读账本 → 逐条执行 → 失败只记录 error 不阻断启动 → 下次启动按未完成重试）；`029` 内部每条更新幂等，部分失败后重跑收敛且不重复写入已更新项。
4. 与 #972 的编号/条目协同：合并前核对 `main` 最新迁移编号与 #972 补丁；若 `029` 已被占用则顺延至下一个空闲编号（不改历史编号），同步更新 `index.ts`、单测、API spec/本计划/领域模型中的迁移名；若 #972 也刷新 `playwright-nixos`，两边合并为同一最终脚本与单次刷新条目，禁止各自写入冲突脚本或互相恢复旧版本（D3）。
5. 回滚数据时若恢复了旧脚本，需要同时清理 `admin_migrations` 中 `029-...` 执行记录，才能在重新部署新 `admin-api` 时再次触发刷新（见 §7.2）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前核对与门禁**
   - 确认主分支包含本计划、独立 API spec、`029` 迁移与单测、`deploy/images/worker-nixos` 改动、workflow 改动；核对 `028` 零 diff、Ubuntu 镜像目录零 diff、契约与前端生产源码零 diff。
   - 核对最新 `main` 迁移最大编号与 #972 协同（D3），确认 `029` 唯一且 `playwright-nixos` 最终脚本唯一。
   - 本地/CI：`bash deploy/images/worker-nixos/entrypoint.test.sh`、`bash deploy/images/worker/entrypoint.test.sh`（Ubuntu 零回归）、`pnpm --dir servers/admin-api test`、`pnpm --dir servers/admin-api run build`、`tests/api` 串行（Aspire）；镜像 workflow 先本地加载验证通过。
   - 备份上线前 `cloudworkloads` 中 `presetKey in ['nodejs-nixos','dotnet-nixos','mongodb-nixos','playwright-nixos']` 文档（建议仅备份 `initScript` 与 `paramSchema`）及 `admin_migrations` 中相关记录，用于回滚。
2. **发布 NixOS Worker 镜像**：触发/等待 `build-worker-nixos-image.yml`，确认 Verify 步骤全部通过后才登录并推送 `worker-nixos:<sha>` 与 `latest`；验证失败则阻断，不推送。若部署需要多架构，确保对应构建环境产出同标签 digest 且验证通过。
3. **发布 `admin-api`**：部署包含 `029` 迁移的 `admin-api`；观察启动日志出现 `migration/029-nixos-runtime-refresh` 的 `migration completed`，核对 `admin_migrations` 账本新增记录；确认 4 条脚本与 Playwright 默认值已刷新、管理员定制项保持并出现 `warn` 跳过记录、已删除项未重建。按需更新 `nixos-container` 镜像引用（若数据库 `containerImage` 非 `latest`，由管理员通过既有后台更新为已验证镜像地址）。
4. **发布其余服务**：`agent-api` / `cloud-controller` / `controller-api` / 前端零改动，无需发布；如有统一发布流水线则按既有编排带过并确认无额外 diff。
5. **发布后验证**：
   - 管理后台 GraphQL/界面查看 4 条 NixOS 预制脚本与 Playwright 参数默认值；重置默认值展示公开国内镜像；自定义参数可覆盖。
   - 以测试租户创建 `nixos-container` 云容器（空云存储/空 `/home/worker`），确认 `agent-gear` 从公开国内源安装回连；检查入口日志 `bootstrap_npm_registry` 成功。
   - 在容器内依次执行/验证 `nodejs-nixos`（20/22/24 往返）、`dotnet-nixos`、`mongodb-nixos`、`playwright-nixos`，检查版本硬校验、Chromium 可执行路径与 `playwright --version`；非登录终端 `kubectl exec` 清空 `NIX_LD*` 验证外部预编译二进制与 PATH 顺序；确认 Nix 求值/安装不访问远端全局 registry。
   - 运行既有 Ubuntu 云容器/工作负载回归抽检（确认无变化）。

### 7.2 回滚方案

- **镜像回滚**：将 `worker-nixos:latest` / `nixos-container.containerImage` 切回上一已验证镜像 digest；旧镜像与新脚本不兼容（新脚本依赖受控托管 profile/新 PATH），因此回滚镜像前必须同步恢复数据库脚本（见下）。Ubuntu 镜像不受影响，可单独回退。
- **数据/迁移回滚**：用发布前备份恢复 4 条 `cloudworkloads` 的 `initScript` 与 `paramSchema`（保留管理员在发布后新做的定制时需人工比对，不覆盖发布后管理员新编辑）；若回退 `admin-api` 代码并恢复旧脚本，删除 `admin_migrations` 中对应 `029-...` 记录，使后续重新部署可再次执行刷新。若只回退 `admin-api` 代码但保留新镜像与新脚本，旧 `admin-api` 服务仍可读取数据且不会反向覆盖脚本，可不回滚数据；但需接受 `029` 账本已存在、新版本重发不会重跑迁移。
- **迁移逻辑缺陷回滚**：若 `029` 误刷/误覆盖，立即通过备份恢复受影响文档并修复代码/新增补偿迁移（历史 028 与 029 不就地改写已执行记录；若尚未执行可按需移除未执行账本重试）；管理员定制项理论上不会被覆盖，若发现被覆盖需人工恢复并记录告警证据。
- **回滚验证**：恢复后核对 GraphQL `adminCloudWorkloads` 脚本/默认值、`cloudworkloads` 文档与备份一致；测试租户创建旧脚本可用的 `nixos-container`（或暂时隐藏 NixOS 入口）确认不影响 Ubuntu 与既有云容器；记录回滚原因与恢复数据清单。

### 7.3 监控告警

- **CI/发布门禁**：`build-worker-nixos-image.yml` 任一 `entrypoint.test.sh` 或 `verify-image.sh` 失败即红并阻断推送，报告输出具体失败项；关注镜像构建时长与网络依赖检查超时（D4）。
- **入口日志**：容器 stdout 单行 JSON（`service=zag-worker`、`component=worker-entrypoint`）记录 `bootstrap_npm_registry` 成功/失败、`bootstrap_home` 节点检测、pnpm 安装、`agent-gear` 安装/自升级与 `VERSION_MISMATCH`；关注连续 `bootstrap_home failed`/`npm registry configuration failed`/`agent-gear update failed` 日志。
- **工作负载执行日志**：`cloudworkloadlogs` 中 NixOS 预制工作负载 `failed`/`timeout` 比例上升、stderr 出现权限拒绝/`node -v` 校验失败/`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 不存在或 `--version` 失败/`profile ... conflict` 等模式告警；关注受控 `sudo -H nix` 失败。
- **迁移日志**：`admin-api` 结构化日志 `component=migration/029-nixos-runtime-refresh`：`updated` 计数、`customized-skip` 告警（预期存在管理员定制时出现）、`missing-skip`、`migration completed`/`migration failed`；启动后持续 `migration failed` 需人工介入，迁移重试不阻断启动但要追踪。
- **运行时资源/网络**：观察 Nix substitute 下载失败率（TUNA 优先、`cache.nixos.org` 回退）与 `connect-timeout` 错误；监控镜像源被覆盖为自定义地址时的连通性；不输出凭据/敏感信息。

### 7.4 环境变量清单

| 名称 | 阶段 | 默认值 | 覆盖方式/说明 |
|---|---|---|---|
| `NPM_REGISTRY` | 镜像构建/容器运行期 | `https://registry.npmmirror.com/` | `docker build --build-arg NPM_REGISTRY=...` 写入 `ENV`/`/etc/npmrc`；运行期 `docker run -e NPM_REGISTRY=...` / K8s env 覆盖；入口写入 `~/.npmrc` 并导出 `npm_config_registry`/`pnpm_config_registry`；工作负载脚本优先读运行时值 |
| `PNPM_VERSION` | 镜像构建/运行期 | `12.16.1` | build-arg 固定系统预装 pnpm；运行期 env 与入口保持一致（既有） |
| `NIX_SUBSTITUTERS` | 镜像构建期（写入运行期 `/etc/nix/nix.conf`） | `https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org` | `docker build --build-arg NIX_SUBSTITUTERS="..."`；不新增运行时 env（如需部署覆盖通过重构建/配置镜像） |
| `NIX_TRUSTED_PUBLIC_KEYS` | 镜像构建期 | `cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=` | build-arg 可扩展 |
| `NIXPKGS_URL` | 镜像构建期 | `https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz` | build-arg 可覆盖为公开国内镜像/自定义 channel 归档；覆盖时 `--override-input nixpkgs "$NIXPKGS_URL"` 并重新生成 registry/GC Root |
| `NVM_INSTALL_URL` / `NVM_SOURCE` / `NVM_NODEJS_ORG_MIRROR` | 容器运行期（nvm 回退分支） | `https://gitee.com/mirrors/nvm/raw/master/install.sh` / `https://gitee.com/mirrors/nvm.git` / `https://npmmirror.com/mirrors/node` | 运行期 env 可覆盖（既有变量语义不变） |
| `ZAG_WORKER_HOME` | 入口脚本运行期（测试/非标准布局注入） | `/home/worker`（生产默认） | 入口 `WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`；`entrypoint.test.sh` 注入 `$TEST_DIR/home` 隔离 `.npmrc`/PATH 断言；生产不设置，保持 `/home/worker` 与 PVC 挂载路径 |
| `NODE_VERSION` / `WORKLOAD_PARAM_VERSION` | 容器运行期/工作负载参数 | `24` / 参数 `version` 选项 20/22/24 默认 `24` | 既有覆盖方式不变 |
| `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` / `PLAYWRIGHT_DOWNLOAD_HOST` | 工作负载运行期 | `https://registry.npmmirror.com/-/binary/playwright`（参数默认与脚本回退） | 工作负载参数/运行时环境变量覆盖；`playwright-nixos` 默认参数已刷新，管理员自定义值不被迁移覆盖 |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | 工作负载运行期 | 由 `playwright-nixos` 写入托管 profile 下 Chromium 可执行文件绝对路径 | 与 `PLAYWRIGHT_DOWNLOAD_HOST` 一并幂等写入 `/etc/profile.d/playwright.sh` 并导出；用于 Playwright 运行、`--version` 校验与硬校验 |
| `NIXPKGS_ALLOW_UNFREE` | `mongodb-nixos` 脚本受控调用 | `1`（仅命令级 `sudo -H env` 传入，不全局导出） | `sudo -H env NIXPKGS_ALLOW_UNFREE=1 ... --impure`；不写入全局 shell env |
| `NIX_LD` / `NIX_LD_LIBRARY_PATH` | 容器运行期 | 由 `/etc/profile.d/nix-ld.sh` 导出（既有保留） | 非登录默认回退不依赖其存在；入口继续透传登录值（既有） |
| `NIX_LD_SHIM`（内部构建期） | 镜像构建期 | `pkgs.nix-ld` 的 `libexec/nix-ld` 路径 | 仅构建期使用；`/lib64` 或 `/lib` shim 入口固定链接 |
| `DEFAULT_UBUNTU_WORKER_IMAGE` / `DEFAULT_NIXOS_WORKER_IMAGE` | admin-api 迁移 028（既有，不改） | 既有默认值/环境覆盖 | 本次不新增/不修改 |
| 新增业务环境变量 | — | **无** | 不新增 API/服务/前端 env/Secret/端口；仅新增构建期 `NIXPKGS_URL` 与运行期沿用既有变量 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对

| 编号 | 事实 | 证据/位置 | 对实现的影响 |
|---|---|---|---|
| F1 | 迁移 028 已播种 7 条 NixOS 预制标准工作负载，脚本仍使用 `nix profile install`（无 sudo/托管 profile）、内网默认 `NPM_REGISTRY`/Playwright 代理；028 测试仅校验播种/依赖/幂等，未断言脚本文本 | `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts:93-231,272-340`；`028-....test.ts` | 028 不可变；新迁移 029 独立刷新目标脚本；原测试保持 |
| F2 | 当前 `origin/main`（`95e8ce9b`）迁移目录最新为 `028-container-workloads-and-nixos`，无 `029`；无已合入 NixOS 刷新脚本迁移；#972 尚未产生迁移/脚本改动 | `servers/admin-api/src/migrations/` 列表与 `git log origin/main`；本计划期核对 | 暂定 `029-nixos-runtime-refresh`；编码前按 D2/D3 再核对 |
| F3 | 迁移注册集中在 `admin-api/src/index.ts` 的 `runMigrations([...])` 数组，当前以 `migration028ContainerWorkloadsAndNixos` 结尾；runner 按 `name` 账本跳过已执行，单条失败仅 warn/error 不阻断 | `servers/admin-api/src/index.ts:45-80,189-222`；`migrations/runner.ts:46-74` | 新迁移 import + 追加数组末尾；保持 028 在前 |
| F4 | 入口 `bootstrap_home()` 在检测到系统 `node` 可执行时立即 `return 0`，当前仅 nvm 安装分支内执行 `npm config set registry`；`run_as_worker`/`run_as_worker_exec` 未传 `npm_config_registry`/`pnpm_config_registry` | `deploy/images/worker-nixos/entrypoint.sh:63-81,133-185` | 必须新增独立 `bootstrap_npm_registry()` 在 node 检测之前/之外调用，并扩展 env 透传 |
| F5 | 入口默认源为已下架内网 Git/Nexus 地址；`entrypoint.test.sh` 断言 Dockerfile 内网 Nix 源并用 stub 返回内网 pnpm registry | `entrypoint.sh:19-24`；`entrypoint.test.sh:76,112-113` | 默认值与断言全面改为公开国内源并覆盖测试 |
| F6 | `WORKER_PATH` 顺序为 nvm → pnpm → `.local/bin` → wrappers → default profile → `/usr/local/sbin` → `/usr/local/bin` → 系统目录，缺托管 profile、`$HOME/.nix-profile/bin`、`$HOME/.local/state/nix/profile/bin`，且 default profile 先于 `/usr/local/bin`；Dockerfile `ENV PATH` 与 `/etc/profile` 同样不含用户/托管路径且 default profile 靠前 | `entrypoint.sh:41`；`Dockerfile:24,124-131` | 三端统一按 D1 顺序重写 |
| F7 | `Dockerfile` 无 `flake.lock`、无 `NIXPKGS_URL`、`nix profile install`/`nix build` 使用 `--no-write-lock-file`、无 `/etc/nix/registry.json`、无 GC Root 创建、`/etc/nix/nix.conf` 未设置 `flake-registry`；nix-ld 仅 `writeText nix-ld.env` 与 `/etc/profile.d/nix-ld.sh`，无 buildEnv 合并库目录物化 | `deploy/images/worker-nixos/Dockerfile:35-56,139-148`；`flake.nix:1-100`；`ls deploy/images/worker-nixos` 无 `flake.lock` | 按 infra 任务补齐构建期固定/保护/回退 |
| F8 | 入口加载 `/etc/profile.d/nix-ld.sh` 并透传 `NIX_LD`/`NIX_LD_LIBRARY_PATH`；Dockerfile `/lib64`/`/lib` 链接到 `pkgs.nix-ld` shim | `entrypoint.sh:34-38,69,79`；`Dockerfile:44-56` | 保留兼容；新增合并库目录/默认回退后验证清空环境变量仍可运行 |
| F9 | 当前 workflow 构建与推送在同一 `build-push-action`（`load: true` 同时 `push: true`），先登录再构建，Verify 在推送之后；Verify 含内网 Nexus 断言 | `.github/workflows/build-worker-nixos-image.yml:30-74` | 拆为 load→verify→login→push，移除内网断言 |
| F10 | 入口测试脚本 stubs 使用 `node`/`pnpm`/`npm`/`curl`/`agent-gear` 与 `setpriv` 捕获环境；可扩展 stub 覆盖 `.npmrc` 写入与 env 透传 | `deploy/images/worker-nixos/entrypoint.test.sh:19-104` | 入口单测沿用既有 stub 风格扩展 |
| F11 | `apps/admin-web` 与 `apps/agent-web` 无 `nodejs-nixos`/`playwright_download_host` 默认值硬编码；`adminCloudWorkloads` 返回完整 `paramSchema` 与 `initScript` | 全仓 grep 仅命中提案/计划/迁移；`servers/admin-api/src/services/cloud-workload.ts:733-742,1118-1136` | 前端零改动，默认值随数据展示 |
| F12 | `admin-api` 已有 `no-console` 守卫扫描 `src/**/*.ts` 含 `migrations`；迁移日志规范 `logger.child({ component: 'migration/...' })` | `common-rules.md` 可观测性规范；`backend-rules.md` | 新迁移必须使用结构化 logger，禁止 `console` |
| F13 | `tests/api/src/admin-api/cloud-workload.test.ts` 既有 `T-IA` 仍断言 `presetIds(all)` 长度为 10 且只列出旧 Ubuntu 预设；028 已额外播种 7 条 NixOS 标准预设与 2 条容器预设 | `tests/api/src/admin-api/cloud-workload.test.ts:664-712` | 新 API spec/用例按 `presetKey`/名称过滤断言，不依赖全局总数；既有断言若导致全量回归失败，仅最小对齐测试口径（不改变产品行为） |
| F14 | 根 `.npmrc` 为 `registry=https://registry.npmmirror.com/`；提案统一默认口径与此一致 | `.npmrc`；提案 §3.2 | 默认值统一使用 `https://registry.npmmirror.com/`（尾斜杠一致） |
| F15 | 领域模型已由提案同步 NixOS 运行期契约与 CloudWorkload 不变量；实现期核对确认最终迁移编号为 `029-nixos-runtime-refresh`（现行 main 无编号冲突）并已回写领域模型/提案 | `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md:148-156,246`；`01-聚合与实体.md:238` | 实现期核对；最终编号变化时同步更新领域模型与计划/spec |
| F16 | GraphQL `CloudWorkload` 契约/运行时 schema **不暴露 `presetKey`**（仅 MongoDB 文档字段），但暴露 `containerKey`（`CONTAINER` 行与 `nixos-container` 定位），且 `CloudWorkload` 查询不返回 `presetKey` | `contracts/admin-cloud-workload.graphql:103-136`；`servers/admin-api/src/graphql/schemas/cloud-workload.ts`；`services/cloud-workload.ts` `mapWorkload` | API Spec 的 GraphQL 定位必须按精确 `name` 筛 4 条 NixOS 预置，`nixos-container` 依赖 id 从 `adminCloudWorkloads` 中 `containerKey==='nixos-container'` 行解析；`presetKey` 存在/唯一性仅归 DB 断言（API-NIX8B/NIX9） |
| F17 | 入口 `WORKER_HOME=/home/worker` 为硬编码，当前未支持环境覆盖（仅 `ZAG_WORKER_NVM_DIR`、`ZAG_PNPM_PROFILE_FILE` 等可注入）；直接新增无条件写 `/home/worker/.npmrc` 会使 CI `runner` 与本地 `worker` 环境失败或污染宿主 | `deploy/images/worker-nixos/entrypoint.sh:15-32`；`.github/workflows/build-worker-nixos-image.yml:24-25` | 改为 `WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`，`entrypoint.test.sh` 的 `setup_env` 注入隔离 `ZAG_WORKER_HOME="$TEST_DIR/home"` 并断言不写宿主（D9） |
| F18 | nix-ld 2.0+ 在无 `NIX_LD*` 时默认回退查找 `/run/current-system/sw/share/nix-ld/lib/ld.so` 与同目录库；`pkgs.glibc` 只有 `/lib/ld-linux-*.so.*` 不产出 `ld.so`；`pkgs.openssl`/`pkgs.curl` 为多输出 derivation，直接 `pkgs.buildEnv paths` 会拿到 bin/默认输出而非库输出 | 打回审核事实核对；现网 `flake.nix:21-29,92-96` 使用 `pkgs.lib.makeLibraryPath` 间接做 `getLib` | `nix-ld-libs` 必须 `map pkgs.lib.getLib [...]` 并在 `postBuild` 显式 `ln -s ${pkgs.stdenv.cc.bintools.dynamicLinker} $out/lib/ld.so`；合并目录物化与 GC Root 覆盖该目录及 `ld.so` 目标（D8） |

### 8.2 计划期裁决

| 编号 | 裁决项 | 决策 | 理由/落点 |
|---|---|---|---|
| D1 | 三端 PATH 静态顺序 | 统一为：`/home/worker/.nvm/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:/nix/var/nix/profiles/zag-worker/bin:/home/worker/.nix-profile/bin:/home/worker/.local/state/nix/profile/bin:/home/worker/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin`。`Dockerfile ENV PATH` 与 `/etc/profile` 固化 `/home/worker` 绝对路径；入口 `WORKER_PATH` 使用等价 `$WORKER_HOME`/`$WORKER_NVM_DIR`/`$PNPM_HOME` 展开；`pnpm/bin` 与 `pnpm` 相邻保留（兼容既有 `write_pnpm_profile` 行为）；不依赖 `$HOME` 展开的 ENV；`su - worker` 读取 `/etc/profile` 不重排顺序。 | 审核待确认 1；`kubectl exec` 非登录与登录终端、入口三端一致，`/usr/local/bin` 先于 default profile |
| D2 | 与 Issue #972 的迁移编号与脚本合入协同 | 本分支采用 `029-nixos-runtime-refresh`（前提：合入时 `main` 最新仍为 028）。编码/合并前必须 `git fetch` 核对 `main` 与 #972：若 `029` 已被占用或 #972 有 NixOS 刷新迁移，按合入顺序顺延至下一空闲编号（例如 `030-...`）；若 #972 同步改 `playwright-nixos`，必须合成为单个最终脚本与单个刷新条目，迁移历史匹配集合包含双方已知旧版本，禁止互相回灌旧脚本。 | 提案 §3.5/§6.1 D10；审核待确认 2 |
| D3 | `029` 刷新迁移的匹配与日志口径 | 脚本匹配使用完整字节相等（历史版本集合 → 目标脚本）；Playwright 参数只更新 `key='playwright_download_host'` 且 `defaultValue` 属于历史内置集合的项；使用条件更新（filters 含 `_id` + 当前历史值/`arrayFilters`），避免并发管理员编辑被覆盖；`warn` 记录自定义跳过（字段 `presetKey`、`workloadId`、`reason`），不输出脚本全文；缺失记录仅 `info`/`debug` 跳过不重建；`workloadKind!=='standard'` 与 `isPreset!==true` 不处理。 | 提案 §3.5；PRD 功能点 5；可观测性/脱敏 |
| D4 | CI 网络稳定性与离线确定性断言设计 | `verify-image.sh` 先执行全部离线确定性门禁（静态配置、空主目录 `~/.npmrc`/env 默认、`--offline` 受控 `nix eval` 命中本地 registry、GC Root、`nix-collect-garbage -d` 后来源/库保留、三端 PATH、清空 `NIX_LD*` 非登录外部二进制）；再执行需网络/缓存的受控 `nix profile install` 与 Node 20/22/24 往返切换，设置 `timeout`（如单步 ≤15~20 分钟）并允许一次重试，依赖 `/etc/nix/nix.conf` 中 TUNA 优先 + `cache.nixos.org` 回退；任一步失败打印具体失败项与非零退出。 | 审核待确认 3；PRD 功能点 6 |
| D5 | `nix profile remove` 精确筛选与 `sudo -H` 透传 | `nodejs-nixos` 使用 Nix 2.28.3 的 `nix profile list --profile ... --json`，以 `jq` 对 `.elements` 的条目名/`attrPath`/`originalUrl` 精确筛选 `nodejs_20/nodejs_22/nodejs_24`（或 `nodejs_` 前缀的 Node.js 条目），按其精确条目名逐条 `sudo -H nix profile remove --profile ... <name>`；不使用会匹配 `dotnet`/`mongodb`/`chromium` 的宽泛正则/通配；无匹配时跳过不报错。MongoDB unfree 采用命令级 `sudo -H env NIXPKGS_ALLOW_UNFREE=1 "$NIX_BIN" --extra-experimental-features 'nix-command flakes' profile install --profile ... --impure ...`，不依赖全局允许 unfree、不改 sudoers 放开任意环境变量（保留必要 PATH/NIX_LD 既有 env_keep）。所有受控 `sudo` 统一带 `-H`（D16）。 | 审核待确认 4；提案 §3.3/§3.4；安全最小权限 |
| D6 | `nix eval` 契约口径 | worker 只用于 `nix --version` 展示；运行期求值与安装验证经 `sudo -H nix ... --profile /nix/var/nix/profiles/zag-worker`（或 `sudo -H nix eval` 全局配置，`HOME=/root`）执行；CI `verify-image.sh` 同样以受控路径验证，不承诺 worker 直连 store DB，也不在 `/home/worker/.cache/nix` 生成 root 文件。 | 提案 D1、§3.3、§5.2；审核依据 3 |
| D7 | `/etc/nix/nix.conf` 禁用远端全局 registry 的精确配置 | 使用 `flake-registry = /etc/nix/registry.json`（本地文件路径，仅本地 registry），配合 `/etc/nix/registry.json` 将 indirect `nixpkgs` 映射到本地 store 路径；不使用 `flake-registry = ""` 以免同时禁用本地映射；CI 以 `nix eval --offline`/`nix flake metadata` 断言不访问远端。 | 提案 §3.3/§5.2 设计点 3 |
| D8 | nix-ld 合并库目录与无环境变量回退的落地方式 | `flake.nix` 以 `pkgs.buildEnv` 生成 `nix-ld-libs`：`paths = map pkgs.lib.getLib [ pkgs.stdenv.cc.cc.lib pkgs.glibc pkgs.zlib pkgs.openssl pkgs.curl pkgs.libgcc pkgs.icu ]`（显式取多输出库输出）、`pathsToLink = [ "/lib" ]`、`postBuild` 中 `ln -s ${pkgs.stdenv.cc.bintools.dynamicLinker} $out/lib/ld.so`；构建期将 `nix-ld-libs/lib` 内容物化为真实目录 `/run/current-system/sw/share/nix-ld/lib`（含 `ld.so` 及 `libssl`/`libcrypto`/`libcurl`/`libz`/`libstdc++` 等库文件，非冒号列表），并对 `/nix/var/nix/gcroots/zag/nix-ld-libs -> <nix-ld-libs store 路径>` 建立持久 GC Root（`ld.so` 指向的 `dynamicLinker` 在引用闭包内同样受保护）；保留 `/etc/profile.d/nix-ld.sh` 与 `/lib64`/`/lib` shim；nix-ld 2.0+ 无 `NIX_LD*` 时按默认路径 `/run/current-system/sw/share/nix-ld/lib/ld.so` 与该目录回退，`verify-image.sh` 离线编译外部 ELF（D17）验证。 | 提案 §3.3/§5.2 设计点 4；PRD 功能点 4；审核返工问题 2 |
| D9 | 空主目录 npm 配置写入方式 | `WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`（生产默认 `/home/worker`，测试隔离注入 `$TEST_DIR/home`，禁止触碰宿主 `/home/worker`）；入口独立 `bootstrap_npm_registry()` 以 worker 身份原子更新 `$WORKER_HOME/.npmrc`：保留其他无关 npm 配置键、移除/替换旧 `registry=` 行为当前 `NPM_REGISTRY`（默认公开国内镜像），失败按 `bootstrap_fail`；同时 `run_as_worker`/`run_as_worker_exec` 导出 `NPM_REGISTRY`、`npm_config_registry`、`pnpm_config_registry`；保留 `/etc/npmrc` 兼容但不作为依赖；不调用 `npm config set` 依赖 Node/网络。`entrypoint.test.sh` 的 `setup_env()` 统一 `export ZAG_WORKER_HOME="$TEST_DIR/home"` 并创建目录。 | 提案 §3.3/§5.2 设计点 1；PRD 功能点 1 验收 3；审核返工问题 3 |
| D10 | 镜像验证脚本与 workflow 组织 | 新增 `deploy/images/worker-nixos/verify-image.sh` 承载可复现验证逻辑，workflow 通过 `docker run ... bash -s < verify-image.sh`（或只读挂载）执行；workflow 只编排步骤与推送顺序。 | 职责分离、本地可复现、避免 workflow 内联过长 |
| D11 | `playwright-nixos` Chromium 可执行路径口径 | 脚本对 `nixpkgs#chromium` 安装后从托管 profile 中解析 Chromium 可执行文件（如 `chromium`/`chromium-browser` 在 `/nix/var/nix/profiles/zag-worker/bin/` 中实际路径），幂等写入/收敛 `/etc/profile.d/playwright.sh` **同时包含** `PLAYWRIGHT_DOWNLOAD_HOST` 与 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 两项导出（重复执行不丢失/不重复），当前 shell 导出同名变量；硬校验 `[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]` 且 `"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version` 成功，同时校验 `playwright --version`；若 #972 已定义同名变量/脚本增强，合并为同一最终脚本口径，不并存两套。 | 提案 §3.4；审核待确认 2/Issue #972；返工非阻断建议 2 |
| D12 | `nix-ld` 与 store GC Root 路径命名 | GC Root 使用管理目录 `/nix/var/nix/gcroots/zag/`（如 `nixpkgs`、`nix-ld-libs` 两个符号链接），构建期 `nix-collect-garbage -d` 前创建；`/etc/nix/registry.json` 使用生成时本地 store 绝对路径。 | 提案 §5.2 设计点 3；持久可检查 |
| D13 | API 集成测试边界 | 独立 API spec 覆盖 admin-api GraphQL/DB 可观测结果与两阶段存量升级夹具；迁移内部历史匹配/幂等/边界细节由 admin-api 单测锁定；不新增 E2E、不测真实 K8s 容器拉起；前端无变更仅回归。 | `z-test` 分层；任务边界 |
| D14 | 迁移 028 与历史测试 | `028-container-workloads-and-nixos.ts` 及其 test 零改动；`cloud-workload.test.ts` 全局预设计数如已因 028 播种新增而失败，仅允许最小对齐测试口径（F13），不修改 028/不改变既有业务行为。 | 提案 D7/验收；避免历史迁移漂移 |
| D15 | `NIXPKGS_URL` 覆盖构建行为 | 默认使用 `flake.lock` 锁定来源并显式传 `--no-update-lock-file`（锁文件缺失/漂移时快速失败，不在构建容器内静默改写锁文件）；当 `NIXPKGS_URL` 与默认不同时以 `--override-input nixpkgs "$NIXPKGS_URL" --no-write-lock-file` 解析并生成本地 registry/GC Root；CI 至少验证一次覆盖构建或 `flake.lock` 锁定文件存在与默认构建可复现。 | 提案 §3.2/§5.2 设计点 3；PRD 功能点 3 验收 5；返工非阻断建议 3 |
| D16 | 受控 `sudo` 统一 `-H` | 所有 4 条 NixOS 预制脚本与 `verify-image.sh` 中的 `sudo nix` / `sudo env ... nix` 统一使用 `sudo -H`（root `HOME=/root`），避免保留 `HOME=/home/worker` 在 PVC 主目录下生成 root 属主 `.cache/nix` 或读取用户目录残留 `~/.config/nix` 影响全局 `/etc/nix` 配置；不改 sudoers `always_set_home` 全局配置。 | 返工非阻断建议 1；`Dockerfile` `/etc/sudoers` 现状；安全隔离 |
| D17 | `verify-image.sh` 离线验证非登录 `nix-ld` 外部二进制方法 | 不依赖网络或外部下载：镜像内用预装 `gcc` 与 `NIX_DONT_SET_RPATH=1`、`-Wl,--dynamic-linker=/lib64/ld-linux-x86-64.so.2`（aarch64 用 `/lib/ld-linux-aarch64.so.1`）、`-L /run/current-system/sw/share/nix-ld/lib -lz` 编译最小测试 ELF（并 `readelf -l` 确认解释器路径），再以 `env -i PATH=... HOME=/home/worker`（清除 `NIX_LD`/`NIX_LD_LIBRARY_PATH`）执行，验证 nix-ld 默认回退与合并库 `libz` 均生效；测试源码/临时产物在 `/tmp` 并在脚本退出清理。 | 返工非阻断建议 4；PRD 功能点 4 |
| D18 | API 集成测试 GraphQL/DB 边界与用例拆分 | GraphQL `CloudWorkload` 不暴露 `presetKey`（F16）：GraphQL 层按精确 `name` 定位 4 条 NixOS 预置并从同一列表的 `containerKey==='nixos-container'` 条目解析依赖 id，查询字段须包含 `containerKey`；`presetKey` 存在/唯一性、DB 字节一致、`_id` 不变与 `admin_migrations` 账本归入独立 `(需 MONGODB_URI)` 用例 API-NIX8B；API-NIX8 为无 DB GraphQL 断言（重复查询稳定、无关工作负载未变、无内网域名、仅 `playwright-nixos` 有 `playwright_download_host`）；API-NIX7 补充前台用户 JWT（`createFrontUserToken()`）调用管理 GraphQL 被拒与精确错误文案 `Workload not found` / `initScript must be at most 16 KiB`；回归路径修正为 `tests/api/src/agent-api/cloud-host-container-selection.test.ts` 等实际文件。 | 返工阻断问题 1；返工非阻断建议 5；契约/代码事实 |

## 9. 验收 checklist

- [ ] **契约与范围**：`contracts/` 与 `servers/{agent-api,controller-api,cloud-controller}`、`packages/agent-controller`、`apps/*`、`deploy/images/worker/` 生产源码零 diff；无新增 API/GraphQL/事件/schema 字段；`028` 源文件与单测零 diff。
- [ ] **公开国内镜像默认与覆盖**：`Dockerfile`/入口/`nodejs-nixos`/`playwright-nixos` 默认值均为公开国内镜像；镜像与预制脚本/默认配置中无已下架内网域名默认值与 CI 断言；构建参数/运行时 env/工作负载参数覆盖生效（T-NIX-1/2/3、T-IMG-EMPTYHOME、API-NIX1~7）。
- [ ] **空主目录包源**：空 `/home/worker` 启动入口仍写 `~/.npmrc` 并导出 `NPM_REGISTRY`/`npm_config_registry`/`pnpm_config_registry`；旧存储失效配置被重写；`agent-gear` 安装/自升级与工作负载使用当前源（T-NIX-2/3、T-IMG-EMPTYHOME）。
- [ ] **Nix 受控与版本切换**：所有 Nix 求值/安装/移除经 `sudo -H` 写入 `/nix/var/nix/profiles/zag-worker`（不在 `/home/worker` 写 root 属主 `.cache/nix`）；`/nix/store`、`/nix/var/nix` 保持 root；`nodejs-nixos` 清理仅 Node 条目、24→20→22→24 往返生效并 `node -v` 硬校验；dotnet/mongodb/playwright 安装后硬校验，Playwright Chromium 可执行路径存在、可执行且 `--version` 成功、无 `|| true`，`playwright.sh` 双导出一致（T-SCRIPT-1~3、T-IMG-SWITCH、T-IMG-NIX）。
- [ ] **Nix 来源固定与保护**：`flake.lock` 已提交；默认构建使用 `--no-update-lock-file`；`/etc/nix/registry.json` 映射本地 store；GC Root 在 `nix-collect-garbage -d` 前建立并保留 `nixpkgs` 与 `nix-ld-libs`；`/etc/nix/nix.conf` 仅本地 registry、无远端全局请求；`NIXPKGS_URL` 覆盖可用（T-IMG-STATIC/GC/NIX、D15）。
- [ ] **PATH 与 nix-ld**：Dockerfile `ENV PATH`、`/etc/profile`、入口 `WORKER_PATH` 顺序一致（D1）；托管/用户路径与 `/usr/local/bin` 先于 default profile；`flake.nix` 的 `nix-ld-libs` 使用 `pkgs.lib.getLib` 与 `postBuild` 物化 `ld.so`，`/run/current-system/sw/share/nix-ld/lib` 为真实合并目录（含 `ld.so`、`libssl`、`libcurl`、`libz`、`libstdc++`）并在 GC Root 中；非登录清空 `NIX_LD*` 可运行离线编译的外部预编译二进制（T-NIX-4、T-IMG-STATIC/GC/I18N）。
- [ ] **入口测试隔离**：`entrypoint.sh` 支持 `WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`；`entrypoint.test.sh` 的 `setup_env()` 注入 `ZAG_WORKER_HOME="$TEST_DIR/home"`，测试不读写宿主 `/home/worker`（D9、T-NIX-2/3）。
- [ ] **迁移刷新**：`029`（按 D2 最终编号）注册于 028 后；存量未定制 4 条脚本与 Playwright 默认值刷新；管理员定制告警跳过不覆盖；已删除不恢复；重复执行幂等；全新部署与存量升级字节一致；日志结构化无 `console`（T-MIG29-1~5、API-NIX8/9）。
- [ ] **CI 先验证后推送**：workflow `load: true, push: false` → Verify（`verify-image.sh`，离线确定性优先+网络带超时）→ 通过后才 login/push；验证失败不推送；无内网断言（T-CI、T-IMG-*）。
- [ ] **测试与回归**：`bash deploy/images/worker-nixos/entrypoint.test.sh` 全绿；`bash deploy/images/worker/entrypoint.test.sh` 全绿；`servers/admin-api` 单测（含 029、028、no-console）与 build 通过；`tests/api` 串行（新增 `nixos-runtime-refresh` + 既有工作负载/云容器回归）通过；前端既有测试/graphql:check/build 通过（T-REG/T-FRONT）。
- [ ] **文档与上线单**：本实现方案与独立 API spec 同分支提交且引用关系一致；领域模型核对/回写（如有偏差）完成；上线单包含发布步骤、回滚（镜像+数据+账本）、监控告警、环境变量清单并已按单执行/交接。
- [ ] **协同**：#972 迁移编号与 `playwright-nixos` 脚本无冲突；`:latest`/SHA 标签推送前已验证；Ubuntu 镜像与既有云容器行为零回归。

## 10. 相关文档

- 产品方案：[[../../product/draft/20270102-worker-nixos-runtime-fixes.md]]
- 技术提案：[[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]
- 独立 API 集成测试 Spec：[[20270102-feat-worker-nixos-runtime-fixes-api-spec.md]]
- 领域模型：[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 测试规范：`tests/api/AGENTS.md`、`.agents/skills/z-test/integrate-test-api.md`
- 可观测性契约：`contracts/observability.md`
- 需求来源：GitHub Issue `Deliay/z-agent-gear#971`；协同 Issue `Deliay/z-agent-gear#972`
