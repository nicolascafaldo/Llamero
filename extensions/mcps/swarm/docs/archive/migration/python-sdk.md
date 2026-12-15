# Migrating from google-generativeai to google-genai (Python)

The legacy `google-generativeai` package is superseded by `google-genai`. Both call the same API, but the new SDK is actively maintained and supports newer models and features.

## Install

```bash
pip uninstall google-generativeai
pip install google-genai
```

## Import and client

```python
# Previous SDK (do not use)
import google.generativeai as genai
genai.configure(api_key="...")
model = genai.GenerativeModel("gemini-1.5-flash")
response = model.generate_content("Hello")

# Current SDK
from google import genai
client = genai.Client(api_key="...")
response = client.models.generate_content(model="gemini-2.5-flash", contents="Hello")
```

## Mapping

| Previous SDK | Current SDK |
|--------------|-------------|
| `genai.configure(api_key=...)` | `genai.Client(api_key=...)` |
| `genai.GenerativeModel(name)` | `client.models.generate_content(model=name, ...)` |
| `model.generate_content(...)` | `client.models.generate_content(...)` |
| `model.generate_content(..., stream=True)` | `client.models.generate_content_stream(...)` |
| `model.start_chat()` | `client.chats.create(...)` |
| `genai.embed_content(...)` | `client.models.embed_content(...)` |
| `genai.upload_file(...)` | `client.files.upload(...)` |
| generation params as kwargs | `config=types.GenerateContentConfig(...)` |

## Config

```python
from google.genai import types

response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Hello",
    config=types.GenerateContentConfig(
        temperature=0.5,
        system_instruction="Be brief.",
    ),
)
```

## Errors

`google.api_core.exceptions` gives way to `google.genai.errors`: `ClientError` for 4xx, `ServerError` for 5xx (see `type-reference/errors`).
