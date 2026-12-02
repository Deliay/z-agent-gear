---
description: 修复测试项目验收报告（2026-12-02）：阶段 1 单元测试基线 + 阶段 2 API 集成测试结果与问题清单
type: Permanent
---

# 修复测试项目 验收报告

> **状态**: 阶段 1（单元测试基线）已完成，7 个项目全绿（7743 passed / 1 skipped / 0 failed）；阶段 2（API 集成测试）基线 981 passed / 31 failed / 31 skipped，经 PR #699 修复并在新 Aspire 实例上最终全量复跑为 **1025 passed / 4 failed / 14 skipped**，原 31 个失败全部消除；剩余 4 项为 RabbitMQ 2、KIMI_CODE 1、admin-api Redis 重连策略待复核 1。阶段 3（E2E）已执行：typecheck 通过，**smoke 24 passed / 1 failed**，失败为 `cloud-host` smoke 的导航选择器过时（测试代码缺陷），按门禁停止全量，待修复后重跑 smoke。

## 关联信息

| 项目 | 内容 |
|------|------|
| 关联 PR | 阶段 1：[#697](https://github.com/Deliay/z-agent-gear/pull/697)（已合并）；阶段 2 报告：[#698](https://github.com/Deliay/z-agent-gear/pull/698)；阶段 2 测试修复：[#699](https://github.com/Deliay/z-agent-gear/pull/699)；阶段 3 报告：[#701](https://github.com/Deliay/z-agent-gear/pull/701) |
| 报告分支 | 阶段 1：`docs/20261202-test-fix-acceptance-report`；阶段 2：`test/api-stage2-baseline`；复验对象：`fix/api-stage2-tests`；阶段 3：`test/e2e-baseline` |
| 基线分支 / commit | `main` @ `def72cac`（阶段 1）/ `main` @ `b2ac3c08`（阶段 2 起始）/ `fix/api-stage2-tests` @ `07544602`（复验）/ `main` @ `742d8bc3`（阶段 2 最终）/ `main` @ `bbcc8eda`（阶段 3 E2E 起始） |
| 验收日期 | 2026-12-02 |
| 工作目录 | `/home/worker/workspace/Deliay/z-agent-gear` |
| 验证范围 | 阶段 1：各项目单元测试；阶段 2：`tests/api` 集成测试；阶段 3：E2E smoke（24 passed / 1 failed，全量未执行） |

## 关联文档

- 本轮为测试基线验收，**无**对应 PRD / 技术方案 / 实现方案文档。
- 规范依据：[`docs/engineering/acceptance/AGENTS.md`](AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)、[`docs/engineering/frontend-testing-architecture.md`](../frontend-testing-architecture.md)。
- 阶段 2 / 3 测试说明：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`tests/e2e/AGENTS.md`](../../../tests/e2e/AGENTS.md)。

## 环境信息

| 项 | 值 |
|----|----|
| OS | Linux 7.2.11-arch1-1 |
| Node.js | v22.23.3 |
| pnpm | 12.16.1 |
| Vitest | 4.1.7 / 4.1.11 / 4.1.12（各项目并存，逐项目版本见下表） |
| 执行方式 | 逐项目串行执行，单项目超时上限 10 分钟 |
| 依赖状态 | 各项目 `node_modules` 已存在，未做全量重装 |

## 阶段 1：单元测试结果

### 汇总表

| # | 项目 | 命令 | Vitest | 测试文件 | 用例 | 结果 | 耗时（Vitest / 墙钟） |
|---|------|------|--------|----------|------|------|------------------------|
| 1 | `servers/admin-api` | `pnpm test` | 4.1.11 | 106 通过 / 1 跳过（共 107） | 1021 通过 / 1 跳过（共 1022） | ✅ | 9.52s / ≈10s |
| 2 | `servers/agent-api` | `pnpm test` | 4.1.12 | 219 通过 | 2903 通过 | ✅ | 14.95s / 16s |
| 3 | `servers/cloud-controller` | `pnpm test` | 4.1.12 | 37 通过 | 454 通过 | ✅ | 8.90s / 9s |
| 4 | `servers/controller-api` | `pnpm test` | 4.1.7 | 28 通过 | 398 通过 | ✅ | 93.29s / 94s |
| 5 | `packages/agent-controller` | `pnpm test` | 4.1.7 | 63 通过 | 797 通过 | ✅ | 4.35s / 4s |
| 6 | `apps/admin-web` | `pnpm run test:unit` | 4.1.11 | 43 通过 | 334 通过 | ✅ | 5.44s / 6s |
| 7 | `apps/agent-web` | `pnpm run test:unit` | 4.1.11 | 217 通过 | 1836 通过 | ✅ | 22.84s / 24s |
| — | **合计** | — | — | **713 通过 / 1 跳过** | **7743 通过 / 1 跳过** | **✅ 全绿** | — |

