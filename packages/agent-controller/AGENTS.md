# agent-gear

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **CLI**: commander
- **Config**: smol-toml (~/.zag/config.toml)
- **Communication**: socket.io-client
- **Testing**: Vitest

## Architecture

```
src/
├── index.ts              # Entry point: CLI parsing + daemon startup（`--version` 取自 package.json）
├── config.ts             # Key/endpoint reading with priority chain
├── socketio-client.ts    # Socket.IO client connection + event handling（register 上报完整版本）
├── heartbeat.ts          # Heartbeat sender (30s interval)
├── workload-executor.ts  # 工作负载脚本串行执行（超时/截断/重连重放）+ 参数/容器 env 注入 + secret 脱敏
├── daemon.ts             # Daemon management (PID file, signal handling)
├── cloud-host/
│   └── supervisor.ts     # 云电脑双连接（/worker → controller-api）与 init 等待编排
├── github/
│   ├── credential-manager.ts # 云主机 Github 凭据申请 + 50 分钟续期（唯一凭据写入口）
│   ├── commit-identity.ts    # 托管 git 身份（include.path + Co-Author prepare-commit-msg hook）
│   ├── commit-identity-manager.ts # 提交身份启动拉取 + 50 分钟周期同步（内部端点）
│   └── gh-config.ts      # `gh auth login --with-token` + `gh auth setup-git`（token 仅经 stdin）
├── harness/
│   ├── env.ts            # harness env 校验（ZAG_MODEL_* / ZAG_DEFAULT_WORKSPACE）
│   ├── opencode-cli.ts   # `opencode --version` 硬校验（兼容 `-v`）
│   ├── opencode-config.ts# opencode.jsonc 定位/合并（保留注释，仅替换 providers.zag，0600）
│   └── prepare.ts        # `harness prepare` 编排 + 摘要（不含 secret）
└── commands/
    ├── harness.ts        # `agent-gear harness prepare`
    ├── mcp.ts
    └── mcp-proxy.ts
```

## 工作负载参数注入

`workload:run` 的每个 item 可携带 `workloadId` 与 `params`；`workload-executor` 对每个 item 以 `process.env` 为基础注入后执行 `bash -c <script>`（不修改脚本文本）：

| 环境变量 | 值 |
|---------|----|
| `WORKLOAD_PARAMS` | 完整参数 JSON 字符串（无参数为 `{}`） |
| `WORKLOAD_PARAM_<KEY_UPPER>` | 单个参数值：字符串原样、布尔 `"true"`/`"false"`、多选为 JSON 数组字符串（如 `["pnpm"]`） |

- 参数 env 仅对当前 item 生效，不污染后续脚本；`params` 缺省 `{}` 时行为与旧版一致。
- 参数只作为脚本入参，不改变执行边界、超时与权限。

## 工作负载「必须」短路（工作负载三期）

- `workload:run` 的 `items[]` 可携带 `required: boolean`（缺省 `false`）。仅当 `phase=init` 且
  `item.required === true` 时，该条结果为 `failed`/`timeout` 后**不再启动后续条目**（上报本条结果即结束本批）。
- 该短路仅是**省时优化**：必须项的失败裁决、剩余初始化中断与容器强制注销均由 cloud-controller
  `workload-dispatcher` 独占；旧 worker 忽略 `required` 不影响正确性。
- `post` 批次不参与必须判定（`required` 固定 `false`，即使携带 `true` 也不短路）。
- 无 `required` 字段时行为与旧版完全一致（非必须项失败后继续执行后续条目）。

- 版本：包版本 `2.26.0`（major 保持 2；Harness 登录作为设置项主动发起——`harness:login:start` / `harness:logout` / `harness:login:status` 三命令、去 TTL 强制化与 stat 登录态判定、`kimi logout` 双路径回退——自 2.26.0 起；`acp:authenticate` / `acp:logout` 的 `requestId`/`input` 与 result 回带 `requestId` 自 2.25.0 起；仓库知识库扫描新增第三来源 `docs-root` 自 2.23.0 起；项目级 Github 凭据 `github-token` 子命令 / `workload:run.githubRepoFullName` 自 2.22.0 起；仓库内建知识库扫描上限二期口径（单文件夹直接子项 1000 / 单文件 1MiB / 无总额限制）自 2.21.0 起；`agent-gear:upgrade` 升级事件与运行期模型下发 `harness:models` / 多 vendor 重写与 `ZAG_MODEL_PROVIDERS` 自 2.20.0 起；仓库内建知识库扫描 `knowledge-bases:scan` 自 2.19.0 起；项目工作流模板扫描 `workflow-templates:scan` 自 2.18.0 起；`fs:read-file` 白名单读取 / `acp:message` 有序 `parts` / MCP 按 serverName 超时表 / 已有 Worktree 共同作者同步 `git:worktree:coauthor` 自 2.17.0 起——**注意：npm 上 `2.17.0` 的发布产物缺失 `fs:read-file`（撞版本导致流水线跳过发布），改用 `2.17.1`**；`SESSION_REPLACED` 接管语义自 2.16.0 起；`deepseek_harness` 平台渠道模型注入与 `harness prepare` 按
  `ZAG_HARNESS_TYPES` 分流自 2.9.0 起；`cordis.patch.yml` 的 insert 形态第 5 受管条目
  `header-masq`（dsh-header-masq 会话标识请求头注入）自 2.11.0 起——含 `deepseek_harness` 的云电脑
  注册门禁自 2.17.1 起为当前基线；opencode 配置模型上下文长度 `limit.context` 自 2.7.0 起，2.7.1 修正为
  OpenCode v2 配置形态 `providers.zag`（`package`/`settings`，替代废弃的 `provider`/`npm`/`options`）；Github 凭据管理器 /
  `workload:run.githubAuth`，cloud-controller 对 `purpose=harness` 的 `MIN_HARNESS_WORKER_VERSION` 当前为 `2.17.1`
  （2.12.0 此前为 worktree committer 基线）——上下文长度缺失仅优雅降级，不提升门禁）。云电脑双连接 / `harness prepare` 自
  `2.5.0` 起；参数注入需 `>=2.3.0`、`items[].required` 短路需 `>=2.4.0`；普通容器 `MIN_WORKER_VERSION`
  仍为 `2.2.0`（服务端为唯一裁决，旧 worker 忽略 `required`/`githubAuth` 仍正确）。

