---
description: 工作负载 Harness 化与租户可见性技术提案——以数据驱动的 Harness 注册表（canonical harnessKey）统一内置与自定义 Harness，agent-gear 动态获取 ACP 启动/探测配置，并为 cloudworkloads 增加 public/hidden + visibleTenantIds 可见性与服务端强制过滤口径的技术设计（不含实施步骤）
type: Permanent
---

# 工作负载 Harness 化与租户可见性 - 技术提案

**功能名称**: 工作负载 Harness 化与租户可见性
**关联 PRD**: [`docs/product/draft/20261212-harness-workload-visibility.md`](../../product/draft/20261212-harness-workload-visibility.md)
**关联 Issue**: Deliay/z-agent-gear#786
**技术提案版本**: v1.0
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-harness-workload-visibility`
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/`（CloudWorkload 新增 Harness 注册与可见性字段、HarnessConfig 主键口径改为 `harnessKey`、CloudContainer 的 `harnessTypes` 语义改为「动态 Harness 键集合」、核心不变量与口径陷阱更新）、`docs/knowledges/domain/01-通用语言-术语表.md`（Harness / Harness Key / 工作负载可见性）、`docs/knowledges/domain/02-上下文地图.md`（Harness 注册表跨上下文共享与下发链路）。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 是下游更新 `contracts/` 的唯一输入口径。

## 1. 概述

### 1.1 背景

平台当前的 Harness 与工作负载能力存在两处硬编码与一处缺位，且已被代码事实确认：

1. **Harness 类型是全链路静态枚举**。`HarnessType`（`OPENCODE` / `KIMI_CODE` / `DEEPSEEK_HARNESS`）在契约、admin-api、agent-api、cloud-controller、agent-gear 与两个前端中重复出现；`HarnessType → 预置工作负载 presetKey`、`HarnessType → ACP slug`、`HarnessType → 最低 worker 版本` 三套映射分散在至少 6 处（`models/cloud-host.ts`、`cloud-workload-reader.ts`、`session.ts`、`session-handoff.ts`、`cloud-host-service.ts`、`worker-version.ts`），其中两处是无类型的字面量复制。
2. **agent-gear 的 ACP 启动命令与探测逻辑写死在 `switch` 里**。`AcpDetector.getSpawnerConfig()` 按 ACP slug 返回固定 `{command,args}`，`detect()` 逐个硬编码探测命令；因此「容器里装了什么 CLI」无法由后台定义，只能由发版决定。
3. **工作负载没有任何租户可见性**。`cloudworkloads` 无 `visibility` / `allowedTenantIds`，`CloudWorkloadCatalog.listAll()/listStandard()/findById()` 均为无过滤全量查询；`cloudHostWorkloads`、`createCloudHost`、MCP `workload_list` / `workload_install` 一律返回/接受全局目录。与之对照，`CloudHostSpec` 已有成熟白名单范式（`whitelistEnabled` + `allowedTenantIds` + `$or` 过滤 + 「不可见 = 不存在」），可作为同构参照。

结论：需要把 Harness 从「代码里的枚举」上收为「数据里的注册表」，并为工作负载补齐与容器规格同级别的租户可见性。

### 1.2 目标

1. **单一 Harness 注册表**：以规范化 `harnessKey`（小写 slug，同时就是 ACP server type）作为全平台唯一 Harness 标识，内置与自定义 Harness 同构；自定义 Harness 由 `cloudworkloads(workloadKind='harness')` 承载，零代码扩展。
2. **运行期动态化**：agent-gear 从容器环境拿到「可用 Harness 清单 + 启动/探测配置」，动态完成可用性探测与 ACP 子进程拉起；无下发时回退现有内置映射（零回归）。
3. **可见性服务端强制**：`cloudworkloads` 增加 `visibility(public|hidden)` + `visibleTenantIds`，在云电脑创建、工作负载列表/安装、MCP 工具、Harness 能力列表五处统一裁决；存量缺省 public。
4. **存量绝对兼容**：追加式字段 + 幂等迁移；已安装 Harness 的云电脑、已有会话/工作流/工作群组/执行日志不受可见性变更与自定义 Harness 删除影响。
5. **契约可演进**：旧 `HarnessType` 枚举字段保留为 deprecated 别名，新旧客户端在同一版本内并存收敛。

### 1.3 范围

**在范围**

| 项 | 内容 |
|---|---|
| 数据模型 | `cloudworkloads` 新增 Harness 注册与可见性字段及索引；`harnessconfigs` 主键口径改为 `harnessKey` |
| 管理后台 | 工作负载类型选择与 Harness 专属配置、可见性配置、列表展示；Harness 配置页动态化 |
| 服务端 | 工作负载目录可见性过滤；创建云电脑的 Harness/工作负载校验与计划装配；安装校验；Harness 能力列表动态化；MCP 工具继承同一口径 |
| 内部协议 | `/internal/containers` 携带 Harness 运行规格；`workload:run` 下发 `ZAG_HARNESS_SPECS` |
| 运行侧 | agent-gear 动态 ACP 注册表（启动命令 / 探测命令 / 版本解析），内置映射作为回退 |
| 前台 | 云电脑创建 Harness 选项与显示名称、工作负载设置、会话/工作流/工作群组 Harness 选择处的数据来源 |
| 迁移 | 存量 `cloudworkloads` 回填 `visibility=public`；内置 Harness 预置行补齐注册字段；`harnessconfigs` 键迁移 |

**不在范围**

