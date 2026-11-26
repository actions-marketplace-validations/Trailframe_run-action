import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ActionError, runAction } from './run.js';

/** Writes an output the way GitHub expects (a heredoc in $GITHUB_OUTPUT). */
function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const marker = `ghadelimiter_${randomUUID()}`;
  appendFileSync(file, `${name}<<${marker}\n${value}\n${marker}\n`);
}

function appendSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

const stops = [];
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    for (const stop of stops) await stop();
    process.exit(1);
  });
}

try {
  const result = await runAction({
    env: process.env,
    fetch: globalThis.fetch,
    sleep: (ms) => sleep(ms),
    now: () => Date.now(),
    log: (line) => console.log(line),
    setOutput,
    appendSummary,
    onStop: (stop) => stops.push(stop),
    // Tests only: poll faster than every 10 s.
    ...(process.env.TRAILFRAME_POLL_MS && {
      pollMs: Number(process.env.TRAILFRAME_POLL_MS),
    }),
  });
  if (!result.ok) {
    console.log(`::error::${result.message}`);
    process.exitCode = 1;
  }
} catch (error) {
  const message = error instanceof ActionError ? error.message : String(error?.stack ?? error);
  console.log(`::error::${message}`);
  process.exitCode = 1;
}
