---
description: Harness 认证优化测试策略——三层测试（单测/API 集成/E2E）总览、PRD 验收标准与用例映射矩阵、测试数据构造与环境要求、零回归清单与出口准则
type: Permanent
---

# Harness 认证优化 - 技术提案（qa）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**关联契约**: `proposal-harness-auth-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无（测试策略文档；领域模型口径已随产品方案节点同步于 `docs/knowledges/domain/50-会话与交互/`）

## 1. 概述

### 1.1 背景

本需求为「提示框触发方式 + 文案」改造，认证能力与契约零变化。测试重心：**新触发交互（悬停/点按/聚焦/收起）的验收覆盖** 与 **既有 ACP Auth 认证闭环的零回归守护**。后端 API 集成测试独立成 spec（`spec-harness-auth-optimization-api.md`），本文为测试策略总览与验收映射。

### 1.2 目标

1. PRD 功能点 1~3 与异常边界（§3.5 九条）逐条有用例映射、可执行可判定；
2. 既有能力（认证引导内容三形态、认证/登出闭环、失败重试、状态实时同步、无需认证会话零展示、工具级登录门控）零回归；
3. 测试环境与数据构造可复现（Aspire + fake controller 上行 `acp:auth:required` / 认证结果回执）。

### 1.3 范围

`apps/agent-web` 组件单测与守卫、`tests/api`（引用 spec）、`tests/e2e`。不做性能压测（悬停浮层为纯客户端交互、零新增请求）。

## 2. 测试策略总览

### 2.1 测试分层（测试金字塔）

```mermaid
flowchart TD
    E2E["E2E（tests/e2e·Playwright）<br/>E2E-ACPAUTH1'~3 / E2E-HAO1~2：悬停弹出全链路 + 点按/键盘 + 零回归"]
    API["API 集成（tests/api·Vitest + fake controller）<br/>T-API-HAO1~4 数据前提 + API-ACPAUTH1a~3 零回归基线"]
    UNIT["单测（Vitest + RTL）<br/>T-HAO-WEB1~8 组件交互 + ui-ux 守卫"]
    E2E --> API --> UNIT
```

| 层 | 工具 | 覆盖重点 | 执行 |
|---|---|---|---|
| 单测-前端 | Vitest + React Testing Library | 不自动弹出/悬停桥/点按/键盘/文案矩阵/终态单调/失败保留 | `cd apps/agent-web && pnpm test` |
| API 集成 | Vitest + fake controller + 真实 Mongo/Redis | `authRequired`/`authMethods` 状态口径（徽标与浮层数据前提）、认证/登出/超时零回归 | 见 spec §2 环境 |
| E2E | Playwright | 悬停/点按/聚焦弹出与收起、认证闭环、登出闭环、零自动弹出 | `cd tests/e2e && pnpm test`（串行，不与 API 套件并行） |

### 2.2 TDD 与执行纪律

- 前端组件测试先行（T-HAO-WEB1 锁定「不自动弹出」）再实现组件（红-绿-重构，`common-rules.md` TDD Workflow）；
- **E2E 与 API 套件串行执行**（共用 Mongo/Redis，禁并行——`common-rules.md` Test Pitfalls）；
- **状态语义演进回填断言**（Test Pitfalls）：既有「认证引导实时出现」断言属旧语义，逐条改写为悬停口径，不留基线腐化；
- 断言可观察行为（DOM 存在性、文案、`aria-*`、`data-*`），禁止断言实现细节（如具体 class 串、内部 state）。

## 3. 验收标准与用例映射

### 3.1 PRD 功能点映射（功能点 1~3）

| PRD 验收标准 | 用例 | 层 |
|---|---|---|
| **F1** 待认证时状态标识显示「未登录」 | T-HAO-WEB5、E2E-ACPAUTH1' | 单测/E2E |
| **F1** 界面任何位置不再出现「需要认证」 | T-HAO-WEB5（静态字面量守卫 + DOM 断言） | 单测 |
| **F1** 认证成功后显示「已认证」（保持现状） | T-HAO-WEB6、E2E-ACPAUTH1' | 单测/E2E |
| **F2** 进入待认证状态不自动弹出提示框 | T-HAO-WEB1、E2E-HAO1 | 单测/E2E |
| **F2** 悬停「未登录」弹出；移出标识与提示框后收起 | T-HAO-WEB2、E2E-ACPAUTH1' | 单测/E2E |
| **F2** 触屏点按弹出、点按浮层外部收起 | T-HAO-WEB3、E2E-HAO1 | 单测/E2E |
| **F3** 提示框展示全部可用认证方式且可直接完成认证 | T-HAO-WEB7（三 kind 形态零退化）、E2E-ACPAUTH1'（env_var 闭环） | 单测/E2E |
| **F3** 认证失败原因可见并可重试；收起后重现仍可见 | T-HAO-WEB7、E2E-HAO2 | 单测/E2E |
| **F3** 认证成功实时变「已认证」且提示框收起；登出后回「未登录」 | T-HAO-WEB6/7、E2E-ACPAUTH2' | 单测/E2E |

