# Cloud Controller WebSocket Protocol v1

## 1. 概述

定义云端工作容器（K8s Job 内运行的 `agent-gear`）与 `cloud-controller` 之间的通信契约，并附录 `cloud-controller` 面向 `admin-api` 的内部管理 HTTP API。

本契约复用 [`agent-controller-websocket.md`](./agent-controller-websocket.md) v1 的事件面（`register`/`heartbeat`/`unregister`/`shutdown` 等），仅在与本地 controller 接入不同的地方作出差异说明。

### 1.1 角色

| 角色 | 说明 |
|------|------|
| Worker | 部署在 K8s Job 中的工作容器，内置 `agent-gear`（本项目 Agent 控制器），作为 Socket.IO 客户端回连 |
| cloud-controller | 部署在 K8s 集群内的统一管控服务，作为 Socket.IO 服务端（namespace `/worker`） |

### 1.2 传输层

- 协议：Socket.IO v4+
- 传输：WebSocket（强制，不使用 HTTP 长轮询）
- **engine 路径**：Socket.IO 引擎（engine.io）握手/升级的 HTTP 路径固定为引擎默认 **`/socket.io/`**（服务端 `src/services/socketio-gateway.ts` 导出 `ENGINE_PATH`，`index.ts` 显式传入）。**`/worker` 是 Socket.IO namespace，不是 URL 路径**；namespace 只存在于协议握手内，无法在入口层按 URL 路由。
- **入口层路由**：反向代理 / Ingress 必须放行 `/socket.io/`（Prefix），否则握手请求 `GET /socket.io/?EIO=4&transport=websocket` 会被入口层 404，导致工作容器无法回连。`/internal`、`/health` 不对外暴露。
- 命名空间：`/worker`（与本地 controller 连接的默认 namespace 隔离，互不影响）
- 客户端自动重连：指数退避（初始 1s，最大 60s），重连后重新携带同一 token 握手

### 1.3 与 `agent-controller-websocket.md` 的差异

| 差异点 | 说明 |
|--------|------|
| 连接地址 | `wss://<cloud-controller-host>/worker`——即 **namespace `/worker` 承载于 Socket.IO engine 默认路径 `/socket.io/`** 之上（实际握手/升级 HTTP 请求打到 `/socket.io/?EIO=4...`，入口层/Ingress 必须放行 `/socket.io/`，而非 `/worker`）；一次性 token 在 Socket.IO 握手阶段经 **`auth.token`** 承载（不放入 URL query，避免进入 ingress/中间层 access log） |
| 鉴权方式 | 由握手 `auth.token`（遗留部署兼容 `handshake.query.token`）中的一次性 token 完成，`register` payload 的 `key` 字段**被忽略**（服务端不读取、不校验） |
| namespace | 固定 `/worker` |
| 握手失败 | 服务端拒绝连接并返回 `connect_error`，错误消息 `INVALID_TOKEN`；同时记录来源 IP 与原因日志（可追溯） |
| token 生命周期 | token 随容器签发，容器进入终态（`exited`/`destroying`/`failed`）即作废；同一容器在存活期间允许重复握手（覆盖断线自动重连） |

---

## 2. 事件协议

事件名、payload 语义与 [`agent-controller-websocket.md`](./agent-controller-websocket.md) v1 一致，本节仅列出 cloud-controller 场景下的关键约定。

### 2.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Worker → Server | `register` | 连接建立后立即发送；`key` 字段被忽略，由握手 token 替代 |
| Server → Worker | `registered` | 注册成功 |
| Server → Worker | `error` | 注册失败（本场景主要使用 `VERSION_MISMATCH`；token 失败发生在握手阶段，见 §3.1） |
| Worker → Server | `heartbeat` | 每 30s 发送一次，维持在线状态 |
| Worker → Server | `unregister` | 容器主动注销（清理退出） |
| Server → Worker | `unregistered` | 注销成功确认 |
| Server → Worker | `workload:run` | 下发工作负载脚本批次（初始化 / 清理）；见 §2.9 |
| Worker → Server | `workload:result` | 回报单条脚本执行结果；见 §2.10 |
| Server → Worker | `agent-gear:upgrade` | 要求 worker 立即执行升级：worker 回执后优雅退出（退出码 0），由入口保活链路完成钉版安装并以新版本重启；见 §2.11 |
| Worker → Server | `agent-gear:upgrade:result` | worker 接受/拒绝升级的回执；见 §2.12 |
| Server → Worker | `shutdown` | cloud-controller 通知容器退出；容器清理并退出进程（有清理脚本时在 post 批次完成后发送，见 §2.8） |
| Server → Worker | `harness:models` | 运行期模型清单全量下发（见 §2.13；agent-gear ≥ 2.20.0） |
| Worker → Server | `harness:models:result` | 运行期模型清单应用结果回报（见 §2.14；带 `requestId`） |
| Server → Worker | `harness:specs` | 运行期 Harness 运行规格全量收敛（见 §2.15；agent-gear ≥ 2.30.0，替换语义） |
| Worker → Server | `harness:specs:result` | 运行期 Harness 规格应用结果回报（见 §2.16；带 `requestId`） |

### 2.2 `register`（Worker → Server）

连接建立后发送的第一个事件。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `hostname` | `string` | 是 | 容器主机名 |
| `version` | `string` | 是 | `agent-gear` semver 版本号：普通容器须为三段数字且 `>=2.2.0`、major 为 `2`；`purpose=harness` 按逐容器 `agentGearMinVersion`（内置 Harness 下限 `>=2.17.1`；含自定义 Harness 的云容器下限 `>=2.30.0`，见 §3.4） |
| `platform` | `string` | 否 | 容器平台标识（`linux`） |
| `key` | `string` | 否 | **兼容字段，服务端忽略**。容器鉴权由握手 token 完成（`agent-gear` 现有参数体系仍会发送该字段，不破坏既有握手） |
| `homeDir` | `string` | 否 | 容器内 `os.homedir()`，服务端忽略 |

**服务端行为：**

1. 从握手阶段已鉴权的 socket 上取得 `containerId`（见 §3.1），不读取 `key`。
2. 读取容器 `purpose`，校验 `version` 完整版本：普通容器 `>=2.2.0`；`purpose=harness` 按逐容器 `agentGearMinVersion`（内置 Harness 下限 `>=2.17.1`，含自定义 Harness 的云容器下限 `>=2.30.0`）；major 均须为 `2`（见 §3.4）；缺失、非法、低于最低版本或 major 不符时返回 `error`（`VERSION_MISMATCH`，载荷含当前/最低版本元数据）并断开。
3. 查询是否存在待执行初始化脚本（`hasInitScripts`），据此计算 `initializing`。
4. 将 socket 绑定到 `containerId`；无初始化脚本时容器状态置 `online` 并写入 `connectedAt`。
5. 回复 `registered`（含可选 `initializing`）。

### 2.3 `registered`（Server → Worker）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `controllerId` | `string` | 是 | cloud-controller 为本次连接返回的标识（取 `containerId`） |
| `initializing` | `boolean` | 否 | 是否存在待执行的初始化脚本；`true` 时客户端等待首个 `workload:run` 批次完成后才建立标准连接。缺省/false 立即连接（向后兼容） |

**客户端行为：** 收到后开始每 30s 发送 `heartbeat`；云容器模式下按 `initializing` 决定是否等待初始化完成（见 `agent-controller-websocket.md` §4.3）。

### 2.4 `error`（Server → Worker）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `code` | `ErrorCode` | 是 | 错误码 |
| `message` | `string` | 是 | 错误描述 |
| `currentVersion` | `string` | 否 | 客户端上报的 `version` 原始值；缺失/非法时为原始值或 `unknown`，不含凭据（仅 `VERSION_MISMATCH`） |
| `minimumVersion` | `string` | 否 | 服务端最低兼容版本（本期 `2.2.0`，仅 `VERSION_MISMATCH`） |
| `supportedMajor` | `number` | 否 | 服务端支持的 major（本期 `2`，仅 `VERSION_MISMATCH`） |

**`VERSION_MISMATCH` 示例：**

```json
{
  "code": "VERSION_MISMATCH",
  "message": "agent-gear 版本不兼容，当前版本 2.1.0，最低版本 2.2.0（supported major: 2）",
  "currentVersion": "2.1.0",
  "minimumVersion": "2.2.0",
  "supportedMajor": 2
}
```

> 旧客户端忽略新增字段，按既有路径打印错误并退出；worker 入口只依赖稳定错误码 `VERSION_MISMATCH` 触发一次自动升级（不解析本地化 `message`）。

**ErrorCode（本场景）：**

| 值 | 含义 |
|----|------|
| `VERSION_MISMATCH` | `agent-gear` 版本不在兼容范围（低于最低版本或 major 不符，含版本缺失/格式非法）；客户端输出升级指引后退出 |
| `INVALID_PAYLOAD` | `register` payload 缺少必填字段（如 `hostname`） |
| `INVALID_TOKEN` | 握手 token 校验失败（仅在 `connect_error` 中返回，不会进入 `register` 阶段） |
| `RATE_LIMITED` | 握手频率超限（按一次性 token 的 `containerId` 前缀滑动窗口限速，无 token 时回退来源 IP；另有更高上限的 per-IP 兜底桶，仅在 `connect_error` 中返回） |

> `INVALID_KEY` / `KEY_ALREADY_ONLINE` / `SESSION_REPLACED` 为本地 controller 场景错误码，本契约不使用。

### 2.5 `heartbeat`（Worker → Server）

**Payload：** 空对象 `{}`

**服务端行为：** 刷新该容器的在线心跳计时；连续 3 次（约 90s）未收到判定离线，状态退回 `connecting`（等待重连），不主动删除 Job。

### 2.6 `unregister`（Worker → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `reason` | `string` | 是 | 注销原因（`user_detach` / `process_exit`） |

**服务端行为：** 回复 `unregistered`；容器自身清理后退出。

### 2.7 `unregistered`（Server → Worker）

**Payload：** 空对象 `{}`

**客户端行为：** 容器清理本地状态并**以退出码 `42` 退出进程**（服务端终止语义，入口不保活重启；判定口径见 `agent-controller-websocket.md` §3.7）。

### 2.8 `shutdown`（Server → Worker）

cloud-controller 在强制销毁流程中通知容器退出。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `reason` | `string` | 是 | 退出原因（如 `强制销毁`） |
| `graceMs` | `number` | 否 | 客户端退出前可用的宽限时间（仅追加提示，缺省行为与现状一致） |

**客户端行为：** 停止心跳、清理并退出进程。按 reason 分类退出码：服务端终止（非失败类 `shutdown` / `unregistered` / `INVALID_TOKEN`）→ **`42`**（入口不保活重启）；失败类（`version_mismatch:*` / `error:*` 且非 `INVALID_TOKEN` / 必须工作负载初始化失败）→ **`1`**；信号退出 → **`0`**（入口保活重启）。完整约定见 `agent-controller-websocket.md` §3.7。服务端发送后宽限 10s 等待断开，随后删除 K8s Job。

**发送时序（工作负载清理脚本）：** 若容器挂载了带 `postScript` 的工作负载，cloud-controller 在销毁流程中**先**通过 `workload:run { phase: "post" }` 下发清理脚本批次并等待全部结果（或 post 预算耗尽），**再**发送 `shutdown`。无 post 脚本时，`shutdown` 的发送时机与载荷与现状完全一致（向后兼容）。

---

### 2.9 `workload:run`（Server → Worker）

