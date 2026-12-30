---
description: 云容器基础镜像选择（ubuntu-container / nixos-container）、NixOS Worker 镜像与对等工作负载分阶段实现方案
type: Permanent
---

# 云容器基础镜像选择与 NixOS 镜像支持 - 实现方案

**关联 PRD**: [20261230-worker-image-selection.md](../../product/draft/20261230-worker-image-selection.md)  
**关联技术方案**: [20261230-feat-worker-image-selection.md](../proposals/20261230-feat-worker-image-selection.md)  
**创建日期**: 2026-12-30  
**开发模式**: Contract-First + TDD（红-绿-重构）

---

## 1. 实施阶段总览

```mermaid
flowchart LR
    P0[Phase 0\n契约先行] --> P1[Phase 1\nNixOS Worker 镜像与 CI]
    P0 --> P2[Phase 2\nadmin-api 模型 / CRUD / 迁移 028]
    P0 --> P3[Phase 3\ncloud-controller 动态镜像支持]
    P2 --> P4[Phase 4\nagent-api 镜像选择 / 兼容校验 / 唤醒 / GitHub]
    P3 --> P4
    P4 --> P5[Phase 5\nadmin-web & agent-web 前端联动]
    P1 --> P6[Phase 6\n集成测试 / E2E / 镜像实测验收]
    P5 --> P6
```

- **Phase 0**：契约文件更新（唯一事实源）；
- **Phase 1**：`deploy/images/worker-nixos/` NixOS Worker 镜像（预装 Docker + pnpm）与 GitHub Actions 构建流水线（可与 Phase 2/3 并行）；
- **Phase 2**：`servers/admin-api` 扩展 `CONTAINER` 工作负载、互斥依赖校验与 `028-container-workloads-and-nixos` 幂等迁移；
- **Phase 3**：`servers/cloud-controller` 支持按容器传入 `image` / `containerKey` 创建 K8s Job；
- **Phase 4**：`servers/agent-api` 实现前台镜像目录、创建校验与快照、运行期兼容过滤、休眠唤醒镜像透传与 GitHub 预设路由；
- **Phase 5**：`apps/admin-web` 与 `apps/agent-web` 界面与 GraphQL codegen 更新；
- **Phase 6**：API 集成测试、E2E 测试、NixOS 镜像构建与运行期验收。

---

## 2. 分阶段任务与文件清单

### Phase 0：契约更新（Contract-First）

| 文件 | 变更内容 |
|---|---|
| `contracts/admin-cloud-workload.graphql` | `CloudWorkloadKind` 新增 `CONTAINER`；`CloudWorkload` / `CreateCloudWorkloadInput` / `UpdateCloudWorkloadInput` 新增 `containerKey` / `containerImage`；补充校验规则与逐字错误文案 |
| `contracts/cloud-host.graphql` | 新增 `CloudHostContainerOption`；`CloudHostCapabilities.containerOptions`；`CloudHost.containerKey` / `containerDisplayName`；`CloudHostWorkloadItem.containerKey`；`CreateCloudHostInput.containerKey`；`cloudHostWorkloadCatalog(containerKey: String)` |
| `contracts/admin-cloud-container.graphql` | `adminStartCloudContainer` 新增可选 `containerKey: String`；`CloudContainer` 新增可选 `containerKey: String` |
| `contracts/cloud-controller-websocket.md` | `POST /internal/containers` 新增可选 `image` / `containerKey` 字段约定及缺省回落 `WORKER_IMAGE` 口径 |

### Phase 1：NixOS Worker 基础镜像与 CI

