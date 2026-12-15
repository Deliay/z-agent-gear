---
description: 工作流资源管控（Issue #829）后端 API 集成测试 spec——范围、环境、数据准备、API-WFRS1~70 用例清单与断言、失败判定与执行纪律；覆盖 ResourceScope 归属/继承/默认模式、控制器能力归一化与 scope 协议、初始化降级与补偿、会话/PTY/Gateway 绑定与双重门控、平台侧递归收尾/状态机/并发幂等/失败重试、删除顺序/归档提醒/接续换绑 staleBindings/adopted 对账、读模型批量装配与多租户/鉴权/只读
type: Permanent
---

# 工作流资源管控（子工作隔离与整体回收） - API 集成测试 Spec（spec-workflow-resource-scope-api）

**功能名称**：工作流资源管控（Issue #829）
**关联 PRD**：[[../../product/draft/20261214-workflow-resource-scope.md]]
**关联实现计划**：[[20261214-feat-workflow-resource-scope.md]]
**关联技术提案**：[[../proposals/20261214-feat-workflow-resource-scope.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-workflow-resource-scope`
**主 PR**：[Deliay/z-agent-gear#830](https://github.com/Deliay/z-agent-gear/pull/830)
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/E0-资源进程域/00-上下文概览.md`、`01-聚合与实体.md` 与 `contracts/resource-scope.graphql`。

> 本 spec 是 [[20261214-feat-workflow-resource-scope.md]] §5/§3.5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-resource-scope.test.ts` 落地 API-WFRS1~70，夹具与 helper 收敛在 `workflow-resource-scope-support.ts`。
> 契约口径以 `contracts/resource-scope.graphql`、`workflow.graphql`、`workgroup.graphql`、`agent-controller.graphql`、`gateway.graphql`、`agent-controller-websocket.md`、`agent-session-websocket.md`、`pty-websocket.md`（本期增量）为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：沿用 `tests/api/src/agent-api/workflow.test.ts` / `workflow-continuation.test.ts` / `workgroup-stability-hardening-support.ts` 的 fake controller、`createFrontUser`、GraphQL 请求与 Redis 订阅样板，仅扩展 scope:* 命令与能力上报。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 归属/继承/默认模式 | GraphQL `instantiateWorkflow` / `createWorkgroup`；MCP admin 工具 `instantiateWorkflowFrom*`；MCP `workgroup_create`；`/mcp/control-plane` `trigger_workflow` | API-WFRS1~10 |
| Controller 能力与协议 | fake controller `register.resourceScopeCapabilities`、`Controller.resourceScopeCapabilities`、`session:command` 的 `scope:*`、`scope:result:*`、`scope:status` | API-WFRS11~20 |
| 初始化与作用域下发 | `scope:init` 时序/结果/降级/补偿；`acp:start/resume/fork/rebuild` 与 PTY 令牌/`pty:open` 双重门控 | API-WFRS21~31 |
| 资源绑定 | `Session.resourceScopeId`、`Gateway.resourceScopeId`、子流程递归绑定 | API-WFRS26~31 |
| 平台侧递归收尾与释放状态机 | 全部 DONE/手动释放/删除触发；子工作流/子工作组/会话/Gateway 收尾；CAS/幂等/失败/重试/并发/重激活 | API-WFRS32~48 |
| 删除顺序、归档、接续与对账 | 删除根流程/根工作组顺序；归档不释放+标识；`continueWorkflowInstance` 与 `staleBindings`；`scope:adopted` 对账自动补清 | API-WFRS49~61 |
| 读模型、列表边界、权限与多租户 | 详情 `ResourceScope` 字段、`resourceUnreleased`/`canRelease`/`canRetryRelease`、home/分页/summary 不装配完整 scope、团队工作区异步清理、越权/只读/错误码 | API-WFRS62~70 |

### 1.2 不在本 spec 范围

- 前端展示/交互/布局（资源面板、模式选择、归档弹窗、溢出）——由 `T-WFRS-WEB*` / `T-WFRS-WEB-B*` 覆盖。
- agent-api 状态机/读模型/平台清理纯逻辑单测、controller-api 能力归一化与 relay 单测、agent-gear ScopeManager/cgroup/Docker 代理/元数据单测——分别由 `T-WFRS1~16`、`T-WFRS-CTL1~4`、`T-WFRS-GEAR1~7` 覆盖；本 spec 只验证真实 HTTP/GraphQL/MCP/Redis/Mongo/fake controller 全链路可观测结果。
- 真实 cgroup v2 进程入域/`setsid`/nohup 清理、真实 Docker 代理打标与容器增删——由 agent-gear 单测（注入 fs/exec/http 替身）与 E2E 宿主 smoke 覆盖（本 spec 用 fake controller 驱动协议，不依赖宿主环境）。
- 60s 释放超时与 30s 初始化超时的精确墙钟等待——单测用假时钟覆盖；本 spec 用控制器离线/部分失败/畸形回执覆盖失败分支，仅保留两个固定慢用例 `API-WFRS15`（初始化超时 `~30s`）与 `API-WFRS70`（释放超时 `~60s`），均固定纳入 `RUN_SLOW=1` 慢用例组并置于套件末尾。
- `admin-api` / `cloud-controller` / `agent-controller` CLI 进程 / `admin-web`——本期零改动或由对应单测覆盖，不在 API 套件范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workflow-resource-scope.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 每个用例使用独立用户（`createFrontUser`）、独立 fake controller/工作区/工作流/工作组；禁止跨用例依赖；需要承接的用例在单用例内完成（如接续换绑）。
- 真实 agent 不参与：ACP 会话由 fake controller 的 `acp:start/resume/fork/rebuild` 回执拉起；可由 fake 主动发 `acp:prompt:start/complete` 驱动会话状态；`scope:*` 命令由 fake 按用例变体应答（成功/延迟/失败/部分失败/忽略/畸形）。
- 工作流启动/推进：使用“人类节点(HUMAN) → AI 节点(AI)”最小模板（复用 workflow.test 的 `completeHumanNode` 推进 AI 会话）；MCP 派生使用 `agent-workflow-admin-tools` / `agent-workgroup-tools` relay（复用既有 support 写法）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 Socket.IO 命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺失整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读 `resourcescopes` / `workflowinstances` / `workgroups` / `sessions` / `gateways` / `controllers`；缺失时依赖用例显式 skip 并标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | **核心用例必需** | 订阅 `session:command`/`scope:status`/`port-forward:command`，构造 scope 结果键/状态；缺失时相关用例显式 skip |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及供应商凭据/Webhook/云电脑 |
| 新增环境变量 | **无** | 本需求不新增 env；超时常量为实现常量，不假设可注入缩短 |

### 2.3 helpers（置于 `workflow-resource-scope-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, opts)` | 复用既有样板并扩展：`register` 上报 `resourceScopeCapabilities`（`supported/cgroupV2/dockerProxy/platform` 或省略/畸形变体）；监听 `scope:init`/`scope:release`/`scope:reconcile` 并记录 `scopeEvents`（含 requestId/scopeId/generation），按 opts 应答 `scope:init:result`/`scope:release:result`/`scope:reconcile:result`（可配置 `initDelayMs`、`failInitCode:'CGROUP_UNAVAILABLE'`、`ignoreScopeInit`、`failRelease:boolean`、`partialReleaseDetails`、`failReleaseByControllerKey`、`emitAdoptedScopes`）；记录 `acp:start/resume/fork/rebuild` payload（含 `resourceScopeId`）、`pty:open` payload、`git:worktree:add/remove`、`fs:remove-dir`、`acp:stop`；支持 `disconnect()` 模拟离线与重连 `adopted` | 全部 |
| `waitFor(fn, timeoutMs, label)` / `sleep(ms)` | 轮询收敛（`waitFor` 超时即失败，不用固定 sleep 替代等待） | 全部 |
| `gql(token, query, variables)` | GraphQL 请求，返回 `{data, errors}`；断言 `errors` 存在时检查 `extensions.code` 与 `message` | 全部 |
| `instantiateWorkflow(token, input)` / `queryWorkflowInstance(token, id)` / `deleteWorkflowInstance` / `archiveWorkflowInstance` / `renameWorkflowInstance` / `continueWorkflowInstance` | 工作流 GraphQL 操作；详情查询包含 `resourceScope{...}`、`resourceScopeRelation`、`isolationMode`、`resourceUnreleased` | API-WFRS1~70 |
| `createWorkgroup(token, input)` / `queryWorkgroup(token, id)` / `queryWorkgroupSummaries(token, archived?)` / `archiveWorkgroup` / `deleteWorkgroup` | 工作组 GraphQL 操作；详情/摘要含作用域与未释放字段 | API-WFRS1~70 |
| `releaseResourceScope(token, rootKind, rootId)` / `retryReleaseResourceScope(token, rootKind, rootId)` | 手动释放/重试 mutation，返回完整 `ResourceScope`；断言错误码/幂等/状态结果 | API-WFRS33~48 |
| `completeHumanNode(token, instanceId, nodeId, input?)` | 推进工作流人类节点 | 全部工作流用例 |
| `mcpCall(fake, token, sessionId, serverName, toolName, args)` | 平台 MCP relay（admin 工具 `agent-workflow-admin-tools`、`agent-workgroup-tools`、`agent-gateway-tools`、control-plane HTTP PAT 调用可复用 control-plane helper） | API-WFRS4~9/26~31 |
| `createSessionPtyToken(token, sessionId)` / `connectPtyAndOpen(token, ptyToken, ptyId)` | 通过 `/pty` 命名空间以一次性令牌连接并发 `pty:open`，观察 fake controller 收到的 `pty:open` 载荷 | API-WFRS28~30 |
| `createGatewayViaMcp(fake, token, sessionId, name, port)` | 经平台 MCP `gateway_create_endpoint` 创建 Gateway（有 `caller.sessionId`） | API-WFRS26~27 |
| `queryController(token, controllerId)` / `queryControllers(token)` | 校验 `Controller.resourceScopeCapabilities` | API-WFRS11~20 |
| `readScopeDoc(id?)` / `readScopeByRoot(kind, rootId)` / `readWorkflowDoc(id)` / `readWorkgroupDoc(id)` / `readSessionDoc(id)` / `readGatewayDoc(id)` / `readControllerDoc(id)` | `mongoose.connection.db` 直读断言事实源 | 全部 |
| `setScopeFields(id, patch)` / `setSessionStatus(id, status)` / `setControllerStatus(controllerId, status)` / `seedLegacyWorkflow(overrides)` / `seedStaleBinding(scopeId, binding)` | 仅用于构造无法由正常链路稳定产生的变体（历史/并发窗口/软删根/旧绑定失败/接续不可用门窗口），断言标注「直写模拟同一字段语义」；`setControllerStatus` 仅改 `controllers.status`，不改动 fake Socket.IO 连接（用于 API-WFRS56「DB offline 但 socket 仍可达」窗口） | API-WFRS12~70 |
| `watchRedis(channel, filter)` / `publishScopeResult(requestId, payload)` / `setScopeResult` | 订阅 `session:command`/`scope:status`/`port-forward:command`，捕获命令/事件信封与 `tunnel:close`；必要模拟结果键 | API-WFRS11~20/32~48 |
| `getWorkspaceContext(token, workspaceId)` / `createTeamWorkspace(...)` | 团队共享工作区夹具（复用 `workspace-fixtures.ts`/既有团队测试） | API-WFRS67 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；错误用例断言 `errors[0].extensions.code`（存在时）及 `message` 含契约文案；DB 为事实源，GraphQL 为被测输出；命令时序从 fake `scopeEvents`/`events` 与 Redis 订阅读取；**`waitFor` 超时即失败**。所有直写业务字段仅限本文明确列出的变体场景。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / B（团队工作区另需成员 C） | `createFrontUser()`；团队工作区复用 `workspace-fixtures.ts` 建团队租户/成员 | 全部；越权/多租户用 B/C |
| F2 | fake controller 基础能力 | `registerFakeController({capabilities:{supported:true,cgroupV2:true,dockerProxy:true,platform:'linux'}})`；应答 `acp:check`/`acp:start`/`acp:resume`/`acp:fork`/`acp:rebuild`、`git:worktree:add/remove`、`fs:remove-dir`、`acp:stop`、`pty:*`、`scope:*`；记录事件 | 全部 |
| F3 | 项目工作区 | `createWorkspace`（`/home/fake/project`，可 `isGitRepo`） | 全部 |
| F4 | 最小工作流模板/配置 | 模板 `start(HUMAN) → ai(AI, opencode)`；GraphQL `instantiateWorkflow` 创建实例（云端控制器用 `type:'cloud'` 时默认 `SUB_WORKER`；local/显式默认 `SHARED`；测试需要默认 `SUB_WORKER` 可用 fake cloud controller 或云电脑夹具） | 全部工作流用例 |
| F5 | 工作组 | `createWorkgroup`（`worktreeMode:'NONE'` 或 `'PER_MEMBER'`；创建即起 orchestrator 会话） | 工作组用例 |
| F6 | 递归子流程 | F4/F5 根下的 AI 节点会话经 MCP `instantiateWorkflowFromContent` / `workgroup_create` 派生 | API-WFRS4~6/35~37/49~50 |
| F7 | 能力变体控制器 | `registerFakeController` 变体：无 capabilities（旧版）、`supported:false`、畸形能力载荷、`failInitCode:'CGROUP_UNAVAILABLE'`、`ignoreScopeInit`、`failRelease:true`、部分失败 details、`ignoreScopeRelease` | API-WFRS11~24/40~48/70，其中 API-WFRS15/70 为 `RUN_SLOW=1` 固定慢用例 |
| F8 | 历史/普通共享数据 | 直写无新增字段的 WorkflowInstance/Workgroup/Session/Gateway；或 GraphQL 显式 SHARED 创建 | API-WFRS3/9/10/62/65 |
| F9 | 接续场景 | 两台 fake controller（A 原控制器、B 新控制器），先建 `SUB_WORKER` 根并在 A 上初始化 ACTIVE。**`continueWorkflowInstance` 受 `unavailable.ts` 不可用门约束**：① **API-WFRS56（旧域成功释放分支）**：通过白名单 `setControllerStatus(A._id, 'offline')` 直写 Mongo 使 A 通过不可用门，同时保持 A 的 fake Socket.IO 连接在线（显式标注直写模拟「DB 状态 offline 但 socket 仍可达」窗口；`continueWorkflowInstance` 执行时 A 的 socket 能收到并应答 `scope:release`）；② **API-WFRS57（标准离线分支）**：先 `A.disconnect()` 断开连接并直写 `status='offline'`（对齐 `workflow-continuation.test.ts` 的标准离线接续路径） | API-WFRS56~60 |
| F10 | 团队共享工作区 | 团队工作区 + 根工作流/工作组 + 其他成员创建的会话/Gateway（或直写归属他人但在同 scope/tenant/workspace 的文档，模拟成员产物） | API-WFRS67 |
| F11 | 旧绑定失败/软删根 | 正常接续换绑产生 `staleBindings` 失败记录；或直写 `staleBindings:[{controllerId,generation,status:'RELEASE_FAILED',error,recordedAt}]`、`status:'RELEASED'`；软删根用 `deleteWorkflowInstance`/`deleteWorkgroup` 后直读/重连对账 | API-WFRS47~48/56~61/65 |
| F12 | 列表/摘要数据集 | 20 个实例/工作组 + 混合状态 scope（ACTIVE/DEGRADED/RELEASED/失败旧绑定/无 scope） | API-WFRS63~66 |

> 通用约定：写业务状态必须走真实入口（GraphQL/MCP）；直写仅用于「历史无字段行、控制器离线/软删根、失败旧绑定、会话终态/远端状态、团队其他成员归属」等无法用正常链路稳定构造的变体，并在断言中注明直写模拟的字段语义。每个用例独立用户/控制器/工作流/工作组，禁止顺序依赖。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**仅 USER 手动根可建域；SESSION 强制继承同 scope 且同控制器；AUTOMATION 含 control-plane 不建域**；**`Shared`/普通共享模式不创建 ResourceScope 且无降级误报**；**能力缺失/不支持/初始化不可用自动 DEGRADED 且流程继续运行**；**`acp:*`/PTY 仅在 `ACTIVE && session.controllerId===scope.controllerId` 携带 `resourceScopeId`**；**单节点 DONE 不释放域、子流程终态不释放根域**；**根释放递归关闭全部子流程/成员/会话/Gateway，失败不回滚平台清理**；**`RELEASED` 状态不得存在 `RELEASE_FAILED` 的 staleBindings**；**`resourceUnreleased`/`canRelease`/`canRetryRelease` 仅由服务端派生、列表不装配完整 scope**；**只读工作区/越权零副作用**。

### 4.1 归属、继承与默认模式（API-WFRS1~10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS1 | 云电脑 USER 默认创建 `SUB_WORKER` 根 | 用 cloud fake controller 调 `instantiateWorkflow`（省略 `isolationMode`） | 返回/DB `isolationMode='SUB_WORKER'`、`resourceScopeRelation='OWNED'`、`resourceScopeId` 非空；`resourcescopes` 1 条（`rootKind='WORKFLOW'`, `rootId=实例id`, `status='NONE'`, `controllerId`, `userId/tenantId/resourceWorkspaceId` 等于实例归属，`rootName=实例名`）；`resourceScope.status='NONE'`，`resourceUnreleased=false`（按契约公式，NONE 且无失败旧绑定） |
| API-WFRS2 | 显式 `SHARED` | `instantiateWorkflow(isolationMode:'SHARED')` | `isolationMode='SHARED'`、`resourceScopeId=null`、`resourceScopeRelation=null`；`resourcescopes` 无该根行；`resourceScope=null`、`resourceUnreleased=false`；无降级提示字段/无 scope:init 命令 |
| API-WFRS3 | 非云电脑（local）默认共享 | local fake controller 调 `instantiateWorkflow` 省略模式 | 默认 `isolationMode='SHARED'` 且不建 scope 文档（F8 legacy 数据同口径） |
| API-WFRS4 | MCP 会话内派生继承同一 scope | 根工作流 ACTIVE 且 AI 节点会话内调 `agent-workflow-admin-tools.instantiateWorkflowFromContent` 创建子工作流（同控制器） | 返回子实例 `resourceScopeId === 根 scopeId`、`resourceScopeRelation='INHERITED'`、`isolationMode` 继承 `SUB_WORKER`；`resourcescopes` 仍只有 1 条；子 `resourceScope.rootId===根id` |
| API-WFRS5 | 多层嵌套继承 | 在 API-WFRS4 子流程会话内再派生孙流程 | 孙流程 `resourceScopeId` 仍等于根 scopeId、`INHERITED`；无新 scope 文档；`ResourceScope.children` 含子/孙（名称/类型/id） |
| API-WFRS6 | 跨控制器派生显式拒绝 | 根 scope `controllerId=A`；在 A 上根会话内调 `instantiateWorkflowFromContent` 目标 `controllerId=B`（B 在线） | 返回 MCP 错误 `RESOURCE_SCOPE_CONTROLLER_MISMATCH`（`content[0].text` 含 code）；无新 WorkflowInstance/ResourceScope 落库；根/会话无副作用 |
| API-WFRS7 | control-plane `trigger_workflow` 不建域 | 用 PAT 通过 `/mcp/control-plane` 调 `trigger_workflow`（cloud controller） | 实例创建成功；`isolationMode='SHARED'`（或 null 按成本契约字段）、`resourceScopeId=null`、`resourceScopeRelation=null`；`resourcescopes` 无根行；无 `scope:init` 命令 |
| API-WFRS8 | 用户建组云电脑默认子工作隔离 | cloud fake controller 调 `createWorkgroup` 省略 `isolationMode` | `isolationMode='SUB_WORKER'`、`resourceScopeRelation='OWNED'`、scope 文档 `rootKind='WORKGROUP'`、`resourceWorkspaceId===Workgroup.workspaceId`（租户工作区）、`rootName=组名`；orchestrator 会话创建时按初始化流程处理（若 fake 支持则进入 ACTIVE） |
| API-WFRS9 | 用户建组显式共享 / local 默认 | `createWorkgroup(isolationMode:'SHARED')`；以及 local controller 省略模式 | 均 `isolationMode='SHARED'`、`resourceScopeId=null`、无 scope 文档、`resourceUnreleased=false`；MCP `workgroup_create` 从无父 scope 会话派生也不建域（F8/F6） |
| API-WFRS10 | MCP `workgroup_create` 继承会话 scope | 根工作流 AI 节点会话内调 `agent-workgroup-tools.workgroup_create` | 新建工作组 `resourceScopeId===根 scopeId`、`resourceScopeRelation='INHERITED'`、`isolationMode` 同根；成员会话 `Session.resourceScopeId` 同 scopeId；无新 scope 文档 |

### 4.2 控制器能力、协议与初始化（API-WFRS11~21）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS11 | register 能力白名单归一化 | fake controller 分别以合法能力、`supported:'true'`/`1`、`platform:'evil-platform-too-long'`、缺省/畸形对象注册 | `Controller.resourceScopeCapabilities`：合法值原样落库并由 GraphQL 返回；非布尔 `supported` 归一 false/非法子对象安全缺省（不导致注册失败/不破坏握手）；缺省/旧版为 null；`controllers` DB 事实一致 |
| API-WFRS12 | 旧版/不支持控制器降级 DEGRADED | 用无 capability 或 `supported:false` 控制器实例化 SUB_WORKER 根并推进 AI 节点启动 | fake 未收到 `scope:init`；首个会话启动后 scope `status='DEGRADED'`、`degradeReason` 非空；AI 节点会话照常创建（`acp:start` 无 `resourceScopeId`）；流程可继续完成；`resourceUnreleased=true`（DEGRADED）；详情返回降级原因与 runtime=null |
| API-WFRS13 | 首个运行会话前 `scope:init` → ACTIVE | F2 正常能力根工作流推进到 AI 节点启动；fake 收到 `scope:init` 后回成功 `{cgroupV2:true,dockerProxy:true}` | 事件顺序：`scope:init` 先于 `acp:start`（fake 事件序列/Redis 时间序）；scope `status='ACTIVE'`、`runtime={cgroupV2:true,dockerProxy:true}`、`generation=1`；`acp:start.resourceScopeId===scopeId`；DB `sessions.resourceScopeId===scopeId` |
| API-WFRS14 | `scope:init` 返回 `CGROUP_UNAVAILABLE` 降级 | fake `failInitCode:'CGROUP_UNAVAILABLE'` | scope `status='DEGRADED'`、`degradeReason` 含/对应 `CGROUP_UNAVAILABLE`；`acp:start` 不带 `resourceScopeId`；Session 仍落 `resourceScopeId`；流程继续运行；不重复无限重试 init |
| API-WFRS15 | `scope:init` 无回执超时降级（固定慢用例 ~30s，置 `RUN_SLOW=1` 组末尾） | fake `ignoreScopeInit`（收到 `scope:init` 不响应）；触发首个 AI 节点启动/初始化，等待约 30s 收敛（超时阈值留 ≥5s 余量，如 `waitFor(..., 40_000)`；不得用固定短 sleep） | fake 记录到 1 次 `scope:init`（含 scopeId/requestId/generation）；约 30s 后 scope 收敛 `DEGRADED`、`degradeReason` 非空；流程不永久阻断，随后会话仍可创建（`acp:start` 无 `resourceScopeId`）且流程可继续；不得出现 GraphQL/mutation 崩溃；精确超时常量另由 `T-WFRS4`/`T-WFRS7` 假时钟单测锁定 |
| API-WFRS16 | init 成功 CAS 失败补偿释放 | fake 收到 `scope:init` 后延迟回执；期间并发触发根释放（全部 DONE/手动释放），使 scope 进入 RELEASING/RELEASED 后再回 init success | fake 记录到额外的幂等 `scope:release`（即使 scope 已 RELEASED 也补偿重发，不被幂等短路跳过）；最终无 ACTIVE 孤儿域；最终状态按释放流程收敛（RELEASED 或 RELEASE_FAILED，不回到 ACTIVE） |
| API-WFRS17 | `scope:release` 幂等/缺失成功 | 手动释放 ACTIVE 域，fake 回 `success:true`；随后重复调用 release/retry 或以 fake 模拟 `SCOPE_NOT_FOUND` | 首次发 1 次 `scope:release` 带 scopeId/requestId/controllerId；状态 RELEASED；重复调用返回当前 RELEASED 不重复发命令/不报错；fake 回 `SCOPE_NOT_FOUND` 视为成功收敛 RELEASED |
| API-WFRS18 | 非法 scopeId 拒绝且回错误结果 | 向 Redis `session:command` 发布 `{"type":"scope:init","requestId":"bad1","controllerId":A,"scopeId":"../../etc"}`（或非 hex） | controller-api 不向 fake socket emit `scope:init`；写 `scope:result:bad1` 为失败结构（EX 60）并发布 `scope:status` 错误事件；fake 无 scope 事件；无文件/路径副作用 |
| API-WFRS19 | 结果键 EX 60 与状态事件信封 | fake 对 `scope:init` 回执成功/失败（含 runtime/details）；订阅 `scope:status` 与检查 Redis 结果键 | `scope:result:{requestId}` 为 JSON 且 TTL >0 且 ≤60s；`scope:status` 信封含 `controllerId/scopeId/requestId/success/error?(runtime?/details?)` 与 `_meta.traceparent`（若请求带 traceparent）；非法/未知事件不入库 |
| API-WFRS20 | 离线控制器命令回失败结果 | 先让 fake controller 断开/离线，再触发手动释放 ACTIVE 域 | `scope:release` 无法下发或下发失败；scope 收敛 `RELEASE_FAILED` + `releaseError` 含离线/不可用原因；平台侧资源仍清理；结果键/状态事件有失败记录；不抛 mutation 错误 |
| API-WFRS21 | 控制器能力读模型与旧版兼容 | 分别用支持/不支持/旧版控制器注册后查 `controllers`/`controller(id)` | 支持者返回完整 `{supported:true,cgroupV2,dockerProxy,platform:'linux'}`；旧版返回 null；不支持的字段不误报 true；既有字段（`ptyAvailable` 等）不变 |

### 4.3 作用域下发与资源绑定（API-WFRS22~31）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS22 | 单节点 DONE 不释放、后台资源继续 | 根工作流 AI 节点会话 ACTIVE；完成该节点（`completeHumanNode`/MCP complete） | 节点会话被关闭（`acp:stop`/DB ended）；scope 仍 `ACTIVE`；fake **未收到** `scope:release`；`resourceUnreleased=true`；下一节点/子流程启动仍可复用同 scope |
| API-WFRS23 | 跨节点复用同 scope | F4 多 AI 节点链：节点 A 启动（scope 初始化 ACTIVE）→ 完成 → 节点 B 启动 | 节点 B 的 `acp:start.resourceScopeId===scopeId`；`scope:init` 仅 1 次；`Scope.generation` 不变；scope 保持 ACTIVE |
| API-WFRS24 | `acp:resume` / `acp:rebuild` 双重门控透传 | ACTIVE 匹配控制器下触发节点 rework/resume 与 checkpoint rebuild（或直接由 API 操作触发 `acp:resume`/`acp:rebuild`） | fake 收到的 `acp:resume`/`acp:rebuild` payload 均含 `resourceScopeId===scopeId`；然后直写 scope `DEGRADED` 再触发 resume/rebuild：payload **不含** `resourceScopeId`，但 Session DB 仍保留 scopeId，操作不因此失败 |
| API-WFRS25 | `acp:fork`/普通/接力会话不带域 | 对工作流节点会话执行 fork；创建普通 GraphQL session（带/不带工作区） | fork/普通会话 `Session.resourceScopeId=null`；`acp:start`/`acp:fork` payload 无 `resourceScopeId`；不创建/不引用 scope；无 scope 副作用 |
| API-WFRS26 | Gateway 从调用会话继承 scope | 在 ACTIVE 根工作流节点会话内调 MCP `gateway_create_endpoint(name,port)`；在普通会话内调同工具；再创建 GraphQL `createGateway` | 工作流会话创建的 Gateway DB/GraphQL `resourceScopeId===scopeId`；普通/GraphQL 创建为 null；`Gateway.endpoint` 仍由服务端派生；不改变既有端口校验/上限 |
| API-WFRS27 | Gateway 清理归属检测（配合释放） | 根 scope 下根会话与孙子流程会话各建 1 个 Gateway；按 scopes 过滤 | 两条 Gateway 均 `resourceScopeId===scopeId`；不同 scope/普通 Gateway `resourceScopeId` 不同；既有 `gateways(controllerId)` 鉴权口径不变（他人不可见） |
| API-WFRS28 | PTY 令牌/`pty:open` 双重门控（ACTIVE 匹配） | ACTIVE 匹配控制器下调用 `createSessionPtyToken(sessionId)`；连接 `/pty` 并发 `pty:open` | fake controller 收到 `pty:open` 含 `resourceScopeId===scopeId`；Session scopeId 不变；PTY 不新建资源台账；旧令牌/旧路径兼容 |
| API-WFRS29 | PTY 门控失败（DEGRADED/失配） | 将 scope 置 `DEGRADED`（或接续换绑后旧控制器存量会话）后申请 PTY 令牌并 `pty:open` | 令牌签发成功（既有能力为 true 时）；fake 收到 `pty:open` **不含** `resourceScopeId`；PTY 仍按普通模式可用；不报 `SPAWN_FAILED`/不阻断 |
| API-WFRS30 | 会话关闭与 scope 关系 | 关闭工作流节点会话/普通会话；随后释放 scope | 关闭单个会话不改变 scope 状态、不发 `scope:release`；释放 scope 时平台侧递归关闭剩余未结束会话并发送 `acp:stop`（含 `suppressFallback` 语义不触发节点自动重试）；PTY 随域销毁由 fake/执行侧验证（API 仅断言无额外台账） |
| API-WFRS31 | 解析/读取字段 | 单节点 DONE/子流程创建/工作组创建后查询 GraphQL `workflowInstance`/`workgroup`/`workflowInstances`/`workgroupSummaries` | 详情返回 `resourceScope{...}` 全字段且无宿主路径；列表项返回 `resourceScopeRelation`/`isolationMode`/`resourceUnreleased` 但不返回 `resourceScope` 详情（不装配）；`WorkgroupSummary` 返回 `resourceUnreleased`；DB 与返回一致 |

### 4.4 整体释放、状态机、失败与重试（API-WFRS32~48）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS32 | 根全部节点 DONE 自动释放 | F4 工作流（有 Worktree）完成全部节点 | 完成落库后 scope 自动进入 `RELEASING→RELEASED`；fake 收到 `scope:release`；`releasedAt` 非空、`releaseReason='WORKFLOW_FINISHED'`、`releaseAttempts>=1`；`resourceUnreleased=false`；根 Worktree 路径/目录仍保留（fake 无 remove 命令）；PR 注销 hook 同时生效（如种有 PR handler 行则已注销） |
| API-WFRS33 | 节点 FAILED / 人工等待不自动释放 | 工作流节点手动 fail/停在人类节点 READY；等待一短暂窗口 | scope 保持 `ACTIVE`/`NONE`；无 `scope:release`；`resourceUnreleased` 按状态展示；无自动清理 |
| API-WFRS34 | 手动释放 ACTIVE 根 | 根 ACTIVE 时用户 A 调 `releaseResourceScope('WORKFLOW', rootId)` | 返回最新 `ResourceScope` 且 `status` 最终 `RELEASED`；fake 收到 `scope:release`；`releaseReason='MANUAL'`；平台侧会话/Gateway 收尾（见 API-WFRS35/37）；审计日志含 userId/tenantId/scopeId/结果（可检查日志或响应） |
| API-WFRS35 | 根释放递归收敛子流程/子工作组 | 根 scope 下：孙子工作流有 RUNNING AI 节点 + 未结束会话；子工作组有 ACTIVE 成员与未结束会话 | 释放后：子工作流 RUNNING/REWORK 节点 `FAILED`、`failInfo.source='RESOURCE_SCOPE_RELEASED'`、`failInfo.reason` 指向根资源释放、自动重试排期清空；子工作组活跃成员 `state='DESTROYED'`（HUMAN 保持）、会话关闭、组 `status='ARCHIVED'`/`archivedAt` 非空；所有 scope 下未结束会话 ended；Worktree 不删除；根 scope 最终 RELEASED |
| API-WFRS36 | 释放删除全部关联 Gateway 并断隧道 | 根+子流程会话创建多个 Gateway；订阅 `port-forward:command` | 释放后 scope 下 Gateway 全部删除（DB 无行）；每个 Gateway 对应 `tunnel:close` 命令（含 controllerId/port）；无关 scope/宿主 Gateway 不受影响；`ResourceScope.gateways=[]` |
| API-WFRS37 | 释放失败状态化（控制器离线） | 根 ACTIVE 且有会话/子流程/Gateway；令控制器离线后调 `releaseResourceScope`（或全部 DONE） | 平台侧清理全部完成（会话 ended、子流程收敛、子组归档、Gateway 删除）；scope `status='RELEASE_FAILED'`、`releaseError` 非空（离线/超时/不可用）、`releaseAttempts` 递增；mutation 不抛 GraphQL 错误，返回状态对象；`resourceUnreleased=true`；`canRetryRelease=true` |
| API-WFRS38 | 释放失败重试成功 | API-WFRS37 后控制器恢复在线，点击/调用 `retryReleaseResourceScope` | scope 重新进入 `RELEASING→RELEASED`（`releaseReason='RETRY'`/`releaseAttempts` 增）；fake 再收到 `scope:release`；平台侧清理幂等不重复副作用（无重复会话/无额外 Gateway 命令）；`releaseError=null`、`releasedAt` 更新；`canRelease=false`/`canRetryRelease=false` |
| API-WFRS39 | 控制器部分清理失败 | fake 对 `scope:release` 回 `{success:false,error:'SCOPE_RELEASE_FAILED',details:{cgroupKilled:true,containersRemoved:1,networksRemoved:0,...}}` | scope 收敛 `RELEASE_FAILED`、`releaseError` 含可读错误/部分失败信息；平台侧清理不回滚；重试时再次发 `scope:release` 幂等补清剩余项；成功后 RELEASED |
| API-WFRS40 | 并发/重复手动释放幂等 | 对 ACTIVE 根并发 5 次 `releaseResourceScope`（全部发起后等待） | 全部请求成功返回（状态一致最终 RELEASED/RELEASING/RELEASE_FAILED，无 GraphQL 异常）；fake 仅收到 1 次有效 `scope:release`（或全部为同一 requestId 幂等；不重复执行平台清理命令）；无重复 `tunnel:close`/会话关闭冲突 |
| API-WFRS41 | 非 ACTIVE/DEGRADED 手动释放拒绝 | 对 NONE、PROVISIONING（直写模拟在途）、RELEASING、RELEASED 状态调 `releaseResourceScope` | `INVALID_STATE`（RELEASING/RELEASED 幂等返回当前状态不抛错）；无新命令/无状态变化；目标非根（子流程/子工作组/共享模式）返回 `RESOURCE_SCOPE_NOT_ROOT` |
| API-WFRS42 | `RELEASED` 重新激活新建域（含 resume/acp:rebuild 路径） | **可执行前置**：构造含 2 个 AI 节点（或 1 个失败待恢复 AI 节点）的根工作流，**不全部 DONE（`finishedAt` 仍 null）**；先通过 `releaseResourceScope` 手动释放使其收敛 `RELEASED`；再分别覆盖：① 推进下一 AI 节点启动（`create`）；② `restartNode`；③ `ORIGINAL_SESSION` 返工/复工触发 `sessionService.resume`；④ checkpoint `acp:rebuild` 重建 | `ensureProvisioned` 在 create/resume/acp:rebuild 路径触发 `RELEASED→PROVISIONING→ACTIVE`、`generation` 递增（旧 generation+1）；fake 收到带新 generation 的 `scope:init`（不复用旧宿主域运行态）；新会话/acp:resume/acp:rebuild payload 带新域 `resourceScopeId`；随后完成全部节点触发自动释放再次收敛 `RELEASED`（`finishedAt` 此时才首次写入）；不依赖清空 `finishedAt`/完成实例 restart 的不可行构造 |
| API-WFRS43 | DEGRADED 释放仅平台侧 | 根 scope DEGRADED 且有会话 + Gateway；无失败旧绑定；调释放 | 不发 `scope:release`（无宿主域）；平台侧会话关闭/Gateway 删除；直接收敛 `RELEASED`、`releaseReason='MANUAL'`；`releasedAt` 非空；`resourceUnreleased=false` |
| API-WFRS44 | DEGRADED/NONE 带失败旧绑定不可直接 RELEASED | 构造 scope `status='DEGRADED'` + `staleBindings` 含 `RELEASE_FAILED`（旧 controller 在线/离线）；触发根释放/重试 | 旧控制器离线时最终 `RELEASE_FAILED`（不能因当前无宿主域直接 RELEASED）；旧控制器在线并向其发 `scope:release` 成功后才 `RELEASED`，对应 staleBinding 变 `RELEASED` |
| API-WFRS45 | ACTIVE 带失败旧绑定：手动 retry 仅清旧绑定 | scope `ACTIVE` 当前域正常，`staleBindings` 有旧控制器失败记录；旧控制器恢复在线；调 `retryReleaseResourceScope` | 成功：仅向旧控制器发 `scope:release`（不向当前 ACTIVE 控制器发 release、当前域保持 ACTIVE 且 runtime 不变）；staleBinding 状态 `RELEASED`、error 清空；`canRetryRelease` 变 false；`resourceUnreleased` 仍 true（当前 ACTIVE） |
| API-WFRS46 | 并发点击重试旧绑定单飞 | scope ACTIVE + 1 条失败旧绑定；并发 3 次 `retryReleaseResourceScope` | 全部请求成功；旧控制器仅收到 1 次有效 `scope:release`（singleflight）或幂等同 requestId；staleBindings 数组不丢其他条目、不被覆盖写冲突；最终旧绑定 `RELEASED`/失败原因正确；无 `RELEASE_FAILED` 残留于 RELEASED 状态 |
| API-WFRS47 | 释放失败后 `RELEASED` 不变量 | 构造 `RELEASE_FAILED` 当前域 + 1 条 `staleBindings RELEASE_FAILED`；旧控制器仍离线；只释放当前域/重试 | 最终状态必须 `RELEASE_FAILED`（不得 `RELEASED`）；`releaseError` 反映旧绑定失败；`resourceUnreleased=true`；`staleBindings` 失败条目与 error 保留；服务端 `canRetryRelease=true`（RELEASE_FAILED 分支） |
| API-WFRS48 | `RELEASED` 不变量与 stale 数组更新 | 对含多条 staleBindings（RELEASED/RELEASE_FAILED 混合）的 scope 重试，旧控制器在第一次失败、第二次成功 | 条目按 `controllerId+generation` 精确更新目标条目；其他条目与顺序不变；成功后全部 RELEASED 且状态才收敛 RELEASED；失败期间保留失败条目 error |

### 4.5 删除引用顺序、归档、接续与对账（API-WFRS49~61）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS49 | 删除根工作流：先释放域再清 Worktree | 根工作流有 Worktree + ACTIVE scope；调 `deleteWorkflowInstance`；fake 记录事件顺序（scope:release、`git:worktree:remove`/`fs:remove-dir`、`acp:stop`） | 先发生平台侧收尾（会话停止/子流程收敛/Gateway 删除）→ `scope:release` → 再发生 Worktree 移除命令；`scope.status='RELEASED'`、`releaseReason='WORKFLOW_DELETED'`；实例 `deletedAt` 非空；Worktree 已清理；无额外 `scope:release` 重复 |
| API-WFRS50 | 删除根工作流控制器离线降级 | 同上但控制器离线 | 实例仍成功软删（`deletedAt` 非空）；平台侧收敛正常完成；scope `RELEASE_FAILED` + `releaseError`；Worktree 清理按既有路径尝试，失败时 `worktreeCleanupFailed=true`；不阻塞软删；控制器重连后由对账自动补清（配合 API-WFRS59） |
| API-WFRS51 | 子流程删除不触发根释放 | 根 ACTIVE 下子工作流/子工作组（INHERITED）调用 delete | 子实体删除成功；根 scope 保持 ACTIVE；fake **未收到** `scope:release`；根/兄弟子流程会话与 Gateway 保留；无根状态变化 |
| API-WFRS52 | 删除根工作组顺序与 destroyWorktrees | 根工作组 SUB_WORKER + Worktree + ACTIVE scope；调 `deleteWorkgroup(destroyWorktrees:true)` | 平台侧收尾（归档成员会话/子组收敛）→ `scope:release` → Worktree 清理命令顺序；实例软删；scope `RELEASED`、`releaseReason='WORKGROUP_DELETED'`；无重复（与既有 archiveGroup 幂等）；`deleteWorkgroup(destroyWorktrees:false)` 不产生 Worktree remove 命令但仍执行释放 |
| API-WFRS53 | 归档不自动释放 + 资源未释放标识（仅 OWNED 根） | 根工作流/根工作组 ACTIVE 且其下存在 INHERITED 子工作流/子工作组时调 `archiveWorkflowInstance(archived:true)` / `archiveWorkgroup`（`destroyWorktrees:false`）；并归档子流程做对照 | 根归档成功；根 scope 保持 ACTIVE；无 `scope:release`；根 `resourceUnreleased=true` 持续；已归档根详情仍可查询 scope 与手动释放入口；**同 scope 的 INHERITED 子工作流/子工作组 `resourceUnreleased === false`（即使根 ACTIVE）**，不因继承 scopeId 触发归档提醒/未释放徽标；普通共享/已释放根 `resourceUnreleased=false` 且归档无提醒数据依据 |
| API-WFRS54 | 归档后手动释放收敛 | API-WFRS53 的已归档根（流程与工作组）调 `releaseResourceScope` | 释放成功 `RELEASED`；`resourceUnreleased=false`；归档状态保持 archived；已归档实例/组详情仍可见（不因释放隐藏）；Worktree 未删除 |
| API-WFRS55 | 归档工作组 `destroyWorktrees` 与未释放并存 | 根工作组 ACTIVE scope + Worktree；调 `archiveWorkgroup(destroyWorktrees:true)`（前端次级提示为前端行为，此处验证后端不阻断/不自动释放） | 归档成功；scope 仍 ACTIVE/未释放（除非既有归档清理失败只影响 Worktree 标记）；Worktree 清理尝试/结果按既有 `cleanupState`（成功 REMOVED 或失败保留错误）；不因未释放阻断归档；无 scope:release |
| API-WFRS56 | 接续换绑新控制器：旧域成功释放并切新域（DB offline + socket 可达窗口） | 根 SUB_WORKER 在控制器 A 已 ACTIVE；按 F9 ① 通过白名单直写 `setControllerStatus(A._id,'offline')` 使实例通过 `unavailableReason='CONTROLLER_OFFLINE'` 不可用门，**同时保持 A 的 fake Socket.IO 连接在线并应答 `scope:release` 成功**（标注：直写模拟 DB offline 但宿主 socket 仍可达窗口）；调 `continueWorkflowInstance` 换绑到控制器 B（B 支持能力） | 接续成功（不被「工作流实例当前可用，无需接续」拒绝）；旧控制器 A socket 收到 `scope:release` 并成功回执；scope `controllerId=B`、`runtime=null`、`status='NONE'`、`isolationMode` 保持 `SUB_WORKER`、`generation` 递增；`staleBindings` 记录 A 为 `RELEASED`；随后 B 上节点会话启动按需 `scope:init` 新域（generation 为当前值）；`WorkflowInstance.continuationHistory` 正常；根/实例 scopeId 不变 |
| API-WFRS57 | 接续换绑旧控制器离线：stale 失败保留提示（标准离线路径） | 前同 F9 ②：A 已 ACTIVE；先 `A.disconnect()` 断开连接并直写 `controllers.status='offline'`（对齐 `workflow-continuation.test.ts`）；调 `continueWorkflowInstance` 换绑到控制器 B | 接续成功；`staleBindings` 含 A `RELEASE_FAILED` + error；scope `controllerId=B`、`status='NONE'`、`runtime=null`、generation 递增；`resourceUnreleased=true`；`canRetryRelease=false`（严格按契约：NONE 且非 ACTIVE/DEGRADED/RELEASE_FAILED；见 §5.3 已知窗口）；详情返回来源控制器/失败原因；不阻断接续 |
| API-WFRS58 | 接续后旧控制器存量派生流程/会话边界 | 接续前 A 上已有 INHERITED 子工作流及其 AI 会话；接续后 A 上子流程再起/恢复会话（A 仍可运行旧控制器进程） | 子流程 `resourceScopeId` 不变；旧会话/新会话的 `acp:start`/`acp:resume` payload **不含** `resourceScopeId`（`scope.controllerId=B !== session.controllerId=A`）；会话 DB 保留 scopeId；按普通共享运行不报启动失败；B 上新会话 `acp:start` 含 `resourceScopeId`（ACTIVE 新域后） |
| API-WFRS59 | 接续后旧控制器恢复：手动重试/根释放自动重试旧绑定 | API-WFRS57 场景 A 恢复在线后分两分支：① 先让 B 上起会话使 scope 进入 `ACTIVE`/`DEGRADED`（`canRetryRelease=true`），调用 `retryReleaseResourceScope` 仅重试旧绑定；② 或直接触发根释放（全部 DONE/删除）由释放编排重试旧绑定 | ① A 收到 `scope:release` 成功，对应 staleBinding 变 `RELEASED`、error 清空；不向 B 当前域发销毁命令（仍 ACTIVE/DEGRADED）；`resourceUnreleased` 按当前域状态保持 true；旧控制器残留提示消失；② 根释放后 A 被重试清理成功则对应 staleBinding `RELEASED`，根 scope 按当前域与旧绑定清理结果收敛 `RELEASED` 或 `RELEASE_FAILED`；无静默忽略 |
| API-WFRS60 | `scope:adopted` 对账（含空清单 `{scopes:[]}`）：根仍活跃 KEEP vs 根已终态/软删/本地缺失自动收敛 | ① fake controller 上报 adopted 含活跃根 scope → 平台保留/更新 runtime，不下发 release；② 根已软删（`deleteWorkflowInstance` 后离线失败）或已完成/RELEASED/RELEASING 的本地域上报 adopted；③ **控制器重连上报 `scope:adopted({scopes:[]})`**（模拟主机重启后 `~/.zag/workflow-scopes` 为空）：平台存在 ACTIVE scope 但本地无接管且无存活域 | ① 活跃根 scope 保持 ACTIVE/不变不误杀；② 对终态/软删根自动下发 `scope:release`；成功收敛 scope RELEASED（或保留失败原因），无需详情页手动点击（软删根不可见也能补清）；③ **空清单 adopted 同样触发对账**：平台 ACTIVE 但本地未接管的域收敛 `DEGRADED` 并记录原因（不误判为释放失败/不静默忽略）；`RELEASE_FAILED`/旧绑定补清逻辑仍执行并可由 `SCOPE_NOT_FOUND` 幂等成功收敛 |
| API-WFRS61 | `scope:adopted` 对账：当前 `RELEASE_FAILED` 与匹配本控制器失败旧绑定自动补清（含空清单） | 构造当前控制器 `status='RELEASE_FAILED'` 的 scope；以及 scope ACTIVE 但 `staleBindings` 中匹配本控制器 `RELEASE_FAILED`（含另一旧控制器仍失败的条目）；分别以带清单与 `scope:adopted({scopes:[]})` 重连上报 | 控制器重连上报 adopted（含空清单）后：匹配本控制器且失败的域/旧绑定自动收到幂等 `scope:release`（即使本地清单为空）；成功项收敛（当前域按规则转 RELEASED 或旧绑定转 RELEASED，`SCOPE_NOT_FOUND` 视为成功）；无关控制器失败旧绑定保留失败原因；失败保留/刷新 error，不静默丢弃；不误发 release 给仍活跃且本控制器不匹配的其他域 |

### 4.6 读模型、列表性能、权限与多租户（API-WFRS62~70）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFRS62 | 详情 ResourceScope 读模型 | 准备 ACTIVE 根 scope：2 个未结束会话 + 1 个 ended、1 个子工作流+1 个子工作组、2 个 Gateway、`staleBindings` 1 成功 1 失败（controllerId 对应已删除/现存控制器） | GraphQL `resourceScope` 返回：`activeSessionCount=2`；`children` 含两类摘要（kind/id/name）；`gateways` 含名称/端口/服务端 endpoint；`rootName` 为根当前最新名称（调用 `renameWorkflowInstance` 后即时反映，不依赖 scope 快照更新）；`staleBindings` 按 `recordedAt` 升序、失败条目含 `error`、`controllerName` 存在/缺失 null；无 `cgroupPath/tmpPath/proxySocket` 等宿主路径字段；`runtime` 仅 ACTIVE 非空且仅 `{cgroupV2,dockerProxy}`；`canRelease=true`、`canRetryRelease=true`（ACTIVE+失败旧绑定） |
| API-WFRS63 | 派生布尔单一口径矩阵（含 OWNED 限定） | 直写/真实构造各状态 scope（NONE/PROVISIONING/ACTIVE/DEGRADED/RELEASING/RELEASED/RELEASE_FAILED）× staleBindings 成功/失败组合，查询 `WorkflowInstance.resourceUnreleased`、`Workgroup.resourceUnreleased`、`WorkgroupSummary.resourceUnreleased`、`ResourceScope.canRelease/canRetryRelease`；并对比同 scope 的 `OWNED` 根与 `INHERITED` 子流程/子工作组 | 逐格与契约公式一致：`resourceUnreleased = status∈{PROVISIONING,ACTIVE,DEGRADED,RELEASING,RELEASE_FAILED} || stale 失败`；`canRelease = status∈{ACTIVE,DEGRADED}`；`canRetryRelease = status===RELEASE_FAILED || (status∈{ACTIVE,DEGRADED} && stale 失败)`；`NONE` 无失败旧绑定→false；`RELEASED` 不得有失败旧绑定；**`INHERITED` 子流程/子工作组 `resourceUnreleased === false`（与 OWNED 状态无关）**；服务端派生值与前端无关 |
| API-WFRS64 | 列表/home/summary 不装配完整 scope 且批量派生 | 准备 F12 多实例/多组数据（含不同 scope 状态）；依次查询 `workflowInstances` 分页（选择 `resourceUnreleased` + 轻量字段）、`homeOverview.workflowInstances`（选择 `resourceUnreleased`）、`workgroupSummaries` | 返回项含正确 `resourceUnreleased`；查询选择集若未请求 `resourceScope` 则不包含完整 `ResourceScope` 数据（GraphQL 字段选择器/响应形状）；列表查询次数固定/批量（无 N+1；可用日志/耗时/DB profiler 或 tracer 断言非逐条查询）；`homeOverview`/summary 响应体积不随子孙流程/消息数线性增长；分页排序/游标口径不变 |
| API-WFRS65 | 历史数据兼容读取 | F8 直写无 `resourceScopeId/resourceScopeRelation/isolationMode` 的 WorkflowInstance/Workgroup/Session/Gateway；查询详情/列表/`ResourceScope` 字段 resolve | 不报错；`isolationMode` 按 null/缺省读为 `SHARED`/null 展示（契约口径）；`resourceScope=null`、`resourceUnreleased=false`；`ResourceScope` 查询不误建文档；普通流程/工作组完成/归档/删除行为不变 |
| API-WFRS66 | 多租户/工作区可见性与越权 | 用户 B 调用 `releaseResourceScope`/`retryReleaseResourceScope`/查询 A 的 `workflowInstance(id)`/`workgroup(id)`/`workgroupSummaries`；跨租户/跨工作区直接 ID | B 查询返回 null/空列表（不泄露存在性）；释放/重试返回 `NOT_FOUND`（不泄露根存在性）；零副作用（无命令、无状态变更、无清理）；A 的同租户/同工作区其他成员按既有工作区可见性可读/不可越权；控制器能力读取不泄露他人 |
| API-WFRS67 | 团队共享工作区后台清理不漏清不越界 | F10：团队共享工作区根 scope，成员 B/C 产生会话（`Session.userId` 为 B/C）与 Gateway（`userId` 为 C）；触发释放（全 DONE/手动） | 按 `resourceScopeId+tenantId+resourceWorkspaceId`（Gateway 仅 tenantId）清理全部成员的会话/Gateway（即使 userId ≠ 根创建者）；事务/清理调用未报 `Session not found`/`internal error`；其他租户/工作区同 controller 的会话/Gateway 不受影响；无跨租户越界写入 |
| API-WFRS68 | 未登录/写权限/只读工作区零副作用 | ① 无 token 调用 release/retry 与新增字段查询；② 全局只读工作区（type=global + role=developer）调用 `instantiateWorkflow` 创建 SUB_WORKER、`createWorkgroup`、`releaseResourceScope`、`retryReleaseResourceScope`、`delete/archive` | ① 未登录 `errors[0].message='Not authenticated'`；② 写操作统一 `global workspace is read-only`（mutation errors）；无 ResourceScope/实例/工作组落库；无 scope 命令/无状态变化/无清理副作用；查询只读仍可用 |
| API-WFRS69 | GraphQL mutation 错误码与幂等返回 | 子流程/普通共享模式根调用 release/retry；不存在 rootId；非法 rootKind；重复调用已 RELEASED/RELEASING 根 | 期望错误 `RESOURCE_SCOPE_NOT_ROOT` / `NOT_FOUND` / GraphQL 枚举校验错误（rootKind 非法）/ `INVALID_STATE`（不合状态）；`extensions.code` 对应；RELEASING/RELEASED 幂等返回当前 scope 对象不报错；无未显式断言的额外 `errors` |
| API-WFRS70 | （慢用例 ~60s，置套件末尾）释放回执超时收敛 | ACTIVE 根；fake `ignoreScopeRelease`（收到命令但不回 `scope:release:result`）；调 `releaseResourceScope`/触发释放 | 约 60s（留 ≥5s 余量，如 `waitFor(..., 70_000)`）后 scope 收敛 `RELEASE_FAILED`，`releaseError` 反映超时/控制器不可用；平台侧清理已完成不回滚；mutation 不抛错（若同步返回 RELEASING 随后轮询收敛也可）；重试可用；不做固定 sleep 断言 |

### 4.7 未单独列出的单测覆盖（避免 API 套件过长）

- 30s 初始化超时精确收敛、部分失败 details 的逐项计数、cgroup/Docker 真实执行、控制器能力字段类型白名单细节由 `T-WFRS4`/`T-WFRS7`/`T-WFRS-CTL1`/`T-WFRS-CTL2`/`T-WFRS-GEAR1~7` 覆盖；本 spec 仅在 API 层验证端到端可观测状态与关键命令时序。
- 初始化 30s 超时的确定性执行口径：`API-WFRS15` 为固定慢用例（约 30s），与 `API-WFRS70`（约 60s）一并纳入 `RUN_SLOW=1` 慢用例组并置于套件末尾（常规套件 skip 并标注）；精确 30s/60s 常量另由 `T-WFRS4`/`T-WFRS7` 以假时钟单测锁定，不使用条件式「若执行」断言。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. 非 USER 入口（SESSION 派生的无父域/自动/AUTOMATION/control-plane `trigger_workflow`）创建了新的 `ResourceScope`，或派生子流程/子工作组未继承根 scopeId，或跨控制器派生未被 `RESOURCE_SCOPE_CONTROLLER_MISMATCH` 拒绝。
2. 显式 `SHARED` 或 local 默认共享创建了 `ResourceScope`，或展示/返回降级误报；普通流程仍产生 scope 命令。
3. 能力不支持/畸形/旧版控制器未收敛 `DEGRADED`（或错误阻断流程/下发 scope:init）；能力字段归一化未严格白名单（字符串 true 被当 true、非法 platform 入库）。
4. `scope:init` 未在首个运行会话 `acp:start` 之前发出/等待，或 init 成功但 scope 未 ACTIVE/generation 未递增，或 init 失败未降级仍下发 `resourceScopeId`。
5. `ensureProvisioned` CAS 失败后未补偿重发幂等 `scope:release`（包括已 RELEASED 时被幂等短路跳过），存在孤儿宿主域风险。
6. `acp:start/resume/fork/rebuild` 或 PTY 令牌/`pty:open` 在不满足 `ACTIVE && session.controllerId===scope.controllerId` 时携带 `resourceScopeId`；或在满足时遗漏携带。
7. 单节点 DONE 触发了 scope 释放；子流程/子工作组自身完成/归档/删除触发了根释放；节点失败/人工等待/归档触发了自动释放。
8. 根释放未递归收敛子工作流节点（FAILED + source `RESOURCE_SCOPE_RELEASED`）/子工作组成员（DESTROYED，HUMAN 例外）/未结束会话/Gateway（删除+tunnel:close），或删除了 Worktree。
9. 释放失败被当作 mutation 异常抛出而不是返回 `RELEASE_FAILED + releaseError`；失败时平台侧已完成清理被回滚/重复执行。
10. `RELEASED` 状态存在 `RELEASE_FAILED` 旧绑定；`DEGRADED`/`NONE` 带失败旧绑定直接收敛 RELEASED；ACTIVE/DEGRADED retry 旧绑定时销毁了当前域，或并发重试重复下发/数组条目相互覆盖。
11. `resourceUnreleased`/`canRelease`/`canRetryRelease` 与服务端单一派生公式不一致；前端/调用方需要自行拼接状态；列表/home/summary 装配完整 ResourceScope 或出现 N+1/随子流程数量线性查询。
12. `rootName` 未反映根改名后的最新名称；`staleBindings`/runtime 暴露了 `cgroupPath/tmpPath/proxySocket` 等宿主敏感路径；`controllerName` 缺失未归一 null。
13. 删除根流程/根组时顺序不是「平台收尾 → 控制器 scope:release → Worktree 清理」；控制器离线时删除被阻断或未保留 `worktreeCleanupFailed`/`RELEASE_FAILED`；删除失败未保持软删。
14. 接续换绑未更新 controllerId/runtime/status NONE/generation/保留 isolationMode；旧控制器失败未记录 `staleBindings RELEASE_FAILED` 或无提示；旧控制器存量会话误下发新/旧 controller scopeId 导致启动失败；`scope:adopted` 对账未自动补清当前 `RELEASE_FAILED` 域或匹配失败旧绑定（含软删根），或误杀活跃域。
15. 团队共享工作区后台清理按根创建者 userId 过滤导致漏清其他成员会话/Gateway，或清理越界到其他租户/工作区。
16. 未登录/越权/只读工作区未被拒绝或产生任何副作用（命令/状态/DB 写入/清理）。
17. 结果键/状态事件格式或 TTL 不符（非 JSON/无 EX 60/缺字段），非法 scopeId 仍向控制器 emit，或控制器离线未回错误结果/状态。
18. 使用固定 `sleep` 替代 `waitFor`、断言依赖前序用例状态、直写非白名单业务字段；响应含未显式断言的 GraphQL `errors`；错误断言仅模糊匹配而非 code/message/字段值。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（禁止依赖前一用例创建的实例/工作组；需要承接的在单用例内构造并在 `beforeEach` 重建 F2/F3）。
- **共享状态污染**：用户/控制器/工作区/流程/工作组未按用例隔离，导致串行重跑失败；fake controller 未在 `afterEach` 断开清理、Redis 订阅未关闭、结果键残留导致串用例。
- **直写越界**：除「历史无字段行、控制器离线/软删根、失败旧绑定、scope 状态/会话状态直写模拟、团队其他成员归属」外，直写业务字段（节点/流程步骤/消息/成员等）视为越界。
- **命令时序不可判定**：fake controller 未记录 `scopeEvents`/`acp:payloads`/`events` 或未订阅 `session:command`/`port-forward:command`/`scope:status`，导致时序与命令断言失效。
- **前置缺失**：`MONGODB_URI`/`REDIS_URL` 缺失时依赖用例必须显式 skip 并标题标注「(需 MONGODB_URI / REDIS_URL)」，不得静默通过；`INTERNAL_API_TOKEN` 缺失整套显式失败。
- **时间阈值滥用**：`API-WFRS15`（~30s）/`API-WFRS70`（~60s）固定慢用例置于 `RUN_SLOW=1` 组末尾并预留 ≥5s 余量；其余用例等待收敛均使用 `waitFor`（默认 ≤10s，必要时可调大但不依赖实现常量精确相等）；不假设超时常量可通过 env 注入。
- **与既有套件互相污染**：不得与 `tests/e2e` 并行；先跑既有基线 `workflow.test.ts`、`workflow-continuation.test.ts`、`workgroup.test.ts`、`workgroup-stability-hardening.test.ts`、`pty-terminal.test.ts`，再跑本 spec，均须通过。

### 5.3 执行纪律与已知窗口

- 每用例保留失败现场：`resourcescopes` / `workflowinstances` / `workgroups` / `sessions` / `gateways` / `controllers` 文档快照、fake controller `scopeEvents`/`events`、Redis `session:command`/`scope:status`/`port-forward:command` 事件序列，便于区分「契约/状态机/清理/协议/时序」问题。
- **已知契约窗口（不判为缺陷，见实现计划 D6）**：接续换绑后 `scope.status='NONE'` 且 `staleBindings` 存在 `RELEASE_FAILED` 时，`resourceUnreleased=true` 但 `canRetryRelease=false`（严格按提案 §3.1.1 公式，重试入口仅在 `RELEASE_FAILED` 或 `ACTIVE/DEGRADED` 失败旧绑定开放）；该窗口的手动兜底由根释放（全部 DONE/删除）或下一会话进入 `ACTIVE/DEGRADED` 后按钮开放，以及控制器重连 `scope:adopted` 自动补清。测试按此口径断言，不要求 `NONE` 状态可调用 retry mutation。
- **部分失败 details**：fake 返回的 `details` 计数仅用于日志/响应透传断言，不在 API 断言真实容器/网络/卷数量（由 agent-gear 单测与宿主 smoke 验证）。
- **超时慢用例**：`API-WFRS15`（~30s）与 `API-WFRS70`（~60s）固定纳入 `RUN_SLOW=1` 慢用例组（CI 时间敏感时仅在 `RUN_SLOW=1` 运行并在报告标注），置于套件末尾串行；不得删除该用例或改为固定短 sleep（单测已覆盖精确超时假时钟，API 慢用例用于真实链路收敛兜底）。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 覆盖 |
|---|---|
| §3.1 契约 `resource-scope.graphql` / workflow / workgroup / controller / gateway / WS / PTY 增量 | API-WFRS1~70 全部 GraphQL/命令断言；API-WFRS11/18/19/21/26/28 |
| §3.2 agent-api 模型/迁移 045（索引、无回填） | API-WFRS1/8/62/63/65（配合迁移单测） |
| §3.2 `ResourceScopeService` 归属/状态机/释放/重试/对账/读模型 | API-WFRS1~10/12~17/32~48/56~63/66~69 |
| §3.2 `workflow-hooks` / engine 多监听 / `instance.ts` / `continuation.ts` / 自动化入口 | API-WFRS7/32/49~57 |
| §3.2 `workgroup/service.ts` / `summary.ts` | API-WFRS8~10/35/52~55/63~65 |
| §3.2 `session.ts` / `pty-token.ts` / `checkpoint-service.ts` / Gateway | API-WFRS13~14/22~31/58 |
| §3.2 `controller-api` 能力/relay/acp/pty | API-WFRS11/18~20/24/28~29 |
| §3.2 `agent-gear` ScopeManager/协议（fake controller 驱动） | API-WFRS13~17/28~29/38~39/56~61（真实执行由 T-WFRS-GEAR* 覆盖） |
| §4.2 领域模型回写口径 | API-WFRS62/63/65（与领域模型工具契约一致） |
| §7 上线单（迁移/监控/回滚前置） | 执行纪律 §5.2/§5.3 + API-WFRS70 慢超时兜底 |

## 7. 相关文档

- 关联实现计划：[`20261214-feat-workflow-resource-scope.md`](20261214-feat-workflow-resource-scope.md)
- 关联技术提案：[`../proposals/20261214-feat-workflow-resource-scope.md`](../proposals/20261214-feat-workflow-resource-scope.md)
- 关联 PRD：[`../../product/draft/20261214-workflow-resource-scope.md`](../../product/draft/20261214-workflow-resource-scope.md)
- 契约：[`contracts/resource-scope.graphql`](../../../contracts/resource-scope.graphql)、[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)、[`contracts/agent-controller.graphql`](../../../contracts/agent-controller.graphql)、[`contracts/gateway.graphql`](../../../contracts/gateway.graphql)、[`contracts/agent-controller-websocket.md`](../../../contracts/agent-controller-websocket.md)、[`contracts/agent-session-websocket.md`](../../../contracts/agent-session-websocket.md)、[`contracts/pty-websocket.md`](../../../contracts/pty-websocket.md)
- 领域模型：[`docs/knowledges/domain/E0-资源进程域/00-上下文概览.md`](../../knowledges/domain/E0-资源进程域/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/E0-资源进程域/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
