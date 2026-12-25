import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ProjectBotWarning, {
  PROJECT_BOT_ACK_TEXT,
  PROJECT_BOT_WARNING_TEXT,
} from '../ProjectBotWarning';

describe('ProjectBotWarning', () => {
  it('展示逐字强提示文案与必选确认项，未勾选不可提交', () => {
    const onChange = vi.fn();
    render(<ProjectBotWarning acknowledged={false} onAcknowledgedChange={onChange} />);
    const warning = screen.getByTestId('project-bot-warning');
    expect(warning).toHaveTextContent(PROJECT_BOT_WARNING_TEXT);
    expect(warning).toHaveTextContent(PROJECT_BOT_ACK_TEXT);
    expect(warning).toHaveTextContent('.zag/bots/<slug>/');
    expect(warning).toHaveTextContent('请勿保存密钥或私人敏感信息');
    const checkbox = screen.getByTestId('project-bot-ack');
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('已确认态与只读态（禁用勾选）', () => {
    render(<ProjectBotWarning acknowledged onAcknowledgedChange={vi.fn()} readOnly compact />);
    expect(screen.getByTestId('project-bot-ack')).toBeChecked();
    expect(screen.getByTestId('project-bot-ack')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('project-bot-warning')).toHaveTextContent('只读');
  });

  it('使用语义警告 Token 且无微字号/硬编码色值', () => {
    render(<ProjectBotWarning acknowledged={false} onAcknowledgedChange={vi.fn()} />);
    const warning = screen.getByTestId('project-bot-warning');
    expect(warning.className).toContain('border-warning/30');
    expect(warning.className).toContain('bg-warning/10');
    expect(warning.innerHTML).not.toMatch(/text-\[(?:[1-9]|1[01])px\]/);
    expect(warning.innerHTML).not.toMatch(/bg-(?:red|yellow|amber|gray)-\d/);
  });
});
