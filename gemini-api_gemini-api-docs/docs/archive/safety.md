# Safety Settings

Safety settings control how the API filters content for each harm category.

## Configure per request

```python
from google import genai
from google.genai import types

client = genai.Client()
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="...",
    config=types.GenerateContentConfig(
        safety_settings=[
            types.SafetySetting(
                category="HARM_CATEGORY_HARASSMENT",
                threshold="BLOCK_ONLY_HIGH",
            ),
        ],
    ),
)
```

## Categories

- `HARM_CATEGORY_HARASSMENT`
- `HARM_CATEGORY_HATE_SPEECH`
- `HARM_CATEGORY_SEXUALLY_EXPLICIT`
- `HARM_CATEGORY_DANGEROUS_CONTENT`
- `HARM_CATEGORY_CIVIC_INTEGRITY` (where enabled)

## Thresholds

From most to least blocking:

1. `BLOCK_LOW_AND_ABOVE`
2. `BLOCK_MEDIUM_AND_ABOVE` (typical default)
3. `BLOCK_ONLY_HIGH`
4. `BLOCK_NONE` (subject to account policy; may not be available)
5. `OFF`

## Handling blocked responses

```python
if response.prompt_feedback and response.prompt_feedback.block_reason:
    print("Prompt blocked:", response.prompt_feedback.block_reason)

candidate = response.candidates[0] if response.candidates else None
if candidate and candidate.finish_reason == "SAFETY":
    print(candidate.safety_ratings)
```

See `type-reference/finish-reason` and `type-reference/safety-setting`.
