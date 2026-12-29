// The robot of the free US stocks: daily candles of every stock traded on IEX, from the files the exchange publishes
// each night (TOPS, several gigabytes a day, online for five days). Run by GitHub Actions, never by the app:
//   node iex-days.mjs <folder>                      the days online that the folder does not have yet
//   node iex-days.mjs <folder> <file.pcap.gz> <day> one file already on this computer (day: 2026-12-24)
// The folder receives two small files a day, read with index.json by main/providers/iex.ts: the daily candle of every
// stock (days/2026-12-24.json.gz) and the 5-minute bars of the most traded ones (minutes/2026-12-24.json.gz), with the
// trades before the open and after the close.
// Terms: https://www.iex.io/legal/hist-data-terms (free, may be passed on with the citation below).
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, gzipSync } from 'node:zlib'

const LIST = 'https://marketdata.iex.io/equities/pcaps/'
const CITATION =
  'Data provided for free by IEX. By accessing or using IEX Historical Data, you agree to the IEX Historical Data Terms of Use. https://www.iex.io/legal/hist-data-terms'
const MIN_SYMBOLS = 3000 // fewer: the file is cut or the market was closed
const TRIES = 3 // of a day: a download of several gigabytes can be cut
const PAUSE_MS = 30_000

// Format of the messages: "IEX TOPS specification" 1.6 and "IEX Transport Protocol"
const PACKET_BLOCK = 6 // pcapng
const TP_HEADER = 40
const TRADE = 0x54
const TRADE_BREAK = 0x42
const EXTENDED_HOURS = 0x40
const ODD_LOT = 0x20
const PRICE_UNIT = 10_000
const STEP = 300 // seconds of an intraday bar
const MINUTE_SYMBOLS = 1000 // with intraday bars: the most traded of the day, in dollars

function newDay() {
  const bars = new Map() // symbol -> [open, high, low, close, volume]
  const minutes = new Map() // symbol -> Map(bar of the day, UTC -> [open, high, low, close, volume]), prices in units
  const counts = { trades: 0, breaks: 0, missing: 0 }
  let expected = null // sequence number of the next message: a jump is a loss

  const intraday = (symbol, seconds, units, size, oddLot) => {
    const slot = Math.floor((seconds % 86_400) / STEP)
    let slots = minutes.get(symbol)
    if (!slots) minutes.set(symbol, (slots = new Map()))
    let bar = slots.get(slot)
    if (!bar) slots.set(slot, (bar = [null, null, null, null, 0]))
    bar[4] += size
    if (oddLot) return
    if (bar[0] === null) bar[0] = bar[1] = bar[2] = units
    if (units > bar[1]) bar[1] = units
    if (units < bar[2]) bar[2] = units
    bar[3] = units
  }
  const trade = (b, at) => {
    const flags = b[at + 1]
    const symbol = b.toString('latin1', at + 10, at + 18).trimEnd()
    const size = b.readUInt32LE(at + 18)
    const units = Number(b.readBigInt64LE(at + 22))
    intraday(symbol, Number(b.readBigInt64LE(at + 2)) / 1e9, units, size, flags & ODD_LOT)
    if (flags & EXTENDED_HOURS) return
    const price = units / PRICE_UNIT
    counts.trades++
    let bar = bars.get(symbol)
    if (!bar) bars.set(symbol, (bar = [null, null, null, null, 0]))
    bar[4] += size
    if (flags & ODD_LOT) return // counts in the volume, not in the prices
    if (bar[0] === null) bar[0] = bar[1] = bar[2] = price
    if (price > bar[1]) bar[1] = price
    if (price < bar[2]) bar[2] = price
    bar[3] = price
  }
  const packet = (b, start, end) => {
    if (b.readUInt16BE(start + 12) !== 0x0800) return // IPv4 only
    const udp = start + 14 + (b[start + 14] & 15) * 4
    const tp = udp + 8
    if (b[start + 23] !== 17 || tp + TP_HEADER > end) return
    const messages = b.readUInt16LE(tp + 14)
    const first = b.readBigInt64LE(tp + 24)
    if (messages === 0) return // heartbeat
    if (expected !== null && first < expected) return // sent twice
    if (expected !== null && first > expected) counts.missing += Number(first - expected)
    expected = first + BigInt(messages)
    let at = tp + TP_HEADER
    for (let i = 0; i < messages; i++) {
      const length = b.readUInt16LE(at)
      const type = b[at + 2]
      if (type === TRADE) trade(b, at + 2)
      else if (type === TRADE_BREAK) counts.breaks++
      at += 2 + length
    }
  }
  // Blocks cut between two chunks wait for the rest
  let rest = Buffer.alloc(0)
  const sink = new Writable({
    write(chunk, _encoding, done) {
      const b = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk
      let at = 0
      while (at + 8 <= b.length) {
        const length = b.readUInt32LE(at + 4)
        if (length < 12) return done(new Error('Not the expected file format (pcapng)'))
        if (at + length > b.length) break
        if (b.readUInt32LE(at) === PACKET_BLOCK)
          packet(b, at + 28, at + 28 + b.readUInt32LE(at + 20))
        at += length
      }
      rest = Buffer.from(b.subarray(at))
      done()
    }
  })
  return { sink, bars, minutes, counts }
}

