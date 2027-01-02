---
description: 个人微信扫码绑定可靠性修复（Issue #951）实现方案——从已评审 PRD v1.1 与技术提案 v1.1 拆解 contract / backend / frontend / infra / qa 任务：agent-api 修正 iLink 扫码协议、分离 pollToken 与展示二维码内容并在服务端本地渲染 PNG data URL、新增按会话单飞后台轮询租约（Lua 续租/释放、剩余 TTL 写回、脱离请求级 ALS、AbortSignal 中断）、确认只写一次成员凭据并可选加密保存 base_url、冲突/接入停用收敛为 FAILED payload；agent-web 弹窗补齐二维码图片加载失败降级、非终态保留/终态隐藏二维码与扫码场景专用错误映射；含实现顺序、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序（无 DB 迁移）、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [IM, 个人微信, 扫码绑定, 实现方案]
---

# 个人微信扫码绑定二维码展示与状态刷新修复 - 实现方案

**功能名称**：个人微信扫码绑定可靠性修复（Issue #951）
**关联 PRD**：[[../../product/draft/20270102-im-wechat-qr-binding.md]]（PRD v1.1）
**关联技术提案**：[[../proposals/20270102-feat-im-wechat-qr-binding.md]]（技术提案 v1.1）
**关联 Issue**：[Deliay/z-agent-gear#951](https://github.com/Deliay/z-agent-gear/issues/951)
**计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-im-wechat-qr-binding`（主 PR 自动更新）
**领域模型影响**：上游 PRD/提案已在同一分支提交（`2ad368ae`、`1d360bf4`）同步 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`（扫码授权会话 `pollToken`/展示字段分离、后台单飞租约 `im:wechat:qr:poll-lease:{qrId}`、非终态剩余 TTL 与终态清空展示字段、确认 `base_url`、`Im connection not enabled` 终态原因）。本实现方案**不新增领域事实**，不修改已评审 PRD/提案正文与任何 `AGENTS.md`；实现期间如发现代码事实与领域模型不一致（以代码为准）同分支回写并同步 PR 描述。

> 本计划是已评审 [[../proposals/20270102-feat-im-wechat-qr-binding.md]]（技术提案 v1.1）与 [[../../product/draft/20270102-im-wechat-qr-binding.md]]（PRD v1.1）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、协议、数据模型与状态机以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、按 contract / backend / frontend / infra / qa 拆分的子项目任务与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20270102-feat-im-wechat-qr-binding-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/wechat-qr-binding.test.ts` 与 `wechat-qr-binding-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.1 与技术提案 v1.1 落地「个人微信扫码绑定二维码展示与状态刷新修复」，范围严格落在契约注释、`agent-api`、`agent-web`、依赖与文档/测试，保持既有 IM 链路零回归：

1. **二维码内容与轮询 token 分离并在服务端渲染二维码图片（G1）**：`wechatPlatformClient.startQrAuth` 只返回原始 `qrContent`（上游 `qrcode_img_content`）与内部 `pollToken`（上游 `qrcode`）；`WechatQrAuthService.start` 调用独立纯渲染模块（新增 `qrcode` 依赖）将 `qrContent` 本地编码为 PNG data URL（上游已是 `data:image/*` 时透传，绝不请求该 URL），失败/空内容不创建半成品会话并抛既有 `IM_QR_AUTH_NOT_FOUND`；`StoredQrSession` 保存 `pollToken` 但永不投影到 GraphQL/前端/日志。
2. **修正 iLink 扫码协议与响应校验（G2）**：`get_bot_qrcode` 保持 `GET ?bot_type=3`；`get_qrcode_status` 改为 `GET ?qrcode=<encodeURIComponent(pollToken)>` 并携带 `iLink-App-ClientVersion: 1`；校验 `response.ok` 与 `ret`（省略或 `0` 视为成功）；状态查询 HTTP 超时取 `max(imHttpTimeoutMs, 40_000)`，支持外部 `AbortSignal` 合并；`confirmed` 解析 `bot_token`/`ilink_bot_id`/`ilink_user_id`/`nickname`/`baseurl`。
3. **按会话单飞后台轮询 + 前端读缓存（G3/G4）**：新增 `im:wechat:qr:poll-lease:{qrId}` 租约（`SET NX PX` + Lua 比较续租/释放，TTL `max(60_000, pollTimeoutMs + 20_000)`）；`startWechatQrAuth` 写入会话后异步启动轮询器；`wechatQrAuthSession` 只读 Redis（O(1)）并按需懒启动/接续轮询器，不等待上游长轮询；超时/网络错误/408/429/5xx/空响应保持非终态（`PENDING` 不降级 `SCANNED`），除 `408`/`429` 外其他 4xx 与非零 `ret` 落显式拒绝 `FAILED`；非终态按 `expiresAt - now` 剩余 TTL 写回、终态 TTL 60s 且清空展示字段；后台循环脱离请求级 ALS（日志/trace/workspace 上下文）并支持 `AbortSignal` 中断，进程关闭释放租约且不写终态；旧格式会话（无 `pollToken`）收敛 `EXPIRED + IM_QR_AUTH_EXPIRED`。
4. **确认一次落库与 `base_url` 加密持久化（G5）**：`confirmed` 必需 `bot_token` 与非空 `external_user_id`（`ilink_user_id`），缺字段落 `FAILED + IM_CONNECTIVITY_TEST_FAILED`；确认锁 `im:wechat:qr:lock:{qrId}` 保护 `upsertActiveBinding` 与 `startImWechatRuntime` 只执行一次；凭据明文 JSON 写 `bot_token`/`ilink_bot_id`，`base_url` 仅在确认响应 `baseurl` 为非空字符串时写入（省略缺省字段）；冲突写 `FAILED + errorCode=IM_BINDING_CONFLICT`（不再向查询抛错）且不覆盖他人绑定；等待期接入停用/删除写 `FAILED + errorCode=Im connection not enabled` 并停止轮询/释放租约。
5. **契约形状不变与隔离零回归（G6）**：`contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts` 仅做 `#` SDL 注释语义对齐（**不修改带双引号的 GraphQL Description**，避免 `graphql-codegen` 生成 `schema.ts` JSDoc 变化），类型/字段/枚举/输入/错误白名单形状不变；会话按 `userId + tenantId` 隔离；`qrContent`/`qrImageDataUrl` 仅 `PENDING` 返回，`SCANNED`/终态返回 `null`；成员凭据只写本人 `ImUserBinding.wechatCredentialEncrypted`，零日志/零回显，管理员不可读写。
6. **前端弹窗可靠展示与降级（PRD 功能点 1/2/3）**：`ImWechatQrDialog` 在 `qrImageDataUrl` 存在时渲染 `<img>`，新增 `onError`/缺图降级展示「二维码加载失败，请重新生成」与重新生成入口（不显示裂图）；仅非终态 `PENDING`/`SCANNED` 沿用初始二维码且不卸载节点，进入终态 `CONFIRMED`/`EXPIRED`/`FAILED` 后隐藏并清空二维码展示区；扫码场景专用错误文案：`IM_CONNECTIVITY_TEST_FAILED` →「授权失败，请重新生成二维码」，`start` 阶段 `IM_QR_AUTH_NOT_FOUND` →「生成授权二维码失败，请稍后重试」，`Im connection not enabled` 沿用 `imErrorMessage`「IM 接入未启用」，不修改全局 `imErrorMessage`；保留既有 2s 轮询、`notifyOnNetworkStatusChange:false` 与 `qrId` 防旧响应串会话。
7. **验证与文档（QA）**：按独立 API spec 落地 `API-WQR1~8` 并同步更新既有 `bot-im-integration.test.ts` 的同步轮询/冲突断言（`API-IM4/9/19`）与 mock 协议保真；前端同步更新 `ImWechatQrDialog.test.tsx` 的 `start` 阶段映射断言并补齐图片降级/终态隐藏/扫码错误文案单测与浏览器溢出测试；`agent-api` 单测/build（无 `lint` 脚本）+ 前端 lint/build/codegen + API 回归全通过；无新 DB 集合/索引/迁移/环境变量。

### 1.2 在范围

- **contract**：`contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts` 仅 `#` SDL 注释对齐（**不改带双引号 Description**，形状不变）；`apps/agent-web/src/graphql/generated/**` 保持零改动，`graphql:check` 零差异。
- **backend（仅 `servers/agent-api`）**：
  - 协议与类型：`src/services/im/im-platform-client.ts`、`src/services/im/im-platform-client-types.ts`、`src/services/im/platforms/wechat-platform-client.ts`。
  - 二维码渲染：新增 `src/services/im/wechat-qr-renderer.ts`；`package.json`/`pnpm-lock.yaml` 增加 `qrcode` 与 `@types/qrcode`。
  - 扫码会话与后台轮询：`src/services/im/wechat-qr-auth-service.ts` 重构；新增 `src/services/im/wechat-qr-poller.ts`（租约/单飞循环/确认落库/AbortSignal）。
  - 生命周期与接线：`src/services/im/im-bootstrap.ts`、`src/services/im/im-app-connection-service.ts`；`src/services/im/im-errors.ts` 内部原因常量（不新增契约错误码）。
  - 观测上下文脱离：`packages/observability/src/log-context.ts` 新增 fresh-context helper 并经 `scripts/sync-observability.mjs` 同步 5 份 vendored 副本；`src/services/workspace-context.ts` 增加脱离请求上下文 helper（仅 `agent-api`，不改共享单源）。
  - 单测：`wechat-platform-client.test.ts`、`wechat-qr-renderer.test.ts`（新增）、`wechat-qr-auth-service.test.ts`、`wechat-qr-poller.test.ts`（新增）、`im-app-connection-service.test.ts`、`im-errors.test.ts`（如有需要）。
- **frontend（仅 `apps/agent-web`）**：
  - `src/components/settings/ImWechatQrDialog.tsx` 二维码加载失败降级、终态隐藏/清空、扫码专用错误映射调用；
  - `src/lib/im-errors.ts` 新增扫码专用纯函数（不改 `ERROR_MESSAGES` 全局映射）；
  - 测试：`src/components/settings/__tests__/ImWechatQrDialog.test.tsx`、`src/lib/__tests__/im-errors.test.ts`、`src/components/settings/__tests__/ImIntegration.browser.test.tsx`；其余既有测试回归。
- **infra/docs**：本实现方案与独立 API spec；`servers/agent-api` 依赖与锁文件；确认无 Aspire/Compose/manifest/镜像/迁移/新环境变量；领域模型已在上游同分支同步（本次不新增领域事实）。
- **qa**：`servers/agent-api` 单测/build（含 no-console、schemas 双写、observability vendor 一致性；`agent-api` 无 `lint` 脚本，仅执行 `test` 与 `build`）；`apps/agent-web` graphql:check/build/lint/test:unit/test:browser；`tests/api/src/agent-api/wechat-qr-binding.test.ts` 与 `wechat-qr-binding-support.ts` 新增 + `bot-im-integration-support.ts`/`bot-im-integration.test.ts` 协议与异步断言同步更新 + 既有 IM/observability/API 回归（串行）；`tests/e2e/src/im-integration.spec.ts` 既有回归（与 API 串行，不新增 E2E，见裁决 C9）。

### 1.3 不在范围

- **数据库 schema/索引/迁移**：不新增/修改 MongoDB 集合、字段、索引、校验器或迁移脚本；`ImUserBinding.wechatCredentialEncrypted` 仅加密明文 JSON 增量写入可选 `base_url`，无 schema 变更。
- **其他服务与包**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 零改动；`packages/observability/src` 除新增 log-context fresh helper 外不改字段字典/脱敏/遥测逻辑，5 份 vendored 副本经脚本同步。
- **契约形状与错误码**：不改变 GraphQL 类型/字段/枚举/输入/operation 选择集，不新增错误码或通知事件类型；不修改全局 `imErrorMessage` 对 `IM_CONNECTIVITY_TEST_FAILED`/`IM_QR_AUTH_NOT_FOUND` 的既有映射。
- **其他 IM 平台与既有能力**：不修改 Slack / 飞书 / QQ / 企业微信绑定、回调、发送、测试流程；不改变个人微信 `getupdates` 长轮询、`sendmessage`/`context_token`、接入启停/名称配置、成员解绑、通知出站、频道路由、Bot 会话映射、IM 审批；不改变 `base_url` 对既有出站/入站寻址的行为（仅持久化不丢失）。
- **前端范围**：不新增二维码渲染依赖、不改前端全局轮询基础设施/UI 设计系统/设置中心聚合加载；不新增页面或入口；不新增全栈 E2E（L4 准入红线，见裁决 C9）。
- **运行时与部署**：不新增环境变量、特性开关、端口、Redis 实例/Stream/频道、独立 Worker 进程或新服务；不修改 `aspire/**`、`deploy/**`、镜像 Dockerfile。
- **实现方案不覆盖**：技术方案本身（架构/协议/状态机/数据模型以提案为准）；本计划不修改已评审 PRD/提案正文（提案两处文字笔误见裁决 C10）。
## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线核对<br/>核对 PRD v1.1 / 提案 v1.1 / 领域模型已同分支同步<br/>核对代码事实与既有测试基线"]
    P1["Phase 1 契约注释对齐（RED→GREEN）<br/>contracts/im-integration.graphql + schemas/im-integration.ts<br/>schema 双写测试通过；codegen:check 零差异"]
    P2["Phase 2 后端协议与渲染（RED→GREEN）<br/>im-platform-client 类型 + platformFetch 外部信号<br/>wechat-platform-client GET/query/header/ret/超时/错误语义<br/>wechat-qr-renderer + qrcode 依赖 + 单测"]
    P3["Phase 3 后端会话服务与后台单飞轮询（RED→GREEN）<br/>wechat-qr-auth-service 重构 + wechat-qr-poller<br/>observability fresh helper 与 workspace 脱离 helper<br/>单测覆盖租约/状态机/确认/base_url/ALS/Abort"]
    P4["Phase 4 后端生命周期与接线<br/>im-bootstrap 停止 QR poller；app-connection 停用/删除中止<br/>GraphQL resolver 语义回归（无形状变化）"]
    P5["Phase 5 前端弹窗与错误映射（RED→GREEN）<br/>im-errors 扫码专用 helper；ImWechatQrDialog 图片降级/终态隐藏<br/>unit + browser 测试与既有断言更新"]
    P6["Phase 6 独立 API 集成测试<br/>wechat-qr-binding-support.ts + wechat-qr-binding.test.ts（API-WQR1~8）<br/>同步更新 bot-im 支持协议/异步断言（API-IM4/9/19）"]
    P7["Phase 7 QA 收口与文档/发布<br/>agent-api 单测/构建 + 前端 lint/codegen/构建 + vendor 一致性 + API/E2E 串行回归<br/>实现方案 + API spec 提交，按上线单发布"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
```

- **Phase 0 基线核对**：当前分支已有 PRD v1.1、提案 v1.1 与域模型同步提交（`2ad368ae`、`1d360bf4`）；以提案 §3~§5、领域模型 `F0-常驻Bot/00`/`01` 为唯一设计口径；确认 `contracts/im-integration.graphql` 与 `schemas/im-integration.ts` 双写守卫、`tests/api/src/agent-api/bot-im-integration.test.ts` 中同步轮询/冲突断言需随新语义更新（见 §8 代码事实 F9）以及 `apps/agent-web` 两处 `start` 阶段单测断言需更新（审核待确认 1）。
- **Phase 1 契约先行**：先补/确认 `servers/agent-api/src/graphql/schemas/im-integration.test.ts` 现有逐字比对测试覆盖 `WechatQrAuthPayload`/错误白名单，再同步更新两份契约的 `#` SDL 注释（**仅 `#` 注释；不修改 `wechatQrAuthSession`/`startWechatQrAuth` 的带双引号 GraphQL Description**，不改字段形状），运行 schema 测试与 `pnpm --dir apps/agent-web run graphql:check` 确认 `generated/schema.ts` 零差异且无需重生成。
- **Phase 2 协议与渲染**：先写 `wechat-platform-client.test.ts`（GET/query/header/超时/省略 ret/4xx 分类/转瞬态 PENDING/解析 baseurl/客户端不产出 `qrImageDataUrl`）与 `wechat-qr-renderer.test.ts`（URL 字符串→PNG data URL、data URL 透传、空内容/编码失败→null），再实现类型、`platformFetch` 外部信号合并、客户端协议与渲染模块；添加 `qrcode`/`@types/qrcode` 并更新 `servers/agent-api/pnpm-lock.yaml`。
- **Phase 3 会话服务与后台轮询**：先写 `wechat-qr-poller.test.ts`（租约 TTL 公式/Lua 续租释放/单飞/状态机/非终态剩余 TTL/终态清空与 60s TTL/确认锁与只写一次/冲突与接入停用/ALS 脱离/AbortSignal 关闭不写终态/未捕获异常收敛）与重构 `wechat-qr-auth-service.test.ts`（start 渲染失败不建会话、pollToken 不投影、只读缓存、懒启动、旧格式会话 EXPIRED），再实现 `wechat-qr-poller.ts` 与 `wechat-qr-auth-service.ts`；同步新增 `packages/observability/src/log-context.ts` fresh helper 并执行 `node scripts/sync-observability.mjs`，`workspace-context.ts` 增加脱离 helper。
- **Phase 4 生命周期接线**：`im-bootstrap.ts` 的 `stopImRuntime` 停止全部 QR poller；`im-app-connection-service.ts` 的 WECHAT 停用/删除路径中止该接入活跃 QR poller；确认 `graphql/resolvers/im.ts` 无需形状/错误映射改动（`run` 已把白名单错误转为 GraphQLError；会话 FAILED 由 payload 返回）。
- **Phase 5 前端**：先更新/新增 `im-errors.test.ts` 与 `ImWechatQrDialog.test.tsx`/`ImIntegration.browser.test.tsx` 断言（`start` 阶段 `IM_QR_AUTH_NOT_FOUND` 新文案、`IM_CONNECTIVITY_TEST_FAILED` 扫码专用文案、图片 `onError` 降级、终态隐藏/清空、非终态不卸载、`Im connection not enabled` 沿用全局映射），再实现 `im-errors.ts` 扫码 helper 与 `ImWechatQrDialog.tsx` 改动；全局映射用例保持原断言不变。
- **Phase 6 独立 API 集成测试**：按 [[20270102-feat-im-wechat-qr-binding-api-spec.md]] 落地 `wechat-qr-binding-support.ts` 与 `wechat-qr-binding.test.ts`（`API-WQR1~8`）；同步改造 `bot-im-integration-support.ts` 的 iLink mock 协议保真（GET/query/header/真实 URL 形态/可重复 handler/`qrIds` 清理）与 `bot-im-integration.test.ts` 中 `API-IM4/9/19` 的异步收敛/冲突 payload 断言（不弱化既有覆盖）；先对旧实现确认 RED（只读取证），实现后转 GREEN。
- **Phase 7 QA 与发布**：串行执行 `servers/agent-api` 全量单测/build（`agent-api` 无 `lint` 脚本，仅执行 `test`/`build`）、`apps/agent-web` codegen check/build/lint/unit/browser、`apps/admin-web` 构建回归、`tests/api` 新套件 + 既有 IM/observability/多租户回归、`tests/e2e` 既有 `im-integration.spec.ts` 回归（API 与 E2E 禁止并行同一套服务）；提交文档与代码同分支/主 PR；按 §7 发布顺序**先 `agent-api` 后 `agent-web`**。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动（审计）` = 确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；完整测试/断言细节见独立 API spec 与 §5。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/im-integration.graphql` | 修改（仅 `#` SDL 注释） | 对齐提案 §3.1：仅通过 `#` 注释语义说明——`WechatQrAuthStatus` 注明 `PENDING`/`SCANNED` 非终态、`CONFIRMED`/`EXPIRED`/`FAILED` 终态不可逆；`WechatQrAuthPayload.qrContent` 注明为上游 `qrcode_img_content` 展示内容（非内部轮询 token），仅 `PENDING` 返回、其余 `null`；`qrImageDataUrl` 注明为服务端渲染的可直接 `<img src>` 的 data URL（兼容 `data:image/*` 透传），仅 `PENDING` 返回；在 `wechatQrAuthSession`/`startWechatQrAuth` 上方以 `#` 注释补充只读缓存/仅发起用户/不存在或非本人 `IM_QR_AUTH_NOT_FOUND`/过期 `EXPIRED + IM_QR_AUTH_EXPIRED`/启动校验与失败语义/单飞轮询说明；**保留并不得修改 `wechatQrAuthSession`（L242）与 `startWechatQrAuth`（L265）现有的带双引号 GraphQL Description 字符串**（`@graphql-codegen/typescript` 会将其生成到前端 `generated/schema.ts` 的 JSDoc）；头部错误白名单保持逐字不变（含 `Im connection not enabled`、`IM_CONNECTIVITY_TEST_FAILED` 等）；**不增删任何 enum/type/field/input/operation/错误文案** | 提案 §3.1、§3.3、§8.4；PRD 4.2；审核结论 1/5；代码事实 F1 |
| `servers/agent-api/src/graphql/schemas/im-integration.ts` | 修改（仅 `#` SDL 注释同步） | 与 `contracts/im-integration.graphql` 逐字同步上述 `#` 注释；**保持 `wechatQrAuthSession`（L230-231）/`startWechatQrAuth`（L253-254）带双引号 Description 逐字不变**；类型定义/字段/默认值/错误白名单零形状变化 | 提案 §3.1、§7；代码事实 F1 |
| `servers/agent-api/src/graphql/schemas/im-integration.test.ts` | 修改（如需） | 既有 `print()` 逐字比对（忽略 `#` 注释）与错误白名单测试保持通过；如新增断言仅校验 `#` 注释关键字/带引号 Description 未被改动（不改变形状比较逻辑）；确认 `WechatQrAuthPayload` 字段集合与白名单未新增条目 | 提案 §3.1、§9；代码事实 F1 |
| `apps/agent-web/src/graphql/generated/schema.ts`、`operations.ts` | 零改动（审计） | 仅 `#` 注释变化不进入 GraphQL AST/codegen 输出，且带双引号 Description 保持不变，故 `generated/schema.ts` JSDoc 与 `operations.ts` 均零改动；运行 `pnpm --dir apps/agent-web run graphql:check` 应直接通过，无需 `graphql:codegen`；禁止手改生成物 | 提案 §3.1、§8.4；frontend-rules L1；审核结论 1 |
| `contracts/observability.md`、`contracts/im-webhook.md`、`contracts/**` 其他 | 零改动（审计） | 不新增 REST/OpenAPI/SSE/WebSocket/通知事件/Outbox/观测字段/错误码；无新 env 契约 | 提案 §3.1、§3.3、§7 |

**契约影响声明**：仅修改 `#` SDL 注释，**不修改 `wechatQrAuthSession`/`startWechatQrAuth` 等带双引号的 GraphQL Description**，**无任何类型/字段/枚举/输入/operation/错误白名单形状变更**，旧客户端/旧前端完全兼容；无新增错误码或通知事件。`apps/agent-web/src/graphql/generated/schema.ts` 与 `operations.ts` 保持零改动，`graphql:check` 无需重生成即应通过；若 `graphql:check` 报差异，说明误改了带引号 Description 或字段形状，必须回溯修正契约/手写 SDL，而不是运行 codegen 提交漂移产物。

### 3.2 backend

#### 3.2.1 agent-api（唯一后端业务改动服务）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/package.json`、`servers/agent-api/pnpm-lock.yaml` | 修改 | 新增运行时依赖 `qrcode`（MIT，锁定版本，建议 `^1.5.4`）与 devDependency `@types/qrcode`；通过 `pnpm --dir servers/agent-api add qrcode && pnpm --dir servers/agent-api add -D @types/qrcode` 更新锁文件；不引入原生编译依赖/前端依赖 | 提案 §2.2、§6.1、§6.2；代码事实 F11 |
| `servers/agent-api/src/services/im/im-platform-client.ts` | 修改 | ① `ImQrStartResult` 移除 `qrImageDataUrl`、新增 `pollToken?: string \| null`（平台客户端只返回原始 `qrContent` 与 `pollToken`）；`ImQrPollResult` 新增 `baseUrl?: string \| null` 与 `transient?: boolean`（区分正常 `PENDING` 与瞬态错误，供轮询器选择固定短间隔或有界退避）；内部错误码统一白名单语义（不返回 `IM_PLATFORM_REJECTED` 等未登记码给会话状态）；② `pollQrAuth?` 签名调整为 `(connection, pollToken: string, options?: { signal?: AbortSignal })`；③ `platformFetch` 合并外部 `init.signal` 与 `AbortSignal.timeout(timeoutMs)`（`AbortSignal.any`，无外部 signal 时保持原行为），读取响应体仍走 `safeJson`；不改变其他平台调用行为 | 提案 §3.1、§3.2、§5.1、§5.2；代码事实 F2 |
| `servers/agent-api/src/services/im/im-platform-client-types.ts` | 修改 | 与 `im-platform-client.ts` 的类型定义同步（该文件被 `im-platform-registry.ts` 引用，存在重复声明）：`ImQrStartResult`/`ImQrPollResult`/`ImPlatformClient.pollQrAuth` 与之一致（避免类型漂移） | 提案 §3.1；代码事实 F2 |
| `servers/agent-api/src/services/im/platforms/wechat-platform-client.ts` | 修改 | 按提案 §3.2/§5.3 重写扫码分支：① `startQrAuth`：`GET {baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3`；校验 `response.ok` 且 `ret` 缺失或 `0`；解析 `qrcode`（→`pollToken`）与 `qrcode_img_content`（→`qrContent`），任一缺失/空串返回 `{ ok:false }`；**不产出 `qrImageDataUrl`**；② `pollQrAuth(connection, pollToken, { signal })`：`GET {baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(pollToken)}`，请求头 `iLink-App-ClientVersion: 1`，超时 `Math.max(config.imHttpTimeoutMs, 40_000)` 并透传外部 `signal`；③ 响应校验与归一：`response.ok === false` 时 `408`/`429`/`5xx` → 非终态 `{ status:'PENDING', transient:true }`，其余 `4xx`（400/401/403/404/405 等）→ `FAILED`（`errorCode: 'IM_CONNECTIVITY_TEST_FAILED'` 或由服务层回落白名单默认值）；`response.ok` 且 `ret` 存在且非 `0` → `FAILED`；`ret` 缺失或 `0` 视为成功；空体/不可解析 → `{ status:'PENDING', transient:true }`；`TimeoutError`/`AbortError`/网络错误 → `{ status:'PENDING', transient:true }`（不转 `FAILED`）；状态映射 `confirmed`/`confirm` → `CONFIRMED`（解析 `bot_token`/`ilink_bot_id`/`ilink_user_id`（string/number）/`nickname`/`baseurl`→`baseUrl`，缺失为 `null`），`scaned`/`scanned` → `SCANNED`，`expired`/`expire` → `EXPIRED`，`failed`/`error` → `FAILED`，正常 `wait`/`pending`/其他未知非终态 → `{ status:'PENDING', transient:false }`；④ `getUpdates`/`sendMessage`/`editMessage` 行为与既有超时/游标逻辑不变 | 提案 §2.3、§3.2、§3.3、§5.3；PRD 4.2；代码事实 F2 |
| `servers/agent-api/src/services/im/wechat-qr-renderer.ts` | 新增 | 纯本地二维码渲染模块：导出 `renderWechatQrImageDataUrl(qrContent: string \| null \| undefined): Promise<string \| null>`（或同步 `toBuffer` 封装）：空/纯空白 → `null`；`/^data:image\/[a-zA-Z0-9.+-]+;base64,/` 形态直接透传；其余字符串使用 `qrcode.toDataURL(qrContent, { type:'image/png', errorCorrectionLevel:'M', margin:1, width:320 })` 生成 `data:image/png;base64,...`；异常/编码失败捕获返回 `null`（不抛出泄漏细节）；**不发起任何 HTTP/文件访问** | 提案 §2.3、§5.1、§6.1；PRD 3.3 功能点 1；审核结论 1 |
| `servers/agent-api/src/services/im/wechat-qr-poller.ts` | 新增 | 背景单飞轮询器与租约实现（提案 §5.2/§5.3）：① 常量 `WECHAT_QR_POLL_TIMEOUT_MS = Math.max(config.imHttpTimeoutMs, 40_000)`、`WECHAT_QR_POLL_LEASE_TTL_MS = Math.max(60_000, WECHAT_QR_POLL_TIMEOUT_MS + 20_000)`、**正常 `PENDING`（HTTP 200 `wait` / 长轮询正常超时）固定短间隔 1000ms 并重置错误退避计数**、**瞬态错误（408/429/5xx/网络错误/空体/不可解析）有界退避 500ms → 1000ms → 2000ms → 3000ms（上限 3000ms）**、`SCANNED` 后短延迟 500ms 继续等待确认、确认锁忙重试 300ms、`WECHAT_QR_TERMINAL_TTL_SECONDS=60`；② 租约键 `im:wechat:qr:poll-lease:{qrId}`：`SET token PX ttl NX` 获取，Lua 比较续租（`pexpire`）/释放（`del`），token 随机、进程内 `Map<qrId, { abortController, abortReason, token, connectionId, loopPromise }>` 防本实例重复启动并显式记录中止原因；③ `startPoller(qrId, session)`：已有本地活跃则忽略；尝试获取租约成功后在 `runWithFreshLogContext` + OTel root context + `runWithoutRequestContext` 中异步启动循环（不阻止/不继承请求生命周期）；获得不了租约直接返回；④ 循环每轮：读取最新会话 → 终态/缺失/过期/缺 `pollToken` 处理 → 读取接入（`_id + tenantId + deletedAt:null`；缺失/停用/非 WECHAT → 写 `FAILED + errorCode='Im connection not enabled'`、清展示字段、TTL 60、退出）→ 发请求前续租并校验租约仍为本 token → 调用 `wechatPlatformClient.pollQrAuth(connection, session.pollToken, { signal })` → 写回前再次读取最新会话并校验租约归属/未终态；⑤ 状态推进：`PENDING` 保持当前状态（不降级 `SCANNED`），若 `polled.transient !== true`（正常 `wait`/平台 `pending`）则重置瞬态退避计数并按固定 1000ms 间隔继续，若 `polled.transient === true`（408/429/5xx/网络错误/长轮询超时/空体/不可解析）则不写终态/不清展示字段并按 500→1000→2000→3000ms 有界退避继续；`SCANNED` 重置退避计数、写 `SCANNED` 保留展示字段并按 500ms 短延迟继续；`EXPIRED` 写 `EXPIRED + IM_QR_AUTH_EXPIRED`、清展示字段、TTL 60、退出；`FAILED` 写 `FAILED + (errorCode 白名单值 \|\| IM_CONNECTIVITY_TEST_FAILED)`、清展示字段、TTL 60、退出；`CONFIRMED` 缺 `botToken`/`externalUserId` → `FAILED + IM_CONNECTIVITY_TEST_FAILED`；否则获取确认锁 `im:wechat:qr:lock:{qrId}`（`SET NX EX 30`，Lua 比较释放；锁被占则短延迟重读会话重试，已终态则退出）；锁内重新校验会话并写凭据：`JSON.stringify` 包含 `bot_token`、`ilink_bot_id`（可空），**仅当 `baseUrl` 为 trim 后非空字符串时加入 `base_url` 字段（缺省省略，不写 `null`）**，经 `encrypt` 加密后调 `imUserBindingService.upsertActiveBinding({ userId, tenantId, appConnectionId, platform:'WECHAT', externalUserId, displayName, bindMethod:'QR', wechatCredentialEncrypted, wechatCredentialUpdatedAt:new Date(), resetWechatCursor:false })`；成功写 `CONFIRMED`、清展示字段（`qrContent`/`qrImageDataUrl`，不保留 `pollToken`）、TTL 60，再 best-effort 调用 `startImWechatRuntime(binding.id)`（catch 记 warn，不阻断 CONFIRMED）；冲突（err message === `IM_BINDING_CONFLICT`）写 `FAILED + errorCode=IM_BINDING_CONFLICT`（不抛错）并退出；其他确认异常写 `FAILED + IM_CONNECTIVITY_TEST_FAILED` 并记 warn；⑥ 非终态写回 TTL = `max(1, ceil((expiresAt - now)/1000))`（不重置 300s）；终态写 60s；⑦ 未捕获异常记 error 并尽力把非终态会话收敛 `FAILED + IM_CONNECTIVITY_TEST_FAILED`（不清覆盖已终态）后退出；⑧ 关闭/中止：`AbortSignal` 由本地 poller 持有并在注册表显式区分为 `abortReason: 'shutdown' \| 'connection-disabled' \| 'terminal'`：`stopAllPollers()` 以 `'shutdown'` 中止在途请求/退避、释放租约且**不写终态**；`stopPollersForConnection(connectionId)` 以 `'connection-disabled'` 中止在途请求/退避后**立即复核接入（DB `_id + tenantId + deletedAt:null` 且 `enabled`）并将非终态会话收敛为 `FAILED + errorCode='Im connection not enabled'`、清展示字段、TTL 60 后再释放租约**（不单靠 `signal.aborted` 静默退出，避免停用未落终态）；`stopPoller(qrId)` 以 `'terminal'` 用于会话终态/过期清理；退出时清理本地 map/定时器/AbortController；⑨ 日志统一 `logger.child({ component:'im-binding' })`，字段仅 `qrId`/`userId`/`tenantId`/`connectionId`/`status`/`errorCode`/`durationMs`/`err`（错误对象进 `err` 字段），**禁止打印 `pollToken`/`bot_token`/`base_url` 原文/请求头/响应体**；高频轮询细节 `debug`，终态/失败/冲突/停用 `info`/`warn` | 提案 §2.1、§4.2、§5.2、§5.3、§8.3；PRD 3.2/3.6/4.2；领域模型 F0-常驻Bot 01 §个人微信扫码授权会话；审核结论 4 |
| `servers/agent-api/src/services/im/wechat-qr-auth-service.ts` | 修改 | 重构为「会话创建/读取/投影 + 懒启动轮询委托」：① `StoredQrSession` 增加内部 `pollToken: string`；`WechatQrAuthPayload` 形状不变；`toPayload` 仅 `status==='PENDING'` 返回 `qrContent`/`qrImageDataUrl`，`SCANNED` 与终态返回 `null`，永不返回 `pollToken`；② `start`：接入校验保持（`_id + tenantId + deletedAt:null`、`platform==='WECHAT'`、`enabled`；错误沿用 `Im connection not found`/`IM_NOT_SUPPORTED`/`Im connection not enabled`）；调用 `client.startQrAuth`；要求 `ok`、`qrContent`、`pollToken` 齐全，否则抛 `IM_QR_AUTH_NOT_FOUND`；调用 `renderWechatQrImageDataUrl(qrContent)`，空/失败记内部原因 `IM_QR_AUTH_GENERATE_FAILED`（不打印内容）并抛 `IM_QR_AUTH_NOT_FOUND`，**不创建会话**；成功写 `im:wechat:qr:{qrId}`（300s）含 `pollToken`、`qrContent`、`qrImageDataUrl`、`status:'PENDING'`、`expiresAt`、`errorCode:null`；异步启动轮询器（不 await 轮询）后返回初始 payload；③ `getSession`：只读 Redis（缺失或 `userId`/`tenantId` 不匹配统一 `IM_QR_AUTH_NOT_FOUND`）；终态（`CONFIRMED`/`EXPIRED`/`FAILED`）直接返回投影；`expiresAt <= now` → 写 `EXPIRED + IM_QR_AUTH_EXPIRED`、清展示字段、TTL 60、停止/释放该 qrId poller 并返回；旧格式缺少 `pollToken` → 同上收敛 `EXPIRED + IM_QR_AUTH_EXPIRED` 不抛异常；否则调用 `wechatQrPoller.ensureStarted(qrId, session)`（获取租约并异步启动，立即返回当前缓存状态，**不等待上游长轮询**）；④ 提供生命周期方法 `stopAllPollers()`、`stopPollersForConnection(connectionId)`、`stopPoller(qrId)`、测试用 `resetForTests()`；⑤ 构造函数支持测试注入（redisFactory、时钟/退避/poller/渲染器依赖可选），默认行为与单例 `wechatQrAuthService` 不变；不再在 `getSession` 中同步调用 `pollQrAuth`/执行 upsert/抛冲突 | 提案 §2.3、§3.1、§3.3、§4.2、§4.3、§5.1、§5.2；PRD 3.2/3.6；代码事实 F3/F4/F5 |
| `servers/agent-api/src/services/im/im-errors.ts` | 修改 | `IM_INTERNAL_REASONS` 新增内部日志原因 `IM_QR_AUTH_GENERATE_FAILED`（仅服务端日志/内部映射，不新增 GraphQL 白名单错误码）；`IM_ERRORS`/`IM_ERROR_WHITELIST`/`toImGraphQLError` 不变 | 提案 §3.3；审核结论 1 |
| `servers/agent-api/src/services/im/im-bootstrap.ts` | 修改 | `stopImRuntime()` 中同时调用 `wechatQrAuthService.stopAllPollers()`（best-effort，不阻塞/不抛错）；新增导出 `stopImWechatQrPollers(connectionId)` 委托 `wechatQrAuthService.stopPollersForConnection`；`startImRuntime`/`stopImWechatConnectionRuntime`/`startImWechatRuntime` 既有行为不变 | 提案 §5.2 生命周期；代码事实 F7 |
| `servers/agent-api/src/services/im/im-app-connection-service.ts` | 修改 | `notifyGatewayChange` 在 `platform==='WECHAT'` 且 `!enabled \|\| deleted` 时额外 best-effort 调用（经已动态导入的 `im-bootstrap`）`stopImWechatQrPollers(connectionId)`，中止该接入活跃扫码轮询并使其落 `FAILED + Im connection not enabled`；成功/其他平台路径不新增行为；不修改接入 CRUD/凭据/健康逻辑 | 提案 §3.4、§5.2、§5.3；代码事实 F7 |
| `packages/observability/src/log-context.ts`、`scripts/sync-observability.mjs` 生成的 5 份 `servers/*/src/observability/log-context.ts` 与 `packages/agent-controller/src/observability/log-context.ts` | 修改（单源 + 脚本同步） | 在单源新增 `runWithFreshLogContext<T>(ctx: LogContext, fn: () => T): T`（内部 `storage.run({ ...ctx }, fn)`，与 `runWithLogContext` 的合并语义不同：**替换**当前 store，使异步后续不继承请求 `requestId`/`trace_id` 等上下文）；不修改既有 `runWithLogContext`/`readContext`/字段字典/脱敏名单；运行 `node scripts/sync-observability.mjs` 同步副本并提交；`vendor-consistency` 测试保持通过；禁止手改 vendored 副本 | 提案 §5.2 请求上下文隔离；代码事实 F8；common-rules vendor 修改流程 |
| `servers/agent-api/src/services/workspace-context.ts` | 修改 | 新增 `runWithoutRequestContext<T>(fn: () => T): T`（通过 `requestAuthStorage.exit` 与 `storage.exit` 嵌套执行，使后台轮询异步链不继承请求工作区/认证上下文）；不改变既有 `runWithRequestAuth`/`enterWithWorkspace`/`runWithWorkspace`/`getWorkspaceContext` 行为；后台循环不使用请求级工作区上下文，显式按会话 `userId`/`tenantId`/`appConnectionId` 操作 | 提案 §5.2 请求上下文隔离、§3.4 后台轮询器隔离；代码事实 F8 |
| `servers/agent-api/src/graphql/resolvers/im.ts` | 零改动（审计） | `startWechatQrAuth`/`wechatQrAuthSession` 继续经 `run(context, ...)` 鉴权并调用服务；`toImGraphQLError` 已透传白名单错误；冲突/停用/过期改由 payload 返回不改变 resolver；不新增字段/错误映射 | 提案 §3.1、§3.3、§3.4；代码事实 F3 |
| `servers/agent-api/src/models/im-user-binding.ts`、`src/models/im-app-connection.ts` | 零改动（审计） | `wechatCredentialEncrypted` 为 Mixed 加密对象 schema，`base_url` 写在加密明文 JSON 内无需 schema/索引变更；`ImAppConnection.credentialsEncrypted` 对 WECHAT 仍恒为空 | 提案 §4.1；领域模型 01-聚合与实体 §ImUserBinding |
| `servers/agent-api/src/config/index.ts`、`src/migrations/**` | 零改动（审计） | 不新增环境变量/开关/索引/迁移；沿用既有 `imHttpTimeoutMs`（默认 10000，`pollQrAuth` 内部取 `max(...,40_000)`）、`imWechatApiBaseUrl`、`imWechatMaxActivePollers`（仅约束 `getupdates` 成员长轮询，不约束扫码短会话轮询） | 提案 §6.2、§5.3；代码事实 F10 |
| `servers/agent-api/src/services/im/platforms/wechat-platform-client.test.ts` | 修改 | 重写/扩充协议单测：`get_bot_qrcode` GET+query `bot_type=3`、省略 ret/非零 ret/非 ok/缺字段、返回 `{ qrContent, pollToken }` 且无 `qrImageDataUrl`；`get_qrcode_status` GET+`qrcode=<encodeURIComponent>`+`iLink-App-ClientVersion: 1`、超时 `AbortSignal.timeout(40000)`（`imHttpTimeoutMs` 低于 40s 时）、外部 signal 中止透传、`408/429/5xx`/TimeoutError/AbortError/网络错误/空体/不可解析→`{PENDING, transient:true}`、正常 `wait/pending`→`{PENDING, transient:false}`、`400/401/403/404/405`/非零 ret→`FAILED`、缺失 ret 成功、状态归一含 `scaned/scanned/expired/expire/failed/error/confirmed`、`confirmed` 解析 `baseurl`→`baseUrl`；`getUpdates` 既有超时 35s 断言不回归 | 提案 §3.2、§5.3、§9；代码事实 F2 |
| `servers/agent-api/src/services/im/wechat-qr-renderer.test.ts` | 新增 | URL 字符串生成 `data:image/png;base64,` 且解码为 PNG、`data:image/*` 透传、空/纯空白→null、编码器抛错/异常→null（mock `qrcode`）、不调用网络（断言 fetch 未被调用） | 提案 §5.1、§9；代码事实 F11 |
| `servers/agent-api/src/services/im/wechat-qr-auth-service.test.ts` | 修改（重构） | 覆盖 start 创建/渲染失败抛 `IM_QR_AUTH_NOT_FOUND` 且不写会话、`pollToken` 仅存 Redis 不投影、PENDING 返回展示字段/SCANNED 与终态返回 `null`、所有权与跨租户 `IM_QR_AUTH_NOT_FOUND`、只读缓存不在读路径调用平台、非终态懒启动 poller、过期/旧格式无 `pollToken` 收敛 `EXPIRED + IM_QR_AUTH_EXPIRED`、终态不重启 poller、生命周期停止委托 | 提案 §3.3、§4.3、§5.1、§5.2、§9；代码事实 F3/F5 |
| `servers/agent-api/src/services/im/wechat-qr-poller.test.ts` | 新增 | 覆盖：租约 TTL 公式与默认 60s、Lua 续租/释放 token 安全、租约被他人持有不启动单飞、多实例/并发读仅一个上游请求、PENDING 不降级不终态且正常 PENDING 固定 1000ms 间隔（重置错误退避计数）/瞬态错误 500→1000→2000→3000ms 有界退避、SCANNED 保留展示字段、EXPIRED/FAILED/字段不完整/冲突/接入停用/删除的状态与 `errorCode`、`CONFIRMED` 只 upsert/启动一次（含确认锁被占重试/并发保护）、`base_url` 仅在非空字符串写入且整体加密、非终态按 `expiresAt-now` 剩余 TTL 写回、终态 TTL 60 且清空展示字段/pollToken、终态不可覆盖、ALS 脱离（请求 `requestId`/workspace 不进入轮询日志上下文）、`stopAllPollers`（reason `'shutdown'`）中止在途请求/退避不写终态且释放租约、`stopPollersForConnection`（reason `'connection-disabled'`）立即复核接入并落 `FAILED+Im connection not enabled` 后再释放租约、未捕获异常收敛 FAILED、日志不含 `pollToken`/`bot_token`/`base_url` | 提案 §4.2、§5.2、§5.3、§8.3、§9；审核结论 2/4 |
| `servers/agent-api/src/services/im/im-app-connection-service.test.ts` | 修改 | 断言 WECHAT 停用/删除调用 `stopImWechatQrPollers`（或等效 mock `im-bootstrap` 导出），启用/其他平台不乱调；既有接入 CRUD/凭据/健康断言保持 | 提案 §5.2；代码事实 F7 |
| `servers/agent-api/src/services/im/im-errors.test.ts`（如无则并入现有测试） | 修改/新增 | 断言 `IM_QR_AUTH_GENERATE_FAILED` 仅内部原因、不在 GraphQL 白名单输出；既有错误归一断言不回归 | 提案 §3.3；代码事实 F6 |

#### 3.2.2 admin-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api/**` | 零改动 | 不参与成员级个人微信扫码授权/凭据管理，无管理员成员凭据接口；无 GraphQL/REST/模型/迁移/配置变更。既有 `build`/单测回归确认 |

#### 3.2.3 controller-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/controller-api/**` | 零改动 | 控制器网关不感知 `WechatQrAuthService` 与二维码流程；无协议/路由/集合/环境变量变更。既有 `build`/单测回归确认 |

#### 3.2.4 cloud-controller（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/cloud-controller/**` | 零改动 | 仅负责云容器生命周期/工作负载，不涉及个人微信扫码；无镜像/协议/路由/环境变量变更。既有测试回归确认 |

#### 3.2.5 agent-controller / agent-gear（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `packages/agent-controller/**` | 零改动 | CLI 不参与 IM 扫码授权；仅 5 份 vendored observability 副本中 `log-context.ts` 随单源同步（行为向后兼容、无 CLI 逻辑变更），需提交同步副本并跑既有测试 |

#### 3.2.6 frontend 构建与契约（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `apps/agent-web/src/graphql/im.ts`、`src/graphql/types.ts`、`src/graphql/generated/**` | 零改动（审计） | `GET_WECHAT_QR_AUTH_SESSION`/`START_WECHAT_QR_AUTH` 选择集与类型已包含 `qrContent`/`qrImageDataUrl`/`errorCode`；契约形状不变，仅确认 codegen check 零差异 |
| `apps/agent-web/src/lib/im-labels.ts` | 零改动（审计） | 扫码状态中文标签与 tone 已有 `PENDING/SCANNED/CONFIRMED/EXPIRED/FAILED`；本次不改状态词表 |
| `apps/agent-web/src/components/settings/ImIntegrationSection.tsx` 等调用方 | 零改动（审计） | 调用方已传 `onBound` 刷新本人绑定列表、打开弹窗与关闭清理；弹窗内部状态/错误/图片展示修复不改变 `ImWechatQrDialogProps` 契约 |

### 3.3 frontend

#### 3.3.1 agent-web（唯一前端业务改动应用）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/im-errors.ts` | 修改 | 新增扫码场景专用纯函数（不改 `ERROR_MESSAGES` 全局映射、不改 `imErrorMessage`/`imConnectivityErrorMessage`/`imChannelTestErrorMessage` 既有语义）：① `wechatQrStartErrorMessage(error: unknown, fallback = '生成授权二维码失败，请稍后重试'): string`：`extractImErrorRaw(error)` 含 `IM_QR_AUTH_NOT_FOUND` 时返回 fallback（扫码专用「生成授权二维码失败，请稍后重试」），否则 `imErrorMessage(error, fallback)`（`Im connection not enabled` 等仍走全局映射）；② `wechatQrFailureMessage(errorCode: string \| null \| undefined, fallback = '授权失败，请重新生成二维码'): string`：`errorCode === 'IM_CONNECTIVITY_TEST_FAILED'` 时返回「授权失败，请重新生成二维码」，其余走 `imErrorMessage(errorCode, fallback)`（`Im connection not enabled`→「IM 接入未启用」、`IM_BINDING_CONFLICT`→「该 IM 账号已绑定其他用户」、`IM_QR_AUTH_EXPIRED`→「二维码已过期，请重新生成」）；导出供弹窗与单测使用 | 提案 §5.1、§3.3；审核结论 3；代码事实 F6 |
| `apps/agent-web/src/components/settings/ImWechatQrDialog.tsx` | 修改 | ① 状态错误文案：`FAILED` 使用 `wechatQrFailureMessage(session?.errorCode, '授权失败，请重新生成二维码')`；`EXPIRED` 保持「二维码已过期，请重新生成」；`start` catch 使用 `wechatQrStartErrorMessage(error)`；查询阶段 `IM_QR_AUTH_NOT_FOUND`/`IM_QR_AUTH_EXPIRED` 终态提示逻辑保持 `imErrorMessage` 既有映射（「扫码授权会话不存在或无权访问」/「二维码已过期，请重新生成」）；② 二维码图片加载失败降级：新增按 qrId 记录的图片失败状态 `qrImageFailed`（切换/重新生成新 `qrId` 时重置），`<img onError={() => ...}>` 失败或非终态缺少 `qrImageDataUrl` 时不渲染 `<img>`（不出现裂图），展示提示「二维码加载失败，请重新生成」（`data-testid="im-wechat-qr-image-error"`）；底部「重新生成」按钮渲染条件扩展为 `failed \|\| startError \|\| qrImageFailed`，保持单一 `data-testid="im-wechat-qr-regenerate"`（避免缺按钮或重复 testid）；③ 二维码展示区：仅当非终态（`PENDING`/`SCANNED`）渲染二维码卡片并沿用初始二维码；进入终态 `CONFIRMED`/`EXPIRED`/`FAILED` 隐藏并清空展示字段（`session` 合并时仅在非终态回退初始 `qrContent`/`qrImageDataUrl`，终态置 `null`）；`SCANNED` 不卸载 `<img>`/内容节点；④ 重新生成：点击后清空旧状态/旧错误/图片失败标记并重新 `startWechatQrAuth`；旧 `qrId` 轮询响应继续按 `qrId` 过滤不覆盖新会话；`CONFIRMED` 仅触发一次 `onBound` 并停止轮询；⑤ 文案/布局遵循 `ui-ux-standards.md`（≥12px、断行 `break-all`、无横向溢出、暗色主题语义 token），不覆盖全局错误映射 | 提案 §2.3、§5.1、§8.4；PRD 功能点 1/2/3、3.6；审核结论 1/3；代码事实 F5 |
| `apps/agent-web/src/components/settings/__tests__/ImWechatQrDialog.test.tsx` | 修改 | ① 同步更新两处 `start` 阶段 `IM_QR_AUTH_NOT_FOUND` 断言（L265-268 与 L434-436）为「生成授权二维码失败，请稍后重试」；不得误改查询/轮询阶段 `IM_QR_AUTH_NOT_FOUND`→「扫码授权会话不存在或无权访问」断言；② 新增断言：`status=FAILED` 且 `errorCode='IM_CONNECTIVITY_TEST_FAILED'` 展示「授权失败，请重新生成二维码」；`errorCode='Im connection not enabled'` 展示「IM 接入未启用」；`errorCode='IM_BINDING_CONFLICT'` 展示「该 IM 账号已绑定其他用户」；③ 新增图片加载失败：触发 `fireEvent.error(image)` 后不显示 `im-wechat-qr-image`，显示 `im-wechat-qr-image-error` 与重新生成按钮，点击重新生成后恢复新图并清除失败态；④ 新增终态隐藏：`CONFIRMED`/`EXPIRED`/`FAILED` 不渲染二维码卡片/图片/内容文本且即使轮询响应不带二维码字段也不回填；`SCANNED` 保持初始图片节点引用不卸载；⑤ 既有重生成防旧响应、轮询普通网络错误不误判、关闭后 start 返回不写入等断言保持 | 提案 §5.1、§9；审核结论 1；PRD 功能点 1/2/3 |
| `apps/agent-web/src/lib/__tests__/im-errors.test.ts` | 修改 | 保留既有全局映射用例不变（特别断言 `imErrorMessage('IM_CONNECTIVITY_TEST_FAILED') === '连通性测试失败，请检查接入配置'`、`imErrorMessage('IM_QR_AUTH_NOT_FOUND') === '扫码授权会话不存在或无权访问'`）；新增 `wechatQrStartErrorMessage`/`wechatQrFailureMessage` 用例覆盖 `IM_QR_AUTH_NOT_FOUND`（start 专用）、`IM_CONNECTIVITY_TEST_FAILED`（扫码专用）、`Im connection not enabled`、`IM_BINDING_CONFLICT`、`IM_QR_AUTH_EXPIRED`、未知错误兜底与 Apollo graphQLErrors 形态 | 提案 §3.3、§5.1；审核结论 3 |
| `apps/agent-web/src/components/settings/__tests__/ImIntegration.browser.test.tsx` | 修改 | 既有「SCANNED→CONFIRMED 不卸载弹窗与二维码（暗色窄视口无溢出）」用例补充：`CONFIRMED` 后二维码图片/内容区隐藏且弹窗无横向溢出；新增图片加载失败降级（`error` 事件）在窄视口暗色下显示提示与重新生成按钮且无横向溢出；长 `qrContent`/长接入名换行仍无横向溢出；不引入真实后端 | 提案 §5.1、§8.4、§9；frontend-testing-architecture L2；ui-ux-standards |
| `apps/agent-web/**` 其他文件（`ImIntegrationSection.tsx`、`im.ts`、`types.ts`、`generated/**`、`im-labels.ts`、设置页父组件） | 零改动（审计） | 契约形状/状态标签/父组件回调均无需变化；`ImWechatQrDialog` props 不变；运行既有全部测试与 `graphql:check` 确认零漂移 | 提案 §5.1、§8.4；代码事实 F5 |

#### 3.3.2 admin-web（零改动审计）

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/admin-web/**` | 零改动 | 不消费个人微信扫码授权/成员凭据；无相关页面、查询或 codegen；既有 `build`/`lint`/`test` 回归确认 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270102-feat-im-wechat-qr-binding.md`、`docs/engineering/plan/20270102-feat-im-wechat-qr-binding-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec；随本分支/主 PR 提交 |
| `servers/agent-api/package.json`、`servers/agent-api/pnpm-lock.yaml` | 修改 | 新增 `qrcode`（运行时）与 `@types/qrcode`（开发）依赖并锁定版本（MIT 许可，无原生编译）；由 `pnpm --dir servers/agent-api add/...` 生成锁文件变更；不修改其他包 `package.json` |
| `packages/observability/src/log-context.ts` + `scripts/sync-observability.mjs` 同步的 5 份 `*/src/observability/log-context.ts` | 修改（单源 + 脚本） | 新增 `runWithFreshLogContext`（仅替换当前 store 的 fresh-context 执行），运行 `node scripts/sync-observability.mjs` 同步 5 个运行时并提交；不修改 `contracts/observability.md` 字段字典/脱敏路径/指标/env；`node scripts/sync-observability.mjs --check` 与 `tests/api/src/observability/vendor-consistency.test.ts` 必须通过 |
| `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`01-聚合与实体.md` | 零改动（审计已同步） | 上游提交 `2ad368ae`/`1d360bf4` 已同步个人微信扫码会话 `pollToken`/展示字段、后台单飞租约、非终态剩余 TTL、终态清空展示字段、`base_url`、`Im connection not enabled` 等口径；本计划不新增领域事实。实现期间若代码事实与领域模型不一致（以代码为准）则同分支回写修正并在 PR 描述列出受影响领域模型文档 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**`、`servers/*/package.json`（除 `agent-api`）、`apps/*/package.json` | 零改动 | 无新服务/端口/Volume/镜像参数/前端依赖/环境变量；无 `aspire publish` 必需变更；`agent-api` 新依赖随既有 Node 构建流程安装 |
| `contracts/observability.md`、`contracts/im-webhook.md`、`contracts/**`（除 §3.1） | 零改动（审计） | 不新增日志字段/通知事件/错误码/Redis key 契约文件条目（领域模型已记录 Redis 键）；沿用既有 pino 字段字典与脱敏规则，禁止在 `src` 使用 `console.*` |
| `servers/*/src/migrations/**`、`scripts/**`（除 `sync-observability.mjs` 生成流程不手改） | 零改动 | 无 DB schema/索引/迁移；不新增生成脚本或构建脚本 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270102-feat-im-wechat-qr-binding-api-spec.md` | 新增 | 独立 API 集成测试 spec：范围/环境/数据准备/`API-WQR1~8` 用例与断言/失败判定与执行纪律/覆盖映射；覆盖真实 iLink 协议形态、二维码渲染、后台单飞缓存读取、确认与 `base_url` 加密持久化、冲突/字段不完整、转瞬态与显式拒绝、过期/旧格式/剩余 TTL/终态 TTL、单飞租约恢复/确认一次、接入停用与隔离、契约/凭据零回显 |
| `tests/api/src/agent-api/wechat-qr-binding-support.ts` | 新增 | 本套件薄 helper/夹具，复用 `tests/api/src/agent-api/bot-im-integration-support.ts`（`startImPlatformMockServer`/`createWechatConnection`/`gql`/`waitFor`/`oid`/`getRedis`/`getDb`/`cleanupImFixtures`/`waitForImBinding` 等）与 `workflow-resource-scope-support.ts`：新增 `setWechatQrStatusHandler`、`waitForWechatQrStatus`、`startWechatQrSession`、`readQrSessionRedis`/`readQrTtlMs`、`decryptWechatCredentialForTest`（AES-256-GCM 解密验证加密明文 JSON）、`setQrSessionRedisForTest`（仅过期/旧格式/锁占用等白名单夹具）、`qrRequestRecords`、记录 `qrIds` 清理；不新增第二套平台协议 mock |
| `tests/api/src/agent-api/wechat-qr-binding.test.ts` | 新增 | 按独立 API spec 落地 `API-WQR1~8`；缺少必需 env 时按既有 `assertImEnv`/`it.skipIf` 显式标注；每用例独立用户/团队租户/接入/Redis 键并 `finally` 清理；与既有 `bot-im-integration.test.ts` 串行 |
| `tests/api/src/agent-api/bot-im-integration-support.ts` | 修改 | ① iLink mock 默认响应升级为真实形态：`get_bot_qrcode` 返回 `{ ret:0, qrcode:'wechat-qr-poll-token', qrcode_img_content:'https://liteapp.weixin.qq.com/q/test?token=qr' }`（URL 字符串而非 data URL）；`get_qrcode_status` 默认校验 `GET`+`qrcode` query+`iLink-App-ClientVersion:1`（不符合返回 405/记录供断言），并允许用 `setHandler('/wechat/ilink/bot/get_qrcode_status', ...)` 注入任意状态/状态码/延迟；② `ImCleanupTracker` 增加 `qrIds: string[]`，`cleanupImFixtures` 清理 `im:wechat:qr:{qrId}`、`im:wechat:qr:poll-lease:{qrId}`、`im:wechat:qr:lock:{qrId}`（仅记录的本用例 qrId）；③ 保持既有其他平台 mock 行为不变 |
| `tests/api/src/agent-api/bot-im-integration.test.ts` | 修改 | 随后台异步轮询语义同步 `API-IM4/9/19`：`startWechatQrAuth` 后通过有界 `waitFor` 轮询 `wechatQrAuthSession` 等待 `SCANNED`（用可控 handler 阶段切换避免竞态）与 `CONFIRMED`；冲突场景断言 `wechatQrAuthSession` 返回 `status='FAILED', errorCode='IM_BINDING_CONFLICT'`（不再抛 GraphQL 错误），并保持同用户/同 `ilink_user_id` 冲突且仅 1 条 ACTIVE 绑定的既有语义断言不弱化；mock 请求断言/清理补充 `qrIds`；不删除既有覆盖 |
| `servers/agent-api/src/services/im/*.test.ts`、`platforms/wechat-platform-client.test.ts` | 新增/修改 | 见 §3.2.1：协议、渲染、会话服务、轮询器/租约/ALS/Abort、生命周期、内部原因；运行全量单测含 `no-console` 守卫、`schemas/im-integration.test.ts`、observability 相关测试 |
| `apps/agent-web` 测试 | 修改/新增 | 见 §3.3.1：`ImWechatQrDialog.test.tsx`、`im-errors.test.ts`、`ImIntegration.browser.test.tsx`；执行 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；既有 `ImIntegrationSection.test.tsx`/`im-labels.test.ts`/`graphql/__tests__/im.test.ts`/`ui-ux-standards.test.ts` 回归 |
| `tests/api/src/observability/vendor-consistency.test.ts` | 运行（既有） | 确认单源与 5 份 vendored 副本（含新 `log-context.ts`）一致性；`node scripts/sync-observability.mjs --check` 通过 |
| `tests/api`/`tests/e2e` 既有回归 | 运行（串行） | `bot-im-integration.test.ts`、`observability/*`（`http-crosscut`/`invariant-scan`/`publish-envelope`/`vendor-consistency`）、`notice`/通知相关 IM 回归、`multi-tenant`/schema 索引不变量（如包含 IM）等；`tests/e2e/src/im-integration.spec.ts` 回归（不新增 E2E，见裁决 C9）；**`tests/api` 与 `tests/e2e` 禁止并行跑在同一套服务上** |

### 3.6 命令参考

```bash
# 依赖（仅 agent-api 新增 qrcode/@types/qrcode，更新锁文件）
pnpm --dir servers/agent-api add qrcode
pnpm --dir servers/agent-api add -D @types/qrcode

# 可观测性单源同步与一致性校验（修改 log-context.ts 后必须执行）
node scripts/sync-observability.mjs
node scripts/sync-observability.mjs --check

# 后端单测与构建（含 no-console 守卫、schema 双写与 observability；agent-api 无 lint 脚本）
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build

# 后端快速循环（重点单测）
pnpm --dir servers/agent-api test \
  src/services/im/platforms/wechat-platform-client.test.ts \
  src/services/im/wechat-qr-renderer.test.ts \
  src/services/im/wechat-qr-auth-service.test.ts \
  src/services/im/wechat-qr-poller.test.ts \
  src/services/im/im-app-connection-service.test.ts \
  src/graphql/schemas/im-integration.test.ts

# 前端契约检查、构建、lint、unit/browser 测试
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# admin-web 零改动回归
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run lint
pnpm --dir apps/admin-web test

# API 集成测试（仅 Aspire 编排；禁止 docker 命令；启动前注入本地 fake 平台基址，tests/api 与 tests/e2e 禁止并行）
IM_SLACK_API_BASE_URL=http://127.0.0.1:<mock>/slack \
IM_FEISHU_API_BASE_URL=http://127.0.0.1:<mock>/feishu \
IM_QQ_API_BASE_URL=http://127.0.0.1:<mock>/qq \
IM_WECHAT_API_BASE_URL=http://127.0.0.1:<mock>/wechat \
IM_WECOM_API_BASE_URL=http://127.0.0.1:<mock>/wecom \
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
CREDENTIAL_ENCRYPTION_KEY=<credential-encryption-key> \
IM_SLACK_API_BASE_URL=http://127.0.0.1:<mock>/slack \
IM_FEISHU_API_BASE_URL=http://127.0.0.1:<mock>/feishu \
IM_QQ_API_BASE_URL=http://127.0.0.1:<mock>/qq \
IM_WECHAT_API_BASE_URL=http://127.0.0.1:<mock>/wechat \
IM_WECOM_API_BASE_URL=http://127.0.0.1:<mock>/wecom \
pnpm --dir tests/api test src/agent-api/wechat-qr-binding.test.ts src/agent-api/bot-im-integration.test.ts

# 既有 API 全量回归（串行）
pnpm --dir tests/api test

# 既有 E2E 回归（与 API 串行）
pnpm --dir tests/e2e run test:isolated
```
## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

1. **契约注释切片（RED → GREEN）**：先在 `servers/agent-api/src/graphql/schemas/im-integration.test.ts` 确认现有 `print()` 逐字比对与错误白名单测试覆盖（`#` 注释不进入 AST；如新增断言仅校验 `#` 注释关键字/带引号 Description 保持不变），同步修改 `contracts/im-integration.graphql` 与 `schemas/im-integration.ts` 的 `#` SDL 注释（**不修改带双引号 GraphQL Description**），运行 schema 测试与 `pnpm --dir apps/agent-web run graphql:check` 转 GREEN（`generated/schema.ts` 零差异、无需 codegen）；不得改类型/字段/错误白名单。
2. **协议与渲染切片（RED → GREEN）**：
   - 先写 `wechat-platform-client.test.ts` 新用例：mock `fetch` 断言 `get_qrcode_status` 为 `GET` + `?qrcode=`（字符编码）+ `iLink-App-ClientVersion: 1`，超时为 `AbortSignal.timeout(40000)`（低 `imHttpTimeoutMs` 配置）、外部 signal 生效；返回 404/405/400/401/403 或 `ret:1` → `FAILED`；返回 408/429/500/503/空体/TimeoutError/AbortError → `PENDING`；`startQrAuth` 返回 `pollToken`/`qrContent` 且无 `qrImageDataUrl`、省略 `ret` 成功。旧实现下这些断言全红。
   - 先写 `wechat-qr-renderer.test.ts`：URL 内容生成 PNG data URL、`data:image/*` 透传、空内容/编码失败返回 `null`、不调用 `fetch`（旧实现无此模块 → 红）；实现 `platformFetch` 信号合并、类型更新、`wechat-platform-client` 与 `wechat-qr-renderer` 转 GREEN。
3. **会话服务与后台轮询切片（RED → GREEN → 重构）**：
   - 先重写 `wechat-qr-auth-service.test.ts`：断言 `start` 调渲染模块、渲染失败抛 `IM_QR_AUTH_NOT_FOUND` 且不写 Redis、`pollToken` 存 Redis 但 payload 不含、`PENDING` 返回图片/内容而 `SCANNED`/终态为 `null`、所有权/跨租户错误、`getSession` 不在读路径直接 `pollQrAuth`、非终态懒启动 poller、过期/缺 `pollToken` 旧会话收敛 `EXPIRED + IM_QR_AUTH_EXPIRED`。旧实现下多数断言红。
   - 先写 `wechat-qr-poller.test.ts`：租约 TTL 公式与默认 60s、Lua 续租/释放 token 比较、并发 `ensureStarted` 仅一个上游请求、`PENDING` 保持不降级且正常 `PENDING` 固定 1000ms 间隔/瞬态错误有界退避（500→1000→2000→3000ms）、`SCANNED` 保留展示字段、`EXPIRED`/`FAILED`/`CONFIRMED` 分支、确认缺字段/冲突/接入停用的 `errorCode`、确认只 upsert/start runtime 一次（含确认锁占用重试）、`base_url` 非空才写入且内容整体加密、剩余 TTL 写回与终态 60s、终态清空展示字段/pollToken、ALS 脱离、`stopAllPollers` 不写终态、`stopPollersForConnection` 落 `Im connection not enabled`、未捕获异常收敛 FAILED、日志不泄露 token/凭据；实现 `wechat-qr-poller.ts` 与 `wechat-qr-auth-service.ts` 转 GREEN，再做小函数抽取（租约操作、会话读取/写回、凭据 JSON 构造、退避等待）重构并保持全绿。
   - 在 `packages/observability/src/log-context.ts` 加 fresh helper（先在本包/使用方单测断言 `readContext()` 无请求 `requestId` 且新 ctx 生效为 RED），跑 `node scripts/sync-observability.mjs` 同步，`vendor-consistency` 通过。
4. **生命周期切片（RED → GREEN）**：在 `im-app-connection-service.test.ts` 先断言 WECHAT 停用/删除触发 `stopImWechatQrPollers`；实现 `im-bootstrap.ts` 与 `im-app-connection-service.ts` 接线；验证 `stopImRuntime` 调用 `stopAllPollers`（可用追加单测/既有网关测试回归）。
5. **前端纯函数与组件切片（RED → GREEN）**：
   - `src/lib/__tests__/im-errors.test.ts` 先断言 `wechatQrStartErrorMessage`/`wechatQrFailureMessage` 新规则且全局映射不变；
   - `ImWechatQrDialog.test.tsx` 先更新两处 `start` 阶段断言并新增 `IM_CONNECTIVITY_TEST_FAILED`、`Im connection not enabled`、`IM_BINDING_CONFLICT`、图片 `error` 降级、终态隐藏/清空、SCANNED 不卸载断言；再实现 `im-errors.ts` helpers 与 `ImWechatQrDialog.tsx` 转 GREEN；
   - `ImIntegration.browser.test.tsx` 补充真实浏览器窄视口/暗色溢出与图片失败降级断言，运行 `test:unit` + `test:browser`。
6. **API 集成切片（spec 先行）**：按 [[20270102-feat-im-wechat-qr-binding-api-spec.md]] 先落 `wechat-qr-binding-support.ts` 与 `wechat-qr-binding.test.ts`（`API-WQR1~8`），并对未实现版本确认 RED（只读取证，不改服务）；同时更新 `bot-im-integration-support.ts` 的真实协议 mock 与 `API-IM4/9/19` 的异步/冲突断言；实现后转 GREEN；禁止放宽断言或删除既有覆盖。
7. **QA 与文档收口**：串行执行 §3.6 全部门禁与回归；核对 `graphql:check` 零漂移、`sync-observability` 一致、无新 env/迁移/其他服务改动、领域模型与 PR 描述同步；提交本实现方案与 API spec。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `F0-常驻Bot`（IM 双向交互闭环 / 个人微信扫码授权会话） | 扫码授权会话仍为 Redis 非持久化聚合 `im:wechat:qr:{qrId}`（仅发起用户可读写）；新增内部字段 `pollToken` 与后台轮询租约 `im:wechat:qr:poll-lease:{qrId}`；状态机 `PENDING → SCANNED → CONFIRMED` / `PENDING/SCANNED → EXPIRED(IM_QR_AUTH_EXPIRED)` / `PENDING/SCANNED → FAILED(IM_CONNECTIVITY_TEST_FAILED \| IM_BINDING_CONFLICT \| Im connection not enabled)`；确认最终持久化结果仍是成员 `ImUserBinding`（`wechatCredentialEncrypted` 含 `bot_token`/`ilink_bot_id`/可选 `base_url`）；`WechatQrAuthService` 负责会话创建/读取/投影与单飞委托，`wechat-qr-poller` 为租约持有者后台循环；`ImAppConnection` 仅通道开关不变 | 不新增集合/聚合/实体/领域事件/通知类型；不改变成员凭据归属（仅写本人 `ImUserBinding`，不写租户级 `ImAppConnection.credentialsEncrypted`）；终态不可逆；确认锁 + 唯一索引 + 租约保证确认只执行一次；状态只能由真实平台结果推进，超时/瞬时错误不得写终态；`pollToken` 只存服务端 Redis 永不对外投影；旧格式会话按过期/失效优雅收敛 |
| `D0-渠道集成` / `50-会话与交互` / 其它 IM 平台 | 不修改通知出站/IM adapter/频道路由/Bot 会话映射/其他平台绑定与回调；个人微信消息 `getupdates` 轮询与 `sendmessage`/`context_token` 寻址行为不变；仅持久化确认返回 `base_url` 供后续演进，不改变现有读取方行为 | 不扩大 IM 契约/事件/权限边界；不新增外部写入口；`ImUserBinding` 仍是通知 `targetId` 与身份唯一来源；其他平台与既有 IM 流程零回归 |
| `前端展示边界（agent-web）` | `ImWechatQrDialog` 仅消费既有 GraphQL `WechatQrAuthPayload` 字段；本地新增图片加载失败状态与扫码专用错误文案 helper；非终态保留初始二维码、终态隐藏/清空；保留 `qrId` 防串会话与 2s 轮询读缓存 | 不新增页面/路由/状态库/全局轮询源；不改变全局 `imErrorMessage` 映射；不新增前端依赖；布局遵循 ui-ux-standards（≥12px、断行、暗色语义 token、无横向溢出） |
| `可观测性边界` | 单源 `log-context.ts` 新增 fresh-context helper 并同步 5 份 vendored 副本；后台轮询使用 `im-binding` 组件日志并脱离请求级 ALS；只记录脱敏字段 | 不手改 vendored 副本；不新增日志字段字典/脱敏例外/指标/span 基数放大（轮询高频细节用 debug、不逐轮开 span）；禁止打印 `pollToken`/`bot_token`/`base_url`/请求头/响应体 |
| 领域模型文档同步 | `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`01-聚合与实体.md` 已由上游提交同步；本计划不新增文档条目/领域事实 | 实现期间如发现代码事实与领域模型不一致，以代码为准在同分支回写修正并在 PR 描述列出受影响领域模型文档；不在 `AGENTS.md` 追加功能细目 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test`：L1 静态契约（schema 双写 + `graphql:check`）、L2 前端 unit/browser、L3 后端 API 集成（独立 spec `20270102-feat-im-wechat-qr-binding-api-spec.md`，落地 `tests/api/src/agent-api/wechat-qr-binding.test.ts`）、L4 仅既有 E2E 回归（不新增，见裁决 C9）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| L1 契约/双写 | schema 形状零变化、`#` SDL 注释对齐（带引号 Description 不变） | `WechatQrAuthPayload`/`WechatQrAuthStatus`/`startWechatQrAuth`/`wechatQrAuthSession` 双写逐字一致；`wechatQrAuthSession`/`startWechatQrAuth` 带双引号 Description 未改；无新增字段/类型/错误码；`generated/schema.ts`/`operations.ts` 零改动且 `graphql:check` 通过 | `contracts/im-integration.graphql`、`servers/agent-api/src/graphql/schemas/im-integration.ts`、`schemas/im-integration.test.ts`、`apps/agent-web/graphql:check` | `pnpm --dir servers/agent-api test src/graphql/schemas/im-integration.test.ts`；`pnpm --dir apps/agent-web run graphql:check` |
| agent-api unit | iLink 扫码协议与响应校验 | `get_bot_qrcode` GET `?bot_type=3`、省略/非零 `ret`/非 ok/缺字段；`get_qrcode_status` GET `?qrcode=<encoded>` + `iLink-App-ClientVersion: 1`、超时 `max(imHttpTimeoutMs,40000)`、外部 signal；`408/429/5xx`/Timeout/Abort/网络/空体→`PENDING`、其他 4xx/非零 ret→`FAILED`；状态归一与 `baseurl`；客户端不产出 `qrImageDataUrl`；`getUpdates` 35s 回归 | `servers/agent-api/src/services/im/platforms/wechat-platform-client.test.ts` | `pnpm --dir servers/agent-api test src/services/im/platforms/wechat-platform-client.test.ts` |
| agent-api unit | 二维码本地渲染 | URL 字符串→PNG `data:image/png;base64,...`、`data:image/*` 透传、空/纯空白/编码异常→null、零网络请求 | `wechat-qr-renderer.test.ts` | 同上（指定文件） |
| agent-api unit | 会话服务与投影 | start 成功/渲染失败不落会话/`pollToken` 不投影/PENDING 展示字段/SCANNED 与终态 null；所有权/跨租户；只读缓存与懒启动；过期/旧格式收敛；终态不重启轮询；生命周期委托 | `wechat-qr-auth-service.test.ts` | `pnpm --dir servers/agent-api test src/services/im/wechat-qr-auth-service.test.ts` |
| agent-api unit | 后台单飞轮询器、租约与确认 | 租约 TTL `max(60s, pollTimeoutMs+20s)` 与 Lua 续租/释放；单飞；PENDING 不降级、正常 PENDING 固定 1000ms 间隔/瞬态错误 500→1000→2000→3000ms 有界退避；SCANNED 保留展示；终态原因（含 `Im connection not enabled`/`IM_BINDING_CONFLICT`/`IM_CONNECTIVITY_TEST_FAILED`）；确认字段校验/确认锁/仅一次 upsert+runtime；`base_url` 仅非空写入且加密；非终态剩余 TTL/终态 60s 清空；ALS 脱离；AbortSignal 关闭不写终态/停用落 FAILED；未捕获异常收敛；日志脱敏 | `wechat-qr-poller.test.ts` | `pnpm --dir servers/agent-api test src/services/im/wechat-qr-poller.test.ts` |
| agent-api unit | 生命周期与内部错误 | 接入停用/删除中止 QR poller；`Im connection not enabled`/`IM_QR_AUTH_GENERATE_FAILED` 仅内部/白名单；既有接入服务测试回归 | `im-app-connection-service.test.ts`、`im-errors` 测试、`im-bootstrap` 相关 | `pnpm --dir servers/agent-api test src/services/im/im-app-connection-service.test.ts` |
| agent-api / 共享观测守卫 | 无 console、vendored 一致性、共享单源 | `no-console` 扫描含新文件；`node scripts/sync-observability.mjs --check`；5 份副本与单源一致；`log-context` 既有行为不回归 | `servers/agent-api/src/observability/no-console.test.ts`、`tests/api/src/observability/vendor-consistency.test.ts`、`packages/observability/src/log-context.ts` | `pnpm --dir servers/agent-api test`；`node scripts/sync-observability.mjs --check` |
| agent-api 回归门禁 | 单测/构建全量（`agent-api` 无 `lint` 脚本） | 新增/更新测试 + 既有 IM/GraphQL/模型/迁移/观测测试全绿；`tsc` 严格模式构建通过；`no-console` 守卫与 schema 双写由 `pnpm test` 覆盖；无新集合/索引/迁移 | `servers/agent-api/src/**` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build` |
| L2 前端 unit | 扫码错误映射与弹窗逻辑 | 全局 `imErrorMessage` 对 `IM_CONNECTIVITY_TEST_FAILED`/`IM_QR_AUTH_NOT_FOUND` 映射不变；`wechatQrStartErrorMessage`/`wechatQrFailureMessage` 全分支；弹窗 `start` 阶段 `IM_QR_AUTH_NOT_FOUND`→「生成授权二维码失败，请稍后重试」；`FAILED` `IM_CONNECTIVITY_TEST_FAILED`→「授权失败，请重新生成二维码」、`Im connection not enabled`→「IM 接入未启用」、`IM_BINDING_CONFLICT`→「该 IM 账号已绑定其他用户」；图片 `onError`/缺图降级提示与重新生成；终态隐藏/清空二维码；`SCANNED` 不卸载；旧 `qrId` 不覆盖新会话仍通过 | `apps/agent-web/src/lib/__tests__/im-errors.test.ts`、`components/settings/__tests__/ImWechatQrDialog.test.tsx` | `pnpm --dir apps/agent-web run test:unit` |
| L2 前端 browser | 真实浏览器布局/暗色窄屏/交互 | `ImWechatQrDialog` PENDING→SCANNED 不卸载节点，CONFIRMED/终态隐藏二维码；图片加载失败降级提示与重新生成；长 `qrContent`/长接入名无横向溢出（`expectNoHorizontalOverflow`）；暗色主题语义 token；弹窗不打断 | `apps/agent-web/src/components/settings/__tests__/ImIntegration.browser.test.tsx` | `pnpm --dir apps/agent-web run test:browser` |
| L1/L2 前端回归门禁 | 契约/构建/lint/所有既有测试 | `graphql:check`、`build`、`lint`、`test:unit`、`test:browser` 全通过；`ImIntegrationSection.test.tsx`/`im-labels.test.ts`/`graphql/__tests__/im.test.ts`/`ui-ux-standards.test.ts` 既有断言不弱化；`apps/admin-web` `build`/`lint`/`test` 零改动回归 | `apps/agent-web`、`apps/admin-web` | 见 §3.6 |
| L3 API 集成 | 个人微信扫码全链路（独立 spec） | `API-WQR1~8`：真实协议形态与 PNG data URL、`pollToken` 不泄露/不展示；后台单飞读缓存+并发请求数=1；SCANNED→CONFIRMED 与 `base_url` 加密持久化/`credentialSet`/运行租约一次；冲突/字段不完整/`base_url` 缺省省略；瞬时错误保持等待与显式拒绝 FAILED；过期/旧格式/剩余 TTL/终态 60s；租约恢复/确认一次；接入停用/删除、归属隔离、重新生成独立会话；契约/白名单/凭据零回显 | `tests/api/src/agent-api/wechat-qr-binding.test.ts` + `wechat-qr-binding-support.ts` | `pnpm --dir tests/api test src/agent-api/wechat-qr-binding.test.ts`（Aspire 环境，串行） |
| L3 API 回归 | 既有 IM 支持与断言同步 | `bot-im-integration-support.ts` 真实协议 mock（GET/query/header/URL 形态/`qrIds` 清理）；`API-IM4/9/19` 改有界等待与冲突 payload 断言；`bot-im-integration.test.ts` 全量 + observability/多租户等既有套件串行通过；确认旧断言未弱化 | `tests/api/src/agent-api/bot-im-integration.test.ts`、`bot-im-integration-support.ts`、`tests/api/src/**` | `pnpm --dir tests/api test`（串行；禁止与 E2E 并行） |
| L4 E2E | 既有全栈回归 | 仅回归既有 `tests/e2e/src/im-integration.spec.ts`（IM 设置/个人微信接入/路由/测试消息等）；不新增 E2E（L4 准入红线，核心闭环由 L3 真实 agent-api + fake iLink 与 L2 browser 覆盖） | `tests/e2e/src/im-integration.spec.ts` 及既有 spec | `pnpm --dir tests/e2e run test:isolated`（与 API 串行） |

**回归底线**：`tests/api/src/agent-api/bot-im-integration.test.ts` 中个人微信扫码/成员级凭据隔离/冲突/解绑清理/`getupdates`/`context_token` 断言与既有 `API-IM1~22` 不得弱化（仅按新语义更新异步等待与冲突 payload 断言）；`apps/agent-web/src/lib/__tests__/im-errors.test.ts` 的全局映射必须保持逐字不变；`vendor-consistency.test.ts` 与 `no-console.test.ts` 必须通过；`schemas/im-integration.test.ts` 双写守卫必须通过。

## 6. 数据模型与迁移执行顺序

### 6.1 持久化与缓存模型

| 集合 / 资源 | 本次变动 | 说明 |
|---|---|---|
| MongoDB `ImUserBinding`（`imuserbindings`） | 无 schema/索引变更；`wechatCredentialEncrypted` 加密明文 JSON 增加可选 `base_url` | `bot_token`、`ilink_bot_id`（可空）与可选 `base_url`（仅上游 `confirmed.baseurl` 为非空字符串时写入，缺失省略该键）整体 AES-256-GCM 加密；`wechatCredentialUpdatedAt` 同步更新；不新增查询字段/索引/迁移 |
| MongoDB `ImAppConnection`（`imappconnections`） | 零改动 | `WECHAT(ILINK_POLLING)` 的 `credentialsEncrypted` 恒为空；`credentialKeys`/`credentials` 不变 |
| Redis `im:wechat:qr:{qrId}` | 字段语义变化（新增 `pollToken`、状态推进/写入 TTL 调整） | String JSON `StoredQrSession`：`userId`/`tenantId`/`appConnectionId`/`status`/`qrContent`/`qrImageDataUrl`/`pollToken`/`expiresAt`/`errorCode`；创建 TTL 300s；非终态更新按剩余 `max(1, ceil((expiresAt-now)/1000))` 秒写回、不重置 300s；终态写 60s 并清空 `qrContent`/`qrImageDataUrl`（内部 `pollToken` 一并清除或置空，永不对外投影）；旧格式缺 `pollToken` 读侧收敛 `EXPIRED + IM_QR_AUTH_EXPIRED` |
| Redis `im:wechat:qr:poll-lease:{qrId}` | **新增** | String(token)，TTL `max(60_000, pollTimeoutMs + 20_000)`（`pollTimeoutMs = max(imHttpTimeoutMs, 40_000)`，默认 60_000ms）；`SET NX PX` 获取，每轮请求前 Lua 比较续租，终态/过期/退出/关闭 Lua 比较释放；进程崩溃租约自然过期，由读路径懒接续 |
| Redis `im:wechat:qr:lock:{qrId}` | 既有语义明确（无格式变化） | String(token)，30s，确认阶段 `SET NX EX 30`，Lua 比较释放，保护 `upsertActiveBinding` 与 `startImWechatRuntime` 只执行一次 |
| 进程内状态 | 新增按 `qrId` 的本地 poller 注册表（`AbortController`/token/loopPromise/connectionId） | 仅本进程生命周期；终态/过期/关闭时清理，防止重复循环与定时器/控制器泄漏；不跨实例共享，跨实例由 Redis 租约保证单飞 |
| 前端本地状态 | 无新增持久化键 | 图片加载失败状态为组件内状态，按 `qrId` 重置；复用既有 Apollo 查询/轮询，不新增 localStorage 键 |
| 领域模型文档 | 无新增（上游已同分支同步） | `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`01-聚合与实体.md` 已记录；本计划不改其他领域模型/上下文地图/索引 |

### 6.2 数据不变量

1. **`pollToken` 不出服务端**：只保存在 `im:wechat:qr:{qrId}` Redis JSON；GraphQL `WechatQrAuthPayload` 投影不含；日志/错误/告警不含；仅用于拼接 `get_qrcode_status?qrcode=`，不得把展示 `qrContent` 当作轮询 token 发送。
2. **展示字段生命周期**：仅 `PENDING` 向 GraphQL 返回 `qrContent`/`qrImageDataUrl`；`SCANNED` 与终态返回 `null`，Redis 中非终态仍保留展示字段供前端沿用初始二维码；进入终态清空展示字段（前端同步隐藏/清空）。
3. **单飞与确认一次**：同一 `qrId` 多副本/并发查询下上游 `get_qrcode_status` 至多一个在途请求（租约 + 本地注册表）；确认阶段确认锁 + `upsertActiveBinding` 唯一约束/条件更新保证绑定写入与 runtime 启动只执行一次；冲突/接入停用/字段不完整均写稳定终态 `FAILED + errorCode`（白名单值），不再向查询请求抛错。
4. **TTL 语义**：会话绝对过期时间 300s 不因轮询写回延长（必须按剩余 TTL）；终态保留 60s 供前端补齐查询；租约 TTL 始终大于单次长轮询超时；旧格式/过期会话读侧收敛且不抛未捕获异常。
5. **凭据隔离与最小化**：`bot_token`/`ilink_bot_id`/`base_url` 仅加密存于发起用户本人 `ImUserBinding.wechatCredentialEncrypted`；不写入 `ImAppConnection.credentialsEncrypted`；不覆盖他人绑定；GraphQL 仅 `credentialSet`；`base_url` 缺失/空串不写该键（不写冗余 `null`）。
6. **零外部渲染请求**：二维码 data URL 由本地编码生成，不请求 `qrContent` 指向的 URL，避免 SSRF 与外链依赖。

### 6.3 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 基线确认：PRD/提案/领域模型已同分支同步；无 DB 集合/字段迁移"] --> B["2. 依赖与契约：agent-api 增加 qrcode/@types/qrcode 并锁文件；契约注释对齐 + graphql:check 零差异"]
    B --> C["3. 单源观测与后端门禁：sync-observability 同步；agent-api 单测/build（含 no-console/vendor；无 lint 脚本）"]
    C --> D["4. 前端门禁：agent-web unit/browser/build/lint/graphql:check；admin-web 零改动回归"]
    D --> E["5. 部署 agent-api（先）：无迁移/无新 env；旧前端兼容（字段形状不变）"]
    E --> F["6. 部署 agent-web（后）：新弹窗图片降级/终态隐藏/扫码错误文案生效"]
    F --> G["7. 运行期：新会话写入 pollToken/租约并按剩余 TTL 更新；终态 60s 清理；旧会话 300s 内自然过期或读侧收敛"]
    G --> H["8. 回滚：先回滚 agent-web 再按需回滚 agent-api；无 DB/索引/迁移回滚；短 TTL 会话/租约自然过期"]
```

1. **无迁移**：不新增/修改 MongoDB 集合、字段、索引、迁移脚本或启动自检；`wechatCredentialEncrypted` 为加密 JSON 明文扩展字段，存量文档无需回填；无需备份/回填脚本（仍按常规发布流程确认既有数据库/镜像版本可用）。
2. **启动顺序**：无新增启动校验/初始化任务/环境变量。`agent-api` 与 `agent-web` 应同一 PR 合并，但发布顺序**先 `agent-api` 后 `agent-web`**：旧前端不消费新字段/新语义且契约形状不变，完全兼容；新前端依赖服务端返回可用的 `qrImageDataUrl` 与异步状态推进，故后端先行。`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 保持原版本无协同顺序要求。
3. **运行期**：新扫码会话创建即写 `pollToken` 并启动/懒启动后台轮询；非终态写回剩余 TTL；终态 60s 清理；旧版本遗留会话（无 `pollToken`）读取即收敛 `EXPIRED` 并引导重新生成；滚动升级期间旧实例可能短暂写入旧格式会话，新实例读侧按旧格式收敛，不抛异常导致白屏。
4. **回滚**：无数据库/索引/缓存/契约回滚脚本。先回滚 `agent-web`（停止新弹窗行为与专用文案），必要时回滚 `agent-api`。回滚到旧版 `agent-api` 后，旧代码会把新格式会话中的 `qrContent` 当作旧轮询参数并发起旧 `POST` 协议请求，导致在途新格式扫码会话失败或等待至 TTL；会话最长 300s、租约 TTL 默认 60s，均为短生命周期，无需清理脚本；用户重新生成即可恢复。已加密保存的成员凭据（含 `base_url` 字段）旧代码按既有 `bot_token`/`ilink_bot_id` 读取兼容，无需数据回滚；`im:wechat:qr:*` 键自然过期。若仅需回滚个别异常，可直接按 qrId 忽略/等待过期。
## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：`servers/agent-api` `pnpm test` + `build` 全绿（`agent-api` 无 `lint` 脚本；含新增/重构 `wechat-platform-client.test.ts`、`wechat-qr-renderer.test.ts`、`wechat-qr-auth-service.test.ts`、`wechat-qr-poller.test.ts`、`im-app-connection-service.test.ts`、`schemas/im-integration.test.ts`、`no-console` 守卫与既有 IM 单测）；`node scripts/sync-observability.mjs --check` 通过且 `tests/api/src/observability/vendor-consistency.test.ts` 通过；`apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 全绿；`apps/admin-web` `build` + `lint` + `test` 零改动通过；`tests/api` 新增 `wechat-qr-binding.test.ts`（`API-WQR1~8`）与 `bot-im-integration.test.ts`（含 `API-IM4/9/19` 更新）+ 全部既有回归**串行**通过；`tests/e2e/src/im-integration.spec.ts` 与既有回归**串行**通过（**API 与 E2E 禁止并行同一套服务**）。
   - 文档门禁：本实现方案与独立 API spec 已随分支提交；契约/手写 SDL 注释已同步且形状一致；领域模型两份文档与实现一致；无 `AGENTS.md` 功能细目追加；无新 DB 集合/字段/索引/迁移/环境变量/配置/镜像参数；依赖仅 `servers/agent-api` 增加 `qrcode`/`@types/qrcode` 且锁文件已提交；PR 描述列出受影响领域模型文档。
   - 环境确认：既有 `MONGODB_URI`、`REDIS_URL`、`CREDENTIAL_ENCRYPTION_KEY`、`IM_WECHAT_API_BASE_URL`（仅测试/非生产 fake 注入）等配置正常；生产不设置 `IM_*_API_BASE_URL`（强制官方域名）；确认 Redis 可用（会话/租约/确认锁均为短 TTL 键）；`git diff --stat` 仅包含契约注释、`servers/agent-api` 源码/依赖/锁/测试、`packages/observability` 单源与 5 份 `log-context.ts` 同步副本、`apps/agent-web` 源码/测试、`tests/api` 新增/更新、两份计划文档（及上游已提交 PRD/提案/领域模型文档）。
2. **发布 `agent-api`（先）**
   - 按既有 `agent-api` 镜像构建/部署流程发布（构建阶段安装新增 `qrcode`/`@types/qrcode` 并校验 pnpm 锁文件）；确认启动日志无迁移条目、无新增配置错误、`no-console`/观测无漂移。
   - 验证 GraphQL schema 形状未变（`WechatQrAuthPayload` 字段集合与错误白名单同旧版）；旧前端不受影响；确认服务进程可正常读写 Redis 会话/租约键。
3. **发布 `agent-web`（后）**
   - 按既有前端构建/发布流程发布，确认 `graphql:check` 生成产物与部署一致；无需新环境变量/路由配置。
4. **发布后验证（低成本，测试/试点环境）**
   - 使用已启用个人微信接入（真实 iLink 或非生产 fake `IM_WECHAT_API_BASE_URL`）打开「扫码绑定个人微信」弹窗：确认二维码图片区域展示可直接扫描的二维码（`data:image/png;base64,...`），无裂图；连续重新生成 5 次均正常；轮询期间二维码不卸载/不闪烁。
   - 用手机个人微信扫码并确认：确认弹窗在约一个刷新周期内由「等待扫码」→「已扫码，等待确认」→「已绑定」，展示成功提示且绑定列表自动刷新出现本人「已绑定」与「凭据已配置」；确认未重复启动多个消息轮询任务（按 `bindingId` 租约唯一）。
   - 等待期容错：模拟/观察临时超时/5xx/网络抖动：会话保持等待状态并继续刷新，不出现「授权失败」误判；二维码保持可扫，随后仍可完成绑定；观测 mock/日志确认 `get_qrcode_status` 为 `GET ?qrcode=...` 且带 `iLink-App-ClientVersion: 1`。
   - 异常路径：过期（300s）显示「二维码已过期，请重新生成」并隐藏二维码；平台明确拒绝（非 408/429 的 4xx/非零 ret）或确认字段不完整显示「授权失败，请重新生成二维码」；同账号已绑定他人显示「该 IM 账号已绑定其他用户」且不覆盖他人绑定；等待期停用/删除接入显示「IM 接入未启用」；图片加载失败展示「二维码加载失败，请重新生成」与重新生成入口且无裂图；非发起用户/跨租户查询返回「扫码授权会话不存在或无权访问」。
   - 凭据与安全：确认后仅写当前成员 `ImUserBinding.wechatCredentialEncrypted`，`ImAppConnection.credentialsEncrypted` 保持为空；凭据明文/二维码 `pollToken` 不在界面、日志、错误提示、GraphQL 响应中出现；确认响应 `baseurl` 存在时密文解密明文含 `base_url`（缺失时该键省略）；管理员无法读取成员凭据。
   - 回归：个人微信接入启停/改名/删除、成员解绑清理凭据/游标、其他 IM 平台绑定/测试、个人微信消息收发/通知出站/路由不受影响；进入终态后二维码展示区隐藏/清空。
5. **验收与归档**
   - 串行执行 `tests/api` 新增/既有回归与 `tests/e2e` 回归，逐条核对 PRD 验收标准与 §9 checklist；记录验收结果（不修改已评审 PRD/提案正文）；如发现代码事实与领域模型不一致以代码为准回写领域模型并随 PR 提交，PR 描述列出受影响文档。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| 前端弹窗异常（图片降级/终态隐藏/文案/布局） | 先回滚 `agent-web` 到上一版本 | 旧前端不依赖新字段形状；`agent-api` 可保持新版（会话状态/字段形状兼容，旧前端仍能展示旧行为）；无数据/缓存回滚 |
| `agent-api` 扫码/后台轮询/确认逻辑异常（错误率上升、会话卡住、确认异常等） | 回滚 `agent-api` 镜像到上一版本；先排查结构化日志 `im-binding` 与 Redis `im:wechat:qr:*`/`im:wechat:qr:poll-lease:*` | 回滚后旧代码按旧 `POST` 协议读取在途新会话可能失败，最长 300s 自然过期；租约默认 60s 自然过期；已确认的成员凭据（含 `base_url`）旧代码兼容读取；无需 DB/索引/缓存/契约回滚脚本 |
| 确认凭据/`base_url` 异常 | 回滚 `agent-api`；按需只读核对受影响 `imuserbindings.wechatCredentialEncrypted` 密文与解密逻辑 | 不回填/批量删除历史绑定；成员可解绑后重新扫码；日志不落凭据/`pollToken`/`base_url` 原文，排障只用脱敏 ID |
| 二维码依赖异常（`qrcode` 导入/构建/编码问题） | 回滚 `agent-api` 镜像与锁文件变更 | 旧版本不依赖 `qrcode`；已创建的短会话自然过期，用户重新生成 |
| 观测上下文 helper 异常（日志/ALS 脱离） | 回滚 `agent-api`（及必要时 5 份 vendored 同步副本随同 PR 回滚） | 不改变外部接口/数据；`node scripts/sync-observability.mjs --check` 需保持通过；无 env/字段契约变化 |
| 测试/发布期间发现需要回退契约注释 | 契约仅 `#` SDL 注释变化、未改带引号 Description/形状，可随同 PR 回滚 | `generated/schema.ts` 无改动、无前端 codegen 形状漂移；旧客户端零影响 |

### 7.3 监控告警

- **日志（不新增指标/span/告警通道/`contracts/observability.md` 字段，复用既有 pino 结构化与脱敏）**：
  - 统一 `logger.child({ component: 'im-binding' })`：`info` 记录扫码会话创建成功、确认成功（含 `bindingId` 脱敏标识）、进入终态/过期；`warn` 记录上游显式拒绝、确认字段不完整、绑定冲突、接入停用导致的终止、二维码生成失败内部原因 `IM_QR_AUTH_GENERATE_FAILED`、未预期异常（错误对象进 `err` 字段，禁止字符串拼接）；`debug` 记录后台轮询每轮结果与退避。
  - 字段仅允许 `qrId`、`userId`、`tenantId`、`connectionId`、`status`、`errorCode`、`durationMs`、`err` 等脱敏字段；**禁止记录 `pollToken`、`bot_token`、`ilink_bot_id`、`base_url` 原文、请求头、完整响应体、二维码内容**。后台轮询日志上下文已脱离请求级 ALS，不携带请求 `requestId`/trace/workspace 上下文；复用既有脱敏路径。
- **建议观察（复用既有日志/看板，不新增告警配置）**：
  - 按 `event`/失败原因聚合扫码会话从创建到终态的成功率、`FAILED` 原因分布（`IM_CONNECTIVITY_TEST_FAILED`/`IM_BINDING_CONFLICT`/`Im connection not enabled`）、`EXPIRED` 比例与平均耗时；若出现 `IM_QR_AUTH_GENERATE_FAILED` 激增、确认失败/未预期异常激增立即排查 `qrcode` 依赖/渲染模块或上游协议变化。
  - 观察上游 `get_qrcode_status` 并发/请求量：同一 `qrId` 多副本下请求数应低于前端轮询次数（单飞生效）；若出现大量 `POST`/400/405 语义说明旧实例未升级或协议回退。
  - Redis 观察 `im:wechat:qr:*`/`im:wechat:qr:poll-lease:*` 键数量/内存与 TTL（应短时存在，终态约 60s 后消失）；若租约键长期不释放/堆积，排查轮询器退出/异常收敛与关闭清理；若会话 TTL 长期接近 300s 说明非终态写回错误重置了 TTL。
  - 观察前端浏览器 L2 回归/报错与用户反馈：裂图、二维码加载失败降级、终态仍显示二维码、等待期误判失败；确认 `IM 接入未启用`/授权失败文案符合白名单。
- **排障面**：Redis `im:wechat:qr:{qrId}`（状态/`expiresAt`/`errorCode`/是否含 `pollToken`）、`im:wechat:qr:poll-lease:{qrId}`（持有者/PTTL）、`im:wechat:qr:lock:{qrId}`；MongoDB `imuserbindings`（`userId`/`tenantId`/`appConnectionId`/`externalUserId`/`status`/`wechatCredentialEncrypted` 密文/`wechatCredentialUpdatedAt`/`wechatCursor`）与 `imappconnections`（`enabled`/`deletedAt`/`credentialsEncrypted` 应为空）；日志 `component:'im-binding'` 按 `qrId` 追踪；不打印凭据、`pollToken`、二维码内容与完整响应体。

### 7.4 环境变量清单

| 变量 | 默认值 / 变更 | 作用域 | 说明 |
|---|---|---|---|
| 新增变量 | 无 | — | 本次不新增任何环境变量、特性开关、指标或 Secret |
| `IM_HTTP_TIMEOUT_MS` | 既有，默认 `10000`（ms），不变 | `agent-api` | 本次**未新增**变量，但扫码状态查询内部取 `pollTimeoutMs = max(IM_HTTP_TIMEOUT_MS, 40000)`（覆盖约 35s 长轮询挂起），租约 TTL 取 `max(60000, pollTimeoutMs + 20000)`；调高该值会同时提高扫码查询超时与租约 TTL；其他平台调用语义不变 |
| `IM_WECHAT_API_BASE_URL` | 既有，默认 `https://ilinkai.weixin.qq.com`；仅非生产可覆盖 | `agent-api` | 仅测试/CI 注入本地 fake iLink 服务（`NODE_ENV=production` 强制官方域名）；生产不要设置 |
| `IM_WECHAT_MAX_ACTIVE_POLLERS` | 既有，默认 `100`，不变 | `agent-api` | 仅约束成员 `getupdates` 长轮询并发，**不约束**扫码短会话后台轮询；无需调整 |
| `IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS` | 既有，默认 `604800`，不变 | `agent-api` | 本次不改变 `context_token` 缓存 |
| `CREDENTIAL_ENCRYPTION_KEY` | 既有，不变 | `agent-api`（与 admin-api 同源） | 确认凭据（含 `base_url`）继续使用既有 AES-256-GCM 加密；缺失时确认凭据写入按既有加密失败语义收敛 FAILED，不新增配置 |
| `MONGODB_URI` / `REDIS_URL` | 既有，不变 | `agent-api` 等 | 无 schema/索引/迁移/新 Redis 实例或 Stream；新增键仅 `im:wechat:qr:poll-lease:{qrId}`，既有会话/确认锁键复用 |
| `VITE_*` / 前端构建配置 | 无新增 | `agent-web` | 不新增前端环境变量；沿用既有构建与 GraphQL codegen |

> 上线确认：无新增环境变量、Secret、端口、依赖（除 `agent-api` 的 `qrcode`/`@types/qrcode`）、DB 迁移/索引或编排资源；`aspire/**`、`deploy/**` 无需修改；仅按需确认测试/试点环境既有变量配置正确且生产未设置 fake 平台基址。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前分支 `1d360bf4` 代码为准）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `contracts/im-integration.graphql`：`WechatQrAuthStatus` L63-69、`WechatQrAuthPayload` L133-141、`wechatQrAuthSession` L242-243（带双引号 Description）、`startWechatQrAuth` L265-266（带双引号 Description）；`servers/agent-api/src/graphql/schemas/im-integration.ts` 对应定义（L51-56/L121-129/L230-231/L253-254）；`schemas/im-integration.test.ts` 对 24 个定义做 `print()` 逐字比对与错误白名单断言；`apps/agent-web/codegen.ts` 从 `contracts/*.graphql` 生成类型（`@graphql-codegen/typescript` 将带双引号 Description 生成到 `generated/schema.ts` JSDoc 注释，`#` SDL 注释被忽略） | **仅修改 `#` SDL 注释，不修改带双引号 Description**；`#` 注释不进入 `print()`/codegen，因此 `generated/schema.ts` 真正零改动、`graphql:check` 无需重生成即通过；若误改带引号 Description 会导致 schema 双写/ `graphql:check` 失败，必须回溯修正；不新增字段/枚举/错误码 |
| F2 | `servers/agent-api/src/services/im/im-platform-client.ts`：`ImQrStartResult` L59-64 含 `qrImageDataUrl`、`ImQrPollResult` L66-73 无 `baseUrl`、`ImPlatformClient.pollQrAuth` L104 只收 `qrContent`、`platformFetch` L117-126 固定用 `AbortSignal.timeout` 覆盖 `init.signal`；`im-platform-client-types.ts` L58-72/L103 有重复声明且被 `im-platform-registry.ts` 引用；`wechat-platform-client.ts` L28-47 `startQrAuth` 把 `json.qrcode` 当 `qrContent`、把 `qrcode_img_content` 当 `qrImageDataUrl` 且 `json.ret !== 0` 不容忍缺省；L49-81 `pollQrAuth` 仍为 `POST` + JSON body、无协议头、未校验 `response.ok`/`ret`、`catch` 全转 `FAILED`；`getUpdates` L137 使用 `Math.max(config.imHttpTimeoutMs, 35_000)` | 同步修改两份类型文件；`platformFetch` 支持外部 signal 合并并保持无 signal 调用兼容；重写扫码协议与超时/错误分类；`getUpdates` 回归测试保持 35s 断言 |
| F3 | `servers/agent-api/src/services/im/wechat-qr-auth-service.ts`：`StoredQrSession` L22-31 无 `pollToken`；`start` L70-104 直接使用 `result.qrImageDataUrl`；`getSession` L106-238 同步调用 `pollQrAuth`（含 L137 将 `session.qrContent` 当轮询参数）、L168-237 在请求内做确认锁/upsert/启动 runtime、L220-222 冲突直接 `throw createImError(IM_ERRORS.bindingConflict)`；无后台轮询/租约/剩余 TTL/旧格式收敛/生命周期停止；`graphql/resolvers/im.ts` L64-67/L127-134 仅委托服务并 `toImGraphQLError` 白名单收敛 | 重构为读缓存 + 懒启动后台轮询 + 新 poller；冲突改为会话 `FAILED + errorCode=IM_BINDING_CONFLICT` 返回 payload（既有 API-IM4 断言需同步更新）；`getSession` 不再同步等待上游；resolver 形状/错误映射不变 |
| F4 | `servers/agent-api/src/models/im-user-binding.ts`：`wechatCredentialEncrypted` 使用 `encryptedCredentialsSchema`（Mixed `{iv,ciphertext,tag}`）无 schema 约束；`wechat-platform-client.ts` L170-175 `WechatCredentialPayload` 已声明可选 `base_url`；`im-user-binding-service.ts` L296-444 `upsertActiveBinding` 支持 WECHAT 锁、冲突检测、唯一索引与条件更新，`toView` L535 只暴露 `credentialSet` | 无需模型/schema/迁移改动；确认凭据明文 JSON 仅扩展可选 `base_url`（非空才写入）；复用既有 upsert 冲突语义与并发锁 |
| F5 | `apps/agent-web/src/components/settings/ImWechatQrDialog.tsx`：L96-99 `start` catch 用 `imErrorMessage`（把 `IM_QR_AUTH_NOT_FOUND` 映射为「扫码授权会话不存在或无权访问」）；L186-194 轮询响应非终态回退初始二维码字段（终态也会回退）；L216-222 `FAILED` 用全局 `imErrorMessage(session?.errorCode)`（把 `IM_CONNECTIVITY_TEST_FAILED` 显示为连通性测试文案）；L266-285 `!terminal` 渲染二维码但 `<img>` 无 `onError`/降级；`apps/agent-web/src/components/settings/__tests__/ImWechatQrDialog.test.tsx` L265-268/L434-436 断言 start 阶段 `IM_QR_AUTH_NOT_FOUND` 为旧文案 | 按 §3.3.1 修改弹窗、更新两处旧断言并新增降级/终态/文案断言；保留查询阶段全局映射与 `qrId` 防串会话、`CONFIRMED` `onBound` 一次逻辑 |
| F6 | `apps/agent-web/src/lib/im-errors.ts`：`ERROR_MESSAGES` L18-19 固定 `Im connection not enabled`→「IM 接入未启用」、`IM_CONNECTIVITY_TEST_FAILED`→「连通性测试失败，请检查接入配置」；L31-32 固定 `IM_QR_AUTH_NOT_FOUND`/`IM_QR_AUTH_EXPIRED` 映射；`src/lib/__tests__/im-errors.test.ts` 逐条断言全局映射 | 不修改 `ERROR_MESSAGES` 与 `imErrorMessage`；仅新增扫码专用 helper 并在弹窗调用，避免管理员连通性测试/查询映射回归；对应更新/新增 helper 单测 |
| F7 | `servers/agent-api/src/services/im/im-bootstrap.ts` L10-27 `stopImRuntime` 仅停 inboundWorker/gatewaySupervisor/conversationProjector；`im-app-connection-service.ts` L318-343 `notifyGatewayChange` 对 WECHAT 停用/删除仅调 `stopImWechatConnectionRuntime`；`servers/agent-api/src/index.ts` L503-514 SIGTERM/SIGINT 已有 `stopImRuntime()` | 在 `im-bootstrap` 增加 QR poller 停止委托（`stopImRuntime` + 新增 `stopImWechatQrPollers`），在接入停用/删除时中止对应活跃 QR poller；不改 `index.ts` 关机入口 |
| F8 | `packages/observability/src/log-context.ts`（及 5 份 vendored `log-context.ts`）仅导出 `readContext` 与合并式 `runWithLogContext`（`const merged = existing ? { ...ctx, ...existing } : ctx`），无法脱离已有请求上下文；`servers/agent-api/src/services/workspace-context.ts` 的 `storage`/`requestAuthStorage` 私有，无脱离 helper；`tests/api/src/observability/vendor-consistency.test.ts` 强制单源与副本一致并禁止手改；`servers/agent-api/src/observability/no-console.test.ts` 扫描全部 `src/**/*.ts`（含测试） | 在单源新增 `runWithFreshLogContext`（`storage.run({ ...ctx }, fn)` 替换而非合并）并经脚本同步；在 `workspace-context.ts` 新增 `runWithoutRequestContext`（`exit` 嵌套）；后台轮询包装 OTel root context；同步提交副本并跑 vendor 一致性/全量回归 |
| F9 | `tests/api/src/agent-api/bot-im-integration-support.ts`：`startImPlatformMockServer` L506-511 默认 `get_bot_qrcode` 返回 `qrcode`/`qrcode_img_content: 'data:image/png;base64,AAAA'`，`get_qrcode_status` 不校验方法/query/header；`ImCleanupTracker` 无 `qrIds`；`bot-im-integration.test.ts` API-IM4 L656-738 在 `start` 后立即查询期望 `SCANNED`/`CONFIRMED` 并在冲突时用 `gqlError` 期望 `IM_BINDING_CONFLICT`，API-IM9 L1255-1258 与 API-IM19 L2239-2241 单次查询期望 `CONFIRMED` | 更新 mock 默认响应为真实 URL 形态并由 helper 记录/清理 `qrIds`；API 用例改为有界 `waitFor` + 可控 handler 阶段切换；冲突断言改为 `FAILED + errorCode=IM_BINDING_CONFLICT`；保留既有凭据隔离/冲突不覆盖/解绑清理/租约断言并补充 `base_url` 断言 |
| F10 | `servers/agent-api/src/config/index.ts` L357-381 已有 `imWechatMaxActivePollers`（默认 100）、`imHttpTimeoutMs`（默认 10_000）、`imWechatApiBaseUrl`（默认 `https://ilinkai.weixin.qq.com`，非生产可覆盖）；`src/config/im-config.test.ts` 断言默认值 | 不新增配置项；`pollQrAuth` 内部超时与租约 TTL 由常量/配置推导；`imWechatMaxActivePollers` 不用于扫码短会话轮询；保持既有 config 测试通过 |
| F11 | `servers/agent-api/package.json` 当前无 `qrcode`/`@types/qrcode`；各包独立 `pnpm-lock.yaml`/`pnpm-workspace.yaml`；`apps/agent-web` 无二维码依赖 | 仅在 `agent-api` 增加 `qrcode`（运行时）与 `@types/qrcode`（开发）并更新其锁文件；不引入原生编译依赖/前端依赖；渲染采用 `qrcode` 本地编码 |
| F12 | `contracts/im-integration.graphql` 错误白名单头部已含 `Im connection not enabled`、`IM_CONNECTIVITY_TEST_FAILED`、`IM_BINDING_CONFLICT`、`IM_QR_AUTH_NOT_FOUND`、`IM_QR_AUTH_EXPIRED`；`src/services/im/im-errors.ts` `IM_ERRORS` 全量逐字对应；`toImGraphQLError` 未在白名单收敛为 `internal error` | 不新增白名单错误码；服务端会话 `errorCode` 仅写入白名单值（显式拒绝/字段不完整用 `IM_CONNECTIVITY_TEST_FAILED`，接入停用用既有 `Im connection not enabled`，冲突 `IM_BINDING_CONFLICT`，过期 `IM_QR_AUTH_EXPIRED`）；内部原因 `IM_QR_AUTH_GENERATE_FAILED` 不进入 GraphQL |
| F13 | `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`（L98/L130/L221 等）与 `01-聚合与实体.md`（L142-152/L327-329 等）已包含 Issue #951 的 `pollToken` 分离、后台单飞租约 TTL、剩余 TTL/终态清空、`base_url`、`Im connection not enabled`、旧格式收敛口径 | 本计划不新增领域事实；实现期间核对代码与领域模型一致（如描述性细节偏差以代码为准回写并同步 PR 描述） |
| F14 | `apps/agent-web/src/components/settings/__tests__/ImIntegration.browser.test.tsx` L252-299 已覆盖 SCANNED→CONFIRMED 不卸载二维码与暗色窄视口无溢出；`src/__tests__/ui-ux-standards.test.ts` L68 校验 `ImWechatQrDialog.tsx` 存在有效期 `tabular-nums` 文案 | 修改弹窗时保留有效期 `tabular-nums` 标记与暗色语义 token、无 `<12px` 字号；补充终态隐藏与图片失败降级浏览器断言；不破坏既有布局守卫 |

### 8.2 计划期裁决

| 编号 | 裁决事项 | 裁决结果与理由 |
|---|---|---|
| C1 | 确认响应 `baseurl` 缺失/空串时凭据 JSON 序列化约定（审核待确认 2） | **统一采用「仅当 `baseurl` 为 trim 后非空字符串时写入 `base_url`，否则省略该键」**（不写 `base_url: null`）；`bot_token` 与 `ilink_bot_id` 保持既有字段（`ilink_bot_id` 缺失可为 `null`），整体加密后写 `wechatCredentialEncrypted`；单测与 API 用例断言缺省场景 `base_url` 键不存在，非空场景值为原字符串（保留原值不做 URL 标准化）。 |
| C2 | 冲突/接入停用/确认字段不完整的对外暴露方式 | 按提案 v1.1 §3.3/§6.1：**通过会话终态 `FAILED` + `payload.errorCode` 白名单值返回**（`IM_BINDING_CONFLICT` / `Im connection not enabled` / `IM_CONNECTIVITY_TEST_FAILED`），不再由 `wechatQrAuthSession` 抛 GraphQL 错误；`startWechatQrAuth` 自身参数/上游/渲染失败仍按既有错误抛出（`IM_QR_AUTH_NOT_FOUND` 等）。同步更新既有 API-IM4 冲突断言，保留「不覆盖他人绑定/仅 1 条 ACTIVE」核心语义断言。 |
| C3 | 后台轮询器与渲染模块文件拆分与测试注入 | 裁决拆分 `wechat-qr-renderer.ts`（纯渲染，便于独立单测/不触网）与 `wechat-qr-poller.ts`（租约+循环+确认落库+生命周期），`wechat-qr-auth-service.ts` 仅负责会话创建/读取/投影/懒启动与生命周期委托；服务/轮询器支持构造注入时钟/退避/平台客户端/渲染器，默认行为不变、不新增环境变量；便于用确定性单测覆盖无固定短 sleep 的异步循环。 |
| C4 | 请求级 ALS 脱离的实现方式（不污染共享契约） | 裁决在 no-console/vendor 约束下采用最小共享单源改动：`packages/observability/src/log-context.ts` 新增 `runWithFreshLogContext`（替换而非合并 store），脚本同步 5 份副本；`workspace-context.ts` 新增 `runWithoutRequestContext`（`exit` 嵌套）；后台轮询启动包装 OTel `context.with(context.root(), ...)`。仅解决上下文继承，不改变日志字段字典/脱敏/遥测逻辑，不手改 vendored 副本。 |
| C5 | 终态清理字段范围与 TTL | 裁决：进入 `CONFIRMED`/`EXPIRED`/`FAILED` 时清空 `qrContent`/`qrImageDataUrl`，并一并清除内部 `pollToken`（最小化敏感留存），终态写 TTL 60s；非终态写回保留展示字段（`SCANNED` 保留供前端沿用）并按 `expiresAt - now` 剩余 TTL（`max(1, ceil(ms/1000))`）写回，不重置 300s。 |
| C6 | 轮询退避/锁占用重试策略 | 默认：**正常 `PENDING`（HTTP 200 `wait` / 长轮询正常超时）固定 1000ms 间隔并重置错误退避计数**，保障 PRD 约 2 秒刷新响应性；**仅瞬态错误（408/429/5xx/网络错误/空体/不可解析）采用有界退避 500ms → 1000ms → 2000ms → 3000ms（上限 3000ms）**；`SCANNED` 后短延迟（500ms）继续等待确认以避免上游立即返回时自旋；确认锁被占时短延迟（300ms）重读会话重试，发现已终态则退出；具体常量集中在 `wechat-qr-poller.ts` 并通过注入点允许单测缩短，不影响生产语义；所有等待需可被 `AbortSignal` 立即中断。 |
| C7 | 客户端错误码归一与 `QR_AUTH_GENERATE_FAILED` 落点 | 裁决在客户端/服务端均只写白名单值：`pollQrAuth` 显式拒绝返回 `errorCode: 'IM_CONNECTIVITY_TEST_FAILED'`（或省略由服务层回落该值），不把 `IM_PLATFORM_REJECTED` 写入会话 `errorCode`；新增内部原因 `IM_INTERNAL_REASONS.IM_QR_AUTH_GENERATE_FAILED` 仅写服务端日志/内部映射，对外仍收敛 `IM_QR_AUTH_NOT_FOUND`，不新增契约错误码。 |
| C8 | 前端扫码专用错误映射落点（审核待确认 1/3） | 裁决在 `apps/agent-web/src/lib/im-errors.ts` 新增 `wechatQrStartErrorMessage` 与 `wechatQrFailureMessage` 两个导出纯函数，**不修改全局 `ERROR_MESSAGES`/`imErrorMessage`**；`ImWechatQrDialog` 仅在 `start` catch 与 `FAILED` 文案处调用；同步更新 `ImWechatQrDialog.test.tsx` 两处 `start` 阶段旧断言并新增 `IM_CONNECTIVITY_TEST_FAILED`/`Im connection not enabled`/`IM_BINDING_CONFLICT` 断言；管理员连通性测试与会话查询映射零变化。 |
| C9 | 是否新增全栈 E2E | **不新增 E2E**：按 `frontend-testing-architecture.md` L4 准入红线（纯 UI 弹窗/布局下沉 L2 browser、后端协议/并发/状态机下沉 L3 API；单需求新增 E2E 仅限跨服务核心闭环且现有 `im-integration.spec.ts` 已覆盖 IM 设置链路），本次核心闭环由 `API-WQR1~8`（真实 `agent-api` + fake iLink HTTP + 真实 Redis/Mongo）与 L2 browser 覆盖；仅回归既有 `tests/e2e/src/im-integration.spec.ts`（与 API 串行）。如验收阶段明确要求浏览器端到端黄金路径，再按 L4 准则补 1 条 isolated spec 并更新本计划。 |
| C10 | 上游提案两处文字笔误（审核待确认 3） | 采纳审核建议：`docs/engineering/proposals/20270102-feat-im-wechat-qr-binding.md` §2.3 L148「停止域名」应为「停止条件」、§6.2 L349「中止在途中止」应为「中止在途请求」；在实现阶段随文档更新顺手修正（不改语义、不改版本号/结构；本节点不修改已评审提案正文，仅在本计划登记）。 |
| C11 | 二维码渲染失败与 `start` 返回时机 | `start` 必须同步完成渲染并写入会话后再启动后台轮询，返回初始 `PENDING` payload（含 `qrContent`/`qrImageDataUrl`）；渲染失败/上游缺字段不写任何 `im:wechat:qr:*` 键、不启动 poller、抛 `IM_QR_AUTH_NOT_FOUND`；后台轮询异步启动不阻塞 `start` 响应（仅获取租约/启动循环的 Redis 操作可 await，最多可立即返回）。 |

## 9. 验收 checklist

- [ ] **契约**：`contracts/im-integration.graphql` 与 `servers/agent-api/src/graphql/schemas/im-integration.ts` 仅 `#` SDL 注释对齐且双写一致，**带双引号 GraphQL Description（含 `wechatQrAuthSession`/`startWechatQrAuth`）逐字不变**；`WechatQrAuthPayload`/`WechatQrAuthStatus`/`startWechatQrAuth`/`wechatQrAuthSession` 类型/字段/枚举/错误白名单形状零变化；`schemas/im-integration.test.ts` 通过；`apps/agent-web/src/graphql/generated/{schema,operations}.ts` 零改动且 `graphql:check` 无需重生成直接通过；无新错误码/事件/REST/WS 契约。
- [ ] **协议与渲染**：`startQrAuth` 使用 `GET /ilink/bot/get_bot_qrcode?bot_type=3`，校验 `response.ok` 与省略/零 `ret`，返回独立 `pollToken` 与 `qrContent`（不产出 `qrImageDataUrl`）；`pollQrAuth` 使用 `GET /ilink/bot/get_qrcode_status?qrcode=<encoded>` + `iLink-App-ClientVersion: 1`，超时 `max(imHttpTimeoutMs, 40_000)`、支持外部 AbortSignal；非 408/429 的 4xx/非零 ret → `FAILED`，408/429/5xx/空体/超时/网络错误 → `PENDING`（`transient:true`；正常 `wait`/`pending` 为 `transient:false`，轮询器对正常 `PENDING` 固定 1000ms、对瞬态错误 500→1000→2000→3000ms 有界退避）；`confirmed` 解析 `baseurl`；服务端通过 `qrcode` 本地编码生成 PNG data URL（`data:image/*` 透传、空/失败不留半成品且抛 `IM_QR_AUTH_NOT_FOUND`），不发起外部 URL 请求；`getUpdates` 既有 35s 超时回归。
- [ ] **后台轮询与租约**：新增 `im:wechat:qr:poll-lease:{qrId}`，TTL `max(60_000, pollTimeoutMs + 20_000)`（默认 60s），`SET NX PX` + Lua 比较续租/释放，请求前续租且 TTL 大于单次在途超时；同一 `qrId` 多副本/并发查询仅一个上游请求（本地注册表 + 租约）；`wechatQrAuthSession` 只读 Redis 缓存 O(1) 返回并懒启动/接续轮询器，不等待上游长轮询；`PENDING` 不降级 `SCANNED`；非终态按 `expiresAt - now` 剩余 TTL 写回（不重置 300s）；终态 TTL 60s 并清空 `qrContent`/`qrImageDataUrl`（并清内部 `pollToken`）；终态不可覆盖；旧格式缺 `pollToken` 读侧收敛 `EXPIRED + IM_QR_AUTH_EXPIRED` 不抛异常；后台循环脱离请求级日志/工作区/trace ALS 上下文（`runWithFreshLogContext`/`runWithoutRequestContext`/OTel root），高频细节 debug、不逐轮开 span。
- [ ] **确认、冲突与凭据**：`confirmed` 必需 `bot_token` 与非空 `external_user_id`，缺字段落 `FAILED + IM_CONNECTIVITY_TEST_FAILED`；确认锁保护 `upsertActiveBinding` 与 `startImWechatRuntime` 只执行一次；凭据明文 JSON 含 `bot_token`/`ilink_bot_id`，`base_url` 仅在确认 `baseurl` 为非空字符串时写入（缺省省略，不写 `null`），整体 AES-256-GCM 加密写成员 `ImUserBinding.wechatCredentialEncrypted` 并更新 `wechatCredentialUpdatedAt`；`ImAppConnection.credentialsEncrypted` 恒空；同 `ilink_user_id` 他人 ACTIVE 或同用户第二 ACTIVE 冲突落 `FAILED + errorCode=IM_BINDING_CONFLICT` 且不覆盖他人绑定/不产生多 ACTIVE；等待期接入停用/删除落 `FAILED + errorCode=Im connection not enabled` 并停止轮询/释放租约；`pollToken`/凭据/`base_url` 零日志、零回显、不入错误提示/GraphQL（`imUserBindings` 仅 `credentialSet`）。
- [ ] **生命周期**：本地 poller 注册表显式区分 `abortReason`（`'shutdown'` / `'connection-disabled'` / `'terminal'`）；`stopImRuntime`（SIGTERM/SIGINT 既有入口）调用 `stopAllPollers()` 以 `'shutdown'` 停止全部本地 QR poller、中止在途请求、释放租约且**不写终态**；接入 WECHAT 停用/删除时调用 `stopPollersForConnection(connectionId)` 以 `'connection-disabled'` 中止在途请求/退避后立即复核接入并将非终态会话收敛 `FAILED + Im connection not enabled`（清展示字段、TTL 60）再释放租约；终态/过期及时释放确认锁/租约/定时器/本地 map，无内存/定时器泄漏。
- [ ] **前端**：`ImWechatQrDialog` 在 `qrImageDataUrl` 存在时展示 `<img>`；`onError`/缺图展示「二维码加载失败，请重新生成」与重新生成入口（不渲染裂图）；仅非终态 `PENDING`/`SCANNED` 保留初始二维码且不卸载节点，终态 `CONFIRMED`/`EXPIRED`/`FAILED` 隐藏并清空二维码展示区；`start` 阶段 `IM_QR_AUTH_NOT_FOUND` →「生成授权二维码失败，请稍后重试」；`FAILED` `IM_CONNECTIVITY_TEST_FAILED` →「授权失败，请重新生成二维码」，`Im connection not enabled` →「IM 接入未启用」，`IM_BINDING_CONFLICT` →「该 IM 账号已绑定其他用户」；全局 `imErrorMessage` 对 `IM_CONNECTIVITY_TEST_FAILED`/`IM_QR_AUTH_NOT_FOUND` 既有映射不变；查询阶段 `IM_QR_AUTH_NOT_FOUND` 仍为「扫码授权会话不存在或无权访问」；保留 2s 轮询、`notifyOnNetworkStatusChange:false`、`qrId` 防旧响应、`CONFIRMED` `onBound` 一次、重新生成清旧状态/旧错误/图片失败态；暗色窄视口无横向溢出、≥12px、有效期 `tabular-nums`；两处旧 `start` 断言已更新且未误改查询/全局映射断言。
- [ ] **测试与回归**：`servers/agent-api` 全量单测（含新增协议/渲染/服务/轮询/生命周期测试、`no-console` 守卫与 schema 双写）`build` 全绿（`agent-api` 无 `lint` 脚本，仅执行 `test` 与 `build`）；`node scripts/sync-observability.mjs --check` 与 `tests/api/src/observability/vendor-consistency.test.ts` 通过；`apps/agent-web` `graphql:check`/`build`/`lint`/`test:unit`/`test:browser` 全绿；`apps/admin-web` `build`/`lint`/`test` 零改动通过；`tests/api` `wechat-qr-binding.test.ts`（`API-WQR1~8`）与 `bot-im-integration.test.ts`（`API-IM4/9/19` 更新不弱化）+ 既有 observability/IM/多租户回归**串行**通过；`tests/e2e` 既有 `im-integration.spec.ts` 回归**串行**通过（API 与 E2E 不并行）。
- [ ] **文档与发布**：本实现方案与独立 API spec 已提交到 `feature/20270102-im-wechat-qr-binding`（主 PR 自动更新）；上游提案两处文字笔误实现阶段顺手修正；领域模型 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`01-聚合与实体.md` 与实现一致并在 PR 描述列出；无 `AGENTS.md` 功能细目追加；无新集合/索引/迁移/环境变量/端口/Stream/其他服务改动（除 `agent-api` 的 `qrcode`/`@types/qrcode` 与 5 份 `log-context.ts` 同步副本）；上线单（先 `agent-api` 后 `agent-web`、回滚、监控、环境变量清单）已核对。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20270102-im-wechat-qr-binding.md]]
- 关联技术提案：[[../proposals/20270102-feat-im-wechat-qr-binding.md]]
- 独立 API 集成测试 spec：[[20270102-feat-im-wechat-qr-binding-api-spec.md]]
- 关联 Issue：[Deliay/z-agent-gear#951](https://github.com/Deliay/z-agent-gear/issues/951)
- 既有 IM 技术提案：[[../proposals/20261225-feat-bot-im-bidirectional-interaction.md]]
- 领域模型：`docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`
- 开发规范：`docs/engineering/common-rules.md`、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/frontend-testing-architecture.md`
