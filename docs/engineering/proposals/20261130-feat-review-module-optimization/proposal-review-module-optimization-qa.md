---
description: Review 模块优化测试策略——三层测试（单测/API 集成/E2E）总览、PRD 验收标准与用例映射矩阵、测试数据构造与环境要求、零回归清单与出口准则
type: Permanent
---

# Review 模块优化 - 技术提案（qa）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**关联契约**: `proposal-review-module-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: 无（测试策略文档；领域模型查询口径事实由 contract/backend 方案同步于 `docs/knowledges/domain/50-会话与交互/`）

## 1. 概述

### 1.1 背景

本需求为「展示位置与收纳形态」改造 + 两处只读查询口径增量。测试重心：**新收纳交互的验收覆盖** 与 **既有 Review 闭环的零回归守护**。后端 API 集成测试独立成 spec（`spec-review-module-optimization-api.md`），本文为测试策略总览与验收映射。

### 1.2 目标

1. PRD 功能点 1~5 与异常边界逐条有用例映射、可执行可判定；
2. 既有能力（Review 发起/评审/深链/实时同步/自动取消/首页关注/ActivityRail 徽标/已归档分组）零回归；
3. 测试环境与数据构造可复现（Aspire + fake controller + 平台 MCP `review` 工具）。

### 1.3 范围

`apps/agent-web` 组件单测与守卫、`tests/api`（引用 spec）、`tests/e2e`。不做性能压测（数据量级小、无新增轮询）。

## 2. 测试策略总览

### 2.1 测试分层（测试金字塔）

```mermaid
flowchart TD
    E2E["E2E（tests/e2e·Playwright）<br/>E2E-RV1'/2/3：收纳行全链路 + 深链 + 清零消失"]
    API["API 集成（tests/api·Vitest + fake controller）<br/>T-API-SR1~16：statuses/sessionTitle/隔离/SSE/自动取消"]
    UNIT["单测（Vitest + RTL / 服务层）<br/>T-RSEC1'~6' 组件 + T-SR7~11 服务 + ui-ux 守卫"]
    E2E --> API --> UNIT
```

| 层 | 工具 | 覆盖重点 | 执行 |
|---|---|---|---|
| 单测-前端 | Vitest + React Testing Library | 收纳行可见性/懒加载/状态映射/错误态/SSE 回调；`ui-ux-standards.test.ts` 规范守卫 | `cd apps/agent-web && npm test` |
| 单测-后端 | Vitest | `listByUser` statuses/上限、`enrichSessionTitles`、契约-schemas 双写守卫 | `cd servers/agent-api && npm test` |
| API 集成 | Vitest + fake controller + 真实 Mongo/Redis | 读口径、错误文案、归属隔离、SSE 事件、自动取消 | 见 spec §环境 |
| E2E | Playwright | 收纳行交互全链路、深链、实时出现/消失 | `cd tests/e2e && npm test`（串行，不与 API 套件并行） |

### 2.2 TDD 与执行纪律

- 后端按 `common-rules.md` 红-绿-重构：先写 T-SR7 失败用例再实现；
- 前端组件测试先行（T-RSEC1'）锁定可见性规则，再实现组件；
- **E2E 与 API 套件串行执行**（共用 Mongo/Redis，禁并行——`common-rules.md` Test Pitfalls）；
- 状态语义断言以契约为准，禁止断言实现细节（如具体 class 串）超出状态词/状态色映射表。

## 3. 验收标准与用例映射

### 3.1 PRD 功能点映射（功能点 1~5）

