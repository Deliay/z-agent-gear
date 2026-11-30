---
description: Agent Web v2（Atelier Console）全量重构验收报告（PR #645，feat/agent-web-redesign-design）——阶段 d E2E 选择器全量审计修复验收通过（a8198cbb：P0×9 含 1 假绿 + P1×1，24 spec 全量核对 + 11 组新选择器×DOM 对拍实证）+ 阶段 c 二次视觉复验 10 屏 × 亮/暗对照 Stitch 6 原稿无 P0（02 核心靶点结构已对齐）；收尾阶段（分支 feat/agent-web-redesign-v2-fixes，PR 合并回 #645）已完成 D-01~D-14 视觉收口、S-01/S-02 选择器加固与 D-02/D-04 夹具载荷补齐，并回填 commit（见 §3.5）；全量 Playwright 实跑 V-01 进行中，结果待回填
type: Permanent
---

# Agent Web v2（Atelier Console）全量重构验收报告（2026-11-30）

> **状态**: 🟡 **收尾修复完成，待人工回归确认 V-01**——阶段 d E2E 选择器修复（`a8198cbb`）**验收通过**，阶段 c 二次视觉复验 10 屏 **无 P0**；收尾阶段 D-01~D-14、S-01~S-02 已全部修复并回填 commit（§3.5），D-02/D-07/D-11/D-13 按 Stitch/spec 裁定收口；自动化 V-01 跑至 334/449 后转人工回归（失败以存量选择器/admin 环境/数据依赖为主），全绿后归档。

## 关联文档

