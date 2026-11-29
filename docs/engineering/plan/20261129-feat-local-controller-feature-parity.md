---
description: 功能不区分云主机和本地控制器实现计划：契约先行（knowledge-base/cloud-host/agent-controller/workflow 四契约增量）→ 仓库知识库 host 统一解析 resolveHostForWorkspace 与本地候选 → configureFromRepo 放开 local + 本地工作流 tab 与新建工作区自动检测 → Git 提交人设置文案/测试锁定（零服务端逻辑改动）→ Controller.agentGearVersion 本地版本卡与手动升级引导（不下发 agent-gear:upgrade）→ GitHub Issues 联动 controllerWorkspaceId（迁移 031 先建后删换索引 + 触发幂等键 linkageId（迁移 032 同名替换））+ 本地跳过 clone 直接 markWorkspaceReady + 解绑级联清理 → tests/api + E2E-LCP 收口；含 F1~F17 代码事实核对、D1~D13 计划期裁决与 T-LKB*/T-LRW*/T-LGS*/T-LGV*/T-LIL*/T-LIEH*/T-MIG31*/T-MIG32*/API-LCP*/E2E-LCP* 测试矩阵
type: Permanent
---

# 功能不区分云主机和本地控制器实现计划

**功能名称**: 非云专属能力对本地控制器开放
**关联提案**: [[../proposals/20261129-feat-local-controller-feature-parity.md]]
**关联 PRD**: [[../../product/draft/20261129-local-controller-feature-parity.md]]
**计划版本**: v1.0
**创建日期**: 2026-11-29
**feat-branch**: `feat/local-controller-feature-parity`

## 1. 目标与范围

### 1.1 目标

按提案拆解为可执行任务：把 5 项非云专属能力对 `Controller.type === 'local'` 开放——① 仓库内建知识库（候选扩展 + host 统一解析）、② 项目工作流模板（`configureFromRepo` 放开 local + 本地工作流 tab 与新建工作区自动检测）、③ Git 提交人设置（文案 / 文档 / 测试锁定，服务端零逻辑改动）、④ agent-gear 版本展示 + 手动升级引导（`Controller.agentGearVersion` 只读派生 + 本地配置页顶部信息卡，不下发 `agent-gear:upgrade`）、⑤ GitHub Issues 联动（`controllerWorkspaceId` 绑定 1 仓库 + 1 已存在工作区、标签唯一性按控制器 + 工作区划分、本地跳过 clone 直接 `markWorkspaceReady`、解绑级联清理）。`type=cloud` 全路径零行为变化；`type=github` 等其它类型本期不动。全链路 TDD，实现顺序、子项目文件清单与验收口径以本计划为准（**提案与代码事实冲突处以 §3 F 表为准，按 §6 D 表裁决落地**）。

### 1.2 不在范围

- 云专属能力保持仅云主机（提案 §1.3）：工作负载、云存储 / 云硬盘、云电脑生命周期 / 规格 / 计费 / 保活、云容器内自动升级、运行期模型清单下发、GitHub 项目设置（自动 clone + GitHub 工作负载）、云电脑自身提交身份。
- 不做本地控制器远程升级（仅版本展示 + 复制升级命令引导）；不新增 `agent-gear:upgrade` 本地下发路径（现有本地死路径保留加注释）。
- 不做本地 Issues 联动自动 clone（仅绑定已存在项目工作区；失败明确报错不降级）。
- 不重命名 `CloudHostIssuesLinkage` → `ControllerIssuesLinkage`（语义泛化先行，重命名另评估，提案 D2）。
- 不移除 deprecated 旧字段 `cloudHostId` / `cloudHostName`（保留兼容旧前端，后续再评估）。
- `type=github` 等其它控制器类型零改动；MCP 设置页与会话工具为空问题（#615）不在本期。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>四契约增量 + 前端 types/queries<br/>T-LCP-SCH1 双写守卫先红] --> P1[Phase 1 仓库内建知识库<br/>resolveHostForWorkspace + 本地候选<br/>T-LKB* 先红]
    P1 --> P2[Phase 2 项目工作流模板<br/>configureFromRepo 放开 local + 前端 tab<br/>T-LRW* 先红]
    P2 --> P3[Phase 3 Git 提交人设置<br/>文案/文档/测试锁定<br/>T-LGS* 先红]
    P3 --> P4[Phase 4 版本展示 + 手动升级引导<br/>Controller.agentGearVersion + 信息卡<br/>T-LGV* 先红]
    P4 --> P5[Phase 5 GitHub Issues 联动<br/>迁移 031 + 本地触发链路 + 解绑清理<br/>T-MIG31*/T-LIL*/T-LIEH* 先红]
    P5 --> P6[Phase 6 测试收口<br/>tests/api + tests/e2e + 回归]
    P6 --> P7[Phase 7 文档与领域模型收口]
