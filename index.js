/**
 * 窄轨（dsh-rail）— Host 半边。
 *
 * 为什么需要 Host：凭据只在 Host 侧，浏览器拿不到 API Key，也调不到
 * `deepseekAccount`。所以余额在这里读，再通过 `connection` 的精确 fetch 路由
 * 交给 Client 半边渲染。路由本身已经在 connection 的信任与浏览器鉴权之后，
 * handler 不必再判一次。
 *
 * 取数优先级：内置 DeepSeek 账号（已登录即可，无需 Key）→ 环境变量/凭据里的 API Key。
 * 两条都拿不到时如实回报状态，不编造数字。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import z from '@deepseek-ai/schemastery'

const BALANCE_PATH = '/api/dsh-rail/balance'
const REFRESH_PATH = '/api/dsh-rail/balance/refresh'
/** 余额变化很慢；30 秒内复用上一次结果，避免连点刷新把上游打爆。 */
const CACHE_MS = 30_000
const API_KEY_REF = 'DEEPSEEK_API_KEY'
const API_URL = 'https://api.deepseek.com/user/balance'
const VERSION = '0.7.1'

export const inject = ['connection']

/** 可以随余额响应一起下发给客户端的界面设置。 */
export const Config = z.object({
  pollSeconds: z.number().min(15).max(3600).step(1).default(60)
    .description('Auto-refresh interval for the balance line, in seconds (15-3600).'),
  layout: z.union(['rail', 'full']).default('rail')
    .description('Initial sidebar layout when this browser has no saved layout choice.'),
  showCounts: z.boolean().default(true)
    .description('Show the number of sessions beside each workspace.'),
})

/** 不依赖 Schemastery 的调用方式也能安全兜底（测试、旧 loader）。 */
export function resolveUiSettings(config) {
  const rawPoll = Number(config?.pollSeconds)
  const pollSeconds = Number.isFinite(rawPoll) ? Math.min(3600, Math.max(15, Math.round(rawPoll))) : 60
  return {
    pollSeconds,
    layout: config?.layout === 'full' ? 'full' : 'rail',
    showCounts: config?.showCounts !== false,
  }
}

/**
 * 当天余额的基准值：当天第一次读数即为"今天开始时的余额"。
 * 正数差 = 今天花掉的钱；负数 = 今天有充值或赠金。
 * 基准会落到 DSH_HOME/dsh-rail/day-spend.json，所以重启当天仍然是同一个基准；
 * 跨天自动换新（日期键不同就重取）。
 */
/** 金额只保留两位小数：余额差值反复相加会攒出 1.3199999999999998 这种尾数，
 *  显示时被 toFixed 盖住，但累计会慢慢偏。所有写入都先归整到分。 */
const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100

const dayState = {
  key: '',
  upBase: null,
  grBase: null,
  spent: 0,
  upSum: 0,
  grSum: 0,
  /** 已完成日期的消费合计（**当前币种**）；展示时再叠加今天的 spent。 */
  totalSpent: 0,
  /** 累计从哪一天开始记（本地日期键），用来在悬浮说明里标注口径。 */
  since: '',
  /**
   * 按币种分桶的历史累计。CNY 与 USD 的数字不能相加——混在一起再挂个符号
   * 会得出"¥30.73 + $2.00 = 32.73"这种没有意义的数。这里各记各的。
   */
  totals: {},
  /** 每个币种的累计起始日：切换币种不该把另一币种的起始日抹掉。 */
  sinceOf: {},
  /** 记账币种：币种变了，差值就不可比，必须重开窗口。 */
  currency: '',
  /** 今日消费里有多少来自赠金（含过期），用来解释"消费"的构成。 */
  grantedSpent: 0,
  /** 平台返回的总额与两项之和的差；非 0 说明口径变了或账单有第三方变动。 */
  drift: 0,
}

/** 基准落在 DSH_HOME 下的插件私有目录里：DSH 重启后"今日花费"仍然成立。 */
function stateFile() {
  const home = process.env.DSH_HOME === undefined || process.env.DSH_HOME === '' ? join(homedir(), '.dsh') : process.env.DSH_HOME
  return join(home, 'dsh-rail', 'day-spend.json')
}

