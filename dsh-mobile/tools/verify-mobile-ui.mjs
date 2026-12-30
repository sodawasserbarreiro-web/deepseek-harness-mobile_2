#!/usr/bin/env node
/**
 * Behavioural gate for the mobile UI layer (mobile.css + inject.js).
 *
 * Offline-runnable against the real 0.4.0-rc.2 DOM contract: the fixture builds
 * AppFrame's `[data-sidebar-drawer]` / `[data-sidebar-collapsed]` root, native
 * `[data-sidebar-mask]`, `.sidebarCol`, `CenterColumn` (`[data-shell-leading]`,
 * `.centerCol`), `div[data-rightbar-col]`, and ConversationMainPanel +
 * ConversationContent's `[data-conversation-content][data-content-phase]` →
 * `[data-conversation-scroll]` → `.viewArea` + trailing `[data-composer-seat]`.
 * Upstream AppFrame.module.css and ConversationRoot.module.css are loaded as real
 * `<style>` elements (with `:global(...)` unwrapped to `:is(...)` and theme CSS
 * variables defaulted), alongside the real mobile.css and inject.js.
 *
 * Scenarios cover issue #14/#16 (fixed compensation + native sticky layout),
 * issue #15/#18 (drawer close semantics without toggle thrashing), and issue #23
 * (`data-sidebar-collapsed` driven drawer, cold-start persisted open gentle close,
 * legacy body classes / `#dsh-mobile-drawer-mask` cleanup, hit-testing through to
 * chat content with no visible mask intercepting clicks).
 *
 * Usage:
 *   node dsh-mobile/tools/verify-mobile-ui.mjs [--headed] [--shots <dir>]
 * Env:
 *   DSH_PLAYWRIGHT_PATH    path to playwright or playwright-core module dir
 *   DSH_VERIFY_BROWSER     Chrome executable path (or channel name)
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const assetDir = join(repoRoot, 'dsh-mobile', 'app', 'src', 'main', 'assets')
const snapshotDir = join(repoRoot, 'dsh-mobile', 'tools', 'selector-snapshot')

function loadPlaywright() {
  if (process.env.DSH_PLAYWRIGHT_PATH) return require(resolve(process.env.DSH_PLAYWRIGHT_PATH))
  const webDir = join(repoRoot, 'apps', 'web')
  for (const name of ['playwright', 'playwright-core']) {
    try {
      return require(require.resolve(name, { paths: [webDir, repoRoot] }))
    } catch {}
  }
  return require('playwright')
}
const { chromium } = loadPlaywright()

const headed = process.argv.includes('--headed')
const shotsIndex = process.argv.indexOf('--shots')
const shotsDir = shotsIndex === -1 ? undefined : resolve(process.argv[shotsIndex + 1])

const failures = []
let checksRun = 0
const check = (ok, message) => {
  checksRun += 1
  console.log(`  ${ok ? '✓' : '✗'} ${message}`)
  if (!ok) failures.push(message)
}

const VIEWPORT = { width: 393, height: 851 }
const DEVICE_SCALE = 2

/** Unwrap CSS-module `:global(...)` (with nested parens) into `:is(...)` for native <style>. */
function unwrapGlobal(css) {
  let out = ''
  let i = 0
  const token = ':global('
  while (i < css.length) {
    const idx = css.indexOf(token, i)
    if (idx === -1) {
      out += css.slice(i)
      break
    }
    out += css.slice(i, idx)
    let depth = 1
    let j = idx + token.length
    const start = j
    while (j < css.length && depth > 0) {
      if (css[j] === '(') depth += 1
      else if (css[j] === ')') depth -= 1
      j += 1
    }
    if (depth !== 0) {
      out += css.slice(idx)
      break
    }
    out += `:is(${css.slice(start, j - 1)})`
    i = j
  }
  return out
}

function defaultThemeVars(cssText) {
  const names = new Set()
  for (const m of cssText.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) names.add(m[1])
  const lines = []
  for (const name of names) {
    let value = null
    if (/duration/.test(name)) value = '200ms'
    else if (/ease/.test(name)) value = 'ease-in-out'
    else if (/mask/.test(name)) value = 'rgba(0, 0, 0, 0.45)'
    else if (/blur/.test(name)) value = 'none'
    else if (/bg-base|sidebar-fill|panel|surface/.test(name)) value = '#ffffff'
    else if (/bg|fill/.test(name)) value = '#f5f6f8'
    else if (/border|line/.test(name)) value = '#e2e8f0'
    else if (/label|text|ink/.test(name)) value = '#1f2329'
    else if (/radius/.test(name)) value = '6px'
    else if (/hover|active/.test(name)) value = '#e5e7eb'
    else if (/primary/.test(name)) value = '#2563eb'
    else if (/scrollbar/.test(name)) value = '#cbd5e1'
    if (value !== null) lines.push(`${name}: ${value};`)
  }
  return `:root { ${lines.join(' ')} }`
}

