---
description: 托管 Bot 模型候选、默认选型与绑定校验对齐模型网关可调用口径（Issue #942）的技术提案：统一「网关可调用模型」判定与同名解析规则、Bot 专用候选查询、admin-api 网关 cloud_host/session 凭证用户模型租户/工作区隔离、HostedRunner 模型错误分类透传与前端可读映射
type: Permanent
---

# 托管 Bot 模型列表与默认模型选型对齐模型网关可用口径 - 技术提案

**功能名称**: 托管 Bot 模型列表、默认模型选型与错误提示对齐模型网关
**关联 PRD**: [[../../product/draft/20261229-hosted-bot-model-availability.md]]
**关联 Issue**: [Deliay/z-agent-gear#942](https://github.com/Deliay/z-agent-gear/issues/942)
**技术提案版本**: v1.0
**创建日期**: 2026-12-29
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261229-hosted-bot-model-availability`
**领域模型影响**: 更新 `docs/knowledges/domain/70-模型网关/00-上下文概览.md`、`70-模型网关/01-聚合与实体.md`、`F0-常驻Bot/00-上下文概览.md`、`F0-常驻Bot/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

托管模式工作区 Bot（`runtimeMode=HOSTED` / `runtimeKind=HOSTED_TOOL_LOOP`）的模型候选列表、默认模型解析与保存校验目前只读 `models` 集合并只判断 `Model.isEnabled`，而真正发起对话时经 `CLOUD_HOST_MODEL_BASE_URL` 指向的 admin-api 模型网关（`billing-openai`）以更严格的「可调用口径」解析模型。两者不一致导致：

1. **候选与事实源不一致**：`modelService.findAll()` 仅按 `AVAILABLE_MODELS_FILTER` 过滤（`scope=user` 全量 ∪ `scope=global` 且 `isEnabled`），不校验供应商是否存在/启用，也不校验 global 模型定价是否完整；Bot 表单前端又只按 `model.isEnabled` 过滤，未使用 `provider.isEnabled`。
2. **默认选型与绑定校验不校验网关口径**：`resolveBotModel()` 指定 `defaultModelId` 时只查 `Model.findOne({_id, isEnabled:true})`；未指定时直接从 `Model.find({isEnabled:true})` 按 `scope=global` 优先 → `sortOrder` → `createdAt` → `_id` 选第一条；`assertBotModelVisible()` 复用同一解析，导致网关不可调用的模型也能保存为默认模型。
3. **网关模型解析口径更严格且当前缺少工作区隔离**：admin-api `GET /v1/models` 对 `cloud_host` / `session` Key 要求供应商启用、global 模型定价存在且计费定价完整（非计费除外）、`scope=user` 模型需启用；`POST /v1/chat/completions` 在 404 `model_not_found` / 400 `model_not_priced` 上与之同口径。但当前网关查询 `scope=user` 模型时**未带租户/工作区作用域**，存在跨工作区可见/命中风险。
4. **错误被统一折叠**：`HostedRunner` 的 catch 分支除取消与 402 外把所有异常都写成 `MODEL_UNAVAILABLE`，`model_not_found`、`model_not_priced` 等真实原因不可见。
5. **测试夹具掩盖差异**：`API-BOT3b` 插入的 global 模型未配置 `pricing`，在本地 mock 网关（不校验定价/供应商）下断言默认选中并成功回复，使差异未暴露。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 单一「网关可调用模型」判定与同名解析规则 | agent-api Bot 候选/默认选型/绑定校验与 admin-api 网关 `/v1/models`、`/chat/completions` 对 `cloud_host`/`session` 凭证使用同一判定：模型启用 + 供应商存在且启用 + global 定价存在且计费定价完整（非计费除外）+ 同名解析 global 优先且不回退；用户模型不要求定价 |
| G2 | Bot 专用候选查询与校验 | `contracts/bot.graphql` 新增 `botModelCandidates: [Model!]!` 只返回当前工作区可见且网关可调用的解析胜出模型；Bot 创建/更新保存校验与托管运行时解析复用同一候选集合；无默认模型且无可用模型时返回明确 `MODEL_UNAVAILABLE` |
| G3 | 网关用户模型租户/工作区隔离 | admin-api 对 `cloud_host`/`session` 凭证解析用户模型时限定在调用方租户当前工作区 ∪ 租户全局工作区；无法解析作用域时 fail-closed 排除用户模型；`/v1/models` 与 `/chat/completions` 同口径；`account` 凭证行为不变 |
| G4 | 托管模型错误分类透传 | `HostedRunner` 按结构化网关错误分类并写入会话错误消息：至少区分 `MODEL_NOT_FOUND`、`MODEL_NOT_PRICED`、`INSUFFICIENT_BALANCE`、兜底 `MODEL_UNAVAILABLE`；前端映射为简体中文可读原因 |
| G5 | 契约、领域模型与验证边界齐备 | 更新 GraphQL/OpenAPI 契约与 `docs/knowledges/domain`；明确分层验证边界（含真实网关口径与用例夹具修复要求），具体测试矩阵由下游实现方案展开 |

### 1.3 范围

**在范围**

- 统一「网关可调用模型」判定与按模型名的解析规则（包含 global 同名遮蔽且不回退、用户模型可见作用域、供应商启用、定价完整性）。
- `agent-api`：Bot 模型候选读模型与 GraphQL 查询；`resolveBotModel` 默认选型与运行时解析；`BotService` 创建/更新绑定校验；`HostedRunner` 模型错误分类；`llm-api` 保留/暴露网关结构化错误（status + error code）。
- `admin-api`：`cloud_host` / `session` 凭证的模型作用域解析（由 `Session` / `CloudHost` 推导租户与工作区）；`/v1/models` 与 `/chat/completions` 的用户模型查询按作用域过滤；两端统一使用同一可调用判定与同名解析；`account` 凭证保持现状。
- `agent-web`：Bot 表单默认模型切换为候选查询、空候选/旧模型不可用提示与保存错误映射；托管会话错误消息的中文可读映射。
- 契约：`contracts/bot.graphql`、`contracts/billing-openai.openapi.yaml`（以及 `contracts/llm.graphql` 注释如需同步）。
- 领域模型同步（见头部）。
- 既有 API 集成夹具与测试口径修复（`API-BOT3b` 的 global 模型补 `pricing` 与供应商启用条件；mock 网关按真实口径校验或使用真实网关验证）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 模型管理页/供应商管理页的展示与筛选逻辑；`models` / `modelsByProvider` 查询语义（模型管理仍需展示禁用/未定价模型）。
- 模型定价配置界面/API、计费公式、`productprices` 与网关 402/429/5xx 计费与限流策略变更。
- `account` 账号级 Key 的模型范围（保持仅定价完整的 global 模型）。
- 控制器/ACP 会话模型选择、`ModelProvision` 下发、`providers/*` 注入、会话内模型切换、WorkGroup 模型切换；不把 Bot 候选过滤推广到这些链路。
- 新增缓存层（不引入 Redis 缓存候选/可用性）；不新增集合、字段或数据库迁移（admin-api 只读镜像需读取既有字段，见 §4）。
- 对非模型类错误（工具超时、审批、取消等）的文案与分类改造；仅保持既有行为。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        BF["Bot 表单（创建/编辑）<br/>默认模型下拉"]
        BM["Bot 会话 / 消息流<br/>错误消息中文映射"]
        MD["模型管理页（不变）<br/>继续调用既有 models 查询"]
    end

    subgraph AgentAPI["agent-api"]
        GQL["GraphQL<br/>bots / createBot / updateBot /<br/>botModelCandidates（新增）"]
        BS["BotService<br/>创建/更新绑定校验"]
        CAT["BotModelCatalogService<br/>网关可调用模型目录<br/>（候选/默认选型/绑定/运行时解析）"]
        POL_A["GatewayModelPolicy<br/>纯判定与同名解析"]
        HR["HostedRunner<br/>托管轮次"]
        LLM["llm-api<br/>流式补全（保留 status/code）"]
        ERR["ModelErrorClassifier<br/>网关错误 → 会话错误分类"]
        OLD["既有 modelService.findAll/models<br/>（模型管理与非 Bot 场景不变）"]
    end

    subgraph AdminAPI["admin-api（模型网关 billing-openai）"]
        AUTH["billingKeyAuth<br/>Key 校验 + 作用域解析<br/>（Session/CloudHost → tenant+workspace）"]
        SCOPE["GatewayModelScopeResolver<br/>可见工作区集合<br/>（当前 ∪ 租户全局；缺失 fail-closed）"]
        POL_B["GatewayModelPolicy<br/>与 agent-api 同口径判定与同名解析"]
        MODELS["GET /v1/models"]
        CHAT["POST /v1/chat/completions"]
    end

    subgraph Data["数据与外部"]
        DB[("MongoDB<br/>models / providers / workspaces /<br/>sessions / cloudhosts / bots")]
        GW["OpenAI SDK<br/>（上游模型/供应商）"]
    end

    BF -->|"botModelCandidates"| GQL
    GQL --> CAT
    BS -->|"保存校验"| CAT
    HR -->|"运行时解析"| CAT
    CAT --> POL_A
    CAT --> DB
    HR --> LLM
    LLM -->|"session Key /chat/completions"| CHAT
    LLM --> ERR
    ERR --> HR
    HR -->|"AcpMessage(type=error)"| BM
    MD -->|"models（既有）"| OLD
    OLD --> DB

    CHAT --> AUTH
    MODELS --> AUTH
    AUTH --> SCOPE
    SCOPE --> DB
    CHAT --> POL_B
    MODELS --> POL_B
    POL_B --> DB
    CHAT --> GW
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/bot.graphql` 增量）、OpenAPI 3.0（`contracts/billing-openai.openapi.yaml` 语义补充） | 追加式查询与说明；错误状态码（400/404/402）不变，补充作用域与同名解析口径 |
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose / Vitest | `agent-api` 与 `admin-api` 各自进程内实现；纯判定模块保持同口径 |
| 数据 | MongoDB（复用 `models` / `providers` / `workspaces` / `sessions` / `cloudhosts` / `bots`） | 不新增集合/字段/索引/迁移；admin-api 只读镜像补充读取既有字段（`sessions.workspaceId`、`cloudhosts.resourceWorkspaceId`） |
| 模型调用 | 既有 OpenAI SDK 流式 Chat Completions + `BillingApiKey scope=session` | 网关错误保留 status 与结构化 error code 供上层分类 |
| 前端 | React 19 / Apollo Client v4 / Tailwind v4 / 既有 Bot 表单与会话消息组件 | 复用既有下拉、提示与错误样式；Apollo codegen 同步新查询 |
| 可观测 | pino 结构化日志 + OTel（既有） | 记录模型错误分类与网关状态码，不记录凭据/提示词正文 |

### 2.3 模块划分

| 模块 | 归属 | 职责 | 关键技术点 |
|---|---|---|---|
| `GatewayModelPolicy`（网关可调用口径） | agent-api + admin-api（同口径纯逻辑） | 判定模型是否可调用；按模型名解析唯一胜出模型；输出排序与拒绝原因 | 纯函数、无 IO/无框架依赖；不缓存；以共享契约与一致性测试向量约束两端行为一致 |
| `BotModelCatalogService` | agent-api | 基于当前工作区上下文查询模型/供应商，产出网关可调用模型目录；提供候选列表、默认选型、绑定校验、运行时解析 | 批量查供应商避免 N+1；工作区作用域由既有 `workspace-scope` 插件 + 显式条件保证；仅返回解析胜出且可调用的模型 |
| `GraphQL botModelCandidates` | agent-api | 暴露 Bot 专用候选查询 | 仅认证 + 工作区上下文；复用 `Model` 既有字段与 provider 摘要；不改 `models` 查询 |
| `BotService` 校验接入 | agent-api | 创建/更新 Bot 时校验 `defaultModelId` 属于当前网关可调用目录 | 区分「不存在/不可见」与「可见但不可调用」；拒绝时不写库 |
| `HostedRunner` + `resolveBotModel` | agent-api | 运行时解析默认模型；分类模型错误并写会话错误消息 | 显式默认模型须命中当前可调用目录；空默认模型选目录第一项；空目录 `MODEL_UNAVAILABLE`；保持 401 重铸重试、取消/超时与状态收敛 |
| `ModelErrorClassifier` / `llm-api` | agent-api | 将网关/解析错误归一为会话错误分类 | 读取结构化 `status` 与网关 `error.code`；不依赖本地化 message 文本；保留 `err` 字段日志 |
| `GatewayModelScopeResolver` | admin-api | 从 `BillingApiKey` 推导调用方租户/工作区与可见工作区集合 | `session` Key 取 `Session.tenantId/workspaceId`；`cloud_host` Key 取 `CloudHost.tenantId/resourceWorkspaceId`；缺失 fail-closed |
| 网关路由 `billing-openai` | admin-api | `/v1/models` 与 `/chat/completions` 按作用域与 `GatewayModelPolicy` 解析模型 | 两端共用作用域、候选查询、同名解析与可调用判定；`account` 分支保持原逻辑 |
| `agent-web` Bot 表单与会话错误映射 | agent-web | 表单仅展示候选、旧模型不可用提示、错误中文映射 | 不使用 `GET_MODELS` 做默认模型下拉；不改模型管理页与会话内普通模型切换 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/bot.graphql` 增量）

```graphql
extend type Query {
  # 当前工作区网关可调用的 Bot 默认模型候选：
  # - 仅当前工作区可见（当前工作区 ∪ 本租户全局工作区）的模型与平台 global 模型；
  # - 只返回按网关同名解析规则胜出且可调用的模型（模型启用 + 供应商存在且启用 +
  #   global 定价存在且计费定价完整/非计费 + 名称未被更高优先级不可调用模型遮蔽）；
  # - 排序 = 全局模型优先 → sortOrder 升序 → createdAt 升序 → _id 升序（即默认选型优先级）；
  # - 需登录且存在工作区上下文；无上下文返回 Not authenticated / workspace not found。
  botModelCandidates: [Model!]!
}
```

- `Model` 类型复用 `contracts/llm.graphql` 的既有定义（含 `id` / `providerId` / `provider` 摘要 / `name` / `isEnabled` / `sortOrder` / `scope` / `workspaceId` / `contextLength` / `pricing` 等），不新增字段。
- `Bot.defaultModelId` 语义收紧：可为 null（使用默认模型自动选型）；非 null 时必须指向当前工作区网关可调用候选。
- `createBot` / `updateBot` 的 `defaultModelId` 校验：
  - 非法 ObjectId / 不存在 / 跨工作区不可见 → GraphQL 错误 `model not found`（沿用既有文案，不泄露存在性）。
  - 当前工作区可见但不在网关可调用候选中（含禁用模型、禁用/缺失供应商、global 未定价/定价不完整、同名被遮蔽的下位模型）→ GraphQL 错误 `MODEL_UNAVAILABLE`（`extensions.code='MODEL_UNAVAILABLE'`）。
  - `updateBot.input.defaultModelId = null` 继续允许，表示清除默认模型改为自动选型。
- 既有 `models` / `modelsByProvider` 查询行为不变，模型管理页继续使用。

### 3.2 OpenAPI 契约（`contracts/billing-openai.openapi.yaml` 语义补充）

不新增路径、不改变成功响应与错误状态结构；更新 `/v1/models` 与 `/v1/chat/completions` 的说明与错误语义：

1. **`cloud_host` / `session` Key 作用域**
   - `session` Key：调用方作用域由绑定会话的 `tenantId + workspaceId` 推导。
   - `cloud_host` Key：由绑定云容器的 `tenantId + resourceWorkspaceId` 推导。
   - 用户模型可见范围 = 调用方当前工作区（若为全局工作区则仅全局工作区）∪ 该租户的全局工作区（`Workspace.type='global'`）。
   - 作用域无法解析（会话/云容器缺失工作区、租户或全局工作区）时，用户模型按不可见/不可调用处理（fail-closed）；平台 `scope=global` 模型不受影响。
   - `account` 凭证行为不变：仅返回定价完整的全局模型，不涉及用户模型作用域。
2. **可调用判定与同名解析（两端一致）**
   - 候选集：`scope=global` 且 `isEnabled=true` 的模型 ∪ 作用域内 `scope=user`（含存量缺省 scope）且 `isEnabled=true` 的模型。
   - 名称解析：先按 `name` 取启用的 global 模型（global 同名唯一）；不存在 global 时取作用域内同名用户模型中 `sortOrder` 升序 → `createdAt` 升序 → `_id` 升序第一条。**解析出的胜出模型不可调用时，该名称整体不可用，不回退到同名下位模型。**
   - 可调用条件：所属供应商存在且 `isEnabled !== false`（统一 `/v1/models` 与 `/chat/completions` 的供应商启用判定）；global 模型要求 `pricing` 对象存在且（`isBillable=false` 或 `inputPerMillion/cachedInputPerMillion/outputPerMillion` 至少一项 > 0）；用户模型不要求定价。
   - `/v1/models`：仅列出解析胜出且可调用的模型；同名去重与 `/chat/completions` 一致；`owned_by`、`context_length`、`created` 口径不变。
   - `/chat/completions`：在作用域内按上述解析规则命中模型后校验供应商与定价；全局模型供应商不可用/不存在 → `404 model_not_found`；未定价或计费定价不完整 → `400 model_not_priced`；错误响应结构与 code 不变。用户模型不计费、不要求定价。

### 3.3 错误码与会话消息契约

**会话错误消息（`AcpMessage.type='error'`，`content.text` 为稳定错误分类）**：

| 分类（`content.text`） | 触发条件 | 前端展示（简体中文） |
|---|---|---|
| `MODEL_NOT_FOUND` | 运行时解析显式默认模型不存在/不可见/被停用/供应商不可用/同名被遮蔽；或模型网关返回 `404` 且 `error.code='model_not_found'` | 当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型 |
| `MODEL_NOT_PRICED` | 运行时解析判定当前默认模型为未定价/定价不完整的 global 模型；或模型网关返回 `400` 且 `error.code='model_not_priced'` | 当前模型尚未配置完整定价，请联系管理员补全后重试 |
| `INSUFFICIENT_BALANCE` | 模型网关返回 `402`（`insufficient_quota` / `account_frozen` / `account_not_found` 等余额或账户状态错误），沿用既有 402 分类 | 账户余额不足或账户不可用，请充值或联系管理员后重试 |
| `MODEL_UNAVAILABLE` | 未配置模型网关入口；未指定默认模型且当前无可调用模型；网关 `429`/`5xx`/`upstream_error`/`provider_credential_error` 或其他未识别模型错误 | 模型不可用，请检查模型配置后重试 |

- 不新增 SSE 事件名与 `AcpMessage` 结构：继续以既有 `type='error'` 消息承载错误分类，经现有消息落库与 SSE 推送链路到达前端。
- 历史消息中已有的 `MODEL_UNAVAILABLE` / `INSUFFICIENT_BALANCE` 保持可读；前端映射表新增 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED`，未知文本保留原样并可用既有通用兜底。
- GraphQL 错误白名单（`contracts/bot.graphql` 头部注释 / `BOT_ERRORS` / 前端 `bot-error-messages.ts`）补充上述会话错误分类说明；`createBot` / `updateBot` 保持 `model not found` 与 `MODEL_UNAVAILABLE` 两种保存错误。
- 网关 `400 invalid_request` / `401 invalid_api_key` 等非模型归类错误：401 仍沿用 HostedRunner 首次重铸 Key 重试一次；其余按 `MODEL_UNAVAILABLE` 兜底，不误归类为未定价/余额不足。

### 3.4 鉴权与多租户边界

| 入口 | 鉴权 | 作用域与可见性 | 错误边界 |
|---|---|---|---|
| `botModelCandidates` | 登录用户 + `WorkspaceContext` | 当前工作区 ∪ 本租户全局工作区用户模型 + global 平台模型；`workspace-scope` 既有共享读口径 | 未认证 `Not authenticated`；无上下文 `workspace not found`；不返回其他工作区/租户模型 |
| `createBot` / `updateBot` | 同既有 Bot GraphQL（`assertWorkspaceWritable`） | 保存校验使用当前请求工作区上下文；全局工作区 developer 只读拦截不变 | 不泄露跨工作区模型存在性（统一 `model not found`） |
| `HostedRunner` 运行时解析 | 已有 `runWithRequestAuth` + `runWithWorkspace`（真实发起用户 + 会话所属工作区） | 解析与候选使用同一工作区上下文；不扩大权限 | 解析失败写对应会话错误分类 |
| 网关 `session` Key | `billingKeyAuth` 校验 Key 有效、会话未终态、归属一致 | 从 `Session` 推导 `tenantId + workspaceId`；只读该租户当前工作区 ∪ 租户全局工作区用户模型 | 作用域缺失 fail-closed 排除用户模型；401 行为不变 |
| 网关 `cloud_host` Key | `billingKeyAuth` 校验宿主 `RUNNING` 未删除及归属 | 从 `CloudHost` 推导 `tenantId + resourceWorkspaceId`；可见范围同上 | 同上 |
| 网关 `account` Key | 既有校验 | 仅全局模型，行为不变 | 不变 |
| 网关响应边界 | 既有限流/billing | 不返回 providerId/地址/凭据；`owned_by` 口径不变 | 不因作用域新增泄露其他工作区模型存在性 |

## 4. 数据模型

### 4.1 数据库（MongoDB）

**不新增集合、字段、索引或迁移**。复用既有模型：

| 集合 | 涉及字段（既有） | 用途 |
|---|---|---|
| `models` | `providerId` / `name` / `isEnabled` / `sortOrder` / `scope` / `pricing.{inputPerMillion,cachedInputPerMillion,outputPerMillion,isBillable}` / `tenantId` / `workspaceId` / `createdAt` / `_id` | 候选集查询、同名解析与可调用判定 |
| `providers` | `_id` / `isEnabled` / `scope` / `tenantId` / `workspaceId` | 供应商存在且启用判定 |
| `workspaces` | `tenantId` / `type='global'` | 求租户全局工作区 id，构造可见工作区集合 |
| `sessions` | `tenantId` / `workspaceId` / `status` / `endedAt` | 网关 `session` Key 作用域推导（admin-api 只读镜像需补齐读取既有 `workspaceId` 字段） |
| `cloudhosts` | `tenantId` / `resourceWorkspaceId` | 网关 `cloud_host` Key 作用域推导（admin-api 只读镜像需补齐读取既有 `resourceWorkspaceId` 字段） |
| `bots` | `defaultModelId` | 语义收紧为「当前工作区网关可调用模型或 null」；存量数据不迁移，运行时与编辑页按新口径处理 |

- admin-api 的 `Session` / `CloudHost` 只读镜像 schema 仅补充既有字段映射（与 agent-api 模型同步演进），不写库、不改变索引。
- 既有索引（`models` 的 `{providerId,name}`、`{tenantId,workspaceId}`，`providers` 的 `{tenantId,workspaceId,name}` 等）足以覆盖按工作区读取模型与批量按 id 读取供应商；候选规模为工作区/平台模型量级，不新增索引。

### 4.2 缓存（Redis）

- **不新增缓存**。模型候选、保存校验、运行时解析与网关解析均实时查库，保证管理员启停模型/供应商或调整定价后立即生效（与网关逐请求实时口径一致；模型下发失败不影响网关正确性）。
- 不修改既有 `CLOUD_HOST_MODEL_BASE_URL` 配置与 `BillingApiKey` 生命周期。

### 4.3 派生读模型（无集合）

| 读模型 | 字段/结构 | 说明 |
|---|---|---|
| `GatewayCallableModelCatalog` | 有序的模型条目数组：`model`（Model 文档字段）、`provider`（摘要）、解析元数据（scope、sortOrder、createdAt） | 由 `GatewayModelPolicy` 从候选模型与供应商实时计算；只含「同名解析胜出且可调用」的模型；`botModelCandidates` 直接投影为 `[Model!]!` |
| `GatewayModelScope` | `{ keyScope: 'cloud_host'\|'session', tenantId, workspaceId, visibleWorkspaceIds }` | 由 `billingKeyAuth` 阶段解析并附加到请求上下文（避免重复查库）；作用域缺失时 `visibleWorkspaceIds=[]`，用户模型被排除 |
| `ModelResolutionOutcome` | 成功：`{ modelName, modelId, scope }`；失败：`{ errorCode: 'MODEL_NOT_FOUND'\|'MODEL_NOT_PRICED'\|'MODEL_UNAVAILABLE', modelName? }` | agent-api 运行时解析与网关请求失败归一使用同一错误分类集合 |

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 网关可调用模型判定与同名解析规则

规范口径（agent-api 与 admin-api 共同遵守，以 `contracts/billing-openai.openapi.yaml` 与 `bot.graphql` 注释为契约源）：

```mermaid
flowchart TD
    A["输入：调用方作用域 S（tenantId + visibleWorkspaceIds）"] --> B["取候选：enabled global 模型 ∪ S 可见的 enabled user 模型"]
    B --> C["按名称分组：global 同名唯一；user 按 sortOrder, createdAt, _id 升序"]
    C --> D{"该名称存在 enabled global 模型?"}
    D -->|是| E["胜出者 = global 模型（同名 user 不再参与）"]
    D -->|否| F{"存在 enabled user 模型?"}
    F -->|否| G["该名称无候选"]
    F -->|是| H["胜出者 = 排序第一条 user 模型"]
    E --> I{"胜出者供应商存在且 isEnabled !== false?"}
    H --> I
    I -->|否| J["名称不可用（不回退同名下位候选）"]
    I -->|是| K{"胜出者是否 global?"}
    K -->|否| L["可调用（user 模型不要求定价）"]
    K -->|是| M{"pricing 对象存在?"}
    M -->|否| N["名称不可用（model_not_priced）"]
    M -->|是| O{"isBillable === false?"}
    O -->|是| L
    O -->|否| P{"三项单价至少一项 > 0?"}
    P -->|否| N
    P -->|是| L
    L --> Q["进入可调用目录（输出排序：global 优先 → sortOrder → createdAt → _id）"]
```

**规则细节**

1. **作用域**：`scope=global` 模型全平台可见（权限模型已放行）；`scope=user`（含存量缺省 scope）模型必须满足 `tenantId = S.tenantId` 且 `workspaceId ∈ S.visibleWorkspaceIds`。global 工作区上下文 `visibleWorkspaceIds` 仅含自身；普通工作区为 `[当前工作区, 租户全局工作区]`。作用域无法解析时 `visibleWorkspaceIds=[]`（fail-closed，仅 global 模型）。
2. **名称优先级**：按模型 `name` 精确匹配；启用 global 模型优先于同名 user 模型；同名 user 模型按 `sortOrder asc, createdAt asc, _id asc` 取第一条。只考虑 `isEnabled=true` 的模型；已禁用 global 不遮蔽同名可调用 user 模型。
3. **不回退**：胜出者若供应商不可用/不存在或 global 定价不完整，该名称整体不再考虑下位同名模型，且表现为不可见（`/v1/models` 不列出、Bot 候选不返回、调用返回 404/400）。
4. **可调用判定**：
   - 供应商：必须存在且 `isEnabled !== false`（统一当前 `/v1/models` 的 `!== false` 与 `/chat/completions` 的 `!provider.isEnabled` 差异，二者收敛到 `GatewayModelPolicy`）；用户模型供应商应与其模型处于同一可见作用域。
   - 模型：`isEnabled === true`（查询条件已保证）。
   - global 定价：`pricing` 必须是对象；`isBillable === false` 直接视为可调用（无需单价 > 0）；否则 `inputPerMillion` / `cachedInputPerMillion` / `outputPerMillion` 至少一项 > 0。缺失 `pricing` 或计费全 0 视为未定价/定价不完整。
   - 用户模型：不要求 `pricing`。
5. **排序**：可调用目录统一按 `scope=global 优先（0/1） → sortOrder 升序（缺省 0） → createdAt 升序（缺省 0） → _id 升序` 排序；该顺序同时是 Bot 候选下拉顺序与未指定默认模型时的选型顺序。
6. **仅输出胜出模型**：同名下位模型即使自身可调用（如 provider 不同）也不进入候选——因为网关按名称解析永远命中胜出者，允许选择下位模型 ID 会导致「选的是 A 实际调用 B」。
7. **一致性保障**：agent-api 与 admin-api 使用同一规则实现为无 IO 的纯策略模块（各自包内，因服务独立构建），以同一组共享测试向量（覆盖下述边界）约束两端结果一致；不新增跨服务同步 HTTP 依赖：
   - global 未定价 / 计费全 0 / 非计费有 pricing / 非计费缺 pricing；
   - provider 缺失 / `isEnabled=false` / 全局 vs 用户模型；
   - 同名 global 不可调用 + 同名可调用 user（不得返回 user）；同名 global 已禁用 + 同名可调用 user（返回 user）；
   - 同名 user 两个 provider 第一条不可用（整体不可用，不回退第二条）；
   - 跨租户/跨工作区同名 user 互不影响；作用域缺失仅剩 global；
   - 排序 tie-break 确定性（`_id` 兜底）。

### 5.2 agent-api：Bot 模型候选、默认选型与绑定校验

- **候选读模型**：`BotModelCatalogService` 在当前 `WorkspaceContext` 下读取候选模型（`Model` 的 `workspace-scope` 共享读口径已注入 `workspaceId ∈ [当前, 租户全局]` 且放行 `scope=global`，再叠加 `isEnabled:true` 与 `scope` 条件）与批量供应商状态，交给 `GatewayModelPolicy` 得出可调用目录；不返回被过滤原因或他工作区信息。
- **`botModelCandidates`**：直接返回可调用目录投影的 `Model` 列表（按默认选型优先级排序）；需要 provider 摘要时按既有 `Model.provider` 字段解析口径批量装配，避免 N+1。
- **保存校验**：`BotService.create` / `update` 当 `input.defaultModelId` 非空时调用目录校验：
  - 非 ObjectId 或不在当前工作区可见 `models` 集合 → `model not found`；
  - 可见但不属于可调用目录（含被遮蔽下位模型、供应商禁用、未定价、禁用模型）→ `MODEL_UNAVAILABLE`；
  - 校验失败在任何 Bot 写入之前返回；`defaultModelId=null` 允许。
- **运行时解析 `resolveBotModel(defaultModelId)`**（同一目录口径）：
  - `defaultModelId` 非空：按当前工作区可见模型定位；不存在/不可见 → `ModelResolutionError('MODEL_NOT_FOUND')`；若存在但不在可调用目录 → 按策略给出的原因分类：胜出名称为 global 定价不完整 → `MODEL_NOT_PRICED`，其余（禁用/供应商不可用/被遮蔽）→ `MODEL_NOT_FOUND`。成功则返回 `{id, name, providerId, scope}` 供 `HostedRunner` 以 `name` 请求网关。
  - `defaultModelId` 为空：取可调用目录第一项；目录为空 → `ModelResolutionError('MODEL_UNAVAILABLE')`。
  - 显式默认模型解析成功但请求前配置再次变化：以网关实时响应为准，再由 `ModelErrorClassifier` 归类。
- **兼容既有导出语义**：`assertBotModelVisible` 收敛为绑定校验（如需保留导出名，其内部改为目录校验）；`selectDefaultBotModel` 纯函数保留/扩展为仅接收已判定可调用的候选（或由目录层过滤后再选），既有单元测试按新口径更新。

### 5.3 admin-api：作用域解析与网关两端统一

- **作用域解析（`billingKeyAuth` 请求上下文）**：
  - `session` Key：在既有会话校验查询中一并读取 `workspaceId`（只读镜像补字段），得到 `tenantId + workspaceId`；
  - `cloud_host` Key：在既有云容器校验查询中一并读取 `tenantId + resourceWorkspaceId`（只读镜像补字段），得到 `tenantId + workspaceId`；
  - 通过 `Workspace.findOne({ tenantId, type: 'global' })` 求租户全局工作区 id；普通工作区可见集为 `[workspaceId, globalWorkspaceId]`，调用方本身为全局工作区时为 `[globalWorkspaceId]`（即自身）；若查询不到全局工作区，可见集仅 `[workspaceId]`；
  - 缺失 `tenantId` 或 `workspaceId`（含历史行）→ `visibleWorkspaceIds=[]`；`account` Key 不解析用户模型作用域。
  - 作用域作为请求级值传入路由，避免 `/chat/completions` 二次查询会话/容器。
- **`/v1/models`（`cloud_host` / `session`）**：`GatewayModelPolicy` 在作用域内取候选 → 解析胜出者 → 过滤可调用 → 按既有 `owned_by` / `context_length` / `created` 口径输出；不再先按 `seen` 去重再跳过（改为先解析胜出者再判定，语义等价且避免下位模型等逻辑分叉）。
- **`/v1/chat/completions`**：
  - global 模型解析保持「`scope=global, name, isEnabled=true`」，命中后校验供应商与定价（错误码仍 `404 model_not_found` / `400 model_not_priced`）；
  - 用户模型查询增加 `tenantId` 与 `workspaceId: { $in: visibleWorkspaceIds }` 条件，排序 `{sortOrder:1, createdAt:1, _id:1}`；
  - 供应商校验统一 `provider && provider.isEnabled !== false`（并校验用户模型供应商位于同作用域），定价判定统一策略；不满足即按现有错误码返回；
  - 无命中时保持 `404 model_not_found`；`account` Key 分支完全不进入用户模型解析。
- **计费与限流**：模型判定通过后沿用既有预扣费、账户冻结、限流与 outbox 链路，不改计费金额/口径。

### 5.4 HostedRunner 模型错误分类与透传

```mermaid
sequenceDiagram
    participant U as 用户
    participant HR as HostedRunner
    participant CAT as BotModelCatalogService
    participant GW as 模型网关（admin-api）
    participant DB as AcpMessage / SSE
    participant W as agent-web

    U->>HR: 发送消息
    HR->>CAT: resolveBotModel(bot.defaultModelId)
    alt 无可调用模型 / 解析失败
        CAT-->>HR: ModelResolutionError(MODEL_UNAVAILABLE / MODEL_NOT_FOUND / MODEL_NOT_PRICED)
        HR->>DB: type=error text=对应分类
    else 解析成功
        CAT-->>HR: resolved model name
        HR->>GW: POST /v1/chat/completions（session Key）
        alt 网关拒绝
            GW-->>HR: HTTP status + error.code
            HR->>HR: ModelErrorClassifier → 错误分类
            HR->>DB: type=error text=MODEL_NOT_FOUND / MODEL_NOT_PRICED / INSUFFICIENT_BALANCE / MODEL_UNAVAILABLE
        else 网关成功
            GW-->>HR: 流式响应
            HR->>DB: 正常消息/usage
        end
    end
    DB-->>W: 既有 SSE / 历史消息
    W->>W: 错误分类 → 简体中文可读提示
    HR->>HR: finally 吊销 session Key、会话状态收敛 idling
```

- **`llm-api` 错误保真**：OpenAI SDK 抛出的错误保留 `status` 与网关响应中的 `error.code`（结构化字段）；`streamChatCompletion` 不吞掉/改写这两项。若缺少结构化 `code`，仅以 `status` 作为有限兜底（`402` → `INSUFFICIENT_BALANCE`），不解析本地化 `message` 文本。
- **分类优先级**：
  1. 取消（`AbortError` / `APIUserAbortError`）→ 维持既有「已停止生成」notice；
  2. `InsufficientBalanceError` 或 `status===402` → `INSUFFICIENT_BALANCE`（保持既有行为与 401 重铸不受影响）；
  3. `status===404` 且 `code==='model_not_found'` → `MODEL_NOT_FOUND`；
  4. `status===400` 且 `code==='model_not_priced'` → `MODEL_NOT_PRICED`；
  5. 解析阶段错误（`ModelResolutionError`）按自身分类直接透传；
  6. 无 baseUrl、网关 429/5xx/`upstream_error`/`provider_credential_error`、未识别错误 → `MODEL_UNAVAILABLE`。
- **日志与状态**：错误日志记录固定字段（`sessionId`、`botId`、`turnId`、`code`、`httpStatus`、`gatewayCode`、`err`），不记录 API Key/请求头/prompt 正文；`finally` 既有吊销 Key、释放轮次锁与 `running → idling` 收敛不变，保证不残留运行中会话。
- **401 重铸**：首次 stream 401 时沿用既有 revoke + 新铸造 session Key 重试一次；分类发生在重试之后，不改变重试语义。

### 5.5 agent-web：表单候选、旧绑定提示与错误可读映射

- **Bot 表单默认模型**：
  - 创建/编辑页改为查询 `botModelCandidates`（不再用 `GET_MODELS` 过滤 `isEnabled`）；下拉直接渲染服务端候选顺序，仅保留「使用默认模型」空选项；无候选时展示空态提示（如「当前工作区没有可用模型，请检查模型与供应商配置」），不展示禁用/未定价模型。
  - 编辑态：若 Bot 已保存的 `defaultModelId` 不在候选列表中，记录为「旧默认模型不可用」，表单值归一到空（「使用默认模型」）并展示提示条/字段提示，提醒用户重新选择或确认改为使用默认模型；保存时按归一后的值提交（用户选择新模型则提交新 id，否则提交 null）。
  - 保存错误：沿用 `botErrorMessage` 映射表，补充/确认 `MODEL_UNAVAILABLE`（模型当前不可用/网关不可调用，请重新选择模型）与 `model not found`（模型不存在或无权访问）可读文案。
- **Bot 详情/会话顶栏默认模型名称展示**：可继续使用既有 `GET_MODELS` 仅做 id→名称展示（不影响模型管理数据源）；不可用模型名称仍可显示（不误报可用）。
- **会话错误消息**：
  - 在消息渲染层（错误消息展示路径）或统一错误映射工具中将 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE` 映射为简体中文可读原因与建议；保持消息文本原样作为机器可测分类（映射只影响展示，不回写/修改消息内容）。
  - 未知错误文本保持现有展示兜底；不引入 `dangerouslySetInnerHTML`。
- **不受影响**：模型管理页、供应商管理页、会话内普通模型切换器仍使用既有查询与逻辑。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 选项对比与理由 |
|---|---|---|
| D1 | agent-api 侧按本地数据实时计算「网关可调用模型目录」，不把模型网关 `/v1/models` 作为 Bot 表单每次请求的直接数据源 | 选项 B（表单直接调网关 `/v1/models`）需要额外铸造/传递 `session` Key 与上下文、网关返回仅含名称/owned_by/context_length 而丢失 `Model.id`、定价与工作区归属，且带来同步网络依赖；选项 A（本地同口径判定）保持 GraphQL 单请求、无额外凭据面、可返回 Model 字段。通过统一规则 + 共享测试向量 + 网关端同口径收敛来消除漂移风险 |
| D2 | 新增 `botModelCandidates` 查询而非修改既有 `models` | 模型管理页需要看到禁用、未定价、禁用供应商模型以便修复；改 `models` 会破坏管理能力与既有消费方。新增 Bot 专用查询语义清晰、向后兼容 |
| D3 | 同名解析按「名称胜出者」过滤并不回退 | 直接镜像网关调用按名称解析的行为；若按单个模型可调用性过滤，会出现列表可选下位同名模型但实际调用命中上位不可用模型或调用到不同供应商模型的偏差 |
| D4 | 网关对 `cloud_host`/`session` 用户模型按租户 + 工作区作用域隔离，缺失作用域 fail-closed | 消除 cross-workspace 读取/命中风险，使网关可见集与 Bot 候选一致；`account` Key 仅用 global 模型不受影响；fail-closed 避免历史脏数据放大权限 |
| D5 | 网关作用域在鉴权阶段随既有 Session/CloudHost 查询一并解析 | 避免路由层重复查库；`billingKeyAuth` 已经加载会话/容器用于可用性校验，补充读取既有 `workspaceId`/`resourceWorkspaceId` 即可 |
| D6 | 错误分类使用结构化 `status` + `error.code`，不在服务端解析本地化 message | SDK 错误 message 随语言/版本变化；结构化字段稳定。仅在 `402` 保留既有状态码兜底以兼容 401/402 既有行为 |
| D7 | 会话错误消息继续复用 `AcpMessage(type=error).content.text` 稳定分类，不新增 SSE 事件或消息类型；中文可读映射放前端展示层 | 保持消息存储/SSE/历史消息/测试兼容，分类可机读且展示可演进；避免扩消息协议与数据库结构 |
| D8 | 不新增缓存 | 与网关「逐请求实时查库」口径一致；模型/供应商变更立即生效；避免缓存失效窗口与额外 Redis key |
| D9 | 供应商启用判定统一为 `exists && isEnabled !== false`（两端一致） | 消除当前 `/v1/models`（`!== false`）与 `/chat/completions`（`!provider.isEnabled`）对缺省值的细微分歧；Mongoose 默认 true 下行为等价，规则由单一策略模块表达 |
| D10 | 不修改模型定价配置/计费规则、不新增集合字段迁移 | 本需求只解决「可选/可保存/可调用」口径与错误可读性；既有 admin 定价能力与计费链路保持不变，admin-api 只读镜像补读既有字段即可 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `agent-api` 与 `admin-api` 的 `Model` / `Provider` 模型定义同步演进 | 两服务同集合镜像，策略字段一致；不新增字段 |
| 依赖 | `admin-api` 只读镜像 `Session` 需包含 `workspaceId`，`CloudHost` 需包含 `resourceWorkspaceId` | 字段在 `agent-api` 模型与集合中已存在；admin-api 只读模型补充字段映射，双服务同 PR |
| 依赖 | `admin-api` 既有 `Workspace` 模型查询租户全局工作区 | `type='global'` 每租户唯一；缺失时可见集退化并记录告警 |
| 依赖 | OpenAI SDK 错误对象保留 `status` 与网关 `error.code` | 下游实现需在 `llm-api` 保留/归一为结构化错误；无法取得结构化 `code` 时按 status 有限兜底 |
| 依赖 | 既有 Bot 表单/会话消息组件与错误映射工具 | 复用现有 UI 规范、字号/语义色 Token、`botErrorMessage` 口径 |
| 约束 | 契约先行 | 下游实现前先更新 `contracts/bot.graphql` 与 `contracts/billing-openai.openapi.yaml`；两端策略实现与契约一致 |
| 约束 | 不返回/记录敏感信息 | 候选响应不暴露 provider 地址/凭据；日志不记录 Key、headers、prompt；`no-console` 守卫与 `contracts/observability.md` 适用 |
| 约束 | 领域模型同分支同一 PR | 按 `common-rules.md` Domain Model Sync 更新 §头部列出的 7 份文档 |
| 约束 | 既有测试基线修正 | `API-BOT3b` 夹具补 `pricing` 与供应商启用；mock 网关需按真实口径校验或新增使用真实 admin-api 网关口径的验证 |
| 约束 | 不改其他模型消费面 | 模型管理页/`models` 查询、`ModelProvision`、`providers/*`、会话内模型切换、WorkGroup 模型切换保持既有逻辑 |

## 7. 非功能需求

### 7.1 性能

- `botModelCandidates` 在单次请求内批量读取工作区/平台模型（按既有索引）与相关供应商（一次 `$in` 批量查询，不按模型逐个查询），在常见规模（单工作区几十个模型）下不增加明显等待。
- 运行时解析复用一次模型+供应商读取产出目录，不额外请求网关做探测；模型调用失败只增加一次本地分类，不引入额外网络往返。
- 网关作用域解析复用 `billingKeyAuth` 已加载的会话/容器对象，避免重复查询；租户全局工作区查询可按请求内复用（不跨请求缓存），/chat/completions 与 /v1/models 开销可控。
- 不新增缓存与后台轮询，无缓存失效/抖动问题。

### 7.2 安全

- 严格租户 + 工作区隔离：所有用户模型查询均限定 `tenantId` 与可见 `workspaceId` 集合；全局工作区上下文只可见自身；作用域缺失 fail-closed。
- GraphQL 候选与保存校验仅返回/接受当前工作区可见模型；跨工作区/他人/不存在模型统一 `model not found`，不泄露存在性。
- 模型网关 `owned_by`、错误响应继续保持不暴露 providerId/地址/凭据；错误分类与日志不记录 API Key、鉴权头、请求体正文。
- 不弱化既有 `assertWorkspaceWritable`、会话 Key 归属校验、CloudHost 归属校验与全局工作区只读拦截。

### 7.3 可观测性

- 遵循 `contracts/observability.md` 与 `common-rules.md` 日志规范：结构化单行 JSON、变量进字段、错误对象进 `err` 字段、禁止 `console.*` 与 variadic logger 调用。
- 关键日志事件（低频）：
  - `hosted.turn.model_error` `warn/error`：`sessionId`、`botId`、`turnId`、`code`（会话错误分类）、`httpStatus`、`gatewayCode`、`err`；
  - 网关作用域缺失（`session`/`cloud_host` 缺租户/工作区）`warn`：`billingKeyId`、`scope`、`reason`（不记录 Key 明文）；
  - 候选/保存校验拒绝可沿用请求日志与 GraphQL 错误，不新增高频 span。
- 不新增按模型候选逐条、按网关流式分片或按请求轮询的日志；现有 trace 传播不变；不记录模型定价明细以外的敏感内容（定价本身非敏感，但无需逐行打印）。

### 7.4 可靠性、兼容性与降级

- 模型/供应商/定价变更实时生效，无需缓存失效；网关是最终权威，即使候选读取后配置变化，调用端仍按真实错误返回可读分类。
- 既有 Bot 数据无需迁移：存量不可用 `defaultModelId` 在编辑页提示、运行时返回对应错误分类；改为 null 或新可调用模型后恢复。
- `account` Key、普通 ACP/控制器会话、模型管理、模型下发、计费 outbox 与余额扣费链路零变更。
- 全局工作区 developer 只读权限、Bot 会话个人归属与 `HostedRunner` 入口校验保持现状；历史错误消息兼容展示。

## 8. 项目结构

> 仅描述模块/包级职责边界；文件级改动清单由下游「实现方案」节点负责。

```
contracts/
├── bot.graphql                          # 新增 botModelCandidates；defaultModelId 校验与错误/会话分类说明
└── billing-openai.openapi.yaml          # /v1/models 与 /chat/completions 作用域、同名解析与可调用口径说明

servers/agent-api/src/
├── services/                            # 网关可调用模型策略纯逻辑（与 admin-api 同口径）
├── services/bot/                        # BotModelCatalogService：候选/默认选型/绑定校验/运行时解析
├── graphql/                             # botModelCandidates 查询与 resolver（复用 Model 类型）
└── services/bot/（托管运行）              # HostedRunner 错误分类接入；llm-api 保留结构化 status/code

servers/admin-api/src/
├── middleware/                          # billingKeyAuth 作用域附加（复用已有 Session/CloudHost 查询）
├── models/                              # Session / CloudHost 只读镜像补读既有 workspace/resourceWorkspaceId
├── services/                            # 网关可调用模型策略纯逻辑 + 作用域解析
└── routes/                              # billing-openai /v1/models 与 /chat/completions 统一接入策略

apps/agent-web/src/
├── graphql/                             # 新增 botModelCandidates 查询文档与 codegen 产物
├── pages/ + components/bot/             # Bot 表单改用候选查询、空态与旧模型不可用提示、错误映射
├── components/session/                  # 会话错误消息中文可读映射接入
└── lib/                                 # 错误文案映射表补充

docs/
├── product/draft/20261229-hosted-bot-model-availability.md
├── engineering/proposals/20261229-feat-hosted-bot-model-availability.md
└── knowledges/domain/                   # 按头部「领域模型影响」同步更新
```

## 9. 验证策略（分层职责，测试矩阵由下游实现方案展开）

> 本节仅界定分层责任与必须覆盖的行为边界；具体用例矩阵、测试落点与执行计划由下游「实现方案」节点负责。

| 层级 | 对应防线 | 本方案必须验证的行为边界 |
|---|---|---|
| 契约与策略一致性 | 契约评审 + 双端纯策略单测（共享向量） | `GatewayModelPolicy` 在 agent-api 与 admin-api 对同一组输入产生相同结果：global 未定价/计费全 0/非计费有 pricing/非计费缺 pricing；provider 缺失/禁用；同名 global 不可调用遮蔽同名可调用 user；同名 global 禁用时 user 可被解析；同名 user 排序首条不可用不回退；跨租户/跨工作区隔离；作用域缺失 fail-closed；排序 tie-break 确定性 |
| agent-api 单元 | BotModelCatalog / resolver / BotService / HostedRunner / llm-api | 候选只含可调用胜出模型且顺序即默认选型顺序；空目录返回 `MODEL_UNAVAILABLE`；保存校验区分 `model not found` 与 `MODEL_UNAVAILABLE` 且失败不写库；运行时显式默认模型不可用返回对应分类；`HostedRunner` 对 404 `model_not_found`、400 `model_not_priced`、402、未知/5xx、无 baseUrl、取消、401 重铸的映射与状态收敛；日志字段与 `no-console` |
| admin-api 单元与路由测试 | billing-openai / 作用域 / 鉴权 | `/v1/models` 与 `/chat/completions` 对 `session`/`cloud_host` 可见范围一致且工作区隔离；跨租户/跨工作区同名用户模型不出现不命中；缺工作区 fail-closed 仅 global；`account` Key 行为不变；错误状态码/错误码（404 `model_not_found`、400 `model_not_priced`、402）保持；401 会话/宿主失效行为不变 |
| API 集成（`tests/api`） | `agent-api` + `admin-api` 真实链路 | 覆盖「global 未定价/定价不完整」「供应商禁用」不被 Bot 候选/默认选型/保存接受；托管对话在真实 admin-api 网关口径（或与网关一致的过滤夹具/真实网关实例）下分别命中 `model_not_found`、`model_not_priced`、`INSUFFICIENT_BALANCE` 并写入对应会话错误分类与收敛 `idling`；跨工作区同名用户模型隔离；**既有 `API-BOT3b` 夹具补 `pricing` 与供应商启用条件**；mock 网关补真实口径校验或另用真实网关验证 |
| 前端 L1/L2（`agent-web`） | codegen 契约门禁 + 单元/组件测试 | `graphql:check` / `tsc` 通过；Bot 表单仅渲染候选查询结果、无候选空态、旧默认模型不可用提示与归一提交、保存错误中文映射；会话错误消息四类中文可读映射与历史 `MODEL_UNAVAILABLE` 兼容；模型管理页仍使用 `GET_MODELS` 无回归 |
| 领域模型与文档 | Domain Model Sync 检查 | 头部列出的 7 份领域模型文档与 PRD/proposal 在同一分支同一 PR 更新，描述与契约/代码一致 |

## 10. 验收标准

- [ ] **统一模型口径**：托管 Bot 的模型候选列表、默认模型解析与 Bot 绑定校验使用与模型网关（`cloud_host`/`session`）一致的网关可调用口径（模型启用 + 供应商存在且启用 + global 定价存在且计费定价完整/非计费；当前工作区可见；同名解析 global 优先且不回退）；候选仅返回解析胜出且可调用的模型。
- [ ] **表单与保存**：Bot 表单不再展示/允许保存网关不可调用模型；`defaultModelId` 为空时只在可调用模型中选择；没有任何可调用模型时明确返回 `MODEL_UNAVAILABLE`；编辑旧 Bot 遇到不可用默认模型有明确提示与重新选择引导；跨工作区模型不可见、不可保存。
- [ ] **网关隔离**：`cloud_host`/`session` 凭证的 `/v1/models` 与 `/chat/completions` 用户模型限定租户当前工作区 ∪ 租户全局工作区，作用域缺失 fail-closed；`account` 凭证行为不变；两端与 Bot 候选口径一致。
- [ ] **错误透传**：`HostedRunner` 至少区分 `MODEL_NOT_FOUND`、`MODEL_NOT_PRICED`、`INSUFFICIENT_BALANCE`，不再把所有模型错误统一折叠为 `MODEL_UNAVAILABLE`；未知/无可用模型/无网关入口仍兜底 `MODEL_UNAVAILABLE`；会话失败后收敛回空闲、不残留运行中状态；前端展示简体中文可读原因与建议。
- [ ] **测试与夹具**：覆盖 global 未定价/定价不完整与供应商禁用模型不被 Bot 列表/默认选型/保存接受；使用真实 admin-api 网关口径或与网关一致的过滤夹具验证；`API-BOT3b` 夹具补充 `pricing` 与供应商启用；覆盖跨工作区隔离与四类错误映射；具体测试矩阵由下游实现方案展开。
- [ ] **契约与领域模型**：`contracts/bot.graphql` 与 `contracts/billing-openai.openapi.yaml` 已按 §3 更新；头部列出的 7 份领域模型文档已同步并在同一分支、同一 PR 提交；日志、安全与多租户边界满足 §7。
- [ ] **零回归**：模型管理/供应商管理、`models` 查询、既有 Bot CRUD/记忆/会话/队列/审批、模型下发与 `providers/*`、普通/控制器会话模型逻辑不回归。

## 11. 相关文档

- [[../../product/draft/20261229-hosted-bot-model-availability.md]] — 产品方案（PRD）
- [Issue #942](https://github.com/Deliay/z-agent-gear/issues/942) — 需求来源
- [[20261224-feat-workspace-project-bot.md]] — 常驻 Bot 与托管工具循环技术提案（既有 Bot/模型解析基线）
- [[../../knowledges/domain/70-模型网关/00-上下文概览.md]] — 模型网关领域模型（网关可调用口径与作用域）
- [[../../knowledges/domain/70-模型网关/01-聚合与实体.md]] — 网关可调用模型读模型
- [[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]] — 常驻 Bot 领域模型（默认模型与错误分类）
- [[../../knowledges/domain/F0-常驻Bot/01-聚合与实体.md]] — Bot 聚合与错误口径
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync、日志与可观测性）
- [[../backend-rules.md]] — 后端开发规范
- [[../frontend-rules.md]] — 前端开发规范（GraphQL codegen、UI 与错误提示）
- [contracts/bot.graphql](../../../contracts/bot.graphql) — Bot GraphQL 契约
- [contracts/llm.graphql](../../../contracts/llm.graphql) — Model 类型契约
- [contracts/billing-openai.openapi.yaml](../../../contracts/billing-openai.openapi.yaml) — 模型网关 OpenAPI 契约
