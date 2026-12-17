import mongoose from 'mongoose';
import { Controller } from '../models/controller.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { ConfiguredWorkflow } from '../models/configured-workflow.js';
import { workingDirectoryService } from './working-directory.js';
import { workingDirectoryFieldFilter } from './working-directory-compat.js';
import {
  CloudHostIssuesLinkage,
  dedupeRepoNames,
  LABEL_NAME_MAX_LENGTH,
  REPO_FULL_NAMES_MAX,
} from '../models/cloud-host-issues-linkage.js';
import { githubService } from './github.js';

type Doc = Record<string, unknown>;

export interface CloudHostIssuesLinkageInput {
  /** create 时必传；update 时忽略（以 id 定位） */
  controllerId: string;
  /** 本地控制器必填（属于该控制器）；云容器忽略并归一为 null */
  workingDirectoryId?: string | null;
  /** @deprecated 兼容别名：请使用 workingDirectoryId */
  controllerWorkspaceId?: string | null;
  configuredWorkflowId: string;
  labelName: string;
  repoFullNames: string[];
}

export interface CloudHostIssuesLabelCleanupResult {
  deleted: string[];
  failed: string[];
}

const REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** 支持 Issues 联动的控制器类型（`type=github` 等其它类型拒绝）。 */
const SUPPORTED_CONTROLLER_TYPES = new Set(['cloud', 'local']);
const UNSUPPORTED_CONTROLLER = 'controller not supported: only cloud host or local controller';
const WORKING_DIRECTORY_NOT_FOUND = 'Working directory not found';
const LOCAL_REPO_COUNT_INVALID = 'local linkage requires exactly 1 repo';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(0).toISOString();
}

function sameRepoSet(left: string[], right: string[]): boolean {
  const normalize = (values: string[]) =>
    [...new Set(values.map((value) => value.toLowerCase()))].sort().join(',');
  return normalize(left) === normalize(right);
}

/**
 * 控制器 GitHub Issues 联动配置服务（名称沿用历史 CloudHost 前缀）。
 *
 * 业务规则集中在此（resolver 只做参数透传与错误映射）：
 * - 控制器须为当前用户的 `type=cloud` 或 `type=local`；
 * - 本地：`controllerWorkspaceId` 必填且属于该控制器，`repoFullNames` 恰好 1 个；
 * - 云容器：`controllerWorkspaceId` 恒 null（继续从 `CloudHost.workspaceId` 推导），仓库 1~50 多选零变化；
 * - 标签唯一性按 `(controllerId, controllerWorkspaceId, labelNameLower)` 划分；
 * - create/update 落库后逐仓库同步标签，失败汇总 `label sync failed: a,b`（配置已保存）。
 */
class CloudHostIssuesLinkageService {
  async list(userId: string, controllerId: string): Promise<Doc[]> {
    await this.requireSupportedController(userId, controllerId);
    const rows = await CloudHostIssuesLinkage.find({ userId, controllerId })
      .sort({ createdAt: 1 })
      .lean();
    return rows.map((row) => this.map(row as Doc));
  }

  async create(userId: string, input: CloudHostIssuesLinkageInput): Promise<Doc> {
    assertWorkspaceWritable(getWorkspaceContext());
        const controllerId = input.controllerId;
    const controller = await this.requireSupportedController(userId, controllerId);
    const isLocal = controller.type === 'local';
    const validated = await this.validate(userId, controllerId, isLocal, input);
    const workingDirectoryId = validated.workingDirectoryId;

    // 幂等重试：同标签同工作区同仓库 = 上次同步失败后的重发，直接重同步
    const existing = await CloudHostIssuesLinkage.findOne({
      controllerId,
      ...workingDirectoryFieldFilter(workingDirectoryId ?? null, 'controllerWorkspaceId'),
      labelNameLower: validated.labelName.toLowerCase(),
    }).lean();
    if (existing) {
      const sameWorkflow = String(existing.configuredWorkflowId) === validated.workflowId;
      const sameRepos = sameRepoSet(
        (existing.repoFullNames ?? []) as string[],
        validated.repoFullNames,
      );
      if (!sameWorkflow || !sameRepos) {
        throw new Error(`label name already exists: ${validated.labelName}`);
      }
      await this.syncLabels(userId, validated.repoFullNames, validated.labelName);
      return this.map({ ...existing, configuredWorkflowName: validated.workflowName });
    }

    let created: Doc;
    try {
      created = (await CloudHostIssuesLinkage.create({
        userId,
        controllerId,
        workingDirectoryId: workingDirectoryId ?? null,
        controllerWorkspaceId: workingDirectoryId ?? null,
        configuredWorkflowId: validated.workflowId,
        configuredWorkflowName: validated.workflowName,
        labelName: validated.labelName,
        labelNameLower: validated.labelName.toLowerCase(),
        repoFullNames: validated.repoFullNames,
      })) as unknown as Doc;
    } catch (err) {
      this.throwIfDuplicateLabel(err, validated.labelName);
      throw err;
    }

    await this.syncLabels(userId, validated.repoFullNames, validated.labelName);
    return this.map(created);
  }

