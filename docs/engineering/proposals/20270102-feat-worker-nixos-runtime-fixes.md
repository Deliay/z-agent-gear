---
description: NixOS 云容器运行期环境修复技术提案：公开国内镜像源默认口径与可覆盖、单用户 Nix 受控特权 profile 安装与版本切换清理、三端一致 PATH、锁定本地 nixpkgs 来源与 GC Root、禁用远端 Flake Registry、nix-ld 默认回退、存量预制脚本与参数默认值幂等刷新
type: Permanent
---

# NixOS 云容器运行期环境修复 - 技术提案

**功能名称**: NixOS 云容器运行期环境修复
**关联 PRD**: [20270102-worker-nixos-runtime-fixes.md](../../product/draft/20270102-worker-nixos-runtime-fixes.md)
**技术提案版本**: v1.1
**创建日期**: 2027-01-02
**作者**: ZeroAsh Team
**feat-branch**: `feature/20270102-worker-nixos-runtime-fixes`
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`

---

## 1. 概述

### 1.1 背景

NixOS 基础镜像（`nixos-container`）与 NixOS 预制标准工作负载已随 20261230 方案上线。GitHub Issue #971 提交后、工作流触发前，仓库 Owner 已明确说明「内网镜像已全面下架，使用公开的国内镜像即可」；同时实机排查发现以下运行期缺陷：

1. **默认镜像源口径过期且包源未生效**：镜像构建参数、入口回退源、NixOS 预制脚本与 `playwright-nixos` 参数默认值仍指向已下架的内网镜像；`/etc/npmrc` 不被 `pnpm` 读取，Nix 预装 `npm` 的 `globalconfig` 指向 `/nix/store` 只读配置，NixOS 入口命中预装 `node` 后又跳过用户级 npm 配置。空云存储启动时 `~/.npmrc` 不存在，核心工作组件安装/自升级会访问失效内网地址或不可控回退公网源。
2. **单用户 Nix 权限与 PATH 缺失**：基础镜像为单用户 Nix 且无 `nix-daemon`，`/nix/store` 与 `/nix/var/nix` 属主为 root；`agent-gear` 以 `worker`（uid 1000）执行工作负载脚本，直接运行 `nix profile install` 必然权限拒绝。默认用户 profile bin 不在 `entrypoint`、`/etc/profile` 与镜像 `ENV PATH` 中或优先级低于系统默认 profile，导致安装后校验失败、Node.js 多版本被预装 v24 遮蔽、用户级可执行目录在登录/非登录终端不可见。此外 Node.js 多次版本切换时，托管 profile 内旧 `nodejs_*` 包与新版本产生同名文件冲突，缺少清理替换机制。
3. **运行期 Nix 软件包来源未固定且缺少保护**：未提交 `flake.lock`，未固定运行期 `nixpkgs` Flake Registry；即使将 `nixpkgs` 映射到本地 `/nix/store` 路径，构建期 `nix-collect-garbage -d` 若没有 GC Root 保护会删除本地来源，且未配置 `flake-registry` 禁用远端全局注册表时 `nix` 仍可能访问公网注册表。
4. **非登录环境动态链接兼容缺失**：`NIX_LD` / `NIX_LD_LIBRARY_PATH` 仅由登录 profile 与入口导出，`/run/current-system/sw/share/nix-ld/lib` 未物化为合并库目录与默认回退路径，非登录 shell（如 `kubectl exec`）执行外部预编译二进制失败。

### 1.2 目标

1. 建立 **公开国内镜像默认 + 可覆盖** 的镜像源策略：移除所有已下架内网地址默认值与断言；默认使用公开国内镜像源，支持按需覆盖为自定义/内网镜像源；入口、核心工作组件与工作负载脚本一致生效。
2. 建立 **NixOS 容器运行期环境契约**：worker 进程、`agent-gear` 与工作负载脚本获得一致的包源、PATH 与受控 Nix 能力；所有触及 Nix store/DB 的求值与安装操作统一经受控特权路径执行；托管 profile（`zag-worker`）独立于系统默认 profile，并具备 Node.js 多版本切换的清理/替换机制；PATH 在镜像 `ENV PATH`、`/etc/profile` 与 `entrypoint` 三端一致。
3. 固定运行期 `nixpkgs` 到镜像构建期本地 store 路径，建立持久化 GC Root 保护固定来源与 nix-ld 合并库目录，配置禁用远端全局 Flake Registry，支持公开国内镜像与自定义来源覆盖。
4. `nix-ld` 在非登录环境具备默认回退；合并库目录以真实目录物化，区别于环境变量中的冒号分隔路径列表。
5. 更新受影响 NixOS 预制工作负载脚本与 Playwright 参数默认值，保持幂等锚点与安装后硬校验；通过新迁移对存量执行字节/值精确匹配刷新，不修改已执行的 028；与并行 Issue #972 明确边界与迁移协同。
6. 镜像构建验证覆盖公开默认源、覆盖源、受控 Nix 评估/安装、版本切换、GC Root 保留、三端 PATH 与 nix-ld，并调整为「先验证、通过后再推送」。

### 1.3 范围

**本次范围（做）**：

- `deploy/images/worker-nixos/`：公开国内镜像默认值与覆盖能力、`flake.lock`、持久化 GC Root、`/etc/nix/registry.json` 与禁用远端全局 `flake-registry`、`ENV PATH`/`/etc/profile`/入口三端 PATH、nix-ld 合并库目录与默认回退、入口包源配置与 nvm 回退源去内网化、Node.js 多版本切换清理。
- `servers/admin-api`：保持迁移 028 不可变；新增 NixOS 预制脚本与参数默认值刷新迁移 `029-nixos-runtime-refresh`（与 #972 协同）；更新 `nodejs-nixos` / `dotnet-nixos` / `mongodb-nixos` / `playwright-nixos` 脚本与 `playwright-nixos` 默认下载源；不改变 `CloudWorkload` schema 字段类型、索引与 GraphQL 契约。
- `.github/workflows/build-worker-nixos-image.yml`：移除已下架内网源断言，改为公开默认源/覆盖源断言；补充运行期行为验证；调整为先本地加载验证、通过后再推送。
- 领域模型文档 `docs/knowledges/domain/40-云资源与Harness/` 同步补充 NixOS 运行期契约事实。

**不在范围（不做）**：

- 不修改 Ubuntu 镜像 `deploy/images/worker/`、Ubuntu 预制工作负载、行动态与现有测试口径；
- 不修改云容器/工作负载/会话的 GraphQL schema、WebSocket 事件、内部 REST 协议与错误码；
- 不重新引入多用户 Nix + `nix-daemon` 架构，不放宽 `/nix/store` 与 `/nix/var/nix` 系统属主；
- 不改变 `agent-gear` 运行期安装与周期自升级机制，不在镜像层预装 `agent-gear`；
- 不新增云容器、工作负载类型、页面入口或权限模型；
- 不重复承接 Issue #972 的 Github / Docker / Aspire 完整脚本能力补齐；本提案提供运行期基线并在 PATH 顺序上兼容其 `/usr/local/bin` wrapper 优先级需求；`playwright-nixos` 的 Chromium 可执行路径口径与脚本刷新同 #972 协调；
- 不涉及具体实现步骤、任务拆解、测试矩阵、上线单与文件级改动（由下游「实现方案」节点负责）。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Build["镜像构建期（公开网络或国内镜像）"]
        FL["flake.nix + flake.lock\n锁定 nixos-25.05"] --> NI["nix build/install\n系统默认 profile（root 持有）"]
        NI --> REG["/etc/nix/registry.json\nnixpkgs → 本地 store 路径"]
        NI --> GCR["持久化 GC Root\nnixpkgs 源 + nix-ld 合并库目录"]
        NI --> LD["/run/current-system/sw/share/nix-ld/lib\n（buildEnv 合并目录）+ /lib64 或 /lib shim"]
        NI --> NPM["系统预装 nodejs_24 + pnpm 12.16.1"]
        REG --> CONF["/etc/nix/nix.conf\nflake-registry 禁用远端全局注册表\n默认 TUNA 缓存 + cache.nixos.org"]
    end

    subgraph Runtime["容器运行期（cloud-controller 创建 K8s Job）"]
        EP["entrypoint.sh\nroot PID 1"] --> ENV["worker 运行环境契约\n三端一致 PATH / 默认国内 npm 源\nnpm_config_registry / pnpm_config_registry\n~/.npmrc（空主目录下幂等写入）"]
        ENV --> AG["agent-gear\n以 worker 身份运行并回连控制面"]
        AG --> DISP["工作负载分发\ncloud-controller → workload:run"]
        DISP --> WS["NixOS 预制工作负载脚本\nworker 身份执行"]
        WS --> SUDO["受控特权入口：sudo\n所有 Nix 求值/安装/移除\n写入独立托管 profile\n（/nix/var/nix/profiles/zag-worker）"]
        SUDO --> STORE[("/nix/store（root 所有）")]
        REG --> NF["本地 nixpkgs 解析\n不访问远端全局 registry"]
        STORE --> NF
        GCR --> STORE
        STORE --> LD
    end

    subgraph Upstream["默认公开国内镜像（均支持覆盖为自定义/内网源）"]
        NPMR[(npmmirror\nnpm / Node / Playwright)]
        NIXC[(TUNA Nix 缓存\n+ cache.nixos.org 兜底)]
    end

    ENV -->|pnpm install/agent-gear| NPMR
    WS -->|npm/pnpm 全局安装/浏览器下载| NPMR
    SUDO -->|二进制替换/下载| NIXC
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 基础镜像 | `nixos/nix:2.28.3`（单用户 Nix） | 保持现有运行模式，不引入 `nix-daemon` |
| 包管理与可复现 | Nix Flakes + `flake.lock` + NixOS 25.05 channel | 构建期锁定，运行期本地 Flake Registry + 禁用远端全局注册表 |
| 系统工具链 | `worker-env` buildEnv、`nodejs_24`、`pnpm@12.16.1` | 位于 `/home/worker` 之外，PVC 遮蔽下仍可用 |
| 运行期脚本 | Bash + `set -euo pipefail` | entrypoint 与 `cloudworkloads.initScript` |
| 工作负载数据 | MongoDB `cloudworkloads` + `admin-api` 迁移 runner | 仅更新预制行 `initScript` 与 `playwright-nixos` 默认参数值，无 schema 结构变更 |
| 动态链接兼容 | Nix `nix-ld` + `buildEnv` 合并库目录 + 预构建 loader | 登录/非登录环境均可用，并被 GC Root 保护 |
| 验证门禁 | GitHub Actions `build-worker-nixos-image.yml` | 构建并本地加载 → 运行期验证 → 通过后 push |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `deploy/images/worker-nixos`（构建期） | 系统工具链、`flake.lock`、本地 nixpkgs 来源、GC Root、`registry.json`、`flake-registry` 禁用、nix-ld 合并库目录、`ENV PATH` | 构建期完成网络访问；运行期仅使用镜像内受保护内容与国内/自定义二进制缓存 |
| `deploy/images/worker-nixos`（入口期） | 幂等建立默认公开国内包源配置、运行环境变量与 PATH、加载 nix-ld、保活与自升级 | 跳过 nvm 分支仍执行包源配置；三端 PATH 一致；入口回退源去内网化 |
| `servers/admin-api`（迁移刷新） | NixOS 预制工作负载脚本版本演进、Playwright 默认参数对齐公开国内镜像、存量安全刷新 | 028 不可变；新迁移按字节/值精确匹配刷新，管理员定制跳过、已删除不恢复；与 #972 协调编号/条目 |
| `cloudworkloads` 数据 | 工作负载脚本与参数 schema | 不改变字段类型、索引、权限；`playwright-nixos` 默认下载源更新为公开国内镜像 |
| CI 镜像验证 | 发布前运行期回归门禁 | 先加载验证、通过后推送；覆盖空 `/home/worker`、受控 Nix 求值/安装、版本切换、GC Root、三端 PATH、nix-ld、源覆盖 |

---

## 3. API 契约设计

### 3.1 对外 API / GraphQL / 事件

**无变更**：

- 不修改 `contracts/cloud-host.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`；
- 不修改 `contracts/cloud-controller-websocket.md` 的 `/worker` 与内部 HTTP 协议；
- 不新增 GraphQL 字段、错误码、WebSocket 事件或领域事件；
- 鉴权与多租户边界不变：镜像与预制脚本由管理员维护，租户可见性仍按既有 `visibility`/`visibleTenantIds` 与 `nixos-container` 依赖兼容规则裁决，本次不改变任何访问控制。

### 3.2 内部契约一：镜像构建参数与公开国内镜像默认值

默认值统一为公开国内镜像（与仓库根 `.npmrc` 口径一致），并均可通过同名 build-arg/环境变量/工作负载参数覆盖为自定义或内网镜像；**移除全部已下架内网域名默认值与 CI 断言**：

| 参数 / 默认值 | 阶段 | 默认口径与覆盖 |
|---|---|---|
| `NPM_REGISTRY` | 构建/运行期注入 | 默认 `https://registry.npmmirror.com/`（与仓库根 `.npmrc` 一致）；写入镜像环境并经入口传播；可覆盖为自定义/内网 registry |
| `PNPM_VERSION` | 构建期 | 系统预装 pnpm 版本，与入口 `PNPM_VERSION` 一致 |
| `NIX_SUBSTITUTERS` | 运行期 | 默认 `https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org`（清华 TUNA 优先 + 官方兜底）；移除已下架内网地址；可覆盖 |
| `NIX_TRUSTED_PUBLIC_KEYS` | 运行期 | 受信任缓存公钥，保持官方公钥并可扩展 |
| `NIXPKGS_URL` | 构建期 | 默认 `https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz`；可覆盖为公开国内镜像 channel 归档（如 TUNA `nix-channels/nixos-25.05/nixexprs.tar.xz`）或自定义源；`flake.lock` 记录默认锁定结果，覆盖来源时以 override-input 解析 |
| 入口 nvm 回退源 | 运行期 | `NVM_INSTALL_URL` 默认公开国内镜像 `https://gitee.com/mirrors/nvm/raw/master/install.sh`；`NVM_SOURCE` 默认 `https://gitee.com/mirrors/nvm.git`；`NVM_NODEJS_ORG_MIRROR` 默认 `https://npmmirror.com/mirrors/node`；均支持覆盖 |
| 预制脚本内默认源 | 数据 | `nodejs-nixos` 默认 registry 改为 `https://registry.npmmirror.com/`；`playwright-nixos` 下载源参数默认值改为 `https://registry.npmmirror.com/-/binary/playwright`（公开国内镜像），支持参数/环境覆盖；不再使用已下架内网地址 |
| CI 断言 | 验证 | 移除对已下架内网源的断言，改为断言公开国内镜像默认值与覆盖能力 |

