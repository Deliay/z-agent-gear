import type { MarkdownSelectionResolution, ReviewAnchor } from './types';
import {
  buildLineOffsets,
  parseSourcePos,
  sourcePosToOffsets,
  type SourceRange,
} from './markdown-sourcepos';

/**
 * Markdown 选区 → 源文区间精确映射（提案 §3.3 / 实现计划 FE-2）。
 *
 * 三级降级：块内 DOM 文本节点索引（dom-exact）→ 块源文唯一字符串检索（search）→
 * 所在块区间（block）。纯空白/空选区返回 null；DOM 索引按块内渲染文本对齐源文，
 * 跳过行内标记符号。
 */

interface VisibleChar {
  char: string;
  start: number;
  end: number;
}

export interface RenderedIndex {
  /** 渲染文本与块源文逐字对齐成功（无丢失/未识别语法） */
  exact: boolean;
  renderedText: string;
  blockSource: string;
  /** 渲染文本每个字符对应的块内源文起止偏移 */
  charOffsets: Array<{ start: number; end: number }>;
  /** 渲染文本边界偏移 → 块内源文偏移 */
  renderedOffsetToSource(renderedOffset: number, edge: 'start' | 'end'): number | null;
  /** DOM 点 → 块内渲染文本偏移 */
  domPointToRenderedOffset(node: Node, offset: number): number | null;
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeEntity(entity: string): string | null {
  if (entity.startsWith('#x') || entity.startsWith('#X')) {
    const code = Number.parseInt(entity.slice(2), 16);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : null;
  }
  if (entity.startsWith('#')) {
    const code = Number.parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : null;
  }
  return ENTITY_MAP[entity] ?? null;
}

function isEscapablePunctuation(ch: string): boolean {
  return ch !== '' && '\\`*_{}[]()#+-.!>~|'.includes(ch);
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00a0';
}

/** 抽取块源文中实际可见的字符及其源文偏移（跳过 Markdown 语法标记） */
function extractVisibleChars(source: string): VisibleChar[] {
  const visible: VisibleChar[] = [];
  const len = source.length;
  let i = 0;
  let atLineStart = true;
  let inFence = false;
  let fenceChar = '';
  let fenceLength = 0;

  const skipBlockPrefix = (): void => {
    if (!atLineStart) return;
    let j = i;
    const rest = source.slice(i);
    // 标题 #
    const heading = /^#{1,6}\s+/.exec(rest);
    if (heading) {
      i += heading[0].length;
      return;
    }
    // 引用 >
    const quote = /^>\s?/.exec(rest);
    if (quote) {
      i += quote[0].length;
      j = i;
    }
    // 无序 / 有序列表标记
    const unordered = /^[-*+]\s+/.exec(source.slice(i));
    if (unordered) {
      i += unordered[0].length;
    } else {
      const ordered = /^\d+[.)]\s+/.exec(source.slice(i));
      if (ordered) i += ordered[0].length;
    }
    // 任务列表复选框
    const checkbox = /^\[[ xX]\]\s+/.exec(source.slice(i));
    if (checkbox) i += checkbox[0].length;
    // 分隔线
    if (/^(?:---+|\*\*\*+|___+)\s*(?:\n|$)/.test(source.slice(j))) {
      const nl = source.indexOf('\n', j);
      const lineEnd = nl >= 0 ? nl + 1 : len;
      if (source.slice(j, lineEnd).trim() !== '') {
        // 只有整行确实是分隔线才跳过
        if (/^(?:---+|\*\*\*+|___+)\s*$/.test(source.slice(j, lineEnd).trim())) {
          i = lineEnd;
          atLineStart = true;
          return;
        }
      }
    }
  };

