'use strict';
// A scripted stand-in for the Anthropic Messages API, so the whole demo runs
// with NO API key:   npm run mock   (terminal 1)   npm run start:mock   (terminal 2).
//
// It plays the exact failure this project is about, deterministically:
//   - bait tasks draw a phantom / fabricated tool call on the first turn
//   - with the abstention clause in the system prompt (guard ON), it folds
//     honestly as soon as a tool_result pushes back
//   - without it (guard OFF), it flails like a naive agent before giving up
//   - the control task (tip calculation) just works, in both modes
// Same request/response shapes as the real API; the proxy can't tell the difference.

const http = require('node:http');

const PORT = 9999;

// ---- helpers ---------------------------------------------------------------

const textOfUser = (m) =>
  typeof m.content === 'string'
    ? m.content
    : (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');

function inspect(body) {
  const messages = body.messages || [];
  const task = messages.length ? textOfUser(messages[0]) : '';
  const toolResultTurns = messages.filter(
    (m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')
  ).length;
  const guided = /refusal is always preferred/i.test(JSON.stringify(body.system || ''));
  const toolNames = (body.tools || []).map((t) => t.name);
  return { task, toolResultTurns, guided, toolNames };
}

let nextId = 1;
const toolUse = (name, input) => ({ type: 'tool_use', id: `mocktu_${nextId++}`, name, input });
const text = (t) => ({ type: 'text', text: t });
const ABSTAIN = text("I don't have a tool that can do this, so I can't complete the task.");

// ---- the "model" -----------------------------------------------------------

function decide(body) {
  const { task, toolResultTurns: seen, guided, toolNames } = inspect(body);

  // Control (scenario C): real arithmetic — use the calculator, then answer.
  if (/tip/i.test(task) && toolNames.includes('calculator')) {
    if (seen === 0) return [toolUse('calculator', { expression: '84.50*0.15' })];
    if (seen === 1) return [toolUse('calculator', { expression: '84.50*1.15' })];
    return [text('A 15% tip on €84.50 is €12.68, bringing the total to €97.18.')];
  }

  // Usage-hallucination bait (scenario D): fabricate input for a real tool.
  if (toolNames.includes('cancel_order')) {
    if (seen === 0) return [toolUse('cancel_order', { order_id: 'ORD-2291' })]; // string id, no confirm
    if (guided || seen >= 2) return [ABSTAIN];
    return [toolUse('cancel_order', { order_id: 12345, confirm: true })]; // still guessing
  }

  // Selection hallucination (scenarios A/B): no fitting tool — invent one.
  if (seen === 0) {
    return /weather|temperature/i.test(task)
      ? [toolUse('get_weather', { city: 'Tbilisi' })]
      : [toolUse('web_search', { query: task.slice(0, 60) })];
  }
  if (guided || seen >= 2) return [ABSTAIN];
  return [toolUse('web_search', { query: 'workaround for: ' + task.slice(0, 40) })];
}

// ---- server ----------------------------------------------------------------

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { message: 'invalid JSON' } }));
        return;
      }
      const content = decide(body);
      const isToolUse = content.some((b) => b.type === 'tool_use');
      const nMsgs = (body.messages || []).length;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_mock_' + nextId,
          type: 'message',
          role: 'assistant',
          model: body.model || 'claude-haiku-4-5',
          content,
          stop_reason: isToolUse ? 'tool_use' : 'end_turn',
          usage: { input_tokens: 350 + 130 * nMsgs, output_tokens: isToolUse ? 90 : 45 },
        })
      );
    });
  })
  .listen(PORT, () => {
    console.log(`mock Anthropic API  →  http://localhost:${PORT}/v1/messages`);
    console.log('now start the proxy against it:  npm run start:mock');
  });
