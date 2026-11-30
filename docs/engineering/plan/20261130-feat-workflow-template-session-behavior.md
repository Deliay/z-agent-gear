---
description: 项目工作流模板文件支持 AI 节点会话行为实现计划：repo-templates.normalizeNode 白名单扩 reworkSessionBehavior/reworkCompactOriginalContext/resumeSessionBehavior/resumeCompactOriginalContext 四字段 + AI 非法枚举拒绝（核心文案逐字）+ HUMAN/FLAG 归一 null + 缺省补齐与 compact 归一委托 normalizeNodeSessionBehavior（T-NSB5 对照防双轨）；template.ts WorkflowTemplateNodeInput 类型扩展 + validateTemplateGraph 枚举早失败；admin-prompts workflow-schema/workflow-project-persistence 两片段补字段说明 + T-AP4/T-AP5 断言扩展；含 F1~F11 代码事实核对、D1~D10 计划期裁决与 T10/T-RT6~10/T-NSB5/T-REPO-API8~10/E2E-RW6 测试矩阵
type: Permanent
---

# 项目工作流模板文件支持 AI 节点会话行为配置实现计划

**功能名称**: 项目工作流模板文件支持 AI 节点会话行为配置
**关联提案**: [[../proposals/20261130-feat-workflow-template-session-behavior.md]]
**关联 PRD**: [[../../product/draft/20261130-workflow-template-session-behavior.md]]
**需求来源**: [Deliay/z-agent-gear#636](https://github.com/Deliay/z-agent-gear/issues/636)（需求总 PR [#637](https://github.com/Deliay/z-agent-gear/pull/637)，评审 APPROVED）
**计划版本**: v1.0
**创建日期**: 2026-11-30
**feat-branch**: `feat/workflow-template-session-behavior`

## 1. 目标与范围

### 1.1 目标

按已评审通过的技术提案（PR #637 APPROVED，无行内意见）拆解为可执行任务，打通「模板文件 → 解析归一 → 配置快照 → 实例化」链路中 AI 节点 4 个会话行为字段的持久化与校验：

1. **模板文件解析放行（P0）**：`repo-templates.ts#normalizeNode` 白名单扩 `reworkSessionBehavior` / `reworkCompactOriginalContext` / `resumeSessionBehavior` / `resumeCompactOriginalContext` 四字段；AI 节点缺省补齐（`rework=ORIGINAL_SESSION`、`resume=NEW_SESSION`、两 `compact=false`）与 `compact=true` + `NEW_SESSION` → `false` 归一，与 `node-config.ts#normalizeNodeSessionBehavior` 同纪律（对照测试防双轨）；HUMAN/FLAG 携带四字段归一 `null` 且不校验。
2. **非法枚举可读拒绝（P0）**：AI 节点 `reworkSessionBehavior` / `resumeSessionBehavior` 非法值拒绝整个文件，核心文案逐字 = 领域模型登记 `Invalid session behavior in template node "<key>": <field>="<value>" (expected one of: NEW_SESSION, ORIGINAL_SESSION)`；`validateTemplateGraph` 同口径早失败，GraphQL/MCP 直传非法值同样可读拒绝（双层防御）。
3. **类型对齐（P0）**：`template.ts#WorkflowTemplateNodeInput` 补 4 个可选字段，与 `models/workflow-template.ts#templateNodeSchema`、GraphQL `WorkflowTemplateNodeInput`（已含 4 字段）同构。
4. **提示词规范同步（P1）**：`admin-prompts.ts` 的 `workflow-schema`（节点字段表 + 图校验规则）与 `workflow-project-persistence`（文件格式）补 4 字段说明与归一/拒绝语义，`admin-prompts.test.ts` T-AP4/T-AP5 防漂移断言扩展。
5. **测试三层收口（P1）**：单测（解析/图校验/归一对照）+ tests/api（round-trip、非法枚举逐字错误、配置快照保留）+ tests/e2e（E2E-RW 扩展零回归）；缺省行为与升级前完全一致（零回归）。

### 1.2 不在范围

- 不改 `node-config.ts#normalizeNodeSessionBehavior`（运行期语义唯一事实来源）与其静默降级行为。
- 不改 GraphQL schema（`graphql/schemas/workflow.ts:296-317` 已含 4 字段）与 MCP/GraphQL 入参（`createWorkflowTemplate` / `createConfiguredWorkflow` / `instantiateWorkflowFromContent` 已支持）。
- 不改 `models/workflow-template.ts`（`templateNodeSchema` 已定义 4 字段，零迁移）与 `configured.ts`（`ConfiguredWorkflowNodeInput` / `normalizeConfiguredNodes` 已支持）。
- 不改前端 UI（配置工作流页面已具备展示）与执行引擎会话行为逻辑（20261115 已上线）。
- 不改 `.zag/workflow/templates/*.json` 扫描协议与 agent-gear 扫描端（`workflow-templates:scan`）。
- 不做数据迁移（读取侧归一 + 缺省补齐，存量文档不受影响）。

## 2. 实现顺序

```mermaid
flowchart TD
    P1[Phase 1 template.ts<br/>WorkflowTemplateNodeInput +4 字段<br/>validateTemplateGraph 枚举早失败<br/>T10/T10b 先红] --> P2[Phase 2 repo-templates.ts<br/>normalizeNode 白名单 + 校验 + 归一<br/>T-RT6~10 先红]
    P2 --> P3[Phase 3 归一对照<br/>node-config.test.ts T-NSB5<br/>解析层输出 == normalizeNodeSessionBehavior]
    P3 --> P4[Phase 4 admin-prompts<br/>两片段补字段说明<br/>T-AP4/T-AP5 断言扩展先红]
    P4 --> P5[Phase 5 tests/api<br/>VALID_TEMPLATE 扩展 + round-trip/非法枚举/配置快照<br/>T-REPO-API8~10 先红]
    P5 --> P6[Phase 6 tests/e2e<br/>E2E-RW fixture 扩展 + 零回归]
    P6 --> P7[Phase 7 文档与领域模型收口<br/>60-工作流 核对 + engineering/AGENTS.md 索引]
```

- 依赖关系：类型先行（Phase 1，`repo-templates.ts` 的返回类型依赖 `WorkflowTemplateNodeInput` 扩展）→ 文件解析（Phase 2）→ 归一对照锁定（Phase 3）→ 提示词（Phase 4，文案锚点依赖实现口径）→ 集成/E2E（Phase 5/6）→ 文档收口（Phase 7）。全程 TDD 红-绿-重构，每 Phase 测试先红。
- 改动集中在 `servers/agent-api/src/services/workflow/`（`template.ts` / `repo-templates.ts` / `node-config.test.ts` / `admin-prompts*.ts`）+ `tests/api` + `tests/e2e` + `docs/`；单服务（agent-api）随 `feat/workflow-template-session-behavior` 同 PR（#637，需求总 PR）落地。
- 回滚粒度：整链路为纯增量（可选字段 + 校验 + 文案），revert 即回退；无 schema/迁移/契约变更。

## 3. 代码事实核对（F）

以下为本计划逐文件核对的代码事实（与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `normalizeNode(raw, index)` 返回 `WorkflowTemplateNodeInput \| string`（错误字符串，不抛错）：逐字段类型校验 + 白名单式返回对象（11 字段 nodeKey/type/name/description/stage/prompts/artifactTitles/dependsOn/requiresWorktree/linkUpstreamPullRequest/sortOrder），未知字段静默丢弃；`shapeError(detail)` 返回 `errors: ['工作流模板格式不正确：' + detail]` 的错误结果对象；`parseRepoTemplate` 逐节点归一（错误 → shapeError）后调 `validateTemplateGraph`，图校验错误 `errors: [(err as Error).message]` **原样透传（无前缀）** | `servers/agent-api/src/services/workflow/repo-templates.ts:49-51,54-118,124-172` |
| F2 | `WorkflowTemplateNodeInput`（:6-18）11 字段，**缺** 4 个会话行为字段；`validateTemplateGraph`（:45-115）五步校验（nodeKey 唯一 → dependsOn 引用 → 节点类型字段约束 → DAG 无环 → 首节点唯一 HUMAN）+ Kahn 拓扑排序，无会话行为枚举校验；`WorkflowTemplateService.create`（:192）/`update`（:206）经 `validateTemplateGraph` 后把 `input.nodes` **原样持久化**（GraphQL/MCP 直传 4 字段今天已可落库，缺口仅在模板文件解析链路） | `servers/agent-api/src/services/workflow/template.ts:6-18,45-115,192,206` |
| F3 | `templateNodeSchema` 已定义 4 字段（`reworkSessionBehavior`/`resumeSessionBehavior` 为 `enum: WORKFLOW_NODE_SESSION_BEHAVIORS`、两个 `*CompactOriginalContext` 为 Boolean，均 `default: undefined`）；`WORKFLOW_NODE_SESSION_BEHAVIORS = ['NEW_SESSION', 'ORIGINAL_SESSION']` 已导出可复用做枚举校验；GraphQL `input WorkflowTemplateNodeInput`（:296-317）已含 4 字段 | `servers/agent-api/src/models/workflow-template.ts:14-15,34-50`、`servers/agent-api/src/graphql/schemas/workflow.ts:296-317` |
| F4 | `normalizeNodeSessionBehavior` 语义唯一事实来源：非 AI 恒 `null`×4；AI 缺省 `rework=ORIGINAL_SESSION`/`resume=NEW_SESSION`（`reworkSessionBehavior === 'NEW_SESSION'` 才取 NEW_SESSION，其余含非法值**静默降级缺省**；resume 同理仅认 `'ORIGINAL_SESSION'`）；`*CompactOriginalContext` 仅对应行为为 `ORIGINAL_SESSION` 时保留（`?? false`），`NEW_SESSION` 强制 `false`；输入/输出字段名与模板 4 字段同名 | `servers/agent-api/src/services/workflow/node-config.ts`（`NodeSessionBehavior` / `DEFAULT_*` / `normalizeNodeSessionBehavior`） |
| F5 | `admin-prompts.ts` `workflow-schema` 片段「### 3. 节点字段」表 11 行、「### 4. 图校验规则」9 条，无 4 字段说明；`workflow-project-persistence` 片段「### 2. 文件格式」仅注明「项目文件**不包含** agentConfig」，无会话行为字段持久化说明 | `servers/agent-api/src/services/workflow/admin-prompts.ts`（`WORKFLOW_SCHEMA_PROMPT` / `WORKFLOW_PROJECT_PERSISTENCE_PROMPT`） |
| F6 | `admin-prompts.test.ts` 已有防漂移守卫 **T-AP4**（workflow-schema 与 validateTemplateGraph 口径对齐）与 **T-AP5**（workflow-project-persistence 与 agent-gear 扫描约束对齐），断言为关键字包含性（toContain/toMatch）+ 反向断言（not.toMatch） | `servers/agent-api/src/services/workflow/admin-prompts.test.ts:61-94` |
| F7 | `node-config.test.ts` 已有 T-NSB1/T-NSB1b/T-NSB2/T-NSB3（归一语义）与 T-NSB4/4b/4c/4d（快照/回查），**无**「解析层归一输出 == `normalizeNodeSessionBehavior` 输出」对照用例 | `servers/agent-api/src/services/workflow/node-config.test.ts:49-179` |
| F8 | `repo-templates.test.ts` 现有 T-RT1~T-RT5（合法解析/JSON 错误/形状错误汇总/图校验透传/逐文件隔离），用例风格 `it('T-RTn 中文说明', ...)`（无冒号）；`template.test.ts` 现有 T1~T9（含 T8b），风格 `it('Tn: 中文说明')` | `servers/agent-api/src/services/workflow/repo-templates.test.ts`、`template.test.ts` |
| F9 | tests/api `repo-workflow.test.ts`：`VALID_TEMPLATE` fixture（:114-137）为 2 节点（requirement HUMAN + design AI），无 4 字段；用例编号 T-REPO-API1/2/3/4/5a/5b/6/7、API-LRW1，风格 `it('T-REPO-API1 未认证：…')`（编号后空格）；`SAVE_REPO_TEMPLATES`/`GET_REPO_TEMPLATES`/`GET_REPO_TEMPLATE`/`CONFIGURE_REPO_WORKFLOW` 等 mutation 已有 | `tests/api/src/agent-api/repo-workflow.test.ts` |
| F10 | tests/e2e `cloud-host-repo-workflow.spec.ts`：`setupCloudFixture` 以 `workflowTemplates: [{fileName:'dev.json', content: VALID_TEMPLATE}, {fileName:'broken.json', ...}]` 注册假控制器；用例 E2E-RW1（页签/合法配置/不合法标示/重新检测）、E2E-RW2（配置全流程）、E2E-RW5（本地控制器零回归） | `tests/e2e/src/cloud-host-repo-workflow.spec.ts:66-70,110-160` |
| F11 | 领域模型已随上游提交（`e1f1ee2b`）登记：`60-工作流/01-聚合与实体.md` L24 节点子文档字段逐字含 4 字段、L26 归一纪律（HUMAN/FLAG 归一 null、compact 仅 ORIGINAL_SESSION 生效、NEW_SESSION 归一 false、非法枚举拒绝文件不静默降级）、L140 错误文案逐字 `Invalid session behavior in template node "<key>": <field>="<value>" (expected one of: NEW_SESSION, ORIGINAL_SESSION)`；`docs/engineering/AGENTS.md` **无** 20261130 proposal/plan 索引条目（上游漏登记，顺带发现 20261129 两条 proposal 索引亦缺，不在本次范围） | `docs/knowledges/domain/60-工作流/01-聚合与实体.md:24,26,140`、`docs/engineering/AGENTS.md` |

## 4. 实现步骤

TDD 总口径：每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛（common-rules TDD Workflow）。测试编号沿用各文件既有风格：`template.test.ts` 续 **T10/T10b**、`repo-templates.test.ts` 续 **T-RT6~T-RT10**、`node-config.test.ts` 续 **T-NSB5**、`admin-prompts.test.ts` **扩展 T-AP4/T-AP5**（不新增编号，D6）、tests/api 续 **T-REPO-API8~10**、tests/e2e 新增 **E2E-RW6**。

### Phase 1：servers/agent-api · template.ts 类型扩展 + 枚举早失败（TDD：T10/T10b 先红）

1. `src/services/workflow/template.ts`（修改）：
   - `WorkflowTemplateNodeInput`（:6-18）补 4 个可选字段（与 `ConfiguredWorkflowNodeInput` 同构、与 `templateNodeSchema` 对齐；import 补 `type WorkflowNodeSessionBehavior`、`WORKFLOW_NODE_SESSION_BEHAVIORS`）：
     ```ts
     /** 返工时会话行为（仅 AI 节点；缺省 ORIGINAL_SESSION） */
     reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
     /** 返工时=原始会话时是否先压缩上下文 */
     reworkCompactOriginalContext?: boolean | null;
     /** 打回后会话行为（仅 AI 节点；缺省 NEW_SESSION） */
     resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
     /** 打回后=原始会话时是否先压缩上下文 */
     resumeCompactOriginalContext?: boolean | null;
     ```
   - `validateTemplateGraph`「3. 节点类型字段约束」循环的 AI 分支追加枚举早失败（D1/D5）：`reworkSessionBehavior`/`resumeSessionBehavior` 非 null/undefined 且（非字符串或不在 `WORKFLOW_NODE_SESSION_BEHAVIORS`）→ `throw new Error('Invalid session behavior in template node "<nodeKey>": <field>="<value>" (expected one of: NEW_SESSION, ORIGINAL_SESSION)')`（核心文案逐字，单行，D7）；HUMAN/FLAG 不校验（D3）。
2. 测试先红 `src/services/workflow/template.test.ts`（修改）：
   - **T10**：AI 节点合法枚举（`'NEW_SESSION'`/`'ORIGINAL_SESSION'`）与缺省通过；非法值（`'REWORK_OLD'`、`''`、非字符串）→ `Error.message` **逐字** `Invalid session behavior in template node "n2": reworkSessionBehavior="REWORK_OLD" (expected one of: NEW_SESSION, ORIGINAL_SESSION)`（无前缀）；rework/resume 各至少 1 例。
   - **T10b**：HUMAN/FLAG 携带 4 字段（含垃圾值）→ `validateTemplateGraph` 通过（不校验）；T1~T9 零回归全绿。

### Phase 2：servers/agent-api · repo-templates.ts 白名单 + 校验 + 归一（TDD：T-RT6~10 先红）

1. `src/services/workflow/repo-templates.ts`（修改）：
   - `normalizeNode`（:54-118）`type === 'AI'` 时增加四字段校验（D1/D5）：
     - 枚举：`reworkSessionBehavior`/`resumeSessionBehavior` 值非 null/undefined 且（非字符串或不在 `WORKFLOW_NODE_SESSION_BEHAVIORS`）→ **return** 核心文案（与 Phase 1 逐字同款，`<key>` 用 `node.nodeKey`、`<value>` 用 `String(value)`）；经 `shapeError` 叠加统一前缀，`errors[0]` = `工作流模板格式不正确：Invalid session behavior in template node "…": …`（D7）。
     - 布尔：`reworkCompactOriginalContext`/`resumeCompactOriginalContext` 非 null/undefined 且非 boolean → return 既有中文风格 `节点「${node.nodeKey}」的 <field> 必须为布尔值`。
     - HUMAN/FLAG：四字段**零校验**（D3）。
   - 归一（D2/D4）：抽小函数 `normalizeSessionBehaviorFields(node)`（AI 缺省补齐 + compact 归一 + 非 AI 恒 null），内部**委托** `node-config.ts#normalizeNodeSessionBehavior`（唯一事实源，结构性消除双轨；node-config 仅依赖模型与 engine 类型导入，无循环依赖）；返回对象追加 4 字段（展开归一结果，输出为全量显式值）。
   - `parseRepoTemplate`/`shapeError`/`NODE_TYPES`/未知字段丢弃纪律**零改动**。
2. 测试先红 `src/services/workflow/repo-templates.test.ts`（修改）：
   - **T-RT6** 四字段保留 + 缺省补齐：显式值原样；未写字段的 AI 节点输出 `reworkSessionBehavior='ORIGINAL_SESSION'`/`resumeSessionBehavior='NEW_SESSION'`/两 compact `false`（D4）。
   - **T-RT7** compact 归一不报错：`reworkCompactOriginalContext=true`+`reworkSessionBehavior='NEW_SESSION'` → `false`；resume 侧同例；`true`+`'ORIGINAL_SESSION'` 保留 `true`。
   - **T-RT8** HUMAN/FLAG 携带 4 字段（含垃圾值）→ 归一 `null`×4、`errors=[]`、文件其余内容保留。
   - **T-RT9** 非法枚举拒绝整个文件：`errors` 恰 1 条且**逐字** `工作流模板格式不正确：Invalid session behavior in template node "node-b": resumeSessionBehavior="RESUME_OLD" (expected one of: NEW_SESSION, ORIGINAL_SESSION)`；rework/resume、非字符串值各至少 1 例；混合节点文件（前节点合法）同样整体拒绝。
   - **T-RT10** compact 字段非布尔 → 中文类型文案 `节点「x」的 reworkCompactOriginalContext 必须为布尔值`；T-RT1~5 零回归。

### Phase 3：servers/agent-api · 归一对照测试（TDD：T-NSB5 先红）

1. `src/services/workflow/node-config.test.ts`（修改）：
   - **T-NSB5: 解析层归一输出 == `normalizeNodeSessionBehavior` 输出（对照防双轨）**：矩阵覆盖缺省 / 显式值 / `compact=true`+NEW_SESSION / `compact=true`+ORIGINAL_SESSION / HUMAN 携带字段，对每个原始节点断言 `parseRepoTemplate(合法文件).nodes[i]` 的 4 字段**逐字段等于** `normalizeNodeSessionBehavior(原始节点)` 的输出（D2）。
2. 重构点：若对照发现偏差，以 `normalizeNodeSessionBehavior` 为准修正解析层（不改 `node-config.ts`）。

### Phase 4：servers/agent-api · admin-prompts 提示词同步（TDD：T-AP4/T-AP5 断言扩展先红）

1. `src/services/workflow/admin-prompts.ts`（修改）：
   - `workflow-schema`「### 3. 节点字段」表追加 4 行（字段名/类型/说明：枚举取值 `NEW_SESSION \| ORIGINAL_SESSION`、缺省 `ORIGINAL_SESSION`/`NEW_SESSION`、`*CompactOriginalContext` 缺省 `false` 且仅 `ORIGINAL_SESSION` 时生效）。
   - `workflow-schema`「### 4. 图校验规则」追加第 10 条：4 字段仅 AI 节点生效；HUMAN/FLAG 携带归一 `null` 不影响合法性；`*CompactOriginalContext=true` 对应行为 `NEW_SESSION` 时归一 `false`（不报错）；`reworkSessionBehavior`/`resumeSessionBehavior` 取值必须为 `NEW_SESSION`/`ORIGINAL_SESSION`，非法值拒绝整个文件（附核心文案错误示例）。
   - `workflow-project-persistence`「### 2. 文件格式」追加 1 条：AI 节点可选携带 4 个会话行为字段（语义与缺省见 workflow-schema），随扫描快照持久化，配置 → 实例化全链路保留生效。
2. 测试先红 `admin-prompts.test.ts`（修改，扩展既有用例断言，**不新增编号**，D6）：
   - **T-AP4** 追加断言：4 个字段名 toContain、`'NEW_SESSION'`/`'ORIGINAL_SESSION'`、归一锚点（如 `toContain('归一')`）、拒绝锚点（如 `toContain('拒绝整个文件')`）——覆盖「字段名 + 取值 + 缺省 + compact 约束 + 非法枚举拒绝」三层；反向断言沿用 F6 既有范式防弱锚点。
   - **T-AP5** 追加断言：4 个字段名 + `toContain('会话行为')` + 持久化/保留语义锚点。

### Phase 5：tests/api · 集成测试扩展（TDD：T-REPO-API8~10 先红）

1. `tests/api/src/agent-api/repo-workflow.test.ts`（修改）：
   - `VALID_TEMPLATE` fixture 的 `design` 节点扩 4 字段（`reworkSessionBehavior: 'NEW_SESSION'`、`reworkCompactOriginalContext: false`、`resumeSessionBehavior: 'ORIGINAL_SESSION'`、`resumeCompactOriginalContext: true`）；`simpleTemplateInput` 与既有断言输入不动（D8）。
   - **T-REPO-API8**（round-trip）：`saveRepoWorkflowTemplates` 存含 4 字段模板 → `getRepoWorkflowTemplate` 回读节点 4 字段与输入一致（显式值保留）。
   - **T-REPO-API9**（非法枚举）：`reworkSessionBehavior: 'ORIGNAL_SESSION'` 文件 → `valid=false`、`errors[0]` **逐字** `工作流模板格式不正确：Invalid session behavior in template node "design": reworkSessionBehavior="ORIGNAL_SESSION" (expected one of: NEW_SESSION, ORIGINAL_SESSION)`、`nodes` 为空、不影响同批合法文件（逐文件隔离沿用 T-REPO-API2 口径）。
   - **T-REPO-API10**（配置快照保留）：`configureRepoWorkflow` 后已配置工作流节点快照含 4 字段；缺省文件（`simpleTemplateInput`）走缺省补齐值，有效行为与升级前一致（D4 按行为一致验收）。
2. 编号说明：既有 T-REPO-API* 不重排，新用例续接 8~10（D8）。

### Phase 6：tests/e2e · E2E 扩展（零回归优先）

1. `tests/e2e/src/cloud-host-repo-workflow.spec.ts`（修改）：
   - `VALID_TEMPLATE` fixture 扩 4 字段（与 Phase 5 同值），`broken.json` 之外增补一个枚举非法文件（如 `invalid-session.json`）→ **E2E-RW1** 扩展断言：不合法项标示原因含核心文案子串 `Invalid session behavior in template node`。
   - **E2E-RW2** 扩展断言：含 4 字段模板配置全流程通过（选模板 → 补 agentConfig → 提交 → 已配置列表出现），零回归；E2E-RW5 保持绿。
   - **E2E-RW6**（新增）：已配置工作流列表/详情透出会话行为字段值；若 UI 无独立展示锚点，则断言配置成功与列表存在即止（展示回归交由 agent-web 既有测试，D9）。

### Phase 7：文档与领域模型收口

1. `docs/knowledges/domain/60-工作流/` 核对 + 补充（见 §5）。
2. `docs/engineering/AGENTS.md`：补 `proposals/20261130-feat-workflow-template-session-behavior.md` 与本 plan 两条索引（F11；20261129 缺失的两条 proposal 索引不在本次范围）。
3. 全量回归：`servers/agent-api` 单测 + build、tests/api、tests/e2e。

## 5. 领域模型同步

上游 `e1f1ee2b` 已同步，实现中以代码为准核对并回写差异（Domain Model Sync，common-rules）：

| 文档 | 现状（已登记） | 本次动作 |
|---|---|---|
| `60-工作流/01-聚合与实体.md` L24 | 节点子文档字段逐字含 `reworkSessionBehavior`/`reworkCompactOriginalContext`/`resumeSessionBehavior`/`resumeCompactOriginalContext` | 核对；实现后补「模板文件节点字段白名单」显式清单（11+4 字段、未知字段丢弃纪律）到 01 或 02 |
| 同上 L26 | 归一纪律（HUMAN/FLAG 归一 null、compact 仅 ORIGINAL_SESSION 生效、NEW_SESSION 归一 false 不报错、非法枚举拒绝文件不静默降级） | 核对；补「解析层缺省补齐为显式值（D4）+ 归一委托 `normalizeNodeSessionBehavior`（D2）」一句 |
| 同上 L140 | 错误文案逐字 `Invalid session behavior in template node "<key>": <field>="<value>" (expected one of: NEW_SESSION, ORIGINAL_SESSION)` | 核对零修改（实现逐字对齐）；如未登记则补注「文件通道叠加 `工作流模板格式不正确：` 统一前缀」口径（D7） |
| `60-工作流/00-上下文概览.md` L88-89 | 本轮范围（#636）已列 | 核对；按 shipping 进度更新状态 |
| `60-工作流/02-服务与用例.md` | 无模板文件解析服务段 | 视实现落点补 `repo-templates` 解析归一用例一句（最小增量） |

- 冲突处理：实现中发现代码事实与领域模型不一致时**回写修正领域模型**，并在提交信息注明。
- 同步时点：Phase 7 收口一次性更新（PRD/提案已由上游同步，本 plan 不重复动 PRD）。

## 6. 计划期裁决（D）

| 编号 | 裁决 | 依据/理由 |
|---|---|---|
| D1 | 非法枚举判定口径：值非 null/undefined 且（非字符串或 ∉ {NEW_SESSION, ORIGINAL_SESSION}）即非法；仅 AI 节点校验 `reworkSessionBehavior`/`resumeSessionBehavior` 两字段 | 提案 §3.2「非法枚举值…拒绝整个文件」；`<value>` 以 `String(value)` 插入核心文案 |
| D2 | 归一实现：`normalizeNode` 内抽小函数并**委托** `node-config.ts#normalizeNodeSessionBehavior`（唯一事实源），对照测试（T-NSB5）保留并锁定「解析层输出 == 运行期归一输出」 | 提案决策表「归一逻辑」选 B 的原因「单一语义事实来源，防双轨」的最强实现；提案 §5.2 实现点 1「两处归一需一致」的风险被结构性消除；§8.2 对照测试要求照旧落地 |
| D3 | HUMAN/FLAG 携带 4 字段：零校验（含垃圾值），归一输出恒 `null`×4，不影响文件合法性 | 提案 §3.2/§6.1；领域模型 L26「归一为 null 且不致文件不合法」 |
| D4 | 缺省补齐输出显式值：文件未写字段时解析输出 `rework=ORIGINAL_SESSION`/`resume=NEW_SESSION`/两 compact `false`（字段对文件仍可选，「不强制写入」指文件侧）；落库后自描述、运行期归一幂等。「缺省文件快照与升级前一致（零回归）」按**行为一致**验收（有效会话行为与升级前完全相同；快照显式化 4 字段，schema 不变） | 提案 §3.2「缺省补齐」+ §5.2 实现点 1「缺省补齐」+ §8.2「解析层归一输出 == normalizeNodeSessionBehavior 输出」三处互证（该函数恒返回显式值） |
| D5 | 校验分布：枚举字段非法 → 核心文案；`*CompactOriginalContext` 非布尔 → 既有中文风格 `节点「<key>」的 <field> 必须为布尔值`；类型/枚举校验仅 AI 节点 | 与 F1 既有逐字段类型校验风格一致；错误文案登记以核心文案为限 |
| D6 | T-AP4/T-AP5 **扩展断言**而非新增用例（两用例已存在，F6）；提案 §8.2/§5.2 实现点 4「新增 T-AP4/T-AP5」措辞按此校正 | 与 20261129 plan D3 同类措辞校正；避免重复编号 |
| D7 | 错误文案组装：核心文案单行逐字 = 领域模型 L140（提案 §3.2 示例的折行仅为展示）；文件通道（normalizeNode → shapeError）叠加既有统一前缀，`errors[0]` = `工作流模板格式不正确：` + 核心文案；`validateTemplateGraph` 抛出核心文案**原样**（Error.message，无前缀） | 领域模型「相关错误文案（逐字）」登记核心文案；shapeError 前缀为既有统一纪律（T-REPO-API5b 逐字断言范式）；parseRepoTemplate 图校验错误原样透传（F1） |
| D8 | tests/api 新用例续接 `T-REPO-API8~10`，不重排既有编号；fixture 仅**增字段**不改既有断言输入 | 保持既有用例零回归、编号稳定 |
| D9 | E2E 以「fixture 含 4 字段全流程零回归 + 不合法枚举标示原因」为主；UI 展示锚点缺失时不在 E2E 强造（展示回归交由既有 UI 测试），E2E-RW6 按现有 UI 断言能力最小扩展 | 提案 §8.2 E2E 覆盖「扫描→配置→实例化」；实例化语义由 tests/api 快照断言 + 单测覆盖，E2E 不重复造服务端断言 |
| D10 | 契约文档零改动：模板文件字段契约（提案 §3.1）已随提案登记，`contracts/` 无对应文件（模板 JSON 非 GraphQL/WebSocket 契约）；GraphQL schema 已含 4 字段（F3）不动 | 提案 §1.3「不做：不修改 GraphQL/MCP 对外入参」 |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd servers/agent-api && pnpm test            # vitest run
cd servers/agent-api && pnpm vitest run src/services/workflow/repo-templates.test.ts
cd servers/agent-api && pnpm vitest run src/services/workflow/template.test.ts
cd servers/agent-api && pnpm vitest run src/services/workflow/node-config.test.ts
cd servers/agent-api && pnpm vitest run src/services/workflow/admin-prompts.test.ts

# 类型 / 构建（agent-api 无独立 lint，build 含 tsc）
cd servers/agent-api && pnpm run build

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；env: API_URL / INTERNAL_API_TOKEN / MONGODB_URI）
aspire start
cd tests/api && pnpm test

# E2E（见 tests/e2e/AGENTS.md；与 API 套件串行执行）
cd tests/e2e && BASE_URL=http://localhost:5173 pnpm exec playwright test src/cloud-host-repo-workflow.spec.ts

# 收口
aspire stop
```

## 8. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 解析层与运行期归一漂移（双轨语义） | D2 委托唯一事实源 + T-NSB5 对照测试锁定 |
| 错误文案漂移（核心文案/前缀被改写） | 领域模型 L140 逐字 + T10/T-RT9/T-REPO-API9 逐字断言 |
| 提示词膨胀（workflow-schema 片段加长影响 token） | 仅 +4 行字段表 +1 条规则 +1 条持久化说明（≈15 行），T-AP4/5 锚点防删 |
| 缺省补齐显式值导致落库形状显式化（与升级前字节不同） | D4 裁决按行为一致验收；快照断言不锁字节形状 |
| 既有测试回归（VALID_TEMPLATE 扩字段影响断言） | D8 仅增字段；T-RT1~5/T1~T9/T-NSB*/T-AP*/T-REPO-API*/E2E-RW* 全量保持绿 |
| 回滚 | 单 PR 纯增量（可选字段 + 校验 + 文案），revert 即回退；无 schema/迁移/契约变更，新旧混跑安全（旧文件缺字段走缺省 = 现状） |

## 9. 验收 checklist

分阶段验证点（对齐提案 §10 验收标准）：

**Phase 1-2（解析链路）**
- [x] T10/T10b 红→绿：validateTemplateGraph 枚举早失败逐字核心文案；HUMAN/FLAG 不校验
- [x] T-RT6~10 红→绿：4 字段保留 / 缺省补齐 / compact 归一不报错 / HUMAN-FLAG 归一 null / 非法枚举拒绝逐字 / 布尔类型中文文案
- [x] T1~T9、T-RT1~5 零回归全绿

**Phase 3（归一对照）**
- [x] T-NSB5 红→绿：解析层归一输出 == `normalizeNodeSessionBehavior` 输出（全矩阵）
- [x] T-NSB1~4d 零回归全绿；`node-config.ts` 零改动

**Phase 4（提示词）**
- [x] T-AP4/T-AP5 扩展断言红→绿：字段名 + 枚举取值 + 缺省值 + compact 约束 + 非法枚举拒绝锚点齐备
- [x] `workflow-schema` / `workflow-project-persistence` 文案与实现口径一致（人工复核锚点）

**Phase 5-6（集成/E2E）**
- [x] T-REPO-API8~10 红→绿：round-trip 保留、非法枚举逐字 + 逐文件隔离、配置快照保留
- [x] E2E-RW1/RW2 扩展断言通过、E2E-RW5 零回归、E2E-RW6 通过（或按 D9 收敛）
- [x] 缺省文件行为与升级前完全一致（零回归）

**Phase 7（收口）**
- [x] `pnpm run build` + `pnpm test`（agent-api）全绿；tests/api、tests/e2e 全绿
- [x] 领域模型 §5 各项核对/回写完成；`docs/engineering/AGENTS.md` 补 proposal/plan 两条索引
- [x] 提交 `feat/workflow-template-session-behavior-impl`，创建实现 PR [#638](https://github.com/Deliay/z-agent-gear/pull/638)（目标分支 `feat/workflow-template-session-behavior`）；PR 关联工作流节点（linkPullRequest）
- [x] 提案 §10 验收标准逐项勾选（技术方案评审 ✓ PR #637 APPROVED）

## 10. 相关文档

- [关联提案] [[../proposals/20261130-feat-workflow-template-session-behavior.md]]
- [关联 PRD] [[../../product/draft/20261130-workflow-template-session-behavior.md]]
- [需求来源] [Deliay/z-agent-gear#636](https://github.com/Deliay/z-agent-gear/issues/636)（需求总 PR [#637](https://github.com/Deliay/z-agent-gear/pull/637)）
- [领域模型] [[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
- [开发规范] [[../common-rules.md]]、[[./AGENTS.md]]
- [关联能力提案] [[../proposals/20261115-feat-workflow-reject-rework-session-behavior.md]]（会话行为能力基线）