> 说明：`apps/*-web` 本阶段仅执行 `test:unit`（Vitest `unit` project），未运行 `browser` project；`tests/api`、`tests/e2e` 依赖 Aspire 编排服务，本阶段不执行。

### 失败用例清单

**无失败用例。** 所有项目 `pnpm test` / `pnpm run test:unit` 退出码均为 `0`。

### 唯一跳过项

| 项目 | 文件 | 用例 | 跳过原因 |
|------|------|------|----------|
| `servers/admin-api` | `src/services/billing/mq/rabbitmq.integration.test.ts` | `outbox 事件 → topic exchange → 计量队列可消费（幂等 eventId 透传）`（套件：`RabbitMQ 计费链路（真实 broker）`） | 条件跳过：未设置 **`RABBITMQ_TEST_URL`**（源码读取 `process.env.RABBITMQ_TEST_URL`，见该文件第 13/15 行），`describe.skip` 生效 |

初步判断：**环境/配置问题**。该用例需要真实 RabbitMQ broker，本地单测环境未提供该依赖；不属于产品代码缺陷，也不是测试代码缺陷。建议在 CI 或具备 broker 的环境中设置 `RABBITMQ_TEST_URL` 后单独执行。

## 问题性质初步判断

本阶段未发现失败用例，因此不存在需要区分「测试代码问题」与「产品代码缺陷」的失败项。以下为观察记录：

| 观察项 | 性质 | 说明 |
|--------|------|------|
| `rabbitmq.integration.test.ts` 跳过 | 环境/依赖 | 未配置 `RABBITMQ_TEST_URL`，条件跳过属预期行为 |
| `admin-api` 测试日志存在大量 `[billing] spec snapshot check failed` / `CastError` warn | 测试夹具噪音（非失败） | 来自使用 `container-1` 等非 ObjectId 字符串的测试夹具，断言仍通过；不影响基线结论 |
| `admin-api` 日志出现 `INTERNAL_API_TOKEN is not configured` / `ECONNREFUSED` | 测试夹具预期错误路径 | 属于负向用例的预期日志输出，对应用例通过 |
| `controller-api` 单测耗时 93s | 观察项 | 明显高于其他项目（多数用例涉及超时/定时逻辑），暂不视为问题；后续可关注是否有可缩短的固定等待 |

## 阶段 1 结论

- 7 个项目单元测试基线全部通过，共 **7743 passed / 1 skipped / 0 failed**。
- 无环境或依赖缺失导致的失败；唯一跳过项为需要真实 RabbitMQ 的条件用例。
- 未修改任何源码；本次提交仅修正验收报告文档。
- 评审方已独立复跑 7 个项目，数字与本报告一致；PR 内容仅含文档，无测试/配置/源码改动。

## 阶段 2：API 集成测试结果

### 执行环境与命令

- 服务由编排者从当前工作区启动（Aspire），未重启/停止：`agent-api`、`admin-api`、`controller-api`、`cloud-controller` 健康检查均 200。
- 端口：`agent-api` 10001、`admin-api` 10003、`controller-api` 34837、`cloud-controller` 10004。
- 环境变量键（仅列键名，值不落文档）：`API_URL`、`ADMIN_API_URL`、`CONTROLLER_API_URL`、`CLOUD_CONTROLLER_URL`、`INTERNAL_API_TOKEN`、`CLOUD_CONTROLLER_INTERNAL_TOKEN`、`ADMIN_INITIAL_PASSWORD`、`EVENT_CALLBACK_TOKEN`、`GITHUB_WEBHOOK_SECRET`、`MONGODB_URI`、`REDIS_URL`、`NODE_TLS_REJECT_UNAUTHORIZED`、`HARNESS_ENABLED=true`。
- **未设置 `GITHUB_API_BASE`**：当前运行的 agent-api 出站指向真实 GitHub，若测试进程指向本地 mock 会产生假失败；GitHub mock 套件本轮按条件跳过，待编排者重启 agent-api 指向 mock 后单独补跑。
- 运行命令：`pnpm --dir tests/api test`（串行，`fileParallelism: false`；日志 `/tmp/opencode/api-stage2.log`）。

### 结果汇总

