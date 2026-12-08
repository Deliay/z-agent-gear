import { exec } from 'child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative, sep } from 'path';
import { promisify } from 'util';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';

const execAsync = promisify(exec);

/** 单文件跳过阈值（提案 §5.1 冻结值） */
export const CHECKPOINT_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** 单轮变更文件数截断阈值（提案 §5.1 冻结值） */
export const CHECKPOINT_MAX_CHANGED_FILES = 5_000;
/** 捕获整体超时预算（提案 §5.1 冻结值；超时降级跳过，不阻塞 prompt） */
export const CHECKPOINT_CAPTURE_TIMEOUT_MS = 5_000;
/** 单会话私有引用保留上限（提案 §5.5 冻结值） */
export const CHECKPOINT_KEEP_LIMIT = 50;
/** skippedPaths 平台侧展示截断（提案 §4.1 冻结值） */
export const CHECKPOINT_SKIPPED_DISPLAY_LIMIT = 100;
/** 快照 commit message trailer 前缀（完整跳过清单，权威来源） */
export const CHECKPOINT_SKIPPED_TRAILER = 'zag-skipped:';

const REF_PREFIX = 'refs/zag/checkpoints';
const ZAG_COMMITTER = ['-c', 'user.name=z-agent-gear', '-c', 'user.email=z-agent-gear@local'];

export interface CheckpointCapture {
  turnSeq: number;
  commitSha: string;
  treeSha: string;
  baseHeadSha: string | null;
  changedFilesCount: number;
  partial: boolean;
  skippedPaths: string[];
}

export interface CheckpointPreviewFile {
  path: string;
  changeType: 'modified' | 'added' | 'deleted';
}

export interface CheckpointPreviewResult {
  files: CheckpointPreviewFile[];
  modifiedCount: number;
  addedCount: number;
  deletedCount: number;
  partial: boolean;
  skippedPaths: string[];
  headAdvanced: boolean;
  commitsSince: number;
}

export interface CheckpointRevertResult {
  success: boolean;
  preRevert?: CheckpointCapture;
  revertedFileCount?: number;
  error?: string;
}

export interface CheckpointPruneResult {
  success: boolean;
  prunedCount: number;
  error?: string;
}

export interface CheckpointRevertOptions {
  skippedPaths?: string[];
  skipPreRevert?: boolean;
}

/** 平台侧上报载荷（`git:checkpoint:created`）。 */
export interface CheckpointCreatedPayload extends CheckpointCapture {
  sessionId: string;
  path: string;
  turnMessageId?: string;
}

/** shell 单引号转义（与 worktree-handler 同语义）。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function safeRefSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

/**
 * 轮次级 Git 快照与还原执行器（Git plumbing；零污染捕获）。
 *
 * 捕获：独立临时索引（`GIT_INDEX_FILE`）建树 → `commit-tree`（父 = 当前 HEAD）→ 私有 ref
 * `refs/zag/checkpoints/<sessionId>/<turnSeq>`；全程不触用户暂存区 / HEAD / 工作区 / git log。
 *
 * 还原：pre-revert 保护快照 → 临时索引 `read-tree` + `checkout-index` 写出目标文件 →
 * 显式删除清单 → 目标树外 untracked 清理 → 真实索引 `reset --mixed` 回 HEAD；
 * `skippedPaths`（trailer 权威清单）全程排除，路径逐条 realpath 边界校验。
 */
export class CheckpointHandler {
  private log: ObservationLogger;

  constructor(logger?: ObservationLogger) {
    this.log = logger ?? rootLogger.child({ component: 'git-checkpoint' });
  }

  async capture(path: string, sessionId: string, turnMessageId?: string): Promise<CheckpointCapture | null> {
    try {
      return await this.withTimeout(this.captureInternal(path, sessionId), CHECKPOINT_CAPTURE_TIMEOUT_MS);
    } catch (err) {
      this.log.debug({ sessionId, err }, 'checkpoint capture skipped');
      return null;
    }
  }

  async capturePreRevert(path: string, sessionId: string): Promise<CheckpointCapture | null> {
    return this.captureInternal(path, sessionId);
  }

