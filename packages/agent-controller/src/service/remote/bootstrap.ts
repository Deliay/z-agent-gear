import { ServiceError, isServiceError, exitCodeFor, type ServiceErrorCode } from '../errors.js';
import type { CommandRunner } from '../types.js';
import { defaultServiceIO, type ServiceIO } from '../install.js';
import { parseTarget } from './target.js';
import { probeRemote } from './probe.js';
import { buildInstallScript, buildRemoteServiceInstallCommand, parseEntryFromOutput } from './scripts.js';
import { sshExec } from './transport.js';
import { execFileRunner } from '../runner.js';
import { sshBootstrapLogger } from '../logger.js';

export interface SshBootstrapOptions {
  target: string;
  port?: number;
  identity?: string;
  server: string;
  /** 已解析的 Key（`--key` 或 stdin） */
  key?: string;
  name?: string;
  installNode?: boolean;
  runner?: CommandRunner;
  io?: ServiceIO;
  /** 覆盖探针（测试） */
  probe?: typeof probeRemote;
}

const STAGE_LABEL: Record<string, string> = {
  probe: '探测',
  install: '安装',
  config: '配置',
  start: '启动',
  health: '校验',
};

function fail(io: ServiceIO, stage: keyof typeof STAGE_LABEL, code: ServiceErrorCode, message: string, hint?: string): number {
  // 契约 §1.3：错误码进 stderr 结构化日志 err.code；默认 IO 不再输出非 JSON 行。
  sshBootstrapLogger.error(
    { event: 'ssh_bootstrap_failed', stage, code, ...(hint ? { hint } : {}) },
    `[${code}] 阶段：${STAGE_LABEL[stage]} - ${message}`,
  );
  if (io !== defaultServiceIO) {
    io.stderr(`[${code}] 阶段：${STAGE_LABEL[stage]} - ${message}`);
    if (hint) io.stderr(hint);
  }
  return exitCodeFor(code);
}

/**
 * `ssh-bootstrap` 三段协议编排（契约 §3.2）。
 *
 * 每次 ssh 均为独立调用；P2a 脚本零敏感；P2b 纯 Key 走该次 ssh stdin。
 */
