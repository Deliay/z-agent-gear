import { getAvailableServerTypes } from '../workflow/capability.js';
import { sessionService } from '../session.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { WorkgroupError } from './errors.js';

/**
 * 编排检索能力适配（Issue #648 / 后端方案 §2.3）。
 *
 * 复用既有能力探测链路（零新增通道）：
 * - `getAvailableServerTypes`：`acp:capability:<controllerId>` 缓存 + `acp:check` 回源；
 * - `sessionService.getAcpServerOptions`：`acp:options:<controllerId>:<serverType>` 缓存 +
 *   `acp:probe-options` 回源，超时/失败以 `probedAt: null` 表达。
 *
 * 探测失败统一映射 `HARNESS_OPTIONS_UNAVAILABLE`（可重试），**不返回空列表冒充成功**（D-C4）。
 */

const logger = rootLogger.child({ component: 'workgroup-harness-capability' });

/** Harness 展示名映射（与 agent-web `lib/harness-labels.ts` 同源；未识别回退原值） */
export const HARNESS_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  github_copilot: 'GitHub Copilot',
  claude_code: 'Claude Code',
  gemini_cli: 'Gemini CLI',
  codex: 'Codex',
  mimo_code: 'MiMo Code',
  kimi_code: 'Kimi Code',
  deepseek_harness: 'DeepSeek Harness',
};

export interface HarnessSummary {
  id: string;
  label: string;
}

export interface HarnessOptions {
  harness: string;
  modes: Array<{ id: string; name: string; description?: string }>;
  models: Array<{ id: string; name: string; provider?: string }>;
  defaultModeId: string | null;
  defaultModelId: string | null;
}

/** 成员级 harness 快照（三项全有或全无；`''` = 沿用该 harness 默认） */
export interface ResolvedMemberAgentConfig {
  acpServerType: string;
  modeId: string;
  modelId: string;
}

export interface MemberAgentConfigInput {
  acpServerType?: unknown;
  modeId?: unknown;
  modelId?: unknown;
}

export interface AvailableMemberConfigOptions {
  harnesses: string[];
  modes: string[];
  models: string[];
}

/** `undefined` / `null` 视为未提供（GraphQL / MCP 可选参数口径） */
function isProvided(value: unknown): boolean {
  return value !== undefined && value !== null;
}

interface ConfigPresence {
  hasType: boolean;
  hasMode: boolean;
  hasModel: boolean;
}

function configPresence(input: MemberAgentConfigInput): ConfigPresence {
  return {
    hasType: isProvided(input.acpServerType),
    hasMode: isProvided(input.modeId),
    hasModel: isProvided(input.modelId),
  };
}

function assertConfigPresence(input: MemberAgentConfigInput): ConfigPresence {
  const presence = configPresence(input);
  const provided = [presence.hasType, presence.hasMode, presence.hasModel].filter(Boolean).length;
  if (provided !== 0 && provided !== 3) {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      'acp_server_type、mode_id、model_id 三项需一并指定或全部不指定',
    );
  }
  return presence;
}

/** 三项配置是否有任意一项被提供 */
export function hasMemberAgentConfigInput(input: MemberAgentConfigInput): boolean {
  const presence = configPresence(input);
  return presence.hasType || presence.hasMode || presence.hasModel;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new WorkgroupError('INVALID_PARAMS', `${label} 必须为字符串`);
  }
  return value;
}

/**
 * 纯函数：成员配置校验（契约 §3.2.3）。
 *
 * 1. 三项全有或全无（只传部分 → INVALID_PARAMS）；
 * 2. `acpServerType` 必须在可用 harness 清单内（清单为空亦拒绝）；
 * 3. `modeId/modelId` 非空且对应清单非空时必须命中，否则 MODE/MODEL_NOT_AVAILABLE；
 * 4. 清单为空（探测不到清单的 harness）跳过 mode/model 命中校验；`''` 恒合法（不覆盖）。
 */
