---
description: Harness 认证优化 API 集成测试 spec——认证状态数据前提（T-API-HAO1~4）与 ACP Auth 全链路零回归基线（API-ACPAUTH1a~3 冻结重跑）的用例清单与断言、环境与数据准备、失败判定
type: Permanent
---

# Harness 认证优化 - API 集成测试 Spec（spec-harness-auth-optimization-api）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**关联契约**: `proposal-harness-auth-optimization-contract.md`（断言口径唯一来源）
**Spec 版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无（测试 spec；被测口径见 `docs/knowledges/domain/50-会话与交互/`）

## 1. 范围

### 1.1 被测对象

本次为纯前端呈现层变更（契约零增量），API 层承载两类判据：**前端交互的数据前提**与**认证能力零回归**。

| 对象 | 契约位置 | 本次动作 |
|---|---|---|
| `Session.authRequired` / `Session.authMethods` | `contracts/agent-session.graphql` | **数据前提断言**（T-API-HAO1~3）：徽标渲染与文案映射所依赖的状态口径 |
| `Mutation.authenticateAcpSession` / `AuthenticateSessionPayload` | 同上 | **数据前提**（T-API-HAO1/4）+ 零回归（API-ACPAUTH1a/1b/1c） |
| `Mutation.logoutAcpSession` | 同上 | **数据前提**（T-API-HAO2）+ 零回归（API-ACPAUTH2） |
| SSE `auth:required` / `auth:changed` | `contracts/agent-session.openapi.yaml` | **数据前提**（T-API-HAO2/4）+ 零回归（API-ACPAUTH1a/2） |
| 鉴权边界（未认证 / 非归属） | contract §3.5 | 零回归（API-ACPAUTH3） |

### 1.2 不在范围

- 悬停/点按/聚焦弹出与收起交互（组件单测 T-HAO-WEB1~8 与 E2E-ACPAUTH1'~3 / E2E-HAO1~2 覆盖）；
- 「未登录 / 已认证」文案本身（纯前端映射，T-HAO-WEB5 静态断言覆盖）；
- admin-api / controller-api / cloud-controller / agent-controller（本次零变更；`acp:authenticate`/`acp:logout` wire 语义随 API-ACPAUTH 基线回归）。

## 2. 环境

### 2.1 前置条件

```bash
# 项目根目录（只允许 Aspire 编排，禁止裸 docker 命令）
aspire start && aspire wait agent-api controller-api admin-api
aspire describe agent-api        # 取 http://localhost:10001
aspire describe controller-api   # 取 http://localhost:35273
```

### 2.2 环境变量（执行 `tests/api` 时注入）

| 变量 | 值 | 必需 |
|---|---|---|
| `API_URL` | `http://localhost:10001/graphql` | ✅ |
| `CONTROLLER_API_URL` | `http://localhost:35273`（**不带** `/graphql`，fake controller Socket.IO 直连） | ✅ |
| `INTERNAL_API_TOKEN` | Aspire 注入值（`createFrontUser` 开户唯一引导） | ✅ |
| `ADMIN_API_URL` | `http://localhost:10003/graphql`（套件共用环境，本 spec 断言不直用） | ⬜ |
| `MONGODB_URI` | `aspire describe mongodb`（DB 断言：`sessions.authRequired/authMethods` 落库核对） | ⬜（T-API-HAO* 可选分支） |

### 2.3 运行命令

```bash
cd tests/api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
pnpm exec vitest run src/agent-api/session-auth.test.ts
```

执行纪律：套件串行（`fileParallelism: false` 既有配置）；与 tests/e2e 不并行；重跑必须从 §2.1 重新拉起 Aspire（`tests/api/AGENTS.md` 测试步骤）。

## 3. 数据准备

| 步骤 | 方式 | 说明 |
|---|---|---|
| 1. 造用户 | `tests/api/src/support/front-users.ts` `createFrontUser()`（`POST /internal/users` + `login`） | 缺 `INTERNAL_API_TOKEN` 时用例**显式报错**不静默跳过 |
| 2. 接入 fake controller | 真实 Socket.IO 注册（`register{key, hostname, version:'2.25.0'}`），应答 `acp:check` / `acp:start:result` / `git:worktree:list:result` / `acp:stopped`（清理） | 与既有 session-auth 夹具同源 |
| 3. 造待认证会话 | fake controller 上行 `acp:auth:required{sessionId, authMethods}` | `AUTH_METHODS` 夹具覆盖三 kind：`env_var`（含 name/description）/ `terminal`（description 指引）/ `agent`（url）；另备 1 个**无 authMethods** 会话（T-API-HAO3） |
| 4. 造认证结果 | fake 回执 `acp:authenticate:result{requestId, success:true}` / `{success:false, error:'…'}` / 不回执（超时分支） | 覆盖成功 / 失败（error 逐字）/ 60s 超时 |
| 5. 造登出结果 | fake 回执 `acp:logout:result{requestId, success:true}` / `{success:false, error:'logout failed'}` | 覆盖登出成功 / 失败 |
| 6. 清理 | 每用例独立用户/会话，结束 `acp:stopped` 归还 | 用例间零共享状态 |

## 4. 用例清单与断言

> 断言文案均**逐字**比对（contract §3.3）。GraphQL 经 `API_URL`，SSE 经 `GET /api/user/stream?token=…`（undici fetch 流式解析 `event: message` 行）。

### 4.1 零回归基线（既有用例，冻结重跑）

