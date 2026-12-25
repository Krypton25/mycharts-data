// The stock splits of the days kept, worked out here because no free list may be passed on:
//   node splits.mjs <folder>        reads days/, writes splits.json, read by main/providers/iex.ts
// A split is a jump of the price between two sessions, close to a usual ratio, that the companies declared to the SEC
// (quarterly reports, months later) or that left the money traded as usual: a crash or a surge multiplies it.
// splits-reviewed.json, optional, has the last word: { "SYMBOL": [["2026-01-31", 2]] }, an empty list for none.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const SEC = { headers: { 'User-Agent': 'MyCharts public data robot' } }
const USUAL = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 50, 60, 75, 80, 100]
const DECLARED_DAYS = 100 // between a split and the period of the report that tells it

const dayOf = (date) => Date.parse(date) / 86_400_000
const away = (a, b) => Math.abs(Math.log(a / b))
const nearest = (list, value) =>
  list.reduce((best, x) => (away(x, value) < away(best, value) ? x : best), list[0])
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1]
const json = async (url) => {
  const res = await fetch(url, SEC)
  if (res.status === 404) return { data: [] } // a period without any
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}

// symbol -> [first day, last day, ratio above 1]
async function declared(firstYear, lastYear) {
  const companies = await json('https://www.sec.gov/files/company_tickers_exchange.json')
  const symbolsOf = Map.groupBy(companies.data, ([cik]) => cik)
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i)
  const periods = years.flatMap((y) => [
    `CY${y}`,
    ...[1, 2, 3, 4].flatMap((q) => [`CY${y}Q${q}`, `CY${y}Q${q}I`])
  ])
  const found = new Map()
  for (const period of periods) {
    const { data } = await json(
      `https://data.sec.gov/api/xbrl/frames/us-gaap/StockholdersEquityNoteStockSplitConversionRatio1/pure/${period}.json`
    )
    for (const { cik, start, end, val } of data)
      for (const [, , ticker] of val > 0 ? (symbolsOf.get(cik) ?? []) : []) {
        const symbol = ticker.replace('-', '.')
        const fact = [dayOf(start ?? end), dayOf(end), Math.max(val, 1 / val)]
        found.set(symbol, [...(found.get(symbol) ?? []), fact])
      }
    await new Promise((resolve) => setTimeout(resolve, 150)) // the SEC allows ten requests a second
  }
  return found
}

// Ratio of the split between two sessions (2: one share became two, 0.1: ten became one), or null.
// session: [index, date, open, high, low, close, volume]
function splitAt(sessions, k, facts) {
  const [index, date, open, high, low] = sessions[k]
  const jump = sessions[k - 1][5] / open
  const size = Math.max(jump, 1 / jump)
  if (size < 1.2) return null
  const signed = (ratio) => (jump > 1 ? ratio : Number((1 / ratio).toFixed(6)))
  const usual = nearest(USUAL, size)
  const told = facts
    .filter(([a, b]) => dayOf(date) >= a - DECLARED_DAYS && dayOf(date) <= b + DECLARED_DAYS)
    .map(([, , ratio]) => ratio)
    .filter((ratio) => ratio > 1.2 && away(ratio, size) < 0.25)
  if (told.length > 0) {
    const ratio = nearest(told, size)
    return signed(away(usual, ratio) < 0.08 ? usual : ratio) // 0.07 is told for 1 / 15
  }
  const money = (s) => s[5] * s[6]
  const before = median(sessions.slice(Math.max(0, k - 20), k).map(money))
  const plain =
    k >= 5 &&
    index - sessions[k - 1][0] <= 2 &&
    size > 1.9 &&
    away(usual, size) < (jump > 1 ? 0.05 : 0.08) &&
    before > 100_000 &&
    money(sessions[k]) < 2 * before &&
    high / low < 1.4
  return plain ? signed(usual) : null
}

const folder = process.argv[2]
if (!folder) throw new Error('node splits.mjs <folder>')
const files = readdirSync(join(folder, 'days'))
  .filter((f) => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f))
  .sort()
const sessionsOf = new Map()
files.forEach((file, index) => {
  const { date, bars } = JSON.parse(gunzipSync(readFileSync(join(folder, 'days', file))))
  for (const [symbol, bar] of Object.entries(bars)) {
    if (!sessionsOf.has(symbol)) sessionsOf.set(symbol, [])
    sessionsOf.get(symbol).push([index, date, ...bar])
  }
})
const facts = await declared(Number(files[0].slice(0, 4)), Number(files.at(-1).slice(0, 4)))
const found = [...sessionsOf].flatMap(([symbol, sessions]) => {
  const splits = sessions.flatMap((s, k) => {
    const ratio = k > 0 ? splitAt(sessions, k, facts.get(symbol) ?? []) : null
    return ratio ? [[s[1], ratio]] : []
  })
  return splits.length > 0 ? [[symbol, splits]] : []
})
const path = join(folder, 'splits-reviewed.json')
const reviewed = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
const splits = Object.fromEntries(
  Object.entries({ ...Object.fromEntries(found), ...reviewed })
    .filter(([, list]) => list.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
)
writeFileSync(join(folder, 'splits.json'), JSON.stringify({ v: 1, splits }))
console.log(`${Object.values(splits).flat().length} splits of ${Object.keys(splits).length} stocks`)
