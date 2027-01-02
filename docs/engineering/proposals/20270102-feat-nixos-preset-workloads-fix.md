---
description: NixOS 预制工作负载与 GitHub 项目设置修复技术提案（Issue #972）：补齐 github-nixos 参数定义与真实 gh 凭据 wrapper、调整 worker-nixos PATH 顺序、GitHub 项目设置镜像兼容校验与预制项标识、补齐 Playwright/Docker/Aspire NixOS 脚本能力，并通过幂等刷新迁移收敛存量预制工作负载
type: Permanent
---

# NixOS 预制工作负载与 GitHub 项目设置修复 - 技术提案

**功能名称**: NixOS 云容器预制工作负载与 GitHub 项目设置可靠性修复
**关联 PRD**: [[../../product/draft/20270102-nixos-preset-workloads-fix.md]]
**关联 Issue**: [Deliay/z-agent-gear#972](https://github.com/Deliay/z-agent-gear/issues/972)（协同并行需求 [#971](https://github.com/Deliay/z-agent-gear/issues/971)）
**技术提案版本**: v1.0
**创建日期**: 2027-01-02
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270102-nixos-preset-workloads-fix`
**领域模型影响**: 更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`（随本方案同一分支、同一 PR 提交）

> **节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 核心机制 / 决策 / 非功能），不写实现步骤、任务拆解、测试矩阵、上线单与文件级改动；这些由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

20261230 方案引入了容器基础镜像工作负载（`ubuntu-container` / `nixos-container`）与 7 条 NixOS 对等预制标准工作负载（迁移 028 播种）。GitHub 项目设置按镜像路由到 `github` / `github-nixos` 预制项，运行期安装与工作负载列表已按容器镜像兼容性过滤。但代码事实显示 NixOS 链路仍存在多处缺陷：

| 层级 | 代码事实 | 缺陷 |
|---|---|---|
| 预制参数 | 028 播种的 `github-nixos` `paramSchema=[]`，而 Ubuntu 版 007 定义 `repoFullName` / `targetPath` | 「配置 GitHub 项目」与 GitHub Issue 联动调用 `POST /internal/containers/:id/workloads` 传入 `{ repoFullName, targetPath }` 时，cloud-controller `normalizeProvidedParams` 严格按 `paramSchema` 校验并返回 `400 INVALID_WORKLOAD: unknown parameter: repoFullName` |
| gh 凭据包装 | 028 的 `GITHUB_NIXOS_SCRIPT` 仅写入 `exec "$REAL_GH" "$@"`，未复用 024 的 `GH_WRAPPER_SCRIPT`（无 `# zag-gh-wrapper:v1` marker、无 `agent-gear github-token` 申请、无 `ZAG_GH_WRAPPER_SKIP_TOKEN` 旁路） | 项目级 `GITHUB_TOKEN` 鉴权在 NixOS 容器完全失效 |
| PATH 顺序 | `worker-nixos` 镜像 `ENV PATH`、`/etc/profile` 与 `entrypoint.sh` 的 `WORKER_PATH` 中 `/nix/var/nix/profiles/default/bin` 均排在 `/usr/local/bin` 之前 | 即使补装 `/usr/local/bin/gh` wrapper，`command -v gh` 仍命中原生 `/nix/var/nix/profiles/default/bin/gh`，wrapper 永不被调用 |
| 镜像兼容校验 | `cloud-host-github-service` 安装 `setupWorkloadIds` 额外工作负载时仅校验 `workloadKind === 'standard'` 与可见性，未校验与云容器 `containerKey` 的兼容性 | 允许在 NixOS 云容器误装 Ubuntu 工作负载（反之亦然），直至执行期才失败 |
| 前端预制项识别 | `useGithubProjectForm.isGithubPresetWorkload` 与 `GithubProjectSetupDialog` 硬编码 `workload.name === 'Github'` | NixOS 云容器弹窗无法识别并锁定 `Github (NixOS)` 为必选预制项 |
| Playwright (NixOS) | `nix profile install nixpkgs#chromium \|\| true` 吞错；未配置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`；结尾仅 `playwright --version` | 实际运行 Playwright 因缺少浏览器或动态库报错 |
| Docker (NixOS) | 缺少镜像地址非法字符校验、清空加速地址时未清理托管 `/etc/docker/daemon.json`、缺少结尾 `docker info` 硬校验 | 非法地址可破坏 JSON；清空后旧配置残留；无法确认配置生效 |
| Aspire (NixOS) | 未前置校验 `dotnet` 与 `docker info`；安装到 `$HOME/.local/bin` 后未创建 `/usr/local/bin/aspire` 软链或 `/etc/profile.d/aspire.sh` | 依赖未就绪时报错不明确；登录 shell 下 `aspire` 不可用 |

同时，并行需求 Issue #971（NixOS 运行期环境修复）正在推进：公开国内镜像默认值、单用户 Nix 受控特权 profile（`/nix/var/nix/profiles/zag-worker`）、三端一致 PATH 顺序、`playwright-nixos` 脚本与默认值刷新。本提案与其存在 PATH 顺序、`playwright-nixos` 最终脚本与迁移编号的协同边界，必须在设计中显式约束，避免两个迁移/脚本互相覆盖。

### 1.2 目标

1. **修复 NixOS GitHub 项目设置主链路**：`github-nixos` 具备与 007 一致的 `repoFullName` / `targetPath` 参数定义；手动「配置 GitHub 项目」与 GitHub Issue 联动自动准备项目工作目录均可正常完成。
2. **恢复 NixOS 项目级凭据自动注入**：`github-nixos` 复用 Ubuntu 同源的 `GH_WRAPPER_SCRIPT` 行为（marker / `ZAG_GH_WRAPPER_SKIP_TOKEN` / `agent-gear github-token` / 单次子进程 env 注入 / 失败降级原生 `gh`），`REAL_GH` 默认指向 NixOS 原生 `gh`；安装脚本以 `command -v gh` 命中 wrapper 与直通版本校验作为硬校验。
3. **修复 worker-nixos 命令搜索顺序**：在镜像 `ENV PATH`、`/etc/profile` 与入口 `WORKER_PATH` 三端统一保证 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`，使 wrapper 优先命中且不破坏既有工具链解析。
4. **补齐 GitHub 项目设置链路的镜像兼容与预制项标识**：服务端在操作创建与执行阶段校验 `setupWorkloadIds` 与云容器基础镜像兼容；`CloudHostWorkloadItem` 增量暴露 `presetKey` 作为服务端下发标识，前端统一按标识（含旧服务端名称回退）识别并锁定 `Github` / `Github (NixOS)`。
5. **补齐 NixOS 脚本能力**：`PLAYWRIGHT_NIXOS_SCRIPT` 去除吞错、配置可执行路径并硬校验浏览器可启动；`DOCKER_NIXOS_SCRIPT` 对齐 Ubuntu V6 的校验/清理/备份/重启/生效硬校验；`ASPIRE_NIXOS_SCRIPT` 补齐前置依赖校验、系统软链与登录 shell 路径持久化。
6. **存量幂等收敛**：不修改已执行的 028，新增幂等刷新迁移对未定制的 4 条 NixOS 预制项（`github-nixos` / `playwright-nixos` / `docker-nixos` / `aspire-nixos`）按字节精确匹配刷新，保护管理员定制与已删除项；与 #971 协调迁移编号与 `playwright-nixos` 最终脚本。
7. **零回归**：Ubuntu 镜像/预制工作负载、云容器生命周期、工作负载安装、GitHub Issue 联动状态机与权限模型不变。

### 1.3 范围

**在范围内**：

- `servers/admin-api`：新增 NixOS 预制工作负载修复迁移（暂定 `030-nixos-preset-fixes`，与 #971 协调）及对应脚本版本常量；`github-nixos` 参数定义补齐、gh wrapper 安装脚本、Docker/Playwright/Aspire NixOS 脚本修复；共享 gh wrapper 模板的 NixOS 参数化复用。
- `servers/agent-api`：`cloud-host-github-service` 在操作创建与额外工作负载安装阶段校验 `setupWorkloadIds` 与云容器 `containerKey` 的镜像兼容性；`CloudWorkloadCatalog` / `cloudHostWorkloads` 读模型增量提供 `presetKey`。
- `contracts/cloud-host.graphql`：`CloudHostWorkloadItem` 增量可选字段 `presetKey: String`（仅追加，不破坏既有客户端）。
- `apps/agent-web`：`useGithubProjectForm` / `GithubProjectSetupDialog` 统一识别并锁定当前镜像对应的 Github 预制项（优先 `presetKey`，兼容旧服务端按名称回退）；不兼容工作负载不展示/不可提交。
- `deploy/images/worker-nixos/`：`Dockerfile`、`entrypoint.sh` 三端 PATH 顺序调整（与 #971 PATH 契约同序）。
- `docs/knowledges/domain/40-云资源与Harness/`（`00-上下文概览.md`、`01-聚合与实体.md`）与 `docs/knowledges/domain/A0-GitHub集成/`（`00-上下文概览.md`、`01-聚合与实体.md`）领域模型同步。

**不在范围内**：

- 不修改已执行的迁移 028 及其既有单测；不修改 Ubuntu 镜像、Ubuntu 预制工作负载与 Ubuntu 现有脚本行为。
- 不重复承接 #971 的运行期环境基线（公开国内镜像默认值、受控特权 Nix profile 安装/清理机制、Node.js 多版本切换、nix-ld 合并库目录、GC Root、flake 锁定等）；`playwright-nixos` 的最终脚本与迁移条目需与 #971 合并为同一最终版本（见 §6.2）。
- 不新增数据库集合、字段、索引、Redis key、SSE 频道、WebSocket 事件、内部 REST 端点或错误码枚举。
- 不新增页面、路由、权限模型或云容器/工作流状态机；不实现工作负载卸载。
- 不展开任务拆解、测试矩阵、上线单、文件级改动与代码级实现细节（下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web（云容器 Git 项目设置）"]
        Dialog["GithubProjectSetupDialog<br/>工作负载列表 + 预制项锁定"]
        Hook["useGithubProjectForm<br/>isGithubPresetWorkload(presetKey/名称回退)"]
        Dialog --> Hook
    end

    subgraph API["agent-api"]
        GhSvc["CloudHostGithubService<br/>createOperation / runWorkloadStep"]
        Catalog["CloudWorkloadCatalog<br/>findGithubPreset / resolveWorkloadContainerKeyMap"]
        WorkloadSvc["CloudHostWorkloadService<br/>云容器 containerKey 与兼容校验"]
        GhSvc --> Catalog
        GhSvc --> WorkloadSvc
    end

    subgraph Admin["admin-api（cloudworkloads 唯一写方）"]
        Mig030["迁移 030-nixos-preset-fixes<br/>字节匹配刷新 + 参数补齐"]
        Templates["NixOS 预制脚本版本<br/>Github / Playwright / Docker / Aspire"]
        Mig028["迁移 028（不可变）<br/>历史脚本字节指纹"]
        Mig030 --> Templates
        Mig030 -.->|import 历史常量用于精确匹配| Mig028
    end

    subgraph CC["cloud-controller（工作负载编排）"]
        Plan["workload-plan.ts<br/>normalizeProvidedParams / DFS 展开"]
        Dispatch["workload:run 下发脚本"]
        Plan --> Dispatch
    end

    subgraph Worker["worker-nixos 云容器"]
        EP["entrypoint.sh + Dockerfile ENV + /etc/profile<br/>三端 PATH：/usr/local/bin 先于 nix profile"]
        AG["agent-gear<br/>github-token 子命令"]
        Wrap["/usr/local/bin/gh wrapper<br/>marker v1 + SKIP 旁路 + 项目级 token 注入"]
        RealGh["/nix/var/nix/profiles/default/bin/gh"]
        Scripts["NixOS 工作负载脚本<br/>Github / Docker / Playwright / Aspire"]
        EP --> AG
        Scripts --> Wrap
        Wrap -->|exec env GITHUB_TOKEN| RealGh
        Wrap -->|失败降级/申请 token| AG
    end

    subgraph Data["MongoDB"]
        CW[("cloudworkloads<br/>initScript / paramSchema")]
    end

    Dialog -->|setupCloudHostGithubProject| GhSvc
    GhSvc -->|POST /internal/containers/:id/workloads| CC
    Dispatch --> Scripts
    Mig030 --> CW
    Catalog -.->|只读目录| CW
    Plan -.->|只读定义| CW
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/cloud-host.graphql`） | 仅追加 `CloudHostWorkloadItem.presetKey: String`；其余契约零变更 |
| 后端 | Node.js 24 + TypeScript strict + Express + GraphQL-Yoga + Mongoose | admin-api 迁移 runner（`admin_migrations` 账本）、agent-api 目录/设置服务 |
| 前端 | React 19 + TypeScript strict + Apollo Client + Tailwind CSS v4 | 复用既有 Dialog / Badge 原语与生成类型；无新依赖 |
| 容器镜像 | `nixos/nix:2.28.3` + `worker-env` flake（bash / gh / docker / nodejs_24 等） | 仅调整 PATH 顺序；与 #971 的受控 Nix profile/PATH 契约同序 |
| 脚本 | Bash（`set -euo pipefail`） | 幂等锚点 + 结尾硬校验；结构化错误输出到 stderr |
| 数据 | MongoDB `cloudworkloads` / `admin_migrations` | 仅数据刷新，无 schema/索引变更；无 Redis 变更 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| admin-api 迁移与脚本模板 | 管理 NixOS 预制脚本版本、存量字节匹配刷新、参数补齐与管理员定制保护；共享 gh wrapper 模板 | 028 不可变；旧脚本常量只读复用；按 `presetKey` 定位；脚本/参数变更才 `save()`；结构化 logger |
| admin-api gh wrapper 模板 | 参数化生成 Ubuntu/NixOS 共用行为的 wrapper 内容 | 保持 Ubuntu 输出字节不变；NixOS 默认 `REAL_GH=/nix/var/nix/profiles/default/bin/gh`；marker / SKIP / token 逻辑单源 |
| agent-api 工作负载目录 | 只读 `cloudworkloads` 目录、解析依赖容器镜像、提供 `presetKey` 派生字段 | 复用 `resolveWorkloadContainerKeyMap`；`presetKey` 非持久化派生字段 |
| agent-api GitHub 设置服务 | 校验额外工作负载镜像兼容性；执行期再次防御；GitHub 预设按镜像路由 | 操作创建前失败快（避免孤儿操作）；执行期防御兼容旧操作/重试；错误文案与既有安装校验一致 |
| agent-web GitHub 项目设置 | 按当前镜像识别并锁定 Github 预制项；展示兼容工作负载 | 优先 `presetKey` 判定，旧服务端回退名称兼容；服务端校验为最终边界 |
| worker-nixos 镜像与入口 | 三端 PATH 顺序统一，保证 `/usr/local/bin/gh` wrapper 优先命中 | 与 #971 三端 PATH 契约同序；不改变 Node.js/pnpm/Docker 既有解析 |
| NixOS 预制脚本 | Github / Docker / Playwright / Aspire 能力对齐 Ubuntu | 幂等锚点、错误非零退出、配置持久化与硬校验；Playwright 与 #971 合并最终脚本 |

## 3. API 契约设计

### 3.1 GraphQL 契约增量（`contracts/cloud-host.graphql`）

```graphql
type CloudHostWorkloadItem {
  # ...既有字段保持不变...
  # 派生：工作负载的预制播种键（仅 preset 行有值；自定义/普通项为 null）。
  # 用于前端按服务端标识识别当前镜像对应的 Github 预制项（github / github-nixos），
  # 避免依赖可展示名称字符串匹配；旧服务端不返回该字段时前端按名称兼容回退。
  presetKey: String
}
```

契约口径：

- **仅追加可选字段**：`presetKey` 可空，不改变既有字段、类型、非空约束与查询签名；旧前端忽略该字段不受影响。
- **派生字段不落库**：由 `CloudWorkload.presetKey` 映射（`CloudHostWorkloadCatalogItem` 增加 `presetKey: string | null`），`cloudHostWorkloads` 与 `cloudHostWorkloadCatalog` 统一输出。
- **无新增查询/变更/错误码**：`setupCloudHostGithubProject` 输入不变；不兼容额外工作负载复用既有错误文案 `workload is incompatible with selected container: <name>`（与 `installCloudHostWorkload` 镜像兼容校验同口径）。
- **服务端过滤保留**：`cloudHostWorkloads` 继续只返回与当前云容器 `containerKey` 兼容的可见负载 ∪ 本机已安装；`cloudHostWorkloadCatalog(containerKey)` 继续按 `containerKey` 过滤。前端只展示服务端返回项，不自行拼装兼容列表。

### 3.2 内部 REST / 工作负载执行协议契约

无新增端点、无新增事件、无载荷结构变更；既有端点语义在 NixOS 上被修复为与 Ubuntu 一致：

| 契约点 | 现有行为 | 修复后契约 |
|---|---|---|
| `POST /internal/containers/:id/workloads` 安装 `github-nixos` | 请求参数 `{ repoFullName, targetPath }` 因 `paramSchema=[]` 被 `normalizeProvidedParams` 拒绝（`400 INVALID_WORKLOAD: unknown parameter: repoFullName`） | `github-nixos` 的 `paramSchema` 与现网 Ubuntu `github` 最终口径一致：`repoFullName`（label `仓库`，TEXT，options `[]`，默认 `''`）与 `targetPath`（label `Clone 前缀地址`，TEXT，options `[]`，默认 `/home/worker/workspace`；采用 007→008→012 收敛后的最终定义，**不采用** 007 初版 `/root/workspaces/{repo}` 与 `Clone 目标路径`）；上述参数通过校验并注入脚本 env（`WORKLOAD_PARAM_REPOFULLNAME` / `WORKLOAD_PARAM_TARGETPATH`） |
| `cloud-controller` 依赖展开 | `github-nixos` 依赖 `nixos-container`（container 类不进入 `workloadPlan` 配额） | 不变；参数校验逻辑不变，修复在数据定义侧 |
| `workload:run` 脚本执行结果 | 失败以 `workload:result failed` 与日志记录 | 不变；新增硬校验失败走既有非零退出与失败日志口径，不新增结构化错误码 |
| `githubSetup` 设置操作 | 步骤 `workload` → `gitSetup` → `session` | 不变；步骤失败语义、重试语义、会话步骤失败不使操作失败的口径不变 |
| `cloudHostWorkloads(controllerId)` | 按 host `containerKey` 过滤兼容可见负载 | 返回值增量 `presetKey`；兼容过滤规则不变 |
| `setupCloudHostGithubProject` | 创建 `githubSetup` 操作并异步推进 | `createOperation` 对 `workloadIds` 的合法性（ObjectId）、可见性、`workloadKind === 'standard'` 与 host `containerKey` 兼容校验必须**全部位于进入互斥区及锁定 `CloudHost.githubAccountId` 之前**，拒绝请求零副作用（不锁定账号、不创建操作、不安装负载）；非法 ObjectId 统一返回 `工作负载不存在或不支持安装`；执行期 `runWorkloadStep` 再次校验（防御存量操作/重试/目录变更） |

### 3.3 工作负载脚本行为契约

以下为各 NixOS 预制脚本必须满足的可验证行为契约（不规定具体脚本实现行文）：

| 工作负载 | 契约要求 |
|---|---|
| `github-nixos` | 1) 解析真实原生 `gh`：优先 Nix 默认 profile 路径 `/nix/var/nix/profiles/default/bin/gh`，否则从 PATH 中排除 `/usr/local/bin/gh` 后查找；缺失即失败。2) 写入 `/usr/local/bin/gh` wrapper，内容复用 024 `GH_WRAPPER_SCRIPT` 行为（第 2 行 `# zag-gh-wrapper:v1` marker；`ZAG_GH_WRAPPER_SKIP_TOKEN` 直通；经 `$ZAG_AGENT_GEAR_BIN` → `command -v agent-gear` → 固定候选路径解析 `agent-gear`；`github-token` 失败仅 stderr 一行并降级原生 `gh`；token 仅注入单次子进程 env）。3) 若既有 `/usr/local/bin/gh` 存在且非本平台 wrapper，先移为 `/usr/local/bin/gh.zag-real` 让位；已是本平台 wrapper 则无条件收敛覆盖。4) 幂等早退分支（已是目标 wrapper）不得跳过 PATH 与直通硬校验，必须同样执行下列校验。5) 结尾硬校验：`head -n 2 /usr/local/bin/gh` 含 marker；`command -v gh | grep -qxF /usr/local/bin/gh`（PATH 命中 wrapper）；`ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version` 成功。6) 安装期不触发项目识别/凭据申请/网络。 |
| `playwright-nixos` | 1) 校验 Node.js/pnpm 就绪；`PLAYWRIGHT_DOWNLOAD_HOST` 取值优先级：`PLAYWRIGHT_DOWNLOAD_HOST` 环境变量 > `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` > 空；为空时 `exit 2` 并给出参数指引（脚本内**不内置**来源默认值，参数默认值由 `paramSchema` 单源管理并与 #971 协调）。2) 先将 `PLAYWRIGHT_DOWNLOAD_HOST` 持久化到 `/etc/profile.d/playwright.sh` 并导出当前进程（可幂等重写）。3) 通过 pnpm 全局安装 Playwright（已存在则跳过）；通过受控 Nix 路径安装 `nixpkgs#chromium`（与 #971 受控 profile 口径合并），**禁止** `\|\| true` 吞错。4) 在 Chromium 安装完成后解析 Chromium 可执行文件绝对路径（`command -v chromium` 或受控 profile bin 路径），不存在/不可执行即失败。5) 在解析路径之后将 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 写入 `/etc/profile.d/playwright.sh` 并导出当前进程，确保 profile 文件中最终同时包含两项导出（顺序：下载地址先写、浏览器路径解析后再写）。6) 硬校验：`playwright --version` 成功；`"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version` 成功；通过全局 Playwright 模块以该可执行路径 headless 启动 Chromium 并关闭成功（验证动态库与浏览器可运行；全局模块经 `pnpm root -g`/`NODE_PATH` 解析，容器内按需带 `--no-sandbox`）。7) 已就绪环境的幂等分支须解析/校验 Chromium 绝对路径并确保两项导出齐全后成功退出。 |
| `docker-nixos` | 1) 地址解析与 Ubuntu V6 同口径：按逗号拆分、trim、去尾 `/`、忽略空项；必须以 `http://` 或 `https://` 开头，且不得包含 `"`、`\`、空白字符（非法即非零退出，不写配置）。2) 托管配置判定：`/etc/docker/daemon.json` 去空白后匹配 `^\{"registry-mirrors":\[[^]]*\]\}$` 视为平台托管。3) 非空地址：与目标 JSON 一致则不写/不重启；托管且不同则覆盖；非托管已存在则备份为 `daemon.json.pre-zag-<timestamp>-<pid>` 后写入并告警；不存在则 `mkdir -p /etc/docker` 写入。4) 空地址：托管配置则删除并标记 `DAEMON_CHANGED=1` / `DAEMON_MANAGED_REMOVED=1`；非托管配置保留并告警；无配置则不操作。5) 配置变更且 `dockerd` 已运行则先 TERM 等待（≤10s，超时 KILL）再重启；未运行则启动并等待 ≤30s 就绪，失败输出 `/var/log/dockerd.log` 尾部。6) 硬校验：`docker version`、`docker buildx version`；有配置时 `docker info --format '{{json .RegistryConfig.Mirrors}}'` 包含全部配置地址；空地址且托管配置被移除时文件不得仍存在；未满足非零退出。 |
| `aspire-nixos` | 1) 前置校验（先于下载与幂等安装分支）：`command -v dotnet` 不存在 → stderr `.NET 未就绪，Aspire 无法初始化`、exit 1；`command -v docker` 不存在或 `docker info` 失败 → stderr `Docker 未就绪，Aspire 无法初始化`、exit 1。2) 幂等分支：`command -v aspire` 或 `$HOME/.local/bin/aspire` 可执行时，仅当 `[ -x "$HOME/.local/bin/aspire" ]` 才补建 `/usr/local/bin/aspire` 软链（避免 `aspire` 位于其他目录时创建悬空软链），并补写 `/etc/profile.d/aspire.sh`，`aspire --version` 成功后退 0。3) `ASPIRE_CLI_URL` 优先级：环境变量 > `WORKLOAD_PARAM_ASPIRE_CLI_URL` > 空；为空时 exit 2 并给出参数指引。4) 下载解压至 `$HOME/.local/bin/aspire`，校验可执行；经 sudo 创建 `/usr/local/bin/aspire` 软链并写 `/etc/profile.d/aspire.sh`（使用单引号 `'export PATH="$HOME/.local/bin:$PATH"'` 令登录 shell 延时展开 `$HOME`，不写死路径）；当前进程导出 PATH。5) 结尾硬校验 `aspire --version` 成功，否则非零退出。 |
| 所有脚本通用 | `set -euo pipefail`；不因可恢复错误静默成功；错误信息输出 stderr 且包含可定位原因；不打印凭据/token；重复执行幂等。 |

### 3.4 错误语义与错误文案

不新增错误码枚举；沿用既有 GraphQL 错误与工作负载执行失败语义：

| 场景 | 识别层 | 错误语义 / 文案 | 副作用 |
|---|---|---|---|
| 额外工作负载与云容器镜像不兼容（手动设置） | agent-api `createOperation`（早于互斥区与账号锁定） | `workload is incompatible with selected container: <workload.name>` | 不锁定 `CloudHost.githubAccountId`、不创建 `CloudHostSetupOperation`、不安装任何工作负载 |
| 额外工作负载与云容器镜像不兼容（存量操作/重试执行期） | agent-api `runWorkloadStep` | 同上 | `workload` 步骤 FAILED → 操作 FAILED，可重试 |
| 额外工作负载 ID 非法 ObjectId / 不存在/不可见/非 standard | agent-api `createOperation`（早于互斥区与账号锁定）/ `runWorkloadStep` | 统一 `工作负载不存在或不支持安装`（`workloadIds` 先做 `isValidObjectId` 校验，避免 Mongoose `CastError`） | 创建前拒绝零副作用（不锁定账号/不建操作/不安装）；执行期拒绝不安装，不产生部分成功步骤 |
| 当前镜像的 Github 预制项未配置 | agent-api `createOperation` / `runWorkloadStep` | `Github 工作负载未配置` | 不安装、不产生部分安装 |
| `github-nixos` 参数缺失/非法 | cloud-controller `workload-plan` | 沿用 `400 INVALID_WORKLOAD: unknown parameter: <key>` / `invalid value for parameter <key>` | 安装失败（修复后正常参数不再触发） |
| `github-nixos` 原生 `gh` 缺失 / PATH 未命中 wrapper / 直通校验失败 | 工作负载脚本 | 非零退出，stderr 指明原因（含 PATH 顺序未满足时提示更新/重建 NixOS 镜像） | `workload:result failed` 记录日志；不写错误包装或已写包装但硬校验失败 |
| Docker 镜像地址非法 | 工作负载脚本 | 非零退出（协议前缀非法 exit 2；含非法字符 exit 2），stderr 指明地址与原因 | 不写 `/etc/docker/daemon.json` |
| Docker 配置未生效 / dockerd 未就绪 | 工作负载脚本 | 非零退出，stderr 输出未生效地址或日志尾部 | 保留现状，失败可见 |
| Playwright 浏览器安装失败或不可启动 | 工作负载脚本 | 非零退出，stderr 指明失败环节 | 不静默成功 |
| Aspire 依赖未就绪 / 地址未配置 | 工作负载脚本 | 非零退出（依赖未就绪 exit 1；地址未配置 exit 2），stderr 输出明确中文原因 | 不下载/不安装 |
| 存量刷新命中管理员定制/已删除项 | admin-api 迁移 | 不抛错；结构化 `warn`/`info` 日志事件 `customized_skipped` / `missing_skipped` | 不修改数据 |

### 3.5 鉴权与多租户边界

- **GraphQL 与设置服务**：`setupCloudHostGithubProject`、`installCloudHostWorkload`、`cloudHostWorkloads` 继续沿用 `requireCloudHost` / `actorFilter` 的归属与工作区可见性校验；只读工作区/只读角色拦截口径不变；新增的镜像兼容校验只做收窄（拒绝不兼容项），不放宽任何权限。
- **目录可见性**：`presetKey` 仅作为可见项的派生字段输出，不绕过 `visibleFilter(tenantId)`；隐藏工作负载仍不可见。
- **凭据边界**：wrapper 只经本机 `agent-gear github-token` 申请项目级 token，token 仅进单次 `gh` 子进程 env；不落盘、不进 argv、不进日志、不进错误文案；失败降级原生 `gh`。安装脚本的直通校验使用 `ZAG_GH_WRAPPER_SKIP_TOKEN=1`，不触发项目识别/凭据申请/网络。
- **脚本特权边界**：NixOS 脚本写系统级文件（`/usr/local/bin`、`/etc/profile.d`、`/etc/docker`）沿用 `SUDO=sudo; command -v sudo || SUDO=` 口径；不新增 root 执行要求，不打印敏感内容；Docker 非平台配置备份/保留避免破坏管理员配置。
- **多租户**：无新增集合/字段/租户维度；存量迁移由 admin-api 全局执行，仅作用于预制定义，不涉及租户数据。

## 4. 数据模型

### 4.1 数据库

**无新增或修改集合结构、字段类型与索引。** 仅更新 `cloudworkloads` 预制定义数据并新增迁移账本记录：

| 集合 | 写方 | 变更 |
|---|---|---|
| `cloudworkloads` | admin-api（迁移 030，暂定） | 刷新 4 条 NixOS 预制项（`github-nixos` / `playwright-nixos` / `docker-nixos` / `aspire-nixos`）的 `initScript` 为修复版本；为 `github-nixos` 补齐 `paramSchema` 中缺失的 `repoFullName`（label `仓库`，TEXT，默认 `''`）与 `targetPath`（label `Clone 前缀地址`，TEXT，默认 `/home/worker/workspace`，与现网 Ubuntu `github` 经 007→008→012 收敛后的最终定义一致，不采用 007 初版 `/root/workspaces/{repo}` / `Clone 目标路径`）；其余 `playwright-nixos` / `docker-nixos` / `aspire-nixos` 已有参数 key 保持，仅当缺失时补齐定义（不覆盖管理员修改的默认值）；`name` / `presetKey` / `dependsOnWorkloadIds` / `workloadKind` / `isPreset` / `visibility` / `visibleTenantIds` 不变 |
| `admin_migrations` | admin-api runner | 记录新迁移执行（名称暂定 `030-nixos-preset-fixes`；与 #971 协调最终编号） |
| `cloudhosts` / `cloudcontainers` | 各自唯一写方 | 无变更；`containerKey` 快照、`installedWorkloads`、`workloadPlan` 语义不变 |
| `cloudworkloadlogs` | cloud-controller | 无变更；历史执行记录不回溯修改 |

数据不变量：

1. 迁移 028 保持不可变（含既有导出脚本常量与单测）；全新部署按 `028 → 030`（或合并后的刷新迁移顺序）收敛，存量升级由同一刷新迁移收敛，两者最终脚本与参数一致。
2. 刷新只处理 `workloadKind='standard'` 且 `presetKey` 命中的目标 NixOS 预制项；不触碰 Ubuntu 预制项、`container` 镜像定义、Harness 与自定义工作负载。
3. 管理员定制保护：`initScript` 不等于 028 历史脚本字节（或协同场景下不等于已知历史版本集合）即视为已定制，跳过该条目的脚本与参数更新并记录告警；管理员已修改的参数默认值保持。
4. 已删除预制项（按 `presetKey` 查不到）跳过，不重建。
5. 幂等：已是目标脚本且参数已齐备时无写入；重复执行结果稳定。
6. `CloudHostWorkloadItem.presetKey` 为派生读模型，不落库；`cloudworkloads.presetKey` 既有字段不变。

### 4.2 缓存

无新增 Redis key、无缓存失效链路变更；`cloudworkloads` 只读目录与 `cloudHostWorkloads` 读取路径沿用既有查询，无缓存层变化。

## 5. 核心机制设计

### 5.1 NixOS 预制工作负载脚本版本化与存量刷新

**版本管理**：028 中既有 NixOS 脚本常量作为不可变历史版本保留（用于字节精确匹配指纹）；本提案定义修复后的当前版本常量。`playwright-nixos` 与 #971 的最终脚本合并为同一版本，迁移匹配集合包含 028 历史脚本与（若 #971 先合入）其刷新版本，具体见 §6.2。

**刷新判定**（按 `presetKey` 查询，缺失则记录 `missing_skipped` 跳过）：

```mermaid
flowchart TD
    A[按 presetKey 查询 NixOS 预制项] --> B{存在?}
    B -->|否| C[记录 missing_skipped，跳过不重建]
    B -->|是| D{initScript 字节匹配已知历史版本?}
    D -->|否| E{initScript 已是当前目标版本?}
    E -->|否| F[记录 customized_skipped，保留管理员脚本/参数]
    E -->|是| G[检查并补齐缺失参数]
    D -->|是| H[更新 initScript 为当前目标版本]
    H --> G
    G --> I{有变更?}
    I -->|是| J[markModified 并 save，记录 refreshed]
    I -->|否| K[记录 already_current]
