# Thinking and Reasoning

Some models can "think" before answering. Thinking improves multi-step reasoning, code, and math, at the cost of latency and output tokens.

## Configure a budget

```python
from google import genai
from google.genai import types

client = genai.Client()
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Solve: if 3x + 7 = 22, what is x?",
    config=types.GenerateContentConfig(
        thinking_config=types.ThinkingConfig(
            thinking_budget=1024,       # token budget; 0 disables thinking where supported
            include_thoughts=True,      # expose thought summaries
        ),
    ),
)
```

## Accessing thoughts

```python
for part in response.candidates[0].content.parts:
    if getattr(part, "thought", False):
        print("THOUGHT:", part.text)
    else:
        print("ANSWER:", part.text)
```

## Notes

- `thinking_budget` is a cap, not a target; the model may think less.
- Dynamic thinking lets the model choose a budget based on difficulty (model-dependent).
- Thinking tokens are billed as output tokens and reported in `usage_metadata.thoughts_token_count`.
- Lower budgets reduce latency; higher budgets help on hard reasoning tasks.
- Thought content may be summarized rather than raw.