### 3.2 异常与边界映射（PRD §3.5）

| 异常/边界 | 用例 | 断言要点 |
|---|---|---|
| 触屏无悬停 | T-HAO-WEB3、E2E-HAO1 | 点按弹出、外部点按收起 |
| 指针移入提示框内部 | T-HAO-WEB2 | 浮层保持打开、表单可填、按钮可点（点击不误关） |
| 认证进行中鼠标移开 | T-HAO-WEB7 | 浮层可收起、mutation 继续、结果实时同步、重开见最新状态 |
| 认证失败 | T-HAO-WEB7、E2E-HAO2 | `error` 保留在浮层（`role="alert"`），重开可见可重试 |
| 认证成功 | T-HAO-WEB6 | 徽标「已认证」、浮层自动收起、不自动重开 |
| 登出成功 | T-HAO-WEB7、E2E-ACPAUTH2' | 徽标回「未登录」、不自动弹出 |
| 提示框靠近屏幕边缘 | T-HAO-WEB8 | `collisionPadding`/`avoidCollisions` 属性断言 + E2E 窄视口不溢出（`scrollWidth-clientWidth ≤ 1`） |
| Agent 未声明认证方式 | T-HAO-WEB8、E2E-ACPAUTH3 | 无徽标、无浮层（零回归） |
| 键盘操作用户 | T-HAO-WEB4、E2E-HAO2 | 聚焦弹出、Tab 可完成操作、Esc 收起回焦 |

### 3.3 零回归清单（既有能力）

| 能力 | 守护用例 |
|---|---|
| 认证方式三形态渲染（env_var 表单 / terminal 指引 / agent 授权链接 + 未知降级） | `SessionAuthCard.test.tsx` 既有断言（回填后）+ T-HAO-WEB7 |
| 认证成功/失败/超时全链路 | T-API-HAO1/4、API-ACPAUTH1a/1b/1c |
| 登出成功/失败闭环 | T-API-HAO2、API-ACPAUTH2 |
| 未认证 / 非归属拒绝（`Not authenticated` / `Session not found`） | API-ACPAUTH3 |
| 认证凭据不回显、提交后清空 | `SessionAuthCard.test.tsx` 既有断言（D8） |
| 顶栏「登出」入口 + 二次确认 | `SessionHeader.test.tsx` 既有断言 + E2E-ACPAUTH2' |
| SSE `auth:required`/`auth:changed` 增量同步 | `SessionView.auth.test.tsx`（回填后）、T-API-HAO4 |
| 会话只读 / 归档 / 分屏等顶栏共存能力 | `SessionHeader.test.tsx` / `SessionHeader.mobile.test.tsx` 既有断言 |
| 工具级登录门控（`AcpAuthGate`/`harness:login`）正交不受影响 | `HarnessLoginNudge`/`HarnessLoginSection` 既有测试（零触碰） |

## 4. 测试数据与环境要求

### 4.1 环境

| 项 | 要求 |
|---|---|
| 编排 | `aspire start && aspire wait agent-api controller-api admin-api`（禁止裸 docker 命令） |
| 服务 | agent-api（GraphQL + SSE）、controller-api（fake controller Socket.IO 接入）、MongoDB、Redis |
| 环境变量 | `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN`（必填，测试开户）/ `MONGODB_URI`（状态口径 DB 断言，可选）；E2E 需 agent-web 可访问实例 |
| 执行约束 | tests/api 串行（`fileParallelism: false`）；E2E 与 API 套件不并行；`acp-real-*` 不涉及本次 |

### 4.2 测试数据构造