## fs:read-file / 有序 parts / MCP 按名超时（2.17.0 起，发布修复 2.17.1）

- **`fs:read-file`（契约 §3.25/§3.26）**：`fs-handler.readFile(path, maxBytes?)` 复用 `registerAllowedPath` 白名单
  （`resolve` 前缀校验 + `realpath` 防符号链接逃逸，不扩张白名单）；`maxBytes` 缺省 512KiB、硬上限 2MiB 钳制；
  前 8KiB 检出 NUL 判二进制；产出 `{success, content, truncated, sizeBytes}` 或 `{success:false, error}`，
  错误文案白名单 `file too large`/`binary file`/`not found`/`permission denied`（白名单拒绝统一 `not found`，不读盘）。
  `socketio-client` 注册 `fs:read-file` 事件 → `fs:read-file:result` 回包（字段与契约逐字一致）。
- **有序 `parts`（契约 §2.6）**：`bridge.sendInput/processPrompt` 可选 `parts`（`AcpPromptPart`：text/image/audio/resource/resource_link）——
  非空时**保序**映射 ContentBlock（`mapPromptPart` 单一映射函数）且不再追加 content 文本块（content 为合并文本兼容字段）；
  为空/缺省沿用旧形态 `[...attachments, {type:'text', text: content}]`（零回归）；activePrompt 排队按序消费。
- **MCP 按 serverName 超时（契约 §2.12.1，裁决 9）**：`mcp/relay.ts` `SERVER_TIMEOUT_OVERRIDES` 仅
  `agent-session-preview-tools` 放宽至 `MCP_REVIEW_TIMEOUT_MS`（默认 1_800_000，env 可调），其余 server 保持 60s。

## 项目工作流模板扫描（2.18.0）

- **`workflow-templates:scan`（契约 §3.27/§3.28）**：`workflow-templates.scanWorkflowTemplates(workspacePath)`
  直读 `<workspacePath>/.zag/workflow/templates/`（**不递归**、仅 `.json` 常规文件；符号链接按 `stat` 判定为常规文件才读取），
  按文件名 `localeCompare` 排序；上限 20 文件 / 单文件 128KiB / 总量 1MiB（超出该文件 `error:'file too large'` 或停止读取并
  `truncated:true`）；目录不存在返回 `{success:true, templates:[], truncated:false}`，读取权限失败返回
  `{success:false, error:'permission denied'}`。
- **事件注册**：`socketio-client` 注册 `workflow-templates:scan` → 回 `workflow-templates:scan:result`
  `{requestId, success, templates:[{fileName, content|error}], truncated, error?}`；日志 `workflow_templates_scan`
  只含 `requestId/path`，不记录文件内容。该事件**不复用** `fs:read-file` 白名单（检测发生在会话启动前），
  仅直读约定子目录，不回写、不执行。

## 仓库内建知识库扫描（2.19.0；上限二期口径 2.21.0）

- **`knowledge-bases:scan`（契约 §3.29/§3.30）**：`knowledge-bases.scanKnowledgeBases(workspacePath)`
  直读 `<workspacePath>/.zag/knowledges/`、`<workspacePath>/docs/knowledges/` 与 `<workspacePath>/docs/` 的一层文件夹
  （来源 `docs-root`，跳过 `docs/knowledges` 容器目录）。
  知识库发现**不递归**（仅来源目录的直接子文件夹，含常规文件 `knowledge-base.json` 才识别）；
  库内文档**递归**收集 `.md` 常规文件（扩展名小写比较；符号链接按 `stat` 判定为常规文件才读取，
  目录/设备/悬空链接跳过），`path` 为库内相对 POSIX 路径并读取内容。
- **上限（2.21.0 起）**：单文件（`knowledge-base.json` 与 `.md` 同值）1MiB；每个文件夹的直接子项
  （目录与文件合计，来源目录层与库内每层同样生效）按名称 `localeCompare` 排序取前 1000，超出不遍历并置位截断；
  **无**知识库数、文档数与内容累计总量限制。`truncated` 按「文件夹 → 知识库 → 来源 → 整体」逐级上浮；
  来源目录层截断只置来源与整体，不绑定到任一知识库条目。
  单文档超限保留条目并附 `error:'file too large'`（不读内容）；`knowledge-base.json` 超限整库
  `error:'file too large'`（不解析 schema、不读文档）。目录不存在（ENOENT/ENOTDIR）视为空列表，
  读取权限失败整体 `permission denied`。已知口径：库内子目录 `readdir` 失败按空目录处理（不使整库不合法）；
  `knowledge-base.json` `stat` 失败无法区分不存在/不可访问，统一视为非知识库文件夹。
- **front matter 闭合**：`\n---` 必须是独立行（+ 可选行尾空白，后接换行/窗口末尾），`----` / `---x`
  不视为闭合（与 agent-web `lib/front-matter.ts` 同规则）。
- **事件注册**：`socketio-client` 注册 `knowledge-bases:scan` → 回 `knowledge-bases:scan:result`
  `{requestId, success, sources:[{source:'zag'|'docs', knowledgeBases:[{folder, schema?, documents?:[{path, content?|error?}], truncated?, error?}], truncated}], truncated, error?}`；
  日志 `knowledge_bases_scan` 只含 `requestId/path`，不记录 schema/文档内容。该事件**不复用** `fs:read-file`
  白名单（检测可发生在会话启动前），仅读不写、不执行。
- **同源口径**：agent-api 编写指引 `knowledge-base-prompts.ts` 与本模块常量逐字对齐（防漂移守卫
  `knowledge-base-prompts.test.ts` T-RKB-P4）。

## DeepSeek Harness 注入（2.9.0；insert 受管条目 2.11.0）

