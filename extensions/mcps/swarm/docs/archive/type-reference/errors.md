# Errors

The API returns standard gRPC-style status codes wrapped in HTTP responses.

## Error body

```json
{
  "error": {
    "code": 429,
    "message": "Resource has been exhausted (e.g. check quota).",
    "status": "RESOURCE_EXHAUSTED"
  }
}
```

## SDK error classes

Python (`google.genai.errors`):

| Class | HTTP range | Fields |
|-------|------------|--------|
| `ClientError` | 4xx | `code`, `status`, `message` |
| `ServerError` | 5xx | `code`, `status`, `message` |
| `APIError` | any | Base class |
| `UnknownFunctionCallArgumentError` | – | Raised for bad function call arguments |
| `UnsupportedFunctionError` | – | Raised for unknown function names |

```python
from google.genai import errors

try:
    response = client.models.generate_content(model="gemini-2.5-flash", contents="...")
except errors.ClientError as e:
    print("client error", e.code, e.status)
except errors.ServerError as e:
    print("server error", e.code, e.status)
```

## Common statuses

- `INVALID_ARGUMENT` (400) – bad request body, unknown model field, invalid schema
- `UNAUTHENTICATED` (401) – missing/invalid key
- `PERMISSION_DENIED` (403) – key not allowed
- `NOT_FOUND` (404) – model or file does not exist
- `RESOURCE_EXHAUSTED` (429) – rate limit or quota
- `INTERNAL` (500), `UNAVAILABLE` (503), `DEADLINE_EXCEEDED` (504) – transient; retry

Retry strategy: see `guides/retries`.
