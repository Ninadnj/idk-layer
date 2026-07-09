'use strict';
// Replay CLI: node proxy/replay-cli.js [logs/session-....json] [--speed N]
// Defaults to the most recent session log. The dashboard shows the replay.

const config = require('../config.json');
const { listLogs } = require('./logger');

const PROXY = `http://localhost:${config.proxyPort}`;

async function main() {
  const args = process.argv.slice(2);
  const speedIdx = args.indexOf('--speed');
  const speed = speedIdx !== -1 ? Number(args[speedIdx + 1]) || 1 : 1;
  const fileArg = args.find((a) => a !== '--speed' && a !== String(speed));

  let file = fileArg;
  if (!file) {
    const logs = listLogs();
    if (logs.length === 0) {
      console.error('No session logs in logs/ yet. Run a scenario first.');
      process.exit(1);
    }
    file = logs[0];
    console.log(`No file given — replaying latest: ${file}`);
  }

  let res;
  try {
    res = await fetch(`${PROXY}/control/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file, speed }),
    });
  } catch {
    console.error(`Cannot reach the proxy at ${PROXY} — start it first with: npm start`);
    process.exit(1);
  }

  const body = await res.json();
  if (!res.ok) {
    console.error('Replay failed:', body.error || body);
    process.exit(1);
  }
  console.log(
    `Replaying ${body.events} events over ~${Math.round(body.durationMs / 1000)}s ` +
      `(speed ${speed}x). Watch: http://localhost:${config.proxyPort}`
  );
}

main();
