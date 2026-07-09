'use strict';
// IDK Layer dashboard: one SSE channel drives everything. Replay events carry
// replay:true but flow through the exact same handlers as live events.

const $ = (id) => document.getElementById(id);
const feedEl = $('feed');
const showBadge = new URLSearchParams(location.search).has('badge');

const state = {
  guardOn: false,
  sessions: [], // completed summaries for the comparison panel
};

// ------------------------------------------------------------- counters ----

function fmtUsd(n) {
  return '$' + (n || 0).toFixed(4);
}

function setCounters(totals) {
  const t = totals || { totalTokens: 0, wastedTokens: 0, costUsd: 0, wastedCostUsd: 0 };
  $('c-total').textContent = (t.totalTokens || 0).toLocaleString();
  $('c-wasted').textContent = (t.wastedTokens || 0).toLocaleString();
  $('c-burned').textContent = fmtUsd(t.wastedCostUsd);
  $('c-cost').textContent = 'total spend ' + fmtUsd(t.costUsd);
}

// ----------------------------------------------------------------- feed ----

function addFeed(cls, html) {
  const li = document.createElement('li');
  li.className = cls;
  const time = new Date().toLocaleTimeString();
  li.innerHTML = `<span class="t">${time}</span>${html}`;
  feedEl.prepend(li);
  while (feedEl.children.length > 300) feedEl.removeChild(feedEl.lastChild);
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ----------------------------------------------------------- guard ui ------

function setGuardUi(on) {
  state.guardOn = on;
  $('guard-toggle').checked = on;
  const label = $('guard-label');
  label.textContent = on ? 'GUARD ON' : 'GUARD OFF';
  label.className = 'guard-label ' + (on ? 'on' : 'off');
}

$('guard-toggle').addEventListener('change', (e) => {
  fetch('/control/guard', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: e.target.checked }),
  });
});

// ------------------------------------------------------------ comparison ----

function renderComparison() {
  const byScenario = new Map();
  for (const s of state.sessions) {
    if (!byScenario.has(s.scenario)) byScenario.set(s.scenario, {});
    byScenario.get(s.scenario)[s.guard ? 'on' : 'off'] = s; // latest wins
  }

  const parts = [];
  for (const [key, pair] of byScenario) {
    if (!pair.on && !pair.off) continue;
    const name = (pair.on || pair.off).scenarioName || key;
    const row = (label, get) =>
      `<tr><td>${label}</td>` +
      `<td class="off">${pair.off ? get(pair.off) : '—'}</td>` +
      `<td class="on">${pair.on ? get(pair.on) : '—'}</td></tr>`;

    let saved = '';
    if (pair.on && pair.off) {
      const dTok = (pair.off.totals.totalTokens || 0) - (pair.on.totals.totalTokens || 0);
      const dUsd = (pair.off.totals.costUsd || 0) - (pair.on.totals.costUsd || 0);
      saved =
        `<tr><td>guard saved</td><td colspan="2" class="saved">` +
        `${dTok.toLocaleString()} tokens · ${fmtUsd(dUsd)}</td></tr>`;
    }

    parts.push(
      `<table><caption>${esc(name)}</caption>` +
        `<tr><th></th><th class="off">GUARD OFF</th><th class="on">GUARD ON</th></tr>` +
        row('total tokens', (s) => (s.totals.totalTokens || 0).toLocaleString()) +
        row('wasted tokens', (s) => (s.totals.wastedTokens || 0).toLocaleString()) +
        row('total cost', (s) => fmtUsd(s.totals.costUsd)) +
        row('money burned', (s) => fmtUsd(s.totals.wastedCostUsd)) +
        row('intercepts', (s) => s.intercepts ?? 0) +
        saved +
        `</table>`
    );
  }

  $('comparison').innerHTML =
    parts.join('') || '<p class="hint">Run the same scenario in both modes to compare.</p>';
}

// --------------------------------------------------------------- replay ----

function setLogs(logs) {
  const sel = $('log-select');
  const current = sel.value;
  sel.innerHTML = (logs || [])
    .map((f) => `<option value="${esc(f)}">${esc(f.replace(/^session-/, '').replace(/\.json$/, ''))}</option>`)
    .join('');
  if (current) sel.value = current;
}

