---
description: ACP 双栈 Phase 1 运维方案——上线单（发布步骤/回滚方案/迁移执行顺序/监控告警）、环境变量清单（ACP_MAX_PROTOCOL_VERSION 等）、灰度与应急回退，零数据迁移
type: Permanent
---

# ACP 双栈 Phase 1 - 技术提案（infra）

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**领域模型影响**: 运维/发布视角，无领域概念/聚合/字段/状态机/权限变化；**零数据迁移**（无字段/索引/迁移变更），`docs/knowledges/domain` 不改。

## 1. 概述

### 1.1 背景

ACP 双栈 Phase 1 的差异收敛在**执行侧桥接层**（agent-controller / agent-gear），服务端与前端对上版本无关。本方案给出可执行**上线单**：发布步骤、回滚、迁移顺序、监控告警、环境变量，并覆盖灰度与应急回退（`ACP_MAX_PROTOCOL_VERSION=1` 强制按 v1 连接）。

### 1.2 目标

1. 8 款 v1 工具零回归为第一优先；执行侧升级平滑、旧版优雅降级；
2. 发布可灰度、可应急回退，回滚以**代码回滚为主**（零数据迁移）；
3. 监控运行态/回合/回放关键信号，异常可观测可告警。

### 1.3 范围

**做**：发布顺序、回滚、迁移（零迁移声明）、监控告警、环境变量清单、灰度/应急回退。
**不做**：数据迁移脚本、破坏性 schema 变更、计费/权限变更。

## 2. 技术架构

### 2.1 发布拓扑

```mermaid
flowchart LR
    subgraph 执行侧（先发，承载双栈）
        AG[agent-gear / agent-controller<br/>双栈适配层 + SDK 2.x]
    end
    subgraph 服务端（后发，版本无关）
        CAPI[controller-api]
        AGAPI[agent-api]
    end
    subgraph 前端（最后发）
        WEB[agent-web / admin-web]
    end
    AG -->|acp:* 双栈事件| CAPI --> AGAPI --> WEB
```

### 2.2 技术栈（部署面）

| 组件 | 部署 |
|---|---|
| agent-gear / agent-controller | 云电脑 worker 镜像 / 本地控制器包（pnpm） |
| controller-api / agent-api | Docker / K8s（Aspire 编排） |
| agent-web / admin-web | 静态资源 |

## 3. 上线单（发布步骤）

> **发布总顺序**：执行侧（agent-gear/agent-controller）→ 服务端（controller-api → agent-api）→ 前端（agent-web）。理由：执行侧承载双栈，服务端版本无关、向后兼容旧执行侧；前端最后消费新口径。

| # | 步骤 | 命令/动作 | 验证点 |
|---|---|---|---|
| 1 | 预检 | 确认 8 款 v1 工具基线快照、`ACP_MAX_PROTOCOL_VERSION` 未设（默认 2） | 基线可回溯 |
| 2 | 发布执行侧 | 更新 worker 镜像 / 升级 agent-gear 包（SDK 2.x + 双栈适配层） | v1 工具拉起正常 |
| 3 | 灰度验证 | 1~2 个 v2 fake Agent + 1 款 v1 真工具跑全链路 | 双栈协商/运行态/回放正常 |
| 4 | 发布 controller-api | 滚动更新 | `promptCompleted` 停滞检测零回归 |
| 5 | 发布 agent-api | 滚动更新 | 能力快照/运行态透出正常 |
| 6 | 发布前端 | agent-web / admin-web 静态发布 | 三态/能力面板/历史正常 |
| 7 | 全量观察 | 监控面板 24h | 无回归告警 |

### 3.1 迁移执行顺序

**无数据迁移**（零迁移）。无字段/索引/迁移变更，无需 mongo 迁移脚本、无需停机窗口。能力快照/运行态为上报/派生态。

### 3.2 回滚方案

| 场景 | 回滚动作 | 数据影响 |
|---|---|---|
| v2 协商异常/状态错乱 | 设 `ACP_MAX_PROTOCOL_VERSION=1` 强制降级（应急，不重启可生效优先） | 无 |
| 执行侧双栈缺陷 | 回滚 agent-gear/agent-controller 至上一版本 | 无（零迁移） |
| 服务端缺陷 | 回滚 controller-api / agent-api 镜像 | 无 |
| 前端缺陷 | 回滚前端静态资源 | 无 |

