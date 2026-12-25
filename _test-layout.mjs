/**
 * 布局切换自检：图标栏 ⇄ 完整侧栏。
 *
 * 验证的是"行为"，不是"有这段字符串"：
 *   1. 默认（rail）注入窄轨网格
 *   2. 切到 full 后，注入的样式被清空（宿主回到原样）
 *   3. 选择被写进 localStorage，重开仍是 full
 *   4. 切换按钮本身可渲染，点击后切换模式，且 aria-label 跟随状态
 */
import fs from 'node:fs'
import assert from 'node:assert'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(join(here, 'client.js'), 'utf8')

const SHEETS = {
  '@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css':
    '.wtg9ga_root{}.wtg9ga_collapsed{}.wtg9ga_logoRow{}.wtg9ga_newSession{}.wtg9ga_panelList{}.wtg9ga_panelRow{}.wtg9ga_panelEntry{}.wtg9ga_panelEntryActive{}.wtg9ga_panelEntryWide{}.wtg9ga_panelTitle{}.wtg9ga_regionArea{}.wtg9ga_footArea{}.wtg9ga_footerActions{}.wtg9ga_scrollArea{}.wtg9ga_panelActive{}',
  '@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css':
    '.GAkraW_root{}.GAkraW_groupSection{}.GAkraW_flatList{}.GAkraW_workspaceDropBefore{}.GAkraW_workspaceDropAfter{}',
  '@deepseek-ai/dsh-client-ui-workspace/Rows.module.css':
    '.wnFoaW_sessionRow{}.wnFoaW_title{}.wnFoaW_selected{}.wnFoaW_projectRow{}.wnFoaW_slot{}.wnFoaW_dropBefore{}.wnFoaW_dropAfter{}.wnFoaW_rowQuickActions{}.wnFoaW_pinIndicator{}',
}

const store = new Map()
let styleTag = null
let captured = null

const documentKeyListeners = []
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { captured = entry } },
  setInterval: () => 0,
  clearInterval: () => {},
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
globalThis.MutationObserver = class { observe() {} disconnect() {} }
globalThis.document = {
  body: {},
  head: { appendChild: (tag) => { styleTag = tag } },
  createElement: () => ({ dataset: {}, textContent: '', remove() {}, style: { setProperty() {} } }),
  querySelector: (selector) => {
    const css = selector.match(/data-plugin-css="(.+)"\]$/)
    if (css !== null) return SHEETS[css[1]] === undefined ? null : { textContent: SHEETS[css[1]] }
    if (selector.startsWith('style[data-dsh-rail')) return styleTag
    return null
  },
  addEventListener: (type, fn) => { if (type === 'keydown') documentKeyListeners.push(fn) },
  removeEventListener: (type, fn) => {
    if (type !== 'keydown') return
    const index = documentKeyListeners.indexOf(fn)
    if (index >= 0) documentKeyListeners.splice(index, 1)
  },
  hidden: false,
}

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useRef: (value) => ({ current: value ?? null }),
  useMemo: (fn) => fn(),
  useEffect: (fn) => { fn() },
  useCallback: (fn) => fn,
  useSyncExternalStore: (_subscribe, get) => get(),
}
globalThis.React = React

new Function('window', 'document', 'React', source)(globalThis.window, globalThis.document, React)

const components = {}
const ctx = {
  get: () => undefined,
  effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: {
    inject: (_key, cb) => { cb() },
    register: (options, component) => { components[options.id ?? options.name] = component; return () => {} },
  },
}
captured.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id) }).apply(ctx)

const Chip = components['dsh-rail-balance']
assert.equal(typeof Chip, 'function', '余额条必须注册')
assert.equal(components['dsh-rail-layout'], undefined, '不应再有独立的切换按钮注册位（它在完整模式下会消失）')

/* 在余额条子树里找切换按钮；抓不到就是没渲染 */
const findToggle = (node) => {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (node.props !== undefined && node.props['data-dsh-rail-layout-toggle'] !== undefined) return node
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const hit = findToggle(child)
    if (hit !== null) return hit
  }
  return null
}
const renderToggle = () => {
  const tree = Chip()
  const toggle = findToggle(tree)
  assert.ok(toggle !== null, '切换按钮必须渲染在余额条里（两种布局下都可见）')
  return toggle
}

/* 1) 默认 rail：样式里应该有窄轨网格 */
assert.ok(styleTag !== null, '必须注入了样式表')
const railCss = styleTag.textContent
assert.ok(railCss.includes('grid-template-columns: 40px'), '默认应注入窄轨网格')
console.log('OK   默认：图标栏（注入 40px 网格）')

