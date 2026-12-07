declare const browser: {
  newTab:          (url?: string)            => Promise<number>
  activateTab:     (id: number)              => Promise<void>
  closeTab:        (id: number)              => Promise<number[]>
  go:              (id: number, url: string) => Promise<void>
  back:            (id: number)              => Promise<void>
  forward:         (id: number)              => Promise<void>
  reload:          (id: number)              => Promise<void>
  hardReload:      (id: number)              => Promise<void>
  stop:            (id: number)              => Promise<void>
  tabMenu:         (id: number)              => Promise<void>
  togglePanel:     ()                        => Promise<{ open: boolean }>
  torStatus:       ()                        => Promise<{ installed: boolean; state: string; progress: number }>
  torToggle:       ()                        => Promise<{ installed: boolean; state: string; progress: number }>
  saveSession:     (data: object)            => void
  omniQuery:       (text: string, left: number, width: number) => Promise<Suggestion[]>
  omniSelect:      (sel: number)             => Promise<void>
  omniHide:        ()                        => Promise<void>
  adblockStatus:   (tabId?: number)          => Promise<{ domain: string; enabled: boolean; blocked: number }>
  adblockToggle:   ()                        => Promise<{ domain: string; enabled: boolean; blocked: number }>
  getBookmarks:    ()                        => Promise<{ url: string; title: string; favicon?: string }[]>
  toggleBookmark:  (bm: object)             => Promise<{ url: string; title: string; favicon?: string }[]>
  castMenu:        ()                        => Promise<void>
  castState:       ()                        => Promise<CastState>
  castStop:        ()                        => Promise<CastState>
  find:            (opts: { text: string; forward?: boolean; findNext?: boolean; matchCase?: boolean }) => Promise<void>
  findStop:        ()                        => Promise<void>
  reopenTab:       ()                        => Promise<number | null>
  duplicateTab:    (id: number)              => Promise<number | null>
  on:              (ch: string, fn: (...a: unknown[]) => void) => void
}
interface CastState { casting: boolean; device?: string; kind?: string; media?: string; error?: string }

interface Tab { id: number; title: string; url: string; favicon?: string; loading: boolean; sleeping?: boolean; keepAwake?: boolean }
interface Suggestion { url: string; title: string; bookmark: boolean }

// ── DOM refs ──────────────────────────────────────────────────────────────
const $ = (id: string) => document.getElementById(id)!
const tabBar  = $('tab-bar')
const urlBar  = $('url-bar')    as HTMLInputElement
const btnBack = $('btn-back')
const btnFwd  = $('btn-forward')
const btnRld  = $('btn-reload')

// ── Tab state ─────────────────────────────────────────────────────────────
const tabs = new Map<number, Tab>()
let active: number | null = null
// The tab that was active immediately before `active`. A new tab's `activated`
// event lands before its `tab:opened`, so by placeTab time `active` is already
// the new tab — we anchor placement to prevActive (the tab you were on).
let prevActive: number | null = null
// Explicit display order of tab ids (Map insertion order would always append).
const order: number[] = []

// ── Tab drag-to-reorder state ───────────────────────────────────────────────
let dragId: number | null = null      // tab being dragged (null = not dragging)
let dragStartX = 0
let dragging = false                   // true once past the movement threshold

// Place a newly-opened tab right after the tab you were on, so ⌘T opens next
// to the current tab rather than at the far end of the bar.
function placeTab(id: number) {
  if (order.includes(id)) return
  const anchor = prevActive
  const i = anchor !== null ? order.indexOf(anchor) : -1
  if (i >= 0) order.splice(i + 1, 0, id)
  else order.push(id)
}

