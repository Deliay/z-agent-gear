import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { GitHubAccount } from '../models/github-account.js';
import { GitHubInstallation } from '../models/github-installation.js';
import { User } from '../models/user.js';
import { Workspace } from '../models/workspace.js';
import { TenantMember } from '../models/tenant-member.js';
import { WorkspaceMember } from '../models/workspace-member.js';
import { actorFilter, getWorkspaceContext, WORKSPACE_READ_ONLY_MESSAGE } from './workspace-context.js';
import { getRedisClient } from '../middleware/redis.js';
import { findBoundRepoFullName } from './working-directory-default-branch.js';
import {
  GitHubTrackerError,
  normalizeGitHubHttpError,
} from './github-tracker-errors.js';
import {
  hasNextLinkHeader,
  TRACKER_LABEL_REST_MAX_PAGES,
  TRACKER_LABEL_REST_PAGE_SIZE,
} from './github-tracker-labels.js';
import {
  CHECK_LOG_TAIL_MAX_BYTES,
  excerptFailureText,
  FAILURE_CHECK_CONCLUSIONS,
  FAILURE_EXCERPT_MAX_BYTES,
  TRACKER_LIST_ITEM_LIMIT,
  truncateUtf8HeadWithMarker,
  truncateUtf8TailWithMarker,
  type RepoCheckConclusion,
  type RepoCheckRunData,
  type RepoCheckStatus,
  type RepoIssueCommentData,
  type RepoIssueConnectionData,
  type RepoIssueDetailData,
  type RepoIssueLabelData,
  type RepoIssueState,
  type RepoIssueSummaryData,
  type RepoPullRequestConnectionData,
  type RepoPullRequestDetailData,
  type RepoPullRequestState,
  type RepoPullRequestSummaryData,
  type RepoReviewCommentData,
  type RepoReviewThreadData,
} from './github-tracker-types.js';

/** PR 事实（双通道归一；GraphQL `SessionPullRequest`）。 */
export interface SessionPullRequestFact {
  number: number;
  url: string;
  title: string;
  state: string;
  draft: boolean;
  baseBranch: string;
  headBranch: string;
}

export interface GitHubRepoInfo {
  repoId: number;
  repoName: string;
  fullName: string;
  private: boolean;
  permissions: { read: boolean; write: boolean };
}

export interface GitHubInstallationInfo {
  id: string;
  installationId: number;
  managementUrl: string;
  createdAt: string;
  repos: GitHubRepoInfo[];
}

export interface GitHubAccountInfo {
  id: string;
  githubUserId: number;
  githubLogin: string;
  githubAvatarUrl?: string;
  /** 所属租户工作区 id（多租户二期） */
  workspaceId?: string;
  createdAt: string;
  installations: GitHubInstallationInfo[];
}

const ENCRYPTION_ALGORITHM = 'aes-256-gcm';

/** Issues 联动同步标签的固定颜色与描述（用于识别平台同步过的标签） */
export const ISSUES_LINKAGE_LABEL_COLOR = '0e8a16';
export const ISSUES_LINKAGE_LABEL_DESCRIPTION = '由 z-agent-gear 云容器 Issues 联动同步';

const GITHUB_API = 'https://api.github.com';

/** GitHub REST base：生产默认 api.github.com；测试经 `GITHUB_API_BASE` 指向进程内 mock。 */
function githubApiBase(): string {
  return config.githubApiBaseUrl || GITHUB_API;
}

/** 仓库级 installation token 进程内缓存（不落库、不写日志；到期前 5 分钟作废） */
interface RepoTokenCacheEntry {
  token: string;
  expiresAt: Date;
}
const repoTokenCache = new Map<string, RepoTokenCacheEntry>();
/** 只读权限档案独立缓存（不得与写 token 缓存互相覆盖：仅授予读权限的安装也必须可用） */
const readRepoTokenCache = new Map<string, RepoTokenCacheEntry>();
const TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const READ_REPO_TOKEN_PERMISSIONS: Record<string, 'read'> = {
  contents: 'read',
  issues: 'read',
  pull_requests: 'read',
  checks: 'read',
  actions: 'read',
};

const logger = rootLogger.child({ component: 'github' });

/** 测试用：清空 token 缓存（生产代码不调用） */
export function resetRepoTokenCache(): void {
  repoTokenCache.clear();
  readRepoTokenCache.clear();
}

/** 测试用：仅清空只读 token 缓存（生产代码不调用） */
export function resetReadRepoTokenCache(): void {
  readRepoTokenCache.clear();
}

interface InstallationLike {
  installationId: number;
  accountLogin?: string;
  accountType?: string;
  repos?: Array<{
    fullName?: string;
    permissions?: { read?: boolean; write?: boolean };
  }>;
}

/** GitHubInstallation 无持久化 managementUrl：按既有读路径规则动态派生（User/Organization 两形态）。 */
export function deriveManagementUrl(installation: Pick<InstallationLike, 'accountType' | 'accountLogin' | 'installationId'>): string {
  return installation.accountType === 'Organization'
    ? `https://github.com/organizations/${installation.accountLogin}/settings/installations/${installation.installationId}`
    : `https://github.com/settings/installations/${installation.installationId}`;
}

/** 会话 PR URL → repoFullName + number（仅接受 github.com，拒绝其他 host/畸形 URL）。 */
export function parseGitHubPullRequestUrl(url: string | null | undefined): { repoFullName: string; number: number } | null {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 4 || segments[2] !== 'pull') return null;
  const number = Number(segments[3]);
  if (!Number.isInteger(number) || number <= 0) return null;
  return { repoFullName: `${segments[0]}/${segments[1]}`, number };
}

function tokenCacheKey(accountId: string, repoFullName: string): string {
  return `${accountId}:${repoFullName.toLowerCase()}`;
}

