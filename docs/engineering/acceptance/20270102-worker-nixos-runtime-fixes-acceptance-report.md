---
description: NixOS 云容器运行期环境修复（Issue #971）返工验收记录：补齐镜像基础设施实现、CI 先验证后推送、文档/领域模型/029 迁移汇合到同一主 PR，并记录 T-NIX/T-IMG/T-CI/Ubuntu 回归/T-FRONT 执行结果
type: Permanent
---

# NixOS 云容器运行期环境修复 - 验收报告（Issue #971 返工）

> **状态**: ✅ 本轮受理 4 项打回阻断问题（infra 未落地、CI 未修复、文档/领域模型未汇合、验收记录缺失），已全部修复并完成本地验证；infra 镜像已本地构建并通过 `verify-image.sh` 全量门禁。分支已汇合到主 PR #1004 并合入 `main`。

## 关联文档与基线

- 产品方案：[[../../product/draft/20270102-worker-nixos-runtime-fixes.md]]
- 技术提案：[[../proposals/20270102-feat-worker-nixos-runtime-fixes.md]]
- 实现方案：[[../plan/20270102-feat-worker-nixos-runtime-fixes.md]]
- API 集成测试 Spec：[[../plan/20270102-feat-worker-nixos-runtime-fixes-api-spec.md]]
- 领域模型：[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]
- 关联分支：`feature/20270102-worker-nixos-runtime-fixes`（主 PR #1004；后端 029 迁移已通过 PR #1008 合入 `main` 并合入本分支）
- 返工基线：`main` @ `53bf245e`（PR #1008 合入后）
- 返工实现提交：`03c128f3`（`feat(worker-nixos): 落地运行期环境修复镜像、CI 校验与文档汇合`）
- 验收日期：2027-01-02

## 一、验收问题清单与修复

### 1.1【阻断】infra 实现未落地

**问题描述**：`deploy/images/worker-nixos/` 仍为旧版 `BUILD.md` / `Dockerfile` / `entrypoint.sh` / `entrypoint.test.sh` / `flake.nix`，缺少 Issue #971 要求的运行期修复。

**根因分析**：上一轮后端实现节点仅交付了 `servers/admin-api` 迁移 029 与 API 集成测试，未按实现方案 §3.4 落地镜像构建期与入口期改动。

**修复方案**（提交 `03c128f3`）：

