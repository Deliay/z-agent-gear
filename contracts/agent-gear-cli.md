# agent-gear CLI 命令面契约 v1

## 1. 概述

定义 `agent-gear`（`packages/agent-controller`）面向用户与脚本的**守护进程管理**（`service` 子命令族）与 **SSH 远程一键引导**（`ssh-bootstrap` 子命令）命令面。

本契约是 CLI 参数、退出码、错误码、状态文件与远端三段协议的**唯一裁决面**；实现与测试以本文为准。本契约**不改变**既有的默认前台运行、`mcp-proxy`、`mcp`、`harness`、`github-token` 行为，也不改变 `contracts/agent-controller-websocket.md` 的注册协议。

### 1.1 全局约定

| 项 | 约定 |
|---|---|
| 运行时 | Node.js ≥ 20（本机与远端一致） |
| 平台矩阵 | `linux` / `darwin` / `win32`；其他平台 `UNSUPPORTED_PLATFORM` |
| 输出通道 | 用户可见结果走 **stdout** 纯文本；结构化运维日志走 **stderr** 的 pino 单行 JSON（口径见 `contracts/observability.md`） |
| Key 纪律 | 明文 Key 永不出现在进程 argv（远端）、安装脚本正文、日志字段、状态文件与用户输出中；仅允许写入 `~/.zag/config.toml` |
| 绝对路径 | 守护执行体恒为 `node` 绝对路径（`process.execPath`）+ 入口 JS 绝对路径；禁止裸 `agent-gear` / `node` 命令名 |
| 外部命令 | 一律 `execFile`/`spawn` 参数数组直传，禁止 `shell: true` 拼接用户输入 |

### 1.2 退出码

`service` 与 `ssh-bootstrap` 使用独立的服务退出码语义（与 `src/exit-codes.ts` 的运行时 `0/1/42` 物理分离）：

| 退出码 | 语义 |
|---|---|
| 0 | 成功 |
| 1 | 用法错误（参数互斥/语法非法；零副作用） |
| 2 | 平台或运行环境不满足（`UNSUPPORTED_PLATFORM` / `NODE_MISSING` / `NODE_VERSION_TOO_LOW`） |
| 3 | 配置写入/守护注册/启动失败（`CONFIG_WRITE_FAILED` / `SERVICE_INSTALL_FAILED` / `SERVICE_START_FAILED`） |
| 4 | 未安装或未运行（`SERVICE_NOT_INSTALLED`） |
| 5 | SSH 通道/目标/远端安装失败（`SSH_CONNECT_FAILED` / `SSH_TARGET_INVALID` / `REMOTE_OS_UNSUPPORTED` / `REMOTE_INSTALL_FAILED`） |
| 6 | 健康校验超时（`HEALTH_CHECK_TIMEOUT`） |
| 7 | 服务端拒绝 Key（`INVALID_KEY`） |

### 1.3 错误码

错误码稳定可机器读取，输出于 stderr 结构化日志的 `err.code`；同时给人读的可行动提示。

| 错误码 | 场景 | 退出码 |
|---|---|---|
| `UNSUPPORTED_PLATFORM` | 非 `linux` / `darwin` / `win32` 或无法判别 | 2 |
| `NODE_MISSING` | 远端无 Node 且未指定 `--install-node` | 2 |
| `NODE_VERSION_TOO_LOW` | Node < 20（本机或远端） | 2 |
| `VERSION_MISMATCH` | 服务端拒绝客户端版本（守护健康校验映射） | 2 |
| `CONFIG_WRITE_FAILED` | 配置写入/权限收紧失败，或缺少可写入的 Key | 3 |
| `SERVICE_INSTALL_FAILED` | 守护单元/计划任务注册失败 | 3 |
| `SERVICE_START_FAILED` | 守护启动失败或启动前 PID 不存活 | 3 |
| `SERVICE_NOT_INSTALLED` | `uninstall` / `status` / `logs` 时未安装（`uninstall` 未安装仍返回成功并提示） | 4 |
| `SSH_CONNECT_FAILED` | SSH 连接/认证失败或通道超时 | 5 |
| `SSH_TARGET_INVALID` | `<target>` 语法非法（含注入字符） | 5 |
| `REMOTE_OS_UNSUPPORTED` | 远端 OS/默认 Shell 无法判别 | 5 |
| `REMOTE_INSTALL_FAILED` | 远端客户端安装失败 | 5 |
| `HEALTH_CHECK_TIMEOUT` | 健康校验超时（默认 30s） | 6 |
| `INVALID_KEY` | 服务端拒绝 Key（复用服务端语义） | 7 |

