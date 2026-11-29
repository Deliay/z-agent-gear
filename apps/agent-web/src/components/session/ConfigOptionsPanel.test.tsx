import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfigOptionsPanel from './ConfigOptionsPanel';
import type { SessionConfigOptionData } from '../../graphql/types';

function booleanOption(currentValue: string): SessionConfigOptionData {
  return {
    id: 'flag',
    name: 'Flag',
    description: null,
    category: 'general',
    type: 'boolean',
    currentValue,
    options: [],
  } as unknown as SessionConfigOptionData;
}

describe('ConfigOptionsPanel boolean 校验与失败提示（T-CFG8~9）', () => {
  it('T-CFG8 布尔开关仅提交 "true"/"false" 字符串', async () => {
    const onSet = vi.fn().mockResolvedValue(undefined);
    render(
      <ConfigOptionsPanel
        configOptions={[booleanOption('false')]}
        status="idling"
        onSetConfigOption={onSet}
      />,
    );

    fireEvent.click(screen.getByRole('switch'));
    expect(onSet).toHaveBeenCalledWith('flag', 'true');
    expect(onSet.mock.calls.every((call) => call[1] === 'true' || call[1] === 'false')).toBe(true);
  });

  it('T-CFG9 失败提示展示 configId/文案，且开关状态以服务端快照真实值为准', () => {
    render(
      <ConfigOptionsPanel
        configOptions={[booleanOption('false')]}
        status="idling"
        onSetConfigOption={vi.fn()}
        configOptionError={{ configId: 'flag', error: 'ACP set-config-option failed' }}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Flag');
    expect(alert.textContent).toContain('ACP set-config-option failed');
    // 状态修正：回读快照 currentValue=false（不因失败乐观更新为 true）
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });
});
