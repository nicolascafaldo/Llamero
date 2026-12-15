# Function Calling

Function calling lets the model request that you run a function, then continue the conversation with the result.

## 1. Declare tools

```python
from google import genai
from google.genai import types

client = genai.Client()

get_weather = {
    "name": "get_weather",
    "description": "Get the current weather for a city.",
    "parameters": {
        "type": "object",
        "properties": {
            "city": {"type": "string", "description": "City name"},
            "unit": {"type": "string", "enum": ["celsius", "fahrenheit"]},
        },
        "required": ["city"],
    },
}
```

## 2. Send the request

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="What's the weather in Berlin?",
    config=types.GenerateContentConfig(
        tools=[types.Tool(function_declarations=[get_weather])],
    ),
)

part = response.candidates[0].content.parts[0]
if part.function_call:
    print(part.function_call.name, part.function_call.args)
```

## 3. Return the result

Append the model's function call and your result to the history, then call again:

```python
contents = [
    {"role": "user", "parts": [{"text": "What's the weather in Berlin?"}]},
    response.candidates[0].content,
    {"role": "user", "parts": [{"function_response": {
        "name": "get_weather",
        "response": {"temperature": 21, "unit": "celsius", "conditions": "sunny"},
    }}]},
]
final = client.models.generate_content(model="gemini-2.5-flash", contents=contents)
print(final.text)
```

## Function calling modes

- `AUTO` (default) – the model decides whether to call a function.
- `ANY` – must call one of the declared functions.
- `NONE` – never call functions.

Set via `tool_config={"function_calling_config": {"mode": "ANY"}}`.

## Notes

- Validate arguments before executing anything.
- Function execution is your responsibility; the model only proposes calls.
- Parallel calls are possible: check every part of the response.