// Persist the open tabs (URLs, order, active) so a restart restores them.
// Debounced — bursts of nav/open/close events collapse into one write.
let restoring = false
let sessionTimer: ReturnType<typeof setTimeout> | undefined
function persistSession() {
  if (restoring) return
  clearTimeout(sessionTimer)
  sessionTimer = setTimeout(() => {
    const ids = order.filter(id => tabs.has(id))
    const urls = ids.map(id => {
      const u = tabs.get(id)!.url
      return u && u !== 'about:blank' ? u : 'about:blank'
    })
    const activeIndex = active !== null ? Math.max(0, ids.indexOf(active)) : 0
    browser.saveSession({ tabs: urls, activeIndex })
  }, 500)
}

// ── Bookmark state ────────────────────────────────────────────────────────
let bookmarkedURLs = new Set<string>()
browser.getBookmarks().then(bms => { bookmarkedURLs = new Set(bms.map(b => b.url)); updateBookmarkBtn() })

function updateBookmarkBtn() {
  const tab    = active !== null ? tabs.get(active) : null
  const url    = tab?.url || ''
  const btn    = $('btn-bookmark')
  const valid  = !!url && url !== 'about:blank'
  const marked = valid && bookmarkedURLs.has(url)
  btn.textContent = marked ? '★' : '☆'
  btn.classList.toggle('bookmarked', marked)
  btn.style.opacity = valid ? '1' : '0.3'
}

// ── Find in page ──────────────────────────────────────────────────────────
const findBar    = $('find-bar')
const findInput  = $('find-input') as HTMLInputElement
const findStatus = $('find-status')
let findVisible  = false
let findText     = ''

function openFind() {
  findVisible = true
  findBar.classList.add('visible')
  findInput.focus()
  findInput.select()
  if (findInput.value) triggerFind(findInput.value, true, false)
}

function closeFind() {
  if (!findVisible) return
  findVisible = false
  findBar.classList.remove('visible')
  findInput.classList.remove('no-match')
  findStatus.textContent = ''
  browser.findStop()
}

function triggerFind(text: string, forward = true, findNext = false) {
  findText = text
  if (!text.trim()) {
    findStatus.textContent = ''
    findInput.classList.remove('no-match')
    browser.findStop()
    return
  }
  browser.find({ text, forward, findNext })
}

$('find-prev').addEventListener('click',  () => { if (findText) triggerFind(findText, false, true) })
$('find-next').addEventListener('click',  () => { if (findText) triggerFind(findText, true,  true) })
$('find-close').addEventListener('click', () => closeFind())

findInput.addEventListener('input', () => { triggerFind(findInput.value, true, false) })
findInput.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); closeFind(); return }
  if (e.key === 'Enter')  { e.preventDefault(); if (findText) triggerFind(findText, !e.shiftKey, true) }
})

browser.on('find:result', (raw: unknown) => {
  const { tabId, activeMatchOrdinal, matches } = raw as { tabId: number; activeMatchOrdinal: number; matches: number }
  if (tabId !== active) return
  const hasText = findInput.value.length > 0
  findInput.classList.toggle('no-match', hasText && matches === 0)
  findStatus.textContent = matches > 0 ? `${activeMatchOrdinal}/${matches}` : hasText ? 'No matches' : ''
})

// ── Zoom pill ─────────────────────────────────────────────────────────────
const zoomPill = $('zoom-pill')
let currentZoomLevel = 0

function updateZoomPill(level: number) {
  currentZoomLevel = level
  if (level === 0) {
    zoomPill.classList.remove('visible')
    return
  }
  const pct = Math.round(Math.pow(1.2, level) * 100)
  zoomPill.textContent = `${pct}%`
  zoomPill.classList.add('visible')
}

// Clicking zoom pill resets to 100%
zoomPill.addEventListener('click', () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true }))
})

browser.on('zoom:changed', (raw: unknown) => {
  const { level } = raw as { level: number }
  updateZoomPill(level)
})

