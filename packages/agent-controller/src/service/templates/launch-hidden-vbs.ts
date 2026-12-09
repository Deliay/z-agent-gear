export interface LaunchHiddenVbsInput {
  /** node 绝对路径 */
  nodePath: string;
  /** 入口 JS 绝对路径 */
  entryPath: string;
  /** 日志绝对路径 */
  logFile: string;
}

/**
 * 生成 Windows 隐藏启动包装 `launch-hidden.vbs`（契约 §4）。
 *
 * 以隐藏窗口执行 `"<node>" "<entry>" --service-managed`，stdout/stderr 追加到日志文件。
 *
 * VBS 字符串引号纪律：**生成物中不出现连续双引号的歧义拼接**——所有路径引号用
 * `Chr(34)` 拼装，`shell.Run` 只接收变量 `cmd`（单层字符串，引号配平）。
 * cmd 侧使用标准 `cmd /c ""prog" "args" >> "log" 2>&1"` 形态，由 cmd 去掉首尾各一个
 * 引号后恢复 `"prog" "args" >> "log" 2>&1`。
 */
export function buildLaunchHiddenVbs(input: LaunchHiddenVbsInput): string {
  return [
    "' Agent Gear Controller hidden launcher (GENERATED)",
    'Set shell = CreateObject("WScript.Shell")',
    'q = Chr(34)',
    `cmd = "cmd /c " & q & q & ${vbsLiteral(input.nodePath)} & q & " " & q & ${vbsLiteral(input.entryPath)} & q & " --service-managed >> " & q & ${vbsLiteral(input.logFile)} & q & " 2>&1" & q`,
    'shell.Run cmd, 0, False',
    '',
  ].join('\r\n');
}

/** VBS 字符串字面量（双引号双写；路径中的 `%` 不做 cmd 展开，因其位于 VBS 字符串常量）。 */
function vbsLiteral(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/** 从生成的 VBS 中提取 `shell.Run` 行（测试断言用）。 */
export function extractVbsRunLine(vbs: string): string {
  return vbs.split(/\r?\n/).find((line) => line.trimStart().startsWith('shell.Run')) ?? '';
}

/** 统计一行中未转义（连续偶数）双引号数量（VBS 字符串字面量以成对出现）。 */
export function hasBalancedDoubleQuotes(line: string): boolean {
  return (line.match(/"/g)?.length ?? 0) % 2 === 0;
}