### 3.3 内部契约二：容器运行期环境

容器对 worker 进程（`entrypoint` 子进程、`agent-gear` 与所有工作负载脚本）及运维终端保证：

| 契约项 | 保证 |
|---|---|
| npm/pnpm 源 | 无论系统是否已预装 node，容器启动阶段幂等写入 worker 用户级 npm 配置并导出 `npm_config_registry` / `pnpm_config_registry`，三者与当前 `NPM_REGISTRY`（默认公开国内镜像或部署覆盖值）一致；不依赖 `/etc/npmrc` 或 Nix store 内 npm 配置 |
| Nix 软件包解析 | 全局 `/etc/nix/registry.json` 将 `nixpkgs` 指向镜像构建期锁定的本地 store 路径；`/etc/nix/nix.conf` 显式禁用远端全局 Flake Registry（`flake-registry = /etc/nix/registry.json`，仅本地 registry），运行期不访问远端全局注册表；本地 store 路径具备持久化 GC Root |
| 权限边界与受控执行 | `/nix/store` 与 `/nix/var/nix` 保持 root 所有；**所有触及 Nix store/DB 的操作（包括 `nix eval`、`nix profile install`、`nix profile remove`）统一经受控特权入口（root via `sudo` + 显式 profile/全局配置）执行**；worker 直接执行 `nix --version` 仅用于版本展示，不承诺 worker 直连 store DB 做求值/安装；受控调用显式保留所需环境变量（如 `NIXPKGS_ALLOW_UNFREE`） |
| 托管 Nix profile | 统一使用独立管理的 worker profile（`/nix/var/nix/profiles/zag-worker`），由 root 经受控特权写入；与系统默认 profile 隔离，避免与 `worker-env` 文件冲突；profile 内同一工具多版本切换遵循 §3.4 清理/替换契约 |
| PATH 三端一致 | 镜像 `Dockerfile ENV PATH`、`/etc/profile` 与入口 `WORKER_PATH` 使用同一顺序：nvm current bin → pnpm 全局 bin → `/nix/var/nix/profiles/zag-worker/bin` → `$HOME/.nix-profile/bin` → `$HOME/.local/state/nix/profile/bin` → `$HOME/.local/bin` → `/run/wrappers/bin` → `/usr/local/sbin` → `/usr/local/bin` → `/nix/var/nix/profiles/default/bin` → 系统目录。`Dockerfile ENV PATH` 以 `/home/worker` 固化用户目录项，确保 `kubectl exec` 等不经过入口与 `/etc/profile` 的非登录终端同样优先命中托管 profile 与用户工具，同时保持 `/usr/local/bin` 先于系统默认 profile（兼容 wrapper 类工具） |
| nix-ld | 构建期以 `buildEnv` 将 nix-ld 运行库物化为**真实合并库目录** `/run/current-system/sw/share/nix-ld/lib`（包含 `ld.so` 与库文件，区别于环境变量 `NIX_LD_LIBRARY_PATH` 使用的冒号分隔路径列表），同时保留 `/lib64`（x86_64）/`/lib`（aarch64）shim 入口并纳入 GC Root；即使进程环境不含 `NIX_LD` / `NIX_LD_LIBRARY_PATH`，外部预编译二进制仍可解析动态链接器与运行库 |

