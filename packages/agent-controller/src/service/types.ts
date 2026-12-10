/** `service` / `ssh-bootstrap` 共享类型（适配器、模板、远端探针）。 */

export type ServiceKind = 'systemd' | 'launchd' | 'task-scheduler';

export type SupportedPlatform = 'linux' | 'darwin' | 'win32';

export interface ServiceAdapter {
  /** 守护机制标识（`status` 输出用）。 */
  readonly kind: ServiceKind;
  /** 已注册（单元/计划任务存在）。 */
  isInstalled(): Promise<boolean>;
  /** 已注册且运行中。 */
  isRunning(): Promise<boolean>;
  /** 注册（覆盖即可，幂等）。 */
  register(input: TemplateInput): Promise<void>;
  /** 注销并删除生成物（未注册时静默成功）。 */
  unregister(): Promise<void>;
  /** 启动已注册的守护。 */
  start(): Promise<void>;
  /** 停止守护（不删除注册项）。 */
  stop(): Promise<void>;
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  input?: string;
  timeout?: number;
}

/** 外部命令执行器（可注入假命令）。 */
export type CommandRunner = (
  file: string,
  args: string[],
  options?: CommandOptions,
) => Promise<CommandResult>;

/** 模板生成输入：执行体恒为绝对路径 + 显式 PATH。 */
export interface TemplateInput {
  /** `process.execPath` */
  nodePath: string;
  /** 稳定入口 JS 绝对路径 */
  entryPath: string;
  /** 显式 PATH（node 目录 + 全局 bin + 系统基础路径） */
  pathEnv: string;
  /** 工作目录（缺省用户主目录） */
  workingDirectory?: string;
  /** 日志文件绝对路径（macOS/Windows 重定向） */
  logFile?: string;
  /** Windows 隐藏启动包装脚本绝对路径 */
  windowsWrapperFile?: string;
}

export type RemoteShellFamily = 'POSIX' | 'CMD' | 'PowerShell';

export type RemoteOs = 'linux' | 'macos' | 'windows';

export interface ProbeResult {
  os: RemoteOs;
  shell: RemoteShellFamily;
  /** 形如 `v20.11.1`（无 Node 时缺省） */
  nodeVersion?: string;
  nodeMissing: boolean;
  nodeVersionTooLow: boolean;
  npmAvailable: boolean;
  /** P1 原始输出（排障用，不含敏感信息） */
  raw?: { os: string; node: string; npm: string };
}

export interface ParsedTarget {
  /** 原样传给 `ssh`（白名单校验后） */
  target: string;
  /** 展示名（用户输出用） */
  display: string;
  user?: string;
  host: string;
}
