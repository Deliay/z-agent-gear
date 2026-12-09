---
description: 会话内嵌交互式 PTY 终端（Web Terminal）技术方案：agent-web 分屏终端 Tab、agent-gear node-pty 执行侧、controller-api /pty Socket.IO 透明中继、agent-api 一次性令牌准入（Issue #725）
type: Permanent
---

# 会话内嵌交互式 PTY 终端（Web Terminal）- 技术提案

**功能名称**: 会话内嵌交互式 PTY 终端（Web Terminal）
**关联 PRD**: `docs/product/draft/20261209-web-terminal.md`（v1.0）
**技术提案版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent（工作流产出）
**feat-branch**: `feature/20261209-web-terminal`
**领域模型影响**: `docs/knowledges/domain/30-控制器/00-上下文概览.md`、`docs/knowledges/domain/30-控制器/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/01-通用语言-术语表.md`
**需求来源**: GitHub Issue [Deliay/z-agent-gear#725](https://github.com/Deliay/z-agent-gear/issues/725)（P1-5，父方案 #718 Phase 2）

> **边界声明**：本提案只写技术设计（架构、契约、数据模型、决策、非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责，本文件不展开。

## 1. 概述

### 1.1 背景

Issue #682 已落地 Agent 自托管**只读终端流**（`SessionTerminal` + `terminal_update` / `terminal_output_chunk`，经 `session:terminal` → SSE 推送，前端 `@xterm/headless` 渲染）。本需求（#725）在其之外新增**用户交互式 PTY 终端**：平台托管的临时交互通道，按需在当前会话目录（`worktreePath ?? cwd`）拉起真实交互式 Shell，供开发者手动排障、跑测试、使用交互式程序。

**严格解耦原则（#718 已评审确认）**：

- 交互式 PTY **不写入 `sessionterminals`、不写入 `acpmessages`、不走 ACP 协议**，与 #682 只读 `TerminalCard` 零冲突；
- 大流量字节流**不经过 GraphQL / MongoDB / Redis**，前端直连 `controller-api` 独立 Socket.IO 命名空间 `/pty` 透明中继；
- `node-pty` 为 `optionalDependencies`，探测上报 `ptyAvailable`，缺失优雅降级、不阻塞控制器启动。

### 1.2 目标

1. 会话分屏区新增可折叠「终端」Tab，按需在 `worktreePath ?? cwd` 拉起交互式 PTY Shell（支持 `vim` / 彩色 ANSI / `Ctrl+C` / 自适应缩放）；
2. 端到端安全准入：一次性短时效令牌 + 会话可写校验（只读六场景与全局工作区只读角色拒绝）+ cwd 服务端锁定 + 资源配额与审计；
3. 全生命周期无残留：关闭 / 会话结束 / 断连 / 空闲超时彻底清理进程组；
4. 依赖可选、能力可探测、前端优雅降级；与只读终端流零回归。

### 1.3 范围

**在范围内**：

- 执行侧：`packages/agent-controller`（agent-gear）交互式 PTY 管理模块（`node-pty` optional 依赖、能力探测上报、进程生命周期与配额）、`deploy/images/worker` 镜像编译工具链保障；
- 通信链路：`agent-api` 令牌签发 Mutation、`controller-api` `/pty` Socket.IO 命名空间透明中继（含背压、限速、审计）、`contracts/pty-websocket.md` 事件契约设计；
- 前端：`apps/agent-web` 会话头部终端入口、分屏区终端 Tab（`kind: 'terminal'`）、交互式终端面板（渲染 / 适配 / 多标签 / 断线提示 / 降级提示）；
- 契约：`contracts/agent-session.graphql`（`createSessionPtyToken` / `Session.ptyAvailable`）、`contracts/agent-controller.graphql`（`Controller.ptyAvailable`）设计；
- 数据模型：`controllers.ptyAvailable` 字段、Redis 一次性令牌键；领域模型文档同步。

**不在范围（下游或其它 Issue 承担）**：

- 任务拆解、测试矩阵、上线单、文件级改动清单（下游「实现方案」节点）；
- `contracts/*.graphql` 与 `contracts/pty-websocket.md` 契约文件落盘（提案评审通过后按本文设计更新）；
- 终端内容持久化 / 会话回放中呈现交互式终端（明确不做：临时通道不落库）；
- 只读终端流（#682）任何行为变更；
- Agent/Harness 侧终端（ACP `terminal_*`）协议演进；
- 跨会话共享终端、终端文件上传下载、端口转发类能力。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Browser["浏览器（agent-web）"]
        IT["交互式终端面板<br/>@xterm/xterm + addon-fit/web-links"]
        SH["会话头部「终端」按钮<br/>ptyAvailable 门控"]
    end

    subgraph AgentAPI["agent-api"]
        GQL["GraphQL<br/>createSessionPtyToken / Session.ptyAvailable"]
        PERM["准入链：归属 → assertControllerWritable<br/>→ context.readOnly → ptyAvailable"]
    end

    subgraph CAPI["controller-api"]
        NS["Socket.IO 命名空间 /pty<br/>令牌消费 / 中继 / 背压限速 / 审计"]
    end

    subgraph Gear["agent-gear（执行侧）"]
        PM["PtyManager<br/>node-pty 探测 / 配额 / 回收"]
        PTY["PTY 进程组<br/>登录 Shell（worktreePath ?? cwd）"]
    end

    R[("Redis<br/>pty:token 一次性令牌")]
    DB[("MongoDB<br/>controllers.ptyAvailable")]

    SH -->|点击开启| GQL
    GQL --> PERM
    PERM -->|签发 token + endpoint + ptyId| R
    GQL -->|SessionPtyToken| IT
    IT -->|"WS 握手 auth.token（一次性消费）"| NS
    IT <-->|"pty:open/data/resize/close/exit/error"| NS
    NS <-->|"默认命名空间定向中继<br/>pty:* 事件"| PM
    PM --> PTY
    NS --> DB
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端渲染 | `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links` | 与既有 `@xterm/headless@6.0.0` 主版本对齐；真实输入/光标/滚动（只读流继续 headless，零改动） |
| 前端实时 | `socket.io-client`（Socket.IO v4，WebSocket 强制） | agent-web 首个 Socket.IO 客户端；连接 `controller-api` `/pty` 命名空间 |
| 前端框架 | React 19 + TypeScript strict + Tailwind v4 + Apollo Client v4 | 既有栈；GraphQL codegen 契约防线 |
| 准入与令牌 | agent-api GraphQL（GraphQL-Yoga）+ Redis（ioredis） | 一次性短时效令牌（TTL 60s，`GETDEL` 消费） |
| 中继 | controller-api Socket.IO（默认命名空间 + `/pty`） | 透明中继 + 背压 + 限速 + 审计 |
| 执行侧 | agent-gear（Node.js ESM）+ `node-pty`（optionalDependencies） | 动态 import 探测；缺失降级 `ptyAvailable: false` |
| 运行环境 | `deploy/images/worker`（Ubuntu 24.04） | 保留 node-gyp 编译工具链（python3 / make / g++），`pnpm add -g agent-gear` 时可编译 `node-pty` |
| 数据库 | MongoDB（Mongoose） | 仅 `controllers.ptyAvailable` 一个字段级变更，无新集合 |
| 缓存 | Redis | `pty:token:{jti}` 一次性令牌 |

### 2.3 模块划分

```mermaid
graph LR
    A["终端面板（agent-web）"] -->|"令牌 + /pty 事件"| B["/pty 中继（controller-api）"]
    B -->|"pty:* 定向事件"| C["PtyManager（agent-gear）"]
    C --> D["node-pty 进程组"]
    E["令牌签发（agent-api）"] -.->|"Redis 一次性令牌"| B
    C -.->|"register ptyAvailable"| B
```

| 模块 | 所属运行时 | 职责 | 关键技术点 |
|------|-----------|------|-----------|
| 交互式终端面板 | agent-web | xterm 渲染、自适应缩放、复制粘贴、多标签、断线提示、降级提示 | ResizeObserver fit；终端主题唯一出处（明暗双态）；`kind: 'terminal'` 分屏 Tab 扩展 |
| 终端入口门控 | agent-web | 会话头部「终端」按钮与不可用原因提示 | `Session.ptyAvailable` + `readOnlyReason` 派生门控 |
| PTY 准入与令牌签发 | agent-api | 权限链校验、计算并锁定 cwd、签发一次性令牌 | `assertControllerWritable`（只读六场景）+ `context.readOnly` + Redis `SET EX 60` |
| `/pty` 中继 | controller-api | 令牌消费与连接绑定、事件透明中继、背压与限速、审计、生命周期收敛 | Socket.IO namespace；`GETDEL`；写缓冲高水位；结构化审计日志 |
| PtyManager | agent-gear | `node-pty` 可用性探测与能力上报、Shell 拉起、配额、空闲回收、进程组清理 | 动态 import 探测；进程组 kill；单会话 2 / 单控制器 8 / 空闲 30min |
| 能力上报链路 | agent-gear → controller-api | `register` 载荷新增 `ptyAvailable: boolean`，白名单归一化落库 | 不可信载荷白名单纪律；旧版 agent-gear 缺省 false 天然降级 |

## 3. API 契约设计

### 3.1 GraphQL Schema（`contracts/agent-session.graphql` / `contracts/agent-controller.graphql`）

```graphql
# contracts/agent-session.graphql

"""
交互式 PTY 终端一次性接入令牌（Issue #725 方案）。
token 为一次性短时效令牌（Redis GETDEL 消费，TTL 60s）；
cwd 由服务端按 `worktreePath ?? cwd` 锁定，客户端不可自选；
ptyId 为平台预分配的 PTY 标识。
"""
type SessionPtyToken {
  token: String!        # 一次性令牌（携带即凭据，只返回一次）
  endpoint: String!     # 浏览器可达的 controller-api Socket.IO 地址
  ptyId: String!        # 平台预分配 PTY 标识（{sessionId}:{uuid}）
  sessionId: ID!
  controllerId: ID!
  cwd: String!          # 锁定目录（worktreePath ?? cwd）
  expiresAt: String!    # ISO 8601，60s
}

extend type Session {
  # 会话所属控制器是否支持交互式 PTY 终端
  # （派生读模型：Controller.ptyAvailable 且部署已配置 endpoint；不落库）
  ptyAvailable: Boolean!
}

extend type Mutation {
  # 签发交互式 PTY 一次性接入令牌
  createSessionPtyToken(sessionId: ID!): SessionPtyToken!
}
```

```graphql
# contracts/agent-controller.graphql

extend type Controller {
  # 控制器交互式终端能力（agent-gear register 上报，白名单归一化写入；未上报/旧版本缺省 false）
  ptyAvailable: Boolean!
}
```

**错误语义（GraphQL error，逐字文案为事实源，`BAD_USER_INPUT` 口径与既有写路径一致）**：

| 触发条件 | 逐字文案 | 说明 |
|---|---|---|
| 只读六场景（WORKSPACE_MISSING / CONTROLLER_MISSING / CLOUD_HOST_DESTROYED / WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED / WORKGROUP_ARCHIVED） | `session is ended` | 与 `sendSessionMessage` / `cancelGeneration` 逐字一致；`WORKGROUP_MEMBER_FAILED` **照旧拒绝**（仅 `resume` 例外，PTY 属写路径） |
| 全局工作区只读角色（`context.readOnly`，global + developer） | `session is ended` | 复用统一写拦截口径，不新增文案 |
| 控制器 `ptyAvailable=false` 或未上报 | `pty is not available` | 前端按钮置灰的权威依据 |
| 部署缺 `CONTROLLER_API_PUBLIC_WS_ENDPOINT` | `pty endpoint is not configured` | 运维配置缺失，不泄露内部细节 |

### 3.2 事件契约（`contracts/pty-websocket.md`，契约文件按本设计落盘）

协议基线继承 `contracts/agent-controller-websocket.md`：Socket.IO v4+、WebSocket 强制、重连策略一致；`pty:data` 数据为 base64 字节块（保真承载 UTF-8/ANSI 任意字节，块边界可切断，消费方按字节处理）。

#### 浏览器 ↔ controller-api（独立命名空间 `/pty`）

握手：`auth: { token }`（token 不进 URL，沿用「token 不放 URL 防中间层访问日志」纪律）；服务端 `GETDEL pty:token:{token}` 一次性消费并绑定 `{userId, tenantId, workspaceId, sessionId, controllerId, cwd}`；一连接一令牌，令牌只可建立一次连接。

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| C→S | `pty:open` | `{ ptyId, cols, rows }` | 拉起 Shell；`cwd` 用令牌锁定值，**不接受客户端目录** |
| S→C | `pty:started` | `{ ptyId, shell, cwd, cols, rows }` | Shell 就绪回执 |
| 双向 | `pty:data` | `{ ptyId, data }` | base64 字节块；双向限速与背压 |
| C→S | `pty:resize` | `{ ptyId, cols, rows }` | 终端尺寸（5..500 列 / 5..300 行，越界钳制） |
| C→S | `pty:close` | `{ ptyId }` | 主动关闭（关 Tab） |
| S→C | `pty:exit` | `{ ptyId, exitCode, signal, reason? }` | 进程退出（`reason: idle_timeout` 等） |
| S→C | `pty:error` | `{ ptyId, code, message }` | 错误码见下表 |

#### controller-api ↔ agent-gear（既有默认命名空间定向中继）

复用控制器既有 Socket.IO 连接（agent-gear 为出站客户端），按 `controllerId` 定向 emit；`ptyId` 为关联键。

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| S→C | `pty:open` | `{ ptyId, sessionId, cwd, cols, rows }` | cwd 为令牌锁定值（平台口径下发） |
| S→C | `pty:data` / `pty:resize` / `pty:close` | 同浏览器侧 | 透明转发 |
| C→S | `pty:started` / `pty:data` / `pty:exit` / `pty:error` | 同浏览器侧 | 透明转发 |

#### 错误码

| code | 触发 | 消费方处理 |
|------|------|-----------|
| `TOKEN_INVALID` | 握手期令牌缺失/伪造/过期/重复消费（**统一拒绝码**：纯 `SET EX 60` + `GETDEL` 下三态均返回 `null` 不可区分，统一码不泄露令牌存在性——PR #739 实现方案复审收敛，原三码 `TOKEN_INVALID`/`TOKEN_EXPIRED`/`TOKEN_USED` 合并；服务端结构化日志保留 `reason` 分区供监控） | 连接拒绝（`connect_error`），前端提示重新开启 |
| `SESSION_MISMATCH` | `ptyId` 不属于令牌绑定会话 | 拒绝并断开（防跨会话操作） |
| `PTY_LIMIT_SESSION` / `PTY_LIMIT_CONTROLLER` | 单会话 >2 / 单控制器 >8 | 拒绝新建，前端提示上限 |
| `PTY_UNAVAILABLE` | `node-pty` 缺失 / 探测失败 | 拒绝新建，前端提示能力缺失 |
| `PTY_NOT_FOUND` | `resize`/`close`/`data` 目标不存在 | 忽略并回错误（幂等容忍迟到事件） |
| `SPAWN_FAILED` | Shell 启动失败（cwd 不存在/不可执行等） | 前端提示失败原因 |
| `RATE_LIMITED` | `pty:data` 输入超速 | 丢弃该块并提示 |
| `OUTPUT_DROPPED` | 输出背压溢出丢弃 | 提示「输出可能缺失」（不重传） |
| `IDLE_TIMEOUT` | 无输入 30 分钟回收 | `pty:exit(reason)`，前端提示可重开 |

### 3.3 鉴权与多租户边界

```mermaid
flowchart TD
    A[createSessionPtyToken] --> B["归属校验（actorFilter 会话归属）"]
    B --> C["assertControllerWritable<br/>只读六场景 → session is ended"]
    C --> D["context.readOnly<br/>全局工作区 developer → 拒绝"]
    D --> E["控制器 ptyAvailable 校验"]
    E --> F["计算 cwd = worktreePath ?? cwd<br/>写入令牌（服务端锁定）"]
    F --> G["Redis SET pty:token:<jti> EX 60"]
    G --> H["返回 token + endpoint + ptyId"]
    H --> I["浏览器握手 /pty：GETDEL 消费令牌"]
    I --> J["连接绑定 userId/sessionId/controllerId/cwd<br/>后续事件仅限绑定范围"]
```

- **准入只在签发侧做一次**（与 `cancelSessionTerminal` 同链路纪律：归属 + `assertControllerWritable` + 只读六场景逐字拒绝）；`controller-api` 以令牌为权限证明，不再重复租户查询（令牌载荷含 `userId/tenantId/workspaceId` 仅用于审计与日志上下文）。
- **令牌边界**：一次性（`GETDEL`）+ TTL 60s + 与 `sessionId/controllerId/cwd/userId` 绑定；消费后连接终身绑定该会话，跨会话 `ptyId` 一律 `SESSION_MISMATCH`。
- **目录边界**：cwd 由 agent-api 按 `worktreePath ?? cwd` 计算并写死进令牌（与 checkpoint/worktree 边界口径一致），controller-api 与 agent-gear 只透传/校验存在性，客户端无目录选择权。
- **多租户**：令牌与连接按租户/工作区上下文审计；团队工作区共享资源经 `runWithWorkspace` 口径不受影响（准入在请求上下文内完成）。
- **速率与配额**：`pty:data` 输入速率限制（超限 `RATE_LIMITED` 丢弃）；并发配额（单会话 2 / 单控制器 8）由 agent-gear 权威执行，签发侧预检仅作友好提示。
- **审计红线**：仅记录 `pty opened` / `pty closed` 元数据（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`），**严禁**记录击键内容与输出明文；令牌不入日志（REDACT）。

## 4. 数据模型

### 4.1 数据库（MongoDB）

**无新集合、无新聚合**（交互式 PTY 是临时交互通道，不落库）。唯一字段级变更：

#### 集合 `controllers`（controller-api 写 / agent-api 只读）

| 字段 | 类型 | 必填/默认 | 说明 |
|------|------|----------|------|
| `ptyAvailable` | Boolean | 默认 false | agent-gear `register` 载荷上报，白名单归一化写入（不可信载荷纪律）；旧版 agent-gear / 未上报缺省 false |

- GraphQL 透出：`Controller.ptyAvailable: Boolean!`（落库直读）+ `Session.ptyAvailable: Boolean!`（派生读模型：所属控制器 `ptyAvailable` 且部署已配置 endpoint；与 `Session.readOnlyReason` 同为不落库派生字段先例）。
- **明确不写**：`sessionterminals`（#682 只读终端流专属，唯一写方 controller-api 口径不变）、`acpmessages`（终端流不落消息流口径继续成立且扩展为交互式 PTY 同样不落）、任何消息/历史/回放存储。

### 4.2 缓存（Redis）

| Key | 内容 | TTL | 消费方式 |
|-----|------|-----|---------|
| `pty:token:{jti}` | 令牌 claims JSON：`{userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId}` | 60s（`SET ... EX 60`） | `GETDEL` 一次性消费（OAuth one-time ticket 先例） |

- 令牌体本身即 `{jti}`（随机不可猜 128bit+）；不引入 JWT（JWT 无法一次性消费/即时撤销）。
- 无其它缓存：配额计数在 agent-gear 进程内权威维护（进程归属地最可靠），不引入分布式计数。

## 5. 核心流程

### 5.1 开启终端

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as agent-api
    participant R as Redis
    participant C as controller-api
    participant G as agent-gear

    U->>W: 点击「终端」（ptyAvailable 门控）
    W->>A: createSessionPtyToken(sessionId)
    A->>A: 归属 + assertControllerWritable + readOnly + ptyAvailable
    A->>R: SET pty:token:{jti} EX 60（claims 含锁定 cwd）
    A-->>W: SessionPtyToken（token/endpoint/ptyId/cwd）
    W->>C: Socket.IO 连接 /pty（握手 auth.token）
    C->>R: GETDEL pty:token:{jti}（一次性消费）
    C-->>W: 连接建立（绑定 sessionId/controllerId/cwd）
    W->>C: pty:open {ptyId, cols, rows}
    C->>G: pty:open {ptyId, sessionId, cwd, cols, rows}
    G->>G: PtyManager：配额校验 + node-pty 拉起登录 Shell（进程组）
    G-->>C: pty:started {shell, cwd}
    C-->>W: pty:started
    W->>U: 终端就绪（初始目录 = worktreePath ?? cwd）
    W->>C: pty:data（击键） / pty:resize（ResizeObserver）
    C->>G: 透明转发（限速/背压）
    G-->>C: pty:data（输出，有界缓冲泵）
    C-->>W: pty:data（写缓冲高水位控制）
```

### 5.2 生命周期清理（无僵尸进程）

```mermaid
sequenceDiagram
    participant W as agent-web
    participant C as controller-api
    participant G as agent-gear

    alt 关闭 Tab
        W->>C: pty:close {ptyId}
        C->>G: pty:close
    else 会话 ended / 控制器断连
        C->>G: pty:close（会话级批量）或 socket 断开触发全量清理
    else 空闲 30 分钟无输入
        G->>G: 空闲回收定时器触发
    end
    G->>G: 进程组 SIGTERM → 超时 SIGKILL（含子进程）
    G-->>C: pty:exit {exitCode, signal, reason?}
    C-->>W: pty:exit（连接已断时仅审计）
    C->>C: 审计 pty closed（durationMs）
```

清理触发点（全部收敛到进程组 kill + 审计收口）：`pty:close` / 进程自然退出 / 会话 `ended`（`acp:stopped` 同 sessionId 收敛）/ Socket 断开（agent-gear 全量清理，controller-api 关闭绑定 `/pty` 连接）/ 空闲超时（30 分钟无输入）。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 字节流通道 | 前端直连 controller-api `/pty`（独立命名空间） | 经 agent-api 中继（SSE/WS 网关） | **A** | 大流量字节流不经 GraphQL/Redis/MongoDB，延迟低、无中间层放大；agent-api 只做准入（#718 既定） |
| 令牌形态 | Redis 一次性短时效令牌（60s + GETDEL） | 签名 JWT | **A** | 一次性消费与即时撤销是硬需求，JWT 做不到；复用 OAuth one-time ticket 先例 |
| `node-pty` 依赖 | optionalDependencies + 运行时探测降级 | 硬依赖 | **A** | #718 已评审：本地控制器缺原生编译环境不阻塞启动，`ptyAvailable: false` 优雅降级 |
| 目录锁定 | 签发侧计算 `worktreePath ?? cwd` 写入令牌 | 客户端自报 cwd | **A** | 防越界；与 checkpoint/worktree 边界口径一致；controller-api 镜像无 worktree 字段，签发侧是唯一事实点 |
| 配额/回收执行点 | agent-gear 权威执行（进程归属地） | 平台侧计数 | **A** | 进程生命周期在执行侧最可靠；平台仅签发预检与提示，不引入分布式计数 |
| 终端渲染 | `@xterm/xterm` 交互式渲染 | 继续 `@xterm/headless` 拼渲染 | **A** | 交互需要真实输入/光标/滚动/选区；#682 headless 只读渲染零改动，两者并存互不干扰 |
| 终端主题 | 明暗双态随应用主题（`useIsDark`） | 固定暗色 | **A**（双态） | 对齐 UI/UX 规范的明暗双主题体系；颜色仍集中单一出处（终端主题文件统一维护 16/256 色阶与明暗变体，组件零硬编码色值） |
| 审计粒度 | 只记开闭元数据（人/会话/目录/时长） | 记录输入输出 | **A** | 隐私与安全红线（PRD 约束）；排障靠生命周期日志足够 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `node-pty`（agent-gear `optionalDependencies`） | 云电脑镜像预装编译；本地控制器可选 |
| 依赖 | `@xterm/xterm`、`@xterm/addon-fit`、`@xterm/addon-web-links`、`socket.io-client`（agent-web） | xterm 系列与 `@xterm/headless@6.0.0` 主版本对齐 |
| 依赖 | `deploy/images/worker` 编译工具链（python3 / make / g++） | entrypoint 期 `pnpm add -g agent-gear` 可编译 `node-pty` |
| 依赖 | `CONTROLLER_API_PUBLIC_WS_ENDPOINT`（agent-api → 浏览器 endpoint 下发） | 部署既有配置；缺失时报 `pty endpoint is not configured` |
| 约束 | 兼容旧版 agent-gear | 无 `ptyAvailable` 上报 = false，前端降级；不新增版本门禁（能力探测天然前向兼容） |
| 约束 | 高频通道不逐条开 span | 对齐 `contracts/observability.md`：`pty:data` 仅连接生命周期开 span，字节量以属性计数 |
| 约束 | 不可信载荷白名单 | `register.ptyAvailable` 归一化为布尔后落库，拒绝任意扩展字段 |
| 约束 | 与 #682 零冲突 | 不改 `sessionterminals` 写方口径、不改只读终端流链路、终端卡片无回归 |

## 7. 非功能需求

### 7.1 性能

| 指标 | 目标 |
|------|------|
| 输入端到端延迟 | 同区域 p95 < 150ms（击键到回显） |
| 输出吞吐 | 持续 ≥ 256 KiB/s 可流畅交互（`vim` 全屏刷新、彩色 ANSI） |
| 内存边界 | 每 PTY 有界缓冲（高水位 ≤ 256 KiB，低水位恢复）；溢出丢弃并提示 `OUTPUT_DROPPED`，绝不无界堆积 |
| 浏览器渲染 | 长输出下主线程不卡顿（xterm 虚拟化渲染基线） |
| 资源占用 | 空闲 30 分钟回收；单会话 ≤2、单控制器 ≤8 并发 |

### 7.2 安全

- **准入**：归属 + `assertControllerWritable`（只读六场景逐字）+ `context.readOnly`（全局工作区 developer）+ `ptyAvailable` 四重校验；
- **令牌**：128bit+ 随机、一次性消费、60s TTL、绑定会话/控制器/目录/用户；不进 URL、不进日志（REDACT）；
- **目录**：cwd 服务端锁定 `worktreePath ?? cwd`，逐路径等价口径与 checkpoint 一致；
- **限速**：`pty:data` 输入速率限制（`RATE_LIMITED`）+ 并发配额；
- **进程**：沿用 worker 既有低权限用户与降权执行（setpriv 口径不变）；PTY 进程组可整体回收；
- **审计**：仅开闭元数据（`pty opened`/`pty closed` + durationMs），严禁击键与输出明文；
- **越权**：`ptyId` 跨会话 `SESSION_MISMATCH` 拒绝；令牌消费后连接终身绑定。

### 7.3 可观测性

- **结构化日志**（对齐 `contracts/observability.md` 字段字典）：`component: 'pty'`（controller-api 中继/审计）、`component: 'pty-manager'`（agent-gear 执行侧）；错误进 `err` 字段，变量进字段不拼接；
- **审计事件**：`pty opened` / `pty closed`（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`），日志聚合即可得出并发与拒绝计数；
- **追踪**：握手 `auth.traceparent` 沿用 T-OBS13 传播；span 只在连接生命周期与 open/close 批次开（`pty:data` 不逐块开 span，以 `messaging.batch.message_count` 类属性记量）；
- **降级可诊断**：`ptyAvailable=false` 上报来源可溯（register 归一化日志），`SPAWN_FAILED` / `PTY_UNAVAILABLE` 明确错误码。

## 8. 测试策略（概要）

> 行为级覆盖方向如下；测试矩阵、用例落点与验收编排由下游「实现方案」节点展开。

- **执行侧（PtyManager）**：配额上限、空闲回收、进程组清理（含子进程）、`node-pty` 缺失降级、cwd 校验；
- **准入（agent-api）**：令牌一次性消费与过期、只读六场景逐字拦截、全局工作区只读角色拦截、`ptyAvailable` 门控、cwd 锁定口径（`worktreePath ?? cwd`）；
- **中继（controller-api）**：握手令牌消费/复用拒绝、跨会话 `SESSION_MISMATCH`、背压与限速、会话结束/断连清理与审计字段；
- **前端**：终端面板交互（输入/中断/缩放/复制粘贴/多标签）、断线提示、`ptyAvailable=false` 降级、只读场景提示、与只读终端流共存零回归（沿用前端四层质量防线口径）。

## 9. 验收标准

- [ ] 技术方案评审通过（本提案）；
- [ ] 契约按 §3 落盘（`contracts/agent-session.graphql` / `agent-controller.graphql` / `pty-websocket.md`）并纳入 codegen 防线；
- [ ] 领域模型已同步更新（`docs/knowledges/domain`，见头部「领域模型影响」）；
- [ ] 云电脑与已安装 `node-pty` 的本地控制器均可在分屏内开启交互式终端，支持 `vim` / 彩色 ANSI / `Ctrl+C` / 窗口自适应缩放；
- [ ] 终端初始目录准确锁定在 `worktreePath ?? cwd`；
- [ ] 缺少 `node-pty` 的本地控制器正常启动并上报 `ptyAvailable: false`，前端优雅降级提示；
- [ ] 关闭 Tab / 会话结束 / 断连 / 空闲超时后 PTY 进程彻底清理，无僵尸进程；
- [ ] 只读六场景与全局工作区只读角色无法获取 PTY 令牌；与 #682 只读终端流零回归。

## 10. 相关文档

- PRD：`docs/product/draft/20261209-web-terminal.md`
- 需求：[Deliay/z-agent-gear#725](https://github.com/Deliay/z-agent-gear/issues/725)（父方案 #718，调研 #616）
- 既有契约：`contracts/agent-controller-websocket.md`（Socket.IO 基础协议）、`contracts/agent-session-websocket.md`（`acp:terminal:*`）、`contracts/observability.md`（日志与追踪）、`contracts/port-forward-websocket.md`（二进制中继先例）
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（只读终端流与本方案边界）、`docs/knowledges/domain/30-控制器/00-上下文概览.md`（执行侧能力上报）
- 开发规范：`docs/engineering/AGENTS.md`、`docs/engineering/common-rules.md`、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`
