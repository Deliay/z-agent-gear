import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
import { execFileRunner } from '../runner.js';
import { resolvePaths, type RuntimePaths } from '../paths.js';
import { ServiceError } from '../errors.js';
import { buildLaunchHiddenVbs } from '../templates/launch-hidden-vbs.js';
import { buildTaskSchedulerXml, TASK_NAME } from '../templates/task-scheduler-xml.js';
import type { CommandRunner, ServiceAdapter, TemplateInput } from '../types.js';

export interface TaskSchedulerAdapterOptions {
  runner?: CommandRunner;
  paths?: RuntimePaths;
  taskName?: string;
  user?: string;
}

export function createTaskSchedulerAdapter(options: TaskSchedulerAdapterOptions = {}): ServiceAdapter {
  const runner = options.runner ?? execFileRunner;
  const paths = options.paths ?? resolvePaths();
  const taskName = options.taskName ?? TASK_NAME;
  const user = options.user ?? userInfo().username;
  const wrapperPath = paths.windowsWrapperFile;
  const xmlPath = join(paths.runDir, 'agent-gear-task.xml');

  return {
    kind: 'task-scheduler',

    async isInstalled(): Promise<boolean> {
      return existsSync(xmlPath);
    },

    async isRunning(): Promise<boolean> {
      const result = await runner('schtasks', ['/Query', '/TN', taskName, '/FO', 'LIST']);
      return result.code === 0 && /Status:\s*Running|状态:\s*正在运行/i.test(result.stdout);
    },

    async register(input: TemplateInput): Promise<void> {
      mkdirSync(dirname(wrapperPath), { recursive: true });
      mkdirSync(dirname(xmlPath), { recursive: true });
      // 1) 隐藏启动包装（内嵌 node/entry/日志绝对路径 + --service-managed）
      writeFileSync(wrapperPath, buildLaunchHiddenVbs({
        nodePath: input.nodePath,
        entryPath: input.entryPath,
        logFile: input.logFile ?? paths.logFile,
      }), { encoding: 'utf-8', mode: 0o600 });
      // 2) 任务 XML（声明与字节编码同为 UTF-8；覆盖注册幂等）
      writeFileSync(xmlPath, buildTaskSchedulerXml({ wrapperPath, userId: user }), { encoding: 'utf-8', mode: 0o600 });
      const create = await runner('schtasks', ['/Create', '/TN', taskName, '/XML', xmlPath, '/F']);
      if (create.code !== 0) {
        throw new ServiceError(
          'SERVICE_INSTALL_FAILED',
          `schtasks /Create failed (exit ${create.code}): ${(create.stderr || create.stdout).trim()}`,
          'Check Task Scheduler permissions and the generated XML, then retry.',
        );
      }
      // 不在此 /Run：立即启动由 start() 负责（--no-start 仅注册）。
    },

    async unregister(): Promise<void> {
      const remove = await runner('schtasks', ['/Delete', '/TN', taskName, '/F']);
      if (
        remove.code !== 0 &&
        existsSync(xmlPath) &&
        !/cannot find|not found|does not exist|no such/i.test(remove.stderr + remove.stdout)
      ) {
        throw new ServiceError(
          'SERVICE_INSTALL_FAILED',
          `schtasks /Delete failed (exit ${remove.code}): ${(remove.stderr || remove.stdout).trim()}`,
          'Delete the AgentGearController task manually (schtasks /Delete /TN AgentGearController /F) and retry.',
        );
      }
      if (existsSync(wrapperPath)) unlinkSync(wrapperPath);
      if (existsSync(xmlPath)) unlinkSync(xmlPath);
    },

    async start(): Promise<void> {
      const run = await runner('schtasks', ['/Run', '/TN', taskName]);
      if (run.code !== 0) {
        throw new ServiceError(
          'SERVICE_START_FAILED',
          `schtasks /Run failed (exit ${run.code}): ${(run.stderr || run.stdout).trim()}`,
          'Check Task Scheduler state, then retry.',
        );
      }
    },

    async stop(): Promise<void> {
      await runner('schtasks', ['/End', '/TN', taskName]);
    },
  };
}
