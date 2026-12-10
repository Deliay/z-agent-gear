---
description: 控制器守护进程管理与 SSH 远程一键引导（Issue #727）实现计划——contract（agent-gear CLI 命令面 + 脱敏名单增量）、agent-controller service/ssh-bootstrap 三平台守护注册与三段远端引导、agent-web 接入引导弹窗与上线指示器；平台后端零改动、数据库零迁移；含 F1~F26 代码事实核对、D1~D21 计划期裁决、T-SVC/T-SSH/T-SEC/T-WEB/API-CLI1~19 测试矩阵、上线单与验收 checklist
type: Permanent
---

# 控制器守护进程管理与 SSH 远程一键引导 - 实现计划

**功能名称**: 控制器守护进程管理与 SSH 远程一键引导
**关联提案**: [[../proposals/20261209-feat-daemon-ssh-bootstrap.md]]
**关联 PRD**: [[../../product/draft/20261209-daemon-ssh-bootstrap.md]]
**关联 Issue**: Deliay/z-agent-gear#727（父方案 #718 Phase 3 / P2-7，参考调研 #616）
**计划版本**: v1.1
**创建日期**: 2026-12-09
**修订记录**: v1.1（2026-12-09，PR #736 返工）——① 守护启动改为内部隐藏参数 `--service-managed` 门控（D21），对齐 `API-CLI19` 默认前台零副作用；② 旧 PID 改为仅 `unlink` 清理、`readPid()`/`isRunning()` 不回退旧路径（D17）；③ `errors.ts` 补齐 `NODE_MISSING=2`；④ 测试矩阵与验收 checklist 覆盖 `API-CLI1~19`。
**feat-branch**: `feature/20261209-daemon-ssh-bootstrap`
**领域模型影响**: 上游提案节点已同步 `docs/knowledges/domain/30-控制器/00-上下文概览.md`（守护进程管理与 SSH 一键引导小节、CLI 契约行、口径陷阱 10）、`docs/knowledges/domain/01-通用语言-术语表.md`（守护进程安装 / SSH 一键引导）与 `docs/knowledges/domain/02-上下文地图.md`（§3.5 本地控制器升级口径注记）；**不新增聚合、不修改既有字段与状态机**，`30-控制器/01-聚合与实体.md`、`00-领域模型库-索引.md` 无增删。本计划无新增领域事实；实现期发现代码事实与领域模型不一致时按 §4.2 回写清单以代码为准修正。

> 本计划是 [[../proposals/20261209-feat-daemon-ssh-bootstrap.md]]（技术方案，PR #736 已评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、核心机制以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、本地状态与迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**
>
> 独立测试交付物：[[20261209-feat-daemon-ssh-bootstrap-api-spec.md]]（本需求平台后端零增量的口径下，被测「API」= `contracts/agent-gear-cli.md` 命令面 + 既有 controller-api register/heartbeat 协议 + 本机守护/文件系统副作用）。

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地「一条命令接入、永不掉线」的客户端接入闭环：

1. **契约增量**：新增 `contracts/agent-gear-cli.md`（`service install|uninstall|status|logs` 与 `ssh-bootstrap` 命令面、参数/语义/错误码/退出码/Key 通道纪律，提案 §3.1 为冻结口径）；扩展 `contracts/observability.md` §6.1 `REDACT_PATHS`（`key`/`controllerKey`/`resumeToken` 系）；`contracts/agent-controller.graphql` 与 `contracts/agent-controller-websocket.md` 确认**零变更**。
2. **本机守护（agent-controller）**：`service` 子命令族三平台（Linux systemd user unit / macOS LaunchAgent / Windows Task Scheduler）一致语义——稳定入口落定（npx 临时缓存 → 全局/受管安装）、`node` 绝对路径 + 入口 JS 绝对路径 + 显式 `PATH`、幂等安装/平滑重启、进程树级卸载、状态/日志跨平台、配置权限收紧（POSIX `0600` / Windows `icacls`）、PID 迁至 `~/.zag/run/agent-gear.pid`、`controller.name` 落盘生效、健康校验走 `daemon-status.json` 状态机。
3. **SSH 远程引导（agent-controller）**：`ssh-bootstrap <target>` 三段协议（P1 多形态探针判别默认 Shell → P2a 零敏感安装脚本经 stdin → P2b 独立 `ssh -T` 纯 Key 直喂 `service install --key-stdin`），目标白名单 + `--` 分隔符防注入，Key 全链路不落 argv/脚本正文/日志，阶段化失败可行动。
4. **Web 接入引导（agent-web）**：接入引导弹窗升级——本机执行 / SSH 远程部署两种一键复制命令、平台切换（Linux·macOS / PowerShell / CMD）、复制后 Key 掩码、平台前置提示、弹窗作用域秒级「等待控制器连接 → 已上线」指示器；零 GraphQL/订阅契约增量。
5. **安全与可观测**：Key/resumeToken 脱敏按 vendor 流程扩展（契约 → 单源 → `scripts/sync-observability.mjs` → 5 副本）；守护日志启动器层重定向落盘 + 启动时滚动 + `logs -f` 内置跟踪；CLI 用户输出与 pino 运维日志分离。
6. **可测与收口**：三段协议、模板生成、入口解析、PID 迁移、权限、脱敏、日志滚动、进程树清理、防注入均可在无真实主机的单测/集成测试中确定性验证；独立 API 集成测试 spec（API-CLI\*）落地；三平台真机验收清单与上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- **平台后端任何改动**：`agent-api` / `admin-api` / `controller-api` / `cloud-controller` 均**零代码改动**（§3.2 逐项标注理由）；不新增 GraphQL Query/Mutation/Subscription、不改 `Controller`/`ControllerKey` 模型与注册协议。
- **数据库与 Redis**：零迁移、零集合/字段/索引/频道增量（`status`/`lastHeartbeatAt` 既有口径即上线检测数据源）。
- `admin-web`：零改动（本地控制器接入引导属于 agent-web 设置页/首页，不进入管理后台）。
- 云控制器（云电脑 worker）守护/升级链路变更（`agent-gear:upgrade` 仅云电脑口径不变）；本地控制器远程升级（维持「不做远程下发升级，重跑安装命令即升级」）。
- SSH 私钥管理、堡垒机/跳板、免密登录自动配置、多机并行批量编排。
- Windows 系统级 Windows Service（需管理员）与「注销后保活」自动提权（仅检测提示，不代办）。
- 新运行期环境变量开关（阈值取代码常量，见 §7.4）；OS 级 E2E 自动化（三平台真机验收列人工清单，CI 仅 Linux 集成）。
- 前端视觉重构（仅接入引导弹窗增量，沿用 Atelier Console v2 既有组件与语义 Token）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>agent-gear-cli.md + observability §6.1<br/>零变更契约确认] --> P1[Phase 1 agent-controller 基础设施<br/>paths/config/name/pid 迁移/权限<br/>status-file/health/log-file/entry<br/>T-SVC* 先红]
    P1 --> P2[Phase 2 service 子命令<br/>三平台模板 + 适配器 + install/uninstall/status/logs<br/>T-SVC* 先红]
    P1 --> P3[Phase 3 ssh-bootstrap<br/>target 校验 + P1 探针 + P2a/P2b 三段<br/>T-SSH* 先红]
    P2 --> P3
    P1 --> P4[Phase 4 观测 vendor 同步<br/>契约→单源→5 副本<br/>T-SEC* + T-OBS8]
    P2 --> P5[Phase 5 agent-web 接入引导<br/>命令模板 + 弹窗 + 遮罩 + 指示器<br/>T-WEB* 先红]
    P3 --> P6[Phase 6 QA 收口<br/>API-CLI* 独立 spec + 全量回归<br/>+ 三平台真机验收]
    P5 --> P6
    P4 --> P6
    P6 --> P7[Phase 7 文档/领域模型回写 + 上线单]
