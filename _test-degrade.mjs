/**
 * 退化路径自检：宿主不再提供拖拽指示器类名时仍能正常出样式；
 * 工作区竖线、工作区间横线、会话发丝线和选中/焦点强调条都已不再绘制。
 */
import fs from 'node:fs'
import assert from 'node:assert'

const source = fs.readFileSync('client.js', 'utf8')
const SHEETS = {
  '@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css':
    '.wtg9ga_root{}.wtg9ga_collapsed{}.wtg9ga_logoRow{}.wtg9ga_newSession{}.wtg9ga_panelList{}.wtg9ga_panelRow{}.wtg9ga_panelTitle{}.wtg9ga_regionArea{}.wtg9ga_footArea{}.wtg9ga_footerActions{}',
  // 注意：这里故意不给 workspaceDropBefore / workspaceDropAfter
  '@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css':
    '.GAkraW_root{}.GAkraW_groupSection{}.GAkraW_flatList{}',
  // 同样不给 dropBefore / dropAfter
  '@deepseek-ai/dsh-client-ui-workspace/Rows.module.css':
    '.wnFoaW_sessionRow{}.wnFoaW_selected{}.wnFoaW_projectRow{}.wnFoaW_slot{}',
}

const React = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useCallback: (fn) => fn,
}
let captured = null
const tags = []
const htmlAttrs = new Map()
globalThis.MutationObserver = class { observe() {} disconnect() {} }
globalThis.window = { __ModuleLoader__: { load: (e) => { captured = e } }, setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {}, addEventListener: () => {}, removeEventListener: () => {} }
globalThis.document = {
  head: { appendChild: (t) => tags.push(t) },
  querySelector: (sel) => {
    const m = sel.match(/data-plugin-css="(.+)"\]$/)
    if (!m) return null
    return SHEETS[m[1]] === undefined ? null : { textContent: SHEETS[m[1]] }
  },
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  addEventListener: () => {}, removeEventListener: () => {}, hidden: false,
  documentElement: {
    setAttribute: (key, value) => htmlAttrs.set(key, String(value)),
    removeAttribute: (key) => htmlAttrs.delete(key),
    hasAttribute: (key) => htmlAttrs.has(key),
  },
  body: {},
}
new Function('window', 'document', source)(globalThis.window, globalThis.document)

const components = {}
const ctx = {
  get: () => undefined,
  effect: (fn) => fn(),
  locale: { register: () => () => {}, bind: () => (k) => k },
  slots: { inject: (_k, cb) => cb(), register: (o, c) => { components[o.id ?? o.name ?? o.key] = c; return () => {} } },
}
captured.factory((id) => { if (id === 'react') return React; throw new Error(id) }).apply(ctx)

const css = tags.map((t) => t.textContent).join('\n')
assert.ok(css.length > 1000, 'css emitted')
assert.ok(!css.includes('.wnFoaW_sessionRow.wnFoaW_selected::before'), '选中强调条不再绘制')
assert.ok(!css.includes(':focus-within::before'), '键盘焦点强调条不再绘制')
assert.ok(!css.includes('.GAkraW_groupSection + .GAkraW_groupSection::after'), '工作区间横线不再绘制')
assert.ok(!css.includes('.GAkraW_groupSection::before'), '工作区竖线不再绘制')
assert.ok(!css.includes('.wnFoaW_sessionRow::after'), '会话间发丝线不再绘制')
assert.ok(!css.includes('workspaceDropBefore'), '没有凭空编出守卫类名')
assert.ok(!css.includes('dropBefore'), '没有凭空编出守卫类名')
assert.ok(String(htmlAttrs.get('data-dsh-rail-degraded') ?? '').includes('rows:'),
  '关键类名缺失时必须把降级信息挂到 <html data-dsh-rail-degraded>')
assert.ok(String(htmlAttrs.get('data-dsh-rail-degraded') ?? '').includes('title'),
  '诊断属性要指出缺失的是 title')
console.log('OK  退化路径：无拖拽类名时仍正常；竖线、横线、发丝线与选中/焦点强调条均已移除')
console.log('OK  诊断：缺失关键类名时 data-dsh-rail-degraded 标出缺失项')
console.log('OK  未凭空引用未知类名')
console.log('\ndegrade checks passed')
