/**
 * 回归：插件在 <head> 阶段求值（document.body 还不存在）时，apply 也不能抛错。
 *
 * 真实故障：0.6.4 里 `observer.observe(document.body, …)` 在 body 为 null 时
 * 直接抛 TypeError，客户端半边同步失败，最坏情况下整个壳起不来。
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

/* 只有侧栏类名：行类名解析不到，会走到"等 DOM 就绪再画"的分支 */
const elements = ['root', 'collapsed', 'panelList', 'panelRow', 'panelEntry', 'panelEntryActive',
  'panelEntryWide', 'scrollArea', 'regionArea', 'footArea', 'footerActions', 'panelTitle', 'logoRow', 'newSession']
  .map((key) => ({ classList: ['zz9_' + key] }))

const styleTags = []
let captured = null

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
  /* 只复现真实的那一种失败：目标为 null 时 observe 抛 TypeError */
  observe(target) {
    if (target === null || target === undefined) {
      throw new TypeError("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'.")
    }
  }
  disconnect() {}
}
globalThis.document = {
  /* 关键：body 还不存在 */
  body: null,
  documentElement: { tag: 'html' },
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

assert.doesNotThrow(() => {
  captured.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error('unexpected require ' + id)
  }).apply(ctx)
}, 'body 不存在时 apply 绝不许抛错（否则会拖垮启动）')

const css = styleTags.map((tag) => tag.textContent).join('\n')
assert.ok(css.includes('zz9_panelList'), '侧栏布局仍应注入')
assert.ok(typeof components['dsh-rail-balance'] === 'function', '余额条仍要注册')

console.log('OK   body 为 null：apply 不抛错')
console.log('OK   body 为 null：侧栏布局照常注入')
console.log('OK   body 为 null：余额条照常注册')
console.log('\nhead-phase checks passed')