/** 把可能缺失/含脏值的按币种累计整理成干净的对象。 */
function normalizeTotals(raw, legacyCurrency, legacyTotal) {
  const out = {}
  if (raw !== null && typeof raw === 'object') {
    for (const [currency, amount] of Object.entries(raw)) {
      const value = Number(amount)
      if (currency !== '' && Number.isFinite(value) && value >= 0) out[currency] = round2(value)
    }
  }
  if (Object.keys(out).length === 0 && Number.isFinite(Number(legacyTotal))) {
    const currency = typeof legacyCurrency === 'string' && legacyCurrency !== '' ? legacyCurrency : 'CNY'
    const value = Number(legacyTotal)
    if (value > 0) out[currency] = round2(value)
  }
  return out
}

function normalizeSinceOf(raw, legacyCurrency, legacySince, key) {
  const out = {}
  if (raw !== null && typeof raw === 'object') {
    for (const [currency, day] of Object.entries(raw)) {
      if (currency !== '' && typeof day === 'string' && day !== '') out[currency] = day
    }
  }
  if (Object.keys(out).length === 0 && typeof legacySince === 'string' && legacySince !== '') {
    const currency = typeof legacyCurrency === 'string' && legacyCurrency !== '' ? legacyCurrency : 'CNY'
    out[currency] = legacySince
  }
  return out
}

function readPersisted() {
  try {
    const saved = JSON.parse(readFileSync(stateFile(), 'utf8'))
    if (saved !== null && typeof saved === 'object' && typeof saved.key === 'string' && Number.isFinite(Number(saved.upBase)) && Number.isFinite(Number(saved.grBase))) {
      return {
        key: saved.key,
        upBase: Number(saved.upBase),
        grBase: Number(saved.grBase),
        spent: Number.isFinite(Number(saved.spent)) ? Number(saved.spent) : 0,
        upSum: Number.isFinite(Number(saved.upSum)) ? Number(saved.upSum) : 0,
        grSum: Number.isFinite(Number(saved.grSum)) ? Number(saved.grSum) : 0,
        /* totalSpent 只存"已完成日期"的合计；今天的 spent 在展示时再加一次。
           老文件（v2）没有这个字段 → 记为 0：把当日的值也写进来会重复计算成两倍。 */
        totalSpent: Number.isFinite(Number(saved.totalSpent)) ? Number(saved.totalSpent) : 0,
        since: typeof saved.since === 'string' && saved.since !== '' ? saved.since : saved.key,
        /* 老文件（v4 及以前）只有单个 totalSpent/since：把它归到当时的币种名下。 */
        totals: normalizeTotals(saved.totals, saved.currency, saved.totalSpent),
        sinceOf: normalizeSinceOf(saved.sinceOf, saved.currency, saved.since, saved.key),
        currency: typeof saved.currency === 'string' ? saved.currency : '',
        grantedSpent: Number.isFinite(Number(saved.grantedSpent)) ? Number(saved.grantedSpent) : 0,
        drift: Number.isFinite(Number(saved.drift)) ? Number(saved.drift) : 0,
      }
    }
  } catch {
    // 没写过、读不动、格式不对 —— 都当作"没有历史基准"
  }
  return null
}

function persistState(state) {
  try {
    mkdirSync(dirname(stateFile()), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify(state), 'utf8')
  } catch {
    // 写不进去就只在内存里算，功能降级但不出错
  }
}

function localDayKey(now) {
  return now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate()
}


