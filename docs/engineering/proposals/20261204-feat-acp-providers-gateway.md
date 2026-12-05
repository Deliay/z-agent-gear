---
description: ACP 能力演进 Phase 2 提案——providers/* 对接平台模型网关：ACP v2 providers/* 协议映射契约、会话级网关代理凭证、注入与回退机制、动态同步链路、能力快照扩展与灰度开关的技术设计（不含实施步骤）
type: Permanent
---

# ACP 能力演进 Phase 2：providers/* 对接平台模型网关 - 技术提案

**功能名称**: providers/* 对接平台模型网关（标准协议动态接入统一模型网关）
**关联 PRD**: `docs/product/draft/20261204-acp-providers-gateway.md`
**关联 Issue**: Deliay/z-agent-gear#685
**技术提案版本**: v1.0
**创建日期**: 2026-12-04
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261204-acp-providers-gateway`
**领域模型影响**: `docs/knowledges/domain/70-模型网关/00-上下文概览.md` + `01-聚合与实体.md`（GatewayProviderSpec 注入载荷、会话级网关代理 Token、注入/动态同步链路）、`50-会话与交互/00-上下文概览.md`（`acp:providers:sync` 领域事件、`Session.modelAccessMode`）、`30-控制器/00-上下文概览.md`（能力矩阵 20→21、适配器 providers/* 封装）、`80-计费与计量/01-聚合与实体.md`（BillingApiKey scope=session）、`01-通用语言-术语表.md`（新术语）、`02-上下文地图.md`（集成事件与下发链路）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#685](https://github.com/Deliay/z-agent-gear/issues/685)（Phase 2，总调研 #623，前置 #644 已合并）要求落地 ACP v2 **`providers/*`** 协议能力对接平台统一模型网关。现状的模型供应商配置注入依赖按 Agent 定制的本地配置文件/环境变量同步（`harness/` 下的 `model-providers.ts` / `model-credentials.ts` / `opencode-config.ts` / `dsh-config.ts`），耦合度与维护成本随 Agent 数量线性增长，运行期配置变更需重建配置甚至重启会话。

**术语澄清（口径陷阱，见 70-模型网关）**：Issue 中「统一模型网关（gateway-proxy）」实际指 **OpenAI 兼容模型网关入口**（admin-api `billing-openai` 路由：`/v1/models`、`/v1/chat/completions`，计费/审计/鉴权闭环所在）；`routes/gateway-proxy.ts` 与 `gateway-relay.ts` 是**控制器端口映射代理**，与模型路由无关，本期不触达。

ACP `providers/*`（`providers/list` / `providers/set` / `providers/disable`）允许 ACP 客户端（平台侧）通过标准协议向 Agent 动态下发与管理模型 Provider（Base URL、鉴权凭证、可用模型列表）。平台可借此把「统一模型网关」作为 Provider 直接注入 Agent，替代私有配置文件改写。

### 1.2 目标

1. 定义平台 `Provider` / `Model` / `ModelProvision` / 模型网关入口到 ACP `providers/*` 载荷的**标准映射模型**（含 OpenAI / Anthropic / Gemini 协议族适配位）。
2. 设计**会话级网关代理 Token** 凭证方案：上游真实 API Key 永不出模型网关、不落盘 Agent 侧，计费与审计闭环归因到会话。
3. 设计**注入与回退机制**：能力探测 + 灰度开关与门，注入失败自动回退现有 Harness 配置同步，ACP v1 与不支持 `providers/*` 的 Agent 零回归。
4. 设计**动态同步链路**：平台侧 Provider/模型变更向活跃会话推送、运行中即时生效（无需重启 ACP 进程），与既有 `configOptions`（`model` 切换）和 `gateway-proxy` 计费/审计链路协同。
5. 冻结本需求触达的**对外契约口径**（WS 事件 / GraphQL / OpenAPI / 错误码 / 鉴权与多租户边界），作为下游契约更新与实现的唯一输入。

### 1.3 范围

**在范围内**：
- ACP `providers/*` 载荷映射契约（canonical 载荷 + 协议族映射表 + 全量替换语义）。
- `packages/agent-controller` 协议适配层设计：能力快照 +1 项（`providers.manage`）、v2 适配器 `providers/*` 封装、注入/回退决策。
- `servers/agent-api` 网关 Provider 配置装配服务（按租户/工作区可见性筛选 Provider 与模型、绑定网关入口与受控凭证）与会话级 Token 签发/吊销。
- `servers/controller-api` `acp:providers:sync` 下发链路（会话启动/恢复注入 + 运行期配置变更推送）。
- `servers/admin-api` 模型网关鉴权扩展（`BillingApiKey.scope=session`）与用量归因。
- 前端接入方式可观测标识（能力清单）与灰度开关/降级口径。
- 领域模型同步与契约设计（`contracts/` 文件实际更新由下游实施）。

**不在范围内（本期不做）**：
- 每供应商**直连注入**（携带上游真实 endpoint/key 直接写入 Agent）——凭证安全红线，统一经模型网关转发。
- Gemini / Anthropic **直连方言**的网关独立入口（映射模型预留字段位，落地依赖 `Provider.type` 扩展与网关多入口，另行立项）。
- 移除或删减现有 Harness 配置文件同步机制（保留为回退通道）。
- 计费口径/价目策略变更、`/v1/chat/completions` 转发语义变更。
- 设置页（LLM 供应商与模型）交互改造、ACP v1 的 `providers/*` 支持。
- 任务拆解、测试矩阵、上线单、文件级改动清单（下游「实现方案」）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph 平台服务
        AAPI[agent-api<br/>GatewayProviderAssemblyService<br/>spec 装配 + Token 签发]
        CAPI[controller-api<br/>acp:providers:sync 链路]
        AADM[admin-api 模型网关<br/>billing-openai /v1/*<br/>鉴权·审计·计费]
        MGDB[(MongoDB<br/>providers/models/billingapikeys/sessions)]
        RDS[(Redis<br/>session:command / session:status)]
    end
    subgraph 执行侧
        AG[agent-gear 控制器<br/>AcpSessionBridge + 协议适配器]
        subgraph ACP[ACP Agent 进程]
            V2[AcpV2Adapter<br/>providers/list·set·disable]
            HV1[不支持 providers/* 的 Agent<br/>Harness 配置文件通道]
        end
    end
    AAPI -->|session:command acp:providers:sync| RDS
    RDS --> CAPI
    CAPI -->|Socket.IO 定向 acp:providers:sync| AG
    AG -->|stdio JSON-RPC providers/set| V2
    V2 -->|模型调用 OpenAI 兼容| AADM
    AADM --> MGDB
    AAPI --> MGDB
    AAPI -->|POST /internal/containers/:id/harness-models<br/>文件通道（回退基线）| AG
    AG -->|写配置文件| HV1
    AG -->|acp:providers:sync:result| CAPI
    CAPI -->|session:status / SSE| AAPI
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 协议层 | `@agentclientprotocol/sdk@2.12.0`（v1 默认出口 + `experimental/v2`） | `providers/list\|set\|disable` 方法常量已在 SDK 中，wire schema 属实验面，适配器隔离 |
| 执行侧 | `packages/agent-controller`（Node.js / TypeScript） | 双栈适配器（#644）扩展、能力矩阵、Harness 配置文件通道 |
| 平台服务 | `servers/agent-api` / `servers/controller-api` / `servers/admin-api`（Express + GraphQL + Mongoose） | 装配服务 / 下发链路 / 模型网关与计费 |
| 数据库 | MongoDB（`billingapikeys` / `sessions` 扩展字段） | 无新增集合 |
| 缓存/通道 | Redis Pub/Sub（`session:command` / `session:status`） | 复用既有通道，无新增常驻缓存 |
| 前端 | `apps/agent-web`（React + TS + Vite） | 能力清单接入方式标识 |

### 2.3 模块划分

```mermaid
flowchart LR
    ASM[装配模块<br/>GatewayProviderAssemblyService] -->|GatewayProviderSpec| SYNC[下发模块<br/>session:command acp:providers:sync]
    SYNC --> ADP[适配模块<br/>AcpProtocolAdapter providers/*]
    ADP --> AGENT[Agent 进程]
    ASM --> TOK[凭证模块<br/>BillingApiKey scope=session]
    ADP --> FB[回退模块<br/>Harness 配置文件通道]
    CAP[能力模块<br/>capabilities.ts] --> DEC{注入/回退决策}
    DEC --> ADP
    DEC --> FB
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 装配模块（agent-api） | 按会话上下文构建 `GatewayProviderSpec`（模型可见性筛选 + 网关入口 + 会话级 Token） | 复用 `buildModelProvision` 投影口径（global-first 去重、禁用剔除、`zag` 恒首位） |
| 凭证模块（admin-api + agent-api） | 会话级网关代理 Token 签发/吊销/校验 | `BillingApiKey` scope 扩展、会话终态实时失效、`BillingApiCall` 归因 |
| 下发模块（controller-api） | 会话启动/恢复注入与运行期变更推送、结果收敛 | `session:command` 分发白名单 +1、per-socket requestId 应答（15s 超时） |
| 适配模块（agent-controller） | `providers/*` RPC 封装（v2 适配器）、canonical 载荷 ↔ SDK wire 形态转换 | 实验面隔离；v1 适配器不注册该面 |
| 能力模块（agent-controller） | 能力矩阵 +1 项 `providers.manage`（20→21） | `agentCapabilities.providers` 声明归一化、`declaredMapV2` 扩展 |
| 回退模块（agent-controller） | Harness 配置文件通道（精简模式 / 按需全量重写） | 沿用 `applyModelProvision` 全量替换语义与状态文件差集清理 |
| 前端标识（agent-web） | 能力清单「模型接入方式」标识 | `FEATURE_IDS` 唯一事实源引用不变，新增项自动进面板 |

## 3. API 契约设计

> 本章为 `contracts/` 文件更新的冻结口径；下游实施时先改契约文件再改实现（common-rules 契约优先）。

### 3.1 ACP `providers/*` 映射契约（平台 canonical 载荷）

**规范载荷 `GatewayProviderSpec`**（唯一构建口径：agent-api 装配服务；WS 下发与 stdio 注入共用）：

```jsonc
{
  "version": 1,
  "issuedAt": "2026-12-04T06:00:00Z",
  "expiresAt": "2026-12-05T06:00:00Z",
  "gateway": { "baseUrl": "https://llm.example.com/v1", "dialect": "openai-completions" },
  "token": { "type": "api_key", "value": "zag_sk_<session-token>" },
  "entries": [
    {
      "id": "zag",                       // vendorId：zag（保留）或 providerId（ObjectId 字符串）
      "name": "Agent Gear",              // displayName：zag 恒 "Agent Gear"；用户组 = provider.name
      "api": "openai-completions",       // 协议族标识（见映射表）
      "url": "https://llm.example.com/v1", // Base URL：模型网关入口（本期各 entry 同源）
      "auth": { "type": "api_key", "value": "zag_sk_<session-token>" },
      "models": [                        // 仅启用模型；顺序同 ModelProvision
        { "id": "kimi-k2", "contextLength": 262144 },
        { "id": "gpt-5.1" }              // contextLength 未设置不出现该键
      ],
      "enabled": true
    }
  ]
}
```

**映射规则**（`ModelProvision` → `entries`，全量替换语义一致）：

| ModelProvision 口径 | entries 映射 |
|---|---|
| `zag` 组恒存在、恒首位、displayName 恒 `Agent Gear` | `entries[0]` 同口径 |
| 用户组 `vendorId=providerId`、`displayName=provider.name`、组序 `createdAt` 升序 | `id`/`name`/顺序同口径 |
| 仅启用模型、剔除 provider 缺失/禁用的用户模型、global 同名优先 | `models[]` 同口径 |
| `contextLength` 仅正整数携带、人工值优先 | 同口径 |
| **全量替换**：未出现的 vendor/模型视为删除 | `mode:'replace'` + 缺失 id 走 `providers/disable` |

**协议族映射表**（含预留适配位）：

| 平台 `Provider.type`（上游协议族） | `api` 字段 | `url` 取值 | 鉴权字段 | 本期状态 |
|---|---|---|---|---|
| OpenAI / OpenAI 兼容 | `openai-completions` | 模型网关 OpenAI 兼容入口 | `auth.type=api_key` | ✅ 落地 |
| Anthropic | `anthropic-messages`（预留） | 本期经模型网关**归一化**，仍走 `openai-completions` 入口 | 同上 | 归一化落地；直连方言预留 |
| Gemini | `gemini`（预留） | 预留（`Provider.type` 枚举未含 Gemini） | 同上 | 映射模型预留，不在本期落地 |

> 设计意图：本期所有 entry 指向**单一网关入口**（上游协议族由模型网关归一化），故 `api` 恒 `openai-completions`；映射表预留每协议族 `api`/`url` 取值位，未来网关多入口或直连方言落地时无需改载荷 schema。

**RPC 面与 wire 形态**（适配器封装，SDK 实验面隔离）：

| RPC | 方向 | 语义 |
|---|---|---|
| `providers/list` | 平台 → Agent | 查询 Agent 当前 Provider 清单（注入后读回确认、排障） |
| `providers/set` | 平台 → Agent | 按 entry upsert Provider 配置（Base URL / 鉴权 / 模型列表） |
| `providers/disable` | 平台 → Agent | 禁用本次 replace 中缺失的 vendor 组 |

canonical 载荷在适配器内转换为 SDK wire 形态；SDK schema 演进只改适配器，不改平台边界契约。

### 3.2 会话 WebSocket 事件契约（`contracts/agent-session-websocket.md` 增量口径）

**`acp:providers:sync`（Server → Controller，定向单会话）**：

| 字段 | 类型 | 说明 |
|---|---|---|
| requestId | string | 应答关联（per-socket dispatcher） |
| sessionId | string | 目标会话 |
| mode | `'replace'` | 仅全量替换（本期唯一取值） |
| spec | `GatewayProviderSpec` | 含 entries；**Token 只经此通道下发**，不进其他事件 |

**`acp:providers:sync:result`（Controller → Server）**：

| 字段 | 类型 | 说明 |
|---|---|---|
| requestId / sessionId | string | 关联 |
| success | boolean | 本次同步整体结果 |
| injected | boolean | 是否经 `providers/*` 注入成功 |
| providerAccessMode | `'protocol' \| 'file-sync' \| 'fallback'` | 会话模型接入方式终值 |
| appliedProviderIds | string[] | 实际生效的 entry id |
| error | `{code, message}`? | 失败时携带（message 脱敏） |

**既有事件增量字段**：

| 事件 | 增量 |
|---|---|
| `acp:start` / `acp:resume` 载荷 | 新增可选 `providersSync: { enabled: boolean, spec?: GatewayProviderSpec }`（与 `mcpEndpoint` 同风格随会话下发） |
| `acp:start:result` / `acp:resume:result` | 新增 `providersInjected?: boolean`、`providerAccessMode` |
| `AgentCapabilitySnapshot`（§2.5） | `features` 由 20 项 → **21 项**，新增 `providers.manage`（契约中「20 项」措辞同步改写） |
| `session:status` / SSE `status` | 可附 `providerAccessMode`（回退时推送） |

**Redis `session:command`（agent-api → controller-api）**：分发白名单新增命令类型 `acp:providers:sync`（载荷即 §3.2 事件体），回程走既有 `session:status` 收敛。

**能力探测口径**：`providers.manage` 声明 ⇔ v2 `initialize` 的 `agentCapabilities.providers` 非空声明（v1 恒 `unsupported`）；状态 = Agent 声明 × 平台支持（`PLATFORM_SUPPORT` 矩阵该项为 `full`）合并，沿用既有三档合并规则。**不做主动 RPC 探测**（避免对未实现方法的噪音调用）。

### 3.3 GraphQL 契约

| 契约文件 | 变更 |
|---|---|
| `contracts/agent-session.graphql` | `Session` 新增只读字段 `modelAccessMode: ModelAccessMode`（enum `PROTOCOL / FILE_SYNC / FALLBACK`，可空=旧会话）；`AgentCapabilitySnapshot` 注释口径随 features 21 项同步 |
| `contracts/llm.graphql` | 不变（设置页交互与 Provider/Model CRUD 口径不变；mutation 后的下发提示文案为前端文案层） |
| `contracts/admin-llm.graphql` | 不变 |

### 3.4 内部接口与 OpenAPI

| 契约 | 变更 |
|---|---|
| `contracts/billing-openai.openapi.yaml` | `bearerAuth`（`zag_sk_`）语义扩展：接受 `scope=session` Key；`GET /v1/models` 对 session Key 的口径 = cloud_host 口径（global 启用 ∪ 归属用户启用，global 同名优先）；`POST /chat/completions` 模型解析口径不变；**错误码不变**（`401 invalid_api_key` / `429 rate_limit_exceeded` / `402 *` / `404 model_not_found` / `400 *` / `502 upstream_error`），会话终态/吊销后命中 `401 invalid_api_key` |
| `contracts/cloud-controller-websocket.md` | `harness:models` / `ModelProvision` 契约**不变**（文件通道保留为回退基线） |
| `contracts/agent-session-websocket.md` | §3.2 增量 |
| 内部 REST | `POST /internal/containers/:id/harness-models`、`POST /internal/model-config/refresh` 不变；Token 签发/吊销走既有 internal-billing `/api-keys`（body 扩展 `scope:'session'` + `sessionId`） |

### 3.5 错误码

| 通道 | 错误码 | 含义 | 处置 |
|---|---|---|---|
| `acp:providers:sync:result.error.code` | `PROVIDERS_UNSUPPORTED` | Agent 未声明/未实现 `providers/*` | 回退 file-sync |
| | `INJECT_TIMEOUT` | 注入 RPC 15s 无应答 | 回退 fallback |
| | `INJECT_REJECTED` | Agent 拒绝/参数错误 | 回退 fallback |
| | `TOKEN_MINT_FAILED` | 会话级 Token 签发失败 | 回退 file-sync（不注入） |
| | `AGENT_UNAVAILABLE` | ACP 进程不可用 | 保持现状错误路径 |
| 模型网关 | `401 invalid_api_key` | Key 无效/已吊销/会话终态 | 前端提示恢复会话 |
| GraphQL | `Session is not ended` 等既有文案 | 不变 | 不变 |

### 3.6 鉴权与多租户边界

- **Token 形态**：`BillingApiKey`（`zag_sk_` 前缀 + bcrypt 存储 + keyPrefix 索引）新增 `scope='session'`，claims/绑定字段 `{sessionId, userId, tenantId, accountId, cloudHostId?}`；TTL 固定（默认 24h）+ **实时失效**：校验会话存在且非终态（与 `cloud_host` scope 的 RUNNING 实时校验同风格），会话结束/删除即吊销（`revokeBySession`）。
- **最小权限**：Token 只能命中该会话上下文可见模型（装配时按 `resourceWorkspaceId` 工作区上下文筛选：zag 组 = 启用中的 global 模型；用户组 = 当前工作区 ∪ 租户全局可见且启用；global 同名优先）；网关逐请求实时查库，模型/供应商禁用立即 `model_not_found`（口径不变）。
- **租户隔离**：spec / Token / Session 三者绑定同一租户；跨租户零可见性（沿用 `applyWorkspaceScope` + `applyTenantScope` 注入口径）。
- **链路边界**：Token 仅经 `acp:providers:sync`（Socket.IO 定向）与 stdio JSON-RPC **内存传递**；库内只存 bcrypt 哈希行；日志/事件/GraphQL 出参一律不出 Token（REDACT_PATHS 脱敏名单覆盖 `token`/`apiKey`/`auth` 路径）。
- **计费归因**：`BillingApiCall` 新增 `sessionId` 归因字段（由 Key 绑定解析写入），`apiKeyId`/`cloudHostId` 既有归因不变；outbox `model_call.completed/aborted` 事件 payload 增加 `sessionId`（`billing-events.asyncapi.yaml` 增量由下游冻结）。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### billingapikeys（BillingApiKey）— 扩展

| 字段 | 类型 | 变更 | 说明 |
|---|---|---|---|
| scope | String | 枚举 + `session` | `account / cloud_host / session` |
| sessionId | ObjectId → Session | **新增**，index | 仅 `session` 非空；`cloudHostId` 沿用 |
| expiresAt | Date | 语义收紧 | `session` scope 必填（TTL）；account/cloud_host 沿用「恒 null」现状 |

校验规则增量：`scope=session` 要求会话存在且非终态，否则 `401 invalid_api_key`；吊销（会话结束/删除）幂等。

#### billingapicalls（BillingApiCall）— 扩展

| 字段 | 类型 | 变更 | 说明 |
|---|---|---|---|
| sessionId | ObjectId | **新增**，可空 | 由 Key 绑定解析写入；既有 `requestId/accountId/apiKeyId/cloudHostId` 归因不变 |

#### sessions（Session）— 扩展

| 字段 | 类型 | 变更 | 说明 |
|---|---|---|---|
| modelAccessMode | String | **新增**，可空 | `protocol / file-sync / fallback`；写方 controller-api（start/resume result 与 sync result 收敛）；旧会话 `null` |

**无新增集合、无状态机变更**（会话状态机与交互状态机不动）。

### 4.2 缓存（Redis）

| 用途 | Key / 通道 | TTL | 说明 |
|---|---|---|---|
| 下发命令 | Pub/Sub `session:command`（`acp:providers:sync`） | — | 复用既有通道，白名单 +1 |
| 结果收敛 | `session:status`（附 `providerAccessMode`） | — | 复用 |
| 请求应答关联 | per-socket requestId dispatcher | 15s | 与 `acp:set-config-option:result` 同机制，无新增 Key |
| 选项缓存失效 | `acp:options:*` | 300s 兜底 | 口径不变（模型变更失效链路不改） |

## 5. 核心机制设计（技术实现方案 · 仅设计，不含实施步骤）

### 5.1 注入与回退决策树

```mermaid
flowchart TD
    S[会话 start / resume / 配置变更] --> C1{capabilities 含<br/>providers.manage = supported?}
    C1 -- 否 --> FS[文件通道：现状全量替换<br/>modelAccessMode = file-sync]
    C1 -- 是 --> C2{灰度与门<br/>ZAG_ACP_PROVIDERS_SYNC=on<br/>且 providersSync.enabled=true?}
    C2 -- 否 --> FS
    C2 -- 是 --> C3{Token 签发成功?}
    C3 -- 否 --> FS
    C3 -- 是 --> INJ[providers/set 全量注入<br/>+ 缺失组 providers/disable]
    INJ --> R{注入应答成功?}
    R -- 是 --> OK[modelAccessMode = protocol<br/>跳过模型条目文件重写]
    R -- 否 --> FB[按需全量重写文件 + 提示<br/>modelAccessMode = fallback]
```

- **灰度与门**：主机级 `ZAG_ACP_PROVIDERS_SYNC`（agent-gear 环境变量，灰度期默认 off）**与** 平台级 `providersSync.enabled`（`acp:start`/`acp:resume` 载荷下发，平台可全局止损）同时开启才走注入。
- **回退语义**：回退发生在**会话级**，注入失败不影响同主机其他会话；回退/不支持的会话启动时按现有全量替换语义重写文件（`applyModelProvision` 入口、状态文件差集清理、原子写 0600 语义均不变）。

### 5.2 会话生命周期时序

```mermaid
sequenceDiagram
    participant A as agent-api
    participant C as controller-api
    participant G as agent-gear(AcpSessionBridge)
    participant AG as Agent(v2)
    participant B as admin-api(模型网关/计费)

    A->>B: 签发 BillingApiKey scope=session（绑定 sessionId/租户）
    A->>C: session:command acp:start（providersSync.enabled + spec）
    C->>G: acp:start
    G->>AG: initialize（能力快照 +1 项 providers.manage）
    G->>AG: session/new
    G->>AG: providers/set（entries 全量）+ providers/disable（缺失组）
    AG-->>G: 注入应答
    G-->>C: acp:start:result（providerAccessMode=protocol）
    Note over AG,B: 会话内模型调用统一经模型网关（会话级 Token），<br/>租户鉴权 / BillingApiCall(sessionId) / outbox 计费闭环
    A->>B: 会话结束 → revokeBySession（Token 实时失效）
```

- **恢复**：`acp:resume` 重新签发 Token（旧 Token 随上次会话结束已吊销）并重新注入，`availableModels` 随之刷新；与 MCP scoped token「恢复后取新签发」先例同口径。
- **注入时机**：`session/new` 成功后、首条 prompt 之前（预算 ≤500ms），不阻塞消息队列（既有 `pendingInputs` 补发语义不变）。

### 5.3 运行期动态同步链路

```mermaid
sequenceDiagram
    actor U as 用户/管理员
    participant A as agent-api
    participant C as controller-api
    participant G as agent-gear
    participant AG as Agent(v2)

    U->>A: Provider/Model mutation（或 admin refresh）
    A->>A: 逐台/逐会话按工作区上下文重算 GatewayProviderSpec
    A->>C: session:command acp:providers:sync（spec 全量替换）
    C->>G: Socket.IO 定向 acp:providers:sync
    G->>AG: providers/set + providers/disable
    AG-->>G: 应答
    G-->>C: acp:providers:sync:result
    C->>A: session:status（providerAccessMode / 失败标记）
    Note over A,G: best-effort：单会话失败隔离，其余会话照常生效；<br/>失败会话保持上次配置可用，下次变更/恢复自动收敛
```

- **触发源**：前台 Provider/Model mutation（fire-and-forget，与既有模型推送同触发点）与 `POST /internal/model-config/refresh`（global，single-flight）。
- **协同口径**：注入后 Agent 可能发 `config_option_update` → 既有 `acp:config-options` 快照刷新路径不变；模型切换仍走 `session/set_config_option`（category=model）通道，`providers/*` 只负责目录与凭证；`Session.availableModels` 三档来源推断口径不变。
- **与文件通道并存**：`harness:models` 链路保留（回退基线），灰度开启时进入**精简模式**（仅维护 `zag` 保留组单组基线，不再逐 vendor 重写）；动态更新优先走 `acp:providers:sync`，任一会话回退即触发该主机按需全量重写。

### 5.4 会话级 Token 生命周期

| 阶段 | 行为 |
|---|---|
| 签发 | 会话 start/resume 时 agent-api 经 billing-client 调 admin-api 铸造 `scope=session` Key（`createCloudHostScopedKey` 同风格，TTL 24h） |
| 传递 | 仅内存：装配进 `GatewayProviderSpec` → `acp:providers:sync` → stdio `providers/set` |
| 使用 | 模型网关 `billing-key-auth`：keyPrefix → bcrypt → scope 校验（会话存在且非终态）→ 限流 60 req/min/Key（沿用） |
| 吊销 | 会话 ended/removed/删除 → `revokeBySession`；TTL 到期兜底；恢复会话重签新 Token |
| 归因 | `BillingApiCall(sessionId, apiKeyId, cloudHostId?)` + outbox `model_call.*` payload 增 `sessionId` |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策点 | 备选 | 选择 | 原因 |
|---|---|---|---|---|
| 1 | 注入形态 | A 每供应商直连注入 / B 单一网关入口（多 entry 同 URL） | **B** | 上游真实 Key 零外发（安全红线）、计费审计闭环在网关、与 ModelProvision 同口径 |
| 2 | 凭证载体 | A 无状态 JWT（MCP endpoint 先例） / B BillingApiKey scope=session | **B** | 实时吊销 + `BillingApiCall` 按 apiKeyId 归因 + 复用 billing-key-auth 校验链；JWT 留作备选（会话频次成写放大瓶颈时切换） |
| 3 | 下发通道 | A 新建专用通道 / B 复用 `session:command` + Socket.IO 定向 | **B** | 与 `acp:start`/`mcpEndpoint`/`harness:models` 先例一致，无新中间件 |
| 4 | 同步语义 | A 增量补丁 / B 全量替换 | **B** | 幂等、与 ModelProvision 一致、缺失即删除语义明确 |
| 5 | 能力探测 | A 主动 RPC 探测 / B `initialize` 声明 | **B** | 零额外往返；避免对未实现方法的噪音调用与超时面 |
| 6 | 灰度开关 | A 仅平台级 / B 仅主机级 / C 与门 | **C**（`ZAG_ACP_PROVIDERS_SYNC` ∧ `providersSync.enabled`） | 主机粒度灰度 + 平台一键止损 |
| 7 | 协议族 | A 每族独立入口 / B 统一 openai-completions + 映射表预留 | **B** | 网关单入口归一化现状；`Provider.type` 仅 OpenAI/Anthropic，Gemini 直连不在本期 |
| 8 | 文件通道 | A 移除 / B 保留 + 精简模式 | **B** | 零回归优先；回退有基线，后续迭代再收紧 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | Phase 1 双栈适配层（#644，已合并） | v2 适配器扩展点、能力快照机制 |
| 依赖 | `@agentclientprotocol/sdk@2.12.0` `providers/*` 实验面 | 方法常量已有、**wire schema 未冻结**；canonical 载荷在平台边界冻结，SDK 演进只改适配器，升级需回归 |
| 依赖 | `buildModelProvision` 构建口径（agent-api） | `entries` 为其投影 + 网关入口/token，不另立口径 |
| 依赖 | billing key 基建（api-key-service / billing-key-auth） | scope 扩展与实时校验先例（cloud_host） |
| 约束 | 网关入口可达性 | 注入 `url` 与 `ZAG_MODEL_BASE_URL` 同源口径，必须 Agent 运行时可达 |
| 约束 | Agent 侧存储行为不可控 | `providers/set` 后 Agent 可能自有持久化；以会话级 Token + 终态吊销兜底 |
| 约束 | 计费口径零变更 | 网关逐请求查库、global-first、`productprices` 真相不变 |
| 约束 | 观测契约先行 | 日志/字段/脱敏变更先改 `contracts/observability.md` 再实现 |

## 7. 非功能需求

### 7.1 性能

- 注入预算 ≤500ms（`session/new` 后、首条 prompt 前），不阻塞 `pendingInputs` 补发。
- 动态同步扇出并发 ≤5（与模型推送同口径），单会话失败隔离；端到端生效秒级。
- 模型调用链路新增开销 = 网关鉴权一次 keyPrefix 索引命中（既有链路内），无逐请求查表放大。

### 7.2 安全

| 威胁 | 缓解 |
|---|---|
| 上游真实 Key 泄露 | Key 永不出 admin-api 转发边界；Agent 侧只见会话级 Token |
| 会话级 Token 被 Agent 进程内恶意代码读取 | scope 最小化（仅会话可见模型）+ 会话终态实时吊销 + TTL 24h + 每 Key 限流 + `BillingApiCall` 审计归因 |
| Token 进日志/事件 | REDACT_PATHS 覆盖 `token`/`apiKey`/`auth` 路径；出参白名单；WS 载荷不回显 |
| 跨租户越权 | spec/Token/Session 同租户绑定；网关逐请求按 Key 绑定租户查库 |
| 配置注入被伪造 | `acp:providers:sync` 仅 controller-api 定向下发（register 鉴权 + 会话归属校验），stdio 通道信任边界与现状一致 |

### 7.3 可观测性

- 结构化日志遵守 `contracts/observability.md`：单行 JSON pino，`component: 'acp-providers-sync'`，字段 `sessionId / controllerId / tenantId / modelAccessMode / durationMs`；错误进 `err`；Token 走脱敏。
- 关键事件：`providers.sync.sent` / `providers.sync.acked` / `providers.sync.fallback` / `providers.token.minted` / `providers.token.revoked`（生命周期至多一次 `info`，高频细节 `debug`）。
- 链路追踪：`_meta.traceparent` 沿用既有传播规则（`session:command` → Socket.IO → stdio）。
- 指标口径：注入成功率、回退率（按 `providerAccessMode` 分布）、动态同步端到端延迟、会话级 Token 铸造/吊销计数。

## 8. 项目结构（模块落位）

```text
packages/agent-controller/src/
├── acp/
│   ├── adapters/            # v2 适配器 providers/* RPC 封装（canonical ↔ wire 转换）
│   └── capabilities.ts      # 能力矩阵 20 → 21（providers.manage）
└── harness/                 # 文件通道：精简模式 / 按需全量重写（回退基线）
servers/agent-api/src/
└── services/                # GatewayProviderAssemblyService（spec 装配 + Token 签发/吊销编排）
servers/controller-api/src/
└── services/                # acp-session-manager / session-command：acp:providers:sync 链路
servers/admin-api/src/
├── middleware/              # billing-key-auth：scope=session 校验
└── services/billing/        # api-key-service：session Key 铸造/吊销；BillingApiCall 归因
apps/agent-web/src/
└── components/session/      # 能力清单「模型接入方式」标识
contracts/                   # agent-session-websocket.md / agent-session.graphql /
                             # billing-openai.openapi.yaml / billing-events.asyncapi.yaml（下游按 §3 更新）
docs/knowledges/domain/      # 领域模型同步（本节点已改）
```

> 文件级改动清单与任务拆解由下游「实现方案」节点负责，此处仅模块落位。

## 9. 测试策略（设计维度）

采用 TDD 红-绿-重构（common-rules）；**详细测试矩阵与用例清单由下游「实现方案」（QA 角色）负责**，本节点冻结覆盖维度：

| 维度 | 覆盖要点 |
|---|---|
| 能力探测 | `providers.manage` 声明/未声明/v1 恒 unsupported；双栈等价；快照 21 项归一化 |
| 载荷映射 | ModelProvision→entries 投影（zag 首位、global-first、禁用剔除、contextLength 人工值优先）、全量替换缺失即 disable |
| 注入/回退决策 | 决策树全分支（能力 × 灰度与门 × 签发结果 × 注入应答）；回退后文件全量重写 |
| 凭证 | scope=session 铸造/校验/限流/终态拒绝/吊销幂等/恢复重签；`BillingApiCall.sessionId` 归因与 outbox payload |
| 动态同步 | 扇出并发、单会话失败隔离、收敛（下次变更/恢复）、`config_option_update` 协同 |
| 零回归 | ACP v1 / 不支持 Agent / 灰度关闭三条路径行为与现状逐字一致（含 `harness:models` 文件语义） |
| 前端 | 能力清单接入方式标识三态渲染、回退提示 |

方法组合沿用「真实握手 + fake v2 agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls），fake v2 agent 扩展 `providers/*` 字节流。

## 10. 验收标准

- [ ] 在支持 `providers/*` 的 ACP v2 Agent（含 fake v2 agent）上，无需修改 Agent 私有配置文件即可经平台统一模型网关发现模型、切换模型并发起对话。
- [ ] Agent 经 `providers/*` 发起的模型请求统一经平台模型网关转发，租户鉴权、用量统计与计费链路完整生效，上游明文密钥不落盘；会话结束 Token 即失效。
- [ ] 平台侧变更 Provider/模型配置后可在受支持会话中动态生效；ACP v1 与不支持 `providers/*` 的 Agent 保持现有 Harness 配置同步零回归。
- [ ] 能力探测、载荷映射、网关鉴权/代理联调、配置变更同步及回退逻辑具备 TDD 单元与集成测试（矩阵由下游细化）。
- [ ] `contracts/` 与 `docs/knowledges/domain/` 同步更新（契约文件由下游按 §3 冻结口径落地，领域模型已在本节点同步）。
- [ ] 技术方案评审通过。

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261204-acp-providers-gateway.md`
- 关联 Issue：[#685](https://github.com/Deliay/z-agent-gear/issues/685)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）
- 关联 Contract（下游更新输入口径）：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/billing-openai.openapi.yaml`、`contracts/billing-events.asyncapi.yaml`、`contracts/cloud-controller-websocket.md`（不变）
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
- 领域模型文档：`docs/knowledges/domain/70-模型网关/`、`50-会话与交互/`、`30-控制器/`、`80-计费与计量/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/proposals/20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）、`20261201-feat-acp-dual-stack/`（双栈 Phase 1）