| PRD 验收标准 | 用例 | 层 |
|---|---|---|
| **F1** 列表顶部不再出现 Review 区块，活跃会话紧跟列表标题 | T-RSEC1'（DOM 结构断言）、E2E-RV1' | 单测/E2E |
| **F1** 收纳行位于底部（「已归档」上方）、形态一致（图标+名称+箭头、默认收起） | T-RSEC1'、E2E-RV1' | 单测/E2E |
| **F1** 收纳行不显示数量徽标 | T-RSEC1'（无计数节点断言）、守卫用例 | 单测 |
| **F1** 点击展开/收起交互与「已归档」一致 | T-RSEC3'（`aria-expanded` 翻转）、E2E-RV1' | 单测/E2E |
| **F2** 待审查 = 0（含仅历史）不展示收纳行 | T-RSEC2' | 单测 |
| **F2** 最后一条处理完成/自动取消后收纳行消失 | T-RSEC2'（SSE 清零）、E2E-RV3 | 单测/E2E |
| **F2** 新请求发起后收纳行自动出现（无需刷新） | T-RSEC6'、E2E-RV3（SSE→HOME_OVERVIEW refetch） | 单测/E2E |
| **F3** 展开「待审查」包含全部进行中请求（会话/文件数/等待状态） | T-API-SR7（全量 PENDING）、T-RSEC3'（渲染字段） | API/单测 |
| **F3** 已审查默认折叠、可展开、状态色区分四态 | T-RSEC3'（状态词/状态色映射表）、E2E-RV1' | 单测/E2E |
| **F3** 超出限高列表内滚动 | E2E-RV1'（`scrollHeight > clientWidth` 限高容器断言） | E2E |
| **F4** 点击待审查条目进入评审界面 | T-RSEC4'、E2E-RV1'（`?review=` → `review-panel`） | 单测/E2E |
| **F4** 点击已审查条目可回看结论 | T-RSEC4'（已审查态深链）、E2E-RV1' | 单测/E2E |
| **F5** 状态变化实时反映（通过/驳回/仅评论/取消） | T-RSEC6'、E2E-RV1'（提交后条目移入已审查） | 单测/E2E |
| **F5** 超时/会话关闭自动取消不计入待审查 | T-API-SR13、T-API-SR14、T-SR5（单测超时） | API/单测 |

### 3.2 异常与边界映射（PRD §3.5）

| 异常/边界 | 用例 | 断言要点 |
|---|---|---|
| 展开期间待审查全部清空 | E2E-RV3 | 列表清空 + 收纳行消失 |
| 仅历史无待审查 | T-RSEC2' | 整体不渲染；历史可从会话评审界面回看（E2E-RV2 深链） |
| 等待超时/会话关闭自动取消 | T-API-SR13/14 | CANCELLED 不出现在 `statuses:[PENDING]` 结果 |
| 同一会话多个 Review 请求 | T-API-SR7 | 逐条展示、互不合并 |
| 列表加载失败 | T-RSEC5' | 失败提示 + 「重试」（refetch） |
| 移动端窄屏 | E2E-RV1'（窄视口分组） | 形态一致、无横向溢出（`scrollWidth-clientWidth ≤ 1`） |
| 通知/深链直达不依赖收纳行 | E2E-RV2 | 直接打开评审 Tab |

### 3.3 零回归清单（既有能力）

| 能力 | 守护用例 |
|---|---|
| Review 发起→评审→回传闭环 | T-API-SR1/2/4、E2E-RV1 |
| 双重提交拒绝（逐字文案） | T-API-SR3 |
| homeOverview 聚合（PENDING 在前、上限 20、降级 []） | T-API-SR5 |
| ActivityRail 琥珀圆点（有待审/待审批时） | HomePage/MainLayout 既有单测 + E2E 抽样 |
| 首页关注列表（≤3 条 Review 条目） | HomePage 既有单测 |
| 「已归档」分组（无计数、懒加载） | `Sidebar.test.tsx` 既有断言 |
| 评审界面（逐文件批注、三种结论、只读回看） | ReviewPanel 既有测试 |
| `?review=` 深链消费/清除 | T-DLINK/A4 既有测试、E2E-RV2 |

## 4. 测试数据与环境要求

### 4.1 环境

| 项 | 要求 |
|---|---|
| 编排 | `aspire start && aspire wait agent-api controller-api admin-api`（禁止裸 docker 命令） |
| 服务 | agent-api（GraphQL + SSE）、controller-api（fake controller Socket.IO 接入）、MongoDB、Redis |
| 环境变量 | `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN`（必填，测试开户）/ `MONGODB_URI`（DB 断言）；超时用例单独轮次注入 `MCP_REVIEW_TIMEOUT_MS=5000` |
| 执行约束 | tests/api 串行（`fileParallelism: false`）；E2E 与 API 套件不并行；`acp-real-*` 不涉及本次 |

### 4.2 测试数据构造

