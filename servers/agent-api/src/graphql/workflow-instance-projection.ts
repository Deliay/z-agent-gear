import type {
  FieldNode,
  FragmentDefinitionNode,
  SelectionSetNode,
} from 'graphql';
import type { GraphQLResolveInfo } from 'graphql';

/**
 * 列表重型字段默认排除项（提案 §3.1.3 / PR #785 评审项 2）。
 *
 * 采用「重型字段排除投影」而非白名单：默认保留实例全部轻量字段与 `nodes` 子文档，
 * 只排除未被客户端选择的大文本字段；只有当客户端显式选择对应字段时才取消排除。
 */
const DEFAULT_EXCLUSIONS: Record<string, 0> = {
  blackboard: 0,
  blackboardTrash: 0,
  blackboardUpdatedAt: 0,
  additionalPrompts: 0,
  'nodes.prompts': 0,
  'nodes.prefilledInput': 0,
};

type InfoLike = Pick<GraphQLResolveInfo, 'fieldNodes' | 'fragments'>;

function collectAllFieldNames(
  selectionSet: SelectionSetNode,
  fragments: InfoLike['fragments'],
  visitedFragments: Set<string>,
  fields: Set<string>,
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === 'Field') {
      fields.add(selection.name.value);
      if (selection.selectionSet) {
        collectAllFieldNames(selection.selectionSet, fragments, visitedFragments, fields);
      }
      continue;
    }
    if (selection.kind === 'InlineFragment') {
      if (selection.selectionSet) {
        collectAllFieldNames(selection.selectionSet, fragments, visitedFragments, fields);
      }
      continue;
    }
    if (selection.kind === 'FragmentSpread') {
      const name = selection.name.value;
      if (visitedFragments.has(name)) continue;
      visitedFragments.add(name);
      const fragment = fragments[name] as FragmentDefinitionNode | undefined;
      if (fragment) {
        collectAllFieldNames(fragment.selectionSet, fragments, visitedFragments, fields);
      }
    }
  }
}

/** 收集所有 `nodes` 选择集的直接子字段（用于判断 `nodes.prompts` 是否被显式选择） */
function collectNodeFieldNames(
  selectionSet: SelectionSetNode,
  fragments: InfoLike['fragments'],
  visitedFragments: Set<string>,
  nodeFields: Set<string>,
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === 'Field') {
      if (selection.name.value === 'nodes' && selection.selectionSet) {
        collectDirectFieldNames(selection.selectionSet, fragments, visitedFragments, nodeFields);
      }
      if (selection.selectionSet) {
        collectNodeFieldNames(selection.selectionSet, fragments, visitedFragments, nodeFields);
      }
      continue;
    }
    if (selection.kind === 'InlineFragment') {
      if (selection.selectionSet) {
        collectNodeFieldNames(selection.selectionSet, fragments, visitedFragments, nodeFields);
      }
      continue;
    }
    if (selection.kind === 'FragmentSpread') {
      const name = selection.name.value;
      if (visitedFragments.has(name)) continue;
      visitedFragments.add(name);
      const fragment = fragments[name] as FragmentDefinitionNode | undefined;
      if (fragment) {
        collectNodeFieldNames(fragment.selectionSet, fragments, visitedFragments, nodeFields);
      }
    }
  }
}

/** 收集选择集内直接字段名（含 inline / named fragment 展开） */
function collectDirectFieldNames(
  selectionSet: SelectionSetNode,
  fragments: InfoLike['fragments'],
  visitedFragments: Set<string>,
  fields: Set<string>,
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === 'Field') {
      fields.add(selection.name.value);
      continue;
    }
    if (selection.kind === 'InlineFragment') {
      if (selection.selectionSet) {
        collectDirectFieldNames(selection.selectionSet, fragments, visitedFragments, fields);
      }
      continue;
    }
    if (selection.kind === 'FragmentSpread') {
      const name = selection.name.value;
      if (visitedFragments.has(name)) continue;
      visitedFragments.add(name);
      const fragment = fragments[name] as FragmentDefinitionNode | undefined;
      if (fragment) {
        collectDirectFieldNames(fragment.selectionSet, fragments, visitedFragments, fields);
      }
    }
  }
}

/**
 * 从 GraphQL resolve info 构造列表投影。
 *
 * - 递归收集选择集（含 `items` 连接包装、inline fragment、named fragment）；
 * - 默认排除五项重型字段；
 * - 显式选择时仅移除对应排除项，不误删其他排项；
 * - `nodes` 永不整体排除（派生字段 `pullRequestLinks` / `pendingInteractionSessionIds` /
 *   `unavailableReason` 的依赖保留）；
 * - 不接受客户端传入字段清单。
 */
export function buildWorkflowInstanceListProjection(info: InfoLike): Record<string, 0 | 1> {
  const fields = new Set<string>();
  const nodeFields = new Set<string>();
  const visitedForFields = new Set<string>();
  const visitedForNodes = new Set<string>();

  for (const fieldNode of info.fieldNodes as readonly FieldNode[]) {
    if (!fieldNode.selectionSet) continue;
    collectAllFieldNames(fieldNode.selectionSet, info.fragments, visitedForFields, fields);
    collectNodeFieldNames(fieldNode.selectionSet, info.fragments, visitedForNodes, nodeFields);
  }

  const projection: Record<string, 0 | 1> = { ...DEFAULT_EXCLUSIONS };

  if (fields.has('blackboard')) delete projection.blackboard;
  if (fields.has('blackboardTrash')) delete projection.blackboardTrash;
  // blackboardUpdatedAt 不是 GraphQL 字段，但 BlackboardEntry.updatedAt 的唯一事实来源；
  // 任一黑板字段被显式选择时必须保留，避免列表/详情 updatedAt 口径漂移。
  if (fields.has('blackboard') || fields.has('blackboardTrash')) {
    delete projection.blackboardUpdatedAt;
  }
  if (fields.has('additionalPrompts')) delete projection.additionalPrompts;
  if (nodeFields.has('prompts')) delete projection['nodes.prompts'];
  if (nodeFields.has('prefilledInput')) delete projection['nodes.prefilledInput'];

  return projection;
}
