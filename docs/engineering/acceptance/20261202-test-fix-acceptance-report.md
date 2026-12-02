---
description: 修复测试项目验收报告（2026-12-02）：阶段 1 单元测试基线 + 阶段 2 API 集成测试结果与问题清单
type: Permanent
---

# 修复测试项目 验收报告

> **状态**: 阶段 1（单元测试基线）已完成，7 个项目全绿（7743 passed / 1 skipped / 0 failed）；阶段 2（API 集成测试）已执行，981 passed / 31 failed / 31 skipped，失败已按「测试代码缺陷 / 测试夹具与隔离 / 环境约束」分类，待 developer 修复后复跑；阶段 3（E2E）未开始。

## 关联信息

| 项目 | 内容 |
|------|------|
| 关联 PR | 阶段 1：[#697](https://github.com/Deliay/z-agent-gear/pull/697)（已合并）；阶段 2：[#698](https://github.com/Deliay/z-agent-gear/pull/698) |
| 报告分支 | 阶段 1：`docs/20261202-test-fix-acceptance-report`；阶段 2：`test/api-stage2-baseline` |
| 基线分支 / commit | `main` @ `def72cac`（阶段 1）/ `main` @ `b2ac3c08`（阶段 2 起始） |
| 验收日期 | 2026-12-02 |
| 工作目录 | `/home/worker/workspace/Deliay/z-agent-gear` |
| 验证范围 | 阶段 1：各项目单元测试；阶段 2：`tests/api` 集成测试（阶段 3 E2E 未执行） |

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

| # | 文件:用例 | 关键错误摘要 | 分类 |
|---|-----------|--------------|------|
| 1 | `agent-api/workspace.test.ts: should include workspaces from previous tests` | `expected 0 to be >= 1`（依赖前序用例创建的工作区） | 测试夹具与隔离 |
| 2 | `agent-api/workspace.test.ts: T-WSF1 workspaces 过滤矩阵` | 云电脑软删（`deletedAt`）工作区仍被返回 | 待复核（疑似产品过滤） |
| 3 | `agent-api/session.test.ts: setSessionConfigOption...idling` | `expected true to be 'true'`（布尔配置项已按 D1 转 boolean 下发） | 测试代码缺陷 |
| 4 | `agent-api/session.test.ts: T-API-MCP2` | `serverNames` 多出 `agent-gateway-tools`、`agent-workgroup-tools` | 测试代码缺陷 |
| 5 | `agent-api/session.test.ts: T-API-MCP3` | 同上 | 测试代码缺陷 |
| 6 | `agent-api/session.test.ts: T-API-MCP4` | 同上 | 测试代码缺陷 |
| 7 | `agent-api/custom-mcp.test.ts: T-CF1` | `PLATFORM_MCP_SERVER_NAMES` 未含新增平台 MCP 服务 | 测试代码缺陷 |
| 8 | `agent-api/custom-mcp.test.ts: T-CF4` | 同上 | 测试代码缺陷 |
| 9 | `agent-api/custom-mcp.test.ts: T-CF3` | 同上 | 测试代码缺陷 |
| 10 | `agent-api/cloud-host.test.ts: T-CH-API-K1` | `expected '2.17.1' to be '2.12.0'`（基线已升至 2.17.1） | 测试代码缺陷 |
| 11 | `agent-api/cloud-host.test.ts: T-DS-API2/T-DS-API3` | 同上 | 测试代码缺陷 |
| 12 | `agent-api/cloud-host.test.ts: T-UPG-API3` | 缓存 miss 时产品会抓取 registry 得 `2.27.0`，用例仍期望 `null` | 测试代码缺陷 |
| 13 | `cloud-controller/internal-api.test.ts: T-IC-HARNESS2` | `expected '2.17.1' to be '2.12.0'` | 测试代码缺陷 |
| 14 | `agent-api/harness-login.test.ts: T-HL-API9` | `expected '2.17.1' to be '2.12.0'` | 测试代码缺陷 |
| 15 | `agent-api/harness-login.test.ts: T-HGL` | settings 源登录后 `harness_login_requeue` 待办为 8（期望 0），疑似历史待办未隔离 | 测试夹具与隔离 |
| 16 | `agent-api/harness-login.test.ts: T-HGG-CLOUD` | `expected 'UNKNOWN' to be 'LOGGED_IN'`（环境无真实 KIMI_CODE harness） | 环境约束 |
| 17 | `agent-api/auth-oauth.test.ts: T-OA-API1` | DB `providerId` 为 ObjectId，用例按 string 断言 | 测试代码缺陷 |
| 18 | `agent-api/auth-oauth.test.ts: T-OA-API9` | admin-api `createAdminBindTicket` 报 `Connection is closed.`（ioredis） | 环境约束（Redis 不稳定） |
| 19 | `agent-api/workflow-continuation.test.ts: T-WFC2` | `existingWorktreePath does not belong to this workspace` | 待复核（产品校验/夹具） |
| 20 | `agent-api/workflow-continuation.test.ts: T-WFC3` | 期望「当前可用，无需接续」，实际先报「Harness 映射必须覆盖…」 | 待复核（校验顺序变更） |
| 21 | `controller-api/acp-websocket.test.ts: mcpEndpoint serverNames` | 实际含 7 个平台 MCP 服务，期望仅 1 个 | 测试代码缺陷 |
| 22 | `controller-api/acp-websocket.test.ts: acp:set-config-option` | `expected true to be 'true'` | 测试代码缺陷 |
| 23 | `admin-api/billing.test.ts: API-AB1` | 40s 内未等到 `refId` 对应 invoice（outbox 未消费） | 环境约束（RabbitMQ 不可用） |
| 24 | `admin-api/billing.test.ts: API-AB2` | 同上 | 环境约束（RabbitMQ 不可用） |
| 25 | `agent-api/home.test.ts: T-H1` | `workspaceContext.myWorkspaces` 不含当前工作区 | 待复核（疑似产品聚合/租户规则） |
| 26 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API1` | GraphQL `Cannot query field "retryPhase" on type "WorkflowNode"` | 测试代码缺陷 |
| 27 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API2` | 同上 | 测试代码缺陷 |
| 28 | `agent-api/workflow-manual-fail.test.ts: T-MNF-API3` | 同上 | 测试代码缺陷 |
| 29 | `agent-api/github.test.ts: T-IC-API2` | 期望 `{mode:'unset'}`，实际返回 bot 身份 `agent_only` | 环境约束（GitHub 出站配置） |
| 30 | `agent-api/cloud-storage-archive-optimization.test.ts: API-CSO2` | `storage is restoring`（直写 IDLE 未清理 `currentRestore`） | 测试夹具与隔离 |
| 31 | `agent-api/custom-tool.test.ts: 跨工作区不可见` | `personal tenant cannot create workspaces` | 待复核（租户规则变更） |
| 32 | `agent-api/session-content-preview.test.ts`（beforeAll） | `Cannot read properties of null (reading 'createControllerKey')`，疑与 Redis 连接中断相关 | 环境约束（疑似，待复跑） |

> 注：表中 32 条含 1 条文件级 beforeAll 错误；Vitest 统计的 failed tests 为 31。

### 失败分类统计

| 分类 | 数量 | 说明 |
|------|------|------|
| 测试代码缺陷 | 18 | 版本基线 2.12.0→2.17.1、平台 MCP 清单、boolean 配置值、GraphQL 字段/类型、registry 抓取行为等断言过期 |
| 测试夹具与隔离 | 3 | 依赖前序用例/共享状态、直写夹具未清理 `currentRestore` |
| 环境约束 | 5 | RabbitMQ 不可用（2）、Redis 连接中断（1）、KIMI_CODE 探测环境（1）、GitHub 出站配置（1） |
| 待复核（疑似产品/规则变更） | 5 | workspace 云电脑软删过滤、workflow 校验顺序、home 聚合、个人租户建工作区、workspace 依赖前序状态 |
| **合计（failed tests）** | **31** | 另有 1 个文件级 beforeAll 错误（环境疑似，单列） |

### 阶段 2 结论

- API 集成测试基线为 **981 passed / 31 failed / 31 skipped**，无卡死；最长文件 80.6s，整体 14.7 分钟。
- 约 **58% 的失败（18/31）为测试代码期望过期**，主要集中在两类近期产品演进：`agentGearMinVersion` 基线升至 2.17.1、平台 MCP 新增 `agent-gateway-tools` / `agent-workgroup-tools`。
- 2 个计费用例失败与 RabbitMQ 资源不可用直接相关，属环境约束；Redis 偶发 `Connection is closed` 影响 1 个 OAuth 用例和 1 个文件级 beforeAll，建议复跑确认。
- 5 个待复核项需 developer 结合产品契约确认是「产品缺陷」还是「测试需更新」：云电脑软删工作区过滤、workflow 接续校验顺序、`homeOverview.workspaceContext.myWorkspaces`、个人租户创建租户工作区、workspace 依赖前序用例状态。
- 未修改任何源码或测试代码。

## 下一步建议

1. **测试代码修复（developer）**：优先同步 2.17.1 版本基线、`PLATFORM_MCP_SERVER_NAMES`（补 `agent-gateway-tools`、`agent-workgroup-tools`）、boolean 配置值断言、GraphQL `retryPhase` 查询、registry miss 行为断言。
2. **产品复核（developer + reviewer）**：确认 4 个待复核项的产品预期；如为产品缺陷则修复，如为规则变更则回填契约并更新测试。
3. **环境修复**：恢复 RabbitMQ 资源后复跑 `admin-api/billing.test.ts`；复跑 `auth-oauth` 与 `session-content-preview` 以排除 Redis 瞬时断连；KIMI_CODE 探测用例需具备 harness 运行环境。
4. **GitHub mock 补跑**：编排者以 `GITHUB_API_BASE=http://127.0.0.1:19418` 重启 agent-api 后，单独补跑 GitHub mock 相关套件。
5. **阶段 3**：待阶段 2 失败收敛后执行 `tests/e2e`（先 `test:smoke`，再 `isolated` → `serial` 全量）。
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
