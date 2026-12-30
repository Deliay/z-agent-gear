# NixOS 工作容器镜像（nixos-container）
#
# 构建期使用官方公网 cache.nixos.org 与 npm 官方源，可在 GitHub Actions 等公网环境构建。
# 与 Ubuntu 镜像不同，NixOS 镜像在系统层（/nix/store + /usr/local，位于 /home/worker 之外）
# 预装 Docker（含 dockerd/buildx/containerd/Sysbox 运行时依赖）、Node.js 24 与 pnpm 12.16.1，
# 即使云存储 PVC 挂载并遮蔽 /home/worker，预装工具链仍立即可用。
# agent-gear 仍由 entrypoint.sh 运行期安装与周期自升级（不进镜像层）。
#
# 运行期源（构建完成后写入镜像，均可通过同名 build-arg 覆盖）：
#   NIX_SUBSTITUTERS          Nix 二进制缓存镜像（默认内网 Nexus → 清华 TUNA → 官方 cache.nixos.org）
#   NIX_TRUSTED_PUBLIC_KEYS   Nix 缓存公钥
#   NPM_REGISTRY              npm/pnpm registry（默认内网 Nexus npm-proxy）
#   PNPM_VERSION              固定预装 pnpm 版本（默认 12.16.1）

FROM nixos/nix:2.28.3

ARG NPM_REGISTRY=https://nexus.internal.fffdan.com/repository/npm-proxy/
ARG PNPM_VERSION=12.16.1
ARG NIX_SUBSTITUTERS="https://nexus.internal.fffdan.com/repository/nixos/ https://mirrors.tuna.tsinghua.edu.cn/nix-channels/store https://cache.nixos.org"
ARG NIX_TRUSTED_PUBLIC_KEYS="cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="

ENV NPM_REGISTRY=${NPM_REGISTRY} \
    PNPM_VERSION=${PNPM_VERSION} \
    PATH="/run/wrappers/bin:/nix/var/nix/profiles/default/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# 1) 构建期启用 flakes，使用官方公网 cache.nixos.org（关闭 seccomp filter-syscalls 兼容容器构建）
RUN mkdir -p /etc/nix /etc/zag-nix /etc/profile.d /etc/pam.d /etc/sudoers.d /run/wrappers/bin /usr/local/bin /usr/bin /bin /usr/local/lib/docker/cli-plugins \
 && printf '%s\n' \
      'experimental-features = nix-command flakes' \
      'filter-syscalls = false' \
      'substituters = https://cache.nixos.org' \
      'trusted-public-keys = cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=' \
      > /etc/nix/nix.conf

COPY flake.nix /etc/zag-nix/flake.nix

# 2) 通过 Flake 安装系统级工具链（含 Docker、buildx、Node.js 24、nix-ld、sudo、git、gh 等）
# 基础镜像 nixos/nix 默认 profile 中预装包优先级为 5，指定 --priority 4 让 worker-env 覆盖同名包（如 git/coreutils 等）
RUN nix profile install --no-write-lock-file --priority 4 /etc/zag-nix#worker-env \
 && nix build --no-write-lock-file -o /etc/zag-nix/nix-ld.env /etc/zag-nix#nix-ld-env \
 && nix-collect-garbage -d

# 3) 配置 nix-ld 动态链接兼容层（支持外部预编译 Linux 二进制：Harness CLI / Aspire / node-pty / pnpm 等）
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
RUN . /etc/profile.d/nix-ld.sh \
 && npm install -g --prefix /usr/local "pnpm@${PNPM_VERSION}" --no-fund --no-audit --registry=https://registry.npmjs.org/ \
 && npm cache clean --force \
 && /usr/local/bin/pnpm --version

# 6) 用户、组、setuid sudo 与登录 shell 配置
# 注意：nixos/nix 基础镜像中 /etc/passwd、/etc/group 等是指向 /nix/store 的符号链接，
# shadow 的 groupadd/useradd 使用 O_NOFOLLOW 打开会报 ELOOP（Too many levels of symbolic links），
# 因此必须先将相关 /etc 文件实体化为可写普通文件，并以 set -eu 严格校验 worker 与 sudo 就绪。
RUN set -eu; \
    for f in /etc/passwd /etc/group /etc/shadow /etc/gshadow /etc/nsswitch.conf /etc/profile; do \
      if [ -L "$f" ]; then \
        if [ -e "$f" ]; then \
          cp -L "$f" "${f}.tmp" && mv -f "${f}.tmp" "$f"; \
        else \
          rm -f "$f"; \
        fi; \
      fi; \
    done; \
    chmod 0644 /etc/passwd /etc/group 2>/dev/null || true; \
    [ -f /etc/shadow ] && chmod 0600 /etc/shadow || true; \
    printf 'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n' > /etc/nsswitch.conf; \
    if ! grep -q '^root:' /etc/passwd 2>/dev/null; then \
      printf 'root:x:0:0:root:/root:/bin/bash\n' >> /etc/passwd; \
    fi; \
    if ! grep -q '^root:' /etc/group 2>/dev/null; then \
      printf 'root:x:0:\n' >> /etc/group; \
    fi; \
    if [ ! -f /etc/shadow ]; then \
      printf 'root:!:19000:0:99999:7:::\n' > /etc/shadow; \
      chmod 0600 /etc/shadow; \
    fi; \
    groupadd -f docker; \
    groupadd -f -g 1000 worker; \
    if ! id worker >/dev/null 2>&1; then \
      useradd -m -s /bin/bash -u 1000 -g worker -G docker worker; \
    fi; \
    usermod -aG docker worker; \
    cp -L /nix/var/nix/profiles/default/bin/sudo /run/wrappers/bin/sudo; \
    chown root:root /run/wrappers/bin/sudo; \
    chmod 4755 /run/wrappers/bin/sudo; \
    printf '%s\n' \
      'auth       sufficient pam_permit.so' \
      'account    sufficient pam_permit.so' \
      'session    sufficient pam_permit.so' \
      > /etc/pam.d/sudo; \
    cp /etc/pam.d/sudo /etc/pam.d/su; \
    cp /etc/pam.d/sudo /etc/pam.d/su-l; \
    printf '%s\n' \
      'Defaults env_keep += "PATH NIX_LD NIX_LD_LIBRARY_PATH NPM_REGISTRY SSL_CERT_FILE NIX_SSL_CERT_FILE"' \
      'root ALL=(ALL:ALL) ALL' \
      '@includedir /etc/sudoers.d' \
      > /etc/sudoers; \
    chmod 0440 /etc/sudoers; \
    printf 'worker ALL=(ALL:ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/90-worker; \
    chmod 0440 /etc/sudoers.d/90-worker; \
    printf '%s\n' \
      'export PATH="/run/wrappers/bin:/nix/var/nix/profiles/default/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"' \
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

# 8) 构建完成后切换为运行期内网优先镜像源（npm / Nix）
RUN printf 'registry=%s\n' "$NPM_REGISTRY" > /etc/npmrc \
 && printf '%s\n' \
      'experimental-features = nix-command flakes' \
      'filter-syscalls = false' \
      "substituters = ${NIX_SUBSTITUTERS}" \
      "trusted-public-keys = ${NIX_TRUSTED_PUBLIC_KEYS}" \
      'fallback = true' \
      'connect-timeout = 5' \
      > /etc/nix/nix.conf

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
