import { describe, it, expect, vi } from 'vitest';
import {
  CloudControllerRequestError,
  CloudControllerUnavailableError,
  type CloudControllerClient,
} from '../cloud-controller-client.js';
import type { ObservationLogger } from '../../observability/logger.js';
import {
  cleanupOrphanContainers,
  isUncertainStartHarnessFailure,
  ORPHAN_CLEANUP_BACKOFF_MS,
  ORPHAN_CLEANUP_MAX_ATTEMPTS,
} from './orphan-cleanup.js';

function makeLogger() {
  const info = vi.fn();
  const warn = vi.fn();
  return { logger: { info, warn, error: vi.fn(), debug: vi.fn() } as unknown as ObservationLogger, info, warn };
}

function makeClient(overrides: Partial<Pick<CloudControllerClient, 'listContainers' | 'destroyContainer'>> = {}) {
  const listContainers = vi.fn().mockResolvedValue([]);
  const destroyContainer = vi.fn().mockResolvedValue(undefined);
  return {
    client: { listContainers, destroyContainer, ...overrides } as unknown as Pick<
      CloudControllerClient,
      'listContainers' | 'destroyContainer'
    >,
    listContainers,
    destroyContainer,
  };
}

describe('T-845-ORPHAN: isUncertainStartHarnessFailure', () => {
  it('treats network/timeout/parse/http-5xx/no-meta/unknown as uncertain', () => {
    expect(isUncertainStartHarnessFailure(new CloudControllerUnavailableError())).toBe(true);
    for (const failureKind of ['network', 'timeout', 'parse'] as const) {
      expect(
        isUncertainStartHarnessFailure(
          new CloudControllerUnavailableError(undefined, { failureKind }),
        ),
        failureKind,
      ).toBe(true);
    }
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerUnavailableError(undefined, { failureKind: 'http', status: 503 }),
      ),
    ).toBe(true);
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerUnavailableError(undefined, { failureKind: 'http', status: 500 }),
      ),
    ).toBe(true);
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerRequestError(502, 'INTERNAL_ERROR'),
      ),
    ).toBe(true);
    expect(isUncertainStartHarnessFailure(new Error('unknown'))).toBe(true);
  });

  it('treats config/4xx as deterministic (not uncertain)', () => {
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerUnavailableError(undefined, { failureKind: 'config' }),
      ),
    ).toBe(false);
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerUnavailableError(undefined, {
          failureKind: 'http',
          status: 400,
          code: 'INVALID_HARNESS',
        }),
      ),
    ).toBe(false);
    expect(
      isUncertainStartHarnessFailure(
        new CloudControllerUnavailableError(undefined, { failureKind: 'http', status: 404 }),
      ),
    ).toBe(false);
    expect(isUncertainStartHarnessFailure(new CloudControllerRequestError(409, 'STORAGE_IN_USE'))).toBe(
      false,
    );
    expect(isUncertainStartHarnessFailure(new CloudControllerRequestError(400, 'INVALID_HARNESS'))).toBe(
      false,
    );
  });
});

