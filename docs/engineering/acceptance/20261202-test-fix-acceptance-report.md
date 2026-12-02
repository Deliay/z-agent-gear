---
description: 修复测试项目验收报告（2026-12-02）：阶段 1 单元测试基线结果与问题清单
type: Permanent
---

# 修复测试项目 验收报告

> **状态**: 阶段 1（单元测试基线）已完成：7 个代码项目单测全部通过（0 失败）。本版已按 PR #697 评审意见修订：修正跳过条件变量名、补齐「关联文档」与「经验总结」、按项目列明 Vitest 版本、明确 PR 分支与基线 commit。API / E2E 阶段待编排者指令后开始。

## 关联信息

| 项目 | 内容 |
|------|------|
| 关联 PR | [#697](https://github.com/Deliay/z-agent-gear/pull/697) |
| 报告分支 | `docs/20261202-test-fix-acceptance-report` |
| 基线分支 / commit | `main` @ `def72cac`（`def72cac36287a346dd0e267f9153655657d8801`） |
| 验收日期 | 2026-12-02 |
| 工作目录 | `/home/worker/workspace/Deliay/z-agent-gear` |
| 验证范围 | 阶段 1：各项目单元测试（不含 `tests/api`、`tests/e2e`） |

## 关联文档

- 本轮为测试基线验收，**无**对应 PRD / 技术方案 / 实现方案文档。
- 规范依据：[`docs/engineering/acceptance/AGENTS.md`](AGENTS.md)、[`docs/engineering/common-rules.md`](../../common-rules.md)、[`docs/engineering/frontend-testing-architecture.md`](../../frontend-testing-architecture.md)。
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

## 下一步建议

1. 由编排者确认后进入阶段 2：启动 Aspire 编排服务，执行 `tests/api` 集成测试（注意串行、不与 E2E 并行）。
2. 阶段 3：执行 `tests/e2e`（先 `test:smoke`，再按 `isolated` → `serial` 全量）。
3. 若需覆盖 RabbitMQ 计费链路，设置 `RABBITMQ_TEST_URL` 后在受控环境单独运行该用例。
4. 后续如有人合并新代码，需基于新 commit 重跑本报告清单并更新基线表。

## 经验总结

- **条件跳过的集成用例必须写明真实环境变量名**：本次初版误记为相近但错误的变量名（漏掉 `_TEST`），而源码实际读取 `RABBITMQ_TEST_URL`；按错误文档配置会继续静默跳过，形成「以为覆盖、实际未跑」的假绿。
- **单测数字复验成本低**：7 个项目串行全量约 2～3 分钟，评审方可独立复跑交叉验证，是低成本、高可信的假绿排查手段。
- **monorepo 内工具版本可能并存**：本项目 Vitest 同时存在 4.1.7 / 4.1.11 / 4.1.12，环境信息应按项目列明或写区间，不能用单项目版本代表全仓。
- **基线结论以退出码与汇总计数为准**：测试日志中的预期错误路径（`CastError`、`ECONNREFUSED` 等）属于负向用例噪音，不应据日志误判为失败。
- **受保护的 `main` 必须走 PR**：报告类提交应使用独立分支 + PR；评审通过后只复看 diff 即可，无需整轮重跑。
