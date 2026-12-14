---
description: Workgroup 优化（#762）实现计划——成员运行期更换模型的原子编排（写前只读校验 → 停止 → 等待 idling → 切换模型/模式 → 物化成员快照 → 注入续跑提示 → 续跑成功后复位停滞周期）、运行期读模型 4 字段、成员级命令锁共用、编排者 role_switch_model、GraphQL 错误 extensions 透传、agent-gear 配置应用串行门；含 contract/backend/frontend/infra/qa 任务拆分、TDD/DDD 落点、测试矩阵、零迁移执行顺序、上线单、F1~F24 代码事实与 D1~D20 计划期裁决、验收 checklist
type: Permanent
---

# Workgroup 优化（成员运行期更换模型）- 实现计划

**功能名称**：Workgroup 优化 · 成员运行期更换模型（Issue #762）
**关联提案**：[[../proposals/20261213-feat-workgroup-member-switch-model.md]]（v1.0，评审通过）
**关联 PRD**：[[../../product/draft/20261213-workgroup-member-switch-model.md]]（v1.0）
**计划版本**：v1.1（返工修订：契约仅 4 字段、`switchMemberModel` 双定位与 `previousModelId`、`listMembersForOrchestrator`、锁内只读校验转译与 `setMode false`、真实只读留档夹具、配置门生命周期）
**创建日期**：2026-12-13
**feat-branch**：`feature/20261213-workgroup-member-switch-model`
**主 PR**：[Deliay/z-agent-gear#805](https://github.com/Deliay/z-agent-gear/pull/805)（base: `main`；本计划与 API spec 追加提交同 PR）
**领域模型影响**：上游节点已同步 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`C0-工作群组/01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md`（跨上下文口径）、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划**不新增领域概念**；实现期只做「代码向已锁定领域模型对齐」，并按 §6.3 回写两处已知文档滞后（评审待确认事项 3）。

> 本计划是 [[../proposals/20261213-feat-workgroup-member-switch-model.md]] 到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、错误词表以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游评审结论**：通过（PR #805 复审，无阻断项）。上游提出的 3 条待确认事项在本节点裁决为：① `agent-gear` 侧 `acp:set-model` 并发时序**本期硬化**（D14，轻量串行门，不改跨服务协议）；② 写路径 `harness_options` 兜底**按需触发**（D4，未请求切模式时不为空 `modes` 单独探测）；③ 领域模型两处滞后回写**纳入本期**（D19）。落实映射见 §8.3。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下六组改动：

1. **契约增量**：`WorkgroupMember` 4 个只读装配字段（`effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`）+ 2 个轻量类型（`WorkgroupMemberModelOption` / `WorkgroupMemberModeOption`）+ `switchWorkgroupMemberModel(workgroupId, memberId, modelId, modeId, continuePrompt): WorkgroupMember!`；`agentConfig` 注释改为「`acpServerType` 冻结，`modeId/modelId` 运行期可更新」；GraphQL 错误信封改为透传 `extensions.code` / `extensions.details`（仅 WorkgroupError）。
2. **原子编排（agent-api）**：`WorkgroupService.switchMemberModel` 单一实现——锁外校验（可见性 / 入参 / 归属三元 / 权威清单 / 无变更）→ 成员级 `KeyedMutex` → 写前 `assertSessionWritable` → 锁内重读状态 →（`running` 时）`cancelGeneration` + `awaitSessionIdle(15s)` → `setMode`（可选）→ `setModel` → CAS 物化 `agentConfig` → `addMessage` 续跑提示 → **成功后**复位停滞周期。
3. **等待能力（agent-api）**：`SessionService.awaitSessionIdle`（先订阅后读取、`onSessionStatus` 多监听 + 500ms DB 轮询兜底 + 15s 上限、`ended`/`disconnected` 终态提前返回、单槽位 `onSessionIdled` 不占用）。
4. **成员级互斥与读模型**：`dispatchMessage` 与换模型共用同一把成员级锁与同一 key（抽 `member-command-mutex.ts`）；`member-runtime` 同批 `sessions` 查询扩展 `currentModelId` / `currentModeId` / `availableModels` / `modes` / `acpServerType`（批量查询次数恒为 2）；`members_list` 增补 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`，新增 `role_switch_model`。
5. **前端闭环（agent-web）**：Dashboard 成员行当前生效模型 / 模式 / 来源徽标 + 「更换模型」入口；`WorkgroupSwitchModelDialog`（模型 / 模式 / 续跑指令 + 三阶段进度 + 失败步骤）；`graphql/workgroup.ts` 字段与 mutation；`isWorkgroupMemberSwitchable` 收敛 `status-matrix.ts`。
6. **agent-gear 硬化（agent-controller）**：bridge 内对 `setMode/setModel` 与 `sendInput` 做**有界**串行门（5s 上限、永不阻塞 prompt 投递、失败仅本地日志），使「模型配置应用」在同会话内成为续跑提示的前置条件（评审待确认 1 的裁决）。

### 1.2 不在范围

承接提案 §1.3 与 PRD §5.2：

- 跨 Harness 更换（`acpServerType` 变更）与运行期 Harness 迁移；仍由重建角色承担。
- 基于配额 / 成本 / 失败率的自动换模型策略、备用模型链、自动重试。
- `FAILED` / `disconnected` 成员的自动恢复后再切换（仍走既有「继续」或重建）。
- 工作流节点会话的模型切换。
- 群消息 / 通知：不新增群消息、不新增通知类别与渠道（换模型不落群消息）。
- 放宽 `sessionService.setModel/setMode` 的 `idling` 守卫。
- 成员级锁的跨实例化（沿用 `keyed-mutex.ts` 单实例部署约束）。
- 新增 `acp:set-model:result` 回执协议等跨服务协议改造（D14 只在 agent-gear 本地排队）。
- 数据库迁移脚本 / 索引变更 / 存量数据回填（§6）。
- `admin-web`、`admin-api`、`cloud-controller` 代码改动（理由见 §3.2.4 / §3.3.2）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与防漂移<br/>workgroup.graphql 4 字段 + 2 类型 + 1 mutation<br/>手写 schema 与 T-WGSCHEMA1 先红]
    P1[Phase 1 后端基础设施<br/>member-command-mutex.ts<br/>SessionService.awaitSessionIdle<br/>T-WGSIDLE* 先红]
    P2[Phase 2 原子编排<br/>WorkgroupService.switchMemberModel<br/>harness-capability 清单解析 + prompts 续跑文案<br/>T-WGSM* 先红]
    P3[Phase 3 读模型与工具面<br/>member-runtime 扩展 + service effective*<br/>resolver wrap/选择集 + members_list + role_switch_model<br/>T-WGMR/T-WGMCP/T-WGERR 先红]
    P4[Phase 4 前端<br/>graphql + status-matrix + 弹窗 + Dashboard/Page<br/>T-WGWEB* 先红]
    P5[Phase 5 agent-gear 硬化<br/>bridge 配置应用串行门<br/>T-AGCFG* 先红]
    P6[Phase 6 QA 收口<br/>API-WGSM* + E2E-WGSM1<br/>领域模型回写 + 全量回归]

    P0 --> P1
    P1 --> P2
    P0 --> P3
    P2 --> P3
    P0 --> P4
    P3 --> P4
    P2 --> P6
    P3 --> P6
    P5 --> P6
    P4 --> P6
```

- **契约先行（Phase 0）**：`contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts` 同日修改；`schemas/workgroup.test.ts` 逐字段比对先红后绿（新增 2 类型必须加入 `COMPARED_DEFINITIONS`）。
- **Phase 1 无外部依赖，可与 Phase 0 并行推进**：`awaitSessionIdle` 与锁模块都是纯增量，可独立单测。
- **Phase 2 依赖 Phase 1**：编排方法要用锁与等待能力。
- **Phase 3 依赖 Phase 0**：读模型与工具面必须与契约字段同形；`members_list` 复用 Phase 3 的扩展装配，故与 Phase 2 无强依赖但建议同批提交。
- **Phase 4 依赖 Phase 3**：前端读模型字段与 mutation 契约由后端提供；`graphql:codegen` 必须在契约落地后执行。
- **Phase 5 与其余 Phase 无代码依赖**，但发布上属于 `agent-gear` 独立升级通道（§7.5）。
- **发布顺序（§7.1）**：agent-api → agent-web；`agent-gear` 可前后独立升级（不升级时退化为既有会话页同源限制，见 §8.2 D14）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller；前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① 头注追加「本期（#762）增量」段：4 个只读装配字段 + 2 类型 + 1 mutation + 错误 `extensions` 口径 + 「读时 join / 零迁移 / `modeId` 运行期空值语义」；② `WorkgroupMember`（:121-166）在 `agentConfig` 后追加 `effectiveModelId: String`、`effectiveModeId: String`、`availableModels: [WorkgroupMemberModelOption!]`、`availableModes: [WorkgroupMemberModeOption!]`，注释逐字采用提案 §3.1；③ 新增 `type WorkgroupMemberModelOption { id: String! name: String! provider: String }`、`type WorkgroupMemberModeOption { id: String! name: String! description: String }`；④ `WorkgroupMemberAgentConfig`（:168）注释改为「`acpServerType` 创建后冻结；`modeId/modelId` 可经运行期更换模型更新（继承成员首次更换后物化三项，不回退继承）」；⑤ `extend type Mutation`（:345）追加 `switchWorkgroupMemberModel(workgroupId: ID!, memberId: ID!, modelId: String!, modeId: String, continuePrompt: String): WorkgroupMember!` 及提案 §3.1 的严格顺序、`modeId` 语义、`INVALID_PARAMS` 无变更拦截与错误码注释；⑥ 错误信封注释：`wrap()` 对 `WorkgroupError` 透传 `extensions: { code, details? }`，`message` 逐字不变 | 提案 §3.1/§3.3；PRD 功能点 1/2/4/6；F1/F2 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 生成物 | 契约变更后 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 零错误 | frontend-rules L1 |

### 3.2 backend

#### 3.2.1 agent-api（核心改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/member-command-mutex.ts` | 新增 | 成员级命令串行锁**公共模块**：`export const memberCommandMutex = new KeyedMutex()`；`export function memberCommandKey(workgroupId: string, memberSlug: string): string` 返回 `workgroup-command:${workgroupId}:${memberSlug}`（唯一 key 拼装点）。`dispatchMessage` 与 `switchMemberModel` 同时消费，禁止各写一套 key | 提案 §2.3/§5.5/D2；F4 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① 新增 `awaitSessionIdle(sessionId: string, timeoutMs = 15_000): Promise<'idling' \| 'ended' \| 'disconnected' \| 'timeout'>`：**先** `onSessionStatus` 注册监听、**再**读 DB 当前态；初读已 `idling` 立即返回，终态立即返回；否则启动 500ms `setInterval(...).unref()` 轮询兜底并等待事件；收到 `idling` 事件时**二次核读 DB** 再返回；`finally` 中注销监听与定时器；超时返回 `'timeout'`（不抛错，映射交调用方）。② 实现只用 `onSessionStatus` 多监听通道，**不占用** `onSessionIdled` 单槽位。③ 不改 `setMode`/`setModel` 的 `idling` 守卫与 `false` 语义 | 提案 §5.2/D3；F8/F9 |
| `servers/agent-api/src/services/workgroup/harness-capability.ts` | 修改 | 新增纯函数 + 受控探测的清单解析：`resolveSwitchOptions({ session, memberSnapshot, groupDefault, requestedModeId, probe })` —— **写路径**优先取会话 `availableModels` / `modes`；`availableModels` 为空时才调用 `probe()`（`getHarnessOptions(userId, group.controllerId, harness)`）；`modes` **仅在请求了有效非空 `modeId` 时**才因空而探测（评审待确认 2，避免只为补 modes 触发重 IO）；探测失败统一映射 `HARNESS_OPTIONS_UNAVAILABLE`（保留原 message 与 `details`，不新增错误码）；`harness` 取值顺序 `session.acpServerType ?? 成员快照 ?? 组默认` | 提案 §3.5/D4/D4a；评审待确认 2；F7 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | 修改 | 新增 `buildModelSwitchedPrompt(input: { previousModelId: string \| null; modelId: string; modeId: string \| null; continuePrompt?: string \| null }): string`（续跑文案单一来源）：说明「模型已切换为 X（上一模型 Y）→ 请先 `messages_unread` 检查未读 → 按当前任务进度继续未完成工作 → 完成后 `status_update`/`message_send` 汇报 → 受阻请明确说明」；`continuePrompt` 用既有 `singleLine` 单行化后以「附加指令：…」追加，**为空不加行** | 提案 §3.1/§5.1/D8；PRD 功能点 2；F12 |
| `servers/agent-api/src/services/workgroup/member-runtime.ts` | 修改 | ① `MemberRuntimeSnapshot` 追加会话侧事实：`hasSession: boolean`、`currentModelId: string \| null`、`currentModeId: string \| null`、`availableModels: Array<{id;name;provider?}> \| null`、`modes: Array<{id;name;description?}> \| null`、`acpServerType: string \| null`；② `loadMemberRuntime` 的 `Session.find(...).select('status')`（:57）改为 `select('status currentModelId currentModeId availableModels modes acpServerType')`，**仍是一次** `sessions` 查询 + 一次 `acpmessages` 聚合（批量次数恒为 2）；③ 会话行缺失时 `hasSession=false` 且 `availableModels/availableModes/acpServerType=null`；会话存在但清单为空 → `[]`；④ `applyMemberRuntime` 保持 3 个派生字段语义不变（不把模型字段塞进它，避免服务层与读模型职责混淆）。**不 import GraphQL 类型** | 提案 §4.1/§5.4/D9/D4a；F5/F6 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① `WorkgroupMemberView`（:101）追加 `effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes` / `acpServerType`（**`acpServerType` 仅服务层内部字段，供 MCP `members_list` / `role_switch_model` 使用，不进 GraphQL 契约**）；② 新增 `groupDefaults(group)` 纯取用（`agentConfig.acpServerType/modeId/modelId`），`mapMember(member, runtime = new Map(), groupDefaults?)` 第三个可选参数：计算 `effectiveModelId = session.currentModelId ?? snapshot.modelId ?? group.modelId ?? null`、`effectiveModeId` 同口径、`availableModels/availableModes` 直接取会话快照（无会话 null）、`acpServerType` 按 `session.acpServerType ?? snapshot ?? group` 回退；`assembleViews` 传入组默认；③ `dispatchMutex`（:76）删除，改用 `memberCommandMutex` + `memberCommandKey`（`dispatchMessage` :1085 内 `runExclusive` 的 key 与入参不变）；④ `listMemberRuntime(workgroupId, groupDefaults?)` 支持显式传入组默认（缺省时补 1 次 `Workgroup.findOne(...).select('agentConfig')`，仅供非 `members_list` 调用方），并新增 `listMembersForOrchestrator(workgroupId): Promise<{ group: { id; name; status }; members: WorkgroupMemberView[] } \| null>`：**一次** `Workgroup.findOne({_id, deletedAt:null}).select('_id name status agentConfig').lean()`（同一次查询同时拿到组摘要与组默认）+ 一次成员查询 + `loadMemberRuntime` 两次批量，`members_list` 只调这一个方法（组只查 1 次、无逐成员查询）；⑤ 新增 `switchMemberModel(userId, input: SwitchMemberModelInput): Promise<SwitchMemberModelResult>`，`SwitchMemberModelInput = { workgroupId; memberId?; memberSlug?; modelId; modeId?; continuePrompt? }`、`SwitchMemberModelResult = { member: WorkgroupMemberView; previousModelId: string \| null; modelId: string; modeId: string \| null }`（双入口单实现：GraphQL 传 `memberId`，MCP 传 `memberSlug`；两者都缺 → `INVALID_PARAMS`，`memberId` 走 `{_id, workgroupId}`、`memberSlug` 走 `{slug, workgroupId}`）：锁外 `assertWritable` → `loadGroup`（可见性 + `ACTIVE`）→ 读成员（`HUMAN` / `state !== 'ACTIVE'` / 无 `sessionId` → `INVALID_STATE`）→ 读 `Session` 做归属三元校验（`workgroupInstanceId` / `workgroupMemberId`（缺失容忍，与 `nudgeMember` 同口径）/ `member.sessionId === session._id`）→ 状态判定（`connecting`/`disconnected`/`ended`/缺失 → `INVALID_STATE`）→ 参数与长度校验（`modelId` 非空、`continuePrompt` 单行化后 ≤500 否则 `INVALID_PARAMS`）→ 权威清单校验（`MODEL_NOT_AVAILABLE` / `MODE_NOT_AVAILABLE`，`details` 回带清单）→ 无变更拦截（`INVALID_PARAMS`）→ `memberCommandMutex.runExclusive(memberCommandKey(...))`；**锁内**：`assertSessionWritable` 包 `try/catch` 并**显式转译**为 `WorkgroupError('INVALID_STATE', '会话不可写')`（`assertSessionWritable` 抛的是普通 `Error('session is ended' / 'Session not found')`，不转译会被 `wrap()` 吞成 `internal error`）→ 重读 `Session.status`（**非 `running`/`idling` 或行缺失 → `INVALID_STATE`**，覆盖锁外检查后状态漂移）→ **锁内二次无变更校验**（用最新 `currentModelId/currentModeId` 重判，拦住并发重复提交，避免第二条续跑提示）→ 记录 `previousModelId = session.currentModelId ?? 快照 ?? 组默认` → `running` 时 `cancelGeneration` + `awaitSessionIdle`（`timeout` → `SESSION_STOP_TIMEOUT`；`ended`/`disconnected` → `INVALID_STATE`）→ `idling` 直接切换 → **`modeId` 有效非空时** `setMode`（`false` → `INVALID_STATE`，**不继续 `setModel`**，模型保持原值）→ **目标模型与当前生效模型不同时** `setModel`（相同时跳过 `setModel`、仅切模式；`false` → best-effort 回滚模式后 `INVALID_STATE`）→ CAS 物化 `agentConfig`（`$set: { agentConfig: { acpServerType, modeId, modelId } }`，`acpServerType` 冻结，未切模式时取当前生效模式，`modeId` **不写运行期空串语义**）→ `addMessage(direction:'input', type:'text', content: buildModelSwitchedPrompt(...))`（失败 → `CONTINUE_PROMPT_FAILED`，模型已切、**不复位**）→ `resetIdleCycle` → 返回 `{ member, previousModelId, modelId, modeId }`；⑥ 新增 `private async loadMemberView(member, group)`：`loadMemberRuntime([sessionId])` 后 `mapMember`（2 次批量，供 mutation 返回）；⑦ 观测事件按提案 §7.3 逐条落 `logger.info/warn`（`workgroup-member-model-switch-start/stopped/applied/continued/failed/stop-timeout`，`stage` 枚举 `validate/write-check/stop/wait-idle/set-mode/set-model/persist/continue/reset`） | 提案 §5.1/§5.5/§7.3/D1/D2/D5/D6/D7/D8/D15；F4/F7/F10/F11/F12 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.ts` | 修改 | ① `members_list`（:69）改为**只调一次** `workgroupService.listMembersForOrchestrator(workgroupId)`（替代 `Promise.all([getGroupSummary, listMemberRuntime])`，避免组默认无来源或额外查组），成员映射追加 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`（可选模式清单不重复下发；`effective*` 已由服务层用同一次查询的组默认算好）；② 新增 `case 'role_switch_model'`：`member` 必填（**成员 slug**）、`model_id` 必填、`mode_id` / `continue_prompt` 可选 → 调 `workgroupService.switchMemberModel(caller.userId, { workgroupId, memberSlug: String(args.member), modelId, modeId, continuePrompt })` → 用返回的 `previousModelId/modelId/modeId` 与 `result.member` 组装 `{ member: { slug, state, sessionStatus, acpServerType }, previousModelId, modelId, modeId, continued: true }`（`previousModelId` 来自锁内切换前生效值，调用方无需二次查询）；权限沿用 `requireOrchestratorScope` + `assertMemberScope`；不新增第二套执行链路 | 提案 §3.2/D1；F13/F25 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` | 修改 | `WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS`（:120）追加 `role_switch_model` 定义（`description` / `inputSchema` 逐字采用提案 §3.2，`required: ['member','model_id']`）；`members_list` 的 `description` 增补「当前生效 Harness / 模型 / 模式与可选模型清单」 | 提案 §3.2；F13 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | `WorkgroupMember`（:59）追加 4 字段；新增 `WorkgroupMemberModelOption` / `WorkgroupMemberModeOption`；`extend type Mutation`（:194）追加 `switchWorkgroupMemberModel`；逐字与契约一致（双写守卫） | 提案 §3.1；F2 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | ① `wrap()`（:31）改为 `WorkgroupError` → `throw new GraphQLError(err.message, { extensions: { code: err.code, ...(err.details ? { details: err.details } : {}) } })`；`GraphQLError` 原样透传、非业务错误仍 `internal error`；② `MEMBER_RUNTIME_FIELDS`（:47）追加 `effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`（请求即触发批量装配，避免字段级 N+1）；③ 新增 `Mutation.switchWorkgroupMemberModel` resolver：`requireUser` → `const result = await wrap(() => workgroupService.switchMemberModel(userId, { workgroupId: args.workgroupId, memberId: args.memberId, modelId: args.modelId, modeId: args.modeId ?? undefined, continuePrompt: args.continuePrompt ?? undefined })); return result.member`（契约返回 `WorkgroupMember!`；`previousModelId` 等编排元数据只供 MCP 使用，不外泄到 GraphQL） | 提案 §3.1/§3.3/D10/D11；F5/F14 |

**无需改动但需核对**：`servers/agent-api/src/models/workgroup-member.ts`（`agentConfig` 子文档已在 :78，`idleActionCount/idleActionAt` 已在 :73-74；零新增字段）、`servers/agent-api/src/models/session.ts`（`acpServerType/modes/currentModeId/currentModelId/availableModels` 已存在，零新增）、`servers/agent-api/src/services/workgroup/errors.ts`（错误码为字符串，零改动）、`servers/agent-api/src/index.ts`（不新增常驻组件）。

#### 3.2.2 controller-api（仅注释，零行为变更）

| 文件 | 结论 | 说明 |
|---|---|---|
| `servers/controller-api/src/services/session-command.ts` | 仅注释 | 在 `acp:set-mode` / `acp:set-model` 分支（:256-258）补顺序红线注释：「`session:command` 与 `session:message` 共用同一订阅连接，单连接按发布顺序投递是 agent-api「先 set-model 再 addMessage」的前提；拆分订阅连接即破坏该保证」。零逻辑改动、零测试改动 |
| 其余 controller-api | 零改动 | `acp-session-manager.setModel/setMode`、状态广播与 `statusSeq` 全部复用；不改协议、不改状态机 |

#### 3.2.3 agent-controller（agent-gear 轻量硬化）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① 新增私有串行门：`private configApplyChain: Promise<void> = Promise.resolve()` + `trackConfigApply<T>(fn): Promise<T>`——把 `setMode`（:629）/ `setModel`（:641）的**实际执行**串到链上（返回真实 promise 给调用方以保留既有 `acp_set_model_failed` 日志），链本身吞掉异常（`then(fn, fn)`），保证「后一个配置应用不会被前一个失败打断」；② `sendInput`（:859）空闲路径增加门控：当 `configApplyChain` 未收敛时把消息推入既有 `inputQueue`（:294）并由 `drainAfterConfigApply()` 在 `Promise.race([chain, timeout(5_000)])` 后于 `idle && !promptDispatching && !this.stopped` 时补发；门控只影响「同一会话模型配置应用窗口内的首条 prompt」，不影响 `running` 排队与回合结束补发；③ **生命周期清理**：超时定时器必须 `unref()` 且无论竞态胜者都在 `finally` 中 `clearTimeout`；`stop()/disconnect()` 时清空门控状态与待补发定时器，回调入口先判 `this.stopped`，防止 bridge 停止后残留 timer 或向已停止会话投递输入；④ 超时只记 `log.warn({ event:'acp_config_apply_gate_timeout', sessionId })` 后照常投递（**永远不阻塞用户输入**）；⑤ 不新增跨服务协议、不新增 `acp:set-model:result` 回执 | 提案 §5.3/D6 待下游硬化；评审待确认 1/3；F21 |
| `packages/agent-controller/src/acp/bridge.test.ts` | 修改 | 新增 `T-AGCFG1~4`（见 §5） | 同上 |

#### 3.2.4 admin-api / cloud-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 换模型是用户侧工作组运行期动作；admin-api 无工作组读写面，不触达 `workgroupmembers` / `sessions` 写路径 |
| `servers/cloud-controller` | 零改动 | 与云电脑工作负载/升级通道无关；本需求只读写 agent-api 的 MongoDB 集合与既有 Redis 通道 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | ① `WorkgroupMemberData`（:37）追加 **4 个契约字段** `effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`（运行期字段统一可空，与 #761 口径一致）；**不新增 `acpServerType`**（GraphQL `WorkgroupMember` 契约无该字段，harness 展示继续取 `agentConfig.acpServerType`）；新增 `WorkgroupMemberModelOptionData` / `WorkgroupMemberModeOptionData`；② 新增 `WORKGROUP_MEMBER_MODEL_FIELDS` fragment（**4 字段**）并合并进 `WORKGROUP_DETAIL_FIELDS`（:278）；`GET_WORKGROUPS` 基础 fragment 不请求，保持侧边栏零额外聚合；③ 新增 `SWITCH_WORKGROUP_MEMBER_MODEL` mutation（返回成员模型 + 运行态字段，含 `agentConfig`）与 `SwitchWorkgroupMemberModelMutation/Variables` 类型 | 提案 §3.1（仅 4 字段）/§5.4/D9/D11；F15/F16 |
| `apps/agent-web/src/graphql/generated/*` | 生成物 | 契约/operation 变更后 `graphql:codegen` 再生成；`graphql:check` + `tsc -b` 硬门禁 | frontend-rules L1 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | 新增 `isWorkgroupMemberSwitchable(member, archived)`：`!archived && kind !== 'HUMAN' && state === 'ACTIVE' && !!sessionId`，且 `sessionStatus` 为 `'running'` 或 `'idling'`（PRD 功能点 1：执行中 / 空闲中可操作，其余隐藏）。与 `isWorkgroupMemberNudgeable`（:307）并列，禁止组件自写条件 | PRD 功能点 1/§3.5；D16；F17 |
| `apps/agent-web/src/lib/workgroup-model-switch.ts` | 新增 | 三阶段唯一词表与错误映射（纯函数，便于单测）：`MODEL_SWITCH_STEPS = ['stop','switch','continue']` 与中文标签；`initialSwitchStep(sessionStatus)`（`running` → `'stop'`，`idling` → `'switch'`）；`switchFailureStage(code)`（`SESSION_STOP_TIMEOUT` → `'stop'`，`MODEL_NOT_AVAILABLE`/`MODE_NOT_AVAILABLE`/`HARNESS_OPTIONS_UNAVAILABLE` → `'switch'`，`CONTINUE_PROMPT_FAILED` → `'continue'`，其余 → `'switch'`）；`extractWorkgroupError(err)` 读取 Apollo `graphQLErrors[0]` 的 `message` / `extensions.code` / `extensions.details`，**禁止解析中文文案** | 提案 §3.3/D10/D15；PRD 功能点 4 |
| `apps/agent-web/src/components/workgroup/WorkgroupSwitchModelDialog.tsx` | 新增 | 更换模型弹窗：成员标识与主题、当前生效模型 / 模式、可选模型列表（默认选中当前，显示名称 + 提供方）、可选模式（清单为空不渲染模式区，**未选 = 保持当前模式**）、可选续跑指令（单行化、≤500 字、留空用默认）、「仅同一 Harness 内更换，换 Harness 需重建角色」说明、无变更时提交禁用 +「与当前模型相同」提示、三阶段进度（起始步骤由 `initialSwitchStep` 决定；提交中前置步骤标完成；失败按 `switchFailureStage` 标红并保留前置完成态；成功后三步完成并关闭）、失败文案就地展示 + 重试、`data-testid="workgroup-switch-model-dialog"` / `...-submit` / `...-error`。使用既有 `Dialog` / `Button` / `Label` / `Textarea` | PRD 功能点 1/2/4；ui-ux-standards §5.2/§5.3；F18 |
| `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 修改 | ① `MemberConfigCapsule`（:46）改为「当前生效」展示：`effectiveModelId`（用 `availableModels` 反查名称，回退 id）+ `effectiveModeId`（空 / null 显示「默认模式」）+ 来源徽标（`agentConfig == null` → 继承，否则覆盖；**不改变既有 data-testid**）；② 新增「更换模型」按钮（`isWorkgroupMemberSwitchable` 且 `onSwitchMemberModel` 存在时渲染，`data-testid="workgroup-member-switch-model-{slug}"`，`aria-label` 含成员 slug）；③ 新增 `switchingSlug` / `onSwitchMemberModel(member, input)` props；换模型进行中禁用全部成员操作入口（与 resume / nudge 同一 `busySlug` 互斥），其他成员操作进行中时本入口禁用并给出 title「正在处理其他成员」；④ 打开 `WorkgroupSwitchModelDialog`（成员来自当前行） | PRD 功能点 1/4/5；F17/F18/F19 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | ① 新增 `useMutation(SWITCH_WORKGROUP_MEMBER_MODEL)`；`handleSwitchMemberModel(member, input)`：提交 → 成功 `toast.success('已更换为 X，成员将继续当前任务')` + `await refetch()`；失败抛回弹窗（弹窗内联展示），不重复 toast；② 维护 `switchingSlug`（页面级防误触，不限制其他终端 / 编排者）；③ 向 `WorkgroupDashboardTab` 下发 `onSwitchMemberModel` / `switchingSlug`；④ 5s 轮询与 `notifyOnNetworkStatusChange:false` 保持不变（:66） | PRD 功能点 3/4/5；F19/F20 |
| 测试（先红后绿） | 新增/修改 | 见 §5 测试矩阵：`graphql/__tests__/workgroup.test.ts`、`lib/__tests__/status-matrix.test.ts`、`lib/__tests__/workgroup-model-switch.test.ts`（新增）、`components/workgroup/__tests__/WorkgroupSwitchModelDialog.test.tsx`（新增）、`WorkgroupDashboardTab.test.tsx`、`WorkgroupSwitchModelDialog.browser.test.tsx`（新增）、`pages/__tests__/WorkgroupPage.test.tsx` | TDD §4 |

#### 3.3.2 admin-web（零改动）

无改动。理由：本需求只落在前台工作组详情页与 agent-api 读模型；`admin-web` 无工作组页面，也不消费 `contracts/workgroup.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无**。零新增字段、零索引、零回填；`agentConfig.modeId/modelId` 与 `sessions.currentModelId/currentModeId` 均为既有字段的取值变化 |
| 契约/代码生成 | `contracts/workgroup.graphql` 变更后：agent-web `graphql:codegen`；后端手写 schema 与契约双写守卫必须同 PR 绿 |
| 依赖 | 无新增 npm 依赖 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新服务、新端口、新环境变量 |
| 日志 | 新增结构化事件（提案 §7.3）：`workgroup-member-model-switch-start/stopped/applied/continued/failed/stop-timeout`；错误进 `err` 字段，`stage` 使用固定枚举，禁止 `console` |
| 链路 | 不新增常驻扫描/定时器；`awaitSessionIdle` 的 500ms 轮询仅在单次操作期间存在且 `unref` |
| agent-gear 分发 | `agent-gear` 硬化随 CLI 版本升级下发（本地/云电脑控制器各自升级）；不升级也不阻断功能（仅保留「首个续跑提示可能使用旧模型」的已知限制） |
| 发布顺序 | agent-api（契约 + 编排 + 读模型）→ agent-web（模型展示 + 弹窗 + mutation）；`agent-gear` 独立通道 |
| 回滚 | 见 §7.2；无迁移脚本、无数据回滚；新字段与新 mutation 对旧前端无影响 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/member-command-mutex.test.ts` | 新增 | T-WGLOCK1~2：同 key 串行（并发任务不重叠）、不同 key 并行；key 拼装唯一 | 提案 §5.5/D2 |
| `servers/agent-api/src/services/session.test.ts` | 修改 | T-WGSIDLE1~6：初读即 `idling` 立即返回且不订阅残留；事件收敛（含 `promptCompleted` 无关）；轮询兜底；`ended`/`disconnected` 提前返回；超时返回 `'timeout'`；`finally` 注销监听与 timer（`vi.useFakeTimers`） | 提案 §5.2/D3；F8/F9 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | T-WGSM1~14（校验矩阵、成员 `memberId`/`memberSlug` 双定位、无变更（锁外 + 锁内）、锁内重读与停止/等待、`assertSessionWritable` 普通 Error 转译、`setMode/setModel false`（含 `setMode false` 不继续 `setModel`）、快照物化、`previousModelId`、续跑失败不复位、成功后复位、日志事件、`dispatch` 同锁串行、`mapMember` effective* 回退、mutation 视图） | 提案 §5.1/§5.5；F10/F11 |
| `servers/agent-api/src/services/workgroup/member-runtime.test.ts` | 修改 | T-WGMR6~9：扩展字段同批查询（一次 `Session.find` + 一次聚合）、会话缺失 null、空清单 `[]`、`acpServerType` 取值 | 提案 §5.4/D9 |
| `servers/agent-api/src/services/workgroup/harness-capability.test.ts` | 修改 | T-WGSOPT1~4：会话清单优先、按需探测（未请求模式不探测）、空清单兜底探测、探测失败 `HARNESS_OPTIONS_UNAVAILABLE` | 提案 §3.5/D4；评审待确认 2 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 修改 | T-WGPR5：续跑文案包含「模型已切换 / 检查未读 / 继续未完成 / 汇报」；自定义指令单行化追加、空不追加、单一来源 | PRD 功能点 2 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.test.ts` | 修改 | T-WGMCP4~6：`role_switch_model` 作用域（`SCOPE_REQUIRED` / `FORBIDDEN`）、参数映射与返回形状、`members_list` 新字段与零额外查询（mock 断言一次装配） | 提案 §3.2；F13 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | T-WGSCHEMA1：`COMPARED_DEFINITIONS` 增 `WorkgroupMemberModelOption` / `WorkgroupMemberModeOption`；4 字段 + mutation 双向同现 | 提案 §3.1；F2 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | T-WGERR1~3：`wrap()` 透传 `extensions.code` / `details`；非业务错误仍 `internal error`；选择集命中 4 新字段触发 `withRuntime` | 提案 §3.3/D10；F14 |
| `packages/agent-controller/src/acp/bridge.test.ts` | 修改 | T-AGCFG1~5：`setModel` 在途 → `sendInput` 排队并在应用后投递；`setModel` 拒绝不影响投递；永不收敛 → 5s 超时后投递且 timer 清理；`running` 期间行为不变；`stop()` 后不残留定时器/不投递 | 提案 §5.3/D6；评审待确认 3；F21 |
| `tests/api/src/agent-api/workgroup-optimization.test.ts` | 修改 | 新增 §4.6 `API-WGSM1~16`（细则见独立 spec [[20261213-feat-workgroup-member-switch-model-api-spec.md]]）；复用既有 fake controller / `newWorkgroup` / MCP relay / `memberRows` 夹具，fake 增加 `acp:set-model` / `acp:set-mode` 记录 | 提案 §9；F22 |
| `tests/e2e/src/workgroup.spec.ts` | 修改 | 新增 `E2E-WGSM1`（isolated 黄金路径）：Dashboard 当前模型 → 打开弹窗 → 选目标模型 + 续跑指令 → 三阶段完成 → 成员行与会话页模型同步更新、会话历史出现续跑提示；真实平台 MCP `role_switch_model` 断言 | 提案 §9；F23 |
| 前端测试 | 新增/修改 | `T-WGWEB10~18` + `T-WGWEB-B3`，见 §5 | 提案 §9；F17-F20 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（按 Phase）

| Phase | 先红测试 | 最小实现 | 重构 |
|---|---|---|---|
| 0 | `schemas/workgroup.test.ts` 4 字段 + 2 类型 + mutation 失败 | 契约 + 手写 schema 同步 | 不改结构，保持双写逐字 |
| 1 | `session.test.ts` 等待语义；`member-command-mutex.test.ts` 串行 | `awaitSessionIdle` + 锁模块 | 把「监听注销 / timer 清理」收敛到单一 `finally` |
| 2 | `service.test.ts` / `harness-capability.test.ts` / `workgroup-prompts.test.ts` | `switchMemberModel` + 清单解析 + 续跑文案 | 把「阶段判定」「快照物化」「失败 stage」拆成可注入小函数，主方法只编排 |
| 3 | `member-runtime.test.ts` / `resolver/workgroup.test.ts` / `orchestrator-tools.test.ts` | 读模型扩展 + `wrap` + `members_list` / `role_switch_model` | `effective*` 只在一个纯函数里算；工具面复用 service 视图，不复制映射 |
| 4 | `status-matrix.test.ts` / `workgroup-model-switch.test.ts` / `WorkgroupSwitchModelDialog.test.tsx` / `WorkgroupPage.test.tsx` | 可更换判定 + 弹窗 + Dashboard/Page | 三阶段词表与错误映射收敛到 `workgroup-model-switch.ts`；组件不写第二套 code→stage |
| 5 | `bridge.test.ts` 门控 | bridge 串行门 | 门控与投递解耦，超时路径独立可测 |
| 6 | `API-WGSM*`、`E2E-WGSM1` | 端到端联调 | 以 API spec 断言逐条对齐；补 fake controller 延迟变体防假绿 |

规则：一次只写一个行为测试；RED 状态不重构；每个 Phase 结束全量 `test` + `tsc` + `lint`。

### 4.2 DDD 落点

- **聚合与实体**：`WorkgroupMember` 仍是成员聚合内的实体；`agentConfig` 是**唯一配置快照**，运行期只更新 `modeId/modelId`（`acpServerType` 冻结），继承成员首次更换后**物化三项**，不回退继承。`Session.currentModelId/currentModeId` 是会话侧事实，读模型只 join、不落库。
- **不变量**：
  1. 运行期换模型只有一个写入口（`switchMemberModel`），GraphQL 与 MCP 共用；
  2. 状态判定与全部写操作都在成员级锁内；锁外只做无副作用校验；
  3. 默认结果只有「全部完成」或「明确失败且原模型不变」；唯一部分成功是 `CONTINUE_PROMPT_FAILED`（模型已切、不复位停滞周期）；
  4. `modeId` 运行期空值 = 保持当前模式且不下发 `acp:set-mode`（与创建期 `'' = harness 默认` 语义严格区分）；
  5. 停滞周期复位只在续跑成功后（第 5 个复位入口），`dispatchMessage` 仍不复位；
  6. 读模型 `availableModels/availableModes` 只反映会话协商快照，不做探测兜底。
- **领域事件**：复用 `session:command`（`acp:cancel` / `acp:set-mode` / `acp:set-model`）与 `session:message`，零新增通道；不新增领域事件与通知类别。
- **统一语言**：UI / 日志 / 文案统一用「停止中 / 切换模型 / 继续对话」三阶段；失败文案区分「未能停止」「目标模型不可用」「模型已切换但续跑失败」；`members_list` 的字段名与 GraphQL 读模型同形（camelCase），MCP 入参仍 snake_case。

## 5. 测试矩阵

| 层 | ID | 文件 | 核心断言 | 红/绿 |
|---|---|---|---|---|
| 单测（锁） | T-WGLOCK1~2 | `services/workgroup/member-command-mutex.test.ts` | 同 key 串行、不同 key 并行、key 唯一拼装 | 先红 |
| 单测（等待） | T-WGSIDLE1~6 | `services/session.test.ts` | 初读即空闲、事件收敛、轮询兜底、终态提前、超时、监听/timer 清理 | 先红 |
| 单测（编排） | T-WGSM1~14 | `services/workgroup/service.test.ts` | 参数/归属/状态矩阵、无变更、锁内重读、停止等待、`false` 失败与回滚、快照物化、续跑失败不复位、成功复位、日志 stage、与 dispatch 串行 | 先红 |
| 单测（清单） | T-WGSOPT1~4 | `services/workgroup/harness-capability.test.ts` | 会话清单优先、按需探测、空清单兜底、失败码 | 先红 |
| 单测（读模型） | T-WGMR6~9 | `services/workgroup/member-runtime.test.ts` | 同批查询固定 2 次、缺失 null / 空清单 `[]`、`acpServerType` 回退 | 先红 |
| 单测（文案） | T-WGPR5 | `services/workgroup/workgroup-prompts.test.ts` | 续跑文案包含性与自定义指令单行化 | 先红 |
| 单测（工具） | T-WGMCP4~6 | `services/workgroup/orchestrator-tools.test.ts` | `role_switch_model` 权限/映射/返回、`members_list` 新字段 | 先红 |
| 契约防漂移 | T-WGSCHEMA1 | `schemas/workgroup.test.ts` | 4 字段 + 2 类型 + 1 mutation 逐字一致 | 先红 |
| 单测（错误信封） | T-WGERR1~3 | `resolvers/workgroup.test.ts` | `extensions.code/details`、非业务错误收敛、选择集触发 | 先红 |
| 前端单测（L2 unit） | T-WGWEB10~18 | `graphql/__tests__/workgroup.test.ts`、`lib/__tests__/status-matrix.test.ts`、`lib/__tests__/workgroup-model-switch.test.ts`、`components/workgroup/__tests__/WorkgroupSwitchModelDialog.test.tsx`、`WorkgroupDashboardTab.test.tsx`、`pages/__tests__/WorkgroupPage.test.tsx` | 详情 fragment 含 4 字段（`effectiveModelId/effectiveModeId/availableModels/availableModes`，**且不含 `acpServerType`**）/ 侧边栏不含、可更换判定、三阶段起始与失败映射、无变更禁用、重复提交互斥、页面 mutation 与 refetch、错误逐字展示 | 先红 |
| 前端浏览器（L2 browser） | T-WGWEB-B3 | `components/workgroup/__tests__/WorkgroupSwitchModelDialog.browser.test.tsx` | 超长模型名 / 窄视口无横向溢出（`expectNoHorizontalOverflow`）、弹窗内滚动不撑破 | 先红 |
| agent-gear 单测 | T-AGCFG1~5 | `packages/agent-controller/src/acp/bridge.test.ts` | 配置应用前排队、失败不阻断、超时投递、运行期行为不变、`stop()` 后无残留定时器/不投递 | 先红 |
| API 集成（L3） | API-WGSM1~16 | `tests/api/src/agent-api/workgroup-optimization.test.ts` | 读模型装配、空闲/执行中成功链路、命令顺序、运行期 `modeId` 空值、超时、清单不可用、无变更、拒绝矩阵、续跑提示内容与不落群消息、第 5 复位入口、并发互斥、`members_list` / `role_switch_model` 权限、三处展示一致性 | 先红（细则见独立 spec；`setModel false` / 续跑注入失败由单测覆盖，见 spec §1.3） |
| E2E（L4） | E2E-WGSM1 | `tests/e2e/src/workgroup.spec.ts` | Dashboard 当前模型 → 弹窗 → 三阶段 → 刷新一致 + 会话历史续跑提示；编排者 `role_switch_model` | 先红 |
| 零回归 | 既有 | `tests/api` workgroup 套件、`tests/e2e/workgroup.spec.ts`、agent-web WorkgroupsPanel / WorkgroupTabs / WorkgroupDashboardTab / NudgeDialog | 建组、角色创建/销毁、消息未读、Worktree、催促、恢复、归档删除、工作流 idle 重试全绿 | 绿 |

> 单测细分（`services/workgroup/service.test.ts`，供 spec §1.3 引用）：T-WGSM1 参数矩阵与 `memberId`/`memberSlug` 双定位、T-WGSM2 归属三元校验、T-WGSM3 无变更（锁外 + 锁内二次）、T-WGSM4 锁内重读与停止/等待编排、T-WGSM5 只读留档（`running` / `idling` 双路径 + 普通 `Error` → `INVALID_STATE` 转译）、T-WGSM6 会话状态矩阵（锁内非两态/缺失拒绝）、T-WGSM7 权威清单校验、T-WGSM8 快照物化与 `acpServerType` 冻结、T-WGSM9 `setModel` 返回 `false` + 模式回滚（含 `setMode false` 不继续 `setModel`）、T-WGSM10 日志 stage 与事件字段、T-WGSM11 与 `dispatchMessage` 同锁串行、T-WGSM12 续跑成功后复位（第 5 入口）、T-WGSM13 续跑注入失败 → `CONTINUE_PROMPT_FAILED` 且不复位、T-WGSM14 mutation 返回视图、`previousModelId` 与批量查询次数。
>
> API 集成的可独立执行细则（范围/环境/数据准备/用例步骤与断言/失败判定）见 [[20261213-feat-workgroup-member-switch-model-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

### 6.1 字段与索引

| 集合 | 字段 | 变化 | 索引 |
|---|---|---|---|
| `workgroupmembers` | `agentConfig.acpServerType` | 不变（创建后冻结；换模型不修改） | 无新增 |
| `workgroupmembers` | `agentConfig.modeId` | 仅请求了有效模式切换时写目标模式；未切模式时取当前生效模式（`session.currentModeId ?? 原快照 ?? 组默认 ?? ''`）；**不接受运行期空串重置语义** | 无新增 |
| `workgroupmembers` | `agentConfig.modelId` | 换模型成功时写目标模型；原 `null`（继承）时与 `acpServerType` / 生效模式一并物化 | 无新增 |
| `workgroupmembers` | `idleActionCount` / `idleActionAt` | **续跑提示注入成功后**复位（第 5 入口）；失败不复位 | 无新增 |
| `sessions` | `currentModelId` / `currentModeId` | 由既有 `sessionService.setModel/setMode` 写入 | 无新增 |
| `sessions` | `availableModels` / `modes` / `acpServerType` | 只读消费（`session/new` 时已由 controller 回执落库） | 无新增 |

- 读模型计算字段（`effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`）**不落库**；服务层内部的 `acpServerType` 回退值同样不落库（仅 MCP `members_list` 输出），禁止新增持久化快照列。
- 无回填脚本：存量成员 `agentConfig = null` 继续按继承读取；首次更换后自然物化。

### 6.2 迁移执行顺序

1. **contract + 手写 schema**同一提交（无迁移）；跑 `T-WGSCHEMA1`。
2. **agent-api 发布**：`member-command-mutex` / `awaitSessionIdle` / `switchMemberModel` / 读模型扩展 / resolver / tools 在同一镜像内发布；顺序无外部依赖（锁与等待都是进程内新增能力）。
3. **agent-web 发布**：codegen 后构建；旧 agent-api 不返回新字段，新前端必须后发（否则 `Cannot query field`）。
4. **agent-gear 升级**：独立通道，可在任意时点升级；未升级时功能仍可用，仅保留已知首回合风险。
5. **回滚**：见 §7.2；无数据回滚。

### 6.3 实现期领域模型核对与回写

- 以代码为准核对 `C0-工作群组/01-聚合与实体.md` 的 4 个读模型字段、`effective*` 口径与「复位入口五处」；若实现与文档不一致，同 PR 回写。
- **已知文档滞后（本期回写）**：`docs/knowledges/domain/C0-工作群组/00-上下文概览.md` 的停滞周期状态图（L127 附近）与口径陷阱 22（L263 附近）仍列 4 个复位入口，需补齐「运行期更换模型并续跑成功」为第 5 入口（与 `01-聚合与实体.md` 已更新口径一致）。
- **已核对无需改动**：`C0-工作群组/01-聚合与实体.md`（字段与五入口已齐）、`50-会话与交互/00-上下文概览.md`（跨上下文复用 `setModel/setMode` + 等待 `idling` 已写）、`02-上下文地图.md`、`00-领域模型库-索引.md`（本期零新增上下文）。

## 7. 上线单

### 7.1 发布步骤

| # | 步骤 | 命令 / 检查 | 通过标准 |
|---|---|---|---|
| 1 | 契约与 schema 合并 | `pnpm --dir apps/agent-web run graphql:check`；`pnpm --dir servers/agent-api run test -- src/graphql/schemas` | 防漂移测试绿 |
| 2 | 后端单测 + 类型 | `pnpm --dir servers/agent-api run test`；`pnpm --dir servers/agent-api run build` | 全绿、无 `tsc` 错误 |
| 3 | agent-gear 单测 + 构建 | `pnpm --dir packages/agent-controller run test`；`pnpm --dir packages/agent-controller run build` | 门控用例全绿 |
| 4 | 前端单测 + 构建 | `pnpm --dir apps/agent-web run test`；`pnpm --dir apps/agent-web run build` | unit + browser 全绿 |
| 5 | API 集成 | `aspire start && aspire wait agent-api controller-api`；按 spec 注入 `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `MONGODB_URI` / `REDIS_URL` 运行 `API-WGSM*` | 全绿、核心用例不 skip |
| 6 | E2E | `aspire start && aspire wait agent-web agent-api controller-api`；运行 `E2E-WGSM1` | 黄金路径通过 |
| 7 | 发布 agent-api | 构建镜像 → 滚动更新 | 健康检查通过；日志出现 `workgroup-member-model-switch-*` 事件定义 |
| 8 | 发布 agent-web | 后发；确认 `GET_WORKGROUP` 含模型字段 | Dashboard 显示当前生效模型与来源徽标；执行中 / 空闲中可见入口 |
| 9 | 线上冒烟 | 建测试组 → 角色执行中换模型 → 观察三阶段 + 续跑；再对空闲成员重复 | 模型、会话、Dashboard 三处一致；会话历史出现续跑提示 |

### 7.2 回滚方案

- **应用回滚**：agent-web → agent-api 按发布逆序回滚镜像；旧 agent-api 忽略新字段/新 mutation；旧前端不请求新字段。`agent-gear` 回滚为旧版本即退化为既有会话页同源限制（功能不受影响）。
- **数据回滚**：不需要。`agentConfig.modeId/modelId` 与 `sessions.currentModelId/currentModeId` 为既有字段取值，回滚后仍可读；`idleActionCount` 复位为既有语义。
- **组织回滚**：若新入口引发误操作，可先在前端隐藏入口（发版或开关化），后端 mutation 保留但不被调用；不得通过清空 `agentConfig` 回滚（会丢失成员配置事实）。
- **回滚验证**：Dashboard 旧展示可读（新字段被忽略）、催促/恢复/归档/消息零回归、会话页模型切换行为不变。

### 7.3 监控告警

| 信号 | 来源 | 阈值 / 动作 |
|---|---|---|
| 换模型失败率 | 日志 `workgroup-member-model-switch-failed{stage}` | 单工作区 10 分钟内 > 5 次 → 告警，按 `stage` 定位 |
| 停止等待超时 | 日志 `workgroup-member-model-switch-stop-timeout` | 1 小时内 > 3 次 → 排查控制器离线 / 审批挂起 |
| 部分成功（续跑失败） | 日志 `...-failed{stage='continue'}` | 任意 1 次 → 告警（需人工让成员继续） |
| `setModel` 静默拒绝 | `...-failed{stage='set-model'}` | 任意 1 次 → 告警（外部并发改了会话状态） |
| 端到端耗时 | `...-continued{durationMs}` | p95 > 20s → 告警（停止等待占比过高） |
| agent-gear 配置应用失败 | CLI 日志 `acp_set_model_failed` / `acp_config_apply_gate_timeout` | 较基线上升 > 20% → 排查 harness 是否暴露 model config option |
| 既有回归 | `session:command` / `session:status` 错误率 | 较基线上升 > 20% → 回滚评估 |

> 不新增指标埋点/常驻扫描；以上均基于既有结构化日志与客户端日志，符合提案 §7.3。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| — | **无新增 / 无变更** | 复用 `MONGODB_URI` / `REDIS_URL` / `FRONTEND_URL` 等既有配置；15s 等待上限、500ms 轮询、5s 配置门上限均为代码常量，不下发前端、不暴露 env |

### 7.5 灰度与验证

- 先单实例 agent-api 验证原子编排与等待语义（多副本锁约束由既有 `keyed-mutex.ts` 单实例部署前提承担）。
- 观察 24h：失败 stage 分布、停止超时、续跑失败、Dashboard 与会话模型一致性。
- `agent-gear` 先升级少量控制器验证配置门（T-AGCFG）；确认无输入延迟投诉后全量。
- 前端先小范围用户验证弹窗三阶段与窄视口无横向溢出（L2 browser）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实（F）

| # | 文件 / 位置 | 事实 | 对计划的影响 |
|---|---|---|---|
| F1 | `contracts/workgroup.graphql:121-166`、`:168-176`、`:345-375` | `WorkgroupMember` 无模型读模型字段；`WorkgroupMemberAgentConfig` 注释仍写「创建时冻结」；Mutation 无换模型入口 | Phase 0 新增 4 字段 + 2 类型 + 1 mutation，并修正注释 |
| F2 | `servers/agent-api/src/graphql/schemas/workgroup.ts:59-93`、`:194-203`；`schemas/workgroup.test.ts:15-47` | 手写 schema 与契约双写，按 `COMPARED_DEFINITIONS` 逐字段比对 | 契约与手写 schema 必须同 PR；新类型加入比对清单 |
| F3 | `servers/agent-api/src/models/workgroup-member.ts:73-78` | `idleActionCount` / `idleActionAt` / `agentConfig` 子文档已存在 | 零新增字段、零迁移 |
| F4 | `servers/agent-api/src/services/workgroup/service.ts:76`、`:1085-1125` | `dispatchMutex` 是模块内私有 `KeyedMutex`，key 为 `workgroup-dispatch:${workgroupId}:${slug}` | 抽出 `member-command-mutex.ts` 并统一 key；两侧同批迁移 |
| F5 | `service.ts:101-140`、`:207-250`、`:1612-1706` | `WorkgroupMemberView` / `mapMember` 无模型字段；`assembleViews` 已加载 group 与 members | 读模型扩展；`effective*` 在装配阶段算（group 已在内存） |
| F6 | `services/workgroup/member-runtime.ts:57` | `Session.find(...).select('status')`，固定与 `acpmessages` 聚合并行 | 扩展 select 字段，查询次数不变（恒 2） |
| F7 | `services/workgroup/harness-capability.ts:210-256` | `getHarnessOptions` 先 `listAvailableHarnesses` 再探测；失败抛 `HARNESS_NOT_AVAILABLE` / `HARNESS_OPTIONS_UNAVAILABLE` | 写路径兜底复用；错误统一映射为 `HARNESS_OPTIONS_UNAVAILABLE`（D18） |
| F8 | `services/session.ts:134-142`、`:274-292`、`:295-298` | `SessionStatusEvent` 已含 `status` / `promptCompleted` / `statusSeq`；`onSessionStatus` 返回注销函数；`getSessionStatusRaw` 直读 | `awaitSessionIdle` 直接组合三者，无需 controller 改动 |
| F9 | `services/session.ts:1423-1449`、`:1486-1503` | `setMode/setModel` 仅 `idling` 受理且返回 `false`；`cancelGeneration` 内含只读校验 | 调用方必须显式处理 `false`；`idling` 路径仍需单独 `assertSessionWritable` |
| F10 | `services/session.ts:386-399` | `assertSessionWritable` 统一只读判定（控制器 / 云电脑 / 工作区 / 组成员 / 组归档），但抛的是**普通 `Error('session is ended' / 'Session not found')`**，不是 `WorkgroupError` | `running` 与 `idling` 两条路径都调用，并在 service 内显式转译为 `WorkgroupError('INVALID_STATE','会话不可写')`（否则被 `wrap()` 吞成 `internal error`） |
| F11 | `service.ts:1215-1240`、`:1243-1360` | `resetIdleCycle` 是复位唯一助手；`nudgeMember` 提供「归属三元 + idling + 注入不 cancel」范式 | 换模型复用同范式的校验与复位；第 5 入口 |
| F12 | `services/workgroup/workgroup-prompts.ts:191-266` | 已有 `buildContinueNudge`（停滞催促）与 `buildHumanNudgeMessage`；无换模型续跑文案 | 新增 `buildModelSwitchedPrompt`，禁止复用「系统催促」文案（语义不同） |
| F13 | `services/workgroup/orchestrator-tools.ts:42-110`；`platform-servers.ts:120-186` | 编排者工具仅 `role_create/role_destroy/harness_list/harness_options/members_list`；`members_list` 无模型字段，且 `role_switch_model` 入参为成员 slug | 追加 `role_switch_model`；`members_list` 扩字段（走 `listMembersForOrchestrator` 单次组查询） |
| F14 | `graphql/resolvers/workgroup.ts:31-38`、`:47-54`、`:96-103` | `wrap()` 仅透传 message；运行态选择集用 `MEMBER_RUNTIME_FIELDS` 白名单 | 改 `wrap()` 透传 extensions；4 新字段加入白名单 |
| F15 | `apps/agent-web/src/graphql/workgroup.ts:193-239`、`:278-290`、`:364-372` | 成员基础 / 运行态 fragment 已分片；详情查询含运行态 | 新增模型 fragment 并入详情；侧边栏保持不变 |
| F16 | `apps/agent-web/src/graphql/workgroup.ts:571-596` | `NUDGE_WORKGROUP_MEMBER` mutation 与类型范式可复用 | 新增 `SWITCH_WORKGROUP_MEMBER_MODEL` 同范式 |
| F17 | `apps/agent-web/src/lib/status-matrix.ts:278-321` | `workgroupMemberRuntimeVisual` / `isWorkgroupMemberNudgeable` 已收敛运行态词表 | 新增 `isWorkgroupMemberSwitchable` 同文件 |
| F18 | `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx:46-90`、`:133-140`、`:203-230`、`:343-380` | 配置胶囊只读；操作入口用 `busySlug` 互斥；已有 `onNudgeMember` 范式 | 配置胶囊改为当前生效展示；新增换模型入口与弹窗 |
| F19 | `apps/agent-web/src/pages/WorkgroupPage.tsx:66-80`、`:159-175`、`:329-340` | 详情 5s 轮询 + `notifyOnNetworkStatusChange:false`；nudge mutation 范式；Dashboard props 下发 | 新增 switch mutation / `switchingSlug` / 成功 toast + refetch |
| F20 | `apps/agent-web/src/components/workgroup/WorkgroupNudgeDialog.tsx:36-160` | 弹窗范式：`submittingRef` 互斥、失败内联展示、`Dialog` + 语义色 | 换模型弹窗复用同范式并新增三阶段 |
| F21 | `packages/agent-controller/src/acp/bridge.ts:292-294`、`:629-652`、`:859-864`；`socketio-client.ts:1612-1617`、`:1710-1730` | `sendInput` 空闲时同步 `processPrompt`；`setModel/setMode` 为 fire-and-forget；`acp:message` 直接 `sendInput` | 在 bridge 内加有界配置应用门（D14），不改 socket 协议 |
| F22 | `tests/api/src/agent-api/workgroup-optimization.test.ts:503-598`、`:255-357`、`:1944-2064` | 已有 fake controller / `newWorkgroup` / MCP relay / `memberRows` / `publishStatus` 夹具；fake 未处理 `acp:set-model`/`acp:set-mode` | 新增 §4.6 复用夹具；fake 增加两个命令记录与 idle 注入编排 |
| F23 | `tests/e2e/src/workgroup.spec.ts:182-260` | 已有真实平台 MCP relay、fake controller、Dashboard 断言 | 新增 `E2E-WGSM1` 黄金路径 |
| F24 | `docs/knowledges/domain/C0-工作群组/00-上下文概览.md:127`、`:263`；`01-聚合与实体.md:89-100`；`50-会话与交互/00-上下文概览.md:234` | 01 与 50 已按 #762 更新；00 的状态图与陷阱 22 仍列 4 个复位入口 | 实现期回写两处（D19） |
| F25 | `services/workgroup/orchestrator-tools.ts:69-73`；`service.ts:1763-1773` | 现行 `members_list` 为 `Promise.all([getGroupSummary(workgroupId), listMemberRuntime(workgroupId)])`；`getGroupSummary` 只 `.select('_id name status')`（无 `agentConfig`），`listMemberRuntime` 也不持有 group | 组默认无来源：必须新增 `listMembersForOrchestrator`（同一次 `Workgroup.findOne` 取摘要 + `agentConfig`）并把它传给 `mapMember`，否则 `effective*` 回退错误或需额外查询（D13/D21） |

### 8.2 计划期裁决（D）

| # | 裁决 | 备选 | 理由 |
|---|---|---|---|
| D1 | 复用既有 `feature/20261213-workgroup-member-switch-model` 分支与 PR #805，文档追加提交同 PR | 新建分支 / 新建 PR | 上游方案已在该 PR；同 PR 便于评审与回写领域模型 |
| D2 | 抽 `member-command-mutex.ts`，`memberCommandKey = workgroup-command:${groupId}:${slug}` 单一拼装点；`dispatchMessage` 与换模型共用 | 各自 new 一把锁 / 保留两套 key | 两把锁无法互斥；统一 key 是「先停后发」与换模型串行的唯一手段 |
| D3 | `awaitSessionIdle` 放 `session.ts`，返回 `'idling' \| 'ended' \| 'disconnected' \| 'timeout'` 联合而非抛错 | 抛出专用错误 / 返回 boolean | 服务层组合更简单；错误码映射只在 `switchMemberModel` 一处，避免错误词表扩散 |
| D4 | 写路径清单：`availableModels` 为空才探测；`modes` 仅在请求有效非空 `modeId` 且为空时探测 | 无条件探测 / 只用会话清单 | 评审待确认 2：不为补清单付重 IO；同时保留「必须证明目标可用」的硬校验 |
| D5 | 运行期 `modeId`：`undefined` / `null` / `''` 一律「保持当前模式」且**不下发** `acp:set-mode`；**目标模型与当前生效模型相同（仅切模式）时跳过 `setModel`**，只下发 `set-mode` | 沿用创建期 `'' = harness 默认`；对相同模型幂等调用 `setModel` | controller-api 丢弃空串 + ACP 不支持重置默认模式，避免「DB 改了、Agent 没改」分裂；相同模型重发只产生噪声命令（且无回执可区分） |
| D6 | 快照物化 CAS：`findOneAndUpdate({_id, workgroupId, state:'ACTIVE'}, {$set:{agentConfig:{...}}})`；`acpServerType` 取 `session.acpServerType ?? 原快照 ?? 组默认` | 直接 `updateOne` 不校验状态 | 与并发销毁 / 失效竞争时显式失败，不产生「已销毁成员仍被写配置」 |
| D7 | 顺序固定 `setMode` → `setModel`；`setModel` 返回 `false` 时 best-effort 回滚模式（失败仅 warn） | 先 model 后 mode / 不回滚 | 模式先行让「模型 + 模式」组合可用；回滚只改善一致性，不作为正确性前提 |
| D8 | 续跑文案新增 `buildModelSwitchedPrompt`，自定义指令单行化 ≤500 后追加 | 复用 `buildContinueNudge` | 语义不同（「模型已切换」≠「未汇报催促」）；单一来源避免文案漂移 |
| D9 | 续跑成功后复用 `resetIdleCycle`（第 5 入口）；失败不复位 | 换模型即复位 / 不复位 | 续跑开新回合，旧周期事实失效；失败时成员仍 `idling`，清零会抹掉停滞事实 |
| D10 | `wrap()` 对 `WorkgroupError` 透传 `extensions.code` + `details`；MCP 信封保持现状（`mcp-helpers.ts` 已将 `details` 平铺到 JSON 顶层） | 前端解析中文 / 改 MCP 信封 | 增量字段零回归；评审已核对 `mcp-helpers` 现状，无需改动 |
| D11 | `member-runtime` 只负责会话侧事实（含 `hasSession` 区分 null / `[]`）；`effective*` 与 `acpServerType` 回退在 service 装配阶段算 | 全部塞进 member-runtime / 字段级 resolver 现算 | member-runtime 不知道组默认；字段级 resolver 会造成 N+1 与口径分裂 |
| D12 | mutation 返回视图用 `loadMemberRuntime([sessionId])` + `mapMember`（2 次查询），不重跑 `assembleViews` | 重新 `get` 整组 | 返回值只需单成员，避免整组成员/消息/已读装配 |
| D13 | `members_list` 走新增 `listMembersForOrchestrator`（同一次 `Workgroup.findOne({_id, deletedAt:null}).select('_id name status agentConfig')` 同时取组摘要与组默认），字段与 GraphQL 同形（camelCase）；`role_switch_model` 内部映射 snake_case → camelCase | 工具层保留 `getGroupSummary` + `listMemberRuntime` 并行 / 用 snake_case 输出 | 现行 `getGroupSummary` 不 select `agentConfig`，`effective*` 无组默认来源；合并为单方法后组只查 1 次、仍为 2 次运行态批量，避免「零额外查询」名不副实 |
| D14 | **agent-gear 硬化采纳**：bridge 内配置应用串行门（5s 上限、失败不阻断、超时告警后照常投递；超时定时器 `unref` + `finally clearTimeout`，`stop()` 清理并在回调判 `this.stopped`） | 不硬化，仅记录风险 | PRD 成功标准要求「再接续对话使用新模型」；本地门控即可消除同会话首个 prompt 的旧模型窗口，且不改跨服务协议 |
| D15 | 三阶段为前端本地状态机 + `extensions.code` 映射失败步骤；起始步骤由成员运行态决定 | 服务端阶段推送 / 轮询进度接口 | 单次请求数秒完成；引入跨服务阶段推送成本远高于收益 |
| D16 | 可更换判定收敛 `status-matrix.ts`（`isWorkgroupMemberSwitchable`） | 组件内联条件 | 词表唯一来源；避免 Dashboard 与后续入口口径漂移 |
| D17 | 无变更拦截：锁外先判（快速失败、不停止）+ **锁内重读后二次校验**（拦并发重复提交） | 只在锁外判 / 只在锁内判 | 锁外判避免为「切到同一个模型」白耗回合；锁内再判保证并发/重复提交只产生一次效果（第二条续跑提示必须被拦） |
| D18 | 探测失败统一 `HARNESS_OPTIONS_UNAVAILABLE`（保留原 message / details） | 透出 `HARNESS_NOT_AVAILABLE` | 本场景词表锁定为 2 个新增码 + 既有错误码；不因探测链路细节扩表 |
| D19 | 本期回写 `C0-工作群组/00-上下文概览.md` 两处滞后（状态图 + 陷阱 22 的第 5 复位入口） | 留待下一期 | 评审待确认 3；同 PR 回写成本最低，避免文档与代码长期不一致 |
| D20 | 契约先行 + `graphql:codegen` / `graphql:check` / `tsc -b` 硬门禁 | 手写类型 | frontend-rules L1；防字段漂移 |
| D21 | `switchMemberModel` 保持**双入口单实现**：入参支持 `memberId`（GraphQL，`{_id, workgroupId}`）或 `memberSlug`（MCP，`{slug, workgroupId}`），返回 `{ member, previousModelId, modelId, modeId }`；GraphQL 只取 `member`，MCP 用 `previousModelId` 组装 | 两套方法（GraphQL / MCP 各一） / 只返回 member 再由 MCP 二次查询 previousModelId | 规则与校验单一来源；`previousModelId` 必须在锁内切换前取值，二次查询存在竞态且多一次 IO |
| D22 | 锁内异常映射显式化：`assertSessionWritable` 的普通 `Error` 转译 `WorkgroupError('INVALID_STATE','会话不可写')`；重读状态非 `running`/`idling`/缺失 → `INVALID_STATE`；`setMode` 返回 `false` → `INVALID_STATE` 且**不继续 `setModel`** | 依赖 `wrap()` 兜底 / 忽略 `setMode` 返回值 | 不转译会被 `wrap()` 吞成 `internal error`（丢 `extensions.code`，前端无法定位步骤）；`setMode false` 若继续切模型会产生「模式没切、模型切了」的半成品 |
| D23 | API 集成测试的「只读留档」必须以**组 ACTIVE + 成员 ACTIVE + 会话 `idling`/`running` + 控制器已解绑或项目工作区缺失**构造，证明穿透锁外校验、由锁内 `assertSessionWritable` 拒绝；组归档 / `DESTROYED` 只作为状态矩阵项 | 用组归档 / DESTROYED 冒充只读留档 | 后两者在锁外即被 `group.status` / `member.state` 拦截，永远到不了锁内校验，会形成核心安全边界假绿 |

### 8.3 上游评审意见落实映射

| 评审意见 | 上游收口 | 本计划落点 |
|---|---|---|
| 待确认 1：`acp:set-model` 与 `acp:message` 并发时序是否硬化 | 提案 §5.3/D6 标注风险边界，交下游裁决 | D14；F21；`bridge.ts` 配置门；T-AGCFG1~4；§7.5 灰度 |
| 待确认 2：写路径 `harness_options` 兜底按需触发 | 提案 §3.5/D4 已给方向 | D4；T-WGSOPT2；API-WGSM4 |
| 待确认 3：领域模型两处表述滞后 / 版本号与 MCP 信封口径 | 评审允许实现期顺手清理 | D19；§6.3；PR 描述列出领域模型文档 |
| 契约读模型补齐 `availableModes` | 提案 §3.1/§4.1/D13 | Phase 0；F1；T-WGSCHEMA1 |
| `wrap()` 透传 `extensions.code/details` | 提案 §3.3/D10 | F14；T-WGERR1~3；前端 `extractWorkgroupError` |
| 运行期 `modeId` 语义对齐底层协议 | 提案 §3.1/D11 | D5；T-WGSM4；API-WGSM4 |
| 编排者 `members_list` 链路闭环 | 提案 §3.2 | F13；T-WGMCP6；API-WGSM13 |
| 续跑成功后复位、失败不复位 | 提案 D7/§7.1 | D9；T-WGSM12/13；API-WGSM11 |
| 写前统一只读校验（`running` / `idling`） | 提案 §3.5/D15 | F10；T-WGSM5；API-WGSM8 |
| **返工阻断 1**：GraphQL 误把 `acpServerType` 当 `WorkgroupMember` 字段（契约越界） | 提案 §3.1 仅 4 字段；`acpServerType` 仅在 MCP `members_list`（§3.2） | §3.3.1（4 字段 / `WORKGROUP_MEMBER_MODEL_FIELDS` 不含 `acpServerType`）；T-WGWEB10；API-WGSM1 移除、API-WGSM13 承接 |
| **返工阻断 2**：`switchMemberModel` 与 `role_switch_model` / `members_list` 接口断裂 | 提案 §3.2（slug 入参、`previousModelId` 返回）；D13 | D21（`memberId`/`memberSlug` + 返回 `previousModelId`）、D13 + F25（`listMembersForOrchestrator` 单次组查询取组默认）；§3.2.1；API-WGSM13/14 |
| **返工阻断 3**：只读留档夹具到不了锁内 `assertSessionWritable`；异常转译与 `setMode false` 缺失 | 提案 §3.5/D15/§5.1 | D22（普通 Error → `INVALID_STATE`、锁内非两态拒绝、`setMode false` 不继续）、D23（夹具改为控制器解绑/工作区缺失）；F10；API-WGSM8 |
| 待确认：探测缓存隔离与超时口径 | 提案 §3.5/D4；`session.ts` `getAcpServerOptions` 缓存 + 35s 探测超时 | API spec F11 使用独立 `registerFakeController`（fresh `acp:options` 缓存键）+ 用例超时 ≥ 90s，并覆盖 `emptyProbeOptions` 变体 |
| 待确认：`API-WGSM12` 入口名与仅切模式行为 | PRD 功能点 5；提案 §5.1 | D5（相同模型跳过 `setModel`）；API spec `API-WGSM12④` 明确为 MCP `message_send`（orchestrator 向成员发消息） |
| 待确认：配置门定时器与停止态清理 | 提案 §5.3/D6 | §3.2.3 ③（`unref` + `finally clearTimeout` + `stop()` 清理 + 回调判 `this.stopped`）；T-AGCFG4 |

## 9. 验收 checklist

### 9.1 分阶段

- [ ] **Phase 0**：`contracts/workgroup.graphql` 4 字段 + 2 类型 + 1 mutation；`agentConfig` 注释修正；手写 schema 与契约双写测试绿。
- [ ] **Phase 1**：`awaitSessionIdle` 六种路径全部按预期收敛且无监听/timer 泄漏；成员级锁同 key 串行、不同 key 并行。
- [ ] **Phase 2**：执行中与空闲成员均可一键完成「停止 → 切换 → 续跑」；超时/清单不可用/无变更/状态非法均显式失败且原模型不变；`setMode` / `setModel` 返回 `false` 均显式 `INVALID_STATE`（`setMode false` 不再继续切模型）；锁内 `assertSessionWritable` 的普通 `Error` 已转译为 `INVALID_STATE`。
- [ ] **Phase 3**：`workgroup(id)` 返回 4 字段且与 `sessions` 实时一致；HUMAN / 无会话为 `null`；会话存在但清单空为 `[]`；`members_list` 返回 4 新字段且与 GraphQL 同源（`listMembersForOrchestrator` 单次组查询取组默认）；`role_switch_model` 以 `member` slug 定位并返回 `previousModelId`；`GraphQL` 错误带 `extensions.code/details`。
- [ ] **Phase 4**：Dashboard 展示当前生效模型 / 模式 / 来源；仅执行中 / 空闲中显示「更换模型」；弹窗三阶段起始正确、失败步骤精确、无变更禁用提交、重复提交只生效一次；窄视口无横向溢出。
- [ ] **Phase 5**：`setModel/setMode` 在途时同会话 prompt 排队；永不收敛时 5s 后仍投递；`setModel` 失败不阻断输入；`bridge.stop()` 后无定时器残留、不向已停止会话投递。
- [ ] **Phase 6**：`API-WGSM1~16` 全绿（核心用例不 skip）；`E2E-WGSM1` 通过；既有工作组套件全绿；领域模型两处滞后已回写。

### 9.2 与提案 §8 对齐

- [ ] 执行中 / 空闲成员一键完成「停止 → 换模型 → 续跑」，同一会话继续任务。
- [ ] 停止 15s 未收敛 → `SESSION_STOP_TIMEOUT`，原模型不变、无续跑提示、无快照写入。
- [ ] 目标模型 / 模式不在权威清单 → `MODEL_NOT_AVAILABLE` / `MODE_NOT_AVAILABLE`，`extensions.details` 带可读清单。
- [ ] 运行期 `modeId = '' / null / 缺省` 不下发 `set-mode`，`effectiveModeId` 保持当前模式。
- [ ] 目标与当前生效模型相同且未改模式 → `INVALID_PARAMS`，不停止、不续跑。
- [ ] `connecting/disconnected/ended`、非 `ACTIVE`、`HUMAN`、归档 / 删除、只读留档会话一律拒绝且零副作用（含 `idling` 路径）。
- [ ] **只读留档在锁内被拦截**：组 ACTIVE + 成员 ACTIVE + 会话 `idling`（及 `running`），但控制器已解绑 / 项目工作区缺失 → `INVALID_STATE`（`extensions.code` 存在），证明未漏掉 `idling` 路径的 `assertSessionWritable`。
- [ ] GraphQL `WorkgroupMember` **只**返回 4 个契约字段（无 `acpServerType`），前端详情 fragment 不含 `acpServerType`；`acpServerType` 仅出现在 MCP `members_list`。
- [ ] `switchMemberModel` 支持 `memberId`（GraphQL）与 `memberSlug`（MCP）双定位并返回 `previousModelId`；`role_switch_model` 返回值与提案 §3.2 逐字段一致。
- [ ] `setMode` 返回 `false` → `INVALID_STATE` 且不再调用 `setModel`；`setModel` 返回 `false` → 模式 best-effort 回滚 + `INVALID_STATE`。
- [ ] 切换成功后 `Session.currentModelId/currentModeId` 与 `WorkgroupMember.agentConfig` 一致；继承成员被物化为三项，`acpServerType` 不变。
- [ ] 换模型与群消息投递在成员级串行；并发请求不交错；不同成员互不阻塞。
- [ ] 模型已切换但续跑失败 → `CONTINUE_PROMPT_FAILED`，文案说明「模型已切换」，停滞计数**未**复位。
- [ ] 续跑成功后停滞计数与标记复位（第 5 入口）；会话历史出现续跑提示；不新增群消息。
- [ ] `WorkgroupMember` 返回 4 字段；`members_list` 返回 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`，编排者可「查清 → 决定 → 切换」。
- [ ] `@orchestrator` 可通过 `role_switch_model` 完成同一流程；普通成员 `FORBIDDEN`、无 scope `SCOPE_REQUIRED`。
- [ ] 侧边栏不请求模型字段时零额外查询；详情 / `members_list` 仍为 2 次批量查询。
- [ ] 三阶段进度的起始步骤与运行态一致，成功三步完成，失败按 `extensions.code` 标出步骤并保留前置完成态。
- [ ] 既有能力零回归：建组、角色创建/销毁、消息与未读、Worktree、失效继续、运行态与催促、归档/删除、工作流 idle 中断重试。
- [ ] 契约、领域模型与代码三处一致（防漂移测试 + 文档同步）。

### 9.3 发布前门禁

- [ ] `pnpm --dir servers/agent-api run test` / `build`
- [ ] `pnpm --dir packages/agent-controller run test` / `build`
- [ ] `pnpm --dir apps/agent-web run test` / `graphql:check` / `build`
- [ ] `API-WGSM*` + `E2E-WGSM1` + 既有 workgroup 套件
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

# agent-gear
pnpm --dir packages/agent-controller run test
pnpm --dir packages/agent-controller run build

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

- [Issue #762](https://github.com/Deliay/z-agent-gear/issues/762)
- [技术提案] [[../proposals/20261213-feat-workgroup-member-switch-model.md]]
- [PRD] [[../../product/draft/20261213-workgroup-member-switch-model.md]]
- [API 集成测试 Spec] [[20261213-feat-workgroup-member-switch-model-api-spec.md]]
- [领域模型] [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]、[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]
- [工程规范] [[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- [测试规范] `tests/api/AGENTS.md`、`tests/e2e/AGENTS.md`、[[../frontend-testing-architecture.md]]
