---
description: 控制器守护进程管理与 SSH 远程一键引导（#727）API 集成测试 spec——本需求平台后端零增量，被测面为 agent-gear CLI 命令面（contracts/agent-gear-cli.md）+ 既有 controller-api register/heartbeat 协议 + 本机守护/文件系统副作用；覆盖本机 service 生命周期（API-CLI1~9）、SSH 三段引导（API-CLI10~17）、Web 上线检测数据源（API-CLI18）、默认前台零副作用回归（API-CLI19）、范围/环境/数据准备/断言/失败判定（可独立执行）
type: Permanent
---

# 控制器守护进程管理与 SSH 远程一键引导 - API 集成测试 Spec（spec-daemon-ssh-bootstrap-api）

**功能名称**: 控制器守护进程管理与 SSH 远程一键引导（Issue #727）
**关联 PRD**: [[../../product/draft/20261209-daemon-ssh-bootstrap.md]]
**关联实现计划**: [[20261209-feat-daemon-ssh-bootstrap.md]]
**关联提案**: [[../proposals/20261209-feat-daemon-ssh-bootstrap.md]]
**Spec 版本**: v1.1
**创建日期**: 2026-12-09
**修订记录**: v1.1（2026-12-09，PR #736 返工）——`API-CLI19` 明确守护标记门控（默认前台无 `--service-managed` 不写状态文件/不注入回调）；`API-CLI9` 明确旧 PID 不参与判活/发信号；用例覆盖范围统一为 `API-CLI1~19`。
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-daemon-ssh-bootstrap`
**领域模型影响**: 无（测试规格；被测链路与术语见 `docs/knowledges/domain/30-控制器/00-上下文概览.md` §「守护进程管理与 SSH 一键引导」、`docs/knowledges/domain/01-通用语言-术语表.md`）

> 本 spec 是 [[20261209-feat-daemon-ssh-bootstrap.md]] §3.5/§5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/controller-api/agent-gear-service-cli.test.ts`、`agent-gear-ssh-bootstrap.test.ts`、`agent-gear-web-online.test.ts` 落地全部用例（测试基建见 §3）。
>
> **本需求平台后端零增量**（提案 §1.3/§4）：`agent-api`/`admin-api`/`controller-api`/`cloud-controller` 无代码、模型、迁移、GraphQL/WS 契约变更。因此本 spec 的「API 面」定义为：
> 1. **新增契约** `contracts/agent-gear-cli.md` 的 CLI 命令面（参数、退出码、错误码、Key 通道、三段协议）；
> 2. **既有契约** `contracts/agent-controller-websocket.md` 的 `register`/`registered`/`error`/`heartbeat`（零变更，作为健康校验与被测集成链路）；
> 3. **既有 GraphQL** `controllers`/`controllerKeys`（零变更，作为 Web 上线检测数据源）。
> 断言到「CLI 进程退出码/输出」「远端传输的 argv/stdin/脚本」「本机文件与进程」「controller-api 的注册结果」为止。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 本机 `service install` 黄金路径 | `node dist/index.js service install --server ... --key-stdin [--name]`（临时 HOME + fake 守护命令） | PRD 功能点 1 |
| 稳定入口与执行体 | 入口解析（npx 临时缓存 / 全局 / 受管）+ 单元模板绝对路径与 PATH | PRD 功能点 1；提案 D13 |
| 配置与权限 | `~/.zag/config.toml`（key/server/name）+ POSIX `0600` / 目录 `0700` | PRD 功能点 1、4.2 |
| 幂等安装/卸载 | 二次 install / 二次 uninstall / 进程树停止 / 单元清理 | PRD 功能点 1、2 |
| 健康校验 | `~/.zag/run/daemon-status.json` 状态机（connected / INVALID_KEY / 超时） | PRD 功能点 1、3；提案 §5.1 |
| 状态与日志 | `service status` 退出码/字段；`service logs [-f]` 增量与轮转 | PRD 功能点 2 |
| PID 迁移与 name | 新 PID 路径、旧 `tmpdir()` 路径仅 `unlink` 清理（不判活/不发信号）；`controller.name` 注册生效 | PRD 功能点 1；D17；PR #736 高优意见 |
| SSH 三段引导 | `node dist/index.js ssh-bootstrap <target> ...`（fake `ssh`） | PRD 功能点 3 |
| 目标白名单/防注入 | target 语法（别名/IPv6/元字符）+ `--` 分隔符 | PRD 功能点 3、4.2 |
| Key 独立通道 | P2b 独立 `ssh -T` stdin 纯 Key；argv/脚本/日志零 Key | PRD 功能点 3、4.2；验收硬指标 |
| 远端 shell 形态 | P1 判别 POSIX/CMD/PowerShell → P2a/P2b 形态 | PRD 功能点 3；PR #736 阻塞 2 |
| 远端错误传播 | 缺 Node / 安装失败 / 配置失败 / 启动失败 / 健康超时 / INVALID_KEY | PRD 功能点 3；提案 §3.3 |
| Web 上线数据源 | GraphQL `controllers` 按 `keyId` 查 `status`（零后端增量） | PRD 功能点 4 |
| 既有回归 | 默认前台运行（无 `--service-managed`，零状态文件/零新回调）、`register`/`heartbeat`、既有 `acp-real-*`/`tests/api` | PRD §4.3 零回归；D21/API-CLI19 |

