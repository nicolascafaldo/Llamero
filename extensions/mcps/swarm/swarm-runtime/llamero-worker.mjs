#!/usr/bin/env node
/**
 * Headless Llamero worker bridge for extensions/mcps/swarm/swarm-runtime/runtime.js.
 *
 * Replaces external worker CLIs when SWARM_WORKER_CMD points here so standalone
 * swarm-runtime daemons execute turns directly through Llamero's local API
 * and capture a persistent `ses_...` session identifier.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const agent = process.env.SWARM_AGENT || 'worker';
const prompt = process.env.SWARM_PROMPT || '';
const model = process.env.SWARM_MODEL || '';
const sessionId = process.env.SWARM_SESSION || '';
const swarmDir = process.env.SWARM_DIR || '';
const baseUrl = (process.env.LLAMERO_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');

if (!prompt.trim()) {
  process.stderr.write('[llamero-worker] SWARM_PROMPT is empty; exiting.\n');
  process.exit(0);
}

try {
  const res = await fetch(`${baseUrl}/api/swarm/worker-turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent,
      prompt,
      model,
      sessionId,
      swarmDir,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    process.stderr.write(`[llamero-worker] HTTP ${res.status}: ${errText}\n`);
    process.exit(1);
  }

  const data = await res.json();
  // Emit ses_... on stdout so runtime.js captures conversation_id automatically
  if (data.sessionId) {
    process.stdout.write(`session=${data.sessionId}\n`);
  }

  const content = String(data.content || '').trim();
  if (content) {
    process.stdout.write(`${content}\n`);

    // Post worker reply back to the standalone swarm-runtime board via bundled swarm.js CLI
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const swarmCli = path.join(thisDir, 'swarm.js');
    const safePostText = (content.startsWith('--') ? ` ${content}` : content).slice(0, 4000);
    try {
      execFileSync(process.execPath, [swarmCli, 'post', safePostText], {
        env: { ...process.env, SWARM_AGENT: agent },
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 10_000,
      });
    } catch (postErr) {
      process.stderr.write(
        `[llamero-worker] Warning: failed to post reply to swarm board: ${
          postErr instanceof Error ? postErr.message : String(postErr)
        }\n`
      );
    }
  }
} catch (err) {
  process.stderr.write(
    `[llamero-worker] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`
  );
  process.exit(1);
}
