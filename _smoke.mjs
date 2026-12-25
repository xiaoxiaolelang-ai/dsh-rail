/**
 * 一次性冒烟检查（不属于插件本体）：
 * 用假的 window/document/ctx 跑一遍 client.js 的 apply，
 * 把最终注入的样式表打印出来，确认模板没产出 undefined、选择器都成形。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/* 这个脚本是日志式检查：任何一行以 FAIL 开头都必须让进程失败，CI 才能拦住回归。 */
let failed = 0
const log = console.log
console.log = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('FAIL')) failed += 1
  log(...args)
}
process.on('exit', () => {
  if (failed > 0) {
    log('\n' + failed + ' smoke check(s) failed')
    process.exitCode = 1
  }
})

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

const HASHLESS = {
  '@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css': [
    'root', 'collapsed', 'logoRow', 'newSession', 'panelList', 'panelRow', 'panelActive', 'panelTitle',
    'regionArea', 'footArea', 'footerActions', 'panelUnpin', 'panelTrailing',
  ].map((key) => `.wtg9ga_${key}{}`).join(''),
  '@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css': '.GAkraW_root{}.GAkraW_groupSection{}.GAkraW_flatList{}.GAkraW_workspaceDropBefore{}.GAkraW_workspaceDropAfter{}',
  '@deepseek-ai/dsh-client-ui-workspace/Rows.module.css':
    '.wnFoaW_sessionRow{}.wnFoaW_title{}.wnFoaW_selected{}.wnFoaW_projectRow{}.wnFoaW_slot{}.wnFoaW_dropBefore{}.wnFoaW_dropAfter{}.wnFoaW_rowQuickActions{}.wnFoaW_pinIndicator{}.wnFoaW_pinnedAction{}',
}

let captured = null
const styleTags = []
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { captured = entry } },
  setInterval: () => 0,
  clearInterval: () => {},
  setTimeout: () => 0,
  clearTimeout: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
}
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
}
globalThis.document = {
  body: {},
  head: { appendChild: (tag) => styleTags.push(tag) },
  documentElement: { hasAttribute: () => false },
  querySelector: (selector) => {
    const match = selector.match(/data-plugin-css="(.+)"\]$/)
    if (match) {
      const text = HASHLESS[match[1]]
      return text === undefined ? null : { textContent: text }
    }
    /* 面板行本身就是 <button>（当前宿主形态）：让运行时探测能通过 */
    if (/\.wtg9ga_panelRow$/.test(selector)) return { tagName: 'BUTTON' }
    return null
  },
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
  hidden: false,
}

const React = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useCallback: (fn) => fn,
}

const disposers = []
const registrations = []
const ctx = {
  effect: (factory) => {
    const dispose = factory()
    disposers.push(dispose)
    return dispose
  },
  locale: {
    register: () => () => {},
    bind: () => (key) => key,
  },
  slots: {
    inject: (key, callback) => { registrations.push({ key, callback }) },
    register: (options) => { registrations.push(options); return () => {} },
  },
}

// eslint-disable-next-line no-new-func
new Function('window', 'document', 'require', source)(
  globalThis.window,
  globalThis.document,
  (id) => {
    if (id === 'react') return React
    throw new Error('unexpected require: ' + id)
  },
)

if (captured === null) throw new Error('module factory was not captured')
const mod = captured.factory((id) => (id === 'react' ? React : (() => { throw new Error(id) })()))
mod.apply(ctx)

/* 宿主类名形如 .wtg9ga_root（前缀是内容哈希，换版本就变）。
   断言只关心"哪个键"和"规则内容"，所以先把前缀抹掉，避免宿主一升级测试就假红。 */
const normalize = (text) => String(text).replace(/\.([A-Za-z0-9]+)_([A-Za-z0-9]+)/g, '.@$2')
const rawCss = styleTags.map((tag) => tag.textContent).join('\n')
const css = normalize(rawCss)

