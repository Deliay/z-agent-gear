import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GH_WRAPPER_MARKER,
  buildGhWrapperScript,
} from './gh-wrapper-template.js';
import { GH_WRAPPER_SCRIPT as LEGACY_024_WRAPPER_SCRIPT } from './024-github-gh-wrapper.js';

const UBUNTU_GOLDEN = [
  '#!/usr/bin/env bash',
  '# zag-gh-wrapper:v1',
  'set -u',
  'REAL_GH="${ZAG_GH_REAL:-/usr/bin/gh}"',
  '[ -x "$REAL_GH" ] || REAL_GH=/usr/local/bin/gh.zag-real',
  '[ -x "$REAL_GH" ] || { echo "gh-wrapper: 未找到原生 gh（$REAL_GH）" >&2; exit 127; }',
  'if [ -n "${ZAG_GH_WRAPPER_SKIP_TOKEN:-}" ]; then exec "$REAL_GH" "$@"; fi',
  '',
  'AGENT_GEAR="${ZAG_AGENT_GEAR_BIN:-}"',
  'if [ -z "$AGENT_GEAR" ]; then',
  '  AGENT_GEAR="$(command -v agent-gear 2>/dev/null || true)"',
  'fi',
  'if [ -z "$AGENT_GEAR" ]; then',
  '  for candidate in /home/worker/.local/share/pnpm/agent-gear \\',
  '                   /home/worker/.local/share/pnpm/bin/agent-gear \\',
  '                   /usr/local/bin/agent-gear; do',
  '    if [ -x "$candidate" ]; then AGENT_GEAR="$candidate"; break; fi',
  '  done',
  'fi',
  '',
  "TOKEN=''",
  'RC=0',
  'if [ -n "$AGENT_GEAR" ]; then',
  '  OUT="$("$AGENT_GEAR" github-token </dev/null 2>/dev/null)" || RC=$?',
  'else',
  '  RC=127',
  'fi',
  'if [ "$RC" -eq 0 ]; then',
  '  case "$OUT" in',
  "    *$'\\n'*|*' '*|*$'\\t'*) : ;;",
  '    ?*) [ "${#OUT}" -le 4096 ] && TOKEN="$OUT" ;;',
  '  esac',
  'elif [ "$RC" -ne 3 ]; then',
  '  echo "gh-wrapper: 无法获取项目级 GITHUB_TOKEN，按原样执行 gh（agent-gear exit $RC）" >&2',
  'fi',
  '',
  'if [ -n "$TOKEN" ]; then export GITHUB_TOKEN="$TOKEN"; fi',
  'exec "$REAL_GH" "$@"',
].join('\n') + '\n';

function bashSyntaxCheck(script: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'zag-gh-wrapper-template-'));
  try {
    const file = join(dir, 'wrapper.sh');
    writeFileSync(file, script, 'utf8');
    execFileSync('bash', ['-n', file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('gh-wrapper-template (T-ADM-NPF-GW1)', () => {
  it('Ubuntu 参数输出与历史 GH_WRAPPER_SCRIPT 逐字节一致', () => {
    const generated = buildGhWrapperScript({
      realGh: '/usr/bin/gh',
      fallbackRealGh: '/usr/local/bin/gh.zag-real',
    });
    expect(generated).toBe(UBUNTU_GOLDEN);
    expect(LEGACY_024_WRAPPER_SCRIPT).toBe(UBUNTU_GOLDEN);
    expect(GH_WRAPPER_MARKER).toBe('# zag-gh-wrapper:v1');
  });

  it('NixOS 参数生成默认 REAL_GH / 回退路径并保持关键行为不变', () => {
    const script = buildGhWrapperScript({
      realGh: '/nix/var/nix/profiles/default/bin/gh',
      fallbackRealGh: '/usr/local/bin/gh.zag-real',
    });
    const lines = script.split('\n');
    expect(lines[0]).toBe('#!/usr/bin/env bash');
    expect(lines[1]).toBe(GH_WRAPPER_MARKER);
    expect(script).toContain(
      'REAL_GH="${ZAG_GH_REAL:-/nix/var/nix/profiles/default/bin/gh}"',
    );
    expect(script).toContain('[ -x "$REAL_GH" ] || REAL_GH=/usr/local/bin/gh.zag-real');
    expect(script).toContain(
      'if [ -n "${ZAG_GH_WRAPPER_SKIP_TOKEN:-}" ]; then exec "$REAL_GH" "$@"; fi',
    );
    expect(script).toContain('ZAG_AGENT_GEAR_BIN');
    expect(script).toContain('command -v agent-gear');
    expect(script).toContain('github-token </dev/null');
    expect(script).toContain('RC" -ne 3');
    expect(script).toContain('exit 127');
    expect(script).toContain('exec "$REAL_GH" "$@"');
    bashSyntaxCheck(script);
  });
});