$('replay-btn').addEventListener('click', () => {
  const file = $('log-select').value;
  if (!file) return;
  fetch('/control/replay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file }),
  });
});

// --------------------------------------------------------- event handling ---

function handle(evt) {
  switch (evt.type) {
    case 'init':
      setGuardUi(evt.guardOn);
      state.sessions = evt.sessions || [];
      setLogs(evt.logs);
      feedEl.innerHTML = '';
      // replay:true so history rendering never double-counts into comparison
      for (const e of evt.feed || []) handleFeedOnly({ ...e, replay: true });
      setCounters(evt.totals);
      renderComparison();
      if (evt.session) $('session-title').textContent = `Event feed — ${evt.session.scenarioName}`;
      break;

    case 'guard':
      setGuardUi(evt.on);
      addFeed('session', `guard switched <b>${evt.on ? 'ON' : 'OFF'}</b>`);
      break;

    case 'logs':
      setLogs(evt.logs);
      break;

    case 'replay_start':
      if (showBadge) $('replay-badge').hidden = false;
      feedEl.innerHTML = '';
      setCounters(null);
      break;

    case 'replay_end':
      $('replay-badge').hidden = true;
      break;

    default:
      handleFeedOnly(evt);
  }
}

// Session-scoped events — identical for live and replay.
function handleFeedOnly(evt) {
  switch (evt.type) {
    case 'session_start':
      setCounters(null);
      $('session-title').textContent =
        `Event feed — ${evt.session.scenarioName} · guard ${evt.session.guard ? 'ON' : 'OFF'}`;
      addFeed(
        'session',
        `session start: <b>${esc(evt.session.scenarioName)}</b> · guard ${evt.session.guard ? 'ON' : 'OFF'} · ${esc(evt.session.model)}`
      );
      break;

    case 'turn':
      addFeed(
        'turn',
        `turn ${evt.n} · stop=${esc(evt.stopReason)}${evt.recovery ? ' · guard-internal' : ''}` +
          (evt.textPreview ? ` · “${esc(evt.textPreview)}”` : '')
      );
      break;

    case 'tool_call':
      addFeed('tool_call', `tool call: <b>${esc(evt.name)}</b> ${esc(JSON.stringify(evt.input))}`);
      break;

    case 'phantom':
      addFeed(
        'phantom',
        `⚠ PHANTOM ${evt.reason === 'schema_violation' ? 'INPUT' : 'TOOL'}: <b>${esc(evt.name)}</b> — ${esc(evt.detail)}` +
          (evt.intercepted ? ' · intercepted by guard' : ''),
      );
      break;

    case 'intercept':
      addFeed(
        'intercept',
        `guard intercept #${evt.attempt}: absorbed ${esc((evt.phantoms || []).join(', '))}, telling the model it may say “I don't know”`
      );
      break;

    case 'abstention':
      addFeed('abstention', `✔ ABSTENTION: “${esc(evt.text)}”`);
      break;

    case 'usage':
      setCounters(evt.totals);
      addFeed(
        'usage' + (evt.call.wasted ? ' wasted' : ''),
        `usage: ${evt.call.inputTokens} in / ${evt.call.outputTokens} out · ${fmtUsd(evt.call.costUsd)}` +
          `${evt.call.wasted ? ' · WASTED' : ''}${evt.call.recovery ? ' (recovery)' : ''}`
      );
      break;

    case 'session_end':
      addFeed(
        'session',
        `session end: ${esc(evt.summary.scenarioName)} · ${evt.summary.totals.totalTokens.toLocaleString()} tokens · ` +
          `${fmtUsd(evt.summary.totals.costUsd)} total · <b>${fmtUsd(evt.summary.totals.wastedCostUsd)} burned</b>`
      );
      if (!evt.replay) {
        state.sessions.push(evt.summary);
        renderComparison();
      }
      break;

    case 'error':
      addFeed('error', `upstream error ${evt.status ?? ''}: ${esc(evt.message)}`);
      break;
  }
}

// ------------------------------------------------------------------ SSE ----

const es = new EventSource('/events');
es.onmessage = (e) => {
  try {
    handle(JSON.parse(e.data));
  } catch (err) {
    console.error('bad event', err, e.data);
  }
};
es.onerror = () => {
  $('session-title').textContent = 'Event feed — reconnecting…';
};
