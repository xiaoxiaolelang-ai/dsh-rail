/**
 * 一次性冒烟检查（不属于插件本体）：用假 ctx 跑一遍 Host 半边，
 * 确认两条路由注册成功、账号优先/Key 兜底的链路按预期返回。
 */
import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import pathMod from 'node:path'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 整个测试跑在临时 DSH_HOME 里：不读真实账本、不写真实基准文件
const TEST_HOME = mkdtempSync(pathMod.join(tmpdir(), 'dsh-rail-home-'))
process.env.DSH_HOME = TEST_HOME

const here = path.dirname(fileURLToPath(import.meta.url))
const { apply, inject, Config, resolveUiSettings } = await import('file://' + path.join(here, 'index.js').replace(/\\/g, '/'))

assert.deepEqual(inject, ['connection'], 'host inject should declare connection')

const routes = new Map()
function makeCtx(services) {
  return {
    get: (name) => services[name],
    effect: (factory) => {
      const dispose = factory()
      return dispose
    },
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
  }
}

// --- 1. 既没登录也没有 Key ---
apply(makeCtx({}))
assert.equal(routes.size, 2, 'both routes registered (balance / refresh)')
const first = await routes.get('/api/dsh-rail/balance').fetch(new Request('http://x/api/dsh-rail/balance'))
const firstBody = await first.json()
assert.equal(firstBody.state, 'signed-out', 'no account and no key reports signed-out')
console.log('OK   route registered, signed-out path:', JSON.stringify(firstBody))

// --- 2. 账号已登录：总额 = 充值 + 赠金 ---
const account = {
  getState: async () => ({ status: 'credential-stored' }),
  getBalance: async (client) => {
    assert.equal(typeof client.version, 'string')
    assert.equal(typeof client.timezoneOffsetSeconds, 'number')
    return {
      status: 'ready',
      value: [{ currency: 'CNY', balance: '12.34' }],
      bonusWallets: [{ currency: 'CNY', balance: '1.66' }],
    }
  },
}
routes.clear()
apply(makeCtx({ deepseekAccount: account }))
const second = await routes.get('/api/dsh-rail/balance/refresh').fetch(
  new Request('http://x/api/dsh-rail/balance/refresh', { method: 'POST' }),
)
const secondBody = await second.json()
assert.equal(secondBody.state, 'ready')
assert.equal(secondBody.total, '14.00')
assert.equal(secondBody.toppedUp, '12.34')
assert.equal(secondBody.granted, '1.66')
assert.equal(secondBody.source, 'account')
console.log('OK   account path total:', secondBody.total, 'source:', secondBody.source)

// --- 3. 账号查询失败但没 Key：如实回报失败，不编数字 ---
routes.clear()
apply(makeCtx({ deepseekAccount: { getState: async () => ({ status: 'credential-stored' }), getBalance: async () => ({ status: 'failed' }) } }))
const third = await routes.get('/api/dsh-rail/balance/refresh').fetch(
  new Request('http://x/api/dsh-rail/balance/refresh', { method: 'POST' }),
)
const thirdBody = await third.json()
assert.equal(thirdBody.state, 'error')
assert.ok(typeof thirdBody.message === 'string' && thirdBody.message.length > 0)
console.log('OK   failed upstream reported as:', thirdBody.message)

