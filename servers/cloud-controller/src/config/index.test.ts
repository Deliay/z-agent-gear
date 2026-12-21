import { describe, it, expect } from 'vitest';
import { loadConfig, assertRuntimeConfig } from './index.js';

describe('cloud-controller config', () => {
  it('applies defaults and parses numbers/booleans', () => {
    const cfg = loadConfig({} as NodeJS.ProcessEnv);
    expect(cfg.port).toBe(4003);
    expect(cfg.mongodbUri).toBe('mongodb://localhost:27017/agent-gear');
    expect(cfg.connectTimeoutMs).toBe(300000);
    expect(cfg.k8sEnabled).toBe(true);
    expect(cfg.runtimeClassName).toBe('sysbox-runc');
    expect(cfg.workloadInitTimeoutMs).toBe(300000);
    expect(cfg.workloadPostBudgetMs).toBe(90000);
    expect(cfg.workloadLogMaxBytes).toBe(262144);
    // 云电脑 Job 临时存储默认 10Gi
    expect(cfg.jobEphemeralStorage).toBe('10Gi');
  });

  it('reads JOB_EPHEMERAL_STORAGE override from env', () => {
    const cfg = loadConfig({ JOB_EPHEMERAL_STORAGE: '5Gi' } as NodeJS.ProcessEnv);
    expect(cfg.jobEphemeralStorage).toBe('5Gi');

    // 空值回退默认值
    expect(
      loadConfig({ JOB_EPHEMERAL_STORAGE: '   ' } as NodeJS.ProcessEnv).jobEphemeralStorage,
    ).toBe('10Gi');
  });

  it('reads workload overrides from env', () => {
    const cfg = loadConfig({
      WORKLOAD_INIT_TIMEOUT_MS: '1000',
      WORKLOAD_POST_BUDGET_MS: '2000',
      WORKLOAD_LOG_MAX_BYTES: '4096',
    } as NodeJS.ProcessEnv);
    expect(cfg.workloadInitTimeoutMs).toBe(1000);
    expect(cfg.workloadPostBudgetMs).toBe(2000);
    expect(cfg.workloadLogMaxBytes).toBe(4096);
  });

  it('fails fast on invalid workload numeric config (裁决 15)', () => {
    const invalid = ['not-a-number', '0', '-1', '1.5', ''];
    for (const value of invalid) {
      // 空字符串视为未提供（取默认），其余非法值 fail-fast
      if (value === '') {
        expect(loadConfig({ WORKLOAD_INIT_TIMEOUT_MS: value } as NodeJS.ProcessEnv).workloadInitTimeoutMs).toBe(300000);
        continue;
      }
      expect(
        () => loadConfig({ WORKLOAD_INIT_TIMEOUT_MS: value } as NodeJS.ProcessEnv),
        `WORKLOAD_INIT_TIMEOUT_MS=${value}`,
      ).toThrow(/WORKLOAD_INIT_TIMEOUT_MS/);
    }
    expect(() =>
      loadConfig({ WORKLOAD_POST_BUDGET_MS: 'abc' } as NodeJS.ProcessEnv),
    ).toThrow(/WORKLOAD_POST_BUDGET_MS/);
    expect(() => loadConfig({ WORKLOAD_LOG_MAX_BYTES: '0' } as NodeJS.ProcessEnv)).toThrow(
      /WORKLOAD_LOG_MAX_BYTES/,
    );
  });

  it('reads overrides from env', () => {
    const cfg = loadConfig({
      PORT: '10004',
      MONGODB_URI: 'mongodb://mongo:27017/ag',
      INTERNAL_API_TOKEN: 'tok',
      K8S_NAMESPACE: 'zag-cloud',
      WORKER_IMAGE: 'worker:1',
      PUBLIC_WS_ENDPOINT: 'cc.example.com',
      CONNECT_TIMEOUT_MS: '1000',
      K8S_ENABLED: 'false',
      RUNTIME_CLASS_NAME: 'runc',
    } as NodeJS.ProcessEnv);
    expect(cfg).toMatchObject({
      port: 10004,
      mongodbUri: 'mongodb://mongo:27017/ag',
      internalApiToken: 'tok',
      k8sNamespace: 'zag-cloud',
      workerImage: 'worker:1',
      publicWsEndpoint: 'cc.example.com',
      connectTimeoutMs: 1000,
      k8sEnabled: false,
      runtimeClassName: 'runc',
    });
  });

  it('parses K8S_ENABLED=1 as true and invalid numbers as defaults', () => {
    const cfg = loadConfig({ K8S_ENABLED: '1', PORT: 'not-a-number' } as NodeJS.ProcessEnv);
    expect(cfg.k8sEnabled).toBe(true);
    expect(cfg.port).toBe(4003);
  });

  it('assertRuntimeConfig fails fast on missing required values', () => {
    const missing = loadConfig({} as NodeJS.ProcessEnv);
    expect(() => assertRuntimeConfig(missing)).toThrow(/INTERNAL_API_TOKEN/);

    const ok = loadConfig({
      INTERNAL_API_TOKEN: 'a-strong-internal-token-0123456789',
      K8S_NAMESPACE: 'zag-cloud',
      WORKER_IMAGE: 'worker:1',
      PUBLIC_WS_ENDPOINT: 'cc.example.com',
    } as NodeJS.ProcessEnv);
    expect(() => assertRuntimeConfig(ok)).not.toThrow();
  });

  it('assertRuntimeConfig rejects short and known-example internal tokens (问题 10)', () => {
    const base = {
      K8S_NAMESPACE: 'zag-cloud',
      WORKER_IMAGE: 'worker:1',
      PUBLIC_WS_ENDPOINT: 'cc.example.com',
    } as NodeJS.ProcessEnv;

    const short = loadConfig({ ...base, INTERNAL_API_TOKEN: 'short' } as NodeJS.ProcessEnv);
    expect(() => assertRuntimeConfig(short)).toThrow(/at least/);

    const example = loadConfig({
      ...base,
      INTERNAL_API_TOKEN: 'change-me-internal-token',
    } as NodeJS.ProcessEnv);
    expect(() => assertRuntimeConfig(example)).toThrow(/example\/default/);
  });

  it('parses callback outbox config defaults, overrides and fails fast on invalid values', () => {
    const defaults = loadConfig({} as NodeJS.ProcessEnv);
    expect(defaults.callbackPollIntervalMs).toBe(2000);
    expect(defaults.callbackLeaseMs).toBe(30000);
    expect(defaults.callbackMaxAttempts).toBe(60);
    expect(defaults.callbackBackoffMaxMs).toBe(60000);

    const overrides = loadConfig({
      CLOUD_CALLBACK_POLL_INTERVAL_MS: '1500',
      CLOUD_CALLBACK_LEASE_MS: '12000',
      CLOUD_CALLBACK_MAX_ATTEMPTS: '7',
      CLOUD_CALLBACK_BACKOFF_MAX_MS: '45000',
    } as NodeJS.ProcessEnv);
    expect(overrides.callbackPollIntervalMs).toBe(1500);
    expect(overrides.callbackLeaseMs).toBe(12000);
    expect(overrides.callbackMaxAttempts).toBe(7);
    expect(overrides.callbackBackoffMaxMs).toBe(45000);

    const envs = [
      'CLOUD_CALLBACK_POLL_INTERVAL_MS',
      'CLOUD_CALLBACK_LEASE_MS',
      'CLOUD_CALLBACK_MAX_ATTEMPTS',
      'CLOUD_CALLBACK_BACKOFF_MAX_MS',
    ];
    for (const envName of envs) {
      for (const invalid of ['abc', '0', '-1', '1.5']) {
        expect(
          () => loadConfig({ [envName]: invalid } as NodeJS.ProcessEnv),
          `${envName}=${invalid}`,
        ).toThrow(new RegExp(envName));
      }
      const fieldByEnv: Record<string, keyof ReturnType<typeof loadConfig>> = {
        CLOUD_CALLBACK_POLL_INTERVAL_MS: 'callbackPollIntervalMs',
        CLOUD_CALLBACK_LEASE_MS: 'callbackLeaseMs',
        CLOUD_CALLBACK_MAX_ATTEMPTS: 'callbackMaxAttempts',
        CLOUD_CALLBACK_BACKOFF_MAX_MS: 'callbackBackoffMaxMs',
      };
      const blank = loadConfig({ [envName]: '   ' } as NodeJS.ProcessEnv);
      expect(blank[fieldByEnv[envName]!]).toBeTruthy();
    }
  });

  it('assertRuntimeConfig rejects case/whitespace variants of known-example tokens (建议 C)', () => {
    const base = {
      K8S_NAMESPACE: 'zag-cloud',
      WORKER_IMAGE: 'worker:1',
      PUBLIC_WS_ENDPOINT: 'cc.example.com',
    } as NodeJS.ProcessEnv;

    const variants = [
      'CHANGE-ME-INTERNAL-TOKEN',
      '  change-me-internal-token  ',
      'Change-Me-Internal-Token',
      'change -me-internal-token',
    ];
    for (const token of variants) {
      const cfg = loadConfig({ ...base, INTERNAL_API_TOKEN: token } as NodeJS.ProcessEnv);
      expect(() => assertRuntimeConfig(cfg), `token=${JSON.stringify(token)}`).toThrow(
        /example\/default/,
      );
    }
  });
});
