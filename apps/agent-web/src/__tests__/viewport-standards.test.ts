import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_ROOT = existsSync(join(process.cwd(), 'src', 'index.css')) ? process.cwd() : join(process.cwd(), 'apps', 'agent-web');
const SRC_ROOT = join(APP_ROOT, 'src');
const VH_UNIT = ['v', 'h'].join('');
const SCREEN_CLASS_RE = new RegExp(['\\b(?:min-|max-)?h', '-screen\\b'].join(''), 'g');
const STATIC_VH_RE = new RegExp(`\\d+(?:\\.\\d+)?${VH_UNIT}\\b`, 'gi');
const ALLOWED_FALLBACK_LINE = ['--app-viewport-height: 100', VH_UNIT, ';'].join('');

function collectSourceFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'generated') continue;
      result.push(...collectSourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx|css)$/.test(entry)) continue;
    if (entry.endsWith('.d.ts')) continue;
    result.push(full);
  }
  return result;
}

function findForbidden(content: string, file: string): string[] {
  const hits: string[] = [];
  SCREEN_CLASS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCREEN_CLASS_RE.exec(content)) !== null) {
    hits.push(`${file}: ${match[0]}`);
  }
  STATIC_VH_RE.lastIndex = 0;
  while ((match = STATIC_VH_RE.exec(content)) !== null) {
    hits.push(`${file}: ${match[0]}`);
  }
  return hits;
}

