import type {
  WorkgroupAgentConfigData,
  WorkgroupMemberAgentConfigData,
  WorkgroupMemberData,
} from '@/graphql/workgroup';

/**
 * 成员生效配置纯函数层（#765 / PRD 功能点 2 / 提案 §5.9）。
 *
 * 口径（单一来源，禁止在组件内复制）：
 * - `member.agentConfig != null` → 「覆盖」，使用成员自身快照；
 * - `member.agentConfig == null` → 「继承」，回退组默认 `agentConfig`；
 * - 两者均缺失 → 各字段为 null，由调用方展示「组默认配置未记录」；
 * - `modeId` / `modelId` 的空串与 null 等价，表示沿用 harness 默认模式/模型。
 */

export type WorkgroupMemberConfigSource = 'inherit' | 'override';

export interface EffectiveMemberAgentConfig {
  /** 配置来源：继承组默认 / 使用成员快照 */
  source: WorkgroupMemberConfigSource;
  /** 生效 harness；无任何可用配置时为 null */
  acpServerType: string | null;
  /** 生效模式；null 或 '' = 默认模式 */
  modeId: string | null;
  /** 生效模型；null 或 '' = 默认模型 */
  modelId: string | null;
}

/** 成员配置来源徽标：`agentConfig == null` 即继承 */
export function memberConfigSource(
  member: WorkgroupMemberData,
): WorkgroupMemberConfigSource {
  return member.agentConfig ? 'override' : 'inherit';
}

function normalizeConfig(
  config: WorkgroupMemberAgentConfigData | WorkgroupAgentConfigData | null | undefined,
): Pick<EffectiveMemberAgentConfig, 'acpServerType' | 'modeId' | 'modelId'> | null {
  if (!config || !config.acpServerType) return null;
  return {
    acpServerType: config.acpServerType,
    modeId: config.modeId ?? null,
    modelId: config.modelId ?? null,
  };
}

/**
 * 解析成员实际生效配置：
 * 成员快照优先，缺失时回退组默认（#765 契约首次暴露组默认快照）。
 */
export function resolveEffectiveMemberAgentConfig(
  member: Pick<WorkgroupMemberData, 'agentConfig'>,
  groupAgentConfig: WorkgroupAgentConfigData | null | undefined,
): EffectiveMemberAgentConfig {
  const source = member.agentConfig ? 'override' : 'inherit';
  const effective = normalizeConfig(member.agentConfig) ?? normalizeConfig(groupAgentConfig);
  return {
    source,
    acpServerType: effective?.acpServerType ?? null,
    modeId: effective?.modeId ?? null,
    modelId: effective?.modelId ?? null,
  };
}

/** 模式展示名：空串/null → 「默认模式」 */
export function effectiveModeLabel(
  config: Pick<EffectiveMemberAgentConfig, 'modeId'>,
  availableModes?: Array<{ id: string; name: string }> | null,
): string {
  const modeId = config.modeId?.trim();
  if (!modeId) return '默认模式';
  return availableModes?.find((option) => option.id === modeId)?.name ?? modeId;
}

/** 模型展示名：空串/null → 「默认模型」 */
export function effectiveModelLabel(
  config: Pick<EffectiveMemberAgentConfig, 'modelId'>,
  availableModels?: Array<{ id: string; name: string }> | null,
): string {
  const modelId = config.modelId?.trim();
  if (!modelId) return '默认模型';
  return availableModels?.find((option) => option.id === modelId)?.name ?? modelId;
}
