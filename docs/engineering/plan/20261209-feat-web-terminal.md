---
description: 会话内嵌交互式 PTY 终端（Web Terminal）实现计划——PtyManager（node-pty optionalDependencies 探测/配额/进程组清理）、controller-api /pty Socket.IO 透明中继（GETDEL 一次性令牌消费 + 一连接一令牌一 ptyId + 背压限速 + 审计）、agent-api createSessionPtyToken 准入（归属/assertControllerWritable/只读拦截/cwd 服务端锁定）、agent-web 终端 Tab（@xterm/xterm + socket.io-client 多标签/断线提示/降级门控）与 worker 镜像 node-pty 编译放行；含 F1~F22 代码事实核对、D1~D22 计划期裁决（含 PR #739 评审 3 条提示落实与第二轮复审令牌错误码收敛）、T-PTY*/API-PTY*/E2E-PTY* 测试矩阵与上线单
type: Permanent
---

# 会话内嵌交互式 PTY 终端（Web Terminal）实现计划

**功能名称**: 会话内嵌交互式 PTY 终端（Web Terminal）
**关联提案**: [[../proposals/20261209-feat-web-terminal.md]]
**关联 PRD**: [[../../product/draft/20261209-web-terminal.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-09
**feat-branch**: `feature/20261209-web-terminal`
**领域模型影响**: `docs/knowledges/domain/30-控制器/00-上下文概览.md`（PtyManager 执行侧、register `ptyAvailable` 上报）+ `30-控制器/01-聚合与实体.md`（`Controller.ptyAvailable` 字段）+ `50-会话与交互/00-上下文概览.md`（`pty:*` 领域事件、`/pty` 通道生命周期）+ `50-会话与交互/01-聚合与实体.md`（PTY 无落库实体）+ `02-上下文地图.md`（Redis 一次性令牌与浏览器直连集成方式）+ `01-通用语言-术语表.md`（提案节点已按「方案预对齐」同步；本计划 §4.2 列实现期以代码为准的回写清单，PR #739 评审提示 1（ptyId 强绑定）需随实现回写 `50-会话与交互/00-上下文概览.md` 与 `contracts/pty-websocket.md` 口径）

> 本计划是 [[../proposals/20261209-feat-web-terminal.md]]（技术方案，PR #739 评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以提案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地；PR #739 评审 3 条非阻塞提示（多标签 ptyId 强绑定 / pnpm 构建脚本放行 / Windows 进程树清理）已在 §3 任务与 §8.3 逐项落实；PR #739 第二轮复审 1 项阻塞（`SET EX 60`+`GETDEL` 无法区分 `TOKEN_USED`/`TOKEN_EXPIRED`/`TOKEN_INVALID` 与测试断言矛盾）已按复审推荐方案收敛为统一 `TOKEN_INVALID`（D22，§8.3），提案 §3.2 错误码表同步勘误。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地会话内嵌交互式 PTY 终端四层全栈：

1. **契约增量**：`contracts/` 四处落地提案 §3 冻结口径——新增 `contracts/pty-websocket.md`（`pty:*` 事件契约、base64 字节块、错误码、**一连接一令牌一 ptyId 强绑定**（PR #739 提醒 1））、`contracts/agent-session.graphql`（`SessionPtyToken` / `Session.ptyAvailable` / `createSessionPtyToken`）、`contracts/agent-controller.graphql`（`Controller.ptyAvailable`）、`contracts/agent-controller-websocket.md`（`register.ptyAvailable` + `pty:*` 定向中继）；schemas 双写守卫 T-PTYSEQ1 先红。
2. **执行侧（agent-controller / agent-gear）**：`PtyManager`（`node-pty` optionalDependencies 动态 import 探测、`ptyAvailable` 上报、登录 Shell 拉起（`worktreePath ?? cwd`）、配额 2/会话 8/控制器、空闲 30min 回收、进程组清理——POSIX `SIGTERM→SIGKILL` + **Windows `taskkill /T /F` 兜底**（PR #739 提醒 3））+ `socketio-client` `pty:*` 命令族与上报 + register 载荷增量。
3. **通信链路（controller-api）**：`/pty` Socket.IO 独立命名空间（握手期 `GETDEL` 一次性令牌消费、连接绑定、`ptyId === token.ptyId` 校验（PR #739 提醒 1）、透明中继、输入限速与输出背压、审计元数据、生命周期收敛挂点）+ register `ptyAvailable` 白名单归一化落库 + 会话 ended / 控制器断连清理挂钩。
4. **准入（agent-api）**：`createSessionPtyToken`（归属 → `assertControllerWritable`（只读六场景逐字 `session is ended`）→ 全局工作区只读角色拦截 → `ptyAvailable` 门控 → cwd 服务端锁定 `worktreePath ?? cwd` → Redis `SET EX 60` 一次性令牌）+ `Session.ptyAvailable` / `Controller.ptyAvailable` 派生与透出。
5. **前端（agent-web）**：会话头部「终端」按钮（`ptyAvailable` 门控 + 原因 Tooltip + 移动端溢出菜单）、分屏区 `kind: 'terminal'` Tab（多标签上限 2）、`InteractiveTerminalPanel`（`@xterm/xterm` + fit/web-links、明暗双态主题单源、复制粘贴、断线提示与重开引导、退出码展示）。
6. **收口**：API 集成测试 spec 独立交付（API-PTY\*）、TDD 全链路覆盖、worker 镜像编译工具链与 **pnpm 构建脚本放行**（PR #739 提醒 2）、领域模型按代码事实回写、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- 终端内容持久化 / `sessionterminals` / `acpmessages` / 会话回放呈现交互式终端（临时通道不落库，明确不做）。
- 只读终端流（#682）任何行为变更（`TerminalCard` / `SessionTerminal` / `@xterm/headless` 链路零触碰，F22）。
- Agent/Harness 侧终端（ACP `terminal_*`）协议演进；跨会话共享终端、终端文件上传下载、端口转发类能力。
- `admin-api` / `admin-web` / `cloud-controller` 改动（§3.2/§3.3 显式标注零改动）。
- 终端 shell 种类选择、自定义启动命令、环境变量注入 UI（登录 Shell 口径固定）。
- 分布式多副本 controller-api（Socket.IO Redis adapter）改造——`/pty` 与既有默认命名空间同单副本口径（`servers/controller-api/AGENTS.md` 既有约束）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>pty-websocket.md + 三 GraphQL/WS 契约增量<br/>双写守卫 T-PTYSEQ1 先红] --> P1[Phase 1 agent-gear 执行侧<br/>PtyManager + socketio-client pty:* + register ptyAvailable<br/>T-PTYH* / T-PTYB* 先红]
    P1 --> P2[Phase 2 controller-api 中继<br/>/pty 命名空间 + 令牌消费 + ptyId 校验<br/>+ register 归一化 + 清理挂钩<br/>T-PTYC* 先红]
    P2 --> P3[Phase 3 agent-api 准入<br/>pty-token 服务 + createSessionPtyToken<br/>+ Session/Controller.ptyAvailable<br/>T-PTYT* / T-PTYG* 先红]
    P3 --> P4[Phase 4 agent-web 前端<br/>入口 + kind:'terminal' Tab + 终端面板<br/>T-PTYW* / T-PTYWB* 先红]
    P4 --> P5[Phase 5 infra<br/>worker 镜像工具链 + pnpm 构建放行 + BUILD.md]
    P5 --> P6[Phase 6 QA 收口<br/>tests/api API-PTY* + tests/e2e E2E-PTY1<br/>+ 全量回归]
    P6 --> P7[Phase 7 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；执行侧（Phase 1）与中继（Phase 2）按契约 fixture 双向并行开发（PtyManager 单测不依赖 controller-api）；agent-api 准入（Phase 3）硬依赖 Phase 2 的令牌消费行为定义；前端（Phase 4）硬依赖 Phase 3 的 GraphQL 面与 Phase 2 的 `/pty` 事件面；infra（Phase 5）与 Phase 1 松耦合（镜像口径服务于 agent-gear 发版）。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-gear（含 worker 镜像）→ controller-api → agent-api → agent-web；任意单版本回退安全（§7.2），无灰度开关依赖。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{pty-manager.ts,socketio-client.ts,index.ts}`、`servers/controller-api/src/{services/pty-relay.ts,services/socketio.ts,services/acp-session-manager.ts,models/controller.ts,index.ts}`、`servers/agent-api/src/{services/pty-token.ts,graphql,models/controller.ts}`、`apps/agent-web/src/{components/session,stores,graphql,lib}`、`deploy/images/worker/{Dockerfile,entrypoint.sh,BUILD.md}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261209-web-terminal` 同 PR（主 PR #739 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/pty-websocket.md` | 新增 | 提案 §3.2 全量：协议基线继承 `contracts/agent-controller-websocket.md`（Socket.IO v4+、WebSocket 强制、重连策略、token 不进 URL）；浏览器 ↔ controller-api 独立命名空间 `/pty` 事件表（`pty:open`/`pty:started`/`pty:data`/`pty:resize`/`pty:close`/`pty:exit`/`pty:error`，`pty:data` 为 base64 字节块、块边界可切断）；controller-api ↔ agent-gear 默认命名空间定向中继表；错误码表（**`TOKEN_INVALID`（握手期令牌缺失/伪造/过期/重复消费统一拒绝码——不区分三态防令牌存在性泄露，PR #739 第二轮复审收敛（D22）；`TOKEN_EXPIRED`/`TOKEN_USED` 不设）**/`SESSION_MISMATCH`/`PTY_LIMIT_SESSION`/`PTY_LIMIT_CONTROLLER`/`PTY_UNAVAILABLE`/`PTY_NOT_FOUND`/`SPAWN_FAILED`/`RATE_LIMITED`/`OUTPUT_DROPPED`/`IDLE_TIMEOUT`）；**一连接一令牌一 ptyId 强绑定**（PR #739 提醒 1：`pty:open` 的 `ptyId` 必须 `=== token.ptyId`，不匹配 `SESSION_MISMATCH` 拒绝并断开；连接内全部事件仅接受绑定 `ptyId`；多终端 = 每 Tab 各自申请令牌、各自独立连接，令牌不可复用）；生命周期清理语义（`pty:close` / 自然退出 / 会话 ended / Socket 断开 / 空闲 30min；POSIX 进程组 `SIGTERM→SIGKILL`、**Windows `taskkill /PID <pid> /T /F`**（PR #739 提醒 3））；resize 钳制（5..500 列 / 5..300 行）；审计红线（仅开闭元数据、严禁击键与输出明文、令牌 REDACT） | 提案 §3.2/§3.3/§5.2/§7.2；§8.3 |
| `contracts/agent-session.graphql` | 修改 | 提案 §3.1 全量增量：`type SessionPtyToken`（`token`/`endpoint`/`ptyId`/`sessionId`/`controllerId`/`cwd`/`expiresAt`，注释逐字对齐提案 §3.1：一次性短时效令牌 GETDEL 消费 TTL 60s、cwd 服务端锁定 `worktreePath ?? cwd`、`ptyId` 平台预分配 `{sessionId}:{uuid}`）；`extend type Session` 增 `ptyAvailable: Boolean!`（派生读模型：`Controller.ptyAvailable` 且部署已配置 endpoint，不落库）；`extend type Mutation` 增 `createSessionPtyToken(sessionId: ID!): SessionPtyToken!`（注释含错误语义逐字：只读六场景/全局工作区只读角色 `session is ended`、`pty is not available`、`pty endpoint is not configured`，`BAD_USER_INPUT` 口径与既有写路径一致；注释风格对齐 `sendSessionMessage`） | 提案 §3.1 |
| `contracts/agent-controller.graphql` | 修改 | `extend type Controller` 增 `ptyAvailable: Boolean!`（注释：agent-gear register 上报、白名单归一化写入；未上报/旧版本缺省 false） | 提案 §3.1/§4.1 |
| `contracts/agent-controller-websocket.md` | 修改 | ① §2.2 `register` 载荷表增 `ptyAvailable?: boolean`（可选、严格布尔归一化、缺省 false、旧版 agent-gear 不上报天然降级）；② 增 `pty:*` 定向中继小节（controller-api ↔ agent-gear 默认命名空间：S→C `pty:open {ptyId, sessionId, cwd, cols, rows}`（cwd 为令牌锁定值平台口径下发）/`pty:data`/`pty:resize`/`pty:close`，C→S `pty:started`/`pty:data`/`pty:exit`/`pty:error`，`ptyId` 为关联键；agent-gear 断连全量回收 PTY 进程组的契约语义） | 提案 §3.2/§4.1 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**，仿既有 `objectFields`/`mutationFields`/`describeField` 比对用例）：`SessionPtyToken` 字段名与类型集、`Session.ptyAvailable: Boolean!`、`createSessionPtyToken(sessionId: ID!)` 签名逐字双向同现 | F5 |
| `servers/agent-api/src/graphql/schemas/controller.test.ts` | 修改 | 双写守卫扩展（`contracts/agent-controller.graphql` ↔ `schemas/controller.ts`，既有 `CONTRACT_PATH` 比对模式）：`Controller.ptyAvailable: Boolean!` 同现 | F5 |

### 3.2 backend

#### agent-controller / agent-gear（执行侧：探测 / 拉起 / 配额 / 回收）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/package.json` | 修改 | `optionalDependencies: { "node-pty": "<实现期锁定当前稳定版>" }`（optional 口径：安装失败不阻塞 `pnpm add -g agent-gear`，运行时动态 import 探测降级）；`pnpm-lock.yaml` 随之更新 | 提案 §2.2/§6.2 |
| `packages/agent-controller/pnpm-workspace.yaml` | 修改 | `allowBuilds` 增 `node-pty: true`（本地开发安装放行 node-gyp 构建脚本，对齐 `esbuild`/`fsevents` 既有口径）——PR #739 提醒 2 落点之一 | §8.3；F14 |
| `packages/agent-controller/src/pty-manager.ts` | 新增 | `PtyManager`（ObservabilityLogger 注入 `component: 'pty-manager'`，仿 `worktree-handler.ts` 类形态 + `gitHandler` 单例导出）：① `probeAvailability()`——动态 `import('node-pty')` 一次探测缓存结果（缺失/异常 → `ptyAvailable: false`，不阻塞启动）；② `open({ ptyId, sessionId, cwd, cols, rows })`——cwd 存在性校验（平台锁定值，不接受客户端目录）→ 登录 Shell（Linux/macOS `process.env.SHELL ?? '/bin/bash'`，Windows PowerShell/ConPTY）`detached: true` 进程组拉起；配额权威执行（单会话 >2 → `PTY_LIMIT_SESSION`、单控制器 >8 → `PTY_LIMIT_CONTROLLER`）；③ `write/resize/close`（resize 5..500/5..300 钳制）；④ 空闲回收定时器（无输入 30min → `pty:exit {reason: 'idle_timeout'}` + 清理）；⑤ **进程树清理统一出口 `killProcessTree(pid)`**：POSIX `process.kill(-pid, 'SIGTERM')` → 5s 存活探测 → `SIGKILL`（`AcpSpawner.stop()` spawner.ts:152-174 同款）；Windows 复用既有 `taskkill /PID <pid> /T /F` 兜底 + `process.kill(pid)` 兜底（PR #739 提醒 3：ConPTY 侧 node-pty `kill()` 只杀根进程，必须 `/T` 递归）；⑥ 输出背压唯一权威在 controller-api relay（按浏览器 socket 真实写缓冲高/低水位丢弃并上报 `OUTPUT_DROPPED`）；agent-gear 仅逐块 base64 透传、不做伪高水位；⑦ 交互 Shell 环境剔除 `SECRET_ENV_KEYS`（控制器凭据不下发终端）；⑧ `closeAll(reason)`（断连/会话级批量清理）；配额/空闲计数进程内权威维护（提案 §4.2 不引入分布式计数） | 提案 §5.1/§5.2/§7.1；§8.3 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① register 载荷字面量（:649-656）增 `ptyAvailable: ptyManager.isAvailable()`（启动期探测值）；② 命令处理（仿 `git:*` 族 :1869-1962 分发模式）：`pty:open`（→ `ptyManager.open`，cwd 用下行载荷锁定值）/ `pty:data`（base64 解码写入，`safeStringify` 载荷守卫惯例）/ `pty:resize` / `pty:close`，回执/上报 `pty:started` / `pty:data`（输出 base64）/ `pty:exit {exitCode, signal, reason?}` / `pty:error {ptyId, code, message}`；③ `socket.on('disconnect')`（:2251-2263 清理链）挂 `ptyManager.closeAll('socket_disconnected')`——**PTY 与 ACP 进程反口径：断连即全量回收**（不走 reconcile 恢复，domain 口径「Socket 断开一律 SIGTERM→SIGKILL」）；④ `shutdown` 事件（:747-770）与 `acp:reconcile` 链补 PtyManager 全量清理 | 提案 §3.2/§5.2；F11/F13 |
| `packages/agent-controller/src/index.ts` | 修改 | SIGINT/SIGTERM `shutdown`（:96-113）补 PtyManager 全量清理（复用既有 taskkill / 进程组 kill 分支口径，PR #739 提醒 3） | §8.3 |
| 测试（先红后绿，§5） | 新增/修改 | `src/pty-manager.test.ts`（新增，T-PTYH\*：配额双上限 / 空闲回收 / 进程组清理含子进程（POSIX 与 win32 分支 mock）/ `node-pty` 缺失降级 / cwd 校验 / resize 钳制 / 输出透传（背压权威在 relay）/ 凭据环境剔除）；`src/socketio-client.test.ts`（修改，T-PTYB\*：`pty:*` 分发与回执、register `ptyAvailable`、断连全量回收） | TDD §4.1 |

#### controller-api（/pty 中继 / 令牌消费 / 归一化 / 生命周期）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/pty-relay.ts` | 新增 | `/pty` 命名空间中继服务（`io.of('/pty')`，结构先例 `mcp-proxy-registry.ts:74-148`；握手鉴权先例 cloud-controller `socketio-gateway.ts` `/worker`）：① `nsp.use` 握手期令牌消费——`handshake.auth.token`（不进 URL）→ Redis `getdel('pty:token:'+token)`（`oauth-flow.ts` 同款一次性消费，controller-api 首个 `getdel` 用例）→ claims 校验 → `socket.data` 绑定 `{userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId}`；无 token 或 `getdel` 返回 `null`（键不存在——伪造/过期/已消费三态在纯 `GETDEL` 下不可区分）**统一 `next(new Error('TOKEN_INVALID'))`** → 前端 `connect_error`（不区分三态防令牌存在性泄露（D22）；服务端结构化日志 `event: 'token_rejected'` + `reason: 'missing' | 'not_found_or_consumed'` 保留监控口径）；② **`pty:open` 校验 `ptyId === token.ptyId`**（PR #739 提醒 1，比 sessionId 校验更严）不匹配 `SESSION_MISMATCH` 拒绝并断开；连接内全部事件仅接受绑定 `ptyId`（其余 `PTY_NOT_FOUND` 幂等容忍）；③ 透明中继：浏览器 → agent-gear 定向 emit（`emitToController` 解析口径，自建 resolve-socket helper 不动存量三处复制，D21）；agent-gear 上行 `pty:started`/`pty:data`/`pty:exit`/`pty:error` → 绑定 socket 转发；④ `pty:data` 裸 `socket.on` 不逐条开 span（`socketio.ts:67-68` F11 豁免同款）；输入限速（超限丢块 + `RATE_LIMITED`）、输出写缓冲高水位（≤256KiB 溢出 `OUTPUT_DROPPED` 提示不重传）、单块 ≤64KiB（`maxHttpBufferSize` 16MB 内）；`pty:resize` 5..500/5..300 越界钳制；⑤ 审计：`component: 'audit'`（`workspace-service.ts:67-70` 先例）`action: 'pty.opened'/'pty.closed'` + 元数据（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`），**严禁击键与输出明文、令牌不入日志**（REDACT）；⑥ `closeBindings(reason)`（按 sessionId / controllerId / socket 批量关闭绑定连接并发 `pty:exit`）；`handleControllerDisconnect`/`handleSessionEnded` 收敛入口 | 提案 §3.2/§3.3/§5.2/§7.3；§8.3 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | ① `RegisterPayload`（:35-42）增 `ptyAvailable?: boolean`；register 落库白名单（:236-255 `findOneAndUpdate`）增 `ptyAvailable: payload.ptyAvailable === true`（严格布尔归一化，不可信载荷纪律；未上报写 false）；② 默认命名空间上报受理：`pty:started`/`pty:exit`/`pty:error`（`onEvent`）与 `pty:data`（**裸 `socket.on`**，F11 高频豁免同款）→ 交 `pty-relay` 按 `ptyId` 转发绑定浏览器 socket；③ 控制器断开清理链（:1096-1126）挂 `ptyRelay.handleControllerDisconnect(socket.id)`（关闭该控制器全部绑定 `/pty` 连接 + 审计收口） | 提案 §3.2/§4.1；F6/F8 |
| `servers/controller-api/src/models/controller.ts` | 修改 | schema（:4-19）增 `ptyAvailable: { type: Boolean, default: false }`（无索引） | 提案 §4.1 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | `handleControllerStopped`（:1628-1658 会话 ended 收敛点）与 `handleControllerDisconnect`（:1596-1626）挂钩 `ptyRelay.handleSessionEnded(sessionId)` / `handleControllerDisconnect`（会话 ended → 该会话全部 PTY 发 `pty:exit {reason: 'session_ended'}` + 进程回收 + 审计） | 提案 §5.2；F10 |
| `servers/controller-api/src/index.ts` | 修改 | `ptyRelay` 初始化（仿 `mcpProxyRegistry.setupNamespace()` :53-55 挂载点）与 gracefulShutdown 停止 | F7 |
| 测试（先红后绿） | 新增/修改 | `src/services/pty-relay.test.ts`（新增，T-PTYC\*：令牌一次性消费/复用/过期、`ptyId` 强绑定校验、限速与背压、resize 钳制、审计字段（零击键断言）、批量清理）；`src/services/socketio.test.ts`（修改：register `ptyAvailable` 归一化（未上报 false / 字符串拒绝）、上报受理转发、断连挂钩）；`src/services/acp-session-manager.test.ts`（修改：ended/disconnect 清理挂钩） | TDD §4.1 |

#### agent-api（准入 / 令牌签发 / 派生字段）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/pty-token.ts` | 新增 | 一次性令牌服务（仿 `oauth-flow.ts` `issueLoginTicket`/`consumeLoginTicket` :100-121 同款）：`issuePtyToken(claims)`——jti = `crypto.randomBytes(32).toString('hex')`（128bit+ 不可猜，令牌体即 jti 不引 JWT，提案 §4.2）→ `getRedisClient().set('pty:token:'+jti, JSON.stringify(claims), 'EX', 60)`，claims `{userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId}`；`ptyId = {sessionId}:{uuid}`；cwd = `session.worktreePath ?? session.cwd` 服务端锁定（`WritableSessionContext` 已含两字段）；审计 `component: 'audit'` `action: 'session.pty-token.issue'`（token 不入日志） | 提案 §3.3/§4.2；F1/F3；D1/D2 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 提案 §3.1：`type SessionPtyToken`（`SessionTerminal` 区 :364-415 后）；`type Session`（:283 区）增 `ptyAvailable: Boolean!`（`readOnlyReason` :333-335 同族派生字段注释）；`extend type Mutation`（:745 区）增 `createSessionPtyToken(sessionId: ID!)`（注释含错误语义逐字与 `BAD_USER_INPUT` 口径） | 提案 §3.1 |
| `servers/agent-api/src/graphql/schemas/controller.ts` | 修改 | `extend type Controller`（:47-50 区）增 `ptyAvailable: Boolean!`（注释：register 白名单归一化落库、缺省 false） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | ① `Session.ptyAvailable` resolver（仿 `readOnlyReason` :215-228：所属 `Controller.ptyAvailable === true && config.controllerApiPublicEndpoint !== ''` 派生，不落库；**必须留在 `sessionResolvers.Session`**（登记陷阱注释同款））；② `createSessionPtyToken` resolver（仿 `sendSessionMessage` :738-784 链）：`sessionService.findById`+`actorFilter` → `Session not found`；`assertSessionWritable`（:338-342，逐字 `session is ended`）；`context.workspaceAccess?.readOnly` → `session is ended`（全局工作区 developer，workspace-scope 插件不覆盖纯 Redis 写（F2），需显式检查 `github.ts:30` 先例）；`Controller.ptyAvailable` 校验 → `pty is not available`；`config.controllerApiPublicEndpoint` 缺失 → `pty endpoint is not configured`；通过后 `issuePtyToken` 返回 `SessionPtyToken`（endpoint = `config.controllerApiPublicEndpoint`）；错误透传扩 `SESSION_WRITE_ERROR_WHITELIST`（:34）增 `'pty is not available'` / `'pty endpoint is not configured'`（白名单外遮蔽 `internal error` 口径不变，D6） | 提案 §3.1/§3.3；F3/D5/D6 |
| `servers/agent-api/src/graphql/resolvers/controller.ts` | 修改 | `Controller` resolver map 增 `ptyAvailable`（lean 文档缺字段归一化 `?? false`，防存量文档缺字段崩非空字段——Mongoose 空值陷阱口径） | F5/D4 |
| `servers/agent-api/src/graphql/resolvers/index.ts` | 修改 | 登记守卫联动：`Session`（:85-87）/`Controller`（:100-104 spread）确认新字段 resolver 生效；`resolvers/index.test.ts` 增 `Session.ptyAvailable`/`Controller.ptyAvailable` resolve 为函数的守卫用例 | F5 |
| `servers/agent-api/src/models/controller.ts` | 修改 | schema 增 `ptyAvailable: { type: Boolean, default: false }`（镜像读模型；唯一写方 controller-api register 归一化） | 提案 §4.1 |
| 测试（先红后绿，§5） | 新增/修改 | `services/pty-token.test.ts`（新增，T-PTYT\*：claims 完整性、TTL 60s、一次性消费幂等、cwd 锁定）；`graphql/resolvers/session.test.ts`（修改，T-PTYG\*：准入矩阵逐字、派生口径、白名单遮蔽）；`graphql/resolvers/index.test.ts`（修改：登记守卫）；`graphql/schemas/session.test.ts` + `schemas/controller.test.ts`（修改，T-PTYSEQ1 先红） | TDD §4.1 |

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合，无计费、无管理面诉求（提案 §1.3）。

#### cloud-controller（零改动）

无改动。理由：PTY 经 controller-api `/pty` 与标准 Socket.IO 通道承载，与云电脑 `/worker` 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与；worker 镜像变更在 `deploy/images/worker`（§3.4），非 cloud-controller 服务代码）。

### 3.3 frontend

#### agent-web（入口 + 终端 Tab + 交互式终端面板）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/package.json` | 修改 | 增 `@xterm/xterm`、`@xterm/addon-fit`、`@xterm/addon-web-links`（与既有 `@xterm/headless@6.0.0` 同主版本对齐）、`socket.io-client@^4.8.3`（`tests/api`/`tests/e2e` 同版本先例）；`pnpm-lock.yaml` 随之更新 | 提案 §2.2/§6.2；F15 |
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION`（:149-289）选择集增 `ptyAvailable`（与 `readOnlyReason` 同族派生字段） | 提案 §3.1 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `CREATE_SESSION_PTY_TOKEN`（返回 `token/endpoint/ptyId/sessionId/controllerId/cwd/expiresAt` 全字段；命名与形态对齐 `SEND_SESSION_MESSAGE` :283-295 先例） | 提案 §3.1.3 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | `SessionData`（:751）增 `ptyAvailable?: boolean`；新增 `SessionPtyTokenData` | 提案 §3.1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | `pnpm run graphql:codegen` 再生成（禁止手改；`graphql:check` + `tsc -b` 门禁） | frontend-rules L1 |
| `apps/agent-web/src/stores/preview.ts` | 修改 | `PreviewTab` union（:31）增 `PreviewTerminalTab { id; kind: 'terminal'; ptyId; title }`；`PreviewAction` 增 `openTerminal`；`reduceTabs`（:61-146）增 terminal 分支（多终端独立标签、关 Tab 回收、关闭活跃 Tab 回落邻居口径复用）；`PreviewStoreApi` 增 `openTerminal` | F16；D17 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` | 修改 | kind dispatch（:82-96）增 `kind === 'terminal'` → `InteractiveTerminalPanel`（**懒加载 seam 仿 `ReviewPanelLazy` :179-194**，xterm 重量级包按需加载）；终端 Tab 不渲染文件状态栏 | F16 |
| `apps/agent-web/src/components/session/preview/PreviewTabBar.tsx` | 修改 | `tabLabel`（:21-26）增 terminal 分支（「终端 1」/「终端 2」）；`data-tab-kind` 透出 | F16 |
| `apps/agent-web/src/components/session/InteractiveTerminalPanel.tsx` | 新增 | 交互式终端面板（单 Tab 单终端，**每 Tab 自持一条 `/pty` 连接与令牌**（PR #739 提醒 1））：`@xterm/xterm` Terminal + `addon-fit`（ResizeObserver 自动 fit）+ `addon-web-links`；`socket.io-client` 连接令牌下发 `endpoint` 的 `/pty` 命名空间（`auth: { token }`、**`reconnection: false`**——令牌一次性，自动重连必被拒（统一 `TOKEN_INVALID`，D22），断线即提示重开，D16）；`pty:open {ptyId, cols, rows}` → `pty:started` 就绪 / `onData` → `pty:data`（base64）/ `pty:resize`（fit 回调）/ 关 Tab `pty:close`；消费 `pty:data`（写入 xterm）、`pty:exit`（展示退出码/信号 + `reason`（`idle_timeout`/`session_ended`）提示）、`pty:error`（错误码文案映射：上限/能力缺失/超速/输出丢弃）；断线提示条（`connect_error`/`disconnect`）+「重新开启」引导（重新申请令牌建新连接）；复制粘贴（选区复制 + 粘贴快捷键）；卸载时 `dispose` 终端 + 断连 + `pty:close` 兜底 | PRD 功能点 1/2/3/4；提案 §5.6 |
| `apps/agent-web/src/lib/terminal-theme.ts` | 修改 | 终端主题唯一出处扩**明暗双态**（提案 §6.1 A：随应用主题）：新增交互式终端双态主题（16/256 色阶明暗变体 + xterm `ITheme` named-keys 适配器 `toXtermTheme(isDark)`，复用既有 `paletteColor` 256 色映射）；**既有 `TERMINAL_THEME` 固定深黑（#682 口径）零改动**，两套并存互不干扰；组件零硬编码色值（`ui-ux-standards.test.ts` 门禁） | 提案 §6.1；F18；D15 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | ① 桌面工具栏（:511-714）增「终端」图标按钮（icon-button 惯例 `variant="ghost" size="icon"` + `aria-label="终端"` + lucide `SquareTerminal` 类图标，仿 :604-615）；② 移动端溢出菜单（:379-510）增 `DropdownMenuItem`；③ `SessionHeaderProps`（:54-112）增 `onOpenTerminal?` 与 `ptyAvailable`；`ptyAvailable === false` 置灰 + Tooltip 原因（「当前控制器不支持交互式终端」/「会话无写权限」，能力门控先例 `showFork` :126） | PRD 功能点 1/5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | `handleOpenTerminal`：调 `CREATE_SESSION_PTY_TOKEN` → `getPreviewStore(id).openTerminal(...)` + 切分屏（`setSplitModeState`，复用 review 深链打开分屏 :438-461 先例）；**多 Tab = 多次申请令牌**（每个 Tab 独立 `ptyId`/连接，PR #739 提醒 1）；达到上限 2 时新建入口置灰提示（PRD 功能点 3）；unmount 清理链（:479-484）随 `destroyPreviewStore` 自然回收（面板卸载即断连关终端） | PRD 功能点 1/3；D17 |
| 测试（先红后绿，§5） | 新增/修改 | `stores/__tests__/preview.test.ts`（修改：terminal tab 增删/上限/回落）；`InteractiveTerminalPanel.test.tsx`（新增，T-PTYW\*：事件编排 mock socket、断线提示、退出码、错误码文案、重开一次性令牌）；`InteractiveTerminalPanel.browser.test.tsx`（新增，T-PTYWB\*：真实 fit/ResizeObserver、窄视口 `expectNoHorizontalOverflow`、明暗主题切换）；`SessionHeader.test.tsx`（修改：按钮显隐/置灰/Tooltip、移动端菜单项）；`__tests__/SessionView.pty.test.tsx`（新增：多 Tab 各自申请令牌、上限置灰） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：管理后台无会话对话场景（PRD 目标页面均在 agent-web 会话页）。

### 3.4 infra（镜像 / 部署 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| worker 镜像 | `deploy/images/worker/Dockerfile`（:59-62）apt 增编译工具链 `python3 make g++`（node-gyp 兜底；node-pty 预编译 binary 覆盖时无需编译但保留工具链，PR #739 提醒 2） |
| 装包放行 | `deploy/images/worker/entrypoint.sh` 两处 `pnpm add -g agent-gear@$latest`（`update_agent_gear()` :288 与 `auto_update_loop` 自更新安装路径）显式放行 node-pty 构建脚本：`--allow-build=node-pty`（pnpm ≥10 默认拦截依赖构建脚本（F14），`pnpm add -g` 无项目上下文 `allowBuilds` 不生效）；若目标 pnpm 版本不支持该旗标，降级方案为安装 cwd 写入 `pnpm-workspace.yaml` `allowBuilds: { node-pty: true }` 后安装；冒烟验证 `agent-gear` register 上报 `ptyAvailable: true`（PR #739 提醒 2） |
| 文档 | `deploy/images/worker/BUILD.md` 增 node-pty 编译/放行与 `ptyAvailable` 验证口径（`runuser -l worker` 下 `node -e "import('node-pty')"`） |
| 迁移 | **零 Mongo 迁移**（`controllers.ptyAvailable` 为字段级增量 + 默认 false + resolver `?? false` 归一化，无索引无回填；PTY 无落库实体，§6） |
| Aspire | 编排零变更（无新容器、无新 env 注入；`CONTROLLER_API_PUBLIC_WS_ENDPOINT` 既有配置复用） |
| 日志 | `component: 'pty'`（controller-api 中继/审计）、`component: 'pty-manager'`（agent-gear）、`component: 'audit'`（开闭元数据）；`pty:open`/`pty:started`/`pty:exit`/`pty:error`/令牌签发/拒绝 `info`/`warn`/`error` 各至多一次；`pty:data` **零日志**（高频通道 debug 级也不记内容）；错误进 `err` 字段；**击键与输出明文零日志、令牌不入日志（REDACT，`contracts/observability.md` §6）** |
| 链路 | span 只开连接生命周期（握手）与 `pty:open`/`pty:close` 批次（`pty:data` 不逐块开 span，`socketio.ts:67-68` F11 豁免同款，以字节量属性记数）；`auth.traceparent` 沿用 T-OBS13；Socket.IO 回调入口显式 `runWithLogContext`（backend-rules 口径） |
| 指标 | `pty opened/closed` 计数（按 controllerId）、并发 PTY 数、令牌签发/拒绝计数（按原因）、`PTY_UNAVAILABLE`/`SPAWN_FAILED`/`RATE_LIMITED`/`OUTPUT_DROPPED`/`IDLE_TIMEOUT` 计数、`ptyAvailable=false` 占比（日志聚合即可得出） |
| 环境变量 | **零新增**（D 系列阈值取代码常量：令牌 TTL 60s、单会话 2、单控制器 8、空闲 30min、限速与高水位 256KiB、resize 钳制 5..500/5..300）；`CONTROLLER_API_PUBLIC_WS_ENDPOINT` 复用（缺失报 `pty endpoint is not configured`） |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/pty-terminal.test.ts` | 新增 | API-PTY\* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261209-feat-web-terminal-api-spec.md]]） | 提案 §8 |
| `tests/api/src/agent-api/` fake controller 扩展 | 修改/新增 | fake `pty:*` 应答（`pty:open` → `pty:started` 回执、`pty:data` echo 变体、`pty:exit`/`pty:error`（`PTY_LIMIT_*`/`PTY_UNAVAILABLE`/`SPAWN_FAILED`）发射 helper、不应答/慢应答变体；register 带/不带 `ptyAvailable` 两形态）；`/pty` 浏览器侧 Socket.IO 客户端 helper（携令牌握手、事件捕获）；对齐 `worktree.test.ts` 应答模式与 `session-queue.test.ts:180-270` `FakeController` 变体样板 | api-spec §2.3 |
| `tests/e2e/src/pty-terminal.spec.ts` | 新增 | E2E-PTY1 交互式终端黄金路径（入口 → 开 Tab → 输入回显 → 关 Tab 回收，fake controller 驱动）；共 ≤1 条（`isolated` project，对齐 `session-chat.spec.ts` fake controller 样板） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测 + `apps/agent-web` unit/browser 全绿（§5 回归行；#682 只读终端流零回归为红线） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`schemas/session.test.ts` + `schemas/controller.test.ts` T-PTYSEQ1）→ Phase 0 先红（schema 未改即红）。
  - `PtyManager`（T-PTYH\*）→ Phase 1 先红：配额双上限、空闲回收定时器、进程组清理（POSIX TERM→KILL 与 win32 `taskkill /T /F` 分支）、`node-pty` 缺失降级（动态 import 抛错 → `ptyAvailable: false` 不阻塞）、cwd 存在性校验、resize 钳制、输出逐块透传（背压唯一权威在 relay）、凭据环境剔除。
  - socketio-client（T-PTYB\*）→ Phase 1 先红：`pty:*` 分发/回执、register `ptyAvailable`、断连/`shutdown`/`reconcile` 三链全量回收。
  - pty-relay（T-PTYC\*）→ Phase 2 先红：GETDEL 一次性消费（缺失/伪造/过期/复用统一 `TOKEN_INVALID`、服务端 `reason` 日志分区，D22）、**`ptyId === token.ptyId` 强绑定**（跨 ptyId `SESSION_MISMATCH` 断开）、限速/背压/钳制、审计零击键、按 session/controller 批量清理。
  - agent-api（T-PTYT\*/T-PTYG\*）→ Phase 3 先红：claims/TTL/一次性、准入矩阵逐字（`Session not found` / `session is ended`（只读六场景照拒、`WORKGROUP_MEMBER_FAILED` 非 resume 例外照拒）/ `pty is not available` / `pty endpoint is not configured`）、全局工作区只读角色、cwd 锁定（`worktreePath ?? cwd` 两形态）、派生口径（endpoint 缺失 → false）。
  - 前端（T-PTYW\*/T-PTYWB\*）→ Phase 4 先红：事件编排（open→started→data→exit）、断线提示与重开引导、`ptyAvailable=false` 门控、多 Tab 独立令牌（每 Tab 恰一次 `CREATE_SESSION_PTY_TOKEN`）、上限置灰、明暗双态主题、窄视口溢出。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如 PtyManager 先落单机生命周期，背压细节后置）。
- **重构**：全绿后收敛单一来源——进程树清理收口 `killProcessTree`（不复制 taskkill 分支）、错误码/文案收口常量表（`pty-errors.ts` 同族）、前端错误码→文案映射单源（组件零散落）、主题双态从 `terminal-theme.ts` 单源导出。**RED 状态不重构。**
- **既有基线零回归**：`#682` 只读终端流断言（`TerminalCard`/`TerminalOutput`/`useSessionTerminals` 既有用例）不改一字；`register` 载荷加性扩展后回看 `socketio.test.ts` T-S1/T-S2 白名单断言不破坏（未上报字段不写库口径不变）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 6 文件），实现期**以代码为准回写**（把预对齐标注核对为代码事实，字段/事件名与实现逐字核对）：

- **30-控制器**（`00-上下文概览.md`「交互式 PTY 执行侧（PtyManager）」节 + `01-聚合与实体.md`「`Controller.ptyAvailable`」字段）：register `ptyAvailable` 白名单归一化（严格布尔、缺省 false）、`ptyAvailable ≠ terminal.stream` 口径陷阱、进程树清理 POSIX/Windows 双口径（PR #739 提醒 3）→ 按实现核对回写。
- **50-会话与交互**（`00-上下文概览.md`「会话内嵌交互式终端（用户 PTY）」节 + `01-聚合与实体.md`「PTY 无落库实体」）：`pty:*` 领域事件载荷、`/pty` 通道生命周期与清理触发点、**一连接一令牌一 ptyId 强绑定**（PR #739 提醒 1 随实现回写）、审计红线（仅开闭元数据）→ 核对回写。
- **02-上下文地图.md / 01-通用语言-术语表.md**：Redis 一次性令牌（`pty:token:{jti}` GETDEL）、浏览器直连 controller-api Socket.IO 集成方式、交互式 PTY 术语 → 核对回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **PTY**（interactive PTY terminal）：`T-PTYSEQ/PTYH/PTYB/PTYC/PTYT/PTYG/PTYW/PTYWB*` 单测 / `API-PTY*` API 集成 / `E2E-PTY1` E2E；已检索全仓无编号冲突。方法组合沿用「fake controller 全链路 stub + 真实 Mongo/Redis」分层覆盖（Test Pitfalls：fake 需带延迟/不应答变体暴露竞态；E2E 与 API 串行）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-PTYSEQ1 | schema 双写守卫 | 契约↔`schemas/session.ts`/`schemas/controller.ts` 双向同现（`SessionPtyToken` 字段集、`Session.ptyAvailable`/`Controller.ptyAvailable`、`createSessionPtyToken` 签名）；**先红** |
| 单测（PtyManager） | T-PTYH1 | 探测与降级 | 动态 import 失败/异常 → `ptyAvailable: false`、启动零阻塞、上报值与探测一致 |
| 单测 | T-PTYH2 | 拉起与 cwd | 登录 Shell 选择（`$SHELL`/`/bin/bash`/PowerShell）；cwd = 平台锁定值、不存在 → `SPAWN_FAILED`；**不接受客户端目录** |
| 单测 | T-PTYH3 | 配额 | 单会话 >2 → `PTY_LIMIT_SESSION`；单控制器 >8 → `PTY_LIMIT_CONTROLLER`；关闭后释放名额 |
| 单测 | T-PTYH4 | 空闲回收 | 30min 无输入 → `pty:exit {reason:'idle_timeout'}` + 进程回收；有输入重置计时 |
| 单测 | T-PTYH5 | 进程树清理 | POSIX `detached` 进程组 `SIGTERM`→5s 存活探测→`SIGKILL`（含子进程）；win32 `taskkill /PID /T /F` + `process.kill` 兜底（mock 平台分支，PR #739 提醒 3） |
| 单测 | T-PTYH6 | resize 与输出透传 | 5..500/5..300 越界钳制；跨 tick 输出逐块 base64 透传（背压唯一权威在 relay，执行侧不伪高水位）；`SECRET_ENV_KEYS` 剔除 |
| 单测（socketio-client） | T-PTYB1~2 | 命令族与生命周期 | `pty:open/data/resize/close` 分发 + `pty:started/data/exit/error` 上报（payload 守卫）；register `ptyAvailable`；**disconnect/shutdown/reconcile 三链全量回收**（与 ACP 进程 reconcile 反口径） |
| 单测（controller-api） | T-PTYC1 | 令牌消费 | GETDEL 一次性：**缺失/伪造/过期/复用四形态统一 `TOKEN_INVALID`**（客户端逐字一致、`TOKEN_USED`/`TOKEN_EXPIRED` 区分码不得出现，D22）；服务端日志 `reason: 'missing' | 'not_found_or_consumed'` 分区；claims 绑定 socket.data |
| 单测 | T-PTYC2 | ptyId 强绑定 | `pty:open` 的 `ptyId !== token.ptyId` → `SESSION_MISMATCH` + 断开（跨会话/跨 Tab 全拒绝）；连接内异 `ptyId` 事件 `PTY_NOT_FOUND` 幂等（PR #739 提醒 1） |
| 单测 | T-PTYC3 | 中继与传输 | open→started→data 双向 base64 保真（块边界切断重组）；resize 钳制；高频 `pty:data` 零 span（F11 口径） |
| 单测 | T-PTYC4 | 限速与背压 | 输入超速丢块 + `RATE_LIMITED`；**按浏览器 socket 真实写缓冲水位**输出 >256KiB → `OUTPUT_DROPPED`（只提示一次、丢弃、连接不断、低水位恢复）；单块 ≤64KiB |
| 单测 | T-PTYC5 | 清理与审计 | `pty:close`/自然退出/会话 ended/断连四触发点收敛；审计仅 `pty opened`/`pty closed` 元数据（**断言零击键/零输出内容字段**、令牌 REDACT） |
| 单测（register） | T-PTYC6 | 归一化 | `ptyAvailable === true` 才落 true；字符串/缺省 → false（不可信载荷白名单纪律，T-S1/T-S2 同款） |
| 单测（agent-api 令牌） | T-PTYT1~2 | 令牌服务 | claims 七字段完整、TTL 60s、jti 128bit+ 不可猜；**cwd 锁定 `worktreePath ?? cwd` 两形态**；消费一次性幂等 |
| 单测（GraphQL） | T-PTYG1 | 准入矩阵 | 非归属 `Session not found` 逐字；只读六场景 `session is ended` 逐字（**`WORKGROUP_MEMBER_FAILED` 照拒**，仅 resume 例外）；全局工作区 developer `session is ended` |
| 单测 | T-PTYG2 | 门控与派生 | `ptyAvailable=false`/未上报 → `pty is not available`；缺 `CONTROLLER_API_PUBLIC_WS_ENDPOINT` → `pty endpoint is not configured`；`Session.ptyAvailable` 派生（controller false / endpoint 缺失 → false）；白名单外错误遮蔽 `internal error` |
| 单测 | T-PTYG3 | 登记守卫 | `resolvers/index.test.ts`：`Session.ptyAvailable`/`Controller.ptyAvailable` resolve 为函数（登记陷阱） |
| 前端（unit） | T-PTYW1~2 | 面板事件编排 | open→started→data→exit 全编排（mock socket）；断线提示 + 重开引导（重开重新申请令牌，旧连接不复用）；退出码/`reason` 展示；错误码文案映射 |
| 前端 | T-PTYW3 | 入口与多标签 | `ptyAvailable=false` 置灰 + Tooltip；多 Tab **各自恰一次**令牌申请（PR #739 提醒 1）；上限 2 置灰；关 Tab 断连回收 |
| 前端 | T-PTYW4 | 主题 | 明暗双态随 `useIsDark` 切换（xterm `ITheme` 适配器）；组件零硬编码色值（`ui-ux-standards.test.ts` 同门禁） |
| 前端（browser） | T-PTYWB1~2 | 交互与溢出 | 真实 xterm fit/ResizeObserver 自适应、复制粘贴；窄视口/超长输出 `expectNoHorizontalOverflow`；暗/亮主题切换渲染稳定 |
| API 集成 | API-PTY\* | 见独立 spec | [[20261209-feat-web-terminal-api-spec.md]] §4（API-PTY1~20） |
| E2E | E2E-PTY1 | 黄金路径 | 入口 → 开终端 Tab → 输入回显 → 关 Tab 进程回收（`isolated`，fake controller） |
| 回归 | 既有全量 | 零回归 | #682 只读终端流（`TerminalCard`/`TerminalOutput`/`useSessionTerminals`/`cancelSessionTerminal`）逐字不变；`register` 白名单既有断言（T-S1/T-S2）不破坏；`sessionterminals`/`acpmessages` 零新写入（零污染红线） |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261209-feat-web-terminal-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `controllers.ptyAvailable` | controller-api 唯一写方（register 白名单归一化）；agent-api 只读 | 不存在 | `Boolean, default false`（两侧模型镜像：`controller-api/src/models/controller.ts` + `agent-api/src/models/controller.ts`）；严格布尔归一化 `payload.ptyAvailable === true`；旧版 agent-gear / 未上报缺省 false；无索引 | **无迁移**（字段级增量 + 默认值 + resolver `?? false` 归一化，存量文档缺字段天然 false） |
| Redis `pty:token:{jti}` | agent-api 写（签发）/ controller-api 读销（GETDEL） | 不存在 | claims `{userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId}`；`SET ... EX 60` 一次性消费；令牌体即 jti（`crypto.randomBytes(32).hex`） | 无（TTL 自清理，无残留） |
| `sessionterminals` / `acpmessages` / 其它 | 不变 | 不变 | **零触达**（交互式 PTY 不落库：不写 `sessionterminals`（#682 唯一写方口径不变）、不写 `acpmessages`、不产生消息/历史/回放存储，提案 §4.1） | 无 |
| PTY 实体 | — | — | **无落库实体**（配额/空闲计数在 agent-gear 进程内权威维护，不引入分布式计数，提案 §4.2） | 无 |

**迁移执行顺序**：

1. `controllers.ptyAvailable` 字段增量（controller-api + agent-api 双侧模型同批落地，controller-api 先发（§7.1）使字段先有写方）。
2. **本需求零 Mongo 迁移**（无需 `ensureIndex`/回填；若实现期发现需要按 `origin/main` 迁移目录最大编号 +1 顺延并注册 `src/index.ts` `runMigrations` 清单——现最大编号 036（`036-session-checkpoints.ts`），下一位 037）。
3. Redis 令牌键随发布即时可用（agent-api 签发 + controller-api 消费同批 Phase 2/3 联调）。
4. 前端（Phase 4）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 四处落地与实现双写全等，T-PTYSEQ1 先红后绿）；全量单测 + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `pnpm --dir apps/agent-web run graphql:check` 全绿（servers 包无 lint 脚本，以 `tsc` build 为准）；`CONTROLLER_API_PUBLIC_WS_ENDPOINT` 部署配置确认（缺失仅影响 PTY 入口，报 `pty endpoint is not configured`）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-gear + worker 镜像**（PtyManager + `ptyAvailable` 上报 + register 增量；旧平台忽略新字段零行为变化；镜像含编译工具链与 `--allow-build=node-pty`（PR #739 提醒 2））；
   2. **controller-api**（`/pty` 命名空间 + 令牌消费 + `ptyAvailable` 归一化落库 + 清理挂钩；旧 agent-api 不签发令牌即无流量，旧 agent-gear 不上报 `ptyAvailable` 缺省 false）；
   3. **agent-api**（`createSessionPtyToken` + `Session/Controller.ptyAvailable`；对旧 controller-api 提前发布时 `/pty` 不存在，浏览器连接被拒（前端报错提示），故先于前端即可）；
   4. **agent-web**（入口/Tab/面板 + 新 GraphQL 字段消费；**对旧 agent-api 请求 `ptyAvailable` 会报错，必须最后发**）。
3. **无灰度开关**：入口由用户显式操作触发，PTY 为临时交互通道；止损即版本回退（§7.2）。
4. **验证冒烟**：① 云电脑 worker 开终端：输入 `pwd` 落 `worktreePath ?? cwd`、`vim`/彩色 ANSI/`Ctrl+C`/缩放正常、register 上报 `ptyAvailable: true`；② 缺 `node-pty` 本地控制器：启动正常、`ptyAvailable: false`、按钮置灰 Tooltip 正确；③ 多 Tab（≤2）互不串扰、第 3 个置灰；④ 关 Tab/会话结束/断连/空闲后 `ps` 无残留 shell（无僵尸进程）；⑤ 只读六场景/全局工作区 developer 拿不到令牌（`session is ended` 逐字）；⑥ #682 只读终端流零回归；⑦ 令牌复用被拒（`TOKEN_INVALID` 统一码）。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api → controller-api → agent-gear/镜像（与发布相反；**前端必须先退**——旧 agent-api 无 `ptyAvailable` 字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无入口无请求（零影响）；新 agent-gear + 旧 controller-api：register 多余 `ptyAvailable` 被白名单丢弃（T-S2 口径）、`pty:*` 命令无人下发（无副作用）；旧 agent-gear + 新 controller-api：`ptyAvailable` 缺省 false、令牌可签发但前端入口置灰；新 agent-web + 旧 controller-api：`/pty` 连接被拒 → 前端断线提示（回退 agent-web 即恢复）。
- **数据兼容**：`controllers.ptyAvailable` 回退后无人消费，留字段无害；Redis 令牌键 TTL 60s 自清理；无迁移无数据回滚负担。
- **运行期止损**：无独立开关；紧急静默回退 agent-web 即切断入口（进行中 PTY 随断连自动回收，无残留）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'pty'/'pty-manager'/'audit'`；`pty opened/closed`（元数据）、令牌签发/拒绝（按原因）、`pty:error`（按错误码）`info`/`warn`/`error` 各至多一次；`pty:data` 零日志；错误进 `err`；**击键与输出明文零日志、令牌不入日志（REDACT）**。
- **指标口径**（提案 §7.3）：`pty opened/closed` 计数与并发数、令牌签发/拒绝计数（按 `session is ended`/`pty is not available`/`pty endpoint is not configured`）、`PTY_UNAVAILABLE`/`SPAWN_FAILED`/`RATE_LIMITED`/`OUTPUT_DROPPED`/`IDLE_TIMEOUT` 计数、`ptyAvailable=false` 占比。
- **告警口径**：① `TOKEN_INVALID` 拒绝突增（按服务端日志 `reason` 分区甄别重放攻击/前端重连缺陷/伪造探测，D22）；② `SPAWN_FAILED` 突增（镜像 shell/目录异常）；③ `PTY_UNAVAILABLE` 突增（node-pty 装包失败——结合 worker 自更新日志定位 `--allow-build` 放行）；④ `OUTPUT_DROPPED` 突增（背压不足/慢消费者）；⑤ `pty opened` 与 `pty closed` 差值持续非零（回收泄漏——进程数指标交叉验证）。
- **不变量看护**：审计零击键/零输出内容；令牌一次性（无二次消费成功）；cwd 恒为 `worktreePath ?? cwd`（无客户端目录）；断连/会话结束必回收（无僵尸进程）；`sessionterminals`/`acpmessages` 零新写入。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| `CONTROLLER_API_PUBLIC_WS_ENDPOINT` | agent-api | 复用（**PTY 前置依赖**） | `''` | 浏览器可达 controller-api Socket.IO 地址（`SessionPtyToken.endpoint`）；缺失签发报 `pty endpoint is not configured`（config/index.ts:67 既有） |
| — | — | **无新增** | — | 令牌 TTL 60s、单会话 2、单控制器 8、空闲 30min、高水位 256KiB、单块 64KiB、resize 5..500/5..300、进程组 TERM→5s→KILL 均取代码常量（提案冻结值）；如后续需运行期调整再按 UPPER_SNAKE_CASE 补 env |
| `MONGODB_URI` / `REDIS_URL` | agent-api / controller-api | 复用 | — | `controllers.ptyAvailable` 落库 / `pty:token:*` 令牌键 |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | agent-api 写链：`assertSessionWritable`（session.ts:338-342，非归属 `Session not found`）→ `assertControllerWritable`（:345-351，统一逐字 `'session is ended'`）；`SessionReadOnlyReason` 六场景（:178-185）由 `resolveReadOnlyReason`（:377-441）判定；**`WORKGROUP_MEMBER_FAILED` 仅 `resume` 例外**（`resumeLocked` :1371-1377），`cancelSessionTerminal`/`cancelGeneration` 均照拒（:1802/:1324）→ PTY 属写路径照拒 |
| F2 | 全局工作区只读：`context.readOnly = type === 'global' && role === 'developer'`（auth.ts:83）；集中拦截在 `applyWorkspaceScope` Mongoose 插件（workspace-scope.ts:134-139，`WORKSPACE_READ_ONLY_MESSAGE = 'global workspace is read-only'` workspace-context.ts:114）——**纯 Redis 令牌签发不落 Mongo，插件不触发**，需显式 `context.workspaceAccess?.readOnly` 检查（`github.ts:30` 先例） |
| F3 | 一次性令牌先例：`oauth-flow.ts` `issueLoginTicket`/`consumeLoginTicket`（:100-121）——`crypto.randomBytes(32).toString('hex')`（:69-71）、`SET ... EX 60`（`LOGIN_TICKET_TTL_SECONDS = 60` :5）、`getdel` 一次性消费返回 null；`SESSION_WRITE_ERROR_WHITELIST`（resolvers/session.ts:34）现仅 `'session is ended'`，白名单外遮蔽 `internal error` |
| F4 | `CONTROLLER_API_PUBLIC_WS_ENDPOINT`（config/index.ts:67 `controllerApiPublicEndpoint`）现仅 `cloud-host-service.ts:218/:449` 消费；浏览器可达 endpoint 下发**无先例**（`gateway-endpoint.ts:14-30` 是「唯一拼接出处、禁止二次拼接」先例）→ `SessionPtyToken.endpoint` 直接透出该配置值 |
| F5 | 契约双写守卫：`schemas/session.test.ts`（`enumValues`/`objectFields`/`mutationFields`/`describeField` 双向比对）+ `schemas/controller.test.ts`（`CONTRACT_PATH` = `contracts/agent-controller.graphql`）；**resolver 登记陷阱** `resolvers/index.ts:85-87`（Session）/:100-104（Controller 三模块 spread）+ `resolvers/index.test.ts` 登记守卫先例；派生字段先例 `Session.readOnlyReason`（schemas :333-335 / resolvers :215-228） |
| F6 | controller-api register 白名单归一化：`RegisterPayload`（socketio.ts:35-42）+ `findOneAndUpdate` 落库（:236-255，仅拷贝具名字段，未上报字段写 `undefined` 不落库）；T-S1/T-S2 测试锁「扩展载荷持久化 / 旧载荷不写未报字段」口径；`Controller` 模型（models/controller.ts:4-19）无 `ptyAvailable` |
| F7 | Socket.IO namespace 先例：`/mcp-proxy`（mcp-proxy-registry.ts:74-148，`io.of` + `nsp.use` 中间件）；**浏览器握手 token 鉴权先例**在 cloud-controller `/worker`（socketio-gateway.ts:204-208 `handshake.auth.token` 优先防 URL 泄露、:410-486 `nsp.use` 鉴权拒绝 `INVALID_TOKEN`/`RATE_LIMITED`、SlidingWindowRateLimiter :141-198）；controller-api 当前**无浏览器直连 Socket.IO**（agent-web 实时面全 SSE `EventSource` + `?token=`，useSessionStream.ts:37-39）→ `/pty` 为首个浏览器直连命名空间 |
| F8 | 高频通道豁免：`socketio.ts:67-68`（`acp:message`/`port-forward:data`/`heartbeat` 裸 `socket.on` 不逐条开 span）；`maxHttpBufferSize: 16MB`（index.ts:50）为传输上限 |
| F9 | `emitToController` 三处复制（worktree-service.ts:20-30 / gateway-relay.ts:291-299 / session-command.ts:349-367：Controller→keyId→Redis `session:<keyId>`→socket）；结果键模式 `redis.set(key, JSON, 'EX', 60)`（worktree-service.ts:96-124）；`getdel` 在 controller-api 尚无用例（先例在 admin-api `auth-ticket.ts:46-49` / agent-api `oauth-flow.ts`） |
| F10 | 会话收敛点：`handleControllerStopped`（acp-session-manager.ts:1628-1658，`acp:stopped` → 写 `ended` + `publishStatus`）；控制器断连清理链（socketio.ts:1096-1126）→ `handleSocketDisconnect`（acp-session-manager.ts:1660-1668）→ per-session `handleControllerDisconnect`（:1596-1626）→ 会话 ended 挂钩点 |
| F11 | agent-gear register 载荷字面量（socketio-client.ts:649-656：`key/hostname/version/resumeToken/homeDir/platform`，无能力字段）；命令族分发模式（:1869-1962 `git:*` → `:result` 带 `requestId`）；payload 守卫 `safeStringify` warn 忽略惯例（:1565-1568）；会话 cwd 由命令载荷携带（`AcpStartPayload.cwd` :206） |
| F12 | Windows 进程树清理三处先例：`AcpSpawner.stop()`（spawner.ts:152-174：win32 `execFile('taskkill', ['/PID', pid, '/T', '/F'])` + `process.kill(pid)` 兜底；POSIX `process.kill(-pid)` SIGTERM→5s 存活探测→SIGKILL；`detached: true` 进程组 :98）；`index.ts:96-113` shutdown 同款；socketio-client :1586-1599 `acp:stop` 兜底同款 |
| F13 | 断连语义分野：agent-gear `socket.on('disconnect')`（:2251-2263）对 ACP 进程**不杀**（`acp:reconcile` :2153-2207 重连恢复）→ PTY 反口径（交互通道断连即全量回收，domain `50-会话与交互/00-上下文概览.md:242`「Socket 断开一律 SIGTERM→SIGKILL」） |
| F14 | worker 镜像：Dockerfile :59-62 **无编译工具链**（仅 ca-certificates/curl/gnupg/git/gh/procps/sudo）；entrypoint.sh `update_agent_gear()` :288 `run_as_worker_exec "$PNPM_CMD" add -g "agent-gear@$latest"` + `auto_update_loop` 同款自更新安装；pnpm 钉 **12.16.1**（entrypoint :72 / package.json:4）；pnpm ≥10 拦截依赖构建脚本、仓库口径 `pnpm-workspace.yaml allowBuilds`（`packages/agent-controller/pnpm-workspace.yaml` 现 `esbuild/fsevents`）——**`pnpm add -g` 在任意 cwd 无项目上下文，allowBuilds 不生效** |
| F15 | agent-web 依赖现状：仅 `@xterm/headless@6.0.0`（package.json:29）；**无** `@xterm/xterm`/`addon-fit`/`addon-web-links`/`socket.io-client`（后两者仅存在于 `tests/api`/`tests/e2e`，`^4.8.3`）；无任何 WebSocket 客户端 |
| F16 | Tab 体系：`stores/preview.ts` `PreviewTab` union（:31 `kind: 'file' \| 'review'`）、`reduceTabs`（:61-146，关闭活跃 Tab 回落邻居 :135-137）、`getPreviewStore/destroyPreviewStore/usePreviewStore`（:204/:214/:225，手写 `useSyncExternalStore` 非 zustand）；PreviewPane kind dispatch（:82-96）+ 重量组件懒加载 seam `ReviewPanelLazy`（:179-194）；PreviewTabBar `tabLabel`（:21-26） |
| F17 | SessionHeader：`SessionHeaderProps`（:54-112 回调可选即渲染）；桌面工具栏（:511-714，icon-button `variant="ghost" size="icon"` + `aria-label` + lucide `size-3.5`，:604-615）；移动端溢出菜单（:379-510 `DropdownMenuItem`）；能力门控先例 `showFork`（:126） |
| F18 | 终端主题单源：`lib/terminal-theme.ts` `TERMINAL_THEME` **固定深黑**（:22-43，模块注释「终端区域固定深色与 UI 明暗解耦」）+ `paletteColor` 256 色阶（:63-80）+ `resolveCellColors`（:95-133）；`ui-ux-standards.test.ts` 禁组件硬编码色值 → 提案 §6.1「明暗双态」需 theme 文件统一新增双态变体，#682 既有主题零改动 |
| F19 | `Session.status` 六态（models/session.ts:23：creating/connecting/idling/running/disconnected/ended）；`Session.cwd`/`worktreePath`（:26-27）、`controllerId`（:20）；`WritableSessionContext` 含 `cwd`/`worktreePath`（session.ts:187-198）→ cwd 锁定计算现成 |
| F20 | tests/api 基建：fake controller register auto-ack（`session.test.ts:196-212`）、`FakeController` 变体（`session-queue.test.ts:180-270`，`startDelayMs`）、`openSse`（`acp-baseline-fix.test.ts:160-192`）、`watchRedis`（`session-experience-support.ts:402-445`）、`createFrontUser`（`support/front-users.ts:117-150`）、只读夹具（`session-readonly.test.ts:51-405`）；测试编号空间 `T-PTY*/API-PTY*/E2E-PTY*` 全仓检索无冲突 |
| F21 | 审计先例：`workspace-service.ts:67-70` / `tenant-member-service.ts:25-28`（`logger.info({ component: 'audit', action, operator, tenantId, target }, '... audit')` 元数据形态）；敏感值只记 `valueType/valueLength` 口径（session-command.ts:644-655） |
| F22 | #682 只读终端流边界：`SessionTerminal` 模型（`models/session-terminal.ts`）+ schema（schemas/session.ts:364-415）+ `cancelSessionTerminal`（session.ts:1788+）+ 前端 `TerminalCard`/`TerminalOutput`/`terminal-buffer.ts`（`@xterm/headless` 动态 import）——**唯一写方 controller-api 口径不变，全链零触碰** |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 令牌服务落 `services/pty-token.ts`（仿 `oauth-flow.ts` 形态）：jti `crypto.randomBytes(32).hex`、claims 七字段、`SET ... EX 60`、消费方 `getdel` 一次性；令牌体即 jti 不引 JWT | F3；提案 §4.2（JWT 无法一次性消费/即时撤销）；复用 OAuth one-time ticket 先例减少新形态 |
| D2 | cwd 服务端锁定：签发侧按 `session.worktreePath ?? session.cwd` 计算写入令牌（F19 `WritableSessionContext` 现成），controller-api/agent-gear 只透传与存在性校验，客户端零目录选择权 | 提案 §3.3；与 checkpoint/worktree 边界口径一致 |
| D3 | **一连接一令牌一 ptyId**（PR #739 提醒 1）：`pty:open` 强校验 `ptyId === token.ptyId`（不匹配 `SESSION_MISMATCH` 断开），连接内事件仅接受绑定 `ptyId`；多终端 = 每 Tab 各自 `createSessionPtyToken` + 独立 `/pty` 连接（令牌不可复用、不可多路复用） | 收紧边界：仅同 `sessionId` 校验会放过同会话跨 Tab 串扰；令牌本就预分配 `ptyId`（提案 §3.1），强绑定零额外成本 |
| D4 | `ptyAvailable` 归一化双保险：controller-api 落库 `payload.ptyAvailable === true` 严格布尔（不可信载荷白名单纪律）；agent-api GraphQL 输出 `?? false` 归一化（防存量文档缺字段崩 `Boolean!`——Mongoose 空值陷阱口径）；`Session.ptyAvailable` 派生 = `Controller.ptyAvailable && config.controllerApiPublicEndpoint !== ''` | F6/F5；提案 §4.1 派生读模型口径 |
| D5 | 全局工作区只读拦截显式化：`createSessionPtyToken` 内检查 `context.workspaceAccess?.readOnly` → `'session is ended'`（提案冻结文案，不用 `WORKSPACE_READ_ONLY_MESSAGE`） | F2：workspace-scope 插件不覆盖纯 Redis 写；提案 §3.1 错误表冻结 `session is ended`（复用统一写拦截口径） |
| D6 | 错误白名单扩展 `SESSION_WRITE_ERROR_WHITELIST` 增 `'pty is not available'` / `'pty endpoint is not configured'`（同 `cancelSessionTerminal` 白名单透传 + 白名单外遮蔽 `internal error` 口径），不新建并行白名单 | F3；单一写拦截口径避免第二套错误面 |
| D7 | **pnpm 构建脚本放行**（PR #739 提醒 2）：entrypoint.sh 两处 `pnpm add -g` 显式 `--allow-build=node-pty`（目标 pnpm 不支持旗标时降级为安装 cwd 写 `pnpm-workspace.yaml` `allowBuilds: { node-pty: true }`）；`packages/agent-controller/pnpm-workspace.yaml` allowBuilds 增 `node-pty: true`（本地开发）；Dockerfile 补 `python3 make g++`（node-gyp 兜底，预编译 binary 覆盖时冗余但保留）；冒烟验证 `import('node-pty')` + register `ptyAvailable: true` | F14：pnpm ≥10 默认拦截构建脚本且 `pnpm add -g` 无项目上下文；node-pty 无预编译时静默跳过构建 = `ptyAvailable: false` 假阴性，极难察觉 |
| D8 | **Windows 进程树清理**（PR #739 提醒 3）：PtyManager `killProcessTree` 统一出口——POSIX `process.kill(-pid)` 进程组 SIGTERM→5s 存活探测→SIGKILL；win32 复用既有 `taskkill /PID <pid> /T /F`（`AcpSpawner.stop()` / `index.ts` 同款）+ `process.kill(pid)` 兜底 | F12：node-pty `kill()` 只杀根进程，ConPTY 子进程树必须 `/T` 递归；复用既有三处先例不发明新形态 |
| D9 | 断连回收反口径显式化：PTY 于 `disconnect`/`shutdown`/`acp:reconcile` 三链**全量回收**（不走 ACP 的 reconcile 恢复） | F13；交互通道无恢复语义（断线即提示重开），domain 口径「Socket 断开一律 SIGTERM→SIGKILL」 |
| D10 | `/pty` 握手鉴权落 `nsp.use`（cloud-controller `/worker` 先例）：token 取 `handshake.auth.token`（不进 URL）、`getdel` 一次性消费；无 token 或 `getdel` 返回 `null` **统一拒绝 `TOKEN_INVALID`**（纯 `SET EX 60`+`GETDEL` 无法区分伪造/过期/已消费，三态对消费方处理一致、统一码不泄露令牌存在性——PR #739 第二轮复审收敛（D22）；服务端结构化日志 `reason` 保留可观测性）→ 前端 `connect_error`；一连接一令牌（消费后即绑定，断开后令牌已销不可重连） | F7/F9；提案 §3.2 握手纪律；与「断线即重开」前端口径自洽（D16） |
| D11 | `pty:data` 传输 base64 字节块（保真 UTF-8/ANSI 任意字节、块边界可切断消费方按字节处理）；单块 ≤64KiB（16MB `maxHttpBufferSize` 内余量）；高频不逐条开 span（F8 豁免清单同款）；输入限速 + 输出有界缓冲（读取浏览器 socket 真实写缓冲，高水位 256KiB / 低水位 128KiB → `OUTPUT_DROPPED`）在 relay 执行；agent-gear 仅透传，不做伪高水位 | 提案 §3.2/§7.1；F8 |
| D12 | 配额权威在 agent-gear（2/会话、8/控制器、30min 空闲，进程内计数）；relay 透传 `PTY_LIMIT_*`/`IDLE_TIMEOUT`；**签发侧不做配额预检**（agent-api 无 PTY 状态可查，预检必然失真，假提示比不提示更误导；与提案「签发侧预检仅作友好提示」的非强制语义一致） | 提案 §3.3/§4.2（配额计数进程归属地最可靠、不引入分布式计数） |
| D13 | 生命周期清理五触发点全部收敛 PtyManager `killProcessTree` + `pty:exit` + 审计收口：`pty:close`（关 Tab）/ 进程自然退出 / `handleControllerStopped`（会话 ended）/ Socket 断开（agent-gear 全量 + controller-api 关绑定连接）/ 空闲 30min | 提案 §5.2；F10/F13 |
| D14 | 审计形态复用 `component: 'audit'` 先例（F21）：`action: 'pty.opened'/'pty.closed'` + 元数据（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`）；**严禁击键与输出明文**（`pty:data` 零日志）；令牌不入日志（REDACT 既有 token 脱敏） | 提案 §3.3/§7.2 审计红线；PRD §4.2 |
| D15 | 交互式终端主题**明暗双态**（提案 §6.1 A）：`lib/terminal-theme.ts` 单源扩双态变体 + xterm `ITheme` named-keys 适配器（`toXtermTheme(isDark)`，复用 `paletteColor` 256 色映射）；**#682 `TERMINAL_THEME` 固定深黑零改动**（两套并存互不干扰）；组件零硬编码色值（`ui-ux-standards.test.ts` 门禁） | F18；提案 §6.1「颜色集中单一出处、组件零硬编码色值」 |
| D16 | 前端连接策略：agent-web 首个 `socket.io-client`（`^4.8.3` 与 tests 同版）；`io(endpoint + '/pty', { auth: { token }, reconnection: false, transports: ['websocket'] })`；**禁用自动重连**（令牌一次性，自动重连必被拒（统一 `TOKEN_INVALID`，D22） 且语义是「终端会话已中断」）；断线 → 提示条 +「重新开启」按钮（重新申请令牌建新终端） | F7/F15；提案 §3.2 令牌一次性 + PRD 功能点 4「恢复后引导用户重新开启终端」 |
| D17 | 多标签落 `stores/preview.ts`：`PreviewTerminalTab { kind: 'terminal'; ptyId; title }` + `openTerminal` action/reducer；上限 2 的门控在新建入口（`SessionHeader`/`SessionView` 置灰提示），store 不做上限裁决（与 file/review tab 现状一致，reducer 只管形态） | F16；PRD 功能点 3 |
| D18 | 契约落点四处 + 双写守卫：`pty-websocket.md`（新增）、`agent-session.graphql`、`agent-controller.graphql`、`agent-controller-websocket.md`（register + `pty:*` 中继）+ `schemas/session.test.ts`/`schemas/controller.test.ts` 守卫先红 | 提案 §3 冻结口径 + F5；`mcp-forward-redis.md` 零改动（`pty:*` 走 Socket.IO 直连不经 Redis 频道） |
| D19 | **零 Mongo 迁移**：`controllers.ptyAvailable` 字段级增量（默认 false + resolver `?? false`），无索引无回填；PTY 无落库实体；如实现期确需迁移按最大编号 +1（现 036 → 037）顺延并注册 `runMigrations` | 提案 §4.1；F6；避免为默认值字段引入无谓迁移 |
| D20 | agent-api `Controller.ptyAvailable` resolver 落 `resolvers/controller.ts` 的 `Controller` map（index.ts:100-104 spread 登记），`Session.ptyAvailable` 落 `sessionResolvers.Session`（:85-87），`resolvers/index.test.ts` 增登记守卫 | F5 登记陷阱（漏登记单元测试无法发现） |
| D21 | `pty-relay` 自带 resolve-socket helper（Controller→keyId→`session:<keyId>`→socket），**不顺手重构存量三处 `emitToController` 复制**（控制爆炸半径；提取共享 helper 另行处理） | F9；backend-rules 爆炸半径纪律 |
| D22 | **握手令牌错误码收敛（PR #739 第二轮复审阻塞项）**：保持纯 `SET EX 60` + `getdel` 形态——无 `auth.token` → `TOKEN_INVALID`；`getdel` 返回 `null`（伪造/过期/已消费三态在纯 GETDEL 下不可区分）→ **统一 `TOKEN_INVALID`**；服务端结构化日志 `event: 'token_rejected'` + `reason: 'missing' \| 'not_found_or_consumed'` 保留监控口径；**不采用** Lua 状态机方案（`EX 120` + 消费置 `USED` 标记 + claims 判 `expiresAt`） | 复审推荐方案 1：三态对消费方处理完全一致（前端一律「重新开启」，区分码零 UX 价值）；统一码**不泄露令牌存在性**（区分 `TOKEN_USED`/`TOKEN_INVALID` 会向重放探测者暴露「该 token 曾有效」）；Lua 方案以双倍 TTL 窗口与状态机复杂度换回的信息量不值；提案 §3.2 错误码表已按 D17 先例同步勘误，消除单一事实源漂移 |

### 8.3 PR #739 评审意见落实（3 条非阻塞提示 + 第二轮 1 项阻塞）

| 提醒 | 落点 |
|---|---|
| 1. 多标签与 `ptyId` 强绑定：每 Tab 各自申请令牌建立独立 `/pty` 连接；中继侧校验 `pty:open` 的 `ptyId === token.ptyId`（而不仅是同 `sessionId`） | D3 + §3.1 `contracts/pty-websocket.md`（一连接一令牌一 ptyId 契约语义）+ §3.2 `pty-relay.ts`（强绑定校验 `SESSION_MISMATCH`）+ §3.3 前端多 Tab 各自令牌 + T-PTYC2 / T-PTYW3 / API-PTY8 断言 + §4.2 领域模型回写 |
| 2. pnpm v10+ 与 `node-pty` 编译脚本：`pnpm add -g` 装包若需 node-gyp 编译，注意 pnpm 默认跳过构建脚本（确认 prebuild 覆盖或配置构建放行） | D7 + §3.4（entrypoint.sh 两处 `--allow-build=node-pty`、`pnpm-workspace.yaml allowBuilds`、Dockerfile 编译工具链、冒烟验证 `ptyAvailable: true`）+ F14 + R2 风险行 |
| 3. Windows 进程树清理：复用 `index.ts` 既有 `taskkill /PID <pid> /T /F` 兜底 | D8 + §3.2 `pty-manager.ts` `killProcessTree`（win32 taskkill `/T` + `process.kill` 兜底）+ T-PTYH5（win32 分支断言）+ §3.1 `pty-websocket.md` 清理语义 |

**第二轮（实现方案复审，1 项阻塞——inline comment 2 处：plan L94 / api-spec L117）**：

| 意见 | 落点 |
|---|---|
| 阻塞：纯 `SET EX 60` + `GETDEL` 下键缺失/过期/已消费均返回 `null`，无法区分 `TOKEN_USED`/`TOKEN_EXPIRED`/`TOKEN_INVALID` 三码，与 API-PTY2/3、T-PTYC1 断言矛盾 | **按复审推荐方案 1 收敛（D22）**：保持纯 `GETDEL`，无 token 与 `getdel === null` 统一 `TOKEN_INVALID`（不泄露令牌存在性），服务端日志 `reason` 保留监控；同步收口 §3.1 契约错误码表（`TOKEN_EXPIRED`/`TOKEN_USED` 不设）、§3.2 `pty-relay.ts`/D10/§4.1 红点/T-PTYC1/§7.1 冒烟⑦/§7.3 告警/R1、api-spec §2.3/§4.2 API-PTY2/3/§5 载荷完整性红线；**提案 §3.2 错误码表同步勘误**（D17 先例，消除单一事实源漂移） |

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/pty-manager.test.ts
pnpm --dir packages/agent-controller test -- --run src/socketio-client.test.ts
pnpm --dir servers/controller-api test -- --run src/services/pty-relay.test.ts
pnpm --dir servers/controller-api test -- --run src/services/socketio.test.ts
pnpm --dir servers/agent-api test -- --run src/services/pty-token.test.ts
pnpm --dir servers/agent-api test -- --run src/graphql/resolvers/session.test.ts

# 全量单测 / 构建（servers 包无 lint 脚本，以 tsc 为准）
pnpm -r test && pnpm -r run build

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test                  # unit + browser
pnpm --dir apps/agent-web run test:browser      # 仅 L2 真实浏览器

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> \
pnpm --dir tests/api test -- run src/agent-api/pty-terminal.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated

# worker 镜像（编译工具链 + 构建放行验证）
docker build -t agent-gear-worker deploy/images/worker
# 容器内验证：runuser -l worker -- node -e "import('node-pty').then(() => console.log('pty ok'))"
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 令牌泄漏/重放（token 即凭据） | 一次性 `GETDEL` + TTL 60s + 绑定 `ptyId`/会话/用户（D3/D10）；不进 URL、不进日志（REDACT）；统一 `TOKEN_INVALID` 不泄露存在性 + 服务端 `reason` 日志监控重放（D22）；API-PTY2/3 复用/过期拒绝断言 |
| R2 | **node-pty 构建被 pnpm 静默跳过 → `ptyAvailable: false` 假阴性**（PR #739 提醒 2） | D7 三重防线（`--allow-build` + allowBuilds + 镜像工具链）；冒烟验证 `import('node-pty')` 与 register 上报值；`PTY_UNAVAILABLE` 突增告警定位 |
| R3 | 僵尸进程 / 进程树残留（子进程未随 shell 回收） | D8 进程组清理（POSIX 进程组 + Windows `taskkill /T /F`）；五触发点收敛（D13）；T-PTYH5 含子进程断言 + 冒烟 `ps` 验证 |
| R4 | 跨 Tab / 跨会话串扰（同会话多终端互扰） | D3 `ptyId === token.ptyId` 强绑定 + 连接内 ptyId 白名单；T-PTYC2 + API-PTY8 |
| R5 | 断连自动重连语义错误（复用一次性令牌必失败且假活） | D16 `reconnection: false` + 断线提示 + 显式重开（重新申请令牌）；PRD 功能点 4 口径 |
| R6 | 输出洪峰拖垮浏览器/内存无界 | relay 按浏览器 socket 真实写缓冲 256KiB 高水位丢弃 + `OUTPUT_DROPPED` 提示不重传（D11）；xterm 虚拟化渲染；T-PTYC4/T-PTYWB2 |
| R7 | 越权（只读场景/全局只读角色拿到终端） | 四重准入（归属 + `assertControllerWritable` + `context.readOnly` + `ptyAvailable`，D5）；T-PTYG1 + API-PTY4/5 逐字断言 |
| R8 | `ptyAvailable` 载荷注入（字符串/对象伪装 true） | 严格 `=== true` 归一化（D4）；T-PTYC6；不可信载荷白名单纪律 |
| R9 | fake controller 秒回掩盖竞态（令牌消费竞态、清理时序） | fake 延迟/不应答/迟到变体（api-spec §2.3）；时序类用例（API-PTY2/8/13）复跑确认非假绿/假红 |
| R10 | 与 #682 只读终端流回归（共存互扰） | 零触碰清单（F22）+ 既有套件全绿为证；`sessionterminals`/`acpmessages` 零新写入不变量（API-PTY19） |
| R11 | Windows ConPTY 行为差异（信号/清理/resize） | D8 复用既有 taskkill 兜底；win32 分支单测（T-PTYH5 mock）；Windows 本地控制器冒烟列验收 checklist |
| R12 | `CONTROLLER_API_PUBLIC_WS_ENDPOINT` 误配（浏览器不可达） | 缺失显式报 `pty endpoint is not configured`（D4/D6）；上线前置确认（§7.1）；endpoint 单一下发出处（F4 先例纪律） |

回滚：版本回退与交叉兼容见 §7.2；零数据回滚负担（§6）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 四处落地：`pty-websocket.md` 新增（含一连接一令牌一 ptyId、清理双口径）、`agent-session.graphql`（`SessionPtyToken`/`Session.ptyAvailable`/`createSessionPtyToken`）、`agent-controller.graphql`（`Controller.ptyAvailable`）、`agent-controller-websocket.md`（`register.ptyAvailable` + `pty:*` 中继）；双写守卫 T-PTYSEQ1 先红后绿；**PR #739 评审 3 条提示与第二轮复审阻塞项（令牌错误码收敛，D22）已落实（§8.3）**）。
- [ ] 功能点 1（入口与 Tab）验收逐条过：会话头部「终端」按钮（含移动端菜单）、点击分屏开「终端」Tab、可折叠/关闭（关闭即回收）、`ptyAvailable=false` 置灰 + Tooltip 原因。
- [ ] 功能点 2（交互式终端）验收逐条过：`vim`/彩色 ANSI/`Ctrl+C`/自适应缩放、复制粘贴、初始目录 100% 落 `worktreePath ?? cwd`（worktree 优先）。
- [ ] 功能点 3（多终端）验收逐条过：上限 2 独立标签互不串扰（每 Tab 独立令牌/连接/ptyId）、第 3 个新建入口置灰提示。
- [ ] 功能点 4（断线与恢复）验收逐条过：断线明确提示不假活、重开引导（重新申请令牌）。
- [ ] 功能点 5（安全与回收）验收逐条过：关 Tab/会话结束/断连/空闲超时后无残留进程（无僵尸）；只读六场景 + 全局工作区 developer 无法开启（`session is ended` 逐字）；#682 只读终端流零回归。
- [ ] TDD 全链路覆盖（§5 矩阵：执行侧/中继/准入/前端均有红-绿记录）；API 测试通过（API-PTY1~20，细则见 api-spec）；E2E 通过（E2E-PTY1）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写 6 文件，含 ptyId 强绑定口径）；`contracts/` 与 `docs/knowledges/domain/` 同步更新。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；worker 镜像 `node-pty` 编译放行验证（PR #739 提醒 2 冒烟）；日志脱敏红线核对（击键/输出/令牌零日志）；全量单测 + build + graphql:check + 前端 lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-web-terminal.md]]（技术方案：架构 §2、契约 §3、数据模型 §4、核心流程 §5、决策 §6、非功能 §7）
- 关联 PRD：[[../../product/draft/20261209-web-terminal.md]]（功能点 1~5、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261209-feat-web-terminal-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#725](https://github.com/Deliay/z-agent-gear/issues/725)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718) Phase 2 P1-5、参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)）；主 PR：[Deliay/z-agent-gear#739](https://github.com/Deliay/z-agent-gear/pull/739)（`feature/20261209-web-terminal` → `main`）
- 关联 Contract：`contracts/pty-websocket.md`（新增）、`contracts/agent-session.graphql`（修改）、`contracts/agent-controller.graphql`（修改）、`contracts/agent-controller-websocket.md`（修改）、`contracts/observability.md`（REDACT 既有口径）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/30-控制器/`、`docs/knowledges/domain/50-会话与交互/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261208-feat-git-checkpoint-revert.md`（实现计划结构先例）、`servers/agent-api/src/services/oauth-flow.ts`（一次性令牌）、`servers/cloud-controller/src/services/socketio-gateway.ts`（握手 token + 限速）、`packages/agent-controller/src/acp/spawner.ts`（进程树清理）、`deploy/images/worker/entrypoint.sh`（装包口径）、`tests/api/src/agent-api/worktree.test.ts`（fake 应答样板）
