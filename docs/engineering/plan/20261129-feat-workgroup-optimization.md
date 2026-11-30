---
description: Workgroup 优化实现计划：契约先行（CreateWorkgroupInput/WorkgroupMessageInput/两 mutation/HUMAN 枚举/unreadForHuman×2 双写）→ 建组双链路共用下层私有方法（自动生成 @人类）→ sendMessage 落库后 fire-and-forget「先停后发」调度（KeyedMutex 按接收者串行保序、合成通知、@all 归一）→ @人类 状态机例外与人类未读口径（workgroupMessageBody 记 (messageId,'human') 已读）→ agent-web 新建对话框 / 发送表单 / 未读徽标高亮 / Dashboard @人类 行为；含 F1~F16 代码事实核对、D1~D14 计划期裁决与 T-WGO*/T-WGMCP10~11/API-WGO*/E2E-WGO* 测试矩阵
type: Permanent
---

# Workgroup 优化（用户建组 · 消息先停后发 · @人类 角色）实现计划

**功能名称**: Workgroup 优化（workgroup 优化）
**关联提案**: [[../proposals/20261129-feat-workgroup-optimization.md]]
**关联 PRD**: [[../../product/draft/20261129-workgroup-optimization.md]]
**计划版本**: v1.0
**创建日期**: 2026-11-29
**feat-branch**: `feat/workgroup-optimization`

## 1. 目标与范围

### 1.1 目标

按提案拆解为可执行任务，在一期 Workgroup（[[20261128-feat-workgroup.md]]）之上落地三大需求：

1. **用户主动创建工作组**：GraphQL `createWorkgroup`（名称/目标/控制器/Harness/项目工作区/模式·模型），与 MCP `workgroup_create` **复用同一下层私有建组方法**（建组 → 生成 @orchestrator + @人类 → `startMemberSession` → 回写 `orchestratorMemberId`，失败置 `FAILED` 保留行），行为逐字一致；侧边栏「+」新建对话框（对齐 `NewSessionDialog` 口径），成功即跳转详情页。
2. **消息「先停后发」即时触达**：`sendMessage` 落库成功后 fire-and-forget 调度——每接收者先 `sessionService.cancelGeneration`（同会话页「停止」）再 `addMessage` 注入合成通知（指引 `message_body` 取正文）；目标集合排除 sender 自身 / `HUMAN` / 非 ACTIVE / 空 `sessionId` / 会话已结束或已删除；同一接收者进程内 `KeyedMutex` 串行保序、不同接收者并行；`@all` 归一广播；调度 best-effort 不影响消息返回，投递不写已读。
3. **`@人类` 角色**：两条建组链路建组时自动生成（`kind=HUMAN`、`slug='human'`、`sessionId` 恒 null、不可销毁/不可占用、归档跳过）；GraphQL `sendWorkgroupMessage` 人类发消息（仅 `body` 必填、缺省服务端兜底、默认发 `@orchestrator` 由其整理转发）；`Workgroup.unreadForHuman` / `WorkgroupMessage.unreadForHuman` 未读呈现（徽标 + 高亮，展开正文即收敛）。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准（**提案与代码事实冲突处以 §3 F 表为准，按 §6 D 表裁决落地**）。

### 1.2 不在范围

- 不 resume 已结束的接收者会话（`messages_unread` 轮询仍为兜底通道）。
- 不做消息编辑 / 删除（追加式不可变不变）。
- 不做存量历史工作组的 `@人类` 迁移（需求未上线，零 MongoDB 迁移）。
- 不新增 SSE 实时推送（打断 + 直发本身即触达手段）。
- 不做用户侧发消息之外的人类能力（`@人类` 无会话、不占用 controller 资源）。
- 不改一期既有语义：四集合结构/索引、成员状态机 CAS、`SLUG_CONFLICT` 预检 + E11000 兜底、`messages_unread`/`message_body` 已读语义、`WorkgroupScope` 鉴权链、三组平台 MCP 装配清单均零改动（唯一例外见 D5：`workgroupMessageBody` 记 `@人类` 已读）。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>workgroup.graphql 双写扩展<br/>T-WGSCHEMA1 扩展先红] --> P1[Phase 1 模型与纯函数<br/>HUMAN kind + HUMAN_SLUG<br/>human-unread / 人类兜底纯函数]
    P1 --> P2[Phase 2 服务层（核心）<br/>建组双链路 + @人类 生命周期<br/>+ sendMessageByHuman + 落库后调度<br/>T-WGO1~12 先红]
    P2 --> P3[Phase 3 GraphQL resolvers<br/>createWorkgroup / sendWorkgroupMessage<br/>unreadForHuman 装配 + 登记]
    P3 --> P4[Phase 4 agent-web<br/>新建对话框 / 发送表单<br/>未读徽标高亮 / Dashboard @人类<br/>T-WGOW1~5 先红]
    P4 --> P5[Phase 5 测试收口<br/>tests/api + tests/e2e + 全量回归]
    P5 --> P6[Phase 6 文档与领域模型收口]