```

- 依赖关系：契约先行（Phase 0）→ 五项能力按「服务端 → 前端」逐项落地（Phase 1~5，每项 TDD 先红后绿；Phase 3 为纯口径同步体量最小，排在依赖它的文案 / 文档收口之前）→ 测试 / 文档收口（Phase 6/7）。Phase 5 依赖 Phase 0 的 `controllerWorkspaceId` 契约与迁移；其余能力相互独立，可按里程碑拆 PR。
- **发布顺序**（提案 9.1）：契约先行合入（双写守卫绿）→ agent-api（含迁移 031：先建新唯一索引、后删旧索引，存量云主机行 `null` 不回填）→ agent-web → agent-gear 零改动无需升级。
- controller-api / agent-controller（agent-gear）**本期零改动**：扫描命令 `knowledge-bases:scan` / `workflow-templates:scan`、中继、结果键、`git:worktree:add` 协议全部沿用（提案 §3.2）。
- 全部改动随需求总分支 `feat/local-controller-feature-parity`（需求总 PR #618）落地。

## 3. 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | agent-api 迁移已占用至 `030-workgroup-indexes`，本计划取**下一编号 031**；迁移范式 = raw `createIndex` 幂等、先建后删（010/029 先例）、`logger.child({component})`（no-console 覆盖 migrations） | `servers/agent-api/src/migrations/` |
| F2 | 门禁与缓存键：`REPO_KNOWLEDGE_BASE_MIN_AGENT_GEAR_VERSION='2.19.0'`（:28）、`REPO_KB_CACHE_KEY_PREFIX='repo-knowledge-bases:ws:'`（:35，EX 300）、版本比较 `compareVersions`（:201） | `servers/agent-api/src/services/repo-knowledge-bases.ts` |
| F3 | `configureFromRepo` 拒绝非云：`repo workflow only supports cloud host`（configured.ts:342）；快照落库 `sourceKind='REPO'`；`deleteRepoScopedByController`（:370） | `servers/agent-api/src/services/workflow/configured.ts` |
| F4 | `requireCloudController`（cloud-host-issues-linkage.ts:164，调用点 :52/:61/:136）；`deleteByController`（:159）；唯一索引 `uniq_cloud_host_issues_linkage_label {controllerId, labelNameLower}`（models/cloud-host-issues-linkage.ts:34，迁移 010 建立） | `servers/agent-api/src/services/cloud-host-issues-linkage.ts`、`src/models/cloud-host-issues-linkage.ts` |
| F5 | `prepareWorkspace`（issues-event-handler.ts:284）要求 CloudHost RUNNING 并自动 clone；`markWorkspaceReady`（:613）置 `PENDING_INSTANTIATE`；状态机 `PENDING_WORKSPACE→PENDING_INSTANTIATE→PENDING_HUMAN_NODE`（:219/:251-252） | `servers/agent-api/src/services/workflow/issues-event-handler.ts` |
| F6 | `GitSettingsSection` 注释 :50 与文案 :144「仅对云电脑环境生效」 | `apps/agent-web/src/components/settings/GitSettingsSection.tsx` |
| F7 | `getLatestAgentGearVersion()`（agent-gear-version.ts:126）、Redis 键 `agent-gear:latest-version`（:11，10 分钟刷新），与控制器类型无关 | `servers/agent-api/src/services/agent-gear-version.ts` |
| F8 | 云版本字段先例：`CloudHostAgentGearVersion`（cloud-host.graphql:67）、`CloudHost.agentGearVersion`（:149）；`Controller.version`（agent-controller.graphql:40） | `contracts/cloud-host.graphql`、`contracts/agent-controller.graphql` |
| F9 | `ControllerConfigPage`：`cloudHost = controller?.type === 'cloud' ? controller.cloudHost : null`（:283 一带）；「GitHub」「工作流」tab 均 `cloudHost` 非空门控（:567-572 一带） | `apps/agent-web/src/pages/ControllerConfigPage.tsx` |
| F10 | `RepoWorkflowSection` 强依赖 `cloudHost.status` / `cloudHost.defaultWorkspace`（:29-32 props、:53 RUNNING 判定、:72-74 默认工作区匹配）；前端版本门禁镜像常量 `lib/repo-workflow.ts:5` | `apps/agent-web/src/components/cloud-host/RepoWorkflowSection.tsx` |
| F11 | `RepoKnowledgeBaseHost` / `RepoKnowledgeBase` 现有 `cloudHostId: ID!` / `cloudHostName: String!`（knowledge-base.graphql:143-161） | `contracts/knowledge-base.graphql` |
| F12 | GraphQL 双写口径：`contracts/*.graphql` ↔ `graphql/schemas/*.ts` definitionPrint 全等守卫（`schemas/knowledge-base.test.ts:42-60` 先例）+ `schemas/index.ts` / `resolvers/index.ts` 手工登记 | `servers/agent-api/src/graphql/` |
| F13 | 本地控制器解绑落点 `controllerService.unbind`（controller.ts:103）；云删除级联先例：cloud-host-service.ts:792 `deleteRepoScopedByController` best-effort（catch 告警） | `servers/agent-api/src/services/controller.ts`、`src/services/cloud-host-service.ts` |
| F14 | `IssuesLinkageDialog` 仓库多选 `selectedRepos: string[]`（:66/:126/:142）；`CloudHostIssuesLinkageSection` 强绑云入口 | `apps/agent-web/src/components/cloud-host/IssuesLinkageDialog.tsx` |
| F15 | `ControllerWorkspace.isEnabled`（默认 true）；`controllerWorkspaceService.findById` 为工作区权威读口 | `servers/agent-api/src/models/controller-workspace.ts` |
| F16 | `sessionService.create` Worktree 分支 `worktreeCommitter` **无** `controller.type` 门禁：调用方显式传入优先、否则 `resolveWorktreeCommitter(userId)`、失败降级 null 不阻断；`git:worktree:add` 携带 `committer`（session.ts:596-610）——「仅对云电脑生效」文案与代码事实不符（→ D 系列口径修正） | `servers/agent-api/src/services/session.ts` |
| F17 | resolver / schema 落点：`type Controller` 权威定义 `schemas/controller.ts:33`，`extend type Controller` 先例（cloud-host.ts:283 / home.ts:36）；`controllers` 查询 `resolvers/controller.ts:41`；知识库装配 `resolvers/knowledge-base.ts` | `servers/agent-api/src/graphql/` |

## 4. 实现步骤

子项目文件清单总览（精确到文件，按子项目汇总；详细步骤见各 Phase）：

| 子项目 | 改动 |
|---|---|
| contracts/ | `knowledge-base.graphql`、`cloud-host.graphql`、`agent-controller.graphql`、`workflow.graphql`（4 个，均为增量） |
| servers/agent-api | `services/repo-knowledge-bases.ts`、`services/workflow/configured.ts`、`services/workflow/issues-event-handler.ts`、`services/cloud-host-issues-linkage.ts`、`services/controller.ts`、`services/session.ts`（仅注释）、`models/cloud-host-issues-linkage.ts`、`migrations/031-issues-linkage-workspace-label-index.ts`（新增）、`graphql/schemas/{knowledge-base,cloud-host,controller}.ts`、`graphql/resolvers/{knowledge-base,controller}.ts` + 对应测试 |
| apps/agent-web | `pages/ControllerConfigPage.tsx`、`components/cloud-host/{RepoWorkflowSection,CloudHostIssuesLinkageSection,IssuesLinkageDialog,RepoWorkflowPromptDialog,ConfigureRepoWorkflowDialog}.tsx`、`components/knowledge-base/{KnowledgeBaseSection,RepoKnowledgeBaseSection}.tsx`、`components/settings/GitSettingsSection.tsx`、`graphql/{types,queries}.ts` + 对应测试 |
| servers/controller-api | **零改动**（扫描中继 / 结果键沿用） |
| packages/agent-controller | **零改动**（agent-gear 扫描 / worktree 协议沿用；低版本优雅降级） |

TDD 总口径：每 Phase 先写测试（红）→ 实现（绿）→ 重构收敛单一来源（common-rules TDD Workflow）；云主机回归用例全程保持绿。

### Phase 0：契约先行（TDD：T-LCP-SCH1 双写守卫先红）

1. `contracts/knowledge-base.graphql`（修改，提案 §3.1）：`RepoKnowledgeBaseHost` / `RepoKnowledgeBase` 新增 `controllerId: ID!` / `controllerName: String!`；`RepoKnowledgeBaseHost` 新增 `controllerType: ControllerType!` 与 `workspaceName: String!`（本地 = 项目工作区名，云电脑为空串；保证同控制器多工作区可展示与区分、前端提示文案不依赖展示字段推断）；旧 `cloudHostId` / `cloudHostName` 保留并加 `@deprecated(reason: "use controllerId")` / `(reason: "use controllerName")`；兼容口径注释（本地场景旧字段填控制器 id / name）。
2. `contracts/cloud-host.graphql`（修改）：`CloudHostIssuesLinkage` 新增 `controllerWorkspaceId: ID`（云主机为 null）；`CloudHostIssuesLinkageInput` 新增 `controllerWorkspaceId: ID`（本地必填且属于该控制器、`repoFullNames` 恰好 1 个；云主机可空缺省推导、多选 1~50 零变化）。
3. `contracts/agent-controller.graphql`（修改）：新增 `type AgentGearVersion { currentVersion: String latestVersion: String upgradeAvailable: Boolean! }` + `Controller.agentGearVersion: AgentGearVersion`（注释：仅 `type=local` 求值，云主机走 `CloudHost.agentGearVersion`，其它类型 null）。
4. `contracts/workflow.graphql`（修改）：`configureRepoWorkflow` 错误口径注释 / 错误表同步「repo workflow only supports cloud host or local controller」（D7）。
5. 前端契约同步：`apps/agent-web/src/graphql/types.ts`（新字段 + deprecated 注释）、`graphql/queries.ts`（`GET_CONTROLLERS` 补 `agentGearVersion`、知识库查询补 `controllerId/controllerName`、联动查询补 `controllerWorkspaceId`）（D8）。
6. 测试先红：**T-LCP-SCH1**——definitionPrint 双写守卫：`schemas/knowledge-base.ts` / `schemas/cloud-host.ts` / `schemas/controller.ts` 与对应契约全等断言，新字段在 schema/契约双向同现（先红：schema 未补字段）。

### Phase 1：仓库内建知识库（TDD：T-LKB* 先红）

服务端（`servers/agent-api`）：

1. `src/services/repo-knowledge-bases.ts`（修改）：
   - `listHosts` 云电脑候选保持原逻辑零变化（F1 现状 421~432 行口径）；**追加本地候选** = 在线 `type=local` 控制器 × 每个 `ControllerWorkspace.isEnabled=true` 项目工作区一条（离线本地控制器不展示）；`scanSupported = controller.status==='online' && version >= 2.19.0`（沿用 `REPO_KNOWLEDGE_BASE_MIN_AGENT_GEAR_VERSION`，D12 门禁不新增常量）。
   - 新增统一解析 `resolveHostForWorkspace(userId, workspaceId)`（D10）：云主机按 workspaceId 找 `RUNNING` 且未删除 CloudHost（现状不变）；本地 `controllerWorkspaceService.findById` → 控制器 `type=local`（在线 / 版本门禁在扫描期判定；缓存命中不回查在线）。
   - 错误口径：工作区不可见 / 不存在统一 `Workspace not found`；无缓存或 `refresh:true` 时本地离线 / 版本不足统一 `repo knowledge base scan failed`；5 分钟缓存 TTL 内命中热缓存按缓存返回（不回查在线）。
   - `buildCache` / 输出装配身份：云主机取 `CloudHost._id/name`、本地取 `Controller._id/name`；新通用字段 `controllerId/controllerName` 恒填，旧 `cloudHostId/cloudHostName` 本地同值填控制器 id / name（D1）。
   - 扫描命令、`knowledge-bases:scan:{requestId}`、`repo-knowledge-bases:ws:{workspaceId}` 键全部不变；扫描发布仍用 `workspace.controllerId`。
2. `src/graphql/schemas/knowledge-base.ts` + `src/graphql/resolvers/knowledge-base.ts`（修改）：新字段装配与登记（F12）。
3. 前端（`apps/agent-web`）：`components/knowledge-base/RepoKnowledgeBaseSection.tsx` / `KnowledgeBaseSection.tsx`（修改）——候选分组文案「云电脑」→「主机 / 控制器」；本地候选展示「控制器名 · 工作区名」（`RepoKnowledgeBaseHost.workspaceName`）；HostNode 的 React key / `data-testid` 使用 `workspaceId`（同一控制器多工作区唯一）；版本不足提示按类型「升级本地控制器 agent-gear 后可加载」/「升级云电脑工作组件后可加载」；折叠懒加载 / 只读 / 重新检测 / front matter 表格 / 错误文档标记零变化。

测试先红：**T-LKB1**（本地候选：在线展示、离线过滤、多工作区各一条、版本不足 `scanSupported=false` 仍展示）、**T-LKB2**（云主机候选零回归）、**T-LKB3**（`resolveHostForWorkspace` 云 / 本地分支 + `Workspace not found` 口径）、**T-LKB4**（本地扫描成功、缓存命中、新旧字段并存与本地旧字段兼容值）、**T-LKB5**（展开瞬间离线 / 版本不足 → `repo knowledge base scan failed`）、**T-LKB-GQL1**（resolver 新旧字段并存）、**T-LKB-WEB1**（本地候选展示与版本提示）。文件：`repo-knowledge-bases.test.ts`、`graphql/schemas/knowledge-base.test.ts`、`RepoKnowledgeBaseSection.test.tsx`。

### Phase 2：项目工作流模板（TDD：T-LRW* 先红）

服务端（`servers/agent-api`）：

1. `src/services/workflow/configured.ts`（修改）：`configureFromRepo` 允许 `type=cloud` / `type=local`，`type=github` 等继续拒绝；错误文案改 `repo workflow only supports cloud host or local controller`（常量单一来源，同步契约错误表 / 测试 / 领域模型错误文案清单，D7）。其余（文件名校验、名称 1..64、`validateTemplateGraph`、agentConfig 校验、`sourceKind='REPO'` 快照落库）零改动。
2. `src/services/controller.ts`（修改，D5）：`unbind` 级联调用 `configuredWorkflowService.deleteRepoScopedByController(controllerId)` 清理该控制器 REPO 来源已配置工作流（best-effort，失败仅告警；对齐 cloud-host-service.ts:792 先例）；工作区删除仍保留快照（与云一致）。
3. `src/services/workflow/repo-templates.ts`：**零改动**（本就不区分控制器类型，online + `2.18.0` 门禁）。

前端（`apps/agent-web`）：

4. `pages/ControllerConfigPage.tsx`（修改）：「工作流」tab 渲染条件 `cloudHost` → `controller.type === 'cloud' || controller.type === 'local'`（桌面 + 移动同改）；`detectRepoWorkflow` 与 `RepoWorkflowPromptDialog` / `ConfigureRepoWorkflowDialog` 挂载放开至 local（本地判定 `controller.status === 'online'` 且 `controller.version` 满足门禁）；新建 / 添加本地项目工作区后自动触发首次检测并弹窗一键配置（同会话仅一次，D4；空结果 / 失败 / 版本不足静默不打扰）。
5. `components/cloud-host/RepoWorkflowSection.tsx`（修改）：props 从强依赖 `cloudHost` 改「controller + 可选 cloudHost」——状态提示云看 `cloudHost.status==='RUNNING' && !deletedAt`、本地看 `controller.status==='online'`；版本门禁统一 `controller.version`（前端镜像 `lib/repo-workflow.ts:5` 不新增常量）；工作区下拉云默认 `cloudHost.defaultWorkspace`、本地默认第一个启用工作区（仅初始选中）；已配置列表 / 删除 / 项目模板徽标 / 实例化入口零变化。
6. `components/cloud-host/RepoWorkflowPromptDialog.tsx` / `ConfigureRepoWorkflowDialog.tsx`（修改）：挂载条件与工作区来源放开 local（如 props 需要）。

测试先红：**T-LRW1**（configured：本地允许、github 拒绝且文案逐字、云零回归）、**T-LRW2**（repo-templates：本地在线 / 离线 / 版本不足）、**T-LRW3**（unbind 级联 `deleteRepoScopedByController` best-effort、失败不阻断解绑）、**T-LRW-WEB1**（本地渲染工作流 tab）、**T-LRW-WEB2**（新建工作区自动检测弹窗同会话仅一次、空结果静默）、**T-LRW-WEB3**（RepoWorkflowSection 云 / 本地两种状态与工作区选择）/**T-LRW-WEB4**（云电脑 cloudHost=null 不误判本地）。文件：`configured.repo.test.ts`、`repo-templates.test.ts`、`controller.test.ts`、`ControllerConfigPage.test.tsx`、`RepoWorkflowSection.test.tsx`。

### Phase 3：Git 提交人设置（TDD：T-LGS* 先红，零服务端逻辑改动）

1. `apps/agent-web/src/components/settings/GitSettingsSection.tsx`（修改）：注释 :50 与文案 :144「仅对云电脑环境生效」→「对云电脑与本地 Worktree 生效」；`contracts/github.graphql` 与 `servers/agent-api/src/graphql/schemas/github.ts` 的 `commitSettings` 描述逐字同步为「对云电脑与本地 Worktree 生效（本地非 Worktree 提交仍由本机 git 配置决定）」（描述级，不改 GraphQL 结构）。
2. `apps/agent-web/src/graphql/queries.ts` / `graphql/types.ts` 与 `servers/agent-api/src/models/user-commit-setting.ts`（修改）：相关注释同步为同一口径。
3. 文档口径（D 系列同步项）：`apps/agent-web/AGENTS.md`、`servers/agent-api/AGENTS.md`、`docs/product/shipping/20261029-commit-author-settings-optimization.md`、`docs/product/draft/20261031-commit-with-bot-coauthor.md` 范围描述同步。
4. `servers/agent-api/src/services/session.ts`：**零逻辑改动**，仅按需补注释（F16：该链路本就对任意控制器生效）。

测试先红：**T-LGS1**（session.test.ts：本地控制器 + Worktree 会话下发 `committer`；非 Worktree 不下发；解析失败降级不阻断建会话）、**T-LGS2**（worktree-handler 本地模式写入提交人 / 共同作者，含 `coAuthor*`）、**T-LGS-WEB1**（前端文案断言）。版本门禁按语义锁定（`committer` 2.12.0 / `coAuthor*` 2.13.0 为契约 / 文档基线非常量，F16 提案 F5 口径；不引用不存在的常量）。

### Phase 4：agent-gear 版本展示 + 手动升级引导（TDD：T-LGV* 先红）

服务端（`servers/agent-api`）：

1. `src/graphql/schemas/controller.ts`（修改，D2）：新增 `type AgentGearVersion` 与 `extend type Controller { agentGearVersion: AgentGearVersion }`（与契约 agent-controller.graphql 双写全等）；登记 `resolvers/index.ts` 如需。
2. `src/graphql/resolvers/controller.ts`（修改）：`agentGearVersion` 只读派生——`currentVersion=Controller.version`、`latestVersion=getLatestAgentGearVersion()`（失败 null）、`upgradeAvailable=两者非空且字符串不等`；**仅 `type=local` 求值**，云主机 / 其它类型返回 null（D12；云继续走 `CloudHost.agentGearVersion` 零变化）。
3. `src/services/agent-gear-version.ts`：**零改动**（复用）；现有 `agent-gear:upgrade` 本地死路径保留并加注释说明「本地不做远程升级」（行为零变化）。

前端（`apps/agent-web`）：

4. `pages/ControllerConfigPage.tsx`（修改）或新增 `components/cloud-host/AgentGearVersionCard.tsx`：本地控制器配置页顶部精简信息卡（桌面 + 移动，位置对齐云主机顶部 `CloudHostPanel`）——当前版本 / 最新版本 / 升级可用提示、「复制升级命令」按钮（`npm i -g agent-gear@latest` / `pnpm add -g agent-gear@latest`）、小字「本地控制器需手动升级并重启」；**不展示「立即升级」**；最新版本获取失败仅展示当前版本不阻塞配置页。

测试先红：**T-LGV1**（resolver：当前 / 最新版本、`upgradeAvailable` 真假、latest 失败降级）、**T-LGV2**（非 local 返回 null）、**T-LGV-WEB1**（顶部信息卡、复制命令、无「立即升级」按钮）、**T-LGV-WEB2**（latest 不可用仅展示当前版本）、**T-LGV-WEB3**（云主机版本区块零回归）。

### Phase 5：GitHub Issues 联动（TDD：T-MIG31*/T-LIL*/T-LIEH* 先红）

