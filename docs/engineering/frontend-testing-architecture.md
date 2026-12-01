---
description: 前端四层质量防线测试架构、测试落点决策矩阵、L2 Vitest Browser Mode 规范与 L4 全栈 E2E 准入红线
type: Permanent
---

# 前端测试架构与四层质量防线

本文档定义了 **ZeroAsh's Agent Gear** 前端与端到端质量保障体系，确立**四层质量防线（L1–L4）**的职责边界、**测试落点决策矩阵**、**L2 Vitest Browser Mode** 编写规范，以及 **L4 全栈 E2E** 准入红线与分级执行规范。

> **背景**：历史流程要求全栈 E2E「覆盖所有页面场景与产品验收点」，导致 `tests/e2e` 膨胀至 73 个 spec / 453 个用例 / ~30 分钟全量串行执行，且纯 UI 布局与契约漂移反馈极慢。通过将静态契约校验下沉至 L1、纯前端真实浏览器测试下沉至 L2、后端业务分支收敛至 L3，使 L4 全栈 E2E 回归「少量核心跨服务黄金路径」的定位。

---

## 1. 四层质量防线全景

```mermaid
flowchart TD
    L1["L1 静态契约防线<br/>GraphQL Codegen + tsc -b<br/>秒级 · 零运行时依赖"]
    L2["L2 前端组件与真实浏览器层<br/>Vitest unit (jsdom) + Vitest Browser Mode (Chromium)<br/>数秒级 · 无后端依赖"]
    L3["L3 后端 API 集成测试<br/>tests/api (GraphQL / REST / WS / SSE)<br/>分钟级 · 后端 + DB/Redis"]
    L4["L4 精简全栈 E2E<br/>tests/e2e (Playwright: @smoke / isolated / serial)<br/>按需分级 · 仅跨服务核心闭环"]

    L1 --> L2 --> L3 --> L4
```

| 防线层级 | 核心工具 / 运行载体 | 覆盖范围与落点目录 | 典型耗时 | 拦截目标 |
|---|---|---|---|---|
| **L1 静态契约** | `@graphql-codegen/cli` + TypeScript (`tsc -b`) | `contracts/*.graphql` ↔ `apps/agent-web/src/graphql/`、`apps/admin-web/src/graphql/` | 数秒 | GraphQL 字段名、入参/出参类型、可空性与枚举漂移 |
| **L2 前端单元 (`unit`)** | Vitest (`jsdom`) + React Testing Library | `apps/*/src/**/*.test.{ts,tsx}`（排除 `*.browser.test.*`） | 数秒 | 纯函数、Zustand Store、Custom Hook、状态推导与轻量组件逻辑 |
| **L2 真实浏览器 (`browser`)** | Vitest Browser Mode（Playwright Chromium headless + Tailwind v4） | `apps/*/src/**/*.browser.test.{ts,tsx}` | 数秒～数十秒 | 真实 CSS 布局与横向溢出、窄视口响应式、复杂页面交互、loading/empty/error 异常态、关键视觉回归 |
| **L3 后端 API 集成** | `tests/api`（针对真实后端服务 + MongoDB/Redis） | `tests/api/src/` | 1–3 分钟 | 后端业务分支、鉴权/租户隔离、计费/配额、数据库约束、并发/时序竞态、WS/SSE 协议流 |
| **L4 全栈 E2E** | Playwright（`isolated` 并行 / `serial` 串行 / `@smoke`） | `tests/e2e/src/*.spec.ts` | `@smoke` 分钟级；全量并行显著提速 | 跨服务核心业务闭环（登录鉴权、Session 对话、Controller/云主机、关键设置与核心管理后台链路） |

---

## 2. 测试落点决策矩阵（Test Placement Decision Matrix）

新增需求或修复缺陷时，**必须先按以下矩阵分流，再编写测试**。原则：**能在更低层稳定、快速拦截的问题，禁止上浮到更高层**。