  async update(userId: string, id: string, input: CloudHostIssuesLinkageInput): Promise<Doc> {
    assertWorkspaceWritable(getWorkspaceContext());
        const existing = await this.findOwned(userId, id);
    const controllerId = String(existing.controllerId);
    const controller = await this.requireSupportedController(userId, controllerId);
    const isLocal = controller.type === 'local';
    const validated = await this.validate(userId, controllerId, isLocal, input, id);
    const workingDirectoryId = validated.workingDirectoryId;

    await CloudHostIssuesLinkage.updateOne(
      { _id: id, userId },
      {
        $set: {
          workingDirectoryId: workingDirectoryId ?? null,
          controllerWorkspaceId: workingDirectoryId ?? null,
          configuredWorkflowId: validated.workflowId,
          configuredWorkflowName: validated.workflowName,
          labelName: validated.labelName,
          labelNameLower: validated.labelName.toLowerCase(),
          repoFullNames: validated.repoFullNames,
        },
      },
    ).catch((err: unknown) => {
      this.throwIfDuplicateLabel(err, validated.labelName);
      throw err;
    });

    // 改名时不同步删除旧标签（旧标签保留但不再触发），仅同步新标签
    await this.syncLabels(userId, validated.repoFullNames, validated.labelName);
    const updated = await CloudHostIssuesLinkage.findOne({ _id: id, userId }).lean();
    return this.map(updated as Doc);
  }

  async remove(userId: string, id: string): Promise<boolean> {
    assertWorkspaceWritable(getWorkspaceContext());
        if (!mongoose.isValidObjectId(id)) return false;
    const row = await CloudHostIssuesLinkage.findOne({ _id: id, userId }).lean();
    if (!row) return false;

    // 本地控制器：删除单条配置时同步清理该配置（标签 × 仓库）的仓库标签；云容器保持「仅解除触发关系、标签保留」零变化
    const controller = (await Controller.findOne({
      _id: row.controllerId,
      ...actorFilter(userId),
    }).lean()) as { type?: unknown } | null;
    if (controller && String(controller.type) === 'local') {
      const labelName = String(row.labelName ?? '');
      for (const repoFullName of (row.repoFullNames ?? []) as string[]) {
        try {
          await githubService.deleteIssueLabel(userId, repoFullName, labelName);
        } catch {
          // best-effort：标签清理失败不阻断删除配置行
        }
      }
    }

    const result = await CloudHostIssuesLinkage.deleteOne({ _id: id, userId });
    return (result.deletedCount ?? 0) > 0;
  }

  /**
   * 解绑/销毁前清理标签：逐（配置标签 × 配置仓库）删除，404 视为成功；完成后删除配置行。
   * 云容器与本地控制器同口径（本地按配置的标签 × 仓库删除，不同工作区复用同标签名互不干扰）。
   */
  async cleanup(userId: string, controllerId: string): Promise<CloudHostIssuesLabelCleanupResult> {
    assertWorkspaceWritable(getWorkspaceContext());
        await this.requireSupportedController(userId, controllerId);
    const rows = await CloudHostIssuesLinkage.find({ userId, controllerId }).lean();
    const deleted: string[] = [];
    const failed: string[] = [];

    for (const row of rows) {
      const labelName = String(row.labelName ?? '');
      for (const repoFullName of (row.repoFullNames ?? []) as string[]) {
        const key = `${repoFullName}#${labelName}`;
        try {
          await githubService.deleteIssueLabel(userId, repoFullName, labelName);
          deleted.push(key);
        } catch {
          failed.push(key);
        }
      }
    }

    await CloudHostIssuesLinkage.deleteMany({ userId, controllerId });
    return { deleted, failed };
  }

  /** 控制器删除级联：清空该控制器的联动配置行（失败由调用方告警，不阻断删除）。 */
  async deleteByController(controllerId: string): Promise<number> {
    const result = await CloudHostIssuesLinkage.deleteMany({ controllerId });
    return result.deletedCount ?? 0;
  }