/* 2) 按钮状态：当前 rail → 点击后应变 full */
const buttonRail = renderToggle()
assert.equal(buttonRail.props['data-dsh-rail-layout-toggle'], 'rail', '按钮应反映当前模式')
assert.equal(buttonRail.props['aria-label'], '切换到完整侧栏', 'rail 下应提示“切到完整侧栏”')
let stopped = 0
buttonRail.props.onClick({ stopPropagation: () => { stopped += 1 }, preventDefault: () => {} })
assert.equal(stopped, 1, '切换按钮必须阻止冒泡，否则会顺手打开充值页')
assert.equal(store.get('dsh-rail:layout'), 'full', '切换后必须写入 localStorage')
/* full：宿主覆盖类规则必须消失，但我们自己的组件样式要留着 */
assert.ok(!styleTag.textContent.includes('grid-template-columns: 40px'), 'full 下不应再有窄轨网格')
assert.ok(!styleTag.textContent.includes('rowQuickActions'), 'full 下不应再隐藏宿主按钮')
assert.ok(styleTag.textContent.includes('[data-dsh-rail-balance]'), 'full 下余额条样式必须保留')
assert.ok(styleTag.textContent.includes('[data-dsh-rail-layout-toggle]'), 'full 下切换按钮样式必须保留')
/* 余额条现在两种模式都是整行宽：切换按钮就在它内部，不会再被挤出可视区；
   要求两种模式的 CSS **一致地**包含这条，避免切换时宽度跳动。 */
assert.ok(/\[data-dsh-rail-balance\][\s\S]{0,200}?flex: 0 0 100%/.test(styleTag.textContent), 'full 下余额条也应独占整行（与图标栏一致）')
console.log('OK   切到完整侧栏：宿主覆盖消失、自身样式保留、选择已持久化')

/* 3) 按钮文案跟随模式 */
const buttonFull = renderToggle()
assert.equal(buttonFull.props['data-dsh-rail-layout-toggle'], 'full', '按钮应改为 full')
assert.equal(buttonFull.props['aria-label'], '切换为图标栏', 'full 下应提示“切回图标栏”')
buttonFull.props.onClick({ stopPropagation: () => {}, preventDefault: () => {} })
assert.ok(styleTag.textContent.includes('grid-template-columns: 40px'), '切回 rail 后必须重新注入窄轨网格')
console.log('OK   切回图标栏：网格重新注入')

/* 4) 切换按钮是原生 <button>：键盘 Enter/Space 由浏览器转成 click，不再手写 onKeyDown */
{
  const toggle = renderToggle()
  assert.equal(toggle.type, 'button', '切换控件必须是原生 button')
  assert.equal(toggle.props.type, 'button')
  assert.equal(toggle.props.role, undefined, '原生 button 不应再叠 role=button')
  assert.equal(toggle.props.tabIndex, undefined, '原生 button 自带 tabindex，不应再写 tabIndex')
  assert.equal(toggle.props.onKeyDown, undefined, '不要手写键盘处理，避免与原生 click 重复触发')
  let prevented = 0
  let stopped = 0
  toggle.props.onClick({ stopPropagation: () => { stopped += 1 }, preventDefault: () => { prevented += 1 } })
  assert.ok(prevented >= 1 && stopped >= 1, 'click 必须拦住默认行为和冒泡')
  assert.ok(styleTag.textContent !== '' , '切换后样式应重新生成')
  console.log('OK   切换按钮：原生 button 可点击且不冒泡')
}

/* 5) 逃生口：Alt+Shift+L（按钮被布局藏起来时也能切回去） */
{
  const before = styleTag.textContent.includes('grid-template-columns: 40px')
  assert.ok(documentKeyListeners.length > 0, '必须注册了 Alt+Shift+L 的文档级监听')
  let prevented = 0
  for (const fn of documentKeyListeners) {
    fn({ key: 'L', altKey: true, shiftKey: true, preventDefault: () => { prevented += 1 } })
  }
  assert.ok(prevented >= 1, '快捷键必须拦截默认行为')
  const after = styleTag.textContent.includes('grid-template-columns: 40px')
  assert.notEqual(before, after, 'Alt+Shift+L 必须真的切换布局')
  console.log('OK   Alt+Shift+L：两种模式可互相切回')
}

console.log('\nlayout toggle checks passed')
