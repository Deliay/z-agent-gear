import type { ServiceAdapter, SupportedPlatform } from '../types.js';
import { ServiceError } from '../errors.js';
import { createLaunchdAdapter, type LaunchdAdapterOptions } from './launchd.js';
import { createSystemdAdapter, type SystemdAdapterOptions } from './systemd.js';
import { createTaskSchedulerAdapter, type TaskSchedulerAdapterOptions } from './task-scheduler.js';

export { createLaunchdAdapter } from './launchd.js';
export { createSystemdAdapter } from './systemd.js';
export { createTaskSchedulerAdapter } from './task-scheduler.js';

export type AdapterOptions = SystemdAdapterOptions & LaunchdAdapterOptions & TaskSchedulerAdapterOptions;

export function normalizePlatform(platformName: string = process.platform): SupportedPlatform {
  if (platformName === 'linux' || platformName === 'darwin' || platformName === 'win32') {
    return platformName;
  }
  throw new ServiceError(
    'UNSUPPORTED_PLATFORM',
    `Unsupported platform: ${platformName}`,
    'agent-gear service supports Linux, macOS and Windows only.',
  );
}

export function createServiceAdapter(
  platformName: string = process.platform,
  options: AdapterOptions = {},
): ServiceAdapter {
  switch (normalizePlatform(platformName)) {
    case 'linux':
      return createSystemdAdapter(options);
    case 'darwin':
      return createLaunchdAdapter(options);
    case 'win32':
      return createTaskSchedulerAdapter(options);
  }
}
