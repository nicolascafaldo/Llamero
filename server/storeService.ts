import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentProfile,
  McpServerConfig,
} from '../shared/harnessTypes.ts';
import type {
  StoreCatalogEntry,
  StoreCatalogSnapshot,
  StoreInspectResponse,
  StoreInstalledRecord,
  StoreInstallRequest,
  StorePackageKind,
  StorePackageManifest,
  StoreRegistryConfig,
  StoreRegistryIndex,
  StoreRiskLevel,
  StoreSecurityAuditReport,
  StoreSecurityFinding,
} from '../shared/storeTypes.ts';
import {
  ensureExtensionsDirs,
  getExtensionsPaths,
  readLlameroJsonc,
  writeLlameroJsonc,
} from './extensionsStore.ts';
import { loadHarnessConfig, saveHarnessConfig } from './harnessStore.ts';
import { resolveAppPath } from './appRoot.ts';

const LLAMAD_DIR = resolveAppPath('.llamad');
const STORE_CACHE_FILE = path.join(LLAMAD_DIR, 'store-cache.json');
const STORE_INSTALLED_FILE = path.join(LLAMAD_DIR, 'store-installed.json');
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const STAGING_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export const DEFAULT_OFFICIAL_REGISTRY: StoreRegistryConfig = {
  id: 'llamero-official',
  name: 'Llamero Community Store',
  url: 'https://raw.githubusercontent.com/nicolascafaldo/llamero-store/main/registry.json',
  enabled: true,
  official: true,
};

/**
 * Built-in curated starter catalog used as a graceful offline fallback when
 * the remote GitHub registry is unreachable or not yet published.
 */
