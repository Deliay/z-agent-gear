---
description: Review 模块优化后端实现方案——agent-api sessionReviews 的 statuses 过滤与 sessionTitle 查询补齐（服务层唯一扩展点），其余四个服务零变更，无模型/索引变更 + 1 个幂等租户回填迁移，TDD 红绿循环与可运行 API Suite 落点
type: Permanent
---

# Review 模块优化 - 技术提案（backend）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**关联契约**: `proposal-review-module-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（对外契约/查询口径事实补充：`sessionReviews` 的 `statuses` 过滤、`sessionTitle` 查询派生）；SessionReview 聚合、评审状态机、可见性规则均无变化

## 1. 概述

### 1.1 背景

PRD 要求 Review 收纳行「展开时才获取 Review 列表（与已归档分组同口径）」且「展开后待审查列表包含全部进行中的 Review 请求」。现状 `Query.sessionReviews` / `homeOverview.sessionReviews` 的列表口径是「混合列表、上限 20、`sessionTitle` 仅 homeOverview 补齐」，无法按「待审查 / 已审查」两组完整按需拉取。本方案在 `SessionReviewService` 单一扩展点补齐两处读口径（契约增量见 contract 方案 §3.2），其余全部冻结。

### 1.2 目标

1. `sessionReviews` 支持 `statuses` 集合过滤（互斥校验 + 50 上限口径）；
2. `sessionReview(id)` / `sessionReviews` 的 `sessionTitle` 统一补齐（批量、会话缺失为 `null`）；
3. 既有行为零回归：不带 `statuses` 的查询逐字节不变（上限 20、排序、归属、错误文案）；
4. TDD 红绿循环交付，API 集成测试 Suite 可运行（`spec-review-module-optimization-api.md`）。

### 1.3 范围

| 服务 | 动作 |
|---|---|
| `servers/agent-api` | **改造**：`SessionReviewService.listByUser` 扩展、`graphql/resolvers/session.ts` 标题补齐与入参互斥校验、schema 双写 |
| `servers/admin-api` | 零变更（Review 无后台管理面；计费/租户面不涉 Review） |
| `servers/controller-api` | 零变更（`session_review_*` 的产生方是 agent-api 落库后直推 SSE，不经控制器通道） |
| `servers/cloud-controller` | 零变更（云工作容器生命周期不涉 Review） |
| `packages/agent-controller` | 零变更（MCP `review` 工具 wire 语义冻结） |

## 2. 技术架构

### 2.1 读链路架构图

