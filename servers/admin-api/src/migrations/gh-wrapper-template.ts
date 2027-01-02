/**
 * 共享 gh wrapper 模板：Ubuntu 与 NixOS 预制 Github 工作负载共用的 `/usr/local/bin/gh` 包装脚本。
 *
 * 解析顺序（D2）：`$ZAG_AGENT_GEAR_BIN` → `command -v agent-gear` → 固定候选绝对路径；
 * 全部不可用时按降级路径执行原生 gh（stderr 一行）。token 只经 env 注入单次 gh 子进程。
 * Ubuntu 参数输出与迁移 024 历史 `GH_WRAPPER_SCRIPT` 逐字节一致。
 */

/** wrapper 版本 marker（必须位于 `/usr/local/bin/gh` 第 2 行）。 */
export const GH_WRAPPER_MARKER = '# zag-gh-wrapper:v1';

export interface GhWrapperScriptOptions {
  /** 默认原生 gh 绝对路径（`ZAG_GH_REAL` 未覆盖时使用）。 */
  realGh: string;
  /** 默认原生 gh 不可执行时的回退绝对路径。 */
  fallbackRealGh: string;
}

/**
 * `/usr/local/bin/gh` wrapper 内容（逐字写入容器）。
 */
export function buildGhWrapperScript({ realGh, fallbackRealGh }: GhWrapperScriptOptions): string {
  return `#!/usr/bin/env bash
${GH_WRAPPER_MARKER}
set -u
REAL_GH="\${ZAG_GH_REAL:-${realGh}}"
[ -x "$REAL_GH" ] || REAL_GH=${fallbackRealGh}
[ -x "$REAL_GH" ] || { echo "gh-wrapper: 未找到原生 gh（$REAL_GH）" >&2; exit 127; }
if [ -n "\${ZAG_GH_WRAPPER_SKIP_TOKEN:-}" ]; then exec "$REAL_GH" "$@"; fi

AGENT_GEAR="\${ZAG_AGENT_GEAR_BIN:-}"
if [ -z "$AGENT_GEAR" ]; then
  AGENT_GEAR="$(command -v agent-gear 2>/dev/null || true)"
fi
if [ -z "$AGENT_GEAR" ]; then
  for candidate in /home/worker/.local/share/pnpm/agent-gear \\
                   /home/worker/.local/share/pnpm/bin/agent-gear \\
                   /usr/local/bin/agent-gear; do
    if [ -x "$candidate" ]; then AGENT_GEAR="$candidate"; break; fi
  done
fi

TOKEN=''
RC=0
if [ -n "$AGENT_GEAR" ]; then
  OUT="$("$AGENT_GEAR" github-token </dev/null 2>/dev/null)" || RC=$?
else
  RC=127
fi
if [ "$RC" -eq 0 ]; then
  case "$OUT" in
    *$'\\n'*|*' '*|*$'\\t'*) : ;;
    ?*) [ "\${#OUT}" -le 4096 ] && TOKEN="$OUT" ;;
  esac
elif [ "$RC" -ne 3 ]; then
  echo "gh-wrapper: 无法获取项目级 GITHUB_TOKEN，按原样执行 gh（agent-gear exit $RC）" >&2
fi

if [ -n "$TOKEN" ]; then export GITHUB_TOKEN="$TOKEN"; fi
exec "$REAL_GH" "$@"
`;
}
