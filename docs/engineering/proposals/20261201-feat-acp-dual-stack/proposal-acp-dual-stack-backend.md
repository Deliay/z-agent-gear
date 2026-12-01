---
description: ACP 双栈 Phase 1 后端实现方案——agent-controller 双栈适配层（AcpProtocolAdapter/negotiateProtocol/RunState 状态机/历史回放去重）与 controller-api/agent-api/agent-controller 各服务落点、数据模型与迁移、TDD 与 DDD、可运行 API Suite（引用 spec-acp-dual-stack-api.md）
type: Permanent
---

# ACP 双栈 Phase 1 - 技术提案（backend）

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**领域模型影响**: 复用上游已同步的 `30-控制器/00-上下文概览.md`（双栈适配与版本协商模型）、`50-会话与交互/00-上下文概览.md`（RunState 状态机、历史同步与回放）与 `01-聚合与实体.md`（RunState 不落库、AcpMessage 双栈 Upsert）；本方案为纯实现落点，无聚合/字段/状态机持久化变更（零迁移），实现中如发现方案层新增事实（新事件、新状态映射）需回写上述文档，落地后按代码事实校正。

## 1. 概述

### 1.1 背景

平台现有 8 款 ACP Server 全部运行在 ACP v1。本方案在**执行侧桥接层**（`packages/agent-controller/src/acp/`）引入双栈适配层，使平台同时支持 v1 / v2：版本协商、能力归一、运行态驱动、历史回放；对 controller-api / agent-api / agent-web 保持**版本无关**（差异不上扩散）。共同契约口径见 `proposal-acp-dual-stack-contract.md`。

### 1.2 目标

1. 引入 `AcpProtocolAdapter` 抽象，`AcpV1Adapter` / `AcpV2Adapter` 承载两代 wire 差异；
2. `negotiateProtocol()` 握手协商 `protocolVersion`（env `ACP_MAX_PROTOCOL_VERSION` 可强制降级）；
3. `capabilities.ts` 能力快照归一化（`extractV1Capabilities` / `extractV2Capabilities` → `AgentCapabilitySnapshot`）；
4. 运行态 `AcpSessionRunState = idle | running | requires_action` 边沿跃迁状态机，统一驱动 `inputQueue`；
5. v2 历史回放 `session/resume(replayFrom)` + `replay_complete`，`resume()` 防重入库去重；
6. 8 款 v1 Server 零回归，TDD 覆盖版本协商/状态机/回放/能力归一化。

### 1.3 范围

**做**：`packages/agent-controller`（双栈适配层 + SDK 升级）、`servers/controller-api`（acp-session-manager / socketio 消费运行态与回放事件）、`servers/agent-api`（能力快照/运行态透出）、`packages/agent-controller` CLI、`servers/cloud-controller`（agent-gear 执行侧版本门禁）。
**不做**：Phase 2 能力（子代理/终端流/多计划/压缩）、`Session.status` 枚举变更、数据模型字段变更。

## 2. 技术架构

### 2.1 双栈适配层架构

```mermaid
graph TD
    subgraph agent-controller/src/acp
        BR[AcpSessionBridge<br/>inputQueue 调度]
        NEG[negotiateProtocol<br/>initialize 握手]
        IF[AcpProtocolAdapter 接口]
        V1[AcpV1Adapter]
        V2[AcpV2Adapter]
        CAP[capabilities.ts<br/>extractV1/V2Capabilities]
        RS[RunState 状态机<br/>边沿跃迁判定]
    end
    BR --> NEG
    NEG -->|protocolVersion=1| V1
    NEG -->|protocolVersion=2| V2
    V1 --> IF
    V2 --> IF
    IF --> CAP
    IF --> RS
    RS -->|acp:prompt:start/complete| CAPI[controller-api]
    CAP -->|AgentCapabilitySnapshot| CAPI
```

### 2.2 技术栈

| 层 | 技术 |
|---|---|
| ACP SDK | `@agentclientprotocol/sdk` 1.9.0 → **2.x**（默认入口稳定 v1；v2 走 `@agentclientprotocol/sdk/experimental/v2`） |
| 执行侧 | Node.js + TypeScript strict（packages/agent-controller） |
| 服务端 | controller-api / agent-api（Express + Socket.IO + Mongoose） |
| 存储 | MongoDB（会话/消息）、Redis（Pub/Sub、结果键） |

### 2.3 模块划分（agent-controller/src/acp/）

