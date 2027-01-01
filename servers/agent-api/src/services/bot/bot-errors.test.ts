import { describe, it, expect } from 'vitest';
import { createBotError, toBotGraphQLError } from './bot-errors.js';
import { ModelResolutionError } from './model-resolution-error.js';

describe('bot errors whitelist', () => {
  it.each(['MODEL_NOT_FOUND', 'MODEL_NOT_PRICED', 'MODEL_UNAVAILABLE', 'INSUFFICIENT_BALANCE'])(
    'passes through %s with extensions.code',
    (code) => {
      const graphQLError = toBotGraphQLError(createBotError(code));
      expect(graphQLError.message).toBe(code);
      expect(graphQLError.extensions?.code).toBe(code);

      const fromResolution = toBotGraphQLError(new ModelResolutionError(code as never));
      expect(fromResolution.message).toBe(code);
      expect(fromResolution.extensions?.code).toBe(code);
    },
  );

  it('keeps save validation model not found without MODEL_* code', () => {
    const err = toBotGraphQLError(createBotError('model not found'));
    expect(err.message).toBe('model not found');
    expect(err.extensions?.code).toBeUndefined();
  });

  it('folds non-whitelisted errors into internal error', () => {
    expect(toBotGraphQLError(new Error('stack detail')).message).toBe('internal error');
  });
});
