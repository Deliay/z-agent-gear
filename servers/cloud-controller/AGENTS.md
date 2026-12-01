# cloud-controller

部署在 K8s 集群内的云端工作容器控制器：以 K8s **Job** 形式拉起工作容器，`agent-gear` 经 Socket.IO（namespace `/worker`）回连并执行初始化/运行期工作负载；同时管理云存储 PVC 与归档/恢复 Job，对外暴露供 `admin-api` / `agent-api` 调用的内部管理 REST。

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **Framework**: Express v5 + Socket.IO v4
- **ODM / K8s**: Mongoose (MongoDB) + `@kubernetes/client-node`（BatchV1Api + Watch）
- **Testing**: Vitest

## Architecture

```
src/
├── config/          # 环境配置 + assertRuntimeConfig（fail-fast）
├── models/          # cloudcontainers / cloudworkloadlogs / cloudcontainersecrets / cloudstorageoperations；cloudworkloads 只读
├── repositories/    # Mongo 与 InMemory 仓储实现
├── services/        # container-service / workload-dispatcher / k8s-job-manager / k8s-storage-manager / storage-service / status-sync / socketio-gateway / secret-store / worker-version
├── routes/          # /internal/* 内部 REST（Bearer INTERNAL_API_TOKEN）
├── migrations/      # 独立账本 cloud_controller_migrations（listen 前执行）
├── observability/   # vendored 观测模块（唯一写方 packages/observability/src，禁止手改）
└── index.ts         # 入口
```

## Dev Commands

```bash
aspire start             # Aspire 编排启动（自动注入 K8S_ENABLED=false）
pnpm run build           # tsc 编译检查
pnpm test                # Vitest 单元测试
pnpm run test:coverage   # 覆盖率报告
```

## 关键环境变量

| 变量 | 说明 |
|------|------|
| `MONGODB_URI` / `INTERNAL_API_TOKEN` | 共享 MongoDB / 内部 REST 令牌（必填，fail-fast） |
| `K8S_NAMESPACE` / `WORKER_IMAGE` / `ARCHIVER_IMAGE` | K8s 命名空间、工作容器镜像与归档器镜像 |
| `PUBLIC_WS_ENDPOINT` | 对外 wss 地址（**仅 `host(:port)`，不得带路径**；`/worker` namespace 自动追加） |
| `K8S_ENABLED` | 默认 `true`；本地/测试设 `false` 使用 `InMemoryK8sClient` |
| `RUNTIME_CLASS_NAME` | 默认 `sysbox-runc`（启用时自动下发 `hostUsers: false`） |
| `AGENT_API_URL` / `ADMIN_API_URL` | 云电脑 ready/terminal 回调与模型 Key 撤销端点 |

## 核心约束与排障要点

- **单一事实源**：容器与 PVC 生命周期状态由本服务持有，绝不读写 `controllerkeys` 集合；K8s 工作负载仅使用 Job（`restartPolicy: Never`、`backoffLimit: 0`，不设 `activeDeadlineSeconds`）。
- **鉴权与版本门禁**：`/worker` 握手使用一次性 token（`<containerId>.<secret>`，bcrypt 存 `tokenHash`）；`register` 须在所有副作用之前校验 `agent-gear` 最低版本（`services/worker-version.ts`）。
- **工作负载编排约束**：脚本仅经 Socket.IO `workload:run` 下发，不注入 K8s manifest；`init` 批次通过 `initCompletedAt` 保证只执行一次；`required: true` 失败须先落持久化 `mustFailure` 标记，再在非可重入的 `KeyedMutex` **锁外**调用 `forceDestroy`。
- **Secret 持久化**：云电脑运行期 secret 写入 `SecretStore` 并同步落库 `cloudcontainersecrets`（启动时恢复，终态销毁），禁止打印或返回。
- **回连排障（常见误区）**：`/worker` 是 Socket.IO **namespace**，握手实际打 engine path `/socket.io/`，Ingress 必须放行 `/socket.io` 而非 `/worker`；排查依次查 pino JSON 日志事件 `ws-upgrade-accepted` → `handshake_attempt` → `registered`。
- **日志与可观测性**：禁止 `console.*`；Socket.IO 事件报文 `_meta.traceparent` 与 Job `OTEL_*` 注入口径见 `contracts/cloud-controller-websocket.md` 附录 B。

## Related Rules & Contracts

- [Common Rules](../../docs/engineering/common-rules.md) | [Backend Rules](../../docs/engineering/backend-rules.md)
- [Cloud Controller WS 与内部 REST 契约](../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../contracts/observability.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
