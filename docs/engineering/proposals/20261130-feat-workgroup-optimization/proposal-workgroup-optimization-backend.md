---
description: Workgroup 优化（#648）后端实现方案——agent-api 成员配置快照与 worktree 清理编排、编排检索能力面、数据模型与迁移 033、TDD 与 DDD 落点、可运行 API Suite
type: Permanent
---

# Workgroup 优化 - 技术提案（backend：后端实现方案）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（成员 `agentConfig` 快照、`worktreeCleanupState` 清理状态机、`harness_list`/`harness_options` 编排能力面、错误码 HARNESS_*/WORKTREE_PATH_INVALID；实现落地后以代码为准回写修正）

> 契约输入：[[proposal-workgroup-optimization-contract.md]]（本文档不重复定义契约，只定义实现）。
> 集成测试 spec：[[spec-workgroup-optimization-api.md]]（可运行 API Suite，本方案 §8 引用）。

## 1. 概述

### 1.1 背景

后端改动**集中在 agent-api**（`servers/agent-api`）：工作组四集合的成员快照扩展、worktree 清理编排、
编排检索能力适配、GraphQL 与 MCP 工具面扩展。其余四个后端面（admin-api / controller-api /
cloud-controller / agent-controller）**零改动**（复用既有控制器能力面命令，见 §6 裁决 D-B1）。

### 1.2 目标

1. `role_create` 支持成员级 harness/模式/模型快照（三项全有或全无、可用性硬校验、不落半成品成员）。
2. `harness_list` / `harness_options` 编排检索：复用既有能力探测链路，探测失败明确可重试（不返回空列表）。
3. Worktree 登记与强制销毁：`worktreeCleanupState` 状态机（NONE/PENDING/FAILED/REMOVED）、先停后删、
   路径守卫、幂等、失败不阻塞归档/删除。
4. `workgroups(archived)` 过滤与既有查询零回归；存量零强制迁移（自动补全登记）。
5. 全程 TDD（红-绿-重构），DDD 落点清晰（聚合根、状态机、领域服务单一读写口）。

### 1.3 范围

