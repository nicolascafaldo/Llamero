# Legacy Models and APIs

Older models and surfaces are kept for reference. Prefer current models (see `sdk/model-selection`).

## PaLM-era models (retired)

- `text-bison`, `chat-bison`, `code-bison`
- `embedding-001`

These used the `generateText`, `generateMessage`, and `generateEmbedding` methods and were superseded by Gemini models and `generateContent` / `embedContent`.

## Early Gemini models

- `gemini-1.0-pro` (and the earlier `gemini-pro` alias)
- `gemini-1.5-pro`, `gemini-1.5-flash`

They still illustrate core concepts (contents/parts, candidates, safety ratings), but newer models support larger context, thinking, and better tool use. Check `api-reference/models` for what your key can access today.

## Legacy SDK

`google-generativeai` (Python) is deprecated in favor of `google-genai`. Migration guide: `migration/python-sdk`.

## What changed over time

| Old | New |
|-----|-----|
| `generateText` / `generateMessage` | `generateContent` |
| `embedText` | `embedContent` |
| `models/gemini-pro` | Versioned Gemini models |
| `google-generativeai` | `google-genai` |

Always consult `api-reference/models` rather than assuming a retired name still resolves.
