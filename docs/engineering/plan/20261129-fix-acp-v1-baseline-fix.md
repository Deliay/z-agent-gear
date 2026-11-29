---
description: ACP v1 基线修复实现计划：SDK 1.9.0 三包精确锁定（T-SDK1 守卫）→ Boolean configOptions 全链路类型修复（agent-api 按 configOption.type 校验转换 + bridge 布尔分支/字符串二次归一）→ acp:set-config-option:result 回执监听（成功复用 acp:config-options 快照链路、失败/超时经 session_error SSE 提示与状态修正）→ 非文本 agent_message_chunk 主对话流复用 ContentBlockView 渲染 → 实时 session_info_update 更新 Session.title + title:changed 推送且不落 type:'text' 消息 → attachments（audio/resource/resource_link）/additionalDirectories/session-list cursor 三链路透传接线 → capabilities prompt.image 与 session.additionalDirectories 修正 + clientInfo.version 动态化 version.ts 单源；含 F1~F16 代码事实核对、D1~D12 计划期裁决与 T-CFG/T-CHUNK/T-TITLE/T-ATT/T-ADIR/T-CUR/T-CAP/T-VER/T-SDK + API-ACPB/E2E-ACPB 测试矩阵
type: Permanent
---

# ACP v1 基线修复（SDK 1.9.0 对齐 · 配置项/流式渲染修复 · 契约输入补齐）实现计划

**功能名称**: ACP v1 基线修复：SDK 1.9.0 对齐、配置项/流式渲染修复与契约输入补齐
**关联提案**: [[../proposals/20261129-fix-acp-v1-baseline-fix.md]]
**关联 PRD**: [[../../product/draft/20261129-acp-v1-baseline-fix.md]]
**计划版本**: v1.0
**创建日期**: 2026-11-29
**feat-branch**: `feat/acp-v1-baseline-fix`

## 1. 目标与范围

### 1.1 目标

按提案拆解为可执行任务，修复 ACP v1 基线五组问题（零协议破坏）：

1. **依赖版本统一（P0）**：`@agentclientprotocol/sdk` 三包统一精确锁定 `1.9.0`（agent-controller 已锁、controller-api 实装 1.3.0、agent-web 实装 1.9.0 浮动），消除跨包版本漂移；三包类型检查/单测/构建通过。
2. **配置项链路修复（P0）**：Boolean `configOptions` 全链路类型修复——服务端按 `configOption.type` 权威校验转换（契约 `value: String!` 签名不动），bridge 布尔分支真正命中并按本地快照二次归一（防旧上游），ACP wire 发出 `{ type: 'boolean', value: bool }`；`acp:set-config-option:result` 回执全链路监听——成功复用既有 `acp:config-options` 快照链路，失败/超时经 SSE `session_error`（含 `configId` 与文案）提示并把配置项展示修正为真实值。
3. **流式消息与实时元数据补齐（P1）**：非文本 `agent_message_chunk`（image/audio/resource/resource_link）在主对话流复用 `ContentBlockView` 完整渲染（历史/实时同源、文本合并零回归）；实时 `session_info_update` 解析为元信息——更新 `Session.title` 经 SSE `title:changed` 推送前端实时刷新，不再落 `type:'text'` 消息、消息流不再渲染原始 JSON（历史导入 `loadSession` 路径零改动）。
4. **未接线输入参数补齐（P1/P2）**：`attachments`（audio/resource/resource_link，与 text/image 同口径）经 resolver → `addMessage` parts 归一 → `acp:message` 全链路透传；`additionalDirectories` 经 `resumeSession`/创建入口 → `session:command`（`acp:start`/`acp:resume`）→ bridge 既有字段真正收到值；`session/list` `cursor` 经 GraphQL → session-import → acp-session-sync → `sync-bridge.listSessions` 四层透传，返回 `nextCursor` 支持历史会话分页续拉。
5. **技术债清理（P2）**：能力矩阵 `prompt.image` / `session.additionalDirectories` 修正为已支持（消除 `AgentCapabilityPanel` 误显 `partial`）；`clientInfo.version` 两处硬编码（`1.1.5`/`1.0.0`）改 `version.ts` 单源动态读取 `package.json`。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准（**提案与代码事实冲突处以 §3 F 表为准，按 §6 D 表裁决落地**）。

### 1.2 不在范围

- 不升级 `@agentclientprotocol/sdk@2.x`（留待后续阶段统一推进）。
- 不做认证全链路（拆至独立 Issue）。
- 不做 `session.fork` 等其他能力矩阵项；不做 ACP 协议结构变更（零协议破坏，8 款 ACP Server 启动/对话/审批/停止全正常）。
- 不改 `setSessionConfigOption(value: String!)` 契约签名（类型语义由服务端权威裁决）。
- 不动历史导入 `loadSession` 的 title 提取路径（`socketio-client.ts:1217`）与 `sessions.configOptions` 子文档结构。
- 不为回执新增独立 Redis 通道/GraphQL subscription（复用 `session:status` 既有范式，见 D3）。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>agent-session.graphql 口径/分页双写<br/>agent-session-websocket.md 增补<br/>schema 双写守卫先红] --> P1[Phase 1 SDK 1.9.0 统一<br/>三包 package.json + lockfile<br/>T-SDK1 先红]
    P1 --> P2[Phase 2 agent-controller<br/>version.ts 单源 / bridge 布尔二次归一<br/>capabilities 修正 / parts 非文本映射<br/>T-CFG1~4 · T-VER · T-CAP 先红]
    P2 --> P3[Phase 3 controller-api<br/>result 回执监听 + 超时兜底<br/>session_info_update → Session.title<br/>cursor/additionalDirectories 透传<br/>T-CFG6~7 · T-TITLE1 先红]
    P3 --> P4[Phase 4 agent-api<br/>setConfigOption 校验转换<br/>attachments/additionalDirectories/cursor 接线<br/>GraphQL resolver + schema 双写<br/>T-CFG5 · T-ATT · T-ADIR · T-CUR 先红]
    P4 --> P5[Phase 5 agent-web<br/>ConfigOptionsPanel 校验/失败提示<br/>MessageList/MessageItem 多模态<br/>标题实时刷新 / 历史分页<br/>T-CFG8~9 · T-CHUNK · T-TITLE3 先红]
    P5 --> P6[Phase 6 测试收口<br/>tests/api + tests/e2e + 全量回归]
    P6 --> P7[Phase 7 文档与领域模型收口]
