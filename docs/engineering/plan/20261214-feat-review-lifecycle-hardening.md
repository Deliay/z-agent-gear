---
description: 会话评审生命周期健壮性加固（Issue #764）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：空有效文件集合入口拒绝、超时遗留单后台 CAS 兜底扫描（启动一次 + 周期、单飞、可配置）、停止生成与 MCP notifications/cancelled 按请求号关联收敛、cancelBySession 逐条 findOneAndUpdate CAS（只对真实迁移推送/唤醒）、submit 载荷结构与体积校验（plain object/键域/数量/文本/字节，BAD_USER_INPUT）、前端单条评审状态回写与列表合并（终态不被 PENDING 回退）；含 F1~F22 代码事实核对、D1~D22 计划期裁决、T-RLH*/T-RLH-WEB*/API-RLH* 测试矩阵与上线单
type: Permanent
---

# 会话评审生命周期健壮性加固 - 实现计划

**功能名称**：会话评审生命周期健壮性加固（空评审 · 重启僵尸 · 中断联动 · 并发安全 · 载荷校验 · 状态色，Issue #764）
**关联提案**：[[../proposals/20261214-feat-review-lifecycle-hardening.md]]
**关联 PRD**：[[../../product/draft/20261214-review-lifecycle-hardening.md]]
**计划版本**：v1.0
**创建日期**：2026-12-14
**feat-branch**：`feature/20261214-review-lifecycle-hardening`
**主 PR**：[Deliay/z-agent-gear#812](https://github.com/Deliay/z-agent-gear/pull/812)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：本计划**不新增/不修改**领域事实。上游节点已同分支同 PR 同步 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（评审状态机、6 项加固口径、核心不变量 #12）与 `01-聚合与实体.md`（`fileReviews`/`comment`/`cancelReason` 约束、生命周期、迁移 044 索引 `{status,createdAt}`）。实现期以代码为准核对 §4.2 的 8 条口径；仅对审核指出的存量笔误做勘误（D6），发现偏差在本分支回写。

> 本计划是 [[../proposals/20261214-feat-review-lifecycle-hardening.md]]（技术方案，PR #812 评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。
>
> **上游审核 4 项待确认事项处置**：① 取消原因文案**预选方案 A**——沿用既有侧边栏单一来源文案并扩展为「等待超时 / 会话已关闭 / 已停止生成」，未知原因返回 `null` 仅展示「已取消」徽标（**D1**，最终文案保留至人类最终确认节点裁决；若裁定方案 B，同步改 `review-status.ts` 与既有单测）；② 三类补充载荷校验文案在实现期冻结为 `BAD_USER_INPUT` 稳定英文文案，并同步 `contracts/agent-session.graphql` 的 `submitSessionReview` 注释与 `cancelGeneration` 副作用注释（**D2 / §3.1**）；③ MCP 取消竞态采用「请求登记 tombstone + 先注册等待器再回读终态」而不是静默容忍，`cancelGeneration` 的评审收敛明确为 best-effort（失败仅告警仍返回 `true`），前端按会话重置状态表并加终态单调守卫（**D3 / D4 / D5 / D22**）；④ 提案 §2.4 笔误与领域模型存量「迁移 033」勘误顺手修正（**D6**）。
>
> **零改动声明**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 本期零改动，理由见 §3.2 / §3.3。不改 GraphQL 结构（仅注释），不新增集合/持久化缓存/服务进程/端口/Redis 频道；`aspire/AgentGear.AppHost` 仅新增一个**部署参数** `session-review-sweep-interval-ms`（默认 `60000`，与代码默认一致）并透传给 agent-api，供测试轮次覆盖扫描周期，不改变生产默认行为。

## 1. 目标与范围

### 1.1 目标（承接提案 G1~G7）

按技术提案拆解为可执行任务，落地六组改动：

1. **入口拒绝空评审（backend）**：文件归一、越界剔除、去重后有效集合为 `0` 时返回 `INVALID_PARAMS`（message 含 `no valid files` 与受控 `skipped` 提示），发生在任何写入/SSE/通知之前。
2. **超时兜底权威（backend + infra）**：`agent-api` 启动后执行一次 + 周期执行过期 `PENDING` 扫描；候选窗口走新增 `{status,createdAt}` 索引；逐条 CAS，仅命中才推送/唤醒；单飞、批量上限、定时器 `unref`、可配置。
3. **中断联动收敛（backend）**：`cancelGeneration` 在下发 `acp:cancel` 后联动 `cancelBySession(..., 'generation_cancelled')`；MCP `notifications/cancelled` 按 `sessionId + requestId` 关联进行中评审并立即收敛，原 `tools/call` 返回 `{cancelled:true, reason:'generation_cancelled'}`；登记表 `finally` 注销。
4. **批量取消原子化（backend）**：`cancelBySession` 改为候选仅取 `_id`、逐条 `findOneAndUpdate({_id,status:'PENDING'})` CAS；只对真实迁移记录推送 SSE / 唤醒；返回实际迁移条数。
5. **提交载荷有边界（backend + contract）**：`submit` 先按归属 + `PENDING` 读取声明的 `files`，再执行纯函数校验（plain object、键域、值结构、单文件/总数量、文本长度、UTF-8 总字节），失败抛 `BAD_USER_INPUT` 且不写库；成功写入前做批注白名单拷贝。
6. **前端状态单条权威（frontend）**：`ReviewPanel` 获得非空评审后回调最新状态；`SessionView` 合并式写入并保证终态不被列表 PENDING 回退；取消原因中文映射共享 `review-status.ts` 单一来源，未知原因降级为仅徽标。

### 1.2 在范围

- `contracts/agent-session.graphql` 注释补齐（`submitSessionReview` 载荷校验、`cancelGeneration` 联动副作用、`generation_cancelled` 语义已在评审阶段落库，本期只补充用户输入错误口径）。
- agent-api：`SessionReview` 索引声明与迁移 044、纯函数载荷校验器、MCP 请求关联表、`SessionReviewService` 逐条 CAS/扫描入口、超时扫描器与配置、`cancelGeneration` 联动、GraphQL resolver 错误映射、入口空集合拒绝、结构化日志。
- agent-web：评审状态合并纯函数与终态单调守卫、`ReviewPanel` 状态回调与中文取消原因、`PreviewPane` 透传、`SessionView` 合并/重置/SSE 过滤。
- 文档：提案 §2.4 笔误与领域模型存量编号勘误（D6）；随本分支提交。
- 测试：agent-api 单测、agent-web unit、`tests/api` 新增独立 spec（`API-RLH*`）。
- 发布：agent-api → agent-web；迁移 044 随 agent-api 启动执行；监控与回滚见 §7。
- Aspire 接线：`aspire/AgentGear.AppHost` 新增 `session-review-sweep-interval-ms` 参数（默认 `60000`）并透传 `SESSION_REVIEW_SWEEP_INTERVAL_MS`，供扫描用例以独立轮次运行（生产默认不变）。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 评审形态扩展（新状态、逐文件独立结论、草稿持久化、多人会签）。
- 多副本/多实例下的分布式超时调度与分布式等待方（沿用单实例前提；扫描 CAS 保证重复执行安全）。
- 会话关闭/断连/恢复状态机本身改动；通知出站（Outbox/渠道）语义变更。
- 控制器与 `agent-gear` 侧 30 分钟长请求超时调整（沿用按 `serverName` 放宽的既有契约）。
- 评审面板信息架构、视觉规范与状态色 token 重构；评审列表上限策略重设计（本次仅单条状态回写兜底）。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动。
- 新增集合、持久化缓存、Redis 频道、服务进程或端口；除 §3.4 声明的扫描参数透传外，不新增 Aspire 服务编排。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与纯函数<br/>agent-session.graphql 注释<br/>session-review-validation 纯函数 T-RLH1~10 先红<br/>review-status 合并纯函数 T-RLH-WEB1~4 先红]
    P1[Phase 1 数据模型与索引<br/>models/session-review.ts 索引声明<br/>migration 044 + 测试 T-RLH33]
    P2[Phase 2 领域服务 CAS 化<br/>cancelPendingReview / cancelBySession 逐条 CAS<br/>cancelBySession + sweepExpiredReviews<br/>T-RLH11~18 先红]
    P3[Phase 3 入口与中断联动<br/>空集合拒绝 + 请求关联表 + MCP 取消<br/>mcp-dispatch 透传 requestId<br/>T-RLH19~28 先红]
    P4[Phase 4 停止生成联动<br/>cancelGeneration best-effort<br/>resolver 错误映射<br/>T-RLH29~30 先红]
    P5[Phase 5 扫描器与启动接线<br/>session-review-sweeper + config + index.ts<br/>T-RLH31~32 先红]
    P6[Phase 6 前端接线<br/>ReviewPanel 回调 / PreviewPane 透传 / SessionView 合并<br/>T-RLH-WEB5~10 先红]
    P7[Phase 7 QA 收口<br/>API-RLH1~42 + 领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P2
    P2 --> P3
    P2 --> P5
    P3 --> P4
    P3 --> P6
    P4 --> P6
    P5 --> P7
    P6 --> P7
```

- **契约先行（Phase 0）**：先补 `contracts/agent-session.graphql` 注释与两个纯函数模块（载荷校验、前端状态合并），先写失败测试。GraphQL 结构不变，`apps/agent-web` 无需重新 codegen（仍执行 `graphql:check` + `tsc -b` 门禁）。
- **Phase 1 先于 Phase 2/5**：索引先声明（模型 + 迁移），扫描器才有稳定查询计划；迁移 044 幂等，失败仅告警不阻塞启动。
- **Phase 2 是唯一写口**：`cancelPendingReview` 成为提交之外唯一终态迁移出口；`cancelBySession` / 扫描器 / MCP 取消 / 停止生成全部复用它。
- **Phase 3 与 Phase 5 可并行**：入口/中断联动与扫描调度互不依赖，均只依赖 Phase 2 的服务出口。
- **Phase 6 依赖 Phase 3/4**：前端只消费既有 GraphQL 字段与既有 SSE 载荷，无需契约变更；`generation_cancelled` 由后端产生。
- **发布顺序**（§7.1）：**agent-api → agent-web**。旧前端在新后端下未知取消原因降级为「已取消」徽标；新前端在旧后端下仅缺少 `generation_cancelled` 值，不报错，因此两组均可回退。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改（仅注释） | ① `submitSessionReview` 上方注释补 `BAD_USER_INPUT` 载荷校验说明（结构/键域/数量/文本/字节五类）；② `cancelGeneration` 上方注释补「下发 `acp:cancel` 后联动取消该会话 `PENDING` 评审（`generation_cancelled`），无可取消评审时无副作用」；③ 复核 `SessionReview.cancelReason` 注释与提案 §3.1 逐字一致（评审阶段已落）。 | 提案 §3.1 / §5.3 / §5.5；审核待确认事项 2 |
| `contracts/agent-session-websocket.md` | **零改动** | 评审阶段已补 Review 生命周期（空集合拒绝、MCP 取消关联、重启扫描）口径，本期不新增协议字段。 | 提案 §3.2 |
| `contracts/agent-session.openapi.yaml` | **零改动** | 评审阶段已补 `session_review_updated.cancelReason` 值域与取消示例。 | 提案 §3.3 |
| `contracts/observability.md` | **零改动** | 新增日志事件复用既有字段字典（`userId`/`sessionId`/`reviewId` 扩展字段走 `obj`），不新增契约字段/频道/脱敏名单。 | 提案 §8.3；common-rules 日志规范 |
| `apps/agent-web/src/graphql/generated/**` | **零改动（不重新生成）** | GraphQL 结构无变更，本期不新增查询/字段选择集；`graphql:check` 与 `tsc -b` 仍为硬门禁。 | frontend-rules L1 |

契约细则（实现期必须逐条满足）：

- 错误码：用户输入错误统一 `extensions.code = 'BAD_USER_INPUT'`；`Review not found or already resolved` 保持**无扩展码、逐字文案**（避免泄露存在性）。
- `cancelReason` 值域仅读取侧扩展；模型无枚举约束，旧数据/未知值不报错（D1）。
- 契约注释只描述对外可观察行为，不写内部实现（扫描周期/批量/索引名不进契约）。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/session-review-validation.ts` | 新增 | 纯函数载荷校验器（无 IO）：① 导出上限常量 `SESSION_REVIEW_MAX_COMMENTS_PER_FILE=100`、`SESSION_REVIEW_MAX_COMMENTS_TOTAL=500`、`SESSION_REVIEW_MAX_TEXT_CHARS=10_000`、`SESSION_REVIEW_MAX_PAYLOAD_BYTES=262_144`；② 导出 `ReviewValidationError extends Error`（`code='BAD_USER_INPUT'`）；③ `validateReviewSubmission({ fileReviews, comment, allowedFiles })` 返回 `{ ok:true, value:{ fileReviews, comment } }` 或 `{ ok:false, message }`（内部抛/返回统一由服务层转错误）；④ `isPlainObject`（原型 `Object.prototype` 或 `null`）、`normalizeFileKey`（`\`→`/`、去前导 `./`）、`boundedKey`（错误文案中的键截断 200 字符并去换行）、`sanitizeComment`（白名单 `id/anchor/body/createdAt`）；⑤ 文本长度按 Unicode **码点** `[...str].length`；总载荷按 `Buffer.byteLength(JSON.stringify(fileReviews),'utf8')`；⑥ 允许 `fileReviews={}`（仅总体意见）；⑦ **校验顺序**：顶层 plain object → 总字节上限（先挡住超大畸形载荷，避免逐条遍历消耗 CPU）→ 键域/归一 → 值/元素/正文 → 单文件/总数量；⑧ **归一键冲突**：两个原始键归一后撞同一路径（如 `./src/a.ts` 与 `src/a.ts`）→ 拒绝 `duplicate file path after normalization: <path>`，不允许静默覆盖或合并后绕过单文件上限。 | 提案 §5.5；D2/D8/D11/D12/D21 |
| `servers/agent-api/src/services/session-review-validation.test.ts` | 新增 | T-RLH1~10（先红）：顶层非 plain object（数组/字符串/`null`）、未知键、`./` 与反斜杠归一、**归一键冲突拒绝**、**先字节后遍历**（超大畸形载荷不进入逐条校验）、值非数组、元素非 plain object、`body` 非字符串、文本/数量/字节上限边界（恰好上限通过、超 1 拒绝）、白名单拷贝、`{}` 通过。 | TDD §4.1 |
| `servers/agent-api/src/models/session-review.ts` | 修改 | ① 头部注释补 `generation_cancelled`、扫描索引、载荷约束、逐条 CAS 口径；② 增 `sessionReviewSchema.index({ status: 1, createdAt: 1 }, { name: 'session_review_status_created' })`（与迁移 044 同名同键，dev `autoIndex` 与生产迁移一致）。 | 提案 §4.1；D9 |
| `servers/agent-api/src/migrations/044-session-review-status-created-at-index.ts` | 新增 | 幂等创建 `sessionreviews` 索引 `{status:1,createdAt:1}`，`name:'session_review_status_created'`, `background:true`；`db` 未就绪仅 warn 跳过；日志 `logger.child({ component:'migration/044-session-review-status-created-at-index' })`，禁止 `console`。 | 提案 §4.1；common-rules migrations 口径 |
| `servers/agent-api/src/migrations/044-session-review-status-created-at-index.test.ts` | 新增 | T-RLH33：创建索引名称/键正确；重复 `run()` 幂等（索引集合不变）；`name==='044-session-review-status-created-at-index'`；模型 `SessionReview.schema.indexes()` 含同名同键声明。 | TDD §4.1 |
| `servers/agent-api/src/services/session-review-request-registry.ts` | 新增 | MCP 请求关联表（进程内，单实例前提）：① 键为 `sessionId:requestId`（`String()` 归一）；② `beginReviewRequest(sessionId, requestId)` 返回 entry `{ reviewId?: string; cancelled: boolean }` 并登记（`requestId` 为 `undefined/null` 时返回 `null`，调用方跳过关联）；③ `attachReviewId(entry, reviewId)`；④ `markReviewCancelled(sessionId, requestId)` 返回命中 entry（不存在返回 `null`）并置 `cancelled=true`；⑤ `endReviewRequest(entry)` 仅在映射值仍是该 entry 时删除（避免覆盖新请求）；⑥ `resetReviewRequestRegistryForTest()`。 | 提案 §3.2 / §5.3；D3/D18 |
| `servers/agent-api/src/services/session-review-service.ts` | 修改 | ⓪ `SessionReviewSubmitInput.fileReviews` 类型改 `unknown`（校验前不假定对象，配合 D2/D21）；① `ReviewWaitResult['cancelled']['reason']` 扩为 `timeout / session_closed / generation_cancelled`；② 新增 `cancelPendingReview(reviewId, reason, options?: { sessionId?: string })`：`findOneAndUpdate({_id,status:'PENDING',...(sessionId?{sessionId}:{})},{$set:{status:'CANCELLED',cancelReason,resolvedAt}},{new:true})`，命中才 `notify` + `wakeWaiter({kind:'cancelled',reason})`，返回映射或 `null`；③ 重写 `cancelBySession(sessionId, reason)`：候选 `find({sessionId,status:'PENDING'}).select('_id').lean()`，逐条 `cancelPendingReview`，返回**实际迁移条数**；④ 新增 `sweepExpiredReviews({ cutoff, limit })`：`find({status:'PENDING',createdAt:{$lt:cutoff}}).sort({createdAt:1}).limit(limit).select('_id').lean()`，逐条 `cancelPendingReview(id,'timeout')`，返回 `{scanned, cancelled}`；⑤ `submit` 先 `findOne({ _id: id, status: 'PENDING', ...userOwnedFilter(userId) }).select('files').lean()` 取声明文件；**未命中直接抛 `Review not found or already resolved`（无扩展码，不进入校验）**；命中后 `validateReviewSubmission`（失败抛 `ReviewValidationError`），成功后再 `findOneAndUpdate({_id,status:'PENDING',...userOwnedFilter})` CAS 写白名单后的 `fileReviews`；CAS 未命中仍抛既有文案；⑥ `ReviewWaitResult` 与「终态回读」配套：导出 `settleRegisteredWaiter(reviewId, result)`（包一层 `wakeWaiter`，供入口在已注册等待器后按终态/取消结果唤醒，禁止另建第二套等待表）；`timeoutReview` 改为 `try { await cancelPendingReview(id,'timeout') } finally { settleRegisteredWaiter(id,{kind:'cancelled',reason:'timeout'}) }`，保证 DB 瞬时异常时本地 waiter 不悬挂；⑦ 新增/调整结构化日志：`review.cancel`(info，`reviewId/source/reason`)、`review.sweep`(info/debug，`scanned/cancelled/durationMs`)、`review.submit.rejected`(warn，`reviewId/reason`)，不记录批注正文。 | 提案 §5.2~§5.7；D4/D5/D10/D13/D15/D16/D21/D22 |
| `servers/agent-api/src/services/session-review-service.test.ts` | 修改 | 回填 `T-SR5`（由 `updateMany` 改为逐条 `findOneAndUpdate`，断言只对命中记录推送/唤醒、返回迁移条数）；新增 T-RLH11~18：未命中候选零推送、`sessionId` 作用域保护、扫描窗口/批量/CAS/重复扫描幂等、提交前校验失败零 CAS、`generation_cancelled` 唤醒结果。 | TDD §4.1 |
| `servers/agent-api/src/services/session-review-sweeper.ts` | 新增 | 扫描调度（只负责触发，不重复实现状态机）：① `startSessionReviewSweeper({ intervalMs, batchSize })` 启动即执行一次，`intervalMs>0` 时 `setInterval` + `unref`；`intervalMs===0` 仅启动一次；② 单飞：模块级 running 标志，重叠 tick 记 `review.sweep.skipped`(debug) 并返回；③ 每轮 `cutoff = Date.now() - getMcpReviewTimeoutMs()`，调用 `sweepExpiredReviews`；④ 异常仅 `review.sweep.failed`(warn) 并等待下一轮；⑤ 导出 `stopSessionReviewSweeper()` / `resetSessionReviewSweeperForTest()`。 | 提案 §5.2 / §8.4；D7/D9 |
| `servers/agent-api/src/services/session-review-sweeper.test.ts` | 新增 | T-RLH31~32：启动立即扫一次；`intervalMs=0` 不再周期；positive 周期触发；单飞防重入；异常不抛出；`stop` 清理定时器。 | TDD §4.1 |
| `servers/agent-api/src/services/session-preview-tools.ts` | 修改 | ① `resolveReviewFiles`：归一/去重/越界剔除后 `files.length===0` → `{ok:false,message:\`no valid files (skipped <N>: <≤5 项，每项≤80 字符>)\`}`；`rawFiles` 非数组/长度 0 与 `>50` 文案保持不变；② `request` 入参类型补 `id?: unknown` 与 `params.requestId?: unknown`；③ `tools/call review`：校验工具名后即 `beginReviewRequest(caller.sessionId, request.id)`；`createForMcp` 返回后**先同步** `const waitPromise = waitForResolution(reviewId, timeoutMs)` 占住 `waiters` 槽位，再 `attachReviewId`；若 entry 已 `cancelled` → `await cancelPendingReview(...,'generation_cancelled',{sessionId})`；若 CAS 未命中（已被提交）→ 回读终态并 `settleRegisteredWaiter`；否则重读 `findById(caller.userId, reviewId)`，已非 `PENDING` 时 `settleRegisteredWaiter` 为对应终态/取消结果；最后 `await waitPromise` 统一走 `buildReviewToolResult`（**禁止**先 await `findById` 再注册等待器）；④ `notifications/cancelled`：解析 `params.requestId`（字符串/数字统一 `String()`），`markReviewCancelled` 命中且有 `reviewId` 时 `await cancelPendingReview(...,{sessionId})`（异常仅 warn，不向通知方报错），未命中/缺号 no-op；`finally` 中 `endReviewRequest`；⑤ 抽出 `buildReviewToolResult(review, skipped)` 统一终态/取消回执（取消含 `generation_cancelled`）。 | 提案 §3.2 / §5.1 / §5.3；D3/D8/D17/D22 |
| `servers/agent-api/src/services/session-preview-tools.test.ts` | 修改 | 新增 T-RLH19~27：空集合拒绝（三无：无记录/无 SSE/无通知）、部分无效仍创建并回带 `skipped`、去重、`>50`、非法 `files` 入参；MCP 取消（登记后取消/创建完成前取消 tombstone/未命中 no-op/缺 `requestId` no-op/字符串数字归一/`finally` 注销）；**先注册等待器再回读终态**（提交/取消早于登记时不悬挂）与已终态直接回执。回填既有文件解析断言。 | TDD §4.1 |
| `servers/agent-api/src/services/mcp-dispatch.ts` | 修改 | ① `request.params` 类型补 `requestId?: unknown`；② 平台通知路径（`isPlatformNotification`）继续 await handler 后统一 202，`notifications/cancelled` 的 `params.requestId` 原样透传（不解析业务语义）；③ 其它平台服务零行为变化。 | 提案 §3.2；F3 |
| `servers/agent-api/src/services/mcp-dispatch.test.ts` | 修改 | T-RLH28：`notifications/cancelled` 的 `params.requestId` 到达 `handleSessionPreviewToolRequest` 且返回 202；无 `id` 通知不拼 JSON-RPC error；其它 server 分发零回归。 | TDD §4.1 |
| `servers/agent-api/src/services/session.ts` | 修改 | `cancelGeneration`：保持「归属 `actorFilter` + `assertControllerWritable` → `publish('session:command',{type:'acp:cancel'})`」时序；随后 `await sessionReviewService.cancelBySession(sessionId,'generation_cancelled')` 包 `try/catch`，失败记 `review.cancel.failed`(warn，`source:'generation'`,`err`) 但**仍返回 `true`**（停止命令已下发）。 | 提案 §5.3；审核待确认事项 3；D4 |
| `servers/agent-api/src/services/session.test.ts` | 修改 | T-RLH29：`cancelGeneration` 成功路径调用 `cancelBySession('generation_cancelled')` 且命令先发；评审收敛抛错仍返回 `true` 且记告警；归属失败/只读不触发评审收敛与命令。 | TDD §4.1 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | `submitSessionReview` 捕获 `ReviewValidationError` → `new GraphQLError(message,{extensions:{code:'BAD_USER_INPUT'}})`；其它错误保持既有逐字文案（无扩展码）；`args.input.fileReviews` 类型改 `unknown`（与 service `SessionReviewSubmitInput.fileReviews: unknown` 对齐，禁止假定恒为对象）；`cancelGeneration` 保持既有白名单透传（不改）。 | 提案 §3.3 / §5.5；D13/D2 |
| `servers/agent-api/src/graphql/resolvers/session.test.ts` | 修改 | T-RLH30：校验错误 `extensions.code==='BAD_USER_INPUT'` 且文案逐字；`Review not found or already resolved` 无扩展码；未登录 `Not authenticated` 不变。 | TDD §4.1 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改（注释） | `SessionReview.cancelReason` 注释与契约同步（值域 + 语义）；`submitSessionReview` Mutation 注释补 `BAD_USER_INPUT`；结构零变化。 | 提案 §3.1；F14 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增：`sessionReviewSweepIntervalMs: toNonNegativeInt(process.env.SESSION_REVIEW_SWEEP_INTERVAL_MS, 60_000)`（`0` = 仅启动一次）、`sessionReviewSweepBatchSize: toPositiveInt(process.env.SESSION_REVIEW_SWEEP_BATCH_SIZE, 200)`。 | 提案 §5.2 / §8.4；D7 |
| `servers/agent-api/src/index.ts` | 修改 | ① 引入 `migration044SessionReviewStatusCreatedAtIndex` 并加入 `runMigrations([...])` 末尾；② `app.listen` 回调内在既有 `schedule*` 之后调用 `startSessionReviewSweeper({ intervalMs: config.sessionReviewSweepIntervalMs, batchSize: config.sessionReviewSweepBatchSize })`；③ 既有 `onSessionStatus → cancelBySession('session_closed')` 保留（服务内部已改逐条 CAS）。 | 提案 §5.2；F10/F12 |

**无需改动但需核对**：

- `servers/agent-api/src/graphql/resolvers/home.ts`：`homeOverview.sessionReviews` 走 `listByUser`，取消原因随映射自动透出，零改动。
- `servers/agent-api/src/services/notification/**`：取消不新增集成事件，仅创建时 `session.review.requested`，零改动。
- `servers/agent-api/src/services/session-sse.ts`：复用既有 `pushToUser`，零改动。
- `servers/agent-api/src/services/workspace-context.ts`：`userOwnedFilter` 语义不变，零改动。
- `servers/agent-api/src/services/session-review-service.ts` 的 `listByUser` 上限/排序：本期不调整。
- 既有 `tests/api/src/agent-api/session-review.test.ts`：不改行为，仅确认新语义不破坏（`T-API-SR5/6/13` 中 `cancelBySession` 结果由候选数变迁移数，用例只断言状态与 SSE，不受影响）。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 评审为用户侧会话数据，管理后台无读写面；不触达 admin-api 独占写集合。 |
| `servers/controller-api` | 零改动 | 仅复用既有 `mcp:request`/`mcp:response` 中继与 `session:command`（`acp:cancel`）；通知（无 `id`）已按 202 fire-and-forget 中继，无需新增字段或超时。 |
| `servers/cloud-controller` | 零改动 | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | 零改动 | `agent-gear` 已实现 `notifications/cancelled` 上行与按 `serverName` 放宽 30 分钟；本期只在 agent-api 侧消费，不新增 CLI 能力。 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/session/preview/review-status.ts` | 修改 | ① `REVIEW_CANCEL_REASON_LABELS` 扩为 `timeout:'等待超时'`、`session_closed:'会话已关闭'`、`generation_cancelled:'已停止生成'`；② `reviewCancelReasonLabel` 未知值返回 `null`（不再透出英文枚举）；③ 新增终态集合 `TERMINAL_REVIEW_STATUSES` 与合并纯函数 `mergeReviewStatus(prev,id,status)` / `mergeReviewStatuses(prev, rows)`：值相等返回原对象（短路），**终态不被 `PENDING` 回退**，新键直接写入；④ 注释写明「侧边栏与评审面板共用，禁止第二套映射」。 | 提案 §5.6 / §5.7；审核待确认事项 1；D1/D5 |
| `apps/agent-web/src/components/session/preview/__tests__/review-status.test.ts` | 新增 | T-RLH-WEB1~4：三类原因中文、未知 `null`；合并新增/覆盖/值相等短路；终态单调（`APPROVED` 不被 `PENDING` 覆盖）；`mergeReviewStatuses` 重复应用幂等、窗口外键保留。 | TDD §4.1 |
| `apps/agent-web/src/components/session/preview/ReviewPanel.tsx` | 修改 | ① `ReviewPanelProps` 增 `onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void`；② `useEffect` 依赖 `review?.id`/`review?.status`，非空时回调；③ 取消原因改用 `reviewCancelReasonLabel(review.cancelReason)`，仅非 `null` 时渲染「（原因）」，避免「已取消（已取消）」与英文枚举；④ 状态徽标/轮询/提交逻辑不变。 | 提案 §5.6 / §5.7；审核待确认事项 1 |
| `apps/agent-web/src/components/session/preview/__tests__/ReviewPanel.test.tsx` | 修改 | T-RLH-WEB5~6：`generation_cancelled` 显示「已停止生成」；`timeout`/`session_closed` 显示既有中文；未知原因只显示「已取消」徽标、无括号；`onStatusChange` 在获得状态/状态变化时回调，`review=null` 不回调。既有提交/只读用例零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` | 修改 | ① `PreviewPaneProps` 增 `onReviewStatusChange?: (reviewId, status) => void`；② `renderReview` 签名扩为 `(reviewId, onStatusChange?) => ReactNode`；③ 默认 `ReviewPanelLazy` 透传回调与 `ReviewPanelComponent` 类型同步；其余 tab 渲染零变化。 | 提案 §5.6；D5 |
| `apps/agent-web/src/components/session/preview/__tests__/PreviewPane.test.tsx` | 修改 | T-RLH-WEB7：注入 `renderReview` 可收到回调并触发上层 handler；默认懒加载分支编译期类型通过（`tsc -b`）；既有 tab/终端用例零回归。 | TDD §4.1 |
| `apps/agent-web/src/hooks/useUserEventStream.ts` | 修改（类型） | `onSessionReview` 回调载荷类型补 `sessionId?: string`（与 SSE 实际 payload 对齐），使 `SessionView` 可按会话过滤；运行行为零变化。 | 提案 §5.6；D5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① `ReviewStatusRow` 增 `sessionId?: string`；② 轮询 `onCompleted` 由整体替换改为 `setReviewStatuses(prev => mergeReviewStatuses(prev, data.sessionReviews))`；③ SSE `onSessionReview` 先按 `review.sessionId === id` 过滤，再 `mergeReviewStatus`；④ `useEffect(() => setReviewStatuses({}), [id])` 按会话重置（重挂载幂等）；⑤ 新增稳定 `handleReviewStatusChange = useCallback((reviewId,status)=>setReviewStatuses(prev=>mergeReviewStatus(prev,reviewId,status)),[])` 透传 `PreviewPane.onReviewStatusChange`。 | 提案 §5.6；审核待确认事项 3；D5 |
| `apps/agent-web/src/components/session/__tests__/SessionView.split.test.tsx` | 修改 | 回填既有 `A2` 用例（列表 PENDING → APPROVED 仍通过）；新增断言：轮询窗口外已有终态不被窗口内 PENDING 回退。 | TDD §4.1 |
| `apps/agent-web/src/components/session/__tests__/SessionView.review-status.test.tsx` | 新增 | T-RLH-WEB8~10（mock `ReviewPanel` 触发 `onStatusChange`）：列表上限外旧评审打开后标签状态被纠正；面板回调后标签色与 `data-review-status` 同步；会话切换（卸载/重挂载）状态表重置且不串会话。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/__tests__/ReviewCollapseGroup.test.tsx` | 修改 | 回填取消原因断言：`timeout` 仍为「等待超时」；新增 `generation_cancelled`→「已停止生成」、未知原因不出现英文枚举（仅「已取消」）。源码 `ReviewCollapseGroup.tsx` 零改动（已复用单一来源）。 | TDD §4.1；D1 |

#### admin-web（零改动）

无改动。理由：本需求全部落在会话预览/侧边栏与 agent-api；`admin-web` 无评审页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | 新增迁移 `044-session-review-status-created-at-index`：幂等创建 `sessionreviews` 索引 `{status:1,createdAt:1}`（`session_review_status_created`）；**无回填**。模型同键声明，生产 `autoIndex=false` 时由迁移兜底。 |
| 契约/代码生成 | GraphQL 仅注释变更，**不触发** frontend codegen；仍执行 `pnpm --dir apps/agent-web run graphql:check` 与 `tsc -b`。 |
| 依赖 | 无新增 npm 依赖（纯函数 + 既有 Mongoose/Redis）。 |
| Aspire / 部署产物 | `aspire/AgentGear.AppHost/AppHost.cs` 修改：沿用既有参数模式（如 `event-callback-token`）新增 `var sessionReviewSweepIntervalMs = builder.AddParameter("session-review-sweep-interval-ms", value: builder.Configuration["Parameters:session-review-sweep-interval-ms"] ?? "60000");`，并在 agent-api 链上 `.WithEnvironment("SESSION_REVIEW_SWEEP_INTERVAL_MS", sessionReviewSweepIntervalMs)`。**必须显式回读 `builder.Configuration`**，仅传字面量 `"60000"` 会忽略 `Parameters__*` 覆盖。`deploy/k8s`、`deploy/images` 零变更；无新端口/服务/Redis 频道。生产参数默认值与代码默认一致，部署行为不变。 |
| 日志事件 | `review.sweep`（info：有取消时；debug：空轮）、`review.sweep.failed`（warn）、`review.sweep.skipped`（debug）、`review.cancel`（info，`source: timer / sweeper / session / generation / mcp`）、`review.cancel.failed`（warn）、`review.submit.rejected`（warn，`reason: structure / path / value / count / text / size`）、`review.mcp.cancel`（debug，`matched:boolean`）。字段口径遵循 `contracts/observability.md`，不打印正文/总体意见/文件内容，错误进 `err`。 |
| 链路 | 不新增 span；扫描按轮次属性记录（`review.swept`/`review.cancelled`），不逐条开 span。 |
| 环境变量 | `SESSION_REVIEW_SWEEP_INTERVAL_MS`（默认 `60000`，`0` = 仅启动一次）、`SESSION_REVIEW_SWEEP_BATCH_SIZE`（默认 `200`）；沿用 `MCP_REVIEW_TIMEOUT_MS`（默认 `1800000`）；不新增其它运行时变量（Aspire 参数透传见 §7.4）。 |
| 发布顺序 | agent-api → agent-web（§7.1）。 |
| 回滚 | 见 §7.2；无破坏性迁移，索引保留不影响正确性；急救开关 `SESSION_REVIEW_SWEEP_INTERVAL_MS=0` 重启即可关闭周期扫描。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/session-review-validation.test.ts` | 新增 | T-RLH1~10（结构与体积边界、白名单） | 提案 §5.5 |
| `servers/agent-api/src/services/session-review-service.test.ts` | 修改 | T-RLH11~18 + 回填 `T-SR5`（逐条 CAS、扫描、校验前置） | 提案 §5.2~§5.5 |
| `servers/agent-api/src/services/session-review-sweeper.test.ts` | 新增 | T-RLH31~32（启动即扫/周期/单飞/异常/停止） | 提案 §5.2 |
| `servers/agent-api/src/services/session-preview-tools.test.ts` | 修改 | T-RLH19~27（空集合、MCP 取消、tombstone、回读终态） | 提案 §5.1~§5.3 |
| `servers/agent-api/src/services/mcp-dispatch.test.ts` | 修改 | T-RLH28（`requestId` 透传与通知 202） | 提案 §3.2 |
| `servers/agent-api/src/services/session.test.ts` | 修改 | T-RLH29（`cancelGeneration` best-effort） | 提案 §5.3 |
| `servers/agent-api/src/graphql/resolvers/session.test.ts` | 修改 | T-RLH30（`BAD_USER_INPUT` 映射） | 提案 §3.3 |
| `servers/agent-api/src/migrations/044-session-review-status-created-at-index.test.ts` | 新增 | T-RLH33（索引幂等/模型声明） | 提案 §4.1 |
| `apps/agent-web/src/**/__tests__/*` | 新增/修改 | T-RLH-WEB1~10（见 §5） | frontend-testing-architecture |
| `tests/api/src/agent-api/session-review-lifecycle-hardening.test.ts` | 新增 | API-RLH1~42，细则见独立 spec | 提案 §3/§5 |
| `tests/api/src/agent-api/session-review-lifecycle-hardening-support.ts` | 新增 | fake controller MCP relay、`startPreviewTool`/`sendMcpNotification`/`createPendingReview`、DB 直写夹具、SSE/Redis 观测 | F21 |
| 既有套件 | 回归 | `servers/agent-api` 全量单测、`apps/agent-web` unit、`tests/api` 串行全量；重点 `tests/api/src/agent-api/session-review.test.ts`（`T-API-SR1~16`）、`session-review-service.test.ts`（`T-SR1~13`）、`ReviewPanel/PreviewPane/PreviewTabBar/ReviewCollapseGroup` 既有断言。 | common-rules Test Pitfalls |
| E2E / L2 browser | **零新增** | 本需求无新增布局、组件或交互入口，仅文案与状态回写；真实浏览器布局回归由既有 browser 套件覆盖，跨服务黄金路径已由 `tests/e2e/src/session-preview.spec.ts` 覆盖。新增 API 用例足以确定性覆盖生命周期。 | frontend-testing-architecture §6；common-rules Test Pitfalls |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261214-feat-review-lifecycle-hardening-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 载荷校验纯函数（T-RLH1~10）：顶层结构、键域归一、值/元素/正文类型、数量/文本/字节边界、白名单、`{}`。
  - 领域服务（T-RLH11~18）：候选未命中零推送、迁移条数、`sessionId` 作用域、扫描窗口/批量/幂等、校验失败零 CAS、`generation_cancelled` 唤醒。
  - 入口与中断（T-RLH19~28）：空集合三无、部分无效回带 skipped、tombstone 取消、未命中/缺号 no-op、`finally` 注销、提交早于等待的回读、`requestId` 字符串/数字归一、mcp-dispatch 202。
  - 停止生成（T-RLH29）：命令先发、评审后收敛、收敛失败仍 `true`。
  - 契约错误映射（T-RLH30）：`BAD_USER_INPUT` 扩展码与逐字文案；归属不存在无扩展码。
  - 扫描调度（T-RLH31~32）：启动即扫、`0` 关闭周期、单飞、异常告警、停止清理。
  - 索引（T-RLH33）：名称/键/幂等/模型声明。
  - 前端（T-RLH-WEB1~10）：原因中文与未知降级、合并短路与终态单调、面板回调、预览透传、会话切换重置、列表窗口外纠正。
- **绿（最小实现）**：一次只满足当前测试（先让 `timeout` 中文与未知 `null` 通过，再补 `generation_cancelled`；先让候选未命中不推送通过，再补迁移计数；先让 tombstone 单路径通过，再补 `finally` 注销）。
- **重构**：全绿后收敛单一来源——载荷规则集中 `session-review-validation.ts`；终态迁移集中 `cancelPendingReview`；请求关联集中 `session-review-request-registry.ts`；扫描调度集中 `session-review-sweeper.ts`；前端状态合并与原因文案集中 `review-status.ts`。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `cancelBySession` 由 `updateMany` 改逐条 CAS 后，回填 `T-SR5`（mock 从 `updateMany` 改为 `findOneAndUpdate` 链；断言「未命中不推送/不唤醒」）。
  - `ReviewWaitResult` 联合类型扩展后，回填 `session-review-service.test.ts` 与 `session-preview-tools.test.ts` 既有取消断言（原仅 `timeout/session_closed`）。
  - `submit` 新增前置读后：`T-SR2/3` 的 `findOne`/`findOneAndUpdate` mock 需补 `files` 返回（否则校验会因 `allowedFiles` 为空误拒）；`T-SR13` 为跨用户越权（前置 `findOne` 返回 `null`），需回填为断言 `findOne` 携带 `{ _id, status: 'PENDING', userId: 'user-2', tenantId: 'T' }` 且 `findOneAndUpdate` **未被调用**。
  - `session.ts` 停止生成收敛失败日志统一为 `review.cancel.failed`；`review.cancel` 仅用于迁移成功（info）。
  - `ReviewPanel` 新增 `onStatusChange` 后，`PreviewPane.test.tsx` 的 `renderReview` 注入签名同步；`SessionView.split.test.tsx` 的 `GET_SESSION_REVIEWS` mock 行类型补 `sessionId?`。
  - 取消原因文案统一后，`ReviewCollapseGroup.test.tsx` 既有「等待超时」断言保持；新增停止生成/未知原因断言。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划**不新增/不修改**领域事实（上游已同步）。实现期需**以代码为准**核对以下 8 条，发现不一致在本分支回写：

1. `50/00` 评审状态机：`PENDING → CANCELLED` 来源为超时 / 会话结束 / 停止生成或 MCP 取消；`PENDING → APPROVED/REJECTED/COMMENTED` 仅提交。对应 `session-review-service.ts` 的 `submit` / `cancelPendingReview`（F5/F6）。
2. `50/00` 超时双通道：进程内定时器快路径 + 启动/周期扫描兜底；扫描窗口 `status=PENDING && createdAt < now - timeoutMs`。对应 `session-review-sweeper.ts` + `sweepExpiredReviews`（F8/F9）。
3. `50/00` 逐条 CAS 与幂等推送：只有实际迁移成功才推送 SSE / 唤醒等待方；批量取消返回迁移条数。对应 `cancelBySession`（F7）。
4. `50/00` 入口空集合拒绝：过滤后有效文件为 0 不落库、不推送、不通知。对应 `resolveReviewFiles` 与 handler（F1/F2）。
5. `50/01` `fileReviews` 约束：plain object、键域 ⊆ `files`、单文件 ≤100 / 总计 ≤500、正文与总体意见 ≤10,000 字符、总载荷 ≤256 KiB；`comment ≤10,000`。对应 `session-review-validation.ts`（F4）。
6. `50/01` `cancelReason` 值域：`timeout | session_closed | generation_cancelled`，模型无枚举约束。对应模型注释与映射（F4/F13）。
7. `50/01` 索引：新增 `{status,createdAt}`（迁移 044），支撑跨用户扫描；旧索引不删除。对应模型与迁移（F11/F12）。
8. `50/00` 前端权威：单条 `sessionReview(id)` > 列表轮询 > SSE；终态不可逆。对应 `review-status.ts` 合并纯函数与 `SessionView`（F17~F20）。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，则领域模型保持零 diff（在 PR 描述中说明「已核对，无回写」）。

## 5. 测试矩阵

> 命名空间 **RLH**（Review Lifecycle Hardening）：`T-RLH*` 后端单测、`T-RLH-WEB*` 前端 unit、`API-RLH*` API 集成；全仓检索 `RLH` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit 纯函数 | T-RLH1 | 顶层结构 | 数组/字符串拒绝 `fileReviews must be a plain object`；`null` 原型对象通过；`{}` 通过 |
| unit 纯函数 | T-RLH2 | 键域与归一 | 未声明键拒绝 `fileReviews contains unknown file path: <p>`；`./src/a.ts`、`src\\a.ts` 归一后命中；归一键冲突拒绝 `duplicate file path after normalization: <p>`；绝对路径/`..` 拒绝；长键截断 200 |
| unit 纯函数 | T-RLH3 | 值/元素/正文类型 | 值非数组、元素非 plain object、`body` 非字符串分别返回冻结文案 |
| unit 纯函数 | T-RLH4 | 单文件数量 | 100 通过，101 拒绝 `too many comments for file: <p> (max 100)` |
| unit 纯函数 | T-RLH5 | 总数量 | 500 通过，501 拒绝 `too many comments (max 500)` |
| unit 纯函数 | T-RLH6 | 文本长度 | 10,000 通过，10,001 拒绝（正文/总体意见各自文案） |
| unit 纯函数 | T-RLH7 | 字节优先与总字节 | 顶层字节超限先于遍历拒绝（畸形超大载荷不进入逐条校验）；恰好 256 KiB 通过，+1 字节拒绝 `review payload too large (max 262144 bytes)` |
| unit 纯函数 | T-RLH8 | 码点计数 | 中文/emoji 按 Unicode 码点计数（不因 UTF-16 代理对提前判超） |
| unit 纯函数 | T-RLH9 | 白名单拷贝 | 保留 `id/anchor/body/createdAt`，丢弃 `extra`/未知字段；不修改原对象 |
| unit 纯函数 | T-RLH10 | 错误类型 | `ReviewValidationError.code==='BAD_USER_INPUT'`；不写日志 |
| unit（service） | T-RLH11 | 逐条 CAS 命中 | 仅命中记录推送 `session_review_updated` + 唤醒；返回迁移条数 |
| unit（service） | T-RLH12 | 候选未命中 | 已被提交/超时的候选不推送、不唤醒、不重复写 |
| unit（service） | T-RLH13 | `sessionId` 作用域 | `cancelPendingReview(...,{sessionId})` 对非本会话 id 不迁移 |
| unit（service） | T-RLH14 | 扫描窗口 | 只取 `PENDING && createdAt<cutoff`，`sort(createdAt:1).limit(batch)` |
| unit（service） | T-RLH15 | 扫描幂等 | 重复扫描已取消记录零推送；`cancelled` 计数只含本次迁移 |
| unit（service） | T-RLH16 | 提交校验前置 | 非法载荷不执行 CAS、不改状态；合法载荷继续 CAS；`findOne` 携带 `status:'PENDING'` |
| unit（service） | T-RLH17 | 提交竞争与终态 | 已终态/非本人 + 畸形载荷 → `Review not found or already resolved`（**无** `BAD_USER_INPUT` 扩展码），`findOneAndUpdate` 未调用；并发 CAS 未命中同文案 |
| unit（service） | T-RLH18 | 等待结果 | `generation_cancelled` 唤醒结果与 MCP 回执同源 |
| unit（MCP） | T-RLH19 | 空集合拒绝 | 全部越界/空串/重复 → `INVALID_PARAMS`，message 含 `no valid files` + `skipped N`；`createForMcp` 零调用 |
| unit（MCP） | T-RLH20 | 部分无效 | 有效集合非空 → 创建；回执 `skipped` 仅含被剔除项 |
| unit（MCP） | T-RLH21 | 去重/上限 | 重复路径只保留一个；51 个 → `too many files (max 50)` |
| unit（MCP） | T-RLH22 | 登记后取消 | 通知命中 entry 且有 `reviewId` → CAS `generation_cancelled`，等待方被唤醒 |
| unit（MCP） | T-RLH23 | 创建前取消（tombstone） | 创建完成时 entry 已 `cancelled` → 立即收敛并返回取消回执，不进入等待 |
| unit（MCP） | T-RLH24 | 未命中/缺号 | 未知 `requestId`/缺 `requestId`/非字符串数字 → no-op、不报错 |
| unit（MCP） | T-RLH25 | 请求号归一 | 数字 `1` 与字符串 `"1"` 命中同一 entry |
| unit（MCP） | T-RLH26 | `finally` 注销 | 成功/取消/异常后 entry 删除；不误删新 entry |
| unit（MCP） | T-RLH27 | 先注册等待器再回读 | `createForMcp` 返回后先注册 waiter；提交/取消发生在回读窗口仍能唤醒；已终态直接回执且 timer 被清理 |
| unit（dispatch） | T-RLH28 | 通知透传 | `notifications/cancelled.params.requestId` 到达 handler；平台通知返回 202；无 `id` 不拼 error |
| unit（session） | T-RLH29 | 停止生成联动 | 先 `acp:cancel` 后 `cancelBySession('generation_cancelled')`；评审收敛失败仍 `true` 且告警；守卫失败零联动 |
| unit（resolver） | T-RLH30 | 错误映射 | 校验错误 `extensions.code='BAD_USER_INPUT'`；不存在文案无扩展码；未登录不变 |
| unit（sweeper） | T-RLH31 | 启动/周期/关闭 | 启动立即扫一次；`0` 不周期；正数周期；`stop` 清理 |
| unit（sweeper） | T-RLH32 | 单飞/异常 | 重叠 tick 跳过；异常只 warn 不抛出；下一轮继续 |
| unit（migration） | T-RLH33 | 索引 | 名称/键正确；重复执行幂等；模型声明同名同键 |
| unit（web） | T-RLH-WEB1 | 原因文案 | `timeout/session_closed/generation_cancelled` 中文；未知 `null` |
| unit（web） | T-RLH-WEB2 | 合并短路 | 相同值返回原对象；新增键写入；批量合并窗口内外 |
| unit（web） | T-RLH-WEB3 | 终态单调 | `APPROVED/REJECTED/COMMENTED/CANCELLED` 不被 `PENDING` 覆盖 |
| unit（web） | T-RLH-WEB4 | 合并幂等与窗口外保留 | `mergeReviewStatuses` 重复应用同一批 rows 结果不变（幂等）；窗口外已有终态键保留；空 rows 返回原对象 |
| unit（web） | T-RLH-WEB5 | 面板原因 | 面板渲染中文原因；未知原因仅徽标 |
| unit（web） | T-RLH-WEB6 | 面板回调 | 非空评审回调 `onStatusChange(id,status)`；状态变化再回调；无评审不回调 |
| unit（web） | T-RLH-WEB7 | 预览透传 | `PreviewPane` 将回调透传 `renderReview`/懒加载面板 |
| unit（web） | T-RLH-WEB8 | 窗口外纠正 | 列表上限外旧评审打开后标签状态被纠正为真实终态 |
| unit（web） | T-RLH-WEB9 | 终态不回退 | 轮询窗口内 PENDING 不覆盖已终态 |
| unit（web） | T-RLH-WEB10 | 会话切换 | 切换会话状态表重置、SSE 非本会话事件被忽略 |
| API | API-RLH1~5 | 入口空集合与文件解析 | 见独立 spec §4.1 |
| API | API-RLH6~19 | 提交载荷校验 | 见独立 spec §4.2 |
| API | API-RLH20~25 | MCP 取消联动 | 见独立 spec §4.3 |
| API | API-RLH26~28 | 停止生成联动 | 见独立 spec §4.4 |
| API | API-RLH29~31 | 会话结束并发 | 见独立 spec §4.5 |
| API | API-RLH32~35 | 后台扫描兜底 | 见独立 spec §4.6 |
| API | API-RLH36~38 | 读取与 SSE 兼容 | 见独立 spec §4.7 |
| API | API-RLH39~42 | 鉴权与隔离 | 见独立 spec §4.8 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

- 集合 `sessionreviews` **无字段/结构变更**；`cancelReason` 仅扩值域（无枚举约束）。
- 新增索引：`{ status: 1, createdAt: 1 }`，名称 `session_review_status_created`；只建索引、不回填。
- 进程内状态（不落库）：`waiters`、MCP 请求关联表（`session-review-request-registry.ts`），单实例前提，重启即失，由扫描兜底。

### 6.2 执行顺序（实现与部署）

1. 先落模型索引声明与迁移 044（代码 + 迁移测试），确保扫描查询有索引可用。
2. 再落服务逐条 CAS 与扫描器（依赖索引形态，但不强依赖索引已建）。
3. agent-api 启动时 `runMigrations` 在 `app.listen` 之前执行；迁移 044 幂等，失败仅告警（与既有迁移一致，不阻塞启动）。
4. 扫描器在 `app.listen` 回调内启动（DB/Redis 就绪后），启动即扫一次，随后按 `SESSION_REVIEW_SWEEP_INTERVAL_MS` 周期执行。
5. 发布顺序：agent-api（含迁移与扫描器）→ agent-web；不需要为前端单独安排迁移窗口。
6. 存量数据：无需回填；历史 `PENDING` 超过 `MCP_REVIEW_TIMEOUT_MS` 的记录会在首个扫描轮次被收敛（符合 PRD 功能点 2）。

## 7. 上线单

### 7.1 发布步骤

1. **合并前**：`pnpm --dir servers/agent-api test`（全量单测）、`pnpm --dir servers/agent-api run build`、`pnpm --dir apps/agent-web test`、`pnpm --dir apps/agent-web run build`；`tests/api` 串行跑既有 `session-review.test.ts` + 新 spec。
2. **agent-api 发布**：滚动/重启实例；确认启动日志出现迁移 044（`migration/044-session-review-status-created-at-index`）与扫描器启动日志（`session-review-sweeper` 或 `review.sweep` 首轮）。
3. **索引核对**：`db.sessionreviews.getIndexes()` 含 `session_review_status_created`（`{status:1,createdAt:1}`），且旧索引仍在。
4. **agent-web 发布**：静态资源发布即可；确认评审标签状态与面板原因文案正常。
5. **冒烟**：发起一次评审 → 提交通过；发起一次评审 → 停止生成 → 评审变「已取消（已停止生成）」；构造一个超过 30 分钟的 `PENDING`（测试库）→ 一个扫描周期内变「已取消（等待超时）」。

### 7.2 回滚方案

| 场景 | 动作 | 数据影响 |
|---|---|---|
| 扫描器异常/DB 压力 | 设 `SESSION_REVIEW_SWEEP_INTERVAL_MS=0` 并重启 agent-api（保留启动一次清理，关闭周期扫描）；无需回滚镜像 | 无 |
| agent-api 需整体回滚 | 回滚镜像到上一版本 | 索引保留（多余索引不影响正确性，无需删除）；迁移记录 044 保留，再次升级时跳过 |
| agent-web 需回滚 | 回滚静态资源 | 新 `cancelReason` 值在旧前端降级展示（可能显示原始英文枚举，功能不阻断） |
| 契约口径问题 | 仅注释变更，无结构回滚需求 | 无 |

> 回滚后已知限制：旧版本 agent-api 无扫描器，重启后的遗留 `PENDING` 会重新变成僵尸单（回滚前请确认存量已收敛或接受该限制）。

### 7.3 监控告警

| 指标/日志 | 阈值建议 | 处置 |
|---|---|---|
| `sessionreviews` 中 `status=PENDING AND createdAt < now-2×MCP_REVIEW_TIMEOUT_MS` 数量 | > 0（持续 10 分钟） | 检查扫描器是否启动/索引是否命中/日志 `review.sweep.failed` |
| `review.sweep.cancelled` | 连续多轮 > 0 | 排查是否仍有旧版本实例或客户端长挂起；确认 `MCP_REVIEW_TIMEOUT_MS` 配置 |
| `review.sweep.failed` | 任意持续出现 | 查看 `err`；检查 Mongo 连接/索引冲突 |
| `review.submit.rejected`（`reason=size/count`） | 突增 | 排查前端批注聚合回归或异常客户端 |
| `review.cancel.failed`（`source=generation/mcp/session`） | 突增 | 检查 Mongo 瞬时异常；确认停止生成仍返回成功（best-effort 语义） |
| `review.mcp.cancel`（`matched=false`） | 比例升高 | 检查 controller/agent-gear 是否按原 `tools/call.id` 回传 `requestId` |
| `cancelGeneration` 接口 p95 | 明显抬升 | 检查评审收敛是否阻塞过久（当前为 await best-effort） |

### 7.4 环境变量清单

| 变量 | 服务 | 默认值 | 说明 |
|---|---|---|---|
| `MCP_REVIEW_TIMEOUT_MS` | agent-api / controller-api / agent-gear | `1800000` | 既有：Review 长等待上限；扫描阈值与其一致（本期不改） |
| `SESSION_REVIEW_SWEEP_INTERVAL_MS` | agent-api | `60000` | 新增：后台扫描周期；`0` = 仅启动时扫一次 |
| `SESSION_REVIEW_SWEEP_BATCH_SIZE` | agent-api | `200` | 新增：单轮候选上限（正数，非法回退默认） |
| `Parameters__session-review-sweep-interval-ms` | Aspire AppHost → agent-api | `60000` | 新增部署参数（Aspire `Parameters__*` 覆盖），透传为 `SESSION_REVIEW_SWEEP_INTERVAL_MS`；仅测试轮次覆盖为 `1500`，生产保持默认 |

> 无新增 secrets；仅 `aspire/AgentGear.AppHost/AppHost.cs` 新增 `session-review-sweep-interval-ms` 参数透传（默认 `60000`，显式回读 `builder.Configuration["Parameters:session-review-sweep-interval-ms"]`）；`deploy/k8s` / `deploy/images` / `aspire/manifest` 零变更。

## 8. 代码事实核对

> 事实优先级：代码 > 契约 > 领域模型文档。以下为本次实现必须对齐的现状事实（文件:行号为计划编制时基线）。

| 编号 | 现状事实 | 实现影响 |
|---|---|---|
| F1 | `resolveReviewFiles` 仅校验 `rawFiles` 非数组/空；过滤后未校验 `files.length===0`（`session-preview-tools.ts:94-126`） | 新增空集合拒绝；放在 `createForMcp` 之前 |
| F2 | `notifications/cancelled` 直接 `return { result: {} }`，无关联（`session-preview-tools.ts:149-151`） | 改为按 `sessionId+requestId` 关联 |
| F3 | `mcp-dispatch` 将整个 `request` 透传平台 handler；平台通知 await handler 后统一 202；`params` 类型未含 `requestId`（`mcp-dispatch.ts:204-279`） | 扩类型并透传；不改中继语义 |
| F4 | 模型 `cancelReason` 无枚举；无 `{status,createdAt}` 索引；注释仅两值（`models/session-review.ts`） | 扩注释 + 增索引声明；值域扩展 |
| F5 | `submit` 直接 CAS，无前置读/校验（`session-review-service.ts:187-214`） | 前置读 `files` + 校验 + 白名单拷贝 |
| F6 | `cancelBySession` = `find` → `updateMany` → 遍历旧候选无条件 `wakeWaiter` + `notify`（`session-review-service.ts:217-232`） | 改逐条 CAS；只对命中推送/唤醒 |
| F7 | `timeoutReview` 单条 CAS 后 `notify` + `wakeWaiter`（`session-review-service.ts:259-274`） | 抽为 `cancelPendingReview` 复用 |
| F8 | `waitForResolution` 进程内 `waiters` + `setTimeout`，超时 CAS（`session-review-service.ts:238-290`） | 保留快路径；扫描兜底 |
| F9 | 无后台扫描器；启动钩子在 `app.listen` 回调统一调度（`index.ts:404-412`） | 新增调度模块并接入 |
| F10 | 会话 `ended/removed` 已在 `index.ts:376-383` 调 `cancelBySession('session_closed')` | 复用新逐条 CAS 实现 |
| F11 | 迁移最后编号 `043`，启动列表 `index.ts:242-287`；迁移日志走 `logger.child`（043 先例） | 新增 044 并登记 |
| F12 | `config` 有 `toNonNegativeInt`/`toPositiveInt`，`agentGearVersionRefreshIntervalMs` 以 `0` 表示关闭周期（`config/index.ts:19-28,93`） | 扫描周期沿用同语义 |
| F13 | resolver `submitSessionReview` 直接 `new GraphQLError(message)`，无扩展码（`resolvers/session.ts:1013-1016`） | 校验错误补 `BAD_USER_INPUT`；既有文案保持无码 |
| F14 | 手写 schema `SessionReview.cancelReason` 注释仍仅两值（`graphql/schemas/session.ts:263`） | 与契约同步注释 |
| F15 | `cancelGeneration` 仅 publish `acp:cancel` 后返回 `true`（`services/session.ts:1553-1566`）；resolver 仅白名单透传只读错误（`resolvers/session.ts:1018-1040`） | 追加评审收敛（best-effort，仍 `true`） |
| F16 | 契约 `submitSessionReview` 注释仅提交 CAS 语义；`cancelGeneration` 无联动说明（`contracts/agent-session.graphql:1198-1200`） | 补注释（D2） |
| F17 | `SessionView` 轮询 `onCompleted` **整体替换**状态表；SSE 合并但不按会话过滤（`SessionView.tsx:404-416,448-454`） | 改合并 + 过滤 + 按会话重置 |
| F18 | `PreviewPane` 只向 `ReviewPanel` 传 `reviewId/sessionId/onAnnotation`；`renderReview` 仅接收 `reviewId`（`PreviewPane.tsx:140,263-278`） | 增回调透传 |
| F19 | `PreviewTabBar` 缺失状态回退 `PENDING`（`PreviewTabBar.tsx:59-61`） | 保留兜底；打开面板后纠正 |
| F20 | `ReviewPanel` 15s 轮询单条评审但不回写上层；取消原因直接渲染英文枚举（`ReviewPanel.tsx:62-67,139-141`） | 增回调 + 中文映射 |
| F21 | 既有 API 套件 `tests/api/src/agent-api/session-review.test.ts` 已提供 fake controller + MCP relay + SSE 观测样板（`callPreviewTool` 固定 `id:1`） | 复用样板，新增 `startPreviewTool`（可指定 `id`）与通知 helper |
| F22 | `review-status.ts` 已是侧边栏与标签栏的单一来源；`ReviewCollapseGroup.test.tsx` 断言「等待超时」 | 直接扩展该来源；回填测试而非新建映射 |

## 9. 计划期裁决

| 编号 | 议题 | 选项 | 裁决 | 理由 |
|---|---|---|---|---|
| D1 | 取消原因中文文案（审核项 1，**须保留至人类最终确认节点裁决**） | A：等待超时/会话已关闭/已停止生成；B：超时/会话结束/已停止生成 | **预选 A**（若人类裁定 B，则同步改 `review-status.ts` 与既有单测） | 复用既有侧边栏单一来源与既有单测，语义等价且更具体；未知原因返回 `null`，仅展示「已取消」徽标，避免英文透出与「已取消（已取消）」。PRD/提案文案尚为「超时/会话结束/已停止生成」，最终以此人类裁决为准 |
| D2 | 三类补充载荷文案（审核项 2） | 不冻结/实现期随手写 | **冻结**：`fileReviews value must be an array: <path>`、`comment must be a plain object: <path>`、`comment body must be a string: <path>`、`duplicate file path after normalization: <path>` | 稳定可断言；与提案既有文案同风格；同步契约注释 |
| D3 | MCP 取消竞态（审核项 3） | 静默容忍短窗口 / 预登记 tombstone | **tombstone** | 登记先于 `createForMcp`，取消可在创建前到达；创建完成即检查并收敛，确定性可测；`finally` 注销避免泄漏 |
| D4 | `cancelGeneration` 收敛失败（审核项 3） | 报 internal error / best-effort 返回 `true` | **best-effort** | `acp:cancel` 已下发，停止语义已生效；评审收敛失败只影响展示，告警即可，不应让用户看到失败 |
| D5 | 前端会话切换与终态（审核项 3） | 仅合并 / 合并 + 重置 + 终态守卫 | **合并 + 按会话重置 + 终态单调** | 避免跨会话键累积；防止迟到轮询把终态回退为黄色 PENDING |
| D6 | 审核项 4 笔误 | 不修 / 顺手修 | **修**：提案 §2.4「预演/契约」「SSEMCP」→「契约与领域模型」「SSE / MCP」；领域模型 `01-聚合与实体.md` 存量「迁移 033」→「迁移 034」 | 纯文档勘误，零行为影响；代码事实优先于领域文档 |
| D7 | 扫描器配置语义 | 新增 enabled 开关 / 复用 interval | **interval**：`>0` 周期，`0` 仅启动一次；非法回退 60000 | 与 `agentGearVersionRefreshIntervalMs` 同模式，变量最少 |
| D8 | 错误文案中的路径 | 原样回显 / 截断 | **截断 200 字符并去换行**；MCP skipped 列举 ≤5 项、每项 ≤80 字符 | 防日志/响应放大，保持可诊断 |
| D9 | 日志级别 | 全 info / 分级 | 生命周期与结果 `info`；空轮/命中细节 `debug`；失败 `warn`；错误进 `err` | 遵循 common-rules 级别口径 |
| D10 | 校验与归属顺序 | 先校验后归属 / 先归属后校验 | **先归属 + `PENDING` 读，再校验** | 非本人/不存在统一返回既有文案，不泄露存在性，也不因载荷差异暴露评审存在 |
| D11 | 批注白名单字段 | 原样落库 / 白名单 | **保留 `id/anchor/body/createdAt`**，其余丢弃 | 防任意字段落库；与提案 §5.5 一致 |
| D12 | 文本长度单位 | UTF-16 长度 / Unicode 码点 | **码点** `[...str].length` | 中文与 emoji 计数符合用户直觉；总载荷仍按 UTF-8 字节 |
| D13 | 校验错误码 | 复用既有文案 / 新增稳定码 | **`BAD_USER_INPUT` + 逐字文案** | 与仓内既有约定一致；前端可 toast 原文 |
| D14 | 终态迁移出口 | 各处各自 CAS / 单一出口 | **`cancelPendingReview` 单一出口** | 保证推送/唤醒只发生在迁移成功之后；扫描/批量/MCP/停止生成共用 |
| D15 | 扫描查询过滤 | 加租户过滤 / 不加 | **不加租户过滤**，只取 `_id`，不返回内容 | 跨用户兜底需要全量；写入只改状态，不写租户字段 |
| D16 | `cancelBySession` 返回值 | 候选数 / 迁移数 | **迁移数** | 与提案 §5.4 一致；调用方当前均忽略返回值 |
| D17 | MCP 回执终态构造 | 内联 / 抽函数 | **抽 `buildReviewToolResult`** | 终态/取消/`skipped` 统一，避免三处漂移 |
| D18 | 关联表键冲突 | 字符串覆盖 / entry 句柄 | **entry 句柄 + 值匹配删除** | 同一 `requestId` 复用不误删新请求；测试可重置 |
| D19 | 扫描候选批量 | 全量 / 小批量 | **默认 200，可配置**；单飞防重入 | 控制单轮 DB 压力，异常不叠加 |
| D20 | 文档/版本影响 | 更新领域模型 / 零 diff | **零 diff**（仅 D6 勘误） | 上游已同步事实；实现期核对无偏差则 PR 描述注明「已核对，无回写」 |
| D21 | 归一键冲突 | 静默覆盖 / 合并计数 / 拒绝 | **拒绝 `duplicate file path after normalization: <path>`** | 避免静默丢批注或合并后绕过单文件 ≤100；客户端可显式修正 |
| D22 | 等待器注册与终态回读顺序 | 先回读再注册 / 先注册等待器再回读 | **先同步注册 `waitForResolution`，再回读终态并用 `settleRegisteredWaiter` 唤醒** | 消除「提交/取消早于等待登记」导致的 30 分钟悬挂；`timeoutReview` 异常路径仍兜底唤醒 |

## 10. 验收 checklist

### 10.1 功能与契约

- [ ] 全部文件无效时 `review` 返回 `INVALID_PARAMS`，message 含 `no valid files` 与 `skipped` 提示；无记录、无 SSE、无通知。
- [ ] 部分文件无效时正常创建，回执 `skipped` 仅含被剔除项；重复路径去重；>50 拒绝。
- [ ] `submitSessionReview` 对结构/键域/值/数量/文本/字节非法输入返回 `BAD_USER_INPUT` + 冻结文案；评审保持 `PENDING`，修正后可成功提交。
- [ ] 合法提交仍写 `fileReviews/comment/resolvedAt`，白名单外字段不落库；`{}` + 总体意见可提交为 `COMMENTED`。
- [ ] `cancelGeneration` 先下发 `acp:cancel`，再收敛该会话全部 `PENDING` 为 `generation_cancelled`；收敛失败仍返回 `true` 并告警；不影响其它会话。
- [ ] MCP `notifications/cancelled`（数字/字符串 `requestId`）使原 `tools/call` 返回 `{cancelled:true, reason:'generation_cancelled'}`；未知/缺失请求号 no-op；创建前到达也能收敛。
- [ ] 会话 `ended/removed` 逐条 CAS，仅迁移成功的记录推送/唤醒；已提交结论不被覆盖。
- [ ] 重启/无等待方的过期 `PENDING` 在一个扫描周期内收敛为 `CANCELLED(timeout)`；重复扫描不重复推送。
- [ ] `sessionReviews` / `sessionReview` / SSE 均能读到 `generation_cancelled`；旧值 `timeout/session_closed` 兼容。
- [ ] 前端打开列表窗口外的旧评审后，标签状态点纠正为真实终态；终态不被轮询 PENDING 回退；切换会话状态表重置。

### 10.2 数据与运维

- [ ] 迁移 044 幂等执行并创建 `session_review_status_created`；模型声明与迁移同名同键。
- [ ] 生产 `autoIndex=false` 下索引由迁移创建；旧索引保留。
- [ ] `SESSION_REVIEW_SWEEP_INTERVAL_MS=0` 仅启动扫一次；`>0` 周期执行；定时器 `unref`。
- [ ] 日志事件与字段符合 `contracts/observability.md`；无正文/总体意见/文件内容；无 `console.*`。
- [ ] 发布顺序 agent-api → agent-web；回滚步骤可执行（§7.2）。

### 10.3 测试与文档

- [ ] T-RLH1~33 全绿；`T-SR*` 既有断言按 §4.1 回填后全绿。
- [ ] T-RLH-WEB1~10 全绿；`ReviewPanel/PreviewPane/PreviewTabBar/ReviewCollapseGroup/SessionView` 既有用例零回归。
- [ ] API-RLH1~42 按独立 spec 串行通过（扫描用例在 `SESSION_REVIEW_SWEEP_INTERVAL_MS=1500` 轮次）。
- [ ] `pnpm --dir servers/agent-api run build`、`pnpm --dir servers/agent-api test`、`pnpm --dir apps/agent-web run build`、`pnpm --dir apps/agent-web test`、`pnpm --dir apps/agent-web run graphql:check` 全绿。
- [ ] 领域模型核对 8 条无偏差（或已回写）；PR 描述列出「已核对，无回写」或受影响文档。
- [ ] D6 文档勘误已提交；契约注释与手写 schema 注释同步。

## 11. 命令参考

```bash
# 服务编排（唯一允许方式）
aspire start
aspire wait agent-api admin-api controller-api
aspire describe agent-api

# agent-api
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# agent-web
pnpm --dir apps/agent-web test
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run graphql:check

# API 集成（串行；勿与 tests/e2e 并行；扫描用例需专用周期：
# 先以 Parameters__session-review-sweep-interval-ms=1500 aspire start，再以 SESSION_REVIEW_SWEEP_INTERVAL_MS=1500 运行测试）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
SESSION_REVIEW_SWEEP_INTERVAL_MS=1500 \
pnpm --dir tests/api test -- run src/agent-api/session-review-lifecycle-hardening.test.ts
```

## 12. 相关文档

- 关联技术提案：[`../proposals/20261214-feat-review-lifecycle-hardening.md`](../proposals/20261214-feat-review-lifecycle-hardening.md)
- 关联 PRD：[`../../product/draft/20261214-review-lifecycle-hardening.md`](../../product/draft/20261214-review-lifecycle-hardening.md)
- 独立 API spec：[`20261214-feat-review-lifecycle-hardening-api-spec.md`](20261214-feat-review-lifecycle-hardening-api-spec.md)
- 契约：[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)、[`contracts/agent-session-websocket.md`](../../../contracts/agent-session-websocket.md)、[`contracts/agent-session.openapi.yaml`](../../../contracts/agent-session.openapi.yaml)、[`contracts/observability.md`](../../../contracts/observability.md)
- 领域模型：[`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`](../../knowledges/domain/50-会话与交互/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/50-会话与交互/01-聚合与实体.md)
- 规范：[`../common-rules.md`](../common-rules.md)、[`../backend-rules.md`](../backend-rules.md)、[`../frontend-rules.md`](../frontend-rules.md)、[`../frontend-testing-architecture.md`](../frontend-testing-architecture.md)、[`../ui-ux-standards.md`](../ui-ux-standards.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)
- 关联 Issue：[#764](https://github.com/Deliay/z-agent-gear/issues/764)
