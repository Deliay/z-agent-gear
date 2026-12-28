---
description: 会话底部编辑器默认折叠为单行输入框并聚焦展开（Issue #922）后端 API 集成测试 spec（零后端/契约/数据变更）：范围（L3 不适用，仅契约/后端/部署/领域模型零 diff 守卫 + 会话表面契约守卫 + 既有 tests/api 会话相关套件串行回归 + 构建门禁）、Aspire 环境与串行纪律、数据准备（无新增夹具）、用例清单与断言（API-CSC-G1~G4，允许 diff 清单含本 PR 合法 PRD/提案/计划与 5 个既有 E2E 基线同步）、失败判定与执行纪律；不新增 tests/api 用例文件、不修改后端生产代码
type: Permanent
tags: [会话, 输入区, API, 契约回归, 测试Spec]
---

# 会话底部编辑器默认折叠与聚焦展开 - API 集成测试 Spec（spec-collapsible-session-composer-api）

**功能名称**：会话底部编辑器默认折叠为单行输入框、点击聚焦时再展开（Issue #922）
**关联 PRD**：[[../../product/draft/20261228-collapsible-session-composer.md]]
**关联实现计划**：[[20261228-feat-collapsible-session-composer.md]]
**关联技术提案**：[[../proposals/20261228-feat-collapsible-session-composer.md]]
**关联 Issue**：[Deliay/z-agent-gear#922](https://github.com/Deliay/z-agent-gear/issues/922)
**Spec 版本**：v1.0
**创建日期**：2026-12-28
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261228-collapsible-session-composer`
**主 PR**：[Deliay/z-agent-gear#932](https://github.com/Deliay/z-agent-gear/pull/932)
**领域模型影响**：无影响（本 spec 无新增 API 用例；被测口径不涉及领域概念、聚合、状态机、权限或持久化模型，`docs/knowledges/domain/**` 保持现状）。

> 本 spec 是 [[20261228-feat-collapsible-session-composer.md]] §3/§5 引用的**可独立执行交付物**。
> **本需求零契约变更、零后端生产代码变更、零数据库/缓存/迁移变更**：技术提案 §3.1/§3.4/§4.1/§6.1 D8 明确无 GraphQL/OpenAPI/AsyncAPI/事件/错误码/鉴权/多租户/持久化变更；`contracts/**`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 全部零改动。因此 **L3 后端 API 集成测试不适用（不新增 `tests/api/src/**` 用例文件）**；本 spec 定义的是**契约/后端零 diff 守卫 + 会话表面契约守卫 + 既有 `tests/api` 会话相关套件串行回归 + 构建/前端门禁**，用于保证 `agent-web` 输入区呈现与交互改动没有越界触碰既有会话发送/入队/纠偏/停止/配置项/只读/多租户语义。
> 在现有后端基线上，本 spec 的守卫与回归**预期直接 GREEN，不要求先出现 RED**。若出现 RED，先核对 Aspire 服务/环境变量/夹具/网络；若确认是真实契约或后端语义漂移，应停止实现/发布并回退上游方案评审，**不得修改后端生产代码或契约来迎合测试**。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/命令 | 覆盖用例 |
|---|---|---|
| 契约文件与前端 GraphQL 生成物零变更 | `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated`；`graphql:check` | API-CSC-G1、API-CSC-G2 |
| 后端五子项目生产代码、部署/编排与数据模型零变更 | `git diff --stat origin/main -- servers packages/agent-controller deploy aspire`；核对无迁移/模型/schema/resolver/service/env 变更 | API-CSC-G1 |
| 既有会话表面契约：`sendSessionMessage`、`enqueueSessionPrompt`、`steerSession`、`cancelGeneration`、`setSessionMode`、`setSessionModel`、`setSessionConfigOption`、`Session.readOnlyReason`、既有 SSE/队列/配置项操作与错误语义未增删改 | 静态对照 `contracts/agent-session.graphql`、前端 `src/graphql/{mutations,queries}.ts` 与生成物；`graphql:check` | API-CSC-G2 |
| 既有 `tests/api` 会话相关套件串行回归（证明发送/入队/纠偏/停止/配置项/只读/共享入口后端语义未受前端改动影响） | Aspire 编排 + `pnpm --dir tests/api test` 指定既有文件（按仓库实际文件名检索，不手工固化易腐清单；当前会话相关套件包括 `session.test.ts`、`session-readonly.test.ts`、`session-queue.test.ts`、`session-capabilities.test.ts` 等，以实际文件为准） | API-CSC-G3 |
| 构建/契约/前端门禁与五子项目零改动回归 | 各包 `package.json` 脚本；`apps/agent-web` L1/L2 测试与 lint/build | API-CSC-G4 |
| 前端折叠/展开/草稿摘要/内部交互/软键盘信号行为本身 | L1/L2（`apps/agent-web` 的 `composer-presentation.test.ts`、`viewport-height.test.ts`、`ViewportHeightSync.test.tsx`、`InputBox*.test/browser`、`SessionView.composerShared.browser.test.tsx` 等） | **不在本 spec**（见 §1.2） |

### 1.2 不在本 spec 范围

- **前端 UI/交互/布局/焦点/溢出/软键盘行为实现与测试**：状态机、交互守卫、折叠单行/草稿摘要/运行中停止、模态弹窗/原生选择器/命令建议/IME/语音防误收起、动态视口信号派生、共享入口与只读禁用呈现——由实现计划 §3.3/§5 的 L1/L2 测试覆盖；本 spec 不通过浏览器或 API 请求测试 CSS/布局/焦点。
- **新增后端 API 集成测试文件**：本需求无新增/修改/删除任何接口、权限、计费、工作流/会话/云容器/工作负载/配置项语义、集合/字段/索引/迁移、Redis/Socket.IO/SSE 事件、错误码或查询语义；不为无变更的接口虚构 `tests/api` 用例文件。
- **后端生产实现与单测**：不修改 `servers/**`、`packages/agent-controller/**`、`contracts/**` 或迁移；既有后端单元测试作为零改动回归，不在本 spec 重新枚举。
- **前端 L4 全栈 E2E**：不新增 E2E spec/用例、不扩大 `@smoke`；纯前端交互/布局下沉 L2（`frontend-testing-architecture.md` §6 准入红线）。受默认折叠影响的 5 个既有 E2E spec 基线断言同步（含 `session-mode-switch.spec.ts` connecting 禁用态语义演进）由实现计划 §3.5/F16/D13 负责，本 spec 的 API-CSC-G1 仅允许这 5 个文件的合法基线 diff 并保持「零新增 E2E spec/用例」负向守卫。
- **真机/人工验收**：iOS Safari/Android Chrome 软键盘覆盖与 `resizes-content`、旋转、地址栏伸缩、安全区、360px/44px 触控与共享入口真机核对由实现计划 §5/§9 的人工验收执行，不属 API 集成测试。
- **环境变量/部署/监控变更**：无新增/修改/删除环境变量、Secret、端口、镜像、K8s/Aspire manifest 或监控规则；不测试变更（无变更可测）。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑前确认 Aspire 服务/Mongo/Redis 可用。

```bash
# 1) 静态零 diff 守卫（无需服务，秒级）
git fetch origin main
git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated
git diff --stat origin/main -- servers packages/agent-controller deploy aspire
git diff --stat origin/main -- docs/knowledges/domain
# 期望：以上三条输出为空（零 diff）
git diff --name-only origin/main
# 允许的合法交付路径（完整清单）：
#   apps/agent-web/**（前端实现与 L1/L2 测试）
#   tests/e2e/src/{session,session-mode-switch,acp-baseline-fix,session-acp-server,session-preview}.spec.ts
#     （仅默认折叠基线断言同步，含 session-mode-switch connecting 禁用态语义演进；不得新增 E2E spec/用例、不改其它 spec）
#   docs/product/draft/20261228-collapsible-session-composer.md（PRD，本 PR 已提交）
#   docs/engineering/proposals/20261228-feat-collapsible-session-composer.md（完整技术提案及 §11 链接修正，本 PR 已提交）
#   docs/engineering/plan/20261228-feat-collapsible-session-composer*.md（实现方案与 API spec）
# 负向守卫：若出现 contracts/**、apps/*/src/graphql/generated/**、servers/**、packages/agent-controller/**、
# deploy/**、aspire/**、docs/knowledges/domain/**、新增 tests/e2e spec 或新增 tests/api 文件等路径 diff，判定越界失败

# 2) 既有会话表面契约守卫（静态）
grep -n "sendSessionMessage\|enqueueSessionPrompt\|steerSession\|cancelGeneration\|setSessionMode\|setSessionModel\|setSessionConfigOption\|readOnlyReason" contracts/agent-session.graphql
grep -n "sendSessionMessage\|enqueueSessionPrompt\|steerSession\|cancelGeneration\|setSessionMode\|setSessionModel\|setSessionConfigOption" apps/agent-web/src/graphql/mutations.ts
# 期望：上述既有字段/mutation 名称/定义仍在且本次分支未修改它们；无新增/删除/改名

# 3) 前端契约/类型/构建门禁
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 4) 后端五子项目零改动单测与构建回归（按各包 package.json 实际脚本）
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 5) 既有 tests/api 会话相关套件串行回归（仅 Aspire 编排；端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api
# 凭据按 tests/api/AGENTS.md 获取并注入（API_URL/ADMIN_API_URL/CONTROLLER_API_URL/INTERNAL_API_TOKEN/
# MONGODB_URI/REDIS_URL/CREDENTIAL_ENCRYPTION_KEY 等按所跑既有套件需要）
pnpm --dir tests/api test
# 如需缩小范围，按 tests/api/AGENTS.md「不维护手工用例清单」原则用文件/目录检索选取与本次会话表面相关的既有套件：
#   例：src/agent-api/session*.test.ts、session-readonly.test.ts、session-queue.test.ts、session-capabilities.test.ts 等
# 注意：以仓库实际文件名检索为准，不在本 spec 固化易腐清单
```

- **服务配置**：沿用 default Aspire 配置即可；本需求不新增测试开关、不修改 `agent-api`/`admin-api`/`controller-api`/`cloud-controller` 启动参数，不要求修改 `tests/api` 夹具。
- **测试隔离**：若执行既有 `tests/api` 套件，遵循其既有独立用户/工作区/控制器/会话夹具隔离与清理约定（各套件自管）；不跨套件共享可变状态；禁止 `db.dropDatabase()`、`syncIndexes` 或删除非本用例数据。
- **不新增测试文件/环境变量**：不创建 `tests/api/src/**/*composer*` 或 `*collapsible*` 用例（无后端面）；不新增 env；复用既有测试基础设施与运行纪律。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` | 跑既有 `tests/api` 套件时必需 | 既有 `tests/api` 默认值见 `tests/api/AGENTS.md`（`http://localhost:10001/graphql` / `10003/graphql` / `35273`）；以 `aspire describe` 实际端口为准 |
| `INTERNAL_API_TOKEN` | 跑含开户/内部回调既有套件时必需 | 既有前台测试用户开户与内部回调凭据；缺失时既有套件按自身口径显式失败 |
| `MONGODB_URI` / `REDIS_URL` | 跑依赖 DB/Redis 既有套件时必需 | 既有套件直读/直写与清理用；Aspire 自签 TLS 时按既有指引配置（如 `tlsAllowInvalidCertificates=true`） |
| `CREDENTIAL_ENCRYPTION_KEY` / `ADMIN_INITIAL_PASSWORD` 等 | 按所跑既有套件需要 | 与既有 `tests/api/AGENTS.md` 一致；本需求不新增必需变量 |
| 新增/修改/删除环境变量 | **无** | 静态零 diff 守卫应同时确认无 env 文件/manifest/部署配置变更；`agent-web` 不新增 `VITE_*` |

## 3. 数据准备（fixtures）

**不适用（无新增数据夹具/无新增数据库集合/字段/索引/迁移）。**

| # | 项 | 说明 |
|---|---|---|
| D1 | 数据库/缓存/队列模型 | 无新增/修改/删除；无迁移脚本；不执行任何迁移/回填/`syncIndexes`；折叠/展开与草稿摘要均为前端内存态，不落库、不写 Redis、不写服务端 |
| D2 | 契约与生成物 | `contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**` 零 diff；无 codegen 变更 |
| D3 | 后端生产代码 | `servers/**`、`packages/agent-controller/**` 零 diff；无 resolver/service/model/middleware/socket/SSE 变更；无新增测试文件 |
| D4 | 既有 `tests/api` 回归数据 | 沿用各既有套件自身夹具与独立用户/控制器/工作区/会话构造及清理；本 spec 不新增夹具、不直写任何集合、不要求人工 seed |
| D5 | 前端草稿 localStorage 键 | `session_input_<sessionId>`、`session_input_parts_<sessionId>` 结构/语义不变；不存储折叠偏好；本 spec 不测试浏览器存储（由 L2 覆盖） |
| D6 | 浏览器运行态 | `mode`、交互锁、`draftSummary`、`ViewportKeyboardSnapshot`、`--app-viewport-height` / `--app-viewport-offset-top` 仅前端内存运行时，不持久化、不落库、不可由 API 观测；本 spec 不测试 |

> 若实现期发现某既有 `tests/api` 套件需要不存在的前置数据/服务（如真实 harness、GitHub/LLM、K8s），按该套件既有 skip/条件口径处理，不新增 mock 或改生产代码；本需求不扩大 L3 范围。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**本需求不改变任何 GraphQL/OpenAPI/AsyncAPI/内部接口/事件/错误码/鉴权/多租户/计费/工作流/会话/配置项语义；`contracts/**` 与前端生成物零 diff；后端五子项目生产代码零 diff；无新增/修改/删除集合、字段、索引、迁移；前端只消费既有响应；不新增 `tests/api` 用例文件；不新增全栈 E2E。**

### 4.1 静态零 diff 与契约守卫（API-CSC-G1）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CSC-G1 | 契约/生成物/后端/部署/领域模型零 diff 守卫与合法 diff 范围（无需 Aspire 服务） | ① `git fetch origin main`；② 执行 `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated`；③ 执行 `git diff --stat origin/main -- servers packages/agent-controller deploy aspire`；④ 执行 `git diff --stat origin/main -- docs/knowledges/domain`；⑤ 检查 `git diff --name-only origin/main` 仅包含合法交付路径：`apps/agent-web/**`、受默认折叠影响的既有 `tests/e2e/src/{session,session-mode-switch,acp-baseline-fix,session-acp-server,session-preview}.spec.ts`（仅基线断言同步，含 `session-mode-switch.spec.ts` connecting 禁用态语义演进；不得新增 E2E spec/用例/扩大 `@smoke`、不改其它 spec）、`docs/product/draft/20261228-collapsible-session-composer.md`、`docs/engineering/proposals/20261228-feat-collapsible-session-composer.md`（完整技术提案及 §11 链接修正）、`docs/engineering/plan/20261228-feat-collapsible-session-composer*.md`；⑥ 核对无迁移文件/schema/resolver/service/model/env/镜像/K8s/Aspire manifest 变更、无新增 `tests/api` 文件 | ① `contracts/**`、两应用 `src/graphql/generated/**` diff 为空；② `servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**` diff 为空；③ `docs/knowledges/domain/**` diff 为空；④ 无迁移/模型/schema/resolver/service/env/镜像/K8s/Aspire 变更；⑤ allowed 清单之外的任何路径 diff（含新增 E2E spec/用例、新增 `tests/api` 文件冒充验收、后端/契约/领域模型变更）即判定失败并停止发布；⑥ 合法 PRD/提案/计划文档与 5 个既有 E2E 基线同步 diff 不得导致假红 |

### 4.2 会话表面契约守卫（API-CSC-G2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CSC-G2 | 输入区依赖的既有会话 GraphQL 契约未增删改（无需 Aspire 服务） | ① 对照 `contracts/agent-session.graphql` 检索既有 `sendSessionMessage`、`enqueueSessionPrompt`、`steerSession`、`cancelGeneration`、`setSessionMode`、`setSessionModel`、`setSessionConfigOption`、`Session.readOnlyReason`、既有 `QueuedPrompt`/错误码口径；② 对照 `apps/agent-web/src/graphql/{mutations,queries}.ts` 与 `src/graphql/generated/{schema,operations}.ts`；③ `git diff origin/main -- contracts/agent-session.graphql apps/agent-web/src/graphql` 检查无变化；④ 执行 `pnpm --dir apps/agent-web run graphql:check` | ① 上述既有 mutation/字段/入参/错误语义定义仍在且未被删除/改名/改类型；② 前端 operation 与生成物一致，`graphql:check` 零错误；③ 无新增/删除会话字段、队列/纠偏/停止/配置项/只读/权限语义变更；④ 若出现任一契约 diff 或 `graphql:check` 失败，判定失败并停止实现（不得手改生成物或放宽契约） |

### 4.3 既有 `tests/api` 会话相关套件串行回归（API-CSC-G3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CSC-G3 | 既有会话/只读/队列/配置项相关 `tests/api` 套件串行回归（需 Aspire + Mongo/Redis；按实际文件名检索选取） | ① `aspire start && aspire wait admin-api agent-api && aspire wait controller-api`；② 按 `tests/api/AGENTS.md` 获取端口与凭据；③ 执行 `pnpm --dir tests/api test`（或按实际文件名检索运行与本次会话输入区消费面相关的既有套件：`session*.test.ts`、`session-readonly.test.ts`、`session-queue.test.ts`、`session-capabilities.test.ts` 等，以实际文件为准）；④ 确认未与 `tests/e2e` 并行同一套服务；⑤ 记录执行命令、套件列表、通过/跳过数量、失败原文（若有） | ① 无新增长期失败/超时；所有既有套件按自身基线全绿（既有 skip 按原口径显式记录，不新增 skip）；② 既有发送/队列（`enqueueSessionPrompt`）/纠偏（`steerSession`）/停止（`cancelGeneration`）/模式/模型/配置项/只读六场景/鉴权与多租户语义无回归；③ 无因前端改动触发的额外接口请求/轮询/SSE 订阅；④ 串行执行且未与 E2E 并行；⑤ 若某项失败，按 §5 失败判定定位为环境/夹具/既有基线问题或真实后端回归 |

### 4.4 构建与契约门禁（API-CSC-G4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CSC-G4 | `agent-web` 契约/构建/前端门禁与后端五子项目零改动回归 | ① `pnpm --dir apps/agent-web run graphql:check`、`lint`、`build`；② `pnpm --dir apps/agent-web run test:unit` 与 `test:browser`；③ 执行后端五子项目 `test` 与 `build`（按实际脚本名） | ① `graphql:check` 零错误、`lint` 零错误、`build`（含 `tsc -b`）零错误；② 前端 L1 守卫（唯一 `visualViewport` 消费者、无 `h-screen`/静态 `vh`、无直接 `console.*`、无微字号/硬编码色、`CommandSuggest max-w-full`、`InputBox inert`）与 L2 unit/browser 全绿；③ 后端五子项目既有单测/构建全绿、无生产代码/契约 diff；④ 任一命令失败即阻断发布，不得修改后端生产代码/契约或放宽前端守卫来通过 |

> 覆盖映射：API-CSC-G1 → 实现计划 §3.1/§3.2/§3.4 与 §8.2 D10/D11；API-CSC-G2 → 实现计划 §3.1 契约守卫与 §8.2 D10；API-CSC-G3 → 实现计划 §3.2 后端回归与 §5 L3；API-CSC-G4 → 实现计划 §3.1/§3.5 契约/前端门禁、§5 L1/L2 与 §7.1 发布前准备；前端折叠/展开/交互/软键盘行为验收不在本 spec，见实现计划 §5/§9 checklist。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **契约/生成物漂移（API-CSC-G1/G2）**：`contracts/**`、`apps/*/src/graphql/generated/**` 或 `apps/agent-web/src/graphql/{mutations,queries}.ts` 出现任何 diff（新增/删除/改名字段、类型、入参、枚举、错误码、事件、文档口径）；既有会话 mutation/字段/只读/队列/纠偏/停止/配置项语义缺失或改名；或本需求未经上游方案评审擅自新增契约；或绕过 `graphql:check` 手改生成物。
2. **后端生产/数据/部署/领域越界或合法范围外 diff（API-CSC-G1）**：`servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**` 出现任何 diff；出现生产代码、迁移、模型、schema、resolver、service、镜像、K8s manifest、环境变量或依赖变更（即使测试通过也判定失败——违反零后端/零数据/零领域/零环境变量范围）；新增 `tests/e2e/src/*.spec.ts`（新增 spec 文件）/新增 E2E 用例/扩大 `@smoke`；改动 5 个允许清单之外的既有 spec；新增 `tests/api` 文件冒充前端验收；或把本 PR 合法交付路径（PRD、完整技术提案、计划/API spec、5 个既有 E2E 基线同步）误判为越界导致假红。
3. **既有 API 回归红灯（API-CSC-G3）**：既有 `tests/api` 会话相关套件出现新增失败/超时/断言放宽/新增 skip；发送/队列/纠偏/停止/模式/模型/配置项/只读六场景/鉴权与多租户语义回归；或未通过 Aspire 编排/直接使用 Docker 命令/与 `tests/e2e` 并行导致环境型失败未隔离重跑。
4. **契约/构建/前端门禁失败（API-CSC-G4）**：`graphql:check` 失败、`lint` 失败、`build`/`tsc -b` 失败、前端 L1 守卫（唯一 `visualViewport` 消费者/无静态 `vh`/`h-screen` 或无直接 `console.*` 或 UI-UX 守卫）或 L2 unit/browser 失败、后端五子项目单测/构建失败；或为通过测试修改后端生产代码/契约、放宽守卫白名单/跳过失败用例/使用固定 `waitForTimeout` 冒充异步等待。
5. **测试自身失败**：未使用 `git fetch origin main` 或基线过旧导致 diff 误判；把前端 L1/L2 失败强行归因于 L3；将本 spec 误执行为新增后端用例（要求不存在的 `tests/api/src/**composer*.test.ts`）；未记录执行命令/套件/通过数量；泄漏 token/连接串/敏感信息（含草稿/语音/附件内容）；在共享服务上并行 `tests/e2e` 造成假失败；修改后端生产行为迎合测试；与实现计划范围不一致（如声称新增 API/数据库/环境变量变更）。

### 5.2 执行纪律

- **零后端/零契约原则**：本 spec 是回归/守卫型交付物，在现有后端基线上必须直接通过；若失败先确认环境/Aspire 服务/Mongo/Redis/端口/凭据/既有套件基线，再定位是否真实契约或后端语义漂移；确认为真实漂移则**停止实现与发布，按工作流规则回退上游方案评审（`rejectCurrentNode` 或评审意见流程）**，不得修改后端生产代码、契约或迁移掩盖差异。
- **服务编排**：仅允许 Aspire（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo/Redis 可用。
- **静态守卫与回归顺序**：先执行无服务的 API-CSC-G1/G2 零 diff 与契约守卫（秒级阻断越界改动），再执行 API-CSC-G4 构建/前端门禁，最后在 Aspire 环境按需串行执行 API-CSC-G3 既有 `tests/api` 会话相关套件；任一层失败即停止后续发布步骤并保留失败上下文。
- **不维护手工用例清单**：`tests/api/AGENTS.md` 明确禁止在文档列举具体用例/文件清单；本 spec 如需运行既有套件，按仓库实际文件名与 `tests/api/AGENTS.md` 指引检索选取与本次会话输入区依赖面相关的既有套件，不在本文件固化易腐清单。
- **通过标准**：API-CSC-G1 零 diff 通过 + API-CSC-G2 会话契约守卫通过 + API-CSC-G4 门禁全绿 + API-CSC-G3 既有会话相关套件串行回归全绿（既有 skip 按原口径显式记录，不新增 skip）+ 独立 API spec 文档已随实现计划提交到 `feature/20261228-collapsible-session-composer` 分支；通过后按实现计划 §7.1 发布 `agent-web` 静态产物。