cloud-controller 下发一组工作负载脚本，由容器按 `items` 顺序依次执行。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `phase` | `"init" \| "post"` | 是 | `init`：容器回连注册后下发的初始化批次；`post`：销毁流程中下发的清理批次 |
| `items` | `WorkloadItem[]` | 是 | 按执行顺序排列的脚本条目；`init`/`post` 各自最多 10 条 |
| `items[].logId` | `string` | 是 | 服务端预创建的执行记录 ID，回报 `workload:result` 时回填 |
| `items[].workloadId` | `string` | 是 | 工作负载 ID（便于排查/扩展） |
| `items[].workloadName` | `string` | 是 | 工作负载名称（仅用于日志/展示） |
| `items[].script` | `string` | 是 | 待执行的脚本内容（可能为空字符串，表示该条为已删除工作负载的占位记录） |
| `items[].params` | `object` | 是 | 本次执行参数，键为参数标识；值类型见下方「参数注入约定」（缺省为 `{}`） |
| `items[].required` | `boolean` | 否 | 该项是否为本次初始化的「必须」项；缺省 `false`（兼容旧服务端/旧服务端配置） |
| `items[].timeoutMs` | `number` | 是 | 单条脚本超时（init 默认 `WORKLOAD_INIT_TIMEOUT_MS=300000`） |
| `budgetMs` | `number` | 否 | `post` 批次共享总预算（默认 `WORKLOAD_POST_BUDGET_MS=90000`）；`init` 不携带 |
| `env` | `object` | 否 | 容器级环境变量（仅 `purpose=harness` 下发）；见下方「云容器初始化 env」 |
| `githubAuth` | `boolean` | 否 | `true` 时客户端必须在执行本批第一条脚本前完成 gh 凭据申请与写入；缺省/false 行为不变 |
| `githubRepoFullName` | `string` | 否 | 本批针对的仓库 `owner/repo`；仅在 `githubAuth=true` 时有意义。提供时客户端按该项目预取凭据（项目级 token），缺省保持主项目语义 |

> 示例（项目级凭据批次）：`{ "phase": "init", "githubAuth": true, "githubRepoFullName": "owner/repo", "items": [...] }`。
> 旧服务端不下发 `githubRepoFullName` → 客户端走主项目语义（向后兼容）。

**云容器初始化 env（仅 `purpose=harness`）：**

```jsonc
{
  "ZAG_HARNESS_TYPES": "opencode",
  "ZAG_CONTAINER_ID": "<containerId>",
  "ZAG_HOST_ID": "<cloudHostId>",
  "ZAG_HOST_NAME": "<用户命名>",
  "ZAG_HOST_ENDPOINT": "wss://<controller-api>",
  "ZAG_HOST_KEY": "zag_k_1_…",
  "ZAG_DEFAULT_WORKSPACE": "/home/worker/workspace",
  "ZAG_USER_TYPE": "front_user",
  "ZAG_USER_ID": "<前台用户 ID>",
  "ZAG_MODEL_API_KEY": "zag_sk_…",
  "ZAG_MODEL_BASE_URL": "http://admin-api:8002/v1",
  "ZAG_MODEL_IDS": "[\"model-a\",\"model-b\"]",
  "ZAG_MODEL_CONTEXT_LENGTHS": "{\"model-a\":128000}"
}
```

- `env` 仅随下发报文存在；worker 内存持有，`ZAG_MODEL_API_KEY`/`ZAG_HOST_KEY`/`ZAG_CONTROLLER_KEY` 在日志与错误消息中脱敏为 `***`。
- `ZAG_MODEL_CONTEXT_LENGTHS`（可选）：`模型 ID → 最长上下文（token，正整数）` 的 JSON object 字符串；仅当 harness secrets 携带 `modelContextLengths` 时下发，未配置上下文长度的模型不出现在其中；旧 worker 忽略该变量不受影响。
- `item.params` 的 `WORKLOAD_PARAM_*` 与容器 `env` 同名时，以 item 参数优先。
- 普通容器不携带 `env`，行为不变。

**必须失败语义（`required`，本期新增）：**

- `required=true` 仅取自**显式选择**的条目；隐式依赖永远为 `false`。等价地，`post` 批次的 `required` 固定为 `false`（清理阶段不参与必须判定）。
- **裁决权在服务端**：`required` 项的失败判定与容器注销由 cloud-controller 独占。worker 只做省时短路（`phase=init` 且 `item.required === true` 且本条结果为 `failed`/`timeout` 时，上报后不再启动后续条目）；旧 worker 忽略该字段不影响正确性。
- **服务端裁决**：`init` 记录 `required=true` 且结果为 `failed`/`timeout`（含看门狗判定、执行前被删除的 `failed` 占位）时，服务端**不推进**后续初始化，并把该容器剩余非终态 `init` 记录标 `timeout` 并追加中断说明，随后复用既有销毁链路**强制注销**容器（先 CAS `destroying` 使一次性 token 失效 → 清理批次 → `shutdown` → 删除 Job → `exited`）；**不重试、不退避**。`exitReason` 记为 `必须工作负载「<workloadName>」初始化失败`。
- 容器一旦被注销不会因迟到的 `workload:result` 回到 `online`（终态幂等忽略 + `finishInit` 对非 `initializing` 直接返回）。
- **注销失败兜底**：服务端在判定必须失败时即持久化 `mustFailure` 标记（容器收口路径据此拒绝置 `online`/`connecting`）；若强制注销调用失败（瞬时故障），容器会被置为终态 `failed`（保留必须失败 `exitReason`，残留 Job 由巡检回收），或由看门狗重试注销——决不把残缺容器置为可用。
- `.NET` 等预制脚本不含 `required`：未标记的失败行为与现状一致（容器仍可上线）。

**参数注入约定：** worker 对每个 item 以 `process.env` 为基础注入参数环境变量后执行 `bash -c <script>`：

| 环境变量 | 值 |
|---------|----|
| `WORKLOAD_PARAMS` | 完整参数 JSON 字符串（如 `{"version":"22","package_manager":["pnpm"]}`；无参数为 `{}`） |
| `WORKLOAD_PARAM_<KEY_UPPER>` | 单个参数值：字符串原样；布尔为 `"true"`/`"false"`；多选为 JSON 数组字符串（如 `["pnpm"]`） |

- 其中 `KEY_UPPER = key.toUpperCase()`；参数 env 仅对当前 item 生效，不污染后续脚本；
- 不修改脚本文本、不做字符串替换（避免注入）；参数不得改变执行边界、超时与权限；
- `params` 缺省为 `{}` 时行为与旧版一致（仅注入 `WORKLOAD_PARAMS={}`）。

**服务端行为：** 在 emit 之前已于 `cloudworkloadlogs` 批量创建记录（首条 `running`、其余 `pending`，并写入当时脚本快照）；`init` 批次下发同时将容器 CAS 置 `initializing` 并写 `currentWorkloadName`。

**客户端行为：**
- 按 `items` 顺序**串行**执行，每执行完一条立即 emit 一条 `workload:result`；
- 执行方式 `bash -c <script>`（stdout/stderr 合并捕获）；
- 单条超过 `timeoutMs` 时终止整个进程组并回报 `timeout`；
- `post` 批次共享 `budgetMs`：剩余预算耗尽时后续条目直接回报 `timeout`（不启动进程）；
- 单条输出按尾部 ≤ 256 KiB 截断后回报；
- 失败的脚本（非零退出）回报 `failed` 并继续后续条目，不中断批次；**例外**：`phase=init` 且该条 `required === true` 时，回报 `failed`/`timeout` 后不再启动后续条目（服务端仍会中断剩余记录并注销容器）。
- 收到 `post` 批次时若仍有 `init` 子进程在运行，先终止该进程组再执行 `post`；
- 执行期间心跳照常发送；
- **旧版 worker**：不认识 `workload:run` 时直接忽略（无回报），由服务端看门狗兜底将记录标 `timeout`。

**重连重放：** worker 将未被服务端确认的结果保存在内存（上限 50 条），在 Socket 重新 `connect` 后重新 emit；服务端对已进入终态的记录按幂等忽略。

### 2.10 `workload:result`（Worker → Server）

容器回报单条脚本的执行结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `logId` | `string` | 是 | 对应 `workload:run` 中 `items[].logId` |
| `status` | `"success" \| "failed" \| "timeout"` | 是 | 执行结果 |
| `exitCode` | `number` | 否 | 进程退出码（`timeout` 时可为 `null`） |
| `log` | `string` | 是 | 合并捕获的 stdout+stderr（尾部 ≤ 256 KiB） |
| `startedAt` | `string` | 是 | 客户端记录的开始时间（ISO；仅并入日志文本，服务端时间戳为准） |
| `finishedAt` | `string` | 是 | 客户端记录的结束时间 |

**服务端行为：**
1. 校验 `logId` 属于该 socket 绑定的容器（防串号），否则拒绝并告警；
2. 记录已进入终态则忽略（幂等）；
3. 更新该记录（`status`/`exitCode`/`log`/`finishedAt`），并将下一条 `pending` 置 `running`、更新容器 `currentWorkloadName`；
4. `init` 批次全部终态后：若容器仍有活跃 socket → CAS 置 `online` 并清空 `currentWorkloadName`；否则置 `connecting`。

### 2.11 `agent-gear:upgrade`（Server → Worker）

cloud-controller 要求 worker 立即升级 agent-gear。**worker 不执行安装**：回执后优雅退出（退出码 0），由入口保活链路完成「钉版安装 → 以新版本重启」（安装通道唯一，见 `docs/engineering/proposals/20261117-feat-cloud-agent-gear-upgrade-optimization.md` D2）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `targetVersion` | `string` | 否 | 目标版本（观测/日志用；安装始终解析 registry 最新版，不强制等于该值） |

**客户端行为（agent-gear ≥2.20.0）：**

1. 校验通过即 `emit('agent-gear:upgrade:result', { accepted: true, currentVersion })`；
2. 随后执行既有优雅退出路径（关闭双连接、停止心跳），以**退出码 0** 结束进程；
3. 入口保活按「非 42 退出」退避 → 钉版自更新 → 以新版本重启并重新 `register`。

正在退出中/连接已关闭时回执 `{ accepted: false, reason: 'shutting_down' }`，不重复停机。旧 worker（<2.20.0）无该事件监听，静默忽略（服务端在事件下发前已做版本门禁，见 §3.4）。

### 2.12 `agent-gear:upgrade:result`（Worker → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `accepted` | `boolean` | 是 | 是否接受升级 |
| `currentVersion` | `string` | 否 | worker 当前版本（日志用） |
| `reason` | `string` | 否 | 拒绝原因（`shutting_down` 等） |

**服务端行为：** `POST /internal/containers/:id/upgrade-agent-gear`（附录 A.2.14）emit `agent-gear:upgrade` 后等待本回执（10s 超时）：`accepted:true` → 200；`accepted:false`/超时 → `409 UPGRADE_NOT_ACCEPTED`。

---

### 2.13 `harness:models`（Server → Worker）

运行期把最新模型清单（`ModelProvision`）**全量替换**下发到运行中的云容器，由 agent-gear 重写
opencode / dsh 的模型配置文件。仅对 `/worker` 连接（`purpose=harness`）下发。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 服务端生成的请求 ID（1~128 字符），回报时必须原样带回 |
| `provision` | `ModelProvision` | 是 | 模型清单（见下），**全量替换**语义：本次未出现的 vendor/模型即视为删除 |
| `minimal` | `boolean` | 否 | 精简模式（缺省 `false`）。由 agent-api 按平台灰度开关 + 该主机活跃会话接入方式判定后经 cloud-controller 透传；`true` 时 worker 仅维护 opencode 的 `zag` 回退基线，保留其余 vendor 配置与状态文件，并跳过 dsh 重写。旧服务端/缺省视为全量，worker 不得再用主机环境变量自行推断 |

