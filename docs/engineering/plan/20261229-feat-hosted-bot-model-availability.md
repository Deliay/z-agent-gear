---
description: 托管 Bot 模型列表与默认模型选型对齐模型网关可用口径（Issue #942）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 可执行任务：contracts/bot.graphql 新增 botModelCandidates 与错误白名单、billing-openai.openapi.yaml 作用域与同名解析语义；agent-api GatewayModelPolicy 与 BotModelCatalogService、BotService 保存校验、HostedRunner 模型错误分类透传、llm-api 结构化错误保留、botDistill 白名单衔接；admin-api 只读镜像补读 sessions.workspaceId/cloudhosts.resourceWorkspaceId、billingKeyAuth 作用域附加、GatewayModelScopeResolver 与 billing-openai /v1/models 及 /chat/completions 统一口径；agent-web Bot 表单切换 botModelCandidates、旧默认模型不可用提示与归一提交、会话错误消息中文映射；零集合/字段/索引/迁移/缓存/环境变量变更；TDD/DDD 落点、测试矩阵、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [Bot, 模型网关, 实现方案]
---

# 托管 Bot 模型列表与默认模型选型对齐模型网关可用口径 - 实现方案

**功能名称**：托管 Bot 模型列表、默认模型选型与错误提示对齐模型网关
**关联提案**：[[../proposals/20261229-feat-hosted-bot-model-availability.md]]（技术提案 v1.0）
**关联 PRD**：[[../../product/draft/20261229-hosted-bot-model-availability.md]]（PRD v1.0）
**关联 Issue**：[Deliay/z-agent-gear#942](https://github.com/Deliay/z-agent-gear/issues/942)
**计划版本**：v1.0
**创建日期**：2026-12-29
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261229-hosted-bot-model-availability`
**主 PR**：[Deliay/z-agent-gear#943](https://github.com/Deliay/z-agent-gear/pull/943)（base: `main`；本实现方案、独立 API spec 与领域模型编号整理随本 PR 追加提交）
**领域模型影响**：上游提案已在本分支同步 `docs/knowledges/domain/70-模型网关/{00-上下文概览,01-聚合与实体}.md`、`F0-常驻Bot/{00-上下文概览,01-聚合与实体}.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划不新增领域事实、聚合、状态机或权限口径；仅按上游审核待确认事项在计划期整理 `F0-常驻Bot/00-上下文概览.md` 核心不变量编号（新增的第 18/19 条与原 IM 条重复，已将后者顺延为 20~31，文字无改动）。实现期如发现代码事实与领域模型不一致，按 `common-rules.md` 以代码为准回写并在此登记。

> 本计划是已评审 PRD v1.0 与 [[../proposals/20261229-feat-hosted-bot-model-availability.md]]（技术提案 v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、状态机、权限口径以提案 §2~§6 为准并引用其路径）。本计划只输出：目标与范围、实现顺序与依赖、子项目任务与精确文件改动、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261229-feat-hosted-bot-model-availability-api-spec.md]]（本计划 §5 引用；实现完成后落地于 `tests/api/src/agent-api/hosted-bot-model-availability.test.ts` 与 `tests/api/src/admin-api/billing-openai-model-scope.test.ts`）。

## 1. 目标与范围

### 1.1 目标

按技术提案 v1.0（G1~G5）拆解为可执行任务，落地以下五组改动：

1. **契约先行（contract）**：`contracts/bot.graphql` 新增 `Query.botModelCandidates: [Model!]!`，更新 `defaultModelId` 保存校验与会话错误分类说明，白名单补 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED`；`contracts/billing-openai.openapi.yaml` 补充 `cloud_host`/`session` 作用域、同名解析不回退、可调用判定与 `account` 零变化说明；`contracts/llm.graphql` 仅同步注释；`contracts/fixtures/gateway-model-policy-vectors.json` 作为 agent-api / admin-api 同口径策略共享测试向量；`agent-api` GraphQL schema 镜像与双写守卫测试；`agent-web` codegen 产物重生成。
2. **agent-api 单一「网关可调用模型」目录（backend）**：新增纯函数 `GatewayModelPolicy` 与 `BotModelCatalogService`，在既有 `WorkspaceContext` 与工作区可见集上实时计算可调用目录；`botModelCandidates` 查询、`BotService` 创建/更新绑定校验、`resolveBotModel` 运行时解析统一复用；保存校验区分 `model not found` 与 `MODEL_UNAVAILABLE`；空目录运行时返回 `MODEL_UNAVAILABLE`；同名解析 global 优先且不可调用不回退。
3. **admin-api 网关口径收敛与用户模型作用域隔离（backend）**：`billingKeyAuth` 随既有 Session/CloudHost 查询附带 `tenantId + workspaceId` 作用域；新增 `GatewayModelScopeResolver` 求租户全局工作区与可见工作区集合，缺失 fail-closed；`/v1/models` 与 `/chat/completions` 共用 `GatewayModelPolicy` 与作用域过滤；供应商启用判定收敛 `exists && isEnabled !== false`；`account` 分支零变化；只读镜像 `Session.workspaceId` 与 `CloudHost.resourceWorkspaceId` 仅补字段映射。
4. **托管模型错误分类透传与前端可读化（backend + frontend）**：`HostedRunner` 按结构化 `status` + `error.code`（`ModelErrorClassifier`）写入 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE`，保留取消 notice、401 重铸重试一次、失败后 `idling` 收敛；`agent-web` Bot 表单改用 `botModelCandidates`，旧默认模型不可用提示与归一提交，会话错误消息四类简体中文映射（只作用于展示层）。
5. **验证与交付（qa/infra）**：独立 API 集成测试 spec 与 `tests/api` 新套件；既有 `API-BOT3b` 夹具补齐 `pricing` 与供应商启用；`admin-api` 既有 cloud_host/session 用户模型夹具补齐作用域并新增 fail-closed/跨工作区用例；补齐两端共享策略向量单测、前端 L1/L2 测试；上线单（无迁移、无新增环境变量）、监控告警与验收 checklist。

### 1.2 在范围

- **contract**：`contracts/bot.graphql`、`contracts/billing-openai.openapi.yaml`、`contracts/llm.graphql`（仅注释）、`contracts/fixtures/gateway-model-policy-vectors.json`（新增）；`servers/agent-api/src/graphql/schemas/bot.ts` 及双写测试；`apps/agent-web/src/graphql/generated/*` 经 `graphql:codegen` 重生成。
- **backend（agent-api）**：`services/bot/gateway-model-policy.ts`（新增纯策略）、`services/bot/bot-model-catalog.ts`（新增目录服务）、`services/bot/model-error-classifier.ts`（新增错误分类）、`services/bot/bot-model-resolver.ts`、`services/bot/bot-errors.ts`、`services/bot/bot-service.ts`、`services/bot/hosted-runner.ts`、`services/bot/bot-distill-service.ts`、`services/llm-api.ts`、`services/model.ts`（导出共享 `mapModel` 投影，`findAll/findByProviderId` 语义不变）、`graphql/resolvers/model.ts`（`Model.provider` 优先消费预装配摘要，避免候选 N+1）、`graphql/schemas/bot.ts`、`graphql/resolvers/bot.ts`、`models/bot.ts`（仅注释）及对应单测。
- **backend（admin-api）**：`services/gateway-model-policy.ts`（新增同口径纯策略）、`services/gateway-model-scope.ts`（新增 `GatewayModelScopeResolver`）、`middleware/billing-key-auth.ts`、`models/session.ts`、`models/cloud-host.ts`、`routes/billing-openai.ts`、`services/model.ts`（仅审计/注释，如需要）、对应单测与路由测试。
- **frontend（agent-web）**：`graphql/bot.ts`、`pages/BotFormPage.tsx`、`components/bot/BotForm.tsx`、`lib/bot-error-messages.ts`、新增 `lib/session-model-error-messages.ts`、`components/session/MessageItem.tsx` 及 L1/L2 测试。
- **qa**：`tests/api/src/agent-api/hosted-bot-model-availability.test.ts` 与 support（新增）、`tests/api/src/agent-api/workspace-project-bot.test.ts`（`API-BOT3b` 夹具修正）、`tests/api/src/agent-api/workspace-project-bot-support.ts`（mock 网关能力扩展）、`tests/api/src/admin-api/billing-openai-model-scope.test.ts`（新增）与受影响夹具文件。
- **docs**：本实现方案、独立 API spec；领域模型上表 7 份文档已随提案更新，本计划仅整理 `F0-常驻Bot/00-上下文概览.md` 编号。

### 1.3 不在范围

- **模型管理/供应商管理/定价/计费规则**：`agent-api` `models` / `modelsByProvider` 查询、`modelService.findAll/findByProviderId`、`ModelProvision` 下发、`providers/*` 注入、`admin-api` 管理端模型/定价 mutation 与 `admin-web` 管理页面、`productprices`、402/429/5xx 计费与限流策略均不改变。
- **非 Bot 模型消费面**：普通 ACP/控制器会话模型选择与切换、WorkGroup 模型切换、`account` 账号级 Key 的模型范围与计费、git-changes/model-summary 等其它 `MODEL_UNAVAILABLE` / `INSUFFICIENT_BALANCE` 消费方不改变（不把 Bot 候选过滤推广到这些链路）。
- **无数据模型改动**：不新增集合、字段、索引、缓存（Redis 不新增 key/TTL），**无数据库迁移**；`admin-api` 只读镜像补字段映射不是 schema 变更，也不回填数据。
- **无新接口/协议**：不新增 GraphQL mutation、SSE 事件或 `AcpMessage` 类型；会话错误仍复用 `AcpMessage(type='error').content.text`；不新增服务进程或跨服务同步依赖。
- **零改动子项目（审计见 §3.2.6 / §3.3.2）**：`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 均无功能改动；仅需在验收时确认既有回归通过。
- **测试边界**：不依赖真实 K8s/真实容器/真实模型生成质量；托管模型错误透传通过本地 mock 网关脚本覆盖，网关作用域/同名解析通过 `admin-api` 真实路由（`tests/api/src/admin-api` 直连 admin-api 网关）与两端纯策略单测覆盖；API 与 E2E 禁止并行同一套服务。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与向量<br/>contracts/bot.graphql + billing-openai.openapi.yaml<br/>schema 镜像 + 双写守卫 + 共享策略向量"]
    P1["Phase 1 纯策略与错误分类<br/>agent-api GatewayModelPolicy / ModelErrorClassifier<br/>admin-api GatewayModelPolicy 同向量通过"]
    P2["Phase 2 agent-api 目录与接入<br/>BotModelCatalogService + 保存校验<br/>botModelCandidates + HostedRunner + distill"]
    P3["Phase 3 admin-api 作用域与网关<br/>只读镜像字段 + billingKeyAuth 作用域<br/>GatewayModelScopeResolver + /v1/models + /chat/completions"]
    P4["Phase 4 agent-web<br/>codegen + botModelCandidates 表单<br/>旧模型提示/归一 + 会话错误中文映射"]
    P5["Phase 5 QA 收口<br/>API spec 落地 + API-BOT3b 夹具修复<br/>admin-api 路由/API 回归 + 前端 L1/L2 + 上线单"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P0 --> P4
    P2 --> P4
    P2 --> P5
    P3 --> P5
    P4 --> P5
```

