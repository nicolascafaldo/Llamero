# .NET SDK

Package: `Google.GenAI`

```bash
dotnet add package Google.GenAI
```

## Client

```csharp
using Google.GenAI;

var client = new Client(apiKey: Environment.GetEnvironmentVariable("GEMINI_API_KEY"));
```

The client is `IAsyncDisposable`.

## Generate

```csharp
using Google.GenAI.Types;

var response = await client.Models.GenerateContentAsync(
    model: "gemini-2.5-flash",
    contents: "Hello");

Console.WriteLine(response.Text);
```

## Stream

```csharp
await foreach (var chunk in client.Models.GenerateContentStreamAsync(
    model: "gemini-2.5-flash",
    contents: "Write a haiku."))
{
    Console.Write(chunk.Text);
}
```

## Config

```csharp
var config = new GenerateContentConfig
{
    Temperature = 0.2f,
    SystemInstruction = Content.FromParts(Part.FromText("Be brief.")),
};

var response = await client.Models.GenerateContentAsync(
    model: "gemini-2.5-flash",
    contents: "Summarize this.",
    config: config);
```

## Chat

```csharp
var chat = client.Chats.Create(model: "gemini-2.5-flash");
var reply = await chat.SendMessageAsync("Hello");
```

## Notes

- Target framework: modern .NET (8+ recommended).
- Types live in `Google.GenAI.Types`.
- Cancellation tokens are accepted on async calls.
