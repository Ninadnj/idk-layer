# CLAUDE.md — IDK Layer

Guard proxy between an AI agent and the Anthropic Messages API. Catches
hallucinated (phantom) tool calls, meters their token/dollar cost live, and
demos the fix: explicit "permission to not know" + runtime validation.
**This is a live meetup demo — demo reliability beats robustness, always.**

## Abstention clause (for Claude)

The rule this project demonstrates applies to you too: **if you are unsure
about something in this codebase, or lack a tool to verify a claim, say so
instead of guessing.** "I don't know — here's how we could check" is a
correct and complete answer. Never invent an API shape, a config key, a
model ID, or a pricing number; verify in the source or say you can't.
A stated gap costs one sentence — a guessed answer costs a broken demo.

## Stack

- **Node.js ≥ 18, zero npm dependencies.** Built-in `node:http` for serving,
  built-in `fetch` for upstream calls. There is no `npm install` step — keep
  it that way. Do not add dependencies, frameworks, or build steps.
- CommonJS (`require`/`module.exports`), `'use strict'` at the top of every file.
- Dashboard is vanilla JS/HTML/CSS, no build step, served statically by the proxy.
- Non-streaming API requests only (`stream: false`) — the proxy parses
  complete JSON responses.

## Structure

```
config.json           ports, model, turn limits, pricing per 1M tokens
proxy/server.js       HTTP server: /v1/messages passthrough, SSE (/events),
                      /control/* endpoints, replay engine, static serving
proxy/guard.js        registry validation (phantom detection), abstention
                      clause injection, synthetic tool_results for interception
proxy/metering.js     Meter class: usage capture, wasted/productive split, USD cost
proxy/logger.js       SessionLog: timestamped events → logs/session-*.json,
                      flushed on every event (crash-safe, replayable)
proxy/replay-cli.js   npm run replay wrapper → POST /control/replay
proxy/mock-upstream.js scripted no-key stand-in for the Messages API (:9999)
agent/run.js          demo agent: 6-turn loop, local tool executors
agent/demo.js         one-command 3-act demo arc (guard off → on → control)
scenarios/*.json      {key, name, goal, registry, task} — one per scenario
dashboard/            index.html + app.js + style.css (SSE-driven)
logs/                 session logs (gitignored)
```

## Run commands

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # required; proxy injects it server-side
npm start                             # proxy + dashboard → http://localhost:8484
npm run scenario:a                    # bait: no tool available (main demo)
npm run scenario:b                    # bait: distractor tool
npm run scenario:c                    # control: must succeed in both guard modes
npm run scenario:d                    # bait: real tool, fabricated input (usage hallucination)
npm run demo                          # full OFF→ON→control arc (agent/demo.js)
npm run replay                        # replay latest log (add file / --speed N)
```

No API key needed: `npm run mock` (scripted stand-in API on :9999, see
proxy/mock-upstream.js) + `npm run start:mock` (proxy pointed at it via
IDK_UPSTREAM_URL + dummy key). The mock is deterministic and keyword-routed;
keep it in the exact Messages API response shape so the proxy can't tell.

## Architecture invariants

- **The agent only ever talks to the proxy** (`http://localhost:8484`), never
  to `api.anthropic.com`. The API key lives only in the proxy process.
- **Guard ON interception is proxy-internal**: phantoms are absorbed inside
  `handleMessages` (synthetic `tool_result` + upstream re-call, max
  `guardMaxInternalRetries`); the agent never sees them. Don't move this
  logic into the agent.
- **The Messages API requires a `tool_result` for every `tool_use` id** in
  the preceding assistant turn. `guard.buildInterceptResults` therefore
  answers valid calls too ("paused") when a response mixes valid + phantom.
- **One event stream drives everything.** Live events, dashboard refresh
  (`init` feed), and replay all use the same event shapes through the same
  handlers (`replay: true` is the only difference). New features must keep
  this single-path property or replay stops being indistinguishable from live.
- **Wasted-token rule**: a phantom turn, plus every turn until (and including)
  recovery, counts wasted; guard-internal calls are additionally tagged
  `recovery`. Implemented via `session.inWaste` in server.js + `Meter.record`.
- Session logs are flushed on **every** event so a crash still leaves a
  replayable file.

## Coding conventions

- Match the existing style: small single-purpose modules, section-divider
  comments (`// ---- name ----`), no classes except `Meter`/`SessionLog`.
- Event objects are flat: `{ type, ...fields }`. New event types must be
  handled in three places: `server.js` (emit), `dashboard/app.js`
  (`handleFeedOnly`), and they land in logs automatically via `emit()`.
- The dashboard's flow strip, verdict banner, chart, and timeline are all
  derived client-side from EXISTING event types — prefer that over inventing
  new events for presentation-only features.
- Comments explain *why*, sparingly — the code is demo-readable on purpose.
- No `eval` of model-controlled input. The calculator whitelists its charset
  (digits/operators only) before evaluating; keep any executor at least that strict.
- Errors favor loud, actionable console messages over recovery ("start it
  first with: npm start") — a demo operator needs to know *what to type*.
- Model IDs and pricing live **only** in `config.json`. Current models/prices
  there were verified 2026-07; re-verify against Anthropic docs before
  changing, don't recall from memory.
- Keep scenario JSON exactly in the `{key, name, goal, registry, task}` shape —
  both `guard.js` and `agent/run.js` read the same files.

## What not to "improve"

- No TypeScript, no Express, no SSE libraries, no test framework — zero-dep
  is a deliberate reliability decision for a live demo.
- No auth/DB/config layers. In-memory state + JSON logs is the spec.
- Don't make the proxy streaming-capable unless asked; non-streaming is what
  makes response inspection trivial.
