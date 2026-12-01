---
description: Harness 认证优化契约方案——冻结认证提示悬停弹出需求所依赖的 API 契约（GraphQL / SSE / 实时通道 / 错误码 / 鉴权与多租户边界），本次为纯前端呈现层变更、契约零增量
type: Permanent
---

# Harness 认证优化 - 技术提案（contract）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无新增（`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md` 的「用户可见口径（Issue #664）」与 `authRequired` 文案口径已随产品方案节点同步，本方案核对一致）；聚合、状态机、权限与上下文边界均无变化，`02-上下文地图.md` 不改

## 1. 概述

### 1.1 背景

Issue [#664](https://github.com/Deliay/z-agent-gear/issues/664) 要求：会话中 Harness 认证提示框（认证引导）由**默认自动弹出**改为**悬停「未登录」状态标识时弹出**（触屏点按、键盘聚焦同效），「需要认证」文案统一改为「未登录」（「已认证」不变），提示框内容与认证能力零退化。上游产品方案见 `docs/product/draft/20261201-harness-auth-optimization.md`。

本方案是五个角色（contract / backend / frontend / infra / qa）的**共同输入**：冻结本需求触达的全部 API 契约，前后端实现均以本文件为准；与实现冲突时以本文件裁决，改动须先改本文件。

### 1.2 目标

1. 冻结本需求依赖的 GraphQL / SSE（OpenAPI）/ 实时通道（`agent-session-websocket.md`）契约现状（基线零漂移）；
2. 声明本次**契约零增量**：认证状态语义、认证/登出操作、事件载荷全部维持现状，变更仅在前端呈现层（提示触发方式与用户可见文案）；
3. 明确错误码逐字文案、鉴权与多租户边界，作为后端实现、API 集成测试（`spec-harness-auth-optimization-api.md`）与前端消费的唯一口径。

### 1.3 范围

**做**：本契约文档（冻结裁决面）。
**不做**：`contracts/agent-session.graphql`、`contracts/agent-session.openapi.yaml`、`contracts/agent-session-websocket.md` **全部保持冻结，零修改**（理由见 §3.4）——「未登录 / 已认证」文案与「悬停弹出」触发方式是**前端呈现层口径**（用户可见文案已在领域模型留档），不进入任何契约报文；数据模型与索引零变更。

## 2. 技术架构

### 2.1 契约依赖图

```mermaid
graph TD
    subgraph 契约面（全部冻结）
        GQL["contracts/agent-session.graphql<br/>Session.authRequired/authMethods<br/>authenticateAcpSession / logoutAcpSession"]
        SSE["contracts/agent-session.openapi.yaml<br/>GET /api/user/stream<br/>auth:required / auth:changed"]
        WS["contracts/agent-session-websocket.md<br/>acp:auth:required / acp:authenticate / acp:logout<br/>session:auth 通道"]
    end
    FE["agent-web 会话页<br/>未登录徽标 + 悬停认证提示框"] -->|初态兜底 + 认证/登出 mutation| GQL
    FE -->|增量状态同步| SSE
    AG[agent-gear / Harness] -->|声明认证方式 / 认证结果| WS
    WS -->|落库 authRequired/authMethods| GQL
    GQL -.->|session:auth 订阅转发| SSE
```

### 2.2 契约文件清单

| 契约文件 | 本次动作 | 说明 |
|---|---|---|
| `contracts/agent-session.graphql` | 冻结 | `Session.authRequired/authMethods`、`AuthMethodInfo`、`AuthenticateSessionPayload`、`authenticateAcpSession`/`logoutAcpSession` 语义不变 |
| `contracts/agent-session.openapi.yaml` | 冻结 | `GET /api/user/stream` 的 `auth:required`/`auth:changed` 事件族不变 |
| `contracts/agent-session-websocket.md` | 冻结 | §2.25 `acp:auth:required` 上行、`session:auth` 通道、`acp:authenticate`/`acp:logout` 命令与结果回执不变 |

## 3. API 设计（契约冻结）

### 3.1 GraphQL：ACP 认证族（冻结基线）

```graphql
enum AuthMethodKind { env_var terminal agent }   # 未知类型归一 null（前端降级通用指引）

type AuthMethodInfo {
  id: String!
  kind: AuthMethodKind
  name: String
  description: String
  url: String
}

type AuthenticateSessionPayload {
  success: Boolean!
  authRequired: Boolean   # 认证结果状态（成功 false / 失败 true）
  error: String           # 失败原因，逐字透传（成功为 null）
}
```

冻结的字段 / 操作语义：

| 操作 | 语义（冻结） |
|---|---|
| `Session.authRequired: Boolean!` | 认证状态：`true`=待认证（用户可见文案「未登录」）/ `false`=已认证（「已认证」）。**写方唯一 controller-api**：start/resume result 按 `authMethods` 非空置 true、无则置 false；`acp:auth:required` 上行置 true；认证成功置 false；登出成功置 true |
| `Session.authMethods: [AuthMethodInfo!]` | Agent 声明的全部可用认证方式；非空是「渲染认证状态标识与提示框」的唯一前提（空=不渲染，保持现状）；认证成功后**不清除**（已认证徽标与登出入口依赖其非空），登出成功后保留（可直接再认证） |
| `authenticateAcpSession(sessionId, methodId, input): AuthenticateSessionPayload!` | 发起认证；`input` 为凭据（仅内存透传，不落库、不进日志、不进消息记录）；成功 `{success:true, authRequired:false}`、失败 `{success:false, authRequired:true, error}`（error 逐字）、无回执超时 `{success:false, authRequired:true, error:'authentication timed out'}`（60s） |
| `logoutAcpSession(sessionId: ID!): Boolean!` | 登出；成功返回 `true` 并回到待认证（`authRequired=true`，`authMethods` 保留）；失败抛 GraphQL error（如 `logout failed`） |

### 3.2 SSE 事件（冻结，`GET /api/user/stream`）

| 事件 | 载荷（逐字形态） | 时机（冻结） |
|---|---|---|
| `auth:required` | `{"type":"auth:required","data":{"sessionId":"…","authMethods":[…]}}` | ACP Server `initialize` 返回 `authMethods`（`acp:auth:required` 上行）、会话 start/resume result 携带非空 `authMethods`、`logout` 成功后（`authMethods` 保留） |
| `auth:changed` | `{"type":"auth:changed","data":{"sessionId":"…","authRequired":false}}` / `{"…","authRequired":true,"error":"authentication failed"}` | 认证结果状态变更；`authRequired=false` 认证成功、`true` 认证失败（仅失败形态携带 `error`） |

连接建立初态由 GraphQL `Session.authRequired` / `Session.authMethods` 兜底，SSE 仅作增量推送（冻结口径）。**前端提示框的出现/收起时机不构成契约语义**——事件照常推送，是否弹出由前端交互决定（本次变更点）。

### 3.3 错误码（逐字文案，冻结）

| 场景 | 文案（逐字） | extensions.code | 触发点 |
|---|---|---|---|
| 未登录调用 `authenticateAcpSession` / `logoutAcpSession` | `Not authenticated` | — | resolver `requireUser` |
| 会话不存在 / 非归属人 | `Session not found` | — | `session-auth-service` 归属校验（不泄露存在性） |
| 认证无回执（60s） | `authentication timed out` | — | `AuthenticateSessionPayload.error`（非 GraphQL error） |
| 认证失败 | `AuthenticateSessionPayload{success:false, authRequired:true, error}`，`error` 逐字透传 | — | 回执失败结果 |
| 登出失败 | `logout failed` 等 GraphQL error（逐字透传） | — | `logoutAcpSession` |

### 3.4 零变更声明（冻结，禁止顺手扩散）

| 契约面 | 冻结内容 |
|---|---|
| GraphQL schema | `contracts/agent-session.graphql` 零修改：无新增字段/参数/mutation；「未登录/已认证」为前端文案映射，**不新增**任何枚举或字段注释以外的契约面 |
| SSE / OpenAPI | `contracts/agent-session.openapi.yaml` 事件族与载荷零修改 |
| 实时通道 | `contracts/agent-session-websocket.md`：`acp:auth:required` 上行、`acp:authenticate`/`acp:logout` 命令白名单与结果键（EX 120）、`session:auth` 通道零修改 |
| 认证凭据红线 | `input` 仅内存透传：不落库、不进日志、不进消息记录（PRD §4.2） |
| 数据模型 / 索引 / 迁移 | **无任何变更**：`sessions.authRequired/authMethods`（迁移现状）冻结；零新增迁移 |
| 文案与触发方式 | 「需要认证」→「未登录」、提示框「默认自动弹出」→「悬停弹出」均为**前端呈现层**（agent-web），不进入契约报文、不进入后端日志/错误文案 |

### 3.5 鉴权与多租户边界（冻结）

```mermaid
flowchart LR
    U[登录用户 token] --> A[GraphQL runWithRequestAuth]
    A --> S["归属校验 Session.findOne({_id, userId})"]
    S -->|非本人/不存在| E["Session not found（不泄露存在性）"]
    S -->|命中| CMD["发布 acp:authenticate / acp:logout 命令<br/>（经 controller-api 中继到目标控制器）"]
    CMD --> SSE["SSE pushToUser(userId)<br/>auth:required / auth:changed 仅推本人"]
```

- 认证/登出操作与状态读取一律**按会话归属（`userId`）鉴权**：非本人统一 `Session not found`；未登录 `Not authenticated`。本次**不新增也不放宽**任何可见性规则。
- SSE `/api/user/stream` 按用户签发与推送，`auth:required`/`auth:changed` 不会跨用户泄露。
- 多租户沿用会话既有归属口径（`userId` 为主、`tenantId` 由租户作用域注入为辅），无新增共享语义（PRD §4.2）。
- 前端新增的悬停浮层只是同一用户既有数据的呈现，无任何新增数据面。

## 4. 数据模型

无字段/索引/迁移变更。`sessions.authRequired`（Boolean，默认 false）与 `sessions.authMethods`（子文档数组 `{id, kind, name, description, url}`）全部冻结，详见 `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`；写方唯一 controller-api（`applySessionAuthState` 单一写口径）。

## 5. 技术实现方案（契约侧）

1. 本文件即冻结裁决面：实现期零契约改动、零 schema 双写、零守卫测试新增（无契约增量可守卫）。
2. 前端消费口径（写入 frontend 方案）：
   - 徽标渲染前提：`authMethods` 非空（数据前提由 T-API-HAO* 用例锁定）；
   - 文案映射（前端单一来源）：`authRequired ? '未登录' : '已认证'`；
   - 提示框内容与认证操作消费 `authenticateAcpSession` / `logoutAcpSession` 与 SSE 增量，行为零变化（仅弹出时机变化）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 契约增量 | 为「未登录」新增状态枚举/字段注释改写 | 契约零增量，文案留前端映射 | **B** | `authRequired` 布尔语义已足够承载两态；文案属呈现层，进契约会把 UI 口径绑死在报文上（领域模型已留档用户可见口径） |
| D2 弹出时机契约化 | SSE 事件语义改为「触发弹出」 | 事件语义冻结，弹出纯前端交互 | **B** | 事件是状态同步通道；把「弹不弹」写进事件语义会让多端消费被迫一致，且与 PRD「提示框内容与能力零退化」的纯交互变更定位不符 |
| D3 凭据红线 | input 落库便于重试 | 仅内存透传（现状） | **A**（维持现状） | PRD §4.2 安全要求不变：敏感信息不回显、不在界面留存；落库即扩大攻击面 |
| D4 超时口径 | 缩短/参数化 60s | 冻结 60s | **B** | 与本需求无关；改动会波及 tests/api 既有断言（`authentication timed out`） |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 ACP Auth 链路（#628） | 无新依赖 |
| 约束 | 错误文案逐字 | §3.3 白名单不得改写（tests/api 有逐字断言） |
| 约束 | 契约文件零修改 | 实现 PR 若触碰 `contracts/` 三文件即视为违约，须先回改本文件 |

## 7. 项目结构

```
contracts/
├── agent-session.graphql          # 冻结
├── agent-session.openapi.yaml     # 冻结
└── agent-session-websocket.md     # 冻结
docs/engineering/proposals/20261201-feat-harness-auth-optimization/
├── proposal-harness-auth-optimization-contract.md   # 本文件（共同输入）
├── proposal-harness-auth-optimization-backend.md
├── proposal-harness-auth-optimization-frontend.md
├── proposal-harness-auth-optimization-infra.md
├── proposal-harness-auth-optimization-qa.md
└── spec-harness-auth-optimization-api.md            # API 集成测试 spec
```

## 8. 测试策略

契约侧由 `spec-harness-auth-optimization-api.md`（API 集成测试）承载：

- 零回归基线：`API-ACPAUTH1a/1b/1c/2/3` 冻结重跑（认证/登出/超时/隔离全链路）；
- 数据前提断言：`T-API-HAO1~4`（徽标渲染与文案映射所依赖的 `authRequired`/`authMethods` 状态口径）；
- 详细用例映射见 QA 方案与 API spec。

## 9. 验收标准

- [x] 本需求 API 契约全部冻结并可独立评审（§3）
- [x] 契约零增量：三个契约文件零修改（§3.4）
- [x] 错误码、鉴权与多租户边界逐字明确（§3.3、§3.5）
- [x] 凭据红线保持（input 仅内存透传）
- [ ] 实现阶段零契约漂移（以本文件为唯一裁决面）

## 10. 相关文档

- PRD：`docs/product/draft/20261201-harness-auth-optimization.md`（Issue #664）
- 同目录方案：backend / frontend / infra / qa 与 `spec-harness-auth-optimization-api.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（ACP 认证状态、用户可见口径）、`01-聚合与实体.md`（`authRequired`/`authMethods`）
- 规范：`docs/engineering/common-rules.md`（Domain Model Sync、契约先行）、`docs/engineering/backend-rules.md`
- 原始能力方案：`docs/engineering/proposals/20261129-feat-acp-auth.md`（ACP Auth 认证交互全链路，认证提示框的既有契约与实现口径）
