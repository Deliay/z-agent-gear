---
description: Workgroup 优化（#648）测试方案——测试策略总览、验收标准与用例映射、测试数据与环境要求
type: Permanent
---

# Workgroup 优化 - 技术提案（qa：测试策略与验收）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: 无（测试交付物；被测领域口径见 `docs/knowledges/domain/C0-工作群组/`）

> 契约输入：[[proposal-workgroup-optimization-contract.md]]；实现：[[proposal-workgroup-optimization-backend.md]]、
> [[proposal-workgroup-optimization-frontend.md]]。后端 API 集成测试的独立 spec 见 [[spec-workgroup-optimization-api.md]]
> （范围/环境/数据准备/用例清单与断言/失败判定可单独执行）。

## 1. 概述

### 1.1 背景

本期四个功能点横跨 MCP 工具面（编排检索、成员配置）、GraphQL 读写面（归档过滤、worktree 清理）
与前端交互面（归档折叠、Worktrees 页签、联动弹窗）。风险集中在：**不可逆破坏性操作**（强制销毁目录）、
**破坏性 × 失败不阻塞**的组合语义（归档联动清理）、**存量兼容**（零迁移回归）。

### 1.2 目标

1. 全部 PRD 验收标准可被自动化用例映射（§3 映射表逐条对应）。
2. 破坏性操作（强制销毁）的行为矩阵穷举：越界拒绝、幂等、先停后删、失败待清理可重试。
3. 既有工作组能力（建组、角色、消息、未读、`@人类`）零回归。
4. 测试可在 Aspire 编排环境一键复现（tests/api + tests/e2e 口径与仓库 AGENTS 一致）。

### 1.3 范围

| 层 | 载体 | 新增用例前缀 |
|---|---|---|
| 单元测试（agent-api） | Vitest | T-WGH* / T-WGC* / T-WGWT* / T-MIG33* |
| 契约守卫 | Vitest | T-WGSCHEMA1（扩展）/ T-WGMCP12~16 |
| 前端组件 | Vitest + RTL | T-WGAR-WEB* / T-WGWT-WEB* / T-WGC-WEB* |
| **API 集成测试** | tests/api | API-WGH* / API-WGC* / API-WGWT* / API-WGAR*（详见 [[spec-workgroup-optimization-api.md]]） |
| E2E | tests/e2e（Playwright） | E2E-WGAR* / E2E-WGWT* |
| 回归 | 既有套件 | API-WG1~5 / API-WGO1~2 / T-WG* / T-WGO* / E2E-WG* / E2E-WGO* |

## 2. 测试策略总览

### 2.1 分层策略（测试金字塔 + 风险加权）

```mermaid
graph TD
    subgraph 单元层（快、穷举）
        U1[validateMemberAgentConfig 纯函数矩阵]
        U2[清理状态机 CAS / 路径守卫]
        U3[harness 适配错误映射]
        U4[迁移 033 幂等]
    end
    subgraph 集成层（真实 Mongo/Redis + fake controller）
        A1[API-WGH 编排检索]
        A2[API-WGC 成员配置快照]
        A3[API-WGWT worktree 清理]
        A4[API-WGAR 归档过滤与联动]
    end
    subgraph E2E 层（UI 关键路径）
        E1[归档折叠全流程]
        E2[Worktrees 页签销毁/重试]
        E3[归档弹窗联动]
    end
    U1 --> A1
    U2 --> A3
    A1 --> E1
    A3 --> E2
    A4 --> E3
```

- **破坏性行为重心在集成层**：强制销毁依赖 `git:worktree:remove`/`fs:remove-dir` 命令时序与会话关闭顺序，
  单测 mock 无法覆盖「先停后删」的真实顺序（common-rules Test Pitfalls：fake controller 引入延迟变体）。
- **穷举矩阵重心在单元层**：三项配置组合、状态机转移、越界判定为纯逻辑，表驱动穷举。

### 2.2 TDD 节奏（红-绿-重构）

1. 每个行为先写失败测试（如「三项只传部分 → INVALID_PARAMS」），再写最少实现。
2. 状态机语义（`NONE/FAILED/PENDING/REMOVED`）先用单测锁定转移表，再实现 CAS 写入。
3. 守卫类（schema 双写、错误白名单逐字、`no-console`）保持常绿，作为重构护栏。
4. **禁止 RED 状态重构**；状态语义演进后全局回填测试断言（防基线腐化）。

