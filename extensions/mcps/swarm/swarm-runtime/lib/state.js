'use strict';

/**
 * File-backed swarm state.
 *
 *   <dir>/board.jsonl    append-only posts: {"seq","agent","text","time","channel"?}
 *   <dir>/members.json   roster: {"title","members":{name:{...}}}
 *   <dir>/channels.json  channel registry: {name:{topic,created_at,archived}}
 *
 * All writes take one exclusive lock (`.board.lock`) so the runtime, the CLI
 * and MCP servers can share a swarm directory safely.
 */
const fs = require('fs');
const path = require('path');

function resolveSwarmDir(env = process.env, cwd = process.cwd()) {
  if (env.SWARM_DIR) return path.resolve(env.SWARM_DIR);
  const appData = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  const conversation = env.ANTIGRAVITY_CONVERSATION_ID || env.OPENCODE_SESSION_ID;
  if (appData && conversation) {
    return path.join(appData, 'brain', conversation, '.system_generated', 'swarm');
  }
  return path.join(cwd, '.swarm');
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

class Store {
  constructor(dir) {
    this.dir = dir || resolveSwarmDir();
    this.boardPath = path.join(this.dir, 'board.jsonl');
    this.membersPath = path.join(this.dir, 'members.json');
    this.channelsPath = path.join(this.dir, 'channels.json');
    this.lockPath = path.join(this.dir, '.board.lock');
    this.logsDir = path.join(this.dir, 'logs');
  }

  ensure() {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // --- locking ---

  withLock(fn, timeoutMs = 5000) {
    this.ensure();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const fd = fs.openSync(this.lockPath, 'wx');
        try {
          return fn();
        } finally {
          fs.closeSync(fd);
          try {
            fs.unlinkSync(this.lockPath);
          } catch {
            // Already gone.
          }
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          if (Date.now() - fs.statSync(this.lockPath).mtimeMs > 10000) {
            fs.unlinkSync(this.lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() > deadline) throw new Error('Timed out waiting for the swarm lock');
        sleepMs(25);
      }
    }
  }

  // --- members ---

  readMembers() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.membersPath, 'utf8'));
      return {
        title: typeof parsed.title === 'string' ? parsed.title : '',
        members: parsed.members && typeof parsed.members === 'object' ? parsed.members : {},
      };
    } catch {
      return { title: '', members: {} };
    }
  }

  writeMembers(members) {
    this.ensure();
    fs.writeFileSync(this.membersPath, JSON.stringify(members, null, 2) + '\n');
  }

  updateMembers(mutator) {
    return this.withLock(() => {
      const members = this.readMembers();
      const result = mutator(members);
      this.writeMembers(members);
      return result;
    });
  }

  names() {
    return Object.keys(this.readMembers().members);
  }

  stateOf(member) {
    if (member.killed) return 'killed';
    if (member.pid) return 'working';
    if (member.wait_since !== undefined && member.wait_since !== null) return 'waiting';
    return 'working';
  }

  // --- board ---

  readBoard() {
    let raw;
    try {
      raw = fs.readFileSync(this.boardPath, 'utf8');
    } catch {
      return [];
    }

    const posts = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const m = JSON.parse(line);
        const seq = Number(m.seq) || 0;
        if (!seq) continue;
        posts.push({
          seq,
          agent: String(m.agent ?? ''),
          text: String(m.text ?? ''),
          time: m.time || '',
          ...(typeof m.channel === 'string' && m.channel ? { channel: m.channel } : {}),
        });
      } catch {
        // Partial or malformed line; the board is append-only.
      }
    }
    posts.sort((a, b) => a.seq - b.seq);
    return posts;
  }

  head(posts = this.readBoard()) {
    return posts.length ? posts[posts.length - 1].seq : 0;
  }

  appendPost({ agent, text, channel }) {
    return this.withLock(() => {
      this.ensure();
      const seq = this.head() + 1;
      const post = { seq, agent, text, time: new Date().toISOString() };
      if (channel && channel !== 'main') post.channel = channel;
      fs.appendFileSync(this.boardPath, JSON.stringify(post) + '\n');
      return post;
    });
  }

  // --- channels ---

  readChannels() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.channelsPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  writeChannels(channels) {
    this.ensure();
    fs.writeFileSync(this.channelsPath, JSON.stringify(channels, null, 2) + '\n');
  }

  // --- runtime metadata ---

  readRuntime() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, 'runtime.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  writeRuntime(data) {
    this.ensure();
    fs.writeFileSync(path.join(this.dir, 'runtime.json'), JSON.stringify(data, null, 2) + '\n');
  }

  clearRuntime() {
    try {
      fs.unlinkSync(path.join(this.dir, 'runtime.json'));
    } catch {
      // Not running.
    }
  }
}

module.exports = { Store, resolveSwarmDir, sleepMs };
