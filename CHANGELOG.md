# Changelog

## [Unreleased]

### 新增能力（2.38.0）

- 站内浏览 GitHub Issue 直接创建工作流（Issue #948，方案 PR #981，实现 PR #982 #984）：GitHub Issue 详情页新增「创建工作流」入口，复用既有实例化流程（已配置工作流 / 模板 / 空白、控制器、工作目录、Harness 与执行模式），默认以 Issue 标题作为实例名称；创建后将结构化 Issue 上下文预填到首个人类节点输入框（`WorkflowNode.prefilledInput`，仅待处理状态返回，完成后清理）；新增 GraphQL `Mutation.createWorkflowFromIssue` 与 `CreateWorkflowFromIssueInput`（契约追加式变更，既有接口无破坏性变更），新增 API 集成套件 API-CWF1~11
- 站内浏览 GitHub Issue 标签筛选支持浏览仓库已有标签（Issue #949，方案与实现 PR #985 #986 #987 #988）：新增 GraphQL `repoLabels` 只读查询与 `RepoLabelList`（App 授权优先、未授权时经控制器只读 `gh` 回退，标签缓存 60s、去重升序、最多 500 项，鉴权/错误码口径与既有 tracker 一致）；前端新增标签选择器支持浏览、搜索、颜色/描述展示、自定义标签输入与键盘导航，Popover 关闭回焦收敛为显式 opt-in 能力；新增 API 集成套件 API-LBL1~10
- 会话标题栏与工作流顶部栏按容器可用宽度响应式适配（Issue #945，方案 PR #977，实现 PR #990 #991，后端零改动 QA PR #983）：按容器实际宽度分为 wide / compact / narrow 三档，核心操作优先、次要操作与元信息收入分组「更多操作」菜单；修复 1680px 满环境胶囊溢出与 Emoji/宽字形关注摘要溢出，工作流顶部栏与会话抽屉同口径适配；仅前端呈现层变更，无后端、契约、数据库或权限变更

### 修复（2.38.0）

- 修复站内浏览 GitHub Issue/PR 详情无法滚动（Issue #950，方案 PR #989，实现 PR #993，后端零改动 PR #992）：恢复页面高度约束链与分栏网格有限行高，Issue/PR 详情与列表在视口内独立滚动；条目/仓库/页签切换时复位详情滚动位置，移动端保留列表位置并支持返回吸附栏；加载、空态与错误态在矮窗口可滚动查看；仅 `apps/agent-web` 前端修复，无后端/契约/数据库变更
- 修复 GitHub Issue 标签联动触发工作流实例名称冗余前缀（Issue #947，方案 PR #978，实现 PR #979，前端零改动 PR #980）：实例名称直接使用 Issue 标题（trim 后超过 64 字符截断，空白标题兜底 `repoFullName#issueNumber`），不再拼接仓库名与 Issue 序号前缀；新增 API 集成套件 API-ITN1~8，前端确认零改动

### 变更（2.38.0）

- agent-gear 包版本提升至 `2.38.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.37.0`，本次包含新增能力且无破坏性变更，按语义化版本递增 minor）；保留既有发版条目与 CHANGELOG 历史
- 开发工作流模板 `.zag/workflow/templates/zag-dev-workflow.json` 支持实现节点按需跳过并由 Review 复核（PR #994）：需求不涉及对应开发任务时实现节点直接跳过并写明依据，前后端 Review 必须复核跳过是否成立，QA/交付节点同步跳过并记录产物，整体 Review 再次复核跳过决策
- 契约追加/语义澄清：`contracts/workflow.graphql`（新增 `createWorkflowFromIssue` / `CreateWorkflowFromIssueInput` / `WorkflowNode.prefilledInput`）、`contracts/github.graphql`（新增 `repoLabels` / `RepoLabelList`）、`contracts/agent-session-websocket.md` 与 `contracts/fixtures/github-tracker-protocol.json`（标签白名单载荷等），均为追加式兼容变更

### 文档（2.38.0）

