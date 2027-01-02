---
description: NixOS 云容器运行期环境修复技术提案：内网 npm/pnpm 源生效、单用户 Nix 特权 profile 安装与 PATH 优先级、锁定运行期 nixpkgs 本地 Flake Registry、nix-ld 默认回退与存量预制脚本幂等刷新
type: Permanent
---

# NixOS 云容器运行期环境修复 - 技术提案

**功能名称**: NixOS 云容器运行期环境修复
**关联 PRD**: [20270102-worker-nixos-runtime-fixes.md](../../product/draft/20270102-worker-nixos-runtime-fixes.md)
**技术提案版本**: v1.0
**创建日期**: 2027-01-02
**作者**: ZeroAsh Team
**feat-branch**: `feature/20270102-worker-nixos-runtime-fixes`
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`

---

## 1. 概述

### 1.1 背景

NixOS 基础镜像（`nixos-container`）与 7 条 NixOS 预制标准工作负载已随 20261230 方案上线，但在真实容器运行环境中存在四类阻断性缺陷（GitHub Issue #971）：

1. 镜像把内网 registry 写入 `/etc/npmrc`，但 `pnpm` 不读取 `/etc/npmrc`，Nix 预装 `npm` 的 `globalconfig` 又指向 `/nix/store` 内的只读配置；同时 NixOS 入口在命中预装 `node` 后提前返回，跳过了写用户级 npm 配置。空云存储启动时 `~/.npmrc` 不存在，`agent-gear` 的安装/自升级会访问公网 registry，内网环境下容器无法上线。
2. 基础镜像为单用户 Nix 且无 `nix-daemon`，`/nix/store` 与 `/nix/var/nix` 属主为 root；`agent-gear` 以 `worker`（uid 1000）执行工作负载脚本，直接运行 `nix profile install` 必然权限拒绝。即便安装成功，默认用户 profile 的 bin 目录也不在入口与 `/etc/profile` 的 PATH 中，或排在系统默认 profile 之后，导致 `.NET` / `MongoDB` 安装后立即可执行校验失败、Node.js 多版本被预装 v24 遮蔽、Aspire 的 `~/.local/bin` 在登录 shell 不可见。
3. 运行期 `nixpkgs#...` 未固定 Flake Registry，会访问 GitHub 默认 registry；公网环境受 API 限流、内网环境不可达，并且可能拉到与基础镜像 `nixos-25.05` 不一致的 `nixpkgs-unstable`，导致巨量下载或本地编译。镜像也未提交 `flake.lock`。
4. `nix-ld` 所需的 `NIX_LD` / `NIX_LD_LIBRARY_PATH` 仅由登录 profile 与入口导出，非登录 shell（如 `kubectl exec`）缺少环境变量且无默认回退路径，外部预编译二进制无法运行。

### 1.2 目标

1. 建立 **NixOS 容器运行期环境契约**：内网包源对 worker 进程、`agent-gear` 与工作负载脚本始终生效；Nix 软件包安装以受控特权方式写入独立管理的 worker profile 并高于系统预装 profile；运行期 `nixpkgs` 固定到镜像构建期锁定的本地 store 路径；`nix-ld` 在非登录环境具备默认回退。
2. 更新受影响 NixOS 预制工作负载脚本，使其遵守上述契约并保持幂等锚点与安装后硬校验。
3. 通过幂等迁移将存量环境中未被管理员定制的 NixOS 预制脚本安全刷新到新版本。
4. 扩充镜像构建验证，覆盖空主目录包源生效、worker 身份 Nix 评估与安装路径、非登录环境 nix-ld 三类运行期回归。

### 1.3 范围

**本次范围（做）**：

- `deploy/images/worker-nixos/`：镜像构建期与运行期环境基线、`flake.lock`、Flake Registry 固定、PATH 与 `nix-ld` 回退、入口脚本包源配置。
- `servers/admin-api`：NixOS 预制工作负载脚本版本更新与存量刷新迁移（新迁移编号 029）；不改变 `CloudWorkload` schema、索引与 GraphQL 契约。
- `.github/workflows/build-worker-nixos-image.yml`：镜像构建后验证门禁增加运行期关键行为校验。
- 领域模型文档 `docs/knowledges/domain/40-云资源与Harness/` 同步补充 NixOS 运行期契约事实。

