# Quickstart

Make your first Gemini API request in a few minutes using an official SDK or REST.

## Get an API key

Create a key in Google AI Studio and export it:

```bash
export GEMINI_API_KEY="your-api-key"
```

The SDKs read `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) from the environment automatically.

## Install an SDK

```bash
pip install google-genai
```

## Generate text

```python
from google import genai

client = genai.Client()
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Explain how large language models generate text.",
)
print(response.text)
```

## Next steps

- `guides/text-generation` for the full generation API
- `guides/chat` for multi-turn conversations
- `sdk/python`, `sdk/javascript`, `sdk/go`, `sdk/java`, `sdk/dotnet` for SDK specifics
- `api-reference/models` to list the models available to your key