---

## 2. `agent-gear service`

### 2.1 `service install`

```
agent-gear service install [--server <url>] [--key <key>] [--key-stdin] [--name <name>] [--no-start]
```

| 参数 | 必填 | 说明 |
|---|---|---|
| `--server <url>` | 否 | 平台端点；缺省沿用配置文件/env（优先级 CLI > env > file） |
| `--key <key>` | 二选一 | 接入 Key（本机一次性命令场景）；写入后立即丢弃，不打印 |
| `--key-stdin` | 二选一 | 从 stdin 读取 Key（脚本化/远程场景，规避 argv 暴露） |
| `--name <name>` | 否 | 控制器名称；缺省沿用配置/主机名 |
| `--no-start` | 否 | 仅注册不启动（调试用） |

语义（跨平台一致）：

1. 校验平台与 Node ≥ 20。
2. **稳定入口落定**：`realpath` 自身入口；若位于 `_npx/` 临时缓存、`tmpdir()` 下或源码 `.ts` 形态 → 优先 `npm i -g agent-gear@latest` 并解析全局入口，失败回落 `npm install --prefix ~/.zag/app agent-gear@latest`；源码模式回落同包 `dist/index.js`，缺失以 `SERVICE_INSTALL_FAILED` 给出「先构建」提示。
3. 写入 `~/.zag/config.toml`（`key.value` / `server.endpoint` / `controller.name`）并权限收紧（POSIX `0600`，目录 `0700`；Windows `icacls /inheritance:r /grant:r <user>:F`）。
4. 幂等注册守护单元：已注册则先停止旧实例（进程树级）再覆盖注册。
5. 启动守护并做健康校验（见 §5）；`--no-start` 跳过。
6. 输出安装结果与平台提示（Linux linger / Windows 注销后保活）；输出零明文 Key。

**参数互斥**：`--key` 与 `--key-stdin` 同时出现 → 用法错误，退出码 1，零副作用（不写配置、不注册单元）。
**缺 Key**：二者皆缺且配置中无 Key → `CONFIG_WRITE_FAILED`，退出码 3。
**幂等**：重复执行 = 更新配置 + 平滑重启；同一时刻至多一个守护实例、至多一份注册项。

### 2.2 `service uninstall`

```
agent-gear service uninstall
```

停止守护进程及**完整子进程树**（含 ACP 子进程），注销并删除守护单元/计划任务/隐藏启动包装；清理 PID 与状态文件；**保留 `config.toml`**。未安装时执行成功并提示「未安装」；重复执行幂等。

### 2.3 `service status`

```
agent-gear service status
```

输出安装态（已注册/未注册）、运行态（running/stopped）、守护机制（`systemd` / `launchd` / `task-scheduler`）、PID、最近连接状态（`connected` / `disconnected` / `error` + 时间点）。退出码：运行中 `0`，未运行或未安装 `4`。

### 2.4 `service logs [-f]`

| 平台 | 取源 | `-f` 跟踪 |
|---|---|---|
| Linux | `journalctl --user -u agent-gear`（存在则快捷调用） | 透传 `journalctl -f` |
| macOS | `~/.zag/logs/agent-gear.log` | 内置文件跟踪 |
| Windows | `~/.zag/logs/agent-gear.log` | 内置文件跟踪（不依赖外部 `tail`） |

内置跟踪器记录读取偏移，日志轮转/截断后自动重开新文件。未安装时返回 `SERVICE_NOT_INSTALLED`（退出码 4）。

---

## 3. `agent-gear ssh-bootstrap`

```
agent-gear ssh-bootstrap <target> [--port <port>] [--identity <path>]
                          --server <url> [--key <key> | --key-stdin] [--name <name>] [--install-node]
```

