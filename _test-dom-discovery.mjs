/**
 * 0.3.0 兼容自检：宿主不再注入 style[data-plugin-css]，类名只存在于真实 DOM。
 * 这一版必须能从 DOM 的 class token 反推前缀，否则窄轨样式会静默消失。
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

const SIDEBAR = ['root', 'collapsed', 'logoRow', 'newSession', 'panelList', 'panelRow', 'panelTitle',
  'regionArea', 'footArea', 'footerActions', 'panelEntry', 'panelEntryActive', 'panelEntryWide', 'scrollArea']
const BROWSER = ['root', 'groupSection', 'flatList', 'workspaceDropBefore', 'workspaceDropAfter']
const ROWS = ['sessionRow', 'title', 'selected', 'projectRow', 'slot', 'dropBefore', 'dropAfter',
  'rowQuickActions', 'pinnedAction', 'pinIndicator']

const elements = []
for (const key of SIDEBAR) elements.push({ classList: ['zz9_' + key] })
for (const key of BROWSER) elements.push({ classList: ['yy8_' + key] })
for (const key of ROWS) elements.push({ classList: ['xx7_' + key] })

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
  getComputedStyle: () => ({ paddingTop: '8px' }),
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}
globalThis.MutationObserver = class { observe() {} disconnect() {} }
globalThis.document = {
  body: {},
  head: { appendChild: (tag) => styleTags.push(tag) },
  createElement: () => ({ dataset: {}, textContent: '', remove() {}, style: { setProperty() {} } }),
  /* 关键：没有任何 data-plugin-css 的 style 标签 */
  querySelector: () => null,
  querySelectorAll: (selector) => (selector === '[class]' ? elements : []),
  addEventListener: () => {},
  removeEventListener: () => {},
  hidden: false,
}

new Function('window', 'document', source)(globalThis.window, globalThis.document)

const components = {}
const fakeReact = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useMemo: (fn) => fn(),
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useCallback: (fn) => fn,
  useSyncExternalStore: (_subscribe, get) => get(),
}
const ctx = {
  get: () => undefined,
  effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: {
    inject: (_key, cb) => { cb() },
    register: (options, component) => { components[options.id ?? options.name] = component; return () => {} },
  },
}
captured.factory((id) => {
  if (id === 'react') return fakeReact
  throw new Error('unexpected require ' + id)
}).apply(ctx)

const css = styleTags.map((tag) => tag.textContent).join('\n')
assert.ok(css.length > 0, '必须注入样式表')

/* 1) 网格必须用 DOM 反推出的前缀（承载网格的可能是 root，也可能是 scrollArea） */
assert.ok(/zz9_(root|scrollArea)[\s\S]{0,400}?grid-template-columns: 40px minmax\(0, 1fr\)/.test(css), '窄轨网格必须用 DOM 里发现的 sidebar 前缀')
assert.ok(css.includes('zz9_panelList'), '图标列必须用 DOM 里发现的 panelList')
assert.ok(css.includes('xx7_sessionRow'), '会话行必须用 DOM 里发现的 rows 前缀')
assert.ok(css.includes('xx7_pinnedAction'), '隐藏取消固定按钮的规则必须生成')

/* 2) 不能出现 undefined / null 这样的伪类名 */
assert.ok(!/\.undefined|\.null\b/.test(css), '不能生成 .undefined / .null 选择器')

/* 3) 页脚插槽照常注册 */
assert.equal(typeof components['dsh-rail-balance'], 'function', '余额条必须注册')

console.log('OK   0.3.0：类名从 DOM 反推（zz9_ / yy8_ / xx7_），网格照常生成')
console.log('OK   0.3.0：没有 style[data-plugin-css] 也能命中')
console.log('OK   0.3.0：没有生成 .undefined / .null 选择器')
console.log('\ndom discovery checks passed')
