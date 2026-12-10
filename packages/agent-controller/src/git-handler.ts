import { execFile } from 'child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, relative, sep } from 'path';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';

/** execFile 全局输出上限（防大仓库输出爆内存）。 */
const MAX_BUFFER = 64 * 1024 * 1024;
/** 单文件 patch 传输上限（提案 §3.2 冻结值）。 */
export const GIT_DIFF_MAX_BYTES = 512 * 1024;
/** unborn HEAD 退化对比的空树（git 空树对象）。 */
export const GIT_EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** 二进制嗅探窗口。 */
const BINARY_SNIFF_BYTES = 8 * 1024;

const DEFAULT_BRANCHES = new Set(['main', 'master']);

export interface GitCheckResult {
  isGitRepo: boolean;
  currentBranch?: string;
  branches?: string[];
  defaultBranch?: string;
  /** Git 仓库根绝对路径（加性字段，共享仓库判定用） */
  topLevel?: string;
  error?: string;
}

export interface GitInitResult {
  success: boolean;
  error?: string;
}

export type GitFileChangeType = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';

export interface GitFileEntry {
  path: string;
  oldPath?: string;
  changeType: GitFileChangeType;
  binary: boolean;
  additions?: number | null;
  deletions?: number | null;
}

export interface GitStatusResult {
  isClean: boolean;
  isGitRepo?: boolean;
  currentBranch?: string | null;
  baseBranch?: string | null;
  ahead?: number;
  behind?: number;
  gitTopLevel?: string | null;
  originUrl?: string | null;
  hasUpstream?: boolean;
  /** 远端是否存在当前分支（PR_HEAD_NOT_PUSHED 精确判定）。 */
  hasRemoteBranch?: boolean | null;
  staged?: GitFileEntry[];
  unstaged?: GitFileEntry[];
  untracked?: GitFileEntry[];
  error?: string;
}

export type GitDiffScope = 'WORKING_TREE' | 'VS_BASE' | 'CHECKPOINT_RANGE';

export interface GitDiffOptions {
  scope: GitDiffScope;
  filePath?: string;
  staged?: boolean;
  baseBranch?: string;
  fromRef?: string;
  toRef?: string | null;
}

export interface GitDiffResult {
  files: GitFileEntry[];
  baseBranch?: string;
  fromRef?: string;
  toRef?: string | null;
  filePath?: string;
  patch?: string;
  truncated: boolean;
  sizeBytes: number;
  code?: string;
  error?: string;
}

export interface GitStageResult {
  success: boolean;
  code?: string;
  error?: string;
}

export interface GitCommitter {
  name: string;
  email: string;
  coAuthorName?: string;
  coAuthorEmail?: string;
}

export interface GitCommitOptions {
  message: string;
  stageAll?: boolean;
  committer?: GitCommitter;
}

export interface GitCommitResult {
  success: boolean;
  commitHash?: string;
  code?: string;
  error?: string;
}

export interface GitPushOptions {
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
}

export interface GitPushResult {
  success: boolean;
  branch?: string | null;
  remote?: string | null;
  ahead?: number | null;
  behind?: number | null;
  code?: string;
  error?: string;
}

export interface GitPrOptions {
  action: 'create' | 'view';
  title?: string;
  body?: string;
  baseBranch?: string;
  draft?: boolean;
}

