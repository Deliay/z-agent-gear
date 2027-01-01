import { describe, expect, it, vi } from 'vitest'
import InstantiateWorkflowDialog from '../InstantiateWorkflowDialog'
import ConfigureWorkflowDialog from '../ConfigureWorkflowDialog'
import { HomeOverviewContext } from '@/stores/homeOverview'
import {
  DETECT_GIT_REPO,
  GET_ACP_CAPABILITIES,
  GET_VISIBLE_WORKING_DIRECTORIES,
} from '@/graphql/queries'
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser'

vi.mock('@/hooks/useAcpServerOptions', () => ({
  useAcpServerOptions: () => ({
    modes: [],
    models: [],
    probing: false,
    refreshing: false,
    refresh: vi.fn().mockResolvedValue(true),
  }),
}))

const configuredWorkflow = {
  id: 'cw-1',
  name: '工作流一',
  controllerId: 'ctrl-1',
  preferredIsolationMode: 'SUB_WORKER_PREFERRED',
  sourceTemplateId: null,
  sourceTemplateVersion: null,
  sourceKind: 'PLATFORM',
  sourceRepoPath: null,
  sourceWorkingDirectoryId: null,
  createdBy: 'AI',
  createdAt: '',
  updatedAt: '',
  nodes: [
    {
      nodeKey: 'req',
      type: 'HUMAN',
      name: '需求',
      stage: '需求',
      description: null,
      prompts: null,
      artifactTitles: null,
      dependsOn: [],
      requiresWorktree: false,
      linkUpstreamPullRequest: false,
      agentConfig: null,
      sortOrder: null,
    },
    {
      nodeKey: 'impl',
      type: 'AI',
      name: '超长节点名称'.repeat(12),
      stage: '超长阶段'.repeat(8),
      description: null,
      prompts: ['实现'],
      artifactTitles: null,
      dependsOn: ['req'],
      requiresWorktree: true,
      linkUpstreamPullRequest: false,
      agentConfig: {
        acpServerType: 'opencode',
        modeId: 'a-very-long-mode-identifier-0123456789',
        modelId: 'a-very-long-model-identifier-0123456789',
        initNewWorktree: true,
      },
      sortOrder: null,
    },
  ],
}

const homeValue = {
  data: {
    configuredWorkflows: [configuredWorkflow],
    workflowTemplates: [
      {
        id: 'tpl-ai',
        name: '实现模板',
        description: null,
        version: 1,
        isBuiltin: false,
        createdBy: 'AI',
        createdAt: '',
        updatedAt: '',
        nodes: [
          {
            nodeKey: 'req',
            type: 'HUMAN',
            name: '需求',
            stage: '需求',
            description: null,
            prompts: null,
            artifactTitles: null,
            dependsOn: [],
            requiresWorktree: false,
            linkUpstreamPullRequest: false,
            sortOrder: null,
          },
          {
            nodeKey: 'impl',
            type: 'AI',
            name: '超长节点名称'.repeat(12),
            stage: '超长阶段'.repeat(8),
            description: null,
            prompts: ['实现'],
            artifactTitles: null,
            dependsOn: ['req'],
            requiresWorktree: false,
            linkUpstreamPullRequest: false,
            sortOrder: null,
          },
        ],
      },
    ],
    controllers: [],
    workingDirectories: [],
  },
  loading: false,
  error: undefined,
  refetch: vi.fn().mockResolvedValue(undefined),
}