`ModelProvision` 结构：

```jsonc
{
  "providers": [
    {
      "vendorId": "zag",
      "displayName": "Agent Gear",
      "models": [{ "id": "kimi-k2", "contextLength": 262144 }]
    },
    {
      "vendorId": "65f0a1b2c3d4e5f60718293a",
      "displayName": "我的 OpenAI",
      "models": [{ "id": "gpt-5.1" }]
    }
  ]
}
```

- `providers` 恒含且仅含一个 `zag` 组（可为空 `models: []`），且恒首位；`zag` 的 `displayName` 固定 `Agent Gear`；
- 用户组 `vendorId = providerId`（字符串），`displayName = 供应商名称`；组内模型 `id` 为模型名，`contextLength` 仅正整数携带；
- 载荷**不含** baseURL / apiKey / 任何凭据（凭据仍由进程 env `ZAG_MODEL_BASE_URL` / `ZAG_MODEL_API_KEY` 提供）。

**服务端行为：**

1. 先更新 `SecretStore` 与 `cloudcontainersecrets`（`modelProviders` + 旧字段 `modelIds` / `modelContextLengths` 投影），**再** emit；
   离线/版本不支持等 `delivered:false` 场景同样先持久化（仅终态 409 不写），保证下次任意变更或补装 harness 的 init 脚本拿到最新载荷；
2. worker 版本可得且 `< 2.20.0` → 不 emit，直接以 `delivered:false / worker_unsupported` 收敛（**持久化已完成**）；
3. 等待 `harness:models:result`，超时 **10s** → `delivered:false / ack_timeout`；
4. 容器离线 / 断连 → `delivered:false / offline`；worker 回报失败 → `delivered:false / worker_error`。

**Worker 行为（agent-gear ≥ 2.20.0）：**

- 解析 `provision` → 重写 opencode（`providers.<vendorId>`，`name = displayName`，`models.<id>.limit.context`）与
  dsh（`providers.<vendorId>.displayName`）配置；`zag` 组恒写；按状态文件差集清理「上次有本次无」的 vendor；
- `minimal=true` 时仅重写 opencode 的 `zag` 组：不删除其他 vendor、不覆盖 vendor 状态文件、跳过 dsh（避免整体替换误删用户 Provider）；
- 只重写文件，**不**重新执行 harness CLI 硬校验；
- 非法 payload 也回报 `success:false`，避免服务端空等；错误文本脱敏（不含凭据原值）；
- **旧 worker（< 2.20.0）静默忽略**未知事件 → 服务端按 ack 超时收敛，配置保持创建快照（不视为失败）。

### 2.14 `harness:models:result`（Worker → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应 `harness:models.requestId` |
| `success` | `boolean` | 是 | 是否全部类型应用成功 |
| `appliedTypes` | `string[]` | 是 | 实际重写成功的 harness 类型（如 `["opencode","deepseek_harness"]`；无 harness 时为空数组） |
| `error` | `string` | 否 | 失败原因（已脱敏） |

**服务端行为：** 仅接受与 pending 请求 `requestId` 及同一 `containerId` 匹配的结果；未知 `requestId` / 其他容器响应忽略并告警；
同一容器并发新请求会以 `worker_error` 收敛旧请求再发出新请求；断连/重连/关停时以 `offline` / `worker_error` 收敛 pending。

### 2.15 `harness:specs`（Server → Worker）

运行期 Harness 运行规格**全量替换**下发（权威通道）。仅当 worker 版本 ≥ `MIN_HARNESS_SPECS_WORKER_VERSION = '2.30.0'`
（版本不可得视为支持）时 emit；否则短路，不白等 ack。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求关联 ID（与 `harness:models` 同构） |
| `harnessTypes` | `string[]` | 是 | 全量 harness key 集合（替换语义） |
| `specs` | `object[]` | 是 | 运行期最小规格；元素 `{ key, displayName, protocolMode, command, args, probeCommand, tuiAttachCommand, ptyCliCommand, hookEnvName }`（`protocolMode: 'ACP' \| 'PTY_CLI'` 缺省 `'ACP'`；`tuiAttachCommand: string[]` 缺省 `[]`；`ptyCliCommand: string[]` 缺省 `[]`；`hookEnvName: string \| null` 缺省 `null`；`protocolMode=PTY_CLI` 时 `command/args` 可为空串/`[]`，进入 agent-gear 动态注册表前按 PTY_CLI 规则校验） |

**触发点（全量替换、幂等，不增量）：**

1. worker `register` 成功后：按 `cloudcontainers.harnessTypes` 合并 `cloudworkloads`（`protocolMode` / `acpCommand` / `acpArgs` / `probeCommand` / `ptyCliCommand` / `hookEnvName` / `displayName`）与 `harnessconfigs`（`tuiAttachCommand`）只读镜像实时装配并 emit（解决重启丢规格）；
2. 运行期补装 Harness（`workload:result` success 回执、`appendInstalledWorkload` 完成 `$addToSet` 之后）：同一装配函数立刻 emit（解决补装断链，无需重建容器）；
3. Harness 定义/配置变更：`POST /internal/harness-specs/refresh`（见 A.2.16）对已安装该 key 的 online 容器逐个 emit。

**约束：**

- 装配失败（镜像缺失/字段非法）→ 跳过该 key 并 `warn`，不阻断 register 与其他 key；`specs` 元素与 `harnessTypes` 一一对应（缺失定义时不下发空规格，避免动态注册表被误清空）；
- 等待 `harness:specs:result` ack ≤10s；超时/失败仅告警，不阻断 register 与安装回执，下次 register/补装/刷新自然收敛；
- `ZAG_HARNESS_SPECS` env 仅为创建期引导快照，**其元素 schema 与 `specs[]` 完全一致**（`protocolMode` / `tuiAttachCommand` / `ptyCliCommand` / `hookEnvName`，缺省 `ACP`/`[]`/`[]`/`null`）；worker 以运行期事件为准；引导快照解析遇非法项整体回退 `[]` 不阻断启动；
- 单条 `probeCommand` 在 worker 侧执行超时 **5000ms**，所有探测并行，不阻塞其他项；`PTY_CLI` 未配置 `probeCommand` 时由 worker 纯 Node 无 shell（不拼 `command -v`）解析 `ptyCliCommand[0]`。

### 2.16 `harness:specs:result`（Worker → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应 `harness:specs.requestId` |
| `applied` | `boolean` | 是 | 是否成功原子替换动态注册表（**保持 `applied:boolean`，不得改为 `success`**；cloud-controller 严格校验 `typeof record.applied === 'boolean'`） |
| `count` | `number` | 是 | 应用后的规格条数（合法项数，可 `0`） |
| `skipped` | `Array<{ key: string, reason: string }>` | 否 | 逐项容错跳过摘要（单项非法/未知 `protocolMode` 跳过该项，其余合法项仍原子替换；顶层非法整包 `applied:false`） |
| `error` | `string` | 否 | 失败原因（已脱敏） |

**服务端行为：** 仅接受与 pending 请求 `requestId` 及同一 `containerId` 匹配的结果；同一容器新请求先收敛旧请求；断连/重连/关停时收敛 pending。`applied === true` 时保持当前行为并回调 agent-api 失效能力缓存（见 A.2.16 / A.2.17）；`applied === false` 记录 `harness_specs_worker_error` 告警且不回调。

---

## 3. 连接生命周期

```
Worker                              cloud-controller
  │                                      │
  │──Socket.IO connect /worker (auth.token=x)──│
  │                                      ├──校验握手 token（containerId + bcrypt secret）
  │                                      ├──失败 → connect_error(INVALID_TOKEN) + 日志
  │                                      │
  │──emit("register")───────────────────│  （key 字段被忽略）
  │                                      ├──校验 version（>=2.2.0 且 major=2）
  │                                      ├──无 init 脚本 → 绑定 containerId → 状态 online + connectedAt
  │                                      ├──有 init 脚本 → 建执行记录 + 状态 initializing + currentWorkloadName
  │  ←──emit("registered")──────────────│
  │  ←──emit("workload:run"{phase:init})│
  │  ──emit("workload:result")──────────→│  逐条执行并回报
  │                                      ├──推进下一条 / 全部结束 → online（或掉线 → connecting）
  │  ──emit("heartbeat")──────────────→ │  每 30s（连续 3 次丢失判离线 → connecting）
  │                                      │
  │  ──emit("unregister")─────────────→ │  容器主动清理退出
  │  ←──emit("unregistered")───────────│
  │                                      │
  │  ←──emit("workload:run"{phase:post})│  强制销毁（有 post 脚本）：先下发清理批次
  │  ──emit("workload:result")──────────→│  逐条执行并回报（共享 budgetMs）
  │  ←──emit("shutdown")───────────────│  post 完成/预算耗尽后：容器退出 → 服务端删除 Job
```

> **必须项失败分支（本期新增）：** 上述 `init` 批次中，若某条 `required=true` 且结果为 `failed`/`timeout`（含执行前被删除的占位失败、看门狗判定超时），服务端**不推进**剩余 `init`（把剩余非终态记录标 `timeout`），改为走既有销毁链路强制注销容器：CAS `destroying`（token 立即失效）→ 有 post 脚本则下发 `post` 批次 → `shutdown` → 删除 Job → `exited`，`exitReason` 记为 `必须工作负载「<workloadName>」初始化失败`。

### 3.1 握手鉴权

- 传输路径：握手/升级请求走 engine 默认路径 **`/socket.io/`**（`ENGINE_PATH`），namespace `/worker`；入口层须放行 `/socket.io/`。鉴权发生在 Socket.IO 握手 middleware，token 经 `auth.token` 携带。
- token 格式：`<containerId>.<secret>`，`secret` 为随机字节（base64url）。
- 服务端 middleware 从 `handshake.auth.token` 读取 token（兼容遗留 `handshake.query.token`）：
  1. 按 `<containerId>` 定位 `cloudcontainers` 文档（**不做全表扫描**）；
  2. `bcrypt.compare(secret, tokenHash)` 比对；
  3. 文档不存在、`tokenHash` 为空、或容器已处于终态（`exited`/`destroying`/`failed`）→ 拒绝；
  4. 校验失败：`socket.emit('connect_error', 'INVALID_TOKEN')`，记录来源 IP 与原因日志后断开。
- 握手前先按一次性 token 的 `containerId` 前缀（`token` 中首个 `.` 之前的部分，**不运行 bcrypt**）做滑动窗口限速；无 token 时回退来源 IP。另保留一个更高上限的 per-IP 兜底桶，避免 worker 经共享 Ingress IP 回连时被全局限流（缓解 bcrypt CPU 消耗型攻击的同时不误伤批量重连）。
- 校验通过：将 `containerId` 写入 `socket.data`，供后续 `register`/`heartbeat`/`disconnect` 使用。

### 3.2 心跳超时检测

- 容器每 30s 发送 `heartbeat`。
- 服务端计时：连续 3 次（>60s + 缓冲）未收到心跳 → 判定离线，状态退回 `connecting`。
- 离线不自动删除 Job；管理员可通过强制销毁清理（见 PRD 3.5）。
- **`initializing` 例外**：初始化脚本执行期间不受回连超时巡检影响（避免长脚本被误判失败），由工作负载看门狗按「单条超时 + 容差」收口；状态停留在 `initializing` 时也不因心跳缺口直接退回 `connecting`（结果由看门狗推进）。

