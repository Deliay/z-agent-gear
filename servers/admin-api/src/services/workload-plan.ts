/**
 * 启动计划展开纯函数（提案 §5.2 实现点 2、§计划期裁决 4~6）。
 *
 * 输入为「显式选择 + 工作负载定义快照」，不依赖 Mongoose，便于单测覆盖全分支：
 * - 后序 DFS：先访问 `dependsOnWorkloadIds` 全部依赖（按配置顺序），再输出自身，
 *   天然实现「依赖先于依赖方」「同一负载只出现一次」「多条路径去重」。
 * - 显式选择优先：显式选中的工作负载使用用户参数且 `implicit=false`，
 *   即使它是通过其它工作负载的依赖被访问到（只执行一次、显式参数优先）。
 * - 参数归一：显式参数优先、缺省字段填默认值、隐式依赖用默认值；
 *   未知参数报 `unknown parameter: <key>`，类型/取值非法报 `invalid value for parameter <key>`。
 * - 展开后条数 > 10 报 `expanded workloads exceed 10`；依赖环报 `dependency cycle detected`（含环路径）。
 */

export type WorkloadParamType = 'select' | 'multi_select' | 'text' | 'boolean';

export interface WorkloadParamFieldSnapshot {
  key: string;
  label?: string;
  type: WorkloadParamType | string;
  options?: string[];
  defaultValue?: unknown;
}

export interface WorkloadDefinitionSnapshot {
  id: string;
  /** 展示/错误文案用名称；缺省回退 id（兼容旧夹具）。 */
  name?: string;
  /** STANDARD / HARNESS / CONTAINER（大小写不敏感）；缺省按 standard。 */
  workloadKind?: string | null;
  /** 容器基础镜像标识（小写 slug）；仅 CONTAINER 有值。 */
  containerKey?: string | null;
  paramSchema: WorkloadParamFieldSnapshot[];
  dependsOnWorkloadIds: string[];
}

/** 是否为容器基础镜像工作负载（大小写不敏感，缺省/非字符串视为非容器）。 */
export function isContainerWorkloadKind(kind: unknown): boolean {
  return typeof kind === 'string' && kind.toLowerCase() === 'container';
}

export interface WorkloadSelection {
  workloadId: string;
  params?: Record<string, unknown> | null;
  /** 本次启动该显式选择是否为「必须」；缺省/非布尔一律按 false（裁决 1）。 */
  required?: boolean;
}

export interface WorkloadPlanItem {
  workloadId: string;
  params: Record<string, unknown>;
  implicit: boolean;
  /** 本次启动该条是否为「必须」；隐式依赖永远 false（裁决 1）。 */
  required: boolean;
}

/** 展开后工作负载条数上限（提案 §6.2 约束「单次挂载 ≤10」） */
export const MAX_EXPANDED_WORKLOADS = 10;
/** TEXT 参数值最大字符数（裁决 6） */
export const MAX_PARAM_TEXT_LENGTH = 1024;

/** 按类型校验并归一单个参数值；非法抛 `invalid value for parameter <key>`。 */
export function normalizeParamValue(
  field: WorkloadParamFieldSnapshot,
  value: unknown,
): string | string[] | boolean {
  const type = String(field.type).toLowerCase();
  const options = field.options ?? [];
  switch (type) {
    case 'select':
      if (typeof value !== 'string' || !options.includes(value)) {
        throw new Error(`invalid value for parameter ${field.key}`);
      }
      return value;
    case 'multi_select':
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && options.includes(item))) {
        throw new Error(`invalid value for parameter ${field.key}`);
      }
      // 去重（保留首次出现顺序）；空数组合法
      return [...new Set(value as string[])];
    case 'text':
      if (typeof value !== 'string' || value.length > MAX_PARAM_TEXT_LENGTH) {
        throw new Error(`invalid value for parameter ${field.key}`);
      }
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new Error(`invalid value for parameter ${field.key}`);
      }
      return value;
    default:
      throw new Error(`invalid value for parameter ${field.key}`);
  }
}

/**
 * 归一某工作负载的参数：显式选择用用户参数（缺省字段填默认值），隐式依赖用默认值。
 * 未知参数（用户传了 schema 中不存在的键）报 `unknown parameter: <key>`。
 */
export function normalizeWorkloadParams(
  definition: WorkloadDefinitionSnapshot,
  userParams: Record<string, unknown>,
): Record<string, unknown> {
  const schema = definition.paramSchema ?? [];
  const keys = new Set(schema.map((field) => field.key));
  for (const key of Object.keys(userParams)) {
    if (!keys.has(key)) throw new Error(`unknown parameter: ${key}`);
  }

  const params: Record<string, unknown> = {};
  for (const field of schema) {
    const hasUserValue = Object.prototype.hasOwnProperty.call(userParams, field.key);
    const raw = hasUserValue ? userParams[field.key] : field.defaultValue;
    params[field.key] = normalizeParamValue(field, raw);
  }
  return params;
}