```

- 依赖关系：契约先行（Phase 0）→ 模型与纯函数（Phase 1）→ 服务层（Phase 2，TDD 先红，核心改动）→ GraphQL（Phase 3）→ 前端（Phase 4，依赖新 mutation 与字段）→ 测试/文档收口（Phase 5/6）。
- **发布顺序**：agent-api + agent-web 同批发版；零迁移零新集合（`kind` 字符串枚举扩展），回滚 = 回退两服务版本，数据保留无副作用。
- 全部改动随 `feat/workgroup-optimization` 同 PR（#619，需求总 PR）落地；改动集中在 `services/workgroup/`、`graphql/`、`contracts/workgroup.graphql` 与 agent-web 工作组组件，纯新增 + 少数装配点修改。

## 3. 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `create()` 主体 = `Workgroup.create`（`initNewWorktree` 恒 `true`）→ `WorkgroupMember.create`（`slug='orchestrator'`, `kind='ORCHESTRATOR'`, `initialPrompt=goal`）→ `startMemberSession`（`create` 后 `addMessage` 合首条提示词）→ 回写 `orchestratorMemberId`；catch 中 `state:'CREATING'` CAS 置 `FAILED` + `failReason` 后 rethrow。**当前不生成 `@人类` 行**（本期新增）。抽取点：建组主体整体下沉为共用私有方法（→ D1） | `services/workgroup/service.ts` L238-297 |
| F2 | `sendMessage` **只落库**：`requireActiveMember`（sender）→ slug 预检 + E11000 兜底、`subject≤200 / description≤1000 / body≤200_000`、receivers 逐个校验本组成员（空/缺省=广播）→ `WorkgroupMessage.create` 后直接返回，**无任何调度**（本期新增落库后调度） | `service.ts` L511-574 |
| F3 | receivers 校验对非成员 slug 抛 `接收者「x」不是本工作组成员`；`@all` 不在任何归一逻辑中，必须在成员存在性校验**之前**归一（→ D2） | `service.ts` L532-549 |
| F4 | `Session.status` 落库枚举 = `['creating','connecting','idling','running','disconnected','ended']`；**`removed` 不是落库状态**，仅出现在 `session:status` Redis 事件（会话删除，如 `mcp-endpoint-subscriber.ts` `TERMINAL_STATUSES = {'ended','removed'}`）。调度前轻量校验的落库口径 = 「会话文档不存在（已删除 ≙ removed）或 `status==='ended'` → 跳过」（→ D3） | `models/session.ts` L23、`services/mcp-endpoint-subscriber.ts` L8 |
| F5 | `archiveGroup` 遍历全部成员、仅跳过 `state==='DESTROYED'`，无 kind 区分——`HUMAN` 行（`state=ACTIVE`、`sessionId=null`）会被 CAS 置 `DESTROYED`，需显式跳过 | `service.ts` L702-722 |
| F6 | `getMessageBodyForUser`（GraphQL `workgroupMessageBody`）当前**不写任何已读记录**（注释「已读语义仅对 Agent 成员工具生效」）；提案 3.1.3 要求其记 `(messageId,'human')` 已读——属有意变更，一期计划 D16「GraphQL 预览不写已读」就此废止，契约注释 / `API-WG2` 断言 / 领域模型三处同步修订（→ D5） | `service.ts` L778-796、`tests/api/src/agent-api/workgroup.test.ts` |
| F7 | 「停止」= `sessionService.cancelGeneration(sessionId, userId)`（校验 `assertControllerWritable` 后发布 `session:command acp:cancel`）；`addMessage(sessionId, {direction,type,content,metadata?,parts?})` 落 `AcpMessage` 并 fire-and-forget 发布 `session:message` 注入会话输入 | `services/session.ts` L927-940、L1277-1352 |
| F8 | `KeyedMutex`（`runExclusive(key, task)` / `runDetached`，非可重入、进程内锁单实例前提）已有按 key 串行先例：`interrupt-retry-scheduler.ts` `runExclusive('interrupt-retry:${instanceId}:${nodeId}', …)`；`isReentrantLockError` 先例 | `services/keyed-mutex.ts`、`services/workflow/interrupt-retry-scheduler.ts` L144 |
| F9 | `assertWorkspaceWritable(context)` 抛**普通 `Error`**（`WORKSPACE_READ_ONLY_MESSAGE = 'global workspace is read-only'`）；workgroup `wrap()` 仅放行 `GraphQLError` 原样 / `WorkgroupError` 文案 / 其余收敛 `internal error`——普通 Error 会丢失文案，须归一（→ D4）。其余 resolver 先例为白名单集合逐字透传（`custom-tool.ts` 等含 `global workspace is read-only`） | `services/workspace-context.ts` L99-105、`graphql/resolvers/workgroup.ts` L17-25 |
| F10 | `WORKGROUP_MEMBER_KINDS = ['ORCHESTRATOR','MEMBER']`、`ORCHESTRATOR_SLUG = 'orchestrator'`；`WorkgroupMemberView.kind: 'ORCHESTRATOR' \| 'MEMBER'`、`mapMember` 同型——需扩 `HUMAN`；`HUMAN_SLUG` 与 `ORCHESTRATOR_SLUG` 同文件新增 | `models/workgroup-member.ts` L5/L13、`service.ts` L35-65 |
| F11 | 保留 slug 校验点两处：`createMember` 拒 `slug === ORCHESTRATOR_SLUG`（`INVALID_PARAMS`「slug「orchestrator」为编排者保留标识」）、`destroyMember` 拒销毁编排者（`INVALID_PARAMS`「不能销毁编排者角色」）——同口径扩 `human` | `service.ts` L373-375、L469-471 |
| F12 | 三组工具定义（description + inputSchema）单源在 `platform-servers.ts`（非 `workgroup-prompts.ts`，后者仅会话提示词）；`message_send` required `['slug','subject','description','body']`、`receivers` 可选；`@all` 语义需同步「工具描述 + 提示词」两处 | `services/workgroup/platform-servers.ts` L50-102、`workgroup-prompts.ts` |
| F13 | GraphQL 双写：`contracts/workgroup.graphql` ↔ `graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1 全等守卫）；登记 `schemas/index.ts` L22 / `resolvers/index.ts` L23/L49/L71；契约头注释「GraphQL 以只读查询为主」需随两个新写入口修订 | `contracts/workgroup.graphql`、`graphql/schemas/`、`graphql/resolvers/` |
| F14 | 前端现状：`WorkgroupsPanel` 独立 `GET_WORKGROUPS`（15s 轮询）、成员数 `workgroup.members.length`、无创建入口；`WorkgroupPage` 5s 轮询 `GET_WORKGROUP`、`handleSelectMember` 切左侧 `SessionView`、三 tab 内联按钮；`WorkgroupMessagesTab` 展开 `useLazyQuery(GET_WORKGROUP_MESSAGE_BODY, network-only)` 逐条取正文；`WorkgroupDashboardTab` 行点击 `onSelectMember` 切左会话；`workgroup-graph.ts` 广播展开为「除 sender 外全部成员」各一条边；`NewSessionDialog` 控制器过滤 `status==='online' && (type!=='cloud' \|\| (cloudHost?.status==='RUNNING' && !cloudHost.deletedAt))`，数据源 `GET_ACP_CAPABILITIES` / `GET_CONTROLLER_WORKSPACES_ENABLED` / `GET_ACP_SERVER_OPTIONS` + `REFRESH_ACP_SERVER_OPTIONS`，模式·模型「默认」哨兵 `__default__` 不传 | `apps/agent-web/src/` |
| F15 | 测试现状与命名：`service.test.ts`（T-WG1~8）、`handler.test.ts`（T-WGMCP1~9）、`schemas/workgroup.test.ts`（T-WGSCHEMA1）、`030-workgroup-indexes.test.ts`（T-WGMIG1~3）、`tests/api/src/agent-api/workgroup.test.ts`（API-WG1~5）、`tests/e2e/src/workgroup.spec.ts`（E2E-WG1~6）、`WorkgroupTabs.test.tsx` / `workgroup-graph.test.ts`（T-WGW3a~e）。其中 `API-WG2` 断言「GraphQL 预览不写已读」需按 D5 改写 | 各测试文件 |
| F16 | 校验常量与 PRD 一致：名称 `WORKGROUP_NAME_MAX_LENGTH=64`、目标 `STATUS_DESCRIPTION_MAX_LENGTH=2000`（PRD ≤2000 ✓）；消息 `subject≤200 / description≤1000 / body≤200_000`；`SLUG_PATTERN = ^[a-zA-Z0-9_-]{1,64}$`——兜底 `human-<ts>-<shortId>` 合法 | `service.ts` L17-20/L243-244/L525-527 |

