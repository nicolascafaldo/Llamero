# device-onboarding

Device provisioning playbook: detect on USB, identify variant, fetch firmware, flash, install app bundle, verify. **Modes gate every step** — see MODES.md Cleanroom rules (confirm target+image hash, backup first, human present, read-back verify).

- Mode: Cleanroom (any flashing/writing); Assurance (detect/read/hash only)
- Run: `scripts/detect.py, scripts/flash.py, scripts/install_apps.py, scripts/fetch_firmware.py (dry-run by default, Cleanroom-gated --execute; see scripts/ docstrings).`
- Source: SAMPLE/domain-skills/cwc-makers/skills/{m5-onboard,cardputer-buddy} (prose playbook, genericised)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).

Scripts rebuilt from the playbook spec (not copied — the source bundle's scripts were never in the sample). Dry-run paths and confirmation gates are tested; actual flash/push against hardware is **untested** and stays Cleanroom-gated.
