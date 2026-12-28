import { exec } from 'child_process';
import { promisify } from 'util';
import {
  DynamicHarnessRegistry,
  dynamicHarnessRegistry,
  runProbeCommandDetailed,
  type HarnessSpec,
} from './specs.js';
import { logger as rootLogger } from '../observability/logger.js';
import { resolveExecutableNoShell } from '../executable-resolver.js';

const execAsync = promisify(exec);
const logger = rootLogger.child({ component: 'acp-detector' });

interface AcpServerInfo {
  type: string;
  available: boolean;
  version?: string;
}

const BUILTIN_SERVER_TYPES = new Set([
  'opencode',
  'github_copilot',
  'claude_code',
  'gemini_cli',
  'codex',
  'mimo_code',
  'kimi_code',
  'deepseek_harness',
]);

export class AcpDetector {
  constructor(private readonly registry: DynamicHarnessRegistry = dynamicHarnessRegistry) {}

  async detect(): Promise<AcpServerInfo[]> {
    const [opencode, copilot, claudeCode, geminiCli, codex, mimoCode, kimiCode, deepseekHarness] = await Promise.all([
      this.detectOpenCode(),
      this.detectGitHubCopilot(),
      this.detectClaudeCode(),
      this.detectGeminiCli(),
      this.detectCodex(),
      this.detectMiMoCode(),
      this.detectKimiCode(),
      this.detectDeepseekHarness(),
    ]);
    const builtin = [opencode, copilot, claudeCode, geminiCli, codex, mimoCode, kimiCode, deepseekHarness];
    // 动态项并行探测；与内置 key 冲突时内置优先（保持零回归）。
    const dynamic = this.registry
      .list()
      .filter((spec) => !BUILTIN_SERVER_TYPES.has(spec.key));
    const dynamicResults = await Promise.all(dynamic.map((spec) => this.detectDynamic(spec)));
    return [...builtin, ...dynamicResults];
  }

  /** 动态 Harness 探测：优先 probeCommand；无 probe 时用纯 Node PATH/PATHEXT 解析可执行文件。 */
  private async detectDynamic(spec: HarnessSpec): Promise<AcpServerInfo> {
    if (spec.probeCommand) {
      const result = await runProbeCommandDetailed(spec.probeCommand);
      if (!result.ok) {
        logger.warn(
          {
            component: 'acp-detector',
            event: result.timedOut ? 'harness_probe_timeout' : 'harness_probe_failed',
            key: spec.key,
            probeDurationMs: result.durationMs,
            probeTimeout: result.timedOut,
          },
          'harness probe failed',
        );
        return { type: spec.key, available: false };
      }
      return { type: spec.key, available: true, version: this.parseVersion(result.stdout ?? '') };
    }
    const targetCommand =
      spec.protocolMode === 'PTY_CLI' ? (spec.ptyCliCommand[0] ?? '') : spec.command;
    const startedAt = Date.now();
    const resolved = await resolveExecutableNoShell(targetCommand);
    if (!resolved.available) {
      logger.warn(
        {
          component: 'acp-detector',
          event: 'harness_probe_failed',
          key: spec.key,
          probeDurationMs: Date.now() - startedAt,
          probeTimeout: false,
        },
        'harness probe failed',
      );
      return { type: spec.key, available: false };
    }
    return { type: spec.key, available: true, version: 'unknown' };
  }

  private async detectOpenCode(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('opencode -v');
      const version = this.parseVersion(stdout);
      return { type: 'opencode', available: true, version };
    } catch {
      return { type: 'opencode', available: false };
    }
  }

  private async detectGitHubCopilot(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('copilot --version');
      const version = this.parseVersion(stdout);
      return { type: 'github_copilot', available: true, version };
    } catch {
      return { type: 'github_copilot', available: false };
    }
  }

  private async detectClaudeCode(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('claude-agent-acp --version');
      const version = this.parseVersion(stdout);
      return { type: 'claude_code', available: true, version };
    } catch {
      return { type: 'claude_code', available: false };
    }
  }

  private async detectGeminiCli(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('gemini --version');
      const version = this.parseVersion(stdout);
      return { type: 'gemini_cli', available: true, version };
    } catch {
      return { type: 'gemini_cli', available: false };
    }
  }

  private async detectCodex(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('codex-acp --version');
      const version = this.parseVersion(stdout);
      return { type: 'codex', available: true, version };
    } catch {
      return { type: 'codex', available: false };
    }
  }

  private async detectMiMoCode(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('mimo --version');
      const version = this.parseVersion(stdout);
      return { type: 'mimo_code', available: true, version };
    } catch {
      return { type: 'mimo_code', available: false };
    }
  }

  private async detectKimiCode(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('kimi --version');
      const version = this.parseVersion(stdout);
      return { type: 'kimi_code', available: true, version };
    } catch {
      return { type: 'kimi_code', available: false };
    }
  }

  /** DeepSeek Harness：`dsh --version` 输出纯版本号（预发布段如 `0.1.2-alpha.2` 保留）。 */
  private async detectDeepseekHarness(): Promise<AcpServerInfo> {
    try {
      const { stdout } = await execAsync('dsh --version');
      const version = this.parseVersion(stdout);
      return { type: 'deepseek_harness', available: true, version };
    } catch {
      return { type: 'deepseek_harness', available: false };
    }
  }

  getSpawnerConfig(serverType: string): { command: string; args: string[] } {
    const dynamic = this.registry.get(serverType);
    if (dynamic) {
      return { command: dynamic.command, args: [...dynamic.args] };
    }
    switch (serverType) {
      case 'github_copilot':
        return { command: 'copilot', args: ['--acp', '--stdio'] };
      case 'claude_code':
        return { command: 'claude-agent-acp', args: [] };
      case 'gemini_cli':
        return { command: 'gemini', args: ['--acp'] };
      case 'codex':
        return { command: 'codex-acp', args: [] };
      case 'mimo_code':
        return { command: 'mimo', args: ['acp'] };
      case 'kimi_code':
        return { command: 'kimi', args: ['acp'] };
      case 'deepseek_harness':
        return { command: 'dsh', args: ['--profile', 'acp'] };
      case 'opencode':
      default:
        return { command: 'opencode', args: ['acp'] };
    }
  }

  private parseVersion(output: string): string {
    // 预发布段保留（如 dsh 的 `0.1.2-alpha.2`）。
    const match = output.match(/(\d+\.\d+\.\d+(?:-[\w.]+)?)/);
    return match ? match[1] : 'unknown';
  }
}

export const acpDetector = new AcpDetector();