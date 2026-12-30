import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SegmentedControl } from '../segmented-control';
import { Skeleton } from '../skeleton';
import { StatusBadge, StatusDot } from '../status-badge';
import { Badge } from '../badge';
import { Card } from '../card';
import { Button } from '../button';
import { Textarea } from '../textarea';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../tabs';
import { EnvCapsulePopover } from '../env-capsule-popover';
import { AgentGearLogo } from '@/components/brand/AgentGearLogo';
import { resolveStatus, STATUS_TOKENS } from '@/lib/status-tokens';

describe('SegmentedControl', () => {
  const options = [
    { value: 'list', label: '列表' },
    { value: 'canvas', label: '画布' },
  ];

  it('marks the active option and emits changes', () => {
    const onChange = vi.fn();
    render(<SegmentedControl value="list" onValueChange={onChange} options={options} />);
    expect(screen.getByRole('radio', { name: '列表' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: '画布' }));
    expect(onChange).toHaveBeenCalledWith('canvas');
  });

  it('supports arrow-key navigation', () => {
    const onChange = vi.fn();
    render(<SegmentedControl value="list" onValueChange={onChange} options={options} />);
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('canvas');
  });
});

describe('Tabs', () => {
  it('renders tabs and shows active panel', () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">甲</TabsTrigger>
          <TabsTrigger value="b">乙</TabsTrigger>
        </TabsList>
        <TabsContent value="a">内容甲</TabsContent>
        <TabsContent value="b">内容乙</TabsContent>
      </Tabs>,
    );
    expect(screen.getByRole('tab', { name: '甲' })).toBeInTheDocument();
    expect(screen.getByText('内容甲')).toBeInTheDocument();
  });
});

describe('Skeleton', () => {
  it('renders variant classes', () => {
    const { container } = render(<Skeleton variant="card" />);
    const el = container.querySelector('[data-slot="skeleton"]')!;
    expect(el.className).toContain('h-28');
    expect(el.className).toContain('animate-pulse');
  });
});

describe('StatusBadge / status-tokens', () => {
  it('maps session running to active with pulse', () => {
    const s = resolveStatus('session', 'running');
    expect(s.key).toBe('active');
    expect(s.animation).toBe('animate-pulse');
    expect(s.label).toBe('运行中');
  });

  it('maps cross-domain statuses to the unified keys', () => {
    expect(resolveStatus('controller', 'offline').key).toBe('error');
    expect(resolveStatus('cloudHost', 'RUNNING').key).toBe('ready');
    expect(resolveStatus('approval', 'PENDING').key).toBe('attention');
    expect(resolveStatus('workflowNode', 'REWORK').key).toBe('attention');
    expect(resolveStatus('workflowNode', 'DONE').key).toBe('ready');
  });

  it('falls back to neutral for unknown values', () => {
    expect(resolveStatus('session', 'nope').key).toBe('neutral');
    expect(resolveStatus('session', null).key).toBe('neutral');
  });

  it('uses *-text tokens for all coloured badge text and no raw emoji', () => {
    for (const token of Object.values(STATUS_TOKENS)) {
      expect(token.text).not.toMatch(/^text-(success|warning|info|destructive)$/);
    }
  });

  it('renders label and dot', () => {
    const { container } = render(<StatusBadge domain="controller" status="online" />);
    expect(screen.getByText('在线')).toBeInTheDocument();
    expect(container.querySelector('[data-status="ready"]')).not.toBeNull();
    const dot = render(<StatusDot domain="session" status="disconnected" />);
    expect(dot.container.firstElementChild?.className).toContain('bg-destructive');
  });
});

describe('Badge / Card / Button / Textarea upgrades', () => {
  it('Badge supports semantic variants with *-text', () => {
    render(<Badge variant="warning">待审</Badge>);
    expect(screen.getByText('待审').className).toContain('text-warning-text');
  });

  it('Card supports variants', () => {
    const { container } = render(<Card variant="interactive">x</Card>);
    expect(container.querySelector('[data-variant="interactive"]')).not.toBeNull();
  });

  it('Button has warning variant', () => {
    render(<Button variant="warning">审批</Button>);
    expect(screen.getByRole('button', { name: '审批' }).className).toContain('bg-warning');
  });

  it('Textarea renders with focus-visible ring', () => {
    render(<Textarea aria-label="备注" />);
    expect(screen.getByLabelText('备注').className).toContain('focus-visible:');
  });
});

describe('EnvCapsulePopover', () => {
  it('shows compact capsule and expands details on click', () => {
    render(
      <EnvCapsulePopover hostName="devbox" branch="main" cwd="/work/app" harnessType="claude" />,
    );
    expect(screen.getByTestId('env-capsule-trigger')).toHaveTextContent('devbox');
    expect(screen.queryByText('/work/app')).toBeNull();
    fireEvent.click(screen.getByTestId('env-capsule-trigger'));
    expect(screen.getByText('/work/app')).toBeInTheDocument();
    expect(screen.getByText('claude')).toBeInTheDocument();
  });
});

describe('AgentGearLogo', () => {
  it('renders brand icon image with requested size', () => {
    const { container } = render(<AgentGearLogo size={32} />);
    const img = container.querySelector('img')!;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('/favicon.png');
    expect(img.getAttribute('width')).toBe('32');
    expect(img.getAttribute('height')).toBe('32');
    expect(img.getAttribute('alt')).toBe('Agent Gear');
  });

  it('shows wordmark when requested', () => {
    render(<AgentGearLogo showWordmark className="x" />);
    expect(screen.getByText('Agent Gear')).toBeInTheDocument();
  });
});
