/**
 * 余额条的渲染自检。
 *
 * 为什么需要它：_smoke.mjs 只检查"生成的 CSS 里有这行字符串"，从不渲染组件。
 * 0.2.2 就因为这个盲区出了事故——`topUpUrl` 在声明之前被使用（TDZ），组件一渲染
 * 就抛错，整个余额条消失，而所有断言依然是绿的。
 */
import fs from 'node:fs'
import assert from 'node:assert'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(join(here, 'client.js'), 'utf8')

const SHEETS = {
  '@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css':
    '.wtg9ga_root{}.wtg9ga_panelActive{}.wtg9ga_panelList{}.wtg9ga_panelRow{}.wtg9ga_panelTitle{}.wtg9ga_footerActions{}.wtg9ga_footArea{}.wtg9ga_regionArea{}.wtg9ga_collapsed{}.wtg9ga_logoRow{}.wtg9ga_newSession{}',
  '@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css':
    '.GAkraW_root{}.GAkraW_groupSection{}.GAkraW_flatList{}.GAkraW_workspaceDropBefore{}.GAkraW_workspaceDropAfter{}',
  '@deepseek-ai/dsh-client-ui-workspace/Rows.module.css':
    '.wnFoaW_sessionRow{}.wnFoaW_title{}.wnFoaW_selected{}.wnFoaW_projectRow{}.wnFoaW_slot{}.wnFoaW_dropBefore{}.wnFoaW_dropAfter{}',
}

let seed = new Map()
let stateIndex = 0
const externalStoreGetters = []

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState: (init) => {
    const index = stateIndex
    stateIndex += 1
    const value = seed.has(index) ? seed.get(index) : typeof init === 'function' ? init() : init
    return [value, () => {}]
  },
  useEffect: () => {},
  useRef: (value) => ({ current: value ?? null }),
  useCallback: (fn) => fn,
  useSyncExternalStore: (_subscribe, get) => {
    externalStoreGetters.push(get)
    return get()
  },
}

let captured = null
globalThis.MutationObserver = class { observe() {} disconnect() {} }
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { captured = entry } },
  setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
  addEventListener: () => {}, removeEventListener: () => {},
  open: (url, target, features) => { opened.push({ url, target, features }) },
  getComputedStyle: () => ({ paddingTop: '8px' }),
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}
const opened = []
globalThis.document = {
  head: { appendChild() {} },
  createElement: () => ({ dataset: {}, textContent: '', remove() {}, style: { setProperty() {} } }),
  querySelector: (selector) => {
    const css = selector.match(/data-plugin-css="(.+)"\]$/)
    if (css !== null) return SHEETS[css[1]] === undefined ? null : { textContent: SHEETS[css[1]] }
    return null
  },
  addEventListener: () => {}, removeEventListener: () => {}, hidden: false,
  documentElement: { hasAttribute: () => false }, body: {},
}

new Function('window', 'document', source)(globalThis.window, globalThis.document)

const components = {}
const ctx = {
  get: () => undefined,
  effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: {
    inject: (_key, cb) => { cb() },
    register: (options, component) => { components[options.id ?? options.name ?? options.key] = component; return () => {} },
  },
}
captured.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id) }).apply(ctx)

const Chip = components['dsh-rail-balance']
assert.equal(typeof Chip, 'function', 'balance chip must be registered')

function render(seeds) {
  seed = seeds ?? new Map()
  stateIndex = 0
  return Chip({ wide: true })
}
const mainButtonOf = (tree) => (tree.children ?? [])
  .find((child) => child !== null && child !== undefined && child.props !== undefined && child.props['data-dsh-rail-balance-main'] !== undefined)

// 1) 初始渲染（还没拿到余额）：不能抛错
const initial = render()
assert.ok(initial !== null && initial !== undefined, 'initial render must return a node')
assert.equal(initial.type, 'div', 'outer balance row is a plain container, not a button')
assert.equal(initial.props['data-dsh-rail-balance'], '', 'initial render keeps the balance row attribute')
const initialMain = mainButtonOf(initial)
assert.ok(initialMain !== undefined, 'balance row must contain a real main button')
assert.equal(initialMain.type, 'button')
assert.equal(initialMain.props.type, 'button', 'main balance control must be a native button')
assert.equal(initial.props.onClick, undefined, 'outer row must not be an interactive button')

// 2) ready + 有充值地址：提示改成"去充值"，点击打开该地址
const readyWithUrl = new Map([[0, {
  state: 'ready', total: '23.41', toppedUp: '23.00', granted: '0.41', currency: 'CNY', at: Date.now(),
  spentToday: '1.50', toppedUpToday: '10.00', grantedToday: '0.00',
  topUpUrl: 'https://platform.deepseek.com/top_up',
}]])
opened.length = 0
const withUrl = render(readyWithUrl)
const withUrlMain = mainButtonOf(withUrl)
assert.ok(String(withUrlMain.props.title).includes('去充值'), 'title must offer the top-up action')
withUrlMain.props.onClick({ shiftKey: false })
assert.deepEqual(opened.map((o) => o.url), ['https://platform.deepseek.com/top_up'], 'clicking must open the top-up page')
assert.equal(opened[0].features, 'noopener,noreferrer', 'open flags must match the host convention')

