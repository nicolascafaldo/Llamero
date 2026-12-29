# Security Policy

Llamero is built with a local-first, defense-in-depth security model. We appreciate responsible disclosure of security issues across the daemon, desktop bridge, coding-agent harness, GGUF scanner, and extension loader.

---

## Security Architecture Highlights

- **Desktop-First Ephemeral Loopback Bridge:** In Electron desktop mode (`npm run desktop`), the backend binds a private ephemeral port on `127.0.0.1` protected by a per-launch 256-bit `X-Llamero-Desktop-Token`. The optional web server (`:3000`) stays **OFF** until explicitly enabled by the user.
- **Deterministic App-Root Anchoring:** `models.yaml`, `llamero.jsonc`, `.env`, `.llamad/`, and relative `modelsDir` paths resolve strictly against the Llamero install directory (`server/appRoot.ts`), preventing working-directory hijacking.
- **GGUF Pre-Load Security Scanner:** Optional header, metadata, Jinja chat-template, and tail inspection (`server/ggufSecurityScanner.ts`) flags suspicious template injections or malformed files before `llama-server` loads them.
- **`llamero-store` Verification Pipeline:** Every community package undergoes SHA-256 verification, zip-slip/absolute-path/symlink confinement checks, and a static security audit prior to atomic install. Newly installed MCP servers default to `"enabled": false`.
- **Declarative `PreToolUse` Hooks & Permission Policies:** Shell hooks in `llamero.jsonc` can deterministically block tool execution (exit code `2`) before any workspace, shell, or MCP action runs.
- **Zero Telemetry:** No analytics, crash dumps, prompts, or workspace files leave the local machine unless the user explicitly invokes an external integration.

---

## Supported Versions

Security fixes are applied to the latest release on the default branch and shipped in refreshed `releases/llamero.zip` bundles with updated SHA-256 digests.

| Version | Supported |
| --- | --- |
| `1.x` (latest release) | Yes |
| Older snapshots | Please upgrade to the latest release |

---

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for undisclosed security vulnerabilities (such as path traversal, desktop token bypass, command injection, or zip-slip issues).

Instead, report the vulnerability privately using one of the following channels:

1. **GitHub Security Advisories:** Use the repository's **Security → Advisories → Report a vulnerability** workflow (preferred).
2. **Direct Maintainer Contact:** Reach out via the maintainer contact listed on the GitHub repository profile with the subject `[Llamero Security] <brief summary>`.

Please include:

- Affected component (`server/`, `desktop/`, `src/`, `extensions/`, or `scripts/`)
- Clear reproduction steps or proof-of-concept
- Potential impact and suggested remediation (if known)

We aim to acknowledge reports within **72 hours** and coordinate disclosure once a fix and updated release bundle are published.
