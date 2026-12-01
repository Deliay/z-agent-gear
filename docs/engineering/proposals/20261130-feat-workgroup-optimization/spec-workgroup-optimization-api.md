---
description: Workgroup 优化（#648）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）
type: Permanent
---

# Workgroup 优化 - API 集成测试 Spec（spec-workgroup-optimization-api）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**Spec 版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: 无（测试规格；被测错误码与状态机口径见 `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`）

> 本 spec 是 [[proposal-workgroup-optimization-backend.md]] §8 引用的**可独立执行交付物**：
> 实现完成后按本文档在 `tests/api` 新建 `src/agent-api/workgroup-optimization.test.ts` 落地全部用例。
> 契约口径以 [[proposal-workgroup-optimization-contract.md]] 与 `contracts/workgroup.graphql` 为准（错误文案逐字断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 平台 MCP `agent-workgroup-orchestrator-tools` | fake controller 主 WebSocket MCP relay（`mcp:request` → `mcp:response`，参考 `workflow.spec.ts` 的 `callWorkflowTool` 形态） | 功能点 1（`harness_list`/`harness_options`）、功能点 2（`role_create` 三参） |
| GraphQL Query | `workgroups(archived)` / `workgroup` / `workgroupWorktrees` / `workgroupMessageBody` | 功能点 2 只读透出、功能点 3 过滤、功能点 4 列表 |
| GraphQL Mutation | `archiveWorkgroup(id,destroyWorktrees)` / `deleteWorkgroup(id,destroyWorktrees)` / `destroyWorkgroupWorktree` / `destroyWorkgroupWorktrees` | 功能点 3、4 |
| 迁移 033 | 直连 `MONGODB_URI` 核对 + 重复执行 | 存量补登记 |
| 既有回归面 | 既有用例全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（E2E 套件覆盖：`tests/e2e/src/workgroup.spec.ts`，见 qa 方案 §3）。
- 真实控制器上的 git 行为（fake controller 命令序列断言已足够定序；真实环境验证列 infra 冒烟）。
- 计费/多租户矩阵扩展（workgroup 四集合租户口径零变化，由既有 T-ISO 矩阵覆盖）。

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
| `MONGODB_URI` | **核心用例必需** | 成员快照/清理状态/迁移/越界夹具直写（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅 API-WGH1/2 与 API-WGAR1 可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | 能力/选项缓存断言（`acp:capability:*` / `acp:options:*`） |
| — | — | 无其他依赖（无需 GitHub/K8s/HARNESS_ENABLED） |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令 | 应答 | 断言用途 |
|---|---|---|
| `acp:check` | `acp:check:result`（servers 列表可变 fixture） | `harness_list` 可用集合 |
| `acp:probe-options` | `acp:options:<controllerId>:<type>` 写入（modes/models/当前值） | `harness_options`；「不应回」变体用于超时 |
| `acp:start` / `acp:stop` | ack | 成员会话拉起/销毁前关闭（载荷 `serverType`/mode/model 断言） |
| `git:worktree:add` | `git:worktree:add:result{worktreePath, branch}` | 成员 worktree 登记 |
| `git:worktree:remove` | success / failure 双变体；**断言载荷含 `force:true`** | 强制销毁与失败路径 |
| `fs:remove-dir` | success / failure 双变体 | 回退路径 |
| （不应答变体） | — | 探测超时、控制器离线场景 |

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 工作组（含 @orchestrator/@人类，orchestrator 会话就绪） | `createFrontUser` → GraphQL `createWorkgroup`（fake 应答 `acp:start`/`git:worktree:add`） | 每用例独立（防计数互污） |
| F2 | 成员 A（继承组配置） | MCP relay `role_create(slug,subject,initial_prompt)` | — |
| F3 | 成员 B（覆盖配置） | `role_create` 带 `acp_server_type/mode_id/model_id` | — |
| F4 | 存量成员行（无 `agentConfig`、无 `worktreePath` 登记，`sessionId` 指向带 worktree 的会话） | `MONGODB_URI` 直插 `workgroupmembers` + `sessions` | API-WGC5 / API-WGWT1 / T-MIG33 |
| F5 | 越界成员（`worktreePath` 指向作用域外） | `MONGODB_URI` 直改成员行 | API-WGWT4 |
| F6 | 已归档工作组 | `archiveWorkgroup` | API-WGAR2 |
| F7 | 离线控制器工作组 | fake 断开（或不注册） | API-WGH3 / API-WGAR4 |
| F8 | 清理失败成员（`worktreeCleanupState=FAILED` + `cleanupError`） | fake 对 `git:worktree:remove`/`fs:remove-dir` 双 failure | API-WGWT3/5 |