  while (i < len) {
    if (atLineStart) {
      const nl = source.indexOf('\n', i);
      const lineEnd = nl >= 0 ? nl : len;
      const nextLineStart = nl >= 0 ? nl + 1 : len;
      const line = source.slice(i, lineEnd);
      if (inFence) {
        const trimmed = line.replace(/^ {0,3}/, '');
        const closing = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
        if (closing && closing[1][0] === fenceChar && closing[1].length >= fenceLength) {
          i = nextLineStart;
          inFence = false;
          atLineStart = true;
          continue;
        }
        // 围栏内部按字面量处理（#、*、_ 等都不是 Markdown 语法）
        atLineStart = false;
      } else {
        const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
        if (opening) {
          fenceChar = opening[1][0];
          fenceLength = opening[1].length;
          inFence = true;
          i = nextLineStart;
          atLineStart = true;
          continue;
        }
        skipBlockPrefix();
        if (i >= len) break;
        atLineStart = false;
      }
    }
    const ch = source[i];

    if (inFence) {
      visible.push({ char: ch, start: i, end: i + 1 });
      i += 1;
      if (ch === '\n') atLineStart = true;
      continue;
    }

    if (ch === '\n') {
      visible.push({ char: '\n', start: i, end: i + 1 });
      i += 1;
      atLineStart = true;
      continue;
    }

    if (ch === '\\' && i + 1 < len && isEscapablePunctuation(source[i + 1])) {
      visible.push({ char: source[i + 1], start: i + 1, end: i + 2 });
      i += 2;
      continue;
    }

    if (ch === '`') {
      let run = 0;
      while (i + run < len && source[i + run] === '`') run += 1;
      i += run;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      // 跳过强调/删除线标记；若为未识别字面量，对齐阶段会标记 exact=false
      i += 1;
      continue;
    }

    if (ch === '!' && i + 1 < len && source[i + 1] === '[') {
      i += 2;
      continue;
    }

    if (ch === '[') {
      i += 1;
      continue;
    }

    if (ch === ']') {
      if (i + 1 < len && source[i + 1] === '(') {
        let depth = 0;
        let j = i + 1;
        while (j < len) {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === '(') depth += 1;
          else if (source[j] === ')') {
            depth -= 1;
            if (depth === 0) {
              j += 1;
              break;
            }
          }
          j += 1;
        }
        i = j;
        continue;
      }
      if (i + 1 < len && source[i + 1] === '[') {
        const close = source.indexOf(']', i + 2);
        i = close >= 0 ? close + 1 : i + 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '<') {
      const rest = source.slice(i);
      const autolink = /^<((?:[a-zA-Z][a-zA-Z0-9+.-]*:[^>\s]+)|(?:[^>\s@]+@[^>\s]+))>/.exec(rest);
      if (autolink) {
        const inner = autolink[1];
        for (let k = 0; k < inner.length; k++) {
          visible.push({ char: inner[k], start: i + 1 + k, end: i + 1 + k + 1 });
        }
        i += autolink[0].length;
        continue;
      }
      if (/^<\/?[a-zA-Z][^>]*>/.test(rest) || /^<!--/.test(rest)) {
        const close = rest.indexOf('>');
        i = close >= 0 ? i + close + 1 : len;
        continue;
      }
      visible.push({ char: '<', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === '&') {
      const entityMatch = /^&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/.exec(source.slice(i));
      const decoded = entityMatch ? decodeEntity(entityMatch[1]) : null;
      if (entityMatch && decoded !== null) {
        const end = i + entityMatch[0].length;
        for (const c of decoded) {
          visible.push({ char: c, start: i, end });
        }
        i = end;
        continue;
      }
    }

    visible.push({ char: ch, start: i, end: i + 1 });
    i += 1;
  }
  return visible;
}

function collectTextNodes(root: Element): Text[] {
  const nodes: Text[] = [];
  const doc = root.ownerDocument;
  if (!doc) return nodes;
  const shouldSkip = (text: Text): boolean => {
    let current: Element | null = text.parentElement;
    let insideMermaidChrome = false;
    let insideMermaidCode = false;
    while (current) {
      const tag = current.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BUTTON' || tag === 'SVG') return true;
      const testId = current.getAttribute('data-testid');
      if (testId === 'code-block-language' || testId === 'mermaid-zoom-value') return true;
      if (testId === 'mermaid-block') insideMermaidChrome = true;
      if (testId === 'code-block' || tag === 'PRE' || tag === 'CODE') insideMermaidCode = true;
      if (current === root) break;
      current = current.parentElement;
    }
    // MermaidBlock 头部语言/缩放文案与图形文本不属于 Markdown 源文
    if (insideMermaidChrome && !insideMermaidCode) return true;
    return false;
  };
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  let current = walker.nextNode();
  while (current) {
    const text = current as Text;
    if (!shouldSkip(text)) {
      nodes.push(text);
    }
    current = walker.nextNode();
  }
  return nodes;
}

function normalizeForMatch(ch: string): string {
  if (isWhitespaceChar(ch)) return ' ';
  return ch;
}

/** 构建块元素渲染文本 ↔ 块源文偏移索引 */
export function buildRenderedIndex(blockEl: Element, blockSource: string): RenderedIndex {
  const textNodes = collectTextNodes(blockEl);
  const renderedText = textNodes.map((node) => node.data).join('');
  const visible = extractVisibleChars(blockSource);
  const charOffsets: Array<{ start: number; end: number }> = [];
  let exact = true;
  let vi = 0;

  for (let ri = 0; ri < renderedText.length; ri++) {
    const target = normalizeForMatch(renderedText[ri]);
    let matchedIndex = -1;
    for (let probe = vi; probe < visible.length; probe++) {
      if (normalizeForMatch(visible[probe].char) === target) {
        matchedIndex = probe;
        break;
      }
      // 只允许跳过空白差异，出现实质字符不匹配说明 DOM 与源文不对齐
      if (!isWhitespaceChar(visible[probe].char) && target !== ' ') {
        break;
      }
      if (target === ' ' && !isWhitespaceChar(visible[probe].char)) {
        break;
      }
    }
    if (matchedIndex < 0) {
      exact = false;
      // 保持索引长度一致，后续字符按最近可用位置兜底
      const fallback = charOffsets.length > 0
        ? charOffsets[charOffsets.length - 1]
        : { start: 0, end: 0 };
      charOffsets.push(fallback);
      continue;
    }
    charOffsets.push({ start: visible[matchedIndex].start, end: visible[matchedIndex].end });
    vi = matchedIndex + 1;
  }

  if (exact && vi < visible.length) {
    // 源文末尾剩余非空白可见字符，说明 DOM 未全部渲染
    for (let probe = vi; probe < visible.length; probe++) {
      if (!isWhitespaceChar(visible[probe].char)) {
        exact = false;
        break;
      }
    }
  }

  const isTextBeforePoint = (text: Text, node: Node, pointOffset: number): boolean => {
    if (node.nodeType === 3) {
      // 同一文本节点由调用方单独处理；其余文本节点按文档顺序比较
      return Boolean(text.compareDocumentPosition(node) & 4 /* DOCUMENT_POSITION_FOLLOWING */);
    }
    if (node.nodeType === 1) {
      const pointElement = node as Element;
      if (pointElement.contains(text)) {
        const boundary = pointOffset < pointElement.childNodes.length
          ? pointElement.childNodes[pointOffset]
          : null;
        if (!boundary) return true;
        if (boundary === text || boundary.contains(text)) return false;
        return Boolean(text.compareDocumentPosition(boundary) & 4 /* DOCUMENT_POSITION_FOLLOWING */);
      }
      return Boolean(text.compareDocumentPosition(pointElement) & 4 /* DOCUMENT_POSITION_FOLLOWING */);
    }
    return false;
  };

  const domPointToRenderedOffset = (node: Node, offset: number): number | null => {
    let renderedOffset = 0;
    for (const text of textNodes) {
      if (node.nodeType === 3 && text === node) {
        return renderedOffset + Math.max(0, Math.min(offset, text.data.length));
      }
      if (isTextBeforePoint(text, node, offset)) {
        renderedOffset += text.data.length;
      } else if (node.nodeType === 1 && (node === text || (node as Element).contains(text))) {
        // 到达元素边界后的第一个可见文本节点，停止累加
        break;
      } else if (node.nodeType === 3) {
        // 文本节点不在可见集合中（被跳过的 chrome 节点）或已越过目标
        if (!isTextBeforePoint(text, node, offset)) break;
      }
    }
    if (node.nodeType === 3 && !textNodes.includes(node as Text)) {
      return null;
    }
    return renderedOffset;
  };

  const renderedOffsetToSource = (renderedOffset: number, edge: 'start' | 'end'): number | null => {
    if (!exact) return null;
    if (renderedOffset < 0 || renderedOffset > renderedText.length) return null;
    if (renderedText.length === 0) return null;
    if (edge === 'start') {
      if (renderedOffset >= charOffsets.length) return null;
      return charOffsets[renderedOffset].start;
    }
    if (renderedOffset <= 0) return null;
    return charOffsets[renderedOffset - 1].end;
  };

  return {
    exact,
    renderedText,
    blockSource,
    charOffsets,
    renderedOffsetToSource,
    domPointToRenderedOffset,
  };
}

export function selectionInsideContainer(range: Range, container: Element | null): boolean {
  if (!container) return false;
  try {
    const common = range.commonAncestorContainer;
    return common === container || container.contains(common);
  } catch {
    return false;
  }
}

function closestSourceposElement(node: Node | null, container: Element): Element | null {
  if (!node) return null;
  const base = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!base) return null;
  let current: Element | null = base;
  while (current) {
    if (current.hasAttribute('data-sourcepos')) return current;
    if (current === container) return null;
    current = current.parentElement;
  }
  return null;
}

function resolveBlockRange(element: Element, source: string, lineOffsets: number[]): SourceRange | null {
  const pos = parseSourcePos(element.getAttribute('data-sourcepos'));
  if (!pos) return null;
  return sourcePosToOffsets(pos, source, lineOffsets);
}

function mapDomPoint(
  root: Element,
  node: Node,
  offset: number,
  edge: 'start' | 'end',
  source: string,
  lineOffsets: number[],
): { offset: number; exact: boolean } | null {
  let element = closestSourceposElement(node, root);
  if (!element) {
    // 端点位于容器本身（如元素节点边界）时，尝试从 range 的子节点找最近块
    if (node.nodeType === 1) {
      const children = Array.from((node as Element).childNodes);
      const neighbor = edge === 'start'
        ? children[Math.min(offset, children.length - 1)]
        : children[Math.max(0, offset - 1)];
      if (neighbor) element = closestSourceposElement(neighbor, root);
    }
    if (!element) element = closestSourceposElement(root, root);
  }
  if (!element) return null;
  const block = resolveBlockRange(element, source, lineOffsets);
  if (!block) return null;
  const blockSource = source.slice(block.startOffset, block.endOffset);
  const index = buildRenderedIndex(element, blockSource);
  let renderedOffset: number;
  if (node === element || element.contains(node)) {
    const mapped = index.domPointToRenderedOffset(node, offset);
    if (mapped === null) return null;
    renderedOffset = mapped;
  } else {
    return null;
  }
  const local = index.renderedOffsetToSource(renderedOffset, edge);
  if (local === null) return null;
  return { offset: block.startOffset + local, exact: true };
}

/**
 * 解析 Markdown 选区为精确锚点或降级锚点。
 * 返回 null 表示空/纯空白选区或无法映射（由调用方按容器内外决定是否提示）。
 */
export function resolveMarkdownSelection(params: {
  range: Range;
  container: Element;
  source: string;
  lineOffsets?: number[];
}): MarkdownSelectionResolution | null {
  const { range, container, source } = params;
  const lineOffsets = params.lineOffsets ?? buildLineOffsets(source);
  const selectedText = range.toString();
  if (!selectedText || selectedText.trim() === '') return null;
  if (!selectionInsideContainer(range, container)) return null;

  // 1) DOM 索引精确映射（首尾端点分别在其最近 sourcepos 块内定位，跨块取 min/max）
  const startPoint = mapDomPoint(container, range.startContainer, range.startOffset, 'start', source, lineOffsets);
  const endPoint = mapDomPoint(container, range.endContainer, range.endOffset, 'end', source, lineOffsets);
  if (startPoint && endPoint) {
    const startOffset = Math.min(startPoint.offset, endPoint.offset);
    const endOffset = Math.max(startPoint.offset, endPoint.offset);
    if (endOffset > startOffset && endOffset <= source.length && startPoint.exact && endPoint.exact) {
      const text = source.slice(startOffset, endOffset);
      if (text.trim() !== '') {
        return {
          anchor: { kind: 'markdown', text, startOffset, endOffset },
          level: 'dom-exact',
        };
      }
    }
  }

  // 2) 字符串检索：在覆盖选区端点的块源文内唯一命中
  const startEl = closestSourceposElement(range.startContainer, container)
    ?? closestSourceposElement(range.endContainer, container);
  const endEl = closestSourceposElement(range.endContainer, container) ?? startEl;
  const startBlock = startEl ? resolveBlockRange(startEl, source, lineOffsets) : null;
  const endBlock = endEl ? resolveBlockRange(endEl, source, lineOffsets) : null;
  if (startBlock && endBlock) {
    const searchStart = Math.min(startBlock.startOffset, endBlock.startOffset);
    const searchEnd = Math.max(startBlock.endOffset, endBlock.endOffset);
    const blockText = source.slice(searchStart, searchEnd);
    const needle = selectedText.trim();
    if (needle.length > 0) {
      const first = blockText.indexOf(needle);
      if (first >= 0 && blockText.indexOf(needle, first + 1) < 0) {
        const startOffset = searchStart + first;
        const endOffset = startOffset + needle.length;
        return {
          anchor: { kind: 'markdown', text: source.slice(startOffset, endOffset), startOffset, endOffset },
          level: 'search',
        };
      }
    }

    // 3) 块级兜底
    const startOffset = searchStart;
    const endOffset = searchEnd;
    if (endOffset > startOffset) {
      return {
        anchor: { kind: 'markdown', text: source.slice(startOffset, endOffset), startOffset, endOffset },
        level: 'block',
      };
    }
  }

  return null;
}

export function isMarkdownAnchorValid(
  anchor: Pick<Extract<ReviewAnchor, { kind: 'markdown' }>, 'startOffset' | 'endOffset' | 'text'> & { kind?: string },
  source: string,
): boolean {
  if (anchor.kind !== undefined && anchor.kind !== 'markdown') return false;
  const { startOffset, endOffset, text } = anchor;
  if (!Number.isFinite(startOffset) || !Number.isFinite(endOffset)) return false;
  if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset)) return false;
  if (startOffset < 0 || startOffset >= endOffset || endOffset > source.length) return false;
  return source.slice(startOffset, endOffset) === text;
}