```mermaid
graph TD
    subgraph agent-api
        R[graphql/resolvers/session.ts<br/>sessionReview / sessionReviews]
        S[SessionReviewService<br/>唯一读写口]
        H[graphql/resolvers/home.ts<br/>homeOverview.sessionReviews]
        E[enrichSessionTitles<br/>批量标题回填·新增共享helper]
        M[(sessionreviews)]
    end
    R -->|statuses 过滤/互斥校验| S
    S --> M
    R --> E
    H --> S
    H --> E
    E --> SS[(sessions title 只读投影)]
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| API | GraphQL-Yoga + Express v5 | schema/resolver 分离、resolver 薄层 |
| 数据 | Mongoose（MongoDB） | 只读查询扩展，无写路径改动 |
| 测试 | Vitest（单测）+ tests/api（集成） | 红-绿-重构 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `services/session-review-service.ts` | `listByUser` 扩展 `statuses?: string[]` 与上限口径（`statuses` → 50，否则 20） | 沿用「PENDING 在前（createdAt 倒序）+ 终态 resolvedAt 倒序」内存归并；`$in` 命中迁移 023 索引 `{userId,status,createdAt}` |
| `services/session-review-service.ts`（或 `services/session-title.ts` 新 helper） | `enrichSessionTitles(items)` 批量 `Session.find({_id: {$in}}).select('title')` 回填 `sessionTitle` | 从 `resolvers/home.ts` 既有补数逻辑抽取为共享，home/列表/详情三处复用，避免三份拷贝 |
| `graphql/resolvers/session.ts` | `sessionReviews` 入参互斥校验（`status`+`statuses` → `BAD_USER_INPUT` 逐字文案）；`sessionReview`/`sessionReviews` 接标题补齐 | resolver 薄层，业务在 service |
| `graphql/schemas/session.ts` | schema 双写：`statuses: [SessionReviewStatus!]` 参数 | 与 `contracts/agent-session.graphql` 同改，守卫测试扩展 |

## 3. API 设计

以 `proposal-review-module-optimization-contract.md` §3 为准（不在本文重复定义）。落地要点：

```graphql
# contracts/agent-session.graphql 与 graphql/schemas/session.ts 双写
sessionReviews(status: SessionReviewStatus, statuses: [SessionReviewStatus!], sessionId: ID): [SessionReview!]!
```

- `statuses` 命中 `status ∈ statuses`；与 `status` 互斥，逐字报 `Provide either status or statuses, not both`（`BAD_USER_INPUT`）。
- `sessionTitle`：`sessionReview(id)` / `sessionReviews` / `homeOverview.sessionReviews` 三类查询统一补齐。

## 4. 数据模型

### 4.1 数据库设计

**无变更**。`sessionreviews`（`servers/agent-api/src/models/session-review.ts`）字段、状态枚举、索引全部冻结：

| 项 | 现状（冻结） |
|---|---|
| 字段 | `userId/tenantId/sessionId/controllerId`、`files[{path,absPath}]`、`summary`、`status`、`fileReviews`、`comment`、`cancelReason`、`createdAt`、`resolvedAt` |
| 索引（迁移 023） | `{userId,status,createdAt:-1}`、`{sessionId,status}` |
| 状态机 | PENDING → APPROVED / REJECTED / COMMENTED / CANCELLED（timeout / session_closed），全部 CAS 单向 |

### 4.2 迁移

**1 个迁移（`033-session-review-tenant-backfill`，幂等数据回填，无字段/索引变更）**。

- `statuses` 过滤走 `$in` 直接命中既有 `{userId,status,createdAt}` 复合索引，`sessionTitle` 为查询派生不落库。
- 回填背景：团队工作区下 MCP `review` 创建链路没有请求 ALS，`applyTenantScope` 曾把 `sessionreviews.tenantId`
  落成 `userId`（个人租户），与 `sessions.tenantId`（团队租户）不一致。读写归属收紧为
  「`userId` 为主 + 当前 `tenantId` 为辅」后，这些存量 Review 会在团队上下文不可见。
- 回填口径：`sessions.tenantId` 存在且与 Review 不一致时，把 `sessionreviews.tenantId` 对齐为会话租户；
  只改 `tenantId`、不动 `userId`（归属仍是创建者本人，不放宽可见性）。会话已删除/缺租户无法推导的行
  保持原样（日志计数，不猜测）。重复执行为 0 更新，天然幂等；无反向迁移（回滚代码即可，数据对齐后仍正确）。
- 存量核验（发布前后可执行，仅统计不修改）：

```javascript
db.sessionreviews.aggregate([
  { $lookup: { from: 'sessions', localField: 'sessionId', foreignField: '_id', as: 's' } },
  { $unwind: '$s' },
  { $match: { $expr: { $ne: ['$tenantId', '$s.tenantId'] } } },
  { $count: 'mismatched' },
]);
```

发布前记录差异数；迁移执行后应为 0（会话已删除/缺租户的无法推导行除外），同时观察迁移日志
`scanned / updated / unchanged / skipped` 四个计数。


## 5. 技术实现方案

### 5.1 核心流程（展开列表按需拉取）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant GQL as agent-api GraphQL
    participant SVC as SessionReviewService
    participant DB as sessionreviews

    U->>FE: 点击「Review」收纳行展开
    FE->>GQL: GetSidebarSessionReviews（单文档别名双查询）
    GQL->>SVC: listByUser(userId,{statuses:[PENDING],limit口径50})
    SVC->>DB: find({userId, tenantId, status:{$in:[PENDING]}})
    DB-->>SVC: PENDING 文档（createdAt 倒序）
    GQL->>SVC: listByUser(userId,{statuses:[4 终态]})
    SVC->>DB: find({userId, tenantId, status:{$in:终态}})
    DB-->>SVC: 终态文档（resolvedAt 倒序）
    GQL->>GQL: enrichSessionTitles 批量回填
    GQL-->>FE: pending[] + history[]
    Note over FE: SSE session_review_* 到达时 refetch（既有节奏）
```

