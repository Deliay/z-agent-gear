import pino from 'pino';
import { createLogger, type ObservationLogger } from '../observability/logger.js';

/**
 * `service` / `ssh-bootstrap` 的结构化运维日志（**stderr**，单行 pino JSON）。
 *
 * 与用户可见 stdout 文本严格分离（契约 `agent-gear-cli.md` §1.1/§1.3）：
 * - stdout：人读结果（安装成功、阶段进度、logs 内容）；
 * - stderr：pino JSON，错误带 `err.code`，供脚本/排障消费。
 *
 * 复用 vendored `createLogger` 的字段字典/脱敏名单（Key/resumeToken 纵深防御），
 * 仅把 destination 指向 fd 2。
 */
export function createServiceLogger(component: string): ObservationLogger {
  return createLogger({
    component,
    destination: pino.destination({ dest: 2, sync: true }),
  });
}

export const serviceLogger = createServiceLogger('service');
export const sshBootstrapLogger = createServiceLogger('ssh-bootstrap');
export const daemonStatusLogger = createServiceLogger('daemon-status');
