import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CloudControllerClient,
  ControlPlaneUnavailableError,
  CONTROL_PLANE_UNAVAILABLE,
  mapCloudContainer,
  toInternalPurpose,
} from './cloud-controller-client';

const OPTS = { baseUrl: 'http://cloud-controller:4003', token: 'internal-secret', timeoutMs: 5000 };

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'Content-Type': 'application/json' },
  });
}

function authHeader(init: RequestInit | undefined): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

describe('CloudControllerClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('list', () => {
    it('calls the internal API with the bearer token and maps lowercase enums to GraphQL enums', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse([
          {
            id: 'c1',
            name: 'zag-worker-abc123',
            status: 'online',
            purpose: 'idle',
            refId: null,
            createdAt: '2026-10-14T00:00:00.000Z',
            connectedAt: '2026-10-14T00:01:00.000Z',
            exitedAt: null,
            exitReason: null,
            workloadIds: ['w1', 'w2'],
            currentWorkloadName: null,
          },
        ]),
      );

      const client = new CloudControllerClient(OPTS);
      const result = await client.list();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://cloud-controller:4003/internal/containers');
      expect(authHeader(init)).toBe('Bearer internal-secret');
      expect(init.signal).toBeInstanceOf(AbortSignal);

      expect(result).toEqual([
        {
          id: 'c1',
          name: 'zag-worker-abc123',
          status: 'ONLINE',
          purpose: 'IDLE',
          refId: null,
          createdAt: '2026-10-14T00:00:00.000Z',
          connectedAt: '2026-10-14T00:01:00.000Z',
          exitedAt: null,
          exitReason: null,
          workloadIds: ['w1', 'w2'],
          currentWorkloadName: null,
          billingAccountId: null,
          billingStartedAt: null,
          specId: null,
          specName: null,
          specCpu: null,
          specMemoryGi: null,
          specEphemeralStorageGi: null,
          installedWorkloads: [],
          containerKey: null,
          image: null,
        },
      ]);
    });

    it('maps harness to HARNESS instead of falling back to IDLE (list path)', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse([
          {
            id: 'ch1',
            name: 'zag-worker-harness',
            status: 'online',
            purpose: 'harness',
            refId: null,
            createdAt: '2026-10-14T00:00:00.000Z',
            connectedAt: '2026-10-14T00:01:00.000Z',
            exitedAt: null,
            exitReason: null,
            workloadIds: [],
            currentWorkloadName: null,
          },
        ]),
      );

      const client = new CloudControllerClient(OPTS);
      const [mapped] = await client.list();

      expect(mapped?.purpose).toBe('HARNESS');
      expect(mapped?.status).toBe('ONLINE');
    });

    it('throws CONTROL_PLANE_UNAVAILABLE when cloud-controller is unreachable', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const client = new CloudControllerClient(OPTS);

      await expect(client.list()).rejects.toBeInstanceOf(ControlPlaneUnavailableError);
      await expect(client.list()).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
    });

    it('throws CONTROL_PLANE_UNAVAILABLE when the token is not configured', async () => {
      const client = new CloudControllerClient({ baseUrl: 'http://cloud-controller:4003', token: '' });
      await expect(client.list()).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('surfaces non-2xx responses instead of degrading', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: 'unauthorized' }, 401, 'Unauthorized'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.list()).rejects.toThrow('cloud-controller list failed: 401');
    });
  });

  describe('start', () => {
    it('POSTs the lowercase purpose and maps the created container', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(
          {
            id: 'c2',
            name: 'zag-worker-xyz',
            status: 'creating',
            purpose: 'idle',
            refId: null,
            createdAt: '2026-10-14T00:00:00.000Z',
            connectedAt: null,
            exitedAt: null,
            exitReason: null,
          },
          201,
          'Created',
        ),
      );

      const client = new CloudControllerClient(OPTS);
      const created = await client.start('IDLE');

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://cloud-controller:4003/internal/containers');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ purpose: 'idle', workloadIds: [] });
      expect(created.status).toBe('CREATING');
      expect(created.purpose).toBe('IDLE');
    });

    it('T-W7: forwards the selected workloadIds in order (defaults to [])', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ id: 'c4', name: 'n', status: 'creating', purpose: 'idle', createdAt: 'x' }, 201, 'Created'),
      );
      const client = new CloudControllerClient(OPTS);
      await client.start('IDLE', undefined, ['w2', 'w1']);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ purpose: 'idle', workloadIds: ['w2', 'w1'] });
    });

    it('T-W11: posts both the workloadPlan and the derived workloadIds', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ id: 'c5', name: 'n', status: 'creating', purpose: 'idle', createdAt: 'x' }, 201, 'Created'),
      );
      const client = new CloudControllerClient(OPTS);
      const plan = [
        { workloadId: 'w2', params: { version: '20' }, implicit: false },
        { workloadId: 'w1', params: {}, implicit: true },
      ];
      await client.start('IDLE', plan, ['w2', 'w1']);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({
        purpose: 'idle',
        workloadIds: ['w2', 'w1'],
        workloadPlan: plan,
      });
    });

    it('maps ADMIN_TASK to the hyphenated internal purpose', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ id: 'c3', name: 'n', status: 'creating', purpose: 'admin-task', createdAt: 'x' }, 201, 'Created'),
      );
      const client = new CloudControllerClient(OPTS);
      await client.start('ADMIN_TASK');
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ purpose: 'admin-task', workloadIds: [] });
    });

    it('maps HARNESS to harness when starting / converting purposes', async () => {
      expect(toInternalPurpose('HARNESS')).toBe('harness');
      fetchMock.mockResolvedValue(
        jsonResponse(
          { id: 'c6', name: 'n', status: 'creating', purpose: 'harness', createdAt: 'x' },
          201,
          'Created',
        ),
      );
      const client = new CloudControllerClient(OPTS);
      const created = await client.start('HARNESS');
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({
        purpose: 'harness',
        workloadIds: [],
      });
      expect(created.purpose).toBe('HARNESS');
    });

    it('propagates the internal error message on a non-2xx response', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: '该任务类型暂未开放' }, 400, 'Bad Request'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.start('WORKFLOW')).rejects.toThrow('该任务类型暂未开放');
    });

    it('includes both error and message detail on a non-2xx response (问题 22)', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ error: 'JOB_CREATE_FAILED', message: 'quota exceeded for namespace' }, 400, 'Bad Request'),
      );
      const client = new CloudControllerClient(OPTS);
      await expect(client.start('IDLE')).rejects.toThrow('JOB_CREATE_FAILED: quota exceeded for namespace');
    });

    it('falls back to body.message when body.error is absent (问题 22)', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ message: 'only message' }, 500, 'Internal Server Error'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.start('IDLE')).rejects.toThrow('only message');
    });

    it('throws CONTROL_PLANE_UNAVAILABLE when unreachable', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.start('IDLE')).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
    });
  });

  describe('destroy', () => {
    it('DELETEs the container and returns true on success', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ success: true }));
      const client = new CloudControllerClient(OPTS);
      const result = await client.destroy('c1');

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://cloud-controller:4003/internal/containers/c1');
      expect(init.method).toBe('DELETE');
      expect(result).toBe(true);
    });

    it('returns false when the container does not exist (404)', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: 'not found' }, 404, 'Not Found'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.destroy('missing')).resolves.toBe(false);
    });

    it('throws CONTROL_PLANE_UNAVAILABLE when unreachable', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.destroy('c1')).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
    });

    it('P0-1: uses a dedicated timeout longer than the list timeout (covers shutdown grace)', async () => {
      let aborted = false;
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(jsonResponse({ success: true })), 25);
            init.signal?.addEventListener('abort', () => {
              aborted = true;
              clearTimeout(timer);
              reject(new Error('aborted'));
            });
          }),
      );
      // 通用超时 5ms 会中断，销毁专用超时 100ms 覆盖 25ms 的宽限响应
      const client = new CloudControllerClient({ ...OPTS, timeoutMs: 5, destroyTimeoutMs: 100 });
      await expect(client.destroy('c1')).resolves.toBe(true);
      expect(aborted).toBe(false);
    });

    it('P0-1: aborts destroy when it exceeds destroyTimeoutMs', async () => {
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const client = new CloudControllerClient({ ...OPTS, timeoutMs: 5, destroyTimeoutMs: 10 });
      await expect(client.destroy('c1')).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
    });
  });

  describe('mapCloudContainer', () => {
    it('maps a stored Mongo document (Date timestamps + _id)', () => {
      const mapped = mapCloudContainer({
        _id: { toString: () => 'c9' },
        name: 'zag-worker-old',
        status: 'failed',
        purpose: 'admin-task',
        refId: 'task-1',
        createdAt: new Date('2026-10-13T00:00:00.000Z'),
        connectedAt: null,
        exitedAt: new Date('2026-10-13T00:05:00.000Z'),
        exitReason: '回连超时',
        workloadIds: ['w1', 'w2'],
        currentWorkloadName: null,
        billingAccountId: null,
        billingStartedAt: null,
        specId: null,
        specName: null,
        specCpu: null,
        specMemoryGi: null,
        specEphemeralStorageGi: null,
        installedWorkloads: [],
      });

      expect(mapped).toEqual({
        id: 'c9',
        name: 'zag-worker-old',
        status: 'FAILED',
        purpose: 'ADMIN_TASK',
        refId: 'task-1',
        createdAt: '2026-10-13T00:00:00.000Z',
        connectedAt: null,
        exitedAt: '2026-10-13T00:05:00.000Z',
        exitReason: '回连超时',
        workloadIds: ['w1', 'w2'],
        currentWorkloadName: null,
        billingAccountId: null,
        billingStartedAt: null,
        specId: null,
        specName: null,
        specCpu: null,
        specMemoryGi: null,
        specEphemeralStorageGi: null,
        installedWorkloads: [],
        containerKey: null,
        image: null,
      });
    });

    it('maps the initializing status and current workload name (裁决 18)', () => {
      const mapped = mapCloudContainer({
        id: 'c-init',
        name: 'zag-worker-wl',
        status: 'initializing',
        purpose: 'idle',
        createdAt: '2026-10-17T00:00:00.000Z',
        workloadIds: ['w1'],
        currentWorkloadName: 'setup',
      });

      expect(mapped.status).toBe('INITIALIZING');
      expect(mapped.currentWorkloadName).toBe('setup');
      expect(mapped.workloadIds).toEqual(['w1']);
    });

    it('normalizes missing workload fields to []/null (legacy containers)', () => {
      const mapped = mapCloudContainer({
        id: 'c-legacy',
        name: 'zag-worker-legacy',
        status: 'online',
        purpose: 'idle',
        createdAt: '2026-10-14T00:00:00.000Z',
      });

      expect(mapped.workloadIds).toEqual([]);
      expect(mapped.currentWorkloadName).toBeNull();
    });

    it('maps stored Mongo harness document to HARNESS with Date timestamps', () => {
      const mapped = mapCloudContainer({
        _id: { toString: () => 'c-harness' },
        name: 'zag-worker-harness',
        status: 'online',
        purpose: 'harness',
        refId: null,
        createdAt: new Date('2026-10-13T00:00:00.000Z'),
        connectedAt: new Date('2026-10-13T00:01:00.000Z'),
        exitedAt: null,
        exitReason: null,
        workloadIds: [],
        currentWorkloadName: null,
        installedWorkloads: [],
      });

      expect(mapped).toMatchObject({
        id: 'c-harness',
        purpose: 'HARNESS',
        status: 'ONLINE',
        createdAt: '2026-10-13T00:00:00.000Z',
        connectedAt: '2026-10-13T00:01:00.000Z',
      });
    });

    it('falls back unknown status/purpose to safe enums instead of crashing the query (问题 23)', () => {
      const mapped = mapCloudContainer({
        id: 'c-unknown',
        name: 'zag-worker-new',
        status: 'reconciling',
        purpose: 'future-purpose',
        createdAt: '2026-10-14T00:00:00.000Z',
      });

      expect(mapped.status).toBe('FAILED');
      expect(mapped.purpose).toBe('IDLE');
    });
  });

  describe('listWorkloadLogs (T-W8)', () => {
    it('GETs the workload-logs endpoint and returns the raw records in order', async () => {
      const records = [
        { id: 'l1', containerId: 'c1', workloadId: 'w1', workloadName: 'a', phase: 'init', status: 'success' },
        { id: 'l2', containerId: 'c1', workloadId: 'w2', workloadName: 'b', phase: 'init', status: 'failed' },
      ];
      fetchMock.mockResolvedValue(jsonResponse(records));

      const client = new CloudControllerClient(OPTS);
      const result = await client.listWorkloadLogs('c1');

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://cloud-controller:4003/internal/containers/c1/workload-logs');
      expect(init.method ?? 'GET').toBe('GET');
      expect(authHeader(init)).toBe('Bearer internal-secret');
      expect(result).toEqual(records);
    });

    it('encodes the container id in the path', async () => {
      fetchMock.mockResolvedValue(jsonResponse([]));
      const client = new CloudControllerClient(OPTS);
      await client.listWorkloadLogs('c 1/2');
      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://cloud-controller:4003/internal/containers/c%201%2F2/workload-logs');
    });

    it('returns [] when the body is not an array', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ unexpected: true }));
      const client = new CloudControllerClient(OPTS);
      await expect(client.listWorkloadLogs('c1')).resolves.toEqual([]);
    });

    it('surfaces non-2xx responses instead of degrading (e.g. 404 NOT_FOUND)', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: 'NOT_FOUND' }, 404, 'Not Found'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.listWorkloadLogs('missing')).rejects.toThrow('NOT_FOUND');
    });

    it('throws CONTROL_PLANE_UNAVAILABLE when unreachable (for the Mongo degrade path)', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const client = new CloudControllerClient(OPTS);
      await expect(client.listWorkloadLogs('c1')).rejects.toMatchObject({ code: CONTROL_PLANE_UNAVAILABLE });
    });
  });
});