function encrypt(text: string): string {
  const key = Buffer.from(config.githubTokenEncryptionKey, 'hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decrypt(encryptedText: string): string {
  const key = Buffer.from(config.githubTokenEncryptionKey, 'hex');
  const [ivHex, authTagHex, encrypted] = encryptedText.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

export class GitHubService {
  async getAppUrl(userId: string): Promise<{ url: string; state: string }> {
    const state = crypto.randomUUID();
    const baseUrl = config.githubAppUrl || `https://github.com/apps/${config.githubAppId}`;
    const url = `${baseUrl}/installations/new?state=${state}`;
    return { url, state };
  }

  /**
   * 解析 OAuth 绑定落点（多租户二期）：state 携带发起绑定的工作区；
   * 校验租户成员资格与 normal 工作区成员资格，全局工作区 + developer 拒绝（只读红线）。
   * 缺失 workspaceId（一期旧 state）回退个人租户全局工作区。
   */
  private async resolveSetupWorkspace(
    userId: string,
    workspaceId?: string,
  ): Promise<{ workspaceId: string; tenantId: string }> {
    if (!workspaceId) {
      const user = await User.findById(userId).select('tenantId').lean();
      const tenantId = user?.tenantId ? String(user.tenantId) : userId;
      const global = await Workspace.findOne({ tenantId, type: 'global' }).select('_id').lean();
      return { workspaceId: global ? String(global._id) : '', tenantId };
    }
    if (!mongoose.isValidObjectId(workspaceId)) throw new Error('workspace not found');
    const workspace = await Workspace.findById(workspaceId).lean();
    if (!workspace) throw new Error('workspace not found');
    const tenantId = String(workspace.tenantId);
    const membership = await TenantMember.findOne({ tenantId, userId }).lean();
    if (!membership) throw new Error('workspace not found');
    const role = membership.role === 'admin' ? 'admin' : 'developer';
    const type = workspace.type === 'global' ? 'global' : 'normal';
    if (type === 'global' && role === 'developer') {
      throw new Error(WORKSPACE_READ_ONLY_MESSAGE);
    }
    if (type === 'normal' && role !== 'admin') {
      const join = await WorkspaceMember.findOne({ workspaceId: workspace._id, userId }).lean();
      if (!join) throw new Error('workspace not found');
    }
    return { workspaceId: String(workspace._id), tenantId };
  }

  async handleSetup(params: {
    installationId: number;
    state: string;
    userId: string;
    workspaceId?: string;
  }): Promise<void> {
    const tokenResponse = await this.getInstallationToken(params.installationId);
    const accountInfo = await this.getInstallationAccount(params.installationId);
    const repos = await this.getRepositories(tokenResponse.token);
    const { workspaceId, tenantId } = await this.resolveSetupWorkspace(
      params.userId,
      params.workspaceId,
    );

    const encryptedToken = encrypt(tokenResponse.token);
    // 阻断-F：upsert 键与唯一索引 {tenantId,workspaceId,githubUserId} 对齐；userId 仅首次落创建者
    const accountFilter = {
      // githubaccounts.tenantId/workspaceId 为 String 口径（F8）
      tenantId,
      workspaceId,
      githubUserId: accountInfo.id,
    };
    let account;
    try {
      account = await GitHubAccount.findOneAndUpdate(
        accountFilter,
        {
          $set: {
            tenantId,
            workspaceId,
            githubUserId: accountInfo.id,
            githubLogin: accountInfo.login,
            githubAvatarUrl: accountInfo.avatar_url,
            accessToken: encryptedToken,
            tokenExpiresAt: tokenResponse.expiresAt,
          },
          $setOnInsert: { userId: params.userId },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        account = await GitHubAccount.findOneAndUpdate(
          accountFilter,
          {
            $set: {
              githubLogin: accountInfo.login,
              githubAvatarUrl: accountInfo.avatar_url,
              accessToken: encryptedToken,
              tokenExpiresAt: tokenResponse.expiresAt,
            },
          },
          { returnDocument: 'after' },
        );
      } else {
        throw err;
      }
    }
    if (!account) throw new Error('account not found');

    await GitHubInstallation.findOneAndUpdate(
      { installationId: params.installationId },
      {
        accountId: (account as unknown as { _id: unknown })._id,
        githubUserId: accountInfo.id,
        installationId: params.installationId,
        accountLogin: accountInfo.login,
        accountType: accountInfo.type,
        repos: repos.map((r: Record<string, any>) => ({
          repoId: r.id,
          repoName: r.name,
          fullName: r.full_name,
          private: r.private,
          permissions: {
            read: r.permissions.pull || r.permissions.push || r.permissions.admin,
            write: r.permissions.push || r.permissions.admin,
          },
        })),
      },
      { upsert: true, returnDocument: 'after' },
    ).lean();
  }

  /** 同一 GitHub 用户在各工作区的绑定共享同一份安装数据（按 githubUserId 关联；旧行按 accountId 兜底）。 */
  async installationsForAccount(account: {
    _id: unknown;
    githubUserId: number;
  }): Promise<Array<Record<string, any>>> {
    const accountRef = mongoose.isValidObjectId(account._id)
      ? new mongoose.Types.ObjectId(String(account._id))
      : account._id;
    const query = GitHubInstallation.find({
      $or: [
        { githubUserId: account.githubUserId },
        { accountId: accountRef as never },
      ],
    }) as unknown as { lean?: () => Promise<unknown> };
    const rows = (typeof query.lean === 'function'
      ? await query.lean()
      : await (query as unknown as Promise<unknown>)) as Array<Record<string, any>>;
    // 旧行补齐 githubUserId（幂等）
    const legacyIds = rows
      .filter((row) => row.githubUserId === null || row.githubUserId === undefined)
      .map((row) => row._id);
    if (legacyIds.length > 0) {
      await GitHubInstallation.updateMany(
        { _id: { $in: legacyIds } },
        { $set: { githubUserId: account.githubUserId } },
      );
      for (const row of rows) {
        if (row.githubUserId === null || row.githubUserId === undefined) {
          row.githubUserId = account.githubUserId;
        }
      }
    }
    return rows.filter(
      (row) =>
        row.githubUserId === account.githubUserId ||
        String(row.accountId) === String(account._id),
    );
  }

  async getAccounts(userId: string): Promise<GitHubAccountInfo[]> {
    const accounts = await GitHubAccount.find(actorFilter(userId)).lean();
    const installationsByUser = new Map<number, Array<Record<string, any>>>();
    for (const account of accounts) {
      if (!installationsByUser.has(account.githubUserId)) {
        installationsByUser.set(
          account.githubUserId,
          await this.installationsForAccount(account as { _id: unknown; githubUserId: number }),
        );
      }
    }

    return accounts.map(account => ({
      id: account._id.toString(),
      githubUserId: account.githubUserId,
      githubLogin: account.githubLogin,
      githubAvatarUrl: account.githubAvatarUrl ?? undefined,
      workspaceId: account.workspaceId ? String(account.workspaceId) : '',
      createdAt: account.createdAt instanceof Date ? account.createdAt.toISOString() : String(account.createdAt),
      installations: (installationsByUser.get(account.githubUserId) ?? [])
        .map(i => ({
          id: i._id.toString(),
          installationId: i.installationId,
          managementUrl: deriveManagementUrl({
            accountType: i.accountType,
            accountLogin: i.accountLogin,
            installationId: i.installationId,
          }),
          createdAt: i.createdAt instanceof Date ? i.createdAt.toISOString() : String(i.createdAt),
          repos: (i.repos || []).map((r: Record<string, any>) => ({
            id: String(r.repoId),
            repoId: r.repoId,
            repoName: r.repoName,
            fullName: r.fullName,
            private: r.private,
            permissions: { read: r.permissions?.read ?? false, write: r.permissions?.write ?? false },
          })),
        })),
    }));
  }

  /**
   * 个人租户绑定的 GitHub 帐号（「导入Github帐号信息」弹窗数据源）。
   *
   * 口径：`User.accountId` → 同账户全部 users → 各自 personal 租户 id（personal 租户 `_id` 复用 userId）
   * → `GitHubAccount.find({ tenantId ∈ personalTenantIds, workspaceId ∈ {null, 本租户全局工作区} })`，
   * 排除普通（team）工作区副本，保证弹窗只列「个人租户绑定」帐号。
   */
  async getPersonalAccounts(userId: string): Promise<GitHubAccountInfo[]> {
    if (!mongoose.isValidObjectId(userId)) return [];
    const me = await User.findById(userId).select('accountId').lean();
    const accountId = (me as { accountId?: unknown } | null)?.accountId;
    if (!accountId) return [];

    const sameAccountUsers = await User.find({ accountId }).select('_id').lean();
    const personalTenantIds = sameAccountUsers.map((user) => String(user._id));
    if (personalTenantIds.length === 0) return [];

    const globalWorkspaces = await Workspace.find({
      tenantId: { $in: personalTenantIds },
      type: 'global',
    })
      .select('_id')
      .lean();
    const workspaceIds = globalWorkspaces.map((workspace) => String(workspace._id));

    // 绕过 workspace-scope：显式按个人租户 + 全局工作区过滤（个人租户可能不是当前工作区）
    const accounts = await mongoose.connection
      .collection('githubaccounts')
      .find({
        tenantId: { $in: personalTenantIds },
        $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }, { workspaceId: { $in: workspaceIds } }],
      })
      .toArray();

    const installationsByUser = new Map<number, Array<Record<string, any>>>();
    for (const account of accounts) {
      const githubUserId = Number(account.githubUserId);
      if (!installationsByUser.has(githubUserId)) {
        installationsByUser.set(
          githubUserId,
          await this.installationsForAccount(account as { _id: unknown; githubUserId: number }),
        );
      }
    }

    return accounts.map((account) => ({
      id: String(account._id),
      githubUserId: Number(account.githubUserId),
      githubLogin: String(account.githubLogin),
      githubAvatarUrl: account.githubAvatarUrl ? String(account.githubAvatarUrl) : undefined,
      workspaceId: account.workspaceId ? String(account.workspaceId) : '',
      createdAt:
        account.createdAt instanceof Date ? account.createdAt.toISOString() : String(account.createdAt),
      installations: (installationsByUser.get(Number(account.githubUserId)) ?? []).map((i) => ({
        id: i._id.toString(),
        installationId: i.installationId,
        managementUrl: deriveManagementUrl({
          accountType: i.accountType,
          accountLogin: i.accountLogin,
          installationId: i.installationId,
        }),
        createdAt: i.createdAt instanceof Date ? i.createdAt.toISOString() : String(i.createdAt),
        repos: (i.repos || []).map((r: Record<string, any>) => ({
          id: String(r.repoId),
          repoId: r.repoId,
          repoName: r.repoName,
          fullName: r.fullName,
          private: r.private,
          permissions: { read: r.permissions?.read ?? false, write: r.permissions?.write ?? false },
        })),
      })),
    }));
  }

  /**
   * 同账号的其它工作区/租户绑定行（阻断-I）：必须绕过 workspace-scope 读过滤，
   * 否则「最后一个绑定」判定会被当前可见集收窄而误删共享安装数据。
   * 单测无 DB 连接时回退普通查询（mock 友好）。
   */
  private async findSurvivingBindings(account: {
    _id: unknown;
    githubUserId: number;
  }): Promise<Array<{ _id: unknown }>> {
    const db = mongoose.connection.db;
    if (!db) {
      return (await GitHubAccount.find({
        githubUserId: account.githubUserId,
        _id: { $ne: account._id },
      })
        .select('_id')
        .lean()) as Array<{ _id: unknown }>;
    }
    return (await db
      .collection('githubaccounts')
      .find({ githubUserId: account.githubUserId, _id: { $ne: account._id as never } })
      .project({ _id: 1 })
      .toArray()) as Array<{ _id: unknown }>;
  }

  async unbindAccount(userId: string, accountId: string): Promise<boolean> {
    const account = await GitHubAccount.findOne({ _id: accountId, ...actorFilter(userId) });
    if (!account) return false;

    // 多租户二期：共享读可能命中全局/他人工作区行；写（解绑）仅允许当前工作区自身行，
    // 越界统一 Not found（在删除安装数据之前校验，避免“假成功 + 半删除”）。
    const context = getWorkspaceContext();
    if (context?.readOnly) throw new Error(WORKSPACE_READ_ONLY_MESSAGE);
    if (context && String(account.workspaceId ?? '') !== context.id) {
      throw new Error('workspace not found');
    }

    const installations = await this.installationsForAccount(
      account as unknown as { _id: unknown; githubUserId: number },
    );
    // 同一 GitHub 账号可能在其他工作区仍有绑定行：只有最后一个绑定才卸载 App 并清理安装数据，
    // 否则把安装行 accountId 改指存活绑定（避免“改嫁”与误删）。
    const survivors = await this.findSurvivingBindings(account as unknown as {
      _id: unknown;
      githubUserId: number;
    });
    if (survivors.length === 0) {
      for (const inst of installations) {
        try {
          await this.uninstallApp(Number(inst.installationId));
        } catch {
          // ignore uninstall failure — clean up local data regardless
        }
      }
      await GitHubInstallation.deleteMany({ githubUserId: account.githubUserId });
    } else if (installations.length > 0) {
      await GitHubInstallation.updateMany(
        { githubUserId: account.githubUserId },
        { $set: { accountId: survivors[0]._id } },
      );
    }

    await GitHubAccount.deleteOne({ _id: accountId, ...actorFilter(userId) });
    return true;
  }

  async refreshInstallations(userId: string, accountId: string): Promise<GitHubAccountInfo | undefined> {
    const account = await GitHubAccount.findOne({ _id: accountId, ...actorFilter(userId) });
    if (!account) throw new Error('Account not found');

    // 阻断-G：刷新写安装数据属于写操作，与 unbind 同款前置校验（只读/越界）
    const context = getWorkspaceContext();
    if (context?.readOnly) throw new Error(WORKSPACE_READ_ONLY_MESSAGE);
    if (context && String(account.workspaceId ?? '') !== context.id) {
      throw new Error('workspace not found');
    }

    const token = decrypt(account.accessToken);
    const repos = await this.getRepositories(token);

    const installations = await this.installationsForAccount(
      account as unknown as { _id: unknown; githubUserId: number },
    );
    for (const inst of installations) {
      const doc = await GitHubInstallation.findById(inst._id);
      if (!doc) continue;
      doc.repos = repos.map((r: Record<string, any>) => ({
        repoId: r.id,
        repoName: r.name,
        fullName: r.full_name,
        private: r.private,
        permissions: {
          read: r.permissions.pull || r.permissions.push || r.permissions.admin,
          write: r.permissions.push || r.permissions.admin,
        },
      })) as any;
      await doc.save();
    }

    const accounts = await this.getAccounts(userId);
    return accounts.find(a => a.id === accountId);
  }

  async handleSetupUpdate(installationId: number): Promise<void> {
    const installation = await GitHubInstallation.findOne({ installationId });
    if (!installation) return;

    const tokenResponse = await this.getInstallationToken(installationId);
    const repos = await this.getRepositories(tokenResponse.token);

    installation.repos = repos.map((r: Record<string, any>) => ({
      repoId: r.id,
      repoName: r.name,
      fullName: r.full_name,
      private: r.private,
      permissions: {
        read: r.permissions.pull || r.permissions.push || r.permissions.admin,
        write: r.permissions.push || r.permissions.admin,
      },
    })) as any;
    await installation.save();
  }

  /**
   * 签发仅对目标仓库有效的 installation token，权限与 App 安装授权保持一致：
   * actions / contents / checks / deployments / environments / issues / pull_requests / workflows 均为 write。
   * 错误信息不含 GitHub 响应体，避免泄露凭据/内部细节。
   * 进程内缓存复用：命中要求剩余有效期 > `options.minRemainingMs`（缺省 5 分钟，保持 Check Runs 等
   * 既有调用方行为）；容器凭据端点传 55 分钟（`CONTAINER_CREDENTIAL_MIN_REMAINING_MS`），
   * 避免 50 分钟续期拿到只剩 10 分钟的近过期 token。
   */
  async createRepoScopedToken(
    accountId: string,
    repoFullName: string,
    options?: { minRemainingMs?: number },
  ): Promise<{ token: string; expiresAt: Date }> {
    const account = await GitHubAccount.findById(accountId).lean();
    if (!account) throw new Error('account not found');

    const cached = this.readCachedToken(
      String(account._id),
      repoFullName,
      options?.minRemainingMs,
    );
    if (cached) return cached;

    const installations = await this.installationsForAccount(account as unknown as { _id: unknown; githubUserId: number });
    const match = installations.find((installation) =>
      (installation.repos ?? []).some(
        (repo: { fullName: string }) => repo.fullName.toLowerCase() === repoFullName.toLowerCase(),
      ),
    );
    if (!match) throw new Error('repository is not authorized');

    return this.mintRepoToken(String(account._id), match.installationId, repoFullName);
  }

  /**
   * 解析用户可见 GitHub 账号/安装中目标仓库的只读授权快照（不签发 token、不读缓存、不做负缓存）。
   * 未命中返回 null；调用方按「无可见账号/安装 → GITHUB_NOT_BOUND，否则 GITHUB_REPO_NOT_AUTHORIZED」归一。
   */
  async resolveRepoReadAuthorization(
    userId: string,
    repoFullName: string,
  ): Promise<{
    accountId: string;
    installationId: number;
    managementUrl: string;
    repoFullName: string;
  } | null> {
    const target = repoFullName.trim().toLowerCase();
    const accounts = await GitHubAccount.find(actorFilter(userId)).sort({ createdAt: 1 }).lean();
    for (const account of accounts) {
      const installations = await this.installationsForAccount(
        account as unknown as { _id: unknown; githubUserId: number },
      );
      for (const installation of installations) {
        const repos = (installation.repos ?? []) as Array<{
          fullName?: string;
          permissions?: { read?: boolean };
        }>;
        const matched = repos.some(
          (repo) =>
            String(repo.fullName ?? '').toLowerCase() === target && repo.permissions?.read === true,
        );
        if (!matched) continue;
        return {
          accountId: String(account._id),
          installationId: Number(installation.installationId),
          managementUrl: deriveManagementUrl({
            accountType: installation.accountType,
            accountLogin: installation.accountLogin,
            installationId: Number(installation.installationId),
          }),
          repoFullName,
        };
      }
    }
    return null;
  }

  /**
   * 只读权限档案：独立缓存（readRepoTokenCache）与既有写档案隔离；
   * 仅申请 metadata: read（GitHub 隐式）+ contents/issues/pull_requests/checks/actions: read。
   * 403/422 权限类失败归一 GITHUB_SCOPE_INSUFFICIENT（不泄露 GitHub 响应体/token）。
   */
  async createRepoScopedReadToken(
    accountId: string,
    repoFullName: string,
    options?: { minRemainingMs?: number; managementUrl?: string },
  ): Promise<{ token: string; expiresAt: Date }> {
    const account = await GitHubAccount.findById(accountId).lean();
    if (!account) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');

    const cached = this.readCachedToken(
      String(account._id),
      repoFullName,
      options?.minRemainingMs,
      readRepoTokenCache,
    );
    if (cached) return cached;

    const installations = await this.installationsForAccount(
      account as unknown as { _id: unknown; githubUserId: number },
    );
    const target = repoFullName.trim().toLowerCase();
    const match = installations.find((installation) =>
      ((installation.repos ?? []) as Array<{ fullName?: string; permissions?: { read?: boolean } }>).some(
        (repo) => String(repo.fullName ?? '').toLowerCase() === target && repo.permissions?.read === true,
      ),
    );
    if (!match) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');

    const managementUrl =
      options?.managementUrl ??
      deriveManagementUrl({
        accountType: match.accountType,
        accountLogin: match.accountLogin,
        installationId: Number(match.installationId),
      });
    return this.mintReadRepoToken(
      String(account._id),
      Number(match.installationId),
      repoFullName,
      managementUrl,
    );
  }

  /**
   * 按用户解析仓库级 token：遍历该用户绑定的 GitHub 帐号，首个授权目标仓库的安装胜出。
   * 供 Check Runs 同步链路使用（用户会话只携带 userId，不携带账号 ID）。
   */
  async createRepoScopedTokenForUser(
    userId: string,
    repoFullName: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const accounts = await GitHubAccount.find(actorFilter(userId)).lean();
    for (const account of accounts) {
      const accountId = String(account._id);
      const cached = this.readCachedToken(accountId, repoFullName);
      if (cached) return cached;

      const installations = await this.installationsForAccount(account as unknown as { _id: unknown; githubUserId: number });
      const match = installations.find((installation) =>
        (installation.repos ?? []).some(
          (repo: { fullName: string }) => repo.fullName.toLowerCase() === repoFullName.toLowerCase(),
        ),
      );
      if (match) {
        return this.mintRepoToken(accountId, match.installationId, repoFullName);
      }
    }
    throw new Error('repository is not authorized');
  }

  /**
   * 读缓存：先按硬余量（5 分钟）作废，再按调用方要求的 `minRemainingMs` 判定命中。
   * 未达调用方要求但仍在硬余量之上时**只 miss 不删除**——小余量调用方（Check Runs 等）仍可复用，
   * 需要更长余量的调用方（容器 50 分钟续期）自行重新签发。
   */
  private readCachedToken(
    accountId: string,
    repoFullName: string,
    minRemainingMs: number = TOKEN_EXPIRY_MARGIN_MS,
    cache: Map<string, RepoTokenCacheEntry> = repoTokenCache,
  ): { token: string; expiresAt: Date } | null {
    const key = tokenCacheKey(accountId, repoFullName);
    const entry = cache.get(key);
    if (!entry) return null;
    const remainingMs = entry.expiresAt.getTime() - Date.now();
    if (remainingMs <= TOKEN_EXPIRY_MARGIN_MS) {
      cache.delete(key);
      return null;
    }
    if (remainingMs <= minRemainingMs) return null;
    return { token: entry.token, expiresAt: entry.expiresAt };
  }

  private async mintReadRepoToken(
    accountId: string,
    installationId: number,
    repoFullName: string,
    managementUrl?: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const repoName = repoFullName.split('/').pop();
    if (!repoName) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');

    let appJwt: string;
    try {
      appJwt = this.createAppJwt();
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }

    let response: Response;
    try {
      response = await githubFetchWithTimeout(
        `${githubApiBase()}/app/installations/${installationId}/access_tokens`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${appJwt}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            repositories: [repoName],
            permissions: READ_REPO_TOKEN_PERMISSIONS,
          }),
        },
      );
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    if (!response.ok) {
      throw normalizeGitHubHttpError({
        status: response.status,
        headers: response.headers,
        context: 'generic',
        managementUrl,
        permissionHint: response.status === 403 || response.status === 422,
      });
    }
    let data: { token?: string; expires_at?: string };
    try {
      data = (await response.json()) as { token?: string; expires_at?: string };
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    if (!data.token || !data.expires_at) throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    const issued = { token: data.token, expiresAt: new Date(data.expires_at) };
    readRepoTokenCache.set(tokenCacheKey(accountId, repoFullName), issued);
    return issued;
  }

  private async mintRepoToken(
    accountId: string,
    installationId: number,
    repoFullName: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const repoName = repoFullName.split('/').pop();
    if (!repoName) throw new Error('repository is not authorized');

    const appJwt = this.createAppJwt();
    const response = await fetch(
      `${githubApiBase()}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repositories: [repoName],
          permissions: {
            actions: 'write',
            checks: 'write',
            contents: 'write',
            deployments: 'write',
            environments: 'write',
            issues: 'write',
            pull_requests: 'write',
            workflows: 'write',
          },
        }),
      },
    );
    if (!response.ok) throw new Error('failed to issue github token');
    const data = (await response.json()) as { token?: string; expires_at?: string };
    if (!data.token || !data.expires_at) throw new Error('failed to issue github token');
    const issued = { token: data.token, expiresAt: new Date(data.expires_at) };
    repoTokenCache.set(tokenCacheKey(accountId, repoFullName), issued);
    return issued;
  }

  /** 读取仓库默认分支（GitHub API）；任何失败（未授权/404/网络）返回 null，由候选探测兜底。 */
  async getRepoDefaultBranch(userId: string, repoFullName: string): Promise<string | null> {
    try {
      const token = await this.repoToken(userId, repoFullName);
      const response = await fetch(`${githubApiBase()}/repos/${repoFullName}`, {
        headers: this.githubHeaders(token),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { default_branch?: unknown };
      return typeof data.default_branch === 'string' && data.default_branch
        ? data.default_branch
        : null;
    } catch {
      return null;
    }
  }

  /** 确保仓库存在同名标签（存在即返回；并发创建 422 视为幂等成功）。 */
  async ensureIssueLabel(userId: string, repoFullName: string, name: string): Promise<void> {
    const token = await this.repoToken(userId, repoFullName);
    const base = `${githubApiBase()}/repos/${repoFullName}/labels`;
    const existing = await fetch(`${base}/${encodeURIComponent(name)}`, {
      headers: this.githubHeaders(token),
    });
    if (existing.ok) return;
    if (existing.status !== 404) throw new Error(`label sync failed: ${repoFullName}`);

    const created = await fetch(base, {
      method: 'POST',
      headers: this.githubHeaders(token),
      body: JSON.stringify({
        name,
        color: ISSUES_LINKAGE_LABEL_COLOR,
        description: ISSUES_LINKAGE_LABEL_DESCRIPTION,
      }),
    });
    if (created.ok || created.status === 422) return;
    throw new Error(`label sync failed: ${repoFullName}`);
  }

  /** 删除仓库同名标签（404 视为成功）。 */
  async deleteIssueLabel(userId: string, repoFullName: string, name: string): Promise<void> {
    const token = await this.repoToken(userId, repoFullName);
    const response = await fetch(
      `${githubApiBase()}/repos/${repoFullName}/labels/${encodeURIComponent(name)}`,
      { method: 'DELETE', headers: this.githubHeaders(token) },
    );
    if (!response.ok && response.status !== 404) {
      throw new Error(`label delete failed: ${repoFullName}`);
    }
  }

  /** 发布 Issue 评论，返回 comment id。 */
  async createIssueComment(
    userId: string,
    repoFullName: string,
    issueNumber: number,
    body: string,
  ): Promise<number> {
    const token = await this.repoToken(userId, repoFullName);
    const response = await fetch(
      `${githubApiBase()}/repos/${repoFullName}/issues/${issueNumber}/comments`,
      {
        method: 'POST',
        headers: this.githubHeaders(token),
        body: JSON.stringify({ body }),
      },
    );
    if (!response.ok) throw new Error(`issue comment failed: ${repoFullName}`);
    const data = (await response.json()) as { id?: number };
    if (typeof data.id !== 'number') throw new Error(`issue comment failed: ${repoFullName}`);
    return data.id;
  }

  /** 解析仓库归属账号（`GitHubInstallation.repos[].fullName` 大小写不敏感反查，多匹配取首个）。 */
  async resolveRepoAccount(userId: string, repoFullName: string): Promise<string> {
    const target = repoFullName.trim().toLowerCase();
    const accounts = await GitHubAccount.find(actorFilter(userId)).sort({ createdAt: 1 }).lean();
    for (const account of accounts) {
      const installations = await this.installationsForAccount(account as unknown as { _id: unknown; githubUserId: number });
      const matched = installations.some((installation) =>
        (installation.repos ?? []).some((repo: { fullName: string }) => repo.fullName.toLowerCase() === target),
      );
      if (matched) return account._id.toString();
    }
    throw new Error(`repo not authorized: ${repoFullName}`);
  }

  private githubHeaders(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    };
  }

  private async repoToken(userId: string, repoFullName: string): Promise<string> {
    const accountId = await this.resolveRepoAccount(userId, repoFullName);
    const { token } = await this.createRepoScopedToken(accountId, repoFullName);
    return token;
  }

  private async getInstallationToken(installationId: number): Promise<{ token: string; expiresAt: Date }> {
    const appJwt = this.createAppJwt();
    const response = await fetch(
      `${githubApiBase()}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
        },
      },
    );
    if (!response.ok) throw new Error(`Failed to get installation token: ${response.status}`);
    const data = await response.json() as any;
    return { token: data.token, expiresAt: new Date(data.expires_at) };
  }

  private createAppJwt(): string {
    const privateKey = config.githubAppPrivateKey;
    if (!privateKey) {
      throw new Error('GitHub App private key is not configured');
    }
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iat: now - 60,
      exp: now + 600,
      iss: config.githubAppId,
    };
    return jwt.sign(payload, privateKey, { algorithm: 'RS256' });
  }

  private async getInstallationAccount(installationId: number): Promise<{ id: number; login: string; avatar_url: string; type: 'User' | 'Organization' }> {
    const appJwt = this.createAppJwt();
    const response = await fetch(
      `${githubApiBase()}/app/installations/${installationId}`,
      {
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
        },
      },
    );
    if (!response.ok) throw new Error('Failed to get installation account info');
    const data = await response.json() as any;
    return data.account;
  }

  private async getRepositories(token: string): Promise<any[]> {
    const response = await fetch(`${githubApiBase()}/installation/repositories`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error('Failed to get repositories');
    const data = await response.json() as any;
    return data.repositories;
  }

  private async uninstallApp(installationId: number): Promise<void> {
    const appJwt = this.createAppJwt();
    const response = await fetch(
      `${githubApiBase()}/app/installations/${installationId}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
        },
      },
    );
    if (!response.ok && response.status !== 404) {
      throw new Error(`Failed to uninstall app: ${response.status}`);
    }
  }

  /**
   * 解析 GitHub App bot 身份（提交身份来源）。
   *
   * `createAppJwt()` → `GET /app` 取 `slug` → `GET /users/{slug}[bot]`（**匿名**公开读取）取 `id`；
   * 组装 `{ slug, botUserId, name, email }`，邮箱固定为 GitHub noreply 形式。
   *
   * 缓存：Redis `github:app-bot-identity` 成功 TTL 24h、失败 sentinel 60s（防击穿），
   * 进程内 Map 同口径兜底。任何异常一律返回 `null`（调用方按 `unset` 降级），
   * 告警不含 JWT / slug 以外的敏感信息。
   */
  async resolveAppBotIdentity(): Promise<AppBotIdentity | null> {
    const cached = readBotIdentityMemory();
    if (cached !== undefined) return cached;

    const redis = safeRedis();
    if (redis) {
      try {
        const raw = await redis.get(APP_BOT_IDENTITY_CACHE_KEY);
        if (raw === APP_BOT_IDENTITY_FAIL_SENTINEL) {
          writeBotIdentityMemory(null, Date.now() + APP_BOT_IDENTITY_FAIL_TTL_MS);
          return null;
        }
        if (raw) {
          const parsed = parseBotIdentity(raw);
          if (parsed) {
            writeBotIdentityMemory(parsed, Date.now() + APP_BOT_IDENTITY_TTL_MS);
            return parsed;
          }
        }
      } catch {
        // Redis 不可用：继续走外部解析（内存兜底仍然生效）。
      }
    }

    try {
      const identity = await this.fetchAppBotIdentity();
      await writeBotIdentityCache(identity);
      return identity;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      // 只记录状态 / 结构错误，绝不记录 JWT 或身份之外的响应内容。
      logger.warn({ event: 'bot-identity-unavailable', reason }, 'app bot identity unavailable');
      await writeBotIdentityCache(null);
      return null;
    }
  }

  private async fetchAppBotIdentity(): Promise<AppBotIdentity> {
    const appJwt = this.createAppJwt();
    const base = config.githubApiBaseUrl || GITHUB_API;
    const headers = {
      Authorization: `Bearer ${appJwt}`,
      Accept: 'application/vnd.github+json',
    };

    const appResponse = await fetchWithTimeout(`${base}/app`, headers);
    if (!appResponse.ok) throw new Error(`GET /app failed: ${appResponse.status}`);
    const app = (await appResponse.json()) as { slug?: unknown };
    const slug = typeof app.slug === 'string' ? app.slug.trim() : '';
    if (!slug) throw new Error('GET /app response missing slug');

    const botLogin = `${slug}[bot]`;
    // `GET /users/{login}` 是公开端点，**不支持 App JWT 认证**（GitHub 只允许 JWT 访问
    // `/app`、`/app/installations/*` 等少数端点）。携带 JWT 时 GitHub 返回
    // `401 Bad credentials`（公开数据也拒绝非该端点凭据），导致 bot 身份永远解析失败、
    // Worktree 共同作者静默降级（#567）。这里只带 Accept，匿名读取公开用户。
    const userResponse = await fetchWithTimeout(
      `${base}/users/${encodeURIComponent(botLogin)}`,
      { Accept: 'application/vnd.github+json' },
    );
    if (!userResponse.ok) {
      throw new Error(`GET /users/${botLogin} failed: ${userResponse.status}`);
    }
    const user = (await userResponse.json()) as { id?: unknown };
    const botUserId = typeof user.id === 'number' ? user.id : Number.NaN;
    if (!Number.isFinite(botUserId)) {
      throw new Error('GET /users/{slug}[bot] response missing id');
    }

    return {
      slug,
      botUserId,
      name: botLogin,
      email: `${botUserId}+${botLogin}@users.noreply.github.com`,
    };
  }

  /**
   * 将 `origin` 远端 URL 归一为 `owner/repo`：
   * 支持 `https://github.com/owner/repo(.git)`、`git@github.com:owner/repo(.git)`、
   * `ssh://git@github.com/owner/repo(.git)`，大小写归一（GitHub 仓库名大小写不敏感）。
   */
  normalizeOriginToRepoFullName(originUrl: string | null | undefined): string | null {
    const raw = typeof originUrl === 'string' ? originUrl.trim() : '';
    if (!raw) return null;
    let path = '';
    let host = '';
    const sshMatch = raw.match(/^git@([^:]+):(.+)$/);
    const sshUrlMatch = raw.match(/^ssh:\/\/[^/]+\/(.+)$/);
    if (sshMatch) {
      host = sshMatch[1];
      path = sshMatch[2];
    } else if (sshUrlMatch) {
      try {
        host = new URL(raw).hostname;
      } catch {
        return null;
      }
      path = sshUrlMatch[1];
    } else {
      try {
        const url = new URL(raw);
        host = url.hostname;
        path = url.pathname.replace(/^\/+/, '');
      } catch {
        return null;
      }
    }
    // 仅接受 github.com：GitLab / GitHub Enterprise 等 host 一律 null，交由 gh 回退，避免误投同名仓库。
    if (host.toLowerCase() !== 'github.com') return null;
    const cleaned = path.replace(/\.git$/i, '').replace(/\/+$/, '').trim();
    const segments = cleaned.split('/').filter(Boolean);
    if (segments.length !== 2) return null;
    return `${segments[0]}/${segments[1]}`.toLowerCase();
  }

  /** 当前分支既有 open PR（幂等 view-or-create 的查询面）。 */
  async findOpenPullRequest(
    userId: string,
    repoFullName: string,
    headBranch: string,
  ): Promise<SessionPullRequestFact | null> {
    const owner = repoFullName.split('/')[0];
    const params = new URLSearchParams({
      head: `${owner}:${headBranch}`,
      state: 'open',
    });
    const rows = await this.listPullRequests(userId, repoFullName, params);
    return rows[0] ?? null;
  }

  /** 当前分支最近一次 PR（open 优先，其次最近 closed/merged；`state=all` 按 updated 倒序）。 */
  async listRecentPullRequest(
    userId: string,
    repoFullName: string,
    headBranch: string,
  ): Promise<SessionPullRequestFact | null> {
    const owner = repoFullName.split('/')[0];
    const params = new URLSearchParams({
      head: `${owner}:${headBranch}`,
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: '10',
    });
    const rows = await this.listPullRequests(userId, repoFullName, params);
    return rows.find((row) => row.state === 'open') ?? rows[0] ?? null;
  }

  /** GitHub App REST 创建 PR（`pull_requests: write`）。 */
  async createPullRequest(
    userId: string,
    repoFullName: string,
    input: { title: string; body?: string; base: string; head: string; draft?: boolean },
  ): Promise<SessionPullRequestFact> {
    const token = await this.repoToken(userId, repoFullName);
    const response = await fetch(`${githubApiBase()}/repos/${repoFullName}/pulls`, {
      method: 'POST',
      headers: this.githubHeaders(token),
      body: JSON.stringify({
        title: input.title,
        body: input.body ?? '',
        base: input.base,
        head: input.head,
        draft: input.draft === true,
      }),
    });
    if (!response.ok) throw new Error(`create pull request failed: ${repoFullName}`);
    const data = (await response.json()) as Record<string, unknown>;
    return this.mapPullRequestFact(data);
  }

  /**
   * PR 三来源仓库解析：origin 归一（授权快照命中优先）→ 云容器绑定仓库；均未命中返回 null（走 gh 回退）。
   */
  async resolveRepoFullNameForSession(
    userId: string,
    controllerId: string,
    workspacePath: string,
    originUrl?: string | null,
  ): Promise<string | null> {
    const normalized = this.normalizeOriginToRepoFullName(originUrl);
    if (normalized) {
      try {
        await this.resolveRepoAccount(userId, normalized);
        return normalized;
      } catch {
        // origin 未授权：继续绑定仓库来源
      }
    }
    try {
      return await findBoundRepoFullName(controllerId, workspacePath);
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // 只读 GitHub Tracker 客户端（Issue #892 / #515）：10s 超时 + 统一错误归一。
  // ---------------------------------------------------------------------------

  private attachReadContext(
    err: unknown,
    managementUrl?: string,
  ): GitHubTrackerError {
    if (err instanceof GitHubTrackerError) {
      if (err.code === 'GITHUB_SCOPE_INSUFFICIENT' && managementUrl && !err.managementUrl) {
        return new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', err.message, {
          managementUrl,
          ...(typeof err.retryAfterSeconds === 'number'
            ? { retryAfterSeconds: err.retryAfterSeconds }
            : {}),
        });
      }
      if (err.code === 'GITHUB_RATE_LIMITED' && typeof err.retryAfterSeconds === 'number') {
        return err;
      }
      return err;
    }
    return new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
  }

  private async readToken(
    accountId: string,
    repoFullName: string,
    managementUrl?: string,
  ): Promise<string> {
    try {
      const { token } = await this.createRepoScopedReadToken(accountId, repoFullName, {
        ...(managementUrl ? { managementUrl } : {}),
      });
      return token;
    } catch (err) {
      throw this.attachReadContext(err, managementUrl);
    }
  }

  private async readGraphQL(
    accountId: string,
    repoFullName: string,
    query: string,
    variables: Record<string, unknown>,
    context: 'repo' | 'issue' | 'pr',
    managementUrl?: string,
  ): Promise<Record<string, any>> {
    const token = await this.readToken(accountId, repoFullName, managementUrl);
    let response: Response;
    try {
      response = await githubFetchWithTimeout(`${githubApiBase()}/graphql`, {
        method: 'POST',
        headers: this.githubHeaders(token),
        body: JSON.stringify({ query, variables }),
      });
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    if (!response.ok) {
      throw normalizeGitHubHttpError({
        status: response.status,
        headers: response.headers,
        context,
        ...(managementUrl ? { managementUrl } : {}),
      });
    }
    let body: { data?: Record<string, any>; errors?: Array<{ message?: unknown; type?: unknown }> };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    if (Array.isArray(body.errors) && body.errors.length > 0) {
      const raw = body.errors.map((entry) => String(entry?.message ?? '')).join(' ');
      const isRate = body.errors.some((entry) => String(entry?.type ?? '').toUpperCase() === 'RATE_LIMITED')
        || /rate limit/i.test(raw);
      if (isRate) {
        throw normalizeGitHubHttpError({
          status: 403,
          headers: response.headers,
          context,
          rateLimitedHint: true,
          ...(managementUrl ? { managementUrl } : {}),
        });
      }
      if (/could not resolve to an issue|issue not found/i.test(raw)) {
        throw new GitHubTrackerError('GITHUB_ISSUE_NOT_FOUND');
      }
      if (/could not resolve to a pull ?request|pull request not found/i.test(raw)) {
        throw new GitHubTrackerError('GITHUB_PR_NOT_FOUND');
      }
      if (/could not resolve to a repository|repository not found/i.test(raw)) {
        throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
      }
      if (/resource not accessible by integration|forbidden|permission|not accessible/i.test(raw)) {
        throw new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', undefined, {
          ...(managementUrl ? { managementUrl } : {}),
        });
      }
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    return (body.data ?? {}) as Record<string, any>;
  }

  private async readREST(
    accountId: string,
    repoFullName: string,
    urlPath: string,
    context: 'repo' | 'issue' | 'pr',
    managementUrl?: string,
  ): Promise<Response> {
    const token = await this.readToken(accountId, repoFullName, managementUrl);
    let response: Response;
    try {
      response = await githubFetchWithTimeout(`${githubApiBase()}${urlPath}`, {
        headers: this.githubHeaders(token),
      });
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    if (!response.ok) {
      throw normalizeGitHubHttpError({
        status: response.status,
        headers: response.headers,
        context,
        ...(managementUrl ? { managementUrl } : {}),
      });
    }
    return response;
  }

  async fetchRepoIssuesGraphQL(
    accountId: string,
    repoFullName: string,
    options: {
      state: 'OPEN' | 'CLOSED' | 'ALL';
      labels?: string[];
      page: number;
      perPage: number;
      managementUrl?: string;
    },
  ): Promise<RepoIssueConnectionData> {
    if (options.page < 1 || options.page > 10) {
      throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'page is too large for cursor pagination');
    }
    const [owner, name] = repoFullName.split('/');
    const states = options.state === 'OPEN'
      ? ['OPEN']
      : options.state === 'CLOSED'
        ? ['CLOSED']
        : ['OPEN', 'CLOSED'];
    const labels = (options.labels ?? []).map((label) => label.trim()).filter(Boolean);
    const query = `query($owner:String!,$name:String!,$states:[IssueState!],$labels:[String!],$first:Int!,$after:String){
      repository(owner:$owner,name:$name){
        issues(states:$states,labels:$labels,first:$first,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
          pageInfo{hasNextPage endCursor}
          nodes{id number title state author{login avatarUrl} labels(first:100){nodes{name color description}} comments{totalCount} createdAt updatedAt url}
        }
      }
    }`;
    let cursor: string | null = null;
    let items: RepoIssueSummaryData[] = [];
    let hasMore = false;
    for (let batch = 1; batch <= options.page; batch += 1) {
      const data = await this.readGraphQL(
        accountId,
        repoFullName,
        query,
        {
          owner,
          name,
          states,
          labels: labels.length > 0 ? labels : null,
          first: options.perPage,
          after: cursor,
        },
        'repo',
        options.managementUrl,
      );
      const repository = data.repository as Record<string, any> | null | undefined;
      if (!repository) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
      const connection = repository.issues as {
        pageInfo?: { hasNextPage?: unknown; endCursor?: unknown };
        nodes?: Array<Record<string, any>>;
      } | null | undefined;
      if (!connection) throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
      const nodes = Array.isArray(connection.nodes) ? connection.nodes : [];
      if (batch === options.page) {
        items = nodes
          .slice(0, options.perPage)
          .map((node) => mapIssueSummaryFromGraphQL(node, repoFullName));
        hasMore = connection.pageInfo?.hasNextPage === true || nodes.length > options.perPage;
      }
      const nextCursor = typeof connection.pageInfo?.endCursor === 'string'
        ? connection.pageInfo.endCursor
        : null;
      if (batch < options.page) {
        if (connection.pageInfo?.hasNextPage !== true || !nextCursor) {
          items = [];
          hasMore = false;
          break;
        }
        cursor = nextCursor;
      }
    }
    return { items, page: options.page, perPage: options.perPage, hasMore };
  }

  async fetchRepoIssueDetail(
    accountId: string,
    repoFullName: string,
    number: number,
    options?: { managementUrl?: string },
  ): Promise<RepoIssueDetailData> {
    const [owner, name] = repoFullName.split('/');
    const query = `query($owner:String!,$name:String!,$number:Int!){
      repository(owner:$owner,name:$name){
        issue(number:$number){
          id number title state author{login avatarUrl} labels(first:100){nodes{name color description}} body createdAt updatedAt url
          comments(first:100){totalCount nodes{id author{login avatarUrl} body createdAt updatedAt url}}
        }
      }
    }`;
    const data = await this.readGraphQL(
      accountId,
      repoFullName,
      query,
      { owner, name, number },
      'issue',
      options?.managementUrl,
    );
    const repository = data.repository as Record<string, any> | null | undefined;
    if (!repository) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
    const issueNode = repository.issue as Record<string, any> | null | undefined;
    if (!issueNode) throw new GitHubTrackerError('GITHUB_ISSUE_NOT_FOUND');
    const rawComments = Array.isArray(issueNode.comments?.nodes) ? issueNode.comments.nodes : [];
    const totalCount = Number(issueNode.comments?.totalCount ?? rawComments.length);
    const comments: RepoIssueCommentData[] = rawComments
      .slice(0, TRACKER_LIST_ITEM_LIMIT)
      .map(mapIssueCommentFromGraphQL)
      .sort(compareCreatedAtAsc);
    const issue = mapIssueSummaryFromGraphQL(issueNode, repoFullName, totalCount);
    return {
      repoFullName,
      issue,
      body: typeof issueNode.body === 'string' ? issueNode.body : '',
      comments,
      commentsTruncated: totalCount > comments.length,
    };
  }

  async fetchRepoPullRequestsREST(
    accountId: string,
    repoFullName: string,
    options: {
      state: 'OPEN' | 'CLOSED' | 'ALL';
      page: number;
      perPage: number;
      managementUrl?: string;
    },
  ): Promise<RepoPullRequestConnectionData> {
    const restState = options.state === 'OPEN' ? 'open' : options.state === 'CLOSED' ? 'closed' : 'all';
    const params = new URLSearchParams({
      state: restState,
      sort: 'updated',
      direction: 'desc',
      page: String(options.page),
      per_page: String(options.perPage),
    });
    const response = await this.readREST(
      accountId,
      repoFullName,
      `/repos/${repoFullName}/pulls?${params.toString()}`,
      'repo',
      options.managementUrl,
    );
    const link = response.headers.get('link') ?? '';
    const hasMore = /<[^>]+>\s*;\s*rel="?next"?/i.test(link);
    let rows: unknown;
    try {
      rows = await response.json();
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    const list = Array.isArray(rows) ? rows : [];
    const items = list
      .slice(0, options.perPage)
      .map((row) => mapPullRequestFromREST(row as Record<string, any>, repoFullName));
    return { items, page: options.page, perPage: options.perPage, hasMore };
  }

  /**
   * 仓库标签列表（只读 REST，固定 per_page=100，最多 5 页）：
   * 仅使用只读权限档案 token（issues:read 覆盖 labels），返回原始映射项与截断标记，统一归一等由调用方完成。
   */
  async fetchRepoLabelsREST(
    accountId: string,
    repoFullName: string,
    options?: { managementUrl?: string },
  ): Promise<{ items: RepoIssueLabelData[]; truncated: boolean }> {
    const items: RepoIssueLabelData[] = [];
    let truncated = false;
    for (let page = 1; page <= TRACKER_LABEL_REST_MAX_PAGES; page += 1) {
      const response = await this.readREST(
        accountId,
        repoFullName,
        `/repos/${repoFullName}/labels?per_page=${TRACKER_LABEL_REST_PAGE_SIZE}&page=${page}`,
        'repo',
        options?.managementUrl,
      );
      let rows: unknown;
      try {
        rows = await response.json();
      } catch {
        throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
      }
      if (!Array.isArray(rows)) {
        throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
      }
      for (const row of rows) {
        const record = row && typeof row === 'object' && !Array.isArray(row)
          ? (row as Record<string, unknown>)
          : {};
        items.push({
          name: typeof record.name === 'string' ? record.name : '',
          color: typeof record.color === 'string' ? record.color : null,
          description: typeof record.description === 'string' ? record.description : null,
        });
      }
      const hasNext = hasNextLinkHeader(response.headers.get('link'));
      if (rows.length < TRACKER_LABEL_REST_PAGE_SIZE || !hasNext) break;
      if (page === TRACKER_LABEL_REST_MAX_PAGES) truncated = true;
    }
    return { items, truncated };
  }

  async fetchRepoPullRequestDetail(
    accountId: string,
    repoFullName: string,
    number: number,
    options?: { managementUrl?: string },
  ): Promise<RepoPullRequestDetailData> {
    const managementUrl = options?.managementUrl;
    const baseResponse = await this.readREST(
      accountId,
      repoFullName,
      `/repos/${repoFullName}/pulls/${number}`,
      'pr',
      managementUrl,
    );
    let base: Record<string, any>;
    try {
      base = (await baseResponse.json()) as Record<string, any>;
    } catch {
      throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    }
    const pullRequest = mapPullRequestFromREST(base, repoFullName);
    if (!pullRequest.number) pullRequest.number = number;
    const headSha = typeof base.head?.sha === 'string' ? base.head.sha : '';

    const [commentsResponse, threadsPromise, checksPromise] = await Promise.all([
      this.readREST(
        accountId,
        repoFullName,
        `/repos/${repoFullName}/issues/${number}/comments?per_page=100&page=1`,
        'pr',
        managementUrl,
      ).then(async (response) => {
        try {
          const rows = (await response.json()) as unknown;
          return Array.isArray(rows) ? rows : [];
        } catch {
          throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
        }
      }),
      (async (): Promise<{ threads: RepoReviewThreadData[]; truncated: boolean }> => {
        const [owner, name] = repoFullName.split('/');
        const query = `query($owner:String!,$name:String!,$number:Int!){
          repository(owner:$owner,name:$name){
            pullRequest(number:$number){
              reviewThreads(first:100){
                pageInfo{hasNextPage}
                nodes{id isResolved isOutdated path line originalLine diffHunk comments(first:50){nodes{id body author{login avatarUrl} createdAt url}}}
              }
            }
          }
        }`;
        const data = await this.readGraphQL(
          accountId,
          repoFullName,
          query,
          { owner, name, number },
          'pr',
          managementUrl,
        );
        const repository = data.repository as Record<string, any> | null | undefined;
        if (!repository) throw new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
        const prNode = repository.pullRequest as Record<string, any> | null | undefined;
        if (!prNode) throw new GitHubTrackerError('GITHUB_PR_NOT_FOUND');
        const conn = prNode.reviewThreads as {
          pageInfo?: { hasNextPage?: unknown };
          nodes?: Array<Record<string, any>>;
        } | null | undefined;
        const nodes = Array.isArray(conn?.nodes) ? conn!.nodes : [];
        const threads = nodes
          .slice(0, TRACKER_LIST_ITEM_LIMIT)
          .map(mapReviewThreadFromGraphQL);
        return {
          threads,
          truncated: conn?.pageInfo?.hasNextPage === true || nodes.length > TRACKER_LIST_ITEM_LIMIT,
        };
      })(),
      (async (): Promise<{ checks: RepoCheckRunData[]; truncated: boolean }> => {
        if (!headSha) return { checks: [], truncated: false };
        const response = await this.readREST(
          accountId,
          repoFullName,
          `/repos/${repoFullName}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100&page=1`,
          'pr',
          managementUrl,
        );
        let body: { total_count?: unknown; check_runs?: unknown };
        try {
          body = (await response.json()) as typeof body;
        } catch {
          throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
        }
        const rows = Array.isArray(body.check_runs) ? body.check_runs : [];
        const total = Number(body.total_count ?? rows.length);
        const checks = rows
          .slice(0, TRACKER_LIST_ITEM_LIMIT)
          .map((row) => mapCheckRunFromREST(row as Record<string, any>));
        sortCheckRuns(checks);
        return {
          checks,
          truncated: total > checks.length || rows.length > TRACKER_LIST_ITEM_LIMIT,
        };
      })(),
    ]);

    const comments = commentsResponse
      .slice(0, TRACKER_LIST_ITEM_LIMIT)
      .map((row) => mapIssueCommentFromREST(row as Record<string, any>))
      .sort(compareCreatedAtAsc);

    return {
      repoFullName,
      pullRequest,
      body: typeof base.body === 'string' ? base.body : '',
      additions: positiveInt(base.additions),
      deletions: positiveInt(base.deletions),
      changedFiles: positiveInt(base.changed_files),
      commits: positiveInt(base.commits),
      comments,
      reviewThreads: threadsPromise.threads,
      checkRuns: checksPromise.checks,
      reviewThreadsTruncated: threadsPromise.truncated,
      checkRunsTruncated: checksPromise.truncated,
    };
  }

  /** 解析 Check Run details_url 的 Actions Job 引用（仅 github.com 固定路径）。 */
  parseActionsJobRef(detailsUrl: string | null | undefined): { jobId: string; runId?: string } | null {
    const raw = typeof detailsUrl === 'string' ? detailsUrl.trim() : '';
    if (!raw) return null;
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 7 || segments[2] !== 'actions' || segments[3] !== 'runs' || segments[5] !== 'job') {
      return null;
    }
    if (!/^\d+$/.test(segments[4]) || !/^\d+$/.test(segments[6])) return null;
    return { runId: segments[4], jobId: segments[6] };
  }

  /**
   * App 通道读取失败 Check 的 Actions Job 日志尾部（≤8KB）；不可得/无权限/超时返回 null 由调用方降级。
   * 流式读取最多 1MiB 并只保留滚动尾部窗口，不把完整日志载入内存/写日志/落库。
   */
  async fetchCheckRunJobLogTail(
    accountId: string,
    repoFullName: string,
    checkRun: { url?: string | null; id?: string },
    options?: { managementUrl?: string },
  ): Promise<string | null> {
    const ref = this.parseActionsJobRef(checkRun.url);
    if (!ref) return null;
    let token: string;
    try {
      token = await this.readToken(accountId, repoFullName, options?.managementUrl);
    } catch {
      return null;
    }
    let response: Response;
    try {
      response = await githubFetchWithTimeout(
        `${githubApiBase()}/repos/${repoFullName}/actions/jobs/${ref.jobId}/logs`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } },
      );
    } catch {
      return null;
    }
    if (!response.ok) return null;
    try {
      const reader = response.body?.getReader();
      if (!reader) {
        const full = await response.text();
        return formatLogTail(full);
      }
      let rolling = Buffer.alloc(0);
      let totalBytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        const chunk = Buffer.from(value);
        rolling = rolling.length === 0 ? chunk : Buffer.concat([rolling, chunk]);
        if (rolling.length > CHECK_LOG_TAIL_MAX_BYTES) {
          rolling = rolling.subarray(rolling.length - CHECK_LOG_TAIL_MAX_BYTES);
        }
        if (totalBytes >= TRACKER_MAX_BYTES) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
      const text = decodeUtf8TailBuffer(rolling);
      if (totalBytes <= CHECK_LOG_TAIL_MAX_BYTES) return text;
      return truncateUtf8TailWithMarker(text, CHECK_LOG_TAIL_MAX_BYTES);
    } catch {
      return null;
    }
  }

  private async listPullRequests(
    userId: string,
    repoFullName: string,
    params: URLSearchParams,
  ): Promise<SessionPullRequestFact[]> {
    const token = await this.repoToken(userId, repoFullName);
    const response = await fetch(
      `${githubApiBase()}/repos/${repoFullName}/pulls?${params.toString()}`,
      { headers: this.githubHeaders(token) },
    );
    if (!response.ok) throw new Error(`list pull requests failed: ${repoFullName}`);
    const data = (await response.json()) as unknown;
    if (!Array.isArray(data)) return [];
    return data.map((row) => this.mapPullRequestFact(row as Record<string, unknown>));
  }

  private mapPullRequestFact(data: Record<string, unknown>): SessionPullRequestFact {
    const head = data.head as { ref?: unknown } | undefined;
    const base = data.base as { ref?: unknown } | undefined;
    const state = typeof data.state === 'string' ? data.state.toLowerCase() : 'open';
    return {
      number: typeof data.number === 'number' ? data.number : 0,
      url: typeof data.html_url === 'string' ? data.html_url : '',
      title: typeof data.title === 'string' ? data.title : '',
      state: data.merged_at ? 'merged' : state,
      draft: data.draft === true,
      baseBranch: typeof base?.ref === 'string' ? base.ref : '',
      headBranch: typeof head?.ref === 'string' ? head.ref : '',
    };
  }
}

function positiveInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeIssueState(raw: unknown): RepoIssueState {
  return String(raw ?? '').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN';
}

function normalizePullRequestState(row: Record<string, any>): RepoPullRequestState {
  if (row.merged_at) return 'MERGED';
  return String(row.state ?? '').toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN';
}

function normalizeCheckStatus(raw: unknown): RepoCheckStatus {
  const value = String(raw ?? '').toUpperCase();
  if (value === 'IN_PROGRESS' || value === 'COMPLETED' || value === 'QUEUED') return value;
  if (String(raw ?? '').toLowerCase() === 'in_progress') return 'IN_PROGRESS';
  return 'QUEUED';
}

function normalizeCheckConclusion(raw: unknown): RepoCheckConclusion | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const value = raw.toUpperCase();
  const known = new Set<RepoCheckConclusion>([
    'SUCCESS',
    'FAILURE',
    'NEUTRAL',
    'CANCELLED',
    'SKIPPED',
    'TIMED_OUT',
    'ACTION_REQUIRED',
    'STALE',
    'STARTUP_FAILURE',
  ]);
  return known.has(value as RepoCheckConclusion) ? (value as RepoCheckConclusion) : null;
}

function compareCreatedAtAsc<T extends { createdAt: string }>(a: T, b: T): number {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.createdAt.localeCompare(b.createdAt);
}

