# Text Generation

The core method is `generateContent`: you send `contents` (text and/or multimodal parts) to a model and get back a `GenerateContentResponse`.

## Basic request

```python
from google import genai

client = genai.Client()
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Write a one-paragraph product description for a travel mug.",
)
print(response.text)
```

```javascript
// Current SDK
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({});
const response = await ai.models.generateContent({
  model: "gemini-2.5-flash",
  contents: "Write a one-paragraph product description for a travel mug.",
});
console.log(response.text);
```

## REST

```bash
curl "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Hello"}]}]}'
```

## Controlling output

Pass a `GenerationConfig` (Python: `config=types.GenerateContentConfig(...)`) to control sampling and output:

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="List three names for a coffee shop.",
    config={"temperature": 0.9, "max_output_tokens": 200},
)
```

Common options: `temperature`, `top_p`, `top_k`, `candidate_count`, `max_output_tokens`, `stop_sequences`, `seed`, `response_mime_type`, `response_schema`. See `type-reference/generation-config`.

## Response shape

`response.candidates` holds one or more `Candidate` objects; each has `content.parts`, a `finish_reason`, and optional `safety_ratings`. `response.text` is a convenience that concatenates text parts of the first candidate. See `type-reference/generate-content-response`.

## Related

- `guides/streaming` for incremental output
- `guides/chat` for multi-turn conversations
- `guides/structured-output` for JSON responses
- `guides/function-calling` for tool use