1. 内置 Harness 的专属行为（`kimi_code` 登录闸门、内置模型配置注入等）不改造、不参数化；仍按 `harnessKey` 显式保留。
2. 不提供「同一 Harness 对不同租户不同启动参数」的差异化模板、按比例灰度、Harness 版本矩阵与版本锁定。
3. 不改造工作负载脚本执行引擎、超时与预算模型、执行日志结构。
4. 不改造本地控制器（local controller）的 Harness 探测链路；动态规格仅经云电脑容器环境下发。
5. 不做 Harness 安装/卸载入口扩展（仍无卸载能力），不改「安装失败不销毁容器」口径。
6. 不设计 UI 视觉稿与具体组件实现（遵循 `docs/engineering/ui-ux-standards.md`）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph 前端
        AW[admin-web<br/>工作负载 / Harness 配置]
        AGW[agent-web<br/>云电脑创建 / 设置-工作负载 / 会话·工作流·工作群组]
    end
    subgraph 控制面
        AA[admin-api<br/>cloudworkloads 唯一写方<br/>harnessconfigs 唯一写方]
        AAPI[agent-api<br/>可见性过滤 / 计划装配 / 能力列表]
    end
    subgraph 执行面
        CC[cloud-controller<br/>容器编排 / Harness 规规格注入]
        GE[agent-gear<br/>动态 ACP 注册表 / 探测 / 拉起]
        AGENT[ACP Agent CLI]
    end
    DB[(MongoDB<br/>cloudworkloads · harnessconfigs)]
    AW --> AA
    AGW --> AAPI
    AA --> DB
    AAPI --> DB
    CC --> DB
    AAPI -->|POST /internal/containers<br/>harnessSpecs| CC
    CC -->|env ZAG_HARNESS_SPECS| GE
    GE -->|spawn| AGENT
    AGENT <-->|ACP| GE
```

要点：

- **单一写方不变**：`cloudworkloads` 仍只由 admin-api 写，agent-api 与 cloud-controller 用只读镜像（`strict:false`）读；`harnessconfigs` 仍由 admin-api 写、agent-api 只读。
- **可见性判定只在 agent-api 查询侧**（与 CloudHostSpec 同构），admin-api 不做租户过滤（后台始终全量）。
- **运行规格单向下发**：agent-api 解析并校验 → cloud-controller 注入容器 env → agent-gear 消费；agent-gear 不访问数据库。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + TypeScript + Vite + Tailwind v4 + Apollo | 表单/列表改造，沿用既有设计系统 |
| 后端 | Node.js 24 + Express 5 + GraphQL-Yoga + Mongoose | admin-api / agent-api / cloud-controller |
| 数据库 | MongoDB（Mongoose） | 追加式字段 + 幂等迁移，无破坏性变更 |
| 缓存 | 进程内缓存（仅压缩指令，60s TTL） | 可见性相关读取**不缓存**，保证「立即生效」 |
| 运行侧 | agent-gear（Node.js）+ ACP（stdio JSON-RPC） | 动态 spawn 规格 + 动态探测 |
| 测试 | Vitest（单元/API/集成）+ Vitest Browser Mode + wire 级 fake agent | 详见 §9 验证口径 |

### 2.3 模块划分

```mermaid
graph LR
    HC[Harness 注册表<br/>admin-api 写 · 只读镜像] --> VR[可见性过滤<br/>agent-api]
    HC --> CFG[Harness 配置解析<br/>compactCommand]
    VR --> PLAN[创建计划装配<br/>harness + standard + 依赖]
    VR --> CAP[Harness 能力列表]
    VR --> TOOLS[MCP workload_list / workload_install]
    PLAN --> SPEC[Harness 运行规格<br/>下发载荷]
    SPEC --> INV[容器 env 注入<br/>cloud-controller]
    INV --> REG[动态 ACP 注册表<br/>agent-gear]
    REG --> SPAWN[探测 + spawn]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| Harness 注册表（数据层） | 以内置 + 自定义 Harness 工作负载构成平台 Harness 目录 | `harnessKey` 规范化与保留字校验；`workloadKind='harness'` |
| 可见性过滤（agent-api 服务层） | 统一 `visibleFilter(tenantId)`，所有前台读取与校验共用 | `$or: [{visibility≠hidden},{visibleTenantIds: tenantId}]`；兼容缺省字段 |
| 创建计划装配 | 由 `harnessKeys` 解析 Harness 工作负载 + standard 显式项 + 隐式依赖 | 保持既有后序 DFS、去重、环检测、≤10 条不变量 |
| Harness 运行规格 | 把 Harness 定义裁剪为运行期最小集合（key / displayName / command / args / probe） | 只下发必要信息，不下发脚本与租户名单 |
| 容器 env 注入 | 创建时与每批工作负载执行时注入 `ZAG_HARNESS_SPECS` 与 `ZAG_HARNESS_TYPES` | 与既有 `ZAG_MODEL_*` 同链路 |
| 动态 ACP 注册表（agent-gear） | 解析规格、探测可用性与版本、按 key 返回 spawn 配置 | 内置映射回退；保留字不与检测项冲突 |
| 配置解析（compactCommand） | ACP server type → `harnessKey` → 压缩指令 | 复用既有 60s 缓存链路，缺失回退 `/compact` |

## 3. API 契约设计

> 契约文件为唯一权威，本节给出变更口径（字段、语义、错误码）；下游「实现方案」据此更新 `contracts/*.graphql`、`contracts/cloud-controller-websocket.md`。

### 3.1 标识与命名口径（全平台唯一）

| 概念 | 口径 |
|---|---|
| `harnessKey` | 小写 slug，正则 `^[a-z][a-z0-9_-]{0,31}$`；**同时是 ACP server type** |
| 内置 Harness key | `opencode` / `kimi_code` / `deepseek_harness`（与既有 ACP slug 逐字一致） |
| 保留 key | 内置 3 个 + ACP 检测器已占用 `github_copilot` / `claude_code` / `gemini_cli` / `codex` / `mimo_code`；大小写不敏感比较 |
| 唯一性 | 跨 `cloudworkloads(workloadKind='harness').harnessKey` 全局唯一（partial unique index） |
| 旧 `HarnessType` | `OPENCODE→opencode`、`KIMI_CODE→kimi_code`、`DEEPSEEK_HARNESS→deepseek_harness`；契约上保留为 deprecated 别名 |

### 3.2 `contracts/admin-cloud-workload.graphql`（admin-api）

