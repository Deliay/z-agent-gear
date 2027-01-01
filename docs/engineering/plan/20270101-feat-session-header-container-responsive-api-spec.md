---
description: 工作流对话小窗口下的会话标题栏与工作流顶部栏自适应（Issue #945）后端 API 集成测试 spec（零后端/契约/数据变更、基线对照隔离）：范围（L3 不适用，仅契约/生成物/后端/部署/领域/ tests/api 零 diff 守卫 + 会话/工作流表面契约守卫（含 graphql:check 基线对照放行）+ 后端五子项目零改动 test/build 回归 + 既有 tests/api 会话/工作流相关套件基线隔离串行回归；不把前端 lint/build/test:unit/test:browser 作为后端节点卡点，登记并隔离 origin/main 既有缺陷（cloud-host 生成物陈旧、WorkflowsIndexPage 跨年断言、Chromium 缺 libglib2.0-0、tests/api 三项既有失败））；Aspire 环境与串行纪律、数据准备（无新增夹具）、用例清单与断言（API-SHC-G1~G4 + §4.5 前端/QA 门禁归属）、失败判定与执行纪律；不新增 tests/api 用例文件、不修改后端生产代码/契约/生成物
type: Permanent
tags: [会话, 工作流, 响应式, API, 契约回归, 测试Spec, 基线隔离]
---

# 工作流对话小窗口下的会话标题栏与工作流顶部栏自适应 - API 集成测试 Spec（spec-session-header-container-responsive-api）

