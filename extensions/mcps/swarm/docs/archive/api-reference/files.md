# Files API Reference

```
POST   https://generativelanguage.googleapis.com/upload/v1beta/files
GET    https://generativelanguage.googleapis.com/v1beta/files
GET    https://generativelanguage.googleapis.com/v1beta/{name=files/*}
DELETE https://generativelanguage.googleapis.com/v1beta/{name=files/*}
```

## Upload

Uploads use a multipart or resumable request. The metadata part declares the display name; the media part carries the bytes.

```bash
curl "https://generativelanguage.googleapis.com/upload/v1beta/files" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -F 'metadata={"file":{"display_name":"sample"}};type=application/json' \
  -F 'file=@document.pdf;type=application/pdf'
```

Response (abridged):

```json
{
  "file": {
    "name": "files/abc123",
    "displayName": "sample",
    "mimeType": "application/pdf",
    "sizeBytes": "18342",
    "createTime": "2026-01-01T00:00:00Z",
    "expirationTime": "2026-01-03T00:00:00Z",
    "uri": "https://generativelanguage.googleapis.com/v1beta/files/abc123",
    "state": "ACTIVE"
  }
}
```

## File object

| Field | Description |
|-------|-------------|
| `name` | Resource name (`files/...`) |
| `displayName` | Optional label |
| `mimeType` | Media type |
| `sizeBytes` | Size as a string |
| `createTime` / `expirationTime` | Timestamps |
| `sha256Hash` | Content hash |
| `uri` | URI usable in `fileData` parts |
| `state` | `PROCESSING`, `ACTIVE`, or `FAILED` |

## Notes

- Wait for `state: ACTIVE` before referencing a file.
- Files expire (default 48 hours); delete them early when done.
- `files.list` is paginated with `pageSize` and `pageToken`.