**不在范围（不做）**：

- 不修改 Ubuntu 镜像 `deploy/images/worker/`、Ubuntu 预制工作负载、行动态与现有测试口径；
- 不修改云容器/工作负载/会话的 GraphQL schema、WebSocket 事件、内部 REST 协议与错误码；
- 不重新引入多用户 Nix + `nix-daemon` 架构，不放宽 `/nix/store` 与 `/nix/var/nix` 的系统属主；
- 不改变 `agent-gear` 运行期安装与周期自升级机制，不在镜像层预装 `agent-gear`；
- 不新增云容器、工作负载类型、页面入口或权限模型；
- 不涉及具体实现步骤、任务拆解、测试矩阵与上线单（由下游「实现方案」节点负责）。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Build["镜像构建期（CI 公网/内网均可）"]
        FL["flake.nix + flake.lock\n锁定 nixos-25.05"] --> NI["nix build/install\n系统默认 profile（root 持有）"]
        NI --> REG["/etc/nix/registry.json\nnixpkgs → 本地 store 路径"]
        NI --> LD["nix-ld 默认回退路径\n+ /lib64 或 /lib shim"]
        NI --> NPM["系统预装 nodejs_24 + pnpm 12.16.1"]
    end

    subgraph Runtime["容器运行期（cloud-controller 创建 K8s Job）"]
        EP["entrypoint.sh\nroot PID 1"] --> ENV["worker 运行环境契约\nPATH / npm_config_registry / pnpm_config_registry\n~/.npmrc（空主目录下幂等写入）"]
        ENV --> AG["agent-gear\n以 worker 身份运行并回连控制面"]
        AG --> DISP["工作负载分发\ncloud-controller → workload:run"]
        DISP --> WS["NixOS 预制工作负载脚本\nworker 身份执行"]
        WS --> SUDO["特权边界：sudo\n写入独立 managed profile\n（/nix/var/nix/profiles/zag-worker）"]
        SUDO --> STORE[("/nix/store（root 所有）")]
        REG --> NF["nix 求值解析 nixpkgs\n不访问 GitHub registry"]
        STORE --> NF
        STORE --> LD
    end

    subgraph Upstream["内网依赖"]
        NPMR[(内网 npm-proxy)]
        NIXC[(内网 Nix 二进制缓存)]
    end

    ENV -->|pnpm install/agent-gear| NPMR
    WS -->|npm/pnpm 全局安装| NPMR
    SUDO -->|二进制替换/下载| NIXC
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 基础镜像 | `nixos/nix:2.28.3`（单用户 Nix） | 保持现有运行模式，不引入 `nix-daemon` |
| 包管理与可复现 | Nix Flakes + `flake.lock` + NixOS 25.05 channel | 构建期锁定，运行期本地 Flake Registry |
| 系统工具链 | `worker-env` buildEnv、`nodejs_24`、`pnpm@12.16.1` | 位于 `/home/worker` 之外，PVC 遮蔽下仍可用 |
| 运行期脚本 | Bash + `set -euo pipefail` | entrypoint 与 `cloudworkloads.initScript` |
| 工作负载数据 | MongoDB `cloudworkloads` + `admin-api` 迁移 runner | 仅更新预制行 `initScript`，无 schema 变更 |
| 动态链接兼容 | Nix `nix-ld` + 预构建 loader 与库路径 | 登录/非登录环境均可用 |
| 验证门禁 | GitHub Actions `build-worker-nixos-image.yml` | 构建后容器内运行期行为断言 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `deploy/images/worker-nixos`（构建期） | 系统工具链、`flake.lock`、本地 nixpkgs 来源、`registry.json`、nix-ld 回退、系统 profile 权限 | 构建期完成网络访问；运行期仅使用镜像内内容与内网二进制缓存 |
| `deploy/images/worker-nixos`（入口期） | 幂等建立 worker 包源配置、运行环境变量与 PATH、加载 nix-ld、保活与自升级 | 跳过 nvm 分支仍执行包源配置；PATH 用户/托管 profile 先于系统默认 profile |
| `servers/admin-api`（迁移 028 / 029） | NixOS 预制工作负载脚本定义、版本演进与存量刷新 | 028 播种最新版本；029 对存量按字节精确匹配刷新，管理员定制跳过、已删除不恢复 |
| `cloudworkloads` 数据 | 工作负载脚本与参数 schema | 无字段、索引、权限变更；脚本遵守统一特权安装与校验契约 |
| CI 镜像验证 | 发布前运行期回归门禁 | 空 `/home/worker`、worker 身份、清除 `NIX_LD*` 三类条件 |