- **Phase 0 契约先行**：先改契约与 `servers/agent-api/src/graphql/schemas/bot.ts`，补 `bot.test.ts` 双写守卫（RED→GREEN）；新增共享策略向量文件；执行 `pnpm --dir apps/agent-web run graphql:codegen` 更新生成物（不手改）。契约以提案 §3 为唯一输入，本计划不再改写语义。
- **Phase 1 纯策略**：先写 `gateway-model-policy` 单测（两端各自读取同一 `contracts/fixtures/gateway-model-policy-vectors.json`），写 `ModelErrorClassifier` 单测，再实现纯函数（GREEN）。两端策略必须对共享向量产生完全相同的目录顺序与不可用原因。
- **Phase 2 agent-api**：依赖纯策略；先写 `bot-model-catalog` 单测（可见范围/过滤/排序/空目录）、`bot-model-resolver` 单测、`bot-service.test.ts` 校验矩阵、`hosted-runner.test.ts` 错误分类与 401/取消/收敛、`bot-distill-service.test.ts` 白名单映射（RED），再实现服务/resolver/HostedRunner 接入（GREEN）。
- **Phase 3 admin-api**：依赖纯策略；先补只读镜像字段与 `billing-key-auth` 作用域单测/路由测试（RED），再实现 `GatewayModelScopeResolver` 与 `billing-openai.ts` 两端统一接入（GREEN）。与 Phase 2 可并行（共享纯策略与契约）。
- **Phase 4 agent-web**：依赖 Phase 0/2；先写 `bot-error-messages.test.ts` / 新 `session-model-error-messages.test.ts`（RED），再写 `BotForm` / `BotFormPage` / `MessageItem` 测试（RED→GREEN），最后跑 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`。
- **Phase 5 QA**：按独立 API spec 落地新 API 套件并修复 `API-BOT3b` 夹具；串行运行后端 `build` + 单测、前端 L1/L2、API 新增与既有回归；完成上线单核对与验收 checklist。
- **发布顺序（§7.1）**：`admin-api` → `agent-api` → `agent-web`；`controller-api`/`cloud-controller`/`agent-controller`/`admin-web` 无改动随既有版本即可；无迁移步骤。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由；测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/bot.graphql` | 修改 | 头部错误码白名单追加 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED`（保留 `MODEL_UNAVAILABLE` / `INSUFFICIENT_BALANCE`），注明四类为托管会话错误消息分类；`Bot.defaultModelId` 注释收紧为「null 或当前工作区网关可调用候选」；`CreateBotInput`/`UpdateBotInput.defaultModelId` 注释补充保存校验语义（`model not found` / `MODEL_UNAVAILABLE`）；`extend type Query` 新增 `botModelCandidates: [Model!]!` 与完整注释（可见范围、胜出且可调用、排序、鉴权要求）。不新增 `Model` 字段、不新增 mutation。 | 提案 §3.1/§3.3 |
| `contracts/billing-openai.openapi.yaml` | 修改 | `info.description` 模型范围补充 `cloud_host`/`session` 用户模型按租户工作区作用域隔离与 fail-closed、`account` 不变；`/v1/models` 说明补充作用域可见集合、同名解析 global 优先且不回退、可调用判定（供应商 `isEnabled !== false`、global 定价对象存在且非计费或至少一项单价 > 0、user 不要求定价）、仅列胜出且可调用模型；`/v1/chat/completions` 说明补充 `session` Key 与 `cloud_host` 同口径、用户模型查询带作用域与排序 `_id` 兜底、供应商/定价错误码口径不变（404 `model_not_found` / 400 `model_not_priced`）；不新增路径/字段、不改错误 schema。 | 提案 §3.2 |
| `contracts/llm.graphql` | 修改（仅注释） | 在 `Model`/`ConfigScope` 注释补充「Bot 默认模型候选由 `botModelCandidates` 按模型网关可调用口径投影，`models` 查询语义不变」；不改字段、类型与 Query。 | 提案 §1.3/§3.1 |
| `contracts/fixtures/gateway-model-policy-vectors.json` | 新增 | 共享策略一致性向量：输入 `models`（含 `scope/isEnabled/sortOrder/createdAt/_id/providerId/name/pricing`）、`providers`（存在/`isEnabled`/作用域信息）与调用方 `visibleWorkspaceIds`/`tenantId`；期望 `catalog`（有序模型名/ids）或 `resolutionFailure`（`MODEL_NOT_FOUND`/`MODEL_NOT_PRICED`/`MODEL_UNAVAILABLE`）；覆盖提案 §5.1 第 7 点全部边界（global 未定价/全 0/非计费有 pricing/非计费缺 pricing；provider 缺失/禁用；同名 global 不可调用遮蔽同名可调用 user；同名 global 已禁用时 user 胜出；同名 user 第一条不可用不回退；跨租户/跨工作区同名隔离；作用域缺失仅剩 global；排序 `_id` tie-break）。 | 提案 §5.1 第 7 点 |
| `servers/agent-api/src/graphql/schemas/bot.ts` | 修改 | `extend type Query` 追加 `botModelCandidates: [Model!]!`；字段/注释与 `contracts/bot.graphql` 逐字一致。 | 提案 §3.1 |
| `servers/agent-api/src/graphql/schemas/bot.test.ts` | 修改 | 双写守卫断言 `botModelCandidates` 签名与注释一致；`Query.botModelCandidates` 不重复定义 `Model`；既有字段/输入守卫保持通过。 | `backend-rules.md` 契约双写 |
| `apps/agent-web/src/graphql/generated/schema.ts`、`generated/operations.ts`（及 codegen 产出文件） | 修改（生成物） | 执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成 `BotModelCandidates` 查询类型与 schema；禁止手改。 | `frontend-rules.md` L1 |

**契约影响声明**：全部为追加式兼容变更（新增 GraphQL Query 与注释、OpenAPI 语义说明、共享策略向量文件）；无字段重命名/移除/必填化、无字段可空性变化、无既有查询语义变化。旧前端不调用 `botModelCandidates` 可正常使用既有 `models` 查询；旧网关客户端仅受更严格的工作区作用域约束（属安全修复意图）。

### 3.2 backend

#### 3.2.1 agent-api：纯策略、目录服务与 Bot 接入

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/bot/gateway-model-policy.ts` | 新增 | 无 IO/无框架依赖纯策略：输入 `{ models, providers, tenantId?, visibleWorkspaceIds }`；候选集 = `scope='global' && isEnabled===true` ∪ `scope∈{'user', undefined} && isEnabled===true && tenantId===调用方tenantId && workspaceId∈visibleWorkspaceIds`（缺失 tenant/workspace 或可见集为空 → 仅 global；user 模型缺 tenantId/workspaceId 一律排除）；按 `name` 精确分组，启用 global 优先且唯一，否则 user 按 `sortOrder asc → createdAt asc → _id asc` 取第一条；仅考虑启用模型（已禁用 global 不遮蔽 user）；胜出者供应商必须存在且 `isEnabled !== false`（user 模型供应商需位于同作用域，由调用方过滤后的 provider 列表保证）；global 要求 `pricing` 为对象且（`isBillable === false` 或 `inputPerMillion/cachedInputPerMillion/outputPerMillion` 至少一项 > 0），user 不要求定价；胜出者不可调用则名称整体不可用且**不回退**；输出 `{ catalog, rejected }`，catalog 按 `global 优先(0/1) → sortOrder asc(缺省0) → createdAt asc(缺省0) → _id asc` 排序；**`rejected` 记录 `name → { reason: 'MODEL_NOT_FOUND'\|'MODEL_NOT_PRICED', winnerId: string }`（含胜出者模型 id，用于区分「胜出模型本身未定价」与「下位模型被遮蔽」）**；导出 `evaluateGatewayModel`/`resolveGatewayCatalog` 等纯函数与类型。 | 提案 §5.1；向量文件 |
| `servers/agent-api/src/services/bot/gateway-model-policy.test.ts` | 新增 | 读取 `contracts/fixtures/gateway-model-policy-vectors.json` 逐向量断言 catalog 顺序、去重与失败原因；补充 `_id` 兜底、缺省 sortOrder/createdAt、禁用 global 不遮蔽等单测；断言与 admin-api 向量结果完全一致（同文件被两端读取）。 | 提案 §5.1/§9 |
| `servers/agent-api/src/services/bot/bot-model-catalog.ts` | 新增 | `BotModelCatalogService`：`catalog()` 读取当前 `WorkspaceContext`（无上下文抛 `workspace not found`，未认证由 resolver 先拦截），批量查询 `Model.find({ isEnabled: true, $or: [{ scope:'global' }, { scope:'user' }, { scope:{ $exists:false } }] })`（`workspace-scope` 插件注入当前工作区 ∪ 租户全局工作区 + global 放行；服务层显式按 `tenantId` 与 `visibleWorkspaceIds` 再收敛 user 模型，避免依赖 ALS 的隐式行为）与 `Provider.find({ _id: { $in: providerIds } })` 一次批量（过滤到调用方同作用域/启用状态由策略判定，摘要仅取白名单字段）；调用 `GatewayModelPolicy`。**`listCandidates()` 通过 `services/model.ts` 导出的共享 `mapModel` 投影为 GraphQL `Model` 形状（`_id→id`、`providerId` 字符串化、`scope` 归一、`workspaceId` 归一、`pricing` 整数分 `/100` 转 credits Float、时间转 ISO），并用本次批量查询的 provider Map 预装配 `provider` 摘要（`scope==='global' → null`；user 模型 `{id,name,type,isEnabled,scope}` 或 provider 不存在时 `null`），按策略排序返回；不再返回裸 Mongoose 文档、不逐条查 provider。`validateDefaultModel(modelId)` 与 `resolveRuntimeModel(defaultModelId)` 对显式 id 统一先做：① `mongoose.isValidObjectId` 校验；② **`Model.findOne({ _id: modelId }).lean()`（不滤 `isEnabled`）** + 显式可见性校验（`scope==='global'` 或 `tenantId===ctx.tenantId && workspaceId∈visibleWorkspaceIds`），缺失/不可见/非法 id → 保存 `model not found` / 运行时 `MODEL_NOT_FOUND`；③ 可见且有 `isEnabled===false` → 保存 `MODEL_UNAVAILABLE` / 运行时 `MODEL_NOT_FOUND`；④ 可见启用模型与 `catalog()` 比对：命中则可调用，未命中按策略 `rejected[name]` 判定：仅当目标 `_id === rejected.winnerId` 且 `reason === 'MODEL_NOT_PRICED'`（即目标本身是未定价/定价不完整 global 胜出者）→ 运行时 `MODEL_NOT_PRICED`，其余（供应商不可用、被同名上位模型遮蔽的下位模型、其他不可调用）→ 运行时 `MODEL_NOT_FOUND`；保存校验对所有可见但不在可调用目录统一 `MODEL_UNAVAILABLE`。未指定默认模型：取 catalog 第一项，空 → `ModelResolutionError('MODEL_UNAVAILABLE')`。不新增缓存，不向 GraphQL 候选返回被过滤原因。 | 提案 §5.2/§7.1；审核阻断问题 2/3 |
| `servers/agent-api/src/services/bot/bot-model-resolver.ts` | 修改 | 保留并调整 `selectDefaultBotModel` 纯排序函数仅接受已判定可调用的候选（仍按 `global → sortOrder → createdAt → _id` 排序）；新增 `ModelResolutionError extends Error { code: 'MODEL_NOT_FOUND'\|'MODEL_NOT_PRICED'\|'MODEL_UNAVAILABLE'; message = code }`；`resolveBotModel(defaultModelId)` 委托 `botModelCatalog.resolveRuntimeModel`；`assertBotModelVisible(modelId)` 改为委托 `validateDefaultModel`（保留导出名兼容既有调用）；不再直接查 `Model.findOne/find`。 | 提案 §5.2 |
| `servers/agent-api/src/services/bot/bot-model-resolver.test.ts` | 修改 | 既有排序测试迁移至「可调用候选排序」；新增 `ModelResolutionError` 分类与 message===code 断言；保留空候选返回 null 语义。 | 提案 §5.2 |
| `servers/agent-api/src/services/bot/model-error-classifier.ts` | 新增 | `ModelErrorClassifier`（纯函数）：`extractGatewayErrorInfo(err)` 从结构化字段读取 `status`（`err.status`/`err.statusCode`/`err.response?.status`）与网关 `error.code`（`err.code`/`err.error?.code`/`err.body?.error?.code`，不解析本地化 message）；`classifyModelError(err)` 顺序：`ModelResolutionError` → 自身 code；`InsufficientBalanceError`/status===402 → `INSUFFICIENT_BALANCE`；status===404 且 code==='model_not_found' → `MODEL_NOT_FOUND`；status===400 且 code==='model_not_priced' → `MODEL_NOT_PRICED`；其余（含 429/5xx/`upstream_error`/`provider_credential_error`/未知/无 baseUrl）→ `MODEL_UNAVAILABLE`；返回 `{ code, httpStatus?, gatewayCode? }` 供日志字段使用；取消/Abort 不归入模型错误分类（由 HostedRunner 先判定）。 | 提案 §5.4 |
| `servers/agent-api/src/services/bot/model-error-classifier.test.ts` | 新增 | 构造不同错误形态（OpenAI SDK `APIError` 风格：status + error.code；嵌套/扁平；仅有 402 status；`InsufficientBalanceError`；`ModelResolutionError`；429/500/unknown；message 为中文/英文但无结构化字段）逐一断言分类与抽取字段；明确「不解析本地化 message」。 | 提案 §5.4/D6 |
| `servers/agent-api/src/services/llm-api.ts` | 修改 | `streamChatCompletion` 保持不吞/不改写 SDK 抛出错误（保留 `status` 与 `error.code` 原始字段与 `cause`），补充 JSDoc；导出/复用 `extractGatewayErrorInfo` 或仅在 classifier 中实现（不得引入 message 文本匹配）；`chatCompletion` 行为不变。若 mock HTTP 实测 OpenAI SDK 抛出的错误不暴露 `error.code` 至顶层，则仅在 classifier 归一读取路径补全，不改 SDK 对象。 | 提案 §5.4 |
| `servers/agent-api/src/services/llm-api.test.ts` | 修改 | 新增本地 HTTP mock 返回 404 `{error:{code:'model_not_found'}}`、400 `{error:{code:'model_not_priced'}}`、402，断言 `streamChatCompletion` 抛出的错误可被 `extractGatewayErrorInfo` 读取 status/code；既有流式/tool_calls/usage 用例全部保持通过。 | 提案 §5.4 |
| `servers/agent-api/src/services/bot/bot-errors.ts` | 修改 | `BOT_ERRORS` 新增 `modelNotFoundCode: 'MODEL_NOT_FOUND'`、`modelNotPriced: 'MODEL_NOT_PRICED'`（保留 `modelNotFound: 'model not found'` 用于保存校验，二者不可混用）；`BOT_EXACT_WHITELIST` 自动纳入；`BOT_ERROR_CODE_SET` 追加 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED`；`createBotError` 自动带 `extensions.code`；更新注释与 `contracts/bot.graphql` 白名单一致。 | 提案 §3.3；审核待确认 #2 |
| `servers/agent-api/src/services/bot/bot-errors.test.ts`（或既有测试补充） | 新增/修改 | `toBotGraphQLError` 对 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `MODEL_UNAVAILABLE` / `INSUFFICIENT_BALANCE` 逐字透传并带 `extensions.code`；`model not found` 仍透传但不带 MODEL_* code；未在白名单错误仍折叠 `internal error`。 | 提案 §3.3 |
| `servers/agent-api/src/services/bot/bot-service.ts` | 修改 | `create`/`update` 中 `defaultModelId` 非空改调 `assertBotModelVisible`（新目录校验）：校验失败发生在任何 Bot/记忆/仓库文件写入之前；`model not found` 与 `MODEL_UNAVAILABLE` 两类错误透传语义与提案 §3.1 一致；`defaultModelId=null` 创建/更新仍允许；更新未传 `defaultModelId` 不校验旧值（存量旧 Bot 不受阻）；既有 slug/绑定/工具组/项目文件写入顺序不变。 | 提案 §5.2；PRD 功能点 2 |
| `servers/agent-api/src/graphql/resolvers/bot.ts` | 修改 | `Query.botModelCandidates` resolver：`requireUser(context)` 后调用 `botModelCatalog.listCandidates()`，错误经 `toBotGraphQLError`；无工作区上下文由目录服务抛 `workspace not found`（白名单透传）；保持其他 resolver 不变。 | 提案 §3.1/§3.4 |
| `servers/agent-api/src/graphql/resolvers/bot.test.ts` | 修改 | 新增 `botModelCandidates` 鉴权/无上下文/错误透传/仅返回候选字段测试；既有 Bot CRUD 守卫通过。 | 提案 §3.4 |
| `servers/agent-api/src/services/bot/bot-model-catalog.test.ts` | 新增 | MongoMemory/真实 DB 测试：当前工作区 ∪ 租户全局工作区用户模型可见、其他工作区/其他租户不可见、global 可见；仅启用、供应商启用、global 定价完整/非计费有 pricing 进入候选；同名胜出与不回退；候选顺序即默认选型顺序；`listCandidates()` 输出 GraphQL 形状（id/scope/workspaceId 归一、`pricing` 分→credits `/100`、时间 ISO、`provider` 预装配摘要且 global 为 null）；无上下文报 `workspace not found`；空目录返回空数组；批量查询 provider 仅一次 `$in`（不逐模型查询）；显式可见禁用模型保存校验为 `MODEL_UNAVAILABLE` / 运行时 `MODEL_NOT_FOUND`（不误判不可见）；显式 user 模型被同名启用未定价 global 遮蔽时运行时返回 `MODEL_NOT_FOUND`，显式未定价 global 胜出者返回 `MODEL_NOT_PRICED`。 | 提案 §5.2/§7.1；审核阻断问题 2/3 |
| `servers/agent-api/src/services/bot/bot-service.test.ts` | 修改 | 新增保存校验矩阵：非法 ObjectId/不存在/跨工作区 → `model not found` 且零写入；可见但禁用模型/禁用供应商/global 未定价/global 定价不完整/同名被遮蔽下位 user 模型 → `MODEL_UNAVAILABLE`（extensions.code）且零写入；有效可调用模型与 `null` 保存成功；更新旧 Bot 传 `null` 成功；更新时 `defaultModelId` 省略保持原值。同步修正既有测试中若依赖旧宽松口径的模型夹具（补 `pricing`/供应商启用/作用域字段）。 | 提案 §5.2；PRD 功能点 2 |
| `servers/agent-api/src/services/bot/hosted-runner.ts` | 修改 | ① `resolveBotModel` 调用处保留在 `runWithRequestAuth`/`runWithWorkspace` 内，捕获 `ModelResolutionError` 后在 catch 写入其 code；② catch 分支分类顺序：Abort（既有 notice 不变）→ `classifyModelError(err)` → 写 `AcpMessage(type='error', content:{text: code})`（`MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE`）；③ 日志 `hosted.turn.model_error` 记 `{ sessionId, botId, turnId, code, httpStatus, gatewayCode, err }`（warn/error 分级：402/4xx 模型错误 warn，未知/5xx error；不记录 API Key、请求头、消息内容）；④ 无 baseUrl 保持写 `MODEL_UNAVAILABLE`；⑤ 401 重铸循环不变，分类发生在重试之后；⑥ finally 吊销 Key、释放锁、`running→idling` 收敛不变（空目录/错误消息也已写 error message 后收敛）。 | 提案 §5.4 |
| `servers/agent-api/src/services/bot/hosted-runner.test.ts` | 修改 | 新增用例：显式默认模型不可见/禁用/供应商不可用/被遮蔽 → `MODEL_NOT_FOUND`；显式默认模型为未定价 global → `MODEL_NOT_PRICED`；空默认模型且无候选 → `MODEL_UNAVAILABLE` 且无模型请求；网关 404 `model_not_found` → `MODEL_NOT_FOUND`；400 `model_not_priced` → `MODEL_NOT_PRICED`；402/`InsufficientBalanceError` → `INSUFFICIENT_BALANCE`；429/500/upstream_error/provider_credential_error/无 baseUrl/未知 → `MODEL_UNAVAILABLE`；取消仍写「已停止生成」notice；401 首次失败重铸后成功（既有用例）；所有失败 finally 后会话 `idling`、历史消息保留、Key 吊销；日志字段含 `code/httpStatus/gatewayCode` 不含 Key/提示词。 | 提案 §5.4/§9 |
| `servers/agent-api/src/services/bot/bot-distill-service.ts` | 修改 | `generateProposedMemory` 的 `resolveBotModel` 放入 try/catch 或显式捕获 `ModelResolutionError` 映射 `createBotError(err.code)`，确保 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `MODEL_UNAVAILABLE` 原样经 GraphQL 白名单透传（不折叠 `internal error`）；模型请求失败既有 `ModelSummaryError` 映射不变。 | 审核待确认 #2；提案 §3.3 |
| `servers/agent-api/src/services/bot/bot-distill-service.test.ts` | 修改 | 新增默认模型不可用/未定价/空目录时 `distillBotMemory` 返回对应 `MODEL_*` 错误且不写记忆/事件、不残留 Key；既有预览/应用/自动沉淀用例通过。 | 审核待确认 #2 |
| `servers/agent-api/src/models/bot.ts` | 修改（仅注释） | `defaultModelId` 字段注释补充「null 或当前工作区网关可调用候选」，字段类型/索引/插件不变。 | 提案 §4.1 |

#### 3.2.2 agent-api 模型投影/resolver 与夹具注意

| 文件 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/services/model.ts` | 修改 | 将 `ModelService.mapModel` 的投影逻辑抽为可复用的导出 helper（如 `export function mapModel(model: Record<string, unknown>)`，`ModelService.mapModel` 委托调用或直接引用），保持 `id`/`providerId` 字符串化、`scope` 归一、`workspaceId` 归一、`pricing` 分→credits `/100`、`createdAt/updatedAt` ISO 等既有口径逐字一致；`findAll`/`findByProviderId` 等既有方法行为与排序零变化，供 `BotModelCatalogService` 复用（审核阻断问题 2；提案 §5.2）。 |
| `servers/agent-api/src/services/model.test.ts`（如存在/新增） | 修改/新增 | 断言导出 `mapModel` 对 pricing 整数分 `/100`、scope/workspaceId 归一、缺失 pricing 为 null；`findAll/findByProviderId` 输出快照零回归（审核阻断问题 2）。 |
| `servers/agent-api/src/graphql/resolvers/model.ts` | 修改 | `Model.provider` resolver：`parent.scope === 'global'` 恒返回 `null`；`parent.provider !== undefined` 时直接返回预装配的 provider 摘要或 `null`（避免 `botModelCandidates` 逐条查库 N+1）；仅 `provider === undefined`（既有 `models`/`modelsByProvider` 等消费方）回退 `providerService.findSummaryById(parent.providerId)`；`Model.providerId` 的 global 掩蔽逻辑不变（审核阻断问题 2；提案 §5.2/§7.1）。 |
| `servers/agent-api/src/graphql/resolvers/model.test.ts` | 修改 | 新增断言预装配 `provider` 时不再调用 `providerService.findSummaryById`（spy/单次调用计数）；global 恒 null；缺省 `provider` 回退旧逻辑；既有 `models`/`modelsByProvider` 用例零回归（审核阻断问题 2）。 |
| `servers/agent-api/src/models/model.ts`、`models/provider.ts` | 零功能改动（审计） | 既有 `AVAILABLE_MODELS_FILTER` 与 `applyWorkspaceScope(... shared/globalScopeVisible)` 继续服务模型管理/非 Bot 场景；Bot 候选与网关口径由新 `GatewayModelPolicy` 独立计算，不修改 `models` 查询与供应商映射。 |
| 既有 `servers/agent-api/src/**` 中依赖旧「未定价/禁用供应商模型可选」的测试夹具 | 修改 | 全局搜索 `Model.create`/`models.insertMany` 中用于 Bot 默认模型路径的 global 模型夹具，补 `pricing` 与启用供应商条件（见 §5 测试矩阵）；模型管理/非 Bot 用例不改断言。 |