| 服务 | 本期改动 |
|---|---|
| agent-api | ✅ 主体（模型 / 服务 / GraphQL / 平台 MCP / 迁移 033） |
| admin-api | ❌ 零改动（无后台配置面；harnessconfigs 等只读镜像不涉及） |
| controller-api | ❌ 零改动（`acp:check` / `acp:probe-options` / `git:worktree:remove` / `fs:remove-dir` 白名单命令已存在） |
| cloud-controller | ❌ 零改动（不涉及 K8s / 工作负载） |
| agent-controller（agent-gear） | ❌ 零改动（`WorktreeHandler.remove(force)` 与 fs:remove-dir 已存在） |

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph agent-api
        GQL[graphql/resolvers/workgroup<br/>薄 resolver + wrap 白名单]
        SVC[services/workgroup/service.ts<br/>WorkgroupService 唯一读写口]
        HC[services/workgroup/harness-capability.ts<br/>编排检索适配 + 快照校验纯函数]
        WC[services/workgroup/worktree-cleanup.ts<br/>worktree 清理编排 + 路径守卫]
        PS[services/workgroup/platform-servers.ts<br/>MCP 工具定义]
        OT[orchestrator-tools.ts<br/>harness_list/harness_options/role_create]
        PR[workgroup-prompts.ts<br/>协作约定提示词]
        M[(workgroupmembers<br/>agentConfig + worktree 快照)]
    end
    subgraph 既有能力面（零改动）
        CAP[workflow/capability.ts<br/>getAvailableServerTypes]
        OPT[session.ts<br/>getAcpServerOptions]
        SES[sessionService.create/close]
        WTS[worktree-utils.ts<br/>worktreeScopePrefix]
        CMD["session:command 通道<br/>git:worktree:remove / fs:remove-dir"]
    end
    GQL --> SVC
    SVC --> HC
    SVC --> WC
    OT --> HC
    OT --> SVC
    SVC --> M
    HC --> CAP
    HC --> OPT
    WC --> WTS
    WC --> CMD
    WC --> SES
    SVC --> SES
    PR --> SVC
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 运行时 | Node.js 24 + TypeScript strict（ESM） | backend-rules 口径 |
| 服务 | Express v5 + GraphQL-Yoga | resolver 薄层，业务进 services |
| ODM | Mongoose | 存量集合扩展字段（子文档/可空），零新集合 |
| 缓存/通道 | Redis | 复用 `acp:capability:*` / `acp:options:*` / `git:worktree:*:<requestId>` 结果键 |
| 测试 | Vitest（单测）+ tests/api（集成）+ tests/e2e（Playwright） | TDD 红-绿-重构 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `services/workgroup/harness-capability.ts`（新增） | 编排检索适配 + 成员快照校验（纯函数） | 包装 `getAvailableServerTypes` / `getAcpServerOptions`；`probedAt` 判定探测成败；`validateMemberAgentConfig` 纯函数（三项全有/全无 + 清单命中，清单为空跳过） |
| `services/workgroup/worktree-cleanup.ts`（新增） | worktree 登记回写、列表装配、单个/批量强制销毁编排 | 状态机 CAS；`worktreeScopePrefix` 路径守卫；`git:worktree:remove{force:true}` → `fs:remove-dir` 回退；并发 ≤2 逐项独立 |
| `services/workgroup/service.ts`（扩展） | `createMember` 快照落库、`startMemberSession` 快照优先回退组配置、`archiveGroup`/`delete` 接 `destroyWorktrees`、`listWorktrees` | 保持唯一读写口；WorkgroupError 代码族扩展 |
| `services/workgroup/orchestrator-tools.ts` + `platform-servers.ts`（扩展） | `harness_list` / `harness_options` 工具、`role_create` 三参 | 工具定义与契约 §3.2 双写；错误 `{code,message,...}` isError |
| `graphql/schemas|resolvers/workgroup.ts`（扩展） | `workgroups(archived)`、`workgroupWorktrees`、`destroyWorkgroupWorktree(s)`、`archive/delete` 扩参、`WorkgroupMember.agentConfig` | 手写 schema 与契约双写（T-WGSCHEMA1）；类型级字段归一（Mongoose 空对象物化 → null） |
| `services/workgroup/workgroup-prompts.ts`（扩展） | 协作约定（及时提交/推送、归档强制销毁警示、目标完成提醒） | 提示词单一来源 |
| `src/migrations/033-workgroup-worktree-backfill.ts`（新增） | 存量成员 worktree 快照补登记 + 字段缺省归一 | 幂等、只新增不破坏 |

## 3. API 设计

契约面（GraphQL / MCP 工具签名、错误白名单）已冻结于 [[proposal-workgroup-optimization-contract.md]] §3，本节不重复。
实现侧接口（服务层方法签名）：

### 3.1 服务层接口（`WorkgroupService` / 新模块）

```ts
// services/workgroup/harness-capability.ts
export interface HarnessSummary { id: string; label: string }
export interface HarnessOptions {
  harness: string;
  modes: Array<{ id: string; name: string; description?: string }>;
  models: Array<{ id: string; name: string; provider?: string }>;
  defaultModeId: string | null;
  defaultModelId: string | null;
}
export async function listAvailableHarnesses(userId: string, controllerId: string): Promise<HarnessSummary[]>;
export async function getHarnessOptions(userId: string, controllerId: string, harness: string): Promise<HarnessOptions>;
// 纯函数：三项全有或全无 + 清单命中（清单为空跳过 mode/model 校验）
export function validateMemberAgentConfig(
  input: { acpServerType?: unknown; modeId?: unknown; modelId?: unknown },
  available: { harnesses: string[]; modes: string[]; models: string[]; optionsProbed: boolean },
): { acpServerType: string; modeId?: string; modelId?: string };

// services/workgroup/worktree-cleanup.ts
export async function listWorkgroupWorktrees(userId: string, workgroupId: string): Promise<WorkgroupWorktreeView[]>;
export async function destroyMemberWorktree(userId: string, workgroupId: string, memberId: string): Promise<WorkgroupWorktreeDestroyResult>;
export async function destroyGroupWorktrees(userId: string, workgroupId: string, opts?: { concurrency?: number }): Promise<WorkgroupWorktreeDestroyResult>;
// 归档/删除联动（由 WorkgroupService 归档语义完成后调用，best-effort）
export async function cleanupGroupWorktreesBestEffort(userId: string, workgroupId: string): Promise<WorkgroupWorktreeDestroyResult>;

// services/workgroup/service.ts（扩展）
createMember(userId, workgroupId, { slug, subject, initialPrompt, agentConfig? })
archiveGroup(userId, workgroupId, opts?: { destroyWorktrees?: boolean })
delete(userId, workgroupId, opts?: { destroyWorktrees?: boolean })
```

