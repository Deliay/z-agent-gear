import type { CommandOptions, CommandResult, CommandRunner } from './types.js';

/**
 * 默认外部命令执行器：`execFile` 参数数组直传（**禁止 `shell: true`**）。
 * stdin 可选（`--key-stdin` / 安装脚本 / 纯 Key 通道）。
 */
export const execFileRunner: CommandRunner = async (
  file: string,
  args: string[],
  options: CommandOptions = {},
): Promise<CommandResult> => {
  const { execFile } = await import('node:child_process');
  return new Promise((resolveResult) => {
    const child = execFile(
      file,
      args,
      { timeout: options.timeout ?? 30_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const rawCode = (error as NodeJS.ErrnoException & { code?: unknown } | null)?.code;
        const code = typeof rawCode === 'number' ? rawCode : error ? 1 : 0;
        resolveResult({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
    if (child.stdin) {
      if (options.input !== undefined) {
        child.stdin.write(options.input);
      }
      // 未显式提供 stdin 时也要关闭管道：否则远端 `ssh`/脚本读取 fd 0 会永久阻塞。
      child.stdin.end();
    }
  });
};