| 指标 | 数值 |
|------|------|
| 退出码 | `1`（存在失败） |
| 测试文件 | 67 通过 / 16 失败 / 2 跳过（共 85） |
| 用例 | 981 通过 / 31 失败 / 31 跳过（共 1043） |
| Vitest Duration | 884.56s（约 14.7 分钟） |
| 套件级额外错误 | 1 个（`session-content-preview.test.ts` 的 `beforeAll` TypeError，导致该文件 6 个用例跳过，Vitest 未计入 31 个 failed tests） |

> 说明：`tests/api` 共 91 个 `*.test.ts`，其中 6 个 `acp-real-*` 不在默认 `pnpm test` 范围；实际调度 85 个文件，与汇总一致。

### 失败文件分布

| 文件 | 用例（失败/跳过） | 耗时 |
|------|------------------|------|
| `src/agent-api/workspace.test.ts` | 2 failed | 16.4s |
| `src/agent-api/session.test.ts` | 4 failed | 66.5s |
| `src/agent-api/custom-mcp.test.ts` | 3 failed | 1.9s |
| `src/agent-api/cloud-host.test.ts` | 3 failed / 1 skipped | 14.3s |
| `src/agent-api/harness-login.test.ts` | 3 failed | 15.8s |
| `src/agent-api/auth-oauth.test.ts` | 2 failed | 4.3s |
| `src/agent-api/workflow-continuation.test.ts` | 2 failed | 4.8s |
| `src/agent-api/workflow-manual-fail.test.ts` | 3 failed | 2.7s |
| `src/agent-api/home.test.ts` | 1 failed | 8.0s |
| `src/agent-api/github.test.ts` | 1 failed | 2.0s |
| `src/agent-api/cloud-storage-archive-optimization.test.ts` | 1 failed | 1.2s |
| `src/agent-api/custom-tool.test.ts` | 1 failed | 0.3s |
| `src/agent-api/session-content-preview.test.ts` | 文件级 beforeAll 错误（6 skipped） | 0.2s |
| `src/admin-api/billing.test.ts` | 2 failed | 80.6s |
| `src/cloud-controller/internal-api.test.ts` | 1 failed | 1.8s |
| `src/controller-api/acp-websocket.test.ts` | 2 failed | 10.1s |

### 失败用例清单与初步分类

> 分类口径：**测试代码缺陷** = 断言/常量/夹具与当前产品契约不一致；**测试夹具与隔离** = 依赖执行顺序、共享 DB 状态或夹具构造不完整，需复跑/复核；**环境约束** = 依赖缺失或外部资源不稳定，非产品逻辑缺陷。