```

- **强依赖**：Phase 0 契约先行（CLI 命令面是唯一新增契约）；Phase 1 是 Phase 2/3 的公共底座（路径、配置、PID、权限、状态文件、入口解析）；Phase 3 的 P2b 复用 Phase 2 的 `service install` 实现，必须在 Phase 2 之后或至少接口冻结后开发。
- **可并行**：Phase 2 与 Phase 3 可按契约并行（P2a/P2b 装配纯函数先落地，P2b 只看 `service install` 的参数面）；Phase 4 观测 vendor 与 Phase 2/3 无代码依赖，可并行；Phase 5 前端只依赖 Phase 0 契约文案与既有 GraphQL 查询，可与 Phase 1~4 并行（命令文案以契约冻结为准）。
- **发布顺序**：`agent-gear`（npm）→ `agent-web`（GitHub Pages）；无服务端发布、无数据库迁移。旧 agent-gear 与新 agent-web 交叉兼容：新前端命令只是提示用户运行新版 CLI，不依赖 CLI 已升级。
- **改动收敛**：`contracts/` 2 文件、`packages/agent-controller/src/{commands,service,config.ts,daemon.ts,index.ts,socketio-client.ts}`、`packages/observability/src/logger.ts` + 5 副本、`apps/agent-web/src/{lib,components/settings,hooks}`、`tests/api/src/controller-api/**`、`docs/knowledges/domain`（核对回写）。随 `feature/20261209-daemon-ssh-bootstrap` 同 PR（主 PR #736 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-gear-cli.md` | 新增 | CLI 命令面唯一契约：① 全局约定（Node ≥20、平台矩阵、退出码 0~7 与错误码表、stdout 人读/pino stderr 机器可读分离、**Key 零 argv/零日志纪律**）；② `service install` 参数表（`--server`/`--key`/`--key-stdin`/`--name`/`--no-start`）、稳定入口落定与绝对路径口径、幂等语义、健康校验状态机；③ `service uninstall`（进程树停止、单元/包装清理、配置保留、幂等）；④ `service status`（安装态/运行态/机制/PID/最近连接 + 退出码）；⑤ `service logs [-f]`（三平台取源与内置跟踪、滚动切换）；⑥ `ssh-bootstrap <target> [--port] [--identity] --server ... [--key\|--key-stdin] [--name] [--install-node]`、目标语法白名单（别名/IPv6/首字符约束）、三段协议表（P1/P2a/P2b 通道与输入输出）、失败阶段与退出码；⑦ 本机状态文件路径与一阶字段（`run/agent-gear.pid`、`run/daemon-status.json`、`logs/agent-gear.log`、Windows `run/launch-hidden.vbs`）；⑧ **内部隐藏参数 `--service-managed`**（非用户面，仅由三平台守护模板注入；语义为「守护托管启动」：注入连接状态回调 + 启动前日志轮转，默认前台不注入）。行文风格对齐 `contracts/agent-controller-websocket.md`（表格 + Payload/语义说明），不写实现步骤 | 提案 §3.1/§3.2/§3.3/§4.3；PR #736 评审阻塞 1/2/3 的收敛口径 |
| `contracts/observability.md` | 修改 | §6.1 `REDACT_PATHS` 增 `key`、`controllerKey`、`resumeToken`、`*.key`、`*.controllerKey`、`*.resumeToken`（精确路径，**禁止裸 `*.value`**，避免误伤计费/计量日志）；同步 §6.3 注记「agent-gear Key/resumeToken 由此名单纵深防御，CLI 侧不落字段纪律独立成立」 | 提案 §5.4 / D12；PR #736 高优意见 |
| `contracts/agent-controller.graphql` | 零改动 | `controllers`（含 `keyId`/`status`/`hostname`）与 `controllerKeys` 既有字段完全满足 Web 上线检测；`createControllerKey`/`regenerateControllerKey` 沿用 | 提案 §3.4（零增量复用） |
| `contracts/agent-controller-websocket.md` | 零改动 | `register`/`registered`/`error`/`heartbeat` 语义不变；健康校验不新增线上事件，事实源为本地状态文件 | 提案 §3.3/§3.4 |
| `packages/agent-controller/src/service/contract.test.ts` | 新增 | 契约常量双写守卫：退出码表、错误码字符串、状态文件 `state` 取值、目标正则/平台标签与 `contracts/agent-gear-cli.md` 文本逐字一致（读取契约文件做包含断言，防止文档与实现漂移） | 仓库「契约双写守卫」先例；D16 |

### 3.2 backend

#### agent-controller / agent-gear（`packages/agent-controller`）

**公共基础设施（Phase 1）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/service/paths.ts` | 新增 | 统一路径解析（按调用时 `homedir()` 计算，便于测试注入临时 HOME）：`zagDir`、`configFile`、`runDir`（`0700`）、`logsDir`（`0700`）、`pidFile`（`run/agent-gear.pid`）、`legacyPidFile`（`tmpdir()/agent-gear.pid`）、`statusFile`（`run/daemon-status.json`）、`windowsWrapperFile`（`run/launch-hidden.vbs`）、`logFile`（`logs/agent-gear.log`）；`ensureRuntimeDirs()` 幂等创建 | 提案 §4.3；F2/F22/F23 |
| `src/config.ts` | 修改 | 改用 `paths.ts` 的懒解析路径；新增 `saveControllerNameToConfig(name)`；`writeConfig` 写入后调用 `permissions.enforceConfigPermissions()`；保留 CLI > env > file 优先级与既有 getter（零行为变化） | 提案 §3.1.1/§4.3；F3/F4 |
| `src/daemon.ts` | 修改 | PID 读写迁至 `run/agent-gear.pid`（目录 `0700`）；**`readPid()`/`isRunning()` 只读新路径，绝不回退 `legacyPidFile`**（避免读取旧 `/tmp` PID 中无关存活进程而误判「已运行」）；导出 `cleanupLegacyPidFile()`，仅对 `legacyPidFile` 执行 `unlink`（不解析、不判活、不发信号），在 `writePid()`/`removePid()`/`service install`/`service uninstall` 中调用；导出 `getPidFilePath()` 供 status/health 使用 | 提案 §4.3；F2；D17；PR #736 返工阻塞 2 |
| `src/index.ts` | 修改 | ① 注册 `service` / `ssh-bootstrap` 子命令（`commands/service.ts`、`commands/ssh-bootstrap.ts`）；② 控制器名解析改为 `--name > getControllerNameFromConfig() > hostname()`，`--name` 存在时 `saveControllerNameToConfig`；③ **仅当显式传入内部隐藏参数 `--service-managed`（由三平台守护模板注入）时**，启动前执行日志轮转并注入 daemon 状态写入回调（见 `socketio-client.ts`）；默认前台运行（含 cloud-host）不注入回调、不写状态文件、不轮转日志；④ 既有默认前台运行、`mcp-proxy`/`mcp`/`harness`/`github-token` 行为逐字不变 | 提案 §3.1.1/§4.3；F1/F3/F7；D2/D21；PR #736 返工阻塞 1 |
| `src/socketio-client.ts` | 修改 | `ConnectToServerOptions` 增可选 `onConnectionStatus?(status: DaemonConnectionStatus): void`；在 `connect`（connecting）、`registered`（connected）、`error`（error + `code`）、`disconnect`（disconnected）生命周期调用；**必须在既有 `process.exit` 之前调用**（INVALID_KEY / VERSION_MISMATCH 分支），未注入时零行为变化 | 提案 §5.1；F7/F8/F9 |
| `src/service/status-file.ts` | 新增 | `daemon-status.json` 读写：原子写（临时文件 + rename）、`schemaVersion:1`、`{state: 'connecting'\|'connected'\|'disconnected'\|'error', errorCode?, endpoint?, platform?, pid?, connectedAt?, lastHeartbeatAt?, updatedAt}`；读取容忍缺失/损坏（返回 null，不抛）；**`error` 为终态，后续 `disconnect` 不得覆盖为 `disconnected`（防 install 读取竞态），下一次 `connect` 才重置为 `connecting`** | 提案 §3.3/§4.3；D8 |
| `src/service/health.ts` | 新增 | 健康校验状态机：先做 PID 前置快检，再按常量间隔轮询状态文件；`connected` → 0；`error + INVALID_KEY` → 7；`error + VERSION_MISMATCH` → 2；超时（默认 30s）→ `HEALTH_CHECK_TIMEOUT`（6）；**不以 PID 存活作为健康判据** | 提案 §5.1；F12 |
| `src/service/permissions.ts` | 新增 | POSIX：`chmod 0600` 配置文件、`0700` 目录（失败不阻断但记录 warn）；Windows：`icacls` 参数数组纯函数（`/inheritance:r /grant:r <user>:F`），覆盖 `config.toml` 与 `launch-hidden.vbs`；命令统一 `execFile` 直传、可注入 runner | 提案 §3.2/§5.3；F4/F27 |
| `src/service/entry.ts` | 新增 | 稳定入口解析：`realpath(process.argv[1])`；命中 `_npx/` 或非持久位置 → 优先 `npm i -g agent-gear@latest` 并解析全局入口，失败回落 `npm install --prefix ~/.zag/app agent-gear@latest`；返回 `{nodePath: process.execPath, entryPath, pathEnv}`；源码/dev 模式（`.ts`）回落同包 `dist/index.js`，缺失给出可行动错误；**守护执行体恒为绝对路径，禁裸命令名** | 提案 §5.1 / D13；F10 |
| `src/service/log-file.ts` | 新增 | 启动时按大小轮转（默认 10MB，保留 3 份 `.1`~`.3`）；跨平台增量跟踪（记住 offset、轮转后自动重开新文件）；不依赖外部 `tail` | 提案 §5.4 / D11；F6 |
| `src/service/process-tree.ts` | 新增 | 停止进程树：Windows `taskkill /PID <pid> /T /F`，POSIX 进程组 `SIGTERM` → 等待 → `SIGKILL`（复用 `index.ts`/`socketio-client.ts`/`acp/spawner.ts` 既有语义，收敛为单一实现，不改既有调用点） | 提案 §3.1.2；F26 |
| `src/service/errors.ts` | 新增 | `ServiceError`（`code` + `exitCode`）与错误码常量表：`UNSUPPORTED_PLATFORM`/`NODE_MISSING`/`NODE_VERSION_TOO_LOW`=2、`CONFIG_WRITE_FAILED`/`SERVICE_INSTALL_FAILED`/`SERVICE_START_FAILED`=3、`SERVICE_NOT_INSTALLED`=4、`SSH_CONNECT_FAILED`/`SSH_TARGET_INVALID`/`REMOTE_OS_UNSUPPORTED`/`REMOTE_INSTALL_FAILED`=5、`HEALTH_CHECK_TIMEOUT`=6、`INVALID_KEY`=7；**与既有运行时 `exit-codes.ts`（0/1/42）物理分离** | 提案 §3.3；F11 |
| `src/service/types.ts` | 新增 | 适配器接口 `ServiceAdapter { kind; register; unregister; query; start; stop }`、`TemplateInput`、`ProbeResult`、`RemoteShellFamily` 等共享类型 | 提案 §2.3/§5.2 |

**service 子命令（Phase 2）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/commands/service.ts` | 新增 | commander 命令族：`service install/uninstall/status/logs`；参数互斥校验（`--key` 与 `--key-stdin` 同时出现 → 用法错误退出 1；两者皆缺且配置无 Key → `CONFIG_WRITE_FAILED` 3）；`--key-stdin` 一次性读 stdin、不打印；调用 `service/install.ts`；用户可见结果走 stdout，错误码/细节走 pino stderr | 提案 §3.1.1~§3.1.4；D19 |
| `src/service/templates/systemd-unit.ts` | 新增 | 纯函数生成 unit：`ExecStart=<nodeAbs> <entryAbs> --service-managed`、`Environment=PATH=<nodeDir:globalBin:基础路径>`、`Restart=always`、`RestartSec=5`、`WantedBy=default.target`；逐字可断言 | 提案 §3.2；D21 |
| `src/service/templates/launchd-plist.ts` | 新增 | 纯函数生成 `com.zeroash.agent-gear.plist`：`ProgramArguments=[nodeAbs, entryAbs, --service-managed]`、`EnvironmentVariables.PATH`、`KeepAlive=true`、`RunAtLoad=true`、`StandardOutPath/StandardErrorPath=logs/agent-gear.log` | 提案 §3.2；D21 |
| `src/service/templates/task-scheduler-xml.ts` | 新增 | 纯函数生成计划任务 XML：`AtLogOn`、`RestartCount/RestartInterval`、动作 `wscript //B //Nologo <wrapper>`（wrapper 内启动命令追加 `--service-managed`）；转义所有 XML 特殊字符 | 提案 §3.2/§5.3；D21 |
| `src/service/templates/launch-hidden-vbs.ts` | 新增 | 纯函数生成 `launch-hidden.vbs`：内嵌 `nodeAbs`、`entryAbs`、`logFileAbs`，以隐藏窗口执行 `<nodeAbs> <entryAbs> --service-managed` 并 `>> log 2>&1`；路径引号/转义正确 | 提案 §3.2/§5.3；D21 |
| `src/service/adapters/{systemd,launchd,task-scheduler}.ts` + `index.ts` | 新增 | 三平台适配器：注册/注销/查询/启动/停止；命令一律 `execFile` 参数数组；可注入 runner（单测假命令）；Linux linger 检测（`loginctl show-user`）与提示 | 提案 §5.2；F28 |
| `src/service/install.ts` | 新增 | 编排：平台校验 → 入口落定 → 写配置 + 权限 + name → 已注册则先停旧（进程树）→ 清理旧 `/tmp` PID（`cleanupLegacyPidFile()`，仅 unlink）→ 覆盖注册（三平台模板启动命令统一追加 `--service-managed`）→ 启动（`--no-start` 跳过）→ 健康校验 → 平台提示（linger / Windows 注销保活）；uninstall：进程树停止 → 注销/删除单元与包装 → 清 PID/状态 + `cleanupLegacyPidFile()` → 保留配置；status：安装态/运行态/机制/PID/最近连接 + 退出码；logs：取源（Linux journalctl 优先，macOS/Windows 文件）与 `-f` 跟踪 | 提案 §3.1/§5.1；D1/D10/D21 |
| `src/service/remote/target.ts` | 新增 | `[user@]host` 解析与白名单：`user` 首字符 `[A-Za-z0-9]`、字符集 `[A-Za-z0-9._-]`；`host` 字符集 `[A-Za-z0-9._:-]` 或 `[...]` IPv6；支持无 `@` 的 SSH Config 别名；**拒绝一切 shell 元字符与首字符 `-`**；返回用于 `ssh` 的原始 target 与展示名 | 提案 §3.1.5 / D5 修订；PR #736 中优意见 |
| `src/service/remote/probe.ts` | 新增 | P1 多形态探针：最多 3 次独立 `ssh -T` 调用（`uname -s` → `cmd /c ver` → `powershell -NoProfile -NonInteractive` 单表达式）判别 `POSIX/CMD/PowerShell`；随后采集 Node 版本/包管理器/已安装状态；输出结构化 `ProbeResult`；解析失败/超时给 `REMOTE_OS_UNSUPPORTED` | 提案 §3.1.5/§5.5；D7 |
| `src/service/remote/scripts.ts` | 新增 | P2a 安装脚本装配（POSIX sh / PowerShell / CMD 单行）与严格转义（POSIX 单引号、PowerShell 单引号双写、CMD 引号规则）；`--install-node` 分支；输出稳定入口 JSON 标记（`ZAG_ENTRY={"node":...,"entry":...}`）；脚本**零敏感信息** | 提案 §3.1.5/§5.5；D5/D6 |
| `src/service/remote/transport.ts` | 新增 | `execFile('ssh', ['-T', '-p', port, ...identity, '--', target, ...])` 三段编排；P1/P2a/P2b 各自独立调用；P2b 纯 Key 写 stdin；超时/断连映射 `SSH_CONNECT_FAILED`；绝不 `shell:true` | 提案 §3.1.5/§5.5；D5/D6 |
| `src/commands/ssh-bootstrap.ts` | 新增 | commander 入口：target/port/identity/server/key/key-stdin/name/install-node；阶段化进度输出；错误阶段 + 错误码 + 可行动原因；P2b 复用 `service install --key-stdin` | 提案 §3.1.5 |

**文档与包**

| 文件 | 改动 | 内容 |
|---|---|---|
| `packages/agent-controller/README.md` | 新增 | 三端 `service` 与 `ssh-bootstrap` 用法、平台前置、安全说明、故障排查（当前仓库无该文件，仅 AGENTS.md；F24） |
| `packages/agent-controller/package.json` | 修改 | 发版时版本号递增（2.27.0 → 2.28.0，与 `src/version.ts` 单一来源一致）；无新依赖（仅 Node 内置 `child_process`/`fs`） |

#### 其他后端子项目

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 上线检测复用既有 `controllers`/`controllerKeys` 与 `status`/`lastHeartbeatAt`；无 GraphQL/模型/迁移增量 |
| `servers/controller-api` | **零改动** | `register`/`registered`/`error`/`heartbeat` 既有协议与 `INVALID_KEY`/`VERSION_MISMATCH` 语义已满足健康校验；不改 socket 服务 |
| `servers/admin-api` | **零改动** | 接入引导与管理后台无关；无计费/租户/Key 生命周期变更 |
| `servers/cloud-controller` | **零改动** | 云电脑 worker 守护与升级链路不在本需求范围 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/lib/command-template.ts` | 修改 | 保留 `buildControllerCommand`（既有 npm/pnpm/bun/pm2 行为逐字不变）；新增 `TargetShell = 'posix' \| 'powershell' \| 'cmd'`、`buildServiceInstallCommand({key, endpoint, shell, name?})`（`npx -y agent-gear@latest service install --server ... --key ...`，Windows 形态 `npx -y ...` 可直接执行）、`buildSshBootstrapCommand({key, endpoint, target, shell, name?})`、`maskControllerKey(key)`（保留前缀 + `****`）；纯函数、无 Bash 专属语法 | 提案 §5.6；F15 |
| `src/hooks/useControllerOnlineStatus.ts` | 新增 | 弹窗作用域轮询：`useQuery(GET_CONTROLLERS, { pollInterval: 3000, skip: !enabled \|\| !keyId, notifyOnNetworkStatusChange: false, fetchPolicy: 'cache-and-network' })`；按 `keyId` 匹配返回 `waiting \| online`；关闭/卸载立即停止；`loading && !data` 语义 | 提案 §3.3/§5.6/D7；F13/F14；D12 |
| `src/components/settings/ControllerInstallGuideDialog.tsx` | 新增 | 接入引导弹窗：命令区（本机执行 / SSH 远程部署两个卡片）+ 平台切换（Linux·macOS / PowerShell / CMD）+ 复制按钮；首次复制成功后展示层 Key 自动掩码（原文只保留在组件内存态，复制仍写完整命令）；平台前置提示（Node ≥20；SSH→Windows 需 OpenSSH Server）；底部上线指示器（`WAITING` 灰色脉冲 → `ONLINE` 成功色，复用 `StatusDot`）；长命令 `min-w-0` + `overflow-x-auto` 不撑破布局 | PRD 功能点 4；提案 §5.6 |
| `src/components/settings/ControllerListSection.tsx` | 修改 | ① `handleGenerateKey` 捕获 `createControllerKey.rawKey/key.id`，生成后打开引导弹窗；② 重置 Key 成功后打开引导弹窗；③ 未绑定 Key 卡片由内嵌 `CommandTemplate` 改为「查看安装命令」按钮打开引导弹窗（保留 Key 明文展示与复制）；④ 其余卡片/操作/云控制器分支逐字不变 | PRD §3.4；F16 |
| `src/components/settings/GenerateKeyDialog.tsx` | 保留（不接线） | 当前无调用方（F16）；本次不删除、不改语义，接入入口统一由 `ControllerListSection` 承担，避免误删用户工作 | 代码事实；D11 |
| `src/components/common/CommandTemplate.tsx` | 保留 | 既有前台命令组件不改；新引导弹窗使用新构建器，避免影响存量 unbound 卡片之外的使用方 | 减少爆炸半径 |
| `src/components/settings/__tests__/ControllerInstallGuideDialog.test.tsx` | 新增 | T-WEB1~4：命令形态切换、复制后掩码、再次复制恢复完整命令、前置提示、`WAITING→ONLINE` 状态流转（mock hook）、Apollo 加载不卸载 | frontend-rules L2 |
| `src/components/settings/__tests__/ControllerInstallGuideDialog.browser.test.tsx` | 新增 | T-WEB5：真实 Chromium 窄视口下超长命令/SHM 目标 `expectNoHorizontalOverflow`；复制/切换交互；无 `<12px` 字号 | ui-ux-standards §5.3 |
| `src/hooks/__tests__/useControllerOnlineStatus.test.tsx` | 新增 | T-WEB6：仅弹窗开启时轮询、关闭停止、`keyId` 不匹配保持 waiting、online 终态停止 | 提案 §5.6 |
| `src/lib/command-template.test.ts` | 修改 | 追加 service/ssh/Windows 形态与掩码纯函数断言；既有 npm/pnpm/bun/pm2 断言逐字保留 | 零回归 |

#### admin-web

| 子项目 | 改动 | 理由 |
|---|---|---|
| `apps/admin-web` | **零改动** | 接入引导面向终端用户，不进入管理后台；无管理端配置项 |

### 3.4 infra（发布 / 可观测性 / 环境变量）

| 文件/项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/observability/src/logger.ts` | 修改 | `REDACT_PATHS` 增 `key`/`controllerKey`/`resumeToken`/`*.key`/`*.controllerKey`/`*.resumeToken`（与契约 §6.1 逐字一致） | D12；T-OBS8 |
| `servers/{admin-api,agent-api,controller-api,cloud-controller}/src/observability/logger.ts`、`packages/agent-controller/src/observability/logger.ts` | 生成物 | **禁止手改**；执行 `node scripts/sync-observability.mjs` 由单源同步 5 副本，一并提交；`--check` 进验证清单 | common-rules vendor 流程；F5/F19 |
| `scripts/sync-observability.mjs` | 零改动 | 仅执行，不改脚本 | — |
| `.github/workflows/publish-agent-gear.yml` | 零改动 | 既有 release 分支 + `packages/agent-controller/**` 路径触发、build/test/publish 已满足；本次仅需版本号递增 | F20 |
| `.github/workflows/deploy-agent-web.yml` | 零改动 | 既有 release 分支 + `apps/agent-web/**` 路径触发部署 | F20 |
| `tests/api/package.json` | 修改 | 新增 `test:cli`（`vitest run --config vitest.cli.config.ts`）与 `test:all` 串行包含 CLI 组；既有 `test`/`test:real` 不变 | 独立 API spec 可执行 |
| `tests/api/vitest.cli.config.ts` | 新增 | 仅收集 `src/**/agent-gear-*.test.ts`，`fileParallelism:false`、`testTimeout` 提升（健康/SSH 阶段） | api-spec §2 |
| 环境变量 | **无新增运行期变量** | 阈值取代码常量（健康超时 30s、轮询间隔 1s、日志 10MB/保留 3 份、SSH 阶段超时）；测试仅复用 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN` 等 | 提案 §7；D15 |
| 数据库/迁移 | **零** | 无 Mongo/Redis 变更；本地状态文件迁移见 §6 | 提案 §4 |