| 模块 | 职责 | 本次动作 |
|---|---|---|
| `adapter.ts`（新） | `AcpProtocolAdapter` 接口 + 工厂 | 新增 |
| `adapter-v1.ts` / `adapter-v2.ts`（新） | 两代 wire 差异实现 | 新增 |
| `negotiate.ts`（新） | `negotiateProtocol()` 版本协商 + `ACP_MAX_PROTOCOL_VERSION` | 新增 |
| `run-state.ts`（新） | RunState 状态机 + 边沿跃迁判定 | 新增 |
| `capabilities.ts` | 能力归一化 `normalizeCapabilities` + `extractV1/V2` | 扩展 |
| `bridge.ts` | `AcpSessionBridge`：inputQueue 改由 RunState 调度、`resume()` v2 去重 | 改造 |
| `sync-bridge.ts` | `AcpSyncBridge`：`listSessions`/`deleteSession` 双栈一致、回放收集 | 改造 |
| `prober.ts` / `detector.ts` / `spawner.ts` | 探测/检测/进程拉起 | 适配（能力归一共用） |

## 3. API 设计

### 3.1 对外 API（契约层）

对外 GraphQL / WebSocket / SSE 契约**零破坏性变更**，全部口径冻结于 `proposal-acp-dual-stack-contract.md`（能力快照 `protocolVersion`、运行态边沿事件 `acp:prompt:start/complete`、`replay_complete`）。本方案承载其执行侧实现。

### 3.2 内部接口（AcpProtocolAdapter，逐字冻结）

```ts
export interface AcpProtocolAdapter {
  readonly protocolVersion: 1 | 2;
  initialize(): Promise<InitializeResult>;            // 握手，返回归一化能力 + 协商版本
  newSession(input): Promise<SessionHandle>;
  resumeSession(input): Promise<SessionHandle>;        // v2 内部走 resume(replayFrom)
  prompt(input): Promise<void>;                        // v2 非阻塞，v1 阻塞合成运行态
  cancel(): void;
  setConfigOption(id, value): Promise<ConfigSnapshot>; // v2 统一 set_config_option
  listSessions(cwd, cursor?): Promise<SessionPage>;
  loadHistory(input): Promise<HistoryMessage[]>;       // v1 load 整段 / v2 replay
  deleteSession(sessionId): Promise<void>;
  onSessionUpdate(cb): void;                           // 统一 SessionUpdate → 归一事件
}
```

- **`negotiateProtocol()`**：`initialize` 握手声明最高版本 `protocolVersion: 2`（env `ACP_MAX_PROTOCOL_VERSION=1` 强制降级）；按 Agent 返回值（1/2）路由适配器；不受支持版本 → `acp:protocol-version-mismatch` 告警**不断连**。
- **能力归一化**：`extractV1Capabilities`（扁平 `clientCapabilities`/`agentCapabilities`/`agentInfo`）与 `extractV2Capabilities`（`capabilities`+`implementation` 收口）→ `normalizeCapabilities()`（复用现有 20 项 `FEATURE_IDS`）→ `AgentCapabilitySnapshot`。
- **前向兼容**：未知 `SessionUpdate` 变体与 `_` 前缀扩展静默容错（debug 日志），不落入 unknown 渲染原始 JSON。

## 4. 数据模型

### 4.1 数据库设计

**无字段/索引/迁移变更（零迁移）**。能力快照、运行态均为上报/派生态。`Session.status` 枚举维持 `['creating','connecting','idling','running','disconnected','ended']`。`AcpMessage` 双栈 Upsert：v1 增量 chunk 追加，v2 按稳定 `messageId`/`toolCallId` Upsert（同标识更新而非重复追加），恢复回放不重复入库（复用 `{sessionId,messageId}` 索引）。

### 4.2 缓存设计

复用现有 Redis `session:{sessionId}:*` 与结果键；运行态不落 Redis 持久层，随 `session:status` 载荷实时派生。

## 5. 技术实现方案

### 5.1 核心流程（运行态边沿跃迁）

```mermaid
stateDiagram-v2
    [*] --> idle: 会话就绪
    idle --> running: idle→running 发 acp:prompt:start
    running --> requires_action: 等审批/提问
    requires_action --> running: 作答后继续
    running --> idle: *→idle 发 acp:prompt:complete
    requires_action --> idle: 随作答结束/中断
```

- **边沿判定**：仅状态跃迁触发回合事件；同态重复快照幂等忽略（不重复 `acp:prompt:complete`、不误出队）。
- **v1 合成**：阻塞 `prompt()` 起止 + 审批/问询挂起/恢复合成等价运行态。
- **v2 原生**：消费快照式 `state_update`；会话恢复响应前的状态快照不隐含回合完成。
- **inputQueue 调度**：`runState ≠ idle` 时入队，回合完成后按序出队；`session/cancel` 中断后等状态跃迁回 `idle` 再继续（或按既有中断规则清空）。

### 5.2 关键实现点