// --- 4. 今日消费 / 今日充值 / 今日赠金：分钱包累计 ---
// 前面几节已经用别的钱包拆分初始化过模块级状态，这里换一个全新的模块实例 +
// 删掉落盘文件，保证从"干净的一天"开始测。
rmSync(pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json'), { force: true })
const spendMod = await import('file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?spend=' + Date.now())
const applySpend = (ctx) => spendMod.apply(ctx)
let liveTotal = '14.00'
let liveBonus = '0.00'
const mutable = {
  getState: async () => ({
    status: 'credential-stored',
    links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
  }),
  getBalance: async () => ({
    status: 'ready',
    value: [{ currency: 'CNY', balance: liveTotal }],
    bonusWallets: [{ currency: 'CNY', balance: liveBonus }],
  }),
}
routes.clear()
applySpend(makeCtx({ deepseekAccount: mutable }))
async function readOnce() {
  const res = await routes.get('/api/dsh-rail/balance/refresh').fetch(new Request('http://x', { method: 'POST' }))
  return res.json()
}
const r1 = await readOnce()
assert.equal(r1.spentToday, '0.00', 'first reading sets the baseline, nothing spent yet')
assert.equal(r1.topUpUrl, 'https://platform.deepseek.com/top_up', 'the host top-up url must reach the client')
console.log('OK   充值地址透传:', r1.topUpUrl)
liveTotal = '12.50'
const r2 = await readOnce()
assert.equal(r2.spentToday, '1.50', 'a drop accumulates into today\'s spend')
liveTotal = '22.50'
const r3 = await readOnce()
assert.equal(r3.spentToday, '1.50', 'a top-up must NOT turn the spend negative')
assert.equal(r3.toppedUpToday, '10.00', 'a 10 yuan top-up must show as exactly 10.00')
liveTotal = '20.50'
const r4 = await readOnce()
assert.equal(r4.spentToday, '3.50', 'spending after a top-up keeps accumulating')
assert.equal(r4.toppedUpToday, '10.00', 'topped-up total stays')
liveBonus = '5.00'
const r5 = await readOnce()
assert.equal(r5.spentToday, '3.50', 'a grant must not be counted as spend')
assert.equal(r5.grantedToday, '5.00', 'a grant is recorded separately')
assert.equal(r5.toppedUpToday, '10.00', 'a grant must not disturb the top-up total')
console.log('OK   分钱包累计: 消费', r1.spentToday, '->', r2.spentToday, '->', r4.spentToday, '| 充值 +' + r3.toppedUpToday, '| 赠金 +' + r5.grantedToday)

// --- 5. 跨进程：基准落盘后，新进程仍能算出同一天的净变化 ---
{
  const home = mkdtempSync(pathMod.join(tmpdir(), 'dsh-rail-'))
  mkdirSync(pathMod.join(home, 'dsh-rail'), { recursive: true })
  const now = new Date()
  const key = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate()
  writeFileSync(pathMod.join(home, 'dsh-rail', 'day-spend.json'), JSON.stringify({ key, upBase: 20, grBase: 0, spent: 0, upSum: 0, grSum: 0 }))
  const script = `const m = await import(${JSON.stringify('file://' + pathMod.join(here, 'index.js').replace(/\\\\/g, '/'))}); const v = { total: '18.00', toppedUp: '18.00', granted: '0.00' }; m.stampDaySpend(v); process.stdout.write(String(v.spentToday ?? ''))`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, DSH_HOME: home },
    encoding: 'utf8',
  })
  assert.equal(out.trim(), '2.00', 'a fresh process must reuse the persisted day baseline')
  console.log('OK   跨进程读回落盘基准: 20.00 - 18.00 = ' + out.trim())
}

// --- 6. 账本路径已移除：即使放一份 usage-ledger.json，也不再被读取 ---
{
  const { stampDaySpend } = await import('file://' + path.join(here, 'index.js').replace(/\\/g, '/'))
  const now = new Date()
  const pad = (v) => String(v).padStart(2, '0')
  const key = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate()
  mkdirSync(pathMod.join(TEST_HOME, 'dsh-usage'), { recursive: true })
  writeFileSync(pathMod.join(TEST_HOME, 'dsh-usage', 'usage-ledger.json'), JSON.stringify({
    version: 1,
    days: { [key]: { 'deepseek-official': { 'deepseek-flash': { cost: 1.25 } } } },
  }))
  const value = { total: '10.00', toppedUp: '10.00', granted: '0.00' }
  stampDaySpend(value)
  assert.equal(value.spentSource, undefined, '账本字段已移除，不应再出现')
  assert.notEqual(value.spentToday, '1.25', '账本里的 1.25 不得再被采用')
  assert.ok(Number.isFinite(Number(value.spentToday)), '今日必须仍是数字')
  assert.ok(Number.isFinite(Number(value.totalSpent)), '累计必须仍是数字')
  assert.equal(typeof value.totalSince, 'string', '必须带累计起始日')
  console.log('OK   账本不再参与: 今日 ' + value.spentToday + ' / 累计 ' + value.totalSpent)
}