## 4. 实现步骤

TDD 总口径：每 Phase 先写测试（红）→ 实现（绿）→ 重构收敛单一来源（common-rules TDD Workflow）。新用例统一前缀 **T-WGO\***（与一期 T-WG\* 区分），工具层增量沿用 T-WGMCP10~11、双写守卫扩展 T-WGSCHEMA1 断言。

### Phase 0：契约先行（TDD：T-WGSCHEMA1 扩展先红）

1. `contracts/workgroup.graphql`（修改，与提案 §3.1 逐字同形）：
   - `input CreateWorkgroupInput { name goal controllerId acpServerType controllerWorkspaceId modeId modelId }`、`input WorkgroupMessageInput { slug subject description body receivers }`（后四项可选，`body` 必填）；
   - `extend type Mutation`：`createWorkgroup(input: CreateWorkgroupInput!): Workgroup!`、`sendWorkgroupMessage(id: ID!, input: WorkgroupMessageInput!): WorkgroupMessage!`；
   - `enum WorkgroupMemberKind { ORCHESTRATOR MEMBER HUMAN }`、`Workgroup.unreadForHuman: Int!`、`WorkgroupMessage.unreadForHuman: Boolean!`；
   - `workgroupMessageBody(id: ID!): WorkgroupMessageBody` 注释修订（D5）：不改变其他成员未读，但记 `@人类` 自身已读（`(messageId, 'human')`），用于人类展开正文收敛高亮与徽标；
   - 契约头注释修订：写入口由「收敛 MCP」扩为「角色级写收敛 MCP + 用户侧 `createWorkgroup` / `sendWorkgroupMessage` 两入口」；错误口径节补 `global workspace is read-only` 白名单说明。
2. 测试先红：`graphql/schemas/workgroup.test.ts` **T-WGSCHEMA1** 扩展断言——两 input / 两 mutation / `HUMAN` 枚举值 / 两个 `unreadForHuman` 字段在契约与 `schemas/workgroup.ts` 双向同现（先红：schema 未改）。

### Phase 1：模型与纯函数（TDD：T-WGO10 / T-WGO4 兜底子项先红）

1. `models/workgroup-member.ts`（修改）：`WORKGROUP_MEMBER_KINDS` 增 `'HUMAN'`；新增 `HUMAN_SLUG = 'human'`（与 `ORCHESTRATOR_SLUG` 同文件）；`kind` 字符串存储**零迁移**。
2. `service.ts` 类型同步（修改）：`WorkgroupMemberView.kind` / `mapMember` 联合类型扩 `'HUMAN'`；`WorkgroupView` / `WorkgroupMessageView` 增 `unreadForHuman`（Int / Boolean）。
3. `services/workgroup/human-unread.ts`（新增，纯函数单一来源，D6）：
   - `isHumanUnread(message: {senderSlug, receiverSlugs}, hasHumanRead: boolean): boolean` —— `receiverSlugs` 含 `human` 或为空（广播）**且** `senderSlug !== 'human'` **且** 无 `(messageId, 'human')` 已读；
   - `countHumanUnread(messages, humanReadIds): number`（聚合口径同源）。
