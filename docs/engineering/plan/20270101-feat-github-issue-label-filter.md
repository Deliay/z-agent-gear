---
description: 站内 GitHub Issue 标签筛选支持浏览仓库已有标签（Issue #949）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 精确文件任务：GraphQL repoLabels/RepoLabelList 与 github:tracker label_list 协议、agent-api 只读 REST 分页/gh 回退/来源隔离缓存/统一归一、controller-api 中继与 agent-gear 固定 argv handler、agent-web 标签选择器（搜索/浏览/多选/颜色胶囊/手输兜底/异常降级/移动端视口）、TDD 与 DDD 落点、测试矩阵、无迁移数据模型、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [GitHub, Issue, Label, 实现方案, 实现计划]
---

# 站内浏览 Issue 标签筛选支持浏览仓库已有标签 - 实现方案

**功能名称**：站内 GitHub Issue 标签筛选——仓库已有标签浏览与选择（Issue #949）
**关联 PRD**：[[../../product/draft/20270101-github-issue-label-filter.md]]（PRD v1.0）
**关联提案**：[[../proposals/20270101-feat-github-issue-label-filter.md]]（技术提案 v1.0，评审通过）
**关联 Issue**：[Deliay/z-agent-gear#949](https://github.com/Deliay/z-agent-gear/issues/949)（联动 #892 应用内 Issue/PR 面板）
**计划版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-label-filter`
**主 PR**：[Deliay/z-agent-gear#985](https://github.com/Deliay/z-agent-gear/pull/985)（base: `main`；本实现方案、独立 API 集成测试 spec 随本 PR 追加提交，返工提交同步更新 PR #985 描述列出实现方案与 API spec 文档路径）
**领域模型影响**：上游提案已在同一分支同一 PR 同步 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（新增只读派生模型 `RepoLabelList`、`:labels` 来源隔离缓存键、只读 `label_list` 动作与口径陷阱）。本实现方案**不新增聚合、字段、集合、索引、状态机、权限点或错误码**；计划期裁决均为对提案既有口径的实现层对齐（Unicode 字符数、大小写不敏感去重、有效视口浮层），不改动领域事实，因此领域模型文档零追加改动；实现阶段若发现代码事实与领域模型不一致，以代码为准回写修正并在 PR 说明。

> 本计划是已评审 [[../proposals/20270101-feat-github-issue-label-filter.md]]（技术提案 v1.0）与 [[../../product/draft/20270101-github-issue-label-filter.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、核心机制与决策以提案 §2~§7 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20270101-feat-github-issue-label-filter-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/github-tracker-labels.test.ts`，复用/扩展 `tests/api/src/agent-api/github-tracker-support.ts` 与 `tests/api/src/mock-github-server.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下六组改动：

1. **契约与静态防线（contract）**：`contracts/github.graphql` 追加只读查询 `repoLabels(repoFullName, refresh, controllerId, workingDirectoryId): RepoLabelList!` 与 `RepoLabelList { items: [RepoIssueLabel!]!, source, fetchedAt, truncated }`（复用既有 `RepoIssueLabel` / `GitHubTrackerSource`，不新增枚举/错误码）；`contracts/agent-session-websocket.md` §3.31 追加 `github:tracker` 只读动作 `label_list` 及结果形态 `{ items, truncated }`；`contracts/fixtures/github-tracker-protocol.json` 增加 `label_list` 请求/结果/固定 argv 期望；`servers/agent-api/src/graphql/schemas/github.ts` 逐字段镜像并更新双写守卫测试；`apps/agent-web` 执行 `graphql:codegen` 生成 `operations.ts`/`schema.ts`。
2. **agent-api 标签列表读取（backend / agent-api）**：新增纯归一模块 `github-tracker-labels.ts`（空名/超长名过滤、颜色归一、描述有界、大小写不敏感去重、名称升序、500 上限与 `truncated`）；`github.ts` 新增只读 REST `fetchRepoLabelsREST`（只读 token 档案 + `GET /repos/{o}/{r}/labels?per_page=100&page=N`，最多 5 页，按 `Link rel="next"` 判 `truncated`，复用既有 `readREST`/错误归一）；`github-tracker-service.ts` 新增 `repoLabels` 方法、缓存资源后缀 `labels`（TTL 60s，App/gh 来源隔离、授权先于缓存、`refresh` 穿透、失败不覆盖、非法缓存丢弃）、gh `label_list` 调度与统一归一、结构化日志补 `resource: 'labels'`；`resolvers/github.ts` 薄层接线；不新增集合/迁移/环境变量/错误码。
3. **controller-api + agent-controller 只读 gh 回退（backend）**：`controller-api` `GitHubTrackerRelayService` `ACTIONS` 追加 `label_list`（白名单字段不变、结果键 `github:tracker:{requestId}` EX 60 与净化不变）；`session-command.ts` `SessionCommandPayload.action` 联合类型补 `'label_list'`；`agent-gear` `GitHubTrackerHandler` 追加 `label_list` 分支，固定 argv `gh label list --repo <repoFullName> --limit 501 --json name,color,description --sort name --order asc`，`execFile` 无 shell、10s 超时、1 MiB 输出上限、仓库 origin 一致性校验，解析数组过滤非法项、大小写不敏感去重、按名称升序、切片 500、`truncated = rows.length > 500` 后返回 `{ items, truncated }`，错误分类沿用 `classifyGhError`。
4. **agent-web 标签选择器与胶囊颜色化（frontend）**：新增 `GitHubLabelSelector` 组件与纯 helper，在 Issues 筛选栏提供「添加标签」触发按钮 + Popover（搜索实时过滤名称/描述、颜色标记/名称/描述列表、已选状态 `aria-pressed`/选中样式、手动输入 Enter/添加自定义标签、加载/空/搜索无匹配/错误+重试/未授权/权限不足+授权入口/限流/本地来源不可用/旧控制器降级/截断提示，异常不清空已选筛选与 Issue 列表、不卸载搜索框）；`GitHubTrackerPanel` 接入 `REPO_LABELS`（首次打开懒加载 + `cache-and-network` + `notifyOnNetworkStatusChange: false`）并展示带颜色标记的筛选胶囊、大小写不敏感去重/选中/移除、10 个上限与 50 Unicode 字符校验；`lib/github-tracker.ts` 对齐 Unicode 长度与大小写不敏感深链解析/匹配/移除；`PopoverContent` 消费有效视口帧（`--app-viewport-height` / `--app-viewport-offset-top`）并在软键盘弹出时保持输入框与列表可见。
5. **测试与质量防线（qa）**：独立 API 集成测试 spec `docs/engineering/plan/20270101-feat-github-issue-label-filter-api-spec.md` 落地 `tests/api/src/agent-api/github-tracker-labels.test.ts`（`API-LBL1~10`）并扩展 `mock-github-server.ts` 标签 REST 路由与 `github-tracker-support.ts`；后端/controller/agent-gear 单测、前端 L1 `graphql:check`/`build`、L2 `test:unit`/`test:browser`、L3 新增+既有 API 串行回归；不新增 L4 E2E spec（纯 UI 与异常态下沉 L2，后端分支下沉 L3），运行既有相关 E2E 回归确认零回归。
6. **文档与上线收口（infra / docs）**：本实现方案与独立 API spec、上线单、回滚与监控告警、环境变量清单、验收 checklist；复核上游已同步的领域模型 5 份文档与最终实现一致（无新增领域变更则零改动；发现不一致回写修正）。

### 1.2 在范围

- **contract**：`contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`、`servers/agent-api/src/graphql/schemas/github.ts` 与双写守卫测试。
- **backend**：`servers/agent-api`（标签归一、只读 REST labels 分页、`repoLabels` 服务方法、缓存/日志、GraphQL resolver）；`servers/controller-api`（`label_list` 白名单中继与 `SessionCommandPayload` 类型）；`packages/agent-controller`（`GitHubTrackerHandler` `label_list` 固定 argv/归一/截断）；**不改动** `servers/admin-api`、`servers/cloud-controller`。
- **frontend**：仅 `apps/agent-web`（`REPO_LABELS` 操作与生成类型、标签纯 helper、`GitHubLabelSelector`、`GitHubTrackerPanel` 接入与胶囊颜色化、`PopoverContent` 有效视口适配、对应测试）；**不改动** `apps/admin-web`；复用既有 UI 原语与样式 Token，不引入新依赖。
- **infra / docs / qa**：本实现方案、独立 API 集成测试 spec、`tests/api` 新套件与 mock/support 扩展、既有 API/E2E 回归、文档与上线单；领域模型沿用上游 5 份文档同步结果。

### 1.3 不在范围

- **写回 GitHub 的标签能力**：不创建/编辑/删除/同步 GitHub 标签，不给 Issue 增删标签；`ensureIssueLabel` / `deleteIssueLabel` / Issues 联动配置行为不变；不修改 Issue 详情/列表既有标签渲染。
- **服务端标签搜索/分页**：`repoLabels` 不暴露 `page` / `perPage` / `search`；单次有界拉取（≤500）+ 前端本地过滤。
- **数据库变更与新增存储**：不新增/修改 MongoDB 集合、字段、索引、迁移、后台任务；不新增 SSE 频道；不新增 Redis 频道；仅新增 `:labels` 来源隔离缓存键（60s）。
- **错误码/权限模型变更**：不新增 `GitHubTrackerErrorCode`；不新增权限点或写权限；未授权/不存在/跨工作区仍统一 `GITHUB_REPO_NOT_AUTHORIZED`。
- **其他托管平台**：仍仅 `github.com`，不支持 GitLab / Bitbucket / GitHub Enterprise Server；`repoLabels` 不暴露会话上下文（仅工作目录 `controllerId + workingDirectoryId` 成对）。
- **`servers/admin-api`、`servers/cloud-controller`、`apps/admin-web`**：零改动（无新契约消费、无 GitHub Tracker 业务/UI，不触碰管理后台、容器生命周期、计费或管理员配置）。
- **环境与部署编排**：不新增必需/可选环境变量、依赖包、端口、Volume、Redis 频道；`aspire/**`、`deploy/**` 零改动（`agent-gear` 新代码随既有 worker 镜像/升级产物发布，见 §7.1）。
- **测试边界**：不依赖真实 GitHub 网络、真实 K8s/云容器、真实 LLM；不新增 L4 E2E spec（纯 UI 溢出/键盘/异常态在 L2，后端分支与协议在 L3/单测）；不在 `tests/api` 内杀/重启服务进程。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与静态防线<br/>contracts/github.graphql + agent-session-websocket.md §3.31 + 协议 fixture<br/>agent-api schema 镜像 + 双写守卫测试（先红）<br/>agent-web graphql:codegen"]
    P1["Phase 1 agent-api 标签读取底座<br/>github-tracker-labels 纯归一 + github.ts REST labels 分页<br/>errors/context + tracker service repoLabels/缓存/日志<br/>单测：归一/分页/Link/truncated/缓存/错误/脱敏"]
    P2["Phase 2 GraphQL 接线<br/>resolvers/github.ts repoLabels 薄层 + resolver 单测"]
    P3["Phase 3 控制器只读回退<br/>controller-api ACTIONS/session-command 类型<br/>agent-gear handler label_list 固定 argv + 归一/切片<br/>两端共享 fixture 协议测试"]
    P4["Phase 4 agent-web L1/L2<br/>REPO_LABELS + lib helper（Unicode 长度/大小写去重/过滤/颜色）<br/>GitHubLabelSelector + GitHubTrackerPanel 胶囊/状态联动<br/>PopoverContent 有效视口 + unit/browser 测试"]
    P5["Phase 5 QA 收口<br/>API-LBL1~10 落地 + mock/support 扩展<br/>新增+既有 API 串行回归；前端/后端构建与单测<br/>现有相关 E2E 回归（串行）；上线单与 checklist"]

    P0 --> P1
    P1 --> P2
    P0 --> P3
    P0 --> P4
    P2 --> P5
    P3 --> P5
    P4 --> P5
```

- **Phase 0 契约先行**：先改 `contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`，同步 `servers/agent-api/src/graphql/schemas/github.ts` 与 `github.test.ts` 双写守卫（RED→GREEN）；随后在 `apps/agent-web` 执行 `graphql:codegen` 生成类型（生成物不手改；前端 `REPO_LABELS` 操作在 Phase 4 写入后再执行一次 codegen 并提交）。
- **Phase 1 读取底座**：依赖契约与 schema；先写 `github-tracker-labels.test.ts` / `github-tracker-github.test.ts` / `github-tracker-service.test.ts` / `github-tracker-errors.test.ts` 新增用例（RED→GREEN），覆盖归一/分页/Link 截断/缓存键 TTL/`refresh`/失败不覆盖/`source`/`fetchedAt`/错误映射/日志 `resource='labels'`；再实现纯归一模块、`github.ts` 的 `fetchRepoLabelsREST`、服务层 `repoLabels` 与日志字段。
- **Phase 2 GraphQL 接线**：依赖 Phase 1；先写 `resolvers/github.test.ts`（未认证、参数校验、错误 extensions、`repoLabels` 返回字段），再在 `resolvers/github.ts` 增加薄 resolver；`resolvers/index.ts` 无需新增类型级 resolver（审计见 §3.2.1）。
- **Phase 3 控制器只读回退**：可与 Phase 1~2 并行；先更新共享 fixture 与两端测试（`controller-api` `github-tracker-service.test.ts`/`session-command.test.ts`，`agent-controller` `github-tracker-handler.test.ts`/`socketio-client.github-tracker.test.ts`），再实现 `ACTIONS`/类型联合与 `handleLabelList` 固定 argv/归一/截断；两端使用同一份 `contracts/fixtures/github-tracker-protocol.json`。
- **Phase 4 前端**：依赖 Phase 0 契约与 Phase 2 GraphQL 字段稳定（Mock 可先于后端联调）；顺序：`REPO_LABELS` + `graphql:codegen` → `lib/github-tracker.ts` 纯 helper 与 `lib/__tests__/github-tracker.test.ts`（RED→GREEN）→ `PopoverContent`/`ViewportHeightSync` 有效视口 → `GitHubLabelSelector` 单元测试 → `GitHubTrackerPanel` 接线与 `GitHubTrackerPanel.test.tsx`/`GitHubLabelSelector.test.tsx` → `GitHubTrackerPage.browser.test.tsx`/`overlay-business-viewport.browser.test.tsx` 溢出与有效视口用例 → `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`。
- **Phase 5 QA 收口**：按独立 API spec 落地 `tests/api/src/agent-api/github-tracker-labels.test.ts` + support/mock 扩展（先写 RED，禁止放宽断言）；`aspire start` 后逐组修复；最后**串行**跑新增 + 既有 API 回归，再**串行**跑既有相关 E2E 回归（禁止 API 与 E2E 并行同一套服务）；核对领域模型与实现一致、完成上线单与验收 checklist。
- **发布顺序**：先发布 `controller-api` 与带 `label_list` handler 的 `agent-gear`（旧控制器/中继收到 `label_list` 返回 `INVALID_PAYLOAD` → `GITHUB_UPSTREAM_ERROR`，前端仅标签列表降级并保留手输，不中断既有功能）→ 发布 `agent-api`（新契约与 `repoLabels`）→ 发布 `agent-web`（标签选择器与胶囊颜色）；`admin-api`/`cloud-controller`/`admin-web` 保持原版本；无数据库迁移与特殊顺序。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 既有文件变更；`零改动（审计）` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新；本表列出关键测试文件与覆盖点，完整测试矩阵见 §5。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/github.graphql` | 修改 | 在既有 `RepoIssueLabel` / `GitHubTrackerSource` 之后追加提案 §3.1 类型 `RepoLabelList { items: [RepoIssueLabel!]!, source: GitHubTrackerSource!, fetchedAt: String!, truncated: Boolean! }`（附字段说明注释）并在 `extend type Query` 追加 `repoLabels(repoFullName: String!, refresh: Boolean = false, controllerId: ID, workingDirectoryId: ID): RepoLabelList!`（附提案 §3.1 查询说明注释）；不修改既有 `RepoIssueLabel`、`GitHubTrackerErrorCode` 或其他 Tracker 查询/类型。 | 提案 §3.1；PRD 功能点 1/2/5 |
| `contracts/agent-session-websocket.md` | 修改 | §2 命令族总表 `github:tracker` 行补 `label_list` 只读动作；§3.31.1 `action` 白名单追加 `label_list`（说明载荷字段不新增：`type/requestId/controllerId/path/action/repoFullName/_meta`，`label_list` 不需要 `number/state/labels/page/perPage/checkRunId/jobId/runId`，携带的白名单字段由执行侧忽略不消费）；§3.31.2 追加固定只读 `gh label list --repo <repoFullName> --limit 501 --json name,color,description --sort name --order asc` 与切片/截断纪律；§3.31.3 各 action `data` 表追加 `label_list` → `{ items: RepoIssueLabel[], truncated: boolean }`（`source`/`fetchedAt` 由 agent-api 补齐）；§3.31.4 说明 fixture 增加 `label_list` 样例。 | 提案 §3.4；PRD 功能点 1/5；审核结论 |
| `contracts/fixtures/github-tracker-protocol.json` | 修改 | 追加共享协议样例：`requestIds.labelList`、`requests.label_list`（`type:'github:tracker'`、`requestId`、`controllerId`、`path`、`action:'label_list'`、`repoFullName:'owner/repo'`，无其他业务字段）、`labelList` 样例（含多色值/描述/大小写样例，供 `results.label_list` 引用）、`results.label_list`（`{ success: true, data: { items: [...], truncated: false } }`）与 `handlerExpectations.label_list.args` 精确固定 argv `["label","list","--repo","owner/repo","--limit","501","--json","name,color,description","--sort","name","--order","asc"]`；不修改既有 `issue_list`/`issue_detail`/`pr_list`/`pr_detail`/`check_log` 样例。 | 提案 §3.4；`controller-api/AGENTS.md` 跨服务协议双向验证约束 |
| `servers/agent-api/src/graphql/schemas/github.ts` | 修改 | 与 `contracts/github.graphql` 逐字段镜像新增 `RepoLabelList` 类型与 `Query.repoLabels` 字段（包含与契约一致的描述注释；字段名、类型、非空性、默认值逐字对齐，确保 `schemas/github.test.ts` 的 `print(field)` 断言通过）；保留既有 GitHub 账号/提交设置/Tracker 类型与查询不变。 | 提案 §3.1；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/github.test.ts` | 修改 | 双写守卫更新：`typeNames` 追加 `RepoLabelList`；查询签名清单追加 `repoLabels`（含 `refresh: Boolean = false` 默认值与 `controllerId`/`workingDirectoryId` 可空）；`RepoIssueLabel` 保持同形不回归；`GitHubTrackerErrorCode` 不新增枚举值（无 `GITHUB_REPO_NOT_FOUND` / 无新 code）。 | 提案 §3.1；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/index.ts` / `servers/agent-api/src/graphql/resolvers/index.ts` | 零改动（审计） | `githubTypeDefs` / `githubResolvers` 已注册；`repoLabels` 在既有 `githubResolvers.Query` 合并，返回普通对象映射，不新增类型级字段 resolver；实现时若新增类型级 resolver 必须登记并补单测。 | `backend-rules.md` resolver 合并清单 |

**契约影响声明**：全部为**追加式兼容变更**（新增 `RepoLabelList` 类型与 `repoLabels` 查询字段、`github:tracker` 新增只读 action 与结果形态、fixture 追加样例）；既有查询/变更、既有错误码、既有 `github:tracker` 五 action 与 `github:tracker:{requestId}` 结果键语义不变；旧前端不查询 `repoLabels` 可继续工作；旧控制器/中继不认识 `label_list` 时返回 `INVALID_PAYLOAD`，由 agent-api 归一 `GITHUB_UPSTREAM_ERROR`，前端仅标签列表降级并保留手输兜底。

### 3.2 backend

#### 3.2.1 agent-api

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/github-tracker-labels.ts` | 新增 | 标签列表纯归一模块（小接口、深实现，供服务层与单测直接复用）：导出常量 `TRACKER_LABEL_LIST_LIMIT = 500`、`TRACKER_LABEL_REST_PAGE_SIZE = 100`、`TRACKER_LABEL_REST_MAX_PAGES = 5`、`TRACKER_LABEL_NAME_MAX_CHARS = 50`、`TRACKER_LABEL_DESCRIPTION_MAX_CHARS = 200`、`TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER = '…（已截断）'`；导出 `normalizeRepoLabelColor(raw: unknown): string \| null`（去可选前导 `#` 后匹配 `^[0-9a-fA-F]{6}$` 则小写 6 位十六进制，否则 `null`）；`normalizeRepoLabelDescription(raw: unknown): string \| null`（非字符串/trim 空 → `null`；按 Unicode code point 安全截断至 ≤200 字符并在超长时追加 `…（已截断）`，总长不超 200 code point，不切裂代理对）；`normalizeRepoLabelList(rawItems: unknown, truncatedHint?: boolean): { items: RepoIssueLabelData[]; truncated: boolean }`（过滤非对象、`name` 非字符串或 trim 空、`Array.from(name).length > 50` 的非法项；`name` trim 后保留、`color`/`description` 归一；按 `name.toLowerCase()` 大小写不敏感去重保留首次出现；按名称大小写不敏感升序、同值稳定比较保证确定性；仅保留前 500 项；`truncated = truncatedHint === true \|\| 去重后总数 > 500`）；导出用于 `Link` 解析的 `hasNextLinkHeader(linkHeader: string \| null \| undefined): boolean`（匹配 `<...>; rel="next"`/`rel=next`，大小写不敏感，容忍多段 Link）。实现不写日志、不读环境、纯函数。 | 提案 §3.1 / §4.1 常量 / §5.2 统一归一口径；`common-rules` TDD |
| `servers/agent-api/src/services/github-tracker-labels.test.ts` | 新增 | 纯归一模块单测：空/非对象/空名/仅空白/超 50 Unicode 字符（含 emoji 代理对 50 与 51 边界）丢弃；`#ABCDEF`/`abcdef`/非法色值 `red`/`12345`/`abcdef0`/空值 → 小写或 `null`；描述 trim/空→null/长文本仍 ≤200 code point 且带截断标记、不切裂 emoji；大小写不敏感去重保留首次（`Bug` 与 `bug`）；名称升序（`Alpha`/`beta`/`gamma` 稳定排序）；>500 项切片 500 且 `truncated=true`，传入 `truncatedHint=true` 也置 true；`hasNextLinkHeader` 覆盖单段/多段/无/大小写/`rel="next"` 与 `rel=next`。 | 提案 §3.1 / §5.2 |
| `servers/agent-api/src/services/github-tracker-types.ts` | 修改 | 追加 `RepoLabelListData { items: RepoIssueLabelData[]; truncated: boolean }` 与 `RepoLabelListResult extends RepoLabelListData { source: TrackerSource; fetchedAt: string }`；其余既有类型不变。 | 提案 §3.1 / §4.1 |
| `servers/agent-api/src/services/github.ts` | 修改 | 新增 `fetchRepoLabelsREST(accountId: string, repoFullName: string, options?: { managementUrl?: string }): Promise<{ items: RepoIssueLabelData[]; truncated: boolean }>`：经既有 `readREST(accountId, repoFullName, '/repos/{o}/{r}/labels?per_page=100&page=<n>', 'repo', managementUrl)` 依次请求最多 `TRACKER_LABEL_REST_MAX_PAGES` 页（固定 `per_page=100`）；每页 `response.json()` 非数组或解析失败 → `GITHUB_UPSTREAM_ERROR`；映射每项仅保留 `{ name: String(row.name ?? ''), color: string \| null, description: string \| null }`（非法项交由统一归一过滤）；读取响应头 `link` 以 `hasNextLinkHeader` 判断下一页；当前页条目数 <100 或无 next 时提前结束；第 5 页仍含 next 时 `truncated=true`；错误经 `readREST`/`normalizeGitHubHttpError` 归一（404→`GITHUB_REPO_NOT_AUTHORIZED`、403/422→`GITHUB_SCOPE_INSUFFICIENT` 可带 `managementUrl`、429/403 rate limit→`GITHUB_RATE_LIMITED` 可带 `retryAfterSeconds`、网络/超时/5xx→`GITHUB_UPSTREAM_ERROR`）；**只使用既有只读权限档案 `readToken`/`readRepoTokenCache`（`READ_REPO_TOKEN_PERMISSIONS` 已含 `issues: 'read'`，无需改权限集合）**，不触碰写 token 缓存与写方法。 | 提案 §3.1 / §3.5 / §5.2；代码事实 `READ_REPO_TOKEN_PERMISSIONS`、`readREST` 返回 `Response` |
| `servers/agent-api/src/services/github-tracker-service.ts` | 修改 | ① `GhAction`/`GhErrorContext` 联合类型追加 `'label_list'`；`trackerCacheKey` 资源 `kind` 追加 `'labels'`，后缀为 `labels`（无分页/状态参数），App 键 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels`、gh 键 `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels`；导出 `TRACKER_LABELS_TTL_SECONDS = 60`；② 新增 `RepoLabelsArgs { repoFullName: string; refresh?: boolean \| null; controllerId?: string \| null; workingDirectoryId?: string \| null }` 与 `repoLabels(userId, args): Promise<RepoLabelListResult>`：校验 `repoFullName`（`validateRepoFullName`）、`validatePair(controllerId, workingDirectoryId)`；调用既有 `resolveAuth`（内部 `resolveTrackerAuthorization`，App 优先、否则工作目录 gh 回退；**不传 sessionId，不支持会话上下文**）；构造缓存键后调用 `withCache`（TTL 60、`refresh` 穿透、授权先于缓存、失败不覆盖旧值、缓存结构校验 `Array.isArray(items) && typeof truncated === 'boolean'`、Redis 异常降级直连）；fetcher：App 走 `githubService.fetchRepoLabelsREST(...)` + `normalizeRepoLabelList(raw.items, raw.truncated)`，gh 走 `callGh(auth, 'label_list', {}, 'label_list')` + 对返回 `{ items, truncated }` 再次 `normalizeRepoLabelList`（防御性同口径）；返回 `{ items, truncated, source, fetchedAt }`；③ `withCache`/`emitSuccessLog`/`emitFailureLog` 支持可选 `resource` 字段（`repoLabels` 传 `resource: 'labels'`，日志含 `userId/workspaceId/repoFullName/source/cacheHit/itemCount/truncated/durationMs/code`，不记录 token/描述正文）；既有 `repoIssues`/`repoIssueDetail`/`repoPullRequests`/`repoPullRequestDetail` 行为与日志字段不变（只在标签读取时追加 `resource`）。 | 提案 §3.1 / §3.5 / §4.2 / §5.1~§5.2 / §7.3；代码事实 `trackerCacheKey`/`withCache`/`callGh`/`resolveTrackerAuthorization` |
| `servers/agent-api/src/services/github-tracker-errors.ts` | 修改 | `mapGhResultCode` 的 `context` 联合类型追加 `'label_list'`；`GH_NOT_FOUND` 在 `label_list`/`generic` 下保持映射 `GITHUB_REPO_NOT_AUTHORIZED`；`GH_UNAVAILABLE→GITHUB_GH_UNAVAILABLE`、`GH_SCOPE_INSUFFICIENT→GITHUB_SCOPE_INSUFFICIENT`、`GH_RATE_LIMITED→GITHUB_RATE_LIMITED`（保留 `retryAfterSeconds`）、`INVALID_PAYLOAD→GITHUB_UPSTREAM_ERROR` 均为既有映射，无需新增错误码或文案。 | 提案 §3.3；代码事实 §3.31.3 GH 错误分类 |
| `servers/agent-api/src/services/github-tracker-service.test.ts` | 修改 | 新增 `repoLabels` 用例：参数校验（非法 repoFullName、单边 controllerId/workingDirectoryId → `GITHUB_VALIDATION_ERROR` 且不触达授权/缓存）；App 通道读取与归一/排序/去重/truncated 透传；App 缓存键 `...:labels` 与 TTL 60s、命中不重复请求、`refresh:true` 绕过并更新 `fetchedAt`、失败不覆盖旧缓存、非法缓存结构丢弃重拉、Redis 异常降级；gh 回退发布 `action:'label_list'` 白名单载荷、轮询结果键读取后 DEL、结果归一/截断、12s 超时归一 `GITHUB_GH_UNAVAILABLE`、GH 错误码归一；日志断言 `event:'github-tracker-read'`/`read-failed` 含 `resource:'labels'`、`itemCount`/`truncated`/`cacheHit` 且不含描述正文/token；既有 Tracker 用例不回归。 | 提案 §4.2 / §5.1~§5.2 / §7.3 |
| `servers/agent-api/src/services/github-tracker-github.test.ts` | 修改 | 新增 `fetchRepoLabelsREST` 用例：只读 token 请求权限仍为 `READ_REPO_TOKEN_PERMISSIONS`（含 `issues: 'read'`、无写权限、只读 token 缓存与写缓存隔离）；`per_page=100&page=1..5` 精确请求；`Link rel="next"` 存在/多段/缺失；第 1~4 页提前结束；第 5 页仍有 next → `truncated=true`；空数组/短页无 Link → `truncated=false`；非法 JSON 根/对象 → `GITHUB_UPSTREAM_ERROR`；404/403/422/429/403 rate limit/5xx 映射与 `managementUrl`/`retryAfterSeconds`；错误信息不泄露上游响应体/token。 | 提案 §5.2 / §3.3 |
| `servers/agent-api/src/services/github-tracker-errors.test.ts` | 修改 | 补 `mapGhResultCode('GH_NOT_FOUND','label_list') === GITHUB_REPO_NOT_AUTHORIZED`、`INVALID_PAYLOAD→GITHUB_UPSTREAM_ERROR`、`GH_RATE_LIMITED` 带 `retryAfterSeconds`、既有全码映射不回归。 | 提案 §3.3 / §3.4 |
| `servers/agent-api/src/graphql/resolvers/github.ts` | 修改 | 在 `githubResolvers.Query` 增加 `repoLabels` 薄 resolver：`requireUser(context)` → `githubTrackerService.repoLabels(user.id, args)`；`catch` 走既有 `mapTrackerQueryError(err, 'repoLabels', githubTrackerService)`（`GitHubTrackerError` → `toGitHubTrackerGraphQLError` 保留 `extensions.code`/`managementUrl`/`retryAfterSeconds`；未知错误收敛 `internal error`）；既有查询/mutation 不变。 | 提案 §3.1 / §3.5；`backend-rules.md` GraphQL 薄 resolver |
| `servers/agent-api/src/graphql/resolvers/github.test.ts` | 修改 | 新增 resolver 用例：未登录 `Not authenticated`；参数透传 `repoFullName/refresh/controllerId/workingDirectoryId`；成功返回 `RepoLabelList` 字段；`GitHubTrackerError` 的 `code/managementUrl/retryAfterSeconds` 透传；未知错误不泄露内部信息；既有 resolver 用例不回归。 | 提案 §3.1 / §3.3 |
| `servers/agent-api/src/services/github-tracker-auth.ts` | 零改动（审计） | `resolveTrackerAuthorization` 已实现 App 优先（可见账号共享读 + `permissions.read`）/ 工作目录 `controllerId + workingDirectoryId` 成对 gh 回退 / 无账号 `GITHUB_NOT_BOUND` / 未命中统一 `GITHUB_REPO_NOT_AUTHORIZED`；`workingDirectoryGitHubRepo`、会话上下文等逻辑无需改动；`repoLabels` 复用其返回值与拒绝口径；补单测仅在 `github-tracker-service.test.ts` / API spec 覆盖授权矩阵。 | 提案 §3.5；代码事实 `github-tracker-auth.ts:257` |
| `servers/agent-api/src/services/github.ts` 只读 token 权限与写方法 | 零改动（审计） | `READ_REPO_TOKEN_PERMISSIONS` 已包含 `issues: 'read'`（labels REST 由 issues:read 覆盖）；`createRepoScopedReadToken` 独立缓存 `readRepoTokenCache` 不覆盖写 token；写方法（`ensureIssueLabel`/`deleteIssueLabel` 等）不被 `repoLabels` 调用。 | 提案 §3.5 / §7.2；代码事实 `github.ts:105` |
| `servers/agent-api/src/models/**`、`src/migrations/**`、`src/config/index.ts` | 零改动（审计） | 无新增/修改集合、字段、索引、迁移文件；无新增环境变量/配置（复用 `GITHUB_API_BASE`、App 配置、Redis、Mongo 既有配置）。 | 提案 §4.1 / §6.2；PRD 约束 |

#### 3.2.2 controller-api

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/github-tracker-service.ts` | 修改 | `ACTIONS` 集合追加 `'label_list'`；`ALLOWED_KEYS` 不变（`label_list` 仅需既有 `action/path/repoFullName` 白名单字段，未知字段仍拒绝并即时写 `{success:false, code:'INVALID_PAYLOAD', error:'invalid payload'}`；可选白名单字段若携带按既有策略透传、handler 不消费）；`validateTrackerPayload` 对 `label_list` 不增加必填字段校验；`sanitizeResult`/结果键 `github:tracker:{requestId}` EX 60/1 MiB 上限/错误码归一/日志安全字段全部不变；`handleTracker` 转发事件 `type:'github:tracker'` 及 `_meta` 不变。 | 提案 §3.4；`contracts/agent-session-websocket.md` §3.31 |
| `servers/controller-api/src/services/github-tracker-service.test.ts` | 修改 | 共享 fixture 用例由五 action 扩展为六 action：`label_list` 校验通过并转发 socket（载荷含 `action:'label_list'`、`repoFullName`、`path`，无新增字段）；非法/未知 action 仍 `INVALID_PAYLOAD`；`results.label_list` 成功结果写入 Redis EX 60；结果净化/限流/超大 data/控制器缺失或离线/未注入 io 等既有用例不回归。 | 提案 §3.4；`controller-api/AGENTS.md` 共享 fixture 约束 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | `SessionCommandPayload.action` 联合类型追加 `'label_list'`（当前为 `'create' \| 'view' \| 'issue_list' \| 'issue_detail' \| 'pr_list' \| 'pr_detail' \| 'check_log'`）；`command.type === 'github:tracker'` 分支已透传 `action/path/repoFullName` 等白名单字段，无需新增分支；不改变既有 `git:*`/`acp:*` 路由顺序。 | 提案 §3.4；审核待确认 5；代码事实 `session-command.ts:139/564` |
| `servers/controller-api/src/services/session-command.test.ts` | 修改 | 新增 `github:tracker` `action:'label_list'` 路由测试：调用 `githubTrackerRelayService.handleTracker`（或真实 relay 转发）时白名单字段正确透传，不额外发送未提供字段；既有 `issue_list/pr_detail/check_log` 路由不回归。 | 提案 §3.4 |
| `servers/controller-api/src/services/socketio.ts` | 零改动（审计） | 已监听 `github:tracker:result` 并调用 `githubTrackerRelayService.handleTrackerResult`，结果回流逻辑与 action 无关；不新增连接/鉴权/心跳逻辑。 | 提案 §3.4；代码事实 `socketio.ts:1111` |
| `servers/controller-api/src/index.ts` | 零改动（审计） | `githubTrackerRelayService.start(io)` 已接线，中继服务无需改动启动/关闭流程。 | 提案 §3.4；代码事实 `controller-api/src/index.ts` |

#### 3.2.3 packages/agent-controller

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/github-tracker-handler.ts` | 修改 | ① `ACTIONS` 追加 `'label_list'`；`ALLOWED_KEYS`/`GitHubTrackerPayload` 保持不变（不新增载荷字段）；`handle()` switch 增加 `case 'label_list': result = await this.handleLabelList(payload, path, repoFullName); break;`；② 新增 `handleLabelList(payload, path, repoFullName)`：固定 argv `['label','list','--repo',repoFullName,'--limit','501','--json','name,color,description','--sort','name','--order','asc']`，经既有 `runGh(path, args)`（`execFile('gh', argv)`、无 shell、cwd=path、10s 超时、1 MiB `maxBuffer`）执行；解析 stdout JSON：非数组/解析失败 → `failure('GH_UNAVAILABLE')`；③ 结果归一（与 agent-api §5.2 同口径的本地防御实现）：过滤非对象/空名/trim 后 `Array.from(name).length > 50` 的项，`name` trim、`color` 去 `#` 匹配 6 位十六进制小写否则 `null`、`description` trim 空为 `null` 且按 Unicode code point ≤200 字符截断并标注 `…（已截断）`，按名称大小写不敏感去重保留首次，按名称大小写不敏感升序排序（稳定），最多保留前 500 项，`truncated = rawRows.length > 500`；返回 `{ success: true, data: { items, truncated } }`；④ 错误分类沿用 `classifyGhError`（缺失/未登录/超时 → `GH_UNAVAILABLE`；403/scope → `GH_SCOPE_INSUFFICIENT`；429/rate limit → `GH_RATE_LIMITED`；404 → `GH_NOT_FOUND`；不透传 gh stdout/stderr/token/路径）；仓库一致性校验（先执行 `git remote get-url origin`）与既有 `GitHubTrackerHandler` 相同，不写磁盘/不写 GitHub。 | 提案 §3.4 / §5.2；`contracts/fixtures/github-tracker-protocol.json` |
| `packages/agent-controller/src/github-tracker-handler.test.ts` | 修改 | 新增 `label_list` 用例：固定 argv 逐字断言（共享 fixture `handlerExpectations.label_list.args`）、`execFile` 无 shell、cwd/timeout 10s/maxBuffer 1MiB；解析数组映射/空名与超 50 字符过滤/颜色归一/描述有界/大小写不敏感去重/名称升序/最多 500 项与 `truncated`（501 输入为 true、500 输入为 false）；非法 JSON/根对象 → `GH_UNAVAILABLE`；repo origin 不一致/非 github → `INVALID_PAYLOAD` 不执行 label 命令；错误分类 `403/429/404/ENOENT/超时` 与安全文案；既有五 action 用例不回归。 | 提案 §3.4；`tests/api` 协议一致 |
| `packages/agent-controller/src/socketio-client.github-tracker.test.ts` | 修改（可选补充） | 若既有用例已覆盖通用转发则补充 `action:'label_list'` payload 经 handler 返回并 emit `github:tracker:result`；确保无新字段/无 token 日志；既有用例不回归。 | 提案 §3.4；`packages/agent-controller/AGENTS.md` 协议双向测试 |
| `packages/agent-controller/src/socketio-client.ts` | 零改动（审计） | 已注册 `socket.on('github:tracker', ...)` 将任意合法 payload 交给 `githubTrackerHandler.handle` 并 emit `github:tracker:result`，与 action 无关；无需新增事件。 | 提案 §3.4；代码事实 `socketio-client.ts:2457` |

#### 3.2.4 admin-api / cloud-controller（零改动审计）

| 范围 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api/**` | 零改动（审计） | 管理后台无 GitHub Tracker 读模型/标签筛选查询消费；本需求不新增管理配置、计费、租户或模型能力；不改 `admin-*.graphql` 契约。 |
| `servers/cloud-controller/**` | 零改动（审计） | 云容器 worker 仅随既有 agent-gear 自升级/镜像发布获得新 handler；`cloud-controller` 不解析 `github:tracker` 业务载荷、不新增环境变量/配置/容器生命周期逻辑；`contracts/cloud-controller-websocket.md` 不变。 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/github-tracker.ts` | 修改 | 复用既有 `REPO_ISSUE_LABEL_FIELDS` fragment，新增导出 `REPO_LABELS`：`query RepoLabels($repoFullName: String!, $refresh: Boolean = false, $controllerId: ID, $workingDirectoryId: ID) { repoLabels(repoFullName: $repoFullName, refresh: $refresh, controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) { items { ...RepoIssueLabelFields } source fetchedAt truncated } }`；不新增其他 operation，不改既有 operation。 | 提案 §3.2；`frontend-rules.md` GraphQL Codegen |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 修改（自动生成） | 在契约与操作稳定后执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成 `RepoLabelList`/`RepoLabels` 类型；**禁止手改**；`graphql:check` 校验无漂移；`apps/admin-web` 生成物不变（admin 契约不含 GitHub Tracker）。 | 提案 §3.1 / §3.2；`frontend-testing-architecture.md` L1 |
| `apps/agent-web/src/graphql/__tests__/github-tracker.test.ts` | 修改 | 新增 `print(REPO_LABELS)` 守卫：包含 `query RepoLabels`、`repoLabels(`、`fragment RepoIssueLabelFields`、变量 `repoFullName/refresh/controllerId/workingDirectoryId`、字段 `items/source/fetchedAt/truncated`；既有 Tracker 操作守卫不回归。 | L1 操作字段守卫 |
| `apps/agent-web/src/lib/github-tracker.ts` | 修改 | 新增/调整纯 helper（供面板、选择器与测试复用）：常量 `TRACKER_LABEL_MAX_COUNT = 10`、`TRACKER_LABEL_MAX_CHARS = 50`；`labelCharLength(value) = Array.from(value.trim()).length`（Unicode code point，替代 `value.length` 口径）；`labelNameKey(value) = value.trim().toLowerCase()`；`isSameLabel(a,b)`/`isLabelSelected(selected, name)`（大小写不敏感）；`filterRepoLabels(labels, query)`（名称或描述大小写不敏感包含匹配；空 query 返回全部已加载项；保留响应顺序）；`buildLabelLookup(labels)`（key=name.toLowerCase() → `{ name, color, description }`，重复保留首个）与 `buildLabelLookupFromIssues(items)`（从已加载 Issue 列表标签回退构建，用于选择器未加载时的胶囊颜色兜底，零额外请求）；`resolveLabelDotColor(color)`（合法 6 位十六进制返回 `#rrggbb`，否则 `null` 表示中性标记）与 `resolveFilterLabelColor(label, lookup)`（大小写不敏感查色、再校验色值，未知返回 `null`）；`validateLabelDraft(value, selected, repoLabels)` 与 `applyFilterLabelToggle(selected, candidate, repoLabels)` 返回 `{ labels, error, action: 'added'\|'removed'\|'unchanged' }`（空白忽略无错误；>50 Unicode 字符 → `标签长度不能超过 50 个字符`；达到 10 个继续添加 → `最多筛选 10 个标签`；与仓库标签同名（忽略大小写）→ 切换选中态：已选移除、未选添加；自定义新标签不重复添加（大小写不敏感），重复时保持筛选并清空输入；移除允许大小写不敏感）；`parseGitHubTrackerSearchParams` 改为大小写不敏感去重（保留首次出现）且长度校验用 `labelCharLength(entry) <= 50`（Unicode code point），序列化保持逗号分隔 `labels` 不变；`GitHubTrackerSearchParams`/`serializeGitHubTrackerSearchParams` 其他字段不变。 | 提案 §5.3；PRD 功能点 2/3/4；审核待确认 1/4 |
| `apps/agent-web/src/lib/__tests__/github-tracker.test.ts` | 修改 | 新增单测：Unicode 长度 50/51（含 emoji）边界；`parseGitHubTrackerSearchParams` 对 `?labels=BUG,bug,p1` 去重为 `['BUG','p1']` 且保留首次大小写、超 50 字符过滤、逗号深链格式兼容；`filterRepoLabels` 名称/描述大小写不敏感包含与无匹配空数组；`buildLabelLookup`/`buildLabelLookupFromIssues` 大小写不敏感合并与颜色校验；`applyFilterLabelToggle` 已选切换/新增/移除、达到 10 上限提示且不改筛选、超 50 字符提示、空白忽略、重复自定义不重复添加、精确匹配仓库标签切换（`?labels=BUG` 识别 `bug` 并移除）；既有 URL/PR 反馈等 helper 用例不回归。 | 提案 §5.3；审核待确认 1 |
| `apps/agent-web/src/components/github/GitHubLabelSelector.tsx` | 新增 | 标签选择器组件（含 Popover 触发按钮 + 内容区）：props `repo/source/context/open/onOpenChange/selectedLabels/onToggleLabel/onAddCustomLabel/onValidationError/labelQuery: { data?, loading, error?, refetch }/managementUrlFallback`（或等价清晰契约）；内部维护 `searchValue` 与搜索输入焦点：关闭再打开时清空搜索词、已选保持不变；Popover 触发按钮展示「添加标签」+ 展开图标（lucide `ChevronDown`，无 Emoji），`aria-haspopup="dialog"`/`aria-expanded`；内容区宽度 `w-80 max-w-[calc(100vw-0.5rem)]`，顶部搜索输入框**在所有加载/错误/空态下始终渲染、不卸载**（`data-testid="github-label-search"`，`aria-label="搜索或添加标签"`，占位提示「搜索标签名称或描述，回车添加自定义标签」）；按 `searchValue` 本地过滤已加载 `items`；列表按名称升序展示每项按钮：颜色圆点（合法 6 位十六进制否则中性色圆点，`aria-hidden`）、名称、有描述时展示描述（无描述不占位）、已选勾选图标+选中样式+`aria-pressed={selected}`、`data-testid={`github-label-option-${name}`}`，长名称/描述 `min-w-0 truncate`/`wrap-anywhere`；列表容器 `max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))] overflow-y-auto`（不写静态 `vh`）、无横向溢出；点击列表项调用 `onToggleLabel(name)`；输入非空且没有名称完全匹配（大小写不敏感）时在列表顶部/底部提供「添加自定义标签『输入』」按钮（`data-testid="github-label-custom-add"`）；输入与已有标签名称完全匹配（大小写不敏感）时回车切换该已有标签；否则回车/点击自定义项调用 `onAddCustomLabel`（经面板校验）；状态展示：`loading && !data` 列表骨架/加载态（`aria-busy`），空仓库 `items.length===0 && !loading && !error` → 「该仓库暂无标签，可手动输入标签名筛选」空态；搜索无匹配 → 「没有匹配的标签」空态 + 自定义添加入口；错误（`error && !data` 或错误且有旧 data 保留旧列表 + 内联错误）→ 可读中文错误 `extractGitHubTrackerError` + 「重试」按钮（调用 `labelQuery.refetch` 并带 `refresh: true`；权限不足附「前往更新 GitHub 授权」`target="_blank" rel="noopener noreferrer"`，管理地址经 `resolveGitHubManagementUrl` + fallback）+ 说明仍可手动输入标签，且不关闭浮层/不清空搜索输入；`truncated` → 列表底部提示「标签较多，仅展示前部分标签，可手动输入其他标签名」；键盘支持 Enter 确认、Esc 关闭（Popover 既有）、ArrowDown/ArrowUp 在搜索框与列表项间移动焦点、列表项 Enter/Space 原生切换、焦点态可见；错误态/加载态不阻断自定义添加（校验由面板返回错误显示在筛选栏 `github-label-error` 或组件内联，仅一处渲染避免重复）。不写 GitHub、不调用 mutation。 | 提案 §3.2 / §5.3；PRD 功能点 1~5；`ui-ux-standards.md` / `frontend-rules.md` |
| `apps/agent-web/src/components/github/__tests__/GitHubLabelSelector.test.tsx` | 新增 | 组件单测（jsdom + mock `@apollo/client/react` 或传入 query 状态）：打开才触发 `REPO_LABELS`（`skip` 为真时不查询；首次打开后 `skip` 为假；关闭再打开保留已选并清空搜索词）；加载中保留搜索框/不卸载输入；成功列表展示按名称排序、颜色点（非法色中性）、描述（空描述不占位）、已选 `aria-pressed`/勾选；搜索按名称/描述大小写不敏感过滤与清空恢复；无匹配空态 + 自定义添加；已有标签精确匹配回车切换而非重复添加；自定义输入回车/点击回调；空仓库空态；`truncated` 提示；错误态（含 `GITHUB_SCOPE_INSUFFICIENT` 管理链接、限流、`GITHUB_REPO_NOT_AUTHORIZED`、`GITHUB_GH_UNAVAILABLE`、`GITHUB_UPSTREAM_ERROR`（旧控制器 `INVALID_PAYLOAD` 归一））内联错误 + 重试调用 `refetch` + 手动输入仍可用/浮层不关闭；建议验证 `loading/error` 时搜索框节点与输入值/焦点保持。 | PRD 功能点 1~5；`frontend-testing-architecture.md` L2 unit |
| `apps/agent-web/src/components/github/GitHubTrackerPanel.tsx` | 修改 | ① 引入 `Popover` 相关或 `GitHubLabelSelector`，新增 `labelSelectorOpen` 状态；将 `useQuery<RepoLabelsQuery, RepoLabelsQueryVariables>(REPO_LABELS, { variables: { repoFullName: repo, refresh: false, ...ctxVars }, skip: tab !== 'issues' \|\| !labelSelectorOpen, fetchPolicy: 'cache-and-network', notifyOnNetworkStatusChange: false })` 接入（与 `repoIssues` 同变量口径；**首次打开前 `skip: true` 按需加载不变**）；鉴于关闭浮层后 `skip` 重新为 true 会导致 Apollo 的 `labelQuery.data` 回落 `undefined`，必须在面板状态维护最近一次成功获取的权威标签快照 `repoLabelSnapshot: { scopeKey: string; items: RepoIssueLabelData[] }`：`scopeKey = `${repo.toLowerCase()}\|${source}\|${context?.controllerId ?? ''}\|${context?.workingDirectoryId ?? ''}``，成功拿到 `labelQuery.data.repoLabels.items` 时按当前 `scopeKey` 写入（`useEffect` 或查询回调），`scopeKey` 变化时清空/不匹配即忽略，确保**关闭浮层/切到 PR 页签/列表刷新后已选胶囊颜色仍保留**；查询失败保留最近成功快照供胶囊着色但选择器展示错误+重试；切换仓库/来源/上下文时变量变化重新获取并重建快照；查询失败不阻塞 `repoIssues`/列表/筛选；② 用 `GitHubLabelSelector` 替换原独立 `Input` +「添加标签」按钮；保留 `labelError` 状态并显示在筛选栏（`data-testid="github-label-error"`）；保留 `github-label-chip` 胶囊：新增颜色圆点（**优先读取 `repoLabelSnapshot`（`scopeKey` 匹配当前仓库/来源/上下文）构建的权威 lookup**；若快照尚未建立/无匹配则用已加载 `items` 的 `labels` 构建 fallback lookup（审核待确认 3 可选增强：零额外请求）；仍无匹配/非法色 → 中性色圆点），胶囊含名称截断 + `title` 完整名 + 移除按钮 `aria-label={`移除标签 ${label}`}`，`flex-wrap` 自然换行无横向溢出；③ 调整 `addLabel`/`removeLabel` 语义并抽公共 `resetListAfterFilterChange`（重置分页/列表/选中/各类错误，保持既有行为）：`onToggleLabel(name)` 使用 `applyFilterLabelToggle`（大小写不敏感；已选移除，未选添加前校验 10 上限/50 Unicode 字符；移除不受上限限制）；`onAddCustomLabel(raw)` 使用校验结果（空白忽略无错误；>50 Unicode 字符提示且保留输入；10 上限提示；精确匹配仓库标签按切换处理；自定义重复大小写不敏感保持筛选）；切换/添加/移除后调用 `onLabelsChange(next)` 并重置列表；④ 移除原 `labelDraft` 独立状态（搜索框状态归选择器；面板仅接收返回值错误），确保刷新/后台更新/查询重渲染不卸载输入框；⑤ 保持既有 `repoIssues(labels)` AND 语义、列表分页/详情渲染、PR 反馈与只读角色行为不变；选择器在只读角色/只读工作区正常可用（不读 `readOnly` 禁用）。 | 提案 §5.3；PRD 功能点 1~5；审核待确认 1/3；返工修订（关闭浮层后权威颜色快照） |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPanel.test.tsx` | 修改 | 更新既有标签用例以适配选择器交互（原先直接输入 `github-label-input`/点击 `github-label-add` → 打开触发按钮 `github-label-trigger`、在 `github-label-search` 输入并点击列表项/自定义项/回车）；为 `mockUseQuery` 增加 `REPO_LABELS` 响应（成功/加载/空/错误/未授权/限流/权限不足/截断/旧控制器错误）；覆盖：点击「添加标签」首次触发标签查询（`skip` 断言）且不触发首屏额外请求；选择标签后 `repoIssues` 变量 `labels` 更新并重新加载列表；再次点击已选标签取消并更新胶囊；**关闭浮层（`skip` 变真、`labelQuery.data` 回落 `undefined`）后，已选胶囊颜色仍按最近成功权威快照保留（尤其所选标签未出现在当前列表/多标签 AND 结果为空时不变灰点），切换仓库/来源/上下文后快照失效/重建**；胶囊颜色点（已知色/大小写匹配/未知中性色/来自 Issue 列表 fallback）与移除按钮同步取消选择器选中态；`?labels=BUG` 等大小写不同场景选中态识别与移除；多标签 AND、最多 10 个（含达到上限仍可移除）、50 Unicode 字符（emoji 边界）、空白忽略、重复大小写不敏感不重复添加；加载/错误/未授权/权限不足（授权入口）/限流/本地来源不可用/截断提示且不清空已选筛选与 Issue 列表、手输兜底成功；PR 页签不渲染/不查询标签选择器；既有列表/详情/PR 反馈/只读用例不回归。 | PRD 功能点 1~5；提案 §5.3 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx` | 修改 | 补充 `REPO_LABELS` mock；新增真实 Chromium 用例：375px 移动端打开标签选择器，浮层不超出左右/上下视口、长名称/超长无空格描述在容器内截断/换行且 `expectNoHorizontalOverflow` 无横向溢出、列表内部可滚动；注入有效视口帧 `setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 })`（模拟软键盘弹出）后打开选择器，浮层/搜索框/可见列表在有效视口内且 `expectElementWithinAppViewport` 通过、列表最大高度约为 `min(16rem, 480*0.45px)`；加载/错误态切换时搜索框节点保持、输入值与焦点不丢；亮/暗主题下颜色点/文字可读（按既有主题 fixture/CSS 断言不硬编码色值）。 | PRD 功能点 5 / §4.3；`frontend-testing-architecture.md` L2 browser；审核待确认 2 |
| `apps/agent-web/src/components/ui/popover.tsx` | 修改 | `PopoverContent` 定位从仅 `window.innerHeight/window.innerWidth` 升级为消费有效视口帧：读取 `document.documentElement` 计算样式 `--app-viewport-height`（无则回退 `window.innerHeight`）与 `--app-viewport-offset-top`（无则回退 `0`），约束 `top`/底部翻转在 `[offsetTop+4, offsetTop+height-4]` 内，横向仍按 `innerWidth` 且 `max-w-[calc(100vw-0.5rem)]`；当有效视口受约束时内容加安全最大高度 `calc(var(--app-viewport-height) - 8px)` 且必要时内部滚动，避免软键盘遮挡；监听 `resize`、`scroll`、`orientationchange` 与 `ViewportHeightSync` 派发的 `app-viewport-frame-change` 事件重算；**不直接新增有效视口 API 消费者**（遵守 `frontend-rules.md` 唯一消费者约束）；**代码与注释中不得出现 `visualViewport` 字样**（`viewport-standards.test.ts` T-CSC-L1-1 对 `ViewportHeightSync.tsx` 之外源码做裸字符串扫描，含注释）；不改变点击外部/Esc/Portal/触发器切换语义。 | 提案 §5.3；`frontend-rules.md` 动态可用区高度契约与软键盘；审核待确认 2 |
| `apps/agent-web/src/lib/viewport-height.ts` / `apps/agent-web/src/components/ViewportHeightSync.tsx` | 修改 | 在 `applyViewportOverride`/`clearViewportOverride`（或 `ViewportHeightSync` 同一 rAF 合批内）于高度/偏移值实际变化时派发 `window.dispatchEvent(new Event('app-viewport-frame-change'))`，供 `PopoverContent` 订阅更新；保持 `ViewportHeightSync` 为唯一有效视口 API 消费者、不触发 React 重渲染、不改变已有 `--app-viewport-height`/`--app-viewport-offset-top` 写入语义与软键盘信号；**`lib/viewport-height.ts` 等 `ViewportHeightSync.tsx` 之外的源码与注释均不得出现 `visualViewport` 字样**（避免 `viewport-standards.test.ts` T-CSC-L1-1 裸字符串守卫误报）。 | `frontend-rules.md`；审核待确认 2 |
| `apps/agent-web/src/lib/__tests__/viewport-height.test.ts` | 修改 | 补事件断言：apply/clear 值变化时派发 `app-viewport-frame-change`（值未变化不重复派发或无副作用可接受）、既有高度/偏移写入与软键盘信号用例不回归。 | 同上 |
| `apps/agent-web/src/components/ui/__tests__/popover.test.tsx` | 修改 | 补 `PopoverContent` 有效视口用例（jsdom）：设置根 CSS 变量 `--app-viewport-height`/`--app-viewport-offset-top` 后触发打开，断言 `data-side` 翻转与 `top` 落在有效视口范围内（或 mock getBoundingClientRect + getComputedStyle）；无变量时回退 `innerHeight` 既有行为不回归。 | 同上 |
| `apps/agent-web/src/components/__tests__/overlay-business-viewport.browser.test.tsx` | 修改 | 新增真实 Chromium 用例：在移动端有效视口帧（`setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 })`）下渲染带 `PopoverContent` 的标签选择器/通用 Popover，断言内容在有效视口内、无横向溢出、浮层高度随视口缩放；既有弹窗用例不回归。注意 `setAppViewportOverride` 直接写根样式、不经过 `applyViewportOverride`：当前「先注入覆盖再打开浮层」可命中 `useLayoutEffect`；若扩展「浮层已打开状态下动态收缩视口」用例，需在测试/helper 中同步派发 `app-viewport-frame-change`（不新增源码有效视口 API 消费者）。 | 同上 |
| `apps/agent-web/src/pages/__tests__/GitHubTrackerPage.test.tsx` | 修改 | 补深链/URL 用例：`?labels=BUG,bug,p1` 解析去重且保留首次；深链进入未打开选择器时保留标签参数并传递给面板；标签变更仍通过 `updateParams` 写入 `labels=...`（逗号格式兼容）；既有仓库/页签/状态/上下文用例不回归。 | 提案 §5.3；PRD 深链兼容 |
| `apps/agent-web/src/pages/GitHubTrackerPage.tsx` | 零改动（审计） | 已通过 `parseGitHubTrackerSearchParams` 驱动 `labels`/`onLabelsChange` 并透传 `repo/source/context/tab/state` 给面板；深链格式与路由不变（大小写去重与 Unicode 长度在 `lib/github-tracker.ts` 内完成）。 | 提案 §5.3；代码事实 `GitHubTrackerPage.tsx:399` |
| `apps/agent-web/src/components/github/GitHubIssueDetail.tsx` | 零改动（审计） | Issue 详情既有标签渲染（颜色点 + 名称）保持不变；新组件复用同一 6 位十六进制颜色校验口径（`resolveLabelDotColor`），不改变详情行为。 | 提案 §5.3 末句；PRD 零回归 |
| `apps/agent-web/src/lib/github-tracker-errors.ts` | 零改动（审计） | 已覆盖全部 `GitHubTrackerErrorCode` 中文文案、`managementUrl`/`retryAfterSeconds` 提取与兜底管理链接；新错误场景复用既有映射（`GITHUB_UPSTREAM_ERROR` 覆盖旧控制器 `INVALID_PAYLOAD` 降级），无需新增错误码/文案。 | 提案 §3.3；PRD 功能点 5 |

#### 3.3.2 admin-web（零改动审计）

| 范围 | 改动 | 理由 |
|---|---|---|
| `apps/admin-web/**` | 零改动（审计） | 管理后台无 Issues & PRs 视图/标签筛选功能，也不消费 `repoLabels`；不新增管理配置 UI；既有 build/lint/test 回归确认零影响。 |

### 3.4 infra

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270101-feat-github-issue-label-filter.md` | 新增（本文件） | 实现方案（从技术提案到可执行任务拆解）；随主 PR 追加提交。 |
| `docs/engineering/plan/20270101-feat-github-issue-label-filter-api-spec.md` | 新增 | 独立后端 API 集成测试 spec（范围/环境/数据准备/用例断言/失败判定）；随主 PR 追加提交。 |
| `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md` | 零追加改动（审计，沿用上游同步） | 上游 commit `cb9ba05f` 已按提案同步 `RepoLabelList`、`:labels` 缓存键、`label_list` 固定 argv 与口径陷阱（仓库标签不落库、`truncated` 非错误、旧控制器降级）。本实现方案不新增/修改领域聚合、字段、状态机、权限或术语；计划期裁决仅实现层对齐（Unicode 长度、大小写不敏感去重、有效视口浮层），与领域模型现有表述一致。实现中若发现代码事实与领域模型不一致，以代码为准回写修正并在 PR 描述列出受影响领域模型文档。 |
| `docs/engineering/AGENTS.md`、`docs/engineering/plan/AGENTS.md`、`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md` | 零改动（审计） | 规范已覆盖契约先行、TDD、Domain Model Sync、日志脱敏与 L1–L4 测试策略；按「保持 AGENTS.md 精简/不维护手工清单」不追加功能细目；文件级影响面与 L1–L4 测试矩阵由本计划 §3 与 §5 承接（回应审核待确认 5）。 |
| `aspire/**`、`deploy/**`、`package.json` / 各子包 `package.json` / lockfile、`.env*`、`contracts/observability.md` | 零改动（审计） | 无数据库迁移/新集合/索引/必需 env/新依赖/新端口/Volume/Redis 频道/SSE 频道；`agent-gear` 代码随既有 worker 镜像或自升级产物发布（部署时确保包含新 handler 的版本，见 §7.1）；可观测性沿用既有 pino 结构化日志字段与脱敏规则，不改观测契约。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `tests/api/src/mock-github-server.ts` | 修改 | 在既有进程内 mock GitHub 上扩展标签 REST 路由（不新增第二套 mock）：按 repo key 维护 `repoLabelsByRepo: Map<string, MockIssueLabelSeed[]>`；新增 `GET /repos/{owner}/{repo}/labels`：解析 `per_page`（默认 100，按 `per_page` 切片）与 `page`（默认 1），返回该页数组；仅当存在下一页时返回 `Link: <http://127.0.0.1:<port>/repos/{owner}/{repo}/labels?per_page=N&page=P+1>; rel="next"` 响应头；`per_page` 超出 100 或 `page` 非法保持合理 422/400 或按 GitHub 约束拒绝；支持失败注入（既有 `failNext`/`failNextWithHeaders`）覆盖 404/403/422/429/403 rate limit/5xx/非法 JSON（可增加 `failNextInvalidJson` 或复用 mock 状态注入手段）；新增 helper `seedRepoLabels(repoFullName, labels)`、`setRepoLabels(repoFullName, labels)`、`setLabelsInvalidJsonOnce()`（200 非数组/非法 JSON 响应注入）并在 `reset()` 清空新状态；保持既有 Issue/PR/Check/OAuth mock 行为回归。 |
| `tests/api/src/agent-api/github-tracker-support.ts` | 修改 | 复用既有 `setupTrackerHarness`/`seedGithubAccountFixture`/`updateInstallationFixture`/`createTrackerSession`/`defaultTrackerResult`/`TRACKER_PROTOCOL_FIXTURE` 等（不新增第二套协议 mock）；新增 `REPO_LABELS` GraphQL 文档常量（请求 `repoLabels` 展开 `items { name color description } source fetchedAt truncated`，变量 `repoFullName/refresh/controllerId/workingDirectoryId`）与 `queryRepoLabels(overrides)` 请求封装；新增标签相关 helper：`seedRepoLabels`/`setRepoLabels` 透出 mock 方法、`setLabelTrackingResponder(harness, resultOrErrors)`（复用 `harness.setResponder` 按 action `label_list` 返回 fixture/延迟/静默/错误码）、`readTrackerRedisKeys(prefix)`（只读本用例键）、`cleanupLabelFixtures`（复用 `cleanupTrackerResources` + 清理 `:labels` 键/worker dirs/账号）；确保 `defaultTrackerResult('label_list')` 可直接命中扩展 fixture；不破坏既有 API-GH1~24 支持。 |
| `tests/api/src/agent-api/github-tracker-labels.test.ts` | 新增 | 按独立 API spec 落地 `API-LBL1~10`（用例标题保留 ID 便于筛选/验收追踪）；不得以修改既有用例替代；缺环境时显式 skip 并标注原因（`MONGODB_URI`/`REDIS_URL`/`GITHUB_API_BASE`/`GITHUB_APP_PRIVATE_KEY`/`INTERNAL_API_TOKEN`）。 |
| 后端单元测试（运行） | 运行 | `servers/agent-api`：`github-tracker-labels.test.ts`、`github-tracker-github.test.ts`、`github-tracker-service.test.ts`、`github-tracker-errors.test.ts`、`graphql/resolvers/github.test.ts`、`graphql/schemas/github.test.ts`、`no-console.test.ts` 及全量单测；`servers/controller-api`：`github-tracker-service.test.ts`、`session-command.test.ts`、`socketio.test.ts` 及全量；`packages/agent-controller`：`github-tracker-handler.test.ts`、`socketio-client.github-tracker.test.ts` 及全量；全部 `build` + `test` 通过。 |
| 既有 API 回归（串行运行） | 运行 | `tests/api/src/agent-api/github-tracker.test.ts`（API-GH1~24）、`github.test.ts`、`github-binding-workspace.test.ts`、`github-project-token.test.ts`、`github-webhook.test.ts`、`github-issues-webhook.test.ts`、`session-git-changes.test.ts`、`session-queue.test.ts`、`session-readonly.test.ts`、`session.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`workflow*.test.ts` 等全部通过；**API 与 E2E 禁止并行同一套服务**；不得删除/跳过/弱化既有断言。 |
| 前端回归（运行） | 运行 | `apps/agent-web`：`graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 全通过（含既有 `ui-ux-standards.test.ts`、`viewport-standards.test.ts`、`github-tracker*`/`GitHub*` 测试与新增用例）；`apps/admin-web` 既有 `build`/`test` 回归（零改动确认）。 |
| `tests/e2e/**` | 零改动（审计） | 仓库当前无 GitHub Tracker 全栈 E2E spec；本需求不新增 L4 E2E（纯 UI 溢出/移动端视口/键盘/异常态由 L2 真实浏览器覆盖，后端授权/缓存/协议分支由 L3 与单测覆盖，符合 `frontend-testing-architecture.md` 准入红线）；运行既有相关 E2E（如 `cloud-host-issues-linkage`/`session`/`workflow` 等受影响较轻链路）回归确认零影响即可，且与 `tests/api` 串行。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **契约双写守卫切片**：先在 `servers/agent-api/src/graphql/schemas/github.test.ts` 写入 `RepoLabelList`/`repoLabels` 断言（RED）→ 修改 `contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`、`servers/agent-api/src/graphql/schemas/github.ts` 镜像（GREEN）→ 执行 `pnpm --dir apps/agent-web run graphql:codegen` 更新生成物（操作写入后再跑一次）；验证字段名/类型/可空性/默认值逐字一致，既有枚举与类型不回归。
2. **纯归一模块切片**：先写 `github-tracker-labels.test.ts`（空名/超长名、颜色、描述、去重、排序、上限/truncated、Link 解析边界）（RED）→ 实现 `github-tracker-labels.ts`（GREEN）→ 重构避免重复逻辑；此为深模块（小接口、纯函数、易测），服务层与测试直接复用。
3. **`github.ts` labels REST 切片**：先写 `github-tracker-github.test.ts` 新增用例（只读 token 权限档案、5 页上限、`per_page=100&page=N`、`Link` 多段/缺失、第 5 页 next 置 truncated、提前结束、非法 JSON、HTTP 错误归一与脱敏、不触碰写 token 缓存）（RED）→ 实现 `fetchRepoLabelsREST` 与 `hasNextLinkHeader` 接入（GREEN）。
4. **`repoLabels` 服务与缓存切片**：先写 `github-tracker-service.test.ts` 新增用例（参数校验、App 读取+归一、`:labels` 键与 TTL 60、命中/`refresh` 穿透/失败不覆盖/非法缓存丢弃/Redis 降级、gh `label_list` 白名单调用/结果键删除/超时/错误归一、日志 `resource:'labels'` 与脱敏）（RED）→ 实现 `repoLabels`、`GhAction`/`cached` kind 扩展与日志字段（GREEN）→ 重构提取复用 helper；`github-tracker-errors.test.ts` 补 `label_list` 上下文映射。
5. **GraphQL 接线切片**：先写 `graphql/resolvers/github.test.ts`（未认证、参数透传、成功字段、`extensions.code/managementUrl/retryAfterSeconds`、未知错误收敛）（RED）→ 在 `resolvers/github.ts` 增加 `repoLabels` 薄 resolver（GREEN）；核对 `resolvers/index.ts` 合并无需新增类型级键。
6. **控制器只读协议切片**：先写共享 fixture 的 `label_list` 样例与两端测试（controller-api：`ACTIONS` 白名单/转发/结果键 EX 60/非法载荷；agent-gear：固定 argv/无 shell/仓库一致/解析/过滤/去重/排序/500 截断/错误分类；`session-command.test.ts` 路由与类型；`github-tracker-handler.test.ts`）（RED）→ 实现 relay `ACTIONS`、`SessionCommandPayload.action`、handler `handleLabelList` 与归一（GREEN）；两端共用同一 fixture，不得各自复制 mock 载荷。
7. **前端纯 helper 切片**：契约稳定后 `graphql:codegen`；先写 `apps/agent-web/src/lib/__tests__/github-tracker.test.ts` 新用例（Unicode 长度 50/51、emoji、大小写不敏感去重/选中/移除、`?labels=BUG` 与 `bug` 匹配、过滤名称/描述、颜色归一、toggle 校验 10 上限/自定义重复/空白忽略、深链序列化兼容）（RED）→ 实现 `lib/github-tracker.ts` helper 与 `parseGitHubTrackerSearchParams` 调整（GREEN）。
8. **前端组件与有效视口切片**：先写 `GitHubLabelSelector.test.tsx`（加载/空/搜索无匹配/错误+重试/授权/限流/旧控制器降级/截断/快捷键/关闭重开清空搜索词）（RED）→ 实现 `GitHubLabelSelector.tsx`（GREEN）；再更新 `GitHubTrackerPanel.test.tsx` 接线与 `lib/viewport-height`/`PopoverContent` 事件 + 测试（有效视口/软键盘模拟，并断言关闭浮层后权威颜色快照仍保留胶囊颜色），实现 `GitHubTrackerPanel.tsx` 权威颜色快照/颜色胶囊/状态联动与 `PopoverContent` 视口钳制（GREEN）；最后补 `GitHubTrackerPage.browser.test.tsx` 与 `overlay-business-viewport.browser.test.tsx` 真实 Chromium 溢出/有效视口/焦点用例（RED→GREEN）。
9. **L3 API 集成切片**：按独立 API spec 先写 `tests/api/src/agent-api/github-tracker-labels.test.ts` 与 support/mock 扩展（未实现接口先 RED，禁止放宽断言）；`aspire start` 后逐组修复；最后**串行**跑新增 + 既有 API 回归（禁止与 E2E 并行）。
10. **QA 收口与领域模型复核**：复核 `docs/knowledges/domain` 5 份文档与实现/契约一致（无新增领域事实则零改动；发现不一致回写修正并记录在 PR）；完成上线单、环境变量清单与验收 checklist；确认无新增 `console`、日志/错误脱敏达标。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `A0-GitHub集成`（外部事实源只读派生模型 + 授权应用服务） | `GitHubAccount`/`GitHubInstallation` 只读授权快照复用；`RepoLabelList` 为**不落库派生读模型**（`items` 复用 `RepoIssueLabel`），经 `GitHubTrackerService.repoLabels` 映射并经来源隔离 Redis 短缓存（App 同工作区共享 / gh 用户+控制器+工作目录隔离，TTL 60s）；App 只读 REST（≤5 页/≤500）与 gh 只读 `label_list` 双通道统一归一；`github:tracker` 仅只读命令，不写 GitHub。 | 授权判定永远先于缓存；App 与 gh 缓存不可互通、不跨用户/控制器/工作目录共享；未授权/不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED` 不泄露存在性；只读 token 档案独立缓存与写 token 隔离；token/上游响应体/描述全文不进日志/错误/响应；字段与常量以 `contracts/github.graphql`、`github-tracker-labels.ts` 与领域模型 `A0/01` 为准。 |
| `20-工作区` / 租户隔离 | 全部 `repoLabels` 请求按当前请求工作区 ALS 与 `actorFilter` 校验可见性；App 缓存键按 `{tenantId}:{workspaceId}` 共享；gh 回退按 `{userId}:{controllerId}:{workingDirectoryId}` 隔离；只读角色/只读工作区允许读取（读操作不受写拦截）；未授权不做负缓存。 | 不改 `WorkspaceContext`/`actorFilter`/权限模型；不跨租户/跨工作区读取或缓存；不缓存授权结论。 |
| `30-控制器` / 外部执行侧 | 复用 `controller-api` `github:tracker` 中继与结果键 `github:tracker:{requestId}` EX 60、`agent-gear` 固定 argv `gh label list`；`label_list` 绑定当前用户可见工作目录上下文且仓库 origin 一致，不接收任意路径/仓库。 | 不修改控制器连接/注册/心跳/云容器生命周期协议；不可信载荷白名单/大小限制/安全文案/超时/输出上限沿用既有约束；不落盘、不写 GitHub。 |
| 前端展示边界（应用层读模型消费） | `agent-web` 只消费 `RepoLabelList` 与 `repoIssues(labels)` 既有契约，不引入新的领域状态/URL 参数/持久化聚合；标签选择器状态为局部 UI 状态（搜索词/展开态），已选筛选由既有 URL `labels` 驱动；颜色仅作辅助表达，选中态同时有勾选/`aria-pressed` 与样式。 | 不改变既有 Issue/PR 筛选语义（AND、分页、深链）；不写 GitHub；异常不清空已选筛选与已加载列表；不安装新依赖/不新增页面或导航。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:codegen` + `graphql:check` + `tsc -b`/build）、L2 前端 unit/browser（Vitest，真实 Chromium 验证布局/溢出/有效视口）、L3 后端 API 集成（独立 spec `20270101-feat-github-issue-label-filter-api-spec.md`，落地 `tests/api/src/agent-api/github-tracker-labels.test.ts`）、L4 精简 E2E（本需求不新增 spec，运行既有相关回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约双写守卫 | `RepoLabelList` 字段名/类型/非空性与 `repoLabels` 查询签名（含 `refresh=false` 默认值、`controllerId`/`workingDirectoryId` 可空）逐字一致；`RepoIssueLabel` 复用不回归；无新错误码 | `servers/agent-api/src/graphql/schemas/github.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/github.test.ts` |
| 后端 unit | 标签纯归一 | 空名/超 50 Unicode 字符（emoji 代理对边界）丢弃；颜色去 `#`/6 位十六进制小写/非法→null；描述 trim/空→null/≤200 code point 截断标注不切裂 emoji；大小写不敏感去重保留首次；名称升序稳定；>500 切片且 `truncated=true`；`hasNextLinkHeader` 多段/大小写/`rel=next` | `servers/agent-api/src/services/github-tracker-labels.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-tracker-labels.test.ts` |
| 后端 unit | `github.ts` labels REST | 只读 token 权限档案（`issues: read` 已覆盖、无写权限、与写 token 缓存隔离）；`per_page=100&page=1..5`；`Link rel=next` 存在/缺失/多段；短页提前结束；第 5 页 next → `truncated`；空仓库；非法 JSON 根 → `GITHUB_UPSTREAM_ERROR`；404/403/422/429/403 rate limit/5xx 映射与 `managementUrl`/`retryAfterSeconds`；错误不泄露上游体/token | `servers/agent-api/src/services/github-tracker-github.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-tracker-github.test.ts` |
| 后端 unit | `repoLabels` 服务/缓存/日志/错误 | 参数校验不触达授权/缓存；App 归一与 `source/fetchedAt`；`:labels` App 键/TTL 60/命中/`refresh` 穿透/失败不覆盖/非法缓存丢弃/Redis 降级；gh `label_list` 载荷白名单/结果键删除/归一/12s 超时/GH 错误映射；日志 `resource:'labels'`/脱敏；`mapGhResultCode` `label_list` 映射且既有全码不回归 | `servers/agent-api/src/services/github-tracker-service.test.ts`、`github-tracker-errors.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-tracker-service.test.ts src/services/github-tracker-errors.test.ts` |
| 后端 unit | GraphQL resolver | 未认证；参数透传；成功字段；`GitHubTrackerError` 的 `extensions.code/managementUrl/retryAfterSeconds`；未知错误收敛 `internal error`；既有 resolver 不回归 | `servers/agent-api/src/graphql/resolvers/github.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/resolvers/github.test.ts` |
| controller-api unit | 中继 `label_list` 协议 | `ACTIONS` 接受 `label_list` 并转发 socket（无新字段）；未知 action/未知字段/缺 path/repo 非法即时 `INVALID_PAYLOAD`；控制器缺失/离线/未注入 io 即时 `GH_UNAVAILABLE`；结果键 `github:tracker:{requestId}` EX 60；共享 fixture 六 action 双向校验；`session-command` 路由与 `SessionCommandPayload.action` 类型；结果净化/限流/大载荷不回归 | `servers/controller-api/src/services/github-tracker-service.test.ts`、`session-command.test.ts`、`socketio.test.ts` | `pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test` |
| agent-gear unit | `GitHubTrackerHandler` `label_list` | 固定 argv 逐字（fixture `handlerExpectations.label_list.args`）；`execFile` 无 shell、cwd/timeout 10s/maxBuffer 1MiB；解析/过滤空名与超 50 字符/颜色归一/描述有界/大小写去重/升序/500 截断（501→true、500→false）；非法 JSON/对象→`GH_UNAVAILABLE`；origin 不一致/非 github→`INVALID_PAYLOAD` 不执行；403/429/404/ENOENT/超时错误分类与安全文案；socket 事件分发与回执；共享 fixture 不复制 | `packages/agent-controller/src/github-tracker-handler.test.ts`、`socketio-client.github-tracker.test.ts` | `pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test` |
| 后端 build/守卫 | 编译与日志守卫 | 三个包 `tsc` 严格编译通过；`no-console` 守卫通过；无新增 resolver 合并键遗漏；新增源码无 console/敏感日志 | `servers/agent-api`、`servers/controller-api`、`packages/agent-controller` | `pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test`（其余同上） |
| 前端 L1 | 契约与生成物 | `contracts/github.graphql` 与前端操作 `REPO_LABELS` 经 `graphql:codegen` 生成一致；`graphql:check` + `build`（`tsc -b`）零错误；`REPO_LABELS` 字段/变量守卫；`apps/admin-web` 生成物不变 | `apps/agent-web/src/graphql/github-tracker.ts`、`src/graphql/__tests__/github-tracker.test.ts`、`src/graphql/generated/*` | `pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 unit | 纯 helper | Unicode 长度 50/51 含 emoji；大小写不敏感去重/选中/移除（`?labels=BUG` 与 `bug`）；深链逗号格式兼容；`filterRepoLabels` 名称/描述大小写不敏感包含与空 query；颜色归一/颜色 lookup/Issue 列表 fallback；toggle 校验（空白忽略、10 上限、超 50 字符、精确匹配仓库标签切换、自定义重复保持）；事件派发与 Popover 有效视口定位（jsdom） | `apps/agent-web/src/lib/__tests__/github-tracker.test.ts`、`lib/__tests__/viewport-height.test.ts`、`components/ui/__tests__/popover.test.tsx` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 unit | 选择器/面板/页面 | `GitHubLabelSelector.test.tsx`：首次打开懒加载（`skip` 断言）、关闭重开清空搜索词保留已选、加载/空/搜索无匹配/自定义添加/精确匹配回车切换/已选态无障碍/截断提示/错误+重试+权限管理链接+手动兜底、异常不关闭不清空输入与筛选；`GitHubTrackerPanel.test.tsx`：选择/取消/胶囊颜色（权威/fallback/中性）/移除联动、URL/查询变量更新、AND 多标签、10 上限、Unicode 50 字符、大小写去重、只读角色可用、PR 页签不渲染选择器、加载/错误不清空列表与已选、既有列表/详情/反馈零回归；`GitHubTrackerPage.test.tsx`：深链 `labels` 恢复与序列化兼容 | `apps/agent-web/src/components/github/__tests__/GitHubLabelSelector.test.tsx`、`GitHubTrackerPanel.test.tsx`、`src/pages/__tests__/GitHubTrackerPage.test.tsx` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 browser | 真实 Chromium 布局/溢出/有效视口/焦点 | 375px 移动端打开选择器浮层完整落视口、无横向溢出、长名称/超长无空格描述容器内截断/换行、列表内部滚动；`setAppViewportOverride({heightPx:480,offsetTopPx:40})` 软键盘模拟下 Popover/搜索框/列表在有效视口内、列表 `max-height` 符合 `min(16rem, calc(var(--app-viewport-height)*0.45))`；加载/错误切换搜索框节点与焦点/输入值保持；亮/暗主题可读；`ui-ux-standards.test.ts` / `viewport-standards.test.ts` 静态守卫通过 | `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx`、`components/__tests__/overlay-business-viewport.browser.test.tsx`、`src/__tests__/ui-ux-standards.test.ts`、`src/__tests__/viewport-standards.test.ts` | `pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 独立 spec `API-LBL1~10` | App 读取/归一/分页上限与 truncated；`:labels` 缓存 TTL 60/`refresh`/失败不覆盖；授权/参数/多租户/只读角色；权限/限流/上游错误与管理链接/脱敏；gh `label_list` 成功/错误/超时/旧控制器降级；App/gh 来源隔离与同工作区共享；未授权不触达上游/不读写缓存/无负缓存与键名精确断言；既有 Tracker 查询/标签筛选回归 | `tests/api/src/agent-api/github-tracker-labels.test.ts` + `github-tracker-support.ts` + `mock-github-server.ts` | `pnpm --dir tests/api test -- run src/agent-api/github-tracker-labels.test.ts` |
| L3 API 回归 | 既有套件 | `github-tracker`（API-GH1~24）、`github*`、`session-git-changes`、`session-queue`、`session-readonly`、`session`、`multi-tenant`、`schema-index-invariants`、`workflow*` 等全部通过（串行；禁止与 E2E 并行） | `tests/api/src/agent-api/*.test.ts` | `pnpm --dir tests/api test`（串行） |
| L4 E2E 回归 | 跨服务既有链路 | 本需求不新增 E2E spec；运行既有相关 E2E（`cloud-host-issues-linkage`/`session`/`workflow` 等）确认零回归；`typecheck` 与 `playwright test --list` 通过 | `tests/e2e/src/*.spec.ts`（零改动） | `pnpm --dir tests/e2e run typecheck` + 与 API 串行执行既有相关 spec |

**回归底线**：既有 `tests/api/src/agent-api/github-tracker.test.ts`（API-GH1~24）、`github*`、`session*`、`multi-tenant`、`schema-index-invariants`、`workflow*`；`servers/agent-api`/`controller-api`/`packages/agent-controller` 全量单测；`apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；`apps/admin-web` 既有 `build`/`test` 必须全部通过；不得弱化权限/隔离/错误文案/不变量断言；不得删除或跳过既有测试。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引 / 缓存映射

| 数据 / 存储 | 字段 / 类型 | 本次变动 | 写入/读取口径 | 迁移 / 索引 |
|---|---|---|---|---|
| `RepoLabelList`（GraphQL 读模型，派生） | `items: RepoIssueLabel[]`、`source: GitHubTrackerSource`、`fetchedAt: string`、`truncated: boolean`；元素 `RepoIssueLabel { name: string, color: string \| null, description: string \| null }` | 运行期新增派生读模型（不落库） | `githubTrackerService.repoLabels` 映射；`name` trim 非空 ≤50 Unicode 字符；`color` 6 位十六进制小写或 `null`；`description` trim 非空 ≤200 Unicode code point 截断或 `null`；按名称大小写不敏感去重/升序，≤500 项，`truncated` 仅表示超上限 | 无集合/字段/索引/迁移 |
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels`（Redis，运行期新增键） | 值 JSON `{ data: { items, truncated }, fetchedAt, source }` | 运行期新增 | App 来源专用，TTL 60s；同工作区授权用户共享；授权解析先于缓存读取；`refresh: true` 跳过读并成功覆盖；失败不覆盖旧缓存；缓存结构校验失败丢弃重拉；Redis 异常告警并直连 | 无 DB 迁移；TTL 自然过期，回滚可安全按前缀清理 |
| `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels`（Redis，运行期新增键） | 同上（`source: GH_CLI`） | 运行期新增 | gh 来源专用（工作目录上下文），TTL 60s；按用户/控制器/工作目录隔离，不跨用户/控制器/目录共享，也不与 App 互通 | 无 DB 迁移；TTL 自然过期 |
| `github:tracker:{requestId}`（既有 Redis 结果键） | `{ success, data?: { items, truncated }, code?, error?, retryAfterSeconds? }`，EX 60 | 复用，`data` 形态新增 `label_list` | controller-api 写、agent-api 读取成功后 DEL；失败不写缓存；仅短时传递 | 无变更 |
| `githubaccounts` / `githubinstallations`（既有 Mongo） | 既有字段（`repos[].permissions.read`、`accountType`/`accountLogin`/`installationId` 派生 `managementUrl`） | 零改动 | 只读授权快照（共享读当前工作区 ∪ 本租户全局工作区）；不写 | 既有索引不变 |
| `workingdirectories` / `controllers` / `cloudhosts` / `cloud_host_github_bindings`（既有 Mongo） | 既有字段 | 零改动 | 只读校验工作目录归属/可见、控制器在线（云容器 `RUNNING` 且未删除）、binding/origin 仓库一致；不写 | 既有索引不变 |
| `readRepoTokenCache`（进程内，既有） | key `accountId:repoLower` + 只读权限档案 | 零改动/复用 | 只读 token 独立缓存（到期前 5 分钟作废），不与写 `repoTokenCache` 互通；不落库/不进日志 | 无迁移；进程重启清空 |
| 数据库集合/迁移/索引 / 环境变量 / Redis 频道 / SSE 频道 / 依赖包 | — | 零改动 | 不新增/修改任何集合、字段、索引、迁移文件、后台任务、频道、必需或可选环境变量、依赖包 | 无 |

### 6.2 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 契约与运行时 schema<br/>contracts/github.graphql + agent-session-websocket.md §3.31<br/>协议 fixture + agent-api schema 镜像 + 双写守卫"] --> B["2. 发布 controller-api + agent-gear<br/>label_list 白名单/固定 argv handler<br/>（旧 agent-api 不受影响；旧控制器返回 INVALID_PAYLOAD）"]
    B --> C["3. 发布 agent-api<br/>无迁移/无回填；repoLabels 服务/解析器/缓存<br/>复用既有集合、Redis 与只读 token 档案"]
    C --> D["4. 发布 agent-web<br/>codegen 生成物 + 标签选择器/颜色胶囊/有效视口<br/>（主 PR 自动追加）"]
    D --> E["5. 验收核对<br/>App/gh 标签读取、truncated、缓存隔离、错误降级<br/>移动端浮层/手输兜底/既有 Issue 筛选零回归"]
```

1. **无数据库迁移、无字段回填、无索引创建**：不新增 Mongoose 模型/迁移文件；不修改 `githubaccounts`/`githubinstallations`/`workingdirectories`/`controllers`/`cloudhosts`/`cloud_host_github_bindings` 等既有集合；既有索引/租户插件不变。
2. **无新增必需环境变量/服务依赖/依赖包**：复用既有 `GITHUB_API_BASE`、GitHub App 配置、`GITHUB_TOKEN_ENCRYPTION_KEY`、`MONGODB_URI`、`REDIS_URI`/`REDIS_CONNECTION_STRING` 等；`aspire/**`、`deploy/**` 无需新增编排配置；无新依赖包（后端沿用原生 fetch/既有库，前端沿用 React/Apollo/Tailwind/既有 UI 原语与 lucide 图标）。
3. **发布启动顺序**：`controller-api` 与带 `label_list` handler 的 `agent-gear` 可先于/并行于 `agent-api` 发布（旧 `agent-api` 不调用 `label_list` 无影响；新 `agent-api` 面对旧控制器/中继时收到 `INVALID_PAYLOAD` → `GITHUB_UPSTREAM_ERROR`，前端标签列表降级并保留手输兜底，不崩溃/不影响既有筛选）；`agent-api` 启动无需迁移或新后台任务，仅新增 resolver/服务方法；最后发布 `agent-web` 消费 `repoLabels` 新字段。
4. **索引一致性**：无新索引；授权与工作目录查询沿用既有索引；`schema-index-invariants.test.ts` 回归通过。
5. **回滚数据影响**：回滚无需 DB 脚本；新 Redis `:labels` 键 TTL 60s 自然过期或可按前缀清理（仅清理 `github:tracker:app:*:labels` / `github:tracker:gh:*:labels`，不得清理非本功能键）；新代码不写新 DB 字段/集合，旧版本可直接运行。
6. **命令参考**（均按既有仓库口径，前后端/单测/集成分开执行）：

```bash
# 服务编排（禁止直接用 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe controller-api

# 后端构建与单测
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test

# 前端 L1/L2
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test

# L3 API（串行；禁止与 E2E 并行同一套服务）
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
GITHUB_API_BASE=http://127.0.0.1:<mock-github-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/github-tracker-labels.test.ts

# L4 既有回归（与 API 串行）
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:isolated
```

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：契约双写守卫（`schemas/github.test.ts`）通过；`agent-api` `build` + 全部单测（新增 `github-tracker-labels`/`github-tracker-github`/`github-tracker-service`/`github-tracker-errors`/resolver/schema 测试与既有全量）通过；`controller-api`、`packages/agent-controller` `build` + 测试（含共享协议 fixture 双向测试）通过；`agent-web` `graphql:codegen` 后 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 通过；`tests/api` 新增 `API-LBL1~10` 与全部既有回归**串行**通过；`apps/admin-web` 既有 `build`/`test` 回归通过；既有相关 E2E 与 `tests/api` **串行**通过（禁止并行同一套服务）。
   - 发布前确认：生产 `GITHUB_API_BASE` 未误指向测试 mock；GitHub App 授权/私钥/加密 key 配置与既有 GitHub 功能一致；MongoDB 既有集合可读/可写；Redis 可写并确认可创建 `github:tracker:*:labels` 新键（无历史冲突）；无新增必填环境变量/无 DB 迁移（见 §7.4）；上游 `docs/knowledges/domain` 5 份文档与本计划/实现一致。
2. **发布 `controller-api` 与带 `label_list` handler 的 `agent-gear`**
   - 部署 `controller-api` 新镜像（含 `github:tracker` `ACTIONS` 追加 `label_list`）；确认既有 controller 连接/注册/心跳与 `git:*`/ACP 链路不受影响；旧控制器可继续服务既有功能，新 `label_list` 命令到旧控制器会收到 `INVALID_PAYLOAD`（或旧中继不识别 → 同样归一 `GITHUB_UPSTREAM_ERROR`，前端降级），不阻塞其他链路。
   - 构建/发布包含 `packages/agent-controller` 新 `handleLabelList` 的 `agent-gear` 包与云容器 worker 镜像（确认本地/云端最终版本包含新 handler）；验证 `agent-gear --version`、容器内 `gh --version` 与既有 `git:pr` 回退不受影响。
3. **发布 `agent-api`**
   - 部署 `agent-api`（无迁移；仅新增代码/服务方法/resolver）。启动后确认既有 GitHub 账号绑定、PR 创建/查看、会话队列/工作流服务正常，无新增启动错误；检查 `component:'github-tracker'` 日志无未预期 `error`。
   - 回归冒烟：GraphQL `repoLabels` 对 App 授权仓库返回 `{ items, source:'GITHUB_APP', fetchedAt, truncated }` 且按名称升序；未授权仓库统一 `GITHUB_REPO_NOT_AUTHORIZED` 且不泄露存在性；`repoIssues`/`repoIssueDetail`/`repoPullRequests`/`repoPullRequestDetail` 旧响应字段仍在且行为不变；`controllerId/workingDirectoryId` 单边传入返回 `GITHUB_VALIDATION_ERROR`。
4. **发布 `agent-web`**
   - 部署新前端静态资源；确认 Issues 页签筛选栏「添加标签」打开标签选择器，首次打开按需加载当前仓库标签（列表展示颜色点/名称/描述，按名称升序），搜索名称/描述即时过滤、无匹配可添加自定义标签，点击已有标签添加/取消筛选，筛选胶囊展示颜色点与移除按钮且与选择器状态双向同步。
   - 验证降级：断开/模拟标签查询失败（旧控制器/限流/权限不足/未授权/本地来源不可用）时选择器显示中文错误+重试（权限不足含授权入口）且搜索框/手动输入仍可用，不清空已选筛选与 Issue 列表；仓库无标签/标签 >500 截断提示可见；深链 `?labels=bug,p1`/`?labels=BUG` 恢复且可移除；移动端窄视口打开浮层无横向溢出、软键盘弹出不遮挡输入框与可见列表；只读角色/只读工作区可正常使用；亮/暗主题可读。
5. **发布后验证（测试/试点仓库，不污染生产数据）**
   - App 通道：用授权测试仓库调用 `repoLabels`（无 `refresh` 两次）确认首次请求产生 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels` 且 TTL ≈60s，第二次 `cacheHit=true` 不再请求 GitHub；`refresh:true` 穿透并更新 `fetchedAt`；日志含 `resource:'labels'`、`itemCount`、`truncated`、`durationMs`，无 token/描述正文/上游响应体。
   - 归一与截断：准备 >100/跨页/含非法色值/大小写重复/空名/超长描述测试数据（测试环境），确认分页≤5 页、`items≤500`、`truncated` 正确、排序/去重/颜色/描述符合 §5.2 口径；空仓库返回 `items:[]` 且 `truncated:false`。
   - gh 回退：在无 App 授权但已登录 `gh` 的本地工作目录测试控制器上打开选择器，确认 `github:tracker` `action:'label_list'` 固定 argv 事件/结果键 `github:tracker:{requestId}` EX 60 与读取后删除；确认 gh 缓存键按 `user/controller/workingDirectory` 隔离且不与 App 共享；模拟控制器离线/仓库不一致确认 `GITHUB_GH_UNAVAILABLE`/`GITHUB_REPO_NOT_AUTHORIZED`，旧控制器确认 `GITHUB_UPSTREAM_ERROR` 前端降级手输仍可用。
   - 观测一个缓存 TTL 周期：日志无 token/请求头/上游响应体/标签描述正文/本地路径；错误码分布无异常尖峰；限流/权限不足提示与恢复入口可理解。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| `agent-web` 异常（白屏/字段报错/浮层遮挡/选择器无法添加） | 回滚 `agent-web` 静态资源到上一版本 | 新 `agent-api` 完全兼容旧前端（追加式契约 `repoLabels` 不被旧前端调用）；旧前端恢复纯文本标签输入与既有筛选，不影响 Issue/PR 浏览、会话/队列/工作流；无需回滚 `agent-api`，除非需彻底关闭新能力。 |
| `agent-api` 新功能严重异常（`repoLabels` 读取/归一/缓存/解析器错误） | 回滚 `agent-api` 镜像到上一版本；保留全部 DB 数据与 Redis 键 | 无 DB 迁移/新字段；旧版本不识别 `repoLabels`，`agent-web` 需同步回滚或隐藏标签选择器（旧前端不受影响）；新 Redis `:labels` 键 TTL 自然过期，可手工按前缀清理（仅 `github:tracker:*:labels`）；无需 DB 回滚脚本。 |
| `controller-api` 或 `agent-gear` 新 handler 异常 | 回滚 `controller-api` 镜像与 agent-gear 包/worker 镜像版本 | 既有 `git:*`/ACP/会话链路不受影响；新 `agent-api` 的 gh 回退会收到 `INVALID_PAYLOAD` 归一 `GITHUB_UPSTREAM_ERROR` 或超时归一 `GITHUB_GH_UNAVAILABLE`，前端标签列表降级 + 手输兜底；App 通道标签读取、Issue/PR 既有功能仍可用；不写坏 DB/本地仓库。 |
| Redis 新缓存故障/错键污染 | 允许读取降级直连；确认 `github:tracker:app:*:labels`/`github:tracker:gh:*:labels` 按需清理 | 授权先于缓存且无负缓存，清理仅造成短时更多 GitHub 请求；不得清理非本功能键（`github:tracker:*:issues/pr*`、`session:queue`、结果键等）。 |
| 权限/限流导致 GitHub 上游拒绝 | 降低前端重试频率/使用 60s 缓存；检查 App 安装权限与限流窗口；必要时回滚前端部署 | 服务端已按 `GITHUB_SCOPE_INSUFFICIENT`/`GITHUB_RATE_LIMITED` 返回可读错误并保留旧数据与手输兜底；不自动重试风暴；不回退数据库。 |
| 误发现重大安全/泄露缺陷（token/上游响应体入日志、越权缓存/跨工作区读取） | 立即回滚 `agent-api`（及必要时 `controller-api`/`agent-web`）并按前缀清理 `github:tracker:*:labels` 缓存键 | 按事故流程排查日志脱敏/缓存键作用域/授权先于缓存；不要仅删除 Redis 键而保留有漏洞的服务版本；复核领域模型与本计划安全口径后重新发布。 |

### 7.3 监控告警

- **日志事件**（pino JSON，统一字段见 `contracts/observability.md`；不记录 token/请求头/响应体/标签描述正文/本地路径）：
  - `component: 'github-tracker'`：`event: 'github-tracker-read'`（成功，含 `resource:'labels'`、`userId`、`workspaceId`、`repoFullName`、`source`、`cacheHit`、`itemCount`、`truncated`、`durationMs`）与 `event: 'github-tracker-read-failed'`（失败，含 `resource:'labels'`、`code`、`durationMs`、`err`）；既有 Issue/PR 读取日志字段不变。
  - `component: 'github-tracker-relay'`（controller-api）：`label_list` 命令接收/非法载荷/控制器离线/结果写键/安全错误码；日志仅安全字段（`requestId`/`controllerId`/`action`/`code`/`durationMs`）。
  - `component: 'github-tracker-handler'`（agent-gear）：`label_list` 固定 argv 执行成功/失败、非法载荷、仓库 origin 不一致、超时/输出上限、错误分类；不打印完整 gh 输出/路径/token。
- **建议告警（基于既有日志/指标管道，不新增高基数指标通道）**：
  - `GITHUB_RATE_LIMITED` / `GITHUB_SCOPE_INSUFFICIENT` / `GITHUB_UPSTREAM_ERROR` 短时显著升高（关注 GitHub App 限流、安装权限被回收/变更、上游故障、旧控制器 `INVALID_PAYLOAD` 比例）。
  - `repoLabels` 缓存命中率异常下降（`cacheHit=false` 比例升高）或 `github:tracker` 标签回退失败率/超时升高（排查 Redis 可用性、controller-api/agent-gear 版本不一致、控制器离线、`gh` 未登录/未安装）。
  - `truncated=true` 比例、`itemCount=500` 命中情况（超大标签仓库是否触发上限提示与限流压力）；`GITHUB_VALIDATION_ERROR` 异常升高（排查前端参数/上下文成对传递）。
  - 日志中出现疑似 `token`/`Authorization`/上游响应体/私有仓库名异常暴露迹象（由既有日志审计/脱敏规则告警，按安全事件处理）。
- **排障面**：
  - GraphQL `repoLabels(repoFullName, refresh, controllerId, workingDirectoryId)` 直接观测 `items/source/fetchedAt/truncated` 与错误码/extensions（`managementUrl`/`retryAfterSeconds`）。
  - Redis `github:tracker:app:*:labels` / `github:tracker:gh:*:labels`（TTL/命中/来源隔离是否正确，是否混入不应共享用户数据）与 `github:tracker:{requestId}`（短时结果，读取后删除）。
  - `controller-api` `github:tracker` 转发/结果写入日志与控制器/agent-gear 版本、`gh` 可用性/登录态（既有探针）。
  - `tests/api` 与 `apps/agent-web` 错误态 UI：选择器内联错误/重试/授权链接、手动输入兜底与胶囊颜色映射是否按错误码降级。

### 7.4 环境变量清单

| 变量 | 默认值/缺省行为 | 作用域 | 说明 |
|---|---|---|---|
| **新增必需变量** | 无 | — | 本需求不新增任何必需/可选环境变量（无新配置迁移） |
| `GITHUB_API_BASE`（既有） | 默认 `https://api.github.com` | `servers/agent-api`（及既有测试 mock） | 标签 REST `GET /repos/{o}/{r}/labels`、只读 token 签发统一走既有 base；生产保持官方默认，测试可指向进程内 mock；**发布前确认未误配为测试地址** |
| `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_URL` / `GITHUB_SETUP_URL`（既有） | 既有配置 | `servers/agent-api` | GitHub App JWT / 安装回调配置；标签读取复用既有只读权限档案 token 签发，不新增权限配置；缺失时 App 通道不可用（已有行为，走 gh 回退或降级） |
| `GITHUB_TOKEN_ENCRYPTION_KEY`（既有） | 既有配置（生产不可用测试默认） | `servers/agent-api` | GitHub 账号 access token 加解密；不因本需求变更 |
| `MONGODB_URI` / `MONGODB_CONNECTION_STRING`（既有） | 既有配置 | `servers/agent-api`（共享 Mongo） | 读取授权快照/工作目录/控制器；无迁移/回填；不新增集合 |
| `REDIS_URI` / `REDIS_CONNECTION_STRING`（既有） | 既有配置 | `servers/agent-api` / `controller-api` | 既有缓存/结果键基础设施；新增 `:labels` 键沿用同实例，不需要新 Redis 实例/频道 |
| `INTERNAL_API_TOKEN`（既有，测试/内部） | 既有配置 | `agent-api`/`controller-api`/测试 | API 测试开户/团队夹具等内部鉴权；生产不变 |
| `GH` 运行时凭据/环境（本地/容器） | 既有 `gh` wrapper / 登录态 | 控制器宿主/agent-gear | 本地只读回退复用既有 `gh` 安装与登录态、项目级 token wrapper；**不新增 token env**，不在日志打印凭据；无 App 授权且无可用 `gh` 时降级 `GITHUB_GH_UNAVAILABLE` |

> 上线检查确认生产 `GITHUB_*`/`MONGODB_*`/`REDIS_*` 与既有配置无改动；`aspire/manifest/docker-compose.yaml` 与 `deploy/k8s/**` 无需因本需求追加配置键；云容器 worker 镜像无需新增 build-arg/env（只需保证自举/发布的 `agent-gear` 版本包含 `label_list` handler）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（实现必须以当前代码实际位置/签名为准）

| 事项 | 代码事实（当前分支 `cb9ba05f`） | 对实现的影响 |
|---|---|---|
| 上游产物与分支 | 当前分支 `feature/20270101-github-issue-label-filter`（HEAD `cb9ba05f`）已包含 PRD `docs/product/draft/20270101-github-issue-label-filter.md`、提案 `docs/engineering/proposals/20270101-feat-github-issue-label-filter.md` 与 5 份领域模型同步；工作区干净。 | 本计划与独立 API spec 直接追加到本分支/主 PR；不修改已评审 PRD/提案正文；以提案 §3 为下游契约/类型唯一输入口径。 |
| 契约现状 | `contracts/github.graphql` 已定义 `RepoIssueLabel { name, color, description }`、`GitHubTrackerSource`、`GitHubTrackerErrorCode`（含 `GITHUB_UPSTREAM_ERROR`，无 `GITHUB_REPO_NOT_FOUND`）与既有四个 Tracker 查询，**尚无** `RepoLabelList`/`repoLabels`；`contracts/agent-session-websocket.md` §3.31 请求载荷 `action` 仅列 `issue_list \| issue_detail \| pr_list \| pr_detail \| check_log`，结果 data 表无 `label_list`；`contracts/fixtures/github-tracker-protocol.json` 无 `label_list` 样例。 | 只追加 `RepoLabelList`/`repoLabels`、`label_list` 与 fixture 样例；不改既有枚举/错误码/action；`schemas/github.ts` 必须与契约字段/描述逐字镜像（双写守卫按 `print(field)` 逐字比较）。 |
| `github.ts` 只读能力 | `READ_REPO_TOKEN_PERMISSIONS`（line ~105）已含 `contents/issues/pull_requests/checks/actions: 'read'`（labels REST 由 `issues:read` 覆盖）；`readRepoTokenCache` 与写 `repoTokenCache` 独立；`readREST(accountId, repoFullName, urlPath, context, managementUrl)` 返回 `Response`（line ~1348）；`fetchRepoPullRequestsREST` 已示范 `response.headers.get('link')` + `/rel="next"/` 判 `hasMore`；`deriveManagementUrl` 已按 `User`/`Organization` 动态派生；**尚无** `fetchRepoLabelsREST`。 | 复用 `readREST`/`readToken` 与 `deriveManagementUrl`；新增 `fetchRepoLabelsREST` 仅走只读档案；不修改 `READ_REPO_TOKEN_PERMISSIONS`/写 token 缓存/写方法；不改既有 PR/Issue 读取行为。 |
| `github-tracker-service.ts` 现状 | `GhAction` 与 `GhErrorContext`（line ~60）为五 action；`trackerCacheKey` 资源 `kind` 为 `'issues' \| 'issue' \| 'prs' \| 'pr'`，后缀分支无 `labels`；`withCache`（line ~793）支持授权先于缓存/`refresh`/失败不覆盖/结构校验/Redis 降级，但 `emitSuccessLog`/`emitFailureLog` 无 `resource` 字段；`repoIssues` 等四个方法存在，无 `repoLabels`；`callGh` 统一发布 `session:command` 并轮询删除 `github:tracker:{requestId}`。 | 按既有 `withCache` 模式新增 `repoLabels`；扩展 `GhAction`/`kind`/日志可选 `resource`；复用 `callGh` 调度 `label_list`；不改既有方法行为/日志既有字段。 |
| `github-tracker-auth.ts` 现状 | `resolveTrackerAuthorization`（line ~257）已实现 App 优先（`resolveRepoReadAuthorization` 共享读可见账号 + `permissions.read`）、工作目录 `controllerId + workingDirectoryId` 成对 gh 回退（binding → `git:status` origin 归一 github.com，仓库不一致 `GITHUB_REPO_NOT_AUTHORIZED`）、无可见账号 `GITHUB_NOT_BOUND`；工作目录不可见/不属于控制器抛 `Working directory not found`；控制器离线/云容器非 `RUNNING` 抛 `GITHUB_GH_UNAVAILABLE`；会话上下文为内部 `sessionId` 参数。 | `repoLabels` 复用 `resolveAuth` 且不传 `sessionId`（契约不暴露会话上下文）；授权先于缓存天然满足；无需改 auth 源码；API 测试覆盖未授权不触达上游/不读写缓存。 |
| `github-tracker-errors.ts` 现状 | `mapGhResultCode` 的 `context` 联合为五 action + generic；`GH_NOT_FOUND` 在 `issue_detail`/`pr_detail` 之外映射 `GITHUB_REPO_NOT_AUTHORIZED`；`GH_UNAVAILABLE→GITHUB_GH_UNAVAILABLE`、`GH_SCOPE_INSUFFICIENT→GITHUB_SCOPE_INSUFFICIENT`、`GH_RATE_LIMITED→GITHUB_RATE_LIMITED`（透传 `retryAfterSeconds`）、`INVALID_PAYLOAD→GITHUB_UPSTREAM_ERROR`；`normalizeGitHubHttpError` 已处理 429/403 rate limit/403/422/404/5xx。 | 仅扩展 `context` 联合类型；不新增错误码/文案；保证 `label_list` 的 `GH_NOT_FOUND` 走仓库级 `GITHUB_REPO_NOT_AUTHORIZED`（不做 Issue/PR 语义映射）。 |
| `controller-api` 现状 | `GitHubTrackerRelayService` `ACTIONS`（line ~8）为五 action；`ALLOWED_KEYS` 含 `action/path/repoFullName/number/state/labels/page/perPage/checkRunId/jobId/runId`；`validateTrackerPayload` 按 action 校验 `number`/`check_log` 条件字段，`label_list` 不在白名单时返回 `INVALID_PAYLOAD`；结果键 `github:tracker:{requestId}` EX 60 与 1 MiB 结果上限已实现；`handleTrackerResult` 由 `socketio.ts:1111` 接线；`index.ts` 已 `start(io)`；`session-command.ts:139` `SessionCommandPayload.action` 联合缺 `'label_list'`，路由分支 `github:tracker`（line ~564）透传白名单字段。 | `ACTIONS` 追加 `label_list` 且 `ALLOWED_KEYS` 不变；`SessionCommandPayload.action` 追加 `'label_list'`；无需改 `socketio.ts`/`index.ts`/结果净化逻辑；共享 fixture 需同步。 |
| `agent-gear` 现状 | `packages/agent-controller/src/github-tracker-handler.ts` `ACTIONS`（line ~9）为五 action，`ALLOWED_KEYS` 已含 `type/requestId/controllerId/path/action/repoFullName/number/state/labels/page/perPage/checkRunId/jobId/runId/_meta`；`defaultRunFile` 使用 `execFile('gh', args, { cwd, timeout: 10_000, maxBuffer: 1 MiB })`；`assertRepoMatchesPath` 执行 `git remote get-url origin`；`classifyGhError` 已覆盖 `ENOENT/超时→GH_UNAVAILABLE`、401→`GH_UNAVAILABLE`、403/scope→`GH_SCOPE_INSUFFICIENT`、429→`GH_RATE_LIMITED`、404→`GH_NOT_FOUND`；`socketio-client.ts:2457` 已通用分发 `github:tracker`。 | 仅追加 `ACTIONS` 与 `case 'label_list'`/`handleLabelList`（固定 argv、解析归一/切片、错误沿用分类）；不新增载荷字段/不改 `execFile` 安全约束/socket 接线；结果形态与 fixture 一致。 |
| `agent-web` 现状 | `GitHubTrackerPanel.tsx` 当前用 `Input`（`data-testid="github-label-input"`）+ Button（`github-label-add`）+ `labelDraft`/`labelError`，`addLabel` 用 `value.length > 50` 与 `!labels.includes(value)`（大小写敏感），`removeLabel` 用 `!==`；已有 `contextVariables(source, context)`（GH_CLI + context 才传成对上下文）、`REPO_ISSUES` 等查询与 `cache-and-network`/`notifyOnNetworkStatusChange:false` 模式；未引入 `Popover`。`lib/github-tracker.ts` `parseGitHubTrackerSearchParams` 用 `entry.length <= 50` 与大小写敏感 `new Set`。`lib/github-tracker-errors.ts` 已覆盖全部错误码中文文案/管理链接/限流秒数。`GitHubIssueDetail.tsx` 本地 `labelDotColor` 校验 6 位十六进制。 | 替换输入区为 `GitHubLabelSelector`（Popover）；将长度与去重口径统一为 Unicode code point 与大小写不敏感；复用 `contextVariables` 与既有错误文案/管理链接 helper；未打开选择器前不发起 `REPO_LABELS`；`repoIssues` 列表查询的 `labels` 变量仍由 URL 驱动并保持 AND 语义；既有 `github-label-input`/`github-label-add` 测试需随新交互更新（不得删断言）。 |
| `PopoverContent` 与有效视口 | `apps/agent-web/src/components/ui/popover.tsx` 定位使用 `window.innerWidth`/`window.innerHeight`（line ~117~118），未读取 `--app-viewport-height`/`--app-viewport-offset-top`；`ViewportHeightSync.tsx` 是 `visualViewport` 唯一消费者，经 `lib/viewport-height.ts` 的 `applyViewportOverride`/`clearViewportOverride` 写入根 CSS 变量，但当前无变更事件；`src/test/browser/layout.ts` 提供 `setAppViewportOverride`/`expectElementWithinAppViewport`/`expectNoHorizontalOverflow`；`overlay-business-viewport.browser.test.tsx` 已示范有效视口用例。 | 改造 `PopoverContent` 消费 CSS 变量并在有效视口内 clamp/限高；由 `ViewportHeightSync`/viewport helper 派发 `app-viewport-frame-change` 事件（不新增 `visualViewport` 消费者）；标签列表用 `max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))]` 与内部滚动；L2 browser 以 `setAppViewportOverride` 验证软键盘场景。 |
| 测试基线现状 | 无 `tests/e2e/src/github-tracker.spec.ts`；`tests/api` 已有 `github-tracker.test.ts`（API-GH1~24）与 `github-tracker-support.ts`、`mock-github-server.ts`（已支持 GraphQL issues/PR、REST pulls/comments/check-runs/job logs，**无** `/labels` REST 路由与 `REPO_LABELS` 文档）；`GitHubTrackerPanel.test.tsx` 现有标签用例依赖旧输入框 `github-label-input`/`github-label-add`；`GitHubTrackerPage.browser.test.tsx` 已 mock `REPO_ISSUES`/`REPO_ISSUE_DETAIL`/`WORKING_DIRECTORY_GITHUB_REPO` 等查询。 | 新增 `github-tracker-labels.test.ts` 与 mock/support 扩展（不改既有 API-GH 断言）；前端测试需新增/更新 `REPO_LABELS` mock 与新交互断言；不新增 E2E spec，仅跑既有相关回归。 |
| 数据库/环境/领域模型 | 当前分支无新增模型/迁移/配置改动；提案与 PRD 明确不落库、无新 env/错误码/集合；上游已同步 5 份 `docs/knowledges/domain` 文档（A0 两篇、术语表、上下文地图、领域模型库索引）。 | 零 DB 迁移/零新 env/零新错误码/零新依赖；领域模型沿用上游同步，若代码事实与领域模型不一致则回写修正。 |

### 8.2 计划期裁决（评审通过后待确认事项与实现口径）

1. **采纳审核待确认 1 — 全链路统一 Unicode 字符数口径与大小写不敏感去重**：
   - 标签长度（名称校验/筛选参数）统一按 Unicode code point 计数：`Array.from(trimmed).length <= 50`（后端 `validateLabels`/`normalizeRepoLabelList`、controller-api/agent-gear 白名单、前端 `labelCharLength`/`parseGitHubTrackerSearchParams`）；前端替换 `value.length > 50`，避免 Emoji（UTF-16 长度更大）导致前后端边界不一致。
   - 去重/选中/取消/移除/颜色查找全部大小写不敏感：`parseGitHubTrackerSearchParams` 按首次出现保留、`Set` 以 lower-case 判重；`applyFilterLabelToggle`/`removeLabel`/`isLabelSelected` 与颜色 lookup 均使用 `labelNameKey`（lower-case），确保深链 `?labels=BUG` 在列表中识别 `bug` 选中态、可取消并移除对应胶囊；重复选择 `Bug`/`bug` 不报错不重复添加。
2. **采纳审核待确认 2 — 移动端软键盘与有效视口浮层适配**：
   - `PopoverContent` 读取根 CSS 变量 `--app-viewport-height`/`--app-viewport-offset-top`（缺失时回退 `window.innerHeight`/`0`）并将浮层定位/翻转/限高约束在有效视口帧内；`ViewportHeightSync`/`viewport-height.ts` 在覆盖值变化时派发 `app-viewport-frame-change` 事件供浮层重算（有效视口 API 仍仅由 `ViewportHeightSync` 消费，不新增消费者）。
   - `PopoverContent`、`viewport-height.ts` 等 `ViewportHeightSync.tsx` 之外源码的代码与注释均不得出现被 `viewport-standards.test.ts` T-CSC-L1-1 裸字符串扫描的敏感标识（`visualViewport` 字样），避免 L1 守卫误报。
   - 标签选择器列表最大高度使用 `max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))]`（禁止静态 `<n>vh`），列表内部滚动；L2 Vitest Browser Mode 用 `setAppViewportOverride({heightPx:480, offsetTopPx:40})` 验证浮层/搜索框/可见列表位于有效视口内、无横向溢出与焦点保持；因 `setAppViewportOverride` 直接写根样式不经过 `applyViewportOverride`，若扩展「已打开后动态收缩视口」用例需在测试/helper 同步派发 `app-viewport-frame-change`（当前先注入再打开可命中 `useLayoutEffect`）。
3. **采纳审核待确认 3（可选增强）— 选择器未加载前与关闭后的胶囊颜色兜底**：
   - 颜色映射优先级：面板状态中当前 `scopeKey`（`repo/source/context`）匹配的最近一次成功 `repoLabels` 权威快照（**关闭浮层后 `skip` 变真、`labelQuery.data` 回落时仍保留，解决关闭浮层后无列表场景胶囊变灰问题**）→ 已加载 `repoIssues` 当前项 `issue.labels`（按名称大小写不敏感回退，零额外请求）→ 中性色圆点；无匹配/非法色值均回退中性色。切换仓库/来源/上下文时快照失效（`scopeKey` 不匹配即不读取/清空）。该增强不改变「按需加载标签列表、未打开选择器不发 `repoLabels` 请求」口径，`repoLabels` 成功加载后以权威结果更新快照；实现与测试覆盖（`repoLabelSnapshot` + `buildLabelLookupFromIssues`，单测断言关闭浮层/列表为空/多标签 AND 无结果时胶囊颜色不丢失）。
4. **采纳审核待确认 4 — 保持 URL `labels` 逗号深链格式兼容**：
   - `serializeGitHubTrackerSearchParams` 继续使用逗号拼接 `labels`，`parseGitHubTrackerSearchParams` 继续兼容 `labels` 与 `label` 参数；名称含逗号的极少数标签无法经 URL 无损表达为既有边界，本期不改变深链格式、不新增参数（与 PRD「既有深链格式保持兼容」一致），可在注释/测试中记录该已知边界。
5. **采纳审核待确认 5 — `session-command.ts` 联合类型与工程文档承接**：
   - `servers/controller-api/src/services/session-command.ts` `SessionCommandPayload.action` 联合类型追加 `'label_list'`（除 `github-tracker-service.ts` `ACTIONS` 白名单外的第二处显式类型定义），并补路由测试。
   - `docs/engineering/AGENTS.md` 不追加功能细目/手工清单（遵守仓库「保持 AGENTS.md 精简」规范）；本计划 §3（文件级影响面）与 §5（L1–L4 测试策略与矩阵）承接审核建议的下游信息。
6. **统一归一与截断实现口径（结合提案 §3.1/§5.2）**：
   - 名称：trim 后非空且 `≤50` Unicode 字符，否则丢弃；颜色：去可选前导 `#` 后匹配 `^[0-9a-fA-F]{6}$` 保存小写，否则 `null`；描述：trim 后非空保留，超过 200 Unicode 字符使用 `…（已截断）` 截断且总长 ≤200 code point，空/非字符串为 `null`；大小写不敏感去重保留首次，名称升序稳定排序，最多保留 500 项；`truncated = upstreamHint || 去重后总数 > 500`。
   - App 通道：固定 `per_page=100`，最多 5 页；当前页 `<100` 或 `Link` 无 `rel="next"` 提前结束；第 5 页仍含 next 置 `truncated=true`；错误统一经 `normalizeGitHubHttpError`。gh 通道：固定 argv `gh label list --repo <repo> --limit 501 --json name,color,description --sort name --order asc`，`rawRows.length > 500` 置 `truncated=true`；agent-gear 与 agent-api 双侧同口径归一/截断（防御性一致）。
   - 日志沿用 pino 结构化字段并补 `resource: 'labels'`；不记录 token/请求头/上游响应体/描述正文/内部路径。
7. **`repoLabels` 上下文与错误口径**：
   - 仅接受工作目录上下文成对参数 `controllerId + workingDirectoryId`（或两者省略走 App / 未绑定拒绝）；不支持会话上下文；不成对或非法 `repoFullName` 返回 `GITHUB_VALIDATION_ERROR` 且不触达上游/缓存。
   - 未授权/仓库不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED`；无任何可见 GitHub 账号且无可用工作目录上下文 `GITHUB_NOT_BOUND`；工作目录不可见/不属于控制器统一 `Working directory not found`（沿用既有 resolver 安全错误映射）；不新增错误码。
   - 旧控制器/中继不支持 `label_list` 返回 `INVALID_PAYLOAD` → `GITHUB_UPSTREAM_ERROR`；前端仅标签列表错误降级（错误+重试+手动输入兜底），不清空已选筛选/Issue 列表，不阻断既有 `repoIssues` 等查询。
8. **前端交互歧义裁决（PRD 功能点 2~4）**：
   - 列表项点击与搜索框 Enter：精确匹配仓库已有标签名（大小写不敏感）时执行**切换**（已选→取消，未选→添加，受 10/50 校验）；输入非空且无精确匹配时 Enter/「添加自定义标签」执行自定义添加（空白忽略无错误；超 50 字符提示并保留输入；已选 10 个提示且不改筛选；自定义标签与已有筛选大小写不敏感同名时保持已有筛选不重复添加、清空输入）。
   - 移除操作（胶囊移除/点击已选列表项）不受 10 个上限限制；达到上限仍可浏览/搜索/移除；错误/加载/空态下搜索框始终挂载、不丢输入与焦点；关闭浮层清空搜索词、保留已选筛选与 Apollo 缓存，重新打开可获取更新（`cache-and-network` + 服务端 60s 缓存兜底）。
   - 只读角色/只读工作区及 PR 页签：标签选择器仅在 Issues 页签渲染且不因 `readOnly` 禁用；`source`/`fetchedAt` 可不在选择器展示（保留读模型字段），来源仍由页面既有来源标注展示。
9. **测试实现边界**：
   - `tests/api` 覆盖 `API-LBL1~10`（公开 GraphQL + DB/Redis 可观察结果 + fake controller 协议）；agent-gear 固定 argv/execFile 无 shell/10s/1 MiB/归一细节、Redis 读写故障降级、缓存结构丢弃、`PopoverContent` 视觉细节由对应单元测试/浏览器测试锁定；不新增真实 GitHub/K8s/LLM 依赖；不修改既有测试断言适配新实现（仅前端旧输入框用例按新交互重写并保留行为断言）。
10. **范围与文档收口裁决**：
    - `admin-api`、`cloud-controller`、`admin-web`、`aspire/**`、`deploy/**`、DB 迁移/环境变量/依赖包零改动；`docs/engineering/AGENTS.md` 零改动；上游 5 份领域模型文档沿用同步，发现代码事实不一致时以代码为准回写修正并列入 PR 描述。
    - 返工提交同步更新主 PR #985 描述，列出实现方案与独立 API 集成测试 spec 路径及受影响领域模型文档（`docs/product`/`proposals` 上游文档不修改）。
11. **返工修订摘要（本轮审核阻断项与待确认建议）**：
    - 修正 API spec：`API-LBL9` ② 为 B 绑定仅授权 `other/repo` 的账号夹具验证未授权目标仓库统一 `GITHUB_REPO_NOT_AUTHORIZED`，并拆出无账号用户 B0 单独断言 `GITHUB_NOT_BOUND`；`API-LBL4` ④ 移除「两者均空串 → `GITHUB_VALIDATION_ERROR`」，改为单边提供（含另一侧空串）校验并明确双空串等价于未提供；`API-LBL10` ② 修正大小写 AND/单标签断言（`['BUG','P1']` → 仅 #1；`['BUG']` → #1/#2）。
    - 修正方案：`GitHubTrackerPanel.tsx` 保留首次打开前 `skip: true`，但新增按 `repo/source/context` 作用域保存最近成功 `repoLabels` 的权威颜色快照，关闭浮层后胶囊颜色不丢失；同步单测/验收断言。
    - 采纳待确认建议：`PopoverContent` 等源码避免 `visualViewport` 字样触发 L1 守卫；`API-LBL3` 在 `refresh` 前 `sleep(20)` 跨越毫秒边界；`API-LBL5` 先预热只读 token 缓存（或按路径定向失败注入）避免 `failNext*` 命中 token 端点；记录 `setAppViewportOverride` 动态场景需派发 `app-viewport-frame-change`；同步更新 PR #985 描述。

## 9. 验收 checklist

### 9.1 契约与静态防线

- [ ] `contracts/github.graphql` 追加 `RepoLabelList` 与 `repoLabels`（复用 `RepoIssueLabel`/`GitHubTrackerSource`，字段/描述/默认值与提案 §3.1 一致），无新增错误码/枚举值、无 `GITHUB_REPO_NOT_FOUND`、无破坏性变更。
- [ ] `contracts/agent-session-websocket.md` §3.31 已更新 `label_list` 只读动作（请求白名单不新增字段、固定 argv、结果 shape `{items, truncated}`、中继结果键 EX 60）；`contracts/fixtures/github-tracker-protocol.json` 包含 `label_list` 请求/结果/fixed argv 并被 controller-api、agent-gear、tests/api 共用。
- [ ] `servers/agent-api/src/graphql/schemas/github.ts` 与契约逐字段镜像，`schemas/github.test.ts` 双写守卫通过；`resolvers/index.ts` 无遗漏合并键（审计结论成立）。
- [ ] `apps/agent-web` 执行 `graphql:codegen` 后生成物已提交且 `graphql:check` + `build`（`tsc -b`）零错误；`lint` 通过；`apps/admin-web` 生成物无变化。

### 9.2 后端（agent-api / controller-api / agent-gear）

- [ ] `github-tracker-labels.ts` 纯归一：空/空白/超 50 Unicode 字符（含 Emoji 代理对）名丢弃；颜色去 `#`/6 位十六进制小写/非法→`null`；描述 trim/空→`null`/≤200 code point 截断带标注且不切裂 Emoji；大小写不敏感去重保留首次；名称升序稳定；≤500 且 `truncated` 判定正确；`hasNextLinkHeader` 覆盖多段/大小写。
- [ ] `github.ts` `fetchRepoLabelsREST`：仅使用既有只读权限档案 token（`issues: read` 已覆盖、不触碰写 token 缓存/写方法）；固定 `per_page=100&page=1..5`；`Link` `rel="next"` 判定、短页提前结束、第 5 页 next → `truncated=true`；非法 JSON/404/403/422/429/403 rate limit/5xx 映射正确且不泄露上游响应体/token；`managementUrl`/`retryAfterSeconds` 透传。
- [ ] `repoLabels` 服务：参数校验（`repoFullName` 非法、上下文不成对 → `GITHUB_VALIDATION_ERROR` 且不触达上游/缓存）；授权先于缓存；App/gh 双通道统一归一；App 缓存键 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels` / gh 键 `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels`（TTL 60s、来源隔离不互通、gh 不跨用户/控制器/目录共享）；`refresh:true` 穿透并更新 `fetchedAt`；失败不覆盖旧缓存、无负缓存；缓存结构非法丢弃重拉；Redis 异常降级直连；日志 `resource:'labels'` + `itemCount`/`truncated`/`cacheHit`/`durationMs` 且无 token/描述正文/响应体。
- [ ] `repoLabels` 授权与错误：未认证 `Not authenticated`；未绑定 `GITHUB_NOT_BOUND`；未授权/不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED`；权限不足 `GITHUB_SCOPE_INSUFFICIENT`（保留 `managementUrl`，不写 `managementUrl` 到持久化模型）；限流 `GITHUB_RATE_LIMITED`（尽量带 `retryAfterSeconds`）；本地 gh 不可用/超时 `GITHUB_GH_UNAVAILABLE`；旧控制器/中继 `INVALID_PAYLOAD` → `GITHUB_UPSTREAM_ERROR`；只读角色/只读工作区可读；`resolvers/github.ts` 薄层错误映射保持 extensions。
- [ ] `controller-api`：`ACTIONS` 包含 `label_list`、`ALLOWED_KEYS` 不变、未知字段/非法载荷即时 `INVALID_PAYLOAD`；控制器缺失/离线/未注入 io 即时 `GH_UNAVAILABLE`；结果键 `github:tracker:{requestId}` EX 60 与结果净化不变；`SessionCommandPayload.action` 联合类型含 `'label_list'`；`socketio.ts`/`index.ts` 已有接线经审计无需改动。
- [ ] `agent-gear`：`handleLabelList` 固定 argv 逐字 `gh label list --repo <repo> --limit 501 --json name,color,description --sort name --order asc`、`execFile` 无 shell、cwd/timeout 10s/maxBuffer 1 MiB；先校验 `git remote get-url origin` 仓库一致（不一致/非 github → `INVALID_PAYLOAD` 不执行）；解析数组过滤/归一/去重/排序/≤500/`truncated`（501→true、500→false）；非法 JSON→`GH_UNAVAILABLE`；错误分类安全文案且不透传 stdout/stderr/token/路径；不落盘/不写 GitHub。
- [ ] 无新增 `console`（`no-console` 守卫全部通过）；pino 日志按 `component` 记录安全字段，错误进 `err`；`pnpm --dir servers/agent-api run build && test`、`controller-api`、`packages/agent-controller` 全部通过；`admin-api`/`cloud-controller` 零改动确认。

### 9.3 前端（agent-web）

- [ ] `REPO_LABELS` 操作与 L1 生成类型一致；标签列表仅在选择器首次打开/重新打开时按需加载（`skip` 初始为真），不增加 Issues 首屏与 `repoIssues` 请求负担；`source/cached` 语义正确（`cache-and-network` + `notifyOnNetworkStatusChange:false`）。
- [ ] `GitHubLabelSelector`：触发按钮「添加标签」+展开标识；Popover 内容包含始终挂载的搜索框；列表按名称升序展示颜色点（非法色/缺色中性）、名称、描述（空不占位）、已选勾选/选中样式 + `aria-pressed`；搜索按名称/描述大小写不敏感包含过滤、清空恢复、无匹配展示空态与自定义添加项、回车切换精确匹配的已有标签/添加自定义标签（空白忽略、超 50 Unicode 字符提示且保留输入、10 上限提示不改筛选、自定义重复大小写不敏感不重复添加）；加载骨架/空仓库空态/截断提示/错误内联+重试+权限管理链接/旧控制器降级文案齐全；异常时浮层不关闭、搜索框不卸载不丢输入/焦点、手动输入仍可用、不清空已选筛选与 Issue 列表。
- [ ] 筛选胶囊：每个已选标签展示颜色圆点（当前 `repo/source/context` 作用域最近成功 `repoLabels` 权威快照（关闭浮层后仍保留）→ 已加载 Issue 标签 fallback → 中性色）+ 名称截断 + `title` 完整名 + 移除按钮可访问名称；移除同步取消选择器选中态并重新筛选；大小写不敏感匹配/移除（`?labels=BUG` 识别 `bug`）；胶囊行自然换行无横向溢出、长名称不撑破；选择器选中态与胶囊双向同步；关闭浮层后（含所选标签不在当前列表/多标签 AND 结果为空）胶囊颜色不丢失。
- [ ] 既有筛选语义零回归：多标签 AND、10 上限、50 Unicode 字符校验、状态筛选、分页/刷新/深链 `labels`（逗号格式）恢复、URL 更新、Issue/PR 列表与详情、PR 反馈与只读角色行为不变；选择器仅 Issues 页签；只读角色/工作区可正常打开/搜索/切换/移除。
- [ ] 有效视口与移动端：`PopoverContent` 消费 `--app-viewport-height`/`--app-viewport-offset-top` 并在软键盘模拟下保持浮层在有效视口内；标签列表 `max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))]` 内部滚动（无静态 `vh`）；375px 窄视口无横向溢出、长名称/超长无空格描述不撑破、亮/暗主题可读（颜色仅辅助，选中/错误有文字/图标/样式区分）；键盘可打开/搜索/上下移动/确认/关闭，焦点可见、无障碍名称完整。
- [ ] `ui-ux-standards.test.ts`/`viewport-standards.test.ts` 通过；无 `<12px` 微字号、无硬编码散乱色值/原生 Emoji、无 `h-screen` 等静态高度；`pnpm --dir apps/agent-web run graphql:check && build && lint && test:unit && test:browser` 全通过；`apps/admin-web` 既有 build/test 回归通过（零改动确认）。

### 9.4 测试与上线收口

- [ ] 独立 API 集成测试 spec `docs/engineering/plan/20270101-feat-github-issue-label-filter-api-spec.md` 与落地 `tests/api/src/agent-api/github-tracker-labels.test.ts`（`API-LBL1~10`）一致，在 Aspire 环境串行运行全绿；`github-tracker-support.ts`/`mock-github-server.ts` 扩展已提交且复用既有 support/fixture，不新增第二套协议 mock。
- [ ] 既有 API 回归（`github-tracker`/`github*`/`session*`/`multi-tenant`/`schema-index-invariants`/`workflow*` 等）全部通过；**API 与 E2E 未并行同一套服务**；`tests/e2e` `typecheck` 与既有相关回归通过；未新增 E2E spec、未把纯 UI/后端分支上浮 E2E。
- [ ] 领域模型影响核对：`docs/knowledges/domain` 5 份文档与最终契约/实现一致（`RepoLabelList`、`:labels` 键、`label_list` 固定 argv、`truncated` 非错误、旧控制器降级、不落库/无新错误码）；无不一致或已按代码事实回写修正；PR 描述列出受影响领域模型文档。
- [ ] 上线单核对：无 DB 迁移/回填/新集合/新索引、无新增必需 env/依赖/端口/频道；发布顺序 `controller-api`+`agent-gear` → `agent-api` → `agent-web`；回滚步骤、监控告警事件与排障面、环境变量清单齐全；`admin-api`/`cloud-controller`/`admin-web`/`aspire`/`deploy` 零改动确认；本实现方案与 API spec 已提交到主分支并随主 PR #985 更新（PR 描述列出实现方案/API spec 路径与受影响领域模型文档）。

## 10. 相关文档

- 产品方案（PRD）：[[../../product/draft/20270101-github-issue-label-filter.md]]
- 技术方案（proposal）：[[../proposals/20270101-feat-github-issue-label-filter.md]]
- 独立 API 集成测试 spec：[[20270101-feat-github-issue-label-filter-api-spec.md]]
- 契约：`contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`
- 领域模型：
  - [[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]]
  - [[../../knowledges/domain/A0-GitHub集成/01-聚合与实体.md]]
  - [[../../knowledges/domain/01-通用语言-术语表.md]]
  - [[../../knowledges/domain/02-上下文地图.md]]
  - [[../../knowledges/domain/00-领域模型库-索引.md]]
- 相关工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]、[[AGENTS.md]]
- 既有相关方案：[[20261224-feat-in-app-github-issue-pr-panel.md]]（应用内 Issue/PR 面板、Tracker 只读双通道与来源隔离缓存）
- 关联 Issue：[Deliay/z-agent-gear#949](https://github.com/Deliay/z-agent-gear/issues/949)、[Deliay/z-agent-gear#892](https://github.com/Deliay/z-agent-gear/issues/892)