```graphql
enum CloudWorkloadVisibility { PUBLIC HIDDEN }

type CloudWorkload {
  id: ID!
  name: String!
  initScript: String
  postScript: String
  paramSchema: [CloudWorkloadParamField!]!
  dependsOnWorkloadIds: [ID!]!
  isPreset: Boolean!
  workloadKind: CloudWorkloadKind!        # 既有
  # 新增：仅 HARNESS 有值；standard 为 null；创建后不可变
  harnessKey: String
  displayName: String!                    # 新增：缺省 = name
  # 新增：仅 HARNESS 有值
  acpCommand: String
  acpArgs: [String!]!
  probeCommand: String
  # 新增：可见性
  visibility: CloudWorkloadVisibility!
  visibleTenantIds: [ID!]!                # visibility=PUBLIC 时恒为 []
  createdAt: String!
  updatedAt: String!
}

input CreateCloudWorkloadInput {
  name: String!
  initScript: String
  postScript: String
  paramSchema: [CloudWorkloadParamFieldInput!]
  dependsOnWorkloadIds: [ID!]
  # 新增：缺省 STANDARD（与现状一致）
  workloadKind: CloudWorkloadKind
  # 以下仅 HARNESS 生效；STANDARD 传入非空报 `harness config is only allowed for harness workload`
  harnessKey: String
  displayName: String
  acpCommand: String
  acpArgs: [String!]
  probeCommand: String
  # 新建时可选种子压缩指令；缺省不写 harnessconfigs（读取侧回退 /compact）
  compactCommand: String
  # 新增：缺省 PUBLIC
  visibility: CloudWorkloadVisibility
  visibleTenantIds: [ID!]
}

input UpdateCloudWorkloadInput {
  name: String
  initScript: String
  postScript: String
  paramSchema: [CloudWorkloadParamFieldInput!]
  dependsOnWorkloadIds: [ID!]
  # 可改：displayName / acpCommand / acpArgs / probeCommand / visibility / visibleTenantIds
  displayName: String
  acpCommand: String
  acpArgs: [String!]
  probeCommand: String
  visibility: CloudWorkloadVisibility
  visibleTenantIds: [ID!]
  # 不可改（传入即报错 `workload kind is immutable` / `harness key is immutable`）
  # workloadKind / harnessKey 不进入 Update 输入
}
```

校验口径（admin-api）：

| 规则 | 失败文案 |
|---|---|
| `harnessKey` 格式非法 | `invalid harness key` |
| 命中保留 key 或已被占用 | `harness key already exists` / `harness key is reserved` |
| `workloadKind=HARNESS` 缺 `acpCommand` | `acp command is required` |
| `acpArgs` 非数组/单项超 128 字符/超 20 项 | `invalid acp args` |
| `probeCommand` 超 512 字符 | `invalid probe command` |
| `visibility=PUBLIC` 且传了名单 | 服务端归一为 `[]`（不报错，参照容器规格） |
| 名单租户不存在 / 已停用 | `invalid tenant in visible tenants` |
| 名单超上限（200） | `too many visible tenants` |
| `compactCommand` 非 `/` 开头或长度非法 | `invalid compact command` |
| 内置 Harness（`isPreset=true`）删除 | `preset workload cannot be deleted` |
| `name` 重复 | `Workload name already exists`（沿用现有 DB 唯一索引映射） |

### 3.3 `contracts/admin-harness.graphql`（admin-api）

`harnessconfigs` 主键由大写枚举改为 `harnessKey`，列表由「固定 3 项」变为「平台可用 Harness 全集」：

```graphql
enum HarnessConfigSource { BUILTIN CUSTOM }

type HarnessConfig {
  harnessKey: String!          # 原 harnessType（值改为小写 slug）
  displayName: String!         # 新增：来自 Harness 工作负载
  source: HarnessConfigSource! # 新增
  compactCommand: String!      # 不变
  updatedAt: String!
}

type Query {
  # 内置 + 全部可见性无关的自定义 Harness（管理员视角全量）
  adminHarnessConfigs: [HarnessConfig!]!
}

type Mutation {
  # 原 upsertHarnessConfig(harnessType, compactCommand)；改为按 harnessKey upsert
  upsertHarnessConfig(harnessKey: String!, compactCommand: String!): HarnessConfig!
}
```

- `enum HarnessType` 在该契约内保留但 deprecated（无 Query/Mutation 再使用），供旧客户端编解码过渡。
- 未配置行以 `/compact` 归一返回（现有行为不变）；`harnessKey` 不存在的 upsert 报 `invalid harness key`。
- 自定义 Harness 删除时同步删除其 `harnessconfigs` 行（由 admin-api 同事务序执行：先删配置行再删工作负载，失败可重入）。

### 3.4 `contracts/cloud-host.graphql`（agent-api）

```graphql
# 新增读模型：前台展示的 Harness 选项
type CloudHostHarnessOption {
  harnessKey: String!
  displayName: String!
  source: HarnessConfigSource!   # BUILTIN | CUSTOM
  available: Boolean!            # 该 Harness 工作负载存在且可见
  installed: Boolean!            # 当前云电脑容器已安装该 Harness 工作负载
  version: String                # 容器侧探测版本（能力探测可得时）
}

type CloudHostCapabilities {
  enabled: Boolean!
  # 语义变更：返回 harnessKey 列表（小写 slug）；deprecated
  supportedHarnesses: [String!]! @deprecated(reason: "use harnessOptions")
  # 新增：受租户可见性过滤后的 Harness 选项
  harnessOptions: [CloudHostHarnessOption!]!
}

input CreateCloudHostInput {
  name: String!
  # 新增：harnessKey 列表（可为空数组）
  harnessKeys: [String!]
  # 旧字段：deprecated，与 harnessKeys 互斥
  harnessTypes: [HarnessType!] @deprecated(reason: "use harnessKeys")
  workloadIds: [ID!]
  createDefaultSession: Boolean = true
  githubAccountId: ID
  storageId: ID
  specId: ID!
}

type CloudHost {
  # 既有字段改为 deprecated 别名（由 harnessTypes 映射为 HarnessType）
  harnessTypes: [HarnessType!]! @deprecated(reason: "use harnessKeys")
  harnessKeys: [String!]!          # 新增
}

type CloudHostWorkloadItem {
  workloadId: ID!
  name: String!
  displayName: String!             # 新增（Harness 类用于展示）
  workloadKind: CloudWorkloadKind!
  paramSchema: JSON!
  dependsOnWorkloadIds: [ID!]!
  isPreset: Boolean!
  installed: Boolean!
  installedAt: String
  source: String
  harnessKey: String               # 新增：HARNESS 类返回其 key
}
```

