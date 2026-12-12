---
description: 工作负载 Harness 化与租户可见性实现方案（从提案拆解到可执行任务）——以 cloudworkloads(workloadKind=harness)+harnessKey 为单一注册表，contract/agent-session 枚举放宽、cloudhosts.harnessKeys canonical、harness:specs 事件全量收敛与刷新端点、agent-gear 动态 ACP 注册表、admin/agent 两端可见性服务端强制；含 contract/backend/frontend/infra/qa 任务、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、F1~F23 代码事实核对与 D1~D21 计划期裁决（含 PR #788 LGTM nit 与返工 P0/P1/P2 修正）与验收 checklist
type: Permanent
---

# 工作负载 Harness 化与租户可见性实现方案

**功能名称**: 工作负载 Harness 化与租户可见性
**关联提案**: [[../proposals/20261212-feat-harness-workload-visibility.md]]
**关联 PRD**: [[../../product/draft/20261212-harness-workload-visibility.md]]
**关联 Issue**: Deliay/z-agent-gear#786
**计划版本**: v1.0
**创建日期**: 2026-12-12
**feat-branch**: `feature/20261212-harness-workload-visibility`
**主 PR**: [Deliay/z-agent-gear#788](https://github.com/Deliay/z-agent-gear/pull/788)（PRD + 技术方案已 Approve；本计划与 API Spec 同 PR 追加提交）
**领域模型影响**: 本计划不新增/修改领域概念，只把已评审提案的领域变更拆解为可执行任务。提案已同步 [`docs/knowledges/domain/40-云资源与Harness/`](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[`50-会话与交互/`](../../knowledges/domain/50-会话与交互/00-上下文概览.md)、[`01-通用语言-术语表.md`](../../knowledges/domain/01-通用语言-术语表.md)、[`02-上下文地图.md`](../../knowledges/domain/02-上下文地图.md)。实施期若发现代码事实与领域模型不一致，以代码为准回写，不新增第二套口径。

> 本计划是 [[../proposals/20261212-feat-harness-workload-visibility.md]]（技术方案，PR #788 已 Approve）到可执行任务的**拆解**，不重复撰写技术方案本身。架构、契约语义、数据模型字段/索引、状态机与安全口径以提案 §2~§7 为唯一输入；本文只给任务、文件、顺序、测试、迁移、上线与裁决。
>
> **评审闭环**：PR #788 二次评审 **LGTM**（2026-12-12T17:23:44Z，Deliay）。上一轮 P0-1/P0-2/P0-3、P1-4~6、P2-7~9 已在 `1f966589` 闭环；本轮唯一非阻塞 nit（提案 §3.2 残留「名单租户不存在 / 已停用」）已在 §8.2 裁决 **D11** 明确：实现以提案 §6.2 与 PRD 的「仅校验租户存在性，不校验停用状态」为准。
>
> **返工修正（2026-12-12T17:49:19Z Request Changes）**：① P0 版本门禁由 `2.21.0` 修正为 **`2.30.0`**（现网包版本 2.29.0，禁止降级；F23/D9）；② P1 运行期补装触发点从 HTTP 路由层移到 **`workload-dispatcher.appendInstalledWorkload`** 回执（`harnessKey ?? harnessType` → `$addToSet` → 回调 `requestHarnessSpecs`；F22/D21）；③ P2 删除不存在的 `graphql/resolvers/cloud-host-workload.ts`，合并到 `cloud-host.ts`（F21）。

## 1. 目标与范围

### 1.1 目标

按提案 §5 的技术设计拆解为可执行任务，落地五组能力：

1. **单一 Harness 注册表**：`cloudworkloads(workloadKind='harness')` + 规范化 `harnessKey` 同时承载内置与自定义 Harness；内置行由迁移补齐启动/探测字段，读取路径与自定义完全同构。
2. **全链路枚举放宽**：`contracts/agent-session.graphql` 的 9 处 `AcpServerType` 改 `String`；`agent-api` 与 `controller-api` 两份 `sessions` 模型去枚举；`cloudhosts.harnessKeys` 成为 canonical，`harnessTypes` 降级为 deprecated 投影。
3. **运行期动态化**：`harness:specs` 事件为权威收敛通道（register / 运行期补装 / 定义变更刷新三处触发），`ZAG_HARNESS_SPECS` 仅作创建期引导快照；agent-gear 动态探测/拉起，内置映射回退。
4. **可见性服务端强制**：`cloudworkloads` 增加 `visibility` + `visibleTenantIds`，在能力列表、创建云电脑、设置-工作负载目录、安装、MCP 工具五类入口统一 `visibleFilter(tenantId)` 裁决；存量缺省 public。
5. **交付收口**：TDD 红-绿-重构、可独立执行的 API 集成测试 spec、无破坏性迁移、按依赖排序的上线单与可回滚方案。

### 1.2 在范围

| 子项目 | 范围 |
|---|---|
| contract | `admin-cloud-workload.graphql`、`admin-harness.graphql`、`cloud-host.graphql`、`agent-session.graphql`、`cloud-controller-websocket.md`、`agent-session-websocket.md`（口径注记） |
| admin-api | Harness 工作负载 CRUD 校验、可见性、内置保护、Harness 配置动态列表、定义变更刷新、迁移 026 |
| agent-api | 可见性过滤与全部入口、`harnessKeys`、能力列表、创建计划装配、安装校验、MCP 同口径、会话/接力放宽、注册表刷新转发、迁移 042 |
| controller-api | `sessions` 模型 `acpServerType` 去枚举（与 agent-api 共享集合，必须同步） |
| cloud-controller | 内部容器载荷 `harnessSpecs` 校验/注入、`harness:specs` 下发与 ack、刷新端点、容器 `harnessTypes` 语义放宽、版本门禁 |
| agent-controller | 动态 ACP 注册表（env 引导 + 事件全量替换）、探测 5s 超时、spawn 回退、版本号提升 |
| admin-web | 工作负载类型/Harness 字段组/可见性、列表列、Harness 配置页动态化、codegen |
| agent-web | 云电脑创建 Harness 选项与显示名、设置-工作负载展示、`harnessKeys`、codegen |
| qa | 单元/API 集成/内部协议/worker 单测/L2/L4 黄金路径、独立 API spec |

### 1.3 不在范围

承接提案 §1.3，本计划不拆解：

- 内置 Harness 专属行为参数化（`kimi_code` 登录闸门、模型注入等仍按内置 key 显式分支）。
- 同一 Harness 对不同租户的差异化启动参数、按比例灰度、版本矩阵/版本锁定。
- 工作负载脚本引擎、超时/预算模型、执行日志结构改造。
- 本地控制器（local controller）Harness 探测链路改造；动态规格只经云电脑容器下发。
- Harness 卸载入口、安装失败不销毁容器的既有口径。
- UI 视觉稿重做；只按 `docs/engineering/ui-ux-standards.md` 做既有设计系统内的表单/列表增量。
- 新建独立 `harnessdefs` 集合、`cloudcontainers.harnessSpecs` 持久化、可见性短 TTL 缓存（提案 §6.1 已裁决）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约先行<br/>5 份契约 + 双写守卫先红"]
    P1["Phase 1 admin-api 注册表与可见性<br/>模型/校验/DTO/配置/刷新 + 迁移 026"]
    P2["Phase 2 agent-api 读取与可见性<br/>visibleFilter / harnessKeys / capabilities / 会话放宽 + 迁移 042"]
    P3["Phase 3 controller-api 会话模型同步<br/>acpServerType 去枚举"]
    P4["Phase 4 cloud-controller 规格通道<br/>harnessSpecs 校验 / env / register 下发 / dispatcher 补装触发 / refresh"]
    P5["Phase 5 agent-gear 动态注册表<br/>env 解析 / 事件替换 / 动态探测 spawn"]
    P6["Phase 6 前端 admin-web<br/>工作负载表单·列表 + Harness 配置页"]
    P7["Phase 7 前端 agent-web<br/>创建云电脑 / 设置-工作负载 / codegen"]
    P8["Phase 8 QA 收口<br/>API spec 用例 + L2/L4 + 全量回归 + 上线单"]

    P0 --> P1
    P0 --> P2
    P0 --> P4
    P1 --> P2
    P2 --> P3
    P4 --> P5
    P2 --> P6
    P2 --> P7
    P3 --> P8
    P5 --> P8
    P6 --> P8
    P7 --> P8
```

| 阶段 | 可并行性 | 依赖理由 |
|---|---|---|
| P0 契约 | 必须最先 | `contracts/*` 是 admin/agent 手写 schema、codegen、内部协议与测试断言的唯一输入；先红 `T-CONTRACT-*` |
| P1 admin-api | 与 P2/P4 并行 | 注册表写入方；迁移 026 必须早于 P2 读 `harnessKey`（读取侧仍做 legacy 回退，降低滚动窗口风险） |
| P2 agent-api | 依赖 P0，读路径可先按 fixture | 可见性/能力/创建是前台唯一裁决面；`harnessKeys` 迁移 042 只依赖历史 `cloudhosts.harnessTypes` |
| P3 controller-api | 依赖 P0 | 与 agent-api 共享 `sessions` 集合；模型枚举不同步会让自定义 Harness 会话被 controller-api 写入拒绝 |
| P4 cloud-controller | 依赖 P0/P1 | 运行规格装配读 `cloudworkloads` 只读镜像；`harnessTypes` 格式校验替换静态白名单 |
| P5 agent-gear | 依赖 P0/P4 | 事件名、payload、ack 与版本门禁由契约锁定；worker 包版本需先提升再出镜像 |
| P6/P7 前端 | 依赖 P2/P4 契约 | 只消费 GraphQL/codegen；纯函数与 L2 可先用契约 fixture 先行 |
| P8 QA | 依赖 P2/P4/P5 | API 集成需服务就绪；worker 单测可在 P5 内完成，L4 需前端就绪 |

**发布顺序**（详见 §7.1）：admin-api（含 026）→ cloud-controller → agent-api（含 040）→ agent-gear/worker 镜像 → admin-web → agent-web。原因：CC 必须先能接受 `harnessSpecs`；admin 迁移必须先补齐内置行 `harnessKey`；worker 镜像最后切换避免旧 worker 收到未知事件（旧 worker 忽略事件仍按内置回退）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 约定：`新增` = 新建文件；`修改` = 存量改动；`生成物` = codegen 产物，禁止手改。零改动的子项目显式标注并给理由。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/admin-cloud-workload.graphql` | 修改 | ① 新增 `enum CloudWorkloadVisibility { PUBLIC HIDDEN }`；② `CloudWorkload` 新增 `harnessKey: String`、`displayName: String!`、`acpCommand: String`、`acpArgs: [String!]!`、`probeCommand: String`、`visibility: CloudWorkloadVisibility!`、`visibleTenantIds: [ID!]!`；既有 `harnessType: String` 保留并标 `@deprecated(reason: "use harnessKey")`；③ `CreateCloudWorkloadInput` 增加 `workloadKind`、Harness 字段组、`compactCommand`、可见性；④ `UpdateCloudWorkloadInput` 只增加可编辑的 `displayName/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；⑤ 文件头补校验口径（key 正则/保留字/唯一、acpCommand 必填、args/probe 越界、public 归一清空、名单上限 200、内置不可删/不可改 key/命令、错误文案逐字）。 | 提案 §3.1/§3.2/§3.8 |
| `contracts/admin-harness.graphql` | 修改 | ① 新增 `enum HarnessConfigSource { BUILTIN CUSTOM }`；② `HarnessConfig` 主键改 `harnessKey: String!`，新增 `displayName: String!`、`source: HarnessConfigSource!`，保留 `compactCommand/updatedAt`；③ `upsertHarnessConfig(harnessKey: String!, compactCommand: String!)`；④ `enum HarnessType` 保留 deprecated 定义；⑤ 头部说明列表由「固定 3 项」改为「内置 + 自定义全集」。 | 提案 §3.3 |
| `contracts/cloud-host.graphql` | 修改 | ① 新增 `enum HarnessConfigSource`；② 新增 `type CloudHostHarnessOption { harnessKey displayName source available }`；③ `CloudHostCapabilities` 的 `supportedHarnesses` 改为 `[String!]! @deprecated(reason: "use harnessOptions")`（返回小写 key），新增 `harnessOptions: [CloudHostHarnessOption!]!`；④ `CreateCloudHostInput` 新增 `harnessKeys: [String!]`，旧 `harnessTypes` 保留 `@deprecated` 并注明互斥；⑤ `CloudHost` 新增 `harnessKeys: [String!]!`，旧 `harnessTypes` 保留 deprecated 且仅投影内置 key；⑥ `CloudHostWorkloadItem` 新增 `displayName: String!`、`harnessKey: String`；⑦ 补错误码与可见性口径表。 | 提案 §3.4/§3.7/§3.8 |
| `contracts/agent-session.graphql` | 修改 | 9 处 `AcpServerType` → `String`：`Session.acpServerType`、`AcpServerInfo.type`、`CreateSessionInput.acpServerType`（默认 `opencode` 保留）、`acpServerOptions.acpServerType`、`refreshAcpServerOptions.acpServerType`、`harnessLoginStatus.serverType`、`HandoffSessionInput.targetAcpServerType`、`listHistorySessions.acpServerType`、`importHistorySessions.acpServerType`；`enum AcpServerType` 保留 deprecated 定义并加注释「无字段引用，仅旧客户端 codegen 过渡」。 | 提案 §3.5；PR #788 P0-1 |
| `contracts/cloud-controller-websocket.md` | 修改 | ① `POST /internal/containers`（purpose=harness）新增 `harnessSpecs`（引导快照）与一致性校验 `invalid harness spec`；② 新增 `harness:specs` / `harness:specs:result` 事件（全量替换、ack ≤10s、requestId 关联、`worker_unsupported` 短路）；③ 新增 `POST /internal/harness-specs/refresh`（agent-api 调用）与 `POST /internal/harness-registry/refresh`（admin-api 调用）契约；④ `acp:check` type 可为任意 harnessKey、单条探测 5s；⑤ 版本门禁与 `agentGearMinVersion` 计算。 | 提案 §3.6；PR #788 P0-2 |
| `contracts/agent-session-websocket.md` | 修改 | 注记 `workload_list` / `workload_install` 继承 agent-api `cloudHostWorkloadService` 的可见性过滤与 `requireCloudHost`，不单独实现过滤；不可见统一 `Workload not found`。 | 提案 §3.7/§5.2.2 |
| `contracts/workflow.graphql`、`contracts/workgroup.graphql` | 零改动（核对） | 两处早已使用 `String` 表达 `acpServerType`，本次只需在契约测试中断言其与 `agent-session` 放宽后的口径一致，不做字段变更。 | 提案 §3.5 |

**契约双写守卫（先红）**：每个 `contracts/*.graphql` 变更都必须在对应 `servers/*/src/graphql/schemas/*.test.ts` 增加 SDL 双写断言。最少覆盖：`CloudWorkload` 新字段与 deprecated `harnessType` 并存、`CreateCloudWorkloadInput.harnessKey` 可空、`CloudHostCapabilities.harnessOptions` 类型、`CreateCloudHostInput.harnessKeys` 与 `harnessTypes` 互斥注释、`Session.acpServerType` 为 `String!` 且 `enum AcpServerType` 仍存在。

### 3.2 backend

#### 3.2.1 admin-api（注册表唯一写方）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/models/cloud-workload.ts` | 修改 | 新增 `harnessKey`（trim，`partial unique {harnessKey:{$type:'string'}}`）、`displayName`、`acpCommand`、`acpArgs`、`probeCommand`、`visibility`（enum public/hidden，default public，index）、`visibleTenantIds`（默认 []）；`harnessType` 保留为 deprecated（去掉 `enum`，避免自定义 key 误入库；仍作为历史/回滚读取列）；新增 `{visibility:1,visibleTenantIds:1}` 索引；`workloadKind` 保持不可变语义（服务层保证）。 | 提案 §4.1 |
| `servers/admin-api/src/services/cloud-workload.ts` | 修改 | ① DTO 扩展新字段；② `create` 校验 `workloadKind`、`harnessKey` 正则/保留字/唯一、`acpCommand` 必填、`acpArgs` ≤20/单项 ≤128、`probeCommand` ≤512、`displayName` 1~64、`compactCommand`；③ `visibility` 归一（public 强制清空名单）、租户**仅校验存在性**、上限 200、ObjectId 校验、去重保序；④ `update` 合并式校验，内置行（`isPreset=true`）禁止改 `workloadKind/harnessKey/acpCommand/acpArgs/probeCommand` 与删除，允许改 `name/displayName/脚本/参数/依赖/visibility/visibleTenantIds/compactCommand`；⑤ `mapWorkload` 输出 `displayName = displayName ?? name`、`harnessKey`、可见性；⑥ 自定义 Harness 删除时先删 `harnessconfigs` 行（幂等）再删工作负载；⑦ 新增 `findHarnessByKey(key)` / `listHarnessKeys()` 供配置服务与刷新使用；⑧ 拒绝路径 `logger.warn({ component:'workload-visibility', entryPoint, reason })`，不打印脚本/命令原文。 | 提案 §3.2/§3.8/§5.2.6 |
| `servers/admin-api/src/graphql/schemas/cloud-workload.ts` | 修改 | 与 `contracts/admin-cloud-workload.graphql` 逐字段同步（含 deprecated 标注与注释）；新增 `CloudWorkloadVisibility` 枚举。 | 契约双写 |
| `servers/admin-api/src/graphql/resolvers/cloud-workload.ts` | 修改 | ① 错误映射新增 `invalid harness key` / `harness key is reserved` / `harness key already exists` / `acp command is required` / `invalid acp args` / `invalid probe command` / `invalid tenant in visible tenants` / `too many visible tenants` / `workload kind is immutable` / `harness key is immutable` / `preset workload cannot be deleted`；② create/update/delete 成功后 `void notifyHarnessRegistryChanged(harnessKey?)`（best-effort，不翻转 mutation 成功）；③ 日志记录 `harnessKey/workloadId/visibility/entryPoint`。 | 提案 §3.8/§5.2.6 |
| `servers/admin-api/src/models/harness-config.ts` | 修改 | 主键改 `harnessKey`（String，必填，trim，`uniq_harness_config_key`）；保留 deprecated `harnessType`（可空，仅内置三值，双写用于回滚）并移除 `enum`/旧唯一索引声明；导出 `BUILTIN_HARNESS_KEYS = ['opencode','kimi_code','deepseek_harness']`。 | 提案 §4.1；D5 |
| `servers/admin-api/src/services/harness-config.ts` | 修改 | ① `listConfigs()` 从 `cloudworkloads(workloadKind='harness')` 读全集（内置 + 自定义），未配置行回退 `/compact`，输出 `displayName`（缺省 name）与 `source`（`isPreset` / 内置 key → BUILTIN，否则 CUSTOM）；② `upsertConfig(harnessKey, compactCommand)` 校验 key 格式与存在性；③ 内置/自定义都按 key 写，内置行同步写 `harnessType`（大写）冗余；④ 删除工作负载时 `deleteConfig(key)` 幂等。 | 提案 §3.3/§5.2.6 |
| `servers/admin-api/src/graphql/schemas/harness-config.ts` | 修改 | 同步 `harnessKey/displayName/source` 与 `upsertHarnessConfig(harnessKey,...)`；保留 deprecated `HarnessType`。 | 契约双写 |
| `servers/admin-api/src/graphql/resolvers/harness-config.ts` | 修改 | 参数 `harnessType` → `harnessKey: string`；错误映射 `invalid harness key`；管理端全量不做租户过滤。 | 提案 §3.3/§3.7 |
| `servers/admin-api/src/services/harness-registry-refresh.ts` | 新增 | `notifyHarnessRegistryChanged(harnessKey?: string)`：未配置 `AGENT_API_URL`/`INTERNAL_API_TOKEN` 时 `warn` 返回；`POST {AGENT_API_URL}/internal/harness-registry/refresh`，body `{harnessKey}`，5s 超时；所有错误仅 `warn`，fire-and-forget。风格对齐 `model-push-notifier.ts`。 | 提案 §3.6(3)/§5.2.6 |
| `servers/admin-api/src/migrations/026-cloud-workload-harness-registry.ts` | 新增 | 见 §6.2（索引、内置行回填、存量 visibility、harnessconfigs 键迁移 + 冗余列、删除旧索引）；幂等、结构化日志 `component: 'migration/026-cloud-workload-harness-registry'`。 | 提案 §4.1；D4 |
| `servers/admin-api/src/migrations/026-cloud-workload-harness-registry.test.ts` | 新增 | 迁移单测：内置 3 行回填、存量 public、自定义行不写 harnessKey、harnessconfigs 大写入小写迁移且可重入、旧索引删除/新索引存在、`$setOnInsert` 不覆盖已有压缩指令。 | TDD |
| `servers/admin-api/src/index.ts` | 修改 | 注册 `migration026CloudWorkloadHarnessRegistry` 到 `runMigrations([...])` 末尾，并补迁移说明注释。 | 迁移 runner |

#### 3.2.2 agent-api（可见性唯一裁决面）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/cloud-workload.ts` | 修改 | 只读镜像补字段：`harnessKey/displayName/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；保留 `strict:false` 与 `harnessType` 兼容读取。 | 提案 §4.1 |
| `servers/agent-api/src/models/cloud-host.ts` | 修改 | ① 新增 `harnessKeys: [String]`（默认 []）；② `harnessTypes` 去掉 `enum`，保留 deprecated；③ 保留 `HARNESS_TYPES/HARNESS_ACP_TYPES` 作为**仅内置**映射单一来源，新增 `BUILTIN_HARNESS_KEYS` 与 `isBuiltinHarnessKey()`、`projectBuiltinHarnessTypes(keys)`。 | 提案 §4.1；PR #788 P0-3 |
| `servers/agent-api/src/models/session.ts` | 修改 | `acpServerType` 去 `enum`，改 `String, required, match: /^[a-z][a-z0-9_-]{0,31}$/`。 | 提案 §3.5/§4.1；PR #788 P0-1 |
| `servers/agent-api/src/models/harness-config.ts` | 修改 | 主键改 `harnessKey`（String，必填，索引 `uniq_harness_config_key`），保留 deprecated `harnessType` 可选；`autoIndex=false` 纪律不变。 | 提案 §4.1 |
| `servers/agent-api/src/services/workload-visibility.ts` | 新增 | `visibleFilter(tenantId)`：无租户 → `{ _id: { $in: [] } }`；有租户 → `{ $or: [{ visibility: { $ne: 'hidden' } }, { visibleTenantIds: String(tenantId) }] }`；`isVisible(doc, tenantId)`；`HARNESS_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/`；`assertHarnessKey()`。所有入口只调用此模块，禁止手写条件。 | 提案 §3.7/§5.2.2 |
| `servers/agent-api/src/services/cloud-workload-catalog.ts` | 修改 | ① `listAll(tenantId?)`、`listStandard(tenantId?)`、`listByIds(ids)`、`findById(id, tenantId?)`、`findByIds(ids)`；② `tenantId` 为空按「无租户」返回空集合（`cloudHostCapabilities` 走租户上下文）；③ item 增加 `displayName/harnessKey`；④ 可见性过滤统一走 `workload-visibility`。 | 提案 §5.2.2/§5.2.3 |
| `servers/agent-api/src/services/cloud-workload-reader.ts` | 修改 | 改为按 `harnessKey` 读取：`listHarnessWorkloads(tenantId?)`、`findHarnessWorkload(key, tenantId?)`、`toHarnessSpec(doc)`（`{key,displayName,command,args,probeCommand}`）；内置 3 行与自定义同一路径；保留 `harnessSlug` 兼容导出但标记 deprecated。 | 提案 §5.2.1/§5.2.4 |
| `servers/agent-api/src/services/cloud-host-workload-service.ts` | 修改 | ① `list(userId, controllerId)`：可见目录 ∪ 本机已安装（已安装项通过 `findByIds` 无过滤补全展示，`installed=true`）；② `listCatalog(tenantId)`：按租户可见性过滤 standard；③ `createInstallOperation`：`findById(workloadId, tenantId)`，不可见/不存在统一 `Workload not found`；④ 安装成功按 `harnessKey` 失效 ACP 能力缓存；⑤ `CloudHostWorkloadItem` 增加 `displayName/harnessKey`；⑥ 日志 `entryPoint: 'mcp_workload_install'|'install_workload'`。 | 提案 §3.4/§5.2.2；PR #788 P1-5 |
| `servers/agent-api/src/services/cloud-host-service.ts` | 修改 | ① `CreateCloudHostInput` 增加 `harnessKeys`/保留 `harnessTypes`，`validateInput` 做互斥、格式、去重、可见性、存在性校验；② `getCapabilities()` 返回 `{enabled, supportedHarnesses(keys), harnessOptions}`；③ 创建计划：`harnessKeys` 解析为 Harness 工作负载（params 默认值）→ `resolveCreateWorkloadPlan`，显式 `workloadIds` 走可见标准目录，隐式依赖不校验可见性；④ `startHarness` 载荷带小写 `harnessTypes` + `harnessSpecs`；⑤ 默认会话改按 `harnessKeys.length===1` + `harnessKeys[0]`；⑥ `mapCloudHost` 同时输出 `harnessKeys` 与内置投影 `harnessTypes`（自定义过滤）；⑦ 创建时对内置 key 双写 `harnessTypes`（回滚兼容，D6）；⑧ 错误码 `harness is not available: <key>` / `invalid harness key: <key>` / `invalid workload: <id>` / `harnessTypes and harnessKeys are mutually exclusive`。 | 提案 §3.4/§5.2.3/§5.2.5；PR #788 P0-3 |
| `servers/agent-api/src/services/cloud-host-workload-plan.ts` | 修改 | `harnessPresets` 类型改为 `Array<{id,paramSchema,harnessKey?,displayName?}>`；Harness 项 params 用 `resolveDefaultParams` 归一；保持 `<harness 前置 + 后序 DFS + 去重 + ≤5/≤10` 不变量；`invalid workload` 文案不变。 | 提案 §5.2.3 |
| `servers/agent-api/src/services/harness-config.ts` | 修改 | `resolveCompactCommand(acpServerType)` 直接按 `harnessKey` 查 `harnessconfigs.harnessKey`（不再经 uppercase 映射）；缓存 key 改 `harness-compact:<harnessKey>`；无行/失败回退 `/compact`；保留 60s TTL。 | 提案 §2.3/§4.2 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① 入参 `acpServerType` 先做格式校验；② 云电脑允许集合 = `host.harnessKeys` ∪ `container.harnessTypes`（均为小写 key，删除字面量映射）；③ 0 个已安装时保持现状（不额外拒绝，避免存量 0-harness 主机行为变化）；④ 错误文案保持 `unsupported harness type: <type>`；⑤ 日志记录 harnessKey。 | 提案 §3.5/§5.2.5；F11 |
| `servers/agent-api/src/services/session-handoff.ts` | 修改 | 目标 Harness 校验与 `session.ts` 同口径：格式 + 控制器能力 + 云电脑 `harnessKeys ∪ container.harnessTypes`；删除字面量映射；保持 `sameHarness` 与 Mode/Model 继承语义不变。 | 提案 §3.5；F12 |
| `servers/agent-api/src/services/harness-login-service.ts` | 修改 | Kimi 闸门判定改 `host.harnessKeys.includes('kimi_code')`（旧行回退 `harnessTypes` 含 `KIMI_CODE`）；其它 key 一律不启用登录闸门。 | 提案 §5.2.4；F9 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 修改 | 与 `contracts/cloud-host.graphql` 同步：`HarnessConfigSource`、`CloudHostHarnessOption`、`harnessOptions`、`harnessKeys`、`CloudHostWorkloadItem.displayName/harnessKey`；`supportedHarnesses` 改 `[String!]!` deprecated。 | 契约双写 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 9 处 `AcpServerType` → `String`（与 `contracts/agent-session.graphql` 逐一对应）；枚举保留 deprecated。 | 契约双写；PR #788 P0-1 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | 修改 | ① `createCloudHost` 透传 `harnessKeys`/`harnessTypes`；② `cloudHostCapabilities` 使用租户上下文；③ `CloudHost.harnessTypes` 字段 resolver 投影内置 key；④ `CloudHost.harnessKeys` 直接返回；⑤ `CloudHostWorkloadItem.displayName/harnessKey` 字段透传；⑥ `cloudHostWorkloadCatalog` 解析租户上下文后调用 `listCatalog(tenantId)`；`cloudHostWorkloads` 不变（服务层已合并可见 ∪ 已安装）。现网这两个 resolver 均在本文件（F21），不存在独立 `cloud-host-workload.ts`。 | 提案 §5.2.2；PR #788 返工 P2 |
| `servers/agent-api/src/services/cloud-controller-client.ts` | 修改 | `StartHarnessInput` 增加 `harnessSpecs`；新增 `refreshHarnessSpecs({harnessKey?})` 调 `POST /internal/harness-specs/refresh`，返回 `{delivered, skipped}`；超时/网络错误转 `CloudControllerUnavailableError`。 | 提案 §3.6 |
| `servers/agent-api/src/routes/internal-harness-registry.ts` | 新增 | `POST /refresh`：Bearer `INTERNAL_API_TOKEN` 常量时间比较；body `{harnessKey}` 格式校验；转调 `cloudControllerClient.refreshHarnessSpecs`；返回 `{delivered, skipped}`；错误体 `{error:'UNAUTHORIZED'|'INVALID_HARNESS_KEY'|'CONTROL_PLANE_UNAVAILABLE'}`。 | 提案 §3.6(3) |
| `servers/agent-api/src/index.ts` | 修改 | 挂载 `/internal/harness-registry`；注册 `migration040CloudHostHarnessKeysBackfill`。 | 路由/迁移 |
| `servers/agent-api/src/migrations/042-cloud-host-harness-keys-backfill.ts` | 新增 | 见 §6.2：`harnessKeys` 为空时由 deprecated `harnessTypes`（uppercase）反推小写 key；幂等；不修改 `harnessTypes`；结构化日志。 | 提案 §4.1 |
| `servers/agent-api/src/migrations/042-cloud-host-harness-keys-backfill.test.ts` | 新增 | 迁移单测：单/多/未知/空 `harnessTypes`、已有 `harnessKeys` 不覆盖、重复执行稳定、`deletedAt` 行同样回填。 | TDD |

#### 3.2.3 controller-api（会话模型同步，零业务改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/session.ts` | 修改 | `acpServerType` 去掉 8 值 `enum`，改 `String, required, match: /^[a-z][a-z0-9_-]{0,31}$/`；与 agent-api 共享 `sessions` 集合，必须同版本发布。 | 提案 §3.5；F10（技术方案未列，计划补） |
| `servers/controller-api/src/services/acp-session-manager.ts` | 零改动（核对） | 仅按 `sess.acpServerType` 透传/兜底 `opencode`，无枚举白名单；自定义 key 可直接透传。新增单测断言非内置 key 正常透传。 | F10 |
| `servers/controller-api/src/services/acp-capability-detector.ts` / `socketio.ts` | 零改动（核对） | `acp:check` 与结果 `{type,available,version}` 本来就是 `string`，无白名单。 | F10 |

#### 3.2.4 cloud-controller（内部协议与容器编排）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/models/cloud-workload.ts` | 修改 | 只读镜像补 `harnessKey/displayName/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；保留 `harnessType`；不新增索引（只读）。 | 提案 §4.1 |
| `servers/cloud-controller/src/repositories/workload-repository.ts` | 修改 | 实体补 `harnessKey/displayName/acpCommand/acpArgs/probeCommand`；新增 `findByHarnessKeys(keys)`、`findHarnessByIds(ids)`（按 `_id` 或 `harnessKey` 读镜像）。 | 规格装配 |
| `servers/cloud-controller/src/services/harness-specs.ts` | 新增 | 纯函数 + 装配器：`validateHarnessSpecs(types, specs)`（集合一致/key 格式/command 非空/probe ≤512/args ≤20）、`buildHarnessSpecsFromDefinitions(defs)`、`assembleHarnessSpecs(harnessTypes, repo)`（缺失 key 跳过 + warn，不阻断其他 key）。 | 提案 §3.6(1)(2) |
| `servers/cloud-controller/src/routes/internal-api.ts` | 修改 | ① `parseHarnessRequest`：`harnessTypes` 去掉 `SUPPORTED_HARNESS_TYPES` 白名单，改格式校验 + `harnessSpecs` 一致性校验；镜像缺失时降级为仅格式校验（warn）；② `ParsedHarnessRequest` 携带 `harnessSpecs`；③ `StartHarnessOptions` 透传 specs 给 `containerService.start`；④ 新增 `POST /internal/harness-specs/refresh`（Bearer 内部 token）：body `{harnessKey?}`，校验 key，查询 online 且 `harnessTypes` 命中的容器，逐个 emit `harness:specs`，返回 `{delivered, skipped}`，无匹配返回 `delivered:0`；⑤ 错误 `INVALID_HARNESS` / `INVALID_HARNESS_KEY`。 | 提案 §3.6；F13/F14 |
| `servers/cloud-controller/src/services/container-service.ts` | 修改 | `StartHarnessOptions` 增加 `harnessSpecs`；容器 env 注入 `ZAG_HARNESS_TYPES`（小写 key）与 `ZAG_HARNESS_SPECS`（JSON 字符串，引导快照）；不持久化 specs；历史/空 specs 不注入 `ZAG_HARNESS_SPECS`（旧行为逐字兼容）。 | 提案 §3.6(4)；F14 |
| `servers/cloud-controller/src/services/workload-dispatcher.ts` | 修改 | ① `CloudWorkloadEntity` 已补 `harnessKey`（§3.2.4 仓储行）；`appendInstalledWorkload` 取 `workload.harnessKey ?? workload.harnessType` 作为 key 执行 `$addToSet`（现网只读 `harnessType`，F22）；② `WorkloadDispatcherDeps` 新增可选 `requestHarnessSpecs?: (containerId: string) => Promise<void>` 回调；仅在 `record.trigger==='runtime'` 且 `$addToSet` 成功后**由 dispatcher 触发**（fire-and-forget + catch warn，不阻塞 `workload:result` 回执，也不在 HTTP 路由层触发）；③ 单测覆盖 `harnessKey` 优先、legacy `harnessType` 回退、回调调用/失败不阻断执行记录。 | PR #788 返工 P1；F22 |
| `servers/cloud-controller/src/services/socketio-gateway.ts` | 修改 | ① 新增 `requestHarnessSpecs(containerId, payload, timeoutMs)`：与 `harness:models` 同构的 requestId + ack（≤10s），并发新请求收敛旧请求；② `socket.on('harness:specs:result')` 校验 requestId/containerId/applied/count，settle 待回执；③ register 成功后（`registered` emit 之后、`markOnline`/初始化照旧）按 `record.harnessTypes` 实时装配并 emit；装配失败仅 warn；④ 版本 < `MIN_HARNESS_SPECS_WORKER_VERSION` 时短路返回 `worker_unsupported`；⑤ 暴露 `requestHarnessSpecs` 给 index 注入 dispatcher，运行期补装由 dispatcher 回调触发（不在路由层）；⑥ 单测覆盖 register/补装/刷新三条触发路径与 ack 超时。 | 提案 §3.6(2)；PR #788 P0-2/返工 P1 |
| `servers/cloud-controller/src/services/worker-version.ts` | 修改 | 新增 `MIN_HARNESS_SPECS_WORKER_VERSION = '2.30.0'` 与 `supportsHarnessSpecPush(raw)`（语义对齐 `supportsHarnessModelPush`：版本不可得视为 true，不短路）；`harnessMinVersion(keys)` 改为：内置 key 查 `MIN_HARNESS_VERSION_BY_TYPE`，自定义 key 取 `MIN_HARNESS_SPECS_WORKER_VERSION`；`MIN_HARNESS_WORKER_VERSION` 保持 2.17.1。 | 提案 §3.6/§6.2；D9 |
| `servers/cloud-controller/src/index.ts` | 修改 | 装配 gateway bridge 的 `requestHarnessSpecs`（与 `requestHarnessModels` 同位置）；internal-api deps 注入；在构造 `WorkloadDispatcher` 时注入 `requestHarnessSpecs: (containerId) => gateway.requestHarnessSpecs(containerId)` 回调（运行期补装触发点）。 | 路由/运行期接线；PR #788 返工 P1 |
| `servers/cloud-controller/src/models/cloud-container.ts` | 修改 | 删除 `SUPPORTED_HARNESS_TYPES`（或改为 deprecated 空导出，D13）；`harnessTypes` 注释改「harnessKey 集合」；不持久化 specs。 | 提案 §4.1；PR #788 P0-3 |

#### 3.2.5 agent-controller / agent-gear（动态 ACP 注册表）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/specs.ts` | 新增 | `HarnessSpec` 类型与 `parseHarnessSpecsEnv(raw)`（JSON 数组、字段校验、非法整体回退空 + warn）；`DynamicHarnessRegistry`：`replace(specs)` 原子替换、`get(key)`、`list()`、`invalidateProbes(key?)`；`parseProbeCommand`（shell 执行，5s 超时）。 | 提案 §5.2.4 |
| `packages/agent-controller/src/acp/detector.ts` | 修改 | ① 构造器/可注入 `DynamicHarnessRegistry`；② `getSpawnerConfig(key)`：动态表优先 → 内置表回退 → `opencode`；③ `detect()`：内置检测项 + 动态项合并；动态项优先 `probeCommand`（`exec` + `timeout:5000` + `killSignal`），无 probe 时检测 `command` 可执行；同一 key 去重；单条超时 `available:false` 并记录 `harness_probe_timeout`，不阻塞其他项；④ `parseVersion` 复用。 | 提案 §5.2.4；D15 |
| `packages/agent-controller/src/acp/prober.ts` | 修改 | 按 `serverType` 探测时使用 `getSpawnerConfig` 的动态结果；无变更路径保持。 | 提案 §5.2.4 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① 启动时 `parseHarnessSpecsEnv(process.env.ZAG_HARNESS_SPECS)` 初始化 registry；② `socket.on('harness:specs', payload => ...)` 全量替换、失效探测缓存、回 `harness:specs:result {requestId,applied:true,count}`；非法 payload 回 `applied:false` + error（脱敏）；③ register 前/后不重复请求，依赖服务端触发。 | 提案 §3.6(2)；PR #788 P0-2 |
| `packages/agent-controller/src/harness/env.ts` | 零/微改 | `resolvePrepareTypes()` 仍只接受 `opencode`/`deepseek_harness`；自定义 key 不进入 prepare。补注释与单测。 | 提案 §5.2.4 |
| `packages/agent-controller/package.json` | 修改 | 版本由现网 **2.29.0** 提升到 **2.30.0**（F23）；只上调不降级；`version` 同时用于 register 上报与 `harness:specs` 门禁。 | 提案 §6.2；D9/PR #788 返工 P0 |
| `packages/agent-controller/src/acp/specs.test.ts`、`detector.dynamic.test.ts`、`socketio-client.harness-specs.test.ts` | 新增 | 见 §5 测试矩阵 T-WORKER*。 | TDD |

### 3.3 frontend

#### 3.3.1 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/graphql/queries.ts` | 修改 | `ADMIN_CLOUD_WORKLOADS` 增加 `displayName/harnessKey/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；保留 `harnessType`（deprecated 读取）。 | 契约 |
| `apps/admin-web/src/graphql/mutations.ts` | 修改 | `CLOUD_WORKLOAD_FIELDS` 同步新字段；`Create/UpdateCloudWorkload` 自动继承 input 变量。 | 契约 |
| `apps/admin-web/src/graphql/types.ts` | 修改 | `CloudWorkloadData` 增加 `displayName/harnessKey/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；`CloudWorkloadKind`、`CloudWorkloadVisibility`；`CloudWorkloadInputData` 增加可选 Harness/可见性字段；`harnessType` 标 deprecated。 | 手写类型 |
| `apps/admin-web/src/components/cloud-workloads/WorkloadFormDialog.tsx` | 修改 | ① 新建时「类型」单选（标准/Harness），编辑只读；② Harness 字段组：`harnessKey`（新建可填、编辑只读）、`displayName`、`acpCommand`+`acpArgs`（字符串数组编辑）、`probeCommand`、`compactCommand`；③ 可见性单选（公开/隐藏）+ 可见租户选择器（仅隐藏展开）；④ 内置行按白名单禁用 key/命令字段与删除入口；⑤ 前端预校验（key 正则、命令必填、args/probe 长度、可见租户上限），服务端仍权威；⑥ 对话框内 `min-w-0`/`wrap-anywhere` 防溢出。 | PRD 功能点 1/3/5；提案 §5.2.6 |
| `apps/admin-web/src/components/cloud-workloads/WorkloadTable.tsx` | 修改 | 新增「可见性」列（公开 / 隐藏 · N 个租户）与 Harness key/displayName 展示；类型列保留。 | PRD 功能点 3 |
| `apps/admin-web/src/lib/workload-harness.ts` | 新增 | 纯函数：`HARNESS_KEY_PATTERN`、`RESERVED_HARNESS_KEYS`、`validateHarnessKey`、`splitAcpArgs`/`joinAcpArgs`、`validateVisibleTenants`、`toWorkloadInput`；与契约文案同源。 | TDD |
| `apps/admin-web/src/pages/CloudWorkloadsPage.tsx` | 修改 | 传入新表单 props；创建/更新后刷新列表；删除自定义 Harness 后刷新 Harness 配置页缓存（Apollo refetch 或失效）。 | PRD 功能点 5 |
| `apps/admin-web/src/pages/HarnessConfigsPage.tsx` | 修改 | 由固定 3 行改为 `adminHarnessConfigs` 动态渲染：显示名称、key、来源徽标（内置/自定义）、压缩指令输入；按 `harnessKey` upsert；空列表提示「暂无可用 Harness」。 | 提案 §5.2.6；PRD 功能点 2/5 |
| `apps/admin-web/src/graphql/harness-config.ts` | 修改 | 类型与 GQL 改 `harnessKey/displayName/source`；`HARNESS_TYPES` 静态常量删除或仅保留 deprecated 兜底；`UpsertHarnessConfigVariables` 改 key。 | 契约 |
| `apps/admin-web/src/lib/harness-config.ts` | 修改 | 错误映射新增 `invalid harness key`；压缩指令规则不变。 | 契约 |
| `apps/admin-web/src/components/cloud-host-specs/TenantWhitelistPicker.tsx` | 修改（复用/提升） | 抽到共享 `apps/admin-web/src/components/tenant-whitelist/TenantWhitelistPicker.tsx`，旧路径 re-export 保持测试稳定；常量提升为 `apps/admin-web/src/lib/tenant-whitelist.ts` 的 `MAX_VISIBLE_TENANTS = 200`，规格页保留别名 `SPEC_WHITELIST_MAX_TENANTS`。 | PRD 功能点 3；D16 |
| `apps/admin-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | Phase 0 后执行 `pnpm --dir apps/admin-web run graphql:codegen`；`graphql:check` + `tsc -b` 门禁。 | frontend-rules L1 |

#### 3.3.2 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `CLOUD_HOST_CAPABILITIES` 增加 `harnessOptions { harnessKey displayName source available }`；`CLOUD_HOST_WORKLOADS` / `CLOUD_HOST_WORKLOAD_CATALOG` 增加 `displayName/harnessKey`。 | 契约 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | `CloudHostCapabilitiesData` 增加 `harnessOptions: CloudHostHarnessOptionData[]`；`supportedHarnesses` 标 deprecated 且改为 `string[]`；`CloudHostWorkloadItemData` 增加 `displayName/harnessKey`；`CloudHostData` 增加 `harnessKeys`。 | 手写类型 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | 修改 | Harness 多选改用 `capabilities.harnessOptions`（`harnessKey` 提交、`displayName` 展示、`source` 徽标）；提交字段改 `harnessKeys`；保留旧 `harnessTypes` 回退（服务端兼容）；空列表提示；错误映射 `harness is not available: <key>`。 | PRD 功能点 2/4；提案 §3.4 |
| `apps/agent-web/src/components/cloud-host/CloudHostWorkloadsSection.tsx` | 修改 | 列表用 `displayName` 展示；Harness 项展示 key/来源；已安装项即使隐藏仍展示「已安装」；安装不可见统一错误提示。 | PRD 功能点 4；提案 §3.4 |
| `apps/agent-web/src/lib/harness-labels.ts` | 修改 | 新增 `harnessLabelFromOption(key, options)`：优先 `displayName`，缺失回退静态映射/key；静态表继续服务会话头/历史数据。 | 提案 §5.2.6 |
| `apps/agent-web/src/hooks/useCloudHostProvisioning.ts` | 修改 | 类型/映射支持 `harnessKeys` 与 `harnessOptions`；不改变创建流程状态机。 | 契约 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | Phase 0 后执行 `pnpm --dir apps/agent-web run graphql:codegen`；`graphql:check` + `tsc -b` 门禁。 | frontend-rules L1 |
| 会话/工作流/工作群组 Harness 选择处 | 零改动（核对） | 均消费控制器能力探测的 `string` acpServerType；`apps/agent-web/src/graphql/types.ts` 已是 `string`。仅 codegen 类型更新；显示名通过 `harnessLabelFromOption` 补齐。 | 提案 §5.2.5 |

### 3.4 infra

| 项 | 改动 | 内容 |
|---|---|---|
| `packages/agent-controller/package.json` | 修改 | 版本提升（动态规格能力版本，D9）；无新增依赖（探测超时用 Node `exec` 的 `timeout`，不引 semver）。 |
| `deploy/images/worker/Dockerfile` / `BUILD.md` | 核对 | 镜像构建自动读取 package 版本；无需新层/新 env；BUILD 文档补「ZAG_HARNESS_SPECS 为引导快照，权威由 harness:specs 收敛」。 |
| `aspire/AgentGear.AppHost` | 零改动（核对） | 无新增服务/端口/env 常量；内部刷新端点复用既有 `INTERNAL_API_TOKEN` 与控制器 URL。 |
| `deploy/k8s/` | 零改动 | 无新 K8s 资源；容器 env 由 cloud-controller 注入。 |
| `contracts/observability.md` | 零改动（核对） | 复用既有字段字典；新增 `component` 值（`workload-visibility`/`harness-registry`/`harness-specs`）属字段取值，不新增契约字段。 |

### 3.5 qa

| 文件 | 改动 | 内容 |
|---|---|---|
| `tests/api/src/admin-api/cloud-workload.test.ts` | 修改 | 新增 Harness/可见性用例（见 §5 与独立 API spec）。 |
| `tests/api/src/admin-api/harness-config.test.ts` | 修改 | 动态列表、按 key upsert、删除联动。 |
| `tests/api/src/agent-api/cloud-host.test.ts` | 修改 | 能力列表、`harnessKeys` 创建、默认会话、投影。 |
| `tests/api/src/agent-api/cloud-host-workload.test.ts` | 修改 | 可见目录 ∪ 已安装、安装拒绝、MCP 同口径。 |
| `tests/api/src/agent-api/session-acp-server-type.test.ts` | 新增 | 自定义 key 创建会话/接力、格式校验、可用性校验。 |
| `tests/api/src/cloud-controller/internal-harness-specs.test.ts` | 新增 | `harnessSpecs` 校验/env 引导/refresh/register 下发（真实 socket 或 fake worker）。 |
| `servers/cloud-controller/src/services/workload-dispatcher.test.ts` | 修改 | 补装成功回执：`harnessKey` 优先于 `harnessType`、`$addToSet` 后回调触发、回调失败不阻断 `installedWorkloads` 写入（T-CC8）。 |
| `tests/e2e/src/harness-workload-visibility.spec.ts` | 新增 | 后台建自定义 Harness → 租户创建云电脑 → 会话对话；隐藏后不可见租户创建被拒、存量可用（1~2 条黄金路径，`serial`）。 |
| `docs/engineering/plan/20261212-feat-harness-workload-visibility-api-spec.md` | 新增 | 独立 API 集成测试 spec（本节点交付）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（按阶段）

| 阶段 | 先红测试（示例 ID） | 最小实现 | 重构点 |
|---|---|---|---|
| P0 契约 | `T-CONTRACT-WL1~6`、`T-CONTRACT-HC1~3`、`T-CONTRACT-SESSION1~3`：解析 contracts 与手写 SDL，断言新字段/类型/deprecated | 仅改 SDL 与 schema 镜像 | 抽取 `assertSchemaIncludes` 共用断言 |
| P1 admin-api | `T-ADMIN-WL-HK1~8`、`T-ADMIN-WL-VIS1~6`、`T-ADMIN-HC1~4`、`T-MIG026-*` | 模型字段 + 服务校验 + 映射 | 把 key 正则/保留字/名单校验抽成纯函数，服务层只编排 |
| P2 agent-api | `T-VIS1~5`、`T-CAP1~3`、`T-CREATE1~7`、`T-INSTALL1~3`、`T-SESSION1~4`、`T-MIG040-*` | `visibleFilter` + catalog + service 接线 | 把「可见 ∪ 已安装」合并抽成纯函数；把 harness 解析抽成 `resolveHarnessWorkloads` |
| P3 controller-api | `T-CAPI1~2`：自定义 key 写入/透传 | 模型 match 正则 | 与 agent-api 模型注释对齐 |
| P4 cloud-controller | `T-CC1~8`：specs 一致性、env、register emit、dispatcher 补装 `$addToSet`（`harnessKey ?? harnessType`）与回调触发、refresh、worker_unsupported、旧载荷兼容 | 路由校验 + gateway 事件 + dispatcher 回调 | 把 specs 装配/校验抽成纯模块，路由只做 IO；dispatcher 只触发不组装 |
| P5 agent-gear | `T-WORKER1~8`：env 解析、事件替换、ack、探测超时、spawn 回退、prepare 过滤 | registry + detector + socket 监听 | 探测器依赖注入 registry，测试不真起进程 |
| P6/P7 前端 | `T-WL-FORM*`、`T-HC-PAGE*`、`T-NCH-*`、`T-WL-SECTION*`、`T-WEB-LABEL*` | 表单/列表/动态页 | 抽出纯函数（key 校验、args 拼接、label 解析） |
| P8 QA | API spec 用例、L2 溢出、L4 黄金路径 | 测试夹具/helpers | 复用既有 fake controller / fake worker |

**循环纪律**：一次只写一个行为断言；先跑红再写最小实现；全绿后才重构；每个阶段结束跑本包 `pnpm test` + `tsc -b`；禁止在 RED 状态重构。

### 4.2 DDD 落点与领域模型同步

| 限界上下文 | 聚合/实体 | 本次落点 | 领域模型文档 |
|---|---|---|---|
| 40-云资源与Harness | `CloudWorkload`（含 Harness 注册与可见性）、`CloudContainer`、`CloudHost` | 新增 `harnessKey/displayName/acpCommand/acpArgs/probeCommand/visibility/visibleTenantIds`；`CloudHost.harnessKeys`；`CloudContainer.harnessTypes` 语义改为 harnessKey 集合 | [`40-云资源与Harness/00-上下文概览.md`](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)（提案已同步，实施期核对） |
| 50-会话与交互 | `Session` | `acpServerType` 语义即 harnessKey，去枚举、加格式约束（agent-api 与 controller-api 两份模型） | [`50-会话与交互/00-上下文概览.md`](../../knowledges/domain/50-会话与交互/00-上下文概览.md) |
| 通用语言/上下文地图 | Harness / Harness Key / 工作负载可见性 | 术语与跨上下文下发链路已在提案同步 | [`01-通用语言-术语表.md`](../../knowledges/domain/01-通用语言-术语表.md)、[`02-上下文地图.md`](../../knowledges/domain/02-上下文地图.md) |

**DDD 约束**：

- `cloudworkloads` 仍是 admin-api 唯一写方，agent-api/cloud-controller 只读镜像；不得新增第二写入口。
- 可见性判定只有一个领域服务 `workload-visibility`，所有入口复用，禁止在 resolver/route 手写 `$or`。
- `harness:specs` 是运行期控制事件，不进入领域事件/计费/通知链。
- 实施中发现代码与领域模型不一致（以代码为准）时，在同一 PR 回写 `docs/knowledges/domain`，并在 PR 描述列出。

## 5. 测试矩阵

> 详细用例与断言见独立 [[20261212-feat-harness-workload-visibility-api-spec.md]]；本节给层次与判定面。

| 层次 | 用例组 | 必测判定面 |
|---|---|---|
| 契约静态 | `T-CONTRACT-*` | `graphql:check` + codegen；新旧字段并存；`AcpServerType` 放宽后旧 session/history/import/handoff 操作 codegen 与运行时通过；`harnessTypes`/`harnessKeys` 互斥注释存在 |
| admin-api 单元 | `T-ADMIN-WL-*`、`T-ADMIN-HC-*`、`T-MIG026-*` | key 格式/保留字/唯一、acpCommand 必填、args/probe 越界、public 清空、租户仅存在性/上限 200、内置可编辑白名单、删除自定义清理配置行、压缩指令联动、迁移幂等 |
| agent-api 单元 | `T-VIS-*`、`T-CAP-*`、`T-CREATE-*`、`T-INSTALL-*`、`T-SESSION-*`、`T-MIG040-*` | public/hidden+命中/hidden+空名单/存量缺省；无租户返回空；创建计划 harness 前置/依赖不校验可见性/≤5/≤10；安装拒绝；MCP 同口径；已安装保留展示；`harnessTypes` 只投影内置；会话格式+可用性双校验；迁移回填 |
| cloud-controller 集成 | `T-CC-*` | specs 与 types 集合一致、command 非空、key 格式；env 引导快照；register 后 emit + ack；dispatcher 补装 `$addToSet`（`harnessKey ?? harnessType`）后回调 emit；refresh 无匹配返回 `delivered:0`；旧载荷无 specs 兼容；版本不足 `worker_unsupported`；探测 5s 不影响其他项 |
| agent-gear 单测 | `T-WORKER-*` | env 解析失败降级、事件全量替换、ack、原子性、动态 spawn、无 probe 检测 command、5s 超时、`resolvePrepareTypes` 只内置、非法 JSON 降级 |
| 前端 unit | `T-WL-FORM-*`、`T-HC-PAGE-*`、`T-NCH-*`、`T-WEB-LABEL-*` | 类型切换/只读、可见性表单与租户选择、key 校验、动态配置页、Harness 选项显示名/来源、错误映射 |
| 前端 L2 browser | `T-WL-FORM-B*`、`T-HC-PAGE-B*`、`T-NCH-B*`、`T-WL-SECTION-B*` | 真实 Chromium + Tailwind：表单/列表无横向溢出、窄视口、隐藏/展开交互、已安装项展示 |
| L4 E2E | `E2E-HWV1~2` | 自定义 Harness 后台创建 → 租户创建云电脑 → 会话正常对话；隐藏后不可见租户创建被拒、存量继续可用；运行期补装后立即可建会话 |
| 回归 | 既有套件 | `admin-cloud-workload`、`harness-config`、`cloud-host`、`cloud-host-workload`、`session`、`cloud-controller internal-api`、`agent-gear` 全绿；无 `console` 门禁失败 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型变更摘要（权威见提案 §4.1）

| 集合 | 变更 | 兼容策略 |
|---|---|---|
| `cloudworkloads` | 新增 `harnessKey`（partial unique）、`displayName`、`acpCommand`、`acpArgs`、`probeCommand`、`visibility`（default public）、`visibleTenantIds`；索引 `uniq_cloud_workload_harness_key`、`cloud_workload_visibility` | 追加式；`harnessType` 保留 deprecated；存量按 public |
| `harnessconfigs` | 主键 `harnessKey`；唯一索引 `uniq_harness_config_key`；旧 `uniq_harness_config_type` 删除；保留 `harnessType` 冗余（内置三值，双写） | 迁移写小写 key；旧索引删除可重入；回滚仍可读 `harnessType` |
| `cloudhosts` | 新增 `harnessKeys: [String]`；`harnessTypes` 去 enum（deprecated） | 迁移由 `harnessTypes` 反推；新写入同时写 `harnessKeys` + 内置 `harnessTypes` 投影（D6） |
| `sessions` | `acpServerType` 去 enum，改 `match: /^[a-z][a-z0-9_-]{0,31}$/`（agent-api + controller-api 两份模型） | 存量值合法；无需数据迁移 |
| `cloudcontainers` | `harnessTypes` 语义为 harnessKey 集合；不持久化 specs | 无结构变更；历史值兼容 |

### 6.2 迁移清单与执行顺序

```mermaid
flowchart LR
    A["admin-api 启动<br/>migration 026-cloud-workload-harness-registry"] --> B["cloud-controller 发布<br/>无迁移"]
    B --> C["agent-api 启动<br/>migration 042-cloud-host-harness-keys-backfill"]
    C --> D["agent-gear 2.30.0 镜像"]
    D --> E["admin-web / agent-web"]
```

| 顺序 | 迁移 | 所在服务 | 内容 | 幂等/回滚 |
|---|---|---|---|---|
| 1 | `026-cloud-workload-harness-registry` | admin-api | ① 为内置 3 行（`presetKey=harness-opencode` / `harness-kimi-code` / `harness-deepseek-harness`）`$set` 补齐 `harnessKey`/`displayName`/`acpCommand`/`acpArgs`/`probeCommand`，`$setOnInsert` 语义保证不覆盖运营已改的脚本/显示名；② 存量行 `visibility` 缺失 → `public`，`visibleTenantIds` 缺失 → `[]`；③ 创建 `uniq_cloud_workload_harness_key`（partial `{harnessKey:{$type:'string'}}`）与 `cloud_workload_visibility`；④ `harnessconfigs`：删除旧 `uniq_harness_config_type`，为每行写 `harnessKey`（大写 value 映射小写；内置映射表单一来源），保留/回填 `harnessType` 冗余，创建 `uniq_harness_config_key`；⑤ 结构化日志 `component: 'migration/026-cloud-workload-harness-registry'` 记录 updated/modified/matched 计数。 | 可重入；追加式；失败仅记录，下次启动重试（runner 口径） |
| 2 | `042-cloud-host-harness-keys-backfill` | agent-api | 对 `cloudhosts`：`harnessKeys` 缺失/空且 `harnessTypes` 非空时，按内置映射（`OPENCODE→opencode`、`KIMI_CODE→kimi_code`、`DEEPSEEK_HARNESS→deepseek_harness`）写入去重 key；已有非空 `harnessKeys` 不覆盖；`deletedAt` 行同样处理；结构化日志 `component: 'migration/042-cloud-host-harness-keys-backfill'`。 | 可重入；不改 `harnessTypes`，旧读取方仍可用 |
| — | 无迁移 | cloud-controller / controller-api | 仅模型/校验放宽；`sessions` 存量值已符合 key 正则；`cloudcontainers.harnessTypes` 已是小写 slug。 | — |

**执行注意**：

- admin-api 026 必须先于 agent-api 读取 `harnessKey`；滚动窗口内 agent-api 对缺失 `harnessKey` 的行回退 `harnessType` 读取（提案 §5.2.1 兼容投影），026 完成后自然收敛。
- `harnessconfigs` 双写冗余列是为回滚可读（D5）；新代码只以 `harnessKey` 为语义主键，`harnessType` 不参与查询条件。
- 迁移不得修改 `cloudworkloadlogs`/`installedWorkloads`/`workflow*` 文档；只做追加字段与索引。

## 7. 上线单

### 7.1 发布步骤

| # | 步骤 | 操作 | 验证 |
|---|---|---|---|
| 1 | 合并 PR | 主 PR #788 追加本计划、API spec 与后续实现提交；评审通过后合入 `main` | PR checks 全绿；领域模型文档在 diff 中 |
| 2 | admin-api | 发布新镜像（含迁移 026）；观察启动日志 `migration completed` | `cloudworkloads` 内置 3 行有 `harnessKey`；存量 `visibility=public`；`harnessconfigs` 新索引存在 |
| 3 | cloud-controller | 发布新镜像（无迁移） | `/internal/containers` 接受 `harnessSpecs`；旧 agent-api 请求（无 specs）仍 200 |
| 4 | agent-api | 发布新镜像（含迁移 042） | `cloudhosts.harnessKeys` 回填；`cloudHostCapabilities.harnessOptions` 返回可见 Harness |
| 5 | agent-gear / worker | 构建并发布 `2.30.0` 镜像；更新默认 worker 镜像与文档 | 新容器 register 后收到 `harness:specs` 并 ack；含自定义 Harness 的云电脑要求 2.30.0；旧 worker 仅内置 Harness 可用 |
| 6 | admin-web | 发布前端 | 工作负载表单/列表、Harness 配置页动态；`graphql:check` + build 通过 |
| 7 | agent-web | 发布前端 | 创建云电脑 Harness 多选显示名称/来源；设置-工作负载展示；`graphql:check` + build 通过 |
| 8 | 验证 | 按 §9 checklist + API spec + 1 条 E2E | 全绿后关闭 Issue #786 |

### 7.2 回滚方案

| 层级 | 回滚动作 | 数据影响 | 注意 |
|---|---|---|---|
| 前端 | admin-web / agent-web 回退上一版本 | 无 | 新字段为追加；旧前端不发送新字段 |
| agent-gear | worker 镜像回退 2.17.1/2.20.x | 自定义 Harness 不可用（内置不受影响） | 旧 worker 忽略 `harness:specs`；新容器仍带引导 env 但旧代码忽略 |
| agent-api | 回退上一版本 + 反向迁移 042（可选：`$unset harnessKeys` 或保留） | 保留 `harnessKeys` 无副作用 | 旧 agent-api 读 `harnessTypes`；因 D6 双写内置投影，存量内置 Harness 仍可识别；自定义 Harness 在回滚期不可用 |
| cloud-controller | 回退上一版本 | 无 | 新 agent-api 若继续发送 `harnessSpecs`，旧 CC 忽略未知字段（需确认解析为白名单式；如不兼容，先回退 agent-api） |
| admin-api | 回退上一版本 | 追加字段保留；旧代码忽略 | `harnessconfigs` 因 D5 保留 `harnessType` 冗余列，旧代码可读内置 3 行；自定义行回退默认 `/compact` |
| 数据 | 无需删列/删索引 | 无破坏性 | 禁止在回滚脚本中删除 `harnessKey/harnessKeys/visibility` |

**回滚演练**：预发环境按「agent-web → admin-web → agent-gear → agent-api → cloud-controller → admin-api」逆序演练一次，确认内置 Harness 创建/会话不受影响。

### 7.3 监控与告警

| 事件/日志 | 级别 | 字段 | 告警建议 |
|---|---|---|---|
| 工作负载创建/更新/删除 | `info` | `component:'harness-registry'`, `harnessKey`, `workloadId`, `visibility` | 无（审计） |
| 可见性拒绝 | `warn` | `component:'workload-visibility'`, `entryPoint`, `reason`(`not_visible`/`not_found`/`invalid_key`/`reserved_key`), `tenantId` | 5 分钟同 entryPoint 拒绝 > 20 次告警（疑似越权/配置错误） |
| 规格装配失败 | `warn` | `component:'harness-specs'`, `containerId`, `harnessKey`, `reason` | 连续 3 次告警 |
| `harness:specs` ack 超时/失败 | `warn` | `containerId`, `requestId`, `durationMs`, `reason` | 单容器连续 2 次告警；全局 5 分钟 > 10 次告警 |
| `worker_unsupported` | `info` | `containerId`, `version`, `minVersion` | 仅观测，不告警 |
| 探测超时 | `warn` | `component:'acp-detector'`, `key`, `probeDurationMs`, `probeTimeout:true`（不打印命令原文） | 同 key 连续 3 次告警 |
| 迁移失败 | `error` | `component:'migration/026...'`/`040...`, `err` | 立即告警并阻断发布 |

### 7.4 环境变量清单

| 变量 | 归属 | 变更 | 说明 |
|---|---|---|---|
| `AGENT_API_URL` | admin-api | 复用 | 刷新端点基地址；缺失时 best-effort warn（本地开发） |
| `INTERNAL_API_TOKEN` | admin-api / agent-api / cloud-controller | 复用 | 内部刷新端点鉴权；必须同值 |
| `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` | agent-api | 复用 | 转发 `harness-specs/refresh` |
| `ZAG_HARNESS_TYPES` | worker 容器 | 复用 | 小写 harnessKey 列表；仍由 cloud-controller 注入 |
| `ZAG_HARNESS_SPECS` | worker 容器 | **新增内部注入** | JSON 引导快照；不进入服务端 env 配置；权威由 `harness:specs` 收敛 |
| `HARNESS_ENABLED` | agent-api | 复用 | 关闭时 `enabled=false` 且 `harnessOptions=[]` |
| `MIN_HARNESS_SPECS_WORKER_VERSION` | 代码常量 | **新增常量** | `2.30.0`（D9），非环境变量；用于事件门禁与自定义 Harness 最低版本 |
| 其它 | — | 无新增 | 无 K8s/Aspire/数据库连接串变更 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实（F1~F23）

| ID | 事实（实现必须以此为准） | 位置 |
|---|---|---|
| F1 | 现网 `cloudworkloads` 只有 `harnessType`（3 值 + null），无 `visibility/visibleTenantIds`；`harnessType` 有 Mongoose enum | `servers/admin-api/src/models/cloud-workload.ts` |
| F2 | 现网 admin 契约 `CloudWorkload` 只有 `harnessType: String`，Create/Update 无类型/Harness/可见性字段 | `contracts/admin-cloud-workload.graphql` |
| F3 | `CloudWorkloadService.create/update` 只校验 name/scripts/params/deps；`mapWorkload` 输出 `harnessType` | `servers/admin-api/src/services/cloud-workload.ts` |
| F4 | `harnessconfigs` 主键为大写 `harnessType`，列表固定 3 项，唯一索引 `uniq_harness_config_type`（迁移 023） | `contracts/admin-harness.graphql`、`servers/admin-api/src/{models,services}/harness-config.ts`、`migrations/023-harness-configs.ts` |
| F5 | `CloudWorkloadReader.findHarnessPreset` 经 `HarnessType → presetKey → harnessType slug` 两跳解析 | `servers/agent-api/src/services/cloud-workload-reader.ts` |
| F6 | `CloudWorkloadCatalog.listAll/listStandard/findById` 无租户参数、无可见性过滤 | `servers/agent-api/src/services/cloud-workload-catalog.ts` |
| F7 | `CloudHostWorkloadService.list` 全量目录；`listCatalog` 无租户参数；安装只校验 workloadKind | `servers/agent-api/src/services/cloud-host-workload-service.ts` |
| F8 | `cloudhosts.harnessTypes` 为 uppercase enum；无 `harnessKeys`；`mapCloudHost` 原样返回 | `servers/agent-api/src/models/cloud-host.ts`、`services/cloud-host-service.ts` |
| F9 | 创建校验 `parseHarnessTypes` 白名单 uppercase；默认会话用 `harnessTypes[0] + HARNESS_ACP_TYPES`；Kimi 闸门按 `HARNESS_TYPE_FOR_ACP_SERVER` | `services/cloud-host-service.ts`、`services/harness-login-service.ts` |
| F10 | `sessions.acpServerType` 在两份模型（agent-api、controller-api）均有 8 值 enum；`contracts/agent-session.graphql` 有 9 处 `AcpServerType`；controller-api `acp:check` 无白名单 | `servers/{agent-api,controller-api}/src/models/session.ts`、`contracts/agent-session.graphql`、`controller-api/src/services/acp-capability-detector.ts` |
| F11 | 会话创建用本地字面量映射把 uppercase 转 ACP slug，并只对已知类型过滤 | `servers/agent-api/src/services/session.ts` |
| F12 | `session-handoff` 有同样的字面量映射与容器 `harnessTypes` 校验 | `servers/agent-api/src/services/session-handoff.ts` |
| F13 | cloud-controller `SUPPORTED_HARNESS_TYPES` 硬白名单；`parseHarnessRequest` 对自定义 key 返回 400 `INVALID_HARNESS` | `servers/cloud-controller/src/models/cloud-container.ts`、`routes/internal-api.ts` |
| F14 | 容器 env 只注入 `ZAG_HARNESS_TYPES`，无 `ZAG_HARNESS_SPECS`；`workload:run.env` 不进入 agent-gear 主进程 | `servers/cloud-controller/src/services/container-service.ts`、`packages/agent-controller/src/workload-executor.ts` |
| F15 | `harness:models` 已有 requestId/ack/版本短路范式，`harness:specs` 可同构复用 | `servers/cloud-controller/src/services/socketio-gateway.ts` |
| F16 | `MIN_HARNESS_WORKER_VERSION=2.17.1`、`MIN_HARNESS_MODELS_WORKER_VERSION=2.20.0`；`harnessMinVersion` 只按内置 key 查表 | `servers/cloud-controller/src/services/worker-version.ts` |
| F17 | agent-gear 探测与 spawn 全硬编码 `switch`；env 仅处理 prepare 类型；无动态注册表 | `packages/agent-controller/src/acp/detector.ts`、`harness/env.ts` |
| F18 | MCP `workload_list` / `workload_install` 直接复用 `cloudHostWorkloadService.list/createInstallOperation` | `servers/agent-api/src/services/cloud-host-tools.ts` |
| F19 | admin-web 工作负载表单只有基础字段；列表类型列已存在但无可见性；Harness 配置页固定 3 行 uppercase | `apps/admin-web/src/components/cloud-workloads/*`、`pages/HarnessConfigsPage.tsx` |
| F20 | agent-web 创建弹窗使用 `capabilities.supportedHarnesses` + 本地 uppercase 标签；设置-工作负载查询无 `displayName/harnessKey`；`types.ts` 中 session `acpServerType` 已是 `string` | `apps/agent-web/src/components/cloud-host/*`、`graphql/{queries,types}.ts`、`lib/harness-labels.ts` |
| F21 | `cloudHostWorkloads` 与 `cloudHostWorkloadCatalog` 的 resolver 都在 `cloud-host.ts`，**不存在** `graphql/resolvers/cloud-host-workload.ts` | `servers/agent-api/src/graphql/resolvers/cloud-host.ts:142/154` |
| F22 | 运行期补装是异步的：HTTP 路由立即返回 batchId，`cloudcontainers.harnessTypes` 的 `$addToSet` 发生在 `workload-dispatcher.appendInstalledWorkload` 收到 `workload:result` success 时；当前只读 `workload.harnessType` | `servers/cloud-controller/src/services/workload-dispatcher.ts:757-775` |
| F23 | `packages/agent-controller/package.json` 当前版本为 **2.29.0**；新版本只能上调，不能降级 | `packages/agent-controller/package.json` |

### 8.2 计划期裁决（D1~D21）

| ID | 裁决 | 理由 |
|---|---|---|
| D1 | `harnessKey` 为唯一 canonical；`cloudworkloads.harnessType` 与契约字段保留 **deprecated**，新写入不依赖它；内置投影只读 | 兼容旧客户端/旧代码与回滚；避免大爆炸删除 |
| D2 | 内置 3 行回填值：`opencode` → `acpCommand='opencode'`, `acpArgs=['acp']`, `probeCommand='opencode -v'`；`kimi_code` → `kimi`, `['acp']`, `kimi --version`；`deepseek_harness` → `dsh`, `['--profile','acp']`, `dsh --version` | 与 agent-gear 现网 `AcpDetector`/`getSpawnerConfig` 逐字一致，保证零回归 |
| D3 | 保留字集合 = 内置 3 + 检测器已占用 `github_copilot`/`claude_code`/`gemini_cli`/`codex`/`mimo_code`；大小写不敏感 | 防止自定义 key 抢占内置探测/spawn 分支 |
| D4 | 迁移编号：admin-api `026-cloud-workload-harness-registry`，agent-api `042-cloud-host-harness-keys-backfill` | 合并 main 后 agent-api 已占用 040/041；本特性使用 042（admin-api 026），一个迁移承载本特性所有 DB 变更，降低执行顺序复杂度 |
| D5 | `harnessconfigs` 迁移保留 `harnessType` 冗余列并双写内置三值 | 回滚旧 admin-api 仍能读内置配置；新代码只按 `harnessKey` 查询 |
| D6 | `cloudhosts` 新写入同时写 `harnessKeys`（全量）与 `harnessTypes`（仅内置大写投影） | 回滚旧 agent-api 仍能识别内置 Harness；GraphQL deprecated 字段也天然可投影；与提案「不再写入」相比更保守，作为计划期裁决记录 |
| D7 | `sessions` 两份模型（agent-api + controller-api）同版本去 enum | 技术方案只列 agent-api；controller-api 也写同一集合，漏改会让自定义 key 会话写入失败（F10） |
| D8 | `harness:specs` 为权威；`ZAG_HARNESS_SPECS` 仅引导；不落库 | 解决 worker 自升级/重启丢规格与运行期补装断链（PR #788 P0-2） |
| D9 | 新增 `MIN_HARNESS_SPECS_WORKER_VERSION='2.30.0'`（高于现网包版本 2.29.0，F23）；`packages/agent-controller/package.json` 目标版本同为 `2.30.0`，**禁止降级**；内置 Harness 保持 2.17.1 注册基线，自定义 key 的最低版本取该常量（含自定义 Harness 的云电脑注册基线随之上调到 2.30.0，仅内置的云电脑仍为 2.17.1）；`supportsHarnessSpecPush` 仅用于事件短路 | 修正 PR #788 返工 P0：避免 package.json 降级；避免把 2.21.0~2.29.0 旧 worker 误判为支持而白等 10s ack |
| D10 | `harness:specs` payload/ack 增加 `requestId`（与 `harness:models` 同构），同时保留 `applied/count` | 并发收敛与 ack 关联需要；提案 payload 未写 requestId，属实现层细化 |
| D11 | **可见租户仅校验存在性，不校验停用状态**；`visibility=PUBLIC` 保存时强制清空名单；上限 200 | 落实 PR #788 LGTM nit：提案 §3.2 残留「已停用」文案作废，以 §6.2 与 PRD 为准，避免历史名单阻塞常规保存；不回改已批准提案，本裁决为实现唯一口径 |
| D12 | `supportedHarnesses` 返回小写 key 并标 deprecated；新前端只读 `harnessOptions`；`source` 由 `isPreset`/内置 key 计算 | 纯目录语义，不混容器态（PR #788 P1-4） |
| D13 | `SUPPORTED_HARNESS_TYPES` 删除而非保留空导出；cloud-controller 校验改为格式 + specs 一致性 + 镜像存在性（镜像缺失降级格式） | 避免静态白名单残留导致自定义 key 被拒（PR #788 P0-3） |
| D14 | 刷新链路：admin-api → agent-api `/internal/harness-registry/refresh` → cloud-controller `/internal/harness-specs/refresh`；全部 best-effort，5s/10s 超时仅告警 | 定义变更对在线容器收敛，不要求重启；失败由 register/补装自然收敛 |
| D15 | 单条 `probeCommand` 超时 5000ms，全部探测并行；超时 `available:false` + `harness_probe_timeout` | 防错误配置拖垮整机 `acp:check`（PR #788 P2-7） |
| D16 | 可见租户选择器复用容器规格交互；组件提升到共享目录并保留旧路径 re-export；上限常量提升为 `MAX_VISIBLE_TENANTS` | 避免复制交互与两套上限；不破坏既有规格页测试 |
| D17 | 内置 Harness 可编辑白名单：允许 `name/displayName/initScript/postScript/paramSchema/dependsOnWorkloadIds/visibility/visibleTenantIds/compactCommand`；禁止 `workloadKind/harnessKey/acpCommand/acpArgs/probeCommand` 与删除 | 保护内置登录闸门/模型注入依赖的 key 与命令稳定（PR #788 P1-6） |
| D18 | `cloudHostWorkloadCatalog` 入口补租户上下文；`listCatalog(tenantId)` 无租户返回空集合；MCP 不单独实现过滤 | 修复 PR #788 P1-5；与 CloudHostSpec 同构 |
| D19 | 内置 Harness 隐藏后：`cloudHostCapabilities` 不返回；已安装存量云电脑仍可发起会话（会话层不叠加可见性） | PRD 存量保护；与提案 §5.2.5 一致 |
| D20 | 自定义 Harness 删除：先删 `harnessconfigs` 行（幂等）再删 `cloudworkloads` 行；删除后刷新 best-effort | 避免配置悬挂；任务顺序可重入（提案 §3.3） |
| D21 | 运行期补装触发点落在 `workload-dispatcher.appendInstalledWorkload`：`$addToSet` 成功且 `trigger==='runtime'` 后，由注入回调触发 `requestHarnessSpecs`（fire-and-forget），**不在 HTTP 路由层**触发；key 取 `harnessKey ?? harnessType` | 修正 PR #788 返工 P1：HTTP 返回时脚本未执行、容器 `harnessTypes` 尚未追加；补齐 dispatcher 才能让自定义 Harness 补装后真正可会话（F22） |

## 9. 验收 checklist

### 9.1 契约与数据

- [ ] `contracts/` 5 份文件变更评审通过；`graphql:check` + 两端 codegen + `tsc -b` 通过。
- [ ] `CloudWorkload` 新旧字段并存；`CreateCloudHostInput.harnessKeys` 与 `harnessTypes` 互斥由服务端拒绝。
- [ ] `agent-session.graphql` 9 处 `String` 生效；旧 session/history/import/handoff 操作 codegen 与运行时通过。
- [ ] 迁移 026/040 在空库与存量库均可重入执行；内置 3 行、存量 public、`harnessconfigs` key、`cloudhosts.harnessKeys` 回填正确。
- [ ] 领域模型文档已同步（提案已做；实施期核对无漂移）。

### 9.2 管理后台

- [ ] 新建工作负载可选标准/Harness；Harness key 格式/保留字/重复被拒；未填 ACP 命令不能保存。
- [ ] 编辑时类型与 key 只读；内置 Harness 可改显示名/脚本/参数/依赖/可见性/压缩指令，不能改 key/命令、不能删除。
- [ ] 可见性公开/隐藏 + 可见租户选择器；公开保存清空名单；不存在租户被拒；空名单可保存。
- [ ] 列表可读出类型与可见性（N 个租户）；Harness 配置页动态展示内置 + 自定义，可按 key 保存压缩指令，删除后消失。

### 9.3 前台与运行期

- [ ] 可见租户在云电脑创建页看到自定义 Harness（显示名/来源）；不可见租户看不到，构造请求被服务端拒绝且不产生资源。
- [ ] `cloudHostWorkloads` 返回可见目录 ∪ 已安装；隐藏后已安装项仍展示 `installed=true`，不可新装。
- [ ] 设置-工作负载与 MCP `workload_list/workload_install` 与 GraphQL 同口径；不可见统一 `Workload not found`。
- [ ] 自定义 Harness 创建云电脑后，agent-gear 按配置命令拉起并完成一轮 ACP 对话；容器重启后仍可用（register 重新收敛）。
- [ ] 运行期补装 Harness 后无需重启即可新建会话；`harness:specs` ack ≤10s，探测单条 ≤5s 不阻塞其他项。
- [ ] 内置 `kimi_code` 登录闸门/模型注入不受影响；自定义 Harness 不触发内置专属逻辑。
- [ ] 隐藏/删除自定义 Harness 后，存量云电脑会话、工作流配置、工作群组、执行日志正常可读。

### 9.4 质量门禁

- [ ] admin-api / agent-api / controller-api / cloud-controller / agent-controller 各自 `pnpm test` + `tsc` + lint 全绿。
- [ ] `no-console` 守卫全绿；新增日志结构化字段符合 `contracts/observability.md`。
- [ ] API spec 用例（见独立文档）全绿；L2 无横向溢出；L4 黄金路径串行通过。
- [ ] 回滚演练按 §7.2 完成，内置 Harness 零回归。

## 10. 相关文档

- 技术方案：[[../proposals/20261212-feat-harness-workload-visibility.md]]
- 产品方案：[[../../product/draft/20261212-harness-workload-visibility.md]]
- API 集成测试 spec：[[20261212-feat-harness-workload-visibility-api-spec.md]]
- 契约：`contracts/admin-cloud-workload.graphql`、`contracts/admin-harness.graphql`、`contracts/cloud-host.graphql`、`contracts/agent-session.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/agent-session-websocket.md`
- 领域模型：[`40-云资源与Harness`](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[`50-会话与交互`](../../knowledges/domain/50-会话与交互/00-上下文概览.md)、[`01-通用语言-术语表`](../../knowledges/domain/01-通用语言-术语表.md)、[`02-上下文地图`](../../knowledges/domain/02-上下文地图.md)
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[AGENTS.md]]
- 来源 Issue：[Deliay/z-agent-gear#786](https://github.com/Deliay/z-agent-gear/issues/786)
- 主 PR：[Deliay/z-agent-gear#788](https://github.com/Deliay/z-agent-gear/pull/788)
