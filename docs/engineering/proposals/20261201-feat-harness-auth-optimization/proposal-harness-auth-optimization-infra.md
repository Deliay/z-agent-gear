---
description: Harness 认证优化运维方案——上线单（发布步骤、回滚方案、迁移执行顺序、监控告警、环境变量清单），仅 agent-web 一个发布单元、零迁移、零新增环境变量
type: Permanent
---

# Harness 认证优化 - 技术提案（infra）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**关联契约**: `proposal-harness-auth-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无（运维/发布层面变更；领域模型口径已随产品方案节点同步于 `docs/knowledges/domain/50-会话与交互/`）

## 1. 概述

### 1.1 背景

本次交付物为 `apps/agent-web`（认证提示悬停弹出 + 「未登录」文案）**单一发布单元**：零契约变更、零后端变更、零迁移、零新增环境变量、无基础设施变更。无发布顺序耦合（新前端不依赖任何新 API，旧/新后端均可运行）。

### 1.2 目标

1. 上线单可直接执行：发布、验证、回滚路径逐条明确；
2. 零迁移零数据风险；回滚 = 回滚前端静态资源，即时生效；
3. 监控面覆盖前端错误与认证链路既有信号，异常可感知。

### 1.3 范围

`agent-web` 静态资源发布与验证；`agent-api` / `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` **不发布、不重启**。

## 2. 技术架构

### 2.1 发布单元与依赖

```mermaid
flowchart LR
    subgraph 发布单元
        W[agent-web<br/>悬停浮层 + 「未登录」文案]
    end
    W -->|"GraphQL Session.authRequired/authMethods、authenticateAcpSession / logoutAcpSession（既有）"| A[agent-api（不发布）]
    W -->|SSE auth:required / auth:changed（既有）| A
    A --> DB[(MongoDB sessions<br/>零迁移零变更)]
```

### 2.2 环境规划

| 环境 | 用途 | 部署方式 |
|---|---|---|
| 开发/测试 | Aspire 编排（`aspire start`）：全服务 + MongoDB + Redis | 本地/CI 集成测试（tests/api、tests/e2e） |
| 生产 | 既有发布通道（静态资源），K8s manifest 见 `deploy/k8s/` | 见 §3 上线单 |

## 3. 上线单（发布步骤）

> 原则：单发布单元、无顺序耦合；每步验证通过再进行下一步。

| 步骤 | 动作 | 验证（通过判据） |
|---|---|---|
| 1 | 合并主 PR（`feature/20261201-harness-auth-optimization` → `main`），CI 全绿（lint / typecheck / 单测 / tests/api / tests/e2e） | PR 合并、CI checks 通过 |
| 2 | 构建 `agent-web` 静态资源 | 构建成功、版本号落账 |
| 3 | 发布 `agent-web` 静态资源（CDN/静态服务刷新即可，无服务重启） | 页面可访问、版本号一致 |
| 4 | 发布后 UI 冒烟（见 §3.1） | 全部断言通过 |
| 5 | 发布后 API 冒烟（见 §3.2，认证链路零回归确认） | 全部断言通过 |
| 6 | 观察 30 分钟监控（§5） | 无新增告警、错误率持平 |

### 3.1 UI 冒烟清单

1. 打开一个待认证会话：徽标显示「未登录」（警示色），**不自动弹出**任何提示框，内容区无认证横幅；
2. 悬停「未登录」：弹出提示框（标题「未登录」+ 全部认证方式）；移开收起；
3. 触屏/点按：点按弹出、点按外部收起；键盘：Tab 聚焦徽标弹出、Esc 收起；
4. 在浮层内完成认证（以 `env_var` 方式为例）：成功后徽标变「已认证」、浮层自动收起；失败原因在浮层内可见并可重试；
5. 登出（顶栏「登出」→ 二次确认）：徽标回「未登录」，**不自动弹出**；
6. 全界面搜索无「需要认证」文案；无认证方式的会话无徽标无浮层；
7. 窄屏/移动端：浮层不超出视口（`scrollWidth ≤ clientWidth + 1`）、不遮挡徽标；暗色主题无异常。

### 3.2 API 冒烟清单（认证链路零回归）

1. `session(id)` 返回 `authRequired`/`authMethods` 正常（徽标数据源）；
2. `authenticateAcpSession` 成功/失败载荷形态正确（`{success, authRequired, error?}`）；
3. `logoutAcpSession` 成功回 `true`、失败 GraphQL error 逐字（`logout failed` 等）；
4. SSE `/api/user/stream` 的 `auth:required`/`auth:changed` 事件可达；
5. 非归属会话调用认证/登出 → `Session not found`；未登录 → `Not authenticated`。

## 4. 回滚方案

