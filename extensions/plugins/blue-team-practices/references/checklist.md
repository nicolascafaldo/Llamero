# Blue Team Hardening & Detection Checklist

## Application & API Controls
- [ ] All state-changing endpoints enforce server-side authentication and authorization.
- [ ] All database queries use parameterized bindings; zero string-interpolated SQL.
- [ ] File access resolves canonical paths and enforces a strict workspace root boundary.
- [ ] External URL fetches block cloud metadata IPs (`169.254.169.254`) and unintended private ranges.
- [ ] Shell execution avoids untrusted string interpolation and enforces explicit allow/deny policies.
- [ ] Secrets are excluded from source control, logs, error payloads, and client bundles.

## Logging & Detection Coverage
- [ ] Structured JSON/key-value logging with UTC timestamps, actor/session ID, action, target, and outcome.
- [ ] Failed auth spikes, permission denials, and privilege escalations trigger clear alerts.
- [ ] Log payloads redact `Authorization`, cookies, API keys, and passwords automatically.

## Host & Deployment Hygiene
- [ ] Local daemons bind to `127.0.0.1` unless remote exposure is explicitly required and authenticated.
- [ ] Service processes run with least privilege (non-root user, restricted capabilities, minimal writable paths).
- [ ] Dependency lockfiles and runtime versions are up to date with known CVEs patched.