1. **SDK 升级**：三包（agent-controller / controller-api / agent-web）`@agentclientprotocol/sdk` 1.9.0 → 统一锁定 2.x；默认入口稳定 v1，v2 走 `experimental/v2` 子路径；`version.ts` 单源读 `package.json`。
2. **历史回放去重**：`AcpSessionBridge.resume()` v2 下以 `replayFrom` 起点回放 + `replay_complete` 定界，按 `messageId` 去重防重复入库；受 `LOAD_SESSION_TIMEOUT_MS` 与 `spawner.closed` 保护，超时/异常退出明确失败可重试。
3. **controller-api**：`acp-session-manager.ts` 消费运行态边沿事件映射 `Session.status`（`requires_action`→`running`），`promptCompleted` 停滞检测零回归；透传能力快照 `protocolVersion`。
4. **agent-api**：能力快照/运行态随既有 `session:status` 载荷透出 GraphQL，不新增持久字段。
5. **cloud-controller / agent-gear 版本门禁**：执行侧组件升级到双栈版本后全量生效；旧版按 v1 优雅降级（`ACP_MAX_PROTOCOL_VERSION=1` 应急）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 适配层落点 | 各服务分散适配 | agent-controller 桥接层统一适配 | **B** | 差异不上扩散，未来协议演进上层零改（契约 D1） |
| D2 SDK 升级策略 | 分包各自升级 | 三包统一锁定 2.x | **B** | 避免版本漂移；`experimental/v2` 显式隔离 |
| D3 v2 prompt 阻塞性 | 保持阻塞 | 非阻塞 + state_update 驱动 | **B** | v2 代际为异步运行态，阻塞模型不适配 |
| D4 inputQueue 驱动 | 依赖 prompt 请求未决 | 由 RunState 调度 | **B** | 跨代一致、抗重复快照（领域口径陷阱 11） |
| D5 恢复去重键 | 按时间窗口去重 | 按稳定 `messageId`/`toolCallId` Upsert | **B** | 精确去重，避免时间窗口误判（契约 §3.3） |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `@agentclientprotocol/sdk` 2.x | 默认 v1 / `experimental/v2` |
| 约束 | TypeScript strict、测试覆盖 ≥80% | TDD 红-绿-重构 |
| 约束 | 日志 pino 单行 JSON、禁 console | common-rules 日志红线 |
| 约束 | 零数据迁移 | 回滚以代码回滚为主 |

## 7. 项目结构

```
packages/agent-controller/src/acp/
├── adapter.ts / adapter-v1.ts / adapter-v2.ts   # 新增：双栈适配层
├── negotiate.ts                                 # 新增：版本协商
├── run-state.ts                                 # 新增：运行态状态机
├── capabilities.ts                              # 扩展：extractV1/V2 归一化
├── bridge.ts / sync-bridge.ts                   # 改造：RunState 调度 / 回放去重
├── prober.ts / detector.ts / spawner.ts         # 适配
└── __fixtures__/fake-v2-agent.mjs               # 新增：wire 级 fake v2 Agent
servers/controller-api/src/services/acp-session-manager.ts   # 消费运行态/回放
servers/agent-api/src/graphql/schemas/session.ts             # 能力/运行态透出
```

## 8. 测试策略

采用 **TDD 红-绿-重构**，可运行 API Suite 详见 **`spec-acp-dual-stack-api.md`**（本方案引用）。单测/集成覆盖：

- **T-NEG**：版本协商（v1/v2 路由、`ACP_MAX_PROTOCOL_VERSION=1` 强制降级、不支持版本告警不断连）；
- **T-RS**：运行态边沿跃迁（`idle→running` 一次 `acp:prompt:start`、`*→idle` 一次 `acp:prompt:complete`、重复快照幂等）；
- **T-REPLAY**：v2 历史回放 + `replay_complete` 定界 + `resume()` 去重（不重复入库）+ 超时/进程退出保护；
- **T-CAP**：能力归一化 `extractV1/V2`（20 项 `FEATURE_IDS`、`raw` 16KiB 截断）；
- **T-V1REG**：8 款 v1 Server 零回归（wire 级 fake agent fixture，spawn 测试进程隔离宿主 env）。
- **Test Pitfalls**：fake 上游高频连发 + 真实 Mongo/Redis + SSE 复现分布式时序；状态机语义演进回填断言；E2E 与 API 套件串行。

## 9. 验收标准

- [ ] `negotiateProtocol()` 自动按 v1/v2 工作，8 款 v1 Server 零回归
- [ ] v2 fake Agent fixture 全链路（创建→对话→审批→提问→配置→历史→恢复→停止）打通
- [ ] 运行态边沿语义正确，重复快照不重复回合完成（停滞检测零回归）
- [ ] v2 历史回放 + 恢复去重，消息不重复
- [ ] 能力快照 `protocolVersion` 如实上报；未支持新消息类型静默容错
- [ ] TDD 覆盖 ≥80%，API Suite（spec）通过

## 10. 相关文档

- 契约：`proposal-acp-dual-stack-contract.md`（共同输入）
- API 测试 spec：`spec-acp-dual-stack-api.md`
- 同目录：frontend / infra / qa 方案
- 领域模型：`30-控制器/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`
- 规范：`docs/engineering/backend-rules.md`、`common-rules.md`（Test Pitfalls、日志、TDD）
