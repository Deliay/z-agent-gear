---
description: ACP 双栈 Phase 1 契约方案——冻结 ACP v1/v2 双栈协议适配层所依赖的对外契约（GraphQL 会话族 / agent-session WebSocket acp:* 事件 / 能力快照 / 运行态与回合事件 / 历史回放 / 错误码 / 鉴权与多租户边界），作为后端与前端实现共同输入
type: Permanent
---

# ACP 双栈 Phase 1 - 技术提案（contract）

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**领域模型影响**: 复用上游产品节点已同步的 `docs/knowledges/domain/30-控制器/00-上下文概览.md`（ACP 双栈协议适配与版本协商）、`50-会话与交互/00-上下文概览.md`（会话运行态状态机、历史同步与回放、Phase 2 预对齐）与 `01-聚合与实体.md`（RunState 不落库、AcpMessage 双栈 Upsert）、`01-通用语言-术语表.md`（双栈/运行态/回合/历史回放/能力快照术语）；本契约不新增聚合/字段/状态机持久化变更，纯对外口径冻结，`02-上下文地图.md` 不改。

## 1. 概述

### 1.1 背景

Issue [#644](https://github.com/Deliay/z-agent-gear/issues/644) 要求平台在连接 Agent 工具（ACP Server）时自动协商并适配 ACP v1 / v2 两代协议：新一代（v2）工具开箱即用，现有 8 款 v1 工具零回归；会话引入统一「运行态」驱动机制；v2 历史回放对齐 v1 的历史同步与恢复体验；未来能力安全容错。上游产品方案见 `docs/product/draft/20261201-acp-dual-stack.md`。

本方案是五个角色（contract / backend / frontend / infra / qa）的**共同输入**：冻结本需求触达的全部对外契约，前后端实现均以本文件为准；与实现冲突时以本文件裁决，改动须先改本文件。

### 1.2 目标

1. 冻结 ACP 双栈在**执行侧桥接层**（`packages/agent-controller/src/acp/`）内部收敛、对上保持**版本无关**的对外契约基线（零破坏性变更）；
2. 定义并冻结本次新增的对外口径：能力快照 `protocolVersion` 如实上报、运行态三态与回合事件（`acp:prompt:start` / `acp:prompt:complete` 边沿语义）、v2 历史回放事件与去重口径；
3. 明确错误码逐字文案、鉴权与多租户边界，作为后端实现、API 集成测试（`spec-acp-dual-stack-api.md`）与前端消费的唯一口径。

### 1.3 范围

**做**：`contracts/agent-session.graphql`（能力快照/运行态/协议版本相关字段注释口径）、`contracts/agent-session-websocket.md`（acp:* 事件、`state_update`/运行态、双栈协议版本协商、回放事件契约）、错误码与鉴权边界。
**不做**：不改变 `Session.status` 对外枚举取值、不新增用户数据面与权限模型、不实现 Phase 2 能力（子代理/终端流/多计划/压缩等）——全部维持冻结或前向容错（理由见 §3.4）。

## 2. 技术架构

### 2.1 契约依赖图

```mermaid
graph TD
    subgraph 执行侧桥接层（双栈差异收敛于此）
        NEG["negotiateProtocol()<br/>initialize 握手 protocolVersion"]
        ADP["AcpProtocolAdapter<br/>AcpV1Adapter / AcpV2Adapter"]
        CAP["capabilities.ts<br/>extractV1/V2Capabilities 归一化"]
        RS["RunState 状态机<br/>idle/running/requires_action 边沿跃迁"]
    end
    NEG --> ADP
    ADP --> CAP
    ADP --> RS
    subgraph 对外契约面（版本无关）
        WS["contracts/agent-session-websocket.md<br/>acp:* 事件族"]
        GQL["contracts/agent-session.graphql<br/>会话/能力/消息族"]
    end
    RS -->|acp:prompt:start/complete| WS
    CAP -->|AgentCapabilitySnapshot| WS
    WS -->|session:status / message| CAPI[controller-api]
    CAPI -->|Redis / SSE| AGENT[agent-api]
    AGENT -->|GraphQL / SSE| FE[agent-web / admin-web]
```

### 2.2 契约文件清单

| 契约文件 | 本次动作 | 说明 |
|---|---|---|
| `contracts/agent-session-websocket.md` | **增量** | acp:* 事件补双栈/运行态/回放口径；`state_update`、`acp:prompt:start/complete`、`replay_complete`、`acp:protocol-version-mismatch` 契约冻结 |
| `contracts/agent-session.graphql` | **增量** | 能力快照 `protocolVersion`、运行态派生态注释口径（不新增持久字段） |
| `contracts/agent-session.openapi.yaml` | 冻结 | `GET /api/user/stream` SSE 事件族结构不变（新增语义随既有 `session:status`/`message` 载荷承载） |
| `contracts/observability.md` | 冻结 | `_meta` 传播与日志脱敏口径不变 |

## 3. API 设计（契约冻结）

### 3.1 能力快照（AgentCapabilitySnapshot，冻结基线）

```graphql
# contracts/agent-session.graphql（能力快照为查询派生/上报快照，不落新持久字段）
type AgentCapabilitySnapshot {
  protocolVersion: Int        # 1 | 2 | null；握手协商结果如实上报（null=旧 controller 未上报）
  agentInfo: AgentInfo
  features: [AgentFeatureSupport!]!   # 归一化 20 项能力清单
  raw: JSON                   # 对端声明原文（单份 ≤16KiB，超限截断摘要）
}
type AgentFeatureSupport {
  id: String!
  status: AgentFeatureStatus! # supported | partial | unsupported
  detail: String
}
```

- `protocolVersion` **如实记录**握手协商结果（1 / 2）；缺省 `null` = 旧 controller 未上报，服务端按旧行为处理，不覆盖已落库快照。
- `raw` 单份原文上限 **16 KiB（UTF-8 字节，`TextEncoder` 计数）**，超限替换 `{ truncated: true, originalBytes, preview }`（preview ≤512 字符）；controller-api 落库前另有 64 KiB 总快照上限，超限保留 `features`、`raw` 替换为同形态截断摘要。

### 3.2 会话运行态与回合事件（新增口径，逐字冻结）

运行态（RunState）是**回合维度实时派生态，不落库**，与 `Session.status`（连接/生命周期维度）正交：

| 运行态 | 语义 | 对外呈现 |
|---|---|---|
| `idle` | 回合结束等待输入 | `Session.status = idling` |
| `running` | Agent 正在产出 | `Session.status = running` |
| `requires_action` | 等待权限审批 / 提问作答 | `Session.status = running` + SessionInteraction 卡片 |

**边沿跃迁语义（核心不变量）**——仅状态**跃迁**触发回合事件，重复快照幂等忽略：

| 跃迁 | 事件 | 说明 |
|---|---|---|
| `idle → running` | `acp:prompt:start` | 回合开始（一次且仅一次） |
| `running / requires_action → idle` | `acp:prompt:complete` | 回合完成，维持工作流节点 `promptCompleted` 空闲停滞检测语义 |
| 同态重复（`idle→idle` / `running→running`） | 不触发 | 幂等忽略，不重复「回合完成」、不误出队排队消息 |

> v1 由阻塞式一轮对话开始/结束（stopReason）与审批/问询挂起/恢复**合成**等价运行态；v2 直接消费 Agent 快照式 `state_update`（`running` / `idle` / `requires_action`）。二者对外事件契约一致。

**会话恢复幂等**：v2 `session/resume` 成功响应前会先推送当前状态快照，**响应本身不隐含回合完成**；恢复链路不重复持久化平台已有历史消息（防重连后消息重复入库）。

### 3.3 历史回放事件（新增口径，冻结）

| 协议代际 | 历史同步路径 | 定界 |
|---|---|---|
| v1 | 整段加载 `session/load` | `acp:load-session:result`（保持现状） |
| v2 | 起点回放 `session/resume(replayFrom)` | `replay_complete` 通知定界收集历史消息 |

- 受 `LOAD_SESSION_TIMEOUT_MS` 超时与进程异常退出（`spawner.closed`）保护；超时/异常退出 → 明确失败提示、可重试、不产生脏数据。
- `AcpSessionBridge.resume()` v2 下**防重入库去重**；`listSessions(cwd, cursor)` 游标分页与 `deleteSession(sessionId)` 在双栈下行为一致。

### 3.4 零变更声明（冻结，禁止顺手扩散）

| 契约面 | 冻结内容 |
|---|---|
| `Session.status` 枚举 | `['creating','connecting','idling','running','disconnected','ended']` **不增不改**；`requires_action` 呈现为 `running`，不新增持久枚举 |
| 工作流停滞检测 | `promptCompleted` 语义零回归（`session-idle-waiter` / `orchestrator` / `compact` 口径不变） |
| 提问/审批时限 | 提问 30 分钟 / 权限审批 15 分钟口径不变 |
| SSE 事件族 | `session:status` / `message` / `session_interaction` / `title:changed` / `auth:*` 结构不变；运行态/回合语义随既有载荷承载 |
| Phase 2 能力 | 子代理子会话树 / 终端流 / 多计划 / 上下文压缩 / 系统通知 / `session/fork` / `session/set_title` 等：v2 通道下仅**前向兼容静默容错**（debug 日志），不落库、不渲染原始 JSON 噪音 |
| 数据模型 / 索引 / 迁移 | **无字段/索引/迁移变更**；能力快照、运行态均为上报/派生态 |

### 3.5 鉴权与多租户边界（冻结）

```mermaid
flowchart LR
    U[登录用户 token] --> A[GraphQL runWithRequestAuth]
    A --> S[Session 归属校验 userId]
    S --> M[ACP 消息/能力/运行态<br/>仅靠会话归属鉴权]
    M --> SSE[SSE pushToUser userId<br/>仅本人事件流]
    C[Controller register 认证] --> WS[acp:* WebSocket 事件]
    WS --> M
```

- ACP 消息（`AcpMessage`）/ 能力快照 / 运行态**不挂租户字段**，**仅靠会话归属鉴权**（`userId` 为主键 + 当前 `tenantId` 隔离辅助，`userOwnedFilter`）；**禁止仅按 `tenantId` 过滤**。
- Controller 侧事件须先完成 `register` 认证（`agent-controller-websocket.md` v1）后方可使用 acp:* 事件。
- SSE `/api/user/stream` 按用户签发与推送，会话事件不跨用户泄露。本次**不新增也不放宽**任何可见性规则（PRD §4.2）。

## 4. 数据模型

无字段/索引/迁移变更。能力快照（`AgentCapabilitySnapshot`）与运行态（RunState）均为**上报/派生态**，不引入持久化字段；`protocolVersion` 记入能力快照 `raw`/`features` 上报口径。详见 `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`。

## 5. 技术实现方案（契约侧）

1. `contracts/agent-session-websocket.md`：增补 §2.5/§2.12 能力快照 `protocolVersion`、`state_update`/运行态、`acp:prompt:start/complete` 边沿语义、`replay_complete` 回放事件、`acp:protocol-version-mismatch` 告警口径（不断连）。
2. `contracts/agent-session.graphql`：增补能力快照与运行态派生字段注释口径（不改结构）；同步手写 schema 双写（`servers/agent-api/src/graphql/schemas/session.ts`），由既有契约守卫测试扩展断言防漂移。
3. 前端消费口径（写入 frontend 方案）：能力面板读 `AgentCapabilitySnapshot.protocolVersion` 如实标注 v1/v2；会话状态区据运行态三态与回合事件实时呈现。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 双栈差异落点 | 向上扩散 v1/v2 wire 差异到服务端/前端 | 收敛在执行侧桥接层（AcpProtocolAdapter） | **B** | 服务端与前端不感知两代 wire 差异，未来协议演进用户交互不变（PRD §4.3） |
| D2 运行态持久化 | 新增 Session.runState 持久字段 | 实时派生态不落库 | **B** | PRD 与领域模型明确 RunState 不落库；`requires_action` 映射 `running`+卡片，零迁移 |
| D3 回合边界判定 | 按事件计数（每条 prompt 通知算一次） | 边沿跃迁（仅状态变化触发） | **B** | v2 快照式上报可能重复推送；计数会重复「回合完成」、误出队（领域模型口径陷阱 11） |
| D4 协议版本强制降级 | 硬编码最高版本 | env `ACP_MAX_PROTOCOL_VERSION` 可强制降级 | **B** | 灰度与应急回退需要（PRD §3.5「灰度验证/应急回退」） |
| D5 不支持版本处理 | 拒绝连接 | 告警但不断连 | **B** | PRD 功能点 1：仅告警提示，连接不断开、既有操作不受影响 |
| D6 历史回放定界 | 固定条数/超时猜测 | `replay_complete` 信号定界 | **B** | 明确边界，受超时与进程异常退出保护，不产生脏数据 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `@agentclientprotocol/sdk` 1.9.0 → 统一锁定 2.x | 默认入口稳定 v1，v2 走 `@agentclientprotocol/sdk/experimental/v2`（见 backend 方案） |
| 约束 | 契约与手写 schema 双写 + 守卫测试 | `contracts/agent-session.graphql` 与 `graphql/schemas/session.ts` 必须同改 |
| 约束 | 发布顺序 | 执行侧组件（agent-controller）升级到双栈后全量生效；旧版环境按 v1 优雅降级（见 infra 上线单） |

## 7. 项目结构

```
contracts/
├── agent-session.graphql          # 增量：能力快照 protocolVersion / 运行态派生注释
├── agent-session-websocket.md     # 增量：state_update / prompt 事件 / replay_complete / 版本协商
├── agent-session.openapi.yaml     # 冻结
└── observability.md               # 冻结
docs/engineering/proposals/20261201-feat-acp-dual-stack/
├── proposal-acp-dual-stack-contract.md   # 本文件（共同输入）
├── proposal-acp-dual-stack-backend.md
├── proposal-acp-dual-stack-frontend.md
├── proposal-acp-dual-stack-infra.md
├── proposal-acp-dual-stack-qa.md
└── spec-acp-dual-stack-api.md            # API 集成测试 spec
```

## 8. 测试策略

契约侧由 `spec-acp-dual-stack-api.md`（API 集成测试）与 schema 守卫单测承载：

- 契约-schema 双写守卫：`session.test.ts` 族扩展能力快照 `protocolVersion` 断言（防漂移）；
- 边沿语义断言：重复快照不重复 `acp:prompt:complete`（逐字口径见 §3.2）；
- 详细用例映射见 QA 方案与 API spec。

## 9. 验收标准

- [x] 本需求对外 API 契约全部冻结并可独立评审（§3）
- [x] 向后兼容：既有查询/事件行为逐字节不变（`Session.status` 枚举、SSE 事件族、停滞检测语义）
- [x] 错误码、鉴权与多租户边界逐字明确（§3.5）
- [x] 契约与手写 schema 双写、守卫测试覆盖
- [ ] 实现阶段零契约漂移（以本文件为唯一裁决面）

## 10. 相关文档

- PRD：`docs/product/draft/20261201-acp-dual-stack.md`（Issue #644）
- 同目录方案：backend / frontend / infra / qa 与 `spec-acp-dual-stack-api.md`
- 领域模型：`docs/knowledges/domain/30-控制器/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`、`01-通用语言-术语表.md`
- 规范：`docs/engineering/common-rules.md`（Domain Model Sync、契约先行）、`docs/engineering/backend-rules.md`
- 前置 Phase 0：`docs/product/draft/20261129-acp-auth.md`（ACP Auth）、`20261129-fix-acp-v1-baseline-fix.md`（v1 基线）
