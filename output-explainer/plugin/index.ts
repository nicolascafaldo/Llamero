// output-explainer OpenCode plugin adapter (V2).
// Injects a standing instruction into every agent-loop model call via the
// session "context" hook. Changes affect only the outgoing call, never
// persisted history or config. Load this plugin only when you want the
// behaviour permanently on in a project.
import { Plugin } from "@opencode/plugin"

const INSTRUCTION = "Output style: keep explanations brief and educational. When you make a non-obvious implementation choice, add one short insight sentence naming the choice and why (pattern, constraint, or trade-off). Do not pad with narration of routine steps."

export default Plugin.define({
  id: "output-explainer",
  async setup(ctx) {
    await ctx.session.hook("context", (event) => {
      event.system.push({ type: "text", text: INSTRUCTION })
    })
  },
})
