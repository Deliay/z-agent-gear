---
description: Review 模块优化运维方案——上线单（发布步骤、回滚方案、迁移执行顺序、监控告警、环境变量清单），agent-api 先行、agent-web 跟随，1 个幂等回填迁移、零新增环境变量
type: Permanent
---

# Review 模块优化 - 技术提案（infra）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**关联契约**: `proposal-review-module-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: 无（运维/发布层面变更；领域模型查询口径事实由 contract/backend 方案同步于 `docs/knowledges/domain/50-会话与交互/`）

## 1. 概述

### 1.1 背景

本次交付物为 `servers/agent-api`（`sessionReviews` 读口径增量）与 `apps/agent-web`（侧边栏 Review 收纳行）两个发布单元。含 1 个幂等回填迁移（迁移 034）、无新增环境变量、无基础设施变更。风险集中在**发布顺序**：新前端依赖 GraphQL 新参数 `statuses`，旧后端会拒绝该参数。

### 1.2 目标

1. 上线单可直接执行：发布顺序、验证、回滚路径逐条明确；
2. 迁移幂等可重跑、回滚仅回滚代码（数据对齐后仍正确）、零破坏性操作；
3. 监控面覆盖新增查询与既有 Review 链路，异常可感知。

### 1.3 范围

`agent-api`、`agent-web` 两个服务的发布与验证；`admin-api` / `controller-api` / `cloud-controller` / `agent-controller` 不发布、不重启。

## 2. 技术架构

### 2.1 发布单元与依赖

```mermaid
flowchart LR
    subgraph 发布单元
        A[agent-api<br/>GraphQL sessionReviews statuses / sessionTitle 补齐]
        W[agent-web<br/>Review 收纳行]
    end
    W -->|"GraphQL statuses 参数（硬依赖）"| A
    W -->|SSE session_review_*（既有）| A
    A --> DB[(MongoDB sessionreviews<br/>迁移 034 幂等回填)]
    A --> R[(Redis<br/>沿用既有通道，无新增键)]
```

### 2.2 环境规划

| 环境 | 用途 | 部署方式 |
|---|---|---|
| 开发/测试 | Aspire 编排（`aspire start`）：agent-api + admin-api + controller-api + cloud-controller + agent-web + admin-web + MongoDB + Redis | 本地/CI 集成测试（tests/api、tests/e2e） |
| 生产 | 既有发布通道（容器镜像 + 静态资源），K8s manifest 见 `deploy/k8s/` | 见 §3 上线单 |

## 3. 上线单（发布步骤）

> 原则：**先 agent-api、后 agent-web**（新前端硬依赖 `statuses` 参数，旧后端会抛未知参数错误）；每步验证通过再进行下一步。

| 步骤 | 动作 | 验证（通过判据） |
|---|---|---|
| 1 | 合并主 PR（`feature/20261130-review-module-optimization` → `main`），CI 全绿（lint / typecheck / 单测 / tests/api） | PR 合并、CI checks 通过 |
| 2 | 构建 `agent-api` 镜像（含契约与 schema 双写变更） | 镜像构建成功、版本号落账 |
| 3 | 发布 `agent-api`（滚动重启；单实例部署前提不变，无需停机） | `GET /health` 就绪；GraphQL `sessionReviews(statuses: [PENDING])` 返回 `[]` 或列表（非报错） |
| 4 | 发布后 API 冒烟（见 §3.1） | 全部断言通过 |
| 5 | 构建并发布 `agent-web` 静态资源 | 页面可访问、版本号一致 |
| 6 | 发布后 UI 冒烟（见 §3.2） | 全部断言通过 |
| 7 | 观察 30 分钟监控（§5） | 无新增告警、错误率持平 |

### 3.1 API 冒烟清单

1. `sessionReviews(statuses: [PENDING])` 正常返回；
2. `sessionReviews(status: PENDING, statuses: [PENDING])` 报错文案逐字 `Provide either status or statuses, not both`；
3. 不带 `statuses` 的 `sessionReviews()` 行为与上限（20）与发布前一致；
4. `homeOverview.sessionReviews` 正常（首页/侧边栏可见性数据源）；
5. SSE `/api/user/stream` 连接正常，Review 创建/提交事件可达。

### 3.2 UI 冒烟清单

1. 有待审查：会话列表底部「Review」收纳行（「已归档」上方）默认收起、无数量徽标；列表顶部无 Review 区块；
2. 点击展开：待审查列表 + 已审查折叠组；点击条目直达评审界面；
3. 待审查清零（提交/取消最后一条）：收纳行消失；新 Review 请求发起：收纳行自动出现（不刷新页面）；
4. 移动端窄屏形态一致；暗色主题无异常。

## 4. 回滚方案

```mermaid
flowchart TD
    A[发布后异常] --> B{异常面}
    B -->|仅 UI 异常| C[回滚 agent-web 静态资源<br/>旧前端不消费 statuses，新后端向后兼容]
    B -->|API 异常| D[先回滚 agent-web<br/>再回滚 agent-api 镜像]
    C --> E[验证旧版 UI 与新后端组合正常]
    D --> F[验证 API 冒烟基线恢复]
    E & F --> G[补丁修复后按 §3 重新发布]
```

