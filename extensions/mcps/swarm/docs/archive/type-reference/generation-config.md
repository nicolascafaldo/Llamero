# GenerationConfig

Controls sampling and output formatting for `generateContent`.

```python
from google.genai import types

config = types.GenerateContentConfig(
    temperature=0.7,
    top_p=0.95,
    top_k=40,
    candidate_count=1,
    max_output_tokens=1024,
    stop_sequences=["END"],
    seed=42,
)
```

## Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `temperature` | number | 1.0 | Randomness; range 0.0–2.0. Lower = more deterministic |
| `top_p` | number | 0.95 | Nucleus sampling: consider tokens within this cumulative probability |
| `top_k` | integer | model-specific | Only sample from the top k tokens |
| `candidate_count` | integer | 1 | Number of responses to generate |
| `max_output_tokens` | integer | model-specific | Cap on generated tokens (includes thinking where applicable) |
| `stop_sequences` | string[] | [] | Stop when any sequence is produced |
| `presence_penalty` | number | 0.0 | Penalize tokens already present |
| `frequency_penalty` | number | 0.0 | Penalize tokens by frequency so far |
| `seed` | integer | – | Best-effort determinism; identical requests may still differ |
| `response_mime_type` | string | `text/plain` | Set to `application/json` for JSON output |
| `response_schema` | schema | – | Shape of JSON output |
| `thinking_config` | `ThinkingConfig` | – | Thinking budget and inclusion |
| `system_instruction` | `Content` | – | Behavior instruction |
| `safety_settings` | `SafetySetting[]` | – | Per-category thresholds |
| `tools` | `Tool[]` | – | Function declarations, grounding, code execution |
| `cached_content` | string | – | Cached prefix resource name |

## Sampling tips

- Tune `temperature` first; adjust `top_p` only when needed.
- Do not set `temperature` to 0 expecting identical outputs across runs; the `seed` helps but is best-effort.
- `max_output_tokens` too low is a common cause of truncated answers (`finish_reason: MAX_TOKENS`).