export interface GitPrResult {
  success: boolean;
  number?: number;
  url?: string;
  title?: string;
  state?: string;
  draft?: boolean;
  baseBranch?: string;
  headBranch?: string;
  existed?: boolean;
  code?: string;
  error?: string;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

interface GitContext {
  topLevel: string;
  boundary: string;
  prefix: string;
}

interface StatEntry {
  binary: boolean;
  additions: number | null;
  deletions: number | null;
}

function runFile(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env ?? process.env,
        maxBuffer: MAX_BUFFER,
        ...(options.timeout ? { timeout: options.timeout } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stdoutOf(error: unknown): string {
  const value = (error as { stdout?: unknown })?.stdout;
  return typeof value === 'string' ? value : '';
}

function stderrOf(error: unknown): string {
  const value = (error as { stderr?: unknown })?.stderr;
  return typeof value === 'string' ? value : '';
}

/**
 * Git 命令族唯一出口（Issue #722）。
 *
 * **全部 `execFile` 参数数组执行，严禁 `shell: true` / 字符串拼接用户输入**。
 * `git:status` / `git:commit` 路由由本 Handler 承接（存量 `worktree-handler.status/commit` 退役）。
 */
export class GitHandler {
  private readonly log: ObservationLogger;

  constructor(logger?: ObservationLogger) {
    this.log = logger ?? rootLogger.child({ component: 'git-handler' });
  }

  async check(path: string): Promise<GitCheckResult> {
    try {
      const { stdout: gitDir } = await runFile('git', ['rev-parse', '--git-dir'], { cwd: path });
      if (!gitDir.trim()) {
        return { isGitRepo: false };
      }
    } catch {
      return { isGitRepo: false };
    }

    try {
      const { stdout: currentBranch } = await runFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: path,
      });
      const { stdout: branchesOutput } = await runFile(
        'git',
        ['branch', '--format=%(refname:short)'],
        { cwd: path },
      );
      const topLevel = await runFile('git', ['rev-parse', '--show-toplevel'], { cwd: path })
        .then(({ stdout }) => stdout.trim() || undefined)
        .catch(() => undefined);

      const branches = branchesOutput.trim().split('\n').filter(Boolean);
      const current = currentBranch.trim();

      let defaultBranch: string;
      if (branches.includes('main')) {
        defaultBranch = 'main';
      } else if (branches.includes('master')) {
        defaultBranch = 'master';
      } else {
        const sorted = [...branches].sort();
        defaultBranch = sorted[0] || current;
      }

      return {
        isGitRepo: true,
        currentBranch: current,
        branches,
        defaultBranch,
        ...(topLevel ? { topLevel } : {}),
      };
    } catch (err) {
      return {
        isGitRepo: true,
        error: messageOf(err),
      };
    }
  }

  async init(path: string): Promise<GitInitResult> {
    try {
      await runFile('git', ['init'], { cwd: path });
      await runFile('git', ['branch', '-m', 'main'], { cwd: path });
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: messageOf(err),
      };
    }
  }

