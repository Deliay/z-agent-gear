import { describe, expect, it } from 'vitest';
import {
  parse,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
} from 'graphql';
import { buildWorkflowInstanceListProjection } from './workflow-instance-projection.js';

function infoFor(document: string) {
  const ast: DocumentNode = parse(document);
  const operation = ast.definitions.find(
    (definition): definition is OperationDefinitionNode => definition.kind === 'OperationDefinition',
  );
  if (!operation) throw new Error('operation missing');
  const fieldNode = operation.selectionSet.selections.find(
    (selection): selection is FieldNode =>
      selection.kind === 'Field' && selection.name.value === 'workflowInstances',
  );
  if (!fieldNode) throw new Error('workflowInstances field missing');
  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const definition of ast.definitions) {
    if (definition.kind === 'FragmentDefinition') {
      fragments[definition.name.value] = definition;
    }
  }
  return { fieldNodes: [fieldNode], fragments };
}

function projectionFor(itemsSelection: string) {
  return buildWorkflowInstanceListProjection(
    infoFor(`query Q { workflowInstances { items { ${itemsSelection} } nextCursor hasNextPage } }`),
  );
}

describe('workflow instance 列表投影（T-WCLP-PROJ1~5）', () => {
  it('默认排除重型字段（含 nodes.prefilledInput），nodes 不整体排除', () => {
    const projection = projectionFor('id name nodes { id type status }');
    expect(projection).toMatchObject({
      blackboard: 0,
      blackboardTrash: 0,
      blackboardUpdatedAt: 0,
      additionalPrompts: 0,
      'nodes.prompts': 0,
      'nodes.prefilledInput': 0,
    });
    expect(projection.nodes).toBeUndefined();
  });

  it('显式选择 nodes.prefilledInput 时取消对应排除，未选择时保留排除', () => {
    const withPrefill = projectionFor('id nodes { id prefilledInput }');
    expect(withPrefill['nodes.prefilledInput']).toBeUndefined();
    expect(withPrefill['nodes.prompts']).toBe(0);

    const withoutPrefill = projectionFor('id nodes { id name }');
    expect(withoutPrefill['nodes.prefilledInput']).toBe(0);
    expect(withoutPrefill['nodes.prompts']).toBe(0);
  });

  it('inline / named fragment 内选择 nodes.prefilledInput 同样取消排除', () => {
    const document = `
      query Q {
        workflowInstances {
          items {
            ... on WorkflowInstance { nodes { id prefilledInput } }
          }
        }
      }
    `;
    expect(buildWorkflowInstanceListProjection(infoFor(document))['nodes.prefilledInput']).toBeUndefined();

    const namedDocument = `
      query Q {
        workflowInstances { items { ...InstancePrefill } }
      }
      fragment InstancePrefill on WorkflowInstance {
        nodes { id prefilledInput }
      }
    `;
    expect(buildWorkflowInstanceListProjection(infoFor(namedDocument))['nodes.prefilledInput']).toBeUndefined();
  });

  it('显式选择重型字段时仅取消对应排除项', () => {
    const projection = projectionFor(
      'id blackboard { key value } additionalPrompts { key value } nodes { id prompts }',
    );
    expect(projection.blackboard).toBeUndefined();
    expect(projection.additionalPrompts).toBeUndefined();
    expect(projection['nodes.prompts']).toBeUndefined();
    // 黑板 updatedAt 的唯一事实来源必须随黑板保留，避免列表/详情口径漂移
    expect(projection.blackboardUpdatedAt).toBeUndefined();
    // 未选择的仍保留排除
    expect(projection.blackboardTrash).toBe(0);
  });

  it('显式选择 blackboardTrash 时取消对应排除并保留 updatedAt 来源', () => {
    const projection = projectionFor('id blackboardTrash { key value }');
    expect(projection.blackboardTrash).toBeUndefined();
    expect(projection.blackboardUpdatedAt).toBeUndefined();
    expect(projection.blackboard).toBe(0);
  });

  it('inline / named fragment 内的选择均被收集', () => {
    const document = `
      query Q {
        workflowInstances {
          items {
            ... on WorkflowInstance { id blackboard { key } }
            ...InstanceFields
          }
        }
      }
      fragment InstanceFields on WorkflowInstance {
        additionalPrompts { key value }
        nodes { id prompts }
      }
    `;
    const projection = buildWorkflowInstanceListProjection(infoFor(document));
    expect(projection.blackboard).toBeUndefined();
    expect(projection.additionalPrompts).toBeUndefined();
    expect(projection['nodes.prompts']).toBeUndefined();
    expect(projection.blackboardTrash).toBe(0);
  });

  it('派生字段依赖不被投影删除（未显式选择 nodes 也保留 nodes 轻量字段）', () => {
    const projection = projectionFor(
      'id pullRequestLinks { pullRequestId nodeId nodeName } pendingInteractionSessionIds unavailableReason',
    );
    expect(projection.nodes).toBeUndefined();
    expect(projection['nodes.prompts']).toBe(0);
    expect(projection['nodes.prefilledInput']).toBe(0);
  });

  it('顶层未选择任何重型字段时不会误删默认排除项', () => {
    const projection = projectionFor('id currentNodeNames lastNodeName nodes { id sessionId }');
    expect(projection).toEqual({
      blackboard: 0,
      blackboardTrash: 0,
      blackboardUpdatedAt: 0,
      additionalPrompts: 0,
      'nodes.prompts': 0,
      'nodes.prefilledInput': 0,
    });
  });
});
