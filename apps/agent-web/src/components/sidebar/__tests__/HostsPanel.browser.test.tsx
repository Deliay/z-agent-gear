import { describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import HostsPanel from '../HostsPanel'
import type { HomeOverviewControllerData } from '@/graphql/types'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const LONG_CONTAINER_NAME = `云容器超长名称 ${'c'.repeat(64)}`
const LONG_DISPLAY_NAME = `NixOS Custom Image ${'i'.repeat(64)}`

function makeCloudController(): HomeOverviewControllerData {
  return {
    id: 'cloud-ctrl-1',
    name: LONG_CONTAINER_NAME,
    hostname: 'cloud-host',
    type: 'cloud',
    status: 'online',
    keyId: 'key-cloud-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '',
    updatedAt: '',
    gateways: { gateways: [], total: 0, limit: 5 },
    cloudHost: {
      id: 'cloud-host-1',
      name: LONG_CONTAINER_NAME,
      status: 'RUNNING',
      harnessTypes: ['OPENCODE'],
      defaultSessionId: null,
      activeSessionCount: 0,
      failureReason: null,
      deletedAt: null,
      hasDefaultWorkingDirectory: true,
      containerKey: 'nixos-container',
      containerDisplayName: LONG_DISPLAY_NAME,
    },
  } as HomeOverviewControllerData
}

describe('HostsPanel（browser）', () => {
  it('T-WEB-BADGE3 窄视口暗色主题下超长云容器名/基础镜像展示名徽标可见、字号 ≥12px 且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW')
    await renderWithProviders(
      <HostsPanel
        controllers={[makeCloudController()]}
        allWorkingDirectories={[]}
        sessions={[]}
        resolveWorkingDirectoryName={() => 'project'}
        onCreateSession={async () => {}}
        onOpenNewSession={() => {}}
        onOpenGithubSetup={() => {}}
        onOpenNewGateway={() => {}}
      />,
      { theme: 'dark' },
    )

    const badgeLocator = page.getByTestId('cloud-host-container-badge')
    await expect.element(badgeLocator).toBeVisible()
    const badge = badgeLocator.element() as HTMLElement
    expect(badge.textContent).toBe(LONG_DISPLAY_NAME)
    expect(badge.getAttribute('title')).toBe(LONG_DISPLAY_NAME)
    expect(parseFloat(getComputedStyle(badge).fontSize)).toBeGreaterThanOrEqual(12)
    expect(badge.className).toContain('shrink-0')
    expect(badge.className).toContain('max-w-28')
    expect(badge.className).toContain('truncate')

    expectNoHorizontalOverflow()
    const panel = page.getByTestId('context-panel-domain-hosts').element() as HTMLElement
    expectNoHorizontalOverflow(panel)
  })
})
