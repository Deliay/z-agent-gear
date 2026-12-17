# admin-web

管理后台前端：承载管理员登录与改密、第三方登录配置、全局模型与 Harness 配置、云容器规格、容器运行时实例与工作负载管理、租户与团队成员管理、费用中心与对账。

## Tech Stack

- **Framework**: React 19+ with TypeScript (strict mode) + Vite
- **Styling**: Tailwind CSS v4（支持亮/暗/跟随系统三主题，遵循 `docs/engineering/ui-ux-standards.md`）
- **Data / Routing**: Apollo Client v4 + React Router v7
- **Testing**: Vitest + React Testing Library

## Dev Commands

```bash
aspire start             # 启动全部服务（单独 dev 时 Vite 代理 /graphql → http://localhost:10003）
pnpm run build           # tsc -b && vite build
pnpm run lint            # ESLint 检查
pnpm test                # Vitest 单元测试
```

## 核心约束

- **独立演进**：与 `agent-web` 各自独立演进，**禁止跨项目 import**。
- **认证与路由**：登录态存于 `localStorage`（`admin_token` / `admin_user`）；`ProtectedRoute` 拦截未登录与 `mustChangePassword`；`AdminLayout` 采用四分组侧边栏导航（云资源管理 / 模型与 Harness / 租户与计费 / 系统安全）。
- **Apollo v4 轮询守则**：数据加载分支一律写 `loading && !data`，避免轮询刷新卸载整页。
- **UI/UX 设计守卫**：全站遵循 `ui-ux-standards.md`（`≥12px` 字号、统一状态徽标/确认框/抽屉模式），由 `src/__tests__/ui-ux-standards.test.ts` 守卫。
- **日志唯一出口**：业务代码统一走 `src/lib/logger.ts`（`DEV` 或 `VITE_LOG_LEVEL` 开启，生产默认静默），禁止直接 `console.*` 与打印敏感值。
- **文档归属**：禁止在本文件按 PR 追加功能细目；业务口径见 `docs/knowledges/domain/` 与 `contracts/`。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md) | [Frontend Rules](../../docs/engineering/frontend-rules.md)
- [UI/UX Standards](../../docs/engineering/ui-ux-standards.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
- [TDD Skill](../../.agents/skills/tdd/SKILL.md)