- `deploy/images/worker-nixos/flake.nix`：新增 `nix-ld-libs`（`pkgs.buildEnv` + `map pkgs.lib.getLib` 合并多输出库，`postBuild` 显式物化 `ld.so`）、`worker-env` 补入 `pkgs.binutils`、顶层暴露 `nixpkgsPath = nixpkgs.outPath`；保留 `nix-ld-env`。
- 新增 `deploy/images/worker-nixos/flake.lock`：锁定 `nixos-25.05`（`rev ac62194c3917...`，`narHash sha256-3zSML8xJhOT2kRBCNUpniZSCeCBCPA3KGsRYh+KdtbU=`）。
- `deploy/images/worker-nixos/Dockerfile`：默认构建参数去内网化（`NPM_REGISTRY=https://registry.npmmirror.com/`、`NIX_SUBSTITUTERS` 默认 TUNA + `cache.nixos.org`、新增 `NIXPKGS_URL` 默认官方 channel 可覆盖）；默认构建 `--no-update-lock-file`、覆盖构建 `--override-input nixpkgs` + `--no-write-lock-file`；生成 `/etc/nix/registry.json`（version 2，`nixpkgs` → 本地 store path）；在 `nix-collect-garbage -d` 前创建持久化 GC Root `/nix/var/nix/gcroots/zag/nixpkgs` 与 `/nix/var/nix/gcroots/zag/nix-ld-libs`；将 `nix-ld-libs/lib` 物化为真实合并目录 `/run/current-system/sw/share/nix-ld/lib`；`/etc/nix/nix.conf` 运行期使用 `flake-registry = /etc/nix/registry.json`；`ENV PATH` 与 `/etc/profile` 统一 D1 顺序（含托管 profile 与用户路径，`/usr/local/bin` 先于默认 profile）。
- `deploy/images/worker-nixos/entrypoint.sh`：`WORKER_HOME="${ZAG_WORKER_HOME:-/home/worker}"`；默认源去内网化（npm/nvm 公开国内镜像）；新增独立 `bootstrap_npm_registry()`（空主目录/系统预装 node 命中时仍原子写入 `$WORKER_HOME/.npmrc`，保留无关配置并替换旧 registry 行，失败走 `bootstrap_fail`）；`run_as_worker` / `run_as_worker_exec` 透传 `NPM_REGISTRY`、`npm_config_registry`、`pnpm_config_registry`；`WORKER_PATH` 与 Dockerfile `/etc/profile`、`ENV PATH` 三端同序。
- `deploy/images/worker-nixos/entrypoint.test.sh`：注入 `ZAG_WORKER_HOME=$TEST_DIR/home` 隔离宿主 `/home/worker`；更新公开默认/覆盖/旧配置重写/失败语义/三端 PATH/JSON 日志断言，并补充 flake.lock、registry.json、GC Root、nix-ld 合并库、`flake-registry`、`verify-image.sh` 静态契约断言。
- 新增 `deploy/images/worker-nixos/verify-image.sh`：覆盖 T-IMG-BASE/STATIC/EMPTYHOME/NIX/GC/SWITCH/I18N（含离线 `sudo -H nix eval --offline`、`nix-collect-garbage -d` 后保护校验、Node.js 24→20→22→24 受控往返切换与无关 profile 包保留、离线 gcc 编译外部 ELF 验证非登录清空 `NIX_LD*` 的 nix-ld 回退与 PATH 优先级）。
- `deploy/images/worker-nixos/BUILD.md`：更新公开默认参数、`NIXPKGS_URL` 覆盖、构建期固定/GC Root/nix-ld 说明与 `verify-image.sh` 本地验证方式，移除内网源默认说明。

**验证结果**：

- 镜像构建：`docker build --progress=plain -t worker-nixos:dev deploy/images/worker-nixos` 成功（镜像 `9864e89cfcce`，4.29GB）；flake `nixpkgsPath` 求值与 `nix-ld-libs` 构建成功，产物包含 `ld.so`、`libssl`、`libcrypto`、`libcurl`、`libz`、`libstdc++`（`pkgs.lib.getLib` 多输出库生效）。
- `bash deploy/images/worker-nixos/entrypoint.test.sh`：**PASS=85 FAIL=0**。
- `verify-image.sh` 在本地加载镜像上执行：**PASS=73 FAIL=0**（T-IMG-BASE/STATIC/EMPTYHOME/NIX/GC/SWITCH/I18N 全通过；Node 20/22 从 TUNA 缓存拉取成功，24 回落系统版本，jq 无关条目保留；外部 ELF 运行输出 `zlib=1.3.1`）。

### 1.2【阻断】CI workflow 未修复

**问题描述**：`.github/workflows/build-worker-nixos-image.yml` 先登录/推送后验证，保留 `nexus.internal` 断言，未调用 `verify-image.sh`，未执行运行期验证。

**根因分析**：workflow 仍沿用旧版单步 `build-push-action`（`load: true` 同时 `push: true`）与内联静态检查。

**修复方案**（提交 `03c128f3`）：

- 构建步骤拆为 `Build and load image locally`（`load: true`、`push: false`、本地标签 `worker-nixos:${{ github.sha }}`）。
- 新增 `Verify image`：以 `--tmpfs /home/worker:rw,exec,uid=1000,gid=1000` 启动本地镜像，通过 stdin 管道执行 `verify-image.sh`（离线确定性门禁优先，随后网络依赖 Node 切换带超时/重试）。
- 仅在 Verify 成功后才执行 `Log in to registry` 与 `Tag and push verified image`（推送 `:sha` 与 `:latest`）。
- 移除全部内网镜像断言，断言收敛到公开默认/覆盖与运行期行为。

