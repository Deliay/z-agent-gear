---
description: 轮次级 Git Checkpoint 与一键回滚（Revert to Message）实现计划——CheckpointHandler 零污染轮次快照（临时索引 + skippedPaths commit trailer）与控制器侧预览/五步还原（显式删除清单 + 真实索引回 HEAD）、SessionCheckpoint 聚合（unique 幂等落库）与 checkpoint 命令族/结果键、CheckpointService 守卫矩阵（G4 top-level 双通道 + Redis 回滚锁 + 在途写拦截 G7）与双模式编排（CODE_ONLY 撤销 / CODE_AND_CONVERSATION 上下文装配 + acp:rebuild 全量运行时配置热重建与 externalSessionId 切换 + resume 零分裂兜底）、agent-web 回滚入口/影响预览弹窗/reverted 折叠/回填重发；含 F1~F24 代码事实核对、D1~D20 计划期裁决（含 PR #732 两轮复审 4 项阻塞 + 4 项建议落地）、T-CK*/API-CK*/E2E-CK* 测试矩阵与上线单
type: Permanent
---

# 轮次级 Git Checkpoint 与一键回滚（Revert to Message）实现计划

**功能名称**: 轮次级 Git Checkpoint 与一键回滚
**关联提案**: [[../proposals/20261208-feat-git-checkpoint-revert.md]]
**关联 PRD**: [[../../product/draft/20261208-git-checkpoint-revert.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-08
**feat-branch**: `feature/20261208-git-checkpoint-revert`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`（SessionCheckpoint 聚合、`AcpMessage.checkpointId`/`reverted`、`session:checkpoint`/`session:checkpoint:ingest` 信封、SSE `checkpoint:changed`）+ `30-控制器/00-上下文概览.md`（checkpoint 命令族与 `acp:rebuild` 热重建）+ `01-通用语言-术语表.md` + `02-上下文地图.md`（提案节点已按「方案预对齐」同步；PR #732 第二轮复审修订已同步 `session:checkpoint:ingest` 频道拆分、`{sessionId,turnSeq}` unique 幂等、`acp:rebuild` 全量运行时配置与 `externalSessionId` 切换语义、`skipPreRevert`、`reverted` 标记时机等事实；本计划 §4.2 列实现期以代码为准的回写清单）

> 本计划是 [[../proposals/20261208-feat-git-checkpoint-revert.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地；PR #732 两轮复审意见（第一轮 2 项非阻塞提醒、第二轮 2 项阻塞 + 2 项建议）已在 §3.1/§3.2 任务与 §8.3 逐项落实。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地轮次级 Git Checkpoint 与双模式一键回滚四层全栈：

1. **契约增量**：`contracts/` 四文件落地提案 §3 冻结口径（`SessionCheckpoint`/`CheckpointRevertPreview`/`RevertCheckpointPayload`、`CheckpointRevertMode`/`CheckpointFileChangeType` 双枚举、`AcpMessage.checkpointId`/`reverted`、`sessionCheckpoints`/`previewCheckpointRevert` Query、`revertSessionToCheckpoint`/`undoCheckpointRevert` Mutation、WS `git:checkpoint:*`/`acp:rebuild` 命令族与 `git:checkpoint:created` 上报、Redis `session:checkpoint` 信封、SSE `checkpoint:changed`），契约双写守卫先红；**`git:checkpoint:preview` 下行载荷按 PR #732 复审提醒 1 补 `commitSha` + `baseHeadSha`**。
2. **执行侧快照与还原（agent-controller）**：`CheckpointHandler`（Git plumbing 零污染捕获、`zag-skipped:` trailer 全量清单、pre-revert 保护快照、控制器侧预览（临时索引建当前磁盘树 + `diff-tree`）、五步还原、边界内 untracked 清理、prune 保留清理）+ `processPrompt` 捕获钩子 + `git:checkpoint:created` 上报 + `acp:rebuild` 热重建执行（上下文注入双路径）。
3. **平台编排（controller-api + agent-api）**：`git:checkpoint:*` / `acp:rebuild` RPC 转发与结果键、`SessionCheckpoint` 聚合（`revertMode`/`undoneAt`）与落库唯一写方、`CheckpointService` 守卫矩阵（G1~G7，含 G4 top-level 双通道、G6 Redis 分布式锁、G7 在途写拦截）与双模式编排、失败零分裂兜底（回退 pre-revert + 撤销标记 + `acp:resume` 兜底）、`checkpoint:changed` SSE、前序轮次上下文装配可复用模块。
4. **前端（agent-web）**：user 消息「回滚到此轮次」入口（`created` 事件免刷新出现）、回滚确认弹窗（影响预览 + 模式切换 + 预览不可用禁确认）、`reverted` 折叠区块（含目标轮次 input）、Toast「撤销回滚」（仅 CODE_ONLY）、原消息回填 `InputBox` 修改重发。
5. **收口**：API 集成测试 spec 独立交付（API-CK\*）、TDD 全链路覆盖、迁移 036、领域模型按代码事实回写、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- 对 ACP 协议 / `@agentclientprotocol/sdk` 的任何扩展（无原生 rollback，不引入 `session/rollback`、不改 `session/fork` 语义）。
- 「撤销回滚」对 `CODE_AND_CONVERSATION` 的支持（`UNDO_NOT_SUPPORTED`，反悔路径 = 回填原消息修改重发）。
- 快照差异内容浏览（diff 查看器）——预览仅到「文件清单 + 变更类型 + 数量统计」粒度。
- 跨会话/跨工作区快照共享、快照内容上云存储（快照仅存控制器本地私有引用）；历史消息补快照（无快照消息不展示入口）。
- 非 Git 会话（纯对话）的任何快照能力；Worktree 创建/删除链路变更（复用 `git:worktree:*`）。
- `admin-api` / `admin-web` / `cloud-controller` 改动（§3.2/§3.3 显式标注零改动）。
- `worktree-handler.ts` 既有 `commit(path, message)` 未转义问题的修复（存量缺陷，不混入本需求，见 §10 R12）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>四文件增量 + git:check topLevel<br/>双写守卫 T-CKSEQ1 先红] --> P1[Phase 1 agent-controller 执行侧<br/>CheckpointHandler + processPrompt 钩子<br/>+ socketio git:checkpoint:* / acp:rebuild<br/>T-CKH* / T-CKB* 先红]
    P1 --> P2[Phase 2 controller-api 中继与生命周期<br/>git:checkpoint:* 转发 + created 中继<br/>+ rebuildSession 瞬态状态机<br/>T-CKC* 先红]
    P2 --> P3[Phase 3 agent-api 模型与编排<br/>SessionCheckpoint + 迁移 036<br/>+ CheckpointService 守卫/双模式/兜底<br/>+ 上下文装配 + checkpoint-subscriber<br/>T-CKM* / T-CKS* 先红]
    P3 --> P4[Phase 4 agent-api GraphQL + SSE<br/>Query/Mutation + checkpoint:changed<br/>+ mapMessage 增量 + G7 在途写拦截<br/>T-CKG* / T-CKE* 先红]
    P4 --> P5[Phase 5 agent-web 前端<br/>入口 + 弹窗 + 折叠 + 回填 + Toast<br/>T-CKW* / T-CKWB* 先红]
    P5 --> P6[Phase 6 QA 收口<br/>tests/api API-CK* + tests/e2e E2E-CK1/2<br/>+ 全量回归]
    P6 --> P7[Phase 7 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；执行侧（Phase 1）是中继/编排（Phase 2/3）的被调方，但可与 Phase 2 并行开发（按契约 fixture 双向测试）；agent-api 编排（Phase 3）硬依赖 Phase 1/2 的 RPC 行为；GraphQL/SSE（Phase 4）依赖 Phase 3 服务层；前端（Phase 5）硬依赖 Phase 4 的 GraphQL/SSE 面。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-gear → controller-api → agent-api（含迁移 036）→ agent-web；任意单版本回退安全（§7.2），无灰度开关依赖。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{checkpoint-handler.ts,acp/bridge.ts,socketio-client.ts,git-handler.ts}`、`servers/controller-api/src/services/{session-command.ts,worktree-service.ts,acp-session-manager.ts,socketio.ts}`、`servers/agent-api/src/{models,services,graphql,migrations}`、`apps/agent-web/src/{components/session,stores,hooks,graphql}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261208-git-checkpoint-revert` 同 PR（主 PR #732 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改 | 提案 §3.1 全量增量：`enum CheckpointRevertMode { CODE_ONLY CODE_AND_CONVERSATION }`、`enum CheckpointFileChangeType { modified added deleted }`、`type SessionCheckpoint`（含 `revertMode`/`undoneAt`/`partial`/`skippedPaths`，注释逐字对齐提案 §3.1.1）、`type CheckpointRevertPreview`（含 `skippedPaths`/`headAdvanced`/`commitsSince`）、`type CheckpointRevertFile`、`type RevertCheckpointPayload`（`preRevertCheckpointId`/`restoredPromptText`/`error`）；`type AcpMessage`（:656-670）增 `checkpointId: ID` 与 `reverted: Boolean!`（注释含「标记范围含目标轮次 input」口径）；`extend type Query`（:825）增 `sessionCheckpoints(sessionId: ID!)` / `previewCheckpointRevert(sessionId: ID!, checkpointId: ID!)`；`extend type Mutation`（:868）增 `revertSessionToCheckpoint(sessionId, checkpointId, mode)` / `undoCheckpointRevert(sessionId, preRevertCheckpointId)`（签名与语义注释逐字对齐提案 §3.1.3 语义约定表与 §3.5 错误码，注释风格对齐 `sendSessionMessage`） | 提案 §3.1 |
| `contracts/agent-session-websocket.md` | 修改 | ① §3 增 `git:checkpoint:created`（Controller → Server 上报：`{sessionId, path, turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial, skippedPaths?, turnMessageId?}`）与 `git:checkpoint:preview` / `git:checkpoint:revert` / `git:checkpoint:prune` 及各自 `:result` 小节（形态对齐 §3.12-3.25 `git:*` 先例；**preview 下行载荷按 PR #732 复审提醒 1 定为 `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha }`**——控制器需读快照 commit trailer `zag-skipped:` 与 `rev-list <baseHeadSha>..HEAD`；revert 载荷含 `skippedPaths?` 与 `skipPreRevert?: boolean`（兜底回退/undo 复用时跳过 pre-revert 捕获，D7），prune 载荷加性增 `preserveTurnSeqs?: number[]`（D8））+ §3.26 服务端处理流程补三条；② §2.6 `acp:message` 的 AcpMessage 结构表增可选 `checkpointTurnId`（input 载荷，D3）；③ §2 增 `acp:rebuild` / `acp:rebuild:result` 小节（对齐 §2.43 `acp:fork` 形态；**载荷 = `acp:start`/`acp:resume` 同构全量运行时配置（`serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync`/原始 `systemPrompt`）+ `context: { systemPrompt?, prependBlocks? }`**（原 `systemPrompt` 与 `context.systemPrompt` 拼接不覆盖）、结果键 `acp:rebuild:{requestId}`、**`externalSessionId` 切换语义**（成功写回 `Session.externalSessionId`、失败不覆盖保底 `acp:resume`，D5））；④ §4.1 增 `checkpoint:changed` 事件节（`created`/`reverted`/`undone`/`rebuild-failed` 四形态 + `revertedMessageIds` 局部 patch + `created` 幂等 patch 口径，形态对齐 `plan:changed` 小节先例）；⑤ 增 Redis 信封节：`session:checkpoint:ingest`（controller-api → agent-api 上报落库专用，**不经 session-sse**）与 `session:checkpoint`（仅 agent-api 发布、session-sse 订阅回环且**仅转发含 `checkpoint.id` 的已落库信封**，对齐 §2.45/§2.45b 形态，D18）；⑥ §3.7 `git:check:result` 增加性字段 `topLevel`（G4 仓库根判定，D4） | 提案 §3.2/§3.3/§3.4；F19；§8.3 |
| `contracts/agent-session.openapi.yaml` | 修改 | `/session/{id}/stream` SSE examples 增 `checkpoint_changed`（四 event 形态示例），对齐 `plan_changed`/`plan_removed` 先例形态 | 提案 §3.4；#720 计划 F18 先例 |
| `contracts/mcp-forward-redis.md` | 修改 | 频道清单与 §8 关联平台频道增 `session:checkpoint:ingest`（controller-api → agent-api 上报落库）与 `session:checkpoint`（agent-api → agent-api SSE 回环）；`_meta` 受影响频道清单补两频道（对齐 `session:queue` 先例） | 提案 §3.3 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**，仿既有枚举/字段比对用例）：`CheckpointRevertMode`/`CheckpointFileChangeType` 取值逐字双向同现、`SessionCheckpoint`/`CheckpointRevertPreview`/`RevertCheckpointPayload` 字段名与类型集、两个 Query 与两个 Mutation 签名、`AcpMessage.checkpointId`/`reverted` 同现、Mongoose `SessionCheckpoint.schema.path('revertMode').enumValues` 三方比对 | F9 |

### 3.2 backend

#### agent-controller / agent-gear（执行侧：快照 / 预览 / 还原 / 热重建）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/checkpoint-handler.ts` | 新增 | `CheckpointHandler`（ObservabilityLogger 注入，仿 `worktree-handler.ts:136-395` 类形态）：① `capture(path, sessionId, turnSeq, turnMessageId?)`——零污染（独立临时索引 `GIT_INDEX_FILE=<tmp>` `git add -A` → `write-tree` → `commit-tree <treeSha> -p <HEAD>` → `update-ref refs/zag/checkpoints/<sessionId>/<turnSeq>`；全程不触用户暂存区/HEAD/工作区/git log）；单文件 >50MB 跳过 + `partial` + `skippedPaths`；变更文件数 5,000 截断 `partial`；**完整 `skippedPaths` 以多行 `zag-skipped: <path>` 写入快照 commit message trailer（D9）**；整体 5s 超时降级；② `capturePreRevert(path, sessionId, turnSeq)`（同口径，回执携带 `preRevert: { turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial }`）；③ `preview(path, treeSha, commitSha, baseHeadSha)`——临时索引 `add -A` 建「当前磁盘树（含 untracked，遵循 .gitignore）」→ `diff-tree -r` 比对目标 `treeSha` 得 `modified/added/deleted`；`skippedPaths` 从目标快照 commit trailer 读取（权威）；`headAdvanced`（`baseHeadSha !== rev-parse HEAD`）+ `commitsSince`（`rev-list <baseHeadSha>..HEAD --count`）；④ `revert(path, treeSha, skippedPaths?, skipPreRevert?)`——五步（提案 §5.2）：pre-revert（`skipPreRevert: true` 跳过——兜底回退/undo 复用场景不再生多余 ref，D7）→ 临时索引 `read-tree <treeSha>` + `checkout-index` 写出 → 显式删除清单（tracked 且不在目标树）→ 目标树外 untracked 清理（**②③④ 全程排除 skippedPaths，逐路径 `realpath` 边界校验严禁穿越**）→ 真实索引 `reset --mixed` 回当前 HEAD（不动工作区/HEAD）；任一步失败恢复至还原起点（pre-revert 或调用方起点）并回执 `success=false`；⑤ `prune(path, keep, preserveTurnSeqs?)`（按 `turnSeq` 淘汰，`keep=0` 全清，跳过 `preserveTurnSeqs`）。Git 调用统一 `execGit` + `shellQuote` 参数转义（F1/D1） | 提案 §5.1/§5.2/§5.5/§3.2 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① `QueuedInput`（:83-89）增 `checkpointTurnId?: string`；`sendInput`（:826-832）/`inputQueue` 三处出队路径（:864-866/:917-919/:1241-1245）透传该字段；② `processPrompt`（:870-928）出队执行前捕获钩子：`checkpointHandler.capture(...)`（best-effort：非 Git/异常/超时静默跳过，绝不阻塞 `adapter.prompt`），成功经新增 `reportCheckpoint` 回调（`sendUpdate` 同族）交 socketio-client 上报 `git:checkpoint:created`；③ `AcpBridgeOptions` 增 `prependContextBlocks?`（内部上下文块）：`processPrompt` 组装 prompt blocks 时**首轮前置并清空**（wire 级注入，不产生消息、不改平台消息，D6）；④ 复用既有 `stop({ silent })`（:510-538、`silentStop` :285/:1701-1704）支持热重建静默停旧（不 emit `acp:stopped`） | 提案 §5.1/§5.3/D21 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① 新增载荷接口（:337-395 区）：`GitCheckpointCreatedPayload` / `GitCheckpointPreviewPayload` / `GitCheckpointRevertPayload` / `GitCheckpointPrunePayload` / `AcpRebuildPayload`；② `git:checkpoint:preview` / `git:checkpoint:revert` / `git:checkpoint:prune` 命令处理 + `:result` 回执（:1783-1838 `git:*` 族同款分发模式）；③ `acp:rebuild` 命令处理（:1061-1066 `acp:start` 同族）：静默停旧 bridge → `runAcpBridgeStart`（:858-1059）式拉新 bridge——**载荷全量运行时配置逐字段透传**（`serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync`，:893-920 启动必需，评审阻塞项 1）；`systemPrompt` = **原 `systemPrompt` 与 `context.systemPrompt` 拼接**（原在前、回滚上下文在后，不覆盖）走 `systemPrompt` 选项（:918-919 同款），`context.prependBlocks` 传 `prependContextBlocks`（路径 B 仅承载回滚上下文）→ 回执 `acp:rebuild:result { requestId, success, acpSessionId?, error? }`；④ `reportCheckpoint` 回调 emit `git:checkpoint:created`（载荷含 `turnMessageId` ← `checkpointTurnId`） | 提案 §3.2/§5.3 |
| `packages/agent-controller/src/git-handler.ts` | 修改 | `GitCheckResult`（:6-12）增加性字段 `topLevel?: string`（`git rev-parse --show-toplevel`，:20-59 `check()` 内追加）——G4 仓库根判定（D4） | §8.3；D4 |
| 测试（先红后绿，§5） | 新增/修改 | `src/checkpoint-handler.test.ts`（新增，T-CKH\*：零污染逐字断言 / partial 双形态 / trailer 读写 / 五步还原与索引语义 / skippedPaths 排除 / realpath 边界与符号链接逃逸 / HEAD 已推进 / prune）、`tests/acp-bridge.test.ts`（修改：捕获钩子 best-effort 与 `prependContextBlocks` 首轮注入）、`src/socketio-client.test.ts` + `tests/socketio-client.test.ts`（修改：`git:checkpoint:*` 与 `acp:rebuild` 分发/回执）、`src/git-handler.test.ts`（修改：`topLevel`） | TDD §4.1 |

#### controller-api（中继 / 结果键 / 热重建生命周期）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/session-command.ts` | 修改 | `dispatchCommand`（:174-267）增 `git:checkpoint:preview` / `git:checkpoint:revert` / `git:checkpoint:prune` 分支（→ worktree-service 新 handler）与 `acp:rebuild` 分支（经 `enqueueSessionLifecycle` 串行（:103-114）→ `acpSessionManager.rebuildSession`）；`handleInputMessage`（:269-276）载荷增 `checkpointTurnId` 透传（→ `forwardToController` :2194 同步扩展） | 提案 §3.2/§3.3；D3 |
| `servers/controller-api/src/services/worktree-service.ts` | 修改 | 增 `handleCheckpointPreview` / `handleCheckpointRevert` / `handleCheckpointPrune`（`emitToController`（:20-30）同款 socket 下发）+ 结果键 `git:checkpoint:preview:{requestId}` / `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}`（`redis.set(..., 'EX', 60)`，:96-124 同款）——Git 命令 RPC 中继单一出口复用（D10） | 提案 §3.2 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | 新增 `rebuildSession(sessionId, payload)`：瞬态 CAS `idling → running`（防并发，publishStatus）→ emit `acp:rebuild`（**全量运行时配置透传**，agent-api 载荷为准）→ `registerPendingRequest`（:2742-2767）30s 等待 `acp:rebuild:result` → 成功收敛 `idling`（publishStatus，无 `promptCompleted`）**并按 `completeSessionStart` 同口径写回 `Session.externalSessionId`（= 回执 `acpSessionId`）+ 刷新 Redis `session:{id}:acpSessionId` 缓存**（评审阻塞项 1：否则后续 `acp:resume`/`acp:fork` 拿废弃旧 id）→ 写结果键 `acp:rebuild:{requestId}`（EX 60）；**失败不覆盖旧 `externalSessionId`**（兜底 `acp:resume` 恢复旧运行时的前提）+ 置 `disconnected`（非 `ended`，不触发 MCP 吊销与终止态消费）+ 结果键 `success=false`（agent-api 随即 `acp:resume` 兜底，D5）；全程不写 `ended`、不广播终止态 | 提案 §3.2/§5.3；D5；F5/F23 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | 上报受理增 `git:checkpoint:created`（校验会话存在 → Redis 发布 **`session:checkpoint:ingest`** `{event:'created', checkpoint:{...}}`——上报落库专用频道，**不经 session-sse**，评审阻塞项 2/D18；每轮一次低频可走 onEvent）与 `git:checkpoint:preview:result` / `git:checkpoint:revert:result` / `git:checkpoint:prune:result`（:945-978 结果键受理同款，如未由 dispatcher 收敛则写键）；`acp:rebuild:result` 经 `ensureSocketDispatcher`（:2669-2724）收敛 pending + 写结果键 | 提案 §3.2/§3.3 |
| 测试（先红后绿） | 新增/修改 | `src/services/session-command.test.ts`（修改：新分支分发与 `checkpointTurnId` 透传）、`src/services/worktree-service.test.ts`（修改：checkpoint 三 handler 结果键）、`src/services/acp-session-manager.test.ts`（修改，T-CKC\*：rebuildSession 瞬态状态机、失败置 `disconnected` 不写 `ended`）、`src/services/socketio.test.ts`（修改：created 中继与 result 受理） | TDD §4.1 |

#### agent-api（模型 / 编排 / GraphQL / SSE）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session-checkpoint.ts` | 新增 | `SessionCheckpoint` Mongoose 模型（提案 §4.1 全字段：`sessionId` ref Session 必填 index / `turnMessageId` ref AcpMessage 可空 / `turnSeq` 必填 / `commitSha`/`treeSha` 必填 / `baseHeadSha` 可空 / `changedFilesCount` 默认 0 / `partial` 默认 false / `skippedPaths` 默认 []（≤100 截断展示）/ `isPreRevert` 默认 false / `revertMode` 可空 / `undoneAt` 可空 / timestamps）；索引 `{sessionId: 1, turnSeq: -1}` **unique**（幂等落库唯一约束，多副本重复上报唯一键冲突忽略，D19）、`{sessionId: 1, turnMessageId: 1}`（schema 声明 + 迁移 036 兜底）；**无 userId/tenantId、不挂 tenant-scope / workspace-scope 插件**（同 `acp-message.ts` 会话子文档口径）；注释注明「唯一写方 agent-api」 | 提案 §4.1/§3.6 |
| `servers/agent-api/src/models/acp-message.ts` | 修改 | schema（:3-14）增 `checkpointId: ObjectId → SessionCheckpoint`（可空默认 null）与 `reverted: Boolean`（默认 false）；不加索引（提案 §4.1） | 提案 §4.1 |
| `servers/agent-api/src/migrations/036-session-checkpoints.ts` | 新增 | `ensureIndex('sessioncheckpoints', {sessionId:1, turnSeq:-1}, {unique:true})` 与 `ensureIndex('sessioncheckpoints', {sessionId:1, turnMessageId:1})` 幂等创建（仿 `035-session-queued-prompts.ts` + `index-utils.ts` `ensureIndex`（:63-93）；生产 `autoIndex=false` 纪律 F9）；`logger.child({ component: 'migration/036-session-checkpoints' })` 结构化日志；**迁移编号注意**：`origin/main` 现最大编号 035（#720 已合入 af540c48），本迁移定 036；若合入顺序变化导致 036 被占用，落地时按最大编号 +1 重排（§6） | §6；F9 |
| `servers/agent-api/src/services/checkpoint-service.ts` | 新增 | `CheckpointService`（编排唯一入口）：① 守卫矩阵 G1~G7（G1 `sessionService.findById` `actorFilter`、G2 `assertSessionWritable`、G3 仅 `idling`、G4 共享仓库（D4 双通道：归一化路径前缀 + `resolveGitRoot` top-level 比对，Redis memo `git:root:{controllerId}:{path}` EX 3600）、G5 目标合法、G6 Redis 锁 `session:revert-lock:{sessionId}`（SET NX EX 120 + 持有者续期 + 释放校验 token）、G7 在途写拦截）；② `preview`（`git:checkpoint:preview` RPC + 30×1s 轮询结果键（`session.ts:733-751` 同款），离线/超时/失败统一 `CHECKPOINT_PREVIEW_UNAVAILABLE`）；③ `revert(sessionId, checkpointId, mode)`——锁内编排：pre-revert 落库（回执转述 `SessionCheckpoint(isPreRevert, revertMode)`，D11 提案口径）→ `git:checkpoint:revert` RPC → `CODE_ONLY`：插 notice（含撤销入口）；`CODE_AND_CONVERSATION`：上下文装配（`checkpoint-context.ts`）→ **按 `resumeLocked` 同口径重派生 `acp:rebuild` 全量运行时配置**（MCP endpoint 重签发、`providersSync` 重下发、mode/model 取会话当前值、原始 `systemPrompt` 与装配上下文**拼接不覆盖**，F24/D6/评审阻塞项 1）→ `acp:rebuild` RPC 同步等待 → **成功后**批量 `reverted: true`（`createdAt ≥ 目标轮次`，含目标轮次 input）+ notice + `session:checkpoint(reverted)` 信封；失败自动回退（复用 `git:checkpoint:revert` + `skipPreRevert: true` 还原 pre-revert 树，D7）+ **目标范围 `reverted=false` 幂等复位**（标记仅成功后写入、正常失败路径零操作；覆盖「标记已写响应未成」崩溃窗口，D20/建议 1）+ 尽力 `acp:resume`（载荷带**旧** `externalSessionId`——rebuild 失败不覆盖，D5/评审阻塞项 1；成功回 `idling` 提示可重试 / 失败按既有 resume 失败口径）+ `session:checkpoint(rebuild-failed)`；④ `undo`（校验 `isPreRevert && revertMode=CODE_ONLY && undoneAt=null`，同口径还原（`skipPreRevert: true`，D7/建议 1）→ 置 `undoneAt` + notice + `session:checkpoint(undone)`）；⑤ `recordCreated`（**幂等 upsert**（`{sessionId, turnSeq}` unique + `findOneAndUpdate($setOnInsert)`，仅首插者生效）+ 按 `turnMessageId` 回写 `AcpMessage.checkpointId`，D19）；⑥ `resolveGitRoot`（D4）与锁 helper；错误文案逐字对齐提案 §3.5 | 提案 §3.1.3/§3.5/§3.6/§5.2/§5.3/§5.4 |
| `servers/agent-api/src/services/checkpoint-context.ts` | 新增 | **前序轮次上下文装配（可复用模块，P1-6 Handoff 复用，D10 提案）**：只取目标轮次之前且 `reverted=false` 的消息（目标轮次 input 不混入），按轮装配 input/output 摘要；合并文本上限 32,000 字符（对齐 `Session.systemPrompt` 口径），超限**从最旧轮次起截断**（保留最近轮次），截断事实出参（记 notice/元数据） | 提案 §5.3/D10/D21 |
| `servers/agent-api/src/services/checkpoint-subscriber.ts` | 新增 | 订阅 Redis **`session:checkpoint:ingest`**（上报落库专用频道，评审阻塞项 2/D18）：原始 `created` 上报 → `recordCreated` **幂等 upsert**（`{sessionId, turnSeq}` unique 唯一键，多副本重复消费仅首次插入成功者生效，重复静默忽略，D19）→ **仅首插者**二次发布含 `checkpoint.id` 的 `created` 信封至 `session:checkpoint`（供 session-sse 转发）；注册于 `src/index.ts`（仿 `mcp-endpoint-subscriber` 注册 :77/:317） | 提案 §3.2/§3.3；D18/D19 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `addMessage`（:1918-1986）publish 的 input 载荷（:1977-1983）附 `checkpointTurnId`（= 新建 input 消息 `_id`，D3；**#720 队列派发同走 `addMessage` 自动同链路**）；② `mapMessage`（:2229-2252）增 `checkpointId`/`reverted` 输出；③ `delete()` 级联清单（:1696-1704）补 `SessionCheckpoint.deleteMany({ sessionId })` + 异步 `git:checkpoint:prune`（`keep=0`，不等待）；④ 会话关闭/归档触发 best-effort `git:checkpoint:prune`（提案 §5.5）；⑤ `sendSessionMessage` 落库前在途写拦截（锁存在性 → `REVERT_IN_PROGRESS`，与 resolver 侧检查二选一收口于此，D12） | 提案 §3.3/§3.5/§5.5 |
| `servers/agent-api/src/services/session-queue-dispatcher.ts` | 修改 | `tryDispatch`（:70）消费条件增在途写拦截（`session:revert-lock:{sessionId}` 存在 → 拒派发 `REVERT_IN_PROGRESS`，G7）；`recoverStaleDispatching`（:175）不受影响 | 提案 §3.3/§5.4 G7 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | 每连接订阅清单（:147-154）增订 `session:checkpoint`（sessionId 过滤同款）：分发增 `checkpoint:changed`（四 event 形态；`created` 携 `checkpoint` 全量、`reverted` 携 `revertedMessageIds`、`rebuild-failed` 携 `error`）；**仅转发含 `checkpoint.id` 的已落库信封**（原始 ingest 事件不透传前端，评审阻塞项 2/D18 防脏事件）；连接初态快照（:116-145）**不变**；`session_error`（:457-467）零触碰 | 提案 §3.4/D12 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 提案 §3.1 全量：两枚举 + 三类型 + 两 Payload 类型；`type AcpMessage`（:417 区）增 `checkpointId`/`reverted`；`extend type Query`（:655-684）增 `sessionCheckpoints`/`previewCheckpointRevert`；`extend type Mutation`（:868 区，队列 Mutation :733-742 之后）增 `revertSessionToCheckpoint`/`undoCheckpointRevert`（注释含错误码与语义约定逐字） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | ① 两个 Query resolver（归属校验同 `sessionMessages` :284-297，只读会话允许查看）；② 两个 Mutation resolver（仿 `sendSessionMessage` :694-736 / `cancelGeneration` :759-781：`SESSION_WRITE_ERROR_WHITELIST`（:33）白名单逐字透传 + 白名单外遮蔽 `internal error`；`ACP_REBUILD_FAILED` 走 payload `success=false` 不抛错）；③ `sendSessionMessage`（:694-736）在途写拦截调用；**不新增类型级 resolver**（`checkpointId`/`reverted` 经 `mapMessage` 直出，规避 `resolvers/index.ts:85-87` 登记陷阱，D13） | 提案 §3.1.3/§3.5；F9 |
| 测试（先红后绿，§5） | 新增/修改 | `services/checkpoint-service.test.ts`（新增，T-CKS\*）、`services/checkpoint-context.test.ts`（新增）、`services/checkpoint-subscriber.test.ts`（新增，T-CKM\*）、`services/session.test.ts`（修改：`checkpointTurnId` / `mapMessage` / 级联 / prune 触发）、`services/session-queue-dispatcher.test.ts`（修改：G7 拦截）、`services/session-sse.test.ts`（修改，T-CKE\*）、`graphql/resolvers/session.test.ts`（修改，T-CKG\*）、`graphql/schemas/session.test.ts`（修改，T-CKSEQ1）、`migrations/036-session-checkpoints.test.ts`（新增） | TDD §4.1 |

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合，无计费、无管理面诉求（提案 §1.3）。

#### cloud-controller（零改动）

无改动。理由：快照/回滚经 controller-api 标准 Socket.IO 与 Redis 通道承载，与云电脑 `/worker` 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与）。

### 3.3 frontend

#### agent-web（回滚入口 + 影响预览弹窗 + reverted 折叠 + 回填重发）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION_MESSAGES`（:318-332）与 `GET_SESSION`（:149-289）消息选择集增 `checkpointId`/`reverted`；新增 `SESSION_CHECKPOINTS`（快照列表）与 `PREVIEW_CHECKPOINT_REVERT`（影响预览全字段：files/三计数/partial/skippedPaths/headAdvanced/commitsSince） | 提案 §3.1 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `REVERT_SESSION_TO_CHECKPOINT`（返回 `success/preRevertCheckpointId/restoredPromptText/error`）/ `UNDO_CHECKPOINT_REVERT`（命名与形态对齐 `SEND_SESSION_MESSAGE` :283-295 / `CANCEL_GENERATION` :297-301） | 提案 §3.1.3 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | `pnpm run graphql:codegen` 再生成（禁止手改；`graphql:check` + `tsc -b` 门禁） | frontend-rules L1 |
| `apps/agent-web/src/components/session/RevertConfirmDialog.tsx` | 新增 | 回滚确认弹窗（复用 `components/ui/confirm-dialog.tsx` 破坏性二次确认范式）：`PREVIEW_CHECKPOINT_REVERT` 影响预览（modified/added/deleted 分组 + 数量统计 + `partial` 时 `skippedPaths` 提示「被跳过文件不会被删除或覆盖」+ `headAdvanced` 时「快照后已有 N 个新提交，回滚仅还原文件内容」提示）；模式切换「仅回滚代码」/「回滚代码与对话（可修改重发）」+ 模式说明；确认按钮文案随模式变化；**预览不可用（`CHECKPOINT_PREVIEW_UNAVAILABLE`）提示并 `confirmDisabled` 禁确认**；长路径 `min-w-0`/`truncate`/`wrap-anywhere` 防溢出（ui-ux-standards §5.3） | PRD 功能点 2；提案 §5.6 |
| `apps/agent-web/src/components/session/MessageActions.tsx` + `MessageItem.tsx` | 修改 | 回滚入口：`MessageItem`（:156 `showMessageActions` 条件）扩展——user 消息（`isUser`）且 `checkpointId` 非空时渲染「回滚到此轮次」入口（沿用悬浮显现约定 `MessageActions` :29-32）；`MessageActionsProps`（:4-9）增 `onRevertTurn?`；无快照消息不渲染（历史消息零入口）；`checkpoint:changed(created)` patch 后入口免刷新出现 | PRD 功能点 2；提案 §5.6 |
| `apps/agent-web/src/components/session/group-messages.ts` | 修改 | `AcpMessage` 接口（:3-12）增 `checkpointId?: string \| null` 与 `reverted?: boolean` | 提案 §3.1.2 |
| `apps/agent-web/src/components/session/RevertedBlock.tsx` | 新增 | 连续 `reverted: true` 消息折叠区块「已回滚 N 条消息（点击展开查看）」（**含目标轮次 input**，N = 标记消息总数；复用 `AcpCard` 受控折叠（:96-107）+ `MessageList` `expandedOverrides` 模式）；展开后走既有 `renderGroup` 渲染，历史不丢失 | PRD 功能点 4；提案 §5.6 |
| `apps/agent-web/src/components/session/MessageList.tsx` | 修改 | `timelineItems` 归并（:314-339）处将连续 `reverted` 消息段（含组/终端/交互条目）聚合渲染为 `RevertedBlock`；回滚/撤销留痕走既有 `NoticeCard`（notice 一条一卡，`group-messages.ts:174-177`） | 提案 §5.6 |
| `apps/agent-web/src/stores/prompt-composer.ts` + `components/session/InputBox.tsx` | 修改 | 原消息回填通道（D13 提案 imperative 口径）：`PromptComposerApi`（:23-32）增 `setText(text: string)` 外部回填动作（注册表 `composerStores`（:34）同款）；`InputBox` 经 `usePromptComposer`（:83-84）订阅一次性消费（`setInput` + 既有草稿写回（:160-167）口径不变）；**不做受控化重构**（规避 IME/草稿陷阱，frontend-rules） | PRD 功能点 4；提案 §5.6/D13 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① `useMutation` 批量声明区（:530-548）增 `revertSessionToCheckpoint`/`undoCheckpointRevert` 与 `handleRevertTurn`/`handleUndoRevert`；② SSE 分支链（:808-1075）增 `checkpoint:changed`：`created` → 按 `checkpoint.turnMessageId` **局部 patch 消息 `checkpointId`**（幂等：消息未达时缓存 patch、消息到达时套用）+ 刷新快照；`reverted`/`undone` → 按 `revertedMessageIds` patch `reverted` 标记 + notice 刷新；`rebuild-failed` → toast + 还原折叠态；③ 挂载 `RevertConfirmDialog`（底部弹窗区 :1695-1707 同款）；④ 完成反馈 `sonner` Toast：`CODE_ONLY` 附「撤销回滚」action（`toast.success(..., { action: {...} })`——新先例，D14），`CODE_AND_CONVERSATION` 完成后 `getPromptComposer(id).setText(restoredPromptText)` 回填；⑤ `GET_SESSION` 初始化消费 `reverted`（:739-756 一次性初始化 effect） | 提案 §5.6/§3.4 |
| `apps/agent-web/src/hooks/useSessionStream.ts` | 修改 | `switch (data.type)`（:52-77）增 `checkpoint:changed` 分支（对齐 `queue:*` no-op/转发注释口径，节点活动视图同口径） | 提案 §3.5 |
| 测试（先红后绿，§5） | 新增/修改 | `__tests__/MessageActions.test.tsx`（修改：user+`checkpointId` 入口显隐）、`__tests__/MessageList.revert.test.tsx`（新增：折叠/展开、含目标轮次、notice 留痕）、`RevertConfirmDialog.test.tsx`（新增：预览分组/模式切换/**禁确认**）、`RevertConfirmDialog.browser.test.tsx`（新增：真实交互 + 长路径 `expectNoHorizontalOverflow`）、`InputBox.test.tsx`（修改：`setText` 回填一次性消费，既有 T-SESS-IN 断言零回归）、`__tests__/SessionView.revert.test.tsx`（新增：`created` patch 幂等、`revertedMessageIds` patch、Toast action 撤销） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：管理后台无会话对话场景（PRD 目标页面均在 agent-web 会话页）。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **唯一迁移** `036-session-checkpoints.ts`：`ensureIndex` 幂等创建 `{sessionId,1,turnSeq:-1}` 与 `{sessionId,1,turnMessageId:1}`（新集合无回填，§6） |
| 部署 | 无新增服务/端口/入口；全部经既有 GraphQL/SSE/Redis/Socket.IO 鉴权链路；发布顺序见 §7.1（agent-gear → controller-api → agent-api → agent-web） |
| Aspire | 编排零变更（无新容器、无新 env 注入） |
| 日志 | `component: 'git-checkpoint'`（pino 契约口径）：快照捕获成功 / 降级跳过（`partial`/非 Git/超时）、预览成功/不可用、回滚发起/成功/失败、pre-revert 自动回退、ACP 重建失败、undo 消费、prune 清理各 `info`/`error` 至多一次（含 `sessionId`、`turnSeq`、`changedFilesCount`、`durationMs`）；捕获细节 `debug`；错误进 `err` 字段；**提示词原文（`restoredPromptText`）与代码内容零日志**，路径按 `REDACT_PATHS` 脱敏（`contracts/observability.md` §6） |
| 链路 | 快照捕获与回滚编排入口各 1 个 span（低频链路）；Redis 发布经 `publishJson` 携带 `_meta.traceparent`（`middleware/publish.ts:13-15`）；Socket.IO 回调/timer 回调入口显式 `runWithLogContext` 保上下文延续（backend-rules 口径） |
| 指标 | 快照捕获成功率 / `partial` 率 / 捕获耗时分布、回滚发起数（按模式）/ 成功率 / 失败自动回退次数、ACP 重建成功率、预览不可用率、prune 清理数量（埋点位置按提案 §7.3） |
| 环境变量 | **零新增**（D15：单文件 50MB、总文件 5,000、捕获超时 5s、RPC 轮询 30×1s、结果键 EX 60、Redis 锁 EX 120、上下文截断 32,000 字符、`skippedPaths` 平台截断 100、保留上限 50 均取代码常量对齐提案冻结值） |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/session-checkpoint.test.ts` | 新增 | API-CK\* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261208-feat-git-checkpoint-revert-api-spec.md]]） | 提案 §9 |
| `tests/api/src/agent-api/` fake controller 扩展 | 修改/新增 | fake `git:checkpoint:*` 应答（`preview`/`revert`/`prune` result、`git:checkpoint:created` 上报 helper、失败/超时/慢应答变体、`preRevert` 回执构造）与 `acp:rebuild` 应答（成功/失败/不应答变体）、`acp:resume` 兜底应答、`git:check` 带 `topLevel` 回执（G4）；对齐 `worktree.test.ts:63-131` `registerFakeController`、`session-queue.test.ts:180-270` `FakeController` 变体样板与 `acp-baseline-fix.test.ts:160-192` `openSse` | api-spec §2.3 |
| `tests/e2e/src/session-checkpoint.spec.ts` | 新增 | E2E-CK1 CODE_ONLY 回滚 + 撤销黄金路径；E2E-CK2 CODE_AND_CONVERSATION 回滚 + 回填重发闭环；共 ≤2 条（`isolated` project，对齐 `session-chat.spec.ts:8-31` fake controller 样板） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿（§5 回归行） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-CKSEQ1）→ Phase 0 先红（schema 未改即红）。
  - `CheckpointHandler`（T-CKH\*）→ Phase 1 先红：零污染逐字断言（捕获前后 `git status --porcelain` / `git diff --cached` / `HEAD` / `git log` 不变）、trailer 全量读写、partial 双形态（tracked/untracked 被跳过文件原样保留）、五步还原与索引语义（`git diff --cached` 为空）、边界与符号链接逃逸、HEAD 已推进、prune 保留窗口。
  - bridge/socketio（T-CKB\*）→ Phase 1 先红：捕获钩子 best-effort（失败不阻塞 prompt）、`prependContextBlocks` 首轮注入且不落消息流。
  - controller-api（T-CKC\*）→ Phase 2 先红：`rebuildSession` 瞬态状态机（成功收敛 `idling`、失败置 `disconnected` **绝不写 `ended`**）、结果键回流、`checkpointTurnId` 透传。
  - agent-api 服务层（T-CKM\*/T-CKS\*）→ Phase 3 先红：守卫矩阵 G1~G7 逐场景逐字文案、双模式编排、`reverted` 标记范围（**含目标轮次 input**）、undo 校验（`UNDO_NOT_SUPPORTED`/防重复撤销）、上下文装配过滤与 32,000 截断、G4 双通道判定、失败零分裂兜底全链。
  - GraphQL/SSE（T-CKG\*/T-CKE\*）→ Phase 4 先红：权限矩阵、错误白名单、四 event 形态、`session_error` 零串线、连接初态不推。
  - 前端（T-CKW\*/T-CKWB\*）→ Phase 5 先红：入口显隐、弹窗预览与禁确认、折叠/展开、回填一次性消费、`created` patch 幂等、长路径溢出防御。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如 `CheckpointHandler` 先落单机 Git plumbing，G4 top-level memo 后置到服务层）。
- **重构**：全绿后收敛单一来源——Git 调用收口 `execGit` + `shellQuote`（不复制转义实现）、预览/还原共用「临时索引建树」helper、错误文案收口常量表、前端状态文案单源（`status-matrix.ts` 不新增矩阵（回滚非状态机），Toast/弹窗文案集中常量）。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：`AcpMessage` 增 `checkpointId`/`reverted` 后全局检索既有 `mapMessage`/GraphQL/SSE 断言基线回填；`sendSessionMessage` / 队列 / 纠偏存量断言不改（零回归红线）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 5 文件），实现期**以代码为准回写**（把预对齐标注核对为代码事实，字段/事件名与实现逐字核对）：

- **50-会话与交互**（`00-上下文概览.md`「轮次级代码快照与回滚」节 + `01-聚合与实体.md`「SessionCheckpoint」节与 `AcpMessage` 增量字段）：字段级明细、`reverted` 标记范围、还原五步与索引语义、守卫矩阵 G1~G7、`session:checkpoint`/`session:checkpoint:ingest` 信封与 SSE `checkpoint:changed` 四形态 → 按实现逐字核对回写；**计划期已同步（PR #732 第二轮复审）**：`session:checkpoint:ingest` 频道拆分（D18）、`{sessionId,turnSeq}` unique 幂等落库（D19）、`reverted` 成功后标记 + 兜底幂等复位（D20）、`acp:rebuild` 全量运行时配置与 `externalSessionId` 切换语义、`skipPreRevert` 已写入领域模型 5 文件，实现期核对为代码事实。
- **30-控制器**（`00-上下文概览.md`「Git 快照与回滚命令族」「同会话热重建命令」节）：命令载荷字段逐字核对（**`git:checkpoint:preview` 载荷含 `commitSha`/`baseHeadSha`（PR #732 提醒 1）**、revert `skipPreRevert`、prune `preserveTurnSeqs`、`git:check` 加性 `topLevel`、`acp:rebuild` 全量配置/`externalSessionId`/`systemPrompt` 拼接）回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：轮次快照 / pre-revert / 回滚到此轮次 / 已回滚消息术语与集成事件清单（`session:checkpoint`、SSE `checkpoint:changed`、`acp:rebuild`）→ 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **CK**（checkpoint）：`T-CKSEQ/CKH/CKB/CKC/CKM/CKS/CKG/CKE/CKW/CKWB*` 单测 / `API-CK*` API 集成 / `E2E-CK1/2` E2E；已检索全仓无编号冲突（F18）。方法组合沿用「fake controller 全链路 stub + 真实 Mongo/Redis + SSE 接收」分层覆盖（Test Pitfalls：fake 需带延迟/不应答变体暴露竞态）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-CKSEQ1 | schema 双写守卫 | 契约↔`schemas/session.ts` 双向同现（两枚举取值、三类型+两 Payload 字段集、Query/Mutation 签名、`AcpMessage.checkpointId`/`reverted`、Mongoose enumValues 三方比对）；**先红** |
| 单测（CheckpointHandler） | T-CKH1 | 零污染捕获 | 捕获前后 `git status --porcelain`/`git diff --cached`/`HEAD`/`git log` 逐字节不变；untracked 纳入快照、`.gitignore` 遵循；非 Git 目录静默跳过（不报错不上报） |
| 单测 | T-CKH2 | 降级与 partial | 单文件 >50MB 跳过 + `partial` + `skippedPaths`；5,000 文件截断 `partial`；5s 超时降级；**trailer `zag-skipped:` 全量读写往返**（超出平台 100 条截断部分仍可恢复） |
| 单测 | T-CKH3 | 预览计算 | 临时索引建当前磁盘树（含 untracked）→ `diff-tree` 三类变更准确；`skippedPaths` 从 trailer 读取；`headAdvanced`/`commitsSince` 口径 |
| 单测 | T-CKH4 | 五步还原 | modified/added/deleted 准确还原；显式删除清单；untracked 清理仅限目标树不存在者；**索引语义**（还原后 `git diff --cached` 为空、差异呈未暂存）；HEAD/提交历史不动；`skipPreRevert: true` 变体跳过 pre-revert 捕获且失败恢复至调用方起点（D7） |
| 单测 | T-CKH5 | skippedPaths 排除 | tracked 与 untracked 两种被跳过文件还原/清理后**原样保留**；trailer 完整清单兜底（平台截断 100 场景不误删） |
| 单测 | T-CKH6 | 边界安全 | 路径穿越（`../`）与符号链接逃逸逐路径 `realpath` 拒绝；还原严格限定 `worktreePath ?? cwd` 内 |
| 单测 | T-CKH7 | HEAD 已推进 / prune | `baseHeadSha ≠ HEAD`：不移动 HEAD、不回退提交、`headAdvanced`/`commitsSince` 正确；prune keep 上限与 `preserveTurnSeqs` 保留、`keep=0` 全清 |
| 单测（bridge/socketio） | T-CKB1~2 | 捕获钩子 | `processPrompt` 出队执行前捕获（含 `inputQueue` 补发路径）；失败/超时静默不阻塞 `adapter.prompt`；`checkpointTurnId` 回带上报 |
| 单测 | T-CKB3 | 双路径注入 | `prependContextBlocks` 首轮 prompt 前置且一次性清空；能力位命中走 `systemPrompt`（`supportsSystemPrompt()` 门控）；注入块不落消息流 |
| 单测（controller-api） | T-CKC1~2 | rebuild 生命周期 | 成功：瞬态 `running` → 收敛 `idling`（无 `promptCompleted`）**且 `Session.externalSessionId` 写回新 `acpSessionId` + Redis 缓存刷新**；失败/超时：置 `disconnected` **不写 `ended`**、不广播终止态、**旧 `externalSessionId` 不被覆盖**；结果键 `acp:rebuild:{requestId}` 双分支 |
| 单测 | T-CKC3 | 转发与透传 | `git:checkpoint:*` 三 handler 结果键；`checkpointTurnId` 全链路透传（`handleInputMessage` → `forwardToController`） |
| 单测（agent-api 服务） | T-CKS1 | 守卫矩阵 G1~G5 | 非归属 `Session not found` 逐字；只读六场景 `session is ended` 逐字（`WORKGROUP_MEMBER_FAILED` 照拒）；非 `idling` `SESSION_NOT_IDLING`；目标非法 `checkpoint not found`/`checkpoint is not revertible` |
| 单测 | T-CKS2 | G4 共享仓库 | 归一化路径前缀（`/repo` vs `/repo/packages/foo`）+ top-level 通道（兄弟子目录同根）双判定；Worktree 会话豁免；`git:root:*` memo 命中不重复 RPC |
| 单测 | T-CKS3 | G6/G7 锁与拦截 | 并发双回滚恰一执行；持锁期间 `sendSessionMessage`/队列派发 `REVERT_IN_PROGRESS`；锁续期与释放校验 token |
| 单测 | T-CKS4 | 双模式编排 | CODE_ONLY：notice（含撤销入口）、零消息标记；CODE_AND_CONVERSATION：`reverted` 批量**含目标轮次 input**（`createdAt ≥ 目标轮次`，**仅重建成功后写入**）、notice、`restoredPromptText` 缺失降级 `null`；`acp:rebuild` 载荷全量运行时配置重派生 + `systemPrompt` 拼接（原在前） |
| 单测 | T-CKS5 | 零分裂兜底 | 重建失败：回退 pre-revert（复用 revert RPC + `skipPreRevert: true`）、**目标范围 `reverted=false` 幂等复位**（未标记场景零操作、预置半量标记场景全复位）、`acp:resume` 兜底（载荷带旧 `externalSessionId`）成功回 `idling` / 失败落既有 resume 失败终态；`rebuild-failed` 信封 |
| 单测（落库幂等） | T-CKM1~2 | ingest 幂等 | 同一 `git:checkpoint:created` 重复投递（多副本广播）→ 唯一键冲突忽略、**单条文档 + 单条 SSE 信封**（仅首插者发布）；`turnMessageId` 回写不重复；`session:checkpoint:ingest` 与 `session:checkpoint` 频道互不串线 |
| 单测 | T-CKS6 | undo 校验与消费态 | `CODE_ONLY` undo 还原 + `undoneAt` 置位防重复；`CODE_AND_CONVERSATION` `UNDO_NOT_SUPPORTED`；已消费 `checkpoint not found` |
| 单测（上下文装配） | T-CKS7~8 | 装配口径 | 只取目标轮次之前且 `reverted=false`（目标轮次 input 不混入）；32,000 字符从最旧截断 + 截断事实出参 |
| 单测（GraphQL/SSE） | T-CKG1~3 | 权限与错误 | 归属/只读/状态矩阵；`SESSION_WRITE_ERROR_WHITELIST` 白名单外遮蔽 `internal error`；`CHECKPOINT_PREVIEW_UNAVAILABLE` 等错误码逐字；`resolvers/index.ts` 无新增类型级 resolver |
| 单测 | T-CKE1~2 | checkpoint:changed | 四 event 形态载荷；`revertedMessageIds` 局部 patch；**不透传未落库原始事件**（仅含 `checkpoint.id` 的信封转发，D18）；与 `session_error` 零串线；连接初态不推（`history → status → subagents` 不变） |
| 前端（unit） | T-CKW1~3 | 入口/折叠/回填 | user+`checkpointId` 入口显隐（无快照零入口）；`RevertedBlock` 折叠/展开（含目标轮次）；`setText` 一次性回填消费（草稿口径不变） |
| 前端 | T-CKW4~6 | 弹窗/Toast/patch | 预览分组与模式切换、**预览不可用禁确认**、`headAdvanced`/`partial` 提示；Toast action 撤销（仅 CODE_ONLY）；`created` patch 幂等（事件先于消息缓存后套用） |
| 前端（browser） | T-CKWB1~2 | 交互与溢出 | 弹窗真实交互闭环；长路径/长消息窄视口 `expectNoHorizontalOverflow`（`grid-cols-1`+`min-w-0`+`wrap-anywhere` 三件套） |
| API 集成 | API-CK\* | 见独立 spec | [[20261208-feat-git-checkpoint-revert-api-spec.md]] §4（API-CK1~25） |
| E2E | E2E-CK1 | CODE_ONLY 黄金路径 | 回滚 → notice + 撤销回滚闭环（`isolated`） |
| E2E | E2E-CK2 | CODE_AND_CONVERSATION 黄金路径 | 回滚 → 折叠 + 运行时重建 + 原消息回填重发（`isolated`） |
| 回归 | 既有全量 | 零回归 | `sendSessionMessage`/队列/纠偏存量测试全绿；`worktree.test.ts` `git:worktree:*` 全绿；`git:check` 加性 `topLevel` 不破坏既有消费方；`session_error` configId 链路零影响；空闲态发送/停止行为逐字不变 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261208-feat-git-checkpoint-revert-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessioncheckpoints`（全新） | agent-api 唯一写方（controller-api / agent-gear 不读不写） | 不存在 | 提案 §4.1 全字段（`sessionId`/`turnMessageId`/`turnSeq`/`commitSha`/`treeSha`/`baseHeadSha`/`changedFilesCount`/`partial`/`skippedPaths`(≤100 展示)/`isPreRevert`/`revertMode`/`undoneAt` + timestamps）；索引 `{sessionId:1, turnSeq:-1}` **unique**（幂等落库，D19）、`{sessionId:1, turnMessageId:1}`；无 userId/tenantId 不挂租户插件 | **迁移 036** `ensureIndex` 幂等创建（无回填） |
| `acpmessages.checkpointId` / `acpmessages.reverted` | 不变（agent-api / controller-api 写） | 不存在 | 新增字段（`checkpointId: ObjectId` 默认 null；`reverted: Boolean` 默认 false）；**无索引**（提案 §4.1）；`reverted` 批量更新按文档维度 `updateMany`，不改写消息内容 | 无（Mongoose schema 增量，Mongo 无迁移） |
| `sessions` | 不变 | 不变 | 零触达（`Session.status` 语义不变；`acp:rebuild` 瞬态复用既有取值 `running`/`idling`/`disconnected`） | 无 |

**迁移执行顺序**：

1. `SessionCheckpoint` 模型与 `AcpMessage` 增量字段落地（agent-api 单服务）。
2. **迁移 036**（`ensureIndex` 幂等创建两索引，其一 unique；新集合 autoIndex 开/关均安全；无回滚脚本——新集合留库无害，索引无需 drop）。**迁移编号注意（建议 2）**：`origin/main`（af540c48）已含 #720 的 `035-session-queued-prompts.ts`，本迁移定 **036** 无跳号；若后续合入顺序变化导致 036 被其他需求占用，落地时按迁移目录最大编号 +1 重排并同步 `component` 命名。
3. `checkpoint-service` / `checkpoint-context` / `checkpoint-subscriber` 服务层落地（Phase 3）→ GraphQL/SSE（Phase 4）。
4. 会话删除级联接线（`Session.delete()` 补 `SessionCheckpoint.deleteMany` + prune 触发）。
5. 前端（Phase 5）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 四文件 + `git:check` 加性字段与实现双写全等，T-CKSEQ1 先红后绿）；全量单测 + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `pnpm --dir apps/agent-web run graphql:check` 全绿（servers 包无 lint 脚本，以 `tsc` build 为准）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-gear**（快照捕获/预览/还原/prune + `acp:rebuild` 执行；旧平台不下发新命令，零行为变化）；
   2. **controller-api**（`git:checkpoint:*` 转发 + `git:checkpoint:created` 中继 + `rebuildSession` 生命周期；旧 agent-gear 收不到/不应答新命令由结果键超时兜底，不阻塞）；
   3. **agent-api**（迁移 036 + `sessioncheckpoints` + `CheckpointService`/GraphQL/SSE + `checkpointTurnId` 下发；对旧 controller-api `checkpointTurnId` 被丢弃时 `turnMessageId=null` 降级落库（该轮无入口），零报错）；
   4. **agent-web**（入口/弹窗/折叠/回填 + `checkpoint:changed` 消费；对旧 agent-api 提前发布会因请求新字段报错，必须最后发）。
3. **无灰度开关**：入口由用户显式操作触发，快照捕获为 best-effort 静默增强；回滚止损即版本回退（§7.2）。
4. **验证冒烟**：① Git 会话连发多轮，`git log`/`git status`/暂存区零变化、每轮消息出现「回滚到此轮次」；② CODE_ONLY 回滚准确还原 + notice + 撤销回滚恢复；③ CODE_AND_CONVERSATION 折叠（含该轮）+ 重建 + 回填重发；④ `running`/共享仓库（含子目录）/只读场景拦截文案正确；⑤ 预览不可用禁确认；⑥ 非 Git 会话零入口零打扰；⑦ 发送/队列/纠偏零回归。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api → controller-api → agent-gear（与发布相反；**前端必须先退**——旧 agent-api 无新字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无 `checkpoint:changed` 消费分支（`useSessionStream` default warn 忽略）且无入口即无请求；旧 agent-gear 无 `git:checkpoint:*`/`acp:rebuild` handler（命令被忽略，新 agent-api 操作超时走失败口径）；旧 controller-api 丢弃 `checkpointTurnId`（降级 `turnMessageId=null`）；旧 agent-api 不发新命令（agent-gear 捕获上报被旧 socketio 忽略，无副作用）。
- **数据兼容**：`sessioncheckpoints` 回退后无人读写，留库无害（元数据审计留存）；`acpmessages` 两新字段为增量，旧消费方忽略；迁移 036 仅建索引，无需回滚脚本。
- **运行期止损**：无独立开关（D15）；如需紧急静默，回退 agent-web 即切断入口（存量快照保留不清理不丢失）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'git-checkpoint'`；捕获成功/降级、预览不可用、回滚发起/成功/失败、自动回退、重建失败、undo、prune `info`/`error` 各至多一次（`sessionId`/`turnSeq`/`changedFilesCount`/`durationMs`）；捕获细节 `debug`；错误进 `err`；**提示词原文与代码内容零日志、路径走 `REDACT_PATHS`**（脱敏红线）。
- **指标口径**（提案 §7.3）：捕获成功率 / `partial` 率 / 耗时分布、回滚发起数（按模式）/ 成功率 / 失败自动回退次数、ACP 重建成功率、预览不可用率、prune 清理数量。
- **告警口径**：① ACP 重建失败率突增（Harness 拉起异常）；② 失败自动回退次数突增（还原链路异常）；③ `CHECKPOINT_PREVIEW_UNAVAILABLE` 突增（控制器离线/慢）；④ 快照捕获失败率突增（Git 环境异常）；⑤ `REVERT_IN_PROGRESS` 拒绝突增（并发误用或锁泄漏——锁 TTL 120s 自动过期兜底）。
- **不变量看护**：捕获零污染（`git status`/暂存区/HEAD 不变）；被跳过文件绝不覆盖/删除；`acp:rebuild` 全程不写 `ended`（MCP endpoint 不吊销）；还原从不移动 HEAD、不产生提交；`reverted` 折叠留痕不物理删除消息；`session_error` 保持 configId 专用零串线。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 单文件 50MB、总文件 5,000、捕获超时 5s、RPC 轮询 30×1s、结果键 EX 60、Redis 锁 EX 120、上下文截断 32,000 字符、`skippedPaths` 平台截断 100、保留上限 50、`git:root` memo EX 3600 均取代码常量（提案冻结值，D15）；如后续需运行期调整再按 UPPER_SNAKE_CASE 补 env |
| `MONGODB_URI` / `REDIS_URL` | agent-api | 复用 | — | `sessioncheckpoints` 持久化 / `session:checkpoint`·`session:command`·`session:message`·`session:status` 通道 + `session:revert-lock:*`/`git:root:*` 键 |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | Git 调用纪律分裂：`git-handler.ts` 用 `exec` shell 字符串 + `{cwd}` 选项（:22/:31/:32）**无转义**；`worktree-handler.ts` 用 `git -C "<path>"`（:155/:333/:360/:386）且用户可控值经私有 `shellQuote`（:27-29）转义（`commit(path, message)` 的 message 例外未转义 :387）→ 新 `CheckpointHandler` 需自带统一 `execGit` + `shellQuote`（D1） |
| F2 | `bridge.ts` prompt 链：`sendInput`（:826-832，非 idle 入 `inputQueue`）→ `processPrompt`（:870-928，`adapter.prompt` :891）；`inputQueue` 三出队点 :864-866（state 边沿）/:917-919（v2 出错）/:1241-1245（`flushInputQueue`，start :402 / fork :495 后调用）→ 捕获钩子须覆盖全部出队路径（D2 落 `processPrompt` 入口天然全覆盖） |
| F3 | 能力门控：`supportsSystemPrompt()`（:1012-1026，v1 `sessionCapabilities.systemPrompt` / v2 `session.systemPrompt`）→ `resolveSystemPrompt()`（:1028-1039）未声明返回 undefined；`AcpBridgeOptions.systemPrompt`（:69-70/:265/:339）；`acp:start` 载荷 `systemPrompt`（socketio-client :215-216）经 `options.includeSystemPrompt && data.systemPrompt` 透传（:918-919）→ `acp:rebuild` 的 `context.systemPrompt` 可复用同通道 |
| F4 | socketio-client `git:*` 命令族分发（:1783-1838，统一 `handler.xxx → socket.emit('<事件>:result', {requestId, ...})`）；`runAcpBridgeStart`（:858-1059）已含「旧 bridge 替换」（:883-892）；`bridge.stop({silent})`（:510-538）+ `silentStop` 抑制 `acp:stopped`（:285/:1701-1704）→ 热重建静默停旧现成 |
| F5 | controller-api：`dispatchCommand`（session-command.ts :174-267）；worktree-service `emitToController`（:20-30）+ 结果键 `redis.set(..., 'EX', 60)`（:96-124）；`registerPendingRequest` 30s（acp-session-manager :2742-2767）；`stopSessionWithAck` 写 `ended` + `publishStatus('ended')`（:2848-2852）；`startSession` 失败置 `ended`（:415-421）；`resumeSession` 失败置 `ended`（:2021-2029）→ **`acp:stop`/失败路径写 `ended` 是热重建必须绕开的既有语义** |
| F6 | MCP 吊销链：`McpEndpointRevokeSubscriber`（agent-api `mcp-endpoint-subscriber.ts` :22-67）订阅 `session:status`、`TERMINAL_STATUSES = {'ended','removed'}`（:7-8）→ `acp:rebuild` 全程不产生 `ended`/`removed` 即不吊销；`session-lifecycle-subscriber` 仅 `removed`/`idleEdge` 消费（:82-102） |
| F7 | agent-api 校验链：`assertSessionWritable`（session.ts :336-340）→ `assertControllerWritable`（:343-349，统一 `'session is ended'`）；`resolveReadOnlyReason` 只读六场景（:375-439）；`SESSION_WRITE_ERROR_WHITELIST`（resolvers/session.ts :33）；`sendSessionMessage` resolver（:694-736）；`cancelGeneration`（session.ts :1314-1327） |
| F8 | input 消息链路：`addMessage`（session.ts :1918-1986）→ publish `session:message`（:1977-1983，载荷 `{sessionId, message: {...mappedMessage, parts?}}`）→ controller-api `handleInputMessage`（session-command.ts :269-276，签名 `{id, type, content, parts?}`）→ `forwardToController`（acp-session-manager :2194，载荷 `{type, content, parts}`）→ agent-gear `socket.on('acp:message')`（socketio-client :1438-1443）→ `bridge.sendInput` → **`checkpointTurnId` 须逐跳加性扩展（D3）** |
| F9 | `mapMessage`（session.ts :2229-2252）输出字段清单（无 `checkpointId`/`reverted`）；`delete()` 级联（:1696-1704，现 6 集合 + `redis.del`）；migrations 最大编号 **035**（`035-session-queued-prompts.ts`）；`ensureIndex`（index-utils.ts :63-93）；生产 `autoIndex=false` 纪律；`resolvers/index.ts:85-87` 类型级 resolver spread 登记陷阱 |
| F10 | SSE 面：每连接订阅清单（session-sse.ts :147-154，含 `session:queue` :154）；`session:plan` → `plan:changed`/`plan:removed` 分发先例（:168-184）；`session:queue` 分发（:221-246）；连接初态 `history → status → subagents`（:116-145）；`broadcastSessionError` configId 专用（:457-467） |
| F11 | 队列拦截挂点：`session-queue-dispatcher.ts` `onIdleEdge`（:65）/`tryDispatch`（:70）/`recoverStaleDispatching`（:175）；`KeyedMutex`（services/keyed-mutex.ts）per-session 串行；`session-lifecycle-subscriber.ts` 边沿判定（:82-102） |
| F12 | 能力快照 26 项（`capabilities.ts` `FEATURE_IDS` :82-109，`session.systemPrompt` declared 判定 declaredMapV1 :216）；agent-api 侧 `Session.agentCapabilities` 快照（session 模型）可判能力位，但运行时权威在 bridge（D6） |
| F13 | 前端消息链：`MessageItem.tsx:156` `showMessageActions` 仅 assistant 文本；`MessageActions.tsx:4-53`（两复制按钮 + hover 显隐 :29-32）；`group-messages.ts:3-12` `AcpMessage` 接口、notice 一卡不合并（:174-177）；`MessageList.tsx` `timelineItems` 归并（:314-339）、`expandedOverrides` 折叠（:394-421）、`renderGroup`（:443-593）；`AcpCard` 受控折叠（:96-107）；`NoticeCard`（severity 三级） |
| F14 | `InputBox.tsx`：props（:31-57）、**无 imperative handle**（`textareaRef` 为 `useState` :78）、草稿 localStorage（:59-118）；外部通道仅 `prompt-composer` store（`stores/prompt-composer.ts` 注册表 :34、`getPromptComposer` :70-77、`appendPart` 先例 SessionView :338-347）→ 回填走 store `setText` 扩展（D12） |
| F15 | `SessionView.tsx`：SSE 分支链（:808-1075，`plan:changed` 原位替换先例 :989-1008、`queue:*` :1009-1051）、useMutation 区（:530-548）、一次性初始化 effect（:739-756）、底部弹窗区（:1695-1707）；`useSessionStream.ts` switch（:52-77）仅节点活动视图消费 |
| F16 | 全仓无 `toast(..., { action })` 先例（sonner 支持；最近似 `toast.error(..., {description})` SessionView :1105-1124）；`ConfirmDialog`（components/ui/confirm-dialog.tsx :12-24，`confirmDisabled` 现成） |
| F17 | tests/api 基建：fake controller 样板（`session.test.ts:169-212` 注册 / `worktree.test.ts:63-131` `git:*` 应答模式 `client.on('git:X', req => emit('git:X:result', {requestId, ...}))`）；`FakeController` 变体（`session-queue.test.ts:180-270`，`startDelayMs`）；`openSse`（`acp-baseline-fix.test.ts:160-192`）；`watchRedis`（`session-experience-support.ts:402-445`）；只读夹具 `seedLocalSession`/`seedCloudController`（`session-readonly.test.ts:347-405`/`:51-108`）；`createFrontUser`（`support/front-users.ts:117-120`） |
| F18 | 测试编号空间：`T-CK*`/`API-CK*`/`E2E-CK*` 全仓检索无冲突；`tests/api` 惯例 `it('API-XXn: …')` + 计划文档镜像编号；E2E `@smoke` 现 25 条（不扩充） |
| F19 | `git-handler.check`（:20-59）无 `topLevel`；`git:check` 契约（agent-session-websocket.md §3.6/§3.7）回执字段 `isGitRepo/currentBranch/branches/defaultBranch/error`——加性 `topLevel` 兼容（D4） |
| F20 | notice 落库形态：controller-api `handleNotice`（acp-session-manager :1411-1434，`AcpMessage.create({direction:'output', type:'notice', content})`）+ `normalizeNotice`（session-plan-normalizer :274-286：`{sessionUpdate:'notice', severity, title, description}`）；前端 `NoticeCard` 解析同构 → agent-api 直插 notice 须同构 content（T-CKS4 断言） |
| F21 | `Session.status` 六态（session 模型 :23）；运行态写方为 controller-api CAS（acp-session-manager `handlePromptStart`/`handlePromptComplete`/`handleSessionState`）；`resume` 允许 `disconnected`（backend-rules「状态机放宽」先例）→ 重建失败置 `disconnected` 可被 `acp:resume` 兜底（D5） |
| F22 | `addMessage` 幂等键与 metadata JSON（:1930-1937，`{parts, queuedPromptId}`）；#720 队列派发复用 `addMessage`（session-queue-dispatcher :97-122）→ `checkpointTurnId` 随 `addMessage` 统一附加即覆盖队列路径（提案 §3.3 口径） |
| F23 | `externalSessionId` 写方与消费链：`completeSessionStart` 成功时 `Session.findByIdAndUpdate` 写 `externalSessionId`（acp-session-manager :495 一带）+ Redis `session:{id}:acpSessionId` 缓存（:523-532）；`resumeSession` 同口径（:1973 一带 `payload.externalSessionId ?? 旧值`）；消费方 `getMainAcpSessionId`（Redis→Mongo 回落 :1295/:1301-1302）与 `handleAcpResume`/fork 命令载荷 → **热重建成功必须写回新 id、失败绝不能覆盖旧 id**（评审阻塞项 1） |
| F24 | 重建所需运行时配置的既有来源：`startSession` 全量签名（acp-session-manager :342-354：`serverType`/`cwd`/`mcpEndpoint`/`initial{modeId,modelId}`/`additionalDirectories`/`providersSync`/`systemPrompt`）与 `resumeSession`（:1916-1946 同构载荷）；`runAcpBridgeStart`（socketio-client :858-1059）必需同组字段（:893-920）；agent-api `resumeLocked` 重派生链（session.ts MCP reissue :1379-1386、providersSync :1388-1405）→ rebuild 编排按同口径重派生 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `CheckpointHandler` 内建统一 `execGit(command, cwd)`（`exec` + promisify）与 `shellQuote`（同 `worktree-handler.ts:27-29` 语义），临时索引经 `env: { GIT_INDEX_FILE: <tmp> }` 注入、路径一律 `git -C "<quoted path>"`；**不修改 `git-handler.ts`/`worktree-handler.ts` 既有实现**（存量 `commit` message 未转义问题单列 R12 不混入） | F1 转义纪律分裂；新代码零转义漏洞（路径/消息/trailer 内容全部转义）；控制爆炸半径 |
| D2 | 捕获钩子唯一挂点 = `bridge.processPrompt` 入口（出队执行前） | F2：`processPrompt` 是 `sendInput` 直发与 `inputQueue` 全部出队路径的汇合点，单点挂载天然全覆盖；best-effort（try/catch 静默，D4 提案口径） |
| D3 | `checkpointTurnId` 全链路加性扩展：agent-api `addMessage` publish（值 = 新 input 消息 `_id`）→ controller-api `handleInputMessage`/`forwardToController` 载荷 → agent-gear `acp:message` handler → `QueuedInput.checkpointTurnId` → `capture` 回带 `turnMessageId`；**#720 队列派发经同一 `addMessage` 自动同链路**（dispatcher 零改动） | F8/F22；提案 §3.3「入参白名单随 addMessage 统一附加」；加性字段旧链路丢弃即降级（`turnMessageId=null`），无破坏 |
| D4 | G4 双通道判定：① 归一化路径前缀（`path.resolve` + 尾分隔符比较，互为前缀即共享，覆盖 `/repo` 与 `/repo/packages/foo`）；② **Git top-level 根比对**（`git:check:result` 加性字段 `topLevel`（F19），agent-api `resolveGitRoot` 经 Redis memo `git:root:{controllerId}:{path}` EX 3600 缓存，miss 同步 RPC）——覆盖兄弟子目录共享同一仓库；候选 = 同 controller、`worktreePath` 为空、状态 `running`/`idling` 的其他会话；Worktree 会话豁免 | 提案 §3.6 冻结「top-level 根判定」；agent-api 无文件树（同提案 D17），top-level 须控制器协助；纯前缀判定漏兄弟子目录（评审建议 3 的完整语义）；memo 使均摊 O(1) |
| D5 | `acp:rebuild` 生命周期落 controller-api `acpSessionManager.rebuildSession`：瞬态 CAS `idling→running` → emit（全量运行时配置透传）+ `registerPendingRequest` 30s → 成功收敛 `idling`（无 `promptCompleted`）**并写回 `Session.externalSessionId`（= 回执 `acpSessionId`）+ 刷新 Redis 缓存（`completeSessionStart` 同口径，F23）**→ 写 `acp:rebuild:{requestId}`；**失败置 `disconnected`（非 `ended`）且不覆盖旧 `externalSessionId`**（兜底 `acp:resume` 恢复旧运行时的前提），agent-api 随即 `acp:resume` 兜底（resume 允许 `disconnected`，F21）；恢复失败按既有 resume 失败口径落 `ended` + 明确提示 | 提案 §5.3「不写 ended、同步结果键」+ 评审阻塞项 1；失败中间态若置 `idling` 会误导可写判定、置 `ended` 触发 MCP 吊销（F6）——`disconnected` 三者最优；externalSessionId 成功切换/失败保留是 resume/fork 不拿废弃 id 的前提 |
| D6 | `acp:rebuild` 载荷 = **`acp:start`/`acp:resume` 同构全量运行时配置**（`serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync`，agent-api 按 `resumeLocked` 同口径重派生，F24）+ `context`；**原始 `systemPrompt` 与 `context.systemPrompt` 拼接不覆盖**（原在前、回滚上下文在后）；`context` **同时携带** `systemPrompt` 与 `prependBlocks`（同一装配文本的两种形态），bridge 按 `supportsSystemPrompt()` 选用（能力权威在运行时，DB 快照可能过期，F12）；路径 B 落 `processPrompt` 组装 prompt blocks 时 wire 级前置（一次性、不产生消息、不改平台消息）——**无需提案所述 `metadata.internalContext` 上报侧过滤**（该备选仅在「上下文以消息形态下发」时需要） | 评审阻塞项 1 + 提案 D21 双路径目标不变：重建丢失 MCP/模型/模式/Provider 配置即残缺运行时；原 systemPrompt 覆盖会丢会话身份设定；实现层选择更稳的判定点与零消息污染路径 |
| D7 | 重建失败的「磁盘回退至 pre-revert」与 `undo` 由 agent-api 复用 `git:checkpoint:revert` RPC 执行（同一五步口径、同一 `skippedPaths` 排除），载荷带 **`skipPreRevert: true`**（跳过 pre-revert 捕获——兜底/撤销动作自身不再生多余 pre-revert ref），不新增专用命令 | 建议 1b；复用还原链路（含失败恢复语义）、少一个命令面；提案 §5.3 步骤①「以 pre-revert 快照回退」语义等价 |
| D8 | `git:checkpoint:prune` 载荷加性扩展 `preserveTurnSeqs?: number[]`（agent-api 传「撤销窗口内 pre-revert」的 `turnSeq`，即 `isPreRevert && undoneAt=null` 最近一条），控制器清理跳过；`keep: 50` 语义不变 | 提案 §5.5「撤销窗口内 pre-revert 优先保留」需平台侧消费态（`undoneAt`）裁决，控制器不可知；加性字段旧 agent-gear 忽略即退化为纯 keep 语义（可接受降级） |
| D9 | `skippedPaths` trailer 格式：快照 commit message 尾部多行 `zag-skipped: <相对路径>`（每行一条，路径经转义、禁换行符）；还原/清理排除以 trailer 解析结果为权威，RPC 载荷 `skippedPaths`（平台 ≤100 截断）仅兜底 | 提案 D18；多行 trailer 与 `git interpret-trailers` 兼容、可读可审计 |
| D10 | `git:checkpoint:*` RPC 中继扩展 `worktree-service.ts`（复用 `emitToController` 与结果键模式），不新建 relay 文件 | 提案 §2.3 模块表将 checkpoint 命令族与 `git:*` 同列；controller-api 侧改动最小化、单一 Git RPC 出口 |
| D11 | pre-revert 落库走 revert 回执转述（`SessionCheckpoint(isPreRevert, revertMode: 本次模式, turnSeq: 回执值)`），不经 `git:checkpoint:created` 通道；pre-revert 的 `turnSeq` 由 agent-gear 同池单调分配（ref 同命名空间，无 `turnMessageId`） | 提案 D11（Mutation 响应确定性携带 `preRevertCheckpointId`）；turnSeq 同池保证 ref 排序与保留上限语义统一 |
| D12 | `reverted` 批量标记/撤销与 `checkpointId`/`reverted` 输出走服务层（`updateMany` + `mapMessage` 直出），**不新增类型级 resolver** | F9 登记陷阱；backend-rules「resolver 合并清单是隐性陷阱」；同 #720 D3 先例 |
| D13 | G7 在途写拦截落点：`sendSessionMessage` 在 `addMessage` 前置锁存在性检查（服务层收口）+ `session-queue-dispatcher.tryDispatch` 消费条件检查；锁键 `session:revert-lock:{sessionId}` 存在即拒（`REVERT_IN_PROGRESS`） | 提案 §3.3/§5.4 G7；两入口覆盖手动与队列自动派发；锁 TTL 120s 过期兜底防泄漏 |
| D14 | 前端回填走 `prompt-composer` store 增 `setText`（一次性消费幂等），Toast「撤销回滚」用 sonner `action`（新先例，L2 mock 断言 `action.onClick`） | F14/F16；提案 D13 imperative 口径（不做受控化重构）；sonner 原生 action 满足「Toast 附撤销快捷按钮」 |
| D15 | 全部阈值取代码常量（50MB / 5,000 / 5s / 30×1s / EX 60 / EX 120 / 32,000 字符 / 100 / 50 / EX 3600），零新增环境变量 | 同 #720 D5 先例；常量先于 env，避免配置面膨胀 |
| D16 | 契约落点为**五处**：`agent-session.graphql`、`agent-session-websocket.md`（§2.6 `checkpointTurnId` + §2 `acp:rebuild` + §3 `git:checkpoint:*` + §4.1 `checkpoint:changed` + Redis `session:checkpoint` + §3.7 `git:check` 加性 `topLevel`）、`agent-session.openapi.yaml`（SSE examples）、`mcp-forward-redis.md`（频道清单）+ schemas 双写守卫 | 提案 §3 冻结口径 + #720 D12 先例；PR #732 复审提醒 1 在此落地（preview 载荷 `commitSha`+`baseHeadSha`） |
| D17 | PR #732 复审提醒 2（提案 §7.1「还原三步」旧文案）随本计划落地**顺手修正提案原文为「还原五步」口径**（纯文案勘误，不改设计）；提醒 1 的提案 §3.2 载荷行同步补 `commitSha`/`baseHeadSha`（与契约/本计划一致，避免单一事实源漂移） | 复审意见「下游落 contracts/ 与实现方案时顺手对齐即可」；提案为契约唯一输入口径，两处必须一致 |
| D18 | **上报落库与 SSE 回环分频道**：`session:checkpoint:ingest`（controller-api → agent-api `checkpoint-subscriber` 专用）与 `session:checkpoint`（仅 agent-api 发布、session-sse 订阅回环）分离，且 session-sse **仅转发含 `checkpoint.id` 的已落库信封** | 评审阻塞项 2：共用频道会让前端先收到无 `id` 的残缺 `created` 脏事件、随后又收到完整事件（双事件）；分频道 + 过滤双保险，`reverted`/`undone`/`rebuild-failed` 天然走回环频道 |
| D19 | **落库幂等**：`{sessionId:1, turnSeq:-1}` 升 **unique** + `recordCreated` 幂等 upsert（`findOneAndUpdate($setOnInsert)`，唯一键冲突即忽略），**仅首次插入成功者**二次发布 SSE 信封与 `checkpointId` 回写 | 评审阻塞项 2：Redis Pub/Sub 广播语义下多副本 `checkpoint-subscriber` 并发消费同一上报，非唯一索引会写多条重复 `SessionCheckpoint` 并多次 SSE 广播；与 G6 分布式锁（D22 提案）的多副本口径一致 |
| D20a | **`acp:rebuild` 载荷字段来源（实现期补充）**：`mcpServers` 为可选透传（agent-api 会话的 MCP 均经 `mcpEndpoint` 代理注入，不持有直连 `mcpServers`，故重建载荷以 `mcpEndpoint` 为准）；`additionalDirectories` 由 `Session.additionalDirectories` 持久化并在重建时全量重下发；`systemPrompt` 取会话原始值，回滚上下文走 `context.systemPrompt`/`prependBlocks`（bridge 按能力位二选一，不重复注入） | 评审建议 8/7 落实；避免「全量配置」被误解为必须有直连 mcpServers |
| D20 | **`reverted` 标记时机**：仅 `acp:rebuild` **成功后**批量写入；失败兜底不含「批量撤销」必经步，改为**目标范围 `reverted=false` 幂等复位**（正常失败路径零操作，覆盖「标记已写、响应未成」崩溃窗口）；API-CK19/20 统一断言「目标范围 `reverted` 全 false」 | 建议 1a：与「成功后才标记」的时序自洽（消除「失败时撤销从未写入的标记」语义矛盾）；幂等复位保留崩溃窗口安全性 |

### 8.3 PR #732 两轮复审意见落实

**第一轮（技术方案复审，2 项非阻塞提醒）**：

| 提醒 | 落点 |
|---|---|
| 1. `git:checkpoint:preview` 下行载荷补 `commitSha` + `baseHeadSha`（控制器读 `zag-skipped:` trailer + `rev-list <baseHeadSha>..HEAD`） | §3.1 契约任务（`agent-session-websocket.md` preview 载荷行）+ 提案 §3.2 同步勘误 + api-spec §4.2 API-CK6 载荷逐字断言（D16/D17） |
| 2. 提案 §7.1「还原三步」旧文案 → 五步还原口径 | 提案 §7.1 性能行同步勘误（D17）；本计划 §3.2 `CheckpointHandler`/§5 T-CKH4 以五步口径拆解与断言 |

**第二轮（实现方案复审，2 项阻塞 + 2 项建议）**：

| 意见 | 落点 |
|---|---|
| 阻塞 1a：`acp:rebuild` 载荷缺 `runAcpBridgeStart` 必需运行时配置、原 `systemPrompt` 拼接 | 契约任务（`acp:rebuild` 全量载荷）+ §3.2 agent-controller/controller-api/agent-api 三侧任务 + D6 + T-CKC/T-CKS4 + API-CK17/21（提案 §3.2 已同步） |
| 阻塞 1b：`externalSessionId` 切换语义（成功写回 / 失败不覆盖） | §3.2 `rebuildSession` 任务 + D5 + F23 + T-CKC1~2 + API-CK17/19（提案 §3.2 已同步） |
| 阻塞 2：`session:checkpoint` 脏事件透传前端 + 多副本重复落库 | 频道拆分 `session:checkpoint:ingest` + session-sse 仅转发含 `checkpoint.id` 信封 + `{sessionId,turnSeq}` unique 幂等 upsert（D18/D19）+ T-CKM1~2/T-CKE1~2 + API-CK1/26（提案 §3.2/§3.3/§4.1 已同步） |
| 建议 1a：`reverted` 标记时机与兜底「撤销标记」口径矛盾 | 标记仅成功后写入 + 兜底幂等复位（D20）+ T-CKS5 + API-CK19/20 断言统一（提案 §5.3 已同步） |
| 建议 1b：兜底/undo 复用 `git:checkpoint:revert` 增 `skipPreRevert` | 契约 revert 载荷 + D7 + T-CKH4/T-CKS5 + API-CK15/19 载荷断言（提案 §3.2 已同步） |
| 建议 2：迁移编号与 #720 合入顺序 | 迁移定 036（`origin/main` 已含 035）+ §6 重排注意事项（落地时按最大编号 +1） |

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/checkpoint-handler.test.ts
pnpm --dir packages/agent-controller test -- --run tests/acp-bridge.test.ts
pnpm --dir servers/controller-api test -- --run src/services/acp-session-manager.test.ts
pnpm --dir servers/agent-api test -- --run src/services/checkpoint-service.test.ts
pnpm --dir servers/agent-api test -- --run src/migrations/036-session-checkpoints.test.ts

# 全量单测 / 构建（servers 包无 lint 脚本，以 tsc 为准）
pnpm -r test && pnpm -r run build

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test                  # unit + browser
pnpm --dir apps/agent-web run test:browser      # 仅 L2 真实浏览器

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> \
pnpm --dir tests/api test -- run src/agent-api/session-checkpoint.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 捕获路径破坏零污染（触碰暂存区/HEAD/工作区） | T-CKH1 逐字断言（status/diff --cached/HEAD/log 不变）+ API-CK1 间接断言；临时索引只经 `GIT_INDEX_FILE` 注入（D1） |
| R2 | `partial` 快照还原误删被跳过文件（评审阻塞项 2 场景回归） | trailer 全量清单 + ②③④ 步显式排除（D9）；T-CKH5 tracked/untracked 双形态 + 5,000 截断场景断言原样保留 |
| R3 | `acp:rebuild` 链路误写 `ended` → MCP 吊销 / 生命周期终止消费被触发 | 专用 `rebuildSession`（不走 `stopSessionWithAck`/`startSession` 失败路径，D5）；T-CKC1/2 + API-CK17 断言全程无 `ended` 事件与状态 |
| R4 | 重建失败遗留「代码已回滚但运行时/标记未回滚」分裂 | 兜底三连（回退 pre-revert（`skipPreRevert: true`）+ 目标范围 `reverted` 幂等复位 + `acp:resume`）+ `disconnected` 中间态；T-CKS5 + API-CK19/20 两分支（resume 成功/失败） |
| R13 | 热重建后 `externalSessionId` 残留旧值 → 后续 `acp:resume`/`acp:fork` 拿废弃 id（评审阻塞项 1） | D5：成功写回 + Redis 缓存刷新（`completeSessionStart` 同口径）、失败不覆盖；T-CKC1~2 + API-CK17/19 双分支断言（F23） |
| R14 | `session:checkpoint` 脏事件透传前端 / 多副本重复落库重复广播（评审阻塞项 2） | D18 频道拆分 + session-sse 仅转发含 `checkpoint.id` 信封；D19 unique 索引 + 幂等 upsert；T-CKM1~2 / T-CKE1~2 / API-CK26 |
| R5 | fake controller 秒回掩盖竞态（回滚在途、重建超时、created 时序） | fake 提供延迟/不应答/迟到变体（api-spec §2.3）；时序类用例（API-CK11/12/19）复跑确认非假绿/假红 |
| R6 | G4 漏判兄弟子目录共享仓库 → 回滚误伤其他会话 | D4 双通道（前缀 + top-level）；T-CKS2 + API-CK10 覆盖嵌套与兄弟两形态 |
| R7 | 回滚在途被新消息/队列派发并发改盘 | G6 Redis 锁 + G7 双入口拦截（D13）；API-CK11/12；锁 TTL 120s 防泄漏 |
| R8 | `checkpointTurnId` 链路断裂（尤其 #720 队列派发路径）→ 回写 `checkpointId` 失败无入口 | D3 单点 `addMessage` 附加；API-CK1/3 手动与队列双路径断言 |
| R9 | 上下文装配超限（32,000 字符）挤爆 prompt / 误拼已回滚消息 | T-CKS7/8 + API-CK18（过滤与从最旧截断断言）；截断事实记 notice |
| R10 | 前端 `created` patch 时序（事件先于消息到达）导致入口不出现/重复 | 幂等 patch 缓存-套用两态（T-CKW6 / API-CK23）；`revertedMessageIds` 局部 patch 不整页重拉 |
| R11 | 路径穿越 / 符号链接逃逸（还原越界破坏用户目录外文件） | `shellQuote` + 逐路径 `realpath` 边界校验（T-CKH6）；api-spec §5 失败判定红线 |
| R12 | 存量 `worktree-handler.commit` message 未转义（F1） | **范围外不混入**；本需求新代码全部转义（D1），另开 issue 跟踪存量修复 |

回滚：版本回退与交叉兼容见 §7.2；零数据回滚负担（§6）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 五处落地：GraphQL 双枚举 + 三类型/两 Payload + `AcpMessage` 增量 + 2 Query/2 Mutation、WS `git:checkpoint:*`（含 `skipPreRevert`）/`acp:rebuild`（全量运行时配置 + `externalSessionId` 语义）/`git:checkpoint:created`/`checkpointTurnId`/`git:check.topLevel`、Redis `session:checkpoint:ingest` + `session:checkpoint` 双频道、SSE `checkpoint:changed`、openapi examples；双写守卫 T-CKSEQ1 先红后绿；**PR #732 两轮复审意见（4 阻塞 + 4 建议）已落实（§8.3）**）。
- [ ] 功能点 1（轮次级快照）验收逐条过：Git 会话每轮 prompt 前自动生成私有 ref 快照（含队列派发消息）、覆盖修改/新增/untracked、遵循忽略规则；`git log`/`git status`/暂存区零污染；非 Git 静默降级；超大文件跳过标记「不完整」并在预览提示。
- [ ] 功能点 2（入口与影响预览）验收逐条过：带快照消息展示入口（`created` 事件免刷新出现）、无快照不展示；预览文件清单与三类计数准确；模式切换与说明清晰；不完整快照提示；**预览不可用禁确认**。
- [ ] 功能点 3（CODE_ONLY）验收逐条过：修改/新增/删除准确还原（被跳过文件原样保留、暂存区干净、HEAD 不动）、对话与 Agent 运行不受影响、notice 留痕、「撤销回滚」恢复 + 追加留痕、失败自动恢复不留半成品。
- [ ] 功能点 4（CODE_AND_CONVERSATION）验收逐条过：该轮及其之后消息折叠「已回滚 N 条」（含该轮、可展开、不物理删除、时间线不重复）、同会话干净重建（携带回滚点前上下文、不写 `ended`/不吊销 MCP、**MCP/模型/模式/Provider 配置不丢失、成功后 `externalSessionId` 切换为新 id**）、原消息回填可修改重发、重建失败自动恢复 + 目标范围标记幂等复位 + 明确提示（**旧 `externalSessionId` 保留**、含 resume 兜底两分支）。
- [ ] 功能点 5（安全防护）验收逐条过：`running` 拒绝提示；只读六场景文案与发送一致；共享仓库（含子目录嵌套）拦截提示清晰；非归属不可见不可操作；回滚在途新消息/多端并发拦截。
- [ ] TDD 全链路覆盖（§5 矩阵：执行侧/编排/GraphQL/SSE/前端均有红-绿记录）；API 测试通过（API-CK1~25，细则见 api-spec）；E2E 通过（E2E-CK1/2）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写 5 文件）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #721 验收标准 6）。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；日志脱敏红线核对（提示词原文与代码内容零日志）；全量单测 + build + graphql:check + 前端 lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261208-feat-git-checkpoint-revert.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 D1-D22、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261208-git-checkpoint-revert.md]]（功能点 1~5、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261208-feat-git-checkpoint-revert-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#721](https://github.com/Deliay/z-agent-gear/issues/721)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718)、参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)）；主 PR：[Deliay/z-agent-gear#732](https://github.com/Deliay/z-agent-gear/pull/732)（`feature/20261208-git-checkpoint-revert` → `main`）
- 关联 Contract：`contracts/agent-session.graphql`（修改）、`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.openapi.yaml`（修改）、`contracts/mcp-forward-redis.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261207-feat-prompt-queue-steering.md`（Redis 锁/结果键/SSE 信封/契约双写守卫先例）、`20260523-feat-git-worktree-support.md`（`git:worktree:*` 命令族先例）、`tests/api/src/agent-api/worktree.test.ts`（fake `git:*` 应答样板）、`tests/api/src/agent-api/session-queue.test.ts`（FakeController 变体样板）