- 新增产品方案：`docs/product/draft/20270101-github-issue-create-workflow.md`、`docs/product/draft/20270101-github-issue-detail-scroll.md`、`docs/product/draft/20270101-github-issue-label-filter.md`、`docs/product/draft/20270101-github-issue-workflow-title.md`、`docs/product/draft/20270101-session-header-container-responsive.md`
- 新增技术提案：`docs/engineering/proposals/20270101-feat-github-issue-create-workflow.md`、`docs/engineering/proposals/20270101-feat-github-issue-label-filter.md`、`docs/engineering/proposals/20270101-feat-github-issue-workflow-title.md`、`docs/engineering/proposals/20270101-feat-session-header-container-responsive.md`、`docs/engineering/proposals/20270101-fix-github-issue-detail-scroll.md`
- 新增实现计划与 API Spec：`docs/engineering/plan/20270101-feat-github-issue-create-workflow.md`、`docs/engineering/plan/20270101-feat-github-issue-create-workflow-api-spec.md`、`docs/engineering/plan/20270101-feat-github-issue-label-filter.md`、`docs/engineering/plan/20270101-feat-github-issue-label-filter-api-spec.md`、`docs/engineering/plan/20270101-feat-github-issue-workflow-title.md`、`docs/engineering/plan/20270101-feat-github-issue-workflow-title-api-spec.md`、`docs/engineering/plan/20270101-feat-session-header-container-responsive.md`、`docs/engineering/plan/20270101-feat-session-header-container-responsive-api-spec.md`、`docs/engineering/plan/20270101-fix-github-issue-detail-scroll.md`、`docs/engineering/plan/20270101-fix-github-issue-detail-scroll-api-spec.md`
- 同步领域模型：`docs/knowledges/domain/60-工作流/*`、`docs/knowledges/domain/A0-GitHub集成/*`、`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`

### 测试与验收（2.38.0）

- 新增/更新 API 集成套件：Issue 触发实例命名 API-ITN1~8、站内 Issue 创建工作流 API-CWF1~11、仓库标签 API-LBL1~10；Issue #945 / #950 后端零改动静态与回归守卫通过
- 各实现 PR 分项验证：agent-api 单测与接口测试、agent-web 单测 / 构建 / lint / 定向 browser 测试按 PR 说明通过（PR #979 #982 #983 #984 #986 #987 #988 #990 #991 #993）
- 本次为快速发版流程，集成测试未在发版前运行，上线前验证项见后续上线单

### 新增能力（2.37.0）

- 托管 Bot 模型列表与默认模型选型对齐模型网关可调用口径（Issue #942，PR #943 #967 #969）：新增 Bot 专用候选查询 `botModelCandidates`，统一 Bot 默认模型候选、自动选型与保存校验口径（模型启用 + 供应商启用 + 全局定价完整 + 当前工作区可见，同名解析 global 优先且不回退）；模型网关 `cloud_host` / `session` 凭证用户模型补齐租户/工作区作用域（fail-closed），消除跨工作区同名模型可见与命中风险；托管 Bot 对话失败透传可读错误分类 `MODEL_NOT_FOUND` / `MODEL_NOT_PRICED` / `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE`，前端展示可读中文原因；无新增集合/字段/索引/迁移/环境变量/缓存

### 修复（2.37.0）

- 工作流节点打回/返工自动压缩上下文后提示词可靠续跑（Issue #946，PR #953 #966 #968）：控制器 ACP bridge 改为单消费 FIFO 串行派发 + 单派发所有权令牌，消除并发 `adapter.prompt()` 竞态；ACP v2 无状态跃迁短宽限窗口后释放所有权继续下发；工作流压缩上下文改为事件驱动两阶段下发（压缩轮次 `idling` 后至多一次后续提示词，含短兜底重检）；压缩后增加一次性短周期活性观察（默认 20s），超时无活动且节点仍活跃时复用既有中断自动重试恢复；不新增/变更 GraphQL 与 WS 契约结构，前端零改动

### 变更（2.37.0）

- agent-gear 包版本提升至 `2.37.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.36.0`，本次包含新增能力且无破坏性变更，按语义化版本递增 minor）；保留 `release` 分支既有 2.36.0 及更早发版条目与 CHANGELOG 历史

### 文档（2.37.0）

