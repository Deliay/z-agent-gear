---
description: ZeroAsh's Agent Gear (apps/agent-web) v2 移动端极简核心规范（< 768px）：功能取舍矩阵、4 Tab 底部导航重构与核心交互流
type: Permanent
---

# Agent Web v2 — 移动端极简核心规范（Mobile Minimal-Core Spec）

**适用断点**：`< 768px`（移动端窄屏，最低支持 `360px` 宽）  
**版本**：v2.0（Atelier Console）  
**创建日期**：2026-11-30  
**关联文档**：
- [[20261130-design-system-spec]] — 设计语言、色彩 Token 与组件规范
- [[20261130-pages-and-ia-spec]] — 桌面端信息架构与全页面规范

---

## 1. 设计目标与解决的核心痛点

移动端并非桌面 IDE 的等比压缩，而是面向**「随时查看进度、快速发起/续聊、第一时间响应权限与人类审批」**的轻量级行动端。v2 移动端重构直击审计报告暴露的三大结构性缺陷：

1. **终结三重冗余导航**：
   - 旧版在移动端同时渲染底部 5 Tab 栏（`概览/会话/工作流/费用/设置`）+ 顶部 `MOBILE_DOMAINS` 5 Tab 条 + `ContextPanelFooter` 重复的「我的费用 / 设置」链接。
   - **v2 方案**：统一收口为 **唯一 4 Tab 底部导航栏**（`概览`、`会话`、`工作流`、`设置`），彻底移除移动端 `ContextPanelFooter` 中的重复入口与 `MOBILE_DOMAINS` 二级顶栏。
2. **修复 `/` 首页不可达 Bug**：
   - 旧版把 `/` 归为 `isListRoute` 并渲染 `<Sidebar mobile />`，导致点击底部「概览」永远看不到 `HomePage`。
   - **v2 方案**：`/` 正确渲染移动端适配的 `HomePage`（紧凑 KPI + 待处理 Review/Todo + 最近会话）；`/sessions` 渲染会话列表（顶部胶囊可切换「会话 / 工作组」）。
3. **主动裁剪重度桌面 IDE 能力，保核心流程丝滑**：
   - 将 Monaco 代码编辑器、DOM 元素拾取器、ReactFlow 节点编排画布、复杂基础设施/MCP 编辑器明确标定为 **桌面端专属（Desktop-Only）**，在移动端提供清晰摘要与「建议在桌面端完整操作」提示，杜绝窄屏溢出与误操作。

---

## 2. 移动端导航与页面流架构

```mermaid
flowchart TD
    BottomNav["移动端唯一底部导航 (h-14 + safe-area-bottom)<br/>仅在顶层列表/概览/设置页展示；进入详情对话页自动隐藏"]
    BottomNav --> T1["Tab 1: 概览 (/)<br/>KPI + 待审批/Review + 最近会话"]
    BottomNav --> T2["Tab 2: 会话 (/sessions)<br/>顶部切换: 会话 | 工作组 + 搜索 + 新建"]
    BottomNav --> T3["Tab 3: 工作流 (/workflows, Phase B 新增路由)<br/>活跃实例列表 + 懒加载已归档"]
    BottomNav --> T4["Tab 4: 设置 (/settings)<br/>账号 · 主题 · Harness登录 · 主机状态 · 知识库/费用快捷入口"]

    T2 --> Chat["会话对话页 (/sessions/:id)<br/>全屏推入 · 隐藏底栏 · 顶部返回键"]
    T3 --> WFDetail["工作流详情 (/workflows/:id)<br/>强制列表视图 · 隐藏底栏 · 全屏节点审批抽屉"]
```

- **触控热区标准**：所有移动端可点击按钮、列表项与底栏 Tab 最小触控高度 ≥ `44px`，输入区域自动适配 `env(safe-area-inset-bottom)` 与虚拟键盘弹出。
- **零横向溢出铁律**：全移动端容器显式 `grid-cols-1` + `min-w-0` + 文本 `break-words`/`break-all`，代码块与表格内部独立 `overflow-x-auto`，确保 `documentElement.scrollWidth - clientWidth <= 1`。

---

## 3. 明确功能取舍矩阵（Keep vs Simplify vs Desktop-Only）

