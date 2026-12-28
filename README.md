# MyCharts data

Candles of the US stocks and funds traded on the IEX exchange, two small files a day, and a few public series, read by MyCharts.

Data provided for free by IEX. By accessing or using IEX Historical Data, you agree to the [IEX Historical Data Terms of Use](https://www.iex.io/legal/hist-data-terms).

They show the trades made on IEX only, not on the other markets: a reference point, not a basis for trading decisions. The prices are those of the day: `splits.json` tells how to adjust them.

- `days/2026-12-24.json.gz`: `{ v, date, source, bars: { AAPL: [open, high, low, close, volume] } }`, regular session, from the TOPS file of the day. Odd lots count in the volume, not in the prices.
- `minutes/2026-12-24.json.gz`: 5-minute bars of the thousand most traded stocks, before the open and after the close included. `{ v, date, source, step, unit, bars: { AAPL: [slots, opens, closes, highs, lows, volumes] } }`, written as differences: the bar of the day (0 = midnight UTC, `step` seconds each) from the one before, the open from the close before, the close from the open, how far the high and the low go beyond both. Prices in 1/`unit` of a dollar.
- `index.json`: the days available (`days`, `minutes`), each with the size of its file.
- `splits.json`: `{ v, splits: { NVDA: [["2024-06-10", 10]] } }`, ten shares for one that day (0.1: one for ten). Found from the prices and the SEC filings by `splits.mjs`, so a mistake is possible; `splits-reviewed.json` corrects it.
- `companies.json`: `[symbol, name, exchange]`, from the SEC, largest first.
- `series/*.json`: `{ v, source, updated, points: [[date, value, ...]] }`. `claims`: weekly initial claims, US, not seasonally adjusted (Department of Labor). `wti`, `brent`, `natgas`: daily spot prices (U.S. Energy Information Administration). `btc-futures`: open interest in coins and in dollars, long/short ratio of the accounts, BTCUSDT on Binance futures at 00:00 UTC (Binance public data, CC BY-NC-SA 4.0).
- `insiders/2026q3.json.gz`: shares bought and sold on the market by the insiders of each company, by company number (CIK), from the quarterly data sets of the SEC. The columns are at the top of `insiders.mjs`.

## Install the robot

A public repository holding the `.mjs` files, this file, and `daily.yml` in `.github/workflows`. The first run takes the five days still online; IEX removes them after that, so a missed week is lost. A step that fails leaves its files as they were and the run is marked as failed: GitHub writes to the owner, if the notifications of Actions are on.