> 通用约定：MCP relay 调用经 fake controller 主 WebSocket 按 `mcpEndpoint.token`（`acp:start` 载荷捕获）
> 转发 `agent-workgroup-orchestrator-tools`；结果 `isError:true` 时 `content[0].text` 为 `JSON.stringify({code,message,...})`。

## 4. 用例清单与断言

> 断言口径：错误 code/文案**逐字**比对（白名单）；破坏性顺序断言「`acp:stop` 事件先于 `git:worktree:remove` 事件」。
> 计数类断言以 DB（`MONGODB_URI`）为准，GraphQL 回读为辅。

### 4.1 编排检索（API-WGH*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGH1 | `harness_list` 可用清单 | fake 应答 `acp:check`（opencode + kimi_code，其中一项 `available:false`）→ orchestrator 会话调 `harness_list` | 成功（isError=false）；`harnesses` 仅含 `available:true` 项；**未新建任何会话**（sessions 计数不变） |
| API-WGH2 | `harness_options` 清单与默认值 | fake 写入 `acp:options`（modes 2 / models 2 / currentModeId/currentModelId）→ 调 `harness_options(harness:'opencode')` | 返回 modes/models 全量；`defaultModeId`/`defaultModelId` 与 current 值一致 |
| API-WGH3 | 探测失败可重试（不返回空列表） | ① `harness_list`：fake 不应答 `acp:check`；② `harness_options`：fake 不应答 `acp:probe-options` | 两者均 `isError:true`、`code=HARNESS_OPTIONS_UNAVAILABLE`、message 含可重试语义；**`harness_list` 响应不得为 `{harnesses:[]}` 成功形态** |
| API-WGH4 | 权限与作用域 | 普通成员会话调两工具；无 workgroup scope 的普通会话调用 | 两者 relay 层均未装配编排工具 → `SERVER_NOT_FOUND`（`Server not assembled in this session`）；handler 内 `FORBIDDEN` / `SCOPE_REQUIRED` 由 agent-api 单测覆盖 |
| API-WGH5 | 未知 harness | `harness_options(harness:'nope')` | `code=HARNESS_NOT_AVAILABLE` 且 JSON 含 `availableHarnesses` 数组（与 API-WGH1 清单一致） |

### 4.2 成员配置快照（API-WGC*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGC1 | 三项全有/全无 | ① 只传 `acp_server_type`；② 传两项；③ 三项全传；④ 全不传 | ①② `INVALID_PARAMS` 且 **DB 成员行数不变**（无半成品）；③④ 成功；③ `workgroupmembers.agentConfig` 三项落库冻结；④ 行 `agentConfig` 缺省 |
| API-WGC2 | 覆盖 harness 实际生效 | 组默认 opencode，成员 B 覆盖 `acp_server_type='kimi_code'` → 创建 | fake 捕获该成员会话 `acp:start` 载荷 `serverType='kimi_code'`（**与组默认不同**）；GraphQL `workgroup(id).members[].agentConfig.acpServerType='kimi_code'` |
| API-WGC3 | 模式/模型留空取默认 | 覆盖 `acp_server_type` + `mode_id=''` + `model_id=''` | 创建成功；`acp:start` 载荷不带 mode/model 覆盖字段；快照落库为 `''`（透出一致） |
| API-WGC4 | 不可用项硬拒绝 | ① `acp_server_type='nope'`；② `mode_id` 不在清单；③ `model_id` 不在清单（fake 写入非空清单） | ① `HARNESS_NOT_AVAILABLE`+`availableHarnesses`；② `MODE_NOT_AVAILABLE`+`availableModes`；③ `MODEL_NOT_AVAILABLE`+`availableModels`；**三种均无新成员行** |
| API-WGC5 | 存量成员「继承」回退 | F4 存量成员（无快照）→ GraphQL `workgroup` 查询 | `members[].agentConfig == null`；（展示口径由前端「继承」徽标承载） |
| API-WGC6 | 清单为空豁免 | fake 探测返回空选项（`probedAt:null` 经 `harness_options` 为错误）——经 `role_create` 传非空 `mode_id` 且该 harness 清单为空 | **跳过 mode/model 命中校验**、创建成功（PRD「兼容探测不到清单的 harness」）；`acp_server_type` 仍必须在 `harness_list` 内 |