```

- 依赖关系：契约先行（Phase 0）→ SDK 统一（Phase 1，独立可验证）→ agent-controller wire 出口（Phase 2）→ controller-api 中继（Phase 3）→ agent-api 入口（Phase 4）→ agent-web（Phase 5）→ 测试/文档收口（Phase 6/7）。跨层链路（布尔配置、回执、attachments）按「出口 → 中继 → 入口 → UI」顺序落地，每层测试先红后绿。
- **发布顺序**（提案 §9）：agent-gear（bridge/客户端）→ controller-api → agent-api → agent-web；各层独立可回滚，契约零破坏保证新旧版本可混跑（旧 agent-gear 无 result 回执走超时兜底、旧上游字符串形态走 bridge 二次归一）。
- 全部改动随 `feat/acp-v1-baseline-fix` 同 PR（#629，需求总 PR）落地；改动集中在 `contracts/`、`packages/agent-controller/src/acp|src`、`servers/controller-api/src/services`、`servers/agent-api/src`、`apps/agent-web/src`，纯新增 + 少数既有分支修改。

## 3. 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | SDK 声明：agent-controller `"@agentclientprotocol/sdk": "1.9.0"`（精确，包版本 `2.24.0`）；controller-api `"^1.3.0"`（lockfile 实装 **1.3.0**）；agent-web `"^1.3.0"`（lockfile 实装 **1.9.0**）。三包各自独立 `pnpm-lock.yaml`（importers 段 `:169-171`），无 node_modules 在仓 | `packages/agent-controller/package.json:3,27`、`servers/controller-api/package.json:20`、`apps/agent-web/package.json:16` |
| F2 | 契约现状：`setSessionConfigOption(... value: String!): Boolean!`（签名不动）；`sendSessionMessage(... attachments: [MessageAttachmentInput!], parts: [PromptPartInput!])`（:609）；`MessageAttachmentInput`（:163-175，type 注释 `image \| audio \| resource \| resource_link`）；`resumeSession(id, additionalDirectories: [String!])`（:613）与 `CreateSessionInput.additionalDirectories`（:559）均已定义；GraphQL 列表**无** cursor/nextCursor——`sessions`（:575）、`listHistorySessions`（:585）返回裸数组 | `contracts/agent-session.graphql` |
| F3 | agent-api `setConfigOption(sessionId, userId, configId, value: string)`（:887-902）：仅校验 `configOptions` 非空与 `status==='idling'`，**不校验 `configOption.type`**；下发 `session:command` `{type:'acp:set-config-option', sessionId, configId, value}`（字符串原样） | `servers/agent-api/src/services/session.ts:887-902` |
| F4 | `sendSessionMessage` resolver args（:411-416）**不含 `attachments`**（image/audio/resource/resource_link 四类全部静默丢弃，仅 `parts` 传 `addMessage`）；前端 mutation 同样只传 `$parts` | `servers/agent-api/src/graphql/resolvers/session.ts:409-439`、`apps/agent-web/src/graphql/mutations.ts:239` |
| F5 | bridge `setConfigOption(configId, value: string \| boolean)`（:680-698）：仅 `typeof value === 'boolean'` 时发 `{value, type:'boolean'}`，字符串只发 `{value}`（上游恒传字符串 → wire 永远发不出布尔形态）；成功后以响应快照刷新本地 `configOptions` 并 emit `acp:config-options`（:692） | `packages/agent-controller/src/acp/bridge.ts:680-698` |
| F6 | `acp:set-config-option:result` 三处回传（bridge 不存在/成功/失败）载荷 `{sessionId, success, configId, error?}`；controller-api **零监听**（socketio.ts 仅 `acp:config-options`:501、`acp:initial-config:result`:515 等既有 result 范式），失败被静默丢弃 | `packages/agent-controller/src/socketio-client.ts:1372,1383,1394`、`servers/controller-api/src/services/socketio.ts` |
| F7 | 非文本 chunk：bridge 已透传（:944-947 `flushTextBuffer` + `sendUpdate` 原样）；前端 `mergeMessageChunks` 仅收集 `content.type==='text'`（:22-55），`MessageItem` 仅取 text（:58-60）——非文本块丢失；`ContentBlockView`（`ContentBlockRenderer.tsx:61`）已支持 text/image/audio/resource_link/resource 全类型可复用 | `apps/agent-web/src/components/session/MessageList.tsx:22-55`、`MessageItem.tsx:58-60`、`ContentBlockRenderer.tsx:61` |
| F8 | `session_info_update`：实时链路 `processControllerMessage` 的 type 判定 switch（:370-391）无分支，**落入 `default: type='text'`** 落 `AcpMessage`（:392），`Session.title` 不更新（acp-session-manager 全文 grep `title` 零命中）；`Session.title` 唯一写入 = agent-api `addMessage` 首条用户消息截断 50 字（:1293-1314）；历史导入 `loadSession` 抽 title 存 `type:'text'`（`socketio-client.ts:1217-1220`）；前端对未知 sessionUpdate 落 unknown 分支渲染原始 JSON | `servers/controller-api/src/services/acp-session-manager.ts:326-405`、`servers/agent-api/src/services/session.ts:1293-1314` |
| F9 | `attachments`：bridge `processPrompt`（:737-753）已支持 `parts`（text/image 保序）与 `attachments`（原样 cast `acp.ContentBlock`）双形态；缺口在 agent-api（resolver 不声明、`addMessage`（:1254-1333）只处理 parts，过滤/12MB 上限/metadata={parts}）与契约 §2.6 `AcpPromptPart` 仅 `text\|image`（`agent-session-websocket.md:288-298`） | `packages/agent-controller/src/acp/bridge.ts:737-753`、`servers/agent-api/src/services/session.ts:1254-1333` |
| F10 | `additionalDirectories`：bridge 已全支持（options 类型 :30/字段 :240/初始化 :301，`session/new` :355、resume :389、第三处下发 :405，`supportsAdditionalDirectories` 判定 :839-840）；契约 §2.4 `acp:start`（:117）/§2.11 `acp:resume`（:406）字段表已有该字段；**agent-api/controller-api 零透传**——`resumeSession` resolver args 仅 `{id}`（:472-481），全目录 grep 零命中 | `packages/agent-controller/src/acp/bridge.ts`、`contracts/agent-session-websocket.md`、`servers/agent-api/src/graphql/resolvers/session.ts:472-481` |
| F11 | 能力矩阵：`PLATFORM_SUPPORT` `'session.additionalDirectories': 'none'`（:49）、`'prompt.image': 'none'`（:50）；`PLATFORM_LIMITATION` 对应文案 `'平台暂未提供入口'`/`'平台暂未提供附件入口'`（:115-116）；测试断言 partial（`capabilities.test.ts:66,70`，T-C2 顺序断言 :91-92）——语义演进需回填断言 | `packages/agent-controller/src/acp/capabilities.ts:49-50,115-116` |
| F12 | `clientInfo.version` 两处硬编码且互不一致：`bridge.ts:798` `'1.1.5'`、`sync-bridge.ts:58` `'1.0.0'`，均 ≠ 包版本 `2.24.0`；既有动态读版本范式 = `socketio-client.ts:2,38-40`（`createRequire(import.meta.url)('../package.json')` → `CONTROLLER_VERSION`） | `packages/agent-controller/src/acp/bridge.ts:796-799`、`sync-bridge.ts:57-58`、`socketio-client.ts:38-40` |
| F13 | `session/list` cursor：`sync-bridge.listSessions(cwd, cursor?)`（:73-77）已支持；socketio-client `acp:list-sessions` 处理器（:1144-1173）回传 `nextCursor`（:1167）；controller-api `acp-session-sync.ts:92` emit 载荷 `{requestId, serverType, cwd}` **无 cursor**；agent-api `session-import.listHistorySessions`（:44-95）命令载荷无 cursor、结果过滤已存在会话后返回裸数组（GraphQL `listHistorySessions` :420 / resolver :231-240） | `packages/agent-controller/src/acp/sync-bridge.ts:73-77`、`servers/controller-api/src/services/acp-session-sync.ts:92,269`、`servers/agent-api/src/services/session-import.ts:44-95` |
| F14 | 快照/推送既有链路：`acp:config-options`（socketio.ts:501-513）→ `publishConfigOptions`（acp-session-manager.ts:799-）落 `Session.configOptions` + `publishStatus(currentStatus, extra{configOptions,...})`；agent-api session-sse `status` extra 白名单**已含 `configOptions`**（成功快照通道已存在）；SSE 事件名现状 = `history/status/heartbeat/message/mode:changed/model:changed/protocol-version-mismatch/ready`，**无 `session_error`/标题事件**（`session_error` 为领域模型设计口径 `50-会话与交互/00:119` 待落地）；`protocolVersionMismatch` 的「`session:status` 载荷附加字段 → 独立 SSE 广播」是现成范式（session-sse.ts `broadcastProtocolVersionMismatch`） | `servers/controller-api/src/services/acp-session-manager.ts:799-820`、`servers/agent-api/src/services/session-sse.ts:140-245` |
| F15 | 测试触点均存在：`packages/agent-controller/src/acp/bridge.test.ts`、`capabilities.test.ts`、`packages/agent-controller/tests/acp-bridge.test.ts`、`servers/controller-api/src/services/session-command.test.ts`（`acp:set-config-option` describe :922，已含 `value: true` boolean 断言 :957）、`apps/agent-web/src/components/session/__tests__/ContentBlockRenderer.test.tsx`；scripts：各服务包 `test`（vitest run）/`build`（tsc），agent-web 另有 `lint`（typecheck 含于 `build` 的 `tsc -b`，无独立 lint/typecheck script） | 各包 `package.json` |
| F16 | 输入消息链路：agent-api `addMessage` 落 `AcpMessage` 并 publish `session:message`（载荷携 `parts`），controller-api `session-command.ts`（`SESSION_MESSAGE_CHANNEL='session:message'` :22）中继为 `acp:message`（Server→Controller，契约 §2.6 :273）→ socketio-client → bridge `processPrompt`；`AcpMessage.type` 枚举不含元信息事件类型（`text/image/tool_call/tool_result/plan/error`） | `servers/controller-api/src/services/session-command.ts:22`、`contracts/agent-session-websocket.md:273-301` |

## 4. 实现步骤

TDD 总口径：每 Phase 先写测试（红）→ 实现（绿）→ 重构收敛单一来源（common-rules TDD Workflow）。新用例统一前缀 **T-CFG\*/T-CHUNK\*/T-TITLE\*/T-ATT\*/T-ADIR\*/T-CUR\*/T-CAP\*/T-VER\*/T-SDK\***，API/E2E 增量 **API-ACPB\*/E2E-ACPB\***。

### Phase 0：契约先行（TDD：schema 双写守卫先红）

1. `contracts/agent-session.graphql`（修改，零签名破坏 + 分页结构扩展）：
   - `setSessionConfigOption` 注释增补（D1）：`value` 字符串承载；服务端按 `configOption.type` 校验——`type='boolean'` 仅接受 `"true"`/`"false"`（大小写归一）并转换为布尔下发（ACP wire `{type:'boolean', value: bool}`）；非法值抛 `BAD_USER_INPUT`；**签名不动**。
   - `sendSessionMessage` 注释增补：`attachments` 的 audio / resource / resource_link 三类全量接线透传（与 text/image 同口径）。
   - `resumeSession` 注释增补：`additionalDirectories` 透传至 ACP `session/new` / `session/resume`（Agent 侧 `supportsAdditionalDirectories` 为 true 时生效）。
   - `listHistorySessions` 增 `cursor: String` 入参并改返回 `HistorySessionPage { sessions: [HistorySessionInfo!]!, nextCursor: String }`（D8，GraphQL 唯一调用方 agent-web 同批改造）。
2. `contracts/agent-session-websocket.md`（修改）：
   - §2.21 / §2.21.1 确认口径：`acp:set-config-option` value 增补「agent-api 已按类型转换，boolean 配置项载荷 `value` 为布尔」；§2.21.1 `acp:set-config-option:result` 语义增补（controller-api 监听后：成功走 `acp:config-options` 快照、失败/超时走 `session_error`）。
   - 新增 `session_info_update`（controller → server）口径节：controller-api 解析为元信息事件——更新 `Session.title` 并经 `session:status`（`title` 字段）推送，**不落 `type:'text'` 消息**。
   - §2.6 `AcpPromptPart` 扩展 audio / resource / resource_link 三类字段口径（D6）。
   - `acp:list-sessions` 载荷增补 `cursor` 字段与 `nextCursor` 回传口径（对齐 `sync-bridge.listSessions`）。
3. 测试先红：`servers/agent-api/src/graphql/schemas/session.test.ts` 双写守卫扩展（`HistorySessionPage`/`listHistorySessions(cursor)` 双向同现；如无该守卫则新建 `T-SCHEMA-ACPB1` 对照 `contracts/agent-session.graphql` 全等）。

### Phase 1：SDK 1.9.0 统一（TDD：T-SDK1 先红）

1. `servers/controller-api/package.json:20` 与 `apps/agent-web/package.json:16`：`"@agentclientprotocol/sdk": "1.9.0"`（精确锁定，D9）；更新两包 `pnpm-lock.yaml`。
2. `packages/agent-controller` 已锁 `1.9.0` 零改动。
3. 测试先红：**T-SDK1** 版本一致性守卫（读三包 `package.json` 断言均为精确 `1.9.0`，落 `packages/agent-controller/src/acp/` 或根 `tests/` 轻量单测）。
4. 验证：三包 `pnpm run build` + `pnpm run test` 全绿；重点确认 controller-api 1.3.0 → 1.9.0 的类型差异（`set_config_option` 响应快照等 SDK 1.3.0+ 行为）零回归。

### Phase 2：packages/agent-controller（TDD：T-CFG1~4 / T-VER1~2 / T-CAP1~2 / T-ATT 映射先红）

1. `src/version.ts`（新增，D7 单源）：`createRequire(import.meta.url)('../package.json')` 导出 `CONTROLLER_VERSION`（复用 `socketio-client.ts:38` 范式）；`socketio-client.ts:38-40` 改引用同源。
2. `src/acp/bridge.ts`（修改）：
   - `:798` `clientInfo.version` 改 `CONTROLLER_VERSION`；`src/acp/sync-bridge.ts:58` 同改。
   - `setConfigOption`（:680-698）字符串二次归一（D2）：`value` 为字符串时按本地 `this.configOptions` 中该 `configId` 的 `type==='boolean'` 归一为布尔再发 `{value, type:'boolean'}`（防御旧上游字符串形态）；无定义信息时维持现状 `{value}`。
   - `processPrompt` parts 分支（:740-748）扩展非文本映射（D6）：`audio` → `{type:'audio', data, mimeType}`、`resource` → `{type:'resource', ...}`、`resource_link` → `{type:'resource_link', uri, ...}`（字段口径对齐契约 §2.6 扩展与 `MessageAttachmentInput`）。
3. `src/acp/capabilities.ts`（修改，D10）：`'prompt.image'`（:50）与 `'session.additionalDirectories'`（:49）`'none'` → `'full'`；`PLATFORM_LIMITATION`（:115-116）两键文案移除/改写。
4. `src/socketio-client.ts` `acp:list-sessions` 处理器（:1144-1173，修改）：确认 `data.cursor` 透传 `sync-bridge.listSessions(cwd, cursor)`，缺则补（F13）。
5. 测试先红：
   - **T-CFG1** bridge 布尔分支 wire 形态 `{type:'boolean', value: true|false}`；**T-CFG2** 字符串二次归一（`'true'/'false'` 按快照归一、未知 configId 维持字符串）；**T-CFG3** 非 boolean 配置项零回归；**T-CFG4** `acp:config-options` 快照回发零回归（既有 bridge.test.ts :534 断言）；
   - **T-VER1** bridge / **T-VER2** sync-bridge `clientInfo.version` === `package.json.version`；
   - **T-CAP1** `capabilities.test.ts` 断言回填（:66/:70 `partial` → `full`，T-C2 顺序断言同步）；**T-CAP2** `AgentCapabilityPanel` 不再误显 partial（快照级）；
   - **T-ATT1** `processPrompt` parts 非文本映射矩阵（audio/resource/resource_link + text/image 零回归、保序）；
   - **T-CUR** socketio-client cursor 透传（并入 T-ATT 同文件或独立用例）。

### Phase 3：servers/controller-api（TDD：T-CFG6~7 / T-TITLE1 先红）

1. `src/services/socketio.ts`（修改，D3）：注册 `onEvent(socket, 'acp:set-config-option:result', ...)`（对齐 `acp:initial-config:result` :515 范式）——白名单校验（sessionId/configId 非空、`success` 布尔、`error` 截断 200，非法丢弃 + `logger.warn`）；成功 → 清 pending（快照已由 `acp:config-options` 链路落库推送，零重复写）；失败 → 发布失败回执。
2. `src/services/session-command.ts` `handleAcpSetConfigOption`（:423-441，修改，D4）：下发前登记 pending（`sessionId+configId` → 超时 timer，对齐既有命令 ack 时限口径）；`acp:set-config-option:result` 到达即清；超时未回执按失败处理并推失败回执（旧 agent-gear 不回传防悬挂）。
3. 失败回执通道（D3，对齐 `protocolVersionMismatch` 范式）：publish `session:status` 载荷附加 `configOptionError: {configId, error}`；agent-api session-sse 消费为 SSE `session_error`（领域模型口径 `50/00:119`）。
4. `src/services/acp-session-manager.ts`（修改，D5）：
   - `processControllerMessage` switch（:370-391）增 `case 'session_info_update'`：**不落 `AcpMessage`**，提取 `title`（非空且变更时）`Session.findByIdAndUpdate(sessionId, {title})` + `publishStatus(currentStatus, undefined, {title})`（extra 白名单增 `title`）；无 title 仅忽略（不误改标题）。
   - `publishConfigOptions`（:799-）零改动（成功快照复用）。
5. `src/services/acp-session-sync.ts`（修改）：`:92` emit 载荷增 `cursor`（来自命令载荷）；`:269` Redis 结果键回传含 `nextCursor`（agent-gear 已回传，确认透传）。
6. 测试先红（扩展 `session-command.test.ts` / `acp-session-manager.test.ts` / `acp-session-sync.test.ts`）：
   - **T-CFG6** result 监听三态：成功清 pending / 失败推 `configOptionError`（含 configId + 文案）/ 超时按失败；非法载荷丢弃；
   - **T-CFG7** 旧版 agent-gear 无回执超时兜底（不无限等待）；
   - **T-TITLE1** `session_info_update` 更新 `Session.title` + `title` extra 推送、**不落 AcpMessage**；无 title 不误改；高频同值幂等（变更才写库/推送，R6）。

### Phase 4：servers/agent-api（TDD：T-CFG5 / T-ATT / T-ADIR / T-CUR 先红）

1. `src/services/session.ts` `setConfigOption`（:887-902，修改，D1/D2）：从 `session.configOptions` 查 `configId` 定义；`type==='boolean'` 时仅接受 `"true"`/`"false"`（大小写归一）→ 转布尔随命令下发（载荷 `value: boolean`）；非法值抛 `BAD_USER_INPUT`（文案含 configId）；非 boolean 类型字符串原样（零回归）。
2. `src/services/session.ts` `addMessage`（:1254-1333，修改，D6）：扩展 `attachments` 参数——校验 type ∈ `image|audio|resource|resource_link`、按类归一进 `parts`（audio/resource/resource_link 与 text/image 同口径保序），过滤/12MB 上限/metadata={parts} 沿用既有口径；attachments 与 parts 共存时 parts 在前、attachments 追加（保序）。
3. `additionalDirectories` 透传（修改）：`resumeSession`/创建入口 → `session:command`（`acp:start`/`acp:resume`）载荷增 `additionalDirectories`（契约 §2.4/:117、§2.11/:406 已有字段口径，F10——接线使既有字段真正收到值）；`supportsAdditionalDirectories=false` 时不下发（bridge :355 已有空数组不发的归一）。
4. `src/services/session-import.ts` `listHistorySessions`（:44-95，修改，D8）：增 `cursor?: string` 入参，命令载荷携 `cursor`，结果返回 `{sessions, nextCursor}`（过滤已存在会话后 `nextCursor` 原样透出）。
5. `src/graphql/resolvers/session.ts` + `src/graphql/schemas/session.ts`（修改，双写）：`sendSessionMessage` args 增 `attachments`；`resumeSession` args 增 `additionalDirectories`；`listHistorySessions` 增 `cursor` 返回 `HistorySessionPage`；`setSessionConfigOption` 错误码 `BAD_USER_INPUT` 白名单透传。
6. 测试先红（扩展 `services/session.test.ts` / `session-import.test.ts` / `graphql/resolvers/session.test.ts` / `graphql/schemas/session.test.ts`）：
   - **T-CFG5** 校验转换矩阵：`'true'/'false'/大小写` 归一、非法值 `BAD_USER_INPUT` 且**不下发**、非 boolean 零回归、命令载荷 `value: boolean`；
   - **T-ATT2~3** attachments 归一/透传（四类矩阵、attachments+parts 保序、12MB 口径、非法 type 拒绝）；
   - **T-ADIR1~3** `additionalDirectories` 创建/恢复入口 → 命令载荷全链路（不支持时不下发、常规会话零回归）；
   - **T-CUR1~2** cursor 透传 + `nextCursor` 透出 + 过滤已存在会话口径（分页不重不漏）。

### Phase 5：apps/agent-web（TDD：T-CFG8~9 / T-CHUNK / T-TITLE3 / T-CUR 前端先红）

1. `src/components/session/ConfigOptionsPanel.tsx`（修改，D11）：boolean 提交前显式校验（仅 `'true'/'false'`，非法不发请求）；监听 SSE `session_error`（`configId` + 文案）inline/toast 错误提示；失败后状态展示修正为真实值（消费 `status` extra `configOptions` 快照回读，F14 既有通道）。
2. `src/components/session/MessageList.tsx` / `MessageItem.tsx`（修改，D5/提案实现点 3）：`mergeMessageChunks` 放弃「仅提取 text」——文本合并（debounce/flush）保持，非文本块按独立内容块**复用 `ContentBlockView`**（`ContentBlockRenderer.tsx:61`）按消息序稳定渲染；历史导入与实时流同一渲染路径；文本合并零回归（T-CHUNK2）。
3. `src/components/session/MessageItem.tsx`（修改）：历史遗留 `session_info_update` 文本消息优雅降级（不渲染原始 JSON，轻量占位或隐藏，PRD 异常表口径）。
4. `src/components/session/SessionView.tsx`（修改）：SSE 处理 `title:changed`（对齐 `mode:changed` :451 范式）→ 更新 Apollo cache `session.title`（顶栏 `SessionHeader` :112 与会话列表 `HomePage` :175 跟随实时刷新）。
5. 历史会话导入（修改）：消费 `listHistorySessions(cursor)` 新签名，「加载更多」按 `nextCursor` 续拉、末页入口消失（PRD 异常表）；`mutations.ts` attachments 增补（`sendSessionMessage` 携 audio/resource/resource_link 附件）。
6. 测试先红：
   - **T-CFG8** boolean 校验（非法不发请求）；**T-CFG9** 失败提示 + 状态修正为真实值；
   - **T-CHUNK1** image/audio/resource/resource_link 渲染；**T-CHUNK2** 文本合并零回归；**T-CHUNK3** 文本与非文本交错顺序稳定；**T-CHUNK4** 历史回看同源渲染；
   - **T-TITLE3** `title:changed` 实时刷新 + 消息流不渲染原始 JSON（遗留消息降级）；
   - **T-CUR** 前端「加载更多」/末页收敛（组件测试）。

### Phase 6：测试收口

1. `tests/api`（新增 `api-` 用例，**API-ACPB1~6**）：布尔配置设置成功/失败回执（fake controller 注入 `acp:set-config-option:result` 失败 + 超时变体，SSE 收 `session_error` 含 configId）；attachments 全链路可达 bridge（fake 上游断言 `acp:message` parts）；`additionalDirectories` 透传；cursor 分页不重不漏；`session_info_update` → `Session.title` 更新 + SSE `title:changed` 且不落消息。
2. `tests/e2e`（**E2E-ACPB1~4**）：配置开关切换生效与失败提示/状态修正；Agent 输出图片/音频/资源主对话流完整渲染；会话标题实时更新且消息流无原始数据文本；历史列表分页加载更多。
3. 全量回归：四包单测 + build +（agent-web）lint 全绿；既有会话/配置/消息渲染用例零回归（含 `session-command.test.ts:922` 既有布尔断言、`bridge.test.ts:534` 快照断言）。
4. **零协议破坏验证**（验收）：现有 8 款 ACP Server 在 ACP v1（SDK 1.9.0）下启动、对话、审批、停止全部正常（既有 8 款手测清单 + ACP 回归，对齐提案 §10）。

### Phase 7：文档与领域模型收口

1. 领域模型同步（§5）复核：代码实现与领域文档一致（以代码为准回写修正）。
2. `docs/engineering/AGENTS.md`「实现计划」追加本计划条目（随本计划同 PR）。
3. AGENTS 口径收口：`packages/agent-controller/AGENTS.md`（version.ts 单源、capabilities 口径、clientInfo 版本随包版本）；`servers/controller-api/AGENTS.md`（result 回执监听、`session_info_update` 元信息口径）；`servers/agent-api/AGENTS.md`（配置项类型校验、attachments/additionalDirectories/cursor 透传）；`apps/agent-web/AGENTS.md`（多模态渲染与标题实时口径）如涉及。

## 5. 领域模型同步

50-会话与交互 与 30-控制器 三文件已随提案阶段同步（`00-上下文概览.md` L87-88/L118-119、`01-聚合与实体.md` L20/L26/L103、`30-控制器/00-上下文概览.md` `session/list` cursor 口径），本计划**复核 + 按实现口径校正**（随本计划同 PR 落地）：

- `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`：
  - L119 `acp:set-config-option:result` 行：「失败经 `session_error` 同步」落地为具体口径——`session:status` 载荷 `configOptionError:{configId,error}` → SSE `session_error`（对齐 `protocolVersionMismatch` 范式），成功走既有 `acp:config-options` 快照链路；实现后按代码回写措辞。
  - L87 标题实时更新口径复核：补充「经 `session:status` `title` 字段 → SSE `title:changed`」具体通道。
- `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`：`configOptions.currentValue` 布尔语义（L26）与 `title` 实时更新（L20）复核，以实现为准回写。
- `docs/knowledges/domain/30-控制器/00-上下文概览.md`：`session/list` cursor 分页口径（`HistorySessionPage`/`nextCursor` 形态）随 Phase 0 契约定稿回写。
- `00-领域模型库-索引.md` / `02-上下文地图.md`：无上下文增删，本期不动。
- 实现中发现代码事实与领域模型不一致时，**以代码为准回写修正**对应上下文文档（common-rules「Domain Model Sync」）。

## 6. 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | Boolean 类型校验权威落点 = agent-api 服务端按 `configOption.type` 校验转换；契约 `setSessionConfigOption(value: String!)` 签名不动，仅注释增补口径 | 提案 D1 沿用：零契约破坏，语义由服务端权威裁决；存量字符串调用方继续可用 |
| D2 | 命令载荷布尔化：agent-api 归一后以 `value: boolean` 下发，controller-api `value !== undefined` 既有放行零改动（`session-command.test.ts:957` 已断言布尔载荷），bridge 布尔分支命中；bridge 对字符串形态按本地 `configOptions` 快照二次归一（防旧 agent-api/旧调用方） | F5/F3：wire 正确性由 bridge 兜底（提案 D2）；controller-api 中继层零类型改动最小化 |
| D3 | 回执通道复用既有范式：controller-api `onEvent` 监听 `acp:set-config-option:result`（对齐 `acp:initial-config:result` :515）；成功零新增（bridge 已随响应快照 emit `acp:config-options` → `publishConfigOptions` 落库 + `status` extra `configOptions` 推送，F14）；失败/超时经 `session:status` 载荷 `configOptionError` → session-sse 新增 SSE `session_error`（对齐 `protocolVersionMismatch` 广播范式） | F14：`session_error` 为领域模型既定口径（50/00:119）；复用 `session:status` 附加字段范式零新增 Redis 通道（提案 D3 修正为「`session:status` 载荷扩展」而非独立事件名凭空新增） |
| D4 | 回执超时兜底：`handleAcpSetConfigOption` 下发时登记 pending + 超时 timer（对齐既有命令 ack 时限口径），`result` 到达即清；超时按失败推 `session_error` | 提案 D9：旧版 agent-gear 不回传 result 时防悬挂，失败可感知可重试 |
| D5 | `session_info_update` 实时处理：`processControllerMessage` 增 `case 'session_info_update'`——不落 `AcpMessage`（提案 D4「元信息事件/跳过消息落库」取跳过方案），`title` 变更才更新 `Session.title` + `publishStatus(currentStatus, extra{title})`；session-sse 增 `broadcastTitleChanged`（SSE `title:changed`）+ status extra 白名单增 `title`；历史导入 `loadSession`（socketio-client.ts:1217）零改动；前端对遗留 `type:'text'` 原始 JSON 消息优雅降级 | F8：消除「原始 JSON」渲染与消息污染；`mode:changed`/`model:changed` 既有广播范式直接对齐；无 title 不误改（PRD 异常表） |
| D6 | `attachments` 归一进既有 `parts` 链路（保序）：resolver 声明 → `addMessage` 归一（audio/resource/resource_link 与 text/image 同口径，12MB 上限沿用）→ `acp:message` `AcpPromptPart` 契约扩展三类 → bridge `processPrompt` parts 分支映射非文本块 | F9/F16：parts 保序链路自 2.17.0 既有（提案 D6 全链路接线）；bridge 已支持非文本 ContentBlock，仅补 parts 映射；不走 `attachments` 备选形态避免双形态漂移 |
| D7 | `clientInfo.version` 抽 `packages/agent-controller/src/version.ts` 单源（`createRequire` 读 `package.json`），bridge/sync-bridge/socketio-client 三处同源引用 | F12/提案 D7：消除 `1.1.5`/`1.0.0` 双硬编码与再次漂移；复用 socketio-client 既有范式 |
| D8 | `session/list` cursor 四层透传：GraphQL `listHistorySessions` 增 `cursor: String` 并改返回 `HistorySessionPage { sessions nextCursor }`（**GraphQL 返回结构变更**，唯一调用方 agent-web 同批改造）→ session-import 命令载荷 → acp-session-sync emit → socketio-client → sync-bridge（已支持） | F13/提案 D8：前端可直接分页消费；ACP WS 层零破坏（cursor 为载荷可选字段）；GraphQL 非 ACP 协议面，前后端同批发布可控 |
| D9 | SDK 版本策略：三包精确锁定 `"1.9.0"`（禁 `^` 浮动），lockfile 同步；controller-api 1.3.0 → 1.9.0 类型差异以 build/test 验证零回归 | 提案 D10：消除跨包版本漂移是本期目标；2.x 留后续阶段 |
| D10 | capabilities 修正范围 = `prompt.image` + `session.additionalDirectories` 两键（`'none'`→`'full'` + PLATFORM_LIMITATION 文案随接线移除），`capabilities.test.ts` 语义演进回填断言（含 T-C2 顺序断言） | F11/提案 D11：避免修复一半造成新的陈旧状态；common-rules Test Pitfalls「状态机语义演进要回填测试断言」 |
| D11 | 失败提示与状态修正：前端 ConfigOptionsPanel 提交前显式校验 boolean；失败经 SSE `session_error`（configId + 文案）提示，状态修正 = 消费 `status` extra `configOptions` 快照回读真实值（回读通道零新增） | PRD 功能点 2「失败后配置项状态展示修正为真实值」；F14 快照通道既有 |
| D12 | TDD 红-绿-重构全程；新用例前缀 `T-CFG*/T-CHUNK*/T-TITLE*/T-ATT*/T-ADIR*/T-CUR*/T-CAP*/T-VER*/T-SDK*`，API/E2E 增量 `API-ACPB*/E2E-ACPB*`，双写守卫扩展既有 schema 测试 | 提案 D12/仓库规范强制；与既有测试编号空间隔离 |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd packages/agent-controller && pnpm run test -- src/acp/bridge.test.ts src/acp/capabilities.test.ts src/version.test.ts
cd packages/agent-controller && pnpm run test
cd servers/controller-api && pnpm run test -- src/services/session-command.test.ts src/services/acp-session-manager.test.ts src/services/acp-session-sync.test.ts
cd servers/agent-api && pnpm run test -- src/services/session.test.ts src/services/session-import.test.ts src/graphql/resolvers/session.test.ts src/graphql/schemas/session.test.ts
cd apps/agent-web && pnpm run test -- src/components/session

# 类型 / 构建 / Lint（SDK 升级后三包必跑）
cd packages/agent-controller && pnpm run build && pnpm run test
cd servers/controller-api && pnpm run build && pnpm run test
cd servers/agent-api && pnpm run build && pnpm run test
cd apps/agent-web && pnpm run build && pnpm run lint && pnpm run test

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md）
aspire start && aspire wait agent-api
cd tests/api && API_URL=<agent-api>/graphql CONTROLLER_API_URL=<controller-api> \
  INTERNAL_API_TOKEN=<token> pnpm test -- src/agent-api/<acp-baseline>.test.ts

# E2E（端口以 aspire describe 为准，见 tests/e2e/AGENTS.md；与 API 套件串行执行）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test <acp-baseline>.spec.ts --workers=1
```