```mermaid
flowchart TD
    Q0{"要验证的是什么？"}
    Q0 -->|"GraphQL 字段 / 类型一致性"| A1["L1: GraphQL Codegen<br/>graphql:codegen + graphql:check"]
    Q0 -->|"纯函数 / Hook / Store / 轻量逻辑"| A2["L2 unit: Vitest (jsdom)<br/>*.test.ts(x)"]
    Q0 -->|"CSS 布局 / 溢出 / 窄视口 / 纯 UI 交互 / 异常态"| A3["L2 browser: Vitest Browser Mode<br/>*.browser.test.tsx"]
    Q0 -->|"后端业务分支 / 权限 / 并发 / DB / 协议流"| A4["L3: tests/api<br/>API 集成测试"]
    Q0 -->|"跨服务真实闭环（登录→前后端→DB→Controller）"| A5["L4: tests/e2e<br/>单需求 ≤ 1~2 条黄金路径"]
```

| 测试场景 | 目标层级 | 说明与禁止事项 |
|---|---|---|
| GraphQL Query / Mutation / Fragment 字段名、入参或返回结构变化 | **L1** | 由 `graphql:check` 与 `tsc -b` 静态拦截；**禁止**为此写 E2E |
| 工具函数、数据格式化、状态机纯推导、Zustand Store、Hook | **L2 (`unit`)** | jsdom 毫秒级验证；不依赖真实排版引擎 |
| 横向溢出守卫（`scrollWidth - clientWidth <= 1`）、超长无空格文本/代码/表格断行、窄视口（375px）与桌面端布局 | **L2 (`browser`)** | 在真实 Chromium + Tailwind v4 下断言；**禁止**在 jsdom 伪造 `scrollWidth`，也**禁止**为此新增全栈 E2E |
| 前端表单校验、弹窗/抽屉/Tab 切换、草稿持久化、轮询刷新不打断焦点/IME、空态/加载态/错误态展示 | **L2 (`browser`)** | 使用对齐契约类型的 Apollo Mock / 路由封装验证；**禁止**为穷举 UI 异常态写全栈 E2E |
| 设计系统基础组件或核心外壳的视觉回归 | **L2 (`browser`)** | 按需使用截图快照，遵守第 4.4 节基线治理策略 |
| 后端业务逻辑分支、参数校验错误码、RBAC/多租户越权、计费/配额、分布式时序竞态、WS/SSE 协议字节流 | **L3 (`tests/api`)** | 详见 `.agents/skills/z-test/integrate-test-api.md`；**禁止**通过 UI 反复点击来测后端分支 |
| 跨服务真实主干闭环（真实 Cookie/Token、前后端联调、Mongo/Redis 落库、Controller/Agent 交互） | **L4 (`tests/e2e`)** | 严格控制体量：**单需求原则上 ≤ 1~2 条黄金路径**，默认归入 `isolated` 并行 |

---

## 3. L1：静态契约防线（GraphQL Codegen）

`contracts/*.graphql` 是前后端 GraphQL 契约的唯一事实源。前端（`apps/agent-web`、`apps/admin-web`）通过 `@graphql-codegen/cli` 从契约生成 TypeScript 类型，并对前端 `src/graphql/` 下的所有 GraphQL operations 做静态校验。

### 3.1 关键路径与命令

- **契约来源**：
  - `apps/agent-web/codegen.ts`：加载 `contracts/` 下全部非 `admin-*.graphql` 契约（与 `servers/agent-api` 对齐）
  - `apps/admin-web/codegen.ts`：加载 `contracts/admin-*.graphql` 契约（与 `servers/admin-api` 对齐）
- **生成产物目录**（拆分 `schema.ts` 与 `operations.ts`）：
  - `apps/agent-web/src/graphql/generated/schema.ts`、`operations.ts`
  - `apps/admin-web/src/graphql/generated/schema.ts`、`operations.ts`
- **标准命令**（`apps/agent-web` 与 `apps/admin-web` 统一）：
  - 生成/更新类型：`pnpm --dir apps/agent-web run graphql:codegen`（`graphql-codegen --config codegen.ts`；`admin-web` 同理）
  - 静态契约与产物一致性校验：`pnpm --dir apps/agent-web run graphql:check`（`graphql-codegen --config codegen.ts --check`；`admin-web` 同理）
  - 类型与构建校验：`pnpm --dir apps/agent-web run build`（`tsc -b && vite build`）

