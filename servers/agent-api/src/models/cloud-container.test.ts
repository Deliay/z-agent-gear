import { describe, it, expect } from 'vitest';
import { CloudContainer } from './cloud-container.js';

describe('CloudContainer read-only mirror', () => {
  it('explicitly declares mustFailure default false while keeping strict:false and collection', () => {
    const schema = CloudContainer.schema;
    expect(schema.get('collection')).toBe('cloudcontainers');
    expect(schema.get('strict')).toBe(false);
    const path = schema.path('mustFailure') as unknown as { options: { default: unknown } };
    expect(path.options.default).toBe(false);
    const doc = new CloudContainer({ hostId: 'h1', status: 'exited', mustFailure: true });
    expect(doc.mustFailure).toBe(true);
    expect(new CloudContainer({ hostId: 'h1' }).mustFailure).toBe(false);
  });
});