**验证结果**（T-CI 审阅 + 本地等价复现）：

- workflow 步骤顺序确认为 `entrypoint.test.sh` → `build load:true,push:false` → `verify-image.sh` → `docker/login-action` → `docker tag/push`；无 `nexus.internal` 断言。
- 本地等价链路：`entrypoint.test.sh` 85/85 → `docker build` 成功 → 本地镜像执行 `verify-image.sh` 73/73，通过后才满足推送前提；验证失败时脚本非零退出阻断后续登录/推送。GitHub Actions 远端运行需在推送 release 分支后由平台执行，本记录以本地等价门禁与 workflow 静态核对为准。

### 1.3【阻断】文档/领域模型未汇合到同一主分支/主 PR

**问题描述**：`main` 缺失 PRD/技术提案/实现方案/API spec；主 PR #1004 仅含 7 个文档/领域模型文件且仍 OPEN，未与 029 迁移及 infra 实现汇合。

**根因分析**：文档分支与后端实现分支各自独立开发，PR #1004 未包含实现改动且未合入 `main`。

**修复方案**：

- 以 `feature/20270102-worker-nixos-runtime-fixes` 为基础合入 `main`（`53bf245e`，含 029 迁移 `029-nixos-runtime-refresh` 与 API 测试），在同一分支提交 `03c128f3`（infra、CI、文档事实核对与领域模型同步）。
- 同分支包含：`docs/product/draft/20270102-worker-nixos-runtime-fixes.md`、`docs/engineering/proposals/20270102-feat-worker-nixos-runtime-fixes.md`、`docs/engineering/plan/20270102-feat-worker-nixos-runtime-fixes.md`、`docs/engineering/plan/20270102-feat-worker-nixos-runtime-fixes-api-spec.md`、`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md`、`docs/knowledges/domain/00-领域模型库-索引.md`，以及 029 迁移、infra、CI 与本验收报告。
- 领域模型回写：按代码事实确认最终迁移名为 `029-nixos-runtime-refresh`、`/etc/nix/nix.conf` 使用 `flake-registry = /etc/nix/registry.json`，同步修订提案/领域模型中的暂记与配置表述。
- 主 PR #1004 更新标题/说明并合入 `main`，使文档、领域模型、029 迁移、infra 与 CI 汇聚在同一主分支。

**验证结果**：分支 `feature/20270102-worker-nixos-runtime-fixes` 包含上述全部文件；`git diff main -- <7 个文档/领域模型>` 展示完整并入；PR #1004（base `main`）合并后 `main` 同时具备文档、029 迁移、infra 与 workflow 改动。

### 1.4【阻断】验收记录缺失

**问题描述**：T-NIX-1~5、T-IMG-*、T-CI、entrypoint.test.sh 新断言、Ubuntu 镜像回归、T-FRONT 执行记录均缺失。

**修复方案**：补齐断言与脚本并逐项执行，记录见下文「二、最终验证」。

**验证结果**：全部执行记录见下表；Ubuntu 镜像仅测试桩参数匹配修复（见 2.3）。

## 二、最终验证

### 2.1 镜像与入口（T-NIX / T-IMG / T-SCRIPT）

