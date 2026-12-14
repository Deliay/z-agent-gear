import { SELECTOR_RUNTIME_SOURCE } from './html-selector';
import { SELECTOR_MAX_LENGTH, ZAG_PREVIEW_VERSION } from './html-protocol';

/**
 * HtmlPreview srcDoc 注入模板（协议 v1，提案 §3.2 / 实现计划 FE-6）。
 *
 * 始终注入样式与空闲运行时（不重建文档），批注/定位交互经 zag:setMode 运行时切换；
 * 子级 click 仅上报意图，父级 syncHighlights 收敛权威状态。
 */
export interface HtmlInjectOptions {
  /** 每次内容版本绑定的随机令牌 */
  token: string;
  /** 初始交互模式（HtmlPreview 固定 { annotate: false, locate: false }，就绪后 setMode） */
  initial?: { annotate: boolean; locate: boolean };
}

export const SELECTION_STYLE = `<style data-zag-preview-style="1">
[data-zag-hover] { outline: 2px solid #3b82f6; outline-offset: -1px; }
[data-zag-selected] { outline: 2px solid #f59e0b; outline-offset: -1px; background-color: rgba(245, 158, 11, 0.12); }
[data-zag-annotated] { outline: 2px solid #f59e0b; outline-offset: -1px; background-color: rgba(245, 158, 11, 0.16); }
[data-zag-highlight] { outline: 2px solid #f59e0b; outline-offset: -1px; background-color: rgba(245, 158, 11, 0.12); }
</style>`;

