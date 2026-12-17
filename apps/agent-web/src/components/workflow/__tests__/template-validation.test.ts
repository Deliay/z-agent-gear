import { describe, it, expect } from 'vitest'
import {
  agentConfigSummary,
  applyAgentConfigBatch,
  createEmptyNode,
  configuredNodeToEditable,
  emptySessionBehavior,
  normalizeSessionBehavior,
  summarizeNodes,
  templateNodeToEditable,
  toConfiguredNodeInput,
  toNodeInput,
  validateConfiguredNodes,
  validateTemplateNodes,
  validateTemplateNodesDetailed,
} from '../template-validation'
import type { ConfiguredWorkflowNodeData } from '@/graphql/workflow'

function aiNode(patch: Record<string, unknown> = {}) {
  return {
    ...createEmptyNode('AI'),
    nodeKey: 'exec',
    name: '代码实现',
    stage: '开发',
    promptsText: '实现功能',
    dependsOn: ['review'],
    agentConfig: { acpServerType: 'opencode', modeId: '', modelId: '', initNewWorktree: false },
    ...patch,
  }
}

function humanNode(patch: Record<string, unknown> = {}) {
  return {
    ...createEmptyNode('HUMAN'),
    nodeKey: 'review',
    name: '评审',
    stage: '验收',
    ...patch,
  }
}

const SESSION_BEHAVIOR_KEYS = [
  'reworkSessionBehavior',
  'reworkCompactOriginalContext',
  'resumeSessionBehavior',
  'resumeCompactOriginalContext',
] as const

describe('toNodeInput / toConfiguredNodeInput 会话行为提交口径（T-SB-WEB3）', () => {
  it('AI 节点携带 4 字段，新会话时 compact 恒为 false', () => {
    const node = aiNode({
      reworkSessionBehavior: 'NEW_SESSION',
      // 非法组合：UI 已复位，这里断言提交侧兜底强制 false
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    })

    const templateInput = toNodeInput(node)
    expect(templateInput).toMatchObject({
      nodeKey: 'exec',
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    })

    const configuredInput = toConfiguredNodeInput(node)
    expect(configuredInput).toMatchObject({
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    })
  })

  it('AI 节点缺省会话行为提交为服务端现状默认值', () => {
    const input = toNodeInput(aiNode())
    expect(input).toMatchObject({
      reworkSessionBehavior: 'ORIGINAL_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'NEW_SESSION',
      resumeCompactOriginalContext: false,
    })
  })

  it.each(['HUMAN', 'FLAG'] as const)('%s 节点提交的报文不含会话行为键', (type) => {
    const node = {
      ...createEmptyNode(type),
      nodeKey: 'gate',
      name: '闸门',
      stage: '验收',
    }
    for (const input of [toNodeInput(node), toConfiguredNodeInput(node)]) {
      for (const key of SESSION_BEHAVIOR_KEYS) {
        expect(input).not.toHaveProperty(key)
      }
    }
  })
})

