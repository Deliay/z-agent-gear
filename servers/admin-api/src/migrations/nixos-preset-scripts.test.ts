import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ASPIRE_NIXOS_PARAM_SCHEMA,
  ASPIRE_NIXOS_SCRIPT_V2,
  DOCKER_NIXOS_PARAM_SCHEMA,
  DOCKER_NIXOS_SCRIPT_V2,
  GITHUB_NIXOS_PARAM_SCHEMA,
  GITHUB_NIXOS_SCRIPT_V2,
  PLAYWRIGHT_NIXOS_PARAM_SCHEMA,
  PLAYWRIGHT_NIXOS_SCRIPT_V3,
} from './nixos-preset-scripts.js';

const tmpDirs: string[] = [];

function tmpDir(prefix = 'zag-nixos-preset-scripts-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function writeExec(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
  chmodSync(path, 0o755);
}

function makeBin(symlinks: string[] = []): string {
  const dir = tmpDir('bin-');
  for (const name of symlinks) {
    const candidates = [`/usr/bin/${name}`, `/bin/${name}`];
    const target = candidates.find((candidate) => existsSync(candidate));
    if (target) symlinkSync(target, join(dir, name));
  }
  return dir;
}

function addSymlink(dir: string, name: string): void {
  const candidates = [`/usr/bin/${name}`, `/bin/${name}`];
  const target = candidates.find((candidate) => existsSync(candidate));
  if (!target) throw new Error(`system command not found: ${name}`);
  symlinkSync(target, join(dir, name));
}