### 1.2 不在本 spec 范围

- **平台后端业务分支**：`agent-api`/`admin-api`/`controller-api`/`cloud-controller` 无新增逻辑，不需要新增 GraphQL/WS/Redis 用例；既有注册/心跳回归由现有 `tests/api` 覆盖。
- **前端交互与布局**：弹窗命令切换、复制遮罩、指示器 UI、窄视口溢出由 `T-WEB*` 单测/browser 覆盖（实现计划 §5）。
- **三平台本机守护管理器真机行为**（systemd/launchd/Task Scheduler 实际自启、重登、无黑框）：CI 仅 Linux 用 fake 命令验证 CLI 编排与模板；macOS/Windows 由模板单测 + 上线单真机验收（D20）。
- **SSH 真实远端**：本 spec 用 fake `ssh` 验证命令装配/通道/解析/错误传播；真实 Linux/macOS/Windows 远端一条命令上线列上线冒烟。
- **Windows icacls / VBS 实际执行**：参数纯函数单测覆盖；真机验收。
- **性能压测/长时间稳定性**：列非功能验收与真机冒烟。
- **云电脑 worker 守护/升级**：不在需求范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
pnpm --dir tests/api run test:cli

# 或定位执行
pnpm --dir tests/api exec vitest run --config vitest.cli.config.ts \
  src/controller-api/agent-gear-service-cli.test.ts
