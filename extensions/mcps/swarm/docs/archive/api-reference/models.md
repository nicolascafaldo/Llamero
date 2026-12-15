# Models API

List and inspect the models available to your API key.

## REST

```bash
curl "https://generativelanguage.googleapis.com/v1beta/models" \
  -H "x-goog-api-key: $GEMINI_API_KEY"

curl "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash" \
  -H "x-goog-api-key: $GEMINI_API_KEY"
```

## SDK

```python
for model in client.models.list():
    print(model.name, model.display_name, model.input_token_limit)

model = client.models.get(model="gemini-2.5-flash")
print(model.supported_actions)
```

## Model object

| Field | Description |
|-------|-------------|
| `name` | Resource name, e.g. `models/gemini-2.5-flash` |
| `display_name` | Human-readable name |
| `description` | Short summary |
| `input_token_limit` | Maximum input tokens |
| `output_token_limit` | Maximum output tokens |
| `supported_generation_methods` | e.g. `generateContent`, `embedContent`, `countTokens` |

## Notes

- Model availability changes over time; always list models instead of hard-coding names.
- Names in requests can be given with or without the `models/` prefix in most SDKs.
- Model aliases may point to different snapshots; pin a specific version for production reproducibility.
