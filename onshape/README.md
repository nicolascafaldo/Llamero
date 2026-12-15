# Onshape MCP server (vendor, Labs)

- Kind: remote MCP (`https://fs-mcp.labs.onshape.app/mcp`) — Onshape Labs FeatureScript MCP Server.
- Setup (one-time, in Onshape): opt in to **Onshape Labs**, open the App Store, find **FeatureScript MCP Server**, click **Subscribe**. Sign-in is automatic after that. Whether the subscription costs anything is not publicly confirmed.
- Mode: **Utilities** for any model-modifying/feature-executing call; read operations (documents, features, metadata) are Assurance-compatible. Confirm document + workspace/branch and versioning intent before changes (see `cad-onshape` skill).
- Provenance: noted in the manufacturing sample's connector references (`SAMPLE/domain-skills/claude-for-manufacturing/skills/custom-connector/reference/known-systems.md`); no SAMPLE skill used it (source CAD work was Fusion-based), so treat capability mapping as verify-on-first-use.
