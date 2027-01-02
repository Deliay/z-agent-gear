---
description: QQ 官方机器人接入移除 Bot Secret 并统一 App Secret 验签（Issue #952）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：更新 GraphQL 契约与手写 schema 注释、agent-api 凭据白名单/必填键收敛与 QQ App Secret 历史只读回退、QQ Bot API v2 规范 Ed25519 seed 派生与公钥自动派生、回调 OpCode 13 与事件验签统一 fail-closed、QQ REST/WS 有效密钥读取统一、agent-web 表单移除 botSecret 并补充公钥自动派生说明、单测/前端测试/API 集成测试矩阵、零数据库迁移与数据模型执行顺序、上线单（发布顺序/回滚/监控/环境变量）、代码事实核对与计划期裁决、验收 checklist；含独立 API 集成测试 spec
type: Permanent
---

# QQ 官方机器人接入移除 Bot Secret 并统一 App Secret 验签 - 实现方案

**功能名称**：QQ 官方机器人接入凭据收敛为 App ID + App Secret（Issue #952）
**关联 PRD**：[[../../product/draft/20270102-im-qq-remove-bot-secret.md]]
**关联技术提案**：[[../proposals/20270102-fix-im-qq-remove-bot-secret.md]]
**实现计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-im-qq-remove-bot-secret`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`（平台说明与核心不变量 #32）与 `docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`（`ImAppConnection` 凭据白名单与 QQ 接入/验签/兼容口径）。本实现计划不新增/修改领域概念、聚合字段、状态机、权限或持久化结构；实现期仅做一致性核对，若发现代码事实与领域模型不一致则按 `common-rules.md`「代码 > 契约 > 领域模型文档」回写修正领域模型。

> 本计划是 [[../proposals/20270102-fix-im-qq-remove-bot-secret.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、错误码、数据模型与密钥派生规则以技术提案 §2~§6 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-fix-im-qq-remove-bot-secret-api-spec.md]]。
>
> **上游审核状态**：方案审核通过，问题清单与待确认事项均为空。本节点不修改上游 PRD / 技术提案 / 领域模型语义，仅新增实现方案与独立 API 集成测试 spec。

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G5 / 验收 A1~A8 拆解为可执行任务：

1. **凭据口径收敛（G1 / A1 / A2）**：`agent-web` QQ 表单仅展示必填 `App Secret`（`publicConfig.appId` 为公开配置必填）；`agent-api` `CREDENTIAL_KEYS.QQ` 与 `requiredCredentialKeys('QQ', mode)` 仅接受/要求 `appSecret`；任何含 `botSecret` 的凭据提交返回 `im credential key invalid`，无非法键但缺/空白 `appSecret` 返回 `im credentials required`。
2. **历史数据零迁移兼容（G2 / A6）**：存量 `ImAppConnection.credentials.botSecret` 不改库；运行时有效密钥解析统一为 `appSecret` 去空白优先、为空时只读回退 `botSecret` 去空白；历史含 `appSecret + botSecret` 的接入编辑名称/模式/启停不失败；仅含 `botSecret` 的历史接入可继续收回调/发消息，但编辑保存按必填口径需补 `appSecret`。
3. **Webhook 验签与 OpCode 13 开箱可用（G3 / A3 / A4 / A2b）**：`publicConfig.publicKey` 去空白非空时优先使用且失败不回退；留空时由有效密钥按 QQ Bot API v2 规范派生公钥；`op=13` 响应使用有效密钥派生私钥签名；显式公钥验签通过但有效密钥为空时 `op=13` 返回 `401 {"ok":false}`，不得返回 `200 {}` 或发生空 seed 异常。
4. **Ed25519 seed 派生对齐官方规范（G4 / A5）**：统一实现「有效密钥 UTF-8 字节循环重复至 `>= 32` 字节后截取前 32 字节」的 seed 派生，替换 hex / base64 / SHA-256 旧分支；非 ASCII 密钥稳定可复现。
5. **契约、测试与文档一致（G5 / A7 / A8）**：同步 `contracts/im-integration.graphql` 与手写 schema 注释；更新受影响单测/前端测试/API 集成测试夹具与断言；日志与响应不泄露密钥/seed/公钥全文/签名原文；其他平台无回归。

### 1.2 在范围

- **contract**：`contracts/im-integration.graphql` 的 `ImCredentialInput` 注释口径更新；`servers/agent-api/src/graphql/schemas/im-integration.ts` 同段注释逐字同步；无字段/类型/枚举/错误码变更，`apps/*/src/graphql/generated/**` 零 diff。
- **backend（仅 `servers/agent-api`）**：平台配置白名单/必填键；新增 QQ 有效密钥解析与有效校验公钥解析纯函数；`qq-verifier` seed 派生与 OpCode 13/公钥派生；`im-callbacks` QQ 路由非配置公钥自动派生、`op=13` 有效密钥校验与签名；`qq-platform-client` / `qq-ws-gateway` 读取有效密钥；对应单元测试。
- **frontend（仅 `apps/agent-web`）**：`im-form.ts` QQ 字段与 `publicKey` 自动派生说明；`ImAppConnectionDialog` 渲染公开配置字段 `hint`；L1/L2 测试与真实浏览器窄视口验证；列表卡片历史 `botSecret` 徽标展示回归。
- **infra**：无生产配置/部署/镜像/环境变量变更；仅上线单与发布顺序说明。
- **qa**：`servers/agent-api` 单元测试、`apps/agent-web` unit/browser 测试、`tests/api/src/agent-api/bot-im-integration-support.ts` 与 `bot-im-integration.test.ts` 夹具更新及新增 `API-QQ1~13` 集成用例（含 QQ 管理鉴权、跨租户读写隔离与跨租户/跨连接回调验签隔离）；独立 API spec 文档；既有非 QQ 平台与 QQ 业务链路回归。
- **文档**：本实现方案与独立 API 集成测试 spec；领域模型与上游文档已由提案提交，不在本节点重复修改。

### 1.3 不在范围

- **其他子项目生产代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 零改动（无管理员接口/控制器协议/云容器/CLI/后台页面变更）。
- **其他 IM 平台**：Slack / 飞书 / 企业微信 / 个人微信的凭据白名单、表单字段、回调验签、网关与通知适配器行为不变。
- **QQ 非回调业务语义**：REST 发消息端点、WebSocket Gateway 协议/intents/重连、访问令牌缓存与配额/被动窗口/阶段进度/审批动作语义不变（仅密钥来源解析统一）。
- **数据迁移与物理清理**：不新增/修改集合、字段、索引、迁移；不物理删除、回填或批量改写历史 `botSecret`；不新增缓存或缓存派生密钥/公钥；轮换 `appSecret` 无缓存残留。
- **契约新增能力**：不新增 GraphQL 字段/类型/枚举/错误码/查询/mutation；不改变回调路径 `/api/im/:connectionId/qq/events`、HTTP 状态码语义（除技术提案明确的空有效密钥 `op=13` 401）或 `PUBLIC_BASE_URL` 生成规则。
- **显式公钥体系改造**：不自动探测/校验用户填写的 `publicConfig.publicKey`，不改变「显式优先、留空派生、显式失败不静默降级」。
- **全栈 E2E / 运维监控新增**：不新增 `tests/e2e` 用例、不新增环境变量/监控指标/日志字段；不修改历史锁定提案 `20261225-feat-bot-im-bidirectional-interaction.md` 与既有 PRD/提案/领域模型语义。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线与 RED<br/>contract/schema 注释同步 + 现有 QQ 测试改为 App Secret 口径先红<br/>新增 qq-secret/seed/表单/API 用例先红]
    P1[Phase 1 纯函数事实源<br/>im-platform-config：QQ 仅 appSecret<br/>qq-secret.ts：resolveQqSecret + resolveQqVerificationPublicKey<br/>qq-verifier.ts：v2 seed 派生 / 公钥 / OpCode 13]
    P2[Phase 2 回调与出站链路接入<br/>im-callbacks.ts：自动派生公钥 + 有效密钥 op13 + 空密钥 401<br/>qq-platform-client / qq-ws-gateway：有效密钥解析]
    P3[Phase 3 服务层与单元测试收口<br/>im-app-connection-service 历史兼容/校验顺序测试<br/>platform/ws/callback 单测 + 日志脱敏核对]
    P4[Phase 4 agent-web 表单与弹窗<br/>im-form.ts 移除 botSecret + publicKey hint<br/>ImAppConnectionDialog 渲染 hint + L1/L2/browser 测试]
    P5[Phase 5 API 集成与回归<br/>tests/api QQ 夹具改 App Secret + 历史夹具 helper<br/>新增 API-QQ1~13 + 既有 API-IM 回归]
    P6[Phase 6 文档/上线收口<br/>全量 lint/build/test/graphql:check + 独立 API spec 核对 + 上线单]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P5 --> P6
