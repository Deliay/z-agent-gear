export interface StartupMigration {
  name: string;
  run: () => Promise<void>;
}

/**
 * 启动迁移列表（046 始终执行；047 受 WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL 门控，
 * 仅在全部实例升级、开关开启后才注册执行并写入迁移账本）。
 */
export function selectStartupMigrations<T extends StartupMigration>(
  base: T[],
  m046: T,
  m047: T,
  writeCanonical: boolean,
): T[] {
  return [...base, m046, ...(writeCanonical ? [m047] : [])];
}
