# Files API

Use the Files API for media that is large or that you want to reuse across requests (PDFs, images, audio, video).

## Upload

```python
from google import genai

client = genai.Client()
file = client.files.upload(file="document.pdf")
print(file.uri, file.mime_type, file.size_bytes)
```

Uploads accept a local path or a file-like object. Set `config={"mime_type": "..."}` when the type cannot be inferred.

## Use the file

```python
response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents=[
        {"file_data": {"file_uri": file.uri, "mime_type": file.mime_type}},
        {"text": "Summarize this document in five bullets."},
    ],
)
```

## Manage files

```python
for f in client.files.list():
    print(f.name)

client.files.get(name=file.name)
client.files.delete(name=file.name)
```

## Notes

- Uploaded files are temporary; they expire (48 hours by default) unless you delete them earlier.
- Files are tied to the API key/project that uploaded them.
- Prefer inline data for small payloads; use the Files API above roughly 20 MB or when reusing the same file.
- In REST, uploads use a resumable or multipart request to the files endpoint; see `api-reference/files`.
