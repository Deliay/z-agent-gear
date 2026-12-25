/**
 * 轻量同源元素拾取桥接脚本（Issue #891 / 提案 §3.2 #2、§3.4、TD1、TD3）。
 *
 * - 零外部依赖原生 IIFE，未压缩体积 ≤ 25 KB；
 * - 初始化立即 `history.replaceState` 清洗 `__zag_preview` / `__zag_pt`（保留其余 query/hash）；
 * - 严格校验 `event.origin === window.location.origin`、`event.source === window.parent`、
 *   `v === 1`、`token === previewNonce`；
 * - 支持 `zag:setInspectMode` 零重载开关、Shadow DOM 悬停高亮、点击选中、净化上下文采集、
 *   SPA 路由同步（`history.pushState` / `replaceState` + `popstate` / `hashchange`）；
 * - 兼容既有 `zag:syncHighlights` / `zag:locate` / `zag:clearSelection` / `zag:clearLocate` / `zag:ping` /
 *   `zag:scroll` / `zag:selector-invalid`。
 */

export const ZAG_INSPECTOR_VERSION = '1';

export const ZAG_INSPECTOR_SCRIPT = String.raw`(function () {
  'use strict';
  var currentScript = document.currentScript;
  var TOKEN = currentScript ? (currentScript.getAttribute('data-zag-token') || '') : '';
  var BASE_PATH = currentScript ? (currentScript.getAttribute('data-zag-base-path') || '') : '';
  var VERSION = 1;
  var MAX_SELECTOR = 2048;
  var MAX_HTML = 4000;
  var MAX_TEXT = 300;
  var INSPECT = false;
  var selected = {};
  var annotated = {};
  var hoverEl = null;
  var overlayHost = null;
  var overlayBox = null;
  var overlayLabel = null;
  var rafId = null;
  var locateTimer = null;
  var originalPushState = history.pushState;
  var originalReplaceState = history.replaceState;
  var STYLE_ID = 'data-zag-preview-style';

  function decodeQueryKey(rawKey) {
    try {
      return decodeURIComponent(String(rawKey).replace(/\+/g, ' '));
    } catch (err) {
      return String(rawKey);
    }
  }

  function stripInternalSearch(search) {
    var raw = String(search || '');
    if (raw.charAt(0) === '?') raw = raw.slice(1);
    if (!raw) return '';
    var parts = raw.split('&');
    var kept = [];
    for (var i = 0; i < parts.length; i++) {
      var segment = parts[i];
      var eq = segment.indexOf('=');
      var rawKey = eq >= 0 ? segment.slice(0, eq) : segment;
      var key = decodeQueryKey(rawKey);
      if (key === '__zag_preview' || key === '__zag_pt') continue;
      kept.push(segment);
    }
    var query = kept.join('&');
    return query ? '?' + query : '';
  }

  function cleanUrl() {
    var cleanSearch = stripInternalSearch(location.search);
    return location.pathname + cleanSearch + location.hash;
  }

  try {
    originalReplaceState.call(history, history.state, '', cleanUrl());
  } catch (err) { /* ignore history restrictions */ }

  function routeUrl() {
    var pathname = location.pathname || '/';
    var base = String(BASE_PATH || '').replace(/\/+$/, '');
    if (base) {
      if (pathname === base || pathname === base + '/') {
        pathname = '/';
      } else if (pathname.indexOf(base + '/') === 0) {
        pathname = pathname.slice(base.length);
      }
    }
    if (!pathname) pathname = '/';
    return pathname + stripInternalSearch(location.search) + (location.hash || '');
  }

  function post(type, payload, requestId) {
    var parent = window.parent;
    if (!parent || parent === window) return;
    var message = { zagPreview: true, v: VERSION, token: TOKEN, type: type };
    if (payload !== undefined) message.payload = payload;
    if (requestId !== undefined) message.requestId = requestId;
    try {
      parent.postMessage(message, window.location.origin);
    } catch (err) {
      parent.postMessage(message, '*');
    }
  }

  function postReady() {
    post('zag:ready', {
      capabilities: { annotate: true, locate: true, highlight: true, inspect: true },
      routeUrl: routeUrl()
    });
  }

  function emitRouteChange() {
    post('zag:route-change', { routeUrl: routeUrl() });
  }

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
      var ascii = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
      if (code >= 0x80 || code === 0x2d || code === 0x5f || ascii) {
        if (i === 0 && code >= 0x30 && code <= 0x39) { out += '\\' + code.toString(16) + ' '; continue; }
        if (i === 0 && code === 0x2d && chars.length === 1) { out += '\\-'; continue; }
        out += ch;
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

  function isSelectorUnique(selector, target) {
    if (!selector) return false;
    try {
      var matches = document.querySelectorAll(selector);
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
        if (isSelectorUnique(idCandidate, current)) {
          parts.unshift(idCandidate);
          break;
        }
      }
      var testId = current.getAttribute('data-testid');
      if (testId) {
        var testIdCandidate = '[data-testid="' + escapeAttrValue(testId) + '"]';
        if (isSelectorUnique(testIdCandidate, current)) {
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
    return isSelectorUnique(selector, element) ? selector : '';
  }

  function shouldStripNode(node) {
    if (!node || !node.tagName) return false;
    var tag = String(node.tagName).toLowerCase();
    return node.hasAttribute('data-zag-inspector') ||
      node.hasAttribute('data-zag-inspector-overlay') ||
      node.hasAttribute(STYLE_ID) ||
      node.hasAttribute('data-zag-preview-style') ||
      (tag === 'script' && node.hasAttribute('data-zag-preview')) ||
      (tag === 'style' && node.hasAttribute('data-zag-preview'));
  }

  function stripZag(root) {
    var clone = root.cloneNode(true);
    function clean(node) {
      var attrs = Array.prototype.slice.call(node.attributes || []);
      for (var i = 0; i < attrs.length; i++) {
        if (String(attrs[i].name).toLowerCase().indexOf('data-zag-') === 0) {
          node.removeAttribute(attrs[i].name);
        }
      }
      var children = Array.prototype.slice.call(node.children || []);
      for (var j = 0; j < children.length; j++) {
        var child = children[j];
        if (shouldStripNode(child)) {
          if (child.parentNode) child.parentNode.removeChild(child);
          continue;
        }
        clean(child);
      }
    }
    clean(clone);
    return clone;
  }

  function codePointLimit(value, limit) {
    var points = Array.from(String(value));
    if (points.length <= limit) return { value: String(value), truncated: false };
    return { value: points.slice(0, limit).join(''), truncated: true };
  }

  function sanitizeElement(element) {
    var clone = stripZag(element);
    var outer = codePointLimit(clone.outerHTML || '', MAX_HTML);
    var inner = codePointLimit(clone.innerHTML || '', MAX_HTML);
    return { outerHtmlSnippet: outer.value, innerHtml: inner.value, truncated: outer.truncated || inner.truncated };
  }

  function normalizeText(element) {
    var text = (element.textContent || '').replace(/\s+/g, ' ').trim();
    var points = Array.from(text);
    return points.length > MAX_TEXT ? points.slice(0, MAX_TEXT).join('') : text;
  }

  function sampleComputedStyles(element) {
    var result = {};
    if (!window.getComputedStyle) return result;
    var styles = window.getComputedStyle(element);
    var box = ['display', 'position', 'width', 'height', 'margin', 'padding', 'border', 'borderRadius', 'boxSizing'];
    var type = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'textAlign'];
    var colors = ['color', 'backgroundColor', 'opacity'];
    var flex = ['flexDirection', 'justifyContent', 'alignItems', 'gap', 'gridTemplateColumns', 'gridTemplateRows'];
    function take(names) {
      for (var i = 0; i < names.length; i++) {
        var value = styles[names[i]];
        if (value !== undefined && value !== '') result[names[i]] = String(value);
      }
    }
    take(box);
    take(type);
    take(colors);
    var display = String(styles.display || '');
    if (display.indexOf('flex') !== -1 || display.indexOf('grid') !== -1) take(flex);
    return result;
  }

  function ensureOverlay() {
    if (overlayHost) return;
    overlayHost = document.createElement('div');
    overlayHost.setAttribute('data-zag-inspector-overlay', '1');
    overlayHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    var shadow = overlayHost.attachShadow ? overlayHost.attachShadow({ mode: 'closed' }) : null;
    var root = shadow || overlayHost;
    overlayBox = document.createElement('div');
    overlayBox.style.cssText = 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #3b82f6;background:rgba(59,130,246,0.12);border-radius:3px;';
    overlayLabel = document.createElement('div');
    overlayLabel.style.cssText = 'position:fixed;display:none;pointer-events:none;padding:2px 8px;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;background:#1d4ed8;border-radius:4px;white-space:nowrap;';
    root.appendChild(overlayBox);
    root.appendChild(overlayLabel);
    (document.documentElement || document.body).appendChild(overlayHost);
  }

  function removeOverlay() {
    if (overlayHost && overlayHost.parentNode) overlayHost.parentNode.removeChild(overlayHost);
    overlayHost = null;
    overlayBox = null;
    overlayLabel = null;
    hoverEl = null;
  }

  function updateOverlay() {
    rafId = null;
    if (!INSPECT || !hoverEl || !overlayBox || !overlayLabel) return;
    var rect = hoverEl.getBoundingClientRect ? hoverEl.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      overlayBox.style.display = 'none';
      overlayLabel.style.display = 'none';
      return;
    }
    overlayBox.style.display = 'block';
    overlayBox.style.left = rect.left + 'px';
    overlayBox.style.top = rect.top + 'px';
    overlayBox.style.width = rect.width + 'px';
    overlayBox.style.height = rect.height + 'px';
    var tag = String(hoverEl.tagName || '').toLowerCase();
    var cls = hoverEl.classList && hoverEl.classList[0] ? '.' + hoverEl.classList[0] : '';
    overlayLabel.textContent = tag + cls + ' · ' + Math.round(rect.width) + ' × ' + Math.round(rect.height);
    overlayLabel.style.display = 'block';
    var top = rect.top > 28 ? rect.top - 26 : rect.bottom + 4;
    overlayLabel.style.left = Math.max(4, rect.left) + 'px';
    overlayLabel.style.top = Math.max(4, top) + 'px';
  }

  function scheduleOverlay() {
    if (rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      updateOverlay();
      return;
    }
    rafId = requestAnimationFrame(updateOverlay);
  }

  function onMouseMove(event) {
    if (!INSPECT) return;
    var target = event.target;
    if (!target || !target.tagName || target === document.documentElement || target === document.body) {
      hoverEl = null;
      if (overlayBox) overlayBox.style.display = 'none';
      if (overlayLabel) overlayLabel.style.display = 'none';
      return;
    }
    hoverEl = target;
    ensureOverlay();
    scheduleOverlay();
  }

  function setSelectedAttr(selector, on) {
    try {
      var nodes = document.querySelectorAll(selector);
      for (var i = 0; i < nodes.length; i++) {
        if (on) nodes[i].setAttribute('data-zag-selected', '1');
        else nodes[i].removeAttribute('data-zag-selected');
      }
    } catch (err) { /* invalid selector */ }
  }

  function setAnnotatedAttr(selector, on) {
    try {
      var nodes = document.querySelectorAll(selector);
      for (var i = 0; i < nodes.length; i++) {
        if (on) nodes[i].setAttribute('data-zag-annotated', '1');
        else nodes[i].removeAttribute('data-zag-annotated');
      }
    } catch (err) { /* invalid selector */ }
  }

  function ensureHighlightStyle() {
    if (document.querySelector('style[data-zag-preview-style]')) return;
    var style = document.createElement('style');
    style.setAttribute('data-zag-preview-style', '1');
    style.textContent = '[data-zag-selected]{outline:2px solid #f59e0b;outline-offset:-1px;background-color:rgba(245,158,11,0.12);}[data-zag-annotated]{outline:2px solid #f59e0b;outline-offset:-1px;background-color:rgba(245,158,11,0.16);}[data-zag-highlight]{outline:2px solid #f59e0b;outline-offset:-1px;}';
    (document.head || document.documentElement || document.body).appendChild(style);
  }

  function clearSelected() {
    var keys = Object.keys(selected);
    for (var i = 0; i < keys.length; i++) setSelectedAttr(keys[i], false);
    selected = {};
  }

  function clearAnnotated() {
    var nodes = document.querySelectorAll('[data-zag-annotated]');
    for (var i = 0; i < nodes.length; i++) nodes[i].removeAttribute('data-zag-annotated');
    annotated = {};
  }

  function clearLocate() {
    if (locateTimer !== null) {
      clearTimeout(locateTimer);
      locateTimer = null;
    }
    var nodes = document.querySelectorAll('[data-zag-highlight]');
    for (var i = 0; i < nodes.length; i++) nodes[i].removeAttribute('data-zag-highlight');
  }

  function collectElement(element, selector, selectedState) {
    var sanitized = sanitizeElement(element);
    var rect = element.getBoundingClientRect ? element.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
    return {
      selector: selector,
      tagName: String(element.tagName || '').toLowerCase(),
      id: element.id || '',
      classes: element.classList ? Array.prototype.slice.call(element.classList) : [],
      textSnippet: normalizeText(element),
      outerHtmlSnippet: sanitized.outerHtmlSnippet,
      innerHtml: sanitized.innerHtml,
      truncated: sanitized.truncated,
      computedStyles: sampleComputedStyles(element),
      boundingRect: { x: rect.x || 0, y: rect.y || 0, width: rect.width || 0, height: rect.height || 0 },
      routeUrl: routeUrl(),
      selected: selectedState
    };
  }

  function onPickClick(event) {
    if (!INSPECT) return;
    var target = event.target;
    if (!target || !target.tagName || target === document.documentElement || target === document.body) return;
    if (shouldStripNode(target)) return;
    if (event.preventDefault) event.preventDefault();
    if (event.stopPropagation) event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();

    var selector = '';
    try {
      selector = computeSelector(target, document.body);
    } catch (err) {
      post('zag:selector-invalid', { reason: 'syntax-error' });
      return;
    }
    if (!selector) {
      post('zag:selector-invalid', { reason: 'round-trip-mismatch' });
      return;
    }
    if (Array.from(selector).length > MAX_SELECTOR) {
      post('zag:selector-invalid', { reason: 'too-long' });
      return;
    }
    ensureHighlightStyle();
    var isSelected = !!selected[selector];
    if (isSelected) {
      delete selected[selector];
      setSelectedAttr(selector, false);
    } else {
      selected[selector] = true;
      setSelectedAttr(selector, true);
    }
    post('zag:element-picked', collectElement(target, selector, !isSelected));
  }

  function listeners(attach) {
    var method = attach ? 'addEventListener' : 'removeEventListener';
    document[method]('mousemove', onMouseMove, true);
    document[method]('click', onPickClick, true);
  }

  function setInspect(enabled) {
    var next = !!enabled;
    if (next === INSPECT) return;
    INSPECT = next;
    if (INSPECT) {
      ensureOverlay();
      listeners(true);
    } else {
      listeners(false);
      removeOverlay();
    }
  }

  function handleCommand(data) {
    var payload = data.payload || {};
    if (data.type === 'zag:setInspectMode') {
      setInspect(payload.enabled === true);
      return;
    }
    if (data.type === 'zag:setMode') {
      setInspect(payload.annotate === true);
      return;
    }
    if (data.type === 'zag:clearSelection') {
      clearSelected();
      return;
    }
    if (data.type === 'zag:clearLocate') {
      clearLocate();
      return;
    }
    if (data.type === 'zag:syncHighlights') {
      clearSelected();
      clearAnnotated();
      var selList = Array.isArray(payload.selected) ? payload.selected : [];
      var annList = Array.isArray(payload.annotated) ? payload.annotated : [];
      for (var i = 0; i < selList.length; i++) {
        if (typeof selList[i] !== 'string' || !selList[i]) continue;
        selected[selList[i]] = true;
        setSelectedAttr(selList[i], true);
      }
      for (var j = 0; j < annList.length; j++) {
        if (typeof annList[j] !== 'string' || !annList[j]) continue;
        annotated[annList[j]] = true;
        setAnnotatedAttr(annList[j], true);
      }
      return;
    }
    if (data.type === 'zag:ping') {
      postReady();
      return;
    }
    if (data.type === 'zag:locate') {
      var requestId = payload.requestId || data.requestId || '';
      var selector = payload.selector || '';
      var target = null;
      try { target = selector ? document.querySelector(selector) : null; } catch (err) { target = null; }
      clearLocate();
      if (!target) {
        post('zag:locate-result', { requestId: requestId, status: 'not-found' }, requestId);
        return;
      }
      ensureHighlightStyle();
      target.setAttribute('data-zag-highlight', '1');
      locateTimer = setTimeout(function () {
        locateTimer = null;
        if (target && target.removeAttribute) target.removeAttribute('data-zag-highlight');
      }, 2000);
      if (target.scrollIntoView) {
        try { target.scrollIntoView({ block: 'center' }); } catch (err) { target.scrollIntoView(); }
      }
      post('zag:locate-result', { requestId: requestId, status: 'located' }, requestId);
    }
  }

  window.addEventListener('message', function (event) {
    if (!event || event.origin !== window.location.origin) return;
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.zagPreview !== true) return;
    if (data.v !== VERSION) return;
    if (!TOKEN || data.token !== TOKEN) return;
    handleCommand(data);
  });

  try {
    history.pushState = function () {
      var result = originalPushState.apply(history, arguments);
      emitRouteChange();
      return result;
    };
    history.replaceState = function () {
      var result = originalReplaceState.apply(history, arguments);
      emitRouteChange();
      return result;
    };
  } catch (err) { /* ignore read-only history */ }

  window.addEventListener('popstate', emitRouteChange);
  window.addEventListener('hashchange', emitRouteChange);

  window.addEventListener('scroll', function () {
    if (Object.keys(selected).length > 0 || document.querySelector('[data-zag-highlight]')) {
      post('zag:scroll', {});
    }
  }, true);

  postReady();
})();`;