function mapIssueLabel(raw: Record<string, any>): RepoIssueLabelData {
  return {
    name: String(raw.name ?? ''),
    color: typeof raw.color === 'string' ? raw.color : null,
    description: typeof raw.description === 'string' ? raw.description : null,
  };
}

function mapIssueSummaryFromGraphQL(
  node: Record<string, any>,
  repoFullName: string,
  commentCountOverride?: number,
): RepoIssueSummaryData {
  const number = Number(node.number ?? 0);
  const labelsRaw = Array.isArray(node.labels?.nodes) ? node.labels.nodes : [];
  return {
    id: String(node.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(node.title ?? ''),
    state: normalizeIssueState(node.state),
    authorLogin: typeof node.author?.login === 'string' ? node.author.login : null,
    authorAvatarUrl: typeof node.author?.avatarUrl === 'string' ? node.author.avatarUrl : null,
    labels: labelsRaw.map((label: Record<string, any>) => mapIssueLabel(label)),
    commentCount:
      commentCountOverride !== undefined
        ? commentCountOverride
        : Number(node.comments?.totalCount ?? 0),
    createdAt: typeof node.createdAt === 'string' ? node.createdAt : new Date(0).toISOString(),
    updatedAt: typeof node.updatedAt === 'string' ? node.updatedAt : new Date(0).toISOString(),
    url: typeof node.url === 'string' && node.url
      ? node.url
      : `https://github.com/${repoFullName}/issues/${number}`,
  };
}

function mapIssueCommentFromGraphQL(node: Record<string, any>): RepoIssueCommentData {
  return {
    id: String(node.id ?? ''),
    authorLogin: typeof node.author?.login === 'string' ? node.author.login : null,
    authorAvatarUrl: typeof node.author?.avatarUrl === 'string' ? node.author.avatarUrl : null,
    body: typeof node.body === 'string' ? node.body : '',
    createdAt: typeof node.createdAt === 'string' ? node.createdAt : new Date(0).toISOString(),
    updatedAt: typeof node.updatedAt === 'string' ? node.updatedAt : new Date(0).toISOString(),
    url: typeof node.url === 'string' ? node.url : null,
  };
}

function mapIssueCommentFromREST(row: Record<string, any>): RepoIssueCommentData {
  const createdAt = typeof row.created_at === 'string' ? row.created_at : new Date(0).toISOString();
  return {
    id: String(row.id ?? row.node_id ?? ''),
    authorLogin: typeof row.user?.login === 'string' ? row.user.login : null,
    authorAvatarUrl: typeof row.user?.avatar_url === 'string' ? row.user.avatar_url : null,
    body: typeof row.body === 'string' ? row.body : '',
    createdAt,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : createdAt,
    url: typeof row.html_url === 'string' ? row.html_url : null,
  };
}

function mapPullRequestFromREST(row: Record<string, any>, repoFullName: string): RepoPullRequestSummaryData {
  const number = Number(row.number ?? 0);
  const createdAt = typeof row.created_at === 'string' ? row.created_at : new Date(0).toISOString();
  return {
    id: String(row.node_id ?? row.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(row.title ?? ''),
    state: normalizePullRequestState(row),
    draft: row.draft === true,
    authorLogin: typeof row.user?.login === 'string' ? row.user.login : null,
    authorAvatarUrl: typeof row.user?.avatar_url === 'string' ? row.user.avatar_url : null,
    headBranch: typeof row.head?.ref === 'string' ? row.head.ref : '',
    baseBranch: typeof row.base?.ref === 'string' ? row.base.ref : '',
    createdAt,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : createdAt,
    url: typeof row.html_url === 'string' && row.html_url
      ? row.html_url
      : `https://github.com/${repoFullName}/pull/${number}`,
  };
}

function mapReviewThreadFromGraphQL(node: Record<string, any>): RepoReviewThreadData {
  const commentNodes = Array.isArray(node.comments?.nodes) ? node.comments.nodes : [];
  const comments: RepoReviewCommentData[] = commentNodes
    .slice(0, 50)
    .map((comment: Record<string, any>) => ({
      id: String(comment.id ?? ''),
      authorLogin: typeof comment.author?.login === 'string' ? comment.author.login : null,
      authorAvatarUrl: typeof comment.author?.avatarUrl === 'string' ? comment.author.avatarUrl : null,
      body: typeof comment.body === 'string' ? comment.body : '',
      createdAt: typeof comment.createdAt === 'string' ? comment.createdAt : new Date(0).toISOString(),
      url: typeof comment.url === 'string' ? comment.url : null,
    }))
    .sort(compareCreatedAtAsc);
  const first = comments[0];
  const lineValue = typeof node.line === 'number'
    ? node.line
    : typeof node.originalLine === 'number'
      ? node.originalLine
      : null;
  return {
    id: String(node.id ?? ''),
    path: String(node.path ?? ''),
    line: lineValue,
    side: null,
    diffHunk: typeof node.diffHunk === 'string' ? node.diffHunk : '',
    body: first?.body ?? '',
    authorLogin: first?.authorLogin ?? null,
    isResolved: node.isResolved === true,
    isOutdated: node.isOutdated === true,
    comments,
    url: first?.url ?? null,
  };
}

function mapCheckRunFromREST(row: Record<string, any>): RepoCheckRunData {
  const output = (row.output ?? {}) as Record<string, unknown>;
  const summaryRaw = typeof output.summary === 'string'
    ? output.summary
    : typeof output.title === 'string'
      ? output.title
      : null;
  const textRaw = typeof output.text === 'string' ? output.text : null;
  const excerptSource = summaryRaw ?? textRaw;
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    status: normalizeCheckStatus(row.status),
    conclusion: normalizeCheckConclusion(row.conclusion),
    summary: summaryRaw === null ? null : truncateUtf8HeadWithMarker(summaryRaw, FAILURE_EXCERPT_MAX_BYTES),
    failureExcerpt: excerptSource === null
      ? null
      : excerptFailureText(excerptSource, FAILURE_EXCERPT_MAX_BYTES),
    url: typeof row.details_url === 'string'
      ? row.details_url
      : typeof row.html_url === 'string'
        ? row.html_url
        : null,
    startedAt: typeof row.started_at === 'string' ? row.started_at : null,
    completedAt: typeof row.completed_at === 'string' ? row.completed_at : null,
  };
}

function sortCheckRuns(checkRuns: RepoCheckRunData[]): void {
  const rank = (run: RepoCheckRunData): number =>
    run.conclusion && FAILURE_CHECK_CONCLUSIONS.has(run.conclusion) ? 0 : 1;
  checkRuns.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const aTime = a.completedAt ? Date.parse(a.completedAt) : 0;
    const bTime = b.completedAt ? Date.parse(b.completedAt) : 0;
    if (bTime !== aTime) return bTime - aTime;
    return a.name.localeCompare(b.name);
  });
}