/**
 * 校验显式选择的工作负载（含传递依赖）与目标容器基础镜像兼容：
 * - 显式 ID 必须存在（`workload not found`）；
 * - 依赖必须存在（`dependency workload not found: <id>`）且无环（`dependency cycle detected: <path>`）；
 * - 任一显式负载直接/传递可达的 CONTAINER 集合 >1 抛 `workload cannot depend on multiple containers`；
 * - 恰为 1 个 CONTAINER 且其 containerKey !== targetContainerKey，
 *   抛 `workload is incompatible with selected container: <显式负载 name>`；
 * - 0 个（通用负载）或 key 一致通过。CONTAINER 自身可达集合为自身。
 */
export function assertWorkloadsCompatibleWithContainer(
  workloadIds: readonly string[],
  definitions: readonly WorkloadDefinitionSnapshot[],
  targetContainerKey: string,
): void {
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));

  for (const workloadId of workloadIds) {
    const selectedId = String(workloadId);
    const selectedDefinition = definitionById.get(selectedId);
    if (!selectedDefinition) throw new Error('workload not found');

    const containers = new Set<string>();
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (id: string, path: readonly string[]): void => {
      const color = state.get(id);
      if (color === 'done') return;
      if (color === 'visiting') {
        const cycle = [...path.slice(path.indexOf(id)), id];
        throw new Error(`dependency cycle detected: ${cycle.join(' -> ')}`);
      }
      const definition = definitionById.get(id);
      if (!definition) throw new Error(`dependency workload not found: ${id}`);
      if (isContainerWorkloadKind(definition.workloadKind)) {
        containers.add(id);
        state.set(id, 'done');
        return;
      }
      state.set(id, 'visiting');
      for (const dependencyId of definition.dependsOnWorkloadIds ?? []) {
        visit(String(dependencyId), [...path, id]);
      }
      state.set(id, 'done');
    };
    visit(selectedId, []);

    if (containers.size > 1) {
      throw new Error('workload cannot depend on multiple containers');
    }
    if (containers.size === 1) {
      const [containerId] = containers;
      const container = definitionById.get(containerId!);
      if ((container?.containerKey ?? null) !== targetContainerKey) {
        throw new Error(
          `workload is incompatible with selected container: ${selectedDefinition.name ?? selectedDefinition.id}`,
        );
      }
    }
  }
}

/**
 * 展开显式选择 + 隐式依赖，返回有序执行计划（顺序即执行顺序）。
 * 不依赖 Mongoose，`definitions` 为定义快照（可一次批量查询后传入）。
 * CONTAINER 节点作为显式选择或隐式依赖均被跳过（不归一参数、不推入、不计数）。
 */
export function resolveWorkloadPlan(
  explicitSelections: WorkloadSelection[],
  definitions: WorkloadDefinitionSnapshot[],
  options: { maxWorkloads?: number } = {},
): WorkloadPlanItem[] {
  const max = options.maxWorkloads ?? MAX_EXPANDED_WORKLOADS;
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));

  const explicitById = new Map<string, WorkloadSelection>();
  for (const selection of explicitSelections) {
    const id = String(selection.workloadId);
    if (explicitById.has(id)) throw new Error('duplicate workload selection');
    explicitById.set(id, selection);
  }

  // 显式选择的 ID 必须存在（与「依赖不存在」区分文案）
  for (const id of explicitById.keys()) {
    if (!definitionById.has(id)) throw new Error('workload not found');
  }

  const plan: WorkloadPlanItem[] = [];
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (id: string): void => {
    if (visited.has(id)) return;
    const cycleStart = stack.indexOf(id);
    if (cycleStart !== -1) {
      const cycle = [...stack.slice(cycleStart), id];
      throw new Error(`dependency cycle detected: ${cycle.join(' -> ')}`);
    }
    const definition = definitionById.get(id);
    if (!definition) throw new Error(`dependency workload not found: ${id}`);

    if (isContainerWorkloadKind(definition.workloadKind)) {
      // 容器节点只表达镜像归属，不进入执行计划、不归一参数、不遍历其依赖。
      visited.add(id);
      return;
    }

    stack.push(id);
    for (const dependencyId of definition.dependsOnWorkloadIds ?? []) {
      visit(String(dependencyId));
    }
    stack.pop();
    visited.add(id);

    // 显式选择优先：无论经何路径访问到，只要在显式集合中即用用户参数且 implicit=false
    const explicit = explicitById.get(id);
    const params = normalizeWorkloadParams(definition, explicit?.params ?? {});
    // required 唯一语义（裁决 1）：显式选择取 `=== true`，隐式依赖与缺省一律 false。
    plan.push({
      workloadId: id,
      params,
      implicit: !explicit,
      required: explicit?.required === true,
    });
  };

  for (const selection of explicitSelections) visit(String(selection.workloadId));

  if (plan.length > max) throw new Error(`expanded workloads exceed ${max}`);

  return plan;
}
