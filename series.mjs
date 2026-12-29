// Small series the app cannot read at their source, or that weigh megabytes there: node series.mjs <folder>
//   series/claims.json    weekly initial claims, US, not seasonally adjusted (Department of Labor, ETA 539, every state
//                         summed): a 13 MB file at the source, which refuses the apps but answers a robot that says so
//   series/wti.json, brent.json, natgas.json    daily spot prices (EIA)
//   series/btc-futures.json    open interest and long/short ratio of BTCUSDT on Binance futures, each day at 00:00 UTC
//                         since September 2020: one archive a day at the source, 30 days in its API
// Each: { v, source, updated, points: [["2026-12-24", value, ...]] }. A source that fails leaves its file as it was.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipped } from './zip.mjs'

const HEADERS = { 'User-Agent': 'MyCharts public data robot' }
const DAY = 86_400_000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)

async function get(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(180_000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

// One row per state and week: column 2 the date of the report, column 5 the initial claims
const STATES_WANTED = 50 // a week still missing states would look like a fall
async function claims() {
  const text = (await get('https://oui.doleta.gov/unemploy/csv/ar539.csv')).toString('latin1')
  const weeks = new Map()
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(',')
    const date = /^"?(\d{4}-\d{2}-\d{2})"?$/.exec(cells[1] ?? '')?.[1]
    const value = Number(cells[4])
    if (!date || !cells[4] || !Number.isFinite(value)) continue
    const week = weeks.get(date) ?? { sum: 0, states: 0 }
    weeks.set(date, { sum: week.sum + value, states: week.states + 1 })
  }
  return [...weeks]
    .filter(([, week]) => week.states >= STATES_WANTED)
    .map(([date, week]) => [date, week.sum])
}

// A table of weeks: "2026 Dec-14 to Dec-18", then Monday to Friday
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const spot = (path) => async () => {
  const html = (await get(`https://www.eia.gov/dnav/${path}`)).toString('latin1')
  return html.split(/<tr[\s>]/i).flatMap((row) => {
    const week = /(\d{4}) ([A-Z][a-z]{2})- ?(\d{1,2}) to/.exec(row)
    if (!week) return []
    const monday = Date.UTC(Number(week[1]), MONTHS.indexOf(week[2]), Number(week[3]))
    return [...row.matchAll(/class=['"]?B3['"]?>([^<]*)</g)].flatMap(([, cell], i) =>
      cell.trim() && Number.isFinite(Number(cell)) ? [[iso(monday + i * DAY), Number(cell)]] : []
    )
  })
}

const FUTURES_START = Date.UTC(2020, 8, 1)
const PARALLEL = 8
async function futuresDay(date) {
  const name = `BTCUSDT-metrics-${date}.zip`
  const url = `https://data.binance.vision/data/futures/um/daily/metrics/BTCUSDT/${name}`
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) })
  if (res.status === 404) return [] // not published yet, or missing at the source
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
  const [head, ...rows] = unzipped(Buffer.from(await res.arrayBuffer()))
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(','))
  const first = rows.sort(([a], [b]) => (a < b ? -1 : 1))[0]
  const cell = (column) => Number(first[head.indexOf(column)])
  const [coins, usd] = [cell('sum_open_interest'), cell('sum_open_interest_value')]
  const ratio = cell('count_long_short_ratio')
  const at = first[0].slice(11, 16) // a day that starts later has no value for midnight
  if (at > '01:00' || !(coins > 0) || !(usd > 0)) return []
  return [[date, Math.round(coins), Math.round(usd), ratio > 0 ? Number(ratio.toFixed(4)) : null]]
}
async function futures(known) {
  const have = new Set(known.map(([date]) => date))
  const days = []
  // a day missing at the source is asked again for two weeks
  const from = known.length > 0 ? Date.parse(known.at(-1)[0]) - 14 * DAY : FUTURES_START
  for (let t = from; t < Date.now(); t += DAY) if (!have.has(iso(t))) days.push(iso(t))
  const found = []
  for (let i = 0; i < days.length; i += PARALLEL)
    found.push(...(await Promise.all(days.slice(i, i + PARALLEL).map(futuresDay))).flat())
  return [...known, ...found]
}

const EIA = 'U.S. Energy Information Administration'
const SERIES = [
  { id: 'claims', source: 'U.S. Department of Labor (ETA 539)', read: claims, least: 2000 },
  { id: 'wti', source: EIA, read: spot('pet/hist/RWTCD.htm'), least: 9000 },
  { id: 'brent', source: EIA, read: spot('pet/hist/RBRTED.htm'), least: 9000 },
  { id: 'natgas', source: EIA, read: spot('ng/hist/rngwhhdD.htm'), least: 5500 },
  {
    id: 'btc-futures',
    source: 'Binance public data, first value of each day (CC BY-NC-SA 4.0)',
    read: futures,
    least: 2000
  }
]

const [folder] = process.argv.slice(2)
if (!folder) throw new Error('node series.mjs <folder>')
mkdirSync(join(folder, 'series'), { recursive: true })
const failed = []
for (const { id, source, read, least } of SERIES) {
  const path = join(folder, 'series', `${id}.json`)
  try {
    const known = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).points : []
    const points = (await read(known)).sort(([a], [b]) => (a < b ? -1 : 1))
    if (points.length < Math.max(least, known.length * 0.99))
      throw new Error(`${id}: only ${points.length} values`)
    if (JSON.stringify(points) !== JSON.stringify(known))
      writeFileSync(path, JSON.stringify({ v: 1, source, updated: iso(Date.now()), points }))
    console.log(`${id}: ${points.length} values, ${points[0][0]} to ${points.at(-1)[0]}`)
  } catch (e) {
    failed.push(e instanceof Error ? e.message : String(e))
  }
}
if (failed.length > 0) {
  for (const message of failed) console.log(`::error::${message}`) // shown on the page of the run
  process.exit(1)
}
