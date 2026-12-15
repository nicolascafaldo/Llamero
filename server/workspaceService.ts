import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GitChangeFile, WorkspaceEntry } from '../shared/harnessTypes.ts';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.llamad',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'venv',
]);

const MAX_FILE_READ_BYTES = 256 * 1024;
const MAX_TREE_NODES = 600;
const MAX_TREE_DEPTH = 4;

export function resolveWorkspaceRoot(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Workspace folder does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${resolved}`);
  }
  return fs.realpathSync(resolved);
}

/**
 * Strictly confines any requested relative or absolute file path inside the workspace root.
 * Blocks `..` traversal and symlink escapes.
 */
export function resolveConfinedWorkspacePath(
  workspacePath: string,
  targetPath: string,
  allowNewFile = false
): { root: string; absolutePath: string; relativePath: string } {
  const root = resolveWorkspaceRoot(workspacePath);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(root, targetPath);

  const relCheck = path.relative(root, candidate);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error(`Access denied: "${targetPath}" is outside the active workspace.`);
  }

  if (fs.existsSync(candidate)) {
    const real = fs.realpathSync(candidate);
    const realRel = path.relative(root, real);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error(`Access denied: symlink "${targetPath}" escapes the active workspace.`);
    }
    return {
      root,
      absolutePath: real,
      relativePath: realRel.split(path.sep).join('/'),
    };
  }

  if (!allowNewFile) {
    throw new Error(`File not found: ${targetPath}`);
  }

  // Verify the nearest existing ancestor stays inside workspace root
  let ancestor = path.dirname(candidate);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync(ancestor);
  const ancestorRel = path.relative(root, realAncestor);
  if (ancestorRel.startsWith('..') || path.isAbsolute(ancestorRel)) {
    throw new Error(`Access denied: target directory for "${targetPath}" escapes workspace.`);
  }

  return {
    root,
    absolutePath: candidate,
    relativePath: relCheck.split(path.sep).join('/'),
  };
}

export function listWorkspaceTree(workspacePath: string): WorkspaceEntry[] {
  const root = resolveWorkspaceRoot(workspacePath);
  let visited = 0;

  const walk = (dir: string, depth: number): WorkspaceEntry[] => {
    if (depth > MAX_TREE_DEPTH || visited >= MAX_TREE_NODES) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }

    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    const out: WorkspaceEntry[] = [];
    for (const entry of entries) {
      if (visited >= MAX_TREE_NODES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;

      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      visited += 1;

      if (entry.isDirectory()) {
        out.push({
          name: entry.name,
          relativePath: rel,
          type: 'dir',
          children: walk(abs, depth + 1),
        });
      } else if (entry.isFile()) {
        let sizeBytes = 0;
        try {
          sizeBytes = fs.statSync(abs).size;
        } catch {
          // ignore
        }
        out.push({
          name: entry.name,
          relativePath: rel,
          type: 'file',
          sizeBytes,
        });
      }
    }
    return out;
  };

  return walk(root, 0);
}

export function flattenWorkspaceFiles(entries: WorkspaceEntry[]): string[] {
  const result: string[] = [];
  const visit = (nodes: WorkspaceEntry[]) => {
    for (const node of nodes) {
      if (node.type === 'file') {
        result.push(node.relativePath);
      } else if (node.children) {
        visit(node.children);
      }
    }
  };
  visit(entries);
  return result;
}

export function readWorkspaceFile(
  workspacePath: string,
  targetPath: string
): { relativePath: string; content: string; truncated: boolean; lineCount: number } {
  const { absolutePath, relativePath } = resolveConfinedWorkspacePath(workspacePath, targetPath, false);
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${relativePath}`);
  }
  const truncated = stat.size > MAX_FILE_READ_BYTES;
  const fd = fs.openSync(absolutePath, 'r');
  try {
    const len = Math.min(stat.size, MAX_FILE_READ_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    const content = buf.toString('utf8');
    return {
      relativePath,
      content,
      truncated,
      lineCount: content.split('\n').length,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function buildSimpleUnifiedDiff(
  relativePath: string,
  before: string,
  after: string
): string {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  const out: string[] = [`--- a/${relativePath}`, `+++ b/${relativePath}`];
  const maxLen = Math.max(oldLines.length, newLines.length);
  let shownChanges = 0;

  for (let i = 0; i < maxLen; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b) continue;
    out.push(`@@ line ${i + 1} @@`);
    if (a !== undefined) out.push(`- ${a}`);
    if (b !== undefined) out.push(`+ ${b}`);
    shownChanges += 1;
    if (shownChanges >= 60) {
      out.push('... (diff truncated)');
      break;
    }
  }
  return out.join('\n');
}

export function writeWorkspaceFile(
  workspacePath: string,
  targetPath: string,
  content: string
): { relativePath: string; diffPreview: string; created: boolean } {
  const { absolutePath, relativePath } = resolveConfinedWorkspacePath(workspacePath, targetPath, true);
  const existed = fs.existsSync(absolutePath);
  const before = existed ? fs.readFileSync(absolutePath, 'utf8') : '';
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, 'utf8');
  return {
    relativePath,
    diffPreview: buildSimpleUnifiedDiff(relativePath, before, content),
    created: !existed,
  };
}

export function patchWorkspaceFile(
  workspacePath: string,
  targetPath: string,
  oldText: string,
  newText: string
): { relativePath: string; diffPreview: string } {
  const { absolutePath, relativePath } = resolveConfinedWorkspacePath(workspacePath, targetPath, false);
  const before = fs.readFileSync(absolutePath, 'utf8');
  if (!before.includes(oldText)) {
    throw new Error(`Could not find target snippet in ${relativePath}.`);
  }
  const after = before.replace(oldText, newText);
  fs.writeFileSync(absolutePath, after, 'utf8');
  return {
    relativePath,
    diffPreview: buildSimpleUnifiedDiff(relativePath, before, after),
  };
}

export function searchWorkspaceText(
  workspacePath: string,
  query: string,
  maxMatches = 40
): Array<{ file: string; line: number; text: string }> {
  const q = query.trim();
  if (!q) return [];
  const root = resolveWorkspaceRoot(workspacePath);
  const tree = listWorkspaceTree(root);
  const files = flattenWorkspaceFiles(tree);
  const lowerQ = q.toLowerCase();
  const matches: Array<{ file: string; line: number; text: string }> = [];

  for (const rel of files) {
    if (matches.length >= maxMatches) break;
    if (rel.endsWith('.gguf') || rel.endsWith('.png') || rel.endsWith('.jpg') || rel.endsWith('.woff2')) {
      continue;
    }
    try {
      const abs = path.join(root, rel);
      const stat = fs.statSync(abs);
      if (stat.size > 200 * 1024) continue;
      const lines = fs.readFileSync(abs, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(lowerQ)) {
          matches.push({
            file: rel,
            line: i + 1,
            text: lines[i].trim().slice(0, 180),
          });
          if (matches.length >= maxMatches) break;
        }
      }
    } catch {
      // ignore unreadable binary/locked files
    }
  }
  return matches;
}

export function getWorkspaceGitInfo(workspacePath: string): {
  isGitRepo: boolean;
  branch: string | null;
  changes: GitChangeFile[];
} {
  const root = resolveWorkspaceRoot(workspacePath);
  const branchRes = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 4000,
  });

  if (branchRes.status !== 0) {
    return { isGitRepo: false, branch: null, changes: [] };
  }

  const branch = branchRes.stdout.trim() || 'HEAD';
  const statusRes = spawnSync('git', ['status', '--porcelain=v1'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
  });
  const lines = (statusRes.stdout || '').split('\n').filter((l) => l.trim().length > 0);
  const changes: GitChangeFile[] = [];

  for (const line of lines.slice(0, 40)) {
    const code = line.slice(0, 2).trim() || 'M';
    const rawPath = line.slice(3).trim().replace(/^"|"$/g, '');
    if (!rawPath || rawPath.startsWith('.llamad/')) continue;

    let diff = '';
    let additions = 0;
    let deletions = 0;

    if (code === '??') {
      try {
        const read = readWorkspaceFile(root, rawPath);
        const fileLines = read.content.split('\n');
        additions = fileLines.length;
        diff = [`--- /dev/null`, `+++ b/${rawPath}`, ...fileLines.slice(0, 120).map((l) => `+${l}`)].join('\n');
      } catch {
        diff = `(Untracked file: ${rawPath})`;
      }
    } else {
      const diffRes = spawnSync('git', ['diff', 'HEAD', '--', rawPath], {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
      });
      diff = (diffRes.stdout || '').slice(0, 24000);
      for (const dLine of diff.split('\n')) {
        if (dLine.startsWith('+') && !dLine.startsWith('+++')) additions += 1;
        if (dLine.startsWith('-') && !dLine.startsWith('---')) deletions += 1;
      }
    }

    changes.push({
      path: rawPath,
      status: code,
      additions,
      deletions,
      diff,
    });
  }

  return { isGitRepo: true, branch, changes };
}

export function revertWorkspaceGitFile(workspacePath: string, relativePath: string): void {
  const { root, relativePath: safeRel } = resolveConfinedWorkspacePath(workspacePath, relativePath, true);
  const res = spawnSync('git', ['checkout', '--', safeRel], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (res.status !== 0) {
    throw new Error(res.stderr?.trim() || `Could not revert ${safeRel} via git checkout.`);
  }
}

export function readAgentsMd(workspacePath: string): { exists: boolean; content: string } {
  try {
    const root = resolveWorkspaceRoot(workspacePath);
    const p = path.join(root, 'AGENTS.md');
    if (!fs.existsSync(p)) return { exists: false, content: '' };
    return { exists: true, content: fs.readFileSync(p, 'utf8').slice(0, 16000) };
  } catch {
    return { exists: false, content: '' };
  }
}

export function generateAgentsMdDraft(workspacePath: string): string {
  const root = resolveWorkspaceRoot(workspacePath);
  const name = path.basename(root);
  const topEntries = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => !IGNORED_DIRS.has(e.name))
    .slice(0, 20)
    .map((e) => `- \`${e.name}${e.isDirectory() ? '/' : ''}\``);

  let scriptsSection = '- Inspect available project scripts before running builds or tests.';
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      if (pkg.scripts) {
        scriptsSection = Object.entries(pkg.scripts)
          .map(([k, v]) => `- \`npm run ${k}\` — \`${v}\``)
          .join('\n');
      }
    } catch {
      // ignore
    }
  }

  return [
    `# AGENTS.md — ${name}`,
    '',
    '## Project Layout',
    ...topEntries,
    '',
    '## Build & Verification Commands',
    scriptsSection,
    '',
    '## Coding & Review Guidelines',
    '- Read files before modifying them and keep diffs focused.',
    '- Never commit or print secrets from `.env` files.',
    '- Run build/typecheck verification before finishing a Build task.',
    '',
  ].join('\n');
}
