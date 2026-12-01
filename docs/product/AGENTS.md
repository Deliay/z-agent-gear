# Product 文档管理

本文档描述 `docs/product/` 目录下的产品文档（PRD）管理规范。

## 生命周期

| 阶段 | 目录 | 说明 |
|------|------|------|
| 草稿 | `draft/` | 新建或编辑中的产品文档，等待 Review |
| 已审 | `reviewed/` | 通过 Review，准备开始实现 |
| 实现中 | `shipping/` | 正在开发实现中的产品文档 |
| 已发布 | `released/` | 已上线验收的产品文档 |

```mermaid
flowchart LR
    D[draft/] -->|Review 通过| R[reviewed/]
    R -->|开始实现| S[shipping/]
    S -->|上线验收| P[released/]
    D -.->|同步更新| K[docs/knowledges/domain]
```

## 命名与结构

- **命名**：`{YYYYMMDD}-{slug}.md`（遵循 `z-document` 规范，如 `20260521-acp-session-sync.md`）。
- **Front matter**：必须包含 `description` 与 `type: Permanent`。
- **内容边界**：
  - 必须包含背景与目标、用户分析、功能需求、非功能需求、依赖与约束、相关文档。
  - **禁止**提及技术实现细节（目录结构、组件、API 设计等）；流程统一使用 Mermaid 绘制。
  - **领域模型同步**：涉及领域概念、术语、上下文边界、聚合、状态机或权限变化时，必须在同一变更中同步更新 `docs/knowledges/domain`（详见 `docs/engineering/common-rules.md`）。
- **不维护手工清单**：禁止在本文件追加历史 PRD 索引，按目录文件名与 `docs/knowledges/domain/` 检索。

## 工作流程

1. **创建**：加载 `z-product` skill → 澄清需求 → 写入 `draft/` → 同步更新 `docs/knowledges/domain`。
2. **修改**：保持文件名不变，递增 PRD 版本号，同步领域模型变更。
3. **Review 与流转**：核对无技术细节、front matter 完整、领域模型已同步 → 移入 `reviewed/` → 开发时移入 `shipping/` → 上线后移入 `released/`。

## 相关文档

- [[../../.agents/skills/z-product/SKILL.md|z-product]] — 产品文档生命周期规范
- [[../../.agents/skills/z-document/SKILL.md|z-document]] — 文档格式与命名规范
- [[../knowledges/domain/00-领域模型库-索引.md]] — 领域模型知识库（唯一业务事实索引）
- [[../engineering/common-rules.md]] — 通用开发规范（Domain Model Sync）