| # | 文件:用例 | 关键错误摘要 | 分类 | 修复归属 |
|---|-----------|--------------|------|----------|
| 1 | `agent-api/workspace.test.ts: should include workspaces from previous tests` | `expected 0 to be >= 1`（依赖前序用例创建的工作区） | 测试夹具与隔离 | developer-测试 |
| 2 | `agent-api/workspace.test.ts: T-WSF1 workspaces 过滤矩阵` | 裸 `insertOne` 未写 `resourceWorkspaceId`，被 CloudHost 的 `applyWorkspaceScope(resourceWorkspaceId)` 过滤；产品 `controller.ts:29-45` 已按 `deletedAt` 过滤 | 测试夹具与隔离 | developer-测试 |
| 3 | `agent-api/session.test.ts: setSessionConfigOption...idling` | `expected true to be 'true'`（布尔配置项已按 D1 转 boolean 下发） | 测试代码缺陷 | developer-测试 |
| 4 | `agent-api/session.test.ts: T-API-MCP2` | `serverNames` 多出 `agent-gateway-tools`、`agent-workgroup-tools` | 测试代码缺陷 | developer-测试 |
| 5 | `agent-api/session.test.ts: T-API-MCP3` | 同上 | 测试代码缺陷 | developer-测试 |
| 6 | `agent-api/session.test.ts: T-API-MCP4` | 同上 | 测试代码缺陷 | developer-测试 |
| 7 | `agent-api/custom-mcp.test.ts: T-CF1` | `PLATFORM_MCP_SERVER_NAMES` 未含新增平台 MCP 服务 | 测试代码缺陷 | developer-测试 |
| 8 | `agent-api/custom-mcp.test.ts: T-CF4` | 同上 | 测试代码缺陷 | developer-测试 |
| 9 | `agent-api/custom-mcp.test.ts: T-CF3` | 同上 | 测试代码缺陷 | developer-测试 |
| 10 | `agent-api/cloud-host.test.ts: T-CH-API-K1` | `expected '2.17.1' to be '2.12.0'`（基线已升至 2.17.1） | 测试代码缺陷 | developer-测试 |
| 11 | `agent-api/cloud-host.test.ts: T-DS-API2/T-DS-API3` | 同上 | 测试代码缺陷 | developer-测试 |
| 12 | `agent-api/cloud-host.test.ts: T-UPG-API3` | 缓存 miss 时产品会抓取 registry 得 `2.27.0`，用例仍期望 `null` | 测试代码缺陷 | developer-测试 |
| 13 | `cloud-controller/internal-api.test.ts: T-IC-HARNESS2` | `expected '2.17.1' to be '2.12.0'` | 测试代码缺陷 | developer-测试 |
| 14 | `agent-api/harness-login.test.ts: T-HL-API9` | `expected '2.17.1' to be '2.12.0'` | 测试代码缺陷 | developer-测试 |
| 15 | `agent-api/harness-login.test.ts: T-HGL` | settings 源登录后 `harness_login_requeue` 待办为 8（期望 0），历史待办未隔离 | 测试夹具与隔离 | developer-测试 |
| 16 | `agent-api/harness-login.test.ts: T-HGG-CLOUD` | `expected 'UNKNOWN' to be 'LOGGED_IN'`（环境无真实 KIMI_CODE harness） | 环境约束 | orchestrator-环境 |
| 17 | `agent-api/auth-oauth.test.ts: T-OA-API1` | DB `providerId` 为 ObjectId，用例按 string 断言 | 测试代码缺陷 | developer-测试 |
| 18 | `agent-api/auth-oauth.test.ts: T-OA-API9` | admin-api `createAdminBindTicket` 报 `Connection is closed.`（ioredis） | 环境约束（Redis 不稳定） | orchestrator-环境 |
| 19 | `agent-api/workflow-continuation.test.ts: T-WFC2` | `existingWorktreePath does not belong to this workspace` | 待复核（产品校验/夹具） | developer-产品 |
| 20 | `agent-api/workflow-continuation.test.ts: T-WFC3` | 期望「当前可用，无需接续」，实际先报「Harness 映射必须覆盖…」 | 待复核（校验顺序变更） | developer-产品 |
| 21 | `controller-api/acp-websocket.test.ts: mcpEndpoint serverNames` | 实际含 7 个平台 MCP 服务，期望仅 1 个 | 测试代码缺陷 | developer-测试 |
| 22 | `controller-api/acp-websocket.test.ts: acp:set-config-option` | `expected true to be 'true'` | 测试代码缺陷 | developer-测试 |
| 23 | `admin-api/billing.test.ts: API-AB1` | 40s 内未等到 `refId` 对应 invoice（outbox 未消费） | 环境约束（RabbitMQ 不可用） | orchestrator-环境 |
| 24 | `admin-api/billing.test.ts: API-AB2` | 同上 | 环境约束（RabbitMQ 不可用） | orchestrator-环境 |
| 25 | `agent-api/home.test.ts: T-H1` | `workspaceContext.myWorkspaces` 不含当前工作区 | 待复核（疑似产品聚合/租户规则） | developer-产品 |
| 26 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API1` | GraphQL `Cannot query field "retryPhase" on type "WorkflowNode"` | 测试代码缺陷 | developer-测试 |
| 27 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API2` | 同上 | 测试代码缺陷 | developer-测试 |
| 28 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API3` | 同上 | 测试代码缺陷 | developer-测试 |
| 29 | `agent-api/github.test.ts: T-IC-API2` | 用例仅在测试进程未设 `GITHUB_API_BASE` 时断言 `unset`（`github.test.ts:460-464`），未考虑被测服务已配 bot 凭据 → 返回 `agent_only` | 测试代码缺陷 | developer-测试 |
| 30 | `agent-api/cloud-storage-archive-optimization.test.ts: API-CSO2` | `storage is restoring`（直写 IDLE 未清理 `currentRestore`） | 测试夹具与隔离 | developer-测试 |
| 31 | `agent-api/custom-tool.test.ts: 跨工作区不可见` | `personal tenant cannot create workspaces`；个人租户禁建工作区是显式规则（`resolvers/workspace.ts:15`），应换租户类型 | 测试夹具与隔离 | developer-测试 |
| 32 | `agent-api/session-content-preview.test.ts`（beforeAll） | `Cannot read properties of null (reading 'createControllerKey')`，疑与 Redis 连接中断相关 | 环境约束（疑似，待复跑） | orchestrator-环境 |

> 注 1：表中 32 条含 1 条文件级 `beforeAll` 错误；Vitest 统计的 failed tests 为 31。
> 注 2：T-WFC3 保留「待复核」。校验顺序依据 `docs/engineering/plan/20261114-feat-workflow-instance-continuation.md`：第 193 行「实现步骤（严格按序，任一校验失败即整体拒绝、实例零改动）」；第 195 行「读取与状态门」、第 196 行「不可用门 … 否则 `工作流实例当前可用，无需接续`」、第 199 行「Harness 映射校验 … `Harness 映射必须恰好覆盖全部未完成 AI 节点`」。按提案顺序，不可用门应先于映射校验命中。

### 失败分类统计

| 分类 | 数量 | 说明 |
|------|------|------|
| 测试代码缺陷 | 19 | 版本基线 2.12.0→2.17.1、平台 MCP 清单、boolean 配置值、GraphQL 字段/类型、registry 抓取行为、GitHub 出站断言等 |
| 测试夹具与隔离 | 5 | 依赖前序用例/共享状态、直写夹具缺 `resourceWorkspaceId`/未清 `currentRestore`、个人租户建工作区 |
| 环境约束 | 4 | RabbitMQ 不可用（2）、Redis 连接中断（1）、KIMI_CODE 探测环境（1） |
| 待复核（疑似产品/规则变更） | 3 | 云电脑软删工作区过滤、WFC2/WFC3 校验、home 聚合 |
| **合计（failed tests）** | **31** | 另有 1 个文件级 beforeAll 错误（环境疑似，单列） |

### 阶段 2 结论

- API 集成测试基线为 **981 passed / 31 failed / 31 skipped**，无卡死；最长文件 80.6s，整体 14.7 分钟。
- 约 **61% 的失败（19/31）为测试代码期望过期**，主要集中在两类近期产品演进：`agentGearMinVersion` 基线升至 2.17.1、平台 MCP 新增 `agent-gateway-tools` / `agent-workgroup-tools`。
- 2 个计费用例失败与 RabbitMQ 资源不可用直接相关，属环境约束；Redis 偶发 `Connection is closed` 影响 1 个 OAuth 用例和 1 个文件级 beforeAll，建议复跑确认。
- 3 个待复核项需 developer 结合产品契约确认是「产品缺陷」还是「测试需更新」：云电脑软删工作区过滤、WFC2/WFC3 校验、`homeOverview.workspaceContext.myWorkspaces`。
- 未修改任何源码或测试代码。

### 阶段 2 复验（PR #699）

- 复验分支：`fix/api-stage2-tests` @ `07544602`，PR [#699](https://github.com/Deliay/z-agent-gear/pull/699)（3 个 commit：`039a303e` / `4cb7f0c9` / `07544602`）。
- 复验时间：2026-12-02；使用更正后的 `REDIS_URL`（`rediss://:***@localhost:37251`），其余 env 与阶段 2 基线一致，仍未设置 `GITHUB_API_BASE`。
- 命令：`pnpm --dir tests/api test -- <受影响文件列表>`；实际 Vitest 仍调度了全部 85 个文件（过滤参数未生效），因此本轮等效于**全量复跑**，日志 `/tmp/opencode/api-stage2-reverify.log`。
- 结果（EXIT=1）：**1006 passed / 12 failed / 25 skipped**（共 1043）；测试文件 77 通过 / 6 失败 / 2 跳过（共 85）；Duration 900.84s。

