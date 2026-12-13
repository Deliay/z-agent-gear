---
description: 工作流实例化提速与一键批量配置 Harness / 模型实现方案（从提案拆解到可执行任务）——contracts/workflow.graphql 与 agent-api schema 扩展 NodeHarnessMappingInput.modeId/modelId（缺省保留 / null 清空 / 值覆盖 + 换 Harness 未显式传值归一清空），agent-api continuation 服务三态归一、完整 agentConfig 物化与 CAS 全对象写入（含 legacy null 回退），agent-web 六个工作流弹窗与节点编辑器改造（CONFIGURED 一步直达摘要 + 快速覆盖 + 高级微调、四处批量工具条、_uid 稳定标识与折叠模型、只读可展开、名称 64 单源、配置弹窗离线/能力兼容）；含实现顺序、TDD/DDD 落点、测试矩阵、无迁移执行顺序、上线单、F1~F20 代码事实核对、D1~D12 计划期裁决（含 PR #777 三条评审意见落实）与验收 checklist
type: Permanent
---

# 工作流实例化提速与一键批量配置 Harness / 模型（含节点编辑器修复）实现方案

**功能名称**: 工作流实例化提速与一键批量配置 Harness / 模型（含节点编辑器修复）
**关联提案**: [[../proposals/20261211-feat-workflow-instantiate-batch-config.md]]
**关联 PRD**: [[../../product/draft/20261211-workflow-instantiate-batch-config.md]]
**关联 Issue**: Deliay/z-agent-gear#769
**计划版本**: v1.0
**创建日期**: 2026-12-11
**feat-branch**: `feature/20261211-workflow-instantiate-batch-config`
**主 PR**: [Deliay/z-agent-gear#777](https://github.com/Deliay/z-agent-gear/pull/777)（PRD + 技术方案已 Approve；本计划与后续实现同 PR 追加提交）
**领域模型影响**: 无影响。本计划只拆解前端交互、客户端纯函数、契约可选字段与接续服务写入路径，不新增/修改领域概念、上下文边界、聚合、状态机与权限口径；`WorkflowInstance.nodes[].agentConfig`（`acpServerType` / `modeId` / `modelId` / `initNewWorktree`）为既有字段，`docs/knowledges/domain/**` 无需改动（理由见提案 §1.4）。

> 本计划是 [[../proposals/20261211-feat-workflow-instantiate-batch-config.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD / DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **评审状态**：PR #777 审查结论 **Approve**（2026-12-11，Deliay），无 inline comment；3 条非阻塞细节已在本计划 §8.3 逐项落实（换 Harness 缺省值归一清空、高级微调展开时隐藏外层快速覆盖栏、两处文档笔误已修正）。

## 1. 目标与范围

### 1.1 目标

按提案 §5 的技术设计拆解为可执行任务，落地「一步直达 + 四处批量配置 + 编辑器稳定性」三组能力：

1. **契约增量唯一**：`contracts/workflow.graphql` 的 `NodeHarnessMappingInput` 增加可选 `modeId` / `modelId`，agent-api 手写 schema 同构镜像；前端 codegen 自动收录，手写类型同步补齐。
2. **接续写入闭环（agent-api）**：`continueWorkflowInstance` 支持 Mode / Model 三态语义（缺省保留、`null`/空串清空、非空值覆盖），并在切换 Harness 且调用方未显式传值时把 Mode/Model 归一为 `null`；写入改为**整组 `agentConfig` 物化**（含 legacy `agentConfig: null` 回退），不做子路径 `$set`。
3. **前端交互改造（agent-web）**：
   - `CONFIGURED` 来源一步直达：目标表单 + 紧凑只读摘要 + 「立即实例化」；快速覆盖栏与可展开高级微调共用同一草稿；
   - `TEMPLATE` / `BLANK` 保留两步，第二步接入批量工具条；
   - 配置工作流 / 从仓库配置 / 实例化 / 离线接续四处统一「批量应用 Agent 配置」能力；
   - 节点编辑器 `_uid` 稳定标识、折叠模型、只读可展开、全部展开/折叠、标题摘要；
   - 实例化弹窗草稿/自动命名/Worktree 默认值/名称 64 字符修复；
   - 配置工作流弹窗默认控制器、离线绑定态与能力不兼容提示。
4. **收口**：TDD 全链路覆盖、独立 API 集成测试 spec、无数据库迁移、上线单与验收 checklist。

### 1.2 在范围

- `contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 的 `NodeHarnessMappingInput` 扩展；对应 schema 双写守卫。
- `servers/agent-api/src/services/workflow/continuation.ts` 的输入归一、校验、完整 `agentConfig` 物化与 CAS 写入。
- `apps/agent-web/src` 下工作流弹窗、节点编辑器、Agent 配置字段、批量工具条、纯函数与共享名称校验。
- `apps/agent-web/src/graphql/workflow.ts` 手写类型与 `src/graphql/generated/**` 生成物。
- 单元 / L2 真实浏览器 / L3 API 集成 / L4 单条黄金路径 E2E 与既有套件回归。

### 1.3 不在范围

（承接提案 §1.3，本计划不拆解）

- 实例化 / 配置 / 仓库配置三处 GraphQL 语义调整（仍以提交的完整节点图为唯一事实源）。
- 新增数据库字段、索引或数据迁移（`agentConfig.modeId` / `modelId` 已存在）。
- 控制器 Mode/Model 能力持久化与服务端强校验（提案决策 D6：只做 trim 与长度上限）。
- 批量应用扩展到人类/旗帜节点、会话行为、提示词、依赖等非 Agent 配置字段。
- 会话内 Mode/Model 切换、移动端专属布局、工作流模板编辑能力扩展。
- `admin-web`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller` 改动（理由见 §3.4）。
- 超出 1 条黄金路径的全栈 E2E 扩张；L2 可覆盖的布局/交互不上浮到 L4。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约先行<br/>workflow.graphql + agent-api schema 镜像<br/>双写守卫 T-WFSCHEMA1 先红"]
    P1["Phase 1 agent-api 接续服务<br/>三态归一 + 换 Harness 兜底 + 完整 agentConfig 物化<br/>T-CONT1 调整 + T-CONT2~7 先红"]
    P2["Phase 2 agent-web 纯函数与共享件<br/>_uid / 摘要 / 批量 patch / workflow-name / useAcpServerOptions<br/>T-WFN* / T-WFNAME* / T-WFH* 先红"]
    P3["Phase 3 agent-web 编辑器与四个入口<br/>WorkflowGraphEditor + BatchToolbar + 六个弹窗<br/>T-WFE* / T-WFI* / T-WFCON* / T-WFCO* / T-WFT* 先红"]
    P4["Phase 4 L2 browser + codegen + E2E 更新<br/>溢出/交互/焦点 + E2E-1/E2E-22 更新 + E2E-WIB1<br/>T-WFB*"]
    P5["Phase 5 QA 收口<br/>tests/api API-WFC7~13 + 全量回归 + 文档/上线单"]

    P0 --> P1
    P1 --> P3
    P0 --> P2
    P2 --> P3
    P3 --> P4
    P1 --> P5
    P4 --> P5
```

- **契约先行（Phase 0）**：`contracts/workflow.graphql` 是 agent-api 手写 schema、schema 双写守卫与前端 codegen 的唯一输入。先落契约与镜像，`T-WFSCHEMA1` 先红后绿。
- **Phase 1 与 Phase 2 可并行**：后端接续服务只依赖既有模型与契约；前端纯函数/共享件不依赖后端完成，可先按契约 fixture 单测。
- **Phase 3 依赖 Phase 2**：编辑器与弹窗共用 `_uid`、批量 patch、摘要、名称校验与选项 Hook。
- **Phase 4 依赖 Phase 3**：L2 真实浏览器用例验证真实 CSS 布局、焦点与窄视口；E2E 复用既有 fake controller。
- **Phase 5 依赖 Phase 1 / Phase 4**：API 集成测试依赖 agent-api 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-api → agent-web。契约字段为可选，旧前端零回归；但新前端提交 `modeId`/`modelId` 时旧 agent-api schema 会拒绝未知字段，因此**必须后端先发**。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`生成物` = 由 codegen 生成、禁止手改。无改动的子项目显式标注「零改动」并给理由。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 修改 | `NodeHarnessMappingInput`（:435-440）在 `acpServerType` 后增加 `modeId: String` / `modelId: String`，注释写入三态语义：**字段缺省 = 同一 Harness 保留原值，切换 Harness 时归一为 `null`；`null` / 空字符串 = 清空；非空字符串 = trim 后覆盖**；长度上限 128。`ContinueWorkflowInstanceInput` 注释同步「映射可携带 Mode/Model」。其余 input 不修改。 | 提案 §3.2/§3.3；PR #777 评审项 1 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 修改 | `NodeHarnessMappingInput`（:389-392）同构镜像上述 2 个可选字段与注释；服务端运行时不加载 `contracts/`，此文件是实际 schema。 | 提案 §3.1；common-rules「契约先行」 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 新增 `describe('NodeHarnessMappingInput 接续 Mode/Model 双写守卫')`（T-WFSCHEMA1，先红）：解析两份 SDL；断言 `NodeHarnessMappingInput` 在两份 schema 中都含 `modeId: String` / `modelId: String`；断言 `ContinueWorkflowInstanceInput.harnessMappings` 类型不变；断言不存在把 `modeId`/`modelId` 设为必填（`String!`）的写法。 | 提案 §3.1；既有 `workflow.test.ts` 双写范式 |
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | 手写 `NodeHarnessMappingInput`（:307-310）增加 `modeId?: string \| null` / `modelId?: string \| null`；`ContinueWorkflowInstanceInput` 注释同步三态语义。 | frontend-rules L1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | Phase 0 后执行 `pnpm --dir apps/agent-web run graphql:codegen`；禁止手改；`graphql:check` + `tsc -b` 门禁。 | frontend-testing-architecture §3 |

### 3.2 backend（agent-api）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/continuation.ts` | 修改 | ① `NodeHarnessMapping`（:15-18）增加可选 `modeId` / `modelId`；② 新增 `CONTINUATION_MESSAGES.modeModelInvalid = 'Mode/Model 配置不合法（长度上限 128）'`；③ 新增纯函数（文件内私有）`normalizeModeModelValue(raw)`：`undefined` 保持 `undefined`、`null`/空串/纯空白 → `null`、非空 → `trim()`，长度 >128 抛 `modeModelInvalid`；④ 新增 `resolveMappingAgentConfig(mapping, original)`：`modeId/modelId` 为 `undefined` 时，`acpServerType === original.acpServerType` 才保留 `original.modeId ?? null` / `original.modelId ?? null`，否则归一为 `null`；显式值走 ③；返回整组 `{ acpServerType, modeId, modelId, initNewWorktree: original.initNewWorktree ?? false }`；⑤ 在映射循环前按需解析 legacy 基础配置：`instance.nodes[].agentConfig` 为空时，用 `instance.configuredWorkflowId` 查 `ConfiguredWorkflow.findById(...).lean()`，按 `nodeKey` 回退到同节点配置，仍缺失则默认 `{ acpServerType: mapping.acpServerType, modeId: null, modelId: null, initNewWorktree: false }`（对齐 `instance.ts` 的 `backfillSnapshotFromConfigured` 回退口径）；⑥ CAS `$set` 从逐字段 `nodes.$[hN].agentConfig.acpServerType` 改为**整组对象** `nodes.$[hN].agentConfig = resolvedConfig`，避免 `agentConfig: null` 子路径写入报错与字段丢失；⑦ 成功后 `logger.debug({ instanceId, nodeCount, hasModeModelOverride }, 'workflow continuation harness config resolved')`，不打印 Mode/Model 原始敏感值。**其余校验顺序、CAS 过滤、Worktree 创建/回滚、FAILED 收敛、缓存失效零变更。** | 提案 §3.3/§3.4/§5.8；PR #777 评审项 1 |
| `servers/agent-api/src/services/workflow/continuation.test.ts` | 修改 | 调整既有 T-CONT1 断言：`$set` 中不再是 `nodes.$[h0].agentConfig.acpServerType`，而是 `nodes.$[h0].agentConfig` 整组对象；新增 T-CONT2~7（见 §5）。 | TDD；提案 §3.3 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 零改动 | `continueWorkflowInstance` resolver（:444-455）只做鉴权与 `continueWorkflowInstance(userId, id, args.input as never)` 透传，输入字段变化由 schema + service 承接；resolver 单测现有「透传 input」断言不变。 | F7 |
| `servers/agent-api/src/models/workflow-instance.ts` / `configured-workflow.ts` | 零改动 | `agentConfig` 子 Schema 已含 `acpServerType` / `modeId` / `modelId` / `initNewWorktree`（`workflow-instance.ts:19-27`、`configured-workflow.ts:8-16`），无字段/索引/默认值变更。 | 提案 §4.1；F8 |

### 3.3 frontend（agent-web）

#### 3.3.1 纯函数与共享件（Phase 2）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/workflow-name.ts` | 新增 | 单源导出 `WORKFLOW_NAME_MAX_LENGTH = 64` 与 `validateWorkflowName(raw: string): string \| null`（`trim()` 后空 → `名称不能为空`，>64 → `名称最多 64 个字符`）。文案与 `WorkflowInstancePage` 现状逐字一致，避免测试与用户可见文案漂移。 | 提案 §5.6 D10；F11 |
| `apps/agent-web/src/components/workflow/template-validation.ts` | 修改 | ① `EditableNode` 增加客户端必需字段 `_uid: string`；新增 `createNodeUid()`（优先 `crypto.randomUUID()`，缺失时模块级单调计数器 `uid-<n>`）；`createEmptyNode` / `templateNodeToEditable` / `configuredNodeToEditable` 均生成 `_uid`；`toNodeInput` / `toConfiguredNodeInput` 保持显式字段映射，不提交 `_uid`；② 新增 `AgentConfigSelection` 类型与 `applyAgentConfigBatch(nodes, selection, { onlyUnconfigured })`：目标只含 `type==='AI'`（`onlyUnconfigured` 再过滤 `!agentConfig?.acpServerType`），新 `agentConfig = { acpServerType, modeId, modelId, initNewWorktree: node.agentConfig?.initNewWorktree ?? false }`，人类/旗帜节点与非目标字段原样保留，返回新数组与新对象并给出 `affectedCount`；③ 新增 `summarizeNodes(nodes, options)`：输出 `total`、`byType`（HUMAN/AI/FLAG）、`harnessGroups`（`{acpServerType, modeId, modelId, count}[]`）、`missingHarness`（节点名数组）、`unavailableHarness`（节点名数组）、`worktreeRequired`（节点名数组，口径 `requiresWorktree && agentConfig?.initNewWorktree`）、`blockedReason`（首个阻断原因：名称/工作区/缺 Harness/不可用 Harness/非 Git 需 Worktree）；纯函数无 React 依赖；④ 保留既有校验函数与文案。 | 提案 §5.2/§5.3/§5.5；PRD 功能点 1/2/4/7 |
| `apps/agent-web/src/hooks/useAcpServerOptions.ts` | 新增 | 封装 `GET_ACP_SERVER_OPTIONS` + `REFRESH_ACP_SERVER_OPTIONS`：入参 `(controllerId, acpServerType)`，返回 `{ modes, models, probing, refreshing, refresh }`；`skip` 条件为两者任一为空；`refresh()` 成功后 refetch 同一查询、失败返回 `false`（由调用方统一 toast「刷新失败，可重试」）；同一 `controllerId + acpServerType` 依赖 Apollo 变量级缓存天然复用，不新增轮询。 | 提案 §5.4；F12 |
| `apps/agent-web/src/components/workflow/AgentOptionField.tsx` | 新增 | 从 `WorkflowGraphEditor` 抽出 `AgentOptionField`（原 :111-176）：有选项时渲染下拉 + 「留空（默认）」哨兵，无选项时退化为文本输入（占位「留空则由会话内切换」），`probing` 提示保留；供单节点字段、批量工具条、接续映射行共用。 | 提案 §5.4 |
| `apps/agent-web/src/components/workflow/BatchAgentConfigToolbar.tsx` | 新增 | 批量应用工具条：Harness / Mode / Model 三字段（`AgentOptionField` + `useAcpServerOptions`）、「仅填充未配置的 AI 节点」开关、「应用到全部 AI 节点」按钮；无 AI 节点/未选 Harness/Harness 列表为空时禁用并提示；应用后由父组件回传 `affectedCount`，`0` 时提示「没有需要填充的 AI 节点」；不直接持有节点图，只上报 `(selection, {onlyUnconfigured})`。 | PRD 功能点 4；提案 §5.3；F13 |

#### 3.3.2 节点编辑器（Phase 3）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/workflow/WorkflowGraphEditor.tsx` | 修改 | ① `AgentConfigFields`（:521-580）改为「标题行 + 刷新选项按钮 + 3 列字段网格」：标题行右侧放刷新按钮，`grid gap-3 sm:grid-cols-3` 只放 Harness / Mode / Model 三个控件，修复第四个子项掉行；② Harness `onValueChange`（:537）统一改为 `onChange({ acpServerType: v, modeId: '', modelId: '' })`，单节点切换即清空旧 Mode/Model；③ `SortableNodeItem` 的 dnd id（:289）与 `SortableContext items`（:812）、React `key`（:817）全部改用 `node._uid`；`onToggleCollapse` / `onRemove` / `collapsed` 集合键改为 `_uid`；`handleDragEnd` 按 `_uid` 定位源/目标索引；④ `collapsed` 初始为全部 `_uid`；`addNode()` 不再加入集合（新节点默认展开）；删除节点移除对应 `_uid`；新增 `resetKey?: string` prop，变化时重置为全部 `_uid`；⑤ 折叠按钮不再因 `readOnly` 禁用（仅类型切换、拖拽、删除、输入保持禁用）；顶部工具栏新增「全部展开 / 全部折叠」，只读模式不渲染「添加节点」；⑥ 折叠标题行展示节点名称/类型与 AI 节点 `Harness · Model` 摘要（无配置显示「未配置」，只读模板显示「模板不含 Agent 配置」）；将 `AgentConfigFields` 与 `SessionBehaviorFields` 移入 `!isCollapsed` 展开体，消除卡片套卡片；⑦ `showAgentConfig && !readOnly` 时在编辑器顶部挂载 `BatchAgentConfigToolbar`，应用 `applyAgentConfigBatch` 后 `onNodesChange(next.nodes)` 并 toast 覆盖数量。 | 提案 §5.4/§5.5/§5.9；PRD 功能点 5/6/7 |
| `apps/agent-web/src/components/workflow/TemplateEditorDialog.tsx` | 修改 | 传入 `resetKey={template?.id ?? 'new'}`；只读查看复用编辑器新增的折叠能力，不增加保存入口；`readOnly` 语义不变。 | 提案 §5.9；PRD 功能点 6 |
| `apps/agent-web/src/components/workflow/ConfigureRepoWorkflowDialog.tsx` | 修改（最小） | 传入 `resetKey={template?.fileName ?? 'none'}`，切换仓库模板时折叠态重置；批量工具条由 `WorkflowGraphEditor` 自动挂载，不重复实现。 | PRD 功能点 4/7 |
| `apps/agent-web/src/components/workflow/EditInstanceNodeDialog.tsx` | 零改动 | 复用 `AgentConfigFields`，自动获得「切换 Harness 清空 Mode/Model」「刷新按钮收进标题行」行为；本入口不在四处批量范围内。 | PRD 功能点 5 |

#### 3.3.3 实例化弹窗（Phase 3）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx` | 修改 | ① 状态机分流：`source === 'CONFIGURED'` 不再进入 Step 2，选择工作流后在当前屏渲染摘要、快速覆盖栏、「高级：微调节点配置」折叠区与「立即实例化」；`TEMPLATE` / `BLANK` 保留两步；② 草稿幂等：新增 `draftSourceKey = \`${source}:${sourceId}\`` 与 `ensureDraft()`，仅 key 变化时按来源派生 `draftNodes`，`goToConfig` / 摘要渲染 / 提交前复用同一草稿，禁止每次进入 Step 2 重载覆盖修改；③ 自动命名：`autoFilledNameRef` 记录最近自动填充值，仅在名称空或等于 ref 时随来源更新；④ Worktree 默认值：打开时先 `userTouchedWorktreeRef.current = false` 再计算默认勾选，Git 探测延迟返回仅在 `!touched` 时置勾选；⑤ 名称校验：使用 `validateWorkflowName`，>64 即时提示并阻止提交；⑥ 摘要由 `summarizeNodes` 派生，`worktreeRequired`/`blockedByGit` 使用 `requiresWorktree && agentConfig?.initNewWorktree` 对齐服务端 `instance.ts` 的 `needsWorktree` 口径（叠加 `createWorkflowWorktree` 开关）；⑦ 快速覆盖复用 `BatchAgentConfigToolbar` + `applyAgentConfigBatch`，只影响 `draftNodes`；⑧ 当 `advancedOpen === true` 时隐藏外层快速覆盖栏（避免与编辑器内批量工具条同屏双栏，PR #777 评审项 2），收起后恢复；⑨ 提交仍走 `INSTANTIATE_WORKFLOW` 全量 `input.nodes`，`CONFIGURED` 同时携带 `configuredWorkflowId`；`toConfiguredNodeInput` 自动剔除 `_uid`。 | 提案 §5.1/§5.2/§5.3/§5.6；PRD 功能点 1/2/8/9；PR #777 评审项 2 |
| `apps/agent-web/src/components/workflow/ConfigureWorkflowDialog.tsx` | 修改 | ① 新建模式仅在「在线控制器恰好 1 台」且尚未选择时自动选中；0 台或 ≥2 台保持手选；② 编辑模式把已绑定控制器并入选项：在线正常展示，离线展示「<名称> · 离线」并保留绑定值；`boundControllerOffline` 时阻止保存并提示「当前控制器已离线，请选择在线控制器」；③ 控制器切换后用 `availableAcpTypes` 比对每个 AI 节点的 `agentConfig.acpServerType`，列出不兼容节点并提示需批量/逐节点改选，不静默清空；能力查询变量切换期间显示「正在获取能力清单」而非用旧结果误判；④ 模板载入 effect（:111-116）补 `if (!open) return`，避免关闭动画期间重置 `nodes`；⑤ `resetKey` 传入模板 id。 | 提案 §5.7；PRD 功能点 10；F14/F15 |
| `apps/agent-web/src/components/workflow/ContinueWorkflowDialog.tsx` | 修改 | ① 把 `overrides: Record<nodeId, string>` 升级为 `mappings: Record<nodeId, {acpServerType, modeId, modelId}>`；② 每个未完成 AI 节点默认三元组：原 Harness 在当前能力清单内则沿用原 Harness + 原 Mode/Model，否则整体清空待改选；③ 新增行内 `HarnessMappingRow`（内部调用 `useAcpServerOptions` 探测该 Harness 的 Mode/Model，复用 `AgentOptionField`）；④ 切换 Harness 原子清空该行 Mode/Model；⑤ 映射区顶部挂载 `BatchAgentConfigToolbar`，作用于「全部未完成 AI 节点」，可选「仅填充未配置」；⑥ 提交时为每个未完成节点显式携带 `modeId` / `modelId`（空值用 `null`），不再依赖缺省保留；⑦ 控制器切换时清空 mappings 并按新能力重新初始化；⑧ 「确认接续」仍要求恰好覆盖全部未完成 AI 节点且 Harness 可用。 | 提案 §3.3/§5.8；PRD 功能点 4；F16 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx` | 修改 | 删除本地 `WORKFLOW_NAME_MAX_LENGTH` / `validateName`（:39-48），改为 `import { WORKFLOW_NAME_MAX_LENGTH, validateWorkflowName } from '@/lib/workflow-name'`；重命名校验调用点（:209/:351/:362/:372）与 64 字符提示（:340）复用同一函数，保持现有文案。 | 提案 §5.6 D10；PRD 功能点 9 |

### 3.4 其他运行时子项目（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 工作流模板/已配置/实例与接续均在 agent-api；admin 后台无工作流用户面（提案 §2.1）。 |
| `servers/controller-api` | 零改动 | 能力清单 `acp:check` / `acp:probe-options` 与 Worktree 通道现成；接续契约扩展不改变 controller 协议。 |
| `servers/cloud-controller` | 零改动 | 云电脑生命周期与工作流节点配置无交集。 |
| `packages/agent-controller` | 零改动 | 接续由 agent-api 写库，agent-controller 不接触 `NodeHarnessMappingInput`；Mode/Model 已由 `acp:start` 既有字段下发。 |
| `apps/admin-web` | 零改动 | 管理后台无工作流实例化/配置 UI（提案 §1.3）。 |

### 3.5 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据库迁移 | **无**。`workflowinstances` / `configuredworkflows` 的 `agentConfig` 四字段已存在（`models/workflow-instance.ts:25-32`、`models/configured-workflow.ts:8-16`），无集合/字段/索引/数据回填变更。 |
| 依赖安装 | 无新增 npm/pnpm 依赖；`@dnd-kit`、Apollo v4、React 19 均既有。 |
| Aspire / 部署 | `aspire/AgentGear.AppHost/AppHost.cs` 与 `aspire/manifest/docker-compose.yaml` 零改动；无新增容器、端口或 K8s manifest。 |
| 契约生成 | 契约变更后必须执行 `pnpm --dir apps/agent-web run graphql:codegen`，提交 `src/graphql/generated/{schema,operations}.ts`；`graphql:check` + `tsc -b` 为 PR 硬门禁。 |
| 日志 | 前端统一 `src/lib/logger.ts`：仅开发/显式日志级别记录「批量应用 affectedCount」「来源切换」「接续提交 nodeCount」；不打印提示词、完整请求体。后端沿用 `workflow-continuation` child logger，新增 `debug` 事件（`instanceId` / `nodeCount` / `hasModeModelOverride`），不新增 span、不打印 Mode/Model 值。 |
| 环境变量 | **无新增**；复用 `MONGODB_URI` / `REDIS_URI` / `LOG_LEVEL` / `OTEL_*` 等既有配置。 |
| 兼容性 | 旧客户端只传 `nodeId` + `acpServerType`：Harness 不变时保留原 Mode/Model；切换 Harness 时清空（评审项 1）。旧前端不提交 `modeId`/`modelId`，schema 可选字段零回归。 |

### 3.6 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | T-WFSCHEMA1 契约双写守卫（§3.1）。 | 提案 §3.1 |
| `servers/agent-api/src/services/workflow/continuation.test.ts` | 修改 | T-CONT1 调整 + T-CONT2~7（§5）。 | TDD |
| `apps/agent-web/src/components/workflow/__tests__/template-validation.test.ts` | 修改 | T-WFN1~5：`_uid` 唯一/不进提交载荷；批量 patch；摘要；legacy 归一；空目标 count=0。 | §5 |
| `apps/agent-web/src/lib/__tests__/workflow-name.test.ts` | 新增 | T-WFNAME1~3：trim、空、64/65 边界、文案逐字。 | §5 |
| `apps/agent-web/src/hooks/__tests__/useAcpServerOptions.test.tsx` | 新增 | T-WFH1~2：无 Harness 不发查询；探测/刷新/失败返回。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/BatchAgentConfigToolbar.test.tsx` | 新增 | T-WFBAT1~4：禁用条件、onlyUnconfigured、覆盖数量提示、Harness 切换清空。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphEditor.test.tsx` | 新增 | T-WFE1~8：`_uid` 折叠/删除/拖拽不串位；nodeKey 编辑不失焦；只读可展开；全部展开/折叠；新增节点展开；标题摘要；Harness 切换清空 Mode/Model；刷新按钮位置（DOM 结构）。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphEditor.browser.test.tsx` | 新增 | T-WFB1：窄视口 375px + 超长节点名/摘要无横向溢出；只读展开真实点击。 | frontend-testing-architecture §4 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.test.tsx` | 修改 | T-WFI1~8：CONFIGURED 一屏摘要/立即实例化；TEMPLATE/BLANK 两步；往返不丢修改；自动命名；Worktree 默认值；64 校验；高级展开隐藏外层快速栏；快速覆盖计数。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.browser.test.tsx` | 新增 | T-WFB2：窄视口摘要/高级区无横向溢出，真实交互展开/收起。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/ConfigureWorkflowDialog.test.tsx` | 新增 | T-WFCON1~4：单在线控制器默认；离线绑定态与保存阻断；能力不兼容提示；关闭中不重置节点。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/ConfigureRepoWorkflowDialog.test.tsx` | 修改 | 断言 `WorkflowGraphEditor` 收到 `showAgentConfig` 与 `resetKey`（批量工具条由编辑器内部测试覆盖）。 | §5 |
| `apps/agent-web/src/components/workflow/__tests__/ContinueWorkflowDialog.test.tsx` | 修改 | T-WFCO1~6：三元组默认值；Harness 切换清空；批量应用；onlyUnconfigured；提交显式 `modeId`/`modelId`；控制器切换重置。 | §5 |
| `apps/agent-web/src/components/__tests__/TemplateEditorDialog.test.tsx` | 修改 | T-WFT1~2：只读折叠可点击、全部展开/折叠、无可编辑控件。 | §5 |
| `tests/api/src/agent-api/workflow-continuation.test.ts` | 修改 | 新增 T-WFC7~13（API-WFC7~13），并调整查询 fragment 增加 `agentConfig { modeId modelId }`；复用既有 fake controller / workspace / instance 夹具。 | 独立 spec |
| `tests/e2e/src/workflow.spec.ts` | 修改 | 更新 E2E-1（CONFIGURED 一步直达）、E2E-22（Worktree 默认值同屏）；新增 E2E-WIB1（快速覆盖 + 高级微调往返，`isolated`、非 `@smoke`）。 | frontend-testing-architecture §6 |
| 既有套件 | 回归 | `tests/api` 全量、`servers/agent-api` 单测、`apps/agent-web` unit/browser 全绿；重点 `workflow-continuation.test.ts`、`workflow.test.ts`、`WorkflowDetailRefactor.test.tsx`、`SessionBehaviorFields.test.tsx`。 | PRD §4.3 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261211-feat-workflow-instantiate-batch-config-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」组织，每个 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写（T-WFSCHEMA1）→ Phase 0 先红：两份 SDL 均含可选 `modeId`/`modelId`。
  - 接续服务（T-CONT2~7）→ Phase 1 先红：三态归一、换 Harness 清空、长度 128、完整物化、legacy 回退、整组 `$set`。
  - 纯函数（T-WFN1~5 / T-WFNAME1~3）→ Phase 2 先红：`_uid`、批量 patch、摘要、名称边界。
  - 选项 Hook（T-WFH1~2）→ Phase 2 先红：skip 条件、刷新失败。
  - 编辑器（T-WFE1~8）→ Phase 3 先红：折叠键稳定、只读可展开、全部展开/折叠、标题摘要、Harness 清空。
  - 弹窗（T-WFI / T-WFCON / T-WFCO / T-WFT）→ Phase 3 先红：分流、草稿、自动命名、默认值、批量、提交三元组。
  - L2 浏览器（T-WFB1~2）→ Phase 4 先红：375px 无横向溢出、真实展开/收起。
  - API（API-WFC7~13）→ Phase 5 先红：真实 GraphQL + Mongo 断言。
- **绿（最小实现）**：仅写通过当前测试的代码；先落单节点 Harness 清空，再落批量 patch；先落摘要字段，再落阻断原因。
- **重构**：全绿后收敛单一来源——
  - `createNodeUid` / `summarizeNodes` / `applyAgentConfigBatch` 只在 `template-validation.ts` 实现；
  - `validateWorkflowName` 只在 `lib/workflow-name.ts` 实现；
  - `useAcpServerOptions` 只保留一份探测/刷新逻辑；
  - 服务端三态归一与完整物化只在 `continuation.ts` 私有函数；
  - 批量工具条 UI 只保留 `BatchAgentConfigToolbar`，四个入口复用。
  **RED 状态不重构。**
- **测试纪律**：调整 T-CONT1 时必须显式断言新的整组 `agentConfig` 写入；`_uid` 引入后全局检索 `createEmptyNode` / `EditableNode` 字面量夹具补齐字段；`GetWorkflowInstance`/`WorkflowInstance` 查询 fragment 增补 `modeId`/`modelId` 后回填断言。

### 4.2 DDD 领域模型落点（Domain Model Sync）

- 提案与 PRD 已判定**领域模型无影响**：本次只调整「模板 → 已配置 → 实例 → 接续」的呈现与批量编辑，`agentConfig` 四字段、接续语义、AI 节点 Harness 必填均为既有事实；一步直达仍以提交的完整节点图为唯一事实源。
- **`docs/knowledges/domain/**` 零改动**：不新增/修改上下文、聚合、字段、状态机、事件或权限；`60-工作流/00-上下文概览.md` 的对外契约仍指向 `contracts/workflow.graphql`，可选字段细化不改变领域描述。
- 实现期如发现代码事实与领域模型不一致（例如 `instance.ts` 的 `needsWorktree` 口径、`agentConfig` 回退规则），按 `common-rules.md`「代码 > 契约 > 领域模型」以代码为准回写；本计划 §8.1 F8/F10 已记录当前代码事实，暂未发现需要回写的领域模型差异。
- 领域模型同步与实现同分支同 PR；PR 描述中声明「本次无领域模型变更」。

## 5. 测试矩阵

> 命名空间：**WF**（workflow instantiate/batch config）。单测 `T-WF*`、API `API-WFC*`、E2E `E2E-WIB1`。全仓检索无同名冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-WFSCHEMA1 | `NodeHarnessMappingInput` 扩展 | 两份 SDL 均含可选 `modeId: String` / `modelId: String`；`harnessMappings` 类型不变；非必填；`parse` 不抛错 |
| 后端单测 | T-CONT1（调整） | 接续主路径 | `$set['nodes.$[h0].agentConfig']` 为整组对象（含 `acpServerType/modeId/modelId/initNewWorktree`）；`sessionId` 清空；history 追加；arrayFilters 不变 |
| 后端单测 | T-CONT2 | 旧客户端 + Harness 不变 | `modeId`/`modelId` 缺省 → 保留原值（含原值为 null）；`initNewWorktree` 保留 |
| 后端单测 | T-CONT3 | 旧客户端 + 切换 Harness | 缺省 `modeId`/`modelId` → 归一 `null`，不残留上一 Harness 值（PR #777 评审项 1） |
| 后端单测 | T-CONT4 | 显式清空/覆盖 | `null`/`''`/纯空白 → `null`；非空字符串 trim 后写入；`modeId` 与 `modelId` 可独立三态 |
| 后端单测 | T-CONT5 | 长度校验 | `trim()` 后 128 通过；129 抛 `Mode/Model 配置不合法（长度上限 128）`；校验先于写库，失败零改动 |
| 后端单测 | T-CONT6 | legacy 完整物化 | `agentConfig: null` 节点按 `configuredWorkflowId` + `nodeKey` 回退原 `modeId/modelId/initNewWorktree`；无配置回退默认 `false`；无子路径写入 |
| 后端单测 | T-CONT7 | 写入形态与回归 | 每映射恰一个整组 `agentConfig`；DONE 节点零改动；未完成 `sessionId` 清空；并发 CAS 与 Worktree 回滚不变 |
| 前端纯函数 | T-WFN1 | `_uid` 稳定标识 | `createEmptyNode` / 两种转换均生成唯一 `_uid`；`crypto.randomUUID` 缺失时回退 `uid-<n>`；重复调用不重复 |
| 前端纯函数 | T-WFN2 | 提交剔除 `_uid` | `toNodeInput` / `toConfiguredNodeInput` 不包含 `_uid`，且既有字段逐字保留 |
| 前端纯函数 | T-WFN3 | 批量 patch | 只改 AI；`onlyUnconfigured` 只补空；保留 `initNewWorktree`/提示词/阶段/依赖/会话行为；不可变；`affectedCount` 正确；0 目标不产生修改 |
| 前端纯函数 | T-WFN4 | 摘要 | `total/byType/harnessGroups/missingHarness/unavailableHarness/worktreeRequired` 正确；`worktreeRequired` 仅 `requiresWorktree && initNewWorktree`；阻断原因优先级稳定 |
| 前端纯函数 | T-WFN5 | legacy/只读归一 | `agentConfig: null` 节点摘要显示「未配置」；只读模板不入摘要伪造值；类型分布含 FLAG |
| 名称校验 | T-WFNAME1~3 | 64 单源 | trim 后空 → 名称不能为空；64 通过；65 提示「名称最多 64 个字符」；实例化与重命名共用 |
| Hook | T-WFH1~2 | 选项探测 | `controllerId`/Harness 为空不发查询；探测中 `probing`；刷新成功 refetch；刷新失败返回 false 且不阻断字段编辑 |
| 批量工具条 | T-WFBAT1~4 | 四处共用 UI | 无 AI/未选 Harness/无可用 Harness → 应用禁用；onlyUnconfigured 语义；应用后提示覆盖 N；切换 Harness 清空 Mode/Model |
| 编辑器 | T-WFE1~8 | 稳定性/只读/折叠 | 拖拽/删除后折叠跟随 `_uid` 不串位；编辑 `nodeKey` 输入框不失焦；只读折叠可点、编辑控件全禁用；全部展开/折叠；新增节点默认展开；标题摘要；Harness 切换清空；刷新按钮在标题行（DOM 顺序） |
| 实例化 | T-WFI1~8 | 一步直达与状态修复 | CONFIGURED 同屏摘要 + 「立即实例化」；TEMPLATE/BLANK 两步；上一步/下一步保留修改；自动命名仅在未手输时更新；Worktree 每次打开重算；64 阻止提交；`advancedOpen` 隐藏外层快速栏且收起保留修改；快速覆盖只影响草稿并提示数量 |
| 配置弹窗 | T-WFCON1~4 | 控制器体验 | 仅 1 台在线默认选中；0/≥2 不自动；编辑离线控制器显示「原控制器 · 离线」且保存阻断；切换控制器列出不兼容节点；关闭中不重置 nodes |
| 接续弹窗 | T-WFCO1~6 | 三元组与提交 | 默认沿用可用原 Harness + Mode/Model；不可用整体清空；切换 Harness 清空该行 Mode/Model；批量应用全部未完成节点；onlyUnconfigured 只补空；提交显式 `modeId`/`modelId`（空为 `null`）；控制器切换重置 mappings |
| 只读模板 | T-WFT1~2 | 只读查看 | 折叠可展开、全部展开/折叠；输入/类型/删除/添加节点均不渲染或禁用；无保存入口 |
| L2 browser | T-WFB1~2 | 真实布局 | 375px + 超长节点名/摘要 + 全展开：`expectNoHorizontalOverflow`；真实点击展开/收起；高级区展开后无双批量栏 |
| API 集成 | API-WFC7~13 | 见独立 spec | [[20261211-feat-workflow-instantiate-batch-config-api-spec.md]] §4 |
| E2E | E2E-WIB1 + E2E-1/E2E-22 更新 | 黄金路径 | CONFIGURED 一屏实例化；快速覆盖提示数量；高级展开/收起保留节点修改；Worktree 默认值同屏可见（`isolated`，非 `@smoke`） |
| 回归 | 既有全量 | 零回归 | `tests/api` 全量 + agent-api 单测 + agent-web unit/browser 全绿；配置/实例化/接续既有错误文案与状态机不变 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workflowinstances.nodes[].agentConfig` | agent-api 唯一写方 | 四字段已存在（`models/workflow-instance.ts:19-27`） | 接续时整组物化写入：`{ acpServerType, modeId, modelId, initNewWorktree }`；`modeId`/`modelId` 可为 `null` | **无** |
| `workflowinstances.nodes[].agentConfig.modeId/modelId` | agent-api | 既有字段，当前接续不写 | 本期接续可写：缺省保留（同 Harness）/换 Harness 清空/显式覆盖 | **无** |
| `workflowinstances.nodes[].agentConfig.initNewWorktree` | agent-api | 既有字段 | 接续不改写内容，但整组写入时从原配置/回退配置/默认 `false` 物化，避免丢失 | **无** |
| `configuredworkflows.nodes[].agentConfig` | agent-api | 四字段已存在（`models/configured-workflow.ts:8-16`） | 仅作为 legacy 回退来源读取；配置/实例化仍走全量节点图 | **无** |
| `contracts/workflow.graphql` | 契约文件 | `NodeHarnessMappingInput` 仅 2 字段 | 增加可选 `modeId` / `modelId` | **无 DB 迁移** |

**执行顺序**：

1. **Phase 0**：落 `contracts/workflow.graphql` 与 agent-api 手写 schema 镜像；跑 `T-WFSCHEMA1`（先红后绿）；前端执行 `graphql:codegen` 并提交生成物。
2. **Phase 1**：修改 `continuation.ts` 与单测；无模型/迁移改动，直接部署即可。
3. **Phase 2~4**：前端纯函数、编辑器、弹窗、L2 browser、E2E 更新；无数据库动作。
4. **Phase 5**：API 集成测试；确认 `workflowinstances` / `configuredworkflows` 集合索引与字段未发生变化（无新增迁移编号，不需要 `runMigrations` 登记）。
5. **回滚/兼容**：`modeId`/`modelId` 为既有可空字段，回退后端不会损坏数据；无回滚脚本、无索引 drop。

## 7. 上线单

### 7.1 发布步骤

1. **前置检查**：
   - 契约评审通过：`contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 双写一致（T-WFSCHEMA1 绿）；
   - `pnpm --dir apps/agent-web run graphql:codegen` 已执行且 `graphql:check` / `build` 通过；`pnpm -r test` / `pnpm -r run build` / 前端 `lint` 全绿；
   - 无新增依赖、无迁移、无环境变量。
2. **发版顺序**（向后兼容）：
   1. **agent-api**：上线接续契约扩展与服务端归一/物化。旧前端只传 `nodeId` + `acpServerType`，行为为「Harness 不变保留 Mode/Model、切换 Harness 清空」，与旧客户端零回归。
   2. **agent-web**：上线一步直达、批量工具条、编辑器修复与新接续弹窗。必须晚于 agent-api，避免新前端提交 `modeId`/`modelId` 被旧 schema 拒绝。
3. **无灰度开关**：新交互为前端显式操作；后端仅扩展既有 mutation 入参，默认行为兼容。无需 feature flag。
4. **验证冒烟**（真实环境）：
   1. 新建/更新一条含 ≥3 个 AI 节点的已配置工作流；
   2. 打开「实例化工作流」→ 选择已配置工作流 → 同屏看到摘要与「立即实例化」→ 点击成功进入实例详情；
   3. 快速覆盖栏选择 Harness/Mode/Model → 提示覆盖 N 个节点 → 高级区展开确认节点已更新 → 收起后修改仍在 → 实例化成功；
   4. 「配置工作流」「从仓库配置」「实例化（模板/空白）」「离线接续」四处均出现批量工具条，应用后节点即时变化；
   5. 单节点与批量切换 Harness → Mode/Model 立即清空；
   6. 内置模板只读打开 → 展开/折叠任一节点、全部展开/全部折叠均可用，控件不可编辑；
   7. 控制器离线后打开接续弹窗 → 默认沿用可用原 Harness；切换 Harness → Mode/Model 清空；提交后重新查询实例，`agentConfig` 为新三元组；
   8. 旧客户端（仅传 Harness 映射）接续：Harness 不变时 Mode/Model 保留；换 Harness 时被清空。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api（与发布相反；新前端依赖新 schema 的可选字段，必须先退前端）。
- **交叉兼容**：
  - 新 agent-api + 旧 agent-web：旧前端不传 `modeId`/`modelId`，Harness 不变时保留原值，零回归；
  - 旧 agent-api + 新 agent-web：新前端提交额外字段会被旧 schema 视为未知字段而报错，因此**禁止该组合**；回滚时必须前端先退。
- **数据兼容**：`modeId`/`modelId` 为既有可空字段，回退后数据仍可读；无迁移脚本、无索引变更、无需清理。
- **运行期止损**：如接续写入异常，可临时回退 agent-api 版本；已写入的 `modeId`/`modelId` 不影响旧逻辑（旧逻辑只读 `acpServerType`）。

### 7.3 监控告警

- **日志**：`component='workflow-continuation'`；接续成功 `info`（一次操作一条，含 `instanceId`/`nodeCount`/`hasModeModelOverride`）；详细归一 `debug`；错误进 `err` 字段。禁止打印 Mode/Model 原值、提示词、完整请求体。
- **指标**：接续成功率、`Mode/Model 配置不合法` 拒绝数、接续后节点 `FAILED(CONTROLLER_UNAVAILABLE)` 数量、前端批量应用触发次数（仅开发/显式日志级别）。
- **告警**：接续 mutation 错误率突增；`Mode/Model 配置不合法` 持续出现（可能前端未 trim 或旧客户端传超长值）；接续后实例 `agentConfig` 缺失 `initNewWorktree` 的异常比例（物化回归）。
- **不变量看护**：接续成功后每个未完成 AI 节点都有完整 `agentConfig`；DONE 节点配置与会话不变；同一实例并发接续仍只成功一次；Mode/Model 不出现跨 Harness 残留。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 本需求不新增任何环境变量 |
| `MONGODB_URI` | agent-api | 复用 | 本地默认 | 接续读写 `workflowinstances` / `configuredworkflows` |
| `REDIS_URI` | agent-api | 复用 | 本地默认 | 接续后实例缓存失效 |
| `LOG_LEVEL` / `OTEL_*` | 全部 | 复用 | — | 调试日志与链路导出（未配置 OTLP endpoint 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | 契约现状：`contracts/workflow.graphql:435-440` 的 `NodeHarnessMappingInput` 仅 `nodeId` / `acpServerType`；`ContinueWorkflowInstanceInput`（:442-453）`harnessMappings` 必填。**无 `modeId`/`modelId`**（全仓该 input 0 匹配）。 |
| F2 | 服务端镜像：`servers/agent-api/src/graphql/schemas/workflow.ts:389-392` 同构仅 2 字段；运行时不加载 `contracts/`，手写 `workflowTypeDefs` 才是实际 schema。既有双写守卫 `workflow.test.ts` 只覆盖会话行为字段，未覆盖 `NodeHarnessMappingInput`。 |
| F3 | 接续服务：`continuation.ts:15-18` `NodeHarnessMapping` 仅 2 字段；:109-135 校验映射完整性/能力；:167-180 以 `nodes.$[hN].agentConfig.acpServerType` 逐字段写入；`CONTINUATION_MESSAGES`（:28-40）无 Mode/Model 文案；成功路径 :219-234 仍按 RUNNING/REWORK 收敛 FAILED。 |
| F4 | 实例模型：`workflowinstances.nodes[].agentConfig` 为独立子 Schema（`models/workflow-instance.ts:19-27`），四字段已存在；`configuredWorkflowId`（:136）用于回溯；`instance.ts:219` 的 `needsWorktree = nodes.some(n => n.requiresWorktree && n.agentConfig?.initNewWorktree)`，与提案摘要口径一致。 |
| F5 | 已配置模型：`models/configured-workflow.ts:8-16` 同样四字段；`instance.ts:498-514` 的 `backfillSnapshotFromConfigured` 已按 `configuredWorkflowId` + `nodeKey` 回退 `agentConfig`/`prompts`/`requiresWorktree`，可作为接续物化回退的先例。 |
| F6 | resolver：`graphql/resolvers/workflow.ts:444-455` 的 `continueWorkflowInstance` 只做鉴权与 `args.input as never` 透传，无字段级逻辑；schema 扩展后无需改 resolver。 |
| F7 | 前端查询：`apps/agent-web/src/graphql/workflow.ts:484-500` 的 `GET_WORKFLOW_INSTANCE` 已查询 `agentConfig { acpServerType modeId modelId initNewWorktree }`；`apps/agent-web/src/graphql/home.ts:185-194` 的 `homeOverview.configuredWorkflows` 亦已查询四字段，摘要无需新增网络请求。 |
| F8 | 前端手写类型：`apps/agent-web/src/graphql/workflow.ts:307-310` 的 `NodeHarnessMappingInput` 仅 2 字段；生成物 `src/graphql/generated/**` 由 codegen 产出，禁止手改。 |
| F9 | 接续弹窗：`ContinueWorkflowDialog.tsx:66` `overrides` 仅存 Harness；:146-150 `mappingValueOf` 回退原 Harness；:185-188 提交仅 `nodeId` + `acpServerType`；无 Mode/Model 行。 |
| F10 | 实例化弹窗：`InstantiateWorkflowDialog.tsx:71` `step` 状态、:111-113 `requiresWorktree/blockedByGit`、:128-142 打开重置（:138 在 :139 重置 ref 之前计算默认值）、:158-161 自动命名仅 `!name`、:163-171 `loadNodesForSource`、:173-186 `goToConfig` 每次 `setNodes(loadNodesForSource())`、:373-379 挂载编辑器、:430-435 按钮。 |
| F11 | 名称校验：`WorkflowInstancePage.tsx:39-48` 本地 `WORKFLOW_NAME_MAX_LENGTH=64` + `validateName`；:209/:351/:362/:372 使用；`lib/workflow-name.ts` **不存在**，实例化弹窗当前无 64 校验。 |
| F12 | 选项探测：`WorkflowGraphEditor.tsx:179-250` `AgentNodeOptionFields` 内部 `useQuery(GET_ACP_SERVER_OPTIONS)` + `useMutation(REFRESH_ACP_SERVER_OPTIONS)`；:196-197 的 mutation 解构写法带默认值兜底；:236-247 刷新按钮是第 4 个网格子项（:532 `sm:grid-cols-3`）导致窄屏掉行。 |
| F13 | 编辑器：`WorkflowGraphEditor.tsx:289` dnd id 用 `nodeKey` 或 `node-${index}`；:719 `collapsed: Set<number>`；:746-761 删除按 index；:777-780 `addNode` 把新节点加入 collapsed；:782-789 折叠按 index；:791-807 拖拽按 nodeKey；:812 `SortableContext items` 用 nodeKey；:817 `key={index}`；:322 折叠按钮 `disabled={readOnly}`；:354-380 AgentConfig 与 SessionBehavior 在折叠体之外。 |
| F14 | 配置弹窗：`ConfigureWorkflowDialog.tsx:77-79` 只取在线控制器；:89-106 打开 effect 编辑时设置 `editing.controllerId`；:111-116 模板载入 effect **无** `if (!open) return`；:214-235 控制器下拉仅在线列表，离线绑定时显示「选择控制器」。 |
| F15 | 仓库配置：`ConfigureRepoWorkflowDialog.tsx:66-74` 能力查询、:76-87 打开重置、:152-158 挂载编辑器；已传 `showAgentConfig`，批量工具条由编辑器统一挂载即可复用。 |
| F16 | 只读模板：`TemplateEditorDialog.tsx:146` 传 `readOnly`；`WorkflowGraphEditor` 当前在只读下禁用折叠（F13），模板无法查看节点内容。 |
| F17 | 前端测试：`apps/agent-web/src/components/workflow/__tests__/` 已有 `InstantiateWorkflowDialog.test.tsx`（仅工作区 Select，60 行）、`ContinueWorkflowDialog.test.tsx`（334 行，mock useQuery/useMutation）、`ConfigureRepoWorkflowDialog.test.tsx`（mock 编辑器）、`template-validation.test.ts`（220 行）；**无 `WorkflowGraphEditor.test.tsx`**；编辑器改造需新增测试。 |
| F18 | E2E 现状：`tests/e2e/src/workflow.spec.ts:750-812` E2E-1 对 CONFIGURED 走「下一步 → 实例化前配置 → 确认实例化」；`E2E-22`（:2074-2155）对 CONFIGURED 也走「下一步」等待 Worktree 勾选。一步直达改造后这两处必须同步更新，否则红。 |
| F19 | API 测试：`tests/api/src/agent-api/workflow-continuation.test.ts` 已有 fake controller/workspace/instance 夹具（:143-356）、`CONTINUE_WORKFLOW_INSTANCE`（:82-94）只查询 `agentConfig { acpServerType }`、T-WFC1~6（:404-758）。新增用例可复用同一 describe 夹具，避免重复 200+ 行。 |
| F20 | 生成物/契约：`apps/agent-web/codegen.ts:7` 注释「共 21 份」为契约文件数量，本次不新增 `.graphql` 文件，数量不变；仅字段扩展，`graphql:check` 可验证生成物一致性。 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 接续三态由服务端统一归一，**换 Harness 且 `modeId`/`modelId` 缺省时清空**（而非保留旧值）；同一 Harness 且缺省时保留原值 | PR #777 评审项 1；与提案 D4「跨 Harness 不保留」一致，也覆盖旧客户端只传 Harness 但切换了 Harness 的场景 |
| D2 | 接续写入采用**整组 `agentConfig` 对象** `$set`，不做 `acpServerType`/`modeId`/`modelId` 子路径 `$set` | 提案 §5.8；存量 `agentConfig: null` 节点子路径写入会触发 MongoDB 路径冲突并丢字段；整组物化同时保留 `initNewWorktree` |
| D3 | legacy 回退只用 `configuredWorkflowId` + `nodeKey` 匹配；回退不到时用默认值 `{ modeId: null, modelId: null, initNewWorktree: false }`，**不阻断接续** | 提案 §5.8；接续是恢复可用性操作，不能因旧快照缺失而拒绝；`backfillSnapshotFromConfigured` 已证明按 nodeKey 回退可行 |
| D4 | Mode/Model 只做 trim + 长度 ≤128，**不校验是否属于所选 Harness** | 提案决策 D6；能力清单仅在会话 `session/new` 可得，服务端无权威持久化清单 |
| D5 | 批量工具条统一挂在 `WorkflowGraphEditor` 内（`showAgentConfig && !readOnly`），配置工作流/仓库配置/模板/空白实例化自动复用；`ContinueWorkflowDialog` 使用同一 `BatchAgentConfigToolbar` + 自有行映射 | 提案 §2.3；避免四个入口各写一份；接续节点不是 `EditableNode`，只复用 UI 与选择逻辑，批量 patch 仍走 `applyAgentConfigBatch` 的等价行更新 |
| D6 | `CONFIGURED` 一步直达不再进入 Step 2；`advancedOpen` 仅控制是否渲染 `WorkflowGraphEditor`，收起不销毁 `draftNodes`；**展开高级区时隐藏外层快速覆盖栏** | 提案 §5.1；PR #777 评审项 2，避免同屏双批量工具条 |
| D7 | `draftSourceKey = source:sourceId` 幂等加载；仅 key 变化时重建节点；提交前统一 `ensureDraft()` | 提案 §5.1；修复「上一步 → 下一步」静默清空修改 |
| D8 | `EditableNode._uid` 优先 `crypto.randomUUID()`，缺失时模块级单调计数器；`toNodeInput`/`toConfiguredNodeInput` 显式映射剔除 `_uid` | 提案 §5.5；稳定 UI 身份，不污染服务端契约 |
| D9 | 折叠状态默认全部折叠；新增节点默认展开；`resetKey` 变化时全部折叠；只读仍可折叠；全部展开/折叠为编辑器顶部纯 UI 操作 | 提案 §5.5/§5.9；PRD 功能点 6/7 |
| D10 | 名称 64 单源 `lib/workflow-name.ts`，实例化弹窗与 `WorkflowInstancePage` 共用；文案保持现状 | 提案 §5.6；PRD 功能点 9；避免两套口径 |
| D11 | Worktree 阻断口径对齐服务端：`needsNodeWorktree = nodes.some(n => n.requiresWorktree && n.agentConfig?.initNewWorktree)`，叠加 `createWorkflowWorktree` 开关；不再用「任一节点 requiresWorktree」粗判 | 提案 §5.2；F4 服务端 `instance.ts:219` 已按 `requiresWorktree && initNewWorktree` 判定；避免非 Git 工作区被误阻断 |
| D12 | 不新增数据库迁移、不新增环境变量、不新增依赖；回滚时前端先退 | 提案 §4/§8；本次只扩展既有字段与契约可选入参 |

### 8.3 PR #777 评审意见落实

| 评审意见 | 落实口径 | 本计划落点 |
|---|---|---|
| 1. 换 Harness 且未显式传 `modeId`/`modelId` 时，服务端归一为 `null` | `resolveMappingAgentConfig` 以 `acpServerType === original.acpServerType` 判断是否保留；不等则 `null`；旧客户端仅传 Harness 也不残留 | §3.2 `continuation.ts`；D1；T-CONT2/T-CONT3；API-WFC7/API-WFC8 |
| 2. 高级微调展开时避免双批量工具条 | `advancedOpen === true` 时隐藏 `InstantiateWorkflowDialog` 外层快速覆盖栏；仅在高级区使用编辑器内工具条；收起后恢复 | §3.3.3；D6；T-WFI7；T-WFB2；E2E-WIB1 |
| 3. 两处文档笔误 | PRD §7 接续技术提案相对路径改为 `../../engineering/proposals/20261114-feat-workflow-instance-continuation.md`；提案 §5.6 `duration/10` 改为 `bg-destructive/10` | 已随本计划同一提交修正（`docs/product/draft/20261211-workflow-instantiate-batch-config.md`、`docs/engineering/proposals/20261211-feat-workflow-instantiate-batch-config.md`） |

## 9. 命令参考

```bash
# Phase 0 契约 / 前端生成物
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 后端单测（先红后绿）
pnpm --dir servers/agent-api test -- --run src/graphql/schemas/workflow.test.ts
pnpm --dir servers/agent-api test -- --run src/services/workflow/continuation.test.ts
pnpm --dir servers/agent-api test -- --run src/graphql/resolvers/workflow.test.ts

# 前端 unit / browser
pnpm --dir apps/agent-web test
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run lint

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> \
pnpm --dir tests/api test -- --run src/agent-api/workflow-continuation.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated

# 全量
pnpm -r test && pnpm -r run build
```

## 10. 风险与缓解

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 一步直达改造破坏既有 CONFIGURED E2E / 手工脚本 | 更新 E2E-1 / E2E-22（F18）；T-WFI1~8 覆盖分流与按钮文案；保留「确认实例化」用于 TEMPLATE/BLANK |
| R2 | `_uid` 影响既有提交载荷或测试夹具 | `toNodeInput`/`toConfiguredNodeInput` 显式映射剔除；T-WFN2；全局检索 `EditableNode` 字面量补齐 |
| R3 | 折叠 `Set` 从 index 改 `_uid` 后拖拽/删除仍串位 | T-WFE1~2；dnd id 与 React key 同源 `_uid`；`resetKey` 覆盖外部替换 |
| R4 | 切换 Harness 未清空导致跨 Harness 残留 | 单节点 `AgentConfigFields` 与批量 patch 统一 `{ acpServerType, modeId:'', modelId:'' }`；T-WFE8/T-WFBAT4/T-WFCO2；服务端 D1 兜底 |
| R5 | legacy `agentConfig: null` 子路径写入报错 | D2 整组物化 + D3 回退；T-CONT6；API-WFC11 |
| R6 | 前端新字段在旧 agent-api 上被拒 | 发布顺序 agent-api → agent-web；§7.2 回滚前端先退 |
| R7 | 摘要与真实实例化校验口径不一致 | 摘要 `worktreeRequired` 对齐 `instance.ts:219`；D11；T-WFN4 |
| R8 | 窄屏下批量工具条/摘要横向溢出 | `grid-cols-1 sm:grid-cols-3` + `min-w-0`；T-WFB1~2 真实 Chromium `expectNoHorizontalOverflow` |
| R9 | 配置弹窗能力查询切换期间误报不兼容 | 能力查询变量切换期间展示「正在获取能力清单」，不用旧结果判定；T-WFCON3 |
| R10 | 接续提交未显式带 Mode/Model 导致旧值残留 | 新弹窗每行显式提交三元组（空为 `null`）；T-WFCO5；服务端三态兜底 |

## 11. 验收 checklist

- [ ] 契约评审通过：`contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 的 `NodeHarnessMappingInput` 均含可选 `modeId`/`modelId`；T-WFSCHEMA1 先红后绿；`graphql:check` + `build` 通过。
- [ ] 功能点 1（已配置一步直达）：选择已配置工作流后一屏可见摘要与「立即实例化」；摘要准确展示总数/类型分布/Harness·模型/Worktree 需求/阻断原因；点击直接创建实例并进入详情。
- [ ] 功能点 2（快速覆盖 + 高级微调）：快速覆盖一次应用到本次全部 AI 节点并提示数量；不修改人类/旗帜节点；高级区默认收起、展开可微调、收起保留修改；高级展开时外层快速栏隐藏。
- [ ] 功能点 3（TEMPLATE/BLANK 两步）：第一步不出现编辑器；第二步有批量工具条；批量后仍可逐节点微调。
- [ ] 功能点 4（四处批量）：配置工作流、从仓库配置、实例化、离线接续均可用统一工具条；仅填充未配置只补空；不影响其他字段；接续批量结果随确认一并生效。
- [ ] 功能点 5（Harness 清空）：单节点与批量切换 Harness 后 Mode/Model 立即清空；刷新按钮在「Agent 配置」标题行右侧；宽屏三列、窄屏单列无掉行。
- [ ] 功能点 6（只读可查看）：内置只读模板可展开/折叠、全部展开/全部折叠；只读控件禁用；无保存副作用。
- [ ] 功能点 7（编辑器稳定）：拖拽/删除/编辑 nodeKey 不串位、不失焦；新增节点默认展开；折叠标题显示 Harness·Model；切换模板折叠态重置；无卡片套卡片。
- [ ] 功能点 8（实例化状态修复）：上一步/下一步保留修改；未手输时切换来源自动改名；手输后不被覆盖；Worktree 默认值每次打开重算。
- [ ] 功能点 9（名称 64）：实例化与重命名共用 `validateWorkflowName`；>64 阻止提交；提交前 trim。
- [ ] 功能点 10（配置弹窗）：单在线控制器自动选中；离线绑定显示「原控制器 · 离线」并阻止保存；切换控制器列出不兼容节点；关闭中不重置节点。
- [ ] 接续服务：旧客户端 Harness 不变保留 Mode/Model；切换 Harness 未显式传值归一清空；显式 null/空串清空、值覆盖 trim；长度 128 边界与文案逐字；legacy `agentConfig: null` 完整物化；整组 `$set`、DONE 节点零改动、并发 CAS/Worktree 回滚不变。
- [ ] TDD 覆盖：§5 矩阵逐项有红-绿记录；API-WFC7~13 通过（细则见独立 spec）；E2E-WIB1 + E2E-1/E2E-22 更新通过；既有全量套件零回归。
- [ ] 领域模型同步：`docs/knowledges/domain/**` 无改动；PR 描述声明「无领域模型变更」；实现期如发现代码事实差异已按代码回写。
- [ ] 上线单就绪：§7 发布顺序/回滚交叉兼容/监控告警/无新增环境变量核对完成；无迁移、无新增依赖。
- [ ] PR #777 三条评审意见已逐条落实并在 PR 中回复（换 Harness 兜底、双工具条隐藏、两处文档笔误修正）。

## 12. 相关文档

- 关联提案：[[../proposals/20261211-feat-workflow-instantiate-batch-config.md]]（契约 §3、数据模型 §4、技术设计 §5、决策 §6、非功能 §8）
- 关联 PRD：[[../../product/draft/20261211-workflow-instantiate-batch-config.md]]（功能点 1~10、异常与边界 §3.5、验收标准）
- 独立测试 spec：[[20261211-feat-workflow-instantiate-batch-config-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 关联 Contract：`contracts/workflow.graphql`（`NodeHarnessMappingInput` 扩展）
- 既有接续提案：[[../proposals/20261114-feat-workflow-instance-continuation.md]]
- 既有接续产品方案：[[../../product/released/20261114-workflow-instance-continuation.md]]
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
- 开发规范：`docs/engineering/common-rules.md`（TDD / Domain Model Sync / Test Pitfalls）、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md`、`plan/AGENTS.md`
- 既有先例：`docs/engineering/plan/20261209-feat-notification-outbox.md`（计划结构 / F-D 表 / 上线单范式）、`docs/engineering/plan/20261103-feat-workflow-iteration.md`（名称校验与接续实现先例）