- 新增产品方案：`docs/product/draft/20261229-hosted-bot-model-availability.md`、`docs/product/draft/20261229-workflow-compact-prompt-reliability.md`
- 新增技术提案：`docs/engineering/proposals/20261229-feat-hosted-bot-model-availability.md`、`docs/engineering/proposals/20261229-feat-workflow-compact-prompt-reliability.md`
- 新增实现计划与 API Spec：`docs/engineering/plan/20261229-feat-hosted-bot-model-availability.md`、`docs/engineering/plan/20261229-feat-hosted-bot-model-availability-api-spec.md`、`docs/engineering/plan/20261229-feat-workflow-compact-prompt-reliability.md`、`docs/engineering/plan/20261229-feat-workflow-compact-prompt-reliability-api-spec.md`
- 同步领域模型：`docs/knowledges/domain/70-模型网关/00-上下文概览.md`、`docs/knowledges/domain/70-模型网关/01-聚合与实体.md`、`docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`、`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`
- 更新契约说明：`contracts/agent-session-websocket.md`、`contracts/observability.md`

### 测试与验收（2.37.0）

- PR #967 后端验证：agent-api 单测 464 files / 5105 tests 通过，admin-api 单测 115 passed / 1 skipped files；`tests/api`（Aspire 全栈）API-BOTM1~12、API-GW1~6、workspace-project-bot（含 API-BOT3b）、billing-gateway + billing-session-key 均通过
- PR #969 前端验证：agent-web / admin-web 单测、lint、build 通过；PR #968 确认前端零改动（两应用 graphql:check、build、lint 与单测通过；browser 用例受容器缺少系统运行库限制未执行）
- 本次为快速发版流程，集成测试未在发版前运行，上线前验证项见后续上线单

### 新增能力（2.36.0）

- 云容器基础镜像选择与 NixOS 镜像支持（PR #955）：新增「容器镜像」工作负载类别与 `ubuntu-container` / `nixos-container` 预制镜像；幂等迁移 028 为存量标准工作负载补充 Ubuntu 镜像依赖并播种 7 条 NixOS 对等预制工作负载；新建云容器支持选择基础镜像并按镜像联动过滤工作负载/Harness，创建、运行期安装、GitHub 项目设置与休眠唤醒均按镜像快照校验和路由，存量未指定镜像的入口默认保持 Ubuntu 语义；新增独立 NixOS Worker 基础镜像（预装 Docker、Node.js 24 与 pnpm，含 `nix-ld` 兼容层）及独立构建流水线；契约与内部接口变更均为追加式兼容（`CloudWorkloadKind` 新增 `CONTAINER`，新增可选字段/参数与内部 `image`/`containerKey` 可选入参）

### 变更（2.36.0）

- README 双语文档重写与品牌图标更新（PR #954）：重写英文 `README.md` 并新增中文 `README.zh-CN.md`（架构图、仓库结构、技术栈、Aspire / Docker Compose / 手动启动与 `agent-gear` CLI / SSH 引导说明）；替换前后台 favicon、PWA 与 iOS 图标及品牌 Logo 引用
- 忽略 `.commandcode/` 生成目录（PR #944）
- agent-gear 包版本提升至 `2.36.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.35.0`，本次包含新增能力且无破坏性变更，按语义化版本递增 minor）；保留 `release` 分支既有 2.35.0 及更早发版条目与 CHANGELOG 历史

### 文档（2.36.0）

- 新增产品方案：`docs/product/draft/20261230-worker-image-selection.md`
- 新增技术提案：`docs/engineering/proposals/20261230-feat-worker-image-selection.md`
- 新增实现计划：`docs/engineering/plan/20261230-feat-worker-image-selection.md`
- 新增镜像构建说明：`deploy/images/worker-nixos/BUILD.md`
- 同步领域模型：`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`

### 测试与验收（2.36.0）

- PR #955 单测与静态校验：worker-nixos `entrypoint.test.sh` 22/22，admin-api 新增单测与 `no-console` 守卫 8/8，cloud-controller 新增单测与 `k8s-job-manager.test.ts` 26/26，agent-api 新增单测与 `cloud-host-workload-plan.test.ts` 28/28，admin-web `tsc --noEmit` 与 `WorkloadFormDialog.test.tsx` 6/6
- 本次为快速发版流程，集成测试未在发版前运行，上线前验证项见后续上线单

### 新增能力（2.35.0）

