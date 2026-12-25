# MyCharts data

Daily candles of the US stocks and funds traded on the IEX exchange, one small file a day, read by MyCharts.

Data provided for free by IEX. By accessing or using IEX Historical Data, you agree to the [IEX Historical Data Terms of Use](https://www.iex.io/legal/hist-data-terms).

They show the trades made on IEX only, not on the other markets: a reference point, not a basis for trading decisions. Splits are not adjusted.

- `days/2026-12-24.json.gz`: `{ v, date, source, bars: { AAPL: [open, high, low, close, volume] } }`, regular session, from the TOPS file of the day. Odd lots count in the volume, not in the prices.
- `index.json`: the days available, each with the size of its file.
- `companies.json`: `[symbol, name, exchange]`, from the SEC, largest first.

## Install the robot

A public repository holding `iex-days.mjs`, this file, and `daily.yml` in `.github/workflows`. The first run takes the five days still online; IEX removes them after that, so a missed week is lost.