```mermaid
flowchart TD
    A[发布后异常] --> B{异常面}
    B -->|UI 交互/样式/文案问题| C[回滚 agent-web 静态资源<br/>（本次唯一发布单元，即时生效）]
    B -->|认证能力异常| D[先排除前端（回滚 agent-web 复测）<br/>仍异常则按 #628 既有链路排查后端<br/>（本次后端零变更，非本需求引入）]
    C --> E[验证旧版 UI（自动弹出横幅）恢复]
    E --> F[补丁修复后按 §3 重新发布]
```

| 场景 | 动作 | 说明 |
|---|---|---|
| 悬停浮层交互/样式/文案问题 | 回滚 `agent-web` 静态资源 | 旧前端（自动弹出横幅 + 「需要认证」）与当前后端完全兼容（契约零变更），可长期停留 |
| 认证/登出能力异常 | 回滚 `agent-web` 复测定位 | 后端本次零变更零发布，能力异常与本需求解耦；按 ACP Auth（#628）既有运维路径处理 |
| 数据层异常 | 不适用 | 零迁移零数据变更 |

回滚验证判据：§3.1 冒烟第 1 条恢复「旧版自动弹出」行为；API 冒烟（§3.2）基线恢复；无残留告警。

## 5. 迁移执行顺序

**本次零迁移**。`sessions.authRequired/authMethods` 字段与索引全部沿用现状（契约 §3.4 零变更声明），无数据回填、无反向迁移需求。后续如有扩展，按 `common-rules.md` migrations 结构化口径新增编号迁移并在本文件补执行顺序。

## 6. 监控告警

### 6.1 观测面（沿用 `contracts/observability.md` 口径，零新增埋点）

| 观测点 | 信号 | 采集 |
|---|---|---|
| GraphQL `authenticateAcpSession` / `logoutAcpSession` | 调用速率、错误率、`authentication timed out` 计数 | 既有访问日志 + OTel span |
| SSE `/api/user/stream` | 连接数、`auth:required`/`auth:changed` 推送量 | 既有日志/指标 |
| `session-auth-service` / `acp-auth-service` | 轮询超时、中继失败（既有 pino 结构化日志） | 既有 |
| 前端 | JS 错误/白屏（Apollo error link 既有上报）、认证 mutation GraphQL 报错 | 既有前端监控 |

### 6.2 告警阈值建议

| 告警 | 条件 | 级别 |
|---|---|---|
| `authenticateAcpSession` 错误率 | 5 分钟 > 1% 或 `authentication timed out` 计数环比 > 3 倍 | 警告 |
| `logoutAcpSession` 错误率 | 5 分钟 > 1% | 警告 |
| agent-web 前端 JS 错误率 | 发布后 30 分钟内环比 > 2 倍 | 立即（发布期，疑似浮层交互回归） |
| agent-api 健康检查 | `/health` 失败 ≥ 2 次 | 严重（走既有服务告警） |

> 说明：本次为纯前端交互变更，无法以服务端指标直接观测「弹出时机」；以 UI 冒烟（§3.1）+ E2E 回归 + 前端 JS 错误率兜底。

## 7. 环境变量清单

**本次零新增、零改动**。相关既有变量（沿用现状）：

| 变量 | 服务 | 说明 |
|---|---|---|
| `MONGODB_URI` / `REDIS_URL` | agent-api / controller-api | 既有 |
| `INTERNAL_API_TOKEN` | agent-api | 既有内部端点鉴权（tests/api 开户用） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` 等 `OTEL_*` | 全部运行时 | 既有观测配置（可缺省） |
| 前端 `VITE_LOG_LEVEL` | agent-web | 既有（生产默认静默），本次不改 |

## 8. 项目结构

```
deploy/
├── images/worker/            # 不涉本次
└── k8s/                      # 既有 manifest，无改动
aspire/AgentGear.AppHost/     # 编排不变（无新增服务/端口/环境变量）
apps/agent-web/               # 唯一发布单元（静态资源）
```

## 9. 测试策略（发布验证）

- 发布前：tests/api `session-auth` 套件（`spec-harness-auth-optimization-api.md`）+ agent-web 单测（T-HAO-WEB1~8）+ tests/e2e（E2E-ACPAUTH1'~3 / E2E-HAO1~2）全绿；
- 发布中：§3.1 / §3.2 冒烟；
- 发布后：§6 监控观察 30 分钟 + 抽样真实待认证会话交互闭环（悬停弹出 → 认证 → 徽标翻转 → 登出回「未登录」）。

## 10. 验收标准

- [ ] 上线单按序执行完成，UI/API 冒烟清单全过
- [ ] 回滚路径演练确认（「回滚 agent-web 静态资源」桌面推演）
- [ ] 零迁移确认、零新增环境变量
- [ ] 监控面板与告警规则就位，观察期无新增告警

## 11. 相关文档

- 契约：`proposal-harness-auth-optimization-contract.md`（§3.4 零变更声明）
- backend / frontend / QA 方案与 `spec-harness-auth-optimization-api.md`（同目录）
- `docs/engineering/common-rules.md`（日志与可观测性规范）
- `contracts/observability.md`（字段字典 / env 契约）