describe('configuredNodeToEditable / templateNodeToEditable 会话行为归一', () => {
  function configuredNode(
    patch: Partial<ConfiguredWorkflowNodeData> = {},
  ): ConfiguredWorkflowNodeData {
    return {
      nodeKey: 'exec',
      type: 'AI',
      name: '代码实现',
      description: null,
      stage: '开发',
      prompts: ['实现功能'],
      artifactTitles: null,
      dependsOn: ['review'],
      requiresWorktree: false,
      linkUpstreamPullRequest: false,
      agentConfig: {
        acpServerType: 'opencode',
        modeId: null,
        modelId: null,
        initNewWorktree: false,
      },
      sortOrder: null,
      ...patch,
    } as ConfiguredWorkflowNodeData
  }

  it('缺失字段（存量行）归一为默认值', () => {
    expect(configuredNodeToEditable(configuredNode())).toMatchObject(emptySessionBehavior())
  })

  it('显式值原样保留', () => {
    const editable = configuredNodeToEditable(
      configuredNode({
        reworkSessionBehavior: 'NEW_SESSION',
        reworkCompactOriginalContext: false,
        resumeSessionBehavior: 'ORIGINAL_SESSION',
        resumeCompactOriginalContext: true,
      }),
    )
    expect(editable).toMatchObject({
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    })
  })

  it('新会话 + compact=true 的脏数据在读取侧被归一为 false', () => {
    expect(
      normalizeSessionBehavior({
        reworkSessionBehavior: 'NEW_SESSION',
        reworkCompactOriginalContext: true,
        resumeSessionBehavior: 'NEW_SESSION',
        resumeCompactOriginalContext: true,
      }),
    ).toEqual({
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'NEW_SESSION',
      resumeCompactOriginalContext: false,
    })
  })

  it('模板节点读取走同一归一（含 HUMAN/FLAG 的 null）', () => {
    const editable = templateNodeToEditable({
      nodeKey: 'review',
      type: 'HUMAN',
      name: '评审',
      description: null,
      stage: '验收',
      prompts: null,
      artifactTitles: null,
      dependsOn: [],
      requiresWorktree: false,
      reworkSessionBehavior: null,
      reworkCompactOriginalContext: null,
      resumeSessionBehavior: null,
      resumeCompactOriginalContext: null,
    })
    expect(editable).toMatchObject(emptySessionBehavior())
  })
})

describe('validateTemplateNodes / validateConfiguredNodes 压缩勾选前置校验', () => {
  it('返工时=新会话时开启压缩被拒绝', () => {
    const nodes = [
      humanNode(),
      aiNode({
        reworkSessionBehavior: 'NEW_SESSION',
        reworkCompactOriginalContext: true,
      }),
    ]
    const errors = validateTemplateNodes(nodes).join('\n')
    expect(errors).toContain('「返工时」为「新会话」时不可开启「压缩原始上下文」')
  })

  it('打回后=新会话时开启压缩被拒绝（已配置节点同样覆盖）', () => {
    const nodes = [
      humanNode(),
      aiNode({
        resumeSessionBehavior: 'NEW_SESSION',
        resumeCompactOriginalContext: true,
      }),
    ]
    expect(validateConfiguredNodes(nodes).join('\n')).toContain(
      '「打回后」为「新会话」时不可开启「压缩原始上下文」',
    )
  })

  it('原始会话 + 压缩勾选合法', () => {
    const nodes = [
      humanNode(),
      aiNode({
        reworkSessionBehavior: 'ORIGINAL_SESSION',
        reworkCompactOriginalContext: true,
        resumeSessionBehavior: 'ORIGINAL_SESSION',
        resumeCompactOriginalContext: true,
      }),
    ]
    expect(validateTemplateNodes(nodes)).toEqual([])
    expect(validateConfiguredNodes(nodes)).toEqual([])
  })
})

describe('EditableNode._uid 稳定标识与提交剔除（T-WFN1~2）', () => {
  it('T-WFN1 createEmptyNode / 两种转换均生成唯一 _uid', () => {
    const nodes = [
      createEmptyNode('HUMAN'),
      createEmptyNode('AI'),
      templateNodeToEditable({
        nodeKey: 'review',
        type: 'HUMAN',
        name: '评审',
        description: null,
        stage: '验收',
        prompts: null,
        artifactTitles: null,
        dependsOn: [],
        requiresWorktree: false,
      }),
    ]
    const uids = nodes.map((node) => node._uid)
    expect(uids.every((uid) => typeof uid === 'string' && uid.length > 0)).toBe(true)
    expect(new Set(uids).size).toBe(uids.length)
  })

  it('T-WFN1 crypto.randomUUID 缺失时回退 uid-<n>', async () => {
    const { vi } = await import('vitest')
    const realCrypto = globalThis.crypto
    vi.stubGlobal('crypto', {})
    try {
      const { createNodeUid } = await import('../template-validation')
      const first = createNodeUid()
      const second = createNodeUid()
      expect(first).toMatch(/^uid-\d+$/)
      expect(second).toMatch(/^uid-\d+$/)
      expect(first).not.toBe(second)
    } finally {
      vi.stubGlobal('crypto', realCrypto)
    }
  })

  it('T-WFN2 提交载荷不包含 _uid，既有字段逐字保留', () => {
    const node = aiNode({ _uid: 'ui-only-uid' })
    expect(toNodeInput(node)).not.toHaveProperty('_uid')
    expect(toConfiguredNodeInput(node)).not.toHaveProperty('_uid')
    expect(toConfiguredNodeInput(node)).toMatchObject({
      nodeKey: 'exec',
      name: '代码实现',
      stage: '开发',
      dependsOn: ['review'],
      agentConfig: {
        acpServerType: 'opencode',
        modeId: null,
        modelId: null,
        initNewWorktree: false,
      },
    })
  })
})

