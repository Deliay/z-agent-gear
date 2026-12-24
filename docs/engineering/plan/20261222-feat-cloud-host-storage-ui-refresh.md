---
description: 云容器新建/GitHub 设置弹窗与云存储异步状态体验修复（Issue #851）实现方案——从已评审 PRD v1.1 与技术提案 v1.1 拆解 contract / backend / frontend / infra / qa 任务：agent-web 云容器编排返回新建与启动轮询收敛、规格三态与重开重置、云存储瞬态判定与轻量 CLOUD_STORAGES/CLOUD_STORAGE 条件轮询与收敛同步、升级串行调度与控制器配置页中间态刷新、停止确认影响范围防竞态；含精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、零迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist 与独立 API 回归 spec 引用
type: Permanent
tags: [agent-web, 云容器, 云存储, 条件轮询, 弹窗交互, 实现方案]
---

# 云容器新建、GitHub 设置弹窗与云存储异步状态体验修复 - 实现方案

**功能名称**：云容器新建、GitHub 设置弹窗与云存储异步状态体验修复（Issue #851）
**关联提案**：[[../proposals/20261222-feat-cloud-host-storage-ui-refresh.md]]
**关联 PRD**：[[../../product/draft/20261222-cloud-host-storage-ui-refresh.md]]
**关联 Issue**：[Deliay/z-agent-gear#851](https://github.com/Deliay/z-agent-gear/issues/851)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-host-storage-ui-refresh`
**主 PR**：[Deliay/z-agent-gear#872](https://github.com/Deliay/z-agent-gear/pull/872)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：无影响。本次仅修复 `agent-web` 前端弹窗交互、既有 GraphQL 查询的调用时机与表单异常边界；不新增/修改领域概念、术语、限界上下文、聚合、字段、状态机、权限、租户/工作区边界或计费口径，`docs/knowledges/domain/**` 不写入（判定依据见 §4.2 与 PRD §5.2、提案 §1.3 头部）。

> 本计划是 [[../proposals/20261222-feat-cloud-host-storage-ui-refresh.md]]（技术提案 v1.1，已评审通过）与 [[../../product/draft/20261222-cloud-host-storage-ui-refresh.md]]（PRD v1.1）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型与核心流程以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、contract / backend / frontend / infra / qa 子项目任务与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **零后端/零契约结论**：本次不新增/修改任何 GraphQL / OpenAPI / WebSocket / SSE / 内部 REST 契约；`agent-api`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller`、`admin-web` 均**零代码改动**。独立 API 集成测试 spec 以「后端零改动前提下的既有契约回归」形式交付，见 [[20261222-feat-cloud-host-storage-ui-refresh-api-spec.md]]（`API-UIR1~8`，落地于 `tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts` 与 `tests/api/src/agent-api/cloud-host-storage-ui-refresh-support.ts`）。
>
> **审核待确认事项处置（§8.2 D1~D4）**：① 云存储收敛后若 `showDestroyed === true` 调用 `refetchAll()` 一并刷新已销毁列表；② 收敛后单次同步失败保留本地覆盖并提示，后续显式操作/工作区切换清理或更新覆盖，不让陈旧 Context 重新激活轮询；③ 保留「刷新用量」不新增 `ATTACHED` 短窗轮询的边界；④ 文档前缀维持 `feat` 以保持技术提案链接与主 PR 稳定，计划/API spec 同名对齐。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.1 与技术提案 v1.1 拆解为可执行任务，落地以下四组前端修复：

1. **云容器新建与 GitHub 设置编排（agent-web）**：启动失败点击「返回新建」只回到新建表单并保留用户已填内容与外层弹窗；`CLOUD_HOST` 启动查询独立于操作进度轮询，在失败/终态/`RUNNING`/已取得 `operationId`/云容器 `null`/查询错误/`hostId` 变化时立即停止；`hostId` 变化复位停止态与一次性回调；失败后重新提交可正常进入新流程。
2. **云存储异步状态自动收敛（agent-web）**：统一 `isTransientCloudStorage` 纯判定；`CloudStorageSection` 仅在已挂载且展示列表存在瞬态存储时以 4s 条件轮询既有轻量 `CLOUD_STORAGES({ onlyAttachable: false, includeDestroyed: false })`，无瞬态 `skip: true`；`CloudStorageDetailDialog` 仅在打开且详情瞬态时以 4s 条件轮询 `CLOUD_STORAGE`；收敛后保留最新结果、单次同步设置聚合上下文并停止；**`SETTINGS_OVERVIEW` 全程零轮询**；`refreshCloudStorageUsage` 不新增 `ATTACHED` 短窗轮询。
3. **升级与控制器生命周期刷新（agent-web）**：`ControllerConfigPage` 升级结果检查改为串行调度（在途 ≤1）、代际令牌 + 一次性结算 + 独立截止定时器、升级请求返回后做挂载与 `(controllerId, cloudHost.id)` 身份守卫；`GET_CONTROLLERS` 仅在云容器 `STARTING` / `STOPPING` 且未软删时按 3s 条件轮询；`StopCloudHostDialog` 影响范围 `loading` / 主动 `refetch` / 查询错误 / 本地重拉失败期间禁用确认并展示重试，关闭重开代际守卫丢弃过期 `refetch` 结算。
4. **表单异常边界与质量收口（agent-web / qa）**：`useCloudHostProvisioning.start` 创建异常复位 `submitting` 并记录错误后继续抛出；`NewCloudHostDialog` 区分规格加载中/加载失败（可重试）/暂无可用规格，重开弹窗重置 `setupError` 与 `runningHostRef`；补齐 L1 契约零漂移门禁、L2 unit/browser 测试、L3 独立回归 API spec、既有 E2E 回归与上线单。

### 1.2 在范围

- **agent-web 源码**：`lib/cloud-storage.ts`、`hooks/useCloudHostProvisioning.ts`、`components/cloud-host/GithubSetupProgressDialog.tsx`、`components/cloud-host/NewCloudHostDialog.tsx`、`components/cloud-host/StopCloudHostDialog.tsx`、`components/settings/CloudStorageSection.tsx`、`components/settings/CloudStorageDetailDialog.tsx`、`pages/ControllerConfigPage.tsx`、`lib/cloud-host-upgrade-poller.ts`（新增，串行调度器）。
- **agent-web 测试**：上述模块对应 unit 测试、既有 `NewCloudHostDialog.browser.test.tsx` 补充与新增 `CloudStorageSection.browser.test.tsx`（或等价真实 Chromium 用例），以及 `SettingsPage.test.tsx` 对移动端折叠挂载断言的补充。
- **qa / L3 回归**：`tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts` 与 `tests/api/src/agent-api/cloud-host-storage-ui-refresh-support.ts`，用例 `API-UIR1~8`，细则见独立 spec。
- **文档**：本实现计划与独立 API 集成测试 spec；不修改 PRD/提案正文（上游已评审锁定）。
- **测试命令与门禁**：`graphql:check`、`build`（`tsc -b`）、`lint`、`test:unit`、`test:browser`、相关 `tests/api` 串行回归。

### 1.3 不在范围

- **契约与后端**：任何 GraphQL schema / resolver / 字段 / 入参 / 错误码变更；REST / OpenAPI / SSE `/api/user/stream` / WebSocket / Socket.IO / 内部 REST 协议变更；`servers/**` 与 `packages/agent-controller/**` 代码改动（§3.1、§3.2）。
- **前端其它应用**：`apps/admin-web` 零改动（本需求全部落在前台 `agent-web` 设置中心与云容器弹窗，`admin-web` 无对应页面与契约消费）。
- **禁止项**：对 `SETTINGS_OVERVIEW` 开启任何 `pollInterval` 或周期 `refetch`；新增云容器/云存储状态或修改状态机、生命周期、权限/租户/工作区可见性、计费金额与退款口径；为「刷新用量」新增 `ATTACHED` 短窗轮询；新增 SSE 云存储事件通道。
- **页面与视觉**：新增页面、布局重构、视觉样式/文案体系重构、新第三方依赖、新增微字号或硬编码色值。
- **数据与基础设施**：数据库集合/字段/索引变更、迁移脚本、Redis 键/TTL 变更（`SETTINGS_OVERVIEW` 的 GitHub OAuth state 签发仍只在既有显式加载/单次 refetch 时发生）、Aspire/Compose/manifest/部署镜像变更、新增环境变量。
- **L4 全栈 E2E 新增**：纯 UI 交互与异常态按 `frontend-testing-architecture.md` 下沉至 L2；仅运行既有 `cloud-host.spec.ts`、`cloud-storage.spec.ts`、`settings-cloud-host-upgrade.spec.ts`、`settings-controller-config.spec.ts`、`settings-overview.spec.ts` 等回归，不新增 E2E spec。
- **领域模型文档变更**：无领域事实变化，`docs/knowledges/domain/**` 不改；实现期发现代码事实与领域模型不一致时按「代码优先」回写并在 PR 描述说明。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线核对<br/>分支/PR #872 HEAD 224d3c93<br/>graphql:check + build + 现有测试基线<br/>确认零契约/零后端"]
    P1["Phase 1 纯逻辑先红<br/>lib/cloud-storage.ts：isTransientCloudStorage + 4000ms 常量<br/>lib/cloud-host-upgrade-poller.ts：串行调度器<br/>T-UIR-LIB* / T-UIR-POLLER*"]
    P2["Phase 2 云容器编排<br/>useCloudHostProvisioning 失败复位<br/>GithubSetupProgressDialog 返回新建 + host 条件轮询<br/>NewCloudHostDialog 规格三态 + 重开重置<br/>T-UIR-HOOK* / T-UIR-PROG* / T-UIR-NEW*"]
    P3["Phase 3 云存储刷新<br/>CloudStorageSection 瞬态条件轮询 + 收敛覆盖/同步<br/>CloudStorageDetailDialog 条件轮询 + onChanged<br/>T-UIR-STORE* / T-UIR-DETAIL*"]
    P4["Phase 4 控制器与停止确认<br/>ControllerConfigPage 升级串行/身份守卫/GET_CONTROLLERS 中间态<br/>StopCloudHostDialog 影响范围禁用/重试/代际<br/>T-UIR-CTRL* / T-UIR-STOP*"]
    P5["Phase 5 真实浏览器与回归<br/>T-UIR-B1/B2 + 既有 unit/browser 全量<br/>SettingsPage 移动端折叠挂载断言"]
    P6["Phase 6 L3 API 回归与门禁<br/>API-UIR1~8 + graphql:check + lint + build<br/>L4 精选既有 E2E 串行回归"]
    P7["Phase 7 文档与交付<br/>领域模型核对说明 + 上线单检查 + PR/黑板产物"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
```

**关键依赖**：

1. **Phase 0 是硬前置**：核对主 PR #872 HEAD 为 `224d3c93`（PRD/提案 v1.1），`git diff -- contracts/ servers/ packages/ apps/admin-web/` 为空；现有 `agent-web` unit/browser 测试基线通过。若基线不符，先更新本计划 §8.1 再开发。
2. **Phase 1 先行且不直接改 UI**：`isTransientCloudStorage` 是列表、详情、测试的唯一瞬态口径；串行调度器独立于 React 组件，先用 fake timers 锁定「在途 ≤1 / 单次结算 / 超时 / 取消」语义，再由 `ControllerConfigPage` 接线。
3. **Phase 2 的组件依赖**：`GithubSetupProgressDialog` 的返回新建与 `hostPollStopped` 先于 `NewCloudHostDialog` 的父级重置联调；`useCloudHostProvisioning` 失败复位先于 `NewCloudHostDialog` 创建异常恢复断言。
4. **Phase 3 依赖 Phase 1 纯判定**：`CloudStorageSection` 与 `CloudStorageDetailDialog` 不重复实现状态判定；收敛同步需先明确本地覆盖优先级，再接 `refetchSettings`/`refetchAll`。
5. **Phase 4 停止确认独立于存储刷新，但使用相同 generation/关闭守卫模式**；升级调度器（Phase 1）先于页面接线。
6. **Phase 5/6 收口**：L2 browser 用例必须在组件接线后；L3 API 回归可并行编写，但运行需 Aspire 服务且与 `tests/e2e` 串行（禁止共用服务并行）。
7. **发布顺序**：仅 `agent-web` 前端静态产物发布，无后端先后依赖；回滚只需回退静态产物（§7）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新。依据列引用提案章节与 PRD 功能点。

### 3.1 contract

| 文件 | 改动 | 结论与依据 |
|---|---|---|
| `contracts/cloud-host.graphql` | **零改动** | `cloudHost`、`cloudHostSetupOperation`、`cloudHostSpecs`、`cloudHostStopImpact`、`controllers.cloudHost`、`stopCloudHost`、`retryCloudHostSetupOperation`、`upgradeCloudHostAgentGear` 字段/入参/错误码均不变；本次只改变前端调用时机。提案 §3.1；PRD §5.2。 |
| `contracts/cloud-storage.graphql` | **零改动** | `cloudStorages(onlyAttachable, includeDestroyed)`、`cloudStorage(id)`、`archiveCloudStorage` / `restoreCloudStorageToArchive` / `retryCloudStorageArchive` / `refreshCloudStorageUsage` / `destroyCloudStorage` 语义不变；瞬态判定为前端消费既有状态枚举，不新增枚举值。提案 §3.1、§4.2.1。 |
| `contracts/settings.graphql` | **零改动** | `settingsOverview` 15+1 分支不变；仍只在设置页首次加载、显式操作或云存储收敛后单次 `refetch` 求值，**绝不轮询**。提案 §3.1、§3.4；`contracts/settings.graphql` 头部不轮询约定。 |
| `contracts/agent-controller.graphql` | **零改动** | `Controller.cloudHost` / `Controller.agentGearVersion` 字段不变；控制器配置页仅按条件轮询既有 `GET_CONTROLLERS`。提案 §3.1。 |
| `contracts/observability.md` | **零改动** | 不新增服务端日志字段、频道或 span；前端不新增高频日志，禁止 `console.*`（`apps/agent-web/src/lib/logger.ts` 既有唯一出口）。提案 §9.3；`common-rules.md`。 |
| `apps/agent-web/src/graphql/generated/**` | **零改动** | 无契约/operation 变更，不重新生成；仍以 `pnpm --dir apps/agent-web run graphql:check` 作为零漂移门禁。`frontend-testing-architecture.md` §3。 |

**契约影响声明**：本次无任何 API 契约变更（GraphQL / REST / OpenAPI / SSE / WebSocket / 内部 REST）；旧客户端与前端生成物无需适配，无 Breaking Change 风险。

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 既有 resolver 已提供 `cloudHost`（含 `deletedAt`/`failureReason`/`agentGearVersion`）、`cloudHostSetupOperation`、`cloudHostSpecs`、`cloudHostStopImpact`、`cloudStorages`/`cloudStorage`、`controllers.cloudHost`、`settingsOverview` 与全部相关 mutation；前端的条件轮询只是重复调用已有授权查询，无需新 resolver 或字段。提案 §3.1、§3.4。 |
| `servers/admin-api` | **零改动** | 管理后台不参与前台云容器/云存储弹窗交互；本次不触达 `cloudhostspecs` / `cloudworkloads` / `billing` 写权集合。提案 §3.1~§3.2。 |
| `servers/controller-api` | **零改动** | 无新命令、无 WebSocket 协议字段、无心跳/在线状态语义变化。提案 §3.2。 |
| `servers/cloud-controller` | **零改动** | 云存储状态机、归档/复原/用量采集、容器作业均不变；前端只展示既有状态与失败子状态。提案 §3.1、§4.1。 |
| `packages/agent-controller` | **零改动** | 云容器/工作组件升级协议不变；本次不修改 CLI 行为与版本要求。提案 §3.2。 |

> 后端「零改动」的**唯一新增交付物**是 `tests/api` 回归契约（§3.5 与独立 API spec），用于锁定前端新消费面依赖的既有字段/状态/隔离语义；不修改任何 `servers/**` 源码。若实现期发现必须修改后端才能通过 L2/L3 用例，视为超出提案边界：停止实现并回到技术方案评审。

### 3.3 frontend

#### agent-web

**纯逻辑与调度器**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/cloud-storage.ts` | 修改 | 新增 `CLOUD_STORAGE_POLL_INTERVAL_MS = 4000`（3–5s 目标区间内，列表/详情共用）；新增 `isTransientCloudStorage(storage)`：`CREATING`/`ATTACHING`/`DESTROYING` 恒真；`ARCHIVING` 仅 `!hasFailedArchive(storage)` 真（复用既有 `currentArchive?.status === 'FAILED'` 判定）；`RESTORING` 仅 `!hasFailedRestore(storage)` 真；`IDLE`/`ATTACHED`/`ARCHIVED`/`DESTROYED`/`CREATE_FAILED`/空值或缺失为假。纯函数、无 IO；列表与详情不得复制第二套判定。 | 提案 §4.2.1；PRD 功能点 2 |
| `apps/agent-web/src/lib/cloud-host-upgrade-poller.ts` | 新增 | 导出 `createCloudHostUpgradePoller`（或等价工厂）：依赖注入 `fetchHost`、`now`、`setTimeout`/`clearTimeout`、`intervalMs`（默认 `AGENT_GEAR_UPGRADE_POLL_INTERVAL_MS`）、`timeoutMs`（默认 `AGENT_GEAR_UPGRADE_TIMEOUT_MS`）、`onSettled` 回调；`start(startedAt)` 立即执行一次查询、结束后才 `setTimeout(2000)` 排下一次（在途 ≤1）；独立截止定时器 `setTimeout(timeoutMs)` 到期结算超时并使在途结果失效；`cancel()` 清理全部定时器、忽略后续响应；一次性 `settled` 标记保证成功/超时只结算一次；查询异常按可重试处理且仍串行推进。调度器不直接依赖 React/Apollo/toast。 | 提案 §5.3 第 1~2 点；PRD 功能点 3 |
| `apps/agent-web/src/lib/__tests__/cloud-storage.test.ts` | 修改 | 新增 `T-UIR-LIB1/LIB2`：10 个状态全覆盖；`ARCHIVING`+`currentArchive.status='FAILED'` 与 `RESTORING`+`currentRestore.status='FAILED'` 为假；`ARCHIVING` 无归档/SUCCEEDED/`PENDING`/`RUNNING` 为真；`RESTORING` 无复原/`PENDING`/`RUNNING` 为真；`null`/`undefined` 为假；常量位于 `[3000, 5000]` 且等于 `4000`。 | 提案 §4.2.1、§8 |
| `apps/agent-web/src/lib/__tests__/cloud-host-upgrade-poller.test.ts` | 新增 | 新增 `T-UIR-POLLER1~5`：慢查询期间推进多个间隔不产生并发（在途计数始终 ≤1）；`currentVersion === latestVersion` 立即成功且只回调一次；任一为空/不等继续等待且下一次在上一次结束后排；3 分钟截止仅超时结算一次且取消后不结算；取消/丢响应后不再调度或结算；查询失败不终止调度。 | 提案 §5.3、§8 |

**新建云容器与 GitHub 设置编排**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/hooks/useCloudHostProvisioning.ts` | 修改 | `start(input)`：进入时写 `{ hostId: null, operationId: null, submitting: true, error: null }`；用 `try/catch` 包裹 `createCloudHost` 调用：成功且 `created` 存在时写 `{ hostId: created.id, operationId: null, submitting: false, error: null }`；`created` 为空或 mutation 抛错时在 `catch` 写 `{ hostId: null, operationId: null, submitting: false, error: 错误文案 }` 后**继续抛出**，保留 `NewCloudHostDialog.handleCreateError` 既有错误映射、报价与存储列表刷新契约；`beginProjectSetup`/`reset` 语义不变。 | 提案 §5.4 第 1 点；PRD 功能点 4 |
| `apps/agent-web/src/hooks/useCloudHostProvisioning.test.tsx` | 修改 | 新增 `T-UIR-HOOK1/HOOK2`：`createCloudHost` reject 后状态 `submitting=false`、`error` 非空且 Promise 仍 reject（调用方收得到异常）；`created` 为空同样复位并抛出；既有成功/报文/`beginProjectSetup`/`reset` 用例零回归。 | 提案 §5.4；§8 |
| `apps/agent-web/src/components/cloud-host/GithubSetupProgressDialog.tsx` | 修改 | ①「返回新建」按钮仅调用 `onStartupFailed?.()`，**不再先调用 `handleClose()`**；关闭行为仍只由关闭按钮/遮罩触发。② 拆分启动阶段与操作阶段轮询：`CLOUD_HOST` 的 `pollInterval` 不再复用操作 `pollStopped`；新增独立 `hostPollStopped` 状态与 `hostId` 变化复位（`useEffect` 依赖 `open/hostId`，重置 `hostPollStopped`、`hostRunningRef` 与启动阶段一次性状态）。③ 启动轮询停止条件齐备：`!open || !hostId`、启动终态（`FAILED`/`STOPPED`/`STOPPING`/`deletedAt` 非空）、`host.status === 'RUNNING'`、`Boolean(operationId)`、云容器查询成功但 `cloudHost === null`（不存在/已删除）、云容器查询错误、`hostId` 变化；停止后 `pollInterval` 置 0。④ 启动失败/云容器不可用时展示明确提示与既有 `onStartupFailed` 返回新建入口；云容器查询错误/返回 null 时停止自动轮询，提供显式重试（调用 `refetch()` 并恢复一次条件轮询，不无限请求），不吞掉原错误；仍只展示可读状态，不展示 token/脚本。⑤ `RUNNING` 时仅按 `hostId` 回调一次 `onHostRunning`，`deletedAt` 优先判失败；⑥ 操作进度轮询（`CLOUD_HOST_SETUP_OPERATION`）既有 `pollStopped`、重试恢复、`onFinished` 与成功刷新/跳转/关闭逻辑保持不变；加载分支保持 `loading && !data`（操作与云容器查询分别兜底），不卸载已展示进度。 | 提案 §4.2.2、§4.2.3、§5.1；PRD 功能点 1 |
| `apps/agent-web/src/components/cloud-host/__tests__/GithubSetupProgressDialog.test.tsx` | 修改 | 回填并新增 `T-UIR-PROG1~7`：① 启动失败点击返回新建仅调用 `onStartupFailed`、**不调用 `onClose`**（更新原断言）；② 启动失败停止 `CLOUD_HOST` `pollInterval=0`；③ `RUNNING`、已传 `operationId`、云容器返回 `null`、云容器查询 `error`、`hostId` 变化后 `pollInterval=0`；④ 查询错误/`null` 展示可读提示与重试，重试后恢复条件轮询；⑤ `hostId` 变化后新主机可再次触发一次 `onHostRunning`；⑥ 操作终态停轮询、重试恢复、成功跳转仅一次；⑦ 关闭/重开清零启动停止态与一次性回调。 | 提案 §5.1、§8；`frontend-testing-architecture.md` |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | 修改 | ① `CLOUD_HOST_SPECS` 解构补 `error: specsError`、`refetch: refetchSpecs`；规格区按「有数据（`specs.length > 0`）优先展示 → `specsLoading && specs.length === 0` 展示正在加载 → `specsError && specs.length === 0` 展示规格加载失败 + 重试按钮（点击 `void refetchSpecs()`）→ 无错误且空列表展示「暂无可用规格，请联系管理员」」顺序渲染；`specsUnavailable` 覆盖加载中（无数据）、错误（无数据）与空列表，确保三者均禁用提交。② 打开弹窗重置副作用（`[open]`）补充 `setSetupError(null)` 与 `runningHostRef.current = null`；保留既有表单字段/编排状态/`setupStartedRef=false`/`provisioning.reset()` 重置。③ `onStartupFailed` 回调仅重置编排：`setupStartedRef.current = false`、`setSetupError(null)`、`runningHostRef.current = null`、`provisioning.reset()`，**不清空表单字段、不调用 `onClose`**；`onRetrySetup` 仍从 `runningHostRef.current` 重试。④ 提交异常继续由 `handleCreateError` 展示错误并复位按钮（组件 `submitting` 已有 `finally` 复位，Hook 修复补齐内部状态）；不改变既有错误映射与报价/存储刷新。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx` | 修改 | 回填并新增 `T-UIR-NEW1~5`：① 规格查询 `error`（无数据）展示加载失败与重试、**不展示「暂无可用规格」**、禁用创建；更新原 `T-SPEC5` 断言；② 点击重试调用 `refetch` 后展示规格并允许创建；③ 规格 `loading`（无数据）展示加载中且禁用创建；④ 重新打开弹窗清空 `setupError` 与 `runningHostRef`（mock 进度弹窗触发 `onStartupFailed`/`onRetrySetup`/重开前后断言）；⑤ 启动失败返回新建保留名称/规格/Harness/GitHub 选择并回到表单，不调用 `onClose`；重新提交进入新进度流程。 | 提案 §5.4、§8 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.browser.test.tsx` | 修改 | 新增 `T-UIR-B1`：`CLOUD_HOST_SPECS` 失败态在 `MOBILE_NARROW` 视口展示加载失败与重试按钮且无横向溢出（`expectNoHorizontalOverflow`）；点击重试后规格列表可见。既有 `T-NCH-B1/B2` 零回归。 | `frontend-testing-architecture.md` §4、§6 |

**云存储条件刷新**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/settings/CloudStorageSection.tsx` | 修改 | ① 保留 `useSettingsOverview()` 作为首屏/聚合上下文来源，**不对其设置任何 `pollInterval`**；保留既有 `destroyedQuery`（`CLOUD_STORAGES includeDestroyed: true`，仅 `showDestroyed` 时启用）。② 新增主列表轻量条件查询 `storagesQuery = useQuery(CLOUD_STORAGES, { variables: { onlyAttachable: false, includeDestroyed: false }, skip: !hasTransientForPolling, pollInterval: CLOUD_STORAGE_POLL_INTERVAL_MS, fetchPolicy: 'cache-and-network' })`；`hasTransientForPolling` 基于当前展示列表（本地覆盖优先，否则最新查询数据优先，否则 Context 快照）任一条 `isTransientCloudStorage(storage)`；组件卸载（含移动端折叠/离开分类）时查询随组件卸载自动停止，不产生额外请求。③ 展示优先级：本地收敛覆盖 > `storagesQuery` 最新成功结果 > Context `settingsData.cloudStorages`；后台轮询错误且已有数据时保留当前列表与错误/重试反馈，不替换为空态/加载态；加载分支保持 `loading && !data`；仅无任何数据时才展示既有加载/错误分支。④ 收敛处理：当上一轮存在瞬态而最新列表无瞬态时，将最后一次成功结果保存为本地展示覆盖，停止条件轮询（`skip: true` 使 `pollInterval` 失效），并单次同步：若 `showDestroyed === true` 调用 `refetchAll()`（同时刷新已销毁列表），否则调用 `refetchSettings()`；同步成功（且无更新覆盖）后清除本地覆盖并回到 Context 数据；同步失败保留本地覆盖并展示轻量错误/重试提示，**不得因 Context 仍旧快照而重新激活轮询或回退旧状态**；后续显式操作（归档/复原/销毁/fork/创建/刷新/`refetchAll`）同时更新/清理覆盖。⑤ 工作区切换守卫：通过 `useWorkspaceAccess()` 读取 `workspace?.id`，变化时清空本地覆盖与同步错误，避免旧工作区收敛覆盖滞留；组件挂载期间不因覆盖清理而重复请求。⑥ 保留既有操作后 `refetchAll()` 即时反馈、`onChanged` 详情回调、已销毁折叠区展示与所有按钮口径不变。 | 提案 §4.2.2、§5.2；PRD 功能点 2；审核待确认事项 #2 |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageSection.test.tsx` | 修改 | 重构 `mockStorages` 区分 `CLOUD_STORAGES` 的 `onlyAttachable/includeDestroyed` 变量与 `skip`/`pollInterval`；新增 `T-UIR-STORE1~8`：① 无瞬态时主查询 `skip: true`（`pollInterval` 不生效）且列表来自 Context；② 存在 `CREATING`/`ATTACHING`/`ARCHIVING`（未失败）/`RESTORING`（未失败）/`DESTROYING` 时查询激活且 `pollInterval=4000`；③ 归档失败/复原失败不激活轮询；④ 轮询返回最新状态后按钮/失败原因更新且不出现内容清空（`loading && !data` 保留内容）；⑤ 收敛为无瞬态时仅触发一次 `refetchSettings`（`showDestroyed=false`）、保留收敛结果不回退旧 Context；⑥ `showDestroyed=true` 时收敛触发 `refetchAll`（主查询与已销毁查询均刷新）；⑦ `refetchSettings` 失败时保留覆盖、显示错误/重试且不重新激活轮询，后续显式操作/工作区切换清理覆盖；⑧ 后台轮询错误保留现有列表；既有 `T-WEB1/2/4/6` 与 `T-WEB7` 零回归。 | 提案 §5.2、§8；审核待确认事项 #2 |
| `apps/agent-web/src/components/settings/CloudStorageDetailDialog.tsx` | 修改 | ① `CLOUD_STORAGE` 查询新增条件 `pollInterval`：仅 `open && storageId && isTransientCloudStorage(storage)` 时为 `CLOUD_STORAGE_POLL_INTERVAL_MS`（4000），否则 0；收敛、关闭、切换 `storageId`、卸载自动停止；`loading && !data` 判定不变，后台轮询保留内容、不闪烁。② 记录上一次瞬态→稳定转换：仅当上一快照为瞬态、新快照非瞬态且弹窗仍打开时调用一次 `onChanged?.()`（幂等单次，切换 `storageId`/关闭时重置）；列表侧自身条件轮询或详情操作后回调不作重复刷屏。③ 既有归档/复原/重试/刷新用量/销毁即时 `refetch()` 与 `onChanged` 保留；「刷新用量」不新增 `ATTACHED` 轮询。 | 提案 §4.2.2、§5.2 第 4/7 点；PRD 功能点 2 |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageDetailDialog.test.tsx` | 修改 | 新增 `T-UIR-DETAIL1~5`：① 瞬态详情 `pollInterval=4000`，稳定/`open=false`/`storageId` 变化为 0；② 后台轮询期间已有内容不卸载且状态/操作按钮随数据更新；③ 瞬态→稳定仅调用一次 `onChanged`，后续 rerender 不重复；④ 关闭/切换 `storageId` 清理转换记录与轮询；⑤ 轮询错误保留已有内容；既有 `T-WEB2/4/6/7` 零回归。 | 提案 §5.2、§8 |

**控制器配置页与停止确认**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/pages/ControllerConfigPage.tsx` | 修改 | ① `CloudHostPanel` 升级检查改用 `createCloudHostUpgradePoller`（移除 `setInterval` 与直接并发 `tick`）：`clearUpgradeTimer` 替换为 `poller.cancel()`；发起 `upgradeCloudHostAgentGear` 前记录 `controllerId`、`cloudHost.id` 与递增 `generation` 快照；mutation 返回后校验 `mounted.current` 且当前 `(controllerId, cloudHost.id, generation)` 未变才 `start` 轮询与写状态/提示；否则直接丢弃不启动旧云容器检查。② 成功/超时通过调度器 `onSettled` 仅结算一次：成功 `setUpgrading(false)` + `toast.success` + `onUpgraded?.()`；超时 `toast.error(AGENT_GEAR_UPGRADE_TIMEOUT_MESSAGE)`；mutation 失败保持既有错误映射与按钮复位；组件卸载、`controllerId`/`cloudHost.id` 变化或重新升级时递增代际并取消旧调度/复位 `upgrading`。③ `GET_CONTROLLERS` 条件轮询：`pollInterval = controller?.type === 'cloud' && cloudHost && !cloudHost.deletedAt && (cloudHost.status === 'STARTING' || cloudHost.status === 'STOPPING') ? 3000 : 0`；`GET_CONTROLLERS` 查询 options 动态携带 `pollInterval`，云容器进入稳定状态（`RUNNING`/`STOPPED`/`FAILED`）或切换控制器/卸载后自动归 0；保留 `loading && !data`（页面现有 loading 判定）与既有 `refreshHostData` 主动刷新。④ 保持既有停止/删除/升级按钮门禁、云存储摘要与页签行为不变。 | 提案 §4.2.2、§4.2.4、§5.3 第 1~4 点；PRD 功能点 3 |
| `apps/agent-web/src/pages/__tests__/ControllerConfigPage.test.tsx` | 修改 | 扩展 `mockUseQuery` 记录 `GET_CONTROLLERS` options；新增 `T-UIR-CTRL1~7`：① 慢查询下推进多个 2s 不并发（`mockClientQuery` 在途 ≤1）；② 版本收敛 `toast.success` 仅一次、再次返回不重复；③ 3 分钟超时仅 `toast.error` 一次并停止；④ 升级 mutation 返回前卸载/切换 `controllerId`/切换 `cloudHost.id` 不启动查询、不提示、不写旧状态；⑤ `controllerId`/`cloudHost.id` 变化或卸载清理调度；⑥ 云容器 `STARTING`/`STOPPING` 且未软删时 `GET_CONTROLLERS` `pollInterval=3000`，`RUNNING`/`STOPPED`/`FAILED`/已软删/本地控制器为 0；⑦ 状态更新为稳定后条件自动失效且刷新数据可见；既有 `T-UPG-W1~W5` 回归。 | 提案 §5.3、§8 |
| `apps/agent-web/src/components/cloud-host/StopCloudHostDialog.tsx` | 修改 | ① 新增本地状态 `impactRefreshing`、`impactRefreshError` 与 `generationRef`（递增代际）；打开/`cloudHost.id` 变化时重置本地刷新/错误状态并提升代际；关闭时清理状态并提升代际；卸载后异步结果不再写状态。② 统一主动重拉封装（覆盖自动停止返回空值/抛错后的 `refetch()` 与错误态点击重试）：进入前 `setImpactRefreshing(true)`/清错误，`try { const result = await refetch(); ... } catch { setImpactRefreshError(错误) } finally { 代际校验后 setImpactRefreshing(false) }`；仅当仍打开且闭包代际等于当前代际时才写状态/错误；成功时清空查询错误与本地错误并按最新 `activeSessionCount` 计算 `force`。③ 禁用条件完整：确认按钮 `disabled={stopping || loading || impactRefreshing || Boolean(impactError || impactRefreshError)}`；`loading` 期间保持既有加载提示、不展示可提交入口；影响范围查询错误或本地重拉错误时展示可读错误 + 重试按钮，禁用确认，不回落旧 `activeSessionCount` 提交 `force=false`；重试按钮触发受控重拉而非裸 `void refetch()`。④ 底部确认仅在有最新影响范围且无上述禁用条件时点击提交，按当前 `hasActiveSessions` 传 `force`；自动停止 effect 受 `open`、`loading`、`impactRefreshing`、`impactRefreshError`、代际约束，避免刷新中/失败态再次自动停止。⑤ 既有挂载存储归档勾选、`archiveStorage` 下发、错误映射与 `onStopped` 回调保持。 | 提案 §4.2.4、§5.3 第 5 点；PRD 功能点 4；审核结论 |
| `apps/agent-web/src/components/cloud-host/__tests__/StopCloudHostDialog.test.tsx` | 修改 | 更新既有 `D-8`/`R2-12/R2-22` 中对 `refetch` 后按钮立即启用的旧断言；新增 `T-UIR-STOP1~8`：① 首次 `loading` 确认禁用且无提交入口；② 自动停止返回空值/抛错触发重拉期间 `impactRefreshing=true` 确认禁用；③ 重拉 promise pending 期间禁止重复点击/提交；④ 重拉 reject 展示本地错误 + 重试并保持禁用、不调用 `stopCloudHost`；⑤ 点击重试成功后清错误、按最新 `activeSessionCount` 启用并按最新值提交 `force`；⑥ 关闭后重开提升代际，旧 `refetch` 结算不写入新弹窗；⑦ 重新打开 `cloudHost.id` 变化重置刷新/错误状态；⑧ 查询 `impactError` 期间禁用并展示重试，成功刷新后恢复；既有 `T-CH-STOP`/`T-AW*`/`T-WEB1` 用例回归。 | 提案 §5.3、§8 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台 `agent-web` 设置中心与云容器相关弹窗；`admin-web` 不加载 `contracts/cloud-host.graphql` 与 `contracts/cloud-storage.graphql` 的前台视图，也无云容器新建/云存储列表页面。提案 §7；PRD §3.4。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无新增迁移、无集合字段/索引变更、无 Redis 键/TTL 变更**（§6）。 |
| 契约/代码生成 | 无契约变更；`graphql:check` 仅作零漂移门禁，不重新生成。 |
| 依赖 | 无新增 npm 依赖；复用现有 React 19、Apollo Client v4、sonner、Vitest、React Testing Library、既有 UI 组件与 `lib/logger.ts`。 |
| 构建产物 | 仅 `apps/agent-web` 静态产物变化；无 `manualChunks`/路由/依赖图结构性变更；`apps/admin-web` 与后端产物不变。 |
| Aspire / 部署产物 | `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` 零变更；无新端口/新服务/新频道。 |
| 日志与可观测性 | 不新增服务端日志/span；前端不新增高频日志、不使用 `console.*`、不打印 token/凭据；轮询失败仅通过既有 UI 错误/重试反馈，遵循 `apps/agent-web/AGENTS.md` 与 `common-rules.md`。 |
| 环境变量 | **无新增/无变更**；不引入部署期开关（§7.4）。 |
| 发布顺序 | 仅 `agent-web` 单端发布，无后端先后依赖；后发后兼容。 |
| 回滚 | 回滚 `agent-web` 上一版本静态产物即可；无数据/迁移/后端回滚（§7.2）。 |

### 3.5 qa（测试与文档）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/__tests__/cloud-storage.test.ts` | 修改 | `T-UIR-LIB1~2`（瞬态判定与间隔常量），见 §3.3。 | 提案 §4.2.1、§8 |
| `apps/agent-web/src/lib/__tests__/cloud-host-upgrade-poller.test.ts` | 新增 | `T-UIR-POLLER1~5`（串行、单次结算、超时、取消、失败重试），见 §3.3。 | 提案 §5.3 |
| `apps/agent-web/src/hooks/useCloudHostProvisioning.test.tsx` | 修改 | `T-UIR-HOOK1~2`（创建失败复位并继续抛出），见 §3.3。 | 提案 §5.4 |
| `apps/agent-web/src/components/cloud-host/__tests__/GithubSetupProgressDialog.test.tsx` | 修改 | `T-UIR-PROG1~7`（返回新建、host 轮询停止条件与重试），见 §3.3。 | 提案 §5.1 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx` | 修改 | `T-UIR-NEW1~5`（规格三态、重开重置、返回新建保表单），见 §3.3。 | 提案 §5.4 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.browser.test.tsx` | 修改 | `T-UIR-B1`（规格失败态窄视口无溢出 + 重试恢复），见 §3.3。 | `frontend-testing-architecture.md` |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageSection.test.tsx` | 修改 | `T-UIR-STORE1~8`（条件轮询激活/跳过/收敛/同步失败/覆盖清理/折叠不挂载），见 §3.3。 | 提案 §5.2 |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageDetailDialog.test.tsx` | 修改 | `T-UIR-DETAIL1~5`（详情条件轮询、单次 `onChanged`、关闭/切换清理），见 §3.3。 | 提案 §5.2 |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageSection.browser.test.tsx` | 新增 | `T-UIR-B2`：真实 Chromium 下瞬态失败原因/操作按钮在 `MOBILE_NARROW` 视口无横向溢出且 `showDestroyed` 折叠区正常展开；覆盖长文本与窄视口（既有 `break-words`/`grid-cols-1` 口径）。 | `frontend-testing-architecture.md` §4 |
| `apps/agent-web/src/pages/__tests__/ControllerConfigPage.test.tsx` | 修改 | `T-UIR-CTRL1~7`（串行轮询、单次提示、身份守卫、`GET_CONTROLLERS` 条件轮询），见 §3.3。 | 提案 §5.3 |
| `apps/agent-web/src/pages/__tests__/SettingsPage.test.tsx` | 修改 | 新增 `T-UIR-SET1`：移动端 `category=storage` 折叠态不渲染 `CloudStorageSection`（未挂载即不发起任何云存储查询），展开后挂载；`SETTINGS_OVERVIEW` 查询无 `pollInterval` 且带 `controllerId` 时 `skip` 的既有断言保留并增强。 | 提案 §5.2/§9.1；`frontend-testing-architecture.md` |
| `apps/agent-web/src/components/cloud-host/__tests__/StopCloudHostDialog.test.tsx` | 修改 | `T-UIR-STOP1~8`（加载/重拉/失败禁用、重试、代际丢弃、最新 force），见 §3.3。 | 提案 §5.3 |
| `tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts` | 新增 | `API-UIR1~8`，后端零改动前提下的既有契约回归，细则见独立 API spec（§4）。 | 提案 §8；独立 spec |
| `tests/api/src/agent-api/cloud-host-storage-ui-refresh-support.ts` | 新增 | 复用 `cloud-host-list-query-performance-support.ts`（`gql`/`seedController`/`seedCloudHost`/`seedCloudStorage`/`seedSession`/`getDb`/`waitFor` 等）与 `cloud-host-workload.test.ts` 夹具样板；只补充 `seedSetupOperation`/`seedControllerWorkspace`/`seedCloudHostSpec`（若 support 缺少直接 import）与清理 helper。 | 独立 spec §2.3 |
| 既有回归 | 回归 | `apps/agent-web` `test:unit` + `test:browser` 全量；`graphql:check`、`lint`、`build`；`tests/api` 相关既有 `cloud-host.test.ts`、`cloud-storage.test.ts`、`settings-overview.test.ts`、`cloud-host-workload.test.ts`；`tests/e2e` 精选既有 `cloud-host.spec.ts`、`cloud-storage.spec.ts`、`settings-cloud-host-upgrade.spec.ts`、`settings-controller-config.spec.ts`、`settings-overview.spec.ts`（API 与 E2E 禁止并行同一套服务）。 | `common-rules.md` Test Pitfalls |
| 文档/领域模型 | 核对 | 实现期按 §4.2 核对契约与领域模型；无偏差则 PR 描述注明「已核对，领域模型无影响，无回写」。 | `common-rules.md` Domain Model Sync |

> **API 集成测试可独立执行细则**（范围/环境/数据准备/用例清单与断言/失败判定）见独立交付物 [[20261222-feat-cloud-host-storage-ui-refresh-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

遵循 `common-rules.md`「TDD Workflow」：一个可观察行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - **纯逻辑（T-UIR-LIB1~2、T-UIR-POLLER1~5）**：先新增断言 `isTransientCloudStorage` 的 10 状态/失败子状态矩阵与 `CLOUD_STORAGE_POLL_INTERVAL_MS`，以及串行调度器在途并发、单次结算、超时与取消；当前实现不存在，直接红。
  - **Hook（T-UIR-HOOK1~2）**：先给 `useCloudHostProvisioning.start` 写 reject/空结果用例断言 `submitting=false`、`error` 与继续抛出；现有实现停留在 `submitting=true`，红。
  - **弹窗（T-UIR-PROG1~7、T-UIR-NEW1~5）**：先改/加断言——`返回新建` 不调用 `onClose`、启动失败/RUNNING/operationId/null/查询错误/hostId 变化时 `CLOUD_HOST` `pollInterval=0`、规格错误展示重试而非空态、重开重置 `setupError`/`runningHostRef`；当前代码分别命中已知缺陷（F2/F3/F4），红。
  - **云存储（T-UIR-STORE1~8、T-UIR-DETAIL1~5）**：先在测试中捕获 `useQuery` 调用参数，断言无瞬态 `skip:true`、瞬态 `pollInterval=4000`、收敛单次同步与 `showDestroyed` 下 `refetchAll`、同步失败保留覆盖且不重活轮询；当前无主列表 `CLOUD_STORAGES` 条件查询，红。
  - **控制器与停止确认（T-UIR-CTRL1~7、T-UIR-STOP1~8）**：用可控制 Promise/fake timers 先复现慢查询重叠与重复 toast、mutation 返回前卸载/切换仍启动轮询、`GET_CONTROLLERS` 无 `pollInterval`、停止确认在重拉/失败时可提交；当前实现命中 F8/F9，红。
  - **真实浏览器（T-UIR-B1/B2）**：在真实 Chromium + Tailwind v4 中先断言规格失败态/长失败原因在 `MOBILE_NARROW` 无横向溢出与重试恢复；完成后纳入 `test:browser`。
  - **L3 API 回归（API-UIR1~8）**：在**未改后端**前提下先写既有 GraphQL 契约/隔离/列表口径断言（细节见独立 spec）；若需改后端才能通过，视为越界（§3.2 红线）。
- **绿（最小实现）**：按 Phase 1 → 2 → 3 → 4 顺序每次只满足当前测试。先让单个状态判定通过，再补失败子状态；先让启动失败停止轮询与返回新建通过，再补空结果/错误/hostId 复位；先让列表无瞬态 `skip` 通过，再补瞬态轮询与收敛覆盖；先让升级串行与单次结算通过，再补身份守卫与页面接线；先让停止确认 `loading` 禁用通过，再补重拉失败/重试/代际。
- **重构（全绿后）**：
  - 云存储瞬态判定与间隔集中在 `lib/cloud-storage.ts`；列表/详情/测试禁止第二套阈值或 status 集合。
  - 升级调度集中在 `lib/cloud-host-upgrade-poller.ts`；`ControllerConfigPage` 只负责身份代际守卫与 UI 结算，不内嵌定时器竞态逻辑。
  - 停止确认的重拉状态结算集中为组件内受控函数（或可提取的小 helper），所有 `refetch` 入口统一走同一代际校验/错误处理，不再散落 `void refetch()`。
  - 云存储收敛覆盖/同步集中在 `CloudStorageSection` 的单一派生/同步 effect 或 helper，显式操作与工作区切换共享清理入口，避免多处状态漂移。
  - 弹窗错误映射继续复用既有 `getErrorMessage`/`cloudStorageErrorMessage`/`agentGearUpgradeErrorMessage`，不新增服务端错误码或重复映射表。
- **既有测试语义回填（common-rules Test Pitfalls）**：
  - `GithubSetupProgressDialog.test.tsx` 原「点击返回新建 `onClose` 被调用」断言必须改为「仅调用 `onStartupFailed`、不调用 `onClose`」。
  - `NewCloudHostDialog.test.tsx` 原 `T-SPEC5` 期望错误态展示「暂无可用规格，请联系管理员」必须改为「规格加载失败 + 重试」；`T-SPEC4` 空列表仍保留原空态文案。
  - `StopCloudHostDialog.test.tsx` 原 `D-8`/异常路径中 `refetch()` 后「继续停止」立即可用的断言，必须按新语义在 pending 期间断言禁用、resolve 后才启用；同时更新 `mockRefetch` 为可控制 Promise。
  - `CloudStorageSection.test.tsx` 的 `mockStorages` 必须区分 `onlyAttachable`/`includeDestroyed` 与 `skip` 参数，防止新的主列表条件查询命中旧 mock 导致假绿/假红；`CloudStorageDetailDialog.test.tsx` 的 `mockDetail` 需记录 query options 以断言 `pollInterval`。
  - `ControllerConfigPage.test.tsx` 的 `mockUseQuery` 需区分 `GET_CONTROLLERS` 与其他查询并记录 options；`mockMutate` 使用可控制 Promise 才能覆盖「mutation 返回前卸载/切换」。
  - `SettingsPage.test.tsx` 既有 `SETTINGS_OVERVIEW` 仅一次/skip 断言保留，并补 `pollInterval` 不存在断言；移动端折叠用例不改旧语义，只追加云存储分类断言。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划不新增/修改领域概念、聚合、状态机与对外契约。实现期以**代码 > 契约 > 领域模型文档**核对以下 8 条，发现偏差在本分支回写并在 PR 描述列出：

1. **云容器生命周期**：`CloudHostStatus` 仍为 `STARTING/RUNNING/STOPPING/STOPPED/FAILED`；本次仅前端根据既有状态/`deletedAt`/`failureReason` 决定展示与停止轮询，不新增状态或转移。核对 `contracts/cloud-host.graphql`、`servers/agent-api/src/models/cloud-host.ts`、`docs/knowledges/domain/40-云资源与Harness/`。
2. **GitHub 设置操作单**：`CloudHostSetupOperation` 的 `kind`/`status`/`steps`/`sessionId`/`error` 与重试语义不变；前端仅按既有终态停止/恢复轮询。核对 `models/cloud-host-setup-operation.ts`、`services/cloud-host-github-service.ts`。
3. **云存储状态机与失败子状态**：`CREATING/ATTACHING/ARCHIVING/RESTORING/DESTROYING` 与 `currentArchive.status='FAILED'` / `currentRestore.status='FAILED'` 仍为既有服务端事实；`isTransientCloudStorage` 是**前端展示刷新策略**，不改变领域状态机，也不把失败态误记为瞬态。核对 `contracts/cloud-storage.graphql`、`models/cloud-storage.ts`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`。
4. **「刷新用量」边界**：`refreshCloudStorageUsage` 仅 `ATTACHED` 状态触发异步占用采集，不改变云存储状态；不进入瞬态判定、不新增 `ATTACHED` 轮询。核对 `contracts/cloud-storage.graphql` 注释与 `cloud-storage-service`。
5. **设置聚合查询语义**：`SETTINGS_OVERVIEW` 仍为单次聚合，`githubAppUrl` 每次求值签发一次性 OAuth state；本次不改变后端求值语义、不对聚合设置 `pollInterval`，收敛同步仅单次显式 `refetch`。核对 `contracts/settings.graphql` 头部、`14/15/16 分支` 既有测试（`settings-overview.test.ts`）。
6. **云容器升级与中间态**：`agentGearVersion` 四字段与 `upgradeCloudHostAgentGear` 契约、`Controller.cloudHost` 状态投影不变；配置页轮询只是重复读取，不改变升级/停止/删除业务规则。核对 `contracts/cloud-host.graphql`、`contracts/agent-controller.graphql`。
7. **多租户/工作区边界**：所有条件轮询继续经既有 JWT + `x-workspace-id` 上下文；云存储列表来自当前工作区、详情与操作由服务端按归属/工作区校验；前端不扩大可见范围、不缓存跨用户/租户数据；`SettingsPage` 在 `controllerId` 子页继续跳过聚合查询。核对 `docs/knowledges/domain/02-上下文地图.md`、`40-云资源与Harness/00-上下文概览.md`。
8. **无领域文档变更结论**：`docs/knowledges/domain/**` 无 diff；若实现发现代码事实与领域模型不一致（如字段/枚举/状态与文档不符），按代码优先回写修正并说明。PR 描述记录「已核对，无影响」。

## 5. 测试矩阵

> 命名空间 **UIR**（UI Refresh）：`T-UIR-*` 前端 unit（jsdom）、`T-UIR-B*` 真实浏览器、`API-UIR*` L3 后端集成回归、`E2E-UIR*` 既有 E2E 回归（不新增）。当前全仓检索 `UIR` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit（agent-web） | T-UIR-LIB1 | 云存储瞬态判定 | 10 状态枚举；`ARCHIVING`/`RESTORING` 未失败为真、失败为假；空值/缺失为假；`IDLE`/`ATTACHED`/`ARCHIVED`/`DESTROYED`/`CREATE_FAILED` 为假 |
| unit（agent-web） | T-UIR-LIB2 | 轮询间隔常量 | `CLOUD_STORAGE_POLL_INTERVAL_MS === 4000` 且位于 `[3000,5000]`；列表/详情共用 |
| unit（agent-web） | T-UIR-POLLER1~5 | 升级串行调度器 | 慢查询在途 ≤1；版本相等成功仅一次；空版本继续；3 分钟超时仅一次且取消后不结算；查询失败仍串行；`cancel` 清理定时器 |
| unit（agent-web） | T-UIR-HOOK1~2 | 创建异常复位 | `createCloudHost` reject/空结果后 `submitting=false`、`error` 非空、Promise 仍抛出；成功路径报文不变 |
| unit（agent-web） | T-UIR-PROG1~7 | GitHub 进度弹窗 | 返回新建不调用 `onClose`；失败/RUNNING/operationId/null/错误/hostId 变化停止 `CLOUD_HOST` 轮询；查询错误/空结果提示与重试；`hostId` 变化重新可触发 `onHostRunning`；操作终态/重试/成功跳转零回归 |
| unit（agent-web） | T-UIR-NEW1~5 | 新建弹窗边界 | 规格错误显示失败+重试且非空态；加载中禁用；重试恢复；重开重置 `setupError`/`runningHostRef`；返回新建保留表单且不关闭弹窗；错误后按钮恢复 |
| unit（agent-web） | T-UIR-STORE1~8 | 云存储列表刷新 | 无瞬态 `skip:true`；瞬态 5 类激活 `pollInterval=4000`；失败归档/复原不激活；收敛保留最新并单次 `refetchSettings`；`showDestroyed=true` 触发 `refetchAll`；同步失败保留覆盖+错误且不重活轮询；工作区切换/显式操作清理覆盖；后台错误保留内容；折叠/卸载无请求 |
| unit（agent-web） | T-UIR-DETAIL1~5 | 云存储详情刷新 | 瞬态 `pollInterval=4000`、稳定/关闭/切换为 0；轮询不卸载；瞬态→稳定 `onChanged` 仅一次；切换/关闭清理；轮询错误保留内容 |
| unit（agent-web） | T-UIR-CTRL1~7 | 控制器配置页 | 升级慢查询不并发、成功/超时仅一次提示、卸载/切换身份不启动旧检查、定时器清理；`GET_CONTROLLERS` 仅 `STARTING`/`STOPPING` 未软删时 `pollInterval=3000`，稳定/本地为 0 |
| unit（agent-web） | T-UIR-STOP1~8 | 停止确认防竞态 | `loading`/`impactRefreshing`/查询或本地错误期间确认禁用；失败展示错误+重试；重试成功按最新会话数提交 `force`；关闭重开丢弃过期 `refetch`；重开重置状态 |
| unit（agent-web） | T-UIR-SET1 | 设置页不轮询/移动端折叠 | `SETTINGS_OVERVIEW` 无 `pollInterval` 且 `controllerId` 子页 `skip`；移动端云存储折叠态不渲染 `CloudStorageSection`（无查询），展开后挂载 |
| browser（agent-web） | T-UIR-B1 | 规格失败态响应式 | `MOBILE_NARROW` 下规格加载失败/重试无横向溢出；重试后列表可见 |
| browser（agent-web） | T-UIR-B2 | 云存储列表窄视口 | 长失败原因/操作按钮/已销毁折叠区在 `MOBILE_NARROW` 无横向溢出；状态更新后 DOM 正常 |
| API（tests/api） | API-UIR1~8 | 后端契约零漂移回归 | 细则见独立 spec：`cloudHost`/`cloudHostSetupOperation`/`cloudHostSpecs`/`cloudHostStopImpact`/`settingsOverview`/`cloudStorages`/`cloudStorage`/`controllers.cloudHost` 字段、状态、隔离、includeDestroyed/onlyAttachable 语义、错误文案与 introspection |
| E2E（tests/e2e） | E2E-UIR-REG | 既有跨服务黄金路径回归 | 仅运行既有 `cloud-host.spec.ts`、`cloud-storage.spec.ts`、`settings-cloud-host-upgrade.spec.ts`、`settings-controller-config.spec.ts`、`settings-overview.spec.ts`；不新增 E2E，不把纯 UI 异常态上浮 |
| 静态门禁 | L1 | GraphQL 零漂移与构建 | `pnpm --dir apps/agent-web run graphql:check`、`build`、`lint` 零错误；`git diff -- contracts/ servers/ packages/ apps/admin-web/` 为空 |

**命令参考**：

```bash
# 0) 基线
git fetch origin && git checkout feature/20261222-cloud-host-storage-ui-refresh
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 1) 单文件聚焦（按实现阶段）
pnpm --dir apps/agent-web run test:unit -- src/lib/__tests__/cloud-storage.test.ts
pnpm --dir apps/agent-web run test:unit -- src/lib/__tests__/cloud-host-upgrade-poller.test.ts
pnpm --dir apps/agent-web run test:unit -- src/hooks/useCloudHostProvisioning.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/components/cloud-host/__tests__/GithubSetupProgressDialog.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/components/settings/__tests__/CloudStorageSection.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/components/settings/__tests__/CloudStorageDetailDialog.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/pages/__tests__/ControllerConfigPage.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/components/cloud-host/__tests__/StopCloudHostDialog.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/pages/__tests__/SettingsPage.test.tsx
pnpm --dir apps/agent-web run test:browser -- src/components/cloud-host/__tests__/NewCloudHostDialog.browser.test.tsx
pnpm --dir apps/agent-web run test:browser -- src/components/settings/__tests__/CloudStorageSection.browser.test.tsx

# 2) 服务编排与 L3 API 回归（仅 API 测试需要；禁止直接 Docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/cloud-host-storage-ui-refresh.test.ts

# 3) 既有回归参考（串行；不要与 tests/e2e 并行同一套服务）
pnpm --dir tests/api test src/agent-api/cloud-host.test.ts src/agent-api/cloud-storage.test.ts src/agent-api/settings-overview.test.ts src/agent-api/cloud-host-workload.test.ts
# 仅需前端静态产物回归时执行既有 E2E 对应 spec（端口按 aspire describe）
```

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型影响

| 项 | 结论 |
|---|---|
| MongoDB 集合/文档 | **零改动**：不新增/修改 `cloudhosts`、`cloud_host_setup_operations`、`cloudstorages`、`controllers` 等任何集合字段或索引。 |
| 索引 | **零改动**：不新增/删除/重命名索引；无 `syncIndexes` 影响。 |
| 迁移 | **无新增迁移、无迁移编号、无存量回填**；既有迁移不重跑。 |
| Redis / 缓存 | **零改动**：不新增/修改键、频道或 TTL；`SETTINGS_OVERVIEW` 的 `githubAppUrl` OAuth state 签发频率因「不轮询」保持不变。 |
| Apollo Client 缓存 | 字段结构不变；仅条件轮询触发既有查询网络刷新，收敛时保留最新结果并单次回写/同步设置聚合上下文；不新增持久化缓存/本地存储键。 |
| 前端瞬时状态 | 不持久化：`hostPollStopped`、`impactRefreshing`/`impactRefreshError`/generation、`isTransientCloudStorage` 判定、`CloudStorageSection` 本地收敛覆盖、升级串行调度器状态均仅存在于组件/Hook 生命周期内。 |

**前端瞬时状态模型（不持久化，对齐提案 §4.2）**：

| 状态 | 生命周期 | 约束 |
|---|---|---|
| `GithubSetupProgressDialog.hostPollStopped` | `open && hostId` 期间；`hostId`/重开复位 | 失败/终态/`RUNNING`/`operationId`/`null`/错误任一成立置停；不因操作阶段状态误停启动查询 |
| `CloudStorageSection` 收敛覆盖 | 组件挂载 + 当前 `workspace?.id` | 仅收敛阶段保存最新列表；`refetchSettings`/`refetchAll` 成功后清除；显式操作/工作区切换清理；同步失败保留并展示错误，不重新激活轮询 |
| `CloudStorageDetailDialog` 瞬态→稳定转换标记 | 当前 `open && storageId` | 每次打开/切换重置；一次转换只回调一次 `onChanged` |
| 升级调度器 generation/settled/定时器 | `CloudHostPanel` 一次升级周期 | 卸载/身份变化取消并提升代际；成功/超时只结算一次；在途 ≤1 |
| `StopCloudHostDialog` impact 本地状态/generation | 等待影响范围期间；关闭/重开/`cloudHost.id` 变化复位 | `refetch` 结算校验闭包代际；过期结果丢弃；错误态保持确认禁用 |

### 6.2 执行顺序

无数据迁移，故执行顺序为**文档/代码/门禁顺序**：

1. **基线**：确认分支 `feature/20261222-cloud-host-storage-ui-refresh` 与主 PR #872 HEAD，确认 `contracts/`、`servers/`、`packages/`、`apps/admin-web/` 零 diff。
2. **前端代码与测试**：按 §2 Phase 1→4 实现并跑对应 unit 测试；不涉及数据库/Redis 变更。
3. **浏览器测试与静态门禁**：跑 `test:browser`、`graphql:check`、`lint`、`build`；`docs/knowledges/domain` 核对无 diff。
4. **L3 API 回归**：启动 Aspire（不执行任何迁移脚本变更），串行运行 `API-UIR1~8` 与既有相关后端测试。
5. **L4 回归**：仅在需要时串行运行既有 E2E spec（不与 API 并行）。
6. **发布**：仅部署 `agent-web` 静态产物（§7）。

## 7. 上线单

### 7.1 发布步骤

1. **前置检查（PR 合并前）**：`graphql:check`、`build`、`lint`、`test:unit`、`test:browser` 全绿；`git diff -- contracts/ servers/ packages/ apps/admin-web/ docs/knowledges/domain/` 为空；PR 描述记录领域模型「已核对，无影响」与独立 API spec 通过证据。
2. **合并与构建**：PR 合并至 `main` 后按既有 CI/流水线构建 `agent-web` 静态产物；无需构建/发布 `agent-api`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller`、`admin-web`（零改动）。
3. **发布**：仅替换 `agent-web` 静态产物（沿用现有发布流水线/CDN 刷新流程）；无需数据库迁移、无需 Redis/索引维护、无需调整后端副本或重启顺序。
4. **发布后冒烟（只读/现有环境）**：
   - 打开设置中心 → 云存储分类：无瞬态存储时 Network 面板确认无 `cloudStorages` 轮询、`SETTINGS_OVERVIEW` 无周期请求；触发归档/复原后确认 `cloudStorages` 每 4s 刷新并在收敛后停止、无 `SETTINGS_OVERVIEW` 轮询。
   - 新建云容器并勾选 GitHub 项目：模拟/观察启动失败，点击「返回新建」确认外层弹窗与已填字段保留、无持续 `cloudHost` 启动查询；重新提交正常进入进度。
   - 云容器配置页：观察 `STARTING`/`STOPPING` 时 `controllers` 每 3s 刷新，稳定后停止；升级流程成功仅一次提示。
   - 停止云容器弹窗：观察影响范围刷新期间确认按钮禁用；错误路径展示重试，重试成功后按最新会话数确认。
   - 移动端设置中心云存储分类未展开「仍要在此查看」时，确认无云存储请求。
5. **变更记录**：在 PR/发布说明记录本次为纯前端修复、无契约/数据/配置变更。

### 7.2 回滚方案

- **回滚范围**：仅 `agent-web` 静态产物回退到上一版本；无后端版本耦合、无数据模型/缓存回滚、无迁移回滚。
- **触发条件**：发布后出现云容器新建/设置进度、云存储列表/详情、控制器配置页或停止弹窗核心路径回归，或出现异常请求放大/页面不可用。
- **回滚步骤**：沿用现有发布流水线将 `agent-web` 切回上一稳定构建产物并刷新缓存；确认后端与数据库无需操作；执行 §7.1 第 4 步冒烟（缩小范围）确认恢复。
- **回滚安全性**：本次不改变任何持久化结构、状态机或契约；旧版本前端继续消费同一后端查询/mutation 语义，滚动/整批回滚均安全。

### 7.3 监控告警

不新增服务端埋点/契约指标；利用既有请求日志、GraphQL 指标与浏览器错误观测关注以下项：

| 指标/信号 | 预期/阈值 | 告警建议 |
|---|---|---|
| `agent-api` GraphQL `cloudHost` 查询 QPS/请求量 | 仅在启动进度、升级流程活跃期间升高，随进程收敛迅速回落至基线 | 发布后 24h 对比基线；持续高于基线（如 >2× 且无发布/业务增长解释）时告警并检查前端是否残留轮询 |
| `settingsOverview` 查询请求量 / `githubAppUrl` OAuth state 签发量 | 与发布前基线持平（仅首次加载/显式操作/收敛单次同步）；**不应出现周期性尖峰** | 任一周期型上升立即告警（可能导致 Redis state 发放放大） |
| `cloudStorages` / `cloudStorage` 查询 QPS 与 4xx/5xx | 存在瞬态存储时周期性出现，收敛后归零；无大量错误 | 持续不归零或错误率显著上升时告警，定位请求来源与前端版本 |
| `controllers` 查询 QPS | 仅云容器 `STARTING`/`STOPPING` 窗口明显；稳定态低于基线 | 持续稳定态高频请求告警 |
| `cloudHostSetupOperation` / `cloudHostStopImpact` 请求量 | 仅在进度弹窗/停止弹窗打开期间 | 异常放大告警 |
| 前端运行时错误/白屏率 | 不高于基线；无新增未捕获异常 | 发布后观测既有前端监控；`VITE_LOG_LEVEL` 非生产默认静默，不依赖前端日志做告警 |
| 资源与成本 | 无新增实例/Redis 键/索引/存储；`agent-api` CPU/请求量不因轮询明细显著上升 | 发布后观察 24h 常规容量看板 |

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| 新增/修改/删除环境变量 | **无** | 本次不引入任何服务端或前端构建期变量。 |
| `VITE_LOG_LEVEL` | 既有，不变 | 仅诊断时可用于临时开启前端日志；生产默认静默，不加入部署清单。 |
| `SETTINGS_OVERVIEW` OAuth state 相关配置 | 既有，不变 | 不轮询策略保证 `githubAppUrl` state 签发不放大；无需调整 TTL/凭据。 |
| Aspire/Compose/K8s 参数 | 既有，不变 | 无 `Parameters__*`、manifest 或 Secret 变更。 |

### 7.5 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| 误对 `SETTINGS_OVERVIEW` 开启轮询 | 重复执行 16 分支、重复签发 GitHub OAuth state 写 Redis | 测试锁定 `SETTINGS_OVERVIEW` options 无 `pollInterval`；Code Review 红线；收敛仅单次 refetch/覆盖回写 |
| 收敛后 `skip:true` 导致列表回退旧 Context 快照 | 用户看到状态倒退或按钮恢复旧态 | 本地收敛覆盖优先 + 单次同步；同步失败保留覆盖并提示；T-UIR-STORE5/7 覆盖 |
| 移动端折叠时仍轮询 | 无效请求 | `CloudStorageSection` 仅在挂载时拥有条件查询；折叠/离开分类卸载自动停止；T-UIR-SET1 覆盖 |
| 归档/复原失败态被当瞬态 | 无限轮询 | 纯判定显式排除失败子状态并单测锁定；T-UIR-LIB1/T-UIR-STORE3 覆盖 |
| 启动轮询在失败/null/错误/切换 hostId 后泄漏 | 无效请求与状态干扰 | 独立 `hostPollStopped` + 完整停止条件 + `hostId` 复位；T-UIR-PROG1~7 覆盖 |
| 升级慢查询/切换主机导致重复提示 | 重复 toast、过期结果 | 串行调度器 + 代际令牌 + 身份守卫 + 独立截止定时器；T-UIR-POLLER*/CTRL* 覆盖 |
| 停止确认在重拉中/失败时提交旧 `force` | 服务端拒绝/错误停止语义 | 完整禁用条件 + 本地错误/重试 + 关闭重开代际；T-UIR-STOP* 覆盖 |
| 测试自身产生假绿/假红 | 质量门禁失效 | 按 §4.1 回填既有断言与 mock；L1/L2/L3 分层且 API/E2E 串行；不跳过后端零改动红线 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（基线：主 PR #872 HEAD `224d3c93`）

| # | 文件与位置 | 代码事实 | 对本计划的约束 |
|---|---|---|---|
| F1 | `git` 基线 | 分支 `feature/20261222-cloud-host-storage-ui-refresh` 当前 HEAD `224d3c93`；`origin/main` 基线 `2cee0ecb`；PR #872 已存在且 OPEN | 后续提交追加到同一分支/PR，不另开分支；文档/API spec 同 PR |
| F2 | `GithubSetupProgressDialog.tsx:139-144, 341-351` | `CLOUD_HOST` `pollInterval: pollStopped ? 0 : 1500` 复用了操作停止态；「返回新建」先 `handleClose()` 再 `onStartupFailed()` | 必须拆分独立 host 停止态并移除返回新建中的 `handleClose`；更新既有测试期望 |
| F3 | `NewCloudHostDialog.tsx:151-161, 229-247, 440-449, 482-485` | `CLOUD_HOST_SPECS` 只取 `data/loading`；`specsUnavailable = !specsLoading && specs.length === 0`；打开重置未清 `setupError`/`runningHostRef`；返回新建回调未清 `runningHostRef`；错误与空列表同文案 | 增加 `error/refetch` 三态与重试；重置补齐；`specsUnavailable` 覆盖 loading/error/empty；更新 `T-SPEC5` |
| F4 | `useCloudHostProvisioning.ts:66-95` | `start` 无 `catch`：`createCloudHost` 抛错或 `created` 为空时 `submitting` 保持 true、`error` 未写入 | 必须 catch 复位并记录错误后继续抛出 |
| F5 | `CloudStorageSection.tsx:190-216` | 主列表直接取自 `useSettingsOverview().data.cloudStorages`（无 `pollInterval`）；只有 `destroyedQuery` 使用 `CLOUD_STORAGES(includeDestroyed:true)`；无主列表轻量条件查询 | 新增 `CLOUD_STORAGES(onlyAttachable:false, includeDestroyed:false)` 条件查询 + 收敛覆盖/同步；不得对 Context 聚合轮询 |
| F6 | `CloudStorageDetailDialog.tsx:82-89, 136-218` | `CLOUD_STORAGE` 查询无 `pollInterval`；`onChanged` 只在操作后调用，无瞬态收敛回调 | 增加条件轮询与瞬态→稳定单次 `onChanged`，保留操作即时刷新 |
| F7 | `lib/cloud-storage.ts:74-100` | 已有 `hasFailedArchive`/`isArchiveRunning`/`hasFailedRestore`/`isRestoreRunning`，但无统一 `isTransientCloudStorage` 或轮询间隔常量 | 复用既有失败判定实现唯一瞬态纯函数与常量 |
| F8 | `ControllerConfigPage.tsx:90-158, 349` | 升级使用 `setInterval` + 立即 `tick()`（可能重叠），`mounted` 仅防卸载，无代际/身份守卫；`GET_CONTROLLERS` 未传 `pollInterval` | 新增串行调度器、代际/身份守卫与单次结算；`GET_CONTROLLERS` 按 STARTING/STOPPING 条件轮询 |
| F9 | `StopCloudHostDialog.tsx:58-137, 237-251` | 仅 `stopping` 控制确认按钮；自动停止返回空/异常后裸 `void refetch()`；无 `impactRefreshing`/本地错误/代际；关闭仅重置少量 state | 增加本地刷新/错误/代际与完整禁用、受控重试；更新既有 `D-8` 等断言 |
| F10 | `SettingsPage.tsx:101-106, 315-323, 334-359` | `SETTINGS_OVERVIEW` 无 `pollInterval` 且 `controllerId` 时 `skip`；移动端重型分类折叠时 `renderCategory()` 不渲染（`CloudStorageSection` 未挂载） | 保持聚合零轮询；`CloudStorageSection` 以挂载为激活条件天然覆盖移动端折叠；测试补折叠挂载断言 |
| F11 | `SettingsPage` / `contracts/settings.graphql:1-10, 54-56` | `githubAppUrl` 求值签发一次性 OAuth state；契约明确 `settingsOverview` 不轮询；`cloudStorages` 为其中分支（`includeDestroyed:false` 口径） | 严禁轮询聚合；云存储列表收敛同步使用单次显式 `refetch`；API 回归锁定 settings 与直查一致 |
| F12 | `CloudStorageSection.test.tsx:78-94` | `mockStorages` 对所有 `CLOUD_STORAGES` 查询基于 `includeDestroyed` 返回，未区分新增主查询的 `skip` 与 `onlyAttachable` | 重构测试 mock 以真实模拟主查询/已销毁查询/条件 skip，避免假绿 |
| F13 | `CloudStorageDetailDialog.test.tsx:73-86` | `mockDetail` 忽略 query options 直接返回 storage | 记录 options 断言 `pollInterval`；保留既有 `T-WEB*` 断言 |
| F14 | `NewCloudHostDialog.test.tsx:212-223, 670-684` | `specs: null` 模拟错误但既有 `T-SPEC5` 期望「暂无可用规格」；`NewCloudHostDialog` mock 进度弹窗未暴露 `onStartupFailed/onRetrySetup` | 更新 `T-SPEC5`；扩展 mock 以测试返回新建/重开重置；`T-SPEC4` 空态保留 |
| F15 | `GithubSetupProgressDialog.test.tsx:308-332` | 既有测试断言返回新建后 `onClose` 被调用一次 | 必须改写为不调用 `onClose`，并增加各启动轮询停止条件断言 |
| F16 | `StopCloudHostDialog.test.tsx:177-209` | 既有 `D-8`/异常用例断言 `refetch` 后「继续停止」可用，且 `mockRefetch` 立即 resolve | 改为可控制 Promise：pending 期间禁用，resolve 后按最新值启用；新增失败/重试/代际用例 |
| F17 | `ControllerConfigPage.test.tsx:100-130, 781-896` | `mockControllers` 返回不区分 query 类型；升级测试仅覆盖基础成功/超时/失败，无并发/身份守卫/`GET_CONTROLLERS` options | 扩展 mock 记录 `GET_CONTROLLERS` options；补齐串行/身份/条件轮询用例 |
| F18 | `contracts/cloud-host.graphql:136-182, 236-260, 350-400` 与 `cloud-storage.graphql:1-200` | `CloudHost` 含 `failureReason`/`deletedAt`/`agentGearVersion`/`spec`；`CloudHostSetupOperation` 枚举与 `cloudHostStopImpact` 字段稳定；`CloudStorage` 含 `currentArchive`/`currentRestore`/`failureReason`/`destroyedAt`；`cloudStorages` 默认 `onlyAttachable=false, includeDestroyed=false`；`cloudStorage(id)` 可空 | 前端字段消费与 API 回归断言以此为准；不新增字段 |
| F19 | `tests/api/src/agent-api/cloud-host-list-query-performance-support.ts` | 已提供 `gql/gqlRaw/gqlError/waitFor/getDb/oid/seedController/seedCloudHost/seedWorkingDirectory/seedCloudStorage/seedCloudContainer/seedSession/seedCloudHostSpec/readIndexes/uniqueSuffix` 等 helper | API 回归 spec 直接复用，不新增第二套协议 mock |
| F20 | `tests/e2e/src/{cloud-host,cloud-storage,settings-cloud-host-upgrade,settings-controller-config,settings-overview}.spec.ts` | 既有 E2E 覆盖云容器、云存储、升级、控制器配置与设置页黄金路径 | 仅运行既有回归，不新增 E2E；API/E2E 禁止并行 |

### 8.2 计划期裁决

| ID | 问题/上游待确认 | 裁决 | 落点 |
|---|---|---|---|
| D1 | 审核事项 2：列表收敛时已展开「已销毁」折叠区，条目从主列表移到折叠区 | 收敛时若 `showDestroyed === true` 调用 `refetchAll()`（主查询/设置同步 + 已销毁列表一起刷新），否则仅单次 `refetchSettings()`；已销毁列表仍仅由既有 `destroyedQuery` 拉取、不参与轮询。 | `CloudStorageSection.tsx`、`T-UIR-STORE5/6` |
| D2 | 审核事项 2：收敛后单次 `refetchSettings` 失败时本地覆盖滞留与工作区切换 | 同步失败保留最新收敛覆盖并展示错误/重试，不因 Context 旧快照重新激活轮询；在显式操作（归档/复原/销毁/fork/创建/刷新/`refetchAll`）、重试同步成功或 `useWorkspaceAccess().workspace?.id` 变化时清理/更新覆盖。 | `CloudStorageSection.tsx`、`T-UIR-STORE7/8` |
| D3 | 审核待确认 1：「刷新用量」是否新增 `ATTACHED` 短窗轮询 | 维持提案/PRD 边界：`refreshCloudStorageUsage` 不改变云存储状态，不纳入瞬态判定，不新增 `ATTACHED` 轮询；保留即时刷新与手动再次刷新。 | `lib/cloud-storage.ts`、`CloudStorageDetailDialog.tsx`、`T-UIR-LIB1`、`T-UIR-DETAIL1~5` |
| D4 | 审核事项 3：技术提案文件名保留 `feat` 前缀还是改为 `fix` | 保持 `docs/engineering/proposals/20261222-feat-cloud-host-storage-ui-refresh.md` 不改名以维持已有 PRD/Issue/PR 链接稳定；本计划与 API spec 按 `plan/AGENTS.md` 与提案同名规则使用 `20261222-feat-cloud-host-storage-ui-refresh(.md|-api-spec.md)`。 | 本计划、API spec 文件命名 |
| D5 | 启动失败/云容器不存在/查询错误时启动轮询停止与提示口径 | 失败/终态/`deletedAt`/`RUNNING`/`operationId`/`cloudHost===null` 均停止 `CLOUD_HOST` 轮询；`null` 视为不可用并展示明确提示与「返回新建」；查询错误停止自动轮询并展示错误 + 手动重试（`refetch` 同时允许恢复条件轮询）+ 返回新建；均不无限请求。`hostId` 变化与重开立即复位停止态与一次性回调。 | `GithubSetupProgressDialog.tsx`、`T-UIR-PROG1~7` |
| D6 | 规格查询状态优先级与 `specsUnavailable` 口径 | 遵循「有数据优先展示（即使 loading/error 且已有数据）→ 加载中无数据 → 错误无数据展示加载失败+重试 → 无错误空列表展示暂无可用规格」；`specsUnavailable` 覆盖 loading 无数据、error 无数据与空列表。 | `NewCloudHostDialog.tsx`、`T-UIR-NEW1~5` |
| D7 | 升级调度器落点：组件内还是独立模块 | 新增 `apps/agent-web/src/lib/cloud-host-upgrade-poller.ts` 纯调度器（可注入 clock/timers/fetch）供 `ControllerConfigPage` 组合；组件保留挂载/身份/代际守卫与 toast 结算，避免定时器竞态内嵌 JSX 组件。 | §3.3 文件表、`T-UIR-POLLER1~5`、`T-UIR-CTRL1~7` |
| D8 | `GET_CONTROLLERS` 条件轮询判定 | 仅当 `controller?.type === 'cloud'`、`cloudHost` 存在且 `!cloudHost.deletedAt`、状态为 `STARTING` 或 `STOPPING` 时 `pollInterval=3000`；其余（`RUNNING`/`STOPPED`/`FAILED`/本地/无云容器/已软删）为 0；状态更新后条件自动失效。 | `ControllerConfigPage.tsx`、`T-UIR-CTRL6/7` |
| D9 | 停止确认本地错误与 `refetch()` 时序 | 所有主动重拉（自动停止返回空/异常、错误态重试）统一 `try/catch/finally` 管理 `impactRefreshing`/`impactRefreshError`；确认禁用覆盖 `stopping || loading || impactRefreshing || Boolean(impactError || impactRefreshError)`；关闭/重开/切换 `cloudHost.id` 提升代际，异步回调仅在仍打开且代际一致时写状态。 | `StopCloudHostDialog.tsx`、`T-UIR-STOP1~8` |
| D10 | L3 API 回归定位与边界 | 后端零改动；独立 API spec 为新 `tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts` 的 `API-UIR1~8`，仅验证既有查询/mutation 契约与隔离，不新增协议 mock、不复制既有边界测试到 UI 断言；若实现需要改后端则停止并回评审。 | 独立 API spec、§3.2 |
| D11 | L4 E2E 与测试分层 | 不新增 E2E；纯 UI 交互/异常态/窄视口按 `frontend-testing-architecture.md` 落 L2；跨服务回归仅既有 E2E spec；API 与 E2E 不并行同一套服务。 | §3.5、§5 |

## 9. 验收 checklist

### 9.1 功能验收（对照 PRD §3.2）

- [ ] 启动失败时进度弹窗展示失败原因与「返回新建」；点击后新建云容器弹窗保持打开并回到表单，名称/规格/Harness/存储/GitHub 配置保留。
- [ ] 点击「返回新建」后不再获取云容器启动状态；重新提交进入新一轮启动进度并能正常收敛。
- [ ] 云容器进入 `RUNNING` 并开始项目设置后、已取得 `operationId`、云容器不存在/已删除/查询错误时均停止启动轮询并给出明确结束/失败/可重试提示；项目设置终态停止、重试恢复、成功刷新跳转与关闭行为零回归。
- [ ] 云存储列表与详情在 `CREATING`/`ATTACHING`/`ARCHIVING`（未失败）/`RESTORING`（未失败）/`DESTROYING` 时自动按 4s 更新到终态；全部收敛或归档/复原失败等待处理后停止自动刷新；失败项展示失败原因与重试入口，重试进入进行中后恢复刷新。
- [ ] 无瞬态存储、移动端云存储内容未展开、离开分类、关闭详情或离开页面后不发起也不继续自动刷新；列表无瞬态时不产生 `CLOUD_STORAGES` 请求；`SETTINGS_OVERVIEW` 全程零轮询。
- [ ] 详情状态收敛后列表/设置聚合同步刷新且不回退旧状态；自动刷新期间内容不清空、不闪烁；`showDestroyed` 展开时收敛同步包含已销毁列表；同步失败保留覆盖并提示，后续操作/工作区切换清理覆盖。
- [ ] 点击「刷新用量」仍即时刷新且可手动再次刷新，不新增 `ATTACHED` 持续轮询。
- [ ] 升级结果检查串行无并发，成功提示仅一次；超时提示仅一次且离开页面/切换云容器清理；升级请求返回前离开或切换云容器不启动旧检查/不弹过期提示；失败提示与按钮恢复保持。
- [ ] 控制器配置页在云容器 `STARTING`/`STOPPING` 且未软删时自动刷新，进入 `RUNNING`/`STOPPED`/`FAILED` 或本地/已软删后停止；稳定状态不额外刷新。
- [ ] 新建云容器请求异常（`createCloudHost` reject 或返回空）后「创建中」复位、展示错误、按钮恢复并可再次创建。
- [ ] 停止确认在首次 `loading`、影响范围 `refetch()` 中、查询错误或本地重拉失败期间禁用并展示错误/重试；重试成功后按最新活动会话数计算 `force` 提交；关闭重开不残留刷新状态，过期 `refetch` 结果被丢弃。
- [ ] 规格查询区分「加载中」「加载失败（错误 + 重试）」「暂无可用规格」；加载中/失败/空列表均禁止创建；重试成功后恢复规格选择；重开新建弹窗重置 `setupError` 与运行引用，表单初始状态与全新打开一致。

### 9.2 工程验收

- [ ] `pnpm --dir apps/agent-web run graphql:check`、`build`、`lint` 全绿；无新增依赖。
- [ ] `pnpm --dir apps/agent-web run test:unit` 全量通过；§5 的 `T-UIR-*` 全部落地并通过。
- [ ] `pnpm --dir apps/agent-web run test:browser` 全量通过；`T-UIR-B1/B2` 在真实 Chromium 通过。
- [ ] `tests/api` 串行执行 `API-UIR1~8` 通过（后端源码零改动前提）；相关既有 `cloud-host`/`cloud-storage`/`settings-overview`/`cloud-host-workload` 回归通过。
- [ ] 既有 E2E 相关 spec 串行回归通过（不新增 E2E，不与 API 并行）。
- [ ] 无 `console.*`；无 `<12px` 字号、无硬编码色值；加载分支均为 `loading && !data`；`SETTINGS_OVERVIEW` 无 `pollInterval`。
- [ ] `git diff -- contracts/ servers/ packages/ apps/admin-web/ docs/knowledges/domain/` 为空；无新增环境变量、无 Redis/集合/索引/迁移变更。
- [ ] API 集成测试 spec 独立文档已提交，PR #872 已关联本工作流节点，PR 描述包含领域模型核对结论与测试证据。
- [ ] 上线单（§7）已按步骤检查：仅 `agent-web` 静态产物发布、回滚可执行、监控关注项明确、环境变量清单为零变更。

## 10. 相关文档

- PRD：[`docs/product/draft/20261222-cloud-host-storage-ui-refresh.md`](../../product/draft/20261222-cloud-host-storage-ui-refresh.md)（v1.1）
- 技术提案：[`docs/engineering/proposals/20261222-feat-cloud-host-storage-ui-refresh.md`](../proposals/20261222-feat-cloud-host-storage-ui-refresh.md)（v1.1）
- API 集成测试 Spec：[`docs/engineering/plan/20261222-feat-cloud-host-storage-ui-refresh-api-spec.md`](./20261222-feat-cloud-host-storage-ui-refresh-api-spec.md)
- 通用规范：[`docs/engineering/common-rules.md`](../common-rules.md)
- 前端规范：[`docs/engineering/frontend-rules.md`](../frontend-rules.md)
- 前端测试架构：[`docs/engineering/frontend-testing-architecture.md`](../frontend-testing-architecture.md)
- UI/UX 规范：[`docs/engineering/ui-ux-standards.md`](../ui-ux-standards.md)
- 后端规范：[`docs/engineering/backend-rules.md`](../backend-rules.md)
- Plan 规范：[`docs/engineering/plan/AGENTS.md`](./AGENTS.md)
- 契约：[`contracts/cloud-host.graphql`](../../../contracts/cloud-host.graphql)、[`contracts/cloud-storage.graphql`](../../../contracts/cloud-storage.graphql)、[`contracts/settings.graphql`](../../../contracts/settings.graphql)、[`contracts/agent-controller.graphql`](../../../contracts/agent-controller.graphql)
- 领域模型（无变更，核对参考）：[`docs/knowledges/domain/00-领域模型库-索引.md`](../../knowledges/domain/00-领域模型库-索引.md)、[`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- 来源 Issue：[Deliay/z-agent-gear#851](https://github.com/Deliay/z-agent-gear/issues/851)
- 主 PR：[Deliay/z-agent-gear#872](https://github.com/Deliay/z-agent-gear/pull/872)
