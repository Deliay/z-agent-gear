import { describe, expect, it } from 'vitest'
import { WORKFLOW_NAME_MAX_LENGTH, deriveIssueWorkflowName, validateWorkflowName } from '../workflow-name'

describe('workflow-name 单源名称校验（T-WFNAME1~3）', () => {
  it('T-WFNAME1 前后空白被裁剪后判空', () => {
    expect(validateWorkflowName('   ')).toBe('名称不能为空')
    expect(validateWorkflowName('  需求开发  ')).toBeNull()
  })

  it('T-WFNAME2 64 字符通过、65 字符提示逐字一致', () => {
    expect(WORKFLOW_NAME_MAX_LENGTH).toBe(64)
    expect(validateWorkflowName('a'.repeat(64))).toBeNull()
    expect(validateWorkflowName('a'.repeat(65))).toBe('名称最多 64 个字符')
  })

  it('T-WFNAME3 长度按 trim 后计算', () => {
    expect(validateWorkflowName(` ${'a'.repeat(64)} `)).toBeNull()
    expect(validateWorkflowName(` ${'a'.repeat(65)} `)).toBe('名称最多 64 个字符')
  })
})

describe('deriveIssueWorkflowName（Issue 标题派生默认名称）', () => {
  it('正常标题去除首尾空白且保留内部空白、符号、中文与 emoji', () => {
    expect(deriveIssueWorkflowName('owner/repo', 42, '  修复登录 bug 🚀  ')).toBe('修复登录 bug 🚀')
    expect(deriveIssueWorkflowName('owner/repo', 42, '需求：A/B (v2)')).toBe('需求：A/B (v2)')
  })

  it('64 字符保留、65 字符截断前 64 且不追加省略号', () => {
    expect(deriveIssueWorkflowName('owner/repo', 42, 'a'.repeat(64))).toBe('a'.repeat(64))
    expect(deriveIssueWorkflowName('owner/repo', 42, 'a'.repeat(65))).toBe('a'.repeat(64))
  })

  it('空白标题兜底为 仓库名#Issue 序号，超长同样按 64 截断', () => {
    expect(deriveIssueWorkflowName('owner/repo', 42, '   ')).toBe('owner/repo#42')
    expect(deriveIssueWorkflowName(`${'r'.repeat(60)}/repo`, 12345, '')).toBe(
      `${'r'.repeat(60)}/rep`,
    )
  })
})
