---
description: 控制器守护进程管理与 SSH 远程一键引导提案——agent-gear service 子命令族（systemd user unit / launchd LaunchAgent / Windows Task Scheduler 三平台守护注册、幂等安装、日志落盘滚动、进程树清理）与 ssh-bootstrap 两阶段远端引导（OS/Shell 探测、Node 门槛校验、stdin 管道安全写 Key、幂等部署与健康校验）、Web 接入引导弹窗（跨平台一键复制命令 + 复制掩码 + 实时上线检测）的技术设计（不含实施步骤）
type: Permanent
---

# 控制器守护进程管理与 SSH 远程一键引导 - 技术提案

**功能名称**: 控制器守护进程管理与 SSH 远程一键引导
**关联 PRD**: `docs/product/draft/20261209-daemon-ssh-bootstrap.md`
**关联 Issue**: Deliay/z-agent-gear#727（父方案 #718 Phase 3 / P2-7，参考调研 #616）
**技术提案版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-daemon-ssh-bootstrap`
**领域模型影响**: `docs/knowledges/domain/30-控制器/00-上下文概览.md`（新增「守护进程管理与 SSH 一键引导」小节、对外契约表补 CLI 命令面、口径陷阱补「接入引导 ≠ 远程升级」）+ `docs/knowledges/domain/01-通用语言-术语表.md`（守护进程安装 / SSH 一键引导 / 接入引导与上线检测 术语）+ `docs/knowledges/domain/02-上下文地图.md`（§3.5 注记补本地控制器守护进程与引导口径）；不新增聚合、不修改既有字段与状态机，`01-聚合与实体.md` 与 `00-领域模型库-索引.md` 无文档/字段增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#727](https://github.com/Deliay/z-agent-gear/issues/727)（Phase 3 / P2-7，父方案 #718）要求：参考 T3 Code 的 SSH Environment 自动部署体验，为 `packages/agent-controller`（npm 包 `agent-gear`）提供：

1. **跨平台本机守护进程管理**：`service` 子命令族（install / uninstall / status / logs），Linux / macOS / Windows 三端注册原生守护机制（自启 + 保活 + 静默运行）；
2. **SSH 远程一键引导**：`ssh-bootstrap` 子命令，从任一平台本机经 SSH 把控制器部署到任一平台远端（探测 → Node 门槛 → 安装客户端 → 安全写 Key → 注册守护 → 健康校验）；
3. **Web 端接入引导**：接入指引弹窗升级——两种一键复制命令（复制后 Key 掩码）、平台前置提示、实时上线状态指示器。

现状缺口（按代码事实）：

| 层级 | 现状 |
|---|---|
| `packages/agent-controller` | `src/index.ts` 仅默认前台运行 + `mcp-proxy` / `mcp` / `harness` / `github-token` 子命令；`src/daemon.ts` 仅 PID 文件守卫（单实例），**无任何守护进程注册/管理能力**；无 `service` / `ssh-bootstrap` 命令 |
| 进程树清理 | win32 已兼容 `taskkill /PID ... /T /F`（`src/index.ts` / `src/acp/spawner.ts` / `src/socketio-client.ts` 三处），POSIX 走进程组 `SIGTERM`→`SIGKILL`——可复用为 uninstall 的停止机制 |
| 配置 | `src/config.ts` 读写 `~/.zag/config.toml`（smol-toml），POSIX 已 `chmod 0600`；**非 POSIX 平台仅降级不报错，无 Windows ACL 收紧**；CLI > env > file 的优先级与落盘回写（`saveKeyToConfig` / `saveEndpointToConfig`）现成可复用 |
| 日志 | pino 结构化日志（vendored observability，单行 JSON 落 stdout），**无文件落盘、无滚动**；`service logs` 无从谈起 |
| 连接 | `src/socketio-client.ts` Socket.IO 长连接，`register {key, hostname, version, platform}` → `registered {controllerId, resumeToken}` / `error {INVALID_KEY\|VERSION_MISMATCH\|SESSION_REPLACED}`；心跳 + 断线重连现成——可作为「最近连接状态」与健康校验的事实源 |
| `apps/agent-web` | 设置页 `ControllerListSection` 内嵌 `CommandTemplate` 命令块（npm/pnpm/bun/pm2 × 国内/全球），命令为前台运行形态 `npx agent-gear --key ... --server ...`，**无守护安装语义、无 SSH 引导、无上线检测指示器**；控制器在线状态为 15s 全局轮询（`HOME_OVERVIEW` / `SETTINGS_OVERVIEW`），**全仓无 GraphQL Subscription** |
| 契约 | `contracts/agent-controller.graphql`（Key/Controller 查询与变更）与 `contracts/agent-controller-websocket.md`（register/heartbeat 协议）可直接复用，**无需增量**；CLI 命令面无契约文件 |

### 1.2 目标

1. `agent-gear service install|uninstall|status|logs` 三平台（Linux / macOS / Windows）一致语义：幂等安装（配置更新 + 平滑重启，不产生双实例/重复自启项）、原生守护注册（自启 + 异常自动重启 + Windows 无窗口）、卸载不停残留、状态/日志跨平台可用。
2. `agent-gear ssh-bootstrap <user@host>` 跨平台（本机与远端均 Linux / macOS / Windows）一条命令远程部署：两阶段远端执行（探测/保 Node → 幂等装客户端 → stdin 管道写 Key → `service install` → 健康校验），**Key 全链路不落远端进程命令行与日志**，全程参数防注入。
3. 配置文件安全基线：Linux/macOS `0600`、Windows `icacls` 移除继承仅授当前用户；日志脱敏遵守 `contracts/observability.md`。
4. Web 接入引导弹窗：跨平台可直接复制执行的两种命令（本机执行 / SSH 远程部署）、复制后 Key 自动掩码、平台前置提示、秒级「等待控制器连接 → 已上线」指示器；**零后端契约增量**。
5. 三端 TDD 可测：守护模板生成/幂等、权限与脱敏、日志滚动与进程树清理、远端探测脚本与防注入均可在无真实主机的单测中确定性验证（测试矩阵由下游拆解）。

### 1.3 范围

**在范围内**：

- `packages/agent-controller`：`service` / `ssh-bootstrap` 子命令族、三平台守护单元模板与注册器、配置权限收紧（POSIX 0600 + Windows icacls）、日志文件落盘与滚动、`logs -f` 跨平台文件跟踪、守护状态事实源（PID + 最近连接状态）、uninstall 进程树清理。
- `apps/agent-web`：接入引导弹窗升级（双命令一键复制 + 复制掩码 + 平台前置提示 + 实时上线指示器）、命令模板扩展（守护安装语义、SSH 引导语义、Windows PowerShell/CMD 形态）。
- 契约：`contracts/agent-gear-cli.md` 新增（CLI 命令面，§3.1 为唯一输入口径）；`contracts/agent-controller.graphql` / `agent-controller-websocket.md` **零变更**（§3.4 复用口径）。
- 文档：`docs/knowledges/domain/**`（§头部所列）、`packages/agent-controller/README.md`（三端守护与 SSH 引导说明）。

**不在范围内**（下游「实现方案」节点或后续迭代）：

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单。
- 云控制器（云电脑 worker）的守护与升级链路变更（`agent-gear:upgrade` 仅云电脑口径不变）；本地控制器远程升级能力（仍为手动升级引导，见 §6.1-D9）。
- 平台侧后端（agent-api / controller-api / admin-api）任何改动；GraphQL Subscription 能力引入。
- SSH 私钥管理、堡垒机/跳板、免密登录自动配置、批量主机编排（多机并行引导）。
- Windows 系统级 Windows Service（需管理员）与「注销后保活」的自动提权（仅检测并提示，见 §5.3）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Web[apps/agent-web]
        OB[接入引导弹窗<br/>双命令一键复制 + 复制掩码]
        IND[上线指示器<br/>作用域短轮询]
        CT[命令模板<br/>跨平台命令形态]
        OB --> CT
        OB --> IND
    end

    subgraph Local[本机 / 发起端 Linux·macOS·Windows]
        CLI[agent-gear CLI]
        SVC[service 子命令族<br/>install/uninstall/status/logs]
        SSHB[ssh-bootstrap 子命令]
        SSH[系统 ssh 客户端<br/>OpenSSH + ssh-agent]
        CLI --> SVC
        CLI --> SSHB
        SSHB -->|execFile 直传参数| SSH
    end

    subgraph Remote[远端目标机 Linux·macOS·Windows]
        PROBE[阶段 1: OS/Shell 探测<br/>Node ≥20 门槛]
        INST[阶段 2: npm i -g agent-gear@latest<br/>stdin 管道写 config → service install]
        PROBE --> INST
    end

    subgraph Daemon[守护进程 · 三平台原生机制]
        SD[Linux: systemd user unit]
        LD[macOS: LaunchAgent plist]
        TS[Windows: Task Scheduler<br/>隐藏启动 + 失败重启]
    end

    subgraph Platform[平台侧]
        API[controller-api<br/>Socket.IO register/heartbeat]
    end

    IND -->|轮询 controllers| API
    SVC --> SD
    SVC --> LD
    SVC --> TS
    SSH -->|stdin 管道脚本| PROBE
    INST --> Daemon
    Daemon -->|register/heartbeat 长连接| API
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| CLI（本机/远端共用） | Node.js ≥20 + TypeScript（ESM）+ commander | 沿用 `agent-gear` 既有栈（commander / smol-toml / pino） |
| 守护注册（Linux） | systemd user unit（`~/.config/systemd/user/`） | `Restart=always` / `RestartSec=5`；linger 检测提示 |
| 守护注册（macOS） | launchd LaunchAgent（`~/Library/LaunchAgents/`） | `KeepAlive=true` / `RunAtLoad=true` |
| 守护注册（Windows） | Task Scheduler 用户级计划任务（XML 注册） | 免管理员；AtLogOn 自启 + 失败重启 + 隐藏启动包装 |
| 远程传输 | 系统 OpenSSH 客户端（`execFile`/`spawn` 直传参数） | 复用 ssh-agent；Windows 用内置 OpenSSH Client；不引入 SSH 库 |
| 远端脚本 | POSIX sh 片段 / PowerShell 片段（经 stdin 管道下发） | 两阶段：shell 保 Node + `agent-gear` 自身幂等安装 |
| 日志 | pino（vendored observability）+ 文件落盘自滚动 | 遵守 `contracts/observability.md` 字段字典与脱敏名单 |
| 前端 | React + TypeScript + Vite（现有设置页/弹窗范式） | 复用 `CommandTemplate` / `StatusDot` / `ConfirmDialog` / `sonner` 范式 |
| 测试 | Vitest（node env）+ React Testing Library + Playwright | 与 `packages/agent-controller`、`apps/agent-web` 现有测试栈一致 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph agent-controller
        SVC[service 命令族] --> AD[守护注册器<br/>systemd/launchd/TaskScheduler 适配层]
        SVC --> CFG[配置安全写<br/>0600 / icacls]
        SVC --> LOG[日志落盘与滚动<br/>logs -f 文件跟踪]
        SSHB[ssh-bootstrap] --> PROBE[远端探测与脚本装配<br/>POSIX / PowerShell 双形态]
        SSHB --> TRANSPORT[SSH 传输层<br/>execFile 直传 + stdin 管道]
        SSHB --> SVC
        ST[守护状态事实源<br/>PID + 最近连接状态] --> SVC
    end
    subgraph agent-web
        DIALOG[接入引导弹窗] --> TMPL[命令模板扩展]
        DIALOG --> POLL[上线指示器轮询]
    end
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| service 命令族 | install/uninstall/status/logs 统一入口与参数解析 | 幂等编排（配置更新 → 停旧 → 注册 → 启动 → 校验） |
| 守护注册器适配层 | 三平台单元模板生成、注册/注销、运行态查询 | 模板纯函数生成（可单测断言）；注册命令 `execFile` 直传 |
| 配置安全写 | `~/.zag/config.toml` 写入与权限收紧 | POSIX `0600`；Windows `icacls` /inheritance:r /grant:r 当前用户；日志脱敏 |
| 日志落盘与滚动 | 文件输出、按大小截断/滚动、`logs -f` 跟踪 | 跨平台内置文件读取，不依赖外部 `tail`；Windows 隐藏启动重定向至此 |
| ssh-bootstrap | 远端部署编排（两阶段）与结果校验 | `execFile('ssh', [...])` 禁 `shell:true`；脚本经 stdin 下发；`--key-stdin` 传密 |
| 远端探测与脚本装配 | OS/Shell 判别、Node 门槛、双形态脚本生成 | 模板参数严格转义；用户输入不进 shell 字符串拼接 |
| 守护状态事实源 | PID 文件 + 最近连接状态落盘 | 由常驻进程在 register/断开时更新，供 status 与健康校验读取 |
| 接入引导弹窗 | 双命令一键复制、复制掩码、前置提示、上线指示器 | 剪贴板 API；作用域短轮询（弹窗开启期间） |

## 3. API 契约设计

### 3.1 CLI 命令面（`contracts/agent-gear-cli.md`，下游据此落约）

#### 3.1.1 `agent-gear service install`

```
agent-gear service install [--server <url>] [--key <key>] [--key-stdin] [--name <name>] [--no-start]
```

| 参数 | 必填 | 说明 |
|------|------|------|
| `--server <url>` | 否 | 平台端点；缺省沿用配置文件/env（优先级 CLI > env > file，沿用现状） |
| `--key <key>` | 二选一 | 接入 Key（本机一次性命令场景；写入后立即丢弃，不打印） |
| `--key-stdin` | 二选一 | 从 stdin 读取 Key（脚本化/远程场景，规避 argv 暴露） |
| `--name <name>` | 否 | 控制器名称；缺省沿用配置/主机名 |
| `--no-start` | 否 | 仅注册不启动（调试用） |

行为语义（跨平台一致）：

1. 校验平台与运行环境（Node ≥20）；
2. 写入 `~/.zag/config.toml`（含 server/key/name），并做权限收紧（§5.2）；
3. 幂等注册守护单元（§5.3）：已存在则先停止旧实例（进程树级，§5.5）再覆盖注册；
4. 启动守护进程并校验（PID 存活 + 状态文件就绪）；
5. 输出安装结果与后续提示（Linux linger / Windows 注销后保活提示）；**任何输出不包含明文 Key**。

幂等契约：重复执行 = 更新配置 + 平滑重启；同一时刻至多一个守护实例、至多一份守护单元注册。

#### 3.1.2 `agent-gear service uninstall`

停止守护进程及其**完整子进程树**（含 ACP 子进程），注销并删除守护单元/计划任务；配置文件保留（避免误删 Key），运行时文件（PID/状态）清理。幂等：未安装时执行返回成功并提示「未安装」。

#### 3.1.3 `agent-gear service status`

输出：安装态（已注册/未注册）、运行态（running/stopped）、守护机制类型（systemd/launchd/Task Scheduler）、PID、最近连接状态（connected/disconnected + 时间点）。退出码：运行中 = 0，未运行/未安装 = 非 0（供脚本与健康校验使用）。

#### 3.1.4 `agent-gear service logs [-f]`

| 平台 | 取源 | `-f` 跟踪 |
|------|------|----------|
| Linux | `journalctl --user -u agent-gear`（存在则快捷调用） | 透传 `journalctl -f` 语义 |
| macOS | LaunchAgent 重定向的日志文件 | 内置文件跟踪 |
| Windows | `%USERPROFILE%\.zag\logs\agent-gear.log` | 内置文件跟踪（不依赖外部 `tail`） |

内置文件跟踪为跨平台实现（macOS/Windows 必备，Linux 在 journalctl 缺失时兜底），轮询增量 + 断点续读，文件滚动后自动切换新文件。

#### 3.1.5 `agent-gear ssh-bootstrap`

```
agent-gear ssh-bootstrap <user@host> [--port <port>] [--identity <path>]
                          --server <url> [--key <key> | --key-stdin] [--name <name>] [--install-node]
```

| 参数 | 必填 | 说明 |
|------|------|------|
| `<user@host>` | 是 | 远端目标；语法严格校验（`^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$`），拒绝任何 shell 元字符 |
| `--port` | 否 | SSH 端口，默认 22 |
| `--identity` | 否 | 私钥路径，直传 `ssh -i`（仅路径入参，不读私钥内容） |
| `--server` / `--key` / `--key-stdin` / `--name` | 同 service install | 透传给远端 `service install` |
| `--install-node` | 否 | 远端缺 Node 时自动安装（默认仅引导提示） |

两阶段远端协议（均为 `ssh -T` 无 TTY、脚本经 **stdin 管道**下发，不在命令行拼接）：

| 阶段 | 输入 | 输出/副作用 | 失败出口 |
|------|------|------------|---------|
| P1 探测 | 内置探测脚本（POSIX/PowerShell 双形态二选一首发） | 远端 OS（Linux/macOS/Windows）、Shell 家族、Node 版本、npm/pnpm 可用性、`~/.zag` 状态（是否已安装） | `REMOTE_OS_UNSUPPORTED` / `NODE_VERSION_TOO_LOW` / `NODE_MISSING` |
| P2 部署 | 装配脚本（按 P1 结果选形态）+ Key 经 stdin 帧传递（`--key-stdin`） | 保 Node（`--install-node` 时）→ `npm i -g agent-gear@latest`（Windows 远端处理全局 bin PATH 当次生效）→ stdin 管道写 `config.toml` + 权限收紧 → `agent-gear service install` → 健康校验 | `REMOTE_INSTALL_FAILED` / `CONFIG_WRITE_FAILED` / `SERVICE_START_FAILED` / `HEALTH_CHECK_TIMEOUT` |

部署脚本步骤全幂等：重复执行 = 升级客户端 + 更新配置 + 平滑重启。结束时输出阶段化结果（成功上线 / 失败阶段 + 可行动原因），退出码语义与 §3.1.3 一致。

### 3.2 守护单元模板契约（生成物规格）

| 平台 | 生成物 | 关键规格 |
|------|--------|---------|
| Linux | `~/.config/systemd/user/agent-gear.service` | `Restart=always`、`RestartSec=5`、`WantedBy=default.target`；ExecStart 指向已安装的 `agent-gear` 入口；安装后 `systemctl --user daemon-reload && enable --now`；检测 `loginctl show-user` linger 未开则提示 `loginctl enable-linger` |
| macOS | `~/Library/LaunchAgents/com.zeroash.agent-gear.plist` | `Label=com.zeroash.agent-gear`、`KeepAlive=true`、`RunAtLoad=true`、`ProgramArguments` 直传可执行与参数、`StandardOutPath`/`StandardErrorPath` 指向 `~/.zag/logs/agent-gear.log`；`launchctl bootout/bootstrap`（或等价 load/unload）幂等替换 |
| Windows | 计划任务 `AgentGearController`（XML 注册） | 触发 `AtLogOn`（用户级、免管理员）；`RestartCount`/`RestartInterval` 失败自动重启；动作 = 隐藏启动包装（`wscript //B` 静默拉起 node 并把 stdout/stderr 重定向到 `%USERPROFILE%\.zag\logs\agent-gear.log`），**不弹控制台黑框**；注销后保活不在免管理员能力内——检测并提示「以管理员配置『不管是否登录都运行』或开机自启」 |

模板由纯函数生成（输入：可执行路径、参数、日志路径、工作目录），内容可被单测逐字断言；注册/注销命令一律 `execFile` 直传参数数组。

### 3.3 事件与错误码

**运行时事件（沿用 `contracts/agent-controller-websocket.md`，零增量）**：`register` / `registered` / `error` / `heartbeat` / `shutdown` 语义不变；守护状态事实源消费既有连接生命周期事件落盘，不新增线上事件。

**CLI 错误码**（稳定机器可读，输出于 stderr 结构化日志 `err.code`，人读信息另行给出）：

| 错误码 | 场景 | 退出码 |
|--------|------|--------|
| `UNSUPPORTED_PLATFORM` | 非 Linux/macOS/Windows 或无法判别 | 2 |
| `NODE_VERSION_TOO_LOW` | Node < 20（本机或远端） | 2 |
| `NODE_MISSING` | 远端无 Node 且未指定 `--install-node` | 2 |
| `CONFIG_WRITE_FAILED` | 配置写入/权限收紧失败 | 3 |
| `SERVICE_INSTALL_FAILED` | 守护单元注册失败 | 3 |
| `SERVICE_START_FAILED` | 启动失败或 PID 未存活 | 3 |
| `SERVICE_NOT_INSTALLED` | uninstall/status/logs 时未安装（uninstall 免成功） | 4 |
| `SSH_CONNECT_FAILED` | SSH 连接/认证失败 | 5 |
| `SSH_TARGET_INVALID` | `user@host` 语法非法（含注入字符） | 5 |
| `REMOTE_OS_UNSUPPORTED` | 远端 OS/Shell 不支持 | 5 |
| `REMOTE_INSTALL_FAILED` | 远端客户端安装失败 | 5 |
| `HEALTH_CHECK_TIMEOUT` | 健康校验超时 | 6 |
| `INVALID_KEY` | 服务端拒绝 Key（复用服务端语义） | 7 |

**Web 侧状态机（指示器）**：`WAITING`（等待控制器连接）→ `ONLINE`（已上线）；弹窗关闭即停止轮询，不做超时失败态（用户可关闭后从控制器列表继续观察）。

### 3.4 GraphQL / OpenAPI 契约（零增量，复用口径）

- **GraphQL（`contracts/agent-controller.graphql`）**：弹窗上线检测复用 `controllers`（按 `keyId` 匹配本次生成的 Key，`status === 'online'` 即上线）与 `controllerKeys`（绑定态）既有字段；`createControllerKey` / `regenerateControllerKey` 沿用现状。**不新增 Query/Mutation/Subscription**（全仓无 Subscription 契约，不为此单点引入）。
- **OpenAPI / WebSocket**：`agent-controller-websocket.md` 注册协议零变更；健康校验事实源 = 守护状态文件 + `service status` 退出码，不新增服务端接口。
- **CLI 命令面**（§3.1）是本方案唯一新增契约，落 `contracts/agent-gear-cli.md`。

### 3.5 鉴权与多租户边界

- Key 归属、租户/工作区继承、「一控制器一 Key」、云控制器三禁等**全部既有口径不变**（见 30-控制器 核心不变量）；本方案只搬运与落盘 Key，不改变其生命周期。
- Key 保密边界：明文 Key 仅存在于「Web 生成返回一次 → 用户剪贴板 → CLI 参数/stdin → 配置文件」链路；日志/状态输出/错误信息一律经 `REDACT_PATHS` 脱敏（`contracts/observability.md` §6），界面展示复制后掩码。
- **远端进程命令行零暴露**：Key 经 SSH stdin 管道 → 远端 `agent-gear service install --key-stdin` → 进程内写配置；不经 `sh -c` 字符串拼接、不出现在远端 `ps`/任务列表可见的 argv。
- 传输通道：本地 CLI ↔ 平台沿用 Socket.IO handshake `auth.token`（现状）；本地 → 远端走 SSH 加密通道（复用用户 SSH 认证体系，不新增凭据）。
- 多租户：CLI 侧无租户上下文（与现状一致），租户归属在服务端注册时继承；Web 弹窗在既有租户/工作区作用域内查询 `controllers`。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

**零变更**。`Controller` / `ControllerKey` 聚合、字段、索引、状态机全部沿用（30-控制器/01-聚合与实体.md 无增删）。`status`/`lastHeartbeatAt` 的现有写口径即上线检测数据源，不需要新字段（如未来需暴露「守护安装态」，由下游另立提案）。

### 4.2 缓存（Redis）

**零变更**。注册会话 CAS（`session:<keyId>`）与心跳口径沿用。

### 4.3 客户端本地状态（`~/.zag/`，Windows 为 `%USERPROFILE%\.zag\`）

| 路径 | 内容 | 生命周期/约束 |
|------|------|--------------|
| `config.toml` | `key.value` / `server.endpoint` / `controller.name` / `resumeToken.value`（沿用现状字段） | 权限收紧：POSIX `0600`（目录 `0700`）；Windows `icacls /inheritance:r /grant:r <user>:F`；日志禁止打印 |
| `logs/agent-gear.log` | 守护进程运行日志（pino 单行 JSON） | 按大小滚动/截断（保留 N 份，阈值常量化）；macOS/Windows `logs -f` 的跟踪源 |
| `run/`（PID + 守护状态） | PID 文件（现状）+ 最近连接状态（connectedAt / lastHeartbeatAt / endpoint / 平台） | 由常驻进程在连接生命周期更新；`service status` 与 ssh-bootstrap 健康校验只读 |

配置 schema **无新增字段**（`--key-stdin` 只是传入通道，落盘结构不变）。

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 幂等安装编排（service install）

```mermaid
sequenceDiagram
    participant U as 用户/ssh-bootstrap
    participant C as agent-gear service install
    participant P as 平台守护机制
    participant D as 守护进程

    U->>C: install(--server --key-stdin)
    C->>C: 校验平台/Node 门槛
    C->>C: 写 config.toml + 权限收紧（0600 / icacls）
    C->>P: 查询既有注册（unit/plist/任务）
    alt 已注册
        C->>D: 停止旧实例（进程树级）
        C->>P: 覆盖注册（幂等替换）
    else 未注册
        C->>P: 生成模板并注册
    end
    C->>P: 启动（enable --now / bootstrap / 任务启动）
    C->>C: 健康校验（PID 存活 + 状态文件就绪）
    C-->>U: 结果 + 平台提示（linger / 注销后保活）
```

不变量：同一时刻至多一个守护实例；重复 install 不产生重复注册项；install 失败不留下「注册了但配置残缺」的中间态（注册动作在配置成功之后）。

### 5.2 守护注册适配层

三平台适配器共享同一接口语义（`register / unregister / query / stop`），差异收敛在模板与注册命令：Linux `systemctl --user`、macOS `launchctl`、Windows 任务 XML + `schtasks`（或等价注册 API）。模板生成为纯函数（便于逐字单测）；所有外部命令 `execFile` 直传参数数组，禁止 `shell: true`。

### 5.3 Windows 隐藏运行与保活边界

- **无窗口**：计划任务动作不直接拉起控制台程序，经隐藏启动包装（`wscript //B` 静默启动，stdout/stderr 重定向到日志文件），杜绝黑框闪现。
- **保活边界**：用户级计划任务在「用户已登录」会话内自启（AtLogOn）+ 失败自动重启（`RestartCount`/`RestartInterval`）；「注销后继续运行 / 开机自启」需管理员权限配置「不管用户是否登录都要运行」——CLI 检测当前能力并给出明确提示，不自动提权。

### 5.4 日志落盘与滚动

常驻守护模式下 pino 输出重定向/写入 `~/.zag/logs/agent-gear.log`（Linux 走 journald 为主，文件兜底）；按大小触发滚动（如 `agent-gear.log.1` 保留 N 份），滚动检查低频（避免每条日志做文件系统操作）。`service logs -f` 内置跟踪器：记住读取偏移，增量输出，滚动/重建后自动重开新文件。脱敏遵守 `contracts/observability.md`（Key/token 一律 `REDACT_PATHS`）。

### 5.5 SSH 远程引导（两阶段 + 防注入）

```mermaid
sequenceDiagram
    participant U as 用户本机
    participant B as agent-gear ssh-bootstrap
    participant S as 系统 ssh 客户端
    participant R as 远端主机

    U->>B: ssh-bootstrap user@host --server --key-stdin
    B->>B: 校验 user@host 语法（拒绝 shell 元字符）
    B->>S: execFile('ssh', ['-T', ...]) 探测脚本经 stdin
    S->>R: SSH 加密通道
    R-->>B: {os, shellFamily, nodeVersion, pm, installed}
    alt Node 缺失/过低
        B-->>U: 引导提示（或 --install-node 自动安装分支）
    end
    B->>S: execFile('ssh', ['-T', ...]) 部署脚本经 stdin
    S->>R: 脚本 + Key（stdin 帧）
    R->>R: 保 Node → npm i -g agent-gear@latest → key-stdin 写 config → service install
    R-->>B: 阶段化结果 + 健康状态
    B-->>U: 成功上线 / 失败阶段 + 可行动原因
```

防注入纪律：

1. 本地 `ssh` 调用一律 `execFile`/`spawn` 直传参数数组（**严禁 `shell: true`**）；`user@host`、端口、identity 路径过白名单正则后作为独立 argv 传递；
2. 远端脚本为**模板化常量 + 严格转义的插值**，用户可控值（server/name）经 POSIX `sh` 单引号转义函数 / PowerShell 单引号双写规则处理，或改为经 stdin 帧传递（Key 即此路径）；
3. Key 与配置内容经 **stdin 管道**（heredoc/管道帧）进入远端 `agent-gear --key-stdin`，由 CLI 进程内写文件——远端 `ps aux` / 任务列表不可见；
4. 远端探测/部署均 `-T` 无 TTY、脚本幂等（重跑即续跑/升级）；
5. 本机私钥零接触：`--identity` 仅作路径参数传 `ssh -i`，认证亦可走 ssh-agent（Linux/macOS `ssh-agent`、Windows `OpenSSH Authentication Agent`）。

### 5.6 前端接入引导交互模型（设计口径）

- 弹窗结构：命令区（「在目标机本机执行」/「从本机 SSH 远程部署」两个命令卡，平台切换 Linux·macOS / PowerShell / CMD）+ 前置提示区（Node ≥20；SSH → Windows 需 OpenSSH Server）+ 状态区（上线指示器）。
- 命令形态（Bash/Zsh/PowerShell/CMD 通用，禁 Bash 专属语法）：
  - 本机执行：`npx -y agent-gear@latest service install --server <url> --key <key>`
  - SSH 远程：`npx -y agent-gear@latest ssh-bootstrap <user@host> --server <url> --key <key>`
- 复制语义：点击复制写入剪贴板为**完整可用命令**；复制成功后展示层 Key 自动掩码（`zag_k_1_****`），可再次复制恢复。
- 上线指示器：弹窗开启期间对 `controllers` 做作用域短轮询（约 3s，仅弹窗生命周期内），按 `keyId` 匹配本次 Key：`status !== 'online'` → 「等待控制器连接」，`online` → 「已上线」（终态，停止轮询）；遵守 `ui-ux-standards.md` §5.2 防抖动（平滑状态迁移、不闪烁）与溢出防御（长命令横向滚动不撑破布局）。
- 命令文案扩展 `buildControllerCommand`：新增 `service install` / `ssh-bootstrap` 形态与 Windows 形态；既有 npm/pnpm 与区域端点选择口径沿用。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策点 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|--------|--------|--------|---------|------|
| D1 | Windows 守护机制 | Task Scheduler 用户级任务 | Windows Service（node-windows 等） | **A** | 免管理员即装即用；自带失败重启与登录触发；Service 需管理员/服务账户配置 |
| D2 | Windows 无窗口 | 隐藏启动包装（wscript //B） | 直接启动控制台程序 | **A** | 直启会闪黑框（验收硬指标）；包装同时承担日志重定向 |
| D3 | SSH 实现 | 系统 OpenSSH 客户端 | Node SSH 库（node-ssh 等） | **A** | 复用用户 ssh-agent/密钥/known_hosts 体系，零私钥接触；Windows 10/11 内置 OpenSSH Client；库方案需处理私钥与 host key 语义，安全面更大 |
| D4 | 远端脚本下发 | ssh stdin 管道 | 命令行拼接 `ssh host 'sh -c ...'` | **A** | stdin 不进 argv（防 `ps` 泄露）且天然规避引号嵌套注入 |
| D5 | Key 传输 | 远端命令行参数 | stdin 帧 → `--key-stdin` | **B** | 验收硬指标：Key 不出现在远端进程命令行 |
| D6 | 远端安装器 | 纯 shell 脚本完成全部步骤 | 两阶段（shell 保 Node + `agent-gear` 自身幂等安装） | **B** | 平台差异收敛进 CLI 单一实现，shell 层只做「保 Node + 装包」，三端一致性与可测性更好 |
| D7 | 上线检测 | GraphQL Subscription | 弹窗作用域短轮询 | **B** | 全仓无 Subscription 契约，为单点引入推送链路不成比例；3s 作用域轮询成本可忽略且与既有 15s 轮询口径同源 |
| D8 | 日志滚动 | 系统 logrotate/事件日志 | 内置自滚动 | **B** | 跨平台一致（Windows 无 logrotate）；阈值常量化便于调优 |
| D9 | 本地控制器升级 | service install 幂等重跑升级 | 远程下发升级命令 | **A** | 维持「本地控制器不做远程升级」口径（避免用户进程退出无人拉起）；升级即重跑安装命令/手动引导 |
| D10 | 远端缺 Node | 仅引导提示 | `--install-node` 可选自动（包管理/NodeSource/nvm、winget + 官方安装包兜底） | **B（可选开关）** | 默认保守（不动用户系统），显式开启才自动装；失败输出官方安装指引 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | Node.js ≥20（本机与远端） | CLI 运行时门槛；缺失按 D10 处理 |
| 依赖 | 系统 OpenSSH 客户端（Windows 10/11 内置） | ssh-bootstrap 前置；弹窗/文档提示 |
| 依赖 | 远端 Windows 需启用 OpenSSH Server | 弹窗/文档提示；错误码 `SSH_CONNECT_FAILED` 区分指引 |
| 依赖 | npm/pnpm（远端装包） | 探测阶段确认，缺省 npm |
| 约束 | `contracts/observability.md` | 日志字段字典、脱敏名单唯一裁决；CLI 日志同规格 |
| 约束 | backend-rules / frontend-rules / ui-ux-standards | TypeScript strict、无 console（no-console 守卫）、React 既有范式、状态防抖与溢出防御 |
| 约束 | 既有 Key/注册口径零变更 | 30-控制器 核心不变量 1–7 全部继续成立 |
| 约束 | 禁 `shell: true` | 一切外部命令 `execFile`/`spawn` 直传参数数组（ssh/icacls/systemctl/launchctl/schtasks/taskkill） |

## 7. 非功能需求

### 7.1 性能

- `service install`：常规网络下分钟级内完成（主要耗时在远端装包）；本机安装（已装包）秒级。
- `service status` / `service logs`：即时响应（<1s）；`logs -f` 增量输出延迟 <2s。
- ssh-bootstrap：阶段化进度输出（探测 → 装包 → 配置 → 启动 → 校验），长耗时阶段有过程提示；健康校验超时阈值常量化（默认约 30s）。
- Web 指示器：弹窗开启期间约 3s 一次作用域轮询，关闭即停；不增加全局轮询负载。

### 7.2 安全

- **Key 保密**：明文不落日志（REDACT）、不落远端 argv、不落状态文件；Web 复制后掩码；`--key-stdin` 为脚本化推荐通道。
- **文件权限**：`config.toml` POSIX `0600` / Windows `icacls` 移除继承仅授当前用户；目录同标准。
- **注入防护**：`user@host`/端口/路径白名单校验；远端脚本模板化 + 严格转义；ssh 调用无 shell 拼接；PowerShell 走 `-NoProfile -NonInteractive` 且脚本经 stdin。
- **凭据边界**：不读取、不存储 SSH 私钥内容；复用 ssh-agent 认证。
- **最小权限**：Windows 默认免管理员；提权场景（注销后保活）仅提示不代办。

### 7.3 可观测性

- 日志：pino 单行 JSON，字段字典与 `service` 命名（`agent-gear`）遵守 `contracts/observability.md`；`component` 区分 `service` / `ssh-bootstrap` / `daemon-status`；错误对象进 `err` 字段（含 §3.3 错误码）。
- 用户可见输出（CLI stdout）与运维日志（pino）分离：stdout 给人读（安装结果/进度/提示），pino 给机器（含错误码），互不泄漏敏感值。
- 运行态可查：`service status` 暴露 PID + 最近连接状态；ssh-bootstrap 结束输出健康校验结果；Web 指示器反映服务端注册事实（`controllers.status`）。
- 远端引导各阶段失败输出「失败阶段 + 错误码 + 可行动原因」，可直接定位（探测/装包/配置/启动/校验）。

## 8. 项目结构（模块落位）

```
packages/agent-controller/
├── src/
│   ├── commands/
│   │   ├── service.ts               # service 子命令族入口（install/uninstall/status/logs）
│   │   └── ssh-bootstrap.ts         # SSH 远程一键引导入口
│   └── service/                     # 守护注册器适配层（systemd/launchd/TaskScheduler）
│       ├── templates/               # 单元模板纯函数（unit/plist/任务 XML）
│       ├── permissions.ts           # 0600 / icacls 权限收紧
│       ├── log-file.ts              # 日志落盘与滚动 + logs -f 跟踪
│       └── remote/                  # 远端探测与部署脚本装配（POSIX/PowerShell 双形态）
└── README.md                        # 三端守护与 SSH 引导说明（文档更新）

apps/agent-web/
├── src/components/settings/         # 接入引导弹窗（升级）与上线指示器
└── src/lib/command-template.ts      # 命令模板扩展（service install / ssh-bootstrap / Windows 形态）

contracts/
└── agent-gear-cli.md                # 新增：CLI 命令面契约（§3.1 为唯一输入口径）
```

（文件级改动与任务拆解由下游「实现方案」节点展开。）

## 9. 测试策略（设计维度）

> 详细测试矩阵、用例编写与任务拆解由下游「实现方案」节点负责；此处仅固定「必须可测的设计维度」。

| 维度 | 可测性设计 |
|------|-----------|
| 守护模板生成 | unit/plist/任务 XML 由纯函数生成 → 单测逐字断言关键字段（Restart/KeepAlive/AtLogOn/重启策略/日志路径） |
| 幂等更新 | 注册器接口可注入假平台命令 → 断言重复 install 只有一份注册、先停后起 |
| 权限保护 | 权限命令生成为纯函数（`icacls` 参数数组）→ 断言 `/inheritance:r` + 仅当前用户；POSIX 断言 `0600` |
| 日志脱敏 | 脱敏中间件单测：Key/token 进入日志即 REDACT |
| 日志滚动与跟踪 | 滚动阈值可注入；`logs -f` 跟踪器对临时文件断言增量输出与滚动切文件 |
| 进程树清理 | 复用 win32 `taskkill /T /F` / POSIX 进程组语义 → 断言 uninstall 停整树 |
| 远端探测/部署装配 | 脚本装配纯函数 → 断言 POSIX/PowerShell 双形态输出；含恶意字符的 `user@host`/name 输入 → 断言拒绝或转义安全 |
| Key 通道 | `--key-stdin` 读入与落盘 → 断言 argv/日志/状态文件均无明文 Key |
| CLI 错误码 | 各失败出口 → 断言错误码与退出码映射 |
| Web 弹窗 | 命令文案跨平台快照断言（Bash/PowerShell/CMD 无 Bash 专属语法）；复制后掩码、指示器状态流转（WAITING→ONLINE）组件测试 |

## 10. 验收标准

- [ ] 技术方案评审通过（本节点产物）
- [ ] Contract 落定：`contracts/agent-gear-cli.md` 完成评审，既有 `agent-controller.graphql` / `agent-controller-websocket.md` 确认零变更
- [ ] 领域模型已同步更新（`docs/knowledges/domain`，见头部「领域模型影响」）
- [ ] PRD《控制器守护进程管理与 SSH 远程一键引导》全部验收标准达成（三端一条命令接入、SSH 跨平台远程部署、幂等、Key 安全、Web 引导与上线检测）
- [ ] 单元测试覆盖达标（含 §9 设计维度），lint / typecheck 通过

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261209-daemon-ssh-bootstrap.md`
- 关联 Issue：[Deliay/z-agent-gear#727](https://github.com/Deliay/z-agent-gear/issues/727)（父方案 #718 Phase 3 / P2-7，参考调研 #616）
- 关联 Contract（下游落约输入）：`contracts/agent-gear-cli.md`（新增）、`contracts/agent-controller.graphql`、`contracts/agent-controller-websocket.md`、`contracts/observability.md`
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
- 领域模型：`docs/knowledges/domain/30-控制器/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`
