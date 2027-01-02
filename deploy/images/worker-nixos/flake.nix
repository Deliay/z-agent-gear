{
  description = "ZeroAsh Agent Gear NixOS Worker Base Image Environment";

  inputs = {
    # 默认使用 NixOS 官方 channels tarball（可在构建期通过 NIXPKGS_URL 覆盖为公开国内镜像/自定义源）
    nixpkgs.url = "https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f system);
    in
    {
      # 供构建期 `nix eval --raw /etc/zag-nix#nixpkgsPath` 取得本地 store 来源路径，
      # 用于生成 /etc/nix/registry.json 与持久化 GC Root。
      nixpkgsPath = nixpkgs.outPath;

      packages = forAllSystems (system:
        let
          pkgs = import nixpkgs {
            inherit system;
            config.allowUnfree = true;
          };
          nixLdLibs = pkgs.lib.makeLibraryPath [
            pkgs.stdenv.cc.cc.lib
            pkgs.glibc
            pkgs.zlib
            pkgs.openssl
            pkgs.curl
            pkgs.libgcc
            pkgs.icu
          ];
        in
        {
          worker-env = pkgs.buildEnv {
            name = "zag-worker-nixos-env";
            paths = [
              # Shell & core utilities
              pkgs.bashInteractive
              pkgs.coreutils
              pkgs.gnused
              pkgs.gawk
              pkgs.findutils
              pkgs.gnugrep
              pkgs.diffutils
              pkgs.which
              pkgs.procps
              pkgs.util-linux
              pkgs.cacert
              pkgs.tzdata
              pkgs.iana-etc

              # User management & privilege escalation
              pkgs.shadow
              pkgs.su
              pkgs.sudo

              # General developer tools
              pkgs.git
              pkgs.gh
              pkgs.curl
              pkgs.gnupg
              pkgs.gnutar
              pkgs.gzip
              pkgs.xz
              pkgs.bzip2
              pkgs.jq
              pkgs.openssh

              # Native build toolchain (for node-pty / node-gyp and image verification)
              pkgs.python3
              pkgs.gnumake
              pkgs.gcc
              pkgs.binutils
              pkgs.pkg-config

              # Pre-installed Docker + buildx + Sysbox runtime dependencies
              pkgs.docker
              pkgs.docker-buildx
              pkgs.iptables
              pkgs.iproute2
              pkgs.fuse-overlayfs
              pkgs.conntrack-tools
              pkgs.e2fsprogs
              pkgs.pigz
              pkgs.kmod

              # Pre-installed Node.js 24 (pnpm 12.16.1 pinned in Dockerfile)
              pkgs.nodejs_24

              # Dynamic linker compatibility for external prebuilt Linux binaries
              pkgs.nix-ld
            ];
          };

          # nix-ld 运行库合并目录（真实目录形态，区别于 NIX_LD_LIBRARY_PATH 冒号列表）。
          # 使用 pkgs.lib.getLib 显式提取多输出包的库输出，并在 postBuild 物化默认回退 ld.so。
          nix-ld-libs = pkgs.buildEnv {
            name = "zag-nix-ld-libs";
            paths = map pkgs.lib.getLib [
              pkgs.stdenv.cc.cc.lib
              pkgs.glibc
              pkgs.zlib
              pkgs.openssl
              pkgs.curl
              pkgs.libgcc
              pkgs.icu
            ];
            pathsToLink = [ "/lib" ];
            postBuild = ''
              mkdir -p "$out/lib"
              ln -sfn ${pkgs.stdenv.cc.bintools.dynamicLinker} "$out/lib/ld.so"
            '';
          };

          nix-ld-env = pkgs.writeText "nix-ld.env" ''
            NIX_LD=${pkgs.stdenv.cc.bintools.dynamicLinker}
            NIX_LD_LIBRARY_PATH=${nixLdLibs}
            NIX_LD_SHIM=${pkgs.nix-ld}/libexec/nix-ld
          '';
        }
      );
    };
}
