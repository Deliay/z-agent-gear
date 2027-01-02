---
description: NixOS 预制工作负载与 GitHub 项目设置修复（Issue #972）后端 API 集成测试 spec——范围、Aspire 测试环境与串行纪律、预置数据/宿主/GitHub 账号/自定义工作负载夹具、API-NPF-ADM1~ADM3（admin 迁移后参数与脚本数据、迁移账本幂等、Ubuntu 回归）与 API-NPF-AG1~AG5（cloudHostWorkloads/cloudHostWorkloadCatalog 的 presetKey 派生、setupCloudHostGithubProject 额外工作负载非法/不可见/非 standard/不兼容拒绝且零副作用、兼容额外负载创建与去重、鉴权边界）用例清单与逐项断言、失败判定
type: Permanent
tags: [云容器, 预制工作负载, NixOS, GitHub项目设置, 迁移, API, 契约回归, 测试Spec]
---

# NixOS 预制工作负载与 GitHub 项目设置修复 - API 集成测试 Spec（spec-nixos-preset-workloads-fix-api）

**功能名称**：NixOS 云容器预制工作负载与 GitHub 项目设置可靠性修复（Issue #972）
**关联 PRD**：[[../../product/draft/20270102-nixos-preset-workloads-fix.md]]
**关联实现计划**：[[20270102-feat-nixos-preset-workloads-fix.md]]
**关联技术提案**：[[../proposals/20270102-feat-nixos-preset-workloads-fix.md]]
**关联 Issue**：[Deliay/z-agent-gear#972](https://github.com/Deliay/z-agent-gear/issues/972)（协同 [#971](https://github.com/Deliay/z-agent-gear/issues/971)）
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-nixos-preset-workloads-fix`
**领域模型影响**：无新增领域模型变更；本 spec 验证的 `github-nixos` 最终参数定义/旧脚本刷新不变量、`CloudHostWorkloadItem.presetKey` 派生字段、`CloudHostSetupOperation` 额外工作负载创建前/执行期校验与零副作用口径均已由技术提案同步至 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md` 与 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md`（Issue #972 方案）。

> 本 spec 是 [[20270102-feat-nixos-preset-workloads-fix.md]] §3.5/§5 引用的**可独立执行交付物**。用例落点：
> - `tests/api/src/admin-api/nixos-preset-fixes.test.ts`（新增）：`API-NPF-ADM1~ADM3`；
> - `tests/api/src/agent-api/nixos-preset-workloads-fix-support.ts`（新增 helper/夹具）与 `tests/api/src/agent-api/nixos-preset-workloads-fix.test.ts`（新增）：`API-NPF-AG1~AG5`。
>
> **被测产品范围**：`admin-api` 迁移 030 写入 `cloudworkloads` 后的可查询数据与 `admin_migrations` 账本；`agent-api` 的 `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 派生字段与 `setupCloudHostGithubProject` 创建期校验/零副作用/规范化写入。不包含前端弹窗交互（由 `agent-web` L2 unit/browser 覆盖）、不包含真实 NixOS 容器内工作负载脚本执行（由 `admin-api` 单测脚本行为切片与上线单人工/镜像验证覆盖）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| `github-nixos` 参数定义与 4 条 NixOS 预置刷新结果：`adminCloudWorkloads` 返回 `Github (NixOS)` 具备 `repoFullName`（`仓库`/TEXT/options []/默认 `''`）与 `targetPath`（`Clone 前缀地址`/TEXT/options []/默认 `/home/worker/workspace`）、7 条 NixOS 预置依赖 `nixos-container`、4 条脚本目标行为标志（wrapper marker/SKIP/PATH 校验、Playwright 无 `|| true` + 双导出、Docker 托管清理/非法字符/生效校验、Aspire 中文依赖错误/软链/profile 单引号） | admin GraphQL `adminCloudWorkloads`；MongoDB `cloudworkloads` | API-NPF-ADM1、API-NPF-ADM3 |
| 迁移账本与幂等收敛：`admin_migrations` 存在 `030-nixos-preset-fixes`（最终编号按计划 D1）记录、重复查询数据稳定、无重复文档、4 条目标 `presetKey` 唯一；管理员编辑后读回保留（受控恢复） | admin GraphQL；MongoDB `cloudworkloads`、`admin_migrations` | API-NPF-ADM2 |
| `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 的 `presetKey` 派生与可见性兼容：NixOS host 返回 `Github (NixOS)` 且 `presetKey='github-nixos'`、Ubuntu host 返回 `Github` 且 `presetKey='github'`；自定义/普通项 `presetKey=null`；隐藏/不兼容项不泄露；`containerKey` 过滤不变 | agent GraphQL `cloudHostWorkloads(controllerId)` / `cloudHostWorkloadCatalog(containerKey)`；MongoDB `cloudworkloads`、`cloudhosts`、`cloudcontainers` | API-NPF-AG1、API-NPF-AG2 |
| `setupCloudHostGithubProject` 额外 `workloadIds` 创建前校验：非法 ObjectId/不存在/不可见/非 standard 统一 `工作负载不存在或不支持安装`；跨镜像不兼容逐字 `workload is incompatible with selected container: <name>`；拒绝零副作用（不锁定 `CloudHost.githubAccountId`、不创建 `CloudHostSetupOperation`、不建 github binding、不安装/enqueue）；兼容额外负载创建成功，`setupWorkloadIds` 去重保序且排除固定 Github 预设 ID | agent GraphQL `setupCloudHostGithubProject`、`cloudHostSetupOperation`；MongoDB `cloudhosts`、`cloud_host_setup_operations`、`cloud_host_github_bindings`、`cloudcontainers` | API-NPF-AG3、API-NPF-AG4、API-NPF-AG5 |
| 鉴权与多租户边界：未登录 `Not authenticated`；跨用户 host `Cloud host not found`；隐藏工作负载对名单外租户按不存在/不支持安装处理 | agent GraphQL `cloudHostWorkloads` / `setupCloudHostGithubProject` | API-NPF-AG1、API-NPF-AG3、API-NPF-AG5 |
| 契约/SDL 静态守卫：`CloudHostWorkloadItem.presetKey: String` 契约与运行时 schema 一致；`graphql:check` 生成物零漂移 | `servers/agent-api/src/graphql/schemas/cloud-host.test.ts`（单测 `T-AG-NPF-SC1`）+ 本文 §5.1 静态核查 | 静态守卫项 |

### 1.2 不在本 spec 范围

- **前端弹窗/界面行为**：`GithubProjectSetupDialog`/`useGithubProjectForm` 的 `presetKey`/名称回退、预制项锁定与 STANDARD 过滤、错误展示、移动端无溢出由 `agent-web` unit/browser 测试覆盖（T-WEB-NPF-*）；本 spec 不通过浏览器测 UI。
- **服务层内部编排/日志/纯函数细节**：共享 `cloud-workload-compatibility.ts`、依赖图环/缺失容错、`logVisibilityDenied` 参数、`runWorkloadStep` 执行期再次校验、迁移管理员定制/缺失跳过与条件并发更新、脚本切片行为由 `agent-api`/`admin-api` 单元测试覆盖；本 spec 不 mock 服务内部依赖，只验证真实 API/DB 可观察结果与迁移后数据。
- **真实 NixOS 容器脚本执行与镜像 PATH**：`github-nixos` wrapper 安装/凭据注入、Playwright Chromium 启动、Docker `docker info`、Aspire 安装与 PATH 顺序不在 Aspire API 集成环境执行（真实容器由上线单验证）；本 spec 仅断言迁移后 `cloudworkloads.initScript` 具备目标脚本关键不变量与参数 schema；镜像构建/入口单测由 `deploy/images/worker-nixos/entrypoint.test.sh` 覆盖。
- **真实 K8s 容器拉起/异步工作负载执行结果**：Aspire 测试以 `K8S_ENABLED=false` 运行；兼容创建用例只断言 `setupCloudHostGithubProject` 返回的 operation 与落库字段/账号锁定，不断言后台异步步骤最终成功（避免依赖真实云容器回连）。
- **新增数据模型/索引/缓存/环境变量**：本需求零 schema/索引/缓存/新 env 变更；不测试不存在的新字段/错误码。
- **`tests/e2e` / 全栈 UI**：不新增 E2E 用例；真实管理员后台视觉/交互与线上冒烟属上线单人工步骤（实现方案 §7）。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 静态契约/范围守卫（无需服务）
grep -n -A22 "type CloudHostWorkloadItem" contracts/cloud-host.graphql
grep -n -A22 "type CloudHostWorkloadItem" servers/agent-api/src/graphql/schemas/cloud-host.ts
# 期望：两处均含可空 presetKey: String（非 String!）且逐字段一致；containerKey 既有定义未变

# 2) 仅 Aspire 编排服务（端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api

# 3) 注入 tests/api 环境变量后串行执行（示例端口按 aspire describe 替换）
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongo uri with tlsAllowInvalidCertificates=true> \
HARNESS_ENABLED=true \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
pnpm --dir tests/api test
# 或按 vitest 文件过滤仅跑本 spec 对应文件（仍须串行且服务已就绪）
```

- **门控口径**：两套文件均使用 `describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)`（admin 文件可只要求 `HAS_MONGO && ADMIN_ENV` 等价条件，最终以项目既有 `HARNESS_ENABLED && MONGODB_URI` 约定统一）：缺少 `HARNESS_ENABLED=true` 或 `MONGODB_URI` 时整套显式跳过并在标题标注原因；环境齐全时必须执行全部核心用例，不得以 skip 规避断言。
- **服务配置不变**：不新增测试开关、不修改 Aspire/agent-api/admin-api 启动参数、不新增生产 env；沿用既有 `tests/api` 约定。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `ADMIN_API_URL` | 必需 | `admin-api` GraphQL 地址（默认 `http://localhost:10003/graphql`） |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需 | 既有 `ensureAdminLogin` 归一化管理员密码；admin 预置查询与受控编辑用例需要 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 经内部开户端点创建测试用户/租户 |
| `MONGODB_URI` | **核心用例必需** | DB 断言（`cloudworkloads`/`admin_migrations`/`cloudhosts`/`cloud_host_setup_operations`/`cloud_host_github_bindings`/`githubaccounts`/`githubinstallations`/`cloudcontainers`）与夹具；Aspire 自签 TLS 按既有指引追加 `tlsAllowInvalidCertificates=true` |
| `HARNESS_ENABLED` | **必需（置 `true`）** | 启用云容器创建/能力/工作负载套件；未置 true 时套件显式跳过 |
| `REDIS_URL` | 可选（Aspire 默认） | 创建互斥/既有缓存；本 spec 不直接断言 Redis |
| `CLOUD_CONTROLLER_URL` | 由 service 内部使用，测试进程无需直连 | `setupCloudHostGithubProject` 创建后异步可能调用，本 spec 不断言其执行结果 |
| 新增/修改/删除环境变量 | **无** | 不新增任何 env/Secret/端口/镜像配置；与实现方案 §7.6 一致 |

## 3. 数据准备（fixtures）

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 独立用户/租户 | 每用例通过 `createFrontUser()` 创建独立个人租户（`userId`/`tenantId` 独立）；需要创建操作的成功路径不需要充值（`setupCloudHostGithubProject` 不扣费），但如需 GraphQL 校验权限仍使用独立用户；tracker 记录 userIds/hostIds/controllerIds/accountIds | 不跨用例共享用户；host/controller/workspace/account/installation/operation/binding 在 `finally` 精确清理 |
| F2 | 预置工作负载基线（admin 用例 + agent 用例读取） | 从 MongoDB `cloudworkloads` 按 `name` 精确读取 `Github (NixOS)` / `Github` / `Playwright (NixOS)` / `Docker (NixOS)` / `Aspire (NixOS)` / `NixOS`/`Ubuntu`（container）文档，断言迁移 028 已播种且 030 已刷新；捕获 `initScript`/`paramSchema`/`_id`/`dependsOnWorkloadIds`/`presetKey`；若 admin 用例需要受控编辑预置，先备份并在 `finally` 恢复原值 | 套件串行；不修改预置（除 API-NPF-ADM2 受控编辑用例 `try/finally` 恢复并断言恢复成功）；不删除内置预置 |
| F3 | CloudHost + Controller + 工作区夹具（agent 用例） | 通过受控 DB（对齐 `cloud-host-workload.test.ts` `seedHost` / `cloud-host-destroy-timeout-and-setup-race-support.ts`）插入：`controllers`（`type:'cloud'`、`status:'online'`、`userId`/`tenantId` ObjectId、`workspaceId` 指向个人全局工作区、`keyId` 新 ObjectId）；`controllerworkspaces`（历史兼容行）；`cloudhosts`（`userId`/`tenantId` ObjectId、`name` 唯一、`status:'RUNNING'`、`controllerId`/`keyId`、`resourceWorkspaceId` 取 `personalGlobalWorkspaceId(db,userId)`、`containerId` 合法 ObjectId 字符串、`containerKey` 按用例设置 `'nixos-container'`/`'ubuntu-container'`/自定义/缺省 null、`githubAccountId:null`、`deletedAt:null`、`harnessKeys:['opencode']`、`createDefaultSession:false`） | `finally` 按 `_id` 清理 host/controller/workspace/operation/binding；不触碰其他用例数据；每个用例独立 host 避免 githubAccountId 锁定互相影响 |
| F4 | GitHub 账号 + 授权仓库夹具（agent setup 用例） | 受控 DB 插入 `githubaccounts`（`userId`/`tenantId`/`workspaceId` 字符串、`githubUserId` 唯一数字、加密占位 `accessToken`）与 `githubinstallations`（`accountId` 为该账号 ObjectId、`repos` 含 `{ fullName:'owner/repo', permissions:{read:true,write:true} }`） | `finally` 按 `accountId`/`installationId` 清理；账号跨用例不共享 |
| F5 | 自定义工作负载夹具（agent 用例） | 通过 admin GraphQL `adminCreateCloudWorkload`（ADMIN token）创建：`nixosStd`（STANDARD，`initScript:'echo ok'`，`dependsOnWorkloadIds:[nixosContainerId]`，`visibility:'PUBLIC'`）、`ubuntuStd`（STANDARD，依赖 `ubuntuContainerId`）、`genericStd`（STANDARD，`dependsOnWorkloadIds:[]` 或依赖通用 Harness/无镜像依赖以验证通用兼容；以 `dependsOnWorkloadIds:[]` 表示通用）、`harnessBound`（HARNESS，`harnessKey` 合法唯一、`acpCommand:'qa-acp'`、`acpArgs:[]`、依赖 `nixosContainerId`）、`containerHidden`（CONTAINER，`containerKey` 唯一小写、`containerImage` 唯一、`visibility:'HIDDEN'`、`visibleTenantIds:[]`）、`hiddenStd`（STANDARD，依赖 `nixosContainerId`，`visibility:'HIDDEN'`、`visibleTenantIds:[]`）；记录返回 id；`harnessKey`/`containerKey`/name 带唯一 suffix | `afterAll`/`finally` 逆序 `adminDeleteCloudWorkload` 删除；若删除失败按受控 DB 清理并记录；不修改内置工作负载依赖 |
| F6 | 断言用 DB 集合 | `cloudworkloads`（按 `_id`/`name`/`presetKey`/`containerKey`；`dependsOnWorkloadIds` ObjectId 数组）、`admin_migrations`（`name`/`executedAt`，不含 `_lock` 文档）、`cloudhosts`（`userId`/`tenantId`/`controllerId`/`containerId` ObjectId；`githubAccountId` ObjectId/null）、`cloud_host_setup_operations`（`controllerId`/`hostId`/`tenantId`/`setupWorkloadIds` ObjectId 数组；`kind`/`status`/`steps`/`repoFullName`/`targetPath`）、`cloud_host_github_bindings`（`controllerId`/`tenantId`/`repoFullName`）、`controllers`/`controllerworkspaces`/`githubaccounts`/`githubinstallations`/`cloudcontainers`（按 `hostId` 计数） | 只读断言既有集合；不新增集合/索引/迁移；受控写入仅 F3/F4/F5/F2 编辑恢复；所有 DB 查询按 ObjectId 转换，避免字符串/对象混用造成假绿/假红 |
| F7 | 副作用基线快照（拒绝场景） | 对每个拒绝用例，在调用前记录：host `githubAccountId`（应为 null 或既有锁定值）、`cloud_host_setup_operations.countDocuments({controllerId})`、`cloud_host_github_bindings.countDocuments({controllerId})`、`cloudcontainers.countDocuments({hostId})`（通常 0）、`cloudhosts` 该 host 文档关键字段 | 调用后逐项比对未改变；重试/后续用例使用新 host 或显式清理 |

> 数据准备纪律：不创建新数据库集合/字段/索引/迁移；正常业务结果（自定义工作负载、setup operation）只经 GraphQL 真实路径产生；仅 F3/F4/F5 的 DB 夹具与 F2 的受控预置编辑/恢复允许直写，必须在代码注释说明原因并 `finally` 恢复；不批量改历史数据、不执行 `syncIndexes`、不连接真实 K8s；失败断言不得留下锁定账号的 host、运行中 operation、隐藏内置项或临时工作负载。

## 4. 用例清单与断言

> 所有 admin 用例位于 `tests/api/src/admin-api/nixos-preset-fixes.test.ts`；agent 用例位于 `tests/api/src/agent-api/nixos-preset-workloads-fix.test.ts`，helper 在 `tests/api/src/agent-api/nixos-preset-workloads-fix-support.ts`。API 调用默认 `await` 逐条执行，避免并发修改同一预置；用例建议 `30_000~60_000ms` 超时。`<suffix>` 为夹具唯一后缀；迁移最终名称按实现方案 D1（默认 `030-nixos-preset-fixes`）。

### API-NPF-ADM1：迁移后 NixOS 预置参数与脚本目标标志（fresh/存量收敛结果）

- **前置**：F2 已读取预置文档；admin token 已通过 `ensureAdminLogin()`；不修改数据。
- **步骤**：
  1. 以 admin token 调用：
     ```graphql
     query AdminWorkloads {
       adminCloudWorkloads {
         id name initScript paramSchema { key label type options defaultValue }
         dependsOnWorkloadIds isPreset workloadKind
       }
     }
     ```
  2. 按 `name` 定位：`Github (NixOS)`、`Playwright (NixOS)`、`Docker (NixOS)`、`Aspire (NixOS)`、`NixOS`、`Ubuntu`、`Github`。
- **断言**：
  - 无 GraphQL `errors`；`adminCloudWorkloads` 包含上述 7 条且其中 NixOS 预置均为 `workloadKind==='STANDARD'`、`isPreset===true`；`NixOS` 容器项的 `id` 位于 4 条 NixOS 预置的 `dependsOnWorkloadIds` 中。
  - `Github (NixOS).paramSchema` 按 key 精确定义（顺序/字段逐项，admin GraphQL 返回枚举大写 `TEXT`，DB 原值小写 `text`）：`repoFullName` `{ label:'仓库', type:'TEXT', options: [], defaultValue: '' }`；`targetPath` `{ label:'Clone 前缀地址', type:'TEXT', options: [], defaultValue:'/home/worker/workspace' }`；不得出现 `/root/workspaces/{repo}` 或 `Clone 目标路径`；参数 key 不含未知/重复项。
  - `Github (NixOS).initScript` 非空，包含：`# zag-gh-wrapper:v1`、`ZAG_GH_WRAPPER_SKIP_TOKEN`、`/nix/var/nix/profiles/default/bin/gh`、`gh ` 安装/定位逻辑、`command -v gh` 校验等可定位标志（详见失败判定 §5.2）；不得仍为 028 的裸 `exec "$REAL_GH" "$@"` 透传脚本（断言无 028 旧脚本精确特征或 old script 不相等：通过 DB 对比 `initScript !== legacy028Github` 由测试常量/特征判断；以关键 marker 存在 + `agent-gear` 存在 + `command -v gh` 存在为准）。
  - `Playwright (NixOS).initScript` 非空，不包含 `|| true`（特别是 `nixpkgs#chromium || true`）；包含 `PLAYWRIGHT_DOWNLOAD_HOST`、`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`、`/etc/profile.d/playwright.sh`、`workload` 参数变量 `WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST`、Chromium `--version`/Playwright 启动校验标志；`paramSchema` 含 key `playwright_download_host`（已有默认值不被本迁移覆盖，若 #971 已合入默认值为公开镜像则按最终值断言）。
  - `Docker (NixOS).initScript` 非空，包含 `daemon.json`、`registry-mirrors`、非法字符/空白校验（`[[:space:]]` 或等价标志）、平台托管格式判定/备份或清理标志、`docker info`（`RegistryConfig.Mirrors` 或等价）硬校验、`docker buildx version`；`paramSchema` 含 `docker_registry_mirrors`。
  - `Aspire (NixOS).initScript` 非空，包含 `.NET 未就绪，Aspire 无法初始化`、`Docker 未就绪，Aspire 无法初始化`、`/usr/local/bin/aspire`、`/etc/profile.d/aspire.sh`、单引号 `export PATH="$HOME/.local/bin:$PATH"`（脚本文本中为单引号包裹字面量、延时展开 `$HOME`）、`aspire --version`；`paramSchema` 含 `aspire_cli_url`。
  - Ubuntu `NixOS`/`Ubuntu` 容器与 `Github` 既有预置仍存在；`Github.paramSchema` 仍含 `repoFullName`（`仓库`、默认 `''`）与 `targetPath`（`Clone 前缀地址`、默认 `/home/worker/workspace`）；`Github.initScript` 含 `# zag-gh-wrapper:v1` 且与 Ubuntu 既有 V3 口径一致（不被本次误改为 NixOS 默认路径）；`Ubuntu` 容器 `containerKey`/`initScript:null` 不被修改。
  - DB 断言（`MONGODB_URI`）：按 `presetKey in ['github-nixos','playwright-nixos','docker-nixos','aspire-nixos']` 查得恰好 4 条文档，`workloadKind==='standard'`/`isPreset===true`/`name` 对应；4 条 `dependsOnWorkloadIds.map(String)` 均包含 `nixos-container` 文档 `_id`；`github-nixos.paramSchema` 原 DB 字段 `type` 为小写 `'text'`、`options: []`。
- **对应验收**：提案 §3.2 / §3.3 / §4.1 / §5.1 / §8；PRD 功能点 1/2/4/5/6/7；领域模型 `CloudWorkload` Issue #972 不变量。

### API-NPF-ADM2：迁移账本、幂等稳定与管理员编辑保护（受控恢复）

- **前置**：F2 已读取 `Github (NixOS)` 原始参数/脚本；F7 基线。
- **步骤**：
  1. `try`：通过 admin GraphQL `adminUpdateCloudWorkload(id: githubNixosId, input:{ paramSchema: [...原始 paramSchema 中将 targetPath.defaultValue 改为 '/tmp/custom-prefix'] })`（保持合法字段）编辑 `Github (NixOS)` 的 `targetPath` 默认值；再查询一次确认 `defaultValue==='/tmp/custom-prefix'` 且脚本未被 admin 更新请求意外清空/修改（只传 paramSchema 时 `initScript` 保持原值）。
  2. 查询 `adminCloudWorkloads` 两次（间隔无写入），记录 4 条 NixOS 预置 `initScript`/`paramSchema` 与文档 id。
  3. DB 查询 `admin_migrations` 中 `{ name: '030-nixos-preset-fixes' }`（按实际最终编号；若 D1 顺延则同步常量）的文档数与字段；查询 `cloudworkloads` 中 4 个 NixOS `presetKey` 的文档数/唯一 `name`。
  4. `finally`：通过 `adminUpdateCloudWorkload` 恢复 `Github (NixOS).paramSchema` 为 F2 捕获原始值；查询回读确认 `targetPath.defaultValue === '/home/worker/workspace'`、其他字段与 F2 一致；DB 断言无临时默认值残留。
- **断言**：
  - 步骤 1 编辑成功且读回 `targetPath.defaultValue==='/tmp/custom-prefix'`；其余字段（label/type/options/key、`repoFullName`）保持；脚本仍含 marker 等目标标志（admin 更新不改脚本）。
  - 步骤 2 两次查询的 4 条 `initScript` 与 `paramSchema` 完全一致（幂等、无漂移），`id`/`name`/`dependsOnWorkloadIds`/`workloadKind`/`isPreset` 不变。
  - 步骤 3 `admin_migrations` 中对应迁移名恰好 1 条记录且 `executedAt` 为有效时间；无重复记录；4 个 NixOS 预置 `presetKey` 各恰好 1 条文档，无重复 name/重复 presetKey 文档。
  - 步骤 4 恢复成功：`targetPath.defaultValue==='/home/worker/workspace'`，其他字段与 F2 相等；无 `/tmp/custom-prefix` 残留；脚本不变。
  - 说明：迁移「管理员已修改脚本/参数时跳过不覆盖」的运行时判定由 `030-nixos-preset-fixes.test.ts` 直接执行迁移验证；本 API 用例验证管理员 CRUD 可持久化/读回且迁移后状态未丢失，不尝试在运行时触发已记录迁移重跑。
- **对应验收**：提案 §4.1 / §5.1 / §7.4；PRD 功能点 3/6/7；领域模型 `admin_migrations` 记录与幂等/定制保护。

### API-NPF-ADM3：Ubuntu 预置与无关工作负载零回归

- **前置**：F2 基线；F5 中不创建会干扰的仅 `adminCreateCloudWorkload` 自定义 STANDARD（`name:'npf-unrelated-<suffix>'`, `initScript:'echo unrelated'`, `workloadKind:'STANDARD'`, `visibility:'PUBLIC'`）与 HARNESS 夹具（如需要可复用）；记录创建 id。
- **步骤**：通过 admin GraphQL 查询 `adminCloudWorkloads`；检查既有 `Github`/`Playwright`/`Docker`/`Aspire`/`NixOS`/`Ubuntu` 及自定义无关项；`finally` 删除自定义项。
- **断言**：
  - Ubuntu `Github` 仍存在、`isPreset===true`、`workloadKind==='STANDARD'`，`paramSchema` 含 `repoFullName`（`仓库`/默认 `''`）与 `targetPath`（`Clone 前缀地址`/默认 `/home/worker/workspace`）；`Github.initScript` 仍包含 Ubuntu 侧既有 wrapper 安装特征（`${SUDO} apt-get install -y gh` 或既有 V3 标志与 `# zag-gh-wrapper:v1`）且**不含** NixOS 专属默认 `/nix/var/nix/profiles/default/bin/gh`（避免误改 Ubuntu 脚本）。
  - `NixOS`/`Ubuntu` 容器项仍在，`workloadKind==='CONTAINER'`、`initScript===null`；Ubuntu 预制 `Playwright`/`Docker`/`Aspire` 仍存在且 `initScript` 非空/参数包含既有 key（`docker_registry_mirrors`/`aspire_cli_url`/`playwright_download_host` 按既有值）。
  - 自定义无关 STANDARD/HARNESS 项创建成功后查询存在，`initScript`/`paramSchema` 与创建时一致（不被迁移刷新触碰），`presetKey` 在 DB 为 null；删除成功。
  - 无 GraphQL `errors`；无新增错误/权限变化（匿名调用 `adminCloudWorkloads` 仍被既有鉴权拒绝，可并入断言或由既有 `T-IA` 回归覆盖）。
- **对应验收**：提案 §1.3 / §4.1 / §8；PRD 功能点 4/7、兼容性零回归；领域模型「无关工作负载不改、028/Ubuntu 行为零回归」。

### API-NPF-AG1：`cloudHostWorkloads` 在 NixOS 宿主返回 `presetKey` 且过滤/可见性不变

- **前置**：F1/F2/F3（NixOS host，`containerKey:'nixos-container'`）；F5 可选创建 `nixosStd`（依赖 nixos）与 `ubuntuStd`（依赖 ubuntu）及 `harnessBound`（NixOS 绑定 Harness，用于确认不过滤可见 Harness？注意 `cloudHostWorkloads` 返回可见兼容负载 ∪ 已安装；NixOS comment：`harnessBound` 依赖 nixos 兼容，`ubuntuStd` 不兼容应隐藏）；`nixosGithub` 与 `nixosContainer` 从 F2 DB 读取；自定义 `genericStd` 可见。
- **步骤**：
  ```graphql
  query Workloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId name displayName workloadKind harnessKey containerKey presetKey isPreset installed
    }
  }
  ```
  以 host 所属用户 token 查询；同时以另一用户 token 查询断言隔离；以未登录查询断言 `Not authenticated`；再用 `cloudHostWorkloadCatalog(containerKey:"nixos-container")` 查询目录（见 API-NPF-AG2 也可合并，AG1 聚焦 host）。
- **断言**：
  - 无 `errors`；返回列表中存在 `displayName/name` 为 `Github (NixOS)` 的项：`workloadId === nixosGithubId`、`presetKey==='github-nixos'`、`isPreset===true`、`workloadKind==='STANDARD'`；不存在 `Github`（Ubuntu 预设依赖 ubuntu-container，不兼容 NixOS 宿主，除非 DB 被其他测试污染——套件串行且 F2 断言初始为兼容，若存在则报错）。
  - 自定义 `genericStd` 若存在则 `presetKey===null`；`nixosStd` 存在且 `presetKey===null`；`ubuntuStd` **不出现**（不兼容过滤）；NixOS 兼容 Harness/负载若存在则 `presetKey===null`；不出现显式 HIDDEN 且不在可见名单的 `hiddenStd`（可见性过滤不变）；返回项的 `presetKey` 字段可为 `null` 或字符串，不出现其他非预期 presetKey 值（`github` 仅在 Ubuntu 兼容项时出现；NixOS 宿主不应出现 `github`）。
  - 未登录 → `errors[0].message==='Not authenticated'`；另一用户（非 host 所有者/跨工作区）→ `Cloud host not found`，不泄露 host。
- **对应验收**：提案 §3.1 / §3.5 / §5.3.2；PRD 功能点 3 验收 1/5；领域模型 `CloudHostWorkloadItem.presetKey` 与可见性过滤。

### API-NPF-AG2：`cloudHostWorkloadCatalog` 按 `containerKey` 过滤并返回 `presetKey`（NixOS/Ubuntu 对照）

- **前置**：F1/F2；F5 创建 `nixosStd`/`ubuntuStd`/`genericStd`/`hiddenStd`（合法可见/隐藏），确保 NixOS/Ubuntu 容器 id。
- **步骤**：以新用户 token 分别查询：
  ```graphql
  query Catalog($containerKey: String) {
    cloudHostWorkloadCatalog(containerKey: $containerKey) {
      workloadId name displayName workloadKind containerKey presetKey isPreset installed
    }
  }
  ```
  `containerKey: 'nixos-container'` 与 `item.containerKey: 'ubuntu-container'`（或省略 `containerKey` 作为兼容参考）。
- **断言**：
  - 两次均无 `errors`；所有返回项 `workloadKind==='STANDARD'`、`installed===false`、`source` 若查询为 null。
  - NixOS 目录：包含 `Github (NixOS)` 且 `presetKey==='github-nixos'`、`containerKey==='nixos-container'`；包含 `nixosStd`（`presetKey===null`、`containerKey==='nixos-container'`）；包含 `genericStd`（`presetKey===null`、`containerKey===null`）；**不包含** `Github`、`ubuntuStd`、`hiddenStd`（不兼容/隐藏）。
  - Ubuntu 目录：包含 `Github` 且 `presetKey==='github'`、`containerKey==='ubuntu-container'`；包含 `ubuntuStd`（`presetKey===null`）；**不包含** `Github (NixOS)`、`nixosStd`。
  - 未登录调用 `cloudHostWorkloadCatalog` → `Not authenticated`（既有行为）；隐藏项不泄露；`presetKey` 不绕过 `visibleFilter(tenantId)`。
- **对应验收**：提案 §3.1 / §3.5 / §5.3.2；PRD 功能点 3 验收 0/1/2/5；领域模型 `presetKey` 派生字段与可见性。

### API-NPF-AG3：`setupCloudHostGithubProject` 对非法 ObjectId / 不存在 / 不可见 / 非 standard 统一拒绝且零副作用

- **前置**：F3（NixOS host，`githubAccountId:null`）、F4（已授权 `owner/repo` 的 account）、F5（`hiddenStd` 对当前租户不可见；`harnessBound` HARNESS；`containerHidden` CONTAINER；`ubuntuStd` 可见但不兼容留给 AG4，不放入本用例）；F7 基线；有效 `repoFullName:'owner/repo'`、`targetPath:'/home/worker/workspace'`、`createSession:false`。
- **步骤**：依次调用 `setupCloudHostGithubProject`（每次仅改变 `workloadIds`，其他输入合法且相同；使用同一个 host/account，但请求均应在校验阶段失败）：
  1. `workloadIds: ['not-an-object-id']`（非法 ObjectId）；
  2. `workloadIds: [new ObjectId().toString()]`（合法 ObjectId 但不存在）；
  3. `workloadIds: [hiddenStd.workloadId]`（存在但对当前租户不可见）；
  4. `workloadIds: [harnessBound.workloadId]`（HARNESS 非 standard）；
  5. `workloadIds: [containerHidden.id]`（CONTAINER 非 standard；`containerHidden` 可通过 admin GraphQL 创建并返回 id）。
  每次失败后立即查询：host DB `githubAccountId`、`cloud_host_setup_operations.countDocuments({ controllerId })`、`cloud_host_github_bindings.countDocuments({ controllerId })`、`cloudcontainers.countDocuments({ hostId })`、GraphQL `cloudHostSetupOperation(id)`（若可）等。
- **断言**：
  - 5 次均返回 GraphQL error，message **逐字** `工作负载不存在或不支持安装`；不得出现 `internal error`、`CastError`、`Cast to ObjectId failed`、`Workload not found`、`container workload cannot be installed at runtime` 或越权差异文案。
  - 每次失败后：DB host `githubAccountId===null`（未锁定）；`cloud_host_setup_operations` 该 controller 计数与基线一致（0 新增）；`cloud_host_github_bindings` 计数与基线一致；`cloudcontainers` 无新增；无任何 operation/enqueue 可观察残留；不触发 `CloudHostSetupOperation.create` 副作用。
  - 重复上述非法请求第二次（幂等拒绝）结果一致，无残留累积；失败后同一 host/account 使用合法兼容负载仍可创建（见 AG5 可复用后续或另建 host，不因失败残留被占用唯一 RUNNING 索引）。
- **对应验收**：提案 §3.2 / §3.4 / §5.3.1；PRD 功能点 2/3、§3.6；领域模型 `CloudHostSetupOperation` Issue #972（非法 ObjectId 先 `isValidObjectId` 统一归口、创建前零副作用）。

### API-NPF-AG4：跨镜像不兼容额外工作负载明确拒绝且零副作用（NixOS↔Ubuntu 双向）

- **前置**：F3 两台 host：`nixosHost`（`containerKey:'nixos-container'`）与 `ubuntuHost`（`containerKey:'ubuntu-container'`），均 `githubAccountId:null`、运行中、无 operation；F4 各自独立账号/授权仓库（或同一账号但 host 分离）; F5 `nixosStd`（依赖 nixos）与 `ubuntuStd`（依赖 ubuntu，`displayName` 与 `name` 均唯一命名便于断言）；F7 基线。
- **步骤**：
  1. 对 `nixosHost` 调用 `setupCloudHostGithubProject`，`workloadIds:[ubuntuStd.workloadId]`，其余输入合法（accountN/repo/prefix/createSession:false）。
  2. 对 `ubuntuHost` 调用 `setupCloudHostGithubProject`，`workloadIds:[nixosStd.workloadId]`，其余输入合法。
  每次失败后检查对应 host/controller 副作用基线（同 AG3）。
- **断言**：
  - 步骤 1 error message **逐字** `workload is incompatible with selected container: ${ubuntuStd.name}`（standard 使用目录 `name`，不是 `displayName`）；步骤 2 逐字 `workload is incompatible with selected container: ${nixosStd.name}`。
  - 两次拒绝后：对应 host `githubAccountId===null`；`cloud_host_setup_operations` 无新增（不创建运行中 operation）；`cloud_host_github_bindings` 无新增；`cloudcontainers` 无新增；无部分安装/部分账号锁定副作用；不出现 `internal error` 或通用不支持文案替代。
  - 验收选择「不兼容」在类型/可见性校验之后仍准确归口不兼容文案（不是 `工作负载不存在或不支持安装`）。
- **对应验收**：提案 §3.2 / §3.4 / §5.3.1；PRD 功能点 3 验收 3/5、§3.6；领域模型「不兼容额外负载创建前拒绝且零副作用」。

### API-NPF-AG5：兼容额外工作负载创建成功、去重保序排除固定 Github ID 与鉴权边界

- **前置**：F3（独立 NixOS host，`githubAccountId:null`、`status:'RUNNING'`、`containerId` 有效 ObjectId 字符串）、F4（独立 account 授权 `owner/repo`）、F5（`nixosStd` 依赖 nixos、`genericStd` 无容器依赖），并准备固定 `githubPresetId`（F2 的 `Github (NixOS)` 文档 `_id`）；F7 基线；另一独立用户 `otherUser` token。
- **步骤**：
  1. 未登录调用 `setupCloudHostGithubProject`（合法输入含 `containerKey`/workloadIds）记录错误；用 `otherUser.token` 调用同一 host 请求记录错误。
  2. 以 host 所有者 token 调用 `setupCloudHostGithubProject`，`input`：`{ controllerId, accountId, repoFullName:'owner/repo', targetPath:'/home/worker/workspace', workloadIds:[githubPresetId, nixosStd.workloadId, genericStd.workloadId, nixosStd.workloadId], createSession:false }`（固定 Github ID 混入且重复项）；返回 operation。
  3. 立即读响应 `id/kind/status/steps`；查询 DB `cloud_host_setup_operations` 该 `_id` 与 `cloudhosts` 该 host 文档；查询 `cloud_host_github_bindings` 是否未创建（`gitSetup` 尚未运行/可能异步失败，不要求成功；如短暂等待后可能已创建需用 `finally` 清理）。
  4. `finally`：清理 operation、host（含 githubAccountId 锁定）、controller/workspace、binding、account/installation。
- **断言**：
  - 步骤 1 未登录 error message 逐字 `Not authenticated`；`otherUser` error message 逐字 `Cloud host not found`；均无副作用（host 账号未锁定/无 operation）。
  - 步骤 2 无 GraphQL `errors`；返回 `kind==='GITHUB_SETUP'`、`id` 为有效 ObjectId、`steps` 含 `workload`/`gitSetup`/`session`（`createSession:false` 时 session SKIPPED，既有语义）。
  - 步骤 3 DB operation 文档：`kind==='githubSetup'`、`hostId`/`controllerId`/`tenantId` 与宿主一致、`repoFullName==='owner/repo'`、`targetPath` 为最终目录（`/home/worker/workspace/owner/repo`，服务端权威拼接）、`status` 为 `RUNNING` 或已因异步执行变为 `FAILED`（允许二者，因无真实 worker；不因异步失败判本用例失败），但 `setupWorkloadIds.map(String)` 必须严格等于 `[nixosStd.workloadId, genericStd.workloadId]`（去重保序、排除固定 Github 预设 ID、包含通用和兼容 standard）；不得包含 `githubPresetId`/重复 `nixosStd`。
  - `cloudhosts` host 文档 `githubAccountId` 已锁定为 F4 accountId（证明校验通过后正常进入互斥区/绑定路径）；`cloudcontainers` 在本用例不要求新增（异步未完成时可为 0）；无跨租户/隐藏项泄露。
  - 若异步 `run` 很快失败，DB operation 可能被置 `FAILED` 并更新 steps；断言仍不得回滚 `githubAccountId`（既有语义账号锁定不回滚）且不出现 `internal error`/CastError；清理后无残留。
- **对应验收**：提案 §3.2 / §3.4 / §5.3.1；PRD 功能点 3 验收 4、§3.4 流程；领域模型 `CloudHostSetupOperation.setupWorkloadIds` 规范化与账号锁定顺序。

### 4.1 用例—验收映射速查

| 用例 | 覆盖验收/PRD/提案条款 |
|---|---|
| API-NPF-ADM1 | 回归 P0/P1：`github-nixos` 最终参数与 4 条脚本目标能力；7 条 NixOS 预置依赖 `nixos-container`；Ubuntu 既有预置不变（提案 §3.2/§3.3/§4.1/§5.1/§8；PRD 功能点 1/2/4/5/6/7） |
| API-NPF-ADM2 | 迁移账本 `030-nixos-preset-fixes`、幂等稳定、无重复文档、管理员编辑可保存恢复（提案 §4.1/§5.1/§7.4；PRD 功能点 3/6/7） |
| API-NPF-ADM3 | Ubuntu/容器/无关自定义工作负载零回归（提案 §1.3/§4.1/§8；PRD 兼容性） |
| API-NPF-AG1 | NixOS host `cloudHostWorkloads` 返回 `Github (NixOS)` `presetKey='github-nixos'`、自定义/null、兼容/可见性过滤与鉴权隔离（提案 §3.1/§5.3.2；PRD 功能点 3） |
| API-NPF-AG2 | `cloudHostWorkloadCatalog(containerKey)` 过滤 + `presetKey`（NixOS `github-nixos` / Ubuntu `github`）与未登录边界（提案 §3.1/§5.3.2；PRD 功能点 3） |
| API-NPF-AG3 | `setupCloudHostGithubProject` 非法 ObjectId/不存在/不可见/非 standard 统一 `工作负载不存在或不支持安装` 且零副作用（提案 §3.2/§3.4/§5.3.1；PRD 功能点 2/3） |
| API-NPF-AG4 | 跨镜像不兼容额外负载逐字 `workload is incompatible with selected container: <name>` 且零副作用（提案 §3.2/§3.4/§5.3.1；PRD 功能点 3） |
| API-NPF-AG5 | 兼容额外负载创建、`setupWorkloadIds` 去重保序排除固定 Github ID、账号锁定、未登录/跨用户边界（提案 §3.2/§5.3.1；PRD 功能点 3） |

## 5. 失败判定与执行纪律

### 5.1 通过判定

- 全部 `API-NPF-ADM1~ADM3`、`API-NPF-AG1~AG5` 在 `HARNESS_ENABLED=true` 且 `MONGODB_URI` 就绪时执行且断言全部通过；受环境门控仅允许整套在缺少 `HARNESS_ENABLED`/`MONGODB_URI` 时显式跳过并标注原因，环境齐全时核心 GraphQL/DB 断言不得跳过。
- 既有 `tests/api` 相关套件（`tests/api/src/agent-api/cloud-host-workload.test.ts`、`cloud-host.test.ts`、`cloud-host-container-selection.test.ts`、`harness-workload-visibility.test.ts`、`github-*.test.ts`、`cloud-host-destroy-timeout-and-setup-race.test.ts`；`tests/api/src/admin-api/cloud-workload.test.ts`、`cloud-container.test.ts` 等）全量通过；`admin-api`/`agent-api` 单测（含 `T-ADM-NPF-*`、`T-AG-NPF-*`）与 `agent-web` unit/browser/`graphql:check`/`build`/`lint` 全绿。
- 静态守卫通过：`contracts/cloud-host.graphql` 与 `servers/agent-api/src/graphql/schemas/cloud-host.ts` 的 `CloudHostWorkloadItem` 均含可空 `presetKey: String` 且逐字一致；`containerKey` 既有定义不变；`apps/agent-web/src/graphql/generated/**` 由 codegen 生成并通过 `graphql:check`；`servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts` 及其测试零 diff。
- 所有受控夹具（F1~F7：预置编辑恢复、host/controller/workspace、account/installation、自定义工作负载、operation/binding）已精确清理/恢复；测试结束 DB 不残留临时工作负载、隐藏预置、锁定账号的 host、临时默认值或 4 条预置外的重复预设文档。
- 迁移最终编号一致性：若 D1 顺延迁移编号，本 spec 与测试常量、实现方案、领域模型文档同步更新一致，且 `admin_migrations` 记录匹配实际名称。

### 5.2 任一命中即失败（不变量）

1. `Github (NixOS).paramSchema` 缺少 `repoFullName`/`targetPath` 或任一项 label/type/options/defaultValue 与最终口径不一致（出现 `/root/workspaces/{repo}`、`Clone 目标路径` 等 007 初版值）；或 `github-nixos.initScript` 仍是 028 裸透传脚本（无 wrapper marker/SKIP/硬校验特征）。
2. 4 条 NixOS 预置任一脚本仍含 028 已知缺陷特征（Playwright 含 `|| true`、Docker 无 daemon.json 托管/非法字符/`docker info` 生效校验、Aspire 无前置中文错误/软链/profile 单引号、Github 无 marker/PATH/SKIP 校验）；或 4 条预置不依赖 `nixos-container`。
3. 迁移账本缺少 `030-nixos-preset-fixes`（按最终编号）记录/出现重复记录，或重复查询出现 4 条预置脚本/参数漂移、重复 preset 文档、管理员编辑被覆盖/无法恢复，或 Ubuntu `Github` 被改成 NixOS 默认脚本/参数。
4. `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 未返回 `presetKey`，或 NixOS 宿主 `Github (NixOS)` 的 `presetKey !== 'github-nixos'` / Ubuntu `Github` 的 `presetKey !== 'github'`，或自定义/普通项返回非 null 预期外值，或隐藏/不兼容项泄露。
5. `setupCloudHostGithubProject` 对非法 ObjectId/不存在/不可见/非 standard 返回非逐字 `工作负载不存在或不支持安装`（包括返回 `internal error`/CastError/`Workload not found`/`container workload cannot be installed at runtime`），或拒绝路径产生任何副作用（锁定 `githubAccountId`、创建 `CloudHostSetupOperation`/binding/容器、部分安装/部分成功）。
6. 对跨镜像不兼容 standard 未返回逐字 `workload is incompatible with selected container: ${workload.name}`（使用 displayName 或通用不支持文案），或拒绝路径产生任何副作用；或通过通用/兼容负载却被误拒。
7. 兼容额外负载创建后 `setupWorkloadIds` 未去重保序、仍包含固定 Github 预设 ID，或重复 ID 导致多条记录；或合法创建后未按既有顺序锁定 `githubAccountId`/operation 返回结构异常。
8. 未登录返回非 `Not authenticated`；跨用户/跨租户访问宿主未返回 `Cloud host not found` 或隐藏工作负载/宿主信息泄露。
9. 测试通过删除/弱化既有断言、跳过核心用例、或在 `MONGODB_URI`/`HARNESS_ENABLED` 齐全时用 `it.skip` 规避断言换取的假绿。
10. 受控夹具未恢复（预置参数/脚本被改未恢复、临时工作负载/host/account/installation/operation/binding 残留、内置预置被隐藏/删除），或新增了不应有的集合字段/索引/迁移/缓存/环境变量/`tests/e2e` 用例。
11. 任何既有 `tests/api` 云容器/工作负载/显隐/setup 回归、`admin-api`/`agent-api` 单测或 `agent-web` unit/browser/`graphql:check`/`build`/`lint` 回归失败（除仅在非法改动引入的新失败外）。

### 5.3 执行纪律

- **仅 Aspire 编排**，禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行跑在同一套服务上；重跑按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例（迁移 030 只执行一次，若需验证 fresh 迁移状态应重建/清账本须在受控测试环境并记录）。
- **夹具边界**：正常用户/账号/自定义工作负载/operation 结果经 GraphQL 真实路径产生；仅 F2 预置受控编辑恢复与 F3/F4/F5 DB 夹具允许直写，必须代码注释原因、`try/finally` 精确恢复/清理并断言恢复成功；不触碰宿主真实 `/etc`/`/home/worker`。
- **失败处理**：若出现 RED，先核对 Aspire 服务/env/夹具恢复/迁移账本/预置初始状态；若确认是真实实现/契约问题，按 TDD 先保留失败断言再最小修复实现，不得修改测试期望迎合错误实现；不得为通过而放宽逐字错误文案/零副作用/参数精确值/脚本行为标志断言。
- **可选静态范围守卫**：额外执行 `git diff --name-only origin/main` 核对改动范围仅限：`contracts/cloud-host.graphql`、`servers/agent-api` schema/service/单测、`servers/admin-api` 迁移/单测/`index.ts`、`apps/agent-web` queries/types/生成物/hook/弹窗/测试、`deploy/images/worker-nixos/{Dockerfile,entrypoint.sh,entrypoint.test.sh}`、`tests/api/src/admin-api/nixos-preset-fixes.test.ts`、`tests/api/src/agent-api/nixos-preset-workloads-fix*.ts`、本实现方案与 API spec（以及上游 PRD/提案/领域模型同步提交）；负向守卫：`servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts`、`deploy/images/worker/`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`aspire`、`deploy/k8s`、`tests/e2e` 零 diff（如出现即越界失败）。
