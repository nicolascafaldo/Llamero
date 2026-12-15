#!/usr/bin/env node
'use strict';

/**
 * swarm CLI - manage a local swarm backed by files.
 *
 *   swarm init
 *   swarm status [--json]
 *   swarm add --name parser --brief "..." [--model m] [--role worker]
 *             [--channels a,b] [--wake mentions|any]
 *   swarm kill <name>
 *   swarm model <name> <model>
 *   swarm title <title>
 *   swarm post <text> [--channel c] [--agent name]
 *   swarm read [--since N] [--limit N] [--channel c] [--json]
 *   swarm wait [--since N] [--mentions-only] [--timeout S] [--agent name]
 *   swarm channel create <name> [--topic t] | list | archive <name>
 *                 | subscribe <member> <channel> | unsubscribe <member> <channel>
 *   swarm daemon start [--worker-cmd CMD] [--poll MS] | status | stop
 *
 * Global: --dir <swarmDir>, --json
 */
const path = require('path');
const { spawn } = require('child_process');
const { Store } = require('./lib/state');
const { parseMentions } = require('./lib/mentions');

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=');
      if (inline !== undefined) flags[key] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function print(value, flags, human) {
  if (flags.json || !human) console.log(JSON.stringify(value, null, 2));
  else console.log(human);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function runtimeStatus(store) {
  const runtime = store.readRuntime();
  return runtime && isAlive(runtime.pid) ? runtime : null;
}

async function startDaemon(store, { workerCmd, poll } = {}) {
  const existing = runtimeStatus(store);
  if (existing) return { ok: true, started: false, runtime: existing };

  store.ensure();
  const runtimePath = path.join(__dirname, 'runtime.js');
  const args = [runtimePath];
  const cmd = workerCmd || process.env.SWARM_WORKER_CMD;
  if (cmd) args.push('--worker-cmd', String(cmd));
  if (poll) args.push('--poll', String(poll));

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, SWARM_DIR: store.dir },
  });
  child.unref();

  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const runtime = store.readRuntime();
    if (runtime && runtime.pid === child.pid) return { ok: true, started: true, runtime };
  }
  return { ok: true, started: true, pending: true, pid: child.pid };
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.dir) process.env.SWARM_DIR = path.resolve(String(flags.dir));

  const store = new Store();
  const command = positional[0];
  const agent = String(flags.agent || process.env.SWARM_AGENT || 'coordinator');

  if (!command || command === 'help') {
    console.log('swarm <init|status|add|kill|model|title|post|read|wait|channel|daemon> [options]');
    return;
  }

  if (command === 'init') {
    store.ensure();
    const fs = require('fs');
    if (!fs.existsSync(store.membersPath)) {
      store.writeMembers({ title: String(flags.title || ''), members: {} });
    }
    if (!fs.existsSync(store.channelsPath)) store.writeChannels({});
    print({ ok: true, dir: store.dir }, flags, `Initialized swarm at ${store.dir}`);
    return;
  }

  if (command === 'status') {
    const members = store.readMembers();
    const posts = store.readBoard();
    const head = store.head(posts);
    const runtime = store.readRuntime();
    const list = Object.entries(members.members).map(([name, member]) => ({
      name,
      role: member.role || 'worker',
      model: member.model || '',
      state: store.stateOf(member),
      channels: member.channels || [],
      wait_since: member.wait_since ?? null,
      pid: member.pid ?? null,
      unread: Math.max(0, head - (Number(member.last_read_seq) || 0)),
    }));
    const value = {
      dir: store.dir,
      title: members.title,
      head,
      runtime: runtime && isAlive(runtime.pid) ? runtime : null,
      members: list,
    };
    const human = [
      `Swarm: ${members.title || '(untitled)'}  head #${head}  dir ${store.dir}`,
      value.runtime ? `Runtime: pid ${value.runtime.pid}` : 'Runtime: not running',
      ...list.map(
        (m) => `  ${m.state.padEnd(7)} ${m.name} (${m.role}${m.model ? `, ${m.model}` : ''}) channels: ${m.channels.join(',') || '-'}`
      ),
    ].join('\n');
    print(value, flags, human);
    return;
  }

  if (command === 'add') {
    const name = String(flags.name || '');
    const brief = String(flags.brief || '');
    if (!name) throw new Error('add: --name is required');
    if (!brief) throw new Error('add: --brief is required');
    if (name === 'all') throw new Error('add: "all" is reserved');

    const member = store.updateMembers((members) => {
      if (members.members[name]) throw new Error(`add: member "${name}" already exists`);
      members.members[name] = {
        name,
        brief,
        role: String(flags.role || 'worker'),
        model: String(flags.model || ''),
        wake_mode: flags.wake === 'any' ? 'any' : 'mentions',
        channels: String(flags.channels || '')
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean),
        conversation_id: '',
        killed: false,
        wait_since: 0,
        brief_pending: true,
        added_at: new Date().toISOString(),
        pid: null,
      };
      return members.members[name];
    });
    let runtime = null;
    const autostart = flags['no-autostart'] !== true && process.env.SWARM_AUTOSTART !== '0';
    if (autostart) {
      try {
        runtime = await startDaemon(store);
      } catch (error) {
        runtime = { ok: false, error: error.message };
      }
    }
    const pid = runtime?.runtime?.pid ?? runtime?.pid;
    print(
      { ok: true, member, runtime },
      flags,
      `Added ${name} (${member.role})${pid ? ` · runtime pid ${pid}` : ''}`
    );
    return;
  }

  if (command === 'kill') {
    const name = positional[1];
    if (!name) throw new Error('kill: member name is required');
    const member = store.updateMembers((members) => {
      const m = members.members[name];
      if (!m) throw new Error(`kill: unknown member "${name}"`);
      m.killed = true;
      return m;
    });
    if (member.pid && isAlive(member.pid)) {
      try {
        process.kill(member.pid, 'SIGTERM');
      } catch {
        // The runtime also supervises it.
      }
    }
    print({ ok: true, killed: name }, flags, `Killed ${name}`);
    return;
  }

  if (command === 'model') {
    const name = positional[1];
    const model = positional[2];
    if (!name || !model) throw new Error('model: <name> <model> is required');
    store.updateMembers((members) => {
      const m = members.members[name];
      if (!m) throw new Error(`model: unknown member "${name}"`);
      m.model = model;
    });
    print({ ok: true, name, model }, flags, `${name} now uses ${model} (next turn)`);
    return;
  }

  if (command === 'title') {
    const title = positional.slice(1).join(' ') || String(flags.title || '');
    if (!title) throw new Error('title: a title is required');
    store.updateMembers((members) => {
      members.title = title;
    });
    print({ ok: true, title }, flags, `Swarm titled "${title}"`);
    return;
  }

  if (command === 'post') {
    const text = positional.slice(1).join(' ') || String(flags.text || '');
    if (!text) throw new Error('post: text is required');
    const post = store.appendPost({ agent, text, channel: flags.channel ? String(flags.channel) : '' });
    const { mentions, channels, all } = parseMentions(text, [...store.names(), agent]);
    print({ ok: true, post: { ...post, mentions, channels, all } }, flags, `#${post.seq} @${agent}: ${text}`);
    return;
  }

  if (command === 'read') {
    const limit = clamp(Number(flags.limit) || 50, 1, 200);
    const since = flags.since !== undefined ? Number(flags.since) : null;
    const channel = flags.channel ? String(flags.channel) : '';
    const all = store.readBoard();
    const head = store.head(all);
    let posts = all;
    if (channel && channel !== '*') posts = posts.filter((p) => (p.channel || 'main') === channel);
    let selected;
    if (since === null) selected = posts.slice(-limit);
    else selected = posts.filter((p) => p.seq > since).slice(0, limit);
    const names = [...store.names(), agent];
    const messages = selected.map((p) => ({ ...p, ...parseMentions(p.text, names) }));
    const human = messages
      .map((m) => `#${m.seq} @${m.agent}${m.channel ? ` [#${m.channel}]` : ''} ${m.time}: ${m.text}`)
      .join('\n');
    print({ ok: true, head, channel: channel || '*', count: messages.length, messages }, flags, human || '(no posts)');
    return;
  }

  if (command === 'wait') {
    const since = flags.since !== undefined ? Number(flags.since) : store.head();
    const mentionsOnly = flags['mentions-only'] === true || flags.mentions_only === true;
    const timeoutSeconds = clamp(Number(flags.timeout) || 60, 1, 300);
    const deadline = Date.now() + timeoutSeconds * 1000;
    const names = [...store.names(), agent];
    for (;;) {
      const fresh = store.readBoard().filter((p) => p.seq > since);
      const matching = mentionsOnly
        ? fresh.filter((p) => {
            const { mentions, channels, all } = parseMentions(p.text, names);
            const member = store.readMembers().members[agent];
            const subscribed = member && (member.channels || []);
            return (
              all ||
              mentions.includes(agent) ||
              mentions.some((n) => agent.startsWith(n + '-')) ||
              channels.some((c) => subscribed.includes(c))
            );
          })
        : fresh;
      if (matching.length) {
        const human = matching.map((m) => `#${m.seq} @${m.agent}: ${m.text}`).join('\n');
        print({ ok: true, woke: true, head: store.head(), messages: matching }, flags, human);
        return;
      }
      if (Date.now() >= deadline) {
        print({ ok: true, woke: false, timeout: true, head: store.head() }, flags, 'Timed out waiting for new posts');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  if (command === 'channel') {
    const op = positional[1];
    const name = (positional[2] || '').toLowerCase();
    if (op === 'create') {
      if (!name) throw new Error('channel create: a name is required');
      const channels = store.readChannels();
      if (channels[name]) throw new Error(`channel create: "${name}" already exists`);
      channels[name] = { topic: String(flags.topic || ''), created_at: new Date().toISOString(), archived: false };
      store.writeChannels(channels);
      print({ ok: true, channel: name, topic: channels[name].topic }, flags, `Created #${name}`);
      return;
    }
    if (op === 'list' || !op) {
      const channels = store.readChannels();
      const members = store.readMembers().members;
      const list = Object.entries(channels).map(([channel, info]) => ({
        channel,
        ...info,
        subscribers: Object.entries(members)
          .filter(([, m]) => (m.channels || []).includes(channel))
          .map(([n]) => n),
      }));
      const human = list
        .map((c) => `#${c.channel}${c.archived ? ' (archived)' : ''} subscribers: ${c.subscribers.join(',') || '-'} ${c.topic ? `- ${c.topic}` : ''}`)
        .join('\n');
      print({ ok: true, channels: list }, flags, human || '(no channels)');
      return;
    }
    if (op === 'archive') {
      const channels = store.readChannels();
      if (!channels[name]) throw new Error(`channel archive: unknown channel "${name}"`);
      channels[name].archived = true;
      store.writeChannels(channels);
      print({ ok: true, archived: name }, flags, `Archived #${name}`);
      return;
    }
    if (op === 'subscribe' || op === 'unsubscribe') {
      const memberName = positional[2];
      const channelName = (positional[3] || '').toLowerCase();
      if (!memberName || !channelName) throw new Error(`channel ${op}: <member> <channel> is required`);
      store.updateMembers((members) => {
        const m = members.members[memberName];
        if (!m) throw new Error(`channel ${op}: unknown member "${memberName}"`);
        m.channels = m.channels || [];
        if (op === 'subscribe' && !m.channels.includes(channelName)) m.channels.push(channelName);
        if (op === 'unsubscribe') m.channels = m.channels.filter((c) => c !== channelName);
      });
      print({ ok: true, member: memberName, channel: channelName, op }, flags, `${op} ${memberName} ${op === 'subscribe' ? 'to' : 'from'} #${channelName}`);
      return;
    }
    throw new Error(`channel: unknown op "${op}" (create, list, archive, subscribe, unsubscribe)`);
  }

  if (command === 'daemon') {
    const op = positional[1] || 'status';
    if (op === 'start') {
      const result = await startDaemon(store, { workerCmd: flags['worker-cmd'], poll: flags.poll });
      const pid = result.runtime?.pid ?? result.pid;
      print(
        result,
        flags,
        result.started ? `Runtime started (pid ${pid})` : `Runtime already running (pid ${pid})`
      );
      return;
    }
    if (op === 'status') {
      const runtime = runtimeStatus(store);
      const value = runtime ? { running: true, ...runtime } : { running: false };
      print(value, flags, value.running ? `Runtime running (pid ${runtime.pid})` : 'Runtime not running');
      return;
    }
    if (op === 'stop') {
      const runtime = store.readRuntime();
      if (!runtime || !isAlive(runtime.pid)) {
        store.clearRuntime();
        print({ ok: true, stopped: false }, flags, 'Runtime not running');
        return;
      }
      process.kill(runtime.pid, 'SIGTERM');
      for (let i = 0; i < 50; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!isAlive(runtime.pid)) break;
      }
      store.clearRuntime();
      print({ ok: true, stopped: true, pid: runtime.pid }, flags, `Runtime stopped (pid ${runtime.pid})`);
      return;
    }
    throw new Error(`daemon: unknown op "${op}" (start, status, stop)`);
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