### 3.3 重连

- 容器断线后按指数退避自动重连，使用注入的同一 token 重新握手。
- 同一容器在存活期间允许重复握手；`register` 成功后状态重新置 `online`。
- **工作流只初始化一次**：起始 `init` 批次一旦收口（首次进入 `online`，落库 `initCompletedAt`），
  后续断线重连（`online` → `connecting` → 再次 `register`）不再下发 `workload:run{phase:"init"}`，
  `registered.initializing` 固定为 `false`。`initializing` 期间掉线保持原状态，由看门狗收口，同样不重放批次。
  历史容器（无 `initCompletedAt`）以 `connectedAt` 非空的 `connecting` 状态识别为已初始化，升级后不会重跑。

### 3.4 版本兼容

- 服务端在 `register` 阶段校验完整 `version`（parse → major → 最低版本）：
  1. **形态**：严格三段数字 `^\d+\.\d+\.\d+$`，每段 1~9 位且无前导零；缺失、前后空白、`v` 前缀、缺段/多段、prerelease/build 后缀、非字符串或超长（> 64 字符）均视为不兼容。
  2. **major**：须等于当前支持的 major（本期 `2`）。
  3. **最低版本**：完整版本须 `>=2.2.0`（按数字段比较，`2.10.0 > 2.2.0`）。
- 最低版本与 supported major 是与服务端协议能力绑定的代码常量（`MIN_WORKER_VERSION = '2.2.0'`、`MIN_HARNESS_WORKER_VERSION = '2.17.1'`、`SUPPORTED_MAJOR = 2`），不通过环境变量配置。
- **升级事件最低版本**：`MIN_UPGRADE_WORKER_VERSION = '2.20.0'`（代码常量，不通过环境变量配置）；仅用于 `agent-gear:upgrade` 升级事件门禁（A.2.14），不影响 `register` 既有门禁。
- **按 purpose 分流**：`purpose=harness` 使用 `MIN_HARNESS_WORKER_VERSION=2.17.1`（worker 用户 + 保活退出码 42、Worktree 级提交人写入等能力随基线提升），普通容器（idle 等）维持 `MIN_WORKER_VERSION=2.2.0`，不上调全局门禁。
- **按 `harnessTypes` 细分的最低版本**：`agentGearMinVersion` 落库值 =
  `max(请求值, MIN_HARNESS_WORKER_VERSION, 按 harnessTypes 取最大)`；内置 key 按
  `MIN_HARNESS_VERSION_BY_TYPE = { kimi_code: '2.8.0', deepseek_harness: '2.17.1' }`
  取最大后仍以 2.17.1 为底；**自定义 harness key 一律以
  `MIN_HARNESS_SPECS_WORKER_VERSION = '2.30.0'` 为最低版本**（动态规格能力版本）。
- **支持类型口径**：删除静态白名单 `SUPPORTED_HARNESS_TYPES`。`harnessTypes` 改为
  `harnessKey` 集合：格式校验 `^[a-z][a-z0-9_-]{0,31}$` + 与 `harnessSpecs` 集合一致 +
  读取 `cloudworkloads` 只读镜像确认对应 `workloadKind='harness'` 行存在（镜像缺失/不可达时
  降级为仅格式校验并 `warn`）。非法返回 `400 INVALID_HARNESS`，不创建 Job。
- **运行规格**：`harness:specs` 是运行期规格权威通道（register 后 / 运行期补装后 / 定义变更刷新后
  全量替换）；`ZAG_HARNESS_SPECS` env 只是创建期引导快照。推送短路常量
  `MIN_HARNESS_SPECS_WORKER_VERSION = '2.30.0'`（版本不可得视为支持，不短路；仅用于是否 emit）。
- 预置工作负载映射：内置 key `opencode` / `kimi_code` / `deepseek_harness` 由迁移 026 补齐
  `harnessKey` / `acpCommand` / `acpArgs` / `probeCommand`，读取路径与自定义 Harness 完全同构；
  `ZAG_HARNESS_TYPES` 仍按 harness key 逗号拼接。
- 任一条件不满足返回 `VERSION_MISMATCH`（§2.4，含 `currentVersion`/`minimumVersion`/`supportedMajor`）并 `disconnect(true)`。
- **拒绝副作用约束**：版本校验必须位于所有注册副作用之前——不设置 `socket.data.registered`，不调用心跳计时、初始化脚本查询/下发、`online`/`initializing` 状态迁移，不写入 `connectedAt`，不下发 `workload:run`。因此被拒绝的容器销毁时按「从未完成兼容注册」处理：不发送 shutdown、不等待宽限，直接删除 Job。
- 兼容 worker（`>=2.2.0` 且 major 为 `2`）的注册、心跳、工作负载、重连与销毁协议不变。
- **运行期模型下发能力自 agent-gear 2.20.0**：`harness:models` / `harness:models:result` 事件与 A.2.15 端点的
  推送短路常量 `MIN_HARNESS_MODELS_WORKER_VERSION = '2.20.0'` 仅用于「是否值得 emit」判断，**不提升**注册门禁；
  旧版本 worker 静默忽略未知事件，服务端按 `delivered:false / ack_timeout` 收敛，模型配置保持创建期快照。

---

## 附录 A：内部管理 HTTP API（admin-api ↔ cloud-controller）

cloud-controller 暴露仅供集群内 `admin-api` 调用的内部 REST 接口（不对外）。Socket.IO 与 REST 复用同一 HTTP server。

### A.1 鉴权

所有内部接口需携带请求头：

```
Authorization: Bearer <INTERNAL_API_TOKEN>
```

`INTERNAL_API_TOKEN` 由环境变量配置，`admin-api` 与 `cloud-controller` 共享。缺失或错误返回 `401 Unauthorized`。

### A.2 接口

#### A.2.1 容器列表

```
GET /internal/containers
GET /internal/containers?hostId=<cloudHostId>
GET /internal/containers?userId=<userId>
```

**响应 200：** `CloudContainer[]`（JSON 字段见 A.3，含 K8s 实时状态合并）。`hostId`/`userId` 可选过滤；无参数保持全量（admin 兼容）。

#### A.2.2 启动容器

```
POST /internal/containers
Content-Type: application/json

{
  "purpose": "idle",
  "billingAccountId": "<billingAccountId>",
  "workloadIds": ["<objectId>", "..."],
  "workloadPlan": [
    { "workloadId": "<objectId>", "params": { "version": "22" }, "implicit": false, "required": true },
    { "workloadId": "<objectId>", "params": {}, "implicit": true, "required": false }
  ]
}
```

- `billingAccountId` 可选（费用中心）：非空时容器参与计费，`markOnline` 首次就绪写入 `billingStartedAt` 并经 outbox 投递 `container.ready`；为空表示不计费（存量/未接入计费调用方），不投递计费事件。
- `image` 可选（多基础镜像支持）：本次容器使用的 OCI 镜像地址（trim 后 1..512 字符、不含空白与控制字符；缺省回落控制面 `WORKER_IMAGE`；非法返回 `400 INVALID_BODY`）。
- `containerKey` 可选（留档字段）：本次容器所属基础镜像标识（如 `ubuntu-container` / `nixos-container`；缺省 `null`）。
- 云容器（`purpose=harness`）额外字段：

```jsonc
{
  "purpose": "harness",
  "hostId": "<cloudHostId>",
  "refId": "<controllerKeyId>",
  "userId": "<前台用户 ID>",
  "tenantId": "<前台用户所属租户 ID>",
  "workspaceId": "<前台用户当前租户工作区 ID>",
  "hostName": "<用户命名>",
  "harnessTypes": ["opencode", "deepseek_harness"],
  "harnessSpecs": [
    {
      "key": "opencode",
      "displayName": "OpenCode",
      "command": "opencode",
      "args": ["acp"],
      "probeCommand": "opencode -v"
    },
    {
      "key": "deepseek_harness",
      "displayName": "DeepSeek Harness",
      "command": "dsh",
      "args": ["--profile", "acp"],
      "probeCommand": "dsh --version"
    }
  ],
  "containerApiKeyId": "<运行专用模型 Key ID>",
  "expiresAt": "2026-10-21T00:00:00.000Z",
  "agentGearMinVersion": "2.17.1",
  "secrets": {
    "hostEndpoint": "wss://<controller-api>",
    "hostKey": "zag_k_1_…",
    "modelApiKey": "zag_sk_…",
    "modelBaseUrl": "http://admin-api:8002/v1",
    "modelIds": "[\"model-a\"]",
    "modelContextLengths": "{\"model-a\":128000}",
    "defaultWorkspace": "/home/worker/workspace"
  },
  "workloadPlan": [{ "workloadId": "<objectId>", "params": {}, "implicit": false, "required": true }],
  "storage": {
    "id": "<cloudStorageId>",
    "pvcName": "zag-storage-<storageId>",
    "sizeGi": 20,
    "workspaceId": "<tenantWorkspaceId>",
    "storageClass": "ceph-rbd",
    "restore": { "archivePath": "/archive/<workspaceId>/<storageId>/<fileName>" }
  },
  "spec": {
    "id": "<specId>",
    "name": "8C 16G 20G",
    "cpu": 8,
    "memoryGi": 16,
    "ephemeralStorageGi": 20
  }
}
```

- `spec`（harness，可选）：容器规格快照，落库到 `cloudcontainers.specId/specName/specCpu/specMemoryGi/specEphemeralStorageGi`，并据以下发 Job 资源；缺省时行为与现状逐字一致。
  - 三项 `cpu`/`memoryGi`/`ephemeralStorageGi` 均为整数且分别在 0..64 / 0..256 / 0..512；**全零**或**全正**合法，部分为 0 → `400 INVALID_HARNESS`（`invalid spec`），不创建 Job；
  - `id`/`name` 非空字符串（快照，仅展示/审计，不用于回查规格表）；
  - **全零 spec** → Job 不设置 `resources`（requests/limits 均省略，即「不限制容器」）；
  - **普通 spec** → `limits = {cpu, memory: "<memoryGi>Gi", "ephemeral-storage": "<ephemeralStorageGi>Gi"}`，`requests` 保持现状小值（cpu 0.1 / memory 256Mi）；
  - 缺省 `spec` → 现状 `JOB_RESOURCES`（requests 0.1/256Mi、limits 4/8Gi）+ `cfg.ephemeralStorage ?? "10Gi"` 逐字不变；
  - `container.ready` 计费事件 payload 携带 `spec` 快照（`{specId,name,cpu,memoryGi,ephemeralStorageGi}`），admin-api 据此走规格分段小时计费。

- `storage`（harness，可选）：挂载云存储为 worker 主目录 `/home/worker`。
  - 缺省/`null` → 不挂载，行为与现状完全一致（Job manifest 无 `volumes`/`volumeMounts`/`securityContext`/`initContainers`）；
  - `id`/`pvcName`/`workspaceId` 非空字符串；`sizeGi` 为 1~30 整数；`pvcName` 必须匹配 `^zag-storage-[a-z0-9-]+$`；
  - `storageClass` 可选：1~63 字符且匹配 `^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$`；空/缺省回退 `CLOUD_STORAGE_CLASS`，二者皆空时省略 `storageClassName`（使用集群默认 StorageClass）；
  - `restore` 缺省/`null` = 全新挂载（不注入 initContainer）；携带时 `archivePath` 必须匹配 `^/archive/[a-f0-9]{24}/[a-f0-9]{24}/[A-Za-z0-9._-]{1,120}\.tar\.gz2$` 且不含 `..`（恢复前先删除同名残留 PVC 再按原容量/StorageClass 重建）；
  - 非法返回 `400 INVALID_HARNESS`，不创建 Job；同一存储同时被两个活跃容器引用返回 `409 STORAGE_IN_USE`（纵深防御，互斥权威在 agent-api 的 CAS + 唯一索引）。