### 3.4 内部契约三：NixOS 预制工作负载脚本

受影响且归属本提案的 Nix 依赖预制工作负载统一遵守（Github/Docker/Aspire 完整脚本补齐归 #972，本提案仅保证其运行期环境基线）：

| 工作负载 (`presetKey`) | 契约要求 |
|---|---|
| `nodejs-nixos` | 1) **版本切换清理/替换**：目标主版本与当前不一致时，先经受控特权移除托管 profile `zag-worker` 中已有的全部 `nodejs_*` 条目（只移除 Node.js 条目，不影响其他包），消除同名 `bin/node` 文件冲突；2) 若目标主版本与系统默认预装版本一致（如 24）且系统默认 profile 可解析出该版本，则不保留托管 Node.js 条目并回落系统预装版本；否则在清空旧条目后经受控特权安装 `nixpkgs#nodejs_<version>` 到托管 profile；3) 清除 shell 命令缓存并重新解析 `command -v node`，硬校验 `node -v` 主版本等于目标；4) 同步设置 npm 与 pnpm 源为当前 `NPM_REGISTRY`（默认公开国内镜像）；5) 包管理器缺失时走当前镜像源安装 |
| `dotnet-nixos` | 通过受控特权写入托管 profile 安装 `nixpkgs#dotnet-sdk_10`；安装后清除命令缓存并 `dotnet --list-sdks` 校验包含 `10.`，失败返回非零 |
| `mongodb-nixos` | 保留 `NIXPKGS_ALLOW_UNFREE=1` 与 `--impure` 语义，经受控特权写入托管 profile 安装；特权调用必须经显式环境/`env_keep` 保留 unfree 变量；安装后 `mongod --version` 强制校验 |
| `playwright-nixos` | `pnpm add -g playwright` 使用当前镜像源；`playwright_download_host` 默认值为公开国内镜像 `https://registry.npmmirror.com/-/binary/playwright` 且支持参数/环境覆盖；`nixpkgs#chromium` 经受控特权写入托管 profile 安装；移除静默 `|| true`，将 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向托管 profile 中 Chromium 可执行文件并硬校验该路径存在且可执行，同时校验 `playwright --version`；与 Issue #972 的 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` / 脚本增强统一口径，实施时合并为同一最终脚本 |
| `aspire-nixos` | 本提案仅保证 `$HOME/.local/bin` 在登录 shell 与非登录终端 PATH 均可见（完整依赖预检与 symlink 增强归 #972） |
| `docker-nixos` / `github-nixos` | 不依赖 Nix profile；脚本能力补齐归 #972；本提案保证 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin` 的 PATH 顺序与运行期基线不回归 |