function decodeUtf8TailBuffer(buffer: Buffer): string {
  let start = 0;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start).toString('utf8');
}

function formatLogTail(raw: string): string {
  if (Buffer.byteLength(raw, 'utf8') <= CHECK_LOG_TAIL_MAX_BYTES) return raw;
  return truncateUtf8TailWithMarker(raw, CHECK_LOG_TAIL_MAX_BYTES);
}

/** App bot 身份（提交身份来源；`email` 为 GitHub noreply 形式）。 */
export interface AppBotIdentity {
  slug: string;
  botUserId: number;
  name: string;
  email: string;
}

const APP_BOT_FETCH_TIMEOUT_MS = 10_000;
const TRACKER_FETCH_TIMEOUT_MS = 10_000;
const TRACKER_MAX_BYTES = 1024 * 1024;

/** GitHub 只读出站请求统一超时（10s）；读取侧请求使用。 */
async function githubFetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRACKER_FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** GitHub App 身份解析的出站请求超时（10s）；失败统一走降级。 */
async function fetchWithTimeout(url: string, headers: Record<string, string>): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), APP_BOT_FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const APP_BOT_IDENTITY_CACHE_KEY = 'github:app-bot-identity';
const APP_BOT_IDENTITY_TTL_MS = 24 * 60 * 60 * 1000;
const APP_BOT_IDENTITY_FAIL_TTL_MS = 60 * 1000;
const APP_BOT_IDENTITY_FAIL_SENTINEL = '__fail__';

