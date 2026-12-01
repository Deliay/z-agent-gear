---
name: z-test
description: 'USE FOR: run test, api test, e2e test, tdd'
---

# 测试

你需要为项目按**四层质量防线**编写、分流并验证测试，避免将纯前端 UI 场景或后端业务分支无差别塞入全栈 E2E。

完整架构与决策矩阵见：`docs/engineering/frontend-testing-architecture.md`。

## 标准测试流程

```
确定测试范围 -> 按决策矩阵分层分流 -> 逐层编写与验证（L1 静态契约 → L2 前端 unit/browser → L3 API test → L4 精简全栈 E2E）
```

- 如果只需要 API test：确定测试范围 -> 覆盖 API test -> 完成 API test。
- 如果只需要前端/UI 测试：确定测试范围 -> 先按决策矩阵分流至 L1（GraphQL Codegen）与 L2（Vitest `unit` / `browser`），仅将跨服务核心闭环留给 L4 E2E。

## 优先使用SKILL

在你不确定的时候，优先从已经有的SKILL中检索知识。有SKILL则使用SKILL。

## 确定测试范围

如果上下文中有开发流程及其上下文，则测试范围已确定，否则中断agent让用户输入测试范围。

如果上下文已经确定，则读取 `<产品文档>`、`contract/` 目录下的契约文件与 `<proposal>` 文档，先按决策矩阵分流各类验收点，再在对应子项目中实现并验证直到通过。

## 测试分层分流规则（编写前必做）

| 验收点类型 | 落点层级 | 执行方式 / 参考文档 |
|---|---|---|
| GraphQL 字段、参数与返回类型一致性 | **L1 静态契约** | `apps/*/package.json` 的 `graphql:codegen` / `graphql:check` + `build` |
| 纯函数、Store、Hook 与轻量组件逻辑 | **L2 前端 `unit`** | `apps/*` 下 `*.test.{ts,tsx}`（`pnpm run test:unit`） |
| 纯前端交互、真实 CSS 布局/横向溢出、窄视口、loading/empty/error 异常态 | **L2 前端 `browser`** | `apps/*` 下 `*.browser.test.{ts,tsx}`（Vitest Browser Mode 真实 Chromium，`pnpm run test:browser`），详见 `docs/engineering/frontend-testing-architecture.md` |
| 后端业务分支、权限边界、数据库约束、并发/时序、WS/SSE 协议流 | **L3 API test** | `tests/api/`，详见 `[[integrate-test-api.md]]` |
| 跨服务真实闭环（前端 ↔ 后端 ↔ DB/Redis ↔ Controller/Agent） | **L4 全栈 E2E** | `tests/e2e/`，**单需求原则上 ≤ 1~2 条黄金路径**，详见 `[[integrate-test-e2e.md]]` |

## API test

REFERENCE: [[integrate-test-api.md]]

## E2E test

REFERENCE: [[integrate-test-e2e.md]]
