import { describe, it, expect, vi, beforeEach } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import PersonalAccessTokenSection from '../PersonalAccessTokenSection';
import type { PersonalAccessTokenData } from '@/graphql/types';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
}));

vi.mock('@/stores/settingsOverview', () => ({
  useSettingsOverview: () => mocks.settings(),
}));

const LONG_NAME = `本机-Claude-Code-${'very-long-token-name-'.repeat(8)}`;
const LONG_PREFIX = `zag_pat_1_${'abcdef0123456789'.repeat(6)}`;

const TOKEN: PersonalAccessTokenData = {
  id: 'pat-long',
  name: LONG_NAME,
  tokenPrefix: LONG_PREFIX,
  workspaceIds: ['ws-1'],
  scopes: ['SESSIONS_READ', 'WORKFLOWS_READ'],
  status: 'ACTIVE',
  expiresAt: '2026-12-31T23:59:59.000Z',
  revokedAt: null,
  lastUsedAt: null,
  createdAt: '2026-12-10T08:00:00.000Z',
};

function sectionElement(): HTMLElement {
  const element = document.querySelector(
    '[data-testid="personal-access-token-section"]',
  ) as HTMLElement | null;
  if (!element) throw new Error('personal access token section not found');
  return element;
}

describe('T-WEBPAT8 访问令牌列表（browser）', () => {
  beforeEach(() => {
    mocks.settings.mockReturnValue({
      data: { personalAccessTokens: [TOKEN] },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    });
  });

  it('375px 窄视口下超长名称/前缀无横向溢出，字号不低于 12px', async () => {
    await setViewport({ width: 375, height: 812 });
    await renderWithProviders(<PersonalAccessTokenSection />);

    await expect.element(page.getByTestId('pat-item-pat-long')).toBeVisible();
    expectNoHorizontalOverflow(sectionElement());
    expectNoHorizontalOverflow(document.documentElement);

    const nameNode = page.getByText(LONG_NAME);
    await expect.element(nameNode).toBeVisible();

    const section = sectionElement();
    const textNodes = section.querySelectorAll('span, p, code');
    for (const node of Array.from(textNodes)) {
      const fontSize = Number.parseFloat(window.getComputedStyle(node).fontSize);
      if (Number.isFinite(fontSize)) expect(fontSize).toBeGreaterThanOrEqual(12);
    }
  });
});
