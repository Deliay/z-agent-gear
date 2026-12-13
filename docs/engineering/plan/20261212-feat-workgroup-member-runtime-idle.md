---
description: Workgroup 优化（#761）实现计划——成员运行态读模型（按选择集惰性装配）、非预期停滞两层闭合闭环（催成员 → 唤醒编排者并同步标记停滞 + 升级到人）、members_list 编排者观测工具、人类一键催促与通知类别增量；含 contract/backend/frontend/infra/qa 任务拆分、TDD/DDD 落点、测试矩阵、零迁移执行顺序、上线单、F1~F22 代码事实与 D1~D18 计划期裁决
type: Permanent
---

# Workgroup 优化（成员运行态 · 非预期空闲催促闭环）- 实现计划

**功能名称**：Workgroup 优化 · 运行态与催促闭环（Issue #761）
**关联提案**：[[../proposals/20261212-feat-workgroup-member-runtime-idle.md]]
**关联 PRD**：[[../../product/draft/20261212-workgroup-member-runtime-idle.md]]
**计划版本**：v1.0
**创建日期**：2026-12-12
**feat-branch**：`feature/20261212-workgroup-member-runtime-idle`
**主 PR**：[Deliay/z-agent-gear#790](https://github.com/Deliay/z-agent-gear/pull/790)（base: `main`；本计划与 API spec 追加提交同 PR）
**领域模型影响**：上游节点已同步 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`C0-工作群组/01-聚合与实体.md`、`D0-渠道集成/00-上下文概览.md`、`D0-渠道集成/01-聚合与实体.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划**不新增领域概念**，实现期只做「代码向已锁定领域模型对齐」；若发现代码事实与领域模型不一致，按 §6.3 以代码为准回写修正（当前已知差异见 F13/D11）。

> 本计划是 [[../proposals/20261212-feat-workgroup-member-runtime-idle.md]]（v1.2，PR #790 复审 LGTM）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **评审状态**：PR #790 于 2026-12-13 **Approved（LGTM）**。上游将三层递进收口为两层闭合闭环（`0→1` 催成员、`1→2` 唤醒编排者并同步标记停滞 + 升级到人），复位入口收窄为 4 处（`dispatchMessage` 不复位），新输入守卫改比 `input` 消息 `_id` 游标。本计划逐项按 v1.2 口径拆解，不修改上游方案；评审意见的落实映射见 §8.3。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下六组改动：

1. **契约增量**：`WorkgroupMember` 6 个只读运行态字段（`statusUpdatedAt` / `sessionStatus` / `lastSessionActivityAt` / `idleActionCount` / `idleActionAt` / `idleStalled`）+ `nudgeWorkgroupMember(id, memberId, note)`；`NotificationCategory.WORKGROUP_INTERVENTION` 与 `workgroup.idle.escalated` 事件类型。
2. **运行态读模型（agent-api）**：新增 `member-runtime.ts` 批量装配 `sessions.status` + `acpmessages` 最新活动时间；`WorkgroupService.get / listViews / listMemberRuntime` 通过同一装配函数输出运行态；GraphQL resolver 按请求选择集惰性装配，侧边栏默认 0 次额外查询；`listViews` 顺带消除既有逐组 `get` 的 N+1。
3. **非预期停滞检测（agent-api）**：新增 `member-idle-detector.ts`，监听 `session:status` 的 `idling && promptCompleted` 边沿 → 8s 防抖 → `statusSeq` 二次核验 → `input` 消息 `_id` 游标守卫 → 「未汇报」判定 → 成员行 CAS 计数 → 第 1 层催成员 / 第 2 层唤醒编排者 + 同步标记停滞 + 入队升级。
4. **编排者观测与人类介入（agent-api）**：`members_list` 工具（仅 `@orchestrator`）、`nudgeWorkgroupMember` mutation（落 `@人类` 消息 + 直接 `addMessage` 注入 + 复位停滞周期）、成员汇报纪律 / 编排者告警处置纪律 / 三类注入文案收口 `workgroup-prompts.ts`。
5. **前端运行态与催促入口（agent-web）**：`status-matrix.ts` 运行态矩阵与「停滞」派生视觉；`graphql/workgroup.ts` 基础 fragment / 运行态 fragment 分片；Dashboard 成员行运行态、最后活动时间、申报状态、停滞标记与「催促继续」备注输入；Graph 节点按运行态着色；通知偏好新增「工作组干预」类别。
6. **验证与收口**：单测（判定矩阵 / CAS 幂等 / 两层动作 / 闭环可达性 / 复位入口）、API 集成 `API-WGRI*`、E2E `E2E-WGRI1`、契约防漂移与既有能力零回归。

### 1.2 不在范围

承接提案 §1.3 与 PRD §5.2：

- `disconnected` 自动恢复 / 自动重启 / 自动 resume（本期只透出与人工处置）。
- 会话页手动「停止」与系统主动打断的信号追溯（受复位规则与次数上限约束）。
- 常驻定时扫描 / 停滞历史报表 / 跨工作组全局停滞看板。
- 新增通知渠道（复用既有 Web Push / Webhook / 偏好 / 免打扰 / 在线抑制）。
- 工作流节点会话的 idle 中断重试（`services/workflow/orchestrator.ts` 零改动）。
- 消息不可变、未读判定、「先停后发」调度语义与 `senderSlug` 身份模型变更；系统升级提醒**不落群消息**。
- `@orchestrator` 自身进入自动催促（它是处置方）。
- 数据库迁移脚本 / 索引变更 / 存量数据回填。
- `admin-web`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller` 的代码改动（理由见 §3.2/§3.3）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与防漂移<br/>workgroup.graphql 6 字段 + nudge mutation<br/>notification.graphql 1 类别<br/>手写 schema 与 T-WGSCHEMA/T-NTSCHEMA 先红]
    P1[Phase 1 运行态读模型<br/>models 2 字段 + member-runtime.ts<br/>service view/batch + resolver 惰性装配<br/>T-WGMR* 先红]
    P2[Phase 2 检测与闭环<br/>member-idle-detector.ts<br/>4 处复位 + nudgeMember<br/>T-WGID* 先红]
    P3[Phase 3 编排者与通知<br/>members_list + prompts 纪律<br/>WORKGROUP_INTERVENTION + idle.escalated<br/>T-WGMCP/T-WGPR/T-NT* 先红]
    P4[Phase 4 前端<br/>status-matrix + fragment 分片 + codegen<br/>Dashboard/Graph/催促入口/通知偏好<br/>T-WGWEB* 先红]
    P5[Phase 5 QA 收口<br/>API-WGRI* + E2E-WGRI1<br/>领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P4
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P1 --> P5
    P2 --> P5
```

- **契约先行（Phase 0）**：`contracts/workgroup.graphql` / `contracts/notification.graphql` 与手写 schema 同日修改；`schemas/workgroup.test.ts`、`schemas/notification.test.ts` 逐字段/逐枚举比对先红后绿。
- **Phase 1 与 Phase 2 可并行**：读模型（装配）与写路径（检测）只共享 `WorkgroupMember` 字段与 `resetIdleCycle` 助手；实现时先落 `models/workgroup-member.ts` 与 `service.resetIdleCycle`，避免并行冲突。
- **Phase 3 依赖 Phase 2**：第 2 层的通知入队与编排者唤醒需要检测器 CAS 返回计数；`members_list` 复用 Phase 1 装配。
- **Phase 4 依赖 Phase 1/3**：前端运行态字段依赖后端契约；催促入口依赖 `nudgeWorkgroupMember`；通知偏好依赖类别枚举。
- **发布顺序（§7.1）**：agent-api → agent-web。旧前端忽略新增字段；新前端必须后发（否则 `Cannot query field` / 运行态为空）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller；前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① 头注追加 Issue #761 增量说明与「读时 join / 零迁移 / 上限服务端单一来源」口径；② `WorkgroupMember`（:70-90）追加 `statusUpdatedAt: String`、`sessionStatus: String`、`lastSessionActivityAt: String`、`idleActionCount: Int!`、`idleActionAt: String`、`idleStalled: Boolean!`，注释逐字采用提案 §3.1 的语义与近似口径；③ `extend type Mutation`（:238）追加 `nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!` 及允许/拒绝条件注释 | 提案 §3.1；PRD 功能点 1/4/5；F1 |
| `contracts/notification.graphql` | 修改 | ① `NotificationCategory`（:10）追加 `WORKGROUP_INTERVENTION`；② 头注事件类型从「三类」改为四类（`workgroup.idle.escalated`）；③ 第 70 行「全部 8 类」与第 159 行「恰好覆盖 8 类」改为 9 类；④ 注释标注「工作组干预」默认开启、可关闭、深链 `/workgroups/{id}` | 提案 §3.2；F13 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 零错误 | frontend-rules L1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | `NotificationCategoryValue`（:2118）追加 `'WORKGROUP_INTERVENTION'`（手写类型与生成物同形） | F13/F18 |

### 3.2 backend

#### agent-api（核心改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/workgroup-member.ts` | 修改 | 在既有 `statusUpdatedAt` / `failReason` 旁（:57-61）新增 `idleActionCount: { type: Number, default: 0 }`、`idleActionAt: { type: Date, default: null }`；**不加索引、不写迁移、不做回填**；存量文档缺字段按 0 / null 读取 | 提案 §4.1；F3 |
| `servers/agent-api/src/services/workgroup/member-runtime.ts` | 新增 | ① `MEMBER_RUNTIME_MAX_IDLE_ACTIONS = 2`（上限唯一常量，服务端私有）；② `loadMemberRuntime(sessionIds: string[]): Promise<Map<string, { sessionStatus: string \| null; lastSessionActivityAt: string \| null }>>`：`Session.find({_id:{$in}}).select('status').lean()` 一次 + `AcpMessage.aggregate([{ $match: { sessionId: { $in } } }, { $group: { _id: '$sessionId', last: { $max: '$createdAt' } } }])` 一次；空数组直接返回空 Map（零查询）；③ `applyMemberRuntime(member, runtime, idleActionCount)` 纯函数：`sessionStatus` / `lastSessionActivityAt` / `idleStalled = count >= 2 && sessionStatus === 'idling'`，HUMAN / 无 session / 会话行缺失为 null/false；④ 由 service `mapMember(member, runtime)` 单点消费（不再保留未使用的批量包装），HUMAN 不查询。**不 import GraphQL 类型**，保持服务层可单测 | 提案 §4.1/§5.3；F5/F6 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① `WorkgroupMemberView`（:67-80）追加 6 个字段；`mapMember`（:155-170）映射 `statusUpdatedAt` / `idleActionCount`（缺省 0）/ `idleActionAt`，运行态字段先置 null/false；② 新增 `private async assembleViews(groups, opts?: { withRuntime?: boolean }): Promise<WorkgroupView[]>`，把现有 `get` 的成员/消息/已读装配抽成批处理：一次 `WorkgroupMember.find({workgroupId:{$in}}).sort(...)` + 一次 `WorkgroupMessage.find({workgroupId:{$in}}).sort(...)` + 一次人类已读批量查询；`withRuntime` 时跨组收集全部 `sessionId`，调用 `loadMemberRuntime` **一次**；保持 `members` 的 `kind desc, createdAt asc` 与 `messages` 的 `createdAt asc` 顺序；③ `get(userId, workgroupId, opts?)`（:1182）改为调用 `assembleViews([group], opts)`；④ `listViews(userId, archived?, opts?)`（:1222）改为一次取 groups 后调用 `assembleViews(groups, opts)`，**消除逐组 `get` 的 N+1**；⑤ 新增 `listMemberRuntime(workgroupId): Promise<WorkgroupMemberView[]>`（强制 `withRuntime=true`，供 `members_list`）；⑥ 新增 `resetIdleCycle(workgroupId, slug \| memberId)`：`$set { idleActionCount:0, idleActionAt:null }`，仅匹配 ACTIVE；⑦ 4 处复位挂钩：`updateStatus`（:1092）在 `$set` 中同时复位；`sendMessage`（:731）落库成功后对**发送者成员**复位（`senderSlug !== HUMAN_SLUG` 且非 HUMAN）；`nudgeMember` 成功后复位；恢复钩子 CAS `FAILED→ACTIVE` 成功后复位；**`dispatchMessage`（:835）显式不复位**；⑧ 新增 `nudgeMember(userId, workgroupId, memberId, note?)`：`assertWritable()` → `loadGroup` 可见性 → 按 `{_id: memberId, workgroupId}` 读成员 → 校验 `kind !== HUMAN`、`state === ACTIVE`、`sessionId` 非空、`Session.status === 'idling'`、组 ACTIVE 未软删 → 校验 `note` 长度（≤500，超出 `INVALID_PARAMS`）→ 由 `buildHumanNudgeMessage(note)` 生成正文 → `WorkgroupMessage.create`（`senderSlug = HUMAN_SLUG`、`receiverSlugs = [member.slug]`，slug 走 `deriveHumanMessageDefaults` 的唯一化生成）→ `sessionService.addMessage(member.sessionId, { direction:'input', type:'text', content })`（**不 cancel**，失败仅 `warn`）→ `resetIdleCycle` → 返回 `mapMessage`；⑨ 恢复钩子（:1275-1310）CAS 成功分支追加复位 | 提案 §3.1/§3.4/§5.2/§5.4-7；F4/F7/F8/F9 |
| `servers/agent-api/src/services/workgroup/member-idle-detector.ts` | 新增 | ① `IDLE_DEBOUNCE_MS = 8_000`、`IDLE_ACTION_MAX = 2`（与 member-runtime 共用单一来源）；② `startWorkgroupIdleDetector(): () => void`：`sessionService.onSessionStatus` 注册，返回注销函数；仅处理 `status === 'idling' && promptCompleted === true`；按 sessionId 记录 `lastHandledStatusSeq`，`statusSeq <= lastHandledStatusSeq` 的重复/旧事件直接忽略（防 Pub/Sub 重投重复动作）；③ 事件到达即读 `AcpMessage.findOne({sessionId,direction:'input'}).sort({_id:-1}).select('_id createdAt')`，记 `inputCursor`（无 input 则标 `no-turn-baseline`）；④ 按 sessionId 维护 8s `setTimeout(...).unref()` 防抖 Map，重复事件重置同一 timer；⑤ 定时到期执行：读 `Session`（status/statusSeq/workgroupInstanceId/workgroupMemberId）、`WorkgroupMember`、`Workgroup`；校验三元一致性（`session.workgroupInstanceId === member.workgroupId`、`member.sessionId === session._id`、`member.state === 'ACTIVE'`）、非 HUMAN、非 orchestrator、组 ACTIVE 未归档未软删、仍 `idling`、`statusSeq` 未前进；⑥ 新输入守卫：重读最新 input `_id`，与 `inputCursor` 不同 → `workgroup-idle-skipped reason=new-input-pending`；⑦ 未汇报判定：以最新 input 的 `createdAt` 为回合基线，`member.statusUpdatedAt >= baseline` 或存在 `WorkgroupMessage.senderSlug === member.slug && createdAt >= baseline` → 已汇报，CAS 复位并 `reason=reported`；无基线 → `reason=no-turn-baseline`；⑧ CAS：`WorkgroupMember.findOneAndUpdate({_id, state:'ACTIVE', $or:[{idleActionCount:{$lt:2}},{idleActionCount:{$exists:false}},{idleActionCount:null}]}, [{$set:{idleActionCount:{$add:[{$ifNull:['$idleActionCount',0]},1]}, idleActionAt:now}}], {returnDocument:'after', updatePipeline:true})`——显式放行存量缺字段/null（`$lt` 不命中 missing），pipeline 归一为 0 后 +1；失败 → `reason=capped`；⑨ 新计数 1：`buildContinueNudge()` → `sessionService.addMessage`（不 cancel），日志 `workgroup-idle-nudged`；新计数 2：`buildIdleAlertNotice(member)` → 编排者会话可注入（`connecting/idling/running` 且有 session）则 `addMessage`（不 cancel），`disconnected/ended/缺失` 跳过并 warn；**同一 CAS 分支内**调用 `notificationEventPublisher.enqueueWorkgroupIdleEscalated(...)`，`eventId = workgroup-idle:${memberId}:${new Date(idleActionAt).getTime()}`；⑩ 所有跳过路径输出 `workgroup-idle-skipped` + `reason`，注入/入队失败 best-effort 不抛 | 提案 §5.1/§5.4；D1-D15；F7/F8/F10 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` | 修改 | `WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS`（:114-168）追加 `members_list`：`description` 逐字采用提案 §3.3，`inputSchema={type:'object',properties:{},additionalProperties:false}` | 提案 §3.3；F11 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.ts` | 修改 | `callWorkgroupOrchestratorTool` switch 追加 `members_list`：返回 `{ group:{id,name,status}, members: workgroupService.listMemberRuntime(workgroupId) }`，字段按提案 §3.3 的 camelCase；沿用 `requireOrchestratorScope` + `assertMemberScope`（无 scope `SCOPE_REQUIRED`、普通成员 `FORBIDDEN`）；不新增催促工具 | 提案 §3.3；F11 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | 修改 | ① `buildMemberPrompt` 的 `STATUS_RULES` 追加「回合结束前必须 `status_update` 或 `message_send` 汇报；受阻须明确声明且仅当前回合有效，新回合需重新声明」；② `buildOrchestratorPrompt` 追加「收到停滞告警先 `members_list` 核对，再决定催促/协助/销毁；不得无脑重复催促；已声明受阻成员应协助或销毁」；③ 新增文案单一来源：`buildContinueNudge()`（第 1 层温和催促，要求继续并汇报、受阻需再次声明）、`buildIdleAlertNotice(input)`（第 2 层编排者告警，含成员/最后活动/已处理次数/申报状态）、`buildIdleEscalation(input)`（人类通知标题/摘要，只含元数据）、`buildHumanNudgeMessage(note?)`（人工催促正文，缺省「请继续当前任务…」+ 可选备注，备注单行化并限长） | PRD 功能点 6；提案 §5.4-9；F12 |
| `servers/agent-api/src/services/notification/types.ts` | 修改 | ① `INTERACTION_WINDOWS_MS`（:41）追加 `WORKGROUP_INTERVENTION: 5 * 60 * 1000`；② `INTERACTIVE_CATEGORIES`（:53）加入该类别；③ `NOTIFICATION_EVENT_TYPES`（:61）追加 `workgroupIdleEscalated: 'workgroup.idle.escalated'`；④ `NotificationEventEnvelope.data`（:82-87）追加可选 `workgroupId?: string \| null; memberSlug?: string \| null` | 提案 §3.2；F13/F14 |
| `servers/agent-api/src/models/notification-preferences.ts` | 修改 | `NOTIFICATION_CATEGORIES`（:12-23）追加 `'WORKGROUP_INTERVENTION'`（9 类；`defaultCategorySettings` 自动默认全开） | 提案 §3.2；F13 |
| `servers/agent-api/src/services/notification/event-publisher.ts` | 修改 | ① `CATEGORY_TITLES`（:28）追加 `WORKGROUP_INTERVENTION: '工作组需要人工介入'`；② 新增 `enqueueWorkgroupIdleEscalated(input): Promise<void>`：`eventType='workgroup.idle.escalated'`、`category='WORKGROUP_INTERVENTION'`、`eventId` 由调用方传入（检测器 CAS 时间戳）、`deepLink={frontendUrl}/workgroups/{workgroupId}`、`data.workgroupId/memberSlug`，全链路 try/catch 旁路；③ 信封构造 `data` 补 `workgroupId/memberSlug` 的 null 归一 | 提案 §3.2/§5.1；F14 |
| `servers/agent-api/src/services/notification/preferences-service.ts` | 修改 | 归一化注释与 `validateInput` 文案中的「8 类」改为 `NOTIFICATION_CATEGORIES.length` 动态表述（或「全部通知类别」），避免新增类别后文案腐化；缺失类别补默认开启逻辑保持不变 | F13；D11 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | `WorkgroupMember`（:35-48）追加 6 字段；`extend type Mutation`（:120 附近）追加 `nudgeWorkgroupMember`；逐字与契约一致 | 提案 §3.1；F2 |
| `servers/agent-api/src/graphql/schemas/notification.ts` | 修改 | `NotificationCategory`（:3-12）追加 `WORKGROUP_INTERVENTION` | 提案 §3.2；F2 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | ① 新增本地 `wantsMemberRuntime(info: GraphQLResolveInfo): boolean`：递归遍历 `info.fieldNodes` 的 selectionSet（含 inline fragment 与 `info.fragments` 的 fragment spread），命中 `members { sessionStatus \| lastSessionActivityAt \| statusUpdatedAt \| idleActionCount \| idleActionAt \| idleStalled }` 任一即 true；② `Query.workgroups` / `Query.workgroup` 将 `{ withRuntime: wantsMemberRuntime(info) }` 传给 `listViews/get`；③ 新增 `Mutation.nudgeWorkgroupMember` resolver：`requireUser` → `wrap(() => workgroupService.nudgeMember(...))`，`note` 可空；④ `WorkgroupMember` 既有 `agentConfig` 归一保持不变，不新增运行态字段级 resolver（运行态由 service 单点计算） | 提案 §3.1/§5.3；F2/F5/F15；D1/D2 |
| `servers/agent-api/src/index.ts` | 修改 | 在既有 `startWorkgroupMemberStatusSync()` / `startWorkgroupSessionResumeHook()`（:370-377）之后注册 `startWorkgroupIdleDetector()` 并记录组件启动日志；检测器使用 `onSessionStatus` 多监听，不占用 `onSessionIdled` 单槽位 | 提案 §5.4-1；F8/F10 |

**无需改动但需核对**：`servers/agent-api/src/services/workflow/orchestrator.ts`（工作流 idle 中断重试单槽位保持）、`member-status-sync.ts`（`ended/removed → FAILED` 语义不变，`disconnected` 仍不升级）、`session-lifecycle-subscriber.ts`（已透传 `promptCompleted/statusSeq`，不改）。

#### controller-api / admin-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/controller-api` | 零改动 | `acp-session-manager` 已在回合结束发布 `session:status { status:'idling', promptCompleted:true, statusSeq }`（:1559-1625），`session-command` 已分配 `statusSeq`（:577-578）；本期只消费，不改协议与状态机 |
| `servers/admin-api` | 零改动 | 成员运行态、停滞计数、工作组通知均为用户侧运行时数据；admin-api 无工作组读写面，也不触达通知偏好/Outbox 用户侧链路 |
| `servers/cloud-controller` | 零改动 | 与云电脑工作负载/升级通道无关；本需求只读写 agent-api 的 MongoDB 集合 |
| `packages/agent-controller` | 零改动 | 平台 MCP（含 `members_list`）由 agent-api 的 `handleWorkgroupMcpRequest` 实现；CLI 不参与工作组读模型与检测器 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | ① `WorkgroupMemberData`（:31-50）追加运行态字段（`statusUpdatedAt` / `sessionStatus` / `lastSessionActivityAt` / `idleActionCount` / `idleActionAt` / `idleStalled`），均按「基础查询可能缺失」设计为可空（`sessionStatus` 等 `\| null`），`idleActionCount` 缺省 0；② 拆 `WORKGROUP_MEMBER_RUNTIME_FIELDS`，`GET_WORKGROUP` 使用 `WORKGROUP_MEMBER_FIELDS + RUNTIME`，`GET_WORKGROUPS` 保持基础 fragment（侧边栏不请求运行态）；③ 新增 `NUDGE_WORKGROUP_MEMBER` mutation + `NudgeWorkgroupMemberMutation/Variables` 类型；`SEND_WORKGROUP_MESSAGE` 等既有文档保持 | 提案 §3.1/§5.3；F16/F17；D13 |
| `apps/agent-web/src/graphql/generated/*` | 生成物 | 契约/operation 变更后 `graphql:codegen` 再生成；`graphql:check` + `tsc -b` 硬门禁 | frontend-rules L1 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | ① 新增 `WORKGROUP_MEMBER_RUNTIME_MATRIX: Record<'running'\|'idling'\|'connecting'\|'disconnected'\|'ended', StatusVisual>`：执行中 `info`、空闲中 `muted`、连接中 `warning`、断连 `destructive`、已结束 `muted`；② 新增 `WORKGROUP_MEMBER_STALLED_VISUAL`（`warning`，label「停滞」）；③ 新增 `workgroupMemberRuntimeVisual(member): StatusVisual \| null` 唯一派生入口：HUMAN → null；`state === 'FAILED'` → 异常；`state === 'DESTROYED'` → 已销毁；`state === 'CREATING'` → 创建中；`idleStalled` → 停滞；否则按 `sessionStatus` 命中矩阵；`ACTIVE` 但运行态缺失 → 中性「已就绪」（不冒用「工作中」）；保留 `WORKGROUP_MEMBER_STATE_MATRIX` 兼容其他调用方；④ 新增 `workgroupMemberRuntimeLabel` / `isWorkgroupMemberNudgeable`（`!archived && kind!=='HUMAN' && state==='ACTIVE' && sessionStatus==='idling'`） | PRD 功能点 1/4/5；F15；D14 |
| `apps/agent-web/src/lib/format.ts` | 修改 | 新增 `formatRelativeTimeText(value, now?)`：`刚刚 / N 分钟前 / N 小时前 / 昨天 / N 天前 / 本地日期`，供「最后活动于 X 分钟前」；保留 `formatRelativeTime`（侧边栏紧凑口径） | PRD 功能点 1；D13 |
| `apps/agent-web/src/lib/workgroup-graph.ts` | 修改 | `WorkgroupGraphMemberInput` / `WorkgroupGraphNode` 追加可选 `sessionStatus?` / `idleStalled?`，原样透传不参与布局；既有边聚合逻辑零变更 | PRD 功能点 1（Graph tab）；F19 |
| `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 修改 | ① props 增 `onNudgeMember?: (member, note?) => Promise<void>` 与 `nudgedSlug`；② 成员行徽标改用 `workgroupMemberRuntimeVisual(member)`，`ACTIVE + idling` 显示「空闲中」而非「工作中」；③ 空闲 / 停滞行追加「最后活动于 {formatRelativeTimeText(lastSessionActivityAt)}」与 `statusUpdatedAt`（`formatShortDateTime` + `title` 原始 ISO）；④ 停滞行显示「停滞」徽标 + `idleActionCount` / `idleActionAt`（最近处理时间）；⑤ 新增「催促继续」按钮（仅 `isWorkgroupMemberNudgeable` 且 `onNudgeMember` 存在时渲染，`data-testid="workgroup-member-nudge-{slug}"`），点击打开 `WorkgroupNudgeDialog`；催促进行中互斥禁用全部入口（对齐既有 resume 互斥）；⑥ 既有「继续」（FAILED）逻辑保留 | PRD 功能点 1/4/5；F17；D14 |
| `apps/agent-web/src/components/workgroup/WorkgroupNudgeDialog.tsx` | 新增 | 备注输入（可选、单行化、≤500 字，空备注允许）、发送中 loading、错误逐字展示服务端文案、重复点击/并发只提交一次；成功后关闭并触发父级刷新；使用既有 `Dialog` 组件与中文文案 | PRD 功能点 5；D14 |
| `apps/agent-web/src/components/workgroup/WorkgroupGraphTab.tsx` | 修改 | 节点卡片视觉改用 `workgroupMemberRuntimeVisual({ kind, state, sessionStatus, idleStalled })`；空闲 / 停滞 / 断连不再显示「工作中」；节点尺寸与布局常量不变 | PRD 功能点 1；F19 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | ① 新增 `useMutation(NUDGE_WORKGROUP_MEMBER)`；`handleNudgeMember(member, note?)` 调用 mutation，`await refetch()` 刷新成员行与 Messages；服务端错误 `toast.error` 逐字展示；② 向 `WorkgroupDashboardTab` 下发 `onNudgeMember`；③ 详情查询 `GET_WORKGROUP` 5s 轮询保持 `notifyOnNetworkStatusChange:false`（已有）；④ 归档 / 删除 / resume 逻辑不变 | PRD 功能点 5；F17 |
| `apps/agent-web/src/components/sidebar/WorkgroupsPanel.tsx` | 修改 | **仅核对**：继续使用 `GET_WORKGROUPS` 基础 fragment；不请求运行态字段；15s 轮询与归档懒加载不变。若 `WorkgroupMemberData` 运行态字段可空，列表计数逻辑无需改动 | 提案 §5.3；F16；D13 |
| `apps/agent-web/src/lib/notification-labels.ts` | 修改 | `NOTIFICATION_CATEGORY_ORDER`（:8）、`NOTIFICATION_CATEGORY_LABELS`、`NOTIFICATION_CATEGORY_HINTS` 追加 `WORKGROUP_INTERVENTION: '工作组干预'` / 「成员非预期停滞时提醒」；顺序置于 `WORKFLOW_INTERVENTION` 后 | 提案 §3.2；F18 |
| 测试（先红后绿） | 新增/修改 | 见 §5 测试矩阵：`lib/__tests__/status-matrix.test.ts`、`format.test.ts`、`workgroup-graph.test.ts`、`graphql/__tests__/workgroup.test.ts`、`components/workgroup/__tests__/WorkgroupDashboardTab.test.tsx`（新增）、`WorkgroupNudgeDialog.test.tsx`（新增）、`WorkgroupTabs.test.tsx`、`pages/__tests__/WorkgroupPage.test.tsx`、`components/settings/__tests__/NotificationPreferencesCard.test.tsx`、`WorkgroupDashboardTab.browser.test.tsx`（新增） | TDD §4 |

#### admin-web（零改动）

无改动。理由：本需求只落在前台工作组详情页与 agent-api 读模型；`admin-web` 无工作组页面，也不消费 `contracts/workgroup.graphql` / `notification.graphql` 的用户侧类别枚举。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无**。`workgroupmembers` 仅新增 2 个带默认值的可选字段；无索引、无回填、无集合变更。存量文档读取时 Mongoose 缺省为 0 / null |
| 通知偏好兼容 | 无迁移：`preferences-service.normalizePreferences` 对缺失类别补默认开启，存量 8 类文档读时自动呈现 9 类；保存时前端全量提交 9 类 |
| 契约/代码生成 | `contracts/*.graphql` 变更后：agent-web `graphql:codegen`；后端手写 schema 与契约双写守卫必须同 PR 绿 |
| 依赖 | 无新增 npm 依赖 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新服务、新端口、新环境变量 |
| 日志 | 新增结构化事件（提案 §7.3）：`workgroup-idle-detected`、`workgroup-idle-skipped{reason}`、`workgroup-idle-nudged`、`workgroup-idle-alerted`、`workgroup-idle-escalated`、`workgroup-idle-alert-undeliverable`、`workgroup-member-nudge`、`workgroup-idle-counter-reset`；错误进 `err` 字段，禁止 `console` |
| 链路 | 不新增常驻扫描器；8s 防抖 timer `unref`；检测器挂 `onSessionStatus` 多监听，不抢工作流单槽位 |
| 发布顺序 | agent-api（契约 + 读模型 + 检测器）→ agent-web（运行态 + 催促入口 + 通知偏好） |
| 回滚 | 见 §7.2；无迁移脚本、无数据回滚；新字段与新类别保留不影响旧版本读取 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/member-runtime.test.ts` | 新增 | T-WGMR1~5：批量装配（running/idling/无会话/HUMAN/会话缺失）、最后活动时间取最大值、`idleStalled` 派生、空 sessionId 数组零查询（mock 断言不调用 Session/AcpMessage）；未请求运行态时 service 不调用装配，零额外查询由 T-WGID16 断言 | 提案 §9；F5/F6 |
| `servers/agent-api/src/services/workgroup/member-idle-detector.test.ts` | 新增 | T-WGID1~12：边沿过滤（bare idling 不触发）、8s 防抖同会话去重、`statusSeq` 前进跳过、input `_id` 游标变化跳过、已汇报跳过、无基线跳过、非 ACTIVE / HUMAN / orchestrator / 归档跳过、CAS 0→1 催成员、CAS 1→2 同时告警 + 入队、CAS 失败 capped、编排者不可达仍入队、`idleStalled` 派生、注入失败 best-effort | 提案 §9；F7/F8/F10 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | 扩展：4 处复位（`updateStatus` / `sendMessage` / `nudgeMember` / 恢复钩子）与 `dispatchMessage` 不复位；`nudgeMember` 成功/拒绝矩阵；`get/listViews` 运行态装配与顺序；`listMemberRuntime` 强制装配 | 提案 §9；F4/F7/F9 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.test.ts` | 修改 | `members_list`：作用域拒绝（`SCOPE_REQUIRED` / `FORBIDDEN`）、返回结构与 Dashboard 同源、含已销毁/异常成员、不含消息正文 | 提案 §9；F11 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 修改 | 成员汇报纪律、受阻仅当回合有效、编排者先查询再处置、三类注入文案包含性与单一来源 | PRD 功能点 6；F12 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | `WorkgroupMember` 逐字段比对自动覆盖 6 新增字段与 mutation；新增断言 6 字段 + `nudgeWorkgroupMember` 双向同现 | 提案 §9；F2 |
| `servers/agent-api/src/graphql/schemas/notification.test.ts` | 修改 | 枚举逐字比对覆盖 `WORKGROUP_INTERVENTION`；类别数量守卫按 `NOTIFICATION_CATEGORIES.length`（9） | 提案 §9；F13 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | `wantsMemberRuntime` 选择集（基础 fragment false / 运行态 true / fragment spread / inline fragment）；`nudge` 错误透传；运行态字段与 service 同源 | 提案 §9；F15 |
| `servers/agent-api/src/services/notification/*.test.ts` | 修改 | `preferences-service.real.test.ts` / `settings-service.test.ts`：9 类全开；`event-publisher.test.ts`：`workgroup.idle.escalated` 信封字段与幂等；`types` 编译期 Record 全覆盖 | 提案 §9；F13/F14 |
| `tests/api/src/agent-api/workgroup-optimization.test.ts` | 修改 | 新增 §4.5 `API-WGRI1~12`（细则见独立 spec [[20261212-feat-workgroup-member-runtime-idle-api-spec.md]]）；复用既有 fake controller / `newWorkgroup` / MCP relay 夹具 | 提案 §9；F20 |
| `tests/api/src/agent-api/notification-settings.test.ts` | 修改 | 既有 API-NT20（:146-149）「8 类全开」改为 9 类；API-NT28（:699/:802）「8 类全关」变体改为按 `NOTIFICATION_CATEGORIES` 全量关闭；新增 `WORKGROUP_INTERVENTION` 默认开启断言 | F13；§3.4 通知偏好兼容 |
| `tests/e2e/src/workgroup.spec.ts` | 修改 | 新增 `E2E-WGRI1`（`isolated`，单条黄金路径）：成员空闲 → Dashboard「空闲中 / 最后活动于」→ 一键催促 → 消息可见 + 成员恢复执行；编排者 `members_list` 经真实平台 MCP 断言 | 提案 §9；F21 |
| 前端测试 | 新增/修改 | `T-WGWEB1~9` + `T-WGWEB-B1~2`，见 §5 | 提案 §9；F15-F19 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（按 Phase）

| Phase | 先红测试 | 最小实现 | 重构 |
|---|---|---|---|
| 0 | `schemas/workgroup.test.ts` 6 字段 + mutation 失败；`notification.test.ts` 缺类别失败 | 契约 + 手写 schema 同步 | 抽出字段注释常量？不做，保持双写逐字 |
| 1 | `member-runtime.test.ts` 装配/零查询；`resolver/workgroup.test.ts` 选择集 | `member-runtime.ts` + view 字段 + `assembleViews` | 把 `get`/`listViews` 的重复装配收敛到 `assembleViews`；确认 `listViews` 无 N+1 |
| 2 | `member-idle-detector.test.ts` 判定矩阵、CAS、两层动作、闭环可达性 | 检测器 + `resetIdleCycle` + `nudgeMember` | 把「跳过原因」枚举收口为常量；把 CAS/注入拆成可注入依赖便于单测 |
| 3 | `orchestrator-tools.test.ts` / `workgroup-prompts.test.ts` / `event-publisher.test.ts` | `members_list` + 纪律文案 + 通知类别/事件 | 文案与事件信封字段单一来源；避免工具层复制读模型 |
| 4 | `status-matrix.test.ts`、`WorkgroupDashboardTab.test.tsx`、`WorkgroupPage.test.tsx`、`NotificationPreferencesCard.test.tsx` | 运行态矩阵、fragment 分片、Dashboard/Graph/催促入口 | 把「是否可催促」「运行态视觉」收敛到 `status-matrix` / `isWorkgroupMemberNudgeable`，组件不写第二套映射 |
| 5 | `API-WGRI*`、`E2E-WGRI1` | 端到端联调 | 以 API spec 的断言逐条对齐；补 fake controller 延迟变体防假绿 |

规则：一次只写一个行为测试；RED 状态不重构；每个 Phase 结束全量 `test` + `tsc` + `lint`。

### 4.2 DDD 落点

- **聚合与实体**：`WorkgroupMember` 仍是成员聚合根内的实体；新增 `idleActionCount` / `idleActionAt` 是两个**持久化审计字段**，不是新状态枚举；「停滞周期」是服务端派生状态，禁止在 DB 增加 `stalled` 布尔或第三套状态字段。
- **不变量**：
  1. 运行态 `sessionStatus` / `lastSessionActivityAt` 只读时 join，唯一事实源 `Session.status` / `Acpmessage.createdAt`；
  2. 自动推进上限恒 2，CAS 是唯一生效点（filter 放行存量缺字段/null，pipeline 归一为 0 后 +1；达 2 不再自增），跨实例/跨重启有效；
  3. 复位仅 4 处（成员自报、成员发群消息、人工催促、会话恢复），`dispatchMessage` 不复位；
  4. 第 2 层必须在同一 CAS 分支内完成「唤醒编排者 + 标记停滞 + 入队升级」，编排者不可达不跳过升级；
  5. 升级通知不落 `WorkgroupMessage`，不冒充成员身份。
- **领域事件**：`workgroup.idle.escalated` 是 C0 → D0 的集成事件；`eventId` 取 CAS 写入的 `idleActionAt` 毫秒值，保证同周期幂等；`data` 只带 `workgroupId/memberSlug` 元数据。
- **统一语言**：UI/日志/文案统一使用「执行中 / 空闲中 / 连接中 / 断连 / 已结束 / 异常 / 停滞」；「最后活动于 X 分钟前」不得写成「已空闲 X 分钟」；「催促继续」≠「继续」（后者仅 FAILED 恢复）。

## 5. 测试矩阵

| 层 | ID | 文件 | 核心断言 | 红/绿 |
|---|---|---|---|---|
| 单测（读模型） | T-WGMR1~5 | `services/workgroup/member-runtime.test.ts` | 批量装配、缺失会话/HUMAN、最后活动 MAX、`idleStalled` 派生、空数组零查询（未请求运行态零额外查询见 T-WGID16） | 先红 |
| 单测（检测） | T-WGID1~12 | `services/workgroup/member-idle-detector.test.ts` | 边沿/防抖/`statusSeq`/`_id` 游标/未汇报/无基线/状态过滤/CAS 两层/不可达仍升级/capped/闭环可达 | 先红 |
| 单测（服务） | T-WGID13~18 | `services/workgroup/service.test.ts` | 4 复位 + dispatch 不复位、nudge 校验矩阵、`get/listViews` 装配、`listMemberRuntime` | 先红 |
| 单测（工具/提示词） | T-WGMCP1~3 / T-WGPR1~4 | `orchestrator-tools.test.ts` / `workgroup-prompts.test.ts` | `members_list` 作用域与结构、纪律段包含性、三类文案 | 先红 |
| 契约防漂移 | T-WGSCHEMA1 / T-NTSCHEMA1 | `schemas/workgroup.test.ts` / `notification.test.ts` | 6 字段 + 1 mutation + 1 类别逐字一致 | 先红 |
| 前端单测（L2 unit） | T-WGWEB1~9 | `lib/__tests__/status-matrix.test.ts`、`format.test.ts`、`workgroup-graph.test.ts`、`components/workgroup/__tests__/WorkgroupDashboardTab.test.tsx`、`WorkgroupNudgeDialog.test.tsx`、`pages/__tests__/WorkgroupPage.test.tsx`、`graphql/__tests__/workgroup.test.ts`、`NotificationPreferencesCard.test.tsx` | 运行态视觉优先级、`isWorkgroupMemberNudgeable`、最后活动文案、催促入口可见性/互斥、fragment 分片（侧边栏不含运行态）、9 类偏好 | 先红 |
| 前端浏览器（L2 browser） | T-WGWEB-B1~2 | `WorkgroupDashboardTab.browser.test.tsx` | 窄视口成员行无横向溢出（`expectNoHorizontalOverflow`）；长状态文案 `truncate` 不撑破 | 先红 |
| API 集成（L3） | API-WGRI1~12 | `tests/api/src/agent-api/workgroup-optimization.test.ts` | 运行态一致性、nudge 成功/拒绝、两层动作、P0 短间隔回归、编排者不可达仍升级、不复位闭环、复位四入口、跳过矩阵、多实例 CAS、`members_list` 权限 | 先红（细则见独立 spec） |
| E2E（L4） | E2E-WGRI1 | `tests/e2e/src/workgroup.spec.ts` | Dashboard 空闲态 → 催促 → 消息可见 + 恢复；真实平台 MCP `members_list` | 先红 |
| 零回归 | 既有 | `tests/api` workgroup 套件、`tests/e2e/workgroup.spec.ts`、agent-web WorkgroupsPanel / WorkgroupTabs / notification tests | 建组/角色/消息未读/Worktree/恢复/归档删除/工作流中断重试全绿 | 绿 |

> API 集成的可独立执行细则（范围/环境/数据准备/用例步骤与断言/失败判定）见 [[20261212-feat-workgroup-member-runtime-idle-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

### 6.1 字段与索引

| 集合 | 字段 | 类型 | 默认 | 索引 |
|---|---|---|---|---|
| `workgroupmembers` | `idleActionCount` | Number | 0 | 无新增（按 `_id` / `workgroupId` 读写，既有索引足够） |
| `workgroupmembers` | `idleActionAt` | Date | null | 无新增 |

- 无回填脚本：存量文档缺字段时 Mongoose 读取按 schema 默认值物化；`mapMember` 再做 `Number(...) ?? 0` / `Date \| null` 防御。
- `WorkgroupMember` 运行态字段（`sessionStatus` / `lastSessionActivityAt` / `idleStalled`）不落库，禁止新增持久化快照。
- 通知类别不是独立集合字段：`NotificationPreferences.categories` 是数组；新增类别通过 `NOTIFICATION_CATEGORIES` 常量与读时归一化生效，无迁移。

### 6.2 迁移执行顺序

1. **contract + 手写 schema + 模型字段**同一提交（无迁移）；跑契约防漂移测试。
2. **agent-api 部署**：先发布 `member-runtime` / `service` / `resolver`（只读字段），再发布检测器与通知（同一镜像内顺序无外部依赖；检测器启动前 `WorkgroupMember` 字段已存在）。
3. **agent-web 部署**：codegen 后再构建；旧 agent-api 不会返回新字段，新前端必须后发，避免 `Cannot query field`。
4. **通知偏好兼容**：无需脚本；用户首次打开设置页时读到 9 类全开（缺失补默认），保存时全量提交。
5. **回滚**：见 §7.2；字段与 Outbox 事件保留不清理。

### 6.3 实现期领域模型核对

- 以代码为准核对 `C0-工作群组/01-聚合与实体.md` 的字段表（`idleActionCount` / `idleActionAt` / 6 个读模型字段）与 `D0-渠道集成/01-聚合与实体.md` 的 9 类枚举；若实现与文档不一致，同 PR 回写文档（`common-rules.md` Domain Model Sync）。
- 当前已知「文档先行、代码滞后」：领域模型 D0 已写 9 类，代码/契约仍是 8 类 → 本计划 Phase 0/3 落地后一致（D11）。

## 7. 上线单

### 7.1 发布步骤

| # | 步骤 | 命令 / 检查 | 通过标准 |
|---|---|---|---|
| 1 | 契约与 schema 合并 | `pnpm --dir apps/agent-web run graphql:check`；agent-api `pnpm --dir servers/agent-api run test -- src/graphql/schemas` | 防漂移测试绿 |
| 2 | 后端单测 + 类型 | `pnpm --dir servers/agent-api run test`；`pnpm --dir servers/agent-api run build` | 全绿、无 `tsc` 错误 |
| 3 | 前端单测 + 构建 | `pnpm --dir apps/agent-web run test`；`pnpm --dir apps/agent-web run build` | unit + browser 全绿 |
| 4 | API 集成 | `aspire start && aspire wait agent-api controller-api`；按 spec 注入 `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `MONGODB_URI` / `REDIS_URL` 运行 `API-WGRI*` | 全绿、无 skip 核心用例 |
| 5 | E2E | `aspire start && aspire wait agent-web agent-api controller-api`；运行 `E2E-WGRI1` | 黄金路径通过 |
| 6 | 发布 agent-api | 构建镜像 → 滚动更新 | 健康检查通过；日志出现 `workgroup-idle-detector` 启动 |
| 7 | 发布 agent-web | 后发；确认 `GET_WORKGROUP` 含运行态字段 | Dashboard 空闲成员显示「空闲中」；侧边栏无加载抖动 |
| 8 | 线上冒烟 | 创建测试工作组 → 成员 idle → 等 8s 观察窗口 → 第 1 层催促；再 idle → 第 2 层告警 + 通知 | 计数 0→1→2；`WORKGROUP_INTERVENTION` 通知可关闭；无重复告警 |

### 7.2 回滚方案

- **应用回滚**：agent-web → agent-api 按发布逆序回滚镜像；旧 agent-api 忽略新 DB 字段；旧前端不请求新字段。
- **数据回滚**：不需要。`idleActionCount/idleActionAt` 为附加字段；新类别偏好条目保留，旧版本 `normalizePreferences` 会忽略未知类别（读取时按旧 8 类归一），保存时旧前端提交 8 类，不破坏文档。
- **通知回滚**：若 `WORKGROUP_INTERVENTION` 引发误报，可先在通知偏好关闭该类别（无需发版）；仍异常则回滚 agent-api，Outbox 中未投递事件按既有死信/时效窗口收敛。
- **检测器熔断**：如需紧急停用，回滚 agent-api 或临时下线 `startWorkgroupIdleDetector()` 注册（不改数据）；不得通过删除字段/清空计数回滚（会丢失审计）。
- **回滚验证**：Dashboard 运行态仍可读（旧前端忽略）、催促入口消失（旧前端）、群消息/未读/恢复/归档零回归。

### 7.3 监控告警

| 信号 | 来源 | 阈值 / 动作 |
|---|---|---|
| 第 2 层升级速率异常 | 日志 `workgroup-idle-escalated` / Outbox `eventType=workgroup.idle.escalated` | 单工作组 1 小时内 > 5 次 → 告警排查是否成员提示词/工具异常 |
| 编排者告警不可达 | 日志 `workgroup-idle-alert-undeliverable` | 持续 > 10 分钟 → 告警（编排者会话异常，需人工） |
| 通知入队失败 | 日志 `notification-outbox` error + `eventId` | 任意 error → 告警；检查 Redis/Mongo |
| 停滞成员堆积 | `workgroupmembers { idleActionCount: 2, state: 'ACTIVE' }` 且 `Session.status='idling'` | 单工作组 > 3 个且持续 > 30 分钟 → 告警 |
| 检测器跳过原因分布 | `workgroup-idle-skipped{reason}` | `new-input-pending` 异常高 → 检查注入链路；`no-turn-baseline` 高 → 检查消息落库 |
| 通知死信 | `notificationoutboxes.deliveries.status=DEAD_LETTER` 且 category=`WORKGROUP_INTERVENTION` | 任意新增 → 告警 |
| 既有回归 | `session:status` / `notification:dispatch` 错误率 | 较基线上升 > 20% → 回滚评估 |

> 不新增指标埋点/常驻扫描；以上均基于既有结构化日志与 Outbox 查询，符合提案 §7.3。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| — | **无新增 / 无变更** | 复用 `MONGODB_URI` / `REDIS_URL` / `FRONTEND_URL` 等既有配置；8s 防抖与上限 2 为代码常量，不下发前端、不暴露 env |

### 7.5 灰度与验证

- 先单实例 agent-api 验证检测器（多副本 CAS 由 API-WGRI10 覆盖）；确认无重复催促后扩到全副本。
- 观察 24h：升级通知数量、跳过原因、Outbox 死信、成员恢复率。
- 前端先小范围用户验证「催促继续」入口与备注输入无横向溢出（L2 browser）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实（F）

| # | 文件 / 位置 | 事实 | 对计划的影响 |
|---|---|---|---|
| F1 | `contracts/workgroup.graphql:70-90` | `WorkgroupMember` 仅有 `statusSubject/statusDescription/state/sessionId/failReason/agentConfig`，无运行态字段；Mutation（:238）无催促入口 | Phase 0 必须新增 6 字段 + 1 mutation |
| F2 | `servers/agent-api/src/graphql/schemas/workgroup.ts:35-48`、`:120`；`schemas/notification.ts:3-12` | 手写 schema 与契约双写；`schemas/workgroup.test.ts` 通过 `COMPARED_DEFINITIONS` 逐字段比对 | 契约与手写 schema 必须同 PR 修改，否则 T-WGSCHEMA1 红 |
| F3 | `servers/agent-api/src/models/workgroup-member.ts:37-81` | 成员模型已有 `statusUpdatedAt`，无 `idleActionCount/idleActionAt`；唯一索引仅 `{workgroupId,slug}` 与 `{workgroupId,state}` | 新增 2 字段零迁移；无需新索引 |
| F4 | `servers/agent-api/src/services/workgroup/service.ts:53-80`、`:155-170` | `WorkgroupMemberView` / `mapMember` 未透出 `statusUpdatedAt` 与运行态 | Phase 1 扩展 view + mapper |
| F5 | `service.ts:1182-1240` | `get` 单组装配；`listViews` 逐组 `await this.get`（N+1），且无运行态 | 必须抽出 `assembleViews` 并让 `listViews` 批量化；否则侧边栏轮询放大（PR #790 P1 根因） |
| F6 | `models/acp-message.ts:20` | 既有 `{sessionId:1, createdAt:1}` 索引，支持最新消息 `MAX(createdAt)` 聚合 | 运行态批量装配无需新索引 |
| F7 | `service.ts:731-833`、`:835-912`、`:1092-1118` | `sendMessage` 落库后 fire-and-forget `dispatchMessage`（先 cancel 再 addMessage）；`updateStatus` 只写申报；`dispatchMessage` 不复位任何计数（当前无计数） | 4 处复位挂钩中 `dispatchMessage` 明确不加；nudge 不走 `dispatchMessage`（避免多余 cancel） |
| F8 | `service.ts:1275-1310`；`member-status-sync.ts:53-55` | 恢复钩子与状态同步均挂 `sessionService.onSessionStatus`（多监听 Set） | 检测器同样用 `onSessionStatus`；不抢 `onSessionIdled` 单槽位 |
| F9 | `servers/agent-api/src/services/session.ts:131-139`、`:272-297`；`servers/controller-api/src/services/acp-session-manager.ts:1559-1625` | 事件已透传 `promptCompleted` / `statusSeq`；controller 已是唯一 `statusSeq` 写方 | controller-api 零改动；检测器可直接依赖边沿 |
| F10 | `servers/agent-api/src/index.ts:370-377` | 既有工作组成员状态同步与恢复钩子注册点 | 检测器在此注册；启动顺序在字段就绪后 |
| F11 | `services/workgroup/platform-servers.ts:114-168`；`orchestrator-tools.ts:36-72` | 编排者工具仅 `role_create/role_destroy/harness_list/harness_options`；`requireOrchestratorScope` 已有 | 追加 `members_list`；权限口径复用 |
| F12 | `services/workgroup/workgroup-prompts.ts:24-58`、`:66-118` | `STATUS_RULES` 只有「及时更新状态」，无「回合结束必须汇报/受阻当回合有效」；编排者无告警处置纪律 | Phase 3 扩展纪律段与三类文案，保持单一来源 |
| F13 | `models/notification-preferences.ts:12-23`；`contracts/notification.graphql:9-10`；`schemas/notification.ts:3-12`；`types.ts:41-66` | 代码/契约仍是 8 类、3 事件类型；领域模型已写 9 类（文档先行） | Phase 0/3 同步到 9 类 + 4 事件；更新 preferences 文案与测试 |
| F14 | `services/notification/types.ts:71-88`；`event-publisher.ts:113-160` | 信封 `data` 仅 `sessionId/todoId/interactionId/reviewId`；`enqueue` 手工构造 data | 追加 `workgroupId/memberSlug` 可选字段；新增 `enqueueWorkgroupIdleEscalated` |
| F15 | `apps/agent-web/src/lib/status-matrix.ts:180-197`、`:332-338` | `WORKGROUP_MEMBER_STATE_MATRIX.ACTIVE = 工作中`；`workgroupMemberStateVisual` 只按 state | 必须新增运行态矩阵与 `workgroupMemberRuntimeVisual`，禁止组件直接改文案 |
| F16 | `apps/agent-web/src/graphql/workgroup.ts:128-180`、`:223-239`；`sidebar/WorkgroupsPanel.tsx:171` | 一个 `WORKGROUP_FIELDS` 同时服务侧边栏与详情；侧边栏 15s 轮询、详情 5s | 拆基础/运行态 fragment；`GET_WORKGROUPS` 不请求运行态 |
| F17 | `WorkgroupDashboardTab.tsx:115-220`；`WorkgroupPage.tsx:279-286` | Dashboard 只有 state 徽标与 FAILED「继续」，无 nudge；页面已有 resume mutation 模式 | 新增 nudge 入口、备注 dialog、页面 mutation 与 refetch |
| F18 | `lib/notification-labels.ts:8-36`；`NotificationPreferencesCard.tsx:67`；测试断言 8 类 | 前端类别顺序/标签/提示与后端 8 类硬编码 | 追加第 9 类并更新单测/浏览器测试 |
| F19 | `lib/workgroup-graph.ts:18-56`；`WorkgroupGraphTab.tsx:44-80` | Graph 节点只按 `state` 取视觉；输入类型无运行态 | 扩展可选字段并改用运行态视觉 |
| F20 | `tests/api/src/agent-api/workgroup-optimization.test.ts:1-160` | 已有 fake controller / `newWorkgroup` / MCP relay / `memberRows` 夹具，无 idle 用例 | 新增 `API-WGRI*` 直接复用，不重复造夹具 |
| F21 | `tests/e2e/src/workgroup.spec.ts:1-260` | 已有真实平台 MCP relay 与 fake controller、Dashboard 断言 | 新增 `E2E-WGRI1` 黄金路径 |
| F22 | `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md:67-83`；`D0-渠道集成/01-聚合与实体.md:16-50` | 领域模型已写 2 字段、6 读模型字段、9 类、事件 `workgroup.idle.escalated` | 实现只对齐，不再新增领域概念；D11 处理代码滞后 |

### 8.2 计划期裁决（D）

| # | 裁决 | 备选 | 理由 |
|---|---|---|---|
| D1 | `wantsMemberRuntime(info)` 放在 GraphQL resolver 层，`Query.workgroups` / `Query.workgroup` 根据选择集传 `withRuntime` | 在 `get` 内无条件装配 / 每个字段 resolver 单独查 | 侧边栏默认零额外查询；避免字段级 N+1；service 保持与 GraphQL 解耦 |
| D2 | `idleStalled` 在 service/`member-runtime` 计算并写入 view，不新增 GraphQL 字段级 resolver | 字段 resolver 现算 | `members_list` 与 GraphQL 同源；避免两处派生口径漂移 |
| D3 | `listViews` 改为 `assembleViews` 批量装配（组/成员/消息/已读各一次） | 保留逐组 `get` 只在运行态批量 | 现有 N+1 是 PR #790 P1 根因；顺带修复，且运行态仍固定 2 次 |
| D4 | 检测器常量 `IDLE_DEBOUNCE_MS=8000` / `IDLE_ACTION_MAX=2` 只在服务端；`MEMBER_RUNTIME_MAX_IDLE_ACTIONS` 与检测器共用导出 | 前端/契约暴露上限 | 上限是策略而非契约；避免前端自行推断 |
| D5 | 新输入守卫比较最新 `input` 消息 `_id` 游标（事件时记录，防抖后重读） | 比较 `createdAt` 时间戳 | 多节点/写入端毫秒偏差会误判；`_id` 单调且与时钟无关（PR #790 P2） |
| D6 | 回合基线 = 最新 `direction='input'` 消息；无 input 直接跳过（`no-turn-baseline`） | 用会话 `createdAt` / 当前时间兜底 | 宁漏勿误；避免把未知状态当异常（提案 §5.1-6） |
| D7 | CAS 返回的新计数决定动作：1→催成员；2→同分支内「编排者告警 + 入队升级」；CAS 失败→capped | 先 CAS 再二次查询 / 分两次 CAS | 单点仲裁、多副本唯一生效；第 2 层不依赖编排者回执（提案 D5） |
| D8 | 升级 `eventId = workgroup-idle:<memberId>:<idleActionAt 毫秒>` | 随机 UUID / 计数 | 同周期幂等；Outbox 唯一索引去重；计数复位后新周期自然新 key |
| D9 | 编排者告警只 `addMessage` 不 `cancelGeneration`；`disconnected/ended/缺失` 跳过注入但仍入队 | 统一 cancel / 不可达则放弃升级 | 告警是排队提醒；升级不能依赖编排者可用性（提案 §5.4-6/7） |
| D10 | 人工催促 `nudgeMember` 直接 `addMessage` 不 cancel；消息先落库，注入失败仅 warn，计数仍复位 | 走 `dispatchMessage` 先停后发 | 目标已强校验 `idling`；多余 cancel 产生噪声（PR #790 P2-1） |
| D11 | 先改代码到 9 类（契约/模型/schema/前端/测试），领域模型保持已写口径；不新增迁移 | 先回写领域模型到 8 类再等下一期 | 领域模型已锁定 Issue #761 目标；代码滞后属实现欠账（F13） |
| D12 | 复位助手 `resetIdleCycle` 由 4 个入口调用；`dispatchMessage` 不调用；`nudgeMember` 在消息落库后调用 | 在 `dispatchMessage` 统一复位 | 防止 `0→1→2→0` 循环与重复告警（提案 D14） |
| D13 | 前端拆 `WORKGROUP_MEMBER_RUNTIME_FIELDS`；`GET_WORKGROUPS` 基础 fragment，`GET_WORKGROUP` 运行态 fragment；运行态字段类型可空 | 单一全量 fragment | 侧边栏 15s 轮询零额外聚合；类型可空兼容旧服务端/列表摘要 |
| D14 | 运行态视觉/可催促判定收敛 `status-matrix.ts`（`workgroupMemberRuntimeVisual` / `isWorkgroupMemberNudgeable`）；组件只消费 | 各组件自写 badge / 条件 | 词表唯一来源；避免 Dashboard 与 Graph 口径漂移 |
| D15 | 「最后活动于 X 分钟前」使用 `formatRelativeTimeText`；禁止「已空闲 X 分钟」 | 直接复用 `formatRelativeTime`（`5m`） | 口径与 PRD/提案一致；避免把近似值说成精确时长 |
| D16 | `members_list` 输出字段采用提案 §3.3 的 camelCase（与 GraphQL 读模型同形） | 沿用 MCP 其他工具的 snake_case | 工具是读模型镜像，减少映射层；契约已锁定 |
| D17 | `members_list` 强制 `withRuntime=true`，一次批量；不复用 `GET_WORKGROUPS` 路径 | 复用 `get` | 编排者必须拿到全班运行态；固定 2 次查询 |
| D18 | 通知偏好新增类别默认开启；旧偏好文档读时补默认；前端全量提交 9 类 | 需要迁移脚本补条目 | `normalizePreferences` 已具备缺失补默认能力（F13）；零迁移 |

### 8.3 PR #790 评审意见落实映射

| 评审意见 | 上游收口 | 本计划落点 |
|---|---|---|
| P0（复审）三层第 3 层数学不可达 / `0→1→2→0` 循环 | 收口两层闭合闭环；`dispatchMessage` 不复位 | D7/D9/D12；F7；API-WGRI5/6/7/8 |
| P2（复审）新输入守卫时钟偏差 | 改比 `input` 消息 `_id` 游标 | D5；T-WGID4；API-WGRI9 |
| P1 运行态装配惰性 / 侧边栏零额外聚合 | 选择集惰性 + `listViews` 批量 + fragment 分片 | D1/D3/D13；F5/F16；T-WGMR5；API-WGRI1 |
| P1「未汇报」边界（无基线跳过、受阻仅当回合） | 提案 §5.1-6/7；PRD §3.2 功能点 6 | D6；F12；T-WGID6/7 |
| P2 人工催促不 cancel / 近似时间口径 / 链接与期数 | 提案 §5.2、D13、PRD 链接修正、Issue 编号 | D10/D15；F9/F17 |

## 9. 验收 checklist

### 9.1 分阶段

- [ ] **Phase 0**：`contracts/workgroup.graphql` 6 字段 + `nudgeWorkgroupMember`；`contracts/notification.graphql` 第 9 类；手写 schema 与契约双写测试绿。
- [ ] **Phase 1**：`workgroup(id)` 返回 6 字段且与 `sessions` 实时一致；HUMAN/无会话为 `null`/`false`/`0`；`workgroups` 基础查询不触发运行态批量；`listViews` 请求运行态时固定 2 次批量（单测断言零 N+1）。
- [ ] **Phase 2**：未汇报空闲 8s 后第 1 层催促；短间隔（<90s）再次未汇报进入第 2 层；第 2 层同一 CAS 完成「编排者告警 + `idleStalled=true` + 升级入队」；编排者不可达仍升级；`dispatchMessage` 不复位、4 入口复位；多副本仅一次动作。
- [ ] **Phase 3**：`@orchestrator` 可 `members_list` 取得全班运行态；普通成员 `FORBIDDEN` / 无 scope `SCOPE_REQUIRED`；提示词含汇报与处置纪律；`WORKGROUP_INTERVENTION` 默认开启、深链正确、同周期不重复。
- [ ] **Phase 4**：Dashboard 区分执行中/空闲中/连接中/断连/已结束/异常/停滞；空闲行显示「最后活动于 X 分钟前」与申报状态；催促入口仅空闲/停滞可用，备注发送、互斥、成功后复位；Graph 节点同源；侧边栏 fragment 不含运行态。
- [ ] **Phase 5**：`API-WGRI1~12` 全绿（核心用例不 skip）；`E2E-WGRI1` 通过；`tests/api` / `tests/e2e` 既有工作组套件全绿；领域模型与代码一致。

### 9.2 与提案 §10 对齐

- [ ] 运行态字段真实、HUMAN/无会话空值正确。
- [ ] 侧边栏零额外聚合；`listViews` 2 次批量与组数无关。
- [ ] 非预期空闲两层闭环；短间隔回归；编排者不可达仍升级。
- [ ] 编排者触达后成员再停滞：计数保持 2、`idleStalled=true`、不重复通知/催促。
- [ ] 复位仅 4 处；`dispatchMessage` 不复位；重启后上限仍生效。
- [ ] `members_list` 权限与数据同源；`nudgeWorkgroupMember` 成功/拒绝语义与文案。
- [ ] 通知偏好「工作组干预」可开关、深链、同周期一次。
- [ ] 既有能力零回归（建组、角色、消息未读、Worktree、手动继续、归档删除、工作流 idle 重试）。
- [ ] 契约、领域模型、代码三处一致（防漂移测试 + 文档同步）。

### 9.3 发布前门禁

- [ ] `pnpm --dir servers/agent-api run test` / `build`
- [ ] `pnpm --dir apps/agent-web run test` / `graphql:check` / `build`
- [ ] `API-WGRI*` + `E2E-WGRI1` + 既有 workgroup 套件
- [ ] 无 `console`、无微字号（`< 12px`）、无横向溢出（L2 browser）
- [ ] 日志事件字段符合 `contracts/observability.md`；错误进 `err`

## 10. 命令参考

```bash
# 安装依赖
pnpm install

# 服务编排（仅 Aspire）
aspire start && aspire wait agent-api controller-api agent-web
aspire describe agent-api
aspire describe controller-api

# 后端单测 / 类型
pnpm --dir servers/agent-api run test
pnpm --dir servers/agent-api run build

# 契约与前端
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run test
pnpm --dir apps/agent-web run build

# API 集成（示例；按 aspire describe 实际端口）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI='<mongodb-uri>?tlsAllowInvalidCertificates=true' \
REDIS_URL='<redis-uri>' \
pnpm --dir tests/api test -- src/agent-api/workgroup-optimization.test.ts

# E2E（与 API 串行，不并行）
REDIS_URL='<redis-uri>' INTERNAL_API_TOKEN=<token> \
pnpm --dir tests/e2e test -- src/workgroup.spec.ts
```

## 11. 相关文档

- [Issue #761](https://github.com/Deliay/z-agent-gear/issues/761)
- [技术提案] [[../proposals/20261212-feat-workgroup-member-runtime-idle.md]]
- [PRD] [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]
- [API 集成测试 Spec] [[20261212-feat-workgroup-member-runtime-idle-api-spec.md]]
- [领域模型] [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]、[[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]
- [工程规范] [[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- [测试规范] `tests/api/AGENTS.md`、[[../frontend-testing-architecture.md]]
