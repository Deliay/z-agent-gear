import { describe, it, expect } from 'vitest';
import { ModelResolutionError, selectDefaultBotModel } from './bot-model-resolver.js';

describe('selectDefaultBotModel', () => {
  it('prefers global scope, then sortOrder asc, then createdAt asc, then _id asc', () => {
    const picked = selectDefaultBotModel([
      { _id: 'z', name: 'user-early', providerId: 'p1', scope: 'user', sortOrder: 0, createdAt: '2025-01-01T00:00:00Z' },
      { _id: 'b', name: 'global-order-2', providerId: 'p1', scope: 'global', sortOrder: 2, createdAt: '2025-01-01T00:00:00Z' },
      { _id: 'c', name: 'global-order-1-late', providerId: 'p1', scope: 'global', sortOrder: 1, createdAt: '2025-02-01T00:00:00Z' },
      { _id: '2', name: 'global-order-1-early-id2', providerId: 'p1', scope: 'global', sortOrder: 1, createdAt: '2025-01-01T00:00:00Z' },
      { _id: '1', name: 'global-order-1-early-id1', providerId: 'p1', scope: 'global', sortOrder: 1, createdAt: '2025-01-01T00:00:00Z' },
      { _id: '0', name: 'disabled-best', providerId: 'p1', scope: 'global', sortOrder: -10, isEnabled: false },
    ]);
    expect(picked?.id).toBe('1');
    expect(picked?.name).toBe('global-order-1-early-id1');
  });

  it('returns null when no enabled models exist', () => {
    expect(selectDefaultBotModel([{ _id: '1', name: 'x', providerId: 'p', isEnabled: false }])).toBeNull();
    expect(selectDefaultBotModel([])).toBeNull();
  });
});


describe('ModelResolutionError', () => {
  it.each(['MODEL_NOT_FOUND', 'MODEL_NOT_PRICED', 'MODEL_UNAVAILABLE'] as const)(
    'uses code as stable message for %s',
    (code) => {
      const err = new ModelResolutionError(code);
      expect(err).toBeInstanceOf(Error);
      expect(err.code).toBe(code);
      expect(err.message).toBe(code);
    },
  );
});