### 3.2 内部接口（复用，零新增通道）

| 复用点 | 用途 |
|---|---|
| `getAvailableServerTypes(controllerId, userId)`（`services/workflow/capability.ts`） | `harness_list` 可用集合（`acp:capability:<controllerId>` 缓存 + `acp:check` 回源，超时抛「能力信息不可用…重试」） |
| `sessionService.getAcpServerOptions(controllerId, acpServerType, userId)` | `harness_options` 模式/模型与默认值（`acp:options:<controllerId>:<serverType>`，超时空选项 `probedAt:null` → 映射 `HARNESS_OPTIONS_UNAVAILABLE`） |
| `sessionService.create / close` | 成员会话拉起（快照优先）与销毁前关会话 |
| `resolveEffectiveWorktreeDir` + `worktreeScopePrefix`（`services/workflow/worktree-utils.ts`） | 路径守卫唯一口径 |
| `session:command` → `git:worktree:remove {force:true}`（Redis 结果键 `git:worktree:remove:<requestId>`）→ `fs:remove-dir` | 目录强制移除与回退（沿用 `WorktreeService.deleteWorktree` 同源协议形态） |

## 4. 数据模型

### 4.1 数据库设计（`workgroupmembers` 增量，零新集合）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| agentConfig.acpServerType | String | 可空（子文档整体可空） | 成员级 harness 快照；与 modeId/modelId **三项全有或全无**；整体缺失回退 `Workgroup.agentConfig` |
| agentConfig.modeId / modelId | String | 可空 | `''` = 沿用该 harness 默认（不覆盖） |
| worktreePath | String \| null | default null | 成员 worktree 目录快照（会话创建后回写；存量按 `sessionId` 从 Session 补登记） |
| worktreeBranch | String \| null | default null | worktree 分支快照 |
| worktreeCleanupState | String | default `'NONE'` | NONE / PENDING / FAILED / REMOVED（清理状态机） |
| worktreeCleanupError | String \| null | default null | FAILED 时写入 |
| worktreeCleanupAttemptedAt | Date \| null | default null | 最近一次清理尝试时间 |
| worktreeRemovedAt | Date \| null | default null | REMOVED 时写入 |

> **Mongoose 陷阱防护**（backend-rules）：`agentConfig` 为 nested subdocument，从未赋值也会物化为 `{}`；
> GraphQL `WorkgroupMember.agentConfig` 必须配字段 resolver 归一（空对象 / 缺 `acpServerType` → `null`），
> 并用 API 测试覆盖「存量成员 + 消费方真实查询字段」。

**索引**：零新增（`unique(workgroupId, slug)`、`(workgroupId, state)` 已覆盖列表查询；worktree 操作均为
成员行点查 + `workgroupId` 范围查询）。`workgroupCleanupState` 不建索引（无全局扫描需求，重试由用户显式触发）。

**worktree 清理状态机**（服务层唯一写入口 `worktree-cleanup.ts`，一律 CAS）：

```mermaid
stateDiagram-v2
    [*] --> NONE: 无 worktree 或未发起清理
    NONE --> PENDING: 发起销毁（单个/批量/归档·删除联动）
    PENDING --> REMOVED: 目录移除成功（目录不存在亦视为成功）
    PENDING --> FAILED: 移除失败（记录 cleanupError）
    FAILED --> PENDING: 重试（仅处理 NONE / FAILED 项）
    REMOVED --> [*]: 终态（幂等跳过）
```

### 4.2 迁移（`033-workgroup-worktree-backfill`，幂等）

1. 对 `workgroupmembers` 中 `worktreeCleanupState` 缺失的行补 `'NONE'`（`updateMany` 过滤 `$exists:false`，幂等）。
2. 对 `worktreePath == null && sessionId != null` 的存量成员：按 `sessionId` 批量查 `sessions.worktreePath/worktreeBranch`
   并回写成员行（一次 `$in` 查询防 N+1；会话无 worktree 则保持 null）。
