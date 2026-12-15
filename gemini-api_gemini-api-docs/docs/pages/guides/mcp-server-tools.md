# This MCP Server's Tools

This server exposes two MCP tools backed entirely by local documentation. It makes no network requests.

## `docs_search`

Search the local docs.

```json
{
  "name": "docs_search",
  "arguments": {
    "query": "function calling",
    "scope": "guide",
    "limit": 5
  }
}
```

Parameters:

| Name | Type | Description |
|------|------|-------------|
| `query` | string (required) | Terms to match against titles, snippets, and content |
| `scope` | string | One of `api-reference`, `deprecated`, `guide`, `migration`, `sdk`, `type-reference` |
| `language` | string | Accepted for compatibility; SDK pages are in `sdk/` |
| `source` | string | Accepted for compatibility |
| `cursor` | string | Reserved for pagination (currently no pagination) |
| `limit` | integer | Maximum results to return |

Returns `results` (each with `chunk_id`, `title`, `snippet`), `nextCursor`, and `totalResults`.

## `docs_get_doc`

Retrieve one chunk by id.

```json
{
  "name": "docs_get_doc",
  "arguments": { "chunk_id": "guides/quickstart" }
}
```

Parameters:

| Name | Type | Description |
|------|------|-------------|
| `chunk_id` | string (required) | Exact id returned by `docs_search` |
| `context` | integer | Accepted for compatibility; adjacent chunks are not included yet |

## Content layout

```
guides/           task-oriented how-tos        (scope: guide)
api-reference/    REST resources and methods   (scope: api-reference)
type-reference/   exact types, enums, errors   (scope: type-reference)
sdk/              SDK per language + models    (scope: sdk)
migration/        moving between SDKs          (scope: migration)
deprecated/       retired models and APIs      (scope: deprecated)
```

## Editing the docs

Pages live in `docs/pages/` as Markdown. After editing, rebuild the index:

```bash
node docs/build-chunks.js
```
