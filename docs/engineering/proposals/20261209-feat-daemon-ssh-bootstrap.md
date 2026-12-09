---
description: 控制器守护进程管理与 SSH 远程一键引导提案——agent-gear service 子命令族（systemd user unit / launchd LaunchAgent / Windows Task Scheduler 三平台守护注册、稳定入口落定与 node 绝对路径、幂等安装、日志落盘滚动、进程树清理）与 ssh-bootstrap 三段远端引导（多形态探测、无敏感安装脚本、独立 stdin 通道安全写 Key）、Web 接入引导弹窗（跨平台一键复制命令 + 复制掩码 + 实时上线检测）的技术设计（不含实施步骤）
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
| `packages/agent-controller` | `src/index.ts` 仅默认前台运行 + `mcp-proxy` / `mcp` / `harness` / `github-token` 子命令；`src/daemon.ts` 仅 PID 文件守卫（单实例，**PID 硬编码 `join(tmpdir(), 'agent-gear.pid')`**，多用户主机 `/tmp` 存在跨用户冲突），**无任何守护进程注册/管理能力**；无 `service` / `ssh-bootstrap` 命令 |
| 进程树清理 | win32 已兼容 `taskkill /PID ... /T /F`（`src/index.ts` / `src/acp/spawner.ts` / `src/socketio-client.ts` 三处），POSIX 走进程组 `SIGTERM`→`SIGKILL`——可复用为 uninstall 的停止机制 |
| 配置 | `src/config.ts` 读写 `~/.zag/config.toml`（smol-toml），POSIX 已 `chmod 0600`；**非 POSIX 平台仅降级不报错，无 Windows ACL 收紧**；CLI > env > file 的优先级与落盘回写（`saveKeyToConfig` / `saveEndpointToConfig`）现成可复用。**缺口：`controller.name` 只有读取 getter（`getControllerNameFromConfig`）无写入函数，且 `src/index.ts:86` 写死 `serverName: options.name \|\| hostname()` 不读配置**——`--name` 落盘后守护进程不生效 |
| 日志 | pino 结构化日志（vendored observability）：`observability/logger.ts` 导出**顶层单例 `logger`，同步写 fd 1（stdout）**，各业务模块直接 import——**无文件落盘、无滚动**；`REDACT_PATHS` **不含 `key` / `controllerKey` / `resumeToken`**；`src/observability/**` 为 `packages/observability/src` 逐字节全等的生成物（`T-OBS8` 禁手改副本，改脱敏须走 vendor 流程同步 `contracts/observability.md` + 单源 + 5 副本） |
| 连接 | `src/socketio-client.ts` Socket.IO 长连接，`register {key, hostname, version, platform}` → `registered {controllerId, resumeToken}` / `error {INVALID_KEY\|VERSION_MISMATCH\|SESSION_REPLACED}`；心跳 + 断线重连现成——可作为「最近连接状态」与健康校验的事实源 |
| `apps/agent-web` | 设置页 `ControllerListSection` 内嵌 `CommandTemplate` 命令块（npm/pnpm/bun/pm2 × 国内/全球），命令为前台运行形态 `npx agent-gear --key ... --server ...`，**无守护安装语义、无 SSH 引导、无上线检测指示器**；控制器在线状态为 15s 全局轮询（`HOME_OVERVIEW` / `SETTINGS_OVERVIEW`），**全仓无 GraphQL Subscription** |
| 契约 | `contracts/agent-controller.graphql`（Key/Controller 查询与变更）与 `contracts/agent-controller-websocket.md`（register/heartbeat 协议）可直接复用，**无需增量**；CLI 命令面无契约文件 |

### 1.2 目标

1. `agent-gear service install|uninstall|status|logs` 三平台（Linux / macOS / Windows）一致语义：幂等安装（配置更新 + 平滑重启，不产生双实例/重复自启项）、原生守护注册（自启 + 异常自动重启 + Windows 无窗口）、卸载不停残留、状态/日志跨平台可用。
2. `agent-gear ssh-bootstrap <user@host>` 跨平台（本机与远端均 Linux / macOS / Windows）一条命令远程部署：三段远端执行（多形态探测判别 → 无敏感信息安装脚本 → 独立通道 Key 传递给 `service install --key-stdin`），**Key 全链路不落远端进程命令行与日志、不进脚本正文**，全程参数防注入。
3. 守护入口与运行态事实源闭合：`service install` 保证**稳定持久入口**（npx 临时缓存场景自动落定全局/受管安装），守护单元一律写 `node` 绝对路径（`process.execPath`）+ 稳定入口绝对路径 + 显式 `PATH`；PID 文件迁至 `~/.zag/run/agent-gear.pid`（旧 `tmpdir()` 路径兼容清理）；`--name` 落盘生效（补齐 `controller.name` 写入与读取优先级）。
4. 配置与日志安全基线：Linux/macOS `0600`、Windows `icacls` 移除继承仅授当前用户；Key/resumeToken 脱敏按 vendor 流程扩展 `contracts/observability.md` + `packages/observability` + 5 副本的 `REDACT_PATHS`（并保留 CLI 侧「敏感值不进日志字段」纪律）。
5. Web 接入引导弹窗：跨平台可直接复制执行的两种命令（本机执行 / SSH 远程部署）、复制后 Key 自动掩码、平台前置提示、秒级「等待控制器连接 → 已上线」指示器；**零后端契约增量**。
6. 三端 TDD 可测：守护模板生成/幂等、入口解析与 PID 迁移、权限与脱敏、日志滚动与进程树清理、远端探测脚本与防注入均可在无真实主机的单测中确定性验证（测试矩阵由下游拆解）。

