import { describe, expect, it } from 'vitest';
import type { WorkgroupMemberData, WorkgroupMessageData } from '@/graphql/workgroup';
import {
  filterAndSortMessages,
  inactiveMemberLabel,
  partitionReceivers,
  receiversSummary,
  resolveDefaultReceivers,
} from '../workgroup-messages';

function makeMember(overrides: Partial<WorkgroupMemberData> = {}): WorkgroupMemberData {
  return {
    id: 'm-1',
    slug: 'orchestrator',
    kind: 'ORCHESTRATOR',
    subject: '编排者',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

const human = makeMember({
  id: 'm-human',
  slug: 'human',
  kind: 'HUMAN',
  subject: '@人类',
  state: 'ACTIVE',
  sessionId: null,
});

const activeBackend = makeMember({
  id: 'm-2',
  slug: 'backend',
  kind: 'MEMBER',
  subject: '后端开发',
});

const creatingFrontend = makeMember({
  id: 'm-3',
  slug: 'frontend',
  kind: 'MEMBER',
  subject: '前端开发',
  state: 'CREATING',
  sessionId: null,
});

const destroyedQa = makeMember({
  id: 'm-4',
  slug: 'qa',
  kind: 'MEMBER',
  subject: '测试',
  state: 'DESTROYED',
});

const failedOps = makeMember({
  id: 'm-5',
  slug: 'ops',
  kind: 'MEMBER',
  subject: '运维',
  state: 'FAILED',
  sessionId: null,
});

function makeMessage(overrides: Partial<WorkgroupMessageData> & { id: string }): WorkgroupMessageData {
  return {
    slug: overrides.id,
    subject: overrides.id,
    description: '',
    sender: 'orchestrator',
    receivers: [],
    unreadForHuman: false,
    delivery: 'QUEUE',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('workgroup-messages（接收者与展示派生纯函数，T-WGFB-WEB4/5）', () => {
  it('接收者分组：活跃可选、创建中禁用、失效单独折叠；HUMAN 不进入分组', () => {
    const partition = partitionReceivers([
      human,
      makeMember(),
      activeBackend,
      creatingFrontend,
      destroyedQa,
      failedOps,
    ]);

    expect(partition.selectable.map((member) => member.slug)).toEqual([
      'orchestrator',
      'backend',
    ]);
    expect(partition.creating.map((member) => member.slug)).toEqual(['frontend']);
    expect(partition.inactive.map((member) => member.slug)).toEqual(['qa', 'ops']);
    expect(inactiveMemberLabel(destroyedQa)).toBe('已销毁');
    expect(inactiveMemberLabel(failedOps)).toBe('拉起失败');
  });

  it('默认接收者：@orchestrator 活跃优先；否则回退首个活跃成员；无活跃成员为空', () => {
    expect(resolveDefaultReceivers([human, makeMember(), activeBackend])).toEqual([
      'orchestrator',
    ]);
    expect(
      resolveDefaultReceivers([
        human,
        makeMember({ state: 'FAILED', sessionId: null }),
        activeBackend,
      ]),
    ).toEqual(['backend']);
    expect(resolveDefaultReceivers([human, destroyedQa])).toEqual([]);
    expect(receiversSummary([])).toBe('暂无可用接收者');
  });

  it('接收者文案：广播互斥展示，具体成员逐个列出', () => {
    expect(receiversSummary(['@all'])).toBe('@all（全员广播）');
    expect(receiversSummary(['orchestrator', 'backend'])).toBe('@orchestrator、@backend');
  });

  it('仅看未读只保留 @人类 未读消息', () => {
    const messages = [
      makeMessage({ id: 'a', unreadForHuman: true, createdAt: '2026-12-01T00:00:00.000Z' }),
      makeMessage({ id: 'b', unreadForHuman: false, createdAt: '2026-12-01T00:01:00.000Z' }),
      makeMessage({ id: 'c', unreadForHuman: true, createdAt: '2026-12-01T00:02:00.000Z' }),
    ];

    expect(filterAndSortMessages(messages, { unreadOnly: true }).map((m) => m.id)).toEqual([
      'c',
      'a',
    ]);
  });

  it('按成员筛选匹配发送者/接收者，广播视为命中任意成员', () => {
    const messages = [
      makeMessage({ id: 'from-backend', sender: 'backend', receivers: ['orchestrator'] }),
      makeMessage({ id: 'to-backend', sender: 'orchestrator', receivers: ['backend'] }),
      makeMessage({ id: 'broadcast', sender: 'orchestrator', receivers: [] }),
      makeMessage({ id: 'other', sender: 'orchestrator', receivers: ['qa'] }),
    ];

    expect(
      filterAndSortMessages(messages, { memberSlug: 'backend' }).map((m) => m.id),
    ).toEqual(['from-backend', 'to-backend', 'broadcast']);
  });

  it('默认最新在前，可切换最早在前；相同时间保持原有相对顺序', () => {
    const messages = [
      makeMessage({ id: 'first', createdAt: '2026-12-01T00:00:00.000Z' }),
      makeMessage({ id: 'second', createdAt: '2026-12-01T00:02:00.000Z' }),
      makeMessage({ id: 'same-as-second', createdAt: '2026-12-01T00:02:00.000Z' }),
    ];

    expect(filterAndSortMessages(messages).map((m) => m.id)).toEqual([
      'second',
      'same-as-second',
      'first',
    ]);
    expect(filterAndSortMessages(messages, { order: 'oldest' }).map((m) => m.id)).toEqual([
      'first',
      'second',
      'same-as-second',
    ]);
  });

  it('筛选与排序为纯派生：不修改输入数组', () => {
    const messages = [
      makeMessage({ id: 'a', createdAt: '2026-12-01T00:00:00.000Z' }),
      makeMessage({ id: 'b', createdAt: '2026-12-01T00:01:00.000Z' }),
    ];
    const snapshot = messages.map((message) => message.id);

    filterAndSortMessages(messages, { unreadOnly: true, memberSlug: 'backend', order: 'oldest' });
    expect(messages.map((message) => message.id)).toEqual(snapshot);
  });
});