- `hostId`/`refId`/`userId`/`hostName`/`expiresAt`/`agentGearMinVersion`/`secrets` 为 harness 必填（`refId` 即标准连接 ControllerKey ID，`containerApiKeyId` 为运行专用模型 Key ID；`secrets` 各字段非空）；缺失或非法返回 `400 INVALID_HARNESS`，不创建 Job。
- `harnessTypes`（harness）**允许空数组**：0 个 harness 的云容器合法（harness 为可选工作负载，可在设置-工作负载中后期补装）；非空时每一项须为合法 `harnessKey`（`^[a-z][a-z0-9_-]{0,31}$`），非法返回 `400 INVALID_HARNESS`。
- `harnessSpecs`（harness）：运行期最小规格数组，元素 `{ key, displayName, command, args, probeCommand }`。校验：与 `harnessTypes` 集合一致（不多不少）、`key` 格式合法、`command` 非空、`args` ≤20 项且单项 ≤128 字符、`probeCommand` ≤512 字符；非法返回 `400 INVALID_HARNESS`。**含自定义 Harness key（非内置 opencode/kimi_code/deepseek_harness）时必须携带**；旧调用方仅使用内置 key 且不传该字段时保持旧行为（仅注入 `ZAG_HARNESS_TYPES`）。
- `workloadPlan`（harness）**允许为空**（省略或空数组）：0 harness + 0 standard 场景合法，容器无初始化脚本直接 `online`；显式下发时校验规则同下方 `workloadPlan` 通用条款。
- `tenantId` **可选**（滚动升级兼容）：前台用户所属租户 id，落库到 `cloudcontainers.tenantId`；旧版 agent-api 未下发时回退为 `tenantId = userId` 并记录 warn（个人租户恒等，发布顺序已保证新版 agent-api 先上线，回退仅兜底）。显式下发但非法（空串/非字符串）返回 `400 INVALID_HARNESS`。
- `workspaceId` **可选**（多租户二期新增）：前台用户当前租户工作区 id，落库到 `cloudcontainers.workspaceId`；缺失时按同库 `workspaces` 集合以 `{tenantId, type:'global'}` 解析全局工作区回退，解析不到置 `null` 并记录 warn；显式下发但非法（空串/非字符串）返回 `400 INVALID_HARNESS`。
- `harnessTypes` 非空时按 `harnessKey` 处理：落库的 `agentGearMinVersion` 下限恒为 `2.17.1`（内置）或 `2.30.0`（含自定义 key），并按内置 `harnessTypes` 细分类型常量上调（见 §3.4）。
- `expiresAt` 仅落库留存（容器 TTL 留档，不再关联模型 Key 有效期；模型 Key 改为随容器回收）；Job **不再设置 `activeDeadlineSeconds`**，工作容器最长运行时间无限制，不会因到期被 K8s 强制销毁。
- `secrets` 同时持有于进程内 `SecretStore` 与持久化集合 `cloudcontainersecrets`（仅供 cloud-controller 在重启/滚动发布后恢复，Issue #446）；**不返回、不打印**，容器进入终态（exited/failed/destroying）后删除。cloud-controller 启动时把活跃容器的记录加载回内存，并清理已终态/不存在容器的残留记录。
- `secrets.modelContextLengths` 为**可选**字段：`模型 ID → 最长上下文（token，正整数）` 的 JSON object 字符串（无有效条目时为 `{}`）；缺省/空串表示无上下文信息（滚动升级期间旧调用方不下发），不纳入「secrets 各字段非空」必填校验；携带时经 `workload:run.env` 的 `ZAG_MODEL_CONTEXT_LENGTHS` 透传给 worker。
- `secrets.modelProviders` 为**可选**字段（agent-gear 2.20.0 起）：`ModelProvision` JSON 字符串（多 vendor 模型清单，见 §2.13），用于运行期全量替换模型配置；缺省/空串表示旧调用方（读取侧回退由 `modelIds` / `modelContextLengths` 合成的单 `zag` 组），不纳入「secrets 各字段非空」必填校验；携带时持久化到 `cloudcontainersecrets.modelProviders` 并经 `workload:run.env` 的 `ZAG_MODEL_PROVIDERS` 透传给 worker。
- Job env：`ZAG_SERVER_ENDPOINT` + `ZAG_CONTROLLER_KEY`（`/worker` 一次性 token）维持不变；harness 追加 `ZAG_HOST_ENDPOINT`、`ZAG_HOST_KEY`（标准连接）、`ZAG_HOST_NAME`、`ZAG_HARNESS_TYPES`、`ZAG_DEFAULT_WORKSPACE`、`ZAG_USER_TYPE`、`ZAG_USER_ID`、`ZAG_AGENT_API_ENDPOINT`（agent-api 内部地址，来自 `AGENT_API_URL`）、`ZAG_CONTROLLER_ID`（云容器 controllerId）。携带 `harnessSpecs` 时额外注入 `ZAG_HARNESS_SPECS`（JSON 数组引导快照；不持久化）。模型 Key/BaseURL/模型列表仅经 `workload:run.env` 下发，不进入 Job env。
- `workloadIds` 可选（缺省或空数组行为与现状一致）。传入时服务端校验：必须为字符串数组、**数组长度（去重前）≤ 10**、去重且保持选择顺序、每个 ID 均为已存在的 `cloudworkloads` 记录；校验通过后按选择顺序落库到容器 `workloadIds`。
- `workloadPlan` 可选，为**已展开、已排序、已去重**的最终执行计划，数组顺序即执行顺序。服务端校验：必须为数组、**可执行 `standard`/`harness` 条目长度 ≤ 10**、`workloadId` 去重且全部存在、`params` 为对象（缺省归一为 `{}`）、`implicit` 为布尔（缺省归一为 `false`）、`required` 为布尔（缺省或 `null` 归一为 `false`；非布尔返回 `400` `INVALID_WORKLOAD`）；非法返回 `400` `INVALID_WORKLOAD`。**`container` 节点不得出现在 `workloadPlan`**：显式传入含 `workloadKind='container'` 条目的 `workloadPlan` 返回 `400 INVALID_WORKLOAD`（沿用既有 generic 文案 `workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）`）。
- `workloadPlan[].required`（可选）语义：本次启动该条是否为「必须」；缺省/`null` 归一 `false`，仅 `true` 生效；仅对含初始化脚本的工作负载产生硬失败语义（见 §2.9「必须失败语义」）。
- 新版 cloud-controller 优先使用 `workloadPlan`：落库到容器 `workloadPlan`，并由 plan 派生出 `workloadIds`（保序），`workloadIds` 字段与 plan 同时下发时为滚动升级兼容。
- 若请求只有 `workloadIds`（旧版 admin-api），cloud-controller 以只读定义做依赖展开与默认参数归一兜底（含隐式依赖），行为与新 admin-api 一致（依赖先于依赖方、去重、参数取默认值；非法默认值返回 `400` `INVALID_WORKLOAD`）。兜底展开跳过 `workloadKind='container'` 节点（不推入 `effectivePlan`、不归一参数、不参与 10 条可执行条目计数；全为容器节点时 `workloadPlan=[]`）。此时容器 `workloadIds` **按选择顺序落库**（不含隐式依赖，保持兼容语义），兜底展开得到的 `workloadPlan` 仅用于执行——旧版调用方读回 `workloadIds` 时不会看到选择之外的 ID。

**响应 201：** 新建的 `CloudContainer`。

**错误：**
- `400` —— `purpose` 非法（仅接受 `idle|harness`；其余用途返回 `UNSUPPORTED_PURPOSE`「该任务类型暂未开放」）。
- `400` `INVALID_HARNESS` —— `purpose=harness` 时缺字段/`secrets` 不完整/`harnessTypes` 非数组或含非法 key/`harnessSpecs` 与 `harnessTypes` 集合不一致或字段非法（空数组合法）。
- `400` `INVALID_WORKLOAD` —— `workloadIds` 非数组 / 超过 10 个 / 含不存在的 ID；或 `workloadPlan` 非数组 / 超过 10 个可执行条目 / `workloadId` 重复或不存在 / 含 `container` 条目 / `params` 非对象 / `implicit` 非布尔 / `required` 非布尔；或仅 `workloadIds` 兜底展开后超过 10 个可执行条目（`expanded workloads exceed 10`）。
- `500` —— 创建 Job 失败（容器记录标记 `failed` 并保留，可被强制销毁清理）。

#### A.2.3 强制销毁

```
DELETE /internal/containers/:id?reason=<url-encoded reason>
```

`reason`（可选，费用中心强拆）：可直接作为 query 参数，或在 JSON body 中提供 `{ "reason": "...", "storageArchive": false }`（body 优先）。缺省为「强制销毁」；强拆 reason 固定为「余额不足超过 10 分钟，强制销毁」，写入容器 `exitReason` 可审计。

`storageArchive`（可选，布尔）：仅 `purpose=harness` 且挂载云存储时有意义。缺省/`true` = 现状（终态自动归档）；`false` = 本次销毁**跳过归档**：cloud-controller 在 `destroying` CAS 的**同一次写入**落 `cloudcontainers.storageArchiveSkipped=true`，`maybeStartArchive` 与巡检收口尊重该标记（幂等，不触发归档 Job）；未挂载存储的容器忽略该字段。显式 `POST /internal/containers/:id/archive`（手动重试）不受该标记限制。非布尔值返回 `400 INVALID_BODY`。

**响应 200：**

```json
{ "success": true, "deletedJob": true }
```

`deletedJob` 反映**本次调用是否真实执行了 Job 删除**（`false` 表示 Job 已不存在、未重复删除）。调用方据此观察残留 Job 清理是否发生。

**语义：** 在线容器会先收到 `shutdown` 并等待宽限期（约 10s）后删除 Job，再返回；调用方（admin-api）应使用大于「宽限期 + 删除重试上界」的超时。终态容器幂等处理：**Job 已不存在时不再重复删除（仍会核实并清理残留 Job）**。

**错误：**
- `404` —— 容器不存在。
- `200`（幂等）—— 对终态容器重复销毁仍返回成功；`deletedJob` 语义上反映本次是否真实删除了残留 Job。

#### A.2.4 工作负载执行日志

```
GET /internal/containers/:id/workload-logs
```

**响应 200：** `CloudWorkloadLog[]`（JSON 字段见 A.6，按 `createdAt` 升序 = 执行顺序）。

**错误：**
- `404` `NOT_FOUND` —— 容器不存在（容器存在但无记录时返回空数组 `[]`）。

#### A.2.5 在线容器 runtime 安装工作负载

```
POST /internal/containers/:containerId/workloads
Content-Type: application/json

{
  "workloadId": "<objectId>",
  "params": { "version": "22" },
  "source": "user"
}
```

