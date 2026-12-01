# agent-web

前台工作台前端：承载多租户工作区、本地/云端控制器与云电脑、ACP 会话与代码分屏预览、工作流 DAG、工作群组（Workgroup）、知识库（平台 + 仓库内建）、设置中心与费用中心。

## Tech Stack

- **Framework**: React 19+ with TypeScript (strict mode) + Vite
- **Styling**: Tailwind CSS v4（遵循 `docs/engineering/ui-ux-standards.md`）
- **Data / Routing**: Apollo Client v4 + React Router v7
- **Testing**: Vitest + React Testing Library（L1 单测 / L2 组件集成，详见 `docs/engineering/frontend-testing-architecture.md`）

## Dev Commands

```bash
aspire start             # 启动全部服务（aspire describe 查看 endpoint）
pnpm run build           # 类型检查 + 生产构建
pnpm run lint            # ESLint 检查
pnpm test                # Vitest 单测与组件测试
```

## 核心约束与踩坑教训

- **首页聚合数据流**：`MainLayout` 挂载唯一 `HOME_OVERVIEW` 轮询查询（15s），子组件通过 `useHomeOverview()` 消费，**不得各自发起信息流轮询**；归档会话/工作流展开时按需懒加载且不展示计数。
- **工作区同步桥防死锁**：`WorkspaceContextSyncBridge` 必须包裹 `MainLayout` 的加载/错误 early-return 分支，防止持久化工作区失效时无法清理并卡死在错误页。
- **Apollo v4 轮询守则**：加载兜底一律写 `loading && !data`，避免后台轮询时卸载整页（见 `frontend-rules.md`）。
- **设置页聚合加载**：设置中心统一通过 `settingsOverview` 单次聚合查询驱动，不拆分独立轮询。
- **UI/UX 设计守卫**：全站禁止 `<12px` 微字号、禁止硬编码色值（统一语义 token 与 `lib/status-matrix.ts`）、数值展示使用 `tabular-nums`，静态守卫由 `src/__tests__/ui-ux-standards.test.ts` 强制拦截。
- **地址与空态口径**：网关地址唯一来源为服务端返回的 `Gateway.endpoint`（禁止前端自行拼接）；已删除工作区/控制器归属字段须判空回退。
- **日志唯一出口**：业务代码统一走 `src/lib/logger.ts`（`DEV` 或 `VITE_LOG_LEVEL` 开启，生产默认静默），禁止直接 `console.*` 与打印敏感值。
- **文档归属**：禁止在本文件按 PR 追加功能细目；设计规范见 `docs/engineering/design/` 与 `ui-ux-standards.md`，业务模型见 `docs/knowledges/domain/`。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md) | [Frontend Rules](../../docs/engineering/frontend-rules.md)
- [Frontend Testing Architecture](../../docs/engineering/frontend-testing-architecture.md) | [UI/UX Standards](../../docs/engineering/ui-ux-standards.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
- [TDD Skill](../../.agents/skills/tdd/SKILL.md)
