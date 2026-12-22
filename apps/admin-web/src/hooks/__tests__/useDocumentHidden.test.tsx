import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useDocumentHidden } from '@/hooks/useDocumentHidden';

function Probe() {
  const hidden = useDocumentHidden();
  return <div data-testid="hidden">{hidden ? 'hidden' : 'visible'}</div>;
}

const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');

function setDocumentHidden(value: unknown) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => value,
  });
}

describe('useDocumentHidden (T-CCT-HOOK)', () => {
  afterEach(() => {
    if (originalDescriptor) {
      Object.defineProperty(document, 'hidden', originalDescriptor);
    } else {
      delete (document as unknown as Record<string, unknown>).hidden;
    }
  });

  it('T-CCT-HOOK1: initial value follows document.hidden', () => {
    setDocumentHidden(true);
    render(<Probe />);
    expect(screen.getByTestId('hidden').textContent).toBe('hidden');
  });

  it('T-CCT-HOOK2: updates on visibilitychange', () => {
    setDocumentHidden(false);
    render(<Probe />);
    expect(screen.getByTestId('hidden').textContent).toBe('visible');

    setDocumentHidden(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('hidden').textContent).toBe('hidden');

    setDocumentHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('hidden').textContent).toBe('visible');
  });

  it('T-CCT-HOOK3: removes the visibilitychange listener on unmount', () => {
    setDocumentHidden(false);
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const { unmount } = render(<Probe />);

    const addedCall = addSpy.mock.calls.find(([type]) => type === 'visibilitychange');
    expect(addedCall).toBeDefined();
    const handler = addedCall?.[1];
    expect(handler).toBeTypeOf('function');

    unmount();

    expect(removeSpy).toHaveBeenCalledWith('visibilitychange', handler);
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('T-CCT-HOOK4: falls back to visible when document.hidden is missing or non-boolean', () => {
    setDocumentHidden(undefined);
    const { unmount } = render(<Probe />);
    expect(screen.getByTestId('hidden').textContent).toBe('visible');
    unmount();

    setDocumentHidden('true');
    render(<Probe />);
    expect(screen.getByTestId('hidden').textContent).toBe('visible');
  });
});