```

- Vitest 配置：`tests/api/vitest.cli.config.ts`（`include: ['src/**/agent-gear-*.test.ts']`、`fileParallelism:false`、`testTimeout: 120_000`）。
- **仅 Linux runner 执行**本组（服务管理器 shim 基于 POSIX shell）；非 Linux 显式 `describe.skip` 并输出原因（禁止静默）。
- 与 `tests/e2e`/`tests/api` 主套件**串行**执行，避免共享服务与进程状态互相污染。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`createControllerKey`、`controllers` 回读） |
| `CONTROLLER_API_URL` | 必需 | controller-api Socket.IO 基础地址（CLI 注册与健康校验） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错） |
| `MONGODB_URI` | 可选 | 仅当需要直查 `controllers`/`controllerkeys` 文档做辅助断言；缺省只用 GraphQL |
| `REDIS_URL` | 可选 | 仅当需要断言注册会话/心跳键；本 spec 默认不依赖 |
| `AGENT_GEAR_CLI_TEST_HOME` | 测试内 | 每个用例独立临时 HOME（`mkdtemp`），不读宿主 `~/.zag` |
| `AGENT_GEAR_CLI_TEST_FAKE_BIN` | 测试内 | fake `systemctl`/`loginctl`/`journalctl`/`ssh` 目录，前置到 `PATH` |
| `AGENT_GEAR_CLI_TEST_REMOTE_MODE` | 测试内 | fake ssh 变体：`passthrough`（本地执行）/`canned:posix`/`canned:cmd`/`canned:powershell`/`error:<CODE>` |
| `AGENT_GEAR_CLI_TEST_KEY` | 测试内 | 本次 Key（仅测试进程内存/临时文件，禁止进日志与快照） |

> 无新增运行期环境变量（提案 §7 / 实现计划 D15）；上述 `AGENT_GEAR_CLI_TEST_*` 只存在于测试进程。

### 2.3 fake 与 shim 清单

| 组件 | 形态 | 能力 | 断言用途 |
|---|---|---|---|
| `systemctl` shim（POSIX 脚本） | fake bin | 记录 argv；`--user daemon-reload` 成功；`enable --now agent-gear.service` 解析 unit `ExecStart` 并后台 spawn；`disable --now` 停进程组；`is-active` 返回运行态 | 单元注册/启动/停止、PID、幂等（API-CLI1/2/6/7） |
| `loginctl` shim | fake bin | `show-user <user> --property=Linger` 输出 `Linger=no` | linger 提示（API-CLI1） |
| `journalctl` shim | fake bin | `--user -u agent-gear` 输出 canned 行；`-f` 持续输出/可被信号结束 | `service logs` Linux 取源（API-CLI8） |
| `npm` shim | fake bin | 记录 argv；`i -g agent-gear@latest` 成功并创建 `$HOME/.npm-global/lib/node_modules/agent-gear` → 仓库 `packages/agent-controller` 的符号链接（入口 `dist/index.js` 可达） | P2a passthrough 不触网、不污染宿主全局（API-CLI10/16） |
| `ssh` shim | fake bin（Node 脚本） | 记录每次 `{argv, stdin}` 到 JSONL；按 `REMOTE_MODE` 返回 canned 探针/入口/错误或 `passthrough` 本地执行 | 三段协议、Key 通道、防注入、shell 形态（API-CLI10~17） |
| 假守护入口 | 测试夹具 | 由 shim 启动的真实 `node dist/index.js`（前台连接 controller-api） | 健康校验 connected/超时；上线数据源（API-CLI1/5/18） |
| controller-api | Aspire 真实服务 | 既有 `register`/`registered`/`error`/`heartbeat` | 真实注册成功/INVALID_KEY（API-CLI1/4/18） |
| agent-api | Aspire 真实服务 | `createControllerKey`、`controllers` | 数据准备与上线检测（全部） |

> fake `ssh` 的 `passthrough` 模式用于 POSIX 黄金路径：解析 `--` 后的 target 与 command，去掉 target 后在本机以同一 temp HOME/PATH 执行，从而让 P2b 真正走 `service install --key-stdin`；`canned:*` 模式用于 CMD/PowerShell/错误分支。两种模式都完整记录 argv/stdin，**Key 断言以记录为准**。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 前台用户 + 本地 Key | `createFrontUser()`（`tests/api/src/support/front-users.ts`）→ GraphQL `createControllerKey(input:{name,type:'local'})`，取 `rawKey`/`key.id` | 每用例独立（防状态互污） |
| F2 | 临时 HOME | `mkdtemp(join(tmpdir(),'agent-gear-cli-'))`，设置 `HOME`/`USERPROFILE`；`agent-gear` 子进程环境**剥离**宿主 `ZAG_CONTROLLER_KEY`/`ZAG_SERVER_ENDPOINT`/`ZAG_HOST_*` | 每用例独立 |
| F3 | fake bin | 写 `systemctl`/`loginctl`/`journalctl`/`ssh` 脚本（chmod +x），`PATH=<fakeBin>:$PATH` | 每用例独立 |
| F4 | CLI 启动器 | `spawn(process.execPath, [distEntry, ...args], { env, stdio:['pipe','pipe','pipe'] })`；`distEntry = packages/agent-controller/dist/index.js`（测试前置断言已 build；缺失则显式失败并提示 `pnpm --dir packages/agent-controller run build`） | 全部 |
| F5 | Key stdin 夹具 | helper `runWithKeyStdin(key, args)`：写 stdin 后关闭；记录 stdout/stderr/exitCode | API-CLI1~17 |
| F6 | 假远端输出 | `cannedEntry = {node:'/usr/bin/node', entry:'<fakeHome>/.npm-global/lib/node_modules/agent-gear/dist/index.js'}`；`cannedProbe = {os:'Linux' 或 'Windows', shell:'POSIX' 或 'CMD' 或 'PowerShell', nodeVersion, npm}`；`cannedError(code)` | API-CLI10~17 |
| F7 | 旧 PID 夹具 | 在宿主 `tmpdir()/agent-gear.pid` 写入假 PID（并在用例后清理，防污染其它套件） | API-CLI9 |
| F8 | 进程树夹具 | 由 shim 启动的守护进程再派生一个 sleep 子进程（模拟 ACP），记录父子 PID | API-CLI7 |
| F9 | 既有注册基线 | 默认前台 `agent-gear --server ... --key ...` 子进程（复用 `acp-real-controller.test.ts` 样板），用于上线数据源与零回归 | API-CLI18/19 |
| F10 | GraphQL 回读 helper | `controllers { id keyId status hostname lastHeartbeatAt }`、`controllerKeys { id status lastUsedAt }` | API-CLI1/4/9/18 |

> 通用约定：每个用例使用独立 user/key/HOME；`afterEach` 停止所有子进程、清理 temp HOME、删除旧 PID 夹具；**测试日志不得打印 Key 原文**（记录时使用 `keyPrefix`）。

## 4. 用例清单与断言

> 断言口径：退出码/错误码/状态值/模板关键字段**逐字**比对；不变量（任一命中即失败）：**Key 零 argv/零脚本正文/零日志/零状态文件**、**重复 install 恰一份注册/一个实例**、**uninstall 无残留且配置保留**、**健康不以 PID 存活冒充**、**执行体恒绝对路径 + PATH**。

### 4.1 本机 service 生命周期（API-CLI1~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CLI1 | install 黄金路径（Linux） | F1~F5：`service install --server $CONTROLLER_API_URL --key-stdin --name 'cli-test'`，stdin = rawKey；fake systemctl 启动守护 | exit 0；`config.toml` 含 `key.value`（= rawKey）、`server.endpoint`、`controller.name='cli-test'`；权限 `0600`，`.zag`/`run`/`logs` 为 `0700`；systemd unit 恰一份，`ExecStart=` 以 `process.execPath` 绝对路径 + `entryAbs` 开头（非裸 `agent-gear`/`node`）、以 `--service-managed` 结尾、含 `Environment=PATH=`；`run/agent-gear.pid` 存在且 PID 存活；`daemon-status.json` `state='connected'` 且 `endpoint` 正确；stdout/stderr/日志/状态文件**零 rawKey**；linger 提示可见 |
| API-CLI2 | 重复 install 幂等 | API-CLI1 后换新 Key/name 再执行一次 install | 第二次 exit 0；旧 PID 已停止（或平滑替换）、新 PID 存活；`agent-gear.service` **恰一份**（无 `.d` 重复/多 unit）；config 被更新为新 Key/name；无重复自启项；`daemon-status.json` 重新 connected |
| API-CLI3 | 参数与 Key 通道校验 | ① 同时 `--key` 与 `--key-stdin`；② 仅 `--key`（本地一次性）；③ 无 Key 且配置无 Key | ① exit **1**（用法错误）+ 互斥提示，**零副作用**（不写 config/不注册单元）；② exit 0 且 config 落盘，stdout/日志零 Key；③ exit **3**（`CONFIG_WRITE_FAILED`）+ 可行动提示（缺 Key 无法写配置） |
| API-CLI4 | INVALID_KEY 健康映射 | 用不存在的 Key（`zag_k_1_invalid_xxx`）执行 install；fake systemctl 启动守护 | exit **7**；`daemon-status.json` `state='error'`、`errorCode='INVALID_KEY'`；不得输出「安装成功/已上线」；stderr 含错误码 `INVALID_KEY`；**不得等待 30s 超时**（记录耗时 < 超时） |
| API-CLI5 | 健康超时映射 | `--server http://127.0.0.1:<未监听端口>` 执行 install（服务不可达，守护持续重连） | exit **6**（`HEALTH_CHECK_TIMEOUT`）；PID 可能存活但**不得判健康**；`daemon-status.json` 非 `connected`；stdout 明确「健康校验超时」；配置/unit 保留可重跑 |
| API-CLI6 | status 矩阵 | ① 未安装时 `service status`；② API-CLI1 后 `service status`；③ 停止守护后 `service status` | ① 非 0（`SERVICE_NOT_INSTALLED`/契约映射）+「未安装」；② exit 0，输出安装态（已注册）、运行态（running）、机制（systemd）、PID、最近连接（connected + 时间点）；③ 非 0，运行态 stopped |
| API-CLI7 | uninstall 进程树与清理 | API-CLI1 + F8（守护派生 sleep 子进程）→ `service uninstall` → 再执行一次 | exit 0；守护与子进程均被终止（`process.kill(pid,0)` 抛 ESRCH）；unit/`launch-hidden.vbs`（若有）/`run/agent-gear.pid`/`daemon-status.json` 删除；`config.toml` **保留**；第二次 uninstall exit 0 +「未安装」；无残留注册项 |
| API-CLI8 | logs / logs -f / 轮转 | ① fake `journalctl` 存在：`service logs` 与后台 `service logs -f`；② 从 `PATH` 移除 `journalctl`：向 `logs/agent-gear.log` 写已知行，`service logs`/`-f` 追加新行，再使日志超阈值触发轮转 | ① 调用 `journalctl --user -u agent-gear`（`-f` 透传跟踪），输出可见；② 文件兜底输出既有行；`-f` ≤2s 输出增量；轮转后 `agent-gear.log.1` 存在、`-f` 自动切到新文件；不依赖外部 `tail`；退出/关闭无孤儿进程 |
| API-CLI9 | PID 迁移与 name 落盘 | F7 写入旧 `tmpdir()/agent-gear.pid`（指向一个与本次无关的存活 dummy 进程）→ install `--name 'named-host'` → 回读 `controllers` | 新 `run/agent-gear.pid` 存在；旧 PID 文件被清理；**安装未被旧 PID 误判为「已运行」而 exit 1**（`readPid()`/`isRunning()` 只读新路径，D17）；**无关 dummy 进程仍存活**（旧 PID 绝不用于判活/发信号）；`controllers` 中该 key 对应控制器 `hostname='named-host'`（= name，而非系统 hostname）；配置文件 `controller.name='named-host'`；`service status` 显示新 PID 且不以旧 PID 判活 |

