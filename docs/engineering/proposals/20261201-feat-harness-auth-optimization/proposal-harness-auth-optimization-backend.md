---
description: Harness 认证优化后端实现方案——五个服务（agent-api / admin-api / controller-api / cloud-controller / agent-controller）零后端变更，认证链路模块冻结清单、无数据模型与迁移、TDD 与 DDD 落点、可运行 API Suite（引用 spec-harness-auth-optimization-api.md）
type: Permanent
---

# Harness 认证优化 - 技术提案（backend）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**关联契约**: `proposal-harness-auth-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无新增（`docs/knowledges/domain/50-会话与交互/` 的认证状态口径已随产品方案节点同步；本方案核对 `Session.authRequired/authMethods` 写方、状态机与凭据红线与代码一致，无字段/状态/权限变化）

## 1. 概述

### 1.1 背景

本次需求是**纯前端呈现层变更**：认证提示框（认证引导）的弹出时机由「默认自动弹出」改为「悬停『未登录』标识弹出」，「需要认证」文案改为「未登录」。认证状态的产生、落库、同步与认证/登出操作链路（#628 ACP Auth 全链路）**语义零变化**（契约见 contract 方案 §3）。

### 1.2 目标

1. 明确五个服务在认证链路中的职责与**冻结模块清单**，确保实现期零后端扩散；
2. 用 API 集成测试锁定前端所依赖的**数据前提**（徽标渲染与状态同步口径），并保持全链路零回归；
3. TDD 红绿交付可运行 API Suite（`spec-harness-auth-optimization-api.md`）。

### 1.3 范围

| 服务 | 动作 |
|---|---|
| `servers/agent-api` | **零代码变更**；仅扩展 `tests/api/src/agent-api/session-auth.test.ts`（新增 T-API-HAO1~4 数据前提断言） |
| `servers/admin-api` | 零变更（ACP 认证无后台管理面） |
| `servers/controller-api` | 零变更（`applySessionAuthState` 写口径、`acp-auth-service` 中继冻结） |
| `servers/cloud-controller` | 零变更（云工作容器生命周期不涉 ACP 认证） |
| `packages/agent-controller`（agent-gear） | 零变更（`acp:authenticate`/`acp:logout` wire 语义与凭据内存透传冻结） |
| `apps/agent-web` | 见 frontend 方案（本次唯一实现面） |

## 2. 技术架构

### 2.1 认证链路架构图（冻结）

