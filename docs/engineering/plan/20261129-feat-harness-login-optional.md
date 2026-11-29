# Harness 登入作为可选项 实现计划

- **日期**：2026-11-29
- **需求**：Issue Deliay/z-agent-gear#633「Harness 登入作为可选项」
- **上游**：PRD `docs/product/draft/20261129-harness-login-optional.md`、技术提案 `docs/engineering/proposals/20261129-feat-harness-login-optional.md`
- **需求总分支**：`feat/harness-login-optional`
- **目标**：Harness 登入/登出从「每会话自动发起」改为「设置中主动发起」；登录态长期保持、去强制化、未登录温和提示；登录从可选项降级为设置项。

## 1. 目标与范围

### 1.1 目标

1. **登录成为设置中的主动操作**：设置页新增「Harness 登录」分区，提供「立即登录」「登出」入口，登录流程复用现有 `HarnessLoginDialog`。
2. **登录态长期保持**：取消 `KIMI_AUTH_CACHE_TTL_MS` TTL 强制刷新；`kimi login`/`kimi logout` 命令退出码 0 即视为成功（不依赖 `kimi stat` 瞬时翻转，按提案功能点 5 的口径）。
3. **未登录提示温和化**：不再自动弹登录框；kimi 类型会话检测未登录时仅提示「请到设置页登录」，已登录会话正常使用。
4. **主动登出**：支持 `kimi logout` 及/或删除 `~/.kimi-code/credentials` 回退实现，登出后本地缓存失效。
5. **Harness 登录从可选项降级为设置项**：申请分配时不再关联 `harness:login-required` 待办；`startWork` 前置登录拦截移除。

### 1.2 范围

- **改**：`packages/agent-controller`（auth-gate 去强制化 + 登出 + 登录态探测 + 三命令处理）、`servers/controller-api`（harness-login-manager 三命令下发 + 结果键写回）、`servers/agent-api`（`harnessLoginStatus` / `startHarnessLogin` / `logoutHarness` schema 与 resolver + settings origin 不建待办）、`apps/agent-web`（设置页分区 + 会话温和提示 + 版本门禁隐藏）、`contracts/`（settings.graphql / agent-session.graphql / agent-session-websocket.md）。
- **不改**：现有「会话分配 / 待办 / 对话中 `respondHarnessLogin`」链路全保留（未登录仍会创建待办并弹 `HarnessLoginDialog`）；`HarnessLoginDialog` 本体不动；不引入持久化 `HarnessLoginState` 模型（沿 20261025 plan D1）；`kimi code start` 不加自动登录。
- **版本**：agent-gear `package.json` `2.25.0` → `2.26.0`。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约先行] --> P1[Phase 1 agent-gear 2.26.0]
    P1 --> P2[Phase 2 controller-api]
    P2 --> P3[Phase 3 agent-api]
    P3 --> P4[Phase 4 agent-web]
    P4 --> P5[Phase 5 测试收口]
    P5 --> P6[Phase 6 文档与领域模型]
