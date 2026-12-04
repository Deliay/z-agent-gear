---
description: ACP 能力演进 Phase 2（#685）providers/* 对接平台模型网关实现计划：能力矩阵 20→21（providers.manage）+ v2 适配器 providers/* 封装 + GatewayProviderSpec 装配（会话级 BillingApiKey scope=session）+ acp:providers:sync 注入/动态同步/回退链路 + 模型网关 session Key 鉴权与归因 + 模型接入方式可观测与灰度开关；含 F1~F14 代码事实核对、D1~D14 计划期裁决、T-PRV*/API-PRV*/E2E-PRV* 测试矩阵与上线单
type: Permanent
---

# ACP providers/* 对接平台模型网关（Phase 2）实现计划

**功能名称**: providers/* 对接平台模型网关（ACP 能力演进 Phase 2）
**关联提案**: [[../proposals/20261204-feat-acp-providers-gateway.md]]
**关联 PRD**: [[../../product/draft/20261204-acp-providers-gateway.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-04
**feat-branch**: `feature/20261204-acp-providers-gateway`
**领域模型影响**: `docs/knowledges/domain/70-模型网关/00-上下文概览.md` + `01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`、`30-控制器/00-上下文概览.md`、`40-云资源与Harness/00-上下文概览.md`、`80-计费与计量/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`（提案节点已按「方案预对齐」同步；本计划 §4.2 列实现期以代码为准的回写清单）

> 本计划是 [[../proposals/20261204-feat-acp-providers-gateway.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，在 ACP v1/v2 双栈协议适配层（#644，已合并）之上落地 `providers/*` 对接平台模型网关：

1. **标准协议对接网关**：支持 `providers/*` 的 ACP v2 Agent（含 fake v2 agent）在会话创建/恢复时经标准协议注入平台统一模型网关（billing-openai OpenAI 兼容入口）配置与可用模型清单，无需改写 Agent 私有配置文件即可发现/切换模型并对话。
2. **会话级安全凭证与计费闭环**：下发 `BillingApiKey scope=session`（TTL 24h + 会话终态实时吊销），上游真实 Key 零外发不落盘；`BillingApiCall.sessionId` 归因 + outbox `model_call.*` 事件带 `sessionId`。
3. **注入与回退**：能力探测（`providers.manage`，20→21）× 灰度与门（`ZAG_ACP_PROVIDERS_SYNC` ∧ `ACP_PROVIDERS_SYNC_ENABLED`）× 签发结果 × 注入应答的决策树全分支落地；失败单会话回退现有 Harness 配置文件同步（`applyModelProvision` 全量替换语义不变）。
4. **动态同步**：`acp:providers:sync` 链路（会话 start/resume 注入 + 运行期 Provider/Model 变更推送），秒级生效、单会话失败隔离；与 `configOptions`（`model` 切换）及计费/审计链路协同。
5. **可观测与可控**：能力清单「模型接入方式」标识（`protocol / file-sync / fallback` 三态）+ 回退提示 + 灰度开关随时止损回传统同步。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- 每供应商**直连注入**（携带上游真实 endpoint/key 写入 Agent）——凭证安全红线，统一经模型网关转发。
- Gemini / Anthropic **直连方言**网关独立入口（映射表预留字段位落地依赖 `Provider.type` 扩展与网关多入口，另行立项）。
- 移除或删减现有 Harness 配置文件同步机制（保留为回退基线）。
- 计费口径/价目策略变更、`/v1/chat/completions` 转发语义变更、`billing-openai` 既有错误码变更。
- 设置页（LLM 供应商与模型）交互改造、ACP v1 的 `providers/*` 支持、Agent 侧自有持久化行为改造。
- `routes/gateway-proxy.ts` / `gateway-relay.ts` 端口映射代理面（与模型网关无关，本期零触达）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>WS/GraphQL/OpenAPI/AsyncAPI/observability 契约增量<br/>双写守卫先红] --> P1[Phase 1 admin-api 凭证面<br/>scope=session 铸造/校验/吊销 + 归因<br/>T-PRVBK* / T-PRVAUTH* 先红]
    P1 --> P2[Phase 2 agent-controller 协议面<br/>capabilities 20→21 + v2 providers/* 适配器<br/>+ 决策树 + fake-v2-agent<br/>T-PRVC* / T-PRVA* 先红]
    P2 --> P3[Phase 3 agent-api 装配与生命周期<br/>GatewayProviderAssemblyService + Token 编排<br/>+ 动态同步扇出 T-PRVAS* / T-PRVPUSH* 先红]
    P3 --> P4[Phase 4 controller-api 下发链路<br/>acp:providers:sync 白名单 + 15s ack + 收敛<br/>T-PRVCMD* / T-PRVSM* 先红]
    P4 --> P5[Phase 5 agent-web 可观测<br/>接入方式三态 + 回退提示 + 文案<br/>T-PRVW* 先红]
    P5 --> P6[Phase 6 QA 收口<br/>tests/api API-PRV* + tests/e2e E2E-PRV1 + 全量回归]
    P6 --> P7[Phase 7 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；admin-api 凭证面（Phase 1）是 agent-api 装配（Phase 3）的前置（Token 签发/吊销走 internal-billing）；agent-controller 协议面（Phase 2）与 Phase 3 可并行但联调依赖双方就绪；controller-api 下发链路（Phase 4）依赖 Phase 3 的载荷口径与 Phase 2 的应答形态；前端（Phase 5）硬依赖 Phase 4 的 `Session.modelAccessMode` 与 `session:status.providerAccessMode`。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：admin-api → agent-api → controller-api → agent-gear → agent-web；全程灰度与门默认关（零行为变化），逐主机 + 平台开关灰度放量。
- **改动收敛**：改动集中在 `contracts/`、`servers/admin-api/src/{models,services/billing,middleware,routes}`、`servers/agent-api/src/{services,graphql,models,config}`、`servers/controller-api/src/{services,models}`、`packages/agent-controller/src/{acp,harness,socketio-client.ts}`、`apps/agent-web/src/{components/session,lib,graphql}` 与 `docs/knowledges/domain/`，随 `feature/20261204-acp-providers-gateway` 同 PR（主 PR 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session-websocket.md` | 修改 | ① §2.1 事件总览 + 新章节 `acp:providers:sync`（Server→Controller 定向：`requestId/sessionId/mode:'replace'/spec`，Token 只经此通道）与 `acp:providers:sync:result`（`requestId/sessionId/success/injected/providerAccessMode/appliedProviderIds/error{code,message}`）；② §2.4 `acp:start`、§2.11 `acp:resume` 载荷表增可选 `providersSync: { enabled, spec? }`（与 `mcpEndpoint` 同风格）；③ §2.5 `acp:start:result`、§2.12 `acp:resume:result` 增 `providersInjected?: boolean`、`providerAccessMode`；④ `AgentCapabilitySnapshot`「20 项」措辞 → **21 项**（:196-197）+ `providers.manage` 说明；⑤ §5 ACP JSON-RPC 增 `providers/list\|set\|disable` RPC 面（canonical ↔ wire 转换收口适配器）；⑥ §4.1 SSE `status` 载荷表增 `providerAccessMode` | 提案 §3.2 |
| `contracts/agent-session.graphql` | 修改 | 新增 `enum ModelAccessMode { PROTOCOL FILE_SYNC FALLBACK }`；`Session` 增只读 `modelAccessMode: ModelAccessMode`（可空=旧会话，写方 controller-api）；`AgentCapabilitySnapshot` 注释随 21 项口径同步 | 提案 §3.3 |
| `contracts/billing-openai.openapi.yaml` | 修改 | `bearerAuth` 语义扩展：接受 `scope=session` Key；`GET /v1/models` 对 session Key 口径注明「= cloud_host 口径」；`Unauthorized` 描述补「会话终态/已吊销」；**错误码枚举不变** | 提案 §3.4 |
| `contracts/billing-events.asyncapi.yaml` | 修改 | `ModelCallEvent` payload 增可选 `sessionId`（session Key 调用归因） | 提案 §3.6 |
| `contracts/observability.md` | 修改 | §6.1 `REDACT_PATHS` 增 `auth` / `*.auth`（`GatewayProviderSpec.entries[].auth.value` 脱敏；`*.token` 已覆盖 `token.value`）——观测契约先行，改完契约再改实现 | 提案 §3.6 / F12 |
| `contracts/cloud-controller-websocket.md` | 不改 | `harness:models` / `ModelProvision` 回退基线契约**不变**（payload 语义兼容，见 D10） | 提案 §3.4 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展：`ModelAccessMode` 枚举与 `Session.modelAccessMode` 双向同现（**先红**） | F14 |

### 3.2 backend

#### agent-api（装配服务 + 生命周期 + 动态同步）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/gateway-provider-assembly.ts` | 新增 | `GatewayProviderAssemblyService`：`buildSpec(session, userId)` 复用 `buildModelProvision`（`services/model-provision.ts`）输出投影 `entries`（zag 恒首位/仅启用/global-first 同名去重/contextLength 人工值优先，**不另立目录口径**，D7）→ `id=vendorId`、`name=displayName`、`api='openai-completions'`、`url=gateway.baseUrl=config.cloudHostModelBaseUrl`（F3）、`auth=token`；编排 `billingClient.createSessionApiKey` 铸造会话级 Token（TTL 24h），失败抛 `TOKEN_MINT_FAILED` 语义供上层回退 | 提案 §3.1/D7 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `create`（:849-892，`mcpEndpoint` 同风格）与 `resumeLocked`（:1127-1155）装配 `providersSync: { enabled, spec? }`（enabled = `config.providersSyncEnabled` ∧ 装配成功，D6）；② `close`（:1175）/`delete`（:1307）/`endByController`（:962）钩 `billingClient.revokeApiKeysBySession(sessionId)`（fire-and-forget + `err` 日志，仿 `mcpEndpointService.revokeEndpoint`）；③ `mapSession`（:1692）透出 `modelAccessMode` | F4/D2/D12 |
| `servers/agent-api/src/services/billing-client.ts` | 修改 | 新增 `createSessionApiKey({accountId, ownerType, ownerId, name, sessionId})` → `POST /internal/billing/api-keys`（body `scope:'session'` + `sessionId`，仿 `createCloudHostApiKey` :383-401）；`revokeApiKeysBySession(sessionId)` → `POST /internal/billing/api-keys/revoke-by-session`（仿 `revokeApiKeysByHost` :412-417）；wire 类型 `BillingApiKeyPayloadWire` 增 `scope:'session'`/`sessionId` | F4 |
| `servers/agent-api/src/services/providers-sync-push.ts` | 新增 | 动态同步扇出：`syncProvidersForActiveSessions(tenantId)` / `syncProvidersForAllRunning()`——查活跃会话（`status ∉ {ended, removed}` 且 `externalSessionId` 非空，D9）→ 逐会话 `runWithLimit`（并发 ≤5，复用 `MODEL_PUSH_CONCURRENCY` 口径）装配 spec 并 `publish('session:command', {type:'acp:providers:sync', ...})`；单会话失败隔离（warn + `err`）；会话无 `providers.manage` 能力时跳过（下发 `enabled:false` 由 controller/agent-gear 走 file-sync） | 提案 §5.3/D9 |
| `servers/agent-api/src/graphql/resolvers/provider.ts` / `resolvers/model.ts` | 修改 | `scheduleModelPush(context)`（`resolvers/model.ts:24`）内追加 fire-and-forget `syncProvidersForActiveSessions`（触发点即既有 12 个 mutation，零新增入口） | D9 |
| `servers/agent-api/src/routes/internal-model-config.ts` | 修改 | `POST /internal/model-config/refresh` 的 `applyGlobalModelRefresh`（single-flight）内追加 `syncProvidersForAllRunning()` | D9 |
| `servers/agent-api/src/models/session.ts` | 修改 | `sessionSchema` 增 `modelAccessMode: { type: String, enum: ['protocol','file-sync','fallback'], default: null }`（与 controller-api 同步演进；旧会话 null） | 提案 §4.1/D12 |
| `servers/agent-api/src/graphql/schemas/session.ts` + `resolvers/session.ts` | 修改 | 手写 schema 双写 `enum ModelAccessMode` 与 `Session.modelAccessMode`（视图默认 resolver / `mapSession` 透出，**不新增类型级 resolver**，规避 `resolvers/index.ts` 登记陷阱） | F14/D12 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | SSE `status` 转发 `providerAccessMode`（回退/动态更新随状态推送，仿 `availableModels` 转发 :100/208/267） | 提案 §3.2 |
| `servers/agent-api/src/services/session-lifecycle-subscriber.ts` | 修改 | `session:status` 终态（`ended`/`removed`）追加 `revokeApiKeysBySession` backstop（仿 `mcp-endpoint-subscriber.ts` `TERMINAL_STATUSES` 模式；与 close/delete 钩子双保险、幂等） | D2 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `providersSyncEnabled`（`ACP_PROVIDERS_SYNC_ENABLED`，缺省 `false`，平台级灰度/止损开关）；`cloudHostModelBaseUrl`（:68）复用为 spec `url` 来源（零新增） | F3/D6 |
| `servers/agent-api/src/services/model-provision.ts` | 修改（仅确认） | 投影口径零改动；装配服务纯引用（`buildModelProvision`/类型导出已有） | D7 |

#### admin-api（凭证面 + 模型网关鉴权/归因）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/models/billing-api-key.ts` | 修改 | `scope` enum 增 `'session'`；新增 `sessionId: { type: ObjectId, default: null, index: true }`（仅 `scope=session` 非空，`cloudHostId` 沿用）；`expiresAt` 注释收紧（`session` scope 必填 TTL；account/cloud_host 恒 null 现状不变） | 提案 §4.1 |
| `servers/admin-api/src/models/session.ts` | 新增 | `sessions` 集合**只读镜像**（最小字段：`status/endedAt/userId/tenantId`，`applyTenantScope` 先例 `tenant-mirror`），供 billing-key-auth 实时校验「会话存在且非终态」 | D3/F7 |
| `servers/admin-api/src/services/billing/api-key-service.ts` | 修改 | `BillingApiKeyScope` 增 `'session'`（:13）；`normalizeScope`（:73）放行；新增 `createSessionScopedKey({accountId, ownerType, ownerId, name, sessionId})`（仿 `createCloudHostScopedKey` :126，`expiresAt = now + 24h`）与 `revokeBySession(sessionId)`（仿 `revokeByCloudHost` :215，`updateMany({scope:'session', sessionId, status:'active'}, {status:'revoked'})` 幂等）；`verify()`（:154）对 `session` scope 拒绝过期（`expiresAt` 时点校验，不建 TTL 索引，D14） | 提案 §5.4/D2 |
| `servers/admin-api/src/middleware/billing-key-auth.ts` | 修改 | 新增 `isSessionKeyUsable(verified)`（仿 `isCloudHostKeyUsable` :65）：`Session.findById(sessionId)` 存在 ∧ 非终态（`status ∉ {ended, removed}` ∧ `endedAt` 空）∧ 归属（`ownerId` 匹配会话 `userId`，tenant 经 owner 解析）；失败 `401 invalid_api_key`（文案逐字沿用） | 提案 §3.6/D3 |
| `servers/admin-api/src/routes/internal-billing.ts` | 修改 | `POST /api-keys`（:503）scope 校验（:519）放行 `'session'` + 必填 `sessionId`；新增 `POST /api-keys/revoke-by-session`（仿 `revoke-by-host` :587，Bearer `INTERNAL_API_TOKEN`） | 提案 §3.4 |
| `servers/admin-api/src/routes/billing-openai.ts` | 修改 | ① `/v1/models`（:396）与 `/chat/completions`（:486）的 `billing.scope === 'cloud_host'` 分支扩展为 `cloud_host \|\| session`（口径 = cloud_host 口径，D1）；② `BillingApiCall.create`（:590）增 `sessionId: billing.sessionId ?? null`；③ `finalize` outbox payload（:632 附近）增 `sessionId`；`VerifiedApiKey` 透传 `sessionId` | 提案 §3.4/§3.6/D1 |
| `servers/admin-api/src/models/billing-api-call.ts` | 修改 | 新增 `sessionId: { type: ObjectId, default: null, index: true }`（既有 `requestId/accountId/apiKeyId/cloudHostId` 归因不变） | 提案 §4.1 |
| `servers/admin-api/src/services/billing/reconciliation.ts` | 修改 | `reconcileApiCalls` 重建 `model_call.*` 事件 payload 补 `sessionId`（对账回放口径同步） | F6 |

#### controller-api（下发链路 + 结果收敛）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/session-command.ts` | 修改 | ① `SessionCommandPayload`（:25-71）增 `providersSync: { enabled: boolean, spec? }`；② `dispatchCommand`（:162-235）白名单 +1 `acp:providers:sync`（handler：`Controller.findById` → `getSocketId` → `acpSessionManager.syncProviders`，失败 `publishStatus` error，仿 `handleAcpStart` :247-299）；③ `handleAcpStart`/`handleAcpResume` 透传 `providersSync` | 提案 §4.2/F9 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | ① `startSession`（:216 emit）/`resumeSession`（:813 emit）载荷增 `providersSync`；result 处理增 `providersInjected`/`providerAccessMode`，`Session.findByIdAndUpdate`（:241-260/:832-848）写 `modelAccessMode`（D12）；② 新增 `syncProviders(socket, {requestId, sessionId, mode, spec})`：`withTraceMeta` emit `acp:providers:sync` + per-socket requestId ack（**15s**，`PROVIDERS_SYNC_ACK_TIMEOUT_MS`，仿 `CONFIG_OPTION_ACK_TIMEOUT_MS` :24 与 pending 机制 :988-1062，D4）；③ `handleProvidersSyncResult` 收敛 `success/injected/providerAccessMode/appliedProviderIds/error` → 写 `modelAccessMode` + `publishStatus(..., {providerAccessMode})`；ack 超时 → `INJECT_TIMEOUT` + `modelAccessMode=fallback` 收敛；④ `publishStatus` extra 白名单（:1196-1213）增 `providerAccessMode` | F9/D4/D12 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | `onEvent(socket, 'acp:providers:sync:result', ...)` 注册（仿 `acp:set-config-option:result` :535） | F9 |
| `servers/controller-api/src/models/session.ts` | 修改 | `sessionSchema` 增 `modelAccessMode`（与 agent-api 同步演进） | 提案 §4.1 |

#### agent-controller / agent-gear（协议适配层 + 决策树 + 回退）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.ts` | 修改 | 六结构 +1（`PLATFORM_SUPPORT` :42-63 增 `'providers.manage': 'full'`；`FEATURE_IDS` :66-87 追加第 21 位；`SOURCE_FIELD` :90-111 增 `'agentCapabilities.providers'`；`declaredMapV1` :165-202 恒 `{declared:false}`；`declaredMapV2` :204-243 增 `isTruthyCapability(asRecord(caps?.providers))`；「20 项」注释 :314/321/331 → 21） | 提案 §3.2/D8 |
| `packages/agent-controller/src/acp/adapters/types.ts` | 修改 | `AcpProtocolAdapter` 增 providers 面：`listProviders()` / `setProviders(entries)` / `disableProviders(ids)`（v1 适配器不注册该面） | 提案 §2.3 |
| `packages/agent-controller/src/acp/adapters/v2-adapter.ts` | 修改 | 实现 `providers/list\|set\|disable`（SDK `acpV2.methods.agent.providers.*` 常量；canonical `GatewayProviderSpec.entries` ↔ SDK wire 转换收口于此，SDK 实验面漂移只改适配器） | 提案 §3.1 |
| `packages/agent-controller/src/acp/adapters/v1-adapter.ts` | 修改 | 显式不支持 providers 面（调用即 `PROVIDERS_UNSUPPORTED` 语义，防误注册） | 提案 §2.3 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | 新增 `syncProviders(spec)`：`providers/set`（entries 全量 upsert）+ `providers/disable`（本次缺失组），返回 `appliedProviderIds`；错误映射 `PROVIDERS_UNSUPPORTED/INJECT_TIMEOUT/INJECT_REJECTED`；start/resume 注入时机 = `session/new` 成功后、首条 prompt 前（≤500ms，不阻塞 `pendingInputs` 补发，D5） | 提案 §5.2 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① `socket.on('acp:providers:sync')`（仿 `acp:authenticate` :1526 requestId 回显 + `harness:models` :1722-1789 处理骨架）执行决策树（能力 × 灰度与门 `ZAG_ACP_PROVIDERS_SYNC` ∧ `spec.enabled`，D6）→ `bridge.syncProviders` 或回退；应答 `acp:providers:sync:result`；② `acp:start`/`acp:resume` 处理器（:825/:1006）init 后注入并把 `providersInjected`/`providerAccessMode` 放进 `buildAcpInitResult` 结果；③ 回退路径由 `GatewayProviderSpec.entries` 反投影 `ModelProvision`（新增纯函数 `projectSpecToProvision`，D11）→ `applyModelProvision` 全量重写 | F10/D5/D11 |
| `packages/agent-controller/src/harness/model-providers.ts` | 修改 | `applyModelProvision` 增 `minimal?: boolean` 精简模式（灰度开启时仅写 `zag` 保留组基线、跳过逐 vendor 写与差集删除；原子写 0600/状态文件语义不变，D10）；新增 `projectSpecToProvision(spec)` 纯函数（entries → `ModelProvision`） | 提案 §5.3/D10/D11 |
| `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs` | 修改 | 增 `providers/list\|set\|disable` 字节流处理（记录注入、可配置 reject/timeout 模式；替代现 fallthrough `result: {}`，F2） | 提案 §9 |

#### 其余后端子项目（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `cloud-controller` | 零改动 | `harness:models` 文件通道为回退基线（契约不变，D10）；`secrets.modelBaseUrl/modelApiKey` 下发链路（`workload-dispatcher.ts` :248-249）不动；无新工作负载/Secret 形态/K8s 面 |

### 3.3 frontend

#### agent-web（可观测标识 + 回退提示 + 文案）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION` 增 `modelAccessMode` 选择；`pnpm run graphql:codegen` 重生成 `src/graphql/generated/*` | F8 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | `SessionData` 增 `modelAccessMode?: 'PROTOCOL' \| 'FILE_SYNC' \| 'FALLBACK' \| null`（手写视图模型随 codegen 类型对齐） | F8 |
| `apps/agent-web/src/components/session/AgentCapabilityPanel.tsx` | 修改 | ① `FEATURE_LABELS`（:11-32）增 `providers.manage` → 「模型供应商管理」（第 21 行随 `AGENT_FEATURE_ORDER` 自动出现）；② 新增独立「模型接入方式」展示块（三态：标准协议接入 / 传统配置同步 / 已回退 + 简要说明文案 + Agent 协议支持状态引用 `providers.manage` 行），`data-testid="session-model-access-mode"`；三态映射常量收口组件内（仿 `STATUS_META`），PRD 3.4 词面逐字 | F8/PRD 功能点 5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | 回退提示：`modelAccessMode === 'FALLBACK'` 触发一次性 `toast.warning`（仿 `initialConfigError` 去重提示 :612-631）；`session:status` SSE 附带 `providerAccessMode` 刷新标识（回退时同步更新） | F8/PRD 3.4/3.5 |
| `apps/agent-web/src/lib/model-config-notice.ts` | 修改 | `MODEL_CONFIG_APPLIED_NOTICE` 文案补充「运行中受支持会话即时生效」口径（设置页保存提示，PRD 3.4）；单一来源常量（`ModelSection`/`ProviderSection` 零逻辑改动，测试断言回填） | F8/PRD 3.4 |
| `apps/agent-web/src/constants/agentFeatures.ts` | 修改（仅确认） | `AGENT_FEATURE_ORDER = FEATURE_IDS` 自动 21 项，零改动 | F1 |

#### admin-web（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-web` | 零改动 | PRD 3.4「设置 · LLM 供应商与模型」页面在 agent-web `SettingsPage`（F8）；admin-web `ModelConfigPage` 不在本期文案面；能力清单/会话标识均为 agent-web 运行面 |

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| 数据迁移 | **零迁移脚本** | 见 §6：`billingapikeys.sessionId` / `billingapicalls.sessionId` 按 `cloudHostId` 先例 schema `index: true`（autoIndex）；`sessions.modelAccessMode` 可空纯增量；`expiresAt` TTL 由 `verify()` 时点校验（不建 TTL 索引，保留审计行） | §6/D14 |
| 脱敏（vendor 流程） | 修改 | `contracts/observability.md` §6.1 先改 → `packages/observability/src/logger.ts` `REDACT_PATHS`（:28）增 `auth`/`*.auth` → `node scripts/sync-observability.mjs` 同步 5 运行时副本（**单源 + 副本一起提交**，禁手改副本）→ `T-OBS` 系列断言回填 | F12/observability 契约 |
| 结构化日志 | 修改 | `component: 'acp-providers-sync'`；关键事件 `providers.sync.sent/acked/fallback`、`providers.token.minted/revoked`（生命周期至多一次 `info`，高频 `debug`）；字段 `sessionId/controllerId/tenantId/modelAccessMode/durationMs`；错误进 `err`；Token 永不出字段（REDACT 兜底） | 提案 §7.3 |
| 环境变量 | 新增 2 个 | `ACP_PROVIDERS_SYNC_ENABLED`（agent-api，缺省 `false`，平台级灰度/一键止损）；`ZAG_ACP_PROVIDERS_SYNC`（agent-gear，缺省 `off`，主机级灰度）；复用 `CLOUD_HOST_MODEL_BASE_URL`（spec `url` 同源）、`ADMIN_API_URL`/`INTERNAL_API_TOKEN`（billing-client） | §7.4/D6 |
| 部署 | 顺序发版 | admin-api → agent-api → controller-api → agent-gear → agent-web（§7.1）；无新服务/新 K8s manifest/新 workload | §7.1 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.test.ts` | 修改/扩展 | **T-PRVC1~N**：`providers.manage` 声明/未声明/v1 恒 unsupported、21 项归一化、双栈等价 | §5 |
| `packages/agent-controller/src/acp/adapters/adapters.test.ts` | 修改/扩展 | **T-PRVA1~N**：v2 providers/* wire 转换（canonical↔SDK）、v1 不注册该面 | §5 |
| `packages/agent-controller/src/acp/dual-stack.integration.test.ts` | 修改/扩展 | **T-PRVI1~N**：fake-v2-agent `providers/*` 字节流注入成功/拒绝/超时；决策树分支（能力×灰度×签发×应答） | §5 |
| `packages/agent-controller/src/socketio-client.test.ts` | 修改/扩展 | **T-PRVS1~N**：`acp:providers:sync` 处理器、回退反投影 `projectSpecToProvision`、result 载荷 | §5 |
| `packages/agent-controller/src/harness/model-providers.test.ts` | 修改/扩展 | **T-PRVM1~N**：`minimal` 精简模式仅写 zag 组、全量替换/差集清理语义不变 | §5 |
| `servers/admin-api/src/services/billing/api-key-service.test.ts` | 修改/扩展 | **T-PRVBK1~N**：`scope=session` 铸造/TTL/revokeBySession 幂等 | §5 |
| `servers/admin-api/src/middleware/billing-key-auth.test.ts` | 修改/扩展 | **T-PRVAUTH1~N**：会话终态拒绝/恢复会话可用/401 文案逐字 | §5 |
| `servers/admin-api/src/routes/billing-openai.test.ts` | 修改/扩展 | **T-PRVGW1~N**：session Key `/v1/models` 口径、`BillingApiCall.sessionId` 归因、outbox payload、限流沿用 | §5 |
| `servers/admin-api/src/routes/internal-billing.test.ts` | 修改/扩展 | **T-PRVBK-REST**：`scope='session'` 校验 + `revoke-by-session` 端点 | §5 |
| `servers/agent-api/src/services/gateway-provider-assembly.test.ts` | 新增 | **T-PRVAS1~N**：entries 投影（zag 首位/global-first/禁用剔除/contextLength 人工值优先）、Token 编排、灰度判定 | §5 |
| `servers/agent-api/src/services/session.test.ts` | 修改/扩展 | **T-PRVLC1~N**：start/resume `providersSync` 装配、close/delete 终态吊销钩子 | §5 |
| `servers/agent-api/src/services/providers-sync-push.test.ts` | 新增 | **T-PRVPUSH1~N**：扇出并发 ≤5、单会话失败隔离、single-flight | §5 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | **T-PRVSCHEMA1**：`ModelAccessMode`/`modelAccessMode` 契约↔手写 schema 双写（先红） | §3.1 |
| `servers/controller-api/src/services/session-command.test.ts` / `acp-session-manager.test.ts` | 修改/扩展 | **T-PRVCMD\*/T-PRVSM\***：白名单 +1、15s ack 超时、`modelAccessMode` 收敛、`providerAccessMode` 推送 | §5 |
| `apps/agent-web/src/components/session/__tests__/AgentCapabilityPanel.test.tsx` | 修改/扩展 | **T-PRVW1~N**：21 行断言回填、接入方式三态渲染、空态 | §5 |
| `apps/agent-web/src/components/session/__tests__/SessionView.*.test.tsx` | 新增/扩展 | **T-PRVW-TOAST**：回退一次性提示（去重） | §5 |
| `apps/agent-web/src/components/settings/__tests__/ModelSection.toast.test.tsx` / `ProviderSection.toast.test.tsx` | 修改 | `MODEL_CONFIG_APPLIED_NOTICE` 新文案断言回填 | §5 |
| `tests/api/src/agent-api/acp-providers-sync.test.ts` | 新增 | API 集成 **API-PRV\***（注入/能力/灰度/动态同步/回退/隔离） | api-spec |
| `tests/api/src/admin-api/billing-session-key.test.ts` | 新增 | API 集成 **API-PRVB\***（session Key 鉴权/归因/吊销/隔离） | api-spec |
| `tests/api/src/agent-api/session-capabilities.test.ts`、`tests/api/src/controller-api/acp-real-capabilities.test.ts`、`tests/e2e/src/session-capabilities.spec.ts` | 修改 | 「20 项」断言/措辞回填 **21 项**（F1 清单，状态语义演进回填断言） | D8 |
| `tests/e2e/src/acp-providers.spec.ts` | 新增 | E2E **E2E-PRV1**（黄金路径：创建会话→能力清单接入方式标识→切换模型→对话；单需求 ≤1~2 条） | §5 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-PRVSCHEMA1）→ Phase 0 先红（schema 未改即红）。
  - admin-api 凭证面（T-PRVBK\*/T-PRVAUTH\*/T-PRVGW\*）→ Phase 1 先红（scope=session 铸造/TTL/终态拒绝/归因）。
  - 协议面（T-PRVC\*/T-PRVA\*/T-PRVI\*）→ Phase 2 先红（21 项归一化、wire 转换、决策树全分支、fake-v2-agent 注入/拒绝/超时）。
  - 装配与生命周期（T-PRVAS\*/T-PRVLC\*/T-PRVPUSH\*）→ Phase 3 先红；下发链路（T-PRVCMD\*/T-PRVSM\*）→ Phase 4 先红。
  - 前端（T-PRVW\*）→ Phase 5 先红（三态渲染、回退一次性提示、21 行断言回填）。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如先落 `openai-completions` 单协议族，预留字段位不实现）。
