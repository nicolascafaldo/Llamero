# Purple Team Exercise Scorecard & Rubric

## Outcome Classification
| Outcome | Prevention Control | Telemetry / Alert | Priority |
| --- | --- | --- | --- |
| **Missed (Blind Spot)** | No | No | P0 — Fix control + add logging immediately |
| **Detected Only** | No | Yes | P1 — Enforce preventative control |
| **Prevented Only** | Yes | No | P2 — Add structured security telemetry |
| **Prevented & Detected** | Yes | Yes | Verified — Lock in with regression test |

## Standard Exercise Loop
1. **Pick 3–5 realistic scenarios** grounded in actual files and endpoints in the workspace.
2. **Document expected prevention & detection** before inspecting or testing.
3. **Trace code & run safe local verification tests** to observe real behavior.
4. **Score each scenario** honestly using the rubric above.
5. **Patch both the control and the telemetry**, then re-run verification to confirm upgrade to **Prevented & Detected**.