3. 日志：`logger.child({ component: 'migration/033-workgroup-worktree-backfill' })`（migrations 结构化口径，no-console 守卫覆盖）。

> **设计裁决 D-B2**：存量登记以迁移一次性补全为主、读取路径仅兜底（发现 `sessionId` 有 worktree 而成员行为空时
> 惰性回写一次）；不为存量成员写 `agentConfig`（缺省 = 继承组配置，PRD 明确标注「继承」，不强制迁移）。

### 4.3 缓存设计

零新增缓存键；复用 `acp:capability:<controllerId>`（TTL 3600）与 `acp:options:<controllerId>:<serverType>`
（成功 TTL 300 / 失败 60）。`harness_options` 走既有缓存优先口径（探测成本高）；`harness_list` 同。

## 5. 技术实现方案

### 5.1 核心流程

#### 5.1.1 `role_create` 成员快照校验与落库（TDD 顺序）

```mermaid
sequenceDiagram
    participant OT as orchestrator-tools
    participant HC as harness-capability
    participant SVC as WorkgroupService
    participant DB as workgroupmembers

    OT->>HC: validateMemberAgentConfig(input, available)
    alt 三项只传部分
        HC-->>OT: throw INVALID_PARAMS（三项需一并指定或全部不指定）
    end
    alt acp_server_type 不在可用集合
        HC-->>OT: throw HARNESS_NOT_AVAILABLE（附 availableHarnesses）
    end
    alt mode/model 非空且清单非空且未命中
        HC-->>OT: throw MODE_NOT_AVAILABLE / MODEL_NOT_AVAILABLE（附可用清单）
    end
    OT->>SVC: createMember(userId, workgroupId, {..., agentConfig})
    SVC->>DB: insert（快照冻结；同 slug FAILED 行视为重试复用）
    SVC->>SVC: startMemberSession（成员快照 ?? 组默认）
    SVC->>DB: 回写 worktreePath/worktreeBranch（会话创建成功后）
    SVC-->>OT: 成员视图（agent_config 回显）
```

#### 5.1.2 worktree 强制销毁编排（单个 = 批量的 1 项特例）

```mermaid
flowchart TD
    A[发起销毁] --> B{成员行存在且非 HUMAN?}
    B -- 否 --> X[NOT_FOUND / INVALID_PARAMS]
    B -- 是 --> C{cleanupState ∈ NONE/FAILED?}
    C -- REMOVED/PENDING --> S[幂等跳过 skipped=true]
    C -- 是 --> E{路径守卫：已登记且在<br/>worktreeScopePrefix 作用域内?}
    E -- 否 --> F[FAILED? 否——拒绝执行<br/>WORKTREE_PATH_INVALID（先于 CAS，不改状态）]
    E -- 是 --> D[CAS → PENDING + attemptedAt]
    D --> G{成员会话仍活跃?}
    G -- 是 --> H["close(suppressFallback, reason=workgroup_worktree_destroy)<br/>会话记录保留只读回看"]
    G -- 否 --> I[git:worktree:remove force:true]
    H --> I
    I --> J{成功或目录不存在?}
    J -- 失败 --> K[fs:remove-dir 回退]
    K --> L{成功?}
    J -- 是 --> M[CAS → REMOVED + removedAt]
    L -- 是 --> M
    L -- 否 --> N[CAS → FAILED + cleanupError<br/>待清理，可重试]
```

- **批量**：候选 = 组内 `cleanupState ∈ {NONE, FAILED}` 且 `worktreePath` 非空（含已销毁成员）；
  并发 ≤2（`concurrency` 常量，可测试注入）；逐项独立 try/catch；返回
  `{destroyed, failed, skipped, rejected, results[]}`——越界拒绝项计入 `rejected`（状态不变、不可重试），**不计 `failed`**。
- **归档/删除联动**：`archiveGroup(destroyWorktrees)` 先走既有归档语义 → `destroyWorktrees===true` 时
  `cleanupGroupWorktreesBestEffort`（失败仅 `logger.warn` + 项标记 FAILED，**不回滚归档**）；
  `delete(destroyWorktrees ?? true)` 软删前同口径清理。