  async preview(
    path: string,
    treeSha: string,
    commitSha: string,
    baseHeadSha?: string | null,
  ): Promise<CheckpointPreviewResult> {
    const topLevel = await this.resolveTopLevel(path);
    const boundary = this.resolveBoundary(path, topLevel) ?? topLevel;
    const prefix = this.relativePrefix(topLevel, boundary);
    const skippedPaths = await this.readSkippedTrailer(topLevel, commitSha);
    const head = await this.tryGit(topLevel, 'rev-parse HEAD');
    const tmpIndex = this.createTempIndex();
    let currentTree: string;
    try {
      await this.buildDiskTree(topLevel, tmpIndex, skippedPaths, prefix);
      currentTree = (await execGit(`git -C ${shellQuote(topLevel)} write-tree`, { GIT_INDEX_FILE: tmpIndex })).stdout.trim();
    } finally {
      this.removeTempIndex(tmpIndex);
    }

    const { stdout } = await execGit(
      `git -C ${shellQuote(topLevel)} diff-tree -r -z --no-commit-id --name-status ${shellQuote(currentTree)} ${shellQuote(treeSha)}`,
    );
    const entries = parseNameStatus(stdout);
    const skipped = new Set(skippedPaths);
    const files: CheckpointPreviewFile[] = [];
    for (const entry of entries) {
      if (skipped.has(entry.path)) continue;
      if (prefix && !entry.path.startsWith(`${prefix}/`)) continue;
      files.push(entry);
    }
    const modifiedCount = files.filter((file) => file.changeType === 'modified').length;
    const addedCount = files.filter((file) => file.changeType === 'added').length;
    const deletedCount = files.filter((file) => file.changeType === 'deleted').length;

    let commitsSince = 0;
    const headAdvanced = Boolean(baseHeadSha && head && baseHeadSha !== head);
    if (headAdvanced && baseHeadSha) {
      const count = await this.tryGit(topLevel, `rev-list --count ${shellQuote(baseHeadSha)}..HEAD`);
      commitsSince = Number(count?.trim() ?? '0') || 0;
    }

    return {
      files,
      modifiedCount,
      addedCount,
      deletedCount,
      partial: skippedPaths.length > 0,
      skippedPaths,
      headAdvanced,
      commitsSince,
    };
  }

