import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ConfigOptionsPanel from '../ConfigOptionsPanel';
import type { SessionConfigOptionData } from '../../../graphql/types';

function renderPanel(configOptions: SessionConfigOptionData[], status = 'idling') {
  const onSetConfigOption = vi.fn().mockResolvedValue(undefined);
  const utils = render(
    <ConfigOptionsPanel
      configOptions={configOptions}
      status={status}
      onSetConfigOption={onSetConfigOption}
    />,
  );
  return { onSetConfigOption, ...utils };
}

const boolOption: SessionConfigOptionData = {
  id: 'auto_save',
  name: 'Auto Save',
  type: 'boolean',
  currentValue: 'false',
};

const selectOption: SessionConfigOptionData = {
  id: 'thought_level',
  name: 'Thought Level',
  type: 'select',
  currentValue: 'low',
  options: [
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' },
  ],
};

describe('ConfigOptionsPanel', () => {
  it('should toggle a boolean option via switch', async () => {
    const { onSetConfigOption } = renderPanel([boolOption]);

    fireEvent.click(screen.getByRole('switch'));

    await waitFor(() => expect(onSetConfigOption).toHaveBeenCalledWith('auto_save', 'true'));
  });

  it('should set a select option via dropdown', async () => {
    const { onSetConfigOption } = renderPanel([selectOption]);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'high' } });

    await waitFor(() => expect(onSetConfigOption).toHaveBeenCalledWith('thought_level', 'high'));
  });

  it('should disable controls when session is not idling', () => {
    renderPanel([boolOption, selectOption], 'running');

    expect(screen.getByRole('switch')).toHaveProperty('disabled', true);
    expect(screen.getByRole('combobox')).toHaveProperty('disabled', true);
  });

  it('should render nothing when config options are empty', () => {
    const { container } = renderPanel([]);

    expect(container.firstChild).toBeNull();
  });

  it('should group options by category with group headers', () => {
    renderPanel([
      { ...boolOption, category: 'model_config' },
      { ...selectOption, category: 'thought_level' },
    ]);

    expect(screen.getByText('model_config')).toBeDefined();
    expect(screen.getByText('thought_level')).toBeDefined();
    expect(screen.getByText('Auto Save')).toBeDefined();
    expect(screen.getByText('Thought Level')).toBeDefined();
  });

  it('should group uncategorized options under 其他', () => {
    renderPanel([
      { ...boolOption, category: 'model_config' },
      selectOption,
    ]);

    expect(screen.getByText('其他')).toBeDefined();
  });

  it('should filter out mode and model category options', () => {
    renderPanel([
      { id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'code', options: [{ value: 'code' }] },
      { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'm1', options: [{ value: 'm1' }] },
      boolOption,
    ]);

    expect(screen.queryByText('Mode')).toBeNull();
    expect(screen.queryByText('Model')).toBeNull();
    expect(screen.getByText('Auto Save')).toBeDefined();
  });

  it('should render nothing when only mode/model options exist', () => {
    const { container } = renderPanel([
      { id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'code', options: [{ value: 'code' }] },
    ]);

    expect(container.firstChild).toBeNull();
  });
});

describe('ConfigOptionsPanel - 能力门控', () => {
  it('T-W12: config.boolean unsupported 时布尔项禁用，select 项不受影响', () => {
    render(
      <ConfigOptionsPanel
        configOptions={[boolOption, selectOption]}
        status="idling"
        onSetConfigOption={vi.fn().mockResolvedValue(undefined)}
        booleanBlocked
      />,
    );

    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(false);
  });
});

describe('ConfigOptionsPanel - speed 分类（T-SXPW-SPD）', () => {
  const speedOption: SessionConfigOptionData = {
    id: 'speed',
    name: '速度',
    type: 'select',
    category: 'speed',
    currentValue: 'standard',
    options: [
      { value: 'fast', name: '快速' },
      { value: 'standard', name: '标准' },
    ],
  };

  it('速度分组独立置顶并展示中文文案与图标', () => {
    const { container } = renderPanel([
      { ...boolOption, category: 'model_config' },
      speedOption,
    ]);

    const groups = container.querySelectorAll('[data-testid^="config-group-"]');
    expect(groups[0].getAttribute('data-testid')).toBe('config-group-speed');
    expect(screen.getAllByText('速度').length).toBeGreaterThan(0);
    expect(groups[0].querySelector('svg')).not.toBeNull();
  });

  it('仅存在速度配置项时仍展示分组标题', () => {
    renderPanel([speedOption]);

    expect(screen.getAllByText('速度').length).toBeGreaterThan(0);
  });

  it('切换速度档位时展示保存中反馈', async () => {
    let resolveSave: () => void = () => {};
    const onSetConfigOption = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => { resolveSave = resolve; }),
    );
    render(
      <ConfigOptionsPanel
        configOptions={[speedOption]}
        status="idling"
        onSetConfigOption={onSetConfigOption}
      />,
    );

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fast' } });
    await waitFor(() => expect(onSetConfigOption).toHaveBeenCalledWith('speed', 'fast'));
    expect(screen.getByTestId('config-option-saving')).toBeDefined();

    resolveSave();
    await waitFor(() => expect(screen.queryByTestId('config-option-saving')).toBeNull());
  });

  it('未知类别归入「其他」分组', () => {
    renderPanel([
      { ...boolOption, category: 'model_config' },
      { ...selectOption, category: 'experimental_v2' },
    ]);

    expect(screen.getByText('其他')).toBeDefined();
    expect(screen.queryByText('experimental_v2')).toBeNull();
  });

  it('速度切换失败展示内联错误（既有回读链路不受影响）', () => {
    render(
      <ConfigOptionsPanel
        configOptions={[speedOption]}
        status="idling"
        onSetConfigOption={vi.fn().mockResolvedValue(undefined)}
        configOptionError={{ configId: 'speed', error: 'Agent 拒绝该档位' }}
      />,
    );

    expect(screen.getByTestId('config-option-error').textContent).toContain('Agent 拒绝该档位');
  });
});

describe('ConfigOptionsPanel - 原生选择器生命周期（onPickerActiveChange）', () => {
  const selectOption: SessionConfigOptionData = {
    id: 'thought_level',
    name: 'Thought Level',
    type: 'select',
    currentValue: 'low',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  };

  it('T-CSC-CFG1 pointerdown/focus 上报 active，change/blur/窗口聚焦返回释放', async () => {
    const onPickerActiveChange = vi.fn();
    render(
      <ConfigOptionsPanel
        configOptions={[selectOption]}
        status="idling"
        onSetConfigOption={vi.fn().mockResolvedValue(undefined)}
        onPickerActiveChange={onPickerActiveChange}
      />,
    );
    const select = screen.getByRole('combobox');

    fireEvent.pointerDown(select);
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.blur(select);
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(false);

    fireEvent.focus(select);
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(select, { target: { value: 'high' } });
    await waitFor(() => expect(onPickerActiveChange).toHaveBeenLastCalledWith(false));

    fireEvent.pointerDown(select);
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent(window, new Event('focus'));
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(false);
  });

  it('T-CSC-CFG2 卸载时若选择器仍活动则清理上报 false', () => {
    const onPickerActiveChange = vi.fn();
    const { unmount } = render(
      <ConfigOptionsPanel
        configOptions={[selectOption]}
        status="idling"
        onSetConfigOption={vi.fn().mockResolvedValue(undefined)}
        onPickerActiveChange={onPickerActiveChange}
      />,
    );
    const select = screen.getByRole('combobox');
    fireEvent.pointerDown(select);
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onPickerActiveChange).toHaveBeenLastCalledWith(false);
  });
});
