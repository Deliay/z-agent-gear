import { describe, expect, it } from 'vitest'
import type { WorkflowInstanceSummaryData, WorkflowNodeSummaryData } from '@/graphql/workflow'
import { instanceFilterBucket } from '../workflow-instance-filter'

function node(overrides: Partial<WorkflowNodeSummaryData> = {}): WorkflowNodeSummaryData {
  return { id: 'n1', name: '节点', type: 'AI', status: 'READY', ...overrides }
}

function instance(overrides: Partial<WorkflowInstanceSummaryData> = {}): WorkflowInstanceSummaryData {
  return {
    id: 'inst-1',
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '实例',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    unavailableReason: null,
    workingDirectory: null,
    controller: null,
    createdAt: '2026-11-27T00:00:00Z',
    updatedAt: '2026-11-27T00:00:00Z',
    nodes: [],
    ...overrides,
  }
}

describe('instanceFilterBucket 四档互斥分桶（T-WFUX3）', () => {
  it('实例不可用优先归入异常（即使同时存在待审批节点）', () => {
    const bucket = instanceFilterBucket(
      instance({
        unavailableReason: 'CONTROLLER_OFFLINE',
        nodes: [node({ type: 'HUMAN', status: 'READY' })],
      }),
    )
    expect(bucket).toBe('abnormal')
  })

  it('FAILED / RETRY_FAILED 节点归入异常', () => {
    expect(instanceFilterBucket(instance({ nodes: [node({ status: 'FAILED' })] }))).toBe('abnormal')
    expect(instanceFilterBucket(instance({ nodes: [node({ status: 'RETRY_FAILED' })] }))).toBe('abnormal')
  })

  it('人类节点 READY 归入待审批，且优先于执行中', () => {
    expect(
      instanceFilterBucket(
        instance({
          nodes: [
            node({ id: 'n1', type: 'AI', status: 'RUNNING' }),
            node({ id: 'n2', type: 'HUMAN', status: 'READY' }),
          ],
        }),
      ),
    ).toBe('pending')
  })

  it('非人类 READY（等待上游）不误判为待审批', () => {
    expect(instanceFilterBucket(instance({ nodes: [node({ type: 'AI', status: 'READY' })] }))).toBe('other')
    expect(instanceFilterBucket(instance({ nodes: [node({ type: 'FLAG', status: 'READY' })] }))).toBe('other')
  })

  it('RUNNING / REWORK / REJECT 节点或 currentNodeNames 归入执行中', () => {
    for (const status of ['RUNNING', 'REWORK', 'REJECT'] as const) {
      expect(instanceFilterBucket(instance({ nodes: [node({ status })] }))).toBe('running')
    }
    expect(instanceFilterBucket(instance({ currentNodeNames: ['代码实现'] }))).toBe('running')
  })

  it('已完成 / 未开始归入其他', () => {
    expect(instanceFilterBucket(instance({ nodes: [node({ status: 'DONE' })] }))).toBe('other')
    expect(instanceFilterBucket(instance({ nodes: [node({ status: 'INITIALIZING' })] }))).toBe('other')
  })

  it('旧数据缺 nodes 时按摘要字段退化，且不推断待审批', () => {
    const legacy = instance({ nodes: undefined })
    expect(instanceFilterBucket({ ...legacy, lastNodeStatus: 'FAILED' })).toBe('abnormal')
    expect(instanceFilterBucket({ ...legacy, lastNodeStatus: 'RETRY_FAILED' })).toBe('abnormal')
    expect(instanceFilterBucket({ ...legacy, currentNodeNames: ['实现'] })).toBe('running')
    expect(instanceFilterBucket({ ...legacy, lastNodeStatus: 'READY' })).toBe('other')
    expect(instanceFilterBucket({ ...legacy, lastNodeStatus: 'QUEUED' })).toBe('running')
  })

  it('QUEUED 节点归入执行中，不归入异常/其他；异常与待审批优先级不变', () => {
    expect(instanceFilterBucket(instance({ nodes: [node({ status: 'QUEUED' })] }))).toBe('running')
    expect(
      instanceFilterBucket(
        instance({
          nodes: [
            node({ id: 'q1', status: 'QUEUED' }),
            node({ id: 'h1', type: 'HUMAN', status: 'READY' }),
          ],
        }),
      ),
    ).toBe('pending')
    expect(
      instanceFilterBucket(
        instance({
          nodes: [node({ id: 'q1', status: 'QUEUED' }), node({ id: 'f1', status: 'FAILED' })],
        }),
      ),
    ).toBe('abnormal')
  })
})
