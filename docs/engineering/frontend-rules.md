# Frontend Development Rules

## Tech Stack

- **Framework**: React 19+ with TypeScript (strict mode)
- **Build Tool**: Vite
- **Styling**: Tailwind CSS v4 (with @tailwindcss/vite plugin)
- **State Management**: React Context / Zustand
- **GraphQL Client**: Apollo Client
- **Routing**: React Router v7
- **Testing**: Vitest (`unit`: jsdom + `browser`: Vitest Browser Mode / Chromium) + React Testing Library
- **Package Manager**: pnpm
- **Formatter**: Prettier

## 领域模型同步

前端新增或修改领域概念（实体、状态、权限、工作流节点、交互类型等）时，必须在产品/技术方案阶段同步更新 `docs/knowledges/domain` 对应上下文文档与索引/上下文地图；前端规范只描述呈现与交互约束，不重复定义领域模型。权威口径见 `common-rules.md` 的「Domain Model Sync（领域模型同步）」。

## Project Structure

```
apps/agent-web/
├── src/
│   ├── components/      # Reusable UI components
│   ├── pages/           # Page-level components
│   ├── hooks/           # Custom React hooks
│   ├── graphql/         # GraphQL queries/mutations/codegen
│   ├── stores/          # State management (Zustand stores)
│   ├── lib/             # Utility functions
│   ├── App.tsx          # Root app component
│   └── main.tsx         # Entry point
├── public/
├── vite.config.ts
├── tsconfig.json
└── package.json
```

## Component Conventions

- **Component files**: `PascalCase.tsx` (e.g., `AgentCard.tsx`)
- **Non-component files**: `camelCase.ts` (e.g., `useAgent.ts`)
- One component per file.
- Use functional components with hooks.

## Styling

- Use Tailwind utility classes primarily.
- Avoid custom CSS unless absolutely necessary.
- Use Tailwind's `@apply` for repeated patterns in component scope.

## GraphQL Client

- Use Apollo Client for GraphQL queries/mutations.
- Generate TypeScript types from `contracts/*.graphql` using GraphQL Code Generator (`graphql:codegen`), and enforce schema/operation consistency via `graphql:check` + `tsc -b` (L1 静态契约防线，详见 [[frontend-testing-architecture.md]]).
- Do not hand-edit files under `src/graphql/generated/`.

## Styling Conventions

- **遵循统一 UI/UX 设计规范**：布局架构（三层工作区外壳）、字号底线（严禁 `< 12px` 微字号）、OKLCH 表面层级、按需懒加载与交互准则详见 [[ui-ux-standards.md]]。
- **配色映射表要语义化而非颜色名**。命名颜色键（`purple`/`blue`/`yellow`/`gray`）名不副实、易腐化；改用语义键（`active`/`completed`/`failed`）表达意图，且保留旧键避免破坏存量调用方。

## 布局与溢出