- **重构**：全绿后收敛单一来源——entries 投影单源（`buildModelProvision`）、canonical↔wire 转换收口 v2 适配器、决策树判定表驱动（`socketio-client.ts`）、回退反投影纯函数（`projectSpecToProvision`）、接入方式三态词表单源。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：能力清单 20→21 后全局检索「20 项」断言与措辞（F1 清单）逐一回填；`billing.scope` 判定扩展后检索 `=== 'cloud_host'` 断言同步。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐 · Issue #685」同步领域模型，实现期**以代码为准回写**（把「方案预对齐」标注改写为代码事实，字段/事件名与实现逐字核对）：

- **70-模型网关**（`00-上下文概览.md` + `01-聚合与实体.md`）：GatewayProviderSpec 注入值对象（entries 投影口径）、会话级网关代理 Token（`BillingApiKey scope=session` 生命周期）、注入/动态同步链路、口径陷阱 14/15 → 按实现回写。
- **50-会话与交互**（`00-上下文概览.md` + `01-聚合与实体.md`）：`Session.modelAccessMode` 字段、`acp:providers:sync` / `:result` 领域事件、`providerAccessMode` 收敛写方（controller-api 唯一）→ 按实现回写。
- **30-控制器**（`00-上下文概览.md`）：能力矩阵 20→21 `providers.manage`、v2 适配器 providers/* 封装口径 → 按实现回写。
- **40-云资源与Harness**（`00-上下文概览.md`）：文件通道精简模式并存口径（D10）→ 按实现回写。
- **80-计费与计量**（`01-聚合与实体.md`）：`BillingApiKey scope=session` + `sessionId`、`BillingApiCall.sessionId` 归因、outbox payload 增量 → 按实现回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：`providers/*`、`GatewayProviderSpec`、会话级网关代理 Token、`modelAccessMode` 术语与 3.6 注入链路时序/集成事件清单 → 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **PRV**（providers 注入）：`T-PRV*` 单测 / `API-PRV*` API 集成 / `E2E-PRV*` E2E；与存量 `T-PR*`/`API-PR*` 等编号空间无冲突（已检索）。方法组合沿用「真实握手 + fake v2 agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 单测（agent-controller capabilities） | T-PRVC1 | `providers.manage` v2 声明归一化 | `agentCapabilities.providers` 非空 → `supported`；空/未声明 → `unsupported`；`SOURCE_FIELD` 未声明路径正确 |
| 单测 | T-PRVC2 | v1 恒 `declared:false` | 双栈等价（extractV1/V2 同形）；快照 21 项、顺序 == `FEATURE_IDS` |
| 单测（adapters） | T-PRVA1 | v2 `providers/set` canonical→wire 转换 | entries（id/name/api/url/auth/models/contextLength）逐字段；`models` 仅启用项 |
| 单测 | T-PRVA2 | `providers/disable` 缺失组 + `providers/list` 读回 | 全量替换语义（缺失即 disable）；v1 适配器调用即 `PROVIDERS_UNSUPPORTED` |
| 单测（集成 fake-v2-agent） | T-PRVI1 | 注入成功路径 | `session/new` 后、首条 prompt 前完成；`appliedProviderIds` 与 entries 一致；耗时 ≤500ms |
| 单测 | T-PRVI2~4 | 决策树全分支 | 能力不支持→file-sync；灰度与门任一关→file-sync；注入 reject/超时→fallback + 文件全量重写（`projectSpecToProvision` → `applyModelProvision`） |
| 单测（socketio-client） | T-PRVS1 | `acp:providers:sync` 处理器 | requestId 回显、result 载荷全字段、`ZAG_ACP_PROVIDERS_SYNC` 门生效 |
| 单测（harness） | T-PRVM1 | `minimal` 精简模式 | 仅写 zag 组、不触发逐 vendor 差集删除；全量模式语义不变（原子写 0600/状态文件） |
| 单测（admin-api） | T-PRVBK1~3 | `scope=session` 铸造/TTL/吊销 | `expiresAt=now+24h`；`revokeBySession` 幂等；`verify()` 过期拒绝；account/cloud_host 零回归 |
| 单测 | T-PRVAUTH1~3 | 实时校验 | 会话终态/不存在/归属不符 → `401 invalid_api_key`（文案逐字）；恢复会话新 Token 可用；401 throttle 沿用 |
| 单测 | T-PRVGW1~3 | 网关口径与归因 | session Key `/v1/models` = cloud_host 口径（global-first 同名去重）；`BillingApiCall.sessionId` 写入；outbox `model_call.*` payload 带 `sessionId`；限流 60 req/min/Key |
| 单测（agent-api） | T-PRVAS1~3 | 装配 | entries 投影不变量（zag 恒首位/global-first/禁用剔除/contextLength 人工值优先）；Token 铸造失败 → `TOKEN_MINT_FAILED` 语义；spec/Token/Session 同租户 |
| 单测 | T-PRVLC1~2 | 生命周期 | start/resume 装配 `providersSync`（enabled 与门）；close/delete/endByController/终态 backstop 吊销（fire-and-forget + `err` 日志） |
| 单测 | T-PRVPUSH1~3 | 动态同步扇出 | 并发 ≤5、单会话失败隔离、`/internal/model-config/refresh` single-flight；无能力会话跳过 |
| 契约双写 | T-PRVSCHEMA1 | `ModelAccessMode`/`modelAccessMode` 双写 | 契约↔`schemas/session.ts` 双向同现（先红） |
| 单测（controller-api） | T-PRVCMD1~2 | 白名单 +1 / payload 透传 | `acp:providers:sync` 分发；`providersSync` 随 `acp:start`/`acp:resume` 下发 |
| 单测 | T-PRVSM1~3 | ack 与收敛 | 15s ack 超时 → `INJECT_TIMEOUT` + `modelAccessMode=fallback`；result 收敛写 `modelAccessMode`；`session:status` 附 `providerAccessMode` |
| 前端（unit） | T-PRVW1~2 | 接入方式三态 + 21 行 | 三态词面逐字（PRD 3.4）；`FEATURE_LABELS` 新增行；`AGENT_FEATURE_ORDER` 21 断言回填 |
| 前端 | T-PRVW-TOAST | 回退一次性提示 | `FALLBACK` 触发、去重不重复弹；SSE 刷新标识 |
| API 集成 | API-PRV\* / API-PRVB\* | 见独立 spec | [[20261204-feat-acp-providers-gateway-api-spec.md]] §4 |
| E2E | E2E-PRV1 | 黄金路径 | 创建会话→能力清单「模型接入方式」标识→切换模型→对话成功（`@smoke`，`isolated`） |
| 回归 | 既有全量 | 零回归 | ACP v1 / 不支持 Agent / 灰度关闭三条路径行为与现状逐字一致（`acp-websocket.test.ts`、`session-capabilities.test.ts`、`dual-stack.integration.test.ts`、`harness:models` 链路、`billing-gateway.test.ts` 全绿） |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261204-feat-acp-providers-gateway-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准（无新增集合、无状态机变更）；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `billingapikeys.scope` | admin-api（独占写） | enum `account / cloud_host` | enum + `session`（`normalizeScope` 放行） | 无（枚举纯增量） |
| `billingapikeys.sessionId` | admin-api | 不存在 | 新增，可空，`index: true`（`cloudHostId` 先例，autoIndex）；仅 `scope=session` 非空 | 无 |
| `billingapikeys.expiresAt` | admin-api | legacy 语义恒 null | `session` scope 必填 TTL 24h；`verify()` 时点校验（不建 TTL 索引，保留审计行，D14） | 无 |
| `billingapicalls.sessionId` | admin-api | 不存在 | 新增，可空，`index: true`；由 Key 绑定解析写入 | 无 |
| `sessions.modelAccessMode` | agent-api + controller-api（同步演进 schema） | 不存在 | 新增 enum `protocol / file-sync / fallback`，可空（旧会话 null）；写方唯一 controller-api | 无（可空纯增量） |

**迁移执行顺序**：**无迁移脚本**。三项新字段均为可空纯增量、两项索引走 schema `index: true`（Mongoose autoIndex，与 `cloudHostId`/`tenantId` 先例一致），无唯一性约束与存量回填需求 → **迁移阶段零步骤、零回滚脚本**，发布即生效。若后续需要 TTL 清理或复合索引切换，再按 admin-api 迁移规范新增 `026-*`（`NNN-kebab.ts` + co-located 测试 + `src/index.ts` 注册数组追加，F13）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 六文件与实现双写全等，T-PRVSCHEMA1 先红后绿）；`contracts/observability.md` 脱敏扩展落地 + `sync-observability.mjs --check` 通过；全量单测 + `pnpm run build` + `pnpm run lint` 全绿。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **admin-api**（`scope=session` 鉴权/归因面：纯增量，旧 Key 行为零变化）；
   2. **agent-api**（装配服务、生命周期吊销、动态同步扇出、`modelAccessMode` 透出）；
   3. **controller-api**（`acp:providers:sync` 链路、15s ack、收敛写）；
   4. **agent-gear**（能力 21 项、v2 providers/* 适配器、决策树；`ZAG_ACP_PROVIDERS_SYNC` 缺省 off）；
   5. **agent-web**（接入方式标识 + 回退提示 + 文案）。
3. **灰度放量**：全部发完后默认状态 = 灰度与门全关（`ACP_PROVIDERS_SYNC_ENABLED=false` ∧ `ZAG_ACP_PROVIDERS_SYNC=off`）→ **零行为变化**（全部会话走文件同步现状）；先开平台 `ACP_PROVIDERS_SYNC_ENABLED=true`，再逐主机 `ZAG_ACP_PROVIDERS_SYNC=on` 灰度验证（fake v2 + 真实支持 Agent），观察回退率后放量。
4. **验证冒烟**：① 支持 `providers/*` 会话创建后能力清单显示「标准协议接入」，模型列表/切换/对话正常且 Agent 私有配置文件未改写；② 平台启用/禁用模型后运行中会话模型列表秒级刷新；③ 会话结束后该会话 Token 调 `/v1/chat/completions` 返回 `401 invalid_api_key`；④ 关闭平台开关后新会话全部「传统配置同步」；⑤ 注入失败会话显示「已回退」且对话可用。

### 7.2 回滚方案

- **一键止损（先于版本回退）**：`ACP_PROVIDERS_SYNC_ENABLED=false`（平台级，随 `acp:start`/`acp:resume` 下发立即对新会话生效）或主机 `ZAG_ACP_PROVIDERS_SYNC=off` → 全量回退文件同步（提案 D6 与门设计意图）；运行中 `protocol` 会话在下次变更/恢复时收敛到 file-sync。
- **版本回退顺序**：agent-web → agent-gear → controller-api → agent-api → admin-api（与发布相反）。
- **数据兼容**：新增字段/枚举值纯增量可空（§6），回退后旧 schema 不识别即不读，无脏数据；已铸 `scope=session` Key 行回退后无人校验（admin-api 旧版 `verify`/`billingKeyAuth` 拒绝未知 scope 行为需在回退前确认——若旧版直接拒，等价于立即失效，安全方向可接受）+ TTL 24h 自然失效兜底 + 可手工调 `POST /internal/billing/api-keys/revoke-by-session` 清理。
- **回退副作用**：`modelAccessMode` 字段留库不清理（无害）；已下发的 spec/Token 在 Agent 侧由会话终态吊销兜底（安全红线不因回滚放松）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'acp-providers-sync'`，事件 `providers.sync.sent/acked/fallback`、`providers.token.minted/revoked`；字段 `sessionId/controllerId/tenantId/modelAccessMode/durationMs`；错误进 `err`；Token 走 `REDACT_PATHS`（`token`/`auth`/`apiKey`，F12 扩展后）。
- **指标口径**（提案 §7.3）：注入成功率、回退率（按 `providerAccessMode` 分布）、动态同步端到端延迟、会话级 Token 铸造/吊销计数。
- **告警口径**：① `fallback` 占比突增（灰度期 > 20% 复核注入链路）；② `INJECT_TIMEOUT` 频发（Agent providers/* 实现异常）；③ 模型网关 `401 invalid_api_key` 突增（吊销链路误伤或 Token 泄露）；④ `providers.token.minted` 与 `providers.token.revoked` 长期不配对（吊销钩子失效）。
- **不变量看护**：Token 不出现在任何日志/WS 回读/GraphQL 出参（REDACT + 出参白名单）；上游真实 Key 不出 admin-api 转发边界。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| `ACP_PROVIDERS_SYNC_ENABLED` | agent-api | **新增** | `false` | 平台级灰度与门 + 一键止损；随 `acp:start`/`acp:resume` 的 `providersSync.enabled` 下发 |
| `ZAG_ACP_PROVIDERS_SYNC` | agent-gear | **新增** | `off` | 主机级灰度与门（点位读取，仿 `ACP_MAX_PROTOCOL_VERSION` 先例）；与平台级**与**关系 |
| `CLOUD_HOST_MODEL_BASE_URL` | agent-api | 复用 | — | 模型网关入口（spec `url`/`gateway.baseUrl` 同源，F3） |
| `ADMIN_API_URL` / `INTERNAL_API_TOKEN` | agent-api | 复用 | — | billing-client 铸造/吊销会话级 Token |
| `MONGODB_URI` / `REDIS_URL` / `OTEL_*` | 全部 | 复用 | — | 存储/`session:command`·`session:status` 通道/可观测性 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准，事实优先级 代码 > 契约 > 领域模型）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `FEATURE_IDS` 现 20 项，`providers.manage` 需改六结构：`PLATFORM_SUPPORT`（:42-63）、`FEATURE_IDS`（:66-87）、`SOURCE_FIELD`（:90-111）、`declaredMapV1`（:165-202）、`declaredMapV2`（:204-243）、「20 项」注释（:314/321/331）；下游硬编码「20」断言点：`packages/agent-controller/src/acp/capabilities.test.ts`（`FEATURE_IDS.length` 自适应）、`tests/api/src/agent-api/session-capabilities.test.ts`、`tests/api/src/controller-api/acp-real-capabilities.test.ts:215`（「契约固定 20 项」）、`tests/e2e/src/session-capabilities.spec.ts:165`、`apps/agent-web/src/components/session/__tests__/AgentCapabilityPanel.test.tsx`（20 行硬断言）、`contracts/agent-session-websocket.md:196-197` | `packages/agent-controller/src/acp/capabilities.ts` 等 |
| F2 | `providers/*` 全绿场（无现成代码）：v2 适配器方法常量引 SDK `acpV2.methods.agent.*`（`v2-adapter.ts:2`，SDK 2.12.0 `experimental/v2`）；`fake-v2-agent.mjs` 未实现方法 fallthrough `result: {}`（:265-267）→ 空应答会被误判「注入成功」，fixture 必须显式实现 providers 处理 | `packages/agent-controller/src/acp/adapters/`、`__fixtures__/fake-v2-agent.mjs` |
| F3 | 模型网关入口已有配置：agent-api `config.cloudHostModelBaseUrl`（`CLOUD_HOST_MODEL_BASE_URL`，`config/index.ts:68`），经 `cloud-host-service.ts:451-452` 写入 `secrets.modelBaseUrl` → `cloud-controller/workload-dispatcher.ts:248-249` 注入 `ZAG_MODEL_BASE_URL`（= `http://admin-api:8002/v1` 形态）→ spec `url` 直接复用该值即满足「同源口径」 | `servers/agent-api/src/config/index.ts` 等 |
| F4 | Token 铸造/吊销先例齐备：agent-api `billingClient.createCloudHostApiKey`（`billing-client.ts:383-401`）/`revokeApiKeysByHost`（:412-417）；admin-api `ApiKeyService.createCloudHostScopedKey`（`api-key-service.ts:126`，mutex + 先铸后吊）/`revokeByCloudHost`（:215）/`verify`（:154，legacy `expiresAt` 时点校验）；`BillingApiKeyScope = 'account'\|'cloud_host'`（:13）、`normalizeScope`（:73）；`expiresAt` 新键恒 null（legacy 语义） | `servers/agent-api/src/services/billing-client.ts`、`servers/admin-api/src/services/billing/api-key-service.ts` |
| F5 | 实时校验先例在鉴权中间件：`billing-key-auth.ts` `isCloudHostKeyUsable`（:65）查 CloudHost `RUNNING` + 归属，失败 `401 invalid_api_key`；另有 per-IP 401 throttle（20 次/60s）与网关层 per-Key 限流 `RATE_LIMIT_PER_MINUTE=60`（`billing-openai.ts:40`）分离 | `servers/admin-api/src/middleware/billing-key-auth.ts`、`routes/billing-openai.ts` |
| F6 | 网关模型口径：`/v1/models` 与 `/chat/completions` 均以 `billing.scope === 'cloud_host'` 作为「用户模型可见」分支（:396/:486）；`USER_MODEL_FILTER`（:384）**无 owner/tenant 过滤**（R2-8 现状口径，user 模型按 name 解析）；`BillingApiCall.create`（:590）与 `finalize` outbox payload（:632 附近）现无 `sessionId`；`reconciliation.ts` `reconcileApiCalls` 重建事件同步缺 `sessionId` | `servers/admin-api/src/routes/billing-openai.ts` |
| F7 | admin-api **无 Session 模型**（`src/models/` 无 `session.ts`）；只读镜像先例：`models/model.ts`/`provider.ts`（「与 agent-api 同步演进（只读镜像）」）与 `tenant-mirror.test.ts` | `servers/admin-api/src/models/` |
| F8 | 前端落点：`AgentCapabilityPanel.tsx` `FEATURE_LABELS`（:11-32）局部常量、按 `AGENT_FEATURE_ORDER` 自动多行；回退提示最近先例 = `SessionView.tsx` `initialConfigError` 去重 toast（:612-631）；设置页保存提示单源 `lib/model-config-notice.ts`（`MODEL_CONFIG_APPLIED_NOTICE`，`ModelSection`/`ProviderSection` 消费）；「LLM 供应商与模型」在 agent-web `SettingsPage`（:488），**不在 admin-web** | `apps/agent-web/src/` |
| F9 | controller-api 机制：`dispatchCommand` 白名单（`session-command.ts:162-235`）+ `SessionCommandPayload`（:25-71）；ack 有两套——start/resume per-socket requestId 30s（`acp-session-manager.ts:1222-1307`）与 `acp:set-config-option:result` 15s pending（`CONFIG_OPTION_ACK_TIMEOUT_MS` :24，按 sessionId+configId，:988-1062）；`publishStatus` extra 白名单（:1196-1213）；`Session.findByIdAndUpdate` 落点 start（:241-260）/resume（:832-848） | `servers/controller-api/src/services/` |
| F10 | agent-gear 接入点：`socketio-client.ts` 事件处理器全集（`acp:start` :825 / `acp:resume` :1006 / `acp:authenticate` requestId 回显 :1526 / `harness:models` :1722-1789 仅 `/worker` 连接、`applyModelProvision` :1762、`collectSecretValues` 脱敏）；**bridge 无 harness 写入**（注入链路是新代码）；env 点位读取先例（`ACP_MAX_PROTOCOL_VERSION`，`negotiator.ts:28`） | `packages/agent-controller/src/socketio-client.ts` |
| F11 | 文件通道回退基线：`applyModelProvision`（`harness/model-providers.ts:248`）全量替换 + 状态文件差集清理（`opencode-config.ts:277-303`，仅删「上次写入且 package 匹配」的 vendor，zag 恒不删）+ 原子写 0600/目录 0700；dsh 侧 `writeDshConfig`（`dsh-config.ts:344`）同语义 | `packages/agent-controller/src/harness/` |
| F12 | `REDACT_PATHS`（`contracts/observability.md` §6.1 / `packages/observability/src/logger.ts:28`）现**无 `auth`/`*.auth`/`*.value`**（仅 `*.token`/`*.input.value`）→ 提案 §3.6「REDACT_PATHS 覆盖 token/apiKey/auth 路径」与代码不符，须先改契约再实现；共享观测模块为单源 + `scripts/sync-observability.mjs` 同步 5 份副本 | `contracts/observability.md`、`packages/observability/` |
| F13 | 迁移形态：admin-api 迁移 `NNN-kebab.ts` + co-located 测试 + `src/index.ts:186-213` 注册数组（单跑失败非致命）；`billingapikeys`/`billingapicalls` 索引走 schema 声明（`cloudHostId` `index: true`，autoIndex）；controller-api 无 `src/migrations/`；agent-api `sessions` 迁移先例（`022-session-archive-indexes.ts` 等） | `servers/admin-api/src/migrations/` 等 |
| F14 | 契约双写守卫与 resolver 登记陷阱：`graphql/schemas/*.test.ts` 比对契约↔手写 schema；`resolvers/index.ts` 手工登记合并键（新增类型级 resolver 必须登记）——字段走视图默认 resolver 可规避；`mapSession`（`session.ts:1692`）为 Session 出参装配点 | `servers/agent-api/src/graphql/` |
| F15 | 测试落点：tests/api 按服务分目录（fake controller = `socket.io-client` 注册先例 `acp-websocket.test.ts`；`acp-real-*` spawn 真实 agent-gear、仅 `test:real` 跑）；wire 级 fake v2 在 agent-controller 包内（`dual-stack.integration.test.ts`）；`pnpm test`/`test:real`/`test:all`，E2E 与 API 禁并行 | `tests/api/`、`tests/e2e/` |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `session` scope 的网关模型口径 = **复用 cloud_host 分支**：`billing.scope === 'cloud_host' \|\| billing.scope === 'session'`（`/v1/models` 与 `/chat/completions` 同改）；user 模型 owner/tenant 过滤维持现状口径（R2-8）不动；「最小权限」由装配侧 spec 可见性筛选（`buildModelProvision` workspace scope）+ 网关逐请求启用校验承载 | 提案 §3.4 冻结「对 session Key 的口径 = cloud_host 口径」；F6 显示现状即无 owner 过滤，本期不扩大口径变更面（计费口径零变更约束） |
| D2 | Token 生命周期：`createSessionScopedKey`（TTL 24h，`expiresAt=now+24h`）；吊销双保险——agent-api `close/delete/endByController` 主动 `revokeApiKeysBySession` + `session:status` 终态 backstop（`mcp-endpoint-subscriber` 模式）；`verify()` 时点拒过期；**不建 TTL 索引**（保留审计行，D14） | 提案 §5.4；F4 先例全齐；实时性由中间件校验（D3）+ 吊销兜底满足「终态实时失效」 |
| D3 | admin-api 新增 `models/session.ts` **只读镜像**（`sessions` 最小字段 `status/endedAt/userId/tenantId`），`billing-key-auth` 新增 `isSessionKeyUsable`：存在 ∧ 非终态（`status ∉ {ended, removed}` ∧ `endedAt` 空）∧ 归属（ownerId 匹配 userId）→ 否则 `401 invalid_api_key` | 提案 §3.6「校验会话存在且非终态（与 cloud_host 同风格）」；F7：admin-api 无 Session 模型，只读镜像是既有模式（Model/Provider/tenant-mirror） |
| D4 | `acp:providers:sync:result` ack = **requestId 回显（`acp:authenticate` 形态）+ controller-api 侧 15s 超时**（`PROVIDERS_SYNC_ACK_TIMEOUT_MS`，pending 挂 per-socket dispatcher）；超时 → `INJECT_TIMEOUT`、`modelAccessMode=fallback` 收敛 + `session:status` error；**不复用** `acp:set-config-option` 的 sessionId+configId pending map | F9 两套机制并存；提案 §4.2 写「per-socket requestId dispatcher / 15s」，取两机制优点合成，避免 configId 维度不适配 |
| D5 | 注入时机 = `session/new` 成功后、首条 prompt 前（`acp:start:result`/`acp:resume:result` 前完成），预算 ≤500ms；不阻塞 `pendingInputs` 补发；**注入失败不导致会话失败**——回退文件全量重写后仍返回 start 成功（`providerAccessMode` 标 `fallback`/`file-sync`） | 提案 §5.2；PRD 3.5「注入失败单会话回退、会话保持可用」；会话可用性优先 |
| D6 | 灰度与门平台开关命名 `ACP_PROVIDERS_SYNC_ENABLED`（agent-api config，缺省 false）∧ 主机开关 `ZAG_ACP_PROVIDERS_SYNC`（agent-gear 点位读取，缺省 off）；`providersSync.enabled = 平台开关 ∧ 装配成功` 随 start/resume 下发 | 提案 §5.1 命名主机级但未命名平台级（F：提案只写 `providersSync.enabled`）；按 env 命名规范（backend-rules UPPER_SNAKE_CASE）补齐；与门语义与提案一致 |
| D7 | 装配唯一口径：`GatewayProviderAssemblyService` 纯投影复用 `buildModelProvision`（不另立目录口径）；`api` 恒 `openai-completions`；`url`/`gateway.baseUrl` = `config.cloudHostModelBaseUrl`（F3）；Token 同时填顶层 `token` 与各 entry `auth`（与提案 §3.1 schema 一致） | 提案 §3.1/决策 1/7；F3 现成配置零新增 |
| D8 | `providers.manage` 落 `FEATURE_IDS` 第 21 位；声明判定 `isTruthyCapability(agentCapabilities.providers)`（非空声明 ⇔ supported）；v1 恒 `declared:false`；不做主动 RPC 探测；「20 项」全部断言/契约措辞按 F1 清单回填 21 | 提案 §3.2 能力探测口径；common-rules「状态语义演进要回填测试断言」 |
| D9 | 动态同步触发点 = 既有 `scheduleModelPush(context)`（12 个 Provider/Model mutation）+ `applyGlobalModelRefresh`（`/internal/model-config/refresh`，single-flight）内追加 `syncProvidersForActiveSessions`（fire-and-forget，扇出并发 ≤5 复用 `MODEL_PUSH_CONCURRENCY` 口径）；活跃会话口径 = `status ∉ {ended, removed}` 且 `externalSessionId` 非空；无 `providers.manage` 能力会话跳过下发 | 提案 §5.3「触发源：前台 mutation 与 refresh，与既有模型推送同触发点」；单会话失败隔离 best-effort 语义照抄 `cloud-host-model-push.ts` |
| D10 | 文件通道精简模式：灰度开启时 `harness:models` 落地精简为仅写 `zag` 保留组基线（`applyModelProvision` 增 `minimal` 选项：跳过逐 vendor 写与差集删除，保留 zag 恒首位/原子写 0600/状态文件）；任一会话回退/不支持时由服务端重推全量 `harness:models`（现有链路零改动）；`cloud-controller-websocket.md` 契约不变 | 提案 §5.3「精简模式（仅维护 zag 保留组单组基线）+ 回退触发按需全量重写」；F11 现有语义可增量承载 |
| D11 | 回退文件重写的载荷来源 = `projectSpecToProvision(spec)`（新增纯函数：entries → `ModelProvision`，`id→vendorId`/`name→displayName`/`models` 保留 `contextLength`）→ `applyModelProvision` 全量替换；不依赖服务端补发 `harness:models`（start/resume 时序自洽） | `acp:providers:sync` 载荷是 GatewayProviderSpec 而非 ModelProvision；映射双射（提案 §3.1 映射表），反投影无损且可单测锁定 |
| D12 | `modelAccessMode` 写方唯一 **controller-api**（start/resume result 与 sync result 收敛 + ack 超时置 `fallback`）；agent-api 只读透出（`mapSession` + SSE 附 `providerAccessMode`）；旧会话 `null`；GraphQL 枚举 `ModelAccessMode` | 提案 §4.1 明确写方 controller-api；单一写方避免收敛竞态 |
| D13 | 测试命名空间 **PRV**：`T-PRVC/A/I/S/M/V/BK/AUTH/GW/AS/LC/PUSH/CMD/SM/SCHEMA/W*`、`API-PRV*`/`API-PRVB*`、`E2E-PRV1`；capability 口径断言统一 21 项 | 已检索无编号冲突（F15）；按子域分段便于定位 |
| D14 | **零迁移脚本**：`billingapikeys.sessionId`/`billingapicalls.sessionId` schema `index: true`（autoIndex，`cloudHostId` 先例）；`sessions.modelAccessMode` 可空纯增量；`expiresAt` TTL 由 `verify()` 时点校验（不建 TTL 索引：billing 行保留审计，删除违背计费留痕）；如后续需 TTL/复合索引再走 admin-api `026-*` 迁移 | §6；F13；提案 §4.1 无存量回填需求 |

## 9. 命令参考

```bash
# 单测（先红后绿）
cd packages/agent-controller && pnpm test -- src/acp/capabilities.test.ts src/acp/adapters/adapters.test.ts
cd packages/agent-controller && pnpm test -- src/acp/dual-stack.integration.test.ts src/socketio-client.test.ts src/harness/model-providers.test.ts
cd servers/admin-api && pnpm test -- src/services/billing/api-key-service.test.ts src/middleware/billing-key-auth.test.ts \
  src/routes/billing-openai.test.ts src/routes/internal-billing.test.ts
cd servers/agent-api && pnpm test -- src/services/gateway-provider-assembly.test.ts src/services/session.test.ts \
  src/services/providers-sync-push.test.ts src/graphql/schemas/session.test.ts
cd servers/controller-api && pnpm test -- src/services/session-command.test.ts src/services/acp-session-manager.test.ts
cd apps/agent-web && pnpm test -- src/components/session src/components/settings src/lib

# 全量单测 / 构建 / lint
cd servers/admin-api && pnpm test && pnpm run build && pnpm run lint   # 各包同理
cd apps/agent-web && pnpm run graphql:codegen && pnpm run graphql:check && pnpm run build && pnpm run lint

# 共享观测模块（vendor 流程：单源 + 5 份副本一起提交）
node scripts/sync-observability.mjs          # 校验用 --check

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api controller-api
cd tests/api && API_URL=<agent-api>/graphql ADMIN_API_URL=<admin-api>/graphql \
  CONTROLLER_API_URL=<controller-api> INTERNAL_API_TOKEN=<token> \
  MONGODB_URI=<mongodb-uri> REDIS_URL=<redis-uri> \
  pnpm test -- src/agent-api/acp-providers-sync.test.ts src/admin-api/billing-session-key.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/acp-providers.spec.ts --workers=1
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | SDK `providers/*` wire schema 未冻结（实验面），升级漂移 | canonical 载荷在平台边界冻结，转换收口 v2 适配器（D7）；SDK 升级跑 T-PRVA\*/T-PRVI\* 回归 |
| R2 | fake-v2-agent 空应答 fallthrough 造成「注入成功」假绿（F2） | fixture 显式实现 providers 处理（reject/timeout 变体）；T-PRVI2~4 锁定决策树分支 |
| R3 | Token 泄露面（日志/WS/GraphQL 回读/Agent 侧持久化） | REDACT 扩展（F12 先契约后实现）+ 出参白名单 + 会话终态实时吊销 + TTL 24h + 每 Key 限流；API-PRVB 断言「回读零 Token」为红线用例 |
| R4 | `scope=session` 判定扩展破坏 cloud_host/account 既有口径 | D1 仅扩充分支条件；T-PRVGW\* + 既有 `billing-gateway.test.ts`/`billing.test.ts` 零回归 |
| R5 | 吊销链路失效（会话终态后 Token 仍可用） | 主动钩子 + backstop 双保险（D2）+ 中间件实时校验（D3）；监控「minted/revoked 不配对」告警（§7.3） |
| R6 | 动态同步扇出竞态/顺序（并发 mutation + 会话恢复） | 全量替换幂等（缺失即 disable）+ 单会话失败隔离 + 下次变更/恢复自动收敛（提案 §5.3）；API-PRV7/8 锁定 |
| R7 | 20→21 断言基线腐化（F1 清单） | D8 统一回填；T-PRVC2 + `FEATURE_IDS` 自适应断言 |
| R8 | 回退文件重写与精简模式互踩（同主机多会话口径不一） | D10/D11：精简模式仅灰度开启生效、回退/不支持即服务端重推全量；`applyModelProvision` 全量替换语义不变（差集清理仅删本方写入 vendor） |
| R9 | ack 超时误判（慢 Agent 注入 >15s） | D4 超时仅置 `fallback` + 文件回退（会话可用），注入若迟到以 result 收敛为准幂等覆盖；fake `startDelayMs` 变体复跑（Test Pitfalls） |
| R10 | 灰度开关误配（平台开/主机关 → 全量注入无验证） | 与门语义（D6）+ §7.1 灰度放量顺序（先平台后逐主机）+ 回退率监控 |

