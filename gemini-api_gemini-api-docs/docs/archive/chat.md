# Multi-Turn Chat

A chat keeps the conversation history for you and sends it with each request.

## Python

```python
from google import genai

client = genai.Client()
chat = client.chats.create(model="gemini-2.5-flash")

print(chat.send_message("Hi, I'm building a travel app.").text)
print(chat.send_message("Suggest three features for it.").text)
```

## JavaScript

```javascript
// Current SDK
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({});
const chat = ai.chats.create({ model: "gemini-2.5-flash" });

let response = await chat.sendMessage({ message: "Hi, I'm building a travel app." });
console.log(response.text);
response = await chat.sendMessage({ message: "Suggest three features for it." });
console.log(response.text);
```

## How history works

Under the hood, a chat is just `generateContent` with accumulated `contents`: each user message is appended with role `user`, each model reply with role `model`. You can inspect or manage history through the chat object, and you can also send a fully formed history yourself:

```python
contents = [
    {"role": "user", "parts": [{"text": "What is the capital of France?"}]},
    {"role": "model", "parts": [{"text": "Paris."}]},
    {"role": "user", "parts": [{"text": "And of Germany?"}]},
]
response = client.models.generate_content(model="gemini-2.5-flash", contents=contents)
```

## Tips

- Keep history short and relevant; long histories cost tokens.
- Use `guides/context-caching` when sending a large shared prefix repeatedly.
- Use a system instruction for behavior that should apply to every turn: `config={"system_instruction": "..."}`.
