# NixOS 工作容器镜像（nixos-container）
#
# 构建期使用官方公网 cache.nixos.org 与 npm 官方源，可在 GitHub Actions 等公网环境构建；
# 运行期默认使用公开国内镜像源（npmmirror / TUNA + cache.nixos.org 兜底），并支持通过同名
# build-arg / 运行时环境变量覆盖为自定义或内网镜像。
# 与 Ubuntu 镜像不同，NixOS 镜像在系统层（/nix/store + /usr/local，位于 /home/worker 之外）
# 预装 Docker（含 dockerd/buildx/containerd/Sysbox 运行时依赖）、Node.js 24 与 pnpm 12.16.1，
# 即使云存储 PVC 挂载并遮蔽 /home/worker，预装工具链仍立即可用。
# agent-gear 仍由 entrypoint.sh 运行期安装与周期自升级（不进镜像层）。
#
# 运行期源（构建完成后写入镜像，均可通过同名 build-arg 覆盖）：
#   NIX_SUBSTITUTERS          Nix 二进制缓存镜像（默认清华 TUNA → 官方 cache.nixos.org）
#   NIX_TRUSTED_PUBLIC_KEYS   Nix 缓存公钥
#   NPM_REGISTRY              npm/pnpm registry（默认公开国内镜像 npmmirror）
#   PNPM_VERSION              固定预装 pnpm 版本（默认 12.16.1）
#   NIXPKGS_URL               构建期 nixpkgs channel 归档（默认官方 nixos-25.05）

FROM nixos/nix:2.28.3

ARG NPM_REGISTRY=https://registry.npmmirror.com/
ARG PNPM_VERSION=12.16.1
ARG NIX_SUBSTITUTERS="https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org"
ARG NIX_TRUSTED_PUBLIC_KEYS="cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
ARG NIXPKGS_URL=https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz

ENV NPM_REGISTRY=${NPM_REGISTRY} \
    PNPM_VERSION=${PNPM_VERSION} \
    PATH="/home/worker/.nvm/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:/nix/var/nix/profiles/zag-worker/bin:/home/worker/.nix-profile/bin:/home/worker/.local/state/nix/profile/bin:/home/worker/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# 1) 构建期启用 flakes，使用官方公网 cache.nixos.org（关闭 seccomp filter-syscalls 兼容容器构建）
RUN mkdir -p /etc/nix /etc/zag-nix /etc/profile.d /etc/pam.d /etc/sudoers.d /run/wrappers/bin /usr/local/bin /usr/bin /bin /usr/local/lib/docker/cli-plugins \
 && printf '%s\n' \
      'experimental-features = nix-command flakes' \
      'filter-syscalls = false' \
      'substituters = https://cache.nixos.org' \
      'trusted-public-keys = cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=' \
      > /etc/nix/nix.conf

COPY flake.nix /etc/zag-nix/flake.nix
COPY flake.lock /etc/zag-nix/flake.lock

# 2) 通过 Flake 安装系统级工具链（含 Docker、buildx、Node.js 24、nix-ld、sudo、git、gh 等），
#    构建 nix-ld 合并库目录，生成本地 registry 与持久化 GC Root，并在垃圾回收前建立保护。
#    默认来源使用 flake.lock（--no-update-lock-file 快速失败，不改写锁文件）；
#    NIXPKGS_URL 覆盖时使用 --override-input 解析且不写锁文件。
RUN set -eu; \
    if [ "$NIXPKGS_URL" = "https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz" ]; then \
      FLAKE_LOCK_ARGS="--no-update-lock-file"; \
    else \
      FLAKE_LOCK_ARGS="--override-input nixpkgs $NIXPKGS_URL --no-write-lock-file"; \
    fi; \
    nix profile install $FLAKE_LOCK_ARGS --priority 4 /etc/zag-nix#worker-env; \
    NIXPKGS_SRC="$(nix eval --raw $FLAKE_LOCK_ARGS /etc/zag-nix#nixpkgsPath)"; \
    NIX_LD_LIBS_PATH="$(nix build --no-link --print-out-paths $FLAKE_LOCK_ARGS /etc/zag-nix#nix-ld-libs)"; \
    NIX_LD_ENV_SRC="$(nix build --no-link --print-out-paths $FLAKE_LOCK_ARGS /etc/zag-nix#nix-ld-env)"; \
    cp "$NIX_LD_ENV_SRC" /etc/zag-nix/nix-ld.env; \
    mkdir -p /nix/var/nix/gcroots/zag /run/current-system/sw/share/nix-ld/lib; \
    ln -sfn "$NIXPKGS_SRC" /nix/var/nix/gcroots/zag/nixpkgs; \
    ln -sfn "$NIX_LD_LIBS_PATH" /nix/var/nix/gcroots/zag/nix-ld-libs; \
    printf '{"version":2,"flakes":[{"from":{"type":"indirect","id":"nixpkgs"},"to":{"type":"path","path":"%s"}}]}\n' \
      "$NIXPKGS_SRC" > /etc/nix/registry.json; \
    cp -aL "$NIX_LD_LIBS_PATH/lib/." /run/current-system/sw/share/nix-ld/lib/; \
    chmod -R a+rX /run/current-system/sw/share/nix-ld/lib; \
    nix-collect-garbage -d; \
    test -e "$NIXPKGS_SRC"; \
    test -e "$NIX_LD_LIBS_PATH"; \
    test -r /run/current-system/sw/share/nix-ld/lib/ld.so