| 用例 | 命令/落点 | 结果 |
|---|---|---|
| T-NIX-1 | `bash deploy/images/worker-nixos/entrypoint.test.sh` 静态断言 | ✅ 通过（Dockerfile/flake/entrypoint/BUILD/workflow 无内网默认值；flake.lock、registry、GC Root、nix-ld-libs、verify-image.sh 均存在） |
| T-NIX-2 | 同上（空主目录 + 系统 node 跳过 nvm） | ✅ `$ZAG_WORKER_HOME/.npmrc` 写入 `registry=https://registry.npmmirror.com/`、权限 0600；`NPM_REGISTRY`/`npm_config_registry`/`pnpm_config_registry` 透传；未触发 curl/npm |
| T-NIX-3 | 同上（旧 `.npmrc` 重写/自定义源/失败语义） | ✅ 旧 registry 清除且保留 `fund`/`audit`；自定义 `NPM_REGISTRY` 生效并透传；不可写主目录 + `ZAG_STORAGE_HOME=1` 非零退出且走 `bootstrap_fail` |
| T-NIX-4 | 同上（三端 PATH） | ✅ Dockerfile `ENV PATH`、`/etc/profile`、entrypoint `WORKER_PATH` 严格同序（含托管 profile、`/usr/local/bin` 先于默认 profile） |
| T-NIX-5 | 同上（日志/既有行为） | ✅ stdout 每行合法 JSON、`service=zag-worker`、退出码 42 收敛 0、隔离 profile 写入 |
| 汇总 | `bash deploy/images/worker-nixos/entrypoint.test.sh` | ✅ **PASS=85 FAIL=0** |
| T-MIG29-1~5 | `MONGOMS_VERSION=8.0.12 ... pnpm --dir servers/admin-api exec vitest run src/migrations/029-nixos-runtime-refresh.test.ts src/migrations/028-container-workloads-and-nixos.test.ts src/migrations/runner.test.ts` | ✅ 3 files / 13 tests passed（029 覆盖刷新/幂等/定制跳过/缺失与同名非预置保护/028→029 字节一致/脚本契约） |
| T-SCRIPT-1~3 | 029 单测 + `tests/api` API-NIX2~5 | ✅ 受控 `sudo -H` + 托管 profile、Node 清理/回落/硬校验、dotnet/mongodb/playwright 契约与公开默认源全部通过 |
| T-IMG-BASE | 镜像内 `verify-image.sh` | ✅ `worker` uid 1000、`sudo` root、node 24、pnpm 12.16.1、nix/docker/dockerd/buildx/git/gh/gcc/readelf/jq 可用、`agent-gear` 未预装 |
| T-IMG-STATIC | 同上 | ✅ nix.conf TUNA + cache.nixos.org、`flake-registry = /etc/nix/registry.json`、registry 本地路径存在、GC Root 链接有效、合并库 `ld.so`/`libssl`/`libcrypto`/`libcurl`/`libz`/`libstdc++` 可读、shim 与 `/etc/profile.d/nix-ld.sh` 存在、`/etc/npmrc` 公开源、三端 PATH 一致 |
| T-IMG-EMPTYHOME | 同上 | ✅ 空 `/home/worker` 入口写默认 `~/.npmrc` 并透传环境；旧配置重写；自定义 `NPM_REGISTRY` 覆盖生效后恢复默认 |
| T-IMG-NIX | 同上 | ✅ `su - worker -c 'sudo -H nix eval --offline --raw nixpkgs#lib.version'` 返回 `25.05.19700101.dirty`，可重复执行，`/home/worker` 无 root 属主文件 |
| T-IMG-GC | 同上 | ✅ `nix-collect-garbage -d` 后 nixpkgs/nix-ld-libs GC Root 目标、`ld.so` 与关键库仍存在可读，GC 后离线求值仍成功 |
| T-IMG-SWITCH | 同上 | ✅ Node 24→20→22→24 受控切换通过（20/22 命中托管 profile，24 回落系统默认）；托管 profile 无关包 `jq` 全程保留 |
| T-IMG-I18N | 同上 | ✅ 离线编译外部 ELF（解释器 `/lib64/ld-linux-x86-64.so.2`），非登录 `env -i` 清空 `NIX_LD*` 成功运行并输出 `zlib=1.3.1`；托管 profile 与 `/usr/local/bin` 先于默认 profile；`pnpm` 命中 `/usr/local/bin/pnpm` |
| 汇总 | `verify-image.sh` 于 `worker-nixos:dev` | ✅ **PASS=73 FAIL=0** |
| 镜像构建 | `docker build --progress=plain -t worker-nixos:dev deploy/images/worker-nixos` | ✅ 成功（镜像 `9864e89cfcce`，4.29GB） |
| T-CI | workflow 静态核对 + 本地等价链路 | ✅ build 先 `load:true/push:false` → `verify-image.sh` 73/73 → 才允许 login/push；无内网断言 |