4. `services/workgroup/human-message-defaults.ts`（新增，纯函数单一来源，D8）：`deriveHumanMessageDefaults(body)` → `{ slug: 'human-<ts>-<shortId>', subject, description }`（正文单行化截取，subject 前 80 字、description 前 200 字）。
5. 测试先红：**T-WGO10**（人类未读判定矩阵：定向/广播/自己发送排除/已读排除/聚合计数）、**T-WGO4a**（兜底 slug 格式与截取口径稳定性、空 body 拒绝）。

### Phase 2：服务层——建组双链路、@人类 生命周期、人类发消息、落库后调度（TDD：T-WGO1~12 先红）

1. 建组共用私有方法（修改 `service.ts`，D1）：抽取 `createGroupCore(userId, params: {name, goal, workspaceId, controllerWorkspaceId, controllerId, agentConfig})` —— 建组 → 生成 @orchestrator + **@人类** 两行 → `startMemberSession` → 回写 `orchestratorMemberId`，失败置 `FAILED` 保留行 + `WORKGROUP_CREATE_FAILED`（口径与现 `create()` 逐字一致）；`@人类` 行：`slug=HUMAN_SLUG`、`kind='HUMAN'`、`subject='@人类'`、`state='ACTIVE'`、`sessionId=null`、`initialPrompt=''`。
2. `create()`（修改）= `loadCallerSession` 快照 → `createGroupCore`，返回值 `{workgroupId, name}` 不变（MCP 零回归）。
3. `createByUser(userId, input)`（新增，提案 §3.2.1）：
   - 显式入参 `controllerId / acpServerType / controllerWorkspaceId / modeId / modelId`；`workspaceId` 取 `getWorkspaceContext()`（`actorFilter` / `applyWorkspaceScope` 口径）；
   - 校验顺序：`assertWorkspaceWritable`（D4 归一）→ 名称/目标 `requireText`（1~64 / ≤2000，F16）→ 控制器可见集校验 → `controllerWorkspaceId` 归属校验（`ControllerWorkspace` 属目标 controller，跨控制器/不可见 → `WorkgroupError('NOT_FOUND', 'Workspace not found')`，不泄漏存在性）→ `createGroupCore`；
   - 返回 `WorkgroupView`（复用 `get()`，含 `unreadForHuman` 初始 0）。
4. `sendMessageByHuman(userId, workgroupId, input)`（新增，提案 §3.2.2）：`loadGroup(userId, workgroupId)` 可见集校验 → `deriveHumanMessageDefaults(body)` 兜底缺省 `slug/subject/description`（D8）→ `receivers` 缺省 `['orchestrator']` → 归一后复用 `sendMessage(userId, workgroupId, HUMAN_SLUG, normalized)`（同一 `requireActiveMember` 鉴权、同一落库与调度，**不新增第二套落库/调度实现**）。
5. `@all` 归一（修改 `sendMessage`，D2）：`receivers` 含 `'@all'` → 归一 `receiverSlugs: []`，不参与成员存在性校验；`'@all'` 与具体 slug 混用 → `INVALID_PARAMS`；空数组/缺省仍=广播。
6. 落库后调度（修改 `sendMessage` 尾部 + 新增私有 `dispatchMessage`，D7/D12）：
   - 落库成功后 `void this.dispatchMessage(...).catch(warn)`（fire-and-forget，失败仅 `warn`，不影响返回）；
   - 目标集合 = `receiverSlugs` 展开（空/@all = 全员）→ 过滤：排除 sender 自身、`kind=HUMAN`、`state !== ACTIVE`、`sessionId` 空；轻量校验会话（F4/D3）：文档不存在或 `status==='ended'` → 跳过；
   - 每接收者动作：`KeyedMutex.runExclusive('workgroup-dispatch:${workgroupId}:${memberSlug}')` 内先 `cancelGeneration(sessionId, userId)`（best-effort）再 `addMessage(合成通知)`（best-effort，不 resume）；两步失败仅 `warn` 不中断；
   - 合成通知模板（`workgroup-prompts.ts` 单一来源）：提案 §3.2.4 形态逐字；
   - **投递不写已读记录**（`workgroupmessagereads` 零写入）。
