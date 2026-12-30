/* dsh-mobile 注入脚本：处理 SPA 重渲染、侧栏抽屉与输入座适配。
   幂等：重复执行不会叠加副作用。 */
(function () {
  'use strict';
  if (window.__dshMobileInjected) return;
  window.__dshMobileInjected = true;

  // 老 WebView（Chrome < 116，Android 12 及以下的系统 WebView 常见）
  // 没有 AbortSignal.any/timeout（issue #2/#4）。补最小实现。
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any !== 'function') {
    AbortSignal.any = function (signals) {
      var ctrl = new AbortController();
      for (var i = 0; i < signals.length; i++) {
        var s = signals[i];
        if (!s) continue;
        if (s.aborted) { ctrl.abort(s.reason); return ctrl.signal; }
        s.addEventListener('abort', (function (sig) {
          return function () { ctrl.abort(sig.reason); };
        })(s), { once: true });
      }
      return ctrl.signal;
    };
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
    AbortSignal.timeout = function (ms) {
      var ctrl = new AbortController();
      setTimeout(function () {
        try { ctrl.abort(new DOMException('The operation timed out.', 'TimeoutError')); }
        catch (e) { ctrl.abort(); }
      }, ms);
      return ctrl.signal;
    };
  }

  // 与上游 SIDEBAR_DRAWER_BREAKPOINT（columns.ts: <768 进入 drawer）及
  // mobile.css 的 @media (max-width: 768px) 对齐的唯一断点。
  var MOBILE_MAX_WIDTH = 768;
  function isMobileLayout() {
    return window.innerWidth <= MOBILE_MAX_WIDTH;
  }

  function ensureViewport() {
    var v = document.querySelector('meta[name=viewport]');
    var want = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';
    if (v && v.getAttribute('content') !== want) {
      v.setAttribute('content', want);
    }
  }

  // 右栏三态门控：有实质内容 → 全屏覆盖层；占位/空内容或上游已收起 → 隐藏。
  function updateDetailsCol() {
    var mobile = isMobileLayout();
    var cols = document.querySelectorAll('div[data-rightbar-col], div[class*="_rightbarCol"]');
    for (var i = 0; i < cols.length; i++) {
      var dc = cols[i];
      var text = (dc.innerText || '').trim();
      var placeholder = /click a tool row/i.test(text) || text.length < 30;
      var has = !placeholder && (text.length > 150 ||
        !!dc.querySelector('pre, code, table, img, video, canvas, textarea'));
      var upstreamCollapsed = !!dc.closest('[data-rightbar-collapsed]');
      dc.classList.toggle('dsh-mobile-open', mobile && has && !upstreamCollapsed);
      dc.classList.toggle('dsh-mobile-empty', mobile && (!has || upstreamCollapsed));
    }
  }

  // ---------- 侧栏抽屉（0.4.0 原生 data-sidebar-drawer 机制） ----------
  // 上游根节点 .frame 在视口 <768 时自带 data-sidebar-drawer，展开/收起由根节点
  // data-sidebar-collapsed（收起才存在）驱动，滑入滑出动画、inert、遮罩均由上游负责。
  // 这里只清理历史版本残留，并通过幂等 syncDrawer(wantOpen) 在目标状态不一致时
  // 点一次上游开关；绝不自建遮罩、绝不定时盲翻。
  var LEGACY_BODY_CLASSES = ['dsh-mobile-drawer', 'dsh-mobile-drawer-closing', 'dsh-mobile-drawer-preopen'];
  function cleanupLegacyDrawer() {
    if (document.body) {
      for (var i = 0; i < LEGACY_BODY_CLASSES.length; i++) {
        if (document.body.classList.contains(LEGACY_BODY_CLASSES[i])) {
          document.body.classList.remove(LEGACY_BODY_CLASSES[i]);
        }
      }
    }
    var staleMask = document.getElementById('dsh-mobile-drawer-mask');
    if (staleMask && staleMask.parentNode) staleMask.parentNode.removeChild(staleMask);
  }

  function findSidebarCol() {
    return document.querySelector('div[class*="_sidebarCol"]');
  }
  function findFrame() {
    var f = document.querySelector('div[data-sidebar-drawer]');
    if (f) return f;
    var col = findSidebarCol();
    if (col && col.parentElement) return col.parentElement;
    var rb = document.querySelector('div[data-rightbar-col]');
    return rb && rb.parentElement ? rb.parentElement : null;
  }
  function sidebarIsOpen() {
    var frame = findFrame();
    return !!frame && !frame.hasAttribute('data-sidebar-collapsed');
  }

  function usableButton(btn) {
    return !!(btn && !btn.disabled && !btn.closest('[inert]'));
  }
  function pickSidebarButton(col) {
    if (!col) return null;
    return col.querySelector('button[data-sidebar-toggle]')
      || col.querySelector('button[class*="_toggle"]')
      || col.querySelector('button[aria-label*="sidebar" i]')
      || col.querySelector('button[class*="_iconButton"]');
  }
  function findOpenToggle() {
    var leading = document.querySelector('[data-shell-leading]');
    if (leading && !leading.hasAttribute('inert')) {
      var b = leading.querySelector('button[data-sidebar-opener]') || leading.querySelector('button');
      if (usableButton(b)) return b;
    }
    var t = pickSidebarButton(findSidebarCol());
    return usableButton(t) ? t : null;
  }
  function findCloseToggle() {
    var t = pickSidebarButton(findSidebarCol());
    if (usableButton(t)) return t;
    return findOpenToggle();
  }

  var lastToggleAt = 0;
  var lastToggleDir = null;
  var lastManualOpenAt = 0;
  function syncDrawer(wantOpen) {
    cleanupLegacyDrawer();
    var frame = findFrame();
    if (!frame) return false;
    if (wantOpen && !isMobileLayout()) return false;
    var isOpen = !frame.hasAttribute('data-sidebar-collapsed');
    if (isOpen === wantOpen) return true;
    var now = Date.now();
    // 同方向 350ms 内不重复点；反方向也留 120ms 给 React 属性提交时间。
    if (lastToggleDir === wantOpen && now - lastToggleAt < 350) return false;
    if (now - lastToggleAt < 120) return false;
    var btn = wantOpen ? findOpenToggle() : findCloseToggle();
    if (!btn) return false;
    lastToggleAt = now;
    lastToggleDir = wantOpen;
    btn.click();
    return true;
  }

  // #dsh-mobile-railbtn 兜底悬浮按钮：仅在窄屏、抽屉收起、且上游 [data-shell-leading]
  // 没有可见开关按钮时显示；有原生开关时直接复用原生按钮，绝不与 leadingSeat 重叠。
  var railBtn = null;
  function findVisibleLeadingButton() {
    var leading = document.querySelector('[data-shell-leading]');
    if (!leading || leading.hasAttribute('inert')) return null;
    var btns = leading.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.disabled) continue;
      var r = b.getBoundingClientRect();
      var cs = window.getComputedStyle(b);
      if (r.width >= 16 && r.height >= 16 && cs.display !== 'none' && cs.visibility !== 'hidden') return b;
    }
    return null;
  }
  function ensureRailBtn() {
    if (railBtn && railBtn.isConnected) return railBtn;
    railBtn = document.getElementById('dsh-mobile-railbtn');
    if (!railBtn) {
      railBtn = document.createElement('button');
      railBtn.id = 'dsh-mobile-railbtn';
      railBtn.type = 'button';
      railBtn.setAttribute('aria-label', 'Open sidebar');
      railBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>';
      railBtn.addEventListener('click', function () {
        startupAutoClose = false;
        lastManualOpenAt = Date.now();
        syncDrawer(true);
      });
      document.body.appendChild(railBtn);
    }
    return railBtn;
  }
  function updateRailBtn() {
    var frame = findFrame();
    var show = isMobileLayout() && !!frame && !sidebarIsOpen() && !findVisibleLeadingButton();
    if (!show && !railBtn && !document.getElementById('dsh-mobile-railbtn')) return;
    var btn = ensureRailBtn();
    btn.classList.toggle('dsh-mobile-railbtn-visible', show);
    btn.setAttribute('aria-hidden', show ? 'false' : 'true');
  }

  function syncDrawerChrome() {
    cleanupLegacyDrawer();
    updateRailBtn();
  }

  // 冷启动持久化恢复的展开态：仅在 300~1500ms 内最多温和收起 2 次；
  // 用户一旦主动操作过开关/遮罩即取消自动收起。
  var startupAutoClose = true;
  var startupTries = 0;
  function gentleStartupClose() {
    if (!startupAutoClose || startupTries >= 2 || !isMobileLayout()) return;
    var frame = findFrame();
    if (!frame || !frame.hasAttribute('data-sidebar-drawer')) return;
    if (sidebarIsOpen()) {
      startupTries++;
      syncDrawer(false);
    }
  }

  // token/耗时统计条打标（类名是构建哈希，按文本识别最内层元素）
  function tagStatsBar() {
    var els = document.querySelectorAll('div, span');
    var cand = [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.classList.contains('dsh-mobile-stats')) continue;
      var t = el.textContent || '';
      if (t.length < 8 || t.length > 200) continue;
      if (el.querySelector('textarea, input, button, [class*="_card"]')) continue;
      var composerStats = /turns|steps/.test(t) && /tok\/s|TTFT|LLM/.test(t);
      var msgStats = t.length < 80 && /Ran for|TTFT/.test(t) && /tok\/s/.test(t);
      if (composerStats || msgStats) cand.push(el);
    }
    for (var c = 0; c < cand.length; c++) {
      var innermost = true;
      for (var d = 0; d < cand.length; d++) {
        if (d !== c && cand[c].contains(cand[d])) { innermost = false; break; }
      }
      if (innermost) cand[c].classList.add('dsh-mobile-stats');
    }
    var bars = document.querySelectorAll('.dsh-mobile-stats');
    for (var b = 0; b < bars.length; b++) {
      var kids = bars[b].querySelectorAll('*');
      for (var k = 0; k < kids.length; k++) {
        if ((kids[k].textContent || '').trim() === '|') {
          kids[k].classList.add('dsh-mobile-stats-sep');
        }
      }
    }
  }

  // 弹层水平钳位：菜单/列表/tooltip 超界时拉回屏内。
  function clampPopovers() {
    if (!isMobileLayout()) return;
    var vw = window.innerWidth;
    var els = document.querySelectorAll('div[class*="_menu"], [role="menu"], [role="listbox"], [role="tooltip"]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var cs = window.getComputedStyle(el);
      if (cs.position !== 'absolute' && cs.position !== 'fixed') continue;
      var r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;
      var op = el.offsetParent ? el.offsetParent.getBoundingClientRect() : { left: 0, right: vw };
      if (r.left < 6) {
        el.style.right = 'auto';
        el.style.left = Math.round(6 - op.left) + 'px';
      } else if (r.right > vw - 6) {
        el.style.left = 'auto';
        el.style.right = Math.round(op.right - (vw - 6)) + 'px';
      }
    }
  }

  // Tooltip 2.5 秒自动隐藏（只改内联 display，不删 React 节点）。
  var TIP_AUTOHIDE_MS = 2500;
  function armTooltipAutohide() {
    var tips = document.querySelectorAll('[role="tooltip"]:not([data-dsh-tip-armed])');
    for (var i = 0; i < tips.length; i++) {
      var tip = tips[i];
      tip.setAttribute('data-dsh-tip-armed', '1');
      (function (el) {
        setTimeout(function () {
          el.style.setProperty('display', 'none', 'important');
        }, TIP_AUTOHIDE_MS);
      })(tip);
    }
  }

  // ---------- 输入座（0.4.0 sticky / hero / settling） ----------
  // 0.4.0 active 阶段上游 .composerSeat 本身在滚动流末尾 sticky 贴底
  // （margin-top:auto + bottom:0），不遮挡正文，因此非 fixed 时保持上游原生布局、
  // 只保证贴底读者在座高恢复/长高后仍停在新底部。
  // 只有当外部 CSS/旧版本把座钉成 position:fixed（脱离文档流）时，才对该座所在的
  // 唯一滚动容器通过 <head> 里的 #dsh-mobile-composer-clearance 精确加 margin-bottom
  // （[data-dsh-mobile-compensated] 仅挂在当前 scroller 上），不碰 React 内联 margin。
  var pinnedStats = null;
  var composerClearanceStyle = null;
  var scMetaMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  var resizeObserved = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
  var composerResizeObserver = null;

  function composerSeatEl() {
    return document.querySelector('[data-composer-seat]')
      || document.querySelector('div[class*="_composerSeat"]');
  }
  function scrollBodyEl(seat) {
    if (!seat) return null;
    return seat.closest('[data-conversation-scroll]') || seat.parentElement || null;
  }
  function isHeroComposer(comp) {
    if (!comp) return false;
    return !!comp.closest('[data-content-phase="hero"], [data-phase="hero"]')
      || !!comp.querySelector('[class*="composerHero"]')
      || !!comp.closest('[class*="_composerHero"]');
  }

  function clearPinnedStats() {
    var bars = document.querySelectorAll('.dsh-mobile-composer-stats');
    for (var i = 0; i < bars.length; i++) bars[i].classList.remove('dsh-mobile-composer-stats');
    pinnedStats = null;
  }

  function clearSeatBottom(comp) {
    if (comp.style.getPropertyValue("bottom")) comp.style.removeProperty("bottom");
  }

  function pinComposerStats(comp) {
    var sc = scrollBodyEl(comp);
    var scope = sc || comp.parentElement || document;
    var bar = null;
    var bars = scope.querySelectorAll('.dsh-mobile-stats');
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i];
      if (comp.contains(b)) continue;
      if (b.closest('[data-chat-flow-kind], [data-chat-group-key], [data-chat-flow-key], div[class*="_flowItem"], [class*="flowItem"], [role="menu"], [role="dialog"], [role="tooltip"]')) continue;
      while (b.parentElement && b.parentElement.classList &&
        b.parentElement.classList.contains('dsh-mobile-stats') &&
        !comp.contains(b.parentElement)) {
        b = b.parentElement;
      }
      bar = b;
      break;
    }
    if (pinnedStats && pinnedStats !== bar) pinnedStats.classList.remove('dsh-mobile-composer-stats');
    if (!bar) {
      pinnedStats = null;
      clearSeatBottom(comp);
      return 0;
    }
    pinnedStats = bar;
    bar.classList.add('dsh-mobile-composer-stats');
    var h = Math.round(bar.getBoundingClientRect().height);
    if (comp.style.getPropertyValue('bottom') !== h + 'px' || comp.style.getPropertyPriority('bottom') !== 'important') {
      comp.style.setProperty('bottom', h + 'px', 'important');
    }
    return h;
  }

  function setComposerClearance(px, sc) {
    var tagged = document.querySelectorAll('[data-dsh-mobile-compensated]');
    for (var i = 0; i < tagged.length; i++) {
      if (tagged[i] !== sc || px <= 0) tagged[i].removeAttribute('data-dsh-mobile-compensated');
    }
    var rule = '';
    if (px > 0 && sc) {
      if (!sc.hasAttribute('data-dsh-mobile-compensated')) sc.setAttribute('data-dsh-mobile-compensated', '');
      rule = '[data-dsh-mobile-compensated] { margin-bottom: ' + px + 'px !important; scroll-padding-bottom: 16px !important; }';
    }
    if (!composerClearanceStyle || !composerClearanceStyle.isConnected) {
      composerClearanceStyle = document.getElementById('dsh-mobile-composer-clearance');
      if (!composerClearanceStyle) {
        composerClearanceStyle = document.createElement('style');
        composerClearanceStyle.id = 'dsh-mobile-composer-clearance';
        (document.head || document.documentElement).appendChild(composerClearanceStyle);
      }
    }
    if (composerClearanceStyle.textContent !== rule) composerClearanceStyle.textContent = rule;
    if (px > 0 && sc) {
      return Math.abs((parseFloat(window.getComputedStyle(sc).marginBottom) || 0) - px) < 2;
    }
    return true;
  }

  var listenerBoundScrollers = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
  function metaForScroller(sc) {
    var m = scMetaMap ? scMetaMap.get(sc) : null;
    if (!m) {
      m = { atBottom: (sc.scrollHeight - sc.clientHeight - sc.scrollTop <= 4), seatHeight: -1, phase: null, holdBottomUntil: 0, pinRaf: 0 };
      if (scMetaMap) scMetaMap.set(sc, m);
    }
    if (!listenerBoundScrollers || !listenerBoundScrollers.has(sc)) {
      if (listenerBoundScrollers) listenerBoundScrollers.add(sc);
      // 用户主动滚动立即解除贴底保持；布局调整（margin/座高变化的两段布局）产生的
      // 中间态 scroll 事件在保持窗内不得把 atBottom 误刷成 false。
      var onUserScroll = function () {
        m.holdBottomUntil = 0;
        m.atBottom = (sc.scrollHeight - sc.clientHeight - sc.scrollTop <= 4);
      };
      sc.addEventListener('wheel', onUserScroll, { passive: true });
      sc.addEventListener('touchmove', onUserScroll, { passive: true });
      sc.addEventListener('scroll', function () {
        var atFloor = (sc.scrollHeight - sc.clientHeight - sc.scrollTop <= 4);
        if (atFloor) m.atBottom = true;
        else if (Date.now() > m.holdBottomUntil) m.atBottom = false;
      }, { passive: true });
    }
    return m;
  }

  function pinScrollerToBottom(sc, m) {
    m.atBottom = true;
    m.holdBottomUntil = Date.now() + 350;
    var apply = function () {
      var floor = Math.max(0, sc.scrollHeight - sc.clientHeight);
      if (floor - sc.scrollTop > 1) sc.scrollTop = floor;
    };
    apply();
    if (m.pinRaf) cancelAnimationFrame(m.pinRaf);
    m.pinRaf = requestAnimationFrame(function () {
      m.pinRaf = 0;
      apply();
    });
  }

  function bindComposerResize(comp, sc) {
    if (typeof ResizeObserver === 'undefined') return;
    if (!composerResizeObserver) {
      composerResizeObserver = new ResizeObserver(function () {
        scheduleFit();
      });
    }
    if (!resizeObserved.has(comp)) { resizeObserved.add(comp); composerResizeObserver.observe(comp); }
    if (!resizeObserved.has(sc)) { resizeObserved.add(sc); composerResizeObserver.observe(sc); }
  }

  var fitScheduled = false;
  function scheduleFit() {
    if (fitScheduled) return;
    fitScheduled = true;
    setTimeout(function () {
      fitScheduled = false;
      fitComposerOverlap();
    }, 40);
  }

  function fitComposerOverlap() {
    var comp = composerSeatEl();
    var sc = comp && scrollBodyEl(comp);
    if (!comp || !sc) {
      setComposerClearance(0, sc || null);
      if (comp) clearSeatBottom(comp);
      clearPinnedStats();
      return;
    }
    bindComposerResize(comp, sc);
    var m = metaForScroller(sc);
    var floor0 = Math.max(0, sc.scrollHeight - sc.clientHeight);
    if (floor0 - sc.scrollTop <= 2) m.atBottom = true;

    var pos = window.getComputedStyle(comp).position;
    var phaseEl = comp.closest('[data-content-phase]');
    var phase = phaseEl ? phaseEl.getAttribute('data-content-phase') : null;
    var hero = isHeroComposer(comp);
    var seatH = Math.round(comp.getBoundingClientRect().height);
    var fixed = pos === 'fixed';

    // 横屏/桌面、hero、非 fixed（上游原生 sticky/流内座）一律零补偿并清残留。
    if (!isMobileLayout() || hero || !fixed) {
      setComposerClearance(0, sc);
      clearSeatBottom(comp);
      clearPinnedStats();
      if (isMobileLayout() && !hero && phase !== 'settling' && m.atBottom &&
          (m.seatHeight !== seatH || m.phase !== phase || floor0 - sc.scrollTop > 2)) {
        pinScrollerToBottom(sc, m);
      }
      m.seatHeight = seatH;
      m.phase = phase;
      return;
    }

    // 仅移动端 active 且 fixed 时才钉座外汇总统计条并上移座 bottom。
    var active = !phase || phase === 'active';
    var statsH = active ? (pinComposerStats(comp) || 0) : 0;
    if (!active) {
      clearPinnedStats();
      clearSeatBottom(comp);
    }
    var vis = window.getComputedStyle(comp).visibility;
    var want = (phase === 'settling' || vis === 'hidden' || seatH < 2)
      ? 0
      : Math.round(seatH + statsH + 12);
    var changedRule = setComposerClearance(want, sc);
    if (m.atBottom) {
      var floor = Math.max(0, sc.scrollHeight - sc.clientHeight);
      if (changedRule || seatH !== m.seatHeight || floor - sc.scrollTop > 1) pinScrollerToBottom(sc, m);
    }
    m.seatHeight = seatH;
    m.phase = phase;
  }

  // 「打开配置文件」拦截（0.4.0-rc.2 ui-settings-general locale openDocument 仍为
  // "打开配置文件" / "Open configuration file"）。容器里没有桌面编辑器，改走原生桥。
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var btn = t.closest('button, [role="button"]');
    if (!btn) return;
    var txt = (btn.textContent || '').trim();
    if (!/打开配置文件|Open configuration file/i.test(txt)) return;
    if (!window.DshNative || !window.DshNative.openConfig) return;
    ev.preventDefault();
    ev.stopPropagation();
    window.DshNative.openConfig();
  }, true);

  // 插件页「添加插件」：经原生桥在容器里跑 plugin add CLI。
  function ensurePluginAdder() {
    if (!window.DshNative || !window.DshNative.installPlugin) return;
    var dlg = document.querySelector('div[role="dialog"]:not([data-shortcut-modal="sidebar"]), div[class*="_dialog"]');
    if (!dlg) return;
    var heads = dlg.querySelectorAll('h1, h2, h3, div, span');
    var sec = null;
    for (var i = 0; i < heads.length; i++) {
      var t = (heads[i].textContent || '').trim();
      if (t !== '插件' && t !== 'Plugins') continue;
      var childAlso = false;
      var inner = heads[i].querySelectorAll('div, span');
      for (var j = 0; j < inner.length; j++) {
        var it = (inner[j].textContent || '').trim();
        if (it === '插件' || it === 'Plugins') { childAlso = true; break; }
      }
      if (childAlso) continue;
      sec = heads[i].parentElement;
      break;
    }
    if (!sec || document.getElementById('dsh-mobile-plugin-adder')) return;

    var row = document.createElement('div');
    row.id = 'dsh-mobile-plugin-adder';
    var input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'npm 包名，如 dsh-plugin-xxx';
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '添加插件';
    var statusEl = document.createElement('div');
    statusEl.className = 'dsh-mobile-plugin-adder-status';
    btn.addEventListener('click', function () {
      var name = input.value.trim();
      if (!name) {
        statusEl.textContent = '请输入插件包名';
        return;
      }
      btn.disabled = true;
      input.disabled = true;
      statusEl.textContent = '安装中…（首次安装需联网下载 pnpm，可能要几分钟）';
      window.__dshOnPluginInstallResult = function (res) {
        btn.disabled = false;
        input.disabled = false;
        if (res && res.ok) {
          statusEl.textContent = '已安装：' + name + '。到 App 设置页点「重启服务」后生效。';
          input.value = '';
        } else {
          statusEl.textContent = '安装失败：\n' + ((res && res.output) || '未知错误').slice(-800);
        }
      };
      try {
        window.DshNative.installPlugin(name);
      } catch (e) {
        btn.disabled = false;
        input.disabled = false;
        statusEl.textContent = '调用原生桥失败：' + e;
      }
    });
    row.appendChild(input);
    row.appendChild(btn);
    row.appendChild(statusEl);
    sec.appendChild(row);
  }

  function runAll() {
    ensureViewport();
    updateDetailsCol();
    syncDrawerChrome();
    tagStatsBar();
    clampPopovers();
    fitComposerOverlap();
    ensurePluginAdder();
    armTooltipAutohide();
  }

  var scheduled = false;
  var observer = new MutationObserver(function () {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function () {
      scheduled = false;
      runAll();
    }, 60);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'data-content-phase', 'data-phase', 'data-sidebar-collapsed', 'data-sidebar-drawer', 'data-rightbar-collapsed'],
  });

  // 首次同步清理老版本遗留的抽屉类与自绘遮罩（热升级立刻恢复可点击）。
  runAll();

  // 冷启动温和收起尝试（300~1500ms 内最多 2 次）。
  setTimeout(gentleStartupClose, 420);
  setTimeout(gentleStartupClose, 1150);

  window.addEventListener('resize', function () {
    syncDrawerChrome();
    fitComposerOverlap();
  });

  // 会话行点击：选中会话后收起抽屉一次（+800ms 后一次幂等复查）。
  // 排除行内 ⋯ 按钮、行内动作 slot、菜单与菜单项（issue #1 防误触保护）；
  // 注意 0.4.0 抽屉侧栏根节点自带 role="dialog"（data-shortcut-modal="sidebar"），
  // 不能按 [role="dialog"] 一刀切排除，否则抽屉里所有行都点不中收起逻辑。
  var ROW_SELECTOR = '[data-row-key^="session:"], [data-slot^="sidebar.session"], div[class*="_sessionRow"]';
  var ROW_EXCLUDE = '[role="menu"], [role="menuitem"], [data-slot$=".action"], [data-slot$=".actions"], [class*="_rowActions"], [class*="_rowQuickActions"], [class*="_menu"]';
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    if (t.closest('#dsh-mobile-railbtn, [data-shell-leading] button, [data-sidebar-toggle], [data-sidebar-mask]')) {
      startupAutoClose = false;
    }
    if (t.closest('#dsh-mobile-railbtn, [data-shell-leading] button')) {
      lastManualOpenAt = Date.now();
    }
    if (!isMobileLayout() || t.closest(ROW_EXCLUDE)) return;
    var row = t.closest(ROW_SELECTOR);
    if (!row) return;
    if (!row.closest('div[class*="_sidebarCol"], [data-shortcut-modal="sidebar"], [role="tree"]') &&
        row.getAttribute('data-slot') === null) return;
    if (syncDrawer(false)) {
      var clickedAt = Date.now();
      setTimeout(function () {
        if (lastManualOpenAt > clickedAt) return;
        syncDrawer(false);
      }, 800);
    }
  }, true);

  // 手势：左缘右滑呼出抽屉；抽屉内/原生遮罩上左滑收起。
  var drawerTouch = null;
  document.addEventListener('touchstart', function (ev) {
    drawerTouch = null;
    if (!isMobileLayout()) return;
    var t = ev.touches[0];
    if (!t) return;
    var el = ev.target;
    if (sidebarIsOpen()) {
      if (el && el.closest && el.closest('div[class*="_sidebarCol"], [data-sidebar-mask]')) {
        drawerTouch = { x: t.clientX, y: t.clientY, close: true };
      }
    } else if (t.clientX <= 24) {
      drawerTouch = { x: t.clientX, y: t.clientY, close: false };
    }
  }, { passive: true });
  document.addEventListener('touchend', function (ev) {
    if (!drawerTouch) return;
    var t = ev.changedTouches[0];
    var dx = t.clientX - drawerTouch.x;
    var dy = t.clientY - drawerTouch.y;
    var close = drawerTouch.close;
    drawerTouch = null;
    if (Math.abs(dy) > 50) return;
    if (!close && dx > 64) {
      startupAutoClose = false;
      lastManualOpenAt = Date.now();
      syncDrawer(true);
    }
    if (close && dx < -64) syncDrawer(false);
  }, { passive: true });

  // 慢自检：只清理遗留类/更新悬浮按钮可见性/重测输入座，绝不点击开关。
  setInterval(function () {
    syncDrawerChrome();
    fitComposerOverlap();
  }, 1000);

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      var el = document.activeElement;
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) {
        setTimeout(function () {
          try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
        }, 120);
      }
    });
  }
})();