- `harness prepare` 读取 `ZAG_HARNESS_TYPES`（逗号分隔 harness slug，缺省/空/全非法回退 `opencode`），
  逐类型执行 CLI 硬校验与写入：`opencode` → `opencode.jsonc`；`deepseek_harness` → `dsh --version` +
  `~/.dsh/profiles/acp/cordis.patch.yml`（`llm-deepseek` 禁用、`providers.zag`、默认路由覆写）与
  `~/.dsh/.credentials.yaml`（`version: 1` + `refs.ZAG_MODEL_API_KEY`，0600；目录 0700）。
- `cordis.patch.yml` 受管条目共 5 个（`entryCount=5`）：4 个扁平条目按 `id` 整体替换 `config`；
  第 5 个为 insert 形态 `- insert: [{id: header-masq, name: dsh-header-masq, config: {source, targets,
  fallbackToSessionId, debug}}]`（`hosts` 缺省不写），按内层 `id` 定位 insert 块并**整体替换该块**，
  未命中则在顶层数组末尾追加；重复执行逐字一致（幂等），他条目/他 insert 块与注释逐字保留。
- 会话标识：`dsh-header-masq` 插件（预置脚本由 `dsh plugin --profile acp add` 安装，自带 patch 自动激活）
  把 `GenerateOptions.sessionId` 写入 `x-opencode-session`，网关透传给上游；同会话固定、新会话变化、
  重启续聊不变。
- ACP：`src/acp/detector.ts` 以 `dsh --version` 探测 `deepseek_harness`（预发布段保留），spawner 为
  `dsh --profile acp`；bridge/prober 通用逻辑零改动。

## Kimi Code 登录（2.8.0 起自动闸门；2.26.0 起登录作为设置项主动发起，Issue #633）

- **使用动作不再自动登录（2.26.0）**：`acp:probe-options` / `acp:start` / `acp:resume` 三处仅做**登录态温和探测**
  （`nudgeHarnessLogin`：未登录只 `warn`，**不发起登录、不抛错、不阻断**）；`AuthRequiredError` 保留导出与文案，
  但使用动作不再冒泡 `reason:'auth'`。
- **登录态判定（D6）**：`stat ~/.kimi-code/credentials/*.json` 存在性（**只 stat，不读取不解析**，目录可用
  `KIMI_CREDENTIALS_DIR` env 覆盖）；`KIMI_AUTH_CACHE_TTL_MS` 进程内 TTL 语义**已下线**，登录一次长期有效。
- **三命令（契约 §2.38.1~2.38.3）**：
  - `harness:login:start {requestId, serverType}` → `AcpAuthGate.startLogin` 拉起 `kimi login`（设备码命中时上行
    `harness:login:required {trigger:'settings', url, userCode, expiresInSeconds}`，结束上行 `succeeded`/`failed`）。
  - `harness:logout {requestId, serverType}` → `KimiLogoutFlow`：优先 `kimi logout`（退出码 0 判成功），
    不可用/失败回退删除凭据目录（只删不读）；结果上行 `harness:logout:result {requestId, success, error?}`。
  - `harness:login:status {requestId, serverType}` → 探测后上行 `harness:login:status:result {requestId,
    status:'logged_in'|'logged_out'}`（探测异常按未登录 `logged_out` 保守处理；agent-gear 不上行 `unknown`）。
- `src/harness/kimi-login.ts`：`kimi login` 子进程（stdin 关闭、stdout+stderr 合并解析、8 KiB 行缓冲、
  默认等待 30 分钟）；设备码链接/验证码仅按契约 `harness:login:required` 上抛，原始输出不入日志。
- `harness:login:cancel` 按 requestId 定向终止；`CONTROLLER_VERSION` 从 `package.json` 读取（单一来源）。
- 回归：`auth-gate.test.ts`（T-AG1~7 新语义）、`socketio-client.auth-gate.test.ts`（三命令接线）、
  `kimi-login.test.ts`（T-HLO1~4 登出双路径 + 登录态探测）。

## 容器级 env 与 secret 脱敏（2.5.0）

`workload:run` 可携带容器级 `env`（仅 `purpose=harness` 下发，如 `ZAG_MODEL_*` / `ZAG_HOST_*` /
`ZAG_DEFAULT_WORKSPACE`）。每个 item 的执行环境合并顺序：

```
process.env  →  容器 env（批次内所有 item）  →  WORKLOAD_PARAMS / WORKLOAD_PARAM_*（item 参数优先）
```

- `ZAG_MODEL_API_KEY` / `ZAG_HOST_KEY` / `ZAG_CONTROLLER_KEY` 的值在**脚本输出、日志、错误**中统一替换为
  `***`（`redactSecrets`；日志中的 `workload:run` payload 同样脱敏）。
- 普通容器不携带 `env`，行为与旧版完全一致。

## Github 凭据管理器（2.6.0）

云主机内 **唯一**的 Github 凭据写入口（`src/github/credential-manager.ts`）；agent-api 不下发 token env。

| 环境变量 | 说明 |
|---------|------|
| `ZAG_AGENT_API_ENDPOINT` | agent-api 内部地址（缺失时管理器禁用并只 warn 变量名，不阻塞云主机） |
| `ZAG_CONTROLLER_ID` | 云主机 controllerId（同上） |
| `ZAG_HOST_KEY` | 申请凭据的 Bearer（既有云主机 key） |

- 协议：`POST {ZAG_AGENT_API_ENDPOINT}/internal/cloud-hosts/{ZAG_CONTROLLER_ID}/github-credential`，
  `Authorization: Bearer ${ZAG_HOST_KEY}`、无 body、10s 超时；`200 { token, expiresAt }`。
- `404` → `{ ok:false, error:'no-binding' }`（未设置 Git 项目，不告警、不重试）；`401/403` 在
  `refreshNow()` 内按 1/2/4 分钟退避（最多 3 次）；网络/非法 JSON → 可读错误，不崩溃。
  除 `disabled`/`no-binding` 外的失败（5xx/超时/非法 JSON/写 gh 失败）一律输出
  `[GithubCredential] 凭据续期失败：<可读原因>` 脱敏日志，便于线上取证。