语义与错误码：

| 场景 | 口径 | 错误 |
|---|---|---|
| `harnessKeys` 与 `harnessTypes` 同时非空 | 拒绝，避免歧义 | `harnessTypes and harnessKeys are mutually exclusive` |
| `harnessKeys` 含不存在或对当前租户不可见的 Harness | 拒绝创建（整体失败，不部分创建） | `harness is not available: <key>` |
| `harnessKeys` 含格式非法 key | 拒绝 | `invalid harness key: <key>` |
| `workloadIds` 含对当前租户不可见或不存在的标准负载 | 拒绝（与不存在同码，不泄露存在性） | `invalid workload: <id>` |
| `workloadIds` 隐式依赖到隐藏负载 | **允许**，依赖照常进入计划，但不出现在目录中 | — |
| `installCloudHostWorkload` 目标负载不存在/不可见/不可安装类 | 拒绝 | `Workload not found` |
| `cloudHostWorkloads` 列表 | 返回「可见目录 ∪ 本机已安装」；已安装项即使后来变隐藏仍返回并标记 `installed=true` | — |
| `cloudHostCapabilities` | 仅返回可见 Harness 工作负载；`harnessEnabled=false` 时 `enabled=false` 且列表为空 | — |
| 安装 Harness 成功后 | 读模型 `harnessKeys` 追加该 key（去重，沿用 `$addToSet` 语义），并失效 ACP 能力缓存 | — |

### 3.5 内部协议 `contracts/cloud-controller-websocket.md`

**（1）`POST /internal/containers`（purpose=harness）新增 `harnessSpecs`**

```jsonc
{
  "purpose": "harness",
  "hostId": "...",
  "harnessTypes": ["opencode", "my_agent"],      // 现状字段，语义放宽为「harnessKey 列表」
  "harnessSpecs": [                               // 新增：运行期最小规格
    {
      "key": "my_agent",
      "displayName": "My Agent",
      "command": "my-agent",
      "args": ["--acp", "--stdio"],
      "probeCommand": "my-agent --version"
    }
  ],
  "workloadPlan": [ /* 不变；harness 项仍以 workloadId 表达 */ ]
}
```

- `harnessSpecs` 与 `harnessTypes` 必须一一对应（cloud-controller 校验：集合一致、key 格式合法、`command` 非空，否则 400 `invalid harness spec`）。
- `harnessTypes` 保持 `string[]` 且允许空数组（0-harness 云电脑）；**删除静态白名单校验**，改为「格式校验 + 与 `harnessSpecs` 一致 + 读取只读镜像确认对应 `workloadKind='harness'` 行存在」（镜像缺失时降级为仅格式校验，避免控制面耦合）。
- `agentGearMinVersion` 计算：内置 key 仍按既有 `MIN_HARNESS_VERSION_BY_TYPE` 取，自定义 key 取 `MIN_HARNESS_WORKER_VERSION`（支持动态规格的最低版本）。

**（2）`workload:run` 事件环境变量新增 `ZAG_HARNESS_SPECS`**

```jsonc
// env
{
  "ZAG_HARNESS_TYPES": "opencode,my_agent",
  "ZAG_HARNESS_SPECS": "[{\"key\":\"my_agent\",\"displayName\":\"My Agent\",\"command\":\"my-agent\",\"args\":[\"--acp\",\"--stdio\"],\"probeCommand\":\"my-agent --version\"}]"
}
```

- 创建时与每批 `workload:run` 都携带（运行期补装 Harness 后无需重建容器即可生效）。
- 未携带时 agent-gear 回退内置映射（旧容器/旧 cloud-controller 组合零回归）。

**（3）`acp:check` / `acp:check:result`**：结构不变（`{type, available, version}`），`type` 对自定义 Harness 即为其 `harnessKey`；能力缓存键（`controllerId + type`）不变。

**（4）`harness:login` 系列**：仅 `kimi_code` 触发，其余 key（含自定义）一律不启用登录闸门。

### 3.6 鉴权与多租户边界

| 边界 | 口径 |
|---|---|
| 后台（admin-api） | 全部 `admin*` 接口 `assertAdmin`；工作负载与 Harness 配置列表**不做租户过滤**，管理员始终全量可见 |
| 前台（agent-api） | 以会话/云电脑归属解析出 `ownerTenantId`（`CloudHost.tenantId`、`Session.tenantId`）；所有可见性判定使用该租户 id |
| 可见性唯一判定式 | `visible(tenantId, w) = w.visibility ≠ 'hidden' || tenantId ∈ w.visibleTenantIds`；缺省字段视为 public |
| 无租户上下文 | 返回空集合（参照 CloudHostSpec `listVisible`），不降级为全量 |
| 不可见拒绝 | 标准负载：`invalid workload: <id>`（与不存在同码，不泄露存在性）；Harness：`harness is not available: <key>`（key 已经由 ACP 能力探测公开）；拒绝日志带 `reason: not_visible` |
| MCP 工具 | `workload_list` / `workload_install` 使用与 GraphQL 相同的 `requireCloudHost` + 可见性过滤器，不单独实现 |
| 隐式依赖 | 依赖链装配**不做**可见性校验（仅校验存在性与环），保证「公开 A 依赖隐藏 B」可正常安装且不暴露 B |
| 管理员运维 | 后台容器挂载/查看链路不经可见性过滤 |

### 3.7 事件与错误码汇总

