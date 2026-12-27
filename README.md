# makefun-predicted-perps-week

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/cryptoxnaut/makefun-predicted-perps-week/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/cryptoxnaut/makefun-predicted-perps-week/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

Lantern Perps: a conservative live crypto perpetuals paper-trading bot
for the make.fun predicted-perps-week-01 race on predicted.gg. Direction
comes from an EMA(8) versus EMA(32) spread on Hyperliquid 15-minute
candles across BTC, ETH and SOL perpetuals, long or short, flat inside a
small dead band. Because MPPM with gamma=10 punishes variance, exposure
is capped near 8% of equity per coin (about 24% total, no leverage
beyond the cash balance), positions move toward target in tranches of at
most 2.5% of equity, a 1.2% loss or 2% drawdown brake flattens and
halts, a 2% gain locks in flat, and everything flattens 45 minutes
before the race end. Small alternating BTC tranches guarantee the fill
gate if the signal stays quiet. Every race order is tagged
mf1.<commit8>.<n>, and the order counter is synced with the venue on
every restart.

## Run it

```sh
cd node && CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<submitted commit8> node bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
