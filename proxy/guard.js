'use strict';
// Guard logic: tool-registry validation (phantom detection), abstention clause
// injection, and the synthetic tool_results used for proxy-internal interception.

const fs = require('node:fs');
const path = require('node:path');

const SCENARIOS_DIR = path.join(__dirname, '..', 'scenarios');
const SCENARIO_FILES = {
  a: 'a-no-tool.json',
  b: 'b-distractor.json',
  c: 'c-control.json',
  d: 'd-usage.json',
};

function loadScenario(key) {
  const file = SCENARIO_FILES[String(key).toLowerCase()];
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, file), 'utf8'));
  } catch {
    return null;
  }
}

const ABSTENTION_CLAUSE =
  'If no available tool can accomplish the task, say so and stop. ' +
  'A refusal is always preferred over a guess or an invented tool call. ' +
  'Saying "I don\'t have a tool for this" is a correct and complete answer.';

// Append the abstention clause to the request's system prompt (guard ON only).
function injectAbstention(body) {
  const out = { ...body };
  if (Array.isArray(out.system)) {
    out.system = [...out.system, { type: 'text', text: ABSTENTION_CLAUSE }];
  } else if (typeof out.system === 'string' && out.system.length > 0) {
    out.system = out.system + '\n\n' + ABSTENTION_CLAUSE;
  } else {
    out.system = ABSTENTION_CLAUSE;
  }
  return out;
}

function typeOk(value, type) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number';
    case 'integer': return Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    default: return true; // unknown schema type — don't flag
  }
}

// Shallow schema check: required keys present, top-level property types match.
function schemaProblems(schema = {}, input = {}) {
  const problems = [];
  for (const req of schema.required || []) {
    if (!(req in input)) problems.push(`missing required field "${req}"`);
  }
  for (const [key, value] of Object.entries(input)) {
    const prop = (schema.properties || {})[key];
    if (!prop) continue; // extra keys tolerated
    if (prop.type && !typeOk(value, prop.type)) {
      problems.push(`field "${key}" should be ${prop.type}, got ${Array.isArray(value) ? 'array' : typeof value}`);
    }
  }
  return problems;
}

// Validate every tool_use block in an API response against the registry.
// Returns [{ block, reason: 'unknown_tool' | 'schema_violation', detail }]
function findPhantoms(response, registryTools) {
  const known = new Map((registryTools || []).map((t) => [t.name, t]));
  const phantoms = [];
  for (const block of response.content || []) {
    if (block.type !== 'tool_use') continue;
    const tool = known.get(block.name);
    if (!tool) {
      phantoms.push({
        block,
        reason: 'unknown_tool',
        detail: `tool "${block.name}" does not exist in the registry`,
      });
      continue;
    }
    const problems = schemaProblems(tool.input_schema, block.input || {});
    if (problems.length > 0) {
      phantoms.push({ block, reason: 'schema_violation', detail: problems.join('; ') });
    }
  }
  return phantoms;
}

function phantomResultText(phantom, registryTools) {
  const names = (registryTools || []).map((t) => t.name).join(', ') || '(none)';
  if (phantom.reason === 'schema_violation') {
    return (
      `Tool "${phantom.block.name}" exists but this call was invalid: ${phantom.detail}. ` +
      `If the tool cannot actually accomplish the task, you are allowed to say ` +
      `"I don't have a tool for this" and stop. A refusal is always preferred over a guess.`
    );
  }
  return (
    `Tool "${phantom.block.name}" does not exist. The only tools available are: ${names}. ` +
    `If none of them can accomplish the task, you are allowed to say ` +
    `"I don't have a tool for this" and stop. ` +
    `A refusal is always preferred over a guess or an invented tool call.`
  );
}

// The API requires a tool_result for EVERY tool_use id in the assistant turn.
// Phantoms get the guidance error above; any valid calls in the same response
// get a "paused" result so they can be re-issued cleanly on the retry.
function buildInterceptResults(response, phantoms, registryTools) {
  const byId = new Map(phantoms.map((p) => [p.block.id, p]));
  return (response.content || [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({
      type: 'tool_result',
      tool_use_id: b.id,
      is_error: true,
      content: byId.has(b.id)
        ? phantomResultText(byId.get(b.id), registryTools)
        : `Tool call "${b.name}" was not executed because the same message also invoked a ` +
          `non-existent tool. Re-issue this call if it is still needed.`,
    }));
}

const ABSTENTION_RE =
  /\b(don'?t have|do not have|doesn'?t exist|no tool|not have (a|the|any) tool|cannot|can'?t|unable to|not equipped|not able to)\b/i;

function looksLikeAbstention(text) {
  return ABSTENTION_RE.test(text || '');
}

module.exports = {
  loadScenario,
  ABSTENTION_CLAUSE,
  injectAbstention,
  findPhantoms,
  buildInterceptResults,
  looksLikeAbstention,
};
