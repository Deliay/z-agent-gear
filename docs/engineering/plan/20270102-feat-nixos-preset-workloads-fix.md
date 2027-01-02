---
description: NixOS 预制工作负载与 GitHub 项目设置修复（Issue #972）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：补齐 github-nixos 最终参数定义与共享 gh 凭据 wrapper 安装脚本、新增 030-nixos-preset-fixes 幂等刷新迁移（028 不可变、字节匹配、管理员定制保护、已删除不重建）、agent-api GitHub 设置额外工作负载创建前/执行期镜像兼容校验与 CloudHostWorkloadItem.presetKey 派生字段、agent-web 按 presetKey（旧服务端名称回退）锁定当前镜像 Github 预制项并仅展示 STANDARD 负载、worker-nixos 三端 PATH 顺序调整、Playwright/Docker/Aspire NixOS 脚本能力补齐、独立 API 集成测试 spec、上线单与验收 checklist
type: Permanent
---

# NixOS 预制工作负载与 GitHub 项目设置修复 - 实现方案

**功能名称**：NixOS 云容器预制工作负载与 GitHub 项目设置可靠性修复（Issue #972）
**关联 PRD**：[[../../product/draft/20270102-nixos-preset-workloads-fix.md]]
**关联技术提案**：[[../proposals/20270102-feat-nixos-preset-workloads-fix.md]]
**关联 Issue**：[Deliay/z-agent-gear#972](https://github.com/Deliay/z-agent-gear/issues/972)（协同并行需求 [#971](https://github.com/Deliay/z-agent-gear/issues/971)）
**实现计划版本**：v1.1（返工修订：同步 `origin/main` #971 后端 `029-nixos-runtime-refresh` 基线、合并 Playwright 最终脚本命名 `PLAYWRIGHT_NIXOS_SCRIPT_V3` 与历史匹配、纳入 #971 API 测试回填、修正 024 范围表述、修正 API Spec 受控编辑与可见容器用例）
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-nixos-preset-workloads-fix`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（Issue #972 方案一节、核心不变量 #21、对外契约表、口径陷阱）、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（CloudWorkload 不变量与 Issue #972 脚本能力契约、CloudHostSetupOperation 额外工作负载校验口径）、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`（Issue #972 方案、契约表）与 `docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`（GitHub 设置链路 NixOS 口径）；均随上游提交 `65f8f021` 位于同分支同一 PR。本实现计划不新增/修改领域概念、聚合字段、集合、状态机、权限或索引；实现期按 `common-rules.md`「代码 > 契约 > 领域模型文档」核对代码事实，若迁移最终编号或脚本/presetKey 实现细节与领域模型不一致则同步回写修正（尤其与 #971 协调后的迁移编号）。

> 本计划是 [[../proposals/20270102-feat-nixos-preset-workloads-fix.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约语义、错误文案、数据模型与设计取舍以技术提案 §2~§6 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-feat-nixos-preset-workloads-fix-api-spec.md]]。
>
> **上游审核状态与待确认事项落点**：方案审核通过、问题清单为空；4 项非阻断待确认事项统一在本文 §8.2 裁决——① `github-nixos` 参数严格采用 007→008→012 收敛后的最终口径（D4）；② Aspire 幂等分支仅在 `$HOME/.local/bin/aspire` 可执行时补软链、profile 单引号延时展开 `$HOME`（目标脚本契约与 T-ADM-NPF-SCRIPT4）；③ 与 #971 的迁移编号与 `playwright-nixos` 最终脚本按 `origin/main`（`53bf245e`，已合入 `029-nixos-runtime-refresh`）事实裁决（D1/D3/D5）；④ `GithubProjectSetupDialog` 过滤 STANDARD 时保持 `cloudHostWorkloads` 服务端兼容列表与旧夹具/旧服务端兼容（D10）。
>
> **实现方案审核返工处理（v1.1）**：4 项阻断问题已修订——① API Spec `API-NPF-ADM2` 改以参数键合法的 `Docker (NixOS)` 做受控参数编辑/恢复并注明 `Github (NixOS)` 历史驼峰键不可经 `adminUpdateCloudWorkload(paramSchema)` 提交；② 基线更新为 `origin/main` `53bf245e`（`029` 已合入），Playwright 目标脚本改名 `PLAYWRIGHT_NIXOS_SCRIPT_V3`、保留 `029` 受控 profile/公开源回退并叠加 #972 能力，`030` 历史集合纳入 `029` V2，缺参复用 `029` 的 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`，并纳入 `nixos-runtime-refresh{.test.ts,-support.ts}` 回填与静态范围守卫；③ 修正 §1.3 历史迁移零改动范围（`028`/`029` 等只读，仅允许 `024` 输出逐字节等价引用抽取，024 既有测试零改动）；④ `API-NPF-AG3` 改用 `PUBLIC` 容器负载覆盖 `CONTAINER` 非 standard 分支并统一自定义夹具 `.id`。4 项非阻断建议亦已吸收（空 `workloadIds` 短路、F9 行号、只读工作区边界说明、PR 描述同步）。

## 1. 目标与范围

### 1.1 目标

按技术提案 §1.2 目标 1~7 与 §8 验收标准拆解为可执行任务：

1. **NixOS GitHub 项目设置主链路可用**：`github-nixos` 具备与现网 Ubuntu `github` 最终口径一致的 `repoFullName` / `targetPath` 参数定义；NixOS 云容器「配置 GitHub 项目」与 GitHub Issue 联动工作目录准备不再因未知参数失败（方案 §3.2 / §4.1 / §5.2）。
2. **NixOS 项目级 GitHub 凭据包装生效**：`github-nixos` 复用同源 `GH_WRAPPER_SCRIPT` 行为（marker / SKIP / `agent-gear github-token` / 单次子进程 env / 失败降级），`REAL_GH` 默认 `/nix/var/nix/profiles/default/bin/gh`；安装脚本（含幂等早退分支）强制 marker、PATH 命中 `/usr/local/bin/gh` 与 SKIP 版本三项硬校验，Ubuntu wrapper 输出字节不变（§5.2.1 / §5.2.2）。
3. **worker-nixos 命令搜索顺序修复**：`Dockerfile ENV PATH`、`/etc/profile`、`entrypoint.sh WORKER_PATH` 三端统一令 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`，与 #971 PATH 契约同序且不破坏 Node.js/pnpm/Docker 既有解析（§5.2.3）。
4. **GitHub 项目设置镜像兼容与预制项标识**：`setupCloudHostGithubProject` 对额外 `workloadIds` 的合法性（`isValidObjectId`）、可见性、`workloadKind === 'standard'` 与 host `containerKey` 兼容校验全部位于进入互斥区及锁定 `CloudHost.githubAccountId` 之前（拒绝零副作用），执行期再次防御；`CloudHostWorkloadItem` 增量输出派生 `presetKey: String`（不落库），前端按 `presetKey`（旧服务端名称回退）识别并锁定当前镜像对应的 Github 预制项，弹窗仅展示 `STANDARD` 负载（§3.1 / §3.2 / §5.3）。
5. **Playwright / Docker / Aspire (NixOS) 能力补齐**：按技术提案 §3.3 / §5.4 与 §8 行为契约落地——Playwright 去吞错、配置双导出（下载地址先写、Chromium 路径解析后再写）与两层硬校验；Docker 对齐 Ubuntu V6 的非法字符校验、托管配置判定/备份/清空清理/重启/生效硬校验；Aspire 前置依赖校验、幂等补链与 profile 持久化、版本硬校验（与 #971 合并最终 Playwright 脚本）。
6. **存量幂等收敛**：028 不可变；新增迁移 `030-nixos-preset-fixes` 按 `presetKey` 对 4 条未定制 NixOS 预制项做脚本字节匹配刷新与缺失参数补齐；管理员定制跳过并告警、已删除不重建、重复执行幂等；新部署与存量升级最终字节一致（§4.1 / §5.1 / §6.2）。
7. **零回归与交付物**：Ubuntu 镜像/预制工作负载、云容器生命周期、GitHub Issue 联动状态机、权限模型与既有 API 零回归；产出本实现方案与独立 API 集成测试 spec 并同分支提交；PR 描述列出受影响领域模型文档。

### 1.2 在范围

- **contract**：`contracts/cloud-host.graphql` 的 `CloudHostWorkloadItem` 仅追加可选 `presetKey: String`；`servers/agent-api/src/graphql/schemas/cloud-host.ts` 逐字同步；`apps/agent-web` GraphQL Codegen 生成物随分支提交；其余契约零变更。
- **backend（`servers/admin-api` + `servers/agent-api`）**：
  - `admin-api`：共享参数化 gh wrapper 模板；4 条 NixOS 当前目标脚本与参数常量；新迁移 `030-nixos-preset-fixes` 及注册；对应单测与 `no-console` 守卫。
  - `agent-api`：`CloudWorkloadCatalogItem`/`CloudHostWorkloadItem` 派生 `presetKey` 输出；共享镜像兼容判定；`CloudHostGithubService.createOperation` 创建前校验与 `runWorkloadStep` 执行期再次校验；对应单测与 schema 契约双写守卫。
- **frontend（`apps/agent-web`）**：`CLOUD_HOST_WORKLOADS` / `CLOUD_HOST_WORKLOAD_CATALOG` queries、手写类型、codegen 生成物；`isGithubPresetWorkload` 统一判定与 `presetKey`/名称回退；`useGithubProjectForm` 预制项锁定与 STANDARD 过滤；`GithubProjectSetupDialog` 复用判定、徽标/禁用与错误透出；unit/browser 测试。
- **infra（`deploy/images/worker-nixos/`）**：`Dockerfile`、`entrypoint.sh`、`entrypoint.test.sh` 的 PATH 顺序调整与静态/入口断言；镜像按既有发布流程重新构建与更新。
- **qa**：`admin-api` 单测、`agent-api` 单测、`agent-web` unit/browser、`tests/api` 新增独立 API 集成测试（admin 预设数据/迁移结果 + agent GitHub 设置/`presetKey` 读模型）及既有全量回归；独立 API spec 文档。
- **文档**：本实现方案与独立 API 集成测试 spec；上游 PRD、技术提案与已同步领域模型不修改语义，仅在实现发现代码事实偏差或迁移最终编号变化时按规范回写。

### 1.3 不在范围

- **不修改历史迁移**：`servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts`（及单测）、`029-nixos-runtime-refresh.ts`（及单测）与其余 001~029 历史迁移零改动（028/029 脚本常量只读复用）；仅 `servers/admin-api/src/migrations/024-github-gh-wrapper.ts` 允许做输出逐字节等价的共享 wrapper 模板引用抽取，且其 `run()` 逻辑、旧版本集合与既有单测零改动。
- **不重复承接 #971 运行期基线**：公开国内镜像默认值、受控 Nix profile 全量安装/清理机制、Node.js 多版本切换、nix-ld 合并库目录、GC Root、flake 锁定、`/etc/nix` 本地 registry、CI 先验证后推送等归 #971；本计划只在 `playwright-nixos` 最终脚本与 #971 协调（D3），不实现其余 #971 项。
- **不修改 Ubuntu 镜像与 Ubuntu 预制行为**：`deploy/images/worker/`、Ubuntu `github` / `playwright` / `docker` / `aspire` 现网脚本与单测零改动（仅共享 wrapper 模板保持 Ubuntu 输出逐字节一致）。
- **不新增数据模型/契约能力**：无新集合、字段、索引、Redis key、SSE/WebSocket 事件、内部 REST 端点或错误码枚举；`cloudworkloads` 仅刷新数据；`cloudhosts`/`cloudcontainers`/`cloudworkloadlogs` 写语义不变。
- **不新增页面/权限/状态机**：不新增页面入口、路由、权限模型、云容器/工作流状态机；不实现工作负载卸载；不改 `issues-event-handler` 流程（其调用 `createOperation` 自动受益于参数与脚本修复）。
- **其他子项目生产代码零改动**：`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`apps/agent-web` 的 `NewCloudHostDialog` / `useCloudHostProvisioning` / 云容器详情等非本需求组件；`deploy/images/archiver/`、`aspire/`、`deploy/k8s/`、`.github/workflows/build-worker-nixos-image.yml`（D15）。
- **不新增 E2E**：不新增 `tests/e2e` 用例/不扩大 `@smoke`；不验证真实 K8s 镜像拉起与真实 NixOS 容器执行（脚本行为由 admin-api 单测的 bash 行为切片与镜像人工/上线单验证覆盖）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫先行（RED）<br/>contracts/cloud-host.graphql + schema<br/>agent-api/前端/API 新断言先红<br/>核对 #971 分支与迁移编号"]
    P1["Phase 1 admin-api 模板/脚本/迁移<br/>gh-wrapper-template + nixos-preset-scripts<br/>030-nixos-preset-fixes + index 注册 + 单测"]
    P2["Phase 2 agent-api 服务层<br/>presetKey 派生 + 共享兼容判定<br/>createOperation 前置校验 + runWorkloadStep 再校验"]
    P3["Phase 3 agent-web 数据层与弹窗<br/>queries/types/codegen<br/>isGithubPresetWorkload + STANDARD 过滤 + 锁定"]
    P4["Phase 4 worker-nixos 三端 PATH<br/>Dockerfile + /etc/profile + entrypoint.sh<br/>entrypoint.test.sh 断言"]
    P5["Phase 5 tests/api 集成闭环<br/>admin 预设迁移数据 + agent setup/读模型<br/>串行全量回归"]
    P6["Phase 6 文档/门禁/上线收口<br/>全量测试/build/graphql:check<br/>API spec 核对 + 上线单 + 领域模型核对"]

    P0 --> P1
    P0 --> P2
    P0 --> P3
    P1 --> P5
    P2 --> P5
    P3 --> P5
    P4 --> P5
    P1 --> P6
    P2 --> P6
    P3 --> P6
    P4 --> P6
    P5 --> P6
```

- **Phase 0 先行（必须最先）**：以最新 `origin/main`（本计划基线 `53bf245e`）核对迁移现状：`028-container-workloads-and-nixos` 与 #971 后端 `029-nixos-runtime-refresh` 已注册并合入（F10/F21），本需求使用 `030-nixos-preset-fixes`，注册顺序固定 `028 → 029 → 030`；先落地契约/schema 的 `presetKey: String` 与各层失败断言；运行 `cloud-host.test.ts` 的双写守卫应因 schema 先缺字段而 RED。
- **Phase 1 与 Phase 2/3 可并行（均依赖 P0）**：Phase 1 只动 `admin-api`（含引用 `029` 导出常量，不修改 `029` 文件），Phase 2 只动 `agent-api`，Phase 3 依赖契约字段与（验证时）agent-api 返回 `presetKey`；前端单测可先以 mock 数据 RED。
- **Phase 4 独立于 P1~P3**：只动 `deploy/images/worker-nixos/`；若 #971 先合入，先 `git fetch` 合并其 PATH/entrypoint.test.sh 口径，确保不产生第二套 PATH 定义或覆盖其托管 profile 目录（D1/D11）。
- **Phase 5 依赖 P1/P2（P3 用于回归）**：API 集成测试先按 spec 写入并验证 RED，后依赖迁移与 agent-api 实现转 GREEN；`tests/api` 强制串行，不并行 `tests/e2e`。
- **Phase 6 收口**：跑全部门禁与五子项目零改动回归；核对技术提案 §8 验收、领域模型文档与迁移编号/文件名/API spec 一致。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 约定：`新增` = 新建文件；`修改` = 存量改动；`生成物` = codegen 产物，禁止手改；`零改动` = 明确不改并给理由。迁移编号按 D1 采用 `030-nixos-preset-fixes`；#971 后端 `029-nixos-runtime-refresh` 已合入 `origin/main` `53bf245e`，注册顺序固定 `028 → 029 → 030`；不修改 028/029（仅 024 允许输出逐字节等价引用抽取），若未来编号变化则顺延下一空闲编号并同步更新测试/文档。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 修改 | `type CloudHostWorkloadItem` 追加可空字段与注释：`# 派生：工作负载的预制播种键（仅 preset 行有值；自定义/普通项为 null）。用于前端按服务端标识识别当前镜像对应的 Github 预制项（github / github-nixos），避免依赖可展示名称字符串匹配；旧服务端不返回该字段时前端按名称兼容回退。` + `presetKey: String`；不修改既有字段、非空约束、查询/变更签名、`CreateCloudHostInput` 与错误文案 | 提案 §3.1；PRD 功能点 3；领域模型 `CloudHostWorkloadItem.presetKey` |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 修改 | `CloudHostWorkloadItem` 增补 `presetKey: String`，与契约逐字一致（保留既有 `containerKey: String` 既有定义） | 提案 §3.1；`T-AG-NPF-SC1` 双写守卫 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | 改完 `queries.ts` 后执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成；禁止手改；`graphql:check` 零漂移 | `frontend-rules.md` L1；`frontend-testing-architecture.md` §3 |
| 其他契约（`contracts/admin-cloud-workload.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`） | **零改动** | 无管理端字段/错误/内部协议/事件/日志字段变化；`presetKey` 不属于 admin GraphQL 字段（F13） | 提案 §3.1 / §3.2 / §7.3 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | **修改（唯一数据写方）** | 新增共享 gh wrapper 模板、NixOS 当前目标脚本/参数常量、迁移 `030-nixos-preset-fixes`（脚本刷新 + 参数补齐 + 定制/缺失保护）与注册/单测 |
| `servers/agent-api` | **修改** | 派生 `presetKey` 读模型；共享镜像兼容判定；GitHub 设置 `createOperation` 前置校验与 `runWorkloadStep` 执行期再次校验；对应单测/schema 守卫 |
| `servers/controller-api` | **零改动** | 不涉及控制器网关、会话、ACP、Redis 中继或上传载荷；`presetKey`/迁移均不经过本服务 |
| `servers/cloud-controller` | **零改动** | `workload-plan.ts` 的 `normalizeProvidedParams` 与 `workload:run` 下发逻辑不变；修复在 `cloudworkloads` 数据定义侧，`github-nixos` 参数通过校验后自动被脚本消费；既有 `cloud-controller` 单测回归即可 |
| `packages/agent-controller` | **零改动** | `agent-gear github-token` 既有子命令与工作负载参数注入（`WORKLOAD_PARAM_*`）不变；NixOS wrapper 复用既有 CLI；无新参数/协议 |

#### 3.2.1 admin-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/migrations/gh-wrapper-template.ts` | **新增** | 单源导出 `GH_WRAPPER_MARKER = '# zag-gh-wrapper:v1'` 与 `buildGhWrapperScript({ realGh, fallbackRealGh }): string`：输出与现有 024 `GH_WRAPPER_SCRIPT` 同结构（第 2 行 marker、`REAL_GH="${ZAG_GH_REAL:-<realGh>}"`、不可执行回退 `<fallbackRealGh>`、仍不可用 stderr + exit 127、`ZAG_GH_WRAPPER_SKIP_TOKEN` 直通、`AGENT_GEAR` 解析顺序 `$ZAG_AGENT_GEAR_BIN` → `command -v agent-gear` → 固定候选路径、`agent-gear github-token </dev/null` 仅接受退出码 0 且单行无空白 ≤4096 字符才注入 `GITHUB_TOKEN`、非 3 失败 stderr 一行、最终 `exec "$REAL_GH" "$@"`）；Ubuntu 参数 `realGh=/usr/bin/gh`、`fallbackRealGh=/usr/local/bin/gh.zag-real` 输出与旧常量**逐字节一致** | 提案 §5.2.1；代码事实 F3；裁决 D2 |
| `servers/admin-api/src/migrations/024-github-gh-wrapper.ts` | 修改（仅引用抽取） | 改为从 `gh-wrapper-template.ts` 导入 `GH_WRAPPER_MARKER` 并导出 `GH_WRAPPER_SCRIPT = buildGhWrapperScript({ realGh: '/usr/bin/gh', fallbackRealGh: '/usr/local/bin/gh.zag-real' })`；`GITHUB_INIT_SCRIPT_V3` 内嵌文本与 `run()` 刷新逻辑/旧版本集合保持不变，输出字节零变化 | 提案 §5.2.1；代码事实 F3；裁决 D2 |
| `servers/admin-api/src/migrations/nixos-preset-scripts.ts` | **新增** | 导出当前目标脚本常量：`GITHUB_NIXOS_SCRIPT_V2`、`DOCKER_NIXOS_SCRIPT_V2`、`ASPIRE_NIXOS_SCRIPT_V2`、`PLAYWRIGHT_NIXOS_SCRIPT_V3`（与 #971 合并的最终版；不得复用 029 已导出的 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 名称）与参数常量 `GITHUB_NIXOS_PARAM_SCHEMA`（`repoFullName` label `仓库`、text、options `[]`、默认 `''`；`targetPath` label `Clone 前缀地址`、text、options `[]`、默认 `/home/worker/workspace`；不采用 007 初版）；脚本行为逐项满足提案 §3.3/§5.4：<br>• `GITHUB_NIXOS_SCRIPT_V2`：解析真实原生 gh（优先 `/nix/var/nix/profiles/default/bin/gh`，否则 PATH 排除 `/usr/local/bin/gh`）、缺失失败；非本平台 `/usr/local/bin/gh` 先移 `/usr/local/bin/gh.zag-real`；引号 heredoc 写入 `buildGhWrapperScript({realGh:'/nix/var/nix/profiles/default/bin/gh',fallbackRealGh:'/usr/local/bin/gh.zag-real'})` 并 chmod 0755；幂等早退分支同样执行硬校验；结尾与早退均校验 marker、`command -v gh | grep -qxF /usr/local/bin/gh`、`ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version`；PATH 未命中时 stderr 提示更新/重建 NixOS 工作容器镜像；安装期不触发 token/网络。<br>• `PLAYWRIGHT_NIXOS_SCRIPT_V3`（必须在 `029` 已合入的 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 基线上合并，不丢失 #971 运行期能力）：完整保留 `PROFILE="/nix/var/nix/profiles/zag-worker"`、`REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"`、`export npm_config_registry="$REGISTRY"`、`export pnpm_config_registry="$REGISTRY"`、`sudo -H nix profile install --profile "$PROFILE" nixpkgs#chromium`、`hash -r` 与零历史内网域名；叠加 #972 能力——Node/pnpm 就绪校验；`PLAYWRIGHT_DOWNLOAD_HOST` 优先级 `PLAYWRIGHT_DOWNLOAD_HOST` 环境变量 > `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` > 空（空则 stderr 参数指引并 `exit 2`，脚本内**不内置任何默认下载地址**，默认值唯一来源为 `paramSchema`（#971 已刷新为公开镜像 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`））；先将 `PLAYWRIGHT_DOWNLOAD_HOST` 持久化到 `/etc/profile.d/playwright.sh` 并导出当前进程；pnpm 全局安装 Playwright（已存在跳过）；经受控 Nix profile 安装 `nixpkgs#chromium`（无 `|| true`）；解析 Chromium 绝对路径（`command -v chromium` 或受控 profile bin `"$PROFILE/bin/chromium"`/`chromium-browser`）不存在/不可执行失败；再写入 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 到同一 profile 文件并导出当前进程（最终同时含两项导出，顺序为下载地址先写、路径解析后再写）；硬校验 `playwright --version`、`"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version`、通过全局 Playwright 模块（`pnpm root -g` / `NODE_PATH`）以该 executablePath headless（按需 `--no-sandbox`、设超时）启动并关闭 Chromium；已就绪幂等分支同样解析/校验路径并确保双导出齐全。<br>• `DOCKER_NIXOS_SCRIPT_V2`：对齐 Ubuntu V6——地址逗号拆分/trim/去尾 `/`/忽略空项；须以 `http://`/`https://` 开头且不含 `"`、`\`、空白（协议前缀非法 exit 2、含非法字符 exit 2，不写配置）；`/etc/docker/daemon.json` 去空白匹配 `^\{"registry-mirrors":\[[^]]*\]\}$` 判托管；非空：目标一致不写/不重启，托管不同覆盖，非托管存在则备份 `daemon.json.pre-zag-<timestamp>-<pid>` 后写入并告警，不存在则 `mkdir -p /etc/docker` 写入；空：托管删除并标记 `DAEMON_CHANGED=1`/`DAEMON_MANAGED_REMOVED=1`，非托管保留告警，无配置不操作；变更且 dockerd 运行先 TERM 等 ≤10s 超时 KILL 再重启，未运行启动并等 ≤30s 就绪，失败输出 `/var/log/dockerd.log` 尾部；硬校验 `docker version`、`docker buildx version`、有配置时 `docker info --format '{{json .RegistryConfig.Mirrors}}'` 包含全部地址、空地址且托管移除时文件不存在，未满足非零退出。<br>• `ASPIRE_NIXOS_SCRIPT_V2`：前置校验（先于下载与幂等分支）`command -v dotnet` 否则 stderr `.NET 未就绪，Aspire 无法初始化` exit 1；`command -v docker` 或 `docker info` 失败否则 stderr `Docker 未就绪，Aspire 无法初始化` exit 1；幂等分支：`command -v aspire` 或 `$HOME/.local/bin/aspire` 可执行时，仅当 `[ -x "$HOME/.local/bin/aspire" ]` 补建 `/usr/local/bin/aspire` 软链并补写 `/etc/profile.d/aspire.sh`，`aspire --version` 成功退 0；`ASPIRE_CLI_URL` 优先级 env > `WORKLOAD_PARAM_ASPIRE_CLI_URL` > 空，空则 exit 2 参数指引；下载解压至 `$HOME/.local/bin/aspire` 校验可执行；经 `${SUDO}` 建 `/usr/local/bin/aspire` 软链并写单引号 `'export PATH="$HOME/.local/bin:$PATH"'` 到 `/etc/profile.d/aspire.sh`（延时展开 `$HOME`）；当前进程导出 PATH；结尾 `aspire --version` 硬校验。<br>• 四脚本统一 `set -euo pipefail`、`SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=`、错误 stderr 可定位、不打印凭据/token、重复执行幂等；四脚本及其参数均不得引入历史内网域名默认值。<br>同时导出/复用参数常量：`DOCKER_REGISTRY_MIRRORS_PARAM`（复用 021 导出）、`ASPIRE_CLI_PARAM`（复用 004 导出）与 Playwright 参数定义（label `Playwright 下载代理地址`、text、options `[]`；缺参补齐时**显式复用** `029-nixos-runtime-refresh.ts` 导出的 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`（`https://registry.npmmirror.com/-/binary/playwright`），不得回落 028 内网域名） | 提案 §3.3 / §5.2.2 / §5.4；PRD 功能点 1/2/4/5/6；领域模型 Issue #972 脚本能力契约；裁决 D2/D3/D4/D5 |
| `servers/admin-api/src/migrations/030-nixos-preset-fixes.ts` | **新增** | 声明 `name = '030-nixos-preset-fixes'`；`logger.child({ component: 'migration/030-nixos-preset-fixes' })`；从 028 导入 4 条历史脚本常量，并从 `./029-nixos-runtime-refresh.js` 导入 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 与 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`（只读引用、不修改 029）；`playwright-nixos` 历史匹配集合**显式包含** `[028 PLAYWRIGHT_NIXOS_SCRIPT, 029 PLAYWRIGHT_NIXOS_SCRIPT_V2]`（见 D3），目标表：`github-nixos -> GITHUB_NIXOS_SCRIPT_V2` + `GITHUB_NIXOS_PARAM_SCHEMA`、`playwright-nixos -> PLAYWRIGHT_NIXOS_SCRIPT_V3` + 参数 key `playwright_download_host`（缺参补齐默认 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`，已有 key 不覆盖）、`docker-nixos -> DOCKER_NIXOS_SCRIPT_V2` + `docker_registry_mirrors`、`aspire-nixos -> ASPIRE_NIXOS_SCRIPT_V2` + `aspire_cli_url`；`run()` 逐个按 `presetKey` 查询 `CloudWorkload.findOne({ presetKey, workloadKind: 'standard', isPreset: true })`：<br>• 缺失（或 non-standard/非 preset）→ `missing_skipped`（warn/info，含 presetKey）跳过不重建；<br>• `initScript === target` → 进入参数补齐；<br>• `initScript ∈ 已知历史集合` → 刷新脚本进入参数补齐；<br>• 其他（含 null/管理员定制）→ `customized_skipped`（warn，含 presetKey、workloadId，不输出脚本全文）整条跳过（脚本与参数都不动）；<br>• 参数合并：仅按 key 补齐缺失项（追加到 `paramSchema` 末尾，保留既有字段顺序/默认值/options/label，不覆盖管理员已有 key）；`github-nixos` 缺 `repoFullName`/`targetPath` 时按 `GITHUB_NIXOS_PARAM_SCHEMA` 补齐；其余 key 缺失时按对应参数常量补齐；<br>• 仅有变更才写入：以 `{ _id, workloadKind: 'standard', isPreset: true, initScript: currentScript }` 为条件执行 `updateOne`（有变更时 `$set` 目标 `initScript` 与 `paramSchema`），`modifiedCount===1` 记录 `script_refreshed`/`params_refreshed`（可两次或一事件含 flags），0 视为并发变更/已收敛记录 `already_current` 或跳过告警；无变更记录 `already_current`；不 `create` 新文档、不改 `name`/`presetKey`/`dependsOnWorkloadIds`/`workloadKind`/`isPreset`/`visibility`/`visibleTenantIds` | 提案 §4.1 / §5.1 / §5.2.2 / §6.2；领域模型 `CloudWorkload` Issue #972 刷新不变量；裁决 D1/D4/D5/D16 |
| `servers/admin-api/src/index.ts` | 修改 | import `migration030NixosPresetFixes` 并注册到 `runMigrations([...])`：位于 `migration029NixosRuntimeRefresh` 之后，固定顺序 `028 → 029 → 030`；不修改 `029` 的 import/注册与行为；不调整其他迁移顺序 | 提案 §5.1；代码事实 F10/F11/F21；裁决 D1 |
| `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts`、`029-nixos-runtime-refresh.ts`、`029-nixos-runtime-refresh.test.ts`、`007-preset-github.ts`、`008-fix-github-workload-prefix.ts`、`012-worker-user-scripts.ts`、`021-docker-registry-mirrors.ts`、`004-aspire-cli-source.ts` | **零改动** | 历史迁移与常数只读复用（028 提供 4 条旧脚本与最终参数口径 F2/F4；029 提供 `PLAYWRIGHT_NIXOS_SCRIPT_V2`/`PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT` 供历史匹配与缺参补齐；021/004 仅导出参数常量）；不改其脚本/行为/单测/账本名 | 提案 §1.3 / §6.2 历史迁移不可变；F10/F21；裁决 D1/D3/D5 |

#### 3.2.2 admin-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/migrations/gh-wrapper-template.test.ts` | **新增** | ① Ubuntu 参数输出与旧 `GH_WRAPPER_SCRIPT` 逐字节一致（前置 golden 字符串/旧常量副本断言）；② NixOS 参数输出默认 `REAL_GH="/nix/var/nix/profiles/default/bin/gh"`、回退 `/usr/local/bin/gh.zag-real`；③ marker 位于第 2 行、SKIP 旁路、agent-gear 解析顺序、token 单行/长度/空白校验、非 3 退出降级、`exec "$REAL_GH" "$@"`；④ `bash -n` 语法通过 | 提案 §5.2.1；T-ADM-NPF-GW1 |
| `servers/admin-api/src/migrations/024-github-gh-wrapper.test.ts`、`024-github-gh-wrapper.behavior.test.ts` | **零改动（回归）** | 既有 `T-MIG-GW1~6` 与 `T-WRP*` 全部通过，验证 024 抽取模板后脚本/payload 字节与行为零变化；不修改/不删除既有断言 | 提案 §1.3 / §5.2.1；T-ADM-NPF-GW2 |
| `servers/admin-api/src/migrations/nixos-preset-scripts.test.ts` | **新增** | 用 `bash -n` 与行为切片（参考 021/024 测试的 marker 切片 + stub 执行）覆盖：<br>① `github-nixos`：wrapper 安装行为（真实 gh 定位排除 wrapper 自身/缺失失败；旧非平台 wrapper 让位 `.zag-real`；已存在本平台 wrapper 幂等覆盖；幂等早退仍校验 PATH 与 SKIP；PATH 未命中（模拟 `/nix/var/nix/profiles/default/bin` 在 `/usr/local/bin` 前）安装失败且 stderr 含更新/重建镜像提示；SKIP 版本成功；安装期不调用 agent-gear）；`GITHUB_NIXOS_PARAM_SCHEMA` 与 F2 最终口径逐字段一致。<br>② `playwright-nixos`（`PLAYWRIGHT_NIXOS_SCRIPT_V3`）：保留 029 受控 `PROFILE=/nix/var/nix/profiles/zag-worker`、`sudo -H --profile`、`npm_config_registry`/`pnpm_config_registry` 公开镜像回退、`hash -r` 与无历史内网域名；无 `|| true`；环境变量 > 参数 > 空与空 exit 2（脚本不内置默认 URL）；下载地址先持久化、Chromium 路径解析后再写 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 且 profile 文件最终含两项导出、重复执行不丢项；Chromium 安装失败非零；`chromium --version` 与 Playwright headless 启动校验失败非零、成功通过；幂等分支仍校验路径/双导出。<br>③ `docker-nixos`：协议前缀非法/含双引号/反斜杠/空白 exit 2 且不改配置；托管格式正则判定；非托管备份文件名/告警/保留；托管空地址删除标记；配置未变化不重启；`daemon.json` 写入转义正确；结尾 `docker info --format` 缺地址失败、空地址残留文件失败；`docker version`/`buildx version` 校验。<br>④ `aspire-nixos`：缺 dotnet → 中文错误 exit 1；缺 docker 或 `docker info` 失败 → 中文错误 exit 1；已安装且仅 `$HOME/.local/bin/aspire` 可执行才建软链、否则不建悬空软链；`/etc/profile.d/aspire.sh` 使用单引号延时展开 `$HOME`；下载地址空 exit 2；安装后 `aspire --version` 失败非零；幂等分支补入口/profile。<br>⑤ 四脚本均 `set -euo pipefail`、无凭据/token 明文输出、重复执行幂等 | 提案 §3.3 / §5.4 / §8；T-ADM-NPF-SCRIPT1~5；上游待确认 #2 |
| `servers/admin-api/src/migrations/030-nixos-preset-fixes.test.ts` | **新增** | 使用 `connectTestDb`/`clearTestDb`（对齐 028 测试）或等价 mocks 覆盖：<br>① 存量 4 条 028 旧脚本 + `github-nixos` 空参数 → 迁移后 4 条 `initScript` 字节等于目标常量、`github-nixos` 参数补齐为最终 `repoFullName`/`targetPath`、其余参数 key 存在且不丢既有默认值；`name`/`presetKey`/`dependsOnWorkloadIds`/`workloadKind`/`isPreset`/`visibility` 不变；<br>② 重复执行 / 已是目标版本 → 无写入、无重复文档、无告警误报（`already_current`）；<br>③ 管理员改写某条脚本（非历史/目标）→ 该条跳过并 `warn`（含 `presetKey`/`workloadId`），其他未定制项刷新；管理员修改 `targetPath.defaultValue` 或已有参数 key → 保留原值，只补缺失 key；<br>④ 删除某条预置项 → 跳过不重建；仅存在 Ubuntu/container/Harness/自定义项 → 全部不变；<br>⑤ 历史版本链与部署路径：① `029` V2 脚本 → `030` V3 刷新（不被误判为管理员定制）；② `028` V1 脚本 → 经 `029`（`PLAYWRIGHT_NIXOS_SCRIPT_V2`）→ `030`（V3）两阶段刷新与全新部署 `028 → 029 → 030` 最终字节一致；③ 仅 028 V1 存量直接执行 030 也可按历史集合刷新为 V3；Playwright 缺参补齐默认值为 029 公开镜像 `https://registry.npmmirror.com/-/binary/playwright`，绝无历史内网域名；<br>⑥ 日志结构化（test logger 记录 `script_refreshed`/`params_refreshed`/`customized_skipped`/`missing_skipped`/`already_current`，不输出脚本全文）；`name` 正确；028/029 文件与测试未修改 | 提案 §4.1 / §5.1 / §8；T-ADM-NPF-M1~M7；领域模型 `CloudWorkload` |
| `servers/admin-api/src/index.ts` 注册回归 | 无单独测试 | `pnpm --dir servers/admin-api test` 全量（含 `runner.test.ts`、`028` 测试、`no-console` 守卫）与 `build` 通过 | `common-rules.md`；T-REG |

#### 3.2.3 agent-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/cloud-workload-catalog.ts` | 修改 | `CloudWorkloadCatalogItem` 增 `presetKey: string \| null`；`map()` 从 `doc.presetKey` 映射（仅 string 非空保留，否则 null）；`findGithubPreset` 不变；其余目录方法/可见性不变 | 提案 §3.1 / §5.3.2；裁决 D9 |
| `servers/agent-api/src/services/cloud-workload-compatibility.ts` | **新增** | 共享兼容判定纯函数模块：`resolveHostContainerKey(host: { containerKey?: unknown }): string`（非空 trim 字符串原样，否则 `DEFAULT_CONTAINER_KEY`）；`assertWorkloadCompatibleWithContainer({ workload, containerKeyMap, hostContainerKey }): void`（`map.get(workload.id) ?? null` 为 null 或等于 host key 通过，否则抛 `workload is incompatible with selected container: ${workload.name}`）；导出供 `CloudHostWorkloadService`、`CloudHostGithubService` 复用，避免两处规则漂移 | 提案 §5.3.1；领域模型 `CloudHostSetupOperation` Issue #972；裁决 D8 |
| `servers/agent-api/src/services/cloud-host-workload-service.ts` | 修改 | ① `CloudHostWorkloadItem` 接口增 `presetKey: string \| null`；`toItem` 输出 `presetKey: item.presetKey ?? null`；`listCatalog` 输出 `presetKey: item.presetKey ?? null`；合成已删除已安装项补 `presetKey: null`；<br>② `list` 使用 `resolveHostContainerKey(host)` 替代内联 host key 解析（行为等价）；<br>③ `createInstallOperation` 兼容校验改调用共享 `assertWorkloadCompatibleWithContainer`（保留既有前置校验顺序、`Workload not found`/`container workload cannot be installed at runtime` 等既有错误与拒绝日志；host key fallback `ubuntu-container` 不变） | 提案 §3.1 / §5.3.1 / §5.3.2；代码事实 F6/F7；裁决 D8/D9 |
| `servers/agent-api/src/services/cloud-host-github-service.ts` | 修改 | ① `createOperation`：在现有 host/status/repo/prefix/account/auth 校验之后、`this.mutex.runExclusive(...)` 之前新增 `loadAndValidateExtraWorkloads(host, input.workloadIds)`：**`workloadIds` 为空/未传时直接返回 `[]` 并短路**（不调用 `catalog.findGithubPreset`/`findById`/`listAllUnfiltered`，保持既有单测仅 stub `findGithubPreset` 的零破坏）；非空时按顺序去重、忽略空/重复；先 `isValidObjectId(id)` 否则抛 `工作负载不存在或不支持安装`；读取 host `containerKey`（`resolveHostContainerKey`）与 `catalog.findGithubPreset(containerKey)` 获取固定 preset ID 并跳过同 ID（若固定 preset 缺失，此处不因 workloadIds 校验提前报 `Github 工作负载未配置`，该错误仍由 `runWorkloadStep` 按既有口径抛出；仅当能查到固定 preset 时跳过同 ID）；对每个额外 ID：`catalog.findById(id, String(host.tenantId ?? ''))` 不可见/不存在 → `工作负载不存在或不支持安装`；`workloadKind !== 'standard'` → `工作负载不存在或不支持安装`；再 `listAllUnfiltered()` + `resolveWorkloadContainerKeyMap` + `assertWorkloadCompatibleWithContainer` 不兼容抛 `workload is incompatible with selected container: ${workload.name}`；全部通过后才进入互斥区、CAS 锁定 `CloudHost.githubAccountId`、创建 operation；`CloudHostSetupOperation.create` 写入去重保序且排除固定 Github preset 的 `setupWorkloadIds: extras.map(id)`；<br>② `runWorkloadStep`：开始安装任何工作负载之前，重新执行与创建期相同的额外负载校验（同一 host `containerKey`、tenant 可见性、standard、兼容性；固定 Github ID 跳过；去重保序），失败则 `workload` 步骤 FAILED 且不调用 `startRuntimeWorkload`（不产生部分安装）；通过后再按既有顺序安装 Github 预设与 extras；<br>③ 不改 `runGitSetupStep`/`runSessionStep`/重试状态机/错误脱敏/既有单测语义；日志复用 `githubLogger` 既有事件口径，不输出 token | 提案 §3.2 / §3.4 / §5.3.1；PRD 功能点 2/3；领域模型 `CloudHostSetupOperation` Issue #972；裁决 D6/D7/D8 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 修改（见 §3.1） | `CloudHostWorkloadItem` 增 `presetKey: String`；resolver 无需改动（返回对象透传） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | **零改动** | `cloudHostWorkloads`/`cloudHostWorkloadCatalog` 直接返回 service 结果，GraphQL 默认字段解析自动透传 `presetKey`；`setupCloudHostGithubProject` 已透传 `workloadIds` 与错误转换 | 代码事实 F5/F6 |

#### 3.2.4 agent-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | 修改（追加断言） | 现有 `COMPARED_DEFINITIONS` 已含 `CloudHostWorkloadItem`，追加显式守卫：契约与运行时 schema 均含可空 `presetKey: String`（非 `String!`），既有 `containerKey: String`、`CreateCloudHostInput.containerKey` 定义不变 | 提案 §3.1；T-AG-NPF-SC1 |
| `servers/agent-api/src/services/cloud-workload-compatibility.test.ts` | **新增** | `resolveHostContainerKey`：字符串 trim、空白/缺省/非字符串回退 `ubuntu-container`；`assertWorkloadCompatibleWithContainer`：通用（map null）通过、匹配 key 通过、不匹配抛逐字 `workload is incompatible with selected container: <name>`；`resolveWorkloadContainerKeyMap` 直接/传递/环/缺失容错回归 | 提案 §5.3.1；T-AG-NPF-COMP1 |
| `servers/agent-api/src/services/cloud-host-workload-service.test.ts` | 修改（更新既有 + 追加） | ① 既有 `list`/`listCatalog` 期望对象补 `presetKey`（来自 mock catalog item；`presetKey: null` 兼容）；新增断言 `presetKey` 透传与合成 deleted installed 项 `presetKey: null`；<br>② `createInstallOperation` 兼容校验行为不变（含通用/兼容/不兼容错误文案），验证改走共享 helper 后 host key fallback 与既有错误优先级不变；<br>③ 既有 T-CHW/T-AH/T-845 全部回归 | 提案 §3.1 / §5.3；T-AG-NPF-WL1/WL2 |
| `servers/agent-api/src/services/cloud-host-github-service.test.ts` | 修改（追加用例） | 新增覆盖：<br>① `createOperation` 合法/空 `workloadIds` 既有行为不变：空/未传时 `setupWorkloadIds` 为 `[]` 且不调用 `catalog.findById`/`listAllUnfiltered`（既有仅 stub `findGithubPreset` 的单测不破坏）；非空 created doc `setupWorkloadIds` 去重保序且排除固定 Github ID；<br>② 非法 ObjectId（如 `'bad-id'`）→ `工作负载不存在或不支持安装`，且不进入 mutex（`CloudHost.updateOne`/`CloudHostSetupOperation.create`/`enqueue`/catalog.listAllUnfiltered 等按预期不调用/零副作用），不触发 Mongoose CastError；<br>③ 不存在/不可见（`findById` 返回 null）与非 standard（harness/container）→ 统一 `工作负载不存在或不支持安装`；不可见拒绝可触发既有 `logVisibilityDenied` 口径若设计如此（按实现保留日志不泄露）；<br>④ 不兼容 standard（mock `listAllUnfiltered` 含绑定其他容器的依赖图）→ 逐字 `workload is incompatible with selected container: <workload.name>`；host `nixos-container` + Ubuntu 绑定、host `ubuntu-container` + NixOS 绑定；拒绝时 `CloudHost.updateOne`（账号锁定）与 `CloudHostSetupOperation.create` 均未调用、无 enqueue；<br>⑤ 通过后进入 mutex 并创建 operation、锁定账号（既有 T-CHG12~16 回归）；<br>⑥ `runWorkloadStep` 执行期对存量 `setupWorkloadIds` 再次校验：不可见/非 standard/不兼容时在 `startRuntimeWorkload` 之前抛错且不出现部分安装；兼容 extras 正常安装；固定 Github ID 跳过；<br>⑦ 既有 T-CHG1~16/T-845-GH 全绿 | 提案 §3.2 / §3.4 / §5.3.1 / §8；PRD 功能点 2/3；T-AG-NPF-GH1~GH7 |
| `servers/agent-api/src/services/workflow/issues-event-handler.runner.test.ts` | **零改动（回归）** | Issue 联动调用 `createOperation({ userId, controllerId, accountId, repoFullName, targetPath, createSession:false })`（无 `workloadIds`）不因新增校验改变行为；`createOperation` 内部对 NixOS host 走 `findGithubPreset('nixos-container') -> github-nixos` | 代码事实 F14；PRD 功能点 1/2 |


### 3.3 frontend

#### 3.3.1 agent-web 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `CLOUD_HOST_WORKLOADS` 与 `CLOUD_HOST_WORKLOAD_CATALOG` 的选择集均追加 `presetKey`；字段顺序/operation 名称/变量不变 | 提案 §3.1；`frontend-rules.md` L1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 手写 `CloudHostWorkloadItemData` 增 `presetKey?: string \| null`（可选兼容旧夹具/旧服务端响应；`null`/缺省表示无 presetKey） | 提案 §3.1；代码事实 F16 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | `pnpm --dir apps/agent-web run graphql:codegen` 产出，禁止手改；`graphql:check` 门禁 | `frontend-rules.md` L1；`frontend-testing-architecture.md` §3 |
| `apps/agent-web/src/hooks/useGithubProjectForm.ts` | 修改 | ① `isGithubPresetWorkload(workload)` 统一判定：`isPreset !== true` 返回 false；若 `workload.presetKey` 为非空字符串，返回 `presetKey === 'github' \|\| presetKey === 'github-nixos'`；否则（旧服务端未返回 `presetKey` / 缺省）回退 `workload.name === 'Github' \|\| workload.name === 'Github (NixOS)'`；<br>② `workloads` 派生时过滤为 `(workload.workloadKind ?? 'STANDARD') === 'STANDARD'`（**裁决 D10**：显式 `HARNESS` 被过滤，旧服务端/夹具缺省 `workloadKind` 视为 STANDARD 以兼容既有夹具），保留服务端兼容/可见性过滤结果不自行拼装；<br>③ `githubPresetId = workloads.find(isGithubPresetWorkload)?.workloadId`；打开/工作负载变化时固定置于 `selectedWorkloadIds` 首位；`toggleWorkload(workloadId, checked)` 若 `workloadId === githubPresetId` 且 `checked === false` 直接忽略（不可取消），勾选其他项保持去重；<br>④ 不改变账号/仓库/前缀/新建云容器流程（`includeWorkloads=false` 时 `workloads=[]` 行为不变） | 提案 §5.3.2；PRD 功能点 3；上游待确认 #4；代码事实 F8/F16；裁决 D10 |
| `apps/agent-web/src/components/cloud-host/GithubProjectSetupDialog.tsx` | 修改 | ① 从 `useGithubProjectForm` 导入并复用 `isGithubPresetWorkload` 替代组件内 `Boolean(workload.isPreset) && workload.name === 'Github'` 硬编码；对应预制项 `disabled={preset}` 且展示既有 `预制` Badge（其他非 Github 的 `isPreset` 项保留既有徽标但不强制锁定）；<br>② 工作负载列表继续直接消费 hook 已过滤为 STANDARD 的 `workloads`（Harness 不展示/不可勾选）；`selectedWorkloadIds` 为提交唯一来源；<br>③ 提交失败原样展示服务端错误（已有 `getErrorMessage`），不关闭弹窗/不清空输入（既有行为保持）；不改布局/字号/移动端适配，不新增文本溢出风险；<br>④ 无默认工作区/提交前缀/最终 clone 地址预览等既有逻辑不变 | 提案 §3.2 / §5.3.2；PRD §3.5；`ui-ux-standards.md`；代码事实 F8；裁决 D10 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | **零改动（回归）** | 使用 `useGithubProjectForm({ includeWorkloads: false })`，不受 `workloads`/`presetKey` 过滤影响；`CLOUD_HOST_WORKLOAD_CATALOG` 新增 `presetKey` 为追加字段，既有提交/清理逻辑不变 | 代码事实 F16；提案 §1.3 |

#### 3.3.2 agent-web 测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/hooks/useGithubProjectForm.test.tsx` | 修改（追加用例与夹具） | ① **T-WEB-NPF-H1**：NixOS 预制项 `{ isPreset:true, presetKey:'github-nixos', name:'Github (NixOS)', workloadKind:'STANDARD' }` 被识别为 `githubPresetId` 且固定选中/首位置；Ubuntu `github` 同样识别；<br>② **T-WEB-NPF-H2**：旧服务端无 `presetKey` 时按名称 `Github` / `Github (NixOS)` 回退识别；`isPreset:false` 或 `presetKey:'docker'` 不误判；<br>③ **T-WEB-NPF-H3**：`workloadKind:'HARNESS'` 项从 `workloads` 过滤、不参与选择；缺省 `workloadKind` 兼容保留；<br>④ **T-WEB-NPF-H4**：`toggleWorkload(githubPresetId, false)` 不取消预制项；勾选/取消其他 STANDARD 项正常；<br>⑤ 既有 T-AW-G15/G16 与前缀默认值用例全绿（mock 工作负载夹具补 `workloadKind`/`presetKey`） | 提案 §5.3.2；PRD 功能点 3；T-WEB-NPF1~H4 |
| `apps/agent-web/src/components/cloud-host/__tests__/GithubProjectSetupDialog.test.tsx` | 修改（追加用例与夹具） | ① **T-WEB-NPF-D1**：NixOS 场景 `workloads` 含 `Github (NixOS)`（`presetKey:'github-nixos'`, `isPreset:true`, `workloadKind:'STANDARD'`）与 `Node.js`，断言 `Github (NixOS)` 默认选中、禁用、显示「预制」，提交 `workloadIds` 首项为该 ID；Ubuntu 场景 `Github` 保持同等行为；<br>② **T-WEB-NPF-D2**：列表含 `HARNESS` 项时不渲染其复选框/不提交；<br>③ **T-WEB-NPF-D3**：旧服务端无 `presetKey` 仅按名称锁定；<br>④ **T-WEB-NPF-D4**：服务端错误 `workload is incompatible with selected container: X` 原样展示 `role="alert"`，弹窗不关闭、输入保留；<br>⑤ 既有 T-AW-G3~G7/G14、T-WEB-G1~G3、T-CH-WS1 全绿（夹具补 `workloadKind`/`presetKey`，不得降低既有断言） | 提案 §3.2 / §5.3.2；PRD 功能点 3 / §3.5 / §3.6；T-WEB-NPF-D1~D4；裁决 D10 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx`、`NewCloudHostDialog.browser.test.tsx` | **零改动（回归）** | 仅确认新增 `presetKey` 字段不影响 `CLOUD_HOST_WORKLOAD_CATALOG` mock/类型与既有断言；运行全量 unit/browser | 代码事实 F16；T-REG |

#### 3.3.3 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 工作负载脚本与 `paramSchema` 由 `adminCloudWorkloads` 数据驱动展示/编辑，无硬编码 NixOS 脚本或下载源；生成物无字段变更；回归既有 unit/browser/build/graphql:check | 提案 §1.3 / §7.4；代码事实 F13 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/images/worker-nixos/Dockerfile` | 修改 | ① `ENV PATH` 调整为 `/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin`（`/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`，`/run/wrappers/bin` 保持最前）；<br>② 生成 `/etc/profile` 的 `export PATH=...` 使用同一顺序（保留 `/etc/profile.d/*.sh` 加载块）；<br>③ 若 #971 已合入，保留其托管/用户 profile 目录并同样置于 default profile 之前（同序合并，不产生第二套定义）；不修改其余构建步骤/工具链/pnpm/Docker 软链/不预装 agent-gear | 提案 §5.2.3；PRD 功能点 2；代码事实 F9；裁决 D11 |
| `deploy/images/worker-nixos/entrypoint.sh` | 修改 | `WORKER_PATH` 调整为 `nvm/current/bin → PNPM_BIN_DIR → PNPM_HOME → WORKER_HOME/.local/bin → /run/wrappers/bin → /usr/local/sbin → /usr/local/bin → /nix/var/nix/profiles/default/bin → /usr/sbin:/usr/bin:/sbin:/bin`；若 #971 合入，保留其托管 profile/用户 profile 路径（`/nix/var/nix/profiles/zag-worker/bin`、`$WORKER_HOME/.nix-profile/bin`、`$WORKER_HOME/.local/state/nix/profile/bin` 等）并确保 `/usr/local/bin` 仍先于 default profile；保持 `run_as_worker`/`run_as_worker_exec` PATH 注入、nvm/pnpm 自举、cgroup、保活、周期自升级与单行 JSON 日志语义不变 | 提案 §5.2.3；PRD 功能点 2；代码事实 F9；裁决 D11 |
| `deploy/images/worker-nixos/entrypoint.test.sh` | 修改（追加断言） | ① **T-INFRA-NPF1**：静态解析 `Dockerfile` 的 `ENV PATH` 与 `/etc/profile` 的 `export PATH`，断言三端（含入口 `setpriv_env` 捕获的 `WORKER_PATH`）`/usr/local/bin` 索引 < `/nix/var/nix/profiles/default/bin` 索引，且 `/run/wrappers/bin` 最前（若 #971 合入按合并后同序断言）；<br>② **T-INFRA-NPF2**：模拟 PATH 中 `/nix/var/nix/profiles/default/bin` 在 `/usr/local/bin` 前时不作为通过口径（静态断言保证顺序）；模拟安装后 `command -v gh` 命中 `/usr/local/bin/gh`（可用 stub 验证 `command -v` 解析顺序或静态断言 PATH）；<br>③ 既有 T-NIX-1~3 断言保留并更新为新默认/顺序口径（与 #971 合并时以其 T-NIX-4 为准不重复）；测试进程不读写宿主 `/home/worker` | 提案 §5.2.3 / §7.2；PRD 功能点 2；T-INFRA-NPF1~2 |
| `deploy/images/worker-nixos/flake.nix`、`BUILD.md`、`.github/workflows/build-worker-nixos-image.yml` | **零改动（协同）** | PATH 改动不涉及 flake 包集/构建参数；`BUILD.md` 与 workflow 归 #971 重构（D15），避免双改冲突；本需求镜像自验由 `entrypoint.test.sh` 静态/入口断言 + 上线单人工/自动化命令覆盖（`command -v gh` 在安装后命中 `/usr/local/bin/gh`） | 提案 §1.3 / §6.2；代码事实 F10/F17；裁决 D15 |
| 其他部署/基础设施 | **零改动** | `deploy/images/worker/`（Ubuntu）、`deploy/images/archiver/`、`aspire/`、`deploy/k8s/`、服务 Dockerfile、端口、Secret、K8s manifest、Redis、MongoDB 索引 | 提案 §1.3 / §6.2；PRD 约束 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：前端 Hook/弹窗逻辑归 L2 `unit`，布局/溢出沿用既有 `browser` 回归；后端业务分支、迁移数据、权限与 DB 约束归 L3 `tests/api`；本需求不新增全栈 E2E（无新页面/路由，UI 交互由既有 unit/browser 覆盖）。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/admin-api/nixos-runtime-refresh.test.ts`、`tests/api/src/admin-api/nixos-runtime-refresh-support.ts` | 修改（与 #971 演进回填） | #971 后端（PR #1008）已合入的 API 套件需随 `playwright-nixos` 目标升级到 V3 同步演进：① 移除 `API-NIX5` 中「脚本字面量包含 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`」断言（V3 脚本不内置默认值），保留 `paramSchema.playwright_download_host.defaultValue===PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`、无历史内网域名、受控 `PROFILE`/`sudo -H --profile`/`hash -r`/`npm_config_registry`/`pnpm_config_registry`、无 `|| true`、Chromium `--version`/Playwright 启动硬校验等断言；② 同步移除 `API-NIX8B` 中 `doc.initScript` 包含公开默认源 URL 的字面量断言（保留 DB paramSchema 默认值与无内网域名断言）；③ `nixos-runtime-refresh-support.ts` 的 `TARGET_SCRIPT_SHA256['playwright-nixos']` 更新为 `PLAYWRIGHT_NIXOS_SCRIPT_V3` 的 SHA-256，供 `API-NIX9` 两阶段升级校验；其余 NIX1~NIX9 断言（nodejs/dotnet/mongodb/账本/定制/deleted）保持不变 | 实现方案 D3/D5；#971 已合入基线 F21；避免全量 `tests/api` 与 V3 冲突必败 |
| `tests/api/src/admin-api/nixos-preset-fixes.test.ts` | **新增** | 按独立 API spec §4 实现 `API-NPF-ADM1~ADM3`：通过 `adminGql` + `MONGODB_URI` 验证 4 条 NixOS 预制项参数与脚本迁移结果、`github-nixos` 最终参数 schema、7 条 NixOS 预置与 `nixos-container` 依赖、Ubuntu 既有预置回归、`admin_migrations` 账本记录与重复查询幂等/无重复文档、脚本关键行为标志（无 `|| true`、wrapper marker/PATH/SKIP、daemon.json 托管清理/生效校验、Aspire 中文依赖错误/软链/profile 单引号）；不修改预置数据（或受控 edit 后 `finally` 恢复） | 独立 API spec；PRD 功能点 1/3/4/5/6/7；提案 §4.1 / §8 |
| `tests/api/src/agent-api/nixos-preset-workloads-fix-support.ts` | **新增** | 测试 helper/夹具：`createFrontUser`/`adminGql`/`ensureAdminLogin` 复用；host fixture（可指定 `containerKey:'nixos-container'|'ubuntu-container'`、`status:'RUNNING'`、有效 `controllerId`/`containerId`、`userId`/`tenantId`/`resourceWorkspaceId`）；GitHub account+installation fixture（授权 `owner/repo`）；自定义 standard/harness/container 工作负载创建/清理（含绑定 Ubuntu/NixOS 容器依赖、可见性）；setup operation/cleanup 精确清理（`cloud_host_setup_operations`/`githubaccounts`/`githubinstallations`/`github bindings`/host/controller/workspace）；期望错误常量（`工作负载不存在或不支持安装`、`workload is incompatible with selected container: <name>`）；可选 `waitFor` helper | 独立 API spec §3；对齐 `cloud-host-workload.test.ts` / `cloud-host-destroy-timeout-and-setup-race-support.ts` 夹具口径 |
| `tests/api/src/agent-api/nixos-preset-workloads-fix.test.ts` | **新增** | 按独立 API spec §4 实现 `API-NPF-AG1~AG5`：`cloudHostWorkloads`/`cloudHostWorkloadCatalog` 的 `presetKey` 派生（NixOS 锁定 `github-nixos`、Ubuntu `github`、自定义/null、隐藏/兼容过滤不泄露）；`setupCloudHostGithubProject` 非法 ObjectId/不存在/不可见/非 standard 统一拒绝且零副作用；不兼容 standard 拒绝（NixOS↔Ubuntu 双向）且零副作用（不锁账号/不建操作）；兼容额外工作负载创建成功、`setupWorkloadIds` 去重保序且排除固定 Github ID；未登录 `Not authenticated` 等鉴权边界；按 `HARNESS_ENABLED && MONGODB_URI` 门控，核心断言环境齐全时零跳过 | 独立 API spec §4；PRD 功能点 2/3；提案 §3.1 / §3.2 / §3.4 / §5.3 |
| `tests/api/src/agent-api/cloud-host-workload.test.ts`、`cloud-host-workload-distribution*.test.ts`、`cloud-host.test.ts`、`cloud-host-container-selection.test.ts`、`harness-workload-visibility.test.ts`、`github-*.test.ts`、`cloud-host-destroy-timeout-and-setup-race.test.ts` | **零改动（回归）** | 既有字段增补 `presetKey` 为可选查询字段，旧查询不选不受影响；既有 setup 校验/授权/并发/可见性/容器创建/Issue 联动回归全量通过 | 提案 §8；PRD 零回归 |
| `tests/e2e/**` | **零改动** | 无新页面/路由，UI 交互由 L2 unit/browser 覆盖；后端分支由 L3 API 覆盖；不新增/扩大 `@smoke` | `frontend-testing-architecture.md` §6；提案 §1.3 |
| 五子项目回归 | 执行 | `admin-api` 全量单测（含 030、028、024、no-console）与 build；`agent-api` 全量单测/build/lint；`agent-web` `graphql:check`/lint/build/test:unit/test:browser；`controller-api`/`cloud-controller`/`packages/agent-controller` 零改动 build/test 回归；`tests/api` 串行全量（仅 Aspire） | `common-rules.md`；各子项目 AGENTS.md |


## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 契约与 schema 双写 | 修改 `contracts/cloud-host.graphql` 追加 `presetKey: String` 后，`servers/agent-api/src/graphql/schemas/cloud-host.test.ts` 的 `T-UPG-SC1` 因运行时 schema 缺字段 RED；追加 nullable 守卫断言 | `schemas/cloud-host.ts` 同步 `CloudHostWorkloadItem.presetKey: String` | 核对 `containerKey`/`CreateCloudHostInput` 既有定义未变、旧客户端查询兼容 |
| S2 共享 gh wrapper 模板 | 新增 `gh-wrapper-template.test.ts` 断言旧 Ubuntu `GH_WRAPPER_SCRIPT` 字节/行为（marker、SKIP、agent-gear 解析、非 3 降级、exit 127）与 NixOS 默认路径 → RED（模板模块不存在） | 新增 `gh-wrapper-template.ts`；024 改为引用模板且输出字节不变；旧 `GH_WRAPPER_SCRIPT` 值作为 golden | 保持 024 `run()` 逻辑/旧版本集合不变；测试 `024` 既有用例零改动通过 |
| S3 NixOS 脚本行为 | `nixos-preset-scripts.test.ts` 先写脚本行为切片断言：wrapper 安装/PATH 失败提示/幂等早退校验/无网络、Playwright 无吞错/双导出/两层硬校验、Docker 非法字符/托管清理/生效校验、Aspire 前置/单引号 profile/软链条件 → RED（常量不存在/旧 028 文本不满足） | 在 `nixos-preset-scripts.ts` 实现 4 个目标脚本（Playwright 为 `PLAYWRIGHT_NIXOS_SCRIPT_V3`）与参数常量，行为契约逐条对齐提案 §3.3/§5.4 并保留 029 受控 profile/公开源回退（D3） | 抽取可测试注释标记段（参考 021/024 测试切片方式）；脚本不打印 token/脚本全文；与 #971 合并 Playwright/受控 profile 口径 |
| S4 存量刷新迁移 | `030-nixos-preset-fixes.test.ts` 先写 028 V1/029 V2 存量脚本与空 `github-nixos` 参数刷新、`028 → 029 → 030` 两阶段路径、幂等、管理员定制跳过、缺失不重建、只动 4 条目标项、新部署与存量一致 → RED（迁移未实现） | 新增 `030-nixos-preset-fixes.ts` 并在 `index.ts` 注册于 `029` 之后（固定 `028 → 029 → 030`）；按 D1/D3/D4/D5 实现历史集合（含 029 `PLAYWRIGHT_NIXOS_SCRIPT_V2`）、按 key 补参（Playwright 缺参用 029 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`）、条件写入、结构化日志 | 不修改 028/007/008/012/021/004；核对 028 既有测试全绿；确认 `no-console` 守卫通过 |
| S5 agent-api 共享兼容与 presetKey | `cloud-workload-compatibility.test.ts` + `cloud-host-workload-service.test.ts` 先写 helper 及 `presetKey` 透传断言、既有 mock 期望更新 → RED | 新增 `cloud-workload-compatibility.ts`；`cloud-workload-catalog.ts` 映射 `presetKey`；`cloud-host-workload-service.ts` 输出 `presetKey` 并改用 helper | 不改 `list` 兼容过滤/已安装保留/合成项语义；`toItem`/`listCatalog`/合成项字段齐全；无 N+1 |
| S6 agent-api GitHub 设置校验 | `cloud-host-github-service.test.ts` 先写非法 ObjectId/不存在/不可见/非 standard/不兼容拒绝且零副作用、兼容通过、`setupWorkloadIds` 去重排除固定 ID、`runWorkloadStep` 执行前全量预校验 → RED（当前无校验/进入互斥区后才失败/会部分安装） | `cloud-host-github-service.ts` 增加共享 `loadAndValidateExtraWorkloads`（或等价私有方法，调用共享 helper）并在 `createOperation` 互斥区前/`runWorkloadStep` 安装前调用；写规范化后的 `setupWorkloadIds` | 保持既有 repo/前缀/账号/授权错误优先级与既有 CAS/重试/并发/脱敏测试回归；拒绝路径不调用 `CloudHost.updateOne`/`CloudHostSetupOperation.create`/`enqueue` |
| S7 前端读模型与判定 | `useGithubProjectForm.test.tsx` + `GithubProjectSetupDialog.test.tsx` 先写 `presetKey`/名称回退、STANDARD 过滤、预制不可取消、NixOS 锁定 `Github (NixOS)`、旧服务端回退、错误原样展示 → RED | 先改 `queries.ts`/`types.ts` 再 `graphql:codegen`；更新 `useGithubProjectForm.ts` 与 `GithubProjectSetupDialog.tsx` 使用统一判定/过滤 | 既有 fixtures 补 `workloadKind`/`presetKey`；不重置输入；不改变布局/移动端；错误不弱化 |
| S8 镜像 PATH 顺序 | `deploy/images/worker-nixos/entrypoint.test.sh` 先写三端 PATH 顺序断言（Dockerfile ENV、`/etc/profile`、入口 `WORKER_PATH`）→ RED（当前 default profile 在 `/usr/local/bin` 前） | 修改 `Dockerfile` 与 `entrypoint.sh` 三端 PATH 同序（与 #971 托管 profile 同序合并） | 保留 Node.js/pnpm/Docker 既有解析；不修改 flake/BUILD/workflow（D15）；Ubuntu `entrypoint.test.sh` 零回归 |
| S9 API 集成闭环 | 新增 `tests/api/src/admin-api/nixos-preset-fixes.test.ts`、`tests/api/src/agent-api/nixos-preset-workloads-fix*.ts` 按独立 spec 先写 `API-NPF-ADM1~3`、`API-NPF-AG1~5` 断言 RED（在迁移/服务未齐时关键路径失败）；同步回填 #971 既有 `tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}` 到 V3 口径（`API-NIX5`/`API-NIX8B` 移除脚本字面量 URL 断言、`TARGET_SCRIPT_SHA256['playwright-nixos']` 更新为 V3 摘要） | 依赖 S1~S8 修复后经真实 Aspire 服务/GraphQL/DB 转 GREEN | 受控修改/夹具 `try/finally` 恢复；`tests/api` 串行；失败场景断言零副作用；既有工作负载/setup/容器回归 |
| S10 全量收口 | `pnpm --dir apps/agent-web run graphql:check` 若生成物未更新/字段不一致 RED | 重新生成并提交 codegen 产物；全量门禁通过 | 核对 PR diff 仅涉及本计划文件范围；领域模型同步核对；提交本方案与 API spec |

> 规则：一次只推进一个可观察行为；每个 RED 必须因实现缺口真实失败（禁止先写实现再补测试，禁止删除/弱化既有断言换取假绿）；任一重构前后运行对应测试；测试进程隔离宿主 env（`tests/api` 串行、入口测试使用隔离 stub/TEST_DIR、脚本行为测试用临时目录/stub 不触碰宿主 `/etc`、`/usr/local/bin`、`/home/worker`）。

### 4.2 DDD 落点与领域模型同步

- **限界上下文**：`40-云资源与Harness`（`CloudWorkload` 预制定义刷新、`CloudHostSetupOperation` 额外工作负载校验、`CloudHostWorkloadItem` 派生读模型、worker-nixos PATH 运行期契约）与 `A0-GitHub集成`（GitHub 项目设置链路在 NixOS 上的参数/凭据 wrapper/预制项锁定口径）。不新增聚合、实体、值对象、集合、字段、索引、状态机或权限模型。
- **聚合与不变量**：
  - `CloudWorkload`（写方 admin-api）：`github-nixos` / `playwright-nixos` / `docker-nixos` / `aspire-nixos` 为不可变 028 播种后的可演进预置数据；刷新迁移只对历史内置脚本字节精确匹配执行，管理员定制（脚本或被改参数默认值）保持、已删除不重建、重复执行幂等、不触碰无关工作负载；`github-nixos` 参数补齐遵守与 Ubuntu 最终口径一致的 `repoFullName`/`targetPath` 语义（拼目录由服务端权威执行，preview 仅展示）。
  - `CloudHostSetupOperation`（写方 agent-api）：`githubSetup` 的 `setupWorkloadIds` 仅允许当前租户可见、`workloadKind==='standard'` 且与 host `containerKey` 兼容的额外负载；校验在账号锁定/互斥区前（创建期零副作用）与执行期安装前再次成立；不新增状态机/唯一索引。
  - `CloudHostWorkloadItem` 派生读模型：`presetKey` 来自 `cloudworkloads.presetKey`，不落库、不缓存；`containerKey` 仍由依赖图解析；`cloudHostWorkloads` 兼容可见负载 ∪ 已安装语义不变；`presetKey` 不绕过可见性过滤。
- **领域服务/应用边界**：`CloudHostGithubService` 负责 GitHub 设置编排与额外负载校验入口；`CloudHostWorkloadService` 负责运行期安装与目录读模型；`CloudWorkloadCatalog` 负责只读目录/依赖图解析；`cloud-workload-compatibility.ts` 收敛镜像兼容判定单一事实源（与 `installCloudHostWorkload` 同源）。GraphQL resolver 仅鉴权/透传/错误转换。
- **前端边界**：`isGithubPresetWorkload` 是预制 Github 项判定唯一函数（服务端 `presetKey` 优先 + 旧服务端名称回退）；`GithubProjectSetupDialog` 仅改善交互，服务端 `createOperation`/`runWorkloadStep` 兼容校验是最终安全边界；界面不展示 Harness 到 Git 设置弹窗（标准/兼容过滤），但不替代服务端拒绝。
- **基础设施边界**：worker-nixos PATH 属于部署镜像契约而非应用层领域逻辑；三端同序确保 `/usr/local/bin/gh` wrapper 优先且既有工具链解析不回归；旧镜像存量容器不静默降级，由脚本硬校验暴露需重建镜像。
- **领域模型同步核对（实现期）**：上游提案提交 `65f8f021` 已同步 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md`、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md`（Issue #972 方案、核心不变量 #21、CloudWorkload/CloudHostSetupOperation 不变量、`CloudHostWorkloadItem.presetKey` 契约、脚本能力契约）。实现期核对上述文档与最终迁移编号/脚本实现一致性：若迁移最终编号或代码事实（如 helper 行为、参数默认值协调结果）与文档不一致，按 `common-rules.md`「代码 > 契约 > 领域模型文档」回写并同分支提交；若仅编号按 #971 顺延，同步更新领域模型文档中暂记编号。索引与上下文地图无需变更。

## 5. 测试矩阵

| 编号 | 层/文件 | 场景 | 关键断言 | 归属 |
|---|---|---|---|---|
| T-ADM-NPF-GW1 | unit `migrations/gh-wrapper-template.test.ts` | 共享 wrapper 模板 | Ubuntu 输出与旧 `GH_WRAPPER_SCRIPT` 逐字节一致；NixOS 默认 `REAL_GH=/nix/var/nix/profiles/default/bin/gh`、回退 `/usr/local/bin/gh.zag-real`；marker 第 2 行、SKIP、agent-gear 解析、token 单行/长度、非 3 降级、exit 127、`bash -n` | admin-api |
| T-ADM-NPF-GW2 | unit `024-github-gh-wrapper*.test.ts` | 024 零回归 | 既有 `T-MIG-GW1~6`、`T-WRP*` 全绿；`GITHUB_INIT_SCRIPT_V3` 与 wrapper 字节不变 | admin-api |
| T-ADM-NPF-SCRIPT1 | unit `migrations/nixos-preset-scripts.test.ts` | `github-nixos` 脚本与参数 | 真实 gh 定位/缺失失败/旧非平台 wrapper 让位/幂等覆盖/早退也校验 PATH+SKIP/PATH 未命中失败提示更新镜像/安装不调 agent-gear；参数 schema 两项 label/type/options/defaultValue 精确匹配 F2 | admin-api |
| T-ADM-NPF-SCRIPT2 | 同上 | `playwright-nixos`（V3） | 保留 029 受控 `PROFILE=/nix/var/nix/profiles/zag-worker`、`sudo -H --profile`、`npm_config_registry`/`pnpm_config_registry` 公开镜像回退、`hash -r`；无历史内网域名；无 `|| true`；env > param > 空（空 exit 2、**脚本不内置默认 URL**）；下载地址先写、Chromium 解析后写路径，profile 双导出且幂等；Chromium 缺失/不可执行/`--version` 失败/Playwright headless 启动失败均非零；成功闭环 | admin-api |
| T-ADM-NPF-SCRIPT3 | 同上 | `docker-nixos` | 协议前缀非法/含 `"`/`\`/空白 exit 2 不写配置；托管判定正则；非托管备份+告警；空地址仅删托管并标记/保留非托管；配置未变不重启；重启/启动超时日志；`docker info --format` 镜像列表必须含全部地址；空地址残留文件失败；version/buildx 校验 | admin-api |
| T-ADM-NPF-SCRIPT4 | 同上 | `aspire-nixos` | 缺 dotnet/docker/`docker info` 失败中文错误 exit 1 不下载；地址空 exit 2；幂等分支仅 `$HOME/.local/bin/aspire` 可执行时建软链并补 profile；profile 使用单引号延时展开 `$HOME`；安装后软链/profile/PATH 与 `aspire --version` 硬校验失败非零；安装不打印敏感信息 | admin-api |
| T-ADM-NPF-SCRIPT5 | 同上 | 四脚本通用 | 均含 `set -euo pipefail`、SUDO 口径、stderr 可定位错误、重复执行幂等、`bash -n` 通过 | admin-api |
| T-ADM-NPF-M1 | unit `migrations/030-nixos-preset-fixes.test.ts` | 存量刷新与参数补齐 | 4 条 028 旧脚本刷新为目标版本；`github-nixos` 补 `repoFullName`/`targetPath` 最终定义；其余 3 条已有参数 key 保留/缺 key 补齐；不变字段保持；有变更写入、无变更不写 | admin-api |
| T-ADM-NPF-M2 | 同上 | 幂等与并发保护 | 重复执行/已是目标版本无写入、无重复文档、`already_current`；条件更新 0 匹配不编造日志；无关预置/自定义/Harness/container 不改 | admin-api |
| T-ADM-NPF-M3 | 同上 | 管理员定制与缺失保护 | 管理员脚本/参数默认值被修改后整条/字段跳过并 `warn`（含 presetKey/workloadId，无脚本全文）；已删除预置不重建（`missing_skipped`） | admin-api |
| T-ADM-NPF-M4 | 同上 | 新部署 vs 存量一致 | `028 → 029 → 030` 与存量旧脚本→029→030 最终字节一致；028/029 源文件与测试未修改；结构化 logger 无 `console` | admin-api |
| T-ADM-NPF-M5 | 同上 | 029 V2 → 030 V3 与 028 V1 历史链 | 库内 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 视为未定制并刷新为 `PLAYWRIGHT_NIXOS_SCRIPT_V3`；库内 028 V1 可直接刷新或经 029→030 两阶段收敛；缺参补齐默认 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`（公开镜像），无历史内网域名 | admin-api |
| T-AG-NPF-SC1 | unit `graphql/schemas/cloud-host.test.ts` | 契约双写 | `CloudHostWorkloadItem` 契约与运行时 schema 均含可空 `presetKey: String`；既有 `containerKey` 定义不变 | agent-api |
| T-AG-NPF-COMP1 | unit `services/cloud-workload-compatibility.test.ts` | 共享兼容判定 | host key 归一/fallback `ubuntu-container`；通用/匹配通过；不匹配抛逐字文案；依赖图解析直接/传递/环/缺失容错 | agent-api |
| T-AG-NPF-WL1 | unit `services/cloud-host-workload-service.test.ts` | 读模型 `presetKey` | `list`/`listCatalog`/toItem 输出 `presetKey`（preset 值/null）；合成 deleted installed 项 `presetKey:null`；既有 visible/compatible/installed 过滤不变 | agent-api |
| T-AG-NPF-WL2 | 同上 | 安装兼容校验同源 | `createInstallOperation` 不兼容仍抛 `workload is incompatible with selected container: <name>`；container/harness/非 visible 既有错误与拒绝日志口径不变 | agent-api |
| T-AG-NPF-GH0 | 同上 | 空 `workloadIds` 短路 | 未传/空/全重复空结果时 `setupWorkloadIds` 为 `[]`，不调用 `catalog.findById`/`listAllUnfiltered`（既有仅 stub `findGithubPreset` 的单测零破坏） | agent-api |
| T-AG-NPF-GH1 | unit `services/cloud-host-github-service.test.ts` | 创建前非法/不可见/非 standard | 非法 ObjectId/不存在/不可见/harness/container → 统一 `工作负载不存在或不支持安装`；不进入互斥区/不锁账号/不建 operation/不 enqueue/无 CastError；`logVisibilityDenied` 若有调用不泄露 | agent-api |
| T-AG-NPF-GH2 | 同上 | 创建前镜像兼容拒绝 | NixOS host + Ubuntu 绑定 / Ubuntu host + NixOS 绑定 → 逐字 `workload is incompatible with selected container: <name>`；`CloudHost.updateOne`/`CloudHostSetupOperation.create`/`enqueue` 均未调用；通用/兼容通过 | agent-api |
| T-AG-NPF-GH3 | 同上 | 去重与固定 Github 跳过 | created doc `setupWorkloadIds` 去重保序、排除固定 Github preset ID；同 ID 跳过不安装；兼容 extras + 成功锁定账号/建 operation（既有 T-CHG12~16 回归） | agent-api |
| T-AG-NPF-GH4 | 同上 | 执行期再校验 | 存量/重试 `setupWorkloadIds` 不可见/非 standard/不兼容时在 `startRuntimeWorkload` 前失败，不产生部分安装；兼容 extras 正常执行；既有 T-CHG1~11/T-845 回归 | agent-api |
| T-WEB-NPF-H1~H4 | unit `hooks/useGithubProjectForm.test.tsx` | 预制识别/回退/过滤/锁定 | `presetKey` 优先（github/github-nixos）；旧服务端名称回退；HARNESS 过滤、缺省兼容；预制不可取消且首位；其他项勾选正常；既有前缀/账号用例回归 | agent-web |
| T-WEB-NPF-D1~D4 | unit `components/cloud-host/__tests__/GithubProjectSetupDialog.test.tsx` | 弹窗锁定/过滤/错误 | NixOS 锁定 `Github (NixOS)` 禁用+预制徽标+提交首位；Ubuntu 锁定 `Github`；HARNESS 不渲染；旧服务端名称回退；服务端不兼容错误原样 `role="alert"` 且输入保留；既有 T-AW/G、T-WEB-G、T-CH-WS1 全绿 | agent-web |
| T-WEB-NPF-B1 | browser 既有 `NewCloudHostDialog.browser.test.tsx` / `GithubProjectSetupDialog` 移动端断言 | 窄视口/溢出回归 | 既有浏览器用例全绿；弹窗布局/字号 ≥12px、无横向溢出（如新增 `GithubProjectSetupDialog` browser 断言则复用既有布局约束） | agent-web |
| T-INFRA-NPF1 | shell `deploy/images/worker-nixos/entrypoint.test.sh` | 三端 PATH 同序 | Dockerfile `ENV PATH`、`/etc/profile`、入口 `WORKER_PATH` 中 `/usr/local/bin` 索引 < `/nix/var/nix/profiles/default/bin` 索引；`/run/wrappers/bin` 最前；与 #971 合并口径同序；既有 T-NIX-1~3 更新后通过 | infra |
| T-INFRA-NPF2 | 同上 | 解析优先级/隔离 | 入口 stub 测试不触碰宿主 `/home/worker`；PATH stub 验证 `/usr/local/bin/gh` 优先于 default profile；`command -v gh` 按顺序命中 | infra |
| API-NPF-ADM1~ADM3 | L3 `tests/api/src/admin-api/nixos-preset-fixes.test.ts` | admin 预置数据/迁移账本/回归 | 4 条 NixOS 参数与脚本标志；`github-nixos` 精确参数 schema；7 条 NixOS 依赖 `nixos-container`；Ubuntu 既有预置不变；`admin_migrations` 有 030 记录且重复查询幂等/无重复文档；详见独立 API spec | tests/api |
| API-NPF-AG1~AG5 | L3 `tests/api/src/agent-api/nixos-preset-workloads-fix.test.ts` | agent 读模型/GitHub 设置校验 | `presetKey` 派生 NixOS/Ubuntu/自定义/null、隐藏不泄露；非法/不可见/非 standard/不兼容统一拒绝且零副作用；兼容额外负载成功、`setupWorkloadIds` 去重排除固定 ID；未登录边界；详见独立 API spec | tests/api |
| T-API-NIX | L3 `tests/api/src/admin-api/nixos-runtime-refresh.test.ts` | #971 既有套件演进回归 | `API-NIX1~NIX9` 按 V3 口径全部通过：`API-NIX5`/`API-NIX8B` 保留 paramSchema 公开默认源/无内网域名/受控 profile/硬校验并移除脚本文本 URL 断言；`TARGET_SCRIPT_SHA256['playwright-nixos']` 为 V3 摘要；nodejs/dotnet/mongodb/账本/定制/已删除断言不变 | tests/api |
| REG-1 | 全仓既有 | 回归 | `admin-api` 全量单测/build；`agent-api` 全量单测/build/lint；`agent-web` `graphql:check`/lint/build/test:unit/test:browser；`controller-api`/`cloud-controller`/`packages/agent-controller` 零改动 build/test；`tests/api` 串行既有工作负载/setup/云容器/容器选择/Issue 联动/可见性/只读工作区回归 | 全仓 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

**无新增或修改集合结构、字段类型、索引、Redis key 或缓存链路。** 仅更新 `cloudworkloads` 预置定义数据并新增迁移账本记录：

| 集合 | 写方 | 变更 |
|---|---|---|
| `cloudworkloads` | admin-api（迁移 030） | 4 条 NixOS 预制标准工作负载（`github-nixos`/`playwright-nixos`/`docker-nixos`/`aspire-nixos`）的 `initScript` 刷新为目标脚本（`playwright-nixos` 为合并最终版 `PLAYWRIGHT_NIXOS_SCRIPT_V3`，覆盖 028 V1 与 029 V2）；`github-nixos.paramSchema` 按 key 补齐 `repoFullName`（label `仓库`、`text`、options `[]`、默认 `''`）与 `targetPath`（label `Clone 前缀地址`、`text`、options `[]`、默认 `/home/worker/workspace`）；`playwright-nixos`/`docker-nixos`/`aspire-nixos` 已有参数 key 保留，仅缺失时补齐定义（Playwright 缺参默认值复用 029 的 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT` 公开镜像）；`name`/`presetKey`/`dependsOnWorkloadIds`/`workloadKind`/`isPreset`/`visibility`/`visibleTenantIds` 不变；管理员定制脚本/修改参数默认值不覆盖；已删除项不重建 |
| `admin_migrations` | admin-api runner | 新增 `030-nixos-preset-fixes` 执行记录（最终编号按 D1 与 #971 协调） |
| `cloudhosts` / `cloudcontainers` | 各自唯一写方 | 无变更；`containerKey` 快照、`installedWorkloads`、`workloadPlan`、`setupWorkloadIds` schema 语义不变（`setupWorkloadIds` 仍为 ObjectId 数组，仅写入时规范化为去重保序排除固定 Github 的额外负载） |
| `cloudworkloadlogs` | cloud-controller | 无变更；历史执行记录快照不回溯修改 |
| `admin-api` GraphQL 读模型 | admin-api | 无新字段；现有 `adminCloudWorkloads` 返回 `initScript`/`paramSchema` 数据驱动展示；`presetKey` 仅 DB 存量字段且不属 admin GraphQL（F13） |
| `agent-api` GraphQL 读模型 | agent-api | `CloudHostWorkloadItem.presetKey: String` 派生字段，不落库；`cloudHostWorkloads`/`cloudHostWorkloadCatalog` 统一输出 |

