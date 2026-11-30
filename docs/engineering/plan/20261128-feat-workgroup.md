---
description: Workgroup（工作组）编排模式实现计划：契约先行（新增 workgroup.graphql + Session 两内部标记进输出）→ 数据层四集合（workgroups/workgroupmembers/workgroupmessages/workgroupmessagereads）与迁移 030 索引、租户矩阵 22→26 → workgroup-service 状态机与未读语义 + workgroup-prompts 状态纪律 → 三组平台 MCP（agent-workgroup-tools / agent-workgroup-member-tools / agent-workgroup-orchestrator-tools）经 mcp-dispatch 本地 handler + WorkgroupScope 鉴权装配 → GraphQL 只读查询/归档/删除 → agent-web /workgroups/:id 两栏三 tab（Dashboard / Messages / Graph）+ 侧边栏「工作组」分组；含 F1~F15 代码事实核对、D1~D14 计划期裁决（create 提示词合流、Session 标记口径校正、成员独立 worktree 恒开等）与 T-WG*/T-WGMCP*/T-WGSCHEMA1/T-WGMIG*/API-WG*/E2E-WG*/T-WGW* 测试矩阵
type: Permanent
---

# Workgroup（工作组）编排模式实现计划

**功能名称**: Workgroup（工作组）编排模式
**关联提案**: [[../proposals/20261128-feat-workgroup.md]]
**关联 PRD**: [[../../product/draft/20261128-workgroup.md]]
**计划版本**: v1.0
**创建日期**: 2026-11-28
**feat-branch**: `feat/workgroup`

## 1. 目标与范围

### 1.1 目标

按提案拆解为可执行任务：落地与「工作流」对等的第二种 Agent 编排模式——C0-工作群组 限界上下文 + 四集合数据层（成员状态机 `CREATING→ACTIVE→DESTROYED/FAILED`、消息追加式不可变、未读=广播/定向且无已读记录）；三组平台 MCP（`agent-workgroup-tools` 全会话拉起工作组、`agent-workgroup-member-tools` 五能力、`agent-workgroup-orchestrator-tools` 创建/销毁角色）经 `mcp-dispatch` 本地 handler + `WorkgroupScope {workgroupId, memberSlug}` 按角色装配鉴权；成员会话复用 `sessionService.create/close` + `workgroup-prompts` 提示词状态纪律；契约新增 `workgroup.graphql`（读查询 + 归档/删除，写收敛 MCP）；agent-web `/workgroups/:id` 两栏三 tab（Dashboard 成员状态 / Messages / Graph 消息依赖图）+ 侧边栏「工作组」分组。全链路 TDD，实现顺序、子项目文件清单与验收口径以本计划为准（**提案与代码事实冲突处以 §3 F 表为准，按 §6 D 表裁决落地**）。

### 1.2 不在范围

- 不做消息编辑/删除（追加式不可变，提案 6.1）；不做 SSE 实时推送（一期 5s 轮询，SSE 列二期）。
- 不做逐角色 agentConfig 异构配置（沿用工作组绑定的 controller + agentConfig 快照，提案 6.1）。
- 不做广播已读写放大优化（一期数百条量级可接受，提案 5.2 实现点 3）。
- 不新增部署单元/配置项/密钥：仅 agent-api + agent-web 发布；平台 MCP 名称注册为常量（提案 9.2）。
- 不改工作流域既有语义（`workflowInstanceId` 标记、orchestrator 编排、`mcp-dispatch` 现有路由分支零行为变化）。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>workgroup.graphql + Session 两标记字段<br/>T-WGSCHEMA1 双写守卫先红] --> P1[Phase 1 数据层<br/>四模型 + session 标记 + 迁移 030<br/>+ 租户矩阵 22→26]
    P1 --> P2[Phase 2 workgroup-service + workgroup-prompts<br/>T-WG1~8 先红]
    P2 --> P3[Phase 3 三组平台 MCP<br/>handler + WorkgroupScope + 装配<br/>T-WGMCP*]
    P3 --> P4[Phase 4 GraphQL 查询/归档/删除<br/>+ 会话列表隔离 API-WG*]
    P4 --> P5[Phase 5 agent-web 两栏三 tab + 侧边栏<br/>T-WGW*]
    P5 --> P6[Phase 6 测试收口<br/>tests/api + tests/e2e]
    P6 --> P7[Phase 7 文档与领域模型收口]
