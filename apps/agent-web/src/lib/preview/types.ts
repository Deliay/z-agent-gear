/**
 * 会话内容预览批注数据模型（提案 §3.2）。
 *
 * 三类内容组件（CodePreview / HtmlPreview / MarkdownPreview）批注模式的
 * 「确认回传」产物为 `AnnotationBatch`，会话层经 `annotations-to-part.ts`
 * 转为文本片段进入提示词片段区（契约不含结构化批注字段）。
 *
 * #757 起新增受控批注接口（`mode: 'preview' | 'review'`）：提供 `comments`
 * 即受控，增/改/删实时上抛评审面板；不提供则保留组件内部状态与「确认回传」
 * 的既有预览行为（预览模式零回归）。
 */

import type { ZagRect } from './html-protocol';

export type MarkdownResolutionLevel = 'dom-exact' | 'search' | 'block';

export interface MarkdownSelectionResolution {
  anchor: Extract<ReviewAnchor, { kind: 'markdown' }>;
  level: MarkdownResolutionLevel;
}

export interface HtmlSelectionEntry {
  selector: string;
  innerHtml: string;
}

export type AppScreenshotStatus = 'attached' | 'disabled' | 'tainted' | 'too-large' | 'unsupported';

export interface AppElementScreenshot {
  /** base64（不含 data: 前缀） */
  data: string;
  mimeType: 'image/png' | 'image/jpeg';
  byteLength: number;
}

export type ReviewAnchor =
  | { kind: 'code'; filePath: string; startLine: number; endLine: number }
  | { kind: 'html'; selector: string; innerHtml: string }
  | { kind: 'markdown'; text: string; startOffset: number; endOffset: number }
  | {
      kind: 'app';
      selector: string;
      tagName: string;
      id?: string;
      classes: string[];
      textSnippet: string;
      outerHtmlSnippet: string;
      computedStyles: Record<string, string>;
      boundingRect: ZagRect | null;
      routeUrl: string;
      screenshot?: AppElementScreenshot | null;
      screenshotStatus?: AppScreenshotStatus;
    };

export interface ReviewComment {
  id: string;
  anchor: ReviewAnchor;
  body: string;
  createdAt: string;
}

export interface AnnotationBatch {
  target: {
    filePath?: string;
    source: 'code' | 'html' | 'markdown' | 'review' | 'app';
    /** 应用预览来源附带（可选）：当前网关名 / 应用相对路由 */
    gatewayName?: string;
    routeUrl?: string;
  };
  comments: ReviewComment[];
  summary?: string;
}

/** 内容组件模式：preview = 独立文件预览（既有行为）；review = 会话内评审（受控、恒可批注） */
export type ReviewMode = 'preview' | 'review';

/** 批注正文局部更新载荷（受控编辑语义；id 不可变） */
export interface ReviewCommentPatch {
  id: string;
  body: string;
}

/** 锚点定位回执：无法定位时降级为「位置已变化」，不阻断编辑与提交 */
export type LocateResult = { status: 'located' | 'not-found' };

/**
 * 三类内容组件共用的受控批注绑定（单一契约，供 CodePreview / MarkdownPreview / HtmlPreview 实现）。
 *
 * - `mode='review'`：批注常开、无「批注模式」开关 / 「确认回传」/ 单文件总体意见；
 * - `editable=false`：终态只读回看（仅定位能力，不产生新批注）；
 * - `activeCommentId`：面板请求定位某条批注（组件负责滚动与高亮）。
 */
export interface ReviewAnnotationBinding {
  mode?: ReviewMode;
  comments?: ReviewComment[];
  editable?: boolean;
  activeCommentId?: string | null;
  onAddComment?: (comment: ReviewComment) => void;
  onUpdateComment?: (patch: ReviewCommentPatch) => void;
  onRemoveComment?: (id: string) => void;
  onActivateComment?: (id: string | null) => void;
  onLocateResult?: (commentId: string, result: LocateResult['status']) => void;
}

/** 行范围（1-based，闭区间） */
export interface LineRange {
  startLine: number;
  endLine: number;
}

/** 行内批注目标来源 */
export type AnnotationTargetSource = 'gutter' | 'glyph' | 'locate' | 'toolbar';

/** 行内批注当前目标（供图层与面板共享） */
export interface AnnotationTarget {
  range: LineRange;
  source: AnnotationTargetSource;
}

/** 行内批注草稿状态（由 CodePreview 单实例持有，D6） */
export interface AnnotationDraft {
  range: LineRange | null;
  body: string;
  editingCommentId: string | null;
}
