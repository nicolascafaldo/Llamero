# Python SDK

Package: `google-genai`

```bash
pip install google-genai
```

## Client

```python
from google import genai

client = genai.Client()                       # reads GEMINI_API_KEY
client = genai.Client(api_key="...")          # or pass explicitly
```

The client is the entry point for `models`, `chats`, `files`, `caches`, `batches`, and `operations`.

## Generate

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Hello",
)
print(response.text)
```

## Stream

```python
for chunk in client.models.generate_content_stream(model="gemini-2.5-flash", contents="..."):
    print(chunk.text, end="")
```

## Chat

```python
chat = client.chats.create(model="gemini-2.5-flash")
reply = chat.send_message("Hello")
```

## Config and types

```python
from google.genai import types

config = types.GenerateContentConfig(
    system_instruction="Be brief.",
    temperature=0.2,
)
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Summarize the Kreb cycle.",
    config=config,
)
```

All request/response shapes are available as `google.genai.types`.

## Embeddings, files, caches

```python
client.models.embed_content(model="text-embedding-004", contents=["text"])
client.files.upload(file="document.pdf")
client.caches.create(model="gemini-2.5-flash", config={...})
```

## Async client

```python
import asyncio
from google import genai

async def main():
    client = genai.Client()
    response = await client.aio.models.generate_content(
        model="gemini-2.5-flash", contents="Hello"
    )
    print(response.text)

asyncio.run(main())
```

## Notes

- Errors: `google.genai.errors` (see `type-reference/errors`).
- The legacy `google-generativeai` package is deprecated; see `migration/python-sdk`.