- **回滚以代码/镜像回滚为主**，无数据回滚需求；执行侧旧版本与新服务端**向后兼容**（旧 controller 缺 `protocolVersion` 走 v1 旧行为）。

## 4. 环境变量清单

| 变量 | 组件 | 默认 | 说明 |
|---|---|---|---|
| `ACP_MAX_PROTOCOL_VERSION` | agent-controller / agent-gear | `2` | 协商声明的最高协议版本；设为 `1` 强制按 v1 连接（灰度/应急回退） |
| `LOAD_SESSION_TIMEOUT_MS` | agent-controller | 现值 | 历史同步/回放超时保护 |
| `INITIAL_CONFIG_PENDING_TIMEOUT_MS` | agent-controller | `10000` | 初始模式/模型挂起补应用上限 |
| `MCP_REVIEW_TIMEOUT_MS` | controller-api | `1800000` | 长时工具超时（不变） |
| `ELICITATION_TIMEOUT_MS` / `PERMISSION_TIMEOUT_MS` | controller-api | `1800000` / `900000` | 提问/审批时限（不变） |

> 新增仅 `ACP_MAX_PROTOCOL_VERSION`（可选，默认 2）；其余沿用现状，列出以供上线核对。

## 5. 监控与告警

| 信号 | 来源 | 告警阈值/口径 |
|---|---|---|
| `acp:protocol-version-mismatch` | controller-api 日志/SSE | 不支持版本出现频次突增 → 告警（不断连，仅提示） |
| 回合事件异常 | `acp:prompt:start/complete` 配比 | `complete` 多于 `start`（重复回合完成）→ 告警 |
| 运行态卡死 | 会话长时间 `running` 无消息 | 阈值告警（疑似状态机卡死） |
| 历史回放失败 | `replay_complete` 超时/进程退出 | 失败率告警、可重试 |
| v1 回归 | 8 款 v1 全链路探活 | 任一工具拉起/对话失败 → 告警 |
| 恢复消息重复 | 消息 `messageId` 重复入库计数 | >0 → 告警 |

- 日志：pino 单行 JSON、错误进 `err` 字段、禁 console（common-rules 红线）；`_meta` traceparent 传播沿用 observability 契约。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 发布顺序 | 服务端先 | 执行侧先 | **B** | 双栈在执行侧，服务端版本无关可先行兼容 |
| D2 回滚粒度 | 数据回滚 | 代码/镜像回滚 | **B** | 零迁移，无数据回滚需求 |
| D3 应急回退 | 重启改配置 | env 强制降级 | **B** | `ACP_MAX_PROTOCOL_VERSION=1` 快速回退、用户无感 |
| D4 灰度 | 全量直发 | 灰度 v2 fake + 1 款 v1 | **B** | 先验证双栈再全量，控风险 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 执行侧组件升级到双栈版本 | 旧版环境按 v1 优雅降级 |
| 约束 | v1 零回归优先 | 任何 v1 异常即触发回退 |
| 约束 | 零迁移 | 无停机窗口 |

## 7. 项目结构

```
deploy/images/worker/          # worker 镜像（agent-gear 双栈版本）
aspire/                        # Aspire 服务编排（controller-api/agent-api 发布）
docs/engineering/proposals/20261201-feat-acp-dual-stack/
└── proposal-acp-dual-stack-infra.md   # 本文件
```

## 8. 测试策略（运维验收）

- 灰度：v2 fake Agent + 1 款 v1 真工具全链路；
- 回退演练：设 `ACP_MAX_PROTOCOL_VERSION=1` 确认强制 v1 生效；
- 回滚演练：执行侧/服务端镜像回滚后 v1 正常；
- 监控验证：人为制造重复快照/回放超时，确认告警触发。

## 9. 验收标准

- [ ] 发布顺序（执行侧→服务端→前端）执行无 v1 回归
- [ ] `ACP_MAX_PROTOCOL_VERSION=1` 应急回退生效
- [ ] 零迁移、回滚以代码/镜像为主，演练通过
- [ ] 监控告警覆盖版本协商/回合/回放/重复入库信号
- [ ] 环境变量清单核对完毕

## 10. 相关文档

- 契约：`proposal-acp-dual-stack-contract.md`
- 同目录：backend / frontend / qa 与 `spec-acp-dual-stack-api.md`
- 规范：`docs/engineering/common-rules.md`（日志红线）
- 编排：`aspire/`（z-aspire-orchestrator）
