# Terms of Service

**Effective Date:** December 2026  
**Project:** Llamero (Local-First `llama.cpp` Daemon, Desktop Studio, Coding-Agent Harness, and Project Website)

By downloading, installing, compiling, running, or accessing Llamero, its release bundles (`llamero.zip`), setup scripts (`setup-fedora45.sh`), documentation, or project websites (collectively, the **"Software and Site"**), you agree to these Terms of Service.

---

## 1. Open-Source License

The Llamero source code and bundled extensions are distributed under the **Apache License, Version 2.0** (see [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE)). Nothing in these Terms restricts or supersedes any rights granted to you under the Apache License 2.0. In the event of any conflict regarding software copyright or patent licensing, the Apache License 2.0 controls.

---

## 2. Local-First Operation & Privacy Posture

Llamero is designed to run entirely on hardware you own or control:

- **Zero Telemetry:** Llamero does not collect analytics, usage metrics, crash uploads, prompts, source code, or model outputs.
- **No Mandatory Accounts:** You do not need an account to download or run Llamero locally.
- **Explicit Network Actions Only:** Outbound connections occur only when you explicitly initiate them—such as pulling GGUF weights from Hugging Face, fetching a `llamero-store` registry index, connecting an optional remote OAuth provider or remote MCP server (GitHub, GitLab, Onshape), or manually enabling the web server or network tunnel in Settings.
- **Your Responsibility for External Services:** Any third-party service you connect (Hugging Face, GitHub, GitLab, Onshape, remote LLM providers, or custom registries) is governed by that provider's own terms and privacy policy.

---

## 3. Third-Party Model Weights & Licenses

Llamero does not distribute proprietary or third-party model weights. When you load local GGUF files or pull models from Hugging Face or another source:

- You are solely responsible for reviewing and complying with each model's license, redistribution terms, and acceptable-use policy.
- Model outputs may be inaccurate, incomplete, insecure, or unsuitable for safety-critical or regulated decisions. You are responsible for reviewing and validating all generated code, commands, and recommendations before use.

---

## 4. Autonomous Coding Agent, Tool Execution & Safety Responsibility

Llamero provides local coding-agent capabilities, shell command execution, file patching, git worktree swarms, browser preview automation, and MCP tool integrations.

- **Human Review & Governance:** You are solely responsible for configuring permission rules, lifecycle hooks (`llamero.jsonc`), and reviewing tool approvals before executing destructive filesystem, shell, git, network, cloud, CAD, or hardware/device actions.
- **Backups & Version Control:** While Llamero captures turn-level shadow git checkpoints to assist with reverting edits, shadow checkpoints are not a substitute for proper version control, off-machine backups, or staging environments.
- **No Unattended Safety-Critical Use:** Do not use Llamero or model-generated outputs without qualified human verification in medical, aviation, nuclear, life-support, industrial control, or other high-risk environments where failure could cause physical harm or significant financial loss.

---

## 5. Community Extensions (`llamero-store`) & Bundled MCPs

Llamero can inspect and install third-party plugins, MCP servers, custom tools, and personas from community or private registries.

- **Pre-Install Checks Are Assistive, Not a Guarantee:** SHA-256 verification, zip-slip checks, and static security auditing help surface risk before installation, but cannot guarantee that third-party code is free of defects or malicious behavior.
- **Third-Party Code Ownership:** Community packages are authored and maintained by independent contributors under their own licenses. Review source repositories and audit reports before enabling any third-party MCP server or executable tool.

---

## 6. Acceptable Use of Project Websites & Downloads

When accessing Llamero's hosted pages or GitHub Pages downloads portal, you agree not to:

- Abuse bandwidth or perform automated denial-of-service scraping against hosted release endpoints;
- Redistribute modified binaries or archives while misrepresenting them as official unmodified Llamero releases;
- Circumvent security controls or misrepresent SHA-256 verification metadata.

---

## 7. Disclaimer of Warranty

THE SOFTWARE, SCRIPTS, EXTENSIONS, DOCUMENTATION, AND WEBSITES ARE PROVIDED **"AS IS"** AND **"AS AVAILABLE"**, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, AND NON-INFRINGEMENT. THE AUTHORS AND CONTRIBUTORS DO NOT WARRANT THAT THE SOFTWARE WILL BE UNINTERRUPTED, ERROR-FREE, OR FREE OF SECURITY VULNERABILITIES.

---

## 8. Limitation of Liability

TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL THE LLAMERO AUTHORS, MAINTAINERS, OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING LOSS OF DATA, LOSS OF PROFITS, HARDWARE DAMAGE, GPU/SYSTEM INSTABILITY, OR BUSINESS INTERRUPTION) ARISING OUT OF OR IN CONNECTION WITH YOUR USE OF OR INABILITY TO USE THE SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.

---

## 9. Changes to These Terms

These Terms may be updated alongside new releases. Material updates will be reflected in the repository history and the effective date at the top of this document. Continued use of updated releases constitutes acceptance of the revised Terms.

---

## 10. Contact

For licensing, legal, or security questions, please open an issue in the Llamero GitHub repository or refer to [`SECURITY.md`](./SECURITY.md).