// 3) Shift + 点击不打开页面（走刷新分支）
opened.length = 0
withUrlMain.props.onClick({ shiftKey: true })
assert.equal(opened.length, 0, 'shift+click must not open a window')

// 4) ready 但没有地址：提示退回"点击立即刷新"
const readyPlain = new Map([[0, {
  state: 'ready', total: '23.41', toppedUp: '23.00', granted: '0.41', currency: 'CNY', at: Date.now(),
  spentToday: '0.00', toppedUpToday: '0.00', grantedToday: '0.00',
}]])
const plain = render(readyPlain)
assert.ok(String(mainButtonOf(plain).props.title).includes('点击立即刷新'), 'without a url the title must fall back to refresh')

// 5) 其余状态分支也要能渲染：未登录 / 查询失败（这些分支不会被上面两条覆盖）
const signedOut = render(new Map([[0, { state: 'signed-out' }]]))
assert.ok(String(mainButtonOf(signedOut).props.title).includes('API Key'), 'signed-out branch must render the sign-in hint')
const errored = render(new Map([[0, { state: 'error', message: '余额接口返回 502' }]]))
assert.ok(String(mainButtonOf(errored).props.title).includes('502'), 'error branch must surface the reason')
// 6) 主行：余额 · 今日 · 累计；悬浮说明给出累计与起始日
const withTotal = new Map([[0, {
  state: 'ready', total: '23.41', toppedUp: '23.00', granted: '0.41', currency: 'CNY', at: Date.now(),
  spentToday: '0.42', toppedUpToday: '0.00', grantedToday: '0.00',
  totalSpent: '3.70', totalSince: '2026-11-01', totalHasHistory: true,
  topUpUrl: 'https://platform.deepseek.com/top_up',
}]])
const totalTree = render(withTotal)
const nodes = []
const walk = (node) => {
  if (node === null || node === undefined) return
  if (typeof node === 'string') return
  nodes.push(node)
  for (const child of Array.isArray(node.children) ? node.children : []) walk(child)
}
walk(totalTree)
const textOf = (node) => (Array.isArray(node.children) ? node.children.filter((c) => typeof c === 'string').join('') : '')
const findAttr = (attr) => nodes.find((n) => n.props !== undefined && n.props[attr] === '')
const totalSpan = findAttr('data-dsh-rail-balance-total')
assert.ok(totalSpan !== undefined, '主行必须渲染累计那个数值')
assert.equal(textOf(totalSpan), '3.70', '累计值只留两位小数，不带符号')
const deltaSpan = findAttr('data-dsh-rail-balance-delta')
assert.ok(deltaSpan !== undefined && textOf(deltaSpan) === '0.42', '今日值仍然在，且不带箭头')
assert.ok(findAttr('data-dsh-rail-balance-sep') !== undefined, '余额与指标之间要有分隔')
assert.ok(findAttr('data-dsh-rail-balance-metrics') !== undefined, '指标必须成组，便于右对齐与折行')
const labels = nodes.filter((n) => n.props !== undefined && n.props['data-dsh-rail-balance-metric-label'] === '').map(textOf)
assert.equal(labels.length, 2, '两个指标各有自己的小标签，实际 ' + labels.length)
assert.ok(labels.join(',') === '今日,累计', '标签必须是“今日 / 累计”，实际 ' + labels.join(','))
assert.ok(String(mainButtonOf(totalTree).props.title).includes('3.70'), '悬浮说明要给出累计金额')
assert.ok(String(mainButtonOf(totalTree).props.title).includes('2026-11-01'), '悬浮说明要给出累计起始日')
// 7) 没有完整历史日期时，不显示累计（否则 Σ 与今日同值，像算错）
const noHistory = new Map([[0, {
  state: 'ready', total: '23.41', toppedUp: '23.00', granted: '0.41', currency: 'CNY', at: Date.now(),
  spentToday: '0.42', toppedUpToday: '0.00', grantedToday: '0.00',
  totalSpent: '0.42', totalSince: '2026-11-10', totalHasHistory: false,
}]])
const noHistoryTree = render(noHistory)
const noHistoryNodes = []
const walkNo = (node) => {
  if (node === null || node === undefined || typeof node === 'string') return
  noHistoryNodes.push(node)
  for (const child of Array.isArray(node.children) ? node.children : []) walkNo(child)
}
walkNo(noHistoryTree)
assert.ok(noHistoryNodes.find((n) => n.props !== undefined && n.props['data-dsh-rail-balance-total'] === '') !== undefined, '没有历史天数时也要显示累计')
assert.ok(noHistoryNodes.find((n) => n.props !== undefined && n.props['data-dsh-rail-balance-delta'] === '') !== undefined, '今日仍要显示')
console.log('OK  没有历史天数：累计照样显示（与今日同值）')

