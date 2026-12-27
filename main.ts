// Sandbox entrypoint for predicted-perps-week-01 (Node 22, stdlib only).
// The grading sandbox has no network and no secrets; it only needs the
// bind receipt, so this copies PREDICTED.json from the repository root
// (/bot) to /output/PREDICTED.json, byte for byte. The live bot in
// node/bot.mjs runs on the entrant's own machine during the race.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
