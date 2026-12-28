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

describe('apollo-cache automationRuns keyArgs', () => {
  const AUTOMATION_RUNS = gql`
    query AutomationRuns($triggerId: ID!, $first: Int, $after: String) {
      automationRuns(triggerId: $triggerId, first: $first, after: $after) {
        __typename
        items {
          __typename
          id
          status
        }
        nextCursor
        hasNextPage
      }
    }
  `;

  function writeRuns(
    cache: ReturnType<typeof createAgentGearCache>,
    triggerId: string,
    runs: Array<{ id: string; status: string }>,
    args: { after?: string } = {},
    nextCursor: string | null = null,
  ) {
    cache.writeQuery({
      query: AUTOMATION_RUNS,
      variables: { triggerId, first: 20, ...args },
      data: {
        automationRuns: {
          __typename: 'AutomationRunConnection',
          items: runs.map((run) => ({ __typename: 'AutomationRun', ...run })),
          nextCursor,
          hasNextPage: nextCursor !== null,
        },
      },
    });
  }

  function readRuns(cache: ReturnType<typeof createAgentGearCache>, triggerId: string) {
    return cache.readQuery<{
      automationRuns: { items: Array<{ id: string; status: string }> };
    }>({
      query: AUTOMATION_RUNS,
      variables: { triggerId, first: 20 },
    });
  }

  it('按 triggerId 隔离缓存条目，不同触发器历史不互相覆盖', () => {
    const cache = createAgentGearCache();
    writeRuns(cache, 'trigger-a', [{ id: 'run-a1', status: 'SUCCEEDED' }]);
    writeRuns(cache, 'trigger-b', [{ id: 'run-b1', status: 'FAILED' }]);

    expect(readRuns(cache, 'trigger-a')?.automationRuns.items.map((r) => r.id)).toEqual(['run-a1']);
    expect(readRuns(cache, 'trigger-b')?.automationRuns.items.map((r) => r.id)).toEqual(['run-b1']);
  });

  it('首页替换、追加页按 id 去重合并', () => {
    const cache = createAgentGearCache();
    writeRuns(cache, 'trigger-a', [{ id: 'run-2', status: 'SUCCEEDED' }], {}, 'cursor-1');
    writeRuns(
      cache,
      'trigger-a',
      [
        { id: 'run-2', status: 'SUCCEEDED' },
        { id: 'run-1', status: 'FAILED' },
      ],
      { after: 'cursor-1' },
      null,
    );

    expect(readRuns(cache, 'trigger-a')?.automationRuns.items).toEqual([
      { __typename: 'AutomationRun', id: 'run-2', status: 'SUCCEEDED' },
      { __typename: 'AutomationRun', id: 'run-1', status: 'FAILED' },
    ]);

    // 无 after 的首页写入替换整条连接
    writeRuns(cache, 'trigger-a', [{ id: 'run-3', status: 'SKIPPED_DEDUPE' }]);
    expect(readRuns(cache, 'trigger-a')?.automationRuns.items.map((r) => r.id)).toEqual(['run-3']);
  });
});

describe('apollo-cache NeedsYouItem keyFields', () => {
  it('NeedsYouItem 以 key 规范化，不同工作区/类型同 key 合并到同一缓存实体', () => {
    const NEEDS_YOU_KEY_QUERY = gql`
      query NeedsYouKeyTest {
        needsYouInbox {
          __typename
          totalCount
          truncated
          partial
          items {
            __typename
            key
            kind
            title
          }
        }
      }
    `;
    const cache = createAgentGearCache();
    cache.writeQuery({
      query: NEEDS_YOU_KEY_QUERY,
      data: {
        needsYouInbox: {
          __typename: 'NeedsYouInbox',
          totalCount: 2,
          truncated: false,
          partial: false,
          items: [
            { __typename: 'NeedsYouItem', key: 'permission:p1', kind: 'PERMISSION', title: '审批' },
            { __typename: 'NeedsYouItem', key: 'review:r1', kind: 'SESSION_REVIEW', title: '评审' },
          ],
        },
      },
    });
    const extracted = cache.extract();
    const normalizedKeys = Object.keys(extracted).filter((key) => key.startsWith('NeedsYouItem:'));
    expect(normalizedKeys).toHaveLength(2);
    const p1Key = normalizedKeys.find((key) => key.includes('permission:p1'))!;
    const r1Key = normalizedKeys.find((key) => key.includes('review:r1'))!;
    expect(p1Key).toBeTruthy();
    expect(r1Key).toBeTruthy();
    expect(extracted[p1Key]).toMatchObject({
      __typename: 'NeedsYouItem',
      key: 'permission:p1',
      title: '审批',
    });
    expect(extracted[r1Key]).toMatchObject({ key: 'review:r1', title: '评审' });
  });
});
