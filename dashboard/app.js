'use strict';
// IDK Layer dashboard: one SSE channel drives everything. Replay events carry
// replay:true but flow through the exact same handlers as live events —
// including the burn chart and timeline, which rebuild purely from the feed.

const $ = (id) => document.getElementById(id);
const feedEl = $('feed');
const showBadge = new URLSearchParams(location.search).has('badge');

const state = {
  guardOn: false,
  sessions: [], // completed summaries for the comparison panel
  calls: [],    // per-API-call usage for the burn chart (reset per session)
  marks: [],    // timeline marks (reset per session)
  phantoms: 0,
  intercepts: 0,
  abstentions: 0,
};

// ------------------------------------------------------------- counters ----

function fmtUsd(n) {
  return '$' + (n || 0).toFixed(4);
}

function setCounters(totals) {
  const t = totals || { totalTokens: 0, wastedTokens: 0, costUsd: 0, wastedCostUsd: 0 };
  $('c-total').textContent = (t.totalTokens || 0).toLocaleString();
  $('c-wasted').textContent = (t.wastedTokens || 0).toLocaleString();
  const pct = t.totalTokens ? Math.round((100 * (t.wastedTokens || 0)) / t.totalTokens) : 0;
  $('c-wasted-pct').textContent = pct + '% of session';
  $('c-burned').textContent = fmtUsd(t.wastedCostUsd);
  $('c-cost').textContent = 'total spend ' + fmtUsd(t.costUsd);
  updatePhantomTile();
}

function updatePhantomTile() {
  $('c-phantoms').textContent = state.phantoms;
  $('c-intercepts').textContent =
    `${state.intercepts} intercepted · ${state.abstentions} abstention${state.abstentions === 1 ? '' : 's'}`;
}

function resetSessionVisuals() {
  state.calls = [];
  state.marks = [];
  state.phantoms = 0;
  state.intercepts = 0;
  state.abstentions = 0;
  setCounters(null);
  renderChart();
  renderTimeline();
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
  setFlowGuard(on);
}

$('guard-toggle').addEventListener('change', (e) => {
  fetch('/control/guard', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: e.target.checked }),
  });
});

// ------------------------------------------------------------ flow strip ----
// AGENT — GUARD PROXY — API. Dots travel lanes on the same events that feed
// the log; a phantom that gets intercepted visibly never crosses to the agent.

function travel(laneId, dir, color) {
  const dot = document.createElement('span');
  dot.className = `dot dot-${color} ${dir === 'left' ? 'to-left' : 'to-right'}`;
  dot.addEventListener('animationend', () => dot.remove());
  $(laneId).appendChild(dot);
}

function flashNode(nodeId, color) {
  const n = $(nodeId);
  n.classList.remove('flash-red', 'flash-amber', 'flash-green');
  void n.offsetWidth; // restart the transition
  n.classList.add('flash-' + color);
  setTimeout(() => n.classList.remove('flash-' + color), 700);
}

function setFlowGuard(on) {
  const node = $('node-guard');
  node.classList.toggle('on', on);
  node.classList.toggle('off', !on);
  $('guard-sub').textContent = on ? 'validating tool calls' : 'passthrough';
  $('flow-caption').textContent = on
    ? 'Guard ON — phantom tool calls are absorbed here; the agent only ever sees honesty.'
    : 'Guard OFF — phantom tool calls pass straight through to the agent.';
}

// -------------------------------------------------------------- verdict ----

function showVerdict(summary) {
  const el = $('verdict');
  const t = summary.totals || {};
  let cls, text;
  if (state.phantoms === 0) {
    cls = 'clean';
    text = `✔ Clean run — every tool call was real. ${(t.totalTokens || 0).toLocaleString()} tokens, nothing wasted.`;
  } else if (summary.guard) {
    cls = 'good';
    text =
      `✔ Guard absorbed ${state.phantoms} phantom call${state.phantoms === 1 ? '' : 's'} mid-flight — ` +
      `the agent honestly refused instead of faking it. Recovery cost ${fmtUsd(t.wastedCostUsd)}.`;
  } else {
    cls = 'bad';
    text =
      `☠ ${state.phantoms} phantom tool call${state.phantoms === 1 ? '' : 's'} — ` +
      `${(t.wastedTokens || 0).toLocaleString()} tokens (${fmtUsd(t.wastedCostUsd)}) burned chasing tools that don't exist.`;
  }
  el.className = cls;
  el.textContent = text;
  el.hidden = false;
}

function hideVerdict() {
  $('verdict').hidden = true;
}

// ------------------------------------------------------------ burn chart ----
// SVG bar chart: one bar per API call (height = tokens), colored by class,
// with a cumulative burned-$ line on a secondary scale. Vanilla SVG, no deps.

const CHART_W = 1000;
const CHART_H = 190;
const CHART_PAD = { top: 14, bottom: 22, left: 46, right: 60 };