# 3) 配置 nix-ld 动态链接兼容层（支持外部预编译 Linux 二进制：Harness CLI / Aspire / node-pty / pnpm 等）
#    合并库目录 /run/current-system/sw/share/nix-ld/lib 已在上一步物化为真实目录并纳入 GC Root；
#    保留 /etc/profile.d/nix-ld.sh 与按架构的 shim 入口。
RUN set -eu; \
    . /etc/zag-nix/nix-ld.env; \
    ARCH="$(uname -m)"; \
    if [ "$ARCH" = "x86_64" ]; then \
      mkdir -p /lib64; \
      ln -sfn "$NIX_LD_SHIM" /lib64/ld-linux-x86-64.so.2; \
    elif [ "$ARCH" = "aarch64" ]; then \
      mkdir -p /lib; \
      ln -sfn "$NIX_LD_SHIM" /lib/ld-linux-aarch64.so.1; \
    fi; \
    printf 'export NIX_LD="%s"\nexport NIX_LD_LIBRARY_PATH="%s"\n' \
      "$NIX_LD" "$NIX_LD_LIBRARY_PATH" > /etc/profile.d/nix-ld.sh; \
    chmod 0644 /etc/profile.d/nix-ld.sh

# 4) FHS 路径兼容软链 + Docker 兼容软链（/usr/bin/env 需早于 pnpm 等 #!/usr/bin/env 脚本执行）
RUN ln -sfn /nix/var/nix/profiles/default/bin/bash /bin/bash \
 && ln -sfn /nix/var/nix/profiles/default/bin/bash /bin/sh \
 && ln -sfn /nix/var/nix/profiles/default/bin/env /usr/bin/env \
 && ln -sfn /nix/var/nix/profiles/default/bin/docker /usr/bin/docker \
 && ln -sfn /nix/var/nix/profiles/default/bin/dockerd /usr/bin/dockerd \
 && ln -sfn /nix/var/nix/profiles/default/libexec/docker/cli-plugins/docker-buildx /usr/local/lib/docker/cli-plugins/docker-buildx

# 5) 系统级预装固定版本 pnpm（安装到 /usr/local，位于 /home/worker 之外，不受 PVC 遮蔽）
#    构建期仅使用 npm 官方源下载 pnpm，不进入运行期默认配置。
RUN . /etc/profile.d/nix-ld.sh \
 && npm install -g --prefix /usr/local "pnpm@${PNPM_VERSION}" --no-fund --no-audit --registry=https://registry.npmjs.org/ \
 && npm cache clean --force \
 && /usr/local/bin/pnpm --version

