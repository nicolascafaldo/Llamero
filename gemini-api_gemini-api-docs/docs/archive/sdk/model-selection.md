# Model Selection

Choose a model by capability, latency, and cost. Always confirm availability with `client.models.list()`; names and versions change.

## Families (as of this doc set)

| Model | Best for |
|-------|----------|
| `gemini-2.5-pro` | Hardest reasoning, long context, complex code |
| `gemini-2.5-flash` | Balanced quality, speed, and cost (default choice) |
| `gemini-2.5-flash-lite` | High-throughput, low-latency simple tasks |
| `gemini-2.0-flash` | Previous generation, still useful for simple work |
| `text-embedding-004` | Embeddings for search and clustering |
| Imagen models | Image generation |
| Veo models | Video generation |

## How to decide

1. Start with `gemini-2.5-flash`; move up to `pro` only if quality is insufficient.
2. Move down to `flash-lite` if latency or cost matters more than nuance.
3. Use an embedding model for vectors, never a chat model.
4. For images/video generation, pick the dedicated generation model.

## Capabilities to check

- Input modalities (text, image, audio, video, PDF)
- Max input/output tokens
- Thinking support
- Tool use (function calling, grounding)
- Structured output support

## Pinning

Production code should pin a concrete model version (e.g. `gemini-2.5-flash-001`) rather than an alias that may change under you. See `api-reference/models`.
