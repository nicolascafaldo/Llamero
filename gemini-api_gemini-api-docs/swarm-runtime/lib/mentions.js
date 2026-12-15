'use strict';

/**
 * Parses @mentions the way the swarm board does:
 * - @name at a word start, case-insensitive, not followed by more name characters
 * - @prefix also reaches numbered copies (prefix-1, prefix-2, ...)
 * - @all is a broadcast
 * - @#channel addresses a whole channel
 */
function parseMentions(text, names = []) {
  const mentions = new Set();
  const channels = new Set();
  let all = false;

  const re = /@(#?)([A-Za-z0-9_-]+)/g;
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    const isChannel = match[1] === '#';
    const token = match[2].toLowerCase();

    if (isChannel) {
      channels.add(token);
      continue;
    }
    if (token === 'all') {
      all = true;
      continue;
    }
    for (const name of names) {
      const n = name.toLowerCase();
      if (token === n || token.startsWith(n + '-')) mentions.add(name);
    }
  }

  return { mentions: [...mentions], channels: [...channels], all };
}

module.exports = { parseMentions };