function stampDaySpend(value) {
  const up = Number.parseFloat(String(value.toppedUp ?? ''))
  const gr = Number.parseFloat(String(value.granted ?? ''))
  if (!Number.isFinite(up) || !Number.isFinite(gr)) return

  const wallet = typeof value.currency === 'string' && value.currency !== '' ? value.currency : ''
  const key = localDayKey(new Date())
  let dirty = false
  if (dayState.key !== key || !Number.isFinite(dayState.upBase) || !Number.isFinite(dayState.grBase)) {
    const saved = readPersisted()
    dayState.key = key
    if (saved !== null && saved.key === key) {
      dayState.upBase = saved.upBase
      dayState.grBase = saved.grBase
      dayState.spent = round2(saved.spent)
      dayState.upSum = round2(saved.upSum)
      dayState.grSum = round2(saved.grSum)
      dayState.totals = saved.totals ?? {}
      dayState.sinceOf = saved.sinceOf ?? {}
      dayState.totalSpent = round2(saved.totalSpent)
      dayState.since = saved.since
      dayState.currency = saved.currency
      dayState.grantedSpent = round2(saved.grantedSpent)
      dayState.drift = saved.drift
    } else {
      /* 换日：把上一日（如果有）的消费并入累计，再重新取基准。
         并入的是"上一日那个币种"的桶——昨天的 ¥ 不能加到今天的 $ 上。 */
      const previousCurrency = saved !== null && typeof saved.currency === 'string' && saved.currency !== ''
        ? saved.currency
        : 'CNY'
      const carried = saved === null ? 0 : round2((saved.totals?.[previousCurrency] ?? 0) + saved.spent)
      dayState.totals = saved === null ? {} : { ...(saved.totals ?? {}) }
      if (saved !== null && carried > 0) dayState.totals[previousCurrency] = carried
      dayState.sinceOf = saved === null ? {} : { ...(saved.sinceOf ?? {}) }
      if (saved !== null) {
        const previousSince = dayState.sinceOf[previousCurrency] ?? saved.since ?? saved.key
        if (previousSince !== '') dayState.sinceOf[previousCurrency] = previousSince
      }
      dayState.totalSpent = round2(dayState.totals[previousCurrency] ?? 0)
      dayState.since = dayState.sinceOf[previousCurrency] ?? (saved === null ? key : saved.key)
      dayState.upBase = round2(up)
      dayState.grBase = round2(gr)
      dayState.spent = 0
      dayState.upSum = 0
      dayState.grSum = 0
      dayState.grantedSpent = 0
      dayState.drift = 0
    }
    dirty = true
  }

  /* 币种变了：差值不可比，把今天的窗口重开；**累计按币种各记各的**，
     所以这里不能清掉 totalSpent——那会把另一币种的历史一起抹掉。 */
  if (wallet !== '' && dayState.currency !== '' && wallet !== dayState.currency) {
    /* 先把"被关掉的那个币种"今天已经花掉的钱并进它自己的桶：
       否则切走之后这笔消费就再也找不到了。 */
    const outgoing = dayState.currency
    if (dayState.spent > 0) {
      dayState.totals[outgoing] = round2((dayState.totals[outgoing] ?? 0) + dayState.spent)
    }
    if (dayState.sinceOf[outgoing] === undefined && dayState.since !== '') {
      dayState.sinceOf[outgoing] = dayState.since
    }
    dayState.currency = wallet
    dayState.upBase = round2(up)
    dayState.grBase = round2(gr)
    dayState.spent = 0
    dayState.upSum = 0
    dayState.grSum = 0
    dayState.grantedSpent = 0
    dayState.drift = 0
    if (!Number.isFinite(dayState.totals[wallet])) dayState.totals[wallet] = 0
    if (dayState.sinceOf[wallet] === undefined) dayState.sinceOf[wallet] = key
    dirty = true
  } else if (wallet !== '' && dayState.currency === '') {
    dayState.currency = wallet
    if (!Number.isFinite(dayState.totals[wallet])) dayState.totals[wallet] = 0
    if (dayState.sinceOf[wallet] === undefined) dayState.sinceOf[wallet] = key
    dirty = true
  }

  // 初始化之后也要走一次差值：从盘上恢复的基准可能已经过期（停机期间花掉的）。
  const upDelta = round2(dayState.upBase - up)
  if (Math.abs(upDelta) >= 0.01) {
    if (upDelta > 0) dayState.spent = round2(dayState.spent + upDelta)
    else dayState.upSum = round2(dayState.upSum + -upDelta)
    dayState.upBase = round2(up)
    dirty = true
  }
  const grDelta = round2(dayState.grBase - gr)
  if (Math.abs(grDelta) >= 0.01) {
    if (grDelta > 0) {
      /* 赠金减少既可能是"被消费"，也可能是"过期"。接口不区分，这里如实计入
         消费，但同时单独记一笔，界面上说明构成，别让人以为全是真金白银。 */
      dayState.spent = round2(dayState.spent + grDelta)
      dayState.grantedSpent = round2(dayState.grantedSpent + grDelta)
    } else {
      dayState.grSum = round2(dayState.grSum + -grDelta)
    }
    dayState.grBase = round2(gr)
    dirty = true
  }

  /* 平台给了 total 就顺手对一次账：正常时 total = toppedUp + granted。
     对不上通常意味着接口口径变了（或账单被第三方改动），这时宁可标记出来。 */
  const reportedTotal = Number.parseFloat(String(value.total ?? ''))
  if (Number.isFinite(reportedTotal) && Number.isFinite(dayState.upBase) && Number.isFinite(dayState.grBase)) {
    const drift = round2(reportedTotal - (dayState.upBase + dayState.grBase))
    if (Math.abs(drift) >= 0.02 && drift !== dayState.drift) {
      dayState.drift = drift
      dirty = true
    }
  }

  if (dirty) {
    persistState({
      // v 是状态文件格式版本：以后再加字段时按 v 做迁移，而不是清空重算。
      // v5：累计改成按币种分桶（totals/sinceOf）；totalSpent/since 仍写，供旧读者使用。
      v: 5,
      key: dayState.key,
      upBase: dayState.upBase,
      grBase: dayState.grBase,
      spent: dayState.spent,
      upSum: dayState.upSum,
      grSum: dayState.grSum,
      totalSpent: dayState.totalSpent,
      since: dayState.since,
      totals: { ...dayState.totals },
      sinceOf: { ...dayState.sinceOf },
      currency: dayState.currency,
      grantedSpent: dayState.grantedSpent,
      drift: dayState.drift,
    })
  }

  /* 只按余额差值记账：账本（dsh-usage/usage-ledger.json）已经没有插件在写，
     读它只会显示过期的数字——那段路径已经移除。 */
  value.spentToday = dayState.spent.toFixed(2)
  value.toppedUpToday = dayState.upSum.toFixed(2)
  value.grantedToday = dayState.grSum.toFixed(2)
  /* 累计只算当前币种的桶：CNY 与 USD 的数字不能相加。 */
  const bucketCurrency = dayState.currency !== '' ? dayState.currency : 'CNY'
  const bucketTotal = Number.isFinite(dayState.totals[bucketCurrency]) ? dayState.totals[bucketCurrency] : 0
  value.totalSpent = (bucketTotal + dayState.spent).toFixed(2)
  value.totalSince = dayState.sinceOf[bucketCurrency] ?? dayState.since
  value.currency = dayState.currency
  value.grantedSpentToday = dayState.grantedSpent.toFixed(2)
  value.drift = dayState.drift.toFixed(2)
  /* 只有经历过至少一个完整日期，累计才与"今日"不同；否则客户端不必显示 Σ。
     注意要用**当前币种那一桶**的起始日：币种切换后 legacy since 还是旧币种的。 */
  const bucketSince = dayState.sinceOf[bucketCurrency] ?? dayState.since
  value.totalHasHistory = bucketSince !== '' && bucketSince !== dayState.key
  /* 顺手让 legacy 字段跟着当前币种走，避免写盘后新旧口径不一致。 */
  dayState.since = bucketSince
}
/** 缓存与并发去重都挂在模块作用域：一个 profile 只有一份插件实例。 */
/** 宿主账号状态里的充值地址（DeepSeek 平台），拿到一次就记住。 */
let knownTopUpUrl = null

