/**
 * HtmlPreview srcDoc 注入模板（提案 §5.2 实现点 2；#757 D5 只读定位协议）。
 *
 * 在原始 HTML 的 `</body>` 前（不存在则尾部追加）注入选择脚本；
 * 脚本携带每次挂载的随机令牌，postMessage 回传时父级校验令牌与来源。
 *
 * - `annotate=true`：注入选择能力（hover 高亮 + 点击选择回传 `select`）；
 * - `locate=true`：注入定位能力（`zag:locate` 命令 → 滚动 + 高亮 + `locate-result` 回执），
 *   终态只读回看时 `annotate=false && locate=true`，不绑定选择事件。
 */

export interface HtmlInjectOptions {
  /** 批注模式：注入选择脚本 */
  annotate: boolean;
  /** 定位模式：注入 zag:locate 处理（终态只读回看） */
  locate?: boolean;
  /** 每次挂载的随机令牌 */
  token: string;
}

/**
 * 选择/定位高亮样式（B1 返工）：必须注入 iframe 文档内部——父文档 index.css
 * 不作用于 srcDoc 文档，脚本设置的 data-zag-* 属性需要随附 <style> 才有视觉反馈。
 */
export const SELECTION_STYLE = `<style data-zag-preview-style="1">
[data-zag-hover] { outline: 2px solid #3b82f6; outline-offset: -1px; }
[data-zag-selected] { outline: 2px solid #f59e0b; outline-offset: -1px; background-color: rgba(245, 158, 11, 0.12); }
[data-zag-highlight] { outline: 2px solid #f59e0b; outline-offset: -1px; background-color: rgba(245, 158, 11, 0.12); }
</style>`;

/** 生成注入用选择脚本（与 html-selector.ts 的 computeSelector 同源算法） */
export function buildSelectionScript(token: string, annotate = true): string {
  const annotationListeners = annotate
    ? `
  document.addEventListener('mouseover', function (e) {
    var el = e.target;
    if (!el || el === document.body || !el.tagName) return;
    el.setAttribute('data-zag-hover', '1');
  }, true);
  document.addEventListener('mouseout', function (e) {
    if (e.target && e.target.removeAttribute) e.target.removeAttribute('data-zag-hover');
  }, true);
  document.addEventListener('click', function (e) {
    var el = e.target;
    if (!el || el === document.body || !el.tagName) return;
    e.preventDefault();
    e.stopPropagation();
    var selector = selectorOf(el);
    if (selected[selector]) {
      delete selected[selector];
      el.removeAttribute('data-zag-selected');
    } else {
      selected[selector] = true;
      el.setAttribute('data-zag-selected', '1');
    }
    var innerHtml = el.innerHTML || '';
    var truncated = false;
    if (innerHtml.length > 4000) { innerHtml = innerHtml.slice(0, 4000); truncated = true; }
    window.parent.postMessage({
      zagPreview: true,
      token: TOKEN,
      type: 'select',
      payload: { selector: selector, innerHtml: innerHtml, truncated: truncated, selected: !!selected[selector] }
    }, '*');
  }, true);`
    : '';

  return `${SELECTION_STYLE}<script data-zag-preview="1">
(function () {
  var TOKEN = ${JSON.stringify(token)};
  function esc(v) { return String(v).replace(/([ !"#$%&'()*+,./:;<=>?@[\\\\^\`{|}~])/g, '\\\\$1'); }
  function selectorOf(el) {
    var parts = [];
    var current = el;
    while (current && current.tagName !== 'BODY' && current.parentElement) {
      if (current.id) { parts.unshift('#' + esc(current.id)); break; }
      var testId = current.getAttribute('data-testid');
      if (testId) { parts.unshift('[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]'); break; }
      var parent = current.parentElement;
      var siblings = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === current.tagName; });
      if (siblings.length === 1) {
        parts.unshift(current.tagName.toLowerCase());
      } else {
        parts.unshift(current.tagName.toLowerCase() + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')');
      }
      current = parent;
    }
    return parts.join(' > ');
  }
  var selected = {};
${annotationListeners}
  window.addEventListener('message', function (e) {
    var data = e.data;
    if (!data || !data.zagPreview || data.token !== TOKEN || data.type !== 'zag:locate') return;
    var selector = data.payload && data.payload.selector;
    var target = null;
    try { target = selector ? document.querySelector(selector) : null; } catch (err) { target = null; }
    var highlighted = document.querySelectorAll('[data-zag-highlight]');
    for (var i = 0; i < highlighted.length; i++) highlighted[i].removeAttribute('data-zag-highlight');
    if (!target) {
      window.parent.postMessage({ zagPreview: true, token: TOKEN, type: 'locate-result', payload: { status: 'not-found' } }, '*');
      return;
    }
    target.setAttribute('data-zag-highlight', '1');
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    window.parent.postMessage({ zagPreview: true, token: TOKEN, type: 'locate-result', payload: { status: 'located' } }, '*');
  });
})();
</script>`;
}

/**
 * 构造 srcDoc：存在 `</body>`（不区分大小写）时前置插入脚本，否则尾部追加。
 * 批注与定位均关闭时原样返回（预览零开销）。
 */
export function injectSelectionScript(html: string, options: HtmlInjectOptions): string {
  const annotate = options.annotate;
  const locate = options.locate === true;
  if (!annotate && !locate) return html;
  const script = buildSelectionScript(options.token, annotate);
  const closeIndex = html.search(/<\/body\s*>/i);
  if (closeIndex >= 0) {
    return html.slice(0, closeIndex) + script + html.slice(closeIndex);
  }
  return html + script;
}

/** 每次挂载的随机令牌 */
export function generateToken(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
