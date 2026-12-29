# Port Forward WebSocket Protocol v1

## 1. 概述

定义端口转发功能中 controller-api 与 agent-controller 之间的 Socket.IO 通信契约。

### 1.1 角色

| 角色 | 说明 |
|------|------|
| controller-api | 中央服务器的 Socket.IO 服务端 |
| agent-controller | 运行在用户机器上的 Socket.IO 客户端 |

### 1.2 传输层

- 协议：Socket.IO v4+
- 传输：WebSocket（强制）
- 数据编码：Buffer（二进制中继）

---

## 2. 事件协议

### 2.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Server → Controller | `port-forward:create` | 请求建立到本地端口的隧道 |
| Controller → Server | `port-forward:created` | 隧道建立结果 |
| 双向 | `port-forward:data` | 隧道数据传输 |
| 双向 | `port-forward:close` | 关闭隧道 |
| Controller → Server | `port-forward:error` | 隧道错误 |

### 2.2 `port-forward:create`（Server → Controller）

请求 agent-controller 建立到本地端口的 TCP 连接隧道。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `tunnelId` | `string` | 是 | 隧道唯一标识（格式：`{controllerId}:{port}:{uuid}`） |
| `port` | `number` | 是 | 目标本地端口号（1-65535） |

**客户端行为：**

1. 使用 `net.connect({ host: '127.0.0.1', port })` 连接本地端口
2. 连接成功：存储隧道，回复 `port-forward:created`（success: true）
3. 连接失败：回复 `port-forward:created`（success: false, error: 错误描述）
4. 本地 socket 收到数据：发送 `port-forward:data` 到服务端
5. 服务端发来 `port-forward:data`：写入本地 socket

### 2.3 `port-forward:created`（Controller → Server）

隧道建立结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `tunnelId` | `string` | 是 | 隧道唯一标识 |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string` | 否 | 失败原因（success=false 时） |

### 2.4 `port-forward:data`（双向）

隧道数据传输。在 controller-api 和 agent-controller 之间双向中继。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `tunnelId` | `string` | 是 | 隧道唯一标识 |
| `data` | `Buffer` | 是 | 原始字节数据 |

**行为：**

- **agent-controller → controller-api**：本地 socket 收到的数据，原样中继
- **controller-api → agent-controller**：外部请求的数据，写入本地 socket
- controller-api 收到数据后，匹配到对应的代理请求上下文，返回响应

### 2.5 `port-forward:close`（双向）

关闭隧道。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `tunnelId` | `string` | 是 | 隧道唯一标识 |

**行为：**

- 任意一方发送后，双方清理对应隧道资源
- agent-controller：关闭本地 socket，从隧道 Map 中移除
- controller-api：清理代理请求上下文

### 2.6 `port-forward:error`（Controller → Server）

隧道错误通知。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `tunnelId` | `string` | 是 | 隧道唯一标识 |
| `error` | `string` | 是 | 错误描述 |

**触发场景：**

- 本地 socket 读写错误
- 本地 socket 异常关闭

**服务端行为：** 清理对应隧道的代理请求上下文，返回 502 给代理请求方。

---

## 3. 隧道生命周期

```
controller-api                     agent-controller
    │                                    │
    │──emit("port-forward:create")──────→│
    │                                    ├──net.connect(localhost:port)
    │  ←──emit("port-forward:created")───│  成功
    │                                    │
    │  ══双向数据中继 (port-forward:data)══│
    │                                    │
    │──emit("port-forward:close")───────→│  主动关闭
    │  或                                 │
    │  ←──emit("port-forward:close")─────│  本地关闭
    │  或                                 │
    │  ←──emit("port-forward:error")─────│  错误