### 2.3 测试类型与工具

| 类型 | 工具 | 覆盖 |
|---|---|---|
| 单元 | Vitest | 纯函数、状态机、适配层、迁移 |
| 契约守卫 | Vitest（parse/print 比对） | GraphQL 双写、MCP 工具定义、错误白名单 |
| API 集成 | tests/api（Aspire + fake controller Socket.IO + 真实 Mongo/Redis） | 全部 GraphQL/MCP 行为矩阵 |
| E2E | tests/e2e（Playwright，串行 workers:1） | UI 关键路径与交互确认 |
| 回归 | 既有全量套件 | 零回归证明 |

## 3. 验收标准与用例映射（PRD §1.3 / §3.2 逐条）

### 3.1 功能点 1：编排者检索 harness 与模式/模型

| PRD 验收标准 | 用例 | 断言要点 |
|---|---|---|
| 编排者无需新建会话即可获得可用 harness 清单（仅含可用项） | API-WGH1 | `harness_list` 返回仅 `available:true` 项；无需另开会话 |
| 指定 harness 后可获得模式/模型清单及默认值 | API-WGH2 | `harness_options` 含 modes/models/defaultModeId/defaultModelId |
| 控制器离线/超时返回明确可重试提示，不静默空列表 | API-WGH3 | fake 不回 `acp:check`/`acp:probe-options` → `HARNESS_OPTIONS_UNAVAILABLE`（isError，含重试文案），**响应不含空 harnesses 数组冒充成功** |
| 仅编排者可执行 | API-WGH4 / T-WGH3 | 普通成员调用 → `FORBIDDEN`；无 scope → `SCOPE_REQUIRED` |

### 3.2 功能点 2：成员级 harness/模式/模型配置

| PRD 验收标准 | 用例 | 断言要点 |
|---|---|---|
| 指定 harness 与组默认不同时，成员会话实际以指定 harness 运行 | API-WGC2 | fake controller 捕获 `acp:start` 载荷 `serverType`=成员快照 |
| 三项只指定一部分被拒绝；三项齐全合法时生效 | API-WGC1 / T-WGC1 | 部分 → `INVALID_PARAMS` 且**成员行数不变**；齐全 → 快照落库 |
| 模式/模型留空按 harness 默认运行 | API-WGC3 | `''` → `acp:start` 不带 mode/model 覆盖 |
| 不可用项创建失败并返回可用清单，不产生成员 | API-WGC4 / T-WGC2 | `HARNESS_NOT_AVAILABLE`/`MODE_NOT_AVAILABLE`/`MODEL_NOT_AVAILABLE` 附清单；DB 断言无新成员行 |
| Dashboard 区分「继承」与「覆盖」 | T-WGC-WEB1 / E2E-WGWT1 | `agentConfig=null` → 继承徽标；快照 → 覆盖徽标与快照值 |

### 3.3 功能点 3：已归档折叠展示

| PRD 验收标准 | 用例 | 断言要点 |
|---|---|---|
| 归档后移入折叠区，默认收起、无计数 | E2E-WGAR1 / T-WGAR-WEB1 | 折叠行无数字；归档条目置灰无未读徽标 |
| 首次展开才加载；展开/收起不丢选中 | T-WGAR-WEB2 / E2E-WGAR2 | `skip` 断言首次展开才发请求；收起再展开不重复请求 |
| 已归档详情页只读回看、发送禁用 | E2E-WGAR3 / API-WGAR2 | 输入区禁用；服务端 `sendWorkgroupMessage` 对 ARCHIVED 拒绝（`INVALID_STATE`） |
| 不带过滤条件的既有查询行为不变 | API-WGAR1 | `workgroups` 无参 = 活跃+已归档全量（与现状一致） |

### 3.4 功能点 4：Worktree 集中管理

