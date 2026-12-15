# Streaming Responses

Streaming returns the response incrementally, which improves perceived latency for long outputs.

## Python

```python
from google import genai

client = genai.Client()
for chunk in client.models.generate_content_stream(
    model="gemini-2.5-flash",
    contents="Write a short story about a lighthouse.",
):
    print(chunk.text, end="")
```

## JavaScript

```javascript
// Current SDK
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({});
const stream = await ai.models.generateContentStream({
  model: "gemini-2.5-flash",
  contents: "Write a short story about a lighthouse.",
});
for await (const chunk of stream) {
  process.stdout.write(chunk.text ?? "");
}
```

## REST

Use `streamGenerateContent` with server-sent events:

```bash
curl "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Write a short story about a lighthouse."}]}]}'
```

Each SSE `data:` line is a partial `GenerateContentResponse`. Concatenate the text parts to get the full answer.

## Notes

- `finish_reason` normally arrives in the last chunk.
- Usage metadata may only be complete in the final chunk.
- Streaming does not change billing; tokens are counted the same way.
