import type {
  WorkgroupMemberModeOptionData,
  WorkgroupMemberModelOptionData,
} from '@/graphql/workgroup';

/**
 * 工作组成员运行期更换模型（#762）三阶段词表与错误映射。
 *
 * 单一来源约束（计划 D15/D16）：
 * - 三阶段文案、起始步骤、失败步骤映射只在本文件定义；
 * - `WorkgroupSwitchModelDialog` 与 `WorkgroupDashboardTab` 禁止自写第二套 code → stage 映射；
 * - 失败步骤只读 GraphQL `extensions.code`，禁止解析中文文案。
 */

/** 一次更换操作的三个阶段（服务端为单次原子请求，前端仅按阶段叙事） */
export type ModelSwitchStep = 'stop' | 'switch' | 'continue';

/** 阶段顺序唯一来源 */
export const MODEL_SWITCH_STEPS: readonly ModelSwitchStep[] = ['stop', 'switch', 'continue'];

/** 阶段中文标签唯一来源 */
export const MODEL_SWITCH_STEP_LABELS: Record<ModelSwitchStep, string> = {
  stop: '停止中',
  switch: '切换模型',
  continue: '继续对话',
};

/** 阶段展示状态（done = 已完成 / active = 进行中 / pending = 未开始 / failed = 失败） */
export type ModelSwitchStepState = 'done' | 'active' | 'pending' | 'failed';

/** 非 Error 异常的统一兜底文案 */
export const SWITCH_MODEL_FALLBACK_ERROR = '更换模型失败，请重试';

/** 更换模型提交入参（与 GraphQL mutation 同名语义） */
export interface WorkgroupModelSwitchInput {
  modelId: string;
  /** 缺省 / null / '' 一律表示「保持当前模式」 */
  modeId?: string | null;
  /** 可选续跑附加指令（服务端单行化，≤500 字） */
  continuePrompt?: string | null;
}

/**
 * 起始步骤由成员当前运行态决定（PRD 功能点 4）：
 * - 执行中 → 从「停止中」开始；
 * - 空闲 / 其它 → 跳过停止，直接从「切换模型」开始。
 */
export function initialSwitchStep(sessionStatus?: string | null): ModelSwitchStep {
  return sessionStatus === 'running' ? 'stop' : 'switch';
}

/**
 * 按起始步骤与失败步骤推导三步状态：
 * 起始步骤之前的步骤视为已完成（空闲成员跳过停止），失败步骤标红，其余 pending；
 * `completed = true`（请求成功返回）时三步全部完成。
 */
export function modelSwitchStepStates(
  initialStep: ModelSwitchStep,
  failedStep: ModelSwitchStep | null,
  completed = false,
): Record<ModelSwitchStep, ModelSwitchStepState> {
  const initialIndex = MODEL_SWITCH_STEPS.indexOf(initialStep);
  const failedIndex = failedStep ? MODEL_SWITCH_STEPS.indexOf(failedStep) : -1;
  const states = {} as Record<ModelSwitchStep, ModelSwitchStepState>;

  MODEL_SWITCH_STEPS.forEach((step, index) => {
    if (completed) {
      states[step] = 'done';
      return;
    }
    if (failedIndex >= 0) {
      if (index < failedIndex) states[step] = 'done';
      else if (index === failedIndex) states[step] = 'failed';
      else states[step] = 'pending';
      return;
    }
    if (index < initialIndex) states[step] = 'done';
    else if (index === initialIndex) states[step] = 'active';
    else states[step] = 'pending';
  });

  return states;
}

/**
 * 失败步骤映射（只读 `extensions.code`）：
 * - 停止超时 → 停止中；续跑注入失败 → 继续对话；其余（清单 / 模式 / 状态 / 参数）→ 切换模型。
 */
export function switchFailureStage(code?: string | null): ModelSwitchStep {
  if (code === 'SESSION_STOP_TIMEOUT') return 'stop';
  if (code === 'CONTINUE_PROMPT_FAILED') return 'continue';
  return 'switch';
}

export interface WorkgroupErrorInfo {
  /** 服务端逐字文案（非业务错误 / 非 Error 时为兜底文案） */
  message: string;
  /** GraphQL `extensions.code`；非业务错误为 null */
  code: string | null;
  /** GraphQL `extensions.details`（如权威可选清单） */
  details: Record<string, unknown> | null;
}

interface ApolloLikeError {
  message?: unknown;
  graphQLErrors?: Array<{
    message?: unknown;
    extensions?: Record<string, unknown> | null;
  }> | null;
}

/**
 * 从 Apollo 错误对象提取服务端错误信封：
 * 优先 `graphQLErrors[0]`（message / extensions.code / extensions.details），回退 `Error.message`。
 */
export function extractWorkgroupError(err: unknown): WorkgroupErrorInfo {
  const apolloError = err as ApolloLikeError | null;
  const graphQLError = apolloError?.graphQLErrors?.[0];

  if (graphQLError) {
    const extensions = graphQLError.extensions ?? null;
    const code = typeof extensions?.code === 'string' ? extensions.code : null;
    const details =
      extensions?.details && typeof extensions.details === 'object'
        ? (extensions.details as Record<string, unknown>)
        : null;
    return {
      message:
        typeof graphQLError.message === 'string' && graphQLError.message
          ? graphQLError.message
          : SWITCH_MODEL_FALLBACK_ERROR,
      code,
      details,
    };
  }

  if (err instanceof Error && err.message) {
    return { message: err.message, code: null, details: null };
  }

  return { message: SWITCH_MODEL_FALLBACK_ERROR, code: null, details: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * 解析服务端 `extensions.details.availableModels`（权威清单）：
 * 非法结构 / 缺字段的条目直接忽略；无有效条目时返回 null（调用方保持原清单）。
 */
export function parseAvailableModels(
  details: Record<string, unknown> | null | undefined,
): WorkgroupMemberModelOptionData[] | null {
  const raw = details?.availableModels;
  if (!Array.isArray(raw)) return null;

  const options = raw.flatMap<WorkgroupMemberModelOptionData>((item) => {
    if (!isRecord(item)) return [];
    const { id, name, provider } = item;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return [];
    return [{ id, name, provider: typeof provider === 'string' ? provider : null }];
  });

  return options.length > 0 ? options : null;
}

/**
 * 解析服务端 `extensions.details.availableModes`（权威清单）：
 * 非法结构 / 缺字段的条目直接忽略；无有效条目时返回 null（调用方保持原清单）。
 */
export function parseAvailableModes(
  details: Record<string, unknown> | null | undefined,
): WorkgroupMemberModeOptionData[] | null {
  const raw = details?.availableModes;
  if (!Array.isArray(raw)) return null;

  const options = raw.flatMap<WorkgroupMemberModeOptionData>((item) => {
    if (!isRecord(item)) return [];
    const { id, name, description } = item;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return [];
    return [{ id, name, description: typeof description === 'string' ? description : null }];
  });

  return options.length > 0 ? options : null;
}
