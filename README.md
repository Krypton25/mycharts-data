# MyCharts data

Daily candles of the US stocks and funds traded on the IEX exchange, one small file a day, read by MyCharts.

Data provided for free by IEX. By accessing or using IEX Historical Data, you agree to the [IEX Historical Data Terms of Use](https://www.iex.io/legal/hist-data-terms).

They show the trades made on IEX only, not on the other markets: a reference point, not a basis for trading decisions. The prices are those of the day: `splits.json` tells how to adjust them.

- `days/2026-12-24.json.gz`: `{ v, date, source, bars: { AAPL: [open, high, low, close, volume] } }`, regular session, from the TOPS file of the day. Odd lots count in the volume, not in the prices.
- `index.json`: the days available, each with the size of its file.
- `splits.json`: `{ v, splits: { NVDA: [["2024-06-10", 10]] } }`, ten shares for one that day (0.1: one for ten). Found from the prices and the SEC filings by `splits.mjs`, so a mistake is possible; `splits-reviewed.json` corrects it.
- `companies.json`: `[symbol, name, exchange]`, from the SEC, largest first.

## Install the robot

A public repository holding `iex-days.mjs`, `splits.mjs`, this file, and `daily.yml` in `.github/workflows`. The first run takes the five days still online; IEX removes them after that, so a missed week is lost.
