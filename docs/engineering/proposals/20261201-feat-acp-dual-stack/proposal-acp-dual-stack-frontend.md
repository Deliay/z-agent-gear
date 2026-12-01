---
description: ACP 双栈 Phase 1 前端实现方案——agent-web 会话运行态三态呈现、Agent 能力面板协议版本标注、连发排队/中断、历史回放视图与前向兼容渲染，严格遵守 ui-ux-standards，覆盖 admin-web / agent-web
type: Permanent
---

# ACP 双栈 Phase 1 - 技术提案（frontend）

**功能名称**: ACP v1 / v2 双栈协议适配层（协议版本自动协商 + 会话运行态统一）
**关联 PRD**: `docs/product/draft/20261201-acp-dual-stack.md`
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-acp-dual-stack`
**领域模型影响**: 纯前端消费层实现，复用契约 `proposal-acp-dual-stack-contract.md` 冻结口径（运行态三态、能力快照 `protocolVersion`、回合边沿事件）；**无领域概念/聚合/字段/状态机/权限变化**，`docs/knowledges/domain` 不改（前端仅消费既有 `session:status`/`message` 载荷与运行态派生信号）。

## 1. 概述

### 1.1 背景

前端（主要是 `apps/agent-web`）需把双栈带来的「运行态三态」「协议版本标注」「连发排队/中断」「历史回放」「前向兼容渲染」以**跨代一致**的方式呈现给用户，且既有 8 款 v1 工具的界面零回归。差异由执行侧桥接层收敛，前端不感知 v1/v2 wire 细节，仅消费版本无关契约。

> **视觉基准说明**：本方案 UI 参考图为 Stitch 设计稿。生成 Stitch 参考图时，Stitch MCP 后端返回 **401（OAuth 认证未配置，API key 不被支持）**，无法在本节点实际产出新图。故按既定备选以**现有 Stitch 原稿 + UI 规范**为视觉基准：`docs/engineering/design/assets/stitch-v2/`（登录、会话聊天、工作流 Studio、设置、移动端 ×2 六张）与 `docs/engineering/prototypes/20261127-ui-specification.md`。落地实现时以 Stitch 补充运行态/能力面板专用参考图（存 `docs/engineering/design/assets/stitch-acp-dual-stack/`）。

### 1.2 目标

1. 会话状态区呈现**运行态三态**（运行中 / 空闲 / 等待用户），秒级实时、两代一致；
2. Agent 能力面板如实标注**协议版本（v1 / v2）** + 标准化能力项，口径跨代一致；
3. 连发消息**排队可视化**与**中断**操作；
4. 历史会话列表 / 历史对话视图 / 恢复体验对齐，失败可重试；
5. 未支持新消息类型**静默容错**，既有消息渲染零回归；
6. 严格遵守 `docs/engineering/ui-ux-standards.md` 硬红线。

### 1.3 范围

**做**：`apps/agent-web` 会话页（状态区、能力面板、配置面板、消息时间线、历史视图、输入框）；`apps/admin-web` 无页面变更（仅共用类型/契约常量如有）。
**不做**：不改 GraphQL/SSE 请求结构、不新增接口调用、不改鉴权与多租户可见性、不实现 Phase 2 能力 UI。

## 2. 技术架构

### 2.1 消费链路

```mermaid
flowchart LR
    SSE[SSE session:status / message<br/>回合事件 acp:prompt:*] --> Hook[useSessionRunState<br/>运行态派生 hook]
    GQL[GraphQL 能力快照<br/>AgentCapabilitySnapshot] --> Panel[Agent 能力面板]
    Hook --> State[状态区三态胶囊]
    Hook --> Input[输入框排队/中断]
    Hook --> Timeline[消息时间线回合边界]
    Panel -->|protocolVersion| Badge[协议版本徽标 v1/v2]
