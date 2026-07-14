'use strict';
// The whole stage arc in one command:  npm run demo
//   ACT 1  guard OFF — the agent chases a tool that doesn't exist (money burns)
//   ACT 2  guard ON  — same task, the phantom is absorbed, the agent says IDK
//   ACT 3  guard ON  — the control task still succeeds (no over-refusal)
// Requires the proxy to be running: npm start (or npm run mock + npm run start:mock).

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const config = require('../config.json');

const PROXY = `http://localhost:${config.proxyPort}`;

function act(title) {
  console.log('\n' + '─'.repeat(64));
  console.log(title);
  console.log('─'.repeat(64));
}

async function setGuard(on) {
  await fetch(`${PROXY}/control/guard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on }),
  });
}

function runScenario(key) {
  const r = spawnSync('node', [path.join(__dirname, 'run.js'), key], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}

const beat = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  try {
    await fetch(`${PROXY}/control/state`);
  } catch {
    console.error(`Cannot reach the proxy at ${PROXY} — start it first with: npm start`);
    console.error('(no API key? terminal 1: npm run mock   terminal 2: npm run start:mock)');
    process.exit(1);
  }

  console.log(`Dashboard: ${PROXY}  — keep it visible.`);

  act('ACT 1 — GUARD OFF: the agent chases a tool that does not exist');
  await setGuard(false);
  runScenario('a');
  await beat(1500);

  act('ACT 2 — GUARD ON: same task, now with permission to not know');
  await setGuard(true);
  runScenario('a');
  await beat(1500);

  act('ACT 3 — GUARD STILL ON: real work still succeeds (control)');
  runScenario('c');

  act(`Done. The OFF vs ON comparison is on the dashboard: ${PROXY}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
