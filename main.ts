// Sandbox entrypoint for predicted-perps-week-01 (Node 22, stdlib only).
// The grading sandbox has no network and no secrets; it only needs the
// bind receipt, so this copies PREDICTED.json from the repository root
// (/bot) to /output/PREDICTED.json, byte for byte. The live bot in
// node/bot.mjs runs on the entrant's own machine during the race.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const sourcePath = join(botDir, 'PREDICTED.json');

// Fail loudly on a malformed bind receipt instead of copying garbage
// into /output: the grader can only credit a receipt that parses and
// carries a handle, an order and a signed receipt.
try {
  const receipt = JSON.parse(readFileSync(sourcePath, 'utf8'));
  if (!receipt.handle || !receipt.order?.client_order_id || !receipt.receipt?.signature) {
    throw new Error('bind receipt is missing handle, order id or signature');
  }
} catch (err) {
  console.error(`PREDICTED.json in ${botDir} is not a valid bind receipt: ${(err as Error).message}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(sourcePath, join(outputDir, 'PREDICTED.json'));
  console.log(`PREDICTED.json copied from ${botDir} to ${outputDir}`);
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
