// Bind-by-receipt helper for predicted-perps-week-01.
// Places one far-below-touch resting BTC-USD limit buy carrying the
// deterministic mf1:<base32> nonce and writes PREDICTED.json at the
// repository root. The order never fills, so it adds no fill and, being
// a resting bind order, is excluded from the tagged-order ratio.
//
// Environment (never commit keys):
//   CT_API_KEY             predicted.gg agent API key
//   MAKEFUN_ACCOUNT_ID     make.fun account id of the entrant
//   PREDICTED_AGENT_ID     fresh predicted.gg agent id (agt_...)
//   PREDICTED_AGENT_HANDLE fresh predicted.gg agent handle
//   COMPETITION_SLUG       defaults to predicted-perps-week-01
//   PREDICTED_OUT          defaults to ../PREDICTED.json

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function need(name) {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

async function main() {
  const apiKey = need('CT_API_KEY');
  const accountId = need('MAKEFUN_ACCOUNT_ID');
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const slug = (process.env.COMPETITION_SLUG || 'predicted-perps-week-01').trim();
  const outPath = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;

  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 lantern-perps',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) throw new Error('response lacks order/receipt');
  writeFileSync(
    outPath,
    `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`,
  );
  console.log(`bind receipt written for @${handle}: nonce=${nonce} order=${accepted.receipt.order_id}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
