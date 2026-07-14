# Research context — why IDK Layer exists

Notes from a literature/industry sweep (July 2026). Each claim links to its source;
nothing here is recalled from memory.

## 1. Why models guess instead of saying "I don't know"

- OpenAI's [*Why Language Models Hallucinate*](https://openai.com/index/why-language-models-hallucinate/)
  ([paper](https://arxiv.org/pdf/2509.04664)) argues hallucination persists because
  training and evaluation **reward guessing over abstention**: benchmarks score
  "I don't know" the same as a wrong answer, so a model that always guesses beats a
  calibrated one. Their proposed fix — score abstention above error — is exactly the
  incentive IDK Layer's abstention clause gives the model at runtime.
- Follow-up work like [KARL](https://arxiv.org/pdf/2604.22779) (knowledge-boundary-aware
  RL) trains models to know their own limits; IDK Layer demonstrates the same principle
  without retraining, purely at the proxy layer.

## 2. Tool hallucination is its own failure class — with a taxonomy

- [*Reducing Tool Hallucination via Reliability Alignment*](https://arxiv.org/abs/2412.04141)
  (ICML 2025, [code](https://github.com/X-LANCE/ToolHallucination)) splits tool
  hallucinations into **tool *selection* hallucination** (picking/inventing a tool that
  doesn't fit) and **tool *usage* hallucination** (right tool, fabricated or invalid
  input). Their RelyToolBench benchmark and *Relign* framework expand the action space
  with "indecisive actions" — defer, clarify, refuse — the training-time analogue of
  this project's guard.
  - **Scenarios A/B are selection hallucination. Scenario D is usage hallucination.**
- [ToolBeHonest](https://arxiv.org/pdf/2406.20015) is a multi-level diagnostic benchmark
  for exactly this ("be honest about what your tools can do").

## 3. 2026: the problem got worse, not better

- The ICLR 2026 "Reasoning Trap" result: making models reason harder **amplifies** tool
  hallucination (via [Lakera's 2026 hallucination guide](https://www.lakera.ai/blog/guide-to-hallucinations-in-large-language-models)
  and the [April 2026 digest](https://asanify.com/blog/news/ai-agent-hallucination-april-29-2026/)).
- Detection is weak: on the AgentHallu benchmark, top models localize the failing step
  only 41.1% of the time overall — and **11.6%** for tool-use hallucinations specifically
  (same digest). Post-hoc detection being this bad is the argument for *runtime
  prevention* (a registry check is deterministic; a judge model is not).
- Hallucinations **propagate**: a bad tool decision at step 2 poisons step 7
  ([AgentProp-Bench](https://arxiv.org/pdf/2604.16706),
  [survey of multi-tool orchestration](https://arxiv.org/html/2603.22862v2)).
- IBM IBV (2026, 2,000 tech execs): organizations averaged **54 AI-agent incidents
  needing human intervention** in the past year, 17% high-severity (via the same
  [digest](https://asanify.com/blog/news/ai-agent-hallucination-april-29-2026/)).
- Interpretability angle: phantom tool selection is visible in model internals
  ([Amazon Science](https://www.amazon.science/publications/internal-representations-as-indicators-of-hallucinations-in-agent-tool-selection),
  [residual-stream decoding](https://arxiv.org/pdf/2605.25310)) — but that requires
  model access; a proxy needs only the API traffic.
- Security angle: hallucinated identifiers are already an attack surface —
  [Unit 42 on "phantom squatting"](https://unit42.paloaltonetworks.com/phantom-squatting-hallucinated-web-domains/)
  (registering domains models hallucinate). A phantom tool name that an attacker
  *registers* becomes a real call — one more reason to validate against an allowlist.

## 4. Where IDK Layer sits in the 2026 guardrail landscape

Production stacks converge on the same shape as this demo — a validation layer between
agent and model/tools:

- [NVIDIA NeMo Guardrails](https://toolhalla.ai/blog/ai-agent-guardrails-io-validation-2026)
  runs as a proxy microservice with *execution rails* validating tool invocations.
- Guardrails AI, Instructor+Pydantic, and similar middleware validate outputs in-process
  ([Galileo's 2026 guardrails roundup](https://galileo.ai/blog/best-ai-agent-guardrails-solutions)).
- Proxy-based observability (e.g. Helicone) does the token/cost metering half
  ([Braintrust's 2026 observability guide](https://www.braintrust.dev/articles/best-ai-observability-tools-2026)).

IDK Layer is the **teaching-sized** version of that stack: one file of guard logic,
one file of metering, live dollars on screen — small enough to read in full, honest
enough to demo the real failure.

## Positioning in one line

> Post-hoc hallucination detection is unreliable (11.6% step-localization on tool-use
> failures); registry validation at the proxy is deterministic — and pairing it with
> explicit permission to abstain removes the incentive to guess that training created.