### 4.3 Worktree 清理（API-WGWT*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWT1 | 列表与存量补登记 | F1+F2+F3（含一个 DESTROYED 成员）+ F4 → `workgroupWorktrees(id)` | 行含已销毁成员；行含 `memberSlug/kind/memberState/sessionStatus/acpServerType/分支/路径/cleanupState`；F4 行 `worktreePath` 已从 Session **自动补登记**（DB 成员行同步回写）；HUMAN 不出行；无 worktree 成员不出行（空态可由全新组验证「暂无 worktree」） |
| API-WGWT2 | 单个销毁·先停后删 | 活跃成员（会话 running）→ `destroyWorkgroupWorktree(id, memberId)` | 事件序列 `acp:stop` **先于** `git:worktree:remove`（载荷含 `force:true`）；结果 `destroyed=1`；行 `cleanupState=REMOVED` + `removedAt` 非空；**Session 文档保留**（`session(id)` 可只读回查、`status=ended`） |
| API-WGWT3 | 批量销毁·统计与独立性 | F8 + 正常成员各 1 → `destroyWorkgroupWorktrees(id)`（fake：一成功一失败且 `fs:remove-dir` 亦失败） | 返回 `{destroyed:1, failed:1, skipped:0, rejected:0}` 且 `results` 两项独立（成功项不被失败项拖累）；失败项 `cleanupState=FAILED` + `cleanupError` 非空（「待清理」）；随后重试该项（fake 转成功）→ `REMOVED` |
| API-WGWT4 | 越界拒绝 | F5（`worktreePath` 越界）→ 单个/批量销毁 | 单个：错误文案逐字 `worktree path is not managed by this workspace`（MCP 形态 `code=WORKTREE_PATH_INVALID`）；**`cleanupState` 保持原值不变**（不标 FAILED）；fake 未收到 `git:worktree:remove`。批量：越界项计入 `rejected`（**不冒充可重试的 `failed`**）、`results[].rejected=true` 且 `error` 为越界文案；状态不变、零命令 |
| API-WGWT5 | 幂等与跳过 | ① 对 `REMOVED` 行再销毁；② 批量中混入 `REMOVED`/`PENDING` 行 | ① `skipped=true` 不报错、状态不变；② 批量 `skipped` 计数正确，跳过项无命令下发 |
| API-WGWT6 | 无 worktree 成员 | `destroyWorkgroupWorktree` 指向无 `worktreePath` 的成员（或 HUMAN 的 memberId） | 幂等跳过（HUMAN → `INVALID_PARAMS` 或不出行口径二选一，按契约 §3.1.4 注释落地并断言）；不发命令 |
| API-WGWT7 | 目录不存在视为成功 | fake `git:worktree:remove` 回「目录不存在」类失败但 `fs:remove-dir` 成功（或 remove 直接成功） | 终态 `REMOVED`（幂等语义：不存在 = 已清理） |
| API-WGWT8 | 归档后可清理 | F6（已归档组）→ `destroyWorkgroupWorktrees` | **允许执行**并成功清理（归档不锁清理）；已删除（软删）组 → 拒绝（错误文案按契约白名单） |
| API-WGWT9 | 跨用户隔离 | 用户 B（非工作区成员）→ `workgroupWorktrees` / `destroyWorkgroupWorktree(s)` / `archiveWorkgroup` / `deleteWorkgroup` | 列表 `[]`、`workgroup(id)=null`；四个写入口统一 `工作组不存在或无权限`（不泄露存在性）、fake 零命令、归属者状态不变 |