```

**参数合并策略**：

- `github-nixos`：按 key 合并现网最终 `GITHUB_PARAM_SCHEMA`（`repoFullName`：label `仓库`、TEXT、options `[]`、默认 `''`；`targetPath`：label `Clone 前缀地址`、TEXT、options `[]`、默认 `/home/worker/workspace`），缺失 key 追加，已存在 key 不覆盖（保护管理员改过的默认值）。
- `playwright-nixos` / `docker-nixos` / `aspire-nixos`：确保各自既有参数 key（`playwright_download_host` / `docker_registry_mirrors` / `aspire_cli_url`）存在，缺失时按定义补齐，不修改已有默认值（`playwright_download_host` 默认值变更归 #971）。
- 仅当脚本未定制或已是目标版本时处理参数；脚本已定制则整条跳过并告警。

**迁移注册与顺序**：新迁移在 admin-api 启动时由既有 runner 执行，失败不阻断并下次重试；在迁移数组中的注册顺序须位于 028 之后（若 #971 的 029 同时存在，则 `028 → 029(#971) → 030(#972)`），确保新部署与存量升级最终一致。

### 5.2 `github-nixos` 参数定义、gh 凭据 wrapper 与 PATH 顺序

#### 5.2.1 共享 wrapper 模板（单源行为，双镜像参数化）

`GH_WRAPPER_SCRIPT` 的 token 申请/降级/SKIP 逻辑必须单源维护，避免 Ubuntu 与 NixOS 分叉：

- 抽取参数化 wrapper 生成能力：入参为默认原生 `gh` 路径（`realGh`）与兜底路径（`fallbackRealGh`），输出与现有 024 `GH_WRAPPER_SCRIPT` 同结构的脚本；Ubuntu 默认参数保持 `/usr/bin/gh` 与 `/usr/local/bin/gh.zag-real`，输出与现网**逐字节一致**（不破坏 024 字节匹配测试与既有行为）。
- NixOS 参数：`realGh = /nix/var/nix/profiles/default/bin/gh`，`fallbackRealGh = /usr/local/bin/gh.zag-real`。
- wrapper 内容关键不变量：第 2 行 marker `# zag-gh-wrapper:v1`；`REAL_GH="${ZAG_GH_REAL:-<realGh>}"`，不可执行时回退 `<fallbackRealGh>`，仍不可用则 stderr 提示并 exit 127；`ZAG_GH_WRAPPER_SKIP_TOKEN` 非空直接 `exec "$REAL_GH" "$@"`；`AGENT_GEAR` 解析顺序 `$ZAG_AGENT_GEAR_BIN` → `command -v agent-gear` → 固定候选绝对路径；`agent-gear github-token </dev/null` 退出码 0 且输出为单行无空白 ≤4096 字符才注入 `GITHUB_TOKEN`；非 3 退出码仅 stderr 一行提示；最终 `exec "$REAL_GH" "$@"`；token 仅进单次子进程 env。

#### 5.2.2 `GITHUB_NIXOS_SCRIPT` 安装契约

```mermaid
sequenceDiagram
    participant S as GITHUB_NIXOS_SCRIPT (worker)
    participant FS as /usr/local/bin/gh
    participant PATH as 命令解析 PATH
    participant W as gh wrapper
    participant R as 原生 gh (Nix profile)
    participant AG as agent-gear github-token

    S->>R: 定位真实原生 gh（排除 /usr/local/bin/gh）
    alt 原生 gh 缺失
        S-->>S: stderr 错误，exit 1
    end
    S->>FS: 若既有文件非本平台 wrapper → 移为 gh.zag-real
    S->>FS: 写入最新 wrapper（quoted heredoc）+ chmod 0755
    S->>PATH: command -v gh 必须等于 /usr/local/bin/gh
    S->>W: ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version
    W->>R: SKIP 直通 exec --version
    R-->>S: 版本输出成功
    Note over S,FS: 任一硬校验失败 → 非零退出（不静默成功）
    R-->>W: 运行时调用
    W->>AG: 按当前目录项目申请项目级 token
    AG-->>W: token 或失败
    W->>R: env GITHUB_TOKEN=<token> exec gh "$@" / 失败降级 exec gh "$@"
```

- 真实 `gh` 解析：优先 `/nix/var/nix/profiles/default/bin/gh`（Nix 默认 profile）；若不存在，再从 `PATH` 查找并排除 `/usr/local/bin/gh` 自身；两者均不可用则失败。
- 写入 wrapper 时使用不展开变量的 heredoc，防止 `${ZAG_GH_REAL}` 等被安装脚本提前展开；写系统文件经 `${SUDO}`。
- 硬校验必须包含：marker 存在、`command -v gh` 等于 `/usr/local/bin/gh`、`ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version` 成功。**幂等早退分支不得仅凭 marker 提前成功**（参考 024 早退分支未校验 PATH 的缺口），必须同样执行上述 PATH 与 SKIP 硬校验；PATH 顺序不满足时（旧镜像）失败并在 stderr 给出「请更新/重建 NixOS 工作容器镜像」的可定位提示。

#### 5.2.3 worker-nixos 三端 PATH 顺序

要求以下三处 PATH 中 `/usr/local/bin` 必须位于 `/nix/var/nix/profiles/default/bin` 之前（保持与 #971 §3.3 三端一致契约同序，不另起一套顺序）：

| 作用面 | 位置 | 修复要求 |
|---|---|---|
| 镜像默认环境 | `Dockerfile` `ENV PATH` | `/usr/local/sbin`、`/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`；保留 `/run/wrappers/bin` 在最前；#971 引入的托管/用户 profile 目录同样置于系统默认 profile 之前 |
| 登录 shell | `/etc/profile` 中 `export PATH=...` | 与镜像默认环境同序；保留 `/etc/profile.d/*.sh` 加载 |
| 入口进程 | `entrypoint.sh` `WORKER_PATH` | 与上述同序；nvm/pnpm 全局 bin/用户 bin/`/usr/local/bin` 均先于 `/nix/var/nix/profiles/default/bin`，保证 `run_as_worker` 下工作负载脚本与 agent-gear 子进程解析一致 |

约束：

- `/usr/local/bin/pnpm`（系统预装固定版本）先于 Nix profile 中的同名命令，符合既有「固定版本 pnpm」意图；Node.js、Docker、git 等仍解析到 Nix profile，行为不变。
- 存量运行中容器若仍使用旧镜像，其入口已固定旧 PATH；脚本硬校验会明确失败，需重建/更新 NixOS 云容器镜像后生效（不提供静默降级，避免伪造凭据注入生效）。

### 5.3 GitHub 项目设置链路：镜像兼容校验与预制项标识

#### 5.3.1 服务端镜像兼容校验

- **校验位置**：
  1. `CloudHostGithubService.createOperation`：对 `workloadIds`（`setupWorkloadIds`）中额外工作负载的 ID 合法性、可见性、`workloadKind === 'standard'` 与镜像兼容校验必须**全部位于进入 `mutex.runExclusive` 及锁定 `CloudHost.githubAccountId` 之前**（早于现有账号锁定 `CloudHost.updateOne` 与 `CloudHostSetupOperation.create`）；任一校验失败直接抛错，**拒绝请求零副作用**（不锁定账号、不创建操作、不安装任何负载）。非法 ObjectId 先以 `isValidObjectId` 拦截并统一抛 `工作负载不存在或不支持安装`，不进入目录查询，避免 Mongoose `CastError`。
  2. `runWorkloadStep`：安装每个额外工作负载前再次校验（防御存量操作、重试、操作创建后目录定义变更），不兼容使 `workload` 步骤 FAILED。
- **校验口径**（与 `CloudHostWorkloadService.createInstallOperation` 现有镜像兼容校验同源）：
  - 解析 host `containerKey`：`CloudHost.containerKey` 非空则使用，否则回退 `ubuntu-container`（历史行口径）。
  - 通过 `cloudWorkloadCatalog.listAllUnfiltered()` + `resolveWorkloadContainerKeyMap` 计算每个工作负载直接或传递依赖的容器镜像 slug；`null` 表示不限镜像的通用负载（兼容任意镜像）。
  - 额外工作负载需满足：先校验合法 ObjectId；存在且对当前租户可见（沿用 `findById(id, tenantId)`）；`workloadKind === 'standard'`（容器类与 harness 不可作为额外 standard 安装，沿用既有拒绝语义 `工作负载不存在或不支持安装`）；派生镜像为 `null` 或等于 host `containerKey`；否则抛 `workload is incompatible with selected container: <name>`。
  - 与固定 Github 预制项相同的 ID 跳过（固定项由 `findGithubPreset(containerKey)` 单独安装）；`workloadIds` 去重保序。
- **抽取共享判定**：建议将「工作负载与 host 镜像兼容」判定收敛为共享函数/服务方法，供 `CloudHostWorkloadService` 与 `CloudHostGithubService` 复用，避免两处规则漂移。

#### 5.3.2 预制项标识与前端锁定

- **服务端标识**：`CloudHostWorkloadCatalogItem` 与 `CloudHostWorkloadItem` 增量 `presetKey: string | null`（来自 `cloudworkloads.presetKey`）；`cloudHostWorkloads` 与 `cloudHostWorkloadCatalog` 均输出。
- **前端统一判定**：将 `isGithubPresetWorkload` 作为唯一判定函数，被 `useGithubProjectForm` 与 `GithubProjectSetupDialog` 共用（消除对话框内重复硬编码）：
  - 优先：`workload.isPreset === true` 且 `workload.presetKey ∈ { 'github', 'github-nixos' }`；
  - 回退（旧服务端未返回 `presetKey`）：`workload.isPreset === true` 且 `workload.name ∈ { 'Github', 'Github (NixOS)' }`；
  - 其他情况 `false`。
- **列表过滤**：`cloudHostWorkloads` 返回 `STANDARD` 与 `HARNESS` 全量可安装项，但 `setupCloudHostGithubProject` 仅接受 `standard` 额外负载；`GithubProjectSetupDialog` 的工作负载勾选列表仅展示 `workloadKind === 'STANDARD'` 的项（Harness 不在此列表展示/勾选），避免用户勾选 Harness 后被服务端拒绝；服务端仍为类型与兼容性最终边界。
- **锁定行为**：`useGithubProjectForm` 通过 `workloads.find(isGithubPresetWorkload)` 取当前镜像对应的预制项 ID（`cloudHostWorkloads` 已按 host `containerKey` 过滤，NixOS 容器只包含 `Github (NixOS)`）；该 ID 固定置于 `selectedWorkloadIds` 首位且不可取消；`GithubProjectSetupDialog` 对应项复选框禁用勾选并展示「预制」徽标。
- **提交边界**：前端仅提交服务端返回列表中的项；服务端 `createOperation` / `runWorkloadStep` 的镜像兼容校验为最终边界，不依赖前端过滤。

### 5.4 Playwright / Docker / Aspire (NixOS) 能力补齐

各脚本行为契约见 §3.3，关键设计点如下：

**Playwright (NixOS)**

- 安装链：Node.js/pnpm 就绪校验 → `PLAYWRIGHT_DOWNLOAD_HOST` 取值（环境变量 > `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` > 空，空则 `exit 2` 并给出参数指引；脚本不内置默认值，参数默认值由 `paramSchema` 单源管理并与 #971 协调）→ 持久化 `PLAYWRIGHT_DOWNLOAD_HOST` 到 `/etc/profile.d/playwright.sh` 并导出当前进程 → pnpm 全局安装 Playwright → 受控 Nix 安装 Chromium（失败即中止）→ 定位并校验 Chromium 可执行绝对路径 → 将 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 写入 `/etc/profile.d/playwright.sh` 并导出当前进程（确保 profile 文件最终同时包含两项导出，且路径写入发生在 Chromium 解析之后）→ 硬校验。
- 浏览器可运行校验采用两层：`"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version` 验证可执行与动态库可加载；再通过全局 Playwright 模块以 `executablePath` headless 启动 Chromium 并关闭，验证 Playwright 实际可驱动该浏览器。全局模块经 `pnpm root -g` / `NODE_PATH` 解析（不假设 node 自动解析全局包）；容器 headless 启动按需传 `--no-sandbox`；启动校验设置超时（避免挂起）且失败非零退出。
- 幂等锚点：Playwright 可用且 Chromium 可执行路径存在、可执行、版本校验通过时，确认两项导出完整（缺 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 时重新解析并写入）后成功退出；不重复安装/下载。
- 与 #971 合并：受控 Nix profile 安装命令、默认下载源与脚本常量以合并后的单一最终脚本为准，本提案不引入与 #971 冲突的默认值口径。

**Docker (NixOS)**

- 复用 Ubuntu V6 的地址解析/非法字符校验/托管配置判定/备份与清理/重启与生效硬校验语义，脚本按 NixOS 环境适配 `DOCKER_BIN` / `DOCKERD_BIN` 绝对路径与 `sudo` 写入。
- 关键差异：NixOS 镜像的 `docker` 可能位于 `/usr/bin/docker` 兼容软链或 Nix profile，脚本以 `command -v` 解析后固定使用；`dockerd` 启动参数保持 `-G worker`，就绪判定与失败日志保持既有口径。
- 硬校验放在 `docker buildx version` 之后，确保校验失败在脚本结尾显式失败。

**Aspire (NixOS)**

- 前置依赖校验放在幂等分支与下载之前（与 Ubuntu V2 同序），确保未就绪时不进行下载或误报已安装。
- 幂等分支同时补全 `/usr/local/bin/aspire` 软链与 `/etc/profile.d/aspire.sh`，解决历史已安装但系统入口/登录 shell 缺失的问题。
- 安装布局保持 `$HOME/.local/bin/aspire`；软链经 `${SUDO}` 创建；`/etc/profile.d/aspire.sh` 写入 `export PATH="$HOME/.local/bin:$PATH"` 并设为可读；当前进程导出 PATH 后再做 `aspire --version` 硬校验。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策点 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 存量修复方式 | 修改已执行的 028 迁移脚本 | 028 不可变，新增幂等刷新迁移按字节匹配刷新 | **新增迁移（暂定 030）** | 符合仓库既有迁移演进模式；新部署与存量升级一致；保护管理员定制与已删除项 |
| gh wrapper 复用方式 | 在 NixOS 脚本复制一份 wrapper 文本 | 抽取参数化共享模板，Ubuntu 输出字节不变，NixOS 仅覆盖默认 `REAL_GH` | **参数化共享模板** | marker / SKIP / token 获取/降级逻辑单源，避免双份分叉；保持 Ubuntu 兼容测试 |
| NixOS 原生 gh 定位 | 依赖 `command -v gh` 首次解析 | 显式默认 `/nix/var/nix/profiles/default/bin/gh`，并排除 wrapper 自身回退查找 | **显式 Nix profile 路径优先** | PATH 调整后 `command -v gh` 指向 wrapper，不能用于定位原生 gh；显式路径避免递归 |
| PATH 修复范围 | 仅改入口 `WORKER_PATH` | `Dockerfile ENV PATH`、`/etc/profile`、`entrypoint.sh` 三端同序 | **三端同序（与 #971 一致）** | 覆盖非登录终端（如 `kubectl exec`）与登录 shell、agent-gear 子进程；与 #971 契约对齐避免二次修改 |
| GitHub 预制项标识 | 前端按 `name === 'Github' \|\| name === 'Github (NixOS)'` 硬编码 | GraphQL `CloudHostWorkloadItem` 增量 `presetKey` + 前端旧服务端名称回退 | **服务端标识优先 + 名称回退** | 避免依赖可展示名称字符串；增量可选字段向后兼容；旧服务端滚动升级期间仍可用 |
| 镜像兼容校验位置 | 仅执行期校验 | 操作创建前快速失败 + 执行期再次校验 | **两阶段校验** | 创建前拒绝避免孤儿操作与部分安装副作用；执行期防御存量操作/重试/目录变化 |
| 兼容判定实现 | 两服务各自实现 | 收敛为共享镜像兼容判定方法，复用 `resolveWorkloadContainerKeyMap` | **共享判定** | 与 `installCloudHostWorkload` 错误文案/规则一致，避免漂移 |
| Playwright 浏览器校验 | 仅 `playwright --version` / 仅检查文件存在 | 可执行文件 `--version` + Playwright headless 启动 Chromium 冒烟校验 | **两层硬校验** | 直接覆盖「缺少浏览器或动态库」的真实失败模式 |
| Docker 配置归属判定 | 直接覆盖 `/etc/docker/daemon.json` | 托管格式正则判定；非托管先备份后写入；清空仅删托管配置 | **托管判定 + 备份保留** | 与 Ubuntu V6 语义一致，避免破坏管理员自定义 Docker 配置 |
| Aspire 可用性 | 仅导出当前进程 PATH | 创建 `/usr/local/bin/aspire` 软链 + `/etc/profile.d/aspire.sh` 持久化 | **系统入口 + profile 持久化** | 登录/非登录 shell 与后续工作负载均可用；幂等分支同时补齐历史缺失 |
| 与 #971 协同 | 各自独立新增迁移并修改 `playwright-nixos` | 协调编号与脚本：`028 → 029(#971) → 030(#972)`；`playwright-nixos` 合并为单一最终脚本与单次刷新条目 | **协同合并** | 避免重复编号、脚本文本互相覆盖或旧版本回灌 |

### 6.2 与并行 Issue #971 的协同约束

| 协同项 | 约定 |
|---|---|
| 迁移编号 | #971 计划使用 `029-nixos-runtime-refresh`；本提案暂定 `030-nixos-preset-fixes`。两者同时在库时注册顺序固定为 `028 → 029(#971) → 030(#972)`；若 #971 最终编号变化，按实际合入顺序顺延/合并，禁止重复编号，禁止修改 028 |
| `playwright-nixos` 最终脚本 | 两个提案共同修改同一脚本，必须合并为**单一最终脚本**：同时满足 #971 的受控特权 Nix profile 安装、公开国内镜像默认/覆盖口径与 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 配置，以及本提案的去吞错、可执行路径/Playwright 启动硬校验、幂等与 `playwright.sh` 双导出。迁移刷新对 `playwright-nixos` 的匹配集合包含 028 历史脚本及（若先合入）对方刷新版本，后合入方必须识别先合入方的目标脚本并将其视为未定制刷新，禁止回灌旧脚本 |
| PATH 顺序 | 两端要求一致：`/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`（#971 进一步要求托管/用户 profile 目录先于系统默认 profile）；实现合并时保留同一份三端 PATH 顺序，不出现两套定义 |
| `github-nixos` / `docker-nixos` / `aspire-nixos` 脚本 | 归属本提案完整补齐；#971 仅保证运行期基线与 PATH 兼容，不改这三条脚本的最终能力语义 |
| 参数默认值 | `playwright-nixos` 的 `playwright_download_host` 默认值变更归 #971；本提案迁移只补齐缺失参数，不覆盖已有默认值 |

### 6.3 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 cloud-controller `normalizeProvidedParams` / 依赖展开 / `workload:run` 下发 | 无协议变更；修复依赖 `github-nixos` 参数定义与脚本内容 |
| 依赖 | 既有 `agent-gear github-token` 子命令与容器凭据端点 | 项目级凭据申请/降级行为复用；不新增凭据通道 |
| 依赖 | 既有 `CloudWorkloadCatalog` / `resolveWorkloadContainerKeyMap` / `CloudHostWorkloadService` 镜像兼容规则 | 复用同一目录与依赖图解析；无新集合/字段 |
| 依赖 | `worker-nixos` 镜像重新构建与发布 | PATH 顺序修复需新镜像生效；存量云容器需重建/更新镜像；旧容器硬校验失败提示可定位 |
| 依赖 | 并行 Issue #971 协同 | 迁移编号、PATH 三端顺序与 `playwright-nixos` 最终脚本按 §6.2 协调 |
| 约束 | 历史迁移不可变 | 不修改 028 与既有迁移测试；新迁移只做幂等数据刷新 |
| 约束 | 管理员定制保护 | 脚本字节不匹配即跳过并告警；参数已有 key 不覆盖；已删除项不重建 |
| 约束 | 权限与只读边界 | 不新增/放宽权限；只读工作区拦截口径不变；前端过滤不是安全边界 |
| 约束 | 日志与可观测性 | 迁移使用结构化 pino logger（`logger.child`），禁止 `console`；不输出脚本全文/凭据 |
| 约束 | 领域模型同步 | 与方案同一分支、同一 PR 更新 `docs/knowledges/domain/` 相关文档；PR 描述列出受影响文件 |

## 7. 非功能需求

### 7.1 性能

- 存量刷新迁移在 admin-api 启动阶段一次性执行，仅按 `presetKey` 查询 4 条目标文档，逐条内存字节比较；无变更不写库，重复启动为常数级查询开销。
- 镜像兼容校验复用已有 `cloudWorkloadCatalog.listAllUnfiltered()` 与依赖图解析结果，单次请求内完成；操作创建前校验不增加额外远程调用。
- 工作负载脚本保持幂等锚点：已就绪环境跳过重复下载/安装/重启，减少云容器初始化耗时；Docker 配置未变更时不重启守护进程。
- Playwright 启动冒烟校验设置超时上限，避免浏览器异常导致安装挂起。

### 7.2 安全

- 项目级 GitHub token 仅注入单次 `gh` 子进程环境，不落盘、不进 argv/日志/错误文案；获取失败降级原生 `gh` 且不改变退出码语义；安装期直通不触发凭据申请或网络。
- `github-nixos` wrapper 安装显式排除 wrapper 自身作为真实 `gh`，防止递归执行；PATH 未命中 wrapper 时硬校验失败而非静默成功。
- 镜像兼容校验在服务端操作创建与执行两阶段强制；不兼容负载在创建前即拒绝，不产生部分安装副作用。
- Docker 镜像地址严格校验协议前缀与非法字符，防止 JSON 注入/畸形配置；非平台配置先备份后写入或保留，不误删管理员配置。
- 所有接口沿用既有云容器归属、工作区可见性与只读拦截；不泄露凭据、上游响应、内部路径或仓库存在性。

### 7.3 可观测性

- 刷新迁移使用 `logger.child({ component: 'migration/030-nixos-preset-fixes' })` 结构化日志：记录 `presetKey` 与事件 `script_refreshed` / `params_refreshed` / `already_current` / `customized_skipped` / `missing_skipped`，不输出脚本全文或参数敏感内容；失败按 runner 语义记录 `err` 字段。
- 工作负载脚本失败输出可定位 stderr（含非法地址、未就绪依赖、未生效镜像、未命中 wrapper、浏览器不可用等），由 cloud-controller 既有 `workload:result failed` 与 `cloudworkloadlogs` 记录。
- 不新增高频 span 或 SSE 频道；`cloud-host-github` 既有结构化日志（`githubLogger`）与 `setup-operation-retry-conflict` 等事件口径不变。

### 7.4 兼容性与回滚

- GraphQL 仅追加可选 `presetKey`；旧前端不受影响，旧服务端缺少该字段时前端按名称回退识别。
- Ubuntu 镜像、Ubuntu 预制工作负载、既有云容器与工作流零改动；028 不可变；新迁移仅刷新未定制 NixOS 预制项。
- 存量 NixOS 云容器需重建/更新 `worker-nixos` 镜像以获得 PATH 顺序修复；旧镜像下 `github-nixos` 安装硬校验失败并给出明确提示，不静默降级。
- 回滚时可回退应用版本与新增迁移记录（或保留已刷新脚本数据，不改变 schema）；无数据库结构变更，无不可逆数据迁移。

## 8. 验收标准（技术）

- [ ] 技术方案评审通过，PRD 与本提案一致；领域模型文档（40-云资源与Harness 上下文概览与聚合实体、A0-GitHub集成上下文概览与聚合实体）已同步且与最终契约/实现一致。
- [ ] `contracts/cloud-host.graphql` 仅增量 `CloudHostWorkloadItem.presetKey: String`；前端 Codegen、`graphql:check` 与 TypeScript strict 构建通过；其余契约零变更。
- [ ] `github-nixos` 具备与现网 Ubuntu `github` 最终口径一致的 `repoFullName`（label `仓库`，默认 `''`）/ `targetPath`（label `Clone 前缀地址`，默认 `/home/worker/workspace`）定义（非 007 初版 `/root/workspaces/{repo}` / `Clone 目标路径`）；NixOS 云容器「配置 GitHub 项目」与 GitHub Issue 联动准备项目工作目录可传入参数并通过 `normalizeProvidedParams` 校验，不再出现 `unknown parameter: repoFullName`。
- [ ] `github-nixos` 脚本复用同源 `GH_WRAPPER_SCRIPT` 行为（marker v1、SKIP 旁路、项目级 token 申请与失败降级、token 仅进子进程 env），`REAL_GH` 默认 `/nix/var/nix/profiles/default/bin/gh`，结尾与幂等早退分支均包含 marker、PATH 命中 wrapper、SKIP 版本三项硬校验；Ubuntu `GH_WRAPPER_SCRIPT` 输出字节不变。
- [ ] `worker-nixos` 镜像 `ENV PATH`、`/etc/profile`、`entrypoint.sh` 三端 PATH 均满足 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`，与 #971 PATH 契约同序；`command -v gh` 在安装后命中 `/usr/local/bin/gh`；既有 Node.js/pnpm/Docker 解析不回归。
- [ ] `CloudHostGithubService.createOperation` 的 `workloadIds` 合法性（含非法 ObjectId 归口 `工作负载不存在或不支持安装`）、可见性、standard 类型与镜像兼容校验全部位于进入互斥区及锁定 `CloudHost.githubAccountId` 之前，拒绝请求零副作用；执行期再次校验；不兼容返回 `workload is incompatible with selected container: <name>` 且不产生部分安装；与 `CloudHostWorkloadService` 兼容判定同源。
- [ ] 前端 `isGithubPresetWorkload` 优先按 `presetKey`（`github` / `github-nixos`）识别并兼容旧服务端名称回退；NixOS 云容器弹窗锁定 `Github (NixOS)`，Ubuntu 云容器锁定 `Github`；对话框不再硬编码单一名称。
- [ ] `PLAYWRIGHT_NIXOS_SCRIPT` 无 `|| true` 吞错；`PLAYWRIGHT_DOWNLOAD_HOST` 取值为环境变量 > 参数 > 空（空则 `exit 2`，不内置默认值）；先持久化下载地址、Chromium 安装并解析路径后再持久化 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`；硬校验 Chromium 可执行与 Playwright 可启动 Chromium（全局模块解析 + headless/`--no-sandbox` 兼容）；`playwright --version` 校验通过；幂等。
- [ ] `DOCKER_NIXOS_SCRIPT` 对齐 Ubuntu V6：协议前缀与非法字符校验、托管配置判定与清理、非托管备份/保留、配置变更重启、`docker info` 镜像加速生效硬校验、空地址清理硬校验、buildx 校验。
- [ ] `ASPIRE_NIXOS_SCRIPT` 前置校验 .NET 与 Docker 就绪（中文错误 + 非零退出）、幂等分支仅在 `$HOME/.local/bin/aspire` 可执行时补建 `/usr/local/bin/aspire` 软链并补写 `/etc/profile.d/aspire.sh`（单引号延时展开 `$HOME`）、安装后创建软链与 profile、`aspire --version` 硬校验、下载地址未配置快速失败。
- [ ] 新增迁移（暂定 `030-nixos-preset-fixes`）未修改 028；按 `presetKey` 刷新未定制脚本与缺失参数、管理员定制跳过告警、已删除不重建、无关工作负载不变、重复执行幂等；新部署与存量升级最终一致；与 #971 的迁移编号与 `playwright-nixos` 最终脚本按 §6.2 协调无冲突。
- [ ] 迁移使用结构化 logger、无 `console.*`；不输出脚本全文/凭据；PR 描述列出受影响领域模型文档。

## 9. 相关文档

- 产品方案（PRD）：[[../../product/draft/20270102-nixos-preset-workloads-fix.md]]
- 关联契约：`contracts/cloud-host.graphql`、`contracts/cloud-controller-websocket.md`
- 领域模型：
  - [[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]
  - [[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]
  - [[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]]
  - [[../../knowledges/domain/A0-GitHub集成/01-聚合与实体.md]]
- 既有方案参考：
  - [[20261230-feat-worker-image-selection.md]]（容器基础镜像工作负载与 NixOS 预制项播种）
  - [[20261118-feat-github-project-token.md]]（项目级 GitHub token 与 gh wrapper）
- 协同方案：Issue [#971](https://github.com/Deliay/z-agent-gear/issues/971)（NixOS 云容器运行期环境修复：镜像源 / 受控 Nix profile / PATH 基线 / Playwright 脚本协同）
- 需求来源：[Deliay/z-agent-gear#972](https://github.com/Deliay/z-agent-gear/issues/972)
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../AGENTS.md]]
