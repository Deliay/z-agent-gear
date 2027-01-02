import { describe, it, expect } from 'vitest';
import { print } from 'graphql';
import { HOME_OVERVIEW } from '../home';
import {
  CLOUD_HOST_CAPABILITIES,
  CLOUD_HOST_FIELDS,
  CLOUD_HOST_STOP_IMPACT,
  CLOUD_HOST_WORKLOAD_CATALOG,
  CLOUD_HOST_WORKLOADS,
  GET_CONTROLLERS,
  MY_CLOUD_HOSTS,
} from '../queries';
import {
  CREATE_CLOUD_HOST,
  DELETE_CLOUD_HOST,
  RESPOND_HARNESS_LOGIN,
  STOP_CLOUD_HOST,
} from '../mutations';

describe('云容器 GraphQL 文档（T-AW15）', () => {
  it('T-WEB-HOME1 HOME_OVERVIEW 选择集不含归档字段、含三分支', () => {
    const document = print(HOME_OVERVIEW);

    expect(document).not.toContain('archivedSessions');
    expect(document).not.toContain('archivedWorkflowInstances');
    expect(document).toContain('configuredWorkflows');
    expect(document).toContain('workflowTemplates');
    expect(document).toContain('workspaceContext');
    expect(document).toContain('myWorkspaces');
    expect(document).toContain('myTenants');
    expect(document).toContain('sessionTotalCount');
  });

  it('HOME_OVERVIEW.sessions 含 runtimeKind/botId 且不注入 Bot 聚合查询', () => {
    const document = print(HOME_OVERVIEW);
    const sessionsBlock = document.slice(document.indexOf('sessions {'), document.indexOf('sessionTotalCount'));
    expect(sessionsBlock).toContain('runtimeKind');
    expect(sessionsBlock).toContain('botId');
    for (const field of ['protocolMode', 'terminalTakeoverActive', 'tuiAttachAvailable', 'cliAttentionActive', 'cliAttentionMessage']) {
      expect(sessionsBlock).toContain(field);
    }
    expect(document).not.toContain('botToolGroups');
    expect(document).not.toContain('workspaceBotMemory');
    expect(document).not.toContain('projectBotMemory');
    expect(document).not.toContain('bots(');
  });

  it('HOME_OVERVIEW.controllers 包含 cloudHost 及状态字段', () => {
    const document = print(HOME_OVERVIEW);

    expect(document).toContain('cloudHost');
    expect(document).toContain('fragment CloudHostFields on CloudHost');
    for (const field of [
      'status',
      'harnessTypes',
      'defaultSessionId',
      'activeSessionCount',
      'failureReason',
      'deletedAt',
    ]) {
      expect(document).toContain(field);
    }
  });

  it('GET_CONTROLLERS 包含 cloudHost', () => {
    expect(print(GET_CONTROLLERS)).toContain('cloudHost');
  });

  it('云容器查询字段与契约一致', () => {
    expect(print(CLOUD_HOST_CAPABILITIES)).toContain('supportedHarnesses');
    const capabilities = print(CLOUD_HOST_CAPABILITIES);
    const harnessOptionsBlock = capabilities.slice(
      capabilities.indexOf('harnessOptions'),
      capabilities.indexOf('containerOptions'),
    );
    expect(harnessOptionsBlock).toContain('containerKey');
    expect(print(MY_CLOUD_HOSTS)).toContain('myCloudHosts');
    expect(print(CLOUD_HOST_STOP_IMPACT)).toContain('sessionsWillBeLost');
  });

  it('云容器 mutation 变量与契约一致', () => {
    expect(print(CREATE_CLOUD_HOST)).toContain('createCloudHost(input: $input)');
    expect(print(STOP_CLOUD_HOST)).toContain(
      'stopCloudHost(id: $id, force: $force, archiveStorage: $archiveStorage)',
    );
    expect(print(DELETE_CLOUD_HOST)).toContain('deleteCloudHost(id: $id)');
  });

  it('T-WEB-DEP2 工作负载查询选择可读依赖且创建变更返回基础镜像字段', () => {
    for (const document of [CLOUD_HOST_WORKLOADS, CLOUD_HOST_WORKLOAD_CATALOG]) {
      const printed = print(document);
      expect(printed).toMatch(
        /dependsOnWorkloads\s*\{\s*workloadId\s+name\s+displayName\s+workloadKind\s*\}/,
      );
      expect(printed).toContain('dependsOnWorkloadIds');
    }
    const createDocument = print(CREATE_CLOUD_HOST);
    expect(createDocument).toContain('containerKey');
    expect(createDocument).toContain('containerDisplayName');
    const fieldsDocument = print(CLOUD_HOST_FIELDS);
    expect(fieldsDocument).toContain('containerKey');
    expect(fieldsDocument).toContain('containerDisplayName');
  });

  it('HOME_OVERVIEW.configuredWorkflows 包含 preferredIsolationMode', () => {
    const document = print(HOME_OVERVIEW);
    expect(document).toContain('preferredIsolationMode');
    expect(document).toContain('configuredWorkflows');
  });

  it('HOME_OVERVIEW.todos 携带 harnessLoginData 全部字段', () => {
    const document = print(HOME_OVERVIEW);

    expect(document).toContain('harnessLoginData');
    for (const field of ['requestId', 'controllerId', 'serverType', 'trigger', 'url', 'userCode', 'expiresAt']) {
      expect(document).toContain(field);
    }
  });

  it('HOME_OVERVIEW 聚合含终端能力与 CLI 关注字段（15s 单次轮询）', () => {
    const document = print(HOME_OVERVIEW);
    const controllersBlock = document.slice(document.indexOf('controllers {'), document.indexOf('sessions {'));
    expect(controllersBlock).toContain('ptyAvailable');
    expect(controllersBlock).toContain('ptyFeatures');
    expect(controllersBlock).toContain('tuiAttach');
    expect(controllersBlock).toContain('ptyCliHook');
    const todosBlock = document.slice(document.indexOf('todos {'), document.indexOf('unreadTodoCount'));
    expect(todosBlock).toContain('cliAttentionData');
    expect(todosBlock).toContain('attentionSeq');
  });

  it('RESPOND_HARNESS_LOGIN 与契约一致', () => {
    const document = print(RESPOND_HARNESS_LOGIN);

    expect(document).toContain('respondHarnessLogin(requestId: $requestId, action: $action)');
  });
});