- 常驻 Bot（工作区 Bot + 项目 Bot）与分层长期记忆（Issue #889，方案 PR #900，实现 PR #904 #906）：新增租户/工作区/项目 Bot 管理、托管工具循环运行时与平台模型网关联动计费、分层记忆版本/事件/回滚/提炼预览/自动沉淀及项目 Bot 仓库文件与只读知识库装配；Bot 会话按 `userId` 全链路隔离；新增 `contracts/bot.graphql` 与 Bot/记忆相关集合及迁移索引
- 定时自动化（Cron）与通用 Webhook 入站触发器（Issue #890，方案 PR #903，实现 PR #909 #911）：支持标准 5 段 Cron + IANA 时区（最小周期 5 分钟、未来 5 次预览）、通用 Webhook HMAC-SHA256/Bearer 验签与一次性密钥轮换、限流/幂等/冷却、安全模板与 GitLab/Linear/Jira/监控告警预设、工作流/会话/工作组/Bot 四类触发目标、手动试跑与执行历史；通知偏好扩展 `AUTOMATION_FAILED` 并兼容历史 9 类配置；新增 `contracts/automation.graphql` 与 `contracts/automation-webhook.md`
- 应用内 GitHub Issue/PR 面板与 CI/Review 反馈回传（Issue #892，方案与实现 PR #901 #905 #908）：工作台内浏览已授权仓库的 Issue/PR 列表、详情、评论、Review Threads 与 Check Runs；支持从 Issue 一键创建带结构化上下文的独立 Worktree 会话，将失败 Check 摘要/日志尾部与未解决 Review 行级评论一键回传至当前/关联会话（入队或纠偏）；App 未授权仓库按需回退控制器只读 `gh`，新增追踪器契约与短 TTL 缓存
- 会话内实时应用预览与可视化元素拾取（Design Mode Lite，Issue #891，方案与实现 PR #902 #910 #912）：会话内新增应用预览分屏页签，支持活跃网关切换与多视口预览；注入桥接脚本实现零重载悬停高亮与元素拾取、局部截图与结构化一键插入输入框；Dev Server 静态资源并发代理与 WebSocket/HMR 透传并对旧版 `agent-gear` 向后兼容；预览访问具备令牌鉴权、缓存隔离与同源安全头
- 工作台多窗格自由分屏、全局快速跳转与 Needs You 聚合收件箱（Issue #894，方案 PR #913，实现与测试 PR #916 #917）：会话级支持对话 + 最多 2 个预览窗格的拖拽/键盘分屏、布局记忆与内容保活；全局 `Cmd/Ctrl+K` 跨上下文只读检索与快捷动作；新增 `/needs-you` 五类待处理聚合收件箱（权限/问询/Review/工作流人类节点/工作群组停滞），卡片动作复用既有 mutation 与 CAS 收敛，并扩展通知 `needsYouKey` 与 Web Push 深链；新增 `contracts/home.graphql` 增量字段与迁移 053 索引
- 原生 TUI 双轨接入（Issue #893，方案 PR #914，实现 PR #937 #938）：轨道 A 支持空闲 ACP 会话临时切入原生 TUI、Chat 输入锁定与无损恢复留痕；轨道 B 支持管理员零代码配置通用终端 CLI Harness（`ACP` / `PTY_CLI` 形态与受控命令模板）、全屏终端托管、快捷提示词与本地 Hook 状态上报；新增会话接管/终端 CLI 契约、控制器细粒度终端能力、`cli_attention_request` 待办与 `CLI_ATTENTION_REQUEST` 通知类别；旧控制器与旧会话优雅降级兼容
- Bot 绑定 IM 双向交互闭环（Issue #895，方案 PR #915，实现 PR #918 #919 #920）：支持租户级 Slack / 飞书 / QQ 官方机器人 / 个人微信 iLink / 企业微信接入与显式账号绑定；Bot ↔ IM 频道/群组/私聊路由绑定、公开频道强制脱敏与个人会话隔离；复用通知 Outbox 的 IM 渠道适配器、Action Token 与一次性短码实现卡片交互、工作流 HUMAN 节点审批/打回与结构化文本降级；新增 `contracts/im-integration.graphql`、`contracts/im-webhook.md` 与 IM E2E 用例
- 新增/更新产品方案、技术提案、实现计划、API 测试 Spec、领域模型与 UI 规范：常驻 Bot、定时自动化与 Webhook、应用内 GitHub Issue/PR 面板、应用预览与元素拾取、工作台分屏/快速跳转/Needs You、原生 TUI 双轨、IM 双向交互、工作流界面降噪、移动端视口适配、会话输入区折叠、工作流重试/重启竞态修复；同步更新 `docs/knowledges/domain/**` 各相关上下文与索引

### 修复（2.35.0）

