export type UnifiedDiffLineType = 'add' | 'del' | 'context' | 'hunk';

export interface UnifiedDiffLine {
  type: UnifiedDiffLineType;
  text: string;
  /** 删除行/上下文行携带（旧文件行号） */
  oldLineNumber?: number;
  /** 新增行/上下文行携带（新文件行号） */
  newLineNumber?: number;
}

/** 512KB 截断后的收尾提示（后端 `truncated` 标注同口径） */
export const UNIFIED_DIFF_TRUNCATED_NOTICE = '内容已截断';

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * 解析单文件 unified diff patch（`git diff` 输出）：
 * - `@@ -a,b +c,d @@` hunk 头（容忍尾部缺失/截断）
 * - 双栏行号：删除行只带旧行号，新增行只带新行号，上下文行两者都带
 * - 忽略 `diff --git` / `index` / `---` / `+++` / `\ No newline at end of file` 元信息
 * - CRLF 归一与截断尾部容错（不抛错，最后一行按已给前缀解析）
 */
export function parseUnifiedDiff(patch: string): UnifiedDiffLine[] {
  const normalized = (patch ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return [];

  const rawLines = normalized.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();

  const result: UnifiedDiffLine[] = [];
  let inHunk = false;
  let oldLine = 1;
  let newLine = 1;

  for (const raw of rawLines) {
    if (raw.startsWith('@@')) {
      const match = HUNK_HEADER.exec(raw);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      inHunk = true;
      result.push({ type: 'hunk', text: raw });
      continue;
    }

    if (!inHunk) continue;
    if (raw.startsWith('\\')) continue;

    if (raw.startsWith('+')) {
      result.push({ type: 'add', text: raw.slice(1), newLineNumber: newLine });
      newLine += 1;
    } else if (raw.startsWith('-')) {
      result.push({ type: 'del', text: raw.slice(1), oldLineNumber: oldLine });
      oldLine += 1;
    } else if (raw.startsWith(' ')) {
      result.push({ type: 'context', text: raw.slice(1), oldLineNumber: oldLine, newLineNumber: newLine });
      oldLine += 1;
      newLine += 1;
    } else {
      // 空行或截断产生的非标准行：按上下文行容错
      result.push({ type: 'context', text: raw, oldLineNumber: oldLine, newLineNumber: newLine });
      oldLine += 1;
      newLine += 1;
    }
  }

  return result;
}
