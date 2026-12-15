# Red Team Authorized Assessment Checklist

## Pre-Engagement Verification
- [ ] Target is strictly within the active local workspace or an explicitly authorized lab environment.
- [ ] Testing remains non-destructive and leaves no unauthorized persistence or altered production state.

## High-Value Attack-Surface Checks
- [ ] **Auth & Access Control**: Broken object-level authorization (IDOR), privilege escalation, JWT/session forgery, OAuth state/CSRF/redirect-URI flaws.
- [ ] **Injection & Execution**: Command injection, SQL/NoSQL injection, SSTI, unsafe deserialization, dynamic `eval`/code loading.
- [ ] **Boundary Escapes**: Path traversal (`../`), symlink escape, SSRF to loopback/metadata endpoints, Electron preload/IPC over-exposure.
- [ ] **Secrets & Data Leaks**: Hardcoded tokens, sensitive data in logs/errors/client bundles, overly permissive CORS or file permissions.
- [ ] **Logic & Chaining**: Race conditions, missing rate limits, workflow state bypasses, chained low-severity flaws yielding elevated impact.

## Finding Quality Gate
- [ ] Exact file path and line numbers verified.
- [ ] Reachability from an actual input source confirmed (not dead code).
- [ ] Existing middleware/guards checked to eliminate false positives.
- [ ] Clear defensive remediation included for Blue/Purple team handoff.
