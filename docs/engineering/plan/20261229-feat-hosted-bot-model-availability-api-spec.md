---
description: 托管 Bot 模型列表与默认模型选型对齐模型网关可用口径（Issue #942）后端 API 集成测试 spec——范围、环境、数据准备、API-BOTM1~12 与 API-GW1~6 用例清单与断言、失败判定与执行纪律；覆盖 botModelCandidates 可调用口径/同名解析/工作区隔离、Bot 保存校验与旧 Bot 编辑、HostedRunner 空目录与四类模型错误透传/状态收敛/历史保留、admin-api cloud_host/session 用户模型作用域隔离与 fail-closed、同名遮蔽不回退、account 零回归、API-BOT3b 夹具修复与真实网关口径验证
type: Permanent
tags: [Bot, 模型网关, API测试, 契约回归]
---

# 托管 Bot 模型列表与默认模型选型对齐模型网关可用口径 - API 集成测试 Spec（spec-hosted-bot-model-availability-api）

**功能名称**：托管 Bot 模型列表、默认模型选型与错误提示对齐模型网关
**关联 PRD**：[[../../product/draft/20261229-hosted-bot-model-availability.md]]（v1.0）
**关联实现计划**：[[20261229-feat-hosted-bot-model-availability.md]]（v1.0）
**关联技术提案**：[[../proposals/20261229-feat-hosted-bot-model-availability.md]]（v1.0）
**关联契约**：`contracts/bot.graphql`、`contracts/billing-openai.openapi.yaml`、`contracts/llm.graphql`、`contracts/fixtures/gateway-model-policy-vectors.json`
**关联 Issue**：[Deliay/z-agent-gear#942](https://github.com/Deliay/z-agent-gear/issues/942)
**Spec 版本**：v1.0
**创建日期**：2026-12-29
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261229-hosted-bot-model-availability`
**主 PR**：[Deliay/z-agent-gear#943](https://github.com/Deliay/z-agent-gear/pull/943)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/70-模型网关/{00-上下文概览,01-聚合与实体}.md`、`F0-常驻Bot/{00-上下文概览,01-聚合与实体}.md`、`01-通用语言-术语表.md`。

> 本 spec 是 [[20261229-feat-hosted-bot-model-availability.md]] §3.4 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/hosted-bot-model-availability.test.ts` 落地 `API-BOTM1~12`（support 收敛于 `hosted-bot-model-availability-support.ts`），在 `tests/api/src/admin-api/billing-openai-model-scope.test.ts` 落地 `API-GW1~6`。
> 契约口径以 `contracts/bot.graphql`、`contracts/billing-openai.openapi.yaml` 与技术提案 §3~§5 为准；**本 spec 不引入契约变更**。
> **复用说明**：复用 `tests/api/src/agent-api/workspace-project-bot-support.ts`（`gql`/`gqlRaw`/`gqlError`/`waitFor`/`getDb`/`oid`/`createFrontUser`/`createTeamWorkspaceFixture`/`addTeamMember`/`createBotMockModelProvider`/`cleanupBotMockModelProvider`/`cleanupBotById`/`startBotModelMock`/`assertExactError` 等）、`tests/api/src/agent-api/workflow-resource-scope-support.ts`、`tests/api/src/admin-api/helpers.ts` 与 `tests/api/src/admin-api/billing-session-key.test.ts` 的 session/cloud_host Key 铸造与 DB 夹具范式；只新增本 spec 需要的最薄 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| Bot 默认模型候选查询（只返回当前工作区可见且网关可调用的胜出模型；空候选/同名解析/排序/跨工作区隔离/鉴权） | `agent-api` GraphQL `botModelCandidates`；MongoDB 夹具 `models`/`providers`/`workspaces`；团队租户 `x-workspace-id` | API-BOTM1、2、3 |
| Bot 保存校验（创建/更新 `defaultModelId` 区分 `model not found` 与 `MODEL_UNAVAILABLE`、零写入、null 允许、只读拦截、旧 Bot 编辑） | `agent-api` GraphQL `createBot`/`updateBot`/`bot`；MongoDB `bots` | API-BOTM4、5 |
| 未指定默认模型运行时自动选型与空目录收敛 | `openBotSession`/`sendSessionMessage`；本地 mock 模型网关请求记录；MongoDB `sessions`/`acpmessages` | API-BOTM6、7 |
| 显式默认模型运行时不可用/未定价分类 | 保存后后台变更模型/供应商/定价/删除；`sendSessionMessage`；DB `sessions`/`acpmessages` | API-BOTM8 |
| 网关模型错误透传四类分类与状态收敛/历史保留 | 本地 mock 模型网关返回 404/400/402/429/500；`sendSessionMessage`；`sessionMessages`/`sessions`；Key 残留检查 | API-BOTM9、10 |
| 跨租户/跨工作区隔离与既有 `API-BOT3b` 夹具回归 | `botModelCandidates`/保存/托管对话；`workspace-project-bot.test.ts` `API-BOT3b`；真实口径 mock 网关 | API-BOTM11、12 |
| 真实 `admin-api` 网关 `/v1/models` 与 `/v1/chat/completions` 对 `cloud_host`/`session` Key 的作用域隔离、同名解析/不回退、fail-closed 与 `account` 零回归 | `admin-api` HTTP `/v1/models`、`/v1/chat/completions`（`ADMIN_API_URL`）；MongoDB `models`/`providers`/`workspaces`/`sessions`/`cloudhosts`/`billingapikeys`；本地测试上游 mock | API-GW1~6 |

### 1.2 不在本 spec 范围

- **纯函数策略向量与单测**：`GatewayModelPolicy` 两端共享向量、`ModelErrorClassifier` 错误形态表、`botModelCatalog`/`botService`/`HostedRunner` 内部依赖注入与锁/审批/超时精确时序由 §5 测试矩阵所列 `servers/*/src/**/*.test.ts` 覆盖；本 spec 只验证真实 API/DB 可观察行为。
- **真实模型生成质量与真实外部模型供应商**：托管对话/错误注入使用本地 mock 模型网关（按 `CLOUD_HOST_MODEL_BASE_URL` 指向本机端口，沿用 `workspace-project-bot.test.ts` / `session-handoff.test.ts` 模式）；admin-api 作用域套件使用本机测试上游 HTTP server 或断言 `billingapicalls` 归因行，不调用真实公网供应商。
- **真实 K8s/云容器/Agent/控制器与 E2E**：不创建真实云容器、不依赖 `HARNESS_ENABLED`；不覆盖前端 UI 布局/截断/草稿交互（由 `agent-web` L2 单测/浏览器测试覆盖，见实现计划 §3.3）。
- **无 gateway 入口（`CLOUD_HOST_MODEL_BASE_URL` 为空）路径与无 ALS `WorkspaceContext` store 边界**：需要修改服务进程 env/脱离请求上下文才能触发，不在共享 `tests/api` 套件内验证；分别由 `HostedRunner` 单测与 `bot-model-catalog.test.ts` 覆盖，API 层通过非法/非本租户 `x-workspace-id` 断言 `workspace not found`、通过未知错误/5xx 断言 `MODEL_UNAVAILABLE` 兜底。
- **401 首次重铸重试的内部时序**：由 `hosted-runner.test.ts` 覆盖；本 spec 断言 401 最终失败时分类为 `MODEL_UNAVAILABLE`（或仅当 mock 支持「首次 401 后成功」时的有限 API 场景，若不支持则显式标注由单测覆盖）。
- **历史脏数据修复**：不验证线上存量 `sessions.workspaceId`/`cloudhosts.resourceWorkspaceId` 缺失数据的回填（仅以夹具模拟缺失 fail-closed）。
- **GraphQL 标量类型层校验**：非法 ObjectId 等导致的 `model not found` 由服务层判定；GraphQL SDL 参数类型错误按既有 GraphQL 校验行为断言「拒绝且零写入」。

### 1.3 零契约漂移声明

本 spec 以实现计划 §3.1 定义的契约为唯一接口口径。实现期如发现字段可空性/错误文案/错误码与契约不一致，**以契约与评审提案为准修订实现与文档**，并在实现计划 §8.1 追加 F 条目与 PR 说明；不得在本 spec 中放宽断言绕过契约，不修改既有 API 用例语义。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 托管对话用例需要本地 mock 模型网关：agent-api 启动期读取 CLOUD_HOST_MODEL_BASE_URL，
# 必须在启动 Aspire/agent-api 之前注入指向可绑定本机端口（如 http://127.0.0.1:19520/v1），
# 并在测试进程传入同值；测试进程内监听同端口提供 /v1/models 与 /v1/chat/completions。
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
CREDENTIAL_ENCRYPTION_KEY=<admin-api provider credential key> \
MONGODB_URI=<mongodb-uri，自签 TLS 需 tlsAllowInvalidCertificates=true> \
CLOUD_HOST_MODEL_BASE_URL=http://127.0.0.1:<mock-port>/v1 \
pnpm --dir tests/api test -- run src/agent-api/hosted-bot-model-availability.test.ts
pnpm --dir tests/api test -- run src/agent-api/workspace-project-bot.test.ts
pnpm --dir tests/api test -- run src/admin-api/billing-openai-model-scope.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 重跑前重启/确认 Aspire 服务、Mongo、Redis 状态；不修改服务进程级环境变量；若 `CLOUD_HOST_MODEL_BASE_URL` 未注入或非本机，所有依赖它的 `API-BOTM*` 用例须显式 `it.skipIf(!LOCAL_MODEL_BASE)` 并在标题标注「(需 CLOUD_HOST_MODEL_BASE_URL)」，不得静默通过或改用真实模型调用。
- 每个用例使用 `createFrontUser()` 独立用户/租户 + 唯一后缀（时间戳/随机串）创建工作区、Bot、provider/model 等；不跨用例共享可变状态；`finally` 清理本用例创建的 `bots`/`acpmessages`/`sessions`/`models`/`providers`/`billingapikeys`/`providers`/`cloudhosts`/workspace 夹具与 mock server（尽量）；禁止 `db.dropDatabase()`、`syncIndexes` 或删除共享集合中非本用例数据。
- **模型网关 mock 控制**：
  - `agent-api` 用例使用 `hosted-bot-model-availability-support.ts` 中的 `startBotModelMock` 扩展（可复用 `workspace-project-bot-support.ts` 的 `BotModelMock` 并扩展）：
    - `GET /v1/models`：返回可创建 provider 的模型清单（如 `mock-bot-model`）；
    - `POST /v1/chat/completions`：支持 `text` 成功流式回复、`404_model_not_found`（HTTP 404 JSON `{error:{type:'invalid_request_error', code:'model_not_found', message:'...'}}`）、`400_model_not_priced`（HTTP 400 JSON `{error:{type:'invalid_request_error', code:'model_not_priced', message:'...'}}`）、`402_insufficient_quota`/`402_account_frozen`/`402_account_not_found`（HTTP 402 JSON）、`429_rate_limit_exceeded`、`500_provider_credential_error`（或 502 `upstream_error`）、`401_once_then_success`（可选，若实现支持首次 401 后成功则覆盖重铸重试）；
    - **真实口径校验能力（必做）**：mock 维护一份「可调用模型名集合」（由用例登记，含定价/供应商启用语义）；对未登记或登记为不可调用的模型，按 `404 model_not_found` / `400 model_not_priced` 返回（或至少断言请求 model 名在可调用集合内），避免无害 mock 掩盖「候选与实际不一致」。用例可显式关闭校验以模拟网关自身异常。
    - 记录请求体（仅用于断言 model 名、tools 存在性等，测试输出不打印完整消息正文/Key/提示词）；每次 turn 前 reset 脚本与请求记录。
  - `admin-api` 用例使用测试进程内本地上游 HTTP server（记录请求并返回 OpenAI 形状响应；上游不可达时仍可通过 `billingapicalls` 行断言模型命中与路由），并由 `CREDENTIAL_ENCRYPTION_KEY` 加密 provider 凭据写入/通过 admin GraphQL 创建。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需（全部 `API-BOTM*`） | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `ADMIN_API_URL` | 必需（全部 `API-GW*`） | admin-api GraphQL/HTTP 基地址（默认 `http://localhost:10003/graphql`，网关路径 `/v1/models`、`/v1/chat/completions` 挂在同源 HTTP） |
| `MONGODB_URI` | 必需（全部用例，含 DB 夹具/断言与索引无关只读断言） | 缺失时相关用例 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」，不静默通过 |
| `CLOUD_HOST_MODEL_BASE_URL` | 必需（`API-BOTM6~12` 托管对话/错误场景；`API-BOTM1~5` 可选） | **须在启动 Aspire/agent-api 前注入**指向可绑定本机端口；测试进程同值监听 mock 网关；未注入或非本机时对相关用例显式 `it.skipIf(!LOCAL_MODEL_BASE)` 并在标题标注 |
| `CREDENTIAL_ENCRYPTION_KEY` | 必需（`API-GW*` 构造 provider 加密凭据） | 与 Aspire 同源；缺失时 `API-GW*` 需显式失败/跳过并在标题标注，不能静默通过 |
| `INTERNAL_API_TOKEN` | 必需（创建测试用户/会话 Key 铸造/团队租户 helper） | 缺失时整套 `assertRequiredEnv` 显式失败；REST 路径按既有 helper 口径 |
| `REDIS_URL` | 可选 | 本 spec 不直接断言 Redis；若会话状态/清理依赖既有 helper 间接需要则按环境提供，缺失时不影响核心 DB/API 断言 |
| 新增服务环境变量 | 无 | 本需求不新增；`BOT_CLOUD_*` 等无关变量不涉及 |

### 2.3 helpers（置于 `hosted-bot-model-availability-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `gql` / `gqlRaw` / `gqlError` / `waitFor` / `getDb` / `oid` / `createFrontUser` / `createTeamWorkspaceFixture` / `addTeamMember`（复用） | GraphQL 请求/错误提取、Mongo 直连、ObjectId、轮询、独立用户/租户/团队工作区与 `x-workspace-id` | 全部 |
| `GET_BOT_MODEL_CANDIDATES` / `CREATE_BOT` / `UPDATE_BOT` / `GET_BOT` / `OPEN_BOT_SESSION` / `SEND_SESSION_MESSAGE` / `GET_SESSION_MESSAGES` / `GET_SESSION`（新增薄封装/复用） | `botModelCandidates` 查询与 Bot/会话操作；统一断言 `errors` 为空再取 `data` | API-BOTM1~12 |
| `seedCallableModel`（新增） | 通过 agent-api GraphQL（`createProvider` → 同步模型）或受控 DB 白名单夹具创建带正确 `tenantId`/`workspaceId`/`scope`/`providerId`/`isEnabled`/`sortOrder`/`pricing` 的 model + provider；支持指定 `scope:'user'|'global'`、`workspaceId`、`providerEnabled`、`pricing`（缺失/不完整/计费完整/非计费有 pricing）、`isEnabled`、`sortOrder`、`createdAt`、`_id`（可指定 tie-break）；返回可清理记录 | API-BOTM1~12 |
| `setModelCallableState` / `setProviderEnabled` / `setModelPricing`（新增，受控 DB 白名单） | 保存 Bot 后变更模型/供应商/定价（禁用、删除、取消 pricing、禁用供应商、改 sortOrder 等）以验证运行时二次校验；用例注释说明模拟后台配置变更 | API-BOTM8、9、11 |
| `createBotModelMock` / `BotModelMockEx`（扩展 `startBotModelMock` 或新薄封装） | 支持错误模式（404/400/402/429/500）、口径校验（登记可调用模型集合/拒绝未登记或未定价模型）、请求记录与 reset；不打印敏感正文 | API-BOTM6~12 |
| `readBot` / `readSession` / `readMessages` / `waitSessionStatus` / `waitForErrorCode` / `waitForIdle`（新增薄封装） | 轮询会话 `idling`、按 `messageId` 或 `type='error'` 读取 `content.text`、历史消息保留检查；失败输出用例 ID、目标字段与当前值 | API-BOTM6~12 |
| `cleanupModelFixtures` / `cleanupBotFixtures`（新增薄封装） | 按记录清理本用例 `bots`/`sessions`/`acpmessages`/`models`/`providers`/`billingapikeys` 等；不删非本用例数据，清理失败不掩盖主断言 | 全部 |
| admin-api 夹具 helper（新增，复用 `tests/api/src/admin-api/helpers.ts` 与 `billing-session-key.test.ts` 模式） | `seedTenantWorkspaces`（全局 + 普通工作区）、`seedScopedUserModelAndProvider`、`seedGlobalModelAndProvider`、`seedCloudHostForScope`、`seedSessionForScope`、`mintSessionKey`/`mintCloudHostKey`/`createAccountKey`、`gatewayFetch(path, key, body?)`、`readBillingApiCalls`（只读） | API-GW1~6 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message` 逐字（或契约允许的包含）并检查 `extensions.code`（若有）与响应/日志无敏感信息（不打印完整 token/Authorization/请求体正文/模型 Key/提示词）；MongoDB 文档、mock 网关请求记录与 `admin-api` `billingapicalls` 行作为事实源；所有异步收敛用 `waitFor`（轮询 150~500ms、超时 20~30s），不用固定短 sleep 作为通过条件。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户 + 团队租户/多工作区 | `createFrontUser()` 每用例独立个人租户；团队场景复用 `createTeamWorkspaceFixture(user.token, username, 'admin')` 得 `{tenantId, globalWorkspaceId, workspaceId}`，可另建普通工作区 `W2`；`addTeamMember` 添加 developer；请求头 `x-workspace-id` 切换当前工作区 | 全部；不跨用例共享 |
| F2 | 可见/不可见模型与供应商（带作用域/定价） | `seedCallableModel`：优先调用 agent-api 既有 provider/model GraphQL（user 供应商/模型自动带当前工作区/租户）；无法经 API 构造的 global/跨租户/特定定价/排序模型使用受控 DB 白名单插入 `providers`/`models`（注释模拟平台/后台配置），字段必须齐全：`models`: `providerId/name/isEnabled/sortOrder/scope/pricing/tenantId/workspaceId/createdAt/updatedAt`；`providers`: `_id/name/type/endpoint/credentialType/encryptedCredential/isEnabled/scope/tenantId/workspaceId`。global 行 `tenantId:null, workspaceId:null`；user 行归属目标租户工作区 | API-BOTM1~5、11；API-GW1~6 |
| F3 | 模型可调用状态变更夹具 | 保存 Bot 后按白名单更新 `models.isEnabled`/`pricing`/`name`、`providers.isEnabled` 或删除 provider/model；每次变更注明模拟后台配置变化并在 finally 清理/恢复 | API-BOTM8、9、11 |
| F4 | 本地模型网关 mock | `CLOUD_HOST_MODEL_BASE_URL` 指向本机端口；启动 `createBotModelMock`；`createBotMockModelProvider` 创建指向 `LOCAL_MODEL_BASE` 的 user 供应商并同步模型（默认启用/可调用）；global 夹具模型可挂该供应商（启用）或独立夹具供应商；用例登记「可调用模型名集合」，mock 对未登记/不可调用模型按真实口径返回错误 | API-BOTM6~12 |
| F5 | 托管 Bot 与会话 | 通过 `createBot` 创建 WORKSPACE HOSTED Bot（可指定 `defaultModelId` 或留空）；`openBotSession` 打开/复用会话；`sendSessionMessage` 触发托管轮次；`GET_SESSION_MESSAGES` 与 DB `acpmessages` 读取错误/助手/通知消息；`sessions` 断言 `status`/`runtimeKind` | API-BOTM4~12 |
| F6 | 团队工作区只读角色 | 团队 `admin` + `developer` 成员；`x-workspace-id: globalWorkspaceId` 下 developer 只读；用于断言只读仍可查询候选/查看旧 Bot、不可保存/不可写 | API-BOTM4、5 |
| F7 | admin-api 租户/工作区/会话/云容器/Key 夹具 | 复用 `tests/api/src/admin-api/helpers.ts` 与 `billing-session-key.test.ts` 的 DB 夹具模式：创建全局工作区与普通工作区（`workspaces`）、用户模型/供应商（带 `tenantId`/`workspaceId`）、global 模型/供应商（`provider.isEnabled` 显式/缺省）、`sessions` 行（`tenantId`/`workspaceId`/`status`/`endedAt`/`userId`）、`cloudhosts` 行（`tenantId`/`resourceWorkspaceId`/`status:'RUNNING'`/`deletedAt:null`/`userId`）、账户与余额、`billingapikeys` 铸造/读取（`apiKeyService` 或既有内部 REST/helper）；缺失字段场景显式将 `workspaceId`/`resourceWorkspaceId`/`tenantId` 置 `null`/缺省以测 fail-closed | API-GW1~6 |
| F8 | 本地上游供应商 mock（admin-api 路由） | `tests/api` 测试进程启动本地 HTTP server（随机端口即可，无需注入服务 env）；作为 provider `endpoint` 写入 DB（凭据用 `CREDENTIAL_ENCRYPTION_KEY` 加密）；返回 OpenAI chat completion/SSE，记录收到的请求（模型名/路径）；用于断言 `/chat/completions` 真正路由到命中的 provider 而非仅返回 200（若请求上游失败，可断言 `billingapicalls` 的 `modelId`/`modelName` 归因行） | API-GW2~5 |

**清理顺序**：先确保本用例托管轮次结束/等待 idle（如失败可取消），reset 并关闭 mock 网关（仅用例级 server 或共用 server 的请求重置，不关闭共享已注入端口的 mock 直到 suite end），再按记录清理 `acpmessages`/`sessions`/`bots`/`billingapikeys`/`models`/`providers`/`cloudhosts`/workspace 夹具与本地 upstream；清理失败输出上下文但不掩盖主断言；禁止清理共享集合中非本用例文档；禁止 `db.dropDatabase()`。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**Bot 默认模型候选列表、保存校验与运行时解析使用同一「网关可调用模型」口径（模型启用 + 供应商存在且启用 + global 定价对象存在且计费定价完整/非计费 + 当前工作区可见 + 同名 global 优先且不可调用不回退）；候选不返回禁用/未定价/禁用供应商/被遮蔽下位模型；保存校验区分不可见与可见不可调用且失败零写入；托管运行时错误按四类稳定分类写入 `AcpMessage(type='error').content.text` 且失败后会话收敛 `idling`、不产生悬挂运行中状态、历史消息保留；admin-api `cloud_host`/`session` 用户模型严格限定租户当前工作区 ∪ 租户全局工作区，作用域缺失 fail-closed，`account` 行为不变；响应/日志不泄露跨租户跨工作区模型存在性、Key、凭据、请求正文或提示词**。

### 4.1 agent-api 候选、保存与运行时（API-BOTM1~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-BOTM1 | `botModelCandidates` 可调用过滤与空候选（仅启用 + 供应商存在/启用 + global 定价口径 + user 不要求定价） | 用户 A 个人租户/工作区；seed 可调用 global（计费完整 pricing）、可调用 global（`isBillable:false` 且有 pricing 对象）、全局未定价（`pricing:null`）、全局定价不完整（计费且三项单价全 0）、禁用供应商下 global、禁用 global、禁用供应商下 user、禁用 user、user 无 pricing 可调用、user 有 pricing 可调用；调用 `botModelCandidates`（未认证再调一次；**另传非法/非本租户的 `x-workspace-id` 请求头断言工作区上下文不可用**，注意缺省请求头会回退个人租户全局工作区，不能用于触发 `workspace not found`；无 ALS `WorkspaceContext` store 边界由 `bot-model-catalog.test.ts` 单测覆盖）；再建独立无任何模型的新用户调用 `botModelCandidates` | 认证调用无 `errors`；返回 id 集合精确等于 4 个可调用模型（global 计费完整、非计费有 pricing、两个启用且供应商启用的 user），**不含**未定价/定价不完整/禁用供应商/禁用模型；非计费缺 pricing 模型另建夹具断言不出现；`user` 模型缺 pricing 仍出现；返回顺序符合 `global` 优先 → `sortOrder` 升序 → `createdAt` 升序 → `_id` 升序（通过构造不同 sortOrder/createdAt/同刻 `_id` 断言）；未认证返回 `Not authenticated`；非法/非本租户 `x-workspace-id` 返回 `workspace not found`；独立无模型用户返回空数组 `[]`（无错误）；响应不含敏感凭据/endpoint 字段；`pricing` 字段按 credits 展示值（不放大 100 倍）、`provider` 摘要存在且不触发逐模型额外查询（如可通过查询计数/日志观察，主断言由单测覆盖） |
| API-BOTM2 | 同名解析 global 优先且不可调用不回退；禁用 global 不遮蔽 user；同名 user 排序首条不可用不回退 | 用户 A 工作区：① 启用 global `shared-x`（供应商禁用/未定价/定价不完整各造一组）+ 同名可调用 user `shared-x`；② 启用 global `free-x`（非计费有 pricing）+ 同名 user `free-x`；③ 禁用 global `off-x` + 同名可调用 user `off-x`；④ 两个同名 user `multi-y`（不同供应商，`sortOrder` 较小者供应商禁用，另一启用）；⑤ 两个同名 user `multi-z`（均启用，`sortOrder`/`createdAt` 确定首条）；调用 `botModelCandidates` | ① `shared-x` **整体不出现**（不回退列出同名 user）；② 只出现一个 `free-x`，且 `scope==='global'`、`id` 为 global id；③ 出现一个 `off-x`，且 `id` 为 user id（禁用 global 不参与解析）；④ `multi-y` 整体不出现（首条胜出但不可用，不回退第二条）；⑤ 只出现排序第一条 user；所有名称在结果中唯一（无重复名） |
| API-BOTM3 | 跨工作区/跨租户可见性与租户全局工作区共享 | 用户 A 团队租户 `admin`，存在全局工作区 `G` 与普通工作区 `W1`、`W2`：在 `G` 建可调用 user 模型 `g-model`，在 `W1` 建 `w1-model`，在 `W2` 建 `w2-model`；用户 B 独立租户建 `b-model`；调用 `botModelCandidates` 分别以 `x-workspace-id: W1`、`W2`、`G`（管理员/developer 均可查）；并验证平台 global 模型在所有工作区可见 | W1 候选含 `g-model`（租户全局工作区共享）、`w1-model` 与 global 模型，**不含** `w2-model`、`b-model`；W2 含 `g-model`/`w2-model`/global，不含 `w1-model`/`b-model`；G 候选含 `g-model`（自身工作区 user）与 global，不含 W1/W2 的 user 模型（全局工作区仅可见自身，不聚合普通工作区）；B 候选不含 A 的任意模型/同名不串用；`botModelCandidates` 仅需登录+工作区上下文，全局工作区 developer 可正常查询 |
| API-BOTM4 | `createBot`/`updateBot` 保存校验成功/失败与零写入（区分 `model not found` 与 `MODEL_UNAVAILABLE`） | 用户 A 建一个可调用模型 `ok`、禁用模型 `disabled`、禁用供应商模型 `bad-provider`、未定价 global `unpriced-global`、定价不完整 global `incomplete-global`、同名被遮蔽下位 user `shadowed`（存在启用未定价 global 同名）、其他工作区/其他租户模型 id、不存在 ObjectId、非法字符串 id；先快照 `bots`/`workspacebotmemories` 计数；依次 `createBot` 传上述 `defaultModelId`；再创建成功 Bot 后 `updateBot` 传非法/不可用/不存在 id；另测 `createBot`/`updateBot` 传 `defaultModelId:null`；再让全局工作区 developer 调 `createBot`/`updateBot`（带只读拦截） | 有效 `ok` 创建成功且 `defaultModelId===ok.id`；`null` 创建/更新成功且落库 `null`；不存在/非法字符串/跨工作区/跨租户/被删除模型（不可见）→ `errors[0].message==='model not found'` 且响应不含存在性/其他工作区信息；禁用模型/禁用供应商/global 未定价/定价不完整/同名被遮蔽下位模型 → `errors[0].message==='MODEL_UNAVAILABLE'` 且 `extensions.code==='MODEL_UNAVAILABLE'`；所有失败调用后 `bots`/记忆文档数量与目标 Bot 原 `defaultModelId` 完全不变（零写入）；全局工作区 developer 写操作返回 `global workspace is read-only` 且零写入；认证缺失 `Not authenticated` |
| API-BOTM5 | 旧 Bot 不可用默认模型的读取与编辑归一提交 | 用户 A 先用有效模型 `old` 创建 Bot（`defaultModelId=old.id`）；通过白名单将 `old` 置禁用/取消定价/禁用供应商（分别可造多 Bot 或用例内切换）；查询 `bot(id)` 仍返回原 `defaultModelId=old.id`（不自动改写/不迁移）；分别调用 `updateBot` 显式传 `defaultModelId:old.id`（应拒）、传 `defaultModelId:null`（应成功）、传新可调用模型 id（应成功）、不传 `defaultModelId` 仅改 name（保持原值不变）；模拟前端归一语义：取候选列表确认 old.id 不在候选，按表单逻辑提交 `defaultModelId:null` | 查询旧 Bot 无 errors 且原 `defaultModelId` 保留；显式传旧不可用 id → `MODEL_UNAVAILABLE`（`extensions.code`）且 Bot 不变；`null` 更新成功落库 `null`；新可调用模型更新成功；只改 name 时 `defaultModelId` 保持旧值（服务端不隐式改写）；提交 `null` 后可正常发起托管对话自动选型；`botModelCandidates` 不含 `old.id`；开发者/只读用户编辑仍被只读拦截 |
| API-BOTM6 | 未指定默认模型运行时自动选型 = 候选第一项（跳过不可调用 global，优先可调用 global） | 用户 A + mock 网关（登记可调用模型集合）；seed：未定价 global `g-unpriced`（`sortOrder:0`）、禁用供应商 global `g-badprov`（`sortOrder:1`）、可调用 user `u-callable`（`sortOrder:0`）、可调用 global `g-callable`（`sortOrder:5`，计费完整 pricing），并挂生效的启用供应商（global 模型挂启用供应商）；创建 `defaultModelId:null` 的 WORKSPACE HOSTED Bot；`botModelCandidates` 记录第一项；open 会话并 `sendSessionMessage`；等待 mock 捕获请求与会话空闲；再建一个只有可调用 user 的独立用户/Bot 重复一次（确认无 global 时选 user 第一项） | 候选第一项为 `g-callable`（global 优先且未定价/禁用供应商被剔除）；mock 捕获 `requests[0].model === 'g-callable'`；会话最终 `status==='idling'` 且助手文本回复存在；仅有 user 时自动选候选第一项且 mock 收到对应 name；模型请求不落到任何不可调用 global（`requests` 全部在登记可调用集合内） |
| API-BOTM7 | 未指定默认模型且无任何可调用模型 → `MODEL_UNAVAILABLE`、不请求网关、收敛 `idling`、历史保留 | 用户 A 创建 `defaultModelId:null` 的 WORKSPACE HOSTED Bot；当前工作区无任何模型（或仅有未定价 global/禁用供应商模型/禁用模型）；置 mock 网关为正常可记录模式；open 会话并 `sendSessionMessage('hi')`；等待会话空闲；再 `sendSessionMessage('again')` 或追加/查询消息历史（如无模型仍应失败且收敛）；mock 请求记录检查 | 会话消息存在 `type='error'` 且 `content.text==='MODEL_UNAVAILABLE'`（`GET_SESSION_MESSAGES`/DB 双断言）；`sessions.status==='idling'`（无 `running` 残留）；mock `requests.length===0`（未发出模型调用请求）；Bot 文档 `defaultModelId===null`（未落库自动值）；用户输入消息/历史消息仍存在可读；重复发送后仍收敛 `idling` 且未产生悬挂运行中；再次验证仅有未调用模型的会话列表无异常 |
| API-BOTM8 | 保存后后台变更导致显式默认模型不可用/未定价的运行时分类 | 用户 A + mock 网关；分别创建多个 Bot（`defaultModelId` 指向各自可调用模型）并逐场景修改后台状态：① 将模型禁用 → 调 `sendSessionMessage`；② 将模型删除（或改不可见/供应商删除）→ 调；③ 将模型所属供应商 `isEnabled:false` → 调；④ 将 global 模型 `pricing` 置 `null` / 改为计费全 0 → 调；⑤ 将模型改为同名场景被启用不可调用 global 遮蔽（或删除 global provider）→ 调；⑥ 将 global 模型改为 `isBillable:false` 且有 pricing 对象 → 调应成功；⑦ 恢复可调用状态后再发消息 | ①②③⑤（不存在/不可见/禁用/供应商不可用/被遮蔽）错误 `content.text==='MODEL_NOT_FOUND'`；④（global 未定价/定价不完整）错误 `content.text==='MODEL_NOT_PRICED'`；⑥成功收到助手回复；所有失败路径 `sessions.status==='idling'`、无悬挂 `running`、历史消息/早期成功回复保留、mock 在解析失败场景未收到请求；⑦ 恢复后可继续正常对话；`hosted.turn.model_error` 日志字段含对应 code/httpStatus/gatewayCode（若可从日志观察或由单测断言，API 层以消息分类+收敛为主） |
| API-BOTM9 | 网关 404 `model_not_found`、400 `model_not_priced`、402、429/5xx 错误的会话透传与收敛 | 用户 A + mock 网关；创建 `defaultModelId:null`（候选第一项）/显式可调用模型 Bot 并打开会话；依次设置 mock 模式并发消息（每条消息前确保会话空闲）：① `404` + `{error:{code:'model_not_found'}}`；② `400` + `{error:{code:'model_not_priced'}}`；③ `402` + `{error:{code:'insufficient_quota'}}`（及可另测 `account_frozen`/`account_not_found`）；④ `429 rate_limit_exceeded`；⑤ `500 provider_credential_error`（或 502 `upstream_error`）；⑥ 未知/其他非模型错误（如 400 `invalid_request` 或 500 `server_error`）；每次失败等待会话 idle 后读取 `sessionMessages` 与 DB `acpmessages`/`sessions`；全部失败后再置 `text` 成功模式发一条消息 | ① 错误消息 `content.text==='MODEL_NOT_FOUND'`；② `'MODEL_NOT_PRICED'`；③ `'INSUFFICIENT_BALANCE'`（沿用既有 402 分类）；④⑤⑥ 均为 `'MODEL_UNAVAILABLE'`；**DB `acpmessages` 中错误消息 `content` 为对象 `{ text: <code> }`（与 HostedRunner 真实写入及前端 `MessageItem` 提取形状一致），GraphQL/SSE 透传不改写该对象**；每次失败后 `sessions.status==='idling'`、无 `running`、错误消息仅一条对应本轮 `hosted:error:{turnId}` 样式、历史消息（用户输入与既往助手/错误）保留且可查询；失败后 401/402 不计费异常；最后一次成功回复文本存在且会话 idle；同时断言错误消息内容保持稳定分类原文（供前端映射），响应/消息不含上游地址/凭据/堆栈（可断言 mock 错误 message 中的内部细节不被写入会话消息，或按实现分类只写 code） |
| API-BOTM10 | 托管错误轮次后继续对话、Key 无残留、状态机无悬挂（回归） | 用户 A + mock 网关；打开会话；先触发一次 404 `model_not_found` 失败轮次并等 idle；断言 DB `acpmessages` 有错误消息、`sessions.status==='idling'`；调用 `GET_SESSION`/`GET_SESSIONS` 确认会话未结束/未悬挂；检查本用例会话关联 `billingapikeys`（按 `sessionId` 或 `billingapicalls`）无残留 active Key（如能通过 DB 字段/既有 helper 断言）；再切换 mock 成功模式发消息；随后触发取消（`cancelGeneration`，若既有 API 可用）断言既有「已停止生成」notice 仍为 notice 而非 error 分类（或与既有测试一致）；finally 清理 | 错误后仍可成功继续对话（助手回复追加，历史保留）；会话始终 idle/非 running 状态；失败/成功轮次后无活跃模型 Key 残留（按既有 Key 生命周期断言）；取消消息仍为既有 notice 文案而非 `MODEL_*`；数据库无重复/悬挂 error 消息 |
| API-BOTM11 | 跨租户/跨工作区同名用户模型的候选、保存与托管调用隔离 | 团队租户 A（全局工作区 G、普通工作区 W1/W2）与独立租户 B；在 W1 建 user 模型 `same-model`（provider P1 指向 mock 网关，模型名/供应商各自可区分），在 W2 建同名 `same-model`（provider P2），在租户 B 建同名 `same-model`（provider P3）；分别在 W1、W2 创建 Bot 并 open/send 消息（`defaultModelId` 留空或显式指向各自模型的 id）；并尝试在 W1 用 W2 模型 id/B 模型 id 创建 Bot；检查候选与 mock 请求所带模型名及对应 provider/模型 id 归因（mock 请求仅看到同名 name；通过 Bot candidate id、`updateBot` 校验与模型 id 记录断言工作区归属；若需区分实际 provider，可由模型名携带工作区前缀如 `same-w1` 更直接，另保留同名跨工作区测试仅验证可见/不可见与显式 id 隔离） | W1 候选仅含 W1 的 `same-model` id，不含 W2/B 的同名 id；W2 同理；租户 B 同理；跨工作区/跨租户 id 保存返回 `model not found` 且零写入；W1/W2 Bot 未指定默认模型时仅从各自可见候选选型（请求 model name 属于当前工作区可见集合，不应出现他工作区独有名称；若按同名则通过绑定 id 选择断言），租户 B 不受影响 |
| API-BOTM12 | 既有 `API-BOT3b` 夹具修复与真实口径 mock 回归（防假绿） | 修改 `workspace-project-bot.test.ts` 的 `API-BOT3b`：两个手工插入 global 模型补完整计费 `pricing`（如 `inputPerMillion:100,cachedInputPerMillion:0,outputPerMillion:100,isBillable:true`）并断言 provider 启用；保持 user 模型 sortOrder 更小、global sortOrder 5/50 夹具；运行 `API-BOT3b`；另在 `API-BOTM` 套件用真实口径 mock（登记可调用模型集合）重复「global 未定价低 sortOrder 不选、可调用 global 被选中并回复」场景，并故意登记未定价模型验证 mock 会拒绝（自检 mock 非无害） | `API-BOT3b` 通过：Bot 创建 `defaultModelId===null`、托管对话 mock 捕获 `requests[0].model===lowName` 且成功回复、清理断言全通过（无未定价 global 被错误选中）；真实口径 mock 自检：未登记/未定价全局模型请求返回 404/400 而非假成功；候选/选型/实际请求模型名一致且属于可调用集合 |

### 4.2 admin-api 真实网关作用域与同名解析（API-GW1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GW1 | `session` Key `/v1/models` 租户/工作区作用域隔离与租户全局工作区共享 | 租户 T 有全局工作区 G 与普通工作区 W1、W2；seed global 可调用模型 `gw-global`（启用供应商/计费完整 pricing）；在 G 建 user 可调用模型 `gw-g`，W1 建 `gw-w1`，W2 建 `gw-w2`（各自 provider 启用）；租户 U 建同名 user 模型 `gw-w1`（不同 provider）与 `gw-u`；创建 W1 的活跃会话并铸造 `session` Key（绑定 tenant T/W1）；分别以 W1、W2 会话 session Key 调 `GET /v1/models`；再建缺失 `workspaceId`/`tenantId` 的 session 行（模拟历史脏数据）铸造/插入对应 Key 调 `/v1/models` | W1 Key 列表含 `gw-global`、`gw-g`、`gw-w1`，**不含** `gw-w2`、`gw-u`；W2 Key 含 `gw-global`、`gw-g`、`gw-w2`，不含 `gw-w1`/`gw-u`；同名 global 优先不重复；缺失作用域的 session Key 列表只剩 global 可调用模型（`gw-global`；不含任何 user 模型，包括同名 `gw-w1`）；响应结构仍 `{object:'list', data:[{id,object,owned_by,created,context_length?}]}`，`owned_by` global=`Agent Gear`、user=供应商名；401 行为（session 终态/归属不符）由既有 API-PRVB 套件回归保持 |
| API-GW2 | `cloud_host` Key 用 `CloudHost.tenantId + resourceWorkspaceId` 推导作用域，与 session 同口径 | 租户 T 工作区 W1（或全局工作区）+ 租户 global 工作区 G；seed global 可调用 + G/W1/W2 user 模型（同 API-GW1），建 `cloudhosts` 行 `status:'RUNNING'`、`deletedAt:null`、`tenantId:'T'`、`resourceWorkspaceId: W1`（对应账户有余额）、铸造 `cloud_host` Key；调 `GET /v1/models`；另建 `resourceWorkspaceId:null`/`tenantId:null` 的 RUNNING CloudHost 及 Key 调 `/v1/models`（**铸造说明**：`internal-billing.ts` 铸造 `cloud_host` Key 时校验 `isCloudHostOwnedBy`；当 `host.tenantId` 为 `null` 时须使用 `ownerType='front_user'` 且 `ownerId=host.userId` 匹配，或使用 `ownerType='admin_user'` 管理豁免，否则铸造会返回 404 `CLOUD_HOST_NOT_FOUND`）；必要时再建 W2 CloudHost 验隔离 | W1 CloudHost Key 列表含 global + G + W1 user 模型，不含 W2/user 其他租户；缺失 `resourceWorkspaceId`/`tenantId` 的 Key 列表仅含 global 可调用模型（fail-closed）；`account` Key 同环境列表仅含计费定价完整 global 模型（不含 `gw-g`/`gw-w*` 等 user 模型，非计费 global 也不列），与 API-GW3/6 联动断言；非 RUNNING CloudHost 的 401 回归保持 |
| API-GW3 | `/v1/chat/completions` 命中作用域内用户模型与同名 global 优先；跨工作区同名不串用 | 同 API-GW2 夹具；用 W1 的 session/cloud_host Key 发送 model=`gw-w1`（仅 W1 可见 user）、model=`gw-w2`（W2 可见，W1 不可见）、model=`gw-g`（租户全局共享 user）、model=`gw-global`（global）并转发到本地上游 mock；另在 W1/W2 各建同名 user 模型 `gw-same`（指向不同上游/记录不同 provider），分别用 W1、W2 Key 调 `gw-same`；用 account Key 调 `gw-w1`/`gw-same` | W1 Key 调 `gw-w1`、`gw-g`、`gw-global` 均成功（200 或上游可达范围内非模型错误），`billingapicalls` 归因对应 modelId/provider；调 `gw-w2`（不可见）→ `404` `{error:{code:'model_not_found'}}`；W1 与 W2 Key 调同名 `gw-same` 分别命中各自工作区模型（通过 `billingapicalls.modelId` 或上游下游请求/供应商区分断言），互不串用；account Key 调 user 模型 → 404 `model_not_found`；错误响应不泄露其他工作区模型存在性/供应商地址/凭据 |
| API-GW4 | 同名解析不可调用 global 遮蔽 user 不回退；禁用 global 不遮蔽 user；同名 user 排序首条不可用不回退 | 对 `session`/`cloud_host` Key（至少覆盖一种，两者同口径都走同 helper 断言一份，另一份选中验证）：① 启用 global `gw-shadow` 但禁用其供应商（或取消 pricing/定价不完整），同时在作用域内建同名可调用 user `gw-shadow`（启用供应商/无定价）→ `/v1/models` 与 `/v1/chat/completions`；② 启用 global `gw-free-shadow` 计费不完整（全 0），同名可调用 user `gw-free-shadow` → 同上；③ 禁用 global `gw-off`（`isEnabled:false`）+ 同名可调用 user `gw-off` → 列表与调用；④ 两个同名 user `gw-multi`（不同 provider）：首条（sortOrder 小）供应商禁用/不存在，第二条可调用 → 列表与调用；⑤ 两个同名 user 均启用，检查 `_id`/排序 tie-break 取首条 | ① 列表不含 `gw-shadow`；调用返回 `404 model_not_found`（供应商不可用）或 `400 model_not_priced`（未定价/定价不完整 global）且**不命中 user**（无 billingapicall 记到 user modelId）；② 返回 `400 model_not_priced` 且不命中 user；③ 列表含 user 的 `gw-off`，调用成功命中 user 模型；④ `gw-multi` 列表不含（胜出者不可用整体不可用），调用 404 `model_not_found` 不回退第二 user；⑤ 列表列出且调用命中排序首条 user（`billingapicalls.modelId` 为预期 id）；所有列表/调用的 `owned_by`/错误 shape 符合契约 |
| API-GW5 | global 可调用判定细节与 `provider.isEnabled` 缺省口径统一（`!== false`） | 造 global 模型场景：计费有 pricing 完整→可调用；`isBillable:false` 且 pricing 对象存在（三项单价 0）→可调用；`isBillable:false` 且 `pricing:null`→不可调用（列表不列、调用 400 `model_not_priced`）；`isBillable:true` 三项全 0→不可调用/400；供应商 `isEnabled:false`→列表不列、调用 404 `model_not_found`；供应商 `isEnabled` 字段缺失（DB 插入省略该字段或 `undefined`）→按启用（`!== false`）可列/可调用；用户模型无 pricing 且供应商 `isEnabled` 缺省→可列/可调用；分别测 `/v1/models` 与 `/v1/chat/completions` | 列表与调用结果一一对应，不出现「列表有但调用失败」或反之（除计费/余额 402 外）；非计费有 pricing 对象可调用；缺 pricing/计费全 0 在调用报 400 `model_not_priced`（不是 404）；禁用供应商调用报 404 `model_not_found`（不是 400）；缺省 `isEnabled` 按启用处理（两端一致） |
| API-GW6 | `account` Key 与计费/401/限流零回归（回归收口） | 使用既有 `account` Key（账户充值）调用 `/v1/models` 与 `/v1/chat/completions`：验证列表仅含 `isBillable && pricing 完整` 的 global 模型（不含 user 模型、不含非计费/未定价/定价不完整/禁用供应商）；调用计费 global 成功产生计量/outbox（或 `billingapicalls` 行归因）；调用未定价/定价不完整 global 返回 400 `model_not_priced`；停用/删除 session 或 CloudHost 非 RUNNING 的 Key 返回 401 `invalid_api_key`（回归既有 API-PRVB/T-BK5 语义）；连发超过限流阈值返回 429（可复用既有单测/API 回归，不在本用例阻塞长耗时） | `account` 列表与调用、错误码/结构、计费/outbox 归因与变更前一致（既有 `billing-gateway.test.ts` / `billing-session-key.test.ts` 回归全通过）；401 语义未弱化；429 行为不变；无不必要的真实等待 |

## 5. 失败判定与执行纪律

1. **失败判定**：
   - GraphQL 返回非空 `errors` 但用例期望成功，或期望错误但无 `errors`/错误文案或 `extensions.code` 不匹配 → 失败（附用例 ID、期望/实际 message/code、是否发生 DB 写入）。
   - API/网关 HTTP 状态码或 `error.code` 与断言不符、响应结构缺字段/多泄敏感字段（如 provider 地址、凭据、跨工作区模型 id）→ 失败。
   - 会话最终未收敛 `idling`（超时仍 `running`/残留状态）、错误消息 `content.text` 非契约四类、或 mock 网关收到本不应发出的模型请求（解析失败/空目录场景）→ 失败。
   - DB 夹具断言（`bots`/`sessions`/`acpmessages`/`models`/`providers`/`billingapikeys`/`billingapicalls`）与 API 返回值不一致或失败路径发生写入 → 失败。
   - 管理员/只读边界、跨租户/跨工作区隔离被绕过（可见/可保存/可调用他工作区模型或列表暴露他工作区模型）→ 失败。
   - 测试因依赖未就绪被静默跳过且标题未按 §2.2 标注或本应必需的环境变量未注入 → 视为失败（不允许用 skip 掩盖核心场景；`CLOUD_HOST_MODEL_BASE_URL` 缺失时相关用例必须显式标注并记录为环境未满足，CI/验收需补齐环境后复跑）。
2. **执行纪律**：
   - 仅使用 Aspire 编排服务；禁止直接 docker 命令；不修改运行中服务进程 env（mock 网关地址须在启动服务前注入）。
   - `tests/api` 串行执行，禁止与 `tests/e2e` 并行同一套服务；重跑前重启/确认 Aspire 实例避免共享状态污染。
   - 每用例 `finally` 清理本用例夹具/Key/mock 状态；不删/不改非本用例共享数据；DB 直写仅限实现计划 §3.4/本 spec §3 白名单（模型/供应商/Session/CloudHost/WorkSpace/Key 夹具模拟配置与脏数据），并在代码注释注明模拟语义。
   - Mock 网关必须支持并实际执行「真实可调用口径校验」自检（API-BOTM12），禁止使用永远成功的 mock 掩盖候选/调用不一致。
   - 测试输出只打印非敏感摘要（用例 ID、状态码、错误 code/摘要、ObjectId），不打印 token/Authorization/请求正文/模型 Key/提示词/记忆正文。
3. **完成标准**：`API-BOTM1~12`、`API-GW1~6` 全部通过；`tests/api/src/agent-api/workspace-project-bot.test.ts`（含修复后的 `API-BOT3b`）与受影响既有套件回归通过；后端单测与前端 L1/L2 通过（见实现计划 §5/§9）；无契约漂移；领域模型/文档与代码一致。