```mermaid
sequenceDiagram
    participant AG as agent-gear（agent-controller）
    participant CA as controller-api
    participant AA as agent-api
    participant FE as agent-web

    AG->>CA: acp:auth:required{sessionId, authMethods}（initialize 后/登出成功后）
    CA->>CA: applySessionAuthState（authRequired=true 落库，唯一写方）
    CA->>AA: session:auth 通道（auth:required）
    AA->>FE: SSE auth:required（pushToUser）
    Note over FE: 徽标「未登录」；提示框仅悬停/点按/聚焦时弹出（本次变更点）

    FE->>AA: authenticateAcpSession(methodId, input)
    AA->>CA: 发布 acp:authenticate 命令（500ms×120 轮询结果键）
    CA->>AG: dispatch acp:authenticate（input 仅内存透传）
    AG-->>CA: acp:authenticate:result{requestId, success, error?}
    CA->>CA: applySessionAuthState（成功 authRequired=false / 失败 true）
    CA->>AA: session:auth（auth:changed）
    AA->>FE: SSE auth:changed{authRequired, error?}
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| API | GraphQL-Yoga + Express v5 | 零变更 |
| 实时 | Socket.IO（controller-api ⇄ agent-gear）+ Redis pub/sub + SSE | 零变更 |
| 数据 | Mongoose（MongoDB） | 零变更（无写路径改动） |
| 测试 | Vitest（单测）+ tests/api（集成） | 红-绿-重构 |

### 2.3 模块划分（冻结清单）

| 模块 | 服务 | 职责（现状冻结） |
|------|------|-----------|
| `services/session-auth-service.ts` | agent-api | 认证/登出编排：归属校验（`Session not found`）→ 命令发布 → 结果键轮询（60s `authentication timed out`）；常量 `AUTH_TIMEOUT_ERROR` / `SESSION_NOT_FOUND_ERROR` 逐字冻结 |
| `graphql/resolvers/session.ts` | agent-api | `authenticateAcpSession` / `logoutAcpSession` 薄层 resolver（`Not authenticated` / `Session not found`） |
| `services/session-auth-subscriber.ts` | agent-api | 订阅 `session:auth` → SSE `auth:required` / `auth:changed`（`pushToUser` 仅本人） |
| `services/acp-auth-service.ts` | controller-api | `acp:auth:required` 上行落库、`acp:authenticate`/`acp:logout` 中继（结果键 EX 120、旧版无 requestId 兜底）；`applySessionAuthState` 单一写口径（`authRequired` 唯一写方） |
| `acp/auth-gate.ts` 等 | packages/agent-controller | 与 ACP 协议认证正交的工具级登录门控（kimi_code），本次零触碰、零回归 |
| bridge（`acp:authenticate`/`acp:logout` 载荷） | packages/agent-controller | `requestId`/`input` 仅内存透传，不落库、不进日志（契约红线） |

### 2.4 DDD 落点

- **认证状态属于 `Session` 聚合**（限界上下文「50-会话与交互」）：`authRequired`/`authMethods` 字段、状态口径（认证成功 false / 失败保持 / 登出成功 true）与写方唯一性均为领域事实，已在 `docs/knowledges/domain/50-会话与交互/` 留档，本方案不改动。
- **「悬停弹出 / 文案措辞」是展示层交互口径**，不是领域概念：不进聚合、不进状态机、不进领域事件语义（SSE 事件照常推送，弹出与否由前端决定），因此领域模型无需新增条目（与 contract §3.4 零变更声明一致）。
- 与工具级登录门控（`AcpAuthGate` / `harness:login`）**正交**（领域模型已注明）：本次两链路均零触碰。

## 3. API 设计

以 `proposal-harness-auth-optimization-contract.md` §3 为准（不在本文重复定义）。本次**零契约增量**：无新增字段/参数/mutation，无 schema 双写。

## 4. 数据模型

### 4.1 数据库设计

**无变更**。`sessions` 的认证字段冻结：

| 项 | 现状（冻结） |
|---|---|
| `authRequired: Boolean` | 默认 false；写方唯一 controller-api（start/resume result 按 `authMethods` 非空置 true、`acp:auth:required` 上行置 true、认证成功置 false、登出成功置 true） |
| `authMethods: [{id, kind(env_var/terminal/agent，非法置 null), name, description, url}]` | 默认 []；认证成功后不清除、登出成功后保留 |
| 凭据 `input` | **不落库**（仅内存透传） |

### 4.2 迁移

**无迁移**。前端徽标/提示框渲染所依赖的数据前提（`authMethods` 非空才渲染、认证/登出后状态翻转）由既有写路径保证，本次以 `T-API-HAO1~4` 断言锁定，不动数据层。

## 5. 技术实现方案

### 5.1 核心流程

后端无新流程。前端新交互消费既有流程（时序见 §2.1）；关键不变量：

```mermaid
flowchart LR
    A[authMethods 非空] --> B[authRequired=true<br/>徽标「未登录」]
    A --> C[authRequired=false<br/>徽标「已认证」]
    B -->|authenticate 成功| C
    B -->|authenticate 失败| B2["保持 true + error 保留<br/>（提示框内可见可重试）"]
    C -->|logout 成功| B
    B2 -->|重试成功| C
