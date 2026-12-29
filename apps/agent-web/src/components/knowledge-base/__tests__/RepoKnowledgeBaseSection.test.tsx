import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RepoKnowledgeBaseSection from '../RepoKnowledgeBaseSection';
import type {
  RepoKnowledgeBaseData,
  RepoKnowledgeBaseHostData,
  RepoKnowledgeBaseNodeData,
} from '@/graphql/knowledge-base';

const mockNavigate = vi.fn();
const mockEvict = vi.fn();
const mockRefetchBases = vi.fn();
const mockClientQuery = vi.fn();
const mockToastError = vi.fn();

interface QueryResult {
  data?: unknown;
  loading?: boolean;
  error?: unknown;
  refetch?: ReturnType<typeof vi.fn>;
}

const queryResults: Record<string, QueryResult> = {};
const queryCalls: string[] = [];
const queryOptions: Record<string, unknown> = {};

const mockUseQuery = vi.fn((query: unknown, options?: unknown) => {
  const name =
    (query as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name
      ?.value ?? 'unknown';
  queryCalls.push(name);
  queryOptions[name] = options;
  const result = queryResults[name] ?? {};
  return {
    data: result.data,
    loading: result.loading ?? false,
    error: result.error,
    refetch: result.refetch ?? vi.fn(),
  };
});

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...(args as [unknown])),
  useApolloClient: () => ({ cache: { evict: mockEvict }, query: mockClientQuery }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: (...args: unknown[]) => mockToastError(...args) },
}));

function host(overrides: Partial<RepoKnowledgeBaseHostData> = {}): RepoKnowledgeBaseHostData {
  return {
    controllerId: 'h1',
    controllerName: '云容器一',
    controllerType: 'cloud',
    cloudHostId: 'h1',
    cloudHostName: '云容器一',
    workingDirectoryId: 'ws-1',
    workingDirectoryName: '',
    scanSupported: true,
    ...overrides,
  };
}

function kb(overrides: Partial<RepoKnowledgeBaseData> = {}): RepoKnowledgeBaseData {
  return {
    id: 'repo:ws-1:zag:a-base',
    name: '甲库',
    description: '',
    source: 'ZAG',
    folder: 'a-base',
    workingDirectoryId: 'ws-1',
    controllerId: 'h1',
    controllerName: '云容器一',
    cloudHostId: 'h1',
    cloudHostName: '云容器一',
    valid: true,
    errors: [],
    documentCount: 2,
    truncated: false,
    ...overrides,
  };
}

function nodes(list: RepoKnowledgeBaseNodeData[]): RepoKnowledgeBaseNodeData[] {
  return list;
}

function setup(_hosts: RepoKnowledgeBaseHostData[]) {
  queryCalls.length = 0;
  queryResults.GetRepoKnowledgeBases = {
    data: { repoKnowledgeBases: [kb()] },
    refetch: mockRefetchBases,
  };
}