export function validateMemberAgentConfig(
  input: MemberAgentConfigInput,
  available: AvailableMemberConfigOptions,
): ResolvedMemberAgentConfig | null {
  const presence = assertConfigPresence(input);
  if (!presence.hasType && !presence.hasMode && !presence.hasModel) return null;

  const acpServerType = asString(input.acpServerType, 'acp_server_type');
  if (acpServerType.trim() === '') {
    throw new WorkgroupError('INVALID_PARAMS', 'acp_server_type 不能为空');
  }
  const modeId = asString(input.modeId, 'mode_id');
  const modelId = asString(input.modelId, 'model_id');

  if (!available.harnesses.includes(acpServerType)) {
    throw new WorkgroupError(
      'HARNESS_NOT_AVAILABLE',
      `harness「${acpServerType}」在当前控制器不可用。可用 harness：${
        available.harnesses.join('、') || '无'
      }`,
      { availableHarnesses: available.harnesses },
    );
  }

  if (modeId !== '' && available.modes.length > 0 && !available.modes.includes(modeId)) {
    throw new WorkgroupError(
      'MODE_NOT_AVAILABLE',
      `模式「${modeId}」不在 harness「${acpServerType}」的可用清单内。可用模式：${available.modes.join(
        '、',
      )}`,
      { availableModes: available.modes },
    );
  }

  if (modelId !== '' && available.models.length > 0 && !available.models.includes(modelId)) {
    throw new WorkgroupError(
      'MODEL_NOT_AVAILABLE',
      `模型「${modelId}」不在 harness「${acpServerType}」的可用清单内。可用模型：${available.models.join(
        '、',
      )}`,
      { availableModels: available.models },
    );
  }

  return { acpServerType, modeId, modelId };
}

function harnessUnavailable(reason: string): WorkgroupError {
  return new WorkgroupError(
    'HARNESS_OPTIONS_UNAVAILABLE',
    `${reason}，请确认控制器在线后重试`,
  );
}

/** 本工作组所在控制器的可用 harness 清单（仅实际可用项；失败 → 可重试错误） */
export async function listAvailableHarnesses(
  userId: string,
  controllerId: string,
): Promise<HarnessSummary[]> {
  let types: string[];
  try {
    types = await getAvailableServerTypes(controllerId, userId);
  } catch (err) {
    throw harnessUnavailable(
      `控制器 Agent 能力信息不可用（${err instanceof Error ? err.message : String(err)}）`,
    );
  }
  return types.map((id) => ({ id, label: HARNESS_LABELS[id] ?? id }));
}

function toModeList(value: unknown): Array<{ id: string; name: string; description?: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.id === 'string')
    .map((item) => ({
      id: String(item.id),
      name: typeof item.name === 'string' && item.name ? item.name : String(item.id),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
    }));
}

function toModelList(value: unknown): Array<{ id: string; name: string; provider?: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.id === 'string')
    .map((item) => ({
      id: String(item.id),
      name: typeof item.name === 'string' && item.name ? item.name : String(item.id),
      ...(typeof item.provider === 'string' ? { provider: item.provider } : {}),
    }));
}

/** 指定 harness 的模式/模型清单与默认值（探测失败/超时 → 可重试错误，D-B6） */
export async function getHarnessOptions(
  userId: string,
  controllerId: string,
  harness: string,
): Promise<HarnessOptions> {
  const harnesses = await listAvailableHarnesses(userId, controllerId);
  if (!harnesses.some((entry) => entry.id === harness)) {
    throw new WorkgroupError(
      'HARNESS_NOT_AVAILABLE',
      `harness「${harness}」在当前控制器不可用。可用 harness：${
        harnesses.map((entry) => entry.id).join('、') || '无'
      }`,
      { availableHarnesses: harnesses.map((entry) => entry.id) },
    );
  }
  return loadHarnessOptionsOrThrow(userId, controllerId, harness);
}

async function loadHarnessOptionsOrThrow(
  userId: string,
  controllerId: string,
  harness: string,
): Promise<HarnessOptions> {
  let raw: Record<string, unknown>;
  try {
    raw = await sessionService.getAcpServerOptions(controllerId, harness, userId);
  } catch (err) {
    throw harnessUnavailable(
      `harness「${harness}」选项探测失败（${err instanceof Error ? err.message : String(err)}）`,
    );
  }
  if (!raw || !raw.probedAt) {
    throw harnessUnavailable(`harness「${harness}」选项探测失败或超时`);
  }
  return {
    harness,
    modes: toModeList(raw.modes),
    models: toModelList(raw.models),
    defaultModeId: typeof raw.currentModeId === 'string' ? raw.currentModeId : null,
    defaultModelId: typeof raw.currentModelId === 'string' ? raw.currentModelId : null,
  };
}

