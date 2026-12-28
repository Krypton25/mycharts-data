// Shares that the directors, officers and large holders of each company bought or sold on the market, from the quarterly
// data sets of the SEC (forms 4): node insiders.mjs <folder>
//   insiders/2026q3.json.gz    { v, quarter, source, trades: { [company number]: [[date, name, role, "P" or "S",
//                              shares, dollars, 1 if planned in advance (rule 10b5-1), filing number], ...] } }
//   insiders/index.json        { v, quarters: ["2026q3", ...] }, oldest first
// Grants, options and gifts are left out: they say nothing of what the person thinks of the price.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { unzipped } from './zip.mjs'

const HEADERS = { 'User-Agent': 'MyCharts public data robot' }
const LIST = 'https://www.sec.gov/data-research/sec-markets-data/insider-transactions-data-sets'
const QUARTERS = 4
const LEAST_TRADES = 5000
const WRONG_PRICE = 10 // times the usual price of the company: the total typed in place of the price
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

async function get(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(180_000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}
function table(zip, name) {
  const [head, ...rows] = unzipped(zip, name).trimEnd().split(/\r?\n/)
  const columns = head.split('\t')
  return rows.map((row) => {
    const cells = row.split('\t')
    return (column) => cells[columns.indexOf(column)] ?? ''
  })
}
// "31-JUL-2026" -> "2026-07-31"
const dateOf = (text) => {
  const [day, month, year] = text.split('-')
  return `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${day}`
}
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1]
const roleOf = (owner) => {
  const relation = owner('RPTOWNER_RELATIONSHIP')
  if (relation.includes('Officer')) return owner('RPTOWNER_TITLE') || 'Officer'
  if (relation.includes('Director')) return 'Director'
  return relation.includes('TenPercentOwner') ? '10% owner' : 'Other'
}

function tradesOf(zip) {
  // amended filings repeat the first one
  const filings = new Map(
    table(zip, 'SUBMISSION.tsv')
      .filter((s) => s('DOCUMENT_TYPE') === '4')
      .map((s) => [
        s('ACCESSION_NUMBER'),
        { company: Number(s('ISSUERCIK')), planned: /^(1|true)$/i.test(s('AFF10B5ONE')) ? 1 : 0 }
      ])
  )
  const owners = new Map() // the first one of a joint filing
  for (const o of table(zip, 'REPORTINGOWNER.tsv'))
    if (!owners.has(o('ACCESSION_NUMBER')))
      owners.set(o('ACCESSION_NUMBER'), [o('RPTOWNERNAME'), roleOf(o)])
  const rows = table(zip, 'NONDERIV_TRANS.tsv').flatMap((t) => {
    const number = t('ACCESSION_NUMBER')
    const [filing, owner, side] = [filings.get(number), owners.get(number), t('TRANS_CODE')]
    const [shares, price] = [Number(t('TRANS_SHARES')), Number(t('TRANS_PRICEPERSHARE'))]
    if (!filing || !owner || !/^[PS]$/.test(side) || !(shares > 0) || !(price > 0)) return []
    return [{ ...filing, number, owner, side, shares, price, date: dateOf(t('TRANS_DATE')) }]
  })
  if (rows.length < LEAST_TRADES) throw new Error(`only ${rows.length} trades`)
  const companies = Map.groupBy(rows, (r) => r.company)
  return Object.fromEntries(
    [...companies].map(([company, all]) => {
      const usual = median(all.map((r) => r.price))
      const sound = all.filter((r) => r.price < usual * WRONG_PRICE)
      // an order filled in twenty pieces is one trade
      const orders = Map.groupBy(sound, (r) => `${r.number} ${r.date} ${r.side}`)
      const trades = [...orders.values()].map((pieces) => {
        const [{ date, owner, side, planned, number }] = pieces
        const shares = pieces.reduce((sum, r) => sum + r.shares, 0)
        const dollars = pieces.reduce((sum, r) => sum + r.shares * r.price, 0)
        return [date, ...owner, side, Math.round(shares), Math.round(dollars), planned, number]
      })
      return [company, trades.sort(([a], [b]) => (a < b ? -1 : 1))]
    })
  )
}

const [target] = process.argv.slice(2)
if (!target) throw new Error('node insiders.mjs <folder>')
const folder = join(target, 'insiders')
mkdirSync(folder, { recursive: true })
const pathOf = (quarter) => join(folder, `${quarter}.json.gz`)

const page = (await get(LIST)).toString('utf8')
const online = new Map(
  [...page.matchAll(/href="([^"]*?(\d{4}q[1-4])_form345\.zip)"/g)].map(([, href, quarter]) => [
    quarter,
    new URL(href, LIST).href
  ])
)
if (online.size === 0) throw new Error('No data set is listed: the page may have changed')
for (const quarter of [...online.keys()].sort().slice(-QUARTERS)) {
  if (existsSync(pathOf(quarter))) continue
  const trades = tradesOf(await get(online.get(quarter)))
  const source = 'U.S. Securities and Exchange Commission, insider transactions data sets'
  const text = JSON.stringify({ v: 1, quarter, source, trades })
  writeFileSync(pathOf(quarter), gzipSync(text, { level: 9 }))
  console.log(`${quarter}: ${Object.keys(trades).length} companies`)
}
const quarters = readdirSync(folder)
  .flatMap((f) => /^(\d{4}q[1-4])\.json\.gz$/.exec(f)?.[1] ?? [])
  .sort()
writeFileSync(join(folder, 'index.json'), JSON.stringify({ v: 1, quarters }))