### 1.3 范围

**在范围内**：

- `packages/agent-controller`：`service` / `ssh-bootstrap` 子命令族、三平台守护单元模板与注册器、**稳定安装入口解析**（npx 临时缓存 → 全局/受管安装）、配置权限收紧（POSIX 0600 + Windows icacls）、`config.ts` 补 `controller.name` 写入 + `index.ts` 读取优先级、`daemon.ts` PID 路径迁至 `~/.zag/run/agent-gear.pid`（旧路径兼容清理）、日志文件落盘与滚动（启动器层重定向，见 §5.4）、`logs -f` 跨平台文件跟踪、守护状态事实源（PID + 连接状态/错误码，供 status 与健康校验）、uninstall 进程树清理与包装脚本清理。
- `apps/agent-web`：接入引导弹窗升级（双命令一键复制 + 复制掩码 + 平台前置提示 + 实时上线指示器）、命令模板扩展（守护安装语义、SSH 引导语义、Windows PowerShell/CMD 形态）。
- 契约：`contracts/agent-gear-cli.md` 新增（CLI 命令面，§3.1 为唯一输入口径）；`contracts/observability.md` §6.1 脱敏名单增量（`key`/`controllerKey`/`resumeToken` 系）+ `packages/observability/src` + 5 份同步副本（走 vendor 流程）；`contracts/agent-controller.graphql` / `agent-controller-websocket.md` **零变更**（§3.4 复用口径）。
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
        PROBE["P1 探测: 多形态最小探针<br/>OS/默认Shell 判别 + Node ≥20 门槛"]
        INST["P2a 无敏感安装: npm i -g agent-gear@latest<br/>输出稳定入口绝对路径"]
        KEY["P2b Key 专属通道:<br/>service install --key-stdin（独立 ssh stdin）"]
        PROBE --> INST --> KEY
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
    SSH -->|P1 探针命令| PROBE
    SSH -->|P2a 脚本经 stdin| INST
    SSH -->|P2b Key 经 stdin| KEY
    KEY --> Daemon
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
| 远端脚本 | POSIX sh 片段 / PowerShell 片段 / CMD 单行形态（经 stdin 管道下发） | 三段协议：P1 探针判别默认 shell → P2a 保 Node + 装包 → P2b `agent-gear` 自身幂等安装（Key 独立通道） |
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
| 日志落盘与滚动 | 启动器层 stdout/stderr 重定向落盘、启动时滚动/截断、`logs -f` 跟踪 | 不动 vendored `logger` 单例（D11）；跨平台内置文件读取，不依赖外部 `tail` |
| 稳定入口解析 | npx 临时缓存识别与全局/受管安装落定、node+入口绝对路径解析 | 守护执行体恒为绝对路径 + 显式 `PATH`（D13） |
| ssh-bootstrap | 远端部署编排（P1/P2a/P2b 三段）与结果校验 | `execFile('ssh', [...])` 禁 `shell:true`、目标前 `--` 分隔符；脚本经 stdin；Key 走 P2b 独立通道 `--key-stdin` |
| 远端探测与脚本装配 | 多形态最小探针（POSIX/CMD/PowerShell 判别）、Node 门槛、双形态脚本生成 | 模板参数严格转义；用户输入不进 shell 字符串拼接；不假设默认 shell 语法 |
| 守护状态事实源 | `~/.zag/run/` PID（迁移）+ `daemon-status.json` 落盘 | 由常驻进程在 `registered`/`error`/断开时更新（含错误码），供 status 与健康校验读取 |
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
2. **稳定入口落定（阻塞项收敛）**：解析持久化运行入口（§5.1）——若自身运行于 npx 临时缓存（`_npx/` 路径）或其它非持久位置，自动落定全局安装（`npm i -g agent-gear@latest`；无全局写权限时回落 `npm install --prefix ~/.zag/app` 受管安装）；守护单元一律写入 `node` 绝对路径（`process.execPath`）+ 稳定入口 JS 绝对路径（**不写裸命令名**），并注入显式 `PATH` 环境（node 目录 + 全局 bin + 系统基础路径），规避 nvm/fnm/volta/Homebrew 用户在 systemd/launchd 极简 `PATH` 下 `env: node: No such file or directory`；
3. 写入 `~/.zag/config.toml`（含 server/key/**name**），并做权限收紧（§4.3）；`--name` 落盘 `controller.name` 并在守护进程读取优先级中生效：`--name > getControllerNameFromConfig() > hostname()`（补齐 `config.ts` 写入函数与 `index.ts:86` 的读取链路）；
4. 幂等注册守护单元（§3.2 / §5.2）：已存在则先停止旧实例（进程树级，停止机制见 §3.1.2）再覆盖注册；
5. 启动守护进程并做健康校验（§5.1）：轮询 `~/.zag/run/` 状态文件，直到 `connected`（成功）、`error: INVALID_KEY|VERSION_MISMATCH`（映射退出码 7 / 2）或超时（默认 30s → `HEALTH_CHECK_TIMEOUT` 退出码 6）；PID 存活仅为前置检查，不作为健康判据；
6. 输出安装结果与后续提示（Linux linger / Windows 注销后保活提示）；**任何输出不包含明文 Key**。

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
agent-gear ssh-bootstrap <target> [--port <port>] [--identity <path>]
                          --server <url> [--key <key> | --key-stdin] [--name <name>] [--install-node]
```

| 参数 | 必填 | 说明 |
|------|------|------|
| `<target>` | 是 | 远端目标，语法 `[user@]host`（含 SSH Config Host 别名与 IPv6 `user@[2001:db8::1]` 形态）；白名单校验（`user` 首字符须 `[A-Za-z0-9]`、字符集 `[A-Za-z0-9._-]`；`host` 字符集 `[A-Za-z0-9._:-]` 或 `[...]` 包裹的 IPv6），**拒绝任何 shell 元字符**；实际调用时目标参数前显式加 `--` 分隔符，杜绝 `-oProxyCommand=...` 形态的选项注入 |
| `--port` | 否 | SSH 端口，默认 22 |
| `--identity` | 否 | 私钥路径，直传 `ssh -i`（仅路径入参，不读私钥内容） |
| `--server` / `--key` / `--key-stdin` / `--name` | 同 service install | 透传给远端 `service install` |
| `--install-node` | 否 | 远端缺 Node 时自动安装（默认仅引导提示） |

**三段远端协议**（每次均为独立的 `execFile('ssh', ['-T', ..., '--', target, ...])` 调用，脚本经 stdin 下发、不在命令行拼接；Key 与脚本正文**不在同一通道**——规避「脚本消费 stdin 后无法再喂 Key 帧」的协议冲突）：

| 阶段 | 通道与输入 | 输出/副作用 | 失败出口 |
|------|-----------|------------|---------|
| P1 探测 | **多形态最小探针**逐层判别远端默认 shell：`uname -s`（POSIX：Linux/Darwin）→ 失败再 `cmd /c ver`（CMD 形态）→ 再 `powershell -NoProfile -NonInteractive` 单表达式（PowerShell 形态）；绝不假设默认 shell 语法（Windows OpenSSH Server 默认 shell 可能是 CMD 也可能是 PowerShell） | 远端 OS（Linux/macOS/Windows）、默认 shell 家族（POSIX / CMD / PowerShell）、Node 版本、npm/pnpm 可用性、是否已安装 | `REMOTE_OS_UNSUPPORTED` / `NODE_VERSION_TOO_LOW` / `NODE_MISSING` |
| P2a 安装（无敏感信息） | 按 P1 判别结果装配的安装脚本经 stdin 执行（内容零敏感：保 Node（`--install-node` 时）→ `npm i -g agent-gear@latest`（Windows 远端处理全局 bin PATH 当次生效）→ **输出稳定入口绝对路径**（node 绝对路径 + 入口 JS）） | 远端就绪稳定持久入口 | `REMOTE_INSTALL_FAILED` |
| P2b 配置与守护注册（Key 专属通道） | **独立一次** `ssh -T -- <target> <入口绝对路径> service install --server <url> [--name <name>] --key-stdin`，纯 Key 直接写入该次 ssh 的 **stdin**（Key 零进脚本正文、零进 argv、零进 shell 拼接） | 远端写 `config.toml` + 权限收紧 + 幂等注册守护 + 启动 + 健康校验（§5.1，含 `INVALID_KEY` 捕获） | `CONFIG_WRITE_FAILED` / `SERVICE_START_FAILED` / `HEALTH_CHECK_TIMEOUT` / 退出码 7（`INVALID_KEY`） |

各段全幂等：重复执行 = 升级客户端 + 更新配置 + 平滑重启。结束时输出阶段化结果（成功上线 / 失败阶段 + 可行动原因），退出码语义与 §3.1.3 / §3.3 一致。

### 3.2 守护单元模板契约（生成物规格）

| 平台 | 生成物 | 关键规格 |
|------|--------|---------|
| Linux | `~/.config/systemd/user/agent-gear.service` | `Restart=always`、`RestartSec=5`、`WantedBy=default.target`；**`ExecStart` = `process.execPath`（node 绝对路径）+ 稳定入口 JS 绝对路径（§5.1 解析所得，禁写裸命令名）**，并注入 `Environment=PATH=...`（node 目录 + 全局 bin + 系统基础路径），规避 nvm/fnm/volta/Homebrew 极简 PATH；安装后 `systemctl --user daemon-reload && enable --now`；检测 `loginctl show-user` linger 未开则提示 `loginctl enable-linger` |
| macOS | `~/Library/LaunchAgents/com.zeroash.agent-gear.plist` | `Label=com.zeroash.agent-gear`、`KeepAlive=true`、`RunAtLoad=true`；**`ProgramArguments` = [node 绝对路径, 入口 JS 绝对路径, ...]（同上绝对路径口径）**，`EnvironmentVariables` 显式注入 `PATH`；`StandardOutPath`/`StandardErrorPath` 指向 `~/.zag/logs/agent-gear.log`；`launchctl bootout/bootstrap`（或等价 load/unload）幂等替换 |
| Windows | 计划任务 `AgentGearController`（XML 注册）+ 隐藏启动包装脚本 | 触发 `AtLogOn`（用户级、免管理员）；`RestartCount`/`RestartInterval` 失败自动重启；动作 = **`wscript //B //Nologo %USERPROFILE%\.zag\run\launch-hidden.vbs`**（模板生成的隐藏启动包装：静默拉起 `node` 绝对路径 + 入口 JS 绝对路径，并把 stdout/stderr 重定向到 `%USERPROFILE%\.zag\logs\agent-gear.log`），**不弹控制台黑框**；包装脚本落盘 `~/.zag/run/`（Windows 同路径语义），**与 `config.toml` 同级受 `icacls` 保护（移除继承、仅当前用户读写，防提权篡改）**，`service uninstall` 一并清理；注销后保活不在免管理员能力内——检测并提示「以管理员配置『不管是否登录都运行』或开机自启」 |

模板由纯函数生成（输入：node 绝对路径、入口 JS 绝对路径、参数、日志路径、PATH 值、工作目录），内容可被单测逐字断言；注册/注销命令一律 `execFile` 直传参数数组。

### 3.3 事件与错误码

**运行时事件（沿用 `contracts/agent-controller-websocket.md`，零增量）**：`register` / `registered` / `error` / `heartbeat` / `shutdown` 语义不变；守护状态事实源消费既有连接生命周期事件落盘，不新增线上事件。

**CLI 错误码**（稳定机器可读，输出于 stderr 结构化日志 `err.code`，人读信息另行给出）：

> 健康校验衔接：`service install` 启动守护后轮询 `~/.zag/run/` 状态文件（§4.3），守护进程在 Socket.IO 生命周期把 `registered`（→ `connected`）或 `error {INVALID_KEY|VERSION_MISMATCH|SESSION_REPLACED}`（→ `error` + 错误码）写入状态文件——`INVALID_KEY` 即映射退出码 7，超时即 `HEALTH_CHECK_TIMEOUT` 退出码 6，不以「PID 存活」充当健康判据。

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
| `config.toml` | `key.value` / `server.endpoint` / `controller.name` / `resumeToken.value`（沿用现状字段） | 权限收紧：POSIX `0600`（目录 `0700`）；Windows `icacls /inheritance:r /grant:r <user>:F`；日志禁止打印。`controller.name` 补齐写入（`saveControllerNameToConfig`）与读取优先级（`--name` > 配置 > `hostname()`），使 `--name` 真正生效 |
| `logs/agent-gear.log` | 守护进程运行日志（pino 单行 JSON） | 按大小滚动/截断（保留 N 份，阈值常量化）；macOS/Windows `logs -f` 的跟踪源 |
| `run/agent-gear.pid` | 守护进程 PID | **迁移项（现状为 `join(tmpdir(), 'agent-gear.pid')`）**：迁至 `~/.zag/run/agent-gear.pid`，规避多用户 `/tmp` 跨用户冲突；兼容口径：读取时新路径缺失则回退旧 `tmpdir()` 路径并就地清理，`service install/uninstall` 均清理旧路径残留 |
| `run/daemon-status.json` | 守护状态事实源：`state`（connected / disconnected / error）、`errorCode`（如 INVALID_KEY）、`connectedAt` / `lastHeartbeatAt` / `endpoint` / 平台 | 由常驻进程在连接生命周期（`registered` / `error` / 断开）更新；`service status` 与 ssh-bootstrap 健康校验只读（§3.3 衔接） |
| `run/launch-hidden.vbs` | Windows 隐藏启动包装脚本（模板生成） | 与 `config.toml` 同级 `icacls` 保护（防提权篡改）；`service uninstall` 一并清理 |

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
    C->>C: 稳定入口落定（npx 临时缓存 → 全局/受管安装）
    C->>C: 写 config.toml + 权限收紧（0600 / icacls）+ name 落盘
    C->>P: 查询既有注册（unit/plist/任务）
    alt 已注册
        C->>D: 停止旧实例（进程树级）
        C->>P: 覆盖注册（幂等替换）
    else 未注册
        C->>P: 生成模板并注册（node+入口绝对路径 + PATH）
    end
    C->>P: 启动（enable --now / bootstrap / 任务启动）
    C->>C: 健康校验（轮询 run/daemon-status.json 至 connected / error / 超时）
    C-->>U: 结果 + 平台提示（linger / 注销后保活）
```

不变量：同一时刻至多一个守护实例；重复 install 不产生重复注册项；install 失败不留下「注册了但配置残缺」的中间态（注册动作在配置成功之后）。

**稳定入口解析（npx 临时缓存陷阱的收敛口径）**：

1. 以 `process.argv[1]` / `import.meta` 解析自身入口真实路径（`realpath`）；
2. 若位于 npm 临时缓存（路径含 `_npx/`）或任何非持久位置 → **自动落定持久入口**：优先 `npm i -g agent-gear@latest` 并解析全局 bin 下入口 JS 绝对路径；无全局写权限时回落 `npm install --prefix ~/.zag/app agent-gear@latest`（受管安装，入口 `~/.zag/app/node_modules/...`）；
3. 守护单元的执行体恒为 `process.execPath`（node 绝对路径）+ 入口 JS 绝对路径 + 显式 `PATH` 环境变量——**从不写裸 `agent-gear` / `node` 命令名**，nvm/fnm/volta/Homebrew 用户的极简 systemd/launchd `PATH` 不构成故障；
4. `ssh-bootstrap` P2a 输出的即此稳定入口绝对路径，P2b 直接复用（远端同一套解析口径）。

**健康校验（`registered` / `INVALID_KEY` 衔接）**：启动后以常量间隔轮询 `~/.zag/run/daemon-status.json`（§4.3），等待 `state=connected`（成功）→ 退出码 0；`state=error` 且 `errorCode=INVALID_KEY`（或 `VERSION_MISMATCH`）→ 立即映射 §3.3 退出码（7 / 2），不空等超时；超时常量（默认 30s）→ `HEALTH_CHECK_TIMEOUT` 退出码 6。PID 存活仅是前置快检。

### 5.2 守护注册适配层

三平台适配器共享同一接口语义（`register / unregister / query / stop`），差异收敛在模板与注册命令：Linux `systemctl --user`、macOS `launchctl`、Windows 任务 XML + `schtasks`（或等价注册 API）。模板生成为纯函数（便于逐字单测）；所有外部命令 `execFile` 直传参数数组，禁止 `shell: true`。

### 5.3 Windows 隐藏运行与保活边界

- **无窗口**：计划任务动作不直接拉起控制台程序，经隐藏启动包装（`wscript //B //Nologo` 静默启动，stdout/stderr 重定向到日志文件），杜绝黑框闪现。
- **包装脚本治理**：`launch-hidden.vbs` 由模板生成（内嵌 node 绝对路径、入口 JS 绝对路径、日志绝对路径），落盘 `%USERPROFILE%\.zag\run\launch-hidden.vbs`；权限与 `config.toml` 同级（`icacls /inheritance:r /grant:r <user>:F`，防其它用户/提权篡改启动参数与重定向目标）；`service install` 幂等覆盖更新，`service uninstall` 与任务定义一并删除。
- **保活边界**：用户级计划任务在「用户已登录」会话内自启（AtLogOn）+ 失败自动重启（`RestartCount`/`RestartInterval`）；「注销后继续运行 / 开机自启」需管理员权限配置「不管用户是否登录都要运行」——CLI 检测当前能力并给出明确提示，不自动提权。

### 5.4 日志落盘与滚动（机制选型闭合）

**落盘机制选型 = 方案 A：启动器层重定向，不动 vendored `logger` 单例**（决策 D11）：`observability/logger.ts` 顶层单例继续同步写 stdout（fd 1），各业务模块 import 不变——守护模式下由**启动器层**承接落盘：

| 平台 | 落盘通道 | 滚动 |
|------|---------|------|
| Linux | systemd 按 unit 重定向进 journald（主）；文件兜底可选 | journald 自管理；文件兜底走启动时滚动 |
| macOS | LaunchAgent `StandardOutPath`/`StandardErrorPath` → `~/.zag/logs/agent-gear.log` | `service install`/启动前检查大小，超阈值轮转 `agent-gear.log.1`（保留 N 份） |
| Windows | `launch-hidden.vbs` 包装内 append 重定向 → `%USERPROFILE%\.zag\logs\agent-gear.log` | 同上，启动前轮转/截断 |

即**基础滚动/截断机制**落在「启动时轮转 + 跟踪器兼容」，不在进程内做每条日志的滚动判断；`service logs -f` 内置跟踪器记住读取偏移、增量输出、轮转后自动重开新文件。该机制不触碰 `src/observability/**`（`T-OBS8` vendored 守卫零冲突），也不需要 `packages/observability` 引入 `ZAG_LOG_FILE` 类 env（如后续需要进程内直写文件，再走 vendor 流程演进）。

**脱敏扩展 = vendor 流程（决策 D12）**：`REDACT_PATHS` 现状不含 `key`/`controllerKey`/`resumeToken`——按 `docs/engineering/common-rules.md` vendor 流程执行：先改 `contracts/observability.md` §6.1 脱敏名单（新增 `key`、`controllerKey`、`resumeToken`、`*.key`、`*.controllerKey`、`*.resumeToken` 等精确路径，避免裸 `*.value` 类误伤），再改 `packages/observability/src/logger.ts` 单源，跑 `node scripts/sync-observability.mjs` 同步 5 份副本一并提交；**同时 CLI 侧纪律独立成立**：Key/resumeToken 原文永不进入日志字段（`--key`/`--key-stdin` 读入后即从 argv/环境视图不可见、日志只记 `keyPrefix` 级别信息），脱敏名单是纵深防御而非唯一防线。

### 5.5 SSH 远程引导（三段协议 + 防注入）

```mermaid
sequenceDiagram
    participant U as 用户本机
    participant B as agent-gear ssh-bootstrap
    participant S as 系统 ssh 客户端
    participant R as 远端主机

    U->>B: ssh-bootstrap <target> --server --key-stdin
    B->>B: 目标白名单校验（user@host / 别名 / IPv6，拒绝 shell 元字符）
    B->>S: execFile('ssh', ['-T', ..., '--', target, <P1 探针>])（独立调用 1）
    S->>R: SSH 加密通道
    R-->>B: {os, defaultShell(POSIX/CMD/PowerShell), nodeVersion, pm, installed}
    alt Node 缺失/过低
        B-->>U: 引导提示（或 --install-node 自动安装分支）
    end
    B->>S: execFile('ssh', ['-T', ..., '--', target, <shell>, '-']) P2a 安装脚本经 stdin（独立调用 2，零敏感信息）
    S->>R: SSH 加密通道
    R->>R: 保 Node → npm i -g agent-gear@latest → 输出稳定入口绝对路径
    R-->>B: {agentGearEntryAbsPath}
    B->>S: execFile('ssh', ['-T', ..., '--', target, <入口>, 'service','install','--server',...,'--key-stdin'])（独立调用 3）
    S->>R: SSH 加密通道（该次 ssh 的 stdin = 纯 Key）
    R->>R: key-stdin 写 config + 权限收紧 → 注册守护 → 启动 → 健康校验
    R-->>B: 阶段化结果 + 健康状态（connected / INVALID_KEY / 超时）
    B-->>U: 成功上线 / 失败阶段 + 可行动原因
```

**Key 通道纪律（P2b，规避 stdin 协议冲突）**：脚本与 Key **不在同一个 ssh 通道**——P2a 脚本自身消费 stdin 时无法再向脚本内进程喂「Key 帧」（heredoc 嵌脚本正文则 Key 落入脚本文本，还有 `set -x`/回显风险，已否决）。P2b 为独立一次 `ssh -T`，远端执行 `agent-gear service install --key-stdin`，**纯 Key 只写入该次 ssh 的 stdin**：Key 零进脚本正文、零进 argv、零进 shell 拼接，跨 POSIX / PowerShell / CMD 均可靠（`--key-stdin` 由 CLI 读 stdin 进程内写文件）。

**默认 Shell 判别（P1）**：Windows OpenSSH Server 的默认 shell 可能是 CMD 也可能是 PowerShell，**绝不假设默认 shell 语法**——P1 用三段最小探针逐层判别（POSIX `uname -s` → CMD `cmd /c ver` → PowerShell `-NoProfile -NonInteractive` 单表达式），P2a 脚本形态与启动命令（`sh -s` / `powershell -NoProfile -NonInteractive -Command -` / `cmd /c` 单行形态）按判别结果显式装配；CMD 下不做多行脚本假设。

防注入纪律：

1. 本地 `ssh` 调用一律 `execFile`/`spawn` 直传参数数组（**严禁 `shell: true`**）；目标、端口、identity 路径过白名单后作为独立 argv 传递，**目标参数前显式加 `--` 分隔符**（杜绝 `-oProxyCommand=...` 形态的选项注入），目标正则要求 `user` 首字符为 `[A-Za-z0-9]`；目标语法兼容 SSH Config Host 别名（不含 `@`）与 IPv6（`user@[...]`），以贴合 `~/.ssh/config` 日常用法；
2. 远端脚本为**模板化常量 + 严格转义的插值**，用户可控值（server/name）经 POSIX `sh` 单引号转义函数 / PowerShell 单引号双写规则处理；Key 一律不进脚本（P2b 通道）；
3. Key 经 P2b 独立 ssh stdin → 远端 `agent-gear --key-stdin` 进程内写文件——远端 `ps aux` / 任务列表不可见；
4. 远端各段均 `-T` 无 TTY、幂等（重跑即续跑/升级）；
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
| D5 | Key 传输 | 远端命令行参数 / 嵌入脚本 heredoc | **独立一次 `ssh -T` 的 stdin 直喂 `--key-stdin`（P2b）** | **B** | 验收硬指标：Key 不出现在远端进程命令行；脚本与 Key 共用同一 stdin 存在协议冲突（脚本消费 stdin），heredoc 嵌正文有 `set -x`/回显风险——独立通道两者皆免 |
| D6 | 远端安装器 | 纯 shell 脚本完成全部步骤 | **两段分工（P2a shell 保 Node + 装包；P2b `agent-gear` 自身幂等安装）** | **B** | 平台差异收敛进 CLI 单一实现，shell 层只做「保 Node + 装包」，三端一致性与可测性更好；P2b 独立通道兼解 Key 传输冲突（D5） |
| D7 | 上线检测 | GraphQL Subscription | 弹窗作用域短轮询 | **B** | 全仓无 Subscription 契约，为单点引入推送链路不成比例；3s 作用域轮询成本可忽略且与既有 15s 轮询口径同源 |
| D8 | 日志滚动 | 系统 logrotate/事件日志 | 内置自滚动 | **B** | 跨平台一致（Windows 无 logrotate）；阈值常量化便于调优 |
| D9 | 本地控制器升级 | service install 幂等重跑升级 | 远程下发升级命令 | **A** | 维持「本地控制器不做远程升级」口径（避免用户进程退出无人拉起）；升级即重跑安装命令/手动引导 |
| D10 | 远端缺 Node | 仅引导提示 | `--install-node` 可选自动（包管理/NodeSource/nvm、winget + 官方安装包兜底） | **B（可选开关）** | 默认保守（不动用户系统），显式开启才自动装；失败输出官方安装指引 |
| D11 | 守护日志落盘 | 进程内文件流（改 `packages/observability` 支持 `ZAG_LOG_FILE` 类 env，走 vendor 流程同步 5 包） | **启动器层 stdout/stderr 重定向 + 启动时滚动（journald / LaunchAgent StandardOutPath / 隐藏包装器）** | **B** | `logger` 单例同步写 stdout 是 5 包全等生成物（T-OBS8），进程内改造动共享模块、影响面大；启动器重定向零侵入、三平台原生语义（journald 自管理），且满足「基础滚动/截断」验收 |
| D12 | Key/resumeToken 脱敏 | 仅 CLI 侧自律（不进日志字段），不动 `REDACT_PATHS` | **vendor 流程扩展 `contracts/observability.md` §6.1 + `packages/observability` + 5 副本**（并保留 CLI 侧自律） | **B** | 脱敏名单是共享纵深防御，`key`/`resumeToken` 缺失是真实缺口；走 vendor 流程（改契约 → 改单源 → sync）不违反 T-OBS8；CLI 侧自律独立成立互为兜底 |
| D13 | 守护执行体路径 | 裸命令名（`agent-gear`，依赖 PATH） | **`process.execPath` + 稳定入口 JS 绝对路径 + 显式 `PATH` 注入**（npx 临时缓存自动落定全局/受管安装） | **B** | npx `_npx/<hash>` 缓存随时被清；systemd/launchd 默认 PATH 无 nvm/fnm/volta/Homebrew——裸命令名两头踩坑，绝对路径一并消解 |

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

- **Key 保密**：明文不落日志（`REDACT_PATHS` vendor 流程扩展 + CLI 侧不落字段双防线）、不落远端 argv、不落脚本正文、不落状态文件；Web 复制后掩码；远端一律 P2b 独立 stdin 通道（`--key-stdin`）。
- **文件权限**：`config.toml` POSIX `0600` / Windows `icacls` 移除继承仅授当前用户；目录同标准；Windows `launch-hidden.vbs` 包装脚本同级 `icacls` 保护（防提权篡改启动参数）。
- **注入防护**：目标/端口/路径白名单校验（`user` 首字符 `[A-Za-z0-9]`，兼容 SSH Config 别名与 IPv6，拒绝一切 shell 元字符）；`ssh` 调用无 shell 拼接且目标前加 `--` 分隔符（防 `-o...` 选项注入）；远端脚本模板化 + 严格转义；PowerShell 走 `-NoProfile -NonInteractive` 且脚本经 stdin。
- **执行入口防篡改/防漂移**：守护执行体恒为 `process.execPath` + 稳定入口绝对路径（§5.1），不依赖 PATH、不受 npx 缓存清理影响。
- **凭据边界**：不读取、不存储 SSH 私钥内容；复用 ssh-agent 认证。
- **最小权限**：Windows 默认免管理员；提权场景（注销后保活）仅提示不代办。

### 7.3 可观测性

- 日志：pino 单例写 stdout、启动器层重定向落盘（§5.4）；字段字典与 `service` 命名（`agent-gear`）遵守 `contracts/observability.md`；`component` 区分 `service` / `ssh-bootstrap` / `daemon-status`；错误对象进 `err` 字段（含 §3.3 错误码）；`REDACT_PATHS` 经 vendor 流程补 `key`/`controllerKey`/`resumeToken` 系（D12）。
- 用户可见输出（CLI stdout）与运维日志（pino）分离：stdout 给人读（安装结果/进度/提示），pino 给机器（含错误码），互不泄漏敏感值。
- 运行态可查：`service status` 暴露 PID（`~/.zag/run/agent-gear.pid`）+ `daemon-status.json` 连接状态/错误码；ssh-bootstrap 结束输出健康校验结果（connected / INVALID_KEY / 超时）；Web 指示器反映服务端注册事实（`controllers.status`）。
- 远端引导各阶段失败输出「失败阶段 + 错误码 + 可行动原因」，可直接定位（探测/装包/配置/启动/校验）。

## 8. 项目结构（模块落位）

```
packages/agent-controller/
├── src/
│   ├── index.ts                     # 【补齐】controller.name 读取优先级（--name > 配置 > hostname()）
│   ├── config.ts                    # 【补齐】saveControllerNameToConfig
│   ├── daemon.ts                    # 【迁移】PID: tmpdir()/agent-gear.pid → ~/.zag/run/agent-gear.pid（旧路径兼容清理）
│   ├── commands/
│   │   ├── service.ts               # service 子命令族入口（install/uninstall/status/logs）
│   │   └── ssh-bootstrap.ts         # SSH 远程一键引导入口（P1/P2a/P2b 三段编排）
│   └── service/                     # 守护注册器适配层（systemd/launchd/TaskScheduler）
│       ├── entry.ts                 # 稳定入口解析（npx 临时缓存 → 全局/受管安装，D13）
│       ├── templates/               # 单元模板纯函数（unit/plist/任务 XML/launch-hidden.vbs）
│       ├── permissions.ts           # 0600 / icacls 权限收紧（含包装脚本）
│       ├── log-file.ts              # 启动时滚动 + logs -f 内置跟踪
│       ├── status-file.ts           # ~/.zag/run/daemon-status.json 读写（健康校验事实源）
│       └── remote/                  # P1 多形态探针 + P2a 安装脚本装配（POSIX/CMD/PowerShell）
└── README.md                        # 三端守护与 SSH 引导说明（文档更新）

packages/observability/src/logger.ts # 【vendor 流程】REDACT_PATHS 增 key/controllerKey/resumeToken 系
packages/agent-controller/src/observability/  # 【生成物】sync-observability.mjs 同步（禁手改）

apps/agent-web/
├── src/components/settings/         # 接入引导弹窗（升级）与上线指示器
└── src/lib/command-template.ts      # 命令模板扩展（service install / ssh-bootstrap / Windows 形态）

contracts/
├── agent-gear-cli.md                # 新增：CLI 命令面契约（§3.1 为唯一输入口径）
└── observability.md                 # 【增量】§6.1 脱敏名单（D12，先契约后单源再同步）
```

（文件级改动与任务拆解由下游「实现方案」节点展开。）

## 9. 测试策略（设计维度）

> 详细测试矩阵、用例编写与任务拆解由下游「实现方案」节点负责；此处仅固定「必须可测的设计维度」。

| 维度 | 可测性设计 |
|------|-----------|
| 守护模板生成 | unit/plist/任务 XML/launch-hidden.vbs 由纯函数生成 → 单测逐字断言关键字段（Restart/KeepAlive/AtLogOn/重启策略/**node+入口绝对路径与 PATH 注入**/日志路径） |
| 稳定入口解析 | 入口解析纯函数 + 可注入 npm 执行器 → 断言 npx 临时缓存路径触发全局/受管安装、失败回落、ExecStart 恒为绝对路径（D13） |
| 幂等更新 | 注册器接口可注入假平台命令 → 断言重复 install 只有一份注册、先停后起 |
| 配置读写 | `--name` 落盘 `controller.name` 并按 `--name > 配置 > hostname()` 生效（补 `saveControllerNameToConfig`）；`--key-stdin` 读入与落盘 → 断言 argv/日志/状态文件均无明文 Key |
| PID 迁移 | 断言新路径 `~/.zag/run/agent-gear.pid` 读写、旧 `tmpdir()` 路径回退读取与 install/uninstall 清理 |
| 健康校验状态机 | 注入假状态文件序列 → 断言 connected→0、INVALID_KEY→7、VERSION_MISMATCH→2、超时→6，不以 PID 存活充当健康判据 |
| 权限保护 | 权限命令生成为纯函数（`icacls` 参数数组）→ 断言 `/inheritance:r` + 仅当前用户（含 launch-hidden.vbs）；POSIX 断言 `0600` |
| 日志脱敏 | `REDACT_PATHS` 扩展后单测（key/controllerKey/resumeToken 系）+ T-OBS8 一致性（单源与 5 副本全等） |
| 日志滚动与跟踪 | 启动时轮转逻辑对临时文件断言；`logs -f` 跟踪器断言增量输出与轮转切文件 |
| 进程树清理 | 复用 win32 `taskkill /T /F` / POSIX 进程组语义 → 断言 uninstall 停整树并清理包装脚本 |
| 远端探测/部署装配 | P1 三段探针与 P2a 双形态脚本装配纯函数 → 断言 POSIX/CMD/PowerShell 分支与输出稳定入口；含恶意字符的目标/name 输入 → 断言拒绝或转义安全 |
| SSH 防注入 | 断言目标正则（首字符 `[A-Za-z0-9]`、别名/IPv6 兼容）、`--` 分隔符存在、Key 只出现在 P2b ssh 的 stdin（argv/脚本正文零 Key） |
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