```

每个 Phase 遵循 TDD 红-绿-重构：先写测试（红）→ 最小实现（绿）→ 重构收口。

## 3. 代码事实核对（F）

| # | 事实 | 证据 | 结论 |
|---|------|------|------|
| F1 | Harness 登录链路现状全程 Redis Pub/Sub，无结果键无轮询 | `controller-api/services/harness-login-manager.ts` 发布 `harness:login:required`、订阅 `harness:login:succeeded/failed/cancelled`；`agent-api/services/harness-login-subscriber.ts` 双频道订阅 | 提案「结果键轮询」属新增能力，先例为 `session-auth-service.ts`（500ms × 120，EX 120） |
| F2 | agent-api 无 harness-login-service，`respondHarnessLogin` 为 fire-and-forget | `agent-api/src/graphql/resolvers/todo.ts:136-164` 直接 publish，无超时轮询 | 新增 `services/harness-login-service.ts` 落结果键，登录/登出/状态查询统一走它 |
| F3 | `~/.kimi-code/credentials` 代码零引用 | 20261025 plan D1「平台不读写、不解析凭证文件」；全仓 grep 仅文档提及 | stat `*.json` 存在性判定与登出删除属**有意收窄放宽**（见 D5/D6） |
| F4 | `ensureFresh()` / `hadToken` 是 kimi CLI 内部行为 | `kimi-login.ts:8` TTL 常量、`socketio-client.ts:785/:828/:1010` 三处 `authGate.ensure` 强制拦截 | TTL 语义与强制拦截是本仓代码，直接删除/降级即可，不依赖 CLI 改动 |
| F5 | `KIMI_AUTH_CACHE_TTL_MS` 硬编码 5 分钟（`DEFAULT_KIMI_AUTH_CACHE_TTL_MS=300_000`）且无外部配置面 | `kimi-login.ts:8`、`auth-gate.ts:81-82/:116-117` | TTL 语义整体下线，常量随 Phase 1 删除 |
| F6 | agent-gear 版本策略三处生效 | `acp-runtime-manager.ts:256` 阻断、`bridge.ts:890` harness 可用性、`bridge.ts:762` 自愈 | 版本门禁沿 `agentGearVersion` / `compareVersions`，阈值 2.26.0（D8） |
| F7 | harness:login:succeeded 会 `DEL acp:options:<controllerId>:kimi_code` | `harness-login-manager.ts:226-227` | 登出/登录成功后必须同路径失效 options 键，防旧授权参数残留 |
| F8 | 三处 `authGate.ensure` 调用点语义不同 | `socketio-client.ts:785`（会话 start）、`:828`（startWork）、`:1010`（发消息） | `:785/:1010` 降级为探测+提示；`:828` 拦截整体移除（功能点 5） |
| F9 | `HarnessLoginRequestData` 现含 `url` / `userCode` | `contracts/agent-session.graphql:362-372` | 原计划精简为 `{requestId, controllerId, serverType}`（D12），**实现期裁决改为保留完整字段**（会话源回放 + settings 源仅 SSE，见 I2/R13） |
| F10 | 前端 `HarnessLoginDialog` 全站单例、store 驱动 | `MainLayout.tsx:356` 挂载、`useUserEventStream.ts:113-129` 写 store | 设置页登录复用同 dialog，不新建组件 |
| F11 | `useSettingsOverview()` 已有 11 个消费点先例 | `stores/settingsOverview.ts`、`HealthDashboard.tsx` 等 | 设置页分区数据取自该 store，`HarnessLoginStatus` 并入 `SettingsOverview` |
| F12 | 测试基建齐全 | `auth-gate.test.ts`（T-AG1~7）、`harness-login-manager.test.ts`、`harness-login-subscriber.test.ts`、`tests/api/src/agent-api/harness-login.test.ts`、`tests/e2e/src/harness-login.spec.ts` | 既有用例按新语义改写/扩展，不另起炉灶 |

## 4. 实现步骤

### Phase 0 契约先行

| 文件 | 修改 |
|------|------|
| `contracts/settings.graphql` | 新增 `enum HarnessLoginStatus { LOGGED_IN LOGGED_OUT UNKNOWN }`；`SettingsOverview` 增字段 `harnessLoginStatus: HarnessLoginStatus!`（默认 degrade 为 `UNKNOWN`，沿现有 14 分支 degrade 口径为第 15 分支） |
| `contracts/agent-session.graphql` | 新增 mutation 与 query（`HarnessLoginRequestData` **保持完整字段**：会话源仍落库并回放 `trigger/url/userCode/expiresAt`，settings 源不建待办——见 I2/R13，原「精简为 {requestId, controllerId, serverType}」已被取代）；新增 mutation `startHarnessLogin(input: StartHarnessLoginInput!): StartHarnessLoginPayload!`、`logoutHarness(input: LogoutHarnessInput!): LogoutHarnessPayload!`，新增 query `harnessLoginStatus(controllerId: ID!, serverType: ServerType!): HarnessLoginStatus!` |
| `contracts/agent-session-websocket.md` | 三下行命令：`harness:login:start` / `harness:logout` / `harness:login:status`（payload 均含 `requestId`）；两新上行事件：`harness:logout:result` / `harness:login:status:result`；`trigger` 枚举增 `settings` |
| `contracts/AGENTS.md` | 索引如需补条目同步（与既有契约索引保持一致） |

### Phase 1 agent-gear `packages/agent-controller`（2.25.0 → 2.26.0）

| 文件 | 修改 |
|------|------|
| `src/acp/auth-gate.ts` | 移除 `ensureFresh()` 强制刷新与 `hadToken` TTL 逻辑（TTL 常量 `src/harness/kimi-login.ts:8` 一并删除）；登录态改为 stat `~/.kimi-code/credentials/*.json` 存在性判定（D6）；`AuthRequiredError` 保留但仅用于登录态探测失败的温和提示路径；新增 `reset()` 供登出后清内存缓存 |
| `src/socketio-client.ts` | `:785`（会话 start）/`:1010`（发消息）的 `authGate.ensure` 改为探测+温和提示（不抛错不弹框）；`:828`（startWork）前置登录拦截整体移除；`:1137-1143` `harness:login:cancel` 旁新增三命令监听：`harness:login:start` → `KimiLoginFlow.start()`（仿 `:1146-1160` 既有 start 流程），`harness:logout` → 登出，`harness:login:status` → 登录态探测；三者完成后 emit 对应上行事件 |
| `src/harness/kimi-login.ts` | `runKimiLogin` 支持 `logout` 子命令（D5）；登录/登出均以**退出码 0** 为成功判据（功能点 2/4）；新增 `logout()` 方法 |
| `src/acp/bridge.ts` | `:890` `kimiCodeHarnessAvailable` / `:762` 自愈分支如受版本影响同步校准（2.26.0 阈值） |
| `package.json` | `version: 2.26.0` |
| 测试 | `src/acp/auth-gate.test.ts`（T-AG1~7 按新语义改写）、`src/socketio-client.auth-gate.test.ts`、`src/harness/kimi-login.test.ts` 增登出用例（T-HLO1~4 对应） |

### Phase 2 controller-api `servers/controller-api`

| 文件 | 修改 |
|------|------|
| `src/services/harness-login-manager.ts` | 仿 `harness:login:cancel` 的定向 emit（`:281-296`）新增三命令下发：publish 专用 Redis 频道 `harness:login:start` / `harness:logout` / `harness:login:status`；新增三结果键写回（按 `origin` 分流）：`harness:login:{requestId}`（EX 120，ack `{dispatched:true}` 与终态复写同键，D3）、`harness:logout:{requestId}`（EX 120）、`harness:login:status:{requestId}`（EX 120）；登录成功后沿 `:226-227` `DEL acp:options` 键路径（F7） |
| `src/socketio.ts` | 新增两上行事件监听：`harness:logout:result`、`harness:login:status:result`，转发进 manager 写结果键 |
| 测试 | `src/services/harness-login-manager.test.ts` 增三命令下发与结果键写回用例 |

### Phase 3 agent-api `servers/agent-api`

| 文件 | 修改 |
|------|------|
| `src/services/harness-login-service.ts`（新增） | 统一登录/登出/状态查询：写结果键 → 500ms 轮询（登录回执 10 次、终态沿登录 120 次 / 登出 120 次 / 状态 12 次，EX 120，D3/D4）→ 超时抛 `GraphQLError`（文案常量见 D12）；`origin: 'settings' \| 'session'` |
| `src/graphql/schema/settings.graphql.ts` | `HarnessLoginStatus` 枚举 + `SettingsOverview.harnessLoginStatus` |
| `src/graphql/schema/agent-session.graphql.ts` | `startHarnessLogin` / `logoutHarness` mutation、`harnessLoginStatus` query（`HarnessLoginRequestData` 保持完整字段，见 I2/R13） |
| `src/graphql/resolvers/settings.ts` | `SettingsOverview.harnessLoginStatus` 解析（在线控制器 × kimi_code 出行，stat 探测委托 agent-gear；失败 degrade `UNKNOWN`，D9） |
| `src/graphql/resolvers/agent-session.ts` | `startHarnessLogin` / `logoutHarness` / `harnessLoginStatus` resolver，委托 `harness-login-service` |
| `src/graphql/resolvers/todo.ts` | `respondHarnessLogin` 保持不动（会话链路保留） |
| `src/services/harness-login-subscriber.ts` | `origin: 'settings'` 时**不创建** `harness:login-required` 待办（仍推 SSE `harness_login_required/resolved`，D10）；`HarnessLoginRequestData` 保持完整字段（D12 已被 I2/R13 取代） |
| 测试 | `tests/api/src/agent-api/harness-login.test.ts` 扩展（T-HGG/T-HGL/T-HGU/T-HGS/T-HGO/T-HLM/T-HLS/T-HLST/T-HSET，fake controller 注入沿既有基建） |

### Phase 4 agent-web `apps/agent-web`

| 文件 | 修改 |
|------|------|
| `src/components/settings/HarnessLoginSection.tsx`（新增） | 「立即登录」「登出」按钮 + `useSettingsOverview()` 读 `harnessLoginStatus`；登录触发复用全站单例 `HarnessLoginDialog`（store 驱动，F10） |
| `src/pages/SettingsPage.tsx` | `navGroups`「帐号」组增 `HARNESS_NAV_ITEM`（section id `harness-login-section`），`navItems` 由 navGroups 扁平化派生 |
| `src/components/session/HarnessLoginNudge.tsx`（新增） | 会话页温和提示条「尚未登录 Harness，请到设置页登录」（T-HNUDGE），不弹框不阻断 |
| `src/hooks/useUserEventStream.ts` / 会话页 | 未登录探测结果接入 `HarnessLoginNudge`（沿 `:113-129` 既有 store 写入模式） |
| 版本门禁 | `agentGearVersion < 2.26.0` 时隐藏设置页登录分区（D8） |
| 测试 | `tests/e2e/src/harness-login.spec.ts` 扩展（E2E-HARNESSLOGIN） |

### Phase 5 测试收口

| 编号 | 场景 | 层级 |
|------|------|------|
| T-HGG | 设置页列出在线控制器 kimi_code 出行 | API |
| T-HGL | `startHarnessLogin` 成功回执 + 终态 | API |
| T-HGU | `logoutHarness` 成功/失败 | API |
| T-HGS | `harnessLoginStatus` 三态（LOGGED_IN / LOGGED_OUT / UNKNOWN） | API |
| T-HGO | 离线 controller 报 `controller offline` | API |
| T-HLM | `harness:login:start` 命令下发与上行回传 | controller-api |
| T-HLS | `harness:logout` 命令下发与上行回传 | controller-api |
| T-HLST | `harness:login:status` 命令下发与上行回传 | controller-api |
| T-HSET | settings origin 不建待办、SSE 仍推送 | API |
| T-HNUDGE | 未登录温和提示、不弹框不阻断 | E2E |
| T-HLO1~4 | 登出子命令/退出码 0 判据/缓存失效/凭据删除回退 | 单测（agent-gear） |
| T-AG1~7 | auth-gate 新语义改写（无 TTL、探测+提示） | 单测（agent-gear） |
| API-HARNESSLOGIN | 三端点契约一致性 | API |
| E2E-HARNESSLOGIN | 设置页登录 → 会话可用 → 登出 → 提示回归 | E2E |

### Phase 6 文档与领域模型收口

- `docs/knowledges/domain/50-会话与交互/` 同步（见第 5 节）。
- `docs/engineering/AGENTS.md` 实现计划索引补本计划条目。
- PRD 验收标准逐条勾验（第 9 节 checklist）。

## 5. 领域模型同步

| 文件 | 修改 |
|------|------|
| `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` | 「工具级 Harness 登录」小节：补「登录=设置项主动发起、未登录温和提示、主动登出」口径；事件表补 `harness:login:start` / `harness:logout` / `harness:login:status` 三下行、`harness:logout:result` / `harness:login:status:result` 两上行 |
| `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md` | 「Harness 登录态（派生，不落库）」小节：结果键命名统一为 `harness:login|logout|login:status:{requestId}`（EX 120）；状态派生口径 = stat `~/.kimi-code/credentials/*.json` 存在性 |

## 6. 计划期裁决（D）

| # | 裁决 | 依据/影响 |
|---|------|----------|
| D1 | 新增两上行事件 `harness:logout:result` / `harness:login:status:result` | 提案只写了三下行命令；登录态布尔无法塞进现有 `succeeded/failed` 事件 |
| D2 | 三命令走专用 Redis 频道 + 定向 emit，不进 `session:command` | 仿 `harness:login:cancel`（`harness-login-manager.ts:281-296`），保持 harness 链路自治 |
| D3 | `startHarnessLogin` 返回发起回执不等终态；ack `{dispatched:true}` 与终态复写同一结果键 `harness:login:{requestId}` | 登录最长 30 分钟（PRD NFR），mutation 不得长轮询；仿 `session-auth-service.ts`（500ms × 10 等回执，EX 120） |
| D4 | 轮询预算：登录终态 500ms × 120 / 登出 500ms × 120 / 状态 500ms × 12（均 EX 120） | 对齐 `session-auth-service.ts` 既有先例；登出与状态命令秒级返回 |
| D5 | 登出 = 优先 `kimi logout` 子命令；不可用时删 `~/.kimi-code/credentials` 回退 + `authGate.reset()` | 功能点 4「删除或失效」双路径；CLI 子命令可用性实现期探测（F4） |
| D6 | 登录态判定 = stat `~/.kimi-code/credentials/*.json` 存在性；`KIMI_AUTH_CACHE_TTL_MS` TTL 语义整体下线 | 功能点 2 长期保持；有意收窄放宽 20261025 plan D1「不读写凭证文件」为「只 stat/删，不读不解析」（F3） |
| D7 | 未登录提示数据 = standalone query `harnessLoginStatus` 派生，不改 `acp:start` result 载荷 | 改 acp:start 会牵动 `bridges.ts:245-284` 解析与 `syncToSession`，破坏面大 |
| D8 | 版本门禁 `agentGearVersion ≥ 2.26.0` 才显示设置页登录分区；旧版隐藏入口不报错 | 沿 `agentGearVersion` / `compareVersions`（F6）；graceful degradation |
| D9（实现期修订） | `SettingsOverview.harnessLoginStatus` 取值 `HarnessLoginStatus` 三态（无 `requiresLogin`/`account` 字段，实现未引入）：候选 = 在线控制器 × `version≥2.26.0` ×（云电脑 `harnessTypes` 含 `KIMI_CODE`）；探测 `harness:login:status`；无候选/离线/版本过旧/超时/异常一律 degrade `UNKNOWN` | 对齐 `settings.graphql` 第 15 分支 degrade 口径；UNKNOWN 保守不误报 |
| D10 | settings 发起源不建待办，仍推 SSE `harness_login_required/resolved` | 只去 `createHarnessLoginTodo`（`harness-login-subscriber.ts:33`），通知链路不动 |
| D11 | 单飞行：controller 级 harness login in-flight 时 `startHarnessLogin` 拒绝 | 复用 `inFlightByController`；防止重复登录流程（`login already in progress`） |
| D12（**已被 I2/R13 取代**）| 原计划精简 `HarnessLoginRequest` 为 `{requestId, controllerId, serverType}`；实际保留完整字段（会话源回放 + settings 源仅 SSE） | 字段已冗余（`agent-session.graphql:362-372`）；失败抛 `GraphQLError`，文案常量：`controller offline` / `login already in progress` / `controller agent-gear version too old` / `harness login timed out` |
| D13 | 测试编号沿提案 §8.3（T-HGG/T-HGL/T-HGU/T-HGS/T-HGO/T-HLM/T-HLS/T-HLST/T-HSET/T-HNUDGE/API-HARNESSLOGIN/E2E-HARNESSLOGIN） | 与提案测试矩阵可追溯 |
| D14 | `HarnessLoginStatus` 定义落 `contracts/settings.graphql`，session schema 引用 | 设置域归属；session 侧只引用枚举不重复定义 |

## 7. 命令参考

```bash
# 质量门（各子项目内执行）
npm run typecheck && npm run lint && npm test

# agent-gear 单测
cd packages/agent-controller && npm test

# controller-api / agent-api 单测
cd servers/controller-api && npm test
cd servers/agent-api && npm test

# API 集成测试（fake controller 注入，沿 tests/api 既有基建）
cd tests/api && npm test -- harness-login

# E2E
cd tests/e2e && npx playwright test harness-login

# 编排启动（联调）
aspire start
```

## 8. 风险与回滚

| 风险 | 缓解 |
|------|------|
| stat 存在性判定误报（凭据文件存在但已失效） | 探测失败/异常统一 degrade `UNKNOWN`（D9）；前端 `UNKNOWN` 展示「未知」且**不渲染会话温和提示**（旧版 <2.26.0 控制器恒 UNKNOWN 且设置入口被 D8 隐藏，避免虚假引导），不阻断使用 |
| `kimi logout` 子命令不存在/行为差异 | D5 双路径回退（删凭据文件 + `authGate.reset()`）；单测覆盖两路径（T-HLO3/T-HLO4） |
| 三命令与既有 `harness:login:cancel` 频道混淆 | 专用频道命名 `harness:login:start` / `harness:logout` / `harness:login:status`，与 cancel 并列不复用 |
| ack 与终态复写同键导致前端误读 | D3 明确 ack 形态 `{dispatched:true}`；轮询按 `dispatched` 字段区分回执与终态 |
| 旧 agent-gear 无新命令导致挂起 | D8 版本门禁隐藏入口；结果键超时抛 `harness login timed out`（D12） |

**回滚**：契约新增字段/端点均为增量（不删不改既有字段语义，`HarnessLoginRequestData` 保持完整字段，见 I2/R13），回滚 = revert 提交即恢复旧行为；agent-gear 版本号回退 2.25.0。

## 9. 验收 checklist

- [x] 设置页「帐号」组出现「Harness 登录」分区，展示登录态与「立即登录」「登出」按钮
- [x] 「立即登录」复用现有 `HarnessLoginDialog`，完成后登录态刷新为已登录
- [x] 登录态长期保持：TTL 强制刷新已移除，无 30 分钟过期
- [x] 登出后登录态变为未登录，`~/.kimi-code/credentials` 失效，内存缓存重置
- [x] 未登录时 kimi 会话仅提示「请到设置页登录」，不弹登录框、不阻断收发消息、不阻断 startWork
- [x] 申请分配不再产生 `harness:login-required` 待办；settings 发起登录不建待办但 SSE 正常
- [x] `HarnessLoginRequestData` 与实现口径一致：会话源完整落库并回放 `trigger`/`url`/`userCode`/`expiresAt`（无 `@deprecated`），settings 源不建待办仅 SSE（I2/R13）
- [x] `HarnessLoginRequest` / `startHarnessLogin` / `logoutHarness` / `harnessLoginStatus` 契约与实现一致
- [x] `agentGearVersion < 2.26.0` 时设置页分区隐藏
- [x] 提案 §8.3 测试矩阵全绿；单测/类型检查全绿（agent-gear 59/768、controller-api 28/389、agent-api 211/2772、agent-web 205/1692）
- [x] 领域模型 `50-会话与交互/` 两文件已同步

## 11. 实现记录（代码实现节点）

| # | 约定/偏差 | 说明 |
|---|-----------|------|
| I1 | 枚举名用 `AcpServerType` | 计划写 `serverType: ServerType!`，仓库既有枚举为 `AcpServerType`（`agent-session.graphql:12`），新输入/查询统一引用之，避免新增重复枚举（D14 只定义 `HarnessLoginStatus`）。 |
| I2 | `HarnessLoginRequestData` 保持完整字段（返工修订） | 契约与实现按真实口径统一：**会话源**（probe-options/acp:start/acp:resume）仍完整落库并回放 `trigger/url/userCode/expiresAt`（`TodoListPanel` 重开弹窗依赖）；**设置源**（settings）不建待办、仅 SSE 承载。原「标记弃用」方案与实现相反，已改为如实描述并移除 `@deprecated`。 |
| I3 | 单飞行释放点 | agent-api `harness-login-service` 进程内 `inFlight` 由 `harness-login-subscriber` 收到 `harness:login:resolved` 时 `markResolved(requestId)` 释放；超 31 分钟惰性清理。 |
| I4 | agent-gear `ensure()` 语义 | 保留方法名但仅探测 + `warn`（不抛错、不发起登录）；新增 `isLoggedIn` / `startLogin` / `logout`，`AuthRequiredError` 仅保留导出。 |
| I5 | 登出双路径 | `KimiLogoutFlow`：`kimi logout` 退出码 0 判成功（并尽力清理凭据目录）；失败/ENOENT 回退 `rm -rf ~/.kimi-code/credentials`（只删不读）。 |
| I6 | 结果键 ack 形态 | controller-api 下发成功即写 `{dispatched:true}`，上行 succeeded/failed 复写同键；agent-api 见 `dispatched` 立即返回，见 `success:false` 立即抛错（`controller offline` 等）。 |
| I7 | 测试基建 | 新增 `harness-login-service.test.ts`（可注入 1ms 轮询）、`HarnessLoginSection.test.tsx` / `HarnessLoginNudge.test.tsx`、controller-api 三命令用例、agent-gear T-HLO1~4 与重写 T-AG1~7；API/E2E 用例追加（需真实服务编排执行）。 |
| R1 | 设置源取消（返工 1） | 新增 Redis 归属键 `harness:login:owner:{requestId}`（EX 1860，start 写入、终态清理）；`respondHarnessLogin` 无待办时按归属键校验并发布 `harness:login:cancel`；controller-api 无 pending 时按设置源请求表定向 emit cancel。 |
| R2 | 状态自动刷新（返工 2） | `HarnessLoginSection` 消费全站单例弹窗 store：弹窗关闭（成功/失败/取消）与切换控制器时自动 refetch `harnessLoginStatus` + `SETTINGS_OVERVIEW`；**删除本地 statusOverride**（以服务端探测为唯一事实源）。 |
| R3 | 登出二次确认（返工 3） | 复用 `ConfirmDialog`（标题「确认登出 Harness」，确认文案「确认登出」），确认后才调 `logoutHarness`。 |
| R4 | 单飞行释放（返工 4） | controller-api 设置源请求表使「无 required 直接成功/失败/断线」也 publish `harness:login:resolved`，agent-api `markResolved` 释放；新增对应 controller-api 单测与 API 用例。 |
| R5 | 文档与测试缺口（返工 5） | 修正 agent-web AGENTS 中「（未见）」笔误；E2E 覆盖取消后重试 / 登录后状态自动更新 / 登出二次确认；API T-HGL 单飞行改为无条件断言（fake 控制器不自动成功）并新增取消释放用例。 |
| R6 | **HarnessType 大小写（返工二轮阻断 1）** | 云电脑 `harnessTypes` 为契约大写枚举（`KIMI_CODE`），与 ACP slug（`kimi_code`）不同：前端新增 `HARNESS_TYPE_FOR_SERVER` 单一映射并把候选判定入参收紧为 `HarnessType[]`；后端新增 `HARNESS_TYPE_FOR_ACP_SERVER`（`HARNESS_ACP_TYPES` 反向派生）并用于聚合候选；云电脑 `CloudHost` 查询补 `...actorFilter(userId)`。单测夹具改为真实大写取值并补「云电脑 + KIMI_CODE → 候选 / 聚合 LOGGED_IN」正例；新增组件用例（云/非云）与 API 云候选用例。 |
| R7 | 断线重复 resolved（返工二轮次要 2） | `clearForSocket` 以 `Set` 去重：同一 requestId 同时在 pending 与设置源请求表时只 publish 一次；新增双表断线用例。 |
| R8 | 失败文案与归属键回收（返工二轮次要 3） | ack 失败无 error 时按 `status` 映射 `harness login cancelled/expired/failed`；`clearInFlight` 同步回收 `harness:login:owner:{requestId}`；新增 T-HGL-F1/F2。 |
| R9 | 领域模型 TTL 口径（返工二轮次要 4） | `50-会话与交互/00` 与计划 F5 的「30 分钟 TTL」更正为 5 分钟（`DEFAULT_KIMI_AUTH_CACHE_TTL_MS=300_000`）。 |
| R10 | 设置页体验（返工二轮次要 5） | `?section=harness-login` 深链改为「候选就绪后有限重试定位」；`startHarnessLogin` 回执后立即 + 1.5s 各刷新一次（覆盖无 required 的快速路径）。 |
| R11 | **类型门禁（返工三轮阻断 1）** | `HarnessLoginSection.test.tsx` 夹具按 `CloudHostData` 类型修正：`defaultWorkspace: null` 删除（可选 `string`）、`workloadInstalling: false` → `null`；用例标题改为 `KIMI_CODE`。**门禁口径修正**：agent-web 为 `files: []` 的 project references 工程，`tsc --noEmit` 不检查任何文件——必须用 `npx tsc -b --force`（或 `tsc --noEmit -p tsconfig.app.json`）/ `pnpm build`；后续验证一律以 `tsc -b` 为准。 |
| R12 | **导航顺序与契约文案（返工四轮）** | `SettingsPage` 的 `navItems` 改为由 `navGroups.flatMap(items)` 派生（与 DOM 顺序一致：Harness 登录紧随「帐号」），修复 scroll-spy 恒高亮 Harness 登录；新增 `T-SET-NAV-ORDER` 回归。契约 `agent-session.graphql` 三字段注释补齐错误文案（含 `unsupported harness server type` 与 `harness login cancelled/expired/failed`、`harness logout/status timed out`、`controller not found`），agent-api AGENTS 同步白名单。 |
| R13 | **契约如实化与死代码（返工五轮）** | `HarnessLoginRequestData` 契约/手写 schema/前端注释按真实口径改写：会话源仍完整落库并回放 `trigger/url/userCode/expiresAt`（TodoListPanel 依赖），settings 源不建待办仅 SSE；移除 `@deprecated`，I2 同步更正。删除未使用的 `HARNESS_LOGIN_POLL_ATTEMPTS` / `HARNESS_STATUS_TIMEOUT_ERROR`，并从 AGENTS 白名单移除 `harness status timed out`（`harnessLoginStatus` 明确不抛错）。 |
| R14 | **登录进行中防抖（返工五轮 PRD 3.5）** | `HarnessLoginSection` 以 `useHarnessLoginDialogState().current`（controllerId 匹配）驱动「登录进行中…」禁用态，避免弹窗未关闭时重复发起；新增 `lib/harness-login.ts#mapHarnessLoginError` 中文映射（`login already in progress` 等）并接入 start/logout toast；新增组件与 lib 用例。 |
| R15 | **websocket 契约与计划旧口径（返工六轮）** | `contracts/agent-session-websocket.md` §2.35–2.37 增加 agent-gear 版本分界（<2.26.0 旧自动闸门 / ≥2.26.0 设置项主动），`trigger` 枚举补 `settings`，服务端行为按来源分流（会话源建待办并回放字段 / settings 源不建待办仅 SSE），并修正 TTL、认证失败文案与「平台不读写凭证」口径（改为只 stat/可删）。计划正文（F9/Phase 0/Phase 3/D12/回滚/§9 验收项）统一标注被 I2/R13 取代。删除同类死代码 `HARNESS_LOGIN_ACK_POLL_INTERVAL_MS`。 |
| R16 | **文档漂移收口（返工七轮）** | `docs/engineering/AGENTS.md` 计划索引改为「`HarnessLoginRequestData` 保持完整字段」且 section id 改 `harness-login-section`；计划 D9 按实现口径重写（三态枚举、无 `requiresLogin`/`account`、候选条件），Phase 4 NAV 描述与 §9 测试数字更新；契约 §2.38 取消行为加版本限定。`startHarnessLogin` 改为**先写 owner 归属键再 publish**，消除「已弹窗但归属键未写」的取消落空窗口（新增调用顺序断言）。 |
| R17 | **契约错误/状态文案如实化（返工八轮）** | 契约 mutation 错误表补 `controller not found` 与「控制器上报的脱敏错误摘要（≤200，逐字透传）」，AGENTS 同步；§2.38.3 改为「探测异常按未登录 `logged_out` 保守处理，`unknown` 仅为服务端对契约外取值/链路失败的归一」，agent-gear/controller-api AGENTS 同步；plan §8 风险缓解与 `harnessLoginStatusLabel` 注释改为「UNKNOWN 展示『未知』且不渲染会话温和提示（旧版控制器无入口，避免虚假引导）」；`session.ts` 的 `harnessLoginStatus` catch 简化为单分支 `return 'UNKNOWN'`。 |

## 10. 相关文档

- PRD：`docs/product/draft/20261129-harness-login-optional.md`
- 技术提案：`docs/engineering/proposals/20261129-feat-harness-login-optional.md`
- 既有 Harness 登录方案：`docs/engineering/plan/20261025-feat-harness-login.md`
- 登录态契约先例：`docs/engineering/plan/20261129-feat-acp-auth.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`