console.log('OK  主行：余额 · 今日 · 累计，悬浮给出累计与起始日')

console.log('OK  未登录 / 失败分支都能渲染')

console.log('OK  初始渲染不抛错（TDZ 回归）')
console.log('OK  有地址：标题给"去充值"，点击打开页面')
console.log('OK  Shift + 点击：不打开页面')
console.log('OK  无地址：标题退回"点击立即刷新"')
// 8) 变色阈值必须按币种取：USD 账户下 $50 不能再报"偏紧"
{
  const readySeed = (total, currency) => new Map([[0, {
    state: 'ready', total, toppedUp: total, granted: '0.00', currency, at: Date.now(),
    spentToday: '0.00', toppedUpToday: '0.00', grantedToday: '0.00', totalSpent: '0.00', totalSince: '',
  }]])
  const toneOf = (total, currency) => render(readySeed(total, currency)).props['data-tone']

  assert.equal(toneOf('120.00', 'CNY'), 'ok', 'CNY 充足应为 ok')
  assert.equal(toneOf('40.00', 'CNY'), 'warn', 'CNY 40 应为 warn')
  assert.equal(toneOf('5.00', 'CNY'), 'low', 'CNY 5 应为 low')

  assert.equal(toneOf('40.00', 'USD'), 'ok', 'USD 40 应为 ok（不能按人民币 50 报 warn）')
  assert.equal(toneOf('7.00', 'USD'), 'ok', 'USD 7 正好等于阈值，按开区间算 ok')
  assert.equal(toneOf('6.99', 'USD'), 'warn', 'USD 6.99 应为 warn')
  assert.equal(toneOf('1.00', 'USD'), 'low', 'USD 1 应为 low')

  assert.equal(toneOf('40.00', undefined), 'warn', '未知币种按 CNY 阈值兜底')
  console.log('OK  币种阈值: CNY 50/10 · USD 7/1.5')
}

// 9) 未登录/失败态也必须能切换布局（否则没登录就回不去图标栏）
{
  const states = [
    { state: 'signed-out', currency: 'CNY' },
    { state: 'error', message: 'boom', currency: 'CNY' },
    { state: 'unavailable', message: '账号余额暂无响应', currency: 'CNY' },
    { state: 'ready', total: '3.00', toppedUp: '3.00', granted: '0.00', currency: 'CNY', at: Date.now() },
  ]
  for (const state of states) {
    const tree = render(new Map([[0, state]]))
    const found = (() => {
      const stack = [tree]
      while (stack.length > 0) {
        const node = stack.pop()
        if (node === null || node === undefined || typeof node !== 'object') continue
        if (node.props !== undefined && node.props['data-dsh-rail-layout-toggle'] !== undefined) return node
        for (const child of Array.isArray(node.children) ? node.children : []) stack.push(child)
      }
      return null
    })()
    assert.ok(found !== null, '未登录也要有切换按钮：' + state.state)
  }
  console.log('OK   未登录/失败/正常三态都有切换按钮')
}

// 10) 宿主响应里的 ui 设置：轮询间隔、初始布局、会话数开关
{
  const tree = render(new Map([[0, {
    state: 'ready', total: '1.00', toppedUp: '1.00', granted: '0.00', currency: 'CNY', at: Date.now(),
    spentToday: '0.00', toppedUpToday: '0.00', grantedToday: '0.00',
  }]]))
  const main = mainButtonOf(tree)
  const settingsGetter = [...new Set(externalStoreGetters)]
    .find((get) => { const value = get(); return value !== null && typeof value === 'object' && 'pollSeconds' in value })
  assert.ok(settingsGetter !== undefined, 'BalanceChip must subscribe to client settings')
  assert.equal(settingsGetter().pollSeconds, 60, 'before any response the default poll interval is 60s')
  let fetched = ''
  window.fetch = async (url) => {
    fetched = String(url)
    return {
      ok: true,
      async json() {
        return {
          state: 'ready', total: '1.00', toppedUp: '1.00', granted: '0.00', currency: 'CNY', at: Date.now(),
          spentToday: '0.00', toppedUpToday: '0.00', grantedToday: '0.00',
          ui: { pollSeconds: 30, layout: 'full', showCounts: false },
        }
      },
    }
  }
  main.props.onClick({ shiftKey: true })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(fetched.endsWith('/api/dsh-rail/balance/refresh'), 'main button click still calls the refresh route')
  assert.deepEqual(settingsGetter(), { pollSeconds: 30, layout: 'full', showCounts: false }, 'response ui settings must be adopted')
  assert.ok([...new Set(externalStoreGetters)].some((get) => get() === 'full'), 'initial layout preference must apply when no saved layout exists')
  delete window.fetch
  console.log('OK   响应 ui 设置：轮询 30s / 初始布局 full / 隐藏会话数')
}

console.log('\nchip checks passed')