function bashSyntaxCheck(script: string): void {
  const dir = tmpDir('syntax-');
  const file = join(dir, 'script.sh');
  writeFileSync(file, script, 'utf8');
  execFileSync('bash', ['-n', file]);
}

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runFile(file: string, env: Record<string, string | undefined>, cwd?: string): RunResult {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  const result = spawnSync('/bin/bash', [file], {
    env: childEnv,
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function runBash(
  source: string,
  env: Record<string, string | undefined>,
  cwd?: string,
): RunResult {
  const file = join(tmpDir('run-'), 'script.sh');
  writeFileSync(file, source, 'utf8');
  return runFile(file, env, cwd);
}

function section(script: string, begin: string, end: string): string {
  const start = script.indexOf(begin);
  const stop = script.indexOf(end);
  expect(start, `begin marker ${begin}`).toBeGreaterThanOrEqual(0);
  expect(stop, `end marker ${end}`).toBeGreaterThan(start);
  return script.slice(start, stop + end.length);
}

describe('nixos-preset-scripts static contract (T-ADM-NPF-SCRIPT5)', () => {
  const scripts = {
    github: GITHUB_NIXOS_SCRIPT_V2,
    playwright: PLAYWRIGHT_NIXOS_SCRIPT_V3,
    docker: DOCKER_NIXOS_SCRIPT_V2,
    aspire: ASPIRE_NIXOS_SCRIPT_V2,
  };

  it('四脚本语法合法、含固定头与 SUDO、无历史内网域名', () => {
    for (const [name, script] of Object.entries(scripts)) {
      expect(script.startsWith('#!/usr/bin/env bash\nset -euo pipefail\n'), name).toBe(true);
      expect(script, name).toContain('SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=');
      expect(script, name).not.toContain('nexus.internal.fffdan.com');
      bashSyntaxCheck(script);
    }
  });

  it('参数常量与最终口径一致', () => {
    expect(GITHUB_NIXOS_PARAM_SCHEMA).toEqual([
      { key: 'repoFullName', label: '仓库', type: 'text', options: [], defaultValue: '' },
      {
        key: 'targetPath',
        label: 'Clone 前缀地址',
        type: 'text',
        options: [],
        defaultValue: '/home/worker/workspace',
      },
    ]);
    expect(PLAYWRIGHT_NIXOS_PARAM_SCHEMA).toEqual([
      {
        key: 'playwright_download_host',
        label: 'Playwright 下载代理地址',
        type: 'text',
        options: [],
        defaultValue: 'https://registry.npmmirror.com/-/binary/playwright',
      },
    ]);
    expect(DOCKER_NIXOS_PARAM_SCHEMA[0]).toMatchObject({
      key: 'docker_registry_mirrors',
      defaultValue: 'https://core.harbor.internal.fffdan.com/docker-hub-proxy',
    });
    expect(ASPIRE_NIXOS_PARAM_SCHEMA[0]).toMatchObject({ key: 'aspire_cli_url' });
  });
});

describe('Github (NixOS) script behavior (T-ADM-NPF-SCRIPT1)', () => {
  function sandbox() {
    const dir = tmpDir('gh-nixos-');
    const wrapDir = join(dir, 'local-bin');
    mkdirSync(wrapDir, { recursive: true });
    const nixDir = join(dir, 'nix-bin');
    mkdirSync(nixDir, { recursive: true });
    const wrapPath = join(wrapDir, 'gh');
    const fallbackPath = join(wrapDir, 'gh.zag-real');
    const nixGh = join(nixDir, 'gh');
    const log = join(dir, 'agent-gear.log');
    const agentGear = join(dir, 'agent-gear');
    writeExec(nixGh, '#!/bin/bash\necho "gh version 2.99.0"\n');
    writeExec(agentGear, `#!/bin/bash\necho called >> "${log}"\nexit 0\n`);
    const bin = makeBin(['head', 'grep', 'tee', 'chmod', 'mv', 'bash']);
    const script = GITHUB_NIXOS_SCRIPT_V2.replaceAll(
      '/nix/var/nix/profiles/default/bin/gh',
      nixGh,
    )
      .replaceAll('/usr/local/bin/gh.zag-real', fallbackPath)
      .replaceAll('/usr/local/bin/gh', wrapPath)
      .replace('SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=', 'SUDO=');
    const file = join(dir, 'install.sh');
    writeFileSync(file, script);
    return { dir, wrapDir, wrapPath, fallbackPath, nixDir, nixGh, agentGear, log, bin, file };
  }

  it('安装 wrapper 并通过硬校验，安装期不触发 agent-gear', () => {
    const s = sandbox();
    const res = runFile(s.file, {
      PATH: `${s.wrapDir}:${s.bin}`,
      HOME: s.dir,
      ZAG_AGENT_GEAR_BIN: s.agentGear,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(s.wrapPath)).toBe(true);
    const wrapper = readFileSync(s.wrapPath, 'utf8');
    expect(wrapper.split('\n')[0]).toBe('#!/usr/bin/env bash');
    expect(wrapper.split('\n')[1]).toBe('# zag-gh-wrapper:v1');
    expect(wrapper).toContain(`REAL_GH="\${ZAG_GH_REAL:-${s.nixGh}}"`);
    expect(wrapper).toContain('github-token </dev/null');
    expect(existsSync(s.log)).toBe(false);
  });

  it('幂等早退分支仍校验 PATH 命中；PATH 顺序错误时失败并提示更新/重建镜像', () => {
    const s = sandbox();
    const ok = runFile(s.file, { PATH: `${s.wrapDir}:${s.bin}`, HOME: s.dir });
    expect(ok.status, ok.stderr).toBe(0);
    const statBefore = lstatSync(s.wrapPath).mtimeMs;
    const wrong = runFile(s.file, {
      PATH: `${s.nixDir}:${s.wrapDir}:${s.bin}`,
      HOME: s.dir,
    });
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain('更新/重建 NixOS 工作容器镜像');
    expect(lstatSync(s.wrapPath).mtimeMs).toBe(statBefore);
  });

  it('既有非平台 wrapper 让位为 gh.zag-real，随后写入平台 wrapper', () => {
    const s = sandbox();
    writeExec(s.wrapPath, '#!/bin/bash\necho legacy-wrapper\n');
    const res = runFile(s.file, { PATH: `${s.wrapDir}:${s.bin}`, HOME: s.dir });
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(s.fallbackPath, 'utf8')).toContain('legacy-wrapper');
    expect(readFileSync(s.wrapPath, 'utf8')).toContain('# zag-gh-wrapper:v1');
  });

  it('缺少原生 gh 时失败且不写 wrapper', () => {
    const s = sandbox();
    rmSync(s.nixGh);
    const res = runFile(s.file, { PATH: `${s.wrapDir}:${s.bin}`, HOME: s.dir });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('缺少预装原生 gh');
    expect(existsSync(s.wrapPath)).toBe(false);
  });
});

describe('Playwright (NixOS) script V3 behavior (T-ADM-NPF-SCRIPT2)', () => {
  function sandbox(options: { withChromium?: boolean } = {}) {
    const dir = tmpDir('pw-nixos-');
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    const profileDir = join(dir, 'profile');
    const profileFile = join(dir, 'playwright.sh');
    const globalRoot = join(dir, 'global-node-modules');
    const log = join(dir, 'log.txt');
    const bin = makeBin(['tee', 'chmod', 'timeout', 'env']);

    writeExec(
      join(bin, 'node'),
      `#!/bin/bash\necho "node:$*" >> "${log}"\nif [ "\${PW_NODE_FAIL:-}" = "1" ]; then exit 1; fi\nexit 0\n`,
    );
    writeExec(
      join(bin, 'pnpm'),
      `#!/bin/bash\necho "pnpm:$*" >> "${log}"\nif [ "$1" = "root" ]; then echo "${globalRoot}"; fi\nexit 0\n`,
    );
    writeExec(
      join(bin, 'playwright'),
      `#!/bin/bash\necho "playwright:$*" >> "${log}"\nif [ "\${PW_PLAYWRIGHT_FAIL:-}" = "1" ]; then exit 1; fi\necho "Version 1.55.0"\n`,
    );
    if (options.withChromium !== false) {
      writeExec(
        join(profileDir, 'bin', 'chromium'),
        `#!/bin/bash\nif [ "\${PW_CHROMIUM_FAIL:-}" = "1" ]; then exit 1; fi\necho "Chromium 145"\n`,
      );
    } else {
      writeExec(
        join(bin, 'sudo'),
        `#!/bin/bash\necho "sudo:$*" >> "${log}"\nexit 1\n`,
      );
    }

    const script = PLAYWRIGHT_NIXOS_SCRIPT_V3.replace(
      'PROFILE="/nix/var/nix/profiles/zag-worker"',
      `PROFILE="${profileDir}"`,
    )
      .replace('PROFILE_FILE=/etc/profile.d/playwright.sh', `PROFILE_FILE=${profileFile}`)
      .replace('SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=', 'SUDO=');
    const file = join(dir, 'install.sh');
    writeFileSync(file, script);
    return { dir, home, profileDir, profileFile, globalRoot, log, bin, file, script };
  }

  it('静态契约保留 029 受控 profile/公开源回退且不内置默认下载 URL', () => {
    const s = PLAYWRIGHT_NIXOS_SCRIPT_V3;
    expect(s).toContain('PROFILE="/nix/var/nix/profiles/zag-worker"');
    expect(s).toContain('REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com/}"');
    expect(s).toContain('export npm_config_registry="$REGISTRY"');
    expect(s).toContain('export pnpm_config_registry="$REGISTRY"');
    expect(s).toContain('sudo -H nix profile install --profile "$PROFILE" nixpkgs#chromium');
    expect(s).toContain('hash -r');
    expect(s).toContain('WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST');
    expect(s).toContain('/etc/profile.d/playwright.sh');
    expect(s).toContain('export PLAYWRIGHT_DOWNLOAD_HOST=');
    expect(s).toContain('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=');
    expect(s).toContain('pnpm add -g playwright');
    expect(s).toContain('[ -x "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" ]');
    expect(s).toContain('"$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH" --version');
    expect(s).toContain('playwright --version');
    expect(s).not.toContain('|| true');
    expect(s).not.toContain('https://registry.npmmirror.com/-/binary/playwright');
    expect(s).not.toContain('nexus.internal.fffdan.com');
    // 下载地址先落盘，Chromium 解析后再写浏览器路径
    expect(s.indexOf('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=')).toBeGreaterThan(
      s.indexOf('sudo -H nix profile install'),
    );
    expect(s.indexOf('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=')).toBeGreaterThan(
      s.indexOf('export PLAYWRIGHT_DOWNLOAD_HOST='),
    );
  });

  it('env > param，双导出齐全且重复执行幂等', () => {
    const s = sandbox();
    const env = {
      PATH: s.bin,
      HOME: s.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
      WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST: 'https://param.example/pw',
    };
    const first = runFile(s.file, env);
    expect(first.status, first.stderr).toBe(0);
    const content = readFileSync(s.profileFile, 'utf8');
    expect(content).toContain('export PLAYWRIGHT_DOWNLOAD_HOST="https://env.example/pw"');
    expect(content).toContain(
      `export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="${join(s.profileDir, 'bin', 'chromium')}"`,
    );
    expect(content.indexOf('export PLAYWRIGHT_DOWNLOAD_HOST=')).toBeLessThan(
      content.indexOf('export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH='),
    );
    expect(readFileSync(s.log, 'utf8')).toContain('node:-e');
    expect(readFileSync(s.log, 'utf8')).toContain('playwright:--version');

    const second = runFile(s.file, env);
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(s.profileFile, 'utf8')).toBe(content);
  });

  it('仅参数时读取 WORKLOAD_PARAM，空地址 exit 2 且给出参数指引', () => {
    const s = sandbox();
    const paramOnly = runFile(s.file, {
      PATH: s.bin,
      HOME: s.home,
      WORKLOAD_PARAM_PLAYWRIGHT_DOWNLOAD_HOST: 'https://param.example/pw',
    });
    expect(paramOnly.status, paramOnly.stderr).toBe(0);
    expect(readFileSync(s.profileFile, 'utf8')).toContain(
      'export PLAYWRIGHT_DOWNLOAD_HOST="https://param.example/pw"',
    );

    const empty = sandbox();
    const res = runFile(empty.file, { PATH: empty.bin, HOME: empty.home });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('playwright_download_host');
  });

  it('Node/pnpm 缺失、Chromium 安装/版本失败、playwright/headless 失败均非零', () => {
    const noNode = sandbox();
    const binWithoutNode = makeBin(['tee', 'chmod', 'timeout', 'env']);
    writeExec(
      join(binWithoutNode, 'pnpm'),
      '#!/bin/bash\nif [ "$1" = "root" ]; then echo /tmp; fi\n',
    );
    const nodeRes = runFile(noNode.file, {
      PATH: binWithoutNode,
      HOME: noNode.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
    });
    expect(nodeRes.status).not.toBe(0);
    expect(nodeRes.stderr).toContain('Node.js 未就绪');

    const noChromium = sandbox({ withChromium: false });
    const installFail = runFile(noChromium.file, {
      PATH: noChromium.bin,
      HOME: noChromium.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
    });
    expect(installFail.status).not.toBe(0);
    expect(readFileSync(noChromium.log, 'utf8')).toContain('sudo:-H');

    const chromiumFail = sandbox();
    const versionFail = runFile(chromiumFail.file, {
      PATH: chromiumFail.bin,
      HOME: chromiumFail.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
      PW_CHROMIUM_FAIL: '1',
    });
    expect(versionFail.status).not.toBe(0);

    const pwFail = sandbox();
    const playwrightFail = runFile(pwFail.file, {
      PATH: pwFail.bin,
      HOME: pwFail.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
      PW_PLAYWRIGHT_FAIL: '1',
    });
    expect(playwrightFail.status).not.toBe(0);

    const headlessFail = sandbox();
    const nodeFail = runFile(headlessFail.file, {
      PATH: headlessFail.bin,
      HOME: headlessFail.home,
      PLAYWRIGHT_DOWNLOAD_HOST: 'https://env.example/pw',
      PW_NODE_FAIL: '1',
    });
    expect(nodeFail.status).not.toBe(0);
    expect(nodeFail.stderr).toContain('Playwright headless 启动 Chromium 校验失败');
  });
});

describe('Docker (NixOS) script V2 behavior (T-ADM-NPF-SCRIPT3)', () => {
  const PARSE_BEGIN = '# [zag:mirrors-parse-begin]';
  const PARSE_END = '# [zag:mirrors-parse-end]';
  const JSON_BEGIN = '# [zag:mirrors-json-begin]';
  const JSON_END = '# [zag:mirrors-json-end]';
  const APPLY_BEGIN = '# [zag:mirrors-apply-begin]';
  const APPLY_END = '# [zag:mirrors-apply-end]';
  const VERIFY_BEGIN = '# [zag:mirrors-verify-begin]';
  const VERIFY_END = '# [zag:mirrors-verify-end]';

  function envWith(overrides: Record<string, string | undefined>): Record<string, string> {
    const env: Record<string, string> = { HOME: tmpDir('docker-home-') };
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) env[key] = value;
    }
    return env;
  }

  it('静态契约与 bash -n', () => {
    const s = DOCKER_NIXOS_SCRIPT_V2;
    expect(s).toContain('daemon.json');
    expect(s).toContain('registry-mirrors');
    expect(s).toContain('[[:space:]]');
    expect(s).toContain('docker buildx version');
    expect(s).toContain('docker info');
    expect(s).toContain('dockerd -G worker');
    expect(s).toContain('pkill');
    expect(s).toContain('DAEMON_MANAGED_REMOVED');
    bashSyntaxCheck(s);
  });

  it('地址解析：env > param、trim/去尾斜杠、非法协议与非法字符 exit 2', () => {
    const source = `SUDO=
${section(DOCKER_NIXOS_SCRIPT_V2, PARSE_BEGIN, PARSE_END)}
if [ "\${#REGISTRY_MIRRORS[@]}" -eq 0 ]; then
  echo "__EMPTY__"
else
  printf '%s\\n' "\${REGISTRY_MIRRORS[@]}"
fi
`;
    const env = (overrides: Record<string, string>) => envWith(overrides);
    const overridden = runBash(
      source,
      env({
        DOCKER_REGISTRY_MIRRORS: 'https://a.example/',
        WORKLOAD_PARAM_DOCKER_REGISTRY_MIRRORS: 'https://b.example',
      }),
    );
    expect(overridden.status).toBe(0);
    expect(overridden.stdout.trim()).toBe('https://a.example');

    const split = runBash(
      source,
      env({ DOCKER_REGISTRY_MIRRORS: ' https://a.example/ ,, https://b.example ,' }),
    );
    expect(split.status).toBe(0);
    expect(split.stdout.trim().split('\n')).toEqual(['https://a.example', 'https://b.example']);

    expect(runBash(source, env({})).stdout.trim()).toBe('__EMPTY__');

    for (const [value, needle] of [
      ['ftp://a.example', '镜像仓库镜像地址非法'],
      ['https://a.example/x"y', '非法字符'],
      ['https://a.example/x\\y', '非法字符'],
      ['https://a.example/x y', '非法字符'],
    ] as const) {
      const bad = runBash(source, env({ DOCKER_REGISTRY_MIRRORS: value }));
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain(needle);
    }
  });

  it('JSON 生成与托管格式判定', () => {
    const dir = tmpDir('docker-json-');
    const managed = join(dir, 'managed.json');
    writeFileSync(managed, '{\n  "registry-mirrors": ["https://a.example"]\n}\n');
    const other = join(dir, 'other.json');
    writeFileSync(other, '{"debug":true}');
    const env = envWith({});
    const jsonSlice = section(DOCKER_NIXOS_SCRIPT_V2, JSON_BEGIN, JSON_END);
    const rendered = runBash(
      `SUDO=\n${jsonSlice}\nrender_registry_mirrors_json a.example https://b.example\n`,
      env,
      dir,
    );
    expect(rendered.status).toBe(0);
    expect(rendered.stdout).toBe('{"registry-mirrors":["a.example","https://b.example"]}');

    const managedCheck = (file: string) =>
      `SUDO=\n${jsonSlice}\nif is_managed_daemon_json ${JSON.stringify(file)}; then echo MANAGED; else echo NOT_MANAGED; fi\n`;
    expect(runBash(managedCheck(managed), env, dir).stdout.trim()).toBe('MANAGED');
    expect(runBash(managedCheck(other), env, dir).stdout.trim()).toBe('NOT_MANAGED');
  });

  it('daemon.json 写入/覆写/备份/清空删除行为幂等', () => {
    const runApply = (options: {
      mirrors: string;
      existing?: { name: string; content: string } | null;
    }) => {
      const dir = tmpDir('docker-apply-');
      const daemonJson = join(dir, 'daemon.json');
      if (options.existing) {
        writeFileSync(join(dir, options.existing.name), options.existing.content);
      }
      const apply = section(DOCKER_NIXOS_SCRIPT_V2, APPLY_BEGIN, APPLY_END)
        .replace('DAEMON_JSON=/etc/docker/daemon.json', `DAEMON_JSON=${daemonJson}`)
        .replace(
          '${SUDO} mkdir -p /etc/docker',
          '${SUDO} mkdir -p "$(dirname "$DAEMON_JSON")"',
        );
      const source = `SUDO=
${section(DOCKER_NIXOS_SCRIPT_V2, PARSE_BEGIN, PARSE_END)}
${section(DOCKER_NIXOS_SCRIPT_V2, JSON_BEGIN, JSON_END)}
${apply}
echo "CHANGED=\${DAEMON_CHANGED}"
echo "REMOVED=\${DAEMON_MANAGED_REMOVED}"
if [ -e "$DAEMON_JSON" ]; then echo "FILE=$(tr -d '[:space:]' < "$DAEMON_JSON")"; else echo FILE=ABSENT; fi
for f in "$DAEMON_JSON"*; do [ -e "$f" ] || continue; echo "ENTRY=$(basename "$f")"; done
`;
      const res = runBash(
        source,
        envWith({ DOCKER_REGISTRY_MIRRORS: options.mirrors }),
        dir,
      );
      const lines = res.stdout.split('\n').filter(Boolean);
      const pick = (prefix: string) =>
        lines.find((line) => line.startsWith(prefix))?.slice(prefix.length + 1) ?? '';
      return {
        ...res,
        changed: pick('CHANGED'),
        removed: pick('REMOVED'),
        file: pick('FILE'),
        entries: lines
          .filter((line) => line.startsWith('ENTRY='))
          .map((line) => line.slice('ENTRY='.length)),
      };
    };

    const target = '{"registry-mirrors":["https://a.example"]}';
    const created = runApply({ mirrors: 'https://a.example' });
    expect(created.status).toBe(0);
    expect(created.changed).toBe('1');
    expect(created.file).toBe(target);

    const unchanged = runApply({
      mirrors: 'https://a.example',
      existing: { name: 'daemon.json', content: '{\n  "registry-mirrors": ["https://a.example"]\n}' },
    });
    expect(unchanged.status).toBe(0);
    expect(unchanged.changed).toBe('0');

    const rewritten = runApply({
      mirrors: 'https://a.example',
      existing: { name: 'daemon.json', content: '{"registry-mirrors":["https://old.example"]}' },
    });
    expect(rewritten.changed).toBe('1');
    expect(rewritten.file).toBe(target);

    const backedUp = runApply({
      mirrors: 'https://a.example',
      existing: { name: 'daemon.json', content: '{"debug":true}' },
    });
    expect(backedUp.status).toBe(0);
    expect(backedUp.file).toBe(target);
    expect(backedUp.entries.some((entry) => entry.startsWith('daemon.json.pre-zag-'))).toBe(true);
    expect(backedUp.stderr).toContain('警告');

    const removed = runApply({
      mirrors: '',
      existing: { name: 'daemon.json', content: '{"registry-mirrors":["https://a.example"]}' },
    });
    expect(removed.status).toBe(0);
    expect(removed.changed).toBe('1');
    expect(removed.removed).toBe('1');
    expect(removed.file).toBe('ABSENT');

    const nonManaged = runApply({
      mirrors: '',
      existing: { name: 'daemon.json', content: '{"debug":true}' },
    });
    expect(nonManaged.status).toBe(0);
    expect(nonManaged.changed).toBe('0');
    expect(nonManaged.file).toBe('{"debug":true}');
    expect(nonManaged.stderr).toContain('警告');
  });

  it('生效硬校验：缺少地址失败、全部地址存在成功、托管清理残留失败', () => {
    const dir = tmpDir('docker-verify-');
    const dockerStub = join(dir, 'docker');
    writeExec(
      dockerStub,
      '#!/bin/bash\nif [ "$1" = "info" ]; then printf "%s" "${DOCKER_INFO_OUT:-[]}"; exit 0; fi\nexit 0\n',
    );
    const daemonJson = join(dir, 'daemon.json');
    writeFileSync(daemonJson, '{"registry-mirrors":["https://a.example"]}');
    const verify = section(DOCKER_NIXOS_SCRIPT_V2, VERIFY_BEGIN, VERIFY_END);
    const runVerify = (mirrors: string[], removed: 0 | 1, info: string) => {
      const arr = mirrors.map((m) => `"${m}"`).join(' ');
      return runBash(
        `SUDO=
DOCKER_BIN=${dockerStub}
DAEMON_JSON=${daemonJson}
REGISTRY_MIRRORS=(${arr})
DAEMON_MANAGED_REMOVED=${removed}
${verify}
`,
        envWith({ DOCKER_INFO_OUT: info }),
        dir,
      );
    };
    const passed = runVerify(['https://a.example'], 0, '["https://a.example"]');
    expect(passed.status, passed.stderr).toBe(0);
    expect(passed.stdout).toContain('镜像加速已生效');
    const missing = runVerify(['https://a.example', 'https://b.example'], 0, '["https://a.example"]');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('未生效');
    rmSync(daemonJson);
    const cleanFail = runVerify([], 1, '[]');
    expect(cleanFail.status).toBe(0);
    writeFileSync(daemonJson, '{"registry-mirrors":["https://a.example"]}');
    const residue = runVerify([], 1, '[]');
    expect(residue.status).toBe(1);
    expect(residue.stderr).toContain('清理失败');
  });
});

