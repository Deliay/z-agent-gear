---
description: 平台控制面 MCP 开放（PAT 认证 + Streamable HTTP）与会话语音输入实现计划——contract（pat.graphql / control-plane-mcp.md / settings.graphql 增量 / observability 脱敏）、agent-api（PersonalAccessToken 模型与迁移、PAT GraphQL、/mcp/control-plane SDK transport + 10 工具 + 限流审计）、agent-web（设置页访问令牌分区与接入配置、InputBox 浏览器语音转写）、infra 与 qa 的任务拆解；含 F1~F30 代码事实核对、D1~D30 计划期裁决、T-* / API-* 测试矩阵、迁移执行顺序、上线单与验收 checklist
type: Permanent
---

# 平台控制面 MCP 开放（PAT 认证）与会话语音输入 - 实现计划

**功能名称**: 平台控制面 MCP 开放（PAT 认证）与会话语音输入
**关联提案**: [[../proposals/20261209-feat-control-plane-mcp-dictation.md]]
**关联 PRD**: [[../../product/draft/20261209-control-plane-mcp-dictation.md]]
**关联 Issue**: Deliay/z-agent-gear#728（父方案 #718 Phase 3 / P2-8，参考调研 #616）
**计划版本**: v1.0
**创建日期**: 2026-12-10
**feat-branch**: `feature/20261209-control-plane-mcp-dictation`
**领域模型影响**: 上游提案节点已同步 `docs/knowledges/domain`（`10-身份与租户/00-上下文概览.md`、`10-身份与租户/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`90-密钥与工具/00-上下文概览.md`、`00-领域模型库-索引.md`）。本计划**不新增领域概念、聚合、状态机或权限**；8a 的 `PersonalAccessToken` 字段/索引/状态派生以上游提案 §4 与领域模型为准，8b 语音输入为纯交互层能力，无领域模型变更。实现期发现代码事实与领域模型不一致时按 §4.2 以代码为准回写；合入 main 后 `02-上下文地图.md` 中本能力小节编号已顺延为 **3.9**（PTY 为 3.8）。

> 本计划是 [[../proposals/20261209-feat-control-plane-mcp-dictation.md]]（技术方案，PR #740 已评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、核心机制以技术方案为准并引用其路径）。本计划只做：契约落文件、任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**
>
> 独立测试交付物：[[20261209-feat-control-plane-mcp-dictation-api-spec.md]]（PAT GraphQL + `/mcp/control-plane` Streamable HTTP 协议、10 工具、隔离/限流/删除联动与回归的可独立执行 spec）。

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地两个可独立交付、互不阻塞的单元：

1. **8a 平台控制面 MCP 开放**：
   - `PersonalAccessToken` 聚合 + `personalaccesstokens` 集合 + 索引迁移；令牌原文零外泄（仅 SHA-256 哈希 + 前缀预览），创建响应仅返回一次。
   - `pat.graphql` GraphQL Query/Mutation 与 `settingsOverview.personalAccessTokens` 聚合分支；设置页「账号与安全 · 访问令牌」创建/列表/撤销/一次性原文展示/接入配置复制。
   - agent-api 进程内挂载 `/mcp/control-plane` **Streamable HTTP** MCP Server（官方 `@modelcontextprotocol/sdk`），PAT Bearer 鉴权、per-PAT Redis 固定窗口限流、脱敏审计；第一版 6 查询 + 4 调度工具。
   - 授权裁决 = PAT `scopes` ∩ `workspaceIds` allowlist ∩ 用户实时权限；复用既有 `runWithRequestAuth` / `WorkspaceContext` / `tenant-scope` / `workspace-scope` / `actorFilter`，不新增越权路径。
2. **8b 会话语音输入**：
   - `InputBox` 接入浏览器原生 `SpeechRecognition`，中英文流式转写、光标位置插入、录音态/停止/取消、权限被拒 Toast、不支持静默隐藏；零后端改动。
3. **契约与测试先行**：新增 `contracts/pat.graphql`、`contracts/control-plane-mcp.md`，增量 `contracts/settings.graphql` / `contracts/observability.md`；独立 API 集成测试 spec 与 TDD 测试矩阵落地；L1 `graphql:codegen` / `graphql:check` / `tsc -b` 全绿。
4. **可运维**：迁移可重跑、上线可冒烟、回滚不丢数据；日志/告警口径遵守 `contracts/observability.md`。

### 1.2 不在范围

（承接提案 §1.3，本计划不拆解以下内容）

- 服务端语音转写代理 `/api/speech/transcribe`（二期预留，不设计不实现）。
- PAT 的 OAuth-style 授权码流程、组织级/团队级令牌、令牌代理转发第三方服务。
- 控制面 MCP 的 `resources` / `prompts` 能力面（第一版仅 tools）；知识库/云主机/网关工具增量。
- 持久化审计集合与审计查询界面（审计仅结构化日志）。
- admin-web 侧任何界面；PAT 是前台用户能力。
- 独立 MCP 网关服务（端点挂载于 agent-api 进程内）。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` 的代码改动（§3.2.6 逐项给零改动理由）。
- 真实第三方 MCP 客户端的自动化 E2E（以 API 集成 + 上线冒烟清单覆盖）。
- 语音识别前端埋点（观测需求未确认；不阻塞本期）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>pat.graphql + control-plane-mcp.md<br/>settings.graphql / observability 增量] --> P1[Phase 1 数据与 PAT 服务<br/>模型 + 迁移 037 + 签发/校验/撤销<br/>T-PAT* 先红]
    P1 --> P2[Phase 2 PAT GraphQL<br/>schema/resolver + settingsOverview 分支<br/>T-GQLPAT* 先红]
    P2 --> P3[Phase 3 MCP transport<br/>/mcp/control-plane + SDK + Bearer 鉴权<br/>限流 + 审计 + 错误映射<br/>T-CPMCP* 先红]
    P3 --> P4[Phase 4 MCP 查询工具<br/>6 查询工具 + workspace 裁决<br/>T-CPMCPQ* 先红]
    P4 --> P5[Phase 5 MCP 调度工具<br/>4 调度工具 + create_session 队列投递<br/>T-CPMCPD* 先红]
    P2 --> P6[Phase 6 agent-web PAT<br/>设置页分区 + 创建/一次性展示/接入配置<br/>T-WEBPAT* 先红]
    P6 --> P7[Phase 7 agent-web 语音<br/>InputBox + hook + 纯函数<br/>T-DICT* 先红]
    P5 --> P8[Phase 8 QA / 上线<br/>API-PAT* / API-MCP* + 全量回归<br/>迁移 + 冒烟 + 回滚演练]
    P7 --> P8
    P8 --> P9[Phase 9 领域模型核对回写<br/>文档与验收 checklist]
