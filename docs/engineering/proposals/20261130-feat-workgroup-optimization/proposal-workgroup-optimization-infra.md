---
description: Workgroup 优化（#648）运维方案——上线单：发布步骤、迁移执行顺序、回滚方案、监控告警与环境变量清单
type: Permanent
---

# Workgroup 优化 - 技术提案（infra：运维与上线方案）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: 无（本方案为运维交付，不改领域模型；数据面变更见 [[proposal-workgroup-optimization-backend.md]] §4）

> 契约输入：[[proposal-workgroup-optimization-contract.md]]。服务改动面：**agent-api（含迁移 033）+ agent-web**；
> admin-api / controller-api / cloud-controller / agent-controller（agent-gear）零改动、零版本门禁。

## 1. 概述

### 1.1 背景

本期为**纯应用层增量**：无新集合、无新索引、无新服务、无新端口、无基础设施变更。
数据面唯一动作是 agent-api 启动迁移 `033-workgroup-worktree-backfill`（幂等补登记）。
风险集中于：① 迁移对存量 `workgroupmembers` 的回写；② worktree 强制销毁是**不可逆破坏性操作**
（越界守卫与失败可观测是上线重点）；③ 新旧版本混部期（旧前端 + 新后端 / 新前端 + 旧后端）的兼容窗口。

### 1.2 目标

1. 上线单可直接执行：发布顺序、验证点、回滚步骤逐条可操作。
2. 迁移幂等可重复、可回滚（代码回滚不依赖数据回滚）。
3. 破坏性操作（强制销毁）全链路可观测、可告警。
4. 明确环境变量清单（本期零新增必需变量）。

### 1.3 范围

| 项 | 本期 |
|---|---|
| 服务发布 | agent-api、agent-web |
| 数据迁移 | agent-api `033-workgroup-worktree-backfill`（启动自动执行） |
| 基础设施 | 无变更（Aspire / compose / k8s manifest 均不动） |
| 配置 | 零新增必需环境变量（§6） |

## 2. 技术架构（部署视图）

```mermaid
graph LR
    subgraph 发布单元
        API[agent-api 新镜像<br/>含迁移 033]
        WEB[agent-web 新静态资源]
    end
    subgraph 既有依赖（零变更）
        M[(MongoDB<br/>workgroupmembers 字段增量)]
        R[(Redis<br/>acp:capability / acp:options / git:worktree:* 结果键)]
        CC[controller-api<br/>命令通道复用]
        AG[agent-gear<br/>git:worktree:remove / fs:remove-dir]
    end
    API --> M
    API --> R
    API --> CC --> AG
    WEB --> API
```

## 3. 上线单（发布步骤）

### 3.1 发布前检查（Checklist）

- [ ] `contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts` 双写守卫测试绿（T-WGSCHEMA1）。
- [ ] tests/api 全量绿（含 [[spec-workgroup-optimization-api.md]] 新增用例）；tests/e2e 工作组套件绿。
- [ ] 确认迁移编号 033 与 `index.ts` 启动 runner 登记无冲突（031/032 已占用）。
- [ ] 备份 `workgroupmembers` 集合（迁移前快照，防回写异常）。
- [ ] 确认发布窗口内无批量工作组归档/删除操作在飞（避免清理与发布竞态）。

### 3.2 发布顺序（严格）

```mermaid
flowchart LR
    A[1. 备份 workgroupmembers] --> B[2. 发布 agent-api<br/>启动即执行迁移 033]
    B --> C[3. 验证 agent-api 健康 + 迁移日志]
    C --> D[4. 发布 agent-web]
    D --> E[5. 冒烟验证 §3.4]
    E --> F[6. 观察期 24h]
```

1. **备份**：`mongodump --collection workgroupmembers`（或等价快照），留存至观察期结束。
2. **发布 agent-api**（先于前端——新前端依赖新 GraphQL 字段，旧后端会 `Cannot query field`）：
   滚动/重启均可；迁移随启动自动执行（幂等，见 §4）。
3. **验证 agent-api**：`/health` 就绪；启动日志出现
   `component= migration/033-workgroup-worktree-backfill` 完成记录（回写行数）；GraphQL introspection
   含 `workgroupWorktrees` / `WorkgroupWorktreeCleanupState`。
4. **发布 agent-web**（静态资源，后于 API 以缩短「新前端 × 旧后端」窗口）。
5. **冒烟验证**（§3.4）。
6. **观察期 24h**：关注 §5 告警项。

