import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForHealthy, type HealthCheckOptions } from './health.js';

function writeStatus(file: string, state: string, errorCode?: string, pid?: number): void {
  writeFileSync(
    file,
    JSON.stringify({ schemaVersion: 1, state, ...(errorCode ? { errorCode } : {}), ...(pid ? { pid } : {}) }),
    'utf-8',
  );
}

describe('健康校验状态机（T-SVC6）', () => {
  let dir: string;
  let statusFile: string;
  let pidFile: string;
  let clock: number;
  let iterations: number;

  const baseOptions = (): HealthCheckOptions => ({
    statusFile,
    pidFile,
    timeoutMs: 5_000,
    intervalMs: 100,
    startupGraceMs: 200,
    isPidAlive: () => true,
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
      iterations += 1;
    },
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zag-health-'));
    statusFile = join(dir, 'daemon-status.json');
    pidFile = join(dir, 'agent-gear.pid');
    writeFileSync(pidFile, String(process.pid), 'utf-8');
    clock = 0;
    iterations = 0;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('connected（归属当前 PID）→ 成功（0）', async () => {
    writeStatus(statusFile, 'connected', undefined, process.pid);
    const result = await waitForHealthy(baseOptions());
    expect(result.ok).toBe(true);
  });

  it('残留 connected（pid 不匹配）不得冒充健康，最终超时', async () => {
    // 旧状态属于其它 PID（如上一次守护），当前 PID 文件指向本进程
    writeStatus(statusFile, 'connected', undefined, process.pid + 1);
    const result = await waitForHealthy({ ...baseOptions(), timeoutMs: 1_000, startupGraceMs: 0 });
    expect(result).toMatchObject({ ok: false, code: 'HEALTH_CHECK_TIMEOUT' });
  });

  it('慢启动：PID 文件尚未写入时先等待宽限，不立即判失败', async () => {
    let ticks = 0;
    const result = await waitForHealthy({
      ...baseOptions(),
      startupGraceMs: 300,
      isPidAlive: () => true,
      sleep: async (ms) => {
        ticks += 1;
        clock += ms;
        // 第二个轮询后守护才写出 PID 与 connected
        if (ticks === 3) {
          writeFileSync(pidFile, String(process.pid), 'utf-8');
          writeStatus(statusFile, 'connected', undefined, process.pid);
        }
      },
    });
    expect(ticks).toBeGreaterThanOrEqual(3);
    expect(result.ok).toBe(true);
  });

  it('INVALID_KEY → 退出码 7，且先于超时返回', async () => {
    writeStatus(statusFile, 'error', 'INVALID_KEY');
    const result = await waitForHealthy(baseOptions());
    expect(result).toMatchObject({ ok: false, code: 'INVALID_KEY', exitCode: 7 });
    expect(clock).toBeLessThan(5_000);
  });

  it('VERSION_MISMATCH → 退出码 2', async () => {
    writeStatus(statusFile, 'error', 'VERSION_MISMATCH');
    const result = await waitForHealthy(baseOptions());
    expect(result).toMatchObject({ ok: false, exitCode: 2 });
  });

  it('超时 → HEALTH_CHECK_TIMEOUT 退出码 6（PID 存活不冒充健康）', async () => {
    writeStatus(statusFile, 'connecting');
    const result = await waitForHealthy(baseOptions());
    expect(result).toMatchObject({ ok: false, code: 'HEALTH_CHECK_TIMEOUT', exitCode: 6 });
  });

  it('启动宽限后 PID 仍不存活 → SERVICE_START_FAILED（3）', async () => {
    const result = await waitForHealthy({ ...baseOptions(), isPidAlive: () => false });
    expect(result).toMatchObject({ ok: false, code: 'SERVICE_START_FAILED', exitCode: 3 });
  });

  it('状态文件损坏按未连接处理（不崩溃）', async () => {
    writeFileSync(statusFile, 'broken', 'utf-8');
    const result = await waitForHealthy({ ...baseOptions(), timeoutMs: 300 });
    expect(result).toMatchObject({ ok: false, code: 'HEALTH_CHECK_TIMEOUT' });
  });
});