- `source` 可选：`user` | `mcp`（缺省 `user`）。
- 服务端按只读定义做后序 DFS 展开（依赖先行、去重、≤10 可执行条目），显式工作负载合并用户参数并按 `paramSchema` 校验；隐式依赖取默认参数。`required` 固定 `false`。目标工作负载 `workloadKind='container'` 显式返回 `400 INVALID_WORKLOAD` / 逐字 `container workload cannot be installed at runtime`；目标为 `standard`/`harness` 时依赖链中的 `container` 节点在展开时跳过（不执行、不占配额、不进入 `entries` 与执行日志），其脚本不会被下发。
- `workloadId` 可为 harness 负载（`workloadKind=harness`，可选工作负载）：安装成功后容器读模型 `harnessTypes` **追加**该负载的 `harnessKey`（回退 `harnessType`；去重，仅成功结果；失败不追加；standard 负载不动），并触发 `harness:specs` 全量收敛（无需重建容器）。
- harness 负载安装前做**逐类型版本门禁**：所需版本 =
  `harnessMinVersion([harnessKey])`：内置 key 按 `MIN_HARNESS_VERSION_BY_TYPE` 与 2.17.1 基线取 max；
  自定义 key 一律取 `MIN_HARNESS_SPECS_WORKER_VERSION = 2.30.0`（动态规格能力版本）。
  与在线 worker 上报版本（`register` 的 `version`）比较；不满足返回 `400 INVALID_WORKLOAD`（可读原因）。
  在线版本不可得（未注册/注册信息缺失）时放行并 `warn` 留痕。
- runtime 批次与 init 批次**同口径注入云容器初始化 env**（§2.9：`ZAG_HARNESS_TYPES` / `ZAG_MODEL_*` /
  `ZAG_DEFAULT_WORKSPACE` 等，`purpose=harness` 时）。**仅当本次批次包含 harness 负载时**才强制要求 env：
  env 无法构建（secret 缺失/模型配置不完整）时该次安装判失败并返回可读原因，不下发 `undefined` 或半套配置
  （沿用 T-CC13 口径）；**standard 负载不依赖该 env**（如 MongoDB），secret 缺失时仍正常安装、批次不带 `env`
  （Issue #446）。env 可构建时 standard 批次仍照常携带，保持既有自定义脚本行为。
- 已安装仍允许重复执行（脚本幂等）；成功结果的 `installedWorkloads` 按 `workloadId` 去重（保留首次记录）。

**响应 200：** `{ "batchId": "...", "items": [{ "logId": "...", "workloadId": "...", "workloadName": "..." }] }`

**错误：**

| 状态 | code | 说明 |
|------|------|------|
| 400 | `INVALID_WORKLOAD` | 工作负载不存在 / 参数非法 / 依赖展开失败 / 目标为 `container`（`container workload cannot be installed at runtime`） |
| 404 | `NOT_FOUND` | 容器不存在 |
| 409 | `CONTAINER_NOT_ONLINE` | 容器非 `online` |
| 409 | `CONTAINER_BUSY` | 该容器已有 runtime 批次 |

#### A.2.6 在线容器 runtime 单脚本（系统 Git 设置）

```
POST /internal/containers/:containerId/runtime-scripts
Content-Type: application/json

{
  "workloadId": "<github workload id>",
  "workloadName": "Git 项目设置",
  "script": "set -euo pipefail\n...",
  "params": { "repoFullName": "owner/repo", "targetPath": "/home/worker/workspace" },
  "source": "system",
  "githubAuth": true,
  "githubRepoFullName": "owner/repo"
}
```

- `workloadId` 必须为合法 ObjectId（用于日志关联，不要求工作负载存在）；`script` 非空且 ≤16 KiB；`source ∈ user|mcp|system`；`githubAuth` 仅允许布尔。
- `githubRepoFullName` 可缺省；存在时必须匹配 `^[\w.-]+/[\w.-]+$` 且长度 ≤200，否则 `400 INVALID_SCRIPT`。缺省时客户端走主项目口径；旧服务端不下发该字段时客户端同样走主项目（向后兼容）。
- 不写 `installedWorkloads`（Git 设置不是工作负载安装）；日志 `workloadName` 取请求值，`trigger='runtime'`、`source` 取请求值。

**响应 200：** `{ "batchId": "...", "logId": "..." }`

**错误：** 同 A.2.5（`INVALID_SCRIPT` 用于脚本非法）。

### A.2.7 云存储 PVC 管理

```
POST /internal/storages
Content-Type: application/json

{ "storageId": "<id>", "tenantId": "<tenant>", "workspaceId": "<workspace>", "sizeGi": 20, "storageClass": "ceph-rbd" }
```

- PVC 名称由服务端生成 `zag-storage-<storageId>`（`STORAGE_PVC_PREFIX` 可配）；标签 `app=zag-storage`、`zag.cloud/storage-id|workspace-id|tenant-id`。
- `storageId` / `tenantId` / `workspaceId` 均必填（缺失 400 `INVALID_BODY`，避免产生缺标签 PVC）。
- 幂等：PVC 已存在且容量/StorageClass 与请求一致 → `created:false`；容量或 StorageClass 不一致 → `409 STORAGE_PVC_CONFLICT`（本期不支持扩容）。
- `storageClass` 空则回退 `CLOUD_STORAGE_CLASS`；二者皆空时省略 `storageClassName`。

**响应 200：** `{ "storageId": "...", "pvcName": "zag-storage-...", "created": true }`
**错误：** `400 INVALID_BODY`、`409 STORAGE_PVC_CONFLICT`。

```
GET /internal/storages/:storageId
```

**响应 200：** `{ "storageId": "...", "pvcName": "zag-storage-...", "exists": true, "capacity": "20Gi", "phase": "Bound" }`

```
DELETE /internal/storages/:storageId
```

- 仍有活跃容器引用（`cloudcontainers.storageId` + 活跃状态）→ `409 STORAGE_IN_USE`；PVC 不存在按成功处理。
- 台账仍有 `pending/running` 存储级操作 → `409 OPERATION_RUNNING`。

**响应 200：** `{ "storageId": "...", "deleted": true }`

```
POST /internal/storages/:storageId/cleanup
{ "workspaceId": "<id>", "deleteArchive": true }
```

- 删除源 PVC（若存在）并在 `deleteArchive=true` 时删除归档目录 `/archive/<workspaceId>/<storageId>/`；归档进行中 → `409 ARCHIVE_RUNNING`；台账有进行中存储级操作 → `409 OPERATION_RUNNING`。
- 与归档/恢复/用量共用按工作区归档 PVC 的串行锁。

**响应 200：** `{ "accepted": true }`

### A.2.8 归档触发与查询

```
POST /internal/containers/:id/archive
{ "archiveId": "<id>", "fileName": "<hostName>-<YYYYMMDD-HHmmss>.tar.gz2" }
```

- 归档只在销毁云容器后触发；容器仍活跃 → `409 CONTAINER_ACTIVE`；已有 `pending/running` 归档 → `409 ARCHIVE_RUNNING`（幂等返回已有 archiveId）；容器未挂载存储 → `409 NO_STORAGE`。
- `fileName` 由 agent-api 生成（ASCII 安全化），cloud-controller 原样落库并用于归档路径。

**响应 200：** `{ "accepted": true, "archiveId": "<id>" }`
**错误：** `404 NOT_FOUND`、`409 CONTAINER_ACTIVE`、`409 ARCHIVE_RUNNING`、`409 NO_STORAGE`。

```
GET /internal/containers/:id/archive
```

**响应 200：**

```jsonc
{ "status": "NONE|PENDING|RUNNING|SUCCEEDED|FAILED",
  "archiveId": "...", "fileName": "...", "usageBytes": 123,
  "startedAt": "...", "finishedAt": "...", "failureReason": null }
```

### A.2.9 用量刷新

```
POST /internal/storages/:storageId/usage-refresh
{ "containerId": "<id>" }
```

- 从云容器 Pod 读取 `nodeName`，以 `nodeName` 直指该节点创建 du Job（只读挂载源 PVC，`du -sb` 输出 `ZAG_ARCHIVE_RESULT` 标记行），完成后回调 `/internal/cloud-storages/:id/usage`。
- 仅 `ATTACHED` 且源 PVC 存在；容器非活跃 → `409 CONTAINER_NOT_ACTIVE`；无存储 → `409 NO_STORAGE`。

**响应 200：** `{ "accepted": true }`

### A.2.10 归档/用量回调（cloud-controller → agent-api）

```
POST /internal/cloud-storages/:storageId/archives
Content-Type: application/json

{
  "archiveId": "<id>", "storageId": "<id>",
  "cloudHostId": "<id>", "containerId": "<id>", "cloudHostName": "我的云容器",
  "fileName": "my-host-20261102-153012.tar.gz2",
  "path": "/archive/<workspaceId>/<storageId>/<fileName>",
  "status": "RUNNING|SUCCEEDED|FAILED",
  "usageBytes": 5368709120,
  "startedAt": "...", "finishedAt": "...", "failureReason": null,
  // SUCCEEDED 时必填：源 PVC 是否已释放（删除失败/false 由 agent-api 记入 currentArchive 留痕）
  "sourcePvcReleased": true,
  // 可选：存储级归档操作单号（cloudstorageoperations._id）；容器级归档缺省
  "operationId": "<opId>"
}
```

```
POST /internal/cloud-storages/:storageId/usage
{ "usageBytes": 5368709120, "measuredAt": "..." }
```

- 均 Bearer `INTERNAL_API_TOKEN`；按 `archiveId` 幂等，终态单调（SUCCEEDED 后迟到的 RUNNING 忽略）；回调失败按 `0/250ms/1s/3s` 退避重试，最终失败只记 error（agent-api 以 `GET /internal/containers/:id/archive` 兜底对账）。
- terminal 回调（websocket `container:terminal` → agent-api `/internal/cloud-hosts/:id/terminal`）报文新增
  `storage: { "id": "<storageId>", "archiveStatus": "pending|running|succeeded|failed|null", "archiveId": "<本次归档 id>", "archiveSkipped": true }`；agent-api 据此把存储
  `ATTACHED → ARCHIVING`（避免「云容器已 STOPPED、存储仍显示已挂载」）；`archiveStatus=null` 表示未触发归档，
  agent-api 走 `releaseStorage` 回滚；`archiveId` 用于开启新归档周期（旧周期迟到回调忽略）。未挂载存储时不携带该字段。
  `archiveSkipped=true` **仅在本次销毁显式跳过归档（destroy `storageArchive:false`）时携带**，agent-api 据此走
  `ATTACHED → IDLE`（不归档、不回滚到 ARCHIVED）；未触发归档且未跳过（如从未 ready）不携带该字段，行为与现状一致。

### A.2.11 存储级归档（手动归档）

```
POST /internal/storages/:storageId/archive
Content-Type: application/json

{ "operationId": "<opId>", "archiveId": "<id>", "fileName": "<name>-<ts>.tar.gz2",
  "workspaceId": "<ws>", "tenantId": "<tenant>" }
```

- `operationId` 必填且为 24 位 hex（作为台账 `cloudstorageoperations._id`，非法 400 `INVALID_BODY`）；`archiveId`/`fileName` 校验同 A.2.8；`workspaceId` 必填，`tenantId` 可选。
- 归档 Job 与容器级归档同一脚本（`MODE=archive`：清 `.tmp` → 压缩 → `du` → 删旧 `.tar.gz2` → `mv` → 标记行），Job 卷为源 PVC RO + 归档 PVC RW；成功后删除源 PVC（最多 3 次）并以既有 A.2.10 回调上报（报文追加 `operationId`）；失败保留旧归档与源卷。
- 幂等：同 `operationId` 重投直接返回已受理（返回既有状态）；同存储已有 `pending/running` 操作 → 409 `OPERATION_RUNNING`。
- 同一存储仍有活跃容器（`storageId` + 非终态）→ 409 `STORAGE_IN_USE`。

**响应 200：** `{ "accepted": true, "operationId": "<opId>" }`
**错误：** `404 STORAGE_NOT_FOUND`（源 PVC 不存在）、`409 STORAGE_IN_USE`、`409 OPERATION_RUNNING`、`400 INVALID_BODY`。