### 4.4 归档过滤与联动（API-WGAR*）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGAR1 | `workgroups(archived)` 三档 | 建 2 活跃 + 归档 1 → 分别查无参 / `archived:false` / `archived:true` | 无参 = 3（**兼容现状全量**）；false = 2；true = 1；软删组三档均不出现 |
| API-WGAR2 | 已归档只读 | F6 → `sendWorkgroupMessage` | 拒绝（`INVALID_STATE` 逐字，与现状口径一致）；`workgroup` 查询正常只读回看（messages 可读） |
| API-WGAR3 | 归档联动 `destroyWorktrees` | 含 2 个 worktree 的组：① `archiveWorkgroup(id, true)`；② 另一组 `archiveWorkgroup(id, false)` | ① 组 `ARCHIVED` + 两行 `REMOVED` + fake 收到 2 次 `git:worktree:remove{force:true}`；② 组 `ARCHIVED` + 两行保持 `NONE`（保留可后续清理）→ 随后 `destroyWorkgroupWorktrees` 可补清理 |
| API-WGAR4 | 失败不阻塞归档（离线） | F7（控制器离线）+ 2 worktree → `archiveWorkgroup(id, true)` | **归档成功**（`status=ARCHIVED`）；两行 `FAILED` + `cleanupError`（「待清理」）；控制器恢复后 `destroyWorkgroupWorktrees` 重试 → `REMOVED` |
| API-WGAR5 | `deleteWorkgroup` 缺省清理 | ① `deleteWorkgroup(id)`（不传参）；② `deleteWorkgroup(id, false)` | ① 软删且 **DB 成员行 `cleanupState=REMOVED`** + fake 收到 `git:worktree:remove`（缺省 true，读不到不等于已清理）；② 软删且行保持 `NONE` 且零命令；两组 `workgroups` 三档查询均不再出现（软删过滤） |
| API-WGAR6 | 归档幂等 | 对已归档组再次 `archiveWorkgroup(id, true)` | 幂等成功；`REMOVED` 行跳过不重复命令（`skipped`） |

### 4.5 迁移 033（T-MIG33*，真库）

| ID | 场景 | 断言 |
|---|---|---|
| T-MIG331 | 缺省归一 | 直插无 `worktreeCleanupState` 行 → 执行 033 → 全部补 `'NONE'` |
| T-MIG332 | sessionId 补登记 | F4 形态（sessionId 指向带 worktree 的 Session）→ 行 `worktreePath/worktreeBranch` 回写与 Session 一致 |
| T-MIG333 | 幂等 | 重复执行 033 → 行数/字段零变化（无重复回写、无误清） |

### 4.6 回归（既有套件全量）

`workgroup.test.ts`（API-WG1~5、API-WGO1~2）、`worktree.test.ts`（A1~A10）、`service.test.ts`（T-WG1~8、T-WGO1~12）、
`handler.test.ts`（T-WGMCP1~11 + 新增 T-WGMCP12~16）、`graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1 扩展）、
`tests/e2e` E2E-WG1~6 / E2E-WGO1~4 —— 全绿为零回归证明。

## 5. 失败判定

1. **断言失败即用例失败**：错误 code/文案逐字不匹配、统计数字不匹配、命令顺序颠倒（先删后停）、
   「拒绝却改了状态」均判红（对应 D-Q5：越界必须「拒绝且状态不变」）。
2. **超时即失败**：MCP relay / 结果键轮询超上限未回执 → 失败并输出 fake 收到的命令序列（留证）。
3. **禁止静默跳过**：核心用例（API-WGC2 / API-WGWT2 / API-WGAR3 / API-WGAR4）不允许 skip；
   其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
4. **假失败甄别**：fake controller 引入 `startDelayMs` 变体复跑时序类用例（API-WGWT2）确认非竞态假绿/假红；
   E2E 与 API 串行执行（禁并行）。
5. **幂等类用例**以「第二次调用零命令下发 + 状态不变」为通过条件，不以返回值唯一判定。
6. **失败留证**：任一用例失败时输出该用例的 fake 命令序列与相关成员行快照（`cleanupState/agentConfig/worktreePath`）。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | qa §3.1 / contract §3.2.1~3.2.2 |
| §4.2 | qa §3.2 / contract §3.2.3 |
| §4.3 | qa §3.4 / backend §5.1.2 |
| §4.4 | qa §3.3~3.4 / contract §3.1.3~3.1.5 |
| §4.5 | backend §4.2 / infra §3.3 |
| §4.6 | qa §3.5 |

## 7. 相关文档

- [契约] [[proposal-workgroup-optimization-contract.md]]、`contracts/workgroup.graphql`
- [方案] proposal-workgroup-optimization-{backend,frontend,infra,qa}.md
- [测试规范] `tests/api/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls）
- [领域模型] `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（错误文案逐字表）
