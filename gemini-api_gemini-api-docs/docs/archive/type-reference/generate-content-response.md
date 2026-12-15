# GenerateContentResponse

The response object returned by `generateContent`.

## Shape

```json
{
  "candidates": [
    {
      "content": {
        "role": "model",
        "parts": [{ "text": "Paris is the capital of France." }]
      },
      "finishReason": "STOP",
      "index": 0,
      "safetyRatings": [
        { "category": "HARM_CATEGORY_HARASSMENT", "probability": "NEGLIGIBLE" }
      ]
    }
  ],
  "promptFeedback": { "blockReason": null },
  "usageMetadata": {
    "promptTokenCount": 12,
    "candidatesTokenCount": 9,
    "totalTokenCount": 21
  },
  "modelVersion": "gemini-2.5-flash"
}
```

## Fields

| Field | Type | Description |
|-------|------|-------------|
| `candidates` | `Candidate[]` | One per requested candidate; may be empty if the prompt was blocked |
| `promptFeedback` | `PromptFeedback` | Block reason and safety ratings for the input |
| `usageMetadata` | `UsageMetadata` | Token counts, including cached and thinking tokens |
| `modelVersion` | string | Model snapshot that served the request |

## Candidate

| Field | Type | Description |
|-------|------|-------------|
| `content` | `Content` | The generated turn (`role: "model"`) |
| `finishReason` | `FinishReason` | Why generation stopped (see `type-reference/finish-reason`) |
| `safetyRatings` | `SafetyRating[]` | Per-category probability and `blocked` flag |
| `citationMetadata` | `CitationMetadata` | Sources when grounding is used |
| `tokenCount` | integer | Tokens in this candidate |
| `index` | integer | Candidate position |

## Convenience accessors

SDKs provide `response.text` (concatenated text of the first candidate) and helpers for function calls. Check `finishReason` before trusting partial output.
