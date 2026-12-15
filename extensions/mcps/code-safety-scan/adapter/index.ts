// code-safety-scan OpenCode plugin adapter (V2).
// After edit/write tool calls, pattern-scans the written content with the
// tested Python engine (../scan.py) and posts findings back into the session
// as a synthetic warning. Read-only: it never edits files or blocks tools —
// blocking behaviour belongs to the guardrails plugin.
import { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import { writeFileSync, mkdtempSync, existsSync } from "node:fs"
import { join, dirname, basename, extname } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))

// Resolve the scan engine across layouts (staged tool root, copied plugin
// folder, or an explicit options.scanPath).
function resolveScan(ctx) {
  const candidates = [
    ctx.options?.scanPath,
    join(HERE, "..", "scan.py"),
    join(ctx.location.directory, "standalone-tools", "code-safety-scan", "scan.py"),
    join(ctx.location.directory, ".opencode", "tools", "code-safety-scan", "scan.py"),
  ].filter(Boolean)
  return candidates.find((c) => existsSync(c))
}
const WRITE_TOOLS = new Set(["write", "edit"])

function runScan(scan, file) {
  return new Promise((resolve) => {
    const child = spawn("python3", [scan, file], { stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    child.on("error", (e) => resolve({ error: String(e) }))
    child.on("close", () => {
      try { resolve(JSON.parse(out)) } catch { resolve({ error: "unparsable scan output" }) }
    })
  })
}

function contentOf(input) {
  if (!input || typeof input !== "object") return null
  const path = input.file_path ?? input.filePath ?? input.path ?? "file.txt"
  const content = input.content ?? input.new_text ?? input.newText ?? input.text
  if (typeof content !== "string") return null
  return { path: String(path), content }
}

export default Plugin.define({
  id: "code-safety-scan",
  async setup(ctx) {
    const scan = resolveScan(ctx)
    if (!scan) {
      console.warn(`[code-safety-scan] scan.py not found (set options.scanPath); hook inactive`)
      return
    }
    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed" || !WRITE_TOOLS.has(event.tool)) return
      const found = contentOf(event.input)
      if (!found || !event.sessionID) return
      try {
        const dir = mkdtempSync(join(tmpdir(), "safety-scan-"))
        const tmp = join(dir, basename(found.path) || `file${extname(found.path)}`)
        writeFileSync(tmp, found.content)
        const result = await runScan(scan, tmp)
        if (result.error || !result.count) return
        const lines = result.findings.map((f) => `- [${f.rule}] ${f.warning.split("\n")[0]}`)
        await ctx.session.synthetic({
          sessionID: event.sessionID,
          text: `Security pattern scan flagged ${result.count} issue(s) in ${found.path}:\n${lines.join("\n")}\nAddress these before finishing (Assurance: report findings, change only with the user's direction).`,
        })
      } catch (e) {
        console.warn(`[code-safety-scan] post-edit scan failed: ${e}`)
      }
    })
  },
})
