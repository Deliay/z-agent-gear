---
description: 工作流图形画布重塑的独立 API 集成测试 spec——在后端零改动前提下，验证画布消费的既有契约面与新增消费维度（按节点 Harness 逐类型 acpServerOptions 查询、缓存去重、跨用户隔离、探测失败降级、实例快照字段完整性），含范围、环境、数据准备、API-GC1~GC7 用例清单与逐字断言、失败判定与执行证据
type: Permanent
---

# 工作流图形画布排版与节点卡片视觉重塑 - API 集成测试 Spec

**功能名称**: 工作流图形画布（图形视图）排版与节点卡片视觉重塑
**关联 PRD**: [`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)（v1.1）
**关联技术方案**: [`docs/engineering/proposals/20261211-feat-workflow-graph-canvas-redesign.md`](../proposals/20261211-feat-workflow-graph-canvas-redesign.md)
**关联实现计划**: [`docs/engineering/plan/20261211-feat-workflow-graph-canvas-redesign.md`](./20261211-feat-workflow-graph-canvas-redesign.md)
**Spec 版本**: v1.0
**创建日期**: 2026-12-11
**作者**: ZeroAsh Agent（工作流产出）
**feat-branch**: `feature/20261211-workflow-graph-canvas-redesign`
**领域模型影响**: 无（纯测试规格；被测字段与状态机见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`，本次均未变更）

> 本 spec 是独立可执行交付物：实现完成后按本文档在 `tests/api/src/agent-api/workflow-graph-canvas.test.ts` 落地全部用例。
> **本 spec 的特殊性**：本次后端零代码改动（提案 §3.1、实现计划 §3.2）。因此本 spec 不是「新功能验收」，而是**画布消费面的可执行回归契约**：锁定图形视图依赖的既有 GraphQL 字段、`acpServerOptions` 的「逐 Harness 查询」新消费维度、缓存去重与权限边界，防止后续重构在无感知中破坏画布。
> 契约口径以 `contracts/workflow.graphql`、`contracts/agent-session.graphql` 与实现计划 §8.1 代码事实为准；错误文案**逐字**断言。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 | 对应画布能力 |
|---|---|---|---|
| 多 Harness 模型名解析 | GraphQL `acpServerOptions(controllerId, acpServerType)`（逐类型调用） | API-GC1、API-GC3 | 功能点 10：每个节点按自身 `agentConfig.acpServerType` 展示模型名 |
| 查询去重与缓存 | 同一 `(controllerId, acpServerType)` 重复查询；Redis `acp:options:*` | API-GC2 | 功能点 10 + 提案 D-06：请求数 = 去重 Harness 数 |
| 鉴权与归属 | `acpServerOptions` 未认证 / 跨用户控制器 | API-GC4、API-GC5 | 提案 §3.4：不扩大数据可见范围 |
| 探测失败降级 | fake controller 返回 `success:false` | API-GC6 | 功能点 10：失败回退原始 `modelId`，其他节点不受影响 |
| 实例快照契约面 | GraphQL `workflowInstance(id)` 的画布消费字段 | API-GC7 | 功能点 1–9：stage/status/session/agentConfig/dependsOn/PR/黑板/提示词/待处理会话 |
| 既有能力回归引用 | `T-PR4`、`T-CR11`、`A19` | —（引用，不重复实现） | PR/检查项投影、人类节点裁决语义 |

### 1.2 不在本 spec 范围

- **所有视觉/几何/交互断言**（节点零重叠、连线不穿卡、阶段带层级、暗色对比度、点击唯一性、抽屉聚焦、`+N` 可达）——由实现计划 §5.2/§5.3 的 L2-a/L2-b 覆盖。
- 布局算法、视图模型、模型名显示映射的前端纯函数行为——L2-a 单测覆盖。
- `acpServerOptions` 的探测协议细节（`acp:probe-options` 载荷、controller-api 内部缓存写入时机、agent-gear 空实例拉起）——由 `controller-api` 单测与 `session-capabilities.test.ts` 既有用例覆盖；本 spec 只断言到 GraphQL 返回值、fake 侧探测次数与 Redis 键状态。
- 新增 GraphQL 字段/批量查询/契约变更——本次明确不做（提案 §3.1）。
- 工作流状态机推进的完整矩阵（重试、返工、接续、归档）——既有 `workflow.test.ts` 覆盖，本次不重复。
- 前端 UI 异常态（加载/空/错误）——L2-b 覆盖。

### 1.3 零变更声明

本 spec 预期**不产生任何后端源码改动**。若实现期发现必须修改 `servers/agent-api/**`、`servers/controller-api/**`、`servers/agent-controller/**` 才能让用例通过，视为**超出技术方案边界**：停止实现，回到技术方案评审（实现计划 §3.1 红线）。本 spec 的通过标准是「在未改后端的前提下全绿」。

## 2. 环境

### 2.1 编排与执行

> 仅允许使用 Aspire 编排（`tests/api/AGENTS.md`），禁止直接使用 Docker 命令。

```bash
# 1) 启动并等待就绪（项目根目录）
aspire start
aspire wait admin-api agent-api
aspire wait controller-api

# 2) 查看 endpoint（端口以实际输出为准）
aspire describe agent-api
aspire describe controller-api

# 3) 执行本 spec
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/workflow-graph-canvas.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 用途 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`acpServerOptions` / `workflowInstance` / 工作流实例化） |
| `CONTROLLER_API_URL` | 必需 | fake controller 通过 Socket.IO 注册并应答能力/探测命令 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户（缺失时整套显式失败，不静默 skip） |
| `REDIS_URL` | **缓存用例必需** | API-GC2 断言 `acp:options:{controllerId}:{type}` 存在、TTL 在 (0,300]；API-GC6 断言失败缓存 TTL ≤60。缺省时仅跳过 Redis 断言并在用例标题标注 `[NO-REDIS]`，GraphQL 断言仍必须执行 |
| `MONGODB_URI` | 不需要 | 本 spec 不做 DB 直查；契约面全部经 GraphQL 断言 |
| `EVENT_CALLBACK_TOKEN` / `GITHUB_*` | 不需要 | 不触发 PR 回调；PR/检查项投影引用既有用例 |
| `ACP_PROVIDERS_SYNC_ENABLED` | 不需要 | 与 Harness 选项探测无关 |
| `HARNESS_ENABLED` / `CLOUD_*` | 不需要 | 不涉及云电脑 |

**无新增运行时开关**；不使用 `SKIP_*` 隐式跳过（缺失必需变量必须显式失败）。

### 2.3 测试文件与超时

- 新建：`tests/api/src/agent-api/workflow-graph-canvas.test.ts`。
- 复用 `createFrontUser`（`src/support/front-users.ts`）。
- 自带最小夹具 helper（参考 `workflow.test.ts:255-360` 的 `registerFakeController` / `refreshCapabilities` / `createWorkspace` / 模板与实例化 helper）；不修改既有测试文件。
- 探测相关用例显式 `30_000` 超时；其余沿用 `vitest.config.ts` 的 15s。**禁止**固定 `sleep(500)` 作为同步手段，统一用「轮询到条件成立 / fake 事件捕获」helper。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 用途 |
|---|---|---|---|
| F1 | 用户 A + fake 控制器（双 Harness） | `createFrontUser()` 取 token；`createControllerKey(type:'local')` 取 rawKey；Socket.IO `register`（`homeDir:'/home/fake'`、`version:'2.0.0'`）；`acp:check` 应答 `[{type:'opencode',available:true,version:'1.0.0'},{type:'claude_code',available:true,version:'1.0.0'}]`；30s 心跳保活 | API-GC1/GC2/GC3/GC6 |
| F2 | 探测应答器（按类型分支） | `client.on('acp:probe-options', ({requestId, serverType}) => ...)`：`opencode` → `modes:[{id:'code',name:'Code',description:'编码模式'},{id:'ask',name:'Ask'}]`、`availableModels:[{id:'gpt-5',name:'GPT-5',provider:'openai'}]`、`currentModeId:'code'`、`currentModelId:'gpt-5'`；`claude_code` → `modes:[{id:'plan',name:'Plan'}]`、`availableModels:[{id:'claude-sonnet-4',name:'Claude Sonnet 4',provider:'anthropic'}]`、`currentModeId:'plan'`、`currentModelId:'claude-sonnet-4'`；同时把 `{requestId, serverType, at}` 推入 `probeEvents[]` | API-GC1/GC2/GC3 |
| F3 | 失败应答器 | 同一 fake，`acp:probe-options` 返回 `{success:false,error:'auth required'}`；或按 `serverType` 返回失败，另一类型成功 | API-GC6、API-GC3 隔离 |
| F4 | 用户 B + 控制器 B | 独立 `createFrontUser()` + 独立 `createControllerKey` + fake register；用户 A 用 B 的 controllerId 查询 | API-GC5 |
| F5 | 工作流实例（图形画布典型结构） | 模板三节点：`HUMAN(input, 阶段一)` → `AI(exec, 阶段一)` → `HUMAN(review, 阶段二)`；`configureWorkflow` 为 `exec` 配 `agentConfig:{acpServerType:'opencode', modeId:'code', modelId:'gpt-5', initNewWorktree:false}`；`instantiateWorkflow` 到 F1 的 workspace | API-GC7 |
| F6 | 双 Harness 实例（可选，API-GC7 变体） | 四节点模板含两个 AI 节点，分别配 `opencode` 与 `claude_code`；断言每个节点 `agentConfig.acpServerType` 独立保留 | API-GC7 变体 / 多 Harness 数据面 |
| F7 | Redis 客户端 | `new Redis(REDIS_URL, { enableOfflineQueue:false, retryStrategy:()=>null })`，用于 `get/ttl`；测试结束 `quit()` | API-GC2/GC6 |

> 通用约定：每个用例独立创建用户/控制器（或使用唯一 tag），禁止依赖执行顺序；fake 控制器在 `afterAll`/`afterEach` 断开，避免心跳泄漏。

## 4. 用例清单与断言

> **断言口径**：GraphQL 错误码/文案**逐字**；字段类型/可空性严格；探测次数以 fake 捕获的 `probeEvents` 为准；缓存以 Redis 键值/TTL 为准。所有「期望无错误」的请求必须先断言 `body.errors === undefined`。
> **错误掩码口径（实现期核准）**：`acpServerOptions` 查询 resolver 未包裹 `GraphQLError`，Yoga 把 plain Error 掩码为 `Unexpected error.`，业务文案位于 `extensions.originalError.message`；`refreshAcpServerOptions` mutation 逐字返回业务文案。因此归属用例同时覆盖「查询面结构一致 + 原始文案 + mutation 面逐字」三段断言（API-GC5）。

### 4.1 多 Harness 与缓存（API-GC1~GC3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GC1 | 同一控制器双 Harness 逐类型查询各自模型 | ① F1 注册双 Harness，`refreshAcpCapabilities` 返回含 `opencode`、`claude_code`；② 挂 F2 应答器；③ 查询 `acpServerOptions(controllerId, 'opencode')`；④ 查询 `acpServerOptions(controllerId, 'claude_code')` | ③无 errors；`modes` 逐字 `[{id:'code',name:'Code',description:'编码模式'},{id:'ask',name:'Ask',description:null}]`；`models` 逐字 `[{id:'gpt-5',name:'GPT-5',provider:'openai'}]`；`currentModeId='code'`、`currentModelId='gpt-5'`、`probedAt` 非空；④无 errors；`models` 为 `claude-sonnet-4` 且 `provider='anthropic'`；`probeEvents` 的 `serverType` 序列恰好 `['opencode','claude_code']`（各 1 次，无重复） |
| API-GC2 | 同参数重复查询命中缓存、不重复探测 | ① 全新 F1 + F2；② 查询 `opencode` 记录 `probedAt1/models1`；③ 立即再次查询 `opencode` 记录 `probedAt2/models2`；④ Redis 直查 key | ③无 errors；`models2` 与 `models1` 深等；`probedAt2 === probedAt1`；`probeEvents` 总数仍为 1；④`GET acp:options:{controllerId}:opencode` 存在，`TTL ∈ (0,300]`，JSON 含 `modes/models/currentModeId/currentModelId/probedAt` 五字段 |
| API-GC3 | 跨 Harness 隔离（一个失败不影响另一个） | ① F1 + F3（`claude_code` 失败、`opencode` 成功）；② 查询 `opencode`；③ 查询 `claude_code`；④ 再查 `opencode` | ②成功且模型为 `gpt-5`；③无 errors、`models=[]`、`probedAt=null`（失败降级，不抛错）；④仍成功且模型不变；`probeEvents` 中两类型各 1 次，互不覆盖缓存 |

### 4.2 鉴权与归属（API-GC4~GC5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GC4 | 未认证查询 | 不带 `Authorization` 调 `acpServerOptions` | HTTP 200；`errors[0].message` 逐字 `Not authenticated`；无 `data.acpServerOptions` 数据泄露；fake `probeEvents` 不增加 |
| API-GC5 | 跨用户控制器与不存在控制器 | ① F4：用户 B 的 controllerId，用户 A 查询；② 用户 A 查询不存在 id（如 24 位随机 hex）；③ 用户 A 查询自己 F1 控制器作为对照 | ①②`data=null`，`errors[0].message` 一致（Yoga 对查询未包裹的 plain Error 掩码为 `Unexpected error.`），`errors[0].extensions.originalError.message` 逐字 `Controller not found`（`actorFilter` 归属过滤与不存在同码，不泄露存在性）；同参数经 `refreshAcpServerOptions` mutation 断言 `errors[0].message` 逐字 `Controller not found`；`probeEvents` 不增加；③成功（证明 token/控制器有效，排除假阴性） |

### 4.3 探测失败降级（API-GC6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GC6 | 探测失败返回空选项且短缓存 | ① 全新 F1 + F3（该类型固定失败）；② 查询该类型；③ 10s 内再次查询；④ Redis 直查 | ②无 errors；`modes=[]`、`models=[]`、`currentModeId=null`、`currentModelId=null`、`probedAt=null`（与 `EMPTY_OPTIONS` 逐字一致）；`probeEvents` =1；③`probedAt` 仍 null、`probeEvents` 仍 1（失败结果 60s 短缓存，不反复探测）；④key 存在且 `TTL ∈ (0,60]`；前端据此回退 `modelId`，不阻塞画布渲染 |

### 4.4 实例快照契约面（API-GC7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GC7 | 画布消费字段完整、可重复轮询 | ① F5 创建并实例化三节点实例；② 查询完整 `workflowInstance(id)`（字段清单见 §5.1）；③ 立即重复查询一次 | ②无 errors；`nodes.length=3`；每个节点：`stage` 非空字符串、`status` ∈ `{INITIALIZING,READY,RUNNING,DONE,REJECT,REWORK,FAILED,RETRY_FAILED}`、`dependsOn` 为字符串数组且每个 id 存在于 `nodes`、`sessionId` 为 null 或字符串、HUMAN 的 `agentConfig` 为 null、AI 的 `agentConfig.acpServerType/modelId/initNewWorktree` 存在且 `acpServerType='opencode'`；`blackboard`/`additionalPrompts`/`pullRequestLinks`/`pendingInteractionSessionIds` 均为数组（允许空）；`pendingInteractionSessionIds` 无重复且每个值若存在必属于某个节点 `sessionId`；`unavailableReason=null`（fake 在线）；③两次查询的节点 id/status/stage/agentConfig 深等（轮询幂等，无字段漂移） |

### 4.5 回归引用（不新增用例）

| 引用 | 已有用例 | 本次关注 |
|---|---|---|
| PR 关联与检查项投影 | `workflow-pr-callback.test.ts` `T-PR4`；`workflow-check-runs.test.ts` `T-CR11` | `pullRequestLinks` 的 `prUrl/checkRunUrl/lastSyncedCommitSha/lastSyncAt/lastSyncError` 口径不变；画布单源渲染依赖该投影 |
| 人类节点裁决语义 | `workflow.test.ts` `A19`；`workflow-pr-callback.test.ts` `T-PR7/T-PR8` | `completeHumanNode` 入黑板、`rejectNode` 打回上游/返工语义不变；画布仅移动输入位置 |
| 单 Harness 选项缓存 | `workflow.test.ts` `A20`；`session-capabilities.test.ts` `T-AC8/T-AC9` | 本次逐 Harness 查询是既有能力的多类型调用，不得改变缓存/刷新语义 |

## 5. 附录：查询与夹具字段清单

### 5.1 `WORKFLOW_INSTANCE` 查询（API-GC7 逐字使用）

```graphql
query GraphCanvasWorkflowInstance($id: ID!) {
  workflowInstance(id: $id) {
    id
    controllerId
    workspaceId
    name
    unavailableReason
    nodes {
      id
      nodeKey
      type
      name
      status
      stage
      sessionId
      dependsOn
      agentConfig {
        acpServerType
        modeId
        modelId
        initNewWorktree
      }
      startedAt
      reworkCount
      rejectInfo { reason fromNodeId at }
      failInfo { reason source at }
    }
    blackboard { key value updatedAt }
    blackboardTrash { key value updatedAt }
    additionalPrompts { key value }
    pullRequestLinks {
      pullRequestId
      prUrl
      nodeId
      nodeName
      registeredAt
      checkRunUrl
      lastSyncedCommitSha
      lastSyncAt
      lastSyncError
    }
    pendingInteractionSessionIds
    createdAt
    updatedAt
  }
}
```

### 5.2 `ACP_SERVER_OPTIONS` 查询（API-GC1~GC6 逐字使用）

```graphql
query GraphCanvasAcpServerOptions($controllerId: ID!, $acpServerType: AcpServerType!) {
  acpServerOptions(controllerId: $controllerId, acpServerType: $acpServerType) {
    modes { id name description }
    models { id name provider }
    currentModeId
    currentModelId
    probedAt
  }
}
```

### 5.3 fake controller 探测应答载荷（逐字）

```ts
// opencode
{
  requestId, serverType: 'opencode', success: true,
  modes: [{ id: 'code', name: 'Code', description: '编码模式' }, { id: 'ask', name: 'Ask' }],
  availableModels: [{ id: 'gpt-5', name: 'GPT-5', provider: 'openai' }],
  currentModeId: 'code', currentModelId: 'gpt-5',
}
// claude_code
{
  requestId, serverType: 'claude_code', success: true,
  modes: [{ id: 'plan', name: 'Plan' }],
  availableModels: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' }],
  currentModeId: 'plan', currentModelId: 'claude-sonnet-4',
}
// 失败
{ requestId, serverType, success: false, error: 'auth required' }
```

> `description` 缺省时 GraphQL 返回 `null`（服务端归一化），API-GC1 已逐字覆盖。

## 6. 失败判定

满足任一条即判失败，禁止「重跑至绿」掩盖：

1. 期望无错误的 GraphQL 响应出现 `errors`；或错误 `message` 与本文档逐字不一致（`Not authenticated` / `Controller not found`）。
2. HTTP 状态非 200；或响应体非合法 JSON。
3. 探测次数与预期不符（API-GC1 多/少探测、API-GC2 二次查询新增探测、API-GC6 失败缓存内重复探测）。
4. `probedAt` 在同一缓存窗口内发生变化，或 `models/modes` 深比较不等。
5. Redis key 缺失、TTL 越界（成功 >300 或 ≤0；失败 >60 或 ≤0），或 JSON 缺五字段。
6. 跨用户/不存在控制器返回任何数据，或两者错误结构不一致（必须统一 `Controller not found` 语义：查询面 `extensions.originalError.message` 与 mutation 面 `errors[0].message` 均逐字；不泄露存在性）。
7. API-GC7 任一画布消费字段缺失、类型不符、`dependsOn` 指向未知节点、`pendingInteractionSessionIds` 重复、`unavailableReason` 与在线 fake 矛盾。
8. 用例依赖执行顺序或共享状态导致单独运行失败；用例超时（探测类 >30s，其余 >15s）。
9. 为让用例通过而修改后端源码或契约（违反 §1.3 零变更声明）。
10. 缺少必需环境变量却静默跳过并以「通过」结案。

**稳定性要求**：
- 所有等待使用条件轮询（如「直到 `probeEvents.length === n` 或超时」），禁止固定 `sleep` 作为唯一同步。
- 探测/缓存类用例在本地连续运行 2 次均绿方可提交；CI 触达 `acp:options` 代码时要求连续 2 次全绿。
- 每个用例独立用户/控制器；共享 Redis 键必须带随机 controllerId，避免交叉污染。
- `REDIS_URL` 缺失时，Redis 断言标记 `[NO-REDIS]` 跳过，但 GraphQL/探测次数断言不得跳过。

## 7. 执行证据与 PR 记录

PR 描述或评论中附：

```text
pnpm --dir tests/api test src/agent-api/workflow-graph-canvas.test.ts
# ✓ API-GC1 多 Harness 逐类型查询（probe=2）
# ✓ API-GC2 同参数缓存去重（probe=1，TTL=3xx→实际 ≤300）
# ✓ API-GC3 跨 Harness 隔离（失败类型空选项，成功类型不受影响）
# ✓ API-GC4 未认证 Not authenticated
# ✓ API-GC5 跨用户 Controller not found
# ✓ API-GC6 失败降级 EMPTY_OPTIONS + 60s 短缓存
# ✓ API-GC7 实例快照字段完整、轮询幂等
```

同时记录：
- `git diff --stat -- servers/` 为空（零后端改动）；
- `git diff -- contracts/` 为空；
- 引用的既有回归 `T-PR4` / `T-CR11` / `A19` 在同一轮 `tests/api` 中通过。

## 8. 相关文档

- 实现计划：[`docs/engineering/plan/20261211-feat-workflow-graph-canvas-redesign.md`](./20261211-feat-workflow-graph-canvas-redesign.md)
- 技术方案：[`docs/engineering/proposals/20261211-feat-workflow-graph-canvas-redesign.md`](../proposals/20261211-feat-workflow-graph-canvas-redesign.md)
- PRD：[`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)
- API 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)
- 前端测试架构：[`docs/engineering/frontend-testing-architecture.md`](../frontend-testing-architecture.md)
- 契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)
- 既有参考用例：`tests/api/src/agent-api/workflow.test.ts`（A19/A20）、`tests/api/src/agent-api/session-capabilities.test.ts`（T-AC8/T-AC9）、`tests/api/src/agent-api/workflow-pr-callback.test.ts`（T-PR4）、`tests/api/src/agent-api/workflow-check-runs.test.ts`（T-CR11）