```

### 5.2 关键实现点

#### 实现点 1：零后端变更的防扩散清单

实现 PR **不得**触碰 `servers/**`、`packages/agent-controller/**` 的 `src`（仅 `tests/api` 允许新增断言）。认证链路模块（§2.3）逐项冻结；若实现中发现后端必须改动，属范围外变更，须先回改契约方案。

#### 实现点 2：API Suite 数据前提断言（唯一后端侧改动）

`tests/api/src/agent-api/session-auth.test.ts` 新增 `T-API-HAO1~4`（详见 spec §4.2），锁定前端徽标与悬停提示框的数据前提：

1. `T-API-HAO1` 认证成功后 `session.authRequired=false` 且 `session.authMethods` 仍非空（「已认证」徽标可渲染、登出入口可渲染）；
2. `T-API-HAO2` 登出成功后 `authRequired=true` 且 `authMethods` 非空（「未登录」徽标 + 悬停内容数据齐备）；
3. `T-API-HAO3` 无认证能力会话（`authMethods` 空）`authRequired` 恒 false（标识与提示框不渲染的数据前提）；
4. `T-API-HAO4` 认证失败 `auth:changed{authRequired:true, error}` 且失败后 `session.authRequired` 保持 true、`error` 可回读（提示框失败原因保留可重试的数据前提）。

#### 实现点 3：零回归基线

`API-ACPAUTH1a/1b/1c/2/3` 冻结重跑（认证成功/失败/超时、登出成功/失败、未认证与非归属拒绝），作为「提示框内容与认证能力零退化」的 API 层证据（spec §4.1）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 后端是否配合弹出时机 | 后端抑制首次 `auth:required` 推送 | 推送语义不变，前端决定弹出 | **B** | 事件是状态同步通道（契约冻结）；抑制推送会破坏多端状态一致性与「认证能力零退化」 |
| D2 数据前提测试落点 | 全部由组件单测 mock 覆盖 | API 集成断言真实状态口径 + 组件单测覆盖交互 | **B** | `authMethods` 清除/保留等口径是服务端行为，mock 会给出假信心（spec 承载） |
| D3 认证成功后 authMethods | 成功即清空（减少载荷） | 保留（现状） | **B** | 「已认证」徽标与登出入口依赖 `authMethods` 非空渲染；清空会造成徽标闪没（契约 §3.1 已冻结保留语义） |
| D4 60s 超时 | 参数化缩短 | 冻结 | **B** | 与本需求无关；tests/api 逐字断言 `authentication timed out` |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|--------|------|
| 依赖 | 契约先行 | `proposal-harness-auth-optimization-contract.md` 为唯一裁决面 |
| 约束 | 错误文案逐字 | `Not authenticated` / `Session not found` / `authentication timed out` / `logout failed` 不得改写 |
| 约束 | 日志红线 | 凭据 `input` 不进日志（`REDACT_PATHS` 脱敏口径，`contracts/observability.md`）；本次无新增日志 |
| 约束 | 防扩散 | `servers/**/src`、`packages/agent-controller/src` 零触碰（§5.2 实现点 1） |

## 7. 项目结构

```
servers/agent-api/                       # 零 src 变更（认证链路模块冻结）
servers/admin-api/                       # 零变更
servers/controller-api/                  # 零变更（applySessionAuthState / acp-auth-service 冻结）
servers/cloud-controller/                # 零变更
packages/agent-controller/               # 零变更（acp:authenticate / acp:logout wire 冻结）
tests/api/src/agent-api/session-auth.test.ts   # 仅新增 T-API-HAO1~4 断言（其余冻结）
```

## 8. 测试策略

**TDD 红-绿-重构**（`common-rules.md` TDD Workflow）：T-API-HAO1~4 先以断言形式落红（若既有实现已满足则直接绿，作为口径锁定），一次一个测试。

| 层 | 用例（编号） | 覆盖 |
|---|---|---|
| API 集成 | T-API-HAO1~4（新增，见 spec §4.2） | 徽标/提示框数据前提（authRequired/authMethods 状态口径） |
| API 集成 | API-ACPAUTH1a/1b/1c/2/3（冻结重跑） | 认证/登出/超时/隔离全链路零回归 |
| 前端组件单测 | T-HAO-WEB1~8（frontend 方案 §8） | 悬停/点按/聚焦弹出、收起、文案、零退化 |
| E2E | E2E-ACPAUTH1~3 改写 + E2E-HAO1~2（qa 方案 §3） | 全链路交互 |

可运行 API Suite（详见 spec §2 环境）：

```bash
aspire start && aspire wait agent-api controller-api admin-api
cd tests/api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<aspire 注入值> \
pnpm exec vitest run src/agent-api/session-auth.test.ts
```

覆盖率目标 ≥ 80%（`common-rules.md` Code Quality，后端零变更不降低现状）；lint / typecheck 全绿后提交。

## 9. 验收标准

- [ ] 五个服务 `src` 零触碰（防扩散清单核对，§5.2 实现点 1）
- [ ] T-API-HAO1~4 全绿（数据前提锁定）
- [ ] API-ACPAUTH1a/1b/1c/2/3 全绿（认证能力零退化的 API 层证据）
- [ ] 契约零增量、零迁移（contract §3.4 / 本文 §4）
- [ ] 领域模型口径与代码一致（`docs/knowledges/domain/50-会话与交互/`）

## 10. 相关文档

- 契约：`proposal-harness-auth-optimization-contract.md`
- API 集成测试 spec：`spec-harness-auth-optimization-api.md`
- 前端 / 运维 / QA：同目录 `proposal-harness-auth-optimization-{frontend,infra,qa}.md`
- 规范：`docs/engineering/backend-rules.md`、`docs/engineering/common-rules.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（ACP 认证状态）、`01-聚合与实体.md`（Session 认证字段）
- 既有能力方案：`docs/engineering/proposals/20261129-feat-acp-auth.md`（认证链路实现口径）