| 功能域 | 移动端决策 | 具体表现与交互规格 |
| --- | --- | --- |
| **认证流程** (`/login`, `/login/callback`, `/login/identity-choice`) | **完整保留 (Keep)** | 居中单栏卡片（隐藏左侧品牌画布），完整支持密码、OIDC/GitHub OAuth 与外部身份绑定/建号。 |
| **全局工作区切换 (`WorkspaceSwitcher`)** | **精简保留 (Simplify)** | 置于顶层列表页顶栏左侧紧凑触发器（点击呼出底部 `Sheet` 选择个人/团队工作区）。 |
| **概览首页 (`/`)** | **完整保留 (Keep)** | 修复不可达问题；3 个 KPI 卡改为单列紧凑指标条 + 置顶「待处理审批/Review」行动卡 + 最近会话。 |
| **会话列表与对话 (`/sessions`, `/sessions/:id`)** | **核心保留 (Keep)** | 完整保留：2 行会话卡、懒加载已归档（零计数）、新建会话、Markdown/代码/Diff/终端/12 类 ACP 卡片、内联琥珀色 `InteractionCard`（Permission/Elicitation）、`SessionAuthCard`、`HarnessLoginDialog`、流式输入岛（文本、模式/模型切换、`/` 命令、图片上传、发送/停止）；顶栏精简为「返回 + 标题/状态 + 更多菜单（归档/关闭/继续/删除）」。 |
| **分屏代码预览与评审 (`PreviewPane`：Monaco / HTML 拾取 / 多文件行批注)** | **桌面端专属 (Desktop-Only)** | 移动端隐藏分屏切换器与 Monaco/iframe 拾取器；若存在待处理 `Review`，提供轻量级单屏摘要 + 「批准 / 退回」按钮及「前往桌面端进行逐行代码评审」提示条。 |
| **工作流实例 (`/workflows/:id`)** | **精简保留 (Simplify)** | 强制锁定 **列表视图（`WorkflowNodeTree`）**，隐藏 `@xyflow/react` DAG 画布与视图切换器；完整保留状态/阻断横幅、`NodeDetailDrawer` 全屏抽屉（人类节点审批/退回前置、查看 PR 与产物）及全屏 `SessionSidePanel`；隐藏 `WorkflowGraphEditor` 模板画布编辑。 |
| **多 Agent 工作组 (`/workgroups/:id`)** | **精简保留 (Simplify)** | 顶部 3 段切换（`对话` / `成员` / `群消息`）；隐藏 `协作拓扑` DAG 画布（提示桌面端查看）。 |
| **知识库 (`/knowledge-bases/:kbId/*`)** | **精简只读 (Simplify)** | 从「设置 / 更多」入口进入，完整支持清晰面包屑与编辑级 Markdown 阅读；隐藏 `?edit=1` 富编辑与版本 Diff 对比（提示桌面端编辑）。 |
| **主机、云电脑与端口网关 (`HostsPanel` / `ControllerConfigPage`)** | **精简状态 (Simplify)** | 在设置页「主机状态」卡中展示控制器/云电脑在线状态与一键发起会话；端口转发网关配置、工作负载管理、GitHub 项目初始化、目录选择器等标记为桌面端专属。 |
| **设置中心 (`/settings`)** | **极简核心 (Simplify)** | 仅直接呈现高频核心项：**① 账号信息与退出登录、② 主题切换（浅色/深色/系统）、③ Harness 快捷登录、④ 在线主机状态摘要、⑤ 知识库与费用余额摘要入口**；重度基础设施配置（LLM 供应商、模型批量管理、自定义 MCP/工具、Valut、工作流模板编辑器、云存储、团队/工作区管理）折叠于「桌面端完整配置」说明区（保留只读计数摘要）。 |
| **费用中心 (`/billing`)** | **精简只读 (Simplify)** | 展示账户余额、欠费告警与最近账单摘要卡；完整多条件筛选表格、用量柱状图与 API Key 管理提示在桌面端操作。 |
| **全局 `⌘K` 命令面板** | **桌面端专属 (Desktop-Only)** | 移动端通过「会话 / 工作流」页顶栏「+」新建按钮与本地搜索框覆盖全部高频操作。 |

---

## 4. 核心移动端交互流

### 4.1 权限审批零延迟响应流

```mermaid
sequenceDiagram
    participant Agent as 远端 Agent / SSE
    participant Mobile as 移动端外壳
    participant Card as 琥珀色审批卡片

    Agent->>Mobile: 推送 immediate 权限/问询事件
    alt 当前已在目标会话页
        Mobile->>Card: 自动滚动并高亮内联琥珀色 InteractionCard
    else 当前在概览/列表/设置页
        Mobile->>Card: 弹出全宽底部 Sheet 审批窗（带会话名与倒计时）
    end
    Card-->>Agent: 用户一键点击「允许一次 / 始终允许 / 拒绝」
    Card->>Mobile: 转入静默回显态，底栏待办红点即时消除
```

### 4.2 移动端会话页空间预算（`390×844` 基准）

- **顶栏（`48px`）**：返回箭头（`44×44` 热区）+ 会话标题（单行截断）+ 状态圆点 + 更多操作图标（`44×44`）。
- **消息流（`flex-1 overflow-y-auto px-3.5 py-4`）**：无多余左右留白，代码块自动横向滚动，用户气泡最大宽 `88%`。
- **底部浮岛输入区（`px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]`）**：输入框单行起跳最高 5 行，底条紧凑排布「模式胶囊」「模型胶囊」「图片按钮」「发送/停止按钮」。

---

## 5. 移动端极简核心 Stitch 视觉参考（Mobile）

- **移动端会话列表与 4 Tab 底部导航**（`67feb298f3774f468298844506190385`）：![移动端会话列表](./assets/stitch-v2/05-mobile-sessions-list.png)
- **移动端活跃对话与内联权限审批**（`1f49de35d36a40e496ea75feaa081ff3`）：![移动端对话与权限审批](./assets/stitch-v2/06-mobile-chat-session.png)
