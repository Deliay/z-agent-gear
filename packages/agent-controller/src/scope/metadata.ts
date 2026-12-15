import { promises as nodeFsPromises, constants as nodeFsConstants } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { ScopeError } from './errors.js';

/** MongoDB ObjectId hex（scopeId 唯一合法形状，禁止路径注入）。 */
const SCOPE_ID_RE = /^[a-f0-9]{24}$/;

export function isValidScopeId(value: unknown): value is string {
  return typeof value === 'string' && SCOPE_ID_RE.test(value);
}

export function assertScopeId(value: unknown): asserts value is string {
  if (!isValidScopeId(value)) {
    throw new ScopeError('INVALID_PAYLOAD', 'invalid scopeId');
  }
}

export interface ScopeDockerProxyMetadata {
  enabled: boolean;
  socketPath: string;
  pid?: number;
}

export interface ScopeMetadata {
  version: 1;
  scopeId: string;
  generation: number;
  cgroupPath: string;
  tmpPath: string;
  composeProjectName: string;
  dockerProxy: ScopeDockerProxyMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface ScopePaths {
  rootDir: string;
  scopeDir: string;
  metadataPath: string;
  tmpPath: string;
  socketPath: string;
}

/** 元数据存储依赖的 fs 最小面（测试可注入 fake）。 */
export interface ScopeMetadataFs {
  mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<void>;
  writeFile(
    path: string,
    data: string,
    options?: { encoding?: BufferEncoding; mode?: number },
  ): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  readFile(path: string, encoding: BufferEncoding): Promise<string>;
  readdir(path: string): Promise<string[]>;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  access(path: string, mode?: number): Promise<void>;
}

const DEFAULT_FS: ScopeMetadataFs = {
  async mkdir(path, options) {
    await nodeFsPromises.mkdir(path, options);
  },
  async writeFile(path, data, options) {
    await nodeFsPromises.writeFile(path, data, options);
  },
  async rename(oldPath, newPath) {
    await nodeFsPromises.rename(oldPath, newPath);
  },
  async readFile(path, encoding) {
    return nodeFsPromises.readFile(path, encoding);
  },
  async readdir(path) {
    return nodeFsPromises.readdir(path);
  },
  async rm(path, options) {
    await nodeFsPromises.rm(path, options);
  },
  async chmod(path, mode) {
    await nodeFsPromises.chmod(path, mode);
  },
  async access(path, mode) {
    await nodeFsPromises.access(path, mode ?? nodeFsConstants.F_OK);
  },
};

export const DEFAULT_SCOPE_ROOT_DIRNAME = 'workflow-scopes';

export function defaultScopeRootDir(home: string = homedir()): string {
  return join(home, '.zag', DEFAULT_SCOPE_ROOT_DIRNAME);
}

export interface ScopeMetadataStoreOptions {
  /** 覆盖根目录（测试用）；缺省 `~/.zag/workflow-scopes`。 */
  root?: string;
  fs?: Partial<ScopeMetadataFs>;
  /** 测试注入 homedir。 */
  homeDir?: string;
  now?: () => Date;
}

function errnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? code : undefined;
}

