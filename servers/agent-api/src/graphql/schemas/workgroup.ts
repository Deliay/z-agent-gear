// 严格对齐 contracts/workgroup.graphql（见 schemas/workgroup.test.ts 逐字段比对）
// 手写 schema 双写：漏改此处即运行时 `Cannot query field`。
export const workgroupTypeDefs = `#graphql
  enum WorkgroupStatus {
    ACTIVE
    ARCHIVED
  }

  enum WorkgroupMemberKind {
    ORCHESTRATOR
    MEMBER
  }

  enum WorkgroupMemberState {
    CREATING
    ACTIVE
    DESTROYED
    FAILED
  }

  type Workgroup {
    id: ID!
    name: String!
    status: WorkgroupStatus!
    controllerId: ID!
    workspaceId: ID!
    createdAt: String!
    members: [WorkgroupMember!]!
    messages: [WorkgroupMessage!]!
  }

  type WorkgroupMember {
    id: ID!
    slug: String!
    kind: WorkgroupMemberKind!
    subject: String!
    statusSubject: String
    statusDescription: String
    state: WorkgroupMemberState!
    sessionId: ID
    createdAt: String!
    destroyedAt: String
  }

  type WorkgroupMessage {
    id: ID!
    slug: String!
    subject: String!
    description: String!
    sender: String!
    receivers: [String!]!
    createdAt: String!
  }

  type WorkgroupMessageBody {
    id: ID!
    body: String!
  }

  extend type Query {
    workgroups: [Workgroup!]!
    workgroup(id: ID!): Workgroup
    workgroupMessageBody(id: ID!): WorkgroupMessageBody
  }

  extend type Mutation {
    archiveWorkgroup(id: ID!): Workgroup!
    deleteWorkgroup(id: ID!): Boolean!
  }
`;