| 仍失败用例 | 错误摘要 | 分类 |
|------------|----------|------|
| `admin-api/billing.test.ts: API-AB1` | 40s 未等到 invoice，outbox 未消费 | 环境约束（RabbitMQ 不可用） |
| `admin-api/billing.test.ts: API-AB2` | 同上 | 环境约束（RabbitMQ 不可用） |
| `controller-api/websocket.test.ts: T-ST12` | 测试侧 ioredis `Connection is closed.` | 环境约束（Redis 连接中断） |
| `controller-api/websocket.test.ts: T-ST15` | 同上 | 环境约束（Redis 连接中断） |
| `agent-api/auth-oauth.test.ts: T-OA-API9` | admin-api ioredis `Connection is closed.` | 环境约束（Redis 连接中断） |
| `agent-api/cloud-host.test.ts: T-UPG-API2` | 测试侧 ioredis `Connection is closed.` | 环境约束（Redis 连接中断） |
| `agent-api/cloud-host.test.ts: T-UPG-API3` | 同上 | 环境约束（Redis 连接中断） |
| `agent-api/harness-login.test.ts: T-HGG-CLOUD` | `UNKNOWN` ≠ `LOGGED_IN`（无真实 KIMI_CODE harness） | 环境约束 |
| `agent-api/workflow-interrupt-retry.test.ts: T-WFIR2` | 测试侧 ioredis `Connection is closed.` | 环境约束（Redis 连接中断） |
| `agent-api/workflow-interrupt-retry.test.ts: T-WFIR2b` | 同上 | 环境约束（Redis 连接中断） |
| `agent-api/workflow-interrupt-retry.test.ts: T-WFIR3` | 同上 | 环境约束（Redis 连接中断） |
| `agent-api/workflow-interrupt-retry.test.ts: T-WFIR4` | 同上 | 环境约束（Redis 连接中断） |