### 4.2 SSH 三段引导（API-CLI10~17）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CLI10 | 黄金路径（POSIX passthrough） | F1~F5：`ssh-bootstrap user@localhost --server $CONTROLLER_API_URL --key-stdin`，stdin=rawKey；fake ssh `passthrough` | exit 0；fake ssh 记录**恰 3 次**调用（P1/P2a/P2b），均 `-T` 且 `--` 在 target 前；P1 输出 OS/Shell/Node；P2a stdin 为安装脚本且**脚本正文零 rawKey**；P2b stdin **恰为 rawKey**（允许末尾换行），P2b argv/脚本零 rawKey；P2b 本机执行后远端 temp HOME 的 config 0600、unit 恰一份、`daemon-status.json=connected`；父进程输出阶段化成功 |
| API-CLI11 | 目标白名单与选项注入 | 非法：`-oProxyCommand=touch /tmp/x`、`user;id`、`user@host;id`、`user@host $(id)`、` user@host`、`user@`、`@host`；合法：`my-dev-box`、`user@127.0.0.1`、`user@[2001:db8::1]` | 非法：exit **5**（`SSH_TARGET_INVALID`），**fake ssh 零调用**，无 shell 执行副作用；合法：进入三段流程，记录 target 原样、`--` 位于 target 前；无任何 `-o` 由用户输入注入 |
| API-CLI12 | 三形态 shell 装配 | fake ssh `canned:cmd` / `canned:powershell` / `canned:posix` 三种 P1 输出，执行 ssh-bootstrap | 各形态 P2a 启动命令正确（POSIX `sh -s` 经 stdin；PowerShell `-NoProfile -NonInteractive` 经 stdin；CMD 单行 argv，且**不含多行/Bash 专属语法**）；P2b 命令按形态正确引用 node/entry 绝对路径；三形态均只走 P2b stdin 传 Key |
| API-CLI13 | 远端 Node 缺失/过低 | fake P1 返回 `node missing`（**有状态**：`--install-node` 下 P2a 后的重新探测返回成功）；分别执行默认与 `--install-node`；另返回 `node < 20` | 默认：exit **2**（`NODE_MISSING`），不进入 P2a/P2b，输出官方安装指引；`--install-node`：P2a 脚本含安装分支并执行（`npm` shim 记录），随后重新探测成功并继续 P2b；`<20`：exit **2**（`NODE_VERSION_TOO_LOW`） |
| API-CLI14 | 远端安装失败 | fake P2a 返回非 0 退出 + 安装错误输出 | exit **5**（`REMOTE_INSTALL_FAILED`）；输出失败阶段「安装」+ 可行动原因；不进入 P2b；无 Key 出现在任何输出 |
| API-CLI15 | 远端配置/启动/健康错误传播 | fake P2b 分别返回 `CONFIG_WRITE_FAILED`、`SERVICE_START_FAILED`、`HEALTH_CHECK_TIMEOUT`、`INVALID_KEY` 退出码/标记 | 父进程分别映射 exit **3/3/6/7**；输出失败阶段（配置/启动/校验）与错误码；**不谎报成功**；INVALID_KEY 不空等超时 |
| API-CLI16 | 重复执行幂等 | fake ssh `passthrough`；连续两次 ssh-bootstrap（同 target/key，第二次换 name/Key） | 两次 P1/P2a/P2b 均执行；远端 unit **恰一份**、守护实例一个；第二次配置更新并平滑重启；无重复自启项；第二次 exit 0 |
| API-CLI17 | 转义/端口/identity | ① `--port 2222 --identity ~/.ssh/id_test`；② fake ssh `canned:*` 模式（不执行脚本）下 `--name "a'b\"c\$(touch /tmp/pwn)"`；③ `--server` 含查询参数（如 `?x=1&y=2`） | ① fake ssh argv 含 `-p 2222` 与 `-i <path>`；② P2a 脚本/P2b argv 对 name 严格转义，本地无 `/tmp/pwn` 生成；name 以字面值到达远端记录（记录中可见原值但无命令执行）；③ server 值安全转义/加引号，P2b argv 中为**单个参数**，无 shell 拆分；全部阶段 Key 零 argv/脚本 |

