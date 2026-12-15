// 对齐 contracts/resource-scope.graphql
export const resourceScopeTypeDefs = `#graphql
  enum ResourceScopeStatus {
    NONE
    PROVISIONING
    ACTIVE
    DEGRADED
    RELEASING
    RELEASED
    RELEASE_FAILED
  }

  enum ResourceScopeIsolationMode {
    SUB_WORKER
    SHARED
  }

  enum ResourceScopeRelation {
    OWNED
    INHERITED
  }

  enum ResourceScopeRootKind {
    WORKFLOW
    WORKGROUP
  }

  enum ResourceScopeStaleBindingStatus {
    RELEASE_FAILED
    RELEASED
  }

  type ResourceScopeStaleBinding {
    controllerId: ID!
    controllerName: String
    status: ResourceScopeStaleBindingStatus!
    error: String
    recordedAt: String!
  }

  type ResourceScopeChild {
    kind: ResourceScopeRootKind!
    id: ID!
    name: String!
  }

  type ResourceScopeRuntime {
    cgroupV2: Boolean!
    dockerProxy: Boolean!
  }

  type ResourceScope {
    id: ID!
    rootKind: ResourceScopeRootKind!
    rootId: ID!
    rootName: String!
    controllerId: ID!
    isolationMode: ResourceScopeIsolationMode!
    status: ResourceScopeStatus!
    degradeReason: String
    releaseError: String
    activeSessionCount: Int!
    children: [ResourceScopeChild!]!
    gateways: [Gateway!]!
    staleBindings: [ResourceScopeStaleBinding!]!
    canRelease: Boolean!
    canRetryRelease: Boolean!
    resourceUnreleased: Boolean!
    runtime: ResourceScopeRuntime
    releasedAt: String
    createdAt: String!
    updatedAt: String!
  }

  type ControllerResourceScopeCapabilities {
    supported: Boolean!
    cgroupV2: Boolean!
    dockerProxy: Boolean!
    platform: String
  }

  extend type Mutation {
    releaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!): ResourceScope!
    retryReleaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!): ResourceScope!
  }
`;