| PRD 验收标准 | 用例 | 断言要点 |
|---|---|---|
| 页签列出全部成员 Worktree（含已销毁成员），分支/路径/清理状态正确 | API-WGWT1 / E2E-WGWT1 | 含 DESTROYED 成员行；存量成员自动补登记（迁移 033） |
| 单个销毁活跃成员先结束会话（记录保留），目录强制删除 | API-WGWT2 / E2E-WGWT2 | `acp:stop` 先于 `git:worktree:remove`；Session 仍可只读查询 |
| 批量销毁返回成功/失败统计；失败「待清理」可重试，归档不被阻塞 | API-WGWT3 / API-WGAR3 | 统计 `{destroyed,failed,skipped,rejected}`（越界计入 `rejected` 不计 `failed`）；FAILED 行 `cleanupError`；归档结果不受影响 |
| 归档弹窗数量 + 默认勾选；确认后目录删除；取消则保留可后续清理 | E2E-WGWT3 / API-WGAR3 | `destroyWorktrees:true/false` 两分支；false → 状态保持 `NONE` |
| 控制器离线时归档成功、Worktree 标待清理；恢复后重试成功 | API-WGAR4 / API-WGWT5 | 离线 → 归档成功 + FAILED；恢复后 `destroy…` 重试 → REMOVED |
| 越界路径销毁被拒绝 | API-WGWT4 / T-WGWT3 | 拒绝且 `cleanupState` 不变（不标 FAILED） |
| 提示词明确告知独立 Worktree/强制销毁/及时提交推送 | T-WGWT-P1 | `workgroup-prompts` 文案断言（含「未提交改动将丢失」「及时提交并推送」） |

### 3.5 兼容与回归（PRD §4.3）

| 要求 | 用例 |
|---|---|
| 存量工作组零迁移（标注「继承」、worktree 自动补登记） | API-WGC5（继承回退）/ API-WGWT1（补登记）/ T-MIG33* |
| 既有能力零回归 | API-WG1~5、API-WGO1~2、T-WG1~8、T-WGO1~12、E2E-WG1~6、E2E-WGO1~4 全绿 |
| 工作流/普通会话 Worktree 生命周期不受影响 | tests/api `worktree.test.ts` A1~A10 回归绿 |

## 4. 测试数据与环境要求

### 4.1 环境（与 `tests/api/AGENTS.md` / `tests/e2e/AGENTS.md` 一致）

```bash
# 唯一允许的编排方式
aspire start && aspire wait agent-api && aspire wait agent-web
```

| 变量 | 用途 | 必需性 |
|---|---|---|
| `API_URL` | agent-api GraphQL | 必需 |
| `CONTROLLER_API_URL` | fake controller Socket.IO（**不带 /graphql**） | 必需 |
| `INTERNAL_API_TOKEN` | 造用户（`POST /internal/users`） | 必需 |
| `MONGODB_URI` | DB 断言（成员快照/清理状态/迁移核对） | API-WGWT*/API-WGC* 必需（缺省对应用例显式 skip 并标注） |
| `BASE_URL` | agent-web（E2E） | E2E 必需 |
| `REDIS_URL` | 直连断言（能力/选项缓存） | 可选（探测类断言用） |

> E2E 与 API 套件**串行**执行（`workers:1`，common-rules：二者共用服务并行会超时假失败）。

### 4.2 测试数据准备（fixtures）

| 夹具 | 构造方式 | 用途 |
|---|---|---|
| 用户/工作组 | `createFrontUser` + GraphQL `createWorkgroup`（或 MCP `workgroup_create`） | 全部用例基线 |
| 成员（差异化配置） | fake controller MCP relay `role_create`（带/不带三项） | API-WGC* |
| 存量成员（无快照/无 worktree 登记） | `MONGODB_URI` 直插 `workgroupmembers`（缺 `agentConfig`/`worktreePath`） | API-WGC5 / API-WGWT1 / T-MIG33* |
| worktree 目录 | fake controller 应答 `git:worktree:add:result`（写 `worktreePath`） | API-WGWT* |
| 离线/超时控制器 | fake controller 不应答（或 `startDelayMs` 延迟变体） | API-WGH3 / API-WGAR4 |
| 越界路径 | 直改成员行 `worktreePath` 至作用域外（`MONGODB_URI`） | API-WGWT4 |
| 清理失败 | fake 对 `git:worktree:remove`/`fs:remove-dir` 回 failure | API-WGWT3/5 |
| 已归档组 | GraphQL `archiveWorkgroup` | API-WGAR2 / E2E-WGAR3 |