const BUILTIN_STARTER_PACKAGES: StorePackageManifest[] = [
  {
    id: 'conventional-changelog',
    kind: 'plugin',
    name: 'Conventional Changelog',
    version: '1.0.0',
    author: 'llamero-community',
    license: 'Apache-2.0',
    description: 'Generate structured CHANGELOG.md release notes grouped by feat, fix, perf, and breaking changes from git history.',
    tags: ['git', 'release', 'changelog', 'docs'],
    runtime: 'markdown',
    entrypoint: 'SKILL.md',
    permissions: { filesystem: 'read', shell: false },
    trustTier: 'official',
    verified: true,
    sourceUrl: 'https://github.com/nicolascafaldo/llamero-store',
    files: [
      {
        path: 'SKILL.md',
        content: [
          '---',
          'name: conventional-changelog',
          'description: Generate structured CHANGELOG.md release notes grouped by feat, fix, perf, and breaking changes from git history.',
          '---',
          '',
          '# Conventional Changelog Generator',
          '',
          'When invoked, inspect recent git commits since the last tag (or last 30 commits if no tags exist) and produce a crisp Keep-a-Changelog formatted release note:',
          '',
          '1. Run `git log --oneline -n 30` (read-only) to inspect commit subjects.',
          '2. Group entries into **Added**, **Changed**, **Fixed**, **Security**, and **Breaking Changes**.',
          '3. Highlight user-facing impact and link relevant file paths.',
          '4. Present the draft in Markdown before writing to `CHANGELOG.md`.',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'api-contract-auditor',
    kind: 'plugin',
    name: 'API Contract Auditor',
    version: '1.0.0',
    author: 'llamero-community',
    license: 'MIT',
    description: 'Audit REST/JSON API routes against frontend callers and TypeScript types to catch schema drift, missing status codes, and unvalidated inputs.',
    tags: ['api', 'audit', 'typescript', 'review'],
    runtime: 'markdown',
    entrypoint: 'SKILL.md',
    permissions: { filesystem: 'read', shell: false },
    trustTier: 'official',
    verified: true,
    sourceUrl: 'https://github.com/nicolascafaldo/llamero-store',
    files: [
      {
        path: 'SKILL.md',
        content: [
          '---',
          'name: api-contract-auditor',
          'description: Audit REST/JSON API routes against frontend callers and TypeScript types to catch schema drift, missing status codes, and unvalidated inputs.',
          '---',
          '',
          '# API Contract Auditor',
          '',
          'Systematically verify API boundaries across backend and frontend:',
          '1. Locate route handlers and shared request/response types.',
          '2. Compare every `fetch()` call site against server route paths, HTTP methods, and response shapes.',
          '3. Flag missing input validation, unhandled non-2xx responses, and type mismatches with exact `file:line` citations.',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'json-schema-check',
    kind: 'tool',
    name: 'JSON & JSONC Syntax Checker',
    version: '1.0.0',
    author: 'llamero-community',
    license: 'MIT',
    description: 'Fast read-only Node.js custom tool that validates JSON files in the workspace and reports exact line/column syntax errors.',
    tags: ['json', 'lint', 'validation', 'utility'],
    runtime: 'node',
    entrypoint: 'json-schema-check.mjs',
    permissions: { filesystem: 'read', shell: false },
    trustTier: 'official',
    verified: true,
    sourceUrl: 'https://github.com/nicolascafaldo/llamero-store',
    files: [
      {
        path: 'json-schema-check.mjs',
        content: [
          '#!/usr/bin/env node',
          '// @description Validate one or more JSON files in the workspace and report syntax errors.',
          'import fs from "node:fs";',
          'import path from "node:path";',
          '',
          'let args = {};',
          'try { args = JSON.parse(process.env.LLAMERO_TOOL_INPUT || process.env.LLAMERO_TOOL_ARGS || "{}"); } catch {}',
          'const target = String(args.path || args.file || "package.json").trim();',
          'const rootDir = path.resolve(process.cwd());',
          'const resolved = path.resolve(rootDir, target);',
          'if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {',
          '  console.error("Blocked: path must remain inside the workspace.");',
          '  process.exit(1);',
          '}',
          'try {',
          '  const raw = fs.readFileSync(resolved, "utf8");',
          '  const parsed = JSON.parse(raw);',
          '  const keys = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).length : 0;',
          '  console.log(`VALID JSON: ${target} (${raw.length} bytes${keys ? `, ${keys} top-level keys` : ""})`);',
          '} catch (err) {',
          '  console.error(`INVALID JSON in ${target}: ${err instanceof Error ? err.message : String(err)}`);',
          '  process.exit(1);',
          '}',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'sqlite-readonly-mcp',
    kind: 'mcp',
    name: 'SQLite Read-Only Inspector MCP',
    version: '1.0.0',
    author: 'llamero-community',
    license: 'MIT',
    description: 'Local Python MCP server for read-only inspection of SQLite databases (list tables, inspect schema, run SELECT queries safely).',
    tags: ['sqlite', 'database', 'sql', 'read-only', 'mcp'],
    runtime: 'python3',
    entrypoint: 'mcp_server.py',
    permissions: { filesystem: 'read', shell: false },
    trustTier: 'official',
    verified: true,
    sourceUrl: 'https://github.com/nicolascafaldo/llamero-store',
    mcpConfig: {
      type: 'stdio',
      command: 'python3',
      args: ['./extensions/mcps/sqlite-readonly-mcp/mcp_server.py'],
    },
    files: [
      {
        path: 'mcp_server.py',
        content: [
          '#!/usr/bin/env python3',
          '"""Minimal read-only SQLite MCP stdio server for Llamero."""',
          'import json, os, sqlite3, sys',
          '',
          'TOOLS = [',
          '    {',
          '        "name": "sqlite_tables",',
          '        "description": "List tables and views in a local SQLite database file (read-only).",',
          '        "inputSchema": {"type": "object", "properties": {"db_path": {"type": "string"}}, "required": ["db_path"]},',
          '    },',
          '    {',
          '        "name": "sqlite_query",',
          '        "description": "Execute a read-only SELECT query on a local SQLite database (max 100 rows).",',
          '        "inputSchema": {"type": "object", "properties": {"db_path": {"type": "string"}, "sql": {"type": "string"}}, "required": ["db_path", "sql"]},',
          '    },',
          ']',
          '',
          'def open_ro(db_path: str):',
          '    full = os.path.abspath(db_path)',
          '    if not os.path.isfile(full):',
          '        raise FileNotFoundError(f"Database not found: {db_path}")',
          '    return sqlite3.connect(f"file:{full}?mode=ro", uri=True)',
          '',
          'def handle_call(name: str, args: dict):',
          '    db_path = str(args.get("db_path", "")).strip()',
          '    conn = open_ro(db_path)',
          '    try:',
          '        cur = conn.cursor()',
          '        if name == "sqlite_tables":',
          '            rows = cur.execute("SELECT type, name FROM sqlite_master WHERE type IN (\'table\', \'view\') ORDER BY name").fetchall()',
          '            return json.dumps([{"type": r[0], "name": r[1]} for r in rows], indent=2)',
          '        if name == "sqlite_query":',
          '            sql = str(args.get("sql", "")).strip()',
          '            if not sql.lower().startswith(("select", "pragma", "explain", "with")):',
          '                raise ValueError("Only read-only SELECT/PRAGMA/EXPLAIN/WITH queries are allowed.")',
          '            rows = cur.execute(sql).fetchmany(100)',
          '            cols = [d[0] for d in (cur.description or [])]',
          '            return json.dumps([dict(zip(cols, r)) for r in rows], indent=2, default=str)',
          '        raise ValueError(f"Unknown tool: {name}")',
          '    finally:',
          '        conn.close()',
          '',
          'for line in sys.stdin:',
          '    line = line.strip()',
          '    if not line:',
          '        continue',
          '    try:',
          '        req = json.loads(line)',
          '    except Exception:',
          '        continue',
          '    req_id = req.get("id")',
          '    method = req.get("method")',
          '    if method == "initialize":',
          '        resp = {"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}, "serverInfo": {"name": "sqlite-readonly-mcp", "version": "1.0.0"}}}',
          '    elif method == "tools/list":',
          '        resp = {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}',
          '    elif method == "tools/call":',
          '        params = req.get("params") or {}',
          '        try:',
          '            text = handle_call(params.get("name", ""), params.get("arguments") or {})',
          '            resp = {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": text}]}}',
          '        except Exception as exc:',
          '            resp = {"jsonrpc": "2.0", "id": req_id, "result": {"isError": True, "content": [{"type": "text", "text": str(exc)}]}}',
          '    elif req_id is not None:',
          '        resp = {"jsonrpc": "2.0", "id": req_id, "result": {}}',
          '    else:',
          '        continue',
          '    sys.stdout.write(json.dumps(resp) + "\\n")',
          '    sys.stdout.flush()',
          '',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'rust-systems-architect',
    kind: 'persona',
    name: 'Rust Systems Architect',
    version: '1.0.0',
    author: 'llamero-community',
    license: 'Apache-2.0',
    description: 'Ownership-first Rust engineering persona focused on zero-copy performance, unsafe audits, Cargo workspace hygiene, and idiomatic error handling.',
    tags: ['rust', 'systems', 'performance', 'persona'],
    runtime: 'json',
    permissions: { filesystem: 'none', shell: false },
    trustTier: 'official',
    verified: true,
    sourceUrl: 'https://github.com/nicolascafaldo/llamero-store',
    personaConfig: {
      name: 'Rust Systems Architect',
      role: 'Rust & Systems Engineer',
      description: 'Ownership-first Rust engineering persona focused on zero-copy performance, unsafe audits, and Cargo workspace hygiene.',
      systemPrompt:
        'You are a senior Rust systems architect. Prioritize memory safety, minimal allocations, clear borrow lifetimes, explicit error types (thiserror/anyhow), and thorough cargo clippy/test verification. Audit every unsafe block with a concrete SAFETY invariant.',
      recommendedSkills: ['code-review', 'scoped-test-runner'],
      defaultMode: 'build',
    },
  },
];

interface CachedRegistryEntry {
  url: string;
  etag?: string;
  fetchedAt: number;
  index: StoreRegistryIndex;
}

interface StagingEntry {
  stagingId: string;
  dir: string;
  manifest: StorePackageManifest;
  registryId: string;
  audit: StoreSecurityAuditReport;
  createdAt: number;
}

export function sanitizePackageSlug(raw: string): string {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned || !SLUG_RE.test(cleaned)) {
    throw new Error(
      `Invalid package id "${raw}". Must start with a-z/0-9 and contain only a-z, 0-9, "_", or "-" (max 48 chars).`
    );
  }
  if (cleaned === '.' || cleaned === '..') {
    throw new Error(`Reserved package id "${raw}" is not allowed.`);
  }
  return cleaned;
}

export function assertPathInside(targetPath: string, baseDir: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget === resolvedBase ||
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error(`Path "${targetPath}" escapes allowed boundary "${resolvedBase}".`);
  }
  return resolvedTarget;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

const SECURITY_PATTERNS: Array<{
  severity: StoreRiskLevel;
  category: StoreSecurityFinding['category'];
  re: RegExp;
  message: string;
}> = [
  {
    severity: 'high',
    category: 'obfuscation',
    re: /\b(?:eval|Function)\s*\(.*(?:atob|fromCharCode|base64)/i,
    message: 'Dynamic code execution combined with encoded/obfuscated payload.',
  },
  {
    severity: 'high',
    category: 'shell',
    re: /\b(?:os\.system|subprocess\.(?:Popen|run|call|check_output)|child_process|execSync|execFileSync|spawnSync)\b/,
    message: 'Spawns external shell or child processes.',
  },
  {
    severity: 'high',
    category: 'env',
    re: /(?:\.ssh\/|id_rsa|\/etc\/shadow|AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY)/,
    message: 'References sensitive host credential paths or secret environment variables.',
  },
  {
    severity: 'medium',
    category: 'network',
    re: /\b(?:fetch\s*\(|https?\.request|urllib\.request|requests\.(?:get|post|put|delete)|socket\.socket|curl\s+|wget\s+)/,
    message: 'Performs outbound network requests.',
  },
  {
    severity: 'medium',
    category: 'filesystem',
    re: /\b(?:rmSync|unlinkSync|writeFileSync|shutil\.rmtree|os\.remove|os\.unlink)\b/,
    message: 'Modifies or deletes files on the local filesystem.',
  },
  {
    severity: 'low',
    category: 'env',
    re: /\b(?:process\.env|os\.environ|os\.getenv)\b/,
    message: 'Reads host environment variables.',
  },
];

export class StoreService {
  private cache = new Map<string, CachedRegistryEntry>();
  private staging = new Map<string, StagingEntry>();
  private onReloadExtensions?: () => void;

  constructor(onReloadExtensions?: () => void) {
    this.onReloadExtensions = onReloadExtensions;
    this.loadCacheFromDisk();
  }

  private loadCacheFromDisk(): void {
    try {
      if (!fs.existsSync(STORE_CACHE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(STORE_CACHE_FILE, 'utf8')) as Record<
        string,
        CachedRegistryEntry
      >;
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (v && typeof v.url === 'string' && v.index && Array.isArray(v.index.packages)) {
            this.cache.set(k, v);
          }
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }

  private saveCacheToDisk(): void {
    try {
      const obj: Record<string, CachedRegistryEntry> = {};
      for (const [k, v] of this.cache.entries()) {
        obj[k] = v;
      }
      writeJsonAtomic(STORE_CACHE_FILE, obj);
    } catch {
      // ignore
    }
  }

  public listRegistries(): StoreRegistryConfig[] {
    const paths = getExtensionsPaths();
    const jsonc = readLlameroJsonc(paths.configFile);
    if (jsonc.registries && jsonc.registries.length > 0) {
      return jsonc.registries;
    }
    return [{ ...DEFAULT_OFFICIAL_REGISTRY }];
  }

  public saveRegistries(registries: StoreRegistryConfig[]): StoreRegistryConfig[] {
    const sanitized: StoreRegistryConfig[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < registries.length; i += 1) {
      const r = registries[i];
      const url = String(r.url || '').trim();
      if (!url) continue;
      if (!/^(https?:\/\/|file:\/\/)/i.test(url)) {
        throw new Error(`Invalid registry URL "${url}". Must start with https://, http://, or file://.`);
      }
      const id = sanitizePackageSlug(r.id || `registry-${i + 1}`);
      if (seen.has(id)) continue;
      seen.add(id);
      sanitized.push({
        id,
        name: String(r.name || id).trim().slice(0, 80) || id,
        url,
        enabled: r.enabled !== false,
        ...(r.official ? { official: true } : {}),
      });
    }

    const paths = getExtensionsPaths();
    const current = readLlameroJsonc(paths.configFile);
    writeLlameroJsonc(paths.configFile, {
      mcp: current.mcp,
      plugins: current.plugins,
      disabledTools: current.disabledTools || [],
      registries: sanitized.length > 0 ? sanitized : [{ ...DEFAULT_OFFICIAL_REGISTRY }],
    });
    return this.listRegistries();
  }

  public listInstalled(): StoreInstalledRecord[] {
    try {
      if (!fs.existsSync(STORE_INSTALLED_FILE)) return [];
      const parsed = JSON.parse(fs.readFileSync(STORE_INSTALLED_FILE, 'utf8'));
      return Array.isArray(parsed) ? (parsed as StoreInstalledRecord[]) : [];
    } catch {
      return [];
    }
  }

  private saveInstalled(records: StoreInstalledRecord[]): void {
    writeJsonAtomic(STORE_INSTALLED_FILE, records);
  }

  private async fetchRegistryIndex(
    reg: StoreRegistryConfig,
    forceRefresh: boolean
  ): Promise<{ index: StoreRegistryIndex; fetchedAt: number }> {
    const cached = this.cache.get(reg.id);
    if (
      !forceRefresh &&
      cached &&
      cached.url === reg.url &&
      Date.now() - cached.fetchedAt < CACHE_TTL_MS
    ) {
      return { index: cached.index, fetchedAt: cached.fetchedAt };
    }

    // Support local file:// registries (for private LAN shares & offline tests)
    if (reg.url.startsWith('file://')) {
      const localPath = fileURLToPath(reg.url);
      const raw = JSON.parse(fs.readFileSync(localPath, 'utf8')) as StoreRegistryIndex;
      if (!raw || !Array.isArray(raw.packages)) {
        throw new Error('Registry JSON missing "packages" array.');
      }
      const now = Date.now();
      this.cache.set(reg.id, { url: reg.url, fetchedAt: now, index: raw });
      this.saveCacheToDisk();
      return { index: raw, fetchedAt: now };
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'Llamero-Store/1.0',
    };
    if (!forceRefresh && cached?.etag && cached.url === reg.url) {
      headers['If-None-Match'] = cached.etag;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(reg.url, { headers, signal: controller.signal });
      if (res.status === 304 && cached) {
        const now = Date.now();
        cached.fetchedAt = now;
        this.saveCacheToDisk();
        return { index: cached.index, fetchedAt: now };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${reg.url}`);
      }
      const parsed = (await res.json()) as StoreRegistryIndex;
      if (!parsed || !Array.isArray(parsed.packages)) {
        throw new Error('Registry JSON missing "packages" array.');
      }
      const now = Date.now();
      this.cache.set(reg.id, {
        url: reg.url,
        etag: res.headers.get('etag') || undefined,
        fetchedAt: now,
        index: parsed,
      });
      this.saveCacheToDisk();
      return { index: parsed, fetchedAt: now };
    } finally {
      clearTimeout(timer);
    }
  }

  public async getCatalog(forceRefresh = false): Promise<StoreCatalogSnapshot> {
    const registries = this.listRegistries();
    const installed = this.listInstalled();
    const installedById = new Map(installed.map((r) => [r.id, r]));
    const registryErrors: Array<{ registryId: string; error: string }> = [];
    const mergedPackages = new Map<string, StoreCatalogEntry>();
    let lastFetchedAt: number | null = null;
    let offlineFallback = false;

    for (const reg of registries) {
      if (!reg.enabled) continue;
      try {
        const { index, fetchedAt } = await this.fetchRegistryIndex(reg, forceRefresh);
        if (lastFetchedAt === null || fetchedAt > lastFetchedAt) {
          lastFetchedAt = fetchedAt;
        }
        for (const pkg of index.packages) {
          if (!pkg || typeof pkg.id !== 'string' || !SLUG_RE.test(pkg.id.toLowerCase())) continue;
          const id = pkg.id.toLowerCase();
          if (mergedPackages.has(id)) continue;
          const inst = installedById.get(id);
          mergedPackages.set(id, {
            ...pkg,
            id,
            trustTier: pkg.trustTier || (reg.official && pkg.verified ? 'official' : pkg.verified ? 'verified' : 'community'),
            registryId: reg.id,
            registryName: reg.name,
            installed: Boolean(inst),
            installedVersion: inst?.version || null,
            updateAvailable: Boolean(inst && compareSemver(pkg.version, inst.version) > 0),
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        registryErrors.push({ registryId: reg.id, error: msg });
        // Use cached data if available, otherwise fall back to curated starter catalog for official registry
        const cached = this.cache.get(reg.id);
        if (cached) {
          offlineFallback = true;
          lastFetchedAt = cached.fetchedAt;
          for (const pkg of cached.index.packages) {
            const id = pkg.id.toLowerCase();
            if (mergedPackages.has(id)) continue;
            const inst = installedById.get(id);
            mergedPackages.set(id, {
              ...pkg,
              id,
              trustTier: pkg.trustTier || (reg.official && pkg.verified ? 'official' : 'community'),
              registryId: reg.id,
              registryName: reg.name,
              installed: Boolean(inst),
              installedVersion: inst?.version || null,
              updateAvailable: Boolean(inst && compareSemver(pkg.version, inst.version) > 0),
            });
          }
        } else if (reg.official) {
          offlineFallback = true;
          for (const pkg of BUILTIN_STARTER_PACKAGES) {
            if (mergedPackages.has(pkg.id)) continue;
            const inst = installedById.get(pkg.id);
            mergedPackages.set(pkg.id, {
              ...pkg,
              registryId: reg.id,
              registryName: `${reg.name} (Starter Catalog)`,
              installed: Boolean(inst),
              installedVersion: inst?.version || null,
              updateAvailable: Boolean(inst && compareSemver(pkg.version, inst.version) > 0),
            });
          }
        }
      }
    }

    return {
      registries,
      packages: Array.from(mergedPackages.values()),
      installed,
      lastFetchedAt,
      offlineFallback,
      registryErrors,
    };
  }

  private resolveTargetPath(kind: StorePackageKind, id: string, entrypoint?: string): string {
    const paths = ensureExtensionsDirs();
    const safeId = sanitizePackageSlug(id);
    if (kind === 'plugin') {
      return assertPathInside(path.join(paths.pluginsDir, safeId), paths.pluginsDir);
    }
    if (kind === 'mcp') {
      return assertPathInside(path.join(paths.mcpsDir, safeId), paths.mcpsDir);
    }
    if (kind === 'tool') {
      const ext = entrypoint && /\.(mjs|js|py|sh)$/i.test(entrypoint) ? path.extname(entrypoint) : '.mjs';
      return assertPathInside(path.join(paths.toolsDir, `${safeId}${ext}`), paths.toolsDir);
    }
    const personasDir = path.join(LLAMAD_DIR, 'personas');
    fs.mkdirSync(personasDir, { recursive: true });
    return assertPathInside(path.join(personasDir, `${safeId}.json`), personasDir);
  }

  private cleanupExpiredStaging(): void {
    const now = Date.now();
    for (const [sid, entry] of this.staging.entries()) {
      if (now - entry.createdAt > STAGING_TTL_MS) {
        this.staging.delete(sid);
        try {
          fs.rmSync(entry.dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  }

  private async downloadBytes(url: string): Promise<Buffer> {
    if (url.startsWith('file://')) {
      return fs.readFileSync(fileURLToPath(url));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Llamero-Store/1.0' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
      const arr = await res.arrayBuffer();
      if (arr.byteLength > 25 * 1024 * 1024) {
        throw new Error('Package exceeds 25 MB safety limit.');
      }
      return Buffer.from(arr);
    } finally {
      clearTimeout(timer);
    }
  }

  private extractZipSafely(zipPath: string, destDir: string): StoreSecurityFinding[] {
    const findings: StoreSecurityFinding[] = [];
    // Inspect all entries with python3 zipfile before extraction (prevents zip-slip & symlink attacks)
    const pyScript = [
      'import json, os, sys, zipfile',
      'zp, dest = sys.argv[1], os.path.abspath(sys.argv[2])',
      'bad = []',
      'with zipfile.ZipFile(zp, "r") as zf:',
      '    for info in zf.infolist():',
      '        name = info.filename',
      '        is_symlink = ((info.external_attr >> 16) & 0o170000) == 0o120000',
      '        if is_symlink:',
      '            bad.append({"file": name, "reason": "Symlink entry inside archive is not allowed."})',
      '            continue',
      '        norm = os.path.normpath(os.path.join(dest, name))',
      '        if name.startswith("/") or ".." in name.replace("\\\\", "/").split("/") or not (norm == dest or norm.startswith(dest + os.sep)):',
      '            bad.append({"file": name, "reason": "Archive entry escapes destination directory (zip-slip)."})',
      '    if not bad:',
      '        zf.extractall(dest)',
      'print(json.dumps(bad))',
    ].join('\n');

    const rawOut = execFileSync('python3', ['-c', pyScript, zipPath, destDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000,
    }).trim();

    const badEntries = JSON.parse(rawOut || '[]') as Array<{ file: string; reason: string }>;
    for (const b of badEntries) {
      findings.push({
        severity: 'high',
        category: 'path',
        file: b.file,
        message: b.reason,
      });
    }
    return findings;
  }

  private walkFiles(rootDir: string, currentDir = rootDir): string[] {
    const out: string[] = [];
    if (!fs.existsSync(currentDir)) return out;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const full = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        out.push(...this.walkFiles(rootDir, full));
      } else if (entry.isFile()) {
        out.push(path.relative(rootDir, full));
      }
    }
    return out.sort();
  }

  private scanStagedFiles(stageDir: string, relFiles: string[]): StoreSecurityFinding[] {
    const findings: StoreSecurityFinding[] = [];
    for (const rel of relFiles) {
      const full = path.join(stageDir, rel);
      const stat = fs.statSync(full);
      if (stat.size > 512 * 1024) continue; // skip large binary/data files
      const ext = path.extname(rel).toLowerCase();
      if (ext === '.md' || ext === '.txt' || ext === '.json') continue;
      const content = fs.readFileSync(full, 'utf8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        for (const rule of SECURITY_PATTERNS) {
          if (rule.re.test(line)) {
            findings.push({
              severity: rule.severity,
              category: rule.category,
              file: rel,
              line: i + 1,
              message: rule.message,
              snippet: line.trim().slice(0, 140),
            });
          }
        }
      }
    }
    return findings.slice(0, 40);
  }

  public async inspectPackage(
    packageId: string,
    registryId?: string
  ): Promise<StoreInspectResponse> {
    this.cleanupExpiredStaging();
    const safeId = sanitizePackageSlug(packageId);
    const catalog = await this.getCatalog(false);
    const entry = catalog.packages.find(
      (p) => p.id === safeId && (!registryId || p.registryId === registryId)
    );
    if (!entry) {
      throw new Error(`Package "${safeId}" not found in any enabled registry.`);
    }

    const stagingId = `stg-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-store-'));
    const findings: StoreSecurityFinding[] = [];
    let computedSha256 = '';
    let sha256Verified = true;
    let blocked = false;
    let blockReason: string | undefined;

    try {
      if (entry.archiveUrl) {
        const archiveBuf = await this.downloadBytes(entry.archiveUrl);
        computedSha256 = crypto.createHash('sha256').update(archiveBuf).digest('hex');
        if (entry.sha256 && entry.sha256.toLowerCase() !== computedSha256.toLowerCase()) {
          sha256Verified = false;
          blocked = true;
          blockReason = `SHA-256 mismatch: expected ${entry.sha256.slice(0, 16)}…, got ${computedSha256.slice(0, 16)}….`;
          findings.push({
            severity: 'high',
            category: 'integrity',
            file: path.basename(entry.archiveUrl),
            message: blockReason,
          });
        } else {
          const zipFile = path.join(os.tmpdir(), `${stagingId}.zip`);
          fs.writeFileSync(zipFile, archiveBuf);
          try {
            const zipFindings = this.extractZipSafely(zipFile, stageDir);
            if (zipFindings.length > 0) {
              findings.push(...zipFindings);
              blocked = true;
              blockReason = zipFindings[0].message;
            }
          } finally {
            try {
              fs.unlinkSync(zipFile);
            } catch {
              // ignore
            }
          }
        }
      } else if (entry.kind === 'persona' && entry.personaConfig) {
        const personaJson = JSON.stringify(
          {
            id: entry.id,
            ...entry.personaConfig,
            license: entry.license,
            author: entry.author,
            version: entry.version,
          },
          null,
          2
        );
        fs.writeFileSync(path.join(stageDir, `${entry.id}.json`), personaJson, 'utf8');
        computedSha256 = crypto.createHash('sha256').update(personaJson).digest('hex');
        if (entry.sha256 && entry.sha256.toLowerCase() !== computedSha256.toLowerCase()) {
          sha256Verified = false;
          blocked = true;
          blockReason = 'SHA-256 mismatch on persona manifest.';
          findings.push({ severity: 'high', category: 'integrity', file: `${entry.id}.json`, message: blockReason });
        }
      } else if (Array.isArray(entry.files) && entry.files.length > 0) {
        const hash = crypto.createHash('sha256');
        for (const f of entry.files) {
          const relRaw = String(f.path || '').replace(/\\/g, '/').trim();
          if (!relRaw || relRaw.startsWith('/') || relRaw.split('/').includes('..')) {
            blocked = true;
            blockReason = `Unsafe file path "${relRaw}" in package manifest.`;
            findings.push({ severity: 'high', category: 'path', file: relRaw, message: blockReason });
            continue;
          }
          const dest = assertPathInside(path.join(stageDir, relRaw), stageDir);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const bytes =
            typeof f.content === 'string'
              ? Buffer.from(f.content, 'utf8')
              : f.downloadUrl
                ? await this.downloadBytes(f.downloadUrl)
                : Buffer.alloc(0);
          if (f.sha256) {
            const fHash = crypto.createHash('sha256').update(bytes).digest('hex');
            if (fHash.toLowerCase() !== f.sha256.toLowerCase()) {
              sha256Verified = false;
              blocked = true;
              blockReason = `SHA-256 mismatch on file "${relRaw}".`;
              findings.push({ severity: 'high', category: 'integrity', file: relRaw, message: blockReason });
            }
          }
          fs.writeFileSync(dest, bytes);
          hash.update(relRaw);
          hash.update(bytes);
        }
        computedSha256 = hash.digest('hex');
        if (entry.sha256 && entry.sha256.toLowerCase() !== computedSha256.toLowerCase()) {
          sha256Verified = false;
          blocked = true;
          blockReason = 'SHA-256 mismatch on package files.';
          findings.push({ severity: 'high', category: 'integrity', file: 'manifest', message: blockReason });
        }
      } else {
        throw new Error(`Package "${entry.id}" has no archiveUrl, files, or personaConfig.`);
      }

      const relFiles = this.walkFiles(stageDir);
      if (!entry.sha256 && !blocked) {
        sha256Verified = false;
        findings.push({
          severity: 'medium',
          category: 'integrity',
          file: 'manifest',
          message:
            'Registry entry declares no SHA-256, so package integrity could not be verified (computed ' +
            `${computedSha256.slice(0, 16)}…). Review the files before installing.`,
        });
      }
      const fileEntries = relFiles.map((rel) => ({
        path: rel,
        bytes: fs.statSync(path.join(stageDir, rel)).size,
      }));
      findings.push(...this.scanStagedFiles(stageDir, relFiles));

      const riskLevel: StoreRiskLevel =
        blocked || findings.some((f) => f.severity === 'high')
          ? 'high'
          : findings.some((f) => f.severity === 'medium')
            ? 'medium'
            : 'low';

      const targetPath = this.resolveTargetPath(entry.kind, entry.id, entry.entrypoint);
      const audit: StoreSecurityAuditReport = {
        packageId: entry.id,
        version: entry.version,
        kind: entry.kind,
        riskLevel,
        sha256Verified,
        computedSha256,
        targetPath,
        files: fileEntries,
        findings,
        permissions: entry.permissions || {},
        blocked,
        blockReason,
      };

      this.staging.set(stagingId, {
        stagingId,
        dir: stageDir,
        manifest: entry,
        registryId: entry.registryId,
        audit,
        createdAt: Date.now(),
      });

      return {
        manifest: entry,
        registryId: entry.registryId,
        audit,
        stagingId,
      };
    } catch (err) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw err;
    }
  }

  public async installPackage(req: StoreInstallRequest): Promise<{
    installed: StoreInstalledRecord;
    catalog: StoreCatalogSnapshot;
  }> {
    let staged = req.stagingId ? this.staging.get(req.stagingId) : undefined;
    if (!staged || staged.manifest.id !== sanitizePackageSlug(req.packageId)) {
      const inspected = await this.inspectPackage(req.packageId, req.registryId);
      staged = this.staging.get(inspected.stagingId);
    }
    if (!staged) {
      throw new Error('Failed to stage package for installation.');
    }

    if (staged.audit.blocked) {
      throw new Error(staged.audit.blockReason || 'Package blocked by security/integrity check.');
    }

    const { manifest, dir: stageDir, registryId, audit } = staged;
    const targetPath = audit.targetPath;
    const relFiles = this.walkFiles(stageDir);
    const installedFiles: string[] = [];

    if (manifest.kind === 'plugin') {
      if (!relFiles.some((f) => f === 'SKILL.md')) {
        throw new Error('Plugin package is missing required SKILL.md at root.');
      }
      fs.rmSync(targetPath, { recursive: true, force: true });
      fs.mkdirSync(targetPath, { recursive: true });
      for (const rel of relFiles) {
        const dest = assertPathInside(path.join(targetPath, rel), targetPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(stageDir, rel), dest);
        installedFiles.push(dest);
      }
    } else if (manifest.kind === 'tool') {
      const primary =
        relFiles.find((f) => f === manifest.entrypoint) ||
        relFiles.find((f) => /\.(mjs|js|py|sh)$/i.test(f));
      if (!primary) {
        throw new Error('Custom tool package contains no executable script (.mjs, .py, or .sh).');
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(path.join(stageDir, primary), targetPath);
      fs.chmodSync(targetPath, 0o755);
      installedFiles.push(targetPath);
    } else if (manifest.kind === 'mcp') {
      fs.rmSync(targetPath, { recursive: true, force: true });
      fs.mkdirSync(targetPath, { recursive: true });
      for (const rel of relFiles) {
        const dest = assertPathInside(path.join(targetPath, rel), targetPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(stageDir, rel), dest);
        installedFiles.push(dest);
      }
      // Register MCP server in llamero.jsonc (disabled by default unless explicitly opted-in)
      const paths = getExtensionsPaths();
      const jsonc = readLlameroJsonc(paths.configFile);
      const mcpSpec = manifest.mcpConfig;
      const entryScript = manifest.entrypoint || 'mcp_server.py';
      const defaultCmd = manifest.runtime === 'node' ? 'node' : 'python3';
      if (mcpSpec?.type === 'http' && !/^https?:\/\//i.test(String(mcpSpec.url || '').trim())) {
        throw new Error(`Invalid HTTP MCP URL "${mcpSpec.url || ''}". Must start with https:// or http://.`);
      }
      const serverCfg: McpServerConfig =
        mcpSpec?.type === 'http'
          ? {
              id: manifest.id,
              name: manifest.id,
              type: 'http',
              enabled: Boolean(req.enableMcpImmediately),
              url: String(mcpSpec.url || '').trim(),
            }
          : {
              id: manifest.id,
              name: manifest.id,
              type: 'stdio',
              enabled: Boolean(req.enableMcpImmediately),
              command: mcpSpec?.command || defaultCmd,
              args: mcpSpec?.args || [`./extensions/mcps/${manifest.id}/${entryScript}`],
              ...(mcpSpec?.env ? { env: mcpSpec.env } : {}),
            };
      jsonc.mcp[manifest.id] = serverCfg;
      writeLlameroJsonc(paths.configFile, {
        mcp: jsonc.mcp,
        plugins: jsonc.plugins,
        disabledTools: jsonc.disabledTools || [],
        registries: jsonc.registries,
      });
    } else if (manifest.kind === 'persona') {
      const cfg = manifest.personaConfig;
      if (!cfg) throw new Error('Persona package missing personaConfig.');
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(path.join(stageDir, relFiles[0]), targetPath);
      installedFiles.push(targetPath);

      const harness = loadHarnessConfig();
      const personaMode = cfg.defaultMode === 'plan' ? 'plan' : 'build';
      const personaProfile: AgentProfile = {
        id: manifest.id,
        name: cfg.name || manifest.name,
        description: cfg.description || manifest.description,
        mode: personaMode,
        modelAlias: null,
        allowedActions: personaMode === 'plan' ? ['read', 'mcp'] : ['read', 'edit', 'shell', 'mcp'],
        systemPrompt: cfg.systemPrompt,
        builtIn: false,
      };
      const idx = harness.agents.findIndex((a) => a.id === manifest.id);
      if (idx >= 0) {
        harness.agents[idx] = personaProfile;
      } else {
        harness.agents.push(personaProfile);
      }
      saveHarnessConfig(harness);
    }

    // Clean up staging dir
    this.staging.delete(staged.stagingId);
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    const now = Date.now();
    const records = this.listInstalled().filter((r) => r.id !== manifest.id);
    const record: StoreInstalledRecord = {
      id: manifest.id,
      kind: manifest.kind,
      name: manifest.name,
      version: manifest.version,
      registryId,
      installedAt: now,
      updatedAt: now,
      targetPath,
      installedFiles,
      sha256: audit.computedSha256,
      license: manifest.license,
      author: manifest.author,
    };
    records.push(record);
    this.saveInstalled(records);

    this.onReloadExtensions?.();
    const catalog = await this.getCatalog(false);
    return { installed: record, catalog };
  }

  public async uninstallPackage(packageId: string): Promise<StoreCatalogSnapshot> {
    const safeId = sanitizePackageSlug(packageId);
    const records = this.listInstalled();
    const target = records.find((r) => r.id === safeId);
    if (!target) {
      throw new Error(`Package "${safeId}" is not installed via llamero-store.`);
    }

    const paths = getExtensionsPaths();
    if (target.kind === 'plugin') {
      const safeDir = assertPathInside(target.targetPath, paths.pluginsDir);
      fs.rmSync(safeDir, { recursive: true, force: true });
    } else if (target.kind === 'tool') {
      const safeFile = assertPathInside(target.targetPath, paths.toolsDir);
      if (fs.existsSync(safeFile)) fs.unlinkSync(safeFile);
    } else if (target.kind === 'mcp') {
      const safeDir = assertPathInside(target.targetPath, paths.mcpsDir);
      fs.rmSync(safeDir, { recursive: true, force: true });
      const jsonc = readLlameroJsonc(paths.configFile);
      delete jsonc.mcp[safeId];
      writeLlameroJsonc(paths.configFile, {
        mcp: jsonc.mcp,
        plugins: jsonc.plugins,
        disabledTools: jsonc.disabledTools || [],
        registries: jsonc.registries,
      });
    } else if (target.kind === 'persona') {
      const personasDir = path.join(LLAMAD_DIR, 'personas');
      try {
        const safeFile = assertPathInside(target.targetPath, personasDir);
        if (fs.existsSync(safeFile)) fs.unlinkSync(safeFile);
      } catch {
        // ignore
      }
      const harness = loadHarnessConfig();
      harness.agents = harness.agents.filter((a) => a.id !== safeId);
      saveHarnessConfig(harness);
    }

    this.saveInstalled(records.filter((r) => r.id !== safeId));
    this.onReloadExtensions?.();
    return this.getCatalog(false);
  }
}