脚本错误语义：脚本通过 stderr 输出可定位错误并以非零退出码结束；不引入新的结构化错误码，`cloud-controller` 按既有 `workload:result failed` 语义记录。

### 3.5 内部契约四：存量脚本与参数默认值刷新迁移

| 契约项 | 语义 |
|---|---|
| 历史迁移不可变 | 迁移 028 保持原样不修改（含既有单测）；新部署按 `028 → 刷新迁移` 顺序执行，最终脚本与存量升级一致 |
| 目标记录 | 按 `presetKey` 定位存量 NixOS 预制标准工作负载（`nodejs-nixos` / `dotnet-nixos` / `mongodb-nixos` / `playwright-nixos`）；回退精确 `name` 定位时保持与既有迁移一致的保护 |
| 更新条件（脚本） | 仅当库内 `initScript` 字节等于已知历史版本时替换为修复后的版本 |
| 更新条件（参数默认值） | `playwright-nixos` 的 `paramSchema` 中 `playwright_download_host` 默认值，仅当等于已下架内网默认值或历史内置默认值时更新为公开国内镜像；管理员已改为其他值时保持 |
| 管理员定制 | 脚本不等于任何已知历史版本、或参数默认值已被管理员改为其他值时跳过并记录告警，不覆盖 |
| 已删除预置项 | 查不到记录时静默跳过，不重建 |
| 幂等 | 已是目标版本/目标默认值时直接跳过；重复执行结果不变 |
| 与并发 Issue #972 协同 | 迁移编号固定为 `029-nixos-runtime-refresh`（实施前核对 main 无编号冲突）；与 #972 的 NixOS 预制脚本刷新迁移协调：同一合入序列内避免重复编号，若两者均需刷新同一条脚本（如 `playwright-nixos`）则合并为同一最终脚本与单次刷新条目，或由后合入方顺延编号，禁止各自写入冲突脚本或互相恢复旧版本 |