**fake controller 应答清单**（新增断言依赖）：`acp:check`、`acp:probe-options`、`acp:start`、`acp:stop`、
`git:worktree:add`、`git:worktree:remove`（含 force 载荷断言）、`fs:remove-dir`；延迟变体用于慢启动场景。

### 4.3 数据隔离与清理

- 每条破坏性用例**独立用户 + 独立工作组**（避免 `workgroups`/`workgroupWorktrees` 计数互污）。
- 用例结束清理：删除工作组（`destroyWorktrees:false`，避免二次销毁干扰断言）+ fake controller 断开。
- 共享 Mongo 断言用后即弃（不依赖执行顺序）；禁用多 worker 并行（套件级串行）。

## 5. 失败判定（全局口径）

1. **断言失败即红**：错误 code/文案逐字比对（白名单口径），不得用「包含」放宽破坏性语义断言。
2. **超时判定**：命令轮询（`git:worktree:*` 结果键）超过既有上限未回执 → 用例失败（不静默跳过）。
3. **禁静默 skip**：必需变量缺失的用例显式报错或显式 `skipIf` + 标题标注（对齐仓库口径）；核心验收用例
   （API-WGC2、API-WGWT2、API-WGAR3）**不允许 skip**。
4. **假失败甄别**：动画/尺寸类断言用 `clientWidth`；E2E 溢出断言 `scrollWidth - clientWidth ≤ 1`；
   fake controller 秒回掩盖竞态时引入 `startDelayMs` 变体重跑确认。
5. **失败留证**：失败用例保留 fake controller 收到的命令序列断言（先停后删顺序），便于定位时序回归。

## 6. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D-Q1 破坏性语义测试层 | 单测 mock | 集成层真实命令序列 | **B** | 「先停后删」「回退 fs:remove-dir」是时序行为，mock 断言易假绿 |
| D-Q2 存量兼容构造 | 走 API 造旧形态 | `MONGODB_URI` 直插 | **B** | API 无法造「无快照存量」；直插最真实 |
| D-Q3 核心用例 skip 策略 | 缺变量全 skip | 核心用例不允许 skip | **B** | 防「绿但没测」；对齐 T-AC5 口径 |
| D-Q4 E2E 与 API | 并行 | 串行 | **串行** | common-rules Test Pitfalls：共用服务并行超时假失败 |
| D-Q5 越界断言 | 断言错误文案 | 断言「状态不变 + 拒绝」 | **B** | 防止实现把越界标成 FAILED 诱导重试 |

## 7. 项目结构（测试落点）

```
servers/agent-api/src/services/workgroup/
├── harness-capability.test.ts        # T-WGH*
├── worktree-cleanup.test.ts          # T-WGWT*
├── service.test.ts                   # T-WGC*（扩展）
└── handler.test.ts                   # T-WGMCP12~16（扩展）
servers/agent-api/src/migrations/033-workgroup-worktree-backfill.test.ts   # T-MIG33*
apps/agent-web/src/components/…/__tests__/                                  # T-WGAR-WEB* / T-WGWT-WEB* / T-WGC-WEB*
tests/api/src/agent-api/workgroup-optimization.test.ts                      # API-WGH/WGC/WGWT/WGAR（见 spec）
tests/e2e/src/workgroup.spec.ts                                             # E2E-WGAR* / E2E-WGWT*（扩展）
```

## 8. 验收标准（测试交付）

- [ ] §3 映射表每条 PRD 验收标准至少 1 条自动化用例覆盖，且全绿。
- [ ] [[spec-workgroup-optimization-api.md]] 全量用例可独立执行并通过。
- [ ] 破坏性行为矩阵（越界/幂等/先停后删/失败不阻塞）全部覆盖。
- [ ] 既有工作组与 worktree 套件零回归（§3.5）。
- [ ] 守卫测试（schema 双写、错误白名单、no-console、UI 规范守卫）全绿。

## 9. 相关文档

- [测试 spec] [[spec-workgroup-optimization-api.md]]
- [契约] [[proposal-workgroup-optimization-contract.md]]
- [PRD] `docs/product/draft/20261130-workgroup-optimization.md`
- [测试规范] `tests/api/AGENTS.md`、`tests/e2e/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls）
- [领域模型] `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（错误文案逐字口径）
