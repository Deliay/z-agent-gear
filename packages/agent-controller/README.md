# agent-gear

本地与云端工作容器共用的控制器 CLI 客户端：连接 `controller-api`（标准会话/工具通道）与 `cloud-controller` `/worker`（云电脑模式工作负载与升级通道），负责拉起 ACP 子进程、执行工作负载脚本、管理 GitHub 凭据与 Git 提交身份、扫描项目工作流模板与仓库内建知识库。

本 README 重点说明 **守护进程管理（`service`）** 与 **SSH 远程一键引导（`ssh-bootstrap`）**。CLI 命令面唯一契约见 [`contracts/agent-gear-cli.md`](../../contracts/agent-gear-cli.md)。

## 前置条件

- Node.js **≥ 20**（本机与远端目标机一致）。
- 需要远程部署时：本机具备系统 `ssh` 客户端（Windows 10/11 内置 OpenSSH Client），远端 Windows 需已启用 OpenSSH Server。
- 认证复用本机 SSH 客户端 / SSH Agent；CLI **不读取、不存储**私钥内容。

## 一条命令本机接入

```bash
# 仅本机安装（Key 经 stdin，避免进入 shell 历史/argv）
npx -y agent-gear@latest service install --server <url> --key-stdin --name <name>

# 或一次性显式传入 Key（写入后立即丢弃，不打印）
npx -y agent-gear@latest service install --server <url> --key <key>
```

安装编排：

1. 校验平台与 Node ≥ 20；
2. 落定稳定入口（npx 临时缓存 → 全局/受管安装；执行体恒为 `node` 绝对路径 + 入口 JS 绝对路径 + 显式 `PATH`）；
3. 写 `~/.zag/config.toml`（`key.value` / `server.endpoint` / `controller.name`）并权限收紧（POSIX `0600`；Windows `icacls` 移除继承并仅授权当前用户）；
4. 平台原生守护注册（Linux systemd user unit / macOS LaunchAgent / Windows 用户级计划任务 + 隐藏启动包装）；
5. 启动并做健康校验（`~/.zag/run/daemon-status.json`；`INVALID_KEY` → 退出码 7，超时 → 6）。

重复执行 = 更新配置 + 平滑重启；不产生双实例或重复注册项。

## 守护进程管理

```bash
agent-gear service status     # 安装态/运行态/机制/PID/最近连接（运行中 exit 0，未运行/未安装 exit 4）
agent-gear service logs       # Linux: journalctl --user -u agent-gear；macOS/Windows: 内置文件读取
agent-gear service logs -f    # 内置增量跟踪（轮转后自动切新文件，不依赖外部 tail）
agent-gear service uninstall  # 停进程树 + 注销单元/任务 + 清理 PID/状态；保留 config.toml
```

| 平台 | 守护机制 | 生成物 |
|---|---|---|
| Linux | systemd **user** unit（`Restart=always`、`RestartSec=5`） | `~/.config/systemd/user/agent-gear.service` |
| macOS | LaunchAgent（`KeepAlive`、`RunAtLoad`） | `~/Library/LaunchAgents/com.zeroash.agent-gear.plist` |
| Windows | 用户级计划任务（`AtLogOn` + 失败重启） | 计划任务 `AgentGearController` + `~/.zag/run/launch-hidden.vbs` |

平台提示（不自动提权）：

- Linux 注销后保活：`loginctl enable-linger <user>`；
- Windows 注销后保活：需管理员配置「不管用户是否登录都运行」或开机自启。

## SSH 远程一键引导

```bash
agent-gear ssh-bootstrap [user@]host --server <url> --key-stdin [--name <name>]
# 可选：--port 2222 --identity ~/.ssh/id_ed25519 --install-node
```

支持 SSH Config 别名（`my-dev-box`）与 IPv6（`user@[2001:db8::1]`）；拒绝 shell 元字符与首字符 `-`，目标前显式 `--` 防选项注入。

三段协议（每次均为独立 `ssh -T -- <target> ...` 调用）：

| 阶段 | 通道 | 内容 |
|---|---|---|
| P1 探测 | argv（无敏感信息） | 逐层判别 POSIX `uname -s` / CMD `cmd /c ver` / PowerShell，并采集 Node/npm |
| P2a 安装 | stdin 脚本（CMD 为单行 argv） | 可选保 Node → `npm i -g agent-gear@latest` → 输出 `ZAG_ENTRY` 绝对入口 |
| P2b 配置 | **纯 Key 写入该次 ssh 的 stdin** | 远端 `service install --key-stdin`：写配置 + 注册守护 + 启动 + 健康校验 |

**安全纪律**：Key 不出现在远端进程命令行、P1/P2a 脚本正文或日志中；仅 P2b 的 stdin 携带纯 Key。

## 本机状态文件

| 路径 | 说明 |
|---|---|
| `~/.zag/config.toml` | Key / endpoint / controller.name / resumeToken（schema 零新增） |
| `~/.zag/run/agent-gear.pid` | 守护 PID；**唯一判活来源**（旧 `tmpdir()/agent-gear.pid` 仅清理，不判活/不发信号） |
| `~/.zag/run/daemon-status.json` | 连接状态事实源（`connecting` / `connected` / `disconnected` / `error`） |
| `~/.zag/logs/agent-gear.log`（`.1`~`.3`） | 守护日志；启动前按 10MB 轮转、保留 3 份 |

## 故障排查

- **`env: node: No such file or directory`**：守护单元已写入 `process.execPath` 绝对路径与显式 `PATH`；若仍失败，重跑 `service install` 重新落定入口。
- **状态一直 `waiting`**：`service status` 看最近连接；`service logs -f` 查看错误码。`INVALID_KEY` 需在 Web 端重新生成 Key。
- **SSH 连接失败**：确认远端已开启 SSH 服务（Windows 需 OpenSSH Server）、`user@host` 可达、SSH Agent 已加载密钥。
- **远端缺 Node**：默认给出官方安装指引；加 `--install-node` 尝试自动安装（Linux 包管理 / macOS Homebrew / Windows winget）。
- **重复注册/双实例**：`service install` 幂等（先停旧进程树再覆盖），无需手工清理；如怀疑残留，`service uninstall` 后重装。

## 开发命令

```bash
pnpm run build   # tsc 编译（dist/）
pnpm test        # Vitest 单元测试
```

相关规范：`docs/engineering/backend-rules.md`、`docs/engineering/common-rules.md`。