### 3.5 qa（测试）

| 文件/项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/service/**/*.test.ts` | 新增 | T-SVC\*：入口解析（npx/全局/受管/源码回落）、模板逐字、权限参数、适配器幂等、PID 迁移、配置/name、健康状态机、日志滚动/跟踪、进程树、uninstall | 提案 §9；§5 |
| `packages/agent-controller/src/index.service-managed.test.ts` | 新增 | T-SVC9：`--service-managed` 门控——默认前台不写状态文件/不注入回调；带标记注入回调并执行启动前轮转 | D21；API-CLI19 |
| `packages/agent-controller/src/service/remote/*.test.ts`、`src/commands/ssh-bootstrap.test.ts` | 新增 | T-SSH\*：target 白名单（别名/IPv6/注入拒绝）、P1 三形态、P2a 脚本转义/`--install-node`、P2b Key 通道、错误映射 | 提案 §9；§5 |
| `packages/agent-controller/src/config.test.ts`、`src/daemon.test.ts` | 新增 | 配置写入权限/name 优先级；PID 新路径读写、旧路径仅 `unlink` 清理（不回退判活/不发信号） | F2/F3；D17 |
| `tests/api/src/controller-api/agent-gear-service-cli.test.ts` | 新增 | API-CLI1~9（本机守护生命周期）——范围/环境/数据/断言/失败判定见独立 spec | 独立 spec |
| `tests/api/src/controller-api/agent-gear-ssh-bootstrap.test.ts` | 新增 | API-CLI10~17（三段远端引导） | 独立 spec |
| `tests/api/src/controller-api/agent-gear-web-online.test.ts` | 新增 | API-CLI18（`controllers` 上线检测数据源复用） | 独立 spec |
| `tests/api/src/controller-api/agent-gear-foreground-regression.test.ts` | 新增 | API-CLI19（默认前台零副作用回归：无 `--service-managed` 不写状态文件/不注入回调；含既有注册心跳基线） | 独立 spec |
| `tests/api/src/controller-api/support/agent-gear-cli.ts` | 新增 | 测试基建：临时 HOME、fake bin（`systemctl`/`loginctl`/`journalctl`/`ssh`）、CLI spawn、事件记录、清理 | api-spec §2.3 |
| `tests/api/src/controller-api/support/agent-gear-*` fixtures | 新增 | 假远端 shell 输出、入口 JSON、错误注入 | api-spec §3 |
| `tests/e2e` | **零新增** | OS 守护安装/SSH 真机依赖 systemd/launchd/任务计划，无法在 CI 确定性复现；以 Linux 集成（API-CLI）+ 三平台人工验收矩阵替代，避免昂贵且不稳定的 E2E | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `packages/agent-controller` 全量单测、`tests/api` 既有全量、`apps/agent-web` unit + browser、`node scripts/sync-observability.mjs --check` 全绿 | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每个 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - **Phase 0**：`service/contract.test.ts`——契约文件未落即红（退出码/错误码/状态取值/目标正则逐字缺失）。同时确认 `agent-controller.graphql`/`agent-controller-websocket.md` 零变更（diff 为空的守卫）。
  - **Phase 1**：`entry.test.ts`（`_npx/` 触发全局安装、失败回落受管、ExecStart 绝对路径）、`permissions.test.ts`（`icacls /inheritance:r` + 仅当前用户；POSIX 0600/0700）、`daemon.test.ts`（新路径读写、旧路径仅 `unlink` 清理、旧路径写入存活无关 PID 时 `isRunning()` 仍为 false 且 dummy 存活）、`config.test.ts`（`saveControllerNameToConfig` 与优先级）、`health.test.ts`（connected→0 / INVALID_KEY→7 / VERSION_MISMATCH→2 / 超时→6，PID 存活不冒充健康）、`log-file.test.ts`（轮转与跟踪切文件）、`status-file.test.ts`（原子写/损坏容忍）。
  - **Phase 2**：`templates/*.test.ts` 逐字断言（`Restart=always`/`RestartSec=5`/`KeepAlive`/`RunAtLoad`/`AtLogOn`/失败重启/隐藏包装/日志路径/PATH/node+入口绝对路径/**启动命令末尾 `--service-managed`**）、`adapters/*.test.ts`（假命令注入：幂等注册、先停后起、查询态、linger 提示）、`install.test.ts`（重复 install 仅一份单元、uninstall 停整树/清包装/保留配置/幂等、旧 PID 仅清理）、`index.service-managed.test.ts`（无标记默认前台不写 `daemon-status.json`/不注入回调；带标记注入回调并执行启动前轮转）、`logs` 跟踪。
  - **Phase 3**：`target.test.ts`（首字符约束、别名、IPv6、`-oProxyCommand`/`;`/空格/首 `-` 拒绝）、`probe.test.ts`（POSIX/CMD/PowerShell 逐层判别、不支持/超时）、`scripts.test.ts`（三形态装配、PowerShell 单引号双写、POSIX 转义、`--install-node` 分支、脚本零 Key）、`transport.test.ts`（每次独立调用、`-T`、`--` 分隔、P2b stdin 纯 Key、P1/P2a argv/正文零 Key）、`ssh-bootstrap.test.ts`（阶段化错误与退出码）。
  - **Phase 4**：`REDACT_PATHS` 单测（`key`/`controllerKey`/`resumeToken` 精确路径命中、计费 `credits`/`value` 不误伤）+ `T-OBS8` 单源与 5 副本全等（`sync --check`）。
  - **Phase 5**：`command-template.test.ts`（各 shell 文案逐字、无 Bash 专属语法、掩码）、`ControllerInstallGuideDialog.test.tsx`（复制遮罩/状态流转/前置提示）、`useControllerOnlineStatus.test.tsx`（轮询生命周期）、`*.browser.test.tsx`（溢出与真实交互）。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如先做 POSIX 模板与适配器，再补 Windows/macOS 模板；先做 connected/INVALID_KEY/超时三分支，再补 VERSION_MISMATCH）。
- **重构**：全绿后收敛单一来源——路径统一 `paths.ts`；外部命令统一 `execFile` 参数数组（禁 `shell:true`）；错误码/退出码统一 `errors.ts`；三平台模板纯函数共享 `TemplateInput`；P2a 转义函数单源；前端命令构建器单源；**RED 状态不重构**。
- **状态语义回填**：`index.ts` 默认前台模式与 `socketio-client.ts` 既有事件/退出码行为不得变化。**门控口径**：仅三平台模板注入内部隐藏参数 `--service-managed` 时，`index.ts` 才注入 `onConnectionStatus` 并执行启动前日志轮转；无该参数（默认前台 / cloud-host / 手动调试）不注入回调、不写 `daemon-status.json`、不轮转日志。存量单测（`socketio-client.test.ts` 等）逐字回归，新增 `index.service-managed.test.ts` 断言两种启动形态的副作用差异。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本需求**不新增聚合/实体/字段/状态机**，领域事实是「控制器接入与守护语义」：

- **30-控制器**（`00-上下文概览.md` §「守护进程管理与 SSH 一键引导」与对外契约表、口径陷阱 10）：上游提案节点已同步三段协议、三平台守护、PID/状态文件、脱敏与「接入引导 ≠ 远程升级」口径。实现期核对为代码事实后回写：
  - `service` 实际参数/错误码/退出码与契约逐字；
  - 状态文件 `state` 取值与字段集合（D8）；
  - P1 探针家族判别与 P2a/P2b 通道（D5/D6/D7）；
  - PID 新路径与旧路径兼容清理、`controller.name` 优先级（D16/D18）。
- **01-通用语言-术语表.md**：守护进程安装 / SSH 一键引导术语按实现核对（无新增术语）。
- **02-上下文地图.md**：§3.5 注记「本地控制器升级 = 幂等重跑安装命令」按实现核对。
- **01-聚合与实体.md / 00-领域模型库-索引.md**：无字段/文档增删，不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **SVC / SSH / SEC / WEB / CLI**：`T-SVC*`、`T-SSH*`、`T-SEC*`、`T-WEB*` 为单测/L2，`API-CLI*` 为独立 API 集成测试；全仓检索无编号冲突。测试栈沿用 Vitest（node/jsdom/browser）+ `tests/api` 串行口径；fake 必须带延迟/错误变体（common-rules Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约 | T-SVC0 | 契约双写守卫 | 退出码/错误码/状态取值/目标正则/平台标签与 `contracts/agent-gear-cli.md` 逐字同现；GraphQL/WS 契约零 diff |
| 单测（入口） | T-SVC1 | 稳定入口解析 | `_npx/` 临时路径 → 触发全局安装并解析绝对入口；全局失败 → `~/.zag/app` 受管；源码模式回落 `dist/index.js`；`ExecStart`/`ProgramArguments` 恒为 `nodeAbs + entryAbs + --service-managed`；PATH 显式注入 |
| 单测（模板） | T-SVC2 | 三平台模板 | systemd：`Restart=always`/`RestartSec=5`/`WantedBy`/PATH/`ExecStart` 末尾 `--service-managed`；launchd：`KeepAlive`/`RunAtLoad`/`StandardOutPath`/`ProgramArguments` 含 `--service-managed`；Task XML：`AtLogOn`/失败重启/`wscript //B //Nologo`/VBS 启动命令含 `--service-managed`；VBS 路径转义与日志重定向；逐字断言 |
| 单测（权限） | T-SVC3 | 配置与包装权限 | POSIX `config.toml` 0600、`.zag`/`run`/`logs` 0700；Windows `icacls /inheritance:r /grant:r <user>:F` 同时覆盖 config 与 `launch-hidden.vbs`；命令无 `shell:true` |
| 单测（适配器） | T-SVC4 | 注册幂等 | 注入假 runner：重复 install 仅一份注册、先停旧再覆盖、query 安装态/运行态正确；linger 未开提示不阻断 |
| 单测（PID/配置） | T-SVC5 | PID 迁移与 name | 新路径 `~/.zag/run/agent-gear.pid` 读写；`readPid()`/`isRunning()` **不回退**旧 `tmpdir()` PID；旧文件仅 `unlink` 清理；旧路径写入无关存活 dummy PID 时 install 仍成功且 dummy 存活；install/uninstall 清理旧路径；`--name > 配置 > hostname()`，`--name` 落盘 |
| 单测（健康） | T-SVC6 | 健康状态机 | `connected`→0；`INVALID_KEY`→7；`VERSION_MISMATCH`→2；超时→6；PID 存活但未注册不得判健康；错误码先于超时返回；**`error` 终态不被随后 `disconnect` 覆盖** |
| 单测（日志） | T-SVC7 | 滚动与跟踪 | 启动时超阈值轮转 `.1`~`.3`、保留上限；`logs -f` 增量输出、轮转后自动切新文件；Linux journalctl 缺失回落文件 |
| 单测（卸载） | T-SVC8 | 进程树与清理 | uninstall 停整棵进程树（含子进程）、删单元/plist/任务/VBS、清 PID/状态、保留 config；未安装执行成功且提示「未安装」；重复 uninstall 幂等 |
| 单测（守护标记） | T-SVC9 | `--service-managed` 门控 | 无标记默认前台：不注入 `onConnectionStatus`、不写 `daemon-status.json`、不轮转日志；带标记：注入回调并执行启动前轮转；两种形态既有事件/退出码不变 |
| 单测（目标） | T-SSH1 | target 白名单 | 合法：`user@host`、`my-dev-box`、`user@[2001:db8::1]`；非法：首字符 `-`、分号/竖线/空格/`$()`/反引号、`-oProxyCommand=` → `SSH_TARGET_INVALID` 且不 spawn ssh |
| 单测（探针） | T-SSH2 | P1 多形态 | POSIX/CMD/PowerShell 逐层判别；均失败 → `REMOTE_OS_UNSUPPORTED`；Node 缺失/过低 → `NODE_MISSING`/`NODE_VERSION_TOO_LOW`；探针输出解析容错 |
| 单测（脚本） | T-SSH3 | P2a 装配与转义 | 三形态脚本逐字；server/name 含引号/`$()`/反斜杠安全转义，无命令拼接；`--install-node` 分支存在且失败给官方指引；脚本正文零 Key |
| 单测（传输） | T-SSH4 | 三段与 Key 通道 | 三次独立 `execFile('ssh', ...)`；均 `-T`、目标前 `--`；P2b stdin 恰为纯 Key；P1/P2a argv 与脚本零 Key；`--port`/`--identity` 直传；错误映射 |
| 单测（命令） | T-SSH5 | 阶段化结果 | P1/P2a/P2b 失败分别输出失败阶段 + 错误码 + 可行动原因；远端 `INVALID_KEY`→7；重复执行幂等升级 |
| 单测（脱敏） | T-SEC1 | REDACT 扩展 | `key`/`controllerKey`/`resumeToken` 及嵌套路径脱敏为 `[REDACTED]`；`credits`/`metering.value` 等非敏感字段不误伤；CLI 侧 Key 不入日志字段 |
| 一致性 | T-SEC2 | T-OBS8 | `node scripts/sync-observability.mjs --check` 零 diff（单源 + 5 副本逐字节全等） |
| 前端（unit） | T-WEB1~2 | 命令构建与掩码 | 本机/SSH × POSIX/PowerShell/CMD 文案逐字；`npx -y` 形态；无 Bash 专属语法；`maskControllerKey` 保留前缀 + `****` |
| 前端（unit） | T-WEB3~4 | 弹窗交互 | 生成/重置后打开；复制写完整命令后展示层掩码、再次复制仍完整；前置提示可见；`WAITING→ONLINE` 状态流转且终态停轮询 |
| 前端（unit） | T-WEB5 | 轮询生命周期 | 仅弹窗开启时 3s 轮询；关闭即停；`loading && !data` 不卸载；按 `keyId` 匹配；无 Subscription |
| 前端（browser） | T-WEB6 | 真实布局 | 窄视口长命令/长目标 `expectNoHorizontalOverflow`；`min-w-0`+`overflow-x-auto`；最小字号 ≥12px |
| API 集成 | API-CLI1~19 | 见独立 spec | [[20261209-feat-daemon-ssh-bootstrap-api-spec.md]] §4（本机守护 1~9、SSH 10~17、上线数据源 18、前台回归 19） |
| E2E | — | 不新增 | 见 §3.5 理由；三平台真机人工验收 |
| 回归 | 既有全量 | 零回归 | 默认前台运行/`mcp-proxy`/`mcp`/`harness`/`github-token` 行为逐字不变；`connectToServer` 未注入回调时事件/退出码不变；既有 `acp-real-*` 与 `tests/api` 全量绿；前端既有命令模板断言绿 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261209-feat-daemon-ssh-bootstrap-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本需求**无服务端数据库/Redis 变更**，只有客户端本地状态文件：

| 路径 | 归属 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `~/.zag/config.toml` | agent-controller | 已存在（`key.value`/`server.endpoint`/`controller.name`/`resumeToken.value`） | schema 零新增；新增 `controller.name` 写入；权限收紧（POSIX 0600 / Windows icacls） | 无（兼容旧文件） |
| `~/.zag/run/agent-gear.pid` | agent-controller | 无（现为 `tmpdir()/agent-gear.pid`） | 新路径；启动写、退出删；`readPid()`/`isRunning()` **只读新路径**；旧路径仅 `unlink` 清理（不解析、不用于判活/发信号，D17） | **本地迁移**：首次 `service install`/`uninstall` 清理旧 PID；无数据回填 |
| `~/.zag/run/daemon-status.json` | agent-controller | 不存在 | 原子写；`state`/`errorCode`/`endpoint`/`platform`/`pid`/`connectedAt`/`lastHeartbeatAt`/`updatedAt`/`schemaVersion`；只读消费 | 无（缺失视为未连接） |
| `~/.zag/logs/agent-gear.log`(+`.1`~`.3`) | agent-controller | 不存在 | 启动器层 stdout/stderr 落盘；启动时按 10MB 轮转保留 3 份 | 无 |
| `~/.zag/run/launch-hidden.vbs` | agent-controller（Windows） | 不存在 | 模板生成 + icacls 保护；install 覆盖、uninstall 删除 | 无 |
| Linux `~/.config/systemd/user/agent-gear.service` / macOS `~/Library/LaunchAgents/com.zeroash.agent-gear.plist` / Windows 计划任务 `AgentGearController` | agent-controller | 不存在 | 模板生成；幂等注册/注销 | 无 |

**执行顺序（本地状态）**：

1. `ensureRuntimeDirs()` 创建 `.zag`（0700）、`run`（0700）、`logs`（0700）。
2. 稳定入口落定（必要时全局/受管安装）→ 校验 `nodeAbs` 与 `entryAbs` 存在。
3. 写 `config.toml`（含 key/server/name）→ 权限收紧。
4. 仅 `unlink` 清理旧 `tmpdir()/agent-gear.pid` 残留（不读取、不判活、不发信号）。
5. 生成并注册守护单元/任务 + Windows VBS（已注册则先停旧进程树再覆盖）。
6. 启动守护 → 写入 `daemon-status.json`（由常驻进程连接生命周期）→ 健康校验。
7. 安装成功输出提示；失败输出阶段/错误码，配置与单元保留可重跑修复（幂等）。
8. uninstall 顺序：停进程树 → 注销/删除单元与 VBS → 清 PID/状态 → 保留 `config.toml`。

**服务端迁移顺序**：无。`agent-api`/`controller-api`/`cloud-controller` 不新增迁移文件、不改模型、不改 Redis 频道。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审通过（`contracts/agent-gear-cli.md` + `contracts/observability.md` §6.1；GraphQL/WS 零变更确认）；`pnpm --dir packages/agent-controller test`、`build`、`apps/agent-web test`、`lint`、`graphql:check`、`node scripts/sync-observability.mjs --check` 全绿；三平台模板单测全绿；Linux API-CLI 集成全绿；三平台人工验收清单至少 Linux/macOS/Windows 各一台通过（或记录已知限制）。
2. **发版顺序**（无服务端发布）：
   1. **agent-gear**：`packages/agent-controller/package.json` 版本递增（2.28.0），合入 `release` 分支触发 `.github/workflows/publish-agent-gear.yml`（build → test → npm publish，同版本幂等跳过）；发布后 `npx -y agent-gear@latest --version` 冒烟。
   2. **agent-web**：合入 `release` 触发 `deploy-agent-web.yml`；冒烟接入引导弹窗两种命令/平台切换/复制遮罩/指示器。
   3. **存量本地控制器**：不自动升级；用户在 Web 引导界面重新复制并执行 `service install` 即完成「升级 + 平滑重启」（幂等），未重跑者继续以旧前台/旧版本运行，无强制中断。
3. **无灰度开关**：新命令仅用户显式执行；Web 弹窗只是命令提示，不改变既有生成 Key/复制流程的后端行为。
4. **验证冒烟**：① 干净 Linux 一条命令安装、重启/登出后守护拉起；② macOS LaunchAgent `KeepAlive` 重登恢复；③ Windows 无黑框、任务计划登录自启/失败重启；④ 重复 install 不产生第二实例/单元；⑤ uninstall 停整树、无残留；⑥ 日志 `-f` 实时与滚动；⑦ SSH 三类目标（Linux/macOS/Windows CMD/PowerShell）一条命令上线、Key 不在远端 argv/日志；⑧ Web 指示器 3s 内流转。

### 7.2 回滚方案

- **版本回退**：`npm dist-tag add agent-gear@<previous> latest`（已发布版本不可覆盖；不回退已安装守护单元，旧单元继续指向旧入口绝对路径，仍可运行）；`agent-web` 回退上一 release 构建（GitHub Pages）。
- **本地恢复**：若新版本守护异常，用户执行 `npx -y agent-gear@<previous> service install ...` 重装即回退（幂等覆盖单元/配置）；或 `service uninstall` 后回到前台运行。
- **交叉兼容**：新 Web + 旧 CLI 仅提示命令，用户执行旧 CLI 会得到 unknown command 的可行动提示；旧 Web + 新 CLI 不影响既有生成/复制；状态文件/日志为新路径增量，旧版本不读取，留盘无害。
- **配置兼容**：`config.toml` schema 零新增，旧版本可继续读取；`controller.name` 为既有字段，仅补写入。
- **数据兼容**：无数据库/Redis 变更，零回滚脚本；Windows VBS/单元为本地文件，uninstall 可清理。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component` 使用 `service` / `ssh-bootstrap` / `daemon-status`；安装/卸载/启动/健康结果各至多一次 `info`；探测/阶段细节 `debug`；错误对象进 `err`（含 §3.3 错误码）；**Key/resumeToken 零字段、路径不打印敏感值**。
- **本地事实源**：`daemon-status.json`（state/errorCode/时间点）+ `service status` 退出码 + `service logs`；Web 指示器反映服务端 `controllers.status`。
- **无新增服务端指标/告警**；沿用 controller 在线率与版本分布。可选运维观察：`INVALID_KEY`/`VERSION_MISMATCH`/`HEALTH_CHECK_TIMEOUT` 在 CLI stderr 的错误码分布（用户上报/日志采集时）。
- **不变量看护**：Key 不出现在任何进程命令行（远端）/脚本正文/日志/状态文件；重复 install 至多一个实例与一份注册；uninstall 无残留；配置仅当前用户可读写；守护执行体绝对路径不受 PATH/npx 缓存影响。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | agent-controller | **无新增** | — | 健康超时 30s、轮询 1s、日志 10MB/保留 3 份、SSH 阶段超时、Node 门槛 20 均取代码常量（D15）；如后续需调优再按 UPPER_SNAKE_CASE 补 env |
| `ZAG_CONTROLLER_KEY` / `ZAG_SERVER_ENDPOINT` | agent-controller | 复用 | — | 既有配置优先级 `CLI > env > file`；`service install` 写入后文件成为守护进程来源 |
| `LOG_LEVEL` | agent-controller | 复用 | `info` | pino 级别 |
| `OTEL_*` | agent-controller | 复用 | — | 未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发 |
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` | tests/api | 复用 | 见 `tests/api/AGENTS.md` | API-CLI 集成测试；无新增必填变量 |
| `AGENT_GEAR_CLI_TEST_*` | tests/api（仅测试） | 新增（测试内） | — | 临时 HOME/fake bin/假远端模式注入，不进入运行时 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `src/index.ts` 当前仅默认前台运行 + `mcp-proxy`/`mcp`/`harness`/`github-token`（`program.command(...)` 至文件尾），**无 `service` / `ssh-bootstrap` 命令**；`package.json` `bin.agent-gear = dist/index.js`、`main = dist/index.js` |
| F2 | `src/daemon.ts:5` 硬编码 `const PID_FILE = join(tmpdir(), 'agent-gear.pid')`；`~/.zag/run` 目录当前无人创建（`config.ts` 只建 `~/.zag`） |
| F3 | `src/config.ts:53` 有 `getControllerNameFromConfig()`，**无写入函数**；`src/index.ts:86` 为 `serverName: options.name \|\| hostname()`，不读配置 |
| F4 | `src/config.ts` 写配置 `mode: 0o600` + `chmodSync` try/catch；**无 Windows icacls**，非 POSIX 平台降级不报错 |
| F5 | `packages/agent-controller/src/observability/logger.ts` `REDACT_PATHS`（:28-44）**不含** `key`/`controllerKey`/`resumeToken`；该文件为 `packages/observability/src` 生成物（文件头 GENERATED），5 副本由 `scripts/sync-observability.mjs` 同步 |
| F6 | `observability/logger.ts:163-164` 导出顶层单例 `logger`，pino 同步写 stdout；无文件落盘/滚动 |
| F7 | `src/socketio-client.ts` 的 `socket.on('error')` 在 `INVALID_KEY`/`VERSION_MISMATCH` 等分支内直接 `process.exit(...)`（:677-733）；外部在 `connectToServer` 返回后追加监听器无法保证先于退出执行 → 状态落盘必须在内部生命周期回调 |
| F8 | `connectToServer` 已有 `options.onRegistered`（注册成功回调）与内部 `registered` 处理（:664-675），但**无连接状态变化通用回调** |
| F9 | `ConnectToServerOptions` 定义于 `src/socketio-client.ts:113-160`，新增可选回调不破坏既有调用方 |
| F10 | `process.execPath` 可用；npx 运行时 `process.argv[1]` 位于 `_npx/<hash>/...` 临时缓存；`main/bin` 指向 `dist/index.js` |
| F11 | `src/exit-codes.ts` 定义运行时退出码 `0/1/42`（信号/失败/服务端终止），**与 `service` 需新增的 2~7 语义不同**，不能混用 |
| F12 | controller-api 注册失败已发 `error {code:'INVALID_KEY'\|'VERSION_MISMATCH'}`（`servers/controller-api/src/services/socketio.ts:157/184/204`），健康校验可直接消费 |
| F13 | `apps/agent-web/src/graphql/home.ts:40-52` 与 `queries.ts:509-526` 的 `controllers` 均返回 `id/keyId/status/hostname/...`；`homeOverview.controllers` 与 `GET_CONTROLLERS` 足以按 keyId 判上线 |
| F14 | 全仓 agent-web 无 GraphQL Subscription；首页 `HOME_OVERVIEW` 由 `MainLayout` 唯一 15s 轮询；`useHomeOverview()` 只读上下文 |
| F15 | `src/lib/command-template.ts` 仅 `buildControllerCommand`（npm/pnpm/bun/pm2，前台命令），无 `service install`/`ssh-bootstrap`/Windows 形态 |
| F16 | `ControllerListSection.tsx` 内嵌 `CommandTemplate`（:393/:466），生成 Key 的 `handleGenerateKey` 丢弃 `rawKey`；`GenerateKeyDialog.tsx` 存在但无调用方 |
| F17 | `src/lib/status-tokens.ts` 已有 `controller` 领域映射（`StatusDomain` :90、`DOMAIN_MAPS.controller` :186），可直接复用 `StatusDot` |
| F18 | agent-web 测试分 `unit`（jsdom）与 `browser`（Chromium）双 project（`vite.config.ts`），browser 辅助含 `expectNoHorizontalOverflow` |
| F19 | `contracts/observability.md` §6.1 为脱敏名单唯一裁决面；`scripts/sync-observability.mjs` 的 `TARGETS` 为 5 个运行时、`OBSERVABILITY_FILES` 7 个文件 |
| F20 | `publish-agent-gear.yml` 在 `release`/`release/**` 且 `packages/agent-controller/**` 变更时触发，执行 build/test/publish；`deploy-agent-web.yml` 同理（`apps/agent-web/**`） |
| F21 | `tests/api` 既有 `acp-real-*.test.ts` 通过 `npx tsx src/index.ts` 启动真实 CLI，`vitest.real.config.ts` 单独收集、`fileParallelism:false`；主配置显式排除 `acp-real-*` |
| F22 | 当前 `.zag` 目录仅在 `writeConfig` 时创建（`mkdirSync(..., mode:0o700)`），`run`/`logs` 不存在 |
| F23 | `config.ts` 顶层 `const CONFIG_DIR/CONFIG_FILE` 在 import 时求值（`homedir()`），单测需 `vi.resetModules` 或子进程临时 HOME |
| F24 | `packages/agent-controller` 仅有 `AGENTS.md`，**无 `README.md`**（提案 §8 所述「README 更新」实际为新建） |
| F25 | `daemon-status.json`、`service` 模块、三平台模板/适配器均不存在；无 `icacls`/`journalctl`/`launchctl`/`schtasks` 调用 |
| F26 | 进程树清理语义已存在三处：`index.ts:99-108`（shutdown）、`socketio-client.ts:1590/2183`、`acp/spawner.ts:160`（win32 `taskkill /T /F`；POSIX 进程组信号） |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `service` 错误码/退出码独立于 `src/exit-codes.ts`，新建 `src/service/errors.ts`（2~7）；既有 0/1/42 不改 | F11：两套语义混用会让守护退出码与 CLI 安装结果互相污染 |
| D2 | daemon 状态落盘通过 `connectToServer` 新增可选 `onConnectionStatus` 回调，在内部生命周期（connect/registered/error/disconnect）调用，且先于既有 `process.exit`；**仅当 `index.ts` 解析到内部隐藏参数 `--service-managed` 时注入**，默认前台不注入，保证存量行为零变化 | F7；D21：外部监听器时序不可靠，可选回调 + 显式标记双重兜底 |
| D3 | 稳定入口解析：`realpath` → 命中 `_npx/`/非持久 → `npm i -g` → 失败回落 `npm install --prefix ~/.zag/app`；源码模式（`.ts`）回落同包 `dist/index.js`，缺失则以 `SERVICE_INSTALL_FAILED`（3）给出「先构建」可行动提示 | F10；提案 D13；避免 npx 缓存清理与极简 PATH 双坑 |
| D4 | 三平台适配器命令执行器可注入（`runner` 参数）；**不新增运行时 env 开关**；单测注入假命令，Linux 集成用 PATH shim 模拟 `systemctl/loginctl/journalctl` | 提案 §9「注册器接口可注入假平台命令」；避免为测试增加生产配置面 |
| D5 | P2a CMD 形态采用**单行脚本作为 argv**（零敏感信息），POSIX/PowerShell 仍经 stdin；CMD 不做多行 stdin 脚本假设 | 提案 §5.5「CMD 下不做多行脚本假设」；CMD stdin 语义不可靠，且 P2a 无敏感信息 |
| D6 | P2a 输出**node 绝对路径 + 入口 JS 绝对路径**（`ZAG_ENTRY` JSON 标记）；P2b 执行 `"<nodeAbs>" "<entryAbs>" service install ... --key-stdin` | Windows 下 `.js` 不一定有执行关联、node 不一定在远端 PATH；比提案「仅入口路径」更稳，且 Key 仍只走 stdin |
| D7 | P1 为最多 3 次独立 `ssh -T` 探针（`uname -s` → `cmd /c ver` → PowerShell 单表达式），不假设远端默认 shell | 提案 §5.5；Windows OpenSSH Server 默认 shell 可能是 CMD/PowerShell |
| D8 | `daemon-status.json` 最小字段：`schemaVersion`/`state`/`errorCode`/`endpoint`/`platform`/`pid`/`connectedAt`/`lastHeartbeatAt`/`updatedAt`；原子写、损坏容忍；**`error` 为终态（disconnect 不覆盖），下一次 connect 重置 `connecting`** | 提案 §4.3/§3.3；health/status 共用事实源；防 `INVALID_KEY` 被随后 `disconnect` 覆盖导致 install 空等超时 |
| D9 | 日志滚动在启动器层：启动前按 10MB 轮转、保留 3 份；`logs -f` 内置 offset 跟踪并检测轮转；**不改 vendored logger 单例** | 提案 D11；T-OBS8 零冲突 |
| D10 | 配置/包装权限：POSIX 0600/0700；Windows `icacls /inheritance:r /grant:r <user>:F`；命令 `execFile` 数组、可注入 | 提案 §4.3/§5.3；F4/F27 |
| D11 | Web 入口统一由 `ControllerListSection` 的生成/重置成功与未绑定 Key 卡片触发；`GenerateKeyDialog` 保留不接线；`CommandTemplate` 保留 | F16；避免误删/重构存量；最小改动达成 PRD 流程 |
| D12 | 上线指示器用弹窗作用域 `GET_CONTROLLERS` 3s 轮询（仅弹窗开启），`notifyOnNetworkStatusChange:false`、`loading && !data`；**作为 AGENTS.md「不得各自发起信息流轮询」的提案授权例外**，仅限弹窗生命周期 | 提案 §3.3/D7；全局 15s 无法满足秒级反馈，订阅不成比例；GET_CONTROLLERS 比 HOME_OVERVIEW 更窄 |
| D13 | 复制后掩码只在展示层；完整命令仍可再次复制；明文只存在组件内存，不写 localStorage/日志 | PRD「复制后 Key 自动掩码显示」；安全边界 |
| D14 | 本需求平台后端零改动、零迁移；API 集成 spec 的被测面 = CLI 命令面 + 既有 register/heartbeat + 本机副作用 | 提案 §1.3/§4；避免虚构后端任务 |
| D15 | 阈值取代码常量、零新增运行期 env；测试变量仅存在 `tests/api` | 提案 §7；同 #720 D15 先例 |
| D16 | 契约双写守卫以 `contracts/agent-gear-cli.md` 文本为基准，读文件断言常量（退出码/错误码/state/目标正则）同现 | 仓库契约双写先例；CLI 命令面无 GraphQL schema 可自动生成 |
| D17 | PID 路径按调用时 `homedir()` 懒解析；**`readPid()`/`isRunning()`/默认前台运行/守护实例判重只看 `run/agent-gear.pid` 新路径，绝不回退 `tmpdir()` 旧路径**（旧路径可能残留无关存活进程 PID，回退判活会导致新守护误判「已运行」而 exit 1）；`cleanupLegacyPidFile()` 仅对旧文件执行 `unlink`，不读取内容、不判活、绝不依据旧 PID 向进程发信号（防 PID 复用误杀）；install/uninstall 均调用清理。**提案 §4.3 表格中「读取时新路径缺失则回退旧路径」为旧稿表述，以本裁决为准** | F2/F23；多用户 `/tmp` 冲突与 PID 复用安全；PR #736 返工阻塞 2 |
| D18 | `--name` 落盘 `controller.name`；解析优先级 `--name > getControllerNameFromConfig() > hostname()`；`saveControllerNameToConfig` 补写 | F3；PR #736 高优意见 |
| D19 | `--key` 与 `--key-stdin` 严格二选一；**二者同时出现按用法错误退出 1（commander，零副作用）**；缺 Key 无法写配置 → `CONFIG_WRITE_FAILED`（3）；`--key-stdin` 读后即用，不打印；Key 永不进 logger 字段，脱敏名单为纵深防御 | 提案 §3.1.1/§7.2；验收硬指标；契约需明确用法错误口径 |
| D20 | API 集成测试独立 `vitest.cli.config.ts` + `test:cli`，Linux runner 覆盖本机守护与 SSH 传输；macOS/Windows 以模板单测 + 真机人工验收覆盖 | F21；CI 无三平台守护管理器，避免假绿；三平台由上线冒烟兜底 |
| D21 | **守护托管启动标记**：新增内部隐藏参数 `--service-managed`（argv，非运行期 env），仅由三平台守护模板（systemd `ExecStart` / launchd `ProgramArguments` / Task Scheduler → VBS 启动命令）追加；`index.ts` 仅在该参数存在时注入 `onConnectionStatus` 并执行启动前日志轮转；默认前台/cloud-host/手动调试零状态文件、零轮转、零新回调。契约中将该参数标注为「内部/非用户面」 | 解决 `API-CLI19`「默认前台无状态文件写入」与守护模式需写状态文件的冲突；零新增运行期 env（D15），模板可逐字断言 |

## 9. 命令参考

```bash
# 契约/一致性
node scripts/sync-observability.mjs --check

# agent-controller 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/service/entry.test.ts
pnpm --dir packages/agent-controller test -- --run src/service/templates/systemd-unit.test.ts
pnpm --dir packages/agent-controller test -- --run src/service/remote/transport.test.ts
pnpm --dir packages/agent-controller test -- --run src/commands/ssh-bootstrap.test.ts

# 全量单测 / 构建
pnpm --dir packages/agent-controller test
pnpm --dir packages/agent-controller run build

# 前端
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# API 集成（独立组；需如常启动 Aspire）
aspire start && aspire wait agent-api controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
pnpm --dir tests/api run test:cli

# 手工冒烟（构建后）
node packages/agent-controller/dist/index.js service install --server <url> --key-stdin --name <name>
node packages/agent-controller/dist/index.js service status
node packages/agent-controller/dist/index.js service logs -f
node packages/agent-controller/dist/index.js ssh-bootstrap <user@host> --server <url> --key-stdin
```

## 10. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| R1 三平台守护机制差异（systemd/launchd/Task Scheduler） | 某平台注册失败/不自启 | 模板纯函数 + 适配器注入单测；三平台真机验收；失败给可行动错误码 |
| R2 npx 临时缓存/极简 PATH | 守护进程拉起失败（`env: node: No such file`） | D3 稳定入口 + node/入口绝对路径 + 显式 PATH；单测覆盖 |
| R3 Key 泄露 | 安全验收失败 | D5/D6 独立 stdin 通道；P2a 零敏感；argv/脚本/日志断言；脱敏 vendor 扩展 |
| R4 Windows 计划任务黑框/权限 | 用户体验与安全 | VBS 隐藏启动 + icacls；无管理员边界明确提示 |
| R5 健康校验误判 | 假成功（PID 存活但未注册） | D8 状态文件状态机；`INVALID_KEY` 先于超时；单测注入状态序列 |
| R6 日志无限增长 | 磁盘占满 | D9 启动轮转 + 保留 3 份 + `logs -f` 切文件 |
| R7 幂等失败留下双实例/重复单元 | 端口/会话冲突 | install 先停旧进程树再覆盖；单测断言恰一份注册 |
| R8 远端 shell 判别错误 | SSH 引导失败/命令注入 | D7 多形态探针；D5 三形态独立装配；目标白名单 + `--` |
| R9 旧 PID `/tmp` 冲突/复用 | 多用户主机单实例误判或误杀无关进程 | D17 迁移 + 旧路径仅清理不判活/不发信号 |
| R10 Web 轮询与全局轮询叠加 | 性能/闪烁 | D12 仅弹窗 3s + 关闭即停 + `loading && !data`；无 Subscription |
| R11 实现改动误伤默认前台运行 | 存量用户无法连接/多写状态文件 | 新增回调默认不注入（仅三平台模板注入 `--service-managed` 时启用）；既有事件/退出码断言；`acp-real-*` 回归；API-CLI19 门控断言 |
| R12 发版后旧版本守护单元 | 仍指向旧入口 | 版本回退通过重跑 `service install`；发布说明明确 |

## 11. 验收 checklist

**Phase 0 契约**
- [ ] `contracts/agent-gear-cli.md` 落地并与提案 §3.1 逐字一致（参数/语义/错误码/退出码/Key 纪律/三段协议）
- [ ] `contracts/observability.md` §6.1 增 `key`/`controllerKey`/`resumeToken` 系；`agent-controller.graphql`/`agent-controller-websocket.md` diff 为空
- [ ] `T-SVC0` 契约双写守卫绿

**Phase 1 基础设施**
- [ ] `entry.ts` 覆盖 npx/全局/受管/源码回落；执行体恒绝对路径 + PATH
- [ ] `config.ts` 增 name 写入与权限收紧；`index.ts` 优先级生效
- [ ] PID 迁 `~/.zag/run/agent-gear.pid`；`readPid()`/`isRunning()` 不回退旧路径，旧文件仅 `unlink` 清理（旧 PID 为存活 dummy 时 install 仍成功、dummy 存活）
- [ ] `daemon-status.json` 原子读写、损坏容忍；健康状态机 connected/INVALID_KEY/VERSION_MISMATCH/超时全绿
- [ ] 日志启动轮转与 `logs -f` 跟踪全绿

**Phase 2 service**
- [ ] 三平台模板逐字断言（Restart/KeepAlive/AtLogOn/VBS/日志/PATH/`--service-managed`）
- [ ] `--service-managed` 门控：默认前台不写状态文件/不注入回调，带标记注入回调并轮转日志（T-SVC9）
- [ ] install 幂等（一份注册、先停后起、平滑重启）；uninstall 停整树/清理/保留配置/幂等
- [ ] status 退出码与输出字段正确；logs 三平台取源与跟踪
- [ ] Linux linger / Windows 注销保活提示可见且不自动提权

**Phase 3 ssh-bootstrap**
- [ ] target 白名单（别名/IPv6/首字符/元字符）与 `--` 分隔；注入用例全部拒绝
- [ ] P1 三形态判别；P2a 三形态脚本与转义；`--install-node`
- [ ] P2b 独立 `ssh -T` 纯 Key stdin；argv/脚本/日志零 Key
- [ ] 阶段化失败与 §3.3 退出码映射正确；重复执行幂等

**Phase 4 观测**
- [ ] `REDACT_PATHS` 扩展单测通过；`sync-observability.mjs --check` 零 diff
- [ ] CLI 侧 Key/resumeToken 不入日志字段（纵深防御）

**Phase 5 Web**
- [ ] 两种命令 + 三平台切换文案可直接复制执行（Bash/Zsh/PowerShell/CMD）
- [ ] 复制后掩码、再次复制完整命令；前置提示可见
- [ ] 指示器 `WAITING→ONLINE` 秒级流转、关闭停轮询、不卸载输入
- [ ] 窄视口无横向溢出、无 <12px 字号
- [ ] 生成/重置 Key 后自动打开引导；既有控制器列表操作零回归

**Phase 6 QA / 上线**
- [ ] `API-CLI1~19` 按独立 spec 全绿；核心用例无 skip
- [ ] `packages/agent-controller` / `tests/api` 既有 / `apps/agent-web` unit+browser 全量绿
- [ ] 三平台真机验收（安装/自启/重登/无黑框/卸载/日志）通过或记录已知限制
- [ ] `agent-gear` 发布冒烟 + `agent-web` 部署冒烟；回滚路径演练
- [ ] 领域模型核对回写完成（30-控制器/术语表/上下文地图）

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-daemon-ssh-bootstrap.md]]（架构 §2、契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、模块落位 §8、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-daemon-ssh-bootstrap.md]]（功能点 1~4、异常与边界 §3.5、非功能 §4）
- 独立测试 spec：[[20261209-feat-daemon-ssh-bootstrap-api-spec.md]]
- 关联 Contract：`contracts/agent-gear-cli.md`（新增）、`contracts/observability.md`（增量）、`contracts/agent-controller.graphql`、`contracts/agent-controller-websocket.md`
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md`
- 领域模型：`docs/knowledges/domain/30-控制器/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`
- 代码先例：`packages/agent-controller/src/{index.ts,config.ts,daemon.ts,socketio-client.ts,exit-codes.ts}`、`apps/agent-web/src/{lib/command-template.ts,components/settings/ControllerListSection.tsx,lib/status-tokens.ts}`、`tests/api/src/controller-api/acp-real-controller.test.ts`
- 上游 Issue：[Deliay/z-agent-gear#727](https://github.com/Deliay/z-agent-gear/issues/727)（父方案 #718 Phase 3 / P2-7，参考调研 #616）