### 5.2 关键实现点

#### 实现点 1：`listByUser` 扩展 `statuses`

- 签名：`listByUser(userId, { status?, statuses?, sessionId?, limit? })`；`filter.status = status ?? { $in: statuses }`（`statuses` 空数组/缺省等价无过滤）。
- 上限：`statuses` 存在时 `Math.min(Math.max(limit ?? 50, 1), 50)`，否则维持 `…20`（既有 `Math.min(Math.max(limit ?? 20, 1), 20)` 口径逐字节不变）。
- 排序归并逻辑（PENDING 在前、终态 `resolvedAt` 倒序）不动；`sessionId` 过滤不动。
- 归属过滤（契约 §3.5 / PRD §4.2）：`userOwnedFilter(userId)` = `{ userId, tenantId: 当前租户 }`（无上下文仅 `{ userId }`，由 `applyTenantScope` 注入 `tenantId=userId`）。**禁止仅按 `tenantId` 过滤**（会放大成同租户成员互见）；也**禁用 `actorFilter`**（本集合无 workspace-scope 插件，空过滤会退化为无过滤）。
- 已知限制：终态候选窗口按 `createdAt` 倒序取 `limit*2` 后再内存按 `resolvedAt` 排序；用户终态 Review 超过 100 条时，较早创建但较晚 resolve 的条目可能落在窗口外，无法严格保证 `resolvedAt` Top50。当前量级远小于窗口，暂不新增 `{userId,status,resolvedAt}` 索引/分段查询，已在代码注释与本文记录。
- 风险点：无（只读查询扩展）；归属过滤修复只收不放，跨用户读写均被拒。

#### 实现点 2：`enrichSessionTitles` 共享补数

- 从 `graphql/resolvers/home.ts` 抽取批量补数为共享 helper（`Session.find({_id: {$in}}).select('title')`，缺失映射 `null`），home / `sessionReviews` / `sessionReview(id)` 三处调用。
- 边界：会话已删除 → `sessionTitle: null`（前端回退 `sessionId.slice(-8)`，契约已注明）。

#### 实现点 3：入参互斥校验

- resolver 层先校验 `status && statuses` → `new GraphQLError('Provide either status or statuses, not both', { extensions: { code: 'BAD_USER_INPUT' } })`，再进 service（校验在 resolver，service 保持纯查询口径）。

#### 实现点 4：schema 双写与守卫

- `contracts/agent-session.graphql` 与 `servers/agent-api/src/graphql/schemas/session.ts` 同改；`servers/agent-api/src/graphql/schemas/session.test.ts` 族扩展 `statuses` 参数与 `sessionTitle` 注释口径断言（防漂移）。

#### 实现点 5：归属过滤与存量回填（越权修复）

- 新增 `services/workspace-context.ts#userOwnedFilter(userId)`：有请求工作区上下文返回 `{ userId, tenantId }`，无上下文返回 `{ userId }`；`listByUser` / `findById` / `submit` 统一使用，替换会放大可见范围的 `tenantActorFilter`。
- MCP `review` 创建链路保留「显式继承 `session.tenantId`」（`services/session-preview-tools.ts`），避免团队工作区写入被 tenant-scope 回退成个人租户；但读写归属始终以 `userId` 为主。
- 迁移 `033-session-review-tenant-backfill` 对齐存量 `sessionreviews.tenantId` 与会话租户（见 §4.2）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 扩展点 | resolver 内联查询 | `SessionReviewService` 单一扩展 | **B** | 状态机/归属/排序口径已有唯一裁决面（service），读口径扩展同源 |
| D2 标题补数 | 各处拷贝批量查询 | 抽共享 helper 三处复用 | **B** | 消除三份拷贝漂移（backend-rules「聚合信息尽早沉淀」同旨） |
| D3 校验落点 | service 抛错 | resolver 入参校验 | **B** | service 保持纯查询；GraphQL 入参语义错误属传输层，`BAD_USER_INPUT` 归属清晰 |
| D4 上限 50 口径 | 常量写死 service 内 | 显式 `limit` 入参暴露契约 | **A** | 契约面最小（contract D5）；`limit` 无消费方，暂不开放 |
| D5 等待器/超时 | 顺手改单实例前提 | 不动 | **B** | 与本需求无关；`MCP_REVIEW_TIMEOUT_MS` 与进程内等待器语义冻结（见 50-会话与交互口径） |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | 契约先行 | `contracts/agent-session.graphql` 必须先于实现合入 |
| 约束 | 既有错误文案逐字 | `Review not found or already resolved` 等不得改写（tests/api 有逐字断言） |
| 约束 | 日志规范 | 新增日志走 pino 结构化（`logger.child({ component: 'session-review-service' })`），禁 console |