数据层（`servers/agent-api`）：

1. `src/models/cloud-host-issues-linkage.ts`（修改）：新增 `controllerWorkspaceId: { type: ObjectId, ref: 'ControllerWorkspace', default: null }`（可空；云主机行 null 维持原语义）；其余字段零变更。
2. `src/migrations/031-issues-linkage-workspace-label-index.ts`（新增，D3）：幂等「先建后删」——先 `createIndex` 新唯一索引 `uniq_cloud_host_issues_linkage_workspace_label {controllerId:1, controllerWorkspaceId:1, labelNameLower:1}`，成功后 `dropIndex` 旧 `uniq_cloud_host_issues_linkage_label`；存量不回填；重复执行安全（旧索引不存在时跳过 drop）；`logger.child({ component: 'migration/031-...' })`。
2b. `src/migrations/032-issue-trigger-linkage-index.ts`（新增）：`uniq_issue_workflow_trigger` 同名替换为 `{controllerId, repoFullName, labelName, issueId, linkageId}`——同控制器不同工作区复用同标签时，两条联动配置各自幂等触发（否则第二条静默 `ALREADY_TRIGGERED`）；云电脑因标签唯一性天然一条，语义不变；`ensureIndex` 幂等先删后建，不回填。

服务端：

3. `src/services/cloud-host-issues-linkage.ts`（修改）：
   - `requireCloudController` → `requireSupportedController`（允许 `cloud` / `local`，`type=github` 等拒绝；错误文案明确支持范围）；
   - 本地校验：`controllerWorkspaceId` 必填、属于该控制器、工作区可见；`repoFullNames.length === 1`（多仓库建多条配置）；云电脑路径保持原校验与 `CloudHost.workspaceId` 推导零变化；
   - 幂等重试与重复标签校验纳入 `controllerWorkspaceId`（同控制器不同工作区可复用同标签名；同工作区内 `labelNameLower` 大小写不敏感唯一；E11000 收敛重名文案 `label name already exists: 标签名`）；
   - `cleanup` 本地同样可用（按配置的标签 × 仓库删标签后删配置行；不同工作区复用同标签名但绑定不同仓库互不干扰）；
   - 删除单条配置 `remove`：本地先按该配置（标签 × 仓库）best-effort `deleteIssueLabel`（404 视为成功、失败不阻断）再删配置行；云电脑保持仅删配置行（标签保留，行为零变化）；本地 UI 确认文案「删除后将同步清理仓库标签」，云保持「仓库标签保留」。
