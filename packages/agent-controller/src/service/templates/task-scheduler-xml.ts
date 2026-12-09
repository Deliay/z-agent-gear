/** 计划任务名称（Windows 用户级）。 */
export const TASK_NAME = 'AgentGearController';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export interface TaskSchedulerInput {
  /** `launch-hidden.vbs` 绝对路径 */
  wrapperPath: string;
  /** 任务作者/描述（可选） */
  userId?: string;
}

/**
 * 生成 Windows 用户级计划任务 XML（契约 §4）。
 *
 * - 触发 `AtLogOn`（免管理员）；
 * - 失败重启 `RestartCount` / `RestartInterval`；
 * - 动作 `wscript //B //Nologo <wrapper>`（隐藏窗口，VBS 内部追加 `--service-managed`）。
 */
export function buildTaskSchedulerXml(input: TaskSchedulerInput): string {
  // 声明与落盘编码必须一致：适配器按 UTF-8 写入（见 task-scheduler.ts），
  // 声明固定 UTF-8，避免 schtasks 读到「声明 UTF-16 / 字节 UTF-8」的错配 XML。
  return `<?xml version="1.0" encoding="UTF-8"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Agent Gear Controller daemon</Description>
    ${input.userId ? `<Author>${escapeXml(input.userId)}</Author>` : ''}
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript</Command>
      <Arguments>//B //Nologo &quot;${escapeXml(input.wrapperPath)}&quot;</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}