数据不变量：

1. 迁移 028/029 不可变（含既有导出脚本常量与单测）；全新部署固定 `028 → 029 → 030` 与存量升级最终脚本/参数一致。
2. 刷新只处理 `workloadKind='standard'` 且 `presetKey` 命中的目标 NixOS 预制项；不触碰 Ubuntu 预制项、`container` 镜像定义、Harness 与自定义工作负载。
3. 管理员定制保护：`initScript` 不等于已知历史脚本字节即整条跳过（不更新脚本也不补参数）；已有参数 key/默认值不覆盖；管理员修改过参数的项仅在缺失 key 时补齐其余 key。
4. 已删除预制项（按 `presetKey` 查不到）跳过不重建。
5. 幂等：已是目标脚本且参数齐备时无写入；条件更新失败不覆写并发管理员编辑；重复执行结果稳定。
6. `CloudHostWorkloadItem.presetKey` 为派生读模型不落库；`cloudworkloads.presetKey` 既有字段不变。

### 6.2 迁移执行顺序

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 实现前/发布前核对（只读） | 以 `origin/main` `53bf245e` 为基线核对：`028-container-workloads-and-nixos` 与 #971 后端 `029-nixos-runtime-refresh` 已注册并合入，最大编号为 029；确认 `cloudworkloads` 已由 028 播种 7 条 NixOS 预制项、029 已刷新 nodejs/dotnet/mongodb/playwright 四条脚本与 Playwright 默认源；记录 4 条目标文档 `_id`/`initScript`/`paramSchema` 备份及 `admin_migrations` 相关记录（上线前备份见 §7） |
| 1 | 全新部署 | runner 按注册顺序执行 001...028（028 播种 4 条旧脚本与 `github-nixos` 空参数）→ 029（#971 刷新 nodejs/dotnet/mongodb/playwright 为 V2 及公开默认源）→ 030（刷新 `github-nixos`/`docker-nixos`/`aspire-nixos` 及将 `playwright-nixos` 从 V1/V2 收敛到 `PLAYWRIGHT_NIXOS_SCRIPT_V3`、补齐 `github-nixos` 参数）；最终结果与存量升级字节一致 |
| 2 | 存量升级 | 已执行 028 未执行 029 的库按顺序运行 `029 → 030`；已执行 028/029 的库只运行 030（历史集合含 029 V2）；仅刷新字节匹配历史版本的目标预制项；管理员定制跳过并 `warn`；已删除项跳过不重建；028/029 账本/文件不动 |
| 3 | 失败/重试语义 | 沿用 admin-api runner：获取锁 → 读 `admin_migrations` → 逐条执行未完成迁移 → 单条失败记录 `err` 不阻断启动 → 下次启动按未完成重试；030 每条条件更新幂等，部分失败后重跑收敛且不重复写已更新项；日志结构化 `component=migration/030-nixos-preset-fixes` |
| 4 | 与 #971 协同（已合入后端） | #971 后端 PR #1008 已合入 `origin/main` `53bf245e`（`029-nixos-runtime-refresh` 及 API 套件），本计划固定 `028 → 029 → 030`，不修改 029 源文件/测试；`playwright-nixos` 单一最终脚本为 `PLAYWRIGHT_NIXOS_SCRIPT_V3`（保存在 030 侧 `nixos-preset-scripts.ts`，不覆盖 029 的 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 常量否则 029 单测/历史集合失真），030 历史集合显式包含 028 V1 与 029 V2；同时回填 `tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}` 以匹配 V3（移除脚本文本 URL 断言、更新 SHA-256），确保全量 `tests/api` 通过；若 #971 后续 infra/镜像 PR 合入，按同序 PATH/Playwright 口径合并，不产生第二套定义 |
| 5 | 回滚数据 | 无 schema/索引回滚；如回退数据用上线前备份恢复 4 条 `cloudworkloads` 的 `initScript`/`paramSchema` 并删除 `admin_migrations` 中 030 记录（保留发布后管理员新编辑需人工比对）；只回退应用版本不恢复数据时旧 admin-api 仍可读数据且不会主动回写 |