7. `@人类` 生命周期例外（修改）：`archiveGroup` 显式跳过 `kind === 'HUMAN'`（不置 `DESTROYED`、不关会话）；`createMember` 保留 slug 校验扩 `human`（`INVALID_PARAMS`，同 orchestrator 口径，F11）；`destroyMember` 拒 `human`（`INVALID_PARAMS`「不能销毁 @人类 角色」）；`member-status-sync` 无会话不触达 `HUMAN`（防御性跳过即可）。
8. 人类未读与已读收敛（修改）：`listViews` / `get` / `listMessages` 装配 `unreadForHuman`（D6 纯函数 + 已读记录查询）；`getMessageBodyForUser` 返回正文前 upsert `(messageId, 'human')` 已读（仅 human 一条、幂等、不动其他成员，D5）。
9. `workgroup-prompts.ts`（修改，提案 §3.2.5）：`COLLABORATION_RULES` 增补「`@all` 或空数组 = 广播；广播会立即打断全部接收者」「收到工作组消息会打断当前回合，收到通知后请先评估优先级，必要时恢复之前未完成的工作」「群内含 `@人类`（用户本人），向其发消息即可向用户同步/求助」；`buildOrchestratorPrompt` 增「收到 `@人类` 发来的消息后，负责理解用户意图，按需以规范的 `slug / subject / description / body` 整理并通过 `message_send` 拆解/转发给相关成员」；新增 `buildMessageNotification()` 合成通知模板。
10. `platform-servers.ts`（修改）：`message_send.receivers` 描述同步 `@all` 广播语义（F12）。
11. 测试先红（扩展 `service.test.ts` 新 describe + 新建 `human-unread.test.ts` / `human-message-defaults.test.ts`）：
    - **T-WGO1** `createByUser`：成功（显式参数透传 agentConfig/controllerId/controllerWorkspaceId）/ 名称目标长度拒绝 / 全局工作区只读拒绝（`global workspace is read-only` 逐字）/ `controllerWorkspaceId` 跨控制器与不可见 → `Workspace not found` / 拉起失败置 `FAILED` 保留行 + 零半成品 / MCP `create()` 行为零回归；
    - **T-WGO2** 两条建组链路均自动生成且仅生成一个 `@人类`（slug/kind/state/sessionId/destroyedAt 不变量）；
    - **T-WGO3** `archiveGroup` 跳过 `HUMAN`（不置 DESTROYED）+ 其余成员照常收敛 + 幂等；
    - **T-WGO4** `sendMessageByHuman`：仅 body 必填 / slug 兜底格式 / subject·description 截取 / 默认 `receivers=['orchestrator']` / 复用 `sendMessage` 落库（不可变）/ MCP `message_send` 仍全必填；
    - **T-WGO5** `@all` 归一：`['@all']`→广播 / 混用拒绝 / 不参与成员校验 / 空数组广播（含 MCP 路径）；
    - **T-WGO6** 调度过滤：排除 sender 自身 / HUMAN / 非 ACTIVE / 空 sessionId / 会话 `ended` / 会话已删除；
    - **T-WGO7** 调度动作：先 `cancelGeneration` 后 `addMessage`（合成通知逐字断言）/ 两步 best-effort 失败仅 warn / **调度失败不影响 `sendMessage` 返回** / 投递不写已读；
    - **T-WGO8** 保序：同一接收者连续两消息注入顺序 = 落库顺序（可控 Promise 排队断言）；不同接收者并行；
    - **T-WGO9** 保留 slug：`role_create('human')` / `role_destroy('human')` 拒绝（文案口径同 orchestrator）；
    - **T-WGO10** 人类未读纯函数矩阵（Phase 1）；
    - **T-WGO11** `unreadForHuman` 装配（Workgroup 聚合 / WorkgroupMessage 单条 / 广播与自己发送口径）；
    - **T-WGO12** `getMessageBodyForUser` 记 `(messageId,'human')` 已读（幂等、不影响其他成员已读、不可见返回 null 不写）；
    - **T-WGMCP10**（`handler.test.ts`）`message_send` 经 member-tools `@all` 归一广播；**T-WGMCP11** `role_*` 拒绝 `human` 保留 slug。

### Phase 3：GraphQL resolvers（TDD：API 层单测扩展 + 登记守卫）

1. `graphql/schemas/workgroup.ts`（修改，与契约双写 F13）：两 input / 两 mutation / `HUMAN` / 两个 `unreadForHuman` 字段。
2. `graphql/resolvers/workgroup.ts`（修改）：`createWorkgroup` → `createByUser`、`sendWorkgroupMessage` → `sendMessageByHuman`（`requireUser` + `wrap()` 现机制不变，D4/D13）；`unreadForHuman` 字段由 service 装配直接透出；错误白名单**零新增文案**（`WorkgroupError` 逐字 + `global workspace is read-only` 经 D4 归一后逐字）。
3. 登记守卫：`schemas/index.ts` / `resolvers/index.ts` 已登记 workgroup，扩展后回归断言（`resolvers/workgroup.test.ts` 白名单与登记用例扩展）。

### Phase 4：agent-web（TDD：T-WGOW1~5 先红）