4. `src/services/workflow/issues-event-handler.ts`（修改）：`prepareWorkspace` 按 `controller.type` 分支——
   - 云电脑：现状不变（RUNNING 校验 → 复用已有工作区 → 必要时 setup / clone）；
   - 本地：`status==='online'` 校验 → 读联动配置 `controllerWorkspaceId` → 校验工作区存在且属于控制器 → 直接 `markWorkspaceReady`（`PENDING_INSTANTIATE`，跳过 setup operation / clone / GitHub 工作负载）；失败原因 `LOCAL_WORKSPACE_NOT_READY` / `LOCAL_CONTROLLER_OFFLINE`，不自动 clone、不降级；
   - 触发记录创建时把 `controllerWorkspaceId` 复制到 `IssueWorkflowTrigger.workspaceId`，`tenantId` 继承联动配置（事件入口无 ALS，显式继承）；
   - `resolveWorkspace`：优先 `Controller.workspaceId`，为空用联动配置租户 / 工作区上下文兜底；`instantiateWorkflow` 及后续链路零改动。
5. `src/services/controller.ts`（修改，D5）：`unbind` 级联联动配置清理——`cleanup` + `deleteByController`（best-effort，失败仅告警）；云电脑销毁原清理不变。

前端（`apps/agent-web`）：