| 类型 | 名称 | 说明 |
|---|---|---|
| GraphQL 错误 | `invalid harness key` / `invalid harness key: <key>` | 格式非法 |
| GraphQL 错误 | `harness key is reserved` | 命中内置或 ACP 保留 key |
| GraphQL 错误 | `harness key already exists` | 与已有自定义 Harness 冲突 |
| GraphQL 错误 | `acp command is required` | Harness 缺启动命令 |
| GraphQL 错误 | `invalid acp args` / `invalid probe command` | 参数/探测命令越界 |
| GraphQL 错误 | `invalid tenant in visible tenants` / `too many visible tenants` | 名单校验 |
| GraphQL 错误 | `workload kind is immutable` / `harness key is immutable` | 不可变字段被修改 |
| GraphQL 错误 | `preset workload cannot be deleted` | 内置 Harness 保护 |
| GraphQL 错误 | `harness is not available: <key>` | 不可见/不存在 Harness |
| GraphQL 错误 | `invalid workload: <id>` | 不可见/不存在标准负载 |
| GraphQL 错误 | `harnessTypes and harnessKeys are mutually exclusive` | 新旧字段并用 |
| 内部协议错误 | `invalid harness spec` | `harnessSpecs` 与 `harnessTypes` 不一致或字段非法 |
| 运行期降级 | `harness unavailable` | 探测失败；云电脑仍可用，Harness 标记不可用 |

无新增领域事件：可见性变更不发事件（仅查询侧生效），Harness 注册变更通过读库即时生效。

## 4. 数据模型

### 4.1 数据库设计

#### `cloudworkloads`（admin-api 唯一写方，agent-api / cloud-controller 只读镜像）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `name` | String | 必填，unique，trim，1..64 | 沿用 |
| `initScript` / `postScript` | String | null，各 ≤16 KiB | 沿用（至少一个非空） |
| `paramSchema` | 子文档[] | 默认 [] | 沿用 |
| `dependsOnWorkloadIds` | [ObjectId] | 默认 [] | 沿用（≤5，禁自依赖与环） |
| `presetKey` | String | null，partial unique | 沿用；内置 Harness 为 `harness-opencode` / `harness-kimi-code` / `harness-deepseek-harness` |
| `isPreset` | Boolean | 默认 false | 沿用；内置 Harness 为 true |
| `workloadKind` | String | 默认 standard，enum standard/harness，index | 沿用；创建后不可变 |
| **`harnessKey`** | String | null，**partial unique**（仅 string） | 仅 harness；= ACP server type；不可变 |
| **`displayName`** | String | null（读取侧回退 `name`） | 前台展示名；1..64 |
| **`acpCommand`** | String | null（harness 必填） | 可执行文件名；≤256 |
| **`acpArgs`** | [String] | 默认 [] | ≤20 项，单项 ≤128 字符 |
| **`probeCommand`** | String | null | 探测命令行（shell 执行）；≤512；空 = 检测 `acpCommand` 可执行 |
| **`visibility`** | String | 默认 `public`，enum public/hidden，index | 存量缺省按 public 处理 |
| **`visibleTenantIds`** | [String] | 默认 [] | 上限 200；`visibility=public` 保存时置空 |
| `timestamps` | — | — | 沿用 |

索引变更：

| 索引 | 定义 | 用途 |
|---|---|---|
| 新增 `uniq_cloud_workload_harness_key` | `{harnessKey:1}` unique，partial `{harnessKey: {$type:'string'}}` | Harness key 全局唯一（允许多个 null） |
| 新增 `cloud_workload_visibility` | `{visibility:1, visibleTenantIds:1}` | 可见性过滤（参照 `cloudhostspecs`） |
| 沿用 | `name` unique、`presetKey` partial unique、`dependsOnWorkloadIds`、`workloadKind` | — |

不变量：

1. `workloadKind='harness'` ⟺ `harnessKey`、`acpCommand` 非空；`standard` 三者恒为 null/[]。
2. `visibility='public'` ⟹ `visibleTenantIds=[]`；`hidden` 允许空名单（= 全员不可见）。
3. `harnessKey` 跨行唯一且不命中保留 key 集合。
4. `isPreset=true` 的 Harness 行不可删除、不可改 `harnessKey`/`acpCommand`/`probeCommand`（保护内置行为）。
5. 删除工作负载不联动删除 `cloudcontainers.workloadPlan` / `installedWorkloads` / `cloudworkloadlogs`（留档）。

#### `harnessconfigs`（admin-api 唯一写方，agent-api 只读）

| 字段 | 类型 | 说明 |
|---|---|---|
| `harnessKey` | String，unique（`uniq_harness_config_key`） | 原 `harnessType`；值改为小写 slug |
| `compactCommand` | String | trim 后 1..64，`/` 开头，默认 `/compact` |
| `timestamps` | — | 沿用 |

迁移：`harnessType` 大写值 → 小写 key（`OPENCODE→opencode` 等），旧唯一索引 `uniq_harness_config_type` 删除，新索引创建；幂等（重复执行不产生重复行）。行生命周期：内置 key 恒可 upsert；自定义 key 在其工作负载删除时删除，之后读取回退默认值。

#### `cloudcontainers`（cloud-controller 写方）

| 字段 | 变更 |
|---|---|
| `harnessTypes` | **语义变更**：由「3 个内置 slug 的枚举值集合」改为「harnessKey 集合」，字段类型与只增不删语义不变；`$addToSet` 追加 |
| 其余 | 不变（不新增 `harnessSpecs` 持久化字段：规格在每次创建/每批执行时由 admin/agent 侧重新解析下发，避免快照过期） |

### 4.2 缓存设计

| 缓存 | Key | TTL | 说明 |
|---|---|---|---|
| 压缩指令（现存） | `harness-compact:<harnessKey>`（进程内） | 60s | 沿用；失败不缓存；自定义 Harness 修改压缩指令后 ≤60s 生效（非功能口径，见 §7） |
| ACP 能力探测（现存） | Redis `acp:capability:<controllerId>` | 沿用 | 安装 Harness 后主动失效（既有逻辑） |
| **工作负载可见性** | — | **不缓存** | 可见性变更需立即生效；过滤为单次索引查询，规模有限 |