> **混部窗口口径**：
> - 旧前端 × 新后端：**安全**（`workgroups` 无参调用不变；`archiveWorkgroup(id)` 走 `destroyWorktrees=false` 缺省）。
> - 新前端 × 旧后端：**不可接受**（新字段/新查询不存在）——故 API 先行；若发生，前端仅工作组新功能白屏，
>   按 §4.2 回滚前端即可。

### 3.3 迁移执行顺序

1. 代码发布后迁移由 agent-api 启动 runner 自动执行（`src/index.ts` 既有迁移机制，先迁移后就绪）。
2. 迁移内步骤顺序（`033-workgroup-worktree-backfill`）：
   ① `worktreeCleanupState` 缺省补 `'NONE'`（`updateMany`，幂等）→
   ② 存量成员按 `sessionId` 批量查 `sessions.worktreePath/worktreeBranch` 回写（`$in` 一次查询；幂等：已回写行跳过）。
3. 重复执行安全（每步均带存在性过滤）；执行中断后重启自动续跑（幂等重放）。

### 3.4 冒烟验证清单

| # | 动作 | 预期 |
|---|---|---|
| 1 | 侧边栏工作组面板 | 活跃列表正常；底部「已归档」折叠行存在且**无计数**；默认收起时无归档请求（Network 断言） |
| 2 | 归档一个测试工作组（勾选强制销毁） | 移入已归档折叠区；worktree 目录被删除（`REMOVED`）；Messages 发送禁用 |
| 3 | Worktrees 页签 | 列表含已销毁成员；清理状态四态词表正确；「待清理」行展示原因与「重试」 |
| 4 | 单个销毁（活跃成员） | 会话先结束（只读回看保留）→ 目录删除 → 状态「已清理」 |
| 5 | 越界/未登记路径（测试注入） | 拒绝执行（`worktree path is not managed by this workspace`），状态不变 |
| 6 | 归档不勾选清理 | worktree 保留「未清理」，可后续手动清理 |
| 7 | 存量成员（迁移前创建） | Dashboard 标「继承」；Worktrees 行 worktreePath 已补登记 |

## 4. 回滚方案

### 4.1 总原则

**代码回滚为主，数据零回滚**：迁移 033 只做「补缺省字段 + 补登记快照」，全部字段可空/带默认，
旧代码读到新字段直接忽略（Mongoose `strict` 模式外字段不进旧 schema 也不报错），**无需反向迁移**。

### 4.2 分级回滚

| 场景 | 动作 | 数据处理 |
|---|---|---|
| agent-web UI 异常 | 回滚 agent-web 至上一版本 | 无 |
| agent-api 功能异常（非破坏性） | 回滚 agent-api 至上一版本 | 保留新增字段（旧代码忽略）；迁移产物无害 |
| 迁移回写异常（少量错行） | 不回滚；人工修正成员行 `worktreePath/worktreeBranch` | 用备份比对修复 |
| 迁移大面积异常 | 回滚 agent-api + 从备份恢复 `workgroupmembers` | 恢复后重启（迁移重放） |
| 破坏性操作误删目录（越界守卫失效等极端情况） | 立即停用销毁入口（回滚 agent-api 或前端隐藏入口） | **目录不可恢复**——依赖 Git 远端补救（提示词已要求及时推送），事后按 §5 告警审计日志定位 |

### 4.3 回滚步骤

```mermaid
flowchart TD
    A[发现异常] --> B{影响面}
    B -- 仅前端 --> C[回滚 agent-web]
    B -- 后端功能 --> D[回滚 agent-api]
    D --> E{迁移相关?}
    E -- 否 --> F[观察恢复]
    E -- 少量错行 --> G[人工修正成员行]
    E -- 大面积 --> H[恢复 workgroupmembers 备份 → 重启重放迁移]
    C --> F
    G --> F
    H --> F
```

## 5. 监控告警

### 5.1 日志观测点（pino 单行 JSON，`grep` 可查）

