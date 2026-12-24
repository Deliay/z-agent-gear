# Changelog

## [Unreleased]

### 新增能力（2.33.0）

- 命名区分：工作目录与云容器（Issue #482，方案 PR #838，实现 PR #840 #841）：控制器上的目录 / Git 项目统一为 `WorkingDirectory` / `workingDirectoryId`（契约、数据模型、MCP 工具与前后台命名同步），租户工作区 `Workspace` 语义保持不变；云电脑 / 云主机对用户统一改称「云容器」，底层 `CloudContainer` 在后台与文档标注为「容器运行时实例」；会话当前路径展示改称「运行目录」。新增 canonical GraphQL 契约与旧别名兼容窗口、旧枚举归一及 Expand-Migrate 数据迁移 046/047（清理迁移 048 延后至兼容窗口结束），保持零行为变化与存量数据平滑过渡
- 同步更新产品方案、技术提案、实现计划、API 集成测试 Spec、领域模型（24 个文件）及 UI 规范 / 设计文档术语

### 变更（2.33.0）

- agent-gear 包版本提升至 `2.33.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.32.1`，本次包含新增能力且保留兼容窗口、无破坏性变更，按语义化版本递增 minor）

### 测试与验收（2.33.0）

- 新增后端工作目录 / 云容器命名兼容单测与迁移测试，以及独立 API 集成测试套件 API-WDC1~31（覆盖 canonical 契约、旧别名兼容、非空入参归一、MCP 兼容、权限与旧数据回退）
- 同步前端组件单测与 L2 浏览器测试断言，更新 E2E 术语与选择器回归

### 修复（2.32.1）

- 修复云电脑在线安装工作负载被看门狗误判超时（Issue #834，PR #835）：`cloudworkloadlogs` 增加内部 `batchId`，看门狗批次预算仅统计当前活跃批次，并兼容无 `batchId` 的历史日志回退
- 修复云工作容器内 `worker` 无 cgroup v2 写权限导致资源进程域能力降级（Issue #836，PR #837）：worker 入口在启动 `agent-gear` 前 best-effort 将 cgroup v2 根目录、根 `cgroup.procs`、当前 cgroup 目录及其 `cgroup.procs` 委托给 `worker`（1000:1000）

### 变更（2.32.1）