### 4.3 Web 上线检测数据源（API-CLI18）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CLI18 | `controllers` 按 keyId 上线/离线 | F1 建 Key → 启动默认前台 `agent-gear --server $CONTROLLER_API_URL --key <rawKey>`（等待注册）→ GraphQL `controllers` 回读 → kill 进程 → 等待超过心跳/离线判定窗口 → 再回读 | 注册后该 `keyId` 对应控制器 `status='online'`、`hostname` 与 `--name` 一致；kill 后最终 `status!='online'`（`offline` 或既有离线语义）；`controllers` 字段集满足前端指示器（`id/keyId/status/hostname`）；**零 GraphQL 契约变更**（与 `contracts/agent-controller.graphql` 一致） |

### 4.4 回归（API-CLI19）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CLI19 | 既有前台链路零回归（守护标记门控） | ① 默认前台启动（**不传 `--service-managed`**）+ 注册 + 心跳；② 与 API-CLI1 生成的 unit 及 T-SVC2 三平台模板断言对照；③ 既有 `acp-real-controller.test.ts` 一条基线 + 既有 `tests/api` 注册相关用例 | ① 注册/心跳行为与响应逐字不变；**临时 HOME 下 `run/daemon-status.json` 不被创建/写入**、无启动日志轮转、无新日志字段、无 `onConnectionStatus` 注入副作用；② 守护启动命令（unit/plist/任务/VBS）**恰含** `--service-managed`（守护模式唯一启用点），默认前台命令零标记；③ 全绿；无「新回调未注入导致事件/退出码变化」 |

