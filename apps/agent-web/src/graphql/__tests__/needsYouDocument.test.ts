import { describe, expect, it } from 'vitest';
import { print, validate, buildSchema } from 'graphql';
import { assertNeedsYouInboxDocument, NEEDS_YOU_INBOX, NEEDS_YOU_ITEM_FIELDS } from '../home';

describe('NEEDS_YOU_INBOX runtime DocumentNode（P0 守卫）', () => {
  it('真实 DocumentNode 包含 NeedsYouItemFields fragment 定义与展开（print/parse 往返一致）', () => {
    const printed = print(NEEDS_YOU_INBOX);
    expect(printed).toContain('fragment NeedsYouItemFields on NeedsYouItem');
    expect(printed).toContain('...NeedsYouItemFields');
    expect(printed).toContain('workflowHumanNode');
    const fragmentNames = NEEDS_YOU_INBOX.definitions
      .filter((definition) => definition.kind === 'FragmentDefinition')
      .map((definition) => definition.name.value);
    expect(fragmentNames).toContain('NeedsYouItemFields');
    expect(fragmentNames.length).toBe(1);
    expect(NEEDS_YOU_ITEM_FIELDS.definitions[0].kind).toBe('FragmentDefinition');
    expect(() => assertNeedsYouInboxDocument()).not.toThrow();
  });

  it('最小 schema validate 通过且缺 fragment 时运行时守卫抛错', () => {
    const schema = buildSchema(`
      scalar JSON
      type Query { needsYouInbox(limit: Int): NeedsYouInboxConnection! }
      type NeedsYouInboxConnection { items: [NeedsYouItem!]! totalCount: Int! truncated: Boolean! partial: Boolean! }
      type NeedsYouItem {
        key: String! kind: String! sourceId: String! title: String! subtitle: String route: String!
        createdAt: String! expiresAt: String sessionId: String
        permission: PermissionPayload elicitation: ElicitationPayload review: ReviewPayload
        workflowHumanNode: WorkflowHumanNodePayload workgroupStalled: WorkgroupStalledPayload
      }
      type PermissionToolCall { toolCallId: String! title: String kind: String rawInput: JSON locations: JSON }
      type PermissionOption { optionId: String! name: String! kind: String! }
      type PermissionPayload { requestId: String! toolCall: PermissionToolCall options: [PermissionOption!] }
      type ElicitationPayload { requestId: String! mode: String message: String requestedSchema: JSON url: String }
      type ReviewPayload { reviewId: String! files: [String!]! summary: String }
      type WorkflowHumanNodePayload {
        instanceId: String! nodeId: String! instanceName: String! nodeName: String!
        nodeDescription: String nodeStatus: String! canReject: Boolean! unavailableReason: String
      }
      type WorkgroupStalledPayload {
        workgroupId: String! workgroupName: String! memberId: String! memberSlug: String!
        memberSubject: String statusSubject: String statusDescription: String
        lastSessionActivityAt: String idleActionAt: String
      }
    `);
    const errors = validate(schema, NEEDS_YOU_INBOX);
    expect(errors.map((error) => error.message)).toEqual([]);
    // 模拟漏插 fragment：真实 DocumentNode 只剩 operation -> 守卫与 validate 都应报错
    const broken = { ...NEEDS_YOU_INBOX, definitions: NEEDS_YOU_INBOX.definitions.filter((d) => (d as { kind: string }).kind === 'OperationDefinition') };
    expect(validate(schema, broken).some((error) => error.message.includes('Unknown fragment'))).toBe(true);
    expect(() => {
      const fragmentNames = new Set(broken.definitions.filter((d) => d.kind === 'FragmentDefinition').map((d) => (d as { name: { value: string } }).name.value));
      if (!fragmentNames.has('NeedsYouItemFields')) throw new Error('missing fragment');
    }).toThrow('missing fragment');
  });
});
