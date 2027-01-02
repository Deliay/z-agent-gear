---
description: 绑定 QQ 官方机器人时移除不存在的 Bot Secret 必填项，仅保留 App ID 与 App Secret，并保证 Webhook 回调校验按 QQ 官方规范自动完成
type: Permanent
---

# QQ 官方机器人接入仅使用 App ID 与 App Secret

**功能名称**: QQ 官方机器人接入移除 Bot Secret 必填项
**PRD 版本**: v1.0
**创建日期**: 2027-01-02
**作者**: ZeroAsh Agent
**关联 Issue**: [Deliay/z-agent-gear#952](https://github.com/Deliay/z-agent-gear/issues/952)

> 本方案只描述产品行为与验收口径，不包含技术实现方式。技术设计见 [[../../engineering/proposals/20270102-fix-im-qq-remove-bot-secret.md]]。

## 一、背景与目标

### 1.1 背景

在「IM 应用接入」中新增或编辑 QQ 官方机器人接入时，当前界面要求用户填写 **App ID**、**App Secret** 与 **Bot Secret** 三个凭据，且三者均为必填。但 QQ 开放平台官方文档只提供 **AppId** 与 **AppSecret** 两个应用凭据，并不存在独立的「Bot Secret」。

这一误解来自 QQ 官方文档在不同接口中对同一密钥的不同命名：获取应用访问令牌（App Access Token）的请求字段叫 `clientSecret`，Webhook 回调验签示例把同一个应用密钥称为 `botSecret`。系统错误地把两者当成两个独立凭据，导致：

1. **用户无法按官方文档完成配置**：用户从 QQ 开放平台只能拿到 App ID 与 App Secret，却被迫再填一个不存在的 Bot Secret，只能重复填写或随意填写，配置过程困惑且容易出错。
2. **真实能力实际上只依赖两个凭据**：机器人主动发消息、连接 WebSocket 网关以及获取访问令牌只使用 App ID 与 App Secret，Bot Secret 并不参与这些真实调用。
3. **Webhook 回调校验存在额外门槛与偏差**：
   - 用户未手工填写「回调公钥」时，系统不会自动根据 App Secret 计算公钥，导致 QQ Webhook 回调验签直接失败，机器人收不到平台事件。
   - 系统用于 QQ 回调签名校验的密钥派生方式与 QQ 官方规范不一致，即使填了 App Secret 也可能无法通过官方回调校验。
4. **配置界面与实际能力不一致**：页面上显示已配置 Bot Secret，但该值在大多数链路中并不使用，误导用户以为它是必需且独立的安全凭据。

上述问题最终表现为：用户按官方文档填写 App ID 与 App Secret 后仍无法顺利保存接入，或保存后在 QQ 官方回调地址校验 / 事件回调阶段持续失败。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 凭据模型与 QQ 官方一致 | 绑定 QQ 官方机器人只要求 App ID 与 App Secret，不再出现或要求 Bot Secret |
| G2 | 保存与编辑流程可用 | 新建 QQ 接入只需填写 App ID 与 App Secret 即可成功保存；编辑既有接入可正常保存、切换启用状态与轮换凭据 |
| G3 | Webhook 回调校验开箱可用 | 未手工配置回调公钥时，系统自动使用 App Secret 按 QQ 官方规范完成回调地址校验与事件签名校验，无需用户额外填写公钥 |
| G4 | 既有配置平滑兼容 | 已保存的历史 QQ 接入（含历史 Bot Secret 或历史回调公钥）升级后仍可正常使用与编辑，无需用户重新创建接入或手工迁移数据 |
| G5 | 契约与领域模型一致 | QQ 凭据说明、领域模型文档与自动化验证口径同步更新，不再出现「QQ 需要 Bot Secret」的过期描述 |

### 1.3 成功标准

| 指标 | 目标 |
|---|---|
| QQ 接入新建时必填凭据数量 | 仅 App ID、App Secret 两个；页面不再出现 Bot Secret |
| 按 QQ 官方文档填写 App ID + App Secret 新建 QQ 接入 | 100% 保存成功并可正常发起连接测试 |
| 未填写回调公钥的 QQ Webhook 接入收到 OpCode 13 地址校验请求 | 100% 返回正确的 `plain_token` 与签名 |
| 未填写回调公钥的 QQ Webhook 接入收到平台事件 | 使用 App Secret 自动派生的公钥验签通过；签名/时间戳非法请求仍被拒绝 |
| 既有含 Bot Secret 的历史 QQ 接入 | 不迁移数据即可继续收发与编辑；运行时兼容回退读取历史 Bot Secret |
| 文档与契约中关于 QQ 需要 Bot Secret 的描述 | 0 处残留 |

## 二、用户分析

### 2.1 目标用户

- **租户管理员**：在「IM 应用接入」中配置 QQ 官方机器人，需要按 QQ 开放平台提供的 App ID 与 App Secret 完成接入，并能通过连接测试、配置回调地址。
- **已接入 QQ 机器人的租户管理员**：升级前已填写过 App Secret 与 Bot Secret（甚至手工填写回调公钥），希望升级后接入继续可用，编辑页不出现陌生必填项，也不需要重新申请或重新配置。
- **工作区成员（间接用户）**：通过 QQ 与 Bot 对话、接收审批通知；需要 QQ 侧事件能正常进入系统、消息能正常回复，不因回调验签失败而失联。

### 2.2 用户场景

| 场景 | 用户角色 | 目标 | 痛点 |
|---|---|---|---|
| 租户管理员首次绑定 QQ 官方机器人 | 租户管理员 | 按 QQ 开放平台后台显示的 App ID 与 App Secret 填完即可保存 | 页面强制多填一个官方平台找不到的 Bot Secret |
| 管理员只填了 App ID 与 App Secret，未填可选的「回调公钥」 | 租户管理员 | 配置 QQ Webhook 回调地址后立即可用 | 系统提示验签失败/401，怀疑自己漏填了公钥 |
| 管理员按 QQ 官方文档配置回调地址校验（OpCode 13） | 租户管理员 | 回调地址校验一次通过 | 校验响应签名错误或为空，回调地址保存失败 |
| 管理员按 QQ 官方规范把 App Secret 作为验签密钥 | 租户管理员 | 平台事件被正确验签并进入对话 | 系统派生密钥的方式与 QQ 官方规范不一致，合法事件被判签名无效 |
| 存量 QQ 接入升级后打开编辑页 | 租户管理员 | 直接保存名称/开关等配置，不被迫重新填写已移除字段 | 担心旧 Bot Secret 是否导致保存失败或必须重填 |
| 存量 QQ 接入轮换 App Secret | 租户管理员 | 新 App Secret 立即用于取令牌、Webhook 验签与回调校验 | 旧公钥缓存/旧密钥残留导致部分链路仍用旧密钥 |

## 三、功能需求

### 3.1 功能概述

将 QQ 官方机器人的接入凭据收敛为 QQ 开放平台实际提供的 **App ID** 与 **App Secret**：移除 Bot Secret 的展示与必填校验；QQ Webhook 回调签名校验与回调地址校验统一使用 App Secret，并在未手工配置回调公钥时按 QQ 官方规范自动从 App Secret 派生公钥；同时对历史已保存的 Bot Secret 做只读兼容，不要求用户迁移。

### 3.2 核心规则口径

| 规则维度 | 产品口径 |
|---|---|
| **QQ 接入凭据** | 必填项仅为 **App ID**（公开配置）与 **App Secret**（加密凭据）；不再要求、也不在新建/编辑表单中展示 Bot Secret |
| **回调公钥** | 「回调公钥（Ed25519）」保留为可选项：填写时优先使用用户填写的公钥；留空时由系统使用 App Secret 按 QQ 官方规范自动派生，不要求用户手工计算或填写 |
| **回调地址校验（OpCode 13）** | 使用 App Secret 按 QQ 官方规范生成签名响应；不再依赖 Bot Secret |
| **事件验签** | 使用「已配置回调公钥」或「由 App Secret 派生的公钥」按 QQ 官方规范校验 `X-Signature-Ed25519` 与时间窗；非法签名、过期时间戳仍拒绝 |
| **密钥派生规范** | 与 QQ Bot API v2 官方规范对齐，从 App Secret 派生 Ed25519 密钥对（含非 ASCII 字符场景）；同一 App Secret 在回调校验与事件验签中必须得到一致结果 |
| **历史数据兼容** | 已保存的 QQ 接入若含历史 Bot Secret，无需迁移：运行时优先使用 App Secret，缺失 App Secret 时回退读取历史 Bot Secret；不因历史数据含 Bot Secret 而导致编辑保存失败 |
| **存量写入边界** | 新建或更新 QQ 接入时不再接受 Bot Secret 作为有效凭据键；历史已存值仅用于只读兼容，不主动迁移、不回显明文 |
| **其他平台** | 其他 IM 平台的凭据要求、表单字段与校验逻辑保持不变 |

### 3.3 功能列表与验收标准

#### 功能点 1：QQ 接入表单仅要求 App ID 与 App Secret

- **描述**:
  - 新建或编辑 QQ 官方机器人接入时，凭据区域只展示 **App Secret** 一个必填凭据输入项，不再出现 Bot Secret 输入项或「Bot Secret 必填」校验提示。
  - 公开配置区域保持 **App ID** 必填、「回调公钥（Ed25519）」可选（并明确留空将自动从 App Secret 派生）、「启用交互按钮」可选。
  - 用户仅填写 App ID 与 App Secret 即可通过表单校验并提交保存。
  - 系统服务端仍作为校验权威：仅提交 App ID 与 App Secret 即可创建/更新成功；任何包含 Bot Secret 凭据键的提交均按「非法凭据键」拒绝，不创建或写入 Bot Secret。
- **用户价值**: 表单字段与 QQ 开放平台实际提供的凭据完全一致，用户可按官方文档一次完成配置。
- **验收标准**:
  - [ ] 新建 QQ 接入时，凭据输入区不出现 Bot Secret 字段，且不填写 Bot Secret 也能提交。
  - [ ] 只填写 App ID 与 App Secret 创建 QQ（Webhook 与 WebSocket 两种接入模式均覆盖）接入成功，已配置凭据列表只包含 App Secret。
  - [ ] 缺少 App ID 时表单提示必填 App ID；缺少 App Secret 时表单提示必填 App Secret；文案不出现 Bot Secret。
  - [ ] 未提交 App Secret（且凭据输入中不含非法凭据键，如凭据列表为空或未提供凭据）或 App Secret 为空白时，表单与服务端均拒绝保存并返回「缺少必填凭据」语义。
  - [ ] 任何包含 Bot Secret 凭据键的接口提交（仅提交 Bot Secret，或同时提交 App Secret 与 Bot Secret）均按「非法凭据键」拒绝（不返回「缺少必填凭据」语义），不创建或写入 Bot Secret。
  - [ ] 编辑既有 QQ 接入时，修改名称、模式或启用状态不要求重新填写 App Secret；轮换 App Secret 后即时生效。

#### 功能点 2：Webhook 回调校验与事件验签统一使用 App Secret

- **描述**:
  - QQ Webhook 回调地址校验（OpCode 13）使用该接入的 App Secret 按 QQ 官方规范派生密钥并生成签名，返回 `plain_token` 与 `signature`；不再读取 Bot Secret。
  - 平台事件回调验签时：
    - 若接入配置了「回调公钥」，使用该公钥校验；
    - 若未配置「回调公钥」，自动使用 App Secret 按 QQ 官方规范派生的公钥校验；
    - 仍校验时间戳窗口，签名错误、缺失签名头或时间戳超出窗口均拒绝并返回未授权。
  - 密钥派生方式修正为 QQ Bot API v2 官方规范；同一 App Secret 派生出的签名与验签公钥在回调响应与事件验签中保持一致。
  - WebSocket 模式与 REST 发消息链路继续只使用 App ID 与 App Secret，行为不变。
- **用户价值**: 用户不用理解 `clientSecret` 与 `botSecret` 的命名差异，也不用手工计算 Ed25519 公钥；完成官方平台回调配置即可收到事件与发送消息。
- **验收标准**:
  - [ ] 未配置回调公钥时，QQ Webhook 收到合法 OpCode 13 请求，返回的 `plain_token` 与签名可通过使用 App Secret 按官方规范派生的公钥验签。
  - [ ] 未配置回调公钥时，携带合法 App Secret 派生签名的平台事件验签通过并进入后续处理。
  - [ ] 已配置回调公钥时，验签优先使用配置的公钥；配置的公钥与签名不匹配时拒绝。
  - [ ] 签名缺失、签名非法或时间戳超出允许窗口时，回调仍返回未授权，不进入事件处理。
  - [ ] 按 QQ Bot API v2 官方规范派生的密钥对与系统派生的签名/验签结果一致；非 ASCII 字符 App Secret 同样正确处理。
  - [ ] 仅配置历史 Bot Secret（缺少 App Secret）的存量接入，在回调地址校验与事件验签路径上仍可回退使用历史 Bot Secret 工作。
  - [ ] 接入显式配置了回调公钥使事件验签通过、但 App Secret 与历史 Bot Secret 均为空/空白时，收到 OpCode 13 回调校验请求按未授权拒绝，不返回成功响应，也不发生内部异常。
  - [ ] 同时存在 App Secret 与历史 Bot Secret 时，统一优先使用 App Secret。
  - [ ] 轮换 App Secret 后，后续回调校验与验签立即使用新 App Secret，不继续命中旧值。

#### 功能点 3：历史 QQ 接入平滑兼容

- **描述**:
  - 升级前已保存的 QQ 接入记录中可能包含历史 Bot Secret 与历史回调公钥；升级后不执行数据迁移，不要求用户重新创建接入。
  - 编辑历史 QQ 接入（修改名称/模式/启用状态、只更新公开配置）时，不因历史记录中存在 Bot Secret 而报错；已配置凭据展示不误导用户认为还需要 Bot Secret。
  - 运行时若历史记录缺少 App Secret 但存在 Bot Secret，则在取令牌、回调校验、事件验签中回退使用历史 Bot Secret；用户后续重新填写 App Secret 后以 App Secret 为准。
  - 连接测试与启用状态在历史接入上保持原有行为，不因移除 Bot Secret 必填而回归。
- **用户价值**: 存量接入升级零操作、不断服；管理员可以按自己的节奏轮换到规范的 App ID + App Secret 配置。
- **验收标准**:
  - [ ] 升级前已保存的同时含 App Secret 与历史 Bot Secret 的 QQ 接入，升级后编辑名称或开关并保存成功，无需重新填写凭据。
  - [ ] 升级前的 QQ Webhook 接入（未配置回调公钥、依赖历史 Bot Secret）升级后 OpCode 13 校验与事件验签继续通过。
  - [ ] 历史记录只含 Bot Secret 时，取访问令牌、发消息、回调校验与验签按回退规则使用 Bot Secret。
  - [ ] 历史接入更新并写入 App Secret 后，后续链路统一使用 App Secret；不再依赖 Bot Secret。
  - [ ] 编辑弹窗不将 Bot Secret 作为 QQ 必填项；列表卡片「已配置凭据」可如实展示历史已存键名徽标（历史 QQ 接入可能包含 Bot Secret 徽标），但不得暴露明文或将历史键作为新接入必填要求。
  - [ ] 其他 IM 平台（Slack、飞书、企业微信、个人微信）的接入配置与凭据校验无回归。

#### 功能点 4：契约、领域模型与验证口径同步

- **描述**:
  - 更新 IM 集成契约中对 QQ 凭据的说明，明确 QQ 仅使用 App ID 与 App Secret，不再出现 Bot Secret 作为凭据的要求。
  - 更新领域模型文档中 QQ 接入凭据口径、Webhook 验签与密钥派生规则，并说明历史 Bot Secret 只读兼容规则。
  - 更新相关自动化验证，使 QQ 接入的凭据约定与官方一致，并覆盖上述验收行为。
- **用户价值**: 后续开发、测试与排障基于一致事实口径，避免再次引入不存在凭据或错误派生方式。
- **验收标准**:
  - [ ] IM 集成契约中 QQ 凭据说明仅列出 App Secret（App ID 属于公开配置）。
  - [ ] 领域模型文档 QQ 凭据范围与验签口径已同步，且标注历史 Bot Secret 只读兼容。
  - [ ] 表单、平台配置、QQ 验签与回调、连接测试及 IM 集成验证同步更新并通过。
  - [ ] 新增覆盖：未配置公钥时自动派生验签、官方规范密钥派生一致性、历史 Bot Secret 回退、轮换 App Secret 后立即生效。

### 3.4 用户操作流程

#### 新建 QQ 官方机器人接入

```mermaid
flowchart TD
    A[打开 IM 应用接入页] --> B[新建接入并选择 QQ]
    B --> C[选择接入模式：Webhook 或 WebSocket]
    C --> D[填写 App ID 与 App Secret]
    D --> E{是否填写可选回调公钥}
    E -->|否| F[提示：留空将自动由 App Secret 派生]
    E -->|是| G[填写自定义回调公钥]
    F --> H[提交保存]
    G --> H
    H --> I{必填项是否完整}
    I -->|否| J[提示缺少 App ID 或 App Secret，保留已填内容]
    I -->|是| K[保存成功，凭据加密存储且不回显]
    K --> L[执行连接测试或复制回调地址到 QQ 开放平台]
    L --> M{QQ 平台回调地址校验 OpCode 13}
    M -->|系统自动用 App Secret 校验通过| N[配置完成，机器人可接收事件]
    M -->|失败| O[展示未授权/配置排查提示，不展示密钥明文]
```

#### 平台事件回调验签

```mermaid
flowchart TD
    A[QQ 平台发送事件回调] --> B[按接入 ID 定位启用的 QQ 接入]
    B --> C{接入是否存在且启用}
    C -->|否| R[拒绝：未授权]
    C -->|是| D[读取回调公钥配置]
    D --> E{是否配置了回调公钥}
    E -->|是| F[使用已配置公钥]
    E -->|否| G[使用 App Secret 自动派生公钥<br/>历史数据缺 App Secret 时回退 Bot Secret]
    F --> H{时间戳在允许窗口内且签名有效}
    G --> H
    H -->|否| R
    H -->|是| I{是否为 OpCode 13 地址校验}
    I -->|是| J[使用 App Secret 派生密钥签名并返回 plain_token 与 signature]
    I -->|否| K[解析事件并进入入站处理]
```

#### 编辑与兼容历史接入

```mermaid
flowchart TD
    A[打开已有 QQ 接入编辑页] --> B[仅展示 App Secret 必填与可选回调公钥]
    B --> C[修改名称/模式/启用状态或轮换 App Secret]
    C --> D{是否填写新的 App Secret}
    D -->|否| E[保留历史凭据，不要求重填]
    D -->|是| F[以新 App Secret 替换并更新凭据时间]
    E --> G[保存成功]
    F --> G
    G --> H[后续回调与令牌获取优先使用 App Secret<br/>缺失时回退历史 Bot Secret]
```

### 3.5 页面/界面描述

| 页面 | 描述 | 关键元素 |
|---|---|---|
| IM 应用接入 → 新建/编辑 QQ 接入弹窗 | 选择 QQ 后，凭据区只显示 App Secret 必填项；公开配置区显示 App ID 必填、回调公钥可选（说明可留空自动派生）、启用交互按钮；不出现 Bot Secret 字段与必填提示 | 接入名称、接入模式（Webhook / WebSocket）、App ID、App Secret、回调公钥（可选，带自动派生说明）、启用交互按钮、保存/取消 |
| IM 应用接入 → 已配置凭据展示 | 列表卡片如实展示已存凭据键名徽标：新接入 QQ 仅显示 App Secret；历史 QQ 接入可能仍显示历史 Bot Secret 已配置徽标（仅表示历史已存，不作为编辑弹窗必填项或新接入要求，不显示任何明文）。新建/编辑弹窗只按当前平台有效凭据要求展示 App Secret 必填项 | 已配置凭据徽标、轮换凭据提示、轮换确认弹窗 |
| QQ Webhook 回调（系统对平台） | 无需用户操作页面；回调地址校验与事件验签失败时对平台返回未授权，不向用户界面暴露密钥、公钥或签名细节 | 回调地址展示、连接测试结果、可读错误提示 |
| 校验失败提示 | 保存时缺必填凭据提示「请填写必填凭据：App Secret」或 App ID 缺失提示；非法凭据键/配置错误沿用现有可读错误提示，不泄露密钥值与内部细节 | 字段级/顶部错误提示 |

### 3.6 异常与边界情况

| 情况 | 预期行为 |
|---|---|
| 只填写 App ID，未填写 App Secret | 表单与服务端均拒绝保存，提示需填写 App Secret；已填写内容保留 |
| 只提交 Bot Secret，不提交 App Secret | 按「非法凭据键」拒绝保存（非「缺少必填凭据」语义）；不得创建无 App Secret 的新接入 |
| 同时提交 App Secret 与 Bot Secret | 仍按「非法凭据键」拒绝保存，不写入 Bot Secret |
| 未提交凭据或 App Secret 为空白（不含 Bot Secret 等非法键） | 按「缺少必填凭据」拒绝保存，提示需填写 App Secret |
| 用户在旧版缓存页面提交 Bot Secret | 服务端不把 Bot Secret 识别为有效凭据键并按非法凭据键拒绝；页面刷新后表单不再展示 Bot Secret |
| 未填写回调公钥 | 系统使用 App Secret 按官方规范自动派生公钥，完成 OpCode 13 响应与事件验签，不要求用户补填 |
| 填写了错误的回调公钥 | 使用用户配置的公钥验签；验签失败返回未授权，不静默回退到 App Secret 派生公钥 |
| 仅配置回调公钥，但 App Secret 与历史 Bot Secret 均为空/空白 | 事件验签可依赖已配置公钥，但 OpCode 13 回调地址校验因缺少可用密钥按未授权拒绝；提示补充 App Secret，不返回成功响应或内部错误 |
| App Secret 含非 ASCII 字符或长度不足 32 字节 | 按 QQ Bot API v2 官方规范派生；结果确定且可复现 |
| App Secret 为空或仅空白 | 视为缺少必填凭据，表单与服务端拒绝；验签/回调响应视为无效配置并拒绝，不抛出内部异常 |
| 签名缺失、签名非法、时间戳超窗 | 回调返回未授权，不进入事件处理，不产生入站事件 |
| 历史接入含 App Secret 与 Bot Secret | 统一使用 App Secret；编辑名称/开关无需重填；不要求删除历史 Bot Secret |
| 历史接入只有 Bot Secret、缺少 App Secret | 运行时回退使用历史 Bot Secret；编辑保存时若仍缺 App Secret，按必填校验提示补充 App Secret；补充后以 App Secret 为准 |
| 历史接入配置了自定义回调公钥 | 验签继续优先使用该公钥；用户可清空该字段以启用自动派生 |
| 轮换 App Secret | 保存后新密钥立即用于取访问令牌、WebSocket 连接、OpCode 13 响应与事件验签；旧密钥不再生效 |
| WebSocket 模式 | 不涉及回调验签与 OpCode 13，但仍只要求 App ID 与 App Secret；连接与收发行为不变 |
| 两种接入模式切换（Webhook ↔ WebSocket） | 已填写 App Secret 保持不重填；模式校验与原行为一致 |
| 多租户场景 | 各租户 QQ 接入凭据、回调地址与验签互不串用；回调仅按本接入 ID 与平台定位，不能读取其他租户凭据 |
| 日志与错误信息 | 任何提示、日志与错误响应均不包含 App Secret、Bot Secret 明文、完整签名或派生私钥 |

## 四、非功能需求

### 4.1 性能要求

- QQ 回调地址校验与事件验签的密钥派生与验签耗时保持在毫秒级，不因新增自动派生引入明显延迟。
- 不引入需持久化的密钥缓存或额外外部依赖；轮换 App Secret 后立即生效。

### 4.2 安全性要求

- App Secret 等凭据继续加密存储、永不回显、不入日志；历史 Bot Secret 仅作为兼容回退读取，不改变加密存储要求。
- 回调验签失败、时间戳超窗、公钥缺失/非法均按未授权拒绝，保持失败关闭（fail-closed）。
- 用户显式配置的回调公钥优先于自动派生；错误公钥不得静默降级为自动派生。
- 不降低现有 IM 接入的租户管理员权限要求、租户隔离与回调接入归属校验。

### 4.3 兼容性要求

- 历史 QQ 接入无需用户迁移或重新创建，既有 App Secret / Bot Secret / 回调公钥配置继续可读可用。
- 历史消息、通知投递、WebSocket 网关与 REST 发消息链路不受影响。
- 其他 IM 平台（Slack、飞书、企业微信、个人微信）行为不变。
- 接入配置与查询的对外行为保持向后兼容，不新增或删除用户可见配置项与返回结构，不破坏既有客户端。

## 五、依赖与约束

### 5.1 依赖

- 依赖 QQ 开放平台官方 App ID / App Secret 凭据体系及 QQ Bot API v2 的 Webhook 验签、OpCode 13 地址校验与 Ed25519 密钥派生规范。
- 依赖现有 IM 接入加密存储、回调路由、连接测试与表单校验能力。

### 5.2 约束

- 不新增 Bot Secret 之外的新凭据字段，也不引入第三方密钥管理服务。
- 不改变 QQ 开放平台接口地址、事件协议与消息发送端点。
- 不修改其他 IM 平台的凭据模型、回调路径与通知适配器行为。
- 历史 Bot Secret 兼容仅作为只读回退存在，不将其重新暴露为新建接入的必填项或推荐配置。

## 六、领域模型同步

本需求涉及 IM 接入聚合 `ImAppConnection` 的凭据口径变化与 QQ 平台验签规则修正，需同步更新 `docs/knowledges/domain`：

- `F0-常驻Bot/01-聚合与实体.md`：QQ 凭据键由 App Secret / Bot Secret 收敛为仅 App Secret；补充 App ID 属公开配置、App Secret 同时用于访问令牌与 Webhook Ed25519 验签/OpCode 13 响应；记录回调公钥可选及留空由 App Secret 按 QQ v2 规范派生的口径；记录历史 Bot Secret 只读兼容回退（不迁移）。
- `F0-常驻Bot/00-上下文概览.md`：更新 QQ 平台接入与验签说明，补充「QQ 官方机器人仅 App ID + App Secret」核心不变量与历史兼容口径。

不改动其他上下文边界、状态机与权限模型，无需更新 `02-上下文地图.md` 与 `00-领域模型库-索引.md` 的结构清单。

## 七、相关文档

- [[../../engineering/proposals/20270102-fix-im-qq-remove-bot-secret.md]] — 技术提案（Issue #952）
- [Issue #952](https://github.com/Deliay/z-agent-gear/issues/952) — 需求来源
- [[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]] — 常驻 Bot 领域模型概览
- [[../../knowledges/domain/F0-常驻Bot/01-聚合与实体.md]] — ImAppConnection 聚合与验签规则
- [[../../engineering/common-rules.md]] — 通用开发规范（Domain Model Sync）