// --- 7. 累计消费：v2 迁移不能重复计数，跨天要把昨日并入 ---
{
  const pad = (v) => String(v).padStart(2, '0')
  const dayKey = (d) => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
  const today = new Date()
  const todayKey = dayKey(today)
  const yesterdayKey = dayKey(new Date(today.getTime() - 86400000))
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  mkdirSync(pathMod.join(TEST_HOME, 'dsh-rail'), { recursive: true })
  // 每个用例都重新 import 一次（带版本参数），拿到干净的模块内状态
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\\\/g, '/') + '?case=' + tag
    return (await import(url)).stampDaySpend
  }

  writeFileSync(statePath, JSON.stringify({ v: 2, key: todayKey, upBase: 10, grBase: 0, spent: 1, upSum: 0, grSum: 0 }))
  {
    const stamp = await fresh('7a')
    const value = { total: '10.00', toppedUp: '10.00', granted: '0.00' }
    stamp(value)
    assert.equal(value.spentToday, '1.00', 'v2 当日消费保持 1.00')
    assert.equal(value.totalSpent, '1.00', 'v2 迁移后累计必须仍是 1.00（旧实现是 2.00）')
    assert.equal(value.totalHasHistory, false, '迁移当天没有完整历史日期')
    console.log('OK   v2 迁移不重复计数: 今日 ' + value.spentToday + ' / 累计 ' + value.totalSpent)
  }

  writeFileSync(statePath, JSON.stringify({
    v: 3, key: todayKey, upBase: 10, grBase: 0, spent: 0.5, upSum: 0, grSum: 0, totalSpent: 3, since: yesterdayKey,
  }))
  {
    const stamp = await fresh('7b')
    const value = { total: '10.00', toppedUp: '10.00', granted: '0.00' }
    stamp(value)
    assert.equal(value.spentToday, '0.50', '今日消费保持 0.50')
    assert.equal(value.totalSpent, '3.50', '累计 = 3.00 历史 + 0.50 今日')
    assert.equal(value.totalHasHistory, true, '有历史日期时必须为 true')
    assert.equal(value.totalSince, yesterdayKey, '起始日沿用历史')
    console.log('OK   v3 累计 = 历史 + 今日: ' + value.totalSpent + '（起始 ' + value.totalSince + '）')
  }

  writeFileSync(statePath, JSON.stringify({
    v: 3, key: yesterdayKey, upBase: 10, grBase: 0, spent: 2, upSum: 0, grSum: 0, totalSpent: 1, since: yesterdayKey,
  }))
  {
    const stamp = await fresh('7c')
    const value = { total: '10.00', toppedUp: '10.00', granted: '0.00' }
    stamp(value)
    assert.equal(value.spentToday, '0.00', '新的一天从 0 开始')
    assert.equal(value.totalSpent, '3.00', '累计 = 1.00 历史 + 2.00 昨日')
    assert.equal(value.totalHasHistory, true, '跨天后即算有历史')
    console.log('OK   跨天合并: 累计 ' + value.totalSpent + ' / 今日 ' + value.spentToday)
  }
}

// --- 8. 金额精度：反复相减不能攒出浮点尾巴 ---
{
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  rmSync(statePath, { force: true })
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?money=' + tag
    return (await import(url)).stampDaySpend
  }
  const stamp = await fresh('8')
  const a = { total: '10.00', toppedUp: '10.00', granted: '0.00', currency: 'CNY' }
  stamp(a)
  const b = { total: '9.90', toppedUp: '9.90', granted: '0.00', currency: 'CNY' }
  stamp(b)
  const c = { total: '9.70', toppedUp: '9.70', granted: '0.00', currency: 'CNY' }
  stamp(c)
  assert.equal(c.spentToday, '0.30', '0.10 + 0.20 必须正好是 0.30')
  assert.ok(!c.spentToday.includes('999'), '不能出现浮点尾巴')
  assert.equal(c.totalSpent, '0.30', '累计同样精确')
  console.log('OK   精度: 0.10 + 0.20 = ' + c.spentToday)
}