- 修复工作流节点自动重试与手动重启并发冲突（Issue #923，方案 PR #926，实现与测试 PR #935 #936）：引入节点持久化执行代次 `executionEpoch` 作为自动重试与人工操作统一 CAS 围栏；手动重启在实例锁内优先作废旧代次/重试调度与旧会话绑定，自动重试全链路检查点失配时安全退出且不重排旧会话、不误报重试失败；补齐同节点会话串行闸门、同会话命令互斥与旧会话退场准入拒绝，消除字段级条件更新与整文档保存互相覆盖；无新 GraphQL 字段/索引/迁移

### 变更（2.35.0）

- `.zag` 工作流模板去掉人工 Review 节点（PR #907）：`zag-bugfix-workflow.json` 移除 `human-review-fix`，`zag-dev-workflow.json` 移除 `review-plan-final` 并将 `overall-review` 调整为 AI 整体 Review；发布工作流保持初始输入与上线单执行人类节点不变
- 工作流界面信息降噪（Issue #921，方案 PR #925，实现与测试 PR #927 #928）：详情页顶部常驻进程资源域与继承横幅收纳至「实例资源」抽屉并精简呈现，移除画布顶部实例资源行与列表/侧边栏「资源未释放」角标；顶栏资源入口统一打开实例资源抽屉，保留释放/重试与归档提醒能力；无后端契约或数据变更
- 移动端动态可用区高度与浮层视口适配（Issue #924，方案 PR #929，实现与测试 PR #930 #931）：两应用统一以动态可用区高度与有效视口帧定位外壳、弹窗、抽屉与手写浮层，适配软键盘、旋屏与安全区；移除业务弹窗静态 `max-h`/`vh` 覆盖并同步 UI/UX 规范与静态守卫
- 会话底部编辑器默认折叠与聚焦展开（Issue #922，方案 PR #932，实现与测试 PR #933 #934）：默认渲染紧凑单行输入，点击/聚焦平滑展开完整编辑区；运行中折叠态保留状态提示与停止；草稿、附件、语音转写、IME、文件选择、模态弹窗、原生选择器与命令建议期间防误收起；移动端复用动态视口契约
- agent-gear 包版本提升至 `2.35.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.34.0`，本次包含多项新增能力且无破坏性变更，按语义化版本递增 minor）；保留 `release` 分支既有 2.34.0 及更早发版条目与 CHANGELOG 历史

### 测试与验收（2.35.0）

- 新增/扩充 API 集成测试套件：常驻 Bot API-BOT1~22、定时自动化与 Webhook API-AUTO-01~32、应用内 GitHub 追踪器、应用预览与元素拾取、工作台快速跳转/Needs You、原生 TUI API-NTUI1~32、Bot IM 双向交互 API-IM1~22、工作流界面降噪 API-WFNR1~8、工作流重试/重启竞态 API-WRR1~14（含 API-WRR10b）
- 前端补齐两应用 L1/L2 浏览器用例、IM E2E 黄金路径与原生 TUI 双轨 L4 黄金路径；同步更新 UI/UX 规范与静态守卫测试
- 本次为快速发版流程，集成测试未在发版前运行，上线前验证项见后续上线单

### 新增能力（2.34.0）

