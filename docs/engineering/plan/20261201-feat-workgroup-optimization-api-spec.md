---
description: Workgroup 优化（#686）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖建组 Worktree 可选（API-WGT*）与失效会话手动继续（API-WGR*）
type: Permanent
---

# Workgroup 优化 - API 集成测试 Spec（spec-workgroup-optimization-api）

**功能名称**: Workgroup 优化（workgroup 优化三期，Issue #686）
**关联 PRD**: [[../../product/draft/20261201-workgroup-optimization.md]]
**关联实现计划**: [[20261201-feat-workgroup-optimization.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-workgroup-optimization`
**领域模型影响**: 无（测试规格；被测状态机与只读口径见 `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`）

> 本 spec 是 [[20261201-feat-workgroup-optimization.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workgroup-optimization.test.ts` 扩展落地全部用例。
> 契约口径以 [[../proposals/20261201-feat-workgroup-optimization.md]] §3 与 `contracts/workgroup.graphql` / `contracts/agent-session.graphql` 为准（错误文案与只读原因逐字断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| GraphQL Mutation | `createWorkgroup(input: CreateWorkgroupInput!)`（`initNewWorktree` 两态） | 功能点 1（Worktree 可选） |
| GraphQL Mutation | `resumeSession(id)`（FAILED 例外放行） | 功能点 3（手动继续） |
| GraphQL Query | `workgroup(id)` / `workgroups`（`Workgroup.initNewWorktree`、`WorkgroupMember.failReason/state/sessionId`） | 功能点 1/2 只读透出 |
| GraphQL Query | `workgroupWorktrees(id)`（空态区分） | 功能点 1 |
| 会话只读权威 | `Session.readOnlyReason`（`WORKGROUP_MEMBER_FAILED` / `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_ARCHIVED`） | 功能点 3 只读拆分 |
| 事件闭环 | fake controller `session:status`（ended/removed）→ member-status-sync 置 FAILED；controller 受理 `acp:resume` 后 `session:status connecting` → 恢复钩子 | 功能点 2/3 |
| 进程内恢复钩子 | CAS `FAILED→ACTIVE` + 清 `failReason` + 恢复提示 `addMessage` | 功能点 3 |
| 既有回归面 | 既有 workgroup / worktree / session 用例全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（对话框勾选、Dashboard「继续」按钮、Worktrees 空态文案）——由前端单测 `T-WGTW*/T-WGRW*` 与 E2E `E2E-WGT1/E2E-WGR1` 覆盖（见实现计划 §5）。
- 真实控制器上的 `acp:resume`/git 行为（fake controller 命令序列断言已足够定序；真实环境验证列 infra 冒烟）。
- 自动重试 / 自动恢复（PRD 约束为纯手动，不在被测面）；创建时即失败（无 `sessionId`）成员的恢复（仍由编排者重建）。
- 计费/多租户矩阵扩展（workgroup 集合租户口径零变化，由既有 T-ISO 矩阵覆盖）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm test   # 或 vitest run src/agent-api/workgroup-optimization.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `CONTROLLER_API_URL` | 必需 | GraphQL 与 fake controller Socket.IO |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | 成员行/会话文档/`failReason` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅 API-WGT1 与 API-WGR1 可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:status` / `session:command` 事件通道断言（失效感知与 resume 受理） |
| — | — | 无其他依赖（无需 GitHub/K8s/HARNESS_ENABLED） |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `acp:start` | ack（载荷捕获 `serverType`/mode/model） | 成员会话拉起 |
| `git:worktree:add` | `git:worktree:add:result{worktreePath, branch}` | `initNewWorktree=true` 组成员 worktree 登记 |
| （`initNewWorktree=false` 变体） | **不应答** `git:worktree:add` | 断言 false 组不进 worktree 链路、零命令、`worktreePath/Branch` 恒 null |
| `session:status`（ended/removed） | 发布事件（含 `error` 变体） | 触发 member-status-sync 置 `FAILED` + 写 `failReason` |
| `acp:resume` | 受理 ack（connecting）/ **失败变体**（不应答或 error） | 恢复钩子 CAS 触发点；失败保持 `FAILED` 可重试 |
| （不应答变体） | — | 控制器离线、resume 失败场景 |

> 通用约定：fake controller 经主 WebSocket 与 agent-api 交互；`session:status` 事件经 Redis 通道注入或由 fake 触发；`acp:resume` 后由 controller-api 回写 `session:status connecting` 才算受理（离线/不应答早退只发 `ended`，不触发恢复钩子）。fake 应引入 `startDelayMs` 变体覆盖慢启动（Test Pitfalls）。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 独立 Worktree 组（`initNewWorktree=true`，含 @orchestrator/@人类，orchestrator 会话就绪） | `createFrontUser` → GraphQL `createWorkgroup`（fake 应答 `acp:start`/`git:worktree:add`） | 每用例独立（防计数互污） |
| F2 | 共享目录组（`initNewWorktree=false`） | GraphQL `createWorkgroup(input.initNewWorktree=false)`（fake 不应答 `git:worktree:add`） | API-WGT2 / API-WGT3 |
| F3 | 失效成员（`state=FAILED` + `failReason` + `sessionId` 非空） | fake 发 `session:status ended`（含 `error`）置 FAILED；或 `MONGODB_URI` 直写 | API-WGR1/2/3 |
| F4 | 已销毁成员（`state=DESTROYED`） | `role_destroy` 或 `MONGODB_URI` 直写 | API-WGR3 |
| F5 | 已归档工作组 | `archiveWorkgroup` | API-WGR3 |
| F6 | 无 `sessionId` 的 FAILED/CREATING 成员（拉起即失败） | `MONGODB_URI` 直写（`sessionId=null`） | API-WGR3 |
| F7 | 离线控制器组 | fake 断开（或不注册） | API-WGR2 失败变体 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 code/文案与只读原因**逐字**比对；计数类与状态类断言以 DB（`MONGODB_URI`）为准，GraphQL 回读为辅。

## 4. 用例清单与断言

> 断言口径：只读原因 / 错误文案**逐字**比对；状态迁移断言「CAS 仅一次生效 + `failReason` 写入→清空」；`initNewWorktree=false` 组断言「零 worktree 命令下发」。

### 4.1 建组 Worktree 可选（API-WGT*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGT1 | 缺省 = 独立 Worktree（零回归） | `createWorkgroup`（不传 `initNewWorktree`） | 成员会话 `enableWorktree=true`；fake 收到 `git:worktree:add`；`worktreePath/Branch` 回写非空；`Workgroup.initNewWorktree=true`；`workgroupWorktrees` 有行 |
| API-WGT2 | 显式 `false` = 共享目录 | `createWorkgroup(input.initNewWorktree=false)` | 成员会话落项目工作区目录；**fake 零 `git:worktree:add` 命令**；`worktreePath/Branch` 恒 null；`Workgroup.initNewWorktree=false`；`workgroupWorktrees(id)` 为空 |
| API-WGT3 | 空态区分 | F2 组 → `workgroupWorktrees(id)` | 返回 `[]`（未启用，非「暂无」）；F1 组有行为「已启用」对照 |
| API-WGT4 | `initNewWorktree` 冻结不可改 | 建组后尝试改（无修改入口）→ 仅核对 `Workgroup.initNewWorktree` 读回不变 | 创建后恒定；无 mutation 可改（契约层无入口） |
| API-WGT5 | MCP 代建链路恒 true | fake 经 MCP `workgroup_create` 建组 | `initNewWorktree=true`（零回归）；不受任何入参影响 |

### 4.2 失效保留与手动继续（API-WGR*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGR1 | 失效保留现场 + failReason | F1 组活跃成员 → fake 发 `session:status ended{error}` | 成员 `state=FAILED`、`failReason` 非空（含 error）；`sessionId` 保留、会话记录可读、`worktreePath` 不清理；`Session.readOnlyReason=WORKGROUP_MEMBER_FAILED` |
| API-WGR2 | 恢复闭环（CAS + 恢复提示 + 未读） | F3 → `resumeSession(member.sessionId)` → fake 受理 `acp:resume` | `success:true`；CAS `FAILED→ACTIVE`（仅一次）；`failReason` 清空；`sessionId` 不换；收到恢复提示（含 `messages_unread` 查收指引）；`readOnlyReason` 转 null；群消息收发恢复（合成通知恢复投递） |
| API-WGR3 | 再失效自愈闭环 | API-WGR2 恢复后 → fake 再发 `session:status ended` | 再置 `FAILED` + 新 `failReason`；可再 `resumeSession` 恢复；**无自动重试**（无人工 resume 前状态不变） |
| API-WGR4 | 只读拆分——FAILED 放行 resume、拒 send/cancel | F3 → 分别 `resumeSession` / `sendSessionMessage` / `cancelGeneration` | resume 放行；`sendSessionMessage`/`cancelGeneration` 对 `WORKGROUP_MEMBER_FAILED` 仍拒（文案逐字） |
| API-WGR5 | DESTROYED/ARCHIVED/无 sessionId 拒绝恢复 | F4（DESTROYED）/ F5（ARCHIVED）/ F6（无 sessionId）→ `resumeSession` | 分别维持 `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_ARCHIVED` 拒绝；F6 无「继续」语义（服务端拒绝）；`WORKGROUP_MEMBER_DESTROYED`/`WORKGROUP_ARCHIVED` 语义零回归 |
| API-WGR6 | 重复 resume 幂等 | 对 F3 连发两次 `resumeSession`（并发） | `acp:resume` **仅下发一次**（服务端 `KeyedMutex` + 在途门槛，第二次幂等返回受理结果）；仅一次 CAS 生效、一条恢复提示 |
| API-WGR7 | resume 失败保持 FAILED 可重试（控制器受理失败） | fake `acp:resume:result{success:false}` 变体 → `resumeSession` | 受理口径返回 `success:true`（代码事实：发布即受理）；controller 回 `connecting`→`ended` 后成员**最终为 `FAILED`** 且 `failReason` 非空、`readOnlyReason=WORKGROUP_MEMBER_FAILED`；可重试成功 |
| API-WGR7b | F7 控制器离线/不应答变体 | 控制器断开（socket 移除）→ `resumeSession` | 受理返回 `success:true`（命令已发布）；controller-api 早退 `ended{CONTROLLER_OFFLINE}`、**无 `connecting`** → 成员**保持 `FAILED`**（`failReason` 不清、不被误置 ACTIVE）；控制器重连后重试可成功 |
| API-WGR9 | 旧会话不可恢复（成员 sessionId 已换） | F3 失效后直写成员 `sessionId` 指向新会话 → 查询/恢复旧会话 | 旧会话 `readOnlyReason=WORKGROUP_MEMBER_DESTROYED`；resume 拒绝（`session is ended`）、零 `acp:resume`；成员保持 `FAILED` 且 `sessionId` 不被改写 |
| API-WGR8 | 跨用户隔离 | 用户 B（非工作区成员）→ `resumeSession(F3.sessionId)` / `workgroup(F3 组)` | 拒绝（不泄露存在性）；`workgroup(id)=null`；归属者 `state`/`failReason` 不变 |

### 4.3 回归（既有套件全量）

`workgroup.test.ts`（API-WG1~5、API-WGO1~2）、`workgroup-optimization.test.ts`（API-WGH*/WGC*/WGWT*/WGAR*）、`worktree.test.ts`、`service.test.ts`（T-WG*~T-WGO*）、`handler.test.ts`（T-WGMCP*）、`graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1 扩展）、`graphql/schemas/session.test.ts`（WORKGROUP_MEMBER_FAILED 双写）、`tests/e2e`（E2E-WG1~6）—— 全绿为零回归证明。

## 5. 失败判定

1. **断言失败即用例失败**：只读原因 / 错误文案逐字不匹配、状态迁移不符（FAILED→ACTIVE 未发生或 `failReason` 未清）、`initNewWorktree=false` 组却下发 `git:worktree:add`、「拒绝却改了状态」均判红。
2. **超时即失败**：fake controller `acp:resume` / `session:status` 注入超上限未回执 → 失败并输出 fake 收到的命令序列与成员行快照（留证）。
3. **禁止静默跳过**：核心用例（API-WGT2 / API-WGR1 / API-WGR2 / API-WGR4）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
4. **假失败甄别**：fake controller 引入 `startDelayMs` 变体复跑时序类用例（API-WGR2 恢复、API-WGR6 并发 resume）确认非竞态假绿/假红；E2E 与 API 串行执行（禁并行）。
5. **幂等类用例**（API-WGR3/WGR6）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
6. **失败留证**：任一用例失败时输出 fake 命令序列、成员行快照（`state`/`failReason`/`sessionId`/`worktreePath`）与 `Session.readOnlyReason`。
7. **消息零丢失守恒**：API-WGR2 断言失效期间群消息经 `messages_unread` 可查收（恢复提示指引到位），不重放合成通知（未读零改动）。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.1/§3.2（initNewWorktree 贯通）/ 提案 §5.1 流程 A |
| §4.2 | 实现计划 §3.2（只读拆分 + 恢复钩子）/ 提案 §5.1 流程 B、§5.2 关键设计点 |
| §4.2（API-WGR4） | 提案 §5.2-1（resume 单入口例外面）/ D4 |
| §4.3 | PRD §4.3 零回归 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |
| §5 | common-rules「Test Pitfalls」 |

## 7. 相关文档

- [实现计划] [[20261201-feat-workgroup-optimization.md]]（§5 测试矩阵、§8 代码事实 F / 裁决 D）
- [契约] `contracts/workgroup.graphql`、`contracts/agent-session.graphql`、[[../proposals/20261201-feat-workgroup-optimization.md]] §3
- [PRD] [[../../product/draft/20261201-workgroup-optimization.md]]（功能点 1~3、验收标准）
- [测试规范] `tests/api/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls）
- [领域模型] `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（状态机与 `failReason` 口径）、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（只读六场景）
- [格式先例] [[../proposals/20261130-feat-workgroup-optimization/spec-workgroup-optimization-api.md]]（#648 API spec）
