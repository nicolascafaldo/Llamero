# Cached Contents

Context caching stores a large prefix (documents, long instructions, media) so repeated requests reuse it at a lower input cost.

## Create a cache

```python
from google import genai

client = genai.Client()
cache = client.caches.create(
    model="gemini-2.5-flash",
    config={
        "contents": [{"role": "user", "parts": [{"file_data": {"file_uri": uri, "mime_type": "application/pdf"}}]}],
        "system_instruction": "Answer only from the attached document.",
        "ttl": "3600s",
    },
)
print(cache.name)
```

## Use it

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="What is the refund window?",
    config={"cached_content": cache.name},
)
```

## Manage

```python
client.caches.get(name=cache.name)
client.caches.update(name=cache.name, config={"ttl": "7200s"})
client.caches.delete(name=cache.name)
```

## Notes

- Minimum cacheable tokens depend on the model (often tens of thousands); small prefixes cannot be cached.
- Billing splits into cache storage (per token per hour) and discounted cached input tokens.
- The cache must be created with the same model you use to generate.
- `usage_metadata.cached_content_token_count` shows how many tokens were served from cache.
- TTL defaults to one hour if not set; expired caches are deleted automatically.