---

## 3. API 契约设计

### 3.1 对外 API / GraphQL / 事件

**无变更**：

- 不修改 `contracts/cloud-host.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`；
- 不修改 `contracts/cloud-controller-websocket.md` 的 `/worker` 与内部 HTTP 协议；
- 不新增 GraphQL 字段、错误码、WebSocket 事件或领域事件；
- 鉴权与多租户边界不变：镜像与预制脚本由管理员维护，租户可见性仍按既有 `visibility`/`visibleTenantIds` 与 `nixos-container` 依赖兼容规则裁决，本次不改变任何访问控制。

### 3.2 内部契约一：NixOS 镜像构建参数

镜像构建期契约（均可通过同名 build-arg 覆盖，默认值保持内网优先）：

| 参数 | 阶段 | 契约语义 |
|---|---|---|
| `NPM_REGISTRY` | 运行期注入 | 写入镜像环境并经入口传播给 worker、`agent-gear` 与工作负载脚本 |
| `PNPM_VERSION` | 构建期 | 系统预装 pnpm 版本，与入口 `PNPM_VERSION` 一致 |
| `NIX_SUBSTITUTERS` | 运行期 | Nix 二进制缓存优先顺序，保持内网优先、公网兜底 |
| `NIX_TRUSTED_PUBLIC_KEYS` | 运行期 | 受信任缓存公钥 |
| `NIXPKGS_URL` | 构建期 | nixpkgs 集合来源地址；默认官方 `nixos-25.05` channel 归档，支持替换为内网镜像；`flake.lock` 记录默认锁定结果，使用镜像地址时以覆盖输入方式解析 |

### 3.3 内部契约二：容器运行期环境

容器对 worker 进程（`entrypoint` 子进程、`agent-gear` 与所有工作负载脚本）保证：

| 契约项 | 保证 |
|---|---|
| npm/pnpm 源 | 无论系统是否已预装 node，容器启动阶段幂等写入 worker 用户级 npm 配置并导出 `npm_config_registry` / `pnpm_config_registry`，三者与 `NPM_REGISTRY` 一致；不依赖 `/etc/npmrc` 或 Nix store 内 npm 配置 |
| Nix 软件包解析 | 全局 `/etc/nix/registry.json` 将 `nixpkgs` 指向镜像构建期锁定的本地 store 路径，root 与 worker 执行 `nix` 均解析到同一来源，不访问 GitHub registry |
| 托管 Nix profile | 统一使用独立管理的 worker profile（`/nix/var/nix/profiles/zag-worker`），由 root 经 `sudo` 写入；与系统默认 profile 隔离，避免与 `worker-env` 文件冲突 |
| PATH 优先级 | 运行期 PATH 与 `/etc/profile` 一致：nvm → pnpm 全局 bin → 托管 Nix profile bin → `$HOME/.nix-profile/bin` → `$HOME/.local/state/nix/profile/bin` → `$HOME/.local/bin` → setuid wrappers → `/nix/var/nix/profiles/default/bin` → 系统目录 |
| nix-ld | 镜像内置默认回退 loader/库路径与架构对应 `/lib64`（x86_64）/`/lib`（aarch64）入口；即使进程环境不含 `NIX_LD` / `NIX_LD_LIBRARY_PATH`，外部预编译二进制仍可解析动态链接器与运行库 |
| 权限边界 | `/nix/store` 与 `/nix/var/nix` 保持 root 所有；仅通过既有 `sudo` 执行受控的 Nix profile 写入，不向 worker 开放存储目录写权限 |

### 3.4 内部契约三：NixOS 预制工作负载脚本

受影响的 NixOS 预制工作负载统一遵守：