describe('Aspire (NixOS) script V2 behavior (T-ADM-NPF-SCRIPT4)', () => {
  function sandbox() {
    const dir = tmpDir('aspire-nixos-');
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    const profileFile = join(dir, 'aspire.sh');
    const symlinkPath = join(dir, 'usr-local-bin-aspire');
    const log = join(dir, 'log.txt');
    const bin = makeBin(['mktemp', 'chmod', 'ln', 'tee', 'rm', 'mkdir']);
    writeExec(join(bin, 'dotnet'), '#!/bin/bash\nexit 0\n');
    writeExec(
      join(bin, 'docker'),
      `#!/bin/bash\nif [ "$1" = "info" ]; then exit "\${DOCKER_INFO_EXIT:-0}"; fi\nexit 0\n`,
    );
    writeExec(
      join(bin, 'curl'),
      `#!/bin/bash\necho "curl:$*" >> "${log}"\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then shift; : > "$1"; fi; shift; done\nexit 0\n`,
    );
    writeExec(
      join(bin, 'tar'),
      `#!/bin/bash\necho "tar:$*" >> "${log}"\ntarget=""\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "-C" ]; then shift; target="$1"; fi\n  shift\ndone\n[ -n "$target" ] || exit 1\nmkdir -p "$target"\nif [ "\${ASPIRE_STUB_FAIL:-}" = "1" ]; then\n  printf '#!/bin/bash\\nexit 1\\n' > "$target/aspire"\nelse\n  printf '#!/bin/bash\\necho "aspire 1.2.3"\\n' > "$target/aspire"\nfi\nchmod +x "$target/aspire"\n`,
    );
    const script = ASPIRE_NIXOS_SCRIPT_V2.replaceAll(
      '/etc/profile.d/aspire.sh',
      profileFile,
    )
      .replaceAll('/usr/local/bin/aspire', symlinkPath)
      .replace('SUDO=sudo; command -v sudo >/dev/null 2>&1 || SUDO=', 'SUDO=');
    const file = join(dir, 'install.sh');
    writeFileSync(file, script);
    return { dir, home, profileFile, symlinkPath, log, bin, file, script };
  }

  it('静态契约：中文依赖错误、单引号延时展开 profile、软链条件', () => {
    const s = ASPIRE_NIXOS_SCRIPT_V2;
    expect(s).toContain('.NET 未就绪，Aspire 无法初始化');
    expect(s).toContain('Docker 未就绪，Aspire 无法初始化');
    expect(s).toContain('/usr/local/bin/aspire');
    expect(s).toContain('/etc/profile.d/aspire.sh');
    expect(s).toContain(`'export PATH="$HOME/.local/bin:$PATH"'`);
    expect(s).toContain('aspire --version');
    expect(s).toContain('ASPIRE_CLI_URL');
    expect(s).not.toContain('nexus.internal.fffdan.com');
    bashSyntaxCheck(s);
  });

  it('前置依赖校验先于下载：缺 dotnet / docker info 失败均中文错误 exit 1', () => {
    const noDotnet = sandbox();
    rmSync(join(noDotnet.bin, 'dotnet'));
    const res1 = runFile(noDotnet.file, { PATH: noDotnet.bin, HOME: noDotnet.home });
    expect(res1.status).toBe(1);
    expect(res1.stderr).toContain('.NET 未就绪，Aspire 无法初始化');
    expect(existsSync(noDotnet.log)).toBe(false);

    const badDocker = sandbox();
    const res2 = runFile(badDocker.file, {
      PATH: badDocker.bin,
      HOME: badDocker.home,
      DOCKER_INFO_EXIT: '1',
    });
    expect(res2.status).toBe(1);
    expect(res2.stderr).toContain('Docker 未就绪，Aspire 无法初始化');
    expect(existsSync(badDocker.log)).toBe(false);
  });

  it('未安装且下载地址为空 exit 2 并给出参数指引，不下载', () => {
    const s = sandbox();
    const res = runFile(s.file, { PATH: s.bin, HOME: s.home });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('aspire_cli_url');
    expect(existsSync(s.log)).toBe(false);
  });

  it('下载安装：软链/profile/PATH 与 aspire --version 硬校验', () => {
    const s = sandbox();
    const res = runFile(s.file, {
      PATH: s.bin,
      HOME: s.home,
      ASPIRE_CLI_URL: 'https://download.example/aspire.tar.gz',
    });
    expect(res.status, res.stderr).toBe(0);
    expect(lstatSync(s.symlinkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(s.symlinkPath)).toBe(join(s.home, '.local', 'bin', 'aspire'));
    expect(readFileSync(s.profileFile, 'utf8').trim()).toBe(
      `export PATH="$HOME/.local/bin:$PATH"`,
    );
    expect(readFileSync(s.log, 'utf8')).toContain('curl:-fsSL https://download.example/aspire.tar.gz');

    const failed = sandbox();
    const failRes = runFile(failed.file, {
      PATH: failed.bin,
      HOME: failed.home,
      ASPIRE_CLI_URL: 'https://download.example/aspire.tar.gz',
      ASPIRE_STUB_FAIL: '1',
    });
    expect(failRes.status).not.toBe(0);
    expect(failRes.stderr).toContain('Aspire CLI 校验失败');
  });

  it('幂等分支：仅 HOME/.local/bin/aspire 可执行才补软链，仍补 profile 并校验版本', () => {
    const withLocal = sandbox();
    writeExec(
      join(withLocal.home, '.local', 'bin', 'aspire'),
      '#!/bin/bash\necho "aspire 1.2.3"\n',
    );
    const res = runFile(withLocal.file, { PATH: withLocal.bin, HOME: withLocal.home });
    expect(res.status, res.stderr).toBe(0);
    expect(lstatSync(withLocal.symlinkPath).isSymbolicLink()).toBe(true);
    expect(existsSync(withLocal.profileFile)).toBe(true);
    expect(existsSync(withLocal.log)).toBe(false);

    const otherOnly = sandbox();
    writeExec(join(otherOnly.bin, 'aspire'), '#!/bin/bash\necho "aspire 9.9.9"\n');
    const res2 = runFile(otherOnly.file, { PATH: otherOnly.bin, HOME: otherOnly.home });
    expect(res2.status, res2.stderr).toBe(0);
    expect(existsSync(otherOnly.symlinkPath)).toBe(false);
    expect(existsSync(otherOnly.profileFile)).toBe(true);
    expect(existsSync(otherOnly.log)).toBe(false);
  });
});
