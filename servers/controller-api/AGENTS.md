# controller-api

控制器网关服务：维护本地与云端 `agent-gear` 的 Socket.IO 长连接、心跳与在线状态，通过 Redis Pub/Sub 在 `agent-api` 与 `agent-gear` 之间中继 ACP 会话、权限审批、Elicitation、Harness 登录、文件读取、模板/知识库扫描及 MCP 代理转发。

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **Framework**: Express v5 + Socket.IO
- **ODM / Cache**: Mongoose (与 `agent-api` 共享 MongoDB) + Redis (ioredis)
- **Testing**: Vitest

## Architecture

```
src/
├── config/          # 环境配置
├── services/        # Socket.IO 网关、会话接管、心跳巡检、Redis 命令/中继服务、权限与问询超时管理
├── models/          # 与 agent-api 共享的 Mongoose 模型
├── middleware/      # Redis 客户端与 traceparent 封套发布（publishJson）
├── observability/   # vendored 观测模块（唯一写方 packages/observability/src，禁止手改）
└── index.ts         # 入口（首行 import './observability/register.js'）
```

## Dev Commands

```bash
aspire start             # Aspire 编排启动全部服务（aspire describe 查看 endpoint）
pnpm run build           # tsc 编译检查
pnpm test                # Vitest 单元测试
```

## 核心约束与踩坑教训

- **云电脑标准连接约定**：云电脑 `agent-gear` 使用 `ControllerKey(type=cloud)`（`ZAG_HOST_KEY`）连接本服务；`register` 的 upsert 用 `$setOnInsert: { name: hostname }` 不覆盖用户命名；断开/心跳超时仅更新 `Controller.status=offline`，不触发云电脑销毁。
- **重复登录接管（`SESSION_REPLACED`）**：同一 Key 再次注册原子覆盖 `session:<keyId>` 并踢出旧连接；`disconnect` 仅当 Lua compare-and-delete 释放成功才置 `offline`。当前为单副本模型，多副本扩容需另配 Redis adapter。
- **不可信载荷防护**：所有 controller 上行 payload（能力快照、elicitation、错误信息等）必须白名单校验与体积/长度截断后才入库或发 Redis。
- **共写集合租户隔离**：`controllers`/`sessions`/`controllerkeys`/`mcpservers`/`mcpsessionendpoints` 与 `agent-api` 共写，新增带 `userId` 模型必须声明 `tenantId` 并应用 `applyTenantScope`。
- **超时权威源**：Elicitation（1800s）与 Permission（900s）超时由本服务裁决，到期回 Agent `cancelled` 并发布 `*:resolved` 通知 `agent-api` 收敛交互卡片。
- **跨服务协议双向验证**：修改与 `agent-gear` / `agent-api` 的协议格式时，两端测试必须使用同一份真实 fixture，避免各自 mock 通过但联调失败。
- **日志与可观测性**：Redis 发布统一经 `publishJson` 注入 `_meta.traceparent`；高频消息不逐条开 span；禁止 `console.*`。

## Related Rules & Contracts

- [Common Rules](../../docs/engineering/common-rules.md) | [Backend Rules](../../docs/engineering/backend-rules.md)
- [控制器 WS 契约](../../contracts/agent-controller-websocket.md) | [会话 WS 契约](../../contracts/agent-session-websocket.md)
- [MCP 转发契约](../../contracts/mcp-forward-redis.md) | [MCP 代理契约](../../contracts/mcp-proxy-websocket.md) | [可观测性契约](../../contracts/observability.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