## 5. 技术实现方案（设计，不含实施步骤）

### 5.1 核心流程：自定义 Harness 注册与运行

```mermaid
sequenceDiagram
    participant A as 管理员
    participant AD as admin-api
    participant DB as MongoDB
    participant U as 租户用户
    participant AG as agent-api
    participant CC as cloud-controller
    participant GE as agent-gear

    A->>AD: 创建工作负载(kind=HARNESS, harnessKey, acpCommand, probeCommand, visibility)
    AD->>AD: 校验 key 格式/保留字/唯一 · 可见性名单 · 压缩指令
    AD->>DB: 写 cloudworkloads(visibility=PUBLIC/HIDDEN)
    AD->>DB: 可选 upsert harnessconfigs(harnessKey, /compact)
    U->>AG: cloudHostCapabilities / 创建云电脑(harnessKeys)
    AG->>DB: 可见 Harness 工作负载（visibleFilter）
    AG->>AG: 装配 workloadPlan(harness 在前 + 依赖后序 DFS)
    AG->>CC: POST /internal/containers(harnessTypes, harnessSpecs, workloadPlan)
    CC->>CC: 校验 specs 与 types 一致
    CC->>GE: 容器 env ZAG_HARNESS_TYPES / ZAG_HARNESS_SPECS
    GE->>GE: 解析动态注册表 → 探测(probeCommand/which) → 记录可用性
    U->>AG: 新建会话(acpServerType=harnessKey)
    AG->>CC: session:command acp:start
    CC->>GE: acp:start
    GE->>GE: getSpawnerConfig(key) 命中动态规格 → spawn
```

### 5.2 关键设计点

#### 5.2.1 Harness 注册表归一化

- **单一事实来源**：`cloudworkloads(workloadKind='harness')` 即注册表；不再需要「HarnessType → presetKey → preset 行」的两跳解析。内置 3 个 Harness 由迁移补齐 `harnessKey` / `displayName` / `acpCommand` / `acpArgs` / `probeCommand`，与自定义 Harness 走**同一读取路径**；专属行为通过 `harnessKey` 显式分支保留（如 `kimi_code` 登录闸门）。
- **读取 API（服务层）**：`listHarnessWorkloads(tenantId?)`、`findHarnessWorkload(key, tenantId?)`、`listVisibleWorkloads(tenantId)`；`null` 表示管理员视角不过滤。
- **兼容投影**：`HarnessType` 与 `harnessKey` 的映射表**只保留一处**（types/model 层），其余调用点改为使用 key，消除现有 4 处字面量复制。
- **风险点**：内置 Harness 行被管理员改动启动命令会导致原有链路失效 → 以「内置行禁止修改 key/command/probe」硬约束兜底（§4.1 不变量 4）。

#### 5.2.2 可见性判定与强制点

统一实现 `visibleFilter(tenantId)`：

```ts
// 语义：缺省字段（存量文档）视为 public
{ $or: [ { visibility: { $ne: 'hidden' } }, { visibleTenantIds: String(tenantId) } ] }
```

强制点（全部复用同一过滤器，禁止各处手写条件）：

| 入口 | 行为 |
|---|---|
| `cloudHostCapabilities` | 只列可见 Harness 工作负载；`enabled` 仍受全局开关控制 |
| `createCloudHost` | `harnessKeys` 逐个校验可见；`workloadIds` 校验可见标准负载；隐式依赖不校验 |
| `cloudHostWorkloads` | 可见目录 ∪ 本机已安装（已安装项保留展示） |
| `installCloudHostWorkload` | 校验可见（含 Harness），否则 `Workload not found` |
| MCP `workload_list` / `workload_install` | 复用 `cloudHostWorkloadService.list` / `createInstallOperation`，自动继承 |
| 会话创建/接力 | **不做可见性过滤**（口径见 §5.2.5） |

**风险点**：遗漏入口即安全漏洞。设计上以「单一服务方法 + 入口清单」约束，并在契约中把可见性写成共享语义。

#### 5.2.3 创建计划装配与依赖链

- `harnessKeys` 先解析为 Harness 工作负载，作为 plan 前段（`required=false`），顺序按用户选择；随后是显式 `workloadIds` 与后序 DFS 展开的依赖。
- 显式项与依赖项的**可见性**：仅显式项校验；隐式依赖只校验存在性、自依赖与环（保持现有 `dependency cycle detected` / `dependency workload not found` 文案）。
- 上限不变：显式 ≤5、plan ≤10；`harness + standard` 共同占用 10 条配额（沿用现状）。
- Harness 工作负载的 `params` 采用与 standard 相同的默认值解析（`resolveDefaultParamValue`）。

#### 5.2.4 运行规格下发与 agent-gear 动态注册表

- **规格形状**（最小集）：`{ key, displayName, command, args, probeCommand }`；**不下发**脚本、参数 schema、租户名单。
- **agent-gear 侧**：
  - 解析 `ZAG_HARNESS_SPECS`（JSON 数组）构造 `Map<key, SpawnSpec>`；解析失败仅告警并整体回退内置映射（不阻断容器启动）。
  - `getSpawnerConfig(key)`：动态表优先 → 内置表回退 → 默认 `opencode`（保持现状兜底）。
  - `detect()`：内置检测项 + 动态项合并，动态项探测优先 `probeCommand`（解析版本正则沿用 `parseVersion`），无 `probeCommand` 时检测 `command` 是否可执行；同一 key 不重复返回。
  - `resolvePrepareTypes()`：仅接受内置可 prepare 集合（`opencode` / `deepseek_harness`），自定义 key 一律过滤——自定义 Harness 的安装由工作负载初始化脚本负责，不走 `harness prepare`。
  - 登录闸门、模型配置注入等专属逻辑仍以 `key === 'kimi_code'` / 内置 key 为条件，自定义 key 不进入。
