import { describe, it, expect } from 'vitest'
import { print } from 'graphql'
import {
  CONFIGURE_REPO_WORKFLOW,
  CONFIGURE_WORKFLOW,
  CREATE_WORKFLOW_FROM_ISSUE,
  GET_CONFIGURED_WORKFLOWS,
  GET_WORKFLOW_INSTANCE,
  GET_WORKFLOW_TEMPLATES,
  INSTANTIATE_WORKFLOW,
  SET_WORKFLOW_ADDITIONAL_PROMPT,
  REMOVE_WORKFLOW_ADDITIONAL_PROMPT,
  UPDATE_CONFIGURED_WORKFLOW,
  FAIL_WORKFLOW_NODE,
  RESTART_NODE,
  UPDATE_WORKFLOW_NODE,
} from '../workflow'
import {
  GET_CONTROLLERS,
  GET_CONTROLLER_WORKFLOW_CONCURRENCY,
} from '../queries'
import { SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS } from '../mutations'
import { HOME_OVERVIEW } from '../home'

describe('工作流 PR 联动 GraphQL 文档', () => {
  it('GET_WORKFLOW_INSTANCE 选择 additionalPrompts 与 pullRequestLinks', () => {
    const document = print(GET_WORKFLOW_INSTANCE)
    expect(document).toContain('additionalPrompts')
    expect(document).toContain('pullRequestLinks')
    for (const field of [
      'pullRequestId',
      'prUrl',
      'nodeId',
      'nodeName',
      'registeredAt',
      'checkRunUrl',
      'lastSyncedCommitSha',
      'lastSyncAt',
      'lastSyncError',
    ]) {
      expect(document).toContain(field)
    }
    expect(document).toContain('linkUpstreamPullRequest')
  })

  it('模板/已配置节点查询包含联动字段', () => {
    expect(print(GET_WORKFLOW_TEMPLATES)).toContain('linkUpstreamPullRequest')
    expect(print(GET_CONFIGURED_WORKFLOWS)).toContain('linkUpstreamPullRequest')
  })

  it('模板/已配置/实例节点查询包含会话行为 4 字段', () => {
    for (const document of [
      print(GET_WORKFLOW_TEMPLATES),
      print(GET_CONFIGURED_WORKFLOWS),
      print(GET_WORKFLOW_INSTANCE),
    ]) {
      for (const field of [
        'reworkSessionBehavior',
        'reworkCompactOriginalContext',
        'resumeSessionBehavior',
        'resumeCompactOriginalContext',
      ]) {
        expect(document).toContain(field)
      }
    }
  })

  it('追加提示词 mutation 与契约一致', () => {
    expect(print(SET_WORKFLOW_ADDITIONAL_PROMPT)).toContain(
      'setWorkflowAdditionalPrompt(instanceId: $instanceId, key: $key, value: $value)',
    )
    expect(print(REMOVE_WORKFLOW_ADDITIONAL_PROMPT)).toContain(
      'removeWorkflowAdditionalPrompt(instanceId: $instanceId, key: $key)',
    )
  })

  it('已配置工作流查询与 mutation 选择 preferredIsolationMode', () => {
    for (const document of [
      GET_CONFIGURED_WORKFLOWS,
      CONFIGURE_WORKFLOW,
      CONFIGURE_REPO_WORKFLOW,
      UPDATE_CONFIGURED_WORKFLOW,
    ]) {
      expect(print(document)).toContain('preferredIsolationMode')
    }
  })

  it('GET_WORKFLOW_INSTANCE 与节点 mutation 选择 queuedAt/queuePosition', () => {
    const instanceDoc = print(GET_WORKFLOW_INSTANCE)
    expect(instanceDoc).toContain('queuedAt')
    expect(instanceDoc).toContain('queuePosition')
    for (const doc of [UPDATE_WORKFLOW_NODE, FAIL_WORKFLOW_NODE, RESTART_NODE]) {
      expect(print(doc)).toContain('queuedAt')
      expect(print(doc)).toContain('queuePosition')
    }
  })

  it('GET_WORKFLOW_INSTANCE 选择 prefilledInput；CREATE_WORKFLOW_FROM_ISSUE 使用 CreateWorkflowFromIssueInput', () => {
    expect(print(GET_WORKFLOW_INSTANCE)).toContain('prefilledInput')
    const createDoc = print(CREATE_WORKFLOW_FROM_ISSUE)
    expect(createDoc).toContain('mutation CreateWorkflowFromIssue($input: CreateWorkflowFromIssueInput!)')
    expect(createDoc).toContain('createWorkflowFromIssue(input: $input)')
    expect(createDoc).toContain('id')
    expect(createDoc).toContain('name')
    expect(createDoc).toContain('workingDirectoryId')
    expect(createDoc).toContain('currentNodeNames')
    const instantiateDoc = print(INSTANTIATE_WORKFLOW)
    expect(instantiateDoc).toContain('instantiateWorkflow(input: $input)')
    expect(instantiateDoc).not.toContain('createWorkflowFromIssue')
  })

  it('控制器并发 query/mutation 选择最小字段集且不注入共享列表查询', () => {
    const queryDoc = print(GET_CONTROLLER_WORKFLOW_CONCURRENCY)
    expect(queryDoc).toContain('controller(id: $controllerId)')
    for (const field of [
      'status',
      'maxConcurrentWorkflows',
      'workflowConcurrency',
      'activeWorkflowCount',
      'queuedWorkflowCount',
      'slotsAvailable',
      'workflowInstanceId',
      'workflowInstanceName',
      'queuedAt',
      'position',
    ]) {
      expect(queryDoc).toContain(field)
    }
    const mutationDoc = print(SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS)
    expect(mutationDoc).toContain('setControllerMaxConcurrentWorkflows(')
    expect(mutationDoc).toContain('controllerId: $controllerId')
    expect(mutationDoc).toContain('maxConcurrentWorkflows: $maxConcurrentWorkflows')
    expect(mutationDoc).toContain('maxConcurrentWorkflows')
    expect(mutationDoc).toContain('workflowConcurrency')

    for (const sharedDoc of [print(GET_CONTROLLERS), print(HOME_OVERVIEW)]) {
      expect(sharedDoc).not.toContain('maxConcurrentWorkflows')
      expect(sharedDoc).not.toContain('workflowConcurrency')
    }
  })
})
