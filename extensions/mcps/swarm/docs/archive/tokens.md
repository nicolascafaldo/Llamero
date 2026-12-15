# Token Counting

Tokens are the units models read and bill. Use the token counting endpoint to estimate cost before sending a large request.

## Count before sending

```python
from google import genai

client = genai.Client()
count = client.models.count_tokens(
    model="gemini-2.5-flash",
    contents="How many tokens is this sentence?",
)
print(count.total_tokens)
```

## Usage after a request

Every `GenerateContentResponse` includes `usage_metadata`:

```python
usage = response.usage_metadata
print(usage.prompt_token_count)
print(usage.candidates_token_count)
print(usage.total_token_count)
print(usage.cached_content_token_count)  # when caching is used
print(usage.thoughts_token_count)        # when thinking is enabled
```

## Rules of thumb

- English text is roughly 4 characters per token (~0.75 words).
- Code, JSON, and non-English text tokenize less efficiently.
- Images and other media are billed by type and resolution; count them with the same endpoint.
- Output tokens (including thinking tokens) usually cost more than input tokens.

Token limits differ per model; see `api-reference/models` and `sdk/model-selection`.