- **flex 行内容器默认不收缩，窄容器必溢出**。`<pre>` 默认不换行、flex 子项默认 `min-width: auto`，把完整视图嵌入窄面板（Dialog/Sheet）前必须系统性检查 `whitespace-pre-wrap break-all` / `min-w-0 truncate` / `shrink-0` 三件套；在 **L2 Vitest Browser Mode**（真实 Chromium）中用 `scrollWidth - clientWidth <= 1`（`expectNoHorizontalOverflow`）直接断言「无横向溢出」，取代纯 UI 全栈 E2E。
- **CSS Grid 隐式列是横向溢出的隐形炸弹**。`grid` 不显式声明 `grid-cols-1` 时，移动端单列是 `auto` 轨按 max-content 伸展，任何子内容超宽都会撑破整页；显式 `grid-cols-1`（`minmax(0,1fr)`）+ 子级 `min-w-0` + 文本 `wrap-anywhere` 三件套缺一不可，且要在 **L2 Vitest Browser Mode** 中用「超长无空格内容 + 全展开 + 窄视口」极端场景做溢出断言。
- **Tailwind `prose` 类不是免费午餐**。未装 `@tailwindcss/typography` 时 `prose` 完全不生效，markdown 渲染的表格/链接/行内 code 必须在 components 覆写里自行约束断行与滚动；`break-words` 不缩 min-content，根治不可断长词要用 `break-all`。
- **动态可用区高度契约**：全屏容器、全屏状态页、导航容器、弹窗/抽屉/底部弹层与手写浮层必须消费 `--app-viewport-height` 与有效视口帧（`app-viewport-frame` / `app-overlay-frame`：`top: var(--app-viewport-offset-top, 0px)` + `height: var(--app-viewport-height)`）；业务代码、组件、测试夹具与内联 style 禁止 `h-screen` / `min-h-screen` / `max-h-screen` 与任意静态 `<n>vh`（唯一白名单为 `src/index.css` 中 `@supports` 之前的单条 `--app-viewport-height: 100vh;` 回退声明，由 L1 静态守卫强制）。内层比例滚动区/预览区用 `calc(var(--app-viewport-height) * ratio)`（必要时叠加 `min()/max()` 固定像素上限），固定像素局部小块（如 `max-h-40`/`max-h-64`）与横向 `vw` 豁免。
- **浮层与软键盘/安全区**：`DialogContent` / `SheetContent` 等基础原语统一拥有有效视口帧定位、动态最大高度上限、内部滚动与安全边距，业务弹窗只声明业务宽度，不得覆盖静态最大高度；移动端底部导航与输入区/浮层页脚消费 `env(safe-area-inset-bottom)`，底部导航使用最小高度 + 安全区 padding 以保证触控高度 ≥ `44px`；`ViewportHeightSync` 是唯一 `visualViewport` 消费者，软键盘覆盖时同批写入高度与 `offsetTop`；`app-shell-scroll-locked` 仅在主外壳挂载期间生效，认证/登录/改密/回调页不锁定。

## 数据刷新与表单输入

- **轮询刷新 + 条件渲染 = 输入必丢**。活数据页面的表单输入要么受控于不受条件渲染影响的层级，要么持久化草稿（localStorage 按键隔离即可，成本极低）。
- **Apollo Client v4 轮询陷阱**。`notifyOnNetworkStatusChange` 默认 `true`，`if (loading) return <Spinner/>` 写法会在每次轮询卸载整页；加载分支必须写成 `loading && !data`。「保留草稿」与「不打断输入」是两个问题：前者靠持久化，后者靠不卸载（焦点/IME 断言才能抓到）。

## Testing

前端测试遵循**四层质量防线**，完整的分层职责、测试落点决策矩阵、编写规范与准入红线详见 [[frontend-testing-architecture.md]]：

1. **L1 静态契约防线（GraphQL Codegen）**：通过 `pnpm run graphql:codegen` 从 `contracts/*.graphql` 生成 `src/graphql/generated/{schema,operations}.ts`，PR 与提交前必须通过 `pnpm run graphql:check` 与 `pnpm run build`（`tsc -b`），彻底消除靠全栈 E2E 兜底字段/类型漂移的做法。
2. **L2 前端单元与真实浏览器层（Vitest `projects`，配置于 `vite.config.ts`）**：
   - `unit`（`*.test.{ts,tsx}`，`jsdom`）：运行 `pnpm run test:unit`，覆盖纯函数、Store、Custom Hook 与轻量组件逻辑。
   - `browser`（`*.browser.test.{ts,tsx}`，**Vitest Browser Mode / 真实 Chromium + Tailwind v4**）：运行 `pnpm run test:browser`（`pnpm run test` 会全量执行 `unit` + `browser`），复用 `src/test/browser/`（`renderWithProviders`、`VIEWPORTS`、`setViewport`、`expectNoHorizontalOverflow`、`expectElementWithinViewport`），承接真实 CSS 布局与横向溢出断言、窄视口适配、复杂 UI 交互（表单校验、弹窗、草稿/焦点留存）与 loading/empty/error 异常态，**取代纯 UI 全栈 E2E**。Mock 数据须对齐 L1 生成的 GraphQL 类型。
3. **L3 后端 API 集成测试（`tests/api`）**：后端业务分支、权限隔离、数据库约束与协议流在 `tests/api` 覆盖，不通过前端 UI 穷举。
4. **L4 精简全栈 E2E（`tests/e2e`）**：仅覆盖跨服务真实核心闭环（原则上单需求新增 ≤ 1~2 条黄金路径），并明确归属 `isolated`（默认并行）或 `serial`（共享状态串行）以及是否纳入 `@smoke`。