- agent-gear 包版本提升至 `2.32.1`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.32.0`，本次仅缺陷修复，按语义化版本递增 patch）

### 测试与验收（2.32.1）

- cloud-controller 工作负载看门狗新增 T-WD-R6 / T-WD-R7 回归用例，`servers/cloud-controller` 469 用例通过；worker 入口新增 T-EP37~T-EP39 回归用例并通过（PR #835 #837）

### 新增能力（2.32.0）

- 工作流资源管控（Issue #829，方案 PR #830，实现 PR #831 #832）：为顶层工作流 / 工作组引入工作流级子工作进程域与资源作用域（ResourceScope），沿途派生的会话、PTY、Gateway、容器与后台进程递归继承并整体释放；支持释放失败重试、能力降级提示、归档 / 删除前提示与未释放标识；新增 `contracts/resource-scope.graphql` 与 scope 协议契约、领域模型 E0 资源进程域，并补充 GraphQL 读模型、迁移 045 与 API 集成套件
- 代码编辑器内联批注体验升级（Issue #766，方案 PR #822，实现 PR #825 #827）：CodePreview 升级 Monaco 原生行内批注，行号槽触发与多行范围选择、ViewZone 原地展开、批注列表定位 / 行内查看编辑删除、快捷键与 IME 防护、批注模式切换不重建编辑器、主题即时跟随、多会话同名文件 model / viewState 隔离与 LRU 回收；后端零契约变更并新增内联批注消费面 API 回归套件
- Markdown / HTML 批注精度与通用批注体验优化（Issue #767，方案 PR #823，实现 PR #826 #828）：Markdown 局部文本精确选区映射与 CSS Custom Highlight 无侵入高亮（含围栏代码块），HTML 批注协议 v1 与内容版本化双向同步（切模式不重载）、回传内容净化与选择器 round-trip 校验；批注弹层视口避让与快捷提交、批注列表限高折叠 / 就地编辑 / 定位与失败提示；同步批注锚点领域模型并新增后端 API 回归套件

### 修复（2.32.0）

- 修复工作流资源管控 Review / QA 发现的边界问题（PR #831）：受控关闭抑制中断重试、`scope:adopted` 整体写入、释放时 `acp:stop` ack 顺序保证，以及资源范围重建 / 续跑对账相关夹具与运行时问题
- 修复代码编辑器内联批注与 Markdown / HTML 批注回归问题（PR #827 #828）：越界锚点与 not-found 重复回执、批注面板高度对齐、HTML 就绪探测、弹层焦点归还与选择集清空状态、定位失败提示与批注列表交互缺陷

### 变更（2.32.0）

- agent-gear 包版本提升至 `2.32.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.31.0`，本次包含新增能力，按语义化版本递增 minor）
- 新增 / 更新文档：工作流资源管控 PRD / 技术提案 / 实现方案 / API 测试 Spec 与领域模型（含新增 E0 资源进程域），代码编辑器内联批注与 Markdown / HTML 批注精度 PRD / 技术提案 / 实现方案 / API 测试 Spec

### 测试与验收（2.32.0）

- 工作流资源管控：API 集成测试 API-WFRS1~70（70/70 通过），agent-api 304 文件 / 3944 用例、controller-api 40 文件 / 531 用例通过；agent-web 资源范围 9 个单测文件 147 用例与 3 个 L2 浏览器用例通过
- 代码编辑器内联批注：API-MIA1~10（10/10 通过），agent-web 相关单测 26 文件 / 229 用例与全量 330 文件 / 2866 用例通过
- Markdown / HTML 批注精度：API-MHA1~11（11/11 通过），agent-web 预览域及相关单测 33 文件 / 312 用例与相关浏览器测试 6 文件 / 16 用例通过

### 新增能力（2.30.0）

- 统一通知底座（Notification Outbox）+ Web Push + Webhook：`todo.created` / `session.status` / `session.review.requested` 事件统一入站，Outbox 唯一 `eventId`、退避重试与死信、认领租约与 TTL；浏览器推送（VAPID、失效端点清理）与 Webhook（HMAC 原始字节验签、SSRF 双重校验、3xx 不跟随）双渠道；偏好支持事件开关、免打扰时区、在线抑制三态；新增 `contracts/notification.graphql` 与 `contracts/notification-webhook.md`（Issue #723，实现 PR #754 #755）
- 工作负载 Harness 化与租户可见性：Harness 注册表以 canonical `harnessKey` 管理，支持 public / hidden 与租户名单、内置 Harness 禁删保护；agent-api 能力列表 / 创建云电脑 / 工作负载目录与安装 / MCP / 会话与接力按同源可见性裁决；cloud-controller 新增内部 `harnessSpecs` 协议、`harness:specs` 收敛与运行期补装回执，并以 worker `2.30.0` 作为能力门禁；存量 `harnessTypes` 双写投影与回填，旧载荷保持兼容（Issue #786，方案 PR #788，实现 PR #793 #794）
- 工作流实例化提速与一键批量配置 Harness/模型：已配置工作流一步直达（紧凑只读摘要 + 本次快速覆盖 + 默认收起的高级微调），模板 / 空白保留两步并在第二步展示阻断原因；配置工作流 / 从仓库配置 / 实例化 / 离线接续四处统一批量应用 Harness + Mode + Model，支持「仅填充未配置 AI 节点」；接续契约 `NodeHarnessMappingInput` 新增可选 `modeId` / `modelId` 三态语义（Issue #769，方案 PR #777，实现 PR #778 #783）
- 工作流图形画布排版与节点卡片视觉重塑：修复节点重叠、PR 重复渲染、文字截断、暗色连线不可见与误拖弹回等 10 类现象，统一 DSL 布局与节点卡片视觉（Issue #770，方案 PR #776，实现 PR #779 #781）
- 工作流实例页与索引页日常操作体验优化：黑板条目默认折叠（产物 / 打回 / 原文回退键解析、来源节点与时间、单条复制）、实例资源统一收敛到顶栏抽屉、待审批胶囊定位、失败横幅一键重启；索引页四档互斥筛选与仅在线控制器可实例化（Issue #771，方案 PR #775，实现 PR #780 #782）
- 工作流画布加载性能与实例列表查询优化：已完成 AI 节点首屏不再建立实时连接，节点 Token 改为实例详情只读批量聚合；`workflowInstances` 引入 `(createdAt, _id)` 稳定游标分页（`first` 1~100，非法游标逐字 `invalid cursor`）、列表重型字段排除投影与请求级 5 类 DataLoader，消除 4×N+1 查询；新增迁移 040（acp 消息用量索引）与 041（实例分页索引）（Issue #774，方案 PR #785，实现 PR #791 #792）

### 修复（2.30.0）

- 修复复杂 DAG 工作流永久挂起与崩溃（Issue #772）：返工状态机的扇入 / 扇出 3 处死锁与提前恢复；打回上游命中 FLAG 节点导致永久卡死；REWORK 节点会话异常结束被静默丢弃；产物标题或节点名包含 `.` 导致 Mongoose `Map` 崩溃（实现 PR #784）
- 工作流耐用性加固（Issue #773）：中断重试调度器 / 等待器、引擎落库原子性与孤儿会话、人工流转门禁与并发互斥、Worktree 分支碰撞与清理、节点编辑 / 配置 / MCP 工具校验及软删隔离（实现 PR #787）

### 变更（2.30.0）

- **破坏性变更（单仓内契约）**：GraphQL `Query.workflowInstances` 返回形态由 `[WorkflowInstance!]!` 改为 `WorkflowInstanceConnection`（`items` / `nextCursor` / `hasNextPage`）并新增 `first` / `after` 参数。仓库内消费方（agent-web 实例列表、`tests/api` 相关断言）已同版本同步更新，无外部公开客户端依赖该字段
- agent-gear 包版本提升至 `2.30.0`（与 worker / `harness:specs` 能力门禁 `MIN_HARNESS_SPECS_WORKER_VERSION` 对齐，禁止降级）

### 测试与验收（2.30.0）

- 新增 / 扩充 API 集成套件：通知（API-NT1~28）、工作流图形画布（API-GC1~GC7）、实例列表分页与 Token 批量加载、接续契约三态（API-WFC7~13）、实例页黑板投影（API-WFUX1~8）、工作负载 Harness 注册表与租户可见性、内部 harness specs 下发与版本门禁

### 新增能力（2.29.0）

- 会话消息队列（Prompt Queue）与运行中纠偏（Steering）：会话运行期间可连续入队多条提示词、可视化管理待发队列（查看 / 编辑 / 删除），并支持安全中断当前生成后优先发送纠偏内容，轮次结束后按先进先出自动发送（Issue #720，方案 PR #729，实现 PR #730 #731）
- 轮次级 Git Checkpoint 与一键回滚（Revert to Message）：Git / Worktree 会话每轮消息执行前自动记录零污染代码快照，消息操作栏支持「回滚到此轮次」，提供「仅回滚代码」与「回滚代码与对话」两种模式，回滚失败自动恢复并支持撤销（Issue #721，方案 PR #732，实现 PR #733 #734）
- 会话内嵌交互式 PTY 终端（Web Terminal）：会话分屏区新增可折叠的交互式终端 Tab，按需在当前会话工作目录拉起真实 Shell，与既有只读终端流并存（Issue #725，方案 PR #739，实现 PR #741 #742）
- 会话内 Git 变更总览与一键交付闭环（Diff + Commit + Push + PR）：按「未提交变更 / 对比基准分支 / 单轮变更」三种维度审阅全量变更，界面内完成暂存、提交（支持 AI 生成提交说明）、推送与创建 / 查看 PR（Issue #722，方案 PR #735，实现 PR #743 #744）
- 控制器守护进程管理与 SSH 远程一键引导：Linux / macOS / Windows 一条命令完成安装、绑定、开机自启与保活，支持跨平台 SSH 远程部署，Web 端提供一键复制安装命令与实时上线检测，接入 Key 不入命令行与日志且安装幂等（Issue #727，方案 PR #736，实现 PR #745 #746）
- 平台控制面 MCP 开放（PAT 认证）与会话语音输入：通过个人访问令牌（可限定工作区 / 权限范围 / 有效期、可撤销）向外部 MCP 客户端开放会话、工作流与工作组调度能力；会话输入框支持中英文语音转文字（Issue #728，方案 PR #740，实现 PR #747 #750）
- 跨 Harness 会话接力（Portable Handoff）：自动装配对话历史、执行计划与代码变更的交接包，在同一工作区把任务交接给其他 Agent 继续执行，记录接力血缘并支持一键回跳源会话（Issue #726，方案 PR #737，实现 PR #748 #749）

### 新能力（ACP 能力演进 Phase 2）

- 原生 Subagent 子会话树（#681）：以协议原生子会话能力取代启发式识别，会话内呈现子会话锚点卡片、
  可钻取的子会话消息流与多层嵌套树导航，刷新/重连可完整还原，旧协议会话零回归降级
- Agent 自托管只读终端流（#682）：会话内实时呈现 Agent 自托管终端的命令与增量输出
  （ANSI 实时渲染、自动滚动、大输出保护、刷新还原），并支持对运行中终端的交互式中止
- 会话体验增强 Phase 2（#683）：多计划管理、上下文压缩可视、系统通知、会话分叉（Fork）、
  标题双向同步、系统提示词注入与速度档位配置分类，按 Agent 能力声明门控呈现
- providers/* 对接平台模型网关（#685）：标准协议 Agent 自动接入统一模型网关
  （模型发现/切换/动态更新/会话级安全凭证/接入方式可观测/灰度降级），
  agent-web 展示模型接入方式三态并提示回退

### 变更

- 开源许可证由自定义 ZPRPL 切换为 GNU AGPL-3.0（SPDX：`AGPL-3.0-only`）：允许商业使用、修改与分发，但分发或通过网络向第三方提供服务时须以 AGPL-3.0 公开完整的对应源代码；同步统一各 `package.json` 的 `license` 字段，并移除子包原先的 ISC 声明

### 修复

- 修复 MCP 提示词对 Agent 不可见（Issue #580）：平台片段此前仅通过 MCP `prompts` 提供，而 prompts
  的消费方是客户端斜杠命令，模型无法读取；`agent-workflow-admin-tools` 与 `agent-knowledge-base-tools`
  改为仅通过 MCP `resources` 投递（`resources/list` + `resources/read`，URI 形如
  `zag://<server>/prompt/<name>`，`text/markdown`），模型可经 `list_mcp_resources` / `read_mcp_resource`
  按需读取。**破坏性变更**：移除 `capabilities.prompts` 与 `prompts/list`、`prompts/get`（依赖外部客户端
  调用 prompts 将返回 `METHOD_NOT_FOUND`；仓库内无已知外部消费者），不新增片段工具兜底