### A.2.12 存储级复原（复原到归档 / fork 共用）

```
POST /internal/storages/:storageId/restore
Content-Type: application/json

{ "operationId": "<opId>", "workspaceId": "<ws>", "tenantId": "<tenant>",
  "archivePath": "/archive/<ws>/<srcStorageId>/<fileName>",
  "sizeGi": 20, "storageClass": "ceph-rbd" }
```

- `operationId` 必填 24 位 hex；`workspaceId` 必填；`archivePath` 校验复用 `ARCHIVE_PATH_PATTERN`（拒绝 `..`）；`sizeGi` 1~30 整数；`storageClass` 可选，校验同 `STORAGE_CLASS_PATTERN`。
- 执行：删除目标 PVC（存在时等待真正消失）→ 按 `sizeGi`/`storageClass` ensure 重建 → restore Job（archiver `MODE=restore`，归档卷 RO + 目标卷 RW，`RESTORE_FILE=archivePath`），校验 Pod 日志 `ZAG_RESTORE_DONE` 标记行。fork 时 `:storageId` 为**新**存储（PVC 尚不存在时跳过删除直接重建）。
- 失败不删除归档；目标 PVC 可能为半恢复态，重试时整体删除重建。
- 幂等/互斥同 A.2.11。目标存储 PVC 允许不存在（fork 新存储/复原先删后建）；存储级记录存在性由 agent-api 权威校验，端点不做 404 预检。

**响应 200：** `{ "accepted": true, "operationId": "<opId>" }`
**错误：** `409 STORAGE_IN_USE`、`409 OPERATION_RUNNING`、`400 INVALID_BODY`。

### A.2.13 操作查询与 restores 回调

```
GET /internal/storages/:storageId/operations/:operationId
```

**响应 200：**

```jsonc
{ "operationId": "...", "type": "archive|restore", "status": "pending|running|succeeded|failed",
  "usageBytes": 123, "startedAt": "...", "finishedAt": "...", "failureReason": null }
```

```
POST /internal/cloud-storages/:storageId/restores        # cloud-controller → agent-api
Content-Type: application/json

{ "operationId": "<opId>", "storageId": "<id>", "status": "RUNNING|SUCCEEDED|FAILED",
  "usageBytes": 5368709120, "startedAt": "...", "finishedAt": "...", "failureReason": null }
```

- 操作查询与回调均 Bearer `INTERNAL_API_TOKEN`；restores 回调按 `operationId` 幂等、终态单调；回调失败按 `0/250ms/1s/3s` 退避重试，agent-api 以操作查询端点兜底对账（与归档回调同模式）。
- 台账巡检并入既有 15s `status-sync`：`pending/running` 超 `ARCHIVE_TIMEOUT_MS` → `failed` + 回调；本进程无执行任务（重启）→ 重跑；终态且 `callbackDeliveredAt=null` → 重投一次（幂等）。

### A.2.14 云容器工作组件立即升级

```
POST /internal/containers/:id/upgrade-agent-gear
Content-Type: application/json

{ "targetVersion": "2.20.0" }   // 可选，观测/日志用
```

- Bearer `INTERNAL_API_TOKEN`；容器须 `online` 且有活跃 socket；容器上报版本须 ≥ `MIN_UPGRADE_WORKER_VERSION`（`2.20.0`）。
- 同一容器在飞升级（60s 互斥窗）重复调用 → `409 UPGRADE_IN_PROGRESS`。
- 处理：emit `agent-gear:upgrade`（§2.11），等待 `agent-gear:upgrade:result`（§2.12，10s 超时）；`accepted:true` → 200；`accepted:false`/超时 → `409 UPGRADE_NOT_ACCEPTED`。
- worker 回执后自行优雅退出（退出码 0），由入口保活完成钉版安装并以新版本重启；升级完成状态由后续 `register` 刷新 `agentGearVersion` 观测（本端点不等待重启完成）。

**响应 200：**

```json
{ "accepted": true, "containerId": "<id>", "currentVersion": "2.20.0" }
```

**错误：**

| 状态 | code | 说明 |
|------|------|------|
| 404 | `NOT_FOUND` | 容器不存在 |
| 409 | `CONTAINER_NOT_ONLINE` | 容器非 `online` 或无活跃 socket |
| 400 | `UPGRADE_UNSUPPORTED` | 上报版本 <2.20.0（含未上报） |
| 409 | `UPGRADE_IN_PROGRESS` | 在飞升级未收敛 |
| 409 | `UPGRADE_NOT_ACCEPTED` | worker 拒绝或回执超时 |

### A.2.15 运行期模型清单下发（agent-api → cloud-controller）

```
POST /internal/containers/:containerId/harness-models
Authorization: Bearer <INTERNAL_API_TOKEN>
Content-Type: application/json

{ "provision": { "providers": [ { "vendorId": "zag", "displayName": "Agent Gear", "models": [ { "id": "model-a", "contextLength": 128000 } ] } ] }, "minimal": false }
```

**响应 200：**

```jsonc
{ "delivered": true, "appliedTypes": ["opencode", "deepseek_harness"] }
// 或
{ "delivered": false, "reason": "offline" } // offline | ack_timeout | worker_error | worker_unsupported
```

- 语义：**先**更新 `SecretStore` 与 `cloudcontainersecrets`（`modelProviders` 原样 + `modelIds` / `modelContextLengths` 投影），**再**经 `/worker` emit `harness:models` 并等待 ack（≤10s，见 §2.13）；
- 容器不存在 / ID 非法 → `404 NOT_FOUND`；`provision` 结构非法或 `minimal` 非布尔 → `400 INVALID_MODEL_PROVISION`；
  容器处于终态（`exited` / `failed` / `destroying`）或 secret 缺失 → `409 CONTAINER_NOT_ONLINE`；
  网关未注入 `requestHarnessModels` → `503 UNAVAILABLE`；
- 容器处于创建中间态（`creating` / `connecting` / `initializing`）→ `200 { "delivered": false, "reason": "offline" }`
  （下一次任意模型变更或创建期快照会自然收敛）；
- worker 版本可得且 `< 2.20.0` → `200 { "delivered": false, "reason": "worker_unsupported" }`（不 emit，避免空等）；
- `delivered=false` **不视为失败**：保存动作与推送均以 best-effort 处理，失败只告警。

### A.2.16 Harness 规格刷新（agent-api → cloud-controller）

```
POST /internal/harness-specs/refresh
Authorization: Bearer <INTERNAL_API_TOKEN>
Content-Type: application/json

{ "harnessKey": "my_agent" }   // 可缺省 = 刷新全部 harness key
```

**响应 200：**

```jsonc
{ "delivered": 2, "skipped": 1 }
```

- 语义：按 key（缺省全部）**合并 `cloudworkloads`（`protocolMode` / `acpCommand` / `acpArgs` / `probeCommand` / `ptyCliCommand` / `hookEnvName`）与 `harnessconfigs`（`tuiAttachCommand`）只读镜像**重新装配 specs，向所有 online 且 `harnessTypes` 命中的容器 emit `harness:specs` 并等待 ack；返回投递/跳过计数；
- 无匹配容器返回 `{ "delivered": 0, "skipped": 0 }`（非错误）；
- `harnessKey` 格式非法 → `400 INVALID_HARNESS_KEY`；未携带内部 token / 不匹配 → `401 UNAUTHORIZED`；
- 装配失败/worker 版本不足/离线/缺失定义 → 计入 `skipped`，仅 warn，不阻塞其他容器；
- **上游链路方向**：`admin-api` 在 Harness 配置/工作负载变更后 best-effort 调用 agent-api `POST /internal/harness-registry/refresh`（Bearer `INTERNAL_API_TOKEN`；body `{ harnessKey? }`，缺省刷新全部），**agent-api 再转发 cloud-controller** `POST /internal/harness-specs/refresh`（本端点），并同时同步本地/非云在线控制器（`agent-controller-websocket.md` §2.6.1）与失效能力缓存；cloud-controller 控制面不可达时 agent-api 返回 `503 CONTROL_PLANE_UNAVAILABLE`（调用方仍 best-effort 仅告警）；`harnessKey` 格式非法 agent-api 返回 `400 INVALID_HARNESS_KEY`。

### A.2.17 能力缓存失效回调（cloud-controller → agent-api）

云容器 `/worker` 连接上报 `harness:specs:result` 且 `applied === true` 成功后，cloud-controller 以 best-effort 回调 agent-api 内部端点：

```
POST /internal/harness-registry/cache-invalidate
Authorization: Bearer <INTERNAL_API_TOKEN>
Content-Type: application/json

{ "controllerKeyId": "<ControllerKey ObjectId>" }
```

- 成功返回 `200 { "ok": true }`；无效 token → `401 UNAUTHORIZED`；`controllerKeyId` 缺失/非法 ObjectId → `400 INVALID_CONTROLLER_KEY_ID`；
- agent-api 按 `controllerKeyId` 查找对应 `Controller` 并发送 `session:command acp:capability:invalidate`（或等价缓存失效链路）清除 `acp:capability:{controllerId}`；失败仅记录日志，不阻断 `harness:specs:result` 处理与 worker ack；
- 该回调与 `agent-controller-websocket.md` §2.6.1 本地 `harness:specs:result applied===true` 后 controller-api 直接失效缓存互为双通道对应实现（管理后台保存后新建会话选择器即时反映新 `PTY_CLI` Harness / `tuiAttachAvailable`）。

### A.3 CloudContainer JSON 结构

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 容器 ID |
| `name` | `string` | K8s Job 名（`zag-worker-<suffix>`） |
| `namespace` | `string` | 所属命名空间 |
| `status` | `string` | 见 A.4 状态枚举 |
| `purpose` | `string` | 见 A.5 用途枚举 |
| `refId` | `string \| null` | 关联对象 ID（idle 为 `null`） |
| `userId` | `string \| null` | 关联用户（预留） |
| `image` | `string` | 使用的镜像地址 |
| `createdAt` | `string` | ISO 时间戳 |
| `connectedAt` | `string \| null` | 回连上线时间 |
| `exitedAt` | `string \| null` | 退出时间 |
| `exitReason` | `string \| null` | 退出/失败原因 |
| `workloadIds` | `string[]` | 启动时挂载的工作负载 ID，按选择顺序（缺省为 `[]`） |
| `workloadPlan` | `object[]` | 本次启动最终执行计划，顺序即执行顺序；仅含可执行 `standard`/`harness` 条目（不含 `container`），每项 `{ workloadId, params, implicit, required }`（缺省为 `[]`） |
| `currentWorkloadName` | `string \| null` | 初始化中当前正在执行的工作负载脚本名称；非初始化中为 `null` |
| `billingAccountId` | `string \| null` | 计费账户 ID；`null` 表示不计费（存量/未接入计费） |
| `billingStartedAt` | `string \| null` | 就绪计费起点（首次 `markOnline` 的时刻，ISO 时间戳）；`null` 表示未就绪/不计费 |
| `hostId` | `string \| null` | 云容器 ID（`purpose=harness`） |
| `hostName` | `string \| null` | 云容器用户命名 |
| `harnessTypes` | `string[]` | harness key 集合（`purpose=harness`，缺省 `[]`）；读模型口径 =「创建时选定 ∪ 运行期成功安装的 harness 负载」（去重，小写 slug） |
| `controllerKeyId` | `string \| null` | 标准连接使用的 ControllerKey ID |
| `containerApiKeyId` | `string \| null` | 运行专用模型 Key ID |
| `agentGearVersion` | `string \| null` | worker `register` 上报的 agent-gear 版本（每次成功注册刷新；未注册过为 `null`） |
| `expiresAt` | `string \| null` | 容器 TTL 留档时间（不驱动模型 Key 失效） |
| `installedWorkloads` | `object[]` | 容器内已安装工作负载（只增不删）；每项 `{ workloadId, name, installedAt, source }` |
| `storageId` | `string \| null` | 挂载的云存储 ID |
| `storagePvcName` | `string \| null` | 源 PVC 名称 |
| `storageSizeGi` | `number \| null` | 存储容量（Gi） |
| `storageWorkspaceId` | `string \| null` | 存储归属工作区 |
| `storageRestorePath` | `string \| null` | 本次启动恢复的归档路径；全新挂载为 `null` |
| `storageArchiveStatus` | `string \| null` | `pending` / `running` / `succeeded` / `failed` / `null` |
| `storageArchiveId` | `string \| null` | 最近一次归档 ID |
| `storageArchiveFileName` | `string \| null` | 最近一次归档文件名 |
| `storageArchiveUsageBytes` | `number \| null` | 归档时采集的实际占用（字节） |
| `storageArchiveStartedAt` | `string \| null` | 归档开始时间 |
| `storageArchiveFinishedAt` | `string \| null` | 归档结束时间 |
| `storageArchiveFailure` | `string \| null` | 归档失败原因 |
| `storageArchiveSkipped` | `boolean \| null` | 本次销毁显式跳过归档（destroy `storageArchive:false`）；终态转移前写入，历史行 null |

