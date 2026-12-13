import { describe, expect, it } from 'vitest'
import { WORKFLOW_NAME_MAX_LENGTH, validateWorkflowName } from '../workflow-name'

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