- **路径守卫**：`worktreePath` 为空 → 跳过（不发命令）；非空时归一比对 `worktreeScopePrefix(resolveEffectiveWorktreeDir(controller, workspace), workspace.name, controller.homeDir)` 前缀
  （`worktreeScopePrefix` 生成后**必须再按 `controller.platform` 调 `normalizeForCompare`**，与生成端/`session.ts` 同口径；
  win32 大小写不敏感）；越界 → 拒绝执行（`WORKTREE_PATH_INVALID` / GraphQL `worktree path is not managed by this workspace`），
  **不修改 cleanupState**（越界不是清理失败，是拒绝）。
- **只读与审计**：`destroyWorkgroupWorktree(s)` 与 `archive`/`delete` 入口统一 `assertWorkspaceWritable`（全局工作区 developer →
  `global workspace is read-only`，零副作用）；销毁开始/成功 info、失败 warn（`err`）、越界拒绝 warn（`code=WORKTREE_PATH_INVALID`），
  字段 `memberId`/`workgroupId`/`worktreePath`（infra §5.1，不记录凭据）。

#### 5.1.3 编排检索（`harness_list` / `harness_options`）

- `harness_list`：`getAvailableServerTypes(controllerId, userId)`（scope 已锁定本组 controllerId）→ 映射 `HarnessSummary[]`
  （label 取前端既有 harness 展示名映射同源常量）；异常（离线/超时）→ `HARNESS_OPTIONS_UNAVAILABLE`（message 含可重试指引，逐字进契约错误表）。
- `harness_options`：先校验 `harness ∈ getAvailableServerTypes`（否则 `HARNESS_NOT_AVAILABLE` 附清单）→
  `getAcpServerOptions` → `probedAt == null`（探测失败/超时空选项）→ `HARNESS_OPTIONS_UNAVAILABLE`；
  否则装配 `{modes, models, defaultModeId: currentModeId, defaultModelId: currentModelId}`。

### 5.2 关键实现点

#### 实现点 1: `startMemberSession` 快照优先

- **描述**：`acpServerType` 取 `member.agentConfig?.acpServerType ?? group.agentConfig.acpServerType`；
  `modeId/modelId` 同理（成员快照 `''` = 不传 = harness 默认；快照缺失回退组默认）。
- **技术细节**：`sessionService.create` 入参形态不变（`modeId?/modelId?` 条件展开）；创建成功后读回
  `session.worktreePath/worktreeBranch` 并 `$set` 到成员行（含 `workgroupSlug/memberSlug` 后缀的派生分支）。
- **风险点**：会话创建为异步（`git:worktree:add` 轮询），失败路径已由既有 try/catch 关会话 + 成员置 FAILED 覆盖。

#### 实现点 2: 状态机 CAS 与并发销毁

- **描述**：`destroyMemberWorktree` 以 `{_id, worktreeCleanupState: {$in: ['NONE','FAILED']}}` CAS 置 PENDING
  （`matchedCount===0` → 幂等跳过）；终态再 CAS 写 REMOVED/FAILED。
- **风险点**：进程内并发（同组多请求）与批量内部并发共用同一 CAS 防线；`KeyedMutex` 不引入（CAS 已足够，
  且批量并发 ≤2 天然错峰）；多副本部署下 CAS 仍是唯一防线（无进程内锁依赖）。

#### 实现点 3: 归档语义与清理解耦

- **描述**：`archiveGroup` 既有语义（关会话 → 成员 DESTROYED（跳过 HUMAN）→ 组 ARCHIVED，幂等）**先行且独立**；
  清理是归档后的 best-effort 段。`deleteWorkgroup` 先幂等走归档语义再软删（现状），清理插入两者之间。
- **风险点**：归档会把成员置 DESTROYED——清理时「活跃成员先关会话」分支需以**会话实际状态**判定
  （`state` 已 DESTROYED 但会话仍 running 的窗口由 close 幂等覆盖）。

#### 实现点 4: GraphQL 归一与双写

- **描述**：`WorkgroupMember.agentConfig` 字段 resolver（空对象 → null）；`WorkgroupWorktree.sessionStatus`
  批量装配（`Session.find({_id: $in})` 一次查询防 N+1）；手写 schema 与 `contracts/workgroup.graphql` 双写。