> `secrets` 永不出现在列表/详情响应中。

### A.3.1 容器生命周期计费事件（outbox → RabbitMQ）

cloud-controller 在容器生命周期节点写入集合 `billingoutbox`（与 admin-api 共享，`producer = "cloud-controller"`），
由进程内 relay 经 RabbitMQ publisher confirm 发布到 `zag.billing.events`（topic）。事件写入为
「CAS 状态写成功 → 同步调用 outbox 写入」两步（非同一事务），失败时钩子共 **3 次尝试**（首次 + 100ms/250ms
两次退避），仍失败记 **error** 日志；SIGTERM 前由 `drainBillingHooks()` 排空在途写入。
发布失败的 outbox 行保留 `published=false` 由下一轮按 `createdAt` 顺序重试（**失败即停止本轮**，
避免 broker 抖动翻转 ready/destroyed 顺序）；`attempts` 达上限的行置 `failed=true` 隔离，
由反向对账线重置（`failed→pending`）或以上限后的代偿 eventId 重新入列。

**事件丢失的兜底覆盖（与实现口径一致）**：
- `container.ready` 单丢：admin-api 反向对账线 `events` 扫描 `billingStartedAt≠null` 且无
  `container.ready` 事件/outbox 的容器补投（消费端按 `eventId` 去重）；即便未补投，`container.destroyed`
  仍可按 `billingStartedAt` 走 legacy 全额计费。
- `container.destroyed` 单丢：`resources` 资源对账线以「ACTIVE 预留 × 存活容器」兜底最终结算（终点推迟一个
  对账间隔）；`events` 线同时扫描终态容器补投 destroyed。
- **隔离/死信不算已投递（R2-2）**：outbox 行 `failed:true`（attempts 达上限隔离）或已发布但消费进 DLQ
  （业务态未达成）时，`events` 线必须补投——隔离行重置为 `pending` 复用原 `eventId`，已发布未生效行以
  `…:repair:<ts>` 代偿 `eventId` 重新入列（`eventId` 仅用于事实去重，资金正确性由业务幂等键保证）。
- 两者都丢：`events` 线同时命中（补投 ready + destroyed），不会静默漏计费。
- 消费端按 `resourceId` 做时序门控：`destroyed` 先到且无预留时按 legacy 计费，迟到的 `ready` 不再建预留，
  保证同一会话只产生一笔计费。
- **边界**：`billingStartedAt=null` 的容器视为未计费（CAS 写失败即未进入计费），不在 `events` 线补投范围；
  `events`/`resources` 线的补投与 legacy 计费依赖 admin-api 的**账户/机型互斥与单实例部署**（`billingMutex`
  为进程内锁，**单实例部署前提**；多副本前必须落库化互斥）。

| 事件 | routing key | 触发条件 | payload |
|------|-------------|----------|---------|
| 就绪 | `container.ready` | 首次进入 `online`（含初始化完成与无脚本 register 直通两条路径） | `{ billingStartedAt }` |
| 销毁 | `container.destroyed` | `destroying → exited` 成功，且 `billingAccountId` 与 `billingStartedAt` 均非空 | `{ billingStartedAt, exitedAt, minutes? }` |

消息体（与 `contracts/billing-events.asyncapi.yaml` 一致）：

```jsonc
{ "eventId": "container.ready:<containerId>", "eventType": "container.ready",
  "occurredAt": "<billingStartedAt ISO>", "accountId": "<billingAccountId>",
  "resourceId": "<containerId>", "payload": { "billingStartedAt": "<ISO>" } }

{ "eventId": "container.destroyed:<containerId>", "eventType": "container.destroyed",
  "occurredAt": "<exitedAt ISO>", "accountId": "<billingAccountId>",
  "resourceId": "<containerId>", "payload": { "billingStartedAt": "<ISO>", "exitedAt": "<ISO>" } }
```

重复 `markOnline` 不重置 `billingStartedAt`、不重复投递；未就绪即销毁不投递 `container.destroyed`。

### A.4 状态枚举

`creating` → `connecting` →（有初始化脚本则 `initializing`）→ `online` → `destroying` → `exited`，失败终态 `failed`。

| 值 | 说明 |
|----|------|
| `creating` | 已落库，Job 创建中 |
| `connecting` | Job 已创建，等待容器回连 |
| `initializing` | 容器已回连，正在按序执行挂载工作负载的初始化脚本（`currentWorkloadName` 为当前脚本名） |
| `online` | 容器已回连注册（初始化已完成或未挂载初始化脚本） |
| `destroying` | 销毁流程进行中（**瞬时态**，必然迁移到 `exited`） |
| `exited` | 容器已退出、Job 已回收 |
| `failed` | 启动失败或异常退出 |

**终态与巡检约定：**

- `destroying` 是瞬时态：销毁流程正常结束即写回 `exited`；若进程在销毁中途被 SIGTERM 打断而卡在 `destroying`，周期性巡检会回收残留 Job 并将记录迁移为 `exited`（`destroying → exited`，写入 `exitedAt`/`exitReason`），不会永久停留。
- `exited` 表示 Job 已回收：若销毁时 `deleteJob` 失败（记录仍标注「需人工清理」），巡检会持续重试删除残留 Job；`failed`/`exited`/`destroying` 记录均纳入残留 Job 对账兜底。
- `creating` 记录进行中（`start()` 已落库、`createJob` 尚未完成）时，watch 断连对账在宽限期内跳过不判定失败；若长时间（超过回连超时阈值）仍未推进，超时巡检会兜底迁移 `failed`（`exitReason「Job 创建超时」`），避免进程在落库后崩溃留下永久 `creating` 孤儿。

### A.5 用途枚举

| 值 | 说明 |
|----|------|
| `idle` | 空闲测试（后台启动维持仅此用途） |
| `harness` | 前台云容器（OpenCode 等工作负载；创建即启动、停止即销毁） |
| `admin-task` | 管理后台任务（构建等，预留） |
| `workflow` | 用户工作流（预留） |
| `session` | 独立会话（预留） |

### A.6 CloudWorkloadLog JSON 结构

`GET /internal/containers/:id/workload-logs` 返回的每条记录结构（与 `contracts/admin-cloud-workload.graphql` 的 `CloudWorkloadLog` 对齐；枚举值小写）。

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 记录 ID |
| `containerId` | `string` | 所属容器 ID |
| `workloadId` | `string` | 工作负载 ID |
| `workloadName` | `string` | 名称快照（工作负载被编辑/删除后仍可读） |
| `phase` | `string` | `init` \| `post` |
| `status` | `string` | `pending` \| `running` \| `success` \| `failed` \| `timeout` |
| `script` | `string` | 当时实际执行的脚本内容快照（留档） |
| `params` | `object` | 本次执行实际使用的参数值快照（已归一，含默认值）；历史记录缺省为 `{}` |
| `required` | `boolean` | 本次启动该项是否为「必须」（快照）；历史记录缺省为 `false` |
| `trigger` | `string` | `start` \| `runtime`；历史记录缺省 `start` |
| `source` | `string` | `admin` \| `user` \| `mcp` \| `system`；历史记录缺省 `admin` |
| `exitCode` | `number \| null` | 进程退出码 |
| `log` | `string` | 合并捕获的输出（尾部 ≤ 256 KiB） |
| `startedAt` | `string \| null` | 开始时间（ISO） |
| `finishedAt` | `string \| null` | 结束时间（ISO） |
| `createdAt` | `string` | 记录创建时间（ISO，用于排序） |

---

## 附录 B：worker 事件 `_meta` 可选字段与 Job env 注入

### B.1 worker 事件报文 `_meta`（可选）

`workload:run`、`workload:result`、`shutdown`、`registered`、`unregistered` 报文允许携带顶层 `_meta` 字段，用于 W3C Trace Context 传播（详见 [`observability.md`](./observability.md) §4）：

```jsonc
{
  "…事件既有字段…": "…",
  "_meta": {
    "traceparent": "00-<32位trace-id>-<16位span-id>-<2位flags>"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `_meta.traceparent` | `string` | 否 | W3C `traceparent`；无效 / 缺失时忽略（视为无链路上下文），不得报错 |

- `_meta` 为平台保留位，**不写入 ACP payload**。
- **旧 worker 忽略未知字段**：不理解 `_meta` 的 worker 行为不变；服务端发送时不得依赖 worker 回传 `_meta`。
- 消费方**必须容忍 `_meta` 缺失**（历史报文兼容）。

### B.2 Job env 注入表

cloud-controller 创建云容器（`purpose=harness`）Job 时经 `buildHarnessJobEnv` 注入以下观测相关环境变量：

| 变量 | 注入条件 | 说明 |
|------|----------|------|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | cloud-controller 已配置 `OTEL_EXPORTER_OTLP_ENDPOINT` | 采集端地址透传 |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | 同上 | 固定 `http/protobuf` |
| `OTEL_EXPORTER_OTLP_HEADERS` | 同上且配置了 headers | 采集端鉴权；**禁止出现在任何日志** |
| `OTEL_SERVICE_NAME` | 同上 | 固定 `agent-gear` |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | 同上 | 采样口径与平台一致 |
| `OTEL_RESOURCE_ATTRIBUTES` | 同上 | 追加 `zag.container.id`、`zag.cloud.host.id`、`zag.user.id`、`zag.tenant.id`、`zag.workspace.id` |
| `ZAG_INIT_TRACEPARENT` | 同上且 `container.start` span 存在 | 创建链路 `traceparent`；容器内 `agent-gear` 将 `startup` span 以 **link**（非 parent）关联 |
| `OTEL_SDK_DISABLED` | **未配置采集端** | 固定 `true`（容器内 SDK 完全不启动，仅注入此一项） |
| `ZAG_MODEL_PROVIDERS` | harness secrets 携带 `modelProviders` | `ModelProvision` JSON 字符串（多 vendor 模型清单）；旧 worker 忽略；init 批次与 runtime 批次同源注入 |

- 旧容器（未适配观测的 worker 版本）不识别以上变量，行为不变；不提升版本门禁。