> **更正（2026-12-02 最终复跑）**：上表 9 项 Redis 失败并非「长套件连接关闭」，而是本轮复验使用的 `REDIS_URL` 密码大小写笔误（错误变体第 12–14 位 `mXv`，正确为 `MvX`）。developer 已用正确密码在**新 Aspire 实例**实测：`websocket` / `workflow-interrupt-retry` / `cloud-host` 共 18 passed，全部转绿。最终全量结果见下一节。

复验结论：

- 原 31 个失败中，**19 个测试代码缺陷、5 个测试夹具与隔离、3 个待复核项已全部消除**（其中 developer 所称 C 类 5 例 = 2 个夹具 + 3 个待复核：T-WSF1、custom-tool、WFC2/WFC3、home），均按语义订正后通过，**非产品缺陷**。
- **代码层与测试层失败归零**；本轮 12 个失败均可归为环境/配置（其后 9 项已由正确密码消除）。
- 该轮遗留的 12 项中：RabbitMQ 不可用（2）、Redis 密码笔误（9）、无真实 KIMI_CODE harness（1）。

### 阶段 2 最终验收（新 Aspire 实例）

- 重新执行 `aspire stop --all` 后，以正确参数重启（`Parameters__*` 四个 token/password 参数 + `GITHUB_API_BASE=http://127.0.0.1:19418`），四个服务均 Healthy。
- 新实例端口：`agent-api` 10001、`admin-api` 10003、`controller-api` **45963**、`cloud-controller` 10004；`agent-web` **43073**、`admin-web` **42537**；`mongodb` **40179**、`redis` **42983**。
- 测试 env：在上述端口基础上使用正确 `REDIS_URL=rediss://:***@localhost:42983`、`MONGODB_URI=...40179...&tlsAllowInvalidCertificates=true`，并启用 `GITHUB_API_BASE=http://127.0.0.1:19418`（GitHub mock 套件本轮参与）。
- 命令：`pnpm --dir tests/api test`（串行，日志 `/tmp/opencode/api-final.log`）。
- 结果（EXIT=1）：**1025 passed / 4 failed / 14 skipped**（共 1043）；文件 82 通过 / 3 失败（共 85）；Duration 933.79s。

| 仍失败用例 | 错误摘要 | 分类 |
|------------|----------|------|
| `admin-api/billing.test.ts: API-AB1` | 40s 未等到 invoice，outbox 未消费 | 环境约束（RabbitMQ `FailedToStart`） |
| `admin-api/billing.test.ts: API-AB2` | 同上 | 环境约束（RabbitMQ `FailedToStart`） |
| `agent-api/harness-login.test.ts: T-HGG-CLOUD` | `UNKNOWN` ≠ `LOGGED_IN`（无真实 KIMI_CODE harness） | 环境约束 |
| `agent-api/auth-oauth.test.ts: T-OA-API9` | admin-api `createAdminBindTicket` 报 `Connection is closed.` | 待复核（admin-api Redis 重连策略） |

最终结论：

- **代码/测试修复目标达成**：原 31 个失败全部消除，GitHub mock 套件参与后仍无代码层失败。
- 剩余 4 项中 3 项为明确环境约束（RabbitMQ 2 + KIMI 1）；`T-OA-API9` 定位为 **admin-api / agent-api / controller-api 三处同款 Redis 重连缺陷**（`middleware/redis.ts`: `retryStrategy` 在 `times > 3` 时 `return null`，Redis 启动未就绪或瞬断超过约 1.2s 后该进程 Redis 能力长期不可用，直到重启），属**产品健壮性待评估**，非测试缺陷；影响面分别为 OAuth 一次性票据、会话命令/版本缓存、会话与控制器命令转发。
- **E2E 已具备启动条件**：`BASE_URL=http://localhost:43073`、`ADMIN_WEB_URL=http://localhost:42537`。