- 修复「与 bot 共同提交」始终不生效（Issue #567）：GitHub App bot 身份解析对公开端点
  `GET /users/{slug}[bot]` 误用 App JWT 认证，GitHub 返回 401 导致 bot 身份恒为 null、
  共同作者被静默降级；改为匿名公开读取，Worktree 提交恢复 `Co-authored-by` 署名
- 修复云电脑运行期补装 harness 后仍无法创建该类型会话（Issue #498）：会话 A-11 门改按
  「创建时选定 ∪ 运行期成功安装」判定（`cloudhosts.harnessTypes` 快照 ∪ `cloudcontainers.harnessTypes`
  读模型），并在 harness 安装成功后同步失效 controller-api 的 ACP 能力进程内缓存，新装 harness 立即出现在
  会话/工作流选项并可创建会话
- 修复云电脑运行后无法再安装工作负载（Issue #446）：harness secret 改为随容器创建持久化到
  `cloudcontainersecrets`、cloud-controller 启动时加载、终态删除；运行期安装仅对 harness 负载强制要求
  harness env，standard 负载（如 MongoDB）在 secret 缺失时仍可正常安装
- 修复新建会话/工作流拉起会话时设置的「模式与模型」偶现失效：agent-controller 应用初始 mode/model 后
  经 ACP 协议回读确认（config-option 响应快照比对），失败重试一次；`session/new` 未携带 configOptions 时
  挂起等待 `config_option_update` 补应用（上限 `INITIAL_CONFIG_PENDING_TIMEOUT_MS`，默认 10s），不再静默回退默认值