## 8. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | controller-api SDK 1.3.0 → 1.9.0 类型/行为差异引入回归 | Phase 1 独立先行 + 三包 build/test 硬验证（T-SDK1）；发现类型差异就地修复零跳过 |
| R2 | 新旧组件混跑（旧 agent-gear 不回传 result / 旧上游传字符串） | D3/D4 超时兜底防悬挂；D2 bridge 字符串二次归一；契约零破坏保证混跑（提案 §9 回滚口径） |
| R3 | `session_info_update` 不再落消息改变历史口径（回看缺元信息行） | 仅影响新消息；遗留 `type:'text'` 消息前端优雅降级不渲染原始 JSON；`loadSession` 导入路径零改动 |
| R4 | 各 ACP Server `session/list` cursor 实现差异导致分页重/漏 | T-CUR 单测 + API 分页「不重不漏」集成断言；`nextCursor` 缺省即末页收敛（PRD 异常表） |
| R5 | attachments 非文本块体积超限 / 顺序错乱 | 沿用 parts 12MB 上限口径（R9 既有）；T-ATT 保序矩阵锁定 |
| R6 | 高频 `session_info_update` 引发标题写库/推送风暴 | 仅 title 变更才写库与推送（T-TITLE1 幂等断言）；`session:status` 为低频通道不逐条开 span（可观测规范） |
| R7 | `listHistorySessions` 返回结构变更破坏调用方 | GraphQL 非 ACP 协议面；唯一调用方 agent-web 同批改造（D8）；发布顺序保证前后端同批 |
| R8 | 能力矩阵状态语义变更造成测试基线腐化 | D10 显式回填 `capabilities.test.ts` 断言（含顺序断言）；`AgentCapabilityPanel` 展示回归确认 |