# 6) 用户、组、setuid sudo 与登录 shell 配置
# nixos/nix 基础镜像中 /etc/passwd、/etc/group 等可能为指向 /nix/store 的只读软链，
# shadow 工具（groupadd/useradd）以 O_NOFOLLOW 打开会报 ELOOP，需先物化为可写普通文件。
RUN set -eu; \
    for f in /etc/passwd /etc/group /etc/shadow /etc/gshadow; do \
      if [ -L "$f" ]; then \
        cat "$f" > "${f}.tmp"; \
        rm -f "$f"; \
        mv -f "${f}.tmp" "$f"; \
      fi; \
    done; \
    rm -f /etc/nsswitch.conf; \
    printf 'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n' > /etc/nsswitch.conf; \
    if [ ! -f /etc/passwd ] || ! grep -q '^root:' /etc/passwd; then \
      printf 'root:x:0:0:root:/root:/bin/bash\n' >> /etc/passwd; \
    fi; \
    if [ ! -f /etc/group ] || ! grep -q '^root:' /etc/group; then \
      printf 'root:x:0:\n' >> /etc/group; \
    fi; \
    if [ ! -f /etc/shadow ]; then \
      printf 'root:!:19000:0:99999:7:::\n' > /etc/shadow; \
    fi; \
    chmod 0644 /etc/passwd /etc/group; \
    chmod 0600 /etc/shadow; \
    if [ -f /etc/gshadow ]; then chmod 0600 /etc/gshadow; fi; \
    groupadd -f docker; \
    groupadd -f -g 1000 worker; \
    if ! id worker >/dev/null 2>&1; then \
      useradd -m -s /bin/bash -u 1000 -g worker -G docker worker; \
    else \
      usermod -aG docker worker; \
    fi; \
    cp -L /nix/var/nix/profiles/default/bin/sudo /run/wrappers/bin/sudo; \
    chown root:root /run/wrappers/bin/sudo; \
    chmod 4755 /run/wrappers/bin/sudo; \
    rm -f /etc/pam.d/sudo /etc/pam.d/su /etc/pam.d/su-l; \
    printf '%s\n' \
      'auth       sufficient pam_permit.so' \
      'account    sufficient pam_permit.so' \
      'session    sufficient pam_permit.so' \
      > /etc/pam.d/sudo; \
    cp /etc/pam.d/sudo /etc/pam.d/su; \
    cp /etc/pam.d/sudo /etc/pam.d/su-l; \
    rm -f /etc/sudoers /etc/sudoers.d/90-worker /etc/profile; \
    printf '%s\n' \
      'Defaults env_keep += "PATH NIX_LD NIX_LD_LIBRARY_PATH NPM_REGISTRY SSL_CERT_FILE NIX_SSL_CERT_FILE"' \
      'root ALL=(ALL:ALL) ALL' \
      '@includedir /etc/sudoers.d' \
      > /etc/sudoers; \
    chmod 0440 /etc/sudoers; \
    printf 'worker ALL=(ALL:ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/90-worker; \
    chmod 0440 /etc/sudoers.d/90-worker; \
    printf '%s\n' \
      'export PATH="/home/worker/.nvm/current/bin:/home/worker/.local/share/pnpm/bin:/home/worker/.local/share/pnpm:/nix/var/nix/profiles/zag-worker/bin:/home/worker/.nix-profile/bin:/home/worker/.local/state/nix/profile/bin:/home/worker/.local/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/nix/var/nix/profiles/default/bin:/usr/sbin:/usr/bin:/sbin:/bin"' \
      'if [ -d /etc/profile.d ]; then' \
      '  for f in /etc/profile.d/*.sh; do' \
      '    [ -r "$f" ] && . "$f"' \
      '  done' \
      'fi' \
      > /etc/profile; \
    id worker; \
    su - worker -c 'sudo id' | grep -q 'uid=0(root)'

# 7) 入口脚本
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# 8) 构建完成后切换为运行期公开国内镜像源（npm / Nix），禁用远端全局 Flake Registry（仅本地 registry）
RUN printf 'registry=%s\n' "$NPM_REGISTRY" > /etc/npmrc \
 && printf '%s\n' \
      'experimental-features = nix-command flakes' \
      'filter-syscalls = false' \
      "substituters = ${NIX_SUBSTITUTERS}" \
      "trusted-public-keys = ${NIX_TRUSTED_PUBLIC_KEYS}" \
      'fallback = true' \
      'connect-timeout = 5' \
      'flake-registry = /etc/nix/registry.json' \
      > /etc/nix/nix.conf

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
