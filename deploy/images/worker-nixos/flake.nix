{
  description = "ZeroAsh Agent Gear NixOS Worker Base Image Environment";

  inputs = {
    # 使用 NixOS 官方 channels tarball，避免在 GitHub Actions 共享 Runner IP 上匿名访问 api.github.com 触发 403 限流
    nixpkgs.url = "https://channels.nixos.org/nixos-25.05/nixexprs.tar.xz";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f system);
    in
    {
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

              # Native build toolchain (for node-pty / node-gyp)
              pkgs.python3
              pkgs.gnumake
              pkgs.gcc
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

          nix-ld-env = pkgs.writeText "nix-ld.env" ''
            NIX_LD=${pkgs.stdenv.cc.bintools.dynamicLinker}
            NIX_LD_LIBRARY_PATH=${nixLdLibs}
            NIX_LD_SHIM=${pkgs.nix-ld}/libexec/nix-ld
          '';
        }
      );
    };
}