1. `graphql/workgroup.ts`（修改）：`GET_WORKGROUPS` / `GET_WORKGROUP` 增 `unreadForHuman`（Workgroup 与 WorkgroupMessage 两处）；新增 `CREATE_WORKGROUP` / `SEND_WORKGROUP_MESSAGE` mutation；类型扩展 `kind: 'ORCHESTRATOR'|'MEMBER'|'HUMAN'`。
2. `components/workgroup/CreateWorkgroupDialog.tsx`（新增，D1 对齐 `NewSessionDialog` 口径）：字段 = 名称（1~64）/ 目标（≤2000）/ 控制器（F14 过滤表达式同款：online + 云电脑 RUNNING 且未软删）/ Harness（`GET_ACP_CAPABILITIES`）/ 项目工作区（`GET_CONTROLLER_WORKSPACES_ENABLED`）/ 模式·模型（`GET_ACP_SERVER_OPTIONS`，「默认」哨兵不传）；提交中禁用、服务端错误原样展示且保持打开、成功 toast + `refetchQueries: [GET_WORKGROUPS]` + `navigate('/workgroups/:id')`。
3. `components/sidebar/WorkgroupsPanel.tsx`（修改）：标题行「+」（`aria-label="新建工作组"`）与空态「暂无工作组」旁入口；条目未读徽标（`unreadForHuman`，0 隐藏）；成员数排除 `kind==='HUMAN'`（D10）。
4. `components/workgroup/WorkgroupMessagesTab.tsx`（修改）：「发送消息」表单——正文必填、接收者默认 `@orchestrator` 可选其他成员或 `@all`、主题/摘要/slug 折叠可选；单条未读高亮（`unreadForHuman`）；展开正文（`GET_WORKGROUP_MESSAGE_BODY`）后同步更新缓存/刷新 `GET_WORKGROUP` 使高亮与侧边栏徽标立即收敛。
5. `components/workgroup/WorkgroupDashboardTab.tsx` + `pages/WorkgroupPage.tsx`（修改）：`@人类` 行独立徽标「人类参与者」（无会话、无状态更新入口）；点击 `@人类` 行**不切左侧会话**、切右侧 Messages tab（D11）；成员数展示排除 HUMAN（页头 `members.length` → 过滤）。
6. `components/workgroup/WorkgroupGraphTab.tsx` / `lib/workgroup-graph.ts`（修改）：`@人类` 作为普通节点参与（session 缺省不画）、消息边照常（广播展开口径已含 human 节点，回归确认）。
7. 测试先红：
    - **T-WGOW1** `CreateWorkgroupDialog`：字段校验 / 控制器过滤含云电脑 RUNNING / Harness 与模式模型数据源与「默认」不传 / 提交禁用 / 失败保持打开 / 成功 navigate；
    - **T-WGOW2** `WorkgroupsPanel`：「+」与空态双入口 / 未读徽标 / 成员数排除 HUMAN；
    - **T-WGOW3** Messages 发送表单：仅填正文可发 / 默认 `@orchestrator` / 可选 `@all`；
    - **T-WGOW4** 未读高亮与展开收敛（徽标+高亮同步消除）；
    - **T-WGOW5** Dashboard `@人类` 行：徽标 / 点击切 Messages tab 不切会话 / 成员数统计。

### Phase 5：测试收口

1. `tests/api/src/agent-api/workgroup.test.ts`：**API-WGO1**（`createWorkgroup` 端到端：参数校验/只读拒绝/`Workspace not found`/建组含 @人类/失败零残留）、**API-WGO2**（`sendWorkgroupMessage` 兜底+默认路由+触发先停后发：接收者会话收到 `acp:cancel` 与合成通知）、**API-WGO3**（`unreadForHuman` 字段 + `workgroupMessageBody` 记 `(messageId,'human')` 已读后收敛）；**API-WG2 按 D5 改写**（「不写已读」→「仅记 @人类 已读、不动其他成员」）；API-WG1/3/4/5 与 T-WGMCP* 回归零改动。
2. `tests/e2e/src/workgroup.spec.ts` 增补：**E2E-WGO1**（侧边栏「+」新建 → 详情页 @orchestrator 会话拉起 + @人类 就位）、**E2E-WGO2**（@人类 仅填正文发消息给 @orchestrator → 编排者会话被停并收到通知）、**E2E-WGO3**（成员向 @人类 发消息 → 侧边栏徽标 + 消息行高亮 → 展开正文即收敛）、**E2E-WGO4**（广播打断除发送者外全员 + Dashboard @人类 行点击切 Messages tab）。
3. 全量回归：agent-api / agent-web 单测 + build + lint；一期 workgroup 与会话/工作流相关用例零回归（E2E-WG1~6）。

### Phase 6：文档与领域模型收口

1. 领域模型同步（§5）复核：代码实现与领域文档一致（以代码为准回写修正）。
2. `docs/engineering/AGENTS.md`「实现计划」追加本计划条目（随本计划同 PR）。
3. 三份 AGENTS 口径：`servers/agent-api/AGENTS.md`「工作组」段（createWorkgroup/sendWorkgroupMessage 两写入口、落库后调度、@人类 与未读口径）、`apps/agent-web/AGENTS.md`（新建对话框/发送表单/未读呈现）、根 `AGENTS.md` 如涉及。

## 5. 领域模型同步

C0-工作群组 两文件已随提案阶段同步（不变量 9/10/11、口径陷阱 4/8/9、HUMAN 状态机例外），本计划**复核 + 小修**（随本计划同 PR 落地）：

- `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`：
  - 不变量 12 收敛错误码口径：「占用保留 slug（`orchestrator`/`human`）→ `INVALID_PARAMS`；占用已存在 slug → `SLUG_CONFLICT`」（消除 `SLUG_CONFLICT`/`INVALID_PARAMS` 二义）；
  - 不变量 9 的「会话非 `ended/removed`」补落库口径注记：「`removed` 为会话删除事件口径，调度前校验 = 会话文档不存在或 `status='ended'` 即跳过」（F4）。
- `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`：`role_create`/`role_destroy` 错误表同步上述口径；复核 `workgroupMessageBody` 已读写入时机表述（L90 已含，以实现为准回写）。
- `00-领域模型库-索引.md` / `02-上下文地图.md`：无上下文增删，本期不动（提案阶段已更新）。
- 实现中发现代码事实与领域模型不一致时，**以代码为准回写修正**对应上下文文档（common-rules「Domain Model Sync」）。

