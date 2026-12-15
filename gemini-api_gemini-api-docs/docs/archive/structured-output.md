# Structured Output (JSON)

Ask the model for machine-readable output by setting `response_mime_type` to `application/json`, optionally with a `response_schema`.

## JSON mode

```python
from google import genai
from google.genai import types

client = genai.Client()
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="List three planets with their number of moons.",
    config=types.GenerateContentConfig(response_mime_type="application/json"),
)
print(response.text)  # valid JSON
```

## With a schema

Define the shape as an OpenAPI-style schema (or a Pydantic model / Zod-like schema in typed SDKs):

```python
class Planet(BaseModel):
    name: str
    moons: int

response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="List three planets with their number of moons.",
    config=types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=list[Planet],
    ),
)
```

## Schema rules

- Supported types: `string`, `number`, `integer`, `boolean`, `array`, `object`, `null` (via `nullable`).
- Use `enum` to constrain values.
- Use `description` fields to guide the model.
- `property_ordering` controls key order in the output.
- Schemas may reference nested objects; deeply recursive schemas are limited.

## Tips

- Always validate the parsed JSON before trusting it.
- Keep schemas small; ask for one object rather than a huge deeply nested tree.
- Combine with `guides/function-calling` if the output should trigger code.