- 新增 `acp:initial-config:result` 事件（Controller → Server）：确认收敛后恰好上报一次，
  controller-api 校验落库 `initialConfigError` 并经 `session:status` 透传至前端，失败时前端 toast 提示实际生效值
- 修复 initialized payload 先于应用构造导致落库默认值的问题（payload 现携带确认后的生效值）
- 修复会话 SSE 初始 `status` 事件首块缺失：`history/status` 连续写出；标题事件晚订阅不再丢失，`status`
  快照补最新标题；注册后立即挂 cleanup，快照异常不再泄漏连接/heartbeat
- 修复 admin-api 未注入 Redis 连接导致第三方登录票据异常，并修正 dev 环境 `ADMIN_FRONTEND_URL`
  指向实际 admin-web endpoint

### 测试与验收

- 补齐 ACP Phase 2（#681/#682/#683/#685）API 集成测试与前端组件测试、contract 契约同步
- 记录阶段 1/2/3 API 与 E2E 验收基线与失败修复清单，适配新 IA 导航与真实网络重试

### 新增能力（2.31.0）

- 工作组 Worktree 精细化控制（工作组优化 1/5）：Worktree 三态（每成员独立 / 组共享单 Worktree / 不建 Worktree）与成员级覆盖，新增组共享只读投影与成员 `worktreeScope` 生效范围；兼容旧 `initNewWorktree` 入参（true = 每成员独立、false = 不建 Worktree），既有非空契约与读模型入口保持不变（Issue #760，实现 PR #795 #796 #789）
- 工作组成员运行态可见性与非预期空闲催促闭环（工作组优化 2/5）：成员运行态（工作中 / 空闲 / 停滞）按需装配与前端本地计时，非预期空闲判定、一键催促与重置入口，补齐告警口径与可观测性（Issue #761，方案 PR #790，实现 PR #798 #799）
- 工作组成员运行期更换模型（工作组优化 3/5）：支持「停止 → 等待空闲 → 切换 → 续跑」，换模型权威清单 details 与成员交互边界收敛（Issue #762，方案 PR #805，实现 PR #806 #808）
- 工作组稳定性与耐用性加固（工作组优化 4/5）：消息分级投递、成员状态互斥、Worktree 终态清理与汇总读模型，覆盖消息调度与并发边界（Issue #763，方案 PR #804，实现 PR #807 #809）
- 工作组前端交互与兜底管理优化（工作组优化 5/5）：工作组只读投影、成员兜底管理、全部已读口径与建组补偿交互（Issue #765，方案 PR #803，实现 PR #810 #815）
- 会话评审能力增强：评审草稿持久化、受控批注与终态回看（#757，方案 PR #813，实现 PR #819 #820）；评审触发触达、评审背景透传与移动端闭环（#759，方案 PR #811，实现 PR #814 #817）；评审生命周期健壮性加固、协议安全与取消原因中文化（#764，方案 PR #812，实现 PR #816 #818）
- 工作流方案审核改为 AI 评审并新增人类最终确认节点（PR #802）

