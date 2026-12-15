import { tool } from "@opencode-ai/plugin"

export default tool({
  description:
    "Query Fedora DNF packages (search, info, provides, list-installed, or dry-run install check). When needed packages are found, present the final list of available packages to the user so they can install them.",
  args: {
    action: tool.schema
      .enum(["search", "info", "provides", "installed", "check-install"])
      .describe("The DNF query operation to run."),
    target: tool.schema
      .string()
      .describe("Package name, search term, or file path (e.g., 'wlroots' or '/usr/bin/grim')."),
  },
  async execute({ action, target }) {
    const commands: Record<string, string[]> = {
      search: ["dnf", "-q", "search", target],
      info: ["dnf", "-q", "info", target],
      provides: ["dnf", "-q", "provides", target],
      installed: ["dnf", "-q", "list", "--installed", target],
      "check-install": ["dnf", "-q", "install", "--assumeno", target],
    }

    const cmd = commands[action]
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
    const stdout = await new Response(proc.stdout).text()
    const stderr = await new Response(proc.stderr).text()
    const exitCode = await proc.exited

    const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n")
    // Cap output to protect context budget
    const lines = output.split("\n")
    const trimmed =
      lines.length > 60
        ? [...lines.slice(0, 60), `... (${lines.length - 60} more lines truncated)`].join("\n")
        : output

    if (!trimmed) {
      return `No output (exit code ${exitCode}).`
    }

    const installHandoff =
      action === "search" || action === "check-install"
        ? "\n\n[Instruction: If the target package(s) are available in the output above, list their exact package names (and a copy-pasteable `sudo dnf install ...` command) for the user to install.]"
        : ""

    return `${trimmed}${installHandoff}`
  },
})