// ── Helpers ───────────────────────────────────────────────────────────────
const SEARCH_URL = 'https://search.theradicalparty.com'
function toURL(s: string): string {
  s = s.trim()
  if (!s) return SEARCH_URL
  // Explicit schemes pass through
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith('about:') || s.startsWith('view-source:')) return s
  // localhost / IP:port → http
  if (/^localhost(:\d+)?(\/.*)?$/i.test(s) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(s)) return `http://${s}`
  // Looks like a real domain: host.tld (2+ letter TLD), optional port/path, no spaces
  const domainLike = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/.*)?$/i
  if (!s.includes(' ') && domainLike.test(s)) return `https://${s}`
  // Everything else → radical search
  return `${SEARCH_URL}/?q=${encodeURIComponent(s)}`
}

// ── Tab rendering (incremental — reuse elements, no full teardown) ──────────
// Rebuilding the whole bar on every title/favicon/loading event recreated each
// <img>, causing favicon flicker + re-fetch and re-attached listeners. Instead
// we keep a persistent element per tab and mutate only what changed.
const tabEls = new Map<number, HTMLElement>()

function makeTabEl(id: number): HTMLElement {
  const el = document.createElement('div')
  el.dataset.id = String(id)
  const fav = document.createElement('img')
  fav.className = 'tab-favicon hidden'
  fav.draggable = false   // stop the browser's native image-drag hijacking a tab drag
  const title = document.createElement('span')
  title.className = 'tab-title'
  const close = document.createElement('span')
  close.className = 'tab-close'; close.textContent = '×'
  close.addEventListener('mousedown', e => { e.stopPropagation(); closeTab(id) })
  el.append(fav, title, close)
  el.addEventListener('mousedown', e => {
    if ((e as MouseEvent).button !== 0) return   // left button only
    if (id !== active) activateTab(id)
    dragId = id; dragStartX = (e as MouseEvent).clientX; dragging = false
  })
  // Right-click → keep-awake / sleep-now menu (native, built in main)
  el.addEventListener('contextmenu', e => { e.preventDefault(); browser.tabMenu(id) })
  tabEls.set(id, el)
  return el
}

// Drag a tab left/right to reorder it. On move past a small threshold we relocate
// the dragged id within `order` based on cursor position, then re-render.
document.addEventListener('mousemove', e => {
  if (dragId === null) return
  if (!dragging) {
    if (Math.abs(e.clientX - dragStartX) < 5) return   // treat tiny moves as a click
    dragging = true
    document.body.style.userSelect = 'none'
  }
  const cur = order.filter(x => tabs.has(x))
  const others = cur.filter(x => x !== dragId)
  let insertIdx = others.length
  for (let i = 0; i < others.length; i++) {
    const r = tabEls.get(others[i])?.getBoundingClientRect()
    if (r && e.clientX < r.left + r.width / 2) { insertIdx = i; break }
  }
  const next = [...others]; next.splice(insertIdx, 0, dragId)
  if (next.join(',') !== cur.join(',')) { order.length = 0; order.push(...next); renderTabs() }
})
document.addEventListener('mouseup', () => {
  if (dragId !== null && dragging) persistSession()   // remember the new order
  if (dragId !== null) tabEls.get(dragId)?.classList.remove('dragging')
  dragId = null; dragging = false
  document.body.style.userSelect = ''
})