## 6. 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 建组主体整体下沉为 `createGroupCore(userId, params)` 私有方法（建组 → @orchestrator + @人类 两行 → `startMemberSession` → 回写 `orchestratorMemberId`，失败置 `FAILED` 保留行）；MCP `create()`（快照推导）与 `createByUser`（显式入参）共用，`@人类` 生成在两行建成员同批 | F1：抽取点即现 `create()` 主体；双链路行为逐字一致以「共用私有方法 + 双链路测试」锁定（提案实现点 1 风险点） |
| D2 | `@all` 在成员存在性校验**之前**归一为 `receiverSlugs: []`；`@all` 与具体 slug 混用拒绝（`INVALID_PARAMS`「@all 不能与具体接收者混用」）；MCP `message_send` 与人类 `WorkgroupMessageInput.receivers` 同一口径 | F3：现状任何非成员 slug 直接拒绝；混用语义二义（广播 or 定向），显式拒绝最不易误用 |
| D3 | 调度前轻量校验落库口径 = 「`Session` 文档不存在（已删除 ≙ removed）或 `status==='ended'` → 跳过」；`idling` 等其余状态一律先停再发（`acp:cancel` 无害空命令） | F4：`removed` 非落库状态，提案 D4 的 `ended/removed` 表述按代码事实校正；跳过即覆盖「不写死消息、不 resume」 |
| D4 | `assertWorkspaceWritable` 的普通 `Error` 在 `createByUser`/`sendMessageByHuman` 内 try/catch 归一为 `WorkgroupError('FORBIDDEN', WORKSPACE_READ_ONLY_MESSAGE)`（文案逐字 `global workspace is read-only`）；`wrap()` 机制与白名单零改动 | F9：workgroup `wrap()` 只放行 GraphQLError/WorkgroupError，普通 Error 会被收敛 `internal error`；归一到 WorkgroupError 逐字透传是改动最小路径 |
| D5 | `workgroupMessageBody`（`getMessageBodyForUser`）返回正文前 upsert `(messageId, 'human')` 已读（幂等、仅 human 一条、不动其他成员）；一期「GraphQL 预览不写已读」口径（一期计划 D16）就此废止，契约注释 / API-WG2 / 领域模型三处同步修订 | F6：PRD 功能点 5「展开查看正文即记为已读，高亮与徽标立即收敛」硬性要求；`@人类` 无 MCP 工具，`message_body` 已读链路对人类不可达，GraphQL 是人类唯一取正文入口 |
| D6 | 人类未读判定/聚合一单一来源 `services/workgroup/human-unread.ts` 纯函数；`WorkgroupView`/`WorkgroupMessageView` 增 `unreadForHuman` 查询装配（实时计算不加缓存，沿用 `listUnread` 查询形态） | 提案实现点 6「口径单一来源」；量级（单组数百条）实时计算可接受（提案 4.2） |
| D7 | 调度落点 = `WorkgroupService` 私有 `dispatchMessage`，`sendMessage` 落库后 `void …catch(warn)` fire-and-forget；模块级单例 `KeyedMutex`，per-接收者 `runExclusive('workgroup-dispatch:${workgroupId}:${memberSlug}')`；调度链路不嵌套同 key（非可重入） | F8 先例（interrupt-retry per-key 串行）；同接收者跨消息保序、不同接收者并行（D10）；fire-and-forget 保证调度失败不影响工具返回 |
| D8 | 人类消息兜底纯函数 `deriveHumanMessageDefaults(body)`：slug `human-<ts>-<shortId>`（F16 合法）、`subject` = 正文单行化前 80 字、`description` = 前 200 字（不足取实际）；空 body 仍 `INVALID_PARAMS` | 提案实现点 5「兜底截取口径需稳定」；纯函数单一来源便于测试锁定；含时间戳与短随机段避免 slug 冲突 |
| D9 | `createByUser` 返回 `WorkgroupView`（复用 `get()` 装配，含 `unreadForHuman=0`）；MCP `create()` 返回值 `{workgroupId, name}` 零改动 | 契约 `createWorkgroup: Workgroup!`；MCP 工具返回零回归 |
| D10 | 成员数统一排除 `kind=HUMAN`：前端 `WorkgroupsPanel` / `WorkgroupPage` 展示过滤 + `workgroup_list` 的 `WorkgroupSummary.memberCount` 同口径（Graph 节点仍含 `@人类`） | PRD「成员数不含 @人类」；服务端/前端双侧同口径防展示漂移 |
| D11 | Dashboard 点击 `@人类` 行：不切左侧 `SessionView`（`sessionId=null` 会切出空白错误态），改为切右侧 Messages tab；`@人类` 行「人类参与者」徽标、无状态更新入口 | PRD 功能点 6 硬性要求 |
| D12 | 调度不变式汇总锁定：目标集合过滤（sender/HUMAN/非 ACTIVE/空 sessionId/会话缺失或 ended）→ 每接收者「cancelGeneration → addMessage」两步均 best-effort → 不 resume、不写已读、失败仅 warn；合成通知模板 `workgroup-prompts.ts` 单一来源 | 提案 D3~D6、实现点 2；T-WGO6/7 测试逐条锁定 |
| D13 | 错误白名单零新增文案：新写路径沿用 `INVALID_PARAMS` / `NOT_FOUND` / `SLUG_CONFLICT` / `WORKGROUP_CREATE_FAILED` / `FORBIDDEN` 等现有码，resolver `wrap()` 机制不变 | 提案 3.1.4「不新增错误码」；白名单逐字透传是契约口径 |
| D14 | 新用例统一前缀 `T-WGO*`（service/纯函数/前端 `T-WGOW*`），工具层增量续用 `T-WGMCP10~11`、双写守卫扩展既有 `T-WGSCHEMA1`、API/E2E 增量 `API-WGO*`/`E2E-WGO*` | 与一期 `T-WG*`/`T-WGMCP*` 编号空间隔离，避免测试编号冲突与误读 |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd servers/agent-api && pnpm run test -- src/services/workgroup/service.test.ts \
  src/services/workgroup/human-unread.test.ts src/services/workgroup/human-message-defaults.test.ts
