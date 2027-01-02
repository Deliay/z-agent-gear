import mongoose from 'mongoose';
import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { CloudContainer } from '../models/cloud-container.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostGithubBinding } from '../models/cloud-host-github-binding.js';
import { CloudHostSetupOperation } from '../models/cloud-host-setup-operation.js';
import { actorFilter, getWorkspaceContext } from './workspace-context.js';
import { GitHubAccount } from '../models/github-account.js';
import { GitHubInstallation } from '../models/github-installation.js';
import {
  CloudControllerClient,
  cloudControllerClient,
} from './cloud-controller-client.js';
import { cloudHostService } from './cloud-host-service.js';
import {
  cloudHostWorkloadService,
  CloudHostWorkloadService,
  buildResetSteps,
  mapOperation,
  sanitizeOperationError,
} from './cloud-host-workload-service.js';
import {
  cloudWorkloadCatalog,
  resolveWorkloadContainerKeyMap,
  type CloudWorkloadCatalogItem,
} from './cloud-workload-catalog.js';
import {
  assertWorkloadCompatibleWithContainer,
  resolveHostContainerKey,
} from './cloud-workload-compatibility.js';
import { logVisibilityDenied } from './workload-visibility.js';
import { workingDirectoryService } from './working-directory.js';
import { workingDirectoryBothMissingFilter } from './working-directory-compat.js';
import { KeyedMutex } from './keyed-mutex.js';
import { sessionService } from './session.js';
import { normalizeWorkspacePrefix, resolveClonePath } from './workspace-path.js';

type Doc = Record<string, unknown>;

const githubLogger = rootLogger.child({ component: 'cloud-host-github' });

/** 判断是否为云容器 GitHub 设置运行中部分唯一索引冲突（非目标 11000 原样抛出）。 */
function isGithubRunningDuplicateKey(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
    keyValue?: Record<string, unknown>;
    message?: unknown;
    errmsg?: unknown;
  };
  if (record.code !== 11000) return false;
  const pattern = record.keyPattern ?? record.keyValue;
  if (pattern && typeof pattern === 'object') {
    const keys = Object.keys(pattern);
    if (keys.length > 0) {
      return keys.includes('controllerId') && keys.includes('kind');
    }
  }
  const message = `${String(record.message ?? '')} ${String(record.errmsg ?? '')}`;
  return (
    message.includes('cloud_host_setup_github_running') ||
    (message.includes('controllerId') && message.includes('kind'))
  );
}

interface GithubSetupServiceDeps {
  controllerClient?: CloudControllerClient;
  workloadService?: CloudHostWorkloadService;
  catalog?: typeof cloudWorkloadCatalog;
  createSession?: typeof sessionService.create;
  ensureWorkspace?: typeof workingDirectoryService.ensureWorkingDirectory;
  stepTimeoutMs?: number;
}

/**
 * 幂等 Git 设置脚本：认证由容器的 github-credential-manager 在批次前完成。
 * 同仓库复用零改动（不拉取）/ 空目录清理后克隆 / 被其他项目占用时统一提示且不改动内容。
 */
export const GITHUB_SETUP_SCRIPT = `set -euo pipefail
# clone 目标目录在脚本执行前尚不存在，cwd 不一定是目标项目：
# 强制绕过 gh wrapper（不申请项目级 token），改用批次预取的 hosts.yml 凭据。
export ZAG_GH_WRAPPER_SKIP_TOKEN=1
TARGET="\${WORKLOAD_PARAM_TARGETPATH:?missing targetPath}"
REPO="\${WORKLOAD_PARAM_REPOFULLNAME:?missing repoFullName}"
command -v gh >/dev/null || { echo "gh 不可用，请先安装 Github 工作负载"; exit 1; }

normalize_remote() {
  local url="$1"
  url="\${url%/}"
  url="\${url%.git}"
  url="\${url%/}"
  url="\${url#https://}"
  url="\${url#http://}"
  url="\${url#ssh://}"
  url="\${url#git://}"
  url="\${url#*@}"
  printf '%s' "$url"
}

if [ -d "$TARGET/.git" ]; then
  ORIGIN="$(git -C "$TARGET" remote get-url origin 2>/dev/null || true)"
  REMOTE="$(normalize_remote "$ORIGIN")"
  if [ "$REMOTE" = "github.com/$REPO" ] || [ "$REMOTE" = "github.com:$REPO" ]; then
    echo "目标目录已是 $REPO 的 Git 仓库，直接复用该目录"
  else
    echo "目标目录已存在其他项目，请修改前缀地址"
    exit 2
  fi
else
  if [ -d "$TARGET" ]; then
    if [ -n "$(ls -A "$TARGET" 2>/dev/null)" ]; then
      echo "目标目录已存在其他项目，请修改前缀地址"
      exit 3
    fi
    rmdir "$TARGET"
  elif [ -e "$TARGET" ]; then
    echo "目标目录已存在其他项目，请修改前缀地址"
    exit 4
  fi
  gh repo clone "$REPO" "$TARGET"
fi
`;