```

### 2.2 技术栈

| 层 | 技术 |
|---|---|
| 框架 | React + TypeScript strict + Vite（apps/agent-web） |
| 状态 | React hooks + 既有 SSE/GraphQL 订阅（不新增全局状态库） |
| 样式 | 语义状态色 Token（`--primary/--success/--warning/--destructive/--info`） |
| 复用 | 既有 `SessionHeader` / `InputBox` / `MessageList` / `ContentBlockView` / `ConfigOptionsPanel` |

### 2.3 模块划分

| 模块 | 职责 | 本次动作 |
|---|---|---|
| `useSessionRunState`（新） | 从 SSE 派生运行态三态 + 回合边界 | 新增 |
| `SessionHeader` 状态胶囊 | 三态呈现（含 `--warning` 表达 requires_action） | 扩展 |
| `AgentCapabilityPanel` | 协议版本徽标 + 20 项能力三档 | 扩展 |
| `InputBox` | 排队消息提示 + 中断按钮 | 扩展 |
| `MessageList` / `MessageItem` | 回合边界标记、未支持类型静默容错 | 扩展 |
| `HistorySessionList` / `HistoryView` | 分页续拉、失败重试 | 适配 |

## 3. UI 设计与交互说明（遵守 ui-ux-standards）

### 3.1 会话状态区（运行态三态）

| 运行态 | 视觉 | 语义色 Token | 文案 |
|---|---|---|---|
| 运行中 | 脉冲圆点 + 胶囊 | `--primary` | 「运行中」 |
| 空闲 | 静态圆点 + 胶囊 | 中性（`--info`/灰） | 「空闲」 |
| 等待用户 | 脉冲圆点 + 胶囊 | `--warning`（人机介入） | 「等待审批」/「等待作答」 |

- **交互**：状态随 SSE 秒级变化，无刷新；`requires_action` 点击展开对应 SessionInteraction 卡片（审批/提问），与工作流列表/图形感叹号联动。
- **硬红线**：最小字号 ≥12px；状态胶囊用语义 Token，不得硬编码色值；无原生 Emoji 图标（用 SVG/图标库）。

### 3.2 Agent 能力面板（协议版本标注）

- 顶部**协议版本徽标**：`协议 v1` / `协议 v2`（如实读 `AgentCapabilitySnapshot.protocolVersion`；`null` 不显示徽标，按旧版处理）。
- 标准化能力项列表：20 项 `FEATURE_IDS`，每项三档徽标——`supported`（`--success`）/ `partial`（`--warning`）/ `unsupported`（中性灰），含 `detail` 可读说明。
- 配置面板：模式 / 模型 / 配置项切换，切换结果回读、失败明确提示（复用 `ConfigOptionsPanel`）。

### 3.3 连发消息排队与中断

- **排队可视化**：运行中发送的消息进入输入框上方「排队中（N）」轻量提示条，回合结束按发送顺序依次送出；不打断、不丢失、不乱序。
- **中断**：运行中输入框尾部「中断」按钮（destructive 语义但非红底硬编码），点击后当前回合停止、状态回空闲，排队消息按既定规则处理。
- **交互**：两代工具下排队与中断行为一致。

### 3.4 历史会话列表与历史对话视图

- 列表：工作目录历史会话，分页续拉「加载更多」，两代一致。
- 视图：完整历史消息回放；**失败态**（超时/进程异常退出）展示明确失败提示 + 「重试」按钮，不产生脏数据、不渲染原始 JSON 噪音。
- 恢复后历史消息不重复（去重由后端保障，前端按 `messageId` 合并）。

### 3.5 前向兼容渲染（未支持新消息类型）

- 未识别 SessionUpdate 变体（含 `_` 前缀）**静默容错**：不渲染原始数据、不进对话流噪音；
- 既有消息（文本/图片/工具调用/计划/错误）渲染**零回归**（复用 `ContentBlockView`）。

### 3.6 响应式与无障碍

- 桌面/移动双形态收口；触控目标达标；状态变化 `aria-live="polite"`；键盘可达（中断/重试按钮可聚焦）。

## 4. 数据模型

无数据模型/接口变更。前端仅消费既有 GraphQL `AgentCapabilitySnapshot` 与 SSE `session:status` / `message` 载荷中的运行态派生信号（见契约 §3.2）。

## 5. 技术实现方案

### 5.1 核心流程（运行态呈现）

```mermaid
sequenceDiagram
    participant SSE as SSE
    participant Hook as useSessionRunState
    participant UI as 状态区/输入框/时间线
    SSE->>Hook: session:status(运行态派生信号)
    Hook->>Hook: 边沿跃迁判定(去抖)
    Hook->>UI: setState(idle/running/requires_action)
    UI->>UI: 三态胶囊 + 排队/中断 + 回合边界
