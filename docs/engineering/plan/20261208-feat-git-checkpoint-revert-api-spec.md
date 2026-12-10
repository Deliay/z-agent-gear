---
description: 轮次级 Git Checkpoint 与一键回滚（#721）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖快照捕获与落库含多副本幂等（API-CK1~5、CK26）、回滚影响预览（API-CK6~8）、守卫矩阵（API-CK9~12）、CODE_ONLY 回滚与撤销（API-CK13~16）、CODE_AND_CONVERSATION 与热重建零分裂含 externalSessionId 切换（API-CK17~21）、查询与 SSE（API-CK22~24）、回归（API-CK25）
type: Permanent
---

# 轮次级 Git Checkpoint 与一键回滚 - API 集成测试 Spec（spec-git-checkpoint-revert-api）

**功能名称**: 轮次级 Git Checkpoint 与一键回滚（Issue #721）
**关联 PRD**: [[../../product/draft/20261208-git-checkpoint-revert.md]]
**关联实现计划**: [[20261208-feat-git-checkpoint-revert.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-08
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261208-git-checkpoint-revert`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`、`30-控制器/00-上下文概览.md`）

> 本 spec 是 [[20261208-feat-git-checkpoint-revert.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-checkpoint.test.ts`（fake controller 扩展见实现计划 §3.5）落地全部用例。
> 契约口径以 [[../proposals/20261208-feat-git-checkpoint-revert.md]] §3 与 `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 为准（错误码、枚举取值与文案**逐字**断言；`git:checkpoint:preview` 下行载荷含 `commitSha`/`baseHeadSha`——PR #732 复审提醒 1）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 快照捕获与落库 | fake 发 `git:checkpoint:created` → controller-api Redis `session:checkpoint(created)` → agent-api 落库 `SessionCheckpoint` + 回写 `AcpMessage.checkpointId` → SSE `checkpoint:changed(created)` | 功能点 1（轮次级快照） |
| 回滚影响预览 | GraphQL `previewCheckpointRevert` → `git:checkpoint:preview` RPC（fake 应答）→ `CheckpointRevertPreview` | 功能点 2（影响预览） |
| 守卫矩阵 | GraphQL `revertSessionToCheckpoint` 前置检查（G1~G7） | 功能点 5（安全防护） |
| CODE_ONLY 回滚与撤销 | `revertSessionToCheckpoint(mode: CODE_ONLY)` → `git:checkpoint:revert` RPC + notice；`undoCheckpointRevert` → 二次还原 + `undoneAt` | 功能点 3（仅回滚代码） |
| CODE_AND_CONVERSATION 与热重建 | `revertSessionToCheckpoint(mode: CODE_AND_CONVERSATION)` → 还原 + `acp:rebuild` RPC + 上下文装配 + `reverted` 批量标记；失败兜底（回退 + 撤销标记 + `acp:resume`） | 功能点 4（回滚代码与对话）、零分裂 |
| 查询与鉴权 | `sessionCheckpoints` / `AcpMessage.checkpointId`/`reverted` + 归属/只读权限矩阵 + 会话删除级联 | 功能点 5、多租户隔离 |
| 实时推送 | SSE `checkpoint:changed` 四 event 形态 + Redis `session:checkpoint` 信封 | 功能点 2/4（免刷新入口、局部 patch） |
| 既有回归面 | `session.test.ts`（发送/排队补发）、`session-queue.test.ts`、`session-readonly.test.ts`、`worktree.test.ts`（`git:worktree:*`/`git:check`）全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（回滚入口显隐、弹窗模式切换、reverted 折叠、回填输入框、Toast 撤销）——由前端单测 `T-CKW*` / browser `T-CKWB*` 与 E2E `E2E-CK1/2` 覆盖（实现计划 §5）。
- `CheckpointHandler` 的 Git plumbing 内部行为（临时索引/trailer/五步还原细节）——`packages/agent-controller` 单测 `T-CKH*` 覆盖；本 spec 断言到 Socket.IO 事件载荷与 Mongo/Redis 为止。
- 上下文装配的文本拼装细节与 token 截断算法——单测 `T-CKS7/8` 覆盖；本 spec 仅断言 `acp:rebuild` 载荷的过滤口径（API-CK18）。
- `acp:rebuild` 的 `mcpServers` 为可选透传：agent-api 会话 MCP 均经 `mcpEndpoint` 代理注入，不持有直连 `mcpServers`；全量运行时配置断言以 `mcpEndpoint`/`providersSync`/`modeId`/`modelId`/`additionalDirectories`/`systemPrompt` 为准（实现期裁决 D20a）。
- 真实 Agent（opencode 等）的重建/恢复时延与行为（依赖 Harness 侧）；真实环境验证列上线单冒烟（实现计划 §7.1）。
- 快照 diff 内容浏览、跨会话快照共享、历史消息补快照（提案 §1.3 范围外）。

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
pnpm --dir tests/api test
# 或定位执行：vitest run src/agent-api/session-checkpoint.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`sessionCheckpoints` / `previewCheckpointRevert` / `revertSessionToCheckpoint` / `undoCheckpointRevert`） |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册与 `git:checkpoint:*`/`acp:rebuild`/`acp:message` 收发 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错，`front-users.ts:69-74`） |
| `MONGODB_URI` | **核心用例必需** | `sessioncheckpoints` / `acpmessages` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅纯 API 断言用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:checkpoint` 信封、`session:status`（断言不写 `ended`）、`session:revert-lock:*` 键断言（`watchRedis` 先例 `session-experience-support.ts:402-445`） |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED/计费依赖；无新增运行时开关（实现计划 D15） |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `acp:start`（定向下行） | `acp:start:result {requestId, sessionId, success:true, externalSessionId}`（对齐 `session.test.ts:1357-1390` auto-ack 样板） | 会话激活基线（全部用例） |
| `acp:message`（`direction=input` 下发） | —（捕获载荷） | 派发断言：载荷含 `checkpointTurnId`（逐字 = 该 input 消息平台 id，API-CK1/3） |
| `git:checkpoint:created`（测试驱动发射） | —（上报载荷 helper：canned `commitSha/treeSha/baseHeadSha/changedFilesCount/partial/skippedPaths/turnMessageId`） | 捕获落库断言（API-CK1~5） |
| `git:checkpoint:preview`（定向下行） | `git:checkpoint:preview:result`（canned `files`/三计数/`partial`/`skippedPaths`/`headAdvanced`/`commitsSince`；**应答前断言收到的载荷含 `treeSha`/`commitSha`/`baseHeadSha`**） | 预览断言（API-CK6~8） |
| `git:checkpoint:revert`（定向下行） | `git:checkpoint:revert:result`（成功：`preRevert: {turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial}` + `revertedFileCount`；**失败变体** `success:false`；载荷捕获断言 `skippedPaths` 透传与 **`skipPreRevert`**（正常回滚缺省/兜底与 undo 为 `true`）） | 回滚/撤销/兜底断言（API-CK13~20） |
| `git:checkpoint:prune`（定向下行） | `git:checkpoint:prune:result {prunedCount}`；载荷捕获断言 `keep`/`preserveTurnSeqs` | 级联清理断言（API-CK5） |
| `acp:rebuild`（定向下行） | `acp:rebuild:result {requestId, success:true, acpSessionId}`；**失败变体** `success:false`；**不应答变体**（超时）；载荷捕获断言 **全量运行时配置**（`serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync`）与 `context`（`systemPrompt` = 原 `systemPrompt` + 回滚上下文**拼接**（原在前）、`prependBlocks`） | 热重建断言（API-CK17~21） |
| `acp:resume`（兜底下行） | `acp:resume:result` 成功/失败/不应答变体 | 零分裂兜底两分支（API-CK19/20） |
| `git:check`（G4 判定 RPC） | `git:check:result` 带 `topLevel`（canned per-path map） | 共享仓库判定（API-CK10） |
| （`startDelayMs` 延迟变体） | 任意应答延迟 N ms | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`session.test.ts:196-212`；`git:*` 应答模式 `client.on('git:X', req => client.emit('git:X:result', {requestId: req.requestId, ...}))` 先例，`worktree.test.ts:82-111`）；断言以 fake 捕获的事件载荷 + Mongo 文档为准，GraphQL/SSE 回读为辅。崩溃/断点模拟用例（API-CK14）不经 fake 发射还原失败，直接以 `success:false` 回执变体构造。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake controller | `createFrontUser`（`support/front-users.ts:117-150`）→ 注册 fake controller（捕获事件）→ `createSession`（auto-ack `acp:start`，`worktreePath` 为空/非空两形态） | 每用例独立（防状态互污） |
| F2 | 快照构造器 | helper：`makeCheckpoint(turnSeq, overrides?)`（canned sha/计数）、`reportCreated(cp, turnMessageId?)`（发射 `git:checkpoint:created`）、`makePartialCheckpoint(n)`（`partial:true` + `skippedPaths` >100 条截断形态） | API-CK1~8、22 |
| F3 | 消息与轮次构造 | helper：`sendTurn(content)`（发消息并回 ack，返回 input 消息 id）、`seedMessages(spec)`（Mongo 直插多轮 input/output/notice，含 `reverted:true` 变体） | API-CK1、3、17、18、24 |
| F4 | 只读/归档会话 | 只读六场景构造（对齐 `session-readonly.test.ts` 口径：`seedLocalSession`（:347-405）+ 删除 controller/workspace、`seedCloudController` STOPPED（:51-108）等） | API-CK9 |
| F5 | 他人会话 | 用户 B 独立建会话（跨用户/跨租户） | API-CK9、22 |
| F6 | 共享仓库环境 | 同 controller 多会话：A `cwd=/repo`（`worktreePath` 空）、B `cwd=/repo/packages/foo`（嵌套）、C `cwd=/repo/packages/bar`（兄弟子目录）；fake `git:check:result` canned `topLevel` 映射（A/B/C 同 `/repo`）；对照组 Worktree 会话（`worktreePath` 非空） | API-CK10 |
| F7 | 并发连发 helper | 同会话 `Promise.all` 双触发 `revertSessionToCheckpoint`；持锁窗口内并发 `sendSessionMessage`/队列派发 | API-CK11/12 |
| F8 | Mongo/Redis 直连 | `MONGODB_URI`（mongoose 直写/断言 `sessioncheckpoints`/`acpmessages`）、`REDIS_URL`（`watchRedis` 订阅 `session:checkpoint`/`session:status`） | 全部 DB/通道断言 |
| F9 | 热重建变体 | `rebuildVariant`（成功/`success:false`/不应答）× `resumeVariant`（成功/失败/不应答）组合 | API-CK17~21 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 `extensions.code`/文案**逐字**比对；快照状态断言以 DB（`sessioncheckpoints` 文档）为准；SSE 断言用会话级 reader（`openSse` 模板，`acp-baseline-fix.test.ts:160-192`）。

## 4. 用例清单与断言

> 断言口径：错误码/枚举取值/文案**逐字**比对；不变量（任一命中即失败）：**捕获/预览零污染**（fake 侧无法直接断言 Git 状态，由 `T-CKH1` 单测锁定，本 spec 断言载荷与元数据口径）、**被跳过文件绝不覆盖/删除**（`skippedPaths` 全程透传）、**`acp:rebuild` 全程不产生 `ended`**、**`reverted` 折叠留痕不物理删除消息**、**同一 pre-revert 至多撤销一次**。

### 4.1 快照捕获与落库（API-CK1~5、API-CK26）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK1 | 轮次捕获黄金路径（手动发送） | F1 → `sendTurn(content)` → fake 收 `acp:message` 后发 `reportCreated(cp, turnMessageId)` → Mongo 直查 + `openSse` | fake 收 `acp:message` 载荷 `checkpointTurnId` 逐字 = input 消息平台 id；`sessioncheckpoints` 文档字段逐字（`turnMessageId`/`turnSeq`/`commitSha`/`treeSha`/`baseHeadSha`/`changedFilesCount`/`partial=false`/`isPreRevert=false`/`revertMode=null`/`undoneAt=null`）；`acpmessages` 该 input 消息 `checkpointId` 回写；SSE `checkpoint:changed` `{event:'created', checkpoint.turnMessageId}`（前端 patch 免刷新口径）且 **`checkpoint.id` 非空**（仅落库后信封转发，D18/评审阻塞项 2——**不得出现无 `id` 的原始 ingest 事件**） |
| API-CK2 | 非 Git / 捕获失败降级 | fake **不**发 `git:checkpoint:created`（两轮）；对照组发一条 `partial:true` 上报 | 无上报轮次：`sessioncheckpoints` 零文档、消息 `checkpointId=null`、SSE 零 `checkpoint:changed`（**无任何用户可见错误**）；`partial` 轮次正常落库（降级不丢轮次） |
| API-CK3 | 队列派发同链路（#720） | `goRunning()` → `enqueueSessionPrompt` → `goIdle()`（派发）→ fake 收 `acp:message` → `reportCreated` | 队列派发的 input 消息载荷同样携带 `checkpointTurnId`（= 队列派发消息 id）；`checkpointId` 回写正确（与手动发送同口径，dispatcher 零特殊分支） |
| API-CK4 | pre-revert 转述落库（不走 created 通道） | 构造快照 → `revertSessionToCheckpoint`（fake 回执携带 `preRevert`）→ Mongo 直查 | Mutation 响应 `preRevertCheckpointId` **确定性** = 新落库文档 id；文档 `isPreRevert=true`、`revertMode=本次模式`、`turnMessageId=null`、`turnSeq`= 回执值；**不经** `git:checkpoint:created` 通道（`watchRedis` 无对应 created 信封二次落库） |
| API-CK5 | 级联清理与 prune | 构造多快照（含撤销窗口内 pre-revert）→ `deleteSession` → Mongo 直查 + fake 捕获 | `sessioncheckpoints` 该会话**零残留**（级联 `deleteMany`）；fake 收 `git:checkpoint:prune`（`keep=0`）；对照：归档/关闭触发的 prune 载荷 `preserveTurnSeqs` 含撤销窗口内 pre-revert 的 `turnSeq`（D8） |
| API-CK26 | 重复上报幂等（多副本广播，评审阻塞项 2） | 同一 `git:checkpoint:created` 载荷（同 `turnSeq`）经 `session:checkpoint:ingest` **连续投递 2 次**（模拟多副本 `checkpoint-subscriber` 并发消费）→ Mongo 直查 + `openSse` + `watchRedis('session:checkpoint')` | `sessioncheckpoints` **恰一条**文档（unique `{sessionId, turnSeq}` 唯一键冲突忽略，D19）；`AcpMessage.checkpointId` 回写一次（幂等）；SSE `checkpoint:changed(created)` 与 `session:checkpoint` 落库信封**各恰一条**（仅首插者二次发布）；`session:checkpoint:ingest` 与 `session:checkpoint` 频道互不串线（SSE 不消费 ingest 频道） |

### 4.2 回滚影响预览（API-CK6~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK6 | 预览黄金路径 | 构造快照 → `previewCheckpointRevert` → fake 应答三类变更 + `headAdvanced:true`/`commitsSince:2`/`partial:true`/`skippedPaths` | fake 收 `git:checkpoint:preview` 载荷逐字含 `requestId`/`sessionId`/`path`/`treeSha`/**`commitSha`**/**`baseHeadSha`**（PR #732 提醒 1）；GraphQL `CheckpointRevertPreview` 字段逐字（`files` 顺序与 `changeType` 枚举小写取值、`modifiedCount`/`addedCount`/`deletedCount`、`partial`、`skippedPaths`、`headAdvanced`、`commitsSince`） |
| API-CK7 | 预览不可用统一口径 | 三变体：① fake 不应答（30s 超时）；② 回执 `success:false`；③ fake 断连（控制器离线） | 三变体均抛 `CHECKPOINT_PREVIEW_UNAVAILABLE` / `checkpoint preview unavailable` **逐字**（统一口径不细分）；弹窗禁确认由前端 T-CKW4 覆盖 |
| API-CK8 | 预览目标校验 | ① `checkpointId` 为 pre-revert 快照；② `checkpointId` 属他人会话/不存在 | ① `BAD_USER_INPUT` / `checkpoint is not revertible`；② `BAD_USER_INPUT` / `checkpoint not found`（不泄露存在性） |

### 4.3 守卫矩阵（API-CK9~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK9 | G1~G3/G5：归属、只读、状态 | ① F5 他人会话执行 `sessionCheckpoints`/`previewCheckpointRevert`/`revertSessionToCheckpoint`/`undoCheckpointRevert`；② F4 只读场景（直插 CONTROLLER_MISSING / WORKSPACE_MISSING 两场景逐一断言，其余四场景由既有 `session-readonly.test.ts` 矩阵覆盖共用判定链）；③ `running` 态（fake 发 `acp:prompt:start`）发起回滚 | ① 全部 `Session not found` 逐字；② 全部 `session is ended` 逐字（`WORKGROUP_MEMBER_FAILED` 照拒）；③ `SESSION_NOT_IDLING` / `session is not idling` 逐字；读路径随归属校验放行（只读会话允许查看快照） |
| API-CK10 | G4：共享仓库（含父子/兄弟目录） | F6：A（`/repo`）发起回滚（B、C 活跃）；B 发起回滚（A 活跃）；对照组 Worktree 会话发起回滚；对照组 B/C 全部结束后 A 发起 | A/B 均 `REVERT_BLOCKED_SHARED_PATH` / `workspace is shared by other active sessions` 逐字（前缀通道 + `git:check` `topLevel` 通道均命中）；Worktree 会话正常放行；无其他活跃会话时 A 正常放行（fake 收 `git:checkpoint:revert`） |
| API-CK11 | G6：并发互斥 | F7：`Promise.all([revert(A), revert(A)])` 双触发（同 checkpoint）；完成后再次发起 | 恰一例进入执行（fake 收 `git:checkpoint:revert` 恰一次），另一例 `REVERT_IN_PROGRESS` / `revert in progress` 逐字；锁释放后再次回滚正常（锁无泄漏，`session:revert-lock:*` 键消失） |
| API-CK12 | G7：在途写拦截 | 回滚执行窗口内（fake 应答挂起期间）并发 `sendSessionMessage` 与队列派发（`dispatchQueuedPrompt`/`goIdle` 边沿） | 两者均拒 `REVERT_IN_PROGRESS` 逐字；`acpmessages` 零新增 input 消息、fake 零收到 `acp:message`；回滚完成后恢复正常发送 |

### 4.4 CODE_ONLY 回滚与撤销（API-CK13~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK13 | CODE_ONLY 黄金路径 | 构造快照 + 目标轮次 input 消息 → `revertSessionToCheckpoint(mode: CODE_ONLY)` → fake 回执成功 | fake 收 `git:checkpoint:revert` 载荷逐字（`treeSha`/`commitSha`/`baseHeadSha`/`skippedPaths` 透传）；响应 `success:true` + `preRevertCheckpointId` + `restoredPromptText` 逐字（= 目标轮次 input 合并文本）；notice 落库（`type:'notice'`、`content` 形态同构 `normalizeNotice`（`sessionUpdate:'notice', severity, title, description`，F20），含目标轮次/模式/撤销入口）；SSE `checkpoint:changed` `{event:'reverted'}`；**消息标记零变更**（`reverted` 全 false，CODE_ONLY 不折叠）；`Session.status` 全程 `idling` 不变 |
| API-CK14 | 还原失败自动恢复 | fake 回执 `git:checkpoint:revert:result {success:false, error}` | GraphQL **不抛错**：`success:false` + `error` 透传 + `preRevertCheckpointId:null`（payload 口径 D15 提案）；无 notice 标记变更；会话仍 `idling` 可继续对话（对照再次发起回滚成功） |
| API-CK15 | 撤销回滚（undo） | API-CK13 后 → `undoCheckpointRevert(preRevertCheckpointId)` | fake 收第二次 `git:checkpoint:revert`（`treeSha` = pre-revert 快照 `treeSha`，**`skipPreRevert: true`**——撤销动作不再生 pre-revert ref，D7/建议 1b）；返回 `true`；`undoneAt` 置位（Mongo 直查）；notice「已撤销回滚」**追加**（原 notice 保留，计数 +1）；SSE `checkpoint:changed` `{event:'undone'}` |
| API-CK16 | undo 校验矩阵 | ① 对 `revertMode=CODE_AND_CONVERSATION` 的 pre-revert 调 undo；② 对已消费（`undoneAt≠null`）pre-revert 二次 undo；③ 对非 pre-revert 快照调 undo | ① `UNDO_NOT_SUPPORTED` / `undo is only available for code-only revert` 逐字；② `checkpoint not found` 逐字；③ `BAD_USER_INPUT` / `checkpoint is not revertible` 逐字 |

### 4.5 CODE_AND_CONVERSATION 与热重建（API-CK17~21）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK17 | 回滚 + 热重建黄金路径 | 构造多轮消息（目标轮次 T + 后续 3 条）→ `revertSessionToCheckpoint(mode: CODE_AND_CONVERSATION)` → fake 收 `git:checkpoint:revert` 成功 → fake 收 `acp:rebuild` → 回执成功（`acpSessionId: 'ext_new'`） | fake 收 `acp:rebuild` 载荷逐字（`sessionId`、**全量运行时配置** `serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync`、`context.systemPrompt`（**原 `systemPrompt` + 回滚上下文拼接，原在前**）/`context.prependBlocks`）；Mongo：**T 的 input 及其之后全部消息**（`createdAt ≥ T`）`reverted=true`（含目标轮次 input，D11 提案口径）、此前消息 `reverted=false`；**`Session.externalSessionId` = `ext_new`（成功写回）+ Redis `session:{id}:acpSessionId` 缓存同步**（D5/评审阻塞项 1）；notice 留痕；SSE `checkpoint:changed` `{event:'reverted', revertedMessageIds}`（含 T 的 id）；响应 `restoredPromptText` 逐字；**全程不变量**：`watchRedis(session:status)` 与 Mongo `Session.status` 均无 `ended`（`acp:rebuild` 不写终态、MCP 不吊销）、fake **零**收到 `acp:stop`、消息**零物理删除**（`acpmessages` 计数不变） |
| API-CK18 | 上下文装配口径 | 预置消息序列：T 之前 2 轮正常 + 1 条 `reverted:true` + T + T 之后消息；超长变体（T 之前消息合并 >32,000 字符） | `acp:rebuild` 载荷 context **只含 T 之前且 `reverted=false`** 的消息摘要（`reverted:true` 条目与 T 自身及其后消息零混入，按内容标记逐字核对）；超长变体从**最旧**轮次截断（最近轮次保留，截断事实进 notice/元数据） |
| API-CK19 | 重建失败零分裂兜底（resume 成功） | API-CK17 流程中 fake 回 `acp:rebuild:result {success:false}`（变体：不应答超时同口径）→ fake 收恢复用 `git:checkpoint:revert`（`treeSha` = pre-revert、**`skipPreRevert: true`**）→ fake 收 `acp:resume`（载荷 `externalSessionId` = **旧值**）回执成功 | 响应 `success:false` + `error`（**不抛 GraphQL 错误**）；fake 收第二次 `git:checkpoint:revert`（回退目标 = pre-revert `treeSha`，`skipPreRevert: true`——兜底不再生 pre-revert ref，D7）；Mongo **目标范围 `reverted` 全 false**（标记仅成功后写入、D20 幂等复位——「预置半量标记」变体同断言全复位）；**`Session.externalSessionId` 保持旧值未被覆盖**（D5/评审阻塞项 1）；SSE `checkpoint:changed` `{event:'rebuild-failed'}`；会话收敛回 `idling`（resume 成功分支）；消息零删除 |
| API-CK20 | 重建失败 + resume 失败终态 | 同 API-CK19，fake `acp:resume` 回执失败（变体：不应答超时） | 磁盘回退与标记复位同 API-CK19（目标范围 `reverted` 全 false、**`externalSessionId` 保持旧值**）；会话按**既有 resume 失败口径**落 `disconnected`/`ended`；payload `error` 含「代码已回滚还原，会话运行环境未能恢复」口径（提示文案断言按白名单逐字）；可手动 `resumeSession` 恢复（**以旧 `externalSessionId` 成功恢复**） |
| API-CK21 | 双路径上下文注入与 systemPrompt 拼接 | 两组会话：① 能力快照声明 `session.systemPrompt`（会话创建时带原始 `systemPrompt`）；② 未声明 | ① `acp:rebuild` 载荷 `context.systemPrompt` 非空；② `context.prependBlocks` 非空（wire 级注入载体）；**两组均断言顶层 `systemPrompt` = 原始 `systemPrompt` + 回滚上下文拼接（原在前，覆盖即判红，评审阻塞项 1）**；两组均断言 `acpmessages` **零新增内部消息**（注入不落消息流，前端零感知） |

> 实现期追加用例（同一文件内）：`API-CK15b` undo 复用 G4（共享仓库其他活跃会话存在时拒绝且无第二次 revert RPC）；`API-CK19b` 重建失败且兜底回退失败（不宣称已恢复、不 resume、提示手动检查工作区）；`API-CK19c` 目标轮次消息缺失（`checkpoint has no turn message`，不全会话折叠）；`API-CK9b` 只读/running API 级文案；`API-CK10` 覆盖同路径/兄弟目录 topLevel 双通道与 Worktree 豁免。
>
> API-CK21 已内联在 `API-CK17` 中执行（同一 `acp:rebuild` 载荷同时断言顶层 `systemPrompt`（原始值）、`context.systemPrompt`、`context.prependBlocks` 与 `additionalDirectories`）；API-CK18 独立成例（32,000 截断 + notice 截断文案）。

### 4.6 查询与 SSE（API-CK22~24）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK22 | `sessionCheckpoints` 列表 | 构造 [普通 ×2、pre-revert(CODE_ONLY) ×1、pre-revert(CODE_AND_CONVERSATION) ×1、`undoneAt` 置位 ×1] → Query 回读 | `turnSeq` 升序；字段逐字（`revertMode`/`undoneAt`/`partial`/`skippedPaths`≤100 截断展示、`isPreRevert`）；非归属 `Session not found`；只读会话允许查看 |
| API-CK23 | SSE `checkpoint:changed` 四形态与幂等 patch | `openSse` → 连续触发 created（**事件先于消息到达变体**：先建 SSE 断言 patch 缓存，消息随后经 `session:message` 到达）/reverted/undone/rebuild-failed；对照触发 `session_error`（configId 链路） | 四 event 形态载荷逐字（`checkpoint` 全量 / `preRevertCheckpointId` / `revertedMessageIds` / `error`）；`created` 的 `turnMessageId` patch 幂等（缓存-套用两态）；**不**产生 `session_error`，configId 链路**不**产生 `checkpoint:changed`（零串线）；连接初态**不**推 `checkpoint:changed`（维持 `history → status → subagents` 序列） |
| API-CK24 | `AcpMessage` 契约字段与留痕 | 构造含 `checkpointId`/`reverted` 消息 → `sessionMessages` 回读 + Mongo 计数 | 输出字段 `checkpointId`/`reverted` 逐字；`reverted=true` 消息仍返回（不物理删除，计数不变、可展开查看口径的数据基线）；`GET_SESSION` 内嵌消息同口径 |

### 4.7 回归（API-CK25 + 既有套件全量）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CK25 | 零回归聚焦 | ① 空闲态 `sendSessionMessage`/停止/队列/纠偏主链路各一发；② `git:check` 既有调用方回读 | ① 行为与响应逐字不变（无快照场景零入口零干扰）；② `git:check:result` 新增 `topLevel` 为**加性**字段，既有字段与消费方零破坏 |

`tests/api` 既有全量（重点：`session.test.ts` 含 :427-482 启动前排队补发、`session-queue.test.ts`、`session-readonly.test.ts`、`worktree.test.ts`）+ `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明（发送/队列/纠偏/`session_error` 链路逐字不变）。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/枚举取值逐字不匹配、`reverted` 标记范围破坏（漏标目标轮次 input 或误标此前消息）、undo 校验口径破坏、`CheckpointRevertPreview` 字段口径破坏均判红。
2. **不变量红线即失败**：`acp:rebuild` 链路出现 `ended` 状态/事件（MCP 吊销风险）、`skippedPaths` 文件被覆盖/删除（fake 断言 revert 载荷排除清单逐字）、消息被物理删除（`acpmessages` 计数变化）、同一 pre-revert 二次撤销成功、**原始未落库 ingest 事件透传前端（SSE 出现无 `checkpoint.id` 的 `created`）**、**重复上报产生多条 `sessioncheckpoints` 文档或多条 SSE 信封**、**重建成功后 `Session.externalSessionId` 未切换 / 失败后被覆盖** → 立即判红并输出事件序列与 Mongo 文档快照（留证）。
3. **载荷完整性红线即失败**：`git:checkpoint:preview` 载荷缺 `commitSha`/`baseHeadSha`（PR #732 提醒 1）、`acp:message` 缺 `checkpointTurnId`、`acp:rebuild` 载荷缺全量运行时配置/`context`/顶层 `systemPrompt` 拼接（评审阻塞项 1）、兜底/undo 的 `git:checkpoint:revert` 缺 `skipPreRevert: true`（建议 1b）→ 判红（契约漂移）。
4. **超时即失败**：fake 应答/事件超过用例上限未到达 → 失败并输出 fake 事件序列与 `sessioncheckpoints`/`acpmessages` 文档快照（留证）；超时类断言（30s 预览/重建等待）留 ±2s 容差。
5. **禁止静默跳过**：核心用例（API-CK1 / CK6 / CK10 / CK11 / CK12 / CK13 / CK15 / CK17 / CK19）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
6. **假失败甄别**：fake `startDelayMs` / 不应答 / 迟到变体复跑时序类用例（API-CK11 / CK12 / CK19 / CK23）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API 串行执行（禁并行）。
7. **幂等类用例**（API-CK16 二次 undo、API-CK23 patch 幂等、API-CK11 锁释放后复用）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 fake 事件序列（含 `git:checkpoint:*`/`acp:rebuild`/`acp:resume` 载荷）、`sessioncheckpoints` 文档快照（turnSeq/isPreRevert/revertMode/undoneAt）、`acpmessages` 近窗消息（checkpointId/reverted/计数）、`session:checkpoint`/`session:status` 信封序列与 SSE 收到的事件序列。
9. **跨用例隔离**：F1 每用例独立用户/会话/fake controller；共享仓库用例（API-CK10）显式清理活跃会话后断言放行分支，防状态互污。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（agent-controller capture / agent-api recordCreated）/ D18/D19（ingest 频道拆分、unique 幂等，API-CK26）/ 提案 §5.1、§3.2 `git:checkpoint:created`、§4.1 数据模型 |
| §4.2 | 实现计划 §3.1/D16（preview 载荷 `commitSha`+`baseHeadSha`）/ 提案 §3.1.3 预览链路、§3.2 `git:checkpoint:preview`、§3.5 `CHECKPOINT_PREVIEW_UNAVAILABLE` |
| §4.3 | 实现计划 §3.2（CheckpointService 守卫）/ D4（G4 双通道）/ D13（G7 拦截）/ 提案 §5.4 守卫矩阵 G1~G7、§3.6 鉴权边界 |
| §4.4 | 实现计划 §3.2（双模式编排 / undo）/ D7（`skipPreRevert`）/ 提案 §5.2 还原五步、§3.1.3 撤销回滚语义、D7/D11（提案） |
| §4.5 | 实现计划 §3.2（acp:rebuild / 上下文装配）/ D5（`externalSessionId` 切换）/ D6（全量运行时配置 + `systemPrompt` 拼接）/ D7（`skipPreRevert`）/ D20（标记时机与幂等复位）/ 提案 §5.3、D9~D11/D20/D21（提案）、PRD 功能点 4/5 |
| §4.6 | 实现计划 §3.2（session-sse / mapMessage）/ 提案 §3.4 SSE 事件契约、D12（提案） |
| §4.7 | 提案 §9 既有基线 / PRD §4.3 零回归 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R1~R5、R7~R10 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261208-feat-git-checkpoint-revert.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261208-feat-git-checkpoint-revert.md]]（契约 §3 冻结口径、错误码 §3.5、鉴权与多租户 §3.6、核心机制 §5）
- 关联 PRD：[[../../product/draft/20261208-git-checkpoint-revert.md]]（功能点 1~5、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/agent-session.openapi.yaml`、`contracts/mcp-forward-redis.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/acp-baseline-fix.test.ts`（SSE reader 与 fake controller 样板）、`tests/api/src/agent-api/worktree.test.ts`（fake `git:*` 应答样板）、`tests/api/src/agent-api/session-queue.test.ts`（FakeController 变体样板）、`tests/api/src/agent-api/session-readonly.test.ts`（只读六场景构造）、`tests/api/src/agent-api/session-experience-support.ts`（`watchRedis`）、`tests/api/src/support/front-users.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`

