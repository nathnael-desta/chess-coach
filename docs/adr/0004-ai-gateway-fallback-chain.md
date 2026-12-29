# Route LLM narration through Cloudflare AI Gateway with deterministic fallback

To stay on free tiers without losing reliability when hitting rate limits, we decided to route all **Coaching Note** generation through Cloudflare AI Gateway with a three-step chain: Google AI Studio (Flash / Flash-Lite free tier) primary → Cloudflare Workers AI (10,000 free Neurons/day) fallback → deterministic **Evidence Packet** template fallback.

## Considered Options

- Direct Google AI Studio calls only — rejected because free-tier RPM caps (5–15 RPM) and outages would break coaching, and direct calls lose Gateway caching/observability.
- Workers AI only — rejected as primary because 10k Neurons/day limits headroom once multiple **Players** join.

## Consequences

- Google AI Studio's free tier allows prompt content to be used to improve Google's products; never include secrets, tokens, or personal profile data in prompts (switch primary to paid/no-training tier before handling sensitive private data).
- AI Gateway logs and caching give immediate visibility into token/Neuron usage and help keep repeated queries free.