`tests/api` 既有全量 + `packages/agent-controller` 全量单测 + `servers/controller-api` 注册单测 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明。

## 5. 失败判定

1. **退出码/错误码逐字不匹配即失败**：install/status/uninstall/ssh-bootstrap 的退出码与 §3.3 错误码映射任一不符；`INVALID_KEY` 未映射 7 或空等超时；健康超时未映射 6；`SERVICE_NOT_INSTALLED` 语义不符。
2. **Key 泄露红线即失败**：任何 `fake ssh` 记录的 argv、P1/P2a 脚本正文、CLI stdout/stderr、pino 日志、`config.toml` 之外的本地状态文件（`daemon-status.json`/PID/日志）出现 rawKey；P2b 的 stdin 不是纯 Key；Key 在 P1/P2a 通道出现。命中即输出脱敏后的证据（`keyPrefix` + 命中位置）。
3. **注册/实例不变量红线即失败**：重复 install 出现第二份 unit/plist/任务或第二个存活实例；uninstall 后仍有存活进程树/注册项；旧 PID 未清理，或被 `readPid()`/`isRunning()`/`status` 用于判活/发信号（导致误判已运行或误杀 dummy）；`ExecStart`/`ProgramArguments`/任务/VBS 启动命令出现裸 `agent-gear`/`node`、缺少 PATH 或缺少 `--service-managed`；`controller.name` 未生效。
4. **健康/门控红线即失败**：PID 存活但未注册被判成功；`daemon-status.json` 损坏导致崩溃而非降级；状态机把 `error` 当 `connected`；**默认前台（无 `--service-managed`）出现 `daemon-status.json` 写入、回调注入或启动日志轮转**。
5. **SSH 协议红线即失败**：三段不是独立调用；缺少 `-T` 或 target 前缺少 `--`；非法 target 仍 spawn `ssh`；CMD 形态使用多行/Bash 专属脚本；P2a 脚本含 Key；阶段错误不终止后续阶段。
6. **载荷/配置完整性红线即失败**：`config.toml` 缺 key/server/name 或权限非 0600（POSIX）；日志无轮转/`-f` 不切文件；`service logs` 依赖外部 `tail`；`service status` 缺 PID/连接状态。
7. **超时即失败**：fake 应答/阶段/注册/健康超过用例上限未到达 → 失败并输出 fake 调用序列、CLI stdout/stderr 尾窗、临时 HOME 文件清单（Key 脱敏）、状态文件快照。
8. **禁止静默跳过**：核心用例（API-CLI1 / CLI2 / CLI4 / CLI7 / CLI10 / CLI11 / CLI13 / CLI15 / CLI18 / CLI19）不允许 skip；非 Linux 环境整组 `describe.skip` 必须输出显式原因；缺 `MONGODB_URI` 仅影响可选 DB 辅助断言，不影响核心用例。
9. **假失败甄别**：fake ssh 的 `passthrough` 与 `canned:*` 变体、健康超时用例（API-CLI5）需复跑确认非竞态；与 `tests/e2e`/API 主套件串行执行，禁止并行。
10. **隔离**：每用例独立 user/key/HOME/fake bin；共享旧 PID 夹具（F7）与进程树（F8）用例结束后强制清理，防跨用例污染。
11. **失败留证**：输出 fake ssh 调用记录（argv、stdin 长度与脱敏摘要）、CLI 退出码与 stdout/stderr、临时 HOME 下 `config.toml`（值脱敏）/PID/状态/日志尾部、`controllers` 回读快照。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §1.1 本机守护 | 实现计划 §3.2（agent-controller `service` 任务）/ 提案 §3.1.1~§3.1.4、§5.1~§5.4 |
| §1.1 稳定入口/权限 | 实现计划 D3/D10、F10/F4 / 提案 §5.1、D13 |
| §1.1 健康/状态 | 实现计划 §6、D8、F12 / 提案 §3.3、§5.1 |
| §1.1 SSH | 实现计划 §3.2（remote/transport/commands）、D5/D6/D7 / 提案 §3.1.5、§5.5 |
| §1.1 Web 数据源 | 实现计划 §3.3、F13/D12 / 提案 §3.4、§5.6 |
| §2 环境/§3 数据准备 | `tests/api/AGENTS.md`、`acp-real-controller.test.ts` 样板、实现计划 D20 |
| §4.1 API-CLI1~9 | 实现计划 §5（T-SVC\*）、§3.2 `install.ts`/`health.ts`/`status-file.ts`/`log-file.ts` |
| §4.2 API-CLI10~17 | 实现计划 §5（T-SSH\*）、§3.2 `remote/*`、PR #736 阻塞 2 修订 |
| §4.3 API-CLI18 | 实现计划 D12/F13；PRD 功能点 4 |
| §4.4 API-CLI19 | 实现计划 D21/R11、§4.1 状态语义回填；T-SVC9 门控 |
| §5 失败判定 | common-rules「Test Pitfalls」、实现计划 §10 风险 R1~R12 |

## 7. 相关文档

- 关联实现计划：[[20261209-feat-daemon-ssh-bootstrap.md]]（任务拆解 §3、TDD/DDD §4、测试矩阵 §5、本地状态 §6、上线单 §7、F/D §8）
- 关联提案：[[../proposals/20261209-feat-daemon-ssh-bootstrap.md]]（契约 §3、核心机制 §5、错误码 §3.3、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-daemon-ssh-bootstrap.md]]（功能点 1~4、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-gear-cli.md`（新增）、`contracts/agent-controller-websocket.md`、`contracts/agent-controller.graphql`、`contracts/observability.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/controller-api/acp-real-controller.test.ts`（spawn 真实 CLI / 临时 HOME / register 等待）、`tests/api/src/support/front-users.ts`、`tests/api/vitest.real.config.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
- 领域模型：`docs/knowledges/domain/30-控制器/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`
