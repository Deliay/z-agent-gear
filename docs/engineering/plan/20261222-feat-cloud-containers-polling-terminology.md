---
description: 管理后台容器运行时实例页与工作负载日志弹窗的按需轮询、隐藏标签页暂停、刷新失败提示、终态操作禁用及云容器术语文案与部署资料清理（Issue #852）实现方案——基于已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：admin-web 派生轮询纯函数与可见性 Hook、日志弹窗动态 pollInterval、终态销毁守卫与确认框兜底、刷新失败 toast 去重、Harness 分组标题与 agent-web 云存储说明文案、deploy 注释与构建文档「云电脑」旧称清理、零契约/零后端改动、独立 API 回归 spec、上线单与验收 checklist
type: Permanent
tags: [admin-web, 云容器, 轮询, 交互, 术语, 部署文档, 实现方案]
---

# 云容器管理页轮询优化与术语一致性 - 实现方案

**功能名称**：云容器管理页轮询优化与术语一致性（Issue #852）
**关联提案**：[[../proposals/20261222-feat-cloud-containers-polling-terminology.md]]
**关联 PRD**：[[../../product/draft/20261222-cloud-containers-polling-terminology.md]]
**关联 Issue**：[Deliay/z-agent-gear#852](https://github.com/Deliay/z-agent-gear/issues/852)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-containers-polling-terminology`
**主 PR**：[Deliay/z-agent-gear#870](https://github.com/Deliay/z-agent-gear/pull/870)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：无影响。上游提案已确认并核对 `docs/knowledges/domain/01-通用语言-术语表.md` 与 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`：既有术语「云容器（CloudHost）/ 容器运行时实例（CloudContainer）/ 云存储（CloudStorage）/ Harness」与容器终态集合（`exited`/`destroying`/`failed`，GraphQL 大写 `EXITED`/`DESTROYING`/`FAILED`）均已确立。本计划**不新增或修改领域概念、聚合、字段、状态机、权限、计费与上下文边界**，`docs/knowledges/domain` 无需改动；实现期以代码为准复核，如发现偏差按 `common-rules.md` 的 Domain Model Sync 回写并在 PR 说明。

> 本计划是 [[../proposals/20261222-feat-cloud-containers-polling-terminology.md]]（技术提案 v1.0，已评审通过）与 [[../../product/draft/20261222-cloud-containers-polling-terminology.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261222-feat-cloud-containers-polling-terminology-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下五组改动：

1. **工作负载日志按需轮询（frontend / admin-web）**：`WorkloadLogsDialog` 从固定 `pollInterval: 5000` 改为动态派生——仅当弹窗打开、容器非终态（非 `EXITED`/`FAILED`/`DESTROYING`）、日志存在 `PENDING`/`RUNNING` 且标签页可见时开启 5s 轮询；容器终态、日志全部收敛或日志为空时停止自动轮询；首查仍正常执行，保留手动「刷新」与选中项保持逻辑。父页面从实时刷新的 `containers` 列表按 id 取最新容器状态传入，避免弹窗持有打开时快照导致状态切换后仍轮询。
2. **列表页可见性感知轮询与刷新失败提示（frontend / admin-web）**：`CloudContainersPage` 在 `document.hidden === true` 时将 10s 轮询 `pollInterval` 置 `0` 暂停，切回可见恢复 `10000` 并立即 `refetch()` 一次；首次加载失败（`error && !data`）仍走整页 `QueryError` + 重试；已有缓存数据后刷新失败（`error && data`）保留列表与已打开弹窗，并按 `error.message || '数据刷新失败'` 走 `toast.error`，同一失败消息不重复刷屏、成功刷新后重置节流。
3. **终态容器禁用「强制销毁」（frontend / admin-web）**：`EXITED`/`FAILED`/`DESTROYING` 状态行的「强制销毁」按钮 `disabled`，点击不打开确认框、不提交 `adminDestroyCloudContainer`；确认框打开期间容器经轮询转为终态时同样不提交并关闭；「工作负载日志」入口保持可用；服务端幂等语义与实现零改动。
4. **术语文案统一（frontend / admin-web + agent-web）**：`StartContainerDialog` 的 HARNESS 分组标题改为 `Harness（harness）`（与 `运行环境（standard）` 并列）；`AdminLayout` 菜单保持「容器运行时实例」与「云容器规格」不变（裁决 C1）；`agent-web` 的 `CloudStorageSection` 说明改为明确「停止云容器时可选归档（归档后按半价计费）」；`NewCloudHostDialog` 既有相似文案不在本次范围（裁决 C3）。
5. **部署资料旧称清理与测试/文档收口（infra / qa / docs）**：清理 `deploy/images/worker/entrypoint.sh`、`deploy/images/worker/BUILD.md`、`deploy/images/archiver/BUILD.md`、`deploy/k8s/cloud-controller.yaml` 中全部「云电脑」旧称（仅注释/文档，运行逻辑、配置值、环境变量零变化）；补齐 admin-web/agent-web 单测与 L2 browser 回归、独立 L3 API 契约回归 spec 与上线单；顺手修正上游审核待确认 5 的两处文字笔误。

### 1.2 在范围

- **admin-web 源码与测试**：新增派生轮询纯函数模块、`useDocumentHidden` Hook；改造 `CloudContainersPage`、`WorkloadLogsDialog`、`StartContainerDialog` 文案与相关测试；新增 L2 browser 回归用例。
- **agent-web 源码与测试**：仅 `CloudStorageSection` 说明文案与对应单测断言；其余页面零改动。
- **deploy 资料**：4 个文件中的「云电脑」→「云容器」替换（15 次出现、13 行，仅注释/文档）。
- **文档**：本实现方案与独立 API 集成测试 spec；上游 PRD front matter `description` 笔误、技术提案 §2.2 测试行笔误各 1 处。
- **测试**：admin-web / agent-web 的 L1 `graphql:check` + `build`、L2 unit（新增/更新）与 L2 browser（新增）、L3 新增 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`（`API-CCT1~7`）与既有 `tests/api` 回归；既有后端单测回归。

### 1.3 不在范围

- **对外/内部契约**：`contracts/admin-cloud-container.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/observability.md` 及任何 GraphQL schema / 查询字段 / 枚举 / 错误码 / WebSocket / REST 契约变更；不新增后端接口或订阅。
- **后端业务改动**：`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 生产代码、权限、状态机、计费、Mongo/Redis 模型与索引、迁移、配置；服务端终态幂等语义保持唯一权威。
- **界面布局与交互扩展**：`WorkloadLogsDialog` 记录列表/详情布局、记录选择规则、脚本/参数/输出展示、空态不新增「刷新」按钮（裁决 C2）；不改变云存储归档规则与停止云容器对话框归档勾选行为；不做其他页面轮询/错误提示改造。
- **范围外文案**：`AdminLayout` 菜单保持现状（裁决 C1）；`NewCloudHostDialog.tsx:652` 不修改（裁决 C3）；不批量清理 `servers/`、`packages/` 或历史已归档/已发布文档中的旧称；用户自定义名称不替换。
- **基础设施**：不新增/修改环境变量、Secret、端口、依赖包、Aspire/Compose manifest、镜像运行逻辑；`deploy/` 仅注释/文档变更，无需因此重建 worker/archiver 镜像。
- **测试边界**：不新增后端单测（生产代码零改动）；不新增 L4 E2E 用例（UI 交互已下沉 L2；既有相关 spec 仅按现状回归）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与契约/代码事实锁定<br/>契约零改动核对 + 后端零改动审计 + 记录基线测试断言"]
    P1["Phase 1 纯函数与可见性 Hook（TDD RED→GREEN）<br/>cloud-container-polling.ts + useDocumentHidden.ts + 单测"]
    P2["Phase 2 WorkloadLogsDialog 动态轮询<br/>containerStatus props + 收敛/终态/隐藏派生 + 单测"]
    P3["Phase 3 CloudContainersPage 交互治理<br/>隐藏暂停/恢复补拉 + 刷新失败 toast 去重 + 终态守卫 + 最新状态透传"]
    P4["Phase 4 文案与部署资料清理<br/>Harness 分组标题 + 云存储说明 + deploy 注释/文档 + 文案单测"]
    P5["Phase 5 QA 与文档收口<br/>L2 browser + L3 API-CCT1~7 + 全量回归 + 验收 checklist + PR 关联"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P3
    P3 --> P5
    P4 --> P5
    P1 --> P4
```

- **Phase 0 基线与事实锁定**：核对契约零改动（`contracts/admin-cloud-container.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/observability.md`）、后端五子项目零改动；记录既有 `CloudContainersPage.test.tsx` / `WorkloadLogsDialog.test.tsx` / `StartContainerDialog.test.tsx` / `CloudStorageSection.test.tsx` 现状断言（含需随行为更新的 T-ADM-WEB1 旧标题断言、T-W1 `pollInterval: 10000`、T-FW7b `pollInterval: 5000`）。
- **Phase 1 纯函数与 Hook 先行**：先写 `cloud-container-polling.test.ts`（终态集合、未收敛日志判定、轮询间隔派生、错误文案归一）与 `useDocumentHidden.test.tsx`（初始值、`visibilitychange` 订阅/更新/清理、API 缺失按可见处理），再实现 `lib/cloud-container-polling.ts` 与 `hooks/useDocumentHidden.ts`。
- **Phase 2 日志弹窗**：先在 `WorkloadLogsDialog.test.tsx` 增加失败测试（活跃日志 + 非终态 → 5000；终态/全收敛/空日志/初始无数据 → 0；隐藏 → 0；首查仍执行；手动刷新与选中项保持），再改 `WorkloadLogsDialog.tsx`。
- **Phase 3 页面治理**：先在 `CloudContainersPage.test.tsx` 增加失败测试（隐藏暂停/恢复补拉、toast 去重/成功后重置、初载失败不 toast、终态按钮禁用/不打开确认框/不提交、日志弹窗收到最新容器状态、Harness 分组标题），再改 `CloudContainersPage.tsx` 并移除/更新旧标题断言。
- **Phase 4 文案与部署资料**：先改/断言文案测试（Harness 标题、新云存储说明、旧文案不存在），再改 `StartContainerDialog.tsx` 与 `CloudStorageSection.tsx`；随后按文件替换 `deploy/` 中「云电脑」并做差异审计（仅注释/文档行）。
- **Phase 5 QA 收口**：新增 `CloudContainersPage.browser.test.tsx`（真实浏览器：轮询刷新不卸载输入/焦点、终态按钮禁用）；实现 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`（`API-CCT1~7`，回归性质，预期基线直接通过）；串行执行前端 L1/L2、后端单测回归、L3 API 全量回归；完成验收 checklist。
- **发布顺序（§7.1）**：仅需发布前端 `admin-web` 与 `agent-web` 构建产物；后端服务、镜像与数据库无需发布或迁移；`deploy/` 仅注释/文档变更，不改变部署拓扑与运行行为。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录或既有测试目录；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/admin-cloud-container.graphql` | 零改动 | `CloudContainer`、`CloudContainerControlPlane`、`CloudContainerStatus`（7 态，含 `EXITED`/`DESTROYING`/`FAILED`）、`Query.adminCloudContainers`/`adminCloudContainerControlPlane`、`Mutation.adminStartCloudContainer`/`adminDestroyCloudContainer` 逐字段不变。 | 提案 §3.1；PRD 功能点 1~3 验收 |
| `contracts/admin-cloud-workload.graphql` | 零改动 | `CloudWorkloadLog`、`CloudWorkloadLogStatus`（`PENDING`/`RUNNING`/`SUCCESS`/`FAILED`/`TIMEOUT`）、`Query.adminCloudContainerWorkloadLogs` 不变；日志收敛判定完全在前端派生。 | 提案 §3.1 / §3.2 |
| `contracts/observability.md` | 零改动 | 不新增日志字段字典、脱敏规则、频道或指标契约；浏览器 `visibilitychange` 为客户端 DOM 事件，不产生服务端事件。 | 提案 §3.3 / §3.4 / §6.3 |
| `apps/admin-web/src/graphql/generated/*`、`apps/agent-web/src/graphql/generated/*` | 零改动 | 无 schema/operation 变更，不执行 `graphql:codegen` 产出差异；执行 `graphql:check` 确认生成物与契约一致。 | `frontend-testing-architecture.md` L1 |

**契约影响声明**：本次无任何 API 契约变更（GraphQL / REST / OpenAPI / MCP / WebSocket / Socket.IO / 内部 REST），旧客户端与前端生成物无需适配；无 Breaking Change 风险。

### 3.2 backend（全部为审计确认零改动）

| 子项目 | 改动 | 理由与回归 |
|---|---|---|
| `servers/agent-api` | 零改动 | 不涉及云容器管理页轮询、`CloudContainer` 列表/日志查询或术语；前端仅消费既有 admin GraphQL。回归既有 `test` 与 `build`（按 `package.json` 脚本）。 |
| `servers/admin-api` | 零改动 | `resolvers/cloud-container.ts` 已提供列表/控制面健康/启动/幂等销毁，`resolvers/cloud-workload.ts` 已提供日志查询；控制面离线降级直读 Mongo 与请求级共享 `loadContainers` 耦合逻辑已存在于 `cloud-container.test.ts`，本次不改任何 resolver、权限或错误映射。回归 `pnpm --dir servers/admin-api test`（含 `src/graphql/resolvers/cloud-container.test.ts`、`cloud-workload.test.ts`、`schema.test.ts` 与 `src/**/*.test.ts`）。 |
| `servers/controller-api` | 零改动 | 本需求不涉及控制器接入/本地控制器入口；admin 云容器列表与日志由 admin-api 代理 cloud-controller，不经过 controller-api。 |
| `servers/cloud-controller` | 零改动 | 容器终态集合（`TERMINAL_STATUSES = ['exited','destroying','failed']`）、日志状态枚举与内部 REST 读接口保持单一事实源；无服务端轮询/定时策略改动、无配置项。 |
| `packages/agent-controller` | 零改动 | agent-gear CLI 不涉及管理后台页面轮询或 admin 云容器查询；无版本/协议变更。 |

> 仅测试侧新增 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`（见 §3.5），不修改任何服务端生产代码。

### 3.3 frontend

#### 3.3.1 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/lib/cloud-container-polling.ts` | 新增 | 轮询派生纯函数与常量：`CLOUD_CONTAINERS_POLL_INTERVAL_MS = 10000`；`WORKLOAD_LOGS_POLL_INTERVAL_MS = 5000`；`TERMINAL_CONTAINER_STATUSES`（`EXITED`/`FAILED`/`DESTROYING`）；`isTerminalContainerStatus(status)`；`hasUnsettledWorkloadLogs(logs)`（存在 `PENDING` 或 `RUNNING`）；`deriveContainersPollInterval(hidden)`（`hidden ? 0 : 10000`）；`deriveWorkloadLogsPollInterval({ hidden, containerStatus, logs })`（`hidden \|\| 终态 \|\| 无未收敛记录 ? 0 : 5000`；`containerStatus` 缺省按非终态降级仅看日志收敛；`logs` 缺省/空视为无未收敛记录）；`getRefreshErrorMessage(error)`（`Error.message` 非空原样，否则 `'数据刷新失败'`）。纯函数无 React/DOM 依赖。 | 提案 §2.3 / §3.2；PRD 功能点 1~3 |
| `apps/admin-web/src/hooks/useDocumentHidden.ts` | 新增 | 订阅浏览器标签页可见性：初始 `typeof document !== 'undefined' ? document.hidden : false`（API 缺失/非浏览器按可见 `false`）；`useEffect` 监听 `document` 的 `visibilitychange`，同步 `document.hidden`，清理时 `removeEventListener`；返回 `boolean`（`true` = 隐藏）。 | 提案 §2.3 / §4.2；PRD 非功能兼容性 |
| `apps/admin-web/src/components/cloud-containers/WorkloadLogsDialog.tsx` | 修改 | ① Props 新增 `containerStatus?: CloudContainerStatus`；② 使用 `useDocumentHidden()` 与 `deriveWorkloadLogsPollInterval` 计算 `pollInterval` 传入 `useQuery`（`pollInterval` 为 `0` 禁用自动轮询；`skip: !open \|\| !containerId` 不变；首查仍正常执行）；③ 保留 `loading && !data` 加载分支、错误分支、空态（不新增刷新按钮，裁决 C2）、手动「刷新」按钮与 `selectedId` 保持逻辑；④ 保留既有 `WORKLOAD_LOGS_POLL_INTERVAL_MS` 导出兼容（可从 lib 重导出），无 `console.*`。 | 提案 §3.2 / §5.1；PRD 功能点 1；裁决 C2/C4/C5 |
| `apps/admin-web/src/pages/CloudContainersPage.tsx` | 修改 | ① 引入 `useDocumentHidden()` 与 `deriveContainersPollInterval`：`useQuery` 的 `pollInterval` 动态为 `hidden ? 0 : 10000`；② 用 `useRef` 记录前一 `hidden`，在 `true → false` 时立即调用 `refetch()` 一次补齐最新数据（不引入第二个轮询源）；③ 刷新失败 toast：`useEffect` 中仅当 `error && data` 时按 `getRefreshErrorMessage(error)` 去重提示 `toast.error(message)`（同一消息连续失败只提示一次；`error` 清除/刷新成功后重置上次消息；`error && !data` 保持整页 `QueryError` 且不 toast）；④ 终态守卫：`isTerminalContainerStatus(container.status)` 时「强制销毁」按钮 `disabled`，`onClick` 守卫不打开确认框；`destroying` 确认框打开期间按最新 `containers` 状态检查，若已终态则关闭且不提交；`handleDestroyConfirm` 提交前同样按最新列表状态防护；「工作负载日志」按钮不受影响；⑤ 日志弹窗传入最新容器状态：`logsFor` 保留 id/name，渲染时按 `containers.find(c => c.id === logsFor.id) ?? logsFor` 取实时 `status` 传 `containerStatus`；⑥ 保持 `loading && !data` 零卸载、控制面离线横幅与权限/错误语义不变；`no-console`。 | 提案 §2.3 / §3.2 / §4.2 / §5.1；PRD 功能点 1~3；裁决 C4/C6/C7 |
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx` | 修改 | HARNESS 分组标题由 `容器运行时实例（harness）` 改为 `Harness（harness）`；STANDARD 组 `运行环境（standard）` 不变；不改勾选/参数/计划逻辑与控件文案。 | 提案 §5.1；PRD 功能点 4；裁决 C1 |
| `apps/admin-web/src/components/AdminLayout.tsx` | 零改动 | 菜单已为「容器运行时实例」与「云容器规格」，符合领域术语与提案口径；裁决 C1 明确不改菜单。 | PRD 功能点 4；提案 §1.3；裁决 C1 |
| `apps/admin-web/src/lib/__tests__/cloud-container-polling.test.ts` | 新增 | 单测（T-CCT-HELPER1~6）：终态集合严格为 `EXITED`/`FAILED`/`DESTROYING`；非终态 `CREATING`/`CONNECTING`/`INITIALIZING`/`ONLINE` 为 false；`hasUnsettledWorkloadLogs` 对 `PENDING`/`RUNNING` 为 true，对 `SUCCESS`/`FAILED`/`TIMEOUT`/空数组为 false；容器轮询间隔隐藏 0 / 可见 10000；日志轮询间隔（可见非终态 + `PENDING`/`RUNNING` → 5000；终态/全收敛/空/隐藏/缺省状态无活跃记录 → 0）；`getRefreshErrorMessage` 对 Error/空白/缺省返回正确文案。 | 提案 §8；TDD 切片 1 |
| `apps/admin-web/src/hooks/__tests__/useDocumentHidden.test.tsx` | 新增 | 单测（T-CCT-HOOK1~3）：初始按 `document.hidden` 返回；派发 `visibilitychange` 后随 `document.hidden` 更新；卸载后移除监听不再更新；测试结束恢复 `document.hidden` 原描述符。 | 提案 §4.2；TDD 切片 2 |
| `apps/admin-web/src/components/__tests__/WorkloadLogsDialog.test.tsx` | 修改 | 新增/更新（T-CCT-LOGS1~6）：① 非终态容器 + 日志含 `PENDING`/`RUNNING` → `useQuery` 选项 `pollInterval: 5000`；② 容器 `EXITED`/`FAILED`/`DESTROYING` 即使日志有 `RUNNING` → `pollInterval: 0`；③ 日志全部 `SUCCESS`/`FAILED`/`TIMEOUT` 或空数组 → `0`；④ 首查 `data: undefined, loading: true` 时 `pollInterval: 0` 但查询仍以 `skip: false` 发起，返回活跃日志后下一渲染 `5000`；⑤ `document.hidden=true` → `0`，恢复可见按条件恢复；⑥ 保留既有参数快照/`必须` 标记断言与手动刷新可调用。 | 提案 §3.2 / §8 |
| `apps/admin-web/src/pages/__tests__/CloudContainersPage.test.tsx` | 修改 | 更新/新增（T-CCT-PAGE1~9）：① 可见默认 `pollInterval: 10000`；`document.hidden=true` 时主查询 `pollInterval: 0`，切回可见恢复 `10000` 且 `refetch` 调用一次；② `error && data` 调用 `toast.error(error.message)` 且列表保留、不出现整页 `alert`；同一错误跨轮询仅提示一次；不同错误提示；成功刷新（`error` 清除）后再次失败重新提示；③ `error && !data` 保持 `QueryError` + 重试且不 toast（同步更新既有 T-W6 用例）；④ `EXITED`/`FAILED`/`DESTROYING` 行强制销毁按钮 `disabled`，点击不打开确认框且不调用 `mocks.destroy`，日志按钮仍可打开；⑤ `ONLINE`/`CREATING`/`CONNECTING`/`INITIALIZING` 行仍可打开确认框并提交；⑥ 日志弹窗打开期间容器状态由 `ONLINE` 变为 `EXITED`（同一 id 的 `containers` 更新）时传给弹窗的 `containerStatus` 更新且日志查询 `pollInterval` 由 5000 变为 0；⑦ 启动弹窗分组断言改为 `Harness（harness）` 且旧标题不存在；⑧ 保留既有 T-W1/T-FW4/T-FW5/T-FW6/T-FW7/T-FW7b/T-FW7c/T-FW8/T-FP* 等行为断言。 | 提案 §3.2 / §8；PRD 功能点 1~4 |
| `apps/admin-web/src/components/__tests__/StartContainerDialog.test.tsx` | 修改 | 新增断言（T-CCT-DIALOG1）：混合 `workloadKind` 时展示 `运行环境（standard）` 与 `Harness（harness）`，不出现 `容器运行时实例（harness）`；仅 standard 时不渲染 Harness 标题。 | PRD 功能点 4；裁决 C1 |
| `apps/admin-web/src/pages/__tests__/CloudContainersPage.browser.test.tsx` | 新增 | L2 browser（真实 Chromium，MockedProvider 或 mock `useQuery`，对齐 L1 类型；T-CCT-B1~2）：① 已有数据轮询刷新（`loading: true` + 旧 `data`）时已打开的启动弹窗与参数输入值/焦点保留，页面不卸载；② 终态行（`EXITED`/`FAILED`/`DESTROYING`）「强制销毁」按钮真实禁用且不打开确认框，日志入口可点击；不出现横向溢出（`expectNoHorizontalOverflow`）。 | `frontend-testing-architecture.md` §4；`ui-ux-standards.md` §5.2 |
| `apps/admin-web/src/__tests__/ui-ux-standards.test.ts` | 零改动（回归守卫） | 新增改动不含微字号/硬编码色值/表格样式违规；守卫通过。 | `ui-ux-standards.md` |

#### 3.3.2 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/settings/CloudStorageSection.tsx` | 修改 | 说明文案（原「云存储归属当前工作区，创建成功即开始按小时计费；销毁云容器时自动归档。」）改为：`云存储归属当前工作区，创建成功即开始按小时计费；停止云容器时可选归档（归档后按半价计费）。` 不改列表/归档/复原/fork 交互与 mutation。 | 提案 §1.2 / §5.1；PRD 功能点 4 |
| `apps/agent-web/src/components/settings/__tests__/CloudStorageSection.test.tsx` | 修改 | 新增文案断言（T-CCT-STORAGE1）：渲染说明包含「停止云容器时可选归档」与「归档后按半价计费」，不包含「销毁云容器时自动归档」；既有六态按钮矩阵/归档复原/错误映射用例回归不变。 | PRD 功能点 4 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx`（`:652`） | 零改动 | 既有「停止云容器时自动归档数据」文案不在本次 Issue #852 文件清单与提案范围内；裁决 C3 记录为后续一致化事项，本次不改。 | 裁决 C3；提案 §1.3 |
| 其它 `apps/agent-web/src/**` | 零改动 | 本需求不涉及前台轮询或云存储归档逻辑；仅一处说明文案变化。 | 提案 §1.3 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `deploy/images/worker/entrypoint.sh` | 修改（仅注释） | 第 23 行、50 行注释中「云电脑」→「云容器」；不得改动任何命令、变量名、默认值或脚本逻辑。 |
| `deploy/images/worker/BUILD.md` | 修改（仅文档） | 第 93、147、244、286、486、496、529（3 处）、688 行共 10 处「云电脑」→「云容器」；不改变构建步骤、命令与门禁版本号。 |
| `deploy/images/archiver/BUILD.md` | 修改（仅文档） | 第 69 行「云电脑」→「云容器」；不改变 Job/initContainer 名称与镜像说明。 |
| `deploy/k8s/cloud-controller.yaml` | 修改（仅 YAML 注释） | 第 135、161 行注释中「云电脑」→「云容器」；不改任何 `name`/`value`/`secretKeyRef`/缩进或配置键。 |
| `deploy/**` 其它文件 | 零改动 | 无 Dockerfile/脚本逻辑/配置值变更；不重建 worker/archiver 镜像；无新 Secret/端口/Volume。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**` | 零改动 | 无新服务/配置/依赖；`deploy` 注释变更不影响编排产物。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 无新增日志字段/频道；前端业务代码不新增 `console.*`，沿用既有前端日志出口（生产默认静默）。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；仅发布前端静态产物；无迁移/回滚脚本、无 Secret 变更。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261222-feat-cloud-containers-polling-terminology.md` | 新增（本文件） | 本实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261222-feat-cloud-containers-polling-terminology-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/admin-api/cloud-container-polling-contract.test.ts` | 新增 | 按独立 spec 落地 `API-CCT1~7`（后端零改动的回归/契约守卫套件）：复用 `tests/api/src/admin-api/helpers.ts` 的 `adminGql`/`ensureAdminLogin`，仅新增本文件内的夹具 helper（`seedCloudContainer`、`deleteCloudContainers`、`seedWorkloadLogs`、`deleteWorkloadLogs`、`forceContainerStatus` 等，依赖 `MONGODB_URI`）；不引入第二套 GraphQL 协议 mock。 |
| 既有后端单测回归 | 执行 | `servers/admin-api` 全量单测（重点 `src/graphql/resolvers/cloud-container.test.ts` 控制面离线/耦合、`cloud-workload.test.ts` 日志降级、`schema.test.ts` 契约守卫）；`servers/agent-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 全量回归（零改动，确认无意外影响）。 |
| 前端 L1/L2 | 修改 / 新增 | `apps/admin-web`：新增/修改 §3.3.1 所列单测与 browser 测试，执行 `graphql:check`、`build`、`lint`、`test:unit`、`test:browser`；`apps/agent-web`：修改 `CloudStorageSection.test.tsx`，执行 `graphql:check`、`build`、`lint`、`test:unit`（既有 browser 回归可选）。 |
| L3 API 回归 | 新增 + 既有 | 新增套件 `pnpm --dir tests/api test -- run src/admin-api/cloud-container-polling-contract.test.ts`；既有 `tests/api` 全量串行回归（重点 `src/admin-api/cloud-container.test.ts`、`cloud-workload.test.ts`、`cloud-controller/internal-api.test.ts`），与 E2E 禁止并行同一套服务。 |
| L4 E2E 回归 | 零新增 | 本需求交互/文案均由 L2 与 L3 覆盖，不新增全栈 E2E；如执行既有相关 spec 仅作回归记录，不作为新增门禁。 |
| 部署资料校验 | 执行 | `grep -rn "云电脑" deploy/` 无输出；`bash -n deploy/images/worker/entrypoint.sh` 通过；人工/脚本核对 `git diff` 中 deploy 变更仅注释/文档行（无配置值、命令、变量逻辑变化）。 |
| 文档笔误修正 | 修改 | 按上游审核待确认 5：PRD `docs/product/draft/20261222-cloud-containers-polling-terminology.md` front matter `description` 的「海量运行实例管理页」→「容器运行时实例管理页」；技术提案 `docs/engineering/proposals/20261222-feat-cloud-containers-polling-terminology.md` §2.2 测试行「既有权重」→「既有框架/套件」。不改文档语义与版本口径。 |
| 领域模型复核 | 零改动 | 对照 `docs/knowledges/domain/01-通用语言-术语表.md` 与 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 确认无领域事实变更；实现期如发现偏差以代码为准回写并在 PR 说明（本次预期无偏差）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（按可观察行为垂直切片）

1. **派生纯函数切片（RED→GREEN→REFACTOR）**：先写 `apps/admin-web/src/lib/__tests__/cloud-container-polling.test.ts` 覆盖终态集合、未收敛日志判定、容器/日志轮询间隔、错误文案归一；运行失败（模块不存在）后实现 `cloud-container-polling.ts`；全绿后检查常量与类型是否单一来源、函数是否纯无副作用。
2. **可见性 Hook 切片**：先写 `useDocumentHidden.test.tsx`（jsdom 通过 `Object.defineProperty(document, 'hidden', ...)` + 派发 `visibilitychange`）；实现 `hooks/useDocumentHidden.ts`；验证卸载清理与 API 缺失回退。
3. **日志弹窗切片**：先扩展 `WorkloadLogsDialog.test.tsx`（断言 `useQuery` 第二参 `pollInterval` 与 `skip`，覆盖活跃/终态/收敛/空/初始加载/隐藏），RED 后修改 `WorkloadLogsDialog.tsx`（props + 派生间隔），保持既有参数快照/选中项用例绿；GREEN 后重构为复用 lib helper、不保留重复逻辑。
4. **页面治理切片**：先扩展 `CloudContainersPage.test.tsx`（隐藏暂停/恢复补拉、toast 去重/重置、初载错误无 toast、终态按钮禁用/无确认框/无 mutation、实时状态透传、Harness 标题），RED 后修改 `CloudContainersPage.tsx` 与 `StartContainerDialog.tsx`；同步更新既有断言而不弱化既有行为。
5. **文案切片**：先改 `StartContainerDialog.test.tsx` 与 `CloudStorageSection.test.tsx` 断言新文案并断言旧文案不存在（RED），再改 `StartContainerDialog.tsx` / `CloudStorageSection.tsx`（GREEN）。
6. **部署资料校验切片**：以 `grep -rn "云电脑" deploy/` 返回非零为 RED 判定，逐文件替换后返回零；校验 diff 仅注释/文档与 `bash -n`。
7. **L2 browser 切片**：新增 `CloudContainersPage.browser.test.tsx` 先断言轮询刷新不卸载弹窗输入/焦点与终态禁用按钮，再补足必要实现细节（如按钮 disabled 属性/守卫），真实 Chromium 下 GREEN。
8. **L3 API 切片**：后端零改动，本切片为**契约表征/回归测试**——先按 API spec 写 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`，在当前服务上应直接 GREEN；若出现 RED 说明实际契约与提案/领域模型不符，先停下复核而不是修改生产实现（确需变更则打回重新评审）。
9. **收口切片**：全量前端 L1/L2、后端单测、L3 回归、deploy 审计；复核领域模型无偏差；按验收 checklist 勾选。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（CloudContainer / CloudWorkloadLog 只读模型） | admin-web 仅在呈现层消费既有 GraphQL 读模型，依据 `CloudContainer.status`（含既有终态 `EXITED`/`DESTROYING`/`FAILED`）与 `CloudWorkloadLog.status`（`PENDING`/`RUNNING` 未收敛，`SUCCESS`/`FAILED`/`TIMEOUT` 收敛）派生轮询与按钮状态；标签页可见性与 toast 节流为浏览器内存态。 | 不新增/修改聚合、字段、状态机、不变量、权限与计费；轮询停止与按钮禁用是纯展示派生，不替代服务端权威；`destroying` 仍属 UI 终态集合但不改变后端销毁收敛语义；不产生领域事件/命令。 |
| 通用语言（术语） | `StartContainerDialog` 的 HARNESS 分组标题对齐既有专名 `Harness`；`CloudStorageSection` 说明对齐「云存储停止可选归档」规则；`AdminLayout` 保持「容器运行时实例 / 云容器规格」层级分工；deploy 旧称「云电脑」清理为「云容器」。 | 仅展示文案对齐既有通用语言，不新增/修改术语定义或上下文边界；不改标识符、契约字段、数据库字段与用户自定义名称。 |
| 其它上下文与子项目 | 零领域变更（`admin-api` / `agent-api` / `controller-api` / `cloud-controller` / `agent-controller` 与 `agent-web` 逻辑均不变）。 | 保持契约与事件边界：零 API 契约变更、零领域/集成事件变更、零权限/计费变更、零迁移。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约、L2 前端 unit/browser、L3 后端 API 集成（本次为契约回归）、L4 E2E 零新增。前端交互与轮询派生优先落 L2；L3 锁定既有 admin GraphQL 契约与终态/日志语义不被破坏。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| L1 静态契约 | GraphQL 契约与生成物 | 契约/生成物零改动；`graphql:check` 与 `tsc -b` 通过 | `apps/admin-web/src/graphql/*`、`apps/agent-web/src/graphql/*` | `pnpm --dir apps/admin-web run graphql:check && pnpm --dir apps/admin-web run build`；`pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| L2 unit | 轮询派生纯函数 | T-CCT-HELPER1~6：终态集合、未收敛日志、隐藏/可见/终态/空日志间隔派生、错误文案归一 | `apps/admin-web/src/lib/__tests__/cloud-container-polling.test.ts` | `pnpm --dir apps/admin-web test -- run src/lib/__tests__/cloud-container-polling.test.ts` |
| L2 unit | 可见性 Hook | T-CCT-HOOK1~3：初始值、`visibilitychange` 更新、卸载清理与缺省可见 | `apps/admin-web/src/hooks/__tests__/useDocumentHidden.test.tsx` | `pnpm --dir apps/admin-web test -- run src/hooks/__tests__/useDocumentHidden.test.tsx` |
| L2 unit | 日志弹窗轮询 | T-CCT-LOGS1~6：活跃→5000、终态→0、收敛/空→0、初始加载→0 且首查执行、隐藏→0、手动刷新/选中保持回归 | `apps/admin-web/src/components/__tests__/WorkloadLogsDialog.test.tsx` | `pnpm --dir apps/admin-web test -- run src/components/__tests__/WorkloadLogsDialog.test.tsx` |
| L2 unit | 列表页交互与错误 | T-CCT-PAGE1~9：隐藏暂停/恢复补拉、toast 去重/重置、初载错误不 toast、终态按钮禁用/无确认框/无 mutation、实时状态透传、Harness 标题、既有轮询/弹窗不卸载回归 | `apps/admin-web/src/pages/__tests__/CloudContainersPage.test.tsx` | `pnpm --dir apps/admin-web test -- run src/pages/__tests__/CloudContainersPage.test.tsx` |
| L2 unit | 启动弹窗术语 | T-CCT-DIALOG1：`运行环境（standard）` + `Harness（harness）`；旧标题不存在 | `apps/admin-web/src/components/__tests__/StartContainerDialog.test.tsx` | `pnpm --dir apps/admin-web test -- run src/components/__tests__/StartContainerDialog.test.tsx` |
| L2 unit | agent-web 云存储说明 | T-CCT-STORAGE1：新文案「停止云容器时可选归档（归档后按半价计费）」存在、旧文案不存在；既有六态/错误映射回归 | `apps/agent-web/src/components/settings/__tests__/CloudStorageSection.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/settings/__tests__/CloudStorageSection.test.tsx` |
| L2 browser | admin-web 真实浏览器回归 | T-CCT-B1~2：轮询刷新不卸载弹窗/输入焦点保留；终态行按钮真实禁用且不弹确认框、日志入口可用；无横向溢出 | `apps/admin-web/src/pages/__tests__/CloudContainersPage.browser.test.tsx` | `pnpm --dir apps/admin-web run test:browser -- src/pages/__tests__/CloudContainersPage.browser.test.tsx` |
| L2 守卫 | UI/UX 设计规范 | 微字号/硬编码色值/表格样式守卫通过 | `apps/admin-web/src/__tests__/ui-ux-standards.test.ts` | `pnpm --dir apps/admin-web run test:unit` |
| 前端全量 | admin-web / agent-web | 既有 unit + browser 全量回归、lint、build | `apps/admin-web/src/**`、`apps/agent-web/src/**` | `pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web test && pnpm --dir apps/admin-web run build`；`pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run build` |
| 后端回归 | 五子项目零改动 | admin-api 重点 `cloud-container.test.ts`（离线降级/online 硬耦合）、`cloud-workload.test.ts`、`schema.test.ts`；其它服务全量回归 | `servers/admin-api/src/**`、`servers/agent-api/src/**`、`servers/controller-api/src/**`、`servers/cloud-controller/src/**`、`packages/agent-controller/src/**` | `pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build`；其余按各包脚本执行 `test`/`build` |
| L3 API 集成 | admin 云容器聚合契约回归 | `API-CCT1~7`：鉴权缺失/非法拒绝、列表+控制面健康耦合与全状态枚举、终态强制销毁幂等且日志可读、日志状态枚举与收敛轮询可观察、空日志只读幂等无副作用、枚举/操作字段契约守卫、真实启动→销毁终态链路 | `tests/api/src/admin-api/cloud-container-polling-contract.test.ts` | `pnpm --dir tests/api test -- run src/admin-api/cloud-container-polling-contract.test.ts` |
| L3 API 回归 | 既有 admin/cloud-controller 套件 | `cloud-container.test.ts`、`cloud-workload.test.ts`、`cloud-controller/internal-api.test.ts` 等全量通过 | `tests/api/src/**` | `pnpm --dir tests/api test`（串行） |
| 部署资料校验 | deploy 注释/文档 | `云电脑` 零残留；`bash -n` 通过；diff 无逻辑/配置值变更 | `deploy/**` | `! grep -rn "云电脑" deploy/ && bash -n deploy/images/worker/entrypoint.sh` |
| L4 E2E | 零新增 | 交互/文案由 L2/L3 覆盖；既有相关 spec 可选回退验证，禁止与 API 并行 | `tests/e2e/src/admin-cloud-*.spec.ts` | 如需执行：`pnpm --dir tests/e2e run typecheck`（与 `tests/api` 串行） |

**回归底线**：既有 `CloudContainersPage.test.tsx`、`WorkloadLogsDialog.test.tsx`、`StartContainerDialog.test.tsx`、`CloudStorageSection.test.tsx` 与 `tests/api` 既有云容器/工作负载/内部 REST 用例不得因弱化断言而通过；L3 新增用例对现有后端应直接通过，若失败先复核契约/夹具而非改生产代码。

## 6. 数据模型与迁移执行顺序

### 6.1 数据库 / 缓存 / 契约模型映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合（`cloudcontainers`、`cloudworkloadlogs`、`cloudstorages` 等） | 无 | 不新增/修改字段、索引、枚举、迁移脚本或数据回填；前端只读既有 `status` 字段。 |
| Redis 键 / 缓存 | 无 | 不新增/修改缓存键、分布式锁或 Apollo 持久化缓存策略。 |
| GraphQL / REST / WebSocket / 内部契约 | 无 | 见 §3.1；零字段、零错误码、零事件。 |
| 浏览器运行态（非持久化） | 新增派生状态 | `document.hidden` 快照 + `visibilitychange` 订阅（页面/Hook 挂载期间）；日志轮询派生条件（弹窗渲染期）；刷新失败 toast 去重记录（`useRef`，页面挂载期间，成功刷新/错误清除后重置）；不写 `localStorage`/Cookie，不跨标签页共享。 |
| `cloudcontainers` 终态集合口径 | 复用既有 | `TERMINAL_STATUSES = ['exited','destroying','failed']`（cloud-controller 模型）↔ GraphQL `EXITED`/`DESTROYING`/`FAILED`（前端 `TERMINAL_CONTAINER_STATUSES`）一致。 |
| `cloudworkloadlogs` 收敛口径 | 复用既有 | 存储小写 `pending`/`running`/`success`/`failed`/`timeout` → GraphQL 大写 `PENDING`/`RUNNING`/`SUCCESS`/`FAILED`/`TIMEOUT`；前端以 `PENDING`/`RUNNING` 判未收敛。 |

### 6.2 迁移与发布执行顺序

```mermaid
flowchart LR
    A["1. 代码与文案变更<br/>admin-web / agent-web / deploy 注释文档"] --> B["2. 本地与 CI 验证<br/>L1 graphql:check/build + L2 unit/browser + L3 API 回归 + deploy grep"]
    B --> C["3. 无数据库迁移 / 无后端服务发布<br/>后端五子项目与 contracts 零 diff；无镜像逻辑/配置变更"]
    C --> D["4. 发布前端静态产物<br/>admin-web（主）+ agent-web（文案）；浏览器加载新构建"]
    D --> E["5. 发布后冒烟<br/>隐藏标签页停止请求、终态按钮禁用、日志收敛停止、文案正确"]
    E --> F["6. 回滚（如需要）<br/>切回上一版前端静态产物；无数据/迁移/配置回退"]
```

1. **无新增 migration 编号/脚本**：cloud-controller、agent-api、admin-api 均零改动，既有迁移账本与集合索引不变。
2. **无数据回填/兼容处理**：前端仅按既有字段派生；`deploy/` 注释与文档变更不改变脚本/配置运行行为。
3. **发布顺序**：只需按既有前端发布流程更新 `admin-web` 与 `agent-web` 构建产物；后端服务无需重启，worker/archiver 镜像无需因注释/文档变更重建。
4. **缓存刷新**：前端静态资源按既有缓存策略更新；发布后确认新 bundle 生效（页面标题分组文案、云存储说明可作为肉眼验证点）。

## 7. 上线单

### 7.1 发布步骤（仅前端静态产物 + 部署资料注释/文档；无后端/数据发布）

1. **发布前准备**：
   - 确认变更范围仅包含 `apps/admin-web`、`apps/agent-web`、`deploy/` 注释/文档与 `docs/`；确认 `contracts/`、`servers/`、`packages/`、`aspire/` 无代码 diff。
   - 本地/CI 通过：admin-web `graphql:check`/`lint`/`build`/`test:unit`/`test:browser`；agent-web `graphql:check`/`lint`/`build`/`test:unit`；后端五子项目单测回归；L3 `tests/api` 新增 `API-CCT1~7` 与既有套件串行通过；`grep -rn "云电脑" deploy/` 为空且 `bash -n deploy/images/worker/entrypoint.sh` 通过。
2. **发布前端 `admin-web`**：
   - 按现有前端构建发布流程部署 `apps/admin-web` 新产物（如 monorepo 镜像统一打包静态资源，则按既有镜像构建流程更新对应前端镜像；不涉及后端服务与数据库）。
   - 验证新产物加载：`/cloud-containers` 页面可见「容器运行时实例」「云容器规格」菜单；启动弹窗混合工作负载时显示 `运行环境（standard）` 与 `Harness（harness）`；终态容器行「强制销毁」为禁用态且日志入口可用。
   - 验证网络行为（浏览器 DevTools/Network）：切到其他标签页后 `AdminCloudContainers` 请求停止；切回后立即出现一次补拉并恢复 10s 轮询；日志弹窗在容器终态/记录全部成功、失败、超时或空态后停止 `AdminCloudContainerWorkloadLogs` 5s 轮询，有 `PENDING`/`RUNNING` 且容器非终态时保持 5s 刷新且可手动刷新。
   - 验证异常提示：模拟控制面/网络失败（或测试环境拦截）时，已有列表保留且出现防刷屏的刷新失败 toast；首次无数据失败仍为整页错误 + 重试。
3. **发布前端 `agent-web`（如独立部署）**：
   - 部署新产物，打开设置中心云存储区块确认说明为「停止云容器时可选归档（归档后按半价计费）」。
4. **部署资料确认**：
   - 确认 `deploy/images/worker/entrypoint.sh`、`deploy/images/worker/BUILD.md`、`deploy/images/archiver/BUILD.md`、`deploy/k8s/cloud-controller.yaml` 中「云电脑」清零且 `git diff` 仅注释/文档；无需重建镜像或更新 K8s 配置。
5. **观察与归档**：观察 §7.3 指标与前端错误反馈；更新 PR 与验收记录；无需后端变更单或迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| `admin-web` 发布后交互/轮询异常（如轮询不停止、隐藏标签页不恢复补拉、toast 刷屏、按钮误禁用） | 切回上一版 `admin-web` 静态产物/镜像并滚动前端服务（或刷新 CDN/静态资源版本）；无需后端/数据库操作。 | 无数据模型/契约变更，回滚即时生效；浏览器需强刷或等待既有缓存策略失效；回滚后恢复旧固定 10s/5s 轮询行为，服务端无状态残留。 |
| `agent-web` 文案异常 | 切回上一版 `agent-web` 静态产物。 | 仅文案，无数据影响。 |
| `deploy/` 注释或文档变更异常 | 通过 Git 回滚对应文件即可；不影响运行中脚本/配置/镜像。 | 本次未修改任何运行逻辑、环境变量或配置值，无需重新部署 K8s。 |
| 新增 API 回归测试失败（环境/夹具偶发） | 不涉及生产回滚；按 §5 / 独立 API spec 的失败判定定位夹具/共享环境冲突，重跑并修复测试；若是真实契约漂移则停止发布并复核上游方案。 | 后端零改动，测试失败不改变已上线前端安全性。 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则**；沿用既有观测与 admin-api/cloud-controller 监控。重点观察：
  - GraphQL 请求量：`AdminCloudContainers` 轮询 QPS 在管理员切到后台标签页或离开页面后应明显下降；`AdminCloudContainerWorkloadLogs` 请求量在容器终态/日志全部收敛后应回落至手动/重开触发水平（无持续 5s 请求尖峰）。
  - 错误率与延迟：admin-api `adminCloudContainers` / `adminCloudContainerControlPlane` / `adminCloudContainerWorkloadLogs` / `adminDestroyCloudContainer` 错误率、P95 延迟与发布前基线一致，无 5xx/异常重试放大。
  - 控制面降级：`cloud-controller 不可达` 相关日志与 `adminCloudContainerControlPlane.online=false` 降级比例不因前端变化异常上升。
  - 前端体验：刷新失败 toast 仅在 `error && data` 时提示且同一错误不连续刷屏；生产 bundle 无 `console.*` 新增输出（前端日志遵循 `src/lib/logger.ts` 与 `no-console` 守卫）。
  - 发布后人工冒烟指标（一次性）：deploy 旧称残留数 = 0；隐藏标签页网络请求减少；终态按钮不可点击；日志轮询停止；云存储说明正确。

### 7.4 环境变量清单

| 变量 | 所属服务 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | 全部 | — | `apps/admin-web` / `apps/agent-web` 不新增 `VITE_*`；`servers/*` 无新配置；`deploy/` 注释清理不改变任何 `name`/`value`/`secretKeyRef`；无新 Secret、端口、频道、依赖包或 `aspire/manifest` 变更。 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/admin-web/src/pages/CloudContainersPage.tsx:31-33` 主查询固定 `pollInterval: 10000`；`100-104` 为 `loading && !data` / `error && !data` / 空态分支；无 `error && data` toast；`183-190` 销毁按钮无 `disabled`；`220-227` 日志弹窗只传 `containerId`/`containerName`，且 `logsFor` 为打开时快照。 | 按提案 §3.2 / §5.1 改造：动态 `pollInterval`、隐藏恢复补拉、toast 去重、终态守卫与确认框兜底、日志弹窗传实时 `containerStatus`。 |
| F2 | `apps/admin-web/src/components/cloud-containers/WorkloadLogsDialog.tsx:33` 导出 `WORKLOAD_LOGS_POLL_INTERVAL_MS = 5000`；`43-50` 固定 `pollInterval: 5000`；`71-80` 为加载/错误/空态分支；`84-93` 手动刷新按钮仅在 `logs.length > 0` 分支渲染；`54-61` 保持 `selectedId` 与选中项回退。 | 改为 `deriveWorkloadLogsPollInterval` 动态值并新增可选 `containerStatus`；空态不新增刷新按钮（裁决 C2）；保留既有导出与选中逻辑。 |
| F3 | `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx:96-107` 两组标题为 `运行环境（standard）` / `容器运行时实例（harness）`；`apps/admin-web/src/components/AdminLayout.tsx:43-44` 菜单已是 `容器运行时实例` / `云容器规格`。 | 仅改 HARNESS 分组标题为 `Harness（harness）`；AdminLayout 零改动（裁决 C1）。 |
| F4 | `apps/agent-web/src/components/settings/CloudStorageSection.tsx:284` 为「云存储归属当前工作区，创建成功即开始按小时计费；销毁云容器时自动归档。」；`apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx:652` 为「…停止云容器时自动归档数据」。 | 仅改 `CloudStorageSection.tsx` 为「停止云容器时可选归档（归档后按半价计费）」；`NewCloudHostDialog.tsx` 零改动（裁决 C3）。 |
| F5 | `grep -rn "云电脑" deploy/` 实测：`deploy/images/worker/entrypoint.sh` 2 处（23、50 行）、`deploy/images/worker/BUILD.md` 10 处（93、147、244、286、486、496、529 行含 3 处、688 行）、`deploy/images/archiver/BUILD.md` 1 处（69 行）、`deploy/k8s/cloud-controller.yaml` 2 处（135、161 行），合计 15 次出现/13 行。 | 全部替换为「云容器」，仅注释/文档；不改配置值、命令与脚本逻辑（§3.4）。 |
| F6 | `servers/cloud-controller/src/models/cloud-container.ts` 定义 `TERMINAL_STATUSES = ['exited','destroying','failed']` 与 `isTerminalStatus`；`servers/admin-api/src/graphql/resolvers/cloud-container.ts` 将内部小写状态映射为 GraphQL 大写枚举；`contracts/admin-cloud-container.graphql` 枚举 7 态与 `contracts/admin-cloud-workload.graphql` 日志 5 态一致。 | 领域模型与代码事实一致；前端新增 `TERMINAL_CONTAINER_STATUSES` 与日志未收敛集合与之对齐；后端零改动。 |
| F7 | `servers/admin-api/src/graphql/resolvers/cloud-container.ts` 的 `loadContainers` 在请求 `context` 上 memoized Promise，保证同一次查询列表与控制面 `online` 硬耦合；离线降级直读 Mongo 仅读；`resolvers/cloud-workload.ts` 日志优先 cloud-controller 内部 API，离线降级直读 Mongo。 | 与提案 §3.1 一致，后端零改动；离线降级与 online 耦合已有单测覆盖（`resolvers/cloud-container.test.ts` T-IA2/online 用例、`cloud-workload.test.ts`），L3 仅验证健康路径与契约。 |
| F8 | `tests/api/src/admin-api/cloud-container.test.ts` 已覆盖匿名拒绝、列表/控制面、启动/销毁、在线销毁宽限期（P0-1）、T-IA18 日志参数快照；`tests/api/src/admin-api/cloud-workload.test.ts` 已覆盖日志大写枚举、顺序、空数组与参数快照。 | 新 API 套件聚焦本需求相关的契约守卫（全状态列表、终态幂等、日志状态/收敛轮询、只读无副作用、枚举/字段守卫、真实销毁链路），不重复既有用例的权限/参数矩阵；可复用 `helpers.ts`。 |
| F9 | 前端无 `src/hooks` 目录但有 `src/lib` 纯函数目录；`apps/admin-web` Vitest 配置包含 `unit`（jsdom）与 `browser`（Chromium）；现有页面测试通过 `vi.mock('@apollo/client/react')` 注入 `useQuery` 返回值并捕获调用参数。 | 新建 `src/hooks/useDocumentHidden.ts` 与其 `__tests__`；纯函数放 `src/lib/cloud-container-polling.ts`；测试可继续 mock `useQuery` 断言 `pollInterval`/`skip`，browser 用例按既有 `renderWithProviders` 或同构 mock 模式。 |
| F10 | 现有测试基线：`CloudContainersPage.test.tsx:342/359` 断言旧标题 `容器运行时实例（harness）`；`T-W1` 断言 `pollInterval: 10000`；`T-FW7b` 断言 `pollInterval: 5000`；`T-W6` 轮询失败用例（data + error）目前只断言无 `alert`；`WorkloadLogsDialog.test.tsx` 构造日志默认 `status: 'SUCCESS'`。 | 同步更新旧标题断言为 `Harness（harness）`；默认可见时 10000/活跃日志 5000 断言保持；`T-W6` 增加 toast 断言（需 mock `sonner` 或 spy）；日志弹窗在默认收敛日志下 `pollInterval` 应为 0，与既有展示断言不冲突。 |
| F11 | 上游文档笔误：PRD front matter `description` 第 2 行含「海量运行实例管理页」；技术提案 §2.2 测试行写「既有权重」。 | 按上游审核待确认 5 顺手修正为「容器运行时实例管理页」与「既有框架/套件」，不改语义与版本号。 |

### 8.2 计划期裁决（含上游审核 5 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **管理后台侧边菜单命名是否调整**（上游待确认 1） | **保持现状不变**：`AdminLayout.tsx:43-44` 继续使用「容器运行时实例」与「云容器规格」；仅将 `StartContainerDialog.tsx` 的 HARNESS 分组标题由「容器运行时实例（harness）」改为 `Harness（harness）`。 | 与领域通用语言（CloudContainer = 容器运行时实例；CloudHostSpec = 云容器规格）及已评审 PRD「菜单保持清晰分工」/提案 §5.1 一致；Issue 原意中的误称是启动弹窗分组标题而非侧边菜单。落点 §3.3.1、T-CCT-DIALOG1。 |
| C2 | **`WorkloadLogsDialog` 空态是否新增手动「刷新」按钮**（上游待确认 2） | **保持现状布局，不新增按钮**（选项 A）：空态展示「暂无执行记录」，停止自动轮询；手动「刷新」按钮保留在非空记录分支；如容器创建/连接初期尚无日志，用户关闭重开弹窗即可重新拉取。 | 遵守提案 §1.3「日志弹窗布局与手动刷新交互不在范围内」；PRD 验收中的手动刷新针对已有记录场景，空态无记录可刷新；避免扩大 UI 评审面与空态布局变更。落点 §3.3.1、§1.3、T-CCT-LOGS3。 |
| C3 | **`NewCloudHostDialog.tsx:652` 旧文案是否顺带对齐**（上游待确认 3） | **本次不改（零改动）**，严格按提案/Issue 文件清单仅修改 `CloudStorageSection.tsx:284`；将 `NewCloudHostDialog.tsx:652` 的「停止云容器时自动归档数据」记录为后续一致化跟进项。 | 控制变更面并保持与已评审提案范围一致；该文案不影响本次验收（PRD 功能点 4 验收聚焦工作区云存储说明与部署资料）。落点 §3.3.2、§8.1 F4。 |
| C4 | **日志弹窗容器状态来源**（上游待确认 4a） | **采纳**：`CloudContainersPage` 渲染时按 `logsFor.id` 从实时 `containers` 列表查找最新容器并传 `containerStatus`（找不到时回退打开时快照）；`WorkloadLogsDialog` 以 `containerStatus` + 日志收敛状态共同派生；`containerStatus` 缺省时退化为仅按日志收敛判定，保持组件兼容。 | 确保弹窗打开期间容器经 10s 轮询切入终态时 5s 轮询真正停止；避免额外查询容器详情（提案 §5.1 决策 B）。落点 §3.3.1、T-CCT-PAGE6。 |
| C5 | **日志弹窗是否也感知标签页隐藏**（上游待确认 4b 可选增强） | **采纳**：`WorkloadLogsDialog` 复用 `useDocumentHidden()`，隐藏时 `pollInterval` 置 0 暂停 5s 轮询；恢复可见后按「非终态 && 存在未收敛日志」自动恢复 5s 轮询（不额外立即补拉日志，页面列表按提案要求补拉一次；日志可手动刷新或等下一轮）。 | 复用同一 Hook 与派生规则，低复杂度进一步减少后台流量；不违反提案 §3.2，隐藏期间不卸载弹窗/不丢选中项。落点 §3.3.1、T-CCT-LOGS5。 |
| C6 | **刷新失败 toast 去重口径** | 以 `getRefreshErrorMessage(error)` 字符串为 key：`toast.error` 仅在 `error && data` 且与上次提示消息不同时触发；同一消息连续失败不重复提示；不同消息可提示；当 `error` 清除（成功刷新）时重置上次消息，下次失败可再次提示；初始加载失败（`!data`）不 toast、仍走整页 `QueryError`。 | 对齐 `CloudHostSpecsPage`/`CloudWorkloadsPage` 的 `error && data` toast 口径，同时适配 10s 轮询防止刷屏（提案 §3.2 / §5.1）；仅展示 `error.message`，不含敏感信息。落点 §3.3.1、T-CCT-PAGE2~3。 |
| C7 | **终态销毁按钮禁用层级与确认框兜底** | 仅前端展示守卫：终态行按钮 `disabled` + onClick 守卫；确认框打开期间若轮询将容器转为终态，按最新列表状态关闭确认框并阻断 `handleDestroyConfirm` 提交；服务端 `adminDestroyCloudContainer` 实现与幂等语义零改动。 | 提案 §5.1 决策 B；避免无效操作与误导确认框，同时保持服务端正确性权威。落点 §3.3.1、T-CCT-PAGE4~5、API-CCT3。 |
| C8 | **deploy 旧称替换策略** | 对 4 个目标文件做「云电脑」→「云容器」字面替换，仅限注释与 Markdown 文档内容；不改命令行、变量名、YAML 配置键/值、镜像地址或版本门禁。验收以 `grep -rn "云电脑" deploy/` 为空、`bash -n entrypoint.sh`、逐行 diff 审计为准；不重建镜像。 | 提案 §1.3 / §5.1；Issue #852 明确仅清理 deploy 注释与构建文档且运行逻辑零变化。落点 §3.4、§6.2。 |
| C9 | **零后端改动下的 API 集成测试 spec 定位** | 产出**契约回归型**独立 spec（`API-CCT1~7`），验证 admin GraphQL 列表/控制面/日志/销毁的既有契约与终态/日志语义、鉴权与只读无副作用；控制面离线降级、online 硬耦合精确分支由既有 `admin-api` resolver 单测覆盖，不在运行中的 Aspire 环境摘服务；L3 套件在现有后端应直接通过。 | 遵守提案「零契约、零后端改动」；避免为测降级而引入停服/直改环境的不稳定测试；`frontend-testing-architecture.md` 分层与 `tests/api/AGENTS.md` 串行约束。落点 §3.5、独立 API spec。 |
| C10 | **领域模型与上游文档同步** | 领域模型无影响，不改 `docs/knowledges/domain/*`；顺手修正上游审核待确认 5 的两处文字笔误（PRD `description`、技术提案 §2.2 测试行），不改变方案语义/版本。实现期如发现代码与领域模型事实不一致，以代码为准回写并在 PR 说明。 | `common-rules.md` Domain Model Sync；评审通过结论确认领域术语与终态集合已确立。落点 §3.5、§8.1 F11。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动**：`contracts/admin-cloud-container.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/observability.md`、`apps/*/src/graphql/generated/*` 无 diff；`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 生产代码零 diff；后端五子项目单测/构建回归通过；`graphql:check` 通过。
- [ ] **日志弹窗按需轮询**：`WorkloadLogsDialog` 仅在弹窗打开、容器非终态（非 `EXITED`/`FAILED`/`DESTROYING`）、存在 `PENDING`/`RUNNING` 日志且标签页可见时 `pollInterval: 5000`；容器终态、日志全部 `SUCCESS`/`FAILED`/`TIMEOUT`、空日志或标签页隐藏时 `pollInterval: 0`；首查仍执行；手动「刷新」按钮与选中项保持逻辑不变；空态不新增按钮（裁决 C2）。
- [ ] **实时容器状态透传**：`CloudContainersPage` 从实时 `containers` 列表按 `logsFor.id` 取最新状态传入 `WorkloadLogsDialog`；弹窗打开期间容器由 `ONLINE` 变为 `EXITED` 时日志查询 `pollInterval` 立即变为 0；`containerStatus` 缺省时仍按日志收敛判定。
- [ ] **列表页可见性轮询**：`document.hidden=true` 时主查询 `pollInterval: 0` 暂停；切回可见恢复 `10000` 并立即 `refetch()` 一次；不引入第二个轮询源、不卸载页面/表单/弹窗；`loading && !data` 分支保持零卸载；可见性 API 缺失按可见处理。
- [ ] **刷新失败提示**：`error && !data` 仍展示整页 `QueryError` + 重试且不 toast；`error && data` 保留列表与已打开弹窗并 `toast.error(error.message || '数据刷新失败')`；同一失败消息跨轮询只提示一次，不同消息可提示，成功刷新后重置；控制面离线横幅与刷新失败提示可同时存在；业务代码无新增 `console.*`。
- [ ] **终态强制销毁守卫**：`EXITED`/`FAILED`/`DESTROYING` 行「强制销毁」按钮禁用，点击不打开确认框、不提交 mutation；确认框打开期间容器转终态时关闭且不提交；`CREATING`/`CONNECTING`/`INITIALIZING`/`ONLINE` 仍可打开确认框并提交；终态行「工作负载日志」仍可使用。
- [ ] **术语与文案**：启动弹窗分组标题为 `运行环境（standard）` 与 `Harness（harness）`（不再出现 `容器运行时实例（harness）`）；`AdminLayout` 保持「容器运行时实例」「云容器规格」；`agent-web` 云存储说明含「停止云容器时可选归档（归档后按半价计费）」且不含旧「销毁云容器时自动归档」；`NewCloudHostDialog` 未改。
- [ ] **部署资料清理**：`deploy/images/worker/entrypoint.sh`、`deploy/images/worker/BUILD.md`、`deploy/images/archiver/BUILD.md`、`deploy/k8s/cloud-controller.yaml` 中「云电脑」0 残留；`bash -n deploy/images/worker/entrypoint.sh` 通过；diff 仅注释/文档行，无命令、配置值、环境变量或镜像地址变更。
- [ ] **前端测试**：`cloud-container-polling.test.ts`、`useDocumentHidden.test.tsx`、`WorkloadLogsDialog.test.tsx`、`CloudContainersPage.test.tsx`、`StartContainerDialog.test.tsx`、`CloudContainersPage.browser.test.tsx`、`CloudStorageSection.test.tsx` 全部通过；admin-web `lint`/`build`/`test`（unit + browser）与 agent-web `lint`/`build`/`test:unit` 通过；`ui-ux-standards.test.ts` 通过。
- [ ] **L3 API 集成**：独立 spec `docs/engineering/plan/20261222-feat-cloud-containers-polling-terminology-api-spec.md` 落地 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts`；`API-CCT1~7` 全部通过（缺依赖环境变量用例显式 skip 并标注）；既有 `tests/api` 全量串行回归通过（含 `admin-api/cloud-container.test.ts`、`admin-api/cloud-workload.test.ts`、`cloud-controller/internal-api.test.ts`）。
- [ ] **文档与领域模型**：本计划、独立 API spec 与两处上游笔误修正已提交 `feature/20261222-cloud-containers-polling-terminology` 分支；无手工历史文档清单更新；领域模型无改动且代码事实核对一致。
- [ ] **上线单**：发布步骤（仅前端静态产物 + deploy 注释文档、发布后冒烟）、回滚方案（切回上一版前端产物/文件回滚）、监控告警（请求量/错误率/降级/前端冒烟）、环境变量清单（无新增/修改）评审确认。
- [ ] **PR 联动**：本节点产物提交后使用 `linkPullRequest` 关联主 PR [#870](https://github.com/Deliay/z-agent-gear/pull/870) 到当前工作流节点；如收到评审意见逐条处理并在 PR 回复。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261222-cloud-containers-polling-terminology.md]]
- 关联技术提案：[[../proposals/20261222-feat-cloud-containers-polling-terminology.md]]
- 独立 API 集成测试 spec：[[20261222-feat-cloud-containers-polling-terminology-api-spec.md]]
- 领域模型：[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 契约：`contracts/admin-cloud-container.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/observability.md`
- 代码入口：`apps/admin-web/src/pages/CloudContainersPage.tsx`、`apps/admin-web/src/components/cloud-containers/WorkloadLogsDialog.tsx`、`apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx`、`apps/admin-web/src/components/AdminLayout.tsx`、`apps/admin-web/src/lib/cloud-container-polling.ts`、`apps/admin-web/src/hooks/useDocumentHidden.ts`、`apps/agent-web/src/components/settings/CloudStorageSection.tsx`、`apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx`、`deploy/images/worker/entrypoint.sh`、`deploy/images/worker/BUILD.md`、`deploy/images/archiver/BUILD.md`、`deploy/k8s/cloud-controller.yaml`、`tests/api/src/admin-api/cloud-container-polling-contract.test.ts`

```bash
# 前端 admin-web（L1 + L2 unit/browser + lint/build）
pnpm --dir apps/admin-web run graphql:check
pnpm --dir apps/admin-web test -- run src/lib/__tests__/cloud-container-polling.test.ts src/hooks/__tests__/useDocumentHidden.test.tsx src/components/__tests__/WorkloadLogsDialog.test.tsx src/pages/__tests__/CloudContainersPage.test.tsx src/components/__tests__/StartContainerDialog.test.tsx
pnpm --dir apps/admin-web run test:browser -- src/pages/__tests__/CloudContainersPage.browser.test.tsx
pnpm --dir apps/admin-web run test:unit
pnpm --dir apps/admin-web run test:browser
pnpm --dir apps/admin-web run lint
pnpm --dir apps/admin-web run build

# 前端 agent-web（文案单测 + L1/build）
pnpm --dir apps/agent-web test -- run src/components/settings/__tests__/CloudStorageSection.test.tsx
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run build

# 后端零改动回归（按各包 package.json 实际脚本）
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 部署资料校验
! grep -rn "云电脑" deploy/
bash -n deploy/images/worker/entrypoint.sh

# L3 API（Aspire 编排；串行；见 tests/api/AGENTS.md）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test -- run src/admin-api/cloud-container-polling-contract.test.ts
pnpm --dir tests/api test
```
