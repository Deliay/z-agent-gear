---
description: 跨 Harness 会话接力（Portable Handoff，#726）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖五节交接包与策略/裁剪（API-HOF1~8）、拉起形态与 Mode-Model（API-HOF9~12）、注入回执与降级兜底（API-HOF13~17）、守卫矩阵（API-HOF18~23）、源只读/留痕/多级血缘与零回归（API-HOF24~28）
type: Permanent
---

# 跨 Harness 会话接力（Portable Handoff）- API 集成测试 Spec（spec-portable-handoff-api）

**功能名称**: 跨 Harness 会话接力（Portable Handoff，Issue #726）
**关联 PRD**: [[../../product/draft/20261209-portable-handoff.md]]
**关联实现计划**: [[20261209-feat-portable-handoff.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-portable-handoff`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`）

> 本 spec 是 [[20261209-feat-portable-handoff.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-handoff.test.ts` 落地全部用例（fake controller / 模型网关 mock / 数据夹具见 §2.3、§3）。
> 契约口径以 [[../proposals/20261209-feat-portable-handoff.md]] §3 与 `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 为准：错误码与文案**逐字**断言；`context.handoffPack` 与 `contextDelivery` 为 additive；交接包五节标题逐字断言（实现计划 D2）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 交接包装配（五节 / 策略 / 过滤 / 裁剪 / Git 摘要） | GraphQL `handoffSession` → agent-api `session-handoff-context` + `session-handoff`，捕获 `acp:start.context.handoffPack` | PRD 功能点 3 |
| 同工作区拉起与血缘 | `handoffSession` → `Session.createHandoff` → fake `acp:start` 回执 | PRD 功能点 4 |
| 注入形态与送达闭环 | fake `acp:start:result.contextDelivery`（system_prompt / first_message / failed / 缺失）→ 新会话消息 / `SessionQueuedPrompt` / 清理 | PRD 功能点 6 |
| 守卫矩阵与鉴权 | `handoffSession` 前置检查（归属 / 只读六场景 / 源就绪 / 编排会话 / 目标可用 / 入参） | PRD §4.2 / §3.5 |
| 源会话只读、留痕、多级血缘 | Mongo 断言 + `notice` 消息 + `handedOffFromSessionId` | PRD 功能点 4/5 |
| 既有回归面 | `session-fork-title-system-prompt` / `session-queue` / `session-compaction-notice` / `session-git-changes` 全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（入口显隐、弹窗字段、徽章回跳、折叠卡片布局）——由前端单测 `T-HOFW*` / browser `T-HOFWB*` 与 E2E `E2E-HOF1/2` 覆盖（实现计划 §5）。
- 交接包纯函数的逐分支细节（摘要 prompt、裁剪每步比例、工具输出摘要拼接）——由 `session-handoff-context.test.ts` / `model-summary-client.test.ts` 覆盖；本 spec 断言到 GraphQL 响应、`acp:start` 载荷、Mongo/Redis 为止。
- 真实模型网关 / 真实 Harness 的模型能力差异——`CLOUD_HOST_MODEL_BASE_URL` mock 忠实复现 OpenAI 兼容响应；真实环境验证列上线单冒烟（实现计划 §7.1）。
- bridge 内部 wire 级协议（`session/new` systemPrompt 注入字节流）——`packages/agent-controller` 单测 `T-HOFB1/B2` 覆盖。
- 反向接力、跨控制器/跨云电脑、交接包持久化（提案 §1.3 范围外）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/session-handoff.test.ts
```

### 2.2 环境变量

| 变量 | 必填 | 用途 |
|---|---|---|
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `MONGODB_URI` / `REDIS_URL` | 是 | 与既有 tests/api 一致 |
| `CLOUD_HOST_MODEL_BASE_URL` | 否 | 指向测试内本地模型网关 mock（`http://127.0.0.1:<port>`）；缺失时 API-HOF7 的模型成功/402 分支 `skipIf`，仅跑降级断言 |
| `HANDOFF_SUMMARY_MODEL` | 否 | 置为 mock 模型名时断言首选项命中；缺失时断言回退到会话 `currentModelId` |

### 2.3 测试基建

| 能力 | 落点 | 说明 |
|---|---|---|
| 前台用户 / 控制器 | `support/front-users.ts` `createFrontUser` + `session-experience-support.ts` `createFreshController` | 独立用户/租户隔离 |
| fake controller | `session-experience-support.ts` `FakeController`（扩展） | 注册 `acp:start` / `acp:stop` / `git:status` / `git:worktree:*`；记录 `received`；可配置 `startDelayMs` / `silentStart`（不应答） |
| 交接启动 helper | `session-experience-support.ts` 新增 `waitForHandoffStart` / `ackHandoffStart` | 等待 `acp:start` 且 `data.context.handoffPack` 存在；按 `contextDelivery` 回执 |
| Git 状态 | 复用 `session-git-changes.test.ts` 的 `git:status` 增强回执样板 | `isGitRepo/currentBranch/baseBranch/ahead/behind/staged/unstaged/untracked` |
| 模型网关 | 测试内 `http.createServer`（仿 `session-git-changes.test.ts` modelMock :352-385） | `success` / `402` / `500` / 超时四态；断言 `billingapikeys` 活跃 Key 归零 |
| 直接写库夹具 | `mongoose.connection` | 插入 `acpmessages`（含 `reverted` / `subagentId` / `tool_call`）、`sessionplans`、`compaction` 快照 |

## 3. 数据准备

每个用例组使用独立用户与控制器；源会话通过 `createStartedSession`（fake 回执 `acp:start:result`）创建，确保 `status=idling`。

| 夹具 | 构造 | 用途 |
|---|---|---|
| `sourceWorktree` | `createSession` + `existingWorktreePath`（fake `git:worktree:*`）→ `worktreePath` 非空、`worktreeBranch=null` | 工作区形态：Worktree |
| `sourcePlain` | `createSession`（无 worktree）→ `cwd=workspacePath`、`worktreePath=null` | 工作区形态：非 Worktree |
| `sourceRich` | 在 `sourceWorktree` 上写 3 个 `SessionPlan`（取前 2）、12 条 `AcpMessage`（含 6 轮 user/output、1 条 `reverted:true`、1 条 `subagentId:'sub-1'`、1 条超大 `tool_result`）、1 条 `type:'compaction'` 且 `status:'completed'` 摘要 | 装配/过滤/裁剪 |
| `sourceLarge` | 写入超大消息/计划/Git 清单，使自然长度 > 24,000 字符 | 预算裁剪 |
| `sourceReadOnly*` | 直接构造六种只读场景（workspace/controller/cloud host/workgroup member destroyed/failed/archived） | 守卫 |
| `sourceWorkflow` / `sourceWorkgroup` | 写 `workflowInstanceId`+`workflowNodeId` / `workgroupInstanceId`+`workgroupMemberId` | 编排会话拒绝 |
| `otherUser` | 第二用户 token | 越权隔离 |

统一 GraphQL 操作（节选）：

```graphql
mutation Handoff($input: HandoffSessionInput!) {
  handoffSession(input: $input) {
    session {
      id title status controllerId acpServerType cwd worktreePath worktreeBranch
      handedOffFromSessionId forkedFromSessionId
      workflowInstanceId workflowNodeId workgroupInstanceId
    }
  }
}
```

## 4. 用例清单与断言

> 断言中的「载荷」指 fake controller 捕获的 `acp:start` 数据；「新会话」指 `handoffSession.session`；「包」指 `载荷.context.handoffPack`。默认输入：`strategy=HYBRID`、`recentTurnsCount=6`、`includeGitDiff=true`、`customNote='请接手完成重构'`。

### 4.1 交接包装配（API-HOF1~8）

| ID | 场景 | 数据/前置 | 断言 | 失败判定 |
|---|---|---|---|---|
| API-HOF1 | 五节完整性 | `sourceRich` + 默认输入 | 包含且仅含五个一级标题（逐字）：`## 1. 交接说明与任务目标` / `## 2. 当前执行计划` / `## 3. 历史对话摘要` / `## 4. 最近关键对话` / `## 5. Git 状态与变更摘要`；第 1 节含 `customNote` 与源标题；第 2 节含计划条目 | 标题缺失/顺序错误/自定义备注或标题缺失 → 失败 |
| API-HOF2 | `SUMMARY` 策略 | `sourceRich` + `strategy=SUMMARY` | 含第 3 节、不含第 4 节；复用 `compaction` 摘要文本；若模型网关不可用则出现确定性关键轮次摘要（不报错） | 出现第 4 节 / 无摘要 / 抛错 → 失败 |
| API-HOF3 | `RECENT_TURNS` 策略 | `sourceRich` + `strategy=RECENT_TURNS` | 含第 4 节、不含第 3 节；**不产生模型网关调用**（mock 计数为 0；`billingapikeys` 无新增） | 出现第 3 节 / 模型被调用 → 失败 |
| API-HOF4 | 消息过滤与最近轮次 | `sourceRich` + `recentTurnsCount=3` | 第 4 节只含最近 3 轮；`reverted:true` 文本不出现；`subagentId:'sub-1'` 文本不出现；超大 `tool_result` 只保留「工具名 + 路径」摘要且单条 ≤2,000 字符；用户意图与回复首段保留 | 出现废弃/子会话文本、超长工具原文、轮次数不符 → 失败 |
| API-HOF5 | Compaction 复用 | `sourceRich` + 网关不可用 | 第 3 节包含 `compaction` 摘要原文；其后增量消息出现「关键轮次」确定性摘要；无模型调用抛错 | 未复用 Compaction / 交接失败 → 失败 |
| API-HOF6 | 24,000 预算与裁剪顺序 | `sourceLarge` + `recentTurnsCount=20` | `pack.length ≤ 24_000`（字符）；按 D3 顺序：Git 清单 50→20→整节移除 → 第 3 节尾部 60% → 第 4 节从最旧轮次移除且**至少保留最近 1 轮** → 第 2 节前 10 条 → 第 1 节硬截断；包尾含「（内容已按长度裁剪）」；响应成功无错误 | 超预算 / 顺序错误 / 保底轮次被删 / 抛错 → 失败 |
| API-HOF7 | 摘要模型回退链 + Key 即用即销 + 402 降级 | 需 `CLOUD_HOST_MODEL_BASE_URL` mock | ① mock 成功 → 第 3 节含 mock 摘要；`billingapikeys` 该 session 活跃 Key 数 0；② mock 402 → 交接仍成功，第 3 节降级关键轮次提取，**不抛 `INSUFFICIENT_BALANCE`**，活跃 Key 0；③ mock 500/超时 → 同样降级，活跃 Key 0；④ `HANDOFF_SUMMARY_MODEL` 命中时 mock 收到该 model，否则回退 `Session.currentModelId` → `availableModels[0]` | 交接失败 / 抛余额错误 / Key 残留 / 回退链错误 → 失败 |
| API-HOF8 | Git 摘要与跳过 | `git:status` 回执含 `currentBranch=feat/x`、`ahead=2`、`behind=1`、staged/unstaged/untracked 各含 `additions/deletions` | 第 5 节含分支、ahead/behind、三组文件与 `+/-` 计数；`includeGitDiff=false` → 无第 5 节；`isGitRepo=false` 或 `git:status` 超时 → 无第 5 节且交接成功 | 字段不符 / 非 Git 抛错 → 失败 |

### 4.2 拉起形态与 Mode/Model（API-HOF9~12）

| ID | 场景 | 数据/前置 | 断言 | 失败判定 |
|---|---|---|---|---|
| API-HOF9 | Mode/Model 缺省 | 源 `currentModeId='mode-a'`、`currentModelId='model-a'`；目标 Harness 同源 / 跨源 / 显式传值三组 | 同 Harness 缺省 → 载荷 `modeId='mode-a'`、`modelId='model-a'`；跨 Harness 缺省 → 载荷**无** `modeId/modelId`；显式 `targetModeId/targetModelId` → 逐字透传 | 跨 Harness 透传异构 ID / 显式值被覆盖 → 失败 |
| API-HOF10 | Worktree 形态保真 | `sourceWorktree` | 新会话 `worktreePath===源 worktreePath`、`cwd===源 worktreePath`、**`worktreeBranch===null`**；载荷 `cwd` 为新工作区路径；`acp:start` **不含** `systemPrompt`（不透传源人格） | `worktreeBranch` 非空 / `existingWorktreePath` 被填成 cwd / 透传源 systemPrompt → 失败 |
| API-HOF11 | 非 Worktree 形态保真 | `sourcePlain`（`cwd` 为工作区子目录） | 新会话 `cwd===源 cwd`、**`worktreePath===null`**、`worktreeBranch===null`；载荷 `cwd===源 cwd` | 新会话被误标 `worktreePath` / cwd 退化为 workspace.path → 失败 |
| API-HOF12 | MCP 重签发 / 打标不继承 / 标题 | 普通源会话（无 workflow/workgroup 打标）+ 源 endpoint 快照（fake MCP，含 `mcpServerIds`/`customMcpServers`） | 新会话 `handedOffFromSessionId===源 id`、标题 `接力自 <源标题>`（>200 截断）；`workflowInstanceId/workflowNodeId/workgroup*` 全 null；新会话 MCP endpoint token ≠ 源 token；源 endpoint 不变；`providersSync` 载荷与 create 同口径（开关开时存在） | 打标被复制 / 复用源 token / 血缘错误 / 标题错误 → 失败 |

### 4.3 注入回执与降级兜底（API-HOF13~17）

| ID | 场景 | 数据/前置 | 断言 | 失败判定 |
|---|---|---|---|---|
| API-HOF13 | `first_message` 成功 | fake 回执 `success:true, contextDelivery:'first_message'` | 新会话存在一条 `direction:'input'`、`type:'text'`、`metadata` 解析后 `handoffContext===true` 的 `AcpMessage`，`content` 含包文本；该消息 `_id` 小于后续输出消息；**controller 未收到该消息对应的二次 `acp:message` 转发**（仅桥内部发送）；`notice` 含 `contextDelivery=first_message` | 消息缺失/重复下发/字段标记缺失/notice 缺失 → 失败 |
| API-HOF14 | `success:true` 且 `contextDelivery` 为 `failed`/`null` → 队列补发 | 两组：fake 回执 `success:true, contextDelivery:'failed'`；fake 回执 `success:true`（旧 agent-gear，无 `contextDelivery` 字段，controller-api 写 null） | 交接成功返回；新会话 `SessionQueuedPrompt` 存在 1 条 `PENDING`，`content` 含包文本（或等价分段）；`notice` 含实际注入形态（`failed` 或 `null` 按 `failed` 口径）；无清理（Session 仍存在） | 交接报错 / 队列无记录 / 会话被清理 → 失败 |
| API-HOF15 | `failed`/`null` + 入队失败 | 预填 20 条 `PENDING` 占满队列；fake 回执 `success:true, contextDelivery:'failed'` | GraphQL error code `HANDOFF_CONTEXT_DELIVERY_FAILED`；新会话 Session/AcpMessage/SessionPlan/Queue 均无残留；MCP endpoint 已吊销；源会话不变 | 残留 / 错误码不符 / 源会话被写 → 失败 |
| API-HOF16 | 结果键缺失/启动超时 | fake `silentStart=true`（不应答）；controller-api 30s `registerPendingRequest` 超时后 `cleanupFailedSession` 并写 `success:false` 结果键（或写键失败，则 agent-api 35×1s 结果键缺失） | 两条子路径（`success:false` / 结果键缺失）均返回 `HANDOFF_TARGET_UNAVAILABLE`（**不得按 `failed` 走队列**）；新会话清理无残留；源会话不变 | 永久挂起 / 走队列兜底 / 残留 / 错误码不符 → 失败 |
| API-HOF17 | `acp:start:result success:false` | fake 回执 `success:false, error:'boom'` | `HANDOFF_TARGET_UNAVAILABLE`；清理无残留；`session:status removed`（或等价 removed 通知）被发出 | 残留 / 错误码不符 → 失败 |

### 4.4 守卫矩阵（API-HOF18~23）

| ID | 场景 | 数据/前置 | 断言 | 失败判定 |
|---|---|---|---|---|
| API-HOF18 | 归属隔离 | 用 `otherUser` token 对他人源会话调用 | GraphQL error `Session not found`（不泄露存在性）；无新会话 | 返回会话/其它文案 → 失败 |
| API-HOF19 | 只读六场景 | 参数化 `WORKSPACE_MISSING` / `CONTROLLER_MISSING` / `CLOUD_HOST_DESTROYED` / `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_MEMBER_FAILED` / `WORKGROUP_ARCHIVED` | 逐字 `session is ended`；**`WORKGROUP_MEMBER_FAILED` 不放行**；无新会话 | 任一放行/文案不符 → 失败 |
| API-HOF20 | 源上下文未就绪 | 源 `status=creating` / `connecting`；或 `worktreePath=null ∧ cwd=null` | `HANDOFF_SOURCE_UNAVAILABLE` | 放行/错误码不符 → 失败 |
| API-HOF21 | 编排会话拒绝 | `sourceWorkflow` / `sourceWorkgroup` 直接 API 调用 | `HANDOFF_SOURCE_UNSUPPORTED`；无新会话/无 `acp:start` | 放行 → 失败 |
| API-HOF22 | 目标 Harness 不可用 | 控制器 `acpCapabilities.available=false`；云会话 `CloudHost.status!=RUNNING` 或目标不在 `harnessTypes`（含容器运行期补装缺失） | `HANDOFF_TARGET_UNAVAILABLE`；无新会话/无 `acp:start` | 放行/错误码不符 → 失败 |
| API-HOF23 | 入参边界 | `recentTurnsCount=0` / `21`；`customNote` 2,001 字符；非法 `targetAcpServerType`（枚举字面量） | 数值/备注越界 → `BAD_USER_INPUT`（文案与表单一致）；非法枚举在 GraphQL 校验层拒绝（`GRAPHQL_VALIDATION_FAILED`，不进入 resolver）；均无新会话 | 放行/500 → 失败 |

### 4.5 源只读 / 留痕 / 多级血缘 / 零回归（API-HOF24~28）

| ID | 场景 | 数据/前置 | 断言 | 失败判定 |
|---|---|---|---|---|
| API-HOF24 | 源会话零写入 | 成功交接 + `failed` + 超时三组 | 源 Session 文档（`status/title/updatedAt/工作区/血缘/打标`）逐字段不变；源 `acpmessages`/`sessionplans` 计数与内容不变；无新增源侧队列/endpoint | 任一源字段/集合变化 → 失败 |
| API-HOF25 | 留痕 notice 与标题 | 成功交接（三种 `contextDelivery`） | 新会话存在 `type:'notice'`、`metadata.severity='info'` 的消息，content 含「接力自 <源标题>」、策略与实际注入形态；标题 ≤200 | notice 缺失/字段不符 → 失败 |
| API-HOF26 | 多级接力 A→B→C | A 交接 B（目标类型 X），B 再交接 C（目标类型 Y） | B.handedOffFromSessionId=A、C.handedOffFromSessionId=B；A 仍只读不变；三级标题逐级「接力自 …」 | 血缘串链/覆盖 → 失败 |
| API-HOF27 | `system_prompt` 成功路径 | fake 回执 `contextDelivery:'system_prompt'` | 交接成功；新会话无 `metadata.handoffContext` 输入消息；`notice` 含 `system_prompt`；源 systemPrompt 未出现在 `acp:start` 载荷 | 仍生成首条消息 / 透传源 systemPrompt → 失败 |
| API-HOF28 | 既有能力零回归 | 同一套服务 | `session-fork-title-system-prompt.test.ts`、`session-queue.test.ts`、`session-compaction-notice.test.ts`、`session-git-changes.test.ts` 全绿；`createSession` 载荷/行为不变（无 `context` 键）；`acp:start:result` 非交接启动无 `contextDelivery` | 任一回归失败 → 失败 |

## 5. 失败判定与红线

### 5.1 全局失败判定

- **GraphQL 必须成功**的用例（API-HOF1~14、24~28）：`errors` 必须为 `undefined`；出现任何 error 即失败。
- **GraphQL 必须失败**的用例（API-HOF15~23）：断言 `errors[0].extensions.code` 与 `message` **逐字**匹配；不得出现 `internal error` 遮蔽业务码。
- **阈值断言**：包长度 ≤24,000 字符；单条消息 ≤2,000；Git 清单截断 50→20；最近轮次 1..20；`customNote` ≤2,000；标题 ≤200。
- **时序断言**：正常路径结果键 `acp:start:{requestId}` 必须出现；**若 agent-api 轮询 35×1s 仍缺失，或结果键 `success:false` → `HANDOFF_TARGET_UNAVAILABLE` + 原子清理**；**结果键 `success:true` 且 `contextDelivery` 为 `null`/`'failed'` → 队列兜底**（两种场景不得混用）。fake 延迟/不应答变体必须实际触发对应分支（不得假绿）。
- **数据断言**：失败清理后 `Session`/`AcpMessage`/`SessionPlan`/`SessionQueuedPrompt` 均无该 `sessionId` 残留；`billingapikeys` 该 session 活跃 Key 数为 0。

### 5.2 红线（命中即失败并阻断发版）

1. 源会话任何写入（含 `updatedAt` 变化、notice 写入源、源 endpoint 吊销）。
2. 新会话 `worktreeBranch` 非空（存在误删源共享 Worktree 风险）。
3. 跨 Harness 透传异构 `modeId/modelId`。
4. 交接包内容、`customNote`、模型 Key、MCP token 出现在日志（由既有脱敏守卫/人工抽查覆盖）。
5. 失败路径留下脏会话文档或活跃 `BillingApiKey`。
6. 已回滚（`reverted:true`）或子会话消息进入交接包。
7. 交接包超过 24,000 字符或裁剪顺序错误。
8. 降级首条消息双发（controller 收到二次转发）。

### 5.3 用例与测试编号映射

- 每个用例在 `tests/api/src/agent-api/session-handoff.test.ts` 内以 `it('API-HOFn: …')` 命名，与本文档编号一一对应。
- fake controller / mock 模型网关的辅助代码与断言口径见 §2.3；不得在用例内重复实现。
- 模型网关相关分支（API-HOF7）在无 `CLOUD_HOST_MODEL_BASE_URL` 时 `it.skipIf`，其余降级断言照常执行（确保 CI 无网关也可验证「不中断」）。

## 6. 执行与报告

```bash
# 单文件执行（推荐）
pnpm --dir tests/api test -- run src/agent-api/session-handoff.test.ts

# 全量 API 回归（串行，禁与 e2e 并行）
pnpm --dir tests/api test
```

- 失败输出必须保留 fake controller 捕获的 `acp:start` 载荷（脱敏后）、GraphQL 响应与相关 Mongo 文档快照，便于定位是装配、形态、回执还是清理问题。
- 时序类用例（API-HOF13/14/16）单跑 3 次确认非偶发；与全量套件同跑确认无共享状态污染。

## 7. 相关文档

- 关联实现计划：[[20261209-feat-portable-handoff.md]]（§3 精确文件改动、§5 测试矩阵、§7 上线单、§8 代码事实与裁决）
- 关联提案：[[../proposals/20261209-feat-portable-handoff.md]]（§3 契约、§5 机制、§9 测试维度）
- 关联 PRD：[[../../product/draft/20261209-portable-handoff.md]]（功能点 1~6、§3.5 异常与边界）
- 复用基线：`tests/api/src/agent-api/session-fork-title-system-prompt.test.ts`（同族 API 风格）、`session-git-changes.test.ts`（fake `git:status` + 模型网关 mock）、`session-queue.test.ts`（队列夹具）、`session-experience-support.ts`（FakeController）
