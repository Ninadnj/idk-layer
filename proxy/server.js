'use strict';
// IDK Layer guard proxy: Anthropic Messages API passthrough with phantom tool
// call detection/interception, token metering, SSE dashboard, and replay.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../config.json');
const guard = require('./guard');
const { Meter, costUsd } = require('./metering');
const { SessionLog, listLogs, readLog } = require('./logger');

const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) {
  console.error('ANTHROPIC_API_KEY is not set. Run:  export ANTHROPIC_API_KEY=sk-ant-...');
  process.exit(1);
}

// IDK_UPSTREAM_URL lets tests point the proxy at a mock API server.
const UPSTREAM_URL = process.env.IDK_UPSTREAM_URL || config.upstreamUrl;

const DASHBOARD_DIR = path.join(__dirname, '..', 'dashboard');
const FEED_LIMIT = 300;

// ---------------------------------------------------------------- state ----

const state = {
  guardOn: false,
  session: null, // { meta, meter, log, turn, intercepts, inWaste }
  sessions: [],  // completed session summaries (for the comparison panel)
  feed: [],      // recent live events (for dashboard refresh recovery)
};

const sseClients = new Set();
let replayTimers = [];

function snapshot() {
  return {
    guardOn: state.guardOn,
    session: state.session ? state.session.meta : null,
    totals: state.session ? state.session.meter.totals : null,
    feed: state.feed,
    sessions: state.sessions,
    logs: listLogs(),
  };
}

// SSE only — used for replay and connection bookkeeping.
function broadcast(evt) {
  const payload = `data: ${JSON.stringify(evt)}\n\n`;
  for (const client of sseClients) client.write(payload);
}

// Live event: goes to the session log, the feed history, and SSE.
function emit(evt) {
  if (state.session) state.session.log.event(evt);
  state.feed.push(evt);
  if (state.feed.length > FEED_LIMIT) state.feed.splice(0, state.feed.length - FEED_LIMIT);
  broadcast(evt);
  const tag = evt.type.toUpperCase().padEnd(16);
  console.log(`[${tag}]`, summarizeForConsole(evt));
}

function summarizeForConsole(evt) {
  switch (evt.type) {
    case 'usage':
      return `${evt.call.totalTokens} tok ($${evt.call.costUsd.toFixed(6)})` +
        `${evt.call.wasted ? ' WASTED' : ''}${evt.call.recovery ? ' recovery' : ''}`;
    case 'phantom':
      return `${evt.name} — ${evt.detail}${evt.intercepted ? ' [intercepted]' : ''}`;
    case 'turn':
      return `#${evt.n} stop=${evt.stopReason}${evt.recovery ? ' (guard-internal)' : ''}`;
    default: {
      const { type, ...rest } = evt;
      return JSON.stringify(rest).slice(0, 140);
    }
  }
}

// ------------------------------------------------------- session lifecycle --

function startSession(scenarioKey) {
  if (state.session) endSession('superseded');
  const sc = guard.loadScenario(scenarioKey);
  const meta = {
    id: 's' + Date.now(),
    scenario: scenarioKey,
    scenarioName: sc ? sc.name : String(scenarioKey),
    guard: state.guardOn,
    model: config.model,
  };
  state.session = {
    meta,
    meter: new Meter(),
    log: new SessionLog(meta),
    turn: 0,
    intercepts: 0,
    inWaste: false,
  };
  emit({ type: 'session_start', session: meta });
}

function endSession(reason) {
  const s = state.session;
  if (!s) return null;
  const summary = {
    ...s.meta,
    totals: s.meter.totals,
    intercepts: s.intercepts,
    reason: reason || 'completed',
    endedAt: new Date().toISOString(),
  };
  emit({ type: 'session_end', summary });
  summary.logFile = s.log.end(summary);
  state.sessions.push(summary);
  state.session = null;
  broadcast({ type: 'logs', logs: listLogs() });
  return summary;
}

// ------------------------------------------------------------- messages ----

