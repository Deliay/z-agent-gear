---
description: 工作组前端交互与兜底管理优化（Issue #765）后端 API 集成测试 spec——范围、环境、数据准备、API-WGFB1~29 用例清单与断言、失败判定；覆盖 Workgroup goal/agentConfig/projectWorkspace 只读投影与历史降级、建组失败补偿清理、destroyWorkgroupMember/retryWorkgroupMember 状态机与边界、markWorkgroupMessagesRead 幂等计数、32,000 字长度边界、鉴权/只读工作区/可见性
type: Permanent
---

# 工作组前端交互与兜底管理优化 - API 集成测试 Spec

**功能名称**：工作组前端交互与兜底管理优化（Issue #765）
**关联 PRD**：[[../../product/draft/20261213-workgroup-ux-fallback.md]]
**关联实现方案**：[[20261213-feat-workgroup-ux-fallback.md]]
**关联技术提案**：[[../proposals/20261213-feat-workgroup-ux-fallback.md]]
**Spec 版本**：v1.1（返工修订）
**创建日期**：2026-12-13
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261213-workgroup-ux-fallback`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md` 不变量 22~25 与 `01-聚合与实体.md` 字段/状态机/错误码明细。

> 本 spec 是 [[20261213-feat-workgroup-ux-fallback.md]] §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workgroup-ux-fallback.test.ts` 落地 API-WGFB1~29。
> 契约口径以 `contracts/workgroup.graphql`（本期增量）为准；**本 spec 不引入契约变更**，只验证新契约/既有契约的输出正确性、生命周期约束、幂等与兼容读取。
> 测试底座复用 `tests/api/src/agent-api/workgroup-optimization.test.ts` 的 fake controller（`acp:check`、`acp:start/stop`、`git:worktree:add/remove`、`fs:remove-dir`）与 MCP relay 样板；建议抽取到 `tests/api/src/agent-api/workgroup-ux-fallback-support.ts`，不修改既有测试断言。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 目标/组默认配置/项目工作区只读投影 | `workgroup(id)` / `workgroups` 查询 | PRD 功能点 1/2；提案 §3.1、§5.1 |
| 历史数据降级 | 直写旧文档（缺 `goal`/空 `agentConfig`/缺工作区）后查询 | PRD 异常边界；提案 §3.1、§5.1 |
| 建组失败补偿清理 | `createWorkgroup` + fake controller `git:worktree:add` 失败 | PRD 功能点 6；提案 §5.2 |
| 用户侧成员销毁 | `destroyWorkgroupMember(id, memberId)` | PRD 功能点 7；提案 §3.1、§5.3 |
| 用户侧成员重试 | `retryWorkgroupMember(id, memberId)` | PRD 功能点 7；提案 §3.1、§5.3 |
| 一键全部已读 | `markWorkgroupMessagesRead(id)` | PRD 功能点 5；提案 §3.1、§5.4 |
| 长文本边界 | GraphQL `createWorkgroup` / MCP `workgroup_create`、`role_create` | PRD 功能点 8；提案 §3.2、§5.10 |
| 鉴权/只读工作区/可见性 | 无 token、他人工作组、全局只读工作区 | 提案 §3.4、§7.2 |

### 1.2 不在本 spec 范围

- 前端环境摘要、继承配置、SessionView 不重挂载、群消息面板、拓扑分层与点击——由 `T-WGFB-WEB*` / `T-WGFB-WEB-B1` / `T-WGFB-SESS*` 覆盖（实现方案 §5）。
- agent-api 内部补偿删除顺序、字段归一、CAS 分支的穷举——由 `T-WGFB1~7` 单测覆盖；本 spec 只验证 API 可观察结果与确定性失败注入。
- 控制器命令实现（真实 git/fs/acp）——由 fake controller 应答；本 spec 验证命令时序与结果映射。
- 提示词逐字内容——由既有 `workgroup-prompts` 单测覆盖；本 spec 只抽检重试后成员首条消息存在（可选）。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` API——本期零改动，不在范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
npx vitest run src/agent-api/workgroup-ux-fallback.test.ts   # 在 tests/api 目录执行
```

> 注意：vitest 4 下 `pnpm --dir tests/api test -- <path>` 会忽略过滤参数并跑全量套件，按路径过滤请用 `npx vitest run <path>`（或 `pnpm exec vitest run <path>`）。

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 每个用例使用独立用户（`createFrontUser`）与独立 fake controller；共享生命周期用例可按用例内子步骤承接，但不得跨用例依赖。
- 真实 agent 不参与：orchestrator/member 会话由 fake controller 的 `acp:start` 回执拉起；worktree 由 fake controller 即时应答。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 `acp:*` / worktree 命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺省时整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读/直写 `workgroups` / `workgroupmembers` / `sessions` / `controllerworkspaces`；缺省时整套显式 skip 并打印「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | MCP relay / 命令回执 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及凭据、Webhook 与云电脑 |

### 2.3 helpers（置于 `tests/api/src/agent-api/workgroup-ux-fallback-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, opts)` | 复用既有样板：注册控制器、`acp:check`、`acp:start/stop`、`git:worktree:add`、`git:worktree:remove`、`fs:remove-dir`；记录 `events`；新增 `failWorktreeAdd`、`respondStop` 变体（`acp:start` 在 `sessionService.create` 中为异步发布，不用于同步失败注入） | 全部用例 |
| `gqlRequest(query, variables, token, opts?)` | GraphQL 请求；`opts.workspaceId` 写入 `x-workspace-id` 头，用于只读全局工作区场景 | 全部；API-WGFB25/28 |
| `createWorkgroup(token, input)` | `CREATE_WORKGROUP` mutation，返回 `id/goal/agentConfig/projectWorkspace/members` | 投影/建组/补偿/长度 |
| `queryWorkgroup(token, id)` | `workgroup(id)` 全字段（含成员运行态） | 全部 |
| `queryWorkgroups(token, archived?)` | `workgroups` 基础列表（不请求 `projectWorkspace`） | 可见性/列表不新增组 |
| `createSession(token, { controllerId, workspaceId })` | 创建普通会话（MCP 调用方） | MCP 长度用例 |
| `mcpCall(sessionId, token, serverName, name, args)` | 经 Redis MCP relay 调用平台工具 | 长度用例 |
| `destroyMember(token, groupId, memberId)` | `destroyWorkgroupMember` | API-WGFB11~16 |
| `retryMember(token, groupId, memberId)` | `retryWorkgroupMember` | API-WGFB17~23 |
| `markAllRead(token, groupId)` | `markWorkgroupMessagesRead` | API-WGFB24~26 |
| `sendMessage(token, groupId, input)` | `sendWorkgroupMessage` | 已读夹具 |
| `readGroupDoc(id)` / `readMemberDoc(id)` / `readSessionDoc(id)` | `mongoose.connection.db.collection(...).findOne` | 状态/字段核对 |
| `seedLegacyGroup(overrides)` | 直写旧文档（缺 `goal`、`agentConfig: {}`、缺失工作区关联） | API-WGFB2/3/5 |
| `setMemberState(memberId, state, extra)` | 直写成员状态/`sessionId`/`failReason`（模拟历史残废组、创建阶段失败） | API-WGFB17~23 |
| `setGroupSharedRemoved(groupId)` | 直写组级 `worktreeCleanupState='REMOVED'` | API-WGFB20 |
| `deleteControllerWorkspace(id)` | 直写删除项目工作区（模拟重试时环境失效） | API-WGFB22 |
| `waitFor(fn, timeoutMs)` / `sleep(ms)` | 轮询命令/状态收敛 | 全部 |

> 通用约定：GraphQL 断言 `errors` 为空再取 `data`；错误用例断言 `errors[0].message` 包含契约文案；DB 为事实源，GraphQL 为被测输出；worktree/acp 命令时序从 fake controller `events` 读取。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / 用户 B | `createFrontUser()` ×2（独立 token） | 全部用例；越权用 B 访问 A |
| F2 | fake controller + 项目工作区 | `registerFakeController`（`homeDir=/home/fake`、`git:worktree:add` 成功返回展开路径）+ `createWorkspace` | 全部建组/成员/清理用例 |
| F3 | 标准工作组 | `createWorkgroup({ name, goal:'标准目标', acpServerType:'opencode', modeId:'build', modelId:'mimo', ... })` | API-WGFB1/6/9/11~26 |
| F4 | PER_MEMBER 成员组 | F3 建组后经 MCP `role_create` 创建 `dev-a`；可选 `ISOLATED` | API-WGFB11~16 |
| F5 | 创建阶段失败成员（无会话） | F3 建组 → fake `failWorktreeAdd=true` → MCP `role_create({ worktree_mode:'ISOLATED' })` → 成员 `FAILED` 且 `sessionId=null` | API-WGFB21/22 |
| F6 | 归档工作组（含可兜底成员） | F4 建出 `dev-a` 后 `archiveWorkgroup`（成员收敛 DESTROYED、组 ARCHIVED）；若用例只需要编排者/人类，可用 F3 → `archiveWorkgroup` 变体 | API-WGFB13/19/25 |
| F7 | 历史旧文档 | `seedLegacyGroup`：一条缺 `goal`、`agentConfig:{}`；一条 `agentConfig.acpServerType='opencode'`；可选删除 `controllerworkspaces` 行 | API-WGFB2/3/5 |
| F8 | GROUP_SHARED 组 | `createWorkgroup({ worktreeMode:'GROUP_SHARED' })` | API-WGFB10/20 |
| F9 | 历史残废编排者 | F3 建组后直写 orchestrator `state='FAILED', sessionId=null`，组 `orchestratorMemberId=null` | API-WGFB23 |
| F10 | 多接收者消息 | F3 建组 + F4 成员后 `sendWorkgroupMessage`：广播、定向 human、human 自己发送 | API-WGFB24~26 |
| F11 | 只读全局工作区（真实平台口径） | ① `POST /internal/tenants` 创建团队租户，取得 `globalWorkspace.id`（`teamGlobalId`）；② 将用户以 `role:'developer'` 加入该租户；③ 以 `admin`/直写在 `teamGlobalId` 下准备一个含未读消息的可见工作组；④ 该用户后续 GraphQL 请求带 `x-workspace-id: teamGlobalId`。平台无「切换工作区只读」接口，禁止用不存在的 mutation 构造 | API-WGFB25/28 |

> 通用约定：**写工作目录策略、成员生命周期必须走真实入口**（GraphQL `createWorkgroup` / `archiveWorkgroup`、MCP `role_create`）；直写仅用于「历史旧文档、创建阶段失败、归档/清理状态、环境失效、只读工作区」等无法用正常路径确定性构造的变体，且必须在断言中说明「直写模拟的是同一字段语义」。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**建组失败不得残留工作组行/成员/消息/已读**；**用户销毁不得删除 worktree**；**归档组上销毁/重试一律 `INVALID_STATE`（即使成员已 DESTROYED）**；**有 `sessionId` 的 FAILED 不得走重试**；**GROUP_SHARED 副本不可用不得推进 CAS**；**全部已读只影响 `@人类`**；**他人/不可见工作组不泄露存在性**；**长度超限不得产生组/成员**。

### 4.1 只读投影与历史降级（API-WGFB1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB1 | 新组返回目标/组默认配置/项目工作区 | F1~F3：`createWorkgroup` → `queryWorkgroup` | `goal='标准目标'`；`agentConfig={acpServerType:'opencode',modeId:'build',modelId:'mimo'}`；`projectWorkspace={id,name,path,controllerName}` 与 F2 工作区/控制器一致；成员/消息字段不受影响 |
| API-WGFB2 | 历史空 `goal` / 空 `agentConfig` 降级 | F7：直写 `goal:null`（或 `$unset`）、`agentConfig:{}` → `queryWorkgroup` | `goal=''`；`agentConfig=null`；查询无 `errors`（不因非空字段崩溃）；前端可据 `goal===''` 展示「未记录」 |
| API-WGFB3 | 项目工作区/控制器行缺失降级 | F7：删除 `controllerworkspaces` 行（或直写不存在 id）→ `queryWorkgroup` | `projectWorkspace=null`；组其余字段正常返回；无额外错误；不泄露其他工作区存在性 |
| API-WGFB4 | 未请求 `projectWorkspace` 时查询正常 | F3：`queryWorkgroups` 基础列表（不请求 `projectWorkspace`） | 列表返回该组；`goal/agentConfig` 可用（同文档零额外查询）；无 `Cannot query field`；不要求 `projectWorkspace` 字段出现 |
| API-WGFB5 | 历史 `goal` 缺失直读归一 | F7：直写文档 `$unset: { goal: 1 }` → `queryWorkgroup` | `goal=''`（非 null/非报错）；`agentConfig` 仍按字段存在与否返回对象或 null |

### 4.2 长文本边界（API-WGFB6~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB6 | GraphQL `goal` 32,000 边界 | 分别以 32,000 / 32,001 个字符调用 `createWorkgroup` | 32,000 成功且组 `goal` 长度一致；32,001 返回 `INVALID_PARAMS`，message 含 `32000`；`workgroups` 不新增该组、无成员/会话 |
| API-WGFB7 | MCP `workgroup_create.goal` 32,000 边界 | F4 调用会话 → `mcpCall(WORKGROUP_TOOLS,'workgroup_create',{name,goal:...})` 32,000 / 32,001 | 32,000 成功；32,001 `isError=true`，`code='INVALID_PARAMS'` 且 message 含 `32000`；不建组 |
| API-WGFB8 | `role_create.initial_prompt` 32,000 边界 | F3 → MCP `role_create` 32,000 / 32,001 | 32,000 成功且成员 `initialPrompt` 长度一致；32,001 工具 `INVALID_PARAMS` 含 `32000`；同 slug 不落成员、无 `acp:start` |

### 4.3 建组失败补偿清理（API-WGFB9~10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB9 | PER_MEMBER 编排者独立副本创建失败 → 不残留组 | F1/F2：`failWorktreeAdd=true` → `createWorkgroup({ worktreeMode:'PER_MEMBER' })` | 返回可读失败（`WORKGROUP_CREATE_FAILED` 或原业务码，不含内部路径）；`workgroups` 不新增该组；`workgroupmembers` 无该组行；`sessions` 无 `workgroupInstanceId` 行；fake `events` 记录 `git:worktree:add`（失败）且无残留成功副本 |
| API-WGFB10 | GROUP_SHARED 组级副本供给失败（写库前）→ 不产生组/副本 | F1/F2：`failWorktreeAdd=true` → `createWorkgroup({ worktreeMode:'GROUP_SHARED' })` | 返回可读失败；无 `workgroups`/`workgroupmembers`/`sessions` 行；fake `events` 含一次失败的 `git:worktree:add`，无 `git:worktree:add` 成功后残留路径；列表不出现该组。**说明**：该路径在 `Workgroup.create` 之前失败，属 #760 既有供给路径；`GROUP_SHARED` 写库后失败触发的组级副本回滚由 `T-WGFB4` 单测 mock 覆盖 |

> 说明：`Workgroup.create` 之后成员行/会话激活失败的分支由 `T-WGFB4` 单测用 mock 覆盖；API 层用 worktree 供给失败做确定性注入（D14）。

### 4.4 用户侧成员销毁（API-WGFB11~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB11 | 销毁活跃成员：状态收敛、会话只读、worktree 保留 | F4：`destroyMember(dev-a)` | 返回成员 `state='DESTROYED'`、`sessionId` 保留非空、`destroyedAt` 非空；DB 成员行同值；会话 `status='ended'`（或 `acp:stop` 已发）；fake `events` 含 `acp:stop` 且**不含** `git:worktree:remove`/`fs:remove-dir`；成员 `worktreePath` 不变 |
| API-WGFB12 | 非归档组重复销毁幂等 | F4：连续两次 `destroyMember(dev-a)` | 第一次成功；第二次成功返回同一成员（`state='DESTROYED'`），无 `errors`；不重复关闭会话/不报错 |
| API-WGFB13 | 归档判定先于已销毁幂等 | F6 已归档组（`dev-a` 已 `DESTROYED`）→ `destroyMember(dev-a)` | `errors[0].message` 含「工作组已归档」或 `INVALID_STATE` 语义；成员/会话/worktree 状态不变；即使成员已 `DESTROYED` 也不返回成功 |
| API-WGFB14 | 编排者/人类不可销毁 | F3：分别对 `orchestrator`、`human` 成员 id 调 `destroyMember` | 两者均 `INVALID_PARAMS`，message 含「不能销毁」语义；成员状态/worktree/会话不变 |
| API-WGFB15 | 跨组/不存在 memberId 不泄存在性 | 用户 A 的组 + 用户 B 的成员 id；或误传组 id 作为 memberId | `NOT_FOUND`；不泄露目标成员是否存在；无状态变化 |
| API-WGFB16 | 并发重复销毁只生效一次 | F4：`Promise.all([destroyMember, destroyMember])` | 最终成员 `DESTROYED`；两次结果均成功幂等或一次 `INVALID_STATE`（CAS 并发），不得出现 `CREATING`/`ACTIVE`；`acp:stop` 至多一次；无 worktree remove |

### 4.5 用户侧成员重试（API-WGFB17~23）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB17 | 有会话 FAILED 不得重试 | F4：直写成员 `state='FAILED'` 且 `sessionId` 非空 → `retryMember` | `INVALID_PARAMS`，message 引导使用「继续」；成员状态/`sessionId`/`failReason` 不变；无 `acp:start` |
| API-WGFB18 | 非 FAILED 不得重试 | F4：`ACTIVE` 成员 → `retryMember` | `INVALID_STATE`；零副作用；无 `acp:start` |
| API-WGFB19 | 归档组不得重试 | F6：`retryMember(dev-a)` | `INVALID_STATE`；零副作用；无 `acp:start` |
| API-WGFB20 | GROUP_SHARED 副本不可用 → CAS 前拒绝且零副作用 | F8：直写组 `worktreeCleanupState='REMOVED'`；直写成员工 `FAILED && !sessionId` → `retryMember` | `INVALID_STATE`，message 含组共享副本不可用；成员仍 `FAILED`、`failReason` 原值不变；无 `acp:start` |
| API-WGFB21 | 无会话 FAILED 重试成功 | F5（`failWorktreeAdd=true` 造成 FAILED）→ 置 `failWorktreeAdd=false` → `retryMember(dev-a)` | 成员 `state='ACTIVE'`、`sessionId` 新非空、`failReason=null`；fake `acp:start` 次数 +1；无 `CREATING` 停留；成员 `worktreeScope`/`worktreePath` 按策略回写 |
| API-WGFB22 | 重试拉起失败回写 FAILED，不卡 CREATING | F5 → `deleteControllerWorkspace(group.controllerWorkspaceId)`（模拟环境失效）→ `retryMember` | `errors[0].message` 可读；成员 `state='FAILED'`、`failReason` 非空；不出现 `state='CREATING'`；恢复工作区后可再次 `retryMember`（按钮可重试） |
| API-WGFB23 | 历史无会话失败编排者重试并回写组引用 | F9：直写 orchestrator `FAILED/sessionId=null`、组 `orchestratorMemberId=null` → `retryMember(orchestrator)` | 成员 `ACTIVE`、`sessionId` 非空、`failReason=null`；DB 组 `orchestratorMemberId` 等于该成员 id；fake `acp:start` +1；后续 MCP `members_list`/编排者装配可用（抽检） |

### 4.6 一键全部已读（API-WGFB24~27）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB24 | 只标记 `@人类` 未读并返回计数 | F10：构造广播、定向 human、human 自己发送三类消息 → `markAllRead` | 返回 `markedCount` 等于广播 + 定向 human（不含 human 自己发送、不含已读）；`unreadForHuman=0`；`workgroup.unreadForHuman=0` 且消息 `unreadForHuman` 全 false；`(messageId,'human')` 记录数正确 |
| API-WGFB25 | 归档组与只读工作区可标记已读 | ① F6 归档组：`markAllRead`；② F11 只读全局工作区：`admin`/直写在 `teamGlobalId` 下准备含未读消息的可见工作组 → `developer` 带 `x-workspace-id: teamGlobalId` 调 `markAllRead` | ① 归档组成功（`markedCount>=0`、无 `INVALID_STATE`）；② 只读工作区成功（不返回 `global workspace is read-only`），`markedCount` 与实际未读一致；两者其他成员未读不变；不触发消息调度（fake 无新增 `acp:cancel`/`addMessage` 注入） |
| API-WGFB26 | 无未读/重复/并发幂等 | F10 已全部已读后再次 `markAllRead`；或并发两次 | 首次后再次 `markedCount=0`、`unreadForHuman=0`、无错误；并发两次合计 `markedCount` 等于实际未读数（唯一索引吸收），不重复统计、不报错；其他成员 `(messageId,'member')` 不受影响 |
| API-WGFB27 | 不可见组不泄露存在性 | 用户 B 对 A 的组调 `markAllRead` | `NOT_FOUND`；不返回计数；无已读写入 |

### 4.7 鉴权、只读与可见性（API-WGFB28~29）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGFB28 | 未登录/越权/全局只读写入口 | ① 无 token `createWorkgroup` / `destroyMember` / `retryMember`；② 用户 B 对 A 的组执行三个 mutation；③ F11 的 `developer` 带 `x-workspace-id: teamGlobalId` 执行 `createWorkgroup` / `destroyMember` / `retryMember` | ① `Not authenticated`；② `NOT_FOUND`/不泄露存在性、零副作用；③ `global workspace is read-only`（`WORKSPACE_READ_ONLY_MESSAGE`），无组/无 `acp:start`/无状态变化 |
| API-WGFB29 | 项目工作区存在但控制器行缺失 | F3 后**仅删除 `controllers` 行**（保留工作区行及其 `controllerId`）→ `queryWorkgroup` | `projectWorkspace.id/name/path` 仍返回（工作区行存在且 `controllerId` 与组匹配），`controllerName=null`；组其余字段正常；不因 join 缺失抛错。**禁止**只改组 `controllerId` 指向不存在控制器（会命中「控制器不匹配」而降级 `projectWorkspace=null`，与本用例断言冲突；该降级由 API-WGFB3 覆盖） |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. `Workgroup.goal` / `agentConfig` / `projectWorkspace` 与夹具不一致，或历史空值未按 `''`/`null` 降级。
2. 未请求 `projectWorkspace` 的查询出现字段错误，或 `projectWorkspace` join 缺失时抛错/泄露其他工作区。
3. 32,000 字边界在 GraphQL/MCP 任一路径不一致，或超限仍落组/落成员。
4. 建组失败后仍残留可运行/可见会话行（`sessions` 按 `workgroupId`；`ended` 审计行允许），或残留 `workgroups` / `workgroupmembers` 行，或返回内部路径/堆栈。
5. 用户销毁在归档组未返回 `INVALID_STATE`，或 HUMAN/ORCHESTRATOR 未被拒绝，或跨组 memberId 未返回 `NOT_FOUND`。
6. 用户销毁删除了 worktree（出现 `git:worktree:remove`/`fs:remove-dir`），或会话未转只读。
7. 有 `sessionId` 的 FAILED 被重试成功（产生双会话），或 GROUP_SHARED 不可用时成员状态被改写。
8. 重试失败后成员停在 `CREATING`，或 `failReason` 未回写。
9. 编排者重试成功后 `orchestratorMemberId` 未回写。
10. 全部已读标记了 human 自己发送的消息/其他成员未读，或 `markedCount` 未取 `upsertedCount`、重复调用非 0。
11. 归档组/只读工作区的全部已读被错误拒绝，或全部已读触发消息调度。
12. 未登录返回数据、越权可见他人组、只读工作区写入口未被拒绝。
13. 响应包含未显式断言的 GraphQL `errors`，或断言使用模糊匹配替代错误文案/字段值。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（禁止依赖前一用例创建的组/成员；需要时在 `beforeEach` 重新构造 F3/F4/F5）。
- **共享状态污染**：用户/控制器/工作组未按用例隔离，导致重跑/串行执行失败。
- **直写越界**：除 `goal`（历史缺失）、`agentConfig`（历史空对象）、成员 `state/sessionId/failReason`、组 `worktreeCleanupState`、`controllerworkspaces/controllers`（环境失效）外，直写业务字段视为越界。
- **命令时序不可判定**：fake controller 事件未记录 `acp:start/stop`、`git:worktree:add/remove`、`fs:remove-dir`，导致「销毁不删 worktree」「建组补偿」无法断言。
- **前置缺失**：`MONGODB_URI` 缺失时核心用例必须显式 skip 并标注，而不是静默通过。

### 5.3 执行纪律

- 先跑 `tests/api/src/agent-api/workgroup.test.ts`、`workgroup-optimization.test.ts`、`workgroup-worktree-modes.test.ts` 既有基线（同套服务），再跑本 spec；四者均须通过。
- 不与 `tests/e2e` 并行；不在同一 Mongo 库上并发跑多个测试进程。
- 失败时保留 `workgroups/workgroupmembers/workgroupmessages/workgroupmessagereads/sessions` 文档快照与 fake controller `events`，便于区分「读模型 / 补偿清理 / 状态机 / 已读计数」问题。

## 6. 与实现方案的映射

| 实现方案条目 | 本 spec 覆盖 |
|---|---|
| §3.1 契约三类型/三字段/三 mutation | API-WGFB1~29（全部） |
| §3.2 `service.ts` 读模型与归一 | API-WGFB1~5 |
| §3.2 建组补偿清理 | API-WGFB9~10 |
| §3.2 `destroyMemberForUser` | API-WGFB11~16 |
| §3.2 `retryMember` | API-WGFB17~23 |
| §3.2 `markAllMessagesReadForHuman` | API-WGFB24~27 |
| §3.2 长度常量与 MCP 描述 | API-WGFB6~8 |
| §3.2 resolver/schema/`resolvers/index.ts` | 全部 GraphQL 用例 |
| §3.4 鉴权/只读/可见性 | API-WGFB28~29 |

## 7. 相关文档

- 关联实现方案：[`20261213-feat-workgroup-ux-fallback.md`](20261213-feat-workgroup-ux-fallback.md)
- 关联技术提案：[`../proposals/20261213-feat-workgroup-ux-fallback.md`](../proposals/20261213-feat-workgroup-ux-fallback.md)
- 关联 PRD：[`../../product/draft/20261213-workgroup-ux-fallback.md`](../../product/draft/20261213-workgroup-ux-fallback.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
