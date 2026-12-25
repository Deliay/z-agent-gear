import { CloudHost, normalizeCloudHostEverReady } from '../../models/cloud-host.js';
import { billingClient } from '../billing-client.js';
import { sessionService } from '../session.js';
import { mapCloudHost } from './presenter.js';
import {
  ACTIVE_STATUSES,
  resolveHostHarnessKeys,
  type CloudHostRuntime,
  type Doc,
  type TerminalCallbackInput,
} from './shared.js';

export class CallbacksManager {
  constructor(private readonly rt: CloudHostRuntime) {}

  async handleReadyLocked(id: string): Promise<Doc | null> {
    const host = await this.rt.findRawHost(id);
    if (!host) return null;
    if (host.status === 'STOPPED' || host.status === 'FAILED' || host.status === 'STOPPING') {
      return mapCloudHost(host, await this.rt.countActive(host));
    }

    if (host.status === 'STARTING') {
      const harnessKeys = resolveHostHarnessKeys(host);
      const isWake = Number(host.wakeCount ?? 0) > 0;
      const wantsDefaultSession = host.createDefaultSession !== false && !isWake && !host.defaultSessionId;
      let defaultSessionId: string | null = null;
      const hostWorkingDirectoryId = host.workingDirectoryId ?? host.workspaceId;
      if (harnessKeys.length === 1 && wantsDefaultSession && hostWorkingDirectoryId) {
        try {
          const session = await sessionService.create(String(host.userId), {
            controllerId: String(host.controllerId),
            workingDirectoryId: String(hostWorkingDirectoryId),
            ...(host.resourceWorkspaceId
              ? { resourceWorkspaceId: String(host.resourceWorkspaceId) }
              : {}),
            acpServerType: harnessKeys[0] ?? 'opencode',
            allowStartingCloudHost: true,
          });
          defaultSessionId = session.id as string;
        } catch (err) {
          this.rt.logger.warn(
            { event: 'create-default-session-failed', cloudHostId: id, err },
            'create default session failed',
          );
        }
      } else if (harnessKeys.length === 1) {
        this.rt.logger.info(
          {
            event: isWake ? 'wake.skip_default_session' : 'skip-default-session',
            cloudHostId: id,
            reason: isWake
              ? 'wakeCount>0'
              : host.defaultSessionId
                ? 'defaultSessionId exists'
                : host.workspaceId
                  ? 'createDefaultSession=false'
                  : 'no default workspace',
          },
          isWake ? 'wake skip default session' : 'skip default session',
        );
      }

      const updated = await CloudHost.findOneAndUpdate(
        { _id: id, deletedAt: null, status: 'STARTING' },
        {
          $set: {
            status: 'RUNNING',
            readyAt: new Date(),
            everReady: true,
            wakeStartedAt: null,
            wakeStorageFrom: null,
            ...(defaultSessionId ? { defaultSessionId } : {}),
          },
        },
        { returnDocument: 'after' },
      ).lean();
      const fetched = updated ?? (await this.rt.findRawHost(id));
      if (!fetched) return null;
      await this.confirmStorageAttached(fetched as Doc);
      return mapCloudHost(fetched as Doc, await this.rt.countActive(fetched as Doc));
    }

    let current = host;
    const harnessKeys = resolveHostHarnessKeys(current);
    const isWake = Number(current.wakeCount ?? 0) > 0;
    if (
      harnessKeys.length === 1 &&
      current.createDefaultSession !== false &&
      !isWake &&
      (current.workingDirectoryId ?? current.workspaceId) &&
      !current.defaultSessionId
    ) {
      try {
        const session = await sessionService.create(String(current.userId), {
          controllerId: String(current.controllerId),
          workingDirectoryId: String(current.workingDirectoryId ?? current.workspaceId),
          ...(current.resourceWorkspaceId
            ? { resourceWorkspaceId: String(current.resourceWorkspaceId) }
            : {}),
          acpServerType: harnessKeys[0] ?? 'opencode',
        });
        await CloudHost.updateOne(
          { _id: id, defaultSessionId: null },
          { $set: { defaultSessionId: session.id } },
        );
        current.defaultSessionId = session.id;
      } catch (err) {
        this.rt.logger.warn(
          { event: 'create-default-session-failed', cloudHostId: id, err },
          'create default session failed',
        );
      }
    } else if (harnessKeys.length === 1 && !current.defaultSessionId) {
      this.rt.logger.info(
        {
          event: isWake ? 'wake.skip_default_session' : 'skip-default-session',
          cloudHostId: id,
          reason: isWake
            ? 'wakeCount>0'
            : current.workspaceId
              ? 'createDefaultSession=false'
              : 'no default workspace',
        },
        isWake ? 'wake skip default session' : 'skip default session',
      );
    }
    const refreshed = (await this.rt.findRawHost(id)) ?? current;
    await this.confirmStorageAttached(refreshed);
    return mapCloudHost(refreshed, await this.rt.countActive(refreshed));
  }