## 阶段 3：E2E 测试结果

### 执行环境

- 复用阶段 2 最终实例（未重启 Aspire）：`BASE_URL=http://localhost:43073`（agent-web）、`ADMIN_WEB_URL=http://localhost:42537`（admin-web）、`API_URL=http://localhost:10001/graphql`、`ADMIN_API_URL=http://localhost:10003/graphql`、`CONTROLLER_API_URL=http://localhost:45963`、`CLOUD_CONTROLLER_URL=http://localhost:10004`。
- 其余 env 键：`INTERNAL_API_TOKEN`、`ADMIN_INITIAL_PASSWORD`、`MONGODB_URI`（40179，含 `tlsAllowInvalidCertificates=true`）、`REDIS_URL`（42983，正确密码）、`NODE_TLS_REJECT_UNAUTHORIZED`、`HARNESS_ENABLED=true`、`EVENT_CALLBACK_TOKEN`、`GITHUB_WEBHOOK_SECRET`。
- 执行顺序严格按门禁：typecheck → smoke → 全量；**smoke 失败即停**，未运行 `isolated + serial` 全量。

### 结果汇总

| 步骤 | 命令 | 结果 | 耗时 |
|------|------|------|------|
| 类型检查 | `pnpm --dir tests/e2e run typecheck` | ✅ `tsc --noEmit` 退出码 0 | — |
| Smoke 门禁 | `pnpm --dir tests/e2e run test:smoke` | ❌ 24 passed / 1 failed（25） | 约 1.8 分钟 |
| 全量 E2E | `pnpm --dir tests/e2e test` | ⏸ 未执行（门禁失败即停） | — |

日志：`/tmp/opencode/e2e-smoke.log`。

### 失败用例

| # | 文件:用例 | 错误摘要 | 分类 | 修复归属 |
|---|-----------|----------|------|----------|
| 1 | `tests/e2e/src/cloud-host.spec.ts: E2E-39/41 收费详情展示且余额不足不前置禁用创建`（`[serial]` @smoke） | `TimeoutError: locator.getAttribute: Timeout 10000ms exceeded`，等待 `nav[aria-label="侧边栏导航"]` 内 `button` 名称 `/^主机/` | 测试代码缺陷（E2E 导航选择器过时） | developer-测试 |

### 失败分析与初步结论

- **根因**：`cloud-host.spec.ts` 的 `expandHosts()` 仍按旧信息架构在侧边栏内查找可折叠的「主机」分区；当前 agent-web 已改为「一级导航轨 + 侧边栏分区」结构——主机入口在导航轨的「聚焦主机与网关分区」按钮，侧边栏此时仅显示「会话 / 已归档」。
- **证据**：Playwright `error-context.md` 页面快照显示导航轨含 `button "聚焦主机与网关分区"`，而 `navigation "侧边栏导航"` 中无「主机」按钮：`tests/e2e/test-results/cloud-host-Cloud-Host-E2E-E2E-39-41-收费详情展示且余额不足不前置禁用创建-serial/error-context.md`。
- **截图**：`tests/e2e/playwright.config.ts` 未配置 `screenshot` / `trace`，本次仅生成 `error-context.md`，无 PNG 截图。
- **定性**：产品功能入口存在（导航轨可聚焦主机与网关），失败为 **E2E 测试代码未跟随导航改版更新选择器**，不是产品缺陷、也不是环境问题。
- **其余 24 个 smoke 用例全部通过**，覆盖登录、首页、知识库、权限提醒、会话归档、会话聊天、设置（控制器 / 自定义 MCP / Valut / 工作区 / LLM）、工作流、多租户工作区、后台登录 / 镜像 / 计费 / 模型配置 / 团队租户 / 租户开户等黄金路径。

### 阶段 3 结论

- 类型检查通过；smoke 功能路径 24/25 通过，唯一失败为测试选择器过时。
- 按「失败即停」门禁未执行全量 E2E，也未修改任何代码/测试/配置。
- **E2E 暂未达标**：需 developer 更新 `cloud-host.spec.ts` 的导航入口（改为点击导航轨「聚焦主机与网关分区」后再操作），重跑 smoke 全绿后，再执行 `isolated + serial` 全量。

## 下一步建议