```

### 5.2 关键实现点

1. `useSessionRunState`：订阅 SSE，派生三态；重复快照去抖（前端只呈现，回合事件由后端边沿判定，前端不重复触发）。
2. 能力面板 `protocolVersion` 徽标：`null` 时隐藏徽标、能力项按旧口径展示。
3. 排队/中断：复用 `InputBox`，运行中 `runState ≠ idle` 时展示排队条 + 中断按钮。
4. 历史失败重试：`HistoryView` 失败态保留已加载内容、不清空，重试幂等。
5. 未支持类型：`MessageItem` 渲染前白名单过滤，未知变体跳过（debug 计数不上屏）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 运行态来源 | 前端自行按消息推断 | 消费后端运行态派生信号 | **B** | 跨代一致、单一事实源；前端不重复判定回合 |
| D2 requires_action 配色 | 独立红色 | 语义 `--warning`（人机介入） | **B** | ui-ux-standards：三态运行态用 `--warning` 表达 requires_action |
| D3 协议版本徽标 | 常驻 | 仅非空显示 | **B** | `null`=旧版，避免误导 |
| D4 未支持类型处理 | 渲染原始 JSON | 静默容错跳过 | **B** | PRD 功能点 6：不刷屏不报错 |
| D5 状态库 | 引入 zustand | 复用 hooks + SSE | **B** | 零新依赖、范围可控（沿用 preview 子系统先例） |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 后端运行态/能力快照契约（contract 方案） | 先契约后实现 |
| 约束 | ui-ux-standards 硬红线 | ≥12px、语义色 Token、无 Emoji 图标、全中文、无三层卡片嵌套 |
| 约束 | 既有消息渲染零回归 | 守卫单测 + E2E |

## 7. 项目结构

```
apps/agent-web/src/
├── hooks/use-session-run-state.ts        # 新增
├── components/session/SessionHeader.tsx  # 扩展：三态胶囊
├── components/session/AgentCapabilityPanel.tsx  # 扩展：协议版本徽标 + 能力三档
├── components/session/InputBox.tsx       # 扩展：排队条 + 中断
├── components/session/MessageList.tsx / MessageItem.tsx  # 扩展：回合边界 + 容错
└── components/session/HistoryView.tsx    # 适配：失败重试
docs/engineering/design/assets/stitch-acp-dual-stack/   # Stitch 参考图（落地时补）
```

## 8. 测试策略

- **T-RSWEB**：`useSessionRunState` 三态派生 + 去抖（重复快照不抖动）；
- **T-CAPWEB**：协议版本徽标（v1/v2/null 隐藏）+ 能力三档映射；
- **T-QUEUE**：排队条计数 + 中断按钮态 + 回合结束出队呈现；
- **T-HIST**：历史失败态 + 重试 + 不重复消息合并；
- **T-RENDER**：未支持类型静默 + 既有消息零回归；
- **T-UIUX**：守卫单测扩展（≥12px、语义色、无 Emoji、全中文），E2E 复用既有会话场景零回归。

## 9. 验收标准

- [ ] 运行态三态秒级实时、两代一致（`requires_action` 用 `--warning`）
- [ ] 能力面板如实标注协议版本 + 标准化能力，口径一致
- [ ] 连发排队不乱序不丢失、中断可预期
- [ ] 历史列表/视图/恢复可用，失败可重试不脏数据、消息不重复
- [ ] 未支持类型静默容错，既有渲染零回归
- [ ] ui-ux-standards 硬红线全部达标

## 10. 相关文档

- 契约：`proposal-acp-dual-stack-contract.md`
- 同目录：backend / infra / qa 与 `spec-acp-dual-stack-api.md`
- UI 规范：`docs/engineering/ui-ux-standards.md`、`docs/engineering/prototypes/20261127-ui-specification.md`
- 视觉基准：`docs/engineering/design/assets/stitch-v2/`
- 规范：`docs/engineering/frontend-rules.md`