  async handleTerminalLocked(id: string, input: TerminalCallbackInput): Promise<Doc | null> {
    const host = await this.rt.findRawHost(id);
    if (!host) return null;
    if (host.status === 'STOPPED' || host.status === 'FAILED') {
      await this.refundUnreadyHost(host, id, 'cloud host terminal before ready (retry)');
      await this.syncStorageOnTerminal(
        host,
        id,
        input,
        host.containerId ? String(host.containerId) : null,
      );
      await sessionService.endByController(String(host.controllerId), String(host.userId));
      await billingClient.revokeApiKeysByHost(id).catch((err) => {
        this.rt.logger.warn(
          { event: 'revoke-key-terminal-retry-failed', err },
          'revoke model key on terminal retry failed',
        );
      });
      return mapCloudHost(host, 0);
    }

    const previousContainerId = host.containerId ? String(host.containerId) : null;
    const target = input.status === 'failed' ? 'FAILED' : 'STOPPED';
    const updated = await CloudHost.findOneAndUpdate(
      { _id: id, status: { $in: ACTIVE_STATUSES } },
      {
        $set: {
          status: target,
          stoppedAt: new Date(),
          containerId: null,
          wakeStartedAt: null,
          failureReason: target === 'FAILED' ? (input.reason ?? 'cloud host failed') : null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    const current = updated ?? (await this.rt.findRawHost(id));
    if (!current) return null;

    await this.refundUnreadyHost(current, id, input.reason ?? 'cloud host terminal before ready');
    await this.syncStorageOnTerminal(current, id, input, previousContainerId);
    await sessionService.endByController(String(current.controllerId), String(current.userId));
    await billingClient.revokeApiKeysByHost(id).catch((err) => {
      this.rt.logger.warn({ event: 'revoke-key-terminal-failed', err }, 'revoke model key on terminal failed');
    });
    await sessionService.endByController(String(current.controllerId), String(current.userId));
    return mapCloudHost(current, 0);
  }

  private async refundUnreadyHost(host: Doc, id: string, reason: string): Promise<void> {
    if (normalizeCloudHostEverReady(host)) return;
    await billingClient
      .refundCharge({
        idempotentKey: `cloud_host.create:${id}`,
        refundKey: `cloud_host.create.refund:${id}`,
        reason,
      })
      .catch((err) => {
        this.rt.logger.warn(
          { event: 'refund-terminal-failed', err },
          'refund create charge on terminal failed',
        );
      });
  }

  private async confirmStorageAttached(host: Doc): Promise<void> {
    const storageId = host.storageId ? String(host.storageId) : null;
    if (!storageId) return;
    await this.rt.storageService.markAttached(storageId, String(host._id ?? '')).catch((err) => {
      this.rt.logger.warn(
        { event: 'storage-attach-confirm-failed', cloudHostId: String(host._id ?? ''), err },
        'confirm storage attached failed',
      );
    });
  }

  private async syncStorageOnTerminal(
    host: Doc,
    id: string,
    input: TerminalCallbackInput,
    containerId: string | null,
  ): Promise<void> {
    const storageId = input.storage?.id
      ? String(input.storage.id)
      : host.storageId
        ? String(host.storageId)
        : null;
    if (!storageId) return;
    try {
      const everReady = normalizeCloudHostEverReady(host);
      if (!everReady) {
        await this.rt.storageService.releaseStorage(storageId, id);
        return;
      }
      // 唤醒失败（曾经就绪过但本轮 ready 前失败）：按唤醒前快照回滚存储状态
      if (!host.readyAt && host.wakeStorageFrom) {
        if (host.wakeStorageFrom === 'IDLE') {
          await this.rt.storageService.detachToIdle(storageId, id);
        } else {
          await this.rt.storageService.reconcileFromTerminal(storageId, containerId);
        }
        return;
      }
      if (input.storage?.archiveSkipped === true) {
        await this.rt.storageService.detachToIdle(storageId, id);
        return;
      }
      const archiveStatus = input.storage?.archiveStatus;
      if (archiveStatus === 'pending' || archiveStatus === 'running') {
        await this.rt.storageService.markArchiving(
          storageId,
          id,
          input.storage?.archiveId ? String(input.storage.archiveId) : null,
        );
        return;
      }
      const reconciled = await this.rt.storageService.reconcileFromTerminal(
        storageId,
        containerId,
      );
      if (!reconciled) {
        await this.rt.storageService.releaseStorage(storageId, id);
      }
    } catch (err) {
      this.rt.logger.warn(
        { event: 'storage-terminal-sync-failed', cloudHostId: id, storageId, err },
        'sync storage on terminal failed',
      );
    }
  }
}
