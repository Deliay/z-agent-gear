import { describe, expect, it } from 'vitest'
import {
  GITHUB_TRACKER_ERROR_MESSAGES,
  extractGitHubTrackerError,
  githubTrackerErrorMessage,
  isGitHubTrackerErrorCode,
  resolveGitHubManagementUrl,
} from '../github-tracker-errors'

function graphQLError(extensions: Record<string, unknown>, message = 'safe message') {
  return {
    graphQLErrors: [{ message, extensions }],
  }
}

describe('github-tracker-errors', () => {
  it('全量 GitHubTrackerErrorCode 均有简体中文文案', () => {
    const codes = Object.keys(GITHUB_TRACKER_ERROR_MESSAGES)
    expect(codes).toHaveLength(15)
    for (const code of codes) {
      expect(isGitHubTrackerErrorCode(code)).toBe(true)
      expect(GITHUB_TRACKER_ERROR_MESSAGES[code as keyof typeof GITHUB_TRACKER_ERROR_MESSAGES]).toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('未授权统一提示不泄露仓库存在性；未知码回退通用文案', () => {
    expect(githubTrackerErrorMessage('GITHUB_REPO_NOT_AUTHORIZED')).toBe('仓库未授权或不存在')
    expect(githubTrackerErrorMessage('NOT_A_REAL_CODE', { rawMessage: 'SECRET_UPSTREAM_BODY' })).toBe(
      '操作失败，请稍后重试',
    )
  })

  it('限流文案附带 retryAfterSeconds 秒数提示', () => {
    expect(githubTrackerErrorMessage('GITHUB_RATE_LIMITED', { retryAfterSeconds: 17 })).toContain('17')
    expect(githubTrackerErrorMessage('GITHUB_RATE_LIMITED')).toBe('GitHub 请求过于频繁，请稍后重试')
  })

  it('extractGitHubTrackerError 提取 code/managementUrl/retryAfterSeconds', () => {
    const info = extractGitHubTrackerError(
      graphQLError({
        code: 'GITHUB_SCOPE_INSUFFICIENT',
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    )
    expect(info.code).toBe('GITHUB_SCOPE_INSUFFICIENT')
    expect(info.managementUrl).toBe('https://github.com/settings/installations/123')
    expect(info.message).toContain('GitHub 授权权限不足')
  })

  it('限流错误透传非负整数 retryAfterSeconds（拒绝负数/非法值）', () => {
    const info = extractGitHubTrackerError(
      graphQLError({ code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: '9' }),
    )
    expect(info.retryAfterSeconds).toBe(9)
    expect(info.message).toContain('9')
    const invalid = extractGitHubTrackerError(
      graphQLError({ code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: -3 }),
    )
    expect(invalid.retryAfterSeconds).toBeUndefined()
  })

  it('无 extensions.code 时映射既有逐字错误并遮蔽未知英文内部文案', () => {
    expect(extractGitHubTrackerError(new Error('queue is full')).message).toBe(
      '待发队列已满（最多 20 条），请先清理队列',
    )
    expect(extractGitHubTrackerError(new Error('session is ended')).message).toBe('会话已结束或只读，无法回传反馈')
    expect(extractGitHubTrackerError(new Error('internal error')).message).toBe('操作失败，请稍后重试')
    expect(extractGitHubTrackerError(new Error('SECRET_TOKEN_LEAK')).message).not.toContain('SECRET_TOKEN_LEAK')
  })

  it('GITHUB_SCOPE_INSUFFICIENT 缺失 managementUrl 时从既有 githubAccounts 兜底', () => {
    const info = extractGitHubTrackerError(graphQLError({ code: 'GITHUB_SCOPE_INSUFFICIENT' }))
    expect(info.managementUrl).toBeUndefined()
    expect(
      resolveGitHubManagementUrl(info, [
        { installations: null },
        { installations: [{ managementUrl: 'https://github.com/settings/installations/456' }] },
      ]),
    ).toBe('https://github.com/settings/installations/456')
    expect(resolveGitHubManagementUrl(info, [])).toBeUndefined()
    expect(
      resolveGitHubManagementUrl(
        { ...info, managementUrl: 'https://example.test/extensions' },
        [{ installations: [{ managementUrl: 'https://example.test/accounts' }] }],
      ),
    ).toBe('https://example.test/extensions')
  })
})
