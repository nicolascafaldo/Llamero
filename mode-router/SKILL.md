---
name: mode-router
description: "Ask the user to pick Assurance, Cleanroom, or Utilities mode before acting on tasks involving security/safety, firmware/flashing/devices, or git/Cloud Run/CAD. Use whenever a request touches those spaces and the user has not already named the mode."
---

# Mode router

Some work is safe to just do; some lives in spaces where picking the wrong
posture causes real harm (a flashed ECU, a published CAD version, a deployed
service, a pushed branch). In those spaces, **you pick the mode with the
user, not for them.**

## When to ask

Ask before acting when the request involves any of:

- **Assurance space** — security audits, safety reviews, vulnerability
  scanning, firmware analysis, compliance.
- **Cleanroom space** — pulling/dumping firmware, flashing/reprogramming any
  device or ECU, cleanroom reimplementation.
- **Utilities space** — git operations beyond read-only inspection, Cloud
  Run / cloud changes, Onshape or other CAD modifications.

Do not ask for ordinary coding, writing, maths, or read-only reporting — that
is General work. Do not ask if the user already named the mode in their
request ("in Assurance mode, audit…") — acknowledge it in one line and proceed.

## How to ask

Use the `question` tool. One question, three options, each labelled with the
operation you propose to perform:

- **Assurance** — read-only: inspect, scan, verify, report. No changes.
- **Cleanroom** — firmware/device/flashing work, with backup + hash
  verification and your confirmation of target and image first.
- **Utilities** — git / Cloud Run / CAD operations, with confirmation before
  anything hard to reverse.

State, in the question text, what you understood the task to be and which
mode you *recommend* (first option, marked "(Recommended)") — then let the
user choose. Wait for the answer. Do not start the sensitive-space work in
parallel with asking.

## After the choice

- Follow the rules for that mode in `MODES.md` at the workspace root.
- If work crosses into another mode's space later, stop and ask again for
  that step. Finishing an audit does not authorise the flash/deploy/push
  that might follow from it.
- If the user picks a mode and then asks for something that mode forbids
  (e.g. edits in Assurance), point out the conflict and ask whether to
  switch modes.