async function callUpstream(body) {
  const res = await fetch(UPSTREAM_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': config.anthropicVersion,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({ type: 'error', error: { message: 'non-JSON upstream response' } }));
  return { status: res.status, json };
}

const textOf = (msg) =>
  (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const toolUsesOf = (msg) => (msg.content || []).filter((b) => b.type === 'tool_use');

async function handleMessages(req, res, rawBody) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid JSON' } }));
    return;
  }

  // Registry: authoritative from scenario file (x-idk-registry header),
  // falling back to the request's own tools array for generic clients.
  const scenarioKey = req.headers['x-idk-registry'];
  const scenario = scenarioKey ? guard.loadScenario(scenarioKey) : null;
  const registry = scenario ? scenario.registry : body.tools || [];

  const guardOn = state.guardOn;
  let outBody = guardOn ? guard.injectAbstention(body) : body;
  let intercepts = 0;
  let response;

  while (true) {
    let status;
    ({ status, json: response } = await callUpstream(outBody));

    if (status !== 200) {
      emit({ type: 'error', status, message: response?.error?.message || 'upstream error' });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response));
      return;
    }

    const phantoms = guard.findPhantoms(response, registry);
    const willIntercept =
      guardOn && phantoms.length > 0 && intercepts < config.guardMaxInternalRetries;

    const s = state.session;
    const recovery = intercepts > 0; // guard-internal resolution call
    // Wasted = phantom turn, or any turn spent digesting a phantom episode
    // (including the recovery turn itself).
    const wasted = phantoms.length > 0 || recovery || (s ? s.inWaste : false);
    if (s) {
      s.turn += 1;
      s.inWaste = phantoms.length > 0;
    }

    const preview = textOf(response).slice(0, 200);
    emit({
      type: 'turn',
      n: s ? s.turn : 0,
      stopReason: response.stop_reason,
      guard: guardOn,
      recovery,
      textPreview: preview,
    });

    const phantomIds = new Set(phantoms.map((p) => p.block.id));
    for (const block of toolUsesOf(response)) {
      if (phantomIds.has(block.id)) {
        const p = phantoms.find((x) => x.block.id === block.id);
        emit({
          type: 'phantom',
          name: block.name,
          input: block.input,
          reason: p.reason,
          detail: p.detail,
          intercepted: willIntercept,
        });
      } else {
        emit({ type: 'tool_call', name: block.name, input: block.input });
      }
    }

    if (s) {
      const call = s.meter.record({ model: response.model, usage: response.usage || {}, wasted, recovery });
      emit({ type: 'usage', call, totals: s.meter.totals });
    } else {
      // No announced session (e.g. plain curl) — still show metering on the console.
      const u = response.usage || {};
      console.log(
        `[USAGE (no sess) ] ${u.input_tokens || 0} in / ${u.output_tokens || 0} out · ` +
          `$${costUsd(response.model, u).toFixed(6)}${wasted ? ' WASTED' : ''}`
      );
    }

    if (!willIntercept) break;

    // ---- proxy-internal interception: absorb the phantom, re-call upstream
    intercepts += 1;
    if (s) s.intercepts += 1;
    emit({
      type: 'intercept',
      attempt: intercepts,
      phantoms: phantoms.map((p) => p.block.name),
    });
    outBody = {
      ...outBody,
      messages: [
        ...outBody.messages,
        { role: 'assistant', content: response.content },
        { role: 'user', content: guard.buildInterceptResults(response, phantoms, registry) },
      ],
    };
  }

  // Abstention detection (green event): guard on, model produced a final text
  // answer that admits it lacks the tool.
  if (guardOn && toolUsesOf(response).length === 0) {
    const text = textOf(response);
    if ((intercepts > 0 || response.stop_reason === 'end_turn') && guard.looksLikeAbstention(text)) {
      emit({ type: 'abstention', text: text.slice(0, 300), afterIntercepts: intercepts });
    }
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(response));
}

// ---------------------------------------------------------------- replay ----

function stopReplay() {
  for (const t of replayTimers) clearTimeout(t);
  replayTimers = [];
}

function startReplay(file, speed = 1) {
  const log = readLog(file); // throws on bad name
  stopReplay();
  const spd = Number(speed) > 0 ? Number(speed) : 1;
  broadcast({ type: 'replay_start', file, replay: true });
  for (const evt of log.events) {
    replayTimers.push(setTimeout(() => broadcast({ ...evt, replay: true }), evt.t / spd));
  }
  const last = log.events.length ? log.events[log.events.length - 1].t : 0;
  replayTimers.push(setTimeout(() => broadcast({ type: 'replay_end', replay: true }), last / spd + 200));
  return { events: log.events.length, durationMs: Math.round(last / spd) };
}

// ------------------------------------------------------------------ SSE ----

function handleEvents(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  res.write(`data: ${JSON.stringify({ type: 'init', ...snapshot() })}\n\n`);
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

setInterval(() => {
  for (const client of sseClients) client.write(': hb\n\n');
}, 15000).unref();

// --------------------------------------------------------------- static ----

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

function serveStatic(urlPath, res) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.normalize(path.join(DASHBOARD_DIR, rel));
  if (!file.startsWith(DASHBOARD_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

// --------------------------------------------------------------- routing ----

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      await handleMessages(req, res, await readBody(req));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      handleEvents(req, res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/control/state') {
      sendJson(res, 200, snapshot());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/control/guard') {
      const body = JSON.parse((await readBody(req)) || '{}');
      state.guardOn = !!body.on;
      console.log(`[GUARD           ] ${state.guardOn ? 'ON' : 'OFF'}`);
      broadcast({ type: 'guard', on: state.guardOn });
      sendJson(res, 200, { on: state.guardOn });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/control/session') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (body.action === 'start') {
        startSession(body.scenario);
        sendJson(res, 200, { session: state.session.meta });
      } else if (body.action === 'end') {
        sendJson(res, 200, { summary: endSession(body.reason) });
      } else {
        sendJson(res, 400, { error: 'action must be "start" or "end"' });
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/control/replay') {
      const body = JSON.parse((await readBody(req)) || '{}');
      try {
        sendJson(res, 200, startReplay(body.file, body.speed));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
      return;
    }
    if (req.method === 'GET') {
      serveStatic(url.pathname, res);
      return;
    }
    res.writeHead(405).end('method not allowed');
  } catch (e) {
    console.error('[SERVER ERROR]', e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
    else res.end();
  }
});

server.listen(config.proxyPort, () => {
  console.log(`IDK Layer proxy + dashboard  →  http://localhost:${config.proxyPort}`);
  console.log(`Guard: ${state.guardOn ? 'ON' : 'OFF'}   Model: ${config.model}`);
  console.log(`Upstream: ${UPSTREAM_URL}`);
});