function pageHtml({ upstreamCss, themeVars, mobileCss, initialPhase = 'active' }) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${themeVars}
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #fff; font: 14px/1.5 system-ui, sans-serif; }
  #root { height: 100%; }
  .logoRow { display: flex; align-items: center; justify-content: flex-end; padding: 8px 12px; }
  .sessionRow, .projectRow { display: flex; align-items: center; justify-content: space-between; min-height: 44px; padding: 10px 14px; }
  .rowActions { display: inline-flex; }
  [data-msg] { margin: 8px 14px; padding: 12px 14px; border-radius: 10px; background: #f1f5f9; overflow-wrap: break-word; }
  .composerBox { margin: 8px 16px 10px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 14px; background: #fff; }
  .composerBox textarea { display: block; width: 100%; height: 44px; border: 0; outline: none; resize: none; font-size: 16px; background: transparent; }
</style>
<style id="upstream-layout-css">${upstreamCss}</style>
<style id="mobile-css">${mobileCss}</style>
</head>
<body>
  <div id="root">
    <div class="frame h_frame" id="frame" data-rightbar-collapsed="">
      <div class="sidebarCol h_sidebarCol" id="sidebar-col">
        <div class="root h_root" role="dialog" data-shortcut-modal="sidebar" aria-label="navigation">
          <div class="logoRow"><button type="button" class="iconButton h_iconButton" data-sidebar-toggle id="sidebar-toggle" aria-label="Toggle sidebar">⇤</button></div>
          <div data-slot="sidebar">
            <div class="sessionRow h_sessionRow" data-row-key="session:s1" role="treeitem" aria-selected="true">
              <span class="title">会话 Alpha</span>
              <span class="rowActions h_rowActions"><button type="button" id="row-more-1" aria-label="More actions">⋯</button></span>
            </div>
            <div class="sessionRow h_sessionRow" data-row-key="session:s2" role="treeitem" aria-selected="false"><span class="title">会话 Beta</span></div>
            <div class="sessionRow h_sessionRow" data-row-key="session:s3" role="treeitem" aria-selected="false"><span class="title">会话 Gamma</span></div>
            <div class="projectRow h_projectRow" data-row-key="workspace:w1" role="treeitem" aria-expanded="true"><span>工作区目录</span></div>
            <div data-slot="sidebar.session.action"><button type="button" id="new-session-slot-btn">新建会话</button></div>
          </div>
        </div>
      </div>
      <div class="centerCol h_centerCol" id="center-col">
        <div class="mainPanel h_mainPanel">
          <div class="root h_root" id="conv-root" data-phase="${initialPhase}">
            <header class="header h_header"><div class="titleRow h_titleRow"><span class="crumb" id="crumb">会话标题</span></div></header>
            <div class="body h_body" id="conv-body" data-conversation-content="" data-conversation-region="chat" data-content-phase="${initialPhase}">
              <div class="scrollBody h_scrollBody" id="scroller" data-conversation-scroll="">
                <div class="viewArea h_viewArea" id="messages"></div>
                <div class="composerSeat h_composerSeat" id="seat" data-composer-seat="" data-conversation-region="composer">
                  <div class="composerStack h_composerStack" id="composer-stack"><div class="composerBox"><textarea placeholder="发消息" aria-label="消息输入框"></textarea></div></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="rightbarCol h_rightbarCol" data-rightbar-col=""></div>
    </div>
  </div>
</body></html>`
}

/**
 * Reduced upstream AppFrame state machine. Only this script toggles
 * `data-sidebar-collapsed` (mimicking React `actions.toggleSidebar()`), mounts
 * `drawerMask` and `leadingSeat` only when drawer mode is active, and maintains
 * `inert` on sidebarCol / centerCol / leadingSeat exactly as AppFrame.tsx does.
 */
function mockUpstreamScript(persistedOpen) {
  return `
  window.__toggleClicks = [];
  window.__contentClicks = 0;
  window.__sidebarExpanded = ${persistedOpen ? 'true' : 'false'};
  (function () {
    var frame = document.getElementById('frame');
    var sidebarCol = document.getElementById('sidebar-col');
    var centerCol = document.getElementById('center-col');

    function syncDom() {
      var drawer = window.innerWidth < 768;
      var expanded = window.__sidebarExpanded;
      if (drawer) frame.setAttribute('data-sidebar-drawer', '');
      else frame.removeAttribute('data-sidebar-drawer');
      if (expanded) frame.removeAttribute('data-sidebar-collapsed');
      else frame.setAttribute('data-sidebar-collapsed', '');
      var sCol = drawer ? 0 : (expanded ? 280 : 56);
      frame.style.gridTemplateColumns = sCol + 'px minmax(0px, 1fr) minmax(0px, 0px)';
      if (drawer) sidebarCol.style.width = Math.min(280, window.innerWidth - 48) + 'px';
      else sidebarCol.style.removeProperty('width');

      var mask = document.getElementById('native-mask');
      if (drawer && !mask) {
        mask = document.createElement('div');
        mask.id = 'native-mask';
        mask.className = 'drawerMask';
        mask.setAttribute('data-sidebar-mask', '');
        mask.setAttribute('aria-hidden', 'true');
        frame.insertBefore(mask, sidebarCol);
      } else if (!drawer && mask) {
        mask.remove();
      }

      var leading = document.getElementById('leading-seat');
      if (drawer && !leading) {
        leading = document.createElement('div');
        leading.id = 'leading-seat';
        leading.className = 'leadingSeat h_leadingSeat';
        leading.setAttribute('data-shell-leading', '');
        leading.innerHTML = '<button type="button" data-sidebar-opener id="native-opener" aria-label="Open sidebar">☰</button>';
        frame.appendChild(leading);
      } else if (!drawer && leading) {
        leading.remove();
      }

      var drawerOpen = drawer && expanded;
      if (drawer && !expanded) sidebarCol.setAttribute('inert', '');
      else sidebarCol.removeAttribute('inert');
      if (drawerOpen) {
        centerCol.setAttribute('inert', '');
        if (leading) leading.setAttribute('inert', '');
      } else {
        centerCol.removeAttribute('inert');
        if (leading) leading.removeAttribute('inert');
      }
    }

    function toggleSidebar() {
      window.__toggleClicks.push({ t: performance.now(), wasOpen: window.__sidebarExpanded });
      window.__sidebarExpanded = !window.__sidebarExpanded;
      syncDom();
    }

    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest('#center-col')) window.__contentClicks += 1;
      if (t.closest('[data-sidebar-opener], [data-sidebar-toggle]')) {
        toggleSidebar();
        return;
      }
      if (t.closest('[data-sidebar-mask]')) {
        if (window.innerWidth < 768 && window.__sidebarExpanded) toggleSidebar();
      }
    });

    window.addEventListener('resize', syncDom);
    window.__toggleSidebar = toggleSidebar;
    window.__setPhase = function (phase) {
      document.getElementById('conv-root').setAttribute('data-phase', phase);
      document.getElementById('conv-body').setAttribute('data-content-phase', phase);
    };
    window.__fillMessages = function (n) {
      var view = document.getElementById('messages');
      var html = '';
      for (var i = 0; i < n; i++) {
        html += '<div class="msg" data-msg="' + (i + 1) + '">消息 ' + (i + 1) + '：' + new Array(14).join('内容填充。') + '</div>';
      }
      view.innerHTML = html;
      var sc = document.getElementById('scroller');
      sc.scrollTop = sc.scrollHeight;
    };
    window.__pinBottom = function () {
      var sc = document.getElementById('scroller') || document.querySelector('[data-conversation-scroll]');
      if (sc) sc.scrollTop = sc.scrollHeight;
    };
    syncDom();
  })();
  `
}

const FIXED_SEAT_EMULATION_CSS =
  '@media (max-width: 768px) { [data-composer-seat] { position: fixed !important; left: 0 !important; right: 0 !important; bottom: 0 !important; } }'

async function setFixedEmulation(page, enabled) {
  await page.evaluate((cfg) => {
    const { css, enabled } = cfg
    let st = document.getElementById('force-fixed-seat')
    if (enabled && !st) {
      st = document.createElement('style')
      st.id = 'force-fixed-seat'
      st.textContent = css
      document.head.appendChild(st)
    } else if (!enabled && st) {
      st.remove()
    }
  }, { css: FIXED_SEAT_EMULATION_CSS, enabled })
}

async function bootPage(browser, injectJs, cssBundle, opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport || VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE,
  })
  const page = await context.newPage()
  page.on('pageerror', err => errors.push(String(err)))
  await page.setContent(pageHtml({
    upstreamCss: cssBundle.upstreamCss,
    themeVars: cssBundle.themeVars,
    mobileCss: cssBundle.mobileCss,
    initialPhase: opts.initialPhase || 'active',
  }))
  await page.addScriptTag({ content: mockUpstreamScript(!!opts.persistedOpen) })
  if (opts.legacyDom) {
    await page.evaluate(() => {
      document.body.classList.add('dsh-mobile-drawer', 'dsh-mobile-drawer-closing', 'dsh-mobile-drawer-preopen')
      const m = document.createElement('div')
      m.id = 'dsh-mobile-drawer-mask'
      m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.5)'
      document.body.appendChild(m)
    })
  }
  if (opts.beforeInject) await page.evaluate(opts.beforeInject)
  await page.addScriptTag({ content: injectJs })
  return { context, page }
}

/** Bottom of last message vs top of seat, at natural resting position (no scroll forced). */
async function measureSeat(page) {
  return page.evaluate(() => {
    const sc = document.getElementById('scroller')
    const seat = document.querySelector('[data-composer-seat]')
    const rows = sc.querySelectorAll('[data-msg]')
    const last = rows[rows.length - 1]
    const cs = getComputedStyle(sc)
    const compCs = getComputedStyle(seat)
    const floor = Math.max(0, sc.scrollHeight - sc.clientHeight)
    return {
      clearance: Math.round(parseFloat(cs.marginBottom) || 0),
      position: compCs.position,
      visibility: compCs.visibility,
      seatHeight: Math.round(seat.getBoundingClientRect().height),
      inlineBottom: seat.style.getPropertyValue('bottom'),
      overlap: last ? Math.round(last.getBoundingClientRect().bottom - seat.getBoundingClientRect().top) : null,
      atBottom: floor - sc.scrollTop <= 4,
      scrollTop: Math.round(sc.scrollTop),
      floor: Math.round(floor),
      compensatedCount: document.querySelectorAll('[data-dsh-mobile-compensated]').length,
      compensatedIsScroller: sc.hasAttribute('data-dsh-mobile-compensated'),
      ruleText: (document.getElementById('dsh-mobile-composer-clearance') || {}).textContent || '',
      inlineScMargin: sc.style.marginBottom,
      pinnedStatsCount: document.querySelectorAll('.dsh-mobile-composer-stats').length,
    }
  })
}

async function assertHitTargetClean(page, label) {
  const hit = await page.evaluate(() => {
    const cx = Math.round(window.innerWidth / 2)
    const cy = Math.round(window.innerHeight / 2)
    const el = document.elementFromPoint(cx, cy)
    const bodyClasses = ['dsh-mobile-drawer', 'dsh-mobile-drawer-closing', 'dsh-mobile-drawer-preopen']
      .filter(c => document.body.classList.contains(c))
    const masks = [...document.querySelectorAll('#dsh-mobile-drawer-mask, [data-sidebar-mask]')].map((m) => {
      const cs = getComputedStyle(m)
      return { id: m.id || 'native', display: cs.display, opacity: Number(cs.opacity), pointerEvents: cs.pointerEvents }
    })
    const nativeMask = document.querySelector('[data-sidebar-mask]')
    return {
      inCenter: !!(el && el.closest('#center-col')),
      inSidebar: !!(el && el.closest('#sidebar-col')),
      isMask: !!(el && el.closest('[data-sidebar-mask], #dsh-mobile-drawer-mask')),
      tag: el ? el.tagName + '.' + String(el.className).slice(0, 40) : null,
      bodyClasses,
      nativeMaskOk: nativeMask
        ? getComputedStyle(nativeMask).pointerEvents === 'none' && Number(getComputedStyle(nativeMask).opacity) < 0.02
        : true,
      masks,
      legacyMaskExists: !!document.getElementById('dsh-mobile-drawer-mask'),
      collapsed: document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
    }
  })
  check(hit.inCenter && !hit.inSidebar && !hit.isMask,
    `${label}: viewport center hits chat content (${hit.tag}), not mask/sidebar`)
  check(hit.bodyClasses.length === 0, `${label}: body carries no legacy drawer classes`)
  check(hit.nativeMaskOk, `${label}: native mask is non-interactive (pointer-events:none, opacity≈0)`)
}

// ---------- Scenarios ----------

async function scenarioNativeStickyLayout(browser, injectJs, cssBundle) {
  console.log('\nscenario: native 0.4.0 sticky composer (no overlap, no margin compensation) + hero reset')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await page.evaluate(() => window.__fillMessages(14))
    await page.waitForTimeout(500)
    let m = await measureSeat(page)
    check(m.position === 'sticky', `upstream active seat stays sticky (${m.position})`)
    check(m.clearance === 0 && m.compensatedCount === 0, `sticky path writes zero scrollport margin (margin ${m.clearance}px)`)
    check(m.overlap !== null && m.overlap <= 2, `at bottom last message clears sticky seat (overlap ${m.overlap}px)`)

    const railHidden = await page.evaluate(() => {
      const b = document.getElementById('dsh-mobile-railbtn')
      return !b || getComputedStyle(b).display === 'none'
    })
    check(railHidden, 'railbtn hidden because native [data-shell-leading] opener is visible')

    // Hero phase: composer stack gets composerHero, body data-content-phase="hero".
    await page.evaluate(() => {
      window.__setPhase('hero')
      document.getElementById('composer-stack').classList.add('composerHero', 'h_composerHero')
    })
    await page.waitForTimeout(400)
    m = await measureSeat(page)
    check(m.clearance === 0 && m.position !== 'fixed' && m.inlineBottom === '',
      `hero phase keeps seat in native flow (position=${m.position}, clearance=${m.clearance}, bottom="${m.inlineBottom}")`)

    // Back to active for subsequent tests on this page.
    await page.evaluate(() => {
      document.getElementById('composer-stack').classList.remove('composerHero', 'h_composerHero')
      window.__setPhase('active')
      window.__pinBottom()
    })
    await page.waitForTimeout(400)
  } finally {
    await context.close()
  }
}

async function scenarioSettlingColdStartNative(browser, injectJs, cssBundle) {
  console.log('\nscenario: cold start settling (0-height hidden seat) -> active stays anchored & unoverlapped (native sticky)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle, { initialPhase: 'settling' })
  try {
    await page.evaluate(() => {
      const seat = document.querySelector('[data-composer-seat]')
      seat.style.height = '0px'
      seat.style.overflow = 'hidden'
      window.__fillMessages(14)
      window.__pinBottom()
    })
    await page.waitForTimeout(450)
    const during = await measureSeat(page)
    check(during.visibility === 'hidden' && during.seatHeight === 0,
      `upstream CSS hides settling seat (visibility=${during.visibility}, height=${during.seatHeight}px)`)

    // Replay finishes: phase attribute flips and seat regains height; transcript DOM does not mutate.
    await page.evaluate(() => {
      const seat = document.querySelector('[data-composer-seat]')
      seat.style.removeProperty('height')
      seat.style.removeProperty('overflow')
      window.__setPhase('active')
    })
    await page.waitForTimeout(600)
    const after = await measureSeat(page)
    check(after.clearance === 0 && after.position === 'sticky', 'native sticky recovered without fixed compensation')
    check(after.atBottom, `transcript remains at bottom after settle (scrollTop=${after.scrollTop}, floor=${after.floor})`)
    check(after.overlap !== null && after.overlap <= 2, `last message not covered after settle (overlap ${after.overlap}px)`)
  } finally {
    await context.close()
  }
}

async function scenarioNativeSeatGrowth(browser, injectJs, cssBundle) {
  console.log('\nscenario: native sticky seat grows while reader at bottom vs scrolled up')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await page.evaluate(() => window.__fillMessages(14))
    await page.waitForTimeout(400)
    await page.evaluate(() => window.__pinBottom())
    await page.waitForTimeout(200)
    await page.evaluate(() => {
      const dock = document.createElement('div')
      dock.id = 'test-dock'
      dock.style.cssText = 'margin:8px 16px;padding:24px 16px;border:1px solid #ccd;border-radius:12px;background:#fff'
      dock.textContent = '已暂停的目标 · 继续'
      document.getElementById('seat').insertBefore(dock, document.getElementById('seat').firstChild)
    })
    await page.waitForTimeout(450)
    const grown = await measureSeat(page)
    check(grown.atBottom && grown.overlap <= 2,
      `bottom reader stays at bottom after native seat growth (atBottom=${grown.atBottom}, overlap=${grown.overlap}px)`)

    const parked = await page.evaluate(() => {
      const sc = document.getElementById('scroller')
      sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) * 0.4)
      return Math.round(sc.scrollTop)
    })
    await page.waitForTimeout(250)
    await page.evaluate(() => { document.getElementById('test-dock').style.padding = '56px 16px' })
    await page.waitForTimeout(450)
    const kept = await page.evaluate(() => Math.round(document.getElementById('scroller').scrollTop))
    check(Math.abs(kept - parked) <= 2, `upward-scrolled reader not dragged down on native growth (${parked} -> ${kept})`)
  } finally {
    await context.close()
  }
}

async function scenarioFixedCompensationAndRebuild(browser, injectJs, cssBundle) {
  console.log('\nscenario: fixed seat overlap compensation survives scroll container rebuild (issue #14)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await setFixedEmulation(page, true)
    await page.evaluate(() => window.__fillMessages(12))
    await page.waitForTimeout(450)
    const first = await measureSeat(page)
    check(first.position === 'fixed' && first.clearance > 0,
      `fixed seat gets compensating margin via style tag (margin ${first.clearance}px)`)
    check(first.compensatedIsScroller && first.compensatedCount === 1,
      'data-dsh-mobile-compensated applied only to the seat scroller')
    check(first.inlineScMargin === '' && first.ruleText.includes('[data-dsh-mobile-compensated]'),
      'compensation margin is not written as inline style on React scroll node')
    check(first.overlap !== null && first.overlap <= 0, `last message clears fixed seat (overlap ${first.overlap}px)`)

    // Replace the entire scroller DOM node (React container rebuild) with rebuilt children + seat.
    await page.evaluate(() => {
      const old = document.getElementById('scroller')
      const next = old.cloneNode(false)
      next.removeAttribute('data-dsh-mobile-compensated')
      next.id = 'scroller'
      next.innerHTML = `
        <div class="viewArea h_viewArea" id="messages">${
          Array.from({ length: 12 }, (_, i) => `<div class="msg" data-msg="${i + 1}">重建消息 ${i + 1}：${new Array(14).join('内容填充。')}</div>`).join('')
        }</div>
        <div class="composerSeat h_composerSeat" id="seat" data-composer-seat="" data-conversation-region="composer">
          <div class="composerStack h_composerStack"><div class="composerBox"><textarea placeholder="发消息"></textarea></div></div>
        </div>`
      old.replaceWith(next)
      next.scrollTop = next.scrollHeight
    })
    await page.waitForTimeout(600)
    const second = await measureSeat(page)
    check(second.compensatedIsScroller && second.compensatedCount === 1 && second.clearance > 0,
      `rebuilt scroller node regains targeted compensation (${second.clearance}px)`)
    check(second.overlap !== null && second.overlap <= 0,
      `last message still clears fixed seat after rebuild (overlap ${second.overlap}px)`)
  } finally {
    await context.close()
  }
}

async function scenarioFixedColdStartAndGrowth(browser, injectJs, cssBundle) {
  console.log('\nscenario: fixed seat settling 0-height recovery and dynamic growth (issue #16)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle, { initialPhase: 'settling' })
  try {
    await setFixedEmulation(page, true)
    await page.evaluate(() => {
      const seat = document.querySelector('[data-composer-seat]')
      seat.style.height = '0px'
      seat.style.overflow = 'hidden'
      window.__fillMessages(14)
      window.__pinBottom()
    })
    await page.waitForTimeout(450)
    const zero = await measureSeat(page)
    check(zero.clearance === 0, `zero-height settling seat does not leave a phantom margin (${zero.clearance}px)`)

    await page.evaluate(() => {
      const seat = document.querySelector('[data-composer-seat]')
      seat.style.removeProperty('height')
      seat.style.removeProperty('overflow')
      window.__setPhase('active')
    })
    await page.waitForTimeout(600)
    const recovered = await measureSeat(page)
    check(recovered.clearance > 0 && recovered.atBottom && recovered.overlap <= 0,
      `margin recovers and transcript stays at bottom (margin=${recovered.clearance}, atBottom=${recovered.atBottom}, overlap=${recovered.overlap}px)`)

    // Growth at bottom
    await page.evaluate(() => window.__pinBottom())
    await page.waitForTimeout(200)
    const beforeGrow = await measureSeat(page)
    await page.evaluate(() => {
      const dock = document.createElement('div')
      dock.id = 'test-dock'
      dock.style.cssText = 'margin:8px 16px;padding:20px 16px;border:1px solid #ccd;border-radius:12px'
      dock.textContent = '暂停的目标 dock'
      document.getElementById('seat').insertBefore(dock, document.getElementById('seat').firstChild)
    })
    await page.waitForTimeout(450)
    const grown = await measureSeat(page)
    check(grown.clearance >= beforeGrow.clearance + 20, `margin follows taller fixed seat (${beforeGrow.clearance} -> ${grown.clearance}px)`)
    check(grown.atBottom && grown.overlap <= 0, `bottom reader carried to new floor (atBottom=${grown.atBottom}, overlap=${grown.overlap}px)`)

    // Upward reader left alone
    const parked = await page.evaluate(() => {
      const sc = document.getElementById('scroller')
      sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) * 0.4)
      return Math.round(sc.scrollTop)
    })
    await page.waitForTimeout(250)
    await page.evaluate(() => { document.getElementById('test-dock').style.padding = '52px 16px' })
    await page.waitForTimeout(450)
    const kept = await page.evaluate(() => Math.round(document.getElementById('scroller').scrollTop))
    check(Math.abs(kept - parked) <= 2, `upward-scrolled reader keeps scrollTop under fixed compensation (${parked} -> ${kept})`)

    // Pinned stats bar only while fixed + active, and cleaned up when reverting to native sticky.
    await page.evaluate(() => {
      document.getElementById('test-dock').remove()
      const bar = document.createElement('div')
      bar.id = 'external-stats'
      bar.textContent = '12 turns · 14 steps | LLM 3.2s · TTFT avg 0.8s · 42 tok/s'
      bar.style.cssText = 'padding:4px 16px;height:26px;box-sizing:border-box'
      document.getElementById('seat').after(bar)
      window.__pinBottom()
    })
    await page.waitForTimeout(500)
    const pinned = await page.evaluate(() => ({
      barClassed: document.getElementById('external-stats').classList.contains('dsh-mobile-composer-stats'),
      seatBottom: document.querySelector('[data-composer-seat]').style.getPropertyValue('bottom'),
    }))
    check(pinned.barClassed && pinned.seatBottom !== '', `fixed active seat pins external composer stats (bottom=${pinned.seatBottom})`)

    await setFixedEmulation(page, false)
    await page.waitForTimeout(500)
    const unpinned = await measureSeat(page)
    check(unpinned.position === 'sticky' && unpinned.clearance === 0 && unpinned.inlineBottom === '' && unpinned.pinnedStatsCount === 0,
      `reverting to native sticky clears margin, inline bottom and pinned stats (margin=${unpinned.clearance}, bottom="${unpinned.inlineBottom}")`)
  } finally {
    await context.close()
  }
}

async function scenarioClassHashRename(browser, injectJs, cssBundle) {
  console.log('\nscenario: compensation and layout survive renaming all classes (data-* only)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await setFixedEmulation(page, true)
    await page.evaluate(() => {
      window.__fillMessages(12)
      // Simulate a CSS-module hash build where emitted class names share no fragment
      // with the old ones: rename both the stylesheet selectors and DOM class lists.
      const map = {
        frame: 'zzHashA01', sidebarCol: 'zzHashA02', centerCol: 'zzHashA03', mainPanel: 'zzHashA04',
        root: 'zzHashA05', header: 'zzHashA06', titleRow: 'zzHashA07', body: 'zzHashA08',
        scrollBody: 'zzHashA09', viewArea: 'zzHashA10', composerSeat: 'zzHashA11', composerStack: 'zzHashA12',
      }
      const styleEl = document.getElementById('upstream-layout-css')
      let css = styleEl.textContent
      for (const [oldName, nextName] of Object.entries(map)) {
        css = css.replace(new RegExp('\\.' + oldName + '(?![A-Za-z0-9_-])', 'g'), '.' + nextName)
      }
      styleEl.textContent = css
      document.querySelectorAll('#root [class]').forEach((el) => {
        const next = (el.getAttribute('class') || '').split(/\s+/)
          .map(c => map[c] || null).filter(Boolean)
        el.setAttribute('class', next.join(' '))
      })
    })
    await page.waitForTimeout(500)
    const m = await measureSeat(page)
    check(m.position === 'fixed' && m.clearance > 0 && m.compensatedIsScroller,
      `data-only scroller/seat still compensated (position=${m.position}, margin=${m.clearance}px)`)
    check(m.overlap !== null && m.overlap <= 0, `data-only transcript clears fixed seat (overlap ${m.overlap}px)`)

    // Drawer open via data-* opener still works when all classes are renamed.
    await page.evaluate(() => document.querySelector('[data-shell-leading] button').click())
    await page.waitForTimeout(300)
    const open = await page.evaluate(() => !document.getElementById('frame').hasAttribute('data-sidebar-collapsed'))
    check(open, 'drawer opens via data-* state machine without class hooks')
    await page.evaluate(() => document.querySelector('#sidebar-col [data-sidebar-toggle]').click())
    await page.waitForTimeout(300)
    const closed = await page.evaluate(() => document.getElementById('frame').hasAttribute('data-sidebar-collapsed'))
    check(closed, 'drawer closes via data-* state machine without class hooks')
  } finally {
    await context.close()
  }
}

async function scenarioLandscapeReset(browser, injectJs, cssBundle) {
  console.log('\nscenario: landscape 900x380 (>768) clears compensation, fixed residue and drawer overlays')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await setFixedEmulation(page, true)
    await page.evaluate(() => {
      window.__fillMessages(12)
      const bar = document.createElement('div')
      bar.id = 'external-stats'
      bar.textContent = '12 turns · 14 steps | LLM 3.2s · TTFT avg 0.8s · 42 tok/s'
      bar.style.cssText = 'padding:4px 16px;height:26px;box-sizing:border-box'
      document.getElementById('seat').after(bar)
      window.__pinBottom()
    })
    await page.waitForTimeout(500)
    const mobileBefore = await measureSeat(page)
    check(mobileBefore.clearance > 0 && mobileBefore.position === 'fixed', 'precondition: mobile fixed compensation active before rotation')

    await page.setViewportSize({ width: 900, height: 380 })
    await page.waitForTimeout(500)
    // Open desktop sidebar so we can verify native desktop column is not overlaid or hidden.
    await page.evaluate(() => { if (window.__sidebarExpanded) window.__toggleSidebar(); })
    await page.waitForTimeout(350)
    const desk = await page.evaluate(() => {
      const sc = document.getElementById('scroller')
      const seat = document.querySelector('[data-composer-seat]')
      const center = document.getElementById('center-col')
      const side = document.getElementById('sidebar-col')
      const mask = document.querySelector('[data-sidebar-mask]')
      const rail = document.getElementById('dsh-mobile-railbtn')
      return {
        margin: parseFloat(getComputedStyle(sc).marginBottom),
        position: getComputedStyle(seat).position,
        inlineBottom: seat.style.getPropertyValue('bottom'),
        inlineMargin: sc.style.marginBottom,
        compensated: document.querySelectorAll('[data-dsh-mobile-compensated]').length,
        pinnedStats: document.querySelectorAll('.dsh-mobile-composer-stats').length,
        bodyDrawer: document.body.className.includes('dsh-mobile-drawer'),
        drawerAttr: document.getElementById('frame').hasAttribute('data-sidebar-drawer'),
        sidebarPosition: getComputedStyle(side).position,
        centerWidth: Math.round(center.getBoundingClientRect().width),
        nativeMaskPresent: !!mask,
        railDisplay: rail ? getComputedStyle(rail).display : 'none',
      }
    })
    check(desk.margin === 0 && desk.compensated === 0 && desk.inlineMargin === '',
      `landscape removes all scrollport compensation (margin=${desk.margin}px)`)
    check(desk.position === 'sticky' && desk.inlineBottom === '' && desk.pinnedStats === 0,
      `landscape restores native sticky seat and clears fixed residue (pos=${desk.position}, bottom="${desk.inlineBottom}")`)
    check(!desk.drawerAttr && desk.sidebarPosition === 'static' && !desk.nativeMaskPresent,
      `landscape leaves desktop sidebar non-overlay with no mask (sidebarPos=${desk.sidebarPosition})`)
    check(desk.centerWidth > 450 && !desk.bodyDrawer && desk.railDisplay === 'none',
      `desktop center column not squeezed by drawer CSS (centerWidth=${desk.centerWidth}px)`)
  } finally {
    await context.close()
  }
}

async function scenarioDrawerIdleNeverPopsUp(browser, injectJs, cssBundle) {
  console.log('\nscenario: data-sidebar-collapsed drives state; idle page never pops drawer open (#23)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await page.evaluate(() => window.__fillMessages(6))
    await page.waitForTimeout(400)
    const result = await page.evaluate(async () => {
      const frame = document.getElementById('frame')
      const side = document.getElementById('sidebar-col')
      const innerCollapsed = side.querySelector('[class*="_collapsed"]') !== null
      const samples = []
      const start = performance.now()
      let tick = 0
      // Keep page busy with benign transcript mutations so MutationObserver keeps firing.
      const mut = setInterval(() => {
        tick += 1
        const m = document.querySelector('.msg')
        if (m) m.textContent = '流式输出中… ' + tick
      }, 250)
      while (performance.now() - start < 3800) {
        samples.push({
          collapsed: frame.hasAttribute('data-sidebar-collapsed'),
          bodyDrawer: document.body.classList.contains('dsh-mobile-drawer'),
        })
        await new Promise(r => setTimeout(r, 100))
      }
      clearInterval(mut)
      const mask = document.querySelector('[data-sidebar-mask]')
      return {
        innerCollapsed,
        anyOpen: samples.some(s => !s.collapsed),
        anyBodyDrawer: samples.some(s => s.bodyDrawer),
        clicks: window.__toggleClicks.length,
        sideDisplay: getComputedStyle(side).display,
        sideVisibility: getComputedStyle(side).visibility,
        maskOpacity: mask ? Number(getComputedStyle(mask).opacity) : 0,
        maskPointerEvents: mask ? getComputedStyle(mask).pointerEvents : 'none',
      }
    })
    check(!result.innerCollapsed, 'fixture has no inner _collapsed class (pure 0.4.0 attribute state)')
    check(!result.anyOpen && result.clicks === 0,
      `drawer never auto-opens over 3.8s of DOM churn (auto-open samples=${result.anyOpen}, toggle clicks=${result.clicks})`)
    check(!result.anyBodyDrawer, 'body never gets dsh-mobile-drawer class')
    check(result.sideDisplay !== 'none' && result.sideVisibility === 'hidden',
      `collapsed sidebar hidden via upstream visibility, not display:none (display=${result.sideDisplay}, visibility=${result.sideVisibility})`)
    check(result.maskOpacity === 0 && result.maskPointerEvents === 'none',
      `native mask invisible and non-interactive when idle (opacity=${result.maskOpacity})`)
  } finally {
    await context.close()
  }
}

async function scenarioDrawerRowSelectAndNativeClose(browser, injectJs, cssBundle) {
  console.log('\nscenario: drawer open via native opener, row select closes once, native mask closes cleanly (#15/#18/#10)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await page.evaluate(() => window.__fillMessages(8))
    await page.waitForTimeout(300)

    // Open via real click on native leading opener.
    await page.click('[data-shell-leading] [data-sidebar-opener]')
    await page.waitForTimeout(350)
    const opened = await page.evaluate(() => {
      const side = document.getElementById('sidebar-col')
      const mask = document.querySelector('[data-sidebar-mask]')
      const r = side.getBoundingClientRect()
      const openerR = document.querySelector('[data-shell-leading] button').getBoundingClientRect()
      const crumbR = document.getElementById('crumb').getBoundingClientRect()
      return {
        open: !document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
        left: Math.round(r.left),
        width: Math.round(r.width),
        pos: getComputedStyle(side).position,
        zIndex: getComputedStyle(side).zIndex,
        maskPe: getComputedStyle(mask).pointerEvents,
        maskOpacity: Number(getComputedStyle(mask).opacity),
        bodyDrawer: document.body.classList.contains('dsh-mobile-drawer'),
        centerInert: document.getElementById('center-col').hasAttribute('inert'),
        openerRight: Math.round(openerR.right),
        crumbLeft: Math.round(crumbR.left),
      }
    })
    check(opened.open && opened.left === 0 && opened.width > 200, `native opener opens drawer (left=${opened.left}, width=${opened.width}px)`)
    check(opened.pos === 'absolute' && opened.zIndex === '71' && !opened.bodyDrawer,
      `upstream native drawer styling owns the panel (pos=${opened.pos}, z=${opened.zIndex})`)
    check(opened.maskPe === 'auto' && opened.maskOpacity > 0.95 && opened.centerInert,
      `native mask active while open (opacity=${opened.maskOpacity}, pe=${opened.maskPe})`)
    check(opened.openerRight <= opened.crumbLeft + 1,
      `native opener does not overlap conversation title (openerRight=${opened.openerRight}, crumbLeft=${opened.crumbLeft})`)

    // #1 protection: row action button, workspace folder toggle row must NOT close drawer.
    await page.click('#row-more-1')
    await page.waitForTimeout(250)
    await page.click('[data-row-key="workspace:w1"]')
    await page.waitForTimeout(250)
    check(await page.evaluate(() => !document.getElementById('frame').hasAttribute('data-sidebar-collapsed')),
      'clicking row ⋯ action or workspace folder row keeps drawer open (#1 guard)')

    // Session row selection closes drawer once (and 800ms recheck does not click again).
    await page.evaluate(() => { window.__toggleClicks = [] })
    await page.click('[data-row-key="session:s2"] .title')
    await page.waitForTimeout(200)
    const closingEarly = await page.evaluate(() => document.getElementById('frame').hasAttribute('data-sidebar-collapsed'))
    check(closingEarly, 'session row click closes drawer')
    await page.waitForTimeout(2200)
    const afterRow = await page.evaluate(() => ({
      collapsed: document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
      clicks: window.__toggleClicks.length,
      bodyDrawer: document.body.classList.contains('dsh-mobile-drawer'),
    }))
    check(afterRow.collapsed && afterRow.clicks === 1 && !afterRow.bodyDrawer,
      `row selection closes exactly once with no polling toggles over 2.4s (clicks=${afterRow.clicks})`)

    // Open again and close via real mouse click on native mask outside panel.
    await page.click('[data-shell-leading] [data-sidebar-opener]')
    await page.waitForTimeout(350)
    await page.evaluate(() => { window.__toggleClicks = [] })
    const maskHit = await page.evaluate(() => {
      const el = document.elementFromPoint(window.innerWidth - 20, Math.round(window.innerHeight / 2))
      return !!(el && el.hasAttribute('data-sidebar-mask'))
    })
    check(maskHit, 'point outside drawer panel actually hit-tests to native [data-sidebar-mask]')

    const sampled = await page.evaluate(async () => {
      const side = document.getElementById('sidebar-col')
      const center = document.getElementById('center-col')
      const mask = document.querySelector('[data-sidebar-mask]')
      const out = []
      const t0 = performance.now()
      const timer = setInterval(() => {
        out.push({
          t: Math.round(performance.now() - t0),
          transform: getComputedStyle(side).transform,
          visibility: getComputedStyle(side).visibility,
          sideInert: side.hasAttribute('inert'),
          centerInert: center.hasAttribute('inert'),
          maskPe: getComputedStyle(mask).pointerEvents,
          maskOpacity: Number(getComputedStyle(mask).opacity),
          collapsed: document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
        })
      }, 16)
      // Dispatch real pointer/mouse click sequence on native mask via elementFromPoint coordinates.
      const target = document.elementFromPoint(window.innerWidth - 20, Math.round(window.innerHeight / 2))
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: window.innerWidth - 20, clientY: Math.round(window.innerHeight / 2) }))
      await new Promise(r => setTimeout(r, 600))
      clearInterval(timer)
      return { samples: out, clicks: window.__toggleClicks.length }
    })
    const s = sampled.samples
    const closedSamples = s.filter(x => x.collapsed)
    const slidingSamples = closedSamples.filter(x => x.transform !== 'none' && /matrix/.test(x.transform))
    const final = s[s.length - 1]
    check(sampled.clicks === 1 && closedSamples.length > 0, `native mask click closes drawer once (toggles=${sampled.clicks})`)
    check(closedSamples.every(x => x.maskPe === 'none') && closedSamples.every(x => !x.centerInert),
      'during slide-out native mask never intercepts pointer and center is interactive immediately')
    check(closedSamples.length > 0 && closedSamples.every(x => x.sideInert) && final.sideInert && final.visibility === 'hidden',
      `drawer marked inert throughout slide-out and ends visibility:hidden (${final.visibility}, inert=${final.sideInert})`)
    check(slidingSamples.length >= 2 && final.maskOpacity === 0,
      `panel transform and mask opacity animate through exit (transformStates=${new Set(s.map(x => x.transform)).size}, finalMaskOpacity=${final.maskOpacity})`)
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'drawer-closed-native.png') })
    await assertHitTargetClean(page, 'after mask close')
  } finally {
    await context.close()
  }
}

async function scenarioFallbackRailBtn(browser, injectJs, cssBundle) {
  console.log('\nscenario: fallback #dsh-mobile-railbtn shown only when native leading opener absent')
  const { context, page } = await bootPage(browser, injectJs, cssBundle)
  try {
    await page.evaluate(() => {
      const leading = document.querySelector('[data-shell-leading]')
      if (leading) leading.style.display = 'none'
    })
    await page.waitForTimeout(300)
    const vis = await page.evaluate(() => {
      const b = document.getElementById('dsh-mobile-railbtn')
      return b && getComputedStyle(b).display === 'flex'
    })
    check(vis, 'railbtn appears when [data-shell-leading] has no visible button')
    await page.click('#dsh-mobile-railbtn')
    await page.waitForTimeout(300)
    check(await page.evaluate(() => !document.getElementById('frame').hasAttribute('data-sidebar-collapsed')),
      'railbtn opens native drawer')
    const railHiddenWhenOpen = await page.evaluate(() => {
      const b = document.getElementById('dsh-mobile-railbtn')
      return b && getComputedStyle(b).display === 'none'
    })
    check(railHiddenWhenOpen, 'railbtn hidden while drawer is open (no overlap with drawer chrome)')
    await page.click('#sidebar-toggle')
    await page.waitForTimeout(300)
    check(await page.evaluate(() => document.getElementById('frame').hasAttribute('data-sidebar-collapsed')),
      'in-sidebar [data-sidebar-toggle] closes drawer')
  } finally {
    await context.close()
  }
}

async function scenarioColdStartPersistedOpen(browser, injectJs, cssBundle) {
  console.log('\nscenario: cold start persisted-open drawer gently collapsed, no grey overlay blocks clicks (#23)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle, { persistedOpen: true })
  try {
    await page.evaluate(() => window.__fillMessages(10))
    const initial = await page.evaluate(() => ({
      drawerAttr: document.getElementById('frame').hasAttribute('data-sidebar-drawer'),
      openAtStartOrAlreadyClosing: !document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
    }))
    check(initial.drawerAttr, 'fixture starts in native drawer mode with persisted state')

    // Wait past the 1500ms startup window and verify it closed.
    await page.waitForTimeout(1800)
    const afterClose = await page.evaluate(() => ({
      collapsed: document.getElementById('frame').hasAttribute('data-sidebar-collapsed'),
      clicks: window.__toggleClicks.slice(),
      bodyDrawer: document.body.classList.contains('dsh-mobile-drawer'),
      legacyMask: !!document.getElementById('dsh-mobile-drawer-mask'),
    }))
    check(afterClose.collapsed, 'persisted expanded sidebar gently collapsed within startup window')
    const closeClicks = afterClose.clicks.filter(c => c.wasOpen).length
    check(closeClicks >= 1 && closeClicks <= 2 && afterClose.clicks.length <= 2,
      `at most 2 gentle close attempts and no flapping (toggle events=${afterClose.clicks.length}, closes=${closeClicks})`)

    await page.waitForTimeout(350) // let visibility transition settle
    const clickCheck = await page.evaluate(() => {
      const before = window.__contentClicks
      const cx = Math.round(window.innerWidth / 2)
      const cy = Math.round(window.innerHeight / 2)
      const el = document.elementFromPoint(cx, cy)
      if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }))
      const seat = document.querySelector('[data-composer-seat]').getBoundingClientRect()
      const seatEl = document.elementFromPoint(Math.round(seat.left + seat.width / 2), Math.round(seat.top + 12))
      return {
        contentClicksDelta: window.__contentClicks - before,
        seatHitInside: !!(seatEl && seatEl.closest('[data-composer-seat]')),
      }
    })
    check(clickCheck.contentClicksDelta === 1, 'real center click reaches conversation content, not an overlay')
    check(clickCheck.seatHitInside, 'point over composer hits composer seat, not an invisible overlay')
    await assertHitTargetClean(page, 'cold-start persisted open settled')
    check(!afterClose.bodyDrawer && !afterClose.legacyMask, 'no body drawer class and no legacy mask element')

    // Verify state stays quiet for another 2s (no 400ms re-toggle loop).
    const later = await page.evaluate(async () => {
      const n = window.__toggleClicks.length
      await new Promise(r => setTimeout(r, 2000))
      return { before: n, after: window.__toggleClicks.length, stillCollapsed: document.getElementById('frame').hasAttribute('data-sidebar-collapsed') }
    })
    check(later.before === later.after && later.stillCollapsed,
      `no further automatic toggles once closed (clicks ${later.before} -> ${later.after})`)
  } finally {
    await context.close()
  }
}

async function scenarioHotUpgradeLegacyCleanup(browser, injectJs, cssBundle) {
  console.log('\nscenario: hot upgrade with legacy body drawer classes + old #dsh-mobile-drawer-mask recovers immediately (#23)')
  const { context, page } = await bootPage(browser, injectJs, cssBundle, { legacyDom: true })
  try {
    await page.evaluate(() => window.__fillMessages(8))
    // First evaluate runs right after inject script execution (before timers), plus a short settle check.
    const immediate = await page.evaluate(() => ({
      bodyClasses: document.body.className,
      maskInDom: !!document.getElementById('dsh-mobile-drawer-mask'),
      maskVisible: (() => {
        const m = document.getElementById('dsh-mobile-drawer-mask')
        return m ? getComputedStyle(m).display !== 'none' : false
      })(),
    }))
    check(!/dsh-mobile-drawer/.test(immediate.bodyClasses), `legacy body classes stripped on first run ("${immediate.bodyClasses}")`)
    check(!immediate.maskInDom || !immediate.maskVisible, 'legacy #dsh-mobile-drawer-mask removed or forced display:none immediately')

    await page.waitForTimeout(250)
    await assertHitTargetClean(page, 'hot upgrade')
    const clickResult = await page.evaluate(() => {
      const before = window.__contentClicks
      const cx = Math.round(window.innerWidth / 2)
      const cy = Math.round(window.innerHeight / 2)
      const el = document.elementFromPoint(cx, cy)
      if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }))
      return { delta: window.__contentClicks - before, toggles: window.__toggleClicks.length }
    })
    check(clickResult.delta === 1 && clickResult.toggles === 0,
      `center click reaches content and does not toggle drawer (contentClicks+${clickResult.delta}, toggles=${clickResult.toggles})`)
  } finally {
    await context.close()
  }
}

function chromeLaunchOptions() {
  const env = process.env.DSH_VERIFY_BROWSER
  if (env) return env.includes('\\') || env.includes('/') ? { executablePath: env } : { channel: env }
  const candidates = [
    '/opt/google/chrome/chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return { executablePath: candidate }
  }
  return {}
}

const errors = []

async function main() {
  const startedAt = Date.now()
  const mobileCss = await readFile(join(assetDir, 'mobile.css'), 'utf8')
  const injectJs = await readFile(join(assetDir, 'inject.js'), 'utf8')
  const appFrameCss = unwrapGlobal(await readFile(join(snapshotDir, 'AppFrame.module.css'), 'utf8'))
  const convCss = unwrapGlobal(await readFile(join(snapshotDir, 'ConversationRoot.module.css'), 'utf8'))
  const upstreamCss = `${appFrameCss}\n${convCss}`
  const cssBundle = { upstreamCss, themeVars: defaultThemeVars(upstreamCss), mobileCss }
  if (shotsDir) await mkdir(shotsDir, { recursive: true })

  const browser = await chromium.launch({ headless: !headed, args: ['--no-sandbox', '--disable-dev-shm-usage'], ...chromeLaunchOptions() })
  try {
    await scenarioNativeStickyLayout(browser, injectJs, cssBundle)
    await scenarioSettlingColdStartNative(browser, injectJs, cssBundle)
    await scenarioNativeSeatGrowth(browser, injectJs, cssBundle)
    await scenarioFixedCompensationAndRebuild(browser, injectJs, cssBundle)
    await scenarioFixedColdStartAndGrowth(browser, injectJs, cssBundle)
    await scenarioClassHashRename(browser, injectJs, cssBundle)
    await scenarioLandscapeReset(browser, injectJs, cssBundle)
    await scenarioDrawerIdleNeverPopsUp(browser, injectJs, cssBundle)
    await scenarioDrawerRowSelectAndNativeClose(browser, injectJs, cssBundle)
    await scenarioFallbackRailBtn(browser, injectJs, cssBundle)
    await scenarioColdStartPersistedOpen(browser, injectJs, cssBundle)
    await scenarioHotUpgradeLegacyCleanup(browser, injectJs, cssBundle)
    check(errors.length === 0, `inject.js raised no page errors${errors.length ? `: ${errors[0]}` : ''}`)
    if (shotsDir) {
      await writeFile(join(shotsDir, 'samples.json'), JSON.stringify({ shots: shotsDir }, null, 2), 'utf8')
    }
  } finally {
    await browser.close()
  }

  const secs = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(failures.length === 0
    ? `\nmobile UI gate: all ${checksRun} expectations met across 12 scenario groups in ${secs}s`
    : `\nmobile UI gate: ${failures.length} failure(s) of ${checksRun} checks in ${secs}s`)
  process.exitCode = failures.length === 0 ? 0 : 1
}

await main()