## 7. 项目结构

```
servers/agent-api/
├── src/
│   ├── graphql/
│   │   ├── schemas/session.ts          # 双写：statuses 参数
│   │   ├── schemas/session.test.ts     # 契约守卫扩展
│   │   └── resolvers/session.ts        # 互斥校验 + 标题补齐接线
│   │   └── resolvers/home.ts           # 改用共享 helper
│   ├── services/
│   │   ├── session-review-service.ts   # listByUser statuses/上限口径 + userOwnedFilter 归属
│   │   └── session-title.ts            # enrichSessionTitles（新增或并入 service）
│   ├── migrations/
│   │   └── 033-session-review-tenant-backfill.ts  # 存量 tenantId 对齐会话租户（幂等）
│   └── models/session-review.ts        # 字段/索引不动（仅归属注释更正）
└── tests（单测随文件 __tests__/同级 *.test.ts）
tests/api/src/agent-api/session-review.test.ts   # T-API-SR 系列扩展
```

## 8. 测试策略

**TDD 红-绿-重构**（`common-rules.md` TDD Workflow）：每行为先红后绿，一次一个测试。

| 层 | 用例（编号） | 覆盖 |
|---|---|---|
| service 单测 | T-SR7（statuses 过滤命中/排除）、T-SR8（空数组等价无过滤）、T-SR9（上限 50/20 口径） | 新行为 |
| service 单测 | T-SR12/T-SR13（`runWithWorkspace` 下 list/detail/submit 过滤含 `userId`，同租户他人不可读/不可提交） | 归属与越权红线 |
| service 单测 | T-SR10（`enrichSessionTitles` 批量回填与缺失 null）、T-SPT7（MCP 创建继承 `session.tenantId`） | 新行为 |
| service 单测 | T-SR1~T-SR6（既有） | 零回归基线：创建/提交 CAS/双提交/超时/会话关闭取消/排序上限 |
| migration 单测 | T-MIG33（对齐/跳过/幂等/跨批次） | 存量回填 |
| schema 守卫 | T-SR11（契约-schemas `statuses` 双写一致） | 防漂移 |
| API 集成 | T-API-SR7~SR16（见 `spec-review-module-optimization-api.md`） | 端到端读口径 + SSE + 跨租户/同租户双成员隔离 |

可运行 API Suite（详见 API spec §环境）：

```bash
aspire start && aspire wait agent-api controller-api admin-api
cd tests/api
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<aspire 注入值> \
pnpm test -- session-review
```

覆盖率目标 ≥ 80%（`common-rules.md` Code Quality）；lint / typecheck 全绿后提交。

## 9. 验收标准

- [ ] `sessionReviews(statuses: …)` 过滤、互斥报错逐字、上限口径与契约一致（T-SR7~9 / T-API-SR7~SR11）
- [ ] `sessionTitle` 三类查询统一补齐、缺失为 `null`（T-SR10 / T-API-SR10）
- [ ] 不带 `statuses` 的既有查询零回归（T-API-SR1~SR6 全绿）
- [ ] 归属与多租户隔离不变（T-API-SR12 跨租户 / T-API-SR16 同租户双成员：均不可读、不可提交）
- [ ] 存量 `sessionreviews.tenantId` 已由迁移 033 幂等对齐（T-MIG33）
- [ ] 会话关闭自动取消后不计入待审查（T-API-SR13）
- [ ] 契约与 schema 双写守卫通过；领域模型口径已同步

## 10. 相关文档

- 契约：`proposal-review-module-optimization-contract.md`
- API 集成测试 spec：`spec-review-module-optimization-api.md`
- 前端 / 运维 / QA：同目录 `proposal-review-module-optimization-{frontend,infra,qa}.md`
- 规范：`docs/engineering/backend-rules.md`、`docs/engineering/common-rules.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/`