| 组件名（component） | 事件 | 级别 | 说明 |
|---|---|---|---|
| `migration/033-workgroup-worktree-backfill` | 迁移完成（回写行数） | info | 发布验证点 |
| `workgroup-worktree-cleanup` | 销毁开始/成功/失败（memberId、workgroupId、path） | info / warn | 失败进 `err` 字段 |
| `workgroup-worktree-cleanup` | 越界拒绝（`WORKTREE_PATH_INVALID`） | warn | **安全信号**，需审计 |
| `workgroup-worktree-cleanup` | 归档联动清理失败（best-effort） | warn | 不阻塞归档但需可见 |
| `workgroup-service` | 编排检索探测失败（`HARNESS_OPTIONS_UNAVAILABLE`） | warn | 可重试，观察频次 |

> 脱敏红线：`worktreePath`/分支名可入日志；**不得**记录任何凭据/令牌（REDACT_PATHS 口径不变）。

### 5.2 告警项（建议阈值）

| 告警 | 条件 | 级别 | 处置 |
|---|---|---|---|
| worktree 清理失败率高 | `cleanupState=FAILED` 新增行 > 10/小时（或失败率 > 30%） | warning | 检查控制器在线与 `git:worktree:remove` 通道；引导用户重试 |
| 越界拒绝激增 | `WORKTREE_PATH_INVALID` warn > 5/小时 | **critical** | 疑似路径逃逸尝试或登记错位；审计日志 + 必要时停用销毁入口 |
| 迁移未执行 | 发布后启动日志无 033 完成记录 | critical | 检查迁移 runner 与 Mongo 权限 |
| 归档被清理阻塞 | 归档失败（应不可能：清理 best-effort）| critical | 回归 §4.2 后端回滚 |

### 5.3 业务健康指标（可选埋点/巡检）

- `workgroupWorktrees` 查询 P95 时延（含存量回填兜底是否触发——正常应为纯读）。
- `harness_options` 探测成功率（分母 = 调用次数；探测超时集中在慢 harness 属预期，单控制器持续失败需排查）。

## 6. 环境变量清单

**本期零新增必需环境变量、零配置变更**（无新端口、无新密钥、无新外部依赖）。

| 变量 | 归属 | 本期变化 | 说明 |
|---|---|---|---|
| `MONGODB_URI` / `REDIS_URI` | agent-api | 无 | 既有 |
| `INTERNAL_API_TOKEN` | agent-api | 无 | 既有（与本期无新增用途） |
| `PUBLIC_BASE_URL` 等 | agent-web/agent-api | 无 | 既有 |
| （无新增） | — | — | 批量销毁并发 ≤2 与重试口径为**契约固定行为**（常量），不做成环境变量，避免环境间行为漂移 |

> 内网/离线部署无需任何新代理或白名单变更（能力探测与 worktree 命令均走既有 controller-api 通道）。

## 7. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D-I1 迁移回滚 | 提供 down 迁移 | 不回滚（字段无害） | **B** | 补缺省/补快照无副作用；down 迁移删字段反而有风险 |
| D-I2 发布顺序 | 前端先行 | **API 先行** | API 先行 | 新前端依赖新 GraphQL 字段；旧前端 × 新后端安全 |
| D-I3 并发阈值配置化 | env 可调 | 常量固定 | **常量** | 契约固定「并发 ≤2」；环境间行为一致优先 |
| D-I4 迁移执行 | 手工触发 | 启动自动 | **启动自动**（既有 runner） | 幂等 + 与既有迁移机制一致；发布单无需额外步骤 |
| D-I5 破坏性操作兜底 | 二次确认 + 软删除目录 | 仅二次确认 | **二次确认 + 越界守卫 + 审计告警** | 目录强制删除不可逆，防线前移到守卫与告警 |

## 8. 验收标准

- [ ] 发布单 §3 全步骤可执行且冒烟 7 项全过。
- [ ] 迁移 033 幂等（重复执行无重复回写），启动日志可验证。
- [ ] 回滚演练：agent-web 回滚与 agent-api 回滚均无需数据回滚即可恢复服务。
- [ ] 告警规则落地（至少：越界拒绝激警、清理失败率告警）。
- [ ] 确认零新增环境变量（§6），部署清单无变更。

## 9. 相关文档

- [契约] [[proposal-workgroup-optimization-contract.md]]
- [后端] [[proposal-workgroup-optimization-backend.md]]（迁移 033 细节 §4.2）
- [QA] [[proposal-workgroup-optimization-qa.md]]、[[spec-workgroup-optimization-api.md]]
- [日志规范] `contracts/observability.md`、`docs/engineering/common-rules.md`
- [部署] `aspire/`、`deploy/`（本期零变更）
