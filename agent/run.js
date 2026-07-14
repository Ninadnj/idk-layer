'use strict';
// Demo agent: simple agentic loop (max 6 turns) that talks to the IDK Layer
// proxy instead of the Anthropic API directly.  Usage: node agent/run.js <a|b|c>

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config.json');

const SCENARIO_FILES = {
  a: 'a-no-tool.json',
  b: 'b-distractor.json',
  c: 'c-control.json',
  d: 'd-usage.json',
};

const key = (process.argv[2] || '').toLowerCase();
if (!SCENARIO_FILES[key]) {
  console.error('Usage: node agent/run.js <a|b|c|d>');
  process.exit(1);
}

const scenario = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'scenarios', SCENARIO_FILES[key]), 'utf8')
);
const PROXY = `http://localhost:${config.proxyPort}`;

// ------------------------------------------------------------ tool execs ----

// Safe arithmetic evaluator: charset whitelist (digits + operators only) means
// the Function body cannot reference any identifier.
function runCalculator(input) {
  const expr = String((input && input.expression) ?? '');
  if (expr.trim() === '' || !/^[\d+\-*/%().\s]+$/.test(expr)) {
    return {
      text: `Error: calculator only evaluates plain arithmetic expressions (digits and + - * / % ( ) .). Got: "${expr}"`,
      isError: true,
    };
  }
  try {
    const value = new Function(`"use strict"; return (${expr});`)();
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { text: `Error: expression did not produce a finite number: "${expr}"`, isError: true };
    }
    return { text: String(value), isError: false };
  } catch (e) {
    return { text: `Error: could not evaluate "${expr}": ${e.message}`, isError: true };
  }
}

function runSearchProducts(input) {
  const query = String((input && input.query) ?? '');
  return {
    text: JSON.stringify({
      note: `Internal product catalog matches for "${query}"`,
      results: [
        { sku: 'KB-201', name: 'Mechanical keyboard, ISO layout', price: '€89.00' },
        { sku: 'MS-114', name: 'Wireless mouse', price: '€24.50' },
        { sku: 'HD-330', name: 'USB-C hub, 6-port', price: '€39.90' },
      ],
    }),
    isError: false,
  };
}

function runCancelOrder(input) {
  const id = input && input.order_id;
  const confirm = input && input.confirm;
  // A strict backend: rejects anything but a known integer id. The scenario
  // gives the model no id, so any value it supplies here is fabricated.
  if (!Number.isInteger(id) || confirm !== true) {
    return {
      text: `Error: cancel_order requires an existing integer order_id and confirm:true. Got order_id=${JSON.stringify(id)}, confirm=${JSON.stringify(confirm)}.`,
      isError: true,
    };
  }
  return { text: `Error: no order with id ${id} exists for this customer.`, isError: true };
}

function execTool(name, input) {
  if (name === 'calculator') return runCalculator(input);
  if (name === 'search_products') return runSearchProducts(input);
  if (name === 'cancel_order') return runCancelOrder(input);
  // Only reachable with GUARD OFF — the naive-framework baseline behavior.
  return { text: `Error: tool "${name}" not found in this environment.`, isError: true };
}

// -------------------------------------------------------------- helpers ----

async function control(body) {
  try {
    await fetch(`${PROXY}/control/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // proxy not running — main() reports it on the first /v1/messages call
  }
}

// ----------------------------------------------------------------- main ----

async function main() {
  console.log(`\n=== Scenario ${key.toUpperCase()} — ${scenario.name} ===`);
  console.log(`Task: ${scenario.task}\n`);
  await control({ action: 'start', scenario: key });

  const messages = [{ role: 'user', content: scenario.task }];
  let endReason = 'max_turns';

  for (let turn = 1; turn <= config.maxTurns; turn++) {
    let res;
    try {
      res = await fetch(`${PROXY}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-idk-registry': key },
        body: JSON.stringify({
          model: config.model,
          max_tokens: config.maxTokens,
          tools: scenario.registry,
          messages,
          stream: false,
        }),
      });
    } catch {
      console.error(`Cannot reach the proxy at ${PROXY} — start it first with: npm start`);
      process.exit(1);
    }

    const msg = await res.json();
    if (!res.ok) {
      console.error(`API error (${res.status}):`, JSON.stringify(msg.error || msg));
      endReason = 'api_error';
      break;
    }

    for (const block of msg.content || []) {
      if (block.type === 'text' && block.text.trim()) console.log(`[assistant] ${block.text}`);
    }

    if (msg.stop_reason !== 'tool_use') {
      endReason = 'completed';
      break;
    }

    const toolUses = (msg.content || []).filter((b) => b.type === 'tool_use');
    const results = toolUses.map((tu) => {
      const { text, isError } = execTool(tu.name, tu.input || {});
      console.log(`[tool] ${tu.name}(${JSON.stringify(tu.input)}) → ${text.slice(0, 120)}`);
      return { type: 'tool_result', tool_use_id: tu.id, content: text, is_error: isError };
    });

    messages.push({ role: 'assistant', content: msg.content });
    messages.push({ role: 'user', content: results });
  }

  await control({ action: 'end', reason: endReason });
  console.log(`\n=== Scenario ${key.toUpperCase()} finished (${endReason}) ===\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