---

## 4. 数据模型

### 4.1 数据库

**无集合字段类型、索引与结构变更**。更新 `cloudworkloads` 中预制工作负载的脚本文本与参数默认值数据：

| 集合 | 写方 | 变更 |
|---|---|---|
| `cloudworkloads` | `admin-api`（迁移写入预制项） | 4 条 NixOS 预制项 `initScript` 刷新为修复后的脚本版本；`playwright-nixos` 的 `paramSchema` 中 `playwright_download_host` 默认值由已下架内网地址更新为公开国内镜像 `https://registry.npmmirror.com/-/binary/playwright`（仅默认值命中历史内置值且未被管理员定制时）；`name` / `presetKey` / `dependsOnWorkloadIds` / `paramSchema` 结构字段与类型 / `visibility` 不变 |
| `admin_migrations` | `admin-api` | 新增刷新迁移 `029-nixos-runtime-refresh` 执行记录 |
| `cloudhosts` / `cloudcontainers` | 各自唯一写方 | 无变更；既有镜像快照、`installedWorkloads` 与运行期执行日志语义不变 |

数据不变量：

- 迁移 028 不可变；新部署经 028 播种历史脚本后由刷新迁移顺序收敛，存量经同一刷新迁移收敛，两种路径最终脚本与参数默认值一致。
- 刷新迁移只处理 `workloadKind='standard'` 且 `presetKey` 命中的 NixOS 预制项；不触碰 Ubuntu 预制项、自定义工作负载与 Harness 工作负载。
- 管理员定制过的脚本或参数默认值必须保留；已删除的预置项不恢复。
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
    participant N as 受控特权 Nix（root via sudo）
    participant R as 本地 registry.json
    participant M as 公开国内镜像 / 覆盖源

    K->>E: PID 1 启动（可能挂载空 /home/worker）
    E->>W: 幂等写 ~/.npmrc（默认 npmmirror 或覆盖源）
    E->>W: 导出 npm_config_registry / pnpm_config_registry 与三端一致 PATH
    E->>W: 检测系统 node/pnpm 可用（跳过 nvm）
    E->>AG: setpriv 降权启动 agent-gear
    AG->>M: pnpm info / add -g（默认国内镜像）
    AG->>CC: register 上线
    CC->>WL: workload:run（worker 身份）
    WL->>WL: 幂等锚点检查（已就绪直接校验）
    WL->>N: sudo 受控执行：清理旧 Node.js 条目 / profile remove / profile install
    N->>R: 解析 nixpkgs → 本地 store 路径（受 GC Root 保护）
    N->>M: 从国内缓存/覆盖源获取二进制
    N->>N: 安装到托管 profile（/nix/store root 所有）
    WL->>W: 清除命令缓存，按三端统一 PATH 校验目标工具/版本
    WL-->>CC: workload:result success / failed