function renderTabs() {
  const newBtn = $('btn-new-tab')
  // Reconcile the order list with live tabs: append any that arrived without an
  // explicit position, drop any that closed. Keeps display order authoritative.
  tabs.forEach((_, id) => { if (!order.includes(id)) order.push(id) })
  for (let i = order.length - 1; i >= 0; i--) if (!tabs.has(order[i])) order.splice(i, 1)
  // Drop elements for tabs that no longer exist
  for (const [id, el] of tabEls) {
    if (!tabs.has(id)) { el.remove(); tabEls.delete(id) }
  }
  order.forEach(id => {
    const tab = tabs.get(id)!
    const el = tabEls.get(tab.id) ?? makeTabEl(tab.id)
    const activeCls = `tab${tab.id === active ? ' active' : ''}${tab.sleeping ? ' sleeping' : ''}${tab.id === dragId && dragging ? ' dragging' : ''}`
    if (el.className !== activeCls) el.className = activeCls
    // Slept tabs dim; keep the pointer affordance out of the way
    const wantOpacity = tab.sleeping ? '0.5' : ''
    if (el.style.opacity !== wantOpacity) el.style.opacity = wantOpacity

    const fav = el.firstChild as HTMLImageElement
    const wantFav = tab.favicon || ''
    if ((fav.getAttribute('src') || '') !== wantFav) {
      if (wantFav) { fav.src = wantFav; fav.classList.remove('hidden') }
      else { fav.removeAttribute('src'); fav.classList.add('hidden') }
    }

    const title = fav.nextSibling as HTMLElement
    const base = tab.loading ? 'Loading…' : (tab.title || tab.url || 'New Tab')
    const wantTitle = `${tab.keepAwake ? '📌 ' : ''}${tab.sleeping ? '💤 ' : ''}${base}`
    if (title.textContent !== wantTitle) title.textContent = wantTitle
    const wantTip = tab.keepAwake ? 'Kept awake — right-click to allow sleeping' : (tab.sleeping ? 'Sleeping to save memory — click to wake' : '')
    if (title.getAttribute('title') !== wantTip) title.setAttribute('title', wantTip)

    // Keep DOM order in sync (moving an existing node doesn't reload its img)
    tabBar.insertBefore(el, newBtn)
  })
}

function syncURLBar() {
  if (active === null) return
  const tab = tabs.get(active)
  urlBar.value = (!tab || !tab.url || tab.url === 'about:blank') ? '' : tab.url
}

async function activateTab(id: number) {
  await browser.activateTab(id)
  active = id; syncURLBar(); renderTabs()
}

async function closeTab(id: number) {
  const remaining = await browser.closeTab(id)
  tabs.delete(id)
  if (remaining.length === 0) {
    const newId = await browser.newTab()
    tabs.set(newId, { id: newId, title: 'New Tab', url: '', loading: true })
    active = newId
  }
  syncURLBar(); renderTabs(); persistSession()
}

// ── Panel toggle ──────────────────────────────────────────────────────────
let panelToggling = false
async function togglePanel() {
  if (panelToggling) return
  panelToggling = true
  try {
    await browser.togglePanel()
  } finally {
    panelToggling = false
  }
}

