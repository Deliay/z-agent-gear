---
description: ACP 双栈 Phase 1 API 集成测试 spec——后端 API 集成测试范围、环境、数据准备、用例清单与逐字断言、失败判定，可独立执行（覆盖版本协商/运行态边沿/历史回放去重/能力归一/v1 零回归）
type: Permanent
---

# ACP 双栈 Phase 1 - API 集成测试 Spec

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**Spec 版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**配套方案**: `proposal-acp-dual-stack-contract.md`（契约）、`proposal-acp-dual-stack-backend.md`、`proposal-acp-dual-stack-qa.md`
**领域模型影响**: 测试断言口径对齐上游已同步的 RunState/双栈/历史回放术语，无领域变更。

## 1. 范围

后端 API 集成测试，验证 ACP 双栈 Phase 1 对外契约（`proposal-acp-dual-stack-contract.md`）在 controller-api / agent-api 全链路（fake v2 Agent / v1 真工具 → controller-api → Redis → agent-api → GraphQL/SSE）的正确性：

- 版本协商与路由（v1/v2、强制降级、不支持版本告警）；
- 会话运行态三态与回合边沿事件；
- 连发排队与中断；
- v2 历史回放、恢复去重、超时/异常保护；
- 能力快照归一化与 `protocolVersion` 上报；
- 前向兼容容错；
- v1 零回归 + 工作流停滞检测语义。

**不在范围**：前端 UI 断言（见 E2E）、Phase 2 能力、性能压测。

## 2. 环境

| 项 | 要求 |
|---|---|
| 服务 | controller-api + agent-api（Aspire 本地编排或测试夹具） |
| 持久层 | **真实 MongoDB + Redis**（禁止 mock，复现分布式时序） |
| 执行侧 | wire 级 fake v2 Agent（`__fixtures__/fake-v2-agent.mjs`）+ 8 款 v1 真工具/fake |
| 传输 | Socket.IO（acp:* 事件）+ Redis Pub/Sub + SSE `GET /api/user/stream` |
| 隔离 | spawn 测试进程隔离宿主 env（尤其 `ACP_MAX_PROTOCOL_VERSION`） |
| 串行 | API Suite 与 E2E 串行执行 |

## 3. 数据准备

| 数据 | 说明 |
|---|---|
| v1 会话 | 1 款 v1 工具建立，全链路基线 |
| v2 会话 | fake v2 Agent，含 `state_update` 流 |
| 重复快照 | 同一运行态重复推送 N 次（验幂等） |
| 恢复场景 | `session/resume` 响应前先推当前状态快照（验不隐含回合完成/不重复入库） |
| 回放超时 | `replay_complete` 不达 / `spawner.closed`（验失败提示可重试） |
| 未知变体 | 未支持 `SessionUpdate` + `_` 前缀扩展（验静默容错） |
| 能力声明 | v1 扁平 + v2 收口各一份（验归一化）；含 >16KiB `raw`（验截断） |
| 排队消息 | 运行中连发 3 条（验按序出队） |

## 4. 用例清单与断言

> 断言文案逐字；`extensions.code` 标注于括号。API-NEG/RS/QUEUE/REPLAY/CAP/FWD/V1REG/IDLE。

### 4.1 版本协商（API-NEG）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-NEG1 | fake v2 Agent 连接 | 协商 `protocolVersion=2`；能力快照 `protocolVersion=2`；按 v2 工作 |
| API-NEG2 | v1 工具连接 | 协商 `protocolVersion=1`；按 v1 工作 |
| API-NEG3 | `ACP_MAX_PROTOCOL_VERSION=1` + v2 Agent | 强制按 v1 连接（应急回退生效） |
| API-NEG4 | Agent 声明不支持版本（如 3） | 触发 `acp:protocol-version-mismatch` 告警，**连接不断开**、既有操作不受影响 |