回滚：一键止损优先（平台开关 `ACP_PROVIDERS_SYNC_ENABLED=false`），版本回退与数据兼容见 §7.2；零迁移（§6）无数据回滚负担。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 六文件落地：WS `acp:providers:sync*`/`providersSync`/21 项、GraphQL `ModelAccessMode`、OpenAPI session Key 语义、AsyncAPI `sessionId`、observability REDACT 扩展；双写守卫 T-PRVSCHEMA1 先红后绿）。
- [ ] 功能点 1（标准协议自动接入）验收逐条过：支持 `providers/*` 的 Agent（含 fake v2）无需改写私有配置文件即可列模型/切换/对话；能力探测状态在能力清单呈现；不支持 Agent 与 ACP v1 行为与现状完全一致。
- [ ] 功能点 2（会话级安全凭证）验收逐条过：模型请求统一经模型网关转发，租户鉴权/用量/计费归因到租户与会话（`BillingApiCall.sessionId`）；会话结束凭证即失效（401）；上游真实密钥不出现在 Agent 侧配置/日志。
- [ ] 功能点 3（配置动态更新）验收逐条过：启停/新增模型后运行中受支持会话模型列表自动刷新可切换；不打断生成中对话；部分会话失败不影响其余、失败会话下次变更/恢复收敛。
- [ ] 功能点 4（模型发现与切换协同）验收逐条过：会话内模型列表与设置页口径一致（分组/显示名/上下文长度）；切换后用量正确归因。
- [ ] 功能点 5（接入方式可观测）验收逐条过：能力清单「模型接入方式」三态标识 + Agent 协议支持状态 + 说明文案；回退时会话内提示 + 标识同步更新。
- [ ] 功能点 6（灰度开关与降级回退）验收逐条过：关闭开关全部会话走传统同步零回归；注入失败单会话自动回退且可用 + 提示。
- [ ] 决策树全分支 TDD 覆盖（能力 × 灰度与门 × 签发结果 × 注入应答），凭证链路（铸造/校验/限流/终态/吊销幂等/恢复重签）覆盖。
- [ ] API 测试通过（API-PRV\*/API-PRVB\*，细则见 api-spec，含「回读零 Token」红线用例）；E2E 通过（E2E-PRV1）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实回写「方案预对齐」标注）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #685 验收标准 5）。
- [ ] 上线单就绪（§7 发布顺序/灰度放量/回滚止损/监控告警/环境变量核对）；REDACT 扩展经 `sync-observability.mjs --check`；全量单测 + build + lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261204-feat-acp-providers-gateway.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261204-acp-providers-gateway.md]]（功能点 1~6、验收标准、异常与边界）
- 独立测试 spec：[[20261204-feat-acp-providers-gateway-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#685](https://github.com/Deliay/z-agent-gear/issues/685)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）；主 PR：[Deliay/z-agent-gear#706](https://github.com/Deliay/z-agent-gear/pull/706)（`feature/20261204-acp-providers-gateway` → `main`）
- 关联 Contract：`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.graphql`（修改）、`contracts/billing-openai.openapi.yaml`（修改）、`contracts/billing-events.asyncapi.yaml`（修改）、`contracts/observability.md`（修改）、`contracts/cloud-controller-websocket.md`（不变）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/70-模型网关/`、`50-会话与交互/`、`30-控制器/`、`40-云资源与Harness/`、`80-计费与计量/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/proposals/20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）、`20261201-feat-acp-dual-stack/`（双栈 Phase 1）、`20261018-feat-credits-billing.md`（billing key 基建）
