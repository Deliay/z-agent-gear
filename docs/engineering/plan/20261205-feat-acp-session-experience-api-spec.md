---
description: ACP 会话体验增强（#683 Phase 2）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖多计划 SessionPlan（API-SXPP*）、compaction/notice 归一持久化（API-SXPC*/API-SXPN*）、Fork（API-SXPF*）、标题双向同步（API-SXPT*）、systemPrompt（API-SXPS*）与零回归
type: Permanent
---

# ACP 会话体验增强 - API 集成测试 Spec（spec-acp-session-experience-api）

**功能名称**: 会话体验增强（多计划、上下文压缩、通知、Fork 与标题/系统提示词，ACP 能力演进 Phase 2，Issue #683）
**关联 PRD**: [[../../product/draft/20261205-acp-session-experience.md]]
**关联实现计划**: [[20261205-feat-acp-session-experience.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-05
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261205-acp-session-experience`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`、`30-控制器/00-上下文概览.md`）

> 本 spec 是 [[20261205-feat-acp-session-experience.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-plan-events.test.ts`、`session-compaction-notice.test.ts`、`session-fork-title-system-prompt.test.ts` 落地全部用例。
> 契约口径以 [[../proposals/20261205-feat-acp-session-experience.md]] §3 与 `contracts/agent-session-websocket.md` / `contracts/agent-session.graphql` / `contracts/agent-session.openapi.yaml` 为准（错误码、错误文案、载荷字段**逐字断言**）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 计划独立存储 | fake controller `acp:message`（原始 `plan`/`plan_update`/`plan_removed` SessionUpdate）→ controller-api 归一 → `sessionplans`（`{sessionId,planId}` 唯一） | 功能点 1（多计划管理） |
| 计划读模型与实时增量 | GraphQL `session.plans`（刷新直读）；SSE `plan:changed`/`plan:removed`；Redis `session:plan`（`plan:upsert`/`plan:remove`） | 功能点 1 |
| 上下文压缩持久化 | `compaction_update`/`compaction_summary_chunk` → 稳定键 `compaction:{compactionId}` upsert（patch 三态、chunk 有序合并）→ `session:message`（type=`compaction`） | 功能点 2（上下文压缩可视） |
| 系统通知持久化 | `notice` → `acpmessages` 追加（type=`notice`、`metadata.severity`、截断防御）→ `session:message` | 功能点 3（系统通知） |
| 会话分叉编排 | GraphQL `forkSession` → `session:command acp:fork` → fake controller 收 `acp:fork` → `acp:fork:result` 收敛（成功建档 / 失败删档） | 功能点 4（Fork） |
| 标题双向同步 | GraphQL `updateSessionTitle` → `session:command acp:set-title` → fake controller 收 `acp:set-title` → `acp:set-title:result` 归一化收敛（`syncedToAgent`） | 功能点 5（标题双向同步） |
| systemPrompt 注入 | GraphQL `createSession(input.systemPrompt)` → `acp:start` 载荷 `systemPrompt`（门控/校验/拒绝口径） | 功能点 6（systemPrompt） |
| 能力门控与零回归 | GraphQL `session.features`（23 项）；v1 会话/不支持 Agent 行为逐字一致；工作流 check-run 计划同步消费源迁移等价 | 功能点 8（能力门控）/ PRD §4.3 |

### 1.2 不在本 spec 范围

- UI 交互（多计划卡片/吸顶摘要、压缩/通知卡片、Fork 入口、顶栏改名、systemPrompt 输入、speed 分组）——由前端单测 `T-SXPW*` 与 E2E `E2E-SXP1/2` 覆盖（实现计划 §5）。
- ACP stdio JSON-RPC `session/fork`/`session/set_title` 字节流与 fake agent 行为——wire 级覆盖在 `packages/agent-controller`（`T-SXPADP*`/`T-SXPADPI*`），本 spec 以 fake controller 在 Socket.IO 事件层断言（wire 形状不变，归一在 controller-api）。
- `configOptions` `speed` 分类呈现与切换语义——前端 `T-SXPW-SPD` 覆盖；后端 category 原样透传为现状行为。
- `session/fork` 游标分叉、`systemPrompt` override 模式、Subagent/Terminal 等其余 Phase 2 变体（维持静默容忍，既有断言覆盖）。
- 真实 Agent（opencode 等）的 `plan_update`/`session/fork` 实现（依赖 Agent 侧能力）；真实环境验证列 infra 冒烟（实现计划 §7.1）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api && aspire wait admin-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm test   # 或 vitest run src/agent-api/session-plan-events.test.ts src/agent-api/session-compaction-notice.test.ts src/agent-api/session-fork-title-system-prompt.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `CONTROLLER_API_URL` | 必需 | agent-api GraphQL、fake controller Socket.IO |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | `sessionplans`/`acpmessages`/`sessions` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅 GraphQL 层用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 推荐 | `session:plan`/`session:message`/`session:status` 通道断言（SSE 扇出与消费源迁移） |
| `ADMIN_API_URL` | 可选 | 仅零回归联跑需要 |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED 依赖；本期无灰度开关类变量（实现计划 D18） |

### 2.3 fake controller 应答清单（新增/扩展）

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`tests/api/src/controller-api/acp-websocket.test.ts`）；`acp:message` 上行为**原始 SessionUpdate**（wire 形状不变，归一在 controller-api）；断言以 DB 文档 + fake 捕获的事件载荷为准，GraphQL/SSE 回读为辅。

| 事件/载荷 | 变体 | 断言用途 |
|---|---|---|
| `acp:start:result`（success 变体） | 带 `externalSessionId`/`capabilities`（含 `session.fork`/`session.setTitle`/`session.systemPrompt` 声明）/`modes`/`configOptions` | 会话建档（F1）、能力门控基线 |
| `acp:message` 计划组 | v1 `plan {entries}`；`plan_update {plan:{type:'items',planId,entries}}`；`plan_update {plan:{type:'markdown',planId,content,path}}`；`plan_update {plan:{type:'unknown',...}}`；`plan_removed {planId}` | API-SXPP1~5 |
| `acp:message` 压缩组 | `compaction_update {compactionId,status?,summary?,error?}`（首见/patch/终态）；`compaction_summary_chunk {compactionId,content}` ×N | API-SXPC1~3 |
| `acp:message` 通知组 | `notice {severity:'info'\|'warning'\|'error'\|'weird', title, description?}`（含超长变体） | API-SXPN1~2 |
| `acp:fork`（定向，fake 收） | 捕获载荷（acp:start 同构 + `sourceSessionId` + `forkFromExternalSessionId`） | API-SXPF1 |
| `acp:fork:result` | `success:true`（带 `externalSessionId`/modes/configOptions/capabilities）；`success:false`（`error:{code,message}`）；**不应答**变体（30s ack 超时） | API-SXPF1/2 |
| `acp:set-title`（定向，fake 收） | 捕获 `{sessionId, title}` | API-SXPT1 |
| `acp:set-title:result` | `success:true, title:'归一化值'`（≠请求值）；`success:true, title`（=请求值）；`success:false`；**不应答**变体 | API-SXPT2/3 |
| `acp:start`（fake 收，systemPrompt 断言） | 捕获 `systemPrompt`（有/无、`{mode:'append',content:[{type:'text',text}]}` 形态）；`acp:start:result success:false`（Agent 拒绝 systemPrompt）变体 | API-SXPS1~3 |
| （`startDelayMs` 延迟变体） | 任意 | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话（fake controller 注册 + `createSession`，fake 回 `acp:start:result` 带 23 项能力快照） | `createFrontUser` → `createFreshController` → GraphQL `createSession` | 每用例独立（防消息/计数互污） |
| F2 | 计划变体组 | fake `acp:message` 注入（§2.3 计划组，含 entries >100 / content >500 超限变体） | API-SXPP1~5 |
| F3 | 压缩变体组 | fake 注入 `compaction_update`/`compaction_summary_chunk` 序列（同 `compactionId` 多序） | API-SXPC1~3 |
| F4 | 通知变体组 | fake 注入三 severity + 未知 severity + 超长 title/description | API-SXPN1~2 |
| F5 | 源会话（`externalSessionId` 可用） | F1 会话直接复用 | API-SXPF1/3/4 |
| F6 | 无 `externalSessionId` 会话（创建后从未成功启动） | `createSession` 后 fake 不回 `acp:start:result`（或直写 `sessions` 清空 `externalSessionId`） | API-SXPF3 |
| F7 | 他人会话 | 用户 B `createFrontUser` + 自建会话 | API-SXPF3、API-SXPT3 |
| F8 | 含历史 plan 消息的旧会话 | `MONGODB_URI` 直写 `acpmessages` `type:'plan'` 文档（模拟存量） | API-SXPP5 |
| F9 | 能力受限会话（`session.fork`/`session.setTitle`/`session.systemPrompt` unsupported） | fake `acp:start:result` capabilities 变体 | API-SXPF3、API-SXPT3、API-SXPS2 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 code/文案**逐字**比对；持久化断言以 DB（`MONGODB_URI`）为准；`systemPrompt` 明文只允许出现在 fake 捕获的 `acp:start` 载荷与 `sessions.systemPrompt` 快照，任何日志/SSE/`session:status`/GraphQL 列表回读**不得**含明文（红线）。

## 4. 用例清单与断言

> 断言口径：错误码/文案/事件名/字段名/枚举取值**逐字**比对；`SessionPlan` canonical 形态按提案 §3.1.1 表逐字段；「失败零残留」「systemPrompt 不入日志」为红线（任一命中即用例失败）。

### 4.1 多计划 SessionPlan（API-SXPP*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXPP1 | 多计划 upsert（黄金路径） | F1 → F2 注入 `plan_update` items(A) + items(B) + markdown(C)（含 entries 120 条/content 600 字符超限变体） | `sessionplans` 恰 3 文档、`{sessionId,planId}` 唯一；`planType` ITEMS/MARKDOWN 正确、items 仅存 `entries`、markdown 仅存 `content`/`path`；entries ≤100、entry content ≤500 截断生效；GraphQL `session.plans` 返回 3 项（`planId/planType/entries/content/path/updatedAt`）；`acpmessages` **零** `type='plan'` 新增文档；Redis `session:plan` 发布 `plan:upsert` ×3 |
| API-SXPP2 | 原位更新与实时增量 | 同 `planId=A` 再发 items 更新 → SSE 订阅 | 仍恰 1 文档、`entries` 全量替换（无旧条目残留）、`updatedAt` 刷新；SSE `plan:changed` 载荷 `{sessionId, plan}`（`SessionPlan` 全量状态，可原位替换）；高频连发 20 次最终态与最后一次一致 |
| API-SXPP3 | v1 单计划映射 + 刷新直读 | fake 发 v1 `plan {entries}` → 断开 SSE、重开 GraphQL `GET_SESSION` | `sessionplans` 恰 1 文档 `planId='default'`、`planType=ITEMS`；`session.plans` 直读返回（**不依赖** `history`/`sessionMessages` 调用）；与 v2 会话展示口径同形 |
| API-SXPP4 | 计划移除收敛 | 发 `plan_removed {planId:A}` → 再发一次（幂等）→ 发 `plan_removed {planId:'ghost'}` | 文档 A 删除 + SSE `plan:removed {sessionId, planId:'A'}`；重复移除零二次副作用（无事件/无错误）；未知 `planId` 静默忽略（无事件、无错误、文档不变） |
| API-SXPP5 | 历史零处理 + 一致性 | F8 注入历史 plan 文档 → 走 API-SXPP1 流程 → 读 `acpmessages`/`history` | 历史 `type='plan'` 文档**数量与内容逐字不变**（零迁移零处理）；`session.plans`/SSE 不含历史计划输入；`history` 回放中历史 plan 文档原样存在但不产生 `plan:changed`；每 `planId` 恰一条 SessionPlan（唯一键） |

### 4.2 上下文压缩（API-SXPC*）与系统通知（API-SXPN*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXPC1 | patch 三态 | F3：`compaction_update`（首见，status 缺省）→ patch（`summary` 替换 / `error:null` 清空 / `status:'completed'` 替换）→ 再 patch（缺省字段） | `acpmessages` 恰 1 文档 `messageId='compaction:'+compactionId`、`type='compaction'`、`metadata.compactionId/status`；首见 status 缺省归位 `in_progress`；`null` 清空生效、缺省保留原值、值替换生效；终态后同 id 更新仍允许（upsert 语义） |
| API-SXPC2 | chunk 有序合并 + 隐式创建 | 先 `compaction_summary_chunk` ×3（未知 compactionId）→ 再 `compaction_update completed`；另跑 summary 超限变体（25 blocks / 20 KiB） | 隐式创建 `in_progress` 快照；`summary` 按接收序 3 blocks 且顺序稳定；超限截断**保尾部**并标注；`error` >2,000 截断 |
| API-SXPC3 | 压缩消息广播 | 订阅 SSE + 读 `session:message` | `session:message` 载荷 = canonical `content`（`sessionUpdate:'compaction_update'`、`compactionId`、`status`、`summary`、`error`、`raw` 保底）；SSE `message` 事件含 type=`compaction`；`history`（最近 25 条）回放含新 type |
| API-SXPN1 | 通知落库 + 截断 | F4：三 severity + 未知 severity + 超长 title(300)/description(3,000) | `acpmessages` 每通知恰 1 文档（追加式）`type='notice'`、`metadata.severity` 原样保留（含 `weird`）；title/description 截断 200/2,000；无稳定键（同内容多次通知多文档） |
| API-SXPN2 | 通知不污染助手消息 | 读 `session:message`/SSE `message` | 载荷 `type='notice'`、`content.sessionUpdate='notice'`（`severity/title/description/raw`）；**无**派生 `type='text'`/`assistant` 文本；前端可按 `content.sessionUpdate` 分派（字段在位） |

### 4.3 会话分叉（API-SXPF*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXPF1 | Fork 黄金路径 | F5 源会话 → GraphQL `forkSession(input:{sessionId})`（fake 回 `acp:fork:result success:true`） | 新会话：`forkedFromSessionId == 源 id`、标题「分叉自 \<源标题\>」、继承 `cwd`/`workspaceId`/`controllerWorkspaceId`/`modeId`/`modelId`/MCP 装配、最终 `status='idling'`、`externalSessionId` 为 fork 返回值；fake 收 `acp:fork` 载荷 = `acp:start` 同构 + `sourceSessionId` + `forkFromExternalSessionId`（= 源 `externalSessionId`）；GraphQL 返回 `ForkSessionPayload.session`；新会话 `sendSessionMessage` 可用（独立可续聊） |
| API-SXPF2 | 失败零残留（红线） | fake 回 `acp:fork:result success:false`（`error`）变体；另跑**不应答**变体（30s ack 超时） | `sessions` 无新会话文档（或已删除）、`sessionplans`/`acpmessages` 零残留、`session:status` 发布 `removed`；GraphQL 查询该会话 `Session not found`/不存在；错误对象进日志 `err` 字段；两条变体行为一致 |
| API-SXPF3 | 门控与越权 | F9（fork unsupported）→ `forkSession`；F6（无 `externalSessionId`）→ `forkSession`；F7 他人源会话 → `forkSession` | 能力不支持 → GraphQL 错误 `FORK_UNSUPPORTED` 逐字、不建档；源不可用 → `FORK_SOURCE_UNAVAILABLE` 逐字、不建档；他人会话 → `Session not found` 逐字、不建档、不泄露存在性 |
| API-SXPF4 | 分叉隔离 | API-SXPF1 后两会话各发消息/改标题 | 消息、状态、计划互不串扰（各自 `sessionplans`/`acpmessages` 独立）；源会话字段零变更（只读引用） |

### 4.4 标题双向同步（API-SXPT*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXPT1 | 平台改名黄金路径 | F1 → `updateSessionTitle(input:{sessionId, title:'新标题'})` | 写库即时生效（GraphQL `session.title` + `GET_SESSIONS` 列表一致）；fake 收 `acp:set-title {sessionId, title:'新标题'}`；返回 `syncedToAgent=true`；fake 回 `title` 同值 → 无二次写库/无重复 `title:changed`（防环幂等） |
| API-SXPT2 | Agent 归一化收敛 | fake 回 `acp:set-title:result {success:true, title:'归一化值'}`（≠请求值） | 平台以 **Agent 存储值**收敛展示（`session.title='归一化值'`）+ `session:status` 附 `title` → SSE `title:changed {sessionId, title}`；`syncedToAgent=true` |
| API-SXPT3 | 失败不阻断 + 校验 + 门控 | fake 回 `success:false` / **不应答**；`updateSessionTitle` 传空串、201 字符；F9（setTitle unsupported） | 失败/超时：平台改名**保持生效**、GraphQL 无错误、无用户弹窗类错误出参、日志 `warn`+`err`（唯一告警面）；空/超长 → `title must be 1-200 characters` 逐字；能力不支持 → `syncedToAgent=false` 且 fake **未收到** `acp:set-title`（短路无 RPC）；他人会话 → `Session not found` |

### 4.5 systemPrompt（API-SXPS*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXPS1 | 透传黄金路径 | F1 + `createSession(input:{..., systemPrompt:'角色设定'})` | fake 收 `acp:start` 载荷 `systemPrompt == {mode:'append', content:[{type:'text', text:'角色设定'}]}`（仅 append、纯文本单块）；`sessions.systemPrompt` 快照落库；GraphQL `session.systemPrompt` 回读一致；空串输入 → 视为未填（载荷无 `systemPrompt`、快照为 null） |
| API-SXPS2 | 校验与门控 | 32,001 字符输入；F9（systemPrompt unsupported） | 超长 → GraphQL 校验错误（≤32,000 口径）；能力未声明 → 会话创建**成功**且最终 `session/new` 载荷**不携带** `systemPrompt`（debug 记录），行为与现状一致。**门控层级说明（返工对齐）**：能力门控在 agent-controller bridge（依据 `initialize` 协商快照，在 `session/new`/`session/resume` 前判定）；agent-api/controller-api 仅做入参校验与透传。因此 API 层断言 fake controller 收到的 `acp:start` 载荷与超长校验，门控不携带由 `packages/agent-controller` 单测 T-SXPADP7b 覆盖（v1/v2 声明等价） |
| API-SXPS3 | 拒绝与脱敏（红线） | fake 回 `acp:start:result success:false`（systemPrompt 拒绝原因）；全用例日志/回读扫描 | 创建失败、原因透出、**无半初始化会话**（`sessions` 无残留/状态收敛）；任何日志、`session:status`、SSE、GraphQL 列表回读**不含** systemPrompt 明文（仅 `systemPromptLength` 类字段）——命中即红并输出泄露路径 |

### 4.6 零回归（API-SXP-R*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SXP-R1 | 既有套件全量 | `tests/api` 既有全量 + `packages/agent-controller` 单测/集成 + `servers/*` 单测 | 全绿；ACP v1 会话/不支持 Agent 行为与现状逐字一致（消息链路、`session_info_update` 标题链路、configOptions 链路） |
| API-SXP-R2 | 能力快照 23 项 | F1 → GraphQL `session.features` | 23 项、顺序与 `FEATURE_IDS` 一致、含 `session.fork`/`session.setTitle`/`session.systemPrompt`（F1 清单断言回填后） |
| API-SXP-R3 | check-run 消费源迁移等价 | v1 会话发 `plan`、v2 会话发 `plan_update`（关联工作流节点会话场景，或单测 `T-SXPCK*` 联跑） | todo 面板 entries 与旧 `parseTodoEntries` 口径一致（白名单/截断/节流语义不变）；`plan:remove` 后面板收敛；旧 `session:message` plan 分支不再触发 |

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案（`FORK_UNSUPPORTED`/`FORK_SOURCE_UNAVAILABLE`/`title must be 1-200 characters`/`Session not found`）、事件名/字段名、`planType`/`status`/`severity` 取值逐字不匹配均判红。
2. **红线即失败**：① fork 失败路径出现任何会话/计划/消息残留（API-SXPF2）；② 任何日志/SSE/`session:status`/GraphQL 回读出现 `systemPrompt` 明文（API-SXPS3）；③ 历史 `type='plan'` 文档被改写/删除/回填（API-SXPP5）——任一命中立即判红并输出泄露/残留路径（留证）。
3. **超时即失败**：fake 应答/事件超过用例上限未回执 → 失败并输出 fake 收到的事件序列与 `sessions`/`sessionplans`/`acpmessages` 文档快照（留证）。
4. **禁止静默跳过**：核心用例（API-SXPP1/2、API-SXPC1、API-SXPN1、API-SXPF1/2、API-SXPT1、API-SXPS1）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
5. **假失败甄别**：fake `startDelayMs` 变体复跑时序类用例（API-SXPP2/4、API-SXPF2、API-SXPT3）确认非竞态假绿/假红（Test Pitfalls：fake 秒回会掩盖竞态）；E2E 与 API 串行执行（禁并行）；ack 超时断言（30s）留 ±2s 容差。
6. **幂等类用例**（API-SXPP4 重复移除、API-SXPT1 同值回执、API-SXPF2 重复失败）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
7. **并发与顺序**：API-SXPP2 高频更新断言「最终态一致 + 每 planId 恰一条」；API-SXPC2 chunk 顺序断言按接收序稳定（per-session 串行队列口径）。
8. **失败留证**：输出 fake 事件序列、`sessions`（status/`forkedFromSessionId`/`systemPrompt` 长度）、`sessionplans`（planId/planType/entries 计数）、`acpmessages`（type/messageId/metadata）快照与 Redis 通道发布序列。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（controller-api 归一持久化）/ 提案 §3.1.1、§5.1 计划独立存储；实现计划 D1~D3、D12 |
| §4.2 | 实现计划 §3.2（compaction/notice 落库）/ 提案 §3.1.2、§3.1.3、§5.2、§5.3；实现计划 D13/D14 |
| §4.3 | 实现计划 §3.2（fork 编排）/ 提案 §3.1.4、§3.5、§5.4；实现计划 D4/D5 |
| §4.4 | 实现计划 §3.2（updateSessionTitle）/ 提案 §3.1.5、§3.5、§5.5；实现计划 D6 |
| §4.5 | 实现计划 §3.2（systemPrompt）/ 提案 §3.1.6、§5.6、§3.6 脱敏；实现计划 D7/D15 |
| §4.6 | 提案 §9 零回归维度 / 实现计划 §5 回归行、D2（check-run 消费源迁移）、D17（23 项回填） |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R2/R3/R5/R8 |

## 7. 相关文档

- 关联实现计划：[[20261205-feat-acp-session-experience.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261205-feat-acp-session-experience.md]]（契约 §3 冻结口径、错误码 §3.5、鉴权与多租户 §3.6）
- 关联 PRD：[[../../product/draft/20261205-acp-session-experience.md]]（功能点 1~8、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/agent-session.openapi.yaml`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/controller-api/acp-websocket.test.ts`（fake controller）、`tests/api/src/agent-api/acp-providers-sync.test.ts`（能力快照断言先例）
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/frontend-testing-architecture.md`（L3 落点）、`docs/engineering/plan/AGENTS.md`
