---
description: 站内浏览 GitHub Issue 详情内容无法滚动修复（Issue #950）后端 API 集成测试 spec（零后端/契约/数据变更）：范围（L3 不适用，仅契约/后端/部署零 diff 守卫、既有 tests/api 串行回归与构建门禁）、Aspire 环境与串行纪律、数据准备（无新增夹具/无迁移）、用例清单与断言（API-GITS-G1~G3）、失败判定与执行纪律；不新增 tests/api 用例文件、不修改后端生产代码
type: Permanent
tags: [GitHub, Issue, 滚动, API, 契约回归, 测试Spec]
---

# 站内浏览 GitHub Issue 详情内容可滚动 - API 集成测试 Spec（spec-github-issue-detail-scroll-api）

**功能名称**：站内浏览 GitHub Issue 详情内容可滚动（Issue #950）
**关联 PRD**：[[../../product/draft/20270101-github-issue-detail-scroll.md]]
**关联实现计划**：[[20270101-fix-github-issue-detail-scroll.md]]
**关联技术提案**：[[../proposals/20270101-fix-github-issue-detail-scroll.md]]
**关联 Issue**：[Deliay/z-agent-gear#950](https://github.com/Deliay/z-agent-gear/issues/950)
**Spec 版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-detail-scroll`
**主 PR**：[Deliay/z-agent-gear#989](https://github.com/Deliay/z-agent-gear/pull/989)
**领域模型影响**：无影响（本 spec 无新增 API 用例；被测口径不涉及领域概念、术语、上下文边界、聚合、状态机、权限或持久化模型，`docs/knowledges/domain/**` 保持现状）。

> 本 spec 是 [[20270101-fix-github-issue-detail-scroll.md]] §3.5 / §5 / §7 引用的**可独立执行交付物**。
> **本需求零契约变更、零后端生产代码变更、零数据库/缓存/迁移变更**：技术提案 §3.1（GraphQL/OpenAPI/事件与错误码无变更）、§3.3（鉴权与多租户边界无变更）、§4（数据库/缓存/领域模型无变更）与 §2.2/§5（纯前端布局/滚动修复）明确无后端接口、契约或数据变更；`contracts/**`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 全部零改动。因此 **L3 后端 API 集成测试不适用（不新增 `tests/api/src/**` 用例文件）**；本 spec 定义的是**契约/后端/部署零 diff 守卫 + 既有 `tests/api` 相关套件串行回归 + 构建/前端门禁**，用于保证前端滚动与布局修复没有越界触碰后端接口、数据语义或部署配置。
> 在现有后端基线上，本 spec 的守卫与回归**预期直接 GREEN，不要求先出现 RED**。若出现 RED，先核对 Aspire 服务/环境变量/夹具/网络/端口；若确认是真实契约、后端语义或部署漂移（例如字段被删改、错误码变化、后端源码/迁移被改），应停止实现/发布并按工作流规则回退上游方案评审（`rejectCurrentNode` 或评审意见流程），**不得修改后端生产代码、契约、迁移或部署配置来迎合测试**。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/命令 | 覆盖用例 |
|---|---|---|
| 契约文件与前端 GraphQL 生成物零变更（`contracts/**`、`apps/agent-web/src/graphql/generated/**`） | `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated`；`pnpm --dir apps/agent-web run graphql:check` | API-GITS-G1 |
| 后端五子项目、部署/编排与数据模型零变更（agent-api / admin-api / controller-api / cloud-controller / agent-controller；无迁移/模型/schema/resolver/service/env 变更） | `git diff --stat origin/main -- servers packages/agent-controller deploy aspire`；`git diff --name-only origin/main` | API-GITS-G1 |
| 既有 `tests/api` 相关套件串行回归（证明后端契约与既有读模型/会话/反馈/创建流程语义未受前端改动影响） | Aspire 编排 + `pnpm --dir tests/api test`（按仓库实际文件名检索相关既有套件，不维护手工清单） | API-GITS-G2 |
| 前端 L1/L2 门禁与后端五子项目既有单测/构建回归 | 各包 `package.json` 脚本（`graphql:check`、`lint`、`build`、`test:unit`、`test:browser`；五子项目 `test`/`build`） | API-GITS-G3 |
| 前端滚动/布局/位置恢复行为本身 | L1/L2（`apps/agent-web` 的 `GitHubTrackerScroll.browser.test.tsx`、`GitHubTrackerPage.browser.test.tsx`、unit 回归） | **不在本 spec**（见 §1.2） |

### 1.2 不在本 spec 范围

- **前端 UI/布局/滚动/固定返回栏/位置恢复实现与测试**：`apps/agent-web/src/pages/GitHubTrackerPage.tsx`、`apps/agent-web/src/components/github/GitHubTrackerPanel.tsx` 的高度约束链、非面板状态矮窗口局部滚动、移动端返回栏 sticky、详情切换 `scrollTop` 复位、移动端列表位置保存/恢复/上下文清理——由实现计划 §3.3 / §5 的 L1/L2 测试覆盖；本 spec 不通过浏览器或 API 请求测试 CSS/布局/滚动几何。
- **新增后端 API 集成测试文件**：本需求无新增/修改/删除任何接口、字段、错误码、权限、多租户边界、GitHub Tracker 读取/缓存/授权、Issue 建会话、PR 反馈回传、工作流/会话语义、集合/字段/索引/迁移、Redis/Socket.IO/SSE 事件或部署配置；不为无变更的接口虚构 `tests/api` 用例文件。
- **后端生产实现与单测**：不修改 `servers/**`、`packages/agent-controller/**`、`contracts/**` 或迁移；既有后端单元测试作为零改动回归，不在本 spec 重新枚举。
- **前端 L4 全栈 E2E**：不新增 E2E 用例、不扩大 `@smoke`；纯布局问题下沉 L2（`frontend-testing-architecture.md` §6 准入红线）。
- **真机/人工验收**：移动端 375px 单列钻取、返回栏固定、地址栏/工具栏显隐、旋屏与只读/创建会话/PR 反馈等体验验证由实现计划 §5 / §9 的人工验收执行，不属 API 集成测试。
- **环境变量/部署/监控变更**：无新增/修改/删除环境变量、Secret、端口、镜像、K8s/Aspire manifest 或监控规则；不测试变更（无变更可测）。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑前确认 Aspire 服务/Mongo/Redis 可用。

```bash
# 1) 静态零 diff 守卫（无需服务，秒级阻断越界改动）
git fetch origin main
git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated
git diff --stat origin/main -- servers packages/agent-controller deploy aspire
git diff --stat origin/main -- apps/admin-web docs/knowledges/domain
# 期望：以上输出为空（零 diff）；若本分支新提交仅包含 apps/agent-web 实现/测试与 docs/engineering/plan/20270101-fix-github-issue-detail-scroll*.md，不得出现上述路径

# 2) 前端契约/类型/构建/测试门禁
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 3) 后端五子项目零改动单测与构建回归
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 4) 既有 tests/api 相关套件串行回归（仅 Aspire 编排；端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
# 按 tests/api/AGENTS.md 获取端点与凭据，注入所跑既有套件所需环境变量
# （API_URL/ADMIN_API_URL/CONTROLLER_API_URL/INTERNAL_API_TOKEN/
#  MONGODB_URI/REDIS_URL/CREDENTIAL_ENCRYPTION_KEY 等）
pnpm --dir tests/api test
# 如需缩小范围，按 tests/api/AGENTS.md「不维护手工用例清单」原则用文件/目录检索选取与本次前端消费面相关的既有套件：
#   agent-api：以 github-tracker / github / session / repo-workflow 等命名的既有 *.test.ts（以仓库实际文件名为准）
#   admin-api：既有管理后台基础套件（本需求不涉及，可按全量常规套件回归）
# 注意：以仓库实际文件名检索为准，不在本 spec 固化易腐清单
```

- **服务配置**：沿用 default Aspire 配置即可；本需求不新增测试开关、不修改 `agent-api` / `admin-api` / `controller-api` / `cloud-controller` 启动参数，不要求修改 `tests/api` 夹具。
- **测试隔离**：若执行既有 `tests/api` 套件，遵循其既有独立用户/工作区/夹具隔离与清理约定（各套件自管）；不跨套件共享可变状态；禁止 `db.dropDatabase()`、`syncIndexes` 或删除非本用例数据。
- **不新增测试文件/环境变量**：不创建 `tests/api/src/**/*github-scroll*` 或类似用例文件（无后端面）；不新增 env；复用既有测试基础设施与运行纪律。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `ADMIN_API_URL` / `CONTROLLER_API_URL` | 跑既有 `tests/api` 套件时必需 | 既有 `tests/api` 默认值见 `tests/api/AGENTS.md`（`http://localhost:10001/graphql` / `10003/graphql` / `35273`）；以 `aspire describe` 实际端口为准 |
| `INTERNAL_API_TOKEN` | 跑含开户/内部回调既有套件时必需 | 既有前台测试用户开户与内部回调凭据；缺失时既有套件按自身口径显式失败 |
| `MONGODB_URI` / `REDIS_URL` | 跑依赖 DB/Redis 既有套件时必需 | 既有套件直读/直写与清理用；Aspire 自签 TLS 时按既有指引配置（如 `tlsAllowInvalidCertificates=true`） |
| `CREDENTIAL_ENCRYPTION_KEY` / `ADMIN_INITIAL_PASSWORD` / `GITHUB_*` mock 配置等 | 按所跑既有套件需要 | 与 `tests/api/AGENTS.md` 一致；本需求不新增必需变量 |
| 新增/修改/删除环境变量 | **无** | 静态零 diff 守卫应同时确认无 env 文件/manifest/部署配置变更 |

## 3. 数据准备（fixtures）

**不适用（无新增数据夹具/无新增数据库集合/字段/索引/迁移）。**

| # | 项 | 说明 |
|---|---|---|
| D1 | 数据库/缓存/队列模型 | 无新增/修改/删除；无迁移脚本；不执行任何迁移/回填/`syncIndexes` |
| D2 | 契约与生成物 | `contracts/**`、`apps/agent-web/src/graphql/generated/**` 零 diff；无 codegen 变更 |
| D3 | 后端生产代码 | `servers/**`、`packages/agent-controller/**` 零 diff；无 resolver/service/model/middleware/socket/SSE 变更 |
| D4 | 既有 `tests/api` 回归数据 | 沿用各既有套件自身夹具与独立用户/控制器/工作区/会话构造及清理；本 spec 不新增夹具、不直写任何集合、不要求人工 seed |
| D5 | 浏览器运行态（滚动位置/布局） | `scrollTop`、`savedListScrollTopRef`、高度约束均为前端内存/DOM 态，不持久化、不落库、不可由 API 观测；本 spec 不测试 |

> 若实现期发现某既有 `tests/api` 套件需要不存在的前置数据/服务（如真实 harness、GitHub/LLM、K8s），按该套件既有 skip/条件口径处理，不新增 mock 或改生产代码；本需求不扩大 L3 范围。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**本需求不改变任何 GraphQL/OpenAPI/AsyncAPI/内部接口/事件/错误码/鉴权/多租户/GitHub Tracker 读取与缓存/Issue 建会话/PR 反馈回传/工作流/会话语义；`contracts/**` 与前端生成物零 diff；后端五子项目生产代码零 diff；无新增/修改/删除集合、字段、索引、迁移；前端只消费既有响应；不新增 `tests/api` 用例文件；不新增全栈 E2E。**

### 4.1 静态零 diff 与契约守卫（API-GITS-G1）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-GITS-G1** | 契约/生成物/后端/部署/管理后台/领域模型零 diff 守卫（无需 Aspire 服务） | ① `git fetch origin main`；② 执行 `git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated`；③ 执行 `git diff --stat origin/main -- servers packages/agent-controller deploy aspire`；④ 执行 `git diff --stat origin/main -- apps/admin-web docs/knowledges/domain`；⑤ 可选：`git diff --name-only origin/main` 核对仅允许 `apps/agent-web/src/pages/GitHubTrackerPage.tsx`、`apps/agent-web/src/components/github/GitHubTrackerPanel.tsx`、对应 `apps/agent-web/src/**/__tests__/**` 测试文件与 `docs/engineering/plan/20270101-fix-github-issue-detail-scroll*.md`；若出现其他路径逐文件核对是否越界（任何生产/契约/迁移/部署/领域模型变更即失败） | ① `contracts/**`、`apps/agent-web/src/graphql/generated/**` diff 为空；② `servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**` diff 为空；③ `apps/admin-web/**` 与 `docs/knowledges/domain/**` diff 为空；④ 无迁移文件/schema/resolver/service/model/env/镜像/K8s/Aspire manifest 变更；⑤ 若出现以上路径 diff 或新增 `tests/api` 用例文件冒充前端验收，判定失败并停止发布 |

### 4.2 既有 `tests/api` 串行回归（API-GITS-G2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-GITS-G2** | 既有相关 `tests/api` 套件串行回归（需 Aspire + Mongo/Redis；按实际文件名检索选取） | ① `aspire start && aspire wait admin-api agent-api && aspire wait controller-api`；② 按 `tests/api/AGENTS.md` 与 `aspire describe` 获取端点与凭据；③ 执行 `pnpm --dir tests/api test`（或按仓库实际文件名检索运行与本次前端消费面相关的既有套件，例如以 `github-tracker` / `github` / `session` / `repo-workflow` 等命名的既有 `*.test.ts`；以仓库实际文件名为准，本 spec 不固化易腐清单）；④ 确认未与 `tests/e2e` 并行同一套服务；⑤ 记录执行命令、所选套件列表、通过/跳过数量、失败原文（若有） | ① 无新增长期失败/超时；所有既有套件按自身基线全绿（既有 skip 按原口径显式记录，不新增 skip）；② 既有 GraphQL schema/字段/枚举/错误码、鉴权/多租户、GitHub Tracker 读取/创建会话/PR 反馈回传/工作流/会话语义无回归；③ 无因前端改动触发的额外接口请求/轮询（由既有套件断言 + 前端 L2 覆盖，L3 不新增请求）；④ 串行执行且未与 E2E 并行；⑤ 若某项失败，按 §5 失败判定定位为环境/夹具/既有基线问题或真实后端回归 |

### 4.3 构建与门禁（API-GITS-G3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-GITS-G3** | 前端 L1/L2 门禁与后端五子项目零改动回归 | ① `pnpm --dir apps/agent-web run graphql:check`、`lint`、`build`；② 执行 `apps/agent-web` 的 `test:unit` 与 `test:browser`（含修改后的 `GitHubTrackerPage.browser.test.tsx` 与新增 `GitHubTrackerScroll.browser.test.tsx` 全绿）；③ 执行后端五子项目 `test` 与 `build`（按各包 `package.json` 实际脚本） | ① `graphql:check` 零错误、`lint` 零错误、`build`（含 `tsc -b`）零错误；② 前端 L1 既有守卫（`viewport-standards.test.ts`、`ui-ux-standards.test.ts`）与 L2 unit/browser 全绿，无新增 `waitForTimeout`/旧断言跳过；③ 后端五子项目既有单测/构建全绿、无生产代码/契约 diff；④ 任一命令失败即阻断发布，不得修改后端生产代码/契约或放宽前端断言/守卫来通过 |

> 覆盖映射：API-GITS-G1 → 实现计划 §3.1/§3.2/§3.4 与 §8.2 D5；API-GITS-G2 → 实现计划 §3.2 后端回归与 §5 L3；API-GITS-G3 → 实现计划 §3.1 契约守卫、§3.3 前端测试、§5 L1/L2 与 §7.1 发布前准备；前端滚动/布局行为验收不在本 spec，见实现计划 §5（L1/L2）与 §9 checklist。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **契约/生成物漂移（API-GITS-G1）**：`contracts/**`、`apps/agent-web/src/graphql/generated/**` 出现任何 diff（新增/删除/改名字段、类型、入参、枚举、错误码、事件、文档口径）；或本需求未经上游方案评审擅自新增/修改契约。
2. **后端/数据/部署/管理后台/领域模型越界（API-GITS-G1）**：`servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**`、`apps/admin-web/**`、`docs/knowledges/domain/**` 出现生产代码、迁移、模型、schema、resolver、service、镜像、K8s manifest、环境变量或依赖变更（即使测试通过也判定失败——违反零后端/零数据/零领域模型范围）。
3. **既有 API 回归红灯（API-GITS-G2）**：既有 `tests/api` 套件出现新增失败/超时/断言放宽/新增 skip；GraphQL schema/字段/枚举/错误码、鉴权与多租户、GitHub Tracker/创建会话/PR 反馈/工作流/会话读写语义回归；或未通过 Aspire 编排/直接使用 Docker 命令/与 `tests/e2e` 并行导致环境型失败未隔离重跑。
4. **契约/构建/前端门禁失败（API-GITS-G3）**：`graphql:check` 失败、`lint` 失败、`build`/`tsc -b` 失败、前端 L1 守卫或 L2 unit/browser 失败、后端五子项目单测/构建失败；或为通过测试修改后端生产代码/契约、放宽守卫白名单/跳过失败用例/使用固定 `waitForTimeout` 冒充异步等待。
5. **测试自身失败**：未使用 `git fetch origin main` 或基线过旧导致 diff 误判；把前端 L1/L2 失败强行归因于 L3；将本 spec 误执行为新增后端用例（要求不存在的 `tests/api/src/**github-scroll*.test.ts`）；未记录执行命令/套件/通过数量；泄漏 token/连接串/敏感信息；在共享服务上并行 `tests/e2e` 造成假失败；修改后端生产行为/部署配置迎合测试；与实现计划范围不一致（如声称新增 API/数据库/环境变量/后端代码变更）。

### 5.2 执行纪律

- **零后端/零契约原则**：本 spec 是回归/守卫型交付物，在现有后端基线上必须直接通过；若失败先确认环境/Aspire 服务/Mongo/Redis/端口/凭据/既有套件基线，再定位是否真实契约、后端语义或部署漂移；确认为真实漂移则**停止实现与发布，按工作流规则回退上游方案评审（`rejectCurrentNode` 或评审意见流程）**，不得修改后端生产代码、契约、迁移或部署配置掩盖差异。
- **服务编排**：仅允许 Aspire（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo/Redis 可用。
- **静态守卫与回归顺序**：先执行无服务的 API-GITS-G1 零 diff 守卫（秒级阻断越界改动），再执行 API-GITS-G3 构建/前端门禁，最后在 Aspire 环境按需串行执行 API-GITS-G2 既有 `tests/api` 相关套件；任一层失败即停止后续发布步骤并保留失败上下文。
- **不维护手工用例清单**：`tests/api/AGENTS.md` 明确禁止在文档列举具体用例/文件清单；本 spec 如需运行既有套件，按仓库实际文件名与 `tests/api/AGENTS.md` 指引检索选取与本次前端依赖面相关的既有套件，不在本文件固化易腐清单。
- **通过标准**：API-GITS-G1 零 diff 通过 + API-GITS-G3 门禁全绿 + API-GITS-G2 既有相关套件串行回归全绿（既有 skip 按原口径显式记录，不新增 skip）+ 独立 API spec 文档已随实现计划提交到 `feature/20270101-github-issue-detail-scroll` 分支；通过后按实现计划 §7.1 发布 `agent-web` 静态产物。
