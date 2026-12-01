# agent-gear (`packages/agent-controller`)

本地与云端工作容器共用的控制器 CLI 客户端：连接 `controller-api`（标准会话/工具通道）与 `cloud-controller` `/worker`（云电脑模式工作负载与升级通道），负责拉起 ACP 子进程（v1/v2 双栈适配）、执行工作负载脚本、管理 GitHub 凭据与 Git 提交身份、扫描项目工作流模板与仓库内建知识库。

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **CLI / Config**: `commander` + `smol-toml` (`~/.zag/config.toml`)
- **Transport**: `socket.io-client` + `@agentclientprotocol/sdk`
- **Testing**: Vitest

## Architecture

```
src/
├── index.ts             # CLI 入口（--version 取自 src/version.ts）
├── version.ts           # 版本号唯一事实源（读取 package.json）
├── config.ts            # Key / endpoint 配置优先级链
├── socketio-client.ts   # Socket.IO 连接、注册与事件分发
├── heartbeat.ts         # 30s 心跳
├── acp/                 # ACP 子进程桥接、v1/v2 协议协商与适配器、能力快照、认证
├── cloud-host/          # 云电脑 supervisor（/worker 与 controller-api 双连接编排）
├── github/              # GitHub 凭据续期、项目级 token 与托管 Git 提交身份
├── harness/             # OpenCode / Kimi Code / DeepSeek Harness 环境与配置注入
├── mcp/                 # MCP 代理转发中继
├── workload-executor.ts # 工作负载脚本串行执行、参数注入与 secret 脱敏
├── commands/            # CLI 子命令（harness / mcp / mcp-proxy / github-token 等）
└── observability/       # vendored 观测模块（唯一写方 packages/observability/src，禁止手改）
```

## Dev Commands

```bash
aspire start             # 启动服务端编排（aspire describe 查看 controller-api 地址）
pnpm run build           # tsc 编译检查
pnpm test                # Vitest 单元测试
pnpm run dev -- --key <rawKey> --server http://localhost:4001
```

## 配置优先级

- `--key` > `~/.zag/config.toml` > `ZAG_CONTROLLER_KEY`
- `--server` > `~/.zag/config.toml` > `ZAG_SERVER_ENDPOINT`

## 核心约束与踩坑教训

- **版本号单一来源**：运行时版本号统一来自 `src/version.ts`（读 `package.json`），修改版本只需更新 `package.json`。
- **云电脑双连接语义**：`/worker` 使用一次性 `ZAG_CONTROLLER_KEY`，标准连接使用 `ZAG_HOST_KEY`；若 `registered.initializing=true`，必须等待 `init` 工作负载全部完成后再建立标准连接；容器内不发送 `unregister`。
- **Secret 脱敏**：工作负载执行日志与错误输出须对注入的 secret 值做脱敏；GitHub token 仅经 stdin 传入 `gh auth login --with-token`，不落命令行参数。
- **跨服务协议一致性**：与 `controller-api` / `cloud-controller` 的事件格式变更必须同步更新契约并使用共享真实 fixture 做双向测试，避免单侧 mock 通过但联调超时。
- **日志与 CLI 输出分离**：运维日志走 pino JSON（禁止 `console.*`），用户可见 CLI 输出（如 `mcp-proxy` 地址、`harness prepare` 结果）保持纯文本 stdout。

## Related Rules & Contracts

- [Common Rules](../../docs/engineering/common-rules.md)
- [控制器 WS 契约](../../contracts/agent-controller-websocket.md) | [会话 WS 契约](../../contracts/agent-session-websocket.md) | [Cloud Controller 契约](../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../contracts/observability.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