| 文件 | 变更内容 |
|---|---|
| `deploy/images/worker-nixos/flake.nix` & `flake.lock` | 锁定 `nixpkgs`（如 `nixos-25.05`），声明系统包集：`docker`、`docker-buildx`、`iptables`、`iproute2`、`fuse-overlayfs`、`conntrack-tools`、`e2fsprogs`、`pigz`、`kmod`、`nodejs_24`、基础工具（`bashInteractive`/`coreutils`/`util-linux`/`procps`/`shadow`/`sudo`/`git`/`gh`/`curl`/`gnupg`/`jq`/`openssh`/`cacert`/`tzdata`/`iana-etc`）、原生构建链（`python3`/`gnumake`/`gcc`/`pkg-config`）、`nix-ld` 及常用运行库 |
| `deploy/images/worker-nixos/Dockerfile` | `FROM nixos/nix:<pinned>`；构建期使用公网 `cache.nixos.org` 安装 Flake profile；系统级钉版安装 `pnpm@12.16.1`（位于 `/home/worker` 之外）；配置 `nix-ld` 动态链接器与 `NIX_LD`/`NIX_LD_LIBRARY_PATH`；建立 `/bin/sh`、`/bin/bash`、`/usr/bin/env`、`/usr/bin/docker`、`/usr/bin/dockerd`、`/usr/local/lib/docker/cli-plugins/docker-buildx` 符号链接；创建 `worker` (1000:1000) + `docker` 组；装配 `/run/wrappers/bin/sudo` (`4755`) + PAM + sudoers；构建完成后写入 `/etc/npmrc`（`NPM_REGISTRY`）与运行期 `/etc/nix/nix.conf`（`NIX_SUBSTITUTERS` 默认 `https://nexus.internal.fffdan.com/repository/nixos/ https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org`，`fallback = true`，`connect-timeout = 5`） |
| `deploy/images/worker-nixos/entrypoint.sh` | 复用既有保活/退出码 42/cgroup v2 委托/单行 JSON 日志/`agent-gear` 钉版周期自升级逻辑；`WORKER_PATH` 加入 `/run/wrappers/bin:/nix/var/nix/profiles/default/bin`；`bootstrap_home()` 优先检测系统 `node` 命中跳过 `nvm`；`ensure_pnpm()` 命中预装 `pnpm@12.16.1` |
| `deploy/images/worker-nixos/entrypoint.test.sh` | 覆盖 NixOS `WORKER_PATH`、系统 `node`/`pnpm` 跳过下载快速路径、`agent-gear` 安装与周期自升级、JSON 日志单行可解析、Dockerfile 静态核对（预装 `docker`/`pnpm`/`node`，禁预装 `agent-gear`） |
| `deploy/images/worker-nixos/BUILD.md` | NixOS 镜像构建参数、静态校验、tmpfs 模拟云存储 PVC 自验、Sysbox 嵌套 Docker 验证文档 |
| `.github/workflows/build-worker-nixos-image.yml` | 监听 `deploy/images/worker-nixos/**` 与手动触发；构建并推送 `worker-nixos:<sha>` / `:latest`；`Verify image` 执行静态校验 + `entrypoint.test.sh` |

### Phase 2：`servers/admin-api` 模型、校验与迁移 028

| 文件 | 变更内容 |
|---|---|
| `servers/admin-api/src/models/cloud-workload.ts` | `workloadKind` 枚举新增 `'container'`；新增 `containerKey`、`containerImage` 字段与 `uniq_cloud_workload_container_key` 部分唯一索引 |
| `servers/admin-api/src/graphql/schemas/cloud-workload.ts` & `resolvers/cloud-workload.ts` | 对齐契约新增枚举与字段映射 |
| `servers/admin-api/src/services/cloud-workload.ts` | 实现 `CONTAINER` 创建/更新校验、不可变保护、内置删除保护、以及 `validateSingleContainerDependency`（直接或传递依赖至多 1 个 `container`，超限抛 `workload cannot depend on multiple containers`） |
| `servers/admin-api/src/graphql/resolvers/cloud-container.ts` | `adminStartCloudContainer` 支持按 `containerKey` 解析 `image` 并传给 `cloud-controller` |
| `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts` | 1) 播种 `ubuntu-container` 与 `nixos-container`（支持 `DEFAULT_UBUNTU_WORKER_IMAGE` / `DEFAULT_NIXOS_WORKER_IMAGE` env 默认值）；2) 清洗存量无容器依赖的 `standard` 工作负载追加 `ubuntu-container` 依赖；3) 播种 7 条 NixOS 对等预制标准工作负载（`docker-nixos` / `nodejs-nixos` / `dotnet-nixos` / `aspire-nixos` / `github-nixos` / `playwright-nixos` / `mongodb-nixos`），全部依赖 `nixos-container` |
| `servers/admin-api/src/migrations/runner.ts` | 注册 `028-container-workloads-and-nixos` |
| 对应单测文件 (`*.test.ts`) | 覆盖 TDD 用例：T-ADM-C1 ~ T-ADM-C8（见 §3） |

### Phase 3：`servers/cloud-controller` 动态镜像调度

| 文件 | 变更内容 |
|---|---|
| `servers/cloud-controller/src/models/cloud-container.ts` & `repositories/container-repository.ts` | `CloudContainer` 新增可选 `containerKey: string | null` |
| `servers/cloud-controller/src/models/cloud-workload.ts` & `repositories/workload-repository.ts` | 只读镜像同步 `workloadKind` 含 `'container'`、`containerKey`、`containerImage` |
| `servers/cloud-controller/src/routes/internal-api.ts` | `POST /internal/containers` 校验并接收可选 `image` / `containerKey` |
| `servers/cloud-controller/src/services/container-service.ts` & `k8s-job-manager.ts` | `startContainer` / `startHarness` 使用 `options.image || config.image` 落库并传给 `K8sJobManager.createJob`（Job 容器 `image` 优先取参数，缺省回落全局 `config.workerImage`） |
| 对应单测文件 (`*.test.ts`) | 覆盖 TDD 用例：T-CC-C1 ~ T-CC-C4（见 §3） |

