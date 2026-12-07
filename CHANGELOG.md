# Changelog

## [Unreleased]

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