function isNotFound(error: unknown): boolean {
  const code = errnoCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function sanitizeMetadata(input: ScopeMetadata): ScopeMetadata {
  assertScopeId(input.scopeId);
  const dockerProxy: ScopeDockerProxyMetadata = {
    enabled: input.dockerProxy.enabled === true,
    socketPath: input.dockerProxy.socketPath,
    ...(typeof input.dockerProxy.pid === 'number' ? { pid: input.dockerProxy.pid } : {}),
  };
  return {
    version: 1,
    scopeId: input.scopeId,
    generation: input.generation,
    cgroupPath: input.cgroupPath,
    tmpPath: input.tmpPath,
    composeProjectName: input.composeProjectName,
    dockerProxy,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  };
}

function parseMetadata(raw: string, expectedScopeId: string): ScopeMetadata | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (obj.scopeId !== expectedScopeId || !isValidScopeId(obj.scopeId)) return null;
  if (typeof obj.generation !== 'number' || !Number.isInteger(obj.generation) || obj.generation < 0) {
    return null;
  }
  if (
    typeof obj.cgroupPath !== 'string' ||
    typeof obj.tmpPath !== 'string' ||
    typeof obj.composeProjectName !== 'string' ||
    typeof obj.createdAt !== 'string' ||
    typeof obj.updatedAt !== 'string'
  ) {
    return null;
  }
  const proxyRaw = obj.dockerProxy;
  if (!proxyRaw || typeof proxyRaw !== 'object' || Array.isArray(proxyRaw)) return null;
  const proxy = proxyRaw as Record<string, unknown>;
  if (typeof proxy.enabled !== 'boolean' || typeof proxy.socketPath !== 'string') return null;
  if (proxy.pid !== undefined && (typeof proxy.pid !== 'number' || !Number.isFinite(proxy.pid))) {
    return null;
  }
  return {
    version: 1,
    scopeId: obj.scopeId,
    generation: obj.generation,
    cgroupPath: obj.cgroupPath,
    tmpPath: obj.tmpPath,
    composeProjectName: obj.composeProjectName,
    dockerProxy: {
      enabled: proxy.enabled,
      socketPath: proxy.socketPath,
      ...(typeof proxy.pid === 'number' ? { pid: proxy.pid } : {}),
    },
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

/**
 * 进程域本地元数据存储（提案 §4.3/§5.4）：
 * - 路径固定 `<root>/<scopeId>.json`、`<root>/<scopeId>/tmp`、`<root>/<scopeId>/docker.sock`；
 * - scopeId 仅允许 ObjectId hex，所有路径由校验后的 scopeId 派生；
 * - 原子写（同目录临时文件 + rename），目录 0700 / 文件 0600；
 * - 不存任何凭据/secret。
 */
export class ScopeMetadataStore {
  private readonly rootDir: string;
  private readonly fs: ScopeMetadataFs;

  constructor(options: ScopeMetadataStoreOptions = {}) {
    this.rootDir = options.root ?? defaultScopeRootDir(options.homeDir);
    this.fs = { ...DEFAULT_FS, ...(options.fs ?? {}) };
  }

  get root(): string {
    return this.rootDir;
  }

  paths(scopeId: string): ScopePaths {
    assertScopeId(scopeId);
    const scopeDir = join(this.rootDir, scopeId);
    const normalizedRoot = this.rootDir.endsWith(sep) ? this.rootDir : `${this.rootDir}${sep}`;
    if (!scopeDir.startsWith(normalizedRoot)) {
      throw new ScopeError('INVALID_PAYLOAD', 'invalid scope path');
    }
    return {
      rootDir: this.rootDir,
      scopeDir,
      metadataPath: join(this.rootDir, `${scopeId}.json`),
      tmpPath: join(scopeDir, 'tmp'),
      socketPath: join(scopeDir, 'docker.sock'),
    };
  }

  async ensureRoot(): Promise<void> {
    await this.fs.mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    try {
      await this.fs.chmod(this.rootDir, 0o700);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async ensureScopeDirs(scopeId: string): Promise<ScopePaths> {
    const paths = this.paths(scopeId);
    await this.ensureRoot();
    await this.fs.mkdir(paths.scopeDir, { recursive: true, mode: 0o700 });
    await this.fs.chmod(paths.scopeDir, 0o700);
    await this.fs.mkdir(paths.tmpPath, { recursive: true, mode: 0o700 });
    await this.fs.chmod(paths.tmpPath, 0o700);
    return paths;
  }

  async save(metadata: ScopeMetadata): Promise<void> {
    const sanitized = sanitizeMetadata(metadata);
    const paths = this.paths(sanitized.scopeId);
    await this.ensureRoot();
    // 临时文件与目标同目录（确保 rename 同文件系统原子替换）。
    const tmpFile = join(
      this.rootDir,
      `.${sanitized.scopeId}.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );
    try {
      await this.fs.writeFile(tmpFile, JSON.stringify(sanitized, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      try {
        await this.fs.chmod(tmpFile, 0o600);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      await this.fs.rename(tmpFile, paths.metadataPath);
      try {
        await this.fs.chmod(paths.metadataPath, 0o600);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    } catch (error) {
      await this.fs.rm(tmpFile, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async load(scopeId: string): Promise<ScopeMetadata | null> {
    const paths = this.paths(scopeId);
    let raw: string;
    try {
      raw = await this.fs.readFile(paths.metadataPath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    return parseMetadata(raw, scopeId);
  }

  /** 扫描根目录下合法元数据；损坏文件/非 scopeId 文件/目录一律忽略（adopt 安全）。 */
  async scan(): Promise<ScopeMetadata[]> {
    let entries: string[];
    try {
      entries = await this.fs.readdir(this.rootDir);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const result: ScopeMetadata[] = [];
    for (const entry of entries) {
      const match = /^([a-f0-9]{24})\.json$/.exec(entry);
      if (!match) continue;
      const scopeId = match[1];
      try {
        const meta = await this.load(scopeId);
        if (meta && meta.scopeId === scopeId) result.push(meta);
      } catch {
        // 损坏/不可读条目忽略，不阻断 adopt。
      }
    }
    result.sort((a, b) => a.scopeId.localeCompare(b.scopeId));
    return result;
  }

  async list(): Promise<ScopeMetadata[]> {
    return this.scan();
  }

  async deleteMetadata(scopeId: string): Promise<void> {
    const paths = this.paths(scopeId);
    try {
      await this.fs.rm(paths.metadataPath, { force: true });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async deleteScopeDir(scopeId: string): Promise<void> {
    const paths = this.paths(scopeId);
    try {
      await this.fs.rm(paths.scopeDir, { recursive: true, force: true });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  /** 删除元数据文件 + 域目录（幂等）。 */
  async delete(scopeId: string): Promise<void> {
    await this.deleteMetadata(scopeId);
    await this.deleteScopeDir(scopeId);
  }

  async scopeDirExists(scopeId: string): Promise<boolean> {
    const paths = this.paths(scopeId);
    try {
      await this.fs.access(paths.scopeDir);
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      return false;
    }
  }
}