```

- **强依赖**：Phase 0 契约先行（前端 L1 codegen 与后端 schema 双写守卫都依赖契约）；Phase 1 是 Phase 2/3 的公共底座（模型、哈希、状态派生、租户口径）；Phase 4/5 依赖 Phase 3 的鉴权、限流、错误映射与 workspace 裁决助手。
- **可并行**：Phase 2（GraphQL PAT）与 Phase 3（MCP transport）可在 Phase 1 后并行；Phase 6/7 前端只依赖 Phase 0 契约与既有 GraphQL，可与 Phase 3~5 并行（但联调需 Phase 2 完成）。
- **发布顺序**：agent-api（含迁移 037）→ agent-web；PAT 创建后才能做真实 MCP 客户端冒烟。MCP 会话态存进程内存，**第一版部署为单副本或入口粘性路由**（提案 §6.2）。
- **改动收敛**：`contracts/` 4 文件；`servers/agent-api/src/**`（模型/迁移/服务/GraphQL/路由/config/index/package.json）；`apps/agent-web/src/**`（graphql/settings/session/lib/hooks/types）；`packages/observability/src` + 5 副本；`tests/api/src/agent-api/**`；`docs/knowledges/domain`（核对回写）。与 `feature/20261209-control-plane-mcp-dictation` 同分支，主 PR #740 自动更新。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/pat.graphql` | 新增 | `PatScope` / `PatStatus` / `PersonalAccessToken` / `CreatePersonalAccessTokenInput` / `CreatePersonalAccessTokenPayload`；`personalAccessTokens` Query、`createPersonalAccessToken` / `revokePersonalAccessToken` Mutation；**时间字段全部 `String`（ISO 8601）**；错误文案白名单逐字（`at least one workspace is required` / `at least one scope is required` / `expiry must be in the future` / `personal access token not found` / `personal access token limit reached` / `workspace not found`）；撤销幂等，白名单不含 `already revoked` | 提案 §3.1；PR #740 评审修正 1/4 |
| `contracts/control-plane-mcp.md` | 新增 | 端点 `/mcp/control-plane`、Streamable HTTP 方法矩阵（POST/GET/DELETE）、`Mcp-Session-Id` 会话语义、Bearer PAT 鉴权（拒绝 query/cookie）、10 工具输入/输出 schema、**租户工作区 `workspaceId` 与项目工作区 `projectWorkspaceId` 显式分界**、`create_session.initialPrompt` 经 `SessionQueuedPrompt` 投递、`trigger_workflow` 必填参数（§8 D20）、`get_workflow_run` 事件面（§8 D21）、错误码表（HTTP 层 `PAT_INVALID`/`PAT_EXPIRED`/`PAT_REVOKED`/`RATE_LIMITED`；工具层 7 码）、限流口径、审计字段与禁止字段 | 提案 §3.2/§3.3；PR #740 评审修正 2/3 |
| `contracts/settings.graphql` | 修改 | `SettingsOverview` 新增 `personalAccessTokens: [PersonalAccessToken!]!` 分支（per-branch degrade；设置页单次聚合，不新增轮询） | 提案 §3.1.3 |
| `contracts/observability.md` | 修改 | §6.1 `REDACT_PATHS` 增 `rawToken`、`*.rawToken`（`token` / `*.token` 已覆盖普通字段）；§6.3 注记「PAT 原文仅创建响应一次，出参白名单 + 日志脱敏双防线」 | 提案 §5.3/§7.3；F18 |

**契约双写守卫**（QA 落文件，见 §3.5）：`servers/agent-api/src/graphql/schemas/pat.test.ts` 读取 `contracts/pat.graphql` 文本，断言枚举取值、错误文案、字段名/时间类型同现；`tests/api/src/agent-api/control-plane-mcp-protocol.test.ts` 断言 10 工具名与 `contracts/control-plane-mcp.md` 表格逐字一致。

### 3.2 backend

#### 3.2.1 agent-api：数据模型与迁移（Phase 1）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/models/personal-access-token.ts` | 新增 | `personalaccesstokens` Schema：`userId`/`tenantId`/`name`/`tokenHash`(unique)/`tokenPrefix`/`workspaceIds`(`[ObjectId]` 非空)/`scopes`(enum 5 值)/`expiresAt`/`revokedAt`/`lastUsedAt`/timestamps；`applyTenantScope`，**不挂 `workspace-scope`**（allowlist 是数组字段，不是资源归属字段）；导出 `PAT_SCOPES`、`derivePatStatus()` | 提案 §4.1；领域模型 10/01；F16/D29 |
| `src/models/personal-access-token.test.ts` | 新增 | 状态派生 `REVOKED > EXPIRED > ACTIVE`；scopes 枚举校验；`tokenPrefix` 不含原文随机段；模型 index 声明与迁移 037 常量一致 | 提案 §4.1/§5.1 |
| `src/models/tenant-isolation.test.ts` | 修改 | `CASES` 26 → **27**，登记 `PersonalAccessToken` / `personalaccesstokens`；断言 `findOne({ tokenHash })` **不注入 tenantId**（鉴权前置点查豁免）；既有 26 用例语义零变化 | 提案 §4.1/D19；F15 |
| `src/migrations/013-tenant-id-backfill.ts` | 修改 | `TENANT_ID_COLLECTIONS` 追加 `{ collection:'personalaccesstokens', model:'PersonalAccessToken' }`；头部注释计数同步为 27；存量回填对新集合 no-op（创建路径由 `applyTenantScope` 写入） | 迁移 013 先例（workgroups/knowledge base）；F15 |
| `src/migrations/037-personal-access-tokens.ts` | 新增 | 索引常量 `PAT_INDEXES`：`{tokenHash:1}` unique 固定名 `pat_token_hash_unique`、`{userId:1,createdAt:-1}` `pat_user_created`、`{tenantId:1}` `pat_tenant`；`ensureIndex` 幂等；新集合零回填 | 提案 §4.1；生产 `autoIndex=false` 纪律；F17 |
| `src/migrations/037-personal-access-tokens.test.ts` | 新增 | 幂等重跑、默认名索引替换、唯一约束生效（重复 tokenHash E11000）、三索引齐备 | 迁移 035/036 测试先例 |
| `src/index.ts` | 修改 | import `migration037PersonalAccessTokens` 并加入 `runMigrations`（在 036 之后）；挂载 `controlPlaneMcpRouter`（§3.2.4） | F17 |
| `src/config/index.ts` | 修改 | 新增 `controlPlaneMcpRateLimitPerMin: toPositiveInt(process.env.CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN, 60)`；无其他新 env | 提案 §4.2/§7.2；D12 |

#### 3.2.2 agent-api：PAT 服务与 GraphQL（Phase 1/2）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/services/personal-access-token-service.ts` | 新增 | `create`：trim 名称 1..64、scopes 去重校验、workspaceIds 去重非空且 ∈ 当前请求租户可见集、`expiresAt > now`、每租户每用户未撤销令牌上限 20；生成 `zag_pat_1_<48hex>`（`randomBytes(24)`）、`sha256` 哈希、前缀 `zag_pat_1_<前8hex>…`；rawToken 仅返回一次。`listByUser`：当前租户、`createdAt` 倒序、出参白名单且 `expiresAt/revokedAt/lastUsedAt/createdAt` 统一 `toISOString()`（GraphQL `String`）。`revoke`：归属校验、幂等（已撤销返回当前态，不重复写 `revokedAt`）、`personal access token not found`。`authenticate(raw)`：形态前缀识别 → `sha256` → `findOne({ tokenHash })`（**不带 userId**）→ revoked/expired 判定 → 返回 `{ patId,userId,tenantId,workspaceIds,scopes }`；`lastUsedAt` 进程内 60s 节流更新 | 提案 §3.1/§4.1/§5.1；D3/D4/D5/D9/D10/D11 |
| `src/services/personal-access-token-service.test.ts` | 新增 | 签发/校验/撤销/过期/上限/workspace 越界/跨租户/哈希与原文断言；`lastUsedAt` 节流（60s 内至多一次）；撤销后 `authenticate` 失败 | 提案 §5.1；TDD 先红 |
| `src/graphql/schemas/pat.ts` | 新增 | 与 `contracts/pat.graphql` 同源的 typeDefs（`#graphql` 字符串）；枚举/类型/输入/输出；时间字段 `String` | 提案 §3.1.1/§3.1.2 |
| `src/graphql/schemas/index.ts` | 修改 | import `patTypeDefs` 并加入 `typeDefs` 数组 | 仓库 schema 注册模式 |
| `src/graphql/schemas/settings.ts` | 修改 | `SettingsOverview` 增 `personalAccessTokens: [PersonalAccessToken!]!` | 提案 §3.1.3 |
| `src/graphql/resolvers/pat.ts` | 新增 | `Query.personalAccessTokens`、`Mutation.createPersonalAccessToken` / `revokePersonalAccessToken`；resolver 薄封装 service；创建响应设置 `Cache-Control: no-store`（由下条 Yoga 插件按**请求 query 文本是否含 `createPersonalAccessToken`** 判定，不依赖 `operationName`；resolver 不直接写 HTTP header） | 提案 §3.1.2；D24 |
| `src/graphql/plugins/pat-no-store.ts` | 新增 | Yoga 插件 `usePatNoStore()`：`onParams` 对**解析后的 query 文本**做 `includes('createPersonalAccessToken')` 判断（覆盖匿名 mutation、任意 operationName、字段别名；只做字符串判断，不记录/不输出 query 内容），在请求级 `WeakMap<Request, boolean>` 标记；`onResultProcess` 若标记则 `response.headers.set('cache-control','no-store')`；插件注册到 `createYoga({ plugins:[usePatNoStore()] })`。**不按 `operationName` 判定** | F19；D24；返工阻塞 1 |
| `src/graphql/resolvers/index.ts` | 修改 | Query/Mutation 展开 `patResolvers`；**注意**：无类型级 resolver，无需登记类型合并键（对齐 backend-rules「resolver 合并清单」陷阱） | 仓库 resolver 注册模式 |
| `src/graphql/resolvers/settings.ts` | 修改 | 第 16 分支 `personalAccessTokens`：`degrade(() => patService.listByUser(userId), [], 'personalAccessTokens')`；`Promise.all` 数组与返回对象同步增字段 | 提案 §3.1.3；F14/D25 |
| `src/graphql/resolvers/settings.test.ts` / `src/graphql/schemas/settings.test.ts` | 修改 | 分支数 15 → **16**；新增 PAT 分支 stub/字段断言；既有分支逐字不变 | F14；T-GQLPAT2 |

#### 3.2.3 agent-api：MCP 公共层（Phase 3）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/services/control-plane-mcp/types.ts` | 新增 | `ControlPlaneAuth`（patId/userId/tenantId/workspaceIds/scopes）、`ToolError`、`ToolResult`、`WorkspaceScope`、`McpToolDefinition`、`ControlPlaneSession` 类型 | 提案 §2.3/§3.2 |
| `src/services/control-plane-mcp/errors.ts` | 新增 | 错误码常量与映射：`SCOPE_DENIED`/`WORKSPACE_NOT_FOUND`/`VALIDATION_ERROR`/`SESSION_NOT_FOUND`/`RESOURCE_NOT_FOUND`/`READ_ONLY_WORKSPACE`/`INTERNAL_ERROR`；`toToolError(err)` 把 `global workspace is read-only` → `READ_ONLY_WORKSPACE`、`Session not found`/`session is ended` → `SESSION_NOT_FOUND`、`WorkgroupError NOT_FOUND`/`INVALID_STATE`/工作流不存在 → `RESOURCE_NOT_FOUND`、其余 → `INTERNAL_ERROR`；未知工具 → `RESOURCE_NOT_FOUND`（D15/D22） | 提案 §3.2.3；D15 |
| `src/services/control-plane-mcp/auth.ts` | 新增 | Express 中间件/助手：从 `Authorization: Bearer` 提取、拒绝 query/cookie；调用 `patService.authenticate`；401 body `{error,code}`；成功把 `ControlPlaneAuth` 挂到请求作用域（不写日志原文） | 提案 §3.2.1/§3.3；D11/D13 |
| `src/services/control-plane-mcp/rate-limit.ts` | 新增 | Redis 固定窗口：`ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}`，`INCR` + `EXPIRE 120`；超限 429 + `Retry-After`（到下一分钟）；Redis 失败放行 + `warn`（fail-open）；读写工具同额度 | 提案 §4.2/§5.3；D12 |
| `src/services/control-plane-mcp/workspace-scope.ts` | 新增 | 授权裁决助手：`resolveVisibleAllowlist(auth)`（`workspaceService.accessibleWorkspaces` ∩ allowlist）；`assertWorkspaceAllowed(auth, workspaceId)`；`runInWorkspace(auth, workspaceId, fn)`（`runWithRequestAuth` 构造 `AuthenticatedUser` + `resolveWorkspaceContext`，再回填 `runWithRequestAuth` 上下文）；`runInAllowedWorkspaces`（无显式 workspaceId 的列表工具逐工作区执行并合并）；`resolveResourceWorkspace(resourceModel, id, auth)`（按 `{_id, tenantId}` 显式点查 → 取 workspace 字段 → allowlist 校验，再进上下文） | 提案 §3.3/§5.2；D16 |
| `src/services/control-plane-mcp/audit.ts` | 新增 | 每次工具调用/鉴权失败落一条结构化日志：`component:'control-plane-mcp'`，字段仅 `patId/userId/tenantId/toolName/workspaceId?/result/durationMs`；**禁止**写 `text/prompt/task/rawToken/Authorization/响应正文`；成功 `info`、限流/越权 `warn`、异常 `error({err})`；PAT 创建/撤销 `component:'pat'` 各一条 `info` | 提案 §5.3；D23 |
| `src/services/control-plane-mcp/server.ts` | 新增 | 官方 SDK `McpServer` 实例：声明 `tools` 能力；`registerTool` 10 工具（schema 与契约一致）；每个 MCP 会话一个 `StreamableHTTPServerTransport`（`sessionIdGenerator: randomUUID`），进程内 `Map<sessionId,{server,transport,auth,lastActiveAt}>`；POST 初始化创建、后续按 `Mcp-Session-Id` 路由；**GET/DELETE/POST 必须校验会话所属 `patId` 与当前 Bearer 一致（不一致按 404，不泄露）**；GET SSE / DELETE 终止；**空闲 TTL 30min + 每 60s 未 ref 定时清扫 + 单进程上限 500 会话（超限淘汰最旧 `lastActiveAt`）**；未知/失效会话 404；单副本约束注释 | 提案 §3.2.1/D7/D10；F4；D13；PR #740 返工 Minor 1 |
| `src/routes/control-plane-mcp.ts` | 新增 | Express Router：`POST/GET/DELETE /`；POST 读取 `req.body`（全局 `express.json()` 已解析）；先 Bearer 鉴权 → 401/429 → `runWithRequestAuth` 包裹 `transport.handleRequest(req,res,req.body)`；GET/DELETE 同样鉴权并复用会话；`OPTIONS` 走既有 CORS；不把 body 写入日志 | 提案 §3.2.1；D14 |
| `src/index.ts` | 修改 | `app.use('/mcp/control-plane', controlPlaneMcpRouter)`（在 `/graphql` 之前、`express.json()` 之后）；`createYoga` 增加 `plugins:[usePatNoStore()]`；删除按 operationName 判定的方案 | F3；D14/D24 |
| `package.json` + 根 lockfile | 修改 | 新增依赖 `@modelcontextprotocol/sdk@^1.32.2`、`zod@^4.6.7`（SDK 的 peer）；不改 Node 版本 | 提案 §6.1；F2 |

#### 3.2.4 agent-api：10 个控制面工具（Phase 4/5）

| 文件/工具 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/services/control-plane-mcp/tools.ts` | 新增 | 工具注册表 + 10 handler；统一 `assertScope` → `resolve workspace` → 服务层调用 → `audit`；所有输出为结构化 JSON，不返回令牌/Key/凭据字段 | 提案 §3.2.2/§5.2 |
| `list_workspaces` | 新增 | 无 scope；`resolveVisibleAllowlist` 返回 `{id,name,type,myRole,readOnly}`；只含 allowlist ∩ 当前可见集 | 提案 §3.2.2；D12 |
| `list_controllers` | 新增 | `SESSIONS_READ`；`workspaceId?`；无显式 workspace 时逐 allowlist 执行 `controllerService.findAllByUser`，合并并附 `workspaceId`；输出 `{id,name,type,status,online,workspaceId,lastHeartbeatAt}`（`online = status==='online'`；`mapController` 不含 workspaceId，由迭代上下文补） | 提案 §3.2.2；F27/D16 |
| `list_sessions` | 新增 | `SESSIONS_READ`；`workspaceId?`/`status?`/`limit`/`cursor?`；扩展 `sessionService.findAllByUser` 可选 `{status,limit,cursor}`（`createdAt:-1,_id:-1`；`cursor` 为不透明 `base64(createdAt\|id)`，查询 `$or:[{createdAt:{$lt}}, {createdAt, _id:{$lt}}]`，缺省 20 / 上限 100）；输出 `id/title/status/controllerId/acpServerType/workspaceId/projectWorkspaceId/createdAt/updatedAt/endedAt`（`workspaceId`=租户、`projectWorkspaceId`=ControllerWorkspace） | 提案 §3.2.2/§7.1；D16/D17 |
| `get_session_summary` | 新增 | `SESSIONS_READ`；`sessionId`；`resolveResourceWorkspace(Session)` → allowlist 校验 → `sessionService.findById` + `getMessages(limit:10)`；输出元数据（含 `workspaceId`/`projectWorkspaceId`）+ 最近消息摘录（每条 text 截断 500，**不含附件/base64**）；越界统一 `SESSION_NOT_FOUND` | 提案 §3.2.2/D13；D16 |
| `list_workflows` | 新增 | `WORKFLOWS_READ`；`workspaceId?`/`limit`；逐 allowlist 执行 `configuredWorkflowService.listForUser`（扩展可选 `{limit,cursor}`），输出 `id/name/controllerId/workspaceId/sourceKind/createdAt`（`workspaceId`=租户） | 提案 §3.2.2；D17 |
| `get_workflow_run` | 新增 | `WORKFLOWS_READ`；`workflowInstanceId`；`resolveResourceWorkspace(WorkflowInstance)` → allowlist → `workflowInstanceService.findById`；输出实例元数据（含 `workspaceId`/`projectWorkspaceId`）+ 节点 `id/nodeKey/type/name/status/stage/dependsOn/sessionId/startedAt/reworkedAt/reworkCount/rejectInfo/failInfo`；**无独立事件集合，节点状态字段即事件面** | 提案 §3.2.2；F24/D21 |
| `create_session` | 新增 | `SESSIONS_WRITE`；显式 `workspaceId`（租户）→ allowlist；`controllerId` + `projectWorkspaceId`（ControllerWorkspace，映射 `SessionService.create.workspaceId`）；`acpServerType` 缺省 `opencode`；`enableWorktree/worktreeBranchSuffix/existingWorktreePath/modeId/modelId/systemPrompt/additionalDirectories/mcpServerIds/customMcpServerIds/initialPrompt` 忠实投影 `CreateSessionInput`；返回 `{sessionId,status,queuedPromptId,initialPromptAccepted}`（提供 prompt 成功 `true`、失败 `false`、未提供 `null`）；`initialPrompt` 在会话创建成功后经 `sessionQueueService.enqueue` 投递（**不直接 addMessage**），入队失败不回滚已建会话，返回 `initialPromptAccepted:false` + 错误码 | 提案 §3.2.2/D21；F8/F9；D18 |
| `send_session_message` | 新增 | `SESSIONS_WRITE`；`sessionId`/`text`；`resolveResourceWorkspace(Session)` → allowlist → **共享 `sessionMessageService.sendUserMessage`**（归属 → `assertSessionWritable` → `checkpointService.isRevertInProgress` → `sessionService.addMessage`），与 GraphQL `sendSessionMessage` 同序同语义；返回 `{messageId,sessionId,createdAt}` | 提案 §3.2.2；F10；D19 |
| `trigger_workflow` | 新增 | `WORKFLOWS_TRIGGER`；显式 `workspaceId`（租户）+ `configuredWorkflowId` + `controllerId` + `projectWorkspaceId` + `name?` + `createWorkflowWorktree?`；`configuredWorkflowService.findById`（并按 `resourceWorkspaceId`/controller 归属校验）→ 以配置快照 `nodes` 投影 `InstantiateWorkflowInput` → `workflowInstanceService.instantiate`；`name` 缺省配置名；返回 `{instanceId,name,firstNodeStatus}` | 提案 §3.2.2；F11/F25；D20 |
| `dispatch_workgroup_task` | 新增 | `WORKGROUPS_DISPATCH`；`workgroupId`/`task`；`resolveResourceWorkspace(Workgroup)` → allowlist → `workgroupService.sendMessageByHuman(userId, workgroupId,{body:task})`；返回 `{messageId,slug,subject,sender}`；`WorkgroupError NOT_FOUND`/`INVALID_STATE`（已归档/已删除）→ `RESOURCE_NOT_FOUND`、全局限工作区只读 → `READ_ONLY_WORKSPACE` | 提案 §3.2.2；F12/F13；D22 |
| `src/services/session-message-service.ts` | 新增 | 抽出 GraphQL `sendSessionMessage` 的归属/只读/回滚在途/addMessage 四步，供 GraphQL 与 MCP 共用；错误文案与调用顺序逐字保持 | F10；D19 |
| `src/graphql/resolvers/session.ts` | 修改 | `sendSessionMessage` 改为调用 `sessionMessageService.sendUserMessage`；返回结构与既有逐字一致，既有单测/API 回归 | D19 |
| `src/services/session.ts` | 修改 | `findAllByUser` 增可选 `{status,limit,cursor}`（缺省行为不变）；无其他语义改动 | F8/F10；D17 |
| `src/services/workflow/configured.ts` | 修改 | `listForUser` 增可选 `{limit,cursor}`（缺省行为不变） | F11；D17 |

#### 3.2.5 agent-api：GraphQL `sendSessionMessage` 抽取影响面

- `src/graphql/resolvers/session.ts` 的 `sendSessionMessage` 现有四步（F10）抽到 `src/services/session-message-service.ts`，resolver 只保留鉴权与错误映射；**不改变** `session is ended` / `revert in progress` 文案与 HTTP/SSE 行为。
- 既有 `servers/agent-api/src/graphql/resolvers/session.test.ts`、`tests/api/src/agent-api/session.test.ts`、`session-queue.test.ts` 必须全绿（零回归）。

#### 3.2.6 其他后端子项目

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | **零改动** | PAT 是前台用户能力；管理后台不展示/不管理 PAT；无计费/租户/镜像变更 |
| `servers/controller-api` | **零改动** | 控制面 MCP 由 agent-api 直接对外提供；工具最终复用既有 `session:command`/Redis 链路，控制器协议不变 |
| `servers/cloud-controller` | **零改动** | 云电脑生命周期与工作负载不涉及 PAT/控制面 MCP |
| `packages/agent-controller`（agent-gear） | **零改动** | 外部 MCP 客户端直连 agent-api；agent-gear 既非客户端也非服务端；无 CLI/协议增量 |

### 3.3 frontend

#### agent-web：PAT 设置页（Phase 6）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/graphql/queries.ts` | 修改 | `SETTINGS_OVERVIEW` 增 `personalAccessTokens { id name tokenPrefix workspaceIds scopes status expiresAt revokedAt lastUsedAt createdAt }` | 提案 §3.1.3；F19 |
| `src/graphql/pat.ts` | 新增 | `CREATE_PERSONAL_ACCESS_TOKEN`、`REVOKE_PERSONAL_ACCESS_TOKEN`（`gql` 文档，供 codegen）；字段与契约逐字 | 提案 §3.1.2 |
| `src/graphql/types.ts` | 修改 | 新增 `PatScope` / `PatStatus` / `PersonalAccessTokenData` / `CreatePersonalAccessTokenInputData` / payload 类型；`SettingsOverviewData` 增 `personalAccessTokens`；`CreatePersonalAccessTokenMutation` / `RevokePersonalAccessTokenMutation` | F19 |
| `src/graphql/generated/*` | 重新生成 | `pnpm run graphql:codegen`；禁止手改 | frontend-rules L1 |
| `src/lib/pat.ts` | 新增 | 纯函数：`PAT_SCOPE_PRESETS`（查看 = `SESSIONS_READ,WORKFLOWS_READ`；调度 = 全部 5）、`buildScopes(preset)`、`expiryFromPreset(7|30|90|custom)`（自定义日 23:59:59 本地→ISO）、`maskToken(prefix)`、`buildMcpConfig(endpoint)`（`mcpServers` JSON，`Authorization: Bearer <你的令牌>` 占位，**不填真实令牌**）、`patStatusLabel()`、`scopeSummary()`；`endpoint` 取 `getApiBase()`（`@/lib/api-base`）并拼 `/mcp/control-plane` | 提案 §5.5；D25/D26 |
| `src/components/settings/PersonalAccessTokenSection.tsx` | 新增 | 「账号与安全」内 PAT 卡片：标题/说明/「创建令牌」按钮；列表列名称、前缀、权限、工作区、创建/到期/最近使用、状态徽标、行操作「接入配置」「撤销」；数据取 `useSettingsOverview().data.personalAccessTokens`；空态；分支失败 degrade 为空数组呈现空态（GraphQL 无 per-branch 错误信号），仅整查询失败时内联错误 + 重试；不新增轮询 | 提案 §5.5；F19；ui-ux-standards §5.2 |
| `src/components/settings/CreatePersonalAccessTokenDialog.tsx` | 新增 | `Dialog`（`rounded-lg`、`text-xs` 底线）：名称、工作区多选（`useWorkspaceAccess().myWorkspaces` **仅取当前工作区同租户**，无需新查询）、权限预设、有效期 7/30/90/自定义日期；确认前授权摘要；提交调用 mutation，成功后切一次性展示弹窗并 `refetchSettings()` | 提案 §5.5；F26；D5 |
| `src/components/settings/PersonalAccessTokenRevealDialog.tsx` | 新增 | 一次性 `rawToken` 展示 + 复制 + 「仅此一次展示」警示 + 「接入配置」入口 + 「完成」；关闭即清空组件内存态；列表仅 `tokenPrefix` | 提案 §5.5；D24 |
| `src/components/settings/McpAccessGuideDialog.tsx` | 新增 | 通用 MCP JSON 配置片段（Claude Code / Cursor / Codex）、复制按钮、三步接入说明、令牌占位说明；复制成功 Toast；长 JSON `min-w-0 overflow-x-auto` | 提案 §5.5；D26 |
| `src/lib/settings-categories.ts` | 修改 | `account` 描述补「访问令牌」；`SECTION_TO_CATEGORY` 增 `access-token` / `access-token-section` → `account`（兼容深链） | 设置页分类规范 |
| `src/pages/SettingsPage.tsx` | 修改 | `account` 分类渲染 `PersonalAccessTokenSection`（位于个人资料之后、第三方登录之前）；其余分类/移动端折叠/单次聚合语义不变 | 提案 §5.5；F19 |

#### agent-web：InputBox 语音输入（Phase 7）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `src/types/speech-recognition.d.ts` | 新增 | 最小 `SpeechRecognition` / `SpeechRecognitionEvent` / `SpeechRecognitionErrorEvent` / `Window` 扩展声明（Web Speech API 不在标准 lib.dom 覆盖内） | D27 |
| `src/lib/dictation.ts` | 新增 | 纯函数：`getSpeechRecognitionCtor()`（`window.SpeechRecognition \|\| window.webkitSpeechRecognition`）、`isDictationSupported()`、`applyDictation({base,committed,interim,anchor})`、`revertDictation(value, ranges)`（按已插入区间差量回退，保留录音前与手动编辑内容）、`truncateDictationSegment()`；错误码→中文提示映射 | 提案 §5.4/D15/D17；D26 |
| `src/hooks/useDictation.ts` | 新增 | 状态机 `idle/requesting/recording/error`；启动前拍照（`value`/`selectionStart`/`selectionEnd`）；`continuous=true`、`interimResults=true`、`lang=navigator.language \|\| 'zh-CN'`；`onresult` interim 原位替换、final 定稿推进锚点；`onend` 在仍 recording 时有限重启（连续空结果 ≤3 次），否则收敛 idle；`onerror` 映射 `not-allowed/service-not-allowed` → 权限 Toast、`no-speech` → 未识别提示、`network` → 服务不可用；`stop()` 保留文字、`cancel()` 差量回退、`dispose()` 释放识别器；组件卸载/切换 `sessionId` 自动 stop（保留） | 提案 §5.4；D26 |
| `src/components/session/DictationStatusBar.tsx` | 新增 | 录音态条：脉冲红点 + 「正在录音…」+「停止」「取消」；`text-xs`、语义 Token（`destructive`），不嵌套卡片 | ui-ux-standards §3.2/§6；提案 §5.4 |
| `src/components/session/InputBox.tsx` | 修改 | 底栏右侧新增麦克风按钮（`Mic` 图标，`aria-label="语音输入"`，不支持不渲染；`disabled` 时禁用）；接入 `useDictation`，把转写文本写回受控 `input` 并 `setSelectionRange`；录音中渲染 `DictationStatusBar`；停止保留、取消回退；不阻塞图片/片段/命令/队列/纠偏/草稿/IME 既有逻辑 | 提案 §5.4/D16；F20 |
| `src/components/session/InputBox.tsx` | 修改（草稿） | 语音写入沿用既有 `localStorage` 草稿持久化；切换会话时先 stop 再切换（不产生悬挂录音） | PRD §4.3 |

#### admin-web

| 子项目 | 改动 | 理由 |
|---|---|---|
| `apps/admin-web` | **零改动** | PAT 是前台用户自助能力，管理后台不承载 |

### 3.4 infra（发布 / 可观测性 / 环境变量）

| 文件/项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/observability/src/logger.ts` | 修改 | `REDACT_PATHS` 增 `rawToken`、`*.rawToken`（`token`/`*.token` 已存在）；不新增裸 `*.value` | 契约 §6.1；F18 |
| `servers/{admin-api,agent-api,controller-api,cloud-controller}/src/observability/logger.ts`、`packages/agent-controller/src/observability/logger.ts` | 生成物 | **禁止手改**；执行 `node scripts/sync-observability.mjs` 同步 5 副本一并提交；`--check` 进验证清单 | common-rules vendor 流程 |
| `scripts/sync-observability.mjs` | 零改动 | 仅执行，不改脚本 | — |
| `.github/workflows/*` | 零改动 | 既有 CI 覆盖 `pnpm --dir servers/agent-api test/build`、`apps/agent-web graphql:check/build/test`、`tests/api`；无新流水线 | 仓库 CI 现状 |
| 对外网关/入口 | 发布配置（非仓库文件） | 确认公网/反代将 `/mcp/control-plane` 路由到 agent-api（与 `/graphql` 同源）；仓库无 ingress 清单，列上线步骤人工核对 | 提案 §3.2.1；D28 |
| Aspire `aspire/AgentGear.AppHost/AppHost.cs` | 可选修改 | 仅为本地显式化 `CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN=60`；不配置也走 config 缺省，不阻塞 | D28 |
| `aspire/manifest/*` | 零改动（除非 AppHost 显式加 env 后重新 `aspire publish`） | 默认值由 agent-api config 兜底 | 最小改动 |
| 数据库/Redis | 迁移 037；Redis 仅限流临时键 | 无持久化审计集合；限流键 TTL 120s 自然过期 | 提案 §4.2 |
| 环境变量 | 仅 1 个可选新增 | `CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN`（默认 60）；无新密钥；PAT 不依赖签名 secret | 提案 §7.1；D12/D28 |

### 3.5 qa（测试）

| 文件/项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/personal-access-token-service.test.ts` | 新增 | T-PAT1~8：签发格式/哈希/前缀、创建校验、上限、撤销幂等、过期、lastUsedAt 节流、跨租户/越界工作区 | 提案 §5.1；§5 矩阵 |
| `servers/agent-api/src/graphql/schemas/pat.test.ts` | 新增 | T-CONTRACT1：契约文本双写守卫（枚举/错误文案/字段/`String` 时间） | 仓库契约双写先例 |
| `servers/agent-api/src/graphql/resolvers/pat.test.ts` | 新增 | T-GQLPAT1：resolver 薄封装、错误白名单逐字、列表不含 rawToken；`no-store` 由插件测试覆盖 | 提案 §3.1 |
| `servers/agent-api/src/graphql/plugins/pat-no-store.test.ts` | 新增 | T-GQLPAT3：匿名 mutation/自定义 operationName/别名三态均带 `cache-control:no-store`；普通查询不带；WeakMap 清理；不记录 query 内容 | 返工阻塞 1；D24 |
| `servers/agent-api/src/graphql/resolvers/settings.test.ts`、`schemas/settings.test.ts` | 修改 | T-GQLPAT2：16 分支；PAT 分支 degrade；只读上下文其余分支不受影响 | F14 |
| `servers/agent-api/src/services/control-plane-mcp/*.test.ts` | 新增 | T-CPMCP1~14：Bearer 解析/401 码、限流 key/429/fail-open、workspace 裁决（allowlist ∩ visible）、resource 反查、scope 矩阵、错误映射、审计字段白名单、工具 schema 与契约逐字 | 提案 §3.2/§5.2/§5.3 |
| `servers/agent-api/src/services/control-plane-mcp/server.test.ts` | 新增 | T-CPMCP15：initialize/tools/list/tools/call/ping 协议层；会话 Map 生命周期；空闲 TTL/上限淘汰；未知工具 → `RESOURCE_NOT_FOUND` | 提案 §3.2.1；D13/D15；返工 Minor 1 |
| `servers/agent-api/src/models/personal-access-token.test.ts` | 新增 | T-PAT9：状态派生、索引声明、`tokenPrefix` 不泄露随机段 | 提案 §4.1 |
| `servers/agent-api/src/models/tenant-isolation.test.ts` | 修改 | T-ISO：27 集合矩阵 + `findOne({tokenHash})` 不注入 tenantId 豁免断言 | F15；D29 |
| `servers/agent-api/src/migrations/037-personal-access-tokens.test.ts` | 新增 | T-MIG037：索引幂等/唯一约束/默认名替换 | F17 |
| `apps/agent-web/src/lib/__tests__/pat.test.ts` | 新增 | T-WEBPAT1：scope 预设、到期计算、配置片段 JSON/占位、掩码 | §3.3；D25 |
| `apps/agent-web/src/components/settings/__tests__/PersonalAccessTokenSection.test.tsx` | 新增 | T-WEBPAT2~5：列表/状态徽标/空态/内联错误/撤销确认/成功后刷新；一次性展示关闭后不可恢复；接入配置复制；表单校验 | 提案 §5.5；frontend-rules L2 |
| `apps/agent-web/src/components/settings/__tests__/CreatePersonalAccessTokenDialog.test.tsx` | 新增 | T-WEBPAT6：工作区多选、权限预设、有效期四态、提交 payload 逐字 | PRD 功能点 1 |
| `apps/agent-web/src/components/settings/__tests__/McpAccessGuideDialog.test.tsx` | 新增 | T-WEBPAT7：JSON 片段、复制、占位说明 | PRD 功能点 2 |
| `apps/agent-web/src/components/settings/__tests__/McpAccessGuideDialog.browser.test.tsx` | 新增 | T-WEBPAT8：窄视口长 JSON 无横向溢出、≥12px | ui-ux-standards §5.3 |
| `apps/agent-web/src/lib/__tests__/dictation.test.ts` | 新增 | T-DICT1~5：能力探测、interim/final 插入、锚点、取消差量、错误映射 | 提案 §5.4 |
| `apps/agent-web/src/hooks/__tests__/useDictation.test.tsx` | 新增 | T-DICT6~10：录音态、停止保留、取消回退、权限拒绝 Toast、生命周期释放 | 提案 §5.4 |
| `apps/agent-web/src/components/session/__tests__/InputBox.dictation.test.tsx` | 新增 | T-DICT11~14：不支持不渲染、支持渲染、录音条、手动输入不破坏、既有发送/队列/命令回归 | F20；PRD 功能点 4 |
| `apps/agent-web/src/components/session/__tests__/InputBox.dictation.browser.test.tsx` | 新增 | T-DICT15：窄视口录音条/麦克风按钮不溢出、最小字号 | ui-ux-standards |
| `tests/api/src/agent-api/control-plane-pat.test.ts` | 新增 | API-PAT1~12（GraphQL PAT） | 独立 spec |
| `tests/api/src/agent-api/control-plane-mcp-protocol.test.ts` | 新增 | API-MCP1~10（协议/鉴权/限流/会话） | 独立 spec |
| `tests/api/src/agent-api/control-plane-mcp-tools.test.ts` | 新增 | API-MCP11~30（6 查询 + 4 调度 + 校验/错误） | 独立 spec |
| `tests/api/src/agent-api/control-plane-mcp-isolation.test.ts` | 新增 | API-MCP31~36（跨租户/allowlist/scope/撤销/删除联动/脱敏） | 独立 spec |
| `tests/api/src/agent-api/support/control-plane.ts` | 新增 | 测试基建：PAT 工厂、raw JSON-RPC 客户端（initialize/session header）、fake controller、Mongo/Redis 直连、事件记录 | 独立 spec §3 |
| `tests/api/src/agent-api/settings-overview.test.ts` | 修改 | 断言 `personalAccessTokens` 分支；分支计数文案同步；其余分支逐字段不变 | F29 |
| `tests/e2e` | **零新增** | 外部 MCP 真实客户端依赖网络/第三方版本，CI 不确定；以 API 集成 + 上线冒烟清单覆盖 | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `servers/agent-api` 全量单测、`tests/api` 既有全量、`apps/agent-web` unit+browser、`graphql:check`、`node scripts/sync-observability.mjs --check` 全绿 | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织；每个 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源。

- **红（先写测试）落点**：
  - **Phase 0**：`pat.test.ts` 契约双写守卫（契约未落即红）；`control-plane-mcp-protocol.test.ts` 工具清单守卫（契约表格与实现同现）。
  - **Phase 1**：`personal-access-token-service.test.ts`（令牌格式、SHA-256、创建校验、上限、撤销幂等、过期、`lastUsedAt` 节流、跨租户）；`personal-access-token.test.ts`（状态派生/索引）；`tenant-isolation.test.ts`（27 集合 + `findOne({tokenHash})` 豁免）；`037-*.test.ts`（索引幂等/唯一）。
  - **Phase 2**：`resolvers/pat.test.ts`（rawToken 仅一次、列表无原文、错误文案逐字、匿名/自定义 operationName/别名三态 `no-store`）；`plugins/pat-no-store.test.ts`（query 文本检测/WeakMap/header）；`settings.test.ts`（16 分支 + degrade）。
  - **Phase 3**：`control-plane-mcp/auth.test.ts`（401 三码、JWT 拒绝、query/cookie 拒绝）；`rate-limit.test.ts`（key/429/Retry-After/fail-open）；`workspace-scope.test.ts`（allowlist ∩ visible、resource 反查、跨租户）；`server.test.ts`（initialize/tools/list/ping/未知工具/会话 Map）。
  - **Phase 4**：`tools.query.test.ts`（6 查询工具字段、分页、截断、无附件、越界统一 not found、scope 矩阵）。
  - **Phase 5**：`tools.dispatch.test.ts`（create_session 投影/队列、send_session_message 共享服务、trigger_workflow 必填参数、dispatch_workgroup_task 映射、只读拦截）。
  - **Phase 6**：`lib/pat.test.ts`、`PersonalAccessTokenSection.test.tsx`、`CreatePersonalAccessTokenDialog.test.tsx`、`McpAccessGuideDialog.test.tsx`、browser 溢出。
  - **Phase 7**：`lib/dictation.test.ts`、`hooks/useDictation.test.tsx`、`InputBox.dictation.test.tsx`、browser 布局。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试；例如先做 PAT 单租户/单 workspace，再补跨租户与删除联动；先做 list_workspaces/list_sessions，再补 get_* 与调度。
- **重构**：全绿后收敛单一来源——令牌形态/哈希/前缀只在 `personal-access-token-service.ts`；workspace 裁决只在 `workspace-scope.ts`；错误码映射只在 `errors.ts`；审计字段只在 `audit.ts`；GraphQL 与 MCP 的发送消息只在 `session-message-service.ts`；前端 scope 预设/配置片段只在 `lib/pat.ts`；语音插入/差量只在 `lib/dictation.ts`。**RED 状态不重构**。
- **状态语义回填**：`SessionService.findAllByUser` / `ConfiguredWorkflowService.listForUser` 的缺省参数必须保持既有 GraphQL 行为逐字不变；新增 `status/limit/cursor` 只在控制面工具显式传入时生效。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本需求 **不新增聚合/实体/状态机**（PAT 聚合已由上游领域模型同步；语音无领域概念）：

- **`10-身份与租户/01-聚合与实体.md`**：实现期核对 `PersonalAccessToken` 字段（`userId`/`tenantId`/`name`/`tokenHash`/`tokenPrefix`/`workspaceIds`/`scopes`/`expiresAt`/`revokedAt`/`lastUsedAt`/timestamps）、索引（`tokenHash` unique、`{userId,createdAt}`、`{tenantId}`）、状态派生（REVOKED > EXPIRED > ACTIVE）与代码一致；不一致以代码为准回写。
- **`10-身份与租户/00-上下文概览.md`**：核心不变量「PAT 原文零外泄 / 不提权」、错误白名单、跨上下文关系按实现核对。
- **`01-通用语言-术语表.md`**：PAT / 控制面 MCP / scope 术语不新增；如实现命名与术语冲突，回写同义口径。
- **`02-上下文地图.md`**：本能力小节已因合入 main 顺延为 **3.9**；集成方式「对外控制面 MCP（PAT 鉴权）」与实现工具数（6 查询 + 4 调度）核对。
- **`90-密钥与工具/00-上下文概览.md`**：核对「对外 / 对内」方向辨析；不新增令牌类型。
- **8b 语音**：不涉及领域概念、术语、状态机或权限；转写文本仍以普通消息文本进入既有链路，无领域模型变更。

**回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **PAT / GQLPAT / CPMCP / CPMCPQ / CPMCPD / WEBPAT / DICT / MIG / ISO / CONTRACT**；`API-PAT*` / `API-MCP*` 为独立 API 集成测试（见 [[20261209-feat-control-plane-mcp-dictation-api-spec.md]]）。测试栈沿用 Vitest（node/jsdom/browser）+ `tests/api` 串行口径；fake controller 必须带延迟/错误变体（common-rules Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约 | T-CONTRACT1 | PAT 契约双写 | `contracts/pat.graphql` 与 `schemas/pat.ts` 的枚举/错误文案/字段/`String` 时间逐字同现；无 `DateTime` |
| 契约 | T-CONTRACT2 | MCP 工具清单双写 | 10 工具名/必填参数与 `contracts/control-plane-mcp.md` 表格逐字一致 |
| 单测（PAT） | T-PAT1 | 令牌签发 | `^zag_pat_1_[0-9a-f]{48}$`；`tokenHash=sha256(raw)`；`tokenPrefix` 为前缀 + `…`；DB 无原文 |
| 单测（PAT） | T-PAT2 | 创建校验 | 名称空/超长、workspaceIds 空/越界/跨租户、scopes 空/非法、过期时间过去 → 逐字白名单 |
| 单测（PAT） | T-PAT3 | 上限 | 同用户/同租户 20 个未撤销后第 21 个 `personal access token limit reached` |
| 单测（PAT） | T-PAT4 | 撤销幂等 | 首次写 `revokedAt`；再次返回同一 `revokedAt` 不报错；他人/跨租户 → `personal access token not found` |
| 单测（PAT） | T-PAT5 | 状态派生 | `revokedAt` 优先于 `expiresAt`；`expiresAt<=now` → EXPIRED；否则 ACTIVE |
| 单测（PAT） | T-PAT6 | 鉴权前置点查 | `findOne({tokenHash})` 不带 userId 时 tenant-scope 不注入；命中后返回 userId/tenantId/scopes/workspaceIds |
| 单测（PAT） | T-PAT7 | lastUsedAt 节流 | 60s 内多次鉴权只写一次；失败鉴权不更新 |
| 单测（PAT） | T-PAT8 | 原文零外泄 | list/出参/审计字段不含 rawToken；`REDACT_PATHS` 覆盖 `rawToken`/`*.rawToken` |
| 单测（GQL） | T-GQLPAT1 | PAT resolver/`no-store` | create 返回 rawToken 一次；list 无 rawToken；撤销幂等；错误透传白名单；匿名 mutation/自定义 operationName/别名均带 `cache-control:no-store`（不依赖 operationName） |
| 单测（GQL） | T-GQLPAT2 | settingsOverview 16 分支 | PAT 分支 degrade；其余 15 分支逐字不变；只读上下文不阻塞 PAT 列表 |
| 单测（GQL） | T-GQLPAT3 | `no-store` 插件 | 匿名 mutation/自定义 operationName/字段别名均带 `cache-control:no-store`；普通查询不带；不按 operationName 判定；不记录 query 内容 |
| 单测（MCP） | T-CPMCP1 | Bearer 鉴权 | 缺失/非法/过期/撤销 → 401 + `PAT_INVALID`/`PAT_EXPIRED`/`PAT_REVOKED`；登录 JWT 也 401 |
| 单测（MCP） | T-CPMCP2 | 限流 | Redis key `ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}`；超限 429 + `Retry-After`；不同 PAT 不互相影响；Redis 故障放行 |
| 单测（MCP） | T-CPMCP3 | workspace 裁决 | allowlist ∩ 可见集；显式 workspace 越界/跨租户 → `WORKSPACE_NOT_FOUND`；resource 反查走 `{_id,tenantId}` |
| 单测（MCP） | T-CPMCP4 | scope 矩阵 | 10 工具 × 5 scope；缺 scope → `SCOPE_DENIED` `scope not granted`；`list_workspaces` 无门控 |
| 单测（MCP） | T-CPMCP5 | 错误映射 | `global workspace is read-only` → `READ_ONLY_WORKSPACE`；`Session not found`/`session is ended` → `SESSION_NOT_FOUND`；未知工具 → `RESOURCE_NOT_FOUND`；其余 → `INTERNAL_ERROR` |
| 单测（MCP） | T-CPMCP6 | 审计脱敏 | `component:'control-plane-mcp'` 字段白名单；`text/prompt/task/rawToken/authorization/响应正文` 零字段 |
| 单测（MCP） | T-CPMCP7 | 会话 Map | initialize 创建 `Mcp-Session-Id`；后续按头复用；DELETE 移除；未知/patId 不匹配会话 404；空闲 30min 自动清理；上限 500 淘汰最旧 `lastActiveAt`；单副本约束注释 |
| 单测（查询） | T-CPMCPQ1 | list_workspaces | 仅 allowlist ∩ 可见；含 `myRole/readOnly`；无 scope 仍可查 |
| 单测（查询） | T-CPMCPQ2 | list_controllers | 逐 workspace 合并；`online` 派生；越界不返回 |
| 单测（查询） | T-CPMCPQ3 | list_sessions | `limit` 缺省 20/上限 100；`cursor` 稳定分页；`status` 过滤；不含他人/他工作区 |
| 单测（查询） | T-CPMCPQ4 | get_session_summary | 元数据 + 最近 10 条摘录；每条 ≤500；不含附件/base64；越界 `SESSION_NOT_FOUND` |
| 单测（查询） | T-CPMCPQ5 | list_workflows / get_workflow_run | 仅 allowlist；实例节点状态/时间/reject/fail；无事件集合依赖 |
| 单测（调度） | T-CPMCPD1 | create_session | `CreateSessionInput` 投影逐字；`projectWorkspaceId` 落 `controllerWorkspaceId`；租户 `workspaceId` 落 `workspaceId`；`initialPrompt` 入 `SessionQueuedPrompt` PENDING |
| 单测（调度） | T-CPMCPD2 | create_session 边界 | 缺 `initialPrompt` 不建队列；project workspace 不属 controller → `WORKSPACE_NOT_FOUND`；全局只读 → `READ_ONLY_WORKSPACE` |
| 单测（调度） | T-CPMCPD3 | send_session_message | 与 GraphQL 同序（归属→writable→revert→addMessage）；返回 messageId；只读/不存在 → `SESSION_NOT_FOUND` |
| 单测（调度） | T-CPMCPD4 | trigger_workflow | 配置快照 nodes 投影；缺 controllerId/projectWorkspaceId → `VALIDATION_ERROR`；配置不存在 → `RESOURCE_NOT_FOUND` |
| 单测（调度） | T-CPMCPD5 | dispatch_workgroup_task | `sendMessageByHuman` 语义；返回消息字段；只读 → `READ_ONLY_WORKSPACE`；不存在 → `RESOURCE_NOT_FOUND` |
| 单测（迁移） | T-MIG037 | 索引迁移 | 三索引固定名；重复跑零变更；唯一约束 E11000；默认名索引被替换 |
| 一致性 | T-ISO | 租户隔离矩阵 | 27 集合；`personalaccesstokens` 查询注入 `tenantId=userId`（无 ALS）；`findOne({tokenHash})` 为登记豁免 |
| 前端（unit） | T-WEBPAT1 | 纯函数 | 查看/调度 scope 预设；7/30/90/自定义到期；配置 JSON 占位；掩码 |
| 前端（unit） | T-WEBPAT2~7 | PAT 界面 | 列表/状态/空态/错误重试/撤销确认/创建 payload/一次性展示不可恢复/接入配置复制 |
| 前端（browser） | T-WEBPAT8 | 真实布局 | 窄视口长 JSON/长前缀无横向溢出；≥12px |
| 前端（unit） | T-DICT1~10 | 语音纯逻辑/hook | 能力探测、interim/final、锚点、取消差量、权限/无结果/网络错误、生命周期释放 |
| 前端（unit） | T-DICT11~14 | InputBox 集成 | 不支持不渲染；支持渲染；录音条；停止/取消；既有发送/队列/命令/图片回归 |
| 前端（browser） | T-DICT15 | 真实布局 | 移动端麦克风优先、录音条不溢出、最小字号 |
| API 集成 | API-PAT1~12 | 见独立 spec | [[20261209-feat-control-plane-mcp-dictation-api-spec.md]] §4.1 |
| API 集成 | API-MCP1~36 | 见独立 spec | 同上 §4.2~§4.5 |
| E2E | — | 不新增 | 外部真实 MCP 客户端依赖网络/第三方版本；上线冒烟覆盖 |
| 回归 | 既有全量 | 零回归 | 既有 `sendSessionMessage` 顺序/文案不变；`settingsOverview` 15 分支字段不变；会话/工作流/工作组既有 API 绿；`graphql:check` 绿；`sync-observability --check` 零 diff |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本需求新增 1 个集合、3 个索引、0 个回填。

### 6.1 `personalaccesstokens`（新增）

| 字段 | 类型 | 必填/默认 | 约束 | 说明 |
|---|---|---|---|---|
| `userId` | ObjectId → User | 必填 | 归属主体 | 签发用户；PAT 仅对其本人权限生效 |
| `tenantId` | ObjectId → Tenant | 必填 | `applyTenantScope` 注入 | 租户隔离；PAT 不可跨租户 |
| `name` | String | 必填 | 1..64 | 用户可读名称（不唯一） |
| `tokenHash` | String | 必填 | unique，SHA-256 hex | 原文零外泄；鉴权唯一查询键 |
| `tokenPrefix` | String | 必填 | — | `zag_pat_1_` + 前 8 hex + `…`，仅识别 |
| `workspaceIds` | [ObjectId → Workspace] | 必填非空 | 显式 allowlist | 无「空 = 全部」语义 |
| `scopes` | [String] | 必填非空 | 5 值 | `sessions:read` / `sessions:write` / `workflows:read` / `workflows:trigger` / `workgroups:dispatch` |
| `expiresAt` | Date | 必填 | > createdAt | 过期即失效 |
| `revokedAt` | Date | 默认 null | — | 非 null 即失效（即时生效） |
| `lastUsedAt` | Date | 默认 null | — | 最近成功鉴权（60s 节流） |
| `createdAt` / `updatedAt` | Date | timestamps | — | — |

**索引（迁移 037 固定名）**：

| 名称 | 键 | 选项 | 用途 |
|---|---|---|---|
| `pat_token_hash_unique` | `{tokenHash:1}` | unique | 鉴权点查 |
| `pat_user_created` | `{userId:1,createdAt:-1}` | — | 列表倒序 |
| `pat_tenant` | `{tenantId:1}` | — | 租户隔离测试/运维 |

**作用域插件**：`applyTenantScope`；`workspaceIds` 为数组 allowlist，不挂 `workspace-scope`（D29）。

### 6.2 迁移执行顺序

1. **代码部署**：agent-api 启动时注册 `PersonalAccessToken` 模型（Mongoose 模型加载）。
2. **迁移 037**：`runMigrations` 在 `app.listen` 前执行；`ensureIndex` 幂等创建三索引；新集合无存量、无回填。
3. **迁移 013 清单登记**：`TENANT_ID_COLLECTIONS` 追加集合仅为测试矩阵互校与未来回填口径；已执行过 013 的环境不会重跑，pat 行由 `applyTenantScope` 创建时写 `tenantId`。
4. **验证**：`personalaccesstokens` 索引齐备、`tokenHash` 唯一生效；无数据回填脚本。
5. **回滚**：代码回退即可（端点/GraphQL 消失，PAT 自然失效）；集合与索引保留无害。如确认永久下线，先确认无令牌在用，再手工 `drop()` 集合（非自动迁移）。

### 6.3 Redis / 进程内状态

| 状态 | 载体 | 口径 |
|---|---|---|
| 限流计数 | Redis `ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}` | `INCR` + `EXPIRE 120`；默认 60/min/PAT |
| PAT 校验 | 不缓存 | 逐请求读库，撤销/过期即时生效 |
| MCP 会话态 | 进程内 Map | 多副本需粘性路由或单副本；无持久化 |
| `lastUsedAt` 节流 | 进程内 Map | 60s 内至多一次写库 |

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审通过（`pat.graphql` / `control-plane-mcp.md` / `settings.graphql` / `observability`）；`pnpm --dir servers/agent-api test`、`build`、`pnpm --dir apps/agent-web graphql:check`、`build`、`test`、`node scripts/sync-observability.mjs --check`、`pnpm --dir tests/api test` 全绿；迁移 037 在预发跑通。
2. **agent-api**：合入主 PR 触发构建/部署；启动日志确认 `migration/037-personal-access-tokens` 完成、`Agent Gear API running`；`GET /health` 200。
3. **入口路由**：确认公网/反代 `/mcp/control-plane` 指向 agent-api（与 `/graphql` 同源）；未配置时用户配置片段不可用。单副本或粘性路由（MCP 会话态在内存）。
4. **agent-web**：合入后部署；设置页「账号与安全」出现「访问令牌」卡片；创建/复制/撤销冒烟。
5. **真实客户端冒烟**：用 Claude Code / Cursor / Codex 任一，粘贴配置片段 + PAT；依次 `list_workspaces` → `list_sessions` → `create_session`（带 initialPrompt）→ `send_session_message` → `trigger_workflow` → `dispatch_workgroup_task`；撤销后下一次调用 401。
6. **验证冒烟**：越权工作区/无 scope 被拒；全局限工作区只读拒绝写入；限流 429；审计日志含 toolName/result/durationMs 且无正文/原文。
7. **无灰度开关**：PAT 创建即启用；可先仅内部用户验证，再开放入口（产品侧无开关，必要时用网关临时限制）。

### 7.2 回滚方案

- **agent-api 回退上一镜像**：`/mcp/control-plane` 与 PAT GraphQL 消失；已创建 PAT 行保留但不再被使用；MCP 客户端调用 404/401。
- **agent-web 回退上一构建**：访问令牌卡片消失；既有设置页/输入框不受影响。
- **迁移 037 不回滚**：索引/集合可加性，旧版本不读取；如必须清理，确认无令牌在用后手工 `drop`。
- **Redis**：限流键 TTL 120s 自然过期，无需清理。
- **数据兼容**：`personalaccesstokens` 新集合不被旧代码读取；`settingsOverview` 旧前端不请求新分支，GraphQL additive 字段兼容。
- **交叉兼容**：新 agent-api + 旧 agent-web 正常（PAT 分支无人请求）；旧 agent-api + 新 agent-web 时 `settingsOverview` 查询新字段会失败——发布顺序必须先 agent-api 后 agent-web（或同批），回滚按相反顺序。

### 7.3 监控告警

- **结构化日志**（pino，`contracts/observability.md`）：`component:'control-plane-mcp'` 每次工具调用/鉴权失败至多一条；`component:'pat'` 创建/撤销各一条；字段 `patId/userId/tenantId/toolName/workspaceId?/result/durationMs`；**禁止** `rawToken/Authorization/text/prompt/task/响应正文`。
- **告警规则（日志聚合，建议）**：
  - `PAT_INVALID` / `PAT_REVOKED` / `PAT_EXPIRED` 5 分钟 > 50 次：疑似泄露/滥用。
  - `RATE_LIMITED` 5 分钟 > 10 次：单 PAT 滥用或客户端重试风暴。
  - `INTERNAL_ERROR` 5 分钟 > 5 次：服务层异常。
  - `SCOPE_DENIED` / `WORKSPACE_NOT_FOUND` 异常升高：授权配置/客户端误用。
- **审计核对**：日志中 `toolName` 分布、成功率、P95 `durationMs`；PAT 撤销后 401 计数应上升。
- **不变量看护**：任何日志/响应不出现 `zag_pat_1_` 原文；`create_session` 的 `initialPrompt` 不落审计；限流键不跨 PAT 串扰；MCP 会话 Map 不无限增长（DELETE 即时移除；空闲 30min 每 60s 清扫；单进程上限 500 淘汰最旧 `lastActiveAt`）。
- **指标**：本期不新增 OTel meter（仓库无既有 meter 使用）；指标由结构化日志派生，后续有观测需求再独立接入（D28）。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| `CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN` | agent-api | **新增（可选）** | `60` | per-PAT 每分钟请求上限；非法/缺省回落 60 |
| `MONGODB_URI` | agent-api | 复用 | — | 迁移 037 与 PAT 集合 |
| `REDIS_URI` | agent-api | 复用 | — | 限流固定窗口 |
| `PUBLIC_BASE_URL` | agent-api | 复用 | `http://localhost:10001` | 对外基地址；前端接入配置按 `getApiBase()` 拼 `/mcp/control-plane` |
| `CORS_ORIGIN` | agent-api | 复用 | `*` | MCP 客户端非浏览器不受 CORS 限制；浏览器调试复用 |
| `LOG_LEVEL` / `OTEL_*` | agent-api | 复用 | — | 审计日志/链路 |
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `MONGODB_URI` / `REDIS_URL` | tests/api | 复用 | 见 `tests/api/AGENTS.md` | API-PAT/API-MCP 集成测试 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `contracts/` 无 `pat.graphql` / `control-plane-mcp.md`；`contracts/settings.graphql` 的 `SettingsOverview` 无 PAT 分支；`contracts/observability.md` §6.1 无 `rawToken` |
| F2 | `servers/agent-api/package.json` 无 `@modelcontextprotocol/sdk` / `zod`；仓库无 MCP SDK 依赖 |
| F3 | `servers/agent-api/src/index.ts` 挂载 `/graphql`、`/api/*`、`/internal/*`、`/health`；全局 `express.json({limit:'20mb'})` 在 webhook 路由之后；无 `/mcp/control-plane` |
| F4 | 既有 MCP 为**内部链路**：`services/mcp-dispatch.ts` 由 `services/mcp-relay-consumer.ts` 消费 Redis `mcp:relay:request` 调用，token 为 JWT（`MCP_ENDPOINT_JWT_SECRET`）；无对外 HTTP 端点 |
| F5 | `services/tenant-scope.ts` 仅在 filter 含**标量** `userId` 且无 `tenantId` 时注入 `tenantId`；`findOne({tokenHash})` 不触发注入 |
| F6 | `services/workspace-context.ts` 提供 `runWithRequestAuth` / `runWithWorkspace` / `actorFilter`；`middleware/auth.ts` 提供 `authenticateUser` / `resolveWorkspaceContext` / `resolveWorkspaceAccess` |
| F7 | `services/workspace-scope.ts` 在 `context.readOnly=true` 时一切写操作拒绝 `global workspace is read-only` |
| F8 | `SessionService.create` 必填 `controllerId`、`acpServerType`、`workspaceId`（**ControllerWorkspace id**）；内部通过 `ControllerWorkspace.findOne` 校验归属；落库 `controllerWorkspaceId` 与 `workspaceId`（租户）来自上下文/输入 |
| F9 | `SessionQueueService.enqueue(sessionId,userId,{content,parts,mode})` 存在；`mode` 仅 QUEUE；先 `assertWritable` 再 `resolveQueuedContent` |
| F10 | GraphQL `sendSessionMessage` 顺序：`findById` → `assertSessionWritable` → `checkpointService.isRevertInProgress` → `sessionService.addMessage`；无 MCP 复用入口 |
| F11 | `WorkflowInstanceService.instantiate` 必填 `source`、`controllerId`、`workspaceId`（ControllerWorkspace）、`name`、`nodes`；`ConfiguredWorkflow` 保存 `nodes` 快照，但只有 `controllerId` / `resourceWorkspaceId`，无项目工作区 id |
| F12 | `WorkgroupService.sendMessageByHuman(userId,workgroupId,{body})` 存在；`loadGroup` 使用 `actorFilter`；`assertWritable` 只读抛 `WORKSPACE_READ_ONLY_MESSAGE` |
| F13 | `Session.workspaceId`（租户）、`WorkflowInstance.resourceWorkspaceId`（租户）、`Workgroup.workspaceId`（租户）、`ConfiguredWorkflow.resourceWorkspaceId`（租户）均为可反查的租户工作区字段 |
| F14 | `settings.ts` resolver 当前 15 分支；`settings.graphql` 15 字段；`settings.test.ts` 断言 15；API `settings-overview.test.ts` 查询 14 分支（未含 `harnessLoginStatus`） |
| F15 | `models/tenant-isolation.test.ts` `CASES` 26；`migrations/013` `TENANT_ID_COLLECTIONS` 26（注释写 19 已陈旧）；新增 PAT 需同步 27 |
| F16 | `models/workspace-isolation.test.ts` `CASES` 10、`WORKSPACE_ID_COLLECTIONS` 9；PAT 无 `workspaceId` 单值字段，不适用 workspace-scope 矩阵 |
| F17 | 迁移已到 `036-session-checkpoints`；生产 `autoIndex=false`，新索引用 `ensureIndex` 固定名幂等创建；`runMigrations` 在 `app.listen` 前 |
| F18 | `packages/observability/src/logger.ts` `REDACT_PATHS` 含 `token`/`*.token`，无 `rawToken`；5 副本由 `scripts/sync-observability.mjs` 同步 |
| F19 | `SettingsPage` 账号分类当前只有个人资料/第三方登录/Harness；`SettingsOverviewContext` 单次聚合；`SETTINGS_OVERVIEW` 无 PAT；`graphql/types.ts` 手写类型与 generated 并存 |
| F20 | `InputBox.tsx` 为受控 textarea（`value={input}` + `onChange`），`textareaRef` 以 `useState` 持有；底栏已含模式/模型/图片/命令/队列/纠偏/发送；无语音/selection 插入代码 |
| F21 | 全仓无 `SpeechRecognition` / `webkitSpeechRecognition` 代码与类型声明 |
| F22 | `tests/api` 已有 `support/front-users.ts`、`support/workspace-fixtures.ts`、fake controller 注册样板（`controller.test.ts` / `session-queue.test.ts`）；无控制面测试 |
| F23 | `servers/agent-api/src/config/index.ts` 无控制面限流 env；config 为纯对象 + `toPositiveInt` 模式 |
| F24 | `WorkflowInstance` 无独立事件集合/events 数组；节点字段（`status`/`startedAt`/`reworkedAt`/`reworkCount`/`rejectInfo`/`failInfo`）是唯一状态事件面 |
| F25 | `services/workflow/admin-tools.ts` 的 `instantiateWorkflowFromConfigured` 仍要求调用方显式传 `nodes`；无「配置→实例」直接助手 |
| F26 | `stores/workspace.ts` 暴露 `useWorkspaceAccess().myWorkspaces`，PAT 创建工作区多选无需新查询 |
| F27 | `ControllerService.mapController` 不输出 `workspaceId`；控制面 `list_controllers` 需在逐 workspace 上下文执行时补 `workspaceId` |
| F28 | 上游已同步领域模型（`10/01/00/02/90/00-索引`）；本计划只需核对回写，无新增聚合 |
| F29 | `tests/api/src/agent-api/settings-overview.test.ts` 当前标题写 14 分支、未查询 `harnessLoginStatus`；新增 PAT 分支后需同步断言 |
| F30 | agent-api `createYoga` 当前未注册任何 Yoga 插件；GraphQL `operationName` 为客户可选字段（匿名/自定义名/别名均可发同一 mutation）；`/graphql` 响应当前无统一 `Cache-Control` |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 本计划与实现提交到 `feature/20261209-control-plane-mcp-dictation`，更新主 PR **#740**；不新建 PR | 提案/PRD 已在同分支、PR #740 approved；「主 PR 自动更新」口径 |
| D2 | MCP 使用 `@modelcontextprotocol/sdk@^1.32.2` + `zod@^4.6.7`（SDK peer）；仅 agent-api 使用 | 提案 D1；F2；`zod` 未在仓库根依赖，需显式声明 |
| D3 | 令牌形态 `zag_pat_1_<48hex>`；`randomBytes(24)`；`tokenPrefix = 'zag_pat_1_' + hex.slice(0,8) + '…'` | 提案 §5.1；192-bit 熵；前缀可识别且不泄露足够随机段 |
| D4 | 只用 SHA-256 哈希 + unique 索引，不用 bcrypt/候选扫描 | 提案 D2；高熵随机串无字典攻击面 |
| D5 | PAT 创建/列表/撤销均按**当前请求租户**作用域（`applyTenantScope`）；换租户工作区只看到该租户令牌 | 避免跨租户令牌在设置页混显；与「PAT 不可跨租户」一致；F5/F6 |
| D6 | 创建时 `workspaceIds` 去重非空且必须 ∈ 当前租户可见集；越界/不可见/不存在统一 `workspace not found` | 提案 D4；不泄露存在性 |
| D7 | 产品面预设：查看 = `SESSIONS_READ + WORKFLOWS_READ`；调度 = 全部 5 scopes（含查看） | PRD 功能点 1；提案 D3 |
| D8 | 自定义到期日按本地时区 23:59:59 转 ISO；7/30/90 天按创建时刻 + N×24h | 产品「自定义日期」语义；前端纯函数可测 |
| D9 | 每用户/每租户未撤销令牌上限 20（含已过期但未撤销）；第 21 个 `personal access token limit reached` | 提案 §5.1；避免过期堆积；用户可撤销释放 |
| D10 | 撤销幂等：已撤销再撤销返回当前文档，不写第二次 `revokedAt`、不报错 | 提案 D20；PR #740 修正 4 |
| D11 | 鉴权前置点查 `findOne({tokenHash})` 不带 `userId`；依赖 tenant-scope 的既有豁免面，不新增 bypass API；命中后以文档 `userId/tenantId` 构造上下文 | 提案 D19；F5；T-ISO 登记 |
| D12 | 限流 Redis 固定窗口 60/min/PAT，env 可调；超限 429 + `Retry-After`；Redis 故障 fail-open + warn | 提案 D10/§7.1；不因限流设施故障拒绝全部调用 |
| D13 | MCP 会话态进程内 Map（key `Mcp-Session-Id`，value 含 `patId`/`lastActiveAt`）；空闲 TTL 30min、每 60s `unref` 清扫、单进程上限 500（超限淘汰最旧）；第一版单副本或入口粘性；`Mcp-Session-Id` 由 SDK 生成；未知/失效/**patId 不匹配**会话统一 404 | 提案 D7/§6.2；无持久化会话需求；防止 A 的会话头被 B 复用；防 Map 无界增长（返工 Minor 1） |
| D14 | 路由 `app.use('/mcp/control-plane', router)` 在 `express.json()` 之后、`/graphql` 之前；POST 用 `req.body`；GET/DELETE 复用会话 | F3；SDK Streamable HTTP 接入形态 |
| D15 | 工具错误以提案 §3.2.3 七码为基线；未知工具映射 `RESOURCE_NOT_FOUND`，`session is ended`/`Session not found` 映射 `SESSION_NOT_FOUND`，工作组 `NOT_FOUND`/`INVALID_STATE` 映射 `RESOURCE_NOT_FOUND` | 不新增契约码；统一不泄露存在性；见 D22 |
| D16 | workspace 裁决：显式 workspaceId 只查该工作区；列表工具逐 allowlist∩visible 执行并合并；资源 id 工具先按 `{_id, tenantId}` 反查 workspace 再校验 allowlist，再进 `runWithRequestAuth` | F5/F6/F13；避免跨租户点查与单上下文漏工作区 |
| D17 | `SessionService.findAllByUser` 增可选 `{status,limit,cursor}`（cursor 为 `base64(createdAt\|id)`，按 `createdAt,_id` 复合稳定分页）；`ConfiguredWorkflowService.listForUser` 增可选 `{limit,cursor}`；缺省行为逐字不变 | 提案「limit 默认 20 / 上限 100 / 禁止无界列表」；F8/F11 |
| D18 | `create_session` 先建会话再 `sessionQueueService.enqueue(initialPrompt)`；提供 prompt 时成功 `initialPromptAccepted:true` / 失败 `false` + 错误码，未提供时 `null`；入队失败不回滚会话；`acpServerType` 缺省 `opencode` | 提案 D21；F8/F9；异步创建期不直接 addMessage |
| D19 | 抽出 `session-message-service.sendUserMessage`，GraphQL 与 MCP 共用；顺序/文案逐字保持 | F10；避免两套「归属→只读→回滚→addMessage」漂移 |
| D20 | `trigger_workflow` 入参在提案基础上补齐 `controllerId` + `projectWorkspaceId` + `name?`；用 `ConfiguredWorkflow.nodes` 快照投影 `InstantiateWorkflowInput`；`name` 缺省配置名 | F11/F25；提案表格缺项目工作区与 controller，直接照抄无法实例化 |
| D21 | `get_workflow_run` 的「最近事件」= 实例节点状态/时间/reject/fail 字段；不新增事件集合 | F24；当前模型无事件流 |
| D22 | `dispatch_workgroup_task` 先反查 `Workgroup.workspaceId` 再进上下文；工具参数不暴露 `workspaceId`；`WorkgroupError` 的 `NOT_FOUND`/`INVALID_STATE`（已归档/已删除）统一 `RESOURCE_NOT_FOUND`，仅全局限工作区只读 → `READ_ONLY_WORKSPACE` | F12/F13；工作组已绑定租户工作区；返工 Minor 2 收敛单一错误码 |
| D23 | 审计字段白名单；工具参数正文（`text/prompt/task`）与响应正文一律不落日志；`logger.<level>(obj,msg)` 禁 variadic | 提案 §5.3；common-rules 日志规范 |
| D24 | `createPersonalAccessToken` 响应 `Cache-Control: no-store` 由 Yoga 插件 `onParams` 检测**解析后 query 文本**（覆盖匿名/自定义 operationName/别名）+ `onResultProcess` 设置；rawToken 只在组件内存态，关闭即清 | 提案 §5.1；F19；operationName 是客户端可选，按名判定可绕过（返工阻塞 1） |
| D25 | 前端 PAT 列表复用 `settingsOverview` 单次聚合（16 分支），不新增独立 Query/轮询；工作区多选复用 `useWorkspaceAccess().myWorkspaces` | F19/F26；ui-ux-standards「轮询零卸载」 |
| D26 | 语音光标插入以「录音起点快照 + 已插入区间」维护；interim 原位替换、final 定稿推进；取消按已插入区间差量回退，保留录音前与手动编辑；手动移动光标重定位锚点 | 提案 D15/D17；PRD「取消不破坏录音前已有文字」 |
| D27 | 语音仅浏览器原生识别，零后端；不支持不渲染；`continuous/interimResults=true`；`lang=navigator.language \|\| 'zh-CN'`；识别器生命周期在会话切换/卸载时 stop 保留 | 提案 D14/D16；F21；PRD §4.3 |
| D28 | 只新增 1 个可选运行期 env（限流）；不新增 OTel meter、不新增独立 metrics/audit 集合；监控由结构化日志派生；网关 `/mcp/control-plane` 路由列上线人工核对 | 提案 D11/§7.3；仓库无 meter 使用先例；最小运维面 |
| D29 | workspace-isolation 矩阵**不登记** `personalaccesstokens`（无 `workspaceId` 单值字段）；只在 tenant-isolation 登记，并在 API 用例覆盖 allowlist 裁决 | F16；`applyWorkspaceScope` 对数组 allowlist 不适用；避免错误豁免/误过滤 |
| D30 | `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web` 全部零改动 | F3/F4；控制面端点与工具均在 agent-api；无管理后台需求 |

## 9. 命令参考

```bash
# 依赖
pnpm --dir servers/agent-api add @modelcontextprotocol/sdk@^1.32.2 zod@^4.6.7

# 契约/生成物
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
node scripts/sync-observability.mjs
node scripts/sync-observability.mjs --check

# agent-api 单测（先红后绿）
pnpm --dir servers/agent-api test -- --run src/services/personal-access-token-service.test.ts
pnpm --dir servers/agent-api test -- --run src/services/control-plane-mcp/server.test.ts
pnpm --dir servers/agent-api test -- --run src/services/control-plane-mcp/tools.test.ts
pnpm --dir servers/agent-api test -- --run src/migrations/037-personal-access-tokens.test.ts

# 全量单测 / 构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build

# 前端
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run build

# API 集成（按 tests/api/AGENTS.md 启动 Aspire）
aspire start && aspire wait agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- src/agent-api/control-plane-pat.test.ts src/agent-api/control-plane-mcp-protocol.test.ts src/agent-api/control-plane-mcp-tools.test.ts src/agent-api/control-plane-mcp-isolation.test.ts

# 手工冒烟（创建 PAT 后）
curl -sS http://localhost:10001/mcp/control-plane \
  -H "Authorization: Bearer $ZAG_PAT" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1.0.0"}}}'
```

## 10. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| R1 MCP SDK 与 Express 5/现有中间件兼容性 | 握手失败/响应截断 | 端点独立 Router；`express.json` 后挂载；压缩中间件不压缩非 SSE；API-MCP1/2/9 真实 HTTP 往返 |
| R2 会话态进程内 Map 多副本 | 请求落到不同副本 404 | 单副本/粘性路由；文档明确约束；后续再评估迁移 |
| R3 allowlist/租户裁决漏点 | 越权数据泄漏 | 统一 `workspace-scope.ts`；资源反查显式 `{_id,tenantId}`；API-MCP31/32 矩阵；T-ISO |
| R4 rawToken 泄漏 | 安全验收失败 | 仅创建响应一次；DB 只存哈希；`REDACT_PATHS` 扩展；出参白名单；T-PAT8/T-CONTRACT |
| R5 `create_session` 项目/租户工作区混用 | 建错位置/越权 | 入参显式分界；`SessionService.create` 投影；API-MCP21/23 |
| R6 `trigger_workflow` 配置缺项目工作区 | 工具不可用 | D20 补齐 `controllerId`/`projectWorkspaceId`；API-MCP26/27 |
| R7 限流 Redis 故障 | 全量拒绝 | fail-open + warn；D12 |
| R8 撤销不即时 | 令牌泄露无法止血 | 不缓存校验；撤销后下一次请求 401；API-MCP34 |
| R9 语音识别浏览器差异 | 入口不可用/报错 | 能力探测不渲染；错误分类 Toast；不支持时既有输入零影响；L2 browser |
| R10 语音取消破坏草稿 | 用户输入丢失 | 差量回退 + 起点快照；T-DICT；手动编辑保护 |
| R11 settingsOverview 新分支拖垮设置页 | 设置页报错 | per-branch degrade；PAT 分支失败仅卡片内联错误；T-GQLPAT2 |
| R12 发布顺序不匹配 | 新前端查旧后端字段失败 | 先 agent-api 后 agent-web；回滚反向；跨版本兼容说明 |

## 11. 验收 checklist

**Phase 0 契约**
- [ ] `contracts/pat.graphql` 落地：枚举/类型/输入/输出/错误白名单逐字；时间字段全 `String`
- [ ] `contracts/control-plane-mcp.md` 落地：10 工具 schema、两套工作区、`initialPrompt` 队列、`trigger_workflow` 必填参数、错误码/限流/审计口径
- [ ] `contracts/settings.graphql` 增 `personalAccessTokens`；`contracts/observability.md` §6.1 增 `rawToken`
- [ ] T-CONTRACT1/2 绿

**Phase 1 数据与 PAT 服务**
- [ ] `PersonalAccessToken` 模型/索引与提案 §4.1 一致；`applyTenantScope` 生效
- [ ] 迁移 037 幂等、唯一约束、默认名替换；013 清单登记 27
- [ ] 令牌格式/哈希/前缀/创建校验/上限/撤销幂等/过期/lastUsedAt 节流全绿
- [ ] T-ISO 27 集合 + `findOne({tokenHash})` 豁免断言绿

**Phase 2 PAT GraphQL**
- [ ] `createPersonalAccessToken` rawToken 仅一次、出参无原文；匿名/自定义 operationName/别名三态均 `cache-control:no-store`（Yoga 插件，不按 operationName）
- [ ] `personalAccessTokens` 仅当前租户、倒序、无原文；`settingsOverview` 16 分支
- [ ] 错误白名单逐字；撤销幂等

**Phase 3 MCP transport**
- [ ] `/mcp/control-plane` initialize/tools/list/ping 真实 HTTP 往返
- [ ] 401 三码、JWT 拒绝、query/cookie 拒绝
- [ ] 限流 429 + `Retry-After`；不同 PAT 隔离；Redis 故障 fail-open
- [ ] 审计字段白名单；无正文/原文

**Phase 4/5 工具**
- [ ] 6 查询工具结果仅 allowlist ∩ 可见；分页/截断/无附件；越界统一 not found
- [ ] `create_session` 投影逐字；`initialPrompt` 入队 PENDING；无 prompt 不建队列
- [ ] `send_session_message` 与 GraphQL 同序；`trigger_workflow` 可实例化；`dispatch_workgroup_task` 走 `sendMessageByHuman`
- [ ] scope 矩阵、只读拦截、跨租户隔离全绿

**Phase 6 PAT 前端**
- [ ] 设置页「账号与安全」出现访问令牌卡片；创建/列表/撤销/一次性展示/接入配置可用
- [ ] 令牌原文关闭后不可恢复；列表仅前缀；接入配置为占位符
- [ ] 窄视口无横向溢出、无 <12px 字号；既有设置分类零回归

**Phase 7 语音前端**
- [ ] 支持浏览器显示麦克风；不支持静默隐藏
- [ ] interim/final 光标插入；停止保留；取消差量回退；权限/无结果/网络 Toast
- [ ] 切换会话/卸载自动 stop；既有发送/队列/纠偏/图片/命令/草稿/IME 零回归
- [ ] L2 unit + browser 全绿

**Phase 8 QA / 上线**
- [ ] `API-PAT1~12` / `API-MCP1~36` 按独立 spec 全绿；核心用例无 skip
- [ ] `servers/agent-api` / `tests/api` 既有 / `apps/agent-web` unit+browser 全量绿
- [ ] `graphql:check`、`build`、`sync-observability --check` 全绿
- [ ] 迁移 037 预发/生产执行记录；真实 MCP 客户端冒烟通过
- [ ] 网关 `/mcp/control-plane` 路由确认；回滚路径演练
- [ ] 领域模型核对回写完成（10/01/00/02/90/00-索引；02 本能力小节 3.9）

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-control-plane-mcp-dictation.md]]（架构 §2、契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、模块落位 §8、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-control-plane-mcp-dictation.md]]（功能点 1~4、异常与边界 §3.5、非功能 §4）
- 独立测试 spec：[[20261209-feat-control-plane-mcp-dictation-api-spec.md]]
- 关联 Contract：`contracts/pat.graphql`（新增）、`contracts/control-plane-mcp.md`（新增）、`contracts/settings.graphql`（增量）、`contracts/observability.md`（增量）
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md`
- 领域模型：`docs/knowledges/domain/10-身份与租户/00-上下文概览.md`、`10-身份与租户/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`90-密钥与工具/00-上下文概览.md`、`00-领域模型库-索引.md`
- 代码先例：`servers/agent-api/src/{services/tenant-scope.ts,services/workspace-scope.ts,services/workspace-context.ts,middleware/auth.ts,services/controller-key.ts,services/mcp-dispatch.ts,routes/gateway-proxy.ts}`、`apps/agent-web/src/{components/settings/ControllerListSection.tsx,components/session/InputBox.tsx,stores/workspace.ts,lib/api-base.ts}`、`tests/api/src/agent-api/{session-queue.test.ts,settings-overview.test.ts}`
- 上游 Issue：[Deliay/z-agent-gear#728](https://github.com/Deliay/z-agent-gear/issues/728)（父方案 #718 Phase 3 / P2-8，参考调研 #616）