### 3.2 强制约束

1. **先改契约，再生成，后编码**：任何 GraphQL schema 或前端 operation 变更后，必须执行 `graphql:codegen` 并将生成物一并提交。
2. **禁止手改生成物**：`src/graphql/generated/` 下文件由工具自动生成，不得手动编辑。
3. **使用标准 GraphQL `fragment`**：禁止在 `gql` 模板字符串中通过 JS 字符串常量插值拼接字段列表（会导致静态解析失败），复用字段集一律写成标准 GraphQL `fragment`。
4. **CI / PR 硬门禁**：`graphql:check` 与 `build`（`tsc -b`）必须零错误通过；若前端 operation 引用了契约中不存在的字段或生成产物过期，`graphql:check` 必须非零退出。

---

## 4. L2：Vitest Browser Mode 编写规范（真实 Chromium + Mocked UI）

`apps/agent-web` 与 `apps/admin-web` 在各自的 `vite.config.ts` 中通过 Vitest `projects` 将前端测试拆分为两个隔离执行环境：

- **`unit` project**：基于 `jsdom`，匹配 `src/**/*.test.{ts,tsx}`（排除 `*.browser.test.{ts,tsx}`），承载纯逻辑、Hook 与 Store 单测。
- **`browser` project**：基于 `@vitest/browser-playwright`（Chromium headless）与 `vitest-browser-react`，匹配 `src/**/*.browser.test.{ts,tsx}`，通过 `src/test/browser/setup.ts` 加载完整 CSS 与 Tailwind v4（`../../index.css`），在真实浏览器排版引擎中执行无后端依赖的 UI 测试。

### 4.1 标准命令与复用底座

- **标准命令**（`apps/agent-web` 与 `apps/admin-web` 统一）：
  - 运行单测（jsdom）：`pnpm --dir apps/agent-web run test:unit`（`vitest run --project unit`）
  - 运行真实浏览器测试（Chromium）：`pnpm --dir apps/agent-web run test:browser`（`vitest run --project browser`）
  - 运行全量前端测试（`unit` + `browser`）：`pnpm --dir apps/agent-web run test`（`vitest run`）
  - 监听模式：`pnpm --dir apps/agent-web run test:watch`（`vitest`）
- **可复用测试底座**（`apps/agent-web/src/test/browser/` 与 `apps/admin-web/src/test/browser/`）：
  - `setup.ts`：加载真实样式（`../../index.css`）与 `vitest-browser-react` 环境初始化。
  - `render.tsx`：导出 `renderWithProviders`，统一封装 Apollo `MockedProvider`（或自定义 `link`）、`MemoryRouter`、`AuthProvider`、`Toaster`（`agent-web` 另含 `ThemeProvider` / `TooltipProvider`）。
  - `layout.ts`：导出 `VIEWPORTS` 预设、`setViewport`、`expectNoHorizontalOverflow`（断言 `scrollWidth - clientWidth <= 1`）与 `expectElementWithinViewport`。
  - `index.ts`：统一聚合导出上述测试辅助工具。

### 4.2 布局与溢出断言规范

1. **横向溢出硬断言**：针对窄面板（Dialog / Sheet / Sidebar）、移动端视口（如 `375px`）、Markdown 表格/代码块与超长无空格文本场景，使用 `expectNoHorizontalOverflow` 直接断言 `scrollWidth - clientWidth <= 1`。
2. **极端测试输入**：验证 `grid-cols-1` + `min-w-0` + `wrap-anywhere` / `break-all` 三件套时，必须构造「超长无空格字符串（如连续 URL / hash / 路径）+ 展开态 + 窄视口」组合，避免普通短文案掩盖溢出问题。
3. **动画元素尺寸口径**：遵循 `[[common-rules.md]]` 的 Test Pitfalls，入场缩放动画期间 `boundingBox()` 会受 `transform` 影响而抖动，宽度断言优先使用布局尺寸 `clientWidth`。