1. **测试代码修复（已完成，PR #699）**：版本基线 2.17.1、`PLATFORM_MCP_SERVER_NAMES`、boolean 配置值断言、GraphQL `retryPhase`、registry miss 行为等 19 项已修复并通过复验。
2. **产品复核（已完成初判）**：原 3 个待复核项经 developer 语义订正后均通过，初判**非产品缺陷**；建议 reviewer 复核 T-WFC3 校验顺序与提案一致性（提案第 193–199 行）后关闭。
3. **环境修复（待编排者）**：恢复 RabbitMQ（镜像 `docker.io/library/rabbitmq:4.3` 拉取/启动失败）后复跑 `admin-api/billing.test.ts`；KIMI_CODE 探测需真实 harness 环境。
4. **产品健壮性修复（developer，待编排者裁决）**：`T-OA-API9` 暴露 `admin-api` / `agent-api` / `controller-api` 三处同款 `middleware/redis.ts` 重连缺陷（`times > 3 → return null` 永久放弃重连）。建议统一改为封顶退避（如 `min(times*200, 5000)`）+ `connectTimeout` + `error` 日志，保留显式 `closeRedis` 停止重连，并补单测；产品改动建议单开 fix 分支/PR，不并入测试修复 PR #699，并同步 `docs/knowledges/domain` 运维约束。KIMI_CODE 探测需真实 harness 环境。
5. **阶段 3（E2E）修复与重跑**：developer 更新 `tests/e2e/src/cloud-host.spec.ts` 的主机入口（改为导航轨「聚焦主机与网关分区」）后，先重跑 `test:smoke` 全绿，再执行 `pnpm --dir tests/e2e test`（`isolated` → `serial`）全量；环境沿用 `BASE_URL=http://localhost:43073`、`ADMIN_WEB_URL=http://localhost:42537`。
6. 后续如有人合并新代码，需基于新 commit 重跑本报告清单并更新基线表。

## 经验总结

- **条件跳过的集成用例必须写明真实环境变量名**：本次初版误记为相近但错误的变量名（漏掉 `_TEST`），而源码实际读取 `RABBITMQ_TEST_URL`；按错误文档配置会继续静默跳过，形成「以为覆盖、实际未跑」的假绿。
- **单测数字复验成本低**：7 个项目串行全量约 2～3 分钟，评审方可独立复跑交叉验证，是低成本、高可信的假绿排查手段。
- **monorepo 内工具版本可能并存**：本项目 Vitest 同时存在 4.1.7 / 4.1.11 / 4.1.12，环境信息应按项目列明或写区间，不能用单项目版本代表全仓。
- **基线结论以退出码与汇总计数为准**：测试日志中的预期错误路径（`CastError`、`ECONNREFUSED` 等）属于负向用例噪音，不应据日志误判为失败。
- **受保护的 `main` 必须走 PR**：报告类提交应使用独立分支 + PR；评审通过后只复看 diff 即可，无需整轮重跑。
- **API 集成测试基线会随产品演进快速腐化**：版本基线（2.12.0→2.17.1）、平台 MCP 清单、配置值类型等变更会成批产生「测试期望过期」；维护时应优先把这些常量集中到 support 层，避免散落在各 spec。
- **测试进程 env 与被测服务 env 必须区分**：测试侧设置 `GITHUB_API_BASE` 只影响测试自起 mock，被测服务出站仍看自身启动 env；两者不一致会制造假失败。基线应先跑与被测服务一致的环境。
- **长跑套件应用后台执行并落盘**：`tests/api` 全量约 15 分钟，前台执行易被会话中断杀死；后台运行 + 日志文件可在中断后保留已完成结果。
- **环境约束类失败要单列**：RabbitMQ 不可用导致的计费 outbox 未消费、Redis 瞬时断连、缺少真实 harness 等，不应与产品/测试缺陷混在同一结论里。
- **连接串密码必须逐字符核对**：本次 `REDIS_URL` 密码大小写/顺序笔误（`mXv` vs `MvX`）只表现为 `Connection is closed`/`WRONGPASS`，肉眼难辨；应先 `PING` 实测并对照被测进程 env，不要仅凭消息转述下结论，否则会把配置错误误判为「长套件连接断开」。
- **Vitest 位置参数过滤并非总是生效**：本次「定向复跑」实际仍调度了全部 85 个文件；若需严格定向，建议显式 `-t` 或拆分 project，并在日志中核对文件数。
- **E2E 选择器必须跟随信息架构改版**：导航从「侧边栏折叠分区」改为「一级导航轨 + 分区」后，`cloud-host` smoke 仍查找旧「主机」按钮而超时；改版 PR 应同步全局检索 E2E 选择器。
- **Playwright 失败取证建议启用 `screenshot: 'only-on-failure'` 与 `trace: 'retain-on-failure'`**：本次仅有 `error-context.md`，无截图/trace，定位成本偏高。
