# FinishReason

Why a candidate stopped generating.

| Value | Meaning |
|-------|---------|
| `STOP` | Natural end of turn or a stop sequence |
| `MAX_TOKENS` | Hit `max_output_tokens` (or the model limit) |
| `SAFETY` | Blocked by safety filters |
| `RECITATION` | Blocked for reciting copyrighted material |
| `OTHER` | Unspecified reason |
| `BLOCKLIST` | Contains terms on the service blocklist |
| `PROHIBITED_CONTENT` | Content violates usage policies |
| `SPII` | Contains sensitive personally identifiable information |
| `MALFORMED_FUNCTION_CALL` | Invalid function call generated |
| `LANGUAGE` | Unsupported language (where applicable) |

## Handling

```python
candidate = response.candidates[0]
if candidate.finish_reason == "MAX_TOKENS":
    # Ask for a continuation or raise the limit
    ...
elif candidate.finish_reason == "SAFETY":
    print(candidate.safety_ratings)
elif candidate.finish_reason == "STOP":
    print(candidate.content.parts[0].text)
```

Notes:

- `STOP` is the normal success case.
- With streaming, the reason arrives in the final chunk.
- `response.text` may be empty or partial when the reason is not `STOP`.
