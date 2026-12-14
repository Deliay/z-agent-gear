import { describe, expect, it } from 'vitest';
import {
  buildWorkgroupGraph,
  buildWorkgroupLayoutEdges,
  computeWorkgroupRanks,
} from '../workgroup-graph';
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

/* ------------------------------------------------------------------------- */
/* #765 分层布局（T-WGFB-WEB7）                                               */
/* ------------------------------------------------------------------------- */

const layeredMembers: WorkgroupGraphMemberInput[] = [
  { slug: 'human', subject: '@人类', state: 'ACTIVE', kind: 'HUMAN' },
  { slug: 'orchestrator', subject: '编排者', state: 'ACTIVE', kind: 'ORCHESTRATOR' },
  { slug: 'backend', subject: '后端开发', state: 'ACTIVE', kind: 'MEMBER' },
  { slug: 'frontend', subject: '前端开发', state: 'ACTIVE', kind: 'MEMBER' },
];

function directed(
  slug: string,
  sender: string,
  receivers: string[],
  subject = slug,
): WorkgroupGraphMessageInput {
  return { slug, sender, receivers, subject };
}

function expectAcyclicLayout(
  graph: ReturnType<typeof buildWorkgroupGraph>,
  ranks: Map<string, number>,
  dependencies: Map<string, string[]>,
) {
  // 布局依赖必须严格指向更低层：存在环时必然违反 rank 单调性
  for (const node of graph.nodes) {
    for (const dependency of dependencies.get(node.id) ?? []) {
      expect(ranks.get(dependency)).toBeLessThan(ranks.get(node.id) as number);
    }
  }
}

describe('computeWorkgroupRanks / buildWorkgroupLayoutEdges（#765 拓扑分层）', () => {
  it('T-WGFB-WEB7a: 无消息时呈现「人类 → 编排者 → 成员」三层，孤立成员锚定编排者', () => {
    const graph = buildWorkgroupGraph(layeredMembers, []);
    const { ranks } = computeWorkgroupRanks(graph);

    expect(ranks.get('human')).toBe(0);
    expect(ranks.get('orchestrator')).toBe(1);
    expect(ranks.get('backend')).toBe(2);
    expect(ranks.get('frontend')).toBe(2);

    const dependencies = buildWorkgroupLayoutEdges(graph, ranks);
    expect(dependencies.get('orchestrator')).toEqual(['human']);
    expect(dependencies.get('backend')).toEqual(['orchestrator']);
    expect(dependencies.get('frontend')).toEqual(['orchestrator']);
    expectAcyclicLayout(graph, ranks, dependencies);
  });

  it('T-WGFB-WEB7b: 双向边取主导方向，回向边不会反转主导层级', () => {
    const graph = buildWorkgroupGraph(layeredMembers, [
      directed('m1', 'orchestrator', ['backend']),
      directed('m2', 'backend', ['frontend']),
      directed('m3', 'frontend', ['backend']),
      directed('m4', 'frontend', ['backend']),
    ]);
    const { ranks, dominantEdges } = computeWorkgroupRanks(graph);

    // frontend → backend 条数更多，主导方向为 frontend → backend：backend 被抬高
    expect(ranks.get('backend')).toBeGreaterThan(ranks.get('frontend') as number);
    const pair = dominantEdges.find(
      (edge) =>
        (edge.source === 'backend' && edge.target === 'frontend') ||
        (edge.source === 'frontend' && edge.target === 'backend'),
    );
    expect(pair).toMatchObject({ source: 'frontend', target: 'backend', count: 2 });

    const dependencies = buildWorkgroupLayoutEdges(graph, ranks);
    expectAcyclicLayout(graph, ranks, dependencies);
  });

  it('T-WGFB-WEB7c: 三节点环无反转，布局依赖只取递增边', () => {
    const graph = buildWorkgroupGraph(layeredMembers, [
      directed('m1', 'orchestrator', ['backend']),
      directed('m2', 'backend', ['frontend']),
      directed('m3', 'frontend', ['backend']),
      directed('m4', 'backend', ['human']),
    ]);
    const { ranks } = computeWorkgroupRanks(graph);
    const dependencies = buildWorkgroupLayoutEdges(graph, ranks);

    expectAcyclicLayout(graph, ranks, dependencies);
    // 平手取首次出现方向（backend → frontend），回向边（frontend → backend）不进入布局依赖
    expect(dependencies.get('backend') ?? []).not.toContain('frontend');
  });

  it('T-WGFB-WEB7d: rank 压缩为连续层，缺失人类层时编排者回到第 0 层', () => {
    const graph = buildWorkgroupGraph(
      [
        { slug: 'orchestrator', subject: '编排者', state: 'ACTIVE', kind: 'ORCHESTRATOR' },
        { slug: 'backend', subject: '后端开发', state: 'ACTIVE', kind: 'MEMBER' },
      ],
      [],
    );
    const { ranks } = computeWorkgroupRanks(graph);

    expect(ranks.get('orchestrator')).toBe(0);
    expect(ranks.get('backend')).toBe(1);
  });

  it('T-WGFB-WEB7e: 自环不参与分层', () => {
    const graph = {
      nodes: [
        {
          id: 'human',
          label: '@人类',
          subject: '@人类',
          state: 'ACTIVE',
          kind: 'HUMAN',
          incoming: 0,
          outgoing: 0,
        },
        {
          id: 'backend',
          label: '后端开发',
          subject: '后端开发',
          state: 'ACTIVE',
          kind: 'MEMBER',
          incoming: 0,
          outgoing: 0,
        },
      ],
      edges: [
        { id: 'backend->backend', source: 'backend', target: 'backend', count: 5, labels: ['自环'] },
      ],
    };
    const { ranks } = computeWorkgroupRanks(graph);

    expect(ranks.get('human')).toBe(0);
    expect(ranks.get('backend')).toBe(1);
  });
});
