/**
 * Monaco 运行时结构类型（仅声明 CodePreview 批注运行时消费的最小 API 面）。
 * 使用结构类型便于 jsdom 单测注入 seam mock，真实实现仍由 monaco-editor 0.57 提供。
 */

export interface DisposableLike {
  dispose?: () => void;
}

export interface PositionLike {
  lineNumber: number;
  column?: number;
}

export interface MouseTargetLike {
  type?: number;
  position?: PositionLike | null;
}

export interface EditorMouseEventLike {
  target?: MouseTargetLike | null;
  event?: {
    shiftKey?: boolean;
    clientX?: number;
    clientY?: number;
    posx?: number;
    posy?: number;
  };
}

export interface EditorSelectionLike {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface EditorLayoutInfoLike {
  width?: number;
  height?: number;
  contentLeft?: number;
  contentWidth?: number;
  verticalScrollbarWidth?: number;
  /** 部分版本/桩提供 lineHeight；真实 Monaco 从 getOption(EditorOption.lineHeight) 读取 */
  lineHeight?: number;
}

export interface TextModelLike {
  getValue: () => string;
  setValue: (value: string) => void;
  getLineCount: () => number;
  dispose: () => void;
}

export interface DecorationSpecLike {
  range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
  options: Record<string, unknown>;
}

export interface DecorationsCollectionLike {
  set: (decorations: readonly DecorationSpecLike[]) => unknown;
  clear?: () => void;
  dispose?: () => void;
}

export interface ViewZoneLike {
  afterLineNumber: number;
  heightInPx?: number;
  suppressMouseDown?: boolean;
  domNode: HTMLElement;
  onDomNodeTop?: (top: number) => void;
  onComputedHeight?: (height: number) => void;
}

export interface ViewZoneAccessorLike {
  addZone: (zone: ViewZoneLike) => string;
  removeZone: (id: string) => void;
  layoutZone: (id: string) => void;
}

export interface OverlayWidgetLike {
  getId: () => string;
  getDomNode: () => HTMLElement;
  getPosition: () => null;
}

export interface MonacoEditorLike {
  onMouseDown?: (listener: (event: EditorMouseEventLike) => void) => DisposableLike | void;
  onMouseMove?: (listener: (event: EditorMouseEventLike) => void) => DisposableLike | void;
  onMouseLeave?: (listener: () => void) => DisposableLike | void;
  onDidScrollChange?: (listener: () => void) => DisposableLike | void;
  onDidLayoutChange?: (listener: () => void) => DisposableLike | void;
  onKeyDown?: (listener: () => void) => DisposableLike | void;
  addOverlayWidget?: (widget: OverlayWidgetLike) => void;
  removeOverlayWidget?: (widget: OverlayWidgetLike) => void;
  layoutOverlayWidget?: (widget: OverlayWidgetLike) => void;
  changeViewZones?: (callback: (accessor: ViewZoneAccessorLike) => void) => void;
  createDecorationsCollection?: (decorations?: readonly DecorationSpecLike[]) => DecorationsCollectionLike;
  deltaDecorations?: (old: string[], next: readonly DecorationSpecLike[]) => string[];
  getModel?: () => TextModelLike | null;
  getValue?: () => string;
  setValue?: (value: string) => void;
  getLineCount?: () => number;
  revealLineInCenter?: (line: number) => void;
  revealLine?: (line: number, scrollType?: number) => void;
  getScrollTop?: () => number;
  getScrollHeight?: () => number;
  setScrollTop?: (value: number) => void;
  getLayoutInfo?: () => EditorLayoutInfoLike;
  getTopForLineNumber?: (line: number, includeViewZones?: boolean) => number;
  getTargetAtClientPoint?: (clientX: number, clientY: number) => MouseTargetLike | null;
  getSelection?: () => EditorSelectionLike | null;
  getPosition?: () => PositionLike | null;
  updateOptions?: (options: Record<string, unknown>) => void;
  focus?: () => void;
  saveViewState?: () => unknown;
  restoreViewState?: (state: unknown) => void;
  getOption?: (id: number) => unknown;
  getDomNode?: () => HTMLElement | null;
  dispose?: () => void;
}

export interface MonacoDiffEditorLike {
  setModel: (model: { original: TextModelLike; modified: TextModelLike } | null) => void;
  getModifiedEditor: () => MonacoEditorLike;
  getLineChanges?: () => Array<{ modifiedStartLineNumber: number }> | null;
  onDidUpdateDiff?: (listener: () => void) => DisposableLike | void;
  dispose: () => void;
}