```

### 3.1 隧道 ID 规范

格式：`{controllerId}:{port}:{uuid}`

- `controllerId`：Controller 的 ObjectId
- `port`：目标本地端口号
- `uuid`：随机 UUID v4，确保唯一性

### 3.2 资源清理

- agent-controller 断开连接时：关闭所有活跃隧道
- controller-api 收到 `port-forward:close` 或 `port-forward:error`：清理代理请求上下文
- 代理请求超时（30s）：自动关闭隧道

### 3.3 错误处理

| 场景 | agent-controller 行为 | controller-api 行为 |
|------|----------------------|---------------------|
| 本地端口无服务 | 回复 created(success=false, error="ECONNREFUSED") | 返回 502 |
| 本地 socket 异常关闭 | 发送 close 或 error | 清理上下文，返回 502 |
| 隧道不存在 | 忽略 data 事件 | 忽略 |

---

## 4. v1.1 扩展：连接级能力协商、并发 HTTP 与 WebSocket / HMR 透传

> 兼容性声明：既有 `port-forward:create` / `created` / `data` / `close` / `error` 事件保持向后兼容；
> 本节为追加式扩展。`agent-gear` 在 `register` 连接级上报
> `gatewayCapabilities: { concurrentHttp: boolean, wsProxy: boolean }`（缺省/旧版视为双 `false`）。

### 4.1 并发 HTTP 快路径（`controller-api ↔ agent-gear`，Socket.IO）

当控制器连接能力 `concurrentHttp === true` 时，`controller-api` 不再预建 TCP 隧道，按 `requestId` 并发分发：

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| Server → Controller | `port-forward:http:request` | `{ requestId, port, method, path, headers, body?, _meta? }` | `path` 含完整子路径与原始查询字符串（已剥离 `__zag_*`）；`body` 为 base64 原始字节；每条请求独立 `http.request` |
| Controller → Server | `port-forward:http:response` | `{ requestId, statusCode, headers, body, error?, _meta? }` | `headers` 为 `Record<string, string \| string[]>`（保留多值 `set-cookie`）；`body` 为 base64；支持并发乱序返回不串包 |

**响应上限与错误**：

- 单响应体上限默认 `20 MiB`（`GATEWAY_MAX_RESPONSE_BYTES`，`20971520` 字节），超限中止并回 `502`；
- 单个 HTTP 请求 30s 超时；本地端口未监听 / 连接拒绝回 `502`；
- `controller-api` 收到响应后直接发布至 Redis `port-forward:response`
  `{ requestId, statusCode, headers, body, _meta }`（`body` base64）。

### 4.2 旧版回退路径（`concurrentHttp === false`）

- 复用既有 `port-forward:create` / `created` / `data` / `close` 事件；
- 当 `controller-api` 内存中缺失 `(controllerId, port)` 隧道记录（服务重启/控制器重连后）时，
  自动按需补发 `port-forward:create` 并等待 `port-forward:created`（失败/5s 超时回 `502`）；
- `controller-api` 对同一 `(controllerId, port)` 旧版隧道实施 **per-tunnel FIFO 串行排队**，
  避免旧版 `agent-gear` 单一 `pendingRequestId` 导致并发浏览器请求响应串包。

### 4.3 WebSocket / HMR 透传（单向 Redis 频道）

Redis 侧强制拆分为两个单向频道，杜绝同一频道双向发布/订阅的自我回环：

| 层 | 频道 / 事件 | 唯一发布方 → 唯一订阅方 | 载荷摘要 |
|----|-------------|--------------------------|----------|
| Redis | `port-forward:ws:c2s` | `agent-api` → `controller-api` | `open`: `{ type, streamId, controllerId, port, path, headers, protocols?, _meta? }`；`data`: `{ type, streamId, controllerId, data, isBinary? }`；`close`: `{ type, streamId, controllerId, code?, reason? }` |
| Redis | `port-forward:ws:s2c` | `controller-api` → `agent-api` | `opened`: `{ type, streamId, accepted, statusCode?, headers?, error?, _meta? }`；`data`: `{ type, streamId, data, isBinary? }`；`close`: `{ type, streamId, code?, reason? }` |
| Socket.IO | `port-forward:ws:open` / `data` / `close`（Server → Controller） | 点对点定向至目标控制器 socket | `open`: `{ streamId, port, path, headers, protocols?, _meta? }`；`data`: `{ streamId, data, isBinary? }`；`close`: `{ streamId, code?, reason? }` |
| Socket.IO | `port-forward:ws:opened` / `data` / `close`（Controller → Server） | 目标控制器回传 | `opened`: `{ streamId, accepted, statusCode?, headers?, error?, _meta? }`；`data`: `{ streamId, data, isBinary? }`；`close`: `{ streamId, code?, reason? }` |

**多副本与旧版降级不变量**：

1. **非持有副本静默忽略**：`controller-api` 收到 `proxy:request` 或 `port-forward:ws:c2s` 的 `open` 时，
   若本副本 `controllerSockets` 未持有目标 `controllerId` 的活跃连接，必须静默忽略（不得发布 `502` 或
   `opened { accepted: false }`）；`data` / `close` 对未知 `streamId` 同样静默忽略。
2. **旧版即时降级**：持有连接的副本判定 `wsProxy === false` 时，立即向 `port-forward:ws:s2c` 发布
   `{ type: 'opened', streamId, accepted: false, statusCode: 501, error: 'WS_PROXY_UNSUPPORTED' }`，
   `agent-api` 即时回 `HTTP/1.1 501 Not Implemented` 关闭连接，不空等 5s 握手超时。
3. **离线/超时兜底**：无在线副本响应时，`agent-api` 在 5s 握手超时后回 `HTTP/1.1 502 Bad Gateway`。
4. **并发与空闲回收**：单控制器并发 WS 代理连接默认上限 `16`（`GATEWAY_WS_MAX_PER_CONTROLLER`），
   空闲超时默认 `10 min`（`GATEWAY_WS_IDLE_TIMEOUT_MS`）。
5. **高频通道观测豁免**：`port-forward:ws:data` 高频帧流不逐条开 span、不打 info 日志；仅握手
   （`open`）阶段传播一次 `_meta.traceparent`。
6. **tunnel:close 双形态匹配**：`controller-api` 处理 `tunnel:close` 命令时同时支持 `tunnelId` 与
   `{ controllerId, port }`，对称清理旧隧道与活跃 WS 流。