| 参数 | 必填 | 说明 |
|---|---|---|
| `<target>` | 是 | 远端目标 `[user@]host`，支持 SSH Config 别名与 `user@[2001:db8::1]` IPv6 形态 |
| `--port` | 否 | SSH 端口，默认 22 |
| `--identity` | 否 | 私钥路径，直传 `ssh -i`（仅路径入参，不读私钥内容） |
| `--server` | 是 | 平台端点（透传远端 `service install`） |
| `--key` / `--key-stdin` | 二选一 | 同 `service install`；Key 经 P2b 独立 ssh stdin 直喂 |
| `--name` | 否 | 控制器名称（透传远端） |
| `--install-node` | 否 | 远端缺 Node 时自动安装（默认仅引导提示） |

### 3.1 目标白名单

```
user   := [A-Za-z0-9][A-Za-z0-9._-]*
host   := [A-Za-z0-9._:-]+ | \[[0-9A-Fa-f:]+\]
target := host | user@host
```

校验规则：

- `user` 首字符必须匹配 `[A-Za-z0-9]`，其余字符匹配 `[A-Za-z0-9._-]`；
- `host` 字符集 `[A-Za-z0-9._:-]`，或以 `[...]` 包裹的 IPv6；
- 拒绝任何空白、shell 元字符（`;` `|` `&` `$` `` ` `` `'` `"` `\` `<` `>` `(` `)` `{` `}` `*` `?` `!` `#` `~`）与首字符 `-`；
- 非法目标 → `SSH_TARGET_INVALID`（退出码 5），**不 spawn `ssh`**。

### 3.2 三段远端协议

每次均为独立的 `ssh -T ... -- <target> ...` 调用；脚本经 stdin 下发；Key 与脚本正文**不在同一通道**。

| 阶段 | 通道与输入 | 输出/副作用 | 失败出口 |
|---|---|---|---|
| P1 探测 | 多形态最小探针逐层判别默认 shell：POSIX `uname -s` → CMD `cmd /c ver` → PowerShell `powershell -NoProfile -NonInteractive` 单表达式；同时采集 Node/npm | 远端 OS、默认 shell 家族（`POSIX` / `CMD` / `PowerShell`）、Node 版本、npm 可用性 | `REMOTE_OS_UNSUPPORTED` / `NODE_MISSING` / `NODE_VERSION_TOO_LOW` |
| P2a 安装（无敏感信息） | 按 P1 结果装配的安装脚本经 stdin 执行（CMD 为单行 argv）：可选保 Node → `npm i -g agent-gear@latest` → 输出 `ZAG_ENTRY={"node":"<nodeAbs>","entry":"<entryAbs>"}` | 远端稳定入口绝对路径 | `REMOTE_INSTALL_FAILED` |
| P2b 配置与守护注册（Key 专属通道） | 独立一次 `ssh -T -- <target> "<nodeAbs>" "<entryAbs>" service install --server <url> [--name <name>] --key-stdin`，**纯 Key 直接写入该次 ssh 的 stdin** | 远端写配置 + 权限收紧 + 幂等注册 + 启动 + 健康校验 | `CONFIG_WRITE_FAILED` / `SERVICE_START_FAILED` / `HEALTH_CHECK_TIMEOUT` / `INVALID_KEY` |

约束：

- 非法目标在 P1 前拒绝；`--port` / `--identity` 作为独立 argv 直传；目标前必须有 `--` 分隔符；
- P2a 脚本正文与 P1/P2a 的 argv **零 Key**；P2b 的 stdin **恰为纯 Key**（允许末尾换行）；
- 阶段失败即终止后续阶段，输出失败阶段 + 错误码 + 可行动原因；重复执行全幂等（升级 + 更新配置 + 平滑重启）。

---

## 4. 本机状态文件与守护生成物

