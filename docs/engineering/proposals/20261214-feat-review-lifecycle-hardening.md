---
description: 会话评审（Session Review）生命周期健壮性加固技术方案——空评审入口拒绝、超时遗留单后台 CAS 兜底扫描、停止生成与 MCP 取消联动收敛、cancelBySession 逐条原子 CAS、提交载荷结构与体积校验、前端评审状态单条回写
type: Permanent
---

# 会话评审生命周期健壮性加固 - 技术提案

**功能名称**: 会话评审生命周期健壮性加固（Issue #764）
**关联 PRD**: [[../../product/draft/20261214-review-lifecycle-hardening.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-review-lifecycle-hardening`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（随本方案同一分支/同一 PR 提交）

> 本文是既有会话评审能力（MCP `review` 工具 + `SessionReview` 状态机 + SSE + 通知出站）的**生命周期加固增量**。本方案只写技术设计：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

会话评审是一条「Agent 同步阻塞等待人类结论」的链路：Agent 经平台 MCP 工具发起 `PENDING` 评审 → 人类在预览区批注并给出总体结论 → 平台 CAS 收敛终态并唤醒等待方 → Agent 收到结论继续。当前实现的**生命周期权威源是进程内状态**：

- 超时取消依赖 `waitForResolution` 注册的进程内 `setTimeout`；
- 等待方是进程内 `Map<reviewId, Waiter>`；
- MCP `notifications/cancelled` 与 `tools/call` 之间没有任何关联表；
- 批量取消先查后改、再无条件广播。

这让链路在「进程重启、用户中断、并发提交、长会话、恶意/异常载荷」五类非理想条件下失去收敛能力。具体代码事实与问题定位见 §1.4。

### 1.2 目标

| 编号 | 技术目标 | 可验证结果 |
|---|---|---|
| G1 | 入口不产生空评审 | 文件解析后有效集合为空时返回参数错误，不落库、不推送、不建通知 |
| G2 | 超时权威与进程解耦 | 重启后遗留 `PENDING` 超过阈值由后台扫描 CAS 收敛为 `CANCELLED(timeout)` |
| G3 | 中断联动收敛 | 停止生成与 MCP 取消都能定位并收敛对应评审，Agent 收到明确取消结果 |
| G4 | 取消只作用于未决记录 | 批量取消逐条 CAS，只为真正迁移成功的记录推送与唤醒 |
| G5 | 提交载荷有明确边界 | 结构/键域/数量/体积校验前置于 CAS，非法输入返回稳定错误码与文案 |
| G6 | 前端状态单条权威 | 打开评审标签后以单条最新状态回写标签状态表，不受列表上限影响 |
| G7 | 取消原因可枚举可降级 | `cancelReason` 值域扩展并保持旧客户端降级展示 |

### 1.3 范围

**在范围**：

- 评审文件解析的「空有效集合」拒绝语义（含 skipped 提示）。
- 评审超时的后台兜底扫描：启动时一次 + 周期性扫描，逐条原子 CAS，幂等推送。
- 停止生成（`cancelGeneration`）与 MCP `notifications/cancelled` 的联动取消，以及「MCP 请求号 → 评审」关联。
- `cancelBySession` 的原子化改造（消除先查后改 + 无条件广播的竞态）。
- `submit` 的 `fileReviews` 结构与体积校验（普通对象、路径键域、批注数量、文本长度、总载荷字节）。
- 前端评审标签状态表与单条评审状态的回写收敛。
- 领域模型同步与契约注释更新。

**不在范围**：

- 评审形态扩展（新增状态、逐文件独立结论、草稿持久化、多人会签等）。
- 多副本/多实例下的分布式超时调度与分布式等待方（沿用单实例部署前提；扫描以 CAS 保证幂等，但等待方仍在进程内）。
- 会话关闭/断连/恢复状态机本身的改动。
- 控制器与 `agent-gear` 侧 30 分钟长请求超时的调整（沿用按 serverName 放宽的既有契约）。
- 通知出站（Outbox/渠道）语义变更。
- 前端评审面板的信息架构与视觉规范重构。
- 评审列表上限策略的整体重设计（本次仅做单条状态回写兜底）。

### 1.4 现状核对（审计项与代码事实对齐）

| 编号 | 现状事实 | 后果 |
|---|---|---|
| A1 | `resolveReviewFiles` 仅校验 `rawFiles.length === 0`；过滤越界/空串/重复后直接返回 `ok`，未校验 `files.length === 0` | 有效集合为空仍创建 `PENDING` 评审，阻塞 Agent 至超时 |
| A2 | 超时定时器只在 `waitForResolution` 注册；`waiters` 为进程内 `Map` | 重启后无定时器，DB `PENDING` 永不超时 |
| A3 | `cancelGeneration` 只 `publish('session:command', {type:'acp:cancel'})`，不接触评审 | 停止生成后评审僵尸化 |
| A4 | `handleSessionPreviewToolRequest` 对 `notifications/cancelled` 直接 `return { result: {} }`，无请求号关联 | MCP 取消无法定位评审 |
| A5 | `cancelBySession` = `find({sessionId,status:'PENDING'})` → `updateMany` → 遍历**旧列表**无条件 `wakeWaiter` + 推送 `CANCELLED` | 并发提交成功的记录被误广播 `CANCELLED`，前端状态被覆盖 |
| A6 | `submit` 直接以 `findOneAndUpdate` CAS 写入 `Schema.Types.Mixed` / GraphQL `JSON!` 的 `fileReviews`，无结构/键域/数量/体积校验 | 畸形或超大载荷入库，渲染与存储风险 |
| A7 | 前端 `GET_SESSION_REVIEWS` 后端 `cap = 20`；`PreviewTabBar` 对缺失状态 `?? 'PENDING'`；`ReviewPanel` 单条轮询但不回写上层 | 长会话旧标签状态色回退黄色 |
| A8 | 既有 CAS 用 `findOneAndUpdate({_id,status:'PENDING'})`（提交/超时） | 结论单调性本身正确，但**批量取消**绕过了逐条 CAS 语义 |

## 2. 技术架构

### 2.1 现状链路与缺口

```mermaid
flowchart LR
    AG[Agent] -->|MCP tools/call review| D[mcp-dispatch]
    D --> H[session-preview-tools handler]
    H --> V[resolveReviewFiles]
    V --> SV[SessionReviewService]
    SV --> DB[(sessionreviews)]
    SV -->|PENDING| SSE1[SSE session_review_requested]
    SV -->|waitForResolution| W[进程内 waiters + setTimeout]
    U[用户] -->|submitSessionReview| G[GraphQL resolver]
    G --> SV
    SV -->|CAS 终态| DB
    SV -->|wake + SSE| W2[SSE session_review_updated]
    S[会话 ended/removed] -->|cancelBySession| SV
    CG[停止生成] -.->|仅 acp:cancel| AG
```

缺口：等待方与超时都在进程内（A2）；中断无联动（A3/A4）；批量取消绕过逐条 CAS（A5）；入口与载荷无边界（A1/A6）；前端状态只有列表源（A7）。

### 2.2 目标架构

```mermaid
flowchart TB
    subgraph agent-api
        D[mcp-dispatch] --> H[Review 工具处理器]
        H --> FV[文件解析：空集合拒绝]
        H --> REG[MCP 请求关联表<br/>sessionId:requestId → reviewId]
        H --> SVC[SessionReviewService<br/>状态机 + 逐条 CAS + waiters]
        SW[Review 超时扫描器<br/>启动 + 周期] --> SVC
        CG[cancelGeneration] --> SVC
        SESS[会话生命周期 ended/removed] --> SVC
        GQL[GraphQL submitSessionReview] --> VAL[载荷校验器]
        VAL --> SVC
        SVC --> DB[(sessionreviews<br/>status, createdAt 索引)]
        SVC --> SSE[SSE session_review_updated]
    end
    subgraph agent-web
        POLL[sessionReviews 轮询 15s] --> MAP[reviewStatuses 状态表]
        PANEL[ReviewPanel 单条查询] -->|onStatusChange 回写| MAP
        MAP --> TAB[PreviewTabBar 状态点]
    end
```

关键变化：**超时权威**从「仅进程内定时器」升级为「进程内定时器（快路径）+ 后台扫描（兜底权威）」；**取消来源**统一收敛到 `SessionReviewService` 的逐条 CAS 出口；**MCP 取消**通过进程内请求关联表定位；**载荷校验**前置于 CAS；**前端状态**在列表源之外增加单条权威回写。

### 2.3 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + Apollo Client v4 + SSE | 复用会话页状态表与预览区组件，不新增轮询源 |
| 后端 | Node.js 24 + TypeScript strict + Express + GraphQL Yoga | 复用 `SessionReviewService`、MCP dispatch、SSE |
| 数据库 | MongoDB + Mongoose | `sessionreviews` 增加扫描索引；无新集合 |
| 缓存 | 无新增 | 关联表与等待方保持进程内（单实例前提） |
| 观测 | pino 结构化日志（`contracts/observability.md`） | 扫描/校验/取消分原因记录，不含批注正文 |

### 2.4 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 文件解析（Review 工具入口） | 路径归一、越界剔除、去重、空集合拒绝 | 有效集合为空 → `INVALID_PARAMS` + skipped 提示 |
| 载荷校验器 | `fileReviews` 结构/键域/数量/体积校验 | 纯函数、无副作用、稳定错误码 |
| SessionReviewService | 状态机唯一出口：创建、提交、逐条取消、超时、等待方唤醒 | 逐条 CAS、幂等推送、等待方合并 |
| 超时兜底扫描器 | 启动 + 周期扫描过期 `PENDING` | 索引窗口 + 小批量 + 逐条 CAS |
| 中断联动（会话命令 / MCP 通知） | 停止生成、MCP 取消 → 收敛评审 | 请求关联表、请求号归一 |
| SSE / 通知出站 | 状态变更推送 | 复用既有通道，新增取消原因取值 |
| 前端状态桥 | 单条评审状态回写标签状态表 | 合并式状态表、一次性纠正 |
| 契约与领域模型 | GraphQL / SSE / MCP 契约注释与领域模型 | `cancelReason` 值域、错误码 |

## 3. API 契约设计

### 3.1 GraphQL（`contracts/agent-session.graphql`）

**结构无破坏性变更**：`SessionReview`、`SubmitSessionReviewInput`、`sessionReviews`、`submitSessionReview` 的字段与入参保持不变。

变更 1：`SessionReview.cancelReason` 值域由 `timeout | session_closed` 扩展为 `timeout | session_closed | generation_cancelled`。

```graphql
type SessionReview {
  # ...
  # 取消原因（status=CANCELLED 时）：timeout | session_closed | generation_cancelled
  cancelReason: String
}
```

变更 2：`submitSessionReview` 新增可预期的用户输入错误（`extensions.code = BAD_USER_INPUT`），错误文案（稳定、可断言）：

| 触发条件 | 文案 |
|---|---|
| `fileReviews` 非普通对象（数组/null/标量/类实例） | `fileReviews must be a plain object` |
| 键不在该评审 `files` 内 | `fileReviews contains unknown file path: <path>` |
| 单文件批注数超限 | `too many comments for file: <path> (max <N>)` |
| 总批注数超限 | `too many comments (max <N>)` |
| 单条批注正文超长 | `comment body too long (max <N> characters)` |
| 总体意见超长 | `comment too long (max <N> characters)` |
| 总载荷字节超限 | `review payload too large (max <N> bytes)` |
| 记录非 PENDING / 非本人 | 沿用 `Review not found or already resolved` |

> 归属与「不存在」统一文案仍为 `Review not found or already resolved`，不泄露存在性。

### 3.2 MCP 工具契约（`agent-session-preview-tools.review`）

| 场景 | 结果 |
|---|---|
| `files` 缺失/非数组/长度 0 | `INVALID_PARAMS`（既有） |
| 过滤后有效文件为 0 | **新增**：`error.code = INVALID_PARAMS`，message 含 `no valid files` 与 `skipped` 数量/有限列举（长度受控） |
| 有效文件 > 50 | `INVALID_PARAMS`（既有） |
| 部分文件被剔除 | 正常创建；回执 `content` JSON 附 `skipped: string[]`（既有） |
| 评审被超时/会话结束取消 | `content = {cancelled:true, reason:'timeout'|'session_closed'}`（既有） |
| 评审被停止生成/MCP 取消 | **新增**：`content = {cancelled:true, reason:'generation_cancelled'}` |

**MCP 取消关联**：`notifications/cancelled` 的 `params.requestId` 对应此前 `tools/call` 的 JSON-RPC `id`。处理器在进入同步等待前登记 `(sessionId, String(request.id)) → reviewId`，结束（成功/取消/异常）后注销；通知到达时按同一键定位并取消。请求号缺失/无匹配一律 no-op（幂等，不报错）。

### 3.3 事件与错误码

| 通道 | 载荷 | 变化 |
|---|---|---|
| SSE `session_review_requested` | `{ review }` | 不变 |
| SSE `session_review_updated` | `{ review }`；`status=CANCELLED` 时 `cancelReason ∈ {timeout, session_closed, generation_cancelled}` | 值域扩展 |
| 集成事件 `session.review.requested` | 通知出站 | 不变（仅创建时） |
| 后端日志事件 | `review.sweep`（scanned/cancelled/durationMs）、`review.submit.rejected`（reason 分类）、`review.cancel`（reason/source） | 新增结构化字段（无正文） |

错误码约定：

- GraphQL 用户输入：`BAD_USER_INPUT`（与仓内既有约定一致）。
- MCP：`INVALID_PARAMS` / `INTERNAL_ERROR` / `UNAVAILABLE`（既有）。
- 服务内部：`Review not found or already resolved`（既有，逐字保持）。

### 3.4 鉴权与多租户边界

- **单条查询/提交/取消**：仍以 `userOwnedFilter(userId)` 为主键 + 当前租户辅助，不放宽为同租户/同工作区互见；`tenantId` 继续由 `applyTenantScope` 与创建时显式继承会话租户保证。
- **停止生成联动取消**：先经 `actorFilter` 与 `assertControllerWritable`（既有守卫），再仅针对 `sessionId` 内的 `PENDING` 取消；不触碰其他会话。
- **MCP 取消**：关联表键含 `sessionId`，且取消仍走服务层校验（评审必须属于该 `sessionId`），不可跨会话取消。
- **后台扫描**：系统级跨用户扫描，但仅处理 `status=PENDING` 且已过期记录；推送按记录自身 `userId`，不返回任何跨用户内容；不新增对外读接口，不改变可见性。
- **多租户隔离**：扫描的查询不加租户过滤（需要全量兜底），但写入仅限 `CANCELLED(timeout)` 且不写租户字段；读取字段不含敏感内容。

## 4. 数据模型

### 4.1 数据库

**集合 `sessionreviews`（无新字段、无结构变更）**

| 字段 | 类型 | 变化 |
|---|---|---|
| `status` | String enum | 不变（`PENDING/APPROVED/REJECTED/COMMENTED/CANCELLED`） |
| `cancelReason` | String | 值域扩展 `generation_cancelled`（无校验枚举约束，保持宽松兼容） |
| `fileReviews` | Mixed | 不变（写入前由服务层校验） |
| 其余字段 | — | 不变 |

**索引**（新增，迁移兜底创建）：`{ status: 1, createdAt: 1 }`，命名 `session_review_status_created`。

- 支撑扫描窗口 `status=PENDING AND createdAt < cutoff`；既有 `{userId,status,createdAt}` / `{sessionId,status}` 无法覆盖跨用户扫描（前缀为 `userId`/`sessionId`）。
- 只建索引、不回填；幂等 `ensureIndex`，与 `models/session-review.ts` 声明保持一致。

### 4.2 缓存

**无新增持久化缓存。** 以下为进程内运行时状态（明确不落库、重启即失）：

| 状态 | 结构 | 生命周期 | 失效语义 |
|---|---|---|---|
| `waiters` | `reviewId → {resolve, timer}` | 进程生命周期 | 重启丢失；由扫描器兜底收敛 DB |
| MCP 请求关联表 | `sessionId:requestId → reviewId` | 单次 `tools/call` 生命周期 | `finally` 注销；重启丢失（对应请求也随连接结束） |

设计取舍：不引入 Redis 定时/分布式锁，保持与现有单实例部署前提一致；扫描器以 DB CAS 保证多副本下的幂等安全（即便将来多副本也只是重复扫描为空操作）。

## 5. 技术设计

### 5.1 空评审拒绝（入口语义）

- 解析阶段区分「无效输入」与「有效但为空」：
  - 入参缺失/非数组/长度 0 → 既有 `INVALID_PARAMS`；
  - 归一、越界剔除、去重后 `files.length === 0` → **新增失败** `{ ok:false, message }`，`message` 含 `no valid files` 与被剔除数量（列举上限受控，避免回显超长路径）。
- 失败发生在任何写入/推送/通知之前，保证「无记录、无 SSE、无通知」三无。
- 部分有效时行为不变：正常创建，`skipped` 仅在回执中提示。

### 5.2 超时遗留单兜底扫描

- **触发**：`agent-api` 启动完成后执行一次，随后按固定周期（默认 60s，可配置）执行；定时器 `unref`，不阻塞进程退出。
- **候选窗口**：`{ status: 'PENDING', createdAt: { $lt: now - timeoutMs } }`，按 `createdAt` 升序取小批量（默认 200），命中新索引。
- **收敛方式**：逐条 `findOneAndUpdate({ _id, status: 'PENDING' }, { $set: { status:'CANCELLED', cancelReason:'timeout', resolvedAt } }, { new: true })`。仅 CAS 命中才推送 `session_review_updated` 与唤醒等待方（重启后通常无等待方，唤醒为 no-op）。
- **幂等**：CAS 未命中即跳过；重复扫描不会重复推送。
- **与提交竞争**：同一 `PENDING` 只可能被一方迁移；提交先成功则扫描跳过，扫描先成功则提交返回既有「不存在或已处理」。
- **背压**：单轮批量上限 + 轮间等待，避免一次扫描长事务；扫描异常仅告警并等待下一轮。

### 5.3 停止生成与 MCP 取消联动

- **停止生成**：`cancelGeneration` 在既有归属/只读守卫通过后，先下发 `acp:cancel`（保持现有中断时序），再调用 `cancelBySession(sessionId, 'generation_cancelled')` 收敛该会话全部 `PENDING`。无进行中评审时为空操作。
- **MCP 取消**：
  - `tools/call review` 进入等待前，用 JSON-RPC `id` 与 `sessionId` 登记关联；`finally` 注销。
  - `notifications/cancelled` 解析 `params.requestId`（兼容字符串/数字，统一 `String()`），命中关联即对该评审执行 CAS 取消（`generation_cancelled`）并唤醒等待方，使原 `tools/call` 立即返回 `{cancelled:true, reason:'generation_cancelled'}`。
  - 通知未命中/缺少请求号 → no-op（通知是 fire-and-forget，不报错、不阻塞）。
- **双通道幂等**：停止生成与 MCP 取消可能同时到达；两者最终都走逐条 CAS，只有首个命中产生推送与唤醒，另一个为空操作。
- **语义边界**：取消只作用于「该会话/该评审」；不取消同用户其他会话评审。

### 5.4 批量取消原子化（消除竞态）

- 候选集仅取 `_id`（及推送所需 `userId`），不信任候选时点的状态。
- 对每个候选执行 `findOneAndUpdate({ _id, status: 'PENDING' }, …)`：
  - 命中 → 推送 `session_review_updated(CANCELLED)` + 唤醒等待方；
  - 未命中（已被提交/超时/其他取消）→ 跳过，不推送。
- 返回值为**实际迁移成功条数**，而非候选数。
- 由此保证：并发提交成功的记录绝不会收到 `CANCELLED` 广播；前端状态不被覆盖。

### 5.5 提交载荷校验

- **校验时点**：`submit` 内先以归属 + `status=PENDING` 读取该评审（取得声明的 `files` 与允许键域），再执行校验，最后仍用 `findOneAndUpdate({_id,status:'PENDING'})` CAS 写入。读取与写入之间若被并发提交/取消，CAS 未命中返回既有文案。
- **校验规则（纯函数，便于单测与复用）**：

| 维度 | 规则 |
|---|---|
| 顶层结构 | 必须是 plain object（原型 `Object.prototype` 或 `null`）；拒绝数组、`null`、标量、类实例、`Date` |
| 键域 | 每个键必须属于评审 `files` 的展示路径集合；不接受绝对路径、`..`、反斜杠归一后的越界键 |
| 值结构 | 每个值必须是批注数组；元素必须是 plain object |
| 单文件批注数 | ≤ 100 |
| 总批注数 | ≤ 500 |
| 单条正文 | `body` 为字符串且 ≤ 10,000 字符 |
| 总体意见 | `comment` ≤ 10,000 字符 |
| 总载荷 | `JSON.stringify(fileReviews)` 的 UTF-8 字节数 ≤ 256 KiB（`Buffer.byteLength`） |
| 空值语义 | `fileReviews` 允许 `{}`（仅总体意见） |

- **失败语义**：抛出带稳定 `code` 的领域错误，resolver 映射为 `BAD_USER_INPUT`；不写库、不改状态、不推送。
- **成功语义**：写入前对批注对象做白名单拷贝（仅保留 `id/anchor/body/createdAt` 等已知字段），避免任意字段落库。

### 5.6 前端状态单条回写

- **权威优先级**：单条 `sessionReview(id)` 查询 > 列表轮询 > SSE 增量。三者都写入同一 `reviewStatuses` 状态表。
- **回写**：`ReviewPanel` 在获得非空 `sessionReview` 后调用 `onStatusChange(reviewId, status)`；`SessionView` 以值相等短路合并写入（`prev[id] === status ? prev : {...prev,[id]:status}`），避免无谓重渲染。
- **列表合并**：轮询结果由「整体替换」改为「合并覆盖当前窗口」——窗口内以列表为准，窗口外保留已知状态（终态不可逆，不会回退）。
- **传播**：`PreviewPane` 透传 `onReviewStatusChange` 到懒加载 `ReviewPanel`，不改变面板职责与 UI。
- **降级**：状态缺失仍按既有 `'PENDING'` 兜底，但面板打开后会立即纠正；取消原因中文映射（`timeout`→超时、`session_closed`→会话结束、`generation_cancelled`→已停止生成，未知→「已取消」）。

### 5.7 取消原因与等待结果语义

| 来源 | `cancelReason` | `ReviewWaitResult.reason` / MCP 回执 |
|---|---|---|
| 超时（进程定时器或扫描器） | `timeout` | `timeout` |
| 会话 ended/removed | `session_closed` | `session_closed` |
| 停止生成 / MCP 取消 | `generation_cancelled` | `generation_cancelled` |

- `ReviewWaitResult` 的 `cancelled.reason` 联合类型扩展一项；MCP 回执与 SSE 载荷同源。
- 旧客户端/旧数据对未知原因降级展示，不报错。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 超时兜底 | Redis 分布式定时/延迟队列 | DB 索引 + 周期扫描 + 逐条 CAS | **B** | 不引入新基础设施；CAS 天然幂等；与单实例前提一致 |
| 批量取消 | 先查后 `updateMany` + 广播旧候选 | 逐条 `findOneAndUpdate` CAS | **B** | 消除误广播；只对真实迁移推送；代价是 N 次小更新（N 有界） |
| 中断取消原因 | 复用 `session_closed` | 新增 `generation_cancelled` | **B** | 语义可区分，用户可读，便于观测；旧客户端可降级 |
| MCP 取消关联 | 新增持久化映射表 | 进程内请求关联表 | **B** | 生命周期等同单次请求；重启后原请求已断，无需持久化 |
| 载荷校验位置 | resolver 层 | 服务层纯函数 | **B** | 服务层是唯一写口，MCP 与 GraphQL 均可复用；resolver 只做错误映射 |
| 前端状态修正 | 提高列表上限 | 单条状态回写 + 列表合并 | **B** | 治本且不受数据量影响；上限变更只是延迟问题 |
| 扫描索引 | 复用 `{userId,status,createdAt}` | 新增 `{status,createdAt}` | **B** | 扫描跨用户，旧索引前缀不匹配 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | MongoDB 索引迁移 | 新增 `{status,createdAt}`；生产 `autoIndex=false` 依赖迁移兜底 |
| 依赖 | MCP JSON-RPC 请求号 | 取消关联依赖客户端在 `notifications/cancelled.params.requestId` 携带原请求 id |
| 依赖 | 单实例部署前提 | `waiters` 与关联表为进程内；多副本等待方语义不变（既有约束） |
| 约束 | 超时时长 | 沿用 `MCP_REVIEW_TIMEOUT_MS`（默认 30min），扫描阈值与其一致 |
| 约束 | 控制器长请求超时 | 沿用按 serverName 放宽 30min 的既有契约，不改 controller/agent-gear |
| 约束 | 通知出站 | 取消不新增集成事件（仅创建时 `session.review.requested`） |
| 约束 | 可观测性契约 | 新日志走 `contracts/observability.md` 字段字典，禁用 `console`，不打印批注正文 |

## 7. 工程结构影响（模块级）

```mermaid
flowchart LR
    subgraph agent-api
        A1[会话评审领域服务] 
        A2[评审工具处理器 + 文件解析]
        A3[载荷校验器]
        A4[评审超时扫描器]
        A5[会话命令 / 生命周期订阅]
        A6[GraphQL resolver 错误映射]
        A7[索引迁移]
        A1 --> A3
        A2 --> A1
        A4 --> A1
        A5 --> A1
        A6 --> A1
        A7 --> A1
    end
    subgraph agent-web
        F1[SessionView 状态表]
        F2[PreviewPane 透传]
        F3[ReviewPanel 状态回写]
        F3 --> F2 --> F1
    end
```

- 后端集中在会话评审领域服务与其入口/定时器/映射边界；不新增独立集合或服务进程。
- 前端集中在会话页状态表与预览区透传，不新增查询与轮询。
- 文件级改动、任务拆解与测试矩阵由下游「实现方案」节点给出。

## 8. 非功能需求

### 8.1 性能

- 扫描：单轮候选上限（默认 200）+ 固定周期（默认 60s），查询命中 `{status,createdAt}` 索引；扫描耗时与历史总量解耦。
- 校验：O(批注数) 内存计算；仅新增一次按 `_id` 的读（索引命中），相对提交频次可忽略。
- 取消：逐条 CAS，N 为单会话 `PENDING` 数（受入口并发限制，量级小）；不为已终态记录产生写与推送。
- 前端：状态回写为 O(1) 合并；不新增轮询，列表合并避免额外渲染（值相等短路）。

### 8.2 安全

- 归属与租户边界不变（`userOwnedFilter` + tenant scope）；错误文案不泄露跨用户评审存在性。
- 载荷白名单拷贝 + 结构/键域/数量/体积上限，防御畸形与放大攻击。
- 取消仅限目标会话；扫描不返回内容、不写租户字段。
- 日志不记录批注正文、总体意见与文件内容。

### 8.3 可观测性

| 观测点 | 字段 | 用途 |
|---|---|---|
| 扫描轮次 | `scanned`, `cancelled`, `durationMs` | 判断僵尸单是否持续产生 |
| 提交拒绝 | `reason`（structure/path/count/size）、`reviewId`（脱敏可追溯） | 定位异常客户端或前端回归 |
| 取消 | `source`（timer/sweeper/session/generation/mcp）、`reason` | 区分取消来源，验证联动生效 |
| 唤醒 | `reviewId`, `outcome` | 验证等待方不悬挂 |

- 级别口径：生命周期/结果 `info`（每次操作至多一次），高频细节 `debug`；错误对象进 `err`。
- 不新增 span 到高频通道；扫描按轮次记录，不逐条开 span。

### 8.4 兼容与回滚

- GraphQL 结构无破坏性变更；`cancelReason` 仅扩值域，旧前端降级展示。
- MCP 工具入参与回执结构兼容；新增取消原因对旧 Agent 视为未知字符串，Agent 只需读取 `cancelled`。
- 索引迁移幂等；回滚无需删除索引（多余索引不影响正确性）。
- 扫描器可通过配置关闭（`interval=0` 仅启动一次或不启动），用于紧急回滚兜底。

## 9. 验收标准（评审门槛）

- [ ] 技术方案与 PRD 一致，范围边界清晰。
- [ ] Contract 变更已落 `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` / `contracts/agent-session.openapi.yaml` 注释与示例。
- [ ] 领域模型已同步：`50-会话与交互/00-上下文概览.md`（评审状态机与不变量）、`01-聚合与实体.md`（取消原因值域、扫描索引、载荷约束）。
- [ ] 空有效集合拒绝、重启兜底扫描、中断联动、逐条 CAS、载荷校验、前端状态回写六项设计均可独立验证。
- [ ] 单实例前提与索引依赖已在方案中显式声明。
- [ ] 无新增持久化缓存/集合/服务进程。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261214-review-lifecycle-hardening.md]]
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/agent-session.openapi.yaml`、`contracts/observability.md`
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../AGENTS.md]]
- 关联 Issue：[#764](https://github.com/Deliay/z-agent-gear/issues/764)
