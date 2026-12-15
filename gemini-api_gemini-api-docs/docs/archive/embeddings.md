# Embeddings

Embeddings turn text into vectors you can compare with cosine similarity for search, clustering, and classification.

## Create embeddings

```python
from google import genai

client = genai.Client()
result = client.models.embed_content(
    model="text-embedding-004",
    contents=["The cat sat on the mat.", "A feline rested on a rug."],
)
for embedding in result.embeddings:
    print(len(embedding.values), embedding.values[:5])
```

## Task types

Pass a `task_type` that matches how the vector will be used:

| Task type | Use |
|-----------|-----|
| `RETRIEVAL_QUERY` | The user's search query |
| `RETRIEVAL_DOCUMENT` | Documents stored for retrieval |
| `SEMANTIC_SIMILARITY` | Comparing two texts directly |
| `CLASSIFICATION` | Supervised classification |
| `CLUSTERING` | Grouping similar items |

Use the same model for queries and documents; mixing models makes vectors incomparable.

## Similarity

```python
import math

def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    norm = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    return dot / norm
```

## Notes

- Embeddings are normalized for many models, but always check.
- Batch requests when embedding many documents.
- `output_dimensionality` can shorten vectors for cheaper storage when supported.
- For large corpora, use a vector store and keep chunk sizes consistent.