### 4.3 Mock 契约约束

L2 `browser` 测试无后端依赖，最大的风险是「Mock 数据与真实契约脱节」。必须遵守：

1. **Mock 类型受 L1 约束**：Apollo Mock 的请求变量与返回数据结构必须对齐 L1 GraphQL Codegen 生成的类型（使用类型注解或工厂函数），禁止随意手写无类型约束的伪造对象。
2. **覆盖四类核心 UI 状态**：页面或关键业务组件应优先在 L2 `browser` 覆盖「正常数据态」「空态（Empty）」「加载态（Loading，含轮询刷新不卸载已有表单与焦点）」「错误态（GraphQL Error / Network Error）」。
3. **不测后端业务计算**：L2 Mock 只表达接口输入/输出形态，验证前端对不同响应的渲染与交互行为；后端业务规则一律留在 L3 `tests/api`。

### 4.4 视觉回归策略（Visual Regression）

Vitest Browser Mode 支持在真实 Chromium 中进行截图快照比对（`toMatchScreenshot`），但须克制使用，避免跨平台字体与抗锯齿差异导致脆弱红灯：

1. **适用范围**：仅限设计系统基础组件、关键主题/表面层级（OKLCH 亮/暗主题）或核心工作区外壳；**禁止**在普通业务交互用例中滥用全页像素截图。
2. **基线管理**：跨操作系统（macOS / Linux）字体渲染存在像素差异。仓库默认**不提交**与宿主机环境强绑定的脆弱截图基线；若确需纳入 CI 视觉回归，必须在固定容器镜像（统一 Linux + 固定字体）中生成与比对基线，并在截图前禁用动画、固定时间/随机数据。

---

## 5. L3：`tests/api` 后端 API 集成测试

后端业务逻辑分支、参数校验、权限与多租户隔离、配额与计费、数据库持久化约束、并发与分布式时序竞态、WebSocket/SSE 协议流，统一在 `tests/api` 覆盖。详细流程与编写规范参见 `.agents/skills/z-test/integrate-test-api.md`。

---

## 6. L4：全栈 E2E 准入红线与分级规范

全栈 E2E（`tests/e2e/`）依赖完整服务栈（Aspire / MongoDB / Redis / 前后端服务），维护与运行成本最高，必须实行严格的准入红线与分级执行机制。

### 6.1 准入红线

1. **体量红线**：单需求新增全栈 E2E 原则上 **≤ 1~2 条核心黄金路径**（验证跨服务真实闭环即可）。
2. **禁止重复覆盖**：凡已能通过 L1（静态契约）+ L2（Vitest unit / Browser Mode）+ L3（`tests/api`）完整覆盖的场景，**禁止**新增全栈 E2E：
   - ❌ 纯 CSS 布局 / 窄视口横向溢出 → 下沉至 L2 `browser`
   - ❌ 表单边界枚举 / 弹窗开关 / 前端校验提示 / UI 异常态 → 下沉至 L2 `browser`
   - ❌ 后端权限矩阵 / 业务错误码枚举 / 并发边界 → 下沉至 L3 `tests/api`
   - ❌ GraphQL 字段改名或类型不匹配 → 交由 L1 `graphql:check`
3. **禁止无条件 `waitForTimeout`**：严禁用固定 `page.waitForTimeout(...)` 充当异步同步手段；必须等待明确的元素可见/消失、文本断言或特定网络响应。

### 6.2 `isolated` 与 `serial` 分组规范

`tests/e2e/playwright.config.ts` 将全部 E2E spec 划分为两个 Playwright Project，以解决全局串行导致的耗时膨胀：