#### 3.2.3 admin-api：只读镜像、作用域解析与网关统一

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/models/session.ts` | 修改 | 只读镜像 schema 增加 `workspaceId: { type: ObjectId, ref: 'Workspace', default: null }` 字段映射（集合字段已由 agent-api/controller-api 写入）；不新增索引、不改变集合名/现有字段。 | 提案 §4.1/§5.3 |
| `servers/admin-api/src/models/cloud-host.ts` | 修改 | 只读镜像 schema 增加 `resourceWorkspaceId: { type: ObjectId, ref: 'Workspace', default: null }` 字段映射；不新增索引、不写入。 | 提案 §4.1/§5.3 |
| `servers/admin-api/src/services/gateway-model-policy.ts` | 新增 | 与 agent-api `gateway-model-policy.ts` 同口径纯策略（服务独立构建，各自包内实现）；读取同一 `contracts/fixtures/gateway-model-policy-vectors.json` 的测试约束两端一致；函数形状与 agent-api 等价（`resolveGatewayCatalog`、`evaluateGatewayModel`、`classifyUnavailableReason`）。 | 提案 §5.1/§5.3 |
| `servers/admin-api/src/services/gateway-model-policy.test.ts` | 新增 | 与 agent-api 同一共享向量断言 catalog 顺序、同名解析/不回退、全局定价/非计费/供应商/作用域/缺省排序/tie-break 结果与失败原因一致。 | 提案 §5.1/§9 |
| `servers/admin-api/src/services/gateway-model-scope.ts` | 新增 | `GatewayModelScopeResolver`：输入 `{ keyScope, tenantId, workspaceId }`（来自鉴权阶段，已为 `string \| null`）；输出 `{ keyScope, tenantId, workspaceId, visibleWorkspaceIds }`（均为字符串）。规则：`tenantId` 或 `workspaceId` 缺失 → `visibleWorkspaceIds=[]`（fail-closed）；查询 `Workspace.findOne({ tenantId, type:'global' }).select('_id').lean()` 求租户全局工作区（结果 `String(_id)`）；若当前 `workspaceId` 即全局工作区 → `[workspaceId]`；普通工作区且找到全局工作区 → `[workspaceId, globalWorkspaceId]`；找不到全局工作区 → `[workspaceId]`（记录 warn 日志）；`account` Key 不调用本解析器；不缓存。集中供 `/v1/models` 与 `/chat/completions` 复用。 | 提案 §5.3/§7.3；审核待确认 #3 |
| `servers/admin-api/src/services/gateway-model-scope.test.ts` | 新增 | 覆盖：普通工作区 + 全局工作区、当前为全局工作区、全局工作区缺失、缺 tenantId/workspaceId → `[]`、不跨租户查询全局工作区、无重复查询路径；日志字段不含 Key 明文。 | 提案 §5.3/§7.3 |
| `servers/admin-api/src/middleware/billing-key-auth.ts` | 修改 | `BillingRequest` 新增 `billingModelScope?: { keyScope: 'cloud_host'\|'session'; tenantId: string\|null; workspaceId: string\|null }`（字段一律规范化为 `string | null`）；`isCloudHostKeyUsable` 查询 `CloudHost` 时补取 `tenantId` 与 `resourceWorkspaceId`（保留原 `select` 的 status/deletedAt/userId），通过后把 `{ keyScope:'cloud_host', tenantId: host.tenantId != null ? String(host.tenantId) : null, workspaceId: host.resourceWorkspaceId != null ? String(host.resourceWorkspaceId) : null }` 附加到 `req.billingModelScope`；`isSessionKeyUsable` 查询 `Session` 时补取 `workspaceId`（保留 tenantId/userId/status/endedAt），附加 `{ keyScope:'session', tenantId: session.tenantId != null ? String(session.tenantId) : null, workspaceId: session.workspaceId != null ? String(session.workspaceId) : null }`；**显式 `String(...)` 归一避免 Mongoose ObjectId 与策略层字符串比较失配**；`account` Key 不附加或显式 undefined；复用同一次查询避免路由层二次查库；401 失效判定、限流与归属校验零变化。 | 提案 §5.3/D5；审核待确认 #3 |
| `servers/admin-api/src/middleware/billing-key-auth.test.ts` | 修改 | 新增断言 `req.billingModelScope` 对 session/cloud_host/account 的填充与缺失字段为 null；既有 401 用例（非 RUNNING/已删除/终态/TTL/归属不符）全部保持通过；seed 夹具需为 Session/CloudHost 行补 `workspaceId`/`resourceWorkspaceId`/`tenantId`（含缺失场景用例）。 | 提案 §5.3/§9 |
| `servers/admin-api/src/routes/billing-openai.ts` | 修改 | ① 抽出作用域化候选查询 helper：`findScopedCandidates(scope)` 查询 `globalModels = Model.find({ scope:'global', isEnabled:true })` 与（当 `visibleWorkspaceIds.length>0` 时）`userModels = Model.find({ isEnabled:true, $or:[{scope:'user'},{scope:{$exists:false}}], tenantId: scope.tenantId, workspaceId: {$in: scope.visibleWorkspaceIds} })`；批量查询 `Provider.find({ _id: {$in: providerIds}, $or: [{ scope:'global' }, { tenantId: scope.tenantId, workspaceId: {$in: scope.visibleWorkspaceIds} }] })`（若仅 global 场景用 id in 批量即可；保证 user 模型供应商位于同作用域），交给 `resolveGatewayCatalog`；② `GET /v1/models`：`account` 分支保持现逻辑（仅 pricing 且 isBillable 且完整 global）；`cloud_host`/`session` 分支用 `req.billingModelScope` 经 `GatewayModelScopeResolver` 得 scope → 候选查询 → policy catalog → 按既有 `toModelEntry`（global `owned_by='Agent Gear'`、user `owned_by=provider.name`，保留 `context_length`/`created` 口径）输出；不再先按 `seen` 去重后跳过，改为先解析胜出者再判定；作用域缺失时 catalog 仅剩 global 模型；③ `POST /v1/chat/completions`：`account` 分支保持只查 global（不走用户模型）；`cloud_host`/`session` 分支：先查 `Model.findOne({ scope:'global', name, isEnabled:true })`，命中则按 policy 校验供应商存在且 `isEnabled !== false`（否则 404 `model_not_found`）与 pricing（缺失/计费不完整 → 400 `model_not_priced`，非计费有 pricing 放行）；未命中且 `visibleWorkspaceIds.length>0` 时查作用域内 user 模型 `Model.findOne({ name, isEnabled:true, $or:[{scope:'user'},{scope:$exists:false}], tenantId, workspaceId: {$in: visibleWorkspaceIds} }).sort({ sortOrder:1, createdAt:1, _id:1 })`，命中后校验其供应商存在且 `isEnabled !== false` 且在作用域内（否则 404 `model_not_found`）；user 模型无定价可调用；同名时启用 global 优先且不可调用不回退 user；无命中 404；错误响应结构与 code 不变；后续限流/预扣费/账户冻结/outbox 链路不变。 | 提案 §5.3/§3.2 |
| `servers/admin-api/src/routes/billing-openai.test.ts` | 修改 | 既有 cloud_host/session 用户模型用例夹具补齐 `tenantId`/`workspaceId`/`resourceWorkspaceId`（含 `seedCloudHost`、`seedCloudHostKey`、`seedCustomModel`、`Provider.create`、Session 行）以符合新作用域；新增用例：作用域缺失 fail-closed（仅 global）、跨工作区同名隔离、租户全局工作区共享、同名 global 不可调用遮蔽 user 不回退（400/404）、禁用 global 回退 user、非计费有 pricing 可列可调用、`provider.isEnabled` 缺省（undefined）按启用、`/v1/models` 与 `/chat/completions` 同口径；`T-OWN2`、`T-BK9`、`B-7`、`R2-8`、`T-OWN1`、`T-PRVGW1` 等既有断言按新口径通过。 | 提案 §5.3/§9 |
| `servers/admin-api/src/services/model.ts` | 零功能改动（审计） | 管理后台模型列表/CRUD 不涉及网关作用域；仅 `Model`/`Provider` schema 无插件注入，网关路由使用显式条件。 | 提案 §1.3 |

#### 3.2.4 controller-api / cloud-controller / agent-controller（零改动审计）

| 子项目 | 改动 | 审计理由 |
|---|---|---|
| `servers/controller-api` | 零改动 | 本需求不新增/修改 WebSocket 事件、会话协议或模型下发；HostedRunner 仍使用既有 `session` Key 调网关，错误分类落在 agent-api 写入既有 `AcpMessage(type='error')` 经既有消息查询/SSE 到前端；`openBotSession`/`sendSessionMessage` 契约未改。 |
| `servers/cloud-controller` | 零改动 | 不修改云容器生命周期、`CloudHost` 写入字段（`resourceWorkspaceId` 既有字段早已落库），不改模型下发/计费/网关代理；无需重建镜像。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 不修改 ACP `providers/*` 注入、模型配置或文件协议；无新 CLI 行为。 |

#### 3.2.5 admin-web（零改动审计）

| 子项目 | 改动 | 审计理由 |
|---|---|---|
| `apps/admin-web` | 零改动 | 管理后台模型管理页继续展示全部模型（含禁用、未定价、禁用供应商下模型）；`contracts/admin-*.graphql` 与 admin-api GraphQL 管理接口零改动；`/v1/models` 与 `/chat/completions` 错误状态/结构不变，无需前端改动。 |

#### 3.2.6 infra

| 项 | 改动 | 内容 |
|---|---|---|
| 数据库迁移 | 无 | 不新增集合、字段、索引；`admin-api` 只读镜像新增字段仅 Mongoose schema 映射既有集合字段，不执行 `ensureIndex` 之外的写入，不登记启动迁移。部署前执行数据核对 SQL/只读查询（§7.4）确认既有 `sessions.workspaceId`、`cloudhosts.resourceWorkspaceId`、`tenantId` 覆盖情况。 |
| 缓存 | 无 | 不新增 Redis key/TTL，不修改 `CLOUD_HOST_MODEL_BASE_URL` 与 `BillingApiKey` 生命周期。 |
| 配置/环境变量 | 无 | 见 §7.3 环境变量清单（新增/变更均为空）。 |
| 部署编排 | 无 | `aspire/`、`deploy/k8s/`、`deploy/images/` 无改动；发布顺序由 §7.1 执行。 |

### 3.3 frontend（agent-web）

#### 3.3.1 任务清单

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/bot.ts` | 修改 | 新增 `GET_BOT_MODEL_CANDIDATES` 查询（选择集与既有 `ModelData`/`GET_MODELS` 对齐：`id/providerId/provider{id name type isEnabled}/name/isCustom/isEnabled/sortOrder/contextLength/scope/workspaceId/createdAt/updatedAt`，含 `pricing` 如需展示），调用 `botModelCandidates`；导出查询文档。 | 提案 §5.5/§3.1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 导出 `GetBotModelCandidatesQuery` / `GetBotModelCandidatesQueryVariables`（按既有类型文件风格声明候选 `ModelData` 形状，或从 `@/graphql/generated/operations` re-export 并与 `graphql:codegen` 保持同步），`BotFormPage.tsx` 从 `@/graphql/types` 统一导入；不得手工修改 `generated/` 下文件。 | 审核待确认 #4；`frontend-rules.md` L1 |
| `apps/agent-web/src/pages/BotFormPage.tsx` | 修改 | 移除对 `GET_MODELS` 的依赖，改用 `useQuery<GetBotModelCandidatesQuery>(GET_BOT_MODEL_CANDIDATES, { fetchPolicy: 'cache-and-network' })`（`GetBotModelCandidatesQuery` 与既有类型统一从 `@/graphql/types` 导入）；向 `BotForm` 传 `models={candidates}`、`modelsLoading`、`modelsReady`（`!loading && !error && Boolean(data)`）与 `onRetryModels={refetchModels}`；加载失败仍展示既有内联错误条+重试入口（错误文案调整为「模型候选加载失败，可稍后重试选择默认模型」）；**查询未成功前保持表单当前值与草稿不归一、不清空**（审核待确认 #1）；`GET_MODELS` 不再在此页面使用。 | 提案 §5.5；审核待确认 #1/#4 |
| `apps/agent-web/src/components/bot/BotForm.tsx` | 修改 | ① 新增 `modelsLoading?: boolean`、`modelsReady?: boolean` 可选 props；默认候选仅来自传入 `models`，删除前端 `models.filter(m => m.isEnabled)` 过滤，直接按服务端候选顺序渲染；② select 仅保留 `<option value="">使用默认模型</option>` + 候选；`modelsLoading` 时显示「模型加载中…」禁用态/占位，不把未加载误判为空，不触发归零；③ `modelsReady && models.length === 0` 展示空态提示「当前工作区没有可用模型，请检查模型与供应商配置」，不展示不可用模型；④ 编辑/恢复草稿后当 `modelsReady` 且 `values.defaultModelId` 非空且不在候选 id 集合中：标记 `unavailableDefaultModelId` 为原值，展示提示条/字段提示「当前默认模型已不可用，请重新选择可用的模型或改为「使用默认模型」」，并将表单值归一为空（`''`）；此判定仅在 `modelsReady===true` 时执行，加载中/加载失败不执行；⑤ 归一后受控草稿 `useEffect` 自然写入空值，避免旧不可用 id 污染草稿/被提交；用户选择新候选或保持空（提交 `null`）后保存；⑥ 保存失败继续 `botErrorMessage` 映射；只读态禁用逻辑不变。 | 提案 §5.5；PRD 功能点 2；审核待确认 #1 |
| `apps/agent-web/src/lib/bot-error-messages.ts` | 修改 | 映射表新增/更新：`MODEL_NOT_FOUND` → 「当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型」；`MODEL_NOT_PRICED` → 「当前模型尚未配置完整定价，请联系管理员补全后重试」；`INSUFFICIENT_BALANCE` → 「账户余额不足或账户不可用，请充值或联系管理员后重试」；`MODEL_UNAVAILABLE` → 「模型不可用，请检查模型配置后重试」；保留 `model not found` → 「模型不存在或无权访问」。仅精确/既有前缀映射语义，不改 `extractBotErrorRaw`/`botOpenSessionErrorMessage` 行为。 | 提案 §3.3/§5.5 |
| `apps/agent-web/src/lib/session-model-error-messages.ts` | 新增 | 会话错误消息展示映射纯函数：`formatSessionModelError(raw: string): string`，仅当 `raw.trim()` 精确等于 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE` 时返回对应中文建议（与 `bot-error-messages.ts` 映射来源一致或复用），其他任意文本原样返回（不匹配前缀、不应用通用 `botErrorMessage` 兜底，避免普通 ACP 报错/Bot not found 被改写）。 | 提案 §5.5/§3.3；审核待确认 #4 |
| `apps/agent-web/src/components/session/MessageItem.tsx` | 修改 | ① **先修正 `displayContent` 提取以兼容 `HostedRunner` 真实错误载荷**：`HostedRunner` 落库并经 SSE 推送的错误消息为 `type='error'` + `content: { text: 'MODEL_*' }`（对象，无 `sessionUpdate` 字段），历史/序列化形态也可能是 JSON 字符串 `'{"text":"MODEL_*"}'` 或存量纯字符串 `'MODEL_*'`/`'Bot not found'`；现有 `displayContent` 在无 `sessionUpdate` 时对对象返回 `''`，必须改为：先判断 `message.content` 是否为对象且含 `sessionUpdate`（走既有 switch），否则对对象取字符串 `text` 属性；对字符串先尝试 `JSON.parse` 解析出 `{ text: string }`（无 `sessionUpdate`）则取 `text`，解析失败/纯文本则原样使用字符串；同时兼容存量纯字符串。② 在 `displayType === 'error'` 展示层对提取后的 `displayContent` 调用 `formatSessionModelError(displayContent)` 渲染（`renderedContent`），保留原始 `message.content` 对象/字符串与其他数据不变（可加 `data-raw-content` 便于测试断言原文仍存）；`Bot not found`/未知错误/普通 ACP 报错经提取后原样展示；非 error 消息保持既有渲染路径；不修改 `message.content`/历史数据，不引入 `dangerouslySetInnerHTML`。 | 提案 §5.5/§3.3；审核待确认 #4；**审核阻断问题 1** |
| `apps/agent-web/src/components/session/SessionView.tsx`、`pages/BotDetailPage.tsx` | 零功能改动（审计） | 仅用于 id→模型名称展示的 `GET_MODELS` 保留（按提案 §5.5）；不改变模型管理页/会话内普通模型切换器数据源。如实现期发现 `GET_MODELS` 因禁用模型被过滤导致名称缺失，可改为基于 `defaultModelId`/名称回退展示，不改 API 语义（记为可选项，不阻断）。 |

#### 3.3.2 前端测试任务

| 文件 | 改动 | 内容 |
|---|---|---|
| `apps/agent-web/src/lib/__tests__/bot-error-messages.test.ts` | 修改 | 新增 `MODEL_NOT_FOUND`/`MODEL_NOT_PRICED` 映射断言；更新 `INSUFFICIENT_BALANCE`/`MODEL_UNAVAILABLE` 断言为契约中文文案；`model not found` 仍映射为模型不存在或无权访问；未知识别不暴露堆栈。 |
| `apps/agent-web/src/lib/__tests__/session-model-error-messages.test.ts` | 新增 | 四类精确映射断言；未知文本/`Bot not found`/普通 ACP 报错/中文本地错误原样返回；带前后空格片段按 trim 判定、不误命中前缀。 |
| `apps/agent-web/src/pages/__tests__/BotFormPage.test.tsx` | 修改 | mock 查询改为 `GetBotModelCandidates`（不再 mock `GetModels`）；断言查询失败展示内联错误+重试、loading/error 时 `modelsReady=false` 透传、编辑态旧默认模型提示与归一由表单在 ready 后完成；既有创建/编辑/只读/工具组用例通过。 |
| `apps/agent-web/src/components/bot/__tests__/BotForm.test.tsx` | 修改 | 新增：仅渲染传入候选（禁用/未定价模型即使出现在旧数据也不展示）；无候选空态提示与「使用默认模型」可保存；候选顺序保持服务端顺序；`modelsReady=false`（loading/error）时不归空原 `defaultModelId`、不污染草稿；`modelsReady=true` 且旧默认模型不在候选时展示提示、值归一为空、提交 payload `defaultModelId: null`；选择新候选提交新 id；保存返回 `MODEL_UNAVAILABLE`/`model not found` 映射中文错误；只读态不提交不变。 |
| `apps/agent-web/src/graphql/__tests__/bot.test.ts` | 修改 | 新增 `GET_BOT_MODEL_CANDIDATES` 选择集守卫：断言查询调用 `botModelCandidates` 且含 `Model` 契约字段（`id/providerId/provider{id name type isEnabled}/name/isCustom/isEnabled/sortOrder/contextLength/scope/workspaceId/createdAt/updatedAt`），与既有 Bot 文档测试同风格；阻止后续删字段/漂移。 | 审核待确认 #4 |
| `apps/agent-web/src/components/session/__tests__/MessageItem.model-errors.test.tsx` | 新增 | **必须同时覆盖 `HostedRunner` 真实对象形态 `{ text: code }`、JSON 字符串形态 `'{"text":code}'` 与存量纯字符串形态**：四类 `type='error'` 消息均断言渲染中文可读文案；对象形态 `{ text: 'Bot not found' }` 与纯字符串 `'Bot not found'` 断言显示原始文本而非空白/不套用通用兜底；任意未知英文/中文错误原样展示；断言只读展示不改原始 `message.content` 对象/字符串；断言非 `error` 消息渲染不受影响。 | 审核阻断问题 1；审核待确认 #4 |
| `apps/agent-web/src/components/session/__tests__/SessionView.bot.test.tsx` 等既有 Msw/mock 测试 | 修改（如需要） | 若 mock 查询集合包含新 `botModelCandidates` 导致 Apollo mock 未命中，补齐 mock 数据（含候选列表）；不改变既有断言语义。 |
| L2 browser 测试 | 修改（按需） | 若 Bot 表单/会话消息布局受提示条影响，补/更新 `BotForm`/`MessageItem` 窄视口无横向溢出回归；复用 `src/test/browser/` 断言，不新增 E2E。 |

### 3.4 qa（测试套件与夹具）

| 文件 | 改动 | 内容 |
|---|---|---|
| `tests/api/src/agent-api/hosted-bot-model-availability.test.ts` | 新增 | 按独立 API spec 实现 API-BOTM1~12（见 spec），覆盖候选口径/保存校验/运行时错误分类/作用域隔离/夹具修复回归。 |
| `tests/api/src/agent-api/hosted-bot-model-availability-support.ts` | 新增 | 薄封装：`BOT_MODEL_CANDIDATES` 查询、候选/模型夹具（带 `tenantId`/`workspaceId`/`scope`/`pricing`）、带真实口径校验的模型网关 mock（支持 404 `model_not_found`、400 `model_not_priced`、402、429/500、401 首次重试、请求记录）、托管会话错误消息轮询 helper、清理器；复用 `workspace-project-bot-support.ts` 与 `workflow-resource-scope-support.ts`，不建第二套协议 mock。 |
| `tests/api/src/agent-api/workspace-project-bot-support.ts` | 修改 | 扩展 `BotModelMock` 支持 `setMode('404_not_found' \| '400_not_priced' \| '402' \| '429' \| '500' \| ...)` 或 `setHttpError({ status, code, type, message, times? })` 与 `setCallableModels` 口径校验（拒绝未登记/未定价模型，避免 mock 掩盖差异）；保持既有 API-BOT1~22 调用兼容（默认 `text` 模式不变）。 |
| `tests/api/src/agent-api/workspace-project-bot.test.ts` | 修改 | 修正 `API-BOT3b`：为两个手工插入 global 模型补 `pricing`（计费、至少一项单价 > 0，如 `inputPerMillion:100,cachedInputPerMillion:0,outputPerMillion:100,isBillable:true`），确认/断言其 provider `isEnabled:true`，其余租户/工作区字段补齐；保持默认选型排序断言与 mock 回复成功；不删除/弱化既有断言。 |
| `tests/api/src/admin-api/billing-openai-model-scope.test.ts` | 新增 | 直连 `admin-api` 真实网关（`ADMIN_API_URL` + DB 夹具 + 本地上游 mock/可读 `MONGODB_URI`），按独立 spec API-GW1~6 验证 session/cloud_host 作用域、同名解析/不回退、fail-closed、account 不变；需要 `CREDENTIAL_ENCRYPTION_KEY` 加密上游凭据与内部 Key 铸造能力时复用 `tests/api/src/admin-api/helpers.ts` / `billing-session-key.test.ts` 既有 helper。 |
| `tests/api/src/admin-api/billing-session-key.test.ts`、`billing-gateway.test.ts` 等既有夹具 | 修改（如受影响） | 为 session/cloud_host 用户模型测试补 `workspaceId`/`resourceWorkspaceId`/`tenantId`；不改变既有 401/TTL/限流/account 断言。 |
| 既有 `tests/api/src/agent-api/workspace-project-bot.test.ts` 其它依赖 Bot 默认模型用例 | 修改（如受影响） | 审计所有创建 Bot/托管对话用例中通过 DB 直插 global 模型的夹具；补 `pricing` 与供应商启用/作用域字段；不得弱化断言。 |
| 文档同步 | 修改 | 本计划与独立 API spec 已落盘；实现期如发现契约/夹具事实差异，按 §8.1 追加 F 条目并在 PR 说明，不改上游已评审提案。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD（红-绿-重构）

1. **契约与守卫先行**：`servers/agent-api/src/graphql/schemas/bot.test.ts` 先写 `botModelCandidates` 双写断言（RED）→ 改契约与 schema（GREEN）；`contracts/fixtures/gateway-model-policy-vectors.json` 先行落盘作为测试输入。
2. **纯策略与分类器**：两端 `gateway-model-policy.test.ts` 先跑共享向量（RED）→ 各自实现纯函数（GREEN）→ 重构去重（保持两端代码形状一致可读）；`model-error-classifier.test.ts` 先写错误形态表（RED）→ 实现分类器（GREEN）。
3. **agent-api 应用服务**：`services/model.test.ts`（`mapModel` 投影）→ `resolvers/model.test.ts`（预装配 provider 短路）→ `bot-model-catalog.test.ts`（含禁用模型可见性与 `winnerId` 错误码）→ `bot-model-resolver.test.ts` → `bot-service.test.ts` 保存校验矩阵 → `hosted-runner.test.ts` 错误透传/状态收敛 → `bot-distill-service.test.ts` 白名单，逐层 RED→GREEN；每次只加一个行为断言。
4. **admin-api**：`gateway-model-scope.test.ts` → `billing-key-auth.test.ts` 作用域附加 → `billing-openai.test.ts` 路由口径矩阵（先写失败用例再改路由），保持既有 `T-BK*`/`T-OWN*`/`T-CLV*` 先红后绿（因夹具语义收紧）。
5. **前端**：`bot-error-messages.test.ts` / `session-model-error-messages.test.ts` 先写纯函数断言（RED）→ 实现（GREEN）；`BotForm.test.tsx` 先写「loading/error 不归空」「ready 后旧模型提示并归 null」「空候选提示」「保存错误映射」用例（RED）→ 改表单/页面（GREEN）；`MessageItem.model-errors.test.tsx` 先写四类映射与原文保留（RED）→ 改展示层（GREEN）。
6. **红线**：不在 RED 状态重构；每次重构后跑受影响包单测；不先写实现再补测试；不删除既有测试，只按新口径更新夹具与期望并说明理由。

### 4.2 DDD 落点与不变量

- **限界上下文**：`F0-常驻Bot` 负责 Bot 默认模型绑定/候选/托管错误消息；`70-模型网关` 负责「网关可调用模型」判定、同名解析与 `cloud_host`/`session` 作用域。两端通过契约（`contracts/bot.graphql` / `contracts/billing-openai.openapi.yaml`）与共享策略向量保持语义一致，不新增共享运行时依赖。
- **值对象/领域服务**：`GatewayModelPolicy` 作为无 IO 领域策略（值对象输入 → 有序 `GatewayCallableModelCatalog` 与拒绝原因）；`GatewayModelScope` 为值对象（keyScope/tenantId/workspaceId/visibleWorkspaceIds）；`ModelResolutionOutcome`/`ModelErrorClassification` 为值对象错误分类；`BotModelCatalogService` 为应用服务（编排查询与策略，无缓存）；`GatewayModelScopeResolver` 为 admin-api 领域服务（由读模型推导作用域）。
- **不变量落点**：
  1. 候选/保存校验/运行时解析/网关两端共用同一判定与同名解析；任何一处绕过（如 HostedRunner 直接查 `Model`）视为设计违背。
  2. 「可见但不可调用」与「不存在/不可见」在 API 语义上分离（保存校验 `MODEL_UNAVAILABLE` vs `model not found`；候选不可见不泄露）；对客户端绝不泄露其它租户/工作区模型存在性。
  3. 同名胜出者不可调用时不回退；作用域缺失时 user 模型 fail-closed；`account` Key 不入用户模型解析。
  4. 会话错误分类保留在 `AcpMessage(type='error').content.text`，展示映射只在 agent-web 渲染层，不改消息事实。
- **聚合/事件/数据**：不新增聚合、集合、状态机或领域事件；既有 `Bot`/`Model`/`Provider`/`Workspace`/`Session`/`CloudHost` 字段与语义不变；admin-api 只读镜像不写库。

## 5. 测试矩阵

> 分层职责以提案 §9 为边界；下表给出具体落点与验收口径。API 详细用例见独立 spec。

| 层级 | 测试文件/落点 | 覆盖矩阵 | 断言要点 |
|---|---|---|---|
| 契约双写 | `servers/agent-api/src/graphql/schemas/bot.test.ts` | `botModelCandidates` 签名/注释；既有 Bot 字段与错误白名单说明一致 | 无字段漏声明/重复声明；`Model` 复用既有类型 |
| 策略一致性（双端） | `servers/agent-api/src/services/bot/gateway-model-policy.test.ts`、`servers/admin-api/src/services/gateway-model-policy.test.ts` | 共享向量：global 未定价/计费全 0/非计费有 pricing/非计费缺 pricing；provider 缺失/禁用/缺省 `isEnabled`；同名 global 不可调用遮蔽 user 不回退；disabled global 时 user 胜出；同名 user 首条不可用不回退；跨租户/跨工作区同名隔离；作用域缺失仅 global；`_id` tie-break | 两端对同一向量输出 catalog id 顺序与 rejection reason 完全一致 |
| agent-api 目录/解析 | `bot-model-catalog.test.ts`、`bot-model-resolver.test.ts`、`bot-errors` 测试、`services/model.test.ts`、`resolvers/model.test.ts` | 候选读模型范围/过滤/排序/空目录/无上下文；GraphQL 投影（`id`/`scope`/`pricing` 分→credits）、provider 预装配无 N+1；显式可见禁用模型/同名遮蔽 `winnerId` 错误码；错误码白名单与 extensions.code | 保存校验与运行时解析分类区分正确；`pricing` 单位不放大 100 倍；`botModelCandidates` 不触发逐模型 provider 查询；无缓存；无私工作区泄露 |
| agent-api 保存/运行时 | `bot-service.test.ts`、`hosted-runner.test.ts`、`bot-distill-service.test.ts`、`llm-api.test.ts` | 保存校验矩阵零写入；空默认模型自动选第一项/空目录 `MODEL_UNAVAILABLE`；404/400/402/429/5xx/未知/无 baseUrl/取消/401 重铸分类；`finally` 吊销 Key + `idling`；distill 错误不折叠 internal error；日志字段与 no-console | 会话错误消息 `content.text` 精确四类；历史保留；无悬挂 `running`；无 Key/消息正文入日志 |
| admin-api 鉴权/作用域/网关 | `gateway-model-scope.test.ts`、`billing-key-auth.test.ts`、`billing-openai.test.ts` | session/cloud_host 作用域推导与 fail-closed；`/v1/models` 与 `/chat/completions` 同口径；同名解析不回退；跨工作区/跨租户同名隔离；非计费有 pricing/user 无定价/供应商缺省启用；`account` 分支不变；401/TTL/限流不变 | 状态码/code 保持 404 `model_not_found`/400 `model_not_priced`/402/401；列表与调用一致；`owned_by/context_length/created` 不变 |
| API 集成（agent-api） | `tests/api/src/agent-api/hosted-bot-model-availability.test.ts`（API-BOTM1~12） | 候选 GraphQL、保存校验、旧 Bot 编辑、空目录、运行时解析失败、网关四类错误、状态收敛、跨工作区隔离、`API-BOT3b` 夹具回归 | 见独立 spec §4；真实 DB/agent-api + 本地口径校验 mock 网关；断言 DB 零副作用与消息原文 |
| API 集成（admin-api 真实网关） | `tests/api/src/admin-api/billing-openai-model-scope.test.ts`（API-GW1~6） | session/cloud_host `/v1/models` 与 `/chat/completions` 真实路由作用域、同名解析/不回退、fail-closed、account 回归 | 直连 admin-api HTTP；真实 DB 夹具；错误 code/status 与模型命中/未命中 |
| 既有 API 回归修复 | `tests/api/src/agent-api/workspace-project-bot.test.ts`（`API-BOT3b` 等）、`workspace-project-bot-support.ts`、`tests/api/src/admin-api/billing-gateway.test.ts`、`billing-session-key.test.ts` | global 模型补 pricing/供应商启用；mock 网关支持错误场景与口径校验；cloud_host/session 夹具补 scope；其余既有用例零回归 | `API-BOT3b` 仍选低 sortOrder global 并成功回复；mock 不再放过未登记/未定价模型；account/401/计费断言不变 |
| 前端 L1 | `apps/agent-web`：`pnpm run graphql:codegen`、`graphql:check`、`build`、`lint` | `botModelCandidates` 生成类型与查询一致性；TS strict；ESLint | 生成物与契约一致；无手改生成物 |
| 前端 L2 unit | `bot-error-messages.test.ts`、`session-model-error-messages.test.ts`、`graphql/__tests__/bot.test.ts`、`BotFormPage.test.tsx`、`BotForm.test.tsx`、`MessageItem.model-errors.test.tsx` | 错误中文映射（4 类 + `model not found` + 未知原样）；`GET_BOT_MODEL_CANDIDATES` 选择集守卫；表单候选/空态/loading-error 不归空/旧模型提示并归一 null/保存错误；MessageItem 覆盖 `{text}` 对象/JSON 字符串/纯字符串三种载荷、原文保留与仅展示映射；只读拦截不变 | 组件可访问文本与 payload 断言、无网络/状态竞态误清空；托管错误对象载荷不空白；草稿不被旧 id 污染 |
| 前端 L2 browser | 既有 `BotForm`/`MessageItem` 相关 browser 套件（如提示条/错误消息影响布局则补窄视口） | 窄视口无横向溢出、加载态/错误态可操作 | `expectNoHorizontalOverflow` 等既有断言 |
| 领域模型/文档 | 人工核对 + PR 检查 | 7 份领域模型文档与 PRD/提案/契约一致；`F0-常驻Bot/00-上下文概览.md` 编号连续 | 无重复编号；无新增口径漂移；front matter 完整 |

## 6. 数据模型与迁移执行顺序

- **集合/字段/索引**：零新增、零修改、零删除。复用既有 `models`、`providers`、`workspaces`、`sessions`、`cloudhosts`、`bots`（见提案 §4.1）。
- **admin-api 只读镜像字段（仅 schema 映射，无迁移）**：
  1. `servers/admin-api/src/models/session.ts` 增加 `workspaceId`（字段已在 `sessions` 由 agent-api/controller-api 写入）。
  2. `servers/admin-api/src/models/cloud-host.ts` 增加 `resourceWorkspaceId`（字段已在 `cloudhosts` 写入）。
  3. 不声明新索引、不运行 `syncIndexes`、不执行 backfill、不修改 `migrations/`。
- **存量数据**：
  - `bots.defaultModelId` 不迁移：存量不可用默认模型保留；编辑页提示并归一为空提交，运行时解析返回对应错误分类，按需重新选择可调用模型或改为 null。
  - `sessions.workspaceId` / `cloudhosts.resourceWorkspaceId` 历史行缺失时按 fail-closed 处理（仅 global 模型可用）；发布前只读核对缺失比例与受影响活跃 Key/容器/会话（§7.4），不做自动回填（若运营确认需补数据另走数据修复评审，不在本计划范围）。
- **迁移执行顺序**：无迁移步骤；部署顺序与代码发布一致：`admin-api` → `agent-api` → `agent-web`（见 §7.1）。
- **缓存**：不新增/不失效既有缓存；模型、供应商、定价变更实时查库生效。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查（只读）**：确认代码分支通过后端 `build`+单测、前端 `graphql:check`+`build`+`lint`+`test:unit`+`test:browser`、API 套件（含 `API-BOT3b` 修复与新增用例）且未与 E2E 并行；确认 `contracts/bot.graphql`、`contracts/billing-openai.openapi.yaml`、共享向量、7 份领域模型文档同一 PR。
2. **只读数据核对（§7.4）**：统计活跃 `cloud_host`/`session` Key 对应 `cloudhosts` 缺 `tenantId`/`resourceWorkspaceId`、`sessions` 缺 `tenantId`/`workspaceId` 的数量；统计 `bots.defaultModelId` 当前指向不可调用模型的存量数量（按新口径查询）并同步运营/客服预期。
3. **发布 `admin-api`**（先）：新镜像上线；验证 `/v1/models` 与 `/v1/chat/completions` 对既有 `account` Key 零变化；观察 401/404/400 比例与作用域缺失 warn 日志；此时 `agent-api` 旧版仍可用（Bot 候选可能仍宽松，但网关已严格拦截并返回结构化 404/400）。
4. **发布 `agent-api`**：新镜像上线（无迁移、无缓存刷新）；验证 `botModelCandidates` 查询可用、Bot 创建/更新校验生效、HostedRunner 错误分类写入；观察 `hosted.turn.model_error` 分类分布与 500 日志；此时旧 `agent-web` 仍使用 `GET_MODELS`，若提交不可用模型会被服务端拒绝并显示旧通用错误（可接受，短窗口）。
5. **发布 `agent-web`**：新前端上线；验证表单候选仅展示可调用模型、空态/旧模型不可用提示、保存错误中文提示与会话错误四类中文展示；`GET_MODELS` 仅用于名称展示。
6. **无改动子项目**：`controller-api`、`cloud-controller`、`agent-controller`、`admin-web` 无需发布；确认线上版本兼容即可。
7. **发布后回归**：抽检模型管理页/供应商管理页展示未回归；普通 ACP 会话/控制器模型切换/`account` Key 调用未回归；新建空默认模型 Bot 自动选型与不可用错误提示正确；`API-BOT3b` 与新增 API 套件验证记录归档。

### 7.2 回滚方案

- **无迁移/无数据改写**，回滚仅需回退镜像/部署与代码提交，无需数据清理或反向迁移；`bots.defaultModelId` 未被自动改写，回滚不会丢配置。
- **回滚顺序**：先回滚 `agent-web` → 再回滚 `agent-api` → 最后（如必要）回滚 `admin-api`。任一步都可独立回滚：
  - `agent-web` 回滚：旧表单使用 `GET_MODELS`，保存不可调用模型会被新 `agent-api` 以 `MODEL_UNAVAILABLE` 拒绝，旧前端兜底提示通用失败；候选展示恢复旧行为。可接受为短期应急。
  - `agent-api` 回滚：Bot 候选/保存/错误透传回到旧行为；`admin-api` 网关仍执行作用域隔离与可调用口径（仍会拦截不可调用模型），错误分类可能折叠为 `MODEL_UNAVAILABLE`（旧逻辑），不影响调用成功率。
  - `admin-api` 回滚：网关恢复无作用域旧口径（跨工作区隔离能力暂时回退，存在既有风险）；如发生需同时评估是否回滚 `agent-api`/`agent-web`，并提升监控级别；数据无损坏。
- **回滚触发条件**：model 网关 5xx/404/400 异常比例突增；托管会话大量失败；`botModelCandidates`/Bot 保存接口大面积错误；跨工作区数据泄露告警；作用域缺失导致业务不可接受的模型不可用（经产品/运营确认后先回滚 `admin-api` 或仅回滚新判定并保留日志）。
- 回滚后保留日志与告警记录，不删除已追加契约/文档提交（文档随 PR 回退一并 revert）。

### 7.3 环境变量清单

| 变量 | 状态 | 说明 |
|---|---|---|
| （新增） | 无 | 本需求不新增任何服务环境变量 |
| （变更） | 无 | 不修改 `CLOUD_HOST_MODEL_BASE_URL`、`OTEL_*` 等既有配置 |
| `CLOUD_HOST_MODEL_BASE_URL` | 既有，仅确认 | agent-api 调模型网关地址，保持不变；测试需在启动 Aspire/agent-api 前指向本地 mock 网关（见 API spec §2.2） |
| `CREDENTIAL_ENCRYPTION_KEY` | 既有，测试依赖 | admin-api 供应商凭据加解密密钥；`tests/api` 新 admin-api 作用域套件构造上游凭据时沿用同源密钥 |
| `ADMIN_API_URL` / `API_URL` / `MONGODB_URI` / `REDIS_URL` / `INTERNAL_API_TOKEN` | 既有，测试依赖 | API 集成套件既有环境变量，无新增 |

### 7.4 监控告警与发布前/后核对

- **日志字段（遵循 `contracts/observability.md`，禁止 `console.*`/variadic logger、禁止记录 Key/Authorization/请求体/prompt）**：
  - `hosted.turn.model_error`：`sessionId`、`botId`、`turnId`、`code`（`MODEL_NOT_FOUND`/`MODEL_NOT_PRICED`/`INSUFFICIENT_BALANCE`/`MODEL_UNAVAILABLE`）、`httpStatus`、`gatewayCode`、`err`；4xx 模型错误 `warn`，未知/5xx `error`。
  - 网关作用域缺失 `warn`：`billingKeyId`、`scope`（`cloud_host`/`session`）、`reason`（如 `missing_tenant`/`missing_workspace`）、`tenantId`/`workspaceId` 可用时记录；不记录 Key 明文。
  - 网关 `provider_credential_error`/`upstream_error` 既有日志保留；不新增逐模型/逐流式分片日志。
- **告警建议**：
  1. `hosted.turn.model_error{code=MODEL_UNAVAILABLE}` 或 5xx 比例在发布后 30 分钟显著高于基线；
  2. `gateway /v1/models` 或 `/chat/completions` 作用域缺失 warn 数量持续 > 0（预期应逐渐为 0；按 `billingKeyId` 聚合，不暴露 Key 明文）；
  3. `/v1/chat/completions` 404 `model_not_found`、400 `model_not_priced`、402 比例环比突增；
  4. GraphQL `createBot`/`updateBot` 出现 `MODEL_UNAVAILABLE`/`model not found` 异常峰值或 500 比例上升；
  5. `botModelCandidates` GraphQL 错误/延迟上升（P95 超出既有 GraphQL 基线阈值，项目无固定阈值时按日志错误率监控）。
- **发布前只读核对查询建议**：
  - `sessions`：非终态且关联活跃 `session` Key 的行中 `tenantId`/`workspaceId` 缺失计数；
  - `cloudhosts`：`status='RUNNING'` 且未删除行中 `tenantId`/`resourceWorkspaceId` 缺失计数；
  - `models`/`providers`：`scope='user'` 行缺 `tenantId`/`workspaceId` 计数（历史脏数据暴露面）；
  - `bots`：`defaultModelId != null` 且按新口径不在可调用目录的数量（用于客服/运营预期，不阻断发布）。
- **发布后验证**：确认无新增 `internal error` 折叠（distill/保存错误白名单生效）；确认托管会话失败后 `sessions.status='idling'` 且历史消息可读；确认 `account` Key `/v1/models` 仍只列计费定价完整 global 模型。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（主分支现状，2026-12-29）

| # | 位置 | 现状事实 | 计划处理 |
|---|---|---|---|
| F1 | `servers/agent-api/src/services/bot/bot-model-resolver.ts` | `resolveBotModel` 指定 `defaultModelId` 仅查 `Model.findOne({_id,isEnabled:true})`；未指定时 `Model.find({isEnabled:true})` + `selectDefaultBotModel`（`global→sortOrder→createdAt→_id`），不校验供应商、定价、同名遮蔽；`assertBotModelVisible` 直接复用 `resolveBotModel`。 | 由 `GatewayModelPolicy` + `BotModelCatalogService` 统一替换；保留导出函数名兼容调用点。 |
| F2 | `servers/agent-api/src/services/bot/bot-service.ts:449,611` | 创建/更新均调用 `assertBotModelVisible(input.defaultModelId)`，校验在写入前；`bot-errors.ts` 当前只有 `model not found` / `MODEL_UNAVAILABLE`（`MODEL_UNAVAILABLE` 仅在 `BOT_ERROR_CODE_SET` 中，供空默认模型运行时用），无 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` 会话分类。 | 校验改为目录校验区分两类；`BOT_ERRORS` 新增会话分类并进白名单/code set；保存错误 `model not found` 与运行时 `MODEL_NOT_FOUND` 严格区分。 |
| F3 | `servers/agent-api/src/services/bot/hosted-runner.ts:~522,~863-880` | `resolveBotModel` 位于 `runWithRequestAuth`/`runWithWorkspace` 的 `ctxLoaded` 中，异常冒泡到 catch；catch 除 Abort/402 外全部写 `MODEL_UNAVAILABLE`（`err.message==='MODEL_UNAVAILABLE' ? ... : 'MODEL_UNAVAILABLE'` 恒为同一值）；`finally` 已实现 Key 吊销与 `running→idling`。 | 接入 `classifyModelError`；`ModelResolutionError` 保真透传；日志补 `httpStatus`/`gatewayCode`；保留 Abort notice、401 重铸、`finally` 收敛。 |
| F4 | `servers/agent-api/src/services/llm-api.ts` | `streamChatCompletion` 无 catch，直接透传 OpenAI SDK 抛出错误（未显式读取/保证 `error.code` 形状）；`chatCompletion` 同理。 | 不吞不改错误；在 classifier 中按结构化字段提取并在 `llm-api.test.ts` 用本地 HTTP mock 实测确认字段可读；仅当 SDK 字段位置差异时在提取路径补全，不解析 message 文本。 |
| F5 | `servers/agent-api/src/services/bot/bot-distill-service.ts:155` | `generateProposedMemory` 在 `try` 外调用 `resolveBotModel`；错误冒泡到 resolver `toBotGraphQLError`，当前白名单未含 `MODEL_NOT_FOUND`/`MODEL_NOT_PRICED`，若抛出将折叠 `internal error`；审核待确认 #2。 | 白名单新增两码 + `ModelResolutionError.message===code` + distill 捕获映射 `createBotError(err.code)`；补单测。 |
| F6 | `servers/agent-api/src/models/model.ts`、`provider.ts` | 挂 `applyWorkspaceScope(... { shared:true, globalScopeVisible:true })`，读口径为当前工作区 ∪ 租户全局工作区 + 放行 `scope='global'`；未挂 `applyTenantScope`（依赖工作区 id 唯一性隔离租户）。 | 目录服务在该作用域上显式叠加 `tenantId`/`workspaceId` 收敛 user 模型；不改变插件/模型字段；测试夹具补齐 `tenantId` 与 `workspaceId`。 |
| F7 | `servers/admin-api/src/routes/billing-openai.ts:394-455,481-535,~500` | `/v1/models` 对 `cloud_host`/`session` 查 `Model.find(USER_MODEL_FILTER)` 无 tenant/workspace 过滤；`/chat/completions` 用户模型 `findOne` 亦无作用域条件；global 供应商判断在 `/v1/models` 为 `isEnabled !== false`，在 `/chat/completions` 为 `!provider.isEnabled`；同名 global 不可调用时不回退（现有逻辑已满足）；`account` 分支仅 global 定价完整。 | 统一 `GatewayModelPolicy` + `GatewayModelScopeResolver`；user 模型查询带 `tenantId` + `workspaceId ∈ visibleWorkspaceIds`，供应商校验统一 `exists && isEnabled !== false` 且 user 供应商位于同作用域；`account` 分支零改动。 |
| F8 | `servers/admin-api/src/middleware/billing-key-auth.ts:66-140` | `isCloudHostKeyUsable` 查询 `CloudHost` 只选 `status/deletedAt/userId/tenantId`（缺 `resourceWorkspaceId`）；`isSessionKeyUsable` 查询 `Session` 只选 `status/endedAt/userId/tenantId`（缺 `workspaceId`）；`BillingRequest.billing` 无作用域字段；查询返回 ObjectId。 | 同一次查询补取两字段并附加 `req.billingModelScope`，`tenantId`/`workspaceId` 显式 `String(...)` 或 `null` 归一为字符串；401 判定不变；不二次查库。 |
| F9 | `servers/admin-api/src/models/session.ts`、`cloud-host.ts` | admin-api 只读镜像 `Session` 缺 `workspaceId`，`CloudHost` 缺 `resourceWorkspaceId`；集合中字段已存在。 | 只补 schema 字段映射；不新增索引/写方法；不迁移。 |
| F10 | `servers/admin-api/src/models/workspace.ts` | 已有 `Workspace` 只读镜像（`tenantId`/`type`），可查 `{tenantId, type:'global'}`；无作用域插件。 | `GatewayModelScopeResolver` 显式查 `Workspace`，不新增模型/索引。 |
| F11 | `apps/agent-web/src/pages/BotFormPage.tsx`、`components/bot/BotForm.tsx` | 页面用 `GET_MODELS` 并只在失败时显示内联错误条仍渲染表单；表单用 `models.filter(m => m.isEnabled)` 渲染下拉；`useEffect` 每次 values 变化写 localStorage 草稿（`BotForm.tsx:~266`），加载中/失败若提前归零会污染草稿（审待确认 #1）。 | 改 `botModelCandidates` + `modelsLoading/modelsReady`；仅在 ready 后归一旧值；空态/不可用提示；草稿写出跟随归一值。 |
| F12 | `apps/agent-web/src/components/session/MessageItem.tsx`、`lib/bot-error-messages.ts`、`servers/agent-api/src/services/bot/hosted-runner.ts:530-550,864-880`、`services/session.ts:3630`、`services/session-sse.ts:183` | `HostedRunner` 写入并经 `mapMessage`/SSE 透传的错误消息为对象 `content: { text: 'MODEL_UNAVAILABLE' }`（`type='error'`，无 `sessionUpdate`）；`MessageItem` 的 `displayContent` 在 `acpUpdate` 无 `sessionUpdate` 时走 `default`，对对象返回 `''`、对 JSON 字符串返回原始 JSON 字符串；`bot-error-messages.ts` 有 `MODEL_UNAVAILABLE`/`INSUFFICIENT_BALANCE` 映射，缺 `MODEL_NOT_FOUND`/`MODEL_NOT_PRICED`；`MessageItem` 为普通 ACP/托管共享组件（审待确认 #4）。 | `displayContent` 提取先兼容 `{text}` 对象、`'{"text":"..."}'` JSON 字符串与存量纯字符串（`Bot not found` 等原样提取展示）；新增仅精确匹配四类的展示映射；`MessageItem` 仅对 `displayType==='error'` 展示层替换，原始 `message.content` 不改写；未知错误保持原文。 |
| F13 | `tests/api/src/agent-api/workspace-project-bot.test.ts`（`API-BOT3b`） | 手工插入两个 global 模型未带 `pricing`；local mock 网关（`workspace-project-bot-support.ts` `startBotModelMock`）不校验模型可调用性，直接回复成功，掩盖「未定价 global 不可调用」。 | 夹具补 `pricing`（计费完整）与供应商启用断言；mock 扩展错误模式与可选口径校验；新增本特性 API 套件。 |
| F14 | `servers/admin-api/src/routes/billing-openai.test.ts`（`T-BK9`/`B-7`/`T-OWN1`/`T-PRVGW1` 等） | `seedCustomModel`/`seedCloudHostKey`/`seedCloudHost` 未写 `tenantId`/`workspaceId`/`resourceWorkspaceId`；新作用域下 user 模型将被 fail-closed 排除，这些用例若不补夹具会失败。 | 按新口径补夹具（tenant/global workspace/workspaceId/resourceWorkspaceId）；新增 fail-closed/跨工作区/同名遮蔽用例；既有语义断言保持。 |
| F15 | `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md` | 上游新增第 18/19 条后原 IM 条重复使用 18/19；其余领域模型同步完整（审待确认 #5）。 | 本计划提交已顺延为 20~31（无文字语义改动）；其余 6 份文档保持上游内容，不新增口径。 |
| F16 | `servers/agent-api/src/services/model.ts:242-265`、`graphql/resolvers/model.ts:183-198`、`schemas/model.ts` | `ModelService.mapModel` 私有方法负责 `_id→id`、`providerId` 字符串化、`scope`/`workspaceId` 归一、`pricing` 整数分 `/100` 转 Float credits、时间 ISO；`modelResolvers.Model` 仅有 `providerId`（global 掩蔽 null）与 `provider`（固定 `providerService.findSummaryById(parent.providerId)`）两个字段 resolver，不消费预装配字段；直接返回 `.lean()` 文档会导致 `id` 缺失、定价放大 100 倍，且 `botModelCandidates` 选择 `provider` 会逐模型查库 N+1。 | 导出/复用 `mapModel`；`BotModelCatalogService.listCandidates()` 输出映射后对象并预装配 `provider` 摘要；`Model.provider` resolver 对 `parent.provider !== undefined`（含 null）直接返回，缺省回退旧查询；单测断言 pricing 换算与无 N+1。 |
| F17 | `docs/engineering/plan` 原方案 `validateDefaultModel`/`resolveRuntimeModel` 与 `rejected` 结构 | 原方案 `catalog()` 只查 `isEnabled:true` 会漏判「可见但禁用」模型导致保存误报 `model not found`（应为 `MODEL_UNAVAILABLE`）；`rejected` 仅按 name 记 reason 会使被未定价 global 遮蔽的 user 模型错误返回 `MODEL_NOT_PRICED`（应为 `MODEL_NOT_FOUND`），与提案 §5.2 及 API Spec API-BOTM8 矛盾。 | 显式 id 校验先以不滤 `isEnabled` 的 `Model.findOne({_id})` + 显式可见性判定；`rejected` 记录 `{reason, winnerId}`，运行时仅目标 `_id===winnerId` 且 `reason==='MODEL_NOT_PRICED'` 返回 `MODEL_NOT_PRICED`，其余不可调用/被遮蔽返回 `MODEL_NOT_FOUND`。 |

### 8.2 计划期裁决

| 编号 | 问题 | 裁决 |
|---|---|---|
| DP1 | 共享策略如何保证两端一致且不引入跨服务依赖 | 两服务各实现纯函数（包独立构建），共享 `contracts/fixtures/gateway-model-policy-vectors.json` 作为同口径回归向量；不抽公共运行时包、不新增同步 HTTP 依赖（提案 §5.1 第 7 点、D1）。 |
| DP2 | `MODEL_NOT_FOUND` 与保存错误 `model not found` 是否合并 | 不合并：保存校验维持既有 `model not found`（不泄露存在性，不带 `MODEL_*` code）；会话运行时/网关 404 使用 `MODEL_NOT_FOUND` 并带 `extensions.code`；`BOT_ERRORS` 以独立键 `modelNotFoundCode` 区分，避免白名单/前端映射互相误伤。 |
| DP3 | 同名解析「禁用 global」与「不可调用 global」区别 | 仅启用（`isEnabled=true`）global 参与同名解析：已禁用 global 不遮蔽，同名可调用 user 可胜出；已启用但供应商不可用/未定价/定价不完整的 global 胜出且名称整体不可用，不回退 user（与提案 §5.1 流程图/第 2/3 点一致）。 |
| DP4 | user 模型供应商同作用域如何落地 | 在目录/网关查询层即按调用方 `tenantId + visibleWorkspaceIds` 过滤 provider 集合（provider 不在集合等价于不存在），再交给策略；admin-api 显式过滤，agent-api 依赖 `workspace-scope` 并在目录服务显式条件兜底；缺失供应商/禁用 → 不可调用（global 报 404/model_not_found，user 报 404/model_not_found；user 无定价不报 400）。 |
| DP5 | `admin-api` 作用域缺失时 `/chat/completions` 行为 | `visibleWorkspaceIds=[]`：不查 user 模型（即使命中用户模型也按不可见 404）；global 模型仍按原口径解析与报错；`/v1/models` 仅列 global 可调用；记录 warn 日志（`billingKeyId`/`scope`/`reason`）。不返回 401（鉴权仍按既有 Key 校验）。 |
| DP6 | 编辑旧 Bot 的保存语义 | API 更新只在显式传 `defaultModelId` 时校验：传旧不可用 id → `MODEL_UNAVAILABLE`；传 `null` → 允许并清空；不传 → 保持原值不改（不阻断更新名称等字段）。前端在候选查询成功后将旧不可用值归一为空，用户确认保存默认提交 `null`。 |
| DP7 | 前端加载中/失败与草稿竞态 | `modelsReady` 仅在查询成功返回后为 true；loading/error 时保留原值、不禁用可编辑字段草稿写出；ready 后才判定旧默认模型不可用并归一；归一后草稿随值更新；避免把加载中空数组误判为无可用模型。 |
| DP8 | 会话错误映射边界 | 仅 `type='error'` 消息在渲染层对四个精确分类做中文映射；`Bot not found`、普通 ACP 报错、中文本地错误、未知英文原样显示，不套用 `botErrorMessage` 兜底；消息存储与 SSE 原值不变（便于测试/排障）。 |
| DP9 | 401 重铸与错误分类先后 | 保留首次无文本输出 401 时吊销旧 Key、重铸新 Key 重试一次；重试后仍失败才进入分类；取消在分类前处理写既有「已停止生成」notice；402 优先于 404/400。 |
| DP10 | 是否新增迁移/缓存/环境变量/工具依赖 | 全部不做；只读镜像字段映射不触发迁移；候选/作用域/网关逐请求实时查库；无缓存失效问题；部署无新配置项（D8/D10）。 |
| DP11 | 既有测试夹具修改边界 | 允许且必须修复 `API-BOT3b` 的 global 模型 `pricing` 与供应商启用；允许在 `admin-api` 既有路由测试为 cloud_host/session 用户模型夹具补作用域字段并新增 fail-closed 用例；禁止删除/弱化既有断言，禁止修改 `models`/`account` 等无关行为断言。 |
| DP12 | 领域模型文档编号清理是否属于本节点范围 | 属于审核待确认 #5 的纯排版微调；在计划提交中各顺延 `F0-常驻Bot/00-上下文概览.md` 原 IM 条目编号，无领域语义改动，不要求回写提案/PRD。 |
| DP13 | 显式 `defaultModelId` 在「可见但禁用」与「被同名上位模型遮蔽」时的保存/运行时语义 | 显式 id 先不带 `isEnabled` 查库并做显式可见性校验：不可见/不存在 → 保存 `model not found` / 运行时 `MODEL_NOT_FOUND`；可见但禁用或不在可调用目录（含被遮蔽）→ 保存 `MODEL_UNAVAILABLE`；运行时按 `rejected[name].winnerId` 区分：仅目标本身是该名称未定价/定价不完整的 global 胜出者 → `MODEL_NOT_PRICED`，其余禁用/供应商不可用/被遮蔽/下位模型 → `MODEL_NOT_FOUND`。 |

## 9. 命令参考

```bash
# 契约与生成物（agent-web）
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 后端单测与构建
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run test
pnpm --dir servers/admin-api run build
pnpm --dir servers/admin-api run test

# API 集成（仅 Aspire 编排；先启动并等待服务；不修改服务进程 env）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test -- run src/agent-api/hosted-bot-model-availability.test.ts
pnpm --dir tests/api test -- run src/agent-api/workspace-project-bot.test.ts
pnpm --dir tests/api test -- run src/admin-api/billing-openai-model-scope.test.ts
# 其余既有回归：按需串行执行；禁止与 tests/e2e 并行同一套服务
```

## 10. 验收 checklist

- [ ] **契约与向量**：`contracts/bot.graphql`（`botModelCandidates`、注释、错误白名单 `MODEL_NOT_FOUND`/`MODEL_NOT_PRICED`）、`contracts/billing-openai.openapi.yaml`（作用域/同名解析/可调用口径说明）、`contracts/llm.graphql` 注释、`contracts/fixtures/gateway-model-policy-vectors.json` 已提交；`servers/agent-api/src/graphql/schemas/bot.ts` 双写守卫通过；前端 codegen/check 通过。
- [ ] **统一口径**：agent-api 与 admin-api 两端纯策略对共享向量结果一致；`botModelCandidates` 仅返回当前工作区可见且网关可调用胜出模型，顺序为 `global → sortOrder → createdAt → _id`，输出经共享 `mapModel` 投影（`pricing` 整数分→credits 不被放大）且 provider 摘要预装配无逐模型 N+1；同名 global 不可调用不回退，已禁用 global 不遮蔽 user；user 模型不要求定价；global 非计费有 pricing 可调用、缺 pricing 或计费全 0 不可调用。
- [ ] **保存校验与旧 Bot**：`createBot`/`updateBot` 对非法/不存在/跨工作区返回 `model not found`、对可见不可调用返回 `MODEL_UNAVAILABLE`（extensions.code）且零写入；`defaultModelId=null` 允许；旧 Bot 不可用默认模型编辑时提示并归一提交 `null`/新模型；全局工作区 developer 只读拦截不变。
- [ ] **运行时与错误透传**：显式默认模型不可用/未定价、空目录、网关 404 `model_not_found`、400 `model_not_priced`、402、429/5xx/未知/无 gateway 入口分别写入对应 `AcpMessage(type='error').content.text`（`{ text: code }` 对象形态）；可见禁用模型运行时为 `MODEL_NOT_FOUND`，被同名未定价 global 遮蔽的 user 模型为 `MODEL_NOT_FOUND`（仅未定价 global 胜出者本身为 `MODEL_NOT_PRICED`）；取消 notice 与 401 重铸重试保持；失败轮次 `finally` 后会话 `idling`、历史保留、Key 吊销；`hosted.turn.model_error` 日志字段合规无敏感信息。
- [ ] **网关作用域隔离**：`admin-api` `cloud_host`/`session` Key 的 `/v1/models` 与 `/chat/completions` 用户模型限定租户当前工作区 ∪ 租户全局工作区；作用域缺失 fail-closed 仅 global；跨租户/跨工作区同名不串用；`provider.isEnabled !== false` 两端统一；`account` Key 行为与错误码/响应结构零变化；401/TTL/限流/计费与 outbox 不回归。
- [ ] **管理端零回归**：模型管理页/供应商管理页继续展示全部模型（含禁用/未定价/禁用供应商）、`models`/`modelsByProvider` 查询与 `ModelProvision`/`providers/*` 不变；`admin-web`/`controller-api`/`cloud-controller`/`agent-controller` 零改动确认。
- [ ] **前端闭环**：Bot 表单仅渲染 `botModelCandidates`（无禁用/未定价模型，保留「使用默认模型」），空候选提示；loading/error 不误清空旧值/草稿；旧默认模型不可用提示与归一提交；保存错误 `MODEL_UNAVAILABLE`/`model not found` 中文可读；`MessageItem` 正确提取 `{ text: '...' }` 对象 / `'{"text":"..."}'` JSON 字符串 / 存量纯字符串错误载荷后，对四类模型错误展示中文映射、非四类（含 `Bot not found`）原样展示，原始消息内容不被改写；模型详情/会话名称展示 `GET_MODELS` 回归正常；`GET_BOT_MODEL_CANDIDATES` 类型导出与选择集守卫通过。
- [ ] **测试与夹具**：`API-BOT3b` 已补 global 模型 `pricing` 与供应商启用并继续通过；`BotModelMock` 支持错误场景与口径校验；既有 admin-api cloud_host/session 用户模型夹具已补作用域；独立 API spec 的 `API-BOTM1~12`、`API-GW1~6` 全部通过；后端 build+单测、前端 L1/L2（unit+browser）通过；API 与 E2E 未并行。
- [ ] **数据与上线**：无迁移/无新增集合字段索引缓存环境变量；只读数据核对完成；发布顺序 `admin-api → agent-api → agent-web` 执行并记录验证；回滚方案与监控告警可执行；PR 描述列出 7 份受影响领域模型文档。
- [ ] **领域模型与文档**：7 份领域模型文档与 PRD/提案/契约/实现一致；`F0-常驻Bot/00-上下文概览.md` 编号连续；实现期发现的代码事实差异已回写本计划 §8.1 并在 PR 说明。