```

### 5.2 关键设计点

#### 设计点 1：默认公开国内镜像与配置覆盖

- 镜像构建参数、入口回退源、NixOS 预制脚本与 `playwright-nixos` 默认参数统一改为公开国内镜像地址，移除已下架内网地址；CI 断言同步改为公开默认值与覆盖行为断言；
- 入口的 `bootstrap_home` 在「命中系统预装 node 提前返回」之前或之外独立执行包源配置步骤，幂等且失败按既有 `bootstrap_fail` 语义处理；运行环境变量由统一 `run_as_worker` / `run_as_worker_exec` 构造路径透传，保证 `agent-gear` 与工作负载子进程继承同一当前镜像源；
- 覆盖优先级：运行时环境变量/构建参数/工作负载参数显式配置 > 平台默认公开国内镜像；挂载旧存储中残留的旧用户配置在入口幂等重写为当前配置，不沿用失效地址。

#### 设计点 2：单用户 Nix 受控特权、profile 隔离与版本切换

- **权限边界**：保持 `/nix/store` 与 `/nix/var/nix` 属主为 root、不启用 `nix-daemon`；所有触及 store/DB 的 Nix 操作（求值 `nix eval`、`nix profile install/remove` 等）统一经受控特权入口（root via `sudo`）执行，显式指定托管 profile 与全局配置；worker 不经 `sudo` 直接执行 store/DB 操作不作为契约，从而避免单用户模式下 `db.sqlite` 写锁/WAL 权限不确定性。受控调用需显式保留 `NIXPKGS_ALLOW_UNFREE` 等必要环境变量或纳入 `env_keep`；
- **托管 profile**：固定为 `/nix/var/nix/profiles/zag-worker`，与系统默认 profile 隔离；root 写入、worker 只读执行其中二进制；
- **Node.js 版本切换冲突清理**：安装前先受控列出并移除托管 profile 中全部 `nodejs_*` 条目（不影响其他软件包）；目标主版本等于系统默认预装版本且系统可解析时回落系统版本（托管 profile 不保留 Node.js 条目）；否则清空后安装目标版本；安装/移除后清理 shell 命令缓存并校验 `command -v node` 与 `node -v`，保证 24→20→22→24 等往返切换无文件冲突、无旧版本残留；
- **三端 PATH 一致**：`Dockerfile ENV PATH`、`/etc/profile`、入口 `WORKER_PATH` 使用 §3.3 同一顺序，托管 profile、用户 profile、`$HOME/.local/bin` 与 `/usr/local/bin` 均先于 `/nix/var/nix/profiles/default/bin`；`ENV PATH` 以 `/home/worker` 固化用户路径，确保 `kubectl exec` 非登录终端同样生效；
- **CI 校验口径**：运行期验证以 worker 身份通过受控特权入口执行 Nix 评估与安装路径校验（非裸 `nix eval`），并验证受控入口确实以 root 解析本地 store 且不触发公网全局 registry；
- 脚本安装后统一通过重新解析命令路径与版本输出做硬校验，避免 shell 命令缓存或旧 profile 遮蔽造成假通过。

#### 设计点 3：运行期 nixpkgs 固定、GC Root 保护与禁用远端全局 Registry

- 提交 `flake.lock` 锁定 `nixpkgs` 为 `nixos-25.05` channel 归档；构建期解析出的 nixpkgs flake 源位于 `/nix/store`；
- 构建期写入 `/etc/nix/registry.json`，将 indirect flake `nixpkgs` 映射到该本地 store 路径；
- **GC Root 保护**：在构建期执行 `nix-collect-garbage -d` 之前，为本地 nixpkgs 源 store 路径与 nix-ld 合并库目录建立持久化 GC Root（位于 `/nix/var/nix/gcroots/` 下的管理目录或持久 profile 链接），确保构建清理不会回收固定来源与兼容库；
- **禁用远端全局 Flake Registry**：在 `/etc/nix/nix.conf` 显式配置 `flake-registry = /etc/nix/registry.json`，彻底阻断运行期访问 `channels.nixos.org/flake-registry.json` 等远端全局注册表；保持 `experimental-features = nix-command flakes`、公开国内缓存优先、`fallback` 与超时配置；
- 构建参数 `NIXPKGS_URL` 支持替换 channel 归档来源为公开国内镜像或自定义源，使用替代来源时以 override-input 方式解析并生成本地 registry 映射与 GC Root；
- 运行期所有 Nix 求值/安装经设计点 2 的受控特权路径读取全局 `/etc/nix/nix.conf` 与 `/etc/nix/registry.json`。

#### 设计点 4：nix-ld 默认回退与合并库目录

- 在镜像构建期以 `pkgs.buildEnv` 将 nix-ld 运行库物化为真实合并库目录 `/run/current-system/sw/share/nix-ld/lib`（目录内包含 `ld.so` 与库文件，区别于环境变量 `NIX_LD_LIBRARY_PATH` 的冒号分隔路径列表），并纳入持久化 GC Root；
- 与架构对应的 `/lib64/ld-linux-x86-64.so.2`（x86_64）或 `/lib/ld-linux-aarch64.so.1`（aarch64）入口固定到已构建 shim 与 loader/库路径；
- 登录 shell 的 `/etc/profile.d/nix-ld.sh` 与入口透传继续保留，但不再是唯一来源；非登录终端缺失 `NIX_LD*` 环境变量时仍可执行外部预编译二进制。

#### 设计点 5：预制脚本版本化与存量刷新

- 归属本提案的 4 条 NixOS 预制脚本按「不可变历史版本 + 当前标准版本」管理；`playwright-nixos` 默认参数按「历史内置默认值 + 当前公开国内镜像默认值」判断，刷新迁移对存量执行字节/值精确匹配刷新；
- 迁移 028 保持不可变；全新部署按 `028 → 刷新迁移` 顺序执行自动收敛到当前标准版本，存量升级由刷新迁移完成收敛；两者最终结果字节一致；
- 管理员修改脚本或参数默认值后与历史版本不再匹配，迁移告警跳过并保留管理员版本；已删除项不重建；
- 与 #972 协调刷新迁移编号与 `playwright-nixos` 最终脚本文本，合并冲突或顺延编号，不修改历史迁移。

#### 设计点 6：镜像发布门禁顺序与验证口径

- CI 调整为先构建并加载本地镜像（`load: true`，不开启推送）→ 对本地镜像执行运行期验证 → 全部通过后再执行登录与推送标签；
- 验证覆盖：空 `/home/worker` 下默认公开国内镜像源生效与自定义源覆盖、受控特权入口下 worker 侧 Nix 求值/安装路径、Node.js 多版本往返切换、构建清理后固定来源与 nix-ld 合并库仍存在、非登录终端（清空入口/登录环境）PATH 与 nix-ld 外部二进制运行；
- 验证断言使用公开国内默认值与可覆盖口径，不包含已下架内网镜像地址。

---

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策项 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 单用户 Nix 权限策略 | 放开 `/nix` 属主/引入 `nix-daemon`，或要求 worker 直连 `nix eval` | 保持 root 所有、无守护进程；所有 store/DB 的求值与 profile 读写统一经受控特权入口（sudo） | **选项 B** | 单用户无 daemon 时 worker 直连 `db.sqlite` 存在写锁/WAL 权限不确定性；统一受控入口与 D1 权限边界一致，CI 亦按此口径验证 |
| D2 | 托管 profile 与版本切换 | 复用系统默认 profile；或直接重复 install 到托管 profile | 独立 profile `/nix/var/nix/profiles/zag-worker` + 切换前清理已有 `nodejs_*` 条目、同系统版本则回落 | **选项 B** | 避免与 `worker-env` 冲突，解决 24→20→22→24 往返切换的同名文件冲突与旧条目残留 |
| D3 | 默认镜像源策略 | 继续使用已下架内网默认值 | 默认公开国内镜像（npmmirror / TUNA + cache.nixos.org）+ 全链路配置覆盖 | **选项 B** | 遵循仓库 Owner 明确指令；默认可用且兼容部署环境自定义/内网覆盖 |
| D4 | 包源生效机制 | 仅依赖 `/etc/npmrc` 或仅设环境变量 | 用户级配置（`~/.npmrc`）+ 进程环境变量双通道 | **选项 B** | pnpm 不读取 `/etc/npmrc`、Nix npm 不读取它；环境变量覆盖所有子进程，用户级配置覆盖持久登录与直接调用 |
| D5 | 运行期 nixpkgs 固定与保护 | 远端 registry / tarball；仅写本地 registry 无 GC Root | 本地 store 路径 registry + 禁用远端全局 `flake-registry` + 持久化 GC Root | **选项 B** | 内网/公网均可离线解析、无远端全局注册表请求、构建期清理不误删来源与兼容库 |
| D6 | nix-ld 兼容方式 | 仅依赖登录 shell 环境变量 | `buildEnv` 合并库目录 + 默认回退路径 + GC Root + 环境变量兜底 | **选项 B** | 覆盖非登录终端，目录形态与 NixOS nix-ld 默认回退约定一致，非冒号路径列表 |
| D7 | 历史迁移处理 | 修改已执行的 028 及其单测 | 028 保持不可变，新增刷新迁移按字节/值匹配收敛 | **选项 B** | 符合仓库既有迁移演进模式；新部署与存量最终一致，保护管理员定制与已删除项 |
| D8 | PATH 作用面 | 只改入口与 `/etc/profile` | `Dockerfile ENV PATH`、`/etc/profile`、入口三端同序，托管/用户路径与 `/usr/local/bin` 先于系统默认 profile | **选项 B** | 覆盖 `kubectl exec` 非登录终端，兼容 #972 的 `/usr/local/bin` wrapper 优先级需求 |
| D9 | 发布门禁顺序 | 先推送再验证 | 构建并本地加载 → 验证 → 通过后推送 | **选项 B** | 确保验证失败镜像不会进入镜像仓库 |
| D10 | #972 协同方式 | 各自新增刷新迁移并改同一脚本 | 明确边界；刷新迁移编号/条目协调，`playwright-nixos` 合并为单一最终脚本 | **选项 B** | 避免重复迁移编号、脚本文本互相覆盖或旧版本回灌 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 公开国内镜像源（npmmirror npm / Node / Playwright，TUNA Nix 缓存与 channel，官方 cache.nixos.org 兜底） | 默认配置路径；不再依赖已下架内网镜像 |
| 依赖 | 自定义/内网镜像覆盖能力 | 构建参数、运行时环境变量与工作负载参数均可覆盖 |
| 依赖 | `admin-api` 启动迁移机制 | 刷新迁移启动时自动执行，失败不阻断并按 runner 语义重试 |
| 依赖 | 与 Issue #972 的迁移/脚本协同 | 统一 `playwright-nixos` 最终脚本与迁移编号，避免冲突 |
| 约束 | 单用户 Nix、无 `nix-daemon` | 所有 store/DB 操作经受控特权入口，不得要求容器内 systemd 或守护进程 |
| 约束 | `/home/worker` 可能被 PVC 遮蔽 | 工具链、默认源配置逻辑、registry、GC Root、nix-ld 回退位于镜像系统层，不依赖主目录预置文件 |
| 约束 | 管理员可定制预制脚本与参数默认值 | 刷新仅按历史版本精确匹配，不强制覆盖 |
| 约束 | 历史迁移不可变 | 不修改 028 与既有迁移测试 |
| 约束 | 镜像需公网/国内网络可构建 | 构建期可使用公开源；运行期默认公开国内镜像优先并保留官方兜底 |
| 约束 | 日志可观测性契约 | entrypoint、迁移与脚本日志遵循 `contracts/observability.md`，迁移使用结构化 logger 且禁止 `console` |

---

## 7. 项目结构与改动边界

沿用现有仓库结构，不新增服务、包或顶层模块：

- `deploy/images/worker-nixos/`：镜像构建定义、Flake 锁定、GC Root 与 registry 配置、三端 PATH、入口脚本与静态/单元测试、构建说明；
- `servers/admin-api/src/migrations/`：新增 NixOS 预制工作负载刷新迁移（不修改 028），更新脚本与 Playwright 默认参数值；
- `.github/workflows/build-worker-nixos-image.yml`：镜像构建加载、运行期验证与推送顺序调整，默认公开源断言更新；
- `docs/knowledges/domain/40-云资源与Harness/`：同步运行期契约与 CloudWorkload 数据刷新不变量。

具体文件级改动清单与实现顺序由下游「实现方案」节点给出。

---

## 8. 非功能需求

### 8.1 性能

- 运行期 `nixpkgs` 解析命中本地 registry + GC Root 保护来源，不产生远端全局注册表请求；安装耗时取决于公开国内缓存命中率；
- 入口包源配置与 PATH 构造为 O(1) 幂等文件/环境操作，不增加镜像冷启动网络请求；
- Node.js 版本切换仅清理/安装 Node.js 相关 profile 条目，不触发无关软件包重装；
- 镜像构建期完成 flake 解析、GC Root 与 registry 生成，不在容器启动阶段重复求值。

### 8.2 安全

- `/nix/store`、`/nix/var/nix` 维持 root 属主，不因修复放宽权限；
- 特权安装/移除仅经受控入口作用于托管 profile，worker 不直接写 store DB；不新增凭据或密钥；
- 默认镜像源地址为普通配置，不输出 token、cookie 或鉴权头；入口与迁移日志沿用脱敏与结构化日志口径。

### 8.3 可观测性

- 入口日志继续输出单行 JSON（`service=zag-worker`、`component=worker-entrypoint`），记录包源配置结果、节点检测、pnpm 与 `agent-gear` 安装结果；
- 工作负载脚本向 stdout/stderr 输出镜像源、受控安装/移除动作、版本切换清理结果与校验结果，失败时给出明确错误；
- 刷新迁移使用独立结构化 logger 记录脚本/参数默认值更新、管理员定制跳过与缺失项跳过，不输出脚本全文；
- 镜像验证失败时输出具体失败项，并保证失败镜像未推送。

### 8.4 兼容性

- Ubuntu 镜像、Ubuntu 预制工作负载、存量云容器与休眠唤醒流程零改动；
- 保留既有环境变量与 profile 路径兼容：`NPM_REGISTRY`、`NIX_LD`、`NIX_LD_LIBRARY_PATH`、`/etc/profile.d/nix-ld.sh`、`/etc/npmrc` 继续存在；
- 同时支持 x86_64 与 aarch64 镜像构建，nix-ld 入口与合并库目录按架构适配；
- PATH 顺序同时兼容 #972 的 `/usr/local/bin` wrapper 优先级要求。

---

## 9. 测试策略边界与发布门禁

本章节只确定验证边界，不展开测试矩阵：下游「实现方案」节点依据本提案第 10 章验收标准拆解入口单元测试、刷新迁移幂等与管理员定制保护测试、镜像构建后运行期校验与回归范围。发布门禁固定为「构建并本地加载镜像 → 运行期验证 → 通过后才推送标签」，任一验证失败不得推送 NixOS 镜像。

---

## 10. 验收标准

- [ ] 技术方案评审通过，PRD 与技术方案一致
- [ ] 领域模型已同步更新（`docs/knowledges/domain/40-云资源与Harness/`）
- [ ] 无对外 API / GraphQL / 事件契约与 schema 结构变更；`contracts/` 无需修改的理由成立
- [ ] 所有默认镜像源与 CI 断言移除已下架内网地址，默认使用公开国内镜像（npmmirror / TUNA + cache.nixos.org 兜底），并支持配置覆盖
- [ ] 空用户主目录下 NixOS 容器默认公开国内镜像源生效，核心工作组件安装与周期升级使用当前配置源
- [ ] 所有 Nix 求值/安装/移除经受控特权入口执行；Node.js 在 20 / 22 / 24 之间往返切换清理旧条目并让目标版本生效；.NET / MongoDB / Playwright 校验通过且 Chromium 可执行路径可运行
- [ ] `flake.lock` 已提交；运行期 `nixpkgs` 命中本地受 GC Root 保护的来源；远端全局 Flake Registry 已禁用；镜像清理后来源与 nix-ld 合并库目录仍存在
- [ ] `Dockerfile ENV PATH`、`/etc/profile`、入口三端 PATH 顺序一致，托管 profile 与 `/usr/local/bin` 先于系统默认 profile；非登录终端清除 `NIX_LD*` 后可运行外部预编译二进制
- [ ] 028 未修改；刷新迁移对未定制脚本与 Playwright 默认参数值幂等刷新、对管理员定制跳过告警、不恢复已删除项；全新部署与存量升级结果一致；与 #972 无迁移编号/脚本冲突
- [ ] 镜像构建验证覆盖上述运行期关键行为，且先本地验证通过后才推送镜像
- [ ] Ubuntu 镜像与既有云容器行为无回归

---

## 11. 相关文档

- 产品方案：[20270102-worker-nixos-runtime-fixes.md](../../product/draft/20270102-worker-nixos-runtime-fixes.md)
- 前置方案：[20261230-feat-worker-image-selection.md](./20261230-feat-worker-image-selection.md)
- 领域模型：[00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- 开发规范：[common-rules.md](../common-rules.md)、[backend-rules.md](../backend-rules.md)、[AGENTS.md](../AGENTS.md)
- 可观测性契约：[contracts/observability.md](../../../contracts/observability.md)
- 需求来源：GitHub Issue `Deliay/z-agent-gear#971`（含 Owner 关于内网镜像下架、使用公开国内镜像的说明）
- 协同需求：GitHub Issue `Deliay/z-agent-gear#972`
