import { describe, expect, it } from 'vitest';
import { selectStartupMigrations } from './migrations/startup-migrations.js';

const base = [{ name: '001', run: async () => undefined }];
const m046 = { name: '046-working-directory-expand', run: async () => undefined };
const m047 = { name: '047-working-directory-migrate', run: async () => undefined };

describe('index migration gating (T-WDC-MIG9)', () => {
  it('flag=false excludes 047 from startup migrations', () => {
    const list = selectStartupMigrations(base, m046, m047, false);
    expect(list.map((m) => m.name)).toEqual(['001', '046-working-directory-expand']);
  });
  it('flag=true includes 047 after 046', () => {
    const list = selectStartupMigrations(base, m046, m047, true);
    expect(list.map((m) => m.name)).toEqual([
      '001',
      '046-working-directory-expand',
      '047-working-directory-migrate',
    ]);
  });
});