| Project | 并发策略 | 适用范围 | 准入要求 |
|---|---|---|---|
| **`isolated`**（默认） | 文件级并行（默认 4 workers，可通过 `E2E_WORKERS` 覆盖；`fullyParallel: false`） | 使用随机用户/独立租户隔离、不改写全局共享状态的 spec | **所有新增前台 E2E 必须默认设计为可 `isolated` 并行** |
| **`serial`** | 强制 `--workers=1` 串行 | 会修改全局共享状态的 spec（如轮换 admin 密码/首次强制改密、修改全局模型供应商或全局配置、直写共享集合或绑定固定端口） | 严禁随意新增；确需归入 `serial` 必须在 PR 中说明所修改的共享状态 |

- **100% 覆盖完整性**：`isolated` 与 `serial` 两个 project 必须精确覆盖 `tests/e2e/src/*.spec.ts` 中的全部 spec 文件，**零遗漏、零重叠**。新增 spec 文件后，必须运行 `playwright test --list` 确认其已被正确纳入目标 project。
- **Admin 凭据初始化**：全局 admin 凭据归一化由 `tests/e2e/src/global-setup.ts` 统一处理，避免各 spec 重复改写共享库；专门验证「首次强制改密」的用例归入 `serial`。

### 6.3 `@smoke` 核心黄金路径分级

- **定位**：高频快速门禁（PR 合并前 / 本地冒烟验证），聚焦 P0 核心跨服务闭环（登录鉴权、Session 对话、Controller/云主机、关键设置、核心管理后台链路），总规模控制在 **20–30 条**以内（当前基线为 25 条 / 22 个 spec，以 `--workers=1` 顺序运行以兼容其中含管理后台的链路）。
- **准入标准**：只有系统 P0 主干链路可打 `@smoke` 标签；常规局部功能迭代不随意扩大 `@smoke` 集合。

### 6.4 标准执行命令

> 具体脚本与最新清单同步维护于 `tests/e2e/AGENTS.md`。

- **类型检查**：`pnpm --dir tests/e2e run typecheck`（`tsc --noEmit`）
- **快速冒烟（`@smoke`）**：`pnpm --dir tests/e2e run test:smoke`（`playwright test --grep @smoke --workers=1`）
- **并行隔离套件（`isolated`）**：`pnpm --dir tests/e2e run test:isolated`（`playwright test --project=isolated`）
- **串行共享状态套件（`serial`）**：`pnpm --dir tests/e2e run test:serial`（`playwright test --project=serial --workers=1`）
- **有头调试**：`pnpm --dir tests/e2e run test:headed`（`playwright test --headed --workers=1`）
- **全量 E2E（先 `isolated` 后 `serial`）**：`pnpm --dir tests/e2e run test`（`pnpm run test:isolated && pnpm run test:serial`）

---

## 7. PR 验收自检清单

提交涉及前端或端到端变更的 PR 前，确认以下检查项：

- [ ] **L1**：GraphQL 契约或前端 operation 有变更时，已运行 `graphql:codegen` 且 `graphql:check` 与 `build` 通过。
- [ ] **L2**：纯逻辑/Hook 已覆盖 `test:unit`；新增/修改的布局溢出、窄视口、复杂 UI 交互与异常态已覆盖 `test:browser`（真实 Chromium），且 Mock 对齐 L1 生成类型。
- [ ] **L3**：后端业务分支与边界已在 `tests/api` 覆盖。
- [ ] **L4**：未把纯 UI 或后端分支塞进全栈 E2E；新增全栈 E2E ≤ 1~2 条核心黄金路径，已明确归属 `isolated`/`serial` 及是否纳入 `@smoke`，并通过 `typecheck` 与 `playwright test --list` 校验无遗漏。

---

## 相关文档

- [[frontend-rules.md]] — 前端开发规范（含布局、GraphQL 与测试入口约定）
- [[common-rules.md]] — 通用开发规范（含 TDD 与 Test Pitfalls）
- [[ui-ux-standards.md]] — UI/UX 设计规范
- `tests/e2e/AGENTS.md` — E2E 分组清单、`@smoke` 范围与执行指引
- `.agents/skills/z-test/SKILL.md` — 测试分层流程 Skill
- `.agents/skills/z-test/integrate-test-e2e.md` — 全栈 E2E 集成测试编写与执行规范
