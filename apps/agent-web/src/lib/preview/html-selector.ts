/**
 * HTML 元素 selector 计算、锚点净化与运行时同源代码（提案 §3.3 / 实现计划 FE-4）。
 *
 * - `CSS.escape` 优先，缺失时确定性兜底转义；
 * - id / data-testid 仅在文档内唯一命中时短路，否则继续 tag:nth-of-type 结构路径；
 * - 最终 selector 必须 round-trip 唯一命中目标元素，否则返回空串判定失败；
 * - 回传 innerHtml 克隆后递归剥离全部 data-zag-* 与注入节点，按码点截断 4000。
 */

function fallbackCssEscapeIdent(value: string): string {
  let out = '';
  const chars = Array.from(String(value));
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0) {
      out += '\uFFFD';
      continue;
    }
    const isAsciiAlnum =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a);
    if (
      code >= 0x80 ||
      code === 0x2d ||
      code === 0x5f ||
      isAsciiAlnum
    ) {
      if (i === 0 && code >= 0x30 && code <= 0x39) {
        out += '\\' + code.toString(16) + ' ';
        continue;
      }
      if (i === 1 && chars[0] === '-' && code >= 0x30 && code <= 0x39) {
        out += '\\' + code.toString(16) + ' ';
        continue;
      }
      if (i === 0 && code === 0x2d && chars.length === 1) {
        out += '\\-';
        continue;
      }
      out += ch;
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      out += '\\' + code.toString(16) + ' ';
      continue;
    }
    out += '\\' + ch;
  }
  return out;
}

export function cssEscapeIdent(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return fallbackCssEscapeIdent(value);
}

export function escapeAttrValue(value: string): string {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\]/g, '\\]')
    .replace(/\n/g, '\\a ')
    .replace(/\r/g, '\\d ');
}

export function isSelectorRoundTripUnique(
  doc: Document,
  selector: string,
  target: Element,
): boolean {
  if (!selector || !doc) return false;
  try {
    const matches = doc.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === target;
  } catch {
    return false;
  }
}