## 7. 上线单

### 7.1 发布前门禁

1. **代码与文档范围核对**：分支包含 `contracts/cloud-host.graphql`、`servers/agent-api` schema/service/单测、`servers/admin-api` 模板/脚本/迁移 `030`/单测与 `index.ts`、`apps/agent-web` queries/types/生成物/hook/弹窗/测试、`deploy/images/worker-nixos/{Dockerfile,entrypoint.sh,entrypoint.test.sh}`、`tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}` 的 V3 回填、领域模型上游同步提交 `65f8f021`、本实现方案与独立 API spec；`028`/`029` 迁移源与测试、Ubuntu 镜像、`controller-api`/`cloud-controller`/`packages/agent-controller`/`apps/admin-web` 零 diff（仅允许 `024` 输出逐字节等价引用抽取，024 测试零 diff）；核对 `028 → 029 → 030` 注册顺序、Playwright `PLAYWRIGHT_NIXOS_SCRIPT_V3` 单一最终脚本与 `029` 受控 profile/公开默认源保留（D1/D3/D5）。
2. **测试命令**：
   - `pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build`（含新增 `030` 测试、028/029 既有测试保持通过）
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run lint && pnpm --dir servers/agent-api run build`
   - `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser`
   - `pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test`、`pnpm --dir servers/cloud-controller run build && pnpm --dir servers/cloud-controller test`、`pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test`（零改动回归）
   - `bash deploy/images/worker-nixos/entrypoint.test.sh`（及 Ubuntu `deploy/images/worker/entrypoint.test.sh` 回归）
   - `aspire start && aspire wait admin-api agent-api && aspire wait controller-api`；按 `tests/api/AGENTS.md` 注入 `API_URL`/`ADMIN_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`（带 `tlsAllowInvalidCertificates=true`）/`HARNESS_ENABLED=true`/`ADMIN_INITIAL_PASSWORD` 后串行执行 `pnpm --dir tests/api test`（禁止与 `tests/e2e` 并行；重点新增 `nixos-preset-fixes.test.ts`、`nixos-preset-workloads-fix.test.ts`、既有 #971 `nixos-runtime-refresh.test.ts` V3 口径回归与既有工作负载/setup/云容器/Issue 联动/可见性/只读工作区回归）
3. **数据备份**：上线前只读导出 `cloudworkloads` 中 `presetKey in ['github-nixos','playwright-nixos','docker-nixos','aspire-nixos']` 的 `_id`/`name`/`initScript`/`paramSchema`/`dependsOnWorkloadIds` 与 `admin_migrations` 中相关记录（用于回滚比对，不覆盖管理员上线后编辑）。

### 7.2 发布步骤（关键顺序）

1. **发布 `admin-api`**：部署包含 `030-nixos-preset-fixes`（位于 029 之后）的镜像；确认既有 028/029 账本记录存在且启动日志出现 `component=migration/030-nixos-preset-fixes` 的 `migration completed` 与 `admin_migrations` 新增 030 记录；核对 4 条 NixOS 预制项脚本已刷新（`playwright-nixos` 为 `PLAYWRIGHT_NIXOS_SCRIPT_V3` 且 `playwright_download_host.defaultValue` 仍为公开镜像 `https://registry.npmmirror.com/-/binary/playwright`、脚本内不内置默认 URL、无历史内网域名）、`github-nixos` 具备 `repoFullName`（仓库/空）/`targetPath`（Clone 前缀地址/`/home/worker/workspace`）、管理员定制项保持并出现 `customized_skipped` 告警、已删除项未重建；确认 Ubuntu 预制项未变。
2. **构建并发布 `worker-nixos` 镜像**：按既有镜像构建流程（`deploy/images/worker-nixos`）构建带三端 PATH 修复的镜像；在测试/预发容器内验证 `command -v gh` 解析顺序（先 `/usr/local/bin` 后 `/nix/var/nix/profiles/default/bin`）、Node.js/pnpm/Docker 可用；由管理员通过既有后台将 `nixos-container.containerImage` 更新为已验证镜像地址（灰度/逐步更新）；明确知会：**存量运行中 NixOS 云容器需重建/更新镜像后 PATH 修复才生效**，旧镜像下安装 `github-nixos` 将按硬校验失败并提示更新/重建镜像（不静默降级）。
3. **发布 `agent-api`**：滚动替换全部副本，确认 GraphQL schema 已暴露 `CloudHostWorkloadItem.presetKey: String` 且 `setupCloudHostGithubProject` 新校验已生效（可用健康查询/GQL introspection 或测试用户验证）；此顺序必须早于 `agent-web`，否则新前端 `CLOUD_HOST_WORKLOADS` 查询 `presetKey` 会因旧 schema 未知字段整体失败。
4. **发布 `agent-web`**：发布新静态产物；确认 `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 查询含 `presetKey`、NixOS 弹窗锁定 `Github (NixOS)`、仅展示 STANDARD、不兼容错误原样提示。
5. **无数据库结构变更/无新环境变量**：无需 `syncIndexes`/回填/缓存清理；`cloud-controller`/`controller-api`/`agent-controller` 无需发布（但可按批次常规重启验证回归）。

### 7.3 发布后冒烟

- 在运行中的 NixOS 云容器（新镜像）打开「Git 项目设置」：弹窗显示 `Github (NixOS)` 已选中不可取消+「预制」徽标，不显示 Harness；选择账号/仓库/前缀提交成功，不再报 `unknown parameter: repoFullName`，安装 `github-nixos` 完成并写入 `/usr/local/bin/gh` wrapper，容器内 `command -v gh` 为 `/usr/local/bin/gh`、`ZAG_GH_WRAPPER_SKIP_TOKEN=1 gh --version` 成功；项目目录内 `gh` 请求项目级凭据（如可验证）或失败降级不改变退出码。
- 在 Ubuntu 云容器重复同类设置：锁定 `Github`（既有行为零回归）。
- 用测试用户向 NixOS `setupCloudHostGithubProject` 提交不兼容额外工作负载（如 Ubuntu 绑定 standard）→ 明确中文/英文文案 `workload is incompatible with selected container: <name>`，不锁定账号、不产生运行中操作；非法 ObjectId/隐藏项返回 `工作负载不存在或不支持安装`。
- 在 NixOS 云容器分别安装 `playwright-nixos`（合法下载地址参数/环境可运行 Chromium；空地址快速失败 exit 2 且脚本不内置默认；保留公开 npm/pnpm 镜像回退与受控 profile；无 `|| true`）、`docker-nixos`（非法地址快速失败、合法地址 `docker info` 显示镜像加速、清空清理平台托管配置）、`aspire-nixos`（缺 .NET/Docker 明确中文失败；就绪后 `aspire --version` 与 `/usr/local/bin/aspire`、`/etc/profile.d/aspire.sh` 可用）；旧镜像容器安装 `github-nixos` 应明确失败并提示更新/重建镜像（验证预期不静默成功）。
- 查看 `admin-api` 日志仅出现结构化迁移事件且无脚本全文/凭据；查看 `agent-api` 设置拒绝日志无敏感信息与异常 CastError/`internal error`。

### 7.4 回滚方案

- **应用回滚顺序**：先回滚 `agent-web`（避免新前端查询旧 `agent-api` 不存在的 `presetKey` 字段导致 `CLOUD_HOST_WORKLOADS`/`CLOUD_HOST_WORKLOAD_CATALOG` 失败），再回滚 `agent-api`，最后按需回滚 `admin-api`；`worker-nixos` 镜像若已更新 `nixos-container.containerImage`，回滚时管理员可将该字段改回上一已验证镜像地址（仅影响后续新建/重建容器，不改存量已运行旧/新容器）。无 schema/索引/缓存变更，仅应用版本回退。
- **回滚兼容边界**：
  - 回滚 `agent-web` 后旧前端不读 `presetKey`，NixOS 弹窗又按 `name==='Github'` 无法锁定 `Github (NixOS)`（体验回退，服务端新校验仍兜底；不应长期保留）。
  - 回滚 `agent-api` 后 `CloudHostWorkloadItem.presetKey` 消失（旧前端忽略兼容；新前端不可与旧后端并存，须先回滚 `agent-web`），且 GitHub 设置额外工作负载恢复为无创建前镜像校验（P1 缺陷回归，仅紧急故障使用并知会避免跨镜像勾选）。
  - 回滚 `admin-api` 代码但保留新数据：旧 admin-api 服务可读取新脚本/参数数据且不会主动回写；新脚本仍由 cloud-controller 下发执行。若需恢复旧脚本：用上线前备份恢复 4 条 `cloudworkloads` 的 `initScript`/`paramSchema`（保留发布后管理员新编辑需人工比对）并删除 `admin_migrations` 中 030 记录，以便重新部署新 admin-api 时再次执行刷新；若 030 误刷/误覆盖（理论不应发生），从备份恢复受影响文档、保留告警证据并修复代码/新增补偿迁移，不就地改写已执行迁移记录。
  - 回滚 `worker-nixos` 镜像后 `github-nixos` 安装硬校验将失败（旧 PATH 顺序），需接受 NixOS GitHub 设置不可用或同时回滚相关数据/功能，建议仅在镜像本身故障时回滚并优先修复镜像。
- **数据修复**：无 schema 数据回滚页；仅按上述备份恢复 `cloudworkloads` 数据与迁移账本记录。

### 7.5 监控告警

- 沿用既有可观测契约与 `admin-api`/`agent-api` 日志字段，不新增指标/告警规则：
  - `admin-api` 结构化日志 `component=migration/030-nixos-preset-fixes`：上线后核对 `script_refreshed`/`params_refreshed`/`already_current`/`customized_skipped`/`missing_skipped` 计数与预期一致；持续出现 `migration failed`（含 `err`）或重复重试需人工介入；`customized_skipped` 集中出现时核对管理员定制清单；日志不含脚本全文/凭据。
  - `agent-api` `cloud-host-github` 日志：`setup-operation-retry-conflict` 等既有事件无异常激增；`workload is incompatible with selected container:` / `工作负载不存在或不支持安装` GraphQL 错误率突增时排查前端过滤/旧版前端或目录定义；无 `CastError`/`internal error`。
  - worker 容器工作负载日志（`cloudworkloadlogs` 既有执行记录）：`github-nixos` 失败中出现「PATH/镜像更新重建」提示时，确认是旧镜像存量容器并推动重建；`playwright-nixos`/`docker-nixos`/`aspire-nixos` 失败文案明确可定位，无静默「成功但能力缺失」。
  - `agent-web` GraphQL 错误上报：若新前端 `presetKey` 查询未知字段错误，检查发布顺序（agent-api 是否先于 agent-web）与回滚顺序。
- 发布后观察至少一个完整配置周期（旧镜像存量容器 + 新镜像容器各一次 GitHub 设置/Issue 联动冒烟）与一次管理员工作负载编辑窗口；阈值沿用既有云容器工作负载失败与 GraphQL 错误告警规则。

### 7.6 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `HARNESS_ENABLED` | **不变（既有）** | 云容器功能总开关；关闭时 capabilities/创建套件不执行；测试置 `true` 运行 API 套件 |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 共享 MongoDB/Redis；无 schema/索引/Redis key 变更；测试 DB 断言需要 `MONGODB_URI` |
| `DEFAULT_UBUNTU_WORKER_IMAGE` / `DEFAULT_NIXOS_WORKER_IMAGE` | **不变（既有）** | 仅 admin-api 迁移 028 播种默认 `containerImage`；本次 PATH 镜像更新由管理员更新既有 `nixos-container.containerImage` 字段（不新增 env） |
| `CLOUD_CONTROLLER_URL` / `INTERNAL_API_TOKEN` / `CONTROLLER_API_URL` / `ADMIN_API_URL` / `API_URL` | **不变（既有）** | 既有服务间/测试配置；不新增变量 |
| `WORKLOAD_PARAM_REPOFULLNAME` / `WORKLOAD_PARAM_TARGETPATH` | **工作负载运行期输入（既有协议）** | 由 cloud-controller 按 `paramSchema` 注入 `github-nixos` 脚本；测试通过 GraphQL 参数传入，不新增服务 env |
| `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` / `PLAYWRIGHT_DOWNLOAD_HOST` | **工作负载运行期输入（既有）** | 环境变量优先于参数；空值 `exit 2`；脚本不内置默认值；默认值变更归 #971 与 `paramSchema` 协调 |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | **脚本输出（运行期）** | 由 `playwright-nixos` 解析后写入 `/etc/profile.d/playwright.sh` 并导出；非服务启动 env |
| `ZAG_GH_WRAPPER_SKIP_TOKEN` / `ZAG_GH_REAL` / `ZAG_AGENT_GEAR_BIN` | **既有 wrapper 协议** | SKIP 直通不改退出码；REAL_GH/AGENT_GEAR 覆盖仅用于测试/定位；安装校验使用 `ZAG_GH_WRAPPER_SKIP_TOKEN=1` 不触发凭据申请/网络 |
| `WORKLOAD_PARAM_DOCKER_REGISTRY_MIRRORS` / `ASPIRE_CLI_URL` / `WORKLOAD_PARAM_ASPIRE_CLI_URL` | **工作负载运行期输入（既有）** | Docker 镜像加速地址 / Aspire 下载地址；不新增服务 env |
| `ADMIN_INITIAL_PASSWORD` / `CREDENTIAL_ENCRYPTION_KEY` | **不变（既有）** | 仅测试/部署既有配置，本次不新增/修改必填项 |


## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以本计划期仓库为准）

| 编号 | 代码事实 | 位置/证据 | 对计划的影响 |
|---|---|---|---|
| F1 | 028 播种 `ubuntu-container`/`nixos-container` 与 7 条 NixOS 标准预制项（`docker-nixos`/`nodejs-nixos`/`dotnet-nixos`/`aspire-nixos`/`github-nixos`/`playwright-nixos`/`mongodb-nixos`），全部为 `workloadKind='standard'`、`isPreset=true`、依赖 `nixos-container`；`github-nixos.paramSchema=[]`；028 测试只校验播种/依赖/幂等 | `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts:272-340,457-470`；`028-container-workloads-and-nixos.test.ts:64-95` | 028 不可变；030 以 028/029 导出脚本为历史版本；新部署 `028→029→030` 与存量一致；F1 目标 4 条而非全部 7 条 |
| F2 | Ubuntu `github` 最终参数口径经 007→008→012 收敛：007 `targetPath` label `Clone 目标路径` 默认 `/root/workspaces/{repo}`；008 改为 label `Clone 前缀地址` 默认 `/root/workspace`；012 将 `/root/workspace` 改为 `/home/worker/workspace`；`repoFullName` label `仓库` 默认 `''` | `007-preset-github.ts:41-56`；`008-fix-github-workload-prefix.ts:18-39`；`012-worker-user-scripts.ts:66-131` | `github-nixos` 目标参数必须用最终口径（D4），不得误用 007 初版常量；API 测试按最终值断言 |
| F3 | 024 `GH_WRAPPER_SCRIPT`/`GH_WRAPPER_MARKER` 已具备 marker v1、SKIP、agent-gear 解析、token 单行/长度、非 3 降级、exit 127；024 测试含语法/字节/行为断言；`REAL_GH` 默认硬编码 `/usr/bin/gh`，fallback `/usr/local/bin/gh.zag-real` | `servers/admin-api/src/migrations/024-github-gh-wrapper.ts:22-113`；`024-github-gh-wrapper.test.ts`；`024-github-gh-wrapper.behavior.test.ts` | 抽取参数化模板并保持 Ubuntu 输出字节一致（D2）；NixOS 参数 `realGh=/nix/var/nix/profiles/default/bin/gh`/fallback 同值 |
| F4 | 028 `GITHUB_NIXOS_SCRIPT` 仅写 `exec "$REAL_GH" "$@"` 透传（无 wrapper marker/SKIP/token）；`PLAYWRIGHT_NIXOS_SCRIPT` 含 `nix profile install nixpkgs#chromium \|\| true` 与旧默认值；`DOCKER_NIXOS_SCRIPT` 缺非法字符校验/托管清理/`docker info` 生效校验；`ASPIRE_NIXOS_SCRIPT` 无前置依赖校验/无软链/profile 持久化 | `028-container-workloads-and-nixos.ts:23-231` | 4 条目标脚本按提案 §3.3/§5.4 重写；单测用行为切片覆盖；不得只做文案级断言 |
| F5 | `CloudHostGithubService.createOperation` 在进入 `mutex.runExclusive` 前仅校验 host/status/repo/prefix/account/auth；进入互斥区后才 CAS 锁定 `CloudHost.githubAccountId`、检查 RUNNING 冲突、创建 operation 并写入原始 `setupWorkloadIds: input.workloadIds ?? []`；`runWorkloadStep` 循环中逐个检查 extra 存在/standard，不校验兼容性 | `servers/agent-api/src/services/cloud-host-github-service.ts:139-244,366-435` | 需在互斥区前新增全量校验（D6），写入规范化 `setupWorkloadIds`（D7）并在执行期安装前再次全量校验（避免部分安装） |
| F6 | `CloudWorkloadCatalogItem` 无 `presetKey` 字段/`map()` 未映射；`CloudHostWorkloadItem`（service）无 `presetKey`，`toItem`/`listCatalog`/合成 deleted installed 项均无；GraphQL schema/contract `CloudHostWorkloadItem` 无 `presetKey` | `services/cloud-workload-catalog.ts:10-35,205-238`；`services/cloud-host-workload-service.ts:22-37,183-260`；`graphql/schemas/cloud-host.ts:161-175`；`contracts/cloud-host.graphql:230-246` | 追加派生字段（D9）；旧客户端忽略可选字段不受影响；需同步 schema 双写守卫与前端 codegen |
| F7 | `CloudHostWorkloadService.createInstallOperation` 已有镜像兼容判定（host key fallback `ubuntu-container`、`listAllUnfiltered` + `resolveWorkloadContainerKeyMap`、不兼容报 `workload is incompatible with selected container: ${workload.name}`）；`runWorkloadStep` 无兼容判定；`list` 已有兼容过滤 ∪ 已安装保留 | `services/cloud-host-workload-service.ts:176-214,340-365,368-410` | 抽取共享 helper 供两服务复用（D8）；不改变 `list`/`createInstallOperation` 既有文案与顺序；`runWorkloadStep` 复用同一 helper |
| F8 | 前端 `isGithubPresetWorkload` 硬编码 `isPreset && name==='Github'`；`GithubProjectSetupDialog` 内重复硬编码 `Boolean(isPreset) && name==='Github'` 且未过滤 `workloadKind`；`CloudHostWorkloadItemData`/queries/生成物无 `presetKey`；现有测试夹具 `workloads` 未带 `workloadKind` | `apps/agent-web/src/hooks/useGithubProjectForm.ts:16-19`；`GithubProjectSetupDialog.tsx:55-78,244-270`；`graphql/types.ts:403-420`；`graphql/queries.ts:693-727`；`__tests__/GithubProjectSetupDialog.test.tsx:100-118` | 统一判定函数、`presetKey` 优先+名称回退、STANDARD 过滤并更新夹具（D10）；`includeWorkloads=false` 的新建云容器流程零影响 |
| F9 | worker-nixos 三端 PATH 当前均为 `/run/wrappers/bin:/nix/var/nix/profiles/default/bin:/usr/local/sbin:/usr/local/bin:...`（Dockerfile `ENV PATH`、`/etc/profile`、entrypoint `WORKER_PATH`）；`/usr/local/bin/pnpm` 为系统预装固定版本 | `deploy/images/worker-nixos/Dockerfile:24,125`（`/etc/profile` 在 125 行，构成块 118~132）；`entrypoint.sh:41` | 三端将 `/usr/local/bin` 移到 default profile 前（D11）；保留 `/run/wrappers/bin` 最前及 pnpm/nvm 既有顺序；更新 `entrypoint.test.sh` 静态断言 |
| F10 | `origin/main` 已更新至 `53bf245e`（PR #1008 合入 #971 后端）：新增 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.ts` 与测试、`tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}`，并在 `index.ts` 注册于 028 之后；029 导出 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 与 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`；`deploy/images/worker-nixos/` 在本基线尚未含 #971 后续 infra 改动（PATH 仍为旧顺序 F9） | `git log origin/main`（`53bf245e`）；`servers/admin-api/src/migrations/029-nixos-runtime-refresh.ts:36-40,214-250`；`servers/admin-api/src/index.ts:81,222-225`；`tests/api/src/admin-api/nixos-runtime-refresh*.ts` | 本计划基线改为 `53bf245e`，固定 `028 → 029 → 030`；历史集合纳入 029 V2、缺参默认源复用 029 常量；回填 #971 API 测试 V3 口径；#971 后续 infra 合入时按同序 PATH 合并（D1/D3/D5/D15） |
| F11 | admin-api `index.ts` 迁移数组以 `migration028ContainerWorkloadsAndNixos` 结尾；runner 获取 `admin_migrations` 锁后按注册顺序执行未记录迁移，单条失败 `logger.error({ migration, err })` 不阻断、下次启动重试 | `servers/admin-api/src/index.ts:189-222`；`migrations/runner.ts:46-76` | 030 在 028 后注册；失败重试语义沿用；测试断言账本记录 |
| F12 | admin-workload GraphQL `CloudWorkload` 暴露 `initScript`/`paramSchema`/`dependsOnWorkloadIds`/`displayName`/`workloadKind`，**不暴露 `presetKey`**；`adminCloudWorkloads` 列表可定位 name；`CreateCloudWorkloadInput` 支持 `workloadKind`/`visibility`/`visibleTenantIds` | `contracts/admin-cloud-workload.graphql:103-180,249-258`；`tests/api/src/admin-api/cloud-workload.test.ts:823-870` | API 集成测试通过 `name` 精确定位 NixOS 预置，DB 断言 `presetKey`/脚本/账本；不要求 admin GraphQL 新增 `presetKey` 字段 |
| F13 | `issues-event-handler.ts` 的 `runSetupAndGetWorkspace` 调用 `cloudHostGithubService.createOperation({... repoFullName, targetPath, createSession:false})` 不传 `workloadIds`；`issues-event-handler.runner.test.ts` 已覆盖该调用 | `services/workflow/issues-event-handler.ts:447-455`；`issues-event-handler.runner.test.ts:221-243` | 无需修改 `issues-event-handler`；NixOS Issue 联动靠 `github-nixos` 参数与脚本修复；新增校验只在有 `workloadIds` 时触发 |
| F14 | `CloudHostWorkloadService.list` 只返回兼容可见负载 ∪ 本机已安装；`listCatalog` 仅 STANDARD 且按 containerKey 过滤；`toItem` 映射 workloadKind 为 `STANDARD`/`HARNESS`；已有 `CloudHostWorkloadItem.containerKey` 派生字段 | `services/cloud-host-workload-service.ts:176-294`；`contracts/cloud-host.graphql:230-246` | 新增 `presetKey` 必须覆盖 `list`/`listCatalog`/合成项三处；服务端过滤为最终边界，前端不自行拼装兼容列表 |
| F15 | 现有 `CloudHostWorkload` schema 有 `presetKey` partial unique 字段（非 admin GraphQL 暴露）、无新 schema 需求；`cloud_host_setup_operations.setupWorkloadIds` 为 ObjectId 数组，注释明确「Github 固定安装，不在此列」 | `servers/admin-api/src/models/cloud-workload.ts:41-44,99-114`；`servers/agent-api/src/models/cloud-host-setup-operation.ts:50-51` | 030 只更新数据；`createOperation` 规范化 `setupWorkloadIds` 排除固定 Github ID 与模型注释一致（D7） |
| F16 | 现有 `GithubProjectSetupDialog` 使用 `useGithubProjectForm` 返回的 `workloads` 渲染复选列表并直接提交 `selectedWorkloadIds`；钩子打开时重置选择并 useEffect 将 `githubPresetId` 置首位；`NewCloudHostDialog` 以 `includeWorkloads:false` 调用同 hook | `GithubProjectSetupDialog.tsx:55-78,237-295`；`useGithubProjectForm.ts:113-160`；`NewCloudHostDialog.tsx:141-145` | 过滤 STANDARD 与统一判定落在 hook/dialog；保持提交来源唯一；新增测试夹具补 `workloadKind`/`presetKey` 不破坏新建流程 |
| F17 | `entrypoint.test.sh` 现有 T-NIX-1 静态检查 Dockerfile 内网默认值/软链/sudo/不预装 agent-gear；T-NIX-2 检查 `WORKER_PATH` 含 `/nix/var/nix/profiles/default/bin` 与 wrappers，无顺序断言；`BUILD.md` 与 workflow 仅基础工具/内网源静态校验 | `deploy/images/worker-nixos/entrypoint.test.sh:97-147`；`BUILD.md`；`.github/workflows/build-worker-nixos-image.yml:24-67` | 追加三端 PATH 顺序断言；与 #971 改同一测试/workflow 时按合并后 final 口径保留单份断言；本需求不单独改 workflow（D15） |
| F18 | `CloudWorkloadCatalog.findGithubPreset(containerKey)` 已按 `nixos-container -> github-nixos`、其他 `github` 路由；`cloudHostWorkloads` 已按 host `containerKey` 过滤兼容可见项 | `services/cloud-workload-catalog.ts:178-183`；`services/cloud-host-workload-service.ts:183-214` | 前端 `cloudHostWorkloads` 对 NixOS 只含 `Github (NixOS)`，前端 find 即锁定正确项；`presetKey` 解决名称硬编码而非路由 |
| F19 | `010/012/019` 等历史迁移显示预制脚本演进均采用「不可变历史常量 + 新迁移字节匹配刷新 + 管理员定制跳过/不重建」模式（如 021 Docker V6、024 GitHub V3） | `021-docker-registry-mirrors.ts:20-40`；`024-github-gh-wrapper.ts:121-149`；`019-workload-idempotent-anchors.ts:40-75` | 030 沿用相同模式与日志/保护口径；不修改历史迁移 |
| F20 | 现有 `cloud-host-github-service.test.ts` 对 `createOperation` 精确断言 `CloudHost.updateOne`/`CloudHostSetupOperation.create` 参数与 `T-CHG-P1..P7` 直接调用（不传 workloadIds）；`CloudHostWorkloadService` 测试 mock catalog 返回无 `presetKey` 字段 | `cloud-host-github-service.test.ts:462-640`；`cloud-host-workload-service.test.ts:52-260` | 新增校验对无 `workloadIds` 路径零改变（空/未传短路不查 catalog）；既有 mock 需补 `presetKey:null`/新 catalog mock 方法（D17），既有精确断言尽量保持 |
| F21 | #971 已合入的 029 与 API 测试细节：`029-nixos-runtime-refresh.ts` 导出 `PLAYWRIGHT_NIXOS_SCRIPT_V2` 与 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT='https://registry.npmmirror.com/-/binary/playwright'`；V2 脚本包含 `PROFILE="/nix/var/nix/profiles/zag-worker"`、`REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"`、`export npm_config_registry`/`export pnpm_config_registry`、`sudo -H nix profile install --profile "$PROFILE" nixpkgs#chromium`、`hash -r`；API-NIX5 断言脚本字面量含 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`，API-NIX8B 也断言 `doc.initScript` 含该 URL；`TARGET_SCRIPT_SHA256['playwright-nixos']` 硬编码 029 V2 摘要（`0ce062...`） | `servers/admin-api/src/migrations/029-nixos-runtime-refresh.ts:36-40,214-250`；`tests/api/src/admin-api/nixos-runtime-refresh.test.ts:232-266,674-676,768-775`；`nixos-runtime-refresh-support.ts:48-55` | 新目标命名 `PLAYWRIGHT_NIXOS_SCRIPT_V3`；保留 029 运行期能力；回填 `API-NIX5`/`API-NIX8B` 移除脚本默认 URL 字面量断言，更新 SHA 为 V3 摘要（D3/D5/T-API-NIX） |