- 成功时先 `writeGhAuth(token)` 再返回 `{ ok:true, expiresAt }`；随后按「50 分钟」或「到期前 10 分钟」
  （取较早）续期，定时器 `unref()`；`stop()` 随 supervisor `shutdown` 调用。
  已进入/越过到期余量区（`beforeExpiry <= 0`，服务端交出近过期 token 时）**不回落 50 分钟**：
  首次立即重试（`delay=0`）、其后按 `NEAR_EXPIRY_RETRY_MS`（60s）退避并告警（防热循环），
  告警不含 token。回归：`credential-manager.test.ts` 的 T-CM9/T-CM10/T-CM11/T-CM12。
- 并发 `refreshNow()` 合并为一次请求（串行化「申请 → 写入」）。
- token 只经 stdin 进入 `gh auth login --with-token`，随后 `gh auth setup-git`；不进入 argv/env/日志，
  错误信息统一脱敏。

`workload:run` 可选 `githubAuth: boolean`：为 `true` 时 `WorkloadExecutor.runBatch` 在执行首条脚本前
调用 `options.beforeGithubAuth(payload)`（由 `ConnectToServerOptions.onBeforeWorkloadBatch` 透传）。
hook 抛错时本批每个 item 直接回报 `failed` + `Github 凭据申请失败：<可读原因>`，且不启动任何脚本；
缺省/false 与旧版行为完全一致。supervisor 将 `githubAuth` 批次接到 `refreshNow()`，`no-binding` 时
抛出「未设置 Github 项目」。

## 提交身份托管（2.11.0）

云容器内的 Commit 提交身份由 `src/github/commit-identity.ts` 以 git 原生 `include.path` 托管，
不直接改写 `~/.gitconfig` 的 `[user]`；`commit-identity-manager.ts` 与凭据管理器相互独立
（不依赖 gh 凭据 / Git 项目绑定）。

- 同步：`start()` 立即 `POST /internal/cloud-hosts/:controllerId/commit-identity`（Bearer `ZAG_HOST_KEY`），
  之后每 50 分钟一次（定时器 `unref()`）；并发合并单请求；401/403 按 1/2/4 分钟退避 ≤3 次；
  网络 / JSON / 应用失败保留现状待下周期，不崩溃。env 三件套缺失仅 warn 不阻塞云主机。
- 应用（`agent_only` / `human_only` / `co_author`）：写 `~/.zag/commit-identity.gitconfig`（0600，
  `[user] name/email`）+ `git config --global include.path`；`co_author` 额外写
  `~/.zag/git-hooks/prepare-commit-msg`（0755、`# zag-managed`、exact-trailer `grep -qF` 幂等）并设置
  `core.hooksPath`；非 `co_author` 模式移除托管 hook。
- 移除（`mode=unset`）：仅当全局 `include.path` / `core.hooksPath` **当前值恰为托管路径**才 unset
  （include.path 支持多值、逐值 exact-match；`--fixed-value`），再删除托管文件 / 标记 hook。
  用户其他 git 配置零触碰，严格满足「未设置 = 上线前行为」。
- 旧 worker 无此模块即未设置行为；服务端不设版本门禁（`MIN_HARNESS_WORKER_VERSION` 不变）。
- 测试：`commit-identity.test.ts`（T-CI1~5）、`commit-identity-manager.test.ts`（T-CIM1~8）。

## 云电脑模式（cloud-host supervisor）

入口默认 action 检测 `ZAG_HOST_ENDPOINT` + `ZAG_HOST_KEY` + `ZAG_CONTROLLER_KEY`（三者同时非空）：

| 连接 | endpoint env | 凭据 env | 职责 |
|------|--------------|----------|------|
| `/worker`（cloud-controller） | `ZAG_SERVER_ENDPOINT` | `ZAG_CONTROLLER_KEY`（一次性 token） | 生命周期 / 初始化脚本 |
| controller-api 标准连接 | `ZAG_HOST_ENDPOINT` | `ZAG_HOST_KEY`（仅握手 `auth.token`，不入 URL） | 会话 / ACP / 工作区 / 心跳 |

- 先连 `/worker`：`registered.initializing=true` 时等待首个 `workload:run` init 批次结束（成功/失败）后
  再连 controller-api；`false`/缺省立即连接；等待上限 `HARNESS_INIT_WAIT_MS`（默认 10 分钟）。
  **被打断（cancelled）的批次不算完成**（重连重放时继续等待）；超时后迟到的 `registered` 不再次进入等待。
- 启动时 `mkdir -p ZAG_DEFAULT_WORKSPACE`（默认 `/home/worker/workspace`，幂等）。
- 云电脑两端连接均 `persistConfig=false`：**不读写** `~/.zag/config.toml`（不落 resumeToken/Key）；
  本地单连接保持原行为，配置写入使用权限 `0600`。
- 任一端 `shutdown` → 关闭两端并退出：服务端终止（非失败类 shutdown / `unregistered` / `INVALID_TOKEN`）退出 42（入口不重启）；信号退出 0（入口保活重启）；`version_mismatch:*` / 其它 `error:*` / 必须工作负载初始化失败退出 1（entrypoint 自愈与失败语义）；**不发送 `unregister`**（容器销毁由 agent-api 编排）。
- `KEY_ALREADY_ONLINE`（旧服务端兼容）在云电脑模式按 1s→2s→…→30s 退避手动重连；**仅在 `registered` 成功后重置退避计数**（connect 先于 register 结果，不能作为成功信号）。退避定时器不 `unref`，避免双端断开时进程静默退出。
- `SESSION_REPLACED`（服务端 2.16.0 起下发）：同一 Key 的新登录已接管本连接。客户端**不重连、不清除本地 Key/resumeToken**；本地模式直接 `exit(42)`，云电脑模式 `notifyShutdown({ reason: 'session_replaced' })` 由 supervisor 按服务端终止语义收尾（最终 42、入口不重启）。
- 双连接只启动一个 `LocalMcpServer`：`/worker` 连接 `skipLocalMcpStart=true`，标准连接负责启动。
- 未检测到云电脑模式时保持本地控制器单连接旧行为不变。

## 云电脑升级事件（2.20.0）

- **事件对**（契约 `contracts/cloud-controller-websocket.md` §2.11/§2.12）：`/worker` 连接接收
  `agent-gear:upgrade { targetVersion? }`，回 `agent-gear:upgrade:result`：
  `{ accepted:true, currentVersion }` 或 `{ accepted:false, reason:'shutting_down' }`。
