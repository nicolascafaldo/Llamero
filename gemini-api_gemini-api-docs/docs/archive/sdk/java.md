# Java SDK

Package: `com.google.genai:google-genai`

```gradle
implementation("com.google.genai:google-genai:1.0.0")
```

## Client

```java
import com.google.genai.Client;

Client client = Client.builder()
    .apiKey(System.getenv("GEMINI_API_KEY"))
    .build();
```

The client implements `AutoCloseable`; use try-with-resources when managing its lifecycle.

## Generate

```java
import com.google.genai.types.GenerateContentResponse;

GenerateContentResponse response =
    client.models.generateContent("gemini-2.5-flash", "Hello", null);

System.out.println(response.text());
```

## Stream

```java
import java.util.stream.Stream;

Stream<GenerateContentResponse> stream =
    client.models.generateContentStream("gemini-2.5-flash", "Write a haiku.", null);
stream.forEach(chunk -> System.out.print(chunk.text()));
```

## Config

```java
import com.google.genai.types.GenerateContentConfig;

GenerateContentConfig config = GenerateContentConfig.builder()
    .temperature(0.2f)
    .systemInstruction(Content.fromParts(Part.fromText("Be brief.")))
    .build();

GenerateContentResponse response =
    client.models.generateContent("gemini-2.5-flash", "Summarize this.", config);
```

## Chat

```java
Chat chat = client.chats.create("gemini-2.5-flash", null);
System.out.println(chat.sendMessage("Hello").text());
```

## Notes

- Types are builders under `com.google.genai.types`.
- Embeddings, files, and caches are available under `client.models`, `client.files`, and `client.caches`.