回滚：各层独立可回滚（提案 §9）——agent-gear → controller-api → agent-api → agent-web 逐层回退；SDK 版本回退即整体回滚（lockfile 一并回退）；GraphQL 结构变更随前后端同批发布/回退；无数据迁移，`Session.title` / 配置项快照写入为幂等更新零残留。

## 9. 验收 checklist

- [ ] 契约评审通过（`agent-session.graphql`：`setSessionConfigOption` 注释口径 + `sendSessionMessage`/`resumeSession` 注释 + `listHistorySessions(cursor)`/`HistorySessionPage`；`agent-session-websocket.md`：§2.21/§2.21.1 口径、`session_info_update` 节、`AcpPromptPart` 三类扩展、`acp:list-sessions` cursor；与手写 schema 双写全等）。
- [ ] 功能点 1/2（布尔配置生效 + 失败反馈）：切换后 ACP wire 发 `{type:'boolean', value: bool}` 且 Agent 行为跟随；非法取值不下发有提示；失败界面明确报错且状态修正为真实值；文本/枚举零回归。
- [ ] 功能点 3（多模态渲染）：image/audio/resource/resource_link 主对话流完整渲染；文本零回归；历史回看同源呈现。
- [ ] 功能点 4（标题实时）：`session_info_update` 后会话列表/顶栏标题实时刷新；消息流无原始数据文本；历史导入表现不变。
- [ ] 功能点 5（输入补齐）：音频/资源/资源链接附件 Agent 收到完整内容；附加工作目录可访问（不支持时优雅降级）；文本/图片/无附件零回归。
- [ ] 功能点 6/7/8（能力与版本、分页、SDK）：能力面板不再误显 partial；客户端版本显示随包版本；历史列表可续拉不重不漏、末页收敛；三包 SDK 均精确 1.9.0 无漂移、build/test 全绿。
- [ ] 单元测试覆盖达标（T-CFG1~9、T-CHUNK1~4、T-TITLE1/3、T-ATT1~3、T-ADIR1~3、T-CUR1~2、T-CAP1~2、T-VER1~2、T-SDK1 先红后绿；覆盖率 ≥ 80%）。
- [ ] API/E2E 通过（API-ACPB1~6、E2E-ACPB1~4 + 既有套件零回归）；E2E 与 API 串行执行。
- [ ] **零协议破坏**：现有 8 款 ACP Server 在 ACP v1（SDK 1.9.0）下启动、对话、审批、停止全部正常。
- [ ] 领域模型同步完成（§5 复核 + 以代码为准回写）；`docs/engineering/AGENTS.md` 索引与四份包 AGENTS 口径收口。