### 修复（2.31.0）

- 修复 worker 运行期 PATH 未包含 `~/.local/bin` 导致自定义 Harness 无法被探测（Issue #800，PR #801）
- 修复评审切换串态、打开后引导条隐藏、提交失败终态刷新、移动端触控热区与引导条可访问名称等交互问题（#759）
- 修复会话 SSE 首屏快照与 Redis 订阅之间的「事件丢失窗口」：先建立订阅并缓冲，快照（history → status → subagents）写出后按到达顺序回放，避免首屏后首个增量消息（子会话消息、计划、终端、队列等）偶发丢失

### 变更（2.31.0）

- agent-gear 包版本提升至 `2.31.0`（版本事实源 `packages/agent-controller/package.json`）
- 同步 `release` 分支的 2.30.0 发版条目与上线单至集成分支，保证 integration → release 差异仅包含本次增量

### 测试与验收（2.31.0）

- 新增 / 扩充 API 集成套件：工作组优化（Worktree 三态 API-WGWTM1~29、成员运行态与催促、成员换模型、稳定性加固 WGSTB、前端兜底 UX）、会话评审（草稿持久化、触发体验、评审生命周期加固）、通知设置回归与工作组前端 L2 浏览器测试

## [1.1.4] - 2026-07-10

### ACP Server 扩展

- 新增 Claude Code、Gemini CLI、Codex 三种 ACP Server 支持
- 历史会话导入支持按 ACP Server 类型筛选
- 前端创建 Session 时可选 Server 类型

### GitHub 帐号绑定

- 支持通过 GitHub App 绑定 GitHub 帐号，管理授权仓库
- 支持绑定多个 GitHub 帐号，可单独解绑
- 解绑时自动从 GitHub 卸载 App
- 绑定后可一键跳转 GitHub 配置页管理仓库权限

### 统一网关

- 修复网关代理超时问题，提升稳定性
- 改进网关认证，支持浏览器 Cookie 方式访问
- 网关列表 UI 优化，复制链接改为图标按钮

### 文档整理

- 产品文档与技术文档分类归档
- AGENTS.md 补充开发经验总结