/**
 * 运行期换模型的权威清单解析（Issue #762 / 提案 D4、D4a、D18）。
 *
 * - harness 取值顺序：会话 `acpServerType` → 成员快照 → 组默认；
 * - **写路径**优先取会话协商快照（`availableModels` / `modes`）；
 * - `availableModels` 为空才探测；`modes` 仅在请求了有效非空模式且为空时探测（按需触发，
 *   不为补模式清单单独付重 IO）；
 * - 探测失败 / 探测后仍无模型清单 → `HARNESS_OPTIONS_UNAVAILABLE`（硬失败，保留原 message/details）。
 */
export interface SwitchOptionSession {
  acpServerType?: string | null;
  availableModels?: unknown;
  modes?: unknown;
}

export interface SwitchOptionsInput {
  session: SwitchOptionSession | null;
  memberSnapshot: ResolvedMemberAgentConfig | null;
  groupDefault: ResolvedMemberAgentConfig;
  /** 请求切换的模式（缺省 / null / '' = 保持当前模式，不触发模式探测） */
  requestedModeId?: string | null;
  /** 受控探测（锁定本工作组控制器；由调用方注入以便单测） */
  probe: (harness: string) => Promise<HarnessOptions>;
}

export interface SwitchOptions {
  acpServerType: string;
  models: Array<{ id: string; name: string; provider?: string }>;
  modes: Array<{ id: string; name: string; description?: string }>;
}

export async function resolveSwitchOptions(input: SwitchOptionsInput): Promise<SwitchOptions> {
  const harness =
    input.session?.acpServerType ??
    input.memberSnapshot?.acpServerType ??
    input.groupDefault.acpServerType;

  let models = toModelList(input.session?.availableModels);
  let modes = toModeList(input.session?.modes);
  const requestedModeId =
    typeof input.requestedModeId === 'string' && input.requestedModeId !== ''
      ? input.requestedModeId
      : null;
  const needsProbe = models.length === 0 || (requestedModeId !== null && modes.length === 0);

  if (needsProbe) {
    let probed: HarnessOptions;
    try {
      probed = await input.probe(harness);
    } catch (err) {
      if (err instanceof WorkgroupError) {
        throw new WorkgroupError('HARNESS_OPTIONS_UNAVAILABLE', err.message, err.details);
      }
      throw harnessUnavailable(
        `harness「${harness}」选项探测失败（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
    if (models.length === 0) models = probed.models;
    if (requestedModeId !== null && modes.length === 0) modes = probed.modes;
  }

  if (models.length === 0) {
    throw harnessUnavailable(`harness「${harness}」未能提供可选模型清单`);
  }

  return { acpServerType: harness, models, modes };
}

/**
 * `role_create` 快照校验（落库前，D-B7）：不产生半成品成员。
 *
 * - 三项全不传 → `null`（完整继承组默认，不触发任何探测）；
 * - 只传部分 → INVALID_PARAMS（先于任何探测）；
 * - harness 清单探测失败 → HARNESS_OPTIONS_UNAVAILABLE（硬失败）；
 * - mode/model 清单探测失败/为空 → 跳过命中校验（PRD 兼容探测不到清单的 harness）。
 */
export async function resolveMemberAgentConfig(
  userId: string,
  controllerId: string,
  input: MemberAgentConfigInput,
): Promise<ResolvedMemberAgentConfig | null> {
  if (!hasMemberAgentConfigInput(input)) return null;
  // 先做「三项全有/全无」的纯校验，避免部分参数触发不必要的能力探测
  assertConfigPresence(input);

  const acpServerType = String(input.acpServerType);
  const harnesses = await listAvailableHarnesses(userId, controllerId);
  const harnessIds = harnesses.map((entry) => entry.id);

  let modes: string[] = [];
  let models: string[] = [];
  if (harnessIds.includes(acpServerType)) {
    try {
      const options = await sessionService.getAcpServerOptions(
        controllerId,
        acpServerType,
        userId,
      );
      if (options?.probedAt) {
        modes = toModeList(options.modes).map((entry) => entry.id);
        models = toModelList(options.models).map((entry) => entry.id);
      }
    } catch (err) {
      // 清单探测失败：跳过 mode/model 命中校验（acp_server_type 仍须在 harness_list 内）
      logger.warn(
        { component: 'workgroup-harness-capability', controllerId, acpServerType, err },
        'probe harness options failed, skip mode/model validation',
      );
    }
  }

  return validateMemberAgentConfig(input, { harnesses: harnessIds, modes, models });
}
