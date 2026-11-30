# 项目工作流模板文件支持 AI 节点会话行为配置 - 技术提案

**功能名称**: 项目工作流模板文件支持 AI 节点会话行为配置
**关联 PRD**: `docs/product/draft/20261130-workflow-template-session-behavior.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: z-agent-bot
**feat-branch**: `feat/workflow-template-session-behavior`
**领域模型影响**: `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`（模板文件节点子文档字段与校验错误语义扩展）

## 1. 概述

### 1.1 背景

来自 GitHub Issue [Deliay/z-agent-gear#636](https://github.com/Deliay/z-agent-gear/issues/636)。项目工作流持久化（`.zag/workflow/templates/*.json`）目前只解析基础节点字段，AI 节点的「返工时 / 打回后」会话行为与上下文压缩配置（4 个字段）无法随模板文件持久化：扫描配置后被静默丢弃，必须到平台「配置工作流」时手工重设。

平台侧能力其实已具备：

- 模型 `servers/agent-api/src/models/workflow-template.ts` 的 `templateNodeSchema` 已定义这 4 个字段；
- `normalizeNodeSessionBehavior`（`servers/agent-api/src/services/workflow/node-config.ts`）已统一缺省值与 `compact` 约束；
- MCP `createWorkflowTemplate` / `createConfiguredWorkflow` / `instantiateWorkflowFromContent` 入参已支持这 4 个字段。

缺口集中在**模板文件解析链路**与**提示词规范**：`repo-templates.ts#normalizeNode` 白名单未含这 4 个字段、`template.ts#WorkflowTemplateNodeInput` 类型未扩展、`workflow-schema` 与 `workflow-project-persistence` 两个 MCP 提示词资源均未提及这些字段。

### 1.2 目标

1. 项目模板 JSON 的 AI 节点支持 4 个可选会话行为字段，扫描 → 配置工作流 → 实例化全链路保留生效；
2. 缺省行为与升级前完全一致（零回归）；
3. 非法枚举值拒绝文件并给出可读错误（不静默降级）；HUMAN / FLAG 携带字段安全归一为 `null`；
4. `workflow-schema` 与 `workflow-project-persistence` 提示词资源同步补充字段说明，并有防漂移测试守护。

### 1.3 范围

**做**：

- `repo-templates.ts#normalizeNode` 字段白名单扩展与非法值校验；
- `template.ts#WorkflowTemplateNodeInput` 类型扩展与 `validateTemplateGraph` 校验增强；
- `admin-prompts.ts` 两个提示词片段补充字段说明；
- 单测 / 配置快照测试 / MCP 提示词防漂移测试 / E2E 测试。

**不做**：

- 不修改 `node-config.ts#normalizeNodeSessionBehavior` 的语义（作为语义唯一事实来源引用）；
- 不修改 GraphQL / MCP 对外入参（已支持）；
- 不修改前端 UI（配置工作流页面已具备展示能力）；
- 不修改执行引擎的会话行为执行逻辑（已随 20261115 特性上线）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    A[".zag/workflow/templates/*.json<br/>（项目仓库）"] -->|扫描 parseRepoTemplate| B[repo-templates.ts<br/>normalizeNode 字段归一 + 校验]
    B -->|WorkflowTemplateNodeInput| C[template.ts<br/>validateTemplateGraph 图校验]
    C -->|createConfiguredWorkflow| D[(workflow-template 集合<br/>templateNodeSchema 已含 4 字段)]
    D -->|instantiateWorkflow| E[工作流实例节点<br/>node-config.ts normalizeNodeSessionBehavior]
    F[admin-prompts.ts<br/>workflow-schema / workflow-project-persistence] -.->|规范引导| A
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | 无改动 | 配置工作流页面已展示节点会话行为 |
| 后端 | Node.js + TypeScript（agent-api） | `services/workflow/` 解析与校验链路 |
| 数据库 | MongoDB（Mongoose） | `templateNodeSchema` 已定义 4 字段，无 schema 变更 |
| 缓存 | 无 | — |
| 其他 | MCP 提示词资源（`admin-prompts.ts`） | `workflow-schema` / `workflow-project-persistence` 片段 |

### 2.3 模块划分

```mermaid
graph LR
    A[repo-templates.ts<br/>文件解析/归一] --> B[template.ts<br/>类型 + 图校验]
    B --> C[node-config.ts<br/>运行期语义归一<br/>（不改动，语义对齐）]
    A -.->|同批变更| D[admin-prompts.ts<br/>提示词规范]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `repo-templates.ts` | 模板文件解析、`normalizeNode` 字段归一 | 白名单扩展 4 字段；非法枚举拒绝；HUMAN/FLAG 归一 `null` |
| `template.ts` | `WorkflowTemplateNodeInput` 类型、`validateTemplateGraph` | 类型扩展；枚举校验错误信息可读 |
| `node-config.ts` | 运行期 `normalizeNodeSessionBehavior` | 不改动；解析层语义与其对齐（缺省值、compact 约束） |
| `admin-prompts.ts` | MCP 提示词片段注册 | `workflow-schema`、`workflow-project-persistence` 补字段说明 |
| 测试 | 解析 / 快照 / 防漂移 / E2E | 见 §8 |

## 3. API 设计

### 3.1 API 契约

无新增对外 API。GraphQL / MCP 入参（`createWorkflowTemplate` / `createConfiguredWorkflow` / `instantiateWorkflowFromContent`）已支持这 4 个字段，本次仅打通模板文件解析链路。

模板文件节点新增**可选**字段契约（`type: AI`）：

```jsonc
{
  "nodeKey": "backend-impl",
  "type": "AI",
  // 新增可选字段
  "reworkSessionBehavior": "ORIGINAL_SESSION",      // NEW_SESSION | ORIGINAL_SESSION
  "reworkCompactOriginalContext": true,             // 仅 reworkSessionBehavior=ORIGINAL_SESSION 时生效
  "resumeSessionBehavior": "ORIGINAL_SESSION",      // NEW_SESSION | ORIGINAL_SESSION
  "resumeCompactOriginalContext": true              // 仅 resumeSessionBehavior=ORIGINAL_SESSION 时生效
}
```

### 3.2 内部接口

#### `normalizeNode`（`repo-templates.ts`）

- 输入：模板文件 JSON 的节点对象；输出：`WorkflowTemplateNodeInput`。
- 白名单新增：`reworkSessionBehavior`、`reworkCompactOriginalContext`、`resumeSessionBehavior`、`resumeCompactOriginalContext`。
- 校验与归一（与 `normalizeNodeSessionBehavior` 同纪律）：
  - 缺省值：`reworkSessionBehavior=ORIGINAL_SESSION`、`resumeSessionBehavior=NEW_SESSION`、两个 `compact` 缺省 `false`（文件未写时保持缺省，不强制写入）；
  - `compact=true` 且对应行为为 `NEW_SESSION` → 归一为 `false`，不报错；
  - HUMAN / FLAG 节点 → 4 字段归一为 `null`，不影响文件其余内容与合法性；
  - 非法枚举值（`reworkSessionBehavior` / `resumeSessionBehavior` 不在 `NEW_SESSION` / `ORIGINAL_SESSION` 内）→ 拒绝整个文件，抛出可读错误，示例：

    ```text
    Invalid session behavior in template node "backend-impl": reworkSessionBehavior="ORIGNAL_SESSION"
    (expected one of: NEW_SESSION, ORIGINAL_SESSION)
    ```

#### `WorkflowTemplateNodeInput`（`template.ts`）

- 新增 4 个可选字段，类型与 `models/workflow-template.ts` 的 `templateNodeSchema` 对齐（`enum` + `boolean`）；
- `validateTemplateGraph` 在图校验之外对枚举取值做早失败校验，错误信息指明 `nodeKey` + 字段名 + 合法取值。

## 4. 数据模型

### 4.1 数据库设计

#### 集合: `workflowtemplates`（子文档 `templateNodeSchema`）

无 schema 变更 —— 4 个字段已存在（20261115 特性）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `reworkSessionBehavior` | `NEW_SESSION \| ORIGINAL_SESSION`，可选 | 返工时会话行为，缺省 `ORIGINAL_SESSION` |
| `reworkCompactOriginalContext` | `boolean`，可选 | 返工时是否压缩原始上下文，缺省 `false`，仅 `ORIGINAL_SESSION` 时生效 |
| `resumeSessionBehavior` | `NEW_SESSION \| ORIGINAL_SESSION`，可选 | 打回后会话行为，缺省 `NEW_SESSION` |
| `resumeCompactOriginalContext` | `boolean`，可选 | 打回后是否压缩原始上下文，缺省 `false`，仅 `ORIGINAL_SESSION` 时生效 |

本次变更仅打通「模板文件 → `WorkflowTemplateNodeInput` → 持久化」的解析链路，落库形状不变。

### 4.2 缓存设计

无缓存变更。

## 5. 技术实现方案

### 5.1 核心流程

```mermaid
sequenceDiagram
    participant U as 编排者/项目仓库
    participant RT as repo-templates.ts
    participant T as template.ts
    participant NC as node-config.ts
    participant DB as MongoDB

    U->>RT: 模板文件（含 AI 节点会话行为字段）
    RT->>RT: normalizeNode 白名单 + 枚举校验
    alt 非法枚举值
        RT-->>U: 拒绝文件（可读错误: nodeKey/字段/合法取值）
    else HUMAN/FLAG 携带字段
        RT->>RT: 4 字段归一为 null（文件继续解析）
    else AI 节点合法/缺省
        RT->>RT: compact + NEW_SESSION → 归一 false（不报错）
    end
    RT->>T: WorkflowTemplateNodeInput（含 4 字段）
    T->>T: validateTemplateGraph（枚举早失败 + 图校验）
    T->>DB: createConfiguredWorkflow 节点快照（4 字段保留）
    U->>DB: instantiateWorkflow
    DB->>NC: normalizeNodeSessionBehavior（运行期语义，不变）
    NC-->>U: 实例节点按配置执行返工/打回会话行为
```

### 5.2 关键实现点

#### 实现点 1: `normalizeNode` 白名单扩展（`repo-templates.ts`）

- **描述**: 在现有归一字段（`nodeKey / type / name / description / stage / prompts / artifactTitles / dependsOn / requiresWorktree / linkUpstreamPullRequest / sortOrder`）之后追加 4 个会话行为字段，未知字段继续丢弃的纪律不变。
- **技术细节**:
  - 枚举字段校验失败时抛出含 `nodeKey`、字段名、实际值与合法取值的错误，拒绝整个文件（一致性优先，任一节点非法则文件非法）；
  - HUMAN / FLAG：4 字段读入后归一为 `null`（与模型纪律一致），不校验枚举合法性（字段存在不致不合法）；
  - AI 节点缺省补齐与 compact 归一逻辑抽为小函数，与 `normalizeNodeSessionBehavior` 的缺省值/约束逐条对齐，避免双轨语义。
- **风险点**: 解析层与运行期两处归一逻辑需保持一致；通过对照单测（解析层输出 == 运行期 `normalizeNodeSessionBehavior` 输出）锁定。

#### 实现点 2: 类型扩展与图校验（`template.ts`）

- **描述**: `WorkflowTemplateNodeInput` 新增 4 个可选字段（`reworkSessionBehavior?: 'NEW_SESSION' | 'ORIGINAL_SESSION'` 等）；`validateTemplateGraph` 增加枚举取值早失败校验。
- **技术细节**: 错误信息格式与解析层统一（`nodeKey` + 字段 + 合法取值），保证 GraphQL mutation 直接传入非法值时同样可读拒绝。
- **风险点**: 无——纯类型与校验增强，不影响既有调用方（字段可选）。

#### 实现点 3: 提示词规范同步（`admin-prompts.ts`）

- **描述**: `workflow-schema` 片段补充 4 个字段的名称、取值枚举、缺省值与语义约束（compact 依赖 ORIGINAL_SESSION、NEW_SESSION 时归一 false、HUMAN/FLAG 归一 null、非法枚举拒绝）；`workflow-project-persistence` 片段补充「模板文件节点支持会话行为字段、随扫描持久化」的说明。
- **技术细节**: 两片段均为纯文本常量，随 `ADMIN_PROMPT_RESOURCES` 注册表发布，无接口变更。
- **风险点**: 文案与实现漂移；由防漂移测试（实现点 4）守护。

#### 实现点 4: 防漂移测试守护（`admin-prompts.test.ts`）

- **描述**: 在 `admin-prompts.test.ts` 现有防漂移守护（T-AP 系列）基础上新增 T-AP4 / T-AP5：
  - **T-AP4**：`workflow-schema` 片段必须包含 4 个字段名与合法取值（`NEW_SESSION` / `ORIGINAL_SESSION`）字样，且提及缺省值与 compact 约束；
  - **T-AP5**：`workflow-project-persistence` 片段必须包含 4 个字段名与「扫描/持久化保留」语义字样。
- **技术细节**: 断言基于片段全文的关键字包含性与语义锚点（如 `reworkSessionBehavior`、`ORIGINAL_SESSION`、缺省值表述），实现与文案任一漂移即红。
- **风险点**: 断言过于宽松会漏漂移；锚点覆盖字段名 + 取值 + 语义约束三层。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 非法枚举处理 | 静默降级为缺省值 | 拒绝文件 + 可读错误 | B | Issue 明确要求；避免「写了没生效」隐性问题 |
| `compact=true` + `NEW_SESSION` | 报错 | 归一为 `false` 不报错 | B | 与 `normalizeNodeSessionBehavior` 既有纪律一致 |
| HUMAN/FLAG 携带字段 | 拒绝文件 | 归一 `null` 不影响合法性 | B | 与平台模型纪律一致；复制粘贴场景容错 |
| 校验位置 | 仅解析层 | 解析层 + `validateTemplateGraph` 双层 | B | 文件入口与 GraphQL 直传入口都可读拒绝 |
| 归一逻辑 | 解析层独立实现 | 对齐 `normalizeNodeSessionBehavior` 并加对照测试 | B | 单一语义事实来源，防双轨 |
| 提示词守护 | 仅人工评审 | T-AP4/T-AP5 自动防漂移测试 | B | 规范与实现长期一致（Issue 验收项） |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `models/workflow-template.ts`（4 字段已定义） | 无需变更 |
| 依赖 | `node-config.ts#normalizeNodeSessionBehavior` | 语义事实来源，不改动 |
| 约束 | 4 字段全部可选 | 零回归：存量文件行为不变 |
| 约束 | 缺省值不可修改 | `rework=ORIGINAL_SESSION`、`resume=NEW_SESSION`、`compact=false` |
| 约束 | 未知字段继续丢弃 | 既有解析纪律不变 |

## 7. 项目结构

```
servers/agent-api/src/
├── models/
│   └── workflow-template.ts            # 不改动（4 字段已定义）
└── services/workflow/
    ├── repo-templates.ts               # [改] normalizeNode 白名单 + 校验 + 归一
    ├── repo-templates.test.ts          # [改] 解析单测（新增用例）
    ├── template.ts                     # [改] WorkflowTemplateNodeInput + validateTemplateGraph
    ├── template.test.ts                # [改] 配置快照测试
    ├── node-config.ts                  # 不改动（语义对齐基准）
    ├── node-config.test.ts             # [改] 解析层↔运行期归一对照用例
    ├── admin-prompts.ts                # [改] workflow-schema / workflow-project-persistence 片段
    └── admin-prompts.test.ts           # [改] T-AP4 / T-AP5 防漂移测试
tests/                                  # [改] E2E：模板文件扫描 → 配置工作流 → 实例化
docs/
├── product/draft/20261130-workflow-template-session-behavior.md
└── knowledges/domain/60-工作流/        # [改] 领域模型同步
```

## 8. 测试策略

### 8.1 测试覆盖要求

- 单元测试覆盖率：`repo-templates.ts` / `template.ts` 变更行 100% 覆盖；
- E2E 覆盖链路：模板文件扫描 → 配置工作流 → 实例化节点会话行为。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 单元测试（解析） | vitest（`repo-templates.test.ts`） | 4 字段保留；缺省补齐；`compact+NEW_SESSION`→`false`；HUMAN/FLAG→`null`；非法枚举拒绝且错误含 nodeKey/字段/合法取值；混合节点文件定位错误 |
| 配置快照测试 | vitest（`template.test.ts`） | 扫描结果与「配置工作流」节点快照保留 4 字段；缺省文件快照与升级前一致（零回归） |
| 归一对照测试 | vitest（`node-config.test.ts`） | 解析层归一输出 == `normalizeNodeSessionBehavior` 输出（防双轨语义） |
| MCP 提示词防漂移 | vitest（`admin-prompts.test.ts`） | T-AP4（`workflow-schema` 含 4 字段/取值/约束）、T-AP5（`workflow-project-persistence` 含字段与持久化语义） |
| E2E | tests/ 集成与 E2E | 模板文件扫描 → 配置工作流 → 实例化，实例节点携带正确会话行为；返工/打回按配置执行 |

## 9. 部署方案

### 9.1 环境规划

| 环境 | 用途 | 部署方式 |
|------|------|---------|
| 全环境 | 随 agent-api 常规发布 | 无独立部署、无迁移 |

### 9.2 配置管理

- 无新增配置项、无环境变量、无 DB 迁移；
- MCP 提示词资源随 `admin-prompts.ts` 同进程发布，无需额外同步动作。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] Contract 评审通过（模板文件字段契约，见 §3.1）
- [ ] 领域模型已同步更新（`docs/knowledges/domain/60-工作流/`）
- [ ] 代码实现完成（`repo-templates.ts` / `template.ts` / `admin-prompts.ts`）
- [ ] 单元测试覆盖达标（含解析、快照、归一对照）
- [ ] API 测试通过（配置快照保留 4 字段）
- [ ] E2E 测试通过（扫描 → 配置工作流 → 实例化节点会话行为正确）
- [ ] 缺省文件行为与升级前完全一致（零回归）
- [ ] HUMAN / FLAG 携带字段归一 `null`，文件整体合法
- [ ] 非法枚举被拒绝且错误信息可读
- [ ] `workflow-schema` / `workflow-project-persistence` 已补充字段说明（T-AP4 / T-AP5 守护）

## 11. 相关文档

- [关联 PRD] `docs/product/draft/20261130-workflow-template-session-behavior.md`
- [需求来源] [Deliay/z-agent-gear#636](https://github.com/Deliay/z-agent-gear/issues/636)
- [关联 PRD（会话行为能力）] `docs/product/draft/20261115-workflow-reject-rework-session-behavior.md`
- [关联提案（会话行为能力）] `docs/engineering/proposals/20261115-feat-workflow-reject-rework-session-behavior.md`
- [开发规范] `docs/engineering/common-rules.md`
- [领域模型文档] `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`