| 数据 | 构造方式 |
|---|---|
| 测试用户（多用户隔离） | `tests/api/src/support/front-users.ts` `createFrontUser()`（`POST /internal/users` + login） |
| Review 请求 | fake controller `mcp:request` 中继调用平台 MCP `agent-session-preview-tools` 的 `tools/call review {files:[...], summary}`（与线上发起链路同源，T-API-SR1 同法） |
| 待审查多条/同一会话多条 | 重复调用 `review` 工具（≤50 文件上限、去重口径不变） |
| 终态四态 | `submitSessionReview`（approve/reject/comment）+ 会话关闭自动取消（`session_closed`）+ 超时取消（`timeout`，短超时轮次） |
| 归属隔离 | 用户 A/B 各建 Review，交叉查询断言空列表/`null`；同租户双成员（团队工作区 + `x-workspace-id`）A 的 Review 对 B 不可见、不可提交（T-API-SR16） |
| 会话标题补齐 | 创建会话设定 `title` 后发起 Review；删除会话复测 `sessionTitle: null` |

## 5. 技术实现方案（QA 执行流）

```mermaid
flowchart LR
    A[契约冻结合入] --> B[单测先红<br/>T-SR7 / T-RSEC1']
    B --> C[实现转绿 + 重构]
    C --> D[tests/api 按 spec 执行<br/>T-API-SR1~15]
    D --> E[tests/e2e Review 闭环<br/>E2E-RV1'/2/3]
    E --> F[零回归清单全量回归<br/>ui-ux 守卫 / Sidebar / HomePage]
    F --> G[出口准则评审 → 上线单]
```

## 6. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 E2E 改造 | 保留 E2E-RV1 断言（顶部出现） | 改写为「展开收纳行后断言」 | **B** | 交互形态变更，旧行为断言属基线腐化（Test Pitfalls：状态语义演进回填断言） |
| D2 超时用例落点 | 全部进 API 套件 | 服务层单测为主 + API 短超时独立轮次 | **B** | 等待器为进程内 Map，API 套件改 env 需重启服务，独立轮次避免污染主轮 |
| D3 状态色断言 | 断言 class 明文 | 断言状态词 + `data-review-status` 映射 | **B** | class 串属实现细节；状态词/语义映射是规格 |
| D4 可见性断言 | 断言内部数据流 | 断言 DOM 存在性 + `skip` 行为 | **B** | 可观察行为优先（TDD 规则） |

## 7. 项目结构

```
apps/agent-web/src/components/sidebar/__tests__/ReviewCollapseGroup.test.tsx   # T-RSEC1'~6'
apps/agent-web/src/__tests__/ui-ux-standards.test.tsx                          # 规范守卫（扩展/零回归）
servers/agent-api/src/services/session-review-service.test.ts                  # T-SR1~11
servers/agent-api/src/graphql/schemas/session.test.ts                          # 双写守卫
tests/api/src/agent-api/session-review.test.ts                                 # T-API-SR1~15（spec）
tests/e2e/src/session-preview.spec.ts                                          # E2E-RV1'/2/3
```

## 8. 测试覆盖要求

- 单元测试覆盖率 ≥ 80%（`common-rules.md`）；
- API 测试覆盖端点：`sessionReview` / `sessionReviews` / `submitSessionReview` / `homeOverview.sessionReviews` / SSE `session_review_*`；
- E2E 覆盖 PRD 功能点 F1~F5 主链路与异常边界各至少 1 条。

## 9. 验收标准（出口准则）

- [ ] `spec-review-module-optimization-api.md` 用例 T-API-SR1~15 全绿（含零回归基线）
- [ ] T-RSEC1'~6'、T-SR7~11 全绿；`ui-ux-standards.test.ts` 无微字号/硬编码色命中
- [ ] E2E-RV1'/2/3 通过；零回归清单全量回归通过
- [ ] lint / typecheck / build 全绿，覆盖率达标
- [ ] 失败判定口径（spec §失败判定）无豁免项

## 10. 相关文档

- API 集成测试 spec：`spec-review-module-optimization-api.md`
- 契约 / backend / frontend / infra：同目录
- 测试规范：`tests/api/AGENTS.md`、`tests/e2e/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls、TDD Workflow）
- PRD：`docs/product/draft/20261130-review-module-optimization.md`
