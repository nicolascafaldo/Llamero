#!/usr/bin/env node
// Description: Signal that all tool calls are finished and present the final response to the user.

let note = process.argv.slice(2).join(' ').trim();
if (!note) {
  try {
    const input = process.env.LLAMERO_TOOL_INPUT ? JSON.parse(process.env.LLAMERO_TOOL_INPUT) : {};
    note = String(input.summary || input.message || input.args || input.input || '').trim();
  } catch {
    // ignore
  }
}
console.log(
  `Task marked complete (${note || 'Done'}). Do not call any more tools—write your final plain-text response to the user now.`
);
