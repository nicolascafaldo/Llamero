# Error Handling and Retries

The API uses standard HTTP status codes and JSON-RPC-style error bodies. Retry only what is safe to retry.

## Status codes

| Code | Status | Meaning | Retry? |
|------|--------|---------|--------|
| 400 | `INVALID_ARGUMENT` | Malformed request, bad schema, unsupported parameter | No |
| 401 | `UNAUTHENTICATED` | Missing or invalid API key | No |
| 403 | `PERMISSION_DENIED` | Key lacks access or region blocked | No |
| 404 | `NOT_FOUND` | Model or resource does not exist | No |
| 429 | `RESOURCE_EXHAUSTED` | Rate limit or quota exceeded | Yes, after backoff |
| 500 | `INTERNAL` | Server error | Yes |
| 503 | `UNAVAILABLE` | Overloaded / temporarily unavailable | Yes |
| 504 | `DEADLINE_EXCEEDED` | Timeout | Yes |

## SDK error types

Python (`google.genai.errors`):

```python
from google.genai import errors

try:
    response = client.models.generate_content(model="gemini-2.5-flash", contents="...")
except errors.ClientError as e:   # 4xx
    print(e.code, e.message)
except errors.ServerError as e:   # 5xx
    print(e.code, e.message)
```

Error objects expose `code`, `status`, and `message`.

## Retry with backoff

```python
import time, random

def with_retries(fn, attempts=3):
    for i in range(attempts):
        try:
            return fn()
        except errors.ServerError:
            if i == attempts - 1:
                raise
            time.sleep((2 ** i) + random.random())
```

Guidelines:

- Retry 429/5xx with exponential backoff and jitter.
- Honor `Retry-After` / `retry_after` when present.
- Do not retry 4xx errors other than 429; fix the request instead.
- Use idempotency where supported for non-idempotent operations.

See `type-reference/errors` for the full reference.
