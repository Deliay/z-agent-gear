---
description: QQ 官方机器人接入移除 Bot Secret 并统一 App Secret 验签（Issue #952）后端 API 集成测试 spec——范围、Aspire 测试环境与串行纪律、数据准备与历史密文受控夹具（含加解密 helper 与 CREDENTIAL_ENCRYPTION_KEY 门控）、API-QQ1~13 用例清单与逐项断言、既有 QQ 夹具迁移与失败判定；覆盖仅 App Secret 创建/校验顺序（含混合空白值与非法键两轮校验）、历史 appSecret+botSecret 优先与仅 botSecret 回退、未配置公钥自动派生 OpCode 13/事件验签、显式公钥优先与失败不回退、显式公钥无有效密钥 op=13 401、轮换即时生效、失败关闭、QQ 管理鉴权（未登录/非管理员）与多租户/跨连接回调隔离、非 QQ 平台回归
type: Permanent
tags: [IM, QQ, 凭据, 验签, API, 契约回归, 测试Spec]
---

# QQ 官方机器人接入移除 Bot Secret 并统一 App Secret 验签 - API 集成测试 Spec（spec-im-qq-remove-bot-secret-api）

**功能名称**：QQ 官方机器人接入凭据收敛为 App ID + App Secret（Issue #952）
**关联 PRD**：[[../../product/draft/20270102-im-qq-remove-bot-secret.md]]
**关联实现计划**：[[20270102-fix-im-qq-remove-bot-secret.md]]
**关联技术提案**：[[../proposals/20270102-fix-im-qq-remove-bot-secret.md]]
**关联 Issue**：[Deliay/z-agent-gear#952](https://github.com/Deliay/z-agent-gear/issues/952)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-im-qq-remove-bot-secret`
**领域模型影响**：无新增领域模型变更；本 spec 验证的 `ImAppConnection` QQ 凭据白名单/必填校验、历史 `botSecret` 只读回退与 QQ Ed25519 验签/OpCode 13 口径均已由技术提案同步至 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`（核心不变量 #32）与 `01-聚合与实体.md`（凭据白名单与 QQ 接入验签口径）。

> 本 spec 是 [[20270102-fix-im-qq-remove-bot-secret.md]] §3.5/§5 引用的**可独立执行交付物**。用例在 `tests/api/src/agent-api/bot-im-integration.test.ts` 落地（不新建测试文件），夹具与 helper 收敛在 `tests/api/src/agent-api/bot-im-integration-support.ts`。
>
> **被测产品范围**：仅 `servers/agent-api` IM 平台配置/凭据存储/QQ 回调验签/QQ REST/WS 密钥读取；不包含前端表单/弹窗（由 `agent-web` L1/L2 覆盖）、不包含真实 QQ 开放平台联网验证（使用本地 fake 平台 HTTP/WS + 自签 QQ v2 Ed25519 报文）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| QQ 接入创建/更新校验：App ID（publicConfig）必填、App Secret（credentials）必填、`botSecret` 非法键、无非法键缺/空白 App Secret 必填；两轮校验顺序（先全部键白名单/非空/去重，再全部 secret 非空白；混合空白 App Secret + botSecret 仍非法键）；创建/更新租户管理员门禁与未登录拒绝 | GraphQL `createImAppConnection` / `updateImAppConnection` / `imAppConnections` / `imAppConnection`；MongoDB `imappconnections` | API-QQ1、API-QQ2、API-QQ3、API-QQ13 |
| QQ 管理鉴权与多租户隔离：团队 developer `IM_ADMIN_REQUIRED` / 未登录 `Not authenticated`；跨租户查询 `imAppConnection(connA)` null、更新 `Im connection not found`；跨租户/跨连接回调按本接入 ID 与自有凭据验签，不串用其他租户/连接 `appSecret` | GraphQL 管理 Query/Mutation；HTTP 回调 `POST /api/im/:connectionId/qq/events`；MongoDB `imappconnections`/`iminboundevents` | API-QQ13、API-QQ11 |
| 历史 QQ 接入零迁移兼容：直接存量密文含 `appSecret+botSecret` / 仅 `botSecret` / 仅显式公钥无有效密钥；编辑仅改名称/启停/公开配置、轮换 App Secret | GraphQL 更新/查询；受控 DB 直写 `imappconnections.credentialsEncrypted`/`credentialKeys`（仅历史夹具） | API-QQ3、API-QQ8、API-QQ9、API-QQ10 |
| QQ Webhook 回调 `POST /api/im/:connectionId/qq/events`：未配置 `publicConfig.publicKey` 自动由有效密钥派生公钥；OpCode 13 响应签名可验；事件验签；非 ASCII/短密钥按 QQ v2 seed 规则；显式公钥优先与失败不回退；有效密钥为空时 op=13 401；失败关闭 | agent-api HTTP 原始字节回调；MongoDB `iminboundevents`；本地 fake QQ 平台 HTTP（取令牌/发送）；Redis `im:dedupe:*`/`im:connection:health:*` | API-QQ4、API-QQ5、API-QQ6、API-QQ7、API-QQ8、API-QQ9、API-QQ10、API-QQ11 |
| QQ REST 取令牌与 WebSocket Gateway 有效密钥读取：`appSecret` 优先、历史 `botSecret` 回退；轮换后新密钥即时生效 | fake QQ 平台 `POST /qq/app/getAppAccessToken` 记录请求体 `clientSecret`、`POST /qq/v2/.../messages`；QQ `WEBSOCKET` 握手/Identify（fake 平台 WS） | API-QQ8、API-QQ9、API-QQ10 |
| 非 QQ 平台与既有 QQ 业务链路无回归（Slack/飞书/企业微信/个人微信接入、回调、绑定、路由、通知、审批、配额） | 既有 `API-IM` 用例（夹具迁移后） | API-QQ12 + 既有 `API-IM1~22` 回归 |
| 日志/响应脱敏：无凭据/seed/私钥/签名原文/派生公钥全文泄露 | GraphQL 响应/错误文本、回调响应体、DB 断言、既有日志字段约束代码审查 | API-QQ1、API-QQ6、API-QQ11（及单测 T-QQ-CB3） |
| 契约注释与手写 schema 注释同步 | 静态对照 `contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts`；`agent-web` `graphql:check` | API-QQ12 静态守卫项（单测 T-QQ-CON1 细化） |

### 1.2 不在本 spec 范围

- **前端表单/弹窗/列表徽标/窄视口 UI**：字段移除、`publicKey` hint、历史 `configuredCredentials` 徽标展示、320px 无溢出由 `agent-web` L1/L2 测试（`im-form.test.ts`、`ImAppConnectionDialog.test.tsx`、`ImIntegrationSection.test.tsx`、`ImIntegration.browser.test.tsx`）覆盖；本 spec 不通过浏览器测试 UI。
- **QQ 组合键内部算法细节的单独穷举**：seed 向量、非 ASCII/短/长密钥派生、旧 hex/base64/sha256 分支失效、`resolveQqSecret`/`resolveQqVerificationPublicKey` 纯函数边界由 `agent-api` 单元测试（T-QQ-VER1~3、T-QQ-SEC1、T-QQ-CFG1）覆盖；本 spec 通过真实 API/回调路径验证端到端可观察结果。
- **新增数据模型/迁移/索引/缓存/环境变量**：本需求无 schema 字段/索引/迁移/缓存变更；不测试不存在的迁移或新 env。
- **真实 QQ 开放平台联网**：禁止连接真实平台；全部通过本地 fake 平台 HTTP/WS + 自签 Ed25519 报文验证。
- **全栈 E2E / 人工验收**：不新增 `tests/e2e` 用例；真实 QQ 平台账号回调配置与线上冒烟属上线验收人工步骤（见实现方案 §7）。
- **历史材料清理**：不验证/不修改历史锁定提案或 PRD；不检查历史 `botSecret` 物理删除（明确不删除）。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 静态契约/范围守卫（无需服务）
git diff --stat origin/main -- contracts/im-integration.graphql \
  servers/agent-api/src/graphql/schemas/im-integration.ts
# 期望：仅注释变更；无 SDL 类型/字段/枚举/错误码增删
git diff --stat origin/main -- apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated
# 期望：空（零 diff）
git diff --stat origin/main -- docs/knowledges/domain/F0-常驻Bot
# 期望：仅上游提案提交已同步的领域模型变更（相对 main 允许，但本节点不再修改语义）
grep -n "QQ: appSecret" contracts/im-integration.graphql servers/agent-api/src/graphql/schemas/im-integration.ts
# 期望：两处均仅说明 appSecret（AppId 在 publicConfig.appId；QQ 官方无独立 botSecret）且逐字一致
grep -n "QQ: appSecret / botSecret" contracts/im-integration.graphql servers/agent-api/src/graphql/schemas/im-integration.ts
# 期望：无匹配（过期口径 0 残留）

# 2) 仅 Aspire 编排服务（默认配置；端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api

# 3) 注入 tests/api 既有环境变量后串行执行（示例端口按 aspire describe 替换）
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
CREDENTIAL_ENCRYPTION_KEY=<32-byte hex> \
MONGODB_URI=<mongo uri> \
REDIS_URL=<redis uri> \
IM_SLACK_API_BASE_URL=http://127.0.0.1:<port>/slack \
IM_FEISHU_API_BASE_URL=http://127.0.0.1:<port>/feishu \
IM_QQ_API_BASE_URL=http://127.0.0.1:<port>/qq \
IM_WECHAT_API_BASE_URL=http://127.0.0.1:<port>/wechat \
IM_WECOM_API_BASE_URL=http://127.0.0.1:<port>/wecom \
pnpm --dir tests/api test
# 或按既有 vitest 文件过滤仅跑 bot-im-integration.test.ts（仍须串行、服务已就绪）
```

- **本地 fake 平台 env**：平台基址 `IM_*_API_BASE_URL` 必须在启动 `agent-api` 前注入并被测试进程读取同一组值；测试进程按 env 启动本地 fake HTTP/WS server。未注入或非本地时，依赖 fake 平台的用例按既有 `HAS_IM_PLATFORM_MOCK` 口径显式 `skipIf` 并标注「(需本地 fake 平台 env)」，不得改用真实平台。
- **服务配置不变**：不新增测试开关、不修改 Aspire/agent-api 启动参数、不新增测试文件。`commands` 中新增用例的 redis 清理复用既有 `cleanupImFixtures`；历史密文夹具通过 `CREDENTIAL_ENCRYPTION_KEY` 与 agent-api 同源加密。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` | 跑 API 测试必需 | 以 `aspire describe` 实际端口为准；`API_URL` 用于 GraphQL 与 `AGENT_API_BASE` 回调 URL |
| `INTERNAL_API_TOKEN` | 必需（前台测试用户开户/清理） | 既有 `createFrontUser` 依赖，缺参显式失败 |
| `MONGODB_URI` | 必需（DB 断言 + 历史密文夹具） | Aspire 自签 TLS 需按既有指引追加 `tlsAllowInvalidCertificates=true` |
| `REDIS_URL` | 必需（去重/健康/QQ 配额断言与清理） | `rediss://` 需 CA 或 `NODE_TLS_REJECT_UNAUTHORIZED=0` |
| `CREDENTIAL_ENCRYPTION_KEY` | 必需（历史 `imappconnections.credentialsEncrypted` 夹具） | 32-byte hex，与 `agent-api` 运行配置同源 |
| `IM_SLACK_API_BASE_URL` / `IM_FEISHU_API_BASE_URL` / `IM_QQ_API_BASE_URL` / `IM_WECHAT_API_BASE_URL` / `IM_WECOM_API_BASE_URL` | 依赖 fake 平台用例必需 | 本地 fake 平台基址；启动前注入；API-QQ4/5/6/7/8/9/10（token/WS/发送断言）与既有 API-IM 用例依赖 |
| `OTEL_*` | 可选 | 既有可观测导出；本需求不新增 env |
| 新增/修改/删除环境变量 | **无** | 不新增任何 env/Secret/端口/镜像配置；环境变量清单与实现方案 §7.4 一致 |

## 3. 数据准备（fixtures）

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 独立用户/租户 | 每用例 `createFrontUser()` 创建独立个人租户；团队场景复用 `createTeamWorkspaceFixture`/`addTeamMember`；tracker 记录 `userIds` | 既有 `cleanupImFixtures` 清理；不跨用例共享用户/租户 |
| F2 | 本地 fake QQ 平台 | `startImPlatformMockServer()` 按 `IM_QQ_API_BASE_URL` 提供 `POST /qq/app/getAppAccessToken`、`GET /qq/gateway`、`POST /qq/v2/(users|groups)/.../messages`，记录请求 path/header/JSON body；支持 WS `/qq/ws` | `afterEach` 关闭 mock；断言请求体 `clientSecret` 时不打印密钥；不访问真实 QQ 平台 |
| F3 | QQ 接入正常创建夹具 | 通过 GraphQL `createImAppConnection` 创建 `platform:'QQ'`、`mode:'WEBHOOK'|'WEBSOCKET'`、`publicConfig:{appId}`、`credentials:[{key:'appSecret',secret}]`（`WEBHOOK` 可选不传 `publicKey` 以覆盖自动派生） | 通过 tracker.connectionIds 入清理；不通过 DB 直写正常创建结果 |
| F4 | QQ v2 签名/密钥对照 helper | 在 `bot-im-integration-support.ts` 实现测试侧独立 QQ v2 seed：`bytes = Buffer.from(secret,'utf8'); seed[i]=bytes[i%bytes.length]`（i=0..31）→ PKCS#8 派生私钥/公钥；`deriveQqPublicKey(secret)` 返回 base64 raw；`signQqRequest(secret,payload,{timestamp,badSignature})` 对 `timestamp + rawBody` 签名；新增 `verifyQqResponseSignature(publicKey, eventTs, plainToken, signature)` 校验 op=13 响应签名 | 测试侧独立实现，不复用生产代码内部私有函数；所有 QQ 签名夹具使用 v2 seed，禁止 hex/base64/SHA-256 旧派生作为期望基准 |
| F5 | 历史 QQ 密文直写夹具（受控、仅兼容场景） | 在 support 新增 `encryptImCredentialsForDb(map)`（AES-256-GCM，返回 `{iv,ciphertext,tag}`，与 `services/crypto.ts` 同构）、配对 `decryptImCredentialsForDb(encrypted)`（解密并 `JSON.parse` 为 `Record<string,string>`，供 API-QQ3/8/9/10 断言 DB 密文映射，不打印明文）与 `setLegacyQqConnectionCredentials(connectionId, map, options?)`：对已通过 GraphQL 创建的 QQ 连接执行受控 `imappconnections.updateOne`，覆盖 `credentialsEncrypted` 为指定历史映射（如 `{appSecret,botSecret}`、`{botSecret}`、空映射）+ 对应 `credentialKeys`，可选覆盖 `publicConfig`；显式注释「仅模拟升级前历史数据/空有效密钥边界，非正常业务写入」。新增 `HAS_CREDENTIAL_KEY = Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY)` 与 `NEED_DB_CREDENTIAL_KEY = NEED_DB || !HAS_CREDENTIAL_KEY` 门控（或复用 `assertImEnv` 显式校验）；缺 `CREDENTIAL_ENCRYPTION_KEY` 时 helper 显式抛错，依赖解密/加密断言的用例 `skipIf(NEED_DB_CREDENTIAL_KEY)` 并标注，避免与 `NEED_DB` 脱节假绿 | 仅用于 API-QQ3/7/8/9/10 的历史模拟与密文断言；记录 connectionId 入 tracker；不直写 `iminboundevents` 正常结果，不批量改历史数据，不执行迁移/syncIndexes |
| F6 | 历史显式公钥+无有效密钥夹具 | 通过 `setLegacyQqConnectionCredentials(connectionId, {}, {publicConfig:{appId, publicKey: deriveQqPublicKey(secretK)}})` 构造历史升级前配置（`credentialsEncrypted` 为合法密文且解密为空映射 `{}` 或 `appSecret`/`botSecret` 仅空白，**不得**用 `credentialsEncrypted:null` 绕过严格解密路径），测试用 `secretK` 私钥签名 | 仅 API-QQ7；验证 op=13 空有效密钥 `401 {"ok":false}` 与普通事件仍凭显式公钥验签；不泄露密钥到断言输出 |
| F7 | 既有 API-IM 夹具迁移 | `qqCredentials()` 只返回 `[{key:'appSecret',secret}]`；`createQqWithSecret` 不再提交 `botSecret`，返回 `{connection, appSecret, appId, publicKey}`（`publicKey` 由 appSecret v2 派生，可选显式写入）；`bindViaQqLink`/`signQqRequest` 参数改 `secret`/`appSecret`；所有既有 QQ 用例（消息/群/频道/阶段进度/Outbox 配额）签名改为 appSecret v2 派生 | 必须全量迁移，否则既有 QQ 用例在新后端下 RED；清理逻辑仍复用 `cleanupImFixtures`（含 QQ passive/quota Redis key） |
| F8 | 断言用 DB 集合 | `imappconnections`（`credentialsEncrypted`、`credentialKeys`、`credentialsUpdatedAt`、`publicConfig`、`deletedAt`）、`iminboundevents`（`externalEventId`、`platform`、`appConnectionId`、`payload` 不含凭据）、`imuserbindings` 等既有集合 | 只读断言既有集合；不新增集合/索引/迁移 |

> 数据准备纪律：不创建新的数据库集合/字段/索引/迁移；正常业务结果只经 GraphQL/HTTP 产生；仅历史兼容与空有效密钥边界允许 F5/F6 受控直写并必须在代码注释说明原因。

## 4. 用例清单与断言

> 所有用例位于 `tests/api/src/agent-api/bot-im-integration.test.ts`（可在文件末尾新增 `describe('API-QQ Issue #952 QQ 凭据与验签')` 块或按现有分组追加），helper 在 `bot-im-integration-support.ts`。用例默认 `T = 60_000`，依赖条件使用既有 `NEED_DB`/`NEED_MOCK_DB_REDIS` 等 skipIf 口径（缺环境显式跳过并标注，环境齐全时必须执行）。`API-QQ4~10` 涉及回调时若 `HAS_IM_PLATFORM_MOCK` 为 false 但核心回调不依赖 fake 平台（回调自身只在 agent-api 内部），仅 token/发送断言需要 mock；设计上可把需要 fake 平台请求记录的断言放在同用例内或拆分子断言按 `HAS_IM_PLATFORM_MOCK` 条件执行，禁止用假断言替代。

### API-QQ1：仅 App ID + App Secret 创建 QQ（Webhook / WebSocket），没有任何 Bot Secret 要求

- **前置**：独立用户 A；QQ 公开配置 `appId`；随机 `appSecret`（非空字符串）。
- **步骤**：
  1. `createImAppConnection` 创建 `platform:'QQ'`、`mode:'WEBHOOK'`、`name` 唯一、`publicConfig:{ appId, interactiveButtons: false }`（不传 `publicKey`）、`credentials:[{key:'appSecret',secret:appSecret}]`。
  2. 同用户创建 `mode:'WEBSOCKET'` 且 `publicConfig` 仅 `{appId}`、凭据同样仅 `appSecret`。
  3. 查询 `imAppConnections`/`imAppConnection`；读取 DB `imappconnections` 文档。
  4. 构造缺 `publicConfig.appId`（仅 App Secret）创建请求。
  5. 对返回/错误响应做脱敏断言。
- **断言**：
  - 步骤 1/2 成功无 errors；`configuredCredentials` 严格等于 `['appSecret']`（不含 `botSecret`）；`callbackEndpoints` Webhook 返回 `purpose:'EVENTS'`，其 URL 为 `http://`/`https://` 绝对地址且 `url.endsWith('/api/im/' + id + '/qq/events')`（断言非空前缀 + 精确后缀，不依赖测试进程是否注入 `PUBLIC_BASE_URL`）；WebSocket `callbackEndpoints` 为 `[]`；响应 JSON 不含 `credentialsEncrypted`、不含任何明文 secret。
  - DB 文档 `platform='QQ'`、`credentialsEncrypted:{iv,ciphertext,tag}` 均为字符串且密文不等于明文；`credentialKeys` 等于 `['appSecret']`；`credentialsUpdatedAt` 非空；`publicConfig` 无 `publicKey` 键（未配置）。
  - 步骤 4 返回 `IM_INVALID_CONFIGURATION` 且 DB 无新 QQ 文档。
  - 响应/错误文本不包含 `appSecret` 明文或派生公钥全文（如断言 `JSON.stringify(response)` 不含 secret）。
- **对应验收**：A1/A2/A7。

### API-QQ2：校验先后顺序——任何含 botSecret 的提交按「非法凭据键」拒绝；无非法键缺/空白 appSecret 按「缺少必填凭据」拒绝

- **前置**：独立用户 A；唯一名称前缀避免冲突；tracker 记录可能创建 id（用于确认零新增）。
- **步骤**：依次调用 `createImAppConnection`（`platform:'QQ'`，`mode:'WEBHOOK'` 与 `'WEBSOCKET'` 各覆盖）：
  1. 仅提交 `credentials:[{key:'botSecret',secret:'legacy-bot-secret'}]`（publicConfig 含 appId）。
  2. 同时提交 `[{key:'appSecret',secret:'A'}, {key:'botSecret',secret:'B'}]`。
  3. **混合顺序用例**：提交 `[{key:'appSecret',secret:'   '}, {key:'botSecret',secret:'B'}]`（旧缓存页面未填 App Secret 但填了 Bot Secret 的典型形态；必须先完成全部键白名单扫描再校验 secret，不得先抛必填错误）。
  4. 提交 `credentials:[]`。
  5. 提交 `credentials:[{key:'appSecret',secret:'   '}]`（仅空白）。
  6. 提交 `credentials:[{key:'appSecret',secret:'A'}, {key:'unknownKey',secret:'X'}]`。
  7. 每次获取 GraphQL error 后查 DB 对应名称/用户 QQ 文档数量。
- **断言**：
  - 步骤 1/2/3：error message 逐字 `im credential key invalid`；**不得**返回 `im credentials required`；DB 零新增 QQ 文档，也未写入任何 `botSecret` 密文（无法解密验证则断言无文档/现有文档未变）。
  - 步骤 4/5：error message 逐字 `im credentials required`；DB 零新增。
  - 步骤 6：`im credential key invalid`；DB 零新增。
  - 后续可用合法 `appId + appSecret` 成功创建同一名称（证明失败调用零副作用/未占用唯一索引）。
- **对应验收**：A2；PRD §3.3 功能点 1 / §3.6；技术提案 §3.2 校验先后顺序。

### API-QQ3：编辑/更新语义——不重填 App Secret 可保存、轮换即时生效、历史含 Bot Secret 不失败、仅历史 Bot Secret 需补 App Secret

- **前置**：独立用户 A；① 正常创建 QQ `WEBHOOK`（仅 appSecret）得到 C1；② 正常创建另一个 QQ（仅 appSecret）后用受控 DB 夹具 `setLegacyQqConnectionCredentials(C1?, {appSecret: oldSecret, botSecret: legacySecret}, ...)` 构造历史含双键记录 C2（`credentialKeys:['appSecret','botSecret']`，`publicConfig` 可含 publicKey）；③ 构造仅历史 `botSecret` 记录 C3（`credentialsEncrypted` 解密为 `{botSecret: onlyLegacy}`、`credentialKeys:['botSecret']`、`publicConfig:{appId}` 无 publicKey）。
- **步骤**：
  1. 对 C1 调 `updateImAppConnection` 仅改 `name` / `enabled` / `publicConfig.appId`，不传 `credentials`。
  2. 对 C2 调更新仅改 `name` 与 `enabled`，不传 `credentials`；再对 C2 提交 `credentials:[{key:'botSecret',secret:'newBot'}]`。
  3. 对 C2 提交 `credentials:[{key:'appSecret',secret:'rotated'}]`（或新建独立轮换用例另见 API-QQ10）。
  4. 对 C3 调更新仅改 `name`，不传 `credentials`；随后对 C3 提交 `credentials:[{key:'appSecret',secret:'newApp'}]`。
- **断言**：
  - 步骤 1 成功；响应 `configuredCredentials` 仍 `['appSecret']`；DB 密文未变（无凭据入参不改写密文）。
  - 步骤 2 首次更新成功，`configuredCredentials` 可包含历史 `botSecret`（键名如实返回、无明文）；历史密文仍可解密出 `appSecret+botSecret`；二次提交 `botSecret` 返回 `im credential key invalid` 且 DB 未写入 `newBot`。
  - 步骤 3 成功；响应仍仅键名、无明文；DB `credentialsUpdatedAt` 更新、密文变化、可解密出 `appSecret='rotated'`。
  - 步骤 4 首次更新返回 `im credentials required`（历史仅 `botSecret` 仍不满足新的 `appSecret` 必填），DB 文档未变；补充 `appSecret` 后更新成功，`configuredCredentials` 包含 `appSecret`（可同时保留历史 `botSecret` 键），解密映射 `appSecret='newApp'`。
  - 所有响应/错误无凭据明文。
- **对应验收**：A1/A2/A6/A7；PRD 功能点 1/3、§3.6。

### API-QQ4：未配置回调公钥时，OpCode 13 响应与事件验签均由 App Secret 按 QQ v2 规范自动派生完成

- **前置**：独立用户 A；`createImAppConnection` 创建 QQ `WEBHOOK`，`publicConfig` 仅 `{appId}`（不传 `publicKey`），`credentials` 仅 `appSecret`（使用至少 32 字节随机密钥或多字节密钥）；准备事件 `op:0, id:'qq-op13-ev-<rand>', t:'C2C_MESSAGE_CREATE'` 等最小合法 QQ 事件结构。
- **步骤**：
  1. 用测试侧 QQ v2 seed 从 `appSecret` 派生私钥，对 `op:13, d:{plain_token:'pt-qq4', event_ts:'1700000000'}` 报文签名（`X-Signature-Ed25519` + `X-Signature-Timestamp`），`POST /api/im/:id/qq/events` 原始字节。
  2. 用 `deriveQqPublicKey(appSecret)` 校验响应体中 `signature` 对 `'1700000000pt-qq4'` 的 Ed25519 签名，断言可验。
  3. 用同一 appSecret 派生私钥签名普通事件，投递回调。
  4. 使用 `waitFor` 轮询 DB `iminboundevents` 命中 `externalEventId`（不硬断言瞬态 `status`，避免 Aspire 在线 Worker 毫秒级消费 `PENDING → PROCESSING/DONE/SKIPPED` 的竞态）。
- **断言**：
  - 步骤 1 返回 HTTP 200，JSON 包含 `plain_token:'pt-qq4'`、`signature` 为 hex 字符串；响应不含 secret/seed。
  - 步骤 2 Ed25519 验签通过（证明响应签名与派生公钥来自同一 QQ v2 seed 规则）；**不**写入 `iminboundevents`（op=13 不入箱）。
  - 步骤 3 返回 HTTP 200 `{"ok":true}`；步骤 4 `waitFor` 命中后断言该 `externalEventId` 的 `iminboundevents` 文档**恰好 1 条**，`platform === 'QQ'`、`eventKind === 'MESSAGE'`、`appConnectionId` 等于 `oid(connection.id)`，`status` 属于合法生命周期枚举（`PENDING|PROCESSING|DONE|FAILED|SKIPPED|DEAD_LETTER`，不断言瞬态 `PENDING`），`payload` 不含 `appSecret`/签名头；Redis `im:connection:health:{id}` 按既有轮询口径断言事件时间/健康标记（如有异步写入则 `waitFor`）。
- **对应验收**：A3/A5；PRD 功能点 2；代码事实 F12（`im-inbound-service.ts` accept 后立即 XADD 唤醒 Worker）。

### API-QQ5：非 ASCII 与短/长 App Secret 的 v2 派生一致性；旧算法签名不再通过

- **前置**：独立用户 A；创建 QQ `WEBHOOK`（不配置 `publicKey`）多组密钥：① 短密钥如 `'abc'`（<32 字节）；② 非 ASCII 含中文/emoji 密钥如 `'密钥-🚀-secret'`；③ 长密钥 >32 字节（如 48+ 字节）；每个连接独立名称。
- **步骤**：
  1. 对每组密钥用测试侧 v2 seed 派生私钥签名 `op:13` 与普通事件请求并投递。
  2. 对其中一组（或每次）用旧算法构造签名（SHA-256(secret) 作 seed、或 hex 解码/ base64 解码种子）并投递同一请求（不配置 `publicKey`，由自动派生公钥验签）。
  3. 断言响应与入箱结果。
- **断言**：
  - 三组密钥的 `op:13` 均返回 200 且响应签名可用 `deriveQqPublicKey(secret)` 对应公钥验签；事件均 200 并写入 `iminboundevents`（唯一 externalEventId，payload 最小归一化）。
  - 旧 SHA-256/hex/base64 派生密钥签名请求返回 `401 {"ok":false}`，且不产生 `iminboundevents`；证明旧派生分支不再生效且自动派生与 QQ v2 seed 一致。
  - 响应/错误/DB payload 不含密钥明文。
- **对应验收**：A3/A4/A5；PRD 功能点 2。

### API-QQ6：显式 publicKey 优先，错误公钥不静默回退；OpCode 13 响应用有效密钥签名；签名/时间窗失败关闭

- **前置**：独立用户 A；准备两个不同密钥 `secretExplicit`（其公钥写入 `publicConfig.publicKey = deriveQqPublicKey(secretExplicit)`）与 `secretEffective`（作为连接 `credentials.appSecret`）；创建 QQ `WEBHOOK` 连接，`publicConfig:{appId, publicKey}`、`credentials:[{key:'appSecret',secret:secretEffective}]`。
- **步骤**：
  1. 用 `secretExplicit` v2 派生私钥签名普通事件与 `op:13` 请求（平台视角用显式公钥签名），投递回调。
  2. 用 `secretEffective` v2 派生私钥签名同样请求（显式公钥不匹配），投递回调。
  3. 用错误/篡改签名（随机 128 hex 或改 body）、缺失 `X-Signature-Ed25519`、缺失/超出允许窗口的 `X-Signature-Timestamp` 投递。
  4. 解析第 1 步 `op:13` 响应，断言签名使用的是有效密钥派生私钥：用 `deriveQqPublicKey(secretEffective)` 验签通过、用 `deriveQqPublicKey(secretExplicit)` 验签失败。
- **断言**：
  - 步骤 1 事件 200 + 写入事件；`op=13` 200 且 `signature` 可由 `secretEffective` 派生公钥验签（显式公钥仅用于验签，不替代 op13 签名所需有效密钥）。
  - 步骤 2 均返回 `401 {"ok":false}`，**不回退**到 App Secret 派生公钥，不写新 `iminboundevents`。
  - 步骤 3 全部 401 `{"ok":false}`，无入箱事件、无异常 500；日志/响应不含公钥全文/签名原文/密钥。
- **对应验收**：A3/A4/A7；PRD 功能点 2、§3.6「填写错误公钥」。

### API-QQ7：显式 publicKey 且无任何有效密钥时，op=13 返回 401（不退化 200 {}、不抛异常）；普通事件仍可凭显式公钥验签

- **前置**：独立用户 A；正常创建 QQ `WEBHOOK` 连接后，用受控夹具设置 `credentialsEncrypted` 为合法加密的空映射 `{}`（或 `{appSecret:'  ', botSecret:'  '}`）且 `publicConfig:{appId, publicKey: deriveQqPublicKey(secretK)}`（`credentialKeys:[]` 或空白键映射均可；**不得**用 `credentialsEncrypted:null`，否则严格解密提前 401 无法覆盖显式公钥验签路径）；准备用 `secretK` 私钥签名的 `op:13` 与普通事件。
- **步骤**：
  1. 用 `secretK` v2 派生私钥签名 `op:13, d:{plain_token:'pt-empty', event_ts:'1700000001'}` 并投递。
  2. 用同一私钥签名普通事件（新 externalEventId）并投递。
  3. 再投递一个 `op:13` 且不带有效签名（验证仍统一 401）。
- **断言**：
  - 步骤 1：因显式公钥验签通过但有效密钥为空，HTTP 状态 **401**，响应体 `{"ok":false}`；**不得**返回 `200 {}`、不得 500 内部异常、不得写入 `iminboundevents`；日志如有记录不得含密钥/seed。
  - 步骤 2：事件验签通过返回 `200 {"ok":true}` 并写入 `iminboundevents`（显式公钥足以验事件；不要求有效密钥）。
  - 步骤 3：401，不写事件。
- **对应验收**：A2b/A4；PRD 功能点 2「仅配置回调公钥但无有效密钥」、§3.6。

### API-QQ8：历史同时含 appSecret + botSecret：统一优先 App Secret（回调验签与 REST 取令牌）

- **前置**：独立用户 A；通过 GraphQL 创建 QQ `WEBHOOK` 与 `WEBSOCKET` 连接后用受控夹具写入历史密文 `{appSecret: legacyApp, botSecret: legacyBot}`（`credentialKeys:['appSecret','botSecret']`、`publicConfig` 不配置 publicKey）。
- **步骤**：
  1. 用 `legacyApp` v2 派生私钥签名 `op:13` 与普通事件，投递 `WEBHOOK` 回调。
  2. 用 `legacyBot` v2 派生私钥签名同样请求，投递回调。
  3. 触发 REST 发送/连通测试（如 `testImAppConnection` 或已有 Bot 频道测试路径）使 fake QQ 平台记录 `POST /qq/app/getAppAccessToken` 请求体；若本地 fake env 未注入则按 `HAS_IM_PLATFORM_MOCK` skip 相关子断言并标注，否则断言。
  4. 触发 `WEBSOCKET` 连接/网关握手（通过启用接入 + fake QQ WS env，观察 fake 平台 token 请求体；按既有 `API-IM10` 的可行观测路径或单元测试 `T-QQ-WS1` 兜底；API 套件若无法稳定拉起 WS 则至少断言 REST fake 请求并保留 WS 单测覆盖，不伪造 API 断言）。
- **断言**：
  - 步骤 1 `legacyApp` 签名请求 200（op13 响应可验、事件入箱）；步骤 2 `legacyBot` 签名请求 401 `{"ok":false}`、不写新事件——证明优先 `appSecret` 且不尝试 `botSecret`。
  - 步骤 3 fake 平台收到取令牌请求体 `clientSecret === legacyApp`（不等于 `legacyBot`）；响应/ DB payload 不含密钥明文。
  - 若步骤 4 执行，取令牌 `clientSecret` 同样为 `legacyApp`；否则由 `qq-ws-gateway.test.ts` T-QQ-WS1 覆盖回退/优先级。
- **对应验收**：A6/A7；PRD 功能点 2/3「同时存在优先 App Secret」。

### API-QQ9：历史仅含 Bot Secret：回退可用（回调/取令牌），补充 App Secret 后切换到 App Secret

- **前置**：独立用户 A；通过 GraphQL 创建 QQ `WEBHOOK`（及可选 `WEBSOCKET`）后受控夹具设置历史密文 `{botSecret: legacyOnly}`（`credentialKeys:['botSecret']`、`publicConfig` 无 publicKey）。
- **步骤**：
  1. 用 `legacyOnly` v2 派生私钥签名 `op:13` 与普通事件，投递回调。
  2. 触发 fake 平台取令牌（同 API-QQ8 路径），记录请求体 `clientSecret`。
  3. 调 `updateImAppConnection` 仅改 `name`（不传 credentials）——验证必填口径需补 `appSecret`。
  4. 调更新提交 `credentials:[{key:'appSecret',secret:'newAppSecret'}]`。
  5. 更新后用旧 `legacyOnly` 签名发送事件（应 401），用 `newAppSecret` 签名发送新事件（应 200 + 入箱）；再次触发取令牌，断言 `clientSecret === newAppSecret`。
- **断言**：
  - 步骤 1：`op=13` 200、响应签名可由 `deriveQqPublicKey(legacyOnly)` 验签；普通事件 200 并入箱（回退有效）。
  - 步骤 2（若 mock 可用）：`clientSecret === legacyOnly`。
  - 步骤 3：返回 `im credentials required`（仅历史 `botSecret` 不满足 App Secret 必填），DB 密文/键未变。
  - 步骤 4 成功：`configuredCredentials` 包含 `appSecret`（可保留历史 `botSecret` 键），响应无明文；DB 解密 `appSecret==='newAppSecret'`。
  - 步骤 5：旧签名 401 不回退（`appSecret` 非空优先，不再使用 `botSecret`），新签名 200 入箱并标记健康；取令牌请求体为新 `appSecret`。
- **对应验收**：A6/A7；PRD 功能点 3、§3.6「历史仅 Bot Secret / 补充后以 App Secret 为准」。

### API-QQ10：轮换 App Secret 后新密钥立即生效，旧密钥不再命中（无缓存残留）

- **前置**：独立用户 A；创建 QQ `WEBHOOK`，`publicConfig:{appId}`（无 `publicKey`），`credentials:[{key:'appSecret',secret:secretOld}]`。
- **步骤**：
  1. 用 `secretOld` 签名 `op:13` 与事件 A，断言 200 并验证 op13 响应签名可由 `deriveQqPublicKey(secretOld)` 验签；事件 A 入箱。
  2. 调 `updateImAppConnection` 仅提交 `credentials:[{key:'appSecret',secret:secretNew}]` 轮换（`subject` 同一连接）。
  3. 立即用 `secretOld` 签名 `op:13` 与事件 B，投递；用 `secretNew` 签名 `op:13` 与事件 C，投递。
  4. 触发 fake 平台取令牌，记录 `clientSecret`；断言为 `secretNew`（若 mock 可用）。
- **断言**：
  - 步骤 2 成功，响应无明文，DB `credentialsUpdatedAt` 更新、密文变化、可解密得到 `secretNew`。
  - 步骤 3：`secretOld` 请求均返回 `401 {"ok":false}`（不回退旧值/不经公钥缓存），事件 B 不写 `iminboundevents`；`secretNew` 的 op13 返回 200 且响应签名可由 `deriveQqPublicKey(secretNew)` 验签（不是旧公钥），事件 C 200 并入箱。
  - 步骤 4 取令牌请求体 `clientSecret === secretNew`；无旧值缓存命中。
- **对应验收**：A3/A5/A6；PRD 功能点 2「轮换 App Secret 后立即生效」。

### API-QQ11：失败关闭与连接状态边界——缺签名/非法签名/超窗/连接停用/不存在/软删均 401 无副作用

- **前置**：独立用户 A；合法 QQ `WEBHOOK` 连接（App Secret、不配置 publicKey，或用显式公钥场景覆盖其一）及同用户另一正常连接用于对照。
- **步骤**：
  1. 构造合法请求后分别篡改签名（`x-signature-ed25519: '0'.repeat(128)`）、删除签名头、删除/篡改时间戳头、使用过期/未来超窗时间戳（按既有 `IM_TIMESTAMP_OUT_OF_WINDOW` 窗口），投递 `/qq/events`；记录请求前 `iminboundevents` 计数与 Redis dedupe 情况。
  2. 将连接 `enabled` 置 false 或用 `deleteImAppConnection` 软删（或用不存在合法 ObjectId/非法 ObjectId）投递合法签名请求。
  3. 提交合法签名但 JSON 无法解析的请求体。
- **断言**：
  - 步骤 1 全部返回 HTTP 401 且响应体 `{"ok":false}`；不新增 `iminboundevents` 文档（externalEventId 未入库）、不触发 `imInboundService.accept` 副作用；状态 401 不泄露内部原因/密钥/公钥/签名。
  - 步骤 2 停用/软删/不存在/非法 id 均 401 `{"ok":false}`，无写入；同用户其他连接不受影响。
  - 步骤 3 JSON 解析失败保持既有幂等/容忍行为：`200 {"ok":true}` 且不产生入站事件（不通过放宽验签修补）。
- **对应验收**：A4/A7；PRD 功能点 2、§3.6。

### API-QQ12：非 QQ 平台与既有 QQ 业务链路回归 + 契约/生成物静态守卫

- **前置**：沿用既有 `bot-im-integration.test.ts` 全套夹具迁移后的平台（Slack/飞书/企业微信/个人微信/QQ REST/WS/路由/通知/审批/配额）；执行静态守卫。
- **步骤**：
  1. 运行既有 `API-IM1~22`（含夹具已改为 QQ App Secret 的用例）：接入 CRUD/多平台、绑定码/扫码/OAuth、回调验签/解密/幂等/Worker、网关租约、消息路由/会话映射/阶段进度、通知 Outbox/审批/工作流 HUMAN、平台投递约束。
  2. 静态检查 `contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts` 的 `ImCredentialInput` 注释逐字一致、QQ 仅 `appSecret`、无 `QQ: appSecret / botSecret`。
  3. 执行 `pnpm --dir apps/agent-web run graphql:check`，确认 `apps/*/src/graphql/generated/**` 零 diff（无类型/字段变化）。
- **断言**：
  - 既有非 QQ 平台用例全部通过（包含 Slack/飞书/WeCom/WECHAT 接入/回调/绑定/路由/通知/审批）；无平台行为回归。
  - 既有 QQ 业务链路在只提交 `appSecret`、使用 v2 派生签名后全部通过（包括 QQ 群/频道路径发送、C2C 阶段进度、审批文本降级、QQ 被动窗口/配额 SKIPPED 等断言），不因移除 `botSecret` 而弱化既有断言。
  - 静态守卫均通过：契约/手写 schema 注释 QQ 过期描述 0 残留；`graphql:check` 无 diff；无新增 GraphQL 字段/类型/枚举/错误码。
- **对应验收**：A8；PRD 功能点 4、§3.6（其他 IM 平台无回归）。

### API-QQ13：QQ 管理接口鉴权（未登录 / 非管理员）与多租户、跨连接隔离

- **前置**：团队租户场景使用 `createTeamWorkspaceFixture`/`addTeamMember` 创建 `admin` 与 `developer` 成员（`developer` 通过既有 helper 加入同一团队租户）；另建两个独立租户 A、B（各自 `createFrontUser()`，分别创建未配置 `publicKey` 的 QQ `WEBHOOK` 接入 `connA`、`connB`，使用各自不同 `appSecret`，`publicConfig` 仅 `{appId}`）；tracker 记录用户/连接。
- **步骤**：
  1. **鉴权门禁**：① 未携带 token 调用 GraphQL `imAppConnections` / `createImAppConnection`（QQ 合法输入）/ `updateImAppConnection`（QQ）均断言错误 `Not authenticated`；② 团队租户 `developer` 携带登录 token 调用 QQ `createImAppConnection`（合法仅 App ID+App Secret 输入）、`updateImAppConnection`（传入 `connA.id` 或任意已存在 QQ 连接 id，管理权限校验先于连接查找/跨租户判断）、`imAppConnections`、`imAppConnection(connA.id)`、`deleteImAppConnection` 等管理接口，断言均返回 `IM_ADMIN_REQUIRED` 且 DB 无对应写入/变更（确认非管理员不能创建/修改/读取管理配置）。
  2. **跨租户读写隔离**：租户 B 管理员查询 `imAppConnection(id: connA.id)` 返回 `null`（不泄露存在性）；租户 B 管理员调用 `updateImAppConnection(id: connA.id, input:{name:'cross-tenant'})` 返回 GraphQL error 逐字 `Im connection not found`，DB `connA` 的 `name`/凭据/publicConfig/updatedAt 均未变；租户 B 的 `imAppConnections` 列表仅包含 `connB` 不含 `connA`；租户 A 管理员访问 `connB` 同理被隔离。
  3. **跨租户/跨连接 QQ 回调验签隔离（自动派生公钥路径）**：向 `POST /api/im/${connA.id}/qq/events` 投递用租户 B `connB.appSecret` 签名（QQ v2 seed）的 `op:13` 请求与普通事件请求（新 `externalEventId`），断言均返回 `401 {"ok":false}`，且 DB `iminboundevents` 不存在该事件/没有为 `connA` 写入；同理用 `connA.appSecret` 签名投递到 `connB` 回调地址返回 `401 {"ok":false}` 且不写 `connB` 事件。
  4. **隔离后的正向对照**：向 `connA` 投递用 `connA.appSecret` 正确签名的 `op:13`（断言 200 且响应签名可用 `deriveQqPublicKey(connA.appSecret)` 验签）与普通事件（断言 200，`waitFor` 命中 `iminboundevents` 且 `appConnectionId === oid(connA.id)`）；向 `connB` 用 `connB.appSecret` 同样通过，证明隔离不是因配置错误导致全拒。
- **断言**：
  - 未登录管理接口一律 `Not authenticated`；团队 `developer` 的 QQ 管理 Query/Mutation 一律 `IM_ADMIN_REQUIRED` 且零写入；无跨租户泄露接入存在性（查询 null、更新 `Im connection not found`）。
  - `connA` 回调只接受由 `connA` 自身有效密钥（或显式公钥）派生的签名，`connB` 密钥签名 401 且零入箱；反向亦然；`connA`/`connB` 各自合法签名均 200，证明跨租户/跨连接不读取其他连接凭据、不串用自动派生公钥。
  - 响应/错误文本不含任何 `appSecret`/派生公钥；测试不通过跨租户直写绕过 API 权限路径（仅使用正常 GraphQL/HTTP）。
- **对应验收**：A7/A7b；技术提案 §3.3「鉴权与多租户边界」；PRD §3.6「多租户场景」、§4.2 安全性要求。

### 4.1 用例—验收映射速查

| 用例 | 覆盖验收/PRD 条目 |
|---|---|
| API-QQ1 | A1/A2/A7；仅 App ID+App Secret 创建 Webhook/WebSocket、无明文/键名投影 |
| API-QQ2 | A2；两轮校验顺序（先键白名单后 secret 非空）、`botSecret` 非法键、混合空白 App Secret + botSecret 仍非法键、缺/空白 App Secret 必填、失败零落库 |
| API-QQ3 | A1/A2/A6/A7；编辑不重填、历史双键/仅 Bot Secret 更新语义、轮换 |
| API-QQ4 | A3/A5；未配置公钥自动派生 op13/事件验签 |
| API-QQ5 | A3/A4/A5；非 ASCII/短/长密钥 v2 一致性、旧算法失效 |
| API-QQ6 | A3/A4/A7；显式公钥优先、不回退、op13 有效密钥签名、失败关闭 |
| API-QQ7 | A2b/A4；显式公钥+空有效密钥 op13 401、普通事件可验 |
| API-QQ8 | A6/A7；历史双键优先 App Secret（回调+REST/WS） |
| API-QQ9 | A6/A7；历史仅 Bot Secret 回退、补 App Secret 后切换 |
| API-QQ10 | A3/A5/A6；轮换 App Secret 即时生效、旧密钥失效 |
| API-QQ11 | A4/A7；失败关闭/连接状态边界/畸形 JSON 容忍 |
| API-QQ12 | A8；非 QQ 平台与既有 QQ 业务回归 + 契约/生成物守卫 |
| API-QQ13 | A7/A7b；QQ 管理权限（未登录 `Not authenticated` / 非管理员 `IM_ADMIN_REQUIRED`）、跨租户读写隔离（查询 null/更新 `Im connection not found`）、跨租户/跨连接自动派生回调验签隔离与双向正向对照 |

## 5. 失败判定与执行纪律

### 5.1 通过判定

- 全部 `API-QQ1~13`（环境前提满足时）执行且断言全部通过；受环境限制按既有 skipIf 规则标注跳过的仅允许依赖 fake 平台 env 或 `CREDENTIAL_ENCRYPTION_KEY` 门控的子断言，核心 GraphQL/回调/DB 断言不得跳过。
- 既有 `API-IM1~22` 迁移后全量通过；`servers/agent-api` 受影响单测（T-QQ-CFG1/2、T-QQ-SEC1、T-QQ-VER1~3、T-QQ-SVC1/2、T-QQ-CB1~3、T-QQ-CL1、T-QQ-WS1、T-QQ-CON1）与 `agent-web` T-QQ-FORM1/2、T-QQ-DLG1/2、T-QQ-UI1/2 通过；构建/`graphql:check` 通过。
- 响应/错误/DB payload/日志断言不含凭据明文、seed、私钥、完整公钥、签名原文（A7）。

### 5.2 任一命中即失败（不变量）

1. 新创建 QQ 接入响应/DB `credentialKeys`/`configuredCredentials` 出现 `botSecret`，或合法仅 `appId+appSecret` 创建失败。
2. 提交仅 `botSecret` 或 `appSecret+botSecret`（含 `appSecret` 为空白但含 `botSecret` 的混合顺序）返回 `im credentials required` 或成功创建/写入 `botSecret`（必须 `im credential key invalid` 且零落库）。
3. 无非法键但缺/空白 `appSecret` 返回 `im credential key invalid` 或成功创建（必须 `im credentials required`）。
4. 未配置 `publicConfig.publicKey` 时，合法 App Secret 派生的 `op=13` 请求 401、响应签名无法由派生公钥验签、或合法事件被拒；或旧 SHA-256/hex/base64 派生签名仍被接受。
5. 显式 `publicConfig.publicKey` 存在时错误公钥签名被静默回退到 App Secret 派生公钥通过；或 `op=13` 响应签名未使用有效密钥（使用了显式公钥或 `botSecret` 而忽略 `appSecret`）。
6. 显式公钥 + 无有效密钥的 `op=13` 返回 `200 {}`/200 任意体/500 异常/写入入站事件（必须 `401 {"ok":false}` 且无副作用）。
7. 历史 `appSecret+botSecret` 接入不迁移无法回调/验证/编辑，或回调/取令牌未优先 `appSecret`；历史仅 `botSecret` 回退不可用或补充 `appSecret` 后仍用旧 `botSecret`。
8. 轮换 `appSecret` 后旧密钥仍能验签/取令牌，或新 `op=13` 响应仍可用旧派生公钥验签（禁止缓存残留）。
9. 错误签名、缺签名、超窗时间戳、连接停用/软删/不存在返回非 401 或写入 `iminboundevents`；畸形 JSON 行为从 `200 {"ok":true}` 退化为 4xx/5xx/写事件。
10. 任一非 QQ 平台用例或既有 QQ 业务链路（发送/路由/阶段进度/审批/配额/通知）回归失败；契约/手写 schema 仍有「QQ 需要 botSecret」过期口径或 GraphQL 生成物出现非预期 diff。
11. 响应/错误/DB payload/日志泄露 `appSecret`/`botSecret` 明文、seed、私钥、完整公钥或签名原文；测试通过弱化/删除既有断言规避失败。
12. 未登录或非管理员（团队 developer）可调用 QQ 管理 Query/Mutation 或写入成功；跨租户可查询/更新/删除他租户 QQ 接入；向 `connA` 回调投递 `connB` `appSecret` 签名请求返回非 401/写入 `iminboundevents`，或 `connA` 自身 `appSecret` 正确签名被误拒（跨租户/跨连接串用凭据或自动派生公钥）。

### 5.3 执行纪律

- **仅 Aspire 编排**，禁止直接 Docker 命令；`tests/api` 已强制串行，禁止与 `tests/e2e` 并行跑在同一套服务上；重跑按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。
- **Mock 协议保真**：fake QQ 平台与测试侧 v2 seed 必须独立实现并与 QQ Bot API v2 一致；不得用旧 hex/base64/SHA-256 派生基准、不得为了绿而放宽断言或跳过核心用例。
- **夹具边界**：正常连接/凭据/绑定/入箱结果经 GraphQL/HTTP 真实路径产生；仅历史兼容/空密钥边界允许受控 DB 直写并注释；不新增/修改/删除集合、索引、迁移或生产数据。
- **失败处理**：若出现 RED，先核对 Aspire 服务/env/夹具/mock 注入；若确认是真实实现或契约问题，按 TDD 修复实现（先写/保留失败断言再最小实现），不得修改测试期望迎合错误实现；若发现技术提案不可行或代码事实冲突，按工作流规则记录在本 spec/实现方案并通过评审节点处理，不私自改变技术口径。
- **可选静态守卫执行**：额外执行 `git diff --name-only origin/main` 核对改动范围仅限：contract 注释、`servers/agent-api` IM 相关实现/测试、`apps/agent-web` IM 表单/弹窗/测试、`tests/api/src/agent-api/bot-im-integration*.ts`、本实现方案与 API spec（以及上游已提交的 PRD/提案/领域模型/既有计划文档），负向守卫：`servers/admin-api`/`servers/controller-api`/`servers/cloud-controller`/`packages/agent-controller`/`apps/admin-web`/`deploy`/`aspire`/迁移/新增 `tests/e2e` 零 diff（若出现即越界失败）。