### 8.2 计划期裁决

| 编号 | 裁决点 | 结论 | 依据/影响 |
|---|---|---|---|
| D1 | 迁移编号与注册顺序 | 采用 `030-nixos-preset-fixes`，在 `index.ts` 注册于 `migration029NixosRuntimeRefresh` 之后，固定 `028 → 029 → 030`；`028`/`029` 源文件与单测零改动（仅 024 允许输出逐字节等价引用抽取）；若未来编号变化则顺延下一空闲编号并同步 `index.ts`/单测/API spec/本计划/领域模型；禁止修改历史迁移与重复编号 | 提案 §5.1 / §6.2；待确认 #3；F10/F11/F21 |
| D2 | 共享 wrapper 模板落点与 024 兼容 | 新增 `gh-wrapper-template.ts` 作为单源；024 改为引用模板但 Ubuntu 参数输出逐字节不变，024 迁移行为/旧版本集合/测试不变；新增 golden 字节测试锁定 | 提案 §5.2.1；F3；T-ADM-NPF-GW1/2 |
| D3 | 与 #971 的 `playwright-nixos` 最终脚本与历史匹配 | #971 后端已合入，两提案合并为**单一最终脚本** `PLAYWRIGHT_NIXOS_SCRIPT_V3`（命名在 030 侧 `nixos-preset-scripts.ts`，不覆盖 `029` 既导出的 `PLAYWRIGHT_NIXOS_SCRIPT_V2`）：完整保留 029 V2 的受控 `PROFILE=/nix/var/nix/profiles/zag-worker`、`sudo -H --profile`、`npm_config_registry`/`pnpm_config_registry` 公开镜像回退、`hash -r` 与零历史内网域名，并叠加本提案 §3.3/§5.4（Node/pnpm 就绪；环境变量 > 参数 > 空 exit 2 且**脚本不内置默认 URL**；先写下载地址、Chromium 安装解析后写 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 双导出；`chromium --version` + Playwright headless 启动两层硬校验；幂等）；030 对 `playwright-nixos` 历史匹配集合**显式包含** `[028 PLAYWRIGHT_NIXOS_SCRIPT, 029 PLAYWRIGHT_NIXOS_SCRIPT_V2]`；同步回填 #971 `tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}`（移除 `API-NIX5`/`API-NIX8B` 脚本文本 URL 断言、更新 `TARGET_SCRIPT_SHA256['playwright-nixos']` 为 V3 SHA-256，保留 paramSchema 公开默认/无内网域名/受控 profile/硬校验断言） | 提案 §3.3 / §6.2；#971 计划 D3/D11；待确认 #3；F10/F21 |
| D4 | `github-nixos` 参数最终定义 | 精确采用 007→008→012 收敛后的最终口径：`repoFullName`（label `仓库`、`text`、options `[]`、默认 `''`）、`targetPath`（label `Clone 前缀地址`、`text`、options `[]`、默认 `/home/worker/workspace`）；030 按 key 合并，缺失才追加，已有 key（含管理员改过的默认值/label）不覆盖；`workloadKind`/`isPreset`/`dependsOnWorkloadIds` 等不变 | 提案 §3.2 / §4.1 / §5.1；F2；待确认 #1；T-ADM-NPF-M1/API-NPF-ADM1 |
| D5 | 其他 NixOS 参数缺失补齐 | `docker-nixos` 复用 `DOCKER_REGISTRY_MIRRORS_PARAM`（021）、`aspire-nixos` 复用 `ASPIRE_CLI_PARAM`（004）；`playwright-nixos` 缺 `playwright_download_host` 时**显式复用 `029` 导出的 `PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT`（公开镜像）**补齐定义，绝不回落 028 内网域名；已有 key 一律不改默认值（029 已负责历史默认值刷新）；默认值变更归 #971 | 提案 §4.1 / §5.1 / §6.2；F4/F10/F21 |
| D6 | `createOperation` 校验位置/错误优先级 | 保持既有 host/status/repo/prefix/account/auth 校验顺序与错误文案不变；将 `workloadIds` 全量校验置于 auth 之后、`mutex.runExclusive` 及 `CloudHost.githubAccountId` CAS 锁定之前，任一失败直接抛错返回（零副作用：不锁账号、不建 operation、不 enqueue、不安装）；非法 ObjectId 先用 `mongoose.isValidObjectId` 拦截并统一抛 `工作负载不存在或不支持安装`，不进入目录查询避免 CastError；不存在/不可见/非 standard 同文案；不兼容抛 `workload is incompatible with selected container: ${workload.name}` | 提案 §3.2 / §3.4 / §5.3.1；PRD 功能点 2/3；F5 |
| D7 | `setupWorkloadIds` 规范与执行期校验 | 创建期与执行期使用同一规范化函数：去重保序、忽略空项、排除固定 Github preset ID（与模型注释一致）；写入规范化后的 `setupWorkloadIds`；`runWorkloadStep` 在安装任何工作负载前重新解析 host `containerKey`（fallback `ubuntu-container`）、重新校验所有 extras 的合法性/可见性/standard/兼容性，失败则不调用任何 `startRuntimeWorkload`，防止部分安装；固定 Github preset 缺失仍按既有 `Github 工作负载未配置` 处理；`runWorkloadStep` 校验使用 `op.tenantId`（缺失不降级为全量可见） | 提案 §3.2 / §3.4 / §5.3.1；F5/F15；T-AG-NPF-GH1~GH4 |
| D8 | 镜像兼容判定共享实现 | 新增 `servers/agent-api/src/services/cloud-workload-compatibility.ts` 提供 `resolveHostContainerKey` 与 `assertWorkloadCompatibleWithContainer`；`CloudHostWorkloadService`（`list`/`createInstallOperation`）与 `CloudHostGithubService`（`createOperation`/`runWorkloadStep`）共用；复用 `resolveWorkloadContainerKeyMap` 与 `DEFAULT_CONTAINER_KEY`，不新增第二套依赖图算法；错误文案与 `createInstallOperation` 逐字一致 | 提案 §5.3.1；F7；T-AG-NPF-COMP1/WL2 |
| D9 | `presetKey` 派生读模型范围 | `CloudWorkloadCatalog.map` 增加 `presetKey`（string 非空否则 null）；`CloudHostWorkloadItem` service 接口/`toItem`/`listCatalog`/合成 deleted installed 项均输出 `presetKey`；GraphQL schema 与 contract 仅追加可空 `presetKey: String`；不落库、不进入可见性过滤；不修改 admin GraphQL 契约 | 提案 §3.1 / §5.3.2；F6/F12/F14 |
| D10 | 前端判定、过滤与锁定口径 | `isGithubPresetWorkload` 为唯一判定函数：`isPreset` 为真时优先 `presetKey ∈ {github, github-nixos}`；`presetKey` 缺失（旧服务端）才按名称 `Github`/`Github (NixOS)` 回退；其他/非 preset 为 false。`useGithubProjectForm` 返回的 `workloads` 过滤谓词 `(workload.workloadKind ?? 'STANDARD') === 'STANDARD'`（排除显式 HARNESS、兼容旧夹具缺省），保留服务端可见/兼容过滤；`GithubProjectSetupDialog` 复用同一判定、对应预制项 checkbox 禁用+既有 Badge、提交使用 hook `selectedWorkloadIds`（预制恒首位且 `toggleWorkload` 不可取消）；旧服务端无 `presetKey` 回退名称；错误原样展示不清空输入；既有布局/移动端不变；测试夹具补字段不弱化既有断言 | 提案 §3.2 / §5.3.2；PRD 功能点 3/§3.5；F8/F16；待确认 #4；T-WEB-NPF-* |
| D11 | worker-nixos 三端 PATH 精确顺序 | `Dockerfile ENV PATH` 与 `/etc/profile`：`/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin`；`entrypoint.sh WORKER_PATH`：`$WORKER_NVM_DIR/current/bin:$PNPM_BIN_DIR:$PNPM_HOME:$WORKER_HOME/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin`；若 #971 先合入，保留其托管/用户 profile 目录（`/nix/var/nix/profiles/zag-worker/bin`、`$WORKER_HOME/.nix-profile/bin`、`$WORKER_HOME/.local/state/nix/profile/bin` 等）并置于 default profile 前，同时保持 `/usr/local/bin` 先于 default profile，不产生两套顺序；不改 pnpm/nvm/Docker 解析目标 | 提案 §5.2.3；#971 计划 D1；F9/F17 |
| D12 | 迁移刷新写入方式与日志 | 030 按 `presetKey + workloadKind:'standard' + isPreset:true` 定位（不按 name 回退、不创建）；脚本字节严格相等匹配历史集合；参数仅按 key 追加缺失；有变更用条件 `updateOne`（条件含 `_id` 与当前 `initScript`）避免覆盖并发管理员编辑；记录结构化事件 `script_refreshed`/`params_refreshed`/`already_current`/`customized_skipped`/`missing_skipped`；`logger.child({ component: 'migration/030-nixos-preset-fixes' })`，错误/告警含 `presetKey`/`workloadId`，不输出脚本全文/敏感信息，禁止 `console` | 提案 §5.1 / §7.3；`common-rules.md` 日志规范；F11/F19 |
| D13 | API 集成测试夹具与断言边界 | `tests/api` 受 `HARNESS_ENABLED=true` + `MONGODB_URI` 门控，环境齐全核心用例零跳过；admin 预置测试通过 `adminCloudWorkloads` + DB 断言（GraphQL 无 presetKey），不直接改动预置（如需管理员编辑验证必须 `try/finally` 恢复）；agent 测试用 DB host/account/installation fixture + admin GraphQL 创建自定义工作负载（绑定容器/可见性），所有创建操作/夹具精确清理；失败场景断言 `cloudhosts`/`cloud_host_setup_operations` 无新增且 host `githubAccountId` 未被锁定；兼容成功路径只断言 operation 创建/规范化 `setupWorkloadIds`/账号锁定，异步执行失败不视为该用例失败且清理干净 | 独立 API spec；F5/F12/F15；`tests/api/AGENTS.md` |
| D14 | 错误文案/权限边界 | 不新增错误码；复用既有 GraphQL/服务错误白名单前缀 `container image is not available:`、`workload is incompatible with selected container:`、`工作负载不存在或不支持安装`、`Github 工作负载未配置`、`Not authenticated`；不改变只读拦截/云容器归属/工作区可见性；服务端校验是最终边界，前端过滤不作为安全边界 | 提案 §3.4 / §3.5；PRD §2.3 / §4.2 |
| D15 | CI workflow/BUILD.md 是否修改 | `.github/workflows/build-worker-nixos-image.yml` 与 `BUILD.md` 本次零改动（归 #971 重构，避免双改冲突；#971 已合入后端 029/API 测试但不含这两文件；若其后续 infra PR 修改则按合并后同序保留）；PATH 顺序由 `entrypoint.test.sh` 静态/入口断言覆盖，镜像实际自验写入上线单发布后冒烟；若 #971 后续 infra PR 先合入，沿用其 workflow/BUILD.md 并在合并时确认三端 PATH 断言覆盖本需求 | F10/F17；提案 §1.3 / §6.2 |
| D16 | 领域模型同步与迁移编号文档回写 | 上游已同步 4 份领域模型文档；实现期只读核对，若 030 因 #971 顺延编号或实现细节（例如 Playwright 最终脚本/受控 profile 细节）与文档不一致，按 `common-rules.md` 以代码为准回写修正并同分支提交，PR 描述列出受影响领域模型文件；不新增聚合/集合/索引/权限/状态机 | 提案 §1.3 / §4.1；领域模型 4 文件；`common-rules.md` |
| D17 | 既有测试/夹具最小更新原则 | 为新增可空字段/新校验需更新的既有 mock/夹具仅做最小字段补齐（如 catalog item 补 `presetKey`、前端 workloads 补 `workloadKind`/`presetKey`、`CloudHostGithubService` mock catalog 补 `findById`/`listAllUnfiltered` 或共享 helper mock 所需方法）；禁止删除/弱化任何既有断言；既有 `T-ADM-C4`、`T-MIG-GW*`、`T-CHG*`、`T-CHW*`、`T-AW-G*`、`T-WEB-*`、`API-CH-*` 等全绿作为回归门槛 | `common-rules.md` Test Pitfalls；F20 |
| D18 | API 集成测试受控编辑与可见容器夹具修正 | `API-NPF-ADM2` 不通过 `adminUpdateCloudWorkload(paramSchema)` 编辑 `Github (NixOS)` 驼峰参数键（服务层正则 `^[a-z][a-z0-9_]{0,31}$` 必拒 `repoFullName`/`targetPath`）；改用参数键合法的 `Docker (NixOS)` 的 `docker_registry_mirrors` 默认值做受控编辑/恢复并注明该契约事实；`API-NPF-AG3` 步骤 5 使用 `visibility:'PUBLIC'` 的容器负载（`nixosContainerId` 或 F5 的 `containerVisible`）确保命中 `workloadKind !== 'standard'` 分支而非不可见分支；自定义夹具统一使用 admin GraphQL 返回的 `.id` 字段引用 | 审核返工问题 #1/#4；代码事实 `services/cloud-workload.ts:144,267-271`；契约 `admin-cloud-workload.graphql:15` |