| 工作负载 (`presetKey`) | 契约要求 |
|---|---|
| `nodejs-nixos` | 目标主版本与当前不一致时，经特权写入托管 profile 安装 `nixpkgs#nodejs_<version>`；安装后刷新命令解析并校验实际 `node -v` 等于目标主版本；同时保证 npm 与 pnpm 源配置一致；包管理器缺失时走内网源安装 |
| `dotnet-nixos` | 通过托管 profile 安装 `nixpkgs#dotnet-sdk_10`；安装后 `dotnet --list-sdks` 校验包含 `10.`，失败返回非零 |
| `mongodb-nixos` | 保留 `NIXPKGS_ALLOW_UNFREE=1` 与 `--impure` 语义，经特权写入托管 profile 安装；特权调用必须保留 unfree 环境变量；安装后 `mongod --version` 强制校验 |
| `playwright-nixos` | `pnpm add -g playwright` 走内网源；`nixpkgs#chromium` 经托管 profile 安装；`playwright --version` 与 Chromium 可用性均做硬校验，不再静默忽略 Chromium 安装失败 |
| `aspire-nixos` | 安装位置 `$HOME/.local/bin` 在登录 shell 与运行期 PATH 均可见；脚本无需改变安装来源 |
| `docker-nixos` / `github-nixos` | 不依赖 Nix profile；行为保持不变，镜像侧 PATH/sudo 兼容性不得回归 |

脚本错误语义：脚本通过 stderr 输出可定位错误并以非零退出码结束；不引入新的结构化错误码，`cloud-controller` 按既有 `workload:result failed` 语义记录。

### 3.5 内部契约四：存量脚本刷新迁移（029）

| 契约项 | 语义 |
|---|---|
| 目标记录 | 按 `presetKey` 定位存量 NixOS 预制标准工作负载（`nodejs-nixos` / `dotnet-nixos` / `mongodb-nixos` / `playwright-nixos`）；回退精确 `name` 定位时保持与既有迁移一致的保护 |
| 更新条件 | 仅当库内 `initScript` 字节等于已知历史版本时替换为修复后的版本 |
| 管理员定制 | 脚本不等于任何已知历史版本时跳过并记录告警，不覆盖 |
| 已删除预置项 | 查不到记录时静默跳过，不重建 |
| 幂等 | 已是目标版本时直接跳过；重复执行结果不变 |
| 新部署一致性 | 全新部署经迁移 028 播种的脚本与存量经 029 刷新后的脚本字节一致 |

---

## 4. 数据模型

### 4.1 数据库

**无集合字段与索引变更**。仅更新 `cloudworkloads` 中预制工作负载的 `initScript` 文本内容：

| 集合 | 写方 | 变更 |
|---|---|---|
| `cloudworkloads` | `admin-api`（仅运维工具与迁移写入预制项） | 4 条 NixOS 预制项 `initScript` 刷新为修复后的脚本版本；`name` / `presetKey` / `dependsOnWorkloadIds` / `paramSchema` / `visibility` 不变 |
| `admin_migrations` | `admin-api` | 新增迁移 `029-...` 执行记录 |
| `cloudhosts` / `cloudcontainers` | 各自唯一写方 | 无变更；既有镜像快照、`installedWorkloads` 与运行期执行日志语义不变 |

数据不变量：

- NixOS 预制脚本的当前标准版本与历史版本常量保持单一来源；迁移 028 播种与迁移 029 刷新得到相同最新版本。
- 迁移只处理 `workloadKind='standard'` 且 `presetKey` 命中的 NixOS 预制项；不触碰 Ubuntu 预制项、自定义工作负载与 Harness 工作负载。
- 工作负载执行记录 `cloudworkloadlogs` 仍保存执行时脚本快照，历史记录不回溯修改。

### 4.2 缓存

无 Redis 新增 key、无缓存失效链路变更；`cloudworkloads` 读取路径与 cloud-controller 侧工作负载计划解析逻辑不变。

---

## 5. 技术实现方案（机制设计，不含实现步骤）

### 5.1 冷启动与工作负载执行时序