const checks = [
  ['.wtg9ga_root', 'sidebar root grid'],
  ['grid-template-columns: 40px minmax(0, 1fr)', 'two-column grid'],
  ['.wtg9ga_panelList', 'icon rail'],
  ['.wtg9ga_footArea', 'footer spans both columns'],
  ['--dsh-session-list-edge-inset', 'scrollbar inset'],
  ['.wnFoaW_sessionRow', 'session row hierarchy'],
  ['.wnFoaW_selected', 'selected row'],
  ['.wnFoaW_projectRow {\n  font-weight: 500;', 'workspace header stays static'],
  ['.wtg9ga_panelActive::before', 'rail active bar'],
  ['[data-dsh-rail-balance-dot]', 'balance status dot'],
  ['.wnFoaW_projectRow[data-dsh-rail-count]::after', 'session count badge'],
  ['content: attr(data-dsh-rail-count)', 'count rendered from attribute'],
  ['[data-dsh-rail-balance-metric-label]', 'metric labels styled'],
  ['flex-wrap: nowrap', 'balance row never wraps (toggle stays on the same line)'],
  ['@container (max-width: 210px)', 'narrow sidebar drops the cumulative metric first'],
  ['[data-dsh-rail-balance-sep]', 'metric separator styled'],
  ['[data-dsh-rail-balance]', 'balance chip'],
  ['[data-slot=\'sidebar.footer.action\'] {\n  display: contents !important;\n}', 'footer slot is transparent in both modes'],
  /* 窄栏里行内按钮会盖住图标：必须隐藏，且只在 collapsed 下隐藏 */
  ['.wtg9ga_root .wnFoaW_rowQuickActions { display: none !important; }', '窄轨隐藏行内快捷操作（取消固定等）'],
  ['.wtg9ga_root .wnFoaW_pinnedAction { display: none !important; }', '窄轨隐藏取消固定按钮'],
  ['.wtg9ga_root .wtg9ga_panelUnpin { display: none !important; }', '窄轨隐藏行内取消固定（会盖住图标）'],
  ['.wtg9ga_root .wnFoaW_pinIndicator { display: none !important; }', '窄轨隐藏固定标记'],
  ['.wtg9ga_panelRow button { display: none !important; }', '窄轨隐藏面板行里的嵌套按钮'],
  ['.wtg9ga_panelRow {', '窄轨面板行规则存在'],
  ['margin-inline: 0 !important;', '窄轨行内横向归零（防图标被裁切）'],
  ['justify-content: center !important;', '窄轨行内容居中'],
]
for (const [needle, label] of checks) {
  console.log((css.includes(normalize(needle)) ? 'OK   ' : 'FAIL ') + label)
}
const removed = [
  ['.GAkraW_groupSection + .GAkraW_groupSection', 'workspace divider removed'],
  ['var(--dsh-workspace-indent, 0px)', 'workspace guide line removed'],
  ['--dsh-rail-guide-top', 'guide measurement variable removed'],
  ['.wnFoaW_sessionRow:not(.wnFoaW_dropAfter)::after', 'session hairline removed'],
  ['.wnFoaW_sessionRow.wnFoaW_selected::before', 'selected session accent bar removed'],
  [':focus-within::before', 'focus accent bar removed'],
]
for (const [needle, label] of removed) {
  console.log((css.includes(normalize(needle)) ? 'FAIL ' : 'OK   ') + label)
}
for (const bad of ['undefined', 'null}', 'NaN']) {
  if (css.includes(bad)) console.log('FAIL  output contains ' + bad)
}
console.log((css.includes('.GAkraW_flatList} > * + *') ? 'FAIL ' : 'OK   ') + 'flat view keeps native spacing')
console.log((css.includes(normalize('.wtg9ga_root.wtg9ga_collapsed .wnFoaW_rowQuickActions')) ? 'FAIL ' : 'OK   ') + '隐藏规则不能绑在 collapsed 上（窄轨在展开状态也要生效）')
console.log((css.includes('--dsh-rail-head') ? 'FAIL ' : 'OK   ') + 'no leftover head variable in css')
console.log((/top:\s*calc\(var\(--dsh-rail-guide-top/.test(css) ? 'FAIL ' : 'OK   ') + 'guide top has no css arithmetic')
console.log((css.includes('--dsh-rail-guide-top,') ? 'FAIL ' : 'OK   ') + 'guide top has no literal fallback')
console.log((/\.(wtg9ga|wnFoaW|GAkraW)_/.test(css) ? 'FAIL ' : 'OK   ') + '断言与宿主类名前缀解耦')
console.log('registrations:', JSON.stringify(registrations.map((r) => r.id ?? r.key)))
console.log('style tags:', styleTags.length, 'chars:', css.length)
console.log('---- css ----')
console.log(css)
