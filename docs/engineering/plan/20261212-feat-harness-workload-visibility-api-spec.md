---
description: 工作负载 Harness 化与租户可见性（#786）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖 admin-api Harness 注册/可见性/Harness 配置、agent-api 能力列表/创建云电脑/工作负载目录与安装/MCP/会话放宽、cloud-controller 内部 harnessSpecs 与 harness:specs 收敛与刷新端点
type: Permanent
---

# 工作负载 Harness 化与租户可见性 - API 集成测试 Spec（spec-harness-workload-visibility-api）

**功能名称**: 工作负载 Harness 化与租户可见性（Issue #786）
**关联 PRD**: [[../../product/draft/20261212-harness-workload-visibility.md]]
**关联实现计划**: [[20261212-feat-harness-workload-visibility.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-harness-workload-visibility`
**领域模型影响**: 无（测试规格；被测聚合与口径见 `docs/knowledges/domain/40-云资源与Harness/`、`50-会话与交互/`）

> 本 spec 是 [[20261212-feat-harness-workload-visibility.md]] §5 的**可独立执行交付物**。实现完成后按本文档在 `tests/api/src/{admin-api,agent-api,cloud-controller}/*` 落地用例。
> 契约口径以 [[../proposals/20261212-feat-harness-workload-visibility.md]] §3 与 `contracts/*` 为准；错误文案**逐字**断言。可见租户**仅校验存在性，不校验停用状态**（PR #788 LGTM nit 裁决 D11）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| Harness 工作负载注册 | `adminCreateCloudWorkload` / `adminUpdateCloudWorkload` / `adminDeleteCloudWorkload` | PRD 功能点 1/2/5 |
| 工作负载可见性 | admin 上述 mutation + `adminCloudWorkloads` | PRD 功能点 3 |
| Harness 配置动态化 | `adminHarnessConfigs` / `upsertHarnessConfig` | PRD 功能点 2/5 |
| Harness 能力列表 | `cloudHostCapabilities` | PRD 功能点 2/4 |
| 创建云电脑 | `createCloudHost(harnessKeys/workloadIds)` | PRD 功能点 2/4 |
| 工作负载目录/安装 | `cloudHostWorkloads` / `cloudHostWorkloadCatalog` / `installCloudHostWorkload` | PRD 功能点 4 |
| 平台 MCP 工具 | `workload_list` / `workload_install` | PRD 功能点 4；提案 §3.7 |
| 会话 Harness 放宽 | `createSession` / `handoffSession` / `listHistorySessions` / `importHistorySessions` / `acpServerOptions` | PRD 功能点 2；提案 §3.5 |
| 内部容器协议 | `POST /internal/containers`（purpose=harness） | 提案 §3.6 |
| 规格收敛 | `harness:specs` / `harness:specs:result` + 两个 refresh 端点 + `workload:result` 成功回执后的 `$addToSet` | 提案 §3.6 |
| 存量兼容 | 旧载荷（无 `harnessSpecs`）、旧 `harnessTypes` 字段、旧会话 | 提案 §1.2/§6.2 |

### 1.2 不在本 spec 范围

- 前端表单/列表/窄视口 —— 由 `apps/{admin,agent}-web` unit + L2 browser 覆盖。
- agent-gear 进程内动态注册表/探测超时 —— 由 `packages/agent-controller` 单测覆盖（本文只验证 cloud-controller 侧事件与 env 载荷）。
- 迁移脚本细节 —— 由 admin-api/agent-api 迁移单测覆盖（不在 HTTP 集成层）。
- 计费/存储/GitHub/工作流执行语义 —— 仅验证「创建/会话不被本特性破坏」的回归点。
- 真实 ACP CLI 交互 —— 由既有 `acp-real-*` 与 E2E 黄金路径覆盖。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api

HARNESS_ENABLED=true \
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
CLOUD_CONTROLLER_URL=http://localhost:10004 \
INTERNAL_API_TOKEN=<token> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<cloud-controller-internal-token> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `ADMIN_API_URL` | 必需 | admin-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与能力刷新 |
| `CLOUD_CONTROLLER_URL` | **内部协议用例必需** | `POST /internal/containers` 与 refresh 端点 |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 内部协议用例必需 | cloud-controller 内部 Bearer |
| `INTERNAL_API_TOKEN` | 必需 | 开前台用户、agent-api refresh 端点 |
| `MONGODB_URI` | **核心用例必需** | 直连 `cloudworkloads` / `cloudhosts` / `harnessconfigs` / `sessions` 断言；缺省时 `describe.skipIf(!HAS_MONGO)` 整组跳过并标注「(需 MONGODB_URI)」 |
| `HARNESS_ENABLED` | 必需 | 置 `true`，否则 `cloudHostCapabilities.enabled=false` 且 harness 用例不成立 |
| `REDIS_URL` | 可选 | 会话状态/能力缓存相关用例（若复用接续/能力刷新夹具） |

### 2.3 夹具与 helpers

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `loginAdmin()`（复用 `tests/api/src/admin-api` helpers） | 获取 admin JWT | admin GraphQL |
| `createFrontUser()`（`POST /internal/users`） | 创建租户 A/B 用户与个人租户 | 可见性隔离 |
| `createTeamTenant()` / 切换工作区上下文（复用既有多租户夹具） | 租户 A 内建团队租户 | 租户级可见性 |
| `registerFakeController(token, tag, { servers, isGitRepo })` | fake controller 应答 `acp:check` / `acp:start` / `acp:stop` / git | 会话/能力 |
| `registerFakeWorker(containerId, { version, onEvent })` | cloud-controller Socket.IO fake worker：应答 `register`、记录 `harness:specs` 并回 ack | 内部协议 |
| `startHarnessContainer(payload)` | 直接调用 `POST /internal/containers` | 内部协议 |
| `mongo()` / `collection(name)` | 直连 DB 断言/构造 legacy 行 | 字段级断言 |
| `waitFor()` / `errorMessage()` | 轮询与 GraphQL 错误取文案 | 逐字断言 |

> 通用约定：GraphQL 错误经 `errors[0].message` **逐字**断言；写入事实以 Mongo 文档为准；「拒绝」用例必须同时断言**零新增/零修改**（资源不产生、字段不变）。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 管理员 | `loginAdmin()` | 全部 admin 用例 |
| F2 | 租户 A / B 用户 | `createFrontUser()` ×2；各自个人租户 | 可见性/能力/创建 |
| F3 | 内置 Harness 行 | 迁移 006/009/010/026 自动生成；断言 `harnessKey`/`acpCommand`/`probeCommand` 非空 | 全部 |
| F4 | 自定义 Harness `my_agent`（public） | `adminCreateCloudWorkload({ workloadKind: HARNESS, harnessKey: 'my_agent', displayName:'My Agent', acpCommand:'my-agent', acpArgs:['--acp','--stdio'], probeCommand:'my-agent --version', initScript:'echo ok', visibility: PUBLIC })` | 能力/创建/会话 |
| F5 | 自定义 Harness `hidden_agent`（hidden + 空名单） | 同上 + `visibility: HIDDEN, visibleTenantIds: []` | 不可见拒绝 |
| F6 | 自定义 Harness `tenant_a_agent`（hidden + [A]） | 同上 + `visibleTenantIds: [tenantA]` | 命中名单 |
| F7 | 隐藏标准负载 `hidden_std` | `adminCreateCloudWorkload({ workloadKind: STANDARD, visibility: HIDDEN, visibleTenantIds: [] , initScript:'echo ok'})` | 标准目录/安装 |
| F8 | 公开标准负载 `public_std`（依赖 F7） | `dependsOnWorkloadIds: [hidden_std]`、`visibility: PUBLIC` | 隐式依赖 |
| F9 | 存量云电脑 `legacy_host` | 直写 `cloudhosts`：`harnessTypes:['OPENCODE']`、无 `harnessKeys`；迁移 040 后断言回填 | 存量兼容 |
| F10 | fake worker 容器 | `POST /internal/containers` 创建 `purpose=harness`，register 时上报 `2.30.0`；记录事件 | `harness:specs` |
| F11 | 旧版本 worker | register 上报 `2.17.1` | `worker_unsupported`/回退 |

> 夹具清理：每个 describe 结束删除自建 `cloudworkloads`/`cloudhosts`/`sessions`/`harnessconfigs` 行；不要删除迁移内置行。

## 4. 用例清单与断言

> 红线（任一命中即失败）：**可见性拒绝后不得产生资源**；**public 保存后 `visibleTenantIds` 必须为 `[]`**；**内置 Harness 不得被删除或改 key/命令**；**不可见租户不得通过任何入口（GraphQL/MCP/内部编排）使用隐藏资源**；**存量已安装 Harness 不因隐藏而中断**；**错误文案逐字一致**。

### 4.1 admin-api：Harness 注册与校验（ADMIN-WL）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| ADMIN-WL1 | 自定义 Harness 创建成功 | F1 创建 F4 | GraphQL 无错误；回读 `workloadKind=HARNESS`、`harnessKey='my_agent'`、`displayName='My Agent'`、`acpCommand='my-agent'`、`acpArgs` 原序、`visibility=PUBLIC`、`visibleTenantIds=[]`；Mongo 文档同样 |
| ADMIN-WL2 | key 格式非法 | 分别提交 `My_Agent`、`1agent`、`agent!`、33 字符 | `errors[0].message === 'invalid harness key'`；零新增 |
| ADMIN-WL3 | 保留 key | 提交 `opencode` / `kimi_code` / `deepseek_harness` / `github_copilot` / `claude_code` / `gemini_cli` / `codex` / `mimo_code`（含大小写变体） | `harness key is reserved`；零新增 |
| ADMIN-WL4 | 重复 key | 连续创建两个 `my_agent` | 第二个 `harness key already exists`；仅 1 行 |
| ADMIN-WL5 | 缺 ACP 命令 | `workloadKind=HARNESS` 且 `acpCommand` 缺失/空白 | `acp command is required`；零新增 |
| ADMIN-WL6 | args/probe 越界 | ① `acpArgs` 21 项；② 单项 129 字符；③ `probeCommand` 513 字符 | ①/② `invalid acp args`；③ `invalid probe command`；零新增 |
| ADMIN-WL7 | 标准负载传 Harness 字段 | `workloadKind=STANDARD` + `harnessKey/acpCommand` | `harness config is only allowed for harness workload`；零新增 |
| ADMIN-WL8 | 类型/key 不可变 | 对 F4 调 `adminUpdateCloudWorkload`，输入含 `workloadKind`/`harnessKey` | schema 层拒绝（未知字段）或服务层 `workload kind is immutable` / `harness key is immutable`；文档不变 |
| ADMIN-WL9 | 内置 Harness 可编辑白名单 | 对 F3 内置行：① 改 `displayName/visibility/visibleTenantIds/compactCommand`；② 改 `acpCommand`/`acpArgs`/`probeCommand`；③ 删除 | ① 成功；② 拒绝（`preset harness command is immutable` 或契约同义文案，按实现锁定后逐字断言）；③ `preset workload cannot be deleted`；内置行仍存在 |
| ADMIN-WL10 | 自定义 Harness 删除联动 | 删除 F4 后查 `adminHarnessConfigs` 与 `cloudHostCapabilities` | 工作负载消失；`harnessconfigs` 对应行删除；能力列表不再返回；已安装该 Harness 的存量云电脑记录不受影响 |

### 4.2 admin-api：可见性（ADMIN-VIS）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| ADMIN-VIS1 | 缺省 public | 创建 F4 不传 `visibility` | 回读 `visibility=PUBLIC`、`visibleTenantIds=[]`；Mongo 文档 `visibility` 为 `public` |
| ADMIN-VIS2 | hidden + 空名单可保存 | 创建 F5（`visibility=HIDDEN`，空名单） | 成功；回读 `HIDDEN` + `[]` |
| ADMIN-VIS3 | hidden + 名单 | 创建 F6（`[tenantA]`） | 回读名单逐字；顺序去重保序 |
| ADMIN-VIS4 | public 清空名单 | 对 F6 更新 `visibility=PUBLIC`，仍传 `[tenantA]` | 成功；回读 `visibleTenantIds=[]`；Mongo 文档为空数组 |
| ADMIN-VIS5 | 不存在的租户 | 不传 `visibility=HIDDEN` + `visibleTenantIds:['not-a-real-tenant']`（合法 ObjectId 但无行） | `invalid tenant in visible tenants`；零修改 |
| ADMIN-VIS6 | 停用租户允许保存 | 将 tenantA 置停用（直写 DB）后，对 F6 仅改脚本保存 | 成功；名单保留（**不校验停用状态**，D11） |
| ADMIN-VIS7 | 上限 200 | 提交 201 个合法 ObjectId | `too many visible tenants`；零修改 |
| ADMIN-VIS8 | 列表可读 | `adminCloudWorkloads` | 每项含 `workloadKind`、`visibility`、`visibleTenantIds`、`displayName`；内置 Harness 含 `harnessKey` |

### 4.3 admin-api：Harness 配置（ADMIN-HC）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| ADMIN-HC1 | 动态列表 | `adminHarnessConfigs` | 含内置 3 项 + F4/F6；每项 `harnessKey` 小写、`displayName`、`source`（BUILTIN/CUSTOM）、`compactCommand`（未配置为 `/compact`） |
| ADMIN-HC2 | 按 key upsert | `upsertHarnessConfig(harnessKey:'my_agent', compactCommand:'/sum')` | 成功；回读 `/sum`；Mongo 行 `harnessKey='my_agent'`；内置行 `harnessType` 冗余双写（仅内置） |
| ADMIN-HC3 | 非法 key | `harnessKey:'My_Agent'` / `'not-exist'` | 格式非法 `invalid harness key`；不存在 key 同码或 `harness config not found`（按实现锁定后逐字断言）；零写入 |
| ADMIN-HC4 | 非法压缩指令 | `'compact'` / `''` / 65 字符 | `invalid compact command` |
| ADMIN-HC5 | 删除 Harness 后配置消失 | 删除 F4 后再次查询 | 列表不含 `my_agent`；不报错 |

### 4.4 agent-api：能力列表（AGENT-CAP）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| AGENT-CAP1 | 租户 A 可见性 | F1 + F2A：`cloudHostCapabilities` | `enabled=true`；`harnessOptions` 含 `opencode/kimi_code/deepseek_harness/my_agent/tenant_a_agent`，不含 `hidden_agent`；`source` 正确；`supportedHarnesses`（deprecated）返回同批小写 key |
| AGENT-CAP2 | 租户 B 可见性 | F2B：同一查询 | 含 `my_agent`（public）与内置；不含 `hidden_agent`/`tenant_a_agent` |
| AGENT-CAP3 | 无租户上下文 | 构造无 workspace 上下文请求（或关闭 HARNESS_ENABLED） | `enabled=false` 时 `harnessOptions=[]`；无租户上下文返回空集合，不降级全量 |
| AGENT-CAP4 | 已安装但隐藏 | F5 安装到某云电脑后，B 查询能力 | `harnessOptions` 不含 `hidden_agent`（目录语义）；该云电脑 `cloudHostWorkloads` 仍返回 `installed=true` |

### 4.5 agent-api：创建云电脑（AGENT-CREATE）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| AGENT-CREATE1 | 公开自定义 Harness 创建 | A：`createCloudHost({harnessKeys:['my_agent'], specId, ...})` | 成功；DB `harnessKeys=['my_agent']`、`harnessTypes=[]`（自定义不投影）；`startHarness` 载荷含 `harnessTypes:['my_agent']` + `harnessSpecs[0].key='my_agent'`；`workloadPlan` 首项为该 Harness 工作负载 |
| AGENT-CREATE2 | 名单命中创建 | A：`harnessKeys:['tenant_a_agent']` | 成功；载荷/DB 同上 |
| AGENT-CREATE3 | 名单外拒绝 | B：`harnessKeys:['tenant_a_agent']` | `harness is not available: tenant_a_agent`；零新增（无 `cloudhosts` 行、无计费扣费） |
| AGENT-CREATE4 | 不存在/格式非法 | `harnessKeys:['nope_agent']` / `['Bad_Key']` | 分别 `harness is not available: nope_agent` / `invalid harness key: Bad_Key`；零新增 |
| AGENT-CREATE5 | 新旧字段互斥 | 同时传 `harnessKeys:['my_agent']` + `harnessTypes:['OPENCODE']` | `harnessTypes and harnessKeys are mutually exclusive`；零新增 |
| AGENT-CREATE6 | 旧字段兼容 | 仅传 `harnessTypes:['OPENCODE','KIMI_CODE']` | 成功；DB `harnessKeys=['opencode','kimi_code']`、`harnessTypes=['OPENCODE','KIMI_CODE']`（D6 双写）；默认会话按 `harnessKeys.length` 判定（多 Harness 不自动建） |
| AGENT-CREATE7 | 单 Harness 默认会话 | 仅传 `harnessKeys:['my_agent']` + 工作区存在 + `createDefaultSession=true` | ready 后自动会话 `acpServerType='my_agent'`；`defaultSessionId` 非空 |
| AGENT-CREATE8 | 隐藏标准负载 | 传 `workloadIds:[hidden_std]` | `invalid workload: <id>`；零新增；隐式依赖 F8→F7 的创建（传 `public_std`）成功且 plan 含 F7、目录不暴露 F7 |
| AGENT-CREATE9 | 0 Harness | `harnessKeys:[]` | 成功；`harnessTypes=[]`；plan 允许为空 |

### 4.6 agent-api：工作负载目录与安装（AGENT-WL）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| AGENT-WL1 | 可见目录 | A 在云电脑调用 `cloudHostWorkloads` | 含 public 标准 + 可见 Harness；不含 `hidden_std`/`hidden_agent` |
| AGENT-WL2 | 已安装保留 | 云电脑已安装 `hidden_agent`（直写 `cloudcontainers.installedWorkloads`） | 列表返回该项 `installed=true`、`displayName/harnessKey` 正确；不出现在创建页目录 |
| AGENT-WL3 | 创建页目录 | `cloudHostWorkloadCatalog` | 仅可见 standard；不含 `hidden_std`；无租户上下文返回空 |
| AGENT-WL4 | 安装隐藏负载 | `installCloudHostWorkload({workloadId: hidden_agent})` | `Workload not found`；无 operation / 无容器执行 |
| AGENT-WL5 | 安装可见 Harness | `installCloudHostWorkload({workloadId: my_agent})` | operation RUNNING→SUCCEEDED；cloud-controller 收到 runtime 批次；安装后该容器 `harnessTypes` 追加 `my_agent`；能力缓存失效（后续会话可用） |
| AGENT-WL6 | 重新可见即时生效 | 将 `hidden_std` 改为 public 后立即查询 | 下一个请求可见（无缓存延迟）；安装成功 |

### 4.7 agent-api：平台 MCP 工具（AGENT-MCP）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| AGENT-MCP1 | `workload_list` 同口径 | A 的 MCP 工具调用 | 返回项与 `cloudHostWorkloads` 一致；不含 `hidden_std`/`hidden_agent` |
| AGENT-MCP2 | `workload_install` 拒绝隐藏 | 对 `hidden_agent` 调用 | `isError=true`，message 含 `Workload not found`；无 token/脚本泄露；无 operation |
| AGENT-MCP3 | `workload_install` 放行可见 | 对 `my_agent` 调用 | 成功摘要；与 GraphQL 安装同一 service（不单独实现权限） |

### 4.8 agent-api：会话与接力（AGENT-SESSION）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| AGENT-SESSION1 | 自定义 key 创建会话 | 在已安装 `my_agent` 的云电脑 `createSession({acpServerType:'my_agent'})` | 成功；DB `sessions.acpServerType='my_agent'`；controller-api 写入成功；fake controller 收到 `acp:start`（或 cloud-controller 路径） |
| AGENT-SESSION2 | 格式非法 | `acpServerType:'My_Agent'` | `invalid harness key: My_Agent`；零会话 |
| AGENT-SESSION3 | 未安装 key | `acpServerType:'not_installed'`（合法格式） | `unsupported harness type: not_installed`；零会话 |
| AGENT-SESSION4 | 隐藏但已安装 | 隐藏 `my_agent` 后在已安装云电脑创建会话 | 成功（会话层不叠加可见性，D19）；不被拒绝 |
| AGENT-SESSION5 | 接力目标校验 | `handoffSession({targetAcpServerType:'my_agent'})` 到已安装目标 | 成功；跨 Harness 缺省 Mode/Model 归一 null 的既有语义不变；key 格式非法 → `invalid harness key: <key>`；目标未安装/不可用 → `HANDOFF_TARGET_UNAVAILABLE` |
| AGENT-SESSION6 | 历史/导入 | `listHistorySessions` / `importHistorySessions` 传自定义 key | GraphQL 不再因枚举拒绝；返回空/导入结果符合控制器能力 |

### 4.9 cloud-controller：内部容器协议（CC-HS）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| CC-HS1 | 合法 specs | `POST /internal/containers` purpose=harness，`harnessTypes:['my_agent']`，`harnessSpecs:[{key:'my_agent',displayName:'My Agent',command:'my-agent',args:['--acp'],probeCommand:'my-agent --version'}]` | 201；响应 `harnessTypes=['my_agent']`；容器 env `ZAG_HARNESS_TYPES='my_agent'`、`ZAG_HARNESS_SPECS` 为 JSON 数组；不落库 specs |
| CC-HS2 | 集合不一致 | `harnessTypes:['a','b']`、specs 仅 a | 400 `INVALID_HARNESS` / `invalid harness spec`；不创建 Job |
| CC-HS3 | 非法 spec 字段 | key 格式错/command 空/args 21 项/probe 513 字符 | 400；不创建 Job |
| CC-HS4 | 旧载荷兼容 | 仅内置 key 时可不带 `harnessSpecs`（旧 agent-api） | 201；容器 env 仅 `ZAG_HARNESS_TYPES`；不报错 |
| CC-HS5 | 自定义 key 规格校验 | `harnessTypes:['custom_key']` 且 DB 存在对应 harness 行 | 缺 `harnessSpecs` → 400 `INVALID_HARNESS`；携带一致 `harnessSpecs` → 201；镜像不可用/查询失败时降级格式校验 + warn |
| CC-HS6 | register 后下发 | fake worker 2.30.0 register | 收到 `harness:specs`，payload 全量 `harnessTypes` + specs；worker 回 ack 后服务端 settle；ack ≤10s |
| CC-HS7 | 运行期补装下发（异步回执） | 已 online 容器提交安装 `my_agent`（HTTP 立即返回 batchId）；fake worker 执行脚本并回 `workload:result` success | 先断言 `cloudcontainers.harnessTypes` 追加 `my_agent`（由 `workload-dispatcher.appendInstalledWorkload` 在回执时 `$addToSet`，非 HTTP 路由层）；随后收到全量 `harness:specs`（含 `my_agent`）；无重建容器 |
| CC-HS7b | dispatcher key 优先级 | 构造 workload 文档同时含 `harnessKey:'my_agent'` 与 legacy `harnessType:'opencode'`（以及仅 `harnessType` 的历史行） | 成功回执后 `harnessTypes` 追加 `my_agent`（`harnessKey` 优先）；仅 `harnessType` 的历史行回退追加 `opencode`；回调触发一次且失败仅 warn 不阻断 `installedWorkloads` 写入 |
| CC-HS8 | refresh 端点 | `POST /internal/harness-specs/refresh {harnessKey:'my_agent'}` | 对 online 且命中的容器 emit；返回 `{delivered:n,skipped:n}`；无匹配返回 `delivered:0` 非错误；非法 key 400 |
| CC-HS9 | 版本门禁 | fake worker 分别上报 `2.17.1` 与 `2.29.0`（均低于 `MIN_HARNESS_SPECS_WORKER_VERSION=2.30.0`）register | 两者都不发 `harness:specs`（或返回 `worker_unsupported`），且**不得**白等 ack；内置 Harness 仍可注册/使用；`2.30.0` worker 正常下发 |
| CC-HS10 | 并发收敛 | 同容器快速两次 refresh | 旧请求收敛，仅最后一次结果生效；无重复 ack 泄漏 |

### 4.10 存量与回归（REG）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| REG1 | 存量云电脑回填 | F9 直写后执行迁移 040 逻辑（或启动后查询） | `harnessKeys=['opencode']`；`harnessTypes` 不变；会话仍可用 |
| REG2 | 存量工作负载 public | 直写无 `visibility` 的 row 后查询/创建 | 按 public 可见；可安装 |
| REG3 | 内置 Harness 零回归 | 创建 `opencode`/`kimi_code`/`deepseek_harness` 云电脑并建会话 | 与上线前一致；Kimi 登录闸门仍触发 |
| REG4 | 旧前端字段 | 仅用 `harnessTypes` 创建/查询 | 成功；`CloudHost.harnessTypes` 只返回内置 key；自定义 key 不出现在该字段 |
| REG5 | 日志与脱敏 | 触发拒绝/安装失败 | 无脚本/命令/token 明文；`reason` 可定位；错误响应不泄露租户名单/脚本 |

## 5. 失败判定

任一命中即判失败：

1. **安全**：不可见租户通过 GraphQL、MCP 或内部编排成功创建/安装/读取隐藏资源；拒绝响应泄露脚本、参数默认值、租户名单；错误文案与契约不一致。
2. **数据**：拒绝路径产生 `cloudhosts`/`operations`/`sessions`/`cloudworkloads` 新行或修改既有行；`public` 保存后名单非空；内置 Harness 被删除/key/命令被改。
3. **运行链路**：自定义 Harness 创建后 `startHarness` 载荷无 `harnessSpecs`；register 后无 `harness:specs`；运行期补装回执后 `cloudcontainers.harnessTypes` 未追加或未触发收敛；容器重启后自定义 Harness 不可用；单条探测 >5s 阻塞其他项；`2.29.0` 及以下 worker 被误判支持并白等 ack。
4. **兼容**：旧载荷（无 specs）/旧字段（`harnessTypes`）/旧会话失败；存量已安装隐藏 Harness 的云电脑会话被中断；存量工作负载默认不可见。
5. **回归**：既有 `cloud-workload` / `harness-config` / `cloud-host` / `cloud-host-workload` / `session` / `cloud-controller` 套件任一失败；`no-console` 守卫失败。
6. **测试自身**：用例依赖执行顺序（除显式 `serial`）、跨 describe 泄漏夹具、未 `skipIf` 缺 `MONGODB_URI` 而假绿。

## 6. 执行与交付

1. 按 `tests/api/AGENTS.md` 仅用 Aspire 编排；不与 `tests/e2e` 并行。
2. 用例按 `ADMIN-WL → ADMIN-VIS → ADMIN-HC → AGENT-CAP → AGENT-CREATE → AGENT-WL → AGENT-MCP → AGENT-SESSION → CC-HS → REG` 顺序落地；共享 DB 状态，vitest 已串行。
3. 实现完成定义（DoD）：本文全部用例通过 + 既有套件全绿 + `HARNESS_ENABLED=true` 下无 skip 未标注项。
   - **不可在 tests/api 复现的用例及映射**（worker 一次性 token 仅在 cloud-controller 进程内签发，tests/api 无法合法握手）：
     - `CC-HS6/CC-HS7/CC-HS7b/CC-HS9/CC-HS10` → `servers/cloud-controller/src/services/socketio-gateway.test.ts`（真实 socket.io-client register/ack/版本门禁/并发收敛）与 `workload-dispatcher.test.ts`（运行期回执 $addToSet、harnessKey 优先级、回调失败不阻断）。
     - `AGENT-MCP1~3` 的协议层 → `servers/agent-api/src/services/cloud-host-tools.test.ts`（与 GraphQL 共用 `cloudHostWorkloadService.list/createInstallOperation`，可见性过滤同源）。
     - `AGENT-WL5` 的真实 runtime 安装成功链路 → `servers/agent-api/src/services/cloud-host-workload-service.test.ts`（T-CHW3：startRuntimeWorkload→poll→SUCCEEDED→缓存失效）+ `servers/cloud-controller/src/services/workload-dispatcher.test.ts`（回执 $addToSet + harness:specs 回调）；tests/api T-AH-API2 覆盖已安装 SKIPPED 分支与 operation 终态。
     - `AGENT-CREATE7` 单 Harness 默认会话 → `servers/agent-api/src/services/cloud-host-service.test.ts`（ready 自动建默认会话，含自定义 key）。
     - `REG1`（迁移回填）→ admin `026-cloud-workload-harness-registry.test.ts` 与 agent `040-cloud-host-harness-keys-backfill.test.ts`（迁移细节不入 HTTP 集成层，与 §1.2 一致）；`REG3` 内置 Harness 零回归由既有 cloud-host 套件覆盖；`REG4` 旧字段创建由 tests/api AGENT-CREATE6 覆盖；`REG5` 拒绝响应脱敏由 tests/api AGENT-WL4 覆盖。
     - `AGENT-CAP3`：GraphQL resolver 始终以当前用户个人租户兜底，故「无租户上下文」分支由 `workload-visibility.test.ts` 单测覆盖；HTTP 层可测分支为 `HARNESS_ENABLED=false`（`enabled=false` 且 `harnessOptions=[]`，由既有 tests/api cloud-host 的 disabled 套件覆盖）。
     - `ADMIN-HC3/ADMIN-HC4` → 既有 `tests/api/src/admin-api/harness-config.test.ts` T-HCA-API2（非法 key / 非法压缩指令 / 不存在 key）。
   - 其余 ID 必须在 `tests/api` 落地；缺服务/MONGODB_URI 时按既有 skip 约定保留并显式标注。
4. 结果记录：PR 描述附「API spec 用例通过数/总数」与失败项截图/日志；与实现计划 §9 验收 checklist 一并勾选。