  private async requireSupportedController(
    userId: string,
    controllerId: string,
  ): Promise<{ type?: unknown }> {
    if (!mongoose.isValidObjectId(controllerId)) throw new Error('cloud host not found');
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) throw new Error('cloud host not found');
    if (!SUPPORTED_CONTROLLER_TYPES.has(String(controller.type))) {
      throw new Error(UNSUPPORTED_CONTROLLER);
    }
    return controller as { type?: unknown };
  }

  private async findOwned(userId: string, id: string): Promise<Doc> {
    if (!mongoose.isValidObjectId(id)) throw new Error('linkage not found');
    const row = await CloudHostIssuesLinkage.findOne({ _id: id, userId }).lean();
    if (!row) throw new Error('linkage not found');
    return row as Doc;
  }

  private async validate(
    userId: string,
    controllerId: string,
    isLocal: boolean,
    input: CloudHostIssuesLinkageInput,
    excludeId?: string,
  ): Promise<{
    workflowId: string;
    workflowName: string;
    labelName: string;
    repoFullNames: string[];
    workingDirectoryId: string | null;
  }> {
    const labelName = typeof input.labelName === 'string' ? input.labelName.trim() : '';
    if (!labelName || labelName.length > LABEL_NAME_MAX_LENGTH || labelName.includes(',')) {
      throw new Error('invalid label name');
    }

    const repoFullNames = dedupeRepoNames(input.repoFullNames ?? []);
    if (repoFullNames.length === 0) throw new Error('at least one repo is required');
    if (isLocal && repoFullNames.length !== 1) throw new Error(LOCAL_REPO_COUNT_INVALID);
    if (repoFullNames.length > REPO_FULL_NAMES_MAX) throw new Error('too many repos');
    for (const repoFullName of repoFullNames) {
      if (!REPO_FULL_NAME_PATTERN.test(repoFullName)) {
        throw new Error(`repo not authorized: ${repoFullName}`);
      }
    }

    let workingDirectoryId: string | null = null;
    if (isLocal) {
      const rawWorkingDirectoryId =
        typeof (input.workingDirectoryId ?? input.controllerWorkspaceId) === 'string'
          ? String(input.workingDirectoryId ?? input.controllerWorkspaceId)
          : '';
      if (!mongoose.isValidObjectId(rawWorkingDirectoryId)) throw new Error(WORKING_DIRECTORY_NOT_FOUND);
      const workspace = await workingDirectoryService.findById(rawWorkingDirectoryId, userId);
      if (!workspace || String(workspace.controllerId) !== controllerId) {
        throw new Error(WORKING_DIRECTORY_NOT_FOUND);
      }
      workingDirectoryId = String(workspace.id ?? rawWorkingDirectoryId);
    }

    const workflowId = String(input.configuredWorkflowId ?? '');
    const workflow = mongoose.isValidObjectId(workflowId)
      ? await ConfiguredWorkflow.findOne({ _id: workflowId, ...actorFilter(userId), controllerId }).lean()
      : null;
    const hasHuman = (workflow?.nodes ?? []).some(
      (node: { type?: string }) => node.type === 'HUMAN',
    );
    if (!workflow || !hasHuman) throw new Error('workflow must contain a human node');

    // 重复标签前置校验（唯一索引 11000 兜底走同一文案）：按工作区维度划分
    const duplicate = await CloudHostIssuesLinkage.findOne({
      controllerId,
      ...workingDirectoryFieldFilter(workingDirectoryId ?? null, 'controllerWorkspaceId'),
      labelNameLower: labelName.toLowerCase(),
      ...(excludeId && mongoose.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {}),
    }).lean();
    if (duplicate && excludeId) throw new Error(`label name already exists: ${labelName}`);

    await this.assertReposAuthorized(userId, repoFullNames);
    return {
      workflowId,
      workflowName: String(workflow.name ?? ''),
      labelName,
      repoFullNames,
      workingDirectoryId,
    };
  }

  /** 每个仓库须在用户任一 GitHub 安装授权内（错误文案契约：`repo not authorized: <fullName>`）。 */
  private async assertReposAuthorized(userId: string, repoFullNames: string[]): Promise<void> {
    for (const repoFullName of repoFullNames) {
      await githubService.resolveRepoAccount(userId, repoFullName);
    }
  }

  /** 逐仓库同步标签；单仓库失败不中断，全部失败项汇总为 `label sync failed: a,b`。 */
  private async syncLabels(userId: string, repoFullNames: string[], labelName: string): Promise<void> {
    const failed: string[] = [];
    for (const repoFullName of repoFullNames) {
      try {
        await githubService.ensureIssueLabel(userId, repoFullName, labelName);
      } catch {
        failed.push(repoFullName);
      }
    }
    if (failed.length > 0) throw new Error(`label sync failed: ${failed.join(',')}`);
  }

  private throwIfDuplicateLabel(err: unknown, labelName: string): void {
    if (err && typeof err === 'object' && (err as { code?: number }).code === 11000) {
      throw new Error(`label name already exists: ${labelName}`);
    }
  }

  private map(row: Doc): Doc {
    return {
      id: String(row._id ?? row.id),
      controllerId: String(row.controllerId),
      workingDirectoryId: (row.workingDirectoryId ?? row.controllerWorkspaceId)
        ? String(row.workingDirectoryId ?? row.controllerWorkspaceId)
        : null,
      controllerWorkspaceId: (row.workingDirectoryId ?? row.controllerWorkspaceId)
        ? String(row.workingDirectoryId ?? row.controllerWorkspaceId)
        : null,
      configuredWorkflowId: String(row.configuredWorkflowId),
      configuredWorkflowName: String(row.configuredWorkflowName ?? ''),
      labelName: String(row.labelName ?? ''),
      repoFullNames: (row.repoFullNames ?? []) as string[],
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }
}

export const cloudHostIssuesLinkageService = new CloudHostIssuesLinkageService();
