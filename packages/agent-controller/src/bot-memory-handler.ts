import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const BOT_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const BOT_MEMORY_ALLOWED_FILES = new Set(['SOUL.md', 'MEMORY.md']);
export const BOT_MEMORY_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB

export interface BotMemoryReadRequest {
  workingDirectoryPath: string;
  slug: string;
  file: string;
}

export interface BotMemoryWriteRequest {
  workingDirectoryPath: string;
  slug: string;
  file: string;
  content: string;
  expectedSha256?: string | null;
}

export interface BotMemoryResult {
  success: boolean;
  path: string;
  content?: string;
  sha256?: string;
  error?: string;
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === '') return true;
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  return true;
}

function mapFsError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not found';
  if (code === 'EACCES' || code === 'EPERM') return 'permission denied';
  if (code === 'EFBIG' || code === 'ERR_FS_FILE_TOO_LARGE') return 'file too large';
  return 'permission denied';
}

export class BotMemoryHandler {
  private validateInputs(
    workingDirectoryPath: string,
    slug: string,
    file: string,
  ): { ok: true; relPath: string; root: string; botDir: string; filePath: string } | { ok: false; result: BotMemoryResult } {
    const safeSlug = String(slug ?? '').trim();
    const safeFile = String(file ?? '').trim();
    const relPath = `.zag/bots/${safeSlug}/${safeFile}`;

    if (!BOT_SLUG_REGEX.test(safeSlug)) {
      return { ok: false, result: { success: false, path: relPath, error: 'invalid slug' } };
    }
    if (!BOT_MEMORY_ALLOWED_FILES.has(safeFile)) {
      return { ok: false, result: { success: false, path: relPath, error: 'invalid file' } };
    }
    if (!workingDirectoryPath || !isAbsolute(workingDirectoryPath)) {
      return { ok: false, result: { success: false, path: relPath, error: 'path out of bounds' } };
    }

    const root = resolve(workingDirectoryPath);
    const botDir = resolve(root, '.zag', 'bots', safeSlug);
    const filePath = resolve(botDir, safeFile);
    if (!isWithinRoot(root, botDir) || !isWithinRoot(root, filePath)) {
      return { ok: false, result: { success: false, path: relPath, error: 'path out of bounds' } };
    }

    return { ok: true, relPath, root, botDir, filePath };
  }

  private async checkRealBounds(root: string, target: string): Promise<boolean> {
    let realRoot: string;
    try {
      realRoot = await realpath(root);
    } catch {
      return false;
    }

    let cursor = target;
    while (true) {
      try {
        const realCursor = await realpath(cursor);
        return isWithinRoot(realRoot, realCursor);
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        if (code !== 'ENOENT') return false;
        const parent = dirname(cursor);
        if (parent === cursor) return false;
        cursor = parent;
      }
    }
  }

  async read(req: BotMemoryReadRequest): Promise<BotMemoryResult> {
    const validated = this.validateInputs(req.workingDirectoryPath, req.slug, req.file);
    if (!validated.ok) return validated.result;
    const { relPath, root, filePath } = validated;

    const inBounds = await this.checkRealBounds(root, filePath);
    if (!inBounds) {
      return { success: false, path: relPath, error: 'path out of bounds' };
    }

    try {
      const info = await stat(filePath);
      if (!info.isFile()) {
        return { success: false, path: relPath, error: 'not found' };
      }
      if (info.size > BOT_MEMORY_MAX_FILE_BYTES) {
        return { success: false, path: relPath, error: 'file too large' };
      }
      const content = await readFile(filePath, 'utf8');
      if (Buffer.byteLength(content, 'utf8') > BOT_MEMORY_MAX_FILE_BYTES) {
        return { success: false, path: relPath, error: 'file too large' };
      }
      return {
        success: true,
        path: relPath,
        content,
        sha256: sha256Hex(content),
      };
    } catch (err) {
      return { success: false, path: relPath, error: mapFsError(err) };
    }
  }

  async write(req: BotMemoryWriteRequest): Promise<BotMemoryResult> {
    const validated = this.validateInputs(req.workingDirectoryPath, req.slug, req.file);
    if (!validated.ok) return validated.result;
    const { relPath, root, botDir, filePath } = validated;

    if (typeof req.content !== 'string') {
      return { success: false, path: relPath, error: 'invalid file' };
    }
    if (Buffer.byteLength(req.content, 'utf8') > BOT_MEMORY_MAX_FILE_BYTES) {
      return { success: false, path: relPath, error: 'file too large' };
    }

    const inBounds = await this.checkRealBounds(root, filePath);
    if (!inBounds) {
      return { success: false, path: relPath, error: 'path out of bounds' };
    }

    // 校验 expectedSha256（若提供且当前文件存在）
    if (req.expectedSha256) {
      try {
        const currentContent = await readFile(filePath, 'utf8');
        const actualSha = sha256Hex(currentContent);
        if (actualSha !== req.expectedSha256) {
          return { success: false, path: relPath, error: 'sha256_mismatch' };
        }
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        if (code !== 'ENOENT') {
          return { success: false, path: relPath, error: mapFsError(err) };
        }
      }
    }

    try {
      await mkdir(botDir, { recursive: true });
      const dirInBounds = await this.checkRealBounds(root, botDir);
      if (!dirInBounds) {
        return { success: false, path: relPath, error: 'path out of bounds' };
      }

      const targetInBounds = await this.checkRealBounds(root, filePath);
      if (!targetInBounds) {
        return { success: false, path: relPath, error: 'path out of bounds' };
      }

      const tmpPath = join(botDir, `.${req.file}.${randomUUID()}.tmp`);
      await writeFile(tmpPath, req.content, 'utf8');
      try {
        await rename(tmpPath, filePath);
      } catch (err) {
        await unlink(tmpPath).catch(() => undefined);
        throw err;
      }

      return {
        success: true,
        path: relPath,
        sha256: sha256Hex(req.content),
      };
    } catch (err) {
      return { success: false, path: relPath, error: mapFsError(err) };
    }
  }
}

export const botMemoryHandler = new BotMemoryHandler();
