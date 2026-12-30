# NixOS 工作容器镜像（`nixos-container`）构建与自验

> 构建期使用官方公网 `cache.nixos.org` 与 npm 官方源，可在 GitHub Actions 等公网环境构建。
> 系统层（`/nix/store` + `/usr/local`，位于 `/home/worker` 之外）预装 **Docker**（含 `dockerd` / `buildx` / `containerd` / Sysbox 依赖）、**Node.js 24** 与 **pnpm 12.16.1**，挂载云存储 PVC 遮蔽 `/home/worker` 后依然立即可用。
> `agent-gear` 仍由 `entrypoint.sh` 在容器启动时与周期内自动安装和升级（不进镜像层）。

## 构建

```bash
cd deploy/images/worker-nixos
docker build -t core.harbor.internal.fffdan.com/zero-tools/worker-nixos:dev .
```

| Build Arg | 生效阶段 | 默认值 | 说明 |
|---|---|---|---|
| `NPM_REGISTRY` | 运行期 | `https://nexus.internal.fffdan.com/repository/npm-proxy/` | 写入 `ENV` 与 `/etc/npmrc` |
| `PNPM_VERSION` | 构建期 | `12.16.1` | 系统级预装 pnpm 版本 |
| `NIX_SUBSTITUTERS` | 运行期 | `https://nexus.internal.fffdan.com/repository/nixos/ https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org` | 构建完成后写入 `/etc/nix/nix.conf` |
| `NIX_TRUSTED_PUBLIC_KEYS` | 运行期 | `cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=` | 写入 `/etc/nix/nix.conf` |

## 静态与空主目录（模拟云存储 PVC）自验

```bash
IMG=core.harbor.internal.fffdan.com/zero-tools/worker-nixos:dev
docker run --rm --tmpfs /home/worker:rw,exec,uid=1000,gid=1000 --entrypoint bash "$IMG" -lc '
  set -euo pipefail
  id worker
  su - worker -c "sudo id" | grep -q "uid=0(root)"
  nix --version
  docker --version
  dockerd --version
  docker buildx version
  [ -x /usr/bin/docker ] && [ -x /usr/bin/dockerd ]
  node -v
  pnpm -v | grep -qx "12.16.1"
  git --version
  gh --version
  if command -v agent-gear >/dev/null 2>&1; then
    echo "agent-gear unexpectedly preinstalled"; exit 1
  fi
  echo "NixOS worker image verification passed"
'
```

## 入口单元测试

```bash
bash deploy/images/worker-nixos/entrypoint.test.sh
```