```

- **Phase 0 先行**：先更新 contract 与手写 schema 同段注释；把既有 `im-platform-config.test.ts`、`im-app-connection-service.test.ts`、`qq-platform-client.test.ts`、`qq-ws-gateway.test.ts`、`im-verifiers.test.ts`、`im-form.test.ts`、`tests/api` QQ 夹具中对 `botSecret` 的强制要求与旧派生算法改为新口径，并新增 `qq-secret` / 自动派生 / 历史回退 / 前端表单用例，确认 RED 后再实现，禁止删除断言式假绿。
- **Phase 1 是唯一纯逻辑事实源**：凭据白名单/必填键、有效密钥解析、有效公钥选择、seed 派生与 OpCode 13 签名均落在可单测纯函数；回调、REST、WS、前端不各自实现一套派生或优先级规则。
- **Phase 2 依赖 Phase 1**：回调链路统一先解析有效密钥与有效公钥；REST/WS 仅把 `credentials.appSecret` 直读替换为 `resolveQqSecret(credentials)`；`im-gateway-supervisor` 解密后传参链路无需改动。
- **Phase 3 依赖 Phase 2**：`ImAppConnectionService` 生产代码无需改动（现状校验顺序与合并语义已满足；以测试锁定），补历史 `appSecret+botSecret` / 仅 `botSecret` 的创建/更新/拒绝用例。
- **Phase 4 依赖 Phase 1 的前端口径**：前端表单字段与后端白名单保持同一矩阵；弹窗仅渲染 `imCredentialFieldsFor` 定义字段，历史 `botSecret` 只在列表卡片以服务端 `configuredCredentials` 徽标呈现。
- **Phase 5 依赖 Phase 2/3**：API 集成测试通过真实 GraphQL/HTTP/DB 路径验证验收项，历史数据夹具用受控 DB 直写并注释；既有 QQ 用例全部改用 `appSecret` 与 QQ v2 派生签名，不保留旧派生算法作为期望基准。
- **Phase 6 收口**：三端 lint/build/test 与 `graphql:check` 全绿；核对领域模型/契约注释无过期描述；上线单与回滚口径确认。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动` = 明确不改并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/im-integration.graphql` | 修改（仅注释） | `ImCredentialInput` 注释 QQ 口径改为 `QQ: appSecret（AppId 在 publicConfig.appId；QQ 官方无独立 botSecret）`；其余 Slack/飞书/企业微信/个人微信说明保持提案 §3.1 示例一致；不增删任何 SDL 类型/字段/枚举/错误码 | 提案 §3.1 / §7；PRD 功能点 4 G5 |
| `servers/agent-api/src/graphql/schemas/im-integration.ts` | 修改（仅注释） | `ImCredentialInput` 同段注释与 `contracts/im-integration.graphql` 逐字同步（保持既有 Slack 注释中的 `clientSecret` 等字段口径，避免两处漂移） | 提案 §3.1「契约一致性」 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts`、`apps/admin-web/src/graphql/generated/**` | **零改动** | 注释不影响 SDL 类型/operation；不新增/修改 GraphQL operation；`pnpm --dir apps/agent-web run graphql:check` 作为零漂移守卫 | 提案 §1.3 / §6 D6；`frontend-rules.md` L1 |
| `contracts/im-webhook.md`、`contracts/observability.md` 及其他契约 | **零改动** | 回调路径/验签/时间窗/ACK/错误原因口径不变；无新增日志字段或 env；`im-webhook.md` 未声明 QQ 必须 Bot Secret，§3.1 仅要求同步 `im-integration.graphql` 与手写 schema 注释 | 提案 §1.3 / §3.2 / §6.3 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **修改** | 本需求唯一后端落点：IM 平台配置、QQ 有效密钥解析、QQ 验签/回调、QQ REST/WS 密钥读取及测试 |
| `servers/admin-api` | **零改动** | 不涉及管理后台 GraphQL/租户配置/模型供应商凭据；`CREDENTIAL_ENCRYPTION_KEY` 等既有配置不变 |
| `servers/controller-api` | **零改动** | 不涉及控制器会话/ACP/`session:command`；QQ 密钥解析仅发生在 agent-api |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s、日志采集或部署 manifest |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/Docker 代理/ACP 协议 |

#### 3.2.1 agent-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/im/im-platform-config.ts` | 修改 | ① `CREDENTIAL_KEYS.QQ` 由 `['appSecret', 'botSecret']` 收敛为 `['appSecret']`；② `requiredCredentialKeys('QQ', mode)` 对 `WEBHOOK` / `WEBSOCKET` 均返回 `['appSecret']`；③ **将 `validateCredentialKeys` 从「单循环逐条混检 key 与 secret」拆为两轮遍历**：第一轮遍历全部 `entry.key`，校验 `key` 非空、在当前平台 `allowed` 白名单内且无重复，任一违反立即抛 `im credential key invalid`；第二轮再遍历全部 `entry.secret`，校验 `String(entry.secret ?? '').trim()` 非空，任一为空白抛 `im credentials required`；确保 `[{key:'appSecret',secret:'   '},{key:'botSecret',secret:'B'}]` 这类提交因第二轮之前已扫描到非法键而返回 `im credential key invalid`（而非先命中空白值）；④ `validateCredentialKeys` 仍在 `assertRequiredCredentials` 之前（创建/更新调用顺序不变：先键白名单、后必填键合并校验），任何含 `botSecret`/未知键的提交命中 `im credential key invalid`，无非法键但 `appSecret` 缺/空白命中 `im credentials required`；⑤ `PUBLIC_CONFIG_KEYS.QQ` / `REQUIRED_PUBLIC_CONFIG_KEYS.QQ` 不变（`appId` 必填、`publicKey`/`interactiveButtons` 可选）；其他平台分支不动 | 提案 §2.3 / §3.2 / §4.1 / §5 D1；PRD 功能点 1 / §3.3 功能点 1 / §3.6 |
| `servers/agent-api/src/services/im/qq-secret.ts` | **新增** | 纯函数模块（无 I/O、无日志、无缓存）：① `resolveQqSecret(credentials: Record<string, string> \| null \| undefined): string`：`String(credentials?.appSecret ?? '').trim()` 非空返回；否则 `String(credentials?.botSecret ?? '').trim()` 非空返回（历史只读回退）；否则 `''`；② `resolveQqVerificationPublicKey(publicConfig: Record<string, unknown> \| null \| undefined, effectiveSecret: string): string`：`publicConfig.publicKey` 去空白非空返回原值（trim 后），否则当 `effectiveSecret` 非空时返回 `deriveQqPublicKeyFromSecret(effectiveSecret)`，否则 `''`；显式公钥非空时不派生/不回退；③ 不解析/不返回 seed/私钥，不写日志 | 提案 §2.3 / §3.2 / §4.3 / §5 D3 D5；领域模型 01 §QQ 接入与验签口径 |
| `servers/agent-api/src/services/im/im-verifiers/qq-verifier.ts` | 修改 | ① 将 `privateKeyFromSecret` 的 hex / base64 / SHA-256 多分支替换为唯一 QQ v2 规则：`secret.trim()` 非空 → `bytes = Buffer.from(trimmed, 'utf8')` → `seed[i] = bytes[i % bytes.length]`（`i = 0..31`）→ PKCS#8 前缀 `302e020100300506032b657004220420` + seed 构造 Ed25519 私钥；空/空白密钥直接抛错（不产生空 seed、不除零）；② `deriveQqPublicKeyFromSecret(secret)` 继续输出 SPKI DER 末 32 字节 base64（沿用既有表示）；③ `buildQqOpCode13Response(payload, secret)` 参数语义改为「有效密钥」：`secret.trim()` 为空返回 `null`，否则用 v2 seed 私钥对 `event_ts + plain_token` 签名返回 hex；④ `verifyQqSignature` 与 `loadPublicKey` 既有 PEM / base64 raw / hex / DER 输入形态、时间窗与签名拼接 `timestamp + rawBody` 保持；⑤ 无敏感日志 | 提案 §4.3 / §5 D4；PRD 功能点 2 |
| `servers/agent-api/src/routes/im-callbacks.ts` | 修改 | 仅调整 QQ 路由 `POST /im/:connectionId/qq/events`：① 解密凭据后调用 `resolveQqSecret(credentials)` 得 `effectiveSecret`，调用 `resolveQqVerificationPublicKey(publicConfig, effectiveSecret)` 得 `effectivePublicKey`；② `verifyQqSignature` 使用 `effectivePublicKey`（显式公钥优先；留空由有效密钥派生；两者皆无时传 `''` 走既有 fail-closed 401）；③ 验签失败/时间窗超窗保持既有 401 与脱敏日志 `IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW`，不写 `ImInboundEvent`；④ 验签通过且 `payload.op === 13` 时先判断 `effectiveSecret`：为空则记脱敏日志 `reason: 'IM_CREDENTIALS_UNAVAILABLE'`（与 `im-callbacks.ts` 既有 L77 同一字面量口径，不新增/修改 `im-errors.ts` 错误枚举）并返回 `401 {"ok":false}`（不调用 `buildQqOpCode13Response`、不写事件）；非空则调用 `buildQqOpCode13Response(payload, effectiveSecret)`，响应仍为 `200 {plain_token, signature}`（载荷缺字段时沿用既有 `response ?? {}` 返回 `200 {}` 行为，见 §8.2 D3）；⑤ 其他事件路径、动作回调、入箱与健康标记不变；⑥ 全链路日志不得包含密钥/seed/公钥全文/签名原文 | 提案 §3.2 / §4.3 / §6.2 / §6.3；PRD 功能点 2 / §3.6 |
| `servers/agent-api/src/services/im/platforms/qq-platform-client.ts` | 修改 | `qqAccessToken` 与 `testConnectivity` 中请求体 `clientSecret` 改取 `resolveQqSecret(credentials)`（`appSecret` 优先、历史 `botSecret` 回退）；端点、请求头、消息路径、配额/网络错误语义不变 | 提案 §2.3 / §5 D3；PRD 功能点 3 |
| `servers/agent-api/src/services/im/gateways/qq-ws-gateway.ts` | 修改 | `fetchGateway` 中 `clientSecret` 改取 `resolveQqSecret(this.credentials)`；Gateway URL/token/Identify/Heartbeat/重连与 intents 不变 | 提案 §2.3 / §5 D3；PRD 功能点 3 |
| `servers/agent-api/src/services/im/im-app-connection-service.ts` | **零改动（以测试锁定）** | 现状 `create` 先 `validateCredentialKeys` 再 `assertRequiredCredentials`；`update` 先校验新输入键白名单，再与历史映射合并（保留历史 `botSecret`），最后按新口径仅校验 `appSecret`；`configuredCredentials` 只返回 `credentialKeys` 键名且不主动改写历史密文；均与提案 §3.2 / §4.1 一致。若实现发现不满足则由测试先红再最小改动（预计无需） | 提案 §3.2 / §4.1；代码事实 F2 |
| `servers/agent-api/src/services/im/im-gateway-supervisor.ts`、`im-bootstrap.ts` | **零改动** | 网关 supervisor 已通过 `decryptConnectionCredentials` 解密后把完整凭据映射传给网关构造器；有效密钥解析在 `QqWsGateway` 消费侧统一完成，无需改 supervisor | 提案 §2.3；代码事实 F5 |
| `servers/agent-api/src/models/im-app-connection.ts`、`src/services/im/im-errors.ts`、`src/services/im/im-verifiers/index.ts` | **零改动** | 不新增集合/字段/索引/错误码；`im-verifiers/index.ts` 已 `export * from './qq-verifier.js'`，`qq-secret.ts` 按需直接导入或由调用方显式导入，不改变错误白名单 | 提案 §4.1 / §4.2 / §5 D6 |