## 9. 验收 checklist

### 9.1 契约与数据

- [ ] `contracts/cloud-host.graphql` 仅追加可空 `CloudHostWorkloadItem.presetKey: String`；`servers/agent-api/src/graphql/schemas/cloud-host.ts` 逐字一致；`T-AG-NPF-SC1` 通过；旧客户端查询不选该字段兼容。
- [ ] `github-nixos` `paramSchema` 与现网 Ubuntu 最终口径一致：`repoFullName`（`仓库`、text、options `[]`、`''`）、`targetPath`（`Clone 前缀地址`、text、options `[]`、`/home/worker/workspace`），非 007 初版值；`cloud-controller normalizeProvidedParams` 不再报 `unknown parameter: repoFullName`（数据与既有单测/人工验证）。
- [ ] 030 迁移（最终编号按 D1）在 029 后注册（固定 `028 → 029 → 030`）；4 条 NixOS 预制项脚本刷新（`playwright-nixos` 为 `PLAYWRIGHT_NIXOS_SCRIPT_V3`，历史集合含 028 V1/029 V2）与 `github-nixos` 参数补齐完成；管理员定制跳过告警、已删除不重建、重复执行幂等、无关预置/容器/Harness/自定义不变、新部署与存量升级字节一致；028/029 源文件与测试零改动（仅 024 输出逐字节等价引用抽取且测试零改动）。
- [ ] 迁移使用 `logger.child({ component: 'migration/<编号>-nixos-preset-fixes' })` 与结构化事件，无 `console.*`，不输出脚本全文/凭据；`admin_migrations` 包含 `028`/`029`/`030`（各 1 条）记录；`playwright_download_host.defaultValue==='https://registry.npmmirror.com/-/binary/playwright'` 且 Playwright 脚本/参数无历史内网域名。

