# 集成 E2E test（L4 精简全栈闭环）

搜索技术方案 `<proposal>`、`contract/` 目录及 `<产品文档>`，识别涉及跨服务真实联调的前端业务闭环。

> **重要红线（禁止全量 UI 塞入 E2E）**：编写全栈 E2E 前，**必须**先对照 `docs/engineering/frontend-testing-architecture.md` 的**测试落点决策矩阵**完成分流：
> - **GraphQL 字段/类型一致性** → 交由 **L1 GraphQL Codegen**（`graphql:check` + `tsc -b`），**不写 E2E**；
> - **纯前端交互、真实 CSS 布局/横向溢出（`scrollWidth - clientWidth <= 1`）、窄视口适配、表单边界与 loading/empty/error 异常态** → 下沉至对应前端应用的 **L2 Vitest Browser Mode**（`apps/*/src/**/*.browser.test.tsx`，`pnpm run test:browser`），**不写全栈 E2E**；
> - **后端业务分支、权限矩阵、错误码枚举、并发/时序逻辑** → 收敛至 **L3 `tests/api`**（`[[integrate-test-api.md]]`），**不写全栈 E2E**；
> - **L4 全栈 E2E 仅覆盖跨服务核心闭环**（前端 ↔ GraphQL ↔ Mongo/Redis ↔ Controller/Agent），原则上**单需求新增 ≤ 1~2 条黄金路径**。

## 分支管理

使用 `<SKILL: z-git>`（如果没有 `z-git` 这个 skill，可以无视分支管理这部分，或者遵循其他分支管理的 skill 规范）或其他 skill 中的 git 规范进行分支管理，每次进行集成 E2E test 都会基于 `<dev-branch>` 创建新的分支，`<type>` 为 `e2e`，禁止 rebase/squash。在这个新的分支进行开发。

## 项目路径

统一放置在 `tests/e2e/` 文件夹下，对于基于浏览器的 Web 应用使用 Playwright 框架进行测试，其他应用则使用对应技术栈的 E2E 测试框架。

如果还没有创建相关项目，则使用交互提问工具让用户进行选型。

## 目录结构

本仓库 Web 全栈 E2E 位于 `tests/e2e/`（详细分组与规范同步维护于 `tests/e2e/AGENTS.md`）：

```
tests/e2e/
├── playwright.config.ts     # isolated（并行）与 serial（串行）project 配置
├── src/
│   ├── global-setup.ts      # 全局初始化（如 admin 凭据一次性归一化）
│   ├── helpers.ts           # 公共辅助方法
│   └── *.spec.ts            # 全栈 E2E 用例（须全部纳入 isolated 或 serial）
├── AGENTS.md                # E2E 分组清单、@smoke 范围与运行说明
└── package.json
```

## 编写 E2E test

1. **先分流，再设计黄金路径**：
   - 使用 `@general` subagent 读取 `contract/`、`<proposal>`、`<产品文档>` 与 `docs/engineering/frontend-testing-architecture.md`。
   - 禁止对照 `servers/` 里的实现来写 case，避免出现「射箭画靶」。
   - 只为无法由 L1 + L2 + L3 替代的**跨服务核心闭环**编写 E2E（原则上单需求 ≤ 1~2 条黄金路径）；其余纯前端 UI/布局/异常态场景须明确分流至 L2 Vitest Browser Mode，后端分支分流至 `tests/api`。
2. **明确分组归属（`isolated` vs `serial`）**：
   - **默认归入 `isolated`**（多 worker 并行）：使用独立随机用户/租户，不修改全局共享状态。
   - **仅修改全局共享状态时归入 `serial`**（强制 `--workers=1` 串行）：如轮换 admin 密码/首次强制改密、修改全局模型供应商或全局配置、直写共享集合。
   - 新增 spec 文件必须同步登记到 `tests/e2e/playwright.config.ts` 对应 project，并运行 `playwright test --list` 确认 `isolated + serial` 100% 覆盖全部 spec、零遗漏。
3. **明确是否纳入 `@smoke`**：
   - 仅系统 P0 核心主干链路可添加 `@smoke` 标签（总规模控制在 20–30 条）；常规局部需求不随意纳入 `@smoke`。
4. **提交 Review**：
   - 编写完成后提交 `pull request` 让用户 review。PR `description` 必须写明：
     - **分层分流清单**：哪些验收点已下沉至 L2 Vitest Browser Mode / L3 `tests/api`；
     - **新增 E2E 黄金路径列表**；
     - **每个 spec 的 `isolated` / `serial` 归属**（归入 `serial` 需写明理由）及**是否纳入 `@smoke`**。
   - review 通过之后开始运行 E2E test。

## 运行 E2E test

使用 `@general` subagent 执行测试：先用 `aspire`（SKILL: `z-aspire-orchestrator`）拉起所有服务，并通过 `aspire describe <service-slug>` 获取目标 endpoint 注入环境变量（注意不要与 `tests/api` 并发跑在同一套服务实例上，详见 `docs/engineering/common-rules.md`）。

执行前先做静态检查与分组核对，再按分级脚本运行：

```bash
# 1. 类型检查与分组覆盖确认
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e exec playwright test --list

# 2. 按需分级执行
pnpm --dir tests/e2e run test:smoke      # P0 核心黄金路径快速冒烟
pnpm --dir tests/e2e run test:isolated   # 并行隔离套件
pnpm --dir tests/e2e run test:serial     # 共享状态串行套件（--workers=1）
pnpm --dir tests/e2e run test            # 全量（依次执行 isolated 与 serial）
```

## 测试编写标准

- **禁止无条件 `waitForTimeout`**：必须等待明确的元素状态、文本断言或特定网络响应，禁止用固定休眠掩盖时序问题。
- **调试验证与清理**：每个 E2E 用例在编写与排障阶段**必须**有明确的操作路径验证（可通过起止截图确认 UI 变化；若 UI 上无直观体现则进行 network inspect），在测试编写验证完成后，清理掉临时调试截图逻辑。
- **租户隔离优先**：前台用例默认创建独立随机用户/租户，确保可安全运行在 `isolated` 并行 project 中。

## 修复测试发现的问题

如果 test case 执行后发生不符合预期，或者出现报错的情况，使用 `@general` subagent 委托进行修复：让其加载 `docs/engineering` 与对应项目的 `AGENTS.md` 内容，然后传递出错的接口/页面上下文和 `aspire` 上下文给 subagent，直接在这次 test 的分支上修复即可。

若多个服务/项目同时出错，可以调度多个 subagent 并行修复，全部修复完成后再次针对对应套件验证通过。

## 运行成功

如果所有目标用例都运行成功，则在 `pull request` 中更新本次测试的分流与新增/修改情况、发现的问题和修复记录，并将 `pull request` 合并到 `<dev-branch>`。
