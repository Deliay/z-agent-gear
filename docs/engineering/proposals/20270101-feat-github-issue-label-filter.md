---
description: 站内 GitHub Issue 标签筛选支持浏览仓库已有标签技术提案（Issue #949）：新增 repoLabels 只读派生查询（App 只读 REST / gh 只读 label_list 双通道）、来源隔离缓存与截断归一，前端标签选择器（搜索/多选/颜色徽章/手输兜底与降级）
type: Permanent
---

# 站内浏览 Issue 标签筛选支持仓库已有标签 - 技术提案

**功能名称**: 站内 GitHub Issue 标签筛选——仓库已有标签浏览与选择
**关联 PRD**: [[../../product/draft/20270101-github-issue-label-filter.md]]
**关联 Issue**: [Deliay/z-agent-gear#949](https://github.com/Deliay/z-agent-gear/issues/949)（联动 #892 应用内 Issue/PR 面板）
**技术提案版本**: v1.0
**创建日期**: 2027-01-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270101-github-issue-label-filter`
**领域模型影响**: 更新 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一分支、同一 PR 提交）

> **节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 核心机制 / 决策 / 非功能），不写实现步骤、任务拆解、测试矩阵、上线单与文件级改动；这些由下游「实现方案」节点负责。§3 为下游更新 `contracts/` 与类型定义的唯一输入口径。

## 1. 概述

### 1.1 背景

站内「Issues & PRs」视图（Issue #892 方案）已具备只读 GitHub Tracker 读模型与双通道读取体系：`workingDirectoryGitHubRepo` 解析工作目录仓库，`repoIssues` / `repoIssueDetail` / `repoPullRequests` / `repoPullRequestDetail` 经 GitHub App 只读 token（REST v3 + GraphQL v4）或控制器只读 `gh` 回退（`github:tracker` 命令族）读取，按来源隔离 Redis 短缓存，并以统一错误码与权限边界返回。

当前缺口（按代码事实）：

| 层级 | 现状 | 缺口 |
|---|---|---|
| 契约 | `contracts/github.graphql` 已定义 `RepoIssueLabel { name, color, description }`，但没有仓库标签列表查询；`contracts/agent-session-websocket.md` §3.31 的 `github:tracker` action 仅含 `issue_list` / `issue_detail` / `pr_list` / `pr_detail` / `check_log` | 无 `repoLabels` 查询与 `RepoLabelList` 读模型；无 `label_list` 只读动作 |
| `servers/agent-api` | `github.ts` 有 `ensureIssueLabel` / `deleteIssueLabel`（写入用途，使用写 token）；Tracker 只读客户端有 `fetchRepoIssuesGraphQL` / `fetchRepoIssueDetail` / `fetchRepoPullRequestsREST` / `fetchRepoPullRequestDetail`；`GitHubTrackerService` 负责授权解析、缓存、归一 | 缺少经只读 token 读取仓库标签列表（分页/上限/归一）的能力，缺少 `repoLabels` 服务方法与缓存键 |
| `servers/controller-api` + `packages/agent-controller` | `github:tracker` 中继与控制器 handler 白名单覆盖 Issue/PR/Check 日志 | 不支持 `label_list` 动作，无法在本地 `gh` 回退来源读取仓库标签 |
| `apps/agent-web` | `GitHubTrackerPanel` Issues 筛选栏仅提供纯文本输入框 +「添加标签」按钮；`GitHubIssueDetail` 已用颜色圆点 + 名称展示 Issue 标签 | 无仓库标签查询操作、无搜索/浏览/多选选择器、筛选胶囊无颜色标识、无列表加载/失败降级 |

### 1.2 目标

1. 契约层新增 `repoLabels` 只读查询与 `RepoLabelList`（复用 `RepoIssueLabel`），声明来源、获取时间与截断标记；扩展 `github:tracker` 只读动作 `label_list`。
2. 后端复用既有 Tracker 授权解析与来源隔离缓存，实现 App 只读 REST `/repos/{owner}/{repo}/labels` 与本地 `gh label list` 双通道读取、归一、上限与截断、错误码映射；不新增集合/迁移/环境变量。
3. 前端在 Issues 筛选栏提供按需加载的标签选择器：搜索过滤（名称/描述）、多选/取消、颜色徽章与描述展示、已选手输兜底、加载/空/错误/未授权/截断降级；筛选胶囊展示颜色并可移除，与选择器状态同步；保持 URL 深链筛选与既有 AND/上限/长度语义。
4. 全链路满足既有安全边界：只读访问、授权先于缓存、App/gh 来源隔离、不泄露 token/原始响应/仓库存在性；可观测日志沿用 Tracker 结构化口径。

### 1.3 范围

**在范围内**：

- `contracts/github.graphql` 增量查询 `repoLabels` 与类型 `RepoLabelList`；`contracts/agent-session-websocket.md` §3.31 `label_list` 动作与结果形态；协议夹具扩充。
- `agent-api`：只读标签列表获取（REST 分页上限 / gh 命令回退归一）、`GitHubTrackerService.repoLabels`、来源隔离缓存、错误映射、日志。
- `controller-api` 与 `agent-controller`：`github:tracker` 中继与执行侧 `label_list` 白名单、固定 argv `gh label list`、结果归一与截断。
- `agent-web`：仓库标签查询与类型生成、标签选择器（搜索、浏览、多选、手输兜底、颜色徽章、状态与降级）、筛选胶囊颜色化、与 `GitHubTrackerPanel` 的状态联动。
- 领域模型同步（A0 GitHub 集成上下文、术语表、上下文地图、索引）。

**不在范围内**：

- 写回 GitHub 的标签创建/编辑/删除/给 Issue 打标签；Issue 联动标签配置（`ensureIssueLabel` / `deleteIssueLabel`）行为不变。
- 服务端按标签分页/搜索仓库标签（标签列表采用单次有界拉取 + 前端本地过滤）。
- 新增数据库集合、字段、迁移、后台任务或 SSE 频道；新增错误码枚举。
- 其他托管平台（GitLab / Bitbucket / GitHub Enterprise Server）；仍仅 `github.com`。
- 任务拆解、测试矩阵、上线单、文件级改动与代码级实现细节（下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart LR
    subgraph Web["agent-web（Issues & PRs 视图）"]
        CSV["标签选择器组件<br/>搜索/多选/颜色徽章/手输兜底"]
        Panel["GitHubTrackerPanel<br/>筛选栏胶囊 + 状态同步"]
        CacheA["Apollo Client 查询缓存"]
        CSV --> Panel --> CacheA
    end

    subgraph API["agent-api"]
        Resolver["GraphQL Resolver<br/>repoLabels（薄层错误映射）"]
        Tracker["GitHubTrackerService<br/>repoLabels / 授权解析 / 缓存 / 归一"]
        Auth["resolveTrackerAuthorization<br/>App 授权快照 / 工作目录 gh 上下文"]
        GhSvc["github.ts 只读客户端<br/>fetchRepoLabels（REST labels）"]
        Resolver --> Tracker
        Tracker --> Auth
        Tracker --> GhSvc
    end

    subgraph Infra["基础设施"]
        Redis[("Redis<br/>github:tracker:app|gh:*:labels")]
        GH["GitHub REST API<br/>GET /repos/{o}/{r}/labels"]
    end

    subgraph Exec["控制器执行侧（本地 gh 回退）"]
        Relay["controller-api<br/>github:tracker 中继"]
        Handler["agent-controller<br/>github:tracker handler label_list"]
        GhCLI["gh label list（固定 argv）"]
        Relay --> Handler --> GhCLI
    end

    CacheA -->|"repoLabels(repoFullName, refresh?, controllerId?, workingDirectoryId?)"| Resolver
    Tracker -->|授权先于缓存| Auth
    Tracker -->|"读/写缓存（60s，refresh 跳过读）"| Redis
    GhSvc -->|只读 token| GH
    Tracker -->|"GH_CLI: session:command github:tracker"| Relay
    Handler -.->|"github:tracker:result → Redis github:tracker:{requestId}"| Tracker
    Panel -->|"repoIssues(labels, ...)"| API
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/github.graphql`）、Markdown 协议契约（`contracts/agent-session-websocket.md`） | 仅追加式变更，保持旧客户端与旧控制器兼容 |
| 前端 | React 19 + TypeScript strict + Apollo Client + Tailwind CSS v4 + 既有 `Popover` 原语 | 复用既有 UI 原语与样式 Token；不引入新依赖 |
| 后端 | Node.js + TypeScript strict + GraphQL-Yoga + Express | `GitHubTrackerService` 统一负责授权、缓存、归一、错误映射 |
| 控制器 | `controller-api`（Redis pub/sub 结果键中转）+ `agent-controller`（`execFile('gh', argv)` 固定参数） | 复用既有只读 `github:tracker` 命令族与 `gh` wrapper 令牌纪律 |
| 缓存 | Redis（现有实例） | 标签列表缓存 60s，来源隔离键前缀复用既有命名空间 |
| 存储 | 无新增存储 | 标签列表为只读派生模型，不落 Mongo、无迁移 |

### 2.3 模块划分

```mermaid
flowchart TD
    Contract["契约层<br/>github.graphql / agent-session-websocket.md / 协议夹具"]
    WebQuery["前端数据层<br/>RepoLabels 查询 + 生成类型"]
    WebUI["前端界面层<br/>标签选择器 + 筛选胶囊 + 降级状态"]
    ApiRead["agent-api Tracker 读取层<br/>repoLabels / 缓存 / 双通道归一"]
    ApiGithub["agent-api GitHub 只读客户端<br/>labels REST 分页与映射"]
    Relay["controller-api 中继<br/>label_list 白名单与结果键"]
    Handler["agent-controller 执行<br/>label_list 固定 argv 与结果映射"]

    Contract --> WebQuery
    Contract --> ApiRead
    Contract --> Relay
    Contract --> Handler
    WebQuery --> WebUI
    WebUI --> ApiRead
    ApiRead --> ApiGithub
    ApiRead --> Relay --> Handler
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层 | 定义 `repoLabels` 查询、`RepoLabelList` 类型与 `label_list` 命令协议 | 复用 `RepoIssueLabel` 与 `GitHubTrackerSource`；无新错误码；白名单只追加 |
| `agent-api` Tracker 服务 | 校验入参、解析读取来源、优先鉴权、读/写来源隔离缓存、调度 App/gh 双通道并归一结果 | 新增缓存资源 kind `labels`；TTL 60s；`refresh` 穿透；失败不覆盖缓存；日志补 `resource='labels'` |
| `agent-api` GitHub 只读客户端 | 用只读权限档案 token 调用 REST 标签接口，分页至上限、解析 `Link` 判断截断并映射字段 | 复用 `readREST` / `readToken` / 统一 HTTP 错误归一；不触碰写 token 缓存与写方法 |
| `controller-api` 中继 | 二次校验 `label_list` 载荷白名单并转发控制器、结果写 Redis 结果键 | 复用既有结果键 `github:tracker:{requestId}`（EX 60）与 1 MiB 结果上限 |
| `agent-controller` 执行 | 校验仓库与路径 origin 一致后执行固定参数 `gh label list`，归一列表并截断 | 固定 argv、无 shell、10s 超时、1 MiB 输出上限、最多 500 项 + 截断标记 |
| 前端数据层 | 定义/生成 `RepoLabels` 查询操作与类型；按选择器打开时机懒加载 | 变量与 `repoIssues` 一致（`repoFullName`、`controllerId`/`workingDirectoryId`）；复用 Apollo 缓存与错误提取工具 |
| 前端界面层 | 标签选择器交互、筛选胶囊颜色化、加载/空/错误/截断/未授权降级 | 复用 `Popover`；本地搜索过滤；不卸载输入框；保持 URL 参数与既有筛选回调口径 |

## 3. API 契约设计

### 3.1 GraphQL 契约增量（`contracts/github.graphql`）

```graphql
"""仓库标签列表只读派生结果（不落库；与 Tracker 读模型同权限/缓存/来源口径）"""
type RepoLabelList {
  """当前仓库标签，按名称升序（大小写不敏感）去重排序；最多返回 500 项"""
  items: [RepoIssueLabel!]!
  """数据来源（平台 GitHub App 只读 token 或本地 gh 只读回退）"""
  source: GitHubTrackerSource!
  """数据获取时间（ISO 8601）；命中缓存时保留写入时时间"""
  fetchedAt: String!
  """仓库标签总数超过单次上限（500）时为 true；前端提示可手动输入其他标签"""
  truncated: Boolean!
}

extend type Query {
  """
  仓库已有标签列表只读查询（Issue #949 方案）。
  鉴权、来源解析、缓存隔离与错误码口径与 repoIssues 完全一致：
  - App 授权命中优先（只读权限档案 token 调用 REST GET /repos/{owner}/{repo}/labels）；
  - 未命中且提供 controllerId + workingDirectoryId 成对上下文时经只读 gh `label_list` 回退；
  - 未授权/不存在/跨工作区统一 GITHUB_REPO_NOT_AUTHORIZED（不泄露仓库存在性）；
  - controllerId 与 workingDirectoryId 必须成对提供，否则 GITHUB_VALIDATION_ERROR。
  """
  repoLabels(
    repoFullName: String!
    refresh: Boolean = false
    controllerId: ID
    workingDirectoryId: ID
  ): RepoLabelList!
}
```

契约口径说明：

- **类型复用**：直接复用既有 `RepoIssueLabel { name: String!, color: String, description: String }` 作为 `items` 元素，保证与 Issue 列表/详情标签字段完全同形，前端可复用既有 fragment 与颜色解析逻辑；不引入第二套标签类型。
- **排序与去重**：响应前按 `name` 做大小写不敏感的升序排序（同名前缀保持稳定顺序可接受）；同仓库标签按名称大小写不敏感去重（GitHub 本身保证名称唯一，去重用于防御上游异常/gh 输出重复）；空名称条目过滤。
- **字段归一**：`name` 为 trim 后非空字符串；`color` 去除可选 `#` 前缀后若匹配 6 位十六进制则统一为小写 6 位十六进制字符串，否则 `null`；`description` 为 trim 后非空字符串，否则 `null`（超长描述按 UTF-8 安全截断至有界长度并标注，防御异常响应）。
- **截断**：单次最多返回 500 项；超过上限时 `truncated = true`，不报错（与 `commentsTruncated` / `checkRunsTruncated` 同风格）。
- **参数校验**：`repoFullName` 必须匹配 `owner/repo` 正则，否则 `GITHUB_VALIDATION_ERROR`；`controllerId` 与 `workingDirectoryId` 必须同时提供或同时省略，否则 `GITHUB_VALIDATION_ERROR`；`refresh` 默认 `false`。
- **无分页参数**：`repoLabels` 不暴露 `page` / `perPage` / `search`；标签列表为低变化、小规模集合（上限 500），前端本地过滤即可满足即时搜索体验，避免额外请求与状态复杂度。

### 3.2 前端 GraphQL 操作（设计口径）

- 新增 `REPO_LABELS` 查询操作：请求 `repoLabels(repoFullName, refresh, controllerId, workingDirectoryId)` 并展开 `items { ...RepoIssueLabelFields }`、`source`、`fetchedAt`、`truncated`；复用既有 `RepoIssueLabelFields` fragment 与生成类型。
- 查询变量与 `repoIssues` 对齐：仅当当前来源为 `GH_CLI` 且页面存在工作目录上下文时传入 `controllerId + workingDirectoryId`，否则不传。
- 查询在标签选择器首次打开时启用（`skip` 至打开），支持 `refresh` 强制重取（重试场景）；其余渲染与缓存策略由 Apollo 管理，不在本提案展开代码级实现。

### 3.3 错误码与错误映射

不新增错误码枚举，复用 `GitHubTrackerErrorCode` 与既有 GraphQL 错误 `extensions` 约定：

| 场景 | 识别 | 错误码 / 行为 | 前端表现 |
|---|---|---|---|
| 仓库名非法 / 上下文不成对 | 入参校验 | `GITHUB_VALIDATION_ERROR` | 视为仓库/参数异常，展示可读错误；不发起后续请求 |
| 未授权 / 仓库不存在 / 跨工作区 | App 快照未命中且无可用 gh 上下文；REST 404 | `GITHUB_REPO_NOT_AUTHORIZED` | 统一「仓库未授权或不存在」，不展示标签内容 |
| 未绑定任何 GitHub 账号且无 gh 上下文 | 账号列表为空 | `GITHUB_NOT_BOUND` | 沿用既有绑定引导 |
| App 只读 token 缺少 `issues:read` 或 GitHub 返回 403/422 权限类错误 | REST 403/422；只读 token 签发失败 | `GITHUB_SCOPE_INSUFFICIENT`，保留 `extensions.managementUrl`（若可得） | 「权限不足」说明 + 前往更新授权入口，保留手输兜底 |
| GitHub 限流（429 或 403 rate limit） | 统一 HTTP 错误归一 | `GITHUB_RATE_LIMITED`，尽量附 `extensions.retryAfterSeconds` | 限流提示与稍后重试建议；保留手输兜底与已选筛选 |
| 本地 gh 不可用 / 控制器离线 / 超时 / 未登录 | `GH_UNAVAILABLE` / 超时 | `GITHUB_GH_UNAVAILABLE` | 展示本地只读来源不可用原因与重试，保留手输兜底 |
| 本地 gh 权限不足 | `GH_SCOPE_INSUFFICIENT` | `GITHUB_SCOPE_INSUFFICIENT` | 权限不足提示，保留手输兜底 |
| 本地 gh 限流 | `GH_RATE_LIMITED` | `GITHUB_RATE_LIMITED`（尽量带 `retryAfterSeconds`） | 限流提示，保留手输兜底 |
| 本地 gh 仓库不存在/不可见（404） | `GH_NOT_FOUND` | `GITHUB_REPO_NOT_AUTHORIZED`（`label_list` 上下文按仓库级映射） | 统一「仓库未授权或不存在」 |
| 旧版本控制器/中继不支持 `label_list` 或载荷被拒 | `INVALID_PAYLOAD` | `GITHUB_UPSTREAM_ERROR` | 标签列表加载失败提示 + 重试 + 手输兜底，不阻断既有筛选 |
| GitHub 5xx / 网络异常 / 响应结构非法 | 请求异常/解析失败 | `GITHUB_UPSTREAM_ERROR` | 可重试错误提示，保留手输兜底 |

> 仓库级 404 对 `label_list` 不做 `GITHUB_ISSUE_NOT_FOUND` / `GITHUB_PR_NOT_FOUND` 映射（仅对 `issue_detail` / `pr_detail` 区分），避免语义错配。

### 3.4 `github:tracker` 只读命令协议扩展（`contracts/agent-session-websocket.md` §3.31）

- **请求载荷**：`action` 白名单追加 `label_list`；载荷字段不新增（沿用 `type` / `requestId` / `controllerId` / `path` / `action` / `repoFullName` / `_meta`）；`label_list` 不要求 `number` / `state` / `labels` / 分页字段，若携带由白名单校验层忽略/按既有策略处理（控制器侧仅接受白名单字段且不消费无效字段）。
- **执行侧约束**：
  - 先执行既有 `git remote get-url origin` 仓库一致性校验（仅 `github.com`，大小写不敏感等于请求 `repoFullName`），不一致/失败 → `INVALID_PAYLOAD`；仅访问该仓库标签。
  - 固定 argv：`gh label list --repo <repoFullName> --limit 501 --json name,color,description --sort name --order asc`；使用 `execFile` 参数数组、无 shell、10s 超时、1 MiB 输出上限，不写磁盘、不写 GitHub。
  - 解析 JSON 数组：过滤非法条目、按名称去重、最多保留前 500 项，`truncated = rows.length > 500`；返回 `{ items, truncated }`。
  - 错误分类沿用既有 `classifyGhError`：`GH_UNAVAILABLE` / `GH_SCOPE_INSUFFICIENT` / `GH_RATE_LIMITED` / `GH_NOT_FOUND` / `INVALID_PAYLOAD`。
- **中继侧（controller-api）**：`ACTIONS` 白名单追加 `label_list`；`ALLOWED_KEYS` 不变；结果仍写入 `github:tracker:{requestId}`（EX 60），沿用 1 MiB 结果上限与结果净化（`success/data/code/error/retryAfterSeconds`）。
- **结果数据形态**：

| action | `data` 形态 |
|---|---|
| `label_list` | `{ items: RepoIssueLabel[], truncated: boolean }`（`source` / `fetchedAt` 由 agent-api 补齐） |

- **协议夹具与契约测试口径**：`contracts/fixtures/github-tracker-protocol.json` 增加 `label_list` 请求/结果与固定 argv 期望，供 controller-api、agent-controller、`tests/api` 共用同一份口径（由下游实现方案展开测试矩阵）。

### 3.5 鉴权与多租户边界

`repoLabels` 完全复用 `resolveTrackerAuthorization` 与既有 Tracker 授权先于缓存原则：

1. **登录与工作区上下文**：GraphQL resolver 要求已登录用户；按请求所属工作区（`WorkspaceContext`）执行既有作用域与只读策略；只读工作区/只读角色允许读取（读操作不受写拦截）。
2. **App 通道（优先）**：在 `GitHubAccount`（可见集 = 当前工作区 ∪ 本租户全局工作区，沿用 `actorFilter`）关联的 `GitHubInstallation.repos` 中做 `fullName` 大小写不敏感精确匹配且 `permissions.read === true`。命中后仅以**只读权限档案**仓库级 token（`metadata: read` 隐式 + `contents/issues/pull_requests/checks/actions: read` 中的 `issues: read` 覆盖 labels REST）调用 GitHub REST；不申请写权限、不读写写 token 缓存。未命中则走 gh 回退或拒绝。
3. **gh 回退通道**：仅当请求携带成对的 `controllerId + workingDirectoryId`、工作目录归属当前用户可见且属于该控制器、控制器在线（云容器同时要求 `RUNNING` 且未删除）、工作目录解析出的仓库（`CloudHostGithubBinding` 路径匹配或控制器 `git:status` origin 归一，仅 `github.com`）与请求 `repoFullName` 一致时启用；否则统一拒绝（不跨目录/跨仓库读取）。不缓存授权结论。
4. **拒绝口径**：未授权、仓库不存在、跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED`；无任何可见账号且无可用 gh 上下文时 `GITHUB_NOT_BOUND`；错误文案与错误详情不包含 GitHub 原始响应体、token、请求头、内部路径。
5. **多租户与缓存边界**：App 缓存按 `{tenantId}:{workspaceId}` 共享（同工作区授权用户共享）；gh 缓存按 `{userId}:{controllerId}:{workingDirectoryId}` 隔离（本地 gh 权限属于用户本机登录态，不跨用户/控制器/工作目录共享，也不与 App 缓存互通）。授权解析必须发生在缓存读取之前，未授权请求不读/不写缓存、不做负缓存。

## 4. 数据模型

### 4.1 持久化模型

**无新增或修改数据库集合、字段、索引与迁移。** `repoLabels` 产物为只读派生读模型（GitHub 为唯一事实源）：

| 派生读模型 | 字段 | 说明 |
|---|---|---|
| `RepoLabelList` | `items: RepoIssueLabel[]`、`source: GitHubTrackerSource`、`fetchedAt: string`、`truncated: boolean` | 不落库；每次经授权解析后从缓存或上游获取 |
| `RepoIssueLabel`（复用） | `name: string`（必填）、`color: string \| null`、`description: string \| null` | 与 Issue 摘要/详情中的标签元素同形；`color` 归一为 6 位十六进制或 null |

常量口径（设计值）：

| 常量 | 值 | 语义 |
|---|---|---|
| `TRACKER_LABEL_LIST_LIMIT` | 500 | 仓库标签单次读取/返回上限，超出置 `truncated=true` |
| `TRACKER_LABEL_REST_PAGE_SIZE` | 100 | App REST 单页条数（GitHub labels API 最大 100） |
| `TRACKER_LABEL_REST_MAX_PAGES` | 5 | App REST 最多请求页数（5 × 100 = 500） |
| `TRACKER_LABELS_TTL_SECONDS` | 60 | 标签列表 Redis 缓存 TTL（与详情缓存一致） |

### 4.2 缓存设计

复用既有 Tracker 来源隔离 Redis 缓存命名空间，新增 `labels` 资源后缀：

| Key | TTL | 说明 |
|---|---|---|
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels` | 60s | **App 来源专用**；同工作区授权用户共享；值含 `{ data: RepoLabelList 核心字段, fetchedAt, source }` |
| `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels` | 60s | **gh 来源专用**；按用户/控制器/工作目录隔离，不与 App 共享 |

缓存纪律（与既有 Tracker 读模型一致）：

1. **授权先于缓存**：先完成 `resolveTrackerAuthorization`，再构造缓存键与读写缓存；未授权不读/不写缓存、不做负缓存。
2. **`refresh: true`**：跳过读缓存直连数据源，成功后覆盖对应来源缓存并更新 `fetchedAt`；失败不覆盖旧缓存并返回错误。
3. **缓存故障降级**：Redis 不可用/读写异常仅告警并直连数据源；缓存值反序列化或结构校验（`items` 数组、`truncated` 布尔）失败则丢弃并重新拉取。
4. **值内容**：缓存仅存归一后的安全读模型数据（名称/颜色/描述/来源/时间/截断标记），不存 token、请求头或原始响应体。
5. **来源隔离**：App 键与 gh 键互不读写；gh 键不跨用户/控制器/工作目录共享。

## 5. 核心机制设计

### 5.1 读取流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web 标签选择器
    participant API as agent-api repoLabels
    participant AUTH as 授权解析
    participant CACHE as Redis 缓存
    participant APP as GitHub REST（只读 token）
    participant CTL as controller-api / agent-gear（gh 回退）

    U->>FE: 点击「添加标签」打开选择器（首次）
    FE->>API: repoLabels(repoFullName, refresh?, controllerId?, workingDirectoryId?)
    API->>API: 校验 repoFullName 与上下文成对
    API->>AUTH: 解析当前用户可见来源（App 快照优先 → 工作目录 gh 上下文）
    AUTH-->>API: {source: GITHUB_APP, accountId} 或 {source: GH_CLI, path, contextKey} 或拒绝
    API->>CACHE: 读来源隔离 labels 缓存（仅 refresh=false）
    alt 命中且结构有效
        CACHE-->>API: {data, fetchedAt, source}
        API-->>FE: RepoLabelList（items/source/fetchedAt/truncated）
    else 未命中或 refresh=true
        alt source=GITHUB_APP
            API->>APP: GET /repos/{o}/{r}/labels?per_page=100&page=1..N（≤5 页）
            APP-->>API: 标签数组 / 403·404·429·5xx
            API->>API: 归一（空名过滤/去重/颜色/描述）排序 / 上限截断 / Link 判 truncated
        else source=GH_CLI
            API->>CTL: github:tracker action=label_list
            CTL-->>API: {items, truncated} 或 GH_* 错误
            API->>API: 归一（空名过滤/去重/颜色/描述）排序 / 上限截断
        end
        API->>CACHE: 成功写缓存（EX 60，不覆盖旧缓存于失败时）
        API-->>FE: RepoLabelList + source + fetchedAt
    end
    FE->>U: 展示标签列表（颜色点/名称/描述；加载/空/错误/截断态）
```

### 5.2 双通道读取、归一与截断

**App 通道（GitHub REST）**

- 使用 Tracker 只读权限档案 token（与 Issue/PR 读取同一只读 token 申请路径与错误映射，不触碰写 token 缓存），固定请求 `GET /repos/{owner}/{repo}/labels?per_page=100&page=<n>`。
- 依次请求最多 5 页（上限 100）；当前页返回条目数 < 100 或响应头 `Link` 不含 `rel="next"` 时提前结束；第 5 页仍存在下一页（`Link` 含 `rel="next"`）时置 `truncated=true`。
- 上游字段映射为 `{ name, color, description }`；对每项做有界归一（名称 trim 非空、色值归一、描述 trim 或 null），随后统一去重与排序。
- 错误统一走既有 `readREST` / `normalizeGitHubHttpError` 口径：404/仓库不可见 → `GITHUB_REPO_NOT_AUTHORIZED`；403/422 → `GITHUB_SCOPE_INSUFFICIENT`（附 `managementUrl`）；429/403 rate limit → `GITHUB_RATE_LIMITED`（尽量附 `retryAfterSeconds`）；超时/网络/5xx/解析失败 → `GITHUB_UPSTREAM_ERROR`。

**gh 回退通道（`github:tracker` 只读命令族）**

- `GitHubTrackerService` 在授权解析为 `GH_CLI` 后经 `session:command` 发布 `github:tracker` 命令（`action: 'label_list'`，复用既有 `requestId`、结果键轮询与 12s 等待上限），控制器返回的 `{ items, truncated }` 再做一次与 App 通道相同的归一/排序/截断（防御性一致）。
- 控制器执行固定 argv `gh label list --repo <owner/repo> --limit 501 --json name,color,description --sort name --order asc`：`--sort name --order asc` 保证超过上限时截断子集确定；`--limit 501` 用于探测是否存在第 501 条（即 `truncated`），返回后切片前 500 条。
- 仓库一致性校验、`execFile` 无 shell、超时 10s、1 MiB 输出上限与错误分类全部沿用既有 `GitHubTrackerHandler` 约束；结果经 `Redis github:tracker:{requestId}`（EX 60）回流。
- 旧版本控制器/中继（action 白名单未含 `label_list`）返回 `INVALID_PAYLOAD`，映射 `GITHUB_UPSTREAM_ERROR`；前端仅标签列表加载失败，保留失败提示、重试与手动输入兜底，Issues 列表与既有筛选不受影响。

**统一归一口径（两通道共享）**

1. 过滤非对象或 `name` trim 后为空、长度超出安全上限（按 GitHub 标签名上限 50 字符，超长项视为异常丢弃或截断；实现采用丢弃非法项）的条目。
2. `color`：去 `#` 后匹配 `^[0-9a-fA-F]{6}$` 则小写保存，否则 `null`；`description`：非空字符串保留（UTF-8 安全截断至 ≤200 字符并标注），空/非字符串为 `null`。
3. 名称大小写不敏感去重（保留首次出现）；按名称大小写不敏感升序排序（稳定次序）。
4. 最多保留 `TRACKER_LABEL_LIST_LIMIT = 500` 项；超出部分丢弃且 `truncated=true`。

### 5.3 前端交互与状态设计

- **状态归属**：已选标签筛选仍由既有 URL 查询参数 `labels` 驱动（父级 `GitHubTrackerPage` 持有并通过 `labels` / `onLabelsChange` 传给 `GitHubTrackerPanel`）；不新增 URL 参数、不改变深链格式。标签列表查询结果仅服务选择器展示与颜色映射，不写入 URL。
- **懒加载与缓存**：选择器首次打开时才发起 `REPO_LABELS` 查询；`skip` 基于选择器打开状态。切换仓库/来源/工作目录上下文时查询变量自然变化并重新获取；标签列表加载/刷新期间不得卸载搜索输入框（保持输入值与焦点），遵循「轮询/刷新不丢失输入」约束。查询策略采用可复用缓存并允许打开时获取更新（设计采用 `cache-and-network` + `notifyOnNetworkStatusChange: false`，服务端 60s 缓存兜底防请求风暴）。
- **标签选择器交互**：
  - 触发按钮展示「添加标签」+ 展开标识；点击切换浮层打开状态；复用既有 `Popover` 原语（点击外部/Esc 关闭、Portal 定位、视口边界收敛）。
  - 搜索输入框为选择器内唯一输入框（替代原独立输入框 + 按钮组合）：输入即对已加载标签按 `name` / `description` 做大小写不敏感包含过滤；输入为空展示全部标签。
  - 列表项为可点击按钮（含颜色标记、名称、描述、已选勾选/选中态），具备 `aria-pressed` / 可读无障碍名称；点击已选标签取消筛选、点击未选标签添加筛选（受上限/长度校验约束）。
  - 手动兜底：搜索框支持 Enter 确认；当输入非空且无名称完全匹配（大小写不敏感）时，在列表顶部/尾部提供「添加自定义标签『{输入}』」可点击项；若输入与已有标签名称完全匹配（大小写不敏感），Enter 切换该已有标签选中状态而非新增重复标签。添加操作在空输入时禁用或忽略。
  - 状态展示：加载中显示列表骨架/加载指示且保留输入框；空仓库标签显示空态 + 手输提示；搜索无匹配显示空态 + 自定义添加项；错误显示内联错误 + 重试按钮（重试使用 `refresh: true`），错误态下仍展示搜索框与自定义添加入口；`truncated` 时列表底部展示截断提示；`source` / `fetchedAt` 可不单独展示（Issue 面板已有来源标注），仅作为读模型字段保留。
  - 关闭再打开：保留已选筛选与列表缓存；清空搜索关键字（避免残留过滤导致误以为标签缺失）；如标签数据已过缓存期则重新获取。
- **筛选胶囊颜色化**：由 `RepoLabelList.items` 建立「标签名小写 → `{ color, description }`」映射；筛选胶囊按名称大小写不敏感查找颜色标记（合法 6 位十六进制才着色，否则中性标记），标签名超长截断并保留 `title` 提示完整名；移除按钮沿用既有行为。手动输入/深链带入但列表未包含的标签以中性标记展示。Issue 详情/列表已有标签渲染不变。
- **既有校验与语义保留**：继续使用既有添加/移除逻辑与错误文案（空白忽略、`标签长度不能超过 50 个字符`、`最多筛选 10 个标签`），将去重判断由精确相等改为大小写不敏感（与 GitHub 标签名唯一性一致）；添加/移除标签仍走既有重置分页、列表与详情的刷新路径，多标签 AND 由 `repoIssues(labels)` 保持。
- **响应式与可访问性**：浮层受 `Popover` 视口边界约束且 `max-w-[calc(100vw-0.5rem)]`，列表设置固定最大高度并内部滚动；长名称/描述 `min-w-0 truncate` 或 `wrap-anywhere`，无横向溢出；遵守最小 12px 字号、语义色 Token、亮/暗主题与中文文案规范；键盘支持打开、搜索、Enter 添加/切换、Esc 关闭与可见焦点态。
- **不阻断主流程**：标签查询失败/未返回不影响 `repoIssues` 查询、Issue 列表渲染、状态筛选、刷新与既有手输筛选；标签列表与 Issue 列表请求彼此独立。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策点 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 标签列表契约形态 | 新建 `RepoLabel` 类型 + 分页参数 | 复用 `RepoIssueLabel` + `RepoLabelList`（items/source/fetchedAt/truncated） | **复用 `RepoIssueLabel` 的无分页 `RepoLabelList`** | 标签与 Issue 标签字段完全同形，前端复用 fragment/颜色逻辑；标签规模小、上限 500，本地过滤即可，不引入分页状态 |
| 读取通道 | 仅 App REST；或仅控制器 `gh` | App 只读 REST + gh 只读 `label_list` 双通道 | **双通道复用既有授权/缓存/错误体系** | 与 Issue/PR 面板来源口径一致，覆盖本地无 App 授权场景；只读 token 已含 `issues: read`，无新权限档案 |
| 标签列表上限与截断 | 无限拉取 / 仅首 100 条 | 上限 500 + `truncated` 标记 + 手输兜底 | **最多 500 + 前端截断提示** | 防止超大仓库拖慢请求/缓存与限流；按名称排序 + 手输兜底保证可用性 |
| App REST 分页策略 | 单页 100 不翻页 / 全量循环 | 最多 5 页（5×100）并按 `Link` 判截断 | **最多 5 页** | 覆盖绝大多数仓库标签集合，同时对请求次数与缓存体积设硬上限 |
| gh 命令形态 | `gh api repos/.../labels` | `gh label list` 固定 argv | **`gh label list`（`--limit 501 --sort name --order asc`）** | 与需求一致、语义更稳定、输出字段可控；沿用 `execFile` 参数数组与安全约束 |
| 缓存策略 | 不缓存 / 复用 Issue 列表缓存 | 复用来源隔离命名空间新增 `:labels`，TTL 60s | **60s 来源隔离缓存** | 与详情缓存一致，降低限流与重复请求；授权先于缓存、`refresh` 穿透、失败不覆盖 |
| 前端加载时机 | 页面进入即预取 / 打开选择器懒加载 | 打开选择器懒加载 + Apollo 缓存 | **按需懒加载** | 不增加 Issues 首屏与列表请求负担；标签变更低频，打开时取新即可 |
| 前端交互形态 | 仅下拉；或仅手输 | 搜索 + 浏览器已有标签多选 + 手输兜底 | **混合选择器** | 满足浏览/搜索体验，同时保留任意标签名筛选与异常降级能力；复用既有 Popover |
| 去重与排序口径 | 大小写敏感 | 大小写不敏感去重 + 名称升序 | **大小写不敏感** | 对齐 GitHub 标签名唯一性，避免 `Bug`/`bug` 重复筛选与排序混乱 |
| 数据库与错误码 | 新建标签集合/新错误码 | 派生只读模型 + 复用既有错误码 | **不落库、不新增错误码** | GitHub 为事实源；现有错误码已覆盖授权/限流/不可用/上游错误，旧客户端与旧控制器兼容成本低 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 Tracker 授权解析（`resolveTrackerAuthorization` / `resolveWorkingDirectoryContext`）、App 只读 token 档案（`createRepoScopedReadToken`，含 `issues: read`） | 新查询不申请新权限、不改授权判定与快照结构 |
| 依赖 | 既有 GitHub 只读 HTTP 客户端与统一错误归一（`readREST` / `normalizeGitHubHttpError`）、Tracker 缓存与日志工具 | 复用超时、错误映射、缓存封装与结构化日志 |
| 依赖 | 既有 `github:tracker` 中继/控制器命令族与 `gh` wrapper 项目级 token 纪律 | 仅追加 `label_list` 只读动作；token 仍只进子进程 env、不落盘/不进日志 |
| 依赖 | 既有 `GitHubTrackerPanel` 筛选栏、`Popover` 原语、Apollo Codegen 与错误提取工具、URL 查询参数解析/序列化 | 不改路由与页面结构；新增查询需经 Codegen 生成并保持 L1 契约一致 |
| 约束 | 仅支持 `github.com` 仓库；未授权/不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED` | 沿用既有仓库发现与拒绝口径，不泄露存在性 |
| 约束 | 只读命令链路：App 只读 token、gh 固定只读 argv、无 shell、10s 超时、1 MiB 输出上限、结果键 EX 60 | 不写 GitHub、不落盘、不修改本地仓库 |
| 约束 | 不新增数据库集合/字段/迁移、不新增必需环境变量、不新增 SSE 频道 | 仅 GraphQL 追加查询与 `github:tracker` 追加 action；旧控制器不识别时优雅降级为手输 |
| 约束 | 领域模型同步必须与方案同一分支、同一 PR | 见 `common-rules.md` Domain Model Sync；PR 描述需列出受影响领域模型文件 |
| 约束 | 前端遵循 `frontend-rules.md` / `ui-ux-standards.md`；后端遵循 `backend-rules.md` / `common-rules.md`（日志与可观测性、无 console、GraphQL 薄 resolver） | 复用既有模式，不引入新依赖 |

## 7. 非功能需求

### 7.1 性能

- 标签列表按需懒加载，不进入 Issues 页面首屏关键路径；打开选择器后单次查询（App 最多 5 个 REST 请求 / gh 单次命令），受 60s 服务端缓存保护；`refresh=true` 穿透。
- 服务端返回最多 500 项且字段有界（名称/颜色/短描述），响应体与 Redis 缓存值可控；避免无界拉取。
- 前端搜索为本地内存过滤（≤500 项），输入即时响应；浮层滚动列表仅渲染已过滤数组，不发起额外请求。
- 标签列表加载失败/超时快速返回明确错误，不阻塞 Issue 列表与筛选栏；请求超时沿用既有 HTTP/gh 超时（App 请求 10s、gh 等待约 12s）。

### 7.2 安全与隐私

- 全部标签读取复用统一授权解析；App 通道要求 `GitHubInstallation.repos` 命中且 `permissions.read === true`；gh 通道要求工作目录归属可见、控制器在线且解析仓库与请求一致，不提供任意路径/仓库读取入口。
- 缓存按来源严格隔离（App 与 gh 不互通；gh 不跨用户/控制器/工作目录共享）；授权失败不读写缓存、不做负缓存。
- 只读 token 不落库、不进日志/错误文案/GraphQL 响应；不使用写 token 或任何 GitHub 写接口；上游响应体不退给客户端。
- `gh` 执行固定参数数组、禁止 shell 与字符串拼接；仓库名严格正则校验；输出上限防内存放大；仓库一致性校验先于执行。
- 标签名称/描述由前端按纯文本渲染（React 文本节点/属性），不使用未净化 HTML 注入；颜色仅接受 6 位十六进制值否则回退中性色；外链安全目标 `_blank` + `noopener noreferrer`。
- 只读工作区/只读角色可读；不新增任何写权限或写入口。

### 7.3 可观测性

- 复用 `github-tracker` 结构化日志（pino，`logger.<level>(obj, msg)`）：`repoLabels` 读取沿用 `github-tracker-read` / `github-tracker-read-failed` 事件并补充 `resource: 'labels'`（或等价安全字段）以区分资源；字段包含 `userId`、`workspaceId`、`repoFullName`、`source`、`cacheHit`、`itemCount`、`truncated`、`durationMs`、`code`（失败时），错误对象进 `err` 字段。
- 日志不记录 token、请求头、上游响应体、标签描述全文或内部路径；控制器 handler/中继沿用既有安全字段（`requestId`、`controllerId`、`action`、`success`、`code`、`durationMs`）。
- 关键指标可由日志聚合：标签读取成功率、缓存命中率、`truncated` 比例、错误码分布（限流/权限/不可用/上游）、gh 回退耗时。不新增高频 span 或 SSE 频道。

### 7.4 兼容性

- GraphQL 仅增量追加 `repoLabels` 与 `RepoLabelList`，既有查询/变更零破坏；旧前端不受影响。
- `github:tracker` 协议仅追加 action 与结果形态；未升级的 controller-api/agent-controller 对 `label_list` 返回 `INVALID_PAYLOAD` → agent-api 归一 `GITHUB_UPSTREAM_ERROR`，前端选择器展示加载失败与重试并保留手动输入兜底；Issues 列表与手动筛选不受影响。升级顺序建议先 agent-api/契约、再前端，本地 gh 回退完整体验需控制器同步升级（设计不强制版本门禁，收到 `INVALID_PAYLOAD` 即按降级处理）。
- 无数据库迁移、无配置新增；回滚仅需回退前端/后端增量，不影响既有 Tracker 查询与缓存键。

### 7.5 可访问性与响应式

- 选择器触发按钮、搜索框、列表项、移除按钮具备可读无障碍名称；已选状态使用 `aria-pressed` 等语义暴露，不仅依赖颜色；键盘可完成打开、搜索、确认添加/切换、关闭；焦点态可见。
- 浮层在窄视口内自适应且列表内部滚动，长名称/描述不造成横向溢出；遵守最小 12px 字号、语义色 Token、亮/暗主题对比度与中文文案规范；不使用原生 Emoji 图标。

## 8. 验收标准（技术）

- [ ] `contracts/github.graphql` 增量契约（`repoLabels` / `RepoLabelList`）评审通过；`contracts/agent-session-websocket.md` §3.31 与协议夹具包含 `label_list` 且字段/结果形态一致；前端 Codegen、`graphql:check` 与 TypeScript strict 构建通过。
- [ ] `repoLabels` 完整复用 Tracker 授权与多租户边界：App 只读 token 通道与工作目录 gh 只读回退通道均可读取；未授权/不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED`；缺绑定 `GITHUB_NOT_BOUND`；不合法的 `repoFullName` 或不成对上下文返回 `GITHUB_VALIDATION_ERROR`。
- [ ] App 通道经只读 token 调用 REST labels 分页（≤5 页、≤500 条、`Link` 判 `truncated`），不触碰写 token 缓存；gh 通道固定 argv `gh label list --limit 501 --json name,color,description --sort name --order asc`，无 shell、10s 超时、输出上限与仓库一致性校验生效；两通道输出统一归一（空名过滤、大小写不敏感去重、名称升序、颜色归一、描述有界、≤500 且 `truncated` 正确）。
- [ ] 来源隔离缓存键 `...:labels`（App 60s / gh 60s）生效：授权先于缓存、`refresh` 穿透并回写、失败不覆盖旧缓存、Redis 异常降级直连、缓存值非法丢弃重取；不新增集合/迁移/环境变量。
- [ ] 错误映射覆盖 `GITHUB_SCOPE_INSUFFICIENT`（保留 `managementUrl`）、`GITHUB_RATE_LIMITED`（尽量带 `retryAfterSeconds`）、`GITHUB_GH_UNAVAILABLE`、`GITHUB_UPSTREAM_ERROR`；不新增错误码；不泄露 token/上游响应体/内部路径。
- [ ] 前端标签选择器按需加载 `repoLabels`，展示颜色标记、名称、描述并按名称升序；支持名称/描述即时搜索、多选切换、已选状态无障碍标识、颜色胶囊与移除联动、大小写不敏感去重、10 个上限与 50 字符校验、手选与手输兜底一致。
- [ ] 前端覆盖加载、空、搜索无匹配、加载失败 + 重试、未授权、权限不足（含授权入口）、限流、本地只读来源不可用、旧控制器不支持（`INVALID_PAYLOAD` 降级）、`truncated` 提示等状态；异常时不清空已选筛选/已加载 Issue 列表，不卸载搜索输入，手输兜底始终可用。
- [ ] URL 深链 `labels` 参数兼容、既有 Issue 列表筛选（AND/状态/分页/刷新）零回归；移动端浮层位于有效视口内且无横向溢出；键盘与亮/暗主题符合 UI/UX 规范。
- [ ] 领域模型文档（A0 GitHub 集成上下文概览与聚合实体、术语表、上下文地图、索引）已同步更新并与最终契约/实现一致。

## 9. 相关文档

- 产品方案（PRD）：[[../../product/draft/20270101-github-issue-label-filter.md]]
- 关联契约：`contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`
- 领域模型：
  - [[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]]
  - [[../../knowledges/domain/A0-GitHub集成/01-聚合与实体.md]]
  - [[../../knowledges/domain/01-通用语言-术语表.md]]
  - [[../../knowledges/domain/02-上下文地图.md]]
  - [[../../knowledges/domain/00-领域模型库-索引.md]]
- 既有方案参考：[[20261224-feat-in-app-github-issue-pr-panel.md]]（应用内 Issue/PR 面板、Tracker 只读双通道与来源隔离缓存）
- 关联 Issue：[#949](https://github.com/Deliay/z-agent-gear/issues/949)、[#892](https://github.com/Deliay/z-agent-gear/issues/892)
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