6. `pages/ControllerConfigPage.tsx`（修改）：本地控制器新增「GitHub」tab，仅展示 `CloudHostIssuesLinkageSection`（不展示「GitHub 项目设置」按钮 / `GithubProjectSetupDialog`）；云电脑 GitHub tab 保持「GitHub 项目设置 + Issues 联动（多选仓库）」现状。
7. `components/cloud-host/CloudHostIssuesLinkageSection.tsx` / `IssuesLinkageDialog.tsx`（修改）：本地表单新增「项目工作区」下拉（必填，来源 = 该控制器项目工作区列表）、仓库选择器收口为**单选**（云保持多选 1~50）；列表项补充展示绑定工作区名称；标签 / 工作流选择 / 错误文案复用现有组件。
8. `graphql/queries.ts` / `types.ts`（修改）：`controllerWorkspaceId` 字段同步。

测试先红：**T-MIG31**（迁移幂等重复执行、先建后删、索引断言）、**T-MIG32**（触发幂等闸追加 linkageId、同控制器双配置各自触发）、**T-LIL1**（本地允许 / 工作区必填 / 越权 / 不存在 / 仅 1 仓库）、**T-LIL2**（同控制器不同工作区复用同标签允许、同工作区同标签拒绝、E11000 文案）、**T-LIL3**（云电脑零回归：多选仓库、`CloudHost.workspaceId` 推导）、**T-LIL4**（cleanup 语义）/**T-LIL4b**（本地删除单条配置清理标签、失败不阻断、云电脑零回归）、**T-LIEH1**（本地在线 + 工作区存在 → 直接实例化，无 clone / setup 调用）、**T-LIEH2**（本地离线 / 工作区缺失 → `LOCAL_*` 明确失败不降级）、**T-LIEH3**（云自动 clone 零回归）、**T-LIEH4**（触发记录 `workspaceId` / `tenantId` 归属）、**T-LIEH5**（同控制器两工作区 + 同仓库同标签 → 各自创建触发记录）、**T-LIL-WEB1**（本地 GitHub tab 无项目设置入口）、**T-LIL-WEB2**（工作区下拉必填 + 仓库单选）、**T-LIL-WEB3**（云 tab 多选零回归）/**T-LIL-WEB4**（本地删除确认文案同步清理标签）。文件：`cloud-host-issues-linkage.test.ts`、`issues-event-handler.test.ts`、`031-*.test.ts`、`032-*.test.ts`、`controller.test.ts`、组件 `__tests__`。

### Phase 6：测试收口

1. `tests/api`（Aspire 编排，见 `tests/api/AGENTS.md`）：**API-LKB1**（`repoKnowledgeBaseHosts` 云 / 本地候选、`scanSupported`、同一控制器多工作区 `workspaceName`/`workspaceId` 唯一）、**API-LKB2**（本地工作区展开仓库知识库 + 错误口径）、**API-LRW1**（`configureRepoWorkflow` 本地成功 / github 拒绝文案逐字）、**API-LIL1**（本地 Issues 联动 `controllerWorkspaceId` 必填/归属/仅 1 仓库 + 非 cloud/local 拒绝）、**API-LIL2**（同控制器不同工作区复用同标签 / 同工作区重名 11000）、**API-LGV1**（`controllers.agentGearVersion` 仅 local 求值）。扩展 `tests/api/src/agent-api/{repo-knowledge-base,repo-workflow,cloud-host-issues-linkage,controller}.test.ts`；标签同步依赖真实 GitHub App 凭据，API 层只覆盖落库前校验与唯一性维度。
2. `tests/e2e`（见 `tests/e2e/AGENTS.md`）：**E2E-LCP1**（本地工作区展开仓库知识库 + 同控制器多工作区候选唯一）、**E2E-LCP2**（本地检测 `.zag/workflow/templates` 并配置工作流；「新建工作区自动检测弹窗 + 同会话仅一次」由单测 **T-LRW-WEB2** 覆盖，E2E 不覆盖）、**E2E-LCP3**（本地 Worktree 提交作者符合设置，**环境阻塞**：需真实 agent-gear 本地控制器与磁盘 git 仓库，Aspire 假控制器无法验证，由 agent-controller `T-LGS2` + agent-api `T-LGS1`/`T-WF-C3` 锁定命令与载荷）、**E2E-LCP4**（本地配置页版本信息卡 + 复制命令 + 无「立即升级」）、**E2E-LCP5**（本地 Issue 触发使用已存在工作区：直接插入 `PENDING_WORKSPACE` 触发记录驱动 runner，断言无 setup/clone 且 `workspaceId`=联动配置工作区；webhook 验签入口由 API 层既有套件覆盖）、**E2E-LCP6**（云主机关键路径零回归，由既有 `cloud-host-repo-workflow` / `repo-knowledge-base` 套件承接）。
3. 全量回归：agent-api / agent-web 单测 + build + lint；云电脑相关既有用例全程保持绿；`type=github` 行为不变用例。

**执行证据（返工 v6，Aspire 实例已启动）**

| 套件 | 命令（摘要） | 结果 |
|---|---|---|
| agent-api 单测 | `cd servers/agent-api && npx vitest run` | 204 files / 2687 tests 全绿 |
| agent-web 单测 | `cd apps/agent-web && npx vitest run` | 197 files / 1633 tests 全绿 |
| agent-controller | `cd packages/agent-controller && npx vitest run src/worktree-handler.test.ts` | 26 tests 全绿 |
| 构建 / Lint | `npm run build`（agent-api / agent-web）、`npm run lint`（agent-web） | build 通过；lint 0 error（仅既有 warning） |
| tests/api | `API_URL=… CONTROLLER_API_URL=… MONGODB_URI=… INTERNAL_API_TOKEN=… npx vitest run src/agent-api/{cloud-host-issues-linkage,repo-workflow,repo-knowledge-base,controller}.test.ts` | **4 files / 68 passed / 3 skipped** |
| tests/e2e（#613） | `BASE_URL=… CONTROLLER_API_URL=… MONGODB_URI=… INTERNAL_API_TOKEN=… npx playwright test src/local-controller-feature-parity.spec.ts src/cloud-host-issues-linkage.spec.ts -g "E2E-LCP"` | **5 passed**（E2E-LCP1/2/4/5/7） |
| tests/e2e 云回归 | `npx playwright test src/repo-knowledge-base.spec.ts -g "E2E-RKB5"` | **1 passed**（云电脑版本提示文案） |
| tests/e2e 云回归（Git 文案） | `npx playwright test src/settings-git.spec.ts -g "E2E-GIT1"` | **1 passed**（「对云电脑与本地 Worktree 生效」） |
| tests/e2e 云回归（团队只读） | `npx playwright test src/workspace.spec.ts -g "E2E-WS6"` | **1 passed** |
| tests/e2e 云回归（知识库全量） | `npx playwright test src/repo-knowledge-base.spec.ts` | **9 passed**（E2E-RKB1~9） |
| tests/e2e 云回归（项目工作流） | `npx playwright test src/cloud-host-repo-workflow.spec.ts` | **3 passed**（E2E-RW1/2/5） |

**既有套件夹具修正（与本需求无关的基线问题）**：`tests/api` 的 `T-RKB-API*` / `T-REPO-API*` 旧夹具已修正（`controllerworkspaces` 集合名、个人全局工作区 `resourceWorkspaceId`、云控制器 `type=cloud`、模板 `agentConfig` 夹具）后通过；`tests/e2e/src/repo-knowledge-base.spec.ts` 的 5 条陈旧断言/选择器（文档 first() 命中、无主机仍强制 repo 分组、testid 精确匹配、刷新图标全局计数、二次点击折叠）已在返工 v4 修复，现 **9 passed（E2E-RKB1~9）**，未再改动产品代码。

### Phase 7：文档与领域模型收口

1. 领域模型同步（§5）复核：实现与领域文档一致（不一致以代码为准回写）。
2. `docs/engineering/AGENTS.md`「实现计划」索引：本计划条目已随本计划提交，实现期若标题 / 摘要变更再同步。
3. 三份 AGENTS 口径：`servers/agent-api/AGENTS.md`（服务清单 / 能力边界）、`apps/agent-web/AGENTS.md`（Git 设置范围、控制器配置页能力）、根 `AGENTS.md`（如涉及）。

## 5. 领域模型同步

提案阶段已完成本需求的领域模型同步（同分支需求总 PR #618，无需重复）：

- `docs/knowledges/domain/B0-知识库/`（00+01）：仓库知识库候选与绑定放开本地控制器、`resolveHostForWorkspace` 语义、关联对象补 `controllerId/controllerName`；
- `docs/knowledges/domain/60-工作流/`（00+01）：仓库工作流模板放开本地控制器、`CloudHostIssuesLinkage` 补 `controllerWorkspaceId` 与新唯一索引；
- `docs/knowledges/domain/A0-GitHub集成/`（00+01）：Issue 关联语义扩展为控制器级、关联唯一键按控制器 + 工作区划分、提交设置统一「所在控制器」口径；
- `docs/knowledges/domain/30-控制器/`（00+01）：`Controller.agentGearVersion` 展示字段；
- `docs/knowledges/domain/40-云资源与Harness/00.md`：本地控制器边界同步；
- `docs/knowledges/domain/02-上下文地图.md`：B0/60/A0 差异索引。

本计划为任务拆解，不新增领域概念 / 聚合 / 状态机（理由：能力开放均为既有聚合上的口径扩展，概念已由提案同步覆盖），**无增量领域模型更新**；实现阶段发现代码事实与领域模型不一致时，以代码为准回写修正对应上下文文档（common-rules「Domain Model Sync」）。

## 6. 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 旧字段兼容口径：本地场景 `cloudHostId/cloudHostName` 填**控制器** id / name（新旧字段并存、值同源）；契约加 `@deprecated(reason: "use controllerId"/"use controllerName")` | 提案 D1 本地化原则；旧前端不崩，deprecated 仅注记不移除 |
| D2 | `AgentGearVersion` 类型与 `Controller.agentGearVersion` 落 `graphql/schemas/controller.ts`（`type Controller` 权威定义处，`extend` 先例 F17），契约落 `agent-controller.graphql` | 双写全等守卫（F12）要求 schema/契约同形同址语义 |
| D3 | 迁移编号取 **031**（030 已被 workgroup 占用，F1 现场确认）；`031-issues-linkage-workspace-label-index.ts` 先建后删 | 提案 D8；生产 `autoIndex=false` 兜底由迁移承担 |
| D4 | 「同会话仅提示一次」自动检测弹窗 = 前端会话级内存态（`useRef`），刷新即重置、不引入持久化 | PRD 语义为「同会话内」；避免新增存储面 |
| D5 | 解绑级联落 `controllerService.unbind`：`deleteRepoScopedByController`（Phase 2）+ issues-linkage `cleanup` + `deleteByController`（Phase 5），均 best-effort 告警不阻断解绑 | 提案 D11；对齐云删除先例（F13）避免残留标签 / 孤儿配置 |
| D6 | 测试 ID 命名：能力前缀 `T-LKB` / `T-LRW` / `T-LGS` / `T-LGV` / `T-LIL` / `T-LIEH` + `T-MIG31` + `T-LCP-SCH` + `API-L*` + `E2E-LCP*` | 与仓库 T-XX 矩阵风格一致、可追溯到 PRD 五能力 |
| D7 | 配置拒绝文案常量单一来源：`repo workflow only supports cloud host or local controller`（服务端逐字透传 + 契约错误表 / 测试 / 领域模型错误文案清单同步） | 提案 D7 可诊断性；多处文案漂移是历史返工高发点 |
| D8 | 前端契约同步同 PR 落地：`types.ts` deprecated 注释、`queries.ts` 补 `controllerId/controllerName/controllerWorkspaceId/agentGearVersion` | T-LCP-SCH1 与前端测试依赖字段先到位 |
| D9 | 仓库当前**无** `npm run docs:check` 脚本（提案 PR 描述提及但全库检索不存在）：文档门禁 = front matter 规范 + `docs/engineering/AGENTS.md` 索引收口 + build/lint 人工核对，**不虚构脚本** | 诚实口径；若后续补 docs:check 再接入 |
| D10 | `resolveHostForWorkspace(userId, workspaceId)` 沿用 `actorFilter(userId)` 多租户可见性口径；云 / 本地两分支共用 `Workspace not found` 错误，不泄漏存在性 | 提案 D9 三查询口径一致 + 多租户隔离不变量 |
| D11 | 本地候选追加在云候选之后，不改既有排序口径（`cloudHostId` 排序段保持） | 零回归最小改动面 |
| D12 | `Controller.agentGearVersion` 仅 `type=local` 求值；`type=cloud` / 其它类型返回 null（云走 `CloudHost.agentGearVersion` 零变化） | 提案 D4；两套版本展示口径互不穿透 |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd servers/agent-api && pnpm run test -- src/services/repo-knowledge-bases.test.ts
cd servers/agent-api && pnpm run test -- src/services/workflow/configured.repo.test.ts src/services/workflow/repo-templates.test.ts src/services/workflow/issues-event-handler.test.ts
cd servers/agent-api && pnpm run test -- src/services/cloud-host-issues-linkage.test.ts src/services/session.test.ts src/services/controller.test.ts
cd servers/agent-api && pnpm run test -- src/migrations/031-issues-linkage-workspace-label-index.test.ts
cd servers/agent-api && pnpm run test -- src/graphql/schemas/knowledge-base.test.ts src/graphql/schemas/controller.test.ts
cd servers/agent-api && pnpm run test
cd apps/agent-web && pnpm run test -- src/components/knowledge-base src/components/cloud-host src/components/settings
cd apps/agent-web && pnpm run test

# 类型 / 构建 / Lint
cd servers/agent-api && pnpm run build
cd apps/agent-web && pnpm run build && pnpm run lint

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md）
aspire start && aspire wait agent-api
cd tests/api && API_URL=<agent-api>/graphql CONTROLLER_API_URL=<controller-api> \
  INTERNAL_API_TOKEN=<token> pnpm test -- src/agent-api/cloud-host-issues-linkage.test.ts

# E2E（端口以 aspire describe 为准，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/local-controller-feature-parity.spec.ts --workers=1
```

## 8. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 云 / 本地分支共处同一函数（`listHosts`、`prepareWorkspace`、linkage 校验），改动误伤云路径 | 云回归用例全程保持绿（每 Phase 门槛）；分支隔离实现（本地追加 / 分支，云逻辑零改动） |
| R2 | 迁移 031 编号被并行需求抢占；线上索引替换期唯一性语义抖动 | 实现期再确认编号（F1 口径）；先建后删幂等（D3），云主机行 null 视为普通值语义零变化 |
| R3 | deprecated 字段被误删 / 值缺失导致旧前端崩 | T-LCP-SCH1 双写守卫 + T-LKB4 本地旧字段兼容值断言 |
| R4 | 多处错误文案 / 门禁常量漂移（历史返工高发点） | D7 常量单一来源；版本门禁沿用既有常量不新增（D12/F2） |
| R5 | 本地 Issues 触发误走 clone / setup 路径或静默降级 | T-LIEH1/T-LIEH2 显式断言无 clone 调用 + 明确失败码 `LOCAL_*` |
| R6 | 低版本 / 离线本地控制器提示口径分散 | `scanSupported=false` + 统一提示「升级本地控制器 agent-gear 后可加载」（Phase 1/2/4 文案复用） |
| R7 | 解绑级联失败残留标签 / 孤儿配置 | best-effort + 告警（D5），`cleanup` 幂等可重放 |

回滚：契约字段为增量 + 旧字段保留，回滚无破坏；迁移 031 可反向补建旧索引（幂等）；整体回退 agent-api / agent-web 版本即可，agent-gear 零改动。

## 9. 验收 checklist

- [ ] 契约评审通过（knowledge-base / cloud-host / agent-controller / workflow 四契约增量 + T-LCP-SCH1 双写守卫绿）。
- [ ] 代码实现完成：5 项能力对 `type=local` 开放；controller-api / agent-controller 零改动。
- [ ] 单元测试覆盖达标（T-LKB*、T-LRW*、T-LGS*、T-LGV*、T-LIL*、T-LIEH*、T-MIG31* 先红后绿；新增分支覆盖 ≥ 80%）。
- [ ] API 测试通过（API-LKB1~2 / API-LRW1 / API-LIL1~2 / API-LGV1，本地 + 云双口径）；E2E 测试通过（E2E-LCP1~6，PRD 1.3 成功标准逐条可验）。
- [ ] 云主机全部既有用例保持绿（零行为变化）；`type=github` 行为不变。
- [ ] 本地降级口径达标：离线不展示 / 明确失败码、版本不足提示升级、低版本 committer 优雅降级不阻断。
- [ ] 契约兼容达标：deprecated 旧字段并存、旧前端不崩（本地旧字段填控制器 id / name）。
- [ ] 解绑级联达标：本地控制器解绑 / 删除清理 REPO 来源已配置工作流与 Issues 联动配置 + 标签（best-effort）。
- [ ] 领域模型同步复核完成（§5）；`docs/engineering/AGENTS.md` 索引收口。
- [ ] 回归清单全勾：agent-api / agent-web 全量单测 + build + lint、tests/api / tests/e2e 全绿。

## 10. 相关文档

- 关联提案：[[../proposals/20261129-feat-local-controller-feature-parity.md]]（§3 契约、§4 数据模型、§5 核心流程与实现点、§6 决策 D1~D13、附录 A 代码事实 F1~F12）
- 关联 PRD：[[../../product/draft/20261129-local-controller-feature-parity.md]]
- 需求来源：[Deliay/z-agent-gear#613](https://github.com/Deliay/z-agent-gear/issues/613)；需求总 PR：[PR #618](https://github.com/Deliay/z-agent-gear/pull/618)（feat/local-controller-feature-parity → main，APPROVED）
- 关联 Contract：`contracts/knowledge-base.graphql`、`contracts/cloud-host.graphql`、`contracts/agent-controller.graphql`、`contracts/workflow.graphql`
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync）
- 领域模型文档：`docs/knowledges/domain/B0-知识库/`、`docs/knowledges/domain/60-工作流/`、`docs/knowledges/domain/A0-GitHub集成/`、`docs/knowledges/domain/30-控制器/`、`docs/knowledges/domain/40-云资源与Harness/`、`docs/knowledges/domain/02-上下文地图.md`
- 先例参考：[[20261116-feat-knowledge-base-repo-built-in.md]]（仓库知识库链路）、[[20261107-feat-workflow-template-project-persistence.md]]（仓库工作流模板链路）、[[20261025-feat-github-issues-workflow.md]] / [[20261026-fix-issues-workflow-force-worktree.md]]（Issues 联动链路）、[[20261029-feat-commit-author-settings-optimization.md]]（提交人链路）、[[20261117-feat-cloud-agent-gear-upgrade-optimization.md]]（版本服务）、[[20261102-feat-multi-tenant-phase2.md]] / [[20261124-feat-container-spec-tiered-billing.md]]（迁移先建后删先例）
