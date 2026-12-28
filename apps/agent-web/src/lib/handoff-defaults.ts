/**
 * 跨 Harness 会话接力（Portable Handoff）前端缺省值与校验。
 *
 * 口径（提案 D12/D14）：
 * - 目标 Harness 仅列 `available: true` 项，默认第一个非源 Harness（否则回退源 Harness）；
 * - Mode/Model 仅「同 Harness」时缺省沿用源会话当前选择，跨 Harness 使用目标默认；
 * - 自定义交接备注 ≤ 2,000 字符。
 */

export interface HandoffCapabilityLike {
  type: string;
  available: boolean;
  version?: string | null;
  protocolMode?: string | null;
}

export const HANDOFF_NOTE_MAX_LENGTH = 2_000;

export interface HandoffTargetSelection {
  /** 仅 available=true 的目标 Harness（保持服务端顺序） */
  targets: HandoffCapabilityLike[];
  /** 弹窗初始目标；无可用项时为 null */
  defaultTarget: string | null;
}

/** 过滤可用目标并计算默认选中项：第一个非源 Harness，否则源 Harness。 */
export function selectHandoffTargets(
  capabilities: HandoffCapabilityLike[] | null | undefined,
  sourceAcpServerType: string,
): HandoffTargetSelection {
  // Handoff 仅支持结构化会话（ACP）：过滤 PTY_CLI 条目（缺省按 ACP 兼容）
  const targets = (capabilities ?? []).filter((item) => item.available && item.protocolMode !== 'PTY_CLI');
  if (targets.length === 0) return { targets, defaultTarget: null };
  const firstOther = targets.find((item) => item.type !== sourceAcpServerType);
  return {
    targets,
    defaultTarget: firstOther?.type ?? sourceAcpServerType,
  };
}

export interface HandoffModeModelDefaults {
  modeId: string;
  modelId: string;
}

/** Mode/Model 缺省：仅同 Harness 继承源会话当前值，跨 Harness 使用目标默认（空值）。 */
export function defaultHandoffModeModel(
  targetAcpServerType: string,
  sourceAcpServerType: string,
  sourceModeId?: string | null,
  sourceModelId?: string | null,
): HandoffModeModelDefaults {
  if (targetAcpServerType === sourceAcpServerType) {
    return {
      modeId: sourceModeId ?? '',
      modelId: sourceModelId ?? '',
    };
  }
  return { modeId: '', modelId: '' };
}

/** 自定义交接备注校验；非法时返回用户可读文案。 */
export function validateHandoffNote(note: string): string | null {
  if (note.length > HANDOFF_NOTE_MAX_LENGTH) {
    return `交接备注不能超过 ${HANDOFF_NOTE_MAX_LENGTH.toLocaleString('en-US')} 个字符`;
  }
  return null;
}
