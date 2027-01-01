import { describe, it, expect } from 'vitest';
import { GraphQLObjectType } from 'graphql';
import {
  GITHUB_TRACKER_ERROR_MESSAGES,
  GitHubTrackerError,
  mapGhResultCode,
  normalizeGitHubHttpError,
  toGitHubTrackerGraphQLError,
} from './github-tracker-errors.js';

describe('GitHubTrackerError / 错误码映射', () => {
  it('全部错误码有安全文案且不含旧 GITHUB_REPO_NOT_FOUND', () => {
    expect(Object.keys(GITHUB_TRACKER_ERROR_MESSAGES)).not.toContain('GITHUB_REPO_NOT_FOUND');
    for (const [code, message] of Object.entries(GITHUB_TRACKER_ERROR_MESSAGES)) {
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/<html|Bearer|token=/i);
      expect(code).toMatch(/^[A-Z0-9_]+$/);
    }
  });

  it('toGitHubTrackerGraphQLError 保留 code / managementUrl / retryAfterSeconds', () => {
    const error = new GitHubTrackerError('GITHUB_RATE_LIMITED', undefined, {
      retryAfterSeconds: 17,
    });
    const graphQLError = toGitHubTrackerGraphQLError(error);
    expect(graphQLError.message).toBe('github rate limited');
    expect(graphQLError.extensions).toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      retryAfterSeconds: 17,
    });
    const scope = new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', undefined, {
      managementUrl: 'https://github.com/settings/installations/123',
    });
    expect(toGitHubTrackerGraphQLError(scope).extensions).toMatchObject({
      code: 'GITHUB_SCOPE_INSUFFICIENT',
      managementUrl: 'https://github.com/settings/installations/123',
    });
  });

  it('normalizeGitHubHttpError：404 按上下文映射、403 权限、429/403 限流与 retryAfterSeconds、5xx 上游', () => {
    expect(normalizeGitHubHttpError({ status: 404, context: 'repo' }).code).toBe(
      'GITHUB_REPO_NOT_AUTHORIZED',
    );
    expect(normalizeGitHubHttpError({ status: 404, context: 'issue' }).code).toBe(
      'GITHUB_ISSUE_NOT_FOUND',
    );
    expect(normalizeGitHubHttpError({ status: 404, context: 'pr' }).code).toBe(
      'GITHUB_PR_NOT_FOUND',
    );
    expect(
      normalizeGitHubHttpError({
        status: 422,
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    ).toMatchObject({
      code: 'GITHUB_SCOPE_INSUFFICIENT',
      managementUrl: 'https://github.com/settings/installations/123',
    });
    expect(
      normalizeGitHubHttpError({ status: 429, headers: new Headers({ 'retry-after': '17' }) }),
    ).toMatchObject({ code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 17 });

    const resetEpoch = Math.floor(Date.now() / 1000) + 30;
    const rateByReset = normalizeGitHubHttpError({
      status: 403,
      headers: new Headers({
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(resetEpoch),
      }),
    });
    expect(rateByReset.code).toBe('GITHUB_RATE_LIMITED');
    expect(rateByReset.retryAfterSeconds).toBeGreaterThanOrEqual(28);
    expect(rateByReset.retryAfterSeconds).toBeLessThanOrEqual(31);

    expect(normalizeGitHubHttpError({ status: 502 }).code).toBe('GITHUB_UPSTREAM_ERROR');
  });

  it('mapGhResultCode 映射 GH_* 与上下文相关 GH_NOT_FOUND/retryAfterSeconds', () => {
    expect(mapGhResultCode('GH_UNAVAILABLE', 'issue_list').code).toBe('GITHUB_GH_UNAVAILABLE');
    expect(mapGhResultCode('GH_SCOPE_INSUFFICIENT', 'pr_detail').code).toBe(
      'GITHUB_SCOPE_INSUFFICIENT',
    );
    expect(mapGhResultCode('GH_RATE_LIMITED', 'pr_list', 9)).toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      retryAfterSeconds: 9,
    });
    expect(mapGhResultCode('GH_NOT_FOUND', 'issue_detail').code).toBe('GITHUB_ISSUE_NOT_FOUND');
    expect(mapGhResultCode('GH_NOT_FOUND', 'pr_detail').code).toBe('GITHUB_PR_NOT_FOUND');
    expect(mapGhResultCode('GH_NOT_FOUND', 'issue_list').code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(mapGhResultCode('GH_NOT_FOUND', 'label_list').code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(mapGhResultCode('INVALID_PAYLOAD', 'label_list').code).toBe('GITHUB_UPSTREAM_ERROR');
    expect(mapGhResultCode('GH_SCOPE_INSUFFICIENT', 'label_list').code).toBe(
      'GITHUB_SCOPE_INSUFFICIENT',
    );
    expect(mapGhResultCode('GH_RATE_LIMITED', 'label_list', 30)).toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      retryAfterSeconds: 30,
    });
    expect(mapGhResultCode('GH_UNAVAILABLE', 'label_list').code).toBe('GITHUB_GH_UNAVAILABLE');
    expect(mapGhResultCode('INVALID_PAYLOAD', 'generic').code).toBe('GITHUB_UPSTREAM_ERROR');
    expect(mapGhResultCode('WHATEVER', 'generic').code).toBe('GITHUB_UPSTREAM_ERROR');
  });
});
