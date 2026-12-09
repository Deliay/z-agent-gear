export interface LaunchHiddenVbsInput {
  /** node 绝对路径 */
  nodePath: string;
  /** 入口 JS 绝对路径 */
  entryPath: string;
  /** 日志绝对路径 */
  logFile: string;
}

function vbsString(value: string): string {
  // VBS 字符串字面量：双引号内双写 `"`。
  return value.replaceAll('"', '""');
}

/**
 * 生成 Windows 隐藏启动包装 `launch-hidden.vbs`（契约 §4）。
 *
 * 以隐藏窗口执行 `"<node>" "<entry>" --service-managed`，stdout/stderr 追加到
 * 日志文件；计划任务经 `wscript //B //Nologo` 调用本脚本，杜绝控制台黑框。
 */
export function buildLaunchHiddenVbs(input: LaunchHiddenVbsInput): string {
  // cmd /c 负责 `>>` 重定向；VBS 层只做隐藏窗口（第二参数 0）与不等待。
  const command = `cmd /c ""${vbsString(input.nodePath)}"" ""${vbsString(input.entryPath)}"" --service-managed >> ""${vbsString(input.logFile)}"" 2>&1"`;
  return `' Agent Gear Controller hidden launcher (GENERATED)
Set shell = CreateObject("WScript.Shell")
shell.Run "${command}", 0, False
`;
}
