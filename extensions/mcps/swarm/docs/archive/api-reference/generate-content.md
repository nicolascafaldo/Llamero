# generateContent

Generate a model response from `contents`.

```
POST https://generativelanguage.googleapis.com/v1beta/{model=models/*}:generateContent
```

Companion method: `:streamGenerateContent` (add `?alt=sse` for server-sent events).

## Request body

```json
{
  "contents": [
    {
      "role": "user",
      "parts": [{ "text": "Explain embeddings in one sentence." }]
    }
  ],
  "systemInstruction": {
    "parts": [{ "text": "You are concise." }]
  },
  "generationConfig": {
    "temperature": 0.7,
    "maxOutputTokens": 512,
    "responseMimeType": "text/plain"
  },
  "safetySettings": [
    { "category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_MEDIUM_AND_ABOVE" }
  ],
  "tools": [{ "functionDeclarations": [ /* ... */ ] }]
}
```

## Fields

| Field | Description |
|-------|-------------|
| `contents` | Conversation turns: `Content` objects with `role` (`user` or `model`) and `parts` |
| `systemInstruction` | `Content` that sets behavior for the whole request |
| `generationConfig` | Sampling and output controls (see `type-reference/generation-config`) |
| `safetySettings` | Per-category safety thresholds |
| `tools` | Function declarations, Google Search grounding, code execution, etc. |
| `toolConfig` | Function calling mode |
| `cachedContent` | Resource name of a cached prefix |

## Response

A `GenerateContentResponse`; see `type-reference/generate-content-response`.

## Examples

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Explain embeddings in one sentence.",
)
```

```bash
curl "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Explain embeddings in one sentence."}]}]}'
```
