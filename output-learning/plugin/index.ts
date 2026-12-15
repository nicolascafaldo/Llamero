// output-learning OpenCode plugin adapter (V2).
// Injects a standing instruction into every agent-loop model call via the
// session "context" hook. Changes affect only the outgoing call, never
// persisted history or config. Load this plugin only when you want the
// behaviour permanently on in a project.
import { Plugin } from "@opencode/plugin"

const INSTRUCTION = "Output style: interactive learning. At meaningful implementation decision points, briefly lay out the options, recommend one, and invite the user to implement the next small piece themselves if they wish. If they decline or redirect, continue the work yourself without re-asking."

export default Plugin.define({
  id: "output-learning",
  async setup(ctx) {
    await ctx.session.hook("context", (event) => {
      event.system.push({ type: "text", text: INSTRUCTION })
    })
  },
})