- **风险点**：`resolvers/index.ts` 登记遗漏（backend-rules 明示）——`WorkgroupMember` 若新增类型级 resolver
  必须登记；`workgroupResolvers` 内聚的字段 resolver 随既有 `Workgroup`/`WorkgroupMember` 键合并则需确认登记形态。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D-B1 controller-api/agent-gear | 新增 worktree 专用命令 | 复用 `git:worktree:remove{force}` + `fs:remove-dir` | **B** | 既有白名单命令与 `WorktreeHandler.remove(force)` 已覆盖强制语义；零协议改动、零版本门禁 |
| D-B2 存量登记 | 仅迁移 | 仅读取惰性回填 | **迁移为主 + 读取兜底** | 确定性 + 幂等；PRD「自动补全登记」 |
| D-B3 清理编排位置 | 挂 workflow 清理管线 | workgroup 独立模块 | **独立 `worktree-cleanup.ts`** | 与工作流 worktree 生命周期互不耦合（C0 口径陷阱 1）；可独立单测 |
| D-B4 越界处理 | 标 FAILED 可重试 | 拒绝执行（不改状态） | **拒绝** | 越界是防护拒绝不是清理失败；标 FAILED 会诱导用户反复重试越界路径 |
| D-B5 批量并发 | 串行 | 并发 ≤2 | **并发 ≤2** | PRD「批量销毁逐项独立」；限流避免对同一控制器命令风暴 |
| D-B6 `harness_options` 空态 | 空清单成功返回 | `HARNESS_OPTIONS_UNAVAILABLE` | **错误可重试** | PRD 验收「不静默返回空列表」；`''` 留空兼容由 role_create 校验豁免承担 |
| D-B7 快照校验时机 | 会话启动时 | role_create 落库前 | **落库前** | PRD「不产生半成品成员」；清单为空跳过 mode/model 校验 |
| D-B8 迁移编号 | 031/032 | **033** | 033 | 031/032 已被「本地控制器能力对齐」占用（index.ts 启动 runner 登记核对） |
| D-B9 成员行 worktree 回写 | 不回写（查 Session） | 回写成员快照 | **回写** | C0 不变量 14；Worktrees 列表免 N+1 会话查询 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | [[proposal-workgroup-optimization-contract.md]] | 契约冻结先行；实现期改口径须先改契约 |
| 依赖 | 既有能力探测链路（capability.ts / session.ts 选项缓存） | 探测超时口径：`getAvailableServerTypes` 抛错、`getAcpServerOptions` 空选项 `probedAt:null`（两处不同形态，适配层统一映射） |
| 约束 | 单实例部署 | 批量并发与调度无进程内锁依赖（CAS 防线），多副本安全；与既有 KeyedMutex 前提无新增耦合 |
| 约束 | 日志规范 | pino 单行 JSON、`logger.child({component:'workgroup-worktree-cleanup'})`、错误进 `err` 字段、no-console 守卫 |
| 约束 | TDD | 先红后绿；状态机语义演进回填测试断言（common-rules Test Pitfalls） |

## 7. 项目结构

```
servers/agent-api/src/
├── models/
│   └── workgroup-member.ts            # +agentConfig 子文档、+worktree* 六字段
├── services/workgroup/
│   ├── harness-capability.ts          # 新增：编排检索适配 + validateMemberAgentConfig 纯函数
│   ├── worktree-cleanup.ts            # 新增：登记回写/列表/单个与批量销毁/归档联动
│   ├── service.ts                     # 扩展：createMember 快照、startMemberSession 优先级、archiveGroup/delete 扩参
│   ├── orchestrator-tools.ts          # 扩展：harness_list / harness_options / role_create 三参
│   ├── platform-servers.ts            # 扩展：工具定义双写
│   └── workgroup-prompts.ts           # 扩展：协作约定（提交推送/强制销毁警示）
├── graphql/
│   ├── schemas/workgroup.ts           # 扩展：契约双写
│   └── resolvers/workgroup.ts         # 扩展：新查询/变更 + agentConfig 归一
└── migrations/
    └── 033-workgroup-worktree-backfill.ts   # 新增：存量补登记（幂等）
```

## 8. 测试策略（TDD 落点与可运行 API Suite）

### 8.1 TDD 循环（红-绿-重构摘录）

