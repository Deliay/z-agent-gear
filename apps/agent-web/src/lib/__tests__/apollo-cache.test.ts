import { describe, expect, it } from 'vitest';
import { gql } from '@apollo/client';
import { createAgentGearCache } from '../apollo-cache';

const WORKFLOW_INSTANCES_BY_DIRECTORY = gql`
  query WorkflowInstancesByDirectory(
    $workingDirectoryId: ID
    $controllerId: ID
    $archived: Boolean
    $first: Int
    $after: String
  ) {
    workflowInstances(
      workingDirectoryId: $workingDirectoryId
      controllerId: $controllerId
      archived: $archived
      first: $first
      after: $after
    ) {
      __typename
      items {
        __typename
        id
        name
      }
      nextCursor
      hasNextPage
    }
  }
`;

function writeConnection(
  cache: ReturnType<typeof createAgentGearCache>,
  workingDirectoryId: string,
  id: string,
  name: string,
) {
  cache.writeQuery({
    query: WORKFLOW_INSTANCES_BY_DIRECTORY,
    variables: { workingDirectoryId },
    data: {
      workflowInstances: {
        __typename: 'WorkflowInstanceConnection',
        items: [{ __typename: 'WorkflowInstance', id, name }],
        nextCursor: null,
        hasNextPage: false,
      },
    },
  });
}

describe('apollo-cache workflowInstances keyArgs', () => {
  it('按 workingDirectoryId 隔离缓存条目，不同工作目录数据不互相覆盖', () => {
    const cache = createAgentGearCache();
    writeConnection(cache, 'wd-a', 'inst-a', '目录 A 实例');
    writeConnection(cache, 'wd-b', 'inst-b', '目录 B 实例');

    const resultA = cache.readQuery<{
      workflowInstances: { items: Array<{ id: string; name: string }> };
    }>({
      query: WORKFLOW_INSTANCES_BY_DIRECTORY,
      variables: { workingDirectoryId: 'wd-a' },
    });
    const resultB = cache.readQuery<{
      workflowInstances: { items: Array<{ id: string; name: string }> };
    }>({
      query: WORKFLOW_INSTANCES_BY_DIRECTORY,
      variables: { workingDirectoryId: 'wd-b' },
    });

    expect(resultA?.workflowInstances.items).toHaveLength(1);
    expect(resultA?.workflowInstances.items[0]?.name).toBe('目录 A 实例');
    expect(resultB?.workflowInstances.items).toHaveLength(1);
    expect(resultB?.workflowInstances.items[0]?.name).toBe('目录 B 实例');
  });

  it('workingDirectoryId 相同且仅分页参数不同时复用同一缓存条目', () => {
    const cache = createAgentGearCache();
    writeConnection(cache, 'wd-a', 'inst-a', '目录 A 实例');

    const result = cache.readQuery<{
      workflowInstances: { items: Array<{ id: string; name: string }> };
    }>({
      query: WORKFLOW_INSTANCES_BY_DIRECTORY,
      variables: { workingDirectoryId: 'wd-a', first: 20, after: 'cursor-1' },
    });

    expect(result?.workflowInstances.items[0]?.name).toBe('目录 A 实例');
  });
});
