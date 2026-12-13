---
description: Workgroup 优化（#762）后端 API 集成测试 spec——成员运行期更换模型（API-WGSM1~16）：读模型 4 字段装配、空闲/执行中成功链路与命令顺序、运行期 modeId 空值语义、停止超时、权威清单校验、无变更与拒绝矩阵、第 5 复位入口、并发互斥、members_list / role_switch_model 权限与全链路、三处展示一致性；含范围、环境、数据准备、用例步骤与断言、失败判定，可独立执行
type: Permanent
---

# Workgroup 优化（成员运行期更换模型）- API 集成测试 Spec

**功能名称**：Workgroup 优化 · 成员运行期更换模型（Issue #762）
**关联 PRD**：[[../../product/draft/20261213-workgroup-member-switch-model.md]]
**关联技术提案**：[[../proposals/20261213-feat-workgroup-member-switch-model.md]]（v1.0）
**关联实现计划**：[[20261213-feat-workgroup-member-switch-model.md]]
**Spec 版本**：v1.1（返工修订：移除 GraphQL `acpServerType`、真实只读留档夹具、`acpServerType` 回退移至 MCP 用例、探测缓存隔离与超时、仅切模式命令口径、并发入口明确）
**创建日期**：2026-12-13
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261213-workgroup-member-switch-model`
**领域模型影响**：无（测试规格；被测字段、错误码与运行期编排阶段见 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md` 与 `C0-工作群组/01-聚合与实体.md`）