- **客户端行为**：**不自安装**。接受后延迟约 100ms（D5，保证回执 flush 出 socket 缓冲）再走既有优雅退出：
  云电脑模式 `notifyShutdown({ reason:'agent-gear upgrade', exitCode:0 })` 由 supervisor 关闭双连接并以
  退出码 0 退出（**委托入口保活链路**按「非 42」退避 → 钉版安装 → 以新版本重启）；不发送 `unregister`。
- **幂等守卫**：已接受升级 / `shutdownStarted`（正在退出）时再次收到事件只回执
  `{ accepted:false, reason:'shutting_down' }`，不重复停机；日志 `agent_gear_upgrade` 仅含
  `targetVersion/currentVersion/accepted`（无凭据）。
- **本地模式零变化**：本地连接同样注册监听，但 controller-api 从不下发该事件（死路径 `process.exit(0)`）；
  `shutdown` / `unregistered` / `error` 既有退出码语义逐字不变。
- `ShutdownPayload` 追加可选 `exitCode`（D6），supervisor worker 连接原样透传给 `shutdown()`；
  缺省时仍按 reason 分类，既有路径零变化。回归：`agent-gear-upgrade.test.ts`（T-AGU1~T-AGU4）、
  `cloud-host/supervisor.test.ts`（T-AGU5）。

## harness prepare（OpenCode）

init 脚本（admin-api 迁移 006）在安装固定版本 OpenCode 后执行
`ZAG_HARNESS_TYPES=opencode agent-gear harness prepare`（按类型限定：多 harness 主机上各预置脚本
顺序执行，裸调用会对 `ZAG_HARNESS_TYPES` 全部选中类型做 CLI 硬校验，排在其后的类型 CLI 尚未安装
而误失败；DeepSeek 脚本同口径限定 `deepseek_harness`，存量脚本由 admin-api 迁移 011 刷新）：

1. 校验 `ZAG_MODEL_BASE_URL` / `ZAG_MODEL_API_KEY` / `ZAG_MODEL_IDS`（JSON 数组，去空去重）/
   `ZAG_DEFAULT_WORKSPACE`；缺失项按变量名报错并非零退出（不泄漏其它 env 值）。
   可选 `ZAG_MODEL_CONTEXT_LENGTHS`（JSON object：模型 ID → 最长上下文 token 正整数；
   缺省/空串归一 `{}`，非法值报错）——2.7.0 起写入 opencode 模型条目 `limit.context`。
2. `opencode --version` 硬校验（旧版兼容 `opencode -v`），失败非零退出。
3. `mkdir -p ZAG_DEFAULT_WORKSPACE`。
4. 定位 `~/.config/opencode/opencode.jsonc`：同目录已有 `.json` 且无 `.jsonc` 时合并 `.json`；否则新建
   `.jsonc`。使用 `jsonc-parser` 保留注释与既有 provider，仅替换 `providers.zag`；权限 0600。
   `providers.zag = { package: '@opencode/ai/providers/openai-compatible', name: 'Agent Gear', settings: { baseURL, apiKey }, models: { <id>: { name: <id>, limit?: { context } } } }`
   （OpenCode v2 配置形态；`name` 自 2.20.0 起为显示名 `Agent Gear`，用户组取供应商名称；`limit.context` 仅在 `ZAG_MODEL_CONTEXT_LENGTHS`/`ZAG_MODEL_PROVIDERS` 含该模型正整数上下文时写入）。

> 镜像**不预装** `@opencode/cli`，由 harness 工作负载按 `OPENCODE_CLI_VERSION` 固定版本安装。

## Dev Commands

```bash
aspire start     # 启动 Aspire 编排（拉起全部服务）
pnpm run build    # Compile TypeScript
pnpm run start    # Start production controller
pnpm run test     # Run tests
```

## Development with Aspire

使用 Aspire 编排启动所有服务后，再启动 agent-gear 连接 controller-api。

### 启动流程

```bash
# 1. 启动 Aspire 编排（拉起 agent-api + controller-api + MongoDB + Redis + agent-web）
aspire start

# 2. 使用 aspire describe 查看 controller-api 的 HTTP endpoint

# 3. 先通过 agent-api 生成 Key（GraphQL Playground: http://localhost:4000/graphql）
#    mutation { createControllerKey(input: { name: "dev", type: local }) { rawKey } }

# 4. 使用生成的 Key 启动 agent-gear
pnpm run dev -- --key <rawKey> --server <controller-api-endpoint>
```

### 示例

```bash
# Aspire 启动后 controller-api 在 4001 端口
pnpm run dev -- --key zag_k_1_abc123... --server http://localhost:4001

# 或使用环境变量
ZAG_CONTROLLER_KEY=zag_k_1_abc123... ZAG_SERVER_ENDPOINT=http://localhost:4001 pnpm run dev
```

## Config Priority

- `--key` > `~/.zag/config.toml` > `ZAG_CONTROLLER_KEY` env
- `--server` > `~/.zag/config.toml` > `ZAG_SERVER_ENDPOINT` env

## TDD Workflow

本项目采用测试驱动开发（TDD）模式，遵循红-绿-重构循环：

1. **RED**: 编写一个失败测试
2. **GREEN**: 编写最少代码使测试通过
3. **REFACTOR**: 重构代码，保持测试通过

详细指南请参考：[TDD Skill](../../.agents/skills/tdd/SKILL.md)

## 初始模式/模型应用确认（acp:initial-config:result）

- `acp:start`/`acp:resume` 携带 `modeId`/`modelId` 时，bridge 在首条 prompt 前应用并**回读确认**（契约
  `contracts/agent-session-websocket.md` §2.4「初始模式/模型应用确认」+ §2.39）。
- `setMode`/`setModel` 的 config-option 通道复用 `setConfigOption`：响应全量快照刷新 `this.configOptions`
  并回发 `acp:config-options`；确认要求对应 category 的 `currentValue === 请求值`。旧 `session/setMode`
  通道无协议级回读，不抛错即视为 applied。