// Six lists per stock, written as differences, which compress to a third: the bar of the day (0 = midnight UTC) from the
// one before, the open from the close before, the close from the open, how far the high and the low go beyond both, the
// volume. Prices in 1/10000 of a dollar. A bar with odd lots only has no price: left out.
function packed(slots) {
  const lists = [[], [], [], [], [], []]
  let [slotBefore, closeBefore] = [0, 0]
  for (const [slot, [open, high, low, close, volume]] of [...slots].sort(([a], [b]) => a - b)) {
    if (open === null) continue
    const row = [
      slot - slotBefore,
      open - closeBefore,
      close - open,
      high - Math.max(open, close),
      Math.min(open, close) - low,
      volume
    ]
    row.forEach((v, i) => lists[i].push(v))
    slotBefore = slot
    closeBefore = close
  }
  return lists
}
function mostTraded(bars, minutes) {
  const chosen = [...bars]
    .sort(([, a], [, b]) => b[3] * b[4] - a[3] * a[4])
    .slice(0, MINUTE_SYMBOLS)
    .map(([symbol]) => symbol)
    .sort()
  return Object.fromEntries(chosen.map((symbol) => [symbol, packed(minutes.get(symbol))]))
}

async function readDay(source, date) {
  const { sink, bars, minutes, counts } = newDay()
  await pipeline(source, createGunzip({ chunkSize: 1 << 20 }), sink)
  const priced = [...bars].filter(([, b]) => b[0] !== null).sort(([a], [b]) => (a < b ? -1 : 1))
  if (priced.length < MIN_SYMBOLS) throw new Error(`only ${priced.length} stocks`)
  if (counts.missing > 0) throw new Error(`${counts.missing} messages missing`)
  console.log(`${date}: ${priced.length} stocks, ${counts.trades} trades, ${counts.breaks} broken`)
  const head = { v: 1, date, source: CITATION }
  return {
    day: { ...head, bars: Object.fromEntries(priced) },
    minutes: { ...head, step: STEP, unit: PRICE_UNIT, bars: mostTraded(priced, minutes) }
  }
}

// The days online: [{ date, url }], oldest first
async function online() {
  const res = await fetch(LIST + 'index.html')
  if (!res.ok) throw new Error(`List of files: HTTP ${res.status}`)
  const files = (await res.text()).matchAll(
    /href="\.\/([\d/]+(\d{4})(\d{2})(\d{2})_IEXTP1_TOPS1\.6\.pcap\.gz)"/g
  )
  return [...new Map([...files].map(([, path, y, m, d]) => [`${y}-${m}-${d}`, LIST + path]))]
    .map(([date, url]) => ({ date, url }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

// "fetch failed" and "terminated" say why in their cause
const reason = (e) =>
  e instanceof Error ? [e.message, e.cause?.message].filter(Boolean).join(': ') : String(e)

async function download({ date, url }, tries = TRIES) {
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await readDay(Readable.fromWeb(res.body), date)
  } catch (e) {
    if (tries <= 1) throw new Error(`${date}: ${reason(e)}`)
    console.log(`${date}: ${reason(e)}, tried again`)
    await new Promise((done) => setTimeout(done, PAUSE_MS))
    return download({ date, url }, tries - 1)
  }
}

// Names of the companies, largest first (SEC, public): [symbol, name, exchange]
async function companies() {
  const res = await fetch('https://www.sec.gov/files/company_tickers_exchange.json', {
    headers: { 'User-Agent': 'MyCharts public data robot' }
  })
  if (!res.ok) throw new Error(`Company names: HTTP ${res.status}`)
  const { data } = await res.json()
  return data.map(([, name, symbol, exchange]) => [
    symbol.replace('-', '.'),
    name,
    exchange ?? 'US'
  ])
}

const [folder, file, day] = process.argv.slice(2)
if (!folder || (file && !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')))
  throw new Error('node iex-days.mjs <folder> [<file.pcap.gz> <yyyy-mm-dd>]')
const KINDS = ['days', 'minutes']
for (const kind of KINDS) mkdirSync(join(folder, kind), { recursive: true })
const pathOf = (kind, date) => join(folder, kind, `${date}.json.gz`)
const write = (kind, content) =>
  writeFileSync(pathOf(kind, content.date), gzipSync(JSON.stringify(content), { level: 9 }))
const save = ({ day, minutes }) => {
  write('minutes', minutes)
  write('days', day)
}

const failed = []
if (file) save(await readDay(createReadStream(file), day))
else
  for (const { date, url } of await online()) {
    if (KINDS.every((kind) => existsSync(pathOf(kind, date)))) continue
    try {
      save(await download({ date, url }))
    } catch (e) {
      failed.push(reason(e)) // the other days do not wait for it
    }
  }
try {
  writeFileSync(join(folder, 'companies.json'), JSON.stringify(await companies()))
} catch (e) {
  failed.push(reason(e))
}
const have = (kind) =>
  readdirSync(join(folder, kind)) // [day, size of its file]
    .flatMap((f) => /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(f)?.[1] ?? [])
    .sort()
    .map((date) => [date, statSync(pathOf(kind, date)).size])
const index = { v: 1, source: CITATION, days: have('days'), minutes: have('minutes') }
writeFileSync(join(folder, 'index.json'), JSON.stringify(index))
console.log(`${index.days.length} days, ${index.minutes.length} with 5-minute bars in ${folder}`)
if (failed.length > 0) {
  for (const message of failed) console.log(`::error::${message}`) // shown on the page of the run
  process.exit(1)
}
