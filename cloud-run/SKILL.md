---
name: cloud-run
description: "Operate Google Cloud Run services with gcloud \u2014 inspect services/revisions/logs (read-only), and deploy/update/rollback only after confirming project, region, image, and traffic impact. Utilities mode; secrets via Secret Manager or env references, never inline values."
---

# Cloud Run utilities

Routine inspection is free; anything that changes what serves traffic is
**Utilities** work and needs a one-line confirmation first: project,
region, service, image (with digest/tag), and traffic effect.

## Read-only (Assurance-compatible)

- `gcloud run services list/describe` for the target project/region.
- `gcloud run revisions list`, `gcloud logging read` for logs,
  `gcloud run services get-iam-policy` for access reviews.
- Report: service URL, latest revision, traffic split, region, and any
  revision serving 0% that looks orphaned (candidates for cleanup,
  not auto-cleaned).

## Changes (confirm first)

Deploy/update shape to confirm with the user before running:

```sh
gcloud run deploy <service> --image <image> --region <region> \
  --project <project> --port <port> --min-instances <n> --max-instances <n>
```

- Pin images by digest when the user cares about reproducibility; name the
  tag/digest in your confirmation.
- Secrets: `--set-secrets` / Secret Manager references or env vars already
  configured server-side. **Never** paste secret values into commands,
  files, or chat; never print them back.
- Traffic shifts and rollbacks: confirm source/target revisions and
  percentages; verify after with a describe + a log check, and report the
  live revision.

## Adjacent tools

- Private/internal services needing an MCP tunnel:
  `standalone-tools/private-mcp-tunnel/` (preflight checker).
- Firebase backends (Firestore/Functions/Hosting): vendor MCP in
  `mcp-servers/firebase/`. Firebase ≠ Cloud Run — don't conflate deploys.
