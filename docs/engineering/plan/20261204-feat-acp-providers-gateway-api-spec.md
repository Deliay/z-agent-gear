---
description: ACP providers/* 对接平台模型网关（#685 Phase 2）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖注入与能力（API-PRV*）、会话级凭证与计费归因（API-PRVB*）、动态同步与回退（API-PRV6~11）
type: Permanent
---

# ACP providers/* 对接平台模型网关 - API 集成测试 Spec（spec-acp-providers-gateway-api）

**功能名称**: providers/* 对接平台模型网关（ACP 能力演进 Phase 2，Issue #685）
**关联 PRD**: [[../../product/draft/20261204-acp-providers-gateway.md]]
**关联实现计划**: [[20261204-feat-acp-providers-gateway.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-04
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261204-acp-providers-gateway`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/70-模型网关/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`80-计费与计量/01-聚合与实体.md`）

> 本 spec 是 [[20261204-feat-acp-providers-gateway.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/acp-providers-sync.test.ts` 与 `tests/api/src/admin-api/billing-session-key.test.ts` 落地全部用例。
> 契约口径以 [[../proposals/20261204-feat-acp-providers-gateway.md]] §3 与 `contracts/agent-session-websocket.md` / `contracts/agent-session.graphql` / `contracts/billing-openai.openapi.yaml` 为准（错误文案与错误码逐字断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 会话启动注入 | agent-api GraphQL `createSession` / `resumeSession` → fake controller 收 `acp:start`/`acp:resume` 载荷 `providersSync`（`enabled` + `spec`） | 功能点 1（标准协议自动接入） |
| `GatewayProviderSpec` 载荷 | fake controller 捕获的 `spec.entries`（zag 恒首位/仅启用/global-first 同名去重/contextLength 人工值优先、`api`/`url`/`auth` 字段形态） | 功能点 4（模型发现与切换协同） |
| 运行期动态同步 | `session:command acp:providers:sync`（Provider/Model mutation 与 `POST /internal/model-config/refresh` 触发）→ fake controller 收定向 `acp:providers:sync`（`mode:'replace'`）→ 回 `acp:providers:sync:result` | 功能点 3（配置动态更新） |
| 结果收敛与可观测 | `acp:providers:sync:result` → `Session.modelAccessMode` 落库、`session:status`（SSE `status`）附 `providerAccessMode`；GraphQL `Session.modelAccessMode` | 功能点 5（接入方式可观测） |
| 灰度与回退 | 平台开关 `ACP_PROVIDERS_SYNC_ENABLED` 两态 + fake 应答 reject/超时变体 → `providerAccessMode` `file-sync`/`fallback` | 功能点 6（灰度开关与降级回退） |
| 会话级凭证 | admin-api internal-billing `POST /api-keys`（`scope:'session'`）/ `POST /api-keys/revoke-by-session`；模型网关 `GET /v1/models`、`POST /v1/chat/completions`（session Key） | 功能点 2（会话级安全凭证） |
| 计费归因 | `BillingApiCall.sessionId`、outbox `model_call.*` payload `sessionId` | 功能点 2（计费闭环） |
| 既有回归面 | `acp-websocket.test.ts`、`session-capabilities.test.ts`、`billing-gateway.test.ts` 等既有套件全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（能力清单「模型接入方式」三态、回退 toast、设置页文案）——由前端单测 `T-PRVW*` 与 E2E `E2E-PRV1` 覆盖（实现计划 §5）。
- ACP stdio JSON-RPC `providers/set` 字节流与 fake v2 agent 行为——wire 级覆盖在 `packages/agent-controller/src/acp/dual-stack.integration.test.ts`（`T-PRVI*`），本 spec 断言到 Socket.IO 事件层为止。
- 精简模式文件写入（`applyModelProvision minimal`）与 `harness:models` 文件语义——单测 `T-PRVM*` + 既有 `harness:models` 套件覆盖。
- Anthropic/Gemini 直连方言（预留字段位，不在本期）；计费口径/价目/转发语义变更（既有 `billing.test.ts` 覆盖零回归）。
- 真实 Agent（opencode 等）的 `providers/*` 实现（依赖 Agent 侧能力）；真实环境验证列 infra 冒烟（实现计划 §7.1）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm test   # 或 vitest run src/agent-api/acp-providers-sync.test.ts src/admin-api/billing-session-key.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` | 必需 | agent-api GraphQL、admin-api GraphQL/网关、fake controller Socket.IO |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导 + internal-billing 铸造/吊销（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | `billingapikeys`/`billingapicalls`/`sessions` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅 API-PRV1 可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:command`/`session:status` 通道断言（动态同步下发与收敛） |
| `ACP_PROVIDERS_SYNC_ENABLED` | 运行时 | Aspire 编排的 agent-api 需设 `true`（注入类用例）；灰度用例由测试内控制变体（见 §2.3）或独立冒烟验证 |
| `CLOUD_HOST_MODEL_BASE_URL` | API-PRV1 必需 | 与 agent-api 运行配置同值；断言 `spec.gateway.baseUrl` 逐字一致 |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED 依赖 |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `acp:start` / `acp:resume` | `acp:start:result`/`acp:resume:result`（含 `providersInjected:true, providerAccessMode:'protocol'` 变体；捕获 `providersSync` 载荷） | 注入装配断言（API-PRV1） |
| （`providersInjected:false, providerAccessMode:'file-sync'` 变体） | 同上 | 不支持 Agent 路径（API-PRV3） |
| `acp:providers:sync`（定向） | `acp:providers:sync:result {requestId, sessionId, success:true, injected:true, providerAccessMode:'protocol', appliedProviderIds:[...]}`（捕获 `mode`/`spec`） | 动态同步闭环（API-PRV6） |
| （error 变体） | `acp:providers:sync:result {success:false, injected:false, providerAccessMode:'fallback', error:{code:'INJECT_REJECTED', message}}` | 单会话失败隔离（API-PRV7） |
| （**不应答**变体） | — | 15s ack 超时 → `INJECT_TIMEOUT`（API-PRV8） |
| （`startDelayMs` 延迟变体） | 任意 | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`tests/api/src/controller-api/acp-websocket.test.ts`）；`session:command` 由 agent-api mutation 触发经 Redis 分发；断言以 fake 捕获的事件载荷 + DB 文档为准，GraphQL 回读为辅。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话（fake controller 注册 + `createSession`，服务端下发 `providersSync.enabled=true` + spec） | `createFrontUser` → GraphQL（fake 应答 `acp:start:result` protocol 变体） | 每用例独立（防 Token/计数互污） |
| F2 | global 模型 ×2 + user 自定义模型 ×1（含同名 global/user、未设 contextLength 变体） | admin-api GraphQL/直写 `models`（`MONGODB_URI`） | API-PRV1/6、API-PRVB1 |
| F3 | 平台级灰度关闭态 | 测试环境 `ACP_PROVIDERS_SYNC_ENABLED=false` 实例或配置变体（按实现落地形态二选一，见实现计划 D6） | API-PRV4 |
| F4 | 会话级 BillingApiKey（`scope:'session'`） | 会话创建自动铸造（F1 附带）或 `POST /internal/billing/api-keys`（`scope:'session'` + `sessionId`） | API-PRVB* |
| F5 | 终态会话（`closeSession` 后） | GraphQL `closeSession`（触发 `revokeBySession`） | API-PRVB2 |
| F6 | 过期 Key | `MONGODB_URI` 直写 `billingapikeys.expiresAt` 为过去时刻 | API-PRVB3 |
| F7 | 他人会话/跨租户 Key | 用户 B 建会话铸 Key（或直写 `ownerId` 错位） | API-PRVB4 |
| F8 | 双活跃会话（同租户） | 两个 fake controller 会话（一个回 error、一个正常） | API-PRV7 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 code/文案**逐字**比对；计数/归因断言以 DB（`MONGODB_URI`）为准；Token 值只允许在 fake 捕获的 `spec` 内出现一次，任何 GraphQL/SSE/`session:status` 回读**不得**含 Token（红线）。

## 4. 用例清单与断言

> 断言口径：错误码/文案/`providerAccessMode` 取值**逐字**比对；spec 映射不变量按提案 §3.1 映射表逐条；「回读零 Token」为安全红线（任一命中即用例失败）。

### 4.1 注入与能力（API-PRV*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PRV1 | 注入成功（黄金路径） | F1 建会话（fake 回 protocol 变体）→ 捕获 `acp:start` 载荷 | `providersSync.enabled=true` 且 `spec` 存在：`version=1`、`gateway.baseUrl == CLOUD_HOST_MODEL_BASE_URL`、`entries[0]` 为 `zag` 组（`name='Agent Gear'`，恒首位）、user 组 `id=providerId`/`name=provider.name`、仅启用模型、global 同名优先（F2 同名对只留 global）、`contextLength` 仅正整数携带、各 entry `api='openai-completions'`、`auth.type='api_key'` 且 `auth.value == token.value`；`modelAccessMode='protocol'`（GraphQL `PROTOCOL`）；`session:status`/SSE 附 `providerAccessMode:'protocol'`；**spec 外任何回读零 Token** |
| API-PRV2 | 能力快照 21 项 | F1 会话 → GraphQL `session.features` | `features` 21 项含 `providers.manage`（fake 声明 `agentCapabilities.providers` 非空 → `supported`）；顺序与 `FEATURE_IDS` 一致 |
| API-PRV3 | 不支持 Agent（file-sync） | F1（fake 回 `providersInjected:false, providerAccessMode:'file-sync'` 变体） | `modelAccessMode='FILE_SYNC'`；无注入应答错误；会话正常可用（消息可发） |
| API-PRV4 | 灰度关闭 | F3 环境/配置下建会话 | `acp:start` 载荷 `providersSync.enabled=false` 或无 `spec`（按 D6 落地形态断言）；`modelAccessMode='FILE_SYNC'`；行为与现状逐字一致 |
| API-PRV5 | Token 铸造失败回退 | 禁用/断开 internal-billing（mock 5xx 或直写致铸造失败）→ 建会话 | 不注入（无 `spec` 或 `enabled:false`）；`modelAccessMode='FILE_SYNC'`；会话创建**成功**（D5：注入失败不影响可用性）；日志含 `providers.sync.fallback`/`TOKEN_MINT_FAILED` 语义（按实现落点核对） |

### 4.2 会话级凭证与计费归因（API-PRVB*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PRVB1 | session Key 调用闭环 | F4 Key → `GET /v1/models` → `POST /v1/chat/completions`（mock 上游） | `/v1/models` 口径 = cloud_host 口径（global 启用 ∪ user 启用、global 同名优先、供应商禁用剔除）；调用成功；`billingapicalls` 新行 `sessionId == 会话 id`（`apiKeyId`/`cloudHostId` 归因不变）；outbox `model_call.completed` payload 含 `sessionId` |
| API-PRVB2 | 会话终态即失效 | F5 → 原 Key 调 `/v1/chat/completions` | `401` + `invalid_api_key`（文案逐字沿用「API Key 无效或已吊销」口径）；`billingapikeys.status='revoked'`（`revokeBySession` 幂等，重复 close 零二次副作用） |
| API-PRVB3 | TTL 过期拒绝 | F6 → 调 `/v1/models` | `401 invalid_api_key`；account/cloud_host Key 的 `expiresAt` 恒 null 现状零回归 |
| API-PRVB4 | 最小权限/归属隔离 | F7 他人 Key 调用；F7 Key 请求 F1 会话不可见模型 | 他人/归属不符 → `401 invalid_api_key`（`isSessionKeyUsable` 归属校验）；跨租户零可见性（spec 装配按工作区上下文，API-PRV1 已断言 entries 范围） |
| API-PRVB5 | 限流沿用 | F4 Key 连发 >60 req/min | `429 rate_limit_exceeded`（与 cloud_host Key 同口径）；401 throttle（per-IP）沿用 |

### 4.3 动态同步与回退（API-PRV6~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PRV6 | 配置变更动态生效 | F1/F2 → GraphQL `toggleModel`（启用/禁用）→ fake 应答 protocol | fake 收定向 `acp:providers:sync`（`requestId`/`sessionId`/`mode:'replace'`/`spec` 全量替换，缺失模型不在 entries、缺失组走 `providers/disable` 语义）；回执后 `modelAccessMode='protocol'`、`session:status` 附 `providerAccessMode`；秒级生效；`availableModels`/模型列表刷新可切换 |
| API-PRV7 | 单会话失败隔离 | F8（一会话 error 变体、一会话正常）→ 触发变更 | 正常会话 `protocol` 生效；失败会话 `providerAccessMode='fallback'` 且**保持上次配置可用**（模型仍可切换对话）；再次变更/恢复时自动收敛（fake 第二次正常 → `protocol`） |
| API-PRV8 | ack 超时 | fake 不应答 `acp:providers:sync` | 15s（± 容差）后 `session:status` 含 `INJECT_TIMEOUT` 错误、`modelAccessMode='FALLBACK'`；迟到应答幂等收敛不覆盖已生效状态（D4/D9 语义） |
| API-PRV9 | refresh 触发同链路 | `POST /internal/model-config/refresh`（`INTERNAL_API_TOKEN`） | 全部活跃会话收到 `acp:providers:sync`（并发 ≤5 观测：fake 收到事件无丢失无重复）；single-flight（连发两次 refresh，每会话仅一次有效下发） |
| API-PRV10 | 决策树回退分支 | fake `providersInjected:false`（`INJECT_REJECTED`）→ 触发同步 | `providerAccessMode='fallback'` + `error.code` 逐字；`Session.modelAccessMode='FALLBACK'`；SSE 推送回退标识 |
| API-PRV11 | 零回归 | 既有套件全量（`acp-websocket.test.ts`、`session-capabilities.test.ts`、`billing-gateway.test.ts`、`billing.test.ts` 等） | 全绿；ACP v1 会话/灰度关闭/不支持 Agent 三条路径行为与现状逐字一致（含 `harness:models` 文件语义、cloud_host/account Key 口径） |

### 4.4 回归（既有套件全量）

`tests/api` 既有全量 + `packages/agent-controller` 单测/集成 + `servers/*` 单测 + `tests/e2e/src/session-capabilities.spec.ts`（21 项断言回填后）—— 全绿为零回归证明。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/`providerAccessMode`/`modelAccessMode` 逐字不匹配、spec 映射不变量破坏（zag 不在首位、出现禁用模型、global 同名未优先、`contextLength` 携带非正整数、`api` 非 `openai-completions`）均判红。
2. **安全红线即失败**：任何 GraphQL / SSE / `session:status` / 日志回读出现 Token 明文（`zag_sk_` 前缀）或上游真实 Key → 立即判红并输出泄露路径（留证）。
3. **超时即失败**：fake 应答/事件超过用例上限未回执 → 失败并输出 fake 收到的事件序列与 `sessions`/`billingapikeys` 文档快照（留证）。
4. **禁止静默跳过**：核心用例（API-PRV1 / API-PRV6 / API-PRVB1 / API-PRVB2）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
5. **假失败甄别**：fake `startDelayMs` 变体复跑时序类用例（API-PRV6/8/9）确认非竞态假绿/假红；E2E 与 API 串行执行（禁并行）；ack 超时断言留 ±2s 容差。
6. **幂等类用例**（API-PRVB2 吊销、API-PRV9 single-flight、API-PRV8 迟到应答）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
7. **失败留证**：输出 fake 事件序列、`sessions`（`modelAccessMode`/`status`）、`billingapikeys`（`scope`/`status`/`expiresAt`）、`billingapicalls`（`sessionId`）快照与 outbox 行。
8. **Token 配对守恒**：API-PRVB2 断言 `providers.token.minted/revoked` 配对（按日志或 DB 口径），不配对判红。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（装配服务/能力矩阵）/ 提案 §3.1 映射表、§5.1 决策树 |
| §4.2 | 实现计划 §3.2（admin-api 凭证面）/ 提案 §3.4、§3.6、§5.4 Token 生命周期 |
| §4.3 | 实现计划 §3.2（controller-api 链路 + 动态同步扇出）/ 提案 §5.3、§3.5 错误码 |
| §4.3（API-PRV8） | 提案 §4.2（15s ack）/ 实现计划 D4 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R2/R3/R6 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261204-feat-acp-providers-gateway.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261204-feat-acp-providers-gateway.md]]（契约 §3 冻结口径、错误码 §3.5、鉴权与多租户 §3.6）
- 关联 PRD：[[../../product/draft/20261204-acp-providers-gateway.md]]（功能点 1~6、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/billing-openai.openapi.yaml`、`contracts/billing-events.asyncapi.yaml`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/controller-api/acp-websocket.test.ts`（fake controller）、`tests/api/src/admin-api/billing-gateway.test.ts`（网关口径）
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