// --- 9. 币种切换：差值不可比，必须重开窗口 ---
{
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  rmSync(statePath, { force: true })
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?cur=' + tag
    return (await import(url)).stampDaySpend
  }
  const stamp = await fresh('9')
  const cny1 = { total: '20.00', toppedUp: '20.00', granted: '0.00', currency: 'CNY' }
  stamp(cny1)
  const cny2 = { total: '18.00', toppedUp: '18.00', granted: '0.00', currency: 'CNY' }
  stamp(cny2)
  assert.equal(cny2.spentToday, '2.00', 'CNY 窗口内正常累计')
  const usd1 = { total: '5.00', toppedUp: '5.00', granted: '0.00', currency: 'USD' }
  stamp(usd1)
  assert.equal(usd1.spentToday, '0.00', '换币种后今日必须归零，不能把 18.00-5.00 当消费')
  assert.equal(usd1.currency, 'USD', '对外要带出当前币种')
  const usd2 = { total: '4.50', toppedUp: '4.50', granted: '0.00', currency: 'USD' }
  stamp(usd2)
  assert.equal(usd2.spentToday, '0.50', '新币种窗口内重新开始累计')
  console.log('OK   币种切换: CNY 2.00 -> USD 重开 -> 0.50')
}

// --- 9b. 累计按币种分桶：切到 USD 不能把 CNY 的历史算进来 ---
{
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  rmSync(statePath, { force: true })
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?bucket=' + tag
    return (await import(url)).stampDaySpend
  }
  const stamp = await fresh('9b')
  const cny1 = { total: '20.00', toppedUp: '20.00', granted: '0.00', currency: 'CNY' }
  stamp(cny1)
  const cny2 = { total: '15.00', toppedUp: '15.00', granted: '0.00', currency: 'CNY' }
  stamp(cny2)
  assert.equal(cny2.totalSpent, '5.00', 'CNY 累计应为 5.00')
  const usd1 = { total: '3.00', toppedUp: '3.00', granted: '0.00', currency: 'USD' }
  stamp(usd1)
  assert.equal(usd1.totalSpent, '0.00', '刚换到 USD：累计只算 USD 的桶，不能是 5.00')
  const usd2 = { total: '2.00', toppedUp: '2.00', granted: '0.00', currency: 'USD' }
  stamp(usd2)
  assert.equal(usd2.totalSpent, '1.00', 'USD 累计只含 USD 的 1.00')
  const back = { total: '11.00', toppedUp: '11.00', granted: '0.00', currency: 'CNY' }
  stamp(back)
  /* 切回 CNY 会重开窗口（不同币种的余额不可比），所以今天从 0 起算；
     累计只取 CNY 桶里的 5.00 —— 关键是不能把 USD 的 1.00 加进来。 */
  assert.equal(back.totalSpent, '5.00', '切回 CNY：累计只含 CNY 的 5.00，不含 USD')
  assert.equal(back.spentToday, '0.00', '切回 CNY 会重开当日窗口，不把跨币种差值当消费')
  /* 另一个易错点：刚切到新币种时，该币种其实只有今天，不该显示“累计”。 */
  const usdFirst = { total: '2.90', toppedUp: '2.90', granted: '0.00', currency: 'USD' }
  stamp(usdFirst)
  assert.equal(usdFirst.totalHasHistory, false, '换到 USD 的当天：USD 桶还没有历史，不应显示 Σ')
  console.log('OK   累计按币种分桶: CNY 5.00 / USD 1.00 / 切回 CNY 只取 5.00')
}

// --- 10. 赠金减少：计入消费，但单独标注构成 ---
{
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  rmSync(statePath, { force: true })
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?grant=' + tag
    return (await import(url)).stampDaySpend
  }
  const stamp = await fresh('10')
  const g1 = { total: '15.00', toppedUp: '10.00', granted: '5.00', currency: 'CNY' }
  stamp(g1)
  const g2 = { total: '13.00', toppedUp: '10.00', granted: '3.00', currency: 'CNY' }
  stamp(g2)
  assert.equal(g2.spentToday, '2.00', '赠金减少 2.00 计入消费')
  assert.equal(g2.grantedSpentToday, '2.00', '同时要说明其中 2.00 来自赠金')
  assert.equal(g2.topUpToday ?? g2.toppedUpToday, '0.00', '充值额不受影响')
  console.log('OK   赠金构成: 消费 ' + g2.spentToday + '（其中赠金 ' + g2.grantedSpentToday + '）')
}

