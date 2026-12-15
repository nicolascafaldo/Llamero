#!/usr/bin/env node
'use strict';

/**
 * Swarm runtime: watches the board and wakes members by spawning a worker
 * command (default: `opencode run`) with their brief and new board posts.
 *
 *   node runtime.js [--worker-cmd CMD] [--poll MS]
 *
 * Worker command placeholders:
 *   {session}  --session <conversation_id>   (empty until a session exists)
 *   {model}    --model <member model>        (empty when unset)
 *
 * The prompt is passed in $SWARM_PROMPT (never interpolated into the command),
 * along with SWARM_DIR, SWARM_AGENT, SWARM_MODEL, SWARM_SESSION, SWARM_CHANNELS.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Store } = require('./lib/state');
const { parseMentions } = require('./lib/mentions');

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const pollMs = Math.max(100, Number(argValue('--poll')) || 500);
const workerCmd =
  argValue('--worker-cmd') ||
  process.env.SWARM_WORKER_CMD ||
  'opencode run --auto --format json {session} {model} "$SWARM_PROMPT"';

const store = new Store();
store.ensure();
fs.mkdirSync(store.logsDir, { recursive: true });

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// --- single instance ---

const runtimeLock = path.join(store.dir, '.runtime.lock');
try {
  const fd = fs.openSync(runtimeLock, 'wx');
  fs.writeSync(fd, String(process.pid));
  fs.closeSync(fd);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(runtimeLock, 'utf8'));
  } catch {
    // Unreadable lock.
  }
  if (pid && isAlive(pid)) {
    console.error(`Swarm runtime already running (pid ${pid})`);
    process.exit(1);
  }
  fs.unlinkSync(runtimeLock);
  const fd = fs.openSync(runtimeLock, 'wx');
  fs.writeSync(fd, String(process.pid));
  fs.closeSync(fd);
}

store.writeRuntime({
  pid: process.pid,
  started_at: new Date().toISOString(),
  worker_cmd: workerCmd,
  poll_ms: pollMs,
  dir: store.dir,
});

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    fs.appendFileSync(path.join(store.logsDir, 'runtime.log'), line);
  } catch {
    // Logging must never take the runtime down.
  }
  process.stderr.write(line);
}

log(`runtime started pid=${process.pid} poll=${pollMs}ms dir=${store.dir}`);
log(`worker command: ${workerCmd}`);

// --- worker supervision ---

const children = new Map(); // name -> { child, startedAt, killedAt }

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function buildPrompt(name, member, posts, head, initial) {
  const doc = store.readMembers();
  const lines = [];
  lines.push(`You are "${name}", a ${member.role || 'worker'} in swarm "${doc.title || 'swarm'}".`);
  if ((member.channels || []).length) {
    lines.push(`Subscribed channels: ${member.channels.join(', ')} (main is always visible).`);
  }
  if (initial && member.brief) lines.push(`\nYour brief:\n${member.brief}`);
  if (posts.length) {
    lines.push('\nNew board activity:');
    for (const post of posts.slice(-40)) {
      lines.push(`#${post.seq} @${post.agent}${post.channel ? ` [#${post.channel}]` : ''}: ${post.text}`);
    }
  }
  lines.push(`\nBoard head: #${head}.`);
  lines.push(`Read the board: swarm read --since ${member.last_wake_seq ?? 0}`);
  lines.push('Post: swarm post "..."');
  lines.push(`Park when done: swarm wait --since ${head}`);
  return lines.join('\n');
}

function wakesMember(post, member, name) {
  if (post.agent === name) return false; // never wake for your own posts
  const inScope = !post.channel || post.channel === 'main' || (member.channels || []).includes(post.channel);
  if (member.wake_mode === 'any') return inScope;

  const { mentions, channels, all } = parseMentions(post.text, [name]);
  if (all) return true;
  if (mentions.includes(name)) return true;
  if (channels.some((channel) => (member.channels || []).includes(channel))) return true;
  return false;
}

function spawnWorker(name, member, posts, head, initial) {
  const command = workerCmd
    .replaceAll('{session}', member.conversation_id ? `--session ${shellQuote(member.conversation_id)}` : '')
    .replaceAll('{model}', member.model ? `--model ${shellQuote(member.model)}` : '');

  const prompt = buildPrompt(name, member, posts, head, initial);
  const env = {
    ...process.env,
    SWARM_DIR: store.dir,
    SWARM_AGENT: name,
    SWARM_PROMPT: prompt,
    SWARM_MODEL: member.model || '',
    SWARM_SESSION: member.conversation_id || '',
    SWARM_CHANNELS: (member.channels || []).join(','),
  };

  const child = spawn('/bin/sh', ['-c', command], {
    env,
    cwd: process.env.SWARM_WORKSPACE || process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const logStream = fs.createWriteStream(path.join(store.logsDir, `${name}.log`), { flags: 'a' });
  const scan = (data) => {
    if (member.conversation_id) return;
    const match = String(data).match(/ses_[A-Za-z0-9]+/);
    if (!match) return;
    member.conversation_id = match[0];
    store.updateMembers((doc) => {
      const m = doc.members[name];
      if (m && !m.conversation_id) m.conversation_id = match[0];
    });
    log(`captured session ${match[0]} for ${name}`);
  };

  child.stdout.on('data', (data) => {
    logStream.write(data);
    scan(data);
  });
  child.stderr.on('data', (data) => logStream.write(data));

  child.on('error', (error) => log(`worker ${name} failed to spawn: ${error.message}`));

  child.on('exit', (code, signal) => {
    logStream.end();
    children.delete(name);
    store.updateMembers((doc) => {
      const m = doc.members[name];
      if (!m) return;
      m.pid = null;
      m.last_exit = { code, signal, at: new Date().toISOString() };
    });
    log(`worker ${name} exited code=${code} signal=${signal}`);
  });

  children.set(name, { child, startedAt: Date.now(), killedAt: null });
  log(`woke ${name} (pid ${child.pid}) at #${head} with ${posts.length} post(s)${initial ? ' [brief]' : ''}`);
  return child;
}

// --- main loop ---

let timer = null;

function tick() {
  try {
    const doc = store.readMembers();
    const posts = store.readBoard();
    const head = posts.length ? posts[posts.length - 1].seq : 0;
    const updates = {};

    for (const [name, member] of Object.entries(doc.members)) {
      const running = children.get(name);

      if (member.killed) {
        if (!running) continue;
        if (!running.killedAt) {
          running.child.kill('SIGTERM');
          running.killedAt = Date.now();
          log(`killing ${name} (pid ${running.child.pid})`);
        } else if (Date.now() - running.killedAt > 5000) {
          running.child.kill('SIGKILL');
        }
        continue;
      }

      if (running) continue;

      const since = Number(member.wait_since) || 0;
      const fresh = posts.filter((post) => post.seq > since);
      const wake = member.brief_pending ? fresh : fresh.filter((post) => wakesMember(post, member, name));
      if (!member.brief_pending && wake.length === 0) continue;

      const child = spawnWorker(name, member, wake, head, Boolean(member.brief_pending));
      updates[name] = {
        wait_since: head,
        last_wake_seq: since,
        last_wake_at: new Date().toISOString(),
        brief_pending: false,
        pid: child.pid ?? null,
      };
    }

    if (Object.keys(updates).length) {
      store.updateMembers((current) => {
        for (const [name, patch] of Object.entries(updates)) {
          if (current.members[name]) Object.assign(current.members[name], patch);
        }
      });
    }
  } catch (error) {
    log(`tick error: ${error.message}`);
  }
  timer = setTimeout(tick, pollMs);
}

// --- shutdown ---

function shutdown(signal) {
  log(`runtime stopping (${signal})`);
  if (timer) clearTimeout(timer);
  for (const [name, running] of children) {
    try {
      running.child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    log(`stopped worker ${name}`);
  }
  store.clearRuntime();
  try {
    fs.unlinkSync(runtimeLock);
  } catch {
    // Already gone.
  }
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('exit', () => {
  try {
    fs.unlinkSync(runtimeLock);
  } catch {
    // Already gone.
  }
});

tick();