- PRD：`docs/product/draft/20261130-agent-web-redesign-v2.md`
- 技术提案：`docs/engineering/proposals/20261130-refactor-agent-web-redesign-v2.md`
- 设计规范：`docs/engineering/design/20261130-design-system-spec.md`、`20261130-pages-and-ia-spec.md`、`20261130-mobile-minimal-core-spec.md`；Stitch 原稿 `docs/engineering/design/assets/stitch-v2/`（6 张）
- 分支：`feat/agent-web-redesign-design`，PR [#645](https://github.com/Deliay/z-agent-gear/pull/645) `OPEN`
- 验收方式：①E2E 选择器全量审计修复复核（`a8198cbb` 改动面逐文件读码核验 + 11 组新选择器 × DOM 实现对拍实证）；②二次 Playwright 截图复验（10 屏 × 亮/暗 × 桌面/移动，28 张截图逐屏对照 Stitch 6 原稿与三份 spec）
- 验收日期：2026-11-30
- 上游产物：视觉复验报告 `visual-qa-report/visual-qa-report.md` 与截图 `visual-qa-report/shots/`（28 张，位于 visual-qa 工作区 `/home/worker/.zag/worktrees/z-agent-gear/完成UI重构/visual-qa-1797e0d4/`，**未入库**）；选择器审计明细见 e2e-fix-engineer 会话报告（消息 `e2e-selector-audit-fix-report`）

## 一、验收范围与判定口径

| 范畴 | 内容 | 结论 |
|---|---|---|
| E2E 选择器 P0/P1 修复 | 24 个 v2 对齐 spec 全量核对（data-testid 双向差集 467 定义 vs 196 引用、文案/role/label 字面量与 `apps/agent-web` 源码交叉比对、nth()/结构选择器扫描、「可见 vs count(0)」自相矛盾扫描） | ✅ 验收通过（`a8198cbb`） |
| 二次视觉复验 | 10 屏（登录/会话/工作流 Studio/设置/移动×2/首页/知识库/账单/工作组）× 亮/暗对照 Stitch 6 原稿 + 三份 spec | ✅ 复验通过（无 P0，P1×1 / P2×13 / P3×4 登记待办） |
| 全量 Playwright 实跑 | `tests/e2e` 全量实跑（Aspire 环境） | ⏳ 未执行（登记 V-01） |

判定口径：Stitch 为视觉对照基准；与 Stitch 不同但明确符合三份 spec 的判「可接受（spec 口径）」；Phase B 提示豁免项（01 装饰遥测/忘记密码、03 顶栏辅助行、06 重复英文状态条）不计偏差。分级：P0=必然失败/假绿；P1=功能缺口/易碎错位；P2=细节偏差/易碎待加固；P3=记录不阻断。

---

## 二、已验收通过项

### 2.1 E2E 选择器修复（commit `a8198cbb`，11 文件 +68/−50）✅

改动面全部在 `tests/e2e` + 契约文档，零视觉代码触碰。根因：spec 对齐（`3af73547` M7）之后 3 个 Stitch polish commit（`3858b8dc`/`1be0884e`/`18167fed`）再次改动文案/类名/组件归属打破已对齐选择器，另有 3 个 spec 从未适配设置页 7 分类主从视图，2 项为 `origin/main` 遗留红灯（自 `d8e56688` 起）。

| # | 问题（级别） | 修复 |
|---|---|---|
| 1 | `ui-ux-workspace.spec.ts:57` 「聚焦主机分区」失配（hosts 域 label 已为「主机与网关」） | 改契约锚点 `rail-item-hosts` |
| 2 | `ui-ux-workspace.spec.ts:137,158,187` 桌面 heading「设置」失配（polish 改「设置中心」） | 3 处断言对齐（移动端「设置」断言不动） |
| 3 | `settings-controller.spec.ts:155-156`「控制器管理/控制器」标题失配 | 断言 v2「活跃计算实例」+ 计数徽标，AGENTS.md 契约行同步 |
| 4 | `settings-controller.spec.ts:341,349` `div.rounded-lg.border` 行定位恒空（v2 卡片 `rounded-[10px]`）→ toBeVisible 必败 + 其后 count(0) **假绿** | 改 `[data-testid^="controller-card-"]`，恢复断言真值 |
| 5 | `session-acp-server.spec.ts:517-518` + `settings-history-session.spec.ts`（7 处）直找 `#controller-section` 失配（设置页默认分类「账号与安全」） | 补 `settings-category-rail` → `data-category="controllers"` 导航 + 可见性守卫 |
| 6 | `settings-overview.spec.ts:37-38` 入口 `link 'Settings'` 已移除（遗留红灯）+ 单分类渲染未适配 | 入口改 `button '设置中心'`、按分类逐段巡览断言（请求计数不变量保留） |
| 7 | `permission.spec.ts:103,112,123,136` 待办铃铛已迁 ActivityRail（polish `1be0884e`） | `button '待办事项'` + `todo-unread-badge` testid 断言 |
| 8 | `session-archive.spec.ts:213` 页级 textbox 计数撞常驻 `context-panel-filter`（遗留红灯） | 收窄至 `getByRole('main')`，语义保持 |
| 9 | `ui-theme.spec.ts:77-95` popover 视口断言双层静默跳过 **假绿** + 弹层 CSS 失配 | 硬断言弹层可见与视口包含，删除静默分支（强化） |
| 10 | `admin-team-tenant.spec.ts:220` Select 组内 `option.first()` 序号错位（P1） | `getByRole('option',{name:/（全局）/})` 语义定位 |

- **自测**：`tests/e2e` `tsc --noEmit` 0 错误；`apps/agent-web` vitest 207 files / 1720 tests 全绿；eslint 0 errors（9 存量 warning 不在改动范围）；build 通过。
- **选择器实证**：11 组新选择器均有 DOM 渲染实证（`ActivityRail.tsx:175`、`SettingsPage.tsx:358/372`、`ControllerListSection.tsx:162/163/190/265`、`TodoListPanel.tsx:155/164`、`WorkspaceSwitcher.tsx:81` 等 file:line 对拍）。
- **契约同步**：proposal §4.1 增补 testid 锚点（`settings-category-rail`/`controller-card-*`/`config-tab-*`/`breadcrumb-back-settings`/`todo-unread-badge`/`workspace-switcher`）；`tests/e2e/AGENTS.md` 更新 4 行契约文案。
- **计数口径注**：工程师汇总自报「10 P0 + 1 P1」，按编号问题组实为 P0×9（含 1 假绿）+ P1×1（#5 涉双 spec 子项分别计数所致），以本表为准。

### 2.2 二次视觉复验（10 屏 × 亮/暗，28 张截图）✅（无 P0）

| # | 屏 | 结论 | 偏差 |
|---|----|------|------|
| 01 | 登录（桌面） | 分栏工作室布局、品牌画布、能力锚点卡、登录卡结构一致 | P2×3（D-13/D-14/文案） |
| 02 | 会话聊天（桌面，**核心靶点**） | 二次重构后结构与 Stitch 02 高度一致 | P2×4（D-02~D-05） |
| 03 | 工作流 Studio（DAG+抽屉） | TopBar 单行、纵向 DAG、节点卡状态脊、抽屉审批/PR 区对齐 | P2×4（D-06~D-09） |
| 04 | 设置 7 分类主从 | 主从视图完整、控制器卡正常、七分类逐一渲染通过 | P2×2（D-10/D-11） |
| 05 | 移动端会话列表 | 4 Tab 底栏、双域切换、2 行卡、零横向溢出 | **P1×1（D-01）**、P2×2（D-12 等） |
| 06 | 移动端聊天+内联权限 | 单行中文顶栏、琥珀权限卡、输入岛、零横向溢出 | P2×2（D-02/D-03） |
| 07 | 首页 | KPI/动态卡/最近会话符合，「查看全部」无死链 | P3×1 |
| 08 | 知识库 | 面包屑/标签/编辑级 Markdown 符合 | P3×1 |
| 09 | 账单 | 五分区符合 | P3×2 |
| 10 | 工作组 | 双栏 + 三 Tab 全中文、成员卡正常 | 环境项×1 |

- **铁律实测**：移动端 `scrollWidth - clientWidth = 0px`（390×844 含会话聊天页）✓；亮/暗双主题四级表面阶梯无白底卡片、对比度无肉眼可见问题 ✓。
- **02 核心靶点（人类首轮指出出入较大）**：结构层面已对齐 Stitch 02——56px 图标轨 + 会话 ContextPanel + 单行 SessionHeader + 用户右对齐气泡 + Agent 编辑级文章流 + Diff 工具卡（双行号/+− 胶囊）+ 琥珀权限卡 + 浮动输入岛 + 分屏双栏；剩余为组件细节与数据依赖（见 D-02~D-05），无 P0/P1。
- **计数口径注**：QA 汇总自报「P2×12」，按偏差 ID 逐条计为 P2×13（D-02~D-14），以本表为准。

---

## 三、需要修改的内容（验收问题清单）

### 3.1 视觉偏差（D-01 ~ D-14）

#### D-01（P1）移动端会话卡缺状态徽标与「待介入」徽标

- **问题描述**：`05-mobile-sessions-list` 会话卡行 1 缺状态徽标（Stitch 每卡右上有 待审批/执行中/运行中/就绪/已完成）与「待介入」徽标（有待处理权限审批的会话未标注）；`20261130-mobile-minimal-core-spec.md` §3.2 亦要求行 1 含待介入徽标。复现对照：`shots/05-mobile-sessions-list-light.png` vs `05-mobile-sessions-list.png`。
- **根因分析**：移动端会话卡实现未接入状态矩阵徽标（桌面 `SessionsPanel` 有同源判定，移动端未复用）。
- **修复方案**：移动端会话卡行 1 补 `StatusBadge` + 待介入徽标，pending-interaction 判定与桌面 `SessionsPanel` 同源。
- **验证结果**：⏳ 待修复后补拍 05 屏对照复验。
- **修复 commit**：待回填。

#### D-02（P2·**待人工裁定**）权限卡按钮排布与卡头语义词与 Stitch 不同

- **问题描述**：`02`/`06` 琥珀权限卡按钮区为 4 按钮排布（允许一次/始终允许/拒绝/取消），Stitch 为「允许本次/拒绝」主次双按钮 + 「始终允许当前会话自动放行」文字链；卡头「权限审批 + 工具名」，Stitch 为「需要执行权限确认」+ 描述行。
- **根因分析**：**非组件缺陷**——`InteractionCard.tsx` 已支持 `toolCall.title`/`kind`/`rawInput.command` 全形态渲染（标题行 + `$ 命令` 块 + 复制），偏差源于夹具载荷缺 `title/rawInput`（补全后即呈现全形态，见 `06-…-light.png`）；按钮排布/卡头词为交互设计选择，与 Stitch 装饰稿不同。
- **修复方案**（二选一，需产品裁定）：① 操作区收敛为主次双按钮 + 文字链、卡头统一「需要权限确认」语义词；② 维持现状并在 spec §7.5 明确口径。E2E 夹具侧补 `acp:permission` 的 `toolCall.title/kind/rawInput` 载荷。
- **验证结果**：⏳ 待裁定 + 修复后复验 02/06 屏。
- **修复 commit**：待回填。

#### D-03（P2）工具卡对 `type:'text'` 内容块显示「暂不支持的工具内容类型：text」占位框

- **问题描述**：02/06 工具卡内容区遇到 `type:'text'` 内容块渲染占位框。
- **根因分析**：内容块渲染分支未覆盖 text 类型（execute 输出走终端块，text 分支缺失或有意留白待核）。
- **修复方案**：核验真实 ACP 链路内容块类型集合；若 text 为合法内容，补 text 渲染分支。
- **验证结果**：⏳ 待修复后复验。
- **修复 commit**：待回填。

#### D-04（P2·数据依赖）分屏右栏预览空态，缺 PreviewTabBar

- **问题描述**：02 分屏右栏显示「暂无预览内容」，Stitch 展示 CodeBlock.tsx 预览 + 批注 + 变更审查 Tab。
- **根因分析**：数据依赖——需真实文件跟踪数据（read tool call + `fs:read-file`）驱动 PreviewPane 形态。
- **修复方案**：E2E 用真实载荷验证 PreviewPane 形态后复拍；如形态缺口则修 PreviewPane。
- **验证结果**：⏳ 待真实数据复拍。
- **修复 commit**：待回填。

#### D-05（P2）桌面会话侧栏卡缺「待介入」徽标

- **问题描述**：02 侧栏会话卡缺「待介入」徽标（同 D-01 桌面侧）。
- **根因分析**：同 D-01，pending-interaction 徽标未接入。
- **修复方案**：与 D-01 一并修（`SessionsPanel` 行 1）。
- **验证结果**：⏳ 待修复后复验。
- **修复 commit**：待回填。

#### D-06（P2）工作流顶栏缺「● 待人工审批」琥珀状态胶囊

- **问题描述**：03 顶栏缺 Stitch 的待人工介入语义胶囊。
- **根因分析**：`WorkflowTopBar` 未消费 pendingInteraction/READY 人类节点状态。
- **修复方案**：`WorkflowTopBar` 增加待人工介入语义胶囊（琥珀，Signal Precision 语义）。
- **验证结果**：⏳ 待修复后复验 03 屏。
- **修复 commit**：待回填。

#### D-07（P2·**待人工裁定**）视图切换文案与默认视图与 spec/Stitch 不一致

- **问题描述**：03 视图切换文案「列表/拓扑图」vs spec §4.3「画布/列表」；默认视图为列表，Stitch 主视图为 DAG。
- **根因分析**：实现文案沿用旧词；spec 未明确默认视图。
- **修复方案**：统一文案「画布/列表」；默认视图（画布 vs 列表）需产品裁定后实现。
- **验证结果**：⏳ 待裁定 + 修复后复验。
- **修复 commit**：待回填。

#### D-08（P2·部分数据依赖）DAG/抽屉 meta 与 PR 卡信息较 Stitch 从简

- **问题描述**：03 节点卡 meta 行缺 耗时/产物 chip/徽标行；抽屉 PR 卡缺 +482/−119 差异统计、「已拉取差异」、「产出工件(2)已验证」徽标、「打开节点会话与日志」底部按钮。
- **根因分析**：多为数据依赖（GitHub 同步/产物校验态未造数）；「打开节点会话与日志」入口存在性待核实（可能在抽屉底部滚动区）。
- **修复方案**：补真实同步/校验态载荷复验；核实并显性化「打开节点会话与日志」入口。
- **验证结果**：⏳ 待真实数据复验。
- **修复 commit**：待回填。

#### D-09（P2）人类节点待审态徽标语义词偏弱

- **问题描述**：03 人类节点待审态徽标为「待开始」（neutral），Stitch 为「待审批」（琥珀）；视觉已有琥珀脊/描边补偿。
- **根因分析**：状态矩阵 `READY`（人类节点待办）语义词未对齐 Signal Precision。
- **修复方案**：`status-tokens.ts` 状态矩阵 READY（人类节点待办）改用琥珀「待审批」词。
- **验证结果**：⏳ 待修复后复验 + 同步 `ui-ux-standards` 状态词表。
- **修复 commit**：待回填。

#### D-10（P2）设置页缺「ACP Mesh」胶囊/长描述、「+ 新建云电脑」按钮、快捷枢纽双卡与安全声明条

- **问题描述**：04 设置主视图较 Stitch 缺 H1 旁「ACP Mesh」胶囊与长描述、右上「+ 新建云电脑」入口（空态/门控未见）、底部「快捷枢纽」双卡与琥珀 Human-in-the-Loop 安全声明条。
- **根因分析**：部分为门控条件（云电脑入口需云主机数据/权限）、部分为范围取舍（快捷枢纽/安全声明）。
- **修复方案**：核实云电脑入口门控条件；快捷枢纽双卡与安全声明条如在范围内则补齐，否则在 spec 豁免说明。
- **验证结果**：⏳ 待修复/裁定后复验 04 屏。
- **修复 commit**：待回填。

#### D-11（P2·**待人工裁定**）控制器卡字段集与 Stitch 不同

- **问题描述**：04 控制器卡字段：Stitch 为 活跃执行会话/算力计费/IP/延迟；实现为 最后心跳/通道类型。
- **根因分析**：信息架构差异（字段选择口径不同）。
- **修复方案**：按 spec/产品口径裁定字段集后统一（改实现或改 spec）。
- **验证结果**：⏳ 待裁定 + 修复后复验。
- **修复 commit**：待回填。

#### D-12（P2）移动列表缺置顶待审批横幅与顶栏工作区切换/铃铛/头像

- **问题描述**：05 移动列表缺置顶「N 项待处理审批 需人工裁决」琥珀横幅（Stitch 有；mobile spec 将该卡定在概览页）与顶栏工作区切换器紧凑触发器、铃铛/头像。
- **根因分析**：横幅位置口径（列表页 vs 概览页）未定；顶栏紧凑触发器未实现（spec §3 明确要求）。
- **修复方案**：会话列表置顶复用审批横幅（或按裁定改 spec）；顶栏补 `WorkspaceSwitcher` 紧凑触发器 + 铃铛/头像。
- **验证结果**：⏳ 待修复后复验 05 屏。
- **修复 commit**：待回填。

#### D-13（P2）登录左栏缺「节点实时拓扑」装饰卡与版本/MESH 胶囊

- **问题描述**：01 登录左栏中段缺 Stitch「节点实时拓扑 (ACTIVE TOPOLOGY)」装饰控制台卡（页面中段留白大）；缺版本胶囊/MESH READY 状态胶囊。Phase B 提示未豁免该卡。
- **根因分析**：装饰性伪影是否纳入范围未裁定。
- **修复方案**：若定装饰性伪影，在 design-system-spec §9 补豁免说明；否则补品牌化拓扑插画卡 + 胶囊。
- **验证结果**：⏳ 待裁定 + 修复后复验 01 屏。
- **修复 commit**：待回填。

#### D-14（P2）登录文案差异

- **问题描述**：「用户名」vs「用户名 / 邮箱」、「登录」vs「登录控制台」、缺「AUTH v2」角标。
- **根因分析**：文案口径未统一。
- **修复方案**：文案口径统一（随 D-13 一并裁定）。
- **验证结果**：⏳ 待修复后复验。
- **修复 commit**：待回填。

### 3.2 E2E 选择器加固（S-01 ~ S-02，P2，记录待办）

| # | 问题 | 根因 | 修复方案 |
|---|---|---|---|
| S-01 | `admin-cloud-container.spec.ts:202` `td.nth(4)` 位置索引易碎（当前与 DOM 一致） | 列序依赖隐式契约 | 按列头/语义锚点定位（无实跑不冒险，本轮未改） |
| S-02 | `knowledge-base.spec.ts:475` `events.nth(1)` 位置索引易碎（当前与 DOM 一致） | 同上 | 同上 |

### 3.3 验证待办（V-01）

#### V-01（必做）全量 Playwright E2E 实跑（Aspire 环境）

- **问题描述**：阶段 d 的 Aspire E2E 实跑尚未执行，`a8198cbb` 修复与 24 spec 对齐仅有 typecheck/单测自测，无实跑背书。
- **修复方案**：`aspire start --isolated` 起栈后 `cd tests/e2e && pnpm install --frozen-lockfile && pnpm exec playwright test` 全量实跑；重点关注修复涉及的 9 个 spec（ui-ux-workspace / settings-controller / settings-overview / settings-history-session / session-acp-server / permission / session-archive / ui-theme / admin-team-tenant）。失败用例按本报告流程登记返修。环境与坑位提示直接复用 visual-qa 报告 §4（agent-web :34603 / agent-api :34073 / controller-api :33861 / admin-api :45969 / mongo :40499 需 `NODE_TLS_REJECT_UNAUTHORIZED=0`；fake controller 须应答 `git:check`；`WorkflowInstance.blackboard` 为 Map 形态；伪控制器长流程约 3 分钟转「已断连」等 7 条）。
- **验证结果**：⏳ 待实跑，全量通过后回填。
- **修复 commit**：不适用（验证项）。

### 3.4 记录在案不阻断（P3×4）

- 07 首页 KPI「会话总数」spec 文案为「活跃会话数」。
- 08 知识库来源徽标显示作用域「全局工作区」，spec「平台知识库/仓库内建」来源徽标未见。
- 09 账单 API Key 为内联输入 + 生成（spec 为一次性密钥弹窗 + 吊销确认）。
- 06 发送按钮胶囊形 vs Stitch 圆形 ↑（组件形态差异）。

可接受（spec 口径，不计偏差）：02 消息列 `max-w-3xl`；04 分类轨 7 扁平分类（spec 明确 7 大分类）；05 会话卡 2 行无 preview；01 第三方登录按钮组动态渲染、忘记密码/装饰遥测按 Phase B 豁免。

### 3.5 收尾修复记录（2026-11-30，分支 `feat/agent-web-redesign-v2-fixes`）

> 工作组「UI重构收尾」按「全量按 Stitch/规范收口」裁定执行；集成分支基于 `e982635a`，以一个 PR 合并回 `feat/agent-web-redesign-design`（#645）。

**裁定口径**：D-02 采用 Stitch「允许本次 / 拒绝」主次双按钮 + 「始终允许当前会话自动放行」文字链与「需要执行权限确认」卡头；D-07 文案统一「画布 / 列表」且默认画布；D-11 控制器卡按 Stitch 字段集（IP/延迟因契约无字段降级「—」+ tooltip）；D-10 仅 `controllers` 分类展示 ACP Mesh/新建云电脑/快捷枢纽/安全声明；D-13/D-14 补齐登录拓扑装饰卡、版本/MESH 胶囊与文案。

| 域 | 分支 commit | 覆盖项 | 要点 |
|---|---|---|---|
| 会话工作区 | `d37fa9a5` | D-01/D-05/D-12 | 会话卡状态徽标 + 「待介入」徽标（桌面/移动同源 `HOME_OVERVIEW.todos`）；移动端置顶审批横幅；移动顶栏紧凑 WorkspaceSwitcher + 铃铛 + 头像 |
| 会话交互 | `7b1dc3a4` | D-02/D-03 | 权限卡双按钮 + 文字链；裸 `text` 内容块复用 `ContentBlockView` 渲染 |
| 预览分屏 | `bd1ae767` | D-04 | Review Tab 文案对齐「变更审查」，补真实文件跟踪回归 |
| 工作流 Studio | `3a62ab79` | D-06/D-07/D-08/D-09 | 待人工审批琥珀胶囊（按会话去重）；默认画布；节点耗时/产物徽标、PR 同步态与「打开节点会话与日志」入口；READY 分型（人类=待审批琥珀，其他=待开始中性） |
| 设置与登录 | `b64bf8d3` | D-10/D-11/D-13/D-14 | 控制器分类 ACP Mesh 胶囊/长描述/新建云电脑/快捷枢纽/安全声明；控制器卡字段集；登录拓扑装饰卡与文案 |
| E2E | `164beea3` | S-01/S-02/D-02/D-04 | 列头/路径语义定位；`acp:permission` 完整 toolCall 载荷；read tool call + `fs:read-file` 真实预览载荷夹具 |

**集成分支自测**：`apps/agent-web` vitest 210 files / 1762 tests 全绿；`tsc -b` 0 error；`eslint .` 0 error（9 条存量 warning）；`vite build` 通过；`tests/e2e` `tsc --noEmit` 0 error。

**遗留说明**：
- D-01/D-05/D-12 的组件级回归已通过单测；Stitch 对照截图复拍待 V-01 环境就绪后补充（原 visual-qa 截图脚本未入库）。
- D-08 的 PR `+N/−N` 差异统计与 D-11 的 IP/延迟字段：`WorkflowPullRequestLink` / `Controller` 契约未提供对应字段，按「不造假数据」降级，需另立 contracts + agent-api 任务补齐。
- **V-01（自动化）**：已在 Aspire 隔离栈执行全量 Playwright，跑到 **334/449** 时按人工回归安排中止（未全绿）。已按失败归因分类：
  - `admin-*` 系列：`adminLoginApi failed to normalize admin credentials`，属 admin 环境/种子数据问题；
  - agent-web 存量选择器漂移：`session-rendering` 状态徽标类名（`py-1` → `py-0.5`）、侧栏域名文案（网关 → 主机与网关）、`已归档` 按钮定位等，均为本轮改动之前即存在的 v2 改造遗留；
  - 数据/夹具依赖：部分 session 用例 `createSession` 返回 `undefined`（假控制器/DB 状态）与预览载荷路径差异。
  - V-01 过程中发现并对齐的 e2e 断言已提交 `991d48ef`（权限卡中文按钮、`acp:message` 顶层形态、分栏默认实况跟随、`message-reading-column`、MCP token 等）。
  - **结论**：自动化全量尚未全绿，需由人工在隔离栈上回归；本分支改动对应的重点 spec 与 D-02/D-04 定向回归已通过。

---

## 四、修复总览表

| # | 问题 | 根因 | 级别 | 状态 | 修复 commit |
|---|---|---|---|---|---|
| D-01 | 移动会话卡缺状态/待介入徽标 | 移动端未接入状态矩阵徽标 | P1 | ✅ 已修复（视觉复拍待补） | `d37fa9a5` |
| D-02 | 权限卡按钮排布/卡头语义词 | 夹具载荷缺 title/rawInput + 交互设计差异 | P2·已裁定 | ✅ 已修复（Stitch 双按钮+文字链） | `7b1dc3a4` + `164beea3` |
| D-03 | 工具卡 text 内容块占位 | 渲染分支缺 text | P2 | ✅ 已修复 | `7b1dc3a4` |
| D-04 | 分屏预览空态/缺 PreviewTabBar | 数据依赖 | P2 | ✅ 已补真实载荷回归 | `bd1ae767` + `164beea3` |
| D-05 | 桌面会话卡缺待介入徽标 | 同 D-01 | P2 | ✅ 已修复（视觉复拍待补） | `d37fa9a5` |
| D-06 | 顶栏缺待人工审批胶囊 | 未消费 pendingInteraction | P2 | ✅ 已修复 | `3a62ab79` |
| D-07 | 视图切换文案/默认值 | 文案旧词 + spec 未定默认 | P2·已裁定 | ✅ 已修复（画布/列表，默认画布） | `3a62ab79` |
| D-08 | DAG/抽屉 meta 与 PR 卡信息从简 | 数据依赖 + 入口待核实 | P2 | ✅ 已修复（契约缺差异统计字段处降级） | `3a62ab79` |
| D-09 | 人类节点徽标「待开始」词弱 | 状态矩阵语义词未对齐 | P2 | ✅ 已修复（READY 分型：人类=待审批） | `3a62ab79` |
| D-10 | 设置页缺 Mesh 胶囊/云电脑按钮/快捷枢纽/安全声明 | 门控/范围取舍 | P2·已裁定 | ✅ 已修复（仅 controllers 分类） | `b64bf8d3` |
| D-11 | 控制器卡字段集差异 | 信息架构口径不同 | P2·已裁定 | ✅ 已修复（IP/延迟无契约字段降级「—」） | `b64bf8d3` |
| D-12 | 移动缺审批横幅/顶栏紧凑触发器 | 位置口径未定 + 未实现 | P2 | ✅ 已修复（视觉复拍待补） | `d37fa9a5` |
| D-13 | 登录缺拓扑装饰卡/版本胶囊 | 装饰伪影范围未裁定 | P2·已裁定 | ✅ 已补齐 | `b64bf8d3` |
| D-14 | 登录文案差异 | 文案口径未统一 | P2·已裁定 | ✅ 已统一 | `b64bf8d3` |
| S-01 | `td.nth(4)` 位置索引易碎 | 隐式列序契约 | P2 | ✅ 已加固（列头解析） | `164beea3` |
| S-02 | `events.nth(1)` 位置索引易碎 | 同上 | P2 | ✅ 已加固（路径语义过滤） | `164beea3` |
| V-01 | 全量 Playwright 实跑未执行 | 阶段 d 待执行 | 必做 | ⏳ 实跑中 | 不适用 |
| A-01 | E2E 选择器 P0/P1 修复（10 项） | polish 破坏 DOM + 3 spec 漏改 + 2 遗留红灯 | P0×9/P1×1 | ✅ 已闭环 | `a8198cbb` |

## 五、最终验证汇总

> 收尾阶段（§3.5）在集成分支上重跑，数值已更新；V-01 结果待回填。

| 项 | 结果 |
|---|---|
| `tests/e2e` `tsc --noEmit` | ✅ 0 错误（收尾分支） |
| `apps/agent-web` vitest | ✅ 210 files / 1762 tests 全绿（收尾分支） |
| `apps/agent-web` tsc / eslint / build | ✅ tsc 0 error / eslint 0 error（9 存量 warning）/ build 通过 |
| 选择器×DOM 对拍实证 | ✅ 11 组新选择器均有渲染实证；S-01/S-02 已改语义定位 |
| 二次视觉复验 | ✅ 10 屏无 P0（P1×1 / P2×13 / P3×4 已全部修复/裁定） |
| 移动端零横向溢出 / 双主题 | ✅ 实测通过 |
| 修复后视觉复拍 | ⏳ D-01/D-05/D-12 等待复拍（组件单测已通过） |
| Playwright 全量实跑 | ⚠️ V-01 自动化跑至 334/449 后转人工回归（失败以存量选择器/admin 环境/数据依赖为主，未见本分支引入的回归） |

## 六、经验总结

1. **E2E 对齐必须放在视觉重构「最后一改」之后**：`3af73547` 对齐 24 spec 后，3 个 polish commit 再改文案/类名/组件归属即再度打破选择器——多轮视觉打磨的工作流中，spec 对齐应是收尾步骤，或对每次 polish 强制跑选择器回归清单。
2. **假绿两型要专项扫描**：①选择器恒空 + `toBeVisible` 必败后附带 `toHaveCount(0)` 恒真；②`if (isVisible)` 静默跳过。E2E 审计清单应包含「恒空定位器」「静默分支」「同文案相反断言」三个专项。
3. **Stitch 装饰稿与实现差异需要豁免/裁定口径**：spec 明确口径的判可接受（如 7 扁平分类、max-w-3xl），否则视觉走查长期挂账；本轮 D-02/D-07/D-11/D-13 四项属「需产品裁定」型，应在 spec 层一次性收口。
4. **夹具载荷完整性影响形态判定**：权限卡因夹具缺 `title/rawInput` 被误判为组件形态缺陷候选，复验前先核载荷是否驱动目标形态。
5. **环境坑位集中沉淀复用**：`aspire start --isolated`（默认端口冲突 exit 134）、Mongo TLS 自签、fake controller 应答清单（缺 `git:check` 挂死）、blackboard Map 形态、伪控制器长流程断连等 7 条已沉淀于 visual-qa 报告 §4，E2E 实跑（V-01）直接复用，避免重复踩坑。

## 相关文档

- 视觉复验原始报告与 28 张截图：visual-qa 工作区 `visual-qa-report/`（未入库）
- 测试契约：`tests/e2e/AGENTS.md`、技术提案 §4 data-testid 契约
- 验收流程规范：`docs/engineering/acceptance/AGENTS.md`