**功能名称**：会话标题栏与工作流顶部栏按可用宽度自适应收纳（Issue #945）
**关联 PRD**：[[../../product/draft/20270101-session-header-container-responsive.md]]
**关联实现计划**：[[20270101-feat-session-header-container-responsive.md]]
**关联技术提案**：[[../proposals/20270101-feat-session-header-container-responsive.md]]
**关联 Issue**：[Deliay/z-agent-gear#945](https://github.com/Deliay/z-agent-gear/issues/945)
**Spec 版本**：v1.1（基线缺陷与门禁归属修订）
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-session-header-container-responsive`
**主 PR**：[Deliay/z-agent-gear#977](https://github.com/Deliay/z-agent-gear/pull/977)
**领域模型影响**：无影响（本 spec 无新增 API 用例；被测口径不涉及领域概念、聚合、状态机、权限或持久化模型，`docs/knowledges/domain/**` 保持现状）。

> 本 spec 是 [[20270101-feat-session-header-container-responsive.md]] §3.2/§3.5/§5 引用的**可独立执行交付物**。
> **本需求零契约变更、零后端生产代码变更、零数据库/缓存/迁移/环境变量变更**：技术提案 §3.1/§3.2/§3.3/§3.4/§4.1/§6.1 明确无 GraphQL/OpenAPI/AsyncAPI/事件/错误码/鉴权/多租户/持久化变更；`contracts/**`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`tests/api/**` 全部零改动。因此 **L3 后端 API 集成测试不适用（不新增 `tests/api/src/**` 用例文件）**；本 spec 定义的是**契约/生成物/后端/部署/领域/`tests/api` 零 diff 守卫 + 会话与工作流表面契约守卫 + 后端五子项目零改动构建/单测回归 + 既有 `tests/api` 会话/工作流相关套件基线隔离串行回归**。
> **基线声明（不得假定「现有基线直接全绿」）**：经对 `origin/main` 实测核验，当前基线存在以下与本需求无关的既有缺陷，本 spec 按「零 diff + 基线对照隔离」处理，不将既有缺陷伪装成本 PR 回归，也不要求本 PR 修改后端/契约/生成物/`tests/api` 来消除它们：
> 1. **生成物陈旧**：`contracts/cloud-host.graphql`（`containerKey` 等）已存在，但 `origin/main` 的 `apps/agent-web/src/graphql/generated/{schema,operations}.ts` 未同步，`pnpm --dir apps/agent-web run graphql:check` 在基线即失败。**归属：独立基线修复 PR**；本 PR 保持 `contracts/**` 与生成物零 diff，过渡期按「与 `origin/main` 基线失败签名一致、无本 PR 引入的契约/生成物差异」放行；基线修复合入 `main` 后恢复 `graphql:check` 硬全绿。
> 2. **前端既有跨年断言**：`apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx:274` 以 `Date.now() - 5 * 60_000` 生成 `updatedAt` 却断言 `'2026'`，在 2027 年必败。**归属：前端实现分支（`apps/agent-web/**` 在合法 diff 清单内）**，将硬编码年份改为动态派生年份或完整日期格式校验。
> 3. **浏览器运行环境依赖**：`test:browser`（Vitest Browser Mode / Chromium）需要 `libglib2.0-0` 等 Chromium 系统库，当前 worker 容器缺 `libglib-2.0.so.0`。**归属：QA/CI/前端实现环境**补齐系统依赖后执行，不作为后端实现节点卡点或 API 集成测试失败。
> 4. **`tests/api` 既有失败三处**（均与 Issue #945 无关，`origin/main` 仍存在）：`workflow-instance-list.test.ts` `API-WCLP13` 索引正则遗漏 `workflow_instance_resource_scope`（10 vs 11）；`workflow-pr-callback.test.ts` `T-PR6~T-PR18` 单 fake controller 默认 `maxConcurrentWorkflows=2` 且无 heartbeat 导致排队/超时；`workflow-resource-scope.test.ts` 受既有提交 `0afb41f5` 影响（`servers/agent-api/src/services/session.ts:666` 对 `CREATING` 工作组成员误判 `WORKGROUP_MEMBER_DESTROYED`，`WorkgroupService.startMemberSession` 在 `CREATE` 阶段调用 `assertSessionChatWritable` 触发）。**归属：独立基线修复 PR（含必要的后端修复 PR）**；本 spec 在 `API-SHC-G3` 按基线对照隔离，不以修改 `tests/api/**`/`servers/**` 掩盖。
> **门禁归属**：后端零改动实现节点只执行本 spec 的 API-SHC-G1（静态零 diff）、API-SHC-G2（表面契约守卫 + 基线对照）、API-SHC-G4（后端五子项目 test/build）、API-SHC-G3（既有 `tests/api` 基线隔离串行回归）；**`apps/agent-web` 的 `lint`/`build`/`test:unit`/`test:browser` 由前端实现节点与 QA 阶段执行，不纳入本 API spec / 后端节点卡点**（详见 §4.5）。除已登记基线缺陷外，任何新增契约漂移、后端语义回归、本 PR 新增失败或越界改动均判定失败；确认真实回归时按工作流规则停止并回退上游评审，不得修改后端生产代码/契约/生成物/`tests/api` 迎合测试。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/命令 | 覆盖用例 |
|---|---|---|
| 契约文件与前端 GraphQL 生成物零变更（不修复基线 `cloud-host` 陈旧生成物） | `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated`；`git diff --exit-code origin/main -- apps/agent-web/src/graphql/generated` | API-SHC-G1、API-SHC-G2 |
| 后端五子项目生产代码、部署/编排、数据库模型/迁移、领域模型与 `tests/api` 零变更 | `git diff --stat origin/main -- servers packages/agent-controller deploy aspire docs/knowledges/domain tests/api`；核对无迁移/模型/schema/resolver/service/env 变更 | API-SHC-G1 |
| 既有会话/工作流表面契约：`Session` 字段（`title`/`status`/`controllerName`/`acpServerType`/`cwd`/`worktreePath`/`worktreeBranch`/`archived`/`runtimeKind`/`protocolMode`/`terminalTakeoverActive`/`tuiAttachAvailable`/`cliAttentionActive`/`authRequired`/`authMethods` 等）与 `WorkflowInstance` 字段（名称/节点进度/`lastNodeStatus`/`resourceUnreleased`/`controller`/`workingDirectory`/`workflowWorktreeBranch`/`resourceScope` 等）未被增删改；既有分屏/认证/终端/评审/Git/应用预览/归档/继续/删除/工作流重命名与归档删除操作语义未变；`graphql:check` 过渡期与 `origin/main` 基线失败签名一致、无本 PR 新增漂移，基线修复 PR 合入后硬全绿 | 静态对照 `contracts/agent-session.graphql`、`contracts/workflow.graphql`、前端 `src/graphql/{queries,mutations,preview}.ts` 与生成物；`git diff` 零变化；基线对照（不要求本分支编辑生成物） | API-SHC-G2 |
| 既有 `tests/api` 会话/工作流相关套件串行回归（基线对照隔离：排除/登记 3 项 `origin/main` 既有失败，要求非登记套件 100% 全绿、零本 PR 新增失败） | Aspire 编排 + `pnpm --dir tests/api test`（按实际文件检索选取相关既有套件；3 项登记基线失败按基线对照单独记录，不修改 `tests/api`） | API-SHC-G3 |
| 后端五子项目零改动单测/构建回归 | `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 的 `test`/`build` 脚本 | API-SHC-G4 |
| 前端实现/QA 门禁（**不在本 API spec / 后端节点门禁**）：`apps/agent-web` `lint`/`build`/`test:unit`/`test:browser`、`WorkflowsIndexPage.test.tsx:274` 跨年基线修复、Chromium 系统依赖环境、`graphql:check` 基线修复后硬绿 | 前端实现节点与 QA 阶段按实现计划 §3.5/§5/§7.1 执行；详见本 spec §4.5 | **非本 spec 用例**（不在后端节点执行/卡点） |
| 前端容器档位/菜单/溢出/环境面板/认证/工作流顶部栏行为本身 | L1/L2（`apps/agent-web` 的 `container-layout`、`useContainerLayout`、`session-header-actions`、`SessionHeader*.browser.test.tsx`、`SessionView.container.browser.test.tsx`、`WorkflowTopBar.container.browser.test.tsx`、`SessionSidePanel.browser.test.tsx` 等） | **不在本 spec**（见 §1.2） |

### 1.2 不在本 spec 范围

- **前端 UI/布局/容器宽度/菜单/溢出/交互实现与测试**：共享容器测量（`ResizeObserver` + rAF + 回退）、三档布局、标题截断、菜单分组、环境信息双形态与分支字段、认证入口三档常驻、分屏偏好只读回落、`WorkflowTopBar`/`SessionSidePanel` 适配、1024px 满载实测与紧边界密度——由实现计划 §3.3/§5 的 L1/L2 测试覆盖；本 spec 不通过浏览器或 API 请求测试 CSS/布局/焦点。
- **前端实现/QA 门禁（非后端节点卡点）**：`apps/agent-web` 的 `lint`/`build`/`test:unit`/`test:browser`、前端 L1 静态守卫、`WorkflowsIndexPage.test.tsx:274` 跨年缺陷修复、`test:browser` 所需 Chromium 系统库（`libglib2.0-0` 等）环境准备，全部归属前端实现节点与 QA/CI 环境；详见 §4.5，不纳入 `API-SHC-G4`，不得因当前 worker 缺 `libglib-2.0.so.0` 或既有跨年断言导致后端零改动节点失败。
- **基线缺陷修复**：`apps/agent-web/src/graphql/generated/**` 陈旧（`cloud-host.graphql` 漂移）归独立基线修复 PR；`tests/api` 3 项既有失败（`workflow-instance-list`/`workflow-pr-callback`/`workflow-resource-scope`）与 `0afb41f5` 引入的 `servers/agent-api` 生产回归归独立基线修复 PR/后端修复 PR；`WorkflowsIndexPage.test.tsx` 跨年断言归前端实现分支（在 `apps/agent-web/**` 内）。本 spec 后端零改动路径不修复上述基线问题。
- **新增后端 API 集成测试文件**：本需求无新增/修改/删除任何接口、权限、计费、工作流/会话/云容器/工作负载/模型/配置项语义、集合/字段/索引/迁移、Redis/Socket.IO/SSE 事件、错误码或查询语义；不为无变更的接口虚构 `tests/api` 用例文件；不修改既有 `tests/api/**`。
- **后端生产实现与单测**：不修改 `servers/**`、`packages/agent-controller/**`、`contracts/**` 或迁移；既有后端单元测试作为零改动回归，不在本 spec 重新枚举。
- **前端 L4 全栈 E2E**：不新增 E2E spec/用例、不扩大 `@smoke`；纯前端布局/容器宽度/菜单交互/溢出下沉 L2（`frontend-testing-architecture.md` §6 准入红线）。受默认 1280px 视口影响的 8 个既有会话 E2E spec 宽视口基线同步（`session-preview`、`session`、`session-status`、`session-mode-switch`、`session-acp-server`、`session-auth`、`session-archive`、`session-capabilities`）与 `workflow.spec.ts` 回归由实现计划 §3.5/§8.2 D8 负责，本 spec 的 API-SHC-G1 仅允许这 8 个既有 spec 的合法基线 diff 并保持「零新增 E2E spec/用例」负向守卫；其中 `session-capabilities.spec.ts` 仅 `T-E31`/`T-E32` 桌面能力面板流程加宽至 1600×900，`T-E39` 保持 390×844 移动端用例与全部原断言不变。
- **真机/人工验收**：桌面多宽度/抽屉/缩放、移动端 iOS Safari/Android Chrome 返回/全屏评审/安全区/输入区回归由实现计划 §5/§9 的人工验收执行，不属 API 集成测试。
- **环境变量/部署/监控变更**：无新增/修改/删除环境变量、Secret、端口、镜像、K8s/Aspire manifest、依赖或监控规则；不测试变更（无变更可测）。Chromium 系统库补齐属 QA/CI 运行环境前置，不是本需求代码/manifest 变更。

## 2. 环境

### 2.1 编排与执行命令（按节点职责拆分）

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑前确认 Aspire 服务/Mongo/Redis 可用。

```bash
# ===== A) 静态零 diff 守卫（API-SHC-G1/G2；无需服务，后端节点执行，秒级） =====
git fetch origin main
git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated
git diff --stat origin/main -- servers packages/agent-controller deploy aspire tests/api
git diff --stat origin/main -- docs/knowledges/domain
# 期望：以上三条输出为空（零 diff）
git diff --name-only origin/main
# 允许的合法交付路径（完整清单，当前 PR #977 已含 PRD 与提案）：
#   apps/agent-web/**（前端实现、测试、静态守卫；含 WorkflowsIndexPage.test.tsx:274 跨年基线修复）
#   tests/e2e/src/{session-preview,session,session-status,session-mode-switch,session-acp-server,session-auth,session-archive,session-capabilities}.spec.ts
#     （仅桌面流程加宽至 1600×900 基线同步；E2E-SPLIT2 保持 800×700；session-capabilities 仅 T-E31/T-E32 加宽、T-E39 保持 390×844；不得新增 E2E spec/用例/扩大 @smoke、不改其它 spec）
#   tests/e2e/src/workflow.spec.ts（仅回归验证；预期零 diff；如确需紧凑回归断言调整需在 PR 说明且不得新增用例）
#   docs/product/draft/20270101-session-header-container-responsive.md（PRD，本 PR 已提交）
#   docs/engineering/proposals/20270101-feat-session-header-container-responsive.md（技术提案，本 PR 已提交；可选纯文字笔误修正）
#   docs/engineering/plan/20270101-feat-session-header-container-responsive*.md（实现方案与 API spec）
# 负向守卫：若出现 contracts/**、apps/*/src/graphql/generated/**、servers/**、packages/agent-controller/**、
# deploy/**、aspire/**、tests/api/**、docs/knowledges/domain/**、新增 tests/e2e spec、新增 tests/api 文件等路径 diff，判定越界失败

# ===== B) 会话/工作流表面契约守卫（API-SHC-G2；无需服务，后端节点执行） =====
grep -n "worktreeBranch\|authMethods\|cliAttentionActive\|terminalTakeoverActive\|readOnlyReason\|type Session " contracts/agent-session.graphql
grep -n "workflowWorktreeBranch\|resourceUnreleased\|lastNodeStatus\|pendingInteractionSessionIds\|type WorkflowInstance " contracts/workflow.graphql
grep -n "worktreeBranch\|authMethods\|cliAttentionActive\|terminalTakeoverActive" apps/agent-web/src/graphql/queries.ts apps/agent-web/src/graphql/preview.ts 2>/dev/null || true
git diff --exit-code origin/main -- contracts/agent-session.graphql contracts/workflow.graphql apps/agent-web/src/graphql
# 期望：上述既有字段/类型定义仍在且本次分支未修改它们；无新增/删除/改名/改类型；消费端 operation/生成物零 diff
# 基线生成物说明：origin/main 的 contracts/cloud-host.graphql 含 containerKey 但 generated schema.ts/operations.ts 陈旧，
# pnpm --dir apps/agent-web run graphql:check 在 origin/main 即失败（仅既有 cloud-host drift）；
# 本分支不改生成物/契约，过渡期放行条件 = 零 diff + graphql:check 失败签名与 origin/main 基线完全一致（仅既有 cloud-host drift，
# 无本 PR 引入的会话/工作流契约差异）；独立基线修复 PR 合入 main 后恢复 graphql:check 零错误硬门禁。

# ===== C) 后端五子项目零改动回归（API-SHC-G4；后端实现节点门禁） =====
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# ===== D) 既有 tests/api 会话/工作流相关套件串行回归（API-SHC-G3；需 Aspire + Mongo/Redis） =====
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api
# 凭据按 tests/api/AGENTS.md 获取并注入（API_URL/ADMIN_API_URL/CONTROLLER_API_URL/INTERNAL_API_TOKEN/
# MONGODB_URI/REDIS_URL/CREDENTIAL_ENCRYPTION_KEY 等按所跑既有套件需要）
pnpm --dir tests/api test
# 按 tests/api/AGENTS.md「不维护手工用例清单」原则用文件/目录检索选取与本次会话/工作流表面相关的既有套件执行；
# 基线对照隔离：下列 3 项为 origin/main 既有失败（非本 PR 引入、禁止在本 PR 修改 tests/api/servers 修复），
# 须在报告中显式登记基线复现证据与独立修复追踪：
#   1) src/agent-api/workflow-instance-list.test.ts  API-WCLP13：expected 含 workflow_instance_resource_scope（11 项）但正则排除（10 项）
#   2) src/agent-api/workflow-pr-callback.test.ts   T-PR6~T-PR18：单 FakeController maxConcurrentWorkflows=2 且无 heartbeat 导致排队/超时
#   3) src/agent-api/workflow-resource-scope.test.ts 0afb41f5 既有生产回归：SessionService.resolveReadOnlyReason 对 CREATING 工作组成员误判 WORKGROUP_MEMBER_DESTROYED
# 判定：除上述已登记基线失败外，受本次表面消费的既有会话/工作流套件必须 100% 全绿，零本 PR 新增失败/超时/skip/断言放宽。

# ===== E) 前端实现/QA 门禁（非本 API spec、非后端节点门禁；归属前端实现节点与 QA） =====
# 在具备完整前端运行环境（含 Chromium 系统库 libglib2.0-0 等）的 QA/CI/前端环境执行：
# pnpm --dir apps/agent-web run graphql:check   # 基线 cloud-host 生成物陈旧由独立基线 PR 修复；修复前按基线对照，修复后硬绿
# pnpm --dir apps/agent-web run lint
# pnpm --dir apps/agent-web run build
# pnpm --dir apps/agent-web run test:unit       # 前端分支修复 WorkflowsIndexPage.test.tsx:274 跨年断言后全绿
# pnpm --dir apps/agent-web run test:browser    # 需 Chromium 系统依赖（如 libglib2.0-0）；当前 worker 缺 libglib-2.0.so.0，不属后端节点卡点
```

**基线缺陷登记表（`origin/main` 既有，非 Issue #945 引入）**

| # | 基线事实（`origin/main` 已实测） | 归属 / 处理 | 本 spec 口径 |
|---|---|---|---|
| B1 | `contracts/cloud-host.graphql`（L64/193/242/351/386）已含 `containerKey` 等字段，但 `apps/agent-web/src/graphql/generated/{schema,operations}.ts` 缺失；`pnpm --dir apps/agent-web run graphql:check` exit 1 报 stale | **独立基线修复 PR**（在独立 PR 执行 `pnpm --dir apps/agent-web run graphql:codegen` 并提交生成物修复）；本 PR 不修改 | `API-SHC-G1/G2`：本分支 `contracts/**` 与生成物零 diff；过渡期要求 `graphql:check` 失败签名与 `origin/main` 一致（仅既有 `cloud-host` 漂移，无本 PR 引入差异）；基线 PR 合入后硬全绿 |
| B2 | `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx:274` 用 `Date.now() - 5 * 60_000` 却断言 `expect.stringContaining('2026')`，2027 年必败 | **前端实现分支**（`apps/agent-web/**` 合法 diff 内修复为动态年份或完整日期格式断言） | 不属本 API spec/后端节点门禁；由前端实现节点与 QA 在 `test:unit` 验证 |
| B3 | 当前 worker 容器缺 `libglib-2.0.so.0`（及可能的其他 Chromium 系统库），`test:browser` 无法启动 Chromium | **QA/CI/前端环境补齐 Chromium 系统依赖（如 `libglib2.0-0` 等）**；不修改业务代码/后端；后端节点不执行 `test:browser` | 不属本 API spec/后端节点门禁；前端/QA 在具备依赖的环境执行；缺库属环境前置未满足，不得判为 API 回归 |
| B4 | `tests/api/src/agent-api/workflow-instance-list.test.ts` `API-WCLP13`：`expected` 含 `workflow_instance_resource_scope`（11）但正则 `/^workflow_instance_(user|resource)_.*_created_id$/` 排除它（10） | **独立基线修复 PR**；本 PR 不修改 `tests/api/**` | `API-SHC-G3` 登记为基线失败并隔离，不计本 PR 回归 |
| B5 | `tests/api/src/agent-api/workflow-pr-callback.test.ts` `T-PR6~T-PR18`：`beforeAll` 单 `FakeController` 默认 `maxConcurrentWorkflows=2` 且无 heartbeat，前置用例占满槽位后后续排队/超时 | **独立基线修复 PR**（增加并发/心跳/隔离 fixture）；本 PR 不修改 `tests/api/**` | `API-SHC-G3` 登记为基线失败并隔离，不计本 PR 回归 |
| B6 | `tests/api/src/agent-api/workflow-resource-scope.test.ts`：`0afb41f5` 后 `SessionService.resolveReadOnlyReason`（`servers/agent-api/src/services/session.ts:666`）对非 `ACTIVE` 工作组成员返回 `WORKGROUP_MEMBER_DESTROYED`，`WorkgroupService.startMemberSession` 在 `CREATING` 阶段调用 `assertSessionChatWritable`（`workgroup/service.ts:596-619`）被误判只读 | **独立后端基线修复 PR**（修复 `servers/agent-api` 生产代码，不与本需求混入）；本 PR 不修改 `servers/**`/`tests/api/**` | `API-SHC-G3` 登记为基线失败并隔离，不计本 PR 回归 |

- **服务配置**：沿用 default Aspire 配置即可；本需求不新增测试开关、不修改 `agent-api`/`admin-api`/`controller-api`/`cloud-controller` 启动参数，不要求修改 `tests/api` 夹具。
- **测试隔离**：若执行既有 `tests/api` 套件，遵循其既有独立用户/工作区/控制器/会话/工作流夹具隔离与清理约定（各套件自管）；不跨套件共享可变状态；禁止 `db.dropDatabase()`、`syncIndexes` 或删除非本用例数据。
- **不新增测试文件/环境变量**：不创建 `tests/api/src/**/*header*` 或 `*container*` 用例（无后端面）；不新增 env；复用既有测试基础设施与运行纪律。
- **浏览器运行环境前置（QA/CI/前端节点）**：`test:browser`（Vitest Browser Mode / Chromium headless）需在 QA/CI 镜像或本地开发/前端环境安装 Chromium 系统依赖（至少 `libglib2.0-0`；以实际 `pnpm --dir apps/agent-web exec playwright install-deps chromium`/发行版依赖清单为准）；当前后端 worker 容器缺 `libglib-2.0.so.0`，不得在该容器要求后端节点执行或通过 `test:browser`，也不得因此判定 API spec 失败。基础设施补齐 `libglib2.0-0` 等依赖的记录归属 QA/CI 环境准备。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` | 跑既有 `tests/api` 套件时必需 | 既有 `tests/api` 默认值见 `tests/api/AGENTS.md`（`http://localhost:10001/graphql` / `10003/graphql` / `35273`）；以 `aspire describe` 实际端口为准 |
| `INTERNAL_API_TOKEN` | 跑含开户/内部回调既有套件时必需 | 既有前台测试用户开户与内部回调凭据；缺失时既有套件按自身口径显式失败 |
| `MONGODB_URI` / `REDIS_URL` | 跑依赖 DB/Redis 既有套件时必需 | 既有套件直读/直写与清理用；Aspire 自签 TLS 时按既有指引配置（如 `tlsAllowInvalidCertificates=true`） |
| `CREDENTIAL_ENCRYPTION_KEY` / `ADMIN_INITIAL_PASSWORD` / `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` 等 | 按所跑既有套件需要 | 与既有 `tests/api/AGENTS.md` 一致；本需求不新增必需变量 |
| 新增/修改/删除环境变量 | **无** | 静态零 diff 守卫应同时确认无 env 文件/manifest/部署配置变更；`agent-web` 不新增 `VITE_*` |
| Chromium 系统库（非环境变量） | 仅前端/QA 执行 `test:browser` 时需要 | 要求 `libglib2.0-0` 等 Chromium 依赖（当前 worker 缺 `libglib-2.0.so.0`）；由 QA/CI/前端环境补齐，不属后端节点/API spec 门槛 |

## 3. 数据准备（fixtures）

**不适用（无新增数据夹具/无新增数据库集合/字段/索引/迁移）。**

| # | 项 | 说明 |
|---|---|---|
| D1 | 数据库/缓存/队列模型 | 无新增/修改/删除；无迁移脚本；不执行任何迁移/回填/`syncIndexes`；档位/密度/菜单/环境面板均不落库、不写 Redis |
| D2 | 契约与生成物 | `contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**` 零 diff；无 codegen 变更；环境信息新增展示的 `worktreeBranch` 为既有 `Session` 字段，不是新字段；基线 `cloud-host` 生成物陈旧由独立基线 PR 修复，不在本 PR 生成物内修复 |
| D3 | 后端生产代码 | `servers/**`、`packages/agent-controller/**` 零 diff；无 resolver/service/model/middleware/socket/SSE 变更；无新增测试文件；无部署/Aspire/env 变更；`tests/api/**` 零 diff（不修改/不新增既有测试/夹具） |
| D4 | 既有 `tests/api` 回归数据 | 沿用各既有套件自身夹具与独立用户/控制器/工作区/会话/工作流实例构造及清理；本 spec 不新增夹具、不直写任何集合、不要求人工 seed；3 项登记基线失败的夹具/生产缺陷不在本 PR 修复 |
| D5 | 前端本地偏好 | `session-split-mode:<sessionId>`、`zag:workbench-layout:v1` 等 schema/读写语义不变；容器不足时回落仅派生呈现、不写回偏好；档位/环境面板/菜单状态仅内存；本 spec 不测试浏览器存储（由前端 L2 覆盖） |
| D6 | 浏览器运行态 | `LayoutMetrics`（tier/allowHorizontal/density/measured）、`envInfoOpen`、菜单开关、workflow narrow menu 状态仅前端内存运行时，不持久化、不可由 API 观测；本 spec 不测试 |
| D7 | 基线缺陷数据 | 基线缺陷登记见 §2.1 表 B1~B6（`origin/main` 既有，非本需求引入）；不修改 `servers/**`/`tests/api/**`/生成物以消除；`WorkflowsIndexPage.test.tsx:274` 由前端实现分支修正断言 |

> 若实现期发现某既有 `tests/api` 套件需要不存在的前置数据/服务（如真实 harness、GitHub/LLM、K8s），按该套件既有 skip/条件口径处理，不新增 mock 或改生产代码；本需求不扩大 L3 范围。登记基线失败 B4~B6 已按基线对照隔离，不要求本 PR 修改。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**本需求不改变任何 GraphQL/OpenAPI/AsyncAPI/内部接口/事件/错误码/鉴权/多租户/计费/工作流/会话/配置项语义；`contracts/**` 与前端生成物零 diff；后端五子项目生产代码、`deploy/**`/`aspire/**`/`docs/knowledges/domain/**`/`tests/api/**` 零 diff；无新增/修改/删除集合、字段、索引、迁移、环境变量；前端只消费既有响应；不新增 `tests/api` 用例文件；不新增全栈 E2E；不修改既有 `tests/api` 或后端生产代码修复登记基线缺陷；不把前端 `test:unit`/`test:browser` 作为本 API spec/后端节点门禁。**

### 4.1 静态零 diff 与契约守卫（API-SHC-G1）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SHC-G1 | 契约/生成物/后端/部署/领域/`tests/api` 零 diff 守卫与合法 diff 范围（无需 Aspire 服务；后端节点执行） | ① `git fetch origin main`；② 执行 `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated`；③ 执行 `git diff --stat origin/main -- servers packages/agent-controller deploy aspire tests/api`；④ 执行 `git diff --stat origin/main -- docs/knowledges/domain`；⑤ 检查 `git diff --name-only origin/main` 仅包含合法交付路径：`apps/agent-web/**`、受默认 1280px 视口影响的 8 个既有 E2E spec 基线同步（`tests/e2e/src/{session-preview,session,session-status,session-mode-switch,session-acp-server,session-auth,session-archive,session-capabilities}.spec.ts`，其中 `session-capabilities.spec.ts` 仅 `T-E31`/`T-E32` 桌面能力面板流程加宽至 1600×900，`T-E39` 保持 390×844；仅加宽视口/保留原断言）、`tests/e2e/src/workflow.spec.ts`（预期零 diff 回归；若确需紧凑回归断言调整需在 PR 说明且不得新增用例）、`docs/product/draft/20270101-session-header-container-responsive.md`、`docs/engineering/proposals/20270101-feat-session-header-container-responsive.md`（既有方案；可选纯文字笔误修正）、`docs/engineering/plan/20270101-feat-session-header-container-responsive*.md`；⑥ 核对无迁移文件/schema/resolver/service/model/env/镜像/K8s/Aspire manifest 变更、无新增/修改 `tests/api` 文件、无新增 E2E spec 文件；⑦ 记录基线生成物陈旧事实（B1）：本分支未修改 `contracts/**`/生成物，无本 PR 引入的漂移 | ① `contracts/**`、两应用 `src/graphql/generated/**` diff 为空；② `servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**`、`tests/api/**` diff 为空；③ `docs/knowledges/domain/**` diff 为空；④ 无迁移/模型/schema/resolver/service/env/镜像/K8s/Aspire/依赖变更；⑤ allowed 清单之外的任何路径 diff（含新增 E2E spec/用例、新增或修改 `tests/api` 文件、后端/契约/领域/部署变更、扩大 `@smoke`）即判定失败并停止发布；⑥ 合法 PRD/提案/计划文档与 8 个既有 E2E 基线同步 diff（含 `session-capabilities.spec.ts` 的 `T-E31`/`T-E32` 宽视口基线）及前端 `WorkflowsIndexPage.test.tsx:274` 跨年断言修复（在 `apps/agent-web/**` 内）不得导致假红；⑦ 基线 `cloud-host` 生成物陈旧（B1）不在本 PR 修复、不因未修复而将本 PR 判为契约漂移 |

### 4.2 会话/工作流表面契约守卫（API-SHC-G2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SHC-G2 | 标题栏/顶部栏消费的既有会话与工作流 GraphQL 契约未增删改（无需 Aspire 服务；后端节点执行；含基线对照放行条件） | ① 对照 `contracts/agent-session.graphql` 检索既有 `type Session` 及 `title`、`status`、`controllerName`、`acpServerType`、`cwd`、`worktreePath`、`worktreeBranch`、`archived`、`runtimeKind`、`protocolMode`、`terminalTakeoverActive`、`tuiAttachAvailable`、`cliAttentionActive`、`authRequired`、`authMethods`、`readOnlyReason`、`forkedFromSessionId`/`handedOffFromSessionId` 等既有口径；② 对照 `contracts/workflow.graphql` 检索既有 `WorkflowInstance` 名称、节点进度、`lastNodeStatus`、`resourceUnreleased`、`workflowWorktreeBranch`、`workflowWorktreePath`、`controller`/`workingDirectory`、`resourceScope`、`pendingInteractionSessionIds` 等既有字段；③ 对照 `apps/agent-web/src/graphql/{queries,mutations,preview}.ts` 与 `src/graphql/generated/{schema,operations}.ts`；④ `git diff --exit-code origin/main -- contracts/agent-session.graphql contracts/workflow.graphql apps/agent-web/src/graphql` 检查零变化；⑤ 基线对照：已知 `origin/main` 的 `graphql:check` 因 `contracts/cloud-host.graphql`（`containerKey` 等）与 `generated/{schema,operations}.ts` 不同步而 exit 1（B1，归独立基线 PR）；过渡期不要求本 PR 将其改绿，改为记录/对比 `pnpm --dir apps/agent-web run graphql:check` 在本分支与 `origin/main` 的输出，确认失败文件/错误仅限既有 `cloud-host` 漂移且本 PR 未引入新的会话/工作流契约或生成物差异；独立基线修复 PR 合入 `main` 后恢复要求 `graphql:check` 零错误 | ① 上述既有类型/字段/入参/枚举/错误语义定义仍在且未被删除/改名/改类型；② 分支 `git diff` 对 `contracts/agent-session.graphql`、`contracts/workflow.graphql`、`apps/agent-web/src/graphql/**`、`apps/agent-web/src/graphql/generated/**` 均为空；③ 无新增/删除会话或工作流字段、无分屏/认证/终端/评审/Git/应用预览/归档/继续/删除/资源范围/权限参数变更；④ **过渡期放行**：`graphql:check` 失败签名与 `origin/main` 基线完全一致（仅既有 `cloud-host.graphql`/生成物陈旧，无本 PR 引入的契约或生成物差异），且不得在本分支持有 `contracts/**`/生成物 diff、不得手改生成物；**基线修复合入后**：`graphql:check` 必须零错误；⑤ 若出现任何本 PR 新增的契约 diff、生成物 diff、会话/工作流字段缺失或新的 `graphql:check` 错误，判定失败并停止实现 |

### 4.3 既有 `tests/api` 会话/工作流相关套件串行回归（API-SHC-G3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SHC-G3 | 既有会话/工作流相关 `tests/api` 套件串行回归（需 Aspire + Mongo/Redis；基线对照隔离 3 项 `origin/main` 既有失败；按实际文件名检索选取） | ① 确认 `git diff --stat origin/main -- servers packages/agent-controller contracts tests/api` 为空；② `aspire start && aspire wait admin-api agent-api && aspire wait controller-api`；③ 按 `tests/api/AGENTS.md` 获取端口与凭据；④ 执行 `pnpm --dir tests/api test` 或按实际文件名检索运行与本次会话/工作流表面相关的既有套件（如 `agent-api` 下 `session*.test.ts`（含 auth/readonly/queue/capabilities/terminal/archive/handoff/review/preview）、`workflow*.test.ts` 等，以实际文件为准）；⑤ 对失败项与已登记 `origin/main` 基线失败 B4~B6（`workflow-instance-list.test.ts` `API-WCLP13`、`workflow-pr-callback.test.ts` `T-PR6~T-PR18`、`workflow-resource-scope.test.ts` 受 `0afb41f5` 回归影响）逐一对照：仅登记基线失败可按基线隔离，但须记录基线复现命令/错误原文与独立修复 PR 追踪；其余失败一律按本 PR 回归处理；⑥ 确认未与 `tests/e2e` 并行同一套服务；⑦ 记录执行命令、套件列表、通过/跳过数量、失败原文与基线对照结论 | ① 确认 `servers/**`、`packages/agent-controller/**`、`contracts/**`、`tests/api/**` 零 diff（本 PR 不修改后端/契约/既有 API 测试）；② **除登记基线失败 B4~B6 外**，受本次表面消费的既有会话/工作流套件 100% 全绿，零本 PR 新增失败/超时/断言放宽/新增 skip（既有 skip 按原口径显式记录，不新增）；③ 登记基线失败须有基线复现证据（在 `origin/main` 同样失败/错误一致）与独立基线修复追踪，不得用其掩盖新失败，也不得在本 PR 修改 `tests/api/**`/`servers/**` 修复；④ 若独立基线修复 PR 已合入 `main`，对应套件必须全绿且本用例不再适用基线豁免；⑤ 既有会话查询/只读/认证/队列/评审/Git/终端/归档/工作流查询与实例操作资源范围（非登记失败部分）语义无回归；⑥ 串行执行且未与 E2E 并行；⑦ 若出现登记集合之外失败，按 §5 失败判定处理并停止发布 |

### 4.4 后端五子项目零改动回归（API-SHC-G4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SHC-G4 | 后端五子项目零改动单测/构建回归（后端实现节点门禁；**不含前端门禁**） | ① 执行后端五子项目既有单测/构建（按各包实际脚本）：`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 的 `test` 与 `build`；② 核对五子项目生产代码相对 `origin/main` 零 diff；③ 若出现失败，先对照 `origin/main` 同环境复现/记录基线，再按 §5 判定是否本 PR 引入 | ① 后端五子项目既有单测/构建全绿（若存在 `origin/main` 既有基线失败须逐项记录基线证据并归独立基线修复，不修改生产代码迎合；当前已登记的 `0afb41f5` 生产回归位于 `servers/agent-api` 服务集成行为，由 API-SHC-G3 的 `workflow-resource-scope.test.ts` 基线隔离，不要求本 PR 修改 `servers/agent-api`）；② 五子项目生产代码、`deploy/**`/`aspire/**`/环境变量/依赖零 diff；③ 本用例不执行、也不将 `apps/agent-web` 的 `lint`/`build`/`test:unit`/`test:browser` 作为后端节点通过条件（归属见 §4.5） |

### 4.5 前端实现与 QA 门禁归属（非本 API spec 用例 / 非后端节点卡点）

- **执行归属**：`apps/agent-web` 的 `lint`、`build`、`test:unit`、`test:browser`、前端 L1 静态守卫（`container-layout-standards`/`ui-ux-standards`/`viewport-standards`）与前端 E2E 基线回归由**前端实现节点与 QA 阶段**在具备完整前端依赖的环境执行，不在后端零改动节点执行，也不作为 `API-SHC-G1~G4` 的通过条件。
- **`WorkflowsIndexPage.test.tsx:274` 既有跨年缺陷（B2）**：归属前端实现分支（`apps/agent-web/**` 已在合法 diff 清单内）将 `expect.stringContaining('2026')` 改为按 `updatedAt` 动态派生年份或校验完整合法日期格式（如 `expect.stringMatching(/\d{4}年|\d{4}\/\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2}/)` 或直接校验格式化后的 `new Date(updatedAt)` 年/时间格式），同步前端 `test:unit` 全绿；不要求后端节点处理该缺陷。
- **`test:browser` 环境前置（B3）**：在 QA/CI 镜像或前端开发机安装 Chromium 系统依赖（`libglib2.0-0` 等；可执行 `pnpm --dir apps/agent-web exec playwright install-deps chromium` 或发行版包管理器补齐），确认 headless Chromium 可启动后执行 `test:browser`；当前 worker 容器缺 `libglib-2.0.so.0`，该环境缺口不影响后端节点 API-SHC-G1/G2/G3/G4 判定，不得把缺库当作本需求回归，也不得在缺少运行库的 worker 上强行执行前端浏览器测试制造假失败。
- **前端 `graphql:check` 基线（B1）**：`contracts/cloud-host.graphql` 与生成物陈旧归独立基线修复 PR（执行 `pnpm --dir apps/agent-web run graphql:codegen` 并提交生成物修复，或其他等价基线 PR）；该 PR 合入 `main` 前，前端实现/QA 以「契约/生成物零 diff + 与 `origin/main` 同一失败签名」记录基线；合入后前端与 QA 门禁恢复 `graphql:check` 硬全绿。本需求 PR 不修改 `contracts/**` 或生成物。
- **前端门禁最终要求**（由前端实现节点与 QA 完成，见实现计划 §3.5/§5/§7.1）：`lint`、`build`、`test:unit`、`test:browser` 在修复 B2 并满足 B3 环境后全绿；`graphql:check` 在 B1 基线修复 PR 合入后硬全绿（合入前保留基线对照记录）；8 个既有 E2E spec 宽视口基线同步并在具备依赖的环境回归通过。

> 覆盖映射：API-SHC-G1 → 实现计划 §3.1/§3.2/§3.4 与 §8.2 D8/D9/D13；API-SHC-G2 → 实现计划 §3.1 契约守卫、§8.1 F6/F10/F11 与 §8.2 D9；API-SHC-G3 → 实现计划 §3.2 后端回归、§5 L3、§8.1 F12 与 §8.2 D9；API-SHC-G4 → 实现计划 §3.2 后端回归、§5 L3 与 §7.1 后端节点门禁；API-SHC-G1~G4 均不包含前端 `test:unit`/`test:browser`（归属 §4.5、实现计划 §3.5/§5/§7.1/D13）；正文容器档位/菜单/环境/认证/工作流行为验收不在本 spec，见实现计划 §5/§9 checklist。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **本 PR 引入的契约/生成物漂移（API-SHC-G1/G2）**：`contracts/**`、`apps/*/src/graphql/generated/**` 或 `apps/agent-web/src/graphql/**` 出现任何本分支 diff（新增/删除/改名字段、类型、入参、枚举、错误码、事件、文档口径）；既有会话/工作流字段（含 `worktreeBranch`、`authMethods`、`cliAttentionActive`、`terminalTakeoverActive`、`workflowWorktreeBranch`、`resourceUnreleased` 等）缺失或改名；本需求未经上游方案评审擅自新增契约；手改生成物或在本分支为修复基线 `cloud-host` 陈旧而修改 `contracts`/生成物。**基线既有 `graphql:check` 因 B1 失败且本分支零 diff、失败签名与 `origin/main` 一致（仅 cloud-host drift）不判失败；基线修复 PR 合入后仍失败则判失败。**
2. **后端生产/数据/部署/领域/`tests/api` 越界或合法范围外 diff（API-SHC-G1）**：`servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 出现任何 diff；出现生产代码、迁移、模型、schema、resolver、service、镜像、K8s manifest、环境变量或依赖变更（即使测试通过也判定失败——违反零后端/零数据/零领域/零环境变量范围）；新增 `tests/e2e/src/*.spec.ts` 或新增 E2E 用例/扩大 `@smoke`；改动 8 个允许清单之外的既有 spec（含遗漏或禁止修改 `session-capabilities.spec.ts` 的 `T-E31`/`T-E32` 宽视口基线，或改动其 `T-E39` 390×844 用例语义导致死锁/回归）；新增 `tests/api` 文件或修改既有 `tests/api` 修复登记基线缺陷；把本 PR 合法交付路径（PRD、既有技术提案及可选纯文字修正、计划/API spec、8 个既有 E2E 宽视口基线同步——含 `session-capabilities.spec.ts`、workflow 紧凑回归、`apps/agent-web` 前端测试修复如 `WorkflowsIndexPage.test.tsx:274`）误判为越界导致假红。
3. **既有 API 回归红灯（API-SHC-G3）**：除已登记基线失败 B4~B6 外，既有 `tests/api` 会话/工作流相关套件出现新增失败/超时/断言放宽/新增 skip；登记基线失败之外无法与 `origin/main` 基线对照复现一致的失败；试图修改 `tests/api/**`/`servers/**` 修复 B4~B6 或这些修改出现在 PR diff 中；会话查询/只读/认证/队列/评审/Git/终端/归档/工作流实例查询与资源范围（非基线部分）、鉴权与多租户语义回归；未记录登记基线失败的基线复现证据/追踪；或未通过 Aspire 编排/直接使用 Docker 命令/与 `tests/e2e` 并行导致环境型失败未隔离重跑。
4. **后端构建/单测门禁失败（API-SHC-G4）**：后端五子项目 `test`/`build` 出现无法归因于已登记基线且 `origin/main` 同环境不失败的新增失败；或为通过测试修改后端生产代码/契约/`tests/api`、放宽守卫/删除或跳过失败用例。**前端 `test:unit`/`test:browser`/`lint`/`build` 失败不属于 API-SHC-G4 失败**；但若错误地用缺失 `libglib2.0-0` 的 worker 执行 `test:browser` 并将其环境失败归咎于 API/后端节点，或要求后端节点以 `WorkflowsIndexPage.test.tsx` 既有跨年断言为卡点、或试图修改后端/契约/生成物掩盖前端/基线问题，属于执行纪律失败。
5. **测试自身失败**：未使用 `git fetch origin main` 或基线过旧导致 diff 误判；把基线 `cloud-host` 生成物陈旧（B1）或 `tests/api` 3 项既有失败（B4~B6）错判为本 PR 新增漂移/回归；把前端 L1/L2 或 `test:browser` 缺系统库（B3）失败强行归因于 L3/后端节点；将本 spec 误执行为新增/修改后端用例（要求不存在的 `tests/api/src/**header*.test.ts` 或改动既有 `tests/api`）；未记录执行命令/套件/通过数量/基线对照结论；泄漏 token/连接串/敏感信息（含会话标题、工作目录、分支等）；在共享服务上并行 `tests/e2e` 造成假失败；修改后端生产行为/契约/生成物迎合测试；与实现计划范围不一致（如声称新增 API/数据库/环境变量/依赖变更，或把移动端既有终端排除项误改）。

### 5.2 执行纪律

- **零后端/零契约 + 基线对照原则**：本 spec 是回归/守卫型交付物，在现有后端基线上执行；确认 `contracts/**`、生成物、`servers/**`、`packages/**`、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff。**不假定 `origin/main` 全绿**：B1~B6 为已登记既有基线缺陷，其中 B1 由独立基线 PR 修复、B2 由前端实现分支修复、B3 由 QA/CI/前端环境补齐、B4~B6 由独立基线/后端修复 PR 跟进；本 PR 不修改后端/契约/生成物/`tests/api` 消除它们。若出现非登记的新失败或本 PR 引入的漂移，先确认环境/Aspire/夹具，再定位是否真实回归；确认为真实回归则**停止实现与发布，按工作流规则回退上游方案评审（`rejectCurrentNode` 或评审意见流程）**，不得修改后端生产代码、契约、生成物或 `tests/api` 掩盖差异。
- **门禁分工**：后端零改动实现节点只执行 A) 静态零 diff（G1）、B) 表面契约守卫/基线对照（G2）、C) 后端五子项目 test/build（G4）、D) 既有 `tests/api` 基线隔离串行回归（G3）；不执行也不被前端 `lint`/`build`/`test:unit`/`test:browser` 卡住。前端实现节点与 QA 执行 §4.5 与实现计划 §3.5/§5/§7.1 的前端门禁（含 B2 修复、B3 环境补齐、B1 基线修复后 `graphql:check` 硬绿、E2E 回归）。
- **服务编排**：仅允许 Aspire（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo/Redis 可用。
- **静态守卫与回归顺序**：先执行无服务的 API-SHC-G1/G2 零 diff 与契约守卫/基线对照（秒级阻断越界改动与新增漂移），再执行 API-SHC-G4 后端五子项目构建/单测，最后在 Aspire 环境按需串行执行 API-SHC-G3 既有 `tests/api` 相关套件（基线隔离）；任一层出现本 PR 新增失败即停止后续发布步骤并保留失败上下文；登记基线失败记录复现与跟踪但不阻断本 PR 后端节点。
- **不维护手工用例清单**：`tests/api/AGENTS.md` 明确禁止在文档列举具体用例/文件清单；本 spec 如需运行既有套件，按仓库实际文件名与 `tests/api/AGENTS.md` 指引检索选取与本次会话/工作流表面相关的既有套件；§2.1/B4~B6 仅登记已核实的基线失败轨迹，不作为常规套件选择清单。
- **通过标准**：API-SHC-G1 静态零 diff 通过（含 `tests/api/**`/后端/契约/生成物/部署/领域零 diff 与合法 diff 清单）+ API-SHC-G2 会话/工作流表面契约守卫通过（分支零 diff，过渡期 `graphql:check` 失败签名与 `origin/main` 基线一致仅既有 `cloud-host` 漂移；独立基线 PR 合入后硬全绿）+ API-SHC-G4 后端五子项目零改动 `test`/`build` 通过 + API-SHC-G3 除已登记基线失败 B4~B6 外既有会话/工作流相关套件 100% 全绿、零本 PR 新增失败、B4~B6 基线复现与独立修复追踪已记录 + 独立 API spec 文档随实现计划提交到 `feature/20270101-session-header-container-responsive` 分支；不包含前端 `test:unit`/`test:browser` 卡点（由前端实现节点与 QA 按 §4.5 完成）。通过后按实现计划 §7.1 发布 `agent-web` 静态产物。