```mermaid
sequenceDiagram
    participant K as K8s Job / 容器
    participant E as entrypoint (root)
    participant W as worker 环境
    participant AG as agent-gear
    participant CC as cloud-controller
    participant WL as NixOS 预制工作负载脚本
    participant N as Nix（root via sudo）
    participant R as 本地 registry.json

    K->>E: PID 1 启动（可能挂载空 /home/worker）
    E->>W: 幂等写 ~/.npmrc registry
    E->>W: 导出 npm_config_registry / pnpm_config_registry\n与按优先级排序的 PATH
    E->>W: 检测系统 node/pnpm 可用（跳过 nvm）
    E->>AG: setpriv 降权启动 agent-gear
    AG->>W: pnpm info / add -g（命中内网源）
    AG->>CC: register 上线
    CC->>WL: workload:run（worker 身份）
    WL->>WL: 幂等锚点检查（已就绪直接校验）
    WL->>N: sudo env ... nix profile install --profile /nix/var/nix/profiles/zag-worker nixpkgs#...
    N->>R: 解析 nixpkgs → 本地 store 路径
    N->>N: 安装到托管 profile（/nix/store root 所有）
    WL->>W: 刷新命令解析并按 PATH 优先级校验目标工具
    WL-->>CC: workload:result success / failed
```

### 5.2 关键设计点

#### 设计点 1：包源配置与 node 预装检测解耦

入口的 `bootstrap_home` 在「命中系统预装 node 提前返回」之前或之外，独立执行包源配置步骤；该步骤幂等且失败按既有 `bootstrap_fail` 语义处理（`ZAG_STORAGE_HOME=1` 时非零退出，否则告警继续）。运行环境变量由统一的 `run_as_worker` / `run_as_worker_exec` 构造路径透传，保证 `agent-gear` 及其派生的所有工作负载子进程继承同一源；工作负载脚本不再依赖 `/etc/npmrc` 或 Nix store 内 npm 配置。

#### 设计点 2：单用户 Nix 下的特权安装与 profile 隔离

- 不修改 `/nix/store` 与 `/nix/var/nix` 属主，不启用 `nix-daemon`；
- 所有运行期 `nix profile install` 统一经既有 `sudo` 以 root 执行并显式指定独立托管 profile（`/nix/var/nix/profiles/zag-worker`），避免与系统默认 profile 的 `worker-env` 冲突，也避免 root 在 `/home/worker`（PVC）下写入属主混乱文件；
- 特权调用必须显式保留 Nix 相关环境变量（如 `NIXPKGS_ALLOW_UNFREE`）与全局 `/etc/nix/nix.conf`、`/etc/nix/registry.json` 口径一致；
- 入口与 `/etc/profile` 将托管 profile 与用户级 profile 目录排在 `/nix/var/nix/profiles/default/bin` 之前，确保新安装版本覆盖系统预装版本；`~/.local/bin` 同时进入 `/etc/profile`；
- 脚本安装后通过重新解析命令路径与版本输出做硬校验，避免 shell 命令缓存或旧 profile 遮蔽造成假通过。

#### 设计点 3：运行期 nixpkgs 固定

- 提交 `flake.lock` 锁定 `nixpkgs` 为 `nixos-25.05` channel 归档，构建期解析出的 nixpkgs flake 源位于 `/nix/store`；
- 构建期写入 `/etc/nix/registry.json`，将 indirect flake `nixpkgs` 映射到该本地 store 路径；运行期 `nixpkgs#...` 不再走 GitHub registry，也不触发 `api.github.com` 请求；
- 保持 `/etc/nix/nix.conf` 的 `experimental-features = nix-command flakes`、内网优先 substituters、`fallback` 与超时配置；软件包定义本地解析，二进制仍可从内网缓存获取；
- 构建参数 `NIXPKGS_URL` 支持替换 channel 归档来源以适配内网镜像；使用替代来源时以 override-input 方式解析并生成本地 registry 映射，仍不改变运行期本地解析语义。

#### 设计点 4：nix-ld 默认回退

在镜像构建期将 `nix-ld` 的默认回退路径物化（包括 `/run/current-system/sw/share/nix-ld/lib/ld.so` 等默认 loader/库路径），并与架构对应的 `/lib64/ld-linux-x86-64.so.2`（x86_64）或 `/lib/ld-linux-aarch64.so.1`（aarch64）入口一起固定到已构建的 shim 与 loader/库路径。登录 shell 的 `/etc/profile.d/nix-ld.sh` 与入口透传继续保留，但不再是唯一来源；非登录 shell 缺失 `NIX_LD*` 环境变量时仍可执行外部预编译二进制。

#### 设计点 5：预制脚本版本化与存量刷新

- 受影响的 4 条 NixOS 预制脚本按「不可变历史版本 + 当前标准版本」管理，迁移 029 对存量执行字节精确匹配刷新；
- 028 负责新部署播种时直接使用当前标准版本；029 对 028 的产物为幂等空操作；存量升级由 029 完成收敛；
- 管理员修改脚本后与历史版本不再字节一致，迁移告警跳过，保留管理员版本；已删除项不重建。

