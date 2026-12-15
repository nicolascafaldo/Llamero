# Prompt Design

Good prompts are specific, structured, and include examples when the format matters.

## Principles

1. **State the task clearly.** Say what you want, for whom, and in what format.
2. **Provide context.** Paste the material the model should use; put long context before the instruction.
3. **Show examples.** One or two input/output examples often beat paragraphs of explanation.
4. **Ask for one thing at a time.** Split unrelated requests into separate calls.
5. **Constrain the output.** Specify length, tone, schema, or "answer only with the JSON object".

## Example

```python
prompt = """You are a support assistant for an e-commerce store.

Classify the customer message below into one of: REFUND, SHIPPING, PRODUCT, OTHER.
Reply with the label only.

Examples:
"Where is my order?" -> SHIPPING
"I want my money back" -> REFUND

Message: "The mug arrived cracked."
"""
```

## System instructions

Move stable behavior into a system instruction so it applies to every turn:

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents="Summarize this changelog.",
    config={"system_instruction": "You are terse. Answer in at most three bullets."},
)
```

## Temperature

- `0.0–0.3` for extraction, classification, and code
- `0.7–1.0` for brainstorming and creative writing
- `> 1.0` rarely needed; increases randomness

## Related

- `guides/structured-output`
- `guides/function-calling`
- `guides/safety`
