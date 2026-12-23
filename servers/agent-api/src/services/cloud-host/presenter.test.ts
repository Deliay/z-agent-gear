import { describe, it, expect } from 'vitest';
import { GraphQLError } from 'graphql';
import { toCloudHostGraphQLError } from './presenter.js';

describe('toCloudHostGraphQLError 公开错误白名单', () => {
  it.each(['Cloud host not found', 'cloud host not found'])(
    'passes %s through verbatim (case preserved, not internal error)',
    (message) => {
      let captured: GraphQLError | undefined;
      try {
        toCloudHostGraphQLError(new Error(message));
      } catch (err) {
        captured = err as GraphQLError;
      }
      expect(captured).toBeInstanceOf(GraphQLError);
      expect(captured?.message).toBe(message);
      expect(captured?.extensions.code).toBeUndefined();
    },
  );

  it('passes other whitelisted public errors through with original wording', () => {
    for (const message of [
      'insufficient balance',
      'github account is locked',
      'harness feature is disabled',
      'global workspace is read-only',
    ]) {
      expect(() => toCloudHostGraphQLError(new Error(message))).toThrow(message);
    }
  });

  it('keeps WORKING_DIRECTORY_NOT_FOUND mapping for Working directory not found', () => {
    let captured: GraphQLError | undefined;
    try {
      toCloudHostGraphQLError(new Error('Working directory not found'));
    } catch (err) {
      captured = err as GraphQLError;
    }
    expect(captured?.message).toBe('Working directory not found');
    expect(captured?.extensions.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
  });

  it('removed unreachable special case: Working directory already exists converges to internal error', () => {
    let captured: GraphQLError | undefined;
    try {
      toCloudHostGraphQLError(new Error('Working directory already exists'));
    } catch (err) {
      captured = err as GraphQLError;
    }
    expect(captured?.message).toBe('internal error');
    expect(captured?.extensions.code).toBeUndefined();
  });

  it('passes prefix whitelist rules through and converges unknown errors', () => {
    expect(() =>
      toCloudHostGraphQLError(new Error('unsupported harness type: CODEX')),
    ).toThrow('unsupported harness type: CODEX');
    expect(() =>
      toCloudHostGraphQLError(new Error('dependency workload not found: ghost')),
    ).toThrow('dependency workload not found: ghost');
    expect(() => toCloudHostGraphQLError(new Error('MongoServerError: duplicate key'))).toThrow(
      'internal error',
    );
  });

  it('passes GraphQLError through untouched (working directory alias keeps its code)', () => {
    const original = new GraphQLError('Working directory already exists', {
      extensions: { code: 'WORKING_DIRECTORY_ALREADY_EXISTS' },
    });
    try {
      toCloudHostGraphQLError(original);
    } catch (err) {
      expect(err).toBe(original);
    }
  });
});