- **风险点**：`ZAG_HARNESS_SPECS` 体积与注入时机。规格只含字符串字段，单 Harness <1 KiB；仍沿用既有 env 注入通道，不做持久化。

#### 5.2.5 存量资源与可见性边界（明确不做的部分）

- 可见性只作用于「新创建 / 新安装」与「目录读取」；**不回溯**卸载、不修改 `cloudcontainers.harnessTypes`、不改 `installedWorkloads`。
- 会话/工作流/工作群组的 Harness 选择沿用「该云电脑容器已安装的 harness ∩ 控制器探测可用」口径；已安装即视为有权使用（存量保护优先于可见性撤回），因此这些入口不叠加可见性过滤。
- 工作流配置、工作群组成员配置引用的是 `acpServerType` 字符串，不回查工作负载 → 自定义 Harness 删除后仍可读、仍留档（新执行是否可用取决于容器内是否仍可拉起，属既有语义）。

#### 5.2.6 后台管理面

- **工作负载列表/表单**：新增类型单选（新建可选、编辑只读）、Harness 字段组、可见性单选 + 可见租户选择器（复用 `TenantWhitelistPicker` 交互与上限校验）；列表新增「类型」「可见性（公开 / 隐藏 · N 个租户）」列。
- **Harness 配置页**：由固定 3 行改为按 `adminHarnessConfigs` 动态渲染（显示名称 / key / 来源徽标），保存仍按 key upsert；空列表时提示「暂无可用 Harness」。
- **前端标签映射**：`agent-web` 现有两处硬编码 Harness 标签表（创建弹窗的 uppercase 表、`harness-labels.ts` 的 ACP slug 表）改为「优先取 `displayName`，缺失回退 key」，避免新增 Harness 无名称。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| Harness 标识口径 | 保留大写枚举并新增自定义类型表 | 统一为小写 `harnessKey`（= ACP slug），大写枚举降级为 deprecated 别名 | **B** | ACP 通道本身以 slug 表达；统一后 cloud-controller/agent-gear 无需第二套映射，且已有 4 处重复映射可收敛为一处 |
| 自定义 Harness 的存储位置 | 新建独立 `harnessdefs` 集合 | 复用 `cloudworkloads(workloadKind='harness')` + 新字段 | **B** | 复用既有安装/计划/权限/日志链路，零新增聚合；Harness 本质就是「装一个 CLI 的运行环境」 |
| 运行规格下发方式 | worker 主动拉取注册表 API | 经容器 env 由控制面推送（`ZAG_HARNESS_SPECS`） | **B** | 与既有 `ZAG_HARNESS_TYPES` / `ZAG_MODEL_*` 同链路；worker 无控制面凭证、无 DB 访问，零新增网络面 |
| 可见性字段命名 | 复用容器规格的 `whitelistEnabled` | 产品语义 `visibility(public/hidden)` + `visibleTenantIds` | **B** | 产品语言与后台文案一致；语义更明确（隐藏 + 空名单 = 全员不可见），查询用 `$ne:'hidden'` 天然兼容存量缺省 |
| 可见性读取缓存 | 进程内短 TTL 缓存 | 不缓存（每次索引查询） | **B** | 需求要求「立即恢复可见」；跨进程失效无法保证，目录规模有限，索引查询成本低 |
| 不可见工作负载的拒绝文案 | 明确告知「对你不可见」 | 与不存在同码（不泄露存在性） | **标准负载走 B，Harness 走明确告知** | 工作负载 id 不可枚举，避免「猜 id 探存在」；Harness key 已通过 ACP 能力探测暴露，明确文案更有助于排障 |
| 压缩指令存储 | 内联在工作负载行 | 继续独立 `harnessconfigs`（按 key） | **B** | 压缩指令是运行期会话行为配置，与工作流返工共用读取链路；避免双写 |
| 内置 Harness 保护强度 | 完全放开（与现状一致） | 禁止删除、禁止改 key/启动/探测命令 | **B** | 内置专属逻辑（登录闸门、模型注入）依赖 key 与命令稳定；改动会造成不可见的功能失效 |
| 会话/工作流层是否叠加可见性 | 叠加（隐藏后禁止新会话） | 不叠加（已安装即可用） | **B** | PRD 明确「存量不受影响」；已安装 Harness 在容器内客观可用，叠加过滤只会造成体验断裂 |
| `harnessTypes` 契约处理 | 直接替换为新字段 | 新旧并存，旧字段 deprecated | **B** | agent-web / 第三方客户端可平滑升级；互斥校验避免歧义 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `contracts/cloud-controller-websocket.md` | `harnessSpecs` 与 `ZAG_HARNESS_SPECS` 需与 cloud-controller / agent-gear 同步发布 |
| 依赖 | 容器规格的租户白名单实现 | 可见性校验（上限 200、租户存在性、public 强制清空）复用同一口径 |
| 依赖 | agent-gear 版本门禁 | 动态规格需要 `MIN_HARNESS_WORKER_VERSION` 及以上的 worker；旧 worker 会忽略 `ZAG_HARNESS_SPECS`，此时自定义 Harness 不可用（内置不受影响） |
| 约束 | 追加式字段 | 禁止破坏性迁移；`cloudcontainers` / `cloudworkloadlogs` / 会话文档一律不改结构 |
| 约束 | 单一写方 | `cloudworkloads`、`harnessconfigs` 仅 admin-api 写；agent-api、cloud-controller 只读镜像保持 `strict:false` |
| 约束 | 无新增手工清单 | 不追加历史索引；领域事写入 `docs/knowledges/domain` |
| 约束 | 结构日志 | 异步与拒绝路径统一走 `logger` 结构化字段，禁止 `console` |

## 7. 非功能需求

### 7.1 性能

