---
description: ACP 双栈 Phase 1 测试方案——分层测试策略、PRD 验收标准与用例映射、测试数据与环境要求、失败判定口径，覆盖双栈协商/运行态/回放/能力归一/v1 零回归
type: Permanent
---

# ACP 双栈 Phase 1 - 技术提案（qa）

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**领域模型影响**: 测试视角，无领域概念/聚合/字段/状态机/权限变化，`docs/knowledges/domain` 不改（断言口径对齐上游已同步的 RunState/双栈/历史回放术语）。

## 1. 概述

### 1.1 背景

本方案给出 ACP 双栈 Phase 1 的测试策略总览、验收标准与用例映射、测试数据与环境要求。后端 API 集成测试的**可执行用例清单**见独立 spec：`spec-acp-dual-stack-api.md`（本方案引用）。

### 1.2 目标

1. 验证双栈协商、运行态三态与边沿语义、v2 历史回放去重、能力归一化；
2. 保障 8 款 v1 Server **零回归**；
3. 验收标准逐条映射到可执行用例，失败判定口径明确。

### 1.3 范围

**做**：测试分层、用例映射、测试数据/环境、失败判定。
**不做**：具体用例脚本（见 spec 与 backend 测试矩阵）。

## 2. 测试策略（分层）

```mermaid
flowchart TD
    U[单元测试<br/>run-state/capabilities/negotiate] --> I[集成测试<br/>bridge + fake agent + 真实 Mongo/Redis]
    I --> A[API 集成测试 Suite<br/>spec-acp-dual-stack-api.md]
    A --> E[E2E<br/>agent-web 会话全链路]
    R[回归测试<br/>8 款 v1 工具] -.零回归.-> E
```

| 层 | 范围 | 工具/口径 |
|---|---|---|
| 单元 | `run-state` 边沿判定、`capabilities` 归一化、`negotiate` 路由 | Vitest，TypeScript strict |
| 集成 | bridge + wire 级 fake v2 Agent + 真实 Mongo/Redis + SSE | 复现分布式时序 |
| API Suite | 能力/运行态/回放对外契约 | `spec-acp-dual-stack-api.md` |
| E2E | agent-web 会话全链路、三态/能力面板/历史 | Playwright |
| 回归 | 8 款 v1 工具零回归 | 真工具 + fake fixture |

## 3. 验收标准与用例映射

| PRD 验收标准 | 用例族 | 断言要点 |
|---|---|---|
| 功能点 1 协商：v2 自动按 v2、v1 零变化、不支持版本告警不断连 | T-NEG1~4 | 路由 v1/v2；`ACP_MAX_PROTOCOL_VERSION=1` 强制 v1；不支持版本出告警、连接保持 |
| 功能点 2 运行态三态、回合边界、重复上报幂等 | T-RS1~5 | `idle→running` 一次 `acp:prompt:start`；`*→idle` 一次 `acp:prompt:complete`；重复快照不重复；`requires_action`→`running`+卡片 |
| 功能点 3 连发排队与中断 | T-QUEUE1~3 | 运行中入队、回合结束按序出队、中断回 idle、不乱序不重复 |
| 功能点 4 历史同步/恢复去重 | T-REPLAY1~5 | v2 `resume(replayFrom)`+`replay_complete` 定界；恢复不重复入库；超时/进程退出明确失败可重试、不脏数据；`deleteSession` 双栈一致 |
| 功能点 5 能力展示/配置切换跨代一致 | T-CAP1~4 | `protocolVersion` 如实；20 项三档；配置切换回读正确 |
| 功能点 6 前向兼容容错 | T-FWD1~2 | 未支持变体静默、不渲染原始 JSON；既有消息零回归 |
| v1 零回归（8 款） | T-V1REG1~8 | 全链路行为零变化 |
| 工作流停滞检测零回归 | T-IDLE1~2 | `promptCompleted` 语义不变 |

> 逐条可执行断言（含逐字文案）见 `spec-acp-dual-stack-api.md`；单测矩阵见 backend 方案 §8。

## 4. 测试数据与环境要求

| 项 | 要求 |
|---|---|
| 运行环境 | 真实 MongoDB + Redis（分布式时序复现），不 mock 持久层 |
| fake v2 Agent | `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs`（wire 级，覆盖 `state_update`/`replay_complete`/未知变体/`_` 扩展） |
| v1 真工具 | 8 款（opencode/github_copilot/claude_code/gemini_cli/codex/mimo_code/kimi_code/deepseek_harness） |
| fake controller | 引入 `startDelayMs` 延迟变体（复现时序竞态） |
| 进程隔离 | spawn 测试进程隔离宿主 env（尤其 `ACP_MAX_PROTOCOL_VERSION`） |
| 测试数据 | v1/v2 各一套会话；含重复 `state_update`、恢复快照先于响应、超大历史 |

## 5. 失败判定口径

| 情形 | 判定 |
|---|---|
| v1 任一工具行为变化 | **失败**（零回归红线） |
| 重复快照导致重复 `acp:prompt:complete` | **失败**（边沿语义破坏） |
| 恢复后消息重复入库 | **失败**（去重破坏） |
| 未支持类型渲染原始 JSON 噪音 | **失败**（前向兼容破坏） |
| 历史超时/进程退出无明确失败提示 | **失败** |
| 核心用例（协商/状态机/回放/能力）skip | **失败**（核心用例禁 skip） |
| 覆盖率 <80% | **失败**（TDD 要求） |

## 6. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 持久层 | mock | 真实 Mongo/Redis | **B** | 复现分布式时序（Test Pitfalls） |
| D2 fake agent | HTTP mock | wire 级 fake | **B** | 覆盖 `state_update`/回放/未知变体真实 wire |
| D3 顺序 | 并行 | E2E 与 API 串行 | **B** | 避免共享状态串扰 |
| D4 v1 回归 | 抽样 | 8 款全量 | **B** | PRD 成功标准明确 8 款零回归 |

## 7. 项目结构

```
packages/agent-controller/src/acp/*.test.ts        # 单测/集成
packages/agent-controller/src/acp/__fixtures__/    # fake-v2-agent 等
tests/api/                                          # API Suite（spec 落地）
tests/e2e/                                          # E2E 会话全链路
docs/engineering/proposals/20261201-feat-acp-dual-stack/
├── proposal-acp-dual-stack-qa.md    # 本文件
└── spec-acp-dual-stack-api.md       # API 集成测试 spec
```

## 8. 测试策略（执行）

TDD 红-绿-重构；测试覆盖 ≥80%；TypeScript strict。执行顺序：单测 → 集成 → API Suite（spec）→ E2E → v1 回归。核心用例禁 skip。

## 9. 验收标准

- [ ] 分层测试全绿，覆盖率 ≥80%
- [ ] PRD 功能点 1~6 逐条映射用例通过（§3）
- [ ] 8 款 v1 零回归
- [ ] 失败判定口径全部未触发
- [ ] API Suite（spec）通过

## 10. 相关文档

- API 测试 spec：`spec-acp-dual-stack-api.md`
- 契约：`proposal-acp-dual-stack-contract.md`；backend / frontend / infra 方案
- 规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/backend-rules.md`
