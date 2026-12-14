# Changelog

## [Unreleased]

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
