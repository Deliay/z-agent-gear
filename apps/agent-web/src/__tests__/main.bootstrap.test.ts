// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pruneExpiredReviewDrafts = vi.fn(() => 2);
const render = vi.fn();
const createRoot = vi.fn(() => ({ render }));

vi.mock('../lib/review-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/review-draft')>();
  return { ...actual, pruneExpiredReviewDrafts };
});
vi.mock('react-dom/client', () => ({ createRoot }));
vi.mock('../lib/api-base', () => ({ resolveApiBase: vi.fn(async () => 'http://api.test') }));
vi.mock('../lib/pwa', () => ({ registerServiceWorker: vi.fn(async () => undefined) }));
vi.mock('../App.tsx', () => ({ default: () => null }));

beforeEach(() => {
  vi.resetModules();
  pruneExpiredReviewDrafts.mockClear();
  createRoot.mockClear();
  render.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
});

describe('main bootstrap · 启动清理接线（T-RVDP42）', () => {
  it('bootstrap 渲染前调用 pruneExpiredReviewDrafts，过期草稿被清理且不阻塞启动', async () => {
    await import('../main');

    await vi.waitFor(() => expect(pruneExpiredReviewDrafts).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(createRoot).toHaveBeenCalled());
    expect(render).toHaveBeenCalled();
    // 启动顺序：先清理草稿，再创建根节点
    expect(pruneExpiredReviewDrafts.mock.invocationCallOrder[0]).toBeLessThan(
      createRoot.mock.invocationCallOrder[0],
    );
  });
});
