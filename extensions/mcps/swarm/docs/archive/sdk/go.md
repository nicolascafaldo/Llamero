# Go SDK

Package: `google.golang.org/genai`

```bash
go get google.golang.org/genai
```

## Client

```go
import (
    "context"
    "google.golang.org/genai"
)

ctx := context.Background()
client, err := genai.NewClient(ctx, &genai.ClientConfig{
    APIKey:  os.Getenv("GEMINI_API_KEY"),
    Backend: genai.BackendGeminiAPI,
})
if err != nil {
    log.Fatal(err)
}
```

## Generate

```go
result, err := client.Models.GenerateContent(
    ctx,
    "gemini-2.5-flash",
    genai.Text("Hello"),
    nil,
)
if err != nil {
    log.Fatal(err)
}
fmt.Println(result.Text())
```

## Stream

```go
for chunk, err := range client.Models.GenerateContentStream(
    ctx, "gemini-2.5-flash", genai.Text("Write a haiku."), nil,
) {
    if err != nil {
        log.Fatal(err)
    }
    fmt.Print(chunk.Text())
}
```

## Config

```go
config := &genai.GenerateContentConfig{
    SystemInstruction: genai.NewContentFromText("Be brief.", genai.RoleUser),
    Temperature:       genai.Ptr[float32](0.2),
}
result, err := client.Models.GenerateContent(ctx, "gemini-2.5-flash", genai.Text("Hi"), config)
```

## Chat

```go
chat, err := client.Chats.Create(ctx, "gemini-2.5-flash", nil, nil)
response, err := chat.SendMessage(ctx, genai.Part{Text: "Hello"})
```

## Notes

- The SDK targets both the Gemini API and Vertex AI (`BackendVertexAI`).
- Context cancellation is respected throughout.
- Types live in the root `genai` package.