/**
 * 云容器 Github 项目设置编排：工作负载安装 → 凭据/仓库拉取（runtime 脚本）→ 会话创建。
 * 设置批次下发前 upsert 绑定记录，供容器凭据管理器按 controllerId 取回本机仓库凭据。
 */
export class CloudHostGithubService {
  /** 同一云容器串行化设置请求（进程内），与 DB RUNNING 查询构成双保险。 */
  private readonly mutex = new KeyedMutex();
  private readonly controllerClient: CloudControllerClient;
  private readonly workloadService: CloudHostWorkloadService;
  private readonly catalog: typeof cloudWorkloadCatalog;
  private readonly createSession: typeof sessionService.create;
  private readonly ensureWorkspace: typeof workingDirectoryService.ensureWorkingDirectory;

  constructor(deps: GithubSetupServiceDeps = {}) {
    this.controllerClient = deps.controllerClient ?? cloudControllerClient;
    this.workloadService = deps.workloadService ?? cloudHostWorkloadService;
    this.catalog = deps.catalog ?? cloudWorkloadCatalog;
    this.createSession = deps.createSession ?? sessionService.create.bind(sessionService);
    this.ensureWorkspace =
      deps.ensureWorkspace ?? workingDirectoryService.ensureWorkingDirectory.bind(workingDirectoryService);
  }

