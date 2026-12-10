import type { TemplateInput } from '../types.js';

/** LaunchAgent Label / plist 文件名。 */
export const LAUNCHD_LABEL = 'com.zeroash.agent-gear';
export const LAUNCHD_PLIST_NAME = 'com.zeroash.agent-gear.plist';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * 生成 macOS LaunchAgent plist（契约 §4）。
 *
 * `ProgramArguments` = `[node 绝对路径, 入口 JS 绝对路径, --service-managed]`；
 * `KeepAlive` / `RunAtLoad` 保证异常重启与登录自启。
 */
export function buildLaunchdPlist(input: TemplateInput): string {
  const logFile = input.logFile ?? '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(input.nodePath)}</string>
    <string>${escapeXml(input.entryPath)}</string>
    <string>--service-managed</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(input.pathEnv)}</string>
  </dict>
  <key>KeepAlive</key>
  <true/>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logFile)}</string>
${input.workingDirectory ? `  <key>WorkingDirectory</key>\n  <string>${escapeXml(input.workingDirectory)}</string>\n` : ''}</dict>
</plist>
`;
}