  async status(path: string, baseBranch?: string): Promise<GitStatusResult> {
    const ctx = await this.resolveContext(path);
    if (!ctx) {
      return {
        isClean: true,
        isGitRepo: false,
        staged: [],
        unstaged: [],
        untracked: [],
        ahead: 0,
        behind: 0,
        gitTopLevel: null,
        originUrl: null,
        currentBranch: null,
        baseBranch: baseBranch ?? null,
      };
    }

    let currentBranch: string | null = null;
    try {
      const { stdout } = await runFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: ctx.topLevel,
      });
      const branch = stdout.trim();
      currentBranch = branch && branch !== 'HEAD' ? branch : null;
    } catch {
      currentBranch = null;
    }

    let porcelain = '';
    try {
      porcelain = (await runFile('git', ['status', '--porcelain', '-z', '-uall'], { cwd: ctx.topLevel }))
        .stdout;
    } catch (err) {
      return {
        isClean: true,
        isGitRepo: true,
        currentBranch,
        staged: [],
        unstaged: [],
        untracked: [],
        ahead: 0,
        behind: 0,
        gitTopLevel: ctx.topLevel,
        originUrl: null,
        error: messageOf(err),
      };
    }

    const { staged, unstaged, untracked } = this.parseStatus(porcelain, ctx.prefix);
    for (const entry of untracked) {
      const probe = this.probeFile(join(ctx.topLevel, this.toRootPath(entry.path, ctx.prefix)));
      entry.binary = probe.binary;
    }

    const stagedStats = await this.numstatMap(ctx, ['diff', '--cached', '--numstat', '-z']);
    const unstagedStats = await this.numstatMap(ctx, ['diff', '--numstat', '-z']);
    this.applyStats(staged, this.workspaceStatMap(stagedStats, ctx.prefix));
    this.applyStats(unstaged, this.workspaceStatMap(unstagedStats, ctx.prefix));

    const resolvedBase = baseBranch ? await this.resolveBaseRef(ctx, baseBranch) : null;
    let ahead = 0;
    let behind = 0;
    if (resolvedBase) {
      try {
        const { stdout } = await runFile(
          'git',
          ['rev-list', '--left-right', '--count', `${resolvedBase}...HEAD`],
          { cwd: ctx.topLevel },
        );
        const [left, right] = stdout.trim().split(/\s+/);
        behind = Number(left) || 0;
        ahead = Number(right) || 0;
      } catch {
        ahead = 0;
        behind = 0;
      }
    }

    const originUrl = await runFile('git', ['remote', 'get-url', 'origin'], { cwd: ctx.topLevel })
      .then(({ stdout }) => stdout.trim() || null)
      .catch(() => null);

    const hasUpstream = await runFile(
      'git',
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      { cwd: ctx.topLevel },
    )
      .then(({ stdout }) => stdout.trim().length > 0)
      .catch(() => false);

    let hasRemoteBranch: boolean | null | undefined;
    if (!hasUpstream && currentBranch && this.isSafeRefName(currentBranch)) {
      // 仅在无 upstream 时才探测远端分支（status 热路径：30s 轮询/每次写后刷新/清理链路）。
      // 探测报错（网络/凭证）按「未知」放行，避免把已 push（未 -u）的分支误判为 PR_HEAD_NOT_PUSHED。
      hasRemoteBranch = await runFile(
        'git',
        ['ls-remote', '--heads', 'origin', currentBranch],
        { cwd: ctx.topLevel, timeout: 5_000 },
      )
        .then(({ stdout }) => stdout.trim().length > 0)
        .catch(() => null);
    }

    const isClean = staged.length === 0 && unstaged.length === 0 && untracked.length === 0;

    return {
      isClean,
      isGitRepo: true,
      currentBranch,
      baseBranch: baseBranch ?? null,
      ahead,
      behind,
      gitTopLevel: ctx.topLevel,
      originUrl,
      hasUpstream,
      hasRemoteBranch,
      staged,
      unstaged,
      untracked,
    };
  }

  async diff(path: string, options: GitDiffOptions): Promise<GitDiffResult> {
    if (
      (options.baseBranch !== undefined && !this.isSafeRefName(options.baseBranch)) ||
      (options.fromRef !== undefined && !this.isSafeRefName(options.fromRef)) ||
      (options.toRef !== undefined && options.toRef !== null && !this.isSafeRefName(options.toRef))
    ) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'VALIDATION_ERROR' };
    }
    const ctx = await this.resolveContext(path);
    if (!ctx) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'GIT_NOT_A_REPO' };
    }

    try {
      if (options.scope === 'VS_BASE') {
        return await this.diffVsBase(ctx, options);
      }
      if (options.scope === 'CHECKPOINT_RANGE') {
        return await this.diffCheckpointRange(ctx, options);
      }
      return await this.diffWorkingTree(ctx, options);
    } catch (err) {
      this.log.debug({ err }, 'git diff failed');
      return { files: [], truncated: false, sizeBytes: 0, code: 'DIFF_UNAVAILABLE' };
    }
  }

  async stage(path: string, paths: string[], staged: boolean): Promise<GitStageResult> {
    const ctx = await this.resolveContext(path);
    if (!ctx) return { success: false, code: 'GIT_NOT_A_REPO' };
    if (paths.length === 0) return { success: false, code: 'VALIDATION_ERROR' };

    const rootPaths: string[] = [];
    for (const item of paths) {
      if (!this.isSafeRelPath(item)) return { success: false, code: 'PATH_OUT_OF_BOUNDS' };
      const rootPath = this.toRootPath(item, ctx.prefix);
      if (!this.isWithinBoundary(ctx, rootPath)) {
        return { success: false, code: 'PATH_OUT_OF_BOUNDS' };
      }
      rootPaths.push(rootPath);
    }

    try {
      if (staged) {
        await runFile('git', ['add', '--', ...rootPaths], { cwd: ctx.topLevel });
      } else {
        try {
          await runFile('git', ['reset', '--', ...rootPaths], { cwd: ctx.topLevel });
        } catch {
          // unborn HEAD：reset 无 HEAD 可回退，退化为从索引移除
          await runFile('git', ['rm', '-r', '--cached', '--ignore-unmatch', '--', ...rootPaths], {
            cwd: ctx.topLevel,
          }).catch(() => undefined);
        }
      }
      return { success: true };
    } catch (err) {
      return { success: false, code: 'UNKNOWN', error: messageOf(err) };
    }
  }

  async commit(path: string, options: GitCommitOptions): Promise<GitCommitResult> {
    const ctx = await this.resolveContext(path);
    if (!ctx) return { success: false, code: 'GIT_NOT_A_REPO' };

    try {
      if (options.stageAll !== false) {
        await runFile('git', ['add', '-A', '--', ctx.prefix || '.'], { cwd: ctx.topLevel });
      }

      const committer = this.normalizeCommitter(options.committer);
      let message = options.message;
      if (committer?.coAuthorName && committer.coAuthorEmail) {
        const trailer = `Co-authored-by: ${committer.coAuthorName} <${committer.coAuthorEmail}>`;
        if (!message.includes(trailer)) {
          message = `${message.replace(/\s+$/, '')}\n\n${trailer}`;
        }
      }

      const env: NodeJS.ProcessEnv = { ...process.env };
      if (committer) {
        env.GIT_AUTHOR_NAME = committer.name;
        env.GIT_AUTHOR_EMAIL = committer.email;
        env.GIT_COMMITTER_NAME = committer.name;
        env.GIT_COMMITTER_EMAIL = committer.email;
      }

      const args = [
        '-c',
        `zag.coAuthorName=${committer?.coAuthorName ?? ''}`,
        '-c',
        `zag.coAuthorEmail=${committer?.coAuthorEmail ?? ''}`,
        'commit',
        '-m',
        message,
      ];
      const { stdout } = await runFile('git', args, { cwd: ctx.topLevel, env });
      const hash = stdout.match(/\[[^\]]*?\s([0-9a-f]{7,40})\]/)?.[1];
      return { success: true, ...(hash ? { commitHash: hash } : {}) };
    } catch (err) {
      const output = `${stdoutOf(err)}\n${stderrOf(err)}\n${messageOf(err)}`;
      if (/nothing to commit|no changes added|nothing added to commit/i.test(output)) {
        return { success: false, code: 'NOTHING_TO_COMMIT', error: '没有可提交的变更' };
      }
      return { success: false, code: 'UNKNOWN', error: messageOf(err) };
    }
  }

  async push(path: string, options: GitPushOptions = {}): Promise<GitPushResult> {
    if (
      (options.remote !== undefined && !this.isSafeRefName(options.remote)) ||
      (options.branch !== undefined && !this.isSafeRefName(options.branch))
    ) {
      return { success: false, code: 'VALIDATION_ERROR' };
    }
    const ctx = await this.resolveContext(path);
    if (!ctx) return { success: false, code: 'GIT_NOT_A_REPO' };

    const currentBranch = await runFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: ctx.topLevel,
    })
      .then(({ stdout }) => stdout.trim())
      .catch(() => '');

    const branch = options.branch || currentBranch;
    const remote = options.remote || 'origin';

    if (!currentBranch || currentBranch === 'HEAD') {
      return {
        success: false,
        branch: null,
        remote,
        code: 'PR_DETACHED_HEAD',
        error: '当前处于分离头状态，请先切换到分支',
      };
    }

    // 防御纵深：接口无 force 面，默认分支永不携带 --force（即便未来扩展参数）。
    const isDefault = DEFAULT_BRANCHES.has(branch) || DEFAULT_BRANCHES.has(currentBranch);
    if (isDefault && (options as { force?: boolean }).force === true) {
      return { success: false, code: 'PUSH_DEFAULT_BRANCH_BLOCKED' };
    }

    const hasUpstream = await runFile(
      'git',
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      { cwd: ctx.topLevel },
    )
      .then(({ stdout }) => stdout.trim().length > 0)
      .catch(() => false);

    const args = ['push'];
    if (options.setUpstream === true || !hasUpstream) args.push('--set-upstream');
    args.push(remote);
    if (branch) args.push(branch);

    try {
      await runFile('git', args, { cwd: ctx.topLevel });
      let ahead = 0;
      let behind = 0;
      try {
        const { stdout } = await runFile(
          'git',
          ['rev-list', '--left-right', '--count', '@{u}...HEAD'],
          { cwd: ctx.topLevel },
        );
        const [left, right] = stdout.trim().split(/\s+/);
        behind = Number(left) || 0;
        ahead = Number(right) || 0;
      } catch {
        // 无 upstream（例如 setUpstream=false 且远端无跟踪）时不阻塞推送成功回执
      }
      return { success: true, branch, remote, ahead, behind };
    } catch (err) {
      const output = `${stderrOf(err)}\n${stdoutOf(err)}\n${messageOf(err)}`;
      if (/non-fast-forward|fetch first|\[rejected\]|failed to push/i.test(output)) {
        return { success: false, branch, remote, code: 'PUSH_REJECTED_NON_FAST_FORWARD', error: '远端有新提交，请先拉取整合后重试' };
      }
      return { success: false, branch, remote, code: 'UNKNOWN', error: messageOf(err) };
    }
  }

  async prFallback(
    path: string,
    options: GitPrOptions,
  ): Promise<GitPrResult> {
    try {
      if (options.action === 'view') {
        const { stdout } = await runFile(
          'gh',
          ['pr', 'view', '--json', 'number,url,title,state,isDraft,baseRefName,headRefName'],
          { cwd: path },
        );
        const parsed = JSON.parse(stdout) as {
          number?: number;
          url?: string;
          title?: string;
          state?: string;
          isDraft?: boolean;
          baseRefName?: string;
          headRefName?: string;
        };
        if (typeof parsed.number !== 'number' || !parsed.url) {
          return { success: false, existed: false, code: 'GH_UNAVAILABLE' };
        }
        return {
          success: true,
          number: parsed.number,
          url: parsed.url,
          ...(typeof parsed.title === 'string' ? { title: parsed.title } : {}),
          ...(typeof parsed.state === 'string' ? { state: parsed.state } : {}),
          draft: parsed.isDraft === true,
          ...(typeof parsed.baseRefName === 'string' ? { baseBranch: parsed.baseRefName } : {}),
          ...(typeof parsed.headRefName === 'string' ? { headBranch: parsed.headRefName } : {}),
          existed: true,
        };
      }

      const args = ['pr', 'create', '--title', options.title ?? '', '--body', options.body ?? ''];
      if (options.baseBranch) args.push('--base', options.baseBranch);
      if (options.draft) args.push('--draft');
      const { stdout } = await runFile('gh', args, { cwd: path });
      const url = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .pop();
      if (!url || !/^https?:\/\//.test(url)) {
        return { success: false, existed: false, code: 'GH_UNAVAILABLE' };
      }
      const number = Number(url.match(/\/pull\/(\d+)/)?.[1]);
      return {
        success: true,
        ...(Number.isFinite(number) ? { number } : {}),
        url,
        existed: false,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      this.log.debug({ err, code }, 'gh pr fallback unavailable');
      return { success: false, existed: false, code: 'GH_UNAVAILABLE' };
    }
  }

  // ---------------------------------------------------------------------------
  // 内部实现
  // ---------------------------------------------------------------------------

  private async diffWorkingTree(ctx: GitContext, options: GitDiffOptions): Promise<GitDiffResult> {
    const hasHead = await runFile('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
      cwd: ctx.topLevel,
    })
      .then(() => true)
      .catch(() => false);
    const baseTree = hasHead ? 'HEAD' : GIT_EMPTY_TREE;

    const files = await this.diffFileEntries(ctx, ['diff', baseTree]);
    const untrackedRootPaths = await this.untrackedPaths(ctx);
    const untrackedSet = new Set(untrackedRootPaths);
    for (const rootPath of untrackedRootPaths) {
      const workspacePath = this.toWorkspacePath(rootPath, ctx.prefix);
      if (workspacePath === null) continue;
      const probe = this.probeFile(join(ctx.topLevel, rootPath));
      files.push({
        path: workspacePath,
        changeType: 'untracked',
        binary: probe.binary,
      });
    }

    let patch: string | undefined;
    let truncated = false;
    let sizeBytes = 0;
    if (options.filePath) {
      if (!this.isSafeRelPath(options.filePath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      const rootPath = this.toRootPath(options.filePath, ctx.prefix);
      if (!this.isWithinBoundary(ctx, rootPath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      const abs = join(ctx.topLevel, rootPath);
      const probe = this.probeFile(abs);
      if (untrackedSet.has(rootPath)) {
        if (probe.binary) {
          patch = '';
        } else if (probe.size > GIT_DIFF_MAX_BYTES) {
          patch = '';
          truncated = true;
          sizeBytes = probe.size;
        } else {
          const raw = await this.diffOutput(ctx, ['diff', '--no-index', '--', '/dev/null', rootPath]);
          ({ patch, truncated, sizeBytes } = this.truncatePatch(raw));
        }
      } else if (options.staged === true) {
        patch = await this.diffOutput(ctx, [
          'diff',
          '--cached',
          ...(hasHead ? [] : [GIT_EMPTY_TREE]),
          '--',
          rootPath,
        ]);
        ({ patch, truncated, sizeBytes } = this.truncatePatch(patch));
      } else if (options.staged === false) {
        patch = await this.diffOutput(ctx, ['diff', '--', rootPath]);
        ({ patch, truncated, sizeBytes } = this.truncatePatch(patch));
      } else {
        patch = await this.diffOutput(ctx, ['diff', baseTree, '--', rootPath]);
        ({ patch, truncated, sizeBytes } = this.truncatePatch(patch));
      }
      if (patch === undefined) patch = '';
    }

    return { files, ...(options.filePath ? { filePath: options.filePath } : {}), ...(patch !== undefined ? { patch } : {}), truncated, sizeBytes };
  }

  private async diffVsBase(ctx: GitContext, options: GitDiffOptions): Promise<GitDiffResult> {
    const baseBranch = options.baseBranch;
    if (!baseBranch) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' };
    }
    const baseRef = await this.resolveBaseRef(ctx, baseBranch);
    if (!baseRef) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' };
    }
    let mergeBase: string;
    try {
      mergeBase = (
        await runFile('git', ['merge-base', baseRef, 'HEAD'], { cwd: ctx.topLevel })
      ).stdout.trim();
    } catch {
      return { files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' };
    }
    if (!mergeBase) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' };
    }

    const files = await this.diffFileEntries(ctx, ['diff', mergeBase, 'HEAD']);

    let patch: string | undefined;
    let truncated = false;
    let sizeBytes = 0;
    if (options.filePath) {
      if (!this.isSafeRelPath(options.filePath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      const rootPath = this.toRootPath(options.filePath, ctx.prefix);
      if (!this.isWithinBoundary(ctx, rootPath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      patch = await this.diffOutput(ctx, ['diff', mergeBase, 'HEAD', '--', rootPath]);
      ({ patch, truncated, sizeBytes } = this.truncatePatch(patch));
    }

    return {
      files,
      baseBranch,
      ...(options.filePath ? { filePath: options.filePath } : {}),
      ...(patch !== undefined ? { patch } : {}),
      truncated,
      sizeBytes,
    };
  }

  private async diffCheckpointRange(ctx: GitContext, options: GitDiffOptions): Promise<GitDiffResult> {
    if (!options.fromRef) {
      return { files: [], truncated: false, sizeBytes: 0, code: 'VALIDATION_ERROR' };
    }
    const toTarget = options.toRef || (await this.buildDiskTree(ctx));
    const files = await this.diffFileEntries(ctx, ['diff', options.fromRef, toTarget]);

    let patch: string | undefined;
    let truncated = false;
    let sizeBytes = 0;
    if (options.filePath) {
      if (!this.isSafeRelPath(options.filePath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      const rootPath = this.toRootPath(options.filePath, ctx.prefix);
      if (!this.isWithinBoundary(ctx, rootPath)) {
        return { files, truncated: false, sizeBytes: 0, code: 'PATH_OUT_OF_BOUNDS' };
      }
      patch = await this.diffOutput(ctx, ['diff', options.fromRef, toTarget, '--', rootPath]);
      ({ patch, truncated, sizeBytes } = this.truncatePatch(patch));
    }

    return {
      files,
      fromRef: options.fromRef,
      toRef: options.toRef ?? null,
      ...(options.filePath ? { filePath: options.filePath } : {}),
      ...(patch !== undefined ? { patch } : {}),
      truncated,
      sizeBytes,
    };
  }

  private async buildDiskTree(ctx: GitContext): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'zag-git-diff-'));
    const indexFile = join(dir, 'index');
    const env = { ...process.env, GIT_INDEX_FILE: indexFile };
    try {
      const hasHead = await runFile('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
        cwd: ctx.topLevel,
      })
        .then(() => true)
        .catch(() => false);
      if (hasHead) {
        await runFile('git', ['read-tree', 'HEAD'], { cwd: ctx.topLevel, env });
      }
      await runFile('git', ['add', '-A', '--', ctx.prefix || '.'], { cwd: ctx.topLevel, env });
      const { stdout } = await runFile('git', ['write-tree'], { cwd: ctx.topLevel, env });
      return stdout.trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async diffOutput(ctx: GitContext, args: string[]): Promise<string> {
    try {
      const { stdout } = await runFile('git', args, { cwd: ctx.topLevel });
      return stdout;
    } catch (err) {
      // `git diff --no-index` 有差异时退出码 1，但 stdout 即 patch。
      return stdoutOf(err);
    }
  }

  private probeFile(absPath: string): { binary: boolean; size: number } {
    try {
      const stat = lstatSync(absPath);
      if (!stat.isFile()) return { binary: false, size: 0 };
      if (stat.size > GIT_DIFF_MAX_BYTES) return { binary: false, size: stat.size };
      const buffer = readFileSync(absPath);
      const window = buffer.subarray(0, Math.min(buffer.length, BINARY_SNIFF_BYTES));
      return { binary: window.includes(0), size: stat.size };
    } catch {
      return { binary: false, size: 0 };
    }
  }

  private truncatePatch(raw: string): { patch: string; truncated: boolean; sizeBytes: number } {
    const sizeBytes = Buffer.byteLength(raw, 'utf8');
    if (sizeBytes <= GIT_DIFF_MAX_BYTES) {
      return { patch: raw, truncated: false, sizeBytes };
    }
    const buffer = Buffer.from(raw, 'utf8').subarray(0, GIT_DIFF_MAX_BYTES);
    return { patch: buffer.toString('utf8'), truncated: true, sizeBytes };
  }

  private parseStatus(
    porcelain: string,
    prefix: string,
  ): { staged: GitFileEntry[]; unstaged: GitFileEntry[]; untracked: GitFileEntry[] } {
    const tokens = porcelain.split('\0');
    const staged: GitFileEntry[] = [];
    const unstaged: GitFileEntry[] = [];
    const untracked: GitFileEntry[] = [];

    for (let index = 0; index < tokens.length; index += 1) {
      const entry = tokens[index];
      if (!entry) continue;
      const x = entry[0];
      const y = entry[1];
      const rootPath = entry.slice(3);
      if (!rootPath) continue;

      let oldRootPath: string | undefined;
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        oldRootPath = tokens[index + 1];
        index += 1;
      }

      const path = this.toWorkspacePath(rootPath, prefix);
      if (path === null) continue;
      const oldPath =
        oldRootPath !== undefined ? this.toWorkspacePath(oldRootPath, prefix) ?? undefined : undefined;

      if (x === '?') {
        untracked.push({ path, changeType: 'untracked', binary: false });
        continue;
      }
      if (x !== ' ') {
        staged.push(this.statusEntry(path, oldPath, x));
      }
      if (y !== ' ') {
        unstaged.push(this.statusEntry(path, oldPath, y));
      }
    }

    return { staged, unstaged, untracked };
  }

  private statusEntry(
    path: string,
    oldPath: string | undefined,
    code: string,
  ): GitFileEntry {
    return {
      path,
      ...(oldPath ? { oldPath } : {}),
      changeType: this.changeTypeOf(code),
      binary: false,
    };
  }

  private changeTypeOf(code: string): GitFileChangeType {
    switch (code) {
      case 'A':
        return 'added';
      case 'D':
        return 'deleted';
      case 'R':
      case 'C':
        return 'renamed';
      case '?':
        return 'untracked';
      default:
        return 'modified';
    }
  }

  private fileEntry(path: string, stat: StatEntry): GitFileEntry {
    return {
      path,
      changeType: this.changeTypeOf('M'),
      binary: stat.binary,
      additions: stat.additions,
      deletions: stat.deletions,
    };
  }

  private applyStats(entries: GitFileEntry[], stats: Map<string, StatEntry>): void {
    for (const entry of entries) {
      const stat = stats.get(entry.path);
      if (!stat) continue;
      entry.binary = stat.binary;
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
    }
  }

  private async diffFileEntries(
    ctx: GitContext,
    diffArgs: string[],
  ): Promise<GitFileEntry[]> {
    const [command, ...rest] = diffArgs;
    const stats = await this.numstatMap(ctx, [command, '--numstat', '-z', ...rest]);
    const changes = await this.nameStatusMap(ctx, [command, '--name-status', '-z', ...rest]);

    const entries: GitFileEntry[] = [];
    for (const [rootPath, change] of changes) {
      const workspacePath = this.toWorkspacePath(rootPath, ctx.prefix);
      if (workspacePath === null) continue;
      const oldPath =
        change.oldPath !== undefined
          ? this.toWorkspacePath(change.oldPath, ctx.prefix) ?? undefined
          : undefined;
      const stat = stats.get(rootPath);
      entries.push({
        path: workspacePath,
        ...(oldPath ? { oldPath } : {}),
        changeType: change.changeType,
        binary: stat?.binary ?? false,
        additions: stat ? stat.additions : null,
        deletions: stat ? stat.deletions : null,
      });
    }
    for (const [rootPath, stat] of stats) {
      if (changes.has(rootPath)) continue;
      const workspacePath = this.toWorkspacePath(rootPath, ctx.prefix);
      if (workspacePath === null) continue;
      entries.push(this.fileEntry(workspacePath, stat));
    }
    return entries;
  }

  private async nameStatusMap(
    ctx: GitContext,
    args: string[],
  ): Promise<Map<string, { changeType: GitFileChangeType; oldPath?: string }>> {
    let stdout = '';
    try {
      ({ stdout } = await runFile('git', args, { cwd: ctx.topLevel }));
    } catch {
      return new Map();
    }
    const map = new Map<string, { changeType: GitFileChangeType; oldPath?: string }>();
    const tokens = stdout.split('\0');
    let index = 0;
    while (index < tokens.length) {
      const status = tokens[index];
      index += 1;
      if (!status) continue;
      const code = status[0];
      if (code === 'R' || code === 'C') {
        const oldPath = tokens[index];
        const newPath = tokens[index + 1];
        index += 2;
        if (!newPath) continue;
        map.set(newPath, { changeType: 'renamed', ...(oldPath ? { oldPath } : {}) });
        continue;
      }
      const path = tokens[index];
      index += 1;
      if (!path) continue;
      map.set(path, { changeType: this.changeTypeOf(code) });
    }
    return map;
  }

  private workspaceStatMap(
    stats: Map<string, StatEntry>,
    prefix: string,
  ): Map<string, StatEntry> {
    const result = new Map<string, StatEntry>();
    for (const [rootPath, stat] of stats) {
      const workspacePath = this.toWorkspacePath(rootPath, prefix);
      if (workspacePath !== null) result.set(workspacePath, stat);
    }
    return result;
  }

  private async numstatMap(ctx: GitContext, args: string[]): Promise<Map<string, StatEntry>> {
    let stdout = '';
    try {
      ({ stdout } = await runFile('git', [...args], { cwd: ctx.topLevel }));
    } catch {
      return new Map();
    }
    const map = new Map<string, StatEntry>();
    const tokens = stdout.split('\0');
    let index = 0;
    while (index < tokens.length) {
      const record = tokens[index];
      index += 1;
      if (!record) continue;
      const firstTab = record.indexOf('\t');
      const secondTab = record.indexOf('\t', firstTab + 1);
      if (firstTab < 0 || secondTab < 0) continue;
      const additions = record.slice(0, firstTab);
      const deletions = record.slice(firstTab + 1, secondTab);
      let rootPath = record.slice(secondTab + 1);
      if (!rootPath) {
        // rename / copy：`add\tdel\t\0old\0new\0`
        index += 1; // 跳过 old
        rootPath = tokens[index] ?? '';
        index += 1;
      }
      if (!rootPath) continue;
      const binary = additions === '-' || deletions === '-';
      map.set(rootPath, {
        binary,
        additions: binary ? null : Number(additions),
        deletions: binary ? null : Number(deletions),
      });
    }
    return map;
  }

  private async untrackedPaths(ctx: GitContext): Promise<string[]> {
    try {
      const { stdout } = await runFile(
        'git',
        ['ls-files', '-o', '-z', '--exclude-standard'],
        { cwd: ctx.topLevel },
      );
      return stdout.split('\0').filter(Boolean);
    } catch {
      return [];
    }
  }

  private async resolveContext(path: string): Promise<GitContext | null> {
    try {
      const top = (
        await runFile('git', ['rev-parse', '--show-toplevel'], { cwd: path })
      ).stdout.trim();
      if (!top) return null;
      const topLevel = realpathSync(top);
      const boundary = realpathSync(path);
      if (!isWithin(topLevel, boundary)) return null;
      const rel = relative(topLevel, boundary);
      const prefix = rel === '' ? '' : rel.split(sep).join('/');
      return { topLevel, boundary, prefix };
    } catch {
      return null;
    }
  }

  private async resolveBaseRef(ctx: GitContext, baseBranch: string): Promise<string | null> {
    const candidates = [baseBranch, `refs/remotes/origin/${baseBranch}`];
    for (const ref of candidates) {
      try {
        await runFile('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: ctx.topLevel });
        return ref;
      } catch {
        // 继续候选
      }
    }
    return null;
  }

  private isSafeRelPath(path: string): boolean {
    if (!path || path.includes('\0') || isAbsolute(path)) return false;
    const segments = path.split(/[\\/]/);
    return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  }

  /** 引用名/分支名形态校验（拒绝选项注入、空白与控制字符）。 */
  private isSafeRefName(value: string): boolean {
    if (!value || value.length > 255) return false;
    if (value.startsWith('-')) return false;
    if (/[\s\0\r\n~^:?*\[\\]/.test(value)) return false;
    if (value.includes('..') || value.endsWith('.') || value.endsWith('.lock')) return false;
    return true;
  }

  private toRootPath(workspacePath: string, prefix: string): string {
    return prefix ? `${prefix}/${workspacePath}` : workspacePath;
  }

  private toWorkspacePath(rootPath: string, prefix: string): string | null {
    if (!prefix) return rootPath;
    const marker = `${prefix}/`;
    return rootPath.startsWith(marker) ? rootPath.slice(marker.length) : null;
  }

  private isWithinBoundary(ctx: GitContext, rootPath: string): boolean {
    const abs = join(ctx.topLevel, rootPath);
    if (existsSync(abs)) {
      try {
        return isWithin(ctx.boundary, realpathSync(abs));
      } catch {
        return false;
      }
    }
    try {
      return isWithin(ctx.boundary, realpathSync(dirname(abs)));
    } catch {
      return false;
    }
  }

  private normalizeCommitter(committer?: GitCommitter): GitCommitter | undefined {
    if (!committer || typeof committer !== 'object') return undefined;
    const { name, email } = committer;
    if (typeof name !== 'string' || name.trim().length === 0) return undefined;
    if (typeof email !== 'string' || email.trim().length === 0) return undefined;
    const controlFree = (value: string): boolean => !/[\r\n\0]/.test(value);
    if (!controlFree(name) || !controlFree(email)) return undefined;

    const coAuthorName = committer.coAuthorName?.trim();
    const coAuthorEmail = committer.coAuthorEmail?.trim();
    if (
      coAuthorName &&
      coAuthorEmail &&
      controlFree(coAuthorName) &&
      controlFree(coAuthorEmail)
    ) {
      return { name, email, coAuthorName, coAuthorEmail };
    }
    return { name, email };
  }
}

export const gitHandler = new GitHandler();