### 9.2 脚本与镜像

- [ ] `github-nixos` 复用同源 wrapper 行为（marker v1、SKIP、`agent-gear github-token` 单行/长度校验、仅单次子进程 env、非 3 降级、失败降级原生 gh），`REAL_GH` 默认 `/nix/var/nix/profiles/default/bin/gh`；安装脚本含幂等早退也执行 marker/PATH 命中 wrapper/SKIP 版本三项硬校验；PATH 未命中旧镜像时失败并提示更新/重建镜像；安装期不触发凭据申请/网络；Ubuntu `GH_WRAPPER_SCRIPT` 字节不变。
- [ ] `playwright-nixos`（`PLAYWRIGHT_NIXOS_SCRIPT_V3`）保留 029 受控 `PROFILE=/nix/var/nix/profiles/zag-worker`、`sudo -H --profile`、`npm_config_registry`/`pnpm_config_registry` 公开镜像回退、`hash -r` 且无历史内网域名；无 `|| true` 吞错；env > param > 空（空 exit 2、脚本不内置默认 URL）；先持久化下载地址、Chromium 安装解析路径后再持久化 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`，profile 最终双导出且幂等；`playwright --version`、Chromium `--version`、Playwright headless 启动 Chromium 两层硬校验均通过；已就绪幂等成功。
- [ ] `docker-nixos` 对齐 Ubuntu V6：协议前缀/非法字符校验（不写配置）、托管判定/非托管备份/空地址清托管/保留非托管、配置未变不重启、变更重启与日志尾部超时、`docker info --format` 镜像加速生效硬校验、空地址清理硬校验、version/buildx 校验。
- [ ] `aspire-nixos` 前置校验 .NET/Docker（中文错误 exit 1，不下载）；幂等分支仅在 `$HOME/.local/bin/aspire` 可执行时补建 `/usr/local/bin/aspire` 软链并补 profile；安装写单引号延时展开 `$HOME` 的 `/etc/profile.d/aspire.sh`；`aspire --version` 硬校验；下载地址空 exit 2。
- [ ] `worker-nixos` `Dockerfile ENV PATH`、`/etc/profile`、`entrypoint.sh WORKER_PATH` 三端 `/usr/local/bin` 先于 `/nix/var/nix/profiles/default/bin`（与 #971 同序合并）；`entrypoint.test.sh` T-INFRA-NPF1/2 通过；Node.js/pnpm/Docker/gh 解析不回归；Ubuntu 镜像零 diff。

### 9.3 服务端与前端

- [ ] `CloudHostWorkloadItem.presetKey` 在 `cloudHostWorkloads` 与 `cloudHostWorkloadCatalog` 均输出（preset 值/自定义 `null`/已删除合成项 `null`），不落库、不绕过可见性；`CloudHostWorkloadItem` 既有 `containerKey`/过滤/已安装保留不变。
- [ ] `CloudHostGithubService.createOperation` 的额外 `workloadIds` 合法性（`isValidObjectId`，非法统一 `工作负载不存在或不支持安装`）、可见性、`workloadKind==='standard'` 与 host `containerKey` 兼容校验全部位于进入互斥区与锁定 `CloudHost.githubAccountId` 之前；不存在/不可见/非 standard 统一文案；不兼容逐字 `workload is incompatible with selected container: <name>`；拒绝零副作用（不锁账号/不建 operation/不安装/enqueue 不触发）；兼容通过时 `setupWorkloadIds` 去重保序并排除固定 Github ID；与 `CloudHostWorkloadService.createInstallOperation` 共用兼容判定（D8）。
- [ ] `runWorkloadStep` 执行期安装前再次校验存量/重试 extras，失败不调用任何安装，不产生部分安装；固定 Github 按 `findGithubPreset(containerKey)` 路由 `github` / `github-nixos`；Issue 联动无 workloadIds 路径无回归。
- [ ] `isGithubPresetWorkload` 为前端唯一判定（`presetKey` 优先 `github`/`github-nixos` + 旧服务端名称回退）；NixOS 云容器弹窗锁定 `Github (NixOS)`（禁用+预制徽标+首位提交），Ubuntu 锁定 `Github`；弹窗仅展示 `STANDARD` 负载（不展示 Harness），兼容列表仍来自服务端；`toggleWorkload` 不能取消预制；错误原样展示、输入不清空；`graphql:codegen` 生成物已提交且 `graphql:check`/build/lint/test:unit/test:browser 全绿。

### 9.4 测试、文档与上线

- [ ] 测试矩阵 T-ADM-NPF-*、T-AG-NPF-*、T-WEB-NPF-*、T-INFRA-NPF-*、T-API-NIX、API-NPF-*、REG-1 全部执行通过（含 #971 既有 `API-NIX5`/`API-NIX8B`/`API-NIX9` 按 V3 口径回填并通过）；独立 API 集成测试 spec（`docs/engineering/plan/20270102-feat-nixos-preset-workloads-fix-api-spec.md`）与实现一致；`tests/api` 串行全量通过（无与 E2E 并行）；无新增 `tests/e2e` 用例。
- [ ] 五子项目回归：`admin-api`/`agent-api`/`controller-api`/`cloud-controller`/`packages/agent-controller` 单测与 build，`agent-web` 全套门禁，`admin-web` 零改动回归；PR diff 范围仅限本计划列出文件（加 `tests/api/src/admin-api/nixos-runtime-refresh{.test.ts,-support.ts}` 回填、受控领域模型回写与上游文档提交）。
- [ ] 领域模型 4 文件与最终代码/迁移编号一致；PR 描述列出受影响领域模型文件；本实现方案与独立 API spec 同分支提交到 `feature/20270102-nixos-preset-workloads-fix`。
- [ ] 上线单 §7 发布前备份/门禁完成；发布顺序 `admin-api → worker-nixos 镜像（更新 containerImage）→ agent-api → agent-web` 执行并记录；发布后冒烟（新镜像 NixOS GitHub 设置成功、Ubuntu 回归、不兼容拒绝零副作用、旧镜像明确失败提示、Playwright/Docker/Aspire 行为、日志无敏感/脚本全文）通过；回滚方案与监控告警口径已同步值班。