```

- 依赖关系：契约先行（Phase 0）→ 数据层（Phase 1）→ 服务层（Phase 2，TDD 先红）→ MCP 装配（Phase 3，依赖服务层）→ GraphQL（Phase 4）→ 前端（Phase 5，依赖查询契约）→ 测试/文档收口（Phase 6/7）。
- **发布顺序**（提案 9.2）：agent-api + agent-web 同批发版；新集合自动建、030 仅索引无存量数据迁移；回滚 = 回退两服务版本，数据保留无副作用。
- 全部改动随 `feat/workgroup` 同 PR（#611）落地；代码库现状无任何 workgroup 实现代码（F14），纯新增 + 少数装配点修改。

## 3. 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `sessionService.create` **无** `extraPromptSections` 参数；orchestrator 会话拉起范式 = 封装接受 `options.extraPromptSections` 并拼入首条 `sessionService.addMessage`（L124/L136/L144-145 合流、L208 `addMessage`）。提案 §5.1 时序图 `create(...extraPromptSections=...)` 与代码事实不符（→ D1） | `servers/agent-api/src/services/session.ts`、`servers/agent-api/src/services/workflow/orchestrator.ts` |
| F2 | `mcp-endpoint.ts` L19 `export interface WorkflowScope`，签发接口以可选包络承载（L36 `workflow?: WorkflowScope`）；JWT scope 为可选字段包络，WorkgroupScope 同位并列扩展（→ D3） | `servers/agent-api/src/services/mcp-endpoint.ts` |
| F3 | `mcp-dispatch.ts` 为**链式路由**（分支链尾追加），非注册表 API；既有平台名分支（workflow / gateway / custom 等）零行为变化即可追加 workgroup 分支 | `servers/agent-api/src/services/mcp-dispatch.ts` |
| F4 | 平台 MCP 装配两处清单必须同步：`session.ts` 公共路径 `ensure*Server` 与默认 MCP 候选排除 `$nin`（L412-423 现有 6 名：CLOUD_HOST_TOOLS / SESSION_PREVIEW_TOOLS / VALUT_TOOLS / CUSTOM_TOOLS / KNOWLEDGE_BASE_TOOLS / GATEWAY_TOOLS）；`setDefaultMcp` 另有 `$nin`+`$in` 探测清单（→ D12） | `servers/agent-api/src/services/session.ts`、`servers/agent-api/src/services/controller.ts` |
| F5 | Session 内部标记先例：`models/session.ts` L45-46 `workflowInstanceId`（ObjectId ref）/`workflowNodeId`（String）；`contracts/agent-session.graphql` Session **输出**已有 `workflowInstanceId`/`workflowNodeId`（L429-432）——既有口径实为「不进 CreateSessionInput，随 Session 输出只读透出」，提案「不进 GraphQL input/output」表述与契约现状不符（→ D4） | `servers/agent-api/src/models/session.ts`、`contracts/agent-session.graphql` |
| F6 | GraphQL 双写口径：`contracts/*.graphql` ↔ `servers/agent-api/src/graphql/schemas/*.ts`（definitionPrint 全等守卫测试）+ `schemas/index.ts`/`resolvers/index.ts` 手工登记 | `servers/agent-api/src/graphql/` |
| F7 | 租户隔离口径：模型 `userId`（=创建人，`actorFilter(userId)` 查询）+ `tenantId` + `applyTenantScope`；workspace 级集合另加 `workspaceId` + `applyWorkspaceScope`；`tenant-isolation.test.ts` T-ISO 矩阵现 22 集合；`migrations/013-tenant-id-backfill.ts` `TENANT_ID_COLLECTIONS` 双注册（→ D6） | `servers/agent-api/src/models/tenant-isolation.test.ts`、`src/migrations/013-tenant-id-backfill.ts` |
| F8 | 生产 `autoIndex=false`：唯一索引须迁移幂等创建；迁移最新 `029-github-binding-per-repo`，本计划取**下一编号 030** | `servers/agent-api/src/migrations/` |
| F9 | MCP 工具 handler 范式：`workflow/tool-handlers.ts`（`PLATFORM_SERVER_NAME` 常量、参数校验 `INVALID_PARAMS`、错误白名单逐字、scope 归属校验先行再调服务） | `servers/agent-api/src/services/workflow/tool-handlers.ts` |
| F10 | `AgentNodeConfig = {acpServerType, modeId?, modelId?, initNewWorktree}`（默认 false）；Session 模式字段为 `currentModeId`/`currentModelId`（非 `modeId`/`modelId`）——`workgroup_create` 从调用会话快照推导 agentConfig 时须做字段名映射（→ D7） | `servers/agent-api/src/models/configured-workflow.ts`、`src/models/session.ts` |
| F11 | `sessionService.close(userId, id, opts{suppressFallback, reason})`（L928）；**非** workflow 会话 close 时 `revokeEndpoint`（L940-941）；`reissueEndpoint`（L896）为端点重签入口（→ D3） | `servers/agent-api/src/services/session.ts` |
| F12 | 会话列表隔离先例（workflow 口径）：`findAllByUser`（L177-184）默认 `workflowInstanceId: null` 排除节点会话、`setArchived`（L206-211）拒绝 workflow 会话——workgroup 同口径扩展（→ D5） | `servers/agent-api/src/services/session.ts` |
| F13 | agent-web 既有先例：`App.tsx` 路由；`WorkflowInstancePage.tsx` 两栏网格布局；`components/workflow/` React Flow + dagre `layoutGraphNodes`；**无 Tabs 原语**（`ControllerConfigPage` 内联按钮 tab 先例）；侧边栏分组 = `ActivityRail.tsx` DOMAIN_ITEMS + `lib/sidebar-prefs.ts` ContextDomainKey；HOME_OVERVIEW 单源纪律（独立查询分组先例：知识库树）（→ D10/D11） | `apps/agent-web/src/` |
| F14 | 代码库无任何 workgroup 实现代码（纯新增）；`tests/api/src/agent-api/`、`tests/e2e/src/` 无 workgroup 用例；`docs/knowledges/domain/C0-工作群组/` 已由提案阶段建（00/01 两文件） | 全库 grep |
| F15 | 平台 MCP 三组命名对齐既有平台服务（`agent-workflow-tools`/`agent-gateway-tools` 等）；`agent-workgroup-tools` 公共装配（同 `agent-cloud-host-tools`），另两组按 `WorkgroupScope` 装配（提案 §3.2/§5.2 实现点 1） | `servers/agent-api/src/services/session.ts`、提案 §3.2 |

## 4. 实现步骤

TDD 总口径：每 Phase 先写测试（红）→ 实现（绿）→ 重构收敛单一来源（common-rules TDD Workflow）。

### Phase 0：契约先行（TDD：T-WGSCHEMA1 双写守卫先红）

1. `contracts/workgroup.graphql`（新增，与提案 §3.1 逐字同形）：
   - `enum WorkgroupStatus { ACTIVE ARCHIVED }`、`enum WorkgroupMemberKind { ORCHESTRATOR MEMBER }`、`enum WorkgroupMemberState { CREATING ACTIVE DESTROYED FAILED }`；
   - `type Workgroup`（含 `members`/`messages` 元数据列表，messages **不含 body**）、`type WorkgroupMember`、`type WorkgroupMessage`、`type WorkgroupMessageBody`；
   - `Query`: `workgroups` / `workgroup(id)` / `workgroupMessageBody(id)`（正文按需单独取）；
   - `Mutation`: `archiveWorkgroup(id)` / `deleteWorkgroup(id)`（写入口收敛 MCP，GraphQL 只读 + 归档/删除）。
2. `contracts/agent-session.graphql`（修改）：`Session` 输出补 `workgroupInstanceId: ID` / `workgroupMemberId: ID`（注释口径同 `workflowInstanceId`：「归属工作组（工作组角色会话才有，普通会话为 null）」）；`CreateSessionInput` **不**开放两字段（D4）。
3. 测试先红：`servers/agent-api/src/graphql/` definitionPrint 双写守卫——**T-WGSCHEMA1**：`schemas/workgroup.ts` 与 `contracts/workgroup.graphql` 全等断言 + Session 两新字段在 schema/契约双向同现（先红：schema 未建）。

### Phase 1：数据层（TDD：T-WGMIG* 先红）

1. 模型（新增，四文件一集合一模型，均按 F7 口径）：
   - `src/models/workgroup.ts`——`workgroups`：`userId`（=创建人，**归一自提案 `createdBy`**，D6）+ `tenantId` + `workspaceId` + `applyWorkspaceScope`、`name`/`goal`、`controllerId`、`agentConfig {acpServerType, modeId, modelId, initNewWorktree}`、`status`、`orchestratorMemberId`、`archivedAt`/`deletedAt`；
   - `src/models/workgroup-member.ts`——`workgroupmembers`：`workgroupId`/`slug`/`kind`/`subject`/`initialPrompt`/`state`/`sessionId`/`statusSubject`/`statusDescription`/`statusUpdatedAt`/`destroyedAt`/`failReason`；
   - `src/models/workgroup-message.ts`——`workgroupmessages`：`workgroupId`/`slug`/`subject`/`description`/`body`/`senderSlug`/`receiverSlugs[]`（空=广播）/`createdAt`（追加式不可变）；
   - `src/models/workgroup-message-read.ts`——`workgroupmessagereads`：`workgroupId`/`messageId`/`memberSlug`/`readAt`。
2. `src/models/session.ts`（修改）：补 `workgroupInstanceId`（ObjectId ref 'Workgroup'）/`workgroupMemberId`（ObjectId ref 'WorkgroupMember'）内部标记（同 `workflowInstanceId` 先例，F5）；`CreateSessionInput` 类型不开放（D4）。
3. 迁移 `src/migrations/030-workgroup-indexes.ts`（新增，幂等）：`unique(workgroupId, slug)`（members、messages 各一）、`unique(messageId, memberSlug)`（reads）、`(tenantId, createdAt)`、`(workgroupId, state)`、`(workgroupId, createdAt)`（F8：生产 `autoIndex=false`）。
4. 租户双注册（D6）：`migrations/013-tenant-id-backfill.ts` `TENANT_ID_COLLECTIONS` 增补四集合；`models/tenant-isolation.test.ts` T-ISO 矩阵 22→**26**。
5. 测试先红：**T-WGMIG1**（030 重复执行幂等、索引断言）、**T-WGMIG2**（四集合入 `TENANT_ID_COLLECTIONS` 注册断言）、**T-WGMIG3**（T-ISO 矩阵 26 集合逐集合隔离断言）。

### Phase 2：workgroup-service + workgroup-prompts（TDD：T-WG1~8 先红）

1. `src/services/workgroup/service.ts`（新增，聚合唯一读写口）：
   - `create(userId, {name, goal}, sessionSnapshot)`：建 workgroups + orchestrator 成员（`slug='orchestrator'`, `kind=ORCHESTRATOR`, `initial_prompt=goal`）并拉起会话置 ACTIVE（失败置 FAILED 保留行）；`agentConfig` 从调用会话快照推导（`acpServerType` + `currentModeId/currentModelId` 映射 `modeId/modelId`，F10/D7）、`controllerId` 取调用会话所在控制器、`initNewWorktree` 一期恒 `true`（成员独立 worktree `workgroupSlug/memberSlug`，防并行角色互踩，D7）；
   - `createMember` / `destroyMember`（CAS `ACTIVE→DESTROYED`，`close(..., suppressFallback, reason='workgroup_role_destroy')`，会话保留只读回看）；成员状态机 `CREATING→ACTIVE/FAILED→DESTROYED` 一律 CAS（提案 §4.1 状态机图）；
   - `sendMessage`（slug 唯一预检 + E11000 兜底归一冲突错误，D8；`receiverSlugs` 空=广播——提案 6.1 评审点「receivers 参数补齐」按**选项 A 消息标识 + receivers 参数**落地）；消息不可变（无 update/delete 入口，D9）；
   - `listMessages` / `getMessageBody`（记单条已读）/ `listUnread`（广播或定向含本人且无已读记录；返回即批量写已读，D9）/ `updateStatus`（仅本人成员行）；
   - `archive`（关全部成员会话 `suppressFallback` + 成员收敛 DESTROYED + `status=ARCHIVED`，D14）/ `delete`（先幂等走归档语义再软删 `deletedAt`，查询默认过滤，D14）；
   - 会话拉起走 orchestrator 范式（F1/D1）：`sessionService.create` 后 `addMessage` 合并首条提示词；装配 `mcpServerIds` 显式传 member/orchestrator 工具（D2）。
2. `src/services/workgroup/workgroup-prompts.ts`（新增，提示词单一来源）：编排者提示词（goal、`role_create/role_destroy` 使用指引、**及时更新状态**要求、消息协作纪律）与成员提示词（角色主题、initial_prompt、五能力使用指引、**及时更新状态**要求、未读轮询纪律）。
3. 测试先红：**T-WG1**（成员状态机 CAS 与非法迁移拒绝）、**T-WG2**（成员/消息 slug 唯一 + E11000 兜底）、**T-WG3**（未读判定与已读写入：广播/定向/已读记录、批量与单条）、**T-WG4**（消息不可变 + receivers 空=广播）、**T-WG5**（destroyMember 关会话 + 只读回看保留 + FAILED 保留行）、**T-WG6**（archive/delete 语义与幂等）、**T-WG7**（归属越权：跨用户/跨工作组拒绝、status_update 仅自己）、**T-WG8**（agentConfig 快照推导字段映射 + initNewWorktree worktree 路径 `workgroupSlug/memberSlug`）。

### Phase 3：三组平台 MCP 与装配（TDD：T-WGMCP* 先红）

1. `src/services/workgroup/tool-handlers.ts`（新增，`agent-workgroup-tools`，公共装配）：`workgroup_create(name, goal)` / `workgroup_list`（F9 范式：`PLATFORM_SERVER_NAME`、`INVALID_PARAMS`、错误白名单逐字）。
2. `src/services/workgroup/member-tools.ts`（新增，`agent-workgroup-member-tools` 五能力）：`messages_list`（仅元数据）/ `message_body(messageId)`（取正文并记已读）/ `message_send(slug, subject, description, body, receivers?)` / `status_update(subject, description)` / `messages_unread`（返回即批量已读）。
3. `src/services/workgroup/orchestrator-tools.ts`（新增，`agent-workgroup-orchestrator-tools`）：`role_create(slug, subject, initial_prompt)` / `role_destroy(slug)`。
4. `src/services/mcp-endpoint.ts`（修改）：JWT payload 扩展 `WorkgroupScope {workgroupId, memberSlug}`（与 `WorkflowScope` 并列，F2）；签发 create 输入加内部标记 `workgroupMemberSlug`（不落库）；`reissueEndpoint` 经 `workgroupMemberId→members` 重建 scope；token 沿用普通 TTL、close 照常 revoke（D3）。
5. `src/services/mcp-dispatch.ts`（修改）：链尾追加 workgroup 三平台名分支（F3）；handler 鉴权链：`WorkgroupScope` 归属校验 → 成员归属 → `role_*` 仅 orchestrator、`status_update` 仅自己、跨工作组拒绝（D13）。
6. `src/services/session.ts`（修改）：公共路径 `ensureWorkgroupTools`（全部会话）；会话带 `workgroupMemberId` 标记时经显式 `mcpServerIds` 追加 member-tools，`memberSlug==='orchestrator'` 追加 orchestrator-tools（D2：避免 sessionService 反向依赖 workgroup 领域）；默认 MCP `$nin` 排除清单增三新名（→9 名）。
7. `src/services/controller.ts`（修改）：`setDefaultMcp` `$nin`+`$in` 探测清单同步增三新名（D12）。
8. 测试先红：**T-WGMCP1**（workgroup_create 全流程：建组→orchestrator 拉起→ACTIVE）、**T-WGMCP2**（workgroup_list 归属过滤）、**T-WGMCP3**（messages_list 元数据无 body / message_body 记已读）、**T-WGMCP4**（message_send：slug 冲突拒绝、receivers 缺省=广播——评审点断言）、**T-WGMCP5**（status_update 仅自己 + 非本组拒绝）、**T-WGMCP6**（messages_unread 批量已读语义）、**T-WGMCP7**（role_create 失败置 FAILED、role_destroy 关会话）、**T-WGMCP8**（越权矩阵：非 orchestrator 调 `role_*` 拒绝、跨工作组消息/角色拒绝、无 WorkgroupScope 调 member-tools 拒绝）、**T-WGMCP9**（装配断言：三平台名在 `$nin`/setDefaultMcp 两清单同现，D12 守卫）。

### Phase 4：GraphQL 查询/归档删除 + 会话列表隔离（TDD：API-WG* 先红）

1. `src/graphql/schemas/workgroup.ts`（新增，与契约双写 F6）+ `src/graphql/resolvers/workgroup.ts`（新增：`workgroups`/`workgroup`/`workgroupMessageBody`/`archiveWorkgroup`/`deleteWorkgroup`）；`schemas/index.ts`/`resolvers/index.ts` 手工登记；`schemas/session.ts` Session 输出登记两标记字段。
2. `src/services/session.ts`（修改，D5）：`findAllByUser` 默认过滤增 `workgroupInstanceId: null`（会话由 `/workgroups/:id` 页面承载）、`setArchived` 拒绝 workgroup 会话（同 workflow 先例 F12）。
3. 测试先红：**API-WG1**（`workgroups`/`workgroup` 查询：归属、跨租户不可见、messages 元数据不含 body）、**API-WG2**（`workgroupMessageBody` 正文分离；按 D16 GraphQL 人类预览不写已读，已读语义仅 MCP `message_body`/`messages_unread`）、**API-WG3**（`archiveWorkgroup`：全部成员会话结束、成员 DESTROYED、ARCHIVED、幂等）、**API-WG4**（`deleteWorkgroup`：先归档语义后软删、列表过滤、幂等）、**API-WG5**（workgroup 会话不出现在 `sessions`、`archiveSession` 拒绝）。文件：`tests/api/src/agent-api/workgroup.test.ts`。

### Phase 5：agent-web 两栏三 tab + 侧边栏（TDD：T-WGW* 先红）

1. `src/graphql/workgroup.ts`（新增 hooks：`workgroups`/`workgroup`/`workgroupMessageBody` + 归档/删除 mutation，`useQuery` `pollInterval: 5000`，提案 4.2）。
2. `src/pages/WorkgroupPage.tsx`（新增，路由 `/workgroups/:id`）：左栏复用 `SessionView`（默认 `@orchestrator` 会话，点击成员切换 `sessionId`）；右栏三 tab（内联按钮 tab，`ControllerConfigPage` 先例 F13）；布局对齐 `WorkflowInstancePage` 两栏网格。
3. `src/components/workgroup/`（新增）：`WorkgroupDashboardTab.tsx`（成员列表含状态徽标，行点击切换会话）、`WorkgroupMessagesTab.tsx`（元数据列表 + 展开取正文）、`WorkgroupGraphTab.tsx`（React Flow：节点=角色，`Sender→Receiver` 有向边、广播对每个接收者各一条边、边标注主题；同向边聚合 + 计数徽标防视觉过载，D10；布局复用 dagre `layoutGraphNodes`）。
4. `src/lib/workgroup-graph.ts`（新增纯函数：消息→边、同向边聚合计数）。
5. `src/App.tsx`（修改：路由）；侧边栏「工作组」分组（修改 `ActivityRail.tsx` DOMAIN_ITEMS + `lib/sidebar-prefs.ts` ContextDomainKey）：独立 `workgroups` 查询（知识库树先例，**不并入 HOME_OVERVIEW**，D11）。
6. 测试先红：**T-WGW1**（路由与两栏布局）、**T-WGW2**（三 tab 切换）、**T-WGW3**（`workgroup-graph` 纯函数：广播多边、同向聚合计数）、**T-WGW4**（侧边栏「工作组」分组独立查询与点击导航）、**T-WGW5**（消息展开取正文与未读交互）。

### Phase 6：测试收口

1. `tests/api/src/agent-api/workgroup.test.ts`：API-WG1~5 全绿（Aspire 编排，见 `tests/api/AGENTS.md`）。
2. `tests/e2e/src/workgroup.spec.ts`（新增，见 `tests/e2e/AGENTS.md`）：**E2E-WG1**（拉起 Workgroup→Dashboard 展示）、**E2E-WG2**（三 tab 切换）、**E2E-WG3**（创建角色→成员行与会话切换）、**E2E-WG4**（收发消息→未读→正文展开）、**E2E-WG5**（Graph 出边：Sender→Receiver、广播多边、聚合计数徽标）、**E2E-WG6**（销毁角色→会话只读回看→归档/删除）——覆盖 PRD 1.3 成功标准逐条可验。
3. 全量回归：agent-api / agent-web 单测 + build + lint；既有 workflow/会话相关用例零回归。

### Phase 7：文档与领域模型收口

1. 领域模型同步（§5）复核：代码实现与领域文档一致（以代码为准回写修正）。
2. `docs/engineering/AGENTS.md`「实现计划」追加本计划条目。
3. 三份 AGENTS 口径（`servers/agent-api/AGENTS.md` 服务清单/平台 MCP 数、`apps/agent-web/AGENTS.md` 页面族、根 AGENTS.md 结构如涉及）。

## 5. 领域模型同步

C0-工作群组 两文件已由提案阶段建（F14），本计划**小修对齐 D 裁决**（随本计划同 PR 落地）：

- `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`：核心不变量 7「不进 GraphQL」措辞按 D4 校正为「不进 `CreateSessionInput`、随 `Session` 输出只读透出（同 `workflowInstanceId`/`workflowNodeId` 先例）」；补 D7（`workgroup_create` 从调用会话快照推导 controller/agentConfig、`initNewWorktree` 一期恒 true）与 D14（归档/删除语义）口径。
- `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`：`createdBy` 归一为 `userId`（D6）、四集合 `userId`+`tenantId`（workgroups 另 `workspaceId`）口径、Session 标记输出口径同上。
- `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md` L33：`workgroupInstanceId`/`workgroupMemberId` 注释「不对 GraphQL 暴露」→「不进 CreateSessionInput、Session 输出只读透出」。
- 实现中发现代码事实与领域模型不一致时，**以代码为准回写修正**对应上下文文档（common-rules「Domain Model Sync」）。

## 6. 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 提案 §5.1 时序图 `create(...extraPromptSections=...)` 修正为 orchestrator 范式：`sessionService.create` 后 `sessionService.addMessage` 合并首条提示词 | F1：`create` 无该参数；orchestrator 已是成熟范式（`extraPromptSections` 拼入首条消息一次 `addMessage`） |
| D2 | member/orchestrator 工具装配落点 = workgroup-service 显式传 `mcpServerIds`（同 orchestrator 先例）；`agent-workgroup-tools` 走 create 公共路径 `ensureWorkgroupTools` | 避免 sessionService 反向依赖 workgroup 领域；公共/按角色两层装配边界与提案 §5.2 实现点 1 一致 |
| D3 | `WorkgroupScope {workgroupId, memberSlug}` 进 JWT（与 `WorkflowScope` 并列）；create 输入加内部标记 `workgroupMemberSlug`（不落库）；`reissueEndpoint` 经 `workgroupMemberId→members` 重建 scope；token 沿用普通 TTL、close 照常 revoke | F2/F11：复用既有 scope 包络与端点生命周期；不落库避免双源，重建以 members 为准 |
| D4 | Session 标记口径校正：`workgroupInstanceId`/`workgroupMemberId` 不进 `CreateSessionInput` 但**进 `Session` 输出**（`contracts/agent-session.graphql` L429-432 `workflowInstanceId`/`workflowNodeId` 同名先例） | F5：提案「不进 GraphQL input/output」与契约现状不符；输出只读透出支撑 `/workgroups/:id` 承载与列表隔离判定，不改即双写守卫无法通过 |
| D5 | `findAllByUser` 默认过滤加 `workgroupInstanceId: null`、`setArchived` 拒绝 workgroup 会话（同 workflow 先例）；会话由 `/workgroups/:id` 页面承载 | F12：工作流节点会话同口径先例；防止工作组会话混入普通会话列表与归档入口 |
| D6 | 四集合统一 `userId`（=创建人，`actorFilter(userId)`）+ `tenantId` + `applyTenantScope`（workgroups 另加 `workspaceId` + `applyWorkspaceScope`）；`createdBy` 归一为 `userId` 并回写域模型；T-ISO 22→26 与迁移 013 `TENANT_ID_COLLECTIONS` 双注册 | F7：账号/多租户口径下创建人字段命名统一 `userId`；隔离矩阵与 backfill 注册是租户隔离不变量守卫，漏注册即隔离穿透 |
| D7 | `workgroup_create(name, goal)` 的 `controllerId`/`agentConfig` 从**调用会话快照**推导（`acpServerType` + `currentModeId/currentModelId` 映射 `modeId/modelId`）；`initNewWorktree` 一期恒 `true`（成员独立 worktree `workgroupSlug/memberSlug`） | F10：提案 §5.1 未给出推导来源；会话快照是唯一现成事实源。并行角色共用 worktree 会互踩工作区，独立 worktree 是编排正确性前提，量级（数角色/组）可接受 |
| D8 | 消息 slug 唯一：预检 + E11000 兜底归一冲突错误（两层） | 并发 `message_send` 下预检非原子；E11000 兜底保证唯一约束最终口径，错误文案白名单逐字（F9） |
| D9 | 消息追加式不可变（无 update/delete 服务入口）；`messages_unread` 返回即批量已读、`message_body` 记单条已读 | 执行提案 6.1/5.2 实现点 3 裁决：追溯性与 Graph 稳定性；「未读」服务增量感知而非待办队列 |
| D10 | Graph 同向边聚合 + 计数徽标；广播消息对每个接收者各一条边；布局复用 dagre `layoutGraphNodes` | 提案 §5.2 实现点 4 风险点显式要求聚合同向边防视觉过载；边语义（广播=多边）保持依赖图真实 |
| D11 | 侧边栏「工作组」分组走**独立 `workgroups` 查询**（知识库树先例），不并入 HOME_OVERVIEW | HOME_OVERVIEW 单源纪律（F13）；独立查询懒加载，避免概览聚合分支膨胀 |
| D12 | 三个新平台名同步进 `session.ts` 默认 MCP `$nin`（L412-423）与 `setDefaultMcp` `$nin`+`$in` 探测清单 | F4：两处清单漏一处即平台 MCP 出现在用户可选 MCP 列表（提案 §5.2 实现点 1 风险点）；T-WGMCP9 静态守卫 |
| D13 | handler 鉴权链固定顺序：`WorkgroupScope` 归属校验 → 成员归属校验 → 能力判定（`role_*` 仅 orchestrator、`status_update` 仅自己、跨工作组拒绝） | F9 scope 先行范式；鉴权短路前置避免服务层被越权调用穿透 |
| D14 | `archiveWorkgroup` = 关全部成员会话（`suppressFallback`）+ 成员收敛 DESTROYED + `status=ARCHIVED`；`deleteWorkgroup` = 先**幂等**走归档语义再软删 `deletedAt`（查询默认过滤） | 提案 §3.1 归档/删除语义 + 「归档=结束全部会话、删除=软删」；删除前归档保证会话必收敛，幂等保证重复调用安全 |
| D15 | `workgroups` 增补 `controllerWorkspaceId`（项目工作区落点，来自调用会话）；`workspaceId` 保持租户工作区可见性口径 | 实现期代码事实：成员会话必须落在具体 `ControllerWorkspace`（`sessionService.create` 必填 `workspaceId`），提案 §4.1 仅列 `workspaceId` 无法区分两者 |
| D16 | GraphQL `workgroupMessageBody` 仅人类只读预览，**不写已读**；`message_body`（MCP）与 `messages_unread` 才写已读；未读判定额外排除自己发送的消息 | 人类查看不应吞掉 Agent 成员的未读信号；自己发送的广播消息不构成自身未读（IM 直觉） |
| D17 | `role_create` 对已存在且 `state=FAILED` 的同 slug 视为**重试**（复用成员行，重置 CREATING 后重新拉起）；其余状态同 slug 一律 `SLUG_CONFLICT` | 落实 R6「orchestrator 观察 Dashboard 后重建」：FAILED 行保留可见，且唯一索引下无法新建同 slug 行，重试是唯一可行恢复路径 |
| D18 | 工作组只读由**服务端权威判定**：`resolveReadOnlyReason` 对带 `workgroupInstanceId` 的会话查成员/工作组，成员非 ACTIVE → `WORKGROUP_MEMBER_DESTROYED`、工作组 ARCHIVED/软删 → `WORKGROUP_ARCHIVED`；resume/sendSessionMessage/cancelGeneration 统一拒绝；契约枚举双写 + 前端文案 | 审核 P1-1：PRD 3.5 要求销毁后只读回看不可继续；仅前端隐藏「继续」可被直接调 GraphQL 绕过 |
| D19 | 成员会话意外 `ended/removed` → `workgroup-member-status-sync` 将 ACTIVE 成员 CAS 置 `FAILED` + `failReason`；DESTROYED 不被覆盖 | 审核 P2-1：Dashboard 需体现异常；CAS 只更新 ACTIVE 保证受控销毁/归档优先 |
| D20 | 读查询 `workgroup`/`workgroupMessageBody` 对不可见/已删除统一返回 `null`（对齐知识库先例）；`archiveWorkgroup`/`deleteWorkgroup` 仍抛业务错误 | 审核 P1-2：服务层与 API 测试口径统一，且不泄漏存在性 |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd servers/agent-api && pnpm run test -- src/services/workgroup/service.test.ts
cd servers/agent-api && pnpm run test -- src/services/workgroup/tool-handlers.test.ts src/services/workgroup/member-tools.test.ts src/services/workgroup/orchestrator-tools.test.ts
cd servers/agent-api && pnpm run test -- src/models/tenant-isolation.test.ts src/migrations/030-workgroup-indexes.test.ts
cd servers/agent-api && pnpm run test -- src/graphql/schemas/workgroup.test.ts
cd servers/agent-api && pnpm run test
cd apps/agent-web && pnpm run test -- src/lib/workgroup-graph.test.ts src/components/workgroup
cd apps/agent-web && pnpm run test

# 类型 / 构建 / Lint
cd servers/agent-api && pnpm run build
cd apps/agent-web && pnpm run build && pnpm run lint

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md）
aspire start && aspire wait agent-api
cd tests/api && API_URL=<agent-api>/graphql CONTROLLER_API_URL=<controller-api> \
  INTERNAL_API_TOKEN=<token> pnpm test -- src/agent-api/workgroup.test.ts

# E2E（端口以 aspire describe 为准，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/workgroup.spec.ts --workers=1
```

## 8. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 提案时序图/Session 标记口径与代码事实偏差（F1/F5）：按原文实现会调错接口或双写守卫失败 | D1/D4 已校正；实现以 §3 F 表为准，Phase 0 双写守卫先红卡住漂移 |
| R2 | 平台 MCP 名称漏同步两处清单 → 出现在用户可选 MCP 列表 | D12 + T-WGMCP9 静态装配断言（`$nin`/setDefaultMcp 双清单） |
| R3 | 租户隔离注册遗漏 → 隔离穿透 | D6 + T-WGMIG2/T-WGMIG3（`TENANT_ID_COLLECTIONS` 注册 + T-ISO 22→26 矩阵） |
| R4 | 广播消息已读写放大、Graph 边数爆炸（提案 §5.2 风险点） | 一期量级（数百条）可接受不优化（D9）；同向边聚合 + 计数徽标（D10） |
| R5 | 成员独立 worktree（D7）数量增长、销毁后残留 | 一期恒开是编排正确性前提；worktree 清理沿用既有口径不新增机制，销毁即关会话 |
| R6 | 成员会话拉起失败静默丢角色 | FAILED 保留行 + `failReason`（提案 §5.2 实现点 2），提示词引导 orchestrator 观察 Dashboard 重建（T-WGMCP7） |
| R7 | 并发消息 slug 冲突 | 预检 + E11000 兜底两层（D8，T-WG2/T-WGMCP4） |

回滚：回退 agent-api / agent-web 版本即可（提案 9.2）；030 仅索引无存量数据迁移，四集合数据保留无副作用；旧版本不读新集合、`Session` 两新字段对旧 schema 无感。

## 9. 验收 checklist

- [ ] 契约评审通过（`contracts/workgroup.graphql` 含提案 6.1「发送消息 receivers 参数补齐」评审点、`agent-session.graphql` Session 两标记字段口径 D4）。
- [ ] 代码实现完成（四集合 + workgroup-service/prompts + 三组 MCP + 装配 + GraphQL + 两栏三 tab + 侧边栏分组）。
- [ ] 单元测试覆盖达标（T-WG1~8、T-WGMCP1~9、T-WGSCHEMA1、T-WGMIG1~3、T-WGW1~5 先红后绿；workgroup-service 分支覆盖 ≥ 80%）。
- [ ] API 测试通过（API-WG1~5：查询/正文分离/归档/删除/会话列表隔离，跨租户不可见）；E2E 测试通过（E2E-WG1~6，PRD 1.3 成功标准逐条可验）。
- [ ] 成员状态机、消息不可变、未读语义与提案 §4.1/§5.2 一致；`role_*` 越权、`status_update` 越权、跨工作组访问全部拒绝。
- [ ] 三个平台 MCP 不出现在用户可选 MCP 列表（`$nin`/setDefaultMcp 双清单，T-WGMCP9）。
- [ ] 领域模型同步完成（§5）；`docs/engineering/AGENTS.md` 索引已收口。
- [ ] 回归清单全勾：工作流/会话既有语义零回归（F3/F12）、agent-api 全量单测 + build + lint、tests/api / tests/e2e 全绿。

## 10. 相关文档

- 关联提案：[[../proposals/20261128-feat-workgroup.md]]（§3 契约/MCP 工具表、§4 数据模型、§5 核心流程与实现点、§6 决策列表）
- 关联 PRD：[[../../product/draft/20261128-workgroup.md]]
- 需求来源：[Deliay/z-agent-gear#608](https://github.com/Deliay/z-agent-gear/issues/608)；需求总 PR：[PR #611](https://github.com/Deliay/z-agent-gear/pull/611)（feat/workgroup → main，APPROVED）
- 关联 Contract：`contracts/workgroup.graphql`（新增）、`contracts/agent-session.graphql`
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync）
- 领域模型文档：`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`、`docs/knowledges/domain/60-工作流/00-上下文概览.md`（对等编排模式参照）
- 先例参考：[[20261115-feat-knowledge-base.md]]（平台 MCP + 侧边栏独立查询先例）、[[20261103-feat-workflow-iteration.md]] / [[20261030-feat-ui-optimization-phase4.md]]（工作流视图与图布局先例）