// ── Main process events ───────────────────────────────────────────────────
browser.on('init', (id: unknown) => {
  const tabId = id as number
  tabs.set(tabId, { id: tabId, title: 'New Tab', url: 'https://search.theradicalparty.com', loading: true })
  active = tabId; renderTabs()
})
// Rebuild the tab strip from a saved session (order + active preserved).
browser.on('session:restore', (data: unknown) => {
  const { tabs: list, activeId } = data as { tabs: { id: number; url: string; slept?: boolean }[]; activeId: number }
  restoring = true
  tabs.clear(); order.length = 0
  list.forEach(t => {
    tabs.set(t.id, { id: t.id, title: '', url: t.url === 'about:blank' ? '' : t.url, loading: !t.slept, sleeping: !!t.slept })
    order.push(t.id)
  })
  active = activeId
  syncURLBar(); renderTabs(); updateBookmarkBtn()
  restoring = false
  persistSession()
})
browser.on('activated', (id: unknown) => {
  const nid = id as number
  if (nid !== active) { prevActive = active; closeFind() }   // close find when switching tabs
  active = nid; syncURLBar(); renderTabs(); updateBookmarkBtn(); persistSession(); refreshShield()
})
browser.on('nav', (data: unknown) => {
  const { id, url } = data as { id: number; url: string }
  const tab = tabs.get(id); if (!tab) return
  tab.url = url; if (id === active) { syncURLBar(); updateBookmarkBtn(); refreshShield() }
  persistSession()
})
browser.on('nav-state', (data: unknown) => {
  const { id, canGoBack, canGoForward } = data as { id: number; canGoBack: boolean; canGoForward: boolean }
  if (id !== active) return
  btnBack.classList.toggle('dim', !canGoBack)
  btnFwd.classList.toggle('dim', !canGoForward)
})
browser.on('focus-url', () => { urlBar.focus(); urlBar.select() })
browser.on('title', (data: unknown) => {
  const { id, title } = data as { id: number; title: string }
  const tab = tabs.get(id); if (!tab) return
  tab.title = title; renderTabs()
})
browser.on('loading', (data: unknown) => {
  const { id, v } = data as { id: number; v: boolean }
  const tab = tabs.get(id); if (!tab) return
  tab.loading = v
  if (id === active) btnRld.textContent = v ? '×' : '↻'
  renderTabs()
})
browser.on('favicon', (data: unknown) => {
  const { id, url } = data as { id: number; url: string }
  const tab = tabs.get(id); if (!tab) return
  tab.favicon = url; renderTabs()
})
browser.on('tab:sleep', (data: unknown) => {
  const { id } = data as { id: number }
  const tab = tabs.get(id); if (!tab) return
  tab.sleeping = true; tab.loading = false; renderTabs()
})
browser.on('tab:wake', (data: unknown) => {
  const { id } = data as { id: number }
  const tab = tabs.get(id); if (!tab) return
  tab.sleeping = false; renderTabs()
})
browser.on('tab:keepawake', (data: unknown) => {
  const { id, on } = data as { id: number; on: boolean }
  const tab = tabs.get(id); if (!tab) return
  tab.keepAwake = on; renderTabs()
})

// ── Key handler ───────────────────────────────────────────────────────────
browser.on('key', (k: unknown) => handleKey(k as string))
document.addEventListener('keydown', e => {
  if (!e.metaKey && !e.ctrlKey) return
  const key = e.key.toLowerCase()
  if (key === 'k') return  // palette handled in main
  if (key === 'r' && e.shiftKey) { e.preventDefault(); handleKey('R'); return }
  if (key === 't' && e.shiftKey) { e.preventDefault(); handleKey('T'); return }
  if (key === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); handleKey('f'); return }
  // Cmd+1-9 → switch tabs (e.key is '1'-'9', not lowercase)
  if (/^[1-9]$/.test(e.key) && !e.shiftKey && !e.altKey) { e.preventDefault(); handleKey(e.key); return }
  if (!['t','w','r','[',']','l','i'].includes(key)) return
  e.preventDefault()
  handleKey(key)
})

// tab:opened fires when main creates a new tab (menu, palette, or btn)
browser.on('tab:opened', (id: unknown) => {
  const tabId = id as number
  tabs.set(tabId, { id: tabId, title: 'New Tab', url: '', loading: true })
  placeTab(tabId)   // insert right after the tab that was active when ⌘T fired
  active = tabId; renderTabs(); persistSession()
  setTimeout(() => { urlBar.focus(); urlBar.select() }, 60)
})

async function handleKey(key: string) {
  switch (key) {
    case 't': browser.newTab(); break
    case 'w': if (active !== null) closeTab(active); break
    case 'r': if (active !== null) browser.reload(active); break
    case 'R': if (active !== null) browser.hardReload(active); break
    case '[': if (active !== null) browser.back(active); break
    case ']': if (active !== null) browser.forward(active); break
    case 'l': urlBar.focus(); urlBar.select(); break
    case 'i': togglePanel(); break
    case 'f': openFind(); break
    case 'T': browser.reopenTab(); break
    default: {
      // Cmd+1-9 → switch to Nth tab in display order
      if (/^[1-9]$/.test(key)) {
        const n = parseInt(key) - 1
        const ids = order.filter(id => tabs.has(id))
        if (n < ids.length) await activateTab(ids[n])
      }
    }
  }
}