interface BotIdentityMemoryEntry {
  value: AppBotIdentity | null;
  expiresAt: number;
}

const botIdentityMemory = new Map<string, BotIdentityMemoryEntry>();

/** 测试用：清空进程内 bot 身份缓存（生产代码不调用）。 */
export function resetAppBotIdentityCache(): void {
  botIdentityMemory.clear();
}

function readBotIdentityMemory(): AppBotIdentity | null | undefined {
  const entry = botIdentityMemory.get(APP_BOT_IDENTITY_CACHE_KEY);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    botIdentityMemory.delete(APP_BOT_IDENTITY_CACHE_KEY);
    return undefined;
  }
  return entry.value;
}

function writeBotIdentityMemory(value: AppBotIdentity | null, expiresAt: number): void {
  botIdentityMemory.set(APP_BOT_IDENTITY_CACHE_KEY, { value, expiresAt });
}

function parseBotIdentity(raw: string): AppBotIdentity | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AppBotIdentity> | null;
    if (!parsed || typeof parsed.slug !== 'string' || typeof parsed.botUserId !== 'number') {
      return null;
    }
    if (typeof parsed.name !== 'string' || typeof parsed.email !== 'string') return null;
    return {
      slug: parsed.slug,
      botUserId: parsed.botUserId,
      name: parsed.name,
      email: parsed.email,
    };
  } catch {
    return null;
  }
}

function safeRedis(): { get(key: string): Promise<string | null>; set(...args: unknown[]): Promise<unknown> } | null {
  try {
    return getRedisClient() as never;
  } catch {
    return null;
  }
}

async function writeBotIdentityCache(identity: AppBotIdentity | null): Promise<void> {
  const ttlSeconds = identity
    ? APP_BOT_IDENTITY_TTL_MS / 1000
    : APP_BOT_IDENTITY_FAIL_TTL_MS / 1000;
  writeBotIdentityMemory(
    identity,
    Date.now() + (identity ? APP_BOT_IDENTITY_TTL_MS : APP_BOT_IDENTITY_FAIL_TTL_MS),
  );
  const redis = safeRedis();
  if (!redis) return;
  try {
    await redis.set(
      APP_BOT_IDENTITY_CACHE_KEY,
      identity ? JSON.stringify(identity) : APP_BOT_IDENTITY_FAIL_SENTINEL,
      'EX',
      ttlSeconds,
    );
  } catch {
    // 缓存写失败不影响本次结果。
  }
}

export const githubService = new GitHubService();
