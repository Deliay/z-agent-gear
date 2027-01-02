---
description: 个人微信扫码绑定可靠性修复技术提案（Issue #951）：分离二维码轮询 token 与可展示内容并在服务端渲染二维码图片，修正 iLink 扫码状态查询协议与响应校验，引入按会话单飞的后台状态刷新与超时容错，持久化确认返回的 baseurl，保持 GraphQL 结构不变
type: Permanent
---

# 个人微信扫码绑定二维码展示与状态刷新修复 - 技术提案

**功能名称**：个人微信扫码绑定可靠性修复
**关联 PRD**：[[../../product/draft/20270102-im-wechat-qr-binding.md]]
**关联 Issue**：[Deliay/z-agent-gear#951](https://github.com/Deliay/z-agent-gear/issues/951)
**技术提案版本**：v1.1（修正终态二维码展示口径、统一扫码场景错误码与前端映射、补齐租约 TTL/请求上下文隔离/剩余 TTL 与 4xx 边界）
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-im-wechat-qr-binding`
**领域模型影响**：`docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`（同步扫码授权会话状态机、二维码内容与轮询 token 分离、后台单飞轮询租约、脏字段/超时语义与成员凭据 `base_url` 字段；不新增集合、不改变上下文边界）

> **节点边界**：本提案只写技术设计（协议、架构、契约结论、数据模型、技术决策、非功能与验证边界），不写实现步骤、任务拆解、测试矩阵、上线单与代码级文件改动清单；这些由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

个人微信接入（`WECHAT` / `ILINK_POLLING`）的成员级扫码绑定由 `agent-web` 的 `ImWechatQrDialog`、`agent-api` 的 `WechatQrAuthService` 与 `wechatPlatformClient` 协作完成。当前实现与真实 iLink 协议和交互模型存在以下偏差，导致二维码裂图与扫码确认后状态不推进：

1. **二维码图片被当作可直接加载的图片 URL 使用**：`startQrAuth` 将上游 `get_bot_qrcode` 返回的 `qrcode_img_content` 原样作为 `qrImageDataUrl` 返回；真实 iLink 返回的 `qrcode_img_content` 是 HTTPS 二维码内容链接（如 `https://liteapp.weixin.qq.com/q/...`），不是图片二进制或 `data:image/...`，前端 `<img src>` 无法解码为图片从而裂图；把该链接复制到浏览器可打开，掩盖了协议差异。现有单测把 `qrcode_img_content` mock 成 `data:image/png;base64,AA`，掩盖了真实返回形态。
2. **扫码状态查询协议错误**：`pollQrAuth` 当前使用 `POST /ilink/bot/get_qrcode_status` + JSON body `{ qrcode }`，且未携带 `iLink-App-ClientVersion: 1`；真实 iLink 要求 `GET /ilink/bot/get_qrcode_status?qrcode=<encoded>` 并携带 `iLink-App-ClientVersion: 1`。
3. **响应未校验且静默吞错**：`pollQrAuth` 未检查 `response.ok` 与 `json.ret`，当请求返回 404/405 或错误体时未命中状态分支，尾行无条件返回 `PENDING`，导致授权会话永远停留在等待扫码直到 300s 过期；`startQrAuth` 对缺失 `ret` 的响应也按失败处理（`json.ret !== 0`）与上游可能省略 `ret` 的事实不符。
4. **长轮询超时与前端高频轮询冲突**：iLink `get_qrcode_status` 是长轮询接口，等待扫码时上游可能挂起约 35s；`platformFetch` 默认超时 `10s`，`pollQrAuth` 的 `catch` 将 `TimeoutError` 转为 `FAILED`，`WechatQrAuthService.getSession` 随即将会话永久标记为 `FAILED`；同时前端每 2s 轮询一次，既可能触发多个并发长轮询，也会因单次超时误判失败。
5. **轮询 token 与展示内容未分离**：`StoredQrSession.qrContent` 直接保存 `json.qrcode`（上游轮询 token）并同时作为前端展示文本；若后端将展示内容改为二维码图片或二维码 URL，必须保留原始 `json.qrcode` 作为 `pollToken`，否则会把 `liteapp.weixin.qq.com` URL 误传给状态查询接口。
6. **确认返回字段不完整**：`confirmed` 响应中的 `baseurl` 未解析/持久化；凭据 JSON 当前只有 `bot_token` / `ilink_bot_id`，与 `WechatCredentialPayload` 的 `base_url` 字段不对齐。

上述问题共同导致个人微信扫码绑定不可用。该修复只涉及 `agent-api` 的 IM 扫码授权链路、`agent-web` 扫码弹窗呈现与领域模型文档同步，不改变其他 IM 平台、绑定/解绑权限与其他业务语义。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 二维码可直接展示与扫描 | 服务端将上游返回的二维码内容（URL 或 `data:image/*`）转换为可直接渲染的图片 data URL；前端弹窗展示可扫描二维码，无裂图；轮询 token 仅保留在服务端会话存储中 |
| G2 | 符合真实 iLink 扫码协议 | `startQrAuth` 使用 `GET get_bot_qrcode?bot_type=3`；`pollQrAuth` 使用 `GET get_qrcode_status?qrcode=<encodeURIComponent(pollToken)>` 并携带 `iLink-App-ClientVersion: 1`；对 `response.ok` 与缺失/非零 `ret` 正确校验 |
| G3 | 扫码确认后状态可靠推进 | 扫码后进入 `SCANNED`，手机确认后进入 `CONFIRMED` 且只执行一次绑定 upsert 与运行时启动；弹窗与绑定列表及时更新 |
| G4 | 长轮询与超时容错 | 状态查询 HTTP 超时大于服务端长轮询挂起时间；超时/瞬时网络错误视为等待 `PENDING` 而非 `FAILED`；按会话单飞轮询，前端读取缓存状态，不产生并发上游请求风暴 |
| G5 | 确认字段完整持久化 | 确认响应解析 `baseurl` 并以 `base_url` 字段随 `bot_token` / `ilink_bot_id` 一并加密保存；凭据不回显、不入日志 |
| G6 | 契约与隔离零回归 | `contracts/im-integration.graphql` 类型与字段形状不变（仅语义注释对齐）；扫码会话按 `userId + tenantId` 隔离；其他 IM 平台与通知/路由能力无回归 |

### 1.3 范围

**在范围内**

- `servers/agent-api` 个人微信 IM 平台客户端（扫码申请/状态查询协议适配、响应校验、超时语义、`baseurl` 解析）。
- `servers/agent-api` 个人微信扫码授权服务与会话缓存（`StoredQrSession` 引入内部 `pollToken`、二维码图片渲染、后台单飞轮询与租约、确认状态机与绑定写入、绑定冲突错误语义）。
- `servers/agent-api` `ImUserBinding.wechatCredentialEncrypted` 凭据 JSON 增量写入 `base_url`（无 Mongoose schema 字段变更）。
- `servers/agent-api` GraphQL 错误/日志语义对齐（不改变 GraphQL schema 字段形状）。
- `apps/agent-web` 个人微信扫码弹窗的二维码图片展示、加载失败降级、状态推进与刷新（保留既有轮询查询与 qrId 防串会话逻辑）。
- 依赖：`agent-api` 增加轻量二维码图片渲染依赖（见 §6.2）。
- 领域模型同步：`docs/knowledges/domain/F0-常驻Bot/**`。
- 既有单测/API/浏览器测试断言随协议修正（测试用例矩阵由下游实现方案展开）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单（下游「实现方案」节点负责）。
- 不新增数据库集合、字段索引或迁移；不改变 `ImAppConnection` / `ImUserBinding` / `BotImChannelBinding` 等集合结构。
- 不改变个人微信接入配置、成员解绑、通知出站、消息收发 `getupdates` 长轮询、频道路由、IM 审批、Bot 会话映射等既有行为。
- 不改变其他 IM 平台（Slack / 飞书 / QQ / 企业微信）的绑定、回调、发送与测试能力。
- 不新增个人微信手工凭据配置、不新增绑定方式、不修改 GraphQL schema 类型/字段/枚举/输入形状、不新增事件类型或通知类别。
- 不改造前端全局轮询基础设施或 UI 设计系统；不改变 GraphQL 字段命名与现有页面入口。
- 不在本提案展开 `base_url` 对既有 `sendmessage` / `getupdates` 基址解析的行为变更（本次仅确保确认返回的 `baseurl` 不丢失并按凭据结构持久化；是否用于后续出站寻址由后续需求评估）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        Dialog["ImWechatQrDialog<br/>展示二维码图片/状态/有效期<br/>每 2s 查询会话状态<br/>qrId 防旧响应串会话"]
        List["IM 集成绑定列表<br/>CONFIRMED 后刷新本人绑定"]
    end

    subgraph API["servers/agent-api"]
        GQL["GraphQL im-integration<br/>startWechatQrAuth / wechatQrAuthSession"]
        QRService["WechatQrAuthService<br/>会话创建/读取/状态机<br/>只读缓存 → 快速返回"]
        Poller["按会话单飞后台轮询器<br/>poll-lease 租约持有者<br/>循环查询上游并写会话状态"]
        Renderer["二维码图片渲染模块<br/>二维码内容 → PNG data URL"]
        Client["wechatPlatformClient<br/>GET get_bot_qrcode<br/>GET get_qrcode_status + 协议头<br/>响应校验/超时语义/baseurl"]
        Binding["ImUserBindingService<br/>upsertActiveBinding<br/>加密凭据含 base_url"]
        Runtime["startImWechatRuntime<br/>按 bindingId 启动消息轮询"]
    end

    subgraph Store["存储与运行时"]
        Redis[("Redis<br/>im:wechat:qr:{qrId} 会话<br/>im:wechat:qr:poll-lease:{qrId} 租约<br/>im:wechat:qr:lock:{qrId} 确认锁")]
        Mongo[("MongoDB<br/>ImAppConnection / ImUserBinding")]
    end

    ILINK["个人微信 iLink<br/>get_bot_qrcode / get_qrcode_status"]

    Dialog -->|"GraphQL 轮询"| GQL
    Dialog -->|"GraphQL mutation"| GQL
    GQL --> QRService
    QRService --> Redis
    QRService -->|"确保轮询器已启动（无租约时）"| Poller
    QRService -->|"startQrAuth 后启动"| Poller
    Poller -->|"acquire/renew/release 租约"| Redis
    Poller -->|"GET status"| Client
    Client -->|"HTTPS"| ILINK
    QRService -->|"startQrAuth"| Client
    Client -->|"qrContent + pollToken"| QRService
    QRService -->|"本地渲染二维码内容"| Renderer
    Renderer -->|"data:image/png;base64"| QRService
    Poller -->|"CONFIRMED 时写入"| Binding
    Binding --> Mongo
    Poller -->|"启动消息轮询"| Runtime
    List --> GQL
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + TypeScript strict + Vite + Apollo Client v4 | 既有栈；仅调整扫码弹窗呈现与图片加载失败降级，不新增状态库 |
| 后端 | Node.js 24+ + TypeScript strict + Express 5 + GraphQL Yoga + Mongoose | 既有栈；修改个人微信平台客户端、扫码授权服务与 QR 图片渲染 |
| 缓存 | Redis（ioredis） | 既有 `im:wechat:qr:{qrId}` 会话与 `im:wechat:qr:lock:{qrId}` 确认锁；新增按会话轮询租约 `im:wechat:qr:poll-lease:{qrId}` |
| 数据库 | MongoDB | 无 schema/索引/迁移变更；`ImUserBinding.wechatCredentialEncrypted` 加密 JSON 增加可选 `base_url` |
| 二维码渲染 | Node.js 二维码编码库（`qrcode`，服务端生成 PNG data URL） | 新增 `agent-api` 运行时依赖；纯本地编码，不访问外部 URL（见 §6.2） |
| 上游协议 | 个人微信 iLink HTTPS API | `GET /ilink/bot/get_bot_qrcode?bot_type=3`、`GET /ilink/bot/get_qrcode_status?qrcode=<encoded>` + `iLink-App-ClientVersion: 1` |
| 观测 | pino 结构化日志 + OTel | 复用既有 logger；后台轮询器日志含组件字段与脱敏原因，不含 token/凭据/完整响应 |

### 2.3 模块划分

```mermaid
flowchart LR
    CLIENT["wechatPlatformClient<br/>协议适配与响应归一"] --> CONTRACT["ImQrStartResult / ImQrPollResult<br/>含 pollToken 与 baseUrl"]
    CONTRACT --> QR["WechatQrAuthService<br/>会话状态机 + 单飞委托"]
    RENDER["QR 图片渲染模块<br/>内容识别与 PNG 编码"] --> QR
    QR --> STORE["Redis 会话/租约/确认锁"]
    QR --> POLLER["QR 后台轮询器<br/>单飞循环与退避"]
    POLLER --> CLIENT
    POLLER --> BIND["确认绑定写入<br/>加密凭据 + 冲突语义"]
    BIND --> RUNTIME["成员消息轮询启动"]
    QR --> GQL["GraphQL 查询/变更<br/>payload 投影"]
    GQL --> DIALOG["ImWechatQrDialog<br/>图片渲染/状态/降级"]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `wechatPlatformClient`（扫码部分） | 封装 iLink 扫码申请与状态查询协议；归一状态、确认字段与错误语义 | `GET` + query 参数 + `iLink-App-ClientVersion: 1`；`response.ok` 与 `ret` 校验（兼容省略 `ret`）；状态查询超时 ≥ 40s；超时/瞬时错误返回非终态 `PENDING` 语义；解析 `bot_token`/`ilink_bot_id`/`ilink_user_id`/`nickname`/`baseurl`；**不负责生成二维码图片**（仅返回原始 `qrContent` 与内部 `pollToken`） |
| QR 图片渲染模块 | 将上游二维码内容转换为弹窗可直接展示的图片 data URL | 纯本地渲染能力，由 `WechatQrAuthService` 调用；若内容已是 `data:image/*` 透传；否则把二维码内容字符串编码为 PNG data URL；空内容/编码失败返回可映射错误；不请求上游 URL |
| `WechatQrAuthService` | 管理扫码会话生命周期、所有者校验、后台轮询启动、二维码渲染调用、确认绑定与终态收敛 | 接收客户端原始 `qrContent` 与 `pollToken` 后调用渲染模块生成 `qrImageDataUrl`；`StoredQrSession` 显式区分 `pollToken`（内部）与 `qrContent`/`qrImageDataUrl`（展示）；`getSession` 只读 Redis 并懒启动轮询器；终态清空展示字段且幂等；旧格式会话兼容降级 |
| QR 后台轮询器 | 持有租约的单一后台循环：调用上游、更新缓存、确认落库 | 租约 `SET NX PX` + 续租/释放 Lua，TTL `max(60s, pollTimeoutMs + 20s)`；循环条件与停止域名（终态/过期/接入停用）；超时/瞬时错误退避后继续；非终态按剩余 TTL 写回；进程崩溃租约自然过期由下次查询接续；显式脱离请求级 ALS 并支持 AbortSignal 中止 |
| 确认绑定写入 | 在确认成功后只写当前成员绑定并启动运行时 | 复用 `ImUserBinding.wechatCredentialEncrypted` 加密 JSON 增加 `base_url`；保留 `upsertActiveBinding` 与 `IM_BINDING_CONFLICT` 唯一约束；确认只执行一次 |
| GraphQL 投影层 | 向发起用户返回会话状态与二维码展示数据 | `WechatQrAuthPayload` 形状不变；仅 `PENDING` 返回 `qrContent`/`qrImageDataUrl`（`SCANNED`/终态均返回 `null`）；终态返回 `errorCode`；不透出 `pollToken` |
| `ImWechatQrDialog`（前端） | 展示二维码图片与状态、处理失败/过期重试、成功回调刷新列表 | 保留 2s 轮询与 `notifyOnNetworkStatusChange:false`；图片 `onError` 降级；仅在非终态 `PENDING`/`SCANNED` 阶段沿用初始二维码展示且不卸载节点，进入终态 `CONFIRMED`/`EXPIRED`/`FAILED` 后隐藏/清空二维码展示区（与既有 `!terminal` 渲染一致）；扫码场景专用错误文案映射（`IM_CONNECTIVITY_TEST_FAILED` →「授权失败，请重新生成二维码」，`start` 阶段 `IM_QR_AUTH_NOT_FOUND` →「生成授权二维码失败，请稍后重试」，不改全局 `imErrorMessage`）；旧 `qrId` 响应过滤 |

## 3. API 契约设计

### 3.1 GraphQL schema（`contracts/im-integration.graphql` 与手写 schema）

**结论：schema 类型、字段、枚举、输入与 operation 选择集均无增删改；错误码白名单不新增条目；仅字段语义注释对齐。**

| 契约项 | 现有定义 | 本次语义口径 |
|---|---|---|
| `WechatQrAuthStatus` | `PENDING` / `SCANNED` / `CONFIRMED` / `EXPIRED` / `FAILED` | 状态只能由服务端真实平台结果推进；`PENDING`/`SCANNED` 为非终态；`CONFIRMED`/`EXPIRED`/`FAILED` 为终态，终态后不再变化 |
| `WechatQrAuthPayload.qrId` | `ID!` | 扫码授权会话标识，由服务端生成；按 `userId + tenantId` 绑定归属 |
| `WechatQrAuthPayload.status` | `WechatQrAuthStatus!` | 会话当前状态 |
| `WechatQrAuthPayload.qrContent` | `String` | 展示/兜底用的二维码内容（上游 `qrcode_img_content`，通常是二维码内容链接）；**不再返回内部轮询 token**；仅 `PENDING` 返回，其余状态为 `null` |
| `WechatQrAuthPayload.qrImageDataUrl` | `String` | 可直接用于 `<img src>` 的图片 data URL（`data:image/png;base64,...`）；服务端由二维码内容渲染；仅 `PENDING` 返回，其余状态为 `null` |
| `WechatQrAuthPayload.expiresAt` | `String!` | ISO 8601 过期时间（创建后 300 秒） |
| `WechatQrAuthPayload.errorCode` | `String` | 终态失败/过期的脱敏原因码：`IM_QR_AUTH_EXPIRED` / `IM_BINDING_CONFLICT` / `IM_CONNECTIVITY_TEST_FAILED` / `Im connection not enabled`（等待期间接入被停用/删除时沿用既有白名单文案，前端映射「IM 接入未启用」）；`IM_QR_AUTH_NOT_FOUND` 作为会话不存在/非本人或 `startWechatQrAuth` 申请失败时的 GraphQL 错误，不写入终态 `payload.errorCode` |
| `startWechatQrAuth(appConnectionId)` | `WechatQrAuthPayload!` | 仅当前用户可调用；校验接入属于当前租户、平台为 `WECHAT`、未删除且已启用；成功后创建会话并启动单飞轮询器；上游申请失败/返回不完整或二维码渲染失败抛出既有 `IM_QR_AUTH_NOT_FOUND`，弹窗在 `start` 阶段对该错误做扫码专用提示「生成授权二维码失败，请稍后重试」（不改变会话查询的全局映射） |
| `wechatQrAuthSession(qrId)` | `WechatQrAuthPayload!` | 仅发起用户可读；仅从 Redis 读取并投影状态，不等待上游长轮询；会话不存在或不属于当前用户/租户抛出 `IM_QR_AUTH_NOT_FOUND`（前端仍映射「扫码授权会话不存在或无权访问」）；过期时返回 `EXPIRED` + `IM_QR_AUTH_EXPIRED` |

**OpenAPI / 其他对外契约**：无新增 REST/OpenAPI 接口；不新增 SSE/WebSocket/Socket.IO 事件；不新增通知事件或 Outbox 载荷字段。

**内部平台客户端契约（`ImPlatformClient` 扫码子集）**：

| 类型/字段 | 口径 |
|---|---|
| `ImQrStartResult.ok / errorCode` | 申请成功需同时具备内部轮询 token 与可展示二维码内容；上游非 `ok` 或非零 `ret` 或缺少必要字段返回失败，由服务层映射 `IM_QR_AUTH_NOT_FOUND` |
| `ImQrStartResult.qrContent` | 对服务层暴露的二维码内容（上游 `qrcode_img_content`），由 `WechatQrAuthService` 调用 QR 图片渲染模块生成展示图片；不承担轮询职责 |
| `ImQrStartResult.pollToken` | 上游 `json.qrcode`，**仅服务层内部保存**，不进入 GraphQL payload、不出现在前端、不写日志 |
| `ImQrStartResult.qrImageDataUrl` | **不由平台客户端产出**：平台客户端只返回原始 `qrContent`；二维码图片 data URL 统一由 `WechatQrAuthService` 调用渲染模块生成并写入会话（上游直接返回 `data:image/*` 时渲染模块透传） |
| `ImQrPollResult.status` | `PENDING` / `SCANNED` / `CONFIRMED` / `EXPIRED` / `FAILED`；超时/瞬时网络异常映射为 `PENDING`（非终态），显式平台拒绝映射为 `FAILED` |
| `ImQrPollResult.botToken / ilinkBotId / externalUserId / displayName / baseUrl` | `CONFIRMED` 时返回上游确认字段；`baseUrl` 对应上游 `baseurl`，缺省为 `null` |

### 3.2 上游 iLink 扫码协议契约

| 环节 | 请求 | 响应与校验 |
|---|---|---|
| 申请二维码 | `GET {baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3` | 校验 `response.ok` 且 `ret` 缺失或为 `0`；解析 `qrcode` 为内部轮询 token、`qrcode_img_content` 为二维码内容；任一缺失视为失败 |
| 查询扫码状态 | `GET {baseUrl}/ilink/bot/get_qrcode_status?qrcode=<encodeURIComponent(pollToken)>`，请求头 `iLink-App-ClientVersion: 1` | 校验 `response.ok` 且 `ret` 缺失或为 `0`；HTTP 超时取 `max(imHttpTimeoutMs, 40_000)` 以覆盖服务端约 35s 长轮询挂起；状态映射见下 |
| 状态归一 | — | `confirmed`/`confirm` → `CONFIRMED`（解析 `bot_token`、`ilink_bot_id`、`ilink_user_id`、`nickname`、`baseurl`）；`scaned`/`scanned` → `SCANNED`；`expired`/`expire` → `EXPIRED`；`failed`/`error` → `FAILED`；其他 → `PENDING` |
| 错误语义 | — | `TimeoutError`/`AbortError`、网络错误、HTTP 408/429/5xx、空/不可解析响应 → 非终态 `PENDING`（后台轮询按退避继续）；**除 `408`/`429` 外的其他 `4xx`（如 400/401/403/404/405）** 或 `ret` 为非零值 → 显式拒绝 `FAILED`（`IM_CONNECTIVITY_TEST_FAILED` 语义）；`ret` 缺失或为 `0` 视为成功（兼容省略 `ret` 的响应）；不把超时写为会话终态 |

### 3.3 事件与错误码

**事件**：不新增领域事件、通知事件或流通道。扫码轮询为请求内读缓存 + 按会话后台单飞循环，不向 Redis Stream 入队。

| 错误码 / 原因码 | 来源 | 语义 | 前端呈现 |
|---|---|---|---|
| `IM_QR_AUTH_NOT_FOUND` | GraphQL 错误（既有白名单） | 会话不存在、已过期清理、非发起用户/跨租户；或 `startWechatQrAuth` 上游申请/二维码渲染失败 | 会话查询/轮询：既有映射「扫码授权会话不存在或无权访问」；`start` 阶段扫码专用提示「生成授权二维码失败，请稍后重试」（不改全局映射） |
| `IM_QR_AUTH_EXPIRED` | GraphQL 错误或 `payload.errorCode`（既有白名单） | 会话超过 300s 或上游返回 expired | 「二维码已过期，请重新生成」 |
| `IM_BINDING_CONFLICT` | `payload.errorCode`（既有白名单） | 确认的 `ilink_user_id` 已 `ACTIVE` 绑定其他用户 | 「该 IM 账号已绑定其他用户」 |
| `IM_CONNECTIVITY_TEST_FAILED` | `payload.errorCode`（既有白名单） | 上游显式拒绝/失败、确认字段不完整或绑定写入意外失败 | **扫码场景专用映射**：「授权失败，请重新生成二维码」（由 `ImWechatQrDialog` 在扫码场景映射；**不改变全局 `imErrorMessage` 对管理员连通性测试的固定映射「连通性测试失败，请检查接入配置」**） |
| `Im connection not enabled` | `payload.errorCode`（既有白名单文案） | 等待期间接入被停用/删除 | 既有 `imErrorMessage` 映射「IM 接入未启用」，并展示重新生成/关闭入口 |
| `IM_QR_AUTH_GENERATE_FAILED`（内部日志原因，不新增契约错误码） | 服务端日志/内部映射 | 二维码图片编码失败/上游内容缺失，对外仍收敛为 `IM_QR_AUTH_NOT_FOUND` | 同 `start` 阶段扫码专用提示「生成授权二维码失败，请稍后重试」 |

- GraphQL 错误白名单与 `contracts/im-integration.graphql` 头部保持一致，不新增未登记错误文本；`payload.errorCode` 使用既有白名单内的错误码/文案值。全局 `imErrorMessage` 对 `IM_CONNECTIVITY_TEST_FAILED` 保持「连通性测试失败，请检查接入配置」不变；扫码弹窗对扫码场景的 `IM_CONNECTIVITY_TEST_FAILED` 与 `start` 阶段 `IM_QR_AUTH_NOT_FOUND` 做专用提示，`Im connection not enabled` / `IM_BINDING_CONFLICT` / `IM_QR_AUTH_EXPIRED` 沿用既有映射。
- 原 `WechatQrAuthService.getSession` 确认冲突直接抛 `IM_BINDING_CONFLICT` 的路径改为在会话中落 `FAILED + errorCode=IM_BINDING_CONFLICT` 并由 `wechatQrAuthSession` 正常返回（避免后台轮询器无法向已返回的请求抛错，且弹窗可稳定展示冲突原因）；`startWechatQrAuth` 自身失败仍按既有错误抛出。

### 3.4 鉴权与多租户边界

| 边界 | 设计 |
|---|---|
| GraphQL 鉴权 | `startWechatQrAuth` / `wechatQrAuthSession` 均走既有 `run(context, ...)` 鉴权，取当前 `auth.userId` / `auth.tenantId`；未登录返回既有 `Not authenticated` |
| 会话归属 | `im:wechat:qr:{qrId}` 内保存 `userId` + `tenantId` + `appConnectionId`；读取时必须同时匹配当前 `userId` 与 `tenantId`，不匹配统一 `IM_QR_AUTH_NOT_FOUND`，不泄露存在性 |
| 接入校验 | `startWechatQrAuth` 按 `{_id: appConnectionId, tenantId, deletedAt: null}` 查接入，校验 `platform === 'WECHAT'` 与 `enabled === true`；不存在 `Im connection not found`，平台不符 `IM_NOT_SUPPORTED`，停用 `Im connection not enabled`（沿用既有错误口径） |
| 后台轮询器隔离 | 轮询器只按会话内 `appConnectionId`/`tenantId` 重新读取接入；接入被停用/删除时终止轮询并落 `FAILED` + `errorCode=Im connection not enabled`（沿用既有白名单文案，前端映射「IM 接入未启用」），不写租户级凭据 |
| 绑定写入归属 | 确认时只写 `session.userId` + `session.tenantId` 对应成员的 `ImUserBinding`；`upsertActiveBinding` 保留唯一约束与同 `externalUserId` 他人 `ACTIVE` 的 `IM_BINDING_CONFLICT` 拒绝；凭据加密写 `wechatCredentialEncrypted`，严禁写 `ImAppConnection.credentialsEncrypted` |
| 凭据展示 | GraphQL 仅返回 `ImUserBinding.credentialSet: Boolean!`；`qrImageDataUrl` 仅 `PENDING` 向发起用户返回；`pollToken` 不出服务端；管理员无成员扫码会话/凭据读取入口 |
| 日志脱敏 | 沿用 observability `REDACT_PATHS`；新增轮询器日志只记录 `qrId`/`userId`/`tenantId`/`connectionId`/脱敏原因码，不记录 `pollToken`、`bot_token`、`base_url` 原文、请求头或完整响应体 |

## 4. 数据模型

### 4.1 数据库（MongoDB）

**结论：无集合、字段、索引或迁移变更。**

| 集合 | 既有字段 | 本次数据口径变化 |
|---|---|---|
| `ImAppConnection` | `platform` / `mode` / `enabled` / `deletedAt` 等 | 不变；`WECHAT` 的 `credentialsEncrypted` 仍恒为空 |
| `ImUserBinding` | `wechatCredentialEncrypted`（AES-256-GCM 密文）、`wechatCredentialUpdatedAt`、`wechatCursor` 等 | 无 schema 变更；`wechatCredentialEncrypted` 解密后的明文 JSON 在既有 `bot_token`、`ilink_bot_id` 基础上增加可选 `base_url`（上游 `confirmed.baseurl`，缺省不写或为 `null` 由实现统一；不新增索引、不参与查询）；既有读取方只取所需字段保持兼容 |

### 4.2 缓存（Redis）

| Key | 类型 | TTL | 变更与说明 |
|---|---|---|---|
| `im:wechat:qr:{qrId}` | String(JSON `StoredQrSession`) | 创建 300s；非终态更新按剩余 TTL（`max(1, expiresAt - now)`）写回，不重置 300s；终态收敛写 60s | 字段：`userId`、`tenantId`、`appConnectionId`、`status`、`qrContent`（对外展示的二维码内容，`qrcode_img_content`）、`qrImageDataUrl`（服务端渲染/透传的图片 data URL）、**`pollToken`（内部轮询 token，来自 `json.qrcode`，永不投影到 GraphQL）**、`expiresAt`、`errorCode`；终态时清空 `qrContent`/`qrImageDataUrl`（之后不再使用）；过期后语义上返回 `EXPIRED` |
| `im:wechat:qr:poll-lease:{qrId}` | String(token) | `max(60_000, pollTimeoutMs + 20_000)`（`pollTimeoutMs = max(imHttpTimeoutMs, 40_000)`；默认 60s），每轮发请求前续租 | **新增**：按扫码会话的后台单飞轮询租约；`SET NX PX` 获取，持有者用随机 token 以 Lua 比较并续租，终态/过期/退出时比较删除；租约 TTL 始终大于单次在途长轮询超时，防止高 `imHttpTimeoutMs` 配置下在途请求期间租约过期导致双轮询；防止多副本/并发请求重复拉取上游；进程崩溃后租约自然过期，下一次 `wechatQrAuthSession` 读取或 `start` 可重新接管 |
| `im:wechat:qr:lock:{qrId}` | String(token) | 30s | 既有确认锁保留：在确认绑定/启动运行时阶段做第二道幂等保护（即使轮询租约切换也不会重复 upsert/重复启动） |

**一致性口径**：

- 会话状态写入以 Redis 单文档覆盖，轮询器为唯一非终态推进写方；GraphQL 读接口不写状态（除过期兜底收敛与懒启动租约外）；非终态写入必须使用 `expiresAt - now` 剩余 TTL，避免轮询续期把会话延长超过 300s 有效期。
- 终态（`CONFIRMED` / `EXPIRED` / `FAILED`）一旦写入不再被轮询器覆盖；轮询器每轮写入前读取最新会话状态，发现已终态或已有其他持有者/过期即退出；终态清空 `qrContent`/`qrImageDataUrl`，前端在终态不展示二维码。
- 旧版本部署遗留的会话 JSON 若缺少 `pollToken`：读取时按不可继续轮询处理并收敛为 `EXPIRED` + `IM_QR_AUTH_EXPIRED`（或直接提示重新生成），不抛未捕获异常；300s 内自然消失。

### 4.3 扫码授权会话状态机

```mermaid
stateDiagram-v2
    [*] --> PENDING: startWechatQrAuth 创建会话<br/>保存 pollToken + 展示二维码 + 启动后台轮询
    PENDING --> PENDING: 上游返回 pending / 长轮询超时 / 瞬时网络错误<br/>（保持等待，退避重试）
    PENDING --> SCANNED: 上游返回 scaned/scanned
    SCANNED --> SCANNED: 上游返回 pending / 超时 / 瞬时错误
    PENDING --> EXPIRED: 超过 expiresAt 或上游 expired
    SCANNED --> EXPIRED: 超过 expiresAt 或上游 expired
    PENDING --> FAILED: 上游显式拒绝/失败 / 接入停用
    SCANNED --> FAILED: 上游显式拒绝/失败 / 接入停用
    PENDING --> CONFIRMED: 上游 confirmed 且绑定写入成功
    SCANNED --> CONFIRMED: 上游 confirmed 且绑定写入成功
    PENDING --> FAILED: confirmed 但字段不完整 / 绑定冲突
    SCANNED --> FAILED: confirmed 但字段不完整 / 绑定冲突
    CONFIRMED --> [*]
    EXPIRED --> [*]
    FAILED --> [*]
```

- `payload.errorCode` 在 `EXPIRED` 时为 `IM_QR_AUTH_EXPIRED`；在 `FAILED` 时为 `IM_BINDING_CONFLICT`、`IM_CONNECTIVITY_TEST_FAILED` 或 `Im connection not enabled`（具体以发生原因为准）。
- `SCANNED` 阶段 GraphQL 投影仍不返回二维码字段（`null`），前端沿用初始二维码展示，避免弹窗内二维码卸载；进入终态（`CONFIRMED`/`EXPIRED`/`FAILED`）后组件隐藏二维码展示区且服务端已清空展示字段。
- 会话在 `CONFIRMED` 后仅保留 60s 供前端补齐查询；之后自然过期。

## 5. 技术实现方案（核心技术设计，不展开实现步骤）

### 5.1 二维码内容与轮询 token 分离及图片渲染

- **职责分离与渲染归属**：平台客户端 `startQrAuth` 只产出两个不同字段——`pollToken`（上游 `json.qrcode`）仅用于后续 `get_qrcode_status?qrcode=` 查询；`qrContent`（上游 `qrcode_img_content`）作为可扫描内容；**二维码图片渲染由 `WechatQrAuthService` 调用独立纯渲染模块完成，平台客户端不生成图片、不产出 `qrImageDataUrl`**。`StoredQrSession` 同时保存展示图片与 `pollToken`，`toPayload` 只投影 `qrContent` 与 `qrImageDataUrl`，绝不投影 `pollToken`。
- **渲染策略**：`WechatQrAuthService` 将 `qrContent` 交给 QR 渲染模块：
  - 若已是 `data:image/...`（兼容 fake/历史形态）直接作为 `qrImageDataUrl` 透传；
  - 若为普通字符串（真实 iLink 的 HTTPS 二维码内容链接），使用轻量二维码编码库在进程内生成 PNG 并转为 `data:image/png;base64,...`；编码内容就是该字符串本身，服务端不请求该 URL，避免 SSRF 与外部渲染依赖；
  - 若二维码内容为空或编码失败，`WechatQrAuthService.start` 失败并抛出既有 `IM_QR_AUTH_NOT_FOUND`，不创建半成品会话；弹窗 `start` 阶段对该错误做扫码专用提示「生成授权二维码失败，请稍后重试」，不改变会话查询接口的既有映射。
- **前端展示**：`ImWechatQrDialog` 仅在 `qrImageDataUrl` 存在时渲染 `<img>`；新增图片加载失败（`onError`）状态，失败时展示「二维码加载失败，请重新生成」与重新生成入口，不显示浏览器裂图；二维码内容文本保留展示但仅作兜底/说明，不替代图片；**仅在非终态 `PENDING`/`SCANNED` 阶段沿用初始二维码且不卸载节点；进入终态 `CONFIRMED`/`EXPIRED`/`FAILED` 后隐藏/清空二维码展示区**（与既有 `!terminal` 渲染及 PRD §4.2 安全口径一致）；扫码场景状态失败时对 `IM_CONNECTIVITY_TEST_FAILED` 专用映射「授权失败，请重新生成二维码」，对 `Im connection not enabled` 沿用既有映射「IM 接入未启用」，不修改全局 `imErrorMessage` 对管理员连通性测试的文案；轮询响应仍按 `qrId` 匹配过滤旧会话。

### 5.2 状态刷新解耦：会话单飞后台轮询 + 前端读缓存

- **读路径**：`wechatQrAuthSession` 只读取 Redis 会话并投影状态；若会话非终态、未过期且没有持有者，则尝试获取 `im:wechat:qr:poll-lease:{qrId}` 并在获取成功时异步启动/接续后台轮询循环，然后立即返回当前缓存状态（不等待上游 35s 长轮询）。前端保持每 2s 轮询一次，响应为 O(1) Redis 读，不产生请求堆积。
- **写路径（轮询器）**：持有租约的单一循环执行「查询上游状态 → 校验/归一 → 更新会话」：
  - 上游返回 `pending`、长轮询超时、瞬时网络错误或 5xx：保持当前非终态（`PENDING`/`SCANNED` 不被降级），按短退避（如 1s 起，避免快速空轮询自旋）继续下一轮，直至会话过期或达到 300s TTL；
  - 上游返回 `scanned`：写入 `SCANNED`，保留展示字段供前端沿用；
  - 上游返回 `expired` 或发现 `expiresAt <= now`：写入 `EXPIRED` + `IM_QR_AUTH_EXPIRED`，清空展示字段；
  - 上游返回显式失败/拒绝或校验失败：写入 `FAILED` + `IM_CONNECTIVITY_TEST_FAILED`；
  - 接入在等待期间被停用/删除：写入 `FAILED` + `Im connection not enabled`（沿用既有白名单错误码），停止轮询并释放租约；
  - 上游返回 `confirmed`：校验 `bot_token` 与 `external_user_id` 必需字段（缺失则 `FAILED` + `IM_CONNECTIVITY_TEST_FAILED`），在确认锁保护下调用 `upsertActiveBinding` 写入含 `bot_token`/`ilink_bot_id`/`base_url` 的加密凭据并启动成员消息轮询，成功后写入 `CONFIRMED`、清空展示字段并停止轮询；若 `upsertActiveBinding` 抛 `IM_BINDING_CONFLICT`，写入 `FAILED` + `IM_BINDING_CONFLICT` 并停止轮询，不覆盖他人绑定；
  - 非终态写回会话时按 `expiresAt - now` 设置剩余 TTL（不重置 300s）；终态写 60s；每轮发请求前检查租约并按 `max(60_000, pollTimeoutMs + 20_000)` 续租/校验最新状态；接入被停用/删除或会话已终态则停止并释放租约。轮询循环不因单次异常退出；未捕获异常必须记录结构化日志并收敛会话状态，避免悬挂的非终态会话等到 300s。
- **单飞与多副本**：同一 `qrId` 在多副本/并发轮询下最多一个持有者拉取上游；租约 token 随机生成并以 Lua 比较续租/释放，防止误删其他持有者租约。租约 TTL 始终大于单次在途长轮询超时（`max(60_000, pollTimeoutMs + 20_000)`），避免高 `imHttpTimeoutMs` 配置下在途请求期间租约过期产生双轮询；持有者进程崩溃时租约在 TTL 后过期，下一次 `wechatQrAuthSession` 查询（仍在前端 2s 轮询中）或 `start` 可重新接管继续查询，不依赖常驻 Worker 进程。
- **请求上下文隔离与关闭中断**：后台轮询循环可由 GraphQL 请求（`startWechatQrAuth` / `wechatQrAuthSession`）触发，必须在启动时显式脱离请求级 AsyncLocalStorage（不继承请求的 `requestId`/`trace_id`/`workspaceContext` 等上下文，仅使用会话字段 `qrId`/`userId`/`tenantId`/`connectionId` 构造轮询器日志上下文），避免单次请求上下文污染整段最长 5 分钟的后台轮询；每个轮询器持有 `AbortController`，在进程关闭、测试收尾、会话终态/过期/接入停用时中止在途的长轮询请求（不透支连接池/定时器），中止作用域仅为该请求，不把中止误写为会话 `FAILED`。
- **生命周期**：服务关闭时停止本实例持有的轮询循环、触发 `AbortSignal` 中止在途请求并释放租约（不等待上游长轮询，超时/中断按瞬时错误处理，不写终态）；启动时无需扫描并恢复历史会话，因会话 TTL 仅 300s 且由读路径懒接续。
- **并发与幂等**：轮询租约保证上游查询单飞；确认锁 + `upsertActiveBinding` 唯一索引保证绑定写入与运行时启动只执行一次；终态写入后轮询器检查到终态直接退出，重复 `getSession` 只读返回同一结果。

### 5.3 协议与容错边界汇总

| 情形 | 处理语义 |
|---|---|
| `get_bot_qrcode` HTTP 非 ok / 非零 `ret` / 缺少 `qrcode` 或 `qrcode_img_content` / 二维码渲染失败 | `startQrAuth` 失败 → GraphQL 错误 `IM_QR_AUTH_NOT_FOUND`；弹窗 `start` 阶段显示「生成授权二维码失败，请稍后重试」；不创建会话、不展示裂图 |
| `get_bot_qrcode` 响应省略 `ret` | 按成功处理（兼容省略 `ret` 的真实响应） |
| `get_qrcode_status` HTTP 除 `408`/`429` 外的其他 `4xx`（如 400/401/403/404/405）或非零 `ret` | 显式协议拒绝 → `FAILED`（`IM_CONNECTIVITY_TEST_FAILED`）；记录脱敏日志（含状态码，不含响应体原文） |
| `get_qrcode_status` 超时（服务端 hold 35s） | HTTP 超时 ≥40s；仍超时则视为 `PENDING`，不写终态、不停止轮询 |
| `get_qrcode_status` 网络错误 / 5xx / 408 / 429 | 视为瞬时错误，保持非终态并退避重试；仅当会话到期才收敛 `EXPIRED` |
| `get_qrcode_status` 响应空体/不可解析 | 视为瞬时/协议异常：不静默成功，也不直接判失败导致误伤；保持当前状态并按退避重试，连续失败可记 warn 日志（不写终态） |
| `confirmed` 缺少 `bot_token` 或 `external_user_id` | 不能完成绑定 → `FAILED` + `IM_CONNECTIVITY_TEST_FAILED` |
| `confirmed` 返回 `baseurl` | 以 `base_url` 字段加密保存到成员凭据 JSON；缺失不阻断确认（写 null/省略） |
| 确认时账号已绑定他人 | `FAILED` + `IM_BINDING_CONFLICT`；不覆盖他人绑定，前端展示冲突原因并允许重新生成 |
| 会话到期（300s） | 读路径/轮询器收敛 `EXPIRED` + `IM_QR_AUTH_EXPIRED`，清空二维码展示 |
| 接入在等待期间被停用/删除 | 轮询器写 `FAILED` + `errorCode=Im connection not enabled`（既有白名单文案），停止轮询并释放租约；前端按既有映射展示「IM 接入未启用」与重新生成/关闭入口 |
| 多副本并发读/泄漏轮询 | 租约保证单飞；前端读缓存不触发上游请求；租约过期后自动恢复 |
| 旧格式会话（无 `pollToken`） | 视为不可继续，按过期/失效处理并引导重新生成，不抛异常 |

### 5.4 凭据与 base_url 持久化设计

- `WechatCredentialPayload` 保持现有 snake_case 透传：`bot_token`、`ilink_bot_id`、`base_url`（由 `confirmed.baseurl` 映射）。
- 确认时将实际存在的字段序列化为 JSON 后经既有一层 `encrypt`（AES-256-GCM / `CREDENTIAL_ENCRYPTION_KEY`）写入 `ImUserBinding.wechatCredentialEncrypted`；`wechatCredentialUpdatedAt` 同步更新；不在任何日志、错误或 GraphQL 返回中回读/回显。
- 既有读取方（回复发送、通知适配器、消息轮询）只读取其需要的 `bot_token`（及 `ilink_bot_id`），对新增可选 `base_url` 向后兼容；本次不改变这些读取方的寻址行为。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 二维码展示方式 | 后端渲染二维码内容为图片 data URL | 前端引入二维码库渲染 / 直接把内容链接给 `<img>` | **A（后端渲染，兼容上游直接返回 data URL）** | 保持既有 GraphQL `qrImageDataUrl` 语义与前端简单展示；客户端无需新增 QR 渲染依赖；服务端只做离线编码，不访问二维码链接；便于统一处理空内容/失败与协议兼容 |
| 状态刷新架构 | 前端轮询直接触发上游长轮询（仅加大超时） | 后端按会话单飞 + 后台轮询，前端读缓存 | **B** | 避免前端 2s 轮询与 35s 长轮询冲突、并发请求堆积与超时误判；GraphQL 请求快速返回；多副本下通过 Redis 租约保证上游单飞；进程重启可由读路径懒接续，无需新增独立 Worker |
| 超时/瞬时错误语义 | 视为 `FAILED` 结束会话 | 视为非终态 `PENDING` 继续等待/重试 | **B** | 真实 iLink 长轮询会挂起约 35s，且网络偶发抖动不应迫使用户重新生成二维码；只有明确拒绝/过期/冲突才是终态失败 |
| 轮询 token 与展示内容 | 继续复用同一字段 `qrContent` | 会话内部新增 `pollToken`，展示字段只对外暴露二维码内容/图片 | **B** | 防止把 `liteapp.weixin.qq.com` 二维码 URL 误传给 `get_qrcode_status`；`pollToken` 不泄露给前端/日志 |
| 确认字段与 `baseurl` | 丢弃 `baseurl` | 加密凭据 JSON 增加可选 `base_url` | **B** | 上游确认响应携带的基础地址不丢失；以既有加密明文 JSON 扩展字段实现，无 DB schema/索引变更、无迁移，对既有读取方向后兼容 |
| 确认冲突暴露方式 | `getSession` 抛 GraphQL 错误 | 会话 `FAILED` + `payload.errorCode=IM_BINDING_CONFLICT` | **B** | 后台轮询器无法向已返回的请求抛错；终态会话可稳定携带原因，前端按既有错误映射展示并入终态，行为可复现且不泄露内部细节 |
| 扫码错误码呈现 | 复用全局 `imErrorMessage` 全部文案 | 全局映射不变，扫码弹窗对 `IM_CONNECTIVITY_TEST_FAILED` 与 `start` 阶段 `IM_QR_AUTH_NOT_FOUND` 做扫码专用提示；接入停用沿用 `Im connection not enabled` | **B** | 全局 `imErrorMessage` 对 `IM_CONNECTIVITY_TEST_FAILED` 固定服务管理员连通性测试文案，普通成员扫码失败复用会误导；同时保留既有白名单错误码 `Im connection not enabled`，避免回归 |
| 并发确认控制 | 仅依赖轮询租约 | 轮询租约 + 既有确认锁 + `upsertActiveBinding` 唯一约束 | **B** | 租约防上游重复查询，确认锁与唯一约束防绑定/运行时重复写入，多层兜底且兼容既有实现 |
| 二维码渲染依赖 | 自研二维码编码 | 引入成熟轻量 `qrcode` 包 | **B** | 二维码编码细节不宜自研；纯 JS 本地编码可生成 PNG data URL，依赖小且无网络访问 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 新增依赖 | `agent-api` 增加二维码编码库（建议 `qrcode` 及其类型） | 仅在 `agent-api` 运行时用于扫码弹窗二维码图片渲染；不引入前端新依赖、不引入原生编译依赖；需锁定版本并通过许可检查 |
| 既有配置 | `config.imHttpTimeoutMs`、`config.imWechatApiBaseUrl`、`config.imWechatMaxActivePollers` | 状态查询超时 `pollTimeoutMs = max(imHttpTimeoutMs, 40_000)` 覆盖 35s 长轮询；后台轮询租约 TTL 取 `max(60_000, pollTimeoutMs + 20_000)`，在途请求前续租；不新增环境变量；`imWechatMaxActivePollers` 约束消息轮询并发而非扫码短会话轮询 |
| Redis 依赖 | 既有 Redis 连接与 Lua `eval` 能力 | 新增单飞租约键与释放/续租 Lua；不新增 Redis 实例或 Stream |
| 上游协议约束 | iLink 扫码接口实际方法与请求头固定 | `get_qrcode_status` 必须 `GET` + query `qrcode` + `iLink-App-ClientVersion: 1`；`get_bot_qrcode` 保持 `GET ?bot_type=3`；不得依赖 `POST`/JSON body 的旧实现兼容 |
| 安全约束 | 凭据/轮询 token 零日志、零回显；QR 渲染不发起外链请求 | 保留 observability 脱敏规则；二维码内容仅编码不请求；会话按 `userId+tenantId` 隔离 |
| 契约约束 | GraphQL 类型/字段/枚举/输入与错误白名单形状不变 | `contracts/im-integration.graphql` 只做字段语义注释对齐（`qrContent` 不返回轮询 token、`qrImageDataUrl` 始终为可直接展示的 data URL），由下游契约更新步骤落地 |
| 兼容性约束 | 旧格式扫码会话（旧代码写入 Redis 的 300s 会话） | 无 `pollToken` 时按失效/过期收敛并引导重新生成，不抛未处理异常；回滚后旧代码按原逻辑运行，不读取新字段 |
| 可观测性约束 | 结构化 pino 日志、统一 `logger.child({ component: 'im-binding' })` | 后台轮询器显式脱离请求级 AsyncLocalStorage 并以会话上下文（`qrId`/`userId`/`tenantId`/`connectionId`）记录日志，不继承请求 `requestId`/`trace_id`/`workspaceContext`；支持 `AbortSignal` 在关闭/测试收尾时中止在途中止；不打印请求头/响应体/token/凭据；高频轮询细节用 debug，终态/失败用 info/warn |

## 7. 项目结构影响（模块级）

**结论：涉及 `agent-api` 的 IM 个人微信扫码链路、`agent-web` 的扫码弹窗与领域模型文档；无跨服务协议变更、无新服务/新集合。**

```text
servers/agent-api/
└── src/services/im/                # 个人微信扫码平台客户端、扫码授权服务、轮询/二维码渲染模块
└── src/graphql/                    # 复用既有 WechatQrAuthPayload 投影与 resolver 错误处理

apps/agent-web/
└── src/components/settings/       # ImWechatQrDialog 二维码展示与失败降级、状态表达式不变

contracts/
└── im-integration.graphql          # 仅语义注释对齐（形状不变；下游契约步骤更新）

docs/
├── product/draft/                  # 本需求 PRD
├── engineering/proposals/          # 本提案
└── knowledges/domain/F0-常驻Bot/   # 领域模型同步（扫码会话状态/租约/凭据字段）
```

- 不修改 `servers/controller-api`、`servers/cloud-controller`、`servers/admin-api`、`packages/agent-controller`、通知适配器、其他 IM 平台适配器与数据库模型定义。
- 具体文件列表与改动顺序由下游「实现方案」节点展开。

## 8. 非功能需求

### 8.1 性能

- `wechatQrAuthSession` 查询为单次 Redis 读 + JSON 投影，不等待上游长轮询，P95 响应应保持在既有 IM GraphQL 查询水平；前端 2s 轮询不放大为多并发上游请求。
- 上游 `get_qrcode_status` 每会话同一时刻最多 1 个在途请求（多副本由租约保证）；单个会话 300s 生命周期内最多约 9 次长轮询（每次最长 ~35s），无请求风暴。
- 二维码渲染为同步/轻量编码（单次 PNG 编码毫秒级），仅在 `startQrAuth` 与重新生成时执行，不影响轮询路径。
- 后台轮询器在会话终态/过期/进程关闭时及时退出并清理定时器与租约，无内存与定时器泄漏。

### 8.2 安全

- 会话归属严格按 `userId + tenantId` 校验；非本人/跨租户统一 `IM_QR_AUTH_NOT_FOUND`；`pollToken` 只存服务端 Redis，不进入 GraphQL、前端、日志与错误信息。
- `bot_token`、`ilink_bot_id`、`base_url` 仅加密存储于成员 `ImUserBinding.wechatCredentialEncrypted`，永不明文回显；不写入租户级 `ImAppConnection.credentialsEncrypted`；管理员无成员凭据读写入口。
- 二维码渲染只对上游返回的字符串做本地编码，不发起 HTTP 请求，无 SSRF；`data:image/png` 由服务端生成，不接受前端传入内容。
- 后台轮询器日志遵守 observability 契约脱敏名单，不记录请求头/响应体/凭据/轮询 token；错误码使用既有白名单避免内部细节外泄。
- 轮询租约使用随机 token 与 Lua 比较释放/续租，防止多副本误删租约；确认锁保留防重复绑定与运行时启动。

### 8.3 可观测性

- 复用 `logger.child({ component: 'im-binding' })` 结构化日志：
  - `info`：扫码会话创建、确认成功（含 `bindingId` 脱敏标识）、进入终态/过期；
  - `warn`：上游显式拒绝、确认字段不完整、绑定冲突、接入停用导致的终止、未预期异常（错误对象进 `err` 字段，不拼接消息）；
  - `debug`：后台轮询每轮结果与退避（高频细节不在 info 刷屏）。
- 日志字段只包含 `qrId`、`userId`、`tenantId`、`connectionId`、脱敏 `errorCode`、`status`、`durationMs` 等；不打印 `pollToken`、`bot_token`、`base_url` 原文、请求头/响应体。
- 可沿用既有 GraphQL/HTTP 请求 span；后台轮询循环不逐轮创建高基数 span（高频轮询只在会话生命周期节点记录日志与状态），避免观测通道放大。

### 8.4 兼容性、可靠性与可访问性

- 前端无需新增依赖或改动查询字段；既有 `ImWechatQrDialog` 测试与浏览器布局约束（无横向溢出、暗色主题、窄屏）继续满足；二维码图片加载失败展示可读提示而非裂图。
- 服务崩溃/重启时租约在 TTL（默认 60s，最高 `pollTimeoutMs + 20s`）后自动失效，读路径接续轮询；前端仅感知短暂等待（继续 `PENDING`），不会误判失败。
- 进入终态后二维码展示区隐藏/清空（与 PRD §4.2 安全口径一致）；扫码失败按 `IM_CONNECTIVITY_TEST_FAILED` 专用文案、`Im connection not enabled` 既有文案展示。
- 旧会话/滚动升级兼容：缺少 `pollToken` 的旧会话按过期/失效收敛，用户重新生成即可。
- 不改变其他平台、通知、路由与权限行为；GraphQL 类型形状不变，前端 codegen 无需变更（仅测试断言随语义更新）。

## 9. 测试策略（分层落点，不展开用例矩阵）

- 平台客户端协议层：使用真实形态响应（二维码 URL 字符串、省略 `ret`、错误 HTTP 状态含除 `408`/`429` 外其他 `4xx`、超时、`confirmed + baseurl`）断言 HTTP 方法、query 参数、`iLink-App-ClientVersion: 1` 请求头、响应校验与超时/瞬时错误语义（超时不得转成 `FAILED`）；客户端不产出二维码图片字段。
- 扫码授权服务与缓存层：覆盖 `pollToken`/展示内容分离、服务层二维码图片渲染/透传与失败收敛、单飞租约（TTL 大于在途超时）与多副本恢复、请求级 ALS 脱离与关闭 AbortSignal 中止、非终态写回剩余 TTL、确认只写一次（含冲突 `FAILED+errorCode` 与接入停用 `FAILED+Im connection not enabled`）、超时保持 `PENDING`、过期/接入停用/旧格式会话收敛、`base_url` 加密持久化。
- GraphQL API 层：`startWechatQrAuth` / `wechatQrAuthSession` 鉴权、租户/用户隔离、`PENDING` 返回图片 data URL 与非 `PENDING` 不返回二维码字段、终态 `errorCode` 透传（含 `Im connection not enabled`）、错误白名单不变。
- 前端层：`ImWechatQrDialog` 图片渲染与 `onError` 失败降级、非终态 `PENDING → SCANNED` 不卸载二维码并在进入终态 `CONFIRMED` 后隐藏二维码展示区且触发 `onBound`、旧 `qrId` 响应过滤、轮询瞬时错误不置终态；扫码场景 `IM_CONNECTIVITY_TEST_FAILED` 专用文案、`Im connection not enabled` 既有文案与 `start` 阶段生成失败文案断言（不改全局 `imErrorMessage`）；窄屏/暗色无横向溢出在浏览器层验证。
- 具体用例矩阵、测试命令与实现步骤由下游「实现方案」节点展开。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] Contract 语义注释对齐评审通过（GraphQL 类型形状不变）
- [ ] 领域模型已同步更新（`docs/knowledges/domain/F0-常驻Bot/**`）
- [ ] 个人微信扫码弹窗展示可直接扫描的二维码图片，不再裂图
- [ ] `get_qrcode_status` 按真实协议（GET + query + `iLink-App-ClientVersion: 1`）调用并校验响应
- [ ] 扫码确认后状态推进为 `SCANNED` → `CONFIRMED`，绑定写入只执行一次并刷新绑定列表
- [ ] 长轮询超时/瞬时错误保持 `PENDING`，不误判 `FAILED`；后台单飞避免并发请求堆积
- [ ] 确认响应 `baseurl` 以 `base_url` 加密持久化于成员凭据
- [ ] 过期、平台拒绝、绑定冲突、非本人访问、接入停用与旧格式会话均有明确语义
- [ ] 进入终态（`CONFIRMED`/`EXPIRED`/`FAILED`）后不展示二维码；扫码场景错误文案正确（`IM_CONNECTIVITY_TEST_FAILED` →「授权失败，请重新生成二维码」、`Im connection not enabled` →「IM 接入未启用」、`start` 阶段 `IM_QR_AUTH_NOT_FOUND` →「生成授权二维码失败，请稍后重试」），全局 `imErrorMessage` 对管理员连通性测试的映射不变
- [ ] 后台轮询租约 TTL 大于状态查询超时、非终态写回保持剩余 TTL、后台循环脱离请求级 ALS 并支持关闭中断
- [ ] 其他 IM 平台、通知、路由与成员凭据隔离零回归

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20270102-im-wechat-qr-binding.md]]
- 关联 Issue：[Deliay/z-agent-gear#951](https://github.com/Deliay/z-agent-gear/issues/951)
- 既有 IM 技术提案：[[20261225-feat-bot-im-bidirectional-interaction.md]]
- 领域模型：`docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`
- 开发规范：`docs/engineering/common-rules.md`、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`