cd servers/agent-api && pnpm run test -- src/services/workgroup/handler.test.ts
cd servers/agent-api && pnpm run test -- src/graphql/schemas/workgroup.test.ts src/graphql/resolvers/workgroup.test.ts
cd servers/agent-api && pnpm run test
cd apps/agent-web && pnpm run test -- src/components/workgroup src/components/sidebar src/lib/__tests__/workgroup-graph.test.ts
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
| R1 | fire-and-forget 调度异常影响 `message_send` / 发消息返回 | 调度整体 try/catch 仅 warn（D12）；T-WGO7 显式断言「调度失败不影响成功返回」 |
| R2 | `KeyedMutex` 非可重入，调度链路嵌套同 key 死锁/抛错 | D7 固定 key 形态且 `runExclusive` 外不再取同 key；`isReentrantLockError` 先例兜底 |
| R3 | `workgroupMessageBody` 写已读回归一期语义（其他成员未读被误吞） | D5 仅写 `(messageId,'human')` 一条；T-WGO12 断言不动其他成员；API-WG2 改写 + 契约注释同步 |
| R4 | 建组双链路行为漂移（MCP vs 用户创建） | D1 共用 `createGroupCore` + T-WGO1/T-WGO2 双链路测试锁定；失败置 `FAILED` 保留行口径逐字一致 |
| R5 | 广播打断误伤发送方 / `@人类`（无会话被调度） | D12 过滤排除 sender 与 HUMAN；T-WGO6 矩阵锁定 |
| R6 | `@all` 与具体 slug 混用语义二义 | D2 显式拒绝混用（`INVALID_PARAMS`），T-WGO5 锁定 |
| R7 | 未读聚合实时计算在消息量增长后变慢 | 单组数百条量级沿用 `listUnread` 查询形态可接受（提案 4.2）；后续如需再引入计数缓存（本期不做） |
| R8 | 兜底 slug/截取不稳定导致冲突或不可读 | D8 纯函数 + 时间戳/随机段；`SLUG_CONFLICT` 预检 + E11000 兜底一期机制零改动 |

回滚：零迁移零新集合（`kind` 字符串枚举扩展），回退 agent-api / agent-web 版本即可；新增 GraphQL 字段/枚举值对旧客户端兼容（纯增量）；`workgroupMessageBody` 写已读为幂等 upsert，回退后不再写入、已有记录无副作用。

## 9. 验收 checklist

- [ ] 契约评审通过（`contracts/workgroup.graphql`：两 input / 两 mutation / `HUMAN` / `unreadForHuman`×2 / `workgroupMessageBody` 注释修订，与手写 schema 双写全等）。
- [ ] 需求 1 验收逐条过：无已有会话可建组进入详情页；创建组 `status=ACTIVE`、`orchestratorMemberId` 非空、@orchestrator 会话已拉起且目标已送达、`@人类` 行存在；失败零残留；MCP `workgroup_create` 零回归。
- [ ] 需求 2 验收逐条过：定向消息即时「被停 + 合成通知」；广播打断除发送者/`@人类` 外全部在役成员；`idling` 先停再发不报错、会话 ended/已删除跳过不写死消息；同一接收者按落库序保序；投递不改未读、调度失败不影响发送结果。
- [ ] 需求 3 验收逐条过：任意链路建组自带且仅带一个 `@人类`（不可占用/不可销毁/无会话/归档不置 DESTROYED）；人类仅填正文可发（缺省兜底、默认 `@orchestrator`、触发调度）；Agent 间 `message_send` 仍全必填；徽标与高亮展开正文即收敛；`@人类` 自发消息不计自身未读；Dashboard 点 `@人类` 切 Messages tab、成员数不含 `@人类`。
- [ ] 单元测试覆盖达标（T-WGO1~12、T-WGOW1~5、T-WGMCP10~11、T-WGSCHEMA1 扩展先红后绿；workgroup 服务分支覆盖 ≥ 80%）。
- [ ] API 测试通过（API-WGO1~3 + API-WG2 改写 + API-WG1/3/4/5 零回归）；E2E 测试通过（E2E-WGO1~4 + E2E-WG1~6 零回归）。
- [ ] 领域模型同步完成（§5 两处小修 + 实现期以代码为准回写）；`docs/engineering/AGENTS.md` 索引与三份 AGENTS 口径收口。
- [ ] 回归清单全勾：一期 workgroup 全量用例、会话/工作流既有语义零回归；agent-api / agent-web 全量单测 + build + lint 全绿。

## 10. 相关文档

- 关联提案：[[../proposals/20261129-feat-workgroup-optimization.md]]（§3 契约与内部接口、§5 核心流程与实现点、§6 决策 D1~D10、附录 A 代码事实 F1~F12）
- 关联 PRD：[[../../product/draft/20261129-workgroup-optimization.md]]（功能点 1~6、验收标准、异常与边界）
- 需求来源：[Deliay/z-agent-gear#614](https://github.com/Deliay/z-agent-gear/issues/614)；需求总 PR：[PR #619](https://github.com/Deliay/z-agent-gear/pull/619)（feat/workgroup-optimization → main）
- 一期先例：[[20261128-feat-workgroup.md]]（实现计划模板与 T-WG*/T-WGMCP* 测试基线）、[[../proposals/20261128-feat-workgroup.md]]
- 关联 Contract：`contracts/workgroup.graphql`（修改）、`contracts/agent-session.graphql`（零改动）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync）、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`
- 先例参考：[[20261103-feat-workflow-node-interrupt-retry.md]]（KeyedMutex per-key 串行与 addMessage 注入先例）、[[20261104-feat-session-management-optimization.md]]（统一只读判定与会话生命周期口径）
