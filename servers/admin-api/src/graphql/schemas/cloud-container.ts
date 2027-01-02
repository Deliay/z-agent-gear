// 与 contracts/admin-cloud-container.graphql 逐字段一致。
// 鉴权：所有 Query/Mutation 需 admin JWT；未认证 UNAUTHENTICATED（由 resolver 守卫抛出）。
export const cloudContainerTypeDefs = `#graphql
  type CloudContainer {
    id: ID!
    name: String!
    status: CloudContainerStatus!
    purpose: CloudContainerPurpose!
    refId: String
    createdAt: String!
    connectedAt: String
    exitedAt: String
    exitReason: String
    # 容器启动时挂载的工作负载，按选择顺序返回；已删除的工作负载会被省略（不返回空占位）
    workloads: [CloudWorkload!]!
    # 初始化中（INITIALIZING）当前正在执行的工作负载脚本名称；非初始化中为 null
    currentWorkloadName: String
    # 计费账户 ID（创建时指定；缺省为当前管理员账户）；未指定/存量容器为 null（不计费）
    billingAccountId: ID
    # 就绪计费起点（首次进入 ONLINE 的时刻）；null=未就绪/不计费
    billingStartedAt: String
    # 容器内已安装的工作负载（只增不删）；历史容器为 null/空数组
    installedWorkloads: [CloudContainerInstalledWorkload!]
    # 容器基础镜像标识（如 ubuntu-container / nixos-container）；历史容器为 null
    containerKey: String
    # 容器实际使用的 OCI 镜像地址
    image: String
  }

  type CloudContainerInstalledWorkload {
    workloadId: ID!
    name: String!
    installedAt: String!
    source: String!
  }

  type CloudContainerControlPlane {
    online: Boolean!
    message: String
  }

  enum CloudContainerStatus {
    CREATING
    CONNECTING
    INITIALIZING
    ONLINE
    EXITED
    DESTROYING
    FAILED
  }

  enum CloudContainerPurpose {
    IDLE
    HARNESS
    ADMIN_TASK
    WORKFLOW
    SESSION
  }

  extend type Query {
    adminCloudContainers: [CloudContainer!]!
    adminCloudContainerControlPlane: CloudContainerControlPlane!
  }

  extend type Mutation {
    # 启动一个工作容器；本期 purpose 仅支持 IDLE。
    # workloadIds 与 workloads 二选一，同时非空返回错误
    # "workloadIds and workloads cannot both be provided"：
    # - containerKey 缺省/空白按 ubuntu-container 解析当前 containerImage 并落库 containerKey；显式 key 不可用报
    #   "container image is not available: <key>"；缺省缺失/无镜像回落 WORKER_IMAGE 并记录结构化 warn。
    # - workloads 与 workloadIds 均校验所选负载（含传递依赖）与目标镜像兼容：
    #   不兼容 → "workload is incompatible with selected container: <name>"，
    #   多容器冲突 → "workload cannot depend on multiple containers"，缺失 → "workload not found"。
    # - container 节点不进入执行计划、不占 10 条配额；仅可执行条目计入 expanded workloads exceed 10。
    # - workloadIds（兼容旧调用）：原始输入校验非法统一报
    #   "INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）"；
    #   去重保序、等价于所有工作负载使用默认参数，控制面兜底展开跳过 container；
    # - workloads（新调用）：每项携带 params（缺省字段使用默认值）与可选的 required
    #   （本次启动是否将该项标记为「必须」）；服务端展开隐式依赖、
    #   去重、按拓扑序排序并归一参数后下发（展开后 >10 → "expanded workloads exceed 10"，
    #   重复 → "duplicate workload selection"，依赖不存在 → "dependency workload not found"）。
    #   required 缺省 false，仅 === true 生效且仅作用于初始化阶段；隐式依赖永远 false；
    #   必须项初始化失败/超时会中断剩余初始化并强制注销容器（见 cloud-controller-websocket.md §2.9）。
    adminStartCloudContainer(
      purpose: CloudContainerPurpose!
      workloadIds: [ID!]
      workloads: [CloudWorkloadSelectionInput!]
      billingAccountId: ID
      containerKey: String
    ): CloudContainer!
    adminDestroyCloudContainer(id: ID!): Boolean!
  }
`;