function renderSection(hosts: RepoKnowledgeBaseHostData[] = [host()]) {
  return render(
    <RepoKnowledgeBaseSection hosts={hosts} loading={false} error={undefined} onRetry={vi.fn()} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(queryResults)) delete queryResults[key];
  mockRefetchBases.mockResolvedValue({});
  mockClientQuery.mockResolvedValue({ data: { repoKnowledgeBases: [kb()] } });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('RepoKnowledgeBaseSection（T-RKB-WEB1~6 / T-RKB2-WEB4~5）', () => {
  it('T-KB-VIS: 只读来源标识 / 截断与文件过大标识 / 空态收敛', () => {
    setup([host()]);
    renderSection();

    // 只读来源徽标（仓库知识库整体只读）
    expect(screen.getByTestId('repo-kb-readonly-badge')).toHaveTextContent('只读');

    queryResults.GetRepoKnowledgeBases = {
      data: {
        repoKnowledgeBases: [
          kb({ truncated: true, documentCount: 3 }),
          kb({ id: 'repo:ws-1:docs:b-bad', name: '', folder: 'b-bad', valid: false, errors: ['非法 JSON'], documentCount: 0 }),
        ],
      },
      refetch: mockRefetchBases,
    };
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));

    expect(screen.getByTestId('repo-kb-truncated-badge')).toBeInTheDocument();
    expect(screen.getByTestId('repo-kb-error')).toHaveTextContent('非法 JSON');

    // 文件过大文档：灰显 + 不可点击（error 非空）
    queryResults.GetRepoKnowledgeBaseChildren = {
      data: {
        repoKnowledgeBaseDocumentChildren: nodes([
          { kind: 'DOCUMENT', name: '超大文档', path: '/huge', error: 'file too large' },
        ]),
      },
    };
    fireEvent.click(screen.getByRole('button', { name: /甲库/ }));
    expect(screen.getByTestId('repo-kb-document-error')).toHaveTextContent('文件过大');
    expect(screen.queryByRole('button', { name: /超大文档/ })).toBeNull();
    expect(screen.getByTestId('repo-kb-document-node')).toHaveAttribute('data-unavailable', 'true');
  });

  it('T-RKB-WEB1 hosts 由 props 下发：初始零 bases/children 查询；全部层级默认折叠', () => {
    setup([host()]);
    renderSection();

    expect(screen.getByTestId('repo-knowledge-base-section')).toBeInTheDocument();
    expect(screen.getByText('云容器一')).toBeInTheDocument();
    expect(queryCalls).not.toContain('GetRepoKnowledgeBaseHosts');
    // skip:true 时不发起 bases 请求（hook 调用存在但无网络请求）
    expect(queryOptions.GetRepoKnowledgeBases).toEqual(
      expect.objectContaining({ skip: true }),
    );
    expect(queryCalls).not.toContain('GetRepoKnowledgeBaseChildren');

    const hostButton = screen.getByRole('button', { name: /云容器一/ });
    expect(hostButton).toHaveAttribute('aria-expanded', 'false');
  });

  it('T-RKB-WEB2 scanSupported=false 展示升级提示且不发起 bases 查询；无候选不渲染分组', () => {
    setup([host({ scanSupported: false })]);
    const { rerender } = renderSection([host({ scanSupported: false })]);

    expect(screen.getByTestId('repo-kb-upgrade-hint')).toHaveTextContent(
      '升级云容器工作组件后可加载',
    );
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    expect(queryOptions.GetRepoKnowledgeBases).toEqual(expect.objectContaining({ skip: true }));
    expect(screen.queryByTestId('repo-kb-refresh')).not.toBeInTheDocument();

    rerender(<RepoKnowledgeBaseSection hosts={[]} loading={false} onRetry={vi.fn()} />);
    expect(screen.queryByTestId('repo-knowledge-base-section')).not.toBeInTheDocument();
  });

  it('T-RKB-WEB3 展开云容器才发 bases 查询；来源 Badge/文档数；不合法库灰显 errors[0]；空态', () => {
    setup([host()]);
    queryResults.GetRepoKnowledgeBases = {
      data: {
        repoKnowledgeBases: [
          kb(),
          kb({
            id: 'repo:ws-1:docs:b-bad',
            name: '',
            folder: 'b-bad',
            source: 'DOCS',
            valid: false,
            errors: ['knowledge-base.json 不是合法的 JSON 文件'],
            documentCount: 0,
          }),
          kb({
            id: 'repo:ws-1:docs-root:guides',
            name: '指南库',
            folder: 'guides',
            source: 'DOCS_ROOT',
          }),
        ],
      },
      refetch: mockRefetchBases,
    };
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));

    expect(queryCalls).toContain('GetRepoKnowledgeBases');
    expect(screen.getByText('甲库')).toBeInTheDocument();
    expect(screen.getAllByTestId('repo-kb-source-badge').map((item) => item.textContent)).toEqual([
      'zag',
      'docs',
      'docs/',
    ]);
    expect(screen.getByTestId('repo-kb-error')).toHaveTextContent('不是合法的 JSON 文件');
    expect(screen.getByRole('button', { name: /b-bad/ })).toBeDisabled();

    queryResults.GetRepoKnowledgeBases = { data: { repoKnowledgeBases: [] } };
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    expect(screen.getByText('未检测到仓库知识库')).toBeInTheDocument();
  });

  it('T-RKB-WEB4 展开知识库/目录才发 children 查询；FOLDER 在前；点击文档导航', () => {
    setup([host()]);
    queryResults.GetRepoKnowledgeBaseChildren = {
      data: {
        repoKnowledgeBaseDocumentChildren: nodes([
          { kind: 'FOLDER', name: 'guides', path: '/guides' },
          { kind: 'DOCUMENT', name: '根文档', path: '/root' },
        ]),
      },
    };
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    expect(queryCalls).not.toContain('GetRepoKnowledgeBaseChildren');
    fireEvent.click(screen.getByRole('button', { name: /甲库/ }));

    expect(queryCalls).toContain('GetRepoKnowledgeBaseChildren');
    const folder = screen.getByTestId('repo-kb-folder-node');
    const doc = screen.getByTestId('repo-kb-document-node');
    expect(folder.compareDocumentPosition(doc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByTestId('repo-kb-document-link'));
    expect(mockNavigate).toHaveBeenCalledWith('/knowledge-bases/repo:ws-1:zag:a-base/root');
  });

  it('T-RKB-WEB5 节点级失败态可重试', () => {
    setup([host()]);
    queryResults.GetRepoKnowledgeBaseChildren = { error: new Error('boom') };
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    fireEvent.click(screen.getByRole('button', { name: /甲库/ }));
    expect(screen.getByTestId('repo-kb-retry')).toBeInTheDocument();
  });

  it('T-RKB-WEB6 全层级只读：渲染范围内无「+」与设置齿轮', () => {
    setup([host()]);
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));

    expect(screen.queryByRole('button', { name: /新建|设置/ })).not.toBeInTheDocument();
  });

  it('T-RKB2-WEB4 行尾仅图标刷新：折叠态走 client.query(refresh:true) 并失效子查询', async () => {
    setup([host()]);
    renderSection();

    const refresh = screen.getByTestId('repo-kb-refresh');
    expect(refresh).toHaveAttribute('aria-label', '重新检测');
    expect(refresh).toHaveAttribute('title', '重新检测');
    expect(refresh).toHaveTextContent('');

    fireEvent.click(refresh);
    await waitFor(() => {
      expect(mockClientQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: { workingDirectoryId: 'ws-1', refresh: true },
          fetchPolicy: 'network-only',
        }),
      );
      expect(mockEvict).toHaveBeenCalledWith({ fieldName: 'repoKnowledgeBaseDocumentChildren' });
      expect(mockEvict).toHaveBeenCalledWith({ fieldName: 'repoKnowledgeBaseDocument' });
    });
    // 折叠态刷新不触发（未挂载的）bases refetch
    expect(mockRefetchBases).not.toHaveBeenCalled();
  });

  it('T-RKB2-WEB4b 展开态刷新走 refetch(refresh:true)；刷新中禁用；失败 toast', async () => {
    setup([host()]);
    let resolveRefetch: (value: unknown) => void = () => {};
    mockRefetchBases.mockReturnValue(
      new Promise((resolve) => {
        resolveRefetch = resolve;
      }),
    );
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    const refresh = screen.getByTestId('repo-kb-refresh');
    fireEvent.click(refresh);

    await waitFor(() => {
      expect(mockRefetchBases).toHaveBeenCalledWith({ workingDirectoryId: 'ws-1', refresh: true });
    });
    expect(refresh).toBeDisabled();
    expect(refresh.querySelector('.animate-spin')).toBeTruthy();

    resolveRefetch({});
    await waitFor(() => expect(refresh).not.toBeDisabled());

    mockRefetchBases.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(refresh);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('重新检测失败，请重试'));
  });

  it('T-RKB2-WEB5 truncated 库展示「已截断」；error 文档灰显「文件过大」且无链接', () => {
    setup([host()]);
    queryResults.GetRepoKnowledgeBases = {
      data: { repoKnowledgeBases: [kb({ truncated: true })] },
      refetch: mockRefetchBases,
    };
    queryResults.GetRepoKnowledgeBaseChildren = {
      data: {
        repoKnowledgeBaseDocumentChildren: nodes([
          { kind: 'DOCUMENT', name: '正常文档', path: '/ok' },
          { kind: 'DOCUMENT', name: 'big', path: '/big', error: 'file too large' },
        ]),
      },
    };
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    expect(screen.getByTestId('repo-kb-truncated-badge')).toHaveTextContent('已截断');

    fireEvent.click(screen.getByRole('button', { name: /甲库/ }));
    expect(screen.getByTestId('repo-kb-document-error')).toHaveTextContent('文件过大');
    expect(screen.queryByRole('button', { name: /big/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /正常文档/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/knowledge-bases/repo:ws-1:zag:a-base/ok');
  });

  it('T-LKB-WEB1 本地候选：展示「控制器名 · 工作区名」，同控制器多工作区 key/testid 唯一', () => {
    const localHosts = [
      host({
        controllerId: 'ctrl-l1',
        controllerName: '本地甲',
        controllerType: 'local',
        cloudHostId: 'ctrl-l1',
        cloudHostName: '本地甲',
        workingDirectoryId: 'ws-a',
        workingDirectoryName: '项目甲',
        scanSupported: false,
      }),
      host({
        controllerId: 'ctrl-l1',
        controllerName: '本地甲',
        controllerType: 'local',
        cloudHostId: 'ctrl-l1',
        cloudHostName: '本地甲',
        workingDirectoryId: 'ws-b',
        workingDirectoryName: '项目乙',
        scanSupported: false,
      }),
    ];
    setup(localHosts);
    renderSection(localHosts);

    expect(screen.getByTestId('repo-kb-host-ws-a')).toHaveTextContent('本地甲 · 项目甲');
    expect(screen.getByTestId('repo-kb-host-ws-b')).toHaveTextContent('本地甲 · 项目乙');
    expect(screen.getAllByTestId('repo-kb-upgrade-hint')[0]).toHaveTextContent(
      '升级本地控制器 agent-gear 后可加载',
    );
  });

  it('ZAG_BOTS 来源展示 .zag/bots 只读提示与 bots 徽标', () => {
    setup([host()]);
    queryResults.GetRepoKnowledgeBases = {
      data: {
        repoKnowledgeBases: [
          kb({
            id: 'repo:ws-1:zag-bots:ops-bot',
            name: 'ops-bot',
            source: 'ZAG_BOTS',
            folder: 'ops-bot',
            documentCount: 2,
          }),
        ],
      },
      refetch: mockRefetchBases,
    };
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /云容器一/ }));
    const item = screen.getByTestId('repo-kb-item-repo:ws-1:zag-bots:ops-bot');
    const badge = within(item).getByTestId('repo-kb-source-badge');
    expect(badge).toHaveTextContent('.zag/bots');
    expect(badge).toHaveAttribute('title', '.zag/bots');
    expect(within(item).getByTestId('repo-kb-zag-bots-hint')).toHaveTextContent(
      '内容由项目 Bot 管理，修改请通过 Bot 或 Git',
    );
    expect(within(item).queryByRole('button', { name: /编辑|删除/ })).toBeNull();
  });
});
