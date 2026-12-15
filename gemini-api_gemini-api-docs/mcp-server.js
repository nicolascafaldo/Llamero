#!/usr/bin/env node
/**
 * Local MCP Server for Swarm
 *
 * Implements the Model Context Protocol (MCP) over stdio to provide:
 * - swarm: status/models/title of the local swarm
 * - post_message: post to the swarm board
 * - read_board: read posts from the swarm board
 * - swarm_wait: wait until a new post arrives
 *
 * Backed entirely by the file-based swarm board:
 *   <swarmDir>/board.jsonl   append-only posts: {"seq","agent","text","time",...}
 *   <swarmDir>/members.json  roster: {"title","members":{name:{...}}}
 *
 * swarmDir resolution (first match wins):
 *   1. SWARM_DIR
 *   2. <ANTIGRAVITY_EXECUTABLE_DATA_DIR>/brain/<conversation>/.system_generated/swarm
 *   3. <cwd>/.swarm
 *
 * The posting agent name is SWARM_AGENT (default "coordinator").
 * No network access.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// --- Swarm location ---

function resolveSwarmDir() {
  if (process.env.SWARM_DIR) return path.resolve(process.env.SWARM_DIR);
  const appData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  const conversation = process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.OPENCODE_SESSION_ID;
  if (appData && conversation) {
    return path.join(appData, 'brain', conversation, '.system_generated', 'swarm');
  }
  return path.join(process.cwd(), '.swarm');
}

const SWARM_DIR = resolveSwarmDir();
const BOARD_PATH = path.join(SWARM_DIR, 'board.jsonl');
const MEMBERS_PATH = path.join(SWARM_DIR, 'members.json');
const LOCK_PATH = path.join(SWARM_DIR, '.board.lock');
const SELF = process.env.SWARM_AGENT || 'coordinator';

function ensureSwarmDir() {
  fs.mkdirSync(SWARM_DIR, { recursive: true });
}

// --- Board and roster helpers ---

function readMembers() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MEMBERS_PATH, 'utf8'));
    return {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      members: parsed.members && typeof parsed.members === 'object' ? parsed.members : {},
    };
  } catch {
    return { title: '', members: {} };
  }
}

function readBoard() {
  let raw;
  try {
    raw = fs.readFileSync(BOARD_PATH, 'utf8');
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
      // Partial or malformed line; the board is append-only, so skip it.
    }
  }

  posts.sort((a, b) => a.seq - b.seq);
  return posts;
}

function headSeq(posts = readBoard()) {
  return posts.length ? posts[posts.length - 1].seq : 0;
}

function memberNames() {
  return Object.keys(readMembers().members);
}

/** Mention targets: the roster plus the posting agent itself. */
function mentionNames() {
  return [...new Set([...memberNames(), SELF])];
}

/**
 * Parses @mentions the way the swarm board does: @name at a word start,
 * case-insensitive, not followed by more name characters. @all is broadcast.
 * @prefix also reaches numbered copies (prefix-1, prefix-2, ...).
 */
function parseMentions(text, names) {
  const mentions = new Set();
  let all = false;
  const re = /@([A-Za-z0-9_-]+)/g;
  let match;
  while ((match = re.exec(text))) {
    const token = match[1].toLowerCase();
    if (token === 'all') {
      all = true;
      continue;
    }
    for (const name of names) {
      const n = name.toLowerCase();
      if (token === n || token.startsWith(n + '-')) mentions.add(name);
    }
  }
  return { mentions: [...mentions], all };
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Serializes board writes across processes using an exclusive lock file. */
function withBoardLock(fn) {
  ensureSwarmDir();
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx');
      try {
        return fn();
      } finally {
        fs.closeSync(fd);
        try {
          fs.unlinkSync(LOCK_PATH);
        } catch {
          // Already gone.
        }
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Break a stale lock left by a crashed writer.
      try {
        if (Date.now() - fs.statSync(LOCK_PATH).mtimeMs > 10000) {
          fs.unlinkSync(LOCK_PATH);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) throw new Error('Timed out waiting for the swarm board lock');
      sleepMs(25);
    }
  }
}

function appendPost(text, channel) {
  const seq = headSeq() + 1;
  const post = { seq, agent: SELF, text, time: new Date().toISOString() };
  if (channel && channel !== 'main') post.channel = channel;
  fs.appendFileSync(BOARD_PATH, JSON.stringify(post) + '\n');
  return post;
}

// --- Tool implementations ---

/**
 * Runs the swarm CLI for actions that need the runtime (add/kill/model/channel).
 * Set SWARM_CLI to the path of swarm-runtime/swarm.js.
 */
function runCli(args) {
  const cli = process.env.SWARM_CLI;
  if (!cli) {
    throw new Error('This action needs the swarm CLI: set SWARM_CLI to the path of swarm-runtime/swarm.js');
  }
  const isScript = cli.endsWith('.js') || cli.endsWith('.mjs');
  const result = isScript
    ? spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: process.env })
    : spawnSync(cli, args, { encoding: 'utf8', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `swarm CLI exited ${result.status}`).trim());
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { ok: true, output: result.stdout.trim() };
  }
}

