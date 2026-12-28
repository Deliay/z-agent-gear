---
description: 原生 TUI 双轨接入技术提案（Issue #893 / 父方案 #888 P1-5）：轨道 A 的 ACP 会话到原生 TUI 接管（受控命令模板、acp:suspend 挂起、互斥锁/租约/断连兜底、NoticeCard 留痕与 acp:resume 恢复）；轨道 B 的 Harness 协议形态（ACP / PTY_CLI）扩展、受控 PTY CLI 托管与持久终端附着、本地 CLI Hook 服务器（一次性令牌与状态边沿）、session:status / todo.created 映射与 NotificationOutbox 离席通知
type: Permanent
---

# 原生 TUI 双轨接入：ACP 会话 ↔ 原生 TUI 协同接管 + 通用终端 CLI 托管与状态 Hook - 技术提案

**功能名称**: 原生 TUI 双轨接入（ACP 会话接管 + 通用终端 CLI 托管）
**关联 PRD**: [[../../product/draft/20261225-native-tui-dual-track.md]]
**关联 Issue**: [Deliay/z-agent-gear#893](https://github.com/Deliay/z-agent-gear/issues/893)（父方案 #888 Phase 2 / P1-5；参考调研 #867 §4.1 亮点 3）
**技术提案版本**: v1.0
**创建日期**: 2026-12-25
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261225-native-tui-dual-track`
**领域模型影响**: 更新 `docs/knowledges/domain/30-控制器/00-上下文概览.md` 与 `01-聚合与实体.md`、`40-云资源与Harness/00-上下文概览.md` 与 `01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md` 与 `01-聚合与实体.md`、`D0-渠道集成/00-上下文概览.md` 与 `01-聚合与实体.md`、`E0-资源进程域/00-上下文概览.md`、`00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`（随本方案同一分支、同一 PR 提交）

> 本提案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

平台当前以 ACP v1/v2 双栈为核心构建结构化会话能力（`AcpBridge`、消息流、`SessionQueuedPrompt`、`SessionCheckpoint`、MCP 端点、`session:status` 状态机与工作流联动），并已具备交互式 PTY 终端底座（`PtyManager`、一次性令牌、`/pty` 独立命名空间、`contracts/pty-websocket.md`）和动态 Harness 注册表（`cloudworkloads` harness 定义 → `harness:specs` 全量下发 → agent-gear `DynamicHarnessRegistry`）。

在此之上仍有两类能力缺口：

1. **结构化会话无法临时切回原生 TUI**：ACP 会话在 `idling` 时若用户需要执行某个 CLI 的原生 TUI 交互（特殊菜单、登录向导、新上线 TUI 命令），平台没有受控的「挂起 ACP 进程 → 在同一运行目录启动原生 TUI → 退出后恢复 ACP」链路；直接复用现有交互式 Shell 终端会让用户手工拉起 Agent，既无互斥保障又可能让 ACP 子进程与 TUI 进程并发读写同一 CLI 本地状态文件。
2. **动态 Harness 只支持 ACP 形态**：`CloudWorkload` harness 定义只有 `acpCommand/acpArgs/probeCommand`，`harness:specs` 只下发这些字段，`HarnessConfig` 只承载压缩指令；非 ACP 命令行 CLI 无法被管理员零代码登记为可用 Agent，也没有本地状态钩子把 `running / idle / needs_attention` 映射到 `session:status` 与 `todo.created`，首页状态灯与离席通知（`NotificationOutbox`）无法感知终端类 Agent。

现有约束（不可破坏）：

- **架构红线 1**：PTY 原始 ANSI 字节绝不写入 `acpmessages`、不进结构化消息流、不进通知内容；
- **架构红线 2**：轨道 A 接管期间，ACP 子进程与原生 TUI 进程绝不同时活跃；接管期间锁定 Chat 输入发送与队列派发；
- 既有 ACP 会话、队列、Checkpoint、Git 交付、工作流调度、终端（#725）权限口径与降级行为零回归；
- 平台所有命令执行遵循 `execFile`/argv 数组纪律，严禁 `shell: true` 或 shell 拼接。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | Harness 注册表支持 `protocolMode` 与受控命令模板 | `CloudWorkload`（harness 定义）承载 `protocolMode`（`ACP` / `PTY_CLI`，默认 `ACP`）、`ptyCliCommand`、`hookEnvName`（内置预设锁定 ACP）；`harnessconfigs` 新增 `tuiAttachCommand`（对内置 3、保留内置 5 个 ACP CLI 如 `claude_code`/`codex` 与自定义 Harness 均可配置，PTY_CLI 禁止非空）；`HarnessConfig` 读模型聚合两表；`harness:specs` / `ZAG_HARNESS_SPECS` / agent-gear `HarnessSpec` 同步扩展（本地控制器经 controller-api 默认命名空间同步全部 cloudworkloads harness 行、云容器经 `/worker` 同步已安装集合；保留内置 5 个 ACP CLI 由 AcpDetector 静态内置，`tuiAttachCommand` 存 harnessconfigs 覆盖层）；保存期、签发期、执行期三层校验 argv 与白名单占位符 |
| G2 | 轨道 A 接管互斥与无损恢复 | 新增 `beginSessionTerminalTakeover` / `endSessionTerminalTakeover` 与 `acp:suspend` 命令；仅 `idling` 且可写、已配置 `tuiAttachCommand`、控制器 `ptyAvailable && ptyFeatures.tuiAttach` 的 ACP 会话可接管；接管期间 `terminalTakeoverActive=true` 锁定 Chat/队列/回滚类写路径；TUI 进程先行退出、ACP 恢复成功后追加系统 `notice` 留痕 |
| G3 | 轨道 A 超时/断连自动兜底 | Redis 租约 + 持久化标记 + 周期扫描器；`pty:exit` / `pty:error` / 浏览器断开 / 令牌过期未连接 / 租约超时 / 控制器离线均自动释放并触发恢复（幂等、不重复留痕） |
| G4 | 轨道 B 受控 PTY CLI 托管 | `cli:start` / `cli:stop` 在会话级持久 PTY 中启动任意非 ACP CLI（cwd 锁定 `worktreePath ?? cwd`、剔除密钥 env、可带 `resourceScopeId` 入域）；浏览器断开不杀进程，重新打开经 `/pty` 令牌附着并回放有界最近输出 |
| G5 | 本地 CLI Hook 与状态边沿 | agent-gear 新增 `cli-hook-server`（仅本机回环 HTTP / Unix Socket，按会话一次性随机 `ZAG_HOOK_TOKEN` 常量时间校验）；`running / idle / needs_attention` 映射为标准 `session:status` 边沿；`needs_attention` 首次进入经 `TodoService` 创建 `cli_attention_request` 待办 → `todo.created` → `NotificationOutbox`；离开关注自动收敛 |
| G6 | 前端双轨与降级 | agent-web 支持接管入口/横幅/锁定 Chat/TUI 视图与 PTY_CLI 全屏终端布局（顶栏保留 Git 变更可用、Checkpoint 入口为空态/不支持自动快照说明、应用预览与状态徽章可用；底部快捷提示词栏含语音听写一键发送换行）；admin-web Harness/工作负载配置支持运行形态与命令模板维护（Harness 配置页维护 `tuiAttachCommand`，工作负载表单维护自定义 harness 的 `protocolMode`/`ptyCliCommand`/`hookEnvName`）；`node-pty` 不可用或旧控制器优雅隐藏/降级 |

### 1.3 范围

**在范围**

- 契约设计：`contracts/admin-harness.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/agent-session.graphql`、`contracts/notification.graphql`、`contracts/notification-webhook.md`、`contracts/agent-controller.graphql`、`contracts/agent-controller-websocket.md`、`contracts/agent-session-websocket.md`、`contracts/pty-websocket.md`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`（脱敏字段扩展）的增量设计。
- `admin-api`：Harness / 工作负载配置页与校验、协议形态与命令模板存储、`harnessconfigs.tuiAttachCommand` 覆盖配置（含 5 个保留内置 ACP key）、可见性与运行期注册刷新。
- `agent-api`：接管互斥锁/租约/扫描与恢复编排（含前置校验与退出确认等待）、Notice 留痕、Chat/队列/回滚等写路径锁定、PTY 令牌签发扩展（TUI_ATTACH 预解析 argv 入 claims）、PTY_CLI 会话创建/恢复/关闭分支、本地控制器 Harness 规格同步与 `AcpCapability` 目录扩展、`cli_attention_request` 待办（强类型 `cliAttentionData`，不设 `expiresAt`）与通知类别、权限只读全覆盖。
- `controller-api`：控制器能力上报归一化、接管/挂起/PTY 事件路由、`session:takeover` 事件、CLI Hook 状态入站校验与 `session:status` 边沿映射（**`Session.status`/`statusSeq`/`activePtyId`/`cliAttention*` 唯一写方**）、`pty:bind:{ptyId}` 唯一写方、PTY_CLI 持久终端附着（最新赢家 + socketId 守卫）与状态同步、本地控制器 `harness:specs` 转发。
- `agent-gear`：受控 argv 命令模板启动（无 shell）、动态 Harness 注册表扩展与 PTY_CLI 无 shell 探测、`acp:suspend`、`cli:start` / `cli:stop`、持久 PTY 附着与有界回放（单活跃查看者由 controller-api 路由）、`cli-hook-server`、Hook 状态上报与资源进程域纳管。
- `agent-web` / `admin-web`：轨道 A 接管交互与锁定、轨道 B 全屏终端布局与快捷提示词栏、管理后台配置表单与降级提示。
- 领域模型 `docs/knowledges/domain/**` 同步（见头部「领域模型影响」）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责；下游须按 `docs/engineering/AGENTS.md` 与 `frontend-testing-architecture.md` 补齐项目结构映射与 L1–L4 分层测试策略）。
- 为通用 CLI 提供结构化消息协议适配 / ACP 适配器自动生成；PTY_CLI 会话不参与 Chat 消息流、待发队列、轮次快照捕获、MCP 端点与 Handoff 交接、`revertSessionToCheckpoint`/`undoCheckpointRevert`（仅保留顶栏 Git 变更、Checkpoint 空态/不可用说明、应用预览与状态徽章；Git 变更与预览按既有能力可用）。
- 非 ACP CLI 的模型网关注入（`providers/*` / 平台模型 Key 配置文件重写）与计费 Token 插桩；仅环境变量 Hook 注入由本方案负责。
- 远程终端协议（如 SSH / WebRTC）与公网终端接入；Hook 只允许本机回环/Unix Socket。
- Bot / 工作流 / 工作群组专用能力扩展（它们继承会话能力，但不定义新的接管或终端托管语义）。
- 新增 `SessionStatus` 枚举值（保持既有六态兼容，`needs_attention` 复用 `running + requiresAction`）。
- 修改既有交互式 Shell 终端（SHELL 模式）的空闲回收与一次性令牌基础语义；配额沿用单控制器 8 并发并与新增 `launchMode` 共用（`PTY_CLI` 占 1 配额）；仅为新 `launchMode` 扩展令牌 claims 与附着行为。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Admin["admin-web"]
        AH["Harness / 工作负载配置页<br/>运行形态 · 命令模板 · 可见性"]
    end
    subgraph Web["agent-web"]
        W1["SessionHeader<br/>接管入口 / 返回 Chat 横幅"]
        W2["InteractiveTerminalPanel<br/>SHELL / TUI_ATTACH / PTY_CLI"]
        W3["PTY_CLI 全屏终端布局<br/>顶栏保留 + 快捷提示词栏"]
        W4["通知偏好 11 类 / 站内待办"]
    end

    subgraph AdminAPI["admin-api"]
        AS["HarnessConfigService / CloudWorkloadService<br/>形态与 argv 模板校验"]
        AK[(cloudworkloads<br/>harness 定义)]
        HC[(harnessconfigs<br/>compactCommand + tuiAttachCommand)]
    end

    subgraph ControllerAPI["controller-api"]
        CR["register 能力归一化<br/>ptyAvailable / ptyFeatures"]
        PR["PtyRelay
/pty 命名空间 + 定向中继<br/>launchMode 校验"]
        SM["Session 状态写入 + statusSeq + cliAttention* 原子更新<br/>session:status / session:takeover"]
        CV["CLI Hook 状态入站校验<br/>会话归属 + 协议形态 + ptyId/seq"]
    end

    subgraph AgentAPI["agent-api"]
        TKS["TerminalTakeoverService<br/>互斥 CAS + Redis 租约 + 扫描兜底"]
        RS["恢复编排<br/>acp:resume + notice 留痕"]
        PTS["PTY 令牌签发<br/>SHELL / TUI_ATTACH / PTY_CLI"]
        SES["SessionService<br/>协议形态快照 + 写路径锁定"]
        TDS["TodoService / NotificationEventPublisher<br/>cli_attention_request 待办 + 离席通知"]
        HCS["Harness 定义解析<br/>占位符替换 + argv 复核"]
    end

    subgraph Gear["agent-gear (controller)"]
        PM["PtyManager<br/>受控 argv 启动 / 持久 PTY / 附着回放"]
        BR["AcpSessionBridge<br/>acp:suspend 优雅退出 / acp:resume"]
        HR["cli-hook-server<br/>127.0.0.1 / UDS + 一次性令牌"]
        REG["DynamicHarnessRegistry<br/>扩展 HarnessSpec"]
    end

    subgraph Infra["基础设施"]
        MDB[(MongoDB)]
        RDS[(Redis)]
        OB["NotificationOutbox<br/>Web Push / Webhook"]
    end

    AH --> AS
    AS --> AK
    AS --> HC
    W1 --> TKS
    W2 --> PR
    W3 --> PTS
    W3 --> PR
    TKS --> SES
    TKS --> PTS
    TKS --> RS
    RS --> SM
    PTS --> RDS
    SES --> MDB
    TKS --> RDS
    TKS --> MDB
    SES --> TDS
    TDS --> OB
    HCS --> AK
    HCS --> HC
    PTS --> HCS
    SM <--> RDS
    SM --> MDB
    CV --> SM
    CV --> TDS
    PR <--> Gear
    BR --> PR
    PM --> PR
    HR --> CV
    HR --> PM
    HR --> BR
    REG --> PM
    REG --> BR
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 管理端前端 | React 19 + TypeScript strict + Tailwind CSS v4 + Apollo Client | 复用 `HarnessConfigsPage` / `CloudWorkloadsPage` 表单与校验模式 |
| 用户端前端 | React 19 + TypeScript strict + xterm + `/pty` Socket.IO | 复用 `SessionHeader`、`InteractiveTerminalPanel`、`SessionView`、`InputBox` 语音听写能力 |
| 后端 | Node.js 24+ + TypeScript strict + Express 5 + GraphQL-Yoga + Mongoose + Redis | 沿用 agent-api / controller-api / admin-api 分层与 `tenant-scope` / `workspace-scope` 插件 |
| 控制器执行侧 | Node.js + Socket.IO client + `node-pty`（optionalDependencies）+ `@agentclientprotocol/sdk` | 新增受控 argv 启动、持久 PTY、本地 Hook 服务器 |
| 数据库 | MongoDB | `sessions` / `controllers` / `cloudworkloads` / `todoitems` / `notificationoutbox` 增量字段 |
| 缓存与临时态 | Redis | `pty:token:*`（扩展 claims）、`session:takeover:*`（租约锁）、`pty:bind:*`（PTY 绑定） |
| 通知 | 既有 `NotificationOutbox`（Web Push / Webhook） | 新增 `CLI_ATTENTION_REQUEST` 类别，复用幂等/退避/死信/偏好/抑制 |
| 测试 | Vitest（既有分层：单元 / 浏览器 / API 集成 / E2E） | 下游实现方案展开测试矩阵；本提案仅给非功能与禁区约束 |

### 2.3 模块划分

```mermaid
flowchart LR
    A[Harness 配置域<br/>admin-api] -->|harness:specs / ZAG_HARNESS_SPECS| B[动态 Harness 注册表<br/>agent-gear]
    C[接管编排域<br/>agent-api] -->|session:command acp:suspend| D[ACP 挂起执行<br/>agent-gear]
    C -->|SessionPtyToken TUI_ATTACH| E[受控 PTY 启动<br/>PtyManager]
    E -->|pty:exit / pty:error| F[事件回传与兜底释放<br/>controller-api → agent-api]
    F --> C
    C -->|acp:resume| D
    G[PTY_CLI 会话域<br/>agent-api] -->|cli:start / cli:stop| H[持久 PTY 执行<br/>PtyManager]
    H --> I[Hook 接收器<br/>cli-hook-server]
    I -->|cli:hook:status| J[Hook 状态入站<br/>controller-api]
    J -->|session:status 边沿| K[会话状态机 / 状态灯]
    J -->|session:status attention| L[TodoService → NotificationOutbox]
    K --> M[队列 / 工作流 / SSE]
    L --> N[离席通知 Web Push / Webhook]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| Harness 配置与运行规格 | 维护 `protocolMode`、`tuiAttachCommand`、`ptyCliCommand`、`hookEnvName` 与既有 ACP 字段；下发动态注册表（本地经 controller-api、云容器经 `/worker`） | 单字段单写方：`cloudworkloads` 存形态/PTY CLI 命令（内置预设锁定 ACP）、`harnessconfigs` 存 `compactCommand` + `tuiAttachCommand`（覆盖 5 个保留内置 ACP CLI）；`HarnessConfig` 聚合并发校验；argv 白名单占位符与 shell 元字符拒绝；`harness:specs` 全量替换向前兼容 |
| 接管编排（轨道 A） | 准入校验、互斥 CAS、挂起 ACP、签发 TUI_ATTACH 令牌、结束清理与恢复编排、Notice 留痕、超时扫描 | Redis 分布式锁 + Mongo 持久化标记；`acp:suspend` 不结束会话；每会话幂等；断连/超时/离线兜底；写路径锁定 |
| 受控 PTY 执行 | 在锁定 cwd 内以 argv 方式启动 TUI 或 PTY CLI，维护进程组生命周期、持久附着与有界回放、资源进程域纳管 | 严禁 `shell: true`；进程组 SIGTERM→SIGKILL（Windows `taskkill /T /F`）；`SECRET_ENV_KEYS` 剔除；复用进程域 `wrapCommand` 双重门控 |
| PTY_CLI 会话与持久终端 | 创建/恢复/关闭 PTY_CLI 会话；管理会话级 `activePtyId`；浏览器附着/重连 | 进程会话级存活；附着令牌一次性；有界回放（64 KiB）；`cli:start/stop` 幂等；会话结束/控制器断连回收 |
| CLI Hook 与状态映射 | 本机 Hook 服务器、令牌管理、状态边沿校验与映射、待办创建/收敛、离席通知 | 常量时间令牌比较；每会话一次性随机令牌；`seq` 防乱序；仅活跃 `ptyId`；`needs_attention` 复用 `running + requiresAction`；新 TodoType/NotificationCategory |
| 前端双轨视图 | 接管入口/横幅/Chat 锁定/TUI 视图；PTY_CLI 全屏终端 + 顶栏保留 + 快捷提示词栏；管理端配置表单 | 能力门控（`tuiAttachAvailable` / `ptyAvailable` / `ptyFeatures`）；按 `protocolMode` 渲染分支；终端字节不走 GraphQL；复用 `InteractiveTerminalPanel` / `InputBox` 听写；UI 规范零微字号与中文文案一致 |

## 3. API 契约设计

> 以下为契约增量口径；下游「更新 Contract」节点据此修改 `contracts/` 文件，本节点不改契约文件本身。

### 3.1 管理端 Harness / 工作负载契约

> **存储分工（单字段单写方）**：`cloudworkloads`（`workloadKind=HARNESS` 行）承载**运行协议形态与启动命令**（`protocolMode`、`ptyCliCommand`、`hookEnvName`，以及既有 `acpCommand/acpArgs/probeCommand/displayName/visibility`）；`harnessconfigs`（按 `harnessKey`）承载平台级配置 `compactCommand` **与 `tuiAttachCommand`**。`tuiAttachCommand` 与形态解耦、独立按 harnessKey 存储，因此 **`claude_code` / `codex` / `github_copilot` / `gemini_cli` / `mimo_code` 这 5 个保留内置 ACP CLI（无 `cloudworkloads` 行）以及内置 3 个预设（`opencode` / `kimi_code` / `deepseek_harness`）、全部自定义 Harness** 都可配置原生终端接管命令；`protocolMode=PTY_CLI` 的 Harness 禁止配置非空 `tuiAttachCommand`。`HarnessConfig` GraphQL 读模型聚合两表，`harness:specs` 下发由同一装配口径合并两表。

#### 3.1.1 `contracts/admin-harness.graphql`

```graphql
# Harness 运行协议形态：结构化 ACP 会话 / 通用终端 CLI 托管
enum HarnessProtocolMode {
  ACP
  PTY_CLI
}

type HarnessConfig {
  harnessKey: String!
  displayName: String!
  source: HarnessConfigSource!
  compactCommand: String!
  # ↓ 新增：读模型聚合（cloudworkloads harness 定义行 + harnessconfigs 配置行）
  # 运行形态：自定义 harness 工作负载取定义行；内置 3 预设与 5 个保留内置 ACP key 恒 ACP
  protocolMode: HarnessProtocolMode!
  # 原生 TUI 接管命令模板（harnessconfigs.tuiAttachCommand 持久化；所有 ACP 形态 Harness 可配置；
  # 空 = 不支持终端接管；PTY_CLI 恒 []）
  tuiAttachCommand: [String!]!
  # 通用 PTY CLI 启动命令模板（cloudworkloads.ptyCliCommand；可配置 PTY_CLI 的 harness 工作负载必填；ACP 恒 []）
  ptyCliCommand: [String!]!
  # Hook 环境变量名覆盖（cloudworkloads.hookEnvName；仅 PTY_CLI 可空值；否则恒 null）
  hookEnvName: String
  updatedAt: String!
}

# 字段级更新语义：提供某字段即整体替换该字段（[] 表示清空，null 表示置空 hookEnvName），
# 未提供/缺省 = 保持现值；不提供 runtime = 仅更新 compactCommand（保持既有调用兼容）。
input HarnessRuntimeConfigInput {
  # 所有已知 Harness key（内置 3 + 保留内置 5 + 已存在 harness 工作负载）可写；
  # 仅 ACP 形态可非空；PTY_CLI 传非空报错
  tuiAttachCommand: [String!]
  # 仅存在 harness 工作负载行的 key 可写；内置预设（isPreset=true）为 ACP 恒不可改为 PTY_CLI；
  # 5 个保留内置 ACP key 无工作负载行，传入即拒绝（固定 ACP）
  protocolMode: HarnessProtocolMode
  ptyCliCommand: [String!]
  hookEnvName: String
}

type Mutation {
  # 新增可选 runtime；compactCommand 仍必填且校验口径不变
  upsertHarnessConfig(
    harnessKey: String!
    compactCommand: String!
    runtime: HarnessRuntimeConfigInput
  ): HarnessConfig!
}
```

校验与错误文案（沿用 `invalid compact command` / `invalid harness key` 并扩展）：

| 规则 | 约束 | 错误文案（逐字） |
|---|---|---|
| Harness key 范围 | `harnessKey` 必须命中：内置 3 个（`opencode`/`kimi_code`/`deepseek_harness`）、保留内置 ACP 5 个（`claude_code`/`codex`/`github_copilot`/`gemini_cli`/`mimo_code`）或当前存在的 harness 工作负载 | `invalid harness key` |
| `tuiAttachCommand` 归属 | 所有上述已知 key 可写（存 `harnessconfigs`）；`protocolMode=PTY_CLI` 的 key 非空即拒（同一调用把 `protocolMode` 切为 `ACP` 时允许同时配置）；空数组清空 | `tui attach command is not allowed for pty cli mode` |
| `tuiAttachCommand` 语法 | argv 数组 1~20 项（显式删除用 `[]`）；第 1 项 trim 后 1~256 字符；其余项 ≤128；禁空串/NUL/换行；禁 shell 元字符（`;`、管道符、`&`、`$`、反引号、`>`、`<`）；禁解释器 `-c`/`/c` 组合；占位符仅 `{{acpSessionId}}`、`{{cwd}}` 且无嵌套/畸形/残留 | `invalid tui attach command` / `command contains shell metacharacters` / `invalid placeholder in tui attach command` / `shell interpreter invocation is not allowed` |
| `protocolMode`/`ptyCliCommand`/`hookEnvName` 范围 | 仅存在 harness 工作负载行的 key 可写；5 个保留内置 ACP key 无工作负载行，传入即拒；内置预设 `isPreset=true` 禁止改 `protocolMode`（保持 ACP，避免破坏内置 ACP 探测/模型下发/不可变保护），允许维护 `tuiAttachCommand`/`compactCommand` | `harness protocol config is only allowed for harness workload` / `preset harness protocol mode is immutable` |
| `protocolMode=ACP` | `acpCommand` 非空（来自工作负载定义）；`ptyCliCommand` 必须为空数组或未提供（归一 `[]`）；`hookEnvName` 必须为 `null` | `acp command is required` / `pty cli command is not allowed for acp mode` / `hook env name is only allowed for pty cli mode` |
| `protocolMode=PTY_CLI` | 仅自定义 harness 工作负载可切换；`ptyCliCommand` 非空（1~20 项）；`acpCommand/acpArgs` 可为空（不参与启动，保留字段兼容）；`tuiAttachCommand` 必须为空（不允许接管）；`hookEnvName` 可空 | `pty cli command is required` / `tui attach command is not allowed for pty cli mode` |
| `ptyCliCommand` 语法 | 同命令模板数组规则；占位符仅 `{{cwd}}`；禁 shell 元字符与解释器 `-c` 组合 | `invalid pty cli command` / `invalid placeholder in pty cli command` / `command contains shell metacharacters` / `shell interpreter invocation is not allowed` |
| `hookEnvName` | 可空；非空须匹配 `^[A-Z][A-Z0-9_]{0,63}$`，且不得为 `ZAG_HOOK_TOKEN`、`ZAG_HOOK_ENDPOINT` 或命中 `SECRET_ENV_KEYS`；仅 PTY_CLI 允许非空 | `invalid hook env name` / `hook env name is only allowed for pty cli mode` |
| 键与形态变更 | `harnessKey` 不可变（工作负载既有）；`protocolMode` 可修改但只影响之后新建会话；已有会话保留创建时快照；修改后触发注册表刷新 | `harness key is immutable` |

#### 3.1.2 `contracts/admin-cloud-workload.graphql`

`CloudWorkload`（`workloadKind=HARNESS` 行）新增运行形态与启动字段（**不含** `tuiAttachCommand`，见 3.1 存储分工）：

```graphql
type CloudWorkload {
  # ... 既有字段不变
  protocolMode: HarnessProtocolMode!       # HARNESS 缺省 ACP；STANDARD 恒 ACP（语义无关）
  ptyCliCommand: [String!]!                # 缺省 []；PTY_CLI 形态必填；ACP 恒 []
  hookEnvName: String                      # 缺省 null；仅 PTY_CLI 形态可有值
}

input CreateCloudWorkloadInput {
  # ... 既有字段
  protocolMode: HarnessProtocolMode        # 缺省 ACP；isPreset 内置工作负载恒 ACP
  ptyCliCommand: [String!]
  hookEnvName: String
}

input UpdateCloudWorkloadInput {
  # ... 既有字段（protocolMode 仅自定义 harness 可改，只影响后续新建会话；harnessKey 仍不可改）
  protocolMode: HarnessProtocolMode
  ptyCliCommand: [String!]
  hookEnvName: String
}
```

- 既有校验修订：`workloadKind=HARNESS` 在 `protocolMode=ACP` 时 `acpCommand` 必填；在 `protocolMode=PTY_CLI` 时 `ptyCliCommand` 必填，`acpCommand` 不再必填（可为空）；`STANDARD` 传入 Harness 运行字段仍报 `harness config is only allowed for harness workload`；`isPreset=true` 内置工作负载禁止 `protocolMode=PTY_CLI`（`preset harness protocol mode is immutable`）与既有 `workloadKind/harnessKey/acpCommand/acpArgs/probeCommand` 不可变保护。
- **保留内置 ACP key 的接管配置**：`claude_code` / `codex` / `github_copilot` / `gemini_cli` / `mimo_code` 由 `agent-gear` `AcpDetector` 静态探测与启动（无 `cloudworkloads` 行），其 `tuiAttachCommand` 存 `harnessconfigs`（3.1.1）；`HarnessConfig` 常量列表补充 5 个 key 的只读展示元数据（`displayName`、`protocolMode=ACP`、`source=BUILTIN`、`ptyCliCommand=[]`、`hookEnvName=null`），`upsertHarnessConfig` 可更新其 `tuiAttachCommand`/`compactCommand`。
- **写路径与聚合**：`HarnessConfig` 读模型 = `cloudworkloads` 定义行（`protocolMode/ptyCliCommand/hookEnvName/displayName/source`）+ `harnessconfigs`（`compactCommand/tuiAttachCommand`）；`upsertHarnessConfig(..., runtime)` 先按合并后形态与命令规则校验全部字段，通过后分别写 `harnessconfigs`（`tuiAttachCommand`/`compactCommand`）与 `cloudworkloads`（仅自定义 harness 的 `protocolMode/ptyCliCommand/hookEnvName`，复用 `CloudWorkloadService`）；单字段失败按补偿保持最终一致，不产生半更新可见。
- **运行期注册刷新**：工作负载/配置变更后：
  1. 云容器沿用既有 `POST /internal/harness-specs/refresh`（cloud-controller 从 `cloudworkloads` + `harnessconfigs` 合并装配并 `harness:specs` 全量推送已安装 key）；
  2. 本地控制器（`type=local` / `github` 等非云控制器）新增 `agent-api → controller-api` 的 `session:command` `harness:specs:sync`（载荷 `{ requestId, controllerId, specs }`，由 `controller-api` 向该控制器默认命名空间 emit `harness:specs`，agent-gear 回 `harness:specs:result` 写结果键 `harness:specs:{requestId}` EX 60）；触发点：控制器 `register`/上线、`harnessconfigs` 或 harness 定义保存/删除、手动刷新（`refreshAcpCapabilities` 前的目录同步）；`agent-api` 装配 **`cloudworkloads(workloadKind='harness')` 全部行**（内置 3 预设 + 全部自定义 harness 工作负载；**不含 5 个保留内置 ACP key**——它们无工作负载行，探测/启动由 agent-gear `AcpDetector` 静态内置、`tuiAttachCommand` 由 `agent-api` 直读 `harnessconfigs` 写入令牌 claims），不按租户过滤（租户可见性在目录读取与 `createSession` 裁决），使同一本地控制器可服务多租户。
  3. 云容器不通过 controller-api 标准连接接收 `harness:specs`（避免与 `/worker` 通道冲突；仅 `/worker` 通道下发已安装 key 集合并保持全量替换语义）。
  4. **能力缓存失效（保存后立即可见）**：`controller-api` 是 Redis `acp:capability:{controllerId}` 缓存（TTL 3600s）的唯一写方；Harness 配置/定义保存或删除、`refreshAcpCapabilities` 手动刷新、`/internal/harness-registry/refresh`（agent-api → cloud-controller）与云容器 `/internal/harness-specs/refresh` 完成后，`agent-api` 向受影响在线控制器发送 `session:command` `acp:capability:invalidate { requestId, controllerId }` → `controller-api` 校验控制器归属/在线后 `DEL acp:capability:{controllerId}`（幂等）；此外本地 `harness:specs:sync` 成功后 `controller-api` 立即清该控制器缓存、云容器 `/worker` `harness:specs:result success` 回调链同样触发失效，确保管理后台保存后新建会话选择器无需等待 1 小时缓存即可见新登记的 `PTY_CLI`/新配置 `tuiAttachCommand`。

### 3.2 `contracts/agent-session.graphql` 增量

```graphql
# 与 admin-harness.graphql 同语义（agent-api 独立 schema 定义一次）
enum HarnessProtocolMode {
  ACP
  PTY_CLI
}

type Session {
  # ... 既有字段
  # 会话创建时从 Harness 定义快照的运行形态；存量/缺省归一 ACP；HOSTED_TOOL_LOOP 恒 ACP（字段无语义）
  protocolMode: HarnessProtocolMode!
  # 轨道 A 接管互斥标记（唯一权威锁标记；接管进行中为 true）
  terminalTakeoverActive: Boolean!
  # 派生只读：当前会话是否可发起原生 TUI 接管
  # = runtimeKind==='ACP_CONTROLLER' && protocolMode==='ACP' && status==='idling' && 未接管
  #   && !readOnlyReason && 控制器在线 && Controller.ptyAvailable && Controller.ptyFeatures.tuiAttach
  #   && Harness 配置非空 tuiAttachCommand（harnessconfigs 覆盖，任意内置/保留/自定义 ACP key 均可配置）
  #   && （模板不含 {{acpSessionId}} 或 Session.externalSessionId 非空且安全形态校验通过）
  #   （不落库；不满足任一条件即 false）
  tuiAttachAvailable: Boolean!
  # 以下为 PTY_CLI 状态灯派生读：由 controller-api 随 Session.status 同一写入入口持久化维护，
  # agent-api 只读投影；既有 ACP 会话恒 false / null；SSE status 同步透传 requiresAction 与 cliAttention
  cliAttentionActive: Boolean!
  cliAttentionMessage: String
}

type SessionTerminalTakeoverPayload {
  session: Session!
  ptyToken: SessionPtyToken!
}

type EndSessionTerminalTakeoverPayload {
  success: Boolean!
  session: Session!
  # 是否成功恢复 ACP 运行时（会话已 ended/只读清理场景为 false；恢复失败为 false 并带 error；
  # TUI 清理超时未确认退出时不恢复 ACP，返回 false + error=TAKEOVER_CLEANUP_TIMEOUT）
  resumed: Boolean!
  error: String
}

type Mutation {
  # ... 既有 mutation
  # 轨道 A：前置校验 → 加锁 → 挂起 ACP 子进程 → 签发 TUI_ATTACH 一次性 PTY 令牌（含已解析 argv claims）
  beginSessionTerminalTakeover(sessionId: ID!): SessionTerminalTakeoverPayload!
  # 轨道 A：发送 pty:close 并等待 TUI 进程组退出确认后再释放锁并按 acp:resume 恢复；幂等
  endSessionTerminalTakeover(sessionId: ID!): EndSessionTerminalTakeoverPayload!
}

# 既有能力探测条目扩展（AcpCapability.type/available/version/checkedAt 不变）
type AcpCapability {
  # ... 既有字段
  # 新增：Harness 运行形态（内置/保留内置 ACP key 恒 ACP；PTY_CLI harness 工作负载为 PTY_CLI）
  protocolMode: HarnessProtocolMode!
  # 新增：展示名（缺省回退 type）
  displayName: String!
  # 新增：该控制器上是否支持原生 TUI 接管（协议形态 ACP + 模板非空 + 控制器 ptyFeatures.tuiAttach）
  tuiAttachAvailable: Boolean!
}

enum TodoType {
  # 既有模型已有但契约漏列的历史值（本次补齐，避免与 TodoItem 模型枚举漂移）
  workflow_intervention
  permission_request
  elicitation_request
  harness_login_request
  # 新增：终端 CLI 会话进入 needs_attention 生成的待办
  cli_attention_request
}

# 新增强类型子字段（与 elicitationData / harnessLoginData 同模式；不改既有 data: PermissionRequestData）
type CliAttentionRequestData {
  sessionId: ID!
  # 会话内关注周期序号（controller-api 生成/校验，幂等去重用）
  attentionSeq: Int!
  # 摘要文案（控制字符剥离，≤500 字符；仅展示，不进入消息流）
  message: String!
}

type TodoItem {
  # ... 既有字段（data: PermissionRequestData 保持原强类型不变）
  # 新增：type=cli_attention_request 时存在；其余类型为 null
  cliAttentionData: CliAttentionRequestData
}
```

- **`TodoItem` 兼容性**：不修改既有 `data: PermissionRequestData` 类型（避免破坏前端既有查询与 L1 Codegen）；`cliAttentionData` 为独立可空强类型字段，仿照 `elicitationData`/`harnessLoginData` 模式新增；Mongoose 子文档、索引、resolver 空对象归一化与 `TodoType` 补齐见 §4.1.4。
- **`AcpCapability` 发现与探测**：`acpCapabilities(controllerId)` / `refreshAcpCapabilities(controllerId)` 返回的条目新增 `protocolMode`/`displayName`/`tuiAttachAvailable`；动态条目（含 `PTY_CLI` Harness）以 `acp:check` 探测结果为基础，**agent-api 按当前请求租户 `visibleFilter` 过滤存在工作负载行的条目**（隐藏 Harness 不可见；5 个保留内置 ACP key 无工作负载行恒可见）；静态内置 5 个 ACP key（`github_copilot`/`claude_code`/`gemini_cli`/`codex`/`mimo_code`）与内置 3 个（`opencode`/`kimi_code`/`deepseek_harness`）均返回 `protocolMode=ACP` 与 `tuiAttachAvailable`（由 `harnessconfigs.tuiAttachCommand` + `Controller.ptyFeatures.tuiAttach` 派生）。`PTY_CLI` 条目可用性由控制器执行无 shell 探测（见 §3.3.2）。

#### 3.2.1 `SessionPtyToken` 与 PTY 令牌增量

```graphql
enum SessionPtyLaunchMode {
  # 既有：登录 Shell 交互终端（SHELL）
  SHELL
  # 轨道 A：受控 TUI 接管进程（仅 terminalTakeoverActive=true 的 ACP 会话可签发）
  TUI_ATTACH
  # 轨道 B：PTY_CLI 会话受控 CLI 进程（session.protocolMode=PTY_CLI；附着到会话级 activePtyId）
  PTY_CLI
}

type SessionPtyToken {
  token: String!
  endpoint: String!
  ptyId: String!
  sessionId: ID!
  controllerId: ID!
  cwd: String!
  expiresAt: String!
  # 新增（additive）：令牌绑定启动模式；前端据此选择面板交互行为
  launchMode: SessionPtyLaunchMode!
  # 新增（additive）：是否附着到已有会话级 PTY（PTY_CLI 重连为 true；SHELL/TUI_ATTACH 为 false）
  attach: Boolean!
}
```

- **令牌 claims（Redis 内部，不下发给浏览器）**：`{ userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId, launchMode, takeoverPtyId?, resourceScopeId?, command?: string[] }`；`command` 仅在 `launchMode='TUI_ATTACH'` 时由 agent-api 写入（已解析并复核的 `tuiAttachCommand` argv），`SHELL`/`PTY_CLI` 恒缺省；GraphQL `SessionPtyToken`/`SessionPtyToken` 类型**不暴露 `command`**；controller-api 消费令牌后仅向 agent-gear `pty:open` 透传 `command`，浏览器无法读取或篡改（见 §3.3.5）。
- `createSessionPtyToken(sessionId)` 语义分支：
  - `protocolMode=ACP` 且 `terminalTakeoverActive=false` → 既有 `SHELL`（行为不变）；
  - `protocolMode=ACP` 且 `terminalTakeoverActive=true` → 拒绝（`SESSION_TAKEOVER_ACTIVE` / 文案 `session takeover is active`），TUI 令牌只能由 `beginSessionTerminalTakeover` 签发；
  - `protocolMode=PTY_CLI` → 签发 `PTY_CLI` 令牌，`ptyId = Session.activePtyId`（须已由 `cli:start` 分配；未就绪返回 `CLI_SESSION_NOT_RUNNING` / `cli session is not running`），`attach=true`；未登录/只读/归属校验同既有 `createSessionPtyToken`；可重复申请新令牌（旧令牌仍受 TTL/一次性约束），支持刷新/重开页面附着；同一 `activePtyId` 的并发附着遵循单活跃连接「最新赢家」语义（见 §3.3.5 / §5.3.2）。
  - 只读六场景与全局只读拦截与既有 `createSessionPtyToken` 一致（逐字 `session is ended`）；`WORKGROUP_MEMBER_FAILED` 照旧拒绝。

#### 3.2.2 `contracts/notification.graphql` 与 `contracts/notification-webhook.md` 增量

```graphql
enum NotificationCategory {
  # ... 既有 10 类（含 AUTOMATION_FAILED）
  # 新增第 11 类：终端 CLI 会话需要关注（对应 TodoType.cli_attention_request）
  CLI_ATTENTION_REQUEST
}
```

- `NotificationPreferences.categories` 恒返回 **11 类**（新增类别默认 `enabled=true`）；存量用户文档缺少类别记录时读侧归一为默认开启；**写侧校验维持既有严格全量覆盖语义**：`updateNotificationPreferences.input.categories` 必须恰好覆盖全部 11 类且不重复（服务端文案 `categories must cover all 11 notification categories without duplicates`；旧前端需随 L1 Codegen 更新，服务端不做静默放宽，避免老客户端缓存旧列表误将新类别关掉）；旧版跨版本滚动窗口内读侧对缺失类别默认开启。
- `contracts/notification-webhook.md` 同步纳入增量：`X-ZAG-Event` 仍 5 类事件（新类别走既有 `todo.created`）；请求体 `category` 取值由 10 值扩为 **11 值**（新增 `CLI_ATTENTION_REQUEST`）；`CATEGORY_TITLES.CLI_ATTENTION_REQUEST = '终端 CLI 需要关注'`；`summary` 仍 ≤200 字符（由 `cliAttentionMessage` 控制字符剥离后截断 ≤200，**不含终端原文/击键**）；`deepLink` 新增规范 `/sessions/<sessionId>`（直达会话终端）；`data` 仅引用 id `{ sessionId, todoId }`（沿用最小化红线）。
- 通知层时效窗口与交互级别（`services/notification/types.ts`）：`INTERACTION_WINDOWS_MS.CLI_ATTENTION_REQUEST = 5 * 60 * 1000`（与既有需人工介入类别一致；仅通知投递窗口，不是待办生命周期）；`CLI_ATTENTION_REQUEST` **纳入 `INTERACTIVE_CATEGORIES`**（Web Push `urgency: high`），因为其语义为需要人工处理；`TODO_TYPE_TO_CATEGORY` 追加 `cli_attention_request: 'CLI_ATTENTION_REQUEST'`；`CATEGORY_TITLES` 补齐标题；`NotificationCategory` 模型/契约/Webhook 三处逐字一致。

#### 3.2.3 `contracts/agent-controller.graphql` 增量

```graphql
type ControllerPtyFeatures {
  # 受控 TUI 接管执行能力（register.ptyFeatures.tuiAttach；旧版/缺省 false）
  tuiAttach: Boolean!
  # 通用 PTY CLI 托管 + 本地 Hook 执行能力（register.ptyFeatures.ptyCliHook；旧版/缺省 false）
  ptyCliHook: Boolean!
}

type Controller {
  # ... 既有字段
  ptyAvailable: Boolean!
  ptyFeatures: ControllerPtyFeatures!
}
```

### 3.3 控制器协议与事件增量

#### 3.3.1 `contracts/agent-controller-websocket.md`（`register` 能力）

`register` payload 新增可选字段（不可信载荷白名单归一化，布尔严格 `=== true`，旧版缺失/非法一律 `{ tuiAttach: false, ptyCliHook: false }`，写入 `controllers.ptyFeatures`）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `ptyFeatures` | `{ tuiAttach: boolean, ptyCliHook: boolean }` | 否 | 控制器交互式 PTY 高级能力；`tuiAttach` 依赖 `ptyAvailable` 为 true，`ptyCliHook` 依赖 `ptyAvailable` 为 true；任一为 false 时平台按不支持降级 |

`Controller.ptyAvailable` 既有口径不变；`Session.tuiAttachAvailable` 与 PTY_CLI 会话创建/启动同时门控 `ptyAvailable === true && ptyFeatures 对应项 === true`。

#### 3.3.2 动态 Harness 规格下发、本地/云发现与探测（`cloud-controller-websocket.md` / `agent-controller-websocket.md` / `agent-session-websocket.md`）

**规格元素扩展**（`harness:specs.specs[]`、`ZAG_HARNESS_SPECS`、agent-gear `HarnessSpec` 同 schema；向前兼容，旧字段不变）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` / `displayName` / `command` / `args` / `probeCommand` | 既有 | `protocolMode=PTY_CLI` 时 `command/args` 可为空串/`[]`，启动命令由 `ptyCliCommand` 携带 |
| `protocolMode` | `"ACP" \| "PTY_CLI"` | 缺省按 `ACP` 归一；未知值整项校验失败（按既有 `invalid harness spec` 跳过该 key 并 warn，不阻断其他 key） |
| `tuiAttachCommand` | `string[]` | 由 `harnessconfigs.tuiAttachCommand` 合并（任意 ACP 形态 key 可非空）；PTY_CLI 必须为空 |
| `ptyCliCommand` | `string[]` | 来自 `cloudworkloads.ptyCliCommand`；PTY_CLI 必填，ACP 必须为空 |
| `hookEnvName` | `string \| null` | 来自 `cloudworkloads.hookEnvName`；仅 PTY_CLI 允许非空 |

**规格装配与双通道分发（本地控制器与云容器全覆盖）**：

| 控制器形态 | 通道 | 装配范围 | 触发点 |
|---|---|---|---|
| 本地 / 非云控制器（`type=local` / `github` 等） | `agent-api` `session:command` `harness:specs:sync { controllerId, specs }` → `controller-api` 在默认命名空间 emit `harness:specs { requestId, harnessTypes, specs }` → agent-gear `harness:specs:result`；`controller-api` 写结果键 `harness:specs:{requestId}` EX 60，成功后在结果处理中 `DEL acp:capability:{controllerId}` | **全部 `cloudworkloads(workloadKind='harness')` 行**（内置 3 预设 + 自定义 harness 工作负载；**不含 5 个保留内置 ACP key**——其探测/启动由 `AcpDetector` 静态内置，`tuiAttachCommand` 由 agent-api 直读 `harnessconfigs` 写入令牌 claims，不进动态注册表）；不按租户过滤，租户可见性由 agent-api 目录/创建裁决 | 控制器 `register` 上线后、`harnessconfigs`/harness 定义保存或删除后、`refreshAcpCapabilities` 前目录同步、重连对账；每次成功/变更同步失效 `acp:capability:{controllerId}` 缓存 |
| 云容器（`/worker` 连接） | 既有 `cloud-controller` → `/worker` `harness:specs` 全量替换（`ZAG_HARNESS_SPECS` 仍为引导快照） | 该容器 `cloudcontainers.harnessTypes` 已安装 key 集合（从 `cloudworkloads` + `harnessconfigs` 合并装配） | 既有 register / 补装 / `/internal/harness-specs/refresh` 不变 |

- 云容器不通过 controller-api 标准连接接收 `harness:specs`（避免与 `/worker` 通道互相覆盖）；`harness:specs:sync` 仅发往 `type !== 'cloud'` 的在线控制器；`controller-api` 校验目标控制器归属/在线后定向 emit，超时/失败仅告警不阻断（下次 register/刷新收敛）。**能力缓存失效**：本地 `harness:specs` 应用成功（`harness:specs:result`）后 controller-api 清除 `acp:capability:{controllerId}`；云容器 `/worker` `harness:specs:result success` 完成后由 cloud-controller 回调链路触发 `agent-api` 发 `session:command` `acp:capability:invalidate { requestId, controllerId }`（controller-api 校验归属后 `DEL` 缓存）；Harness 配置/定义保存删除时对所有受影响在线控制器发送同一失效命令——保证管理后台保存后新建会话选择器立即反映新增/变更的 `PTY_CLI` Harness 与 `tuiAttachCommand`。
- 装配函数（`agent-api` 与 `cloud-controller` 共享同一契约口径）：合并 `cloudworkloads`（`protocolMode/ptyCliCommand/hookEnvName/acpCommand/acpArgs/probeCommand/displayName`）与 `harnessconfigs`（`tuiAttachCommand`），按 key 组装 specs；缺失/非法字段项跳过该 key 并 warn，不阻断其他项；`harnessTypes` 与 `specs[].key` 集合一一对应。
- **命令与探测规则（`packages/agent-controller` `specs.ts` / `detector.ts`）**：
  - `normalizeSpec`：`protocolMode=ACP` 时 `command` 必填；`protocolMode=PTY_CLI` 时 `ptyCliCommand` 必填（1~20 项）、`command/args` 允许空、`tuiAttachCommand` 必须为空；三类命令模板共用长度/占位符/元字符/解释器校验口径（见 §3.1.1）；
  - **`normalizeHarnessSpecs` / `harness:specs` 逐项容错契约修订**：顶层非数组/结构非法整包拒绝（`invalid harness:specs payload`，保持既有）；`normalizeHarnessSpecs` 由「任一项非法整包返回 `null`」修订为返回 `{ specs, skipped: [{ key, reason }] }`，数组内**单项非法/未知字段值跳过该项并 `warn`**，剩余合法项仍原子替换注册表并回 `harness:specs:result { applied:true, count }`（count=合法项数，可附 skipped 摘要）；全量无合法项时以空表替换（等价清空并 warn）；`parseHarnessSpecsEnv`/`ZAG_HARNESS_SPECS` 引导快照保持「任一项非法整体回退 `[]`」不阻断启动（与运行时事件通道区分）；不得因 5 个保留内置 key 无定义而报错（它们本就不进入动态 specs，由 `AcpDetector` 静态映射提供）；
  - `AcpDetector.detectDynamic`：ACP 动态项沿用 `probeCommand ?? command -v <command>`（管理员受信探测命令）；**PTY_CLI 项禁止 `command -v` 拼接**：若配置了 `probeCommand` 沿用既有受信探测（timeout 5s）；未配置时由 agent-gear 以**纯 Node 无 shell 可执行文件解析**探测 `ptyCliCommand[0]`：若首项含路径分隔符（`/` 或反斜杠 `\`）则直接 `stat.isFile() && fs.access(file, X_OK)`；否则按 `process.env.PATH.split(path.delimiter)` 逐目录拼接候选（Windows 结合 `PATHEXT` 逐扩展名探测）并做 `stat.isFile() + fs.access(X_OK)`；全程不经过 shell、不执行 CLI 参数、不做字符串拼接；命中即 `available=true`、`version='unknown'`，未命中 `available=false`；探测失败记录 key/耗时/超时可观测字段，不记录命令全文；
  - `DynamicHarnessRegistry` 过滤内置 5 个静态 key 仍不变（内置优先），动态项（含 PTY_CLI）进入 `acp:check` 结果；`agent-api` 组装 `AcpCapability`：`type=key`、`available/version` 取探测结果、`protocolMode/displayName` 取合并定义、`tuiAttachAvailable` 取 `Controller.ptyFeatures.tuiAttach && protocolMode==='ACP' && tuiAttachCommand非空 && externalSessionId 可用条件由会话侧判定`；
  - `acpCapabilities` / `refreshAcpCapabilities` **按当前请求租户可见性过滤**动态条目（`cloudWorkloadReader.findHarnessWorkload(key, tenantId)` 对存在工作负载行的条目不可见即剔除；5 个保留内置 ACP key 无工作负载行恒可见）；返回条目含 `protocolMode`/`displayName`/`tuiAttachAvailable`；`PTY_CLI` 动态条目与内置项同口径返回（`available` 取探测结果，前端可展示不可用原因）；创建会话仍服务端复核可见性与可用性。
- **`createSession` 本地/云双路径准入（轨道 B）**：
  1. 解析 `harnessKey` 对应可见 Harness 定义（`visibleFilter(tenantId)`；隐藏或不存在 → `unsupported harness type: <key>` 或 `harness is not available: <key>`）；
  2. 控制器在线且属于当前用户可见控制器；`protocolMode=PTY_CLI` 时额外要求 `Controller.ptyAvailable === true && Controller.ptyFeatures.ptyCliHook === true`（否则 `pty cli hook is not supported by controller` / `pty is not available on controller`）；
  3. 云容器路径沿用 `cloudhosts.harnessKeys ∪ cloudcontainers.harnessTypes` 白名单校验（PTY_CLI Harness 须已安装/已选入容器方可创建）；本地控制器无云容器白名单，直接以租户可见 Harness 定义 + 工作目录 + 权限校验；
  4. 会话创建时快照 `Session.protocolMode`；ACP 与 PTY_CLI 同一归属/只读/启动失败清理口径。
- 版本门禁沿用 `MIN_HARNESS_SPECS_WORKER_VERSION`（云容器 `/worker` 旧 worker 忽略未知字段，`cli:start` 仅发往 `ptyFeatures.ptyCliHook=true` 的新控制器）；本地控制器经 `ptyFeatures` 能力位天然门控旧版。

#### 3.3.3 `contracts/agent-session-websocket.md`（会话命令与事件）

新增/扩展事件总览：

| 方向 | 事件 | 载荷 | 说明 |
|---|---|---|---|
| Server → Controller | `acp:suspend` | `{ requestId, sessionId }` | 轨道 A 专用：优雅终止该会话 ACP 子进程但**不结束会话** |
| Controller → Server | `acp:suspend:result` | `{ requestId, sessionId, success, error? }` | 回执；同时写结果键 `acp:suspend:{requestId}`（JSON，`EX 60`） |
| Server → Controller | `cli:start` | `{ requestId, sessionId, cwd, command: string[], hookEnvName?: string \| null, resourceScopeId?, cols?, rows? }` | 轨道 B：在会话级持久 PTY 中启动受控 CLI；`command` 为 agent-api 按 Harness 定义替换占位符后的 argv；`cwd` 由服务端锁定为 `worktreePath ?? cwd` |
| Controller → Server | `cli:start:result` | `{ requestId, sessionId, success, ptyId?, cwd?, error? }` | 回执；结果键 `cli:start:{requestId}`（`EX 60`）；`ptyId` 采用 `{sessionId}:{uuid}` 格式 |
| Server → Controller | `cli:stop` | `{ sessionId, ackRequired? }` | 轨道 B：终止会话级 PTY 进程组并失效 Hook 令牌 |
| Controller → Server | `cli:stopped` | `{ sessionId, reason?, exitCode?, signal?, killed? }` | 停止回执 |
| Controller → Server | `cli:hook:status` | `{ sessionId, ptyId, status: 'running' \| 'idle' \| 'needs_attention', message?: string \| null, seq: number, observedAt?: string }` | agent-gear Hook 接收器上报；`seq` 为会话内单调递增序号（agent-gear 分配） |
| Server → Controller | `acp:resume` | 既有（无变更） | 接管结束后按既有链路恢复；载荷复用 `externalSessionId`/`cwd`/`mcpEndpoint`/`additionalDirectories`/`modelId`/`modeId`/`providersSync`/`resourceScopeId`/`context` |
| Controller → Server | `session:takeover`（经 `session:takeover` Redis 频道） | `{ sessionId, ptyId, launchMode: 'TUI_ATTACH', event: 'pty_started' \| 'pty_exit' \| 'pty_error', exitCode?, signal?, reason?, code?, message?, at }` | controller-api 向 agent-api 发布的接管生命周期事件（见 §3.3.4） |

**`acp:suspend` 语义**（与 `acp:stop` 严格区分）：

1. 仅用于轨道 A 接管准备：关闭 ACP bridge 的 stdio 连接与 SDK 资源，**不调用 `session/close`**（保留 CLI 侧可恢复会话状态）、不发送任何 ACP 会话终止通知、**不发送 `acp:stopped`**、不更新 `Session.status`、不吊销 MCP endpoint、不写 `ended`；
2. 先尝试 `connection.cancel()`（仅当存在未完成 prompt；理论上前置状态为 `idling`，无在途 prompt），随后对子进程发送 SIGTERM，5s 存活探测后 SIGKILL，复用进程组清理（Windows `taskkill /PID <pid> /T /F`），并从进程注册表与 bridge 映射中移除；确保进程完整退出后回复 `acp:suspend:result { success: true }`；
3. bridge 未命中（进程可能已自行退出/不存在）时仍视为 `success: true`（幂等），保证接管可继续；
4. 失败（子进程无法在约定时限内退出）回复 `success:false` 并附脱敏 `error`；agent-api 回滚接管锁并返回错误，不启动 TUI、不签发令牌；
5. `acp:reconcile` 语义：被挂起会话仍保留在 `activeSessionIds`（会话活跃但无 ACP 进程），不会被当作待杀进程；重连/重启后若存在残留 ACP bridge，由既有 reconcile 清理，接管状态由 agent-api 扫描兜底释放。

**`cli:start` / `cli:stop` 语义**：

- `cli:start` 仅发往在线且 `ptyAvailable && ptyFeatures.ptyCliHook` 的控制器；agent-gear 再次校验 argv（与 Harness 校验同规则）、`cwd` 存在且为目录、协议形态（`cli:start` 仅用于 PTY_CLI）、资源进程域双重门控（仅 `ResourceScope.status=ACTIVE && session.controllerId=scope.controllerId` 时入域，否则按普通 PTY；域内进程随域释放自然清理）；以 `node-pty.spawn(file, args, { cwd, env, cols, rows })` 启动（无 shell、无字符串拼接）；`cols` 默认 120、`rows` 默认 30（钳制同 `clampPtySize`）；`env` 剔除 `SECRET_ENV_KEYS`，设 `TERM=xterm-256color`，注入 `ZAG_HOOK_ENDPOINT`、`ZAG_HOOK_TOKEN` 与可选 `hookEnvName` 别名（若 `hookEnvName` 非空且不等于 `ZAG_HOOK_ENDPOINT`/`ZAG_HOOK_TOKEN`，同时以该名注入同一 endpoint）；启动本地 Hook 会话绑定（随机 256-bit token，仅存 agent-gear 内存，不落库/不出控制器）。
- 进程为**会话级持久 PTY**：`cli:start` 成功即分配 `ptyId` 并在 `cli:start:result` 返回；不依赖浏览器 `/pty` 连接存活；同一会话重复 `cli:start` 幂等（已运行返回既有 `ptyId` 与 `success:true`；会话状态为 connecting 时并发请求返回 `in progress` 或复用同一启动结果，避免双进程）。**并发配额口径**：`PTY_CLI` 与 `SHELL` / `TUI_ATTACH` 共用既有单控制器并发上限 8（`PTY_MAX_PER_CONTROLLER`），单会话 `SHELL` ≤2、`TUI_ATTACH` ≤1、`PTY_CLI` 恒 ≤1（会话级）；`PTY_CLI` 进程虽不按空闲回收，但持续占用 1 个控制器配额，达到控制器上限时 `cli:start` 返回 `PTY_LIMIT_CONTROLLER`（创建/恢复会话按启动失败清理并提示「控制器终端并发已达上限」，不静默降级或排队）；平台提供 `Controller.ptyUsage` 只读派生（可选，`{ total, shell, takeover, cli }`）或沿用既有能力展示提示，管理员通过关闭会话释放配额。
- `cli:stop`：终止进程组（SIGTERM→5s→SIGKILL / Windows 进程树兜底）、删除 Hook 会话与令牌、清理 `ptyId` 绑定、回 `cli:stopped`；幂等（进程已退出同样返回 `killed:false`）。会话关闭/删除/控制器离线回收与 `cli:stopped` 均触发会话收敛 `ended`（原因分类：`user_close` / `cli_exit` / `controller_disconnected` / `session_ended`）。
- `pty:exit` / `pty:started` 对会话级 PTY 的上报：`pty:started` 可仅回执给当前附着浏览器连接；`pty:exit` 必须无条件上报 controller-api（即使无浏览器连接），用于更新 `Session.status=ended`、发布 `session:status` 与释放 Hook 会话。

**`cli:hook:status` 入站校验与状态映射（controller-api，唯一写方）**：

| 校验项 | 规则 | 失败处理 |
|---|---|---|
| 控制器归属 | 事件来自的 socket 必须是 `session.controllerId` 对应在线控制器 | 丢弃 + `warn`（不改变任何状态） |
| 会话与形态 | `Session.protocolMode === 'PTY_CLI'` 且会话未结束；`session.activePtyId === payload.ptyId` | 丢弃 + `warn` |
| 能力 | 该控制器 `ptyAvailable && ptyFeatures.ptyCliHook` 为 true | 丢弃 + `warn` |
| 序号 | `seq` 为整数且 `seq > session.cliAttentionSeq`（controller-api Session 镜像同字段）；同态重复与乱序幂等忽略；`seq` 每次状态边沿由 agent-gear 递增 | 丢弃旧 `seq`（debug 日志） |
| 状态值 | 仅枚举三值；`message` 非字符串或长度 >500 时截断或丢弃该字段（不拒绝状态本身）；控制字符剥离 | 非法值丢弃 + `warn` |
| 状态迁移合法性 | `connecting` 仅接受 `idle`（可由 `cli:start:result` 直接收敛）；`running` / `idling` 之间任意切换；任一非终态可转 `needs_attention` 语义；`ended` 不接受任何 hook | 非法迁移忽略 |

映射规则（**controller-api 在 `Session.status` 同一写入入口以 CAS 原子更新 `status` + `statusSeq` + `cliAttentionActive`/`cliAttentionSeq`/`cliAttentionMessage` + `activePtyId` 并发布 `session:status`**；agent-api 只读投影与消费）：

| Hook 上报 | Session.status 目标 | `session:status` 附加字段 | 边沿效果 |
|---|---|---|---|
| `running` | `running` | `requiresAction: false`、`protocolMode: 'PTY_CLI'`、`cliAttention: null`；若从非 `running` 转入则作为 `idle → running` 边沿（`promptStarted: true`）；若此前 `cliAttentionActive=true` 则 `cliAttentionEdge: 'left'` | controller-api 原子置 `cliAttentionActive=false`、清 `cliAttentionMessage`；agent-api 订阅者收敛关注待办 |
| `idle` | `idling` | `promptCompleted: true`（仅当由 `running` 或 `needs_attention(running)` 转入 `idling` 边沿）、`requiresAction: false`、`protocolMode: 'PTY_CLI'`、`cliAttention: null`；若此前 `cliAttentionActive=true` 则 `cliAttentionEdge: 'left'` | 一轮完成；controller-api 清关注字段；agent-api 收敛关注待办；既有队列派发器对 PTY_CLI 会话不派发（输入走终端） |
| `needs_attention` | 保持/置为 `running` | `requiresAction: true`、`protocolMode: 'PTY_CLI'`、`cliAttention: { seq, message }`、`cliAttentionEdge: 'entered'`（仅 `cliAttentionActive false→true` 首次进入时带；同态重复不带） | controller-api 原子置 `cliAttentionActive=true`、`cliAttentionSeq=seq`、`cliAttentionMessage=message`；首次进入控件由 agent-api 订阅者创建 `CliAttentionRequestData` 待办 → `todo.created` → 离席通知；同一关注周期重复上报不创建新待办 |

- `session:status` 信封新增可选字段（additive，旧消费者忽略）：`protocolMode?: 'PTY_CLI'`、`cliAttention?: { seq: number; message: string | null } | null`、`cliAttentionEdge?: 'entered' | 'left'`、`promptStarted?: boolean`。
- `cliAttentionEdge` 的判定与持久化字段由 **controller-api** 在 CAS 更新时基于更新前的 `cliAttentionActive` 原子计算并随事件透传（不依赖 agent-api 回写）；agent-api 订阅者只根据 `cliAttentionEdge` 幂等创建/收敛待办（`resolution: 'accepted'`，CAS `resolution:null` 仅实际迁移者推送/唤醒），不直接写 `Session.cliAttention*`；`Session.cliAttentionActive`/`cliAttentionMessage` GraphQL 字段由 agent-api 只读投影。

#### 3.3.4 `session:takeover` 频道（controller-api → agent-api）

| 字段 | 类型 | 说明 |
|---|---|---|
| `sessionId` | string | 会话 ID |
| `ptyId` | string | 绑定 PTY（`{sessionId}:{uuid}`） |
| `launchMode` | `'TUI_ATTACH'` | 本事件仅针对轨道 A 接管 PTY |
| `event` | `'pty_started' \| 'pty_exit' \| 'pty_error'` | 生命周期事件 |
| `exitCode` / `signal` / `reason` | 可空 | 同 `/pty` 退出语义；浏览器断开触发 `pty:close` 后 agent-gear 以 `reason: 'client_disconnected'` 上报 `pty_exit` |
| `code` / `message` | 可空 | `pty:error` 错误码与消息（白名单脱敏） |
| `at` | ISO string | 事件时间 |

- controller-api 在 `pty:started` / `pty:exit` / `pty:error` 且令牌 claims `launchMode='TUI_ATTACH'` 时发布；`PTY_CLI` 的启动/退出走 `cli:start:result` / `pty:exit` + `cli:stopped` 并写 Session，不发 `session:takeover`。
- agent-api 订阅该频道（失败重试兜底），按 `sessionId + ptyId` 匹配当前接管租约后处理：`pty_exit`/`pty_error` 自动释放接管并触发恢复（见 §5.1）；`pty_started` 更新接管租约中的 PTY 就绪标记（用于缩短“令牌已签发未连接”判定）。

#### 3.3.5 `contracts/pty-websocket.md` 增量

**令牌 claims（与 `SessionPtyToken` 对齐；Redis 内部凭据，不下发给浏览器）**：

```ts
// Redis pty:token:{token} 一次性 claims（TTL 60s，GETDEL 消费不变）
{
  userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId,
  launchMode: 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI',
  // 仅 TUI_ATTACH：接管实例标识（= 租约 terminalTakeoverPtyId）用于防旧令牌复用
  takeoverPtyId?: string,
  // 仅 TUI_ATTACH：agent-api 已解析并复核的 tuiAttachCommand argv（占位符已替换）
  // 不下发给浏览器、不写入 pty:bind；controller-api 消费令牌后原样下传 agent-gear；
  // SHELL / PTY_CLI 恒缺省（PTY_CLI 启动命令只经 cli:start 服务端事件下发）
  command?: string[],
  resourceScopeId?
}
```

| 层 | 事件 | 增量 | 说明 |
|---|---|---|---|
| C→S（浏览器） | `pty:open` | 载荷不变 `{ ptyId, cols, rows }` | 模式由服务端令牌 claims 决定，客户端不可自选；`ptyId` 仍须严格 `=== token.ptyId`；`command` 永不由浏览器提供 |
| S→C（浏览器） | `pty:started` | additive：`{ ptyId, shell, cwd, cols, rows, launchMode, attached, replayBytes? }` | `shell` 对受控命令为可执行文件名/首项（不回传敏感 env 与完整 argv）；`attached=true` 表示附着已有 PTY_CLI 进程；`replayBytes` 为已回放字节数 |
| C→S（浏览器） | `pty:data`/`pty:resize`/`pty:close` | `pty:close` payload 不变 `{ ptyId }` | `pty:close` 语义按 launchMode 区分：`SHELL` 关闭即回收；`TUI_ATTACH` 关闭即回收且以 `pty:exit` 作为**退出确认**（供接管结束等待）；`PTY_CLI` 仅分离当前浏览器连接，不杀会话级进程（浏览器断开/关 Tab 同语义） |
| S→C（浏览器） | `pty:exit` | `reason` 扩展取值：`user_close` \| `client_disconnected` \| `session_ended` \| `controller_disconnected` \| `idle_timeout` \| `cli_exit` \| `takeover_cancelled` | 兼容旧枚举；`pty:exit` 仅在 agent-gear **确认进程组完整退出后**发出（TUI_ATTACH 的退出确认信号）；前端按既有 `pty-errors` 文案映射新增取值 |
| S→C（浏览器） | `pty:error` | 新增错误码见 §3.4（含 `ATTACH_REPLACED` 等） | — |
| S→C（controller-api → agent-gear） | `pty:open` | additive：`{ ptyId, sessionId, cwd, cols, rows, resourceScopeId?, launchMode, command?: string[], hookEnvName?: string, attach?: boolean }` | `command` 仅由 controller-api 从令牌 claims（`TUI_ATTACH`）或服务端事件透传，浏览器不可控；`SHELL` 恒缺省；`PTY_CLI` 的 `pty:open` 为附着，不携带命令；`cwd` 服务端锁定 |
| C→S（agent-gear → controller-api） | `pty:started` | additive：`{ ..., launchMode, attached, replayBytes? }` | — |
| C→S | `pty:data` | 不变 | 附着/回放/实时流统一走 base64 `pty:data`；有界回放先于实时流发送 |
| C→S | `pty:exit`/`pty:error` | additive：`launchMode` | `pty:exit` 为进程组退出确认；controller-api 据此路由（TUI_ATTACH 发 `session:takeover`；PTY_CLI 更新 Session 与 Hook 收敛） |

**`pty:bind:{ptyId}` 绑定（单一写方：controller-api）**：

- 值：`{ sessionId, controllerId, launchMode, attach, userId, tenantId, socketId?, attachedAt, updatedAt }`；
- **唯一写方 controller-api**：
  - 写入/刷新时机：`/pty` 握手成功时以令牌 claims 写入/校验（如已存在且 `sessionId/controllerId/launchMode` 不一致 → 拒绝 `LAUNCH_MODE_MISMATCH`；一致则复用并更新 `socketId/attachedAt`）；TTL 上限 24h（`EX 86400`，每次附着/续租刷新）；
  - 清理时机：`pty:exit` / `pty:error` 终止、`PTY_CLI` `cli:stopped` / 会话关闭删除 / `session:ended`、控制器离线断连全量清理；`pty:exit` 迟到幂等忽略（绑定不存在即忽略）。
- **多标签/多连接并发附着（仅 `PTY_CLI`；单活跃查看者、最新赢家）**：
  - controller-api 内存 `bindingsByPtyId` 对同一 `ptyId` 只保留一个当前浏览器绑定（最新 `pty:open` 赢家）；
  - 新连接握手/`pty:open` 到达时，旧连接收到 `pty:error { code: 'ATTACH_REPLACED', message }` 后由服务端断开（`socket.disconnect(true)`），旧连接的前端提示「已在其他页面打开终端」；旧 socket 的 `disconnect` 处理器必须按 `bindingsBySocket.get(socketId)` 校验当前归属（**socketId 守卫**），已被替换的旧连接断开时**不得**向 agent-gear 发 `pty:close`、不得删除新绑定、不得影响会话级进程；
  - `TUI_ATTACH` 仍一连接一令牌；浏览器断开即 `pty:close` → 回收进程 → 触发自动释放接管恢复（无多标签并发语义）；
- **配额（与 `SHELL`/`TUI_ATTACH` 统一）**：单控制器全部 launchMode 并发 PTY 上限 8（`PTY_MAX_PER_CONTROLLER`，`PTY_CLI` 会话级进程也占 1 个配额）；单会话 `SHELL` ≤2、`TUI_ATTACH` ≤1、`PTY_CLI` ≤1；超限 `PTY_LIMIT_SESSION` / `PTY_LIMIT_CONTROLLER`（`cli:start` 失败回执错误 `pty limit exceeded` 并清理会话启动）；配额释放：`SHELL`/`TUI_ATTACH` 关闭进程即释放，`PTY_CLI` 仅在进程退出/会话关闭/控制器断开释放。

**持久 PTY（仅 `PTY_CLI`）附着与回放**：

- agent-gear 为每个 PTY_CLI 会话维护进程 + 有界输出环形缓冲（最近 64 KiB 原始字节，超出丢最旧；不落盘/不落库/不日志）；会话级进程不因浏览器断开而回收；
- 浏览器重连经 `createSessionPtyToken` 获取新一次性令牌（同一 `ptyId`，`attach=true`），`pty:open` 命中已存在 PTY 时不重新 spawn，先发送 `pty:started(attached:true, replayBytes)` 再以 `pty:data` 回放缓冲快照（按原始字节 base64，回放起点回退至最近安全边界），随后接续实时输出；同一 ptyId 的新附着由 controller-api 执行最新赢家替换（见上），agent-gear 只需将实时输出发给当前附着引用（controller-api 路由）；
- 若进程已退出但缓冲仍存在（会话在 `ended` 前短暂窗口），`pty:open` 返回 `pty:exit` 快照或 `PTY_NOT_FOUND`（按 `Session.status` 已 ended 先拦截）；前端展示已结束；
- `SHELL` 与 `TUI_ATTACH` 维持既有「浏览器断开/`pty:close` 即回收进程」语义；`TUI_ATTACH` 回收后 agent-gear 上报 `pty:exit{reason:'client_disconnected'}` → controller-api 发布 `session:takeover`；**结束接管必须等待该 `pty:exit` 确认（见 §5.1.3）**。

#### 3.3.6 本地 CLI Hook 接口（agent-gear 本机，不对公网暴露）

- **端点**：默认 loopback HTTP `http://127.0.0.1:{ephemeralPort}/cli-hook/{opaqueRouteId}`（仅绑定 `127.0.0.1`，端口进程级随机分配；单控制器复用一个监听端口，按 `opaqueRouteId` 路由到会话）；POSIX 可选 Unix Domain Socket（`ZAG_HOOK_ENDPOINT=http+unix://...` 或 `unix:///...`，位于控制器专属 TMPDIR/`~/.zag/run/` 权限 0600；仅用于本机 CLI）。`opaqueRouteId` 每会话每次启动随机生成（128-bit），不可枚举会话。
- **环境变量**：`ZAG_HOOK_ENDPOINT`（完整 URL，含 route）、`ZAG_HOOK_TOKEN`（256-bit 随机 base64url，单会话单次进程有效，进程退出/重启即失效并轮换）；若 Harness 配置 `hookEnvName` 且合法，额外注入同名变量为 endpoint（不支持把 token 改名为自定义名，`ZAG_HOOK_TOKEN` 恒固定）。
- **请求**：`POST <ZAG_HOOK_ENDPOINT>`，`Content-Type: application/json`，鉴权头 `Authorization: Bearer <ZAG_HOOK_TOKEN>`（也接受 `X-ZAG-Hook-Token`）；请求体：
  ```json
  { "status": "running" | "idle" | "needs_attention", "message": "可选摘要文案（≤500）", "seq": 12, "observedAt": "ISO8601 可选" }
  ```
- **响应**：`204 No Content`（接受）；`400`（JSON/schema 非法）、`401`（令牌缺失/错误/已失效；不区分原因）、`404`（未知 route 或会话已退出；统一返回不泄露存在性）、`413`（body > 16 KiB）、`429`（超过每会话每分钟 60 次限流）。服务端不返回会话/状态细节。
- **实现纪律**：`seq` 由 CLI 可选提供或省略（agent-gear 代填本地单调序号；若 CLI 提供则使用但必须为整数且单调递增，回退按到达序）；`message` 仅作为待办/通知摘要，长度截断 ≤500 并做控制字符剥离（防止终端控制序列进入通知/SSE）；hook 接收器不解析/不记录 body 原文到日志（仅记录状态值、seq、长度）；token 常量时间比较；单请求处理超时 2s；不暴露公网、不监听 `0.0.0.0`、不开放 CORS。

### 3.4 错误码与错误文案

#### GraphQL（agent-api / admin-api）

| 场景 | 错误码/文案（逐字建议） | 说明 |
|---|---|---|
| 接管中执行 Chat/队列/回滚写操作 | `session takeover is active`（`BAD_USER_INPUT`） | `sendSessionMessage` / `enqueueSessionPrompt` / `steerSession` / `updateQueuedPrompt` / `removeQueuedPrompt` / `dispatchQueuedPrompt` / `revertSessionToCheckpoint` / `setSessionMode` / `setSessionModel` / `setSessionConfigOption` 等写路径统一拦截（只读类查询与终端字节流不受限） |
| 接管准入不满足 | `session takeover is not available`（可带原因枚举：`not_idling` / `tui_command_missing` / `pty_unavailable` / `controller_offline` / `protocol_mode_unsupported` / `read_only`） | `beginSessionTerminalTakeover` 拒绝；不改变会话状态 |
| 重复/并发接管 | `session takeover is active`（`BAD_USER_INPUT`） | 并发 `begin` 仅一个赢家；输家返回 `session takeover is active`（不重新签发令牌），不破坏赢家流程（互斥 CAS + Redis 锁） |
| 结束非接管会话 | 幂等成功返回 `{ success: false, resumed: false, error: null }`（不抛错、不做额外操作） | 防重复点击/并发释放 |
| 接管期间令牌签发普通终端 | `session takeover is active` | `createSessionPtyToken` |
| PTY_CLI 未运行/未分配 ptyId | `cli session is not running` | `createSessionPtyToken` / 附着 |
| PTY_CLI 能力不可用 | `pty cli hook is not supported by controller` / `pty is not available on controller` | 创建会话启动失败或返回可读错误（沿用启动失败删除会话口径） |
| 恢复失败 | 沿用 `acp:resume` 失败口径（`ended` + `error`），`endSessionTerminalTakeover` 返回 `resumed=false` + `error` 摘要 | 不产生新错误码 |
| TUI 进程清理超时 | `endSessionTerminalTakeover` 返回 `resumed=false` + `error=TAKEOVER_CLEANUP_TIMEOUT`（保持 `terminalTakeoverActive=true`，不并发下发 `acp:resume`；允许重试 `end`/由扫描器继续清理；控制器离线/会话 ended 按既有收敛） | 互斥红线优先：未确认 TUI 进程退出前绝不恢复 ACP |
| 接管结束前 TUI 退出确认等待 | agent-api 发送 `pty:close` 后等待 `session:takeover {event:'pty_exit'}`（有界 8s，覆盖 SIGTERM 5s 宽限 + 进程树强杀）；确认后 CAS 释放并 `acp:resume`；超时走上一行 | 同一 `ptyId` 匹配，迟到确认幂等丢弃 |
| Admin 配置错误 | 见 §3.1.1 表（`invalid tui attach command` / `invalid pty cli command` / `command contains shell metacharacters` / `invalid placeholder in ...` / `invalid hook env name` / `pty cli command is required` / `acp command is required` / `preset harness protocol mode is immutable` / `harness protocol config is only allowed for harness workload` / `shell interpreter invocation is not allowed` 等） | 字段级错误 |
| 只读/归属 | 既有 `session is ended` / `Session not found` / `global workspace is read-only` | 不泄露存在性 |

#### PTY / 控制器错误码（`contracts/pty-websocket.md`）

| code | 触发 | 消费方处理 |
|---|---|---|
| 既有 10 个错误码 | 不变 | 不变 |
| `LAUNCH_MODE_MISMATCH` | 令牌 claims 的 `launchMode` 与事件/会话状态不符（如对非接管会话使用 `TUI_ATTACH`、对 ACP 会话使用 `PTY_CLI`） | 拒绝并断开；前端提示重新开启 |
| `COMMAND_INVALID` | 服务端下发或 agent-gear 复核 argv 失败（占位符残留、shell 元字符、长度越界） | `pty:error`；不启动进程 |
| `TAKEOVER_NOT_ACTIVE` | 接管已被释放/过期后到达的 `pty:open` 或旧令牌 | 拒绝连接，前端提示「接管已结束」并回到 Chat |
| `ATTACH_REPLACED` | 同一 `PTY_CLI` `activePtyId` 的新浏览器连接附着成功，替换旧连接（最新赢家） | 旧连接收到 `pty:error{code:'ATTACH_REPLACED'}` 后被服务端断开；前端提示「已在其他页面打开终端」；旧连接 disconnect 受 socketId 守卫不发 `pty:close` |
| `CLI_SESSION_NOT_RUNNING` | PTY_CLI 会话级进程未启动或已退出时附着 | `pty:error`；前端提示会话未运行/已结束 |
| `HOOK_UNAVAILABLE` | 本地 Hook 监听器无法启动（端口/套接字不可用） | `cli:start` 失败并中止启动（不降级为无 Hook 运行，避免状态灯永久失真）；会话启动失败收敛 |

#### 控制器结果键（Redis）

| 结果键 | 载荷 | TTL |
|---|---|---|
| `acp:suspend:{requestId}` | `{ requestId, sessionId, success, error? }` | EX 60 |
| `cli:start:{requestId}` | `{ requestId, sessionId, success, ptyId?, cwd?, error? }` | EX 60 |
| `pty:bind:{ptyId}` | `{ sessionId, controllerId, launchMode, attach, userId, tenantId, socketId?, attachedAt, updatedAt }`（**唯一写方 controller-api**；`/pty` 握手成功时按 claims 写入/校验，TUI_ATTACH 与 PTY_CLI 均写；`pty:exit`/`pty:error`/`cli:stopped`/会话关闭删除/控制器离线清理；`EX 86400` 随附着刷新；不含 `command`/令牌） | EX 86400（刷新） |
| `session:takeover:{sessionId}` | `{ userId, tenantId, ptyId, startedAt, lastActivityAt, expiresAt }`（互斥锁/租约，`SET NX EX`；活动续租节流 ≤1 次/60s；释放 `DEL` 校验持有者） | 滑动 TTL 1800s |
| `harness:specs:{requestId}` | `{ requestId, success, count, error? }`（本地控制器 `harness:specs:sync` 结果键，controller-api 写） | EX 60 |

### 3.5 鉴权与多租户边界

| 入口 | 身份与权限校验 | 租户/工作区边界 |
|---|---|---|
| Admin `adminHarnessConfigs` / `upsertHarnessConfig` / `adminCreateCloudWorkload` / `adminUpdateCloudWorkload` | 管理员 JWT（`assertAdmin`，`UNAUTHENTICATED` 口径同 `contracts/admin-auth.graphql`） | Harness 定义属于平台全局配置，不做租户过滤；可见性字段 `visibility/visibleTenantIds` 沿用既有服务端强制口径，只影响租户目录读取与新会话选择 |
| `beginSessionTerminalTakeover` / `endSessionTerminalTakeover` | 会话归属（`actorFilter` + tenant-scope + workspace-scope 解析出 `WorkspaceContext`）；全局工作区只读拒绝写（`global workspace is read-only`）；只读六场景按既有 `assertControllerWritable` 拦截；`end` 允许归属者在已进入只读或会话已结束时清理（只清理不恢复，不写业务状态）；控制器在线归属校验；`begin` 在加锁/挂起前完成模板解析、`externalSessionId`、cwd、令牌 claims 与进程域门控前置校验 | 所有查询/更新带 `tenantId`（+ 会话 `workspaceId`）约束，不跨租户/工作区；`Session` 无跨用户可见；团队成员按既有会话归属规则隔离；异步恢复/扫描链路经 `runWithWorkspace` 按会话工作区还原上下文，禁止退化 `{userId}` 误判团队工作区只读 |
| 写路径锁定（`sendSessionMessage` / 队列 / 回滚 / 模式模型配置等） | 既有 `assertSessionWritable` 内追加 `terminalTakeoverActive` 校验；仅 `ACP_CONTROLLER` 且标记为 true 的会话拦截；PTY_CLI 会话不走 Chat 写路径（`sendSessionMessage` 对 PTY_CLI 拒绝并提示使用终端） | 同既有归属与只读口径 |
| `createSessionPtyToken` | 既有校验（归属 → `assertControllerWritable` → `context.readOnly` → `ptyAvailable`）追加 `launchMode` 分支校验（TUI_ATTACH 仅由 begin 签发；PTY_CLI 需 `ptyFeatures.ptyCliHook` 且 `activePtyId` 存在） | 令牌 claims 绑定 `tenantId/workspaceId/sessionId/controllerId`，资源进程域双重门控后携带 `resourceScopeId` |
| `/pty` 握手与 `pty:open` | 一次性令牌 `GETDEL`（既有 `TOKEN_INVALID` 统一拒绝）；claims 与 `ptyId` 强绑定；**controller-api 作为 `pty:bind:{ptyId}` 唯一写方**在握手时写入/校验（不一致 `LAUNCH_MODE_MISMATCH`）；claims `command`（仅 TUI_ATTACH）仅内部下传 agent-gear 不暴露浏览器；多标签 PTY_CLI 最新赢家替换 + 旧连接 socketId 归属守卫 | 一连接一令牌一 `ptyId`；跨租户令牌不可互用；多端并发不误删绑定、不误发 `pty:close` |
| `cli:hook:status`（agent-gear → controller-api） | 控制器 socket 注册身份 + 载荷 `sessionId/ptyId` 归属校验 + `protocolMode=PTY_CLI` + 活跃 `ptyId` + `seq`；**controller-api 为 `cliAttentionActive/Seq/Message` 唯一写方**，与 `Session.status`/`statusSeq` 同入口原子 CAS；Hook 本地令牌仅 agent-gear 校验，不进入控制面 | 仅作用于该控制器名下会话；事件携带的最小字段不落用户可读内容（`message` 仅摘要） |
| 本地 Hook HTTP/UDS | 仅 loopback/UDS + 每会话一次性随机令牌（常量时间比较）+ 随机 route；不暴露公网；请求体上限/限流 | 令牌绑定单一会话与单次 PTY 进程；不跨会话、不跨租户 |
| `cli_attention_request` 待办与通知 | 由 controller-api `session:status` 边沿（`cliAttentionEdge='entered'`）驱动 agent-api `TodoService.createCliAttentionTodo` 创建，继承会话 `userId/tenantId/workspaceId`；待办 `cliAttentionData` 强类型子字段；不设 `expiresAt`（防 TTL 删除）；通知出站沿用 `NotificationEventPublisher.enqueue()` 唯一入口 | 待办归属用户与会话租户；团队工作区账号继承会话租户，不越权；payload 仅摘要+深链+引用 id；`summary` ≤200 不含终端原文 |
| 管理端配置写入 | 仅 admin JWT；表单隐藏不是边界，服务端强制校验；`tuiAttachCommand` 可写任意已知 Harness key（含 5 个保留内置 ACP key），`protocolMode/ptyCliCommand/hookEnvName` 仅自定义 harness 工作负载可写、内置预设/保留内置 ACP key 固定 ACP | 无租户可写边界；可见性服务端强制；本地控制器 `harness:specs:sync` 仅由 agent-api 内部触发、controller-api 校验目标控制器归属在线后下发全部 `cloudworkloads(workloadKind='harness')` 行定义（不含 5 个保留内置 ACP key；不按租户过滤，租户可见性在目录与创建裁决） |


## 4. 数据模型

### 4.1 MongoDB

#### 4.1.1 `sessions`（Session）

在既有字段基础上增量（追加式，零破坏迁移；旧文档缺省读侧归一）：

| 字段 | 类型 | 默认/约束 | 说明 |
|---|---|---|---|
| `protocolMode` | String | 默认 `ACP`，枚举 `ACP \| PTY_CLI`，index | 会话创建时快照自 Harness 定义 `protocolMode`；存量缺失读侧归一 `ACP`；`HOSTED_TOOL_LOOP` 恒 `ACP`（无语义）；Harness 后续改形态不影响已创建会话 |
| `terminalTakeoverActive` | Boolean | 默认 `false` | 轨道 A 接管互斥标记（唯一权威锁标记，接管期间为 `true`；结束/兜底释放 CAS `true → false`） |
| `terminalTakeoverStartedAt` | Date | 可空 | 本次接管开始时间 |
| `terminalTakeoverLeaseExpiresAt` | Date | 可空 | 平台租约到期时间（与 Redis `session:takeover:{sessionId}` TTL 同步刷新，节流续租 ≥60s；扫描兜底依据） |
| `terminalTakeoverPtyId` | String | 可空 | 当前接管 PTY 标识（`{sessionId}:{uuid}`），用于 `session:takeover` 事件匹配与防旧令牌复用 |
| `activePtyId` | String | 可空 | 轨道 B：PTY_CLI 会话当前会话级 PTY 标识（**controller-api 唯一写方**：`cli:start:result` 写入、`cli:stopped`/`pty:exit` 清除）；承载 `createSessionPtyToken` 附着目标与 `cli:hook:status` 匹配 |
| `cliAttentionActive` | Boolean | 默认 `false` | 轨道 B：当前是否处于 `needs_attention` 关注周期（边沿去重与待办收敛依据）；**controller-api 唯一写方**，随 `Session.status`/`statusSeq` 同一入口原子 CAS 维护；agent-api 只读投影 |
| `cliAttentionSeq` | Number | 默认 `0` | 轨道 B：已接受的最大 Hook 状态序号（防乱序/重复；与 `statusSeq` 独立）；**controller-api 唯一写方** |
| `cliAttentionMessage` | String | 可空，≤500 | 轨道 B：最近一次 `needs_attention` 摘要文案（控制字符剥离；仅供状态灯/待办展示，不落消息流）；**controller-api 唯一写方** |

新增索引（由 admin-api / agent-api 幂等迁移建立，`autoIndex=false` 生产环境须迁移先行）：

- `session_takeover_sweep`：`{ terminalTakeoverActive: 1, terminalTakeoverLeaseExpiresAt: 1 }`，`partialFilterExpression: { terminalTakeoverActive: true }`（接管超时扫描批量查询）；
- `session_protocol_mode`：`{ protocolMode: 1, status: 1 }`（PTY_CLI 会话列表/统计与降级扫描可选；轻量索引，非强依赖）。
- 不新增集合；Notice 留痕继续使用 `acpmessages`（`type='notice'`，canonical payload，见 §5.1）。PTY 原始字节不落任何集合。

**写方归属**：`controller-api` Session 镜像**必须同步并包含** `protocolMode`、`terminalTakeoverActive`、`activePtyId`、`cliAttentionActive`、`cliAttentionSeq`、`cliAttentionMessage`；`controller-api` 作为 `status/statusSeq/activePtyId/cliAttention*` 唯一写方（同一入口 CAS 原子更新，同步镜像不读滞后）；`terminalTakeoverStartedAt/LeaseExpiresAt/PtyId` 由 agent-api 维护；`agent-api` 对 `cliAttention*` 只读投影为 GraphQL `Session.cliAttentionActive`/`cliAttentionMessage`，不回写。`terminalTakeoverActive` 由 agent-api 写、controller-api 只读消费（用于 PTY 路由/令牌校验）。

#### 4.1.2 `cloudworkloads`（CloudWorkload，HARNESS 行）

| 字段 | 类型 | 默认/约束 | 说明 |
|---|---|---|---|
| `protocolMode` | String | 默认 `ACP`，枚举 `ACP \| PTY_CLI` | Harness 运行形态；仅自定义 harness 工作负载可改（内置预设 `isPreset=true` 固定 ACP，`preset harness protocol mode is immutable`）；创建后可变仅影响后续新建会话；`STANDARD` 恒归一 `ACP` |
| `ptyCliCommand` | [String] | 默认 `[]` | 通用 PTY CLI 启动命令模板 argv（白名单占位符 `{{cwd}}`）；`PTY_CLI` 必填非空，`ACP` 恒 `[]` |
| `hookEnvName` | String | 默认 `null` | 仅 `PTY_CLI` 允许；覆盖 Hook endpoint 环境变量名（token 环境变量恒 `ZAG_HOOK_TOKEN`） |

- **不变量**：`workloadKind='harness'` 且 `protocolMode='ACP'` ⟺ `acpCommand` 非空、`ptyCliCommand=[]`、`hookEnvName=null`；`workloadKind='harness'` 且 `protocolMode='PTY_CLI'` ⟺ `ptyCliCommand` 非空、`acpCommand/acpArgs` 可为空且不参与启动（保留兼容字段）、`hookEnvName` 可空合法；`isPreset=true` 内置工作负载恒 `protocolMode='ACP'`；`standard` 恒 `ACP`/`[]`/`null`。`tuiAttachCommand` **不在** `cloudworkloads` 存储。
- 无新增索引；现有 `uniq_cloud_workload_harness_key` 等不变。

#### 4.1.2.1 `harnessconfigs`（HarnessConfig）

| 字段 | 类型 | 默认/约束 | 说明 |
|---|---|---|---|
| `harnessKey` | String | unique `uniq_harness_config_key` | 任意已知 Harness key（内置 3 + 保留内置 ACP 5 + 自定义 harness 工作负载）；无行按默认归一 |
| `compactCommand` | String | 默认 `/compact` | 既有字段不变 |
| `tuiAttachCommand` | [String] | 默认 `[]` | **Issue #893 方案新增**：原生 TUI 接管命令模板 argv（白名单占位符 `{{acpSessionId}}`、`{{cwd}}`）；所有 ACP 形态 key（含 5 个保留内置 ACP CLI）可配置；对应 Harness 有效 `protocolMode=PTY_CLI` 时恒 `[]`（禁止非空） |

- `HarnessConfig` GraphQL 读模型聚合 `cloudworkloads`（`protocolMode/ptyCliCommand/hookEnvName/displayName/source`）与 `harnessconfigs`（`compactCommand/tuiAttachCommand`）；保留内置 5 个 ACP key 无工作负载行，读侧常量补齐 `displayName/source=BUILTIN/ACP`；`harness:specs` 装配同口径合并；内置 5 个保留 key 的启动命令/探测仍由 agent-gear `AcpDetector` 静态内置（**不进动态注册表、不纳入 `harness:specs` / `harness:specs:sync`**，`tuiAttachCommand` 由 agent-api 读取 `harnessconfigs` 后写入令牌 claims 下发，不依赖 agent-gear 注册表）；`harness:specs` / `harness:specs:sync` 装配范围仅限 `cloudworkloads(workloadKind='harness')` 行（内置 3 预设 + 自定义 harness 工作负载）。

#### 4.1.3 `controllers`（Controller）

| 字段 | 类型 | 默认/约束 | 说明 |
|---|---|---|---|
| `ptyFeatures` | Object | 默认 `{ tuiAttach: false, ptyCliHook: false }` | `register.ptyFeatures` 白名单归一化写入（布尔严格 `=== true`）；旧版/缺失/null/非法按全 false；`ptyAvailable=false` 时强制归一全 false；与 `ptyAvailable` 同属不可信上报字段；`Controller.ptyFeatures` GraphQL 只读投影 |

#### 4.1.4 `todoitems`（TodoItem）与通知偏好

- **强类型子文档（不改既有 `data: PermissionRequestData`）**：Mongoose `todoItemSchema` 新增
  ```ts
  cliAttentionData: {
    sessionId: { type: Schema.Types.ObjectId, ref: 'Session' },
    attentionSeq: Number,
    message: String, // ≤500，控制字符剥离
  }
  ```
  与既有 `elicitationData` / `harnessLoginData` 同模式；GraphQL `TodoItem.cliAttentionData: CliAttentionRequestData`（可空，仅 `type='cli_attention_request'` 非空）；
- **枚举补齐**：`TodoItem.type` Mongoose enum 与 GraphQL `TodoType` 同步为 `permission_request | elicitation_request | harness_login_request | workflow_intervention | cli_attention_request`（补齐既有 `workflow_intervention`，消除模型/契约漂移）；`TodoType` → `NotificationCategory` 映射 `TODO_TYPE_TO_CATEGORY` 追加 `cli_attention_request: 'CLI_ATTENTION_REQUEST'`；
- **创建/幂等**：`TodoService.createCliAttentionTodo({ userId, sessionId, attentionSeq, message })` 仿照 `createWorkflowInterventionTodo` 模式：`tenantId` 经 `resolveSessionTenantId(sessionId)` 继承（团队工作区可见）；`type='cli_attention_request'`、`priority='urgent'`、`title='终端 CLI 需要关注'`（或带会话标题）、`description` 摘要（≤500 截断）；**不设置 `expiresAt`**（**必须为 null/缺省**，因为既有 `todoitems` 复合 TTL 索引 `{expiresAt:1}` `expireAfterSeconds:0` 会物理删除带 expiresAt 的文档；待办生命周期仅由关注周期收敛驱动）；幂等键 `{ userId, type:'cli_attention_request', 'cliAttentionData.sessionId', 'cliAttentionData.attentionSeq' }` → 新建稀疏部分唯一索引 `uniq_todo_cli_attention`（partialFilterExpression `{ type:'cli_attention_request' }`），重复边沿命中 E11000 回读返回 `created:false`，不重复发 `todo.created`；另建 `cliAttentionData.sessionId` 单列索引支撑收敛查询（`updateMany` 按会话收敛未完结待办）；
- **收敛**：离开关注（`cliAttentionEdge='left'`）、会话 `idling`/`ended`/`removed`/`disconnected` 或删除时，按 `{ userId, tenantId?, type:'cli_attention_request', resolution:null, 'cliAttentionData.sessionId': sessionId }` CAS 置 `resolution:'accepted'`、`resolvedAt`（仅实际迁移的待办推送/唤醒；会话删除沿用既有级联 cleanup 口径）；`TodoService` 基础方法仅 `markTodoRead`/既有收敛入口不变；
- **GraphQL resolver 空对象归一化**：`todoResolvers.TodoItem.cliAttentionData` 必须对 Mongoose 物化的 `{}`（无 `sessionId`/`attentionSeq`）返回 `null`（遵循 `backend-rules.md` 嵌套子文档空对象陷阱）；不在 `resolvers/index.ts` 漏登记类型级 resolver；
- **通知偏好与通知层**：`notificationpreferences.categories` 模型/契约新增 `CLI_ATTENTION_REQUEST`（11 类；无文档/缺失类别读侧归一默认 true；**`updateNotificationPreferences` 写侧维持严格 11 类全量覆盖校验**，契约注释同步改为「必须恰好覆盖 11 类且不重复」，旧客户端需更新 Codegen，服务端不放宽校验）；`NotificationOutbox.category` 新增 `CLI_ATTENTION_REQUEST`；`eventType='todo.created'`；`eventId='todo:<todoId>'`；`title='终端 CLI 需要关注'`、`summary=cliAttentionMessage` 控制字符剥离/截断 ≤200、`deepLink=/sessions/<sessionId>`、`data={sessionId,todoId}`，**不含终端原文/击键**；通知层 `INTERACTION_WINDOWS_MS.CLI_ATTENTION_REQUEST=5*60*1000`（仅投递时效窗口，非待办 TTL）、纳入 `INTERACTIVE_CATEGORIES`（Web Push urgency=high）；免打扰/在线抑制沿用既有作用面（仅人对渠道，Webhook 恒投递）；
- `contracts/notification-webhook.md` 同步 category 11 值、`CLI_ATTENTION_REQUEST` 标题/深链 `/sessions/<sessionId>` 与摘要脱敏口径（见 §3.2.2）。

#### 4.1.5 消息与留痕（不新增集合）

- 接管结束 Notice：写入既有 `acpmessages`：`direction='output'`、`type='notice'`、`subagentId=null`、`content={ sessionUpdate:'notice', severity:'info'|'error', title:'已结束终端接管', description:'...退出方式/恢复结果...' }`（复用既有 notice canonical 载荷与 `NoticeCard` 渲染/SSE 推送；`metadata` 可附 `{ source:'terminal_takeover', ptyId, exitReason, resumed }`）；正文仅含元信息文案，禁止包含终端输出/击键内容。
- `acpmessages` 不新增类型；PTY_CLI 会话不写对话消息（快捷提示词直接经 `/pty` 字节流送入终端；Hook 摘要仅进状态/待办，不写消息流）。

### 4.2 数据一致性与状态不变量

1. **接管互斥不变量**：`terminalTakeoverActive=true` 的会话必须同时满足：`protocolMode='ACP'`、`runtimeKind='ACP_CONTROLLER'`、`terminalTakeoverPtyId` 非空、Redis `session:takeover:{sessionId}` 租约存在；任意一方缺失时以扫描器/事件以 CAS 收敛为 `false`。`terminalTakeoverActive=true` 期间不允许存在活跃 ACP bridge 进程与之并存（`acp:suspend` 成功是签发令牌前置条件）。
2. **标记与租约双写顺序**：**前置校验（模板解析/占位符替换/`externalSessionId`/cwd/资源进程域/argv 复核）全部在加锁与挂起前完成** → 获取 Redis 租约（`SET NX`）→ 通过 `Session` CAS `terminalTakeoverActive:false → true`（写入 `startedAt/leaseExpiresAt/takeoverPtyId`）→ 下发 `acp:suspend` → 成功后签发 `TUI_ATTACH` 令牌并返回；任一步失败按逆序补偿：若 `acp:suspend` 已成功但令牌签发失败，必须触发内部 `acp:resume` 恢复（恢复失败收敛 `ended` + `error`），绝不留下「`idling` 但无 ACP 进程」的假空闲；未挂起前的失败仅 `CAS true→false` + 删除租约。
3. **释放幂等与退出确认**：结束接管（手动/`pty_exit`/`pty_error`/超时/断连/会话结束）统一走「CAS `true→false` + 删除租约」的单一赢家；**手动结束/超时兜底在 CAS 释放前必须先发送 `pty:close` 并等待 agent-gear 的 `pty:exit` 退出确认（有界 8s），确认进程组完整退出后才 CAS 释放并 `acp:resume`**；等待超时则保持 `terminalTakeoverActive=true`、不并发 `acp:resume`、返回 `TAKEOVER_CLEANUP_TIMEOUT` 供重试/扫描继续清理（控制器离线/会话 ended 按既有收敛）；事件路径（`pty_exit`）本身已含退出确认；重复释放幂等无副作用。
4. **恢复与留痕原子语义**：释放赢家（TUI 退出确认后）触发恢复：TUI 退出确认 → `store CAS 释放` → `acp:resume` 下发（状态 `idling → connecting` 瞬态，复用既有 resume 结果收敛）→ 成功 `idling` + 追加一条 Notice；失败沿用 resume 失败终态（`ended` + `error`）并追加带失败原因的 Notice/错误提示；Notice 在成功/失败路径至多一条（以释放赢家 + 幂等键保证）；**未经 TUI 退出确认不得执行 `acp:resume`**。
5. **PTY_CLI 生命周期不变量**：`activePtyId` 仅在 `cli:start` 成功期间存在；`pty:exit`/`cli:stopped`/会话关闭期间清除；同一会话至多一个活跃会话级 PTY；其进程必在会话 `ended` 后回收。`createSessionPtyToken(PTY_CLI)` 仅当 `activePtyId` 非空且 `status !== 'ended'` 可签发。
6. **Hook 状态边沿不变量**：`cliAttentionActive/Seq/Message` 由 **controller-api** 随 `Session.status`/`statusSeq` 同入口 CAS 原子更新；`needs_attention` 边沿创建待办仅当 controller-api 判定 `cliAttentionActive false→true`（`cliAttentionEdge='entered'`）且 `seq` 递增；同一周期重复上报不创建新待办；`cliAttentionActive=true → false`（`cliAttentionEdge='left'`）或在会话结束/关闭/删除时收敛未完结待办；`needs_attention` 对应的 `Session.status` 恒为 `running` 且 `requiresAction` 元信息为真（不新增 `SessionStatus`）；`cli_attention_request` 待办**不设置 `expiresAt`**，仅通知层 `INTERACTION_WINDOWS_MS.CLI_ATTENTION_REQUEST` 窗口。
7. **PTY_CLI 形态不变量**：`protocolMode='PTY_CLI'` 的会话没有 ACP 进程/`externalSessionId`/MCP 端点，不参与 `acp:*` 命令与队列派发；`protocolMode='ACP'` 的会话不参与 `cli:*` 命令；所有消息/状态写入仍经既有 `session:status` `statusSeq` 单调序。
8. **多租户过滤**：所有后台扫描/恢复/待办创建查询显式带 `tenantId`（会话归属），团队共享工作区异步链路经 `runWithWorkspace` 还原 `WorkspaceContext`，避免 `actorFilter` 退化。

### 4.3 缓存与临时数据（Redis）

| Key | 类型/结构 | TTL | 说明 |
|---|---|---|---|
| `pty:token:{token}` | String JSON claims | 60s（`GETDEL` 一次性） | 扩展 claims：`launchMode`、`takeoverPtyId?`、`resourceScopeId?`、`command?: string[]`（仅 `TUI_ATTACH`，已解析 argv，不下发浏览器/不写 bind）；签发即绑定 `userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId` |
| `session:takeover:{sessionId}` | String JSON `{userId,tenantId,ptyId,startedAt,lastActivityAt,expiresAt}` | 1800s 滑动（`SET NX EX`；活动续租节流 ≤1/60s；释放校验持有者后 `DEL`） | 轨道 A 互斥租约/防并发；与 `Session.terminalTakeoverLeaseExpiresAt` 同步；30 分钟对齐既有无输入空闲回收，活跃输入可持续续租 |
| `pty:bind:{ptyId}` | String JSON `{sessionId, controllerId, launchMode, attach, userId, tenantId, socketId?, attachedAt, updatedAt}` | 24h（刷新；退出/结束 `DEL`） | **唯一写方 controller-api**：`/pty` 握手按 claims 写入/校验；`pty:exit`/`pty:error`/`cli:stopped`/会话关闭/控制器离线清理；路由/校验 PTY 事件与多标签附着（最新赢家，不含 command/令牌） |
| `acp:suspend:{requestId}` / `cli:start:{requestId}` / `harness:specs:{requestId}` | String JSON 结果键 | EX 60 | 既有请求-结果键模式；agent-api 等待消费（35×1s 轮询或既有等待器）；`harness:specs:{requestId}` 用于本地控制器 `harness:specs:sync` 回执 |
| `session:status`（既有 Pub/Sub） | JSON 信封 | — | 新增可选字段 `protocolMode`、`cliAttention`、`cliAttentionEdge`、`promptStarted`；`statusSeq` 仍由 controller-api 生成 |
| `session:takeover`（新增 Pub/Sub） | JSON 事件（§3.3.4） | — | controller-api → agent-api；agent-api 订阅失败重试，重启后由扫描兜底 |
| `notification:dispatch`（既有） | Stream | — | 复用；`todo.created` 入站唤醒 |

- Hook 令牌与输出环形缓冲**只存在于 agent-gear 进程内存**（令牌哈希/明文仅内存，不写 Redis/Mongo/日志）；agent-gear 重启后 Hook 令牌失效、会话按既有 reconnect/reconcile 收敛（PTY_CLI 会话由 agent-api 扫描/离线逻辑收敛 `disconnected/ended`，不保留失效 Hook 绑定）。
- Redis 仅承载准入/租约/绑定的临时态，事实源仍为 Mongo 的 Session 字段与待办/通知集合。

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 轨道 A：接管互斥、挂起与恢复编排

#### 5.1.1 接管状态机（内部状态；持久化仅 `terminalTakeoverActive` + 时间字段）

```mermaid
stateDiagram-v2
    [*] --> INACTIVE
    INACTIVE --> ACQUIRING: beginSessionTerminalTakeover<br/>前置校验（模板/externalSessionId/cwd/域/argv）通过<br/>+ Redis 租约 + CAS active=true
    ACQUIRING --> INACTIVE: 挂起失败/令牌签发前失败<br/>CAS active=false + 释放租约
    ACQUIRING --> ACTIVE_PENDING: acp:suspend 成功 + 签发 TUI_ATTACH 令牌
    ACQUIRING --> COMPENSATING: acp:suspend 已成功但令牌签发失败
    COMPENSATING --> INACTIVE: 补偿内部 acp:resume<br/>（失败收敛 ended+error；不留在假 idling）
    ACTIVE_PENDING --> ACTIVE_RUNNING: session:takeover pty_started
    ACTIVE_PENDING --> RELEASING: 令牌过期未连接 / 连接失败 pty_error / 租约超时
    ACTIVE_RUNNING --> RELEASING: endSessionTerminalTakeover<br/>pty_exit / pty_error / 浏览器断开 / 租约超时 / 会话结束
    RELEASING --> RELEASING: 发送 pty:close 等待 pty_exit 确认<br/>超时 8s → 保持 active=true（TAKEOVER_CLEANUP_TIMEOUT）<br/>不并发 acp:resume，可重试/扫描继续
    RELEASING --> RESUMING: pty_exit 退出确认到达 + CAS active=true→false 赢家<br/>会话仍有效
    RELEASING --> INACTIVE: 会话已 ended/删除/只读清理<br/>仅清理不恢复
    RESUMING --> INACTIVE: acp:resume 成功 + Notice<br/>或失败终态 + 错误 Notice
```

- 状态不落库枚举，仅由 `terminalTakeoverActive` + 租约 + `terminalTakeoverPtyId` 推导；前端只读 `Session.terminalTakeoverActive`（GraphQL）与终端事件。`ACTIVE_PENDING` 为「已签发令牌未收到 `pty_started`」的短窗口（令牌 60s TTL + 兜底 120s 租约无 started 即自动释放）。
- 租约续期：仅 TUI_ATTACH 的 PTY 输入/输出活动产生续租触发，controller-api 对 `pty:data` 按会话节流（≤1 次/60s）刷新 Redis 租约与 `Session.terminalTakeoverLeaseExpiresAt`；无任何输入输出达到既有无输入空闲 30 分钟由 agent-gear 回收 PTY 并 `pty:exit(reason='idle_timeout')`，进而触发释放恢复。
- 超时扫描器（agent-api 后台周期任务，30s 周期、批量限量）：查 `{ terminalTakeoverActive: true, terminalTakeoverLeaseExpiresAt < now }`（走 `session_takeover_sweep` 索引），逐条先下发 `pty:close` 并等待 `pty_exit` 退出确认（有界 8s，超时保持 active 等下次扫描重试，绝不并发 `acp:resume`），确认后 CAS 释放并尝试恢复（若会话已结束/离线则只清理）；扫描器与事件/手动释放共用同一幂等释放入口；扫描器使用 `runWithWorkspace` 还原上下文（团队工作区场景）。
- 会话结束/删除/只读清理：既有 `closeSession` / `deleteSession` / 控制器离线批量结束 / 云容器停止批量结束 / 资源进程域根释放等路径在关闭会话前/时对 `terminalTakeoverActive=true` 触发同一释放入口并下发 `pty:close`（`TUI_ATTACH` 强制回收）；会话已 ended 后释放不恢复。

#### 5.1.2 开始时序

```mermaid
sequenceDiagram
    participant U as 用户(agent-web)
    participant A as agent-api
    participant R as Redis
    participant M as MongoDB
    participant C as controller-api
    participant G as agent-gear

    U->>A: beginSessionTerminalTakeover(sessionId)
    A->>A: 准入：归属 + 只读六场景 + readOnly + status=idling + protocolMode=ACP<br/>+ tuiAttachAvailable（在线/ptyAvailable/ptyFeatures.tuiAttach/命令非空/externalSessionId 满足模板占位）+ 队列无在途派发
    A->>A: 前置解析与校验（不落库/不改锁）：从 harnessconfigs 取 tuiAttachCommand → 占位符替换（acpSessionId=externalSessionId, cwd=worktreePath??cwd）→ argv/元字符/占位符残留复核 → acpSessionId 安全形态校验 → cwd 非空 → 资源进程域双重门控 → 预构造 claims（含 command）
    alt 前置校验失败
        A-->>U: 返回 session takeover is not available / COMMAND_INVALID（不挂起 ACP、不改锁、不签发令牌）
    else 前置校验通过
        A->>R: SET session:takeover:{sessionId} NX EX 1800
        A->>M: CAS Session.terminalTakeoverActive false→true（写 startedAt/leaseExpiresAt/takeoverPtyId）
        A->>C: session:command acp:suspend {requestId, sessionId}
        C->>G: Socket.IO acp:suspend
        G->>G: cancel(无在途) → SIGTERM 子进程 → 5s → SIGKILL<br/>不 closeSession / 不发 acp:stopped / 不改会话状态
        G-->>C: acp:suspend:result
        C->>R: 写 acp:suspend:{requestId}（EX 60）
        A->>R: 校验挂起成功
        alt 挂起失败
            A->>M: CAS active true→false + 清字段
            A->>R: DEL 租约
            A-->>U: 返回错误（不签发令牌、不启动 TUI；ACP 未被挂起）
        else 挂起成功
            A->>R: 签发 TUI_ATTACH 一次性 pty:token:{token}（claims 含 launchMode/takeoverPtyId/ptyId/resourceScopeId?/command）
            alt 令牌签发失败（Redis 异常）
                A->>A: 补偿：清锁 + 触发内部 acp:resume 恢复被挂起的 ACP<br/>（恢复失败收敛 ended+error，绝不留在假 idling）
                A-->>U: 返回错误
            else 签发成功
                A-->>U: SessionTerminalTakeoverPayload（session + ptyToken）
            end
        end
    end
```

#### 5.1.3 结束/兜底时序

```mermaid
sequenceDiagram
    participant U as 用户 / 浏览器
    participant A as agent-api
    participant R as Redis
    participant M as MongoDB
    participant C as controller-api
    participant G as agent-gear

    alt 用户点击返回 Chat（手动）
        U->>A: endSessionTerminalTakeover(sessionId)
        A->>C: pty:close {ptyId}（TUI_ATTACH，幂等；session:command/定向）
        C->>G: pty:close {ptyId}
        G->>G: SIGTERM 进程组 → 5s → SIGKILL / taskkill /T /F
        G-->>C: pty:exit（仅进程组完整退出后发出，含 launchMode/reason）
        C->>A: session:takeover { event:'pty_exit', ptyId, ... }
    else 浏览器断开 / 终端自身退出 / 进程错误
        C->>G: pty:close（浏览器断开，仅 TUI_ATTACH）
        G-->>C: pty:exit / pty:error（确认退出后）
        C->>A: session:takeover { event:'pty_exit'|'pty_error', ptyId, ... }
    else 超时 / 控制器离线
        A->>A: 扫描器命中（leaseExpiresAt < now / controller offline）
        A->>C: pty:close + 等待 session:takeover pty_exit（有界 8s）
    end
    A->>A: 等待 TUI 进程组退出确认（session:takeover pty_exit，按 ptyId 匹配，有界 8s）
    alt 8s 内未收到退出确认
        A-->>U: EndSessionTerminalTakeoverPayload { success:false, resumed:false, error:'TAKEOVER_CLEANUP_TIMEOUT' }<br/>保持 terminalTakeoverActive=true、不释放租约、绝不并发 acp:resume；可重试/扫描继续清理
    else 收到退出确认（或事件本身即退出确认）
        A->>M: CAS Session.terminalTakeoverActive true→false（按租约持有者，单一赢家）
        alt CAS 失败（已被其他事件释放）
            A-->>U: 幂等返回当前状态（不重复恢复/留痕）
        else 释放赢家
            A->>R: DEL session:takeover:{sessionId}；controller-api 已删 pty:bind:{ptyId}
            A->>A: 若会话仍有效且可恢复：状态 idling→connecting，复用既有 acp:resume 编排
            A->>C: session:command acp:resume（externalSessionId/cwd/mcpEndpoint/additionalDirectories/modelId/modeId/providersSync/resourceScopeId/context 同既有口径）
            C->>G: Socket.IO acp:resume
            G->>G: 拉起 ACP bridge + session/resume（v1 fallback newSession / v2 replayFrom）→ 回 acp:resume:result
            C->>M: 更新 Session.status=idling（现有 resume 成功路径）；失败 ended + error
            C->>A: session:status 回环
            A->>A: 追加系统 Notice（AcpMessage type=notice，direction=output）<br/>经既有 session:message/SSE 推送（至多一条）
            A-->>U: EndSessionTerminalTakeoverPayload { success:true, session, resumed, error? }
        end
    end
```

- **Notice 文案口径**：标题 `已结束终端接管`；描述区分退出方式（`浏览器断开自动恢复` / `终端退出自动恢复` / `已返回 Chat` / `接管超时自动恢复`）与恢复结果（`已恢复对话` / `恢复失败：<脱敏原因>`）；`metadata.source='terminal_takeover'`；使用既有 Notice canonical 载荷，不改 `AcpMessage` schema；不进入工作流节点产物/统计（notice 既有语义）。
- **与既有 `resumeSession` 编排复用边界**：接管结束恢复走内部恢复入口（不要求会话处于 `ended/disconnected`，允许从 `idling` 发起），但复用同一 `acp:resume` 载荷装配、在途门槛（防重复）、结果处理与失败终态语义；不改公开 `resumeSession` 的状态守卫（仍仅接受 `ended/disconnected`）。
- **写路径锁定范围**：`sendSessionMessage`（手动/队列派发/交接等所有 `addMessage` 入口）、`enqueueSessionPrompt`、`updateQueuedPrompt`、`removeQueuedPrompt`、`steerSession`、`dispatchQueuedPrompt`、`cancelGeneration`（接管期间无在途 prompt，按写路径统一拒绝 `session takeover is active`）、`revertSessionToCheckpoint`、`undoCheckpointRevert`、`setSessionMode`、`setSessionModel`、`setSessionConfigOption`、`forkSession`/`handoffSession`（源会话读取保持只读，但为避免运行期冲突，接管期间对源会话发起 fork/handoff 拒绝 `session takeover is active`）、`createSessionPtyToken`（普通 SHELL 令牌）。只读查询、SSE、导出、终止接管本身、列表/首页聚合不受限。
- **并发与竞争**：
  - 两个 `begin` 并发：Redis `SET NX` 只有一个成功；失败者返回 `session takeover is active`；CAS 条件 `terminalTakeoverActive:false` 二次保险；
  - `begin` 与 `end` 并发：以 CAS/租约持有者裁决，`end` 仅由持有者或归属者在 active=true 时释放；
  - `end`/`pty_exit`/扫描并发：CAS 单一赢家；输家幂等返回；Notice 仅赢家写一次（可再用 `metadata` 幂等键/状态检查保证）；恢复请求复用既有在途门槛防重复 `acp:resume`；
  - 控制器离线：controller-api 心跳超时离线 → agent-api 监听既有控制器离线事件/扫描，释放接管（CAS）并标记会话按既有 `disconnected`/`ended` 规则收敛；恢复在线后用户可按既有 resume 链路恢复。

### 5.2 受控命令模板与 PTY 启动安全设计

#### 5.2.1 占位符与模板解析

- 模板为 argv 数组：`[executable, arg1, arg2, ...]`，不存在 shell 字符串；执行时严格 `spawn(file, args)`（node-pty `spawn(file, args, options)`，**无 `shell` 选项/绝不经由 `/bin/sh -c`**）。
- 白名单占位符：
  - `tuiAttachCommand`：`{{acpSessionId}}`（替换为 `Session.externalSessionId`）与 `{{cwd}}`（替换为 `worktreePath ?? cwd`）；
  - `ptyCliCommand`：仅 `{{cwd}}`；
  - 占位符可整项出现（`{{cwd}}`）或嵌在单个参数内（`--resume={{acpSessionId}}`），替换结果始终作为**单个 argv 元素**传递，不再二次分词/展开。
- 解析与校验规则（保存期 admin-api、签发期 agent-api、执行期 agent-gear 三层同口径）：
  1. 数组非空（`tuiAttachCommand` 可空 = 不支持接管；`ptyCliCommand` PTY_CLI 必填）；0/1~20 项；第 1 项 trim 非空且 ≤256；后续项 ≤128；不得含空串、NUL、`\n`/`\r`；
  2. 逐项扫描 `{{...}}` 片段：仅允许白名单占位符，禁止嵌套/畸形；替换后检查不得残留 `{{`/`}}`；
  3. 可执行文件与静态文本禁止 shell 元字符 `; | & $ ` > <` 与换行/回车/NUL（占位符本身不在禁止范围；替换值由平台受信字段生成，替换后仍不经过 shell）；
  4. 替换值校验：`acpSessionId` 必须匹配安全形态 `^[A-Za-z0-9._:-]{1,256}$`（不满足则拒发/拒执行 `COMMAND_INVALID`）；`cwd` 必须等于服务端锁定目录且规范化后存在；不可由客户端输入参与任何模板参数（管理员仅静态配置模板 + 两个平台受信占位符）；
  5. 可执行文件不得为间接 shell 调用包装（管理员配置中 `sh`/`bash`/`cmd`/`powershell` 等解释器 + `-c`/`/c` 组合按保存期策略拒绝，错误 `command contains shell metacharacters` 或 `shell interpreter invocation is not allowed`）——避免管理员误配导致变相 shell 拼接；仅允许直接可执行 CLI 或包装脚本路径（受信管理员权限）。
- `agent-api` 读取合并后的 Harness 定义（`cloudworkloads` harness 只读镜像 + `harnessconfigs.tuiAttachCommand`；5 个保留内置 ACP key 只读 `harnessconfigs` 接管命令层，缓存策略沿用既有 60s 缓存失效/刷新事件），解析 `cwd`（`worktreePath ?? cwd`）并完成占位符替换后，对 `TUI_ATTACH` 将**已解析 argv 写入一次性令牌 claims 的 `command` 字段**（不下发浏览器），controller-api 消费令牌后原样下传给 agent-gear `pty:open`；agent-gear 仍重新执行规则 1~4 校验（不信任上游载荷）并强制使用 `payload.cwd`（不接受客户端目录）；`agent-web` 永不接收/发送命令模板内容（仅收派生布尔 `tuiAttachAvailable`）。`PTY_CLI` 启动命令由 `cli:start` 服务端事件直达 controller-api → agent-gear，不经浏览器与令牌 claims。
- 进程域：若会话绑定 `ResourceScope` 且 `ResourceScope.status='ACTIVE' && scope.controllerId === session.controllerId`，`acp:suspend` 释放的 ACP 进程与随后启动的 `TUI_ATTACH` / `PTY_CLI` PTY 均按既有 PTY 进程域钩子（`resolveScopeEnv` / `wrapCommand`）纳入同一 cgroup/进程域；不满足双重门控则按普通共享模式运行（与既有 PTY 一致）。

#### 5.2.2 启动与清理纪律

- 可执行文件存在性/可执行权限失败、cwd 不存在 → `SPAWN_FAILED` / `COMMAND_INVALID`，不进入 started；`begin` 路径下这些失败经 `session:takeover pty_error` → agent-api 自动释放并恢复 ACP（ACP 尚未挂起时前置校验即拦截；仅在已 `acp:suspend` 且令牌签发成功后才会出现 `pty_error`，此时由事件释放并恢复）；`cli:start` 路径下启动失败按会话启动失败口径清理。
- 进程清理统一 `killProcessTree` 语义：POSIX `detached:true` 进程组 SIGTERM → 5s 存活探测 → SIGKILL；Windows `taskkill /PID <pid> /T /F` + `process.kill` 兜底；ensure 无僵尸/孤儿进程；PTY_CLI 与 TUI_ATTACH 进程位于会话级注册表，controller 断连/重连/reconcile 时按既有「全量回收 PTY 进程组」语义回收（与 ACP 进程保留相反）。
- 环境变量：所有 PTY 入口统一经 `buildPtyEnv` 剔除 `SECRET_ENV_KEYS`（控制器 Key、模型 Key 等不得下发终端）；`PTY_CLI` 额外注入 Hook 相关变量（非敏感 endpoint/token，token 仅该会话进程可见）；`SHELL` 模式环境不变（不含 Hook 变量）。

### 5.3 轨道 B：PTY_CLI 会话与持久终端附着

#### 5.3.1 会话生命周期

```mermaid
sequenceDiagram
    participant U as 用户(agent-web)
    participant A as agent-api
    participant M as MongoDB
    participant C as controller-api
    participant G as agent-gear
    participant H as CLI Hook 接收器

    U->>A: createSession(harnessKey=PTY_CLI 的 Harness)
    A->>A: 归属 + 租户可见性（visibleFilter）+ 工作目录 + Controller 校验；protocolMode 快照=PTY_CLI
    A->>A: 控制器能力门控 ptyAvailable && ptyFeatures.ptyCliHook；云容器路径校验 host harnessKeys ∪ container harnessTypes（本地控制器按租户可见定义）
    A->>A: 解析 ptyCliCommand（{{cwd}} 替换）、argv 复核、资源进程域双重门控
    A->>M: 创建 Session(status=connecting, protocolMode=PTY_CLI, activePtyId=null)
    A->>C: session:command cli:start {requestId, sessionId, cwd, command, hookEnvName, resourceScopeId?}
    C->>G: Socket.IO cli:start
    G->>G: 复核 argv/cwd/能力；启动 cli-hook-server 会话绑定（随机 route/token）
    G->>G: node-pty.spawn(command[0], command[1..], {cwd, env: buildPtyEnv + HOOK vars, cols/rows})
    G-->>C: cli:start:result {success, ptyId, cwd}（ptyId={sessionId}:{uuid} 由 agent-gear 首次分配）
    C->>M: 原子写 Session.status=idling、activePtyId=ptyId、statusSeq；发布 session:status（含 protocolMode）
    C->>A: session:status 回环（SSE）
    U->>A: createSessionPtyToken(sessionId)（PTY_CLI；attach=true，ptyId=activePtyId）
    A-->>U: SessionPtyToken {token, endpoint, ptyId, launchMode=PTY_CLI, attach=true}
    U->>C: Socket.IO /pty 握手 auth.token
    C->>C: GETDEL pty:token；写入/校验 pty:bind:{ptyId} 与 claims；多标签最新赢家替换旧连接
    U->>C: pty:open {ptyId, cols, rows}
    C->>G: 默认命名空间定向 pty:open {ptyId, sessionId, cwd, cols, rows, launchMode=PTY_CLI, attach=true}
    G->>G: 命中已有会话级 PTY → 附着，发送有界回放缓冲
    G-->>C: pty:started {attached:true, replayBytes, ...} + pty:data（回放）→ 实时流
    C-->>U: pty:started / pty:data / 实时双向流
    H->>G: 外部 CLI POST $ZAG_HOOK_ENDPOINT + Bearer $ZAG_HOOK_TOKEN（仅本机回环/UDS）
    G-->>C: cli:hook:status（经认证 socket）
    C->>M: controller-api 校验后同一入口 CAS 写 status/statusSeq/cliAttention* 并发布 session:status
    C->>A: session:status 边沿（cliAttentionEdge='entered'/'left'）→ 待办/通知
```

- **`ptyId` 由 agent-gear 在 `cli:start` 首次分配**（`{sessionId}:{uuid}`，`cli:start:result.ptyId` 为准）；controller-api 原子写入 `Session.activePtyId` 后才可签发 `createSessionPtyToken`（前端在 `Session.status` 进入 `idling/running` 后申请；`connecting` 阶段申请返回 `cli session is not running`，SSE 状态收敛后重试）。一个 PTY_CLI 会话至多一个会话级 `activePtyId`（重启/恢复生成新 `ptyId`、旧绑定清理）。
- **本地/云发现与准入**：`AcpCapability` 目录条目扩展 `protocolMode`/`displayName`/`tuiAttachAvailable`，`acpCapabilities` 按请求租户 `visibleFilter` 过滤存在工作负载行的条目（5 个保留内置 ACP key 恒可见）；本地控制器经 `controller-api` 默认命名空间 `harness:specs` 同步全部 `cloudworkloads(workloadKind='harness')` 行（不含 5 个保留内置 ACP key），agent-gear 按无 shell 方式基于 PATH/`PATHEXT` 探测 `ptyCliCommand[0]` 可执行性（或受信 `probeCommand`）得到 `available`；保存/刷新后 `acp:capability:{controllerId}` 缓存失效（本地 sync 成功后 controller-api 清理 / `acp:capability:invalidate` 命令）；云容器沿用 `/worker` 已安装集合 + `host harnessKeys ∪ container harnessTypes` 白名单；`createSession` 对 PTY_CLI 同时校验 `Controller.ptyAvailable && Controller.ptyFeatures.ptyCliHook` 与共用 PTY 并发配额（见 §5.3.2），不满足返回可读错误并清理启动失败会话。
- PTY_CLI 会话的 `resumeSession`（仅 `ended/disconnected` 允许，沿用既有守卫）：清空旧 `activePtyId`，状态 `connecting`，经 `cli:start` 重新启动 CLI（新 `ptyId`、新 Hook 令牌）；成功 `idling`，失败按既有 resume 失败终态。`closeSession`/`deleteSession`：先 `cli:stop`（等待 ack）→ 清 `activePtyId` → 会话 `ended`/删除；未 ack/控制器离线时保留待回收标记由既有控制器断开全量回收兜底。
- PTY_CLI 会话的 Chat 写路径：`sendSessionMessage` / 队列 / 模式模型设置 / 回滚到轮次等统一拒绝并返回可读提示（如 `terminal cli session does not support chat input`）；前端以全屏终端 + 快捷提示词栏替代 Chat 输入。
- PTY_CLI 会话的能力边界：不参与 ACP `processPrompt` 轮次快照捕获，因此不产生自动 `SessionCheckpoint`，也不提供 `revertSessionToCheckpoint`/`undoCheckpointRevert`（统一按 Chat 写路径拒绝）；顶栏 Checkpoint 入口保留并展示空态/能力不可用说明（「终端 CLI 会话不支持自动轮次快照」）；Git 变更（#722，含暂存/提交/推送/PR）与应用预览入口保留（均按既有只读/权限校验与会话运行目录口径执行，只读/不可用场景按既有规则拦截）；`tuiAttachAvailable=false`（PTY_CLI 不允许配置 `tuiAttachCommand`），不提供额外普通 Shell 临时终端入口（避免与 PTY_CLI 会话级进程并发写同一目录）；状态徽章由 Hook 状态驱动。

#### 5.3.2 持久 PTY、附着与回放

- agent-gear 内部区分三类 PTY 生命周期：
  | launchMode | 进程归属 | 浏览器断开/`pty:close` | 空闲回收 | 结束回收 |
  |---|---|---|---|---|
  | `SHELL`（既有） | 单连接临时 | 立即回收 | 30 分钟（既有） | 会话 ended / 控制器断开 |
  | `TUI_ATTACH`（轨道 A） | 接管会话临时 | 立即回收 → `pty:exit(client_disconnected)` → 自动释放接管恢复 | 30 分钟（→ `idle_timeout` 自动释放恢复） | 结束接管 / 会话 ended / 控制器断开 |
  | `PTY_CLI`（轨道 B） | 会话级持久 | 仅分离连接，不回收 | 不按无输入空闲回收（CLI 可长驻等待任务；运行态由 Hook 表达） | 会话 ended / `cli:stop` / CLI 退出 / 控制器断开/重连 reconcile 全量回收 |
- 回放：agent-gear 维护每 PTY_CLI 进程的 64 KiB 环形原始字节缓冲（仅内存、不落盘）；回放起点向前回退至最近安全边界（≤4 KiB 内最近 `\n` 或 ESC 序列起点），避免从转义序列中间开始；前端附着时先执行 `term.reset()` + 清屏再写入回放快照，随后接续实时 `pty:data`，允许边界少量重复但保证不丢且画面一致。
- **多标签/并发附着（单活跃查看者、最新赢家）**：同一 `PTY_CLI` `activePtyId` 的多个 `/pty` 连接以最新握手/`pty:open` 为当前查看者，controller-api 更新 `pty:bind:{ptyId}.socketId` 并向旧连接发 `pty:error { code:'ATTACH_REPLACED' }` 后断开；旧连接 `disconnect` 处理器以 `socketId === bind.socketId` 守卫，不发送 `pty:close`、不清理新绑定、不影响会话级进程；新连接直接附着并回放，不重新 spawn；`TUI_ATTACH` 始终一连接一令牌（无多标签替换语义，断开即自动释放接管恢复）。
- **并发配额**：`PTY_CLI` 与 `SHELL`/`TUI_ATTACH` 共用单控制器 8 并发（`PTY_MAX_PER_CONTROLLER`），单会话 `SHELL`≤2、`TUI_ATTACH`≤1、`PTY_CLI`≤1；`PTY_CLI` 进程不按空闲回收但持续占 1 配额，达上限时 `cli:start` 失败 `PTY_LIMIT_CONTROLLER`（`pty limit exceeded`）并清理启动失败会话、返回可读提示；释放时机仅 CLI 退出/会话关闭/控制器断开。
- `pty:open` 附着时 `ptyId` 必须匹配 `Session.activePtyId`、令牌 claims 与 `pty:bind:{ptyId}`（controller-api 唯一写入/校验）；若会话 PTY 已存在但尚未收到 `pty:started`（启动瞬间），controller-api 可短暂排队等待 `cli:start` 结果（有界等待 10s，超时返回 `CLI_SESSION_NOT_RUNNING`）。`pty:bind` 在 `pty:exit`/`pty:error`/`cli:stopped`/会话关闭/控制器离线时由 controller-api 删除。
- 状态写入（**controller-api 同一入口 CAS 原子维护 `status`/`statusSeq`/`activePtyId`/`cliAttention*` 并发布 `session:status`**）：`cli:start:result` 成功 → `connecting → idling` + 写 `activePtyId`；CLI 自行正常退出（`pty:exit` 无 error）→ `ended` 无 `error` + 清 `activePtyId`（按既有「用户主动停止/正常结束」口径不入站完成通知）；CLI 异常退出（`pty:exit` 带 error 或 `cli:start` 失败）→ `ended` + `error` + 清 `activePtyId`（按既有失败边沿入站）；`cli:stopped`（用户关闭会话）→ `ended` 无 `error` + 清 `activePtyId`；所有 `ended` 同步清 `cliAttentionActive` 并收敛待办。

#### 5.3.3 轨道 B 状态映射与 `session:status` 边沿

- controller-api 是 `Session.status` 与 `cliAttentionActive/Seq/Message` 的唯一写方（`cli:hook:status`、`cli:start`、`pty:exit`、`cli:stopped`、会话关闭均经同一 Session 状态写入口：CAS + `statusSeq` 单调生成 + 同步更新 controller-api Session 镜像 + 发布 `session:status`）；agent-api 只读投影并驱动 SSE / 队列 / 待办。
- PTY_CLI 会话与工作流：通用 `createSession` 路径支持 PTY_CLI（沿用既有 Harness 可见性/控制器能力校验）；工作流节点创建 PTY_CLI Harness 会话时按既有节点 start/resume 流程下发 `cli:start`，`cli:start:result` 成功收敛 `connecting→idling` 视为节点启动成功，无 ACP 消息产物（节点产出以工作区文件/终端行为为准），不新增节点类型；`promptCompleted` 边沿（hook `idle`）复用既有完成/空闲等待语义；若节点配置的 Harness 不可见或控制器不支持 `ptyCliHook`，沿用既有启动失败处理（节点失败/重试口径）。本提案不改变工作流节点类型与状态机。
- agent-api `session-lifecycle-subscriber` 处理 `session:status`：
  - 既有逻辑：对 `protocolMode='PTY_CLI'` 会话，队列派发器/纠偏服务必须跳过（无 Chat 消息输入；`SessionQueuedPrompt` 也不允许入队）；`cancelGeneration` 拒绝；`notifySessionIdled` 由 `promptCompleted:true` 触发时照常（工作流节点/空闲等待）。
  - **关注待办（独立旁路，不阻塞状态主链路）**：`status==='running' && requiresAction===true && cliAttentionEdge==='entered' && protocolMode==='PTY_CLI'` → 调 `TodoService.createCliAttentionTodo({ userId: session.userId, sessionId, attentionSeq: cliAttention.seq, message })` 创建 `cli_attention_request` 待办（强类型 `cliAttentionData` 子文档，幂等键 `uniq_todo_cli_attention` `{userId, 'cliAttentionData.sessionId', 'cliAttentionData.attentionSeq'}` partialFilter `type='cli_attention_request'`；E11000 回读 `created:false` 不重复发通知；**不设置 `expiresAt`** 防 MongoDB TTL 索引物理删除）；`cliAttentionEdge==='left'` 或 `idling`/`ended`/`removed`/`disconnected` → 按 `{userId, tenantId?, type:'cli_attention_request', resolution:null, 'cliAttentionData.sessionId': sessionId}` CAS `resolution:'accepted'` 收敛未完结待办（仅实际迁移者推 SSE/唤醒）；通知派发时因待办已非 PENDING 被既有消解判定 `SKIPPED`；
  - `TodoService` 创建待办后沿用 `todo.created` 统一入站（`NotificationEventPublisher.enqueue`，`TODO_TYPE_TO_CATEGORY` 追加 `cli_attention_request: 'CLI_ATTENTION_REQUEST'`，eventId `todo:<todoId>`，标题「终端 CLI 需要关注」、摘要为 `cliAttentionMessage` 控制字符剥离/截断 ≤200、深链 `/sessions/<sessionId>`、data `{sessionId,todoId}`，不含终端原文），既有 `NotificationWorker` 投递 Web Push/Webhook（5 分钟通知时效窗口，纳入 `INTERACTIVE_CATEGORIES`，Web Push urgency=high；免打扰/在线抑制沿用既有作用面）。
- 会话 `needs_attention` 时首页状态灯：GraphQL `Session.cliAttentionActive` / `cliAttentionMessage` 为 agent-api 只读投影（来自 controller-api 持久字段，轮询刷新后仍可展示状态灯与摘要；既有 ACP 会话恒 false/null）；SSE `status` 同时透传 `requiresAction` 与 `cliAttention`（`{ seq, message }`）。首页状态灯沿用既有状态语义 Token（需要关注使用 `--warning`），只展示纯文本摘要（控制字符已剥离、超长截断）。
- 通知类别计数与偏好：`TodoService` 5 类待办（permission / elicitation / harness_login / workflow_intervention / cli_attention_request）；`NotificationCategory` **10→11**（新增 `CLI_ATTENTION_REQUEST`，默认开启）；`NotificationPreferences.categories` 恒返回/写侧严格全量覆盖 11 类（`updateNotificationPreferences` 校验不得放宽；缺失类别读侧归一默认开启，旧前端必须更新 Codegen）；`contracts/notification-webhook.md` 同步 11 值枚举与深链/脱敏口径（见 §3.2.2）。

### 5.4 CLI Hook 服务器设计（agent-gear）

```mermaid
flowchart LR
    CLI["受控 PTY CLI 进程<br/>env: ZAG_HOOK_ENDPOINT / ZAG_HOOK_TOKEN"] -->|POST + Bearer token<br/>127.0.0.1 ephemeral port<br/>或 Unix Socket| SRV["cli-hook-server<br/>随机 route + token 常量时间校验<br/>限流 / body ≤16KiB / 超时 2s"]
    SRV -->|校验通过| MAP["会话绑定表<br/>sessionId ↔ ptyId ↔ tokenHash ↔ seq"]
    MAP -->|状态归一 + seq| UDP["Socket.IO 上游"]
    UDP -->|cli:hook:status| CAPI["controller-api<br/>会话归属/形态/ptyId/seq 校验"]
    CAPI -->|写 Session.status + statusSeq| MDB[(MongoDB sessions)]
    CAPI -->|发布 session:status| BUS["Redis Pub/Sub session:status"]
    BUS -->|订阅| AAPI["agent-api<br/>SSE / 待办 / 通知出站"]
    SRV -->|非法请求| REJ["400/401/403/404/413/429<br/>不泄露存在性；不记 body/token"]
```

- 设计要点：
  - 单控制器单监听实例（懒启动，首个 PTY_CLI 会话时启动；最后一个 PTY_CLI 会话结束可保持或关闭）；默认 loopback `127.0.0.1` + 系统分配端口；UDS 可选路径位于 `TMPDIR/zag-cli-hook-<pid>.sock`（权限 0600，启动清理旧 sock）；不监听 `0.0.0.0`，不开放 CORS，不注册外网端点。
  - 会话绑定表位于 agent-gear 内存：`sessionId → { ptyId, routeId, tokenHash, seq, startedAt, lastHookAt }`；`ZAG_HOOK_TOKEN` 明文仅用于注入环境，校验比较使用 `timingSafeEqual(sha256(provided), tokenHash)`；进程退出/`cli:stop` 立即删除绑定并递增路由失效；重连/重启后旧 route/token 失效（返回 404/401 统一不泄露）。
  - 接收器解析 body（≤16 KiB）、校验 `status` 枚举、`message` 字符串（≤500，剥离控制字符 `\u0000-\u001F\u007F` 转空格/删除）、`seq` 整数单调（缺省使用本地 seq++）；每会话限流 60 次/分钟（令牌桶/滑动窗口内存实现，超限 429）。
  - 状态上报走既有 controller socket：agent-gear `socket.emit('cli:hook:status', payload)`（默认命名空间）；断连期间 Hook 上报仍返回 204，本地仅保留每会话**最新状态快照**（不累积历史）；连接恢复后至多补报一次最新状态（带 `seq`），若会话已被平台结束则补报被 controller-api 校验拒绝并丢弃。
  - 安全：不记录 body 原文、token、endpoint route（日志只记 sessionId/ptyId/status/seq/结果码）；不向 CLI 返回内部状态；接受 `message` 仅作展示（前端/通知转义/纯文本渲染；不写入日志明文）。`contracts/observability.md` 新增 REDACT 字段（`hookToken`、`ZAG_HOOK_TOKEN`、`authorization`、`x-zag-hook-token`、`ptyToken`）并在 `packages/observability` 单源同步（下游实现）。
- 状态边沿与恢复：
  - Hook 仅上报状态，不提供输入/审批通道；`needs_attention` 表示 CLI 等待人工操作（用户在终端界面处理）；离开 `needs_attention` 由下一次 `running`/`idle` 上报驱动；若 CLI 不支持离开上报，由用户在该终端输入或 CLI 退出触发下次上报/会话结束收敛。
  - 若 CLI 从不接入 Hook：会话保持 `cli:start` 成功后的 `idling`（或由用户操作/进程退出驱动 ended），无 `running`/`needs_attention` 状态变化；管理员配置 `hookEnvName` 仅适用于读取自定义环境变量名的 CLI。

### 5.5 前端双轨设计

#### 5.5.1 `apps/agent-web`

- **能力与状态数据来源**：`Session.protocolMode`、`Session.terminalTakeoverActive`、`Session.tuiAttachAvailable`、`Session.ptyAvailable`（既有派生）、`Session.cliAttentionActive/cliAttentionMessage`（agent-api 只读投影）、`Controller.ptyAvailable` 与 `Controller.ptyFeatures`；新建会话选择器消费 `acpCapabilities`（`protocolMode`/`displayName`/`available`/`tuiAttachAvailable`，已按租户可见性过滤）。前端不在客户端拼装或存储命令模板。
- **结构化会话顶栏**：
  - 当 `tuiAttachAvailable` 为 true 且未接管、`status==='idling'` 时展示「在终端接管（TUI）」按钮；控制器 `ptyAvailable === false` 或 `ptyFeatures.tuiAttach === false` 时隐藏或置灰并给出原因（`title`/aria 说明）；只读时置灰并提示无权限；`Hosted` 会话不展示。
  - 接管中（`terminalTakeoverActive===true`）主区渲染接管视图：顶部固定横幅（文案如「正在终端接管中 · 返回 Chat 可恢复对话」+「返回 Chat」按钮）；主区复用 `InteractiveTerminalPanel`（props 扩展 `launchMode` / `attach`，接收 `beginSessionTerminalTakeover` 返回的 token/ptyId/endpoint/cwd）；Chat `InputBox` 锁定（禁用发送与附件/语音/模型切换等写控件，并显示「终端接管中，返回 Chat 后可继续对话」提示）；队列/回滚等写入口禁用。点击「返回 Chat」调用 `endSessionTerminalTakeover`，展示恢复中状态；成功后退出接管视图回到 Chat 并刷新消息（Notice 由 SSE/拉取自然出现）；失败展示错误提示与重试/状态说明。
  - 终端事件：`pty:exit`/`pty:error` 到达时（例如终端内退出或浏览器断线重连后）展示退出/错误提示并自动回到 Chat/刷新会话状态；`TAKEOVER_NOT_ACTIVE`、`TAKEOVER_CLEANUP_TIMEOUT`（返回 Chat 清理超时提示可重试）、`ATTACH_REPLACED`（PTY_CLI 其他页面接管查看提示）、`COMMAND_INVALID`、`LAUNCH_MODE_MISMATCH` 等错误码按 `lib/pty-errors.ts` 文案映射（新增项单一出处）。
- **PTY_CLI 会话视图**：
  - 当 `protocolMode==='PTY_CLI'` 时 `SessionView` 走全屏终端布局：主区 `InteractiveTerminalPanel`（`launchMode=PTY_CLI`，`attach=true`；会话进入可运行状态后申请 `createSessionPtyToken`；断线重连重新申请令牌附着，复用既有令牌自动补签/重开逻辑扩展 `attach` 分支）；不渲染 Chat `MessageList`/`InputBox`。
  - 顶栏保留：标题/状态徽章（运行中 / 空闲 / 需要关注）、Git 变更入口（#722，带角标）、Checkpoint 入口（#721，空态/不可用说明）、应用预览入口（既有 `SessionPreview`/分栏，按会话能力门控）；移动端沿用响应式规则（窄屏折叠/全屏终端优先）。
  - 底部可选快捷提示词输入栏（QuickPromptBar）：文本输入 + 发送（向 `/pty` 发送 `text + '\r'`，多行保留换行后再追加 `\r`；UTF-8 base64 经 `pty:data`）；听写按钮复用既有 `InputBox` 语音听写 hook/组件能力，听写完成自动填入并可一键发送；发送后清空输入；输入栏可折叠/隐藏；不写入 `AcpMessage`、不调用队列 mutation。禁用/只读场景隐藏。
  - `needs_attention`：状态徽章切为警示（复用 `--warning` 语义与状态词表），顶栏/终端上方展示摘要文案（`cliAttentionMessage`，纯文本截断）；离开后自动清除。
- **通知偏好页面**：`NotificationPreferences` 类别列表新增「终端 CLI 需要关注」开关（11 类），保留既有布局与默认开启状态；站内 `TodoListPanel` 展示 `cli_attention_request` 条目（标题、摘要、会话链接），点击直达对应会话终端；已收敛/已读样式沿用既有。
- **UI 规范**：遵循 `ui-ux-standards.md`（最小 12px 字号、中文文案一致、OKLCH 语义 Token、溢出防御 `min-w-0`/`wrap-anywhere`、暗色终端表面 `--terminal-bg`、禁止 Emoji 图标）；终端容器全屏布局使用 `min-h-0` + `flex-1` 防溢出；移动端保持可用（全屏终端 + 底部快捷输入）。

#### 5.5.2 `apps/admin-web`

- `HarnessConfigsPage` 与 `CloudWorkloadsPage`（Harness 工作负载表单）增量：
  - **`HarnessConfigsPage`（Harness 配置页）**：对任意已知 Harness（内置 3、保留内置 5 个 `claude_code`/`codex`/`github_copilot`/`gemini_cli`/`mimo_code`、自定义 harness 工作负载）展示并维护「原生终端接管命令」argv 编辑器（add/remove 行、首项可执行文件、占位符提示 `{{acpSessionId}}` / `{{cwd}}`，空 = 不支持接管）；PTY_CLI 形态下该编辑器禁用并显示「终端 CLI 形态不支持接管命令」；`compactCommand` 既有维护不变；
  - **`CloudWorkloadsPage` Harness 工作负载表单**：自定义 harness 工作负载可选运行形态（结构化会话 ACP 默认 / 终端 CLI PTY_CLI）；ACP 形态展示结构化启动命令/参数/探测命令；PTY_CLI 形态展示「终端 CLI 启动命令」argv 编辑器（必填，提示 `{{cwd}}`）与可选「Hook 环境变量名」（占位提示 `ZAG_HOOK_ENDPOINT`），结构化启动命令可留空并说明不参与启动；内置预设工作负载（`isPreset=true`）运行形态锁定 ACP 只读展示，命令不可变保护沿用既有；
  - 表单服务端校验错误逐字段映射展示（沿用既有 `WorkloadFormDialog`/`HarnessConfigsPage` 错误呈现模式与浏览器测试约定）；保存后刷新列表与缓存（触发 `harness:specs` 刷新与本地控制器同步）；不改可见性表单。
- 列表展示形态徽标与接管支持标记（如「支持终端接管」）；不暴露原始命令到非管理员页面。

### 5.6 权限、只读与降级兼容设计

- **权限**：沿用 `assertAdmin`（admin 配置）、会话归属 `actorFilter`/tenant/workspace-scope（用户操作）、`assertControllerWritable` 只读六场景、`context.readOnly` 全局工作区只读。轨道 A：`begin` 走全部只读校验；`end` 在 `terminalTakeoverActive=true` 时允许归属者清理（即使会话已只读/ended，避免死锁），清理仅释放标记 + 通知 controller 回收，不恢复对话、不写业务字段与 Notice；`Session.tuiAttachAvailable` 在 `readOnlyReason` 非空时为 false。轨道 B：创建/恢复/令牌/关闭全部沿用只读校验；PTY_CLI 会话 Chat 写路径拒绝；Hook 状态由 controller-api 服务写入，属系统状态通路（不受用户只读拦截，但继承会话归属/租户校验）。
- **能力门控矩阵**：

| 条件 | 接管入口（ACP） | PTY_CLI 会话创建/启动 | Hook 状态 |
|---|---|---|---|
| `Controller.ptyAvailable=false`（旧控制器/node-pty 缺失） | 隐藏/置灰提示「当前控制器不支持终端能力」；`begin` 拒绝 | 创建时拒绝/创建失败提示不可用，不落幽灵会话 | — |
| `ptyAvailable=true`，`ptyFeatures.tuiAttach=false` | 隐藏/置灰提示需升级控制器；`begin` 拒绝 `session takeover is not available` | — | — |
| `ptyAvailable=true`，`ptyFeatures.ptyCliHook=false` | — | 拒绝创建/启动提示需升级控制器（`pty cli hook is not supported by controller`） | 旧控制器无此能力 |
| `protocolMode=PTY_CLI` 会话 | 不显示接管（已终端形态） | 正常 | 正常（需 `ptyCliHook`） |
| `protocolMode=ACP` 会话 | 依 `tuiAttachCommand` 是否非空 | 不适用 | 不适用 |
| 只读/全局只读/非归属 | 入口置灰或隐藏；调用拒绝；已有接管允许归属者结束清理 | 拦截写入/启动/令牌 | 不改变权限 |
| `Hosted` 会话 | 不显示 | 不适用 | 不适用 |

- **旧版兼容**：`register` 缺 `ptyFeatures` → Controller 字段归一 false；旧 agent-gear 忽略 `harness:specs` 新字段（本地控制器全量同步由 `controller-api` 标准连接承载，不破坏云容器 `/worker` 通道）；旧 admin 客户端读 `HarnessConfig` 新增非空字段需兼容（GraphQL 向后兼容：新增字段不破坏旧查询；旧 mutation 调用 `upsertHarnessConfig` 不传 runtime 保持现有运行配置，compactCommand 行为不变）；`NotificationPreferences` 写侧严格 11 类全量覆盖（旧客户端未更新前调用会收到 `categories must cover all 11 notification categories without duplicates`，不静默放宽），读侧对存量缺失类别归一默认开启；`TodoItem.data` 类型保持不变，新增 `cliAttentionData` 可空字段；`TodoType` 补齐 `workflow_intervention`。
- **零回归**：所有新增逻辑以 `protocolMode`、`ptyFeatures`、`tuiAttachCommand` 非空、`terminalTakeoverActive` 等条件收敛；既有 ACP 会话未配置新字段时行为逐字不变；内置预设 ACP 工作负载不可切换 PTY_CLI；5 个保留内置 ACP key 仅开放 `tuiAttachCommand`/`compactCommand` 配置，其探测/启动/模型下发路径不变；PTY_CLI 待办不写 `expiresAt` 不触发 TTL 物理删除。


## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| Harness 运行配置存储与 `tuiAttachCommand` 归属 | 全部字段放 `cloudworkloads`（5 个保留内置 ACP key 无行无法配置接管） / 全部放 `harnessconfigs`（工作负载校验与探测脱节） | 单字段单写方：`cloudworkloads` 存 `protocolMode/ptyCliCommand/hookEnvName`（仅自定义 harness 可变形态，内置预设锁定 ACP）；`harnessconfigs` 增 `tuiAttachCommand` 覆盖任意已知 key（含 5 个保留内置 ACP CLI），`HarnessConfig` 聚合读模型 | **B** | 不改内置 ACP 探测/启动/模型下发与不可变保护，同时覆盖需求点名的 Claude Code / Codex；`tuiAttachCommand` 与形态解耦；避免双写漂移；`harness:specs` 由同一合并口径装配 |
| `harness:specs` 非法项处理与保留内置 5 key | 事件通道任一项非法整包拒绝并失败 / 把 5 个保留内置 key 塞入动态 specs | 顶层非法整包拒绝；数组内单项非法跳过并 warn、合法项仍原子替换；`ZAG_HARNESS_SPECS` 保持整体非法回退 `[]`；动态 specs 仅含 `cloudworkloads` harness 行，5 个保留内置 key 由 `AcpDetector` 静态内置并提供 `tuiAttachCommand` 独立覆盖层 | **B** | 避免单个管理员误配拖垮全部动态 Harness；保留内置 key 无工作负载行且硬填会触发 `normalizeSpec` 失败/覆盖 `getSpawnerConfig` 内置映射 |
| 轨道 A 挂起原会话 | 复用 `acp:stop`（会结束会话） | 新增 `acp:suspend`（不 closeSession、不发 `acp:stopped`、不改状态） | **B** | `acp:stop` 语义是结束会话并发布 ended；接管需要保留 `externalSessionId` 且可 `acp:resume` 无损恢复，必须分离语义 |
| TUI 接管命令来源 | 前端/管理员/用户输入经 `pty:open` 下发 | agent-api 按 Harness 模板替换占位符后下发 argv，controller-api 透传、agent-gear 复核，客户端永不接触命令 | **B** | 最小权限与命令注入防线；三层校验（保存/签发/执行）；前端只拿派生布尔 |
| 命令执行方式 | 拼接 shell 字符串 / `shell:true` | argv 数组直接 spawn（node-pty），保存/执行双层拒绝 shell 元字符与解释器 `-c` 拼接 | **B** | 与既有 Git/Workbench 执行纪律一致，杜绝注入 |
| 轨道 A 互斥与租约存储 | 仅 Redis 锁（进程重启/Redis 丢失即失锁） | Redis `session:takeover:*` 租约 + Mongo `Session.terminalTakeoverActive` 持久化标记 + 30s 扫描兜底 | **B** | 读写入口需要稳定权威标记（队列/写路径校验不依赖 Redis 可用性）；双写+扫描保证可观测与自愈 |
| 接管期间写路径拦截 | 前端禁用即可 | 服务端所有写路径统一拦截 + 前端禁用/提示 | **B** | 防绕过与多端并发；与既有只读写路径统一在 `assertSessionWritable`/服务层入口收敛 |
| 轨道 A TUI 进程生命周期 | 会话级持久（同 PTY_CLI） | 连接级临时（浏览器断开即回收并发 `session:takeover` 触发自动释放恢复） | **B** | 接管是临时协同状态，须保证 ACP 与 TUI 不同时活跃；断连自动回到 Chat 符合产品兜底要求 |
| 轨道 B PTY CLI 进程生命周期 | 连接级临时（关页即杀 CLI 任务） | 会话级持久（浏览器断开仅分离；重连经新令牌附着 + 有界回放 64KiB） | **B** | CLI 任务可能长时间运行，用户离开页面不应中断；Hook 状态与离席通知依赖进程持续运行 |
| PTY_CLI 持久进程空闲策略 | 沿用 30 分钟无输入回收 | 不按无输入空闲回收，仅 CLI 退出/会话关闭/控制器断开回收 | **B** | 终端 CLI 长任务可能长时间无输入等待；状态由 Hook 表达；30 分钟无输入回收会误杀任务 |
| PTY_CLI 状态映射 | 新增 `SessionStatus.needs_attention` 枚举 | 复用 `running + requiresAction` 元信息 + 新增 `TodoType.cli_attention_request` / `NotificationCategory.CLI_ATTENTION_REQUEST` | **B** | 保持 GraphQL `SessionStatus` 向后兼容（同 ACP requires_action 既有口径）；离席通知需新类别避免误归到权限/完成类 |
| Hook 传输与鉴权 | 复用 HTTP 公网 / 轮询文件 / 复用 ACP 通道 | agent-gear 本机 loopback HTTP（可选 UDS）+ 每会话一次性随机 `ZAG_HOOK_TOKEN` 常量时间校验；上游经既有认证控制器 socket 上报 | **B** | 不暴露公网、不落库、不依赖 CLI 适配；令牌仅注入受控 PTY 环境，controller-api 再做会话归属/ptyId/seq 校验 |
| Hook 状态失败语义 | Hook 不可用降级为无状态运行 | Hook 启动失败即中止 `cli:start`（`HOOK_UNAVAILABLE`），不静默降级 | **B** | 状态灯与离席通知是轨道 B 核心承诺；静默无状态会让托管会话永久显示失真 |
| 能力门控 | semver 版本比较 | `register.ptyFeatures` 白名单布尔能力位（旧缺省 false） | **B** | 与现有 `ptyAvailable`/`resourceScopeCapabilities` 同一模式，无版本耦合、天然前向兼容 |
| PTY CLI 会话的 Chat/队列能力 | 保留 Chat 输入映射到终端 | 不支持 Chat 消息/队列/模式模型设置；输入经终端与快捷提示词；`sendSessionMessage` 等拒绝 | **B** | 避免把终端字节错误纳入 ACP 结构化消息/队列/计费语义；架构红线明确 |
| 会话协议形态变更 | 修改 Harness 即时影响所有会话 | `Session.protocolMode` 创建时快照，配置修改仅影响后续新建会话 | **B** | 运行中形态切换会造成状态/进程不一致；快照保证会话语义稳定与可回滚 |
| 本地控制器 Harness 发现与缓存失效 | 仅云容器 `harness:specs`（本地控制器永远只见内置项） / 本地控制器拉取不经认证 / 依赖 1h 能力缓存 | agent-api 经 `session:command` `harness:specs:sync` → controller-api 默认命名空间 emit 全部 `cloudworkloads(workloadKind='harness')` 行定义（内置 3 + 自定义 harness；不含 5 个保留内置 ACP key；与云 `/worker` 同 schema、分通道不冲突）；`AcpCapability` 扩展并按租户 `visibleFilter` 过滤；保存/刷新成功与 `harness:specs:result` 后以 `acp:capability:invalidate` 清 `acp:capability:{controllerId}` 缓存 | **B** | 本地控制器不连 cloud-controller 必须补通道；保留内置 5 key 由 AcpDetector 静态映射（不塞入动态注册表避免 normalize/覆盖）；缓存即时失效保证 PRD「保存后无需重启即可选」承诺 |
| PTY_CLI 探测方式 | 复用 `command -v` 拼接 shell / 仅当前目录 `fs.access`（PATH 内裸命令名误判不可用） | 配置 `probeCommand` 走既有受信探测；否则纯 Node 无 shell 解析 `ptyCliCommand[0]`：含路径分隔符直接 `stat.isFile()+fs.access(X_OK)`，裸命令名遍历 `PATH`（Windows 结合 `PATHEXT`）逐项 `stat.isFile()+fs.access(X_OK)`，不执行 CLI 参数 | **B** | 避免 shell 拼接与启动副作用；正确命中 PATH 中的裸命令名（aider/goose 等）；PTY_CLI 无 `acpCommand` 时 `normalizeSpec` 不再要求 `command`；`--version` 可由管理员通过 `probeCommand` 显式配置 |
| PTY_CLI 并发配额 | 独立配额不受上限 / 不占配额 | 与 `SHELL`/`TUI_ATTACH` 共用单控制器 8 并发，`PTY_CLI` 会话级进程占 1 配额（不空闲回收），超限 `PTY_LIMIT_CONTROLLER` 明确失败 | **B** | 防止持久终端无限占用控制器资源；配额与既有能力口径一致，失败提示明确、无半启动会话 |
| `TodoItem` 承载关注待办与 TTL | 复用 `data: JSON`（破坏 `PermissionRequestData`）并设 `expiresAt`（TTL 物理删除） | 新增强类型 `cliAttentionData` 子字段（`data` 保持原类型）；待办不设 `expiresAt`；通知层 `INTERACTION_WINDOWS_MS.CLI_ATTENTION_REQUEST=5min` 并纳入 `INTERACTIVE_CATEGORIES`；`TodoType` 补齐 `workflow_intervention` | **B** | 保持既有前端查询/L1 Codegen 兼容；避免 TTL 索引删除待办导致收敛/幂等断裂；通知窗口与交互级语义由通知层承载 |
| 关注状态与边沿写方 | agent-api 维护 `cliAttention*`（跨服务异步写、读滞后竞态） | **controller-api** 随 `Session.status`/`statusSeq` 同一入口 CAS 原子维护 `cliAttentionActive/Seq/Message`（镜像同步），agent-api 只读投影并消费 `cliAttentionEdge` 创建/收敛待办 | **B** | Hook 校验/边沿判定在 controller-api 本地完成，无跨服务回写竞态；`cliAttentionEdge` 跨副本稳定；与既有 `statusSeq` 单一写方口径一致 |
| `/pty` 绑定与多标签附着 | 以 ptyId→socket 1:1（旧连接 disconnect 误清绑定） / 多端扇出（输入冲突） | `pty:bind:{ptyId}` **controller-api 唯一写方**（握手写入/校验，退出清理）；`PTY_CLI` 同 `activePtyId` 单活跃查看者「最新赢家」+ 旧连接 `ATTACH_REPLACED` + `socketId` 守卫；`TUI_ATTACH` 仍一连接一令牌 | **B** | 避免旧连接断开误发 `pty:close`/误删新绑定；终端输入单一写者避免并发冲突；与会话级持久进程语义一致 |
| 接管结束恢复时序 | `pty:close` 后立即 `acp:resume`（清理最多 5s 并发风险） | 发送 `pty:close` 后等待 `pty:exit` 退出确认（有界 8s），确认后才 CAS 释放并 `acp:resume`；超时保持 `terminalTakeoverActive=true`、不并发恢复、返回 `TAKEOVER_CLEANUP_TIMEOUT` | **B** | 架构红线 2 严格互斥：未确认 TUI 进程组退出前绝不启动 ACP；超时保守锁住而非冒险双进程 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `node-pty`（optionalDependencies）与既有 `/pty` 通道、一次性令牌、`PtyRelay`、`PtyManager` | 轨道 A/B 均复用；不可用按 `ptyAvailable=false` 降级 |
| 依赖 | 既有 `acp:resume` 编排、`AcpSessionBridge`、`acp:reconcile` / 进程注册表 | 接管后可恢复依赖 ACP resume 能力；挂起不破坏可恢复语义 |
| 依赖 | 既有动态 Harness 注册表与 `harness:specs` 全量收敛链路（cloud-controller → agent-gear）+ 新增 controller-api 默认命名空间本地同步通道 | 运行配置修改即时生效；本地控制器不连接 cloud-controller，必须经 controller-api 标准连接同步；旧 worker/旧控制器前向兼容 |
| 依赖 | 既有 `AcpDetector` 内置 8 个 ACP CLI 探测/启动映射、`cloudworkloads`/`harnessconfigs` 只读镜像与 `visibleFilter`/`CloudWorkloadReader` | 保留内置 5 个 ACP key 的 `tuiAttachCommand` 配置依赖 `harnessconfigs` 覆盖层；目录与创建可见性统一复用 `visibleFilter` |
| 依赖 | 既有 `TodoItem` 模型/TTL 索引、`ElicitationRequestData`/`HarnessLoginRequestData` 强类型子文档模式、`notifications/types.ts` 窗口/交互类别、`notification-webhook.md` | 新增 `cliAttentionData` 子文档与 `uniq_todo_cli_attention`；待办不写 `expiresAt` 规避 TTL 删除；Webhook 契约同步 11 值枚举 |
| 依赖 | 既有 `session:status` / `statusSeq` / `session-lifecycle-subscriber` / `TodoService` / `NotificationEventPublisher` / `NotificationOutbox` / 通知偏好 | 状态、待办与离席通知统一复用；不新建第二套通知通道 |
| 依赖 | 既有 `ResourceScope` 进程域钩子（`resolveScopeEnv` / `wrapCommand`）与双重门控 | 接管/PTY_CLI 进程纳入进程域，随域释放回收 |
| 依赖 | 现有权限模块（`assertSessionWritable`、只读六场景、`context.readOnly`、admin JWT） | 两轨全覆盖 |
| 依赖 | 领域模型文档与契约同步（见头部领域模型影响及 §3 契约清单） | Review 必备项；`contracts/observability.md` 需扩展脱敏字段（`ZAG_HOOK_TOKEN`/hookToken/token 类） |
| 约束 | **架构红线 1**：终端原始 ANSI 字节绝不写入 `acpmessages`、不进通知与日志明文 | PTY 字节仅走 `/pty` 直连中继与内存环形缓冲 |
| 约束 | **架构红线 2**：接管期间 ACP 进程与原生 TUI 进程绝不同时活跃；Chat/队列写路径锁定 | `acp:suspend` 成功是签发令牌前置；服务端统一拦截 |
| 约束 | 严禁 `shell: true`/shell 拼接；命令必须 argv 数组；占位符仅白名单；cwd 由服务端锁定 | 保存期 / 签发期 / 执行期三层校验 |
| 约束 | 旧控制器/旧 agent-gear 前向兼容；`SessionStatus` 不新增枚举；既有 GraphQL 字段语义不变 | 新增字段均可空/有默认；旧客户端只读不破坏 |
| 约束 | 本提案不展开任务拆解/测试矩阵/上线单/文件级改动 | 下游「实现方案」承接；§3 为更新 `contracts/` 的唯一输入口径 |
| 约束 | 新通知类别默认开启，旧用户偏好缺失类别读侧归一开启；`updateNotificationPreferences` 写侧维持严格 11 类全量覆盖校验 | 不因升级误关闭既有/新增提醒；不放宽写侧避免旧客户端缓存旧列表误关新类别；旧前端需更新 Codegen |
| 约束 | 内置预设 ACP Harness 禁止切换 `protocolMode=PTY_CLI`；5 个保留内置 ACP key 固定 ACP 仅支持配置 `tuiAttachCommand`/`compactCommand` | 保护既有内置 ACP 探测/模型下发/不可变保护，同时满足轨道 A 对 Claude Code / Codex 等内置 CLI 的接管诉求 |
| 约束 | PTY 配额：`SHELL`/`TUI_ATTACH`/`PTY_CLI` 共用单控制器 8 并发；`PTY_CLI` 会话级进程不空闲回收但占 1 配额 | 达上限明确报错 `PTY_LIMIT_CONTROLLER`，不静默降级/排队；会话关闭释放配额 |
| 约束 | `node-pty` 缺失/能力不足必须优雅降级并说明原因；不得导致控制器启动失败或既有会话回归 | 前端隐藏/置灰 + 后端拒绝并给可读错误 |

## 7. 非功能需求设计

### 7.1 性能

| 维度 | 指标/设计 |
|---|---|
| 接管开始延迟 | 用户可感知的进行中状态；`acp:suspend` 优雅退出有界（SIGTERM 后 5s 强杀，结果键 60s）；租约/令牌签发为 Redis 单次操作 |
| 接管结束/恢复 | 发送 `pty:close` 后等待 `pty:exit` 退出确认（有界 8s = SIGTERM 5s 宽限 + 强杀余量），确认后再 `acp:resume`（既有 30s 门槛）；超时保持 active 不并发恢复；Notice 落库与消息推送异步/复用既有通路 |
| 终端字节流 | PTY 数据不经过 GraphQL / MongoDB / Redis；`pty:data` 零日志；输出背压/输入限速/64KiB 块上限沿用既有；持久 PTY 回放 64KiB 上限，前端 `term.reset()` 后一次写入 |
| 接管租约续租 | `pty:data` 触发续租按会话节流 ≥60s 一次；扫描器 30s 周期、批量限量（如每轮 ≤100 条）；`session_takeover_sweep` 部分索引命中 |
| Hook 吞吐 | 每会话 ≤60 次/分钟（超限 429）；单请求处理超时 2s；body ≤16 KiB；内存处理不写库；仅状态边沿写 Session 与发布 Pub/Sub |
| 状态写入 | `cli:hook:status` 仅状态边沿写库（同态重复不写库、不发布）；controller-api 同入口原子更新 `status/statusSeq/activePtyId/cliAttention*`；`statusSeq` 单调生成沿用既有会话内序号路径；`cli_attention_request` 待办创建按幂等索引 O(1) 去重、无 TTL 后台删除 |
| 通知 | 复用 `NotificationOutbox` 幂等与退避；待办创建旁路失败记日志不阻塞状态写入；同关注周期重复上报不重复入队 |
| 会话列表 | 新增派生态字段读取来自 Session 持久字段（无额外聚合查询）；首页轮询口径不变，不新增高频轮询 |
| 前端 | 终端面板按需（xterm 懒加载既有模式）；接管/终端视图切换不卸载无关上下文；轮询与 loading 分支遵循既有零卸载原则 |

### 7.2 安全

| 威胁/风险 | 控制措施 |
|---|---|
| 命令/参数注入 | argv 数组直接 spawn，无 shell；保存/签发/执行三层校验；拒绝 shell 元字符、空项、超长、未知占位符、解释器 `-c` 组合；占位符值仅平台受信字段（`acpSessionId` 形态校验、`cwd` 服务端锁定） |
| 客户端篡改命令/目录 | 浏览器只提交 `sessionId`/`ptyId`/`cols`/`rows`；TUI_ATTACH 已解析 argv 仅写入令牌 claims 内部 `command` 交由 controller-api 透传 agent-gear（GraphQL 不暴露、浏览器不可读）；PTY_CLI 命令仅经 `cli:start` 服务端事件；`pty:open` 强校验 `ptyId === token.ptyId` 且 `pty:bind` 一致；`SESSION_MISMATCH`/`LAUNCH_MODE_MISMATCH`；`PTY_CLI` 多标签最新赢家 + `socketId` 守卫防误操作 |
| 跨会话/跨租户终端访问 | 一次性令牌（`GETDEL`，TTL 60s）绑定 `userId/tenantId/workspaceId/sessionId/controllerId/ptyId/launchMode`；一连接一令牌一 ptyId；`pty:open` 不可跨；会话归属校验与 tenant/workspace 作用域全链路 |
| Hook 伪造/重放/枚举 | 仅本机 loopback/UDS；随机 route + 256-bit 每会话一次性令牌；常量时间比较；旧令牌进程退出即失效；`seq` 单调去噪；上游 controller-api 二次校验控制器归属/会话形态/activePtyId；失败统一 401/404 不泄露存在性；限流与 body 上限 |
| 平台凭据泄露到终端 | PTY 环境经 `buildPtyEnv` 剔除 `SECRET_ENV_KEYS`；Hook 仅注入本机 endpoint 与一次性 token；控制器 Key/模型 Key 不入终端 env |
| 越权/只读绕过 | `begin`/PTY_CLI 创建/启动/令牌/关闭全部经归属 + 只读六场景 + 全局工作区只读；管理员配置仅 `assertAdmin`；`end` 例外仅清理不恢复；服务端强制非前端隐藏 |
| 终端内容泄露到平台存储/日志/通知 | PTY 字节零落库/零日志（仅生命周期元数据）；Hook `message` 截断并剥离控制字符，仅摘要/深链入通知；令牌/鉴权头走 REDACT；不记录请求体 |
| 会话锁死/拒绝服务 | 租约超时（30 分钟对齐 PTY 空闲）与 `ACTIVE_PENDING` 120s 兜底；结束/扫描必须先获 `pty:exit` 退出确认，超时保持锁不并发恢复（`TAKEOVER_CLEANUP_TIMEOUT`）；`pty:error`/断连/控制器离线兜底；CAS 单一赢家防重复恢复；Hook 不可用则拒绝启动而非静默；PTY 配额避免资源耗尽 |

### 7.3 可观测性

遵循 `contracts/observability.md` 与 `common-rules.md` 结构化日志口径（pino 单行 JSON，`logger.<level>(obj, msg)`，错误进 `err`，src 禁 `console`）：

| 事件 | 级别 | 关键字段（脱敏后） | 说明 |
|---|---|---|---|
| 接管开始/成功/失败 | info / warn / error | `sessionId, userId, tenantId, controllerId, ptyId, launchMode:'TUI_ATTACH', durationMs, reason?, err?` | 一次操作至多一条生命周期日志；失败带原因枚举 |
| 接管释放/自动兜底/扫描恢复 | info / warn | `sessionId, controllerId, ptyId, trigger: manual\|pty_exit\|pty_error\|client_disconnected\|lease_timeout\|controller_offline\|session_ended, resumed, durationMs` | 手动与事件并发只记赢家一次 |
| 接管恢复 | info / warn | `sessionId, resumed, durationMs, err?` | 失败错误对象进 `err` |
| PTY 会话启动/附着/退出 | info | `sessionId, controllerId, ptyId, launchMode, attached, exitCode?, reason?, durationMs` | 沿用 `pty opened/closed` 审计口径；无击键/输出内容 |
| Hook 请求接受/拒绝 | info / debug | `sessionId, ptyId, status, seq, accepted, rejectReason?` | **不记录 body 原文、message 明文、token、route**；高频同态重复可降 debug |
| Hook 状态边沿处理 | info | `sessionId, status, requiresAction, attentionSeq, promptCompleted, todoCreated?` | 仅边沿记 info；同态无日志/幂等 |
| 待办创建/收敛 | info / warn | `sessionId, todoId, attentionSeq, action: created\|resolved, err?` | 旁路失败记 warn/error 不影响状态主链路 |
| 管理端配置变更 | info | `harnessKey, protocolMode, changeType, adminUserId` | **不记录完整命令原文**（或仅长度/哈希标识）；禁止 token/密钥 |
| 终端入口降级 | info / debug | `controllerId, ptyAvailable, ptyFeatures, reason` | 能力归一化结果 |

- 追踪（OTel）：仅在会话生命周期（接管 begin/end、恢复、PTY 启动/附着/退出、Hook 状态边沿批次、通知入站）开 span；`pty:data` 与 Hook 高频重复不逐条开 span（参照既有 `messaging.batch.message_count` 口径）；`session_id/controller_id/pty_id` 作 span 属性；traceparent 经既有 `_meta` 在 `session:status`/`session:takeover` 信封透传。
- 指标（建议）：`terminal_takeover_started_total` / `terminal_takeover_released_total{trigger}` / `terminal_takeover_resume_failed_total` / `pty_cli_started_total` / `cli_hook_requests_total{result,status}` / `cli_attention_todo_created_total` / `cli_hook_rejected_total{reason}`。
- 脱敏：`contracts/observability.md` 扩展 `REDACT_PATHS` 与字段清单（`ZAG_HOOK_TOKEN`、`hookToken`、`x-zag-hook-token`、`authorization`、`cookie`、PTY 一次性令牌、`pty:token:*` 值），共享模块按 `packages/observability` 单源 + `sync-observability.mjs` 流程同步（下游实现）。
- 审计：沿用 `pty opened` / `pty closed` 元数据审计（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`）；接管与 PTY_CLI 启动/停止审计记录 `launchMode`、`harnessKey`、退出码与触发方式；严禁击键/输出明文。

## 8. 验收标准

- [ ] 技术方案评审通过，范围与「不在范围」边界明确；不包含任务拆解/测试矩阵/上线单/文件级实现步骤。
- [ ] 契约增量完整可落地：`admin-harness.graphql`（`HarnessConfig.tuiAttachCommand` 任意已知 key + 自定义 harness 运行字段）/ `admin-cloud-workload.graphql`（protocolMode/ptyCliCommand/hookEnvName 与内置预设锁定）/ `agent-session.graphql`（Session/AcpCapability/强类型 `cliAttentionData`、TodoType 含 `workflow_intervention`+`cli_attention_request`）/ `notification.graphql`（第 11 类 + 严格 11 类写校验）/ `notification-webhook.md`（11 值枚举、深链、摘要脱敏）/ `agent-controller.graphql`（ptyFeatures）/ `pty-websocket.md`（launchMode、claims `command`、`pty:bind` 唯一写方、多标签最新赢家、错误码）/ `agent-controller-websocket.md`（register 能力与本地 harness:specs 同步）/ `agent-session-websocket.md`（`acp:suspend` / `cli:start` / `cli:stop` / `cli:hook:status` / `session:takeover`）/ `cloud-controller-websocket.md`（harness:specs 扩展）/ `observability.md` 脱敏扩展。
- [ ] 轨道 A 互斥语义闭环：只有 `idling` 且配置/能力/权限满足的 ACP 会话可接管；**前置校验（模板/externalSessionId/cwd/域/argv/claims）全部先于加锁与 `acp:suspend`**，挂起成功但令牌签发失败触发恢复补偿不落假 idling；`acp:suspend` 不结束会话；接管期间 Chat/队列/回滚等写路径服务端统一锁定；结束/超时必须等待 `pty:exit` 退出确认后才 CAS 释放并 `acp:resume`（超时 `TAKEOVER_CLEANUP_TIMEOUT` 不并发恢复）；成功恢复追加至多一条系统 Notice；无孤儿进程；内置预设不可切 PTY_CLI 且 5 个保留内置 ACP CLI 可配置接管命令。
- [ ] 轨道 B 配置与运行闭环：管理员零代码维护 `protocolMode`/`tuiAttachCommand`/`ptyCliCommand`/`hookEnvName` 并即时刷新动态 Harness（本地控制器经 controller-api 同步全部 cloudworkloads harness 行、不含 5 保留内置 ACP key；云容器经 `/worker` 同步；保存/刷新成功清 `acp:capability:{controllerId}` 缓存）；`AcpDetector` 对 PTY_CLI 的 PATH/`PATHEXT` 无 shell 探测、`harness:specs` 逐项容错生效；`AcpCapability` 返回 `protocolMode/displayName/tuiAttachAvailable` 且按租户可见性过滤；`createSession` 双路径（本地/云容器白名单）准入与共用 PTY 配额（8）生效；PTY_CLI 会话在受控持久 PTY 中运行任意 CLI，浏览器断开不断进程、重连经令牌附着并回放有界输出；同 `activePtyId` 多标签最新赢家替换 + 旧连接 socketId 守卫不误发 `pty:close`。
- [ ] Hook 闭环：本地回环/UDS + 一次性令牌鉴权；三种状态上报映射为 `session:status` 边沿，**controller-api 同入口原子写 `status/statusSeq/cliAttention*` 并同步镜像**；`needs_attention` 首次进入（`cliAttentionEdge='entered'`）创建 `cli_attention_request` 待办（强类型 `cliAttentionData`、幂等唯一索引、**不设 `expiresAt`** 不触发 TTL 删除）并经 `NotificationOutbox`（第 11 类、5 分钟窗口、高优先级、Webhook 契约同步）触发离席通知；离开关注/会话结束收敛待办；重复/乱序/伪造上报不影响状态。
- [ ] 安全与权限闭环：argv 数组无 shell、三层校验与占位符白名单；cwd 锁定；环境剔除密钥；PTY 原始字节绝不进入 `acpmessages`/通知/日志；只读六场景与全局只读、归属隔离、管理员鉴权全覆盖。
- [ ] 降级与兼容闭环：`node-pty` 不可用或旧控制器能力缺失时优雅隐藏/提示并拒绝执行；`SessionStatus` 不新增枚举；既有 `TodoItem.data`/`SessionStatus`/既有通知偏好语义不变；`NotificationPreferences` 写侧严格 11 类且旧端读侧兼容；既有 ACP 会话、队列、Checkpoint、Git 交付、工作流流转与通知偏好零回归；PTY_CLI Checkpoint 入口统一为空态/不支持说明。
- [ ] 领域模型已同步更新（`docs/knowledges/domain/**`，与方案同分支同 PR）。

## 9. 相关文档

- 关联 PRD：[[../../product/draft/20261225-native-tui-dual-track.md]]
- 关联 Issue：[Deliay/z-agent-gear#893](https://github.com/Deliay/z-agent-gear/issues/893)（父方案 #888；参考调研 #867）
- 契约（待下游更新）：`contracts/admin-harness.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/agent-session.graphql`、`contracts/notification.graphql`、`contracts/notification-webhook.md`、`contracts/agent-controller.graphql`、`contracts/agent-controller-websocket.md`、`contracts/agent-session-websocket.md`、`contracts/pty-websocket.md`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`
- 领域模型文档：`docs/knowledges/domain/30-控制器/`、`docs/knowledges/domain/40-云资源与Harness/`、`docs/knowledges/domain/50-会话与交互/`、`docs/knowledges/domain/D0-渠道集成/`、`docs/knowledges/domain/E0-资源进程域/`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`
- 工程规范：[[common-rules.md]]、[[backend-rules.md]]、[[frontend-rules.md]]、[[ui-ux-standards.md]]、[[AGENTS.md]]
- 既有参考提案：[[20261209-feat-notification-outbox.md]]、[[20261214-feat-workflow-resource-scope.md]]、[[20261209-feat-web-terminal.md]]（#725 交互式 PTY 终端）
- 下游承接说明：项目结构映射、L1–L4 分层测试策略（`frontend-testing-architecture.md`）、任务拆解与上线单由下游「实现方案」节点按 `docs/engineering/AGENTS.md` 补齐，本提案不展开；重点回归用例须覆盖：`AcpDetector` 无 shell PATH/`PATHEXT` 探测、`TodoItem.cliAttentionData` 空对象归一化与不设 `expiresAt`、`pty:bind` 多标签 `ATTACH_REPLACED` + `socketId` 守卫、`TAKEOVER_CLEANUP_TIMEOUT` 互斥回归。
