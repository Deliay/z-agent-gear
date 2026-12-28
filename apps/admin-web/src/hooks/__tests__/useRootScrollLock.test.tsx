import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { useRootScrollLock } from '../useRootScrollLock';

function Probe({ enabled = true }: { enabled?: boolean }) {
  useRootScrollLock(enabled);
  return <div>probe</div>;
}

afterEach(() => {
  document.documentElement.classList.remove('app-shell-scroll-locked');
  localStorage.clear();
});

describe('useRootScrollLock', () => {
  it('挂载时添加 app-shell-scroll-locked，卸载时移除', () => {
    const { unmount } = render(<Probe />);
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
    unmount();
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(false);
  });

  it('enabled=false 时不添加锁定类且不影响其他 class/localStorage', () => {
    document.documentElement.classList.add('keep-class');
    localStorage.setItem('keep', '1');
    const { unmount } = render(<Probe enabled={false} />);
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(false);
    expect(document.documentElement.classList.contains('keep-class')).toBe(true);
    expect(localStorage.getItem('keep')).toBe('1');
    unmount();
    document.documentElement.classList.remove('keep-class');
  });
});
