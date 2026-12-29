import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModelSwitcher } from '../ModelSwitcher';

const defaultModels = [
  { id: 'gpt-4', name: 'GPT-4', provider: 'OpenAI' },
  { id: 'claude-3', name: 'Claude 3', provider: 'Anthropic' },
];

describe('ModelSwitcher', () => {
  it('should display current model name', () => {
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
      />,
    );

    expect(screen.getByText('GPT-4')).toBeDefined();
  });

  it('should display "模型" placeholder when no current model', () => {
    render(
      <ModelSwitcher
        currentModelId={null}
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
      />,
    );

    expect(screen.getByText('模型')).toBeDefined();
  });

  it('should be disabled when status is not idling', () => {
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="running"
        onSetModel={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('should be disabled when availableModels list is empty', () => {
    render(
      <ModelSwitcher
        currentModelId={null}
        availableModels={[]}
        status="idling"
        onSetModel={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('should be enabled when status is idling and models exist', () => {
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('should open ModelSelectDialog on click', () => {
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('切换模型')).toBeDefined();
  });
});

describe('ModelSwitcher - 弹窗打开态上报', () => {
  it('onDialogOpenChange 随打开/关闭/卸载清理上报', () => {
    const onDialogOpenChange = vi.fn();
    const { unmount } = render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
        onDialogOpenChange={onDialogOpenChange}
      />,
    );
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button'));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('切换模型')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button'));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe('ModelSwitcher - 能力门控', () => {
  it('T-W9: config.model unsupported 时禁用并显示 detail', () => {
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={vi.fn()}
        blocked
        blockedReason="未声明 configOptions(category=model)"
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('title')).toContain('未声明');
  });

  it('partial/无快照（blocked=false）保持可用', () => {
    const onSetModel = vi.fn();
    render(
      <ModelSwitcher
        currentModelId="gpt-4"
        availableModels={defaultModels}
        status="idling"
        onSetModel={onSetModel}
        blocked={false}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);
  });
});