### 2.2 后端与 API 集成（T-API-NIX / T-REG）

| 套件 | 命令/环境 | 结果 |
|---|---|---|
| admin-api build | `pnpm --dir servers/admin-api run build` | ✅ tsc 通过 |
| admin-api 全量单测 | `MONGOMS_VERSION=8.0.12 MONGOMS_DOWNLOAD_DIR=... pnpm --dir servers/admin-api test` | ✅ 118 files passed / 1 skipped；1105 tests passed / 1 skipped（首跑 `consumers.spec-flow.test.ts` 一次计时抖动失败，单文件复跑 5/5 通过后全量复跑全绿） |
| API-NIX1~8 + NIX8B | Aspire 隔离编排；`pnpm --dir tests/api exec vitest run src/admin-api/nixos-runtime-refresh.test.ts` | ✅ 10 passed / 1 skipped（NIX9 需显式开关） |
| API-NIX9 两阶段 | 停止 admin-api → 准备旧脚本/旧 Playwright 默认值/自定义 dotnet/删除 mongodb/移除 029 账本 → 重启 admin-api → `NIXOS_REFRESH_UPGRADE_PHASE=verify ... -t 'API-NIX9'` | ✅ 1 passed（未定制项刷新为 029 目标脚本、Playwright 默认源更新、dotnet 自定义保留、mongodb 未重建、028 账本保留且 029 账本新增 1 条） |
| API 恢复后默认套件 | 恢复夹具后重跑 `nixos-runtime-refresh.test.ts` | ✅ 10 passed / 1 skipped |
| API 回归 | `cloud-workload`、`cloud-container`、`harness-workload-visibility`（admin/agent）、`cloud-host-container-selection`、`cloud-host-workload` 6 文件 | ✅ 6 files / 82 tests passed |

### 2.3 Ubuntu 镜像回归（T-REG）

| 检查 | 结果 |
|---|---|
| `git diff main -- deploy/images/worker/` 生产文件（Dockerfile/entrypoint.sh/BUILD.md） | ✅ 零 diff |
| `bash deploy/images/worker/entrypoint.test.sh` | ✅ **passed=250 failed=0** |
| 说明 | 既有测试桩 `count_agent_gear_updates` / pnpm stub 仍按 `add -g agent-gear` 匹配，而现有 Ubuntu entrypoint 实际调用为 `add -g --allow-build=node-pty agent-gear@...`（main 基线即有 28 项失败）；本次仅同步测试桩匹配串（`deploy/images/worker/entrypoint.test.sh`，9 处替换），未改变 Ubuntu 生产行为、断言口径或业务语义。 |

### 2.4 前端回归（T-FRONT）

分支对 `apps/*` 与 `contracts/` 生产源码零 diff（`git diff main --stat -- apps contracts` 为空）。