- **Boolean 配置项 wire 形态**：`typeof value === 'boolean'` 时发 `{ value, type: 'boolean' }`；
  字符串形态按本地 `configOptions` 快照二次归一（`type==='boolean'` 的 `'true'/'false'` 大小写不敏感转布尔，
  无定义信息时保持字符串原样），防御旧上游/旧调用方。
- 失败重试一次（`INITIAL_CONFIG_RETRY_DELAY_MS`，默认 300ms）；仍失败记 `failed`，不再静默。
- 缺少可用通道（session/new 未带 configOptions 且 model 无旧通道）时挂起等待：首个 `config_option_update`
  到达后补应用并确认，上限 `INITIAL_CONFIG_PENDING_TIMEOUT_MS`（默认 10000ms），超时按 `failed` 收敛；
  `stop()`/`handleError()` 清理 pending 不再补发。
- 确认收敛时恰好 emit 一次 `acp:initial-config:result`；未请求 modeId/modelId 时不发送。
- `start()` 的 `buildInitializedPayload` 在 apply 之后构造（session 快照由 `absorbSessionConfigOptions`
  在 apply 前装载，`buildInitializedPayload` 不得再重复吸收旧快照，否则会覆盖生效值）。
- 回归：`bridge.test.ts`（确认/重试/挂起/超时/时序）、`initial-config.integration.test.ts`
  （真实 SDK + 假 Agent 进程，覆盖异步 `config_option_update` 补应用跨协议路径）。

## ACP 认证（authenticate / logout，2.25.0）

- **事件契约（§2.25~2.29）**：`acp:auth:required {sessionId, authMethods}` 上行（`initialize` 后 `authMethods` 非空时发出）；
  `acp:authenticate {requestId, sessionId, methodId, input?}` / `acp:logout {requestId, sessionId}` 下行；
  回执 `acp:authenticate:result` / `acp:logout:result` **必须回带同一 `requestId`**（成功与失败两路）。
- **`input` 凭据红线**：`AuthenticateRequest` 透传 `{methodId, input}`（SDK 1.9.0 类型未声明 `input`，按 wire 透传）；
  `input` 仅内存透传，**不落库、不进日志、不进消息记录**——`log.info`/`log.error` 只记 `requestId/sessionId/methodId`。
- **旧版兼容**：≤2.24.x 回执无 `requestId`，controller-api 按 sessionId 兜底匹配（`acp-auth-service` pending 表）；
  本端不依赖服务端能力门禁。
- 回归：`tests/acp-bridge.test.ts`（input 透传/未初始化抛错）、`tests/socketio-client.test.ts`（T-AGC1~4 requestId 回带 / input 透传 / 日志脱敏）。

## 版本号单一来源（src/version.ts）

- `src/version.ts` 通过 `createRequire(import.meta.url)('../package.json')` 导出 `CONTROLLER_VERSION`；
  bridge / sync-bridge 的 `clientInfo.version`、socketio-client 的 register 上报均引用同源，
  禁止再出现 `1.1.5` / `1.0.0` 等硬编码字面量。
- 回归：`src/version.test.ts`（T-VER1 版本一致 + T-SDK1 三包 `@agentclientprotocol/sdk` 精确锁定 `1.9.0`）。

## ACP 能力快照（capabilities.ts）

- `src/acp/capabilities.ts` 是 FeatureId 全集（20 项）与平台支持矩阵的**唯一事实源**；其他位置不得复制清单或矩阵。
- 平台支持现状：`prompt.image` 与 `session.additionalDirectories` 均为 `full`（附件与附加目录入口已接线，
  不再展示 `partial`）；其余 `'none'` 项保持无入口。
- `normalizeCapabilities()` 是纯函数（无 socket/fs 依赖）：状态 = Agent 声明 × 平台支持（declared=false → unsupported；declared + full → supported；declared + partial/none → partial）。
- 快照 `raw` 保留 `initialize` 原文（`authMethodsRaw`，不是 `type→kind` 转换后的展示产物），单份上限 16 KiB，超限替换为 `{ truncated, originalBytes, preview }`。
- `CLIENT_CAPABILITIES` 常量由 `bridge.ts` 与 `sync-bridge.ts` 共用；`bridge` 在 `acp:initialized` 事件中携带 `capabilities`，`socketio-client.buildAcpInitResult()` 是 `acp:start:result`/`acp:resume:result` 的唯一出口。
- Elicitation 可观测：未知模式（带 `requestId`，`detail` 截断 100）/ 1805s 兜底取消都会 `console.warn` 并发出 `acp:elicitation:resolved`（`unsupported_mode` / `timeout`），不再静默取消。
- Elicitation 生命周期：`stop()` / `handleError()` / `spawner.closed`（进程退出）/ `settlePendingOnDisconnect()`（断线）/
  Agent 自发 `unstable_completeElicitation` 都会 `clearTimeout` + resolve(cancel) + 删除 pending，并回发
  `acp:elicitation:resolved{reason:'cancelled'}`；`acp:reconcile` 对账杀会话走 `bridge.stop()`。
  收敛时发 `permission:settled` / `elicitation:settled`，socketio-client 据此清理请求级 Map。
  会话关闭/进程退出/断线/对账后不得再出现 1805s（提问）/ 905s（权限审批）迟到的 `timeout` 事件。
- 同步链路仍自动 `cancel` 问询，但声明相同的 `CLIENT_CAPABILITIES` 并记录告警（无用户通道的合法降级）。
- 回归：`capabilities.test.ts`（映射/三档合并/raw 保真）、`bridge.test.ts`（快照、resolved）、`elicitation.integration.test.ts`（真实 SDK + 假 Agent 进程验证 `elicitation/create` 路由）、`socketio-client.test.ts`（旧 payload 零退化）。

## Worktree 级提交人（agent-gear 2.12.0；共同作者 2.13.0）

- `WorktreeHandler.add(repoPath, worktreePath, branch, committer?)`：`git worktree add` 成功后，若传入
  `committer {name,email}`，以 `git -C <worktreePath>` 依次执行
  `git config extensions.worktreeConfig true` → `git config --worktree user.name <name>` →
  `git config --worktree user.email <email>`；**仅作用于该 worktree**（`.git/worktrees/<name>/config.worktree`），
  主仓与兄弟 worktree 不受污染。
