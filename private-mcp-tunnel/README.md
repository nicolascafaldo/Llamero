# private-mcp-tunnel

Preflight checks for opening a private MCP tunnel (docker/cloudflared/gcloud presence, required env vars set — values never printed, compose file present). Read-only; lifecycle actions need explicit confirmation.

- Mode: Utilities
- Run: `python3 check_tunnel.py [--compose FILE] [--require-env NAME...] [--json]`
- Source: new thin tool from SAMPLE/mcp-tunnels (command playbook; no code in source)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).