// --- 11. 漂移检测：平台总额与两项之和对不上时要标记 ---
{
  const statePath = pathMod.join(TEST_HOME, 'dsh-rail', 'day-spend.json')
  rmSync(statePath, { force: true })
  const fresh = async (tag) => {
    const url = 'file://' + path.join(here, 'index.js').replace(/\\/g, '/') + '?drift=' + tag
    return (await import(url)).stampDaySpend
  }
  const stamp = await fresh('11')
  const ok = { total: '15.00', toppedUp: '10.00', granted: '5.00', currency: 'CNY' }
  stamp(ok)
  assert.equal(ok.drift, '0.00', '两项之和等于总额时不该报漂移')
  const bad = { total: '14.00', toppedUp: '10.00', granted: '5.00', currency: 'CNY' }
  stamp(bad)
  assert.equal(bad.drift, '-1.00', '总额比两项之和少 1.00 必须被标记出来')
  console.log('OK   漂移检测: 报告 drift ' + bad.drift)
}

// --- 12. 旧文件里的浮点尾巴：恢复时就必须归整 ---
{
  const statePath = pathMod.join(TEST_HOME, "dsh-rail", "day-spend.json")
  rmSync(statePath, { force: true })
  const d = new Date()
  const key = d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate()
  mkdirSync(pathMod.join(TEST_HOME, "dsh-rail"), { recursive: true })
  writeFileSync(statePath, JSON.stringify({
    v: 3, key, upBase: 19.73, grBase: 0, spent: 2.4600000000000013,
    upSum: 20, grSum: 0, totalSpent: 30.729999999999997, since: "2026-11-9",
  }))
  const url = "file://" + path.join(here, "index.js").replace(/\\\\/g, "/") + "?clean=" + Date.now()
  const { stampDaySpend } = await import(url)
  const value = { total: "19.73", toppedUp: "19.73", granted: "0.00", currency: "CNY" }
  stampDaySpend(value)
  const saved = JSON.parse(readFileSync(statePath, "utf8"))
  assert.equal(saved.spent, 2.46, "恢复旧值后必须归整到分")
  assert.equal(saved.totalSpent, 30.73, "累计同样要归整")
  assert.equal(saved.v, 5, "写回时升级到 v5（累计按币种分桶）")
  assert.ok(saved.totals !== null && typeof saved.totals === "object", "必须写出按币种分桶的累计")
  assert.ok(saved.sinceOf !== null && typeof saved.sinceOf === "object", "必须写出每币种的起始日")
  assert.equal(saved.currency, "CNY", "认领币种")
  console.log("OK   旧浮点尾巴清理: spent " + saved.spent + " / 累计 " + saved.totalSpent)
}

// --- 13. 配置：schema 默认值、非法值拦截，以及响应里带出 ui 设置 ---
{
  assert.deepEqual(Config({}), { pollSeconds: 60, layout: 'rail', showCounts: true }, 'Config defaults')
  assert.throws(() => Config({ pollSeconds: 5 }), 'pollSeconds below 15 must be rejected')
  assert.deepEqual(resolveUiSettings({ pollSeconds: 99999, layout: 'nope', showCounts: false }), {
    pollSeconds: 3600,
    layout: 'rail',
    showCounts: false,
  })
  routes.clear()
  apply(makeCtx({}), { pollSeconds: 30, layout: 'full', showCounts: false })
  const res = await routes.get('/api/dsh-rail/balance').fetch(new Request('http://x/api/dsh-rail/balance'))
  const body = await res.json()
  assert.deepEqual(body.ui, { pollSeconds: 30, layout: 'full', showCounts: false }, 'balance responses carry ui settings')
  console.log('OK   Config 校验 + 余额响应下发 ui 设置')
}

console.log('host smoke done')
