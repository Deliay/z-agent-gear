# E2E Tests

## Prerequisites

- [Aspire CLI](https://aspire.dev) installed

## 测试步骤

> **注意**: 只允许使用 Aspire 编排服务，禁止直接使用 Docker 命令。

### 1. 启动服务

```bash
# 启动 Aspire 编排并等待服务就绪（在项目根目录）
aspire start && aspire wait agent-api && aspire wait agent-web
```

### 2. 获取 Endpoint

```bash
# 查看 agent-web 的地址
aspire describe agent-web
```

输出中查找 `agent-web` 的 `http` URL，例如 `http://localhost:35273`。

### 3. 填入环境变量并执行测试

```bash
# 查看各服务 endpoint
aspire describe agent-web
aspire describe agent-api
aspire describe controller-api
```

从输出中查找各服务的 `http://localhost:<port>` URL，例如:
- `agent-web`: `http://localhost:35615`
- `agent-api`: `http://localhost:10001`
- `controller-api`: `http://localhost:35273`

填入实际端口后执行：

```bash
BASE_URL=http://localhost:35615 \
ADMIN_API_URL=http://localhost:10003/graphql \
ADMIN_WEB_URL=http://localhost:<admin-web-port> \
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
pnpm --dir tests/e2e test
```

> admin 套件（`admin-*.spec.ts`）需要 admin-web 与 admin-api：`aspire start && aspire wait admin-web admin-api agent-api`。

### 3.1 执行命令与 Project 分组（`isolated` / `serial` / `@smoke`）

为解决全量串行耗时过长问题，`playwright.config.ts` 将全部 spec 拆分为两个互斥 Project，并引入 `src/global-setup.ts` 在整套执行前一次性归一化管理员凭据（减少 `helpers.ts` 反复 `bcrypt.hash` 写库）：

| 命令 | 含义 | 并发策略 |
|------|------|---------|
| `pnpm --dir tests/e2e run test:smoke` | 仅跑 `@smoke` 标记的 25 条 P0 核心黄金路径（覆盖登录鉴权、首页、Session 对话/归档/审批、Controller/工作区/网关/云主机、关键设置/知识库/工作流与核心后台链路） | `--workers=1` |
| `pnpm --dir tests/e2e run test:isolated` | 仅跑 `isolated` project（53 个按随机用户/租户隔离的 spec） | 默认 4 workers 文件级并行（可通过 `E2E_WORKERS=N` 或 `--workers=N` 覆盖） |
| `pnpm --dir tests/e2e run test:serial` | 仅跑 `serial` project（20 个改写全局共享状态或绑定固定端口的 spec） | 强制 `--workers=1` |
| `pnpm --dir tests/e2e test` | 先并行跑 `isolated`，再串行跑 `serial`（全量 73 个 spec 100% 覆盖） | `isolated` 多 worker → `serial` 单 worker |
| `pnpm --dir tests/e2e run typecheck` | TypeScript 类型检查（`tsc --noEmit`） | - |

#### Project 归属规则

- **`serial`（20 个 spec，登记在 `playwright.config.ts` 的 `SERIAL_SPECS`）**：凡满足以下任一条件的 spec 必须登记入 `SERIAL_SPECS`：
  1. 全部后台套件 `admin-*.spec.ts`（12 个）：共用 `admin` 账号、轮换管理员密码（如 `admin-auth.spec.ts` T-E1 首次强制改密）或改写全局后台资源；
  2. 绑定固定 mock 端口或改写全局 OAuth 配置：`auth-oauth.spec.ts`、`auth-oidc-binding.spec.ts`；
  3. 改写全局模型/供应商/规格/Redis 键/共享集合：`cloud-host.spec.ts`（`adminCreateCloudSpec`）、`model-config-sync.spec.ts`、`settings-llm.spec.ts`（`createGlobalProvider`）、`session-capabilities.spec.ts`（写入 `models` 集合 `scope: 'global'`）、`settings-cloud-host-upgrade.spec.ts`（改写 Redis `agent-gear:latest-version`）、`observability.spec.ts`（改写管理员密码与检查共享日志）。
- **`isolated`（其余全部 spec，当前 53 个）**：每个用例通过 `createFrontUser` / `registerUser` 创建独立随机用户与租户，不修改全局配置、不绑定固定端口，默认自动归入 `isolated` 并以文件级并行（`fullyParallel: false`）执行。
- **安全兜底**：直接运行 `playwright test`（未限定 `--project=isolated`）时，`playwright.config.ts` 自动回落到 `workers: 1`，避免误并发执行 `serial` 套件。
- **`@smoke` 分级**：仅用于 20~30 条 P0 跨服务核心黄金路径（通过 Playwright 原生 `{ tag: '@smoke' }` 声明），用于快速冒烟与 PR 回归门禁。

### 4. 重新运行测试

如果需要重新运行测试，必须从**步骤 1** 开始，重新运行 Aspire 实例。

## 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `BASE_URL` | 前端应用地址 | `http://localhost:35273` |
| `ADMIN_WEB_URL` | admin-web 地址（admin 套件使用） | 回落到 `BASE_URL` |
| `API_URL` | agent-api GraphQL 地址 | `http://localhost:10001/graphql` |
| `ADMIN_API_URL` | admin-api GraphQL 地址 | `http://localhost:10003/graphql` |
| `MONGODB_URI` | 共享 MongoDB 连接串（T-E1 真实首登强制改密需据此重置种子管理员；#551 版本区块夹具直写 `cloudhosts`/`cloudcontainers`；缺省时相关用例跳过） | -（可 `aspire describe mongodb` 获取） |
| `REDIS_URL` | 共享 Redis 连接串（#551 版本区块夹具直写 `agent-gear:latest-version`）；Aspire 编排下为 `rediss://`，测试进程需 `NODE_EXTRA_CA_CERTS` 指向 Aspire 签发的 `cert.pem` 或 `NODE_TLS_REJECT_UNAUTHORIZED=0` | -（可 `aspire describe redis` 获取） |
| `ADMIN_INITIAL_PASSWORD` | admin-api 种子管理员初始密码。**无默认值**（问题 4/47）。E2E 通过 `MONGODB_URI` 直接改写 Mongo 口令哈希，故通常无需设置；如需固定值排查可注入 | -（`MONGODB_URI` 提供时自动重置） |
| `INTERNAL_API_TOKEN` | agent-api 内部 Bearer token（前台账号开户 `POST /internal/users`、`E2E-1` 驱动 cloud host ready 回调；**缺省时开户回落 admin-api `adminCreateFrontUser`，E2E-1 显式 skip**） | -（与 Aspire 注入的 `internal-api-token` 一致） |
| `CONTROLLER_API_URL` | controller-api Socket.IO 地址 | `http://localhost:35273` |
| `EVENT_CALLBACK_TOKEN` | 工作流 PR 联动事件回调凭据（E2E-27~32 / E2E-CR*；缺失时该组用例跳过） | - |
| `GITHUB_API_BASE` | Check Runs 同步展示用例（E2E-CR*）不依赖出站调用；出站行为由 `tests/api` mock GitHub 覆盖 | - |
| `GITHUB_WEBHOOK_SECRET` | 事件回调 HMAC 验签密钥（可选，API 套件 HMAC 用例使用） | - |
| `CLOUD_CONTROLLER_URL` | cloud-controller 地址（admin-cloud-container 套件相关断言） | `http://localhost:10004` |
| `E2E_WORKERS` | `isolated` project 并行 worker 数覆盖（可选） | `isolated` 默认 `4`，其余场景默认 `1` |
| `OTEL_*` | 可观测性导出（**可选**）：`OTEL_EXPORTER_OTLP_ENDPOINT` 未配置 = SDK 完全不启动、**零外发**，T-OBS20 日志 JSON 冒烟不依赖采集端即通过；trace 贯通用例在 SDK 未启用（日志全量无 `trace_id`）时**明确 skip 并输出指引**；完整 env 契约见 `contracts/observability.md` §3 | -（可选） |

> 共享全局状态或轮换管理员口令的套件（含全部 `admin-*.spec.ts`）已归入 `serial` project，必须使用 `--workers=1` 串行执行：

```bash
ADMIN_WEB_URL=<admin-web> ADMIN_API_URL=<admin-api>/graphql MONGODB_URI=<mongo-uri> \
  pnpm --dir tests/e2e run test:serial
```

> 注意: 所有端口由 Aspire 动态分配，请在 `aspire describe` 输出中查看实际端口。

## TDD Workflow

本项目采用测试驱动开发（TDD）模式，遵循红-绿-重构循环：

1. **RED**: 编写一个失败测试
2. **GREEN**: 编写最少代码使测试通过
3. **REFACTOR**: 重构代码，保持测试通过

详细指南请参考：[TDD Skill](../../.agents/skills/tdd/SKILL.md)

## 测试清单

### Auth E2E (`auth.spec.ts`)

> 前台注册已硬关闭（无 `/register` 路由、登录页无注册入口、auth 契约删除 signup）：测试造用户统一经
> `helpers.createFrontUser`（`POST /internal/users`，需 `INTERNAL_API_TOKEN`；未注入时回落 admin-api
> `adminCreateFrontUser`，需 `MONGODB_URI` 归一化管理员口令）+ `login`。

| 测试 | 描述 |
|------|------|
| 登录页无注册入口 | 登录页无「注册」链接/按钮，也无「没有账号？去注册」文案（E2E-MT1） |
| `/register` 直达不可用 | 直达 `/register` 不渲染注册表单，重定向登录页或 404（E2E-MT1） |
| 登录后展示布局 | 正确凭证登录 → 2-column 布局，「我的费用」入口可见 |
| 侧边栏显示展示名 | 登录后侧边栏底部显示 `user.name`（迁移后=原用户名） |
| login/me 暴露 name + tenant | `me` 返回 `name` 与 personal 租户（`tenant.id == userId`、`memberCount=1`） |
| 错误密码提示 | 错误密码 → 显示错误信息 |
| 设置页导航 | 点击设置按钮 → 设置页显示退出登录按钮 |
| 设置页布局 | 设置页 2-column 布局，显示用户名 |
| 退出登录 | 点击退出登录 → 跳转回登录页 |
| 未登录重定向 | 直接访问 `/` → 重定向到登录页 |

### Admin Tenant E2E (`admin-tenant.spec.ts`)

> 需要 admin-web / admin-api / agent-api 就绪（`aspire start && aspire wait admin-web admin-api agent-api`）；
> 后台不做多租户设计：租户页只读，开户是唯一写操作（转发 `POST /internal/users`）。

| 测试 | 描述 |
|------|------|
| E2E-MT5 租户只读 | 租户列表/详情可见（新开户租户与成员用户名），无编辑/删除/停用/新建租户按钮；introspection 无租户写 mutation（仅 `adminCreateFrontUser`） |
| E2E-MT2 开户闭环 | 后台「租户管理」开户（用户名 + 初始密码）→ 租户列表可见同名租户 → 新账户前台登录 → 侧边栏展示名 |
| E2E-MT3 租户口径计费 | 后台按租户（ownerType=tenant）检索计费账户 → `rechargeBillingAccount` 充值 → 前台「我的费用」可用余额与账单明细可见 |
| E2E-MT4 双用户隔离（最小锚定） | A 创建 controller key 后 B 的 `controllerKeys` 为空（会话/工作区的完整隔离链路由 `tests/api` T-MT2 覆盖） |

### 多租户二期工作区 E2E (`workspace.spec.ts` E2E-WS)

> 数据经 admin-api `adminCreateTeamTenant` / `adminAddTenantMember` + agent-api GraphQL（`createTenantWorkspace`）
> 准备；需要 admin-web/admin-api/agent-api/agent-web 与 `INTERNAL_API_TOKEN`（或 `MONGODB_URI` 回落开户）。
> 每个用例使用独立 team 租户与全新用户，互不污染。

| 测试 | 描述 |
|------|------|
| E2E-WS1 切换器按角色过滤 | admin 见团队全部工作区（global+normal）并出现「工作区管理/租户成员」入口；developer 仅见团队全局、无管理入口（切到 global 后仍无） |
| E2E-WS2 选择持久化 | 选择普通工作区 → `localStorage['zag:current-workspace:<userId>']` 写入；刷新后切换器恢复该选择 |
| E2E-WS3 工作区管理仅 admin | admin 在 `/workspaces` 可新建工作区并即时出现在列表；developer 直达该页显示「仅租户管理员可访问工作区管理（开发角色无入口）」且无新建按钮 |
| E2E-WS4 租户成员管理 | admin 在 `/tenants/:id/members` 搜索帐号并添加（默认开发）→ 尝试移除唯一管理员提示「至少保留一名管理员」→ 变更角色为管理员；developer 直达显示无权限提示 |
| E2E-WS5 个人用户零感知 | 仅个人租户用户登录后无 `workspace-switcher`、无工作区管理入口 |
| E2E-WS6 developer 全局只读 | developer 选择团队全局工作区后，设置页 `workspace-context-banner` 展示「全局工作区 / 只读」与「编辑入口已隐藏」；Commit 设置已为成员级，`#git-section` 仍可见且「保存 Git 设置」可用（旧文案「不可修改 Commit 设置」不再出现） |
| E2E-WS2b 改名 / 非空删除 / 成员 | 工作区行「改名」→ 重命名后列表即时更新；「成员」弹窗添加 developer（列表出现 `@username`）→ 移除后消失；在本工作区创建供应商后「删除」被拒并提示「工作区非空（仍持有资源），无法删除」，工作区保留（Commit 设置已非工作区资源，不再用于构造非空） |
| E2E-WS3b 资源来源徽标 | 团队全局工作区创建的供应商在普通工作区设置页展示 `resource-source-badge`「全局工作区」；本工作区创建的供应商展示「本工作区」 |
| E2E-WS4b 成员级 Commit 设置一致 | 在普通工作区保存自定义提交人 → 设置页回显；切到团队全局工作区仍回显同一份成员设置（无「继承自全局工作区/本工作区」三段语义，`commit-settings-source` 已下线） |

### 后台 team 租户 E2E (`admin-team-tenant.spec.ts` E2E-TT)

> 需要 admin-web / admin-api / agent-api / agent-web 就绪；开户 helper 依赖 `INTERNAL_API_TOKEN`（或 `MONGODB_URI` 回落）。

| 测试 | 描述 |
|------|------|
| E2E-TT1 创建 + 加成员 + 成员登录 | 后台「创建团队租户」→ 列表类型为团队 → 详情自动开通全局工作区（只读视图）→「添加成员」按登录名指定管理员 → 成员前台登录后切换器出现团队租户分组，切换团队全局后可见「工作区管理/租户成员」入口 |
| E2E-TT2 成员协作可见资源 | 后台 API 建 team + owner(admin)/member(developer) → owner 在团队全局创建普通工作区、把 member 加入并创建供应商（mock LLM 校验连通性）→ member 登录后切换器含该工作区，设置页可见 owner 创建的供应商且徽标「本工作区」 |
| E2E-TT3 团队计费口径 | 后台为 team 租户充值 10 credits → owner 在团队全局「我的费用」看到「可用余额 10.00」；切回个人工作区显示 0.00（个人余额不受团队扣费影响）。最小断言：真实创建云电脑扣费依赖 HARNESS_ENABLED，已由 tests/api T-B2 / cloud-host-charges / cloud-host-billing-quote 覆盖 |

### 网关 E2E (`gateway.spec.ts`，#565)

> fake controller 注册（`2.0.0`）+ GraphQL 造数；UI 四期起网关为侧边栏「网关」聚合分区（默认折叠）。

| 测试 | 描述 |
|------|------|
| 既有用例 | 在线/离线入口、空态、新建对话框、创建/重名/删除、取消、隧道代理 200 零回归 |
| E2E-GMCP1 | `createGateway` 返回服务端派生 `endpoint`（路径含 `/api/gateway/{controllerId}/{name}/`）；登录后侧边栏该条目复制按钮 `title` 与 GraphQL `endpoint` **逐字一致**（不硬编码域名，D10） |

### Settings Git E2E (`settings-git.spec.ts`)

> 仅前端交互与文案；`commitSettings` / `updateCommitSettings` / `personalGithubAccounts` 经 `page.route` mock，
> 不依赖真实 GitHub 与云容器。区块为 `#git-section`（标题「Git」+ 提示「对云电脑与本地 Worktree 生效」），
> 提交人为成员级二选一（自定义 / 未设置），并有「与 bot 共同提交」勾选项（仅自定义可用），样式对齐 `settings-github-binding.spec.ts`。

| 测试 | 描述 |
|------|------|
| E2E-GIT1 | 「Git」区块与本地 Worktree 生效提示可见；`提交人` 自定义/未设置可切换并保存成功 toast「对成员的会话/工作流 Worktree 生效」；页面不再出现「Commit 设置」与「提交人模式」 |
| E2E-GIT2 | 「导入Github帐号信息」弹窗列出 `personalGithubAccounts`（头像 + 帐号名）→ 选择后回填用户名=login、邮箱=`<githubUserId>+<login>@users.noreply.github.com`，可继续编辑并保存 |
| E2E-GIT2b | 无个人绑定时弹窗空态「先到『GitHub 绑定』绑定帐号」，不渲染帐号列表 |
| E2E-GIT3 | 自定义校验：空用户名 / 非法邮箱 / 双空 → 提示「提交人用户名或邮箱格式不正确」且保存禁用，不发起 `updateCommitSettings` |
| E2E-GIT4 | 存量等价回显：`commitSettings` 返回 custom 的 login + noreply 邮箱 → 表单回显一致，直接保存提交值与回显值相同（刷新后仍一致） |
| E2E-CB1 | 「与 bot 共同提交」默认不勾选；未设置提交人时置灰并提示「设置提交人后可勾选」；自定义勾选后保存 `commitWithBot=true`，刷新后回显勾选 |

### Settings Valut E2E (`settings-valut.spec.ts` E2E-VAL)

> MCP+Valut Phase 5；契约 `contracts/valut.graphql`。走真实后端（agent-api GraphQL + 迁移 023 播种的
> manual namespace）；造用户经 `registerUser`（`INTERNAL_API_TOKEN` 或 `MONGODB_URI` 回落）；
> refs 夹具经 GraphQL API 预置（manual 条目 + 自定义 MCP 引用）。全程断言页面无 value 明文。

| 测试 | 描述 |
|------|------|
| E2E-VAL1 全链路 | 区块结构（标题 + 「工作区」badge + 只读提示 + 导航项）→ 新增（名称/值）→ toast「密钥条目已创建」、列表出现且页面全文无明文值 → 编辑（key 只读、value 空 + placeholder「输入新值（旧值不可见）」、旧值不可见）→ 保存后新旧值均不可见 → 删除二次确认（带条目名）→ 列表消失 + API 回读确认 |
| E2E-VAL2 refs 展示 | API 预置 manual 条目 + 自定义 MCP 引用 → 行内「引用 1」展开 → 展示 refLabel（MCP 名）与 feature `mcp-bearer-tokens`；明文值不可见；测试后清理（删 MCP 解绑 → 删条目） |
| E2E-VAL3 错误映射 | 重名创建 → 服务端白名单 `valut key already exists` 映射「该密钥名称已存在」、对话框保持打开、列表不出现重复条目（值不可见由 E2E-VAL1/VAL2 覆盖） |

### Settings Custom MCP E2E (`settings-custom-mcp.spec.ts` E2E-CMCP)

> MCP+Valut Phase 5；契约 `contracts/custom-mcp.graphql` / `contracts/valut.graphql`。走真实后端；
> UI 覆盖新增（无验证 / Bearer 两路径）、删除联动提示、穿透链接（D11）与「MCP 代理」入口移除（F8）。
> `mcp-session.spec.ts`（直打 controller-api REST）零改动保留；`settings-mcp-proxy.spec.ts` 已随入口删除。

| 测试 | 描述 |
|------|------|
| E2E-CMCP1 区块与无验证新增 | 区块结构（标题 + 「工作区」badge + 转发提示 + 导航项）→ 新增（默认无验证）→ 列表展示名称/endpoint/「无验证」badge；API 回读 `authType=none`、`bearerEntryId=null` |
| E2E-CMCP2 Bearer 两路径 | 路径 A「填写 token」→ badge「Bearer Token」、页面无 token 明文、API `bearerEntryManaged=true`；路径 B「选择 token」→ 下拉仅 manual 条目（service 条目 key 不出现）、创建后 API `bearerEntryManaged=false` 且 `bearerEntryId` 指向 manual 条目；Valut API 回读无任何明文 |
| E2E-CMCP3 删除联动 | 自建 token → 确认框含「会同时删除关联的 Valut 自建 token 条目」；引用 → 普通提示（无联动文案）；删除后 API 断言自建条目级联消失、manual 条目保留且 refs 清空 |
| E2E-CMCP4 穿透链接 | manual 引用编辑 → 「选择 token」态 + 旧值不回显 →「前往 Valut 编辑」→ URL `/settings?section=valut&entry=<id>` → 自动展开「编辑条目」对话框（key 只读、value 空） |
| E2E-CMCP5 代理入口移除 | 页面无「MCP 代理」标题/组名/「MCP Proxy Keys」/「Generate Key」/代理空态文案；`#mcp-section`「MCP 管理」+「MCP 目录」+ 平台内置 `agent-workflow-admin-tools` 零回归；导航组「MCP」含「MCP 管理 / Valut / 自定义 MCP」 |

### Settings LLM E2E (`settings-llm.spec.ts`)

| 测试 | 描述 |
|------|------|
| 导航和 section 可见性 | 设置页显示模型设置导航和两个 section |
| 点击导航滚动到供应商 section | 点击「供应商设置」→ 滚动到供应商 section |
| 点击导航滚动到模型 section | 点击「可用模型」→ 滚动到模型 section |
| 供应商 section 含添加按钮和空状态 | 供应商设置 section 显示添加按钮和空状态文字 |
| 添加供应商对话框 | 点击添加供应商 → 弹出表单对话框 |
| 模型 section 含自定义按钮和空状态 | 模型 section 显示自定义按钮和空状态文字 |
| 系统内置分组 | 可用模型显示「系统内置」组（首位、默认折叠）；组内无后台供应商名、无删除/开关禁用但如实显示启用状态；用户供应商组可展开且自定义模型可删除（T-E28） |
| 自定义模型对话框 | 点击自定义模型 → 弹出表单对话框 |
| 表单校验 | 空表单保存按钮为禁用状态 |
| 关闭添加供应商对话框 | 点击取消 → 对话框关闭 |
| 关闭自定义模型对话框 | 点击取消 → 对话框关闭 |

### Settings Controller E2E (`settings-controller.spec.ts`)

| 测试 | 描述 |
|------|------|
| 后台开户用户并显示 controller section | 后台开户（无 signup）→ 登录 → 设置页显示 controller-section |
| 导航显示本地控制器管理 | 设置页导航显示「本地控制器」和「控制器管理」 |
| controller section 布局 | 显示「活跃计算实例」标题与「N 实例已连接」计数徽标（v2 Stitch 重构后原「控制器管理」标题与「控制器」卡片标题已移除） |
| controller section 空状态 | 显示「生成 Key」按钮和「暂无控制器」空状态文字 |
| controller 卡片空状态 | 显示「暂无控制器」空状态文字 |
| 生成 Key 并显示在列表 | 点击「生成 Key」→ 列表出现新 Key（等待连接 + local 标签） |
| 生成的 Key 显示复制按钮 | 生成 Key 后显示「复制」按钮 |
| 导航滚动到 controller section | 点击「控制器管理」→ 滚动到 controller section |

### Settings Controller Config Page E2E (`settings-controller-config.spec.ts`)

| 测试 | 描述 |
|------|------|
| 侧边栏齿轮跳转配置页 | 点击齿轮 → URL 包含 `?controllerId=` |
| 设置「配置」按钮跳转 | 点击「配置」→ URL 包含 `?controllerId=` |
| 配置页布局 | 显示返回按钮、控制器名称、工作区、Harness 导航 |
| 工作区/Harness 切换 | 点击「可用 Harness 工具」→ 显示刷新按钮；切回「工作区」→ 空状态 |
| Harness 工具列表（单 Server） | 显示 fake controller 返回的 opencode 能力（可用 + v1.0.0） |
| Harness 工具列表（多 Server） | 显示 opencode + github_copilot 两种能力 |
| 刷新按钮 | 点击刷新 → 按钮不 disabled |
| 返回设置页 | 点击 ← 返回 → URL 回到 `/settings`，controller-section 可见 |
| 齿轮不触发展开 | 点击齿轮导航到配置页，不展开侧边栏控制器节点 |

### Settings Workspace E2E (`settings-workspace.spec.ts`)

| 测试 | 描述 |
|------|------|
| 配置按钮可见 | 在线 controller 显示「配置」按钮 |
| 配置页工作区空状态 | 点击配置 → 配置页显示「暂无工作区」|
| 通过 API 添加工作区并显示 | GraphQL 创建工作区 → 配置页显示工作区路径 |
| 从配置页删除工作区 | 点击删除 → 工作区移除 |
| 清空所有工作区 | 点击清空 → 确认 → 全部移除 |
| New Session 对话框显示工作区 | 选择 controller → 显示工作区选项 |
| 侧边栏树状结构 | 创建 session 后侧边栏显示 controller → 工作区 → session |

### Session E2E (`session.spec.ts`)

| 测试 | 描述 |
|------|------|
| 空状态显示 | 会话列表页显示「暂无会话」空状态 |
| 无在线 controller | New Session dialog 显示「无在线控制器」 |
| 有在线 controller | 注册 controller → New Session dialog 显示在线 controller |
| 创建会话并跳转 | 选择 controller → 创建 → 跳转到会话详情页 |
| 会话详情页结构 | 显示会话状态、输入框、消息区域 |
| 状态未运行时禁用输入 | 会话状态非 running 时输入框禁用 |
| 显示状态 badge | 会话详情页显示状态 badge |
| 关闭会话 | 点击关闭 → 状态更新为已关闭 |
| 删除会话 | 点击删除 → 跳转回会话列表 |
| 未登录重定向 | 直接访问 `/sessions` → 重定向到登录页 |

### 会话归档与只读 E2E (`session-archive.spec.ts` E2E-SARCH* / E2E-SRO1)

> 会话管理优化 Phase 9（计划 §4.3）。fake controller 应答 `acp:check`/`acp:start`/`git:worktree:list` 与
> `acp:stop` ack（连带归档会先结束活跃会话）；会话与工作区经 GraphQL 造数，E2E-SRO1 用真实
> `sendSessionMessage` 先落历史消息、再 `deleteWorkspace` 构造只读态。需要 agent-web / agent-api /
> controller-api 就绪与 `INTERNAL_API_TOKEN`（开户；缺省回落 admin-api `adminCreateFrontUser`），
> 无需 `MONGODB_URI`。

| 测试 | 描述 |
|------|------|
| E2E-SARCH1 | 会话页「归档」→ toast「会话已归档」并返回 `/sessions` → 侧边栏活跃列表该条消失、常驻「已归档」分组（**无数量**）→ 展开分组按需加载条目可打开（`session-archived-badge` + 「取消归档」入口）→「取消归档」toast 后恢复活跃分组 |
| E2E-SARCH2 | 删除工作区前置 `workspaceArchiveImpact` 取数：确认框文案「删除工作区将同时归档其下 2 个会话，是否继续？」→ 确认删除 → 配置页空态 + 侧边栏展开「已归档」后两条可打开 |
| E2E-SRO1 | 删除工作区后的会话只读回看：`session-readonly-notice`（`data-readonly-reason=WORKSPACE_MISSING`，文案「工作区已不存在，会话记录仅供只读回看。」）出现、会话主舞台输入框（textbox）与「继续」按钮数量为 0（v2 侧边栏常驻 `context-panel-filter` 筛选框，不属于会话输入区）、先前写入的历史消息仍可见。云电脑销毁只读回归由 `cloud-host-readonly.spec.ts`（T-AW10 / R2-10，需 `MONGODB_URI`，缺省 skip）覆盖，本套件不重复 |

### Settings History Session E2E (`settings-history-session.spec.ts`)

| 测试 | 描述 |
|------|------|
| 历史会话按钮可见且可用 | 在线 controller + 启用 workspace 显示「历史会话」按钮 |
| 列表展示和导入按钮 | 点击历史会话 → 显示 fake controller 返回的 2 个 session |
| 全选并导入成功 | 全选 → 导入 → 显示成功导入 2 个会话 |
| 空状态 | 无可用 session 时显示「没有未导入的历史会话」 |
| 历史会话 ACP Server 选择器 | 多 Server 可用时历史会话对话框显示 ACP Server 下拉框，默认 opencode |

### Session Mode Switch E2E (`session-mode-switch.spec.ts`)

| 测试 | 描述 |
|------|------|
| 模型 badge 可见性 | acp:start:result 含 currentModel → 紫色模型 badge |
| 非 idling 时 mode switcher 禁用 | running 状态时 mode switcher 可见但禁用 |
| idling 时 mode switcher 启用 | resume 到 idling 后 mode switcher 可用 |
| 对话框展示可用模式 | 点击 mode switcher → 对话框显示 modes |
| 选择模式并关闭 | 选择 → Confirm → acp:set-mode → 对话框关闭 |

### Session ACP Server 选择 E2E (`session-acp-server.spec.ts`)

| 测试 | 描述 |
|------|------|
| ACP Server 选择器 | 选择 controller 后出现 ACP Server 下拉框，包含全部 5 种类型 |
| GitHub Copilot badge | 选择 github_copilot 创建 session → 详情页显示「GitHub Copilot」徽章 |
| OpenCode badge | 默认 opencode 创建 session → 详情页显示「OpenCode」徽章 |
| Claude Code badge | 选择 claude_code 创建 session → 详情页显示「Claude Code」徽章 |
| Gemini CLI badge | 选择 gemini_cli 创建 session → 详情页显示「Gemini CLI」徽章 |
| Codex badge | 选择 codex 创建 session → 详情页显示「Codex」徽章 |

### Session Rendering E2E (`session-rendering.spec.ts`)

> fake controller 注入 ACP `SessionUpdate`（`socket.emit('acp:message')`），不依赖真实 Agent；串行执行。

| 测试 | 描述 |
|------|------|
| E2E-CREN1 代码块工具栏 | 注入围栏代码块 → 语言标签 + 复制成功 toast + 自动换行切换 |
| E2E-CREN2 Mermaid | 每条注入携带独立 `messageId` → 合法 mermaid 渲染 SVG；语法错误回退代码块且同页其余内容正常 |
| E2E-CREN3 差异渲染 | 注入 diff 工具内容 → 双行号列数值正确、插入行对齐不串位 |
| E2E-CREN4 终端渲染 | 注入颜色码 + 进度条 `\r` + 光标上移/行擦除 + 私有模式/DCS → 颜色 span 出现、最终画面只保留收敛结果（`progress 100%` 可见 / `progress 10%` 不可见）、无控制序列泄漏、容器背景 `rgb(5, 5, 5)` |
| E2E-CREN5 工具生命周期一致 | 创建（execute + title + rawInput）→ 稀疏完成更新后标题仍为命令名；负向断言「不出现 `Tool Call: Command` / 通用 `Tool Call`」可红，且可展开查看原始输入 |
| E2E-CREN6 滚动导航 | 长列表上翻后注入新消息 → `scrollTop` 保持原位 + 「回到底部」出现；点击后滚动到底并恢复自动跟随（再注入一条仍贴底） |
| E2E-CREN7 窄视口溢出 | 375px 下超长代码/差异 → `scrollWidth - clientWidth ≤ 1` |
| E2E-CREN8 导出 | 点击导出对话 → download 事件触发、文件名 `session-*.md` 且内容包含会话文本 |
| E2E-CREN9 长会话导出拉全历史 | 注入 30 条后重载（首帧仅 25 条）→ 导出文件包含全部 30 条，验证分页补历史 |
| E2E-CREN10 终端主题解耦 | 切换 `html.dark` 前后终端背景恒为 `rgb(5, 5, 5)`，彩色文本仍可读 |
| E2E-CREN11 消息区底部间距（#653） | 注入 20 条消息后滚动容器 `padding-bottom` 为常规 `16px`（回归 `pb-44` 的 176px），贴底时最后一条消息与输入岛间距 ≤ 40px |

### Sidebar Phase 4 E2E (`sidebar-phase4.spec.ts`)

> UI 优化四期侧边栏套件：fake controller + GraphQL setup（`phase4-helpers.ts` 统一注册主机/工作区/会话/实例）；分区展开态与宽度持久化走 localStorage。

| 测试 | 描述 |
|------|------|
| E2E-UI4S1 折叠分区默认态 | 五分区存在（主机/工作流/会话/知识库/网关）；「工作流」「会话」默认展开、「主机」「知识库」「网关」默认折叠；点击标题行切换且刷新后保持 |
| E2E-UI4S2 跨环境聚合 | 两主机的会话/工作流出现在同一「会话」「工作流」列表；条目点击直达对应会话 |
| E2E-UI4S3 空态收敛 | 无会话/无工作流/无网关时展开后内容区为空，无「无会话」等占位文字 |
| E2E-UI4S4 拖拽调宽 | 拖动分界线宽度变化且 clamp 在 240–448px；刷新后保持；双击恢复默认 320px |
| E2E-UI4S5 主机树层级 | 下级缩进为 8px（0.5rem）；设置按钮可点击进入配置页 |
| E2E-UI4S6 移动端不回归 | 移动视口无 Resizer，且 `scrollWidth - clientWidth ≤ 1` |

### 仓库内建知识库 E2E (`repo-knowledge-base.spec.ts` E2E-RKB1~9)

> 需求 #545 / #559；契约 `contracts/knowledge-base.graphql`；计划
> `docs/engineering/plan/20261116-feat-knowledge-base-repo-built-in.md` Phase 8、
> `docs/engineering/plan/20261117-feat-knowledge-base-optimization-phase2.md` Phase 6。
> 依赖 agent-web / agent-api / controller-api、`INTERNAL_API_TOKEN`（开户）与 `MONGODB_URI`（直插 RUNNING 云电脑夹具，
> 缺省整套 skip）；fake controller version `2.19.0` 应答 `knowledge-bases:scan`（`helpers.registerController`
> 的 `options.repoKnowledgeBases` 可变 fixture，含「已截断」库与 `error:'file too large'` 文档）；串行执行。

| 测试 | 描述 |
|------|------|
| E2E-RKB1 | 「知识库」分区内出现「仓库知识库」分组并列出候选云电脑；全部层级默认折叠（fake controller `scans[]` 为空，零扫描、无知识库条目） |
| E2E-RKB2 | 展开云电脑 → 两来源标识/不合法灰显原因；展开知识库/目录逐级展示；点击文档进入只读预览；「已截断」徽标与「文件过大」节点不可点击 |
| E2E-RKB9 | `docs-root` 来源：独立徽标 `docs/`（title「docs（一层文件夹）」）；展开知识库/目录并阅读文档，URL 含 `docs-root` |
| E2E-RKB3 | 预览 front matter 渲染为键值表格（含自定义键），正文紧随其后；无编辑/删除/历史入口；`?edit=1` 仍为只读 |
| E2E-RKB4 | 折叠态点云电脑条目尾部「重新检测」→ 修改 fixture 后展开即看到新文档（缓存刷新） |
| E2E-RKB5 | 版本 2.18.0 云电脑展示「升级云电脑工作组件后可加载」提示且 `scans[]` 保持为空 |
| E2E-RKB6 | 平台知识库零回归（新建库仍出现在同一分区树中）；未放置知识库的云电脑展开为空态 |
| E2E-RKB7 | 空态三态（独立用户隔离）：平台空 + 仓库有内容 → 无「暂无知识库」；两者皆空 → 有；平台非空 → 无 |
| E2E-RKB8 | 刷新图标在云电脑条目标题行尾部、无文字、`aria-label`/`title`「重新检测」；折叠态点击生效；重复点击不异常 |

### 知识库 E2E (`knowledge-base.spec.ts` E2E-KB1~9)

> 需求 #495；契约 `contracts/knowledge-base.graphql`。造数经 agent-api GraphQL（`createKnowledgeBase` /
> `createKnowledgeBaseDocument` / `updateKnowledgeBaseDocument` / `deleteKnowledgeBaseDocument`），UI 驱动关键路径；
> 团队租户（admin/developer 权限与「无创建入口」）经 admin-api `adminCreateTeamTenant` / `adminAddTenantMember` 准备，
> developer 视角经独立 context + `localStorage['zag:current-workspace:<userId>']` 固定到团队全局工作区。
> 依赖 agent-web / agent-api / admin-api 与 `INTERNAL_API_TOKEN`（开户；缺省回落 admin-api 开户），无需 controller。

| 测试 | 描述 |
|------|------|
| E2E-KB1 分区与创建入口 | 「知识库」分区存在且默认折叠；管理员见分区「+」→ 创建知识库后树中出现；developer 在团队全局工作区可见共享库但无「+」（补充：developer 直接调 `createKnowledgeBase` 返回 `not a tenant admin`） |
| E2E-KB2 树与子文档 | 树展示知识库 → 文档层级；文档条目「+」→ 持久化 `新文档-XXXX` 子文档、地址栏跳 `/knowledge-bases/{kbId}/{parent}/新文档-xxxx?edit=1` 且处于编辑模式；保存后预览生效、树中出现新标题 |
| E2E-KB3 分栏编辑与草稿 | 右侧输入左侧实时渲染；保存后预览生效且 `kb-doc-draft:{kbId}:{path}` 清除；刷新重进编辑弹「恢复未保存的内容？」→「恢复」载入草稿、「放弃」回到已保存内容 |
| E2E-KB4 预览页 | 面包屑/标题/描述/Tags/Markdown 依次可见；地址栏含文档路径；超长无空格内容下内容区与整页 `scrollWidth - clientWidth ≤ 1` |
| E2E-KB5 历史抽屉 | 创建/更新/删除/同路径重建后下拉 4 项且时间倒序；选择「删除」版本只读预览删除前内容（历史跨删除延续） |
| E2E-KB6 设置 | 全库历史时间倒序；改权限为 NONE 后 developer 刷新视野即不可见（分区空态）；删除知识库二次确认后树下架 |
| E2E-KB7 删除文档 | 预览页删除并确认 → 路径从树消失；同路径 API 重建成功、历史仍可查看（含删除快照） |
| E2E-KB8 修改路径 | 编辑模式「路径」输入改为新路径保存 → 地址栏跳新路径、预览生效；历史含「移动」记录且路径位展示 `fromPath → path`；原路径可立即重建且历史独立；目标被占用提示「该路径已存在文档」并保持编辑态 |
| E2E-KB9 标签徽章编辑 | Enter/英文逗号/中文逗号生成徽章、逐枚 `×` 删除、空输入 Backspace 删末枚、粘贴「x, y，z」拆分去重、16 枚上限禁用 + 提示；保存后预览页徽章展示零回归 |

> 权限矩阵/事件溯源/路径校验的穷举由 `servers/agent-api` 单测（T-KBA/T-KBS）与 `tests/api` T-KB-API1~6 覆盖；
> 本套件只做 UI 关键路径与可见性收敛。

### Workflow Graph Phase 4 E2E (`workflow-graph.spec.ts`)

> 工作流图表套件：BLANK 来源实例化三节点图（人类 → 人类 → AI），状态/黑板/追加提示词/PR 关联用 MONGODB_URI 直写构造；动态行与 token 用 fake controller `acp:message` 注入 `SessionUpdate`，完成节点经 `completeCurrentNode` MCP relay。缺少 MONGODB_URI 时整体跳过。工作流迭代新增 E2E-WFI1~3（7 节点线性图 + 直写状态，验证自动定位与抽屉排序）。

| 测试 | 描述 |
|------|------|
| E2E-UI4G1 竖向布局与画布占满 | 默认图表视图节点自上而下（y 坐标单调）；画布高度 ≥ 480px 且占视图区主要高度 |
| E2E-UI4G2 卡片主题跟随与不透明 | 深色主题下卡片背景非纯白；切回浅色即时跟随；两主题背景均为 `rgb(...)`（禁止 `rgba(..., alpha<1)`） |
| E2E-UI4G3 状态整体配色 | REJECT 与 FAILED 脊色互异；REWORK 徽标带 `animate-pulse`，REJECT 静态 |
| E2E-UI4G4 连线 | 2 条边渲染且可见、strokeWidth ≥ 2、marker-end 箭头存在（自定义节点补 Handle 后转绿） |
| E2E-UI4G5 人类节点就地操作 | 图表卡片输入 → 「完成」→ 节点推进；「打回」填理由 → 上游节点返工 |
| E2E-UI4G6 人类节点详情抽屉 | 点击节点头部 → 侧边抽屉展示详情；Esc 关闭后回到原视图 |
| E2E-UI4G7 进行中动态提示 | 注入 `agent_thought_chunk`/`tool_call`/`agent_message_chunk` → 动态行分别为「思考中...」/「执行中: <工具标题>」/「Concluding...」，且不泄露思考/输出正文 |
| E2E-UI4G8 完成态 token | 注入 `usage_update` 后经 MCP 完成节点 → 「已完成 · 4321 tokens」且不含「消耗」 |
| E2E-UI4G9 资源上图 | 黑板/PR/追加提示词小卡片与所属节点关联；未归属条目进实例资源行；垃圾桶不渲染；图表视图右栏资源树隐藏；点击开抽屉 |
| E2E-UI4G10 徽标行 | 有 PR/检查项/返工记录的节点徽标可见且 PR 可点；无对应信息不渲染 |
| E2E-WFI1 自动定位窗口 | 7 节点线性图中间节点 RUNNING：执行中卡片中心落在画布中心 ±15%，前后各 2 卡片可见，首尾节点被裁出画布 |
| E2E-WFI2 执行中切换重新定位 | 直写状态把 RUNNING 从 n4 切到 n3，5s 轮询后视图中心跟随 n3 |
| E2E-WFI3 抽屉 PR 前置 | 同时 seed PR 与黑板产物，抽屉内「关联 Pull Request」区块位于「产物」之前 |

### Port Forward E2E (`port-forward.spec.ts`)

| 测试 | 描述 |
|------|------|
| 端口转发 section 可见性 | 在线 controller 展开后显示「端口转发」section |
| 空状态 | 展开端口转发列表显示「无端口转发」 |
| 新建对话框 | 点击「+」→ 弹出「新建端口转发」对话框 |
| 创建端口转发 | 输入端口号 → 创建 → 列表显示 :port + active 状态 |
| 端口重复 | 创建重复端口 → 显示错误信息 |
| 删除端口转发 | 点击「✕」→ 端口转发从列表移除 |
| 取消对话框 | 点击「取消」→ 对话框关闭 |
| 离线 controller | 离线 controller 不显示端口转发 section |

### Workflow E2E (`workflow.spec.ts`)

> 实用主义原则：实例准备用 GraphQL API 做 setup；Agent 行为（调 MCP 工具、结束会话）用 fake controller 捕获 socket 事件（acp:start/resume/stop/message）模拟；MCP 工具调用经 fake controller 主 WebSocket 走 relay 协议（`mcp:request` → `mcp:response`，按 requestId 匹配，参考 workflow.spec.ts 的 `callWorkflowTool`/`callAdminTool`）——MCP 传递重构一期后 agent-api 公网 `POST /mcp/*` 入口已下线；UI 只驱动关键路径。

| 测试 | 描述 |
|------|------|
| E2E-1 实例化 → 人类节点输入 → AI 节点拉起 | 侧边栏实例化对话框创建实例 → 实例页完成人类节点 → AI 节点状态推进为执行中；API 校验会话打标（workflowInstanceId/workflowNodeId）；侧边栏会话列表不可见工作流会话但实例入口可见 |
| E2E-2 AI 节点完成接力 | fake controller 用 acp:start 的 mcpEndpoint.token 调 completeCurrentNode → 下游会话收到 acp:start（首条消息提示词含上游产物）、上游会话收到 acp:stop 且状态 ended |
| E2E-3 打回 → 返工 → 复工 | rejectNode 打回 → UI 显示已打回/打回理由/返工中；原会话收到 acp:resume 且消息含打回原因；completeCurrentRework（resume 新 token）→ 下游 REJECT→RUNNING 并收到复工消息，旧产物入垃圾桶 |
| E2E-4A 中断自动重试（首次立即） | closeSession 且节点未转移 → 平台自动 acp:stop（ack）→ acp:resume → 会话回到 idling 后收到兜底提示词；节点仍 RUNNING、retryCount=1、nextRetryAt=null |
| E2E-4B 退避排期与进度可见 | 再次 closeSession → retryCount=2 且 nextRetryAt 非空（不等待 1 分钟真实触发，D11）；UI 节点卡展示「自动重试 2/10 · 下次 HH:mm」 |
| E2E-4C 人工恢复链路回归 | failCurrentNode 制造 FAILED（UI 失败 badge + 阻断 banner）→ 会话内指示后 resumeFailedNode → RUNNING、failInfo 清空；RETRY_FAILED 端到端由 tests/api T-WFIR4 覆盖 |
| E2E-5 实例视图 UI | 节点树按阶段分组、状态/类型 badge、黑板面板产物可见、点击「会话」打开侧面板（SessionView 渲染节点提示词） |
| E2E-6 设置页管理 UI | 工作流 section 可见；TemplateEditorDialog 创建模板；内置模板只读（查看对话框无保存按钮）；从内置模板「配置工作流」并显示「本配置复制自模板」文案；已配置工作流卡片显示「复制自模板 v1」 |
| P2-E2E-14 设置页已配置工作流图编辑 | 编辑已配置工作流完整节点图并保存；来源模板不变 |
| P2-E2E-15 从模板实例化 | 实例化对话框选「模板」来源 → 实例化前配置界面补齐 Agent 配置 → 确认实例化 |
| P2-E2E-16 从空白实例化 | 选「空白」来源 → 配置界面从零搭建节点图 → 确认实例化 |
| P2-E2E-17 实例视图编辑未开始节点 | 未开始节点展示「编辑」；保存生效；开始后编辑入口消失 |
| P2-E2E-18 AI 会话装配管理工具集 | AI 节点会话装配 agent-workflow-admin-tools；创建模板→配置→实例化全链路；删除人类资源被拒、AI 资源可删 |
| E2E-27 联动开关 → PR 关联 | 模板/实例勾选联动 → AI 节点提示词含 `## GitHub Pull Request 联动` → MCP relay 调 `linkPullRequest` → 实例页「关联 Pull Request」展示 PR 与所属节点 |
| E2E-28 approved 驱动 | 注入 approved 回调 → 人类「PR 审核」自动已完成 → 下游 AI 执行中，首条提示词含「Pull Request审核通过」+ comment/PR 地址；「追加提示词」展示 `github-pr-review` |
| E2E-29 rejected 驱动 | 注入 rejected 回调 → 人类「已打回」+ 上游「返工中」→ `acp:resume` 返工消息含「Pull Request审核被拒绝」与 inline comment 提示 |
| E2E-30 归档注销 | 归档实例 → 「关联 Pull Request」清空；再注入事件返回 `NO_HANDLER`/`INSTANCE_ARCHIVED`，人类节点状态不变 |
| E2E-31 零回归 | 未勾选联动 → AI 提示词无 PR 段；注入事件 → `NO_HANDLER` |
| E2E-32 实例页编辑开关 | 未开始 HUMAN 节点可编辑联动开关并落库；节点开始后编辑入口消失 |
| E2E-CR1 检查项展示 | 直写登记同步字段后：节点徽标区「检查项」外链（短 sha tooltip）+ 右栏最近同步/写入提交 |
| E2E-CR2 失败提示 | `lastSyncError` 在右栏红色副行展示，页面其它操作不受影响 |
| E2E-CR3 零回归 | 未绑定 PR 的实例：右栏「暂无关联」，无「检查项」元素 |

### 工作流节点会话行为 E2E (`workflow-session-behavior.spec.ts`)

| 测试 | 描述 |
|------|------|
| E2E-SB1 | 模板编辑器「会话行为」区：仅 AI 节点渲染；默认「返工时=原始会话 / 打回后=新会话」；选「原始会话」展示压缩勾选、切「新会话」隐藏并重置；保存后只读查看回显一致 |
| E2E-SB2 | 配置「打回后=原始会话」的 AI 评审节点：打回上游 → 上游返工完成 → 评审节点再次流转时复用原会话（不新建会话、`starts` 不增加）并收到「重新获取上游产物」继续提示词 |

### Admin Harness 配置 E2E (`admin-harness-config.spec.ts`)

| 测试 | 描述 |
|------|------|
| E2E-HC1 | 后台「Harness 配置」页三行（OpenCode/Kimi Code/DeepSeek Harness）可见且回显服务端指令；非法输入（不以 `/` 开头）保存禁用并提示；合法保存 → 刷新后回显新值 |

### Cloud Host Issues Linkage E2E (`cloud-host-issues-linkage.spec.ts`)

> fixture 驱动（`MONGODB_URI`）：直接写云电脑 / 已配置工作流 / 联动配置，不依赖真实 K8s 与 GitHub App；触发链路与标签同步由 `tests/api` T-GHIL/T-GHI 覆盖。

| 测试 | 描述 |
|------|------|
| E2E-33 配置列表与弹窗 | 「Github」tab → 列表展示工作流名/标签/仓库 → 加配置弹窗默认标签 `start-{工作流名字}` 与同步提示 |
| E2E-34 校验引导 | 无可用工作流 → 展示「配置工作流」入口且保存禁用 |
| E2E-35 触发链路 | **未实现**（需真实 Github App/仓库与云电脑）：状态机语义由 `issues-event-handler.runner.test.ts` 覆盖，webhook 判定链由 `tests/api` T-GHI1/2/4 覆盖 |
| E2E-36 幂等与多配置 | **未实现**（同 E2E-35 环境依赖）：多配置与幂等由 `issues-event-handler.flow.test.ts` 与唯一索引单测覆盖 |
| E2E-37 销毁清理 | 有配置的云电脑销毁时出现标签清理询问（1 条配置）；确认删除后云电脑从面板移除（实际标签删除依赖真实仓库，见 T-GHIL4/5） |
| E2E-38 零回归 | **未单独建用例**：未配置联动云电脑与 `pull_request_review` 联动（E2E-27..32）由既有套件回归，`pull_request_review` 分支代码未改动 |


### ACP Permission Reminder E2E (`permission.spec.ts`)

| 测试 | 描述 |
|------|------|
| 侧边栏显示待办铃铛图标 | 登录后 ActivityRail 底部工具栈显示待办铃铛（`aria-label="待办事项"`；v2 起自 ContextPanelFooter 迁入，不再位于侧边栏导航内） |
| 初始未读数量为0 | 铃铛图标不显示badge |
| 点击铃铛打开待办列表 | 点击铃铛 → 弹出待办列表面板，显示「待办事项」标题 |
| 待办列表初始为空状态 | 打开待办列表 → 显示「暂无待办事项」 |
| 权限请求创建待办 | controller发送acp:permission → 待办列表显示权限审批待办 |
| 点击待办打开权限审批Dialog | 点击权限待办 → 打开Dialog，显示操作详情和审批选项 |
| 审批后返回结果给controller | 点击「Allow once」→ controller收到acp:permission:response |
| 立即优先级待办触发全局弹窗 | 权限请求 → 页面显示全局通知弹窗 |
| 审批后待办标记为已读 | 响应权限请求 → badge消失 |

### ACP 能力透明化 E2E (`session-capabilities.spec.ts`)

| 测试 | 描述 |
|------|------|
| T-E31 能力面板 | 打开会话 →「能力清单」→ 断言 `agent-capability-row-*` 计数 = 20、状态徽标、至少一行 detail 文本与 Agent 版本 |
| T-E32 旧会话面板提示 | fake controller 不带 `capabilities` → 显示「创建于能力快照上线前」 |
| T-E33 模型切换门控 | `config.model:unsupported` → 模型按钮禁用，title 含原因 |
| T-E34 模式切换门控 | `config.mode:unsupported` → 模式按钮禁用 |
| T-E35 继续按钮门控 | `resume`+`load` 均 unsupported → 禁用；仅 resume unsupported → 可用 |
| T-E36 模型来源分组 | 必须注入 `MONGODB_URI`（缺失即失败，不静默 skip）直写平台库；`model-group-*` DOM 顺序断言四组固定顺序、组头含判定依据 |
| T-E37 问询提示条 | fake controller 发 `acp:elicitation` → 会话内提示条可打开弹窗 |
| T-E38 问询过期 | 发 `acp:elicitation:resolved{timeout}` → 弹窗显示「已过期」且操作按钮隐藏 |
| T-E39 移动端问询 | 移动视口 → 提示条可见、可打开弹窗（Sidebar 未挂载场景） |
| T-E40 初始配置失败 toast | fake controller 发 `acp:initial-config:result{modelStatus:'failed',error}` → 会话页 toast「模式/模型设置未生效：<error>」+ 副行「当前生效模型」 |

### ACP v1 基线修复 E2E (`acp-baseline-fix.spec.ts`)

| 测试 | 描述 |
|------|------|
| E2E-ACPB1 布尔配置失败与快照修正 | 切换开关 → fake `acp:set-config-option:result{success:false}` → `config-option-error` 含 Flag/文案且开关保持 false；`acp:config-options` 快照 currentValue=true → 错误消失、开关 checked |
| E2E-ACPB2 多模态主对话流 | fake 发 text/image/audio/resource_link `agent_message_chunk` → 文本、img、audio、资源链接均可见 |
| E2E-ACPB3 标题实时刷新 | fake 发 `session_info_update{title}` → `session-title` 实时更新，消息区不出现 sessionUpdate/原始 JSON |
| E2E-ACPB4 历史会话分页 | fake 返回 `nextCursor=page-2` → 点「加载更多」续拉第 3 条，末页按钮消失（见 settings-history-session.spec.ts） |

### Kimi Code 登录引导 E2E (`harness-login.spec.ts`)

> 需要 `HARNESS_ENABLED=true` + Aspire 全量服务（agent-web / agent-api / controller-api / Redis）。fake controller 注入 `harness:login:required/succeeded/failed` 驱动全局弹窗（SSE 即时下发）；真实 `kimi login` 浏览器授权链路列部署侧手工验收（计划 §3 A20）。

| 测试 | 描述 |
|------|------|
| T-E-HL1/T-E-HL2 | 不刷新即时弹出：链接/验证码逐字、「复制链接/验证码」、`target=_blank rel=noreferrer`、倒计时；注入 `succeeded` → 自动关闭 + toast「Kimi Code 已登录」 |
| T-E-HL3 | 取消：fake controller 收到 `harness:login:cancel` → 注入 `failed(cancelled)` → toast「Kimi Code 未登录」；再次注入新 requestId 可重新弹出 |
| T-E-HL4 | 注入 `failed(timeout)` → toast「登录未完成，可重试」，弹窗与取消按钮隐藏 |
| T-E-HL5 | 移动视口（375px）弹窗可见、无横向溢出、取消可点 |
| T-E-HL6 | OpenCode 探测（`acpServerOptions`）零弹窗（零回归） |
| T-E-HL7 | 新建云电脑对话框 `Kimi Code` 与 `OpenCode` 均可见可勾选、多选提示「不自动创建会话」（见 `cloud-host.spec.ts`） |

### Admin Auth E2E (`admin-auth.spec.ts`)

| 测试 | 描述 |
|------|------|
| 未登录重定向 | 访问 `/models` → `/login`（T-F3） |
| 无注册入口 | 登录页无「注册」元素（T-F7） |
| 登录进入后台 | 归一化密码登录 → `/models`，侧边栏可见（T-E1） |
| 强制改密守卫 | mustChangePassword 时访问 `/base-images` → `/change-password`（T-F4/T-E2） |
| 改密表单校验 | 长度不足/两次不一致给出提示（T-F5） |
| 侧边栏导航/高亮 | 点击「基础镜像」「模型配置」切换（T-E6） |
| 退出登录 | 回 `/login`（T-F6） |
| 改密后旧密码失效 | 新密码可登录、旧密码报错（T-E3） |

### Admin Model Config E2E (`admin-model-config.spec.ts`)

| 测试 | 描述 |
|------|------|
| 区块与空状态 | 供应商设置 / 可用模型 空状态（T-W5） |
| 表单校验 | 空表单保存禁用（T-W1） |
| 供应商全流程 | UI 新增全局供应商 → **不自动导入模型**（toast 提示手动导入）→ 凭据脱敏展示 → 删除级联（T-E4/T-W1, T-E21） |
| 导入模型弹窗 | 「导入模型」拉取清单 → 勾选导入 → 成功提示 → 展开分组可见（T-E22）；已导入项禁选并标「已导入」（T-E23）；其他供应商已占用项标记「已存在」且禁选（T-E23） |
| 分组与折叠 | 多供应商 → 组头含名称与数量、默认折叠、点击展开后仅显示该组模型（T-E24） |
| 后台删除任意模型 | 删除导入模型 → 确认含影响说明 → 列表与组计数即时刷新 → 同名可重新导入（T-E25） |
| 自定义模型重名拦截 | 输入已存在名称 → 内联「模型名已存在」→ 保存禁用（T-E26） |
| 重名整理记录 | 展开面板逐行展示原名→新名/供应商/时间；空态提示（T-E27，需 MONGODB_URI） |
| 自定义模型 | UI 新增/删除全局自定义模型（T-W3） |

### Admin Base Image E2E (`admin-base-image.spec.ts`)

| 测试 | 描述 |
|------|------|
| 页面与空状态 | 「基础镜像」页空状态 |
| CRUD + 删除确认 | UI 新建 → 列表展示 → 删除二次确认（T-W4/T-E5） |
| 同名拒绝 | API 同名创建报错 `Base image name already exists`（T-E5） |

### Admin Billing E2E (`admin-billing.spec.ts`)

> 需要 admin-web / admin-api 就绪。多租户一期：`BillingOwnerType` 增 `tenant`，`admin_user` 原样保留；
> 前台租户计费账户以 `adminCreateFrontUser` 开户自动创建（零余额）。

| 测试 | 描述 |
|------|------|
| 费用中心可进入，充值后账单与收据可见 | 后台管理员账户（`admin_user`）充值 → 账单/收据/汇总可见（双 owner 回归基线） |
| 对账中心可进入并手动运行 | 运行全部对账 → 资金/计量/资源对账结果可见 |
| ownerType 支持 tenant 检索且可按租户充值 | API：`adminBillingAccounts(ownerType: tenant)` 命中开户租户（`ownerId == userId`）、`admin_user` 检索零回归；UI：类型下拉含「租户」→ 按租户检索 → 行内「充值」对话框可用 |

### Admin Cloud Container E2E (`admin-cloud-container.spec.ts`)

> 需要 admin-web / admin-api / cloud-controller 就绪：`aspire start && aspire wait admin-web admin-api cloud-controller`；cloud-controller 以 `K8S_ENABLED=false` 运行（无真实工作容器回连，容器停在 CREATING/CONNECTING）。
> T-E15 通过直写共享 Mongo（`cloudworkloadlogs`）构造参数快照，T-E19（日志必须标识）与 T-E20（退出原因）分别直写 `cloudworkloadlogs.required`/`cloudcontainers.exitReason`，均需要 `MONGODB_URI`（缺省时 `test.skip` 跳过）。

| 测试 | 描述 |
|------|------|
| 页面与启动对话框 | 「云端容器」页可见；启动对话框仅 idle（T-E1/PRD 3.4）+ 工作负载多选入口与上限提示（最多 10 个） |
| 启动 + 强制销毁 | UI 启动 idle → 列表出现 `zag-worker-*` → 强制销毁二次确认 → 状态收敛为已退出（T-E1/T-E3） |
| 工作负载列与日志空态 | 启动未挂载容器 → 「工作负载」列表头可见且行为 `-` → 打开「工作负载日志」展现「暂无执行记录」空态 |
| T-E5 非管理员访问 | 未登录访问 `/cloud-containers` 重定向 `/login` |
| T-E14 启动参数与依赖提示 | 选中带参数工作负载 → 参数表单预填默认值；未显式选择依赖时提示「将自动初始化 XXX（默认参数）」；初始化顺序预览（隐式依赖带「隐式」标记）；提交后容器行展示展开后的挂载顺序 |
| T-E15 日志参数快照 | 直写 `cloudworkloadlogs.params` → 打开日志对话框展示「参数快照」（`version: 20` / `package_manager: ["pnpm"]`） |
| T-E17 必须开关配置 | 仅「已勾选且含 `initScript`」的工作负载出现「必须」开关（默认关）；仅 `postScript` 的不出现；取消勾选清除、重新勾选回到默认；提交后落库 `workloadPlan[].required=true` |
| T-E18 顺序预览必须标识 | 必须项在预览有「必须」标识；隐式依赖仍带「隐式」标识且不受影响 |
| T-E19 日志必须标识 | 直写 `cloudworkloadlogs.required=true/false` 后对话框按记录展示「必须」标识；历史缺省不误标 |
| T-E20 退出原因展示 | 直写必须失败容器的 `exitReason`（含负载名）后列表可见 `必须工作负载「must-a」初始化失败` |

> 覆盖裁剪：T-E2（token 拒绝）由 `tests/api/src/cloud-controller/worker-handshake.test.ts` 覆盖；T-E4（异常退出/超时保留 `exitReason`、可强制销毁）与 T-E6（列表与 Job 对账）在 `K8S_ENABLED=false` 下无真实 Job 可对账，由 cloud-controller 单测锚定（`status-sync.test.ts` T-Y1/T-Y3/T-Y5 + reconcile、`container-service.test.ts` T-S4/T-S4b）；真实集群链路列为部署侧手工验收。

### Admin Cloud Workload E2E (`admin-cloud-workload.spec.ts`)

> 需要 admin-web / admin-api / cloud-controller 就绪：`aspire start && aspire wait admin-web admin-api cloud-controller`；cloud-controller 以 `K8S_ENABLED=false` 运行。
> T-E9/T-E10 通过直写共享 Mongo（`cloudcontainers` / `cloudworkloadlogs`）构造 `INITIALIZING`/`currentWorkloadName` 与执行记录，需要 `MONGODB_URI`（缺省时 `test.skip` 跳过）。
| 测试 | 描述 |
|------|------|
| T-E7 CRUD | 「工作负载」页新建（init+post）→ 编辑改名 → 删除二次确认后列表移除 |
| T-E7/T-E8 删除后消失 | 工作负载出现在启动选择列表 → 删除 → 启动选择列表不再出现 |
| T-E8 启动多选 | 启动对话框默认不选、按勾选顺序多选 → 容器列表行展示挂载的工作负载名称（顺序 = 勾选顺序） |
| T-E9 初始化中 | 直写 Mongo 置 `INITIALIZING` + `currentWorkloadName` → 页面展示「初始化中」徽章 + 当前脚本名 |
| T-E10 日志视图 | 直写 `cloudworkloadlogs` → 打开日志对话框展示阶段（初始化/清理）、状态（成功/失败）、脚本快照与输出，切换记录同步更新 |
| T-E11 非管理员 | 未登录访问 `/cloud-workloads` 重定向 `/login` |
| T-E12 参数配置全流程 | 新建工作负载配置四种参数类型（下拉单选/下拉多选/文本/布尔）与默认值 → 保存 → 列表展示参数数量（4）→ 编辑回显类型/默认值 |
| T-E12 非法值拦截 | 非法 key（数字开头）与下拉类型无可选项时给出提示且「保存」禁用 |
| T-E13 多依赖 | 勾选多个依赖 → 展示「已选依赖（按初始化顺序）」→ 列表展示依赖名称；依赖环 → 「检测到依赖环」提示且「保存」禁用 |
| T-E16 预制项展示 | 列表出现 Docker/Node.js/.NET/Aspire/OpenCode（Harness）/Kimi Code（Harness）/DeepSeek Harness（Harness）/Github/MongoDB/Playwright 与「预制」徽章（恰 10 个）；Aspire 行展示依赖 Docker/.NET；Node.js 展示 2 个参数；Playwright 行展示依赖 Node.js |

> 覆盖裁剪（计划裁决 17）：Aspire 以 `K8S_ENABLED=false` 启动、无真实工作容器回连，`INITIALIZING` 与脚本执行链路改由 cloud-controller/agent-controller 单测与 tests/api（直写 Mongo + 内部 API/GraphQL 查询）覆盖；E2E 只覆盖 CRUD、启动多选、状态/日志展示。真实集群链路（init/post 下发执行、超时保护、旧 worker 兼容、镜像重建）列部署侧手工验收。

### 前台云电脑 E2E (`cloud-host.spec.ts` / `cloud-host-readonly.spec.ts`)

> 需要 `HARNESS_ENABLED=true` 与 Aspire 全量服务；`K8S_ENABLED=false` 下容器只能停在 `STARTING`，E2E 覆盖到「启动中 → 停止 → 已销毁 → 删除」。
> 只读回看由 `cloud-host-readonly.spec.ts` 直写 Mongo（`cloudhosts` + `sessions`）构造终态 fixture，需要 `MONGODB_URI`（缺省时 skip）。

| 测试 | 描述 |
|------|------|
| T-AW2/T-AW3/T-AW4 | 新建入口、名称必填、harness 可选（0 个可提交，提示「可不选，之后在设置-工作负载中补装」）、无存储参数、选 1 提示「就绪后不会自动创建会话，需先创建或绑定工作区」、提交后 Sidebar 云图标 + 启动中 |
| T-AW-HARNESS | 创建 0-harness 云电脑成功（`harnessTypes=[]`、不默认建会话）；设置-工作负载展示「云电脑（Harness）」分组与「可选」徽标，运行中未安装可发起安装、无卸载入口（需 `MONGODB_URI` 推进 RUNNING） |
| E2E-1 | 普通创建不预置默认工作区、不自动建会话；ready 后展示无工作区提示，defaultSessionId/workspaceId 为 null |
| P10-CH1 | 未选 Github 项目 → 不弹四阶段进度框；ready 后 phase2 语义（无默认工作区/无默认会话，sessions=0） |
| P10-CH2 | 选 Github 项目 → 四阶段进度；成功后进入项目会话、回填 defaultSessionId、无空默认会话 |
| T-AW6/T-AW7/T-AW9 | 配置页状态/工作区+Harness 两栏；无活动会话直接停止；已销毁无再次启动；终态可删除并移出列表 |
| T-AW10 | 已销毁云电脑会话只读回看：无输入框/发送/继续，历史消息保留 |
| E2E-39/E2E-41 | 新建对话框展示「收费详情」（创建花费 / 运行消费 / 欠费强制销毁提示）；余额不足提示但**不前置禁用**创建 |
| E2E-40 | **未单独建用例**（需真实创建多台并各自启停）：数量放开语义由 `cloud-host-service.test.ts` T-CH-C7 与 `tests/api` 多台并行用例覆盖 |
| E2E-42 | **未单独建用例**（需真实 Github App 与云电脑）：帐号跟随/置灰由 `useGithubProjectForm.test.tsx`、`GithubProjectSetupDialog` 单测与 `T-CHG12..14` 覆盖 |

> RUNNING/默认会话/ACP 链路不在 E2E 断言（无真实 worker），由单测 + 真实集群手工验收覆盖。


## Github 工作负载

- `src/github-workload.spec.ts`：`HARNESS_ENABLED=true` 时通过 API 创建云主机，验证工作区 Github 图标、设置弹窗默认前缀 `~/workspace`（无默认工作区时预填，预览展开为 `/home/worker/workspace`）、前缀语义文案（最终地址 = `<前缀>/<owner>/<repo>`）、Github 工作负载固定勾选与未绑定账号引导；不调用真实 GitHub，成功 clone/凭据/会话链路依赖单测与部署侧手工验收。
- `src/cloud-host.spec.ts`：新建云电脑弹窗断言 `cloudHostWorkloadCatalog` 的真实数据（Aspire/Docker/.NET 可见、Aspire 依赖文案、勾选 Docker 出现耗时提示），再提交创建；K8S 关闭时只断言到「启动中」，不做就绪断言。

## 日志与可观测性（T-OBS20，`src/observability.spec.ts`）

| 测试 | 描述 |
|------|------|
| T-OBS20 日志 JSON 冒烟 | compose/Aspire 启动后四服务（agent-api / controller-api / admin-api / cloud-controller）首屏日志**每行可 `JSON.parse`**（字段 `level/time/service/msg` 齐备）；一次 GraphQL 请求的 `trace_id` 在 agent-api 与 admin-api 日志中**同时出现**（跨服务链路串通；SDK 未启用即日志全量无 `trace_id` 时该用例**明确 skip 并输出指引**，不假装通过）。最坏耗时（多次 `docker compose logs` 回落）超默认 30s，文件级 `test.setTimeout(60000)` |

> `OTEL_*` 环境变量**可选**：未配置 `OTEL_EXPORTER_OTLP_ENDPOINT` = SDK 完全不启动、零外发，日志 JSON 冒烟不依赖采集端即通过（日志不受采样/导出影响）；trace 贯通用例在检测不到 SDK（请求后日志全量无 `trace_id`）时**明确 skip 并输出指引**；如需验证 span 导出，另行配置 endpoint 并查看 collector 输出。字段字典 / 传播规则见 `contracts/observability.md`。

> 日志获取（任一可用即跑，全部不可得时用例**明确 skip 并输出指引**）：`AGENT_API_LOG_FILE` / `ADMIN_API_LOG_FILE` / `CONTROLLER_API_LOG_FILE` / `CLOUD_CONTROLLER_LOG_FILE`（日志文件路径），或 `OBSERVABILITY_LOG_DIR`（目录下 `<service>.log`），或 `docker compose logs <service>`（`OBS_LOGS_DISABLE_DOCKER=1` 关闭该回落，`COMPOSE_FILE` 指定 compose 文件）。trace 关联用例另需 `INTERNAL_API_TOKEN`（或 `ADMIN_INITIAL_PASSWORD` / `MONGODB_URI` 归一化管理员口令）以构造跨服务请求链。

## 云存储（`src/cloud-storage.spec.ts`）

- E2E-CS1/CS2：设置-云存储创建（报价全价/归档半价）→ 新建云电脑挂载 → 已挂载存储不再出现在可挂载下拉且无销毁入口 → 停止云电脑归档（`ARCHIVED` 且半价）→ 销毁 → 主列表移除、「已销毁」折叠区默认折叠、展开后可见。
- 依赖：`HARNESS_ENABLED=true`、`CLOUD_STORAGE_ENABLED`（缺省 true）、`INTERNAL_API_TOKEN`（ready/归档回调模拟）、`MONGODB_URI`（测试用户充值）；`K8S_ENABLED=false` 时归档由 InMemory Job 完成，真实恢复/压缩由内网集群手工验收覆盖。

## 工作流模板项目持久化（`src/cloud-host-repo-workflow.spec.ts`）

- E2E-RW1：云电脑配置页「工作流」页签展示合法模板可配置、不合法项标示原因，「重新检测」刷新。
- E2E-RW2：选模板 → 补 AI 节点 Harness 工具 → 提交 → 已配置列表出现并展示来源路径。
- E2E-RW5：本地控制器开放「工作流」页签（#613；云电脑行为零回归由 E2E-RW1/2 覆盖）。
- 依赖：`MONGODB_URI`（云电脑/控制器夹具）、`INTERNAL_API_TOKEN`；fake controller 注册 version `2.18.0` 并应答 `workflow-templates:scan`。
- 检测提示（GitHub 设置成功 / 手工新增工作目录）由 `ControllerConfigPage` 组件单测覆盖触发接线。

## 自定义工具（`src/settings-custom-tool.spec.ts`，#449）

- E2E-CT1：设置「自定义工具」区块结构（标题 + 工作区 badge、空态、NAV 项）→ 新增 prompt 工具
  （参数列表 + `$` 补全插入参数 chip）→ 列表展示 → 编辑 round-trip 回显（chip 不求值）→ 删除二次确认。
- E2E-CT2：http 表单 —— GET 类隐藏 body、POST 类默认 JSON、form `file` 选项禁用并提示本期不支持。
- E2E-CT3：Valut 名单查询仅返回名称（无 value 出参/取值入口）。
- MCP 动态目录与 tools/call 的 wire 级行为由 `servers/agent-api` 单测覆盖。

## 第三方登录 E2E（#503 / #510）

| 文件 | 说明 |
|------|------|
| `src/auth-oauth-helpers.ts` | 进程内 fake OIDC/GitHub 启动 + admin-api Provider 配置/清理 + 按钮文案工具（fake 实现复用 `tests/api/src/{fake-oidc-server,mock-github-server}`）。 |
| `src/auth-oauth.spec.ts` | E2E-OIDC1 登录页按钮随启停即时增减；E2E-OIDC2 完整重定向登录（#510 首登经身份选择页选择「创建新帐号」完成开户）；E2E-OIDC3 取消授权提示；E2E-GH1 GitHub 登录（需 agent-api 指向 fake GitHub，否则 skip）。 |
| `src/auth-oidc-binding.spec.ts` | #510 绑定优化（E2E-OBO1~7）：已有密码账户首登身份选择摘要 + 绑定已有帐号进入原账户、创建新帐号、验密失败可重试、设置页绑定列表与第二 provider 绑定（需 fake GitHub）、解绑二次确认、无密码最后一条解绑被拒、完成绑定后再次登录直登。 |
| `src/admin-auth-oauth.spec.ts` | E2E-AD-OA1「登录认证」CRUD 且 secret 不可见；E2E-AD-OA2 绑定→后台第三方登录；E2E-AD-OA3 未绑定被拒文案；E2E-AD-OA4 解绑后立即无法登录。 |

依赖：Aspire 全量（agent-web/admin-web/agent-api/admin-api/Redis/Mongo）；`INTERNAL_API_TOKEN`、`MONGODB_URI`；
fake OIDC 端口 `MOCK_OIDC_PORT=19419`、fake GitHub `MOCK_GITHUB_PORT=19418`（workers=1 串行）。

## 已实例化工作流接续（`src/workflow-continuation.spec.ts`）

- E2E-WCT1：详情页不可用提示条（控制器离线）→「接续」打开对话框 → 选目标控制器 B + 工作路径 B（Worktree 默认勾选、Harness 默认沿用 opencode）→ 提交成功 toast → 提示条消失 → 节点收敛 FAILED →「重启」确认后 B 收到 `acp:start` 恢复执行。
- E2E-WCT2：控制器恢复在线后不可用提示条与「接续」入口随 5s 轮询自动消失；可用实例无接续入口。
- 依赖：`MONGODB_URI`（改控制器 `status` 与伪造运行中节点 `sessionId`）、`INTERNAL_API_TOKEN`；spec 内 fake controller 应答 `acp:check`/`git:check`（isGitRepo=true）/`git:worktree:add|remove`/`acp:start|resume|stop`，目标工作区写入 `defaultBranch=main`。

## 工作流节点「立即失败」（`src/workflow-manual-fail.spec.ts`）

- E2E-WMF1：实例准备 HUMAN→AI→AI 并完成人类节点（AI 节点持会话）→ 节点列表「详情」抽屉点「立即失败」→
  确认框含三项后果 →「确认失败」→ toast、徽标「失败」、失败信息「失败原因：人工标记失败」+
  「失败来源：人工标记」、重试进度消失；fake controller 收到 `acp:stop`、零 `acp:resume`；下游节点保持等待；
  「重启节点」入口仍在（恢复路径与既有失败一致）。
- E2E-WMF2：取消分支——打开确认框后「取消」→ 节点仍执行中、fake 零 stop；已完成的人类节点抽屉无「立即失败」按钮。
- 依赖：agent-web / agent-api / controller-api 就绪 + `INTERNAL_API_TOKEN`（开户）；fake controller 应答
  `acp:check`/`git:check`/`acp:start`/`acp:resume`/`acp:stop`。

## 模型下发与上下文编辑（#533）

> 需求 #533；契约 `contracts/llm.graphql`；计划
> `docs/engineering/plan/20261117-feat-cloud-host-model-config-sync.md` §6.3。文件 `src/model-config-sync.spec.ts`。
> 依赖 agent-web / agent-api + `INTERNAL_API_TOKEN`（开户，缺省回落 admin-api `adminCreateFrontUser`，需 `MONGODB_URI`）。
> 供应商/模型一律按 `e2e-mcs-` 前缀自建自清（前台删除供应商连带其模型；后台 `batchDeleteGlobalProviders` 仅在
> `e2e-mcs-` 前缀内清理，不触碰外部数据）。上游 LLM 为 spec 内进程内 mock：`startMockLlmServer`（连通性/同步）
> 与带 `context_length` 的本地 mock（预填与上游上下文展示）。E2E-MCS2b 断言 admin-web 保存路径，需
> `ADMIN_WEB_URL`（缺省时该用例 skip）与 `MONGODB_URI`（管理员口令归一化）。

| 测试 | 描述 |
|------|------|
| E2E-MCS1 | 设置-「可用模型」新增自定义模型：输入上游同名模型 → 400ms 去抖后上下文自动预填（32000）→ 改自定义名并手填 128000 → 保存后 toast 含「部分 Harness 运行时不会重载模型配置」→ 展开供应商组：同步模型行展示「最长上下文：32,000 tokens」、自定义模型行展示「128,000 tokens」→「编辑上下文」清空 → 展示「未设置」 |
| E2E-MCS2 | 前台「添加供应商」保存成功 → 同一 toast 文案（与模型保存共用 `MODEL_CONFIG_APPLIED_NOTICE`）+ 列表出现供应商 |
| E2E-MCS2b | 后台「模型配置」页「添加供应商」保存成功 → 供应商可见，且页面 `部分 Harness 运行时不会重载模型配置` 计数为 0（只断言 admin 侧不存在该文案，不做跨 app 断言） |
| E2E-MCS3 | 非法上下文 `0` / `-5` / `abc` → 行内「请输入正整数」且「保存」禁用；恢复合法值后错误消失、保存可用；回到非法值后取消 → 列表无该模型且 API 回读 `models` 不含该名称（未落库） |
## 云电脑工作组件版本与立即升级（E2E-UPG，需求 #551）

- 文件：`src/settings-cloud-host-upgrade.spec.ts`；前置 `HARNESS_ENABLED=true` + `MONGODB_URI` + `REDIS_URL`。
- 范围（计划 D8）：版本区块三态展示、按钮可见性、周期小字、点击后错误提示路径；
  happy path（worker 收事件 → 钉版重启 → 版本收敛）不在 E2E（外部拿不到合法 worker 一次性 token），
  由 cloud-controller 集成测试与 `tests/api` 错误映射覆盖。
- 夹具：`cloudhosts.status=RUNNING`、`cloudcontainers.agentGearVersion`、Redis `agent-gear:latest-version`
  直写；串行执行（全局 `workers: 1`）。
- 用例：E2E-UPG1 一致态展示 + 无按钮 / E2E-UPG2 不一致 → 按钮、字段缺失 → `—` 且无按钮 /
  E2E-UPG3 点击 → 升级中态 + `container is not online` 中文 toast + 按钮恢复 /
  E2E-UPG4 非 RUNNING 无按钮 / E2E-UPG5 既有面板关键路径零回归。

## 接口性能优化（#584）

| 编号 | 断言 |
|------|------|
| E2E-HP1 | 首屏仅 1 次 HomeOverview，且归档清单请求首屏 0 次（按 operationName 判定：`GetArchivedSessions` / `GetWorkflowInstances` + `variables.archived:true`） |
| E2E-HP2 | 展开「已归档」才发归档请求；标题与列表无数量；空态可展开；折叠再展开按 `cache-and-network` 重新拉取（不承诺复用缓存） |
| E2E-HP3 | workspaceContext/模板/配置随 15s 轮询刷新（建数据后一个周期内可见） |
| E2E-WSF1 | 「新建工作流」弹窗与工作区列表不展示离线/删除控制器工作区 |
| E2E-SET1 | 设置页打开请求 ≤3（1 次 SETTINGS_OVERVIEW + 少量按需），7 大分类逐类进入后各区块内容完整、操作后即时更新（v2 主从视图单分类渲染，逐 `?category=`/分类按钮巡览断言） |
| E2E-SARCH1/SARCH2 | 「已归档」无数量 + 展开加载；归档/取消归档行为不变 |

## 非云专属能力对本地控制器开放（`src/local-controller-feature-parity.spec.ts` + `src/cloud-host-issues-linkage.spec.ts` 的 `Local Issues linkage`，#613）

- E2E-LCP1：本地控制器（`type=local`）项目工作区作为仓库知识库候选（同一控制器多工作区各自一条、`data-testid` 按 `workspaceId` 唯一）；展开触发扫描、逐级打开文档。
- E2E-LCP2：本地控制器「工作流」页签检测 `.zag/workflow/templates`、配置模板并出现在已配置列表。
- E2E-LCP3（环境阻塞）：本地 Worktree 提交作者需真实 agent-gear 控制器与磁盘 git 仓库；由 agent-controller `T-LGS2` + agent-api `T-LGS1`/`T-WF-C3` 锁定命令与载荷。
- E2E-LCP4：本地配置页顶部版本信息卡（当前版本 / 复制升级命令）且无「立即升级」。
- E2E-LCP5（`cloud-host-issues-linkage.spec.ts`）：本地 Issue 触发使用已存在工作区——直接插入 `PENDING_WORKSPACE` 触发记录驱动 runner，断言无 setup/clone 且 `workspaceId` = 联动配置工作区（webhook 验签入口由既有 API 套件覆盖）。
- E2E-LCP7（`local-controller-feature-parity.spec.ts`）：本地 GitHub 页签仅渲染 Issues 联动，无「GitHub 项目设置」入口（云电脑保持项目设置 + 联动）。
- E2E-LCP6（云主机零回归）：由既有 `cloud-host-repo-workflow.spec.ts` / `repo-knowledge-base.spec.ts` 承接口径。