describe('T-845-ORPHAN: cleanupOrphanContainers', () => {
  it('exports bounded retry constants', () => {
    expect(ORPHAN_CLEANUP_MAX_ATTEMPTS).toBe(2);
    expect(ORPHAN_CLEANUP_BACKOFF_MS).toBe(500);
  });

  it('lists only the failed cloudHostId and destroys each container idempotently', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    listContainers.mockResolvedValue([{ id: 'c1', status: 'online' }, { id: 'c2', status: 'online' }]);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await cleanupOrphanContainers({ client, cloudHostId: 'host-only', logger, sleep });

    expect(listContainers).toHaveBeenCalledTimes(1);
    expect(listContainers).toHaveBeenCalledWith({ hostId: 'host-only' });
    expect(destroyContainer).toHaveBeenCalledTimes(2);
    expect(destroyContainer).toHaveBeenNthCalledWith(1, 'c1', { ignoreNotFound: true });
    expect(destroyContainer).toHaveBeenNthCalledWith(2, 'c2', { ignoreNotFound: true });
    expect(sleep).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'start-harness-orphan-cleanup',
        cloudHostId: 'host-only',
        foundCount: 2,
        destroyedCount: 2,
        failedCount: 0,
      }),
      'orphan container cleanup completed',
    );
  });

  it('logs single info and does no destroy when no container was created', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    const sleep = vi.fn();

    await cleanupOrphanContainers({ client, cloudHostId: 'host-empty', logger, sleep });

    expect(listContainers).toHaveBeenCalledWith({ hostId: 'host-empty' });
    expect(destroyContainer).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toMatchObject({
      event: 'start-harness-orphan-cleanup',
      cloudHostId: 'host-empty',
      foundCount: 0,
      destroyedCount: 0,
      failedCount: 0,
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries a transient list failure once then continues', async () => {
    const { logger, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    listContainers
      .mockRejectedValueOnce(new Error('temporary list failure'))
      .mockResolvedValueOnce([{ id: 'c1', status: 'online' }]);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await cleanupOrphanContainers({ client, cloudHostId: 'host-retry', logger, sleep });

    expect(listContainers).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(ORPHAN_CLEANUP_BACKOFF_MS);
    expect(destroyContainer).toHaveBeenCalledWith('c1', { ignoreNotFound: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('retries a transient destroy failure once before giving up on that container', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, destroyContainer } = makeClient();
    destroyContainer
      .mockRejectedValueOnce(new Error('temporary destroy failure'))
      .mockResolvedValueOnce(undefined);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await cleanupOrphanContainers({ client, cloudHostId: 'host-d', logger, sleep });

    // listContainers default returns [] -> override to one container
    expect(destroyContainer).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    const second = makeClient();
    second.listContainers.mockResolvedValue([{ id: 'c1', status: 'online' }]);
    second.destroyContainer
      .mockRejectedValueOnce(new Error('temporary destroy failure'))
      .mockResolvedValueOnce(undefined);
    const logger2 = makeLogger();
    await cleanupOrphanContainers({
      client: second.client,
      cloudHostId: 'host-d2',
      logger: logger2.logger,
      sleep,
    });
    expect(second.destroyContainer).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(ORPHAN_CLEANUP_BACKOFF_MS);
    expect(logger2.warn).not.toHaveBeenCalled();
    expect(logger2.info).toHaveBeenCalledWith(
      expect.objectContaining({ destroyedCount: 1, failedCount: 0 }),
      'orphan container cleanup completed',
    );
  });

  it('continues other containers and emits one redacted warn summary on failure without throwing', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    listContainers.mockResolvedValue([
      { id: 'c-bad', status: 'online' },
      { id: 'c-good', status: 'online' },
    ]);
    const err = Object.assign(new Error('destroy secret-token Bearer abc'), {
      failureKind: 'http',
      status: 500,
    });
    destroyContainer
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce(undefined);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      cleanupOrphanContainers({ client, cloudHostId: 'host-mixed', logger, sleep }),
    ).resolves.toBeUndefined();

    expect(destroyContainer).toHaveBeenCalledTimes(3);
    expect(destroyContainer).toHaveBeenNthCalledWith(3, 'c-good', { ignoreNotFound: true });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(ORPHAN_CLEANUP_BACKOFF_MS);
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields, msg] = warn.mock.calls[0];
    expect(fields).toMatchObject({
      event: 'start-harness-orphan-cleanup',
      cloudHostId: 'host-mixed',
      foundCount: 2,
      destroyedCount: 1,
      failedCount: 1,
      err,
    });
    expect(msg).toBe('orphan container cleanup failed');
  });

  it('retries list once, then warns once without throwing or destroying', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    const err = new Error('list down');
    listContainers.mockRejectedValue(err);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      cleanupOrphanContainers({ client, cloudHostId: 'host-list-down', logger, sleep }),
    ).resolves.toBeUndefined();

    expect(listContainers).toHaveBeenCalledTimes(2);
    expect(listContainers).toHaveBeenCalledWith({ hostId: 'host-list-down' });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(destroyContainer).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatchObject({
      event: 'start-harness-orphan-cleanup',
      cloudHostId: 'host-list-down',
      foundCount: 0,
      destroyedCount: 0,
      failedCount: 0,
      err,
    });
  });

  it('treats ignoreNotFound success (404 ignored by client) as destroyed without warn', async () => {
    const { logger, info, warn } = makeLogger();
    const { client, listContainers, destroyContainer } = makeClient();
    listContainers.mockResolvedValue([{ id: 'c-gone', status: 'exited' }]);
    destroyContainer.mockResolvedValue(undefined);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await cleanupOrphanContainers({ client, cloudHostId: 'host-gone', logger, sleep });

    expect(destroyContainer).toHaveBeenCalledWith('c-gone', { ignoreNotFound: true });
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ foundCount: 1, destroyedCount: 1, failedCount: 0 }),
      'orphan container cleanup completed',
    );
  });
});