## 10. 相关文档

- 关联提案：[[../proposals/20261129-fix-acp-v1-baseline-fix.md]]（§1.4 代码事实 F1~F16、§3 API 设计、§5 实现点 1~7、§6 决策 D1~D12、§8 测试矩阵）
- 关联 PRD：[[../../product/draft/20261129-acp-v1-baseline-fix.md]]（功能点 1~8、验收标准、异常与边界）
- 需求来源：[Deliay/z-agent-gear#627](https://github.com/Deliay/z-agent-gear/issues/627)；需求总 PR：[PR #629](https://github.com/Deliay/z-agent-gear/pull/629)（feat/acp-v1-baseline-fix → main）；上游调研报告 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、Phase 0 父 Issue [#626](https://github.com/Deliay/z-agent-gear/issues/626)
- 关联 Contract：`contracts/agent-session.graphql`（修改）、`contracts/agent-session-websocket.md`（修改）、`contracts/agent-controller-websocket.md`（零改动）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync）、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`、`docs/knowledges/domain/30-控制器/00-上下文概览.md`
- 先例参考：[[20261127-fix-question-timeout-300s.md]]（跨四端口径同步与长超时测试注入先例）、[[20261105-feat-session-interaction-content-preview.md]]（parts 有序链路与 `acp:message` 透传先例）

## 11. 实现记录（2026-11-29）

- **Phase 0 契约**：`agent-session.graphql` 增补 `HistorySessionPage` / `listHistorySessions(cursor)` 与三处注释口径；`agent-session-websocket.md` 增补 §2.7.1 `session_info_update`、`AcpPromptPart` 五类扩展、`acp:list-sessions` cursor/nextCursor 与 §2.21/§2.21.1 回执口径。
- **Phase 1 SDK**：`servers/controller-api` 与 `apps/agent-web` 精确锁定 `1.9.0` 并更新各自 `pnpm-lock.yaml`；`T-SDK1` 守卫落 `packages/agent-controller/src/version.test.ts`。
- **Phase 2 agent-controller**：新增 `src/version.ts` 单源；bridge `setConfigOption` 字符串二次归一 + `mapPromptPart` 五类映射；sync-bridge/socketio-client 同源版本；capabilities `prompt.image` / `session.additionalDirectories` → `full` 并回填断言。
- **Phase 3 controller-api**：`acp:set-config-option:result` 监听 + pending/超时兜底（默认 15s、构造参数可注入）；`session_info_update` 元信息分支（不落消息、title 变更幂等）；`title`/`configOptionError` 经 `session:status` 扩展；`list-sessions` cursor/nextCursor 与 `additionalDirectories` 透传。
- **Phase 4 agent-api**：`setConfigOption` 按 `configOption.type` 校验转换；`addMessage` attachments 归一进有序 parts；`additionalDirectories`（create/resume）与 `listHistorySessions(cursor)` 接线；resolver/schema 双写。
- **Phase 5 agent-web**：`MessageList` 有序片段合并 + `MessageItem` 复用 `ContentBlockView`；遗留 `session_info_update` 降级；SSE `title:changed` / `session_error` 消费；`ConfigOptionsPanel` 校验与失败提示；历史会话分页「加载更多」。
- **单元测试**：四包全绿（agent-controller 753、controller-api 712、agent-api 2691、agent-web 1639；以本轮实测为准，后续用例增减不再回写具体数字）。
- **API 测试**：新增 `tests/api/src/agent-api/acp-baseline-fix.test.ts`（API-ACPB1~6：配置项失败/成功、`session_info_update` 标题、attachments 全链路、additionalDirectories 到 `acp:start`、历史分页不重不漏），并更新 `history-session-sync` 返回结构与分页用例。
  Aspire 实测：`pnpm exec vitest run src/agent-api/acp-baseline-fix.test.ts` → 6 passed。
- **E2E 测试**：新增 `tests/e2e/src/acp-baseline-fix.spec.ts`（E2E-ACPB1~3：布尔配置失败与快照修正、多模态渲染、标题实时刷新），`E2E-ACPB4` 历史分页落在 `settings-history-session.spec.ts`。
  Aspire 实测（连续 2 次）：`pnpm exec playwright test --grep "E2E-ACPB" --workers=1` → 4 passed / 4 passed（image 夹具使用合法 1x1 PNG base64，避免 onError 降级导致的时序 flaky）。
- **返工修订（2026-11-29）**：手写 `CreateSessionInput` 补 `additionalDirectories` + 双写守卫；控制面补 sessionId/configId/title 上限与超时发布异常兜底；纯非文本消息不挂复制操作条。
