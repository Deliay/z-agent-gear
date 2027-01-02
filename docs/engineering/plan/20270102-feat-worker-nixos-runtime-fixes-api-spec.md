---
description: NixOS 云容器运行期环境修复（Issue #971）后端 API 集成测试 spec——范围、Aspire 测试环境与串行纪律、数据准备（内置预置项/管理员编辑回退/两阶段存量升级夹具）、API-NIX1~NIX9 用例清单与断言、失败判定；覆盖 admin-api CloudWorkload GraphQL 只读脚本与 Playwright 参数默认值、字段/权限/契约零变更、管理员定制回读、迁移账本与字节一致性、存量升级收敛
type: Permanent
tags: [云容器, NixOS, 工作负载, 迁移, API, 契约回归, 测试Spec]
---

# NixOS 云容器运行期环境修复 - API 集成测试 Spec（spec-worker-nixos-runtime-fixes-api）

**功能名称**：NixOS 云容器运行期环境修复（Issue #971）
**关联 PRD**：[[../../product/draft/20270102-worker-nixos-runtime-fixes.md]]
**关联实现计划**：[[20270102-feat-worker-nixos-runtime-fixes.md]]
**关联技术提案**：[[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]
**关联 Issue**：[Deliay/z-agent-gear#971](https://github.com/Deliay/z-agent-gear/issues/971)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-worker-nixos-runtime-fixes`
**领域模型影响**：无新增领域模型变更；本 spec 验证的 `cloudworkloads` 刷新口径与不变量已由技术提案同步至 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（NixOS 容器运行期环境契约、核心不变量 #21）与 `01-聚合与实体.md`（CloudWorkload 不变量 Issue #971 方案）。测试规格不改变聚合/字段/契约。

> 本 spec 是 [[20270102-feat-worker-nixos-runtime-fixes.md]] §3.5/§5 引用的**可独立执行交付物**。默认用例在 `tests/api/src/admin-api/nixos-runtime-refresh.test.ts` 落地；复用 `tests/api/src/admin-api/helpers.ts` 的 `ensureAdminLogin` / `adminGql` 与 Mongo 连接方式，新增 helper 收敛在同文件或 `nixos-runtime-refresh-support.ts`。
>
> **被测产品范围**：仅 `admin-api` 的 `CloudWorkload` GraphQL 读/写、`cloudworkloads` 数据与 `admin_migrations` 账本在迁移 028 → 刷新迁移（计划名 `029-nixos-runtime-refresh`，最终编号按实现计划 D2 协调）后的可观测结果。**无 GraphQL schema/字段/错误码/权限变更**；运行期镜像与预制脚本的实际执行由 `deploy/images/worker-nixos/verify-image.sh`、镜像 CI 与 `entrypoint.test.sh` 覆盖；迁移内部历史匹配/幂等边界由 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.test.ts` 覆盖。
>
> **代码事实提醒**：`admin-api` 启动时自动执行迁移（`admin_migrations` 账本，`028 → 刷新迁移`），因此 fresh 环境断言的是迁移后最终数据。`adminCloudWorkloads` 返回全部工作负载（含容器/Harness/自定义），禁止在断言中使用全局预置总数（既有 `cloud-workload.test.ts` 的 10 条旧断言已因 028 播种 7 条 NixOS 标准预置而过时，本 spec 一律按 `presetKey`/`name` 精确筛选）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| 4 条 NixOS 预制标准工作负载 GraphQL 只读结果：`initScript` 目标版本、`paramSchema.defaultValue` 公开国内镜像、`dependsOnWorkloadIds`/`isPreset`/`workloadKind`/身份字段不变 | GraphQL `adminCloudWorkloads`；MongoDB `cloudworkloads` | API-NIX1、API-NIX2、API-NIX3、API-NIX4、API-NIX5 |
| 脚本关键契约断言：受控 `sudo` + 托管 profile `/nix/var/nix/profiles/zag-worker`、Node 版本切换清理/回落/硬校验、dotnet `10.` 硬校验、mongodb `NIXPKGS_ALLOW_UNFREE=1 --impure`、Playwright 无 `|| true` + `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` + 硬校验、默认源去内网化/公开国内镜像 | GraphQL `adminCloudWorkloads` 返回的脚本文本与参数默认值 | API-NIX2~5 |
| GraphQL CRUD 契约与管理员定制：`adminUpdateCloudWorkload` 修改预置脚本/参数后回读保持；不影响其他字段/文档；错误与校验语义不变；未登录/非法 token 拒绝 | GraphQL `adminUpdateCloudWorkload` / `adminCloudWorkloads`；MongoDB 断言 | API-NIX6、API-NIX7 |
| 数据模型不变与持久化一致性：仅 `initScript`/`paramSchema.*.defaultValue` 数据变化，字段类型/默认结构/索引/无关文档不变；GraphQL 返回与 DB 字节一致；账本记录 028 与刷新迁移且重复读取/重启不重复/不重建 | GraphQL 回读；MongoDB `cloudworkloads`、`admin_migrations` | API-NIX8 |
| 存量升级收敛（两阶段夹具）：旧脚本/旧默认值刷新、管理员定制保留且可观测 skip、已删除项不恢复、与 fresh 结果一致；增加 028→刷新迁移后结果一致 | 预置旧数据 + 重启 `admin-api` 后 GraphQL/DB 断言（需两阶段执行，见 §2.1/§3 F5） | API-NIX9 |
| 既有回归面 | `adminCloudWorkloads`/CRUD、旧 Ubuntu 预制项、容器/Harness 工作负载、可见性规则、`028` 相关既有 API/单测 | 回归清单（见 §4.6） |

### 1.2 不在本 spec 范围

- **镜像构建与容器运行期行为**：`Dockerfile`/`flake.lock`/GC Root/`registry.json`/nix-ld 合并库目录/三端 PATH/空主目录包源/受控 `nix eval`/Node 20-22-24 实际切换/非登录外部二进制——由 `deploy/images/worker-nixos/verify-image.sh`、CI 镜像构建与 `entrypoint.test.sh` 覆盖（见实现计划 §5 T-IMG-*/T-NIX-*/T-SCRIPT-*）。
- **迁移内部算法细节**：历史脚本字节集合、数组元素条件更新、幂等/定制跳过/已删除项/无关项边界的纯函数与 DB 级单测——由 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.test.ts` 覆盖；本 spec 仅通过重启后的 API/DB 可观测结果验证存量升级（API-NIX9）。
- **真实工作负载执行**：不启动真实 NixOS 容器、不执行 `nix profile install`、不访问公网/国内镜像源、不验证 `cloudworkloadlogs` 新执行记录（历史快照不回溯由架构保证）。
- **前端 UI/E2E**：不测试 admin-web 工作负载编辑弹窗/列表展示与 agent-web 页面（无源码改动；归既有 L2 browser/unit 回归）；不新增 `tests/e2e`。
- **契约变更**：不验证不存在的 GraphQL 字段/错误码/事件变化（本需求零契约变更）；不改动 PRD/提案/领域模型语义。

## 2. 环境

### 2.1 编排与执行

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 启动服务（项目根目录；端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe admin-api

# 2) 默认阶段：执行 API-NIX1~NIX8（fresh 默认数据；需串行）
ADMIN_API_URL=http://localhost:10003/graphql \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongo uri 含 tlsAllowInvalidCertificates=true> \
pnpm --dir tests/api test -- run src/admin-api/nixos-runtime-refresh.test.ts

# 3) 可选两阶段存量升级阶段 API-NIX9（需重启且准备旧夹具；仅在显式开关下运行）
#    阶段 A：在 admin-api 未启动/停止后，按 §3 F5 直写存量旧数据与 admin_migrations（移除 029 账本）
#    阶段 B：aspire start（等待 admin-api 完成 028→029 迁移）后带开关执行：
NIXOS_REFRESH_UPGRADE_PHASE=verify \
ADMIN_API_URL=http://localhost:10003/graphql \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongo uri> \
pnpm --dir tests/api test -- run src/admin-api/nixos-runtime-refresh.test.ts -t "API-NIX9"
```

- **门控口径**：`API-NIX1~NIX8` 在 `ADMIN_API_URL` 可达时默认执行，核心用例（NIX1~5、NIX7 未登录拒绝、NIX8）不依赖 `MONGODB_URI`；涉及 DB 断言/直写的 NIX6、NIX8 的 DB 部分、NIX9 在缺少 `MONGODB_URI` 时显式 `skipIf` 并在用例标题标注「(需 MONGODB_URI)」；`NIXOS_REFRESH_UPGRADE_PHASE=verify` 未设置时 API-NIX9 显式 skip 并在标题标注「(需两阶段存量升级夹具)」，设置后不得 skip；禁止静默跳过。
- **无新服务配置**：不新增生产 env/开关/端口/镜像配置；两阶段开关仅测试进程侧读取，不传给生产服务。
- **迁移名协调**：若实现期按 D2 将迁移名改为 `030-...` 或合并 #972，本 spec 中断言 `admin_migrations` 的迁移名需同步为最终名称（断言集合含 028 与刷新迁移名，不硬编码唯一固定后缀字符串到多处；统一 helper 常量）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `ADMIN_API_URL` | 必需 | admin-api GraphQL 地址（默认 `http://localhost:10003/graphql`）；用例只调 admin GraphQL |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需 | `ensureAdminLogin()` 归一化管理员登录态到测试密码；与既有 admin-api 套件共享 |
| `MONGODB_URI` | DB 断言/两阶段夹具必需 | 直读 `cloudworkloads`/`admin_migrations`；Aspire 自签 TLS 按既有指引追加 `tlsAllowInvalidCertificates=true`；缺失时仅 DB 相关用例显式 skip |
| `INTERNAL_API_TOKEN` | 本 spec 不直接使用（套件共享） | 保留既有 tests/api 环境约定，`helpers.ts` 依赖的公共环境；本 spec 不创建前台用户 |
| `API_URL` / `CONTROLLER_API_URL` / `REDIS_URL` | 不需要 | 本 spec 不调用 agent-api/controller-api，不涉及 Redis；若全量套件一起跑按 tests/api/AGENTS.md 提供 |
| `HARNESS_ENABLED` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` / `CREDENTIAL_ENCRYPTION_KEY` | 不需要 | 不创建云容器/Harness 配置/供应商密钥 |
| `NIXOS_REFRESH_UPGRADE_PHASE` | 仅 API-NIX9 必需 | 置 `verify` 时启用两阶段存量升级断言；默认未设置时 API-NIX9 显式 skip |
| 新增生产环境变量 | **无** | 本需求无新 API/env/secret；构建期/镜像变量见实现计划 §7.4 |

### 2.3 复用 helpers 与新增 helper

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `ensureAdminLogin()` / `adminGql()` / `adminGqlRequest()`（既有 `tests/api/src/admin-api/helpers.ts`） | 管理员登录归一化、GraphQL POST、`errors`/`data` 解析 | 全部用例 |
| `mongoDb()`（新增于 support） | 按 `MONGODB_URI` 连接/复用 mongoose 连接，返回 `mongoose.mongo.Db` | DB 断言/两阶段夹具 |
| `parseNixosPresets(list)`（新增） | 按 `presetKey`/`name` 精确筛出 4 条 NixOS 预置项并构建 Map；不依赖全局列表长度 | NIX1~NIX5 |
| `getParam(workload, key)` / `restoreWorkload(snapshot)`（新增） | 读取 `paramSchema` 指定项；用例 `finally` 恢复管理员编辑前的 `initScript`/`paramSchema` | NIX6、NIX9 |
| `readAdminMigrations()`（新增） | 读取 `admin_migrations` 中 `name`/`executedAt`，供账本断言 | NIX8、NIX9 |
| 两阶段夹具 helper（可选 `nixos-runtime-refresh-fixtures.ts`） | 生成旧脚本/旧默认值/管理员定制/已删除项夹具文档；仅在 NIX9 阶段外由测试/脚本调用 | NIX9 |

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 使用用例/约束 |
|---|---|---|---|
| F1 | 管理员登录态 | `await ensureAdminLogin()` 获取 `mustChangePassword=false` 的 token | 全部；复用既有归一化逻辑，不新增管理员账号 |
| F2 | 4 条 NixOS 预置基线 | 通过 GraphQL `adminCloudWorkloads` 读取并断言存在 `presetKey`：`nodejs-nixos`（名 `Node.js (NixOS)`）、`dotnet-nixos`（名 `.NET (NixOS)`）、`mongodb-nixos`（名 `MongoDB (NixOS)`）、`playwright-nixos`（名 `Playwright (NixOS)`）；同时记录 `dependsOnWorkloadIds` 与 `paramSchema` 结构快照 | NIX1~NIX8；若缺失说明迁移 028/029 未执行或环境损坏，核心用例直接失败（不得 skip） |
| F3 | 无关对照组 | 同一 `adminCloudWorkloads` 结果中读取旧 Ubuntu 预置项（`Playwright`、`Node.js`、`MongoDB`、`.NET`）、`nixos-container`/`ubuntu-container`、任意 `workloadKind='HARNESS'` 行；必要时通过 `adminCreateCloudWorkload` 创建唯一名称自定义 `STANDARD` 工作负载 | NIX8（只断言不相关文档的 `initScript`/`paramSchema` 未被修改；自定义项 `afterEach` 清理）；NIX1 不依赖总数 |
| F4 | 管理员定制回读夹具（NIX6） | 读取某条预置项（如 `nodejs-nixos` / `playwright-nixos`）原始 `initScript` 与 `paramSchema`（记录快照）；`try` 内调用 `adminUpdateCloudWorkload` 将 `initScript` 改为带唯一标记 `# api-nix6-<suffix>` 的合法脚本、将 `playwright-nixos` 的 `playwright_download_host.defaultValue` 改为 `https://custom.example.test/playwright-<suffix>`；回读断言；`finally` 用原快照恢复并断言恢复成功 | NIX6；必须 `try/finally`，即使断言失败也恢复，避免污染其他用例/环境；不改变其他字段 |
| F5 | 两阶段存量升级夹具（NIX9，仅 `NIXOS_REFRESH_UPGRADE_PHASE=verify`） | 阶段 A（停止 `admin-api` 后，经 `MONGODB_URI` 直写或由 QA 脚本使用备份/常量）：在 `cloudworkloads` 中为 4 条 NixOS 预置项设置 028 历史 `initScript`、将 `playwright-nixos` 的 `playwright_download_host.defaultValue` 设为 028 源码中的历史内网默认值（以 028 常量为准）；另选 1 条（或克隆/保护方式）模拟管理员定制：将 `dotnet-nixos` 脚本改为自定义脚本 `# customized-dotnet-<suffix>` 并保留目标默认值；再删除 1 条预置（例如 `mongodb-nixos`）模拟已删除项；记录 4 条原始 `_id` 与修改前快照；删除 `admin_migrations` 中刷新迁移记录（保留 028 账本）以确保 029 会执行；阶段 B 启动 Aspire/admin-api（确认 `wait` 就绪）后带 `NIXOS_REFRESH_UPGRADE_PHASE=verify` 执行 NIX9。**约束**：此夹具会改写共享 DB 预置数据，仅用于独立/可回滚测试环境；`finally` 恢复 4 条原文档（或由 QA 脚本统一清理/重播种），不得污染默认 `API-NIX1~8` 运行；文档中注明直写模拟历史数据/升级前态，不是正常业务写入 | NIX9；验证后恢复环境（若被删行由 028/种子恢复或通过备份恢复），并在报告注明 |
| F6 | 断言用集合 | `cloudworkloads`：按 `presetKey` 查询 4 条文档，核对 `_id`/`name`/`initScript`/`paramSchema`/`dependsOnWorkloadIds`/`isPreset`/`workloadKind`/`visibility`/`visibleTenantIds`；`admin_migrations`：读取 `name`、`executedAt`；不修改集合结构/索引 | NIX1~NIX9（按需 MONGODB_URI） |

> 数据纪律：不用 API 创建同名/重复的 NixOS 预置项替代真实预置（唯一约束会拒绝/污染）；不改 `028` 文件；不调用 `syncIndexes`；NIX6/F5 修改必须 `finally` 恢复；禁止断言 `adminCloudWorkloads` 全局总条数或全部预置总数。

## 4. 用例清单与断言

> 公共不变量（任一命中即失败）：4 条 NixOS 预置项存在且 `workloadKind==='STANDARD'`、`isPreset===true`、`presetKey`/`name`/`dependsOnWorkloadIds` 结构不变；`initScript` 字节与 DB 文档完全一致；`playwright_download_host` 类型/标签/options 不变而默认值为 `https://registry.npmmirror.com/-/binary/playwright`；一切默认源/脚本中不出现已下架内网域名；GraphQL 契约字段无新增/删除、无错误行为变化。

### 4.1 预置脚本与默认值（API-NIX1~NIX5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NIX1 | NixOS 预置项存在性与结构不变 | 管理员 `adminCloudWorkloads` 查询 `CloudWorkload` 公共字段（`id name initScript postScript paramSchema{key label type options defaultValue} dependsOnWorkloadIds isPreset workloadKind harnessType visibility visibleTenantIds createdAt updatedAt`）；按 `presetKey` 筛出 4 条；若有 `MONGODB_URI`，按 `cloudworkloads.findOne({presetKey})` 对比 | 4 条均存在且各 `presetKey` 唯一（各 1 条）；`isPreset===true`、`workloadKind==='STANDARD'`、`harnessType===null`；`dependsOnWorkloadIds` 与 028 播种基线一致（`nodejs-nixos`/`dotnet-nixos`/`mongodb-nixos` 含 `nixos-container`；`playwright-nixos` 含 `nodejs-nixos` 与 `nixos-container`，具体集合以基线快照为准）；`paramSchema` 结构：仅 `nodejs-nixos` 的 `version`/`package_manager` 与 `playwright-nixos` 的 `playwright_download_host` 不变，其他为空；无 GraphQL errors；DB 文档字段与 GraphQL 字节一致（需 MONGODB_URI） |
| API-NIX2 | `nodejs-nixos` 脚本契约与参数默认值 | 读取 `nodejs-nixos.initScript` 与 `paramSchema`；检查字符串断言与 DB 回读 | 脚本包含：`/nix/var/nix/profiles/zag-worker`（受控托管 profile）、`sudo` + `nix profile list`/`nix profile remove`/`nix profile install`、`nodejs_` 条目清理与 `jq` 精确筛选语义、目标等于系统预装版本时的回落逻辑（可识别 `/nix/var/nix/profiles/default/bin/node` 或等价系统版本检测注释/命令）、`hash -r`/重新解析 `command -v node`、`node -v` 主版本硬校验（失败非零）、默认 registry `https://registry.npmmirror.com/`、`npm config set registry` 与 `pnpm config set registry`、包管理器安装路径；不包含已下架内网域名；不包含裸 `nix profile install "nixpkgs#nodejs_` 无 `sudo`/无 `--profile` 的旧形态；`paramSchema` 含 `version`（options `['20','22','24']`，default `24`）与 `package_manager`（默认 `['pnpm']`）不变 |
| API-NIX3 | `dotnet-nixos` 脚本契约 | 读取 `dotnet-nixos.initScript` | 包含受控 `sudo` + `--profile`/托管 profile 安装 `nixpkgs#dotnet-sdk_10`、幂等锚点 `dotnet --list-sdks` + `grep -q '^10\.'`、`hash -r`/重解析、安装后 `dotnet --list-sdks` 硬校验且失败非零；不包含裸 `nix profile install "$NIX_ATTR"`（无 `sudo`/无托管 profile）；不含内网域名；`paramSchema` 为空数组不变 |
| API-NIX4 | `mongodb-nixos` 脚本契约 | 读取 `mongodb-nixos.initScript` | 包含 `sudo env NIXPKGS_ALLOW_UNFREE=1`（或 `sudo` 显式保留该变量的等价受控调用）与 `--impure`、受控 `--profile`/托管 profile 安装 `nixpkgs#mongodb`、幂等锚点 `command -v mongod`、安装后 `mongod --version` 强制校验、失败非零；不含裸 `NIXPKGS_ALLOW_UNFREE=1 nix profile install`（无 `sudo`）；不含内网域名；`paramSchema` 为空数组不变 |
| API-NIX5 | `playwright-nixos` 脚本与默认下载源 | 读取 `playwright-nixos.initScript` 与 `paramSchema`；定位 `playwright_download_host` | `paramSchema` 中 `playwright_download_host` 恰有 1 项，`label`/`type`（`TEXT`）/`options`（`[]`）与基线不变，`defaultValue==='https://registry.npmmirror.com/-/binary/playwright'`；脚本包含：`WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST` 参数覆盖与 `PLAYWRIGHT_DOWNLOAD_HOST` 等效环境覆盖、默认值同一公开镜像、`/etc/profile.d/playwright.sh`、`pnpm add -g playwright`、受控 `sudo` + 托管 profile 安装 `nixpkgs#chromium`、**不包含** `|| true`、`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向托管 profile 可执行文件并存在/可执行硬校验、`playwright --version` 校验；不包含已下架内网域名；DB 文档默认值与 GraphQL 一致（需 MONGODB_URI） |

### 4.2 管理员定制、契约与数据一致性（API-NIX6~NIX8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NIX6 | 管理员定制脚本/默认值可读回且不被读取路径重置 | F4 快照；`adminUpdateCloudWorkload` 更新 `nodejs-nixos` 的 `initScript` 为自定义脚本（唯一标记、长度 ≤16 KiB、非空）；再更新 `playwright-nixos` 的 `paramSchema` 为原结构仅改 `playwright_download_host.defaultValue='https://custom.example.test/playwright-<suffix>'`（保留其他项/结构；其他预置项不变）；调用 `adminCloudWorkloads` 两次；`finally` 恢复并断言 | 两次更新均无 errors；回读 `nodejs-nixos.initScript` 精确等于自定义脚本；`playwright_download_host.defaultValue` 精确等于自定义地址；两次列表查询结果一致（无隐式重置/二次刷新覆盖）；其他字段/其他 4 条无关预置脚本与参数不变；DB 文档（需 MONGODB_URI）同样保存管理员值；`finally` 恢复后回读与原始快照字节一致。注：迁移在启动时已执行，该用例验证 API 层不覆盖管理员配置；迁移跳过语义由 API-NIX9 与 029 单测验证 |
| API-NIX7 | 契约/鉴权/错误语义零回归 | 1) 无 token 调用 `adminCloudWorkloads` 与 `adminUpdateCloudWorkload`（构造任意合法 id，不实际修改）；2) 携带非法 token 调用；3) 管理员以合法输入读取 GraphQL schema 字段（或执行等价 introspection 查询，验证 `CloudWorkload`/`CloudWorkloadParamField` 字段集合与更新输入字段集合）；4) 对不存在 id 调用 `adminUpdateCloudWorkload` 与非法输入（如 `initScript` 超 16 KiB）调用更新 | 无/非法 token 返回 GraphQL 鉴权错误（`Not authenticated` 或既有未授权语义，逐字与既有 admin 套件一致），不产生写入；schema 字段集合与 `contracts/admin-cloud-workload.graphql` 一致（仅既有字段，无新增/删除/改名，`paramSchema` 仍含 `key/label/type/options/defaultValue`）；不存在 id 返回既有错误文案；非法脚本大小返回既有校验错误，不写入/不修改任何预置文档 |
| API-NIX8 | DB 字段一致性、无关数据不变与迁移账本幂等 | 读取 GraphQL 4 条预置与 DB 文档（需 MONGODB_URI）：逐字节比较 `initScript` 与 `paramSchema` 默认值；读取 F3 无关对照组脚本/参数快照；读取 `admin_migrations` 集合全部 `name`；重复执行 `adminCloudWorkloads` 两次 | DB 4 条 `initScript` 与 GraphQL 完全相同（含换行/转义，不做 trim/归一）；4 条 `playwright_download_host.defaultValue` 与 GraphQL 一致为公开国内镜像；`name`/`presetKey`/`dependsOnWorkloadIds`/`isPreset`/`workloadKind`/`visibility`/`visibleTenantIds` 与基线一致；无关 Ubuntu/容器/Harness/自定义工作负载文档脚本与参数未被修改；`cloudworkloads` 中 4 个 `presetKey` 各仅 1 条文档，无新增/删除/重建（`_id` 与运行前一致）；`admin_migrations` 包含 `028-container-workloads-and-nixos` 与刷新迁移名（计划 `029-nixos-runtime-refresh`，按 D2 最终名），各仅 1 条；重复列表查询稳定无数据变化；4 条脚本与默认值中无已下架内网域名 |

### 4.3 存量升级收敛（API-NIX9，两阶段夹具）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NIX9 | 存量旧数据升级后 API 可观测收敛、管理员定制保留、已删除不恢复 | 按 §3 F5 阶段 A 准备：4 条预置写入 028 历史脚本与历史内网 Playwright 默认值、`dotnet-nixos` 改为管理员自定义脚本、删除 `mongodb-nixos` 文档、移除刷新迁移账本（保留 028）；阶段 B 启动 `admin-api` 等待迁移完成后，带 `NIXOS_REFRESH_UPGRADE_PHASE=verify` 调 `adminCloudWorkloads`；再读 DB；`finally`/清理阶段恢复原 4 条文档与账本状态（或由 QA 脚本重播种并复跑默认用例确认） | 未定制项：`nodejs-nixos`、`playwright-nixos` 的 `initScript` 等于目标标准脚本，`playwright_download_host.defaultValue` 等于 `https://registry.npmmirror.com/-/binary/playwright`；自定义项：`dotnet-nixos.initScript` 保持管理员自定义脚本字节不变（未被覆盖）；已删除项：`mongodb-nixos` 在 GraphQL/DB 中仍不存在（未被重建）；`admin_migrations` 新增刷新迁移记录（1 条）；`028` 账本仍在且 028 文档/依赖未被改写；与 fresh 环境同目标脚本（对未定制项）字节一致；GraphQL/DB 一致；若迁移日志可采集（可选验证，不依赖日志环境），存在 `customized-skip`/`missing-skip` 结构化记录且无脚本全文；重复调用 `adminCloudWorkloads` 稳定 |

### 4.4 回归清单

- `tests/api/src/admin-api/cloud-workload.test.ts`：既有 CRUD/参数/依赖/预制行为；若其旧的全局预设计数断言（10 条）因 028 播种 NixOS 预设失败，按实现计划 D14 最小对齐测试口径后通过；不改变业务预期。
- `tests/api/src/admin-api/cloud-host-container-selection.test.ts`、`cloud-container.test.ts`、`harness-workload-visibility.test.ts`：工作负载/容器可见性与创建路径零回归（`admin-api` schema/服务未改）。
- `servers/admin-api` 单测：`028-container-workloads-and-nixos.test.ts` 原样通过、`029-nixos-runtime-refresh.test.ts` 全绿、`no-console` 守卫、`runner.test.ts`。
- `deploy/images/worker-nixos/entrypoint.test.sh` 与 `verify-image.sh`（CI）作为运行期行为门禁通过；Ubuntu `deploy/images/worker/entrypoint.test.sh` 零回归。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **预置数据未刷新/被误改**：4 条 NixOS 预置任一缺失（非 NIX9 删除夹具环境）、脚本仍含旧 `nix profile install` 无 `sudo`/无托管 profile 形态、默认下载源仍为内网/旧地址、GraphQL 与 DB 字节不一致、`paramSchema` 结构或 `dependsOnWorkloadIds`/身份字段变化。
2. **内网残留或默认口径错误**：4 条脚本/默认值/参数默认值出现已下架内网域名；`playwright_download_host.defaultValue` 不是 `https://registry.npmmirror.com/-/binary/playwright`；脚本缺少受控 `sudo`/托管 profile/版本硬校验/`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`/`NIXPKGS_ALLOW_UNFREE` 透传/`|| true` 仍存在等契约标记。
3. **管理员定制被覆盖**：`adminUpdateCloudWorkload` 后回读不等于管理员值、被隐式刷新覆盖；NIX9 中自定义 `dotnet-nixos` 脚本被覆盖；已删除 `mongodb-nixos` 被重建；迁移记录重复或未新增。
4. **GraphQL 契约/鉴权/错误回归**：无/非法 token 未被拒绝或产生写入；schema 字段集合与 `contracts/admin-cloud-workload.graphql` 不一致（新增/删除/改名）；`CloudWorkloadParamField` 字段缺失或类型变化；不存在 id/超长脚本的错误语义或零副作用被破坏。
5. **无关数据/历史迁移受影响**：旧 Ubuntu 预置、容器/Harness/自定义工作负载脚本或参数被修改；`028` 账本丢失/重复；`cloudworkloads` 出现复制/重建文档（`_id` 改变或同 `presetKey` 多条）；`028` 源文件/既有测试被改动。
6. **环境/执行纪律失败**：`admin-api` 未启动/不可达；核心用例被 skip；DB 断言因缺 `MONGODB_URI` 静默跳过核心 NIX8 数据一致性；NIX6/F4 未 `finally` 恢复导致后续用例污染；与 `tests/e2e` 并行导致共享 DB/服务超时或状态污染。

### 5.2 执行纪律

- `tests/api` 串行执行（`fileParallelism: false`）；每用例独立管理编辑并恢复；禁止依赖用例执行顺序（NIX6 修改必须恢复，NIX9 独立开关与独立环境/清理）。
- 所有 GraphQL 断言先确认 `errors` 为空再断言 `data`；预期错误断言逐字文案/既有错误码；DB 为事实源，GraphQL 为被测输出；字符串比较使用精确相等（字节/包含 `toContain` 用于契约标记）。
- 任一失败输出：用例 ID、GraphQL 响应/errors、4 条预置的 `presetKey`/`initScript` 关键片段（避免整屏过长时可输出哈希/差异定位）、DB 文档关键字段、`admin_migrations` 记录与相关环境变量是否存在；超时即失败。
- 禁止为通过测试删除/放宽契约标记断言；禁止在夹具失败后继续执行后续断言；两阶段 NIX9 执行后必须恢复/重播种并复跑默认用例（至少 API-NIX1~NIX5）确认环境洁净。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §1 / §4.1 | 实现计划 §1.1/§3.2/§3.5、技术提案 §3.4/§3.5、PRD 功能点 2/5 |
| §2 / §3 | `tests/api/AGENTS.md`、实现计划 §3.5/§5/§6、审核待确认 2（迁移协同） |
| §4.2 | 实现计划 D3/D13/D14、技术提案 §3.1/§3.5（零契约变更、管理员定制） |
| §4.3 | 实现计划 §6.2、PRD 功能点 5、技术提案 §3.5（028 不可变、刷新、管理员定制、已删除不恢复、幂等） |
| §5 | `docs/engineering/common-rules.md`（Test Pitfalls、执行纪律）、`tests/api/AGENTS.md` |

## 7. 相关文档

- [实现计划] [[20270102-feat-worker-nixos-runtime-fixes.md]]（§3 子项目任务、§5 测试矩阵、§6 迁移顺序、§7 上线单、§8 代码事实与裁决）
- [技术提案] [[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]（§3.1~§3.5 契约、§5.2 设计点、§10 验收）
- [PRD] [[../../product/draft/20270102-worker-nixos-runtime-fixes.md]]（功能点 1/2/3/4/5/6 与验收标准）
- [契约] `contracts/admin-cloud-workload.graphql`（本需求零变更；`CloudWorkload`/`CloudWorkloadParamField`/`UpdateCloudWorkloadInput`）
- [测试规范] `tests/api/AGENTS.md`、`docs/engineering/common-rules.md`
- [领域模型] `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（NixOS 运行期契约、核心不变量 #21）、`01-聚合与实体.md`（CloudWorkload 不变量）
- [格式先例] [[20270102-fix-cloud-host-container-selection-api-spec.md]]、[[20261217-feat-working-directory-cloud-container-api-spec.md]]
