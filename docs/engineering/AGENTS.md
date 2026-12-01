# Engineering 文档管理

本文档描述 `docs/engineering/` 目录下的工程规范与技术文档管理约定。

## 目录结构

```
docs/engineering/
├── AGENTS.md                          # 本文件：工程文档规范
├── common-rules.md                    # 通用开发规范（TDD、Domain Model Sync、日志可观测性）
├── backend-rules.md                   # 后端开发规范
├── frontend-rules.md                  # 前端开发规范
├── frontend-testing-architecture.md   # 前端分级测试架构
├── ui-ux-standards.md                 # UI/UX 设计规范与视觉系统准则
├── design/                            # UI/UX 设计系统与页面信息架构规格
├── prototypes/                        # 交互式 UI/UX 设计原型（HTML / MD）
├── proposals/                         # 技术提案（评审后锁定；大型方案可建同名子目录）
├── plan/                              # 实现计划（规范见 plan/AGENTS.md）
└── acceptance/                        # 验收报告与问题调查（规范见 acceptance/AGENTS.md）
```

## 技术提案（`proposals/`）规范

- **命名**：`{YYYYMMDD}-{feat|fix|refactor}-{slug}.md`（或同名子目录承载多维度方案文档）。
- **Front matter**：必须包含 `description` 与 `type: Permanent`。
- **必备章节**：概述（背景/目标/范围）、技术架构、API 设计、数据模型、技术实现方案、技术决策、项目结构、测试策略、验收标准、相关文档，头部需标注关联 PRD、版本号、`feat-branch` 及领域模型影响。
- **图形**：架构与流程统一使用 Mermaid 绘制。
- **领域模型同步**：编写或修改提案时，必须同步更新 `docs/knowledges/domain`（详见 `common-rules.md`），作为 Review 必备检查项。
- **不维护手工清单**：禁止在本文件追加历史 proposals / plan 索引，按目录文件名与 `docs/knowledges/domain/` 检索。

## 工作流程

```mermaid
flowchart LR
    P[PRD Review 通过] --> T[编写技术提案]
    T --> D[同步领域模型]
    D --> R[Review 提案]
    R -->|通过| C[更新 API Contract]
    C --> I[拆解 Plan + TDD 实现]
    I --> E[编排与集成/E2E 验证]
    E --> M[合并主干]
```

## 核心规范与 Skill 参考

- [[common-rules.md]] — 通用开发规范（TDD、Domain Model Sync、日志与可观测性、Test Pitfalls）
- [[backend-rules.md]] — 后端开发规范
- [[frontend-rules.md]] — 前端开发规范
- [[frontend-testing-architecture.md]] — 前端测试架构
- [[ui-ux-standards.md]] — UI/UX 设计规范
- [[../knowledges/domain/00-领域模型库-索引.md]] — 领域模型知识库
- Skills：`z-coding`、`z-document`、`z-test`、`z-aspire-orchestrator`、`tdd`