| 用例 | 场景 | 断言 |
|---|---|---|
| API-ACPAUTH3 | 未认证 / 非归属人拒绝 | 未认证 → 逐字 `Not authenticated`；他人会话 `authenticateAcpSession`/`logoutAcpSession` → 逐字 `Session not found` |
| API-ACPAUTH1a | 认证引导数据实时出现（GraphQL + SSE），成功后状态翻转 | `session.authRequired=true` 且 `authMethods` 齐备；`authenticateAcpSession` → `{success:true, authRequired:false}`；`session.authRequired=false`；SSE `auth:changed{authRequired:false}` |
| API-ACPAUTH1b | 认证失败 | `{success:false, authRequired:true, error}`，`error` 逐字；`session.authRequired` 保持 true |
| API-ACPAUTH1c | 控制器无回执 → 60s 超时 | `{success:false, authRequired:true, error:'authentication timed out'}` |
| API-ACPAUTH2 | 登出成功 / 失败 | 成功返回 `true` 并重新引导（SSE `auth:required` 附 `authMethods`）；失败抛 GraphQL error（逐字 `logout failed`） |

### 4.2 新增用例（本次数据前提，T-API-HAO）

| 用例 | 场景 | 断言（判据） |
|---|---|---|
| T-API-HAO1 | 认证成功后徽标/入口数据前提 | ① `authenticateAcpSession` 成功后 `session(id)` 回读 `authRequired=false`（徽标「已认证」前提）；② `session.authMethods` **仍非空**且与上行一致（「已认证」徽标与「登出」入口依赖 `authMethods` 非空渲染，契约 §3.1「认证成功后不清除」）；③ 提供 `MONGODB_URI` 时直读 `sessions` 复核落库同口径 |
| T-API-HAO2 | 登出成功后「未登录」数据前提 | ① `logoutAcpSession` 成功后 `session(id)` 回读 `authRequired=true` 且 `authMethods` 非空保留（徽标「未登录」+ 悬停提示框内容数据齐备，契约 §3.1「登出成功后保留」）；② SSE `auth:required` 载荷 `authMethods` 与保留值一致（`{id,kind,name,description,url}` 形态逐字段） |
| T-API-HAO3 | 无认证能力会话（徽标零渲染前提） | `acp:start` 不携带 `authMethods` 的会话：`session(id)` → `authRequired=false`、`authMethods` 为空数组/null（前端「无徽标无浮层」的数据前提，PRD 3.5）；对其调用 `authenticateAcpSession` 不产生状态翻转（`authRequired` 仍 false） |
| T-API-HAO4 | 认证失败原因保留与重试的数据前提 | ① 失败后 SSE `auth:changed{authRequired:true, error:'<逐字>'}` 且 `session.authRequired` 保持 true、`error` 随载荷可回读（提示框「失败原因保留可重试」前提，PRD 3.5）；② 同会话重试成功后 `authRequired` 翻 false（重试路径零退化） |

### 4.3 断言实现提示

- **逐字文案**：`expect(err.message).toBe('Session not found')`（不使用 contains）；`AuthenticateSessionPayload.error` 同口径 `toBe('authentication timed out')`。
- **SSE**：`fetch(`${API_BASE}/api/user/stream?token=…`)` 读 `ReadableStream`，按 `data:` 行 `JSON.parse` 归类 `type`；超时上限 30s。
- **authMethods 形态**：逐字段断言 `{id, kind, name, description, url}`（`kind` 归一口径：未知类型 null，契约 §3.1）。
- **DB 断言**（可选分支）：`MONGODB_URI` 提供时 `sessions.findOne({_id})` 复核 `authRequired`/`authMethods`；缺失时该分支跳过并在标题标注，其余断言必须执行。

## 5. 失败判定

| 判定 | 规则 |
|---|---|
| **用例失败** | 任一断言不满足即失败；错误文案不逐字一致即失败；状态翻转/保留口径偏差即失败 |
| **套件失败** | 4.1 基线任一红 = **认证能力零退化被破坏**（阻断发布）；4.2 任一红 = 前端数据前提不成立（阻断合并） |
| **环境失败** | 缺 `INTERNAL_API_TOKEN` / 服务未就绪 / fake controller 注册超时 → 显式报错终止（不静默 skip、不降级为通过）；重跑须从 §2.1 重建环境 |
| **跳过豁免** | 仅 `MONGODB_URI` 可选分支（DB 复核）允许缺省跳过；跳过必须在报告中显式列出，验收前建议补齐 DB 分支 |
| **不稳定（flaky）** | 一律视为失败处理；禁止重试掩盖（竞态类时序问题按 `common-rules.md` Test Pitfalls 用 fake 延迟变体定位） |

## 6. 与方案文档的映射

| Spec 用例 | 上游方案引用 |
|---|---|
| T-API-HAO1/2/3 | contract §3.1（`authRequired`/`authMethods` 冻结语义）、backend §5.2 实现点 2、frontend §4.3 行为矩阵（徽标翻转/零渲染） |
| T-API-HAO4 | contract §3.2（`auth:changed` 载荷）、frontend §4.3（失败原因保留可重试） |
| API-ACPAUTH1a/1b/1c/2 | contract §3.1/§3.3（认证/登出/超时逐字口径）、backend §5.2 实现点 3（零回归基线） |
| API-ACPAUTH3 | contract §3.5（鉴权与多租户边界） |
| 全部 | qa §3 验收映射（F1~F3 链路）、infra §3.2 API 冒烟（同判据） |

## 7. 相关文档

- 契约：`proposal-harness-auth-optimization-contract.md`
- backend / qa：`proposal-harness-auth-optimization-backend.md`、`proposal-harness-auth-optimization-qa.md`
- 运行规范：`tests/api/AGENTS.md`（Aspire 步骤、env 表、串行纪律）
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（ACP 认证状态、写方唯一、凭据红线）
- 既有测试基线：`tests/api/src/agent-api/session-auth.test.ts`（API-ACPAUTH，#628）