| 场景 | 动作 | 说明 |
|---|---|---|
| UI 交互/样式问题 | 仅回滚 `agent-web` | 新后端对旧前端**完全向后兼容**（`statuses` 可选、`sessionTitle` 为增强字段），可长期停留 |
| 后端查询异常 | **先回滚 `agent-web`，再回滚 `agent-api`** | 顺序不可反：旧后端不识别 `statuses` 参数会让新前端展开列表报错 |
| 数据层异常 | 不适用 | 迁移 034 仅做幂等对齐（`tenantId` 收敛到会话租户），无破坏性操作；回滚代码后数据仍正确 |

回滚验证判据：API 冒烟基线（§3.1 第 3/4 条）与 UI 冒烟旧版行为恢复；无残留告警。

## 5. 迁移执行顺序

**本次 1 个幂等数据回填迁移（`034-session-review-tenant-backfill`）**：

- 执行时机：agent-api 启动时由 `runMigrations` 自动执行（在 032 之后，早于对外服务就绪）；
- 作用：把 `sessionreviews.tenantId` 与所属 `sessions.tenantId` 对齐（历史 MCP 创建链路无 ALS，曾落成 `userId`）；只改 `tenantId`，不动 `userId`；
- 幂等/回滚：按 `_id` 游标分批 + 旧值 CAS，重复执行为 0 更新；无反向迁移（回滚代码后数据仍正确）；
- 索引：`sessionreviews` 字段与索引（迁移 023 既有 `{userId,status,createdAt}`、`{sessionId,status}`）全部复用；`statuses` 过滤走 `$in` 命中既有索引，`sessionTitle` 为查询派生不落库。

后续如需扩展（如分页），按 `common-rules.md` migrations 结构化口径（`logger.child({ component: 'migration/<编号>-<名称>' })`、禁 console）新增编号迁移，并在本文件补执行顺序。

## 6. 监控告警

### 6.1 观测面（沿用 `contracts/observability.md` 口径，零新增埋点）

| 观测点 | 信号 | 采集 |
|---|---|---|
| GraphQL `sessionReviews` / `sessionReview` | 查询速率、错误率、P99 延迟（`durationMs`） | 既有访问日志 + OTel span |
| `SessionReviewService` | `push review SSE failed`（`warn`，既有日志）、submit CAS 未命中（错误文案计数） | pino 结构化日志（`component: 'session-review-service'`） |
| SSE `/api/user/stream` | 连接数、`session_review_requested/updated` 推送量 | 既有日志/指标 |
| 前端 | `sessionReviews` GraphQL 报错（Apollo error link 既有上报）、白屏/JS 错误 | 既有前端监控 |

### 6.2 告警阈值建议

| 告警 | 条件 | 级别 |
|---|---|---|
| `sessionReviews` 错误率 | 5 分钟 > 1% 或出现 `BAD_USER_INPUT`（`statuses` 参数被旧后端拒绝——说明发布顺序被破坏） | 立即（发布期）/ 警告（稳态） |
| Review SSE 推送失败 | `push review SSE failed` 计数 5 分钟 > 10 | 警告 |
| `submitSessionReview` CAS 未命中异常飙升 | 环比 > 3 倍 | 警告（重复提交/取消竞争面） |
| agent-api 健康检查 | `/health` 失败 ≥ 2 次 | 严重（走既有服务告警） |

## 7. 环境变量清单

**本次零新增**。相关既有变量（沿用现状，发布时不改动）：

| 变量 | 服务 | 默认值 | 说明 |
|---|---|---|---|
| `MCP_REVIEW_TIMEOUT_MS` | agent-api | `1800000`（30 分钟） | MCP `review` 工具长等待上限；超时自动取消（`cancelReason=timeout`）。本次语义冻结，仅列作 Review 链路关联配置 |
| `MONGODB_URI` / `REDIS_URL` | agent-api | 部署注入 | 既有 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` 等 `OTEL_*` | 全部运行时 | 可缺省（缺省不启动 SDK） | 既有观测配置 |
| `INTERNAL_API_TOKEN` | agent-api | 部署注入 | 既有内部端点鉴权（测试开户用，见 tests/api AGENTS） |

## 8. 项目结构

```
deploy/
├── images/worker/            # 不涉本次
└── k8s/                      # 既有 manifest，无改动
aspire/AgentGear.AppHost/     # 编排不变（无新增服务/端口/环境变量）
```

## 9. 测试策略（发布验证）

- 发布前：tests/api `session-review` 套件（`spec-review-module-optimization-api.md`）+ agent-web 单测 + tests/e2e Review 闭环全绿；
- 发布中：§3.1 / §3.2 冒烟；
- 发布后：§6 监控观察 30 分钟 + 抽样真实会话 Review 闭环（发起 → 收纳行出现 → 展开 → 评审 → 消失）。

## 10. 验收标准

- [ ] 上线单按序执行完成，冒烟清单全过
- [ ] 回滚路径演练确认（至少完成「回滚 agent-web」桌面推演）
- [ ] 迁移 034 自动执行且日志确认（`session review tenant backfill completed`），零新增环境变量
- [ ] 监控面板与告警规则就位，观察期无新增告警

## 11. 相关文档

- 契约：`proposal-review-module-optimization-contract.md`（§6.2 发布顺序约束）
- backend / frontend / QA 方案与 `spec-review-module-optimization-api.md`（同目录）
- `docs/engineering/common-rules.md`（日志与可观测性规范、migrations 口径）
- `contracts/observability.md`（字段字典 / env 契约）