### 4.2 运行态与回合边沿（API-RS）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-RS1 | 发送输入 | `idle→running` → 恰好一次 `acp:prompt:start` |
| API-RS2 | 一轮回复结束 | `*→idle` → 恰好一次 `acp:prompt:complete` |
| API-RS3 | 同态重复快照 ×N | 不重复 `acp:prompt:complete`（幂等）；`promptCompleted` 停滞检测零回归 |
| API-RS4 | 审批/提问挂起 | 呈现 `requires_action`（对外 `running` + 交互卡片）；作答后回 `running` |
| API-RS5 | 恢复响应前先推状态快照 | 快照不隐含回合完成、不触发 `acp:prompt:complete` |

### 4.3 连发排队与中断（API-QUEUE）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-QUEUE1 | 运行中连发 3 条 | 入队；回合结束按发送顺序依次送达，不乱序不丢失 |
| API-QUEUE2 | 中断当前回合 | 状态回 `idle`；排队消息按既定规则处理 |
| API-QUEUE3 | 中断后再发 | 行为与 v1 一致 |

### 4.4 历史回放与恢复去重（API-REPLAY）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-REPLAY1 | v2 `session/resume(replayFrom)` | `replay_complete` 定界收集历史消息 |
| API-REPLAY2 | 恢复（重连） | 历史消息不重复入库（按 `messageId` 去重）、不缺失 |
| API-REPLAY3 | 回放超时 | 明确失败提示、可重试、**不产生脏数据** |
| API-REPLAY4 | `spawner.closed` 进程异常退出 | 明确失败提示、可重试 |
| API-REPLAY5 | `listSessions`/`deleteSession` | 双栈行为一致、游标分页不重不漏 |

### 4.5 能力归一化（API-CAP）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-CAP1 | v1 扁平声明 | 归一为 `AgentCapabilitySnapshot`，20 项 `FEATURE_IDS` 三档正确 |
| API-CAP2 | v2 收口声明 | 同口径归一，跨代一致 |
| API-CAP3 | `protocolVersion` 上报 | 如实记录 1/2；缺省 `null`=旧 controller，不覆盖已落库快照 |
| API-CAP4 | `raw` >16KiB | 截断为 `{truncated:true, originalBytes, preview}`（preview ≤512） |

### 4.6 前向兼容容错（API-FWD）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-FWD1 | 未支持 `SessionUpdate` 变体 + `_` 前缀扩展 | 静默容错（debug 日志），不渲染原始 JSON 噪音 |
| API-FWD2 | 既有消息类型 | 文本/图片/工具调用/计划/错误渲染零回归 |

### 4.7 v1 零回归与停滞检测（API-V1REG / API-IDLE）

| 用例 | 步骤 | 断言 |
|---|---|---|
| API-V1REG1~8 | 8 款 v1 工具全链路 | 启动/对话/审批/提问/配置/历史/恢复/停止行为零变化 |
| API-IDLE1 | 一轮回复结束 | `promptCompleted` 触发，工作流停滞检测语义不变 |
| API-IDLE2 | 重复状态上报 | 不重复触发停滞判定 |

## 5. 失败判定

| 情形 | 判定 |
|---|---|
| v1 任一工具行为变化 | **FAIL** |
| 重复快照触发重复 `acp:prompt:complete` | **FAIL** |
| 恢复后消息重复入库 | **FAIL** |
| 未支持类型渲染原始 JSON | **FAIL** |
| 回放超时/进程退出无明确失败提示或产生脏数据 | **FAIL** |
| 核心用例（NEG/RS/REPLAY/CAP）skip | **FAIL**（核心禁 skip） |
| 逐字断言不符（如告警文案/事件名） | **FAIL** |

## 6. 执行

- 命令：`tests/api` Suite（Vitest/runner），与 E2E 串行；spawn 进程隔离 env。
- 覆盖：核心用例全绿 + 覆盖率 ≥80%。
- 通过准则：§4 全用例 PASS 且 §5 失败判定零触发。

## 7. 相关文档

- 契约：`proposal-acp-dual-stack-contract.md`（断言唯一裁决面）
- 方案：backend / qa（用例映射）
- 规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/backend-rules.md`
