/**
 * Markdown sourcepos ↔ 源文 offset 映射（提案 §5.2 实现点 3）。
 *
 * `data-sourcepos="startLine:startCol-endLine:endCol"`（hast `position`）
 * 经行偏移表换算为源文 offset 区间；无法可靠映射（无 sourcepos / 跨越
 * 代码块、表格、图片等）时判定「不可映射」。
 */

export interface SourcePos {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

/** 按行累加的 offset 表：lineOffsets[i] = 第 i+1 行（1-based）起始 offset */
export function buildLineOffsets(source: string): number[] {
  const offsets: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') offsets.push(i + 1);
  }
  return offsets;
}

/** 解析 `startLine:startCol-endLine:endCol`；非法返回 null */
export function parseSourcePos(raw: string | null | undefined): SourcePos | null {
  if (!raw) return null;
  const match = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const [, sl, sc, el, ec] = match.map(Number) as unknown as [number, number, number, number, number];
  if (sl < 1 || el < sl) return null;
  return { startLine: sl, startCol: sc, endLine: el, endCol: ec };
}

/**
 * sourcepos → 源文 offset 区间。列号按 1-based、字符级。
 * 行号超出源文行数视为不可映射（返回 null）。
 */
export function sourcePosToOffsets(
  pos: SourcePos,
  source: string,
  lineOffsets: number[] = buildLineOffsets(source),
): { startOffset: number; endOffset: number } | null {
  const lineCount = lineOffsets.length;
  if (pos.startLine > lineCount || pos.endLine > lineCount) return null;
  const startOffset = lineOffsets[pos.startLine - 1] + (pos.startCol - 1);
  const endOffset = lineOffsets[pos.endLine - 1] + (pos.endCol - 1);
  if (startOffset < 0 || endOffset > source.length || endOffset < startOffset) return null;
  return { startOffset, endOffset };
}

/** 区间并集：跨块选择合并为覆盖两块的最小闭区间 */
export function unionOffsets(
  a: { startOffset: number; endOffset: number },
  b: { startOffset: number; endOffset: number },
): { startOffset: number; endOffset: number } {
  return {
    startOffset: Math.min(a.startOffset, b.startOffset),
    endOffset: Math.max(a.endOffset, b.endOffset),
  };
}

export interface SourceRange {
  startOffset: number;
  endOffset: number;
}

/**
 * 按源文段落块边界返回包含指定 offset / 区间的最小块范围。
 * 块以空行分隔；用于 DOM 索引不可用且字符串检索失败时的块级兜底。
 */
export function blockRangeAtOffset(
  source: string,
  lineOffsets: number[],
  offsetOrRange: number | SourceRange,
): SourceRange | null {
  if (!source || lineOffsets.length === 0) return null;
  const target = typeof offsetOrRange === 'number'
    ? { startOffset: offsetOrRange, endOffset: offsetOrRange }
    : offsetOrRange;
  if (
    !Number.isFinite(target.startOffset) ||
    !Number.isFinite(target.endOffset) ||
    target.startOffset < 0 ||
    target.endOffset > source.length ||
    target.endOffset < target.startOffset
  ) {
    return null;
  }

  let startLine = 0;
  for (let i = 0; i < lineOffsets.length; i++) {
    if (lineOffsets[i] <= target.startOffset) startLine = i;
    else break;
  }

  const lineBounds = (index: number): SourceRange => {
    const start = lineOffsets[index];
    const next = index + 1 < lineOffsets.length ? lineOffsets[index + 1] : source.length;
    let end = next;
    if (end > start && source[end - 1] === '\n') end -= 1;
    return { startOffset: start, endOffset: end };
  };
  const isBlank = (index: number): boolean => {
    const { startOffset, endOffset } = lineBounds(index);
    return source.slice(startOffset, endOffset).trim() === '';
  };

  let firstLine = Math.min(startLine, lineOffsets.length - 1);
  // 若起点落在空行，尽量向相邻非空块靠拢
  if (isBlank(firstLine)) {
    let left = firstLine;
    let right = firstLine;
    while (left > 0 && isBlank(left)) left -= 1;
    while (right < lineOffsets.length - 1 && isBlank(right)) right += 1;
    firstLine = !isBlank(left) ? left : !isBlank(right) ? right : firstLine;
  }
  let lastLine = firstLine;
  while (lastLine < lineOffsets.length - 1 && lineOffsets[lastLine + 1] <= target.endOffset) {
    lastLine += 1;
  }

  let top = firstLine;
  while (top > 0 && !isBlank(top - 1)) top -= 1;
  let bottom = lastLine;
  while (bottom < lineOffsets.length - 1 && !isBlank(bottom + 1)) bottom += 1;
  if (isBlank(firstLine) && isBlank(lastLine)) {
    top = firstLine;
    bottom = lastLine;
  }
  const startOffset = lineBounds(top).startOffset;
  const endOffset = lineBounds(bottom).endOffset;
  if (startOffset >= endOffset) return null;
  return { startOffset, endOffset };
}

/**
 * 判定选择是否可映射到原文：两个锚点均能解析出 sourcepos 且换算成功。
 * @deprecated 生产路径改用 `markdown-selection.ts` 的 `resolveMarkdownSelection`。
 */
export function mapSelectionToSource(
  anchorRaw: string | null | undefined,
  focusRaw: string | null | undefined,
  source: string,
  lineOffsets: number[] = buildLineOffsets(source),
): { startOffset: number; endOffset: number } | null {
  const anchorPos = parseSourcePos(anchorRaw);
  const focusPos = parseSourcePos(focusRaw);
  if (!anchorPos || !focusPos) return null;
  const anchorOffsets = sourcePosToOffsets(anchorPos, source, lineOffsets);
  const focusOffsets = sourcePosToOffsets(focusPos, source, lineOffsets);
  if (!anchorOffsets || !focusOffsets) return null;
  return unionOffsets(anchorOffsets, focusOffsets);
}