- 控制器工作流最大并发限制与排队调度（Issue #882，方案 PR #884，实现 PR #885 #886）：控制器设置新增单控制器最大同时执行工作流数（默认 2、1~100、热生效），仅受控 AI 节点占用工作流级并发槽位，超额节点进入 `QUEUED`（`queuedAt` / `queuePosition`）并按控制器 FIFO 队列调度；同工作流连续受控节点继承槽位（含 FLAG 穿透）、DAG 并行共享 1 槽、人类/旗帜等非受控节点不限流；支持离线暂停与上线恢复、服务重启恢复、预约租约过期对账、删除归档接续换绑释放、`resumeFailed` 温和超额与兄弟排空、派生工作流独立计槽及 `concurrencyNotice`；新增 GraphQL 并发配置 / 并发概览 / 节点排队字段与迁移 051 索引
- 云容器列表查询性能与模型下发扇出优化（Issue #846，方案 PR #859，实现 PR #860 #861）：agent-api `myCloudHosts` 改用请求级 DataLoader 与活动会话 `$group` 聚合，规格报价引入 L1/L2 缓存与 single-flight 去重；模型配置变更按工作区 memo 并批量查询活跃会话，保持逐台失败隔离；云存储归档 / 复原 / fork 写后直接映射返回；新增查询索引迁移 049 与前端零改动确认
- 云容器生命周期可靠性与多副本协同（Issue #853，方案 PR #863，实现 PR #865 #866）：cloud-controller 新增回调 Outbox（唯一 eventId、租约认领、顺序屏障、退避重试与死信隔离、重启续投）；agent-api 新增中间态云容器定期对账、终态凭据撤销可靠补投；引入 Redis 分布式锁 / keyed 互斥与模型下发跨副本 single-flight；拆分超大 cloud-host / cloud-storage / storage 服务模块，对外契约与权限零回归，前端零改动
- 云容器巡检与归档回调稳定性（Issue #844，方案 PR #869，实现 PR #875 #876）：周期性巡检单轮串行防叠加、按状态范围键控扫描替代全量遍历；归档结果送达状态持久化，重启不重复通知；列表状态核对收敛为单次汇总；清理任务目标已不存在按幂等成功处理，避免无效重试与跳过自动归档；新增 cloud-controller 迁移 005 索引，前端零改动

### 修复（2.34.0）

- 修复云容器销毁超时、终态存储联动与设置操作并发竞态（Issue #845，方案 PR #871，实现 PR #881 #883）：停止云容器等待上限默认提升至 180 秒并可配置，销毁失败输出脱敏告警；终态回调使用 CAS 前 `containerId` 完成云存储对账与释放；工作负载 / GitHub 设置并发重试改为原子 CAS 且仅失败操作可重试，GitHub 设置同控制器单实例约束并新增部分唯一索引迁移 050；安装进度查询对瞬态错误退避重试、进度无变化不重复写；创建响应超时回滚时清理可能遗留的云端孤儿容器
- 修复容器运行时实例用途识别与只读数据口径（Issue #848，方案 PR #868，实现 PR #879 #880）：`CloudContainerPurpose` 新增 `HARNESS` 并补齐 harness 双向映射，管理后台在线与降级视图均正确展示 Harness；对齐 admin-api / agent-api 对 `cloudcontainers` 只读镜像字段、类型与时间戳口径；内部回调访问校验收敛共享实现，公开错误提示白名单去重且行为不变
- 修复云容器管理页轮询与术语一致性（Issue #852，方案与实现 PR #870 #873 #874）：工作负载执行日志仅在未收敛且容器未终态时自动刷新；页面隐藏暂停轮询、恢复时补齐；缓存数据刷新失败给出轻提示；终态容器禁用强制销毁；统一「云容器 / 容器运行时实例 / Harness」术语并修正云存储归档说明与部署文档「云电脑」旧称
- 修复云容器新建、GitHub 设置弹窗与云存储异步状态（Issue #851，方案 PR #872，测试 PR #877，实现 PR #878）：启动失败点击「返回新建」保留弹窗与输入并停止状态获取；升级状态检查串行化避免重复成功提示；云存储列表 / 详情与控制器配置页仅在中间态条件轮询并自动收敛；停止确认与规格加载异常边界可恢复、重开弹窗状态重置

### 变更（2.34.0）

- agent-gear 包版本提升至 `2.34.0`（版本事实源 `packages/agent-controller/package.json`；基线为 `release` 分支 `2.33.0`，本次包含新增能力且无破坏性变更，按语义化版本递增 minor）
- 同步 `release` 分支既有 2.32.x / 2.33.0 发版条目、上线单与热修复（含 Issue #862）至集成分支，保证 `integration → release` 差异仅包含本次增量

### 测试与验收（2.34.0）

- 新增 API 集成测试套件：控制器工作流并发与排队 API-WCQ1~22、云容器列表性能 API-CHLP1~15、生命周期可靠性 API-CCRL1~12、巡检与归档回调稳定性 API-SCS1~9、用途与只读数据对齐 API-CPSA1~8、轮询与术语契约 API-CCT1~7、云容器新建 / 云存储刷新 API-UIR1~8、销毁超时与设置竞态 API-CHDS1~12
- 后端各服务新增 / 更新单元、迁移与架构测试；前端补充组件单测与 L2 浏览器用例（并发设置、排队展示、弹窗刷新与异常边界）
- 本次为快速发版流程，集成测试未在发版前运行，上线前验证项见后续上线单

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
