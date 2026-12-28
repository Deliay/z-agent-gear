import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Workbench from '../Workbench';
import { destroyPreviewStore, getPreviewStore } from '../../../../stores/preview';

const mounting = vi.hoisted(() => ({ mounts: 0, instances: new Map<string, number>() }));

vi.mock('../../preview/PreviewPane', () => ({
  PreviewTabContent: ({ tab, hidden, active }: { tab: { id: string; kind: string }; hidden?: boolean; active?: boolean }) => {
    useEffect(() => {
      mounting.mounts += 1;
      mounting.instances.set(tab.id, (mounting.instances.get(tab.id) ?? 0) + 1);
      return () => {
        const current = mounting.instances.get(tab.id) ?? 0;
        mounting.instances.set(tab.id, current - 1);
      };
    }, [tab.id]);
    return (
      <div data-testid={`wc-${tab.id}`} data-hidden={hidden} data-active={active}>
        {tab.kind}
      </div>
    );
  },
}));

function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.dispatchEvent(new Event('resize'));
}

describe('Workbench 多窗格工作台视图（F8）', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    mounting.mounts = 0;
    mounting.instances.clear();
    destroyPreviewStore('wb-s');
    setWidth(1440);
  });
  afterEach(() => {
    destroyPreviewStore('wb-s');
  });

  it('渲染窗格/标签栏/预设/分隔条，预设切换不丢标签且内容实例不卸载', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    expect(await screen.findByTestId('preview-pane')).toBeInTheDocument();
    expect(screen.getByTestId('preview-tab')).toHaveTextContent('Git 变更');
    expect(await screen.findByTestId('wc-tab-git')).toBeInTheDocument();
    expect(mounting.instances.get('tab-git')).toBe(1);

    // 应用「前端调试」预设：双窗格、垂直拆分、分隔条，标签保留
    fireEvent.click(screen.getByTestId('workbench-preset-frontend'));
    expect(screen.getByTestId('workbench-panes')).toHaveAttribute('data-split-direction', 'vertical');
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);
    const separator = screen.getByTestId('workbench-preview-separator');
    expect(separator).toHaveAttribute('role', 'separator');
    expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
    expect(screen.getByTestId('wc-tab-git')).toBeInTheDocument();
    expect(mounting.instances.get('tab-git')).toBe(1);

    // Review 预设 -> 水平拆分
    fireEvent.click(screen.getByTestId('workbench-preset-review'));
    expect(screen.getByTestId('workbench-panes')).toHaveAttribute('data-split-direction', 'horizontal');
    expect(screen.getByTestId('workbench-preview-separator')).toHaveAttribute('aria-orientation', 'vertical');

    // focus 预设：预览收起但标签继续保活
    fireEvent.click(screen.getByTestId('workbench-preset-focus'));
    expect(screen.getByTestId('workbench-collapsed')).toBeInTheDocument();
    expect(screen.getByTestId('workbench').getAttribute('data-show-preview')).toBe('false');
    expect(mounting.instances.get('tab-git')).toBe(1);
    expect(mounting.mounts).toBe(1);

    // 回到编码预设：标签仍在
    fireEvent.click(screen.getByTestId('workbench-preset-coding'));
    expect(screen.getByTestId('workbench').getAttribute('data-show-preview')).toBe('true');
    expect(screen.getByTestId('wc-tab-git')).toBeInTheDocument();
    expect(mounting.instances.get('tab-git')).toBe(1);
  });

  it('标签右键菜单：向右拆分/向下拆分（最多 2 窗格提示）、移动到另一窗格、关闭标签', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'src/a.ts', pinned: true });
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    expect(await screen.findByTestId('wc-tab-git')).toBeInTheDocument();

    // 右键文件标签 -> 向右拆分
    const fileTab = screen.getAllByTestId('preview-tab').find((tab) => tab.getAttribute('data-tab-kind') === 'file')!;
    fireEvent.contextMenu(fileTab, { clientX: 20, clientY: 20 });
    expect(screen.getByTestId('workbench-tab-context-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('workbench-context-split-right'));
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);
    expect(screen.getByTestId('workbench-panes')).toHaveAttribute('data-split-direction', 'horizontal');

    // 第二个窗格中标签再次拆分：不创建第 3 个窗格并给明确提示
    const fileTab2 = screen.getAllByTestId('preview-tab').find((tab) => tab.getAttribute('data-tab-kind') === 'file')!;
    fireEvent.contextMenu(fileTab2, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByTestId('workbench-context-split-down'));
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);
    expect(screen.getByTestId('workbench-layout-notice')).toHaveTextContent('最多 2 个预览窗格');
    expect(screen.getByTestId('workbench-panes')).toHaveAttribute('data-split-direction', 'vertical');

    // 右键 -> 移动到另一窗格（源窗格仍有标签，两窗格保留）
    const tabs = screen.getAllByTestId('preview-tab');
    const gitTab = tabs.find((tab) => tab.getAttribute('data-tab-kind') === 'git')!;
    fireEvent.contextMenu(gitTab, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByTestId('workbench-context-move'));
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);
    expect(screen.getAllByTestId('preview-tab')).toHaveLength(2);

    // 右键关闭另一窗格最后一个标签：空窗格自动回收
    const gitTab2 = screen.getAllByTestId('preview-tab').find((tab) => tab.getAttribute('data-tab-kind') === 'git')!;
    fireEvent.contextMenu(gitTab2, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByTestId('workbench-context-close'));
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(1);
    expect(screen.getAllByTestId('preview-tab')).toHaveLength(1);
  });

  it('拖拽标签跨窗格移动；空窗格展示拖拽提示；关闭窗格合并标签', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'a.ts', pinned: true });
    store.openReview('r1');
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    const fileTab = (await screen.findAllByTestId('preview-tab')).find((tab) => tab.getAttribute('data-tab-kind') === 'file')!;
    const transfer = { data: '', effectAllowed: '', setData(_type: string, value: string) { this.data = value; }, getData() { return this.data; } };
    fireEvent.contextMenu(fileTab, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByTestId('workbench-context-split-right'));
    // 切回 pane-1 为活动窗格前先拿到 pane id
    const paneB = store.getSnapshot().panes[1].id;
    const gitTab = screen.getAllByTestId('preview-tab').find((tab) => tab.getAttribute('data-tab-kind') === 'git')!;
    fireEvent.dragStart(gitTab, { dataTransfer: transfer });
    const paneBElement = screen.getByTestId(`workbench-pane-${paneB}`);
    fireEvent.dragOver(paneBElement, { dataTransfer: transfer });
    fireEvent.drop(paneBElement, { dataTransfer: transfer });
    expect(screen.getByTestId(`workbench-pane-${paneB}`).querySelector('[data-tab-kind="git"]')).toBeTruthy();
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);

    // 关闭 B 窗格：标签合并到 A 窗格而非丢失
    fireEvent.click(screen.getByTestId(`workbench-close-pane-${paneB}`));
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(1);
    expect(screen.getAllByTestId('preview-tab')).toHaveLength(3);
  });

  it('分隔条键盘调整 ±5% / Home / End / Enter 重置，双击重置；比例钳制', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'a.ts', pinned: true });
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    fireEvent.contextMenu((await screen.findAllByTestId('preview-tab'))[0], { clientX: 0, clientY: 0 });
    fireEvent.click(screen.getByTestId('workbench-context-split-right'));
    const separator = screen.getByTestId('workbench-preview-separator');
    expect(separator).toHaveAttribute('aria-valuenow', '50');
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(separator).toHaveAttribute('aria-valuenow', '55');
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expect(separator).toHaveAttribute('aria-valuenow', '50');
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(separator).toHaveAttribute('aria-valuenow', '25');
    fireEvent.keyDown(separator, { key: 'End' });
    expect(separator).toHaveAttribute('aria-valuenow', '75');
    fireEvent.keyDown(separator, { key: 'Enter' });
    expect(separator).toHaveAttribute('aria-valuenow', '50');

    const rootSeparator = screen.getByTestId('workbench-root-separator');
    expect(rootSeparator).toHaveAttribute('role', 'separator');
    fireEvent.keyDown(rootSeparator, { key: 'ArrowRight' });
    expect(store.getSnapshot().chatRatio).toBeCloseTo(0.45, 3);
    fireEvent.doubleClick(rootSeparator);
    expect(store.getSnapshot().chatRatio).toBe(0.4);
  });

  it('响应式无损折叠：1100 单预览+窗格切换+提示，800 单栏隐藏编排控件，390 移动形态', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'a.ts', pinned: true });
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    fireEvent.contextMenu((await screen.findAllByTestId('preview-tab'))[0], { clientX: 0, clientY: 0 });
    fireEvent.click(screen.getByTestId('workbench-context-split-right'));

    setWidth(1100);
    await waitFor(() => expect(screen.getByTestId('workbench').getAttribute('data-effective-mode')).toBe('single-preview'));
    expect(screen.getByTestId('workbench-folded-hint')).toHaveTextContent('布局已保留，窗口变宽自动恢复');
    expect(screen.getByTestId('workbench-pane-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('workbench').getAttribute('data-folded')).toBe('true');
    // 折叠不写回布局窗格数
    expect(store.getSnapshot().panes).toHaveLength(2);
    const targetPaneId = store.getSnapshot().panes[1].id;
    fireEvent.click(screen.getByTestId(`workbench-switch-pane-${targetPaneId}`));
    expect(store.getSnapshot().activePaneId).toBe(targetPaneId);

    setWidth(800);
    await waitFor(() => expect(screen.getByTestId('workbench').getAttribute('data-effective-mode')).toBe('single-column'));
    expect(screen.queryByTestId('workbench-presets')).toBeNull();
    expect(screen.queryByTestId('workbench-pane-switcher')).toBeNull();

    setWidth(1440);
    await waitFor(() => expect(screen.getByTestId('workbench').getAttribute('data-effective-mode')).toBe('full'));
    expect(screen.getByTestId('workbench-presets')).toBeInTheDocument();
    expect(screen.getAllByTestId(/workbench-pane-pane-/)).toHaveLength(2);

    setWidth(390);
    await waitFor(() => expect(screen.getByTestId('workbench').getAttribute('data-effective-mode')).toBe('mobile'));
    expect(screen.queryByTestId('workbench-toolbar')).toBeNull();
  });

  it('托管会话仅渲染 review 标签与内容，隐藏非 review 标签/空窗格/预设控件', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'secret.ts', pinned: true });
    store.openTerminal('secret-pty');
    store.openReview('review-1');
    render(<Workbench sessionId="wb-s" userId={undefined} hosted onAnnotation={vi.fn()} reviewStatuses={{}} />);
    await waitFor(() => expect(screen.getAllByTestId(/^wc-/).length).toBe(1));
    const tabs = screen.getAllByTestId('preview-tab');
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toHaveAttribute('data-tab-kind', 'review');
    expect(screen.queryByTestId('workbench-presets')).toBeNull();
    expect(screen.queryByTestId('workbench-toolbar')).toBeNull();
    expect(screen.queryByTestId('wc-tab-git')).toBeNull();
    expect(screen.queryByTestId('wc-tab-app')).toBeNull();
    // 非 review 内容不得被 TabContentHost 挂载
    expect(screen.getAllByTestId(/^wc-/)[0]).toHaveTextContent('review');
  });

  it('传入 onApplyPreset 时由父级单点执行 applyPreset（Workbench 不重复套用导致 activePane 漂移）', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    const onApplyPreset = vi.fn();
    render(<Workbench sessionId="wb-s" onApplyPreset={onApplyPreset} onAnnotation={vi.fn()} reviewStatuses={{}} />);
    await screen.findByTestId('wc-tab-git');
    fireEvent.click(screen.getByTestId('workbench-preset-frontend'));
    expect(onApplyPreset).toHaveBeenCalledTimes(1);
    expect(onApplyPreset).toHaveBeenCalledWith('frontend');
    expect(store.getSnapshot().panes).toHaveLength(1);
    expect(store.getSnapshot().presetId).toBeNull();
  });

  it('标签键盘菜单：ContextMenu 打开聚焦首项、ArrowDown 移动、Esc 关闭并恢复焦点', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    await screen.findByTestId('wc-tab-git');
    const tabButton = screen.getByTestId('preview-tab').querySelector('button')!;
    expect(tabButton).toHaveAttribute('aria-haspopup', 'menu');
    tabButton.focus();
    fireEvent.keyDown(tabButton, { key: 'ContextMenu' });
    const splitRight = await screen.findByTestId('workbench-context-split-right');
    await waitFor(() => expect(splitRight).toHaveFocus());
    fireEvent.keyDown(splitRight, { key: 'ArrowDown' });
    expect(screen.getByTestId('workbench-context-split-down')).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId('workbench-context-split-down'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('workbench-tab-context-menu')).toBeNull());
    expect(tabButton).toHaveFocus();
  });

  it('拖拽取消/外部空 dataTransfer 不移动旧标签，拖拽态清理', async () => {
    const store = getPreviewStore('wb-s');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'a.ts', pinned: true });
    const fileId = store.getSnapshot().tabs.find((tab) => tab.kind === 'file')!.id;
    store.splitTab(fileId, 'right');
    const paneA = store.getSnapshot().panes[0].id;
    const paneB = store.getSnapshot().panes[1].id;
    render(<Workbench sessionId="wb-s" onAnnotation={vi.fn()} reviewStatuses={{}} />);
    const gitTab = (await screen.findAllByTestId('preview-tab')).find((tab) => tab.getAttribute('data-tab-kind') === 'git')!;
    const transfer = { data: '', setData(_t: string, v: string) { this.data = v; }, getData() { return this.data; } };
    fireEvent.dragStart(gitTab, { dataTransfer: transfer });
    fireEvent.dragEnd(gitTab);
    const paneBEl = screen.getByTestId(`workbench-pane-${paneB}`);
    fireEvent.dragOver(paneBEl, { dataTransfer: { getData: () => '' } });
    fireEvent.drop(paneBEl, { dataTransfer: { getData: () => '' } });
    expect(screen.getByTestId(`workbench-pane-${paneA}`).querySelector('[data-tab-kind="git"]')).toBeTruthy();
    expect(screen.getByTestId(`workbench-pane-${paneB}`).querySelector('[data-tab-kind="git"]')).toBeNull();
    expect(screen.getByTestId(`workbench-pane-${paneB}`)).not.toHaveAttribute('data-drop-target');
  });

});