describe('viewport height static standards', () => {
  it('全局拦截 screen 家族与所有静态比例视口高度，仅 index.css 保留单条回退', () => {
    const files = collectSourceFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(10);

    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(APP_ROOT, file);
      let content = readFileSync(file, 'utf8');
      if (rel === join('src', 'index.css')) {
        const lines = content.split('\n');
        const allowedCount = lines.filter((line) => line.trim() === ALLOWED_FALLBACK_LINE).length;
        expect(allowedCount, 'index.css must contain exactly one fallback declaration').toBe(1);
        content = lines.filter((line) => line.trim() !== ALLOWED_FALLBACK_LINE).join('\n');
      }
      violations.push(...findForbidden(content, rel));
    }
    expect(violations).toEqual([]);
  });

  it('index.css 通过 @supports 升级动态视口，声明偏移默认值、utility 与限定作用域根锁定', () => {
    const css = readFileSync(join(SRC_ROOT, 'index.css'), 'utf8');
    expect(css).toContain('@supports (height: 100dvh)');
    expect(css).toContain('--app-viewport-offset-top: 0px;');
    expect(css).toContain('h-app-viewport');
    expect(css).toContain('min-h-app-viewport');
    expect(css).toContain('max-h-app-viewport-inset');
    expect(css).toContain('app-viewport-frame');
    expect(css).toContain('app-overlay-frame');
    expect(css).toContain('html.app-shell-scroll-locked');
    expect(css).toContain('env(safe-area-inset-bottom');
    expect(css).toContain('@media (display-mode: standalone)');
    expect(css).toMatch(/@media \(display-mode: standalone\)[\s\S]*\.app-overlay-frame\s*\{[^}]*padding-top:\s*max\(1rem,\s*env\(safe-area-inset-top/);
    expect(css).toMatch(/@media \(display-mode: standalone\)[\s\S]*\.app-viewport-frame\s*\{[^}]*padding-top:\s*env\(safe-area-inset-top/);
    expect(css).not.toMatch(/(?:^|})\s*html\s*\{[^}]*overflow\s*:\s*hidden/is);
    expect(css).not.toMatch(/(?:^|})\s*body\s*\{[^}]*overflow\s*:\s*hidden/is);
    const supportsIndex = css.indexOf('@supports (height: 100dvh)');
    const fallbackIndex = css.indexOf(ALLOWED_FALLBACK_LINE);
    expect(fallbackIndex).toBeGreaterThanOrEqual(0);
    expect(fallbackIndex).toBeLessThan(supportsIndex);
  });

  it('入口 viewport 元信息包含 cover 与 resizes-content', () => {
    const html = readFileSync(join(APP_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('interactive-widget=resizes-content');
  });

  it('DialogContent 位于有效视口帧内且具备动态最大高度、内部滚动与指针透传', () => {
    const dialog = readFileSync(join(SRC_ROOT, 'components', 'ui', 'dialog.tsx'), 'utf8');
    expect(dialog).toContain('data-slot="dialog-frame"');
    expect(dialog).toContain('app-overlay-frame');
    expect(dialog).toContain('pointer-events-none');
    expect(dialog).toContain('pointer-events-auto');
    expect(dialog).toContain('max-h-app-viewport-inset');
    expect(dialog).toContain('max-w-full');
    expect(dialog).not.toContain('max-w-[calc(100%-2rem)]');
    expect(dialog).toContain('data-slot="dialog-close-anchor"');
    expect(dialog).toContain('pr-8');
    expect(dialog).toContain('overflow-y-auto');
    expect(dialog).not.toContain(['fixed top-1', '/2'].join(''));
    expect(dialog).not.toContain(['-translate-y-1', '/2'].join(''));
  });

  it('SheetContent 位于有效视口帧内贴边，不使用相对 Layout Viewport 的旧定位', () => {
    const sheet = readFileSync(join(SRC_ROOT, 'components', 'ui', 'sheet.tsx'), 'utf8');
    expect(sheet).toContain('data-slot="sheet-frame"');
    expect(sheet).toContain('app-viewport-frame');
    expect(sheet).toContain('pointer-events-none');
    expect(sheet).toContain('pointer-events-auto');
    expect(sheet).toContain('h-full');
    expect(sheet).toContain('ml-auto');
    expect(sheet).toContain('pb-[max(1rem,env(safe-area-inset-bottom))]');
    expect(sheet).toContain('data-slot="sheet-close-anchor"');
    expect(sheet).not.toContain('pb-safe');
    expect(sheet).not.toContain('mb-6 ml-auto');
    expect(sheet).not.toContain(['fixed inset', '-y-0'].join(''));
  });

  it('视口同步器与根锁定 hook 存在且唯一消费 visualViewport', () => {
    const sync = readFileSync(join(SRC_ROOT, 'components', 'ViewportHeightSync.tsx'), 'utf8');
    expect(sync).toContain('visualViewport');
    expect(sync).toContain('requestAnimationFrame');
    const lock = readFileSync(join(SRC_ROOT, 'hooks', 'useRootScrollLock.ts'), 'utf8');
    expect(lock).toContain('app-shell-scroll-locked');
  });

  it('T-CSC-L1-1 仅 ViewportHeightSync.tsx 可读写 visualViewport（业务源码无第二消费者）', () => {
    const files = collectSourceFiles(SRC_ROOT).filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        !file.includes(`${join('src', '__tests__')}`) &&
        !file.includes(`${join('src', 'components', '__tests__')}`) &&
        !file.includes(`${join('src', 'lib', '__tests__')}`) &&
        !file.includes(`${join('src', 'hooks', '__tests__')}`) &&
        !/\.(test|browser\.test)\.(ts|tsx)$/.test(file),
    );
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(APP_ROOT, file);
      if (rel === join('src', 'components', 'ViewportHeightSync.tsx')) continue;
      const content = readFileSync(file, 'utf8');
      if (content.includes('visualViewport')) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
    const signalStore = readFileSync(join(SRC_ROOT, 'lib', 'viewport-keyboard-signal.ts'), 'utf8');
    expect(signalStore).not.toContain('visualViewport');
    const signalHook = readFileSync(join(SRC_ROOT, 'hooks', 'useSoftKeyboardSignal.ts'), 'utf8');
    expect(signalHook).not.toContain('visualViewport');
  });

  it('T-CSC-L1-2 业务源码禁止直接 console.*（仅 lib/logger.ts 唯一出口）', () => {
    const files = collectSourceFiles(SRC_ROOT).filter(
      (file) =>
        !/\.(test|browser\.test)\.(ts|tsx)$/.test(file) &&
        !file.includes(`${join('src', '__tests__')}`) &&
        !file.includes(`${join('src', 'test', 'browser')}`),
    );
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(APP_ROOT, file);
      if (rel === join('src', 'lib', 'logger.ts')) continue;
      const content = readFileSync(file, 'utf8');
      if (/\bconsole\.(log|info|warn|error|debug|trace)\s*\(/.test(content)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });
});