let cachedValue = null
let cachedAt = 0
let inflight = null

function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

/** `timezoneOffsetSeconds` 取相对 UTC 的秒数（东八区 +28800），不是 JS 的反号值。 */
function timezoneOffsetSeconds() {
  return -new Date().getTimezoneOffset() * 60
}

function clientMetadata() {
  return {
    version: VERSION,
    locale: 'zh-CN',
    timezoneOffsetSeconds: timezoneOffsetSeconds(),
  }
}

function pickWallet(wallets, preferred) {
  const list = Array.isArray(wallets) ? wallets : []
  return list.find((wallet) => wallet && wallet.currency === preferred) ?? list[0] ?? null
}

function amountOf(raw) {
  const value = Number.parseFloat(String(raw ?? ''))
  return Number.isFinite(value) ? value : 0
}

function walletCurrency(primary, bonus) {
  return primary?.currency ?? bonus?.currency ?? 'CNY'
}

/** 连续两次读到 signed-out 才认定登出（防令牌刷新期间误报）。 */
let signedOutStreak = 0

/** 内置账号：`credential-stored` 才往下查，未登录直接回报 signed-out。 */
async function fromAccount(ctx) {
  const account = ctx.get('deepseekAccount')
  if (account === undefined) return { state: 'unavailable' }

  let view
  try {
    view = await account.getState()
  } catch (error) {
    return { state: 'error', message: describe(error) }
  }
  if (view === null || view === undefined) return { state: 'unavailable' }
  // 充值地址和登录状态无关：未登录时也给出去，前端才好显示"去充值"。
  const link = view.links === undefined || view.links === null ? undefined : view.links.topUpUrl
  if (typeof link === 'string' && /^https:\/\//.test(link)) knownTopUpUrl = link
  if (view.status !== 'credential-stored') {
    /* 账号服务刷新令牌时会短暂报 signed-out。一次就认定登出会让余额条
       每分钟闪一次"未登录"；连续两次再确认，真登出最多晚一次轮询。 */
    signedOutStreak += 1
    if (signedOutStreak < 2) return { state: 'unavailable', message: '正在确认登录状态' }
    return { state: 'signed-out' }
  }
  signedOutStreak = 0

  const result = await account.getBalance(clientMetadata())
  /* null = 这次没拿到结果（服务重启中、请求还没返回），不是"登出"。
     真正的登出是上面 status !== 'credential-stored'。 */
  if (result === null) return { state: 'unavailable', message: '账号余额暂无响应' }
  if (result.status === 'failed') return { state: 'error', message: '账号余额查询失败' }

  const toppedUp = pickWallet(result.value, 'CNY')
  const granted = pickWallet(result.bonusWallets, toppedUp?.currency ?? 'CNY')
  if (toppedUp === null && granted === null) return { state: 'error', message: '账号未返回余额' }

  const toppedUpValue = amountOf(toppedUp?.balance)
  const grantedValue = amountOf(granted?.balance)
  return {
    state: 'ready',
    source: 'account',
    currency: walletCurrency(toppedUp, granted),
    total: (toppedUpValue + grantedValue).toFixed(2),
    toppedUp: toppedUpValue.toFixed(2),
    granted: grantedValue.toFixed(2),
    at: Date.now(),
  }
}

/** API Key 兜底：先读环境变量，再读宿主凭据；明文只在本进程内使用。 */
async function fromApiKey(ctx) {
  let key = (process.env[API_KEY_REF] ?? '').trim()
  if (key === '') {
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) {
      try {
        const resolved = await credentials.resolve(API_KEY_REF)
        key = (resolved?.value ?? '').trim()
      } catch {
        // 这一档没取到就继续往下走，不当成错误。
      }
    }
  }
  if (key === '') return { state: 'signed-out' }

  // 没有超时的 fetch 一旦挂住，inflight 就永远不清空，余额条会一直停在"读取中"。
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(10_000)
    : undefined
  const response = await fetch(API_URL, {
    headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) return { state: 'error', message: `余额接口返回 ${response.status}` }

  const payload = await response.json()
  const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : []
  const info = infos.find((entry) => entry?.currency === 'CNY') ?? infos[0] ?? null
  if (info === null) return { state: 'error', message: '余额接口未返回账户' }

  return {
    state: 'ready',
    source: 'key',
    currency: info.currency ?? 'CNY',
    total: amountOf(info.total_balance).toFixed(2),
    toppedUp: amountOf(info.topped_up_balance).toFixed(2),
    granted: amountOf(info.granted_balance).toFixed(2),
    at: Date.now(),
  }
}

/** 账号优先；账号这条路给不出数字时再试 Key，两条都失败就回报更有信息量的那条。 */
async function readBalance(ctx) {
  let primary
  try {
    primary = await fromAccount(ctx)
  } catch (error) {
    primary = { state: 'error', message: describe(error) }
  }
  if (primary.state === 'ready') return primary

  let fallback
  try {
    fallback = await fromApiKey(ctx)
  } catch (error) {
    fallback = { state: 'error', message: describe(error) }
  }
  if (fallback.state === 'ready') return fallback
  if (primary.state === 'signed-out' || primary.state === 'unavailable') return fallback
  return primary
}

async function snapshot(ctx, force) {
  const fresh = force !== true && cachedValue !== null && Date.now() - cachedAt < CACHE_MS
  if (fresh) return cachedValue
  if (inflight === null) {
    inflight = readBalance(ctx)
      .then((value) => {
        if (value.state === 'ready') {
          stampDaySpend(value)
          cachedValue = value
          cachedAt = Date.now()
        }
        if (knownTopUpUrl !== null) value.topUpUrl = knownTopUpUrl
        return value
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

function json(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

export function apply(ctx, config) {
  const ui = resolveUiSettings(config)
  const jsonWithUi = (value) => json({ ...value, ui })

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: BALANCE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async () => jsonWithUi(await snapshot(ctx, false)),
      }),
    'dsh-rail: balance route',
  )

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: REFRESH_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async () => jsonWithUi(await snapshot(ctx, true)),
      }),
    'dsh-rail: balance refresh route',
  )

}

export { stampDaySpend }