interface OffsetNodePoint {
  node: Text;
  offset: number;
}

function collectBlockElements(root: Element): Element[] {
  const candidates = Array.from(root.querySelectorAll('[data-sourcepos]'));
  return candidates.filter((el) => {
    let parent = el.parentElement;
    while (parent && parent !== root) {
      if (parent.hasAttribute('data-sourcepos')) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

function sourceOffsetToDomPoint(
  blockEl: Element,
  index: RenderedIndex,
  blockStart: number,
  sourceOffset: number,
  edge: 'start' | 'end',
): OffsetNodePoint | null {
  if (!index.exact || index.charOffsets.length === 0) return null;
  const local = sourceOffset - blockStart;
  let charIndex = -1;
  if (edge === 'start') {
    for (let i = 0; i < index.charOffsets.length; i++) {
      if (index.charOffsets[i].end > local) {
        charIndex = i;
        break;
      }
    }
    if (charIndex < 0) return null;
  } else {
    for (let i = index.charOffsets.length - 1; i >= 0; i--) {
      if (index.charOffsets[i].start < local) {
        charIndex = i;
        break;
      }
    }
    if (charIndex < 0) return null;
  }

  const textNodes = collectTextNodes(blockEl);
  let consumed = 0;
  for (const node of textNodes) {
    const len = node.data.length;
    if (charIndex < consumed + len) {
      const inside = charIndex - consumed;
      return { node, offset: edge === 'start' ? inside : inside + 1 };
    }
    consumed += len;
  }
  const last = textNodes[textNodes.length - 1];
  return last ? { node: last, offset: last.data.length } : null;
}

function renderedOffsetToDomPoint(
  textNodes: Text[],
  renderedOffset: number,
  edge: 'start' | 'end',
): OffsetNodePoint | null {
  if (textNodes.length === 0) return null;
  let accumulated = 0;
  const total = textNodes.reduce((sum, node) => sum + node.data.length, 0);
  const target = Math.max(0, Math.min(renderedOffset, total));
  for (let i = 0; i < textNodes.length; i++) {
    const node = textNodes[i];
    const len = node.data.length;
    if (target <= accumulated + len) {
      const local = target - accumulated;
      if (edge === 'end' && local === 0 && i > 0) {
        const previous = textNodes[i - 1];
        return { node: previous, offset: previous.data.length };
      }
      return { node, offset: local };
    }
    accumulated += len;
  }
  const last = textNodes[textNodes.length - 1];
  return { node: last, offset: last.data.length };
}

function tryCreateRange(doc: Document, start: OffsetNodePoint, end: OffsetNodePoint): Range | null {
  try {
    const range = doc.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    if (range.collapsed) return null;
    return range;
  } catch {
    return null;
  }
}

/** 源文区间 → DOM Range（供高亮与点击定位；跨块取首尾；search/block 降级锚点亦可还原） */
export function buildRangeFromOffsets(
  root: Element | null,
  source: string,
  lineOffsets: number[],
  startOffset: number,
  endOffset: number,
): Range | null {
  if (!root) return null;
  if (
    !Number.isFinite(startOffset) || !Number.isFinite(endOffset) ||
    startOffset < 0 || endOffset > source.length || endOffset <= startOffset
  ) {
    return null;
  }
  const doc = root.ownerDocument;
  if (!doc) return null;

  const blocks: Array<{
    element: Element;
    start: number;
    end: number;
    index: RenderedIndex;
  }> = [];
  for (const element of collectBlockElements(root)) {
    const pos = parseSourcePos(element.getAttribute('data-sourcepos'));
    if (!pos) continue;
    const offsets = sourcePosToOffsets(pos, source, lineOffsets);
    if (!offsets) continue;
    const blockSource = source.slice(offsets.startOffset, offsets.endOffset);
    const index = buildRenderedIndex(element, blockSource);
    blocks.push({ element, start: offsets.startOffset, end: offsets.endOffset, index });
  }
  blocks.sort((a, b) => a.start - b.start);

  const overlapping = blocks.filter((block) => block.end > startOffset && block.start < endOffset);
  if (overlapping.length === 0) return null;

  // 1) 精确块：按源文偏移直接映射到 DOM 点
  const exactOverlapping = overlapping.filter((block) => block.index.exact);
  let startPoint: OffsetNodePoint | null = null;
  for (const block of exactOverlapping) {
    startPoint = sourceOffsetToDomPoint(block.element, block.index, block.start, Math.max(startOffset, block.start), 'start');
    if (startPoint) break;
  }
  let endPoint: OffsetNodePoint | null = null;
  for (let i = exactOverlapping.length - 1; i >= 0; i--) {
    const block = exactOverlapping[i];
    endPoint = sourceOffsetToDomPoint(block.element, block.index, block.start, Math.min(endOffset, block.end), 'end');
    if (endPoint) break;
  }
  if (startPoint && endPoint) {
    const range = tryCreateRange(doc, startPoint, endPoint);
    if (range) return range;
  }

  // 2) search/block 降级锚点：在非 exact 块的渲染文本中回查目标片段
  const targetText = source.slice(startOffset, endOffset);
  if (targetText.trim() !== '') {
    for (const block of overlapping) {
      const renderedText = block.index.renderedText;
      if (!renderedText) continue;
      const matchIndex = renderedText.indexOf(targetText);
      if (matchIndex < 0) continue;
      const secondIndex = renderedText.indexOf(targetText, matchIndex + 1);
      if (secondIndex >= 0) continue;
      const textNodes = collectTextNodes(block.element);
      const rangeStart = renderedOffsetToDomPoint(textNodes, matchIndex, 'start');
      const rangeEnd = renderedOffsetToDomPoint(textNodes, matchIndex + targetText.length, 'end');
      if (rangeStart && rangeEnd) {
        const range = tryCreateRange(doc, rangeStart, rangeEnd);
        if (range) return range;
      }
    }
  }

  // 3) 块级兜底：高亮所在块的全部渲染文本
  const fallbackBlock = overlapping.find((block) => startOffset >= block.start && startOffset < block.end)
    ?? overlapping[0];
  const textNodes = collectTextNodes(fallbackBlock.element);
  if (textNodes.length === 0) return null;
  const first = textNodes[0];
  const last = textNodes[textNodes.length - 1];
  return tryCreateRange(doc, { node: first, offset: 0 }, { node: last, offset: last.data.length });
}