const tools = {
  swarm: async (params) => {
    const action = params.action || 'status';
    const members = readMembers();
    const posts = readBoard();
    const head = headSeq(posts);

    if (action === 'status') {
      const list = Object.entries(members.members).map(([name, member]) => ({
        name,
        role: member.role || 'worker',
        model: member.model || '',
        state: member.killed ? 'killed' : member.wait_since ? 'waiting' : 'working',
        conversation_id: member.conversation_id || '',
      }));
      return {
        ok: true,
        dir: SWARM_DIR,
        agent: SELF,
        title: members.title,
        head,
        members: list,
      };
    }

    if (action === 'models') {
      const byModel = {};
      for (const [name, member] of Object.entries(members.members)) {
        const model = member.model || '(default)';
        (byModel[model] ||= []).push(name);
      }
      return {
        ok: true,
        models: Object.entries(byModel).map(([model, names]) => ({ model, members: names })),
        note: 'File-backed board: live quota is not available.',
      };
    }

    if (action === 'title') {
      if (typeof params.title !== 'string' || !params.title.trim()) {
        throw new Error('title is required for action "title"');
      }
      return withBoardLock(() => {
        const current = readMembers();
        current.title = params.title.trim();
        fs.writeFileSync(MEMBERS_PATH, JSON.stringify(current, null, 2) + '\n');
        return { ok: true, title: current.title };
      });
    }

    if (['add', 'kill', 'model', 'channel', 'daemon'].includes(action)) {
      if (action === 'daemon') {
        const op = params.op || 'status';
        const args = ['daemon', op, '--json'];
        if (params.worker_cmd) args.push('--worker-cmd', params.worker_cmd);
        if (params.poll) args.push('--poll', String(params.poll));
        return runCli(args);
      }
      if (action === 'add') {
        if (!params.name || !params.brief) throw new Error('add requires name and brief');
        const args = ['add', '--name', params.name, '--brief', params.brief, '--json'];
        if (params.model) args.push('--model', params.model);
        if (params.role) args.push('--role', params.role);
        if (Array.isArray(params.channels) && params.channels.length) args.push('--channels', params.channels.join(','));
        if (params.wake) args.push('--wake', params.wake);
        return runCli(args);
      }
      if (action === 'kill') {
        if (!params.name) throw new Error('kill requires name');
        return runCli(['kill', params.name, '--json']);
      }
      if (action === 'model') {
        if (!params.name || !params.model) throw new Error('model requires name and model');
        return runCli(['model', params.name, params.model, '--json']);
      }
      const op = params.op || 'list';
      const args = ['channel', op];
      if (op === 'create') {
        if (!params.channel) throw new Error('channel create requires channel');
        args.push(params.channel);
        if (params.topic) args.push('--topic', params.topic);
      } else if (op === 'archive') {
        if (!params.channel) throw new Error('channel archive requires channel');
        args.push(params.channel);
      } else if (op === 'subscribe' || op === 'unsubscribe') {
        if (!params.name || !params.channel) throw new Error(`channel ${op} requires name and channel`);
        args.push(params.name, params.channel);
      }
      args.push('--json');
      return runCli(args);
    }

    throw new Error(
      `action "${action}" is not available (available: status, models, title, add, kill, model, channel, daemon).`
    );
  },

  post_message: async (params) => {
    if (typeof params.text !== 'string' || !params.text.trim()) {
      throw new Error('text is required');
    }
    const channel = typeof params.channel === 'string' ? params.channel : '';
    const post = withBoardLock(() => appendPost(params.text, channel));
    const { mentions, all } = parseMentions(post.text, mentionNames());
    return { ok: true, post: { ...post, mentions, all }, head: post.seq };
  },

  read_board: async (params) => {
    const limit = clamp(Number(params.limit) || 50, 1, 200);
    const channel = typeof params.channel === 'string' ? params.channel : '';
    const since = Number.isFinite(Number(params.since)) && params.since !== undefined && params.since !== null
      ? Number(params.since)
      : null;

    const all = readBoard();
    const head = headSeq(all);
    let posts = all;
    if (channel && channel !== '*') {
      posts = posts.filter((p) => (p.channel || 'main') === channel);
    }

    let selected;
    let offset;
    if (since === null) {
      offset = Math.max(0, posts.length - limit);
      selected = posts.slice(offset);
    } else {
      const after = posts.filter((p) => p.seq > since);
      offset = posts.length - after.length;
      selected = after.slice(0, limit);
    }

    const names = mentionNames();
    const messages = selected.map((p) => ({ ...p, ...parseMentions(p.text, names) }));
    const lastSeq = messages.length ? messages[messages.length - 1].seq : since ?? 0;
    const hasMore = posts.some((p) => p.seq > lastSeq);

    return {
      ok: true,
      head,
      channel: channel || '*',
      count: messages.length,
      messagesOffset: offset,
      hasMore,
      messages,
    };
  },

  swarm_wait: async (params) => {
    const since = Number.isFinite(Number(params.since)) && params.since !== undefined && params.since !== null
      ? Number(params.since)
      : headSeq();
    const mentionsOnly = params.mentions_only === true;
    const timeoutSeconds = clamp(Number(params.timeout_seconds) || 60, 1, 300);
    const deadline = Date.now() + timeoutSeconds * 1000;
    const names = mentionNames();

    for (;;) {
      const fresh = readBoard().filter((p) => p.seq > since);
      const matching = mentionsOnly
        ? fresh.filter((p) => {
            const { mentions, all } = parseMentions(p.text, names);
            return all || mentions.includes(SELF) || mentions.some((n) => SELF.startsWith(n + '-'));
          })
        : fresh;

      if (matching.length) {
        return {
          ok: true,
          woke: true,
          head: headSeq(),
          messages: matching.map((p) => ({ ...p, ...parseMentions(p.text, names) })),
        };
      }

      if (Date.now() >= deadline) {
        return { ok: true, woke: false, timeout: true, head: headSeq() };
      }

      await sleep(400);
    }
  },
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// --- MCP tool input schemas ---

const swarmInput = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'models', 'title', 'add', 'kill', 'model', 'channel', 'daemon'],
      description:
        'status: roster and board head; models: models in the roster; title: name the swarm; add/kill/model/channel: manage the swarm; daemon: start/stop/status the runtime (lifecycle actions need SWARM_CLI). Adding a member auto-starts the runtime.',
    },
    title: { type: 'string', description: 'Swarm title (action "title").' },
    name: { type: 'string', description: 'Member name (add, kill, model, channel subscribe/unsubscribe).' },
    brief: { type: 'string', description: 'Worker brief (action "add").' },
    model: { type: 'string', description: 'Model for the member (add, model).' },
    role: { type: 'string', description: 'Member role (action "add", default worker).' },
    channels: { type: 'array', items: { type: 'string' }, description: 'Channels to subscribe the member to (action "add").' },
    wake: { type: 'string', enum: ['mentions', 'any'], description: 'Wake mode (action "add").' },
    op: {
      type: 'string',
      enum: ['create', 'list', 'archive', 'subscribe', 'unsubscribe', 'start', 'stop', 'status'],
      description: 'Channel operation (create/list/archive/subscribe/unsubscribe) or daemon operation (start/stop/status).',
    },
    channel: { type: 'string', description: 'Channel name (channel action).' },
    topic: { type: 'string', description: 'Channel topic (channel create).' },
    worker_cmd: { type: 'string', description: 'Worker command for the runtime (daemon start).' },
    poll: { type: 'integer', description: 'Runtime poll interval in ms (daemon start).' },
  },
  additionalProperties: false,
};

