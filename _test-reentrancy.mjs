/**
 * 回归：paint 写入 <style> 不能触发自己的观察器。
 *
 * 真实故障：观察器盯的是 document.head，而 paint 又往 head 里的 <style> 写
 * textContent —— 写入触发回调、回调再 paint、再写……无限微任务循环，
 * 渲染线程卡死，表现就是「DSH 起不来」。
 *
 * 这里用一个"写入即同步回调"的观察器把这种情况放大，断言写入次数有界。
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'client.js'), 'utf8')

const elements = ['root', 'collapsed', 'panelList', 'panelRow', 'panelEntry', 'panelEntryActive',
  'panelEntryWide', 'scrollArea', 'regionArea', 'footArea', 'footerActions', 'panelTitle', 'logoRow', 'newSession']
  .map((key) => ({ classList: ['zz9_' + key] }))

const styleTags = []
const observers = []
let captured = null
let writes = 0

/** 写入 style.textContent 时，同步唤醒所有观察器（模拟最坏情况） */
const makeStyleTag = () => {
  let text = ''
  const tag = {
    dataset: {},
    remove() {},
    style: { setProperty() {} },
  }
  Object.defineProperty(tag, 'textContent', {
    get() { return text },
    set(value) {
      text = value
      writes += 1
      for (const observer of observers) observer.fire()
    },
  })
  return tag
}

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
  constructor(callback) {
    this.callback = callback
    this.target = null
    observers.push(this)
  }
  observe(target) {
    if (target === null || target === undefined) throw new TypeError('parameter 1 is not of type Node')
    this.target = target
  }
  disconnect() {
    this.target = null
    const index = observers.indexOf(this)
    if (index >= 0) observers.splice(index, 1)
  }
  fire() {
    if (this.target === null) return
    this.callback()
  }
}

globalThis.document = {
  body: { tag: 'body' },
  documentElement: { tag: 'html' },
  head: { appendChild: (tag) => styleTags.push(tag) },
  createElement: () => makeStyleTag(),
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
}, 'apply 不许抛错')

const afterApply = writes
assert.ok(afterApply > 0, '应当至少写入一次样式')
assert.ok(afterApply < 10, `apply 期间的写入次数必须有界（实际 ${afterApply} 次，说明没有自触发循环）`)

/* 再手动触发一次观察器，模拟宿主 DOM 变动 */
for (const observer of [...observers]) observer.fire()
assert.ok(writes - afterApply < 10, `一次 DOM 变动后的写入次数必须有界（实际 ${writes - afterApply} 次）`)

console.log(`OK   写入即回调的最坏情况下，apply 只写了 ${afterApply} 次`)
console.log(`OK   手动触发一次观察器，额外只写了 ${writes - afterApply} 次（没有自激循环）`)
console.log('\nreentrancy checks passed')