// ── URL autocomplete (omnibox) ──────────────────────────────────────────────
let suggestions: Suggestion[] = []
let selIndex = -1          // -1 = the user's own typed text
let typedText = ''         // what the user actually typed (restored on ↑ past top / Esc)
let autofillUrl: string | null = null   // URL of the inline-autofilled top match
let lastInputWasDelete = false
let caretAtEnd = true
let omniTimer: ReturnType<typeof setTimeout> | undefined

function closeOmnibox() {
  suggestions = []; selIndex = -1; autofillUrl = null
  browser.omniHide()
}
// Chrome-style inline autofill: if the top suggestion's URL begins with what
// the user typed, fill the rest into the bar with the appended part selected.
function applyInlineAutofill() {
  autofillUrl = null
  const typed = typedText
  if (!typed || typed.includes(' ')) return          // don't complete searches
  for (const s of suggestions) {
    const forms = [
      s.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''),  // github.com
      s.url.replace(/^https?:\/\//, '').replace(/\/$/, ''),          // www.github.com
      s.url,                                                          // https://github.com/
    ]
    for (const form of forms) {
      if (form.toLowerCase().startsWith(typed.toLowerCase()) && form.length > typed.length) {
        autofillUrl = s.url
        urlBar.value = typed + form.slice(typed.length)   // keep the user's typed case
        urlBar.setSelectionRange(typed.length, urlBar.value.length)
        return
      }
    }
  }
}
function queryOmnibox() {
  const text = urlBar.value
  typedText = text
  if (!text.trim()) { closeOmnibox(); return }
  const r = urlBar.getBoundingClientRect()
  browser.omniQuery(text, r.left, r.width).then(items => {
    // Ignore stale responses if the field changed while we waited
    if (urlBar.value !== text) return
    suggestions = items; selIndex = -1; autofillUrl = null
    if (!lastInputWasDelete && caretAtEnd) applyInlineAutofill()
  })
}
function moveSel(delta: number) {
  autofillUrl = null                                   // explicit nav supersedes autofill
  if (suggestions.length === 0) return
  selIndex = Math.max(-1, Math.min(suggestions.length - 1, selIndex + delta))
  urlBar.value = selIndex >= 0 ? suggestions[selIndex].url : typedText
  urlBar.setSelectionRange(urlBar.value.length, urlBar.value.length)
  browser.omniSelect(selIndex)
}

$('btn-new-tab').addEventListener('click', () => browser.newTab())

urlBar.addEventListener('input', e => {
  lastInputWasDelete = ((e as InputEvent).inputType || '').startsWith('delete')
  caretAtEnd = urlBar.selectionStart === urlBar.value.length
  clearTimeout(omniTimer)
  omniTimer = setTimeout(queryOmnibox, 60)
})
urlBar.addEventListener('keydown', async e => {
  const ev = e as KeyboardEvent
  if (ev.key === 'ArrowDown') { ev.preventDefault(); moveSel(1); return }
  if (ev.key === 'ArrowUp')   { ev.preventDefault(); moveSel(-1); return }
  if (ev.key === 'Escape')    { urlBar.value = typedText; closeOmnibox(); return }
  if (ev.key === 'Enter') {
    if (active === null) return
    const target = selIndex >= 0 ? suggestions[selIndex].url : (autofillUrl ?? toURL(urlBar.value))
    closeOmnibox()
    if (ev.metaKey || ev.ctrlKey) {
      // Cmd+Enter → open in new tab
      await browser.newTab(target)
    } else {
      await browser.go(active, target)
    }
    urlBar.blur()
  }
})
urlBar.addEventListener('focus', () => urlBar.select())
// Delay so a mousedown-pick inside the dropdown lands before we hide it
urlBar.addEventListener('blur', () => setTimeout(closeOmnibox, 150))
// Click on a suggestion in the dropdown overlay
browser.on('omni:pick', (u: unknown) => {
  if (active === null) return
  const url = u as string
  urlBar.value = url; closeOmnibox()
  browser.go(active, url)
})
btnBack.addEventListener('click',  () => active !== null && browser.back(active))
btnFwd.addEventListener('click',   () => active !== null && browser.forward(active))
btnRld.addEventListener('click',   e => {
  if (active === null) return
  if (tabs.get(active)?.loading) { browser.stop(active); return }
  ;(e as MouseEvent).shiftKey ? browser.hardReload(active) : browser.reload(active)
})
$('btn-bookmark').addEventListener('click', async () => {
  if (active === null) return
  const tab = tabs.get(active)
  if (!tab?.url || tab.url === 'about:blank') return
  const bms = await browser.toggleBookmark({ url: tab.url, title: tab.title || tab.url, favicon: tab.favicon })
  bookmarkedURLs = new Set(bms.map(b => b.url))
  updateBookmarkBtn()
})