const postMessageInput = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Message text. Use @name to wake a member; @all broadcasts.' },
    channel: { type: 'string', description: 'Channel to post in (default: main).' },
  },
  required: ['text'],
  additionalProperties: false,
};

const readBoardInput = {
  type: 'object',
  properties: {
    since: { type: 'integer', description: 'Only return posts with seq greater than this.' },
    limit: { type: 'integer', description: 'Maximum posts to return (1-200, default 50).' },
    channel: { type: 'string', description: 'Channel to read; "*" reads every channel.' },
  },
  additionalProperties: false,
};

const swarmWaitInput = {
  type: 'object',
  properties: {
    since: { type: 'integer', description: 'Wait for posts with seq greater than this (default: current head).' },
    mentions_only: { type: 'boolean', description: 'Only wake for posts that mention you or @all.' },
    timeout_seconds: { type: 'integer', description: 'How long to wait (1-300, default 60).' },
  },
  additionalProperties: false,
};

const toolList = [
  {
    name: 'swarm',
    description:
      'Inspect and manage the local swarm. Actions: status, models, title, add, kill, model, channel (lifecycle actions need SWARM_CLI).',
    inputSchema: swarmInput,
  },
  {
    name: 'post_message',
    description: 'Post a message to the swarm board. @name wakes a member; @all broadcasts.',
    inputSchema: postMessageInput,
  },
  {
    name: 'read_board',
    description: 'Read posts from the swarm board, optionally since a sequence number or from one channel.',
    inputSchema: readBoardInput,
  },
  {
    name: 'swarm_wait',
    description: 'Wait until a new board post arrives (optionally only mentions of you). Free while waiting.',
    inputSchema: swarmWaitInput,
  },
];

