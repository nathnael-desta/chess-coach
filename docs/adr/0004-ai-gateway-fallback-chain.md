# Default to Cloudflare Workers AI Neurons with optional BYO Google AI Studio key

To keep coaching free and respect **Player** privacy by default, we route all **Coaching Note** generation through Cloudflare AI Gateway with this chain:

1. **Optional BYO key (owner or opt-in Player):** Google AI Studio (Flash / Flash-Lite) via Cloudflare AI Gateway.
2. **Default (no external key set):** Cloudflare Workers AI (10,000 free Neurons/day).
3. **Always-available floor:** Deterministic **Evidence Packet** template (zero LLM).

## Considered Options

- Google AI Studio free tier as the default for all **Players** — rejected because free-tier prompts/games may be used to improve Google's products, and 5–15 RPM caps throttle shared usage.
- Workers AI only with no BYO slot — rejected because the owner and power users want higher quality/headroom with their own Google AI Studio key.

## Consequences

- Default **Players** never send game data to Google AI Studio's free tier unless they explicitly opt in with their own key.
- AI Gateway caching and logs track Neuron/token usage and prevent duplicate narration calls.
- Every LLM failure, quota cap, or failed **Faithfulness Check** degrades cleanly to the deterministic template.
