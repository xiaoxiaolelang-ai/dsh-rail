/**
 * 回归：会话行类名解析不到时，不能崩，也不能停在半成品。
 *
 * 真实故障：DSH 0.3.0 下客户端报
 *   TypeError: Cannot read properties of null (reading 'sessionRow')
 * 原因是 paint() 里 `resolved.sessionRow = rows.sessionRow` 没判空——
 * 侧栏类名拿到了、但列表行还没挂载时 rows 就是 null。
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

/* 只提供侧栏类名：故意不给 sessionRow / title / selected */
const elements = ['root', 'collapsed', 'panelList', 'panelRow', 'panelEntry', 'panelEntryActive',
  'panelEntryWide', 'scrollArea', 'regionArea', 'footArea', 'footerActions', 'panelTitle', 'logoRow', 'newSession']
  .map((key) => ({ classList: ['zz9_' + key] }))

let captured = null
const styleTags = []
let bodyObserver = null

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
globalThis.MutationObserver = class {
  constructor(cb) { this.cb = cb }
  observe(target) { if (target === globalThis.document.body) bodyObserver = this }
  disconnect() {}
}
globalThis.document = {
  body: { tag: 'body' },
  head: { appendChild: (tag) => styleTags.push(tag) },
  createElement: () => ({ dataset: {}, textContent: '', remove() {}, style: { setProperty() {} } }),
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

/* 关键断言：apply 不能抛错 */
assert.doesNotThrow(() => {
  captured.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error('unexpected require ' + id)
  }).apply(ctx)
}, 'play 时 rows 为 null 不许抛错（旧版就是这样崩的）')

const css = styleTags.map((tag) => tag.textContent).join('\n')
assert.ok(css.includes('zz9_panelList'), '侧栏类名解析成功时要照常注入窄轨布局')
assert.ok(!/\.undefined|\.null\b/.test(css), '不能生成 .undefined / .null 选择器')

/* 列表行还没挂载：必须挂一个 body 监听，等它出现再画一次 */
assert.ok(bodyObserver !== null, '行还没挂载时要盯着 body，等 DOM 就绪后重画，而不是停在半成品')

console.log('OK   rows 为 null：apply 不抛错')
console.log('OK   rows 为 null：侧栏布局照常注入，且无 .undefined 选择器')
console.log('OK   rows 为 null：已挂 body 监听等待列表挂载')
console.log('\nmissing-rows checks passed')