// --- MCP JSON-RPC protocol ---

async function handleMessage(message) {
  if (message.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'swarm', version: '1.0.0' },
      },
    };
  }

  if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') {
    return null;
  }

  if (message.method === 'ping') {
    return { jsonrpc: '2.0', id: message.id, result: {} };
  }

  if (message.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: { tools: toolList },
    };
  }

  if (message.method === 'tools/call') {
    const { name, arguments: args } = message.params || {};
    const handler = tools[name];

    if (!handler) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      };
    }

    try {
      const result = await handler(args || {});
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: false,
        },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: errorMessage }],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: `Method not found: ${message.method}` },
  };
}

// --- Stdio event loop ---

let buffer = '';

// A client may disconnect mid-write; exiting quietly is normal for a stdio server.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

process.stdin.setEncoding('utf8');

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  processMessages();
});

async function processMessages() {
  while (buffer.length > 0) {
    let message = null;
    let remaining = buffer;

    const newlineIndex = buffer.indexOf('\n');
    if (newlineIndex >= 0) {
      const line = buffer.substring(0, newlineIndex);
      remaining = buffer.substring(newlineIndex + 1);
      if (!line.trim()) {
        buffer = remaining;
        continue;
      }
      try {
        message = JSON.parse(line);
      } catch {
        // A message may span lines (e.g. pretty-printed JSON); try the whole buffer.
        try {
          message = JSON.parse(buffer);
          remaining = '';
        } catch {
          return; // Incomplete message, wait for more data.
        }
      }
    } else {
      // No newline yet; the buffer may still hold a complete message.
      try {
        message = JSON.parse(buffer);
        remaining = '';
      } catch {
        return; // Incomplete message, wait for more data.
      }
    }

    if (message) {
      const response = await handleMessage(message);
      if (response && response.id !== undefined) {
        process.stdout.write(JSON.stringify(response) + '\n');
      }
      buffer = remaining;
    } else {
      break;
    }
  }
}