/** 计算单个元素相对 root 的稳定 selector 链；失败（无法唯一命中）返回空串 */
export function computeSelector(element: Element, root: ParentNode = document.body): string {
  const doc = element.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!doc || !element || element === root) return '';
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== root && current.parentElement) {
    if (current.id) {
      const candidate = `#${cssEscapeIdent(current.id)}`;
      if (isSelectorRoundTripUnique(doc, candidate, current)) {
        parts.unshift(candidate);
        break;
      }
    }
    const testId = current.getAttribute('data-testid');
    if (testId) {
      const candidate = `[data-testid="${escapeAttrValue(testId)}"]`;
      if (isSelectorRoundTripUnique(doc, candidate, current)) {
        parts.unshift(candidate);
        break;
      }
    }
    const parent: Element = current.parentElement;
    const siblings = Array.from(parent.children).filter(
      (child) => child.tagName === current!.tagName,
    );
    if (siblings.length === 1) {
      parts.unshift(current.tagName.toLowerCase());
    } else {
      const index = siblings.indexOf(current) + 1;
      parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${index})`);
    }
    current = parent;
  }
  const selector = parts.join(' > ');
  return isSelectorRoundTripUnique(doc, selector, element) ? selector : '';
}

/** 克隆节点递归剥离平台内部标记与注入节点（不修改入参） */
export function stripZagAttributes(root: Element): Element {
  const clone = root.cloneNode(true) as Element;
  const clean = (element: Element): void => {
    for (const attr of Array.from(element.attributes)) {
      if (attr.name.toLowerCase().startsWith('data-zag-')) {
        element.removeAttribute(attr.name);
      }
    }
    for (const child of Array.from(element.children)) {
      const tag = child.tagName.toLowerCase();
      if (
        child.hasAttribute('data-zag-preview-style') ||
        (tag === 'script' && child.hasAttribute('data-zag-preview'))
      ) {
        child.remove();
        continue;
      }
      clean(child);
    }
  };
  clean(clone);
  return clone;
}

export interface SanitizedInnerHtml {
  innerHtml: string;
  truncated: boolean;
}

export function sanitizeInnerHtml(element: Element, limit = 4000): SanitizedInnerHtml {
  const clone = stripZagAttributes(element);
  const raw = clone.innerHTML;
  const codePoints = Array.from(raw);
  const safeLimit = Math.max(0, Math.floor(limit));
  if (codePoints.length <= safeLimit) {
    return { innerHtml: raw, truncated: false };
  }
  return { innerHtml: codePoints.slice(0, safeLimit).join(''), truncated: true };
}

/**
 * 注入脚本使用的同源运行时（与 TS 版算法逐字一致，防止漂移）。
 * `new Function('document', SELECTOR_RUNTIME_SOURCE)` 返回同一组函数。
 */
export const SELECTOR_RUNTIME_SOURCE = String.raw`
function cssEscapeIdent(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  var out = '';
  var chars = Array.from(String(value));
  for (var i = 0; i < chars.length; i++) {
    var ch = chars[i];
    var code = ch.codePointAt(0) || 0;
    if (code === 0) { out += '\uFFFD'; continue; }
    var isAsciiAlnum =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a);
    if (code >= 0x80 || code === 0x2d || code === 0x5f || isAsciiAlnum) {
      if (i === 0 && code >= 0x30 && code <= 0x39) {
        out += '\\' + code.toString(16) + ' ';
        continue;
      }
      if (i === 1 && chars[0] === '-' && code >= 0x30 && code <= 0x39) {
        out += '\\' + code.toString(16) + ' ';
        continue;
      }
      if (i === 0 && code === 0x2d && chars.length === 1) {
        out += '\\-';
        continue;
      }
      out += ch;
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      out += '\\' + code.toString(16) + ' ';
      continue;
    }
    out += '\\' + ch;
  }
  return out;
}
function escapeAttrValue(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\]/g, '\\]')
    .replace(/\n/g, '\\a ')
    .replace(/\r/g, '\\d ');
}
function isSelectorRoundTripUnique(doc, selector, target) {
  if (!selector || !doc) return false;
  try {
    var matches = doc.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === target;
  } catch (err) {
    return false;
  }
}
function computeSelector(element, root) {
  var doc = element.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || !element || element === root) return '';
  var parts = [];
  var current = element;
  while (current && current !== root && current.parentElement) {
    if (current.id) {
      var idCandidate = '#' + cssEscapeIdent(current.id);
      if (isSelectorRoundTripUnique(doc, idCandidate, current)) {
        parts.unshift(idCandidate);
        break;
      }
    }
    var testId = current.getAttribute('data-testid');
    if (testId) {
      var testIdCandidate = '[data-testid="' + escapeAttrValue(testId) + '"]';
      if (isSelectorRoundTripUnique(doc, testIdCandidate, current)) {
        parts.unshift(testIdCandidate);
        break;
      }
    }
    var parent = current.parentElement;
    var siblings = Array.prototype.filter.call(parent.children, function (child) {
      return child.tagName === current.tagName;
    });
    if (siblings.length === 1) {
      parts.unshift(current.tagName.toLowerCase());
    } else {
      parts.unshift(current.tagName.toLowerCase() + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')');
    }
    current = parent;
  }
  var selector = parts.join(' > ');
  return isSelectorRoundTripUnique(doc, selector, element) ? selector : '';
}
function stripZagAttributes(root) {
  var clone = root.cloneNode(true);
  function clean(element) {
    var attrs = Array.prototype.slice.call(element.attributes);
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i].name.toLowerCase().indexOf('data-zag-') === 0) {
        element.removeAttribute(attrs[i].name);
      }
    }
    var children = Array.prototype.slice.call(element.children);
    for (var j = 0; j < children.length; j++) {
      var child = children[j];
      var tag = child.tagName.toLowerCase();
      if (child.hasAttribute('data-zag-preview-style') || (tag === 'script' && child.hasAttribute('data-zag-preview'))) {
        child.remove();
        continue;
      }
      clean(child);
    }
  }
  clean(clone);
  return clone;
}
function sanitizeInnerHtml(element, limit) {
  var safeLimit = Math.max(0, Math.floor(limit === undefined ? 4000 : limit));
  var clone = stripZagAttributes(element);
  var raw = clone.innerHTML;
  var codePoints = Array.from(raw);
  if (codePoints.length <= safeLimit) {
    return { innerHtml: raw, truncated: false };
  }
  return { innerHtml: codePoints.slice(0, safeLimit).join(''), truncated: true };
}
return {
  cssEscapeIdent: cssEscapeIdent,
  escapeAttrValue: escapeAttrValue,
  isSelectorRoundTripUnique: isSelectorRoundTripUnique,
  computeSelector: computeSelector,
  stripZagAttributes: stripZagAttributes,
  sanitizeInnerHtml: sanitizeInnerHtml
};
`;