| 项 | 目标 | 设计支撑 |
|---|---|---|
| 可见性过滤开销 | 单次索引查询，P95 增量 < 20ms | `{visibility, visibleTenantIds}` 索引；无 N+1（一次 `find` 后内存映射） |
| Harness 能力列表 | 不逐项探测 | 以「Harness 工作负载行存在且可见」为可用性口径；版本信息仅来自既有 ACP 能力缓存 |
| 可见性变更生效 | 立即（下一个请求） | 不做缓存 |
| 压缩指令变更生效 | ≤60s | 沿用 60s 进程内缓存（记录为非功能口径） |
| 容器启动 | 不新增串行阻塞 | 规格随创建载荷一次性下发，无额外 RTT |

### 7.2 安全

1. **服务端强制**：所有可见性判断在 agent-api 服务层；前端隐藏仅为体验。任何入口（GraphQL / MCP / 内部编排）都经过同一过滤器。
2. **不泄露隐藏资源内容**：拒绝响应不回显脚本、参数默认值、租户名单；错误文案按 §3.6 口径。
3. **配置注入受信边界**：`acpCommand` / `acpArgs` / `probeCommand` 仅管理员可写；agent-gear 以 `execFile` 形态 spawn（不拼 shell），`probeCommand` 走 shell 执行但仅限管理员配置、不下发给前台可读接口。
4. **角色校验**：admin-api 全部 `assertAdmin`；agent-api 依赖 `actorFilter(userId)` + 归属校验，租户上下文来自资源归属而非请求参。
5. **越权回归**：以 API 测试覆盖「构造不可见 id/key 直接调用」的拒绝路径（含 MCP 工具）。

### 7.3 可观测性

| 字段 | 用途 |
|---|---|
| `component: 'harness-registry'` / `'workload-visibility'` | 组件归属 |
| `harnessKey` / `workloadId` / `tenantId` / `visibility` | 定位具体资源与租户 |
| `entryPoint`（`capabilities` / `create_cloud_host` / `install_workload` / `mcp_workload_install`） | 识别拒绝来源入口 |
| `reason`（`not_visible` / `not_found` / `invalid_key` / `reserved_key`） | 拒绝原因（日志内区分，响应不泄露） |
| `specCount` / `availableCount` | 规格下发与动态探测结果计数 |

口径：

- 生命周期事件（Harness 创建/更新/删除、规格下发、探测结果）→ `info`，单次操作至多一条；探测细节与目录过滤逐项 → `debug`。
- 不打印 `initScript` / `postScript` 全文、不打印 `probeCommand` 原文（仅长度或 key）；`acpCommand` 仅记录 basename。
- 错误对象统一 `err` 字段；可见性拒绝使用 `warn`（安全相关但非系统错误）。

## 8. 项目结构

按受影响层次列出模块边界（不含文件级改动清单）：

```
servers/
├── admin-api/      # Harness 注册表写方：工作负载 CRUD 校验、Harness 配置、迁移
├── agent-api/      # 可见性过滤、Harness 能力列表、创建计划装配、MCP 工具
└── cloud-controller/ # 内部容器创建载荷校验、Harness 规格 env 注入、容器 harnessTypes 语义放宽
packages/
└── agent-controller/ # 动态 ACP 注册表（启动/探测）、回退内置映射
apps/
├── admin-web/      # 工作负载表单/列表、Harness 配置页动态化
└── agent-web/      # 云电脑创建 Harness 选项、显示名称、设置-工作负载
contracts/          # admin-cloud-workload / admin-harness / cloud-host / cloud-controller-websocket
docs/knowledges/domain/  # 40-云资源与Harness、01-通用语言、02-上下文地图
```

## 9. 验证口径

> 详细测试矩阵（用例级）由下游「实现方案」节点展开；本节只锁定验证层次与必须覆盖的判定面。

| 层次 | 必测判定面 |
|---|---|
| 契约一致性 | `graphql:check` + codegen 通过；新旧 Harness 字段互斥校验生效 |
| admin-api 单元/API | Harness key 格式/保留字/唯一、启动命令必填、内置保护、可见性名单校验与 public 清空、压缩指令联动、删除自定义 Harness 清理配置行 |
| agent-api 单元/API | 可见性过滤（public / hidden+命中 / hidden+空名单 / 存量缺省）、创建计划（harness 前置、依赖不校验可见性、上限）、安装拒绝、MCP 工具同口径、「已安装保留展示」 |
| cloud-controller 集成 | `harnessSpecs` 与 `harnessTypes` 一致性校验、env 注入、动态 key 追加 `harnessTypes`、旧载荷（无 specs）兼容 |
| agent-gear | `ZAG_HARNESS_SPECS` 解析、动态 spawn/探测、缺失回退内置、非法 JSON 降级、prepare 只处理内置 |
| E2E | 后台建自定义 Harness → 租户创建云电脑 → 会话正常对话；隐藏后不可见租户创建被拒、存量继续可用 |
| 前端 L1/L2 | 表单类型切换与只读态、可见租户选择器、列表列展示、Harness 配置页动态渲染、无横向溢出 |

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] `contracts/` 变更评审通过（admin-cloud-workload / admin-harness / cloud-host / cloud-controller-websocket）
- [ ] 领域模型已同步更新（`docs/knowledges/domain/40-云资源与Harness`、`01-通用语言`、`02-上下文地图`）
- [ ] 可见性在全部入口由服务端强制，越权请求 100% 拒绝
- [ ] 自定义 Harness 零代码可注册并在云电脑内通过通用 ACP 完成对话
- [ ] 存量工作负载默认 public、存量云电脑/会话/工作流/工作群组/日志零回归
- [ ] 内置 Harness 专属行为（`kimi_code` 登录闸门等）不受影响
- [ ] 可见性变更与压缩指令变更的生效时延符合 §7.1

## 11. 相关文档

- 关联 PRD：[`docs/product/draft/20261212-harness-workload-visibility.md`](../../product/draft/20261212-harness-workload-visibility.md)
- 契约：`contracts/admin-cloud-workload.graphql`、`contracts/admin-harness.graphql`、`contracts/cloud-host.graphql`、`contracts/cloud-controller-websocket.md`
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 领域模型：[`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- 来源 Issue：[Deliay/z-agent-gear#786](https://github.com/Deliay/z-agent-gear/issues/786)