#### 3.2.2 agent-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/im/im-platform-config.test.ts` | 修改 | 新增/更新：`validateCredentialKeys('QQ', [{key:'botSecret',...}])`、`[{key:'appSecret'},{key:'botSecret'}]` 与 **混合/顺序用例 `[{key:'appSecret',secret:'   '},{key:'botSecret',secret:'B'}]`** 均抛 `im credential key invalid`（证明两轮遍历先完成全部键白名单校验，再校验 secret 非空）；`assertRequiredCredentials('QQ','WEBHOOK'/'WEBSOCKET',{appSecret:'x'})` 通过、`{}`/`{appSecret:'  '}`/`{botSecret:'x'}` 抛 `im credentials required`；`validatePublicConfig('QQ',{appId:'a'})` 与 `{appId:'a', publicKey:'x', interactiveButtons:false}` 保留；顺手同步更新既有 `isOAuthConfigured('QQ', { appId: 'a' }, ['appSecret', 'botSecret'])` 调用为 `['appSecret']`（可保留历史数组 `['appSecret','botSecret']` 仍返回 false 的回归断言），保持 QQ 测试口径零残留；其他平台白名单/必填断言保留 | 提案 §3.2 / A2；PRD 功能点 1 |
| `servers/agent-api/src/services/im/qq-secret.test.ts` | **新增** | `resolveQqSecret`：`appSecret` 去空白优先、同时存在 `botSecret` 仍取 `appSecret`、`appSecret` 空白/缺失回退 `botSecret`、两者空白返回 `''`、null/undefined 安全返回 `''`；`resolveQqVerificationPublicKey`：显式 `publicConfig.publicKey` 去空白非空时原样优先（即使有效密钥存在且不同）、空白/缺省时由有效密钥派生并与 `deriveQqPublicKeyFromSecret(secret)` 相等、无有效密钥且无显式公钥返回 `''`、显式公钥存在但有效密钥空仍返回显式公钥（供事件验签，op=13 另行拒绝） | 提案 §4.3 / §5 D3 D5；领域模型 01 |
| `servers/agent-api/src/services/im/im-verifiers/im-verifiers.test.ts` | 修改 | QQ 用例改以「QQ v2 规范派生密钥对」构造签名与公钥，不再使用旧 hex/base64/sha256 基准：① 已知向量：短密钥 `<32` 字节循环填充（如 `"abc"` → 32 字节 `"abcabc..."`）、32 字节及以上截断前 32 字节、非 ASCII 字符（如中文/emoji UTF-8 多字节）派生结果确定且与独立实现向量一致；② `deriveQqPublicKeyFromSecret` 输出可验签；③ 旧 SHA-256 派生 / hex 解码 / base64 解码假定密钥产生的签名或公钥不再与 `verifyQqSignature` 互通（反向断言旧分支失效）；④ `buildQqOpCode13Response` 对 `event_ts + plain_token` 签名可用派生公钥验签，缺字段返回 null，空/空白密钥返回 null；⑤ 空白密钥调用 `deriveQqPublicKeyFromSecret` 抛错不产生空 seed；⑥ 错误签名/篡改 body/超窗/缺签名仍判 `IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW`；保留 Slack/飞书/WeCom 既有断言 | 提案 §4.3 / §8 / §9 A3 A4 A5；PRD 功能点 2 |
| `servers/agent-api/src/services/im/im-app-connection-service.test.ts` | 修改（追加 QQ 场景） | ① 仅 `appSecret` 创建 QQ `WEBHOOK` 与 `WEBSOCKET` 成功，`configuredCredentials` 仅 `['appSecret']`、DB 密文不含明文；② 仅 `botSecret` 或 `appSecret + botSecret` 创建均抛 `im credential key invalid` 且不落库；③ `credentials: []` / 仅空白 `appSecret` 创建抛 `im credentials required`；缺 `publicConfig.appId` 抛 `IM_INVALID_CONFIGURATION`；④ 直接插入/构造历史含 `appSecret + botSecret` 文档后，`update` 只改名称/启停/公开配置成功且不重填凭据、密文/历史键保留、`configuredCredentials` 可含历史 `botSecret`；提交 `botSecret` 仍抛 `im credential key invalid`；⑤ 仅含历史 `botSecret` 文档 `update` 名称时抛 `im credentials required`，仅补 `appSecret` 后成功，后续映射同时含两键但运行时优先 `appSecret`；⑥ 轮换 `appSecret` 后密文变化、旧值不可用（可解密断言）；其他 Slack/Feishu/WECHAT 既有断言保留 | 提案 §3.2 / §4.1 / A2 A6；PRD 功能点 1/3 |
| `servers/agent-api/src/routes/im-callbacks.test.ts` | 修改（追加 QQ 路由场景） | 构造 QQ 连接（加密凭据）：① 未配置 `publicConfig.publicKey`，用 App Secret 按 v2 派生密钥签名 `op=13` 请求 → `200 {plain_token, signature}`，再用派生公钥验 `event_ts+plain_token` 通过；② 同连接合法事件签名 → `200 {"ok":true}` 且 `imInboundService.accept` 调用，入箱事件不含密钥；③ 非 ASCII/短 App Secret 自动派生验签通过；④ 显式 `publicConfig.publicKey` 为 keyA 公钥、有效密钥为 keyB：keyA 签名通过（不校验 keyB 派生），keyB 签名 401（显式失败不回退）；⑤ 显式公钥 + 有效密钥空（`credentialsEncrypted` 为合法密文但解密映射为 `{}` 或 `appSecret`/`botSecret` 均为空白，保证通过严格解密进入验签；不以 `credentialsEncrypted:null` 替代）：用显式公钥对应私钥签名 `op=13` 请求，验签通过后返回 `401 {"ok":false}`，不调用 `buildQqOpCode13Response`/不写事件；同连接普通事件凭显式公钥验签可 `200`；⑥ 历史 `appSecret + botSecret`：用 `appSecret` 派生签名通过，用 `botSecret` 派生签名 401；⑦ 仅历史 `botSecret`：用 `botSecret` 派生签名 `op=13` 与事件均通过；⑧ 缺签名/错误签名/超窗返回 401 且不调用 `accept`；⑨ 响应/日志 mock 断言不含密钥明文（若需 mock logger 仅断言字段不含敏感值） | 提案 §3.2 / §4.3 / A3 A4 A2b A6 A7；PRD 功能点 2/3 |
| `servers/agent-api/src/services/im/platforms/qq-platform-client.test.ts` | 修改（追加回退/优先级） | 更新 `creds` 去掉 `botSecret`；测试连通/消息请求体 `clientSecret` 等于 `appSecret`；追加仅 `botSecret` 时回退取令牌；同时存在时取 `appSecret` 而忽略 `botSecret`；既有 DM/群/频道路径、按钮、429 配额断言保留 | 提案 §2.3 / §5 D3；PRD 功能点 3 |
| `servers/agent-api/src/services/im/gateways/qq-ws-gateway.test.ts` | 修改（追加回退/优先级） | 构造凭据移除 `botSecret` 并保留 `appSecret` 断言；追加仅 `botSecret` 时换取 token 的 `clientSecret` 使用 `botSecret`；同时存在优先 `appSecret`；Identify 不含密钥、intents/重连/Invalid Session 既有断言保留 | 提案 §2.3 / §5 D3；PRD 功能点 3 |
| `servers/agent-api/src/services/im/im-gateway-supervisor.test.ts` | **零改动（回归验证）** | QQ 网关构造仍使用解密凭据映射；既有租约/revision/重启测试作为回归；新增密钥优先级由 `qq-ws-gateway.test.ts` 覆盖 | 提案 §2.3；代码事实 F5 |
| `servers/agent-api/src/graphql/schemas/im-integration.test.ts` | 修改（追加静态断言） | 断言手写 schema 的 `ImCredentialInput` 注释含 QQ 仅 `appSecret` 口径且不含 `QQ: appSecret / botSecret`；与 `contracts/im-integration.graphql` 对应注释一致；既有枚举/无重复类型/错误白名单断言保留 | 提案 §3.1「契约一致性」；PRD 功能点 4 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/im-form.ts` | 修改 | ① `imCredentialFieldsFor('QQ', mode)` 对 `WEBHOOK` / `WEBSOCKET` 仅返回 `[{ key: 'appSecret', label: 'App Secret', required: true }]`，移除 `botSecret`；② `ImPublicConfigFieldDef` 增加可选 `hint?: string`；QQ 公开配置字段保持 `appId` 必填、`publicKey` 可选、`interactiveButtons` 可选，并为 `publicKey` 补充 `hint: '留空时自动使用 App Secret 按 QQ 官方规范派生 Ed25519 公钥'`（可同时补 `placeholder: '留空自动派生'`，不改既有 label `'回调公钥（Ed25519，可选）'`）；③ `validateImAppConnectionForm` / `collectCredentials` 依据字段定义工作：QQ 缺/空白 `appSecret` 返回 `请填写必填凭据：App Secret`（文案不含 Bot Secret）；编辑时 `configuredCredentials` 含 `appSecret` 可留空保存；仅含历史 `botSecret` 仍要求补 `appSecret`（PRD §3.6）；即使旧缓存表单 `values.credentials` 残留 `botSecret`，`collectCredentials` 也不会提交未在当前平台字段定义中的键；④ 其他平台字段矩阵/校验/提交映射不变 | 提案 §2.3 / §3.1；PRD 功能点 1/3；§8.2 D5 D6 |
| `apps/agent-web/src/components/settings/ImAppConnectionDialog.tsx` | 修改 | 公开配置文本输入在 `Input` 下方渲染 `field.hint`（`text-xs text-muted-foreground break-words`，符合 ≥12px 与语义 Token，无硬编码色值）；凭据/公开配置仍由 `imCredentialFieldsFor`/`imPublicConfigFieldsFor` 驱动，因此 QQ 不再出现 Bot Secret 字段；编辑时只给当前展示字段显示「已配置」徽标（历史 `botSecret` 不出现在弹窗字段区，也不作为必填依据）；其余轮换确认/错误提示/提交逻辑不变 | 提案 §2.3 / §3.1；PRD 功能点 1/3 / §3.5；`ui-ux-standards.md` |
| `apps/agent-web/src/components/settings/ImIntegrationSection.tsx`、`src/lib/im-labels.ts`、`src/graphql/im.ts` | **零改动（回归验证）** | 列表卡片继续渲染服务端 `configuredCredentials` 键名徽标（历史 QQ 可显示 `botSecret 已配置`，仅表示历史已存、不显示明文）；不新增字段/文案映射；GraphQL 文档不改 | 提案 §3.1「已配置凭据展示分工」；PRD 功能点 3 |
| `apps/agent-web/src/graphql/generated/**` | **零改动** | 无 SDL 类型变化；不得手改生成物 | 提案 §3.1；`frontend-rules.md` |

#### 3.3.2 agent-web 测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/__tests__/im-form.test.ts` | 修改 | 更新 QQ 凭据字段矩阵断言为仅 `['appSecret']`（`WEBHOOK` 与 `WEBSOCKET` 均覆盖）；公开配置矩阵保持 `appId` 必填/`publicKey` 可选/`interactiveButtons` 可选并断言 `publicKey.hint` 含自动派生语义；新增 QQ 表单校验：缺 App ID 提示 App ID、缺 App Secret 提示 `请填写必填凭据：App Secret` 且文案不含 Bot Secret；创建 payload 只含 App ID + App Secret 时凭据仅 `appSecret`；旧缓存 `values.credentials.botSecret` 不进入 payload；编辑历史已配置 `['appSecret','botSecret']` 留空可通过、仅 `['botSecret']` 需补 `appSecret`；其他平台矩阵断言保留 | 提案 §3.1 / A1；PRD 功能点 1/3 |
| `apps/agent-web/src/components/settings/__tests__/ImAppConnectionDialog.test.tsx` | 修改（追加 QQ 场景） | 新增：① 新建 QQ（Webhook/WebSocket 任一覆盖）时凭据区只显示 `App Secret`、不显示 `Bot Secret`，「回调公钥（Ed25519，可选）」下方可见自动派生说明；仅填接入名称、App ID、App Secret 可提交成功，mutation payload `publicConfig: {appId}`、`credentials: [{key:'appSecret',secret}]`；② 缺 App Secret 时显示 `请填写必填凭据：App Secret` 且不调用 mutation；缺 App ID 显示提示且不调用 mutation；③ 编辑历史 QQ 导入 `configuredCredentials: ['appSecret','botSecret']`、`publicConfig.publicKey` 已配置：弹窗仅显示 App Secret 字段且显示已配置徽标（无 Bot Secret 字段/徽标），只改名称保存不提交 `credentials`；④ 编辑仅历史 `botSecret` 徽标的 QQ 记录：不填 App Secret 被本地校验拦截提示补 App Secret，填写后可保存且只提交 `appSecret`；⑤ 现有 Slack/WECHAT/轮换二次确认/错误映射用例保留 | 提案 §3.1 / PRD 功能点 1/3 A1 |
| `apps/agent-web/src/components/settings/__tests__/ImIntegrationSection.test.tsx` | 修改（追加历史徽标） | 追加历史 QQ 接入 mock（`configuredCredentials: ['botSecret']` 或 `['appSecret','botSecret']`）断言列表卡片如实显示历史键名徽标、不显示明文、不将历史键渲染为编辑弹窗必填项（弹窗由自身测试覆盖）；既有管理员/成员视图、回调地址、启停、删除、空态断言保留 | 提案 §3.1；PRD 功能点 3 验收「列表卡片徽标」 |
| `apps/agent-web/src/components/settings/__tests__/ImIntegration.browser.test.tsx` | 修改（追加/扩展现有窄视口用例） | 在 320px 窄视口 + 暗色主题用例中打开 QQ 新建弹窗，断言自动派生 hint 与长文案 `break-words`/无横向溢出（`scrollWidth - clientWidth <= 1`）、字号 ≥12px、无 Bot Secret 字段；保留现有全部浏览器用例 | PRD §3.5；`frontend-rules.md` 布局与溢出；`ui-ux-standards.md` |

#### 3.3.3 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 后台无 IM 官方应用接入表单/凭据配置页，不共享 `im-form.ts`/弹窗；无需调整 | 提案 §1.3 / §7 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无后端服务/端口/镜像/Secret/K8s/Aspire 参数变更；按既有流程发布 `agent-api` 与 `agent-web` 产物 | 提案 §1.3 / §6.4 |
| 环境变量 / 依赖 / 缓存 | **零改动** | 不新增或修改 `CREDENTIAL_ENCRYPTION_KEY`、`PUBLIC_BASE_URL`、`IM_QQ_API_BASE_URL` 等 env/Secret；不新增 npm 依赖（仅 Node 内置 `crypto`）；不新增 Redis key/缓存/迁移 | 提案 §4.2 / §5.2 / §6.4 |
| 可观测性 | **零改动（实现口径约束）** | 不新增日志字段/指标/告警规则；沿用既有 `IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW` / `IM_CREDENTIALS_UNAVAILABLE` 脱敏原因码与 `connectionId/platform/statusCode/durationMs` 字段；禁止记录密钥/seed/公钥全文/签名原文 | 提案 §6.3；`contracts/observability.md` |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：agent-api 纯函数/单元与前端字段/弹窗逻辑为 unit，真实布局/溢出归 browser，后端业务分支与协议闭环归 L3 `tests/api`；本需求不新增全栈 E2E 用例。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/bot-im-integration-support.ts` | 修改 | ① `qqCredentials()` 改为只返回 `[{ key: 'appSecret', secret }]`；② `qqPrivateKey`/`deriveQqPublicKey`/`signQqRequest` 移除 hex/base64/SHA-256 分支，统一使用 QQ v2 seed（UTF-8 字节循环填 32 字节），参数改名为 `secret`/`appSecret`；③ 新增 `qqSeedFromSecret`（测试独立实现作对照）、`encryptImCredentialsForDb(map)`（AES-256-GCM，复用 `CREDENTIAL_ENCRYPTION_KEY`，输出 `{iv,ciphertext,tag}` 对象）与配套 `decryptImCredentialsForDb(encrypted)`（解密并解析 JSON 映射，供 API-QQ3/8/9/10 断言 DB 密文映射，不打印明文）；④ 新增 `HAS_CREDENTIAL_KEY = Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY)` / `NEED_DB_CREDENTIAL_KEY = NEED_DB || !HAS_CREDENTIAL_KEY` 门控（或复用 `assertImEnv` 显式校验并由用例 `skipIf` 标注），缺 `CREDENTIAL_ENCRYPTION_KEY` 时加密/解密 helper 显式抛错，避免与 `NEED_DB` 脱节导致假绿；⑤ 新增受控 DB 夹具 helper `setLegacyQqConnectionCredentials(connectionId, credentialsMap, options?)` 用于写入历史 `appSecret+botSecret` / 仅 `botSecret` / 仅显式公钥无有效密钥的存量密文与 `credentialKeys`（注释说明仅测试兼容场景），同步更新 `publicConfig` 可选参数；⑥ 清理 tracker 既有逻辑不变；⑦ 新增 `verifyQqSignatureWithPublicKey`/`deriveQqPublicKey` 帮助断言 op=13 响应签名 | 技术提案 §8；PRD 功能点 2/3；`tests/api/AGENTS.md` Mock 协议保真 |
| `tests/api/src/agent-api/bot-im-integration.test.ts` | 修改 | ① 既有 `createQqWithSecret`、`bindViaQqLink` 及各 QQ 用例全部改为 `appSecret` 口径（不再提交 `botSecret`，签名使用 appSecret 的 v2 派生私钥）；`createQqWithSecret` 可保留显式 `publicKey`（由 appSecret 派生）以保持既有用例覆盖；② 既有 QQ 消息/路由/阶段进度/配额/审批回归断言保留；③ 新增 `describe`/用例 **API-QQ1~13**（见独立 API spec）：创建/校验顺序（含混合空白 App Secret + botSecret 顺序）/编辑与历史兼容/自动派生 op13/事件验签/显式公钥优先与失败不回退/显式公钥无有效密钥 op13 401/历史优先级/仅历史回退/轮换立即生效/非法与停用 401/非 QQ 平台回归/**QQ 管理鉴权与跨租户/跨连接隔离**；API-QQ4 等入箱断言使用 `waitFor` 不复用瞬态 `status:'PENDING'` 硬断言 | 结论见 [[20270102-fix-im-qq-remove-bot-secret-api-spec.md]] |
| `tests/e2e/**` | **零改动** | 不新增 E2E spec/用例、不扩大 `@smoke`；UI 字段与弹窗行为由 L2 unit/browser 覆盖，后端协议由 L3 API 覆盖 | `frontend-testing-architecture.md` §6；提案 §8 |
| 五子项目既有单测/构建回归 | 执行 | `agent-api` 受影响单测与 build；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动 build/test 回归；`agent-web` lint/build/test:unit/test:browser；`tests/api` 串行回归 | `common-rules.md`；`tests/api/AGENTS.md` |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 凭据白名单/必填键与两轮校验顺序 | `im-platform-config.test.ts` 断言 QQ 仅 `appSecret`、`botSecret` 提交 `im credential key invalid`、混合 `[{key:'appSecret',secret:'   '},{key:'botSecret',secret:'B'}]` 仍 `im credential key invalid`、无非法键缺/空白 `appSecret` `im credentials required` | 修改 `CREDENTIAL_KEYS.QQ` 与 `requiredCredentialKeys('QQ', *)` 为 `['appSecret']`，并把 `validateCredentialKeys` 拆为「第一轮全部键校验（非空/白名单/去重）→ 第二轮全部 secret 非空」两轮遍历 | 核对 `validateCredentialKeys` 整体先于 `assertRequiredCredentials` 不回退；混合空白值不得先抛必填错误；其他平台矩阵不变 |
| S2 有效密钥解析 | `qq-secret.test.ts` 断言 `appSecret` 去空白优先、历史 `botSecret` 回退、两者空白空串 | 新增纯函数 `qq-secret.ts` | 抽离显式公钥选择到 `resolveQqVerificationPublicKey`，回调不重复分支 |
| S3 QQ v2 seed 派生与验签 | `im-verifiers.test.ts` 使用官方向量（短/长/非 ASCII）断言派生公私钥互通，旧 hex/base64/sha256 分支失效，空密钥拒绝 | 替换 `qq-verifier.ts` 的 `privateKeyFromSecret` 并调整 `buildQqOpCode13Response` 空值处理 | 保持 `deriveQqPublicKeyFromSecret` 输出格式与 `verifyQqSignature` 输入形态；提取 seed 函数供测试对齐 |
| S4 回调自动派生与 fail-closed | `im-callbacks.test.ts` 断言未配置公钥时 op13/事件通过、显式公钥优先且不回退、显式公钥+空有效密钥 op13 401、历史回退与优先级 | 修改 QQ 路由 effective secret/publicKey 解析与 op13 分支 | 确认所有失败分支无 `ImInboundEvent`/无 accept，日志脱敏 |
| S5 REST/WS 有效密钥读取 | `qq-platform-client.test.ts` / `qq-ws-gateway.test.ts` 断言 `clientSecret` 取 `appSecret` 优先、历史 `botSecret` 回退 | 两个消费侧调用 `resolveQqSecret` | 不改端点/请求头/Gateway 协议与错误语义 |
| S6 服务层历史合并与校验 | `im-app-connection-service.test.ts` 断言仅 `appSecret` 创建成功、`botSecret` 拒绝、历史编辑不失败、仅历史 `botSecret` 更新需补 `appSecret` | 预期无需改生产代码；若失败按最小改动调整 | 保留 `existingMap ∪ incoming` 合并语义与密文/键名零回显 |
| S7 前端字段/校验/弹窗 | `im-form.test.ts` 断言 QQ 仅 `appSecret`、缺失文案、历史编辑口径；`ImAppConnectionDialog.test.tsx` 断言无 Bot Secret 字段、hint 可见、payload 仅 App Secret、历史徽标 | 修改 `im-form.ts`（字段与 hint）与 `ImAppConnectionDialog.tsx`（hint 渲染） | 保持其他平台字段与轮换确认/错误映射；browser 补窄视口 |
| S8 API 集成闭环 | 改造 `tests/api` QQ 夹具后既有 QQ 用例先按新签名/新校验 RED，新增 API-QQ1~13（含鉴权/多租户/跨连接回调隔离）断言 RED | 依赖 S1~S5 实现后用真实 GraphQL/HTTP/DB 验证 GREEN | 不新增 API 文件；历史夹具仅受控 DB 写入并注释；入箱断言等待 `waitFor` 不硬编码 `PENDING`；不弱化既有非 QQ 断言 |

### 4.2 DDD 落点

- **聚合与不变量**：`ImAppConnection` 聚合的凭据白名单/必填键属于聚合边界规则，落在 `im-platform-config` 与 `ImAppConnectionService`；不新增实体、字段、值对象持久化或领域事件。
- **领域服务/纯函数**：QQ 有效密钥解析（`resolveQqSecret`）、有效验签公钥选择（`resolveQqVerificationPublicKey`）与 Ed25519 v2 seed/验签/签名（`qq-verifier`）是 QQ 平台协议适配层的纯函数领域知识，集中在 `agent-api`，供回调与出站客户端共同使用，避免规则分叉（对应技术提案 D3/D4/D5）。
- **应用服务边界**：`im-callbacks` 仅做 HTTP 接入定位、解密、调用纯函数与事件入箱；`qq-platform-client`/`qq-ws-gateway` 仅消费有效密钥；历史 `botSecret` 回退只在服务端解析层只读发生，不泄露到 GraphQL/日志/前端弹窗。
- **前端边界**：`im-form.ts` 是平台字段/校验/提交映射唯一事实源；`ImAppConnectionDialog` 只按字段定义渲染，不感知历史键兼容细节；列表卡片继续信任服务端 `configuredCredentials` 键名投影。

## 5. 测试矩阵

| 编号 | 层/文件 | 场景 | 关键断言 | 归属 |
|---|---|---|---|---|
| T-QQ-CFG1 | unit `im-platform-config.test.ts` | QQ 凭据白名单/必填键/两轮校验顺序/公开配置 | QQ 仅 `appSecret`；`botSecret` / 未知键 → `im credential key invalid`；混合 `[{appSecret:'   '},{botSecret:'B'}]` → `im credential key invalid`（两轮遍历先键后值）；无非法键缺/空白 `appSecret` → `im credentials required`；`appId` 必填、`publicKey`/`interactiveButtons` 可选；既有 `isOAuthConfigured` QQ 行更新为 `['appSecret']` | agent-api |
| T-QQ-CFG2 | unit `im-platform-config.test.ts` | 非 QQ 平台回归 | Slack/飞书/企业微信/个人微信白名单/必填/模式/OAuth 能力断言保持 | agent-api |
| T-QQ-SEC1 | unit `qq-secret.test.ts` | 有效密钥解析与公钥选择 | `appSecret` 去空白优先；空则历史 `botSecret` 回退；两者空返回 `''`；显式公钥去空白优先、不回退派生；无公钥无密钥返回 `''` | agent-api |
| T-QQ-VER1 | unit `im-verifiers.test.ts` | QQ v2 seed 向量 | 短密钥循环填充、≥32 字节截断前 32、非 ASCII UTF-8 字节、派生公钥可验签、结果确定可复现 | agent-api |
| T-QQ-VER2 | unit `im-verifiers.test.ts` | 旧派生失效与失败关闭 | 旧 hex/base64/SHA-256 派生签名不通过；空/空白密钥派生抛错、op13 返回 null；错误签名/篡改/超窗 401 原因码 | agent-api |
| T-QQ-VER3 | unit `im-verifiers.test.ts` | OpCode 13 响应签名 | `event_ts + plain_token` 签名可用派生公钥验签；缺字段返回 null | agent-api |
| T-QQ-SVC1 | unit `im-app-connection-service.test.ts` | QQ 创建/校验顺序/零回显 | 仅 `appSecret` 创建 Webhook/WebSocket 成功；仅/同时 `botSecret` → `im credential key invalid`；缺/空白 → `im credentials required`；密文不含明文 | agent-api |
| T-QQ-SVC2 | unit `im-app-connection-service.test.ts` | 历史兼容与更新 | 历史 `appSecret+botSecret` 只改名称/开关成功并保留历史键；提交 `botSecret` 拒绝；仅历史 `botSecret` 需补 `appSecret`；轮换生效 | agent-api |
| T-QQ-CB1 | unit `im-callbacks.test.ts` | 默认自动派生 | 无 `publicConfig.publicKey` 时 op13 响应可验、事件入箱、非 ASCII/短密钥通过 | agent-api |
| T-QQ-CB2 | unit `im-callbacks.test.ts` | 显式公钥与空密钥边界 | 显式公钥优先、错误/不匹配签名 401 不回退；显式公钥 + 无有效密钥时 op13 `401 {"ok":false}`、普通事件仍可验签；不写事件 | agent-api |
| T-QQ-CB3 | unit `im-callbacks.test.ts` | 历史优先级/回退与失败关闭 | `appSecret` 优先于 `botSecret`；仅 `botSecret` 回退；缺/错签名/超窗 401 无事件；日志/响应不含敏感值 | agent-api |
| T-QQ-CL1 | unit `qq-platform-client.test.ts` | REST 取令牌密钥来源 | `clientSecret` 取 `appSecret` 优先、历史 `botSecret` 回退；既有端点/头/配额断言保持 | agent-api |
| T-QQ-WS1 | unit `qq-ws-gateway.test.ts` | WS 取令牌密钥来源 | 同上；Identify/重连/Invalid Session 不变 | agent-api |
| T-QQ-CON1 | unit `im-integration.test.ts`（schema） | 契约注释同步 | 手写 schema 注释与 `contracts/im-integration.graphql` 一致且 QQ 仅 `appSecret`、无 `QQ: appSecret / botSecret` | agent-api |
| T-QQ-FORM1 | unit `im-form.test.ts` | QQ 字段矩阵/校验/payload | 两模式仅 `appSecret` 必填；缺 App Secret 文案不含 Bot Secret；只提交 App ID+App Secret 创建 payload 仅 `appSecret`；旧缓存 `botSecret` 不提交；历史已配置 `appSecret` 可留空、仅 `botSecret` 需补 | agent-web |
| T-QQ-FORM2 | unit `im-form.test.ts` | 公开配置 hint 与非 QQ 回归 | `publicKey.hint` 含自动派生说明；其他平台字段/校验/payload 不变 | agent-web |
| T-QQ-DLG1 | unit `ImAppConnectionDialog.test.tsx` | 新建 QQ 弹窗 | 仅 App Secret 字段；无 Bot Secret；hint 可见；成功提交 payload；缺 App ID/App Secret 拦截 | agent-web |
| T-QQ-DLG2 | unit `ImAppConnectionDialog.test.tsx` | 编辑历史 QQ | `configuredCredentials` 含 `appSecret+botSecret` 只显示 App Secret 已配置徽标；留空保存不提交 credentials；仅历史 `botSecret` 需补 App Secret | agent-web |
| T-QQ-UI1 | unit `ImIntegrationSection.test.tsx` | 列表历史徽标 | 服务端 `configuredCredentials` 历史 `botSecret` 徽标如实展示、无明文 | agent-web |
| T-QQ-UI2 | browser `ImIntegration.browser.test.tsx` | 320px 窄视口/暗色 | QQ 弹窗 hint/长文案无横向溢出、字号 ≥12px、无 Bot Secret 字段 | agent-web |
| API-QQ1~13 | L3 `tests/api/src/agent-api/bot-im-integration.test.ts` | 后端 API 集成（详见独立 API spec） | 覆盖创建/校验顺序（含混合空白值与非法键）/历史兼容/自动派生/显式公钥/空密钥 401/历史优先级与回退/轮换立即生效/失败关闭/非 QQ 回归/**QQ 鉴权（未登录/非管理员）与多租户/跨连接隔离** | tests/api |
| REG-1 | 全部既有相关单测与 build | 回归 | Slack/飞书/企业微信/个人微信；QQ REST/WS/路由/审批/通知/入箱；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动回归 | 全仓 |

## 6. 数据模型与迁移执行顺序

**结论：无新增/修改集合、字段、索引、迁移、回填或缓存。**

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 发布前数据核对 | 确认 `imappconnections` 存在历史 QQ 文档含 `credentialsEncrypted`（明文 JSON 可能含 `appSecret`/`botSecret`）与 `credentialKeys` 含历史 `botSecret`；无需统计迁移、无需脚本 |
| 1 | 发布 `agent-api` | 进程启动不执行任何新迁移；`migrations/053-im-indexes` 等既有索引声明不变；新写入建仅有 `appSecret`，历史密文解密后由 `resolveQqSecret` 只读兼容 |
| 2 | 发布 `agent-web` | 前端表单字段收敛，无本地数据迁移；localStorage 草稿不涉及 QQ 凭据键 |
| 3 | 运行时数据语义 | ① 新建 QQ：`credentialsEncrypted` 仅含 `appSecret`、`credentialKeys=['appSecret']`；② 历史更新：`existingMap ∪ incoming` 合并语义，历史 `botSecret` 键保留在密文/键名中但不参与新输入白名单、不作为必填依据；③ 有效密钥统一 `appSecret` 去空白优先、空则 `botSecret` 去空白回退；两者皆空视为无密钥（回调 401，出站按既有失败分支）；④ 不缓存派生密钥/公钥，轮换 `appSecret` 即时生效；⑤ 不物理删除历史 `botSecret`，不执行 `syncIndexes`/批量重写 |
| 4 | 回滚数据口径 | 无数据回滚步骤；历史/新文档均保留原结构，回滚仅涉及应用版本（兼容风险见 §7.2） |

## 7. 上线单

### 7.1 发布步骤

1. **发布前门禁**：确认分支包含 `contracts/im-integration.graphql` / 手写 schema 注释、`agent-api` 实现、`agent-web` 实现、领域模型已同步（`c58c1fc1`）、本实现方案与独立 API spec；执行：
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`
   - `pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser`
   - `pnpm --dir servers/admin-api run build`、`controller-api`/`cloud-controller`/`agent-controller` 既有回归
   - `aspire start && aspire wait admin-api agent-api && aspire wait controller-api` 后按 `tests/api/AGENTS.md` 注入环境变量串行执行 `pnpm --dir tests/api test`（重点 `bot-im-integration.test.ts`，含 API-QQ1~13 与既有 API-IM 回归）
2. **数据库/环境准备**：无迁移、无新 env/Secret/缓存；确认既有 `CREDENTIAL_ENCRYPTION_KEY`（加解密历史/新凭据）、`PUBLIC_BASE_URL`（回调地址）、`IM_QQ_API_BASE_URL`（非生产 fake 平台测试用）与生产一致。
3. **发布顺序（关键）**：本需求存在一次性的前后端口径切换，需按同一次发布窗口尽量缩短新旧共存时间：
   - 推荐**先替换 `agent-api` 全部副本**（确认滚动更新完成），随后**立即发布 `agent-web`**；若平台支持蓝绿/原子切换，优先同批切换。
   - 原因：新前端不再提交 `botSecret`，对接旧后端会命中旧必填校验 `im credentials required`；旧前端缓存页仍提交 `botSecret`，对接新后端会命中 `im credential key invalid`。切换窗口内旧浏览器页面创建/编辑 QQ 需刷新页面重试，属技术提案 D1 已知取舍。
4. **发布后冒烟**：
   - 仅填写 App ID + App Secret 新建 QQ Webhook / WebSocket 接入成功，`configuredCredentials` 仅含 `appSecret`；
   - 编辑既有 QQ 接入名称/开关/公开配置保存成功；轮换 App Secret 成功；
   - 未填回调公钥的 QQ Webhook 接入通过 QQ 平台 OpCode 13 回调地址校验（响应签名可验）并收到平台事件；
   - 仅提交 `botSecret` 或 `appSecret + botSecret` 返回 `im credential key invalid`；缺/空白 `appSecret` 返回 `im credentials required`；
   - 其他 IM 平台接入列表/编辑/连通测试无异常。

### 7.2 回滚方案

- **应用回滚**：无数据库迁移/字段/缓存变更，可回滚 `agent-api` / `agent-web` 至上一版本镜像/静态产物；历史数据与密文结构双向可读。
- **回滚兼容边界（需知悉）**：
  - 回滚到旧版 `agent-api` 后，旧版 QQ 必填校验重新要求 `botSecret`、验签仍只读 `publicConfig.publicKey` 且使用旧 seed 派生；升级后新建的**仅含 `appSecret`** 的 QQ 接入在旧版编辑/更新可能因缺 `botSecret` 被拒，且旧版回调验签可能不符合新口径。因此若非必要不回滚；
  - 回滚到旧版 `agent-web` 后旧表单会重新展示/提交 `botSecret`，若此时新后端仍在运行会返回 `im credential key invalid`；建议 `agent-api` 与 `agent-web` 同批回滚或即时刷新页面。
- **数据修复**：无需数据回滚；历史 `botSecret` 与 `publicConfig.publicKey` 保持原样。若回滚后确有新增 QQ 接入需要旧版编辑，可在旧版表单补填历史/新 `botSecret`（或按运维流程受控更新），或升级回新版本。

### 7.3 监控告警

- 沿用既有可观测契约与日志字段（不新增指标/字段，关注既有信号）：
  - QQ 回调 401 比例与 `reason` 分布（`IM_SIGNATURE_INVALID` / `IM_TIMESTAMP_OUT_OF_WINDOW` / `IM_CREDENTIALS_UNAVAILABLE`）；上线后若 `IM_SIGNATURE_INVALID` 突增，排查旧派生算法/错误显式公钥/缓存旧前端；
  - QQ OpCode 13 响应成功率（200 返回 `plain_token/signature` 与 401 `ok:false` 对比），异常升高 401 检查有效密钥缺失（仅显式公钥历史接入）或密钥配置；
  - GraphQL `im credential key invalid` / `im credentials required` 错误率（至旧前端缓存页刷新完成应回落）；`IM_INVALID_CONFIGURATION`/`IM_ADMIN_REQUIRED` 维持既有；
  - QQ 访问令牌获取/发送失败（`IM_PLATFORM_REJECTED`、`QQ_QUOTA_EXHAUSTED`）与健康状态 `ERROR`/`DISCONNECTED`；轮换后短暂失败应快速恢复；
  - 检索日志确认无密钥/seed/公钥全文/签名原文泄露（既有脱敏字段与 `REDACT_PATHS` 生效）。
- 告警阈值按既有回调失败与 IM 健康告警规则执行，不新增独立阈值；发布后观察至少一个 QQ 回调/事件周期与一次凭据轮换窗口。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `CREDENTIAL_ENCRYPTION_KEY` | **不变（必需，既有）** | 既有 QQ/其他平台凭据 AES-256-GCM 加解密；无新 Secret |
| `PUBLIC_BASE_URL` | **不变（既有）** | 回调地址生成，仍为 `POST {PUBLIC_BASE_URL}/api/im/:connectionId/qq/events` |
| `IM_QQ_API_BASE_URL` | **不变（既有）** | 生产为官方基址；测试通过本地 fake 平台 env 注入 |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 无 schema/索引/Redis key 变更 |
| 新增/修改/删除环境变量 | **无** | `deploy/**`、`aspire/**`、镜像 manifest 零 diff；前端无新增 `VITE_*` |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（基于主分支 `c58c1fc1`）

| # | 事实 | 代码位置 | 对计划的影响 |
|---|---|---|---|
| F1 | 当前 QQ 白名单与必填均为 `['appSecret', 'botSecret']`，两种模式相同 | `servers/agent-api/src/services/im/im-platform-config.ts:33-39, 77-94` | 直接收敛为 `['appSecret']`，其他平台分支不动 |
| F2 | 创建先 `validateCredentialKeys` 后 `assertRequiredCredentials`，更新先校验新输入键、合并 `existingMap ∪ incoming` 后再必填校验，`configuredCredentials` 来自 `credentialKeys`；但 `im-platform-config.ts:99-114` 的 `validateCredentialKeys` 当前**单循环**逐条先查 key 后立刻查 `secret.trim()`，输入 `[{key:'appSecret',secret:'   '},{key:'botSecret',secret:'B'}]` 会在第 1 条先抛 `im credentials required`，无法保证「任何含 `botSecret` 的提交均返回 `im credential key invalid`」 | `im-app-connection-service.ts:140-153, 187-188, 246-261, 277, 537-539`；`im-platform-config.ts:99-114` | `ImAppConnectionService` 服务层无需改生产代码；**必须修改 `im-platform-config.ts`**：`validateCredentialKeys` 拆为两轮遍历（先全部 key：非空/白名单/无重复 → `im credential key invalid`；再全部 secret：去空白非空 → `im credentials required`），并保持其整体先于 `assertRequiredCredentials`；测试锁定混合顺序用例 |
| F3 | QQ 回调验签只读 `publicConfig.publicKey`，为空直接 401；`op=13` 直接取 `credentials.botSecret` 签名 | `servers/agent-api/src/routes/im-callbacks.ts:318-351` | 需引入有效密钥解析与有效公钥选择，`op=13` 改用有效密钥并处理空密钥 401 |
| F4 | `qq-verifier.ts` 的 `privateKeyFromSecret` 按 hex/base64/SHA-256 派生；`deriveQqPublicKeyFromSecret` 输出 base64 raw 公钥；`verifyQqSignature` 支持 PEM/base64 raw/hex/DER 公钥与时间窗 | `servers/agent-api/src/services/im/im-verifiers/qq-verifier.ts:10-110` | 仅替换 seed 派生与空值边界，保留公钥解析形态、签名文本拼接与时间窗行为 |
| F5 | `qq-platform-client` 两个取令牌点直接 `credentials.appSecret ?? ''`；`qq-ws-gateway` 的 `fetchGateway` 直接 `this.credentials.appSecret ?? ''`；`im-gateway-supervisor` 已解密完整映射后传入网关 | `qq-platform-client.ts:13-29, 35-44`；`qq-ws-gateway.ts:21-30`；`im-gateway-supervisor.ts:207, 269` | 两消费点改走 `resolveQqSecret`，supervisor/bootstrap 不必改 |
| F6 | 前端 QQ 凭据字段为 `appSecret` + `botSecret`（均 required）；公开配置 `publicKey` 无提示；弹窗由字段定义渲染、已配置徽标按字段匹配；列表卡片按服务端 `configuredCredentials` 渲染键名徽标 | `apps/agent-web/src/lib/im-form.ts:84-88, 111-121, 186-200, 203-214`；`ImAppConnectionDialog.tsx:87-92, 262-277, 323-351`；`ImIntegrationSection.tsx:394-410` | 移除 QQ `botSecret` 字段、给公开配置增加可选 `hint` 并渲染；列表卡片零改动 |
| F7 | 现有 `tests/api` QQ 夹具仍通过 GraphQL 提交 `botSecret`，且 `qqPrivateKey` 使用旧 hex/base64/sha256 派生；一旦后端收敛，现有 QQ 用例会失败 | `tests/api/src/agent-api/bot-im-integration-support.ts:166-171, 327-367`；`bot-im-integration.test.ts:134-153` 等 | 必须同步改造全部 QQ 夹具与签名 helper 为 App Secret + v2 seed，再新增 API-QQ 用例 |
| F8 | `contracts/im-integration.graphql` 与手写 schema 注释仍写 `QQ: appSecret / botSecret` | `contracts/im-integration.graphql:183-188`；`servers/agent-api/src/graphql/schemas/im-integration.ts:171-176` | 仅注释同步，无 SDL 类型变更；生成物零 diff |
| F9 | 领域模型已由提案提交同步：`F0-常驻Bot/00` 平台说明与不变量 #32、`01` 凭据白名单/QQ 接入验签口径 | `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md:93, 140`；`01-聚合与实体.md:165-166, 271` | 实现期仅核对，无需重复修改；如代码事实不符再回写 |
| F10 | 现有 `tests/api` 已有 `encryptForTest`（返回 JSON 字符串）用于 Redis，需对象形态写 `imappconnections.credentialsEncrypted`；`notification-support.ts` 已有同构 `encryptSecret` 返回 `{iv,ciphertext,tag}` | `bot-im-integration-support.ts:699-708`；`notification-support.ts:183-192` | 在测试 support 增加对象形态 `encryptImCredentialsForDb` 与配对 `decryptImCredentialsForDb` helper（复用 AES-256-GCM 逻辑），并由 `CREDENTIAL_ENCRYPTION_KEY` 门控/显式抛错，供历史密文夹具与 API-QQ3/8/9/10 解密断言使用；不新增 env |
| F11 | 回调路由已在全局 `express.json()` 前挂载并使用 `rawBodyParser`；现有 401 响应体 QQ 为 `{"ok":false}`；JSON 解析失败返回 `200 {"ok":true}` | `im-callbacks.ts:310-367`；`tests/api/AGENTS.md` | 保持路径/原始字节解析/响应结构不变，仅调整验签公钥来源与 op=13 有效密钥判定 |
| F12 | `imInboundService.accept()` 写入 `iminboundevents` 后立即 `XADD` Redis Stream `im:inbound`，Aspire 在线运行的 `imInboundWorker` 可在毫秒级将未绑定 QQ 事件从 `PENDING` 流转为 `PROCESSING`/`DONE`/`SKIPPED`；既有 `API-IM8` 因此不断言瞬态 `status==='PENDING'` | `servers/agent-api/src/services/im/im-inbound-service.ts`；`tests/api/src/agent-api/bot-im-integration.test.ts:1128-1146` | 本 spec 所有入箱断言使用 `waitFor` 等待文档出现，仅断言 `platform`/`eventKind`/`appConnectionId`/数量与合法生命周期状态，禁止硬断言 `status:'PENDING'` |
| F13 | 既有 `im-platform-config.test.ts:66` 仍有 `isOAuthConfigured('QQ', { appId: 'a' }, ['appSecret', 'botSecret'])` 样例行 | `servers/agent-api/src/services/im/im-platform-config.test.ts:66` | 顺手更新为 `['appSecret']`（可保留历史数组返回 false 的回归断言），保持 QQ 测试口径零残留 |

### 8.2 计划期裁决

| # | 裁决 | 理由 |
|---|---|---|
| D1 | 新增 `servers/agent-api/src/services/im/qq-secret.ts`，导出 `resolveQqSecret` 与 `resolveQqVerificationPublicKey`；不把解析逻辑散落在回调/客户端/网关或 `ImAppConnectionService` | 对应提案 §2.3 的集中语义，避免 REST/WS/回调分叉；纯函数可独立单测，无 I/O/缓存 |
| D2 | `qq-verifier` 的 `deriveQqPublicKeyFromSecret` 对空/空白密钥抛错；`buildQqOpCode13Response` 对空/空白密钥返回 `null`；`im-callbacks` 在调用前者前已判空并返回 401 | 避免空字节循环除零/空 seed；两层防御保证任何调用点 fail-closed |
| D3 | `op=13` 载荷缺 `d.plain_token`/`d.event_ts` 且有效密钥非空时，保持既有 `200 {}` 行为；仅「有效密钥为空」按提案 §3.2 A2b 返回 `401 {"ok":false}` | 提案只明确缺少签名密钥必须 401，未要求改变畸形载荷幂等/容忍语义；避免扩大行为变更面 |
| D4 | 显式 `publicConfig.publicKey` + 有效密钥为空时，普通事件仍可凭显式公钥验签通过；`op=13` 明确 401 且不写事件；不调用空 seed 派生 | 提案 §4.3「有效密钥为空边界」与 PRD §3.6 明确口径 |
| D5 | 前端 `ImPublicConfigFieldDef` 增加可选 `hint`，QQ `publicKey` 渲染自动派生说明（保留既有 label 与 `required:false`）；不添加新的公开配置键或 GraphQL 字段 | 满足 PRD §3.5 提示要求且保持契约/生成物零 diff；提示文本使用 `text-xs`/语义色符合 UI 规范 |
| D6 | 前端历史 QQ 编辑口径：`configuredCredentials` 含 `appSecret` 时留空可保存；仅含历史 `botSecret` 时本地要求补 `appSecret`；列表卡片仍如实展示服务端返回的历史 `botSecret` 徽标；弹窗不显示 Bot Secret 字段 | 对齐 PRD 功能点 1/3 与 §3.6「仅历史 Bot Secret、缺少 App Secret 编辑保存时提示补充」；同时满足列表历史徽标验收 |
| D7 | `tests/api` 不新建测试文件，在既有 `bot-im-integration-support.ts` / `bot-im-integration.test.ts` 内更新夹具并新增 `API-QQ1~13`（含鉴权/多租户/跨连接回调隔离）；历史密文/显式公钥无有效密钥夹具通过受控 DB `updateOne` + 加密 helper 写入并注释；入箱断言统一 `waitFor` 不硬编码瞬态 `status` | 复用既有 IM 套件清理/tracker/环境；符合 `tests/api/AGENTS.md` 与既有 API spec 的受控直写白名单；避免 Aspire Worker 竞态抖动 |
| D8 | 不新增 `tests/e2e` 用例/不扩大 `@smoke`；UI 行为由 `agent-web` unit/browser 覆盖，后端协议由 `tests/api` 覆盖 | 遵循 `frontend-testing-architecture.md` 分层与提案 §8；避免 E2E 与 API 并行共享服务风险 |
| D9 | 不修改历史锁定提案 `20261225-feat-bot-im-bidirectional-interaction.md`、不修改上游 PRD/技术提案/领域模型语义；仅新增实现方案与 API spec，领域模型实现期只核对回写 | 本轮节点职责与提案头部声明；历史文档不按新需求重写（过期描述以当前提案/契约/领域模型为准） |
| D10 | 发布采用同窗口先替换 `agent-api` 全副本再立即发布 `agent-web`；回滚需知悉仅含 `appSecret` 的新 QQ 接入在旧版后端可能编辑失败、旧前端提交 `botSecret` 命中新后端非法键 | 两个方向均存在短暂口径不兼容且提案明确拒绝 `botSecret` 作为新输入，不能做双写兼容；通过发布窗口与缓存刷新提示控制影响 |
| D11 | 不新增派生密钥/公钥缓存；每次回调按当前配置解析派生，REST/WS 每次取令牌按当前凭据解析 | 提案 §4.2 / §5 D7；确保轮换 `appSecret` 立即生效、无敏感派生材料驻留 |

## 9. 验收 checklist

- [ ] **A1 / 表单**：QQ 新建/编辑弹窗仅有 App ID（公开配置必填）、App Secret（凭据必填）与可选回调公钥（带自动派生说明）、启用交互按钮；无 Bot Secret 字段/必填提示；仅填 App ID + App Secret 可保存（`WEBHOOK`/`WEBSOCKET`）；前端测试 `T-QQ-FORM1/2`、`T-QQ-DLG1/2` 通过。
- [ ] **A2 / 后端校验**：`CREDENTIAL_KEYS.QQ=['appSecret']`、`requiredCredentialKeys('QQ',*)` 仅 `appSecret`；`validateCredentialKeys` 两轮遍历（先全部键白名单/非空/去重，后全部 secret 非空）；任何含 `botSecret` 提交（单独、与 `appSecret` 同时或 `appSecret` 空白 + `botSecret` 混合顺序）均返回 `im credential key invalid`；无非法键但缺/空白 `appSecret` 返回 `im credentials required`；创建失败零落库；`T-QQ-CFG1`、`T-QQ-SVC1`、`API-QQ1~3` 通过。
- [ ] **A2b / 空有效密钥边界**：显式 `publicConfig.publicKey` 且无 `appSecret`/历史 `botSecret` 时 `op=13` 返回 `401 {"ok":false}`、不返回 `200 {}`、不抛内部异常、不写 `ImInboundEvent`；普通事件仍可按显式公钥验签；`T-QQ-CB2`、`API-QQ7` 通过。
- [ ] **A3 / 自动派生**：未配置 `publicConfig.publicKey` 时，`op=13` 响应签名与事件验签均由有效 App Secret 按 QQ v2 seed 规则派生并通过；`T-QQ-VER1/3`、`T-QQ-CB1`、`API-QQ4~5` 通过。
- [ ] **A4 / 显式公钥与失败关闭**：显式公钥优先，错误公钥不静默回退派生公钥；错误/缺失签名与超窗返回 401 且无入站事件；`T-QQ-CB2/3`、`API-QQ6/11` 通过。
- [ ] **A5 / seed 规范一致性**：UTF-8 字节循环重复至 ≥32 字节截取前 32 字节；非 ASCII/短/长密钥向量稳定；旧 hex/base64/SHA-256 分支不再生效；`T-QQ-VER1/2` 通过。
- [ ] **A6 / 历史兼容**：历史含 `appSecret + botSecret` 不迁移即可回调/验签/发送/编辑保存且优先 `appSecret`；仅含 `botSecret` 可回退回调/发送，编辑时提示补 `appSecret`，补充后以 `appSecret` 为准；轮换 `appSecret` 即时生效；`T-QQ-SVC2`、`T-QQ-CL1`、`T-QQ-WS1`、`API-QQ3/8/9/10` 通过。
- [ ] **A7 / 安全与零回显**：`configuredCredentials` 仅键名、无明文；GraphQL/API/日志/错误响应不含 `appSecret`/`botSecret` 明文、seed/私钥/派生公钥全文/签名原文；`T-QQ-SVC1`、`T-QQ-CB3`、`API-QQ1/6/11` 与代码审查通过。
- [ ] **A7b / 鉴权与多租户隔离**：未登录调用 QQ 管理接口返回 `Not authenticated`；团队租户 `developer` 调用 QQ `createImAppConnection`/`updateImAppConnection` 返回 `IM_ADMIN_REQUIRED`；租户 B 查询 `imAppConnection(connA)` 返回 `null`、更新 `connA` 返回 `Im connection not found`；跨租户/跨连接投递用 B 的 `appSecret` 签名到 `connA`（未配置公钥自动派生路径）返回 `401 {"ok":false}` 且不写 `iminboundevents`，`connA` 自身 secret 仍 200 通过；`API-QQ13`、`API-QQ11` 通过。
- [ ] **A8 / 契约、领域模型与回归**：`contracts/im-integration.graphql` 与手写 schema 注释同步且无 QQ 需要 Bot Secret 的过期描述；`docs/knowledges/domain/F0-常驻Bot/00`、`01` 口径与实现一致；`graphql:check` 生成物零 diff；其他 IM 平台与 QQ REST/WS/路由/通知/审批无回归（`T-QQ-CFG2`、`REG-1`、`API-QQ12`）。
- [ ] **构建与门禁**：`agent-api` test/build、`agent-web` lint/graphql:check/build/test:unit/test:browser、五子项目既有回归、`tests/api` 串行全量（含新版 QQ 夹具与 `API-QQ1~13`）全绿；无 `console.*`/日志脱敏违规；上线单 §7 核对完成。
- [ ] **范围纪律**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 零 diff；无迁移/索引/缓存/env/新依赖；`tests/e2e` 无新增用例；上游 PRD/提案/领域模型语义未被本节点改动。

## 10. 相关文档与命令参考

- 产品方案：[[../../product/draft/20270102-im-qq-remove-bot-secret.md]]
- 技术提案：[[../proposals/20270102-fix-im-qq-remove-bot-secret.md]]
- 独立 API 集成测试 spec：[[20270102-fix-im-qq-remove-bot-secret-api-spec.md]]
- 领域模型：[[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]]、[[../../knowledges/domain/F0-常驻Bot/01-聚合与实体.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]

```bash
# 单元与构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint

# 后端零改动回归
pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller run build

# API 集成（仅 Aspire 编排，禁止直接 Docker；串行，勿与 tests/e2e 并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
# 按 aspire describe 与 tests/api/AGENTS.md 注入 API_URL/ADMIN_API_URL/CONTROLLER_API_URL/
# INTERNAL_API_TOKEN/MONGODB_URI/REDIS_URL/CREDENTIAL_ENCRYPTION_KEY 后：
pnpm --dir tests/api test
```