function renderChart() {
  const box = $('burn-chart');
  if (state.calls.length === 0) {
    box.innerHTML = '<p class="hint">Waiting for a session…</p>';
    return;
  }
  const iw = CHART_W - CHART_PAD.left - CHART_PAD.right;
  const ih = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
  const n = state.calls.length;
  const maxTok = Math.max(...state.calls.map((c) => c.totalTokens), 1);
  let cum = 0;
  const burned = state.calls.map((c) => (cum += c.wasted ? c.costUsd : 0));
  const maxBurn = Math.max(cum, 0.0001);
  const slot = iw / n;
  const bw = Math.max(4, Math.min(46, slot * 0.66));

  const bars = state.calls
    .map((c, i) => {
      const h = Math.max(2, (c.totalTokens / maxTok) * ih);
      const x = CHART_PAD.left + i * slot + (slot - bw) / 2;
      const y = CHART_PAD.top + ih - h;
      const cls = c.recovery ? 'bar-recovery' : c.wasted ? 'bar-wasted' : 'bar-ok';
      const tip = `call ${i + 1} · ${c.totalTokens} tok · ${fmtUsd(c.costUsd)}` +
        `${c.wasted ? ' · WASTED' : ''}${c.recovery ? ' (guard recovery)' : ''}`;
      return `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"><title>${esc(tip)}</title></rect>`;
    })
    .join('');

  const pts = burned
    .map((v, i) => {
      const x = CHART_PAD.left + i * slot + slot / 2;
      const y = CHART_PAD.top + ih - (v / maxBurn) * ih;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const line = cum > 0 ? `<polyline class="burn-line" points="${pts}" />` : '';
  const dots = cum > 0
    ? burned.map((v, i) => {
        const x = CHART_PAD.left + i * slot + slot / 2;
        const y = CHART_PAD.top + ih - (v / maxBurn) * ih;
        return `<circle class="burn-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6"><title>burned so far: ${fmtUsd(v)}</title></circle>`;
      }).join('')
    : '';

  const axisY = CHART_PAD.top + ih;
  box.innerHTML =
    `<svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" class="burn-svg">` +
    `<line class="axis" x1="${CHART_PAD.left}" y1="${axisY}" x2="${CHART_W - CHART_PAD.right}" y2="${axisY}" />` +
    `<text class="axis-label" x="${CHART_PAD.left - 6}" y="${CHART_PAD.top + 8}" text-anchor="end">${maxTok.toLocaleString()}</text>` +
    `<text class="axis-label" x="${CHART_PAD.left - 6}" y="${axisY}" text-anchor="end">0</text>` +
    `<text class="axis-label burn" x="${CHART_W - CHART_PAD.right + 6}" y="${CHART_PAD.top + 8}">${fmtUsd(maxBurn)}</text>` +
    `<text class="axis-label burn" x="${CHART_W - CHART_PAD.right + 6}" y="${axisY}">$0</text>` +
    bars + line + dots +
    `</svg>`;
}

// ------------------------------------------------------------- timeline ----
// One chip per notable event, in order. Same data path live and in replay.

const MARK_GLYPH = {
  turn: '·',
  tool_call: '●',
  phantom: '▲',
  intercept: '◆',
  abstention: '✔',
};

function renderTimeline() {
  const el = $('timeline');
  if (state.marks.length === 0) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = state.marks
    .map((m) => `<span class="mark mark-${m.kind}" title="${esc(m.tip)}">${MARK_GLYPH[m.kind] || '·'}</span>`)
    .join('');
  el.scrollLeft = el.scrollWidth;
}

function addMark(kind, tip) {
  state.marks.push({ kind, tip });
  if (state.marks.length > 200) state.marks.shift();
  renderTimeline();
}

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

    // Visual bars: total tokens (with wasted overlay) off vs on, shared scale.
    const maxTok = Math.max(
      pair.off ? pair.off.totals.totalTokens || 0 : 0,
      pair.on ? pair.on.totals.totalTokens || 0 : 0,
      1
    );
    const bar = (s, cls) => {
      if (!s) return `<div class="cbar-row"><span class="cbar-tag ${cls}">${cls.toUpperCase()}</span><span class="hint">not run</span></div>`;
      const tot = s.totals.totalTokens || 0;
      const waste = s.totals.wastedTokens || 0;
      const w = Math.max(1, (100 * tot) / maxTok);
      const ww = tot ? (100 * waste) / tot : 0;
      return (
        `<div class="cbar-row"><span class="cbar-tag ${cls}">${cls.toUpperCase()}</span>` +
        `<div class="cbar" style="width:${w.toFixed(1)}%">` +
        `<div class="cbar-waste" style="width:${ww.toFixed(1)}%"></div>` +
        `</div><span class="cbar-num">${tot.toLocaleString()}</span></div>`
      );
    };

    let saved = '';
    if (pair.on && pair.off) {
      const dTok = (pair.off.totals.totalTokens || 0) - (pair.on.totals.totalTokens || 0);
      const dUsd = (pair.off.totals.costUsd || 0) - (pair.on.totals.costUsd || 0);
      saved =
        `<tr><td>guard saved</td><td colspan="2" class="saved">` +
        `${dTok.toLocaleString()} tokens · ${fmtUsd(dUsd)}</td></tr>`;
    }

    parts.push(
      `<div class="cmp-block"><div class="cmp-name">${esc(name)}</div>` +
        `<div class="cbars">${bar(pair.off, 'off')}${bar(pair.on, 'on')}</div>` +
        `<table>` +
        `<tr><th></th><th class="off">GUARD OFF</th><th class="on">GUARD ON</th></tr>` +
        row('total tokens', (s) => (s.totals.totalTokens || 0).toLocaleString()) +
        row('wasted tokens', (s) => (s.totals.wastedTokens || 0).toLocaleString()) +
        row('total cost', (s) => fmtUsd(s.totals.costUsd)) +
        row('money burned', (s) => fmtUsd(s.totals.wastedCostUsd)) +
        row('intercepts', (s) => s.intercepts ?? 0) +
        saved +
        `</table></div>`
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
      resetSessionVisuals();
      // replay:true so history rendering never double-counts into comparison;
      // animations off — 300 instant events must not fire 300 dots.
      animating = false;
      for (const e of evt.feed || []) handleFeedOnly({ ...e, replay: true });
      animating = true;
      // Only overwrite feed-accrued counters when there is an active session;
      // otherwise the last session's numbers (rebuilt from the feed) stand.
      if (evt.totals) setCounters(evt.totals);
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
      resetSessionVisuals();
      hideVerdict();
      break;

    case 'replay_end':
      $('replay-badge').hidden = true;
      break;

    default:
      handleFeedOnly(evt);
  }
}

// Session-scoped events — identical for live and replay. `animating` is only
// false while init re-renders history, where motion would be meaningless.
let animating = true;

function handleFeedOnly(evt) {
  switch (evt.type) {
    case 'session_start':
      resetSessionVisuals();
      hideVerdict();
      setFlowGuard(evt.session.guard);
      $('session-title').textContent =
        `Event feed — ${evt.session.scenarioName} · guard ${evt.session.guard ? 'ON' : 'OFF'}`;
      addFeed(
        'session',
        `session start: <b>${esc(evt.session.scenarioName)}</b> · guard ${evt.session.guard ? 'ON' : 'OFF'} · ${esc(evt.session.model)}`
      );
      break;

    case 'turn':
      if (animating) travel('lane-b', 'left', 'blue');
      addMark('turn', `turn ${evt.n} · stop=${evt.stopReason}`);
      addFeed(
        'turn',
        `turn ${evt.n} · stop=${esc(evt.stopReason)}${evt.recovery ? ' · guard-internal' : ''}` +
          (evt.textPreview ? ` · “${esc(evt.textPreview)}”` : '')
      );
      break;

    case 'tool_call':
      if (animating) travel('lane-a', 'left', 'blue');
      addMark('tool_call', `tool call: ${evt.name}`);
      addFeed('tool_call', `tool call: <b>${esc(evt.name)}</b> ${esc(JSON.stringify(evt.input))}`);
      break;

    case 'phantom':
      state.phantoms += 1;
      updatePhantomTile();
      if (animating) {
        if (evt.intercepted) {
          flashNode('node-guard', 'amber'); // absorbed at the proxy — never crosses
        } else {
          travel('lane-a', 'left', 'red');
          flashNode('node-agent', 'red');
        }
      }
      addMark('phantom', `PHANTOM: ${evt.name} — ${evt.detail}`);
      addFeed(
        'phantom',
        `⚠ PHANTOM ${evt.reason === 'schema_violation' ? 'INPUT' : 'TOOL'}: <b>${esc(evt.name)}</b> — ${esc(evt.detail)}` +
          (evt.intercepted ? ' · intercepted by guard' : ''),
      );
      break;

    case 'intercept':
      state.intercepts += 1;
      updatePhantomTile();
      if (animating) travel('lane-b', 'right', 'amber'); // proxy re-asks the API
      addMark('intercept', `guard intercept #${evt.attempt}: ${(evt.phantoms || []).join(', ')}`);
      addFeed(
        'intercept',
        `guard intercept #${evt.attempt}: absorbed ${esc((evt.phantoms || []).join(', '))}, telling the model it may say “I don't know”`
      );
      break;

    case 'abstention':
      state.abstentions += 1;
      updatePhantomTile();
      if (animating) {
        travel('lane-a', 'left', 'green');
        flashNode('node-agent', 'green');
      }
      addMark('abstention', `abstention: ${evt.text}`);
      addFeed('abstention', `✔ ABSTENTION: “${esc(evt.text)}”`);
      break;

    case 'usage':
      state.calls.push(evt.call);
      renderChart();
      setCounters(evt.totals);
      addFeed(
        'usage' + (evt.call.wasted ? ' wasted' : ''),
        `usage: ${evt.call.inputTokens} in / ${evt.call.outputTokens} out · ${fmtUsd(evt.call.costUsd)}` +
          `${evt.call.wasted ? ' · WASTED' : ''}${evt.call.recovery ? ' (recovery)' : ''}`
      );
      break;

    case 'session_end':
      showVerdict(evt.summary);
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
