---
description: 云容器基础镜像选择（ubuntu-container / nixos-container）、镜像依赖工作负载体系与 NixOS Worker 镜像技术提案
type: Permanent
---

# 云容器基础镜像选择与 NixOS 镜像支持 - 技术提案

**功能名称**: 云容器基础镜像选择（Ubuntu / NixOS）与镜像依赖工作负载  
**关联 PRD**: [20261230-worker-image-selection.md](../../product/draft/20261230-worker-image-selection.md)  
**技术提案版本**: v1.0  
**创建日期**: 2026-12-30  
**作者**: ZeroAsh Team  
**feat-branch**: `feat/worker-image-selection`  
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`

---

## 1. 概述

### 1.1 背景

当前云容器仅支持通过 `cloud-controller` 环境变量 `WORKER_IMAGE` 全局指定的单一 Ubuntu 24.04 镜像，所有预制标准工作负载（`docker`/`nodejs`/`dotnet`/`aspire`/`github`/`playwright`/`mongodb`）均依赖 Ubuntu 生态（`apt-get`/`dpkg` 等）。为支持多基础镜像选择（Ubuntu 与 NixOS）并避免跨镜像工作负载混用导致初始化失败，需要在工作负载模型中引入「容器镜像」类型，并将工作负载按镜像依赖隔离。

### 1.2 目标

1. 在 `CloudWorkload` 模型中扩展 `workloadKind = 'container'`，预置 `ubuntu-container` 与 `nixos-container` 两条容器镜像工作负载。
2. 通过幂等迁移将存量面向 Ubuntu 的标准工作负载清洗为依赖 `ubuntu-container`，并播种与 Ubuntu 对等的 7 条 NixOS 预制标准工作负载（全部依赖 `nixos-container`）。
3. 贯通 `admin-api` → `agent-api` → `cloud-controller` → `admin-web` / `agent-web` 的容器镜像选择、兼容性校验、目录联动过滤、镜像快照留存（含休眠唤醒）与按镜像匹配 GitHub 预设。
4. 新增 `deploy/images/worker-nixos/` NixOS Worker 镜像（基于 `nixos/nix` + `flake.nix`/`flake.lock`），在系统层预装 **Docker**（含 `dockerd`/`buildx`/`containerd`/Sysbox 依赖）与 **pnpm**（`12.16.1` + `nodejs_24`），并配备 `nix-ld` 兼容层与独立 CI 构建流水线。

### 1.3 范围与非目标

- **本次范围**：
  - 契约更新：`contracts/admin-cloud-workload.graphql`、`contracts/cloud-host.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md`
  - 后端服务：`servers/admin-api`、`servers/agent-api`、`servers/cloud-controller`
  - 前端应用：`apps/admin-web`、`apps/agent-web`
  - 容器镜像与 CI：`deploy/images/worker-nixos/**`、`.github/workflows/build-worker-nixos-image.yml`
  - 领域模型同步：`docs/knowledges/domain/40-云资源与Harness/`
- **非目标**：
  - 保持既有 `deploy/images/worker/`（Ubuntu 镜像）与 `.github/workflows/build-worker-image.yml` 零回归，不改变现有 Ubuntu 镜像内容；
  - `BaseImage`（`base_images`）为历史 Dockerfile 模板管理集合，与运行时云容器调度解耦，本次不废弃或改造该表；
  - 不在镜像层预装 `agent-gear`，NixOS 镜像同样由 `entrypoint.sh` 运行期安装与周期自升级。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Admin["管理面（admin-web / admin-api）"]
        AW[admin-web 工作负载管理] -->|GraphQL| AA[admin-api\nCloudWorkloadService + Migration 028]
        AA -->|写入| CW[(Mongo: cloudworkloads\nstandard / harness / container)]
    end

    subgraph Front["用户面（agent-web / agent-api）"]
        FW[agent-web 新建云容器 / 工作负载设置] -->|GraphQL| AG[agent-api\nLifecycleManager / WorkloadService / GithubService]
        AG -->|只读| CW
        AG -->|写入快照| CH[(Mongo: cloudhosts\ncontainerKey / containerImage)]
        AG -->|POST /internal/containers\n携带 image + containerKey + workloadPlan| CC
    end

    subgraph Control["控制面（cloud-controller）"]
        CC[cloud-controller\nContainerService + K8sJobManager] -->|写入| CDB[(Mongo: cloudcontainers\nimage / containerKey)]
        CC -->|只读| CW
        CC -->|创建 Job\nspec.containers[0].image| K8S[K8s Sysbox Pod]
    end

    subgraph Images["工作容器镜像（CI 独立构建）"]
        UImg["deploy/images/worker/\nworker:latest (ubuntu-container)"] -.-> K8S
        NImg["deploy/images/worker-nixos/\nworker-nixos:latest (nixos-container)\n预装 Docker + pnpm + nodejs_24 + nix-ld"] -.-> K8S
    end
```

### 2.2 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `servers/admin-api` | `CONTAINER` 工作负载 CRUD、镜像互斥依赖校验、Migration 028 存量清洗与 NixOS 预制播种 | `uniq_cloud_workload_container_key` 部分唯一索引、传递依赖最多 1 个 `container` 校验 |
| `servers/agent-api` | 前台镜像目录、按镜像过滤工作负载/Harness、`createCloudHost` 校验与快照、运行期安装兼容拦截、`CloudHostWakeService` 镜像快照复用、`CloudHostGithubService` 按镜像选 GitHub 预设 | `resolveContainerDependency` 纯函数、跳过 `container` 节点不占 `workloadPlan` 10 条配额 |
| `servers/cloud-controller` | `POST /internal/containers` 接收可选 `image` / `containerKey`，按容器实例镜像创建 K8s Job | 未传 `image` 回落 `config.workerImage`；`WorkloadDispatcher` 跳过无 `initScript` 的 `container` 条目 |
| `apps/admin-web` | 工作负载管理支持 `CONTAINER` 类别、`containerKey`/`containerImage` 表单、依赖镜像校验提示 | 复用现有工作负载表单与表格，按类别筛选 |
| `apps/agent-web` | 新建云容器增加基础镜像选择器并联动过滤工作负载/Harness；卡片/详情展示镜像名；运行期工作负载隐藏 `CONTAINER` 与不兼容项 | 切换镜像自动清理已选不兼容项并提示 |
| `deploy/images/worker-nixos` | NixOS Worker 基础镜像、`flake.nix`/`flake.lock`、`entrypoint.sh`、`entrypoint.test.sh`、`BUILD.md` | `nix-ld` 兼容层、`/run/wrappers/bin/sudo` setuid、`/usr/bin/docker` 软链、系统级 `nodejs_24` + `pnpm@12.16.1` |

---

## 3. API 与契约设计

### 3.1 `contracts/admin-cloud-workload.graphql`

1. `CloudWorkloadKind` 新增枚举值 `CONTAINER`：
   ```graphql
   enum CloudWorkloadKind {
     STANDARD
     HARNESS
     CONTAINER
   }
   ```
2. `CloudWorkload`、`CreateCloudWorkloadInput`、`UpdateCloudWorkloadInput` 新增字段：
   - `containerKey: String`（仅 `CONTAINER` 必填，匹配 `^[a-z][a-z0-9_-]{0,31}$`，全局唯一，创建后不可修改；`STANDARD`/`HARNESS` 恒 `null`）
   - `containerImage: String`（仅 `CONTAINER` 必填，trim 后 1~512 字符、不含空白与控制字符；`STANDARD`/`HARNESS` 恒 `null`；内置项允许管理员修改）
3. 校验规则与错误文案（逐字）：
   - `CONTAINER` 允许 `initScript` 与 `postScript` 均为空（放宽「至少其一非空」仅针对 `CONTAINER`）；
   - `CONTAINER` 禁止声明 `dependsOnWorkloadIds`（非空报错 `container workload cannot have dependencies`）；
   - `STANDARD`/`HARNESS` 传入 `containerKey`/`containerImage` 报错 `container config is only allowed for container workload`；
   - `CONTAINER` 缺失 `containerKey` / 格式非法 / 重复：`container key is required` / `invalid container key` / `container key already exists`；
   - `CONTAINER` 缺失 `containerImage` / 非法：`container image is required` / `invalid container image`；
   - `STANDARD`/`HARNESS` 直接或传递依赖超过 1 个不同 `CONTAINER` 工作负载：`workload cannot depend on multiple containers`；
   - 内置 `CONTAINER`（`isPreset=true`）禁止删除（`preset workload cannot be deleted`）、禁止改 `workloadKind`/`containerKey`。

### 3.2 `contracts/cloud-host.graphql`

1. 新增类型与字段：
   ```graphql
   type CloudHostContainerOption {
     workloadId: ID!
     containerKey: String!
     displayName: String!
     isPreset: Boolean!
     isDefault: Boolean!
   }
   ```
   - `CloudHostCapabilities` 新增 `containerOptions: [CloudHostContainerOption!]!`（受租户可见性过滤，`ubuntu-container` 标记 `isDefault: true`）；
   - `CloudHost` 新增 `containerKey: String!`（历史无快照回退 `"ubuntu-container"`）与 `containerDisplayName: String!`（历史无快照回退 `"Ubuntu"`）；
   - `CloudHostWorkloadItem` 新增 `containerKey: String`（派生字段：该负载直接/传递依赖的容器镜像 slug；`null` 表示不限镜像通用负载）；
   - `CreateCloudHostInput` 新增可选字段 `containerKey: String`（缺省 `"ubuntu-container"`，不可见/不存在报错 `container image is not available: <key>`）；
   - `Query.cloudHostWorkloadCatalog(containerKey: String): [CloudHostWorkloadItem!]!`（可选参数：传入时仅返回与该镜像兼容的 `STANDARD` 负载；缺省返回全量可见 `STANDARD` 负载并附带各自 `containerKey`，保持向后兼容）。
2. 错误文案新增（加入 `CloudHost` 公开错误白名单）：
   - `container image is not available: <key>`
   - `workload is incompatible with selected container: <name>`
   - `container workload cannot be installed at runtime`

### 3.3 `contracts/cloud-controller-websocket.md`（内部 REST `POST /internal/containers`）

- 请求体新增可选字段：
  - `image?: string`（非空字符串，≤512 字符、不含空白；缺省回落 `config.workerImage`）；
  - `containerKey?: string`（可选留档字段，缺省 `null`）。
- 响应体 `CloudContainer` 已有 `image` 字段，新增可选 `containerKey: string | null`。

### 3.4 `contracts/admin-cloud-container.graphql`

- `adminStartCloudContainer` 新增可选入参 `containerKey: String`（缺省按 `ubuntu-container` 解析或回落默认 `WORKER_IMAGE`），管理端容器列表/详情可展示 `containerKey` 与 `image`。

---

## 4. 数据模型与迁移设计

### 4.1 集合变更

#### 1) `cloudworkloads`（`admin-api` 写方，`agent-api` / `cloud-controller` 只读镜像）

| 新增/变更字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `workloadKind` | String | `'standard'` | 枚举扩展为 `'standard' \| 'harness' \| 'container'` |
| `containerKey` | String | `null` | 仅 `container` 有值；小写 slug，创建后不可变 |
| `containerImage` | String | `null` | 仅 `container` 有值；OCI 镜像引用 |

新增索引：`uniq_cloud_workload_container_key`（`{ containerKey: 1 }` unique，`partialFilterExpression: { containerKey: { $type: 'string' } }`）。

#### 2) `cloudhosts`（`agent-api` 写方）

| 新增字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `containerWorkloadId` | ObjectId \| null | `null` | 创建时选中的 `container` 工作负载 ID 快照 |
| `containerKey` | String \| null | `null` | 创建时镜像 slug 快照（读侧 null 回退 `'ubuntu-container'`） |
| `containerDisplayName` | String \| null | `null` | 创建时镜像展示名快照（读侧 null 回退 `'Ubuntu'`） |
| `containerImage` | String \| null | `null` | 创建时 OCI 镜像地址快照（唤醒时复用；null 回退控制面默认） |

#### 3) `cloudcontainers`（`cloud-controller` 写方，`agent-api`/`admin-api` 只读镜像）

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `image` | String | 必填（既有） | 本次容器实际启动的 OCI 镜像地址 |
| `containerKey` | String \| null | `null`（新增） | 本次容器所属镜像 slug（历史行 null 按 `'ubuntu-container'` 解释） |

### 4.2 幂等迁移 `028-container-workloads-and-nixos.ts`

在 `servers/admin-api/src/migrations/` 新增迁移 `028`，随 `admin-api` 启动自动执行、严格幂等：

1. **播种内置容器镜像工作负载**（`presetKey` → `containerKey` → `name` 查重，存在则跳过不覆盖管理员修改）：
   - `ubuntu-container`：`name='Ubuntu'`，`displayName='Ubuntu'`，`workloadKind='container'`，`isPreset=true`，`presetKey='ubuntu-container'`，`containerKey='ubuntu-container'`，`containerImage=process.env.DEFAULT_UBUNTU_WORKER_IMAGE || 'core.harbor.internal.fffdan.com/zero-tools/worker:latest'`，`visibility='public'`。
   - `nixos-container`：`name='NixOS'`，`displayName='NixOS'`，`workloadKind='container'`，`isPreset=true`，`presetKey='nixos-container'`，`containerKey='nixos-container'`，`containerImage=process.env.DEFAULT_NIXOS_WORKER_IMAGE || 'core.harbor.internal.fffdan.com/zero-tools/worker-nixos:latest'`，`visibility='public'`。
2. **存量工作负载清洗（绑定 `ubuntu-container`）**：
   - 查询全部 `workloadKind: 'standard'` 的既有工作负载（含 7 个预制项与管理员已建自定义标准工作负载）；
   - 计算其当前传递依赖中是否已包含任意 `workloadKind='container'` 节点：
     - 已包含 → 跳过（幂等，不重复写入）；
     - 未包含且 `dependsOnWorkloadIds.length < 5` → 追加 `ubuntu-container._id` 并保存；
     - 未包含但已有 5 个依赖（极端自定义场景）→ 检查其依赖链清洗后是否已传递依赖 `ubuntu-container`，若是则无需直接追加，否则打 `warn` 日志提示人工处理。
   - **关于 Harness 工作负载（`opencode` / `kimi_code` / `deepseek_harness`）**：详见 §6 决策 D1（默认保持通用不绑定单一容器镜像，因此可在 Ubuntu 与 NixOS 上共同使用）。
3. **播种 NixOS 对等预制标准工作负载**（7 条，全部 `isPreset=true`、`workloadKind='standard'`，全部依赖 `nixos-container`）：

| `presetKey` | 名称 | 依赖 | 脚本核心实现 |
|---|---|---|---|
| `docker-nixos` | `Docker (NixOS)` | `[nixos-container]` | 复用镜像预装 `/usr/bin/docker` & `/usr/bin/dockerd`；参数 `docker_registry_mirrors`（同 V6 默认值）写 `/etc/docker/daemon.json`；启动/重启 `dockerd -G worker`；校验 `docker version`、`docker buildx version`、`docker info` 镜像加速 |
| `nodejs-nixos` | `Node.js (NixOS)` | `[nixos-container]` | 参数 `version`（20/22/24，默认 24）与 `package_manager`（npm/pnpm/yarn/bun）；校验系统 `node`/`pnpm` 或按需切换版本；配置 `NPM_REGISTRY` |
| `dotnet-nixos` | `.NET (NixOS)` | `[nixos-container]` | 幂等锚点 `dotnet --list-sdks \| grep '^10\.'`；通过 `nix profile install nixpkgs#dotnet-sdk_10`（或可配参数 `dotnet_nix_attr` / `dotnet_tarball_url` 兜底）安装并校验 |
| `aspire-nixos` | `Aspire (NixOS)` | `[docker-nixos, dotnet-nixos, nixos-container]` | 幂等锚点 `aspire --version`；沿用内网 `ASPIRE_CLI_URL` 参数下载安装 Aspire CLI（依赖 `nix-ld` 兼容）并校验 |
| `github-nixos` | `Github (NixOS)` | `[nixos-container]` | 镜像已预装 `gh`（跳过 `apt-get`）；复用与 `024-github-gh-wrapper.ts` 完全一致的 `/usr/local/bin/gh` 凭据 wrapper 装配与校验 |
| `playwright-nixos` | `Playwright (NixOS)` | `[nodejs-nixos, nixos-container]` | 参数同 Ubuntu 版（`playwright_download_host`）；通过 `pnpm` 安装 Playwright，配置 `/etc/profile.d/playwright.sh` 并使用 NixOS 兼容方式提供 Chromium 运行库 |
| `mongodb-nixos` | `MongoDB (NixOS)` | `[nixos-container]` | 幂等锚点 `mongod --version`；通过 `nix profile install` 或可配内网 tarball + `nix-ld` 安装并校验 |

---

## 5. 关键技术实现方案

### 5.1 容器镜像兼容性判定与 `workloadPlan` 展开

```mermaid
sequenceDiagram
    participant U as agent-web
    participant A as agent-api
    participant C as cloud-controller
    participant K as K8s Sysbox Pod

    U->>A: createCloudHost(containerKey="nixos-container", harnessKeys, workloadIds)
    A->>A: 校验 containerKey 存在且对租户可见
    A->>A: 校验所选 harness & standard 负载均兼容 nixos-container
    A->>A: resolveCreateWorkloadPlan（过滤掉 container 节点，保留真实执行项 ≤10）
    A->>A: 落库 CloudHost（containerKey/containerImage 快照）
    A->>C: POST /internal/containers { image, containerKey, workloadPlan, ... }
    C->>K: 创建 K8s Job（containers[0].image = nixos-worker-image）
    K-->>C: worker register → 执行 initScript 队列 → online
```

- **纯函数 `resolveWorkloadContainer(workloadId, allById)`**：
  - 对 `dependsOnWorkloadIds` 做 DFS 遍历，收集所有可达的 `workloadKind === 'container'` 节点集合 `containers`；
  - `containers.size === 0` → 返回 `null`（通用负载，兼容任意镜像）；
  - `containers.size === 1` → 返回唯一 `{ id, containerKey }`；
  - `containers.size > 1` → 抛出 `workload cannot depend on multiple containers`。
- **`resolveCreateWorkloadPlan` 过滤 `container` 节点**：
  - 后序 DFS 遇到 `item.workloadKind === 'container'` 时，仅做兼容校验（必须等于本次选中的 `selectedContainerId`），**不推入 `entries`**，避免把无脚本的容器镜像节点写入 `workloadPlan` 占用 10 条配额。
- **GitHub 项目设置按镜像路由**：
  - `CloudHostGithubService.runWorkloadStep` 读取 `CloudHost.containerKey ?? 'ubuntu-container'`：
    - `nixos-container` → 查找 `presetKey: 'github-nixos'`；
    - 其余默认 → 查找 `presetKey: 'github'`。
- **休眠云容器唤醒（`CloudHostWakeService`）**：
  - `assembleStartHarnessInput` 从 `CloudHost` 读取 `containerImage` 与 `containerKey` 快照并透传至 `POST /internal/containers`，确保 NixOS 云容器休眠唤醒后仍拉起 NixOS 镜像。

### 5.2 NixOS Worker 基础镜像设计（`deploy/images/worker-nixos/`）

1. **目录结构**：
   ```
   deploy/images/worker-nixos/
   ├── Dockerfile
   ├── flake.nix
   ├── flake.lock
   ├── entrypoint.sh
   ├── entrypoint.test.sh
   └── BUILD.md
   ```
2. **基础镜像与确定性包集**：
   - `FROM nixos/nix:2.28.3`（或最新稳定锁定版本），启用 `experimental-features = nix-command flakes`；
   - 通过 `flake.nix` + `flake.lock`（锁定 `nixos-25.05` 或 `nixos-24.11`）构建单一 `buildEnv` profile 装入 `/nix/var/nix/profiles/default`，最后 `nix-collect-garbage -d` 瘦身；
   - 系统包清单：
     - **Docker 全家桶**：`docker`（含 `dockerd`/`containerd`/`runc`/`docker-proxy`/`tini`）、`docker-buildx`、`iptables`、`iproute2`、`fuse-overlayfs`、`conntrack-tools`、`e2fsprogs`、`pigz`、`kmod`；
     - **Node.js & pnpm**：`nodejs_24` + 钉版 `pnpm@12.16.1`（安装到 `/usr/local/lib/pnpm` 并链接 `/usr/local/bin/pnpm`，或通过 Nix derivation 锁定 `12.16.1`，完全位于 `/home/worker` 之外）；
     - **基础与构建链**：`bashInteractive`、`coreutils`、`gnused`、`gawk`、`findutils`、`gnugrep`、`which`、`procps`、`util-linux`（含 `setpriv`）、`shadow`、`sudo`、`curl`、`git`、`gh`、`gnupg`、`gnutar`、`gzip`、`xz`、`jq`、`openssh`、`cacert`、`tzdata`、`iana-etc`、`python3`、`gnumake`、`gcc`；
     - **`nix-ld` 动态链接兼容层**：`nix-ld` + 常用运行库（`stdenv.cc.cc.lib`、`glibc`、`zlib`、`openssl`、`libgcc`），配置 `/lib64/ld-linux-x86-64.so.2`（及 arm64 对应路径）与 `NIX_LD` / `NIX_LD_LIBRARY_PATH`，保证外部预编译二进制（OpenCode/Kimi/DeepSeek/Aspire/`node-pty`）直接可运行。
3. **FHS 兼容与权限装配**：
   - 符号链接：`/bin/sh`、`/bin/bash`、`/usr/bin/env`、`/usr/bin/docker`、`/usr/bin/dockerd`、`/usr/local/lib/docker/cli-plugins/docker-buildx`；
   - 用户与组：`worker`（uid 1000, gid 1000, `/home/worker`, `/bin/bash`）加入 `docker` 组；
   - `sudo` setuid：装配至 `/run/wrappers/bin/sudo`（`4755 root:root`），配置 `/etc/pam.d/sudo`、`/etc/nsswitch.conf`、`/etc/sudoers`、`/etc/sudoers.d/90-worker`（`NOPASSWD: ALL`）；
   - 全局配置：`/etc/profile` 加载 `/etc/profile.d/*.sh`；`/etc/npmrc` 写入 `NPM_REGISTRY`；构建期使用公网 `https://cache.nixos.org`（保证 GitHub Actions 可构建），构建完成后将运行期 `/etc/nix/nix.conf` 切换为内网优先镜像源：
     - `NIX_SUBSTITUTERS`（默认 `https://nexus.internal.fffdan.com/repository/nixos/ https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org`，可通过同名 build-arg 覆盖）；
     - `NIX_TRUSTED_PUBLIC_KEYS`（默认 `cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=`）；
     - 同时开启 `experimental-features = nix-command flakes`、`fallback = true`、`connect-timeout = 5`（内网源不可达时自动回退清华源 / 官方源）。
4. **`entrypoint.sh`（NixOS 版）**：
   - 完整保留既有保活、退出码 `42` 收敛、cgroup v2 委托、单行 JSON 观测日志、`agent-gear` 钉版安装与 10 分钟周期自升级契约；
   - `WORKER_PATH` 包含 `/run/wrappers/bin:/nix/var/nix/profiles/default/bin`；
   - `bootstrap_home()`：优先检测系统 `PATH` 中 `node` 是否已可执行——命中则直接跳过 `nvm` 安装（极速冷启动，不强依赖内网 git），仅缺失系统 `node` 时回退 `nvm`；
   - `ensure_pnpm()`：直接命中预装 `pnpm@12.16.1`，仅幂等写入 `/etc/profile.d/pnpm.sh`；
   - `dockerd` 保持按需启动（由 `Docker (NixOS)` 工作负载写 `daemon.json` 后拉起 `dockerd -G worker`），不拖慢不需要 Docker 的普通容器。
5. **CI 构建流水线（`.github/workflows/build-worker-nixos-image.yml`）**：
   - 监听 `deploy/images/worker-nixos/**` 及 `workflow_dispatch`，推送 `${DOCKER_ENDPOINT}/zero-tools/worker-nixos:<sha>` 与 `:latest`；
   - `Verify image` 步骤静态验证：`id worker`、`su - worker -c 'sudo id'`、`nix --version`、`docker --version`、`dockerd --version`、`docker buildx version`、`node -v`、`pnpm -v`（= `12.16.1`）、`git --version`、`gh --version`、`/usr/bin/docker` & `/usr/bin/dockerd` 存在、`agent-gear` 未预装，以及运行 `bash deploy/images/worker-nixos/entrypoint.test.sh`。

---

## 6. 技术决策

| 编号 | 决策项 | 备选方案 | 最终选择 | 原因 |
|---|---|---|---|---|
| **D1** | 内置 Harness 工作负载（OpenCode/Kimi/DeepSeek）是否拆分 Ubuntu/NixOS 两份 | A：拆两份并放宽 `harnessKey` 唯一索引；B：保持 3 条内置 Harness 不绑定单一容器镜像（通用），自定义 Harness 可选绑定 | **选项 B** | `harnessKey` 既是工作负载唯一标识也是 ACP server type，被会话/工作流/工作群组/`harnessconfigs` 全局引用；3 条内置 Harness 脚本仅依赖 `pnpm` 与 `agent-gear`，天然跨 Ubuntu/NixOS 通用 |
| **D2** | 基础镜像建模位置 | A：改造历史 `base_images` 表；B：扩展 `cloudworkloads.workloadKind='container'` | **选项 B** | 直接复用现有 `dependsOnWorkloadIds` 依赖图、租户可见性（`visibility`/`visibleTenantIds`）、预制播种与目录体系，完全契合「工作负载依赖 `ubuntu-container`/`nixos-container`」需求 |
| **D3** | `dockerd` 启动时机 | A：容器启动时 `entrypoint.sh` 默认拉起；B：由 `Docker (NixOS)` 工作负载按需配置 `registry-mirrors` 并拉起 | **选项 B** | 避免不需要 Docker 的容器白白常驻 `dockerd` 占用内存，且与现网 `registry-mirrors` 参数配置及校验闭环完全一致 |
| **D4** | NixOS 镜像 `pnpm` 版本锁定 | A：跟随 Nixpkgs 通道默认版本；B：严格锁定 `12.16.1`（与 `nodejs_24` 配套） | **选项 B** | 与 `entrypoint.sh`、`018-pnpm-12-upgrade.ts`、`$PNPM_HOME/bin` 全局路径及 `--allow-build=node-pty` 行为完全一致，零漂移 |
| **D5** | NixOS 镜像中 `nvm` 自举 | A：空主目录仍强制下载 `nvm`；B：系统已有 `nodejs_24` 时默认跳过 `nvm` | **选项 B** | 显著缩短冷启动时间、消除空 PVC 启动对内网 git 仓库的强依赖；需要多版本切换时可由 `Node.js (NixOS)` 工作负载按需处理 |
| **D6** | `container` 节点是否进入 `workloadPlan` | A：作为空脚本条目入队；B：校验后不推入执行计划 | **选项 B** | 不浪费 10 条执行上限配额，不产生无意义的空日志记录 |

---

## 7. 测试策略

- **单元测试（TDD 红-绿-重构）**：
  - `admin-api`：`CONTAINER` CRUD 校验、跨容器多依赖拦截、内置保护、Migration 028 幂等性与存量清洗测试；
  - `agent-api`：`resolveWorkloadContainer`、`resolveCreateWorkloadPlan` 过滤 `container` 节点、`createCloudHost` 镜像可见性与兼容校验、`cloudHostWorkloads` 过滤、`CloudHostWakeService` 镜像快照透传、`CloudHostGithubService` 按镜像路由 `github`/`github-nixos`；
  - `cloud-controller`：`POST /internal/containers` 自定义 `image`/`containerKey` 校验与默认回落、`K8sJobManager` 使用容器 `image` 构造 Job manifest；
  - `worker-nixos`：`entrypoint.test.sh` 全量单测（含 `bootstrap_home` 系统 node 跳过、`ensure_pnpm` 命中、cgroup v2、周期自升级、JSON 日志契约）。
- **契约与 API 集成测试**：
  - `tests/api` 覆盖：管理端查询/编辑内置 `ubuntu-container`/`nixos-container`、存量清洗结果、前台创建 NixOS 云容器、跨镜像负载拦截、运行期补装拦截。
- **前端与 E2E 测试**：
  - `admin-web` 工作负载管理创建/编辑 `CONTAINER` 与依赖校验；
  - `agent-web` 新建云容器切换 Ubuntu/NixOS 镜像联动过滤工作负载并展示镜像标签。
- **镜像实测**：
  - 本地 `docker build` 构建 `deploy/images/worker-nixos/`，验证静态断言、tmpfs 空 `/home/worker` 模拟云存储挂载、以及嵌套 Docker 启动与 `docker buildx`。

---

## 8. 验收标准

- [ ] 产品文档、技术方案、实现方案评审通过
- [ ] 契约文件与领域模型同步更新完成
- [ ] `admin-api` / `agent-api` / `cloud-controller` / `admin-web` / `agent-web` 实现与测试通过
- [ ] `deploy/images/worker-nixos/` 构建成功且静态/动态验收通过，`entrypoint.test.sh` 全绿
- [ ] 既有 `deploy/images/worker/`（Ubuntu）与存量测试零回归

---

## 9. 相关文档

- 产品文档：[20261230-worker-image-selection.md](../../product/draft/20261230-worker-image-selection.md)
- 实现方案：[20261230-feat-worker-image-selection.md](../plan/20261230-feat-worker-image-selection.md)
- 领域模型：[00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