  async createOperation(input: {
    userId: string;
    controllerId: string;
    accountId: string;
    repoFullName: string;
    targetPath: string;
    workloadIds?: string[];
    createSession?: boolean;
  }): Promise<Doc> {
    const host = await this.workloadService.requireCloudHost(input.userId, input.controllerId);
    if (host.status !== 'RUNNING') throw new Error('cloud host is not running');
    if (!host.containerId) throw new Error('cloud host is not running');

    const repoFullName = input.repoFullName.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repoFullName)) {
      throw new Error('仓库格式应为 owner/repo');
    }
    // targetPath 语义为 clone 前缀地址（工作根目录）；最终目录由服务端权威拼接。
    const prefix = normalizeWorkspacePrefix(input.targetPath);
    const targetPath = resolveClonePath(prefix, repoFullName);

    const context = getWorkspaceContext();
    const account = context
      ? await GitHubAccount.findById(input.accountId).lean()
      : await GitHubAccount.findOne({ _id: input.accountId, userId: input.userId }).lean();
    if (!account) throw new Error('Github 账号不存在或不可用');
    const installations = await GitHubInstallation.find({
      $or: [{ githubUserId: account.githubUserId }, { accountId: account._id }],
    }).lean();
    const authorized = installations.some((installation) =>
      (installation.repos ?? []).some(
        (repo) => repo.fullName.toLowerCase() === repoFullName.toLowerCase(),
      ),
    );
    if (!authorized) throw new Error('仓库未授权，请前往设置页重新授权');

    // 额外工作负载全量校验位于进入互斥区与锁定 githubAccountId 之前：任何拒绝都零副作用。
    const extraWorkloads = await this.loadAndValidateExtraWorkloads(host, input.workloadIds);
    const setupWorkloadIds = extraWorkloads.map((workload) => workload.id);

    return this.mutex.runExclusive(`github-setup:${input.controllerId}`, async () => {
      const lockedAccountId = host.githubAccountId ? String(host.githubAccountId) : null;
      if (lockedAccountId && lockedAccountId !== String(input.accountId)) {
        throw new Error('github account is locked');
      }
      if (!lockedAccountId) {
        const bound = await CloudHost.updateOne(
          { _id: host._id, githubAccountId: null } as any,
          { $set: { githubAccountId: input.accountId } },
        );
        if (bound.matchedCount === 0) {
          const latest = await CloudHost.findById(host._id).lean();
          const latestAccountId = latest?.githubAccountId
            ? String(latest.githubAccountId)
            : null;
          if (latestAccountId !== String(input.accountId)) {
            throw new Error('github account is locked');
          }
        }
      }
      const running = await CloudHostSetupOperation.findOne({
        controllerId: input.controllerId,
        kind: 'githubSetup',
        status: 'RUNNING',
      }).lean();
      if (running) throw new Error('该云容器正在执行 Github 项目设置');

      let operation;
      try {
        operation = await CloudHostSetupOperation.create(({
          userId: input.userId,
          controllerId: input.controllerId,
          hostId: host._id,
          kind: 'githubSetup',
          status: 'RUNNING',
          steps: [
            { key: 'workload', status: 'PENDING', detail: null },
            { key: 'gitSetup', status: 'PENDING', detail: null },
            input.createSession === false
              ? {
                  key: 'session',
                  status: 'SKIPPED',
                  detail: '多 Harness 不自动创建会话',
                }
              : { key: 'session', status: 'PENDING', detail: null },
          ],
          containerId: String(host.containerId),
          accountId: input.accountId,
          repoFullName,
          targetPath,
          setupWorkloadIds,
        }) as any);
      } catch (err) {
        if (isGithubRunningDuplicateKey(err)) {
          githubLogger.info(
            {
              event: 'setup-operation-retry-conflict',
              kind: 'githubSetup',
              reason: 'duplicate_running',
            },
            'github setup duplicate running operation rejected',
          );
          throw new Error('该云容器正在执行 Github 项目设置');
        }
        throw err;
      }
      this.enqueue(String(operation._id));
      return mapOperation(operation.toObject());
    });
  }

  enqueue(opId: string): void {
    void this.run(opId).catch((err) => this.workloadService.fail(opId, err));
  }

  /** 重试：仅 FAILED；失败步骤及其后续步骤重置 PENDING，保留 SUCCEEDED/SKIPPED。 */
  async retry(opId: string, userId: string): Promise<Doc> {
    const operation = await CloudHostSetupOperation.findOne({ _id: opId, ...actorFilter(userId) }).lean();
    if (!operation) throw new Error('Operation not found');
    const hostVisible = await CloudHost.findOne({
      _id: (operation as unknown as { hostId: unknown }).hostId,
      ...actorFilter(userId),
    })
      .select('_id')
      .lean();
    if (!hostVisible) throw new Error('Operation not found');
    if (operation.status !== 'FAILED') throw new Error('仅失败的操作可以重试');
    const steps = buildResetSteps(operation.steps);
    let updated;
    try {
      updated = await CloudHostSetupOperation.findOneAndUpdate(
        { _id: opId, status: 'FAILED', ...actorFilter(userId) },
        { $set: { status: 'RUNNING', error: null, steps } },
        { returnDocument: 'after' },
      ).lean();
    } catch (err) {
      if (isGithubRunningDuplicateKey(err)) {
        githubLogger.info(
          {
            event: 'setup-operation-retry-conflict',
            opId,
            kind: 'githubSetup',
            reason: 'duplicate_running',
          },
          'github setup retry conflict with running operation',
        );
        throw new Error('该云容器正在执行 Github 项目设置');
      }
      throw err;
    }
    if (!updated) {
      githubLogger.info(
        {
          event: 'setup-operation-retry-conflict',
          opId,
          kind: 'githubSetup',
          reason: 'concurrent_cas',
        },
        'github setup retry conflicted',
      );
      throw new Error('仅失败的操作可以重试');
    }
    this.enqueue(opId);
    return mapOperation(updated as Doc);
  }

  private async run(opId: string): Promise<void> {
    const operation = await CloudHostSetupOperation.findById(opId).lean();
    if (!operation || operation.status !== 'RUNNING') return;
    const op = operation as Doc;
    const steps = new Map(
      ((op.steps ?? []) as Array<Record<string, unknown>>).map((step) => [
        String(step.key),
        String(step.status),
      ]),
    );

    try {
      // 1) 工作负载：Github 预制项（已安装则跳过）
      if (steps.get('workload') !== 'SUCCEEDED' && steps.get('workload') !== 'SKIPPED') {
        try {
          await this.runWorkloadStep(opId, op);
        } catch (err) {
          await this.workloadService.fail(opId, this.describe(err), 'workload');
          return;
        }
      }

      // 2) Git 项目设置：绑定 upsert + runtime 脚本 + 轮询
      if (steps.get('gitSetup') !== 'SUCCEEDED' && steps.get('gitSetup') !== 'SKIPPED') {
        try {
          await this.runGitSetupStep(opId, op);
        } catch (err) {
          await this.workloadService.fail(opId, this.describe(err), 'gitSetup');
          return;
        }
      }

      // 3) 会话创建（失败不使 operation FAILED）
      if (steps.get('session') === 'SUCCEEDED' || steps.get('session') === 'SKIPPED') {
        await CloudHostSetupOperation.updateOne(
          { _id: opId },
          { $set: { status: 'SUCCEEDED', error: null } },
        );
        return;
      }
      await this.runSessionStep(opId, op);
    } catch (err) {
      await this.workloadService.fail(opId, this.describe(err), await this.failingStep(opId));
    }
  }

  private async failingStep(opId: string): Promise<string> {
    const operation = await CloudHostSetupOperation.findById(opId).lean();
    const steps = (operation?.steps ?? []) as unknown as Array<Record<string, unknown>>;
    const failed = steps.find((step) => step.status === 'FAILED');
    if (failed) return String(failed.key);
    const running = steps.find((step) => step.status === 'RUNNING');
    return running ? String(running.key) : 'workload';
  }

  private async resolveHostContainerKey(hostId: unknown): Promise<string | null> {
    if (!hostId || !mongoose.isValidObjectId(String(hostId))) return null;
    const host = (await CloudHost.findById(String(hostId)).select('containerKey').lean()) as
      | { containerKey?: string | null }
      | null;
    return typeof host?.containerKey === 'string' && host.containerKey.trim()
      ? host.containerKey.trim()
      : null;
  }

  /**
   * 统一规范化并校验额外工作负载（创建期与执行期共用）：
   * - 空/未传直接短路（不查 catalog）；
   * - 去重保序、忽略空项；非法 ObjectId 统一 `工作负载不存在或不支持安装`；
   * - 排除固定 Github 预设 ID（固定项单独路由/安装）；
   * - 逐项校验租户可见性、`workloadKind==='standard'`、host `containerKey` 兼容性。
   */
  private async loadAndValidateExtraWorkloads(
    host: Doc,
    rawWorkloadIds: unknown,
    fixedGithubId?: string | null,
  ): Promise<CloudWorkloadCatalogItem[]> {
    const raw = Array.isArray(rawWorkloadIds) ? rawWorkloadIds : [];
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const value of raw) {
      if (typeof value !== 'string') continue;
      const id = value.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      normalized.push(id);
    }
    if (normalized.length === 0) return [];

    for (const id of normalized) {
      if (!mongoose.isValidObjectId(id)) throw new Error('工作负载不存在或不支持安装');
    }

    const hostContainerKey = resolveHostContainerKey(host);
    let githubId = fixedGithubId;
    if (githubId === undefined) {
      const github = await this.catalog.findGithubPreset(hostContainerKey);
      githubId = github?.id ?? null;
    }
    const candidateIds = normalized.filter((id) => id !== githubId);
    if (candidateIds.length === 0) return [];

    const tenantId =
      host.tenantId === undefined || host.tenantId === null ? '' : String(host.tenantId);
    const workloads: CloudWorkloadCatalogItem[] = [];
    for (const id of candidateIds) {
      const workload = await this.catalog.findById(id, tenantId);
      if (!workload) {
        logVisibilityDenied('setup_github_project', tenantId, 'not_visible', { workloadId: id });
        throw new Error('工作负载不存在或不支持安装');
      }
      if (String(workload.workloadKind ?? '').toLowerCase() !== 'standard') {
        logVisibilityDenied('setup_github_project', tenantId, 'not_visible', { workloadId: id });
        throw new Error('工作负载不存在或不支持安装');
      }
      workloads.push(workload);
    }

    const allUnfiltered = await this.catalog.listAllUnfiltered();
    const containerKeyMap = resolveWorkloadContainerKeyMap(allUnfiltered);
    for (const workload of workloads) {
      assertWorkloadCompatibleWithContainer({ workload, containerKeyMap, hostContainerKey });
    }
    return workloads;
  }

  private async runWorkloadStep(opId: string, op: Doc): Promise<void> {
    const containerKey = await this.resolveHostContainerKey(op.hostId);
    const github = await this.catalog.findGithubPreset(containerKey);
    if (!github) throw new Error('Github 工作负载未配置');
    // 安装任何负载之前先全量重新校验存量/重试的额外负载，避免部分安装。
    const extras = await this.loadAndValidateExtraWorkloads(
      { containerKey, tenantId: op.tenantId },
      op.setupWorkloadIds,
      github.id,
    );
    const installed = await this.isInstalled(String(op.hostId), github.id);
    if (installed) {
      await this.workloadService.updateStep(opId, 'workload', {
        status: 'SKIPPED',
        detail: 'Github 工作负载已安装',
      });
    } else {
      await this.workloadService.updateStep(opId, 'workload', {
        status: 'RUNNING',
        detail: github.name,
      });
      const result = await this.controllerClient.startRuntimeWorkload({
        containerId: String(op.containerId),
        workloadId: github.id,
        params: {
          repoFullName: String(op.repoFullName ?? ''),
          targetPath: String(op.targetPath ?? ''),
        },
        source: 'user',
      });
      await this.workloadService.pollBatch(
        opId,
        String(op.containerId),
        result.items.map((item) => item.logId),
        'workload',
      );
    }

    // 弹窗中额外勾选的 standard 工作负载（Github 固定，已去重）；Github 已安装时同样执行。
    const extraNames: string[] = [];
    for (const workload of extras) {
      if (workload.id === github.id) continue;
      if (await this.isInstalled(String(op.hostId), workload.id)) continue;
      await this.workloadService.updateStep(opId, 'workload', {
        status: 'RUNNING',
        detail: workload.name,
      });
      const extra = await this.controllerClient.startRuntimeWorkload({
        containerId: String(op.containerId),
        workloadId: workload.id,
        params: {},
        source: 'user',
      });
      await this.workloadService.pollBatch(
        opId,
        String(op.containerId),
        extra.items.map((item) => item.logId),
        'workload',
      );
      extraNames.push(workload.name);
    }

    if (!installed || extraNames.length > 0) {
      await this.workloadService.updateStep(opId, 'workload', {
        status: 'SUCCEEDED',
        detail: [installed ? `${github.name}（已安装）` : github.name, ...extraNames].join('、'),
      });
    }
  }

  private async runGitSetupStep(opId: string, op: Doc): Promise<void> {
    const repoFullName = String(op.repoFullName ?? '');
    const targetPath = String(op.targetPath ?? '');
    // 一机多项目：按 {controllerId, repoFullName} upsert，并显式写 tenantId（D9）。
    await CloudHostGithubBinding.findOneAndUpdate(
      {
        controllerId: op.controllerId,
        tenantId: op.tenantId,
        repoFullName,
      } as any,
      {
        $set: {
          userId: op.userId,
          tenantId: op.tenantId,
          accountId: op.accountId,
          repoFullName,
          targetPath,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );

    const containerKey = await this.resolveHostContainerKey(op.hostId);
    const github = await this.catalog.findGithubPreset(containerKey);
    if (!github) throw new Error('Github 工作负载未配置');
    await this.workloadService.updateStep(opId, 'gitSetup', {
      status: 'RUNNING',
      detail: '正在申请凭据并拉取仓库',
    });
    const result = await this.controllerClient.startRuntimeScript({
      containerId: String(op.containerId),
      workloadId: github.id,
      workloadName: 'Git 项目设置',
      script: GITHUB_SETUP_SCRIPT,
      params: { repoFullName, targetPath },
      source: 'system',
      githubAuth: true,
      githubRepoFullName: repoFullName,
    });
    await this.workloadService.pollBatch(opId, String(op.containerId), [result.logId], 'gitSetup');
    // Issue #304-1：clone 成功后无条件初始化工作目录（与 createSession 开关无关）。
    // 多 Harness 时 session 步骤初始即 SKIPPED、runSessionStep 永不执行，工作区初始化必须前移到这里。
    // ensureWorkspace 为幂等 upsert；抛错则 gitSetup FAILED → operation FAILED，可由 retry 收敛。
    await this.initializeWorkspace(op, targetPath);
    await this.workloadService.updateStep(opId, 'gitSetup', {
      status: 'SUCCEEDED',
      detail: repoFullName,
    });
  }

  /**
   * 初始化工作目录并 CAS 回写 workspaceId（仅空时，不覆盖既有绑定）。
   * `gitSetup` 收尾与 `runSessionStep` 兜底共用；确保工作区创建与 createSession 成败解耦（U-1）。
   */
  private async initializeWorkspace(op: Doc, targetPath: string) {
    const workspace = await this.ensureWorkspace(
      String(op.controllerId),
      String(op.userId),
      targetPath,
    );
    if (op.hostId) {
      await CloudHost.updateOne(
        { _id: op.hostId, ...workingDirectoryBothMissingFilter('workspaceId') },
        { $set: { workingDirectoryId: workspace.id, workspaceId: workspace.id } },
      ).catch((err) => {
        githubLogger.warn(
          { event: 'backfill-workspace-id-failed', err },
          'backfill workingDirectoryId failed',
        );
      });
    }
    return workspace;
  }

  private async runSessionStep(opId: string, op: Doc): Promise<void> {
    const targetPath = String(op.targetPath ?? '');
    try {
      await this.workloadService.updateStep(opId, 'session', {
        status: 'RUNNING',
        detail: targetPath,
      });
      // U-1：workspaceId 与 createSession 成败无关——工作区一旦创建即回写，
      // 否则会话创建失败时 hasDefaultWorkspace 仍为 false，无法区分「无工作区」与「默认会话创建失败」。
      // 初始化已在 gitSetup 收尾执行，此处为幂等兜底（ensureWorkspace upsert + CAS 未命中即 no-op）。
      const workspace = await this.initializeWorkspace(op, targetPath);
      // 会话继承云容器的租户工作区（后台链路无 ALS 上下文，需显式传值，
      // 否则后续 MCP 工具调用会落到个人租户、团队工作区成员不可见）。
      const host = op.hostId
        ? await CloudHost.findById(op.hostId).select('resourceWorkspaceId').lean()
        : null;
      const session = await this.createSession(String(op.userId), {
        controllerId: String(op.controllerId),
        workingDirectoryId: String(workspace.id),
        ...(host?.resourceWorkspaceId
          ? { resourceWorkspaceId: String(host.resourceWorkspaceId) }
          : {}),
        acpServerType: 'opencode',
      });
      // D2：项目会话成功后回填云容器默认会话（CAS：仅当仍为空，避免覆盖既有默认会话）。
      if (op.hostId) {
        await CloudHost.updateOne(
          { _id: op.hostId, defaultSessionId: null },
          { $set: { defaultSessionId: session.id } },
        ).catch((err) => {
          githubLogger.warn(
            { event: 'backfill-default-session-id-failed', err },
            'backfill defaultSessionId failed',
          );
        });
      }
      await CloudHostSetupOperation.updateOne(
        { _id: opId },
        {
          $set: {
            status: 'SUCCEEDED',
            sessionId: session.id,
            error: null,
          },
        },
      );
      await this.workloadService.updateStep(opId, 'session', {
        status: 'SUCCEEDED',
        detail: targetPath,
      });
    } catch (err) {
      const message = sanitizeOperationError(err);
      await this.workloadService.updateStep(opId, 'session', {
        status: 'FAILED',
        detail: `仓库已就绪，请手动创建会话（${message}）`,
      });
      await CloudHostSetupOperation.updateOne(
        { _id: opId },
        { $set: { status: 'SUCCEEDED', error: `仓库已就绪，请手动创建会话：${message}` } },
      );
    }
  }

  private async isInstalled(hostId: string, workloadId: string): Promise<boolean> {
    const container = await CloudContainer.findOne({ hostId }).sort({ createdAt: -1 }).lean();
    const entries = Array.isArray(container?.installedWorkloads)
      ? (container!.installedWorkloads as Array<Record<string, unknown>>)
      : [];
    return entries.some((entry) => String(entry.workloadId) === workloadId);
  }

  private describe(err: unknown): string {
    return sanitizeOperationError(err);
  }
}

export const cloudHostGithubService = new CloudHostGithubService();
