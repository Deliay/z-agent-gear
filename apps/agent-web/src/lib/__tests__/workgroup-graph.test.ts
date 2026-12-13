import { describe, expect, it } from 'vitest';
import { buildWorkgroupGraph } from '../workgroup-graph';
import type {
  WorkgroupGraphMemberInput,
  WorkgroupGraphMessageInput,
} from '../workgroup-graph';

const members: WorkgroupGraphMemberInput[] = [
  { slug: 'orchestrator', subject: '编排者', state: 'ACTIVE', kind: 'ORCHESTRATOR' },
  { slug: 'backend', subject: '后端开发', state: 'ACTIVE', kind: 'MEMBER' },
  { slug: 'frontend', subject: '前端开发', state: 'CREATING', kind: 'MEMBER' },
];

function message(overrides: Partial<WorkgroupGraphMessageInput> & { slug: string }) {
  return {
    sender: 'orchestrator',
    receivers: [],
    subject: overrides.slug,
    ...overrides,
  };
}

describe('buildWorkgroupGraph（消息依赖图纯函数）', () => {
  it('T-WGW3a: 每成员一个节点，定向消息生成 sender → receiver 单边', () => {
    const graph = buildWorkgroupGraph(members, [
      message({ slug: 'm1', sender: 'orchestrator', receivers: ['backend'], subject: '分配任务' }),
    ]);

    expect(graph.nodes.map((node) => node.id)).toEqual(['orchestrator', 'backend', 'frontend']);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({
      id: 'orchestrator->backend',
      source: 'orchestrator',
      target: 'backend',
      count: 1,
      labels: ['分配任务'],
    });
    expect(graph.nodes.find((node) => node.id === 'orchestrator')).toMatchObject({
      label: '编排者',
      state: 'ACTIVE',
      kind: 'ORCHESTRATOR',
      outgoing: 1,
      incoming: 0,
    });
    expect(graph.nodes.find((node) => node.id === 'backend')).toMatchObject({
      incoming: 1,
      outgoing: 0,
    });
  });

  it('T-WGW3b: 广播（receivers 为空）展开为除发送者外的每个成员各一条边', () => {
    const graph = buildWorkgroupGraph(members, [
      message({ slug: 'm1', sender: 'orchestrator', receivers: [], subject: '全员通告' }),
    ]);

    expect(graph.edges).toHaveLength(2);
    expect(graph.edges.map((edge) => edge.target).sort()).toEqual(['backend', 'frontend']);
    expect(graph.edges.every((edge) => edge.source === 'orchestrator')).toBe(true);
    expect(graph.nodes.find((node) => node.id === 'orchestrator')?.outgoing).toBe(2);
  });

  it('T-WGW3c: 跳过自环（发送者给自己）', () => {
    const graph = buildWorkgroupGraph(members, [
      message({ slug: 'm1', sender: 'backend', receivers: ['backend', 'frontend'] }),
    ]);

    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].target).toBe('frontend');
  });

  it('T-WGW3d: 跳过未知接收者 / 未知发送者', () => {
    const graph = buildWorkgroupGraph(members, [
      message({ slug: 'm1', sender: 'backend', receivers: ['frontend', 'ghost'] }),
      message({ slug: 'm2', sender: 'ghost', receivers: ['backend'] }),
    ]);

    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({ source: 'backend', target: 'frontend' });
  });

  it('T-WGW3e: 同向边聚合计数并合并主题（去重保序）', () => {
    const graph = buildWorkgroupGraph(members, [
      message({ slug: 'm1', sender: 'orchestrator', receivers: ['backend'], subject: '审查代码' }),
      message({ slug: 'm2', sender: 'orchestrator', receivers: ['backend'], subject: '补充测试' }),
      message({ slug: 'm3', sender: 'orchestrator', receivers: ['backend'], subject: '审查代码' }),
    ]);

    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({
      source: 'orchestrator',
      target: 'backend',
      count: 3,
      labels: ['审查代码', '补充测试'],
    });
    // 节点 badge 口径为聚合后的方向数，而非消息条数
    expect(graph.nodes.find((node) => node.id === 'orchestrator')?.outgoing).toBe(1);
    expect(graph.nodes.find((node) => node.id === 'backend')?.incoming).toBe(1);
  });

  it('空消息时保留全部节点且无边', () => {
    const graph = buildWorkgroupGraph(members, []);

    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toEqual([]);
  });

  it('T-WGWEB3: 运行态字段原样透传到节点，不参与布局/边聚合', () => {
    const graph = buildWorkgroupGraph(
      [
        ...members.slice(0, 2),
        {
          slug: 'idle',
          subject: '空闲成员',
          state: 'ACTIVE',
          kind: 'MEMBER',
          sessionStatus: 'idling',
          idleStalled: true,
        },
      ],
      [message({ slug: 'm1', sender: 'orchestrator', receivers: ['idle'] })],
    );

    const idleNode = graph.nodes.find((node) => node.id === 'idle');
    expect(idleNode).toMatchObject({
      sessionStatus: 'idling',
      idleStalled: true,
      incoming: 1,
      outgoing: 0,
    });
    expect(graph.edges).toHaveLength(1);
    // 缺少运行态字段时归一为 null / false，节点集合与边数不变
    expect(graph.nodes.find((node) => node.id === 'backend')).toMatchObject({
      sessionStatus: null,
      idleStalled: false,
    });
  });
});