| 数据 | 构造方式 |
|---|---|
| 测试用户 | `tests/api/src/support/front-users.ts` `createFrontUser()`（`POST /internal/users` + login） |
| 待认证会话 | 既有 session-auth 夹具：fake controller 应答 `acp:check`/`acp:start` 后上行 `acp:auth:required{authMethods}`（ENV/TERMINAL/AGENT 三形态方法数组，同 E2E-ACPAUTH 既有 `ENV_METHODS` 扩展） |
| 认证结果 | fake controller 回执 `acp:authenticate:result{success:true}` / `{success:false, error:'…'}` / 不回执（超时分支） |
| 登出结果 | fake controller 回执 `acp:logout:result{success:true/false}` |
| 无认证能力会话 | `acp:start` 不携带 `authMethods`（`authRequired=false`、`authMethods=[]`） |
| 失败重试场景 | 先回执失败（error 保留）→ 重试回执成功（状态翻转） |

## 5. 技术实现方案（QA 执行流）

```mermaid
flowchart LR
    A[契约冻结确认] --> B[组件单测先红<br/>T-HAO-WEB1/5]
    B --> C[实现转绿 + 重构]
    C --> D[tests/api 按 spec 执行<br/>T-API-HAO1~4 + API-ACPAUTH 基线]
    D --> E[tests/e2e 悬停/点按/键盘闭环<br/>E2E-ACPAUTH1'~3 / E2E-HAO1~2]
    E --> F[零回归清单全量回归<br/>ui-ux 守卫 / SessionHeader / SessionAuthCard]
    F --> G[出口准则评审 → 上线单]
```

## 6. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 旧 E2E 断言处置 | 保留「实时出现」断言 | 改写为「不自动弹出 + 悬停弹出」 | **B** | 交互语义变更，旧行为断言属基线腐化（Test Pitfalls） |
| D2 弹出交互测试落点 | 全部 E2E 承载 | 组件单测承载行为矩阵 + E2E 承载全链路 | **B** | hover/focus/touch 矩阵在 jsdom + RTL 可控可判定，E2E 只抽主链路（执行成本） |
| D3 数据前提断言 | 纯前端 mock | API 集成真实状态口径（spec） | **B** | `authMethods` 保留/清除、`authRequired` 翻转是服务端行为，mock 会给假信心 |
| D4 文案断言 | 逐组件 snapshot | 全仓字面量静态断言 + 关键 DOM 断言 | **B** | PRD 要求「任何位置不再出现」，静态扫描才能封口 |

## 7. 项目结构

```
apps/agent-web/src/components/session/__tests__/SessionAuthPopover.test.tsx   # T-HAO-WEB1~8
apps/agent-web/src/components/session/__tests__/SessionAuthCard.test.tsx      # 断言回填
apps/agent-web/src/components/session/__tests__/SessionView.auth.test.tsx     # 断言回填
apps/agent-web/src/components/session/SessionHeader.test.tsx                  # 徽标文案回填
apps/agent-web/src/__tests__/ui-ux-standards.test.tsx                         # 规范守卫（零回归 + 字面量断言）
tests/api/src/agent-api/session-auth.test.ts                                  # T-API-HAO1~4 + API-ACPAUTH 基线（spec）
tests/e2e/src/session-auth.spec.ts                                            # E2E-ACPAUTH1'~3 / E2E-HAO1~2
```

## 8. 测试覆盖要求

- 单元测试覆盖率 ≥ 80%（`common-rules.md`）；
- API 测试覆盖端点：`session(id)`（`authRequired`/`authMethods`）、`authenticateAcpSession`、`logoutAcpSession`、SSE `auth:required`/`auth:changed`；
- E2E 覆盖 PRD 功能点 F1~F3 主链路与 §3.5 异常边界各至少 1 条。

## 9. 验收标准（出口准则）

- [ ] `spec-harness-auth-optimization-api.md` 用例 T-API-HAO1~4 与 API-ACPAUTH 基线全绿
- [ ] T-HAO-WEB1~8 全绿；「需要认证」字面量静态断言通过；`ui-ux-standards` 守卫零命中
- [ ] E2E-ACPAUTH1'~3 / E2E-HAO1~2 通过；零回归清单全量回归通过
- [ ] lint / typecheck / build 全绿，覆盖率达标
- [ ] 失败判定口径（spec §5）无豁免项

## 10. 相关文档

- API 集成测试 spec：`spec-harness-auth-optimization-api.md`
- 契约 / backend / frontend / infra：同目录
- 测试规范：`tests/api/AGENTS.md`、`tests/e2e/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls、TDD Workflow）
- PRD：`docs/product/draft/20261201-harness-auth-optimization.md`
