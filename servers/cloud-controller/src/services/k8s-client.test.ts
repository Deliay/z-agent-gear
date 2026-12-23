import { describe, it, expect, vi } from 'vitest';
import { RealK8sClient, notifyWatchDone } from './k8s-client.js';

function realClientWithBatchApi(deleteNamespacedJob: ReturnType<typeof vi.fn>) {
  const client = new RealK8sClient('zag-workers');
  const internal = client as unknown as {
    initialized: boolean;
    batchApi: { deleteNamespacedJob: ReturnType<typeof vi.fn> };
  };
  internal.initialized = true;
  internal.batchApi = { deleteNamespacedJob };
  return client;
}

describe('notifyWatchDone', () => {
  it('invokes the legacy done-function form and then notifies close', () => {
    const done = vi.fn();
    const onClose = vi.fn();

    notifyWatchDone(done, onClose);

    expect(done).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith();
  });

  it('forwards a normal close (no error) to onClose', () => {
    const onClose = vi.fn();

    notifyWatchDone(undefined, onClose);

    expect(onClose).toHaveBeenCalledWith(undefined);
  });

  it('forwards errors to onClose', () => {
    const onClose = vi.fn();
    const err = new Error('watch failed');

    notifyWatchDone(err, onClose);

    expect(onClose).toHaveBeenCalledWith(err);
  });
});

describe('RealK8sClient.deleteJob 404 idempotency (T-CSS-K8S)', () => {
  for (const [label, error] of [
    ['code', { code: 404 }],
    ['statusCode', { statusCode: 404 }],
    ['response.statusCode', { response: { statusCode: 404 } }],
  ] as const) {
    it(`T-CSS-K8S1: treats ${label} 404 as idempotent success with one API call`, async () => {
      const deleteNamespacedJob = vi.fn().mockRejectedValue(error);
      const client = realClientWithBatchApi(deleteNamespacedJob);

      await expect(client.deleteJob('zag-worker-gone')).resolves.toBeUndefined();

      expect(deleteNamespacedJob).toHaveBeenCalledTimes(1);
      expect(deleteNamespacedJob).toHaveBeenCalledWith({
        name: 'zag-worker-gone',
        namespace: 'zag-workers',
        propagationPolicy: 'Foreground',
      });
    });
  }

  it('T-CSS-K8S2: rethrows non-404 errors without retrying inside the client', async () => {
    const err = Object.assign(new Error('apiserver error'), { statusCode: 500 });
    const deleteNamespacedJob = vi.fn().mockRejectedValue(err);
    const client = realClientWithBatchApi(deleteNamespacedJob);

    await expect(client.deleteJob('zag-worker-error')).rejects.toBe(err);
    expect(deleteNamespacedJob).toHaveBeenCalledTimes(1);
  });

  it('T-CSS-K8S3: honours explicit propagationPolicy on success', async () => {
    const deleteNamespacedJob = vi.fn().mockResolvedValue(undefined);
    const client = realClientWithBatchApi(deleteNamespacedJob);

    await client.deleteJob('zag-worker-bg', { propagationPolicy: 'Background' });

    expect(deleteNamespacedJob).toHaveBeenCalledWith({
      name: 'zag-worker-bg',
      namespace: 'zag-workers',
      propagationPolicy: 'Background',
    });
  });
});