const mocks = [
  {
    request: { query: GET_VISIBLE_WORKING_DIRECTORIES },
    result: {
      data: {
        visibleWorkingDirectories: [
          {
            id: 'ws-1',
            controllerId: 'ctrl-1',
            name: '研发工作区',
            path: '/repo',
            isEnabled: true,
            isGitRepo: true,
            createdAt: '',
            updatedAt: '',
          },
        ],
      },
    },
  },
  {
    request: { query: DETECT_GIT_REPO, variables: { controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' } },
    result: { data: { detectGitRepo: { isGitRepo: true } } },
  },
  {
    request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-1' } },
    result: { data: { acpCapabilities: [{ type: 'opencode', available: true }] } },
  },
]

describe('InstantiateWorkflowDialog 真实浏览器布局（T-WFB2）', () => {
  it('375px 摘要与高级微调区无横向溢出，高级展开时仅一套批量栏', async () => {
    await setViewport({ width: 375, height: 800 })
    const view = await renderWithProviders(
      <HomeOverviewContext.Provider value={homeValue as never}>
        <InstantiateWorkflowDialog
          open
          onOpenChange={() => {}}
          controllerId="ctrl-1"
          workingDirectoryId="ws-1"
        />
      </HomeOverviewContext.Provider>,
      { mocks },
    )

    await view.getByRole('button', { name: '工作流一' }).click()
    await expect.element(view.getByTestId('instantiate-summary')).toBeVisible()
    await expect.element(view.getByTestId('instantiate-isolation-resolution-hint')).toBeVisible()
    await expect.element(view.getByRole('combobox', { name: '工作目录' })).toBeVisible()
    await expect.element(view.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('研发工作区')
    expectNoHorizontalOverflow()

    await view.getByRole('button', { name: '高级：微调节点配置' }).click()
    await expect.element(view.getByText('批量应用 Agent 配置')).toBeVisible()
    expect(view.getByTestId('batch-agent-config-toolbar').elements()).toHaveLength(1)
    expectNoHorizontalOverflow()

    await view.getByRole('button', { name: '高级：微调节点配置' }).click()
    await expect.element(view.getByRole('button', { name: '立即实例化' })).toBeVisible()
    expectNoHorizontalOverflow()
  })
})

describe('InstantiateWorkflowDialog Issue 模式真实浏览器布局', () => {
  const issueHomeValue = {
    ...homeValue,
    data: {
      ...homeValue.data,
      controllers: [
        {
          id: 'ctrl-1',
          name: '本机在线',
          type: 'local',
          status: 'online',
        },
        {
          id: 'ctrl-offline',
          name: '离线主机',
          type: 'local',
          status: 'offline',
        },
      ],
    },
  }

  it('375px 长 Issue 标题与来源 Issue 说明无横向溢出，控制器/目录/名称默认值正确', async () => {
    await setViewport({ width: 375, height: 800 })
    const view = await renderWithProviders(
      <HomeOverviewContext.Provider value={issueHomeValue as never}>
        <InstantiateWorkflowDialog
          open
          onOpenChange={() => {}}
          issueContext={{
            repoFullName: 'owner/repo',
            issueNumber: 42,
            title: `超长无空格Issue标题${'x'.repeat(180)}`,
          }}
          controllerId="ctrl-1"
          workingDirectoryId="ws-1"
        />
      </HomeOverviewContext.Provider>,
      { mocks },
    )

    await expect.element(view.getByTestId('instantiate-issue-context')).toBeVisible()
    await expect.element(view.getByTestId('instantiate-issue-context')).toHaveTextContent('owner/repo#42')
    await expect.element(view.getByRole('combobox', { name: '控制器' })).toHaveTextContent('本机在线')
    await expect.element(view.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('研发工作区')
    await expect.element(view.getByLabelText('实例名称')).toHaveValue(
      `超长无空格Issue标题${'x'.repeat(180)}`.slice(0, 64),
    )
    expectNoHorizontalOverflow()

    await view.getByRole('button', { name: /从模板实例化/ }).click()
    await expect.element(view.getByRole('button', { name: /实现模板/ })).toBeVisible()
    await view.getByRole('button', { name: /实现模板/ }).click()
    await expect.element(view.getByLabelText('实例名称')).toHaveValue(
      `超长无空格Issue标题${'x'.repeat(180)}`.slice(0, 64),
    )
    expectNoHorizontalOverflow()
  })
})

describe('InstantiateWorkflowDialog 工作目录空态（T-WFB2c）', () => {
  it('无可用工作目录时摘要提示选择工作目录且窄视口无横向溢出', async () => {
    await setViewport({ width: 375, height: 800 })
    const emptyMocks = mocks.map((mock) =>
      mock.request.query === GET_VISIBLE_WORKING_DIRECTORIES
        ? { ...mock, result: { data: { visibleWorkingDirectories: [] } } }
        : mock,
    )
    const view = await renderWithProviders(
      <HomeOverviewContext.Provider value={homeValue as never}>
        <InstantiateWorkflowDialog open onOpenChange={() => {}} controllerId="ctrl-1" />
      </HomeOverviewContext.Provider>,
      { mocks: emptyMocks },
    )

    await view.getByRole('button', { name: '工作流一' }).click()
    await expect.element(view.getByTestId('instantiate-summary')).toHaveTextContent('请选择一个工作目录')
    await expect.element(view.getByRole('combobox', { name: '工作目录' })).toBeVisible()
    expectNoHorizontalOverflow()
  })
})

describe('InstantiateWorkflowDialog 模板第二步阻断态（T-WFB2b）', () => {
  it('375px 下模板第二步展示缺 Harness 原因且无横向溢出', async () => {
    await setViewport({ width: 375, height: 800 })
    const view = await renderWithProviders(
      <HomeOverviewContext.Provider value={homeValue as never}>
        <InstantiateWorkflowDialog
          open
          onOpenChange={() => {}}
          controllerId="ctrl-1"
          workingDirectoryId="ws-1"
        />
      </HomeOverviewContext.Provider>,
      { mocks },
    )

    await view.getByRole('button', { name: /从模板实例化/ }).click()
    await view.getByRole('button', { name: /实现模板/ }).click()
    await view.getByRole('button', { name: '下一步' }).click()

    await expect.element(view.getByTestId('instantiate-blocked-reason')).toBeVisible()
    await expect
      .element(view.getByTestId('instantiate-blocked-reason'))
      .toHaveTextContent('以下 AI 节点缺少 Harness')
    expectNoHorizontalOverflow()
  })
})

describe('工作流优先执行模式窄视口布局（T-WCIP-WEB-B1）', () => {
  it('375px 实例化自动解析说明与编辑弹窗优先模式选择均无横向溢出，且注入覆盖帧后完整落入有效视口帧', async () => {
    await setViewport({ width: 375, height: 800 })
    setAppViewportOverride({ heightPx: 600, offsetTopPx: 40 })

    const homeWithController = {
      ...homeValue,
      data: {
        ...homeValue.data,
        controllers: [
          {
            id: 'ctrl-1',
            name: '云容器',
            type: 'cloud',
            status: 'online',
            resourceScopeCapabilities: {
              supported: true,
              cgroupV2: true,
              dockerProxy: true,
              platform: 'linux',
            },
          },
        ],
      },
    }

    const instantiateView = await renderWithProviders(
      <HomeOverviewContext.Provider value={homeWithController as never}>
        <InstantiateWorkflowDialog
          open
          onOpenChange={() => {}}
          controllerId="ctrl-1"
          workingDirectoryId="ws-1"
        />
      </HomeOverviewContext.Provider>,
      { mocks },
    )

    await instantiateView.getByRole('button', { name: '工作流一' }).click()
    await expect
      .element(instantiateView.getByTestId('instantiate-isolation-resolution-hint'))
      .toBeVisible()
    const instantiateDialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expect(instantiateDialog.className).toContain('max-h-app-viewport-inset')
    expectElementWithinAppViewport(instantiateDialog)
    expectNoHorizontalOverflow()
    instantiateView.unmount()

    const configureView = await renderWithProviders(
      <HomeOverviewContext.Provider value={homeWithController as never}>
        <ConfigureWorkflowDialog
          open
          onOpenChange={() => {}}
          editing={configuredWorkflow as never}
        />
      </HomeOverviewContext.Provider>,
      { mocks },
    )

    await expect.element(configureView.getByTestId('configured-isolation-preference')).toBeVisible()
    await expect
      .element(configureView.getByRole('radio', { name: '普通共享模式' }))
      .toBeVisible()
    const configureDialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expectElementWithinAppViewport(configureDialog)
    expectNoHorizontalOverflow()
  })
})