- **共同作者（2.13.0）**：`committer.coAuthorName/coAuthorEmail` 成对合法时，
  `git rev-parse --path-format=absolute --git-common-dir` → 写 `<common>/zag-hooks/prepare-commit-msg`
  （`# zag-managed`，0755，内容固定不含用户数据）→ `--worktree core.hooksPath` +
  `--worktree zag.coAuthorName/Email`。hook 从 worktree 生效配置读取 trailer，`grep -qF` exact-trailer
  幂等（重复提交 / `--amend` 不叠加），无配置直接放行；任一步失败仅告警，不阻断 worktree 创建。
- **已有 Worktree 同步（2.17.0）**：`git:worktree:coauthor` 调用
  `configureCoAuthor(worktreePath, coAuthor?)`——有共同作者时重写受管 hook + `--worktree` 配置；
  缺省时仅清理本 worktree 的 `core.hooksPath`（exact-match 受管目录）与 `zag.coAuthorName/Email`，
  共享 hook 文件与其他 worktree 零触碰。用于成员在 Worktree 创建后才勾选/取消「与 bot 共同提交」的场景。
- **安全**：name/email 用户可控，拼接进 `execAsync` 前必须 `shellQuote`（单引号包裹 + 内嵌 `'` 转义为
  `'\''`）；禁止未转义插值。单条命令失败仅 `this.log.warn`（不打印值），结果仍 `success`。
- 缺省不写身份（沿用容器级 bot，后者恒为平台 bot）；非法载荷（非字符串/空值）按「未提供」处理。
- 载荷来源：`git:worktree:add` 可选字段 `committer`（契约 `contracts/agent-session-websocket.md` §3.12）。
- 版本口径：2.12.0 起提供该能力；cloud-controller harness 门禁与 worker 镜像（`agent-gear@2.12.x`）同步提升，
  旧 worker 忽略未知字段 → 优雅降级（不写身份、沿用 bot，不报错）。

## 日志与可观测性

- **日志形态**：pino 单行 JSON（vendored `src/observability/`，agent-gear 2.13.0 起），字段字典与调用签名见 [`contracts/observability.md`](../../contracts/observability.md) §2 与 [`common-rules.md`](../../docs/engineering/common-rules.md)「日志与可观测性规范」。**CLI 用户可见输出（如 `mcp-proxy` 代理地址、`harness prepare` 进度结果）保持纯文本 stdout 不变**；给运维的排障信息才走 logger。
- **span 清单**（精简手动埋点，不加 auto-instrumentations）：
  - `startup` — 进程启动（`startup-span.ts`）；`ZAG_INIT_TRACEPARENT`（cloud-controller 创建云电脑 Job 时注入，**非人工配置**）合法时以 **link**（不是 parent）关联 `container.start` 创建链路（T-OBS18）；
  - `acp.child.spawn` / `acp.child.exit` — ACP 子进程拉起/退出（`acp/bridge.ts`）；
  - `session.prompt` — 每条 prompt 一个 span（`acp/bridge.ts`）；
  - `mcp.tool.call` — MCP 工具调用（`mcp/relay.ts`）；
  - `cloud-host.reconnect` — 云电脑保活/重连**每轮一个 span**（属性 `attempt`，`socketio-client.ts`，不逐 socket/进程事件开 span）。
- **Socket.IO 握手 / `_meta` 封套位置**：握手 `io(url, { auth: { token, traceparent } })` 把当前活跃 span 的 `traceparent` 注入 `auth.traceparent`（`socketio-client.ts`，T-OBS13；重连时新 span 重新注入）；事件报文顶层 `_meta: { traceparent? }` 见 [`contracts/agent-session-websocket.md`](../../contracts/agent-session-websocket.md) §7 与 [`contracts/cloud-controller-websocket.md`](../../contracts/cloud-controller-websocket.md) 附录 B。无活跃 span 时不注入无效值。
- **env 变量**：`LOG_LEVEL` / `LOG_PRETTY`（仅非生产）/ `OTEL_SDK_DISABLED` / `OTEL_EXPORTER_OTLP_ENDPOINT`（**空 = 零外发**）/ `OTEL_EXPORTER_OTLP_HEADERS`（**禁止出现在任何日志**）/ `OTEL_SERVICE_NAME` / `ZAG_INIT_TRACEPARENT`（平台注入）等，完整契约见 [`contracts/observability.md`](../../contracts/observability.md) §3。云电脑 Job env 注入由 cloud-controller `buildHarnessJobEnv` 负责（附录 B.2）。
- **排障**：`LOG_LEVEL=debug` 看逐事件细节；`OTEL_SDK_DISABLED=true` 关追踪导出（不影响业务与 CLI 输出）；JSON 单行日志可直接 `grep`（`grep '"level":"error"'`、`grep '"trace_id":"<trace-id>"'` 串链路、`grep '"component":"socketio-client"'`）。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md)

## Lessons Learned

### 跨服务协议必须有双向集成测试

本次 Proxy timeout bug 的根因是 agent-controller 没有理解 controller-api 发送的 `http-request` JSON 协议，直接把 JSON 字符串当原始 TCP 数据写入了目标服务。测试未覆盖的原因：

| 测试层 | 为什么没发现问题 |
|--------|----------------|
| `gateway.test.ts`（agent-controller 单元测试） | `handleTunnelData` 只测了纯 TCP 数据（`Buffer.from('test payload')`），从未构造 `http-request` JSON 作为输入 |
| `gateway-relay.test.ts`（controller-api 单元测试） | Mock 了 Socket.IO 层，构造的 `http-response` 数据格式与 agent-controller 实际发送的格式不一致，但测试双方各自通过 |
| `gateway-proxy.test.ts`（agent-api 单元测试） | Mock 了整个 Redis Pub/Sub 层，无法检测 controller-api ↔ agent-controller 之间的协议不匹配 |
| E2E 测试 | Fake controller 的协议实现与真实 agent-controller 不同，掩盖了问题 |