| 路径（`~` = 用户主目录） | 内容 |
|---|---|
| `~/.zag/config.toml` | `key.value` / `server.endpoint` / `controller.name` / `resumeToken.value`（schema 零新增） |
| `~/.zag/run/agent-gear.pid` | 守护进程 PID；**唯一判活来源**（禁止回退旧 `tmpdir()/agent-gear.pid`） |
| `~/.zag/run/daemon-status.json` | 守护状态事实源；`schemaVersion:1` |
| `~/.zag/logs/agent-gear.log`（`.1`~`.3`） | 守护进程日志，启动前按 10MB 轮转、保留 3 份 |
| `~/.zag/run/launch-hidden.vbs` | Windows 隐藏启动包装（`icacls` 保护，`uninstall` 清理） |
| `~/.config/systemd/user/agent-gear.service` | Linux systemd **user** unit（`Restart=always`、`RestartSec=5`、`WantedBy=default.target`） |
| `~/Library/LaunchAgents/com.zeroash.agent-gear.plist` | macOS LaunchAgent（`KeepAlive`、`RunAtLoad`） |
| Windows 计划任务 `AgentGearController` | 用户级 `AtLogOn` + 失败重启 + `wscript //B //Nologo <wrapper>` |

### 4.1 `daemon-status.json`

```json
{
  "schemaVersion": 1,
  "state": "connecting",
  "errorCode": "INVALID_KEY",
  "endpoint": "https://example.com",
  "platform": "linux",
  "pid": 12345,
  "connectedAt": "2026-12-09T00:00:00.000Z",
  "lastHeartbeatAt": "2026-12-09T00:00:00.000Z",
  "updatedAt": "2026-12-09T00:00:00.000Z"
}
```

- `state` 取值：`connecting` / `connected` / `disconnected` / `error`；
- `error` 为**终态**：随后的 `disconnect` 不得覆盖为 `disconnected`；下一次 `connect` 才重置为 `connecting`；
- 原子写（临时文件 + rename）；读取容忍缺失/损坏（视为未连接，不抛错）；
- 只读消费方：`service status`、`service install` 健康校验、`ssh-bootstrap`。

### 4.2 旧 PID 清理

旧路径 `tmpdir()/agent-gear.pid` **只做 `unlink` 清理**：不读取内容、不用于判活、绝不依据旧 PID 发送信号（防 PID 复用误杀）。清理时机：`writePid()`、`removePid()`、`service install`、`service uninstall`。

### 4.3 内部隐藏参数 `--service-managed`

`--service-managed` 是**内部参数（非用户面）**，仅由三平台守护模板注入（systemd `ExecStart` / launchd `ProgramArguments` / Task Scheduler → `launch-hidden.vbs` 启动命令），不出现在帮助信息中。

- 带该标记：`index.ts` 注入连接状态回调（写 `daemon-status.json`）并执行启动前日志轮转；
- 不带该标记（默认前台 / cloud-host / 手动调试）：**不注入回调、不写状态文件、不轮转日志**，既有事件与退出码零变化。

---

## 5. 健康校验

`service install` 启动守护后轮询 `~/.zag/run/daemon-status.json`：

| 观测 | 结果 |
|---|---|
| `state = connected` | 成功，退出码 0 |
| `state = error` 且 `errorCode = INVALID_KEY` | 退出码 7（不空等超时） |
| `state = error` 且 `errorCode = VERSION_MISMATCH` | 退出码 2 |
| 超时（默认 30s，常量） | `HEALTH_CHECK_TIMEOUT`，退出码 6 |

PID 存活仅作启动前置快检，**不作为健康判据**；状态文件损坏按未连接降级处理。

防假成功：启动前清理旧状态文件；读取到 `connected` 时还必须满足 `status.pid` 与 PID 文件指向的存活进程一致（旧状态/僵尸 PID 不得冒充健康）。启动宽限（默认 5s）内 PID 尚未写入视为慢启动继续等待，宽限后才映射 `SERVICE_START_FAILED`。

---

## 6. 与其它契约的关系

- `contracts/agent-controller-websocket.md`：`register` / `registered` / `error` / `heartbeat` / `shutdown` 零变更；健康校验消费既有连接生命周期，不新增线上事件。
- `contracts/agent-controller.graphql`：`controllers`（`id` / `keyId` / `status` / `hostname` / `lastHeartbeatAt`）与 `controllerKeys` 零变更，作为 Web 上线检测数据源。
- `contracts/observability.md`：`service` / `ssh-bootstrap` / `daemon-status` 使用统一日志口径；`key` / `controllerKey` / `resumeToken` 系字段由 §6.1 脱敏名单纵深防御。
