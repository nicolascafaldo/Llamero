# JavaScript SDK

Package: `@google/genai`

```bash
npm install @google/genai
```

## Client

```javascript
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({});                 // reads GEMINI_API_KEY
const ai2 = new GoogleGenAI({ apiKey: "..." }); // or pass explicitly
```

## Generate

```javascript
const response = await ai.models.generateContent({
  model: "gemini-2.5-flash",
  contents: "Hello",
});
console.log(response.text);
```

## Stream

```javascript
const stream = await ai.models.generateContentStream({
  model: "gemini-2.5-flash",
  contents: "Write a haiku.",
});
for await (const chunk of stream) {
  process.stdout.write(chunk.text ?? "");
}
```

## Chat

```javascript
const chat = ai.chats.create({ model: "gemini-2.5-flash" });
const reply = await chat.sendMessage({ message: "Hello" });
```

## Config

```javascript
const response = await ai.models.generateContent({
  model: "gemini-2.5-flash",
  contents: "Summarize this.",
  config: { systemInstruction: "Be brief.", temperature: 0.2 },
});
```

## Other namespaces

```javascript
await ai.models.embedContent({ model: "text-embedding-004", contents: ["text"] });
await ai.files.upload({ file: "/path/to/document.pdf" });
```

## Notes

- Works in Node.js, browsers (with care around API key exposure), Deno, and Bun.
- Types are exported from the package for TypeScript users.
- Errors surface as thrown exceptions with `status` and `message`.
