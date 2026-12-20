// ==UserScript==
// @name         WE Learn 10分钟自动下一节
// @namespace    welearn.auto.next
// @version      2.7.0
// @description  每 10 分钟自动下节；支持右下角蓝色右箭头（无文字）；每 12-18 分钟上下滚屏；检测 Loading、自动播放、核对跳转；只前进。
// @match        *://*.sflep.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==
(function () {
  'use strict';

  var MINUTES = 10;
  // 允许用 localStorage 临时改间隔，不用改代码
  try {
    var _m = parseFloat(localStorage.getItem('wl_minutes') || '');
    if (_m >= 1) MINUTES = _m;
  } catch (e0) { /* 忽略 */ }
  try {
    if (window.__WL_NEXT_MINUTES__) MINUTES = Math.max(0.01, Number(window.__WL_NEXT_MINUTES__) || 20);
  } catch (e) { /* 忽略 */ }

  var isTop = false;
  try { isTop = (window.top === window); } catch (e) { isTop = false; }

  var nextAt = Date.now() + MINUTES * 60 * 1000;
  var paused = false;
  var pausedLeft = 0;
  var clicking = false;
  var timerId = null;
  var retryTimerId = null;
  var retryAt = 0;
  var overdue = false;
  var pausedOverdue = false;
  var resetGuard = false;
  var lastHref = '';
  var lastClickAt = 0;
  var lastStatus = '等待中';
  var lastHeartbeat = Date.now();
  var failedJumps = 0;
  var autoPlay = true;
  var autoPlayEl = null;
  var lastPlayAt = 0;
  var autoScroll = true;
  var autoScrollEl = null;
  var activityEl = null;
  var activityTimer = null;
  var activityNextAt = 0;
  var doingActivity = false;
  var ACTIVITY_MINUTES = 0;
  try {
    if (window.__WL_ACTIVITY_MINUTES__) {
      ACTIVITY_MINUTES = Math.max(0.01, Number(window.__WL_ACTIVITY_MINUTES__) || 0);
    }
  } catch (e) { /* 忽略 */ }
  var lastActivity = Date.now();
  var wakeLock = null;
  var panel = null;
  var countEl = null;
  var statusEl = null;
  var heartEl = null;
  var pauseBtn = null;

  function log() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[自动下一节]');
    try { console.log.apply(console, args); } catch (e) { /* 忽略 */ }
  }

  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var s = el.ownerDocument.defaultView.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  }

  function collectDocs(win, out) {
    out = out || [];
    try {
      if (win.document) out.push(win.document);
    } catch (e) {
      return out;
    }
    var frames = [];
    try { frames = win.frames || []; } catch (e) { frames = []; }
    for (var i = 0; i < frames.length; i++) {
      try { collectDocs(frames[i], out); } catch (e) { /* 跨域帧跳过 */ }
    }
    return out;
  }

  function textOf(el) {
    if (!el) return '';
    var t = '';
    try {
      t = el.innerText || el.textContent || '';
    } catch (e) { t = ''; }
    if (!t && el.value) t = el.value;
    if (!t) {
      try { t = el.getAttribute('aria-label') || el.getAttribute('title') || ''; } catch (e2) { t = ''; }
    }
    return String(t).replace(/\s+/g, ' ').trim();
  }

  // R E S T / RESET / 重置本次回答：绝对不能点
  function isReset(text) {
    var t = String(text || '');
    if (/重置|重做|清空|重新作答|重新回答/i.test(t)) return true;
    return /(?:^|[^a-z])(?:reset|restart|r\s*e\s*s\s*t)(?![a-z])/i.test(t);
  }

  function isBad(text) {
    if (isReset(text)) return true;
    return /submit|提交|check|检查|save|保存|previous|prev|back|上一步|上节|上一节|上一页|上一课|上一部分|上一题|返回|finish|完成|close|关闭/i.test(text);
  }

  function clickEl(el) {
    if (!el) return false;
    try {
      if (isReset(textOf(el) + ' ' + clsOf(el) + ' ' + (el.id || '') + ' ' + (el.getAttribute('href') || '') + ' ' + (el.getAttribute('onclick') || ''))) return false;
    } catch (eR) { /* 忽略 */ }
    // 如果拿到的是 <li class="c_s_3_2">，先找里面的 <a>
    try {
      if (el.tagName === 'LI') {
        var inner = el.querySelector('a[href*="NextSCO"],a');
        if (inner) el = inner;
      }
    } catch (e) { /* 忽略 */ }
    // 页面自己的“下节”：<a href="javascript:NextSCO();"></a>
    try {
      var href = el.getAttribute('href') || '';
      var onclick = el.getAttribute('onclick') || '';
      if (/NextSCO/i.test(href) || /NextSCO/i.test(onclick)) {
        var win = el.ownerDocument.defaultView;
        try {
          if (win && typeof win.NextSCO === 'function') {
            win.NextSCO();
            return true;
          }
        } catch (e0) { /* 尝试 top */ }
        try {
          if (window.top && window.top !== window && typeof window.top.NextSCO === 'function') {
            window.top.NextSCO();
            return true;
          }
        } catch (e1) { /* 继续普通 click */ }
      }
    } catch (e2) { /* 忽略 */ }

    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    } catch (e) { /* 继续用事件兜底 */ }
    try {
      var win = el.ownerDocument.defaultView;
      var r = el.getBoundingClientRect();
      var x = r.left + r.width / 2;
      var y = r.top + r.height / 2;
      ['mousedown', 'mouseup', 'click'].forEach(function (type) {
        el.dispatchEvent(new win.MouseEvent(type, {
          bubbles: true, cancelable: true, view: win, clientX: x, clientY: y
        }));
      });
      return true;
    } catch (e2) {
      return false;
    }
  }

  function isNextText(text) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return false;
    if (/^(next|next\s*[>›»→]|下节|下一节|下一页|下一部分|下一课|下一个|下一题)$/i.test(t)) return true;
    if (/^(>|›|»|→)$/.test(t)) return true;
    return false;
  }

  function isBlueColor(value) {
    if (!value) return false;
    var m = String(value).match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return false;
    var r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
    return b >= 120 && b > r + 30 && b > g + 10;
  }

  // 兜底：右下角无文字的蓝色圆形右箭头（截图里的“下节”）
  function findBottomRightArrow(doc) {
    var win = doc.defaultView;
    if (!win) return null;
    var vw = win.innerWidth || doc.documentElement.clientWidth || 0;
    var vh = win.innerHeight || doc.documentElement.clientHeight || 0;
    if (!vw || !vh) return null;

    var best = null;
    var seen = [];
    for (var dx = 8; dx <= 140; dx += 8) {
      for (var dy = 8; dy <= 140; dy += 8) {
        var x = vw - dx, y = vh - dy;
        var el = null;
        try { el = doc.elementFromPoint(x, y); } catch (e) { continue; }
        if (!el) continue;

        for (var depth = 0; depth < 5 && el && el !== doc.body && el !== doc.documentElement; depth++, el = el.parentElement) {
          if (seen.indexOf(el) >= 0) continue;
          seen.push(el);
          if (panel && panel.contains(el)) continue;
          if (!visible(el)) continue;

          var r = el.getBoundingClientRect();
          if (r.width > 150 || r.height > 150) continue;
          if (r.left < vw * 0.80 || r.top < vh * 0.75) continue;

          var txt = textOf(el);
          var label = txt + ' ' +
            (el.getAttribute('aria-label') || '') + ' ' +
            (el.getAttribute('title') || '') + ' ' +
            (el.getAttribute('alt') || '') + ' ' +
            (el.getAttribute('data-action') || '') + ' ' +
            (el.getAttribute('data-type') || '') + ' ' +
            (el.getAttribute('href') || '') + ' ' +
            (el.getAttribute('onclick') || '') + ' ' +
            (el.id || '') + ' ' + (el.className || '');
          if (isBad(label)) continue;

          var st = win.getComputedStyle(el);
          var blue = isBlueColor(st.color) ||
            isBlueColor(st.backgroundColor) ||
            isBlueColor(st.borderColor) ||
            isBlueColor(st.fill);
          var arrowLike = /next|下节|下一节|right|arrow|chevron|caret|forward/i.test(label);
          if (!blue && !arrowLike) continue;

          var dist = Math.hypot(vw - (r.left + r.width / 2), vh - (r.top + r.height / 2));
          var score = 1000000 - dist + (blue ? 100 : 0) + (arrowLike ? 100 : 0);
          if (!best || score > best.score) {
            best = { el: el, score: score, txt: txt || '蓝色右箭头' };
          }
          break;
        }
      }
    }
    return best;
  }

  // 最后兜底：右下角最下面的图标按钮（无文字、非蓝色、无 next 类名时）
  function findBottomMostIcon(doc) {
    var win = doc.defaultView;
    if (!win) return null;
    var vw = win.innerWidth || doc.documentElement.clientWidth || 0;
    var vh = win.innerHeight || doc.documentElement.clientHeight || 0;
    if (!vw || !vh) return null;

    var nodes;
    try {
      nodes = doc.querySelectorAll('button,a,[role="button"],div,span,i,svg,img');
    } catch (e) { return null; }

    var best = null;
    Array.prototype.forEach.call(nodes, function (el) {
      if (panel && panel.contains(el)) return;
      if (!visible(el)) return;
      var r = el.getBoundingClientRect();
      if (r.top < vh * 0.88 || r.left < vw * 0.82) return;
      if (r.width > 90 || r.height > 90) return;

      var txt = textOf(el);
      if (txt && txt.length > 2 && !/^[>›»→]$/.test(txt)) return;
      var label = txt + ' ' +
        (el.getAttribute('aria-label') || '') + ' ' +
        (el.getAttribute('title') || '') + ' ' +
        (el.getAttribute('alt') || '') + ' ' +
        (el.getAttribute('data-action') || '') + ' ' +
        (el.getAttribute('data-type') || '') + ' ' +
        (el.id || '') + ' ' + (el.className || '');
      if (isBad(label)) return;
      if (/help|support|feedback|assistant|ai伴学|回到顶部|back\s*to\s*top/i.test(label)) return;

      var st = win.getComputedStyle(el);
      if (st.pointerEvents === 'none') return;
      var clickable = /^(BUTTON|A|IMG|SVG|I)$/.test(el.tagName) ||
        el.getAttribute('role') === 'button' ||
        st.cursor === 'pointer';
      if (!clickable) return;

      var score = r.top + r.left / 1000;
      if (!best || score > best.score) best = { el: el, score: score, txt: txt || '右下角图标按钮' };
    });
    return best;
  }

  function findNextSCO() {
    var doc = document;
    var a = null;
    try {
      a = doc.querySelector('.c_s_3_2 a[href*="NextSCO"], .c_s_3_2 a[onclick*="NextSCO"], a[href*="NextSCO"], [onclick*="NextSCO"]');
    } catch (e) {}
    if (a) return { el: a, score: 1000000000, txt: 'NextSCO' };
    try {
      var li = doc.querySelector('.c_s_3_2');
      if (li) return { el: li, score: 1000000000, txt: 'NextSCO' };
    } catch (e2) {}
    return null;
  }

  function findNext() {
    // 2.7：只认顶部工具栏的 NextSCO；找不到就交给目录换节，绝不点正文右下角
    return findNextSCO();
  }

  function findNextLegacy() {
    var docs = collectDocs(window);
    var best = null;
    var sco = findNextSCO();
    if (sco) return sco;
    docs.forEach(function (doc) {
      var nodes;
      try {
        nodes = doc.querySelectorAll(
          'button,a,[role="button"],input[type="button"],input[type="submit"],div,span,i,svg,img,' +
          '[class*="next"],[id*="next"],[aria-label*="Next"],[title*="Next"]'
        );
      } catch (e) {
        return;
      }
      Array.prototype.forEach.call(nodes, function (el) {
        if (panel && panel.contains(el)) return;
        if (!visible(el)) return;
        try {
          if (el.closest('.courseware_list_1_1, .courseware_list_1_3')) return;
        } catch (e00) { /* 忽略 */ }
        var txt = textOf(el);
        var label = txt + ' ' +
          (el.getAttribute('aria-label') || '') + ' ' +
          (el.getAttribute('title') || '') + ' ' +
          (el.getAttribute('alt') || '') + ' ' +
          (el.getAttribute('data-action') || '') + ' ' +
          (el.getAttribute('data-type') || '') + ' ' +
          (el.getAttribute('href') || '') + ' ' +
          (el.getAttribute('onclick') || '') + ' ' +
          (el.id || '') + ' ' + (el.className || '');
        if (isBad(label)) return;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
        if (!isNextText(txt) && !/next|下节|下一节|下一页|下一课|下一部分/i.test(label)) return;

        var r = el.getBoundingClientRect();
        if (r.width > 420 || r.height > 120) return;
        // Next 一般在右下角：越靠下、越靠右，分数越高
        var score = r.top + r.left / 1000;
        var clickEl = el;
        try {
          var arrow = el.querySelector('i,svg,[class*="arrow"],[class*="right"]');
          if (arrow && visible(arrow)) clickEl = arrow;
        } catch (e) { /* 忽略 */ }
        if (!best || score > best.score) best = { el: clickEl, score: score, txt: txt };
      });
    });

    if (!best) {
      docs.forEach(function (doc) {
        var b = findBottomRightArrow(doc);
        if (b && (!best || b.score > best.score)) best = b;
      });
    }

    if (!best) {
      docs.forEach(function (doc) {
        var b = findBottomMostIcon(doc);
        if (b && (!best || b.score > best.score)) best = b;
      });
    }
    return best;
  }

  function isLoading() {
    var docs = collectDocs(window);
    for (var i = 0; i < docs.length; i++) {
      var doc = docs[i];
      var nodes;
      try {
        nodes = doc.querySelectorAll(
          '[class*="loading"],[class*="Loading"],[id*="loading"],' +
          '[class*="spinner"],[class*="Spinner"]'
        );
      } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) {
        var el = nodes[j];
        if (panel && panel.contains(el)) continue;
        if (!visible(el)) continue;
        var t = textOf(el);
        if (!t || /loading|加载|请稍候|缓冲|please wait/i.test(t)) return true;
      }
      try {
        var all = doc.querySelectorAll('div,span,p');
        for (var k = 0; k < all.length; k++) {
          var x = all[k];
          if (panel && panel.contains(x)) continue;
          if (!visible(x)) continue;
          var tx = textOf(x);
          if (/^loading\.{0,3}$/i.test(tx) || /^加载中\.{0,3}$/.test(tx)) return true;
        }
      } catch (e2) { /* 忽略 */ }
    }
    return false;
  }

  function signature() {
    var t = '';
    var v = null;
    var vsrc = '';
    try {
      var h = document.querySelector('h1,h2,[class*="title"],[class*="heading"]');
      if (h) t = textOf(h);
      v = document.querySelector('video');
      if (v) vsrc = v.currentSrc || v.src || '';
    } catch (e) { /* 忽略 */ }

    if (!t && !vsrc) {
      var oldDisplay = null;
      try {
        if (panel) {
          oldDisplay = panel.style.display;
          panel.style.display = 'none';
        }
        t = String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300);
      } catch (e2) { /* 忽略 */ }
      try { if (panel) panel.style.display = oldDisplay || ''; } catch (e3) { /* 忽略 */ }
    }
    return location.href + '|' + document.title + '|' + t + '|' + vsrc;
  }

  function autoPlayVideos() {
    if (!autoPlay) return;
    var docs = collectDocs(window);
    docs.forEach(function (doc) {
      var vids;
      try { vids = doc.querySelectorAll('video'); } catch (e) { return; }
      if (!vids.length) return;

      var paused = false;
      Array.prototype.forEach.call(vids, function (v) {
        try {
          if (v && !v.ended && v.paused) {
            paused = true;
            if (Date.now() - lastPlayAt < 3000) return;
            lastPlayAt = Date.now();
            v.muted = false;
            var p = v.play();
            if (p && p.catch) {
              p.catch(function () {
                try { v.muted = true; v.play().catch(function () {}); } catch (e) {}
              });
            }
          }
        } catch (e) { /* 忽略 */ }
      });

      if (paused) {
        var btns;
        try {
          btns = doc.querySelectorAll('[class*="play"],[aria-label*="play"],[title*="play"]');
        } catch (e2) { return; }
        for (var i = 0; i < btns.length; i++) {
          var b = btns[i];
          if (!visible(b)) continue;
          var label = String(b.className || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
          if (/pause|暂停/i.test(label)) continue;
          try { b.click(); } catch (e3) { /* 忽略 */ }
          break;
        }
      }
    });
  }

  function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator)) return;
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        try {
          lock.addEventListener('release', function () { wakeLock = null; });
        } catch (e) { /* 忽略 */ }
      }).catch(function () { /* 被浏览器拒绝就忽略 */ });
    } catch (e) { /* 忽略 */ }
  }

  function doActivity() {
    if (!autoScroll || doingActivity) return;
    doingActivity = true;
    var docs = collectDocs(window);
    var moved = 0;

    docs.forEach(function (doc) {
      try {
        var win = doc.defaultView;
        if (!win) return;
        // 同一文档 5 秒内只滚一次，避免 top/iframe 双滚
        try {
          var lastAct = Number(doc.documentElement.getAttribute('data-wl-act-at') || 0);
          if (Date.now() - lastAct < 5000) return;
          doc.documentElement.setAttribute('data-wl-act-at', String(Date.now()));
        } catch (e0) { /* 忽略 */ }

        try {
          win.dispatchEvent(new win.MouseEvent('mousemove', {
            bubbles: true,
            clientX: 40 + Math.floor(Math.random() * 240),
            clientY: 40 + Math.floor(Math.random() * 240)
          }));
        } catch (e) { /* 忽略 */ }

        var delta = 220 + Math.floor(Math.random() * 260);
        var didScroll = false;

        // 1) 先滚整个文档/窗口（大屏阅读页常用）
        var se = doc.scrollingElement || doc.documentElement;
        var beforeWin = win.pageYOffset || (se ? se.scrollTop : 0) || 0;
        var maxWin = se ? Math.max(0, se.scrollHeight - se.clientHeight) : 0;
        if (maxWin > 20) {
          var targetWin = Math.min(maxWin, beforeWin + delta);
          try {
            win.scrollTo(0, targetWin);
          } catch (e1) {
            if (se) se.scrollTop = targetWin;
          }
          setTimeout(function () {
            try {
              win.scrollTo(0, beforeWin);
            } catch (e2) {
              if (se) se.scrollTop = beforeWin;
            }
          }, 1700);
          didScroll = true;
        }

        // 2) 再滚主内容区里最大的可滚动 div（小屏/固定布局常用）
        var all;
        try { all = doc.querySelectorAll('div,main,section,article'); } catch (e3) { all = []; }
        var best = null;
        for (var i = 0; i < all.length; i++) {
          var el = all[i];
          if (!visible(el)) continue;
          if (el === se || el === doc.body || el === doc.documentElement) continue;
          if (el.scrollHeight <= el.clientHeight + 50) continue;
          try {
            var st = win.getComputedStyle(el);
            if (!/(auto|scroll)/.test(st.overflowY)) continue;
            if (st.position === 'fixed') continue;
            if (el.clientWidth < 180 || el.clientHeight < 120) continue;
            var area = el.clientWidth * el.clientHeight;
            if (!best || area > best.area) best = { el: el, area: area };
          } catch (e4) { /* 忽略 */ }
        }

        if (best) {
          var box = best.el;
          var beforeBox = box.scrollTop || 0;
          try {
            box.scrollTop = beforeBox + delta;
          } catch (e5) { /* 忽略 */ }
          setTimeout(function () {
            try { box.scrollTop = beforeBox; } catch (e6) { /* 忽略 */ }
          }, 1700);
          didScroll = true;
        }

        if (didScroll) moved++;
      } catch (e7) { /* 跨域帧跳过 */ }
    });

    lastActivity = Date.now();
    lastStatus = moved ? ('已模拟上下滚动（' + moved + ' 个区域）') : '当前页面没有可滚动区域';
    updatePanel();
    log('模拟活动：上下滚动 ' + moved + ' 个区域');
    setTimeout(function () { doingActivity = false; }, 2600);
  }

  function scheduleActivity() {
    if (activityTimer) clearTimeout(activityTimer);
    var minutes = ACTIVITY_MINUTES > 0 ? ACTIVITY_MINUTES : (12 + Math.random() * 6); // 默认 12–18 分钟
    var ms = minutes * 60 * 1000;
    activityNextAt = Date.now() + ms;
    activityTimer = setTimeout(function () {
      doActivity();
      scheduleActivity();
    }, ms);
  }

  function schedule(ms) {
    if (timerId) clearTimeout(timerId);
    if (retryTimerId) clearTimeout(retryTimerId);
    retryTimerId = null;
    retryAt = 0;
    overdue = false;
    nextAt = Date.now() + Math.max(500, ms);
    timerId = setTimeout(function () {
      timerId = null;
      clickNext(false);
    }, Math.max(500, ms));
  }

  function scheduleRetry(ms) {
    if (retryTimerId) clearTimeout(retryTimerId);
    retryAt = Date.now() + Math.max(500, ms);
    retryTimerId = setTimeout(function () {
      retryTimerId = null;
      if (overdue) clickNext(false);
    }, Math.max(500, ms));
  }

  function findShowMenu(docs) {
    for (var i = 0; i < docs.length; i++) {
      var doc = docs[i];
      var nodes;
      try {
        nodes = doc.querySelectorAll(
          'a[href*="ShowMenu"],area[href*="ShowMenu"],[onclick*="ShowMenu"],[href*="showmenu"]'
        );
      } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) return nodes[j];
    }
    return null;
  }

  function clsOf(el) {
    if (!el || el.nodeType !== 1) return '';
    var c = el.className;
    if (c && typeof c === 'object' && c.baseVal !== undefined) c = c.baseVal;
    return String(c || '');
  }

  // 真实指针序列：有些侧栏只监听 mousedown/mouseup，光靠 el.click() 不会动
  function hit(el) {
    if (!el) return false;
    try {
      if (isReset(textOf(el) + ' ' + clsOf(el) + ' ' + (el.id || '') + ' ' + (el.getAttribute('href') || '') + ' ' + (el.getAttribute('onclick') || ''))) return false;
    } catch (eR) { /* 忽略 */ }
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e0) { /* 忽略 */ }
    var doc, win;
    try { doc = el.ownerDocument; win = doc.defaultView; } catch (e1) { return false; }
    if (!win) return false;
    var r = { left: 0, top: 0, width: 0, height: 0 };
    try { r = el.getBoundingClientRect(); } catch (e2) { /* 忽略 */ }
    var x = r.left + Math.max(1, Math.min(r.width / 2, 40));
    var y = r.top + Math.max(1, Math.min(r.height / 2, 20));
    var base = { bubbles: true, cancelable: true, view: win, clientX: x, clientY: y, button: 0 };
    try {
      if (win.PointerEvent) el.dispatchEvent(new win.PointerEvent('pointerdown', base));
      el.dispatchEvent(new win.MouseEvent('mousedown', base));
      if (win.PointerEvent) el.dispatchEvent(new win.PointerEvent('pointerup', base));
      el.dispatchEvent(new win.MouseEvent('mouseup', base));
    } catch (e3) { /* 继续 click */ }
    try {
      if (typeof el.click === 'function') { el.click(); return true; }
    } catch (e4) { /* 继续派发 */ }
    try {
      el.dispatchEvent(new win.MouseEvent('click', base));
      return true;
    } catch (e5) { return false; }
  }

  // 当前可见小节标题（01. Unit Goals / 02. Quotation ...）
  function visibleSectionTitle() {
    var sels = ['.courseware_title', '.course_title', '.unit_title', 'h1', 'h2', '.c_s_3_1'];
    var ds = [document];
    try {
      for (var i = 0; i < window.frames.length; i++) {
        try { if (window.frames[i].document) ds.push(window.frames[i].document); } catch (e) {}
      }
    } catch (e0) {}
    for (var d = 0; d < ds.length; d++) {
      for (var j = 0; j < sels.length; j++) {
        var el = null;
        try { el = ds[d].querySelector(sels[j]); } catch (e1) {}
        var t = el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
        if (/^\d{1,2}\./.test(t)) return t;
      }
    }
    return '';
  }

  // 判断是否真的换了一节：URL / 可见小节标题 / 视频源 / iframe 地址 / sco 参数
  function jumpSig() {
    var vsrc = '', ifr = '', sco = '';
    try {
      var v = document.querySelector('video');
      if (v) vsrc = v.currentSrc || v.src || '';
    } catch (e0) { /* 忽略 */ }
    try {
      var f = document.querySelector('iframe');
      if (f) {
        ifr = f.src || '';
        try { ifr += '|' + f.contentWindow.location.href; } catch (e1) {}
      }
    } catch (e2) { /* 忽略 */ }
    try {
      var m = String(location.search || '').match(/[?&]sco=([^&]+)/i);
      if (m) sco = decodeURIComponent(m[1]);
    } catch (e3) { /* 忽略 */ }
    return location.href + '|' + document.title + '|' + visibleSectionTitle() + '|' + vsrc + '|' + ifr + '|' + sco;
  }

  // 侧栏判定：祖先里有 sidebar/menu/tree/chapter/目录 等特征，或位于页面右侧窄栏
  function inSidebar(el) {
    var n = el;
    for (var i = 0; i < 9 && n && n.nodeType === 1; i++, n = n.parentElement) {
      var sig = (n.id || '') + ' ' + clsOf(n);
      if (/sidebar|side-bar|aside|catalog|menu|tree|chapter|outline|lesson|course-?content|right-?panel|目录|章节|课程内容/i.test(sig)) return true;
    }
    try {
      var win = el.ownerDocument.defaultView;
      var vw = win.innerWidth || 0;
      var r = el.getBoundingClientRect();
      if (vw > 0 && r.width > 0 && r.left > vw * 0.55 && r.width < vw * 0.5) return true;
    } catch (e) { /* 忽略 */ }
    return false;
  }

  function isClickable(el) {
    var st = null;
    try { st = el.ownerDocument.defaultView.getComputedStyle(el); } catch (e) { /* 忽略 */ }
    if (st) {
      if (st.pointerEvents === 'none') return false;
      if (st.cursor === 'pointer') return true;
    }
    if (el.tagName === 'A' || el.tagName === 'BUTTON') return true;
    if (el.getAttribute('onclick')) return true;
    var role = el.getAttribute('role') || '';
    return role === 'treeitem' || role === 'menuitem' || role === 'link' || role === 'button';
  }

  // 侧栏里所有“看起来能点”的条目，包含 href="javascript:void(0)" 的
  function findSidebarCandidates(docs) {
    var out = [];
    docs.forEach(function (doc) {
      var nodes;
      try {
        nodes = doc.querySelectorAll('a,li,div,span,p,button,[role="treeitem"],[role="menuitem"]');
      } catch (e) { return; }
      Array.prototype.forEach.call(nodes, function (el) {
        if (panel && panel.contains(el)) return;
        if (!visible(el)) return;
        try {
          if (el.closest('.courseware_list_1_1, .courseware_list_1_3')) return;
        } catch (e00) { /* 忽略 */ }
        var r;
        try { r = el.getBoundingClientRect(); } catch (e0) { return; }
        if (r.width < 8 || r.height < 8) return;
        if (r.height > 110 || r.width > 460) return;
        var txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 60) return;
        var href = el.getAttribute('href') || '';
        var onclick = el.getAttribute('onclick') || '';
        var cls = clsOf(el);
        var label = txt + ' ' + href + ' ' + onclick + ' ' + cls;
        if (/ShowMenu|NextSCO|上节|下一节|下节|Submit|提交|关闭|退出|返回|首页|帮助|客服|登录|注册|个人中心|设置|消息/i.test(label)) return;
        if (/ShowNote|ShowDictionary|showAiPartner|Feedback|HideInfo|ReturnMain|PrevSCO/i.test(href + ' ' + onclick)) return;
        if (/^(笔记|词典|AI伴学|目录|反馈)$/i.test(txt)) return;
        if (/未开放|未解锁|已锁定/i.test(label)) return;
        if (isReset(label) || isReset(txt)) return;
        if (el.getAttribute('aria-disabled') === 'true') return;
        if (/(^|\s)(is-)?disabled(\s|$)/i.test(clsOf(el))) return;
        if (/没找到|重试|目录换节|已通过|自动下一节|已暂停|心跳|活动\s*\d/i.test(txt)) return;
        if (!inSidebar(el)) return;
        if (!isClickable(el)) return;
        // 排掉“容器”：子元素里有同样文案的可见节点
        var dupChild = false;
        for (var i = 0; i < el.children.length; i++) {
          var c = el.children[i];
          if (visible(c) && String(c.textContent || '').replace(/\s+/g, ' ').trim() === txt) { dupChild = true; break; }
        }
        if (dupChild) return;
        out.push({
          el: el,
          txt: txt,
          scoLike: /OpenSCO|GoSCO|StudyCourse|sco=|SCO\(|data-sco|data-id|data-key|data-index/i.test(label)
        });
      });
    });
    // 去掉包含其他候选的父节点，只留最里层
    return out.filter(function (it) {
      return !out.some(function (o) { return o !== it && it.el.contains(o.el); });
    });
  }

  // 点开侧栏里“合着”的展开箭头
  function expandSidebarOnce() {
    var docs = collectDocs(window);
    var count = 0;
    docs.forEach(function (doc) {
      var nodes;
      try {
        nodes = doc.querySelectorAll('[class*="arrow"],[class*="caret"],[class*="expand"],[class*="icon-arrow"],[aria-expanded="false"]');
      } catch (e) { return; }
      Array.prototype.forEach.call(nodes, function (el) {
        if (count >= 3) return;
        if (panel && panel.contains(el)) return;
        if (!visible(el)) return;
        var r;
        try { r = el.getBoundingClientRect(); } catch (e0) { return; }
        if (r.width > 56 || r.height > 56) return;
        if (!inSidebar(el)) return;
        var sig = clsOf(el) + ' ' + (el.getAttribute('aria-expanded') || '');
        if (/expanded|open|down|bottom/i.test(sig) && !/collapsed|closed/i.test(sig)) return;
        if (!/arrow|caret|expand|collapsed|closed|right/i.test(sig)) return;
        hit(el);
        count++;
      });
    });
    return count;
  }

  // 通用侧栏换节：点一个 → 没换节就再点新出现的子项，最多 4 次
  function trySidebar(done) {
    done = done || function () {};
    var tried = [];
    var clicks = 0;

    function choose(list) {
      var pool = list.filter(function (it) {
        return !tried.some(function (x) { return x === it.el; });
      });
      if (!pool.length) return null;
      var sco = pool.filter(function (it) { return it.scoLike; });
      if (sco.length) pool = sco;
      return pool[Math.floor(Math.random() * pool.length)];
    }

    function step() {
      var list = [];
      try { list = findSidebarCandidates(collectDocs(window)); } catch (e) { list = []; }
      var pick = choose(list);
      if (!pick) {
        if (clicks === 0) {
          var show = findShowMenu(collectDocs(window));
          if (show) {
            clicks = 1;
            hit(show);
            setTimeout(step, 1100);
            return;
          }
        }
        done(false);
        return;
      }
      tried.push(pick.el);
      clicks++;
      var before = jumpSig();
      var beforeHref = location.href;
      lastStatus = '侧栏点击：' + String(pick.txt).slice(0, 14);
      updatePanel();
      log(lastStatus);
      hit(pick.el);
      var t0 = Date.now();
      (function poll() {
        if (jumpSig() !== before || location.href !== beforeHref) { done(true, pick.txt); return; }
        if (Date.now() - t0 >= 3500) {
          if (clicks < 4) { step(); return; }
          done(false);
          return;
        }
        setTimeout(poll, 300);
      })();
    }
    step();
  }

  // WE Learn 真实侧栏：.courseware_sidebar > li#liSCO_... > a[onclick="SelectSCO('ITEM-...')"]
  function findWeLearnSidebar(docs) {
    for (var i = 0; i < docs.length; i++) {
      var sb = null;
      try {
        sb = docs[i].querySelector('.courseware_sidebar, #tab1.choose_class_content, .choose_class_content');
      } catch (e) { continue; }
      if (sb && visible(sb)) return sb;
    }
    return null;
  }

  function findWeLearnItems(docs) {
    var sb = findWeLearnSidebar(docs);
    var out = [];
    if (!sb) return out;
    var nodes;
    try {
      nodes = sb.querySelectorAll('li[id^="liSCO_"] a[onclick*="SelectSCO"]');
    } catch (e) { return out; }
    Array.prototype.forEach.call(nodes, function (a) {
      var li = null;
      try { li = a.closest('li'); } catch (e0) { li = a.parentElement; }
      if (li && li.classList.contains('courseware_current')) return;
      if (!visible(a)) return;
      var txt = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) return;
      out.push({ el: a, txt: txt });
    });
    return out;
  }

  // 展开还没展开的单元（只点标题，不点 Submit）
  function expandWeLearnUnits() {
    var sb = findWeLearnSidebar(collectDocs(window));
    if (!sb) return 0;
    var n = 0;
    var heads;
    try { heads = sb.querySelectorAll('.courseware_list_1_1.expandable'); } catch (e) { return 0; }
    Array.prototype.forEach.call(heads, function (h) {
      if (n >= 3) return;
      if (h.classList.contains('openheader')) return;
      var a = h.querySelector('a');
      if (!a || !visible(a)) return;
      hit(a);
      n++;
    });
    return n;
  }

  // 确定性换节：展开第一个折叠单元，点它里面的第一节
  // 侧栏即使关着也能拿到 DOM
  function welearnSidebarAny(docs) {
    for (var i = 0; i < docs.length; i++) {
      var sb = null;
      try { sb = docs[i].querySelector('.courseware_sidebar, #tab1.choose_class_content, .choose_class_content'); } catch (e) { continue; }
      if (sb) return sb;
    }
    return null;
  }

  function welearnSections() {
    var sb = welearnSidebarAny(collectDocs(window));
    if (!sb) return [];
    var selectors = [
      'li[id^="liSCO_"] a',
      'a[onclick*="SelectSCO"]',
      'a[onclick*="OpenSCO"]',
      'a[onclick*="StudyCourse"]',
      'a[href*="sco="]',
      '[data-sco]'
    ];
    var links = [];
    selectors.forEach(function (sel) {
      try {
        Array.prototype.forEach.call(sb.querySelectorAll(sel), function (a) {
          if (links.indexOf(a) < 0) links.push(a);
        });
      } catch (e) {}
    });
    var out = [];
    links.forEach(function (a) {
      try {
        if (a.closest && !a.closest('.courseware_sidebar, .choose_class_content, #tab1')) return;
      } catch (e0) {}
      var t = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || /课程说明|目录|问答|词典|笔记|AI伴学|Helpful Words|Script/i.test(t)) return;
      var label = t + ' ' + (a.getAttribute('onclick') || '') + ' ' + (a.getAttribute('href') || '') + ' ' + (a.className || '');
      if (!/SelectSCO|OpenSCO|StudyCourse|sco=|data-sco|liSCO_/i.test(label) &&
          !/Unit|Part|Section|Lesson|Reading|Listening|Exercise|Unit\s*\d/i.test(t)) return;
      out.push(a);
    });
    return out;
  }

  function readScoIndex(len) {
    var n = 0;
    try { n = parseInt(localStorage.getItem('wl_sco_index') || '0', 10); } catch (e) { n = 0; }
    if (!isFinite(n)) n = 0;
    n = n % len;
    if (n < 0) n += len;
    return n;
  }

  function writeScoIndex(n) {
    try { localStorage.setItem('wl_sco_index', String(n)); } catch (e) { /* 忽略 */ }
  }

  // 换节前先真正打开侧边目录；已经打开就直接继续
  function ensureMenuOpen(cb) {
    var sb = findWeLearnSidebar(collectDocs(window));
    if (sb && visible(sb)) { cb(); return; }
    var show = findShowMenu(collectDocs(window));
    if (!show) { cb(); return; }
    hit(show);
    setTimeout(cb, 900);
  }

  // 按目录顺序一节一节走；到最后一节后回到第一节继续循环
  function welearnJump(done) {
    done = done || function () {};
    var links = welearnSections();
    if (!links.length) { done(false); return; }
    var start = readScoIndex(links.length);
    var tried = 0;

    function attempt(pos) {
      if (tried >= 3) { done(false); return; }
      tried++;
      var realPos = pos % links.length;
      var a = links[realPos];
      var li = null;
      try { li = a.closest('li'); } catch (e0) { li = a.parentElement; }
      if (li && li.classList.contains('courseware_current')) {
        writeScoIndex((realPos + 1) % links.length);
        attempt(realPos + 1);
        return;
      }

      var ul = null;
      try { ul = a.closest('ul.categoryitems'); } catch (e1) { ul = null; }
      var head = null;
      if (ul && ul.id) {
        try { head = document.getElementById(ul.id.replace(/^ul_/, '')); } catch (e2) { head = null; }
      }
      var needOpen = false;
      if (ul) {
        try { needOpen = getComputedStyle(ul).display === 'none'; } catch (e3) { needOpen = false; }
      }

      function clickNow() {
        var txt = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
        var before = jumpSig();
        var beforeHref = location.href;
        lastStatus = '第 ' + (realPos + 1) + '/' + links.length + ' 节：' + txt.slice(0, 14);
        updatePanel();
        log(lastStatus);
        hit(a);
        var t0 = Date.now();
        (function poll() {
          if (jumpSig() !== before || location.href !== beforeHref) {
            writeScoIndex((realPos + 1) % links.length);
            lastStatus = '已换到第 ' + (realPos + 1) + '/' + links.length + ' 节，重新计时';
            updatePanel();
            log(lastStatus);
            done(true, txt);
            return;
          }
          if (Date.now() - t0 >= 4000) {
            writeScoIndex((realPos + 1) % links.length);
            attempt(realPos + 1);
            return;
          }
          setTimeout(poll, 300);
        })();
      }

      ensureMenuOpen(function () {
        if (needOpen && head) {
          hit(head.querySelector('a'));
          setTimeout(clickNow, 900);
        } else {
          clickNow();
        }
      });
    }

    attempt(start);
  }

  function findCatalogItems(docs) {
    var curSco = '';
    try {
      var m = String(location.search || '').match(/[?&]sco=([^&]+)/i);
      if (m) curSco = decodeURIComponent(m[1]);
    } catch (e) { /* 忽略 */ }

    var items = [];
    // WE Learn 侧栏精确结构：li#liSCO_... a[onclick="SelectSCO('ITEM-...')"]
    try {
      findWeLearnItems(docs).forEach(function (it) {
        items.push({ el: it.el, txt: it.txt, scoLike: true, leaf: true });
      });
    } catch (e0) { /* 忽略 */ }
    docs.forEach(function (doc) {
      var nodes;
      try {
        nodes = doc.querySelectorAll('a,li,div,span');
      } catch (e) { return; }
      Array.prototype.forEach.call(nodes, function (el) {
        if (panel && panel.contains(el)) return;
        if (!visible(el)) return;
        var txt = textOf(el);
        if (!txt || txt.length > 80) return;
        var href = el.getAttribute('href') || '';
        var onclick = el.getAttribute('onclick') || '';
        var cls = clsOf(el);
        var label = txt + ' ' + href + ' ' + onclick + ' ' + cls;
        if (/ShowMenu|NextSCO|上节|下一节|下节|Submit|提交|关闭|退出|返回|首页|帮助|客服/i.test(label)) return;
        if (/未开放|未解锁|已锁定/i.test(label)) return;
        if (isReset(label) || isReset(txt)) return;
        if (el.getAttribute('aria-disabled') === 'true') return;
        if (/(^|\s)(is-)?disabled(\s|$)/i.test(clsOf(el))) return;
        if (/^目录$|^catalog$/i.test(txt.trim())) return;
        if (/没找到|重试|目录换节|已通过|自动下一节/i.test(txt)) return;
        if (curSco && label.indexOf(curSco) >= 0) return;

        var scoLike = /OpenSCO|GoSCO|StudyCourse|sco=|SelectSCO|data-sco|liSCO_/i.test(label);
        if (!scoLike) return;
        if (!inSidebar(el)) return;

        var leaf = !Array.prototype.some.call(el.children, function (c) {
          return textOf(c) === txt;
        });
        items.push({ el: el, txt: txt, scoLike: scoLike, leaf: leaf });
      });
    });

    // 补充：侧栏里 href="javascript:void(0)" 的条目（按结构识别，不靠链接）
    try {
      findSidebarCandidates(docs).forEach(function (it) {
        items.push({ el: it.el, txt: it.txt, scoLike: it.scoLike, leaf: true });
      });
    } catch (e2) { /* 忽略 */ }

    // 去重：同一元素/同一文案只留一个，优先真正的 SCO 链接和叶子节点
    var out = [];
    var seen = {};
    var seenEl = [];
    items.sort(function (a, b) {
      return (b.scoLike ? 1 : 0) - (a.scoLike ? 1 : 0) || (b.leaf ? 1 : 0) - (a.leaf ? 1 : 0);
    });
    items.forEach(function (it) {
      if (seenEl.indexOf(it.el) >= 0) return;
      var key = it.txt + '|' + (it.el.getAttribute('onclick') || '') + '|' + (it.el.getAttribute('href') || '');
      if (seen[key]) return;
      seen[key] = 1;
      seenEl.push(it.el);
      out.push(it);
    });
    return out;
  }

  function tryCatalog(done) {
    done = done || function () {};
    var stage = 0;

    function clickOne(list, next) {
      if (!list || !list.length) { next(); return; }
      var pool = list.slice(0, 10);
      var idx = 0;

      function attempt() {
        if (idx >= pool.length) { next(); return; }
        var it = pool[idx++];
        var before = jumpSig();
        var beforeHref = location.href;
        lastStatus = '目录点击：' + String(it.txt).slice(0, 14);
        updatePanel();
        log(lastStatus);
        hit(it.el);
        var t0 = Date.now();
        (function poll() {
          if (jumpSig() !== before || location.href !== beforeHref) {
            lastStatus = '已通过目录换节：' + String(it.txt).slice(0, 20);
            updatePanel();
            log(lastStatus);
            done(true, it.txt);
            return;
          }
          if (Date.now() - t0 >= 4000) { attempt(); return; }
          setTimeout(poll, 300);
        })();
      }
      attempt();
    }

    function scan(next) {
      var list = [];
      try { list = findCatalogItems(collectDocs(window)); } catch (e) { list = []; }
      if (list.length) log('目录候选', list.length, list[0].txt);
      clickOne(list, next);
    }

    function openMenu(next) {
      if (findWeLearnSidebar(collectDocs(window))) { next(); return; }
      var show = findShowMenu(collectDocs(window));
      if (!show) { next(); return; }
      hit(show);
      setTimeout(next, 1400);
    }

    function expand(next) {
      var n = 0;
      try { n = expandSidebarOnce(); } catch (e) { n = 0; }
      setTimeout(next, n ? 900 : 0);
    }

    function expandUnits(next) {
      var n = 0;
      try { n = expandWeLearnUnits(); } catch (e) { n = 0; }
      setTimeout(next, n ? 900 : 0);
    }

    function welearn(next) {
      try {
        welearnJump(function (ok, txt) {
          if (ok) { done(true, txt); return; }
          next();
        });
      } catch (e) { next(); }
    }

    function generic(next) {
      trySidebar(function (ok, txt) {
        if (ok) {
          lastStatus = '已通过侧栏换节：' + String(txt || '').slice(0, 20);
          updatePanel();
          done(true, txt);
          return;
        }
        next();
      });
    }

    // 依次尝试：打开目录 → 展开单元 → 找真正的节 → 展开箭头 → 再找 → 通用侧栏点击
    var steps = [openMenu, welearn, expandUnits, scan, expand, scan, generic];
    function next() {
      if (stage >= steps.length) { done(false); return; }
      var fn = steps[stage++];
      fn(next);
    }
    next();
  }

  function clickNext(manual) {
    if (clicking) return false;
    clicking = true;
    lastClickAt = Date.now();
    if (timerId) clearTimeout(timerId);
    timerId = null;
    if (retryTimerId) clearTimeout(retryTimerId);
    retryTimerId = null;
    retryAt = 0;
    overdue = true;
    // 每次尝试都从当前时刻重新显示 20:00；重试不会把主计时改成 1 分钟
    nextAt = Date.now() + MINUTES * 60 * 1000;

    if (isLoading()) {
      clicking = false;
      lastStatus = '页面还在加载，稍后重试';
      updatePanel();
      log(lastStatus);
      scheduleRetry(30 * 1000);
      return false;
    }

    var beforeSig = signature();
    var found = findNext();
    if (found) {
      // 全 frame 锁：同一文档 5 秒内只允许点一次，避免 top/iframe 双点
      try {
        var doc = found.el.ownerDocument;
        var last = Number(doc.documentElement.getAttribute('data-wl-next-at') || 0);
        if (Date.now() - last < 5000) {
          clicking = false;
          overdue = false;
          schedule(MINUTES * 60 * 1000);
          return false;
        }
        doc.documentElement.setAttribute('data-wl-next-at', String(Date.now()));
      } catch (e) { /* 忽略 */ }

      lastStatus = (manual ? '手动跳转：' : '时间到：') + (found.txt || 'Next');
      updatePanel();
      log(lastStatus);
      try { clickEl(found.el); } catch (e) { log('点击失败', e && e.message); }
      setTimeout(function () {
        clicking = false;
        var afterSig = signature();
        if (afterSig !== beforeSig) {
          failedJumps = 0;
          lastStatus = '已跳转，重新计时';
          schedule(MINUTES * 60 * 1000);
        } else {
          failedJumps++;
          if (failedJumps >= 2) {
            lastStatus = '下节没反应，尝试目录换节';
            updatePanel();
            tryCatalog(function (ok) {
              if (ok) {
                overdue = false;
                failedJumps = 0;
                if (!/第 \d+\/\d+ 节/.test(lastStatus)) lastStatus = '已通过目录换节，重新计时';
                schedule(MINUTES * 60 * 1000);
              } else {
                lastStatus = '页面可能卡住，请手动刷新或点视频播放';
                scheduleRetry(60 * 1000);
              }
              updatePanel();
            });
          } else {
            lastStatus = '点击了但页面没变化，稍后重试';
            scheduleRetry(10 * 1000);
          }
        }
        updatePanel();
      }, 4500);
      return true;
    }

    lastStatus = '没找到箭头/Next，尝试目录换节';
    updatePanel();
    log(lastStatus);
    tryCatalog(function (ok) {
      clicking = false;
      if (ok) {
        overdue = false;
        failedJumps = 0;
        if (!/第 \d+\/\d+ 节/.test(lastStatus)) lastStatus = '已通过目录换节，重新计时';
        schedule(MINUTES * 60 * 1000);
      } else {
        lastStatus = '没找到箭头/Next，稍后重试';
        scheduleRetry(30 * 1000);
      }
      updatePanel();
    });
    return true;
  }

  function fmt(ms) {
    var sec = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function updatePanel() {
    if (!panel) return;
    var left = paused ? pausedLeft : (nextAt - Date.now());
    if (countEl) countEl.textContent = paused ? ('已暂停 ' + fmt(left)) : fmt(left);
    if (statusEl) {
      var retryText = '';
      if (!paused && overdue && retryAt) {
        retryText = ' ｜ 重试 ' + fmt(retryAt - Date.now());
      }
      statusEl.textContent = (resetGuard && paused)
        ? 'RESET 保护：已暂停，确认后点“继续”'
        : (lastStatus + retryText);
    }
    if (heartEl) heartEl.textContent = '心跳 ' + new Date(lastHeartbeat).toLocaleTimeString();
    if (activityEl) activityEl.textContent = '活动 ' + new Date(lastActivity).toLocaleTimeString();
    if (pauseBtn) pauseBtn.textContent = paused ? '继续' : '暂停';
  }

  function buildPanel() {
    if (!isTop || panel) return;
    if (!document.body) return;
    panel = document.createElement('div');
    panel.id = 'wl-next-panel';
    panel.style.cssText = [
      'position:fixed', 'right:16px', 'top:16px', 'z-index:2147483647',
      'width:210px', 'padding:12px 14px', 'border-radius:10px',
      'background:rgba(24,28,36,.92)', 'color:#fff',
      'font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,.35)', 'user-select:none'
    ].join(';');

    var title = document.createElement('div');
    title.textContent = 'WE Learn 自动下一节 v2.7';
    title.style.cssText = 'font-weight:700;font-size:13px;margin-bottom:4px;';
    panel.appendChild(title);

    countEl = document.createElement('div');
    countEl.id = 'wl-next-count';
    countEl.textContent = fmt(nextAt - Date.now());
    countEl.style.cssText = 'font-size:26px;font-weight:700;letter-spacing:1px;line-height:1.2;';
    panel.appendChild(countEl);

    statusEl = document.createElement('div');
    statusEl.id = 'wl-next-status';
    statusEl.textContent = lastStatus;
    statusEl.style.cssText = 'font-size:11px;opacity:.75;margin:4px 0 4px;min-height:16px;';
    panel.appendChild(statusEl);

    heartEl = document.createElement('div');
    heartEl.id = 'wl-next-heart';
    heartEl.textContent = '心跳 ' + new Date(lastHeartbeat).toLocaleTimeString();
    heartEl.style.cssText = 'font-size:10px;opacity:.5;margin-bottom:2px;';
    panel.appendChild(heartEl);

    activityEl = document.createElement('div');
    activityEl.id = 'wl-next-activity';
    activityEl.textContent = '活动 ' + new Date(lastActivity).toLocaleTimeString();
    activityEl.style.cssText = 'font-size:10px;opacity:.5;margin-bottom:8px;';
    panel.appendChild(activityEl);

    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;';

    pauseBtn = document.createElement('button');
    pauseBtn.textContent = '暂停';
    pauseBtn.style.cssText = 'flex:1;padding:5px 0;border:0;border-radius:6px;background:#3a4250;color:#fff;cursor:pointer;font-size:12px;';
    pauseBtn.onclick = function () {
      if (!paused) {
        pausedLeft = Math.max(0, nextAt - Date.now());
        pausedOverdue = overdue;
        paused = true;
        if (timerId) clearTimeout(timerId);
        timerId = null;
        if (retryTimerId) clearTimeout(retryTimerId);
        retryTimerId = null;
        retryAt = 0;
        lastStatus = '已暂停';
      } else {
        paused = false;
        resetGuard = false;
        lastStatus = '继续计时';
        overdue = pausedOverdue;
        if (overdue) scheduleRetry(1000);
        else schedule(pausedLeft);
      }
      updatePanel();
    };
    row.appendChild(pauseBtn);

    var nowBtn = document.createElement('button');
    nowBtn.textContent = '立即下一节';
    nowBtn.style.cssText = 'flex:1;padding:5px 0;border:0;border-radius:6px;background:#2f6fed;color:#fff;cursor:pointer;font-size:12px;';
    nowBtn.onclick = function () {
      if (paused) {
        paused = false;
        pausedLeft = 0;
      }
      resetGuard = false;
      clickNext(true);
    };
    row.appendChild(nowBtn);
    panel.appendChild(row);

    var autoRow = document.createElement('label');
    autoRow.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:10px;opacity:.7;margin-top:6px;cursor:pointer;';
    autoPlayEl = document.createElement('input');
    autoPlayEl.type = 'checkbox';
    autoPlayEl.checked = autoPlay;
    autoPlayEl.onchange = function () { autoPlay = !!autoPlayEl.checked; };
    autoRow.appendChild(autoPlayEl);
    autoRow.appendChild(document.createTextNode('自动播放视频'));
    panel.appendChild(autoRow);

    var scrollRow = document.createElement('label');
    scrollRow.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:10px;opacity:.7;margin-top:4px;cursor:pointer;';
    autoScrollEl = document.createElement('input');
    autoScrollEl.type = 'checkbox';
    autoScrollEl.checked = autoScroll;
    autoScrollEl.onchange = function () {
      autoScroll = !!autoScrollEl.checked;
      if (autoScroll) scheduleActivity();
    };
    scrollRow.appendChild(autoScrollEl);
    scrollRow.appendChild(document.createTextNode('定时上下滚动'));
    panel.appendChild(scrollRow);

    var catBtn = document.createElement('button');
    catBtn.textContent = '目录换节';
    catBtn.style.cssText = 'width:100%;margin-top:6px;padding:5px 0;border:0;border-radius:6px;background:#5a4a2a;color:#fff;cursor:pointer;font-size:11px;';
    catBtn.onclick = function () {
      if (paused) { paused = false; pausedLeft = 0; }
      catBtn.textContent = '正在打开目录…';
      tryCatalog(function (ok) {
        catBtn.textContent = ok ? '已换节' : '目录换节';
        if (ok) {
          overdue = false;
          failedJumps = 0;
          if (!/第 \d+\/\d+ 节/.test(lastStatus)) lastStatus = '已通过目录换节，重新计时';
          schedule(MINUTES * 60 * 1000);
        } else {
          lastStatus = '目录里没找到可点条目';
        }
        updatePanel();
      });
    };
    panel.appendChild(catBtn);

    var scanBtn = document.createElement('button');
    scanBtn.textContent = '扫描侧栏';
    scanBtn.style.cssText = 'width:100%;margin-top:6px;padding:5px 0;border:0;border-radius:6px;background:#2b4a3f;color:#fff;cursor:pointer;font-size:11px;';
    scanBtn.onclick = function () {
      var list = [];
      try { list = findSidebarCandidates(collectDocs(window)); } catch (e) { list = []; }
      var names = list.slice(0, 12).map(function (it) { return it.txt; }).join(' / ');
      lastStatus = '侧栏可点 ' + list.length + ' 个' + (names ? '：' + names.slice(0, 70) : '');
      updatePanel();
      try {
        console.log('[自动下一节] 侧栏候选', list.map(function (it) {
          return { text: it.txt, tag: it.el.tagName, cls: clsOf(it.el), href: it.el.getAttribute('href'), onclick: it.el.getAttribute('onclick') };
        }));
      } catch (e2) { /* 忽略 */ }
    };
    panel.appendChild(scanBtn);

    var note = document.createElement('div');
    note.textContent = '每 ' + MINUTES + ' 分钟点一次 下节/Next；全 frame 防休眠；不点 Submit / RESET（重置回答）';
    note.style.cssText = 'font-size:10px;opacity:.55;margin-top:8px;line-height:1.35;';
    panel.appendChild(note);

    document.body.appendChild(panel);
    updatePanel();
  }

  // 到点自动执行“目录换节”（这条在真实页面已验证能换节）
  function autoAdvance() {
    if (clicking) return;
    clicking = true;
    lastClickAt = Date.now();
    overdue = true;
    nextAt = Date.now() + MINUTES * 60 * 1000;
    lastStatus = '时间到，自动目录换节…';
    updatePanel();
    log(lastStatus);
    tryCatalog(function (ok) {
      clicking = false;
      if (ok) {
        overdue = false;
        failedJumps = 0;
        lastStatus = '已自动目录换节，重新计时';
        schedule(MINUTES * 60 * 1000);
      } else {
        lastStatus = '自动目录换节失败，尝试下一节';
        updatePanel();
        clickNext(false);
        return;
      }
      updatePanel();
    });
  }

  function tick() {
    // 手动切页/SPA 换节：重新从 10 分钟开始，避免“刚切页 1 分钟就跳”
    try {
      if (location.href !== lastHref) {
        lastHref = location.href;
        if (!clicking && Date.now() - lastClickAt > 5000) {
          failedJumps = 0;
          lastStatus = '页面已切换，重新计时';
          schedule(MINUTES * 60 * 1000);
        }
      }
    } catch (e) { /* 忽略 */ }

    // 已到点但还没成功跳转：只在 overdue 状态下按 retryAt 重试
    if (!paused && !clicking && overdue && retryAt &&
        Date.now() >= retryAt && Date.now() - lastClickAt > 5000) {
      autoAdvance();
    } else if (!paused && !clicking && !overdue &&
        Date.now() >= nextAt && Date.now() - lastClickAt > 5000) {
      autoAdvance();
    }
    if (autoScroll && !doingActivity && Date.now() >= activityNextAt) {
      doActivity();
      scheduleActivity();
    }
    updatePanel();
  }

  // 防休眠：每 2 分钟在 top 和所有可读 iframe 里轻微动一下
  function heartbeat() {
    var docs = collectDocs(window);
    docs.forEach(function (doc) {
      try {
        var win = doc.defaultView;
        if (!win) return;
        ['mousemove', 'pointermove'].forEach(function (type) {
          try {
            win.dispatchEvent(new win.MouseEvent(type, {
              bubbles: true, clientX: 8, clientY: 8
            }));
          } catch (e) { /* 忽略 */ }
        });
        try {
          doc.dispatchEvent(new win.KeyboardEvent('keydown', {
            bubbles: true, key: 'Shift', code: 'ShiftLeft'
          }));
          doc.dispatchEvent(new win.KeyboardEvent('keyup', {
            bubbles: true, key: 'Shift', code: 'ShiftLeft'
          }));
        } catch (e2) { /* 忽略 */ }
        try {
          win.scrollBy(0, 1);
          setTimeout(function () {
            try { win.scrollBy(0, -1); } catch (e3) { /* 忽略 */ }
          }, 300);
        } catch (e4) { /* 忽略 */ }
      } catch (e5) { /* 跨域帧跳过 */ }
    });
    lastHeartbeat = Date.now();
    updatePanel();
  }

  // 处理“30 分钟未操作/继续学习/仍然在线”弹窗
  function handleDialogs() {
    var docs = collectDocs(window);
    docs.forEach(function (doc) {
      var nodes;
      try {
        nodes = doc.querySelectorAll('button,a,[role="button"],div,span');
      } catch (e) {
        return;
      }
      Array.prototype.forEach.call(nodes, function (el) {
        if (!visible(el)) return;
        var t = textOf(el).trim();
        if (!/^(继续学习|继续|仍然在线|保持登录|知道了|确定|好的|Continue|Stay logged in)$/i.test(t)) return;
        var box = el.closest('[class*="dialog"],[class*="modal"],[role="dialog"],.layui-layer,.el-dialog,.ant-modal');
        var context = box ? textOf(box) : textOf(el.parentElement || el);
        if (isReset(context) || isReset(t)) {
          if (box && !paused) {
            resetGuard = true;
            paused = true;
            pausedLeft = Math.max(0, nextAt - Date.now());
            if (timerId) clearTimeout(timerId);
            timerId = null;
            if (retryTimerId) clearTimeout(retryTimerId);
            retryTimerId = null;
            retryAt = 0;
            lastStatus = '检测到 RESET 弹窗，已暂停，避免重置回答';
            updatePanel();
            log(lastStatus);
          }
          return;
        }
        if (!/未操作|超时|登录|离开|30\s*分钟|inactive|timeout|still there|session/i.test(context)) return;
        try { el.click(); } catch (e2) { /* 忽略 */ }
        lastStatus = '已处理“继续学习”弹窗';
        updatePanel();
        log(lastStatus);
      });
    });
  }

  function isCoursePage() {
    try {
      var u = String(location.href || '');
      if (/StudyCourse\.aspx|centercourseware|\/courseware\//i.test(u)) return true;
      // 兼容 URL 不匹配但页面/iframe 里确实有 NextSCO 按钮的情况
      if (document.querySelector('a[href*="NextSCO"],.c_s_3_2')) return true;
    } catch (e) { /* 忽略 */ }
    return false;
  }

  function init() {
    if (!isCoursePage()) return;
    buildPanel();
    setInterval(tick, 1000);
    setInterval(heartbeat, 2 * 60 * 1000);
    setInterval(handleDialogs, 3000);
    setInterval(autoPlayVideos, 5000);
    heartbeat();
    autoPlayVideos();
    requestWakeLock();
    try {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') requestWakeLock();
      });
    } catch (e) { /* 忽略 */ }
    lastHref = location.href;
    scheduleActivity();
    schedule(MINUTES * 60 * 1000);
    tick();
    try {
      if (window.chrome && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener(function (msg) {
          if (msg && msg.type === 'WL_TICK') tick();
        });
      }
    } catch (e) { /* 非扩展环境忽略 */ }
    if (isTop) log('已启动：每 ' + MINUTES + ' 分钟自动点 下节/Next；全 frame 防休眠。');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