// ── Tor toggle ─────────────────────────────────────────────────────────────
function renderTor(s: { installed: boolean; state: string; progress: number }) {
  const btn = $('btn-tor')
  btn.classList.toggle('starting', s.state === 'starting')
  btn.classList.toggle('on', s.state === 'on')
  const pct = s.state === 'starting' ? `<span class="tor-pct">${s.progress}</span>` : ''
  btn.innerHTML = `🧅${pct}`
  if (!s.installed)          btn.title = 'Tor: not installed (brew install tor)'
  else if (s.state === 'on') btn.title = 'Tor: ON — traffic routed through Tor. Click to disable.'
  else if (s.state === 'starting') btn.title = `Tor: connecting… ${s.progress}%`
  else                       btn.title = 'Tor: off. Click to route traffic through Tor.'
}
browser.on('tor:status', (raw: unknown) => renderTor(raw as any))
browser.torStatus().then(renderTor)
$('btn-tor').addEventListener('click', async () => renderTor(await browser.torToggle()))

// ── Adblock shield ──────────────────────────────────────────────────────────
let shieldBlocked = 0
function renderShield(s: { domain: string; enabled: boolean; blocked: number }) {
  const btn = $('btn-shield')
  shieldBlocked = s.blocked
  btn.classList.toggle('off', !s.enabled)
  const count = $('shield-count')
  count.textContent = s.enabled && s.blocked > 0 ? String(s.blocked) : ''
  btn.title = !s.domain ? 'Ad blocking'
    : s.enabled ? `Ad blocking ON for ${s.domain} — ${s.blocked} blocked on this page. Click to allow ads here.`
    : `Ad blocking OFF for ${s.domain}. Click to re-enable.`
}
function refreshShield() {
  if (active === null) return
  browser.adblockStatus(active).then(renderShield)
}
$('btn-shield').addEventListener('click', async () => renderShield(await browser.adblockToggle()))

// ── Cast (Chromecast / AirPlay) ──────────────────────────────────────────────
function renderCast(s: CastState) {
  const btn = $('btn-cast')
  btn.classList.toggle('casting', !!s.casting)
  btn.title = s.casting
    ? `Casting to ${s.device} — click to stop or switch`
    : 'Cast video to Chromecast or AirPlay'
  // Surface a failed/empty cast attempt briefly in the tooltip.
  if (!s.casting && s.error) {
    btn.title = s.error
    setTimeout(() => { if (!$('btn-cast').classList.contains('casting')) $('btn-cast').title = 'Cast video to Chromecast or AirPlay' }, 6000)
  }
}
$('btn-cast').addEventListener('click', () => browser.castMenu())
browser.on('cast:state', (raw: unknown) => renderCast(raw as CastState))
browser.castState().then(renderCast)

browser.on('adblock:count', (raw: unknown) => {
  const { tabId, blocked } = raw as { tabId: number; blocked: number }
  if (tabId !== active) return
  shieldBlocked = blocked
  const count = $('shield-count')
  if (!$('btn-shield').classList.contains('off')) count.textContent = blocked > 0 ? String(blocked) : ''
})
refreshShield()
