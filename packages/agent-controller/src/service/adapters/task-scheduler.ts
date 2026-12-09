import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
import { execFileRunner } from '../runner.js';
import { resolvePaths, type RuntimePaths } from '../paths.js';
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
      // 2) 任务 XML（覆盖注册，幂等）
      writeFileSync(xmlPath, buildTaskSchedulerXml({ wrapperPath, userId: user }), { encoding: 'utf-8', mode: 0o600 });
      const create = await runner('schtasks', ['/Create', '/TN', taskName, '/XML', xmlPath, '/F']);
      if (create.code !== 0) {
        throw new Error(`schtasks /Create failed: ${create.stderr || create.stdout}`);
      }
      await runner('schtasks', ['/Run', '/TN', taskName]);
    },

    async unregister(): Promise<void> {
      await runner('schtasks', ['/Delete', '/TN', taskName, '/F']);
      if (existsSync(wrapperPath)) unlinkSync(wrapperPath);
      if (existsSync(xmlPath)) unlinkSync(xmlPath);
    },

    async start(): Promise<void> {
      await runner('schtasks', ['/Run', '/TN', taskName]);
    },

    async stop(): Promise<void> {
      await runner('schtasks', ['/End', '/TN', taskName]);
    },
  };
}
