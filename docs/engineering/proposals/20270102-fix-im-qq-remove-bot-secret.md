---
description: QQ 官方机器人接入仅使用 App ID 与 App Secret 的技术提案（Issue #952）：移除 Bot Secret 必填与凭据键、历史数据运行时回退兼容、Webhook Ed25519 验签统一使用 App Secret 并按 QQ Bot API v2 规范派生密钥、公钥默认由 App Secret 自动派生
type: Permanent
---

# QQ 官方机器人接入移除 Bot Secret 并统一 App Secret 验签 - 技术提案

**功能名称**: QQ 官方机器人接入凭据收敛为 App ID + App Secret
**关联 PRD**: [[../../product/draft/20270102-im-qq-remove-bot-secret.md]]
**关联 Issue**: [Deliay/z-agent-gear#952](https://github.com/Deliay/z-agent-gear/issues/952)
**技术提案版本**: v1.0
**创建日期**: 2027-01-02
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270102-im-qq-remove-bot-secret`
**领域模型影响**: 更新 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

QQ 开放平台官方仅提供 **AppId** 与 **AppSecret** 两个应用凭据。QQ Bot API v2 中，获取应用访问令牌接口 `/app/getAppAccessToken` 的请求字段名为 `clientSecret`，Webhook 回调验签与 OpCode 13 地址校验示例将同一应用密钥命名为 `botSecret`；当前实现误将其建模为两个独立必填凭据：

1. **前端表单强校验 `botSecret`**：`imCredentialFieldsFor('QQ', mode)` 对 `WEBHOOK` 与 `WEBSOCKET` 两种模式均要求 `appSecret` 与 `botSecret`，`ImAppConnectionDialog` 依此渲染表单并校验。
2. **后端平台配置强校验 `botSecret`**：`CREDENTIAL_KEYS.QQ = ['appSecret', 'botSecret']`，`requiredCredentialKeys('QQ', mode)` 对所有模式返回 `['appSecret', 'botSecret']`；新建与更新均校验必填与键白名单。
3. **实际链路只使用 App ID + App Secret**：REST 发消息（`qq-platform-client`）与 WebSocket Gateway（`qq-ws-gateway`）仅通过 `publicConfig.appId + credentials.appSecret` 取令牌；`botSecret` 仅在 Webhook OpCode 13 响应中被读取。
4. **Webhook 验签链路与 QQ Bot API v2 存在两处协议偏差**：
   - `im-callbacks.ts` 校验 `X-Signature-Ed25519` 时只读取 `publicConfig.publicKey`，未配置时直接返回 401，未使用已有的 `deriveQqPublicKeyFromSecret` 从 `appSecret` 自动派生公钥。
   - `qq-verifier.ts` 的 `privateKeyFromSecret` 按 hex / base64 / SHA-256 尝试派生 Ed25519 种子，而 QQ Bot API v2 规范要求将 AppSecret 的 UTF-8 字节循环重复至长度 `>= 32` 后截取前 32 字节作为 Ed25519 seed。算法不一致导致合法密钥派生出的签名无法通过 QQ 平台验签或反向校验失败。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | QQ 凭据模型与官方一致 | 前端表单项与后端键白名单/必填校验均仅保留 `appId`（公开配置）与 `appSecret`（凭据）；新建/更新不再要求也不再接受 `botSecret` 作为凭据键 |
| G2 | 历史数据零迁移兼容 | 已存 `credentials.botSecret` 的 `ImAppConnection` 不改库即可继续读；运行时按 `appSecret` 优先、缺失时回退 `botSecret` 解析 QQ 密钥；编辑名称/模式/开关不因历史键失败 |
| G3 | Webhook 验签开箱可用 | `publicConfig.publicKey` 非空时优先使用；为空时由 App Secret（或历史回退密钥）自动派生公钥；未填公钥的 QQ Webhook 接入可直接完成 OpCode 13 校验与事件验签 |
| G4 | Ed25519 seed 派生符合 QQ v2 | 统一实现「UTF-8 字节循环重复至 ≥32 字节截取前 32 字节」的 seed 派生，同时服务于公钥派生、事件验签与 OpCode 13 响应签名；非 ASCII 密钥按字节处理 |
| G5 | 契约与领域模型一致 | `contracts/im-integration.graphql` 与后端手写 schema 注释、`docs/knowledges/domain/F0-常驻Bot` 中 QQ 凭据与验签说明同步更新；无新增字段/枚举/错误码 |

### 1.3 范围

**在范围**

- `agent-api` IM 平台配置：QQ 凭据白名单 `CREDENTIAL_KEYS.QQ` 与 `requiredCredentialKeys('QQ', mode)` 收敛为仅 `appSecret`；历史已存 `botSecret` 读取兼容。
- `agent-api` QQ 验签与回调：QQ 密钥解析统一（`appSecret` 优先、历史回退 `botSecret`）；Ed25519 seed 派生算法按 QQ Bot API v2 修正；`publicConfig.publicKey` 为空时使用 App Secret 派生公钥；OpCode 13 响应改用解析后的 App Secret 派生密钥签名。
- `agent-api` GraphQL schema 注释与 `contracts/im-integration.graphql` 中 QQ 凭据键说明同步。
- `agent-web` IM 接入表单配置：QQ 凭据字段移除 `botSecret`；`publicKey` 可选提示补充「留空由 App Secret 自动派生」；表单校验与提交输入随之收敛。
- 领域模型同步（见头部）与受影响的单元测试/集成测试口径与夹具更新（具体测试矩阵由下游「实现方案」节点展开）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 其他 IM 平台（Slack、飞书、企业微信、个人微信）的凭据白名单、表单字段、回调验签与网关逻辑。
- QQ REST 发消息端点、WebSocket Gateway 协议、访问令牌缓存与配额/被动窗口语义。
- 数据库 schema 变更、数据迁移脚本、历史 `botSecret` 的物理删除或回填；不新增集合、字段、索引或缓存。
- 回调路由路径、通知出站适配器、入站事件归一化与 Bot 会话路由。
- 对用户显式配置 `publicConfig.publicKey` 的自动探测/校验体系改造（仅保持「配置优先、留空派生」）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        FORM["im-form.ts<br/>QQ 凭据字段与校验"]
        DIALOG["ImAppConnectionDialog<br/>新建 / 编辑 / 轮换凭据"]
    end

    subgraph AgentAPI["agent-api"]
        GQL["GraphQL im-integration schema<br/>createImAppConnection / updateImAppConnection"]
        SVC["ImAppConnectionService<br/>凭据加密存储与校验"]
        CFG["im-platform-config<br/>CREDENTIAL_KEYS / requiredCredentialKeys"]
        SECRET["QQ 密钥解析<br/>resolveQqSecret(credentials)"]
        VER["qq-verifier<br/>seed 派生 / 公钥派生 / 验签"]
        CB["im-callbacks<br/>POST /api/im/:connectionId/qq/events"]
        OP13["buildQqOpCode13Response"]
        CLIENT["qq-platform-client / qq-ws-gateway<br/>仅用 appId + appSecret"]
    end

    subgraph Data["数据与外部"]
        DB[("MongoDB imappconnections<br/>credentialsEncrypted / credentialKeys / publicConfig")]
        QQ["QQ 开放平台<br/>Webhook / OpCode 13 / OpenAPI / Gateway"]
    end

    DIALOG --> FORM
    DIALOG -->|"create/update input"| GQL
    GQL --> SVC
    SVC --> CFG
    SVC --> DB
    QQ -->|"事件回调 + X-Signature-Ed25519"| CB
    CB --> SECRET
    SECRET --> DB
    CB --> VER
    CB -->|"op=13"| OP13
    OP13 --> VER
    VER -->|"公钥：publicConfig.publicKey 优先<br/>否则由 App Secret 派生"| CB
    CLIENT --> SECRET
    CLIENT --> QQ
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/im-integration.graphql` 注释同步） | 无字段/类型变更；仅更新 `ImCredentialInput` 注释与 QQ 凭据键口径 |
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose / Node `crypto`（Ed25519） | 复用 `qq-verifier` 纯函数与既有 IM 配置/回调链路 |
| 数据 | MongoDB（复用 `imappconnections`） | 不新增集合/字段/索引/迁移；兼容读取历史 `credentialsEncrypted` 中的 `botSecret` |
| 前端 | React 19 / Apollo Client v4 / 既有 IM 表单配置与弹窗 | 仅调整 QQ 字段定义、校验与输入构造 |
| 可观测 | pino 结构化日志（既有 `IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW`） | 不记录密钥、公钥全文、签名原文与派生 seed |

### 2.3 模块划分

| 模块 | 归属 | 职责 | 关键技术点 |
|---|---|---|---|
| `im-platform-config` | agent-api | QQ 凭据键白名单与必填键判定 | `CREDENTIAL_KEYS.QQ=['appSecret']`；`requiredCredentialKeys('QQ', *) = ['appSecret']`；新建/更新输入中 `botSecret` 被白名单拒绝 |
| `ImAppConnectionService` | agent-api | 凭据加密存储、更新合并与必填校验 | 沿用「更新合并旧映射」语义；历史映射中的 `botSecret` 保留但不参与新输入白名单；不主动改写存量密文 |
| QQ 密钥解析（`resolveQqSecret` 语义） | agent-api | 从解密后的凭据映射得到 QQ 有效密钥 | 取 `appSecret` 去空白优先；为空时回退 `botSecret` 去空白（历史兼容）；均为空返回无密钥 |
| `qq-verifier` | agent-api | Ed25519 seed 派生、公钥派生、事件验签、OpCode 13 响应签名 | 统一 `seed = UTF-8(appSecret) 循环重复至 ≥32 字节后截取前 32 字节`；提供「有效公钥 = 配置公钥优先，否则由有效密钥派生」；`crypto.verify` / `crypto.sign` |
| `im-callbacks` QQ 路由 | agent-api | 回调接入定位、验签、OpCode 13 响应、事件入箱 | 使用有效公钥验签；OpCode 13 使用有效密钥签名；验签/时间窗失败仍 401 且不写事件 |
| `qq-platform-client` / `qq-ws-gateway` | agent-api | REST 发消息与 WebSocket 连接 | 不改协议；密钥读取统一走解析函数（`appSecret` 优先、历史回退 `botSecret`），保持既有 `appSecret` 行为 |
| `agent-web` IM 表单 | agent-web | QQ 表单字段、必填校验、已配置凭据展示 | 删除 `botSecret` 字段；`publicKey` 保持可选并更新辅助说明；提交仅携带展示字段中的非空凭据；编辑弹窗按平台字段定义决定必填项，列表卡片继续按服务端 `configuredCredentials` 展示已存键徽标（历史记录可保留 `botSecret` 徽标，仅作历史已存提示、不要求重填） |
| 契约与领域文档 | contracts / docs | 口径同步 | `contracts/im-integration.graphql` 注释、后端手写 schema 注释、`docs/knowledges/domain/F0-常驻Bot/**` |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/im-integration.graphql` 注释同步）

不新增、不删除 GraphQL 类型、字段与枚举值。仅更新 `ImCredentialInput` 注释及 QQ 凭据口径：

```graphql
input ImCredentialInput {
  # 平台凭据键名（如 Slack: botToken / signingSecret / appToken / clientSecret；
  # 飞书: appSecret / encryptKey / verificationToken；
  # QQ: appSecret（AppId 在 publicConfig.appId；QQ 官方无独立 botSecret）；
  # 企业微信: corpSecret / token / encodingAesKey；个人微信无手工凭据）
  key: String!
  secret: String!
}
```

- **创建 QQ 接入**：`platform=QQ`、`mode=WEBHOOK|WEBSOCKET`，`publicConfig` 必填 `appId`，`credentials` 必填 `appSecret`；`publicConfig.publicKey` 可选（空白视为未配置，自动从 App Secret 派生）；`publicConfig.interactiveButtons` 保持可选布尔。
- **更新 QQ 接入**：`UpdateImAppConnectionInput.credentials` 可选，传入即按既有语义与已存凭据合并；只更新名称/模式/启用状态/公开配置时不要求重填 `appSecret`；提交 `key='botSecret'` 属于非法凭据键。
- **响应**：`ImAppConnection` 字段不变；`configuredCredentials` 仅返回已存凭据键名（历史记录可能仍包含 `botSecret`，不返回明文，不因历史键改变响应结构）。
- **已配置凭据展示分工**：列表卡片 `ImIntegrationSection` 沿用服务端 `configuredCredentials` 渲染已存键徽标，历史 QQ 接入可能显示 `botSecret` 徽标（仅表示历史已存，不删除历史键、不显示明文）；新建/编辑弹窗（`ImAppConnectionDialog`）的字段渲染与必填校验以 `imCredentialFieldsFor` 为准，QQ 仅展示并必填 `appSecret`，不将历史 `botSecret` 徽标作为必填依据，也不允许通过表单重新提交 `botSecret`。
- **契约一致性**：`contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts` 的 `ImCredentialInput` 注释逐字同步，避免代码生成与契约漂移。

### 3.2 错误码与回调响应契约

**GraphQL 错误（沿用既有白名单，无新增错误码）**：

| 场景 | GraphQL 错误（逐字） | 触发点 |
|---|---|---|
| QQ 缺少 `appSecret`（新建或更新后合并映射缺失，且输入不含非法凭据键） | `im credentials required` | `assertRequiredCredentials('QQ', ...)` |
| QQ 缺少 `publicConfig.appId` | `IM_INVALID_CONFIGURATION` | `validatePublicConfig('QQ', ...)` |
| 提交 `botSecret` 或其他未知凭据键（无论是否同时提交 `appSecret`） | `im credential key invalid` | `validateCredentialKeys('QQ', ...)` |
| 非租户管理员调用 | `IM_ADMIN_REQUIRED` | 既有 `assertTenantAdminForIm` |

**凭据校验先后顺序（权威口径，不可调换）**：同一凭据输入处理中，先执行 `validateCredentialKeys`（键白名单：输入含 `botSecret` 或任何未知键即抛 `im credential key invalid`），再执行 `assertRequiredCredentials`（必填键：仅在凭据输入合法但合并后缺少 `appSecret` 或为空白时抛 `im credentials required`）。因此：

- 仅提交 `botSecret`（或 `appSecret + botSecret`）→ 命中键白名单，返回 `im credential key invalid`，不会返回 `im credentials required`，不创建/不合并写入 `botSecret`。
- 凭据列表为空、未传凭据，或仅传空白 `appSecret`（不含非法键）→ 通过键白名单后命中必填校验，返回 `im credentials required`。
- 更新场景先合并历史映射（`existingMap ∪ incoming`）再做必填校验：历史 `botSecret` 键不参与新输入白名单校验，但在历史接入仅含 `botSecret` 时仍会因合并后缺 `appSecret` 触发 `im credentials required`。

**QQ Webhook 回调契约（`POST /api/im/:connectionId/qq/events`，HTTP 状态与响应体保持现状）**：

| 场景 | 响应 | 说明 |
|---|---|---|
| 接入不存在、禁用、验签失败或时间戳超窗 | `401 {"ok":false}` | 不写 `ImInboundEvent`；日志记脱敏原因 `IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW` |
| 验签通过但 `op=13` 且有效密钥为空（仅配置 `publicConfig.publicKey`，无 `appSecret` 与历史 `botSecret`） | `401 {"ok":false}` | 缺失签名所需有效密钥，不得退化为 `200 {}`，不得用空字节派生 seed；不写 `ImInboundEvent` |
| `op=13` 且验签通过、有效密钥非空、载荷含 `d.plain_token` 与 `d.event_ts` | `200 {"plain_token":"...","signature":"<hex>"}` | 签名文本为 `event_ts + plain_token`；私钥由有效密钥按 QQ v2 seed 派生 |
| 其他事件验签通过 | `200 {"ok":true}` 或动作回调结果 | 入站归一化与处理链路不变 |
| 请求 JSON 解析失败 | `200 {"ok":true}` | 保持既有幂等/容忍行为，不产生事件 |

> 说明：OpCode 13 请求同样先过事件验签（平台使用由其 App Secret 派生的公钥签名），因此回调链路的「有效公钥」与「有效密钥」必须来自同一套解析与派生规则，避免两边密钥来源不一致；显式 `publicConfig.publicKey` 仅用于验签，不能替代 OpCode 13 响应签名所需的有效密钥（`appSecret` 优先、历史 `botSecret` 回退）。

### 3.3 鉴权与多租户边界

| 入口 | 鉴权 | 作用域与凭据边界 | 错误边界 |
|---|---|---|---|
| `createImAppConnection` / `updateImAppConnection` | 登录用户 + 租户管理员（既有 `assertTenantAdminForIm`） | 仅操作本租户 `deletedAt=null` 接入；凭据 AES-256-GCM 加密存储；`configuredCredentials` 仅返回键名 | 不泄露跨租户接入存在性；错误文本不含凭据值或解密内容 |
| `POST /api/im/:connectionId/qq/events` | 无 JWT；以 `connectionId + platform=QQ + mode=WEBHOOK + enabled` 定位接入 + Ed25519 签名与时间戳验签 | 只读取该接入自己的 `publicConfig` 与解密凭据；不跨接入/跨租户回退；平台事件外部用户身份后续经 `ImUserBinding` 解析（既有链路） | 接入不可用、验签失败或 OpCode 13 缺有效密钥统一 401；不暴露密钥、公钥、签名或连接是否存在细节 |
| QQ 密钥解析 | 仅服务端回调与 IM 发送/网关内部使用 | `appSecret` 优先，历史 `botSecret` 只读回退；解析结果不进入 GraphQL 响应、不写日志 | 解析失败等价于缺少凭据，按调用方既有失败分支处理 |
| WebSocket Gateway / REST Client | 既有租户级接入与网关租约 | 仍按 `publicConfig.appId` + 有效密钥取访问令牌；不扩大连接租约与配额权限 | 保持既有错误码与重试策略 |

## 4. 数据模型

### 4.1 数据库（MongoDB）

**不新增集合、字段、索引或迁移**。复用既有 `ImAppConnection`（`imappconnections`）字段：

| 字段（既有） | 变更口径 | 说明 |
|---|---|---|
| `publicConfig`（Mixed） | QQ 语义说明更新 | `appId` 必填；`publicKey` 可选，空值/缺省表示由 App Secret 自动派生；`interactiveButtons` 保持可选布尔 |
| `credentialsEncrypted`（`{iv,ciphertext,tag}`） | 无结构变更 | 新写入只含 `appSecret`；历史密文可能同时含 `appSecret` 与 `botSecret`，保持原样可解密读取，不主动迁移 |
| `credentialKeys`（`[String]`） | 无结构变更 | 新写入 QQ 仅包含 `appSecret`；历史记录可能包含 `botSecret`，UI 展示与必填校验以平台配置字段为准，不因历史键要求重填 |
| `credentialsUpdatedAt` / `enabled` / `mode` / `deletedAt` | 无变化 | 更新与启用/停用语义不变；轮换 `appSecret` 后所有读取即时使用新值（无派生密钥缓存） |

**历史数据语义（只读兼容）**：

- `credentials.appSecret` 非空 → 所有链路使用 `appSecret`；即使历史映射同时存在 `botSecret` 也不使用。
- `credentials.appSecret` 为空且 `credentials.botSecret` 非空 → 运行时回退使用 `botSecret`（取访问令牌、WebSocket、OpCode 13、验签派生），保证存量接入不断服。
- 两者皆空 → 视为缺少 QQ 凭据：回调 401，发送/连接测试按既有失败分支返回。
- 历史 `credentialKeys` 与更新：更新时沿用 `existingMap ∪ incoming` 合并语义；合法输入仅允许 `appSecret`，旧 `botSecret` 键保留在合并映射中但不影响必填校验（必填仅 `appSecret`）。若历史接入仅有 `botSecret` 而无 `appSecret`，更新时须补齐 `appSecret`（PRD 验收口径一致）。

### 4.2 缓存（Redis）

- **不新增缓存，不缓存派生密钥/公钥**。每次回调按当前接入配置解析密钥并派生，确保 App Secret 轮换后立即生效，且不在进程内存长期保留由明文派生的私钥对象。
- 既有 `im:connection:health:{connectionId}` 等健康与网关租约键不变。

### 4.3 密钥派生规则（唯一口径）

对任意 QQ 有效密钥字符串 `secret`：

1. 取 UTF-8 字节序列 `bytes = Buffer.from(secret, 'utf8')`；若为空则无效。
2. 构造长度 32 的 `seed`：按字节循环重复 `bytes` 直至填满 32 字节（等价于 `seed[i] = bytes[i % bytes.length]`，`i = 0..31`）；不需要构造长度 `>=32` 的中间明文，语义等价于「循环重复至 ≥32 字节后截取前 32 字节」。
3. Ed25519 私钥由 seed 按 PKCS#8 前缀封装（既有 `302e020100300506032b657004220420` + 32 字节 seed）；公钥由该私钥导出 SPKI DER 末 32 字节，以 base64 作为 `publicKey` 表示（沿用 `deriveQqPublicKeyFromSecret` 输出格式）。

**有效公钥选择顺序**：`publicConfig.publicKey` 去空白非空 → 使用该值（支持 PEM、base64 raw、hex、DER 等既有 `loadPublicKey` 输入形态）；否则 → 用有效密钥按上述 seed 规则派生公钥。显式配置的公钥验签失败时不回退派生公钥。

**有效密钥为空边界**：`appSecret` 与历史 `botSecret` 去空白后均为空时，不存在可用有效密钥。此时即使显式 `publicConfig.publicKey` 使事件验签通过，`op=13` 也因无法派生签名私钥而按未授权拒绝（`401 {"ok":false}`），不得调用空字符串 seed 派生（避免空字节循环除零）或返回 `200 {}`；其他事件仍可凭显式公钥验签进入归一化链路。

## 5. 技术决策与依赖约束

### 5.1 技术决策

| 编号 | 决策 | 理由 | 取舍/影响 |
|---|---|---|---|
| D1 | QQ 凭据白名单收敛为仅 `appSecret`，必填键仅 `appSecret`（App ID 仍在 `publicConfig.appId`） | 与 QQ 官方平台及全部真实调用链路一致，消除不存在凭据的强制要求 | 新输入中的 `botSecret` 被拒绝为非法凭据键；旧缓存前端需刷新后重新提交 |
| D2 | 历史 `botSecret` 仅做运行时只读回退，不做数据迁移或自动改写 | 满足存量接入零操作不断服，避免迁移风险与密文批量重写 | 历史记录 `credentialKeys` 可能仍显示 `botSecret`，需由表单按平台字段口径而非 `configuredCredentials` 决定必填项 |
| D3 | QQ 密钥解析集中为单一语义：`appSecret` 优先、空则 `botSecret`，并统一供回调验签、OpCode 13、REST 客户端与 WebSocket 网关使用 | 避免各链路对「用哪个密钥」理解不一致，尤其修复此前只有 OpCode 13 读 `botSecret` 的分叉 | REST/WS 现有 `appSecret` 行为不变，仅增加历史回退 |
| D4 | Ed25519 seed 派生统一为 UTF-8 字节循环重复至 ≥32 字节截取前 32 字节，替换 hex/base64/sha256 多分支 | 对齐 QQ Bot API v2 规范，同一密钥在平台侧与本地派生出相同密钥对 | 历史依赖旧派生算法的手工测试/夹具需同步更新；生产回调此前使用旧算法本身无法通过官方校验，修正后直接生效 |
| D5 | 公钥选择为「显式 `publicConfig.publicKey` 优先，留空由有效密钥派生」，显式公钥失败不静默回退 | 保留高级排障/自定义能力，同时让默认配置开箱可用；避免错误配置被掩盖 | 若用户配置了过期/错误公钥，验签失败仍 401，需要清空该字段恢复自动派生 |
| D6 | 不新增 GraphQL 字段/类型/错误码、不新增数据库字段与迁移 | 本次为凭据口径与协议实现修正，保持契约与数据向后兼容 | 下游实现只需同步契约注释、前后端逻辑与测试，无需迁移/上线数据变更 |
| D7 | 不缓存派生密钥/公钥 | 轮换 App Secret 立即生效，降低敏感派生材料驻留风险；Ed25519 派生与验签成本为微秒级 | 每次回调重新派生，性能开销可忽略 |

### 5.2 依赖与约束

- 依赖 Node.js 内置 `crypto` 的 Ed25519 能力（`createPrivateKey` / `createPublicKey` / `verify` / `sign`），不引入新依赖。
- 依赖既有 IM 凭据 AES-256-GCM 加解密、回调原始字节解析（`rawBodyParser`）、时间戳窗口校验与接入健康状态链路。
- QQ 平台 OpCode 13 与事件回调使用平台侧 App Secret 派生密钥签名；本地派生算法、公钥表示与验签拼接文本（`timestamp + rawBody`、`event_ts + plain_token`）必须与 QQ Bot API v2 完全一致。
- 不改变回调 URL、`PUBLIC_BASE_URL` 生成规则、WebSocket intents、消息发送端点与通知适配器。

## 6. 非功能需求

### 6.1 性能

- Ed25519 seed 派生与公钥导出为 O(1) 常量操作（固定 32 字节 seed），单次回调增加开销可忽略；不使用异步 I/O。
- 不新增数据库查询：回调链路仍只按 `connectionId` 读取一次接入并解密凭据；REST/WS 仍沿用既有凭据读取路径。
- 不引入缓存一致性风险，不因轮换凭据导致旧公钥继续生效。

### 6.2 安全

- 凭据继续 AES-256-GCM 加密存储；解析得到的密钥、seed、派生公钥与签名原文不返回 GraphQL、不写入日志与错误响应。
- 验签失败、时间戳超窗、接入不存在/禁用、凭据缺失均 fail-closed 返回 401，且不写 `ImInboundEvent`。
- 显式 `publicConfig.publicKey` 优先；仅在未配置（空/缺失）时派生，防止静默降级掩盖公钥配置错误。
- 历史 `botSecret` 回退仅作用于服务端内部读取，不扩大权限、不跨租户、不改变回调接入归属校验。
- 保持凭据输入键白名单与长度/空白校验，避免向密文写入非预期键。

### 6.3 可观测性

- 保持既有结构化日志字段：`connectionId` / `platform='QQ'` / `reason`（`IM_SIGNATURE_INVALID` 或 `IM_TIMESTAMP_OUT_OF_WINDOW`）/ `statusCode` / `durationMs`，遵守 `contracts/observability.md`。
- 不新增敏感字段：禁止记录 `appSecret`、历史 `botSecret`、seed、派生私钥、完整公钥与签名/请求原文字节。
- 既有回调验签失败告警与 IM 连接健康状态语义不变。

### 6.4 可靠性与兼容性

- 存量 QQ 接入无需迁移即可继续收发与通过回调校验；同时存在 `appSecret` 与 `botSecret` 时以 `appSecret` 为准。
- App Secret 轮换后即时生效，无缓存残留；错误配置（空密钥、错误显式公钥）确定性失败且可恢复。
- 非 QQ 平台、QQ 非回调链路（消息发送、WebSocket Gateway、通知出站）及 IM 入站归一路由无行为回归。

## 7. 项目结构（影响面，不展开文件级改动）

| 区域 | 影响面 | 说明 |
|---|---|---|
| `contracts/im-integration.graphql` | 注释口径更新 | `ImCredentialInput` 的 QQ 凭据键说明去掉 `botSecret` |
| `servers/agent-api` GraphQL schema | 注释同步 | 手写 schema 中的同段注释与契约保持一致 |
| `servers/agent-api` IM 配置与服务 | 凭据白名单/必填键/密钥解析 | QQ 仅要求 `appSecret`；历史映射兼容读取；更新合并与必填校验按新口径 |
| `servers/agent-api` QQ 验签与回调 | seed 派生/公钥派生/验签/OpCode 13 | 统一密钥派生实现；未配置公钥自动派生；OpCode 13 使用解析后的有效密钥 |
| `servers/agent-api` QQ 平台客户端与网关 | 密钥读取统一 | 复用有效密钥解析，保持既有协议行为 |
| `apps/agent-web` IM 表单与弹窗 | 字段与校验收敛 | 移除 `botSecret` 字段；更新 `publicKey` 可选说明；不改变其他平台字段 |
| `docs/knowledges/domain/F0-常驻Bot` | 领域模型同步 | 凭据白名单、验签与密钥派生口径、历史兼容不变量 |
| 测试代码与夹具 | 口径同步 | 单元/集成测试改为 App ID + App Secret；新增自动派生与历史回退覆盖（测试矩阵由下游实现方案展开） |

## 8. 验证策略（分层职责，测试矩阵由下游实现方案展开）

| 层级 | 验证重点 | 归属 |
|---|---|---|
| 纯函数/单元 | seed 派生规范向量（含非 ASCII、短密钥、32 字节及以上）、公钥派生式验签、hex/base64/sha256 旧分支不再生效、显式公钥优先与失败不回退、有效密钥解析优先级与历史回退 | 下游实现方案细化用例 |
| 前后端配置单元 | 前端 QQ 凭据字段仅 `appSecret` 且必填；后端白名单/必填键；`botSecret` 输入被拒绝；历史记录编辑保存不失败 | 下游实现方案细化用例 |
| IM 集成/回调 | 仅 App ID + App Secret 创建 QQ 接入；未配置公钥时 OpCode 13 响应可验、事件回调验签通过；错误签名/超窗仍 401；历史 `appSecret + botSecret` 与仅 `botSecret` 回退场景；轮换 `appSecret` 后立即生效 | 下游实现方案细化用例 |
| 回归 | Slack/飞书/企业微信/个人微信接入与回调、QQ REST 发消息与 WebSocket Gateway、通知出站无回归 | 下游实现方案细化用例 |

> 实施层验证必须使用「按 QQ v2 规范派生的密钥对」构造签名夹具，不得继续以 hex 64 位或 SHA-256 派生作为期望基准。

## 9. 验收标准

| 编号 | 验收标准 | 对应目标 |
|---|---|---|
| A1 | QQ 新建/编辑表单仅要求 App ID（publicConfig）与 App Secret（credentials），不展示 Bot Secret；仅填这两项可成功保存（WEBHOOK / WEBSOCKET） | G1 |
| A2 | 后端 `CREDENTIAL_KEYS.QQ` 与 `requiredCredentialKeys('QQ', mode)` 仅接受/要求 `appSecret`；先键白名单后必填校验：任何包含 `botSecret` 的提交（无论是否同时传 `appSecret`）返回 `im credential key invalid`；无非法键但缺 `appSecret`/空白返回 `im credentials required` | G1 |
| A2b | 显式配置 `publicConfig.publicKey` 且无任何有效密钥时，`op=13` 回调返回 `401 {"ok":false}`（不返回 `200 {}`、不发生空 seed 异常） | G3 |
| A3 | 未配置 `publicConfig.publicKey` 时，OpCode 13 响应签名与事件回调验签均由 App Secret 按 QQ v2 seed 规则自动派生完成并通过 | G3、G4 |
| A4 | 配置了 `publicConfig.publicKey` 时验签优先使用该公钥；错误公钥或错误签名/超窗返回 401 且不回退派生公钥 | G3 |
| A5 | seed 派生符合「UTF-8 字节循环重复至 ≥32 字节截取前 32 字节」，非 ASCII App Secret 按 UTF-8 字节处理且派生结果稳定可复现 | G4 |
| A6 | 历史含 `appSecret + botSecret` 的接入不迁移即可正常回调、验签、发送与编辑保存，且统一优先 `appSecret`；仅含 `botSecret` 时回退可用 | G2 |
| A7 | 响应 `configuredCredentials` 不回显明文；日志与错误不泄露密钥、seed、公钥全文或签名原文 | 安全 |
| A8 | 契约注释、GraphQL schema 注释与 `docs/knowledges/domain/F0-常驻Bot` 同步更新，无 QQ 需要 Bot Secret 的过期描述；其他平台行为无回归 | G5 |

## 10. 相关文档

- [[../../product/draft/20270102-im-qq-remove-bot-secret.md]] — 产品方案（PRD，Issue #952）
- [Issue #952](https://github.com/Deliay/z-agent-gear/issues/952) — 需求来源
- `contracts/im-integration.graphql` — IM 双向交互闭环 GraphQL 契约
- `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md` — 常驻 Bot 上下文概览（IM 接入与验签边界）
- `docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md` — ImAppConnection 聚合与 QQ 验签口径
- [[20261225-feat-bot-im-bidirectional-interaction.md]] — IM 双向交互闭环基线技术提案（Issue #895）
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync）