describe('applyAgentConfigBatch 批量应用（T-WFN3）', () => {
  function fixture() {
    return [
      humanNode(),
      aiNode({ nodeKey: 'a1', name: 'AI 一', promptsText: '保留提示词', _uid: 'u-1' }),
      aiNode({
        nodeKey: 'a2',
        name: 'AI 二',
        _uid: 'u-2',
        agentConfig: { acpServerType: '', modeId: '', modelId: '', initNewWorktree: true },
      }),
    ]
  }

  it('只改 AI 节点、保留其它字段与 initNewWorktree，且不可变', () => {
    const nodes = fixture()
    const selection = { acpServerType: 'kimi_code', modeId: 'm1', modelId: 'mod1' }
    const result = applyAgentConfigBatch(nodes, selection)

    expect(result.affectedCount).toBe(2)
    expect(result.nodes).not.toBe(nodes)
    expect(result.nodes[0]).toBe(nodes[0])
    expect(result.nodes[1].name).toBe('AI 一')
    expect(result.nodes[1].promptsText).toBe('保留提示词')
    expect(result.nodes[1].dependsOn).toEqual(['review'])
    expect(result.nodes[1].agentConfig).toEqual({
      acpServerType: 'kimi_code',
      modeId: 'm1',
      modelId: 'mod1',
      initNewWorktree: false,
    })
    expect(result.nodes[2].agentConfig?.initNewWorktree).toBe(true)
    // 原数组未被修改
    expect(nodes[1].agentConfig?.acpServerType).toBe('opencode')
  })

  it('onlyUnconfigured 只补空，已配置节点不覆盖', () => {
    const nodes = fixture()
    const result = applyAgentConfigBatch(
      nodes,
      { acpServerType: 'cursor', modeId: '', modelId: '' },
      { onlyUnconfigured: true },
    )
    expect(result.affectedCount).toBe(1)
    expect(result.nodes[1].agentConfig?.acpServerType).toBe('opencode')
    expect(result.nodes[2].agentConfig?.acpServerType).toBe('cursor')
  })

  it('无未配置目标 / 未选 Harness 时不产生修改', () => {
    const nodes = [humanNode(), aiNode()]
    const noTarget = applyAgentConfigBatch(nodes, {
      acpServerType: 'cursor',
      modeId: '',
      modelId: '',
    }, { onlyUnconfigured: true })
    expect(noTarget.affectedCount).toBe(0)
    expect(noTarget.nodes).toBe(nodes)

    const noHarness = applyAgentConfigBatch(nodes, {
      acpServerType: '',
      modeId: '',
      modelId: '',
    })
    expect(noHarness.affectedCount).toBe(0)
    expect(noHarness.nodes).toBe(nodes)
  })
})

