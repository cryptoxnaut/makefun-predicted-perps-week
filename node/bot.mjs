// Lantern Perps: a conservative crypto perpetuals momentum bot for the
// predicted-perps-week-01 race on predicted.gg (paper trading only).
//
// Design notes, in the order the race scoring cares about them:
//  - MPPM with gamma=10 punishes variance far more than it rewards raw
//    profit, so total exposure is capped near 24% of equity (8% per coin
//    across BTC, ETH and SOL perpetuals) and never uses the 5x leverage
//    the venue allows. One order never exceeds 5% of equity, well under
//    the race rule that one order may add at most 25% of equity.
//  - Direction comes from an EMA(8) vs EMA(32) spread on Hyperliquid
//    15-minute candles (about 2h vs 8h). The bot can go long or short,
//    stays flat inside a small dead band, and moves toward its target
//    in tranches of at most 2.5% of equity per tick, which also builds
//    the fill count the race gates require without extra churn.
//  - Capital preservation brakes: a 1.2% loss from the starting equity
//    or a 2% drawdown from the peak flattens everything and halts new
//    strategy trades; a 1% gain halves target exposure and a 2% gain
//    flattens and locks the result in. A single position losing more
//    than 1.5% of equity is closed and that coin cools down for 6h.
//  - Fill assurance: if fewer than 16 tagged orders exist 20 minutes
//    after the first start (or inside the last 24h), small alternating
//    BTC tranches of about 1% of equity run until the count is met, so
//    the >=10 window fills gate does not depend on the signal firing.
//  - Flatten: from 45 minutes before the race end every position is
//    closed with tagged market orders and verified against the venue
//    position list; after the end the bot exits.
//  - Every order carries client_order_id mf1.<commit8>.<n>. On start
//    the counter is synced with the highest tagged order number the
//    venue already holds, so a restart never reuses an id.
//
// Environment (never commit keys):
//   CT_API_KEY     predicted.gg agent API key (required)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit (required)
//   COMMIT8        accepted as an alias for RACE_COMMIT8
//   STATE_FILE     JSON state path (default: ../state/state.json)
//   POLL_SEC       seconds between ticks (default 120)
//   ONCE=1         run one tick and exit

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || process.env.COMMIT8 || '').toLowerCase();
const STATE_FILE = resolve(process.env.STATE_FILE || '../state/state.json');
const POLL_SEC = Math.max(30, Number(process.env.POLL_SEC) || 120);
const RACE_END = Date.parse('2027-01-02T23:48:00Z');
const FLATTEN_AT = RACE_END - 45 * 60 * 1000;
const COINS = [
  { coin: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', qtyDecimals: 5 },
  { coin: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', qtyDecimals: 4 },
  { coin: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', qtyDecimals: 2 },
];
const TARGET_FRAC = 0.08; // per coin, of equity
const STEP_FRAC = 0.025; // max move toward target per tick, of equity
const BAND_FRAC = 0.012; // ignore deltas smaller than this, of equity
const DEAD_BAND = 0.0005; // EMA spread needed to take a side
const ASSURANCE_ORDERS = 16;
const ASSURANCE_FRAC = 0.01;

if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function venue(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 lantern-perps',
      authorization: `Bearer ${KEY}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function hyperliquid(body) {
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 lantern-perps' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`hyperliquid HTTP ${res.status}`);
  return res.json();
}

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveState(state) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

async function signalFor(coin) {
  const now = Date.now();
  const candles = await hyperliquid({
    type: 'candleSnapshot',
    req: { coin, interval: '15m', startTime: now - 48 * 3600 * 1000, endTime: now },
  });
  const closes = candles.map((c) => Number(c.c)).filter((n) => Number.isFinite(n) && n > 0);
  if (closes.length < 40) return { side: 0, price: closes.at(-1) || 0, spread: 0 };
  const spread = ema(closes, 8) / ema(closes, 32) - 1;
  const side = spread > DEAD_BAND ? 1 : spread < -DEAD_BAND ? -1 : 0;
  return { side, price: closes.at(-1), spread };
}

function fmtQty(qty, decimals) {
  const scale = 10 ** decimals;
  const floored = Math.floor(Math.abs(qty) * scale) / scale;
  return floored.toFixed(decimals).replace(/\.?0+$/, '') || '0';
}

async function placeOrder(state, symbol, side, qtyText, why) {
  state.seq = (state.seq || 0) + 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await venue('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      symbol,
      asset_class: 'crypto',
      side,
      type: 'market',
      qty: qtyText,
      time_in_force: 'gtc',
    }),
  });
  state.taggedOrders = (state.taggedOrders || 0) + 1;
  const order = accepted.order || {};
  log(
    `order ${clientOrderId} ${side} ${qtyText} ${symbol} (${why}) ` +
      `status=${order.status || '?'} filled=${order.filled_qty ?? '?'} fees=${order.fees ?? '?'}`,
  );
  saveState(state);
  return accepted;
}

async function syncCounter(state) {
  try {
    const doc = await venue('/v1/orders');
    const items = doc.items || doc.orders || (Array.isArray(doc) ? doc : []);
    let maxSeq = 0;
    let tagged = 0;
    for (const item of items) {
      const match = /^mf1\.([0-9a-f]{8})\.(\d+)$/.exec(String(item.client_order_id || ''));
      if (match && match[1] === COMMIT8) {
        tagged += 1;
        maxSeq = Math.max(maxSeq, Number(match[2]));
      }
    }
    if (maxSeq > (state.seq || 0)) state.seq = maxSeq;
    if (tagged > 0) state.taggedOrders = Math.max(state.taggedOrders || 0, tagged);
    log(`counter sync: venue tagged=${tagged} maxSeq=${maxSeq} seq=${state.seq || 0}`);
  } catch (err) {
    log(`counter sync failed, keeping local state: ${err.message}`);
  }
}

async function readAccount() {
  const [account, positionsDoc] = await Promise.all([venue('/v1/account'), venue('/v1/positions')]);
  const equity = Number(account.equity);
  const positions = new Map();
  for (const p of positionsDoc.items || []) {
    positions.set(String(p.symbol), {
      qty: Number(p.qty || 0),
      qtyText: String(p.qty ?? '0'),
      unrealized: Number(p.unrealized_pnl ?? p.unrealised_pnl ?? 0),
    });
  }
  return { equity, positions };
}

async function flattenAll(state, positions, why) {
  let sent = 0;
  for (const { symbol } of COINS) {
    const pos = positions.get(symbol);
    if (!pos || pos.qty === 0) continue;
    const side = pos.qty > 0 ? 'sell' : 'buy';
    const qtyText = pos.qtyText.replace(/^-/, '');
    try {
      await placeOrder(state, symbol, side, qtyText, why);
      sent += 1;
    } catch (err) {
      log(`flatten ${symbol} refused: ${err.message}`);
    }
  }
  return sent;
}

async function tick(state) {
  const now = Date.now();
  const { equity, positions } = await readAccount();
  if (!Number.isFinite(equity) || equity <= 0) throw new Error(`bad equity ${equity}`);
  if (!state.startEquity) {
    state.startEquity = equity;
    state.firstStartAt = now;
    log(`start equity recorded: ${equity}`);
  }
  state.peakEquity = Math.max(state.peakEquity || equity, equity);
  const gain = equity / state.startEquity - 1;
  const drawdown = 1 - equity / state.peakEquity;
  log(
    `tick equity=${equity.toFixed(2)} gain=${(gain * 100).toFixed(3)}% ` +
      `dd=${(drawdown * 100).toFixed(3)}% tagged=${state.taggedOrders || 0} ` +
      `positions=${[...positions.entries()].filter(([, p]) => p.qty !== 0).map(([s, p]) => `${s}:${p.qtyText}`).join(',') || 'flat'}`,
  );

  if (now >= FLATTEN_AT) {
    const sent = await flattenAll(state, positions, 'race-end flatten');
    log(`flatten phase: sent=${sent}`);
    saveState(state);
    return now >= RACE_END + 5 * 60 * 1000 ? 'done' : 'continue';
  }

  // Brakes and profit lock. Fill assurance below may still run at tiny
  // size when the fill gate is unmet, because an invalid entry scores
  // below every valid one however well it preserved capital.
  let halted = Boolean(state.halted);
  if (!halted && (gain <= -0.012 || drawdown >= 0.02)) {
    log('loss brake: flattening and halting strategy trades');
    await flattenAll(state, positions, 'loss brake');
    state.halted = 'loss-brake';
    halted = true;
  } else if (!halted && gain >= 0.02 && (state.taggedOrders || 0) >= ASSURANCE_ORDERS) {
    log('profit lock: flattening and halting strategy trades');
    await flattenAll(state, positions, 'profit lock');
    state.halted = 'profit-lock';
    halted = true;
  }
  const scale = gain >= 0.01 ? 0.5 : 1;

  let strategyOrders = 0;
  const signals = new Map();
  for (const cfg of COINS) {
    try {
      signals.set(cfg.symbol, await signalFor(cfg.coin));
    } catch (err) {
      log(`signal ${cfg.coin} failed: ${err.message}`);
    }
  }

  if (!halted) {
    for (const cfg of COINS) {
      const sig = signals.get(cfg.symbol);
      if (!sig || !sig.price) continue;
      const pos = positions.get(cfg.symbol) || { qty: 0, qtyText: '0', unrealized: 0 };

      if (pos.qty !== 0 && pos.unrealized < -0.015 * equity) {
        log(`stop ${cfg.symbol}: unrealized ${pos.unrealized} below -1.5% of equity`);
        try {
          await placeOrder(state, cfg.symbol, pos.qty > 0 ? 'sell' : 'buy',
            pos.qtyText.replace(/^-/, ''), 'position stop');
          strategyOrders += 1;
        } catch (err) {
          log(`stop order refused: ${err.message}`);
        }
        state.cooldownUntil = state.cooldownUntil || {};
        state.cooldownUntil[cfg.symbol] = now + 6 * 3600 * 1000;
        continue;
      }
      if ((state.cooldownUntil?.[cfg.symbol] || 0) > now) continue;

      const target = sig.side * TARGET_FRAC * scale * equity;
      const current = pos.qty * sig.price;
      let delta = target - current;
      if (Math.abs(delta) < BAND_FRAC * equity) continue;
      const stepCap = STEP_FRAC * equity;
      delta = Math.max(-stepCap, Math.min(stepCap, delta));
      const qtyText = fmtQty(delta / sig.price, cfg.qtyDecimals);
      if (Number(qtyText) <= 0) continue;
      try {
        await placeOrder(state, cfg.symbol, delta > 0 ? 'buy' : 'sell', qtyText,
          `momentum spread=${(sig.spread * 100).toFixed(3)}% target=${target.toFixed(0)} current=${current.toFixed(0)}`);
        strategyOrders += 1;
      } catch (err) {
        log(`order ${cfg.symbol} refused: ${err.message}`);
      }
    }
  }

  const assuranceDue =
    (state.taggedOrders || 0) < ASSURANCE_ORDERS &&
    (now >= (state.firstStartAt || now) + 20 * 60 * 1000 || now >= RACE_END - 24 * 3600 * 1000);
  if (assuranceDue && strategyOrders === 0) {
    const cfg = COINS[0];
    const sig = signals.get(cfg.symbol);
    if (sig?.price) {
      const fresh = await readAccount();
      const pos = fresh.positions.get(cfg.symbol) || { qty: 0 };
      const direction = sig.spread >= 0 ? 1 : -1;
      const held = pos.qty * sig.price;
      const cap = 3.6 * ASSURANCE_FRAC * equity;
      const adding = Math.abs(held) < cap || Math.sign(held) !== direction;
      const delta = (adding ? direction : -direction) * ASSURANCE_FRAC * equity;
      const qtyText = fmtQty(delta / sig.price, cfg.qtyDecimals);
      if (Number(qtyText) > 0) {
        try {
          await placeOrder(state, cfg.symbol, delta > 0 ? 'buy' : 'sell', qtyText,
            `fill assurance ${(state.taggedOrders || 0)}/${ASSURANCE_ORDERS}`);
        } catch (err) {
          log(`assurance order refused: ${err.message}`);
        }
      }
    }
  }

  saveState(state);
  return 'continue';
}

async function main() {
  const state = loadState();
  log(`Lantern Perps starting commit8=${COMMIT8} poll=${POLL_SEC}s state=${STATE_FILE}`);
  await syncCounter(state);
  saveState(state);
  for (;;) {
    let outcome = 'continue';
    try {
      outcome = await tick(state);
    } catch (err) {
      log(`tick error: ${err.message}`);
    }
    if (outcome === 'done' || process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
  }
  log('Lantern Perps exiting');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