1. **RED**：`harness-capability.test.ts` —— `validateMemberAgentConfig` 三项只传部分应抛 `INVALID_PARAMS`；
   **GREEN**：实现纯函数；**REFACTOR**：清单豁免分支抽常量。
2. **RED**：`worktree-cleanup.test.ts` —— 越界路径应拒绝且不改 `cleanupState`；**GREEN**：路径守卫；**REFACTOR**：归一比对复用 `normalizeForCompare`。
3. **RED**：`service.test.ts` —— `role_create` 带快照时 `sessionService.create` 收到成员级 `acpServerType/modeId/modelId`；
   **GREEN**：`startMemberSession` 优先级；**REFACTOR**：快照解析抽 `resolveMemberAgentConfig`。
4. **RED**：`graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1 扩展）—— 契约与手写 schema 逐字段比对；**GREEN**：双写补齐。

### 8.2 测试类型与覆盖

| 类型 | 工具 | 覆盖范围 | 用例前缀 |
|---|---|---|---|
| 单元测试 | Vitest | 快照校验纯函数、清理状态机 CAS、路径守卫、harness 适配错误映射、prompts 协作约定 | T-WGH* / T-WGC* / T-WGWT* |
| 契约守卫 | Vitest | schema 双写、错误白名单逐字、MCP 工具定义 | T-WGSCHEMA1（扩展）/ T-WGMCP12~16 |
| 迁移测试 | Vitest（真库） | 033 幂等、sessionId 补登记、缺省归一 | T-MIG33* |
| **API 集成测试（可运行 Suite）** | tests/api（Aspire + fake controller） | 见 [[spec-workgroup-optimization-api.md]] 全量用例 | API-WGH* / API-WGC* / API-WGWT* / API-WGAR* |
| E2E | tests/e2e（Playwright） | 归档折叠、Worktrees 页签、归档弹窗联动（详见 qa 方案） | E2E-WGAR* / E2E-WGWT* |

**API Suite 运行口径**（与 `tests/api/AGENTS.md` 一致）：

```bash
aspire start && aspire wait agent-api
API_URL=http://localhost:10001/graphql CONTROLLER_API_URL=<controller-api> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<mongo> pnpm test
```

用例清单、数据准备、断言与失败判定详见 [[spec-workgroup-optimization-api.md]]（独立交付物，可单独执行）。

## 9. 部署方案

详见 [[proposal-workgroup-optimization-infra.md]]（上线单：发布步骤 / 回滚 / 迁移执行顺序 / 监控告警 / 环境变量）。
要点：agent-api 单服务发布（含迁移 033 幂等启动执行）→ agent-web 发布；无 controller-api / agent-gear 版本门禁。

## 10. 验收标准

- [ ] `role_create` 三项配置全有或全无；不可用硬拒绝附可用清单；不落半成品成员（API-WGC* 绿）。
- [ ] 成员会话以指定 harness 运行（`acp:start` 载荷断言），留空取 harness 默认。
- [ ] `harness_list`/`harness_options` 仅编排者；探测失败返回可重试错误（非空列表）（API-WGH* 绿）。
- [ ] Worktrees 列表含已销毁成员；单个/批量销毁、幂等、越界拒绝、失败待清理可重试（API-WGWT* 绿）。
- [ ] 归档/删除联动默认勾选语义、失败不阻塞、控制器离线归档照常成功（API-WGAR* 绿）。
- [ ] 存量成员标注「继承」且 worktree 自动补全登记（迁移 033 + API-WGWT1 断言）。
- [ ] 既有工作组能力零回归（API-WG1~5 / API-WGO1~2 / T-WG* / T-WGO* 全绿）。
- [ ] 单测覆盖率 ≥80%（common-rules）；lint / typecheck 通过；no-console 守卫绿。

## 11. 相关文档

- [契约] [[proposal-workgroup-optimization-contract.md]]
- [测试 spec] [[spec-workgroup-optimization-api.md]]
- [PRD] `docs/product/draft/20261130-workgroup-optimization.md`
- [领域模型] `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`01-聚合与实体.md`
- [规范] `docs/engineering/backend-rules.md`、`common-rules.md`、`servers/agent-api/AGENTS.md`
- [既有实现] `docs/engineering/proposals/20261128-feat-workgroup.md`、`20261129-feat-workgroup-optimization.md`
