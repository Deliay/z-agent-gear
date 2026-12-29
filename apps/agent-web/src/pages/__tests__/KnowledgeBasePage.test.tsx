import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { print } from 'graphql';
import KnowledgeBasePage from '../KnowledgeBasePage';
import type {
  KnowledgeBaseData,
  KnowledgeBaseDocumentData,
  KnowledgeBaseTreeItemData,
} from '@/graphql/knowledge-base';

const mockUseQuery = vi.fn();
const mockUseMutation = vi.fn();
const mockMutate = vi.fn();
const mockNavigate = vi.fn();
const router = vi.hoisted(() => ({
  params: { kbId: 'kb-1', '*': 'guides/setup' } as Record<string, string | undefined>,
  search: new URLSearchParams(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('react-router-dom', () => ({
  useParams: () => router.params,
  useSearchParams: () => [router.search, vi.fn()],
  useNavigate: () => mockNavigate,
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function makeKb(overrides: Partial<KnowledgeBaseData['myAccess']> = {}): KnowledgeBaseData {
  return {
    id: 'kb-1',
    name: '开发规范',
    permissionMode: 'FULL_ACCESS',
    global: false,
    myAccess: {
      canRead: true,
      canCreate: true,
      canUpdate: true,
      canDelete: true,
      canManage: true,
      ...overrides,
    },
    createdAt: '',
    updatedAt: '',
  };
}

function makeTree(kb = makeKb()): KnowledgeBaseTreeItemData[] {
  return [
    {
      knowledgeBase: kb,
      documents: [
        { path: '/guides/setup', title: '环境搭建', tags: [], description: '', updatedAt: '' },
      ],
    },
  ];
}

const DOC: KnowledgeBaseDocumentData = {
  path: '/guides/setup',
  title: '环境搭建',
  tags: ['入门'],
  description: '上手指南',
  content: '文档正文',
  createdByName: 'alice',
  updatedByName: 'bob',
  createdAt: '',
  updatedAt: '',
};

function mockQueries(options: {
  tree?: KnowledgeBaseTreeItemData[];
  document?: KnowledgeBaseDocumentData | null;
  treeLoading?: boolean;
  documentLoading?: boolean;
}) {
  mockUseQuery.mockImplementation((document: unknown) => {
    const operation = print(document as never);
    if (operation.includes('GetKnowledgeBaseTree')) {
      return {
        data: options.treeLoading ? undefined : { knowledgeBaseTree: options.tree ?? makeTree() },
        loading: options.treeLoading ?? false,
      };
    }
    if (operation.includes('GetKnowledgeBaseDocument')) {
      return {
        data:
          options.documentLoading || options.document === undefined
            ? undefined
            : { knowledgeBaseDocument: options.document },
        loading: options.documentLoading ?? false,
      };
    }
    return { data: undefined, loading: false };
  });
}

describe('KnowledgeBasePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    router.params = { kbId: 'kb-1', '*': 'guides/setup' };
    router.search = new URLSearchParams();
    mockUseMutation.mockReturnValue([mockMutate, { loading: false }]);
    mockMutate.mockResolvedValue({ data: {} });
  });

  it('预览模式渲染文档，地址参数解析为文档路径', () => {
    mockQueries({ tree: makeTree(), document: DOC });
    render(<KnowledgeBasePage />);

    expect(screen.getByTestId('knowledge-base-title')).toHaveTextContent('环境搭建');
    expect(screen.getByTestId('knowledge-base-breadcrumb')).toHaveTextContent('guides');
  });

  it('文档不存在/不可见：统一提示且不渲染正文', () => {
    mockQueries({ tree: makeTree(), document: null });
    render(<KnowledgeBasePage />);

    expect(screen.getByText('文档不存在或你没有访问权限')).toBeInTheDocument();
    expect(screen.queryByTestId('knowledge-base-content')).not.toBeInTheDocument();
  });

  it('知识库不可见：不泄露知识库内容', () => {
    mockQueries({ tree: [], document: DOC });
    render(<KnowledgeBasePage />);

    expect(screen.getByText('知识库不存在或你没有访问权限')).toBeInTheDocument();
    expect(screen.queryByTestId('knowledge-base-preview')).not.toBeInTheDocument();
  });

  it('?edit=1 且无更新权限时不进入编辑', () => {
    router.search = new URLSearchParams('edit=1');
    mockQueries({ tree: makeTree(makeKb({ canCreate: false, canUpdate: false })), document: DOC });
    render(<KnowledgeBasePage />);

    expect(screen.getByText('没有编辑该文档的权限')).toBeInTheDocument();
    expect(screen.queryByTestId('knowledge-base-editor')).not.toBeInTheDocument();
  });

  it('?edit=1 等正文加载完成后进入编辑器', () => {
    router.search = new URLSearchParams('edit=1');
    mockQueries({ tree: makeTree(), document: DOC });
    const { rerender } = render(<KnowledgeBasePage />);
    expect(screen.getByTestId('knowledge-base-editor')).toBeInTheDocument();
    expect(screen.getByLabelText('内容')).toHaveValue('文档正文');

    // 正文未到达前不渲染编辑器（避免空表单初始化吞内容）
    mockQueries({ tree: makeTree(), document: undefined, documentLoading: true });
    rerender(<KnowledgeBasePage />);
    expect(screen.queryByTestId('knowledge-base-editor')).not.toBeInTheDocument();
    expect(screen.getByText('加载中…')).toBeInTheDocument();
  });

  it('repo: id 走只读分支：front matter 表格 + 无编辑/删除/历史，?edit=1 忽略（T-KB-PREVIEW）', () => {
    router.params = { kbId: 'repo:ws-1:zag:a-base', '*': 'guides/git' };
    router.search = new URLSearchParams('edit=1');
    mockUseQuery.mockImplementation((document: unknown) => {
      const operation = print(document as never);
      if (operation.includes('GetRepoKnowledgeBaseDocument')) {
        return {
          data: {
            repoKnowledgeBaseDocument: {
              path: '/guides/git',
              title: 'Git 规范',
              content: '---\ncustom: 自定义\n---\n# 正文',
            },
          },
          loading: false,
        };
      }
      if (operation.includes('GetRepoKnowledgeBases')) {
        return {
          data: {
            repoKnowledgeBases: [
              {
                id: 'repo:ws-1:zag:a-base',
                name: '甲库',
                description: '',
                source: 'ZAG',
                folder: 'a-base',
                workspaceId: 'ws-1',
                cloudHostId: 'h1',
                cloudHostName: '云容器一',
                valid: true,
                errors: [],
                documentCount: 1,
                truncated: false,
              },
            ],
          },
          loading: false,
        };
      }
      return { data: undefined, loading: false };
    });

    render(<KnowledgeBasePage />);

    expect(screen.getByTestId('knowledge-base-title')).toHaveTextContent('Git 规范');
    expect(screen.getByTestId('repo-kb-breadcrumb')).toHaveTextContent('甲库');
    expect(screen.getByTestId('repo-kb-front-matter-table')).toHaveTextContent('自定义');
    expect(screen.getByTestId('repo-kb-readonly-notice')).toHaveTextContent('只读来源');
    // 预览排版：max-w-3xl 靠左（不使用 mx-auto），min-w-0 防横向溢出
    const prose = screen.getByTestId('repo-knowledge-base-preview').querySelector('.max-w-3xl');
    expect(prose).not.toBeNull();
    expect(prose?.className).toContain('min-w-0');
    expect(prose?.className).not.toContain('mx-auto');
    expect(screen.queryByTestId('knowledge-base-editor')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑文档' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除文档' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '历史版本' })).not.toBeInTheDocument();
  });

  it('repo document === null → 不可访问提示且不泄露内容', () => {
    router.params = { kbId: 'repo:ws-1:zag:a-base', '*': 'missing' };
    mockUseQuery.mockImplementation((document: unknown) => {
      const operation = print(document as never);
      if (operation.includes('GetRepoKnowledgeBaseDocument')) {
        return { data: { repoKnowledgeBaseDocument: null }, loading: false };
      }
      return { data: undefined, loading: false };
    });

    render(<KnowledgeBasePage />);

    expect(screen.getByTestId('repo-kb-unavailable')).toHaveTextContent('知识库不存在或不可访问');
    expect(screen.queryByTestId('repo-knowledge-base-preview')).not.toBeInTheDocument();
  });

  it('畸形 repo: id 直接进入不可访问分支（不停留在加载中，R2）', () => {
    router.params = { kbId: 'repo:broken', '*': 'a' };
    mockUseQuery.mockImplementation(() => ({ data: undefined, loading: false }));

    render(<KnowledgeBasePage />);

    expect(screen.getByTestId('repo-kb-unavailable')).toHaveTextContent('知识库不存在或不可访问');
    expect(screen.queryByText('加载中…')).not.toBeInTheDocument();
  });

  it('移动端（<768px）访问 ?edit=1 时展示桌面端编辑提示而非编辑器', () => {
    const prevWidth = window.innerWidth;
    window.innerWidth = 375;
    router.params = { kbId: 'kb-1', '*': 'guides/setup' };
    router.search = new URLSearchParams('edit=1');
    mockUseQuery.mockImplementation((doc: { definitions?: unknown[] }) => {
      const text = print(doc as never);
      if (text.includes('knowledgeBaseTree')) {
        return {
          data: {
            knowledgeBaseTree: [
              { knowledgeBase: makeKb(), documents: [] } as KnowledgeBaseTreeItemData,
            ],
          },
          loading: false,
        };
      }
      return {
        data: {
          knowledgeBaseDocument: {
            path: '/guides/setup',
            title: '环境搭建',
            tags: [],
            description: '',
            content: '正文',
            createdByName: 'alice',
            createdAt: '2026-11-01T00:00:00Z',
            updatedByName: 'alice',
            updatedAt: '2026-11-01T00:00:00Z',
          } satisfies KnowledgeBaseDocumentData,
        },
        loading: false,
      };
    });

    try {
      render(<KnowledgeBasePage />);
      expect(screen.getByTestId('knowledge-base-mobile-desktop-only')).toHaveTextContent(
        '请在桌面端编辑文档',
      );
      expect(screen.queryByTestId('knowledge-base-editor')).not.toBeInTheDocument();
    } finally {
      window.innerWidth = prevWidth;
    }
  });

  it('ZAG_BOTS 仓库知识库只读说明突出项目 Bot 管理且无编辑入口', () => {
    router.params = { kbId: 'repo:wd-1:zag-bots:ops-bot', '*': 'SOUL.md' };
    mockUseQuery.mockImplementation((document: unknown) => {
      const operation = print(document as never);
      if (operation.includes('GetRepoKnowledgeBaseDocument')) {
        return {
          data: {
            repoKnowledgeBaseDocument: {
              path: '/SOUL.md',
              title: 'SOUL.md',
              content: '# 人设',
            },
          },
          loading: false,
        };
      }
      if (operation.includes('GetRepoKnowledgeBases')) {
        return {
          data: {
            repoKnowledgeBases: [
              {
                id: 'repo:wd-1:zag-bots:ops-bot',
                name: 'ops-bot',
                description: '',
                source: 'ZAG_BOTS',
                folder: 'ops-bot',
                workingDirectoryId: 'wd-1',
                valid: true,
                errors: [],
                documentCount: 2,
                truncated: false,
              },
            ],
          },
          loading: false,
        };
      }
      return { data: undefined, loading: false };
    });

    render(<KnowledgeBasePage />);
    expect(screen.getByTestId('repo-kb-readonly-notice')).toHaveTextContent('项目 Bot');
    expect(screen.getByTestId('repo-kb-readonly-notice')).toHaveTextContent('.zag/bots/');
    expect(screen.getByTestId('repo-kb-breadcrumb')).toHaveTextContent('.zag/bots');
    expect(screen.queryByTestId('knowledge-base-editor')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑文档' })).not.toBeInTheDocument();
  });
});