describe('summarizeNodes 摘要（T-WFN4~5）', () => {
  it('T-WFN4 统计类型、Harness 分组、Worktree 需求与阻断优先顺序', () => {
    const nodes = [
      humanNode(),
      aiNode({
        nodeKey: 'a1',
        name: '方案',
        agentConfig: { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: true },
        requiresWorktree: true,
      }),
      aiNode({
        nodeKey: 'a2',
        name: '实现',
        agentConfig: { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: false },
      }),
      {
        ...createEmptyNode('FLAG'),
        nodeKey: 'flag',
        name: '闸门',
        stage: '验收',
      },
    ]

    const summary = summarizeNodes(nodes, {
      name: '实例',
      hasWorkingDirectory: true,
      availableServerTypes: ['opencode'],
      isGitRepo: true,
    })
    expect(summary.total).toBe(4)
    expect(summary.byType).toEqual({ HUMAN: 1, AI: 2, FLAG: 1 })
    expect(summary.harnessGroups).toEqual([
      { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', count: 2 },
    ])
    expect(summary.missingHarness).toEqual([])
    expect(summary.unavailableHarness).toEqual([])
    expect(summary.worktreeRequired).toEqual(['方案'])
    expect(summary.blockedReason).toBeNull()

    // 阻断优先级：名称 → 工作区 → 缺 Harness → 不可用 → 非 Git 需 Worktree
    expect(summarizeNodes(nodes, { name: ' ', hasWorkingDirectory: false }).blockedReason).toBe('实例名称不能为空')
    expect(summarizeNodes(nodes, { name: '实例', hasWorkingDirectory: false }).blockedReason).toBe('请选择一个工作目录')
    const missing = summarizeNodes(
      [humanNode(), aiNode({ agentConfig: { acpServerType: '', modeId: '', modelId: '', initNewWorktree: false } })],
      { name: '实例', hasWorkingDirectory: true },
    )
    expect(missing.blockedReason).toContain('缺少 Harness')
    const unavailable = summarizeNodes(nodes, {
      name: '实例',
      hasWorkingDirectory: true,
      availableServerTypes: ['cursor'],
    })
    expect(unavailable.blockedReason).toContain('不可用')
    expect(summarizeNodes(nodes, { name: '实例', hasWorkingDirectory: true, isGitRepo: false }).blockedReason).toBe(
      '当前工作目录不支持 Git，无法实例化需要 Worktree 的工作流',
    )
  })

  it('T-WFN5 legacy agentConfig=null 显示未配置且不伪造摘要；模板摘要提示不含 Agent 配置', () => {
    const nodes = [
      humanNode(),
      aiNode({ name: '未配置节点', agentConfig: null }),
    ]
    const summary = summarizeNodes(nodes)
    expect(summary.missingHarness).toEqual(['未配置节点'])
    expect(summary.harnessGroups).toEqual([])
    expect(agentConfigSummary(nodes[1])).toBe('未配置')

    const configured = aiNode({
      agentConfig: { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: false },
    })
    expect(agentConfigSummary(configured)).toBe('opencode · code · gpt-5')
  })
})

describe('summarizeNodes 能力清单空态（T-WFN4b）', () => {
  it('能力清单已返回但为空时给出阻断原因；加载中不误报', () => {
    const nodes = [humanNode()]
    expect(
      summarizeNodes(nodes, {
        name: '实例',
        hasWorkingDirectory: true,
        availableServerTypes: [],
        capabilitiesLoaded: true,
      }).blockedReason,
    ).toBe('当前控制器暂无可用 Harness')

    expect(
      summarizeNodes(nodes, {
        name: '实例',
        hasWorkingDirectory: true,
        availableServerTypes: [],
        capabilitiesLoaded: false,
      }).blockedReason,
    ).toBeNull()
  })
})

describe('validateTemplateNodesDetailed 错误定位信息', () => {
  it('节点级错误携带 nodeIndex，图级错误允许缺省', () => {
    const nodes = [humanNode(), aiNode({ promptsText: '' })]
    const issues = validateTemplateNodesDetailed(nodes)
    const promptIssue = issues.find((issue) => issue.message.includes('至少需要一条提示词'))
    expect(promptIssue?.nodeIndex).toBe(1)
    expect(issues.map((issue) => issue.message)).toEqual(validateTemplateNodes(nodes))

    const noFirst = validateTemplateNodesDetailed([
      { ...humanNode(), dependsOn: ['missing'] },
    ])
    expect(noFirst.some((issue) => issue.message.includes('必须有一个首节点'))).toBe(true)
  })

  it('重复节点标识定位到后出现的节点', () => {
    const nodes = [
      humanNode({ nodeKey: 'same' }),
      aiNode({ nodeKey: 'same', dependsOn: [] }),
    ]
    const issues = validateTemplateNodesDetailed(nodes)
    expect(issues.find((issue) => issue.message.includes('重复'))?.nodeIndex).toBe(1)
  })
})