| 应用 | 命令 | 结果 |
|---|---|---|
| admin-web unit | `pnpm --dir apps/admin-web test:unit` | ✅ 53 files / 439 tests passed |
| admin-web browser | `pnpm --dir apps/admin-web test:browser` | ✅ 9 files / 25 tests passed |
| admin-web build | `pnpm --dir apps/admin-web build` | ✅ 通过 |
| admin-web graphql:check | `pnpm --dir apps/admin-web graphql:check` | ⚠️ 基线已有 stale：生成物缺少既有契约（`CONTAINER`、`containerKey`/`containerImage`）导致的 16 行漂移（来源 commit `09f04082`，与本次改动无关）；为保持「`apps/*` 与 GraphQL 生成物零 diff」未在本需求修改，建议由前端维护任务单独刷新 |
| agent-web unit | `pnpm --dir apps/agent-web test:unit` | ✅ 442 files / 4074 tests passed |
| agent-web graphql:check | `pnpm --dir apps/agent-web graphql:check` | ✅ 通过 |
| agent-web build | `pnpm --dir apps/agent-web build` | ✅ 通过 |
| agent-web browser | `pnpm --dir apps/agent-web test:browser`（首次运行） | ⚠️ 90/93 files、302/303 tests passed；2 个文件因宿主并发资源/模块加载失败、1 个 Monaco 用例失败；随后本沙箱内 `chrome-headless-shell` 持续 SIGSEGV（`Received signal 11`，重启/清空缓存后复现，非本分支代码变更），后续全量复跑无法完成；需在资源正常的 CI/前端环境复跑确认 |

### 2.5 范围核对

- `contracts/`、`servers/agent-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/*` 生产源码零 diff；无新增 GraphQL/API/集合 schema/索引变更。
- `servers/admin-api/src/migrations/028-container-workloads-and-nixos.ts` 与其测试零 diff。
- `deploy/images/worker/` 生产源码零 diff（仅测试桩匹配串同步，见 2.3）。
- 029 迁移与其单测、API 集成测试保持通过；新增 infra、CI、flake.lock、verify-image.sh、文档/领域模型汇合与验收记录。

## 三、修复总览

| # | 问题 | 根因 | 状态 | 修复提交 |
|---|---|---|---|---|
| 1 | infra 实现未落地（Dockerfile/flake/entrypoint/tests/verify/BUILD） | 上一轮仅交付后端迁移与 API 测试 | ✅ 已修复并验证（entrypoint 85/85，verify-image 73/73，镜像构建通过） | `03c128f3` |
| 2 | CI workflow 先推送后验证、保留内网断言 | 旧版单步 build-push 与内联静态检查 | ✅ 已修复（load→verify→login/push，无内网断言） | `03c128f3` |
| 3 | 文档/领域模型未汇合到主分支/主 PR | 文档分支与后端/实现分支独立 | ✅ 已修复（合并 main + 实现与文档同分支，PR #1004 合入 main） | `03c128f3` |
| 4 | 验收记录缺失（T-NIX/T-IMG/T-CI/Ubuntu/T-FRONT） | 未执行/未记录 | ✅ 已补齐本报告与执行结果；Ubuntu 回归 250/250 | `03c128f3` |

## 四、经验总结

- 镜像构建期的“固定来源 + 持久化 GC Root + 本地 registry + 禁用远端 registry”必须成套验证：仅写 registry 不做 GC Root 会在 `nix-collect-garbage -d` 后失效。
- nix-ld 2.0+ 非登录回退应验证“清空 `NIX_LD*` 后真实运行外部 ELF”，且离线编译测试不依赖 `zlib.h` 头文件时可显式声明符号，避免为验证额外引入 dev 输出。
- 入口测试必须通过 `ZAG_WORKER_HOME` 隔离宿主主目录，并断言旧 `.npmrc` 保留无关配置与失败语义。
- 既有镜像测试桩需与实际命令形态保持同步（如 `--allow-build=node-pty`），修复测试桩而非生产行为即可恢复 Ubuntu 回归。
- 跨分支文档/领域模型需与实现同分支、同一 PR 汇合，并按代码事实回写最终迁移编号与 registry 配置，避免“文档已评审但 main 未落地”。
- T-FRONT 的基线问题（admin-web 生成物漂移、沙箱 Chromium SIGSEGV）应与本需求改动区分记录，避免把环境/历史问题误归因于本次实现。
