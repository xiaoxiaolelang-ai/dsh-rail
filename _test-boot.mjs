/**
 * 回归：启动时用户已保存的窄轨偏好必须在宿主 DOM 晚挂载后自动恢复。
 *
 * 真实故障：布局偏好已存成 rail，但启动时插件只在 6 秒内定时重画三次；
 * 侧栏/会话行挂载更晚时不会再注入窄轨 CSS，界面看起来像“设置没保留”，
 * 必须手动点一下切换按钮触发重画才恢复。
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

/* 初始 DOM：只挂载了工作区和会话行，侧栏本身还没出现。 */
const elements = []
for (const key of BROWSER) elements.push({ classList: ['yy8_' + key] })
for (const key of ROWS) elements.push({ classList: ['xx7_' + key] })

const store = new Map([['dsh-rail:layout', 'rail']])
const styleTags = []
const observers = []
let intervalCb = null
let intervalCleared = 0
let captured = null

globalThis.window = {
  __ModuleLoader__: { load: (entry) => { captured = entry } },
  setInterval: (fn) => { intervalCb = fn; return 77 },
  clearInterval: (id) => { if (id === 77) intervalCleared += 1; intervalCb = null },
  setTimeout: () => 0,
  clearTimeout: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  getComputedStyle: () => ({ paddingTop: '8px' }),
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  },
}

globalThis.MutationObserver = class {
  constructor(cb) { this.cb = cb; this.target = null; observers.push(this) }
  observe(target) { if (target === null || target === undefined) throw new TypeError('parameter 1 is not of type Node'); this.target = target }
  disconnect() { this.target = null }
}

globalThis.document = {
  body: { tag: 'body' },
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

captured.factory((id) => {
  if (id === 'react') return fakeReact
  throw new Error('unexpected require ' + id)
}).apply(ctx)

const bootStyleObservers = () => observers.filter((o) => o.target === globalThis.document.body)

/* 1) 保存的偏好被读取；虽然侧栏还没挂载，但插件必须持续等待 DOM 就绪。 */
assert.equal(store.get('dsh-rail:layout'), 'rail', '布局偏好应保持用户保存的 rail')
assert.ok(styleTags.length > 0, '应至少注入一次样式')
assert.ok(!styleTags.map((t) => t.textContent).join('\n').includes('grid-template-columns: 40px'),
  '侧栏未挂载时不可能已经开始窄轨布局（应保持等待）')
const styleObserversAfterApply = bootStyleObservers()
assert.ok(styleObserversAfterApply.length > 0, '侧栏未就绪时必须监听 body 的 DOM 变化')
/* 样式 effect 先于计数/提示等 effect 注册，第一个 body 观察器是布局的。 */
const styleObserver = styleObserversAfterApply[0]
assert.ok(typeof intervalCb === 'function', '还必须有 2 秒兜底轮询，不能只等 observer')

/* 2) 只出现会话行：rowsResolved 会变 true，但侧栏根还没挂载，不能停止等待。 */
await new Promise((resolve) => setTimeout(resolve, 300))
styleObserver.cb()
let css = styleTags.map((t) => t.textContent).join('\n')
assert.ok(!css.includes('grid-template-columns: 40px'), '行已挂载但侧栏未挂载时仍不应假装就绪')
assert.equal(styleObserver.target, globalThis.document.body, 'rowsResolved 为 true 但侧栏未出现时必须继续监听')
assert.equal(intervalCleared, 0, '侧栏未就绪时不能清掉兜底轮询')

/* 3) 侧栏终于挂载：一次 DOM 变化就应注入窄轨 CSS，并停止观察与轮询。 */
for (const key of SIDEBAR) elements.push({ classList: ['zz9_' + key] })
await new Promise((resolve) => setTimeout(resolve, 300))
styleObserver.cb()
css = styleTags.map((t) => t.textContent).join('\n')
assert.ok(/zz9_(root|scrollArea)[\s\S]{0,700}?grid-template-columns: 40px minmax\(0, 1fr\)/.test(css),
  '宿主 DOM 晚于启动窗口挂载后仍必须自动恢复窄轨网格')
assert.equal(store.get('dsh-rail:layout'), 'rail', '恢复布局不能改写用户保存的偏好')
assert.equal(styleObserver.target, null, '布局就绪后应断开 body 监听')
assert.equal(intervalCleared, 1, '布局就绪后应清除兜底轮询')
assert.equal(intervalCb, null, '不应遗留轮询定时器')

console.log('OK   启动偏好是 rail；侧栏晚挂载时保持监听与兜底轮询')
console.log('OK   仅会话行先出现时不会误判为就绪')
console.log('OK   侧栏最终挂载后自动注入窄轨 CSS，并停止监听与轮询')
console.log('\nboot recovery checks passed')