---

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策项 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | Nix 存储写权限策略 | 将 `/nix` 属主改为 worker 或常驻 `nix-daemon` | 保持 root 所有，工作负载经 `sudo` 写入托管 profile | **选项 B** | 保持存储完整性与镜像分层稳定，不引入守护进程；`sudo` 与全局 Nix 配置可被 root/worker 共同读取 |
| D2 | 托管 profile 位置 | 复用系统默认 profile `/nix/var/nix/profiles/default` | 独立管理 profile `/nix/var/nix/profiles/zag-worker` | **选项 B** | 避免与 `worker-env` 预装工具发生文件冲突；便于 PATH 整体前置；不污染 PVC 主目录属主 |
| D3 | 包源生效机制 | 仅依赖 `/etc/npmrc` 或仅设环境变量 | 用户级配置（`~/.npmrc`）+ 进程环境变量双通道 | **选项 B** | `/etc/npmrc` 不被 pnpm 读取、Nix npm 也不读取它；环境变量覆盖所有子进程，用户级配置覆盖直接调用与持久登录场景 |
| D4 | 运行期 nixpkgs 来源 | 指向 GitHub/tarball 远端 registry | 指向构建期本地 store 路径的 registry | **选项 B** | 内网可离线解析、无 GitHub API 限流、与镜像锁定版本严格一致；二进制下载仍走内网缓存 |
| D5 | nix-ld 兼容方式 | 仅依赖登录 shell 导出环境变量 | 构建期物化默认回退路径 + 环境变量兜底 | **选项 B** | 覆盖 `kubectl exec` 等非登录 shell，且不改变现有登录 shell 行为 |
| D6 | 存量脚本更新方式 | 直接改 028 脚本并重跑/手工更新数据库 | 新增 029 迁移做字节匹配刷新 | **选项 B** | 迁移 runner 已执行记录不会重跑 028；字节匹配保护管理员定制与已删除项，符合既有迁移演进模式 |
| D7 | 运行期 PATH 组成 | 仅追加用户 profile 到默认 PATH 末尾 | 托管/用户 profile 与 `~/.local/bin` 整体排在系统默认 profile 之前 | **选项 B** | 解决 Node.js 版本被系统 v24 遮蔽及 Aspire 在登录 shell 不可见；兼容既有 nvm/pnpm 优先顺序 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 内网 npm 代理（`NPM_REGISTRY`） | `agent-gear` 安装/自升级与 npm/pnpm 工作负载包安装 |
| 依赖 | 内网 Nix 二进制缓存与 channel 镜像 | 运行期软件包下载与 `NIXPKGS_URL` 构建覆盖 |
| 依赖 | `admin-api` 启动迁移机制 | 迁移 029 在启动时自动执行，失败不阻断并按 runner 语义重试 |
| 约束 | 单用户 Nix、无 `nix-daemon` | 运行期特权操作必须经 `sudo`，不得要求 docker 容器内 systemd 或守护进程 |
| 约束 | `/home/worker` 可能被 PVC 遮蔽 | 系统工具链、registry 固定与 nix-ld 回退均位于镜像系统层，不依赖主目录预置文件 |
| 约束 | 管理员可定制预制脚本 | 迁移只按历史版本字节匹配刷新，不强制覆盖 |
| 约束 | 镜像需公网可构建 | 构建期仍可使用官方 channel/缓存，运行期配置在构建末尾切换为内网优先 |
| 约束 | 日志可观测性契约 | entrypoint、迁移与脚本日志遵循 `contracts/observability.md`，迁移使用结构化 logger 且禁止 `console` |

---

## 7. 项目结构与改动边界

沿用现有仓库结构，不新增服务、包或顶层模块：

- `deploy/images/worker-nixos/`：镜像构建定义、Flake 锁定、入口脚本与静态/单元测试、构建说明；
- `servers/admin-api/src/migrations/`：NixOS 预制工作负载脚本版本与存量刷新迁移 029；
- `.github/workflows/build-worker-nixos-image.yml`：镜像发布前运行期关键行为验证；
- `docs/knowledges/domain/40-云资源与Harness/`：同步运行期契约与 CloudWorkload 不变量。

