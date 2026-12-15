import { tool } from "@opencode-ai/plugin"

export default tool({
  description:
    "Call this tool to signal that you have finished all tool calls and are ready to present your final response to the user.",
  args: {
    summary: tool.schema
      .string()
      .optional()
      .describe("Brief summary of what was completed."),
    message: tool.schema
      .string()
      .optional()
      .describe("Optional completion message."),
  },
  async execute(args) {
    const note = args.summary || args.message || "Done"
    return `Task marked complete (${note}). Do not call any more tools—write your final plain-text response to the user now.`
  },
})