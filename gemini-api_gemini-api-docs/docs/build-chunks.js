#!/usr/bin/env node
/**
 * Builds docs/chunks.json from the markdown pages in docs/pages/.
 *
 * Each page becomes one chunk:
 * - chunk_id: relative path without .md (e.g. guides/quickstart)
 * - scope: derived from the top-level directory
 * - title: first H1 in the page
 * - snippet: first paragraph after the title
 *
 * Run: node docs/build-chunks.js
 */
const fs = require('fs');
const path = require('path');

const pagesDir = path.join(__dirname, 'pages');
const outPath = path.join(__dirname, 'chunks.json');

const scopeByDir = {
  guides: 'guide',
  'api-reference': 'api-reference',
  'type-reference': 'type-reference',
  sdk: 'sdk',
  migration: 'migration',
  deprecated: 'deprecated',
};

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function firstParagraph(lines) {
  let started = false;
  const para = [];
  for (const line of lines) {
    if (!started) {
      if (!line.trim() || line.startsWith('#') || line.startsWith('```')) continue;
      started = true;
    }
    if (!line.trim()) break;
    para.push(line.trim());
  }
  return para
    .join(' ')
    .replace(/[`*]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}

const chunks = {};
const files = walk(pagesDir)
  .filter((file) => file.endsWith('.md'))
  .sort();

for (const file of files) {
  const rel = path.relative(pagesDir, file).split(path.sep);
  const chunkId = rel.join('/').replace(/\.md$/, '');
  const scope = scopeByDir[rel[0]] || 'guide';
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\n');
  const titleLine = lines.find((line) => line.startsWith('# '));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : chunkId;

  chunks[chunkId] = {
    title,
    scope,
    snippet: firstParagraph(lines),
    content,
    chunk_id: chunkId,
  };
}

fs.writeFileSync(outPath, JSON.stringify(chunks, null, 2) + '\n');
console.log(`Wrote ${Object.keys(chunks).length} chunks to ${outPath}`);