> 本 spec 是 [[20261213-feat-workgroup-member-switch-model.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workgroup-optimization.test.ts` 新增 `§4.6` 用例组（文件内已有 fake controller / `newWorkgroup` / MCP relay / `memberRows` / `publishStatus` 夹具，直接复用）。
> 契约口径以 `contracts/workgroup.graphql` 与提案 §3 为准；错误 `code`、`extensions.details` 清单字段、命令时序**逐字断言**。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| GraphQL Query | `workgroup(id)` 的 `WorkgroupMember` **4 个契约读模型字段**（`effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`）+ `agentConfig` / `sessionStatus` | 功能点 1 / 3（当前生效可见） |
| GraphQL Mutation | `switchWorkgroupMemberModel(...)` 成功链路、命令顺序、快照物化、续跑注入、复位、返回视图 | 功能点 2 / 3 / 5 |
| GraphQL Mutation | 失败矩阵：超时、清单不可用、无变更、参数非法、状态非法、只读留档、跨组 | 功能点 1 / 4；PRD §3.5 |
| GraphQL 错误信封 | `extensions.code` / `extensions.details` 透传（`wrap()` 改造） | 功能点 4（失败步骤可定位） |
| 事件链路 | agent-api → controller-api 的 `acp:cancel` / `acp:set-mode` / `acp:set-model` / `acp:message` 到达 fake controller 的顺序与次数；`session:status` 驱动的等待收敛 | 功能点 2 / 5 |
| 成员行持久化 | `workgroupmembers.agentConfig`（三项物化）、停滞周期复位（第 5 入口） | 功能点 2 / 3 |
| 会话行 | `sessions.currentModelId` / `currentModeId` 与 `agentConfig` 一致 | 功能点 3 |
| MCP 工具 | `agent-workgroup-orchestrator-tools.members_list`（模型字段）与 `role_switch_model`（同一服务方法） | 功能点 6 |
| 既有回归 | 群消息「先停后发」、人工催促、归档、Worktree、恢复 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- 前端渲染与交互（当前模型展示、来源徽标、弹窗三阶段、失败文案映射、窄视口溢出）——由实现计划 §5 的 `T-WGWEB*` / `T-WGWEB-B3` 覆盖。
- 本需求之外的服务：`admin-api` / `cloud-controller` 零改动，不设用例。
- 真实 LLM 行为（成员是否「真的继续工作」）——用 fake controller 与 `session:status` 注入断言状态收敛；真实链路仅在 `E2E-WGSM1` 冒烟。
- 跨物理副本并发（测试环境单 agent-api 实例）：跨副本 CAS/锁由单测（`T-WGLOCK` / `T-WGSM`）与测试环境单实例前提承担。
- 跨 Harness 迁移、自动换模型策略、断连自动恢复（提案 §1.3 明确不在范围）。

### 1.3 覆盖分工（避免竞态型假红）

以下分支无法在 API 黑盒层确定性构造（需要精确控制「检查通过后、写操作前」的微窗口），由单测以可注入依赖覆盖，本 spec **不重复构造、不 skip 后假装通过**：

| 分支 | 覆盖层 | 说明 |
|---|---|---|
| `setModel` 返回 `false`（检查后状态被外部改写） | 单测 `T-WGSM9` | stub `sessionService.setModel → false`；断言模式回滚 best-effort、无快照写入、无续跑；同用例覆盖 `setMode → false`（不继续 `setModel`） |
| 续跑注入抛错 → `CONTINUE_PROMPT_FAILED` | 单测 `T-WGSM13` | stub `addMessage` 抛错；断言模型已切、快照已写、停滞计数**未**复位 |
| `assertSessionWritable` 抛普通 `Error` 的转译 | 单测 `T-WGSM5` + API `API-WGSM8`（只读留档子场景） | API 覆盖真实穿透锁外校验的可观测结果；单测覆盖 `running` / `idling` 两条路径的映射 |
| 探测超时 / 探测异常变体 | 单测 `T-WGSOPT3/4` | API 层覆盖「清单为空 + 探测失败/空清单」的可观测结果（API-WGSM6③） |
| 8s 防抖 / `statusSeq` 去重（#761 检测器） | 既有 `API-WGRI*` | 本需求的复位入口不改变检测器语义 |

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md），禁止直接 docker
aspire start && aspire wait agent-api controller-api
aspire describe agent-api
aspire describe controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI='<mongodb-uri>?tlsAllowInvalidCertificates=true' \
REDIS_URL='<redis-uri>' \
pnpm --dir tests/api test -- src/agent-api/workgroup-optimization.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户 |
| `MONGODB_URI` | **核心用例必需** | 直写会话状态 / 成员快照基线、读取成员行与会话行 |
| `REDIS_URL` | **核心用例必需** | 注入 `session:status`（模拟 controller-api 事件）与 MCP relay |
| — | — | 无 GitHub / K8s / Harness 依赖 |

### 2.3 fake controller 能力（在既有基础上扩展）

| 事件/命令 | 应答 | 用途 |
|---|---|---|
| `acp:start` | ack（返回 sessionId/externalSessionId） | 建组拉起编排者 / 成员会话 |
| `mcp:request` | 既有 MCP relay 回包 | `role_create` / `role_switch_model` / `members_list` / `status_update` |
| `acp:cancel` | **记录到 `fake.events`，不应答** | 断言执行中路径先停止（API-WGSM3） |
| `acp:set-mode` | **新增：记录到 `fake.events`，不应答** | 断言模式切换存在/不存在（API-WGSM3/4） |
| `acp:set-model` | **新增：记录到 `fake.events`，不应答** | 断言模型切换与命令顺序（API-WGSM3/14） |
| `acp:message` | **新增：记录到 `fake.events`（含文本前缀），不应答** | 断言续跑提示已投递且晚于 `set-model` |
| `acp:resume` / `acp:stop` | 既有应答 | 零回归用例 |

> 通用：fake controller 保留 `startDelayMs` 变体（common-rules Test Pitfalls）；`session:status` 由测试经 Redis `publish` 注入（与 `workflow-interrupt-retry.test.ts` / `API-WGRI*` 同法）。**注入前先直写 DB 状态**，保证被测服务二次核读 DB 时读到一致状态。
>
> **等待收敛编排（执行中路径的标准脚本）**：① DB `sessions.status='running'`；② 发起 mutation（不 `await`）；③ `waitFor(() => fake.events.includes('acp:cancel'))`；④ 直写 `sessions.status='idling'` + `publish('session:status', {status:'idling', statusSeq: N+1})`；⑤ 等待 mutation resolve。禁止固定 `sleep` 后一次性断言。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 工作组 + `@orchestrator` + `@人类` + 至少 1 个 `MEMBER`（会话就绪、有可选清单） | `createFrontUser` → GraphQL `createWorkgroup`（fake `acp:start`）→ MCP `role_create`；直写 `sessions.availableModels=[{id:'mimo',…},{id:'gpt',…}]`、`modes=[{id:'build',…},{id:'plan',…}]`、`currentModelId='mimo'`、`currentModeId='build'` | 每用例独立组（防快照互污） |
| F2 | 继承态成员（`agentConfig` 缺失 / null） | `role_create` 不传三项（`members_list` 默认继承） | API-WGSM1/2/3 |
| F3 | 覆盖态成员（`agentConfig` 三项齐全、模型与组默认不同） | `role_create` 传 `acp_server_type/mode_id/model_id` | API-WGSM1/15 |
| F4 | 成员快照模型与组默认 / 会话当前值互不相同 | 直写 `workgroupmembers.agentConfig.modelId='gpt'` + `sessions.currentModelId='mimo'` | API-WGSM1（优先级断言） |
| F5 | 无会话成员（`sessionId=null` / `HUMAN`） | `@人类`；或直写成员 `sessionId=null` | API-WGSM1/8 |
| F6 | 会话行缺失 | 删除 `sessions` 行（保留成员 `sessionId`） | API-WGSM1（read null）/8（write 拒绝） |
| F7 | 已归档工作组 | GraphQL `archiveWorkgroup` | API-WGSM8 |
| F8 | **真实只读留档（穿透锁外校验）**：组 `ACTIVE` + 成员 `ACTIVE` + 会话 `idling`（另备 `running` 变体），但控制器已解绑或项目工作区缺失 | 独立 `registerFakeController` 建组 + `role_create` → 直写会话 `status='idling'`（或 `running`）→ 删除该组的 `controllerworkspaces` 行（或解绑控制器）→ 调 mutation | API-WGSM8（锁内 `assertSessionWritable`） |
| F8b | 状态矩阵夹具（锁外即拒绝，不用于证明锁内校验） | 组归档（F7）/ 成员 `DESTROYED` / `FAILED` / `CREATING` | API-WGSM8（矩阵项） |
| F9 | 停滞计数预置（`idleActionCount=2`, `idleActionAt` 非空） | `MONGODB_URI` 直写 | API-WGSM11 |
| F10 | 目标模型 / 模式不在清单 | 传 `modelId='not-exist'` / `modeId='not-exist'` | API-WGSM6 |
| F11 | 清单为空且探测失败 / 探测返回空清单 | **独立 `registerFakeController`**（fresh `controllerId`，避免命中前序用例的 Redis `acp:options:<controllerId>:<serverType>` 缓存）→ 直写 `availableModels=[]`、`modes=[]` → fake `respondProbe=false`（或 `emptyProbeOptions=true` 返回空清单） | API-WGSM6③ |
| F12 | 群消息基线（用于「不落群消息 / 不打断」断言） | 记录 mutation 前 `workgroupmessages` 数量与最新 `_id` | API-WGSM10 |

> 通用约定：
> - 所有「成功」断言用 `waitFor` 轮询（上限 25s，超时用例 30s），禁止固定 `sleep` 后一次性断言。
> - 每个拒绝用例必须证明「零副作用」：`agentConfig` 不变、`sessions.currentModelId/currentModeId` 不变、`acpmessages` 无新增 input、`workgroupmessages` 无新增、fake 未收到 `acp:cancel`/`acp:set-model`。
> - 直写 DB 后等一次 GraphQL 读（或 200ms 轮询）再断言，避免读旧值。

## 4. 用例清单与断言

> ID 前缀 `API-WGSM`（Workgroup Switch Model）。所有错误断言同时校验 `extensions.code`（GraphQL）或 `isError + code`（MCP），`message` 只做包含性断言（避免文案微调造成假红）。

### 4.1 读模型装配（API-WGSM1）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSM1 | 4 字段装配与优先级 | F4 组 → 查询 `workgroup(id)` 选 `members { effectiveModelId effectiveModeId availableModels { id name provider } availableModes { id name description } agentConfig { acpServerType modeId modelId } sessionStatus }`（**不选择 `acpServerType` 顶层字段**——契约不存在）→ 分别验证：F3 覆盖态、F2 继承态、F5 HUMAN / 无会话、F6 会话行缺失、清单为空 `[]` | `effectiveModelId = sessions.currentModelId`（优先于成员快照与组默认）；改 `sessions.currentModelId=null` 后回退成员快照；再清空快照回退组默认；`effectiveModeId` 同口径；`availableModels/availableModes` 与会话行逐项相等（含 `provider` / `description`）；会话存在但清单为空 → `[]`；会话行缺失 / HUMAN / 无 `sessionId` → `null`（`acpServerType` 的 `会话 ?? 快照 ?? 组默认` 回退断言见 API-WGSM13 的 MCP `members_list`） |

### 4.2 成功链路与命令顺序（API-WGSM2~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSM2 | 空闲成员切换模型成功（含续跑与复位） | F2（继承态、`idling`、`currentModelId='mimo'`、`idleActionCount=2`）→ mutation `switchWorkgroupMemberModel(workgroupId, memberId, modelId='gpt', continuePrompt='重点先把测试补齐')` | 返回 `WorkgroupMember`：`effectiveModelId='gpt'`、`availableModels` 非空、`agentConfig={acpServerType, modeId: 当前模式, modelId:'gpt'}`；`workgroupmembers.agentConfig` 三项物化且 `acpServerType` 与切换前一致；`sessions.currentModelId='gpt'`、`currentModeId` 不变；`acpmessages` 新增 1 条 `direction='input'` 且文本含「模型已切换」「检查未读」「继续」「重点先把测试补齐」；`workgroupmessages` 数量不变（不落群消息）；成员 `idleActionCount=0`、`idleActionAt=null`；fake **未收到** `acp:set-mode`，收到 `acp:set-model` + `acp:message` |
| API-WGSM3 | 执行中成员：停止 → 等空闲 → 切换（模型 + 模式）→ 续跑，命令严格有序 | F3（`running`）→ 发起 mutation（`modelId='mimo'`、`modeId='plan'`）→ 按 §2.3 脚本注入 `idling` → 等待 resolve | fake `events` 序列（过滤本会话相关）为 `acp:cancel` → `acp:set-mode` → `acp:set-model` → `acp:message`（严格先后、各 1 次）；`agentConfig={acpServerType, modeId:'plan', modelId:'mimo'}`；`sessions.currentModeId='plan'`、`currentModelId='mimo'`；新增 1 条续跑 `input`；`idleActionCount=0` |
| API-WGSM4 | 运行期 `modeId` 空值语义 + 仅切模式 | ① 分别传 `modeId=''`、`modeId=null`、省略 `modeId`（其余同 API-WGSM2）→ 断言不下发 `acp:set-mode` 且 `effectiveModeId` 保持当前模式；② 模型与当前生效模型**相同**、`modeId='plan'`（有效不同）→ 允许执行 | ① fake 无 `acp:set-mode`、`agentConfig.modeId` 仍为当前生效模式（不为 `''` 运行期语义）、`sessions.currentModeId` 不变；② 成功：`effectiveModelId` 不变、`effectiveModeId='plan'`、`agentConfig.modeId='plan'`，且 fake **未收到 `acp:set-model`**（相同模型跳过模型命令，只下发 `set-mode`；`setMode` 返回 `false` 的失败分支由单测 T-WGSM9 覆盖） |

### 4.3 失败与拒绝矩阵（API-WGSM5~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSM5 | 停止 15s 未收敛 → `SESSION_STOP_TIMEOUT` | F3（`running`）→ 发起 mutation → 只观察 `acp:cancel`，**不注入** `idling` → 等待 ≤30s | GraphQL 错误 `extensions.code='SESSION_STOP_TIMEOUT'`；`agentConfig` / `sessions.currentModelId` 不变；无 `acp:set-model` / `acp:set-mode` / 新 `input`；`idleActionCount` 不变（非 0 也不被复位） |
| API-WGSM6 | 权威清单校验 | ① `modelId='not-exist'`（会话清单非空）；② `modeId='not-exist'`（清单非空）；③ F11（独立控制器 + 清单为空 + `respondProbe=false` 或 `emptyProbeOptions=true`） | ① `MODEL_NOT_AVAILABLE` 且 `extensions.details.availableModels` 含 `gpt`/`mimo`；② `MODE_NOT_AVAILABLE` 且 `details.availableModes` 含 `build`/`plan`；③ `HARNESS_OPTIONS_UNAVAILABLE`；三者均无 `acp:cancel`/`acp:set-model`/新消息、快照不变。③ 为缓存隔离与探测超时（`acp:options` 缓存未命中上限 35s）设置用例超时 **≥ 90s** |
| API-WGSM7 | 参数与无变更（`INVALID_PARAMS`） | ① `modelId=''`；② `modelId` 与 `effectiveModelId` 相同且未传有效模式；③ `continuePrompt` 单行化后 501 字 | `INVALID_PARAMS`；② 额外断言 fake **未收到** `acp:cancel`（不为「切到同一个模型」耗回合）；③ 无任何写入与命令 |
| API-WGSM8 | 只读留档穿透锁内校验 + 状态/归属/可见性矩阵（零副作用） | **8a 真实只读留档（关键）**：F8（组 `ACTIVE` + 成员 `ACTIVE` + 会话 `idling`，删除 `controllerworkspaces` 行或解绑控制器）→ 调 mutation；再以 `running` 变体重复。**8b 状态矩阵**：`FAILED`、`DESTROYED`、`CREATING`、`HUMAN`、`sessionId=null`、`connecting`、`disconnected`、`ended`、会话行缺失（F6）、已归档组（F7）、`memberId` 不属于该组、其他用户的组、已软删组 | **8a**：`INVALID_STATE`（`extensions.code` 存在，证明普通 `Error` 已转译、未落入 `internal error`），会话/成员/组均未被写、无 `acp:set-mode`/`acp:set-model`/新 `input`；`idling` 变体证明未因跳过 `cancelGeneration` 而漏掉 `assertSessionWritable`；`running` 变体证明写前校验先于停止（fake **无** `acp:cancel`）。**8b**：对应 `INVALID_STATE`（会话/成员/组状态）或 `NOT_FOUND`（不可见 / 跨组 / 跨用户，不泄露存在性）；每次调用后成员快照、`idleActionCount`、`acpmessages`、`workgroupmessages`、fake `events` 全部无变化 |
| API-WGSM9 | 等待期间会话终止 → `INVALID_STATE` | F3（`running`）→ 发起 mutation → 收到 `acp:cancel` 后直写 `sessions.status='ended'` 并 `publish('session:status', {status:'ended', statusSeq: N+1})` | `INVALID_STATE`（会话不可用）；无 `acp:set-model`、无新 `input`、快照不变；**证明等待链路可被终态提前打断而非等满 15s**（记录耗时 < 15s 的软断言，仅日志，不硬断言） |

### 4.4 续跑、复位与并发（API-WGSM10~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSM10 | 续跑提示内容与「不落群消息」 | F2（`idleActionCount=0`）→ mutation 带自定义指令（含换行 `重点：\n先补测试`）→ 查成员会话 `acpmessages` / `workgroupmessages` / unread | 新增 1 条 `input`：含「模型已切换」「检查未读」「继续未完成」「status_update」；自定义指令已单行化为 `重点： 先补测试`；`workgroupmessages` 数量与最新 `_id` 不变、`unreadForHuman` 不变；`workgroup(id)` 的 `messages` 不新增 |
| API-WGSM11 | 第 5 复位入口 + 跳过边界 | ① F9（`idleActionCount=2`）→ 成功换模型；② 同组成员的群消息投递（`message_send` 给该成员）后再查计数 | ① 成功后 `idleActionCount=0`、`idleActionAt=null`、`idleStalled=false`；② `dispatchMessage` 路径**不**复位（计数保持原值；该断言与既有 `API-WGRI7` 互补，此处只验证换模型不改变 dispatch 语义） |
| API-WGSM12 | 并发互斥与重复提交 | ① 同成员并发两次（目标模型不同，均 `idling`）；② 同成员并发两次（同一目标）；③ 两个不同成员并发；④ 换模型与 **MCP `message_send`**（编排者向该成员发群消息，触发 `dispatchMessage`）同时发起 | ① 两次请求串行完成（fake 序列分组不交错：`set-model A → message A → set-model B → message B`），最终 `effectiveModelId` 为后完成者；② 第二次返回 `INVALID_PARAMS` 且成员会话只新增 **1** 条续跑提示（锁内二次无变更校验）；③ 两成员均成功且互不阻塞；④ fake 序列中该成员的 `cancel/set-model` 不穿插（同 key 锁） |

### 4.5 编排者工具面与展示一致性（API-WGSM13~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSM13 | `members_list` 模型字段（含 `acpServerType` 回退）与 GraphQL 同源；权限 | orchestrator 会话经 relay 调 `members_list`；普通成员会话 / 无 scope 会话调用；结果与 `workgroup(id)` 比对；再对继承态 / 覆盖态 / 会话行缺失成员分别比对 `acpServerType` | orchestrator 返回成员含 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`，`effectiveModelId/availableMode*` 与 GraphQL 同成员同值；`acpServerType` 按 `会话 acpServerType ?? 成员快照 ?? 组默认` 回退（覆盖态取快照、会话行缺失取组默认）；普通成员 / 无 scope 在 relay 层返回 `SERVER_NOT_FOUND`（编排者服务只在 @orchestrator 装配）；handler 内 `FORBIDDEN` / `SCOPE_REQUIRED` 由单测 `T-WGMCP4` 覆盖 |
| API-WGSM14 | MCP `role_switch_model` 全链路 | orchestrator relay 调 `role_switch_model {member:'dev', model_id:'gpt', mode_id:'plan', continue_prompt:'先补测试'}`（`idling` 成员） | `isError=false`；`content[0].text` JSON 含 `member.slug/state/sessionStatus/acpServerType`、`previousModelId='mimo'`、`modelId='gpt'`、`modeId='plan'`、`continued=true`；DB 与 GraphQL 三处一致；错误变体（`model_id` 缺失 / 未知模型）返回 `isError=true` 且 JSON 含 `code`（`INVALID_PARAMS` / `MODEL_NOT_AVAILABLE`） |
| API-WGSM15 | 三处展示一致性（切换后） | API-WGSM2 或 3 成功后：查 `workgroup(id)`（`effectiveModelId/effectiveModeId/agentConfig/sessionStatus`）、`sessions` 行、fake 收到的 `acp:set-model` 的 `modelId` | `effectiveModelId === agentConfig.modelId === sessions.currentModelId === fake set-model.modelId`；`effectiveModeId === agentConfig.modeId === sessions.currentModeId`；`agentConfig.acpServerType` 与切换前相同；成员 `sessionStatus` 与 `sessions.status` 一致（控制器尚未回写 running 时为 `idling`） |
| API-WGSM16 | 基础查询兼容与零回归冒烟 | ① 用基础选择集（不含 4 新字段）查 `workgroups`；② 既有 `nudgeWorkgroupMember`、`archiveWorkgroup`（无 worktree）、`resumeSession` 各跑一次；③ 详情查询含 4 新字段 | ① 正常返回（不因新字段报错、不要求运行态）；② 各自语义与既有断言一致；③ 字段齐全；侧边栏「零额外聚合」由单测 `T-WGMR9` / `T-WGERR3` 证明，本用例只保证兼容 |

## 5. 失败判定

1. **断言失败即用例失败**：`agentConfig` 三条不一致、`sessions.currentModelId/currentModeId` 未更新、命令序列顺序错误（如 `set-model` 早于 `acp:cancel`）、`acp:set-mode` 在 `modeId` 为空时被下发、拒绝却产生命令/消息/快照变化、续跑后计数未复位，均判红。
2. **错误码与 details 必须精确**：`extensions.code` 逐字匹配；`details.availableModels` / `details.availableModes` 必须是数组且包含预期 id；`message` 只做包含性断言（中文文案允许微调）。
3. **超时即失败**：成功类 `waitFor` 上限 25s；停止超时用例上限 30s（被测上限 15s）；`API-WGSM6③` 探测用例上限 **90s**（`acp:options` 缓存未命中 35s）。超时输出：成员行快照（`state/sessionId/agentConfig/idleActionCount/idleActionAt`）、`sessions` 行（`status/currentModelId/currentModeId/availableModels/modes`）、最近 5 条 `acpmessages`、fake `events` / `starts` / `toolRequests`。
4. **禁止静默跳过**：API-WGSM1/2/3/6/7/8/10/11/12/13/14/15 为核心用例，不允许 `skip`；缺 `MONGODB_URI` / `REDIS_URL` 时整组不执行并在 describe 标题标注（沿用 `describe.skipIf(!HAS_IDLE_ENV)`），不得部分跳过造成假绿。
5. **假失败甄别**：执行中路径必须按 §2.3 脚本「DB 先 running → 等 cancel → DB 改 idling → publish」编排；注入事件后允许 200ms 级轮询；同一用例复跑两次确认非竞态。API 与 E2E 串行执行，禁止并行（共享 Mongo/Redis/服务）。
6. **幂等/并发类通过条件**：API-WGSM12 以「命令分组不交错 + 只产生 1 条续跑提示 + 最终生效模型为后完成者」为通过，不以单次返回值唯一判定。
7. **失败留证**：任一用例失败输出上述快照 + `workgroupmessages` 最近 3 条 + fake `events` 全量。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 API-WGSM1 | 提案 §3.1/§4.1/§5.4；PRD 功能点 1/3 |
| §4.2 API-WGSM2~4 | 提案 §5.1/§5.3；PRD 功能点 2/3；D5/D7/D8/D9 |
| §4.3 API-WGSM5~9 | 提案 §3.3/§3.5/§5.5；PRD §3.5；D4/D10/D15/D17 |
| §4.4 API-WGSM10~12 | 提案 §5.5/§7.3；PRD 功能点 4/5；D2/D9/D17 |
| §4.5 API-WGSM13~16 | 提案 §3.2/§7.1；PRD 功能点 6；D13 |
| §1.3 覆盖分工 | 实现计划 §5 测试矩阵；common-rules「Test Pitfalls」 |
| 返工修正（契约仅 4 字段 / 真实只读留档 / `memberSlug` + `previousModelId`） | 提案 §3.1/§3.2/§3.5；实现计划 D13/D21/D22/D23 |
| §3 fixtures / §5 失败判定 | `tests/api/AGENTS.md`；common-rules Test Pitfalls |

## 7. 相关文档

- [实现计划] [[20261213-feat-workgroup-member-switch-model.md]]（§5 测试矩阵、§8 F/D、§9 验收）
- [技术提案] [[../proposals/20261213-feat-workgroup-member-switch-model.md]]（§3 契约 / §5 核心流程 / §8 验收）
- [PRD] [[../../product/draft/20261213-workgroup-member-switch-model.md]]（功能点 1~6、§3.5 边界）
- [契约] `contracts/workgroup.graphql`
- [测试规范] `tests/api/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls）
- [领域模型] `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`C0-工作群组/01-聚合与实体.md`
- [格式先例] [[20261212-feat-workgroup-member-runtime-idle-api-spec.md]]
