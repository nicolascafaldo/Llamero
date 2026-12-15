# SafetySetting

Per-category safety configuration.

```python
from google.genai import types

setting = types.SafetySetting(
    category="HARM_CATEGORY_DANGEROUS_CONTENT",
    threshold="BLOCK_ONLY_HIGH",
)
```

## Fields

| Field | Type | Description |
|-------|------|-------------|
| `category` | `HarmCategory` | Which harm category the setting applies to |
| `threshold` | `HarmBlockThreshold` | How aggressively to block |
| `method` | enum | Optional; `SEVERITY` for probability+severity based blocking where supported |

## HarmCategory

- `HARM_CATEGORY_HARASSMENT`
- `HARM_CATEGORY_HATE_SPEECH`
- `HARM_CATEGORY_SEXUALLY_EXPLICIT`
- `HARM_CATEGORY_DANGEROUS_CONTENT`
- `HARM_CATEGORY_CIVIC_INTEGRITY`

## HarmBlockThreshold

- `BLOCK_LOW_AND_ABOVE`
- `BLOCK_MEDIUM_AND_ABOVE`
- `BLOCK_ONLY_HIGH`
- `BLOCK_NONE`
- `OFF`

## Related types

`SafetyRating` appears in responses:

```json
{ "category": "HARM_CATEGORY_HARASSMENT", "probability": "LOW", "blocked": false }
```

`probability` values: `NEGLIGIBLE`, `LOW`, `MEDIUM`, `HIGH`. Some responses also include `severity`.