export async function runSshBootstrap(options: SshBootstrapOptions): Promise<number> {
  const io = options.io ?? defaultServiceIO;
  const runner = options.runner ?? execFileRunner;

  try {
    // 0) 目标白名单（违规不 spawn ssh）
    const target = parseTarget(options.target);
    if (!options.key) {
      return fail(io, 'config', 'CONFIG_WRITE_FAILED', '缺少 Key（--key 或 --key-stdin）。', '传入 Key 后重试。');
    }

    // 1) P1 探测
    io.stdout('阶段：探测远端环境…');
    const probe = await (options.probe ?? probeRemote)({
      target,
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(options.identity ? { identity: options.identity } : {}),
      runner,
    });

    if (probe.nodeVersionTooLow) {
      return fail(io, 'probe', 'NODE_VERSION_TOO_LOW', `远端 Node ${probe.nodeVersion ?? ''} 低于 20。`, '升级远端 Node.js 至 20+ 后重试。');
    }
    if (probe.nodeMissing && !options.installNode) {
      return fail(
        io,
        'probe',
        'NODE_MISSING',
        '远端未检测到 Node.js。',
        '先在远端安装 Node.js >= 20（https://nodejs.org），或加 --install-node 自动安装后重试。',
      );
    }

    // 2) P2a 安装（无敏感信息）
    io.stdout(`阶段：安装 agent-gear（${probe.shell}）…`);
    const script = buildInstallScript(probe.shell, { installNode: options.installNode === true });
    const stdinCommand =
      probe.shell === 'PowerShell'
        ? ['powershell', '-NoProfile', '-NonInteractive', '-Command', '-']
        : ['sh', '-s'];
    const installResult = await sshExec({
      target,
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(options.identity ? { identity: options.identity } : {}),
      ...(script.argv ? { remoteCommand: script.argv } : { remoteCommand: stdinCommand }),
      ...(script.script !== undefined ? { input: script.script } : {}),
      runner,
      timeoutMs: 600_000,
    });
    if (installResult.code !== 0) {
      return fail(
        io,
        'install',
        'REMOTE_INSTALL_FAILED',
        `远端安装脚本失败（exit ${installResult.code}）。`,
        installResult.stderr.trim() || '检查远端 npm 权限/网络后重试。',
      );
    }
    const entry = parseEntryFromOutput(installResult.stdout);
    if (!entry) {
      return fail(
        io,
        'install',
        'REMOTE_INSTALL_FAILED',
        '未能从远端安装输出解析稳定入口（ZAG_ENTRY）。',
        '检查远端 npm 全局安装是否成功（npm i -g agent-gear@latest）。',
      );
    }

    // 若本次为 --install-node，重新探测确认远端 Node 已可用。
    if (probe.nodeMissing && options.installNode) {
      const reprobe = await (options.probe ?? probeRemote)({
        target,
        ...(options.port !== undefined ? { port: options.port } : {}),
        ...(options.identity ? { identity: options.identity } : {}),
        runner,
      });
      if (reprobe.nodeMissing) {
        return fail(io, 'probe', 'NODE_MISSING', '自动安装 Node 后仍未检测到远端 Node。', '按 https://nodejs.org 手动安装后重试。');
      }
      if (reprobe.nodeVersionTooLow) {
        return fail(io, 'probe', 'NODE_VERSION_TOO_LOW', '远端 Node 版本仍低于 20。', '升级远端 Node.js 至 20+ 后重试。');
      }
    }

    // 3) P2b 配置与守护注册（Key 专属通道）
    io.stdout('阶段：写入配置并注册守护进程…');
    const command = buildRemoteServiceInstallCommand({
      shell: probe.shell,
      nodePath: entry.node,
      entryPath: entry.entry,
      server: options.server,
      ...(options.name ? { name: options.name } : {}),
    });
    const keyInput = options.key.endsWith('\n') ? options.key : `${options.key}\n`;
    const install = await sshExec({
      target,
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(options.identity ? { identity: options.identity } : {}),
      remoteCommand: [command],
      input: keyInput,
      runner,
      timeoutMs: 180_000,
    });
    if (install.code !== 0) {
      if (install.code === 7) {
        return fail(io, 'config', 'INVALID_KEY', '服务端拒绝了该接入 Key。', '在 Web 端重新生成 Key 后重试。');
      }
      if (install.code === 6) {
        return fail(io, 'health', 'HEALTH_CHECK_TIMEOUT', '远端守护健康校验超时。', '检查远端网络与 --server 端点，然后重跑同一命令（幂等）。');
      }
      if (install.code === 2) {
        return fail(io, 'probe', 'NODE_VERSION_TOO_LOW', '远端 Node 版本不满足要求。', '升级远端 Node.js 至 20+ 后重试。');
      }
      if (install.code === 3) {
        const code: ServiceErrorCode = /SERVICE_START_FAILED/.test(install.stderr)
          ? 'SERVICE_START_FAILED'
          : /CONFIG_WRITE_FAILED/.test(install.stderr)
            ? 'CONFIG_WRITE_FAILED'
            : 'SERVICE_INSTALL_FAILED';
        return fail(io, code === 'CONFIG_WRITE_FAILED' ? 'config' : code === 'SERVICE_START_FAILED' ? 'start' : 'install', code, '远端守护注册/启动失败。', install.stderr.trim());
      }
      return fail(io, 'install', 'REMOTE_INSTALL_FAILED', `远端 service install 失败（exit ${install.code}）。`, install.stderr.trim());
    }

    sshBootstrapLogger.info(
      { event: 'ssh_bootstrap', result: 'success', shell: probe.shell, os: probe.os },
      'ssh bootstrap succeeded',
    );
    io.stdout(`已上线：远端 ${target.display} 已完成安装、绑定、守护注册并通过健康校验。`);
    return 0;
  } catch (error) {
    const code = isServiceError(error) ? error.code : 'REMOTE_INSTALL_FAILED';
    const exitCode = isServiceError(error) ? error.exitCode : exitCodeFor('REMOTE_INSTALL_FAILED');
    sshBootstrapLogger.error(
      { event: 'ssh_bootstrap_failed', code, err: error },
      `[${code}] ${error instanceof Error ? error.message : String(error)}`,
    );
    if (io !== defaultServiceIO) {
      if (isServiceError(error)) {
        io.stderr(`[${error.code}] ${error.message}`);
        if (error.hint) io.stderr(error.hint);
      } else {
        io.stderr(`[REMOTE_INSTALL_FAILED] ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return exitCode;
  }
}