### Phase 4：`servers/agent-api` 镜像目录、校验、快照与路由

| 文件 | 变更内容 |
|---|---|
| `servers/agent-api/src/models/cloud-workload.ts`、`cloud-host.ts`、`cloud-container.ts` | `cloudworkloads` 只读镜像补 `containerKey`/`containerImage`；`cloudhosts` 新增 `containerWorkloadId`/`containerKey`/`containerDisplayName`/`containerImage`；`cloudcontainers` 只读镜像补 `containerKey` |
| `servers/agent-api/src/services/cloud-workload-catalog.ts` & `cloud-workload-reader.ts` | 新增 `listContainers(tenantId)`、`findContainerByKey(key, tenantId)`、`resolveWorkloadContainerMap(allWorkloads)`；`findGithubPreset(containerKey)` 按镜像返回 `github-nixos` 或 `github` |
| `servers/agent-api/src/services/cloud-host-workload-plan.ts` | `resolveCreateWorkloadPlan` 增加 `selectedContainerId` 参数：校验所有选中及传递依赖的负载不冲突于目标容器镜像，并在展开 `entries` 时过滤 `workloadKind === 'container'` 节点 |
| `servers/agent-api/src/services/cloud-host/lifecycle.ts`、`start-payload.ts`、`presenter.ts`、`shared.ts` | `getCapabilities` 输出 `containerOptions`；`createCloudHost` 校验 `containerKey`（默认 `ubuntu-container`）、写入镜像快照、透传 `image` & `containerKey` 给 `cloud-controller`；`mapCloudHost` 映射 `containerKey` / `containerDisplayName`（历史行回退 `ubuntu-container` / `Ubuntu`） |
| `servers/agent-api/src/services/cloud-host-wake-service.ts` | 休眠唤醒复用 `host.containerImage` & `host.containerKey` 快照 |
| `servers/agent-api/src/services/cloud-host-workload-service.ts` | `listCatalog(tenantId, containerKey?)` 附带每项解析后的 `containerKey` 并支持按参数过滤；`list(userId, controllerId)` 按云容器 `containerKey` 过滤兼容项（隐藏 `container` 类）；`install()` 拒绝 `container` 类与跨镜像不兼容负载 |
| `servers/agent-api/src/services/cloud-host-github-service.ts` | 根据 `host.containerKey` 路由 `findGithubPreset(containerKey)` |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` & `resolvers/cloud-host.ts` | 对齐 `contracts/cloud-host.graphql` 更新 schema 与 resolver |
| 对应单测文件 (`*.test.ts`) | 覆盖 TDD 用例：T-AG-C1 ~ T-AG-C10（见 §3） |

### Phase 5：前端 `admin-web` 与 `agent-web`

| 文件 | 变更内容 |
|---|---|
| `apps/admin-web/src/graphql/**` & codegen | 更新工作负载与容器相关 GraphQL 查询/变更与生成类型 |
| `apps/admin-web/src/components/cloud-workloads/**`（工作负载表格与表单弹窗） | 支持 `CONTAINER` 类别展示与筛选；创建/编辑弹窗支持 `CONTAINER` 表单（`containerKey`、`containerImage`、脚本可选、禁用依赖选择）；`STANDARD`/`HARNESS` 编辑时在依赖选择区清晰提示所属容器镜像 |
| `apps/agent-web/src/graphql/**` & codegen | 更新 `cloudHostCapabilities`、`cloudHostWorkloadCatalog`、`createCloudHost`、`CloudHost` 类型与操作 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | 新增「基础镜像」选择器（默认 `ubuntu-container`）；切换镜像时自动按 `containerKey` 过滤下方预装工作负载与 Harness 选项，自动清空已选不兼容项并提示 |
| `apps/agent-web/src/components/cloud-host/CloudHostWorkloadsSection.tsx` & 详情卡片组件 | 卡片/详情展示基础镜像徽标；运行期工作负载列表仅渲染服务端返回的兼容项 |

---

## 3. TDD 核心测试行为清单

| 编号 | 模块 | 验证行为 |
|---|---|---|
| **T-IMG-1** | `worker-nixos` | `entrypoint.test.sh`：系统已预装 `node` + `pnpm` 时 `bootstrap_home` 跳过 `nvm` 下载、`ensure_pnpm` 跳过 `npm install -g`，直接进入 `update_agent_gear` |
| **T-IMG-2** | `worker-nixos` | 静态与容器实测：`nix`、`docker`、`dockerd`、`docker buildx`、`pnpm` (`12.16.1`)、`node` (24.x)、`git`、`gh`、`sudo`、`/usr/bin/docker` 均可用；`agent-gear` 未预装；tmpfs 挂空 `/home/worker` 后全部仍可用 |
| **T-ADM-C1** | `admin-api` | 创建 `CONTAINER` 工作负载校验：`containerKey` 必填/正则/唯一、`containerImage` 必填、允许无脚本、禁止 `dependsOnWorkloadIds` |
| **T-ADM-C2** | `admin-api` | `STANDARD`/`HARNESS` 直接或传递依赖 2 个不同 `CONTAINER` 时拒绝并报 `workload cannot depend on multiple containers` |
| **T-ADM-C3** | `admin-api` | 内置 `ubuntu-container` / `nixos-container` 不可删除、不可改 `workloadKind` / `containerKey`，允许改 `displayName` / `containerImage` / `visibility` |
| **T-ADM-C4** | `admin-api` | Migration 028 幂等性：首次运行播种 2 容器 + 清洗存量 Ubuntu 标准负载 + 播种 7 个 NixOS 预制负载；二次重跑无重复、不覆盖管理员修改、不恢复已删项 |
| **T-CC-C1** | `cloud-controller` | `POST /internal/containers` 传入 `image` + `containerKey` 时，K8s Job `containers[0].image` 与落库 `cloudcontainers.image/containerKey` 使用传入值；省略时回落 `config.workerImage` / `null` |
| **T-CC-C2** | `cloud-controller` | `POST /internal/containers` 传入非法 `image`（空白/超长）返回 400 |
| **T-AG-C1** | `agent-api` | `cloudHostCapabilities` 返回受租户可见性过滤的 `containerOptions`（隐藏镜像不暴露） |
| **T-AG-C2** | `agent-api` | `createCloudHost` 缺省 `containerKey` 默认解析 `ubuntu-container`；传入 `nixos-container` 下发 NixOS 镜像并写入快照 |
| **T-AG-C3** | `agent-api` | `createCloudHost` 传入不可见/不存在 `containerKey` 报 `container image is not available: <key>`；混选 NixOS 容器 + Ubuntu 工作负载报 `workload is incompatible with selected container: <name>` |
| **T-AG-C4** | `agent-api` | `resolveCreateWorkloadPlan` 展开依赖后过滤掉 `container` 节点，不占用 10 条配额 |
| **T-AG-C5** | `agent-api` | `cloudHostWorkloads` 仅返回当前云容器镜像兼容负载（含已安装项）；`installCloudHostWorkload` 拒绝 `container` 类与跨镜像不兼容负载 |
| **T-AG-C6** | `agent-api` | `CloudHostWakeService` 唤醒休眠 NixOS 云容器时，复用 `host.containerImage` / `host.containerKey` |
| **T-AG-C7** | `agent-api` | `CloudHostGithubService` 在 Ubuntu 容器上选 `github` 预设，在 NixOS 容器上选 `github-nixos` 预设 |

---

## 4. 风险与回滚预案

| 风险 | 缓解措施 | 回滚方式 |
|---|---|---|
| 存量自定义标准工作负载已有 5 个依赖，无法直接追加 `ubuntu-container` | 清洗时先判传递依赖：若任一上游已依赖 `ubuntu-container` 则无需追加；仅根级满 5 依赖记录 `warn` 告警不阻断启动 | 管理员可在后台手动调整依赖 |
| NixOS 镜像内第三方预编译二进制（如 Harness CLI / Aspire / Playwright）缺动态库 | 镜像层内置 `nix-ld` 与完整基础运行库集合（`stdenv.cc.cc.lib`/`glibc`/`zlib`/`openssl`），并在 Phase 6 实测验证 | 可通过独立 CI 快速补齐 `NIX_LD_LIBRARY_PATH` 发布新镜像 tag，不影响 Ubuntu 通道 |
| 新建云容器旧客户端未传 `containerKey` | 契约中 `containerKey` 为可选字段，服务端默认回落 `ubuntu-container` | 完全向后兼容，无升级窗口期断层 |
| `nixos-container` 初期需小范围灰度 | 管理员可在后台将 `nixos-container` 可见性设为 `HIDDEN` 并仅配置测试租户白名单 | 无需改代码即可秒级关闭或放量 |

---

## 5. 验收检查清单

- [ ] `bash deploy/images/worker-nixos/entrypoint.test.sh` 全绿
- [ ] `docker build deploy/images/worker-nixos` 成功且静态/空 PVC 动态自验通过
- [ ] `servers/admin-api`、`servers/agent-api`、`servers/cloud-controller` 全量单测与类型检查通过
- [ ] `apps/admin-web`、`apps/agent-web` 类型检查、单测与构建通过
- [ ] `tests/api` 新增用例与存量回归用例通过
- [ ] 既有 `deploy/images/worker/entrypoint.test.sh` 零回归