具体文件级改动清单与实现顺序由下游「实现方案」节点给出。

---

## 8. 非功能需求

### 8.1 性能

- 运行期 `nixpkgs` 解析命中本地 registry，不产生公网元数据请求；安装耗时取决于内网二进制缓存命中率；
- 入口包源配置与 PATH 构造为 O(1) 幂等文件/环境操作，不增加镜像冷启动网络请求；
- 镜像构建期完成 flake 解析与 registry 生成，不在容器启动阶段重复求值。

### 8.2 安全

- `/nix/store`、`/nix/var/nix` 维持 root 属主，不因修复放宽权限；
- 特权安装仅限管理员维护的预制脚本与既有 `sudo` 通道，安装目标固定为托管 profile；
- 不新增凭据或密钥；`NPM_REGISTRY` 与镜像源地址为普通配置，不输出 token、cookie 或鉴权头；
- 入口与迁移日志沿用脱敏与结构化日志口径，不写入用户私有数据。

### 8.3 可观测性

- 入口日志继续输出单行 JSON（`service=zag-worker`、`component=worker-entrypoint`），新增/保留包源配置结果、节点检测、pnpm 与 `agent-gear` 安装结果关键日志；
- 工作负载脚本向 stdout/stderr 输出安装动作、解析来源（内网源地址、软件包属性）与校验结果，失败时给出明确错误；
- 迁移 029 使用 `migration/029-...` 结构化日志记录更新、管理员定制跳过与缺失项跳过，不输出脚本全文；
- 镜像验证失败时在 CI 日志中输出具体失败的运行期校验项，便于定位。

### 8.4 兼容性

- Ubuntu 镜像、Ubuntu 预制工作负载、存量云容器与休眠唤醒流程零改动；
- 保留既有环境变量与 profile 路径兼容：`NPM_REGISTRY`、`NIX_LD`、`NIX_LD_LIBRARY_PATH`、`/etc/profile.d/nix-ld.sh`、`/etc/npmrc` 继续存在；
- 同时支持 x86_64 与 aarch64 镜像构建，nix-ld 入口路径按架构适配。

---

## 9. 测试策略边界

本章节只确定验证边界，不展开测试矩阵：下游「实现方案」节点依据本提案第 8 章验收标准拆解入口单元测试、迁移幂等测试、镜像构建后运行期校验与回归范围；镜像构建验证门禁作为发布硬约束，不通过不得发布 NixOS 镜像。

## 10. 验收标准

- [ ] 技术方案评审通过，PRD 与技术方案一致
- [ ] 领域模型已同步更新（`docs/knowledges/domain/40-云资源与Harness/`）
- [ ] 无对外 API / GraphQL / 事件契约变更；`contracts/` 无需修改的理由成立
- [ ] 空用户主目录下 NixOS 容器内网包源生效，核心工作组件安装与周期升级不访问公网源
- [ ] worker 身份可经受控特权完成 Nix 软件包安装，托管 profile 位于系统默认 profile 之前，Node.js 多版本切换与 .NET/MongoDB/Playwright/Aspire 校验通过
- [ ] 运行期 `nixpkgs` 解析命中镜像本地锁定来源，无公网 GitHub registry 访问；`flake.lock` 已提交且构建可复现
- [ ] 非登录 shell 清除 `NIX_LD*` 后可运行外部预编译二进制
- [ ] 存量迁移 029 对未定制脚本幂等刷新、对管理员定制跳过告警、不恢复已删除项
- [ ] 镜像构建验证门禁覆盖上述运行期关键行为并阻断失败构建
- [ ] Ubuntu 镜像与既有云容器行为无回归

---

## 11. 相关文档

- 产品方案：[20270102-worker-nixos-runtime-fixes.md](../../product/draft/20270102-worker-nixos-runtime-fixes.md)
- 前置方案：[20261230-feat-worker-image-selection.md](./20261230-feat-worker-image-selection.md)
- 领域模型：[00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- 开发规范：[common-rules.md](../common-rules.md)、[backend-rules.md](../backend-rules.md)、[AGENTS.md](../AGENTS.md)
- 可观测性契约：[contracts/observability.md](../../../contracts/observability.md)
- 需求来源：GitHub Issue `Deliay/z-agent-gear#971`
