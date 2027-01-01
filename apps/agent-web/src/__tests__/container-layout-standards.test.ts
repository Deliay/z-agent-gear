import { describe, expect, it } from 'vitest';

const sources = import.meta.glob(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../**/*.d.ts', '!../**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

function source(suffix: string): string {
  const match = Object.entries(sources).find(([path]) => path.endsWith(suffix));
  if (!match) throw new Error(`source not found: ${suffix}`);
  return match[1];
}

describe('container-layout-standards（Issue #945 L1 静态守卫）', () => {
  it('SessionView 不再以 matchMedia(min-width:1024px) 作为左右分屏门控，并接入 useContainerLayout', () => {
    const text = source('/components/session/SessionView.tsx');
    expect(text).not.toContain("matchMedia('(min-width: 1024px)')");
    expect(text).not.toMatch(/min-width:\s*1024px/);
    expect(text).toContain('useContainerLayout');
    expect(text).toContain('data-testid="session-split-root"');
  });

  it('SessionHeader 移除旧 title 固定宽度，标题保留可读最小宽度并弹性截断且按档位条件渲染', () => {
    const text = source('/components/session/SessionHeader.tsx');
    expect(text).not.toContain('md:min-w-[10rem]');
    expect(text).toMatch(/min-w-16 flex-auto truncate/);
    expect(text).toContain('wideMeta');
    expect(text).toContain('wideStatus');
    expect(text).toContain('canInlineAttentionMessage');
    expect(text).not.toContain('md:hidden');
    expect(text).not.toMatch(/className="hidden shrink-0 items-center[^"]*md:flex/);
    expect(text).toContain('resolveSessionHeaderActions');
    expect(text).toContain('SessionHeaderMenu');
    expect(text).toContain('SessionEnvInfoDialog');
  });

  it('工作流顶部栏与节点抽屉头接入容器测量与紧凑化', () => {
    const topBar = source('/components/workflow/WorkflowTopBar.tsx');
    expect(topBar).toContain('useContainerLayout');
    expect(topBar).toContain('workflow-view-toggle-compact');
    expect(topBar).toContain('WorkflowEnvInfoDialog');
    expect(topBar).toContain('min-w-0 flex-1 truncate');
    const sidePanel = source('/components/workflow/SessionSidePanel.tsx');
    expect(sidePanel).toContain('useContainerLayout');
    expect(sidePanel).toContain('session-side-panel-open');
  });

  it('新增代码无直接 console.*、无 visualViewport 第二消费者、无 dangerouslySetInnerHTML', () => {
    const files = [
      '/lib/container-layout.ts',
      '/hooks/useContainerLayout.ts',
      '/lib/session-header-actions.ts',
      '/components/session/SessionHeaderMenu.tsx',
      '/components/session/SessionEnvInfoContent.tsx',
      '/components/session/SessionEnvInfoDialog.tsx',
      '/components/workflow/WorkflowEnvInfoDialog.tsx',
    ];
    for (const file of files) {
      const text = source(file);
      expect(text, `${file} 禁止直接 console.*`).not.toMatch(/\bconsole\.(log|warn|error|info|debug)\(/);
      expect(text, `${file} 禁止 visualViewport`).not.toContain('visualViewport');
      expect(text, `${file} 禁止 dangerouslySetInnerHTML`).not.toContain('dangerouslySetInnerHTML');
    }
  });

  it('菜单动作模型不提供左右分栏/布局预设入口（仅 chat/vertical/live）', () => {
    const actions = source('/lib/session-header-actions.ts');
    expect(actions).not.toContain('split-horizontal');
    expect(actions).not.toContain('preset-coding');
    expect(actions).not.toContain('preset-frontend');
  });
});
