---
description: 修复测试项目验收报告（2026-12-02）：阶段 1 单元测试基线结果与问题清单
type: Permanent
---

# 修复测试项目 验收报告

> **状态**: 阶段 1（单元测试基线）已完成。7 个代码项目单测全部通过（0 失败），无阻塞项；API / E2E 阶段待编排者指令后开始。

## 关联信息

| 项目 | 内容 |
|------|------|
| 关联分支 | `main` |
| 基线 commit | `def72cac`（`def72cac36287a346dd0e267f9153655657d8801`） |
| 验收日期 | 2026-12-02 |
| 工作目录 | `/home/worker/workspace/Deliay/z-agent-gear` |
| 验证范围 | 阶段 1：各项目单元测试（不含 `tests/api`、`tests/e2e`） |

## 环境信息

| 项 | 值 |
|----|----|
| OS | Linux 7.2.11-arch1-1 |
| Node.js | v22.23.3 |
| pnpm | 12.16.1 |
| Vitest | 4.1.11 |
| 执行方式 | 逐项目串行执行，单项目超时上限 10 分钟 |
| 依赖状态 | 各项目 `node_modules` 已存在，未做全量重装 |

## 阶段 1：单元测试结果

### 汇总表

| # | 项目 | 命令 | 测试文件 | 用例 | 结果 | 耗时（Vitest / 墙钟） |
|---|------|------|----------|------|------|------------------------|
| 1 | `servers/admin-api` | `pnpm test` | 106 通过 / 1 跳过（共 107） | 1021 通过 / 1 跳过（共 1022） | ✅ | 9.52s / ≈10s |
| 2 | `servers/agent-api` | `pnpm test` | 219 通过 | 2903 通过 | ✅ | 14.95s / 16s |
| 3 | `servers/cloud-controller` | `pnpm test` | 37 通过 | 454 通过 | ✅ | 8.90s / 9s |
| 4 | `servers/controller-api` | `pnpm test` | 28 通过 | 398 通过 | ✅ | 93.29s / 94s |
| 5 | `packages/agent-controller` | `pnpm test` | 63 通过 | 797 通过 | ✅ | 4.35s / 4s |
| 6 | `apps/admin-web` | `pnpm run test:unit` | 43 通过 | 334 通过 | ✅ | 5.44s / 6s |
| 7 | `apps/agent-web` | `pnpm run test:unit` | 217 通过 | 1836 通过 | ✅ | 22.84s / 24s |
| — | **合计** | — | **713 通过 / 1 跳过** | **7743 通过 / 1 跳过** | **✅ 全绿** | — |

> 说明：`apps/*-web` 本阶段仅执行 `test:unit`（Vitest `unit` project），未运行 `browser` project；`tests/api`、`tests/e2e` 依赖 Aspire 编排服务，本阶段不执行。

### 失败用例清单

**无失败用例。** 所有项目 `pnpm test` / `pnpm run test:unit` 退出码均为 `0`。

### 唯一跳过项

| 项目 | 文件 | 用例 | 跳过原因 |
|------|------|------|----------|
| `servers/admin-api` | `src/services/billing/mq/rabbitmq.integration.test.ts` | `RabbitMQ 计费链路（真实 broker）` | 条件跳过：未设置 `RABBITMQ_URL`，使用 `describe.skip` |

初步判断：**环境/配置问题**。该用例需要真实 RabbitMQ broker，本地单测环境未提供该依赖；不属于产品代码缺陷，也不是测试代码缺陷。建议在 CI 或具备 broker 的环境中单独执行。

## 问题性质初步判断

本阶段未发现失败用例，因此不存在需要区分「测试代码问题」与「产品代码缺陷」的失败项。以下为观察记录：

| 观察项 | 性质 | 说明 |
|--------|------|------|
| `rabbitmq.integration.test.ts` 跳过 | 环境/依赖 | 未配置 `RABBITMQ_URL`，条件跳过属预期行为 |
| `admin-api` 测试日志存在大量 `[billing] spec snapshot check failed` / `CastError` warn | 测试夹具噪音（非失败） | 来自使用 `container-1` 等非 ObjectId 字符串的测试夹具，断言仍通过；不影响基线结论 |
| `admin-api` 日志出现 `INTERNAL_API_TOKEN is not configured` / `ECONNREFUSED` | 测试夹具预期错误路径 | 属于负向用例的预期日志输出，对应用例通过 |
| `controller-api` 单测耗时 93s | 观察项 | 明显高于其他项目（多数用例涉及超时/定时逻辑），暂不视为问题；后续可关注是否有可缩短的固定等待 |

## 阶段 1 结论

- 7 个项目单元测试基线全部通过，共 **7743 passed / 1 skipped / 0 failed**。
- 无环境或依赖缺失导致的失败；唯一跳过项为需要真实 RabbitMQ 的条件用例。
- 未修改任何源码；报告提交仅包含本文档。

## 下一步建议

1. 由编排者确认后进入阶段 2：启动 Aspire 编排服务，执行 `tests/api` 集成测试（注意串行、不与 E2E 并行）。
2. 阶段 3：执行 `tests/e2e`（先 `test:smoke`，再按 `isolated` → `serial` 全量）。
3. 若需覆盖 RabbitMQ 计费链路，提供 `RABBITMQ_URL` 后在受控环境单独运行该用例。
4. 后续如有人合并新代码，需基于新 commit 重跑本报告清单并更新基线表。