export function buildSelectionScript(
  token: string,
  initial: { annotate: boolean; locate: boolean } = { annotate: false, locate: false },
): string {
  const initialAnnotate = initial.annotate ? 'true' : 'false';
  const initialLocate = initial.locate ? 'true' : 'false';
  return `${SELECTION_STYLE}<script data-zag-preview="1">
(function () {
  var TOKEN = ${JSON.stringify(token)};
  var VERSION = ${ZAG_PREVIEW_VERSION};
  var MAX_SELECTOR_LENGTH = ${SELECTOR_MAX_LENGTH};
  var MODE = { annotate: ${initialAnnotate}, locate: ${initialLocate} };
  var SELECTOR = (function () {
${SELECTOR_RUNTIME_SOURCE}
  })();
  var selected = {};
  var locateTimer = null;

  function post(type, payload, requestId) {
    var message = { zagPreview: true, v: VERSION, token: TOKEN, type: type, payload: payload };
    if (requestId !== undefined) message.requestId = requestId;
    window.parent.postMessage(message, '*');
  }

  function postReady() {
    var highlightSupported = typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight !== 'undefined';
    post('zag:ready', {
      capabilities: { annotate: true, locate: true, highlight: highlightSupported }
    });
  }

  function clearAttr(attr) {
    var nodes = document.querySelectorAll('[' + attr + ']');
    for (var i = 0; i < nodes.length; i++) nodes[i].removeAttribute(attr);
  }

  function applySet(attr, selectors) {
    clearAttr(attr);
    for (var i = 0; i < selectors.length; i++) {
      var sel = selectors[i];
      if (typeof sel !== 'string' || !sel) continue;
      try {
        var matches = document.querySelectorAll(sel);
        for (var j = 0; j < matches.length; j++) matches[j].setAttribute(attr, '1');
      } catch (err) { /* ignore invalid selector */ }
    }
  }

  function clearSelectionState() {
    selected = {};
    clearAttr('data-zag-selected');
  }

  function clearLocateHighlight() {
    if (locateTimer !== null) {
      clearTimeout(locateTimer);
      locateTimer = null;
    }
    clearAttr('data-zag-highlight');
  }

  function onMouseOver(e) {
    if (!MODE.annotate) return;
    var el = e.target;
    if (!el || el === document.body || el === document.documentElement || !el.tagName) return;
    el.setAttribute('data-zag-hover', '1');
  }
  function onMouseOut(e) {
    if (e.target && e.target.removeAttribute) e.target.removeAttribute('data-zag-hover');
  }
  function clearHover() {
    clearAttr('data-zag-hover');
  }
  function onClick(e) {
    if (!MODE.annotate) return;
    var el = e.target;
    if (!el || el === document.body || el === document.documentElement || !el.tagName) return;
    e.preventDefault();
    e.stopPropagation();
    var selector = '';
    try {
      selector = SELECTOR.computeSelector(el, document.body);
    } catch (err) {
      post('zag:selector-invalid', { reason: 'syntax-error' });
      return;
    }
    if (!selector) {
      post('zag:selector-invalid', { reason: 'round-trip-mismatch' });
      return;
    }
    if (Array.from(selector).length > MAX_SELECTOR_LENGTH) {
      post('zag:selector-invalid', { reason: 'too-long' });
      return;
    }
    if (!SELECTOR.isSelectorRoundTripUnique(document, selector, el)) {
      post('zag:selector-invalid', { reason: 'round-trip-mismatch' });
      return;
    }
    if (selected[selector]) {
      delete selected[selector];
      el.removeAttribute('data-zag-selected');
    } else {
      selected[selector] = true;
      el.setAttribute('data-zag-selected', '1');
    }
    var clean = SELECTOR.sanitizeInnerHtml(el, 4000);
    var rect = el.getBoundingClientRect();
    post('zag:select', {
      selector: selector,
      innerHtml: clean.innerHtml,
      truncated: clean.truncated,
      selected: !!selected[selector],
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    });
  }

  function bind(type, fn) { document.addEventListener(type, fn, true); }
  function unbind(type, fn) { document.removeEventListener(type, fn, true); }
  function syncAnnotateListeners() {
    if (MODE.annotate) {
      bind('mouseover', onMouseOver);
      bind('mouseout', onMouseOut);
      bind('click', onClick);
    } else {
      unbind('mouseover', onMouseOver);
      unbind('mouseout', onMouseOut);
      unbind('click', onClick);
      clearHover();
    }
  }
  syncAnnotateListeners();

  window.addEventListener('message', function (e) {
    var data = e.data;
    if (!data || data.zagPreview !== true || data.v !== VERSION || data.token !== TOKEN) return;
    if (data.type === 'zag:setMode') {
      var payload = data.payload || {};
      MODE.annotate = !!payload.annotate;
      MODE.locate = !!payload.locate;
      if (!MODE.locate) clearLocateHighlight();
      syncAnnotateListeners();
      return;
    }
    if (data.type === 'zag:clearSelection') {
      clearSelectionState();
      return;
    }
    if (data.type === 'zag:clearLocate') {
      clearLocateHighlight();
      return;
    }
    if (data.type === 'zag:syncHighlights') {
      var p = data.payload || {};
      var selectedList = Array.isArray(p.selected) ? p.selected : [];
      var annotatedList = Array.isArray(p.annotated) ? p.annotated : [];
      selected = {};
      for (var si = 0; si < selectedList.length; si++) {
        if (typeof selectedList[si] === 'string') selected[selectedList[si]] = true;
      }
      applySet('data-zag-selected', selectedList);
      applySet('data-zag-annotated', annotatedList);
      return;
    }
    if (data.type === 'zag:ping') {
      postReady();
      return;
    }
    if (data.type === 'zag:locate') {
      var lp = data.payload || {};
      var requestId = lp.requestId || data.requestId || '';
      var selector = lp.selector;
      var target = null;
      try { target = selector ? document.querySelector(selector) : null; } catch (err) { target = null; }
      clearLocateHighlight();
      if (!target) {
        post('zag:locate-result', { requestId: requestId, status: 'not-found' }, requestId);
        return;
      }
      target.setAttribute('data-zag-highlight', '1');
      locateTimer = setTimeout(function () {
        locateTimer = null;
        clearAttr('data-zag-highlight');
      }, 2000);
      if (target.scrollIntoView) {
        try { target.scrollIntoView({ block: 'center' }); } catch (err) { target.scrollIntoView(); }
      }
      post('zag:locate-result', { requestId: requestId, status: 'located' }, requestId);
    }
  });

  window.addEventListener('scroll', function () {
    if (Object.keys(selected).length > 0 || document.querySelector('[data-zag-highlight]')) {
      post('zag:scroll', {});
    }
  }, true);

  postReady();
})();
</script>`;
}

function findLastBodyClose(html: string): { index: number; length: number } {
  const regex = /<\/body\s*>/gi;
  let match: RegExpExecArray | null;
  let last: { index: number; length: number } | null = null;
  while ((match = regex.exec(html)) !== null) {
    last = { index: match.index, length: match[0].length };
  }
  return last ?? { index: -1, length: 0 };
}

/**
 * 构造 srcDoc：始终注入空闲运行时与样式；
 * 存在 `</body>` 时在最后一个 `</body>` 前插入（大小写不敏感），否则尾部追加。
 */
export function injectSelectionScript(html: string, options: HtmlInjectOptions): string {
  const initial = options.initial ?? { annotate: false, locate: false };
  const script = buildSelectionScript(options.token, initial);
  const close = findLastBodyClose(html);
  if (close.index >= 0) {
    return html.slice(0, close.index) + script + html.slice(close.index);
  }
  return html + script;
}

/** 每次内容版本绑定的随机令牌 */
export function generateToken(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
