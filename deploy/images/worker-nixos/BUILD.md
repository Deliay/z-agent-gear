# NixOS 工作容器镜像（`nixos-container`）构建与自验

> 构建期使用官方公网 `cache.nixos.org` 与 npm 官方源，可在 GitHub Actions 等公网环境构建。
> 运行期默认使用公开国内镜像源（npm/pnpm `https://registry.npmmirror.com/`，Nix 缓存清华 TUNA + `cache.nixos.org` 兜底），并支持通过构建参数、运行时环境变量与工作负载参数覆盖为自定义/内网镜像。
> 系统层（`/nix/store` + `/usr/local`，位于 `/home/worker` 之外）预装 **Docker**（含 `dockerd` / `buildx` / `containerd` / Sysbox 依赖）、**Node.js 24** 与 **pnpm 12.16.1**，挂载云存储 PVC 遮蔽 `/home/worker` 后依然立即可用。
> `agent-gear` 仍由 `entrypoint.sh` 在容器启动时与周期内自动安装和升级（不进镜像层）。

## 构建

```bash
cd deploy/images/worker-nixos
docker build -t worker-nixos:dev .
```

| Build Arg | 生效阶段 | 默认值 | 说明 |
|---|---|---|---|
| `NPM_REGISTRY` | 运行期 | `https://registry.npmmirror.com/` | 写入 `ENV`、`/etc/npmrc`，入口写入 worker `~/.npmrc` 并透传 `npm_config_registry` / `pnpm_config_registry`；可覆盖为自定义/内网源 |
| `PNPM_VERSION` | 构建期 | `12.16.1` | 系统级预装 pnpm 版本 |
| `NIX_SUBSTITUTERS` | 运行期 | `https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org` | 构建完成后写入 `/etc/nix/nix.conf`；可覆盖 |
| `NIX_TRUSTED_PUBLIC_KEYS` | 运行期 | `cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=` | 写入 `/etc/nix/nix.conf` |
| `NIXPKGS_URL` | 构建期 | `https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz` | 默认使用已提交的 `flake.lock`（`--no-update-lock-file`）；覆盖时以 `--override-input nixpkgs "$NIXPKGS_URL" --no-write-lock-file` 解析并生成对应本地 registry 与 GC Root |

## 构建期固定与保护

- `flake.lock` 锁定 `nixos-25.05`，保证重复构建可复现；默认构建不静默改写锁文件。
- 构建期解析本地 nixpkgs store 路径并写入 `/etc/nix/registry.json`（`version=2`，indirect `nixpkgs` → 本地 path）。
- 在 `nix-collect-garbage -d` 之前建立持久化 GC Root：`/nix/var/nix/gcroots/zag/nixpkgs` 与 `/nix/var/nix/gcroots/zag/nix-ld-libs`。
- `/etc/nix/nix.conf` 运行期配置 `flake-registry = /etc/nix/registry.json`，不访问远端全局 Flake Registry。
- `nix-ld` 使用 `buildEnv` + `pkgs.lib.getLib` 生成真实合并库目录并物化 `ld.so`，复制到 `/run/current-system/sw/share/nix-ld/lib`；保留 `/lib64/ld-linux-x86-64.so.2`（x86_64）/`/lib/ld-linux-aarch64.so.1`（aarch64）shim。

## 本地镜像验证（推荐）

`verify-image.sh` 由 `docker run` 通过 stdin 管道执行（不烘焙进镜像），先跑离线确定性门禁，再跑网络依赖的 Node.js 24→20→22→24 往返切换：

```bash
IMG=worker-nixos:dev
docker run --rm --tmpfs /home/worker:rw,exec,uid=1000,gid=1000 \
  --entrypoint bash "$IMG" -s < deploy/images/worker-nixos/verify-image.sh
```

覆盖内容：

- 基础工具链与用户：`worker` uid 1000、`sudo` root、Node.js 24、pnpm 12.16.1、`docker`/`dockerd`/`buildx`/`git`/`gh`、`agent-gear` 未预装；
- 静态配置：公开默认镜像源、`/etc/nix/registry.json`、GC Root、`nix-ld` 合并库（`ld.so`/`libssl`/`libcrypto`/`libcurl`/`libz`/`libstdc++`）、shim、三端 PATH 一致；
- 空 `/home/worker`：入口幂等写入 `~/.npmrc` 并透传 `npm_config_registry` / `pnpm_config_registry`；旧配置重写；自定义 `NPM_REGISTRY` 覆盖；
- 受控 Nix：`sudo -H nix eval --offline --raw nixpkgs#lib.version` 命中本地来源且不在 `/home/worker` 生成 root 属主文件；
- GC Root：`nix-collect-garbage -d` 后本地来源与合并库仍存在可读；
- Node.js 往返切换：受控 `sudo -H` 清理/安装 20/22/24、回落系统 24、无关 profile 包保留、`node -v` 与 `command -v` 硬校验；
- 非登录终端：清空 `NIX_LD*` 后运行离线编译的外部 ELF（`NIX_DONT_SET_RPATH=1` + `--dynamic-linker` + 合并库 `libz`），并校验 PATH 优先级。

## 入口单元测试

```bash
bash deploy/images/worker-nixos/entrypoint.test.sh
```

入口测试通过 `ZAG_WORKER_HOME=$TEST_DIR/home` 隔离 `.npmrc` 写入，不触碰宿主 `/home/worker`；包含默认源、覆盖源、旧配置重写、三端 PATH 顺序、JSON 日志与 `verify-image.sh`/Dockerfile/flake 静态契约断言。

## 手动快速检查

```bash
IMG=worker-nixos:dev
docker run --rm --tmpfs /home/worker:rw,exec,uid=1000,gid=1000 --entrypoint bash "$IMG" -lc '
  set -euo pipefail
  id worker
  su - worker -c "sudo id" | grep -q "uid=0(root)"
  nix --version
  docker --version
  node -v
  pnpm -v | grep -qx "12.16.1"
  git --version
  gh --version
  if command -v agent-gear >/dev/null 2>&1; then echo "agent-gear unexpectedly preinstalled"; exit 1; fi
  grep -Fq "https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store" /etc/nix/nix.conf
  grep -Fq "flake-registry = /etc/nix/registry.json" /etc/nix/nix.conf
  echo "NixOS worker image static check passed"
'
```
