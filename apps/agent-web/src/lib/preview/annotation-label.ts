import type { ReviewAnchor, ReviewComment } from './types';

/**
 * 批注锚点摘要单一来源（#757 提案 D3）：
 * 预览态 `AnnotationList` 与评审态 `ReviewCommentList` 共用，删除两处重复实现。
 *
 * - code：`L12` / `L12-L18`（行号范围）；
 * - html：CSS selector；
 * - markdown：选中文本片段（压缩空白后可截断）。
 *
 * `annotationAnchorLabel` 面向列表展示（长值截断 + `…`），`annotationAnchorTitle`
 * 面向悬浮 `title`（保留完整值，满足 PRD §3.4.6「可查看完整内容」）。
 */

export const ANCHOR_LABEL_MAX_LENGTH = 40;

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function appAnchorSummary(anchor: Extract<ReviewAnchor, { kind: 'app' }>): string {
  const tag = singleLine(anchor.tagName || '').toLowerCase();
  const id = singleLine(anchor.id || '');
  const firstClass = singleLine(anchor.classes?.[0] || '');
  if (tag) {
    if (id) return `${tag}#${id}`;
    if (firstClass) return `${tag}.${firstClass}`;
    return tag;
  }
  return singleLine(anchor.selector || '') || '页面元素';
}

/** 锚点完整摘要（不截断；未知 kind 降级为「位置」） */
export function annotationAnchorTitle(anchor?: ReviewAnchor | null): string {
  if (!anchor || typeof anchor !== 'object') return '位置';
  if (anchor.kind === 'code') {
    if (!Number.isFinite(anchor.startLine)) return '位置';
    return anchor.startLine === anchor.endLine
      ? `L${anchor.startLine}`
      : `L${anchor.startLine}-L${anchor.endLine}`;
  }
  if (anchor.kind === 'html') return singleLine(anchor.selector || '') || '页面元素';
  if (anchor.kind === 'markdown') return singleLine(anchor.text || '') || '文本片段';
  if (anchor.kind === 'app') return singleLine(anchor.selector || '') || appAnchorSummary(anchor);
  return '位置';
}

/** 锚点展示摘要（长值截断，附带 `…`） */
export function annotationAnchorLabel(
  anchor?: ReviewAnchor | null,
  maxLength: number = ANCHOR_LABEL_MAX_LENGTH,
): string {
  if (anchor && typeof anchor === 'object' && anchor.kind === 'app') {
    return truncate(appAnchorSummary(anchor), Math.max(1, maxLength));
  }
  return truncate(annotationAnchorTitle(anchor), Math.max(1, maxLength));
}

/** 便捷封装：直接对批注取摘要 */
export function commentAnchorLabel(comment: Pick<ReviewComment, 'anchor'>): string {
  return annotationAnchorLabel(comment.anchor);
}