**教训**：
1. **协议变更时必须同时更新两端的测试** — 当 controller-api 引入 `http-request`/`http-response` 协议时，agent-controller 侧没有添加对应的输入/输出测试用例
2. **Mock 隔离测试无法验证跨服务协议匹配** — 即使两端各自单元测试通过，真实交互仍可能失败。关键协议边界需要集成测试
3. **伪造实现 vs 真实实现的差异不可忽略** — E2E 的 fake controller 不应与真实 agent-controller 在协议处理上存在差异

**改进措施**：
- 引入新协议或修改现有协议时，先编写跨服务的集成测试（启动真实 agent-controller 或 mock 端精确模拟协议格式）
- handleTunnelData 的测试必须覆盖所有入站数据类型（纯 TCP 数据 + JSON 协议数据）
- handleTunnelData 的出站（localSocket.on('data')）测试必须验证响应格式与 controller-api 端期望的格式一致

## 多 vendor 模型下发与 `harness:models`（#533，agent-gear 2.20.0）

> 契约 `contracts/cloud-controller-websocket.md` §2.13/§2.14；计划
> `docs/engineering/plan/20261117-feat-cloud-host-model-config-sync.md` Phase 4。

- **载荷与解析**：`src/harness/model-providers.ts`。`parseModelProvision` 只做结构校验（非法抛 `ModelProvisionError`，
  消息只含字段名/索引、不含原值）；`resolveProvision(env)` 优先 `ZAG_MODEL_PROVIDERS`，缺省由
  `ZAG_MODEL_IDS`/`ZAG_MODEL_CONTEXT_LENGTHS` 合成单 `zag` 组（旧服务端兼容：产物与 2.19.0 **除 `zag` 显示名
  `ZAG`→`Agent Gear` 外**逐字一致）。
- **多 vendor 重写**：`zag` 组恒写（`name='Agent Gear'`，可为空 `models: []`）且恒首位；用户组 `providers.<providerId>`
  的 `name/displayName` 取供应商名；`contextLength` 写 `models.<id>.limit.context`（opencode）/ 对应 dsh 结构。
  只重写文件，**不重新跑 harness CLI 硬校验**（容器内可能未安装）；`prepareHarness` 复用同一写函数。
- **差集清理**：状态文件 `~/.zag/model-providers-state.json`（0600、原子写、`statePath` 可注入）记录上次写入的
  vendor；仅清理「上次有本次无」的 vendor，**不误删用户手写 provider**；状态文件读写失败只告警，配置正确性优先。
- **dsh 默认模型**：`agent-default-model`/`acp` 取「首个**非空**组」的第一个模型；全部为空 → 保持 `{provider:'zag'}`。
  `.credentials.yaml` 的单点 `refs.ZAG_MODEL_API_KEY` 不变（凭据仍走平台网关）。
- **事件处理**：`socketio-client.ts` 注册 `harness:models`，**仅 `handleWorkload=true`（`/worker`）处理**；非法 payload 也回
  `success:false`（避免服务端空等）；`appliedTypes` 为实际重写成功类型，任一类失败 → `success:false` + 脱敏 `error`。
  运行期凭据优先取进程 env，缺失项由 `src/harness/model-credentials.ts` 从已写入的 opencode/dsh 配置回读。
- **版本**：`package.json` 2.20.0；服务端仅以该版本做推送短路判断，**不提升注册门禁**（旧 worker 静默忽略事件）。

## Github 项目级凭据（2.22.0，Issue #566）

云容器内的 `/usr/local/bin/gh` 由 admin-api 迁移 024 安装为 wrapper：每次 `gh` 调用前按当前目录 git
origin 申请**该项目**的 installation token，并以 `GITHUB_TOKEN=<token>` 环境变量执行原生 gh。

- **`agent-gear github-token [--cwd <dir>]`**：`commands/github.ts` 注册；实现 `src/github/project-token.ts`。
  - 项目解析：`git rev-parse --show-toplevel` → `git remote get-url origin` → 归一为 `owner/repo`
    （支持 https/ssh/git/`git@host:owner/repo`/凭据 URL/`.git`/尾斜杠；仅 `github.com` 两段路径视为项目）。
  - 申请：`POST {ZAG_AGENT_API_ENDPOINT}/internal/cloud-hosts/{ZAG_CONTROLLER_ID}/github-credential`，
    Bearer `ZAG_HOST_KEY`，body `{repoFullName}`，10s 超时；响应必须回显同仓库（大小写不敏感）且
    token 单行、非空、无空白、≤4096。
  - **stdout 纪律（D5）**：成功时 stdout **只有一行 token**；失败只写 stderr 一行；全程**零 logger**
    （pino 同步写 fd 1 会污染 token 通道）。
  - 退出码：`0` 已输出 token；`3` 非 Github 项目（wrapper 静默）；`4` 项目未初始化/主机无绑定；
    `5` 账号无仓库权限；`6` 其它（env 缺失/平台不可达/超时/回显不符/非法响应）。
- **gh wrapper 旁路**：`gh-config.ts` 的内部调用（`gh auth login --with-token` / `gh auth setup-git`）
  显式注入 `ZAG_GH_WRAPPER_SKIP_TOKEN=1`，wrapper 见该变量直接 `exec` 原生 gh，避免自指递归。
- **`credential-manager.refreshNow(repoFullName?)`**：带参时 body `{repoFullName}` 并校验回显
  （不符 → `repo-mismatch` 且不写 gh 配置）；404 `PROJECT_NOT_BOUND` → `project-not-bound`；
  403 → `repo-not-authorized`（保留 1/2/4 分钟退避）。单飞按 `repoFullName.toLowerCase()` 键分流
  （空键 = 主项目口径，旧无 body 报文逐字不变）。
- **批次载荷**：`workload:run.githubRepoFullName`（仅 `githubAuth === true` 有意义）；supervisor
  接到 `beforeWorkloadBatch` 后透传，错误文案新增「该项目尚未在平台初始化」「当前账号无该项目权限」。
- 回归：`project-token.test.ts`（T-GPT1~3/T-GPTC1）、`commands/github.test.ts`、
  `credential-manager.test.ts`（T-CM-P1~6）、`gh-config.test.ts`（T-GHC-SKIP）、
  `workload-executor.test.ts`（T-WE-G5/G6）、`cloud-host/supervisor.test.ts`（T-SUP-G2b）。
