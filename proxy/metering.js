'use strict';
// Token metering: per-call usage capture, productive/wasted classification, USD cost.

const config = require('../config.json');

// Pricing lookup by model-id prefix, so "claude-haiku-4-5-20251001" matches "claude-haiku-4-5".
function ratesFor(model) {
  for (const [prefix, rates] of Object.entries(config.pricing)) {
    if (model && model.startsWith(prefix)) return rates;
  }
  return { input: 0, output: 0 };
}

// USD cost of one API call's usage block.
// Cache writes bill at 1.25x input rate, cache reads at 0.1x.
function costUsd(model, usage = {}) {
  const r = ratesFor(model);
  const inRate = r.input / 1e6;
  const outRate = r.output / 1e6;
  return (
    (usage.input_tokens || 0) * inRate +
    (usage.cache_creation_input_tokens || 0) * inRate * 1.25 +
    (usage.cache_read_input_tokens || 0) * inRate * 0.1 +
    (usage.output_tokens || 0) * outRate
  );
}

function inputTokens(usage = {}) {
  return (
    (usage.input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) +
    (usage.cache_read_input_tokens || 0)
  );
}

class Meter {
  constructor() {
    this.totals = {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      wastedTokens: 0,
      recoveryTokens: 0,
      costUsd: 0,
      wastedCostUsd: 0,
    };
  }

  // wasted:   this call belongs to a hallucination episode (phantom turn, or the
  //           turns spent digesting it until recovery)
  // recovery: guard-internal resolution call (subset of wasted, shown separately)
  record({ model, usage, wasted, recovery }) {
    const inTok = inputTokens(usage);
    const outTok = (usage && usage.output_tokens) || 0;
    const total = inTok + outTok;
    const cost = costUsd(model, usage);

    const t = this.totals;
    t.calls += 1;
    t.inputTokens += inTok;
    t.outputTokens += outTok;
    t.totalTokens += total;
    t.costUsd += cost;
    if (wasted) {
      t.wastedTokens += total;
      t.wastedCostUsd += cost;
    }
    if (recovery) t.recoveryTokens += total;

    return {
      model,
      inputTokens: inTok,
      outputTokens: outTok,
      totalTokens: total,
      costUsd: cost,
      wasted: !!wasted,
      recovery: !!recovery,
    };
  }
}

module.exports = { Meter, costUsd, inputTokens };