  async revert(
    path: string,
    sessionId: string,
    treeSha: string,
    commitSha: string,
    options: CheckpointRevertOptions = {},
  ): Promise<CheckpointRevertResult> {
    let preRevert: CheckpointCapture | null = null;
    try {
      const topLevel = await this.resolveTopLevel(path);
      const boundary = this.resolveBoundary(path, topLevel);
      if (!boundary) {
        return { success: false, error: 'session path is outside git repository' };
      }
      const skippedPaths = await this.readSkippedTrailer(topLevel, commitSha);
      for (const skipped of options.skippedPaths ?? []) {
        if (!skippedPaths.includes(skipped)) skippedPaths.push(skipped);
      }
      const skipped = new Set(skippedPaths);
      const prefix = this.relativePrefix(topLevel, boundary);
      // 预览与还原共用同一口径：revertedFileCount 与确认弹窗的影响文件数一致
      const preflight = await this.preview(path, treeSha, commitSha, null).catch(() => null);
      // 回滚前真实索引路径（含 staged 新增/rename 目标），reset --mixed 之前采集
      const preIndexPaths = await this.listIndexPaths(topLevel);

      let originTree: string | null = null;
      if (options.skipPreRevert) {
        // 兜底/undo 不生成 pre-revert ref，但必须保存调用前磁盘树作为失败还原起点
        const originIndex = this.createTempIndex();
        try {
          await this.buildDiskTree(topLevel, originIndex, skippedPaths, prefix);
          originTree = (await execGit(`git -C ${shellQuote(topLevel)} write-tree`, {
            GIT_INDEX_FILE: originIndex,
          })).stdout.trim();
        } finally {
          this.removeTempIndex(originIndex);
        }
      }

      if (!options.skipPreRevert) {
        preRevert = await this.capturePreRevert(topLevel, sessionId);
      }

      const tmpIndex = this.createTempIndex();
      try {
        // ① 目标树写入临时索引，② 写出目标文件（仓库根直接 checkout-index；
        //    会话边界为子目录时按前缀 archive + strip-components 写出，严格限定边界内）
        if (prefix) {
          const depth = prefix.split('/').length;
          const excludes = skippedPaths
            .filter((file) => file.startsWith(`${prefix}/`))
            .map((file) => shellQuote(`:(exclude)${file}`));
          await execGit(
            `git -C ${shellQuote(topLevel)} archive --format=tar ${shellQuote(treeSha)} -- ${[shellQuote(prefix), ...excludes].join(' ')} | tar -x -C ${shellQuote(boundary)} --strip-components=${depth}`,
          );
        } else {
          await execGit(`git -C ${shellQuote(topLevel)} read-tree ${shellQuote(treeSha)}`, {
            GIT_INDEX_FILE: tmpIndex,
          });
          // 被 skippedPaths 排除的文件即使 tracked 也保留磁盘现状（HEAD 旧版本不得覆盖工作区）
          await this.removeSkippedFromIndex(topLevel, tmpIndex, skippedPaths);
          await execGit(`git -C ${shellQuote(topLevel)} checkout-index -a -f`, {
            GIT_INDEX_FILE: tmpIndex,
          });
        }

        // ③ 显式删除清单（tracked 且不在目标树）
        const targetPaths = await this.listTree(topLevel, treeSha);
        const target = new Set(targetPaths);
        const headPaths = await this.listTree(topLevel, 'HEAD').catch(() => [] as string[]);
        // HEAD 树 ∪ 回滚前真实索引：覆盖 staged 新增/rename 目标（既不在 HEAD、也不在 untracked 集合）
        const candidates = new Set<string>([...headPaths, ...preIndexPaths]);
        for (const file of candidates) {
          if (target.has(file) || skipped.has(file)) continue;
          const abs = join(topLevel, file);
          if (!isWithin(boundary, abs) || !this.safeRealpathBoundary(boundary, abs)) continue;
          if (existsSync(abs)) {
            unlinkSync(abs);
            this.pruneEmptyDirs(topLevel, dirname(abs));
          }
        }

        // ④ 清理目标树中不存在的 untracked 文件
        const untracked = await this.listUntracked(topLevel);
        for (const file of untracked) {
          if (target.has(file) || skipped.has(file)) continue;
          const abs = join(topLevel, file);
          if (!isWithin(boundary, abs) || !this.safeRealpathBoundary(boundary, abs)) continue;
          if (existsSync(abs)) {
            unlinkSync(abs);
            this.pruneEmptyDirs(topLevel, dirname(abs));
          }
        }

        // ⑤ 真实索引回当前 HEAD（只动索引，不动工作区；无 HEAD 时清空索引）
        await execGit(`git -C ${shellQuote(topLevel)} reset --mixed HEAD`).catch(async () => {
          await execGit(`git -C ${shellQuote(topLevel)} rm -r --cached . --ignore-unmatch`).catch(() => {});
        });

        return {
          success: true,
          ...(preRevert ? { preRevert } : {}),
          revertedFileCount: preflight ? preflight.files.length : 0,
        };
      } catch (err) {
        // 中途失败：恢复至还原起点（pre-revert；skipPreRevert 场景恢复至调用前磁盘树）
        const restoreTree = preRevert?.treeSha ?? originTree;
        if (restoreTree) {
          const restoreSkipped = [
            ...new Set([
              ...(preRevert
                ? await this.readSkippedTrailer(topLevel, preRevert.commitSha).catch(() => [])
                : []),
              ...skippedPaths,
            ]),
          ];
          await this.restoreBestEffort(topLevel, boundary, prefix, restoreTree, restoreSkipped);
        }
        return { success: false, error: (err as Error).message };
      } finally {
        this.removeTempIndex(tmpIndex);
      }
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  async prune(
    path: string,
    sessionId: string,
    keep: number,
    preserveTurnSeqs: number[] = [],
  ): Promise<CheckpointPruneResult> {
    try {
      const topLevel = await this.resolveTopLevel(path);
      const refs = await this.listRefs(topLevel, sessionId);
      const preserve = new Set(preserveTurnSeqs);
      const keepCount = Math.max(0, Math.floor(keep));
      let prunedCount = 0;
      // 从最旧开始淘汰，保留最近 keep 个（preserveTurnSeqs 恒跳过）
      for (let index = 0; index < refs.length; index += 1) {
        const remaining = refs.length - index;
        if (remaining <= keepCount) break;
        const ref = refs[index];
        if (preserve.has(ref.turnSeq)) continue;
        await execGit(`git -C ${shellQuote(topLevel)} update-ref -d ${shellQuote(ref.refName)}`).catch(() => {});
        prunedCount += 1;
      }
      return { success: true, prunedCount };
    } catch (err) {
      return { success: false, prunedCount: 0, error: (err as Error).message };
    }
  }

  private async captureInternal(path: string, sessionId: string): Promise<CheckpointCapture | null> {
    const topLevel = await this.resolveTopLevel(path);
    const boundary = this.resolveBoundary(path, topLevel);
    if (!boundary) return null;

    // 快照覆盖整个 Git 工作树；会话边界为子目录时仅纳入边界内变更（避免兄弟目录互相污染）。
    const prefix = this.relativePrefix(topLevel, boundary);
    const baseHeadSha = await this.tryGit(topLevel, 'rev-parse HEAD');
    const turnSeq = await this.nextTurnSeq(topLevel, sessionId);
    const changed = (await this.listChanged(topLevel)).filter(
      (file) => !prefix || file.startsWith(`${prefix}/`),
    );
    const skippedPaths: string[] = [];
    const allowed: string[] = [];
    for (const file of changed) {
      if (allowed.length >= CHECKPOINT_MAX_CHANGED_FILES) {
        skippedPaths.push(file);
        continue;
      }
      if (this.isLargeFile(topLevel, file)) {
        skippedPaths.push(file);
        continue;
      }
      allowed.push(file);
    }
    const partial = skippedPaths.length > 0;

    const tmpIndex = this.createTempIndex();
    try {
      if (baseHeadSha) {
        await execGit(`git -C ${shellQuote(topLevel)} read-tree HEAD`, { GIT_INDEX_FILE: tmpIndex });
      }
      if (allowed.length > 0) {
        await execGit(
          `git -C ${shellQuote(topLevel)} add -A -- ${allowed.map((f) => shellQuote(f)).join(' ')}`,
          { GIT_INDEX_FILE: tmpIndex },
        );
      }
      const treeSha = (await execGit(`git -C ${shellQuote(topLevel)} write-tree`, { GIT_INDEX_FILE: tmpIndex })).stdout.trim();
      const message = [
        `zag checkpoint session=${sessionId} turn=${turnSeq}`,
        ...skippedPaths.map((file) => `${CHECKPOINT_SKIPPED_TRAILER} ${file.replace(/[\r\n]/g, '')}`),
      ].join('\n');
      const parentArg = baseHeadSha ? `-p ${shellQuote(baseHeadSha)}` : '';
      const commitSha = (
        await execGit(
          `git -C ${shellQuote(topLevel)} ${ZAG_COMMITTER.join(' ')} commit-tree ${shellQuote(treeSha)} ${parentArg} -m ${shellQuote(message)}`,
        )
      ).stdout.trim();
      const refName = `${REF_PREFIX}/${safeRefSegment(sessionId)}/${turnSeq}`;
      await execGit(`git -C ${shellQuote(topLevel)} update-ref ${shellQuote(refName)} ${shellQuote(commitSha)}`);

      const changedFilesCount = baseHeadSha
        ? Number(
            (
              await execGit(`git -C ${shellQuote(topLevel)} diff-index --cached --name-only HEAD`, {
                GIT_INDEX_FILE: tmpIndex,
              })
            ).stdout.trim().split('\n').filter(Boolean).length,
          )
        : allowed.length;

      await this.selfPrune(topLevel, sessionId).catch(() => {});

      this.log.debug({ sessionId, turnSeq, changedFilesCount, partial }, 'checkpoint captured');
      return {
        turnSeq,
        commitSha,
        treeSha,
        baseHeadSha: baseHeadSha ?? null,
        changedFilesCount,
        partial,
        skippedPaths,
      };
    } finally {
      this.removeTempIndex(tmpIndex);
    }
  }

  private async buildDiskTree(
    topLevel: string,
    tmpIndex: string,
    skippedPaths: string[],
    prefix = '',
  ): Promise<void> {
    const head = await this.tryGit(topLevel, 'rev-parse HEAD');
    if (head) {
      await execGit(`git -C ${shellQuote(topLevel)} read-tree HEAD`, { GIT_INDEX_FILE: tmpIndex });
    }
    const changed = (await this.listChanged(topLevel)).filter(
      (file) => !prefix || file.startsWith(`${prefix}/`),
    );
    const skipped = new Set(skippedPaths);
    const allowed = changed.filter((file) => !skipped.has(file));
    if (allowed.length > 0) {
      await execGit(
        `git -C ${shellQuote(topLevel)} add -A -- ${allowed.map((f) => shellQuote(f)).join(' ')}`,
        { GIT_INDEX_FILE: tmpIndex },
      );
    }
  }

  private async listChanged(topLevel: string): Promise<string[]> {
    const { stdout } = await execGit(`git -C ${shellQuote(topLevel)} status --porcelain -z`);
    const tokens = stdout.split('\0');
    const paths: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const entry = tokens[index];
      if (!entry) continue;
      const status = entry.slice(0, 2);
      const path = entry.slice(3);
      if (!path) continue;
      paths.push(path);
      // rename/copy：-z 形态为 `XY <new> <old> `，源路径无 XY 前缀且需一并纳入
      if (status[0] === 'R' || status[0] === 'C') {
        const source = tokens[index + 1];
        if (source) {
          paths.push(source);
          index += 1;
        }
      }
    }
    return [...new Set(paths)];
  }

  private async listTree(topLevel: string, treeish: string): Promise<string[]> {
    const { stdout } = await execGit(
      `git -C ${shellQuote(topLevel)} ls-tree -r -z --name-only ${shellQuote(treeish)}`,
    );
    return stdout.split('\0').filter(Boolean);
  }

  private async listIndexPaths(topLevel: string): Promise<string[]> {
    const { stdout } = await execGit(`git -C ${shellQuote(topLevel)} ls-files -z --cached`);
    return stdout.split('\0').filter(Boolean);
  }

  private async listUntracked(topLevel: string): Promise<string[]> {
    const { stdout } = await execGit(
      `git -C ${shellQuote(topLevel)} ls-files -o -z --exclude-standard`,
    );
    return stdout.split('\0').filter(Boolean);
  }

  private async readSkippedTrailer(topLevel: string, commitSha: string): Promise<string[]> {
    const body = await this.tryGit(topLevel, `cat-file commit ${shellQuote(commitSha)}`);
    if (!body) return [];
    const paths: string[] = [];
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith(CHECKPOINT_SKIPPED_TRAILER)) continue;
      const path = trimmed.slice(CHECKPOINT_SKIPPED_TRAILER.length).trim();
      if (path) paths.push(path);
    }
    return paths;
  }

  private async listRefs(topLevel: string, sessionId: string): Promise<Array<{ refName: string; turnSeq: number }>> {
    const prefix = `${REF_PREFIX}/${safeRefSegment(sessionId)}/`;
    const { stdout } = await execGit(
      `git -C ${shellQuote(topLevel)} for-each-ref --format='%(refname)' ${shellQuote(prefix)}`,
    );
    const refs = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((refName) => ({ refName, turnSeq: Number(refName.slice(prefix.length)) }))
      .filter((ref) => Number.isFinite(ref.turnSeq));
    refs.sort((a, b) => a.turnSeq - b.turnSeq);
    return refs;
  }

  private async nextTurnSeq(topLevel: string, sessionId: string): Promise<number> {
    const refs = await this.listRefs(topLevel, sessionId).catch(() => []);
    return refs.length === 0 ? 1 : refs[refs.length - 1].turnSeq + 1;
  }

  private async selfPrune(topLevel: string, sessionId: string): Promise<void> {
    const refs = await this.listRefs(topLevel, sessionId);
    if (refs.length <= CHECKPOINT_KEEP_LIMIT) return;
    const stale = refs.slice(0, refs.length - CHECKPOINT_KEEP_LIMIT);
    for (const ref of stale) {
      await execGit(`git -C ${shellQuote(topLevel)} update-ref -d ${shellQuote(ref.refName)}`).catch(() => {});
    }
  }

  private async restoreBestEffort(
    topLevel: string,
    boundary: string,
    prefix: string,
    treeSha: string,
    skippedPaths: string[],
  ): Promise<void> {
    try {
      if (prefix) {
        const depth = prefix.split('/').length;
        const excludes = skippedPaths
          .filter((file) => file.startsWith(`${prefix}/`))
          .map((file) => shellQuote(`:(exclude)${file}`));
        await execGit(
          `git -C ${shellQuote(topLevel)} archive --format=tar ${shellQuote(treeSha)} -- ${[shellQuote(prefix), ...excludes].join(' ')} | tar -x -C ${shellQuote(boundary)} --strip-components=${depth}`,
        );
      } else {
        const tmpIndex = this.createTempIndex();
        try {
          await execGit(`git -C ${shellQuote(topLevel)} read-tree ${shellQuote(treeSha)}`, {
            GIT_INDEX_FILE: tmpIndex,
          });
          await this.removeSkippedFromIndex(topLevel, tmpIndex, skippedPaths);
          await execGit(`git -C ${shellQuote(topLevel)} checkout-index -a -f`, {
            GIT_INDEX_FILE: tmpIndex,
          });
        } finally {
          this.removeTempIndex(tmpIndex);
        }
      }
      await execGit(`git -C ${shellQuote(topLevel)} reset --mixed HEAD`).catch(() => {});
      const target = new Set(await this.listTree(topLevel, treeSha));
      for (const file of await this.listUntracked(topLevel)) {
        if (target.has(file) || skippedPaths.includes(file)) continue;
        const abs = join(topLevel, file);
        if (!isWithin(boundary, abs) || !this.safeRealpathBoundary(boundary, abs)) continue;
        if (existsSync(abs)) unlinkSync(abs);
      }
    } catch (err) {
      this.log.warn({ err }, 'checkpoint rollback restore failed');
    }
  }

  private async removeSkippedFromIndex(
    topLevel: string,
    tmpIndex: string,
    skippedPaths: string[],
  ): Promise<void> {
    if (skippedPaths.length === 0) return;
    await execGit(
      `git -C ${shellQuote(topLevel)} rm --cached --ignore-unmatch -- ${skippedPaths.map((file) => shellQuote(file)).join(' ')}`,
      { GIT_INDEX_FILE: tmpIndex },
    ).catch(() => {});
  }

  private isLargeFile(topLevel: string, file: string): boolean {
    try {
      const abs = join(topLevel, file);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) return false;
      return stat.size > CHECKPOINT_MAX_FILE_BYTES;
    } catch {
      // 已删除文件无体积
      return false;
    }
  }

  private resolveBoundary(path: string, topLevel: string): string | null {
    try {
      const boundary = realpathSync(path);
      const realTop = realpathSync(topLevel);
      return isWithin(realTop, boundary) ? boundary : null;
    } catch {
      return null;
    }
  }

  private relativePrefix(topLevel: string, boundary: string): string {
    try {
      const rel = relative(realpathSync(topLevel), realpathSync(boundary));
      return rel === '' ? '' : rel.split(sep).join('/');
    } catch {
      return '';
    }
  }

  private safeRealpathBoundary(boundary: string, absPath: string): boolean {
    try {
      const real = realpathSync(absPath);
      return isWithin(boundary, real);
    } catch {
      return false;
    }
  }

  private pruneEmptyDirs(root: string, dir: string): void {
    let current = dir;
    while (isWithin(root, current) && current !== root) {
      try {
        if (!existsSync(current) || statSync(current).isFile()) return;
        if (readdirSync(current).length > 0) return;
        rmdirSync(current);
      } catch {
        return;
      }
      current = dirname(current);
    }
  }

  private async resolveTopLevel(path: string): Promise<string> {
    const { stdout } = await execGit(`git -C ${shellQuote(path)} rev-parse --show-toplevel`);
    const top = stdout.trim();
    if (!top) throw new Error('not a git repository');
    return top;
  }

  private async tryGit(cwd: string, args: string): Promise<string | null> {
    try {
      const { stdout } = await execGit(`git -C ${shellQuote(cwd)} ${args}`);
      return stdout.trim();
    } catch {
      return null;
    }
  }

  private createTempIndex(): string {
    const dir = mkdtempSync(join(tmpdir(), 'zag-checkpoint-'));
    return join(dir, 'index');
  }

  private removeTempIndex(tmpIndex: string): void {
    try {
      rmSync(dirname(tmpIndex), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('checkpoint capture timeout')), timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function parseNameStatus(stdout: string): CheckpointPreviewFile[] {
  const tokens = stdout.split('\0').filter(Boolean);
  const files: CheckpointPreviewFile[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const status = tokens[index][0];
    const path = tokens[index + 1];
    if (!path) continue;
    if (status === 'M') files.push({ path, changeType: 'modified' });
    else if (status === 'A') files.push({ path, changeType: 'added' });
    else if (status === 'D') files.push({ path, changeType: 'deleted' });
    else if (status === 'T') files.push({ path, changeType: 'modified' });
  }
  return files;
}

function execGit(
  command: string,
  extraEnv: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    exec(
      command,
      { env: { ...process.env, ...extraEnv }, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      },
    );
  });
}

export const checkpointHandler = new CheckpointHandler();
