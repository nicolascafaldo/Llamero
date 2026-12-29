import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  extractFallbackTextToolCalls,
  tryParseToolArgsJson,
} from '../../server/agentOrchestrator.ts';
import { computeAutoTuneRecommendation } from '../../server/autoTunerService.ts';
import {
  captureWorkspaceCheckpoint,
  restoreWorkspaceCheckpoint,
} from '../../server/checkpointService.ts';
import {
  findSymbolInWorkspace,
  generateRepoMap,
  runWorkspaceDiagnostics,
} from '../../server/codeIntelligenceService.ts';
import { validateLlamaBinaryName } from '../../server/configStore.ts';
import { parseJsonc } from '../../server/extensionsStore.ts';
import { inspectGgufBuffers } from '../../server/ggufSecurityScanner.ts';
import { evaluatePermission } from '../../server/harnessStore.ts';
import { resolveHookShell } from '../../server/hooksService.ts';
import { resolveSafeCacheBinPath } from '../../server/kvCacheService.ts';
import { scanLocalGgufFiles } from '../../server/localScanner.ts';
import { isLoopbackIp } from '../../server/networkManager.ts';
import { convertOpenAiMessagesToAnthropic } from '../../server/providerRouter.ts';
import { findSiblingMmprojPath } from '../../server/visionService.ts';
import {
  findWorkspaceFiles,
  getWorkspaceGitInfo,
  patchWorkspaceFile,
  searchWorkspaceText,
} from '../../server/workspaceService.ts';
import {
  filterProxyManagedFlags,
  formatCliToken,
  tokenizeCliArgs,
} from '../../shared/cliArgs.ts';
import { resolveContextBudget } from '../../shared/contextBudget.ts';
import { detectModelCapabilities } from '../../shared/modelCapabilities.ts';
import type {
  DaemonConfig,
  HostEnvironmentInfo,
  HostTelemetrySnapshot,
  ModelEntry,
} from '../../shared/types.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('extractFallbackTextToolCalls handles multiline JSON, code with ,}/,], Gemma nested braces, and [TOOL_CALLS] nested brackets', () => {
  // 1. Multiline unescaped newlines + code containing `,}` and `,]` inside <tool_call>
  const rawXmlJson = `<tool_call>
{"name": "write_file", "arguments": {"path": "src/demo.ts", "content": "const x = {a: 1,};
const y = [1, 2,];"}}
</tool_call>`;
  const r1 = extractFallbackTextToolCalls(rawXmlJson);
  assert.equal(r1.calls.length, 1);
  assert.equal(r1.calls[0].name, 'write_file');
  const a1 = JSON.parse(r1.calls[0].argsText) as { path: string; content: string };
  assert.equal(a1.path, 'src/demo.ts');
  assert.equal(a1.content, 'const x = {a: 1,};\nconst y = [1, 2,];');

  // 2. Gemma <|call:write_file{...}|> containing nested `{}` braces inside code
  const gemmaCall =
    'Updating file now.\n<|call:write_file{path:<|"|>src/app.ts<|"|>, content:<|"|>export function greet() { return { ok: true, nested: { a: 1 } }; }<|"|>}|>';
  const r2 = extractFallbackTextToolCalls(gemmaCall);
  assert.equal(r2.calls.length, 1);
  assert.equal(r2.calls[0].name, 'write_file');
  const a2 = JSON.parse(r2.calls[0].argsText) as { path: string; content: string };
  assert.equal(a2.path, 'src/app.ts');
  assert.equal(
    a2.content,
    'export function greet() { return { ok: true, nested: { a: 1 } }; }'
  );
  assert.equal(r2.cleanedContent.trim(), 'Updating file now.');

  // 3. Mistral [TOOL_CALLS] [...] containing nested `[]` brackets both inside and outside string literals
  const mistralCall =
    '[TOOL_CALLS] [{"name":"write_file","arguments":{"path":"arr.ts","tags":["a",["b","c"]],"content":"const xs = [1, [2, 3]];"}}]';
  const r3 = extractFallbackTextToolCalls(mistralCall);
  assert.equal(r3.calls.length, 1);
  assert.equal(r3.calls[0].name, 'write_file');
  const a3 = JSON.parse(r3.calls[0].argsText) as { path: string; content: string; tags: unknown[] };
  assert.equal(a3.path, 'arr.ts');
  assert.equal(a3.content, 'const xs = [1, [2, 3]];');
  assert.deepEqual(a3.tags, ['a', ['b', 'c']]);
  assert.equal(r3.cleanedContent.trim(), '');

  // 4. Fenced ```json with unknown tool name must NOT be executed as a tool call
  const unknownFenced =
    'Example schema:\n```json\n{"name": "not_a_real_tool", "arguments": {"path": "x.ts"}}\n```';
  const r4 = extractFallbackTextToolCalls(unknownFenced, new Set(['write_file', 'read_file']));
  assert.equal(r4.calls.length, 0);
});

test('tryParseToolArgsJson preserves ,} and ,] inside string literals while repairing real trailing commas and literal newlines', () => {
  const broken = '{"path":"a.ts","content":"const obj = {k: 1,};\nconst arr = [1,];",}';
  const parsed = tryParseToolArgsJson(broken);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.path, 'a.ts');
    assert.equal(parsed.value.content, 'const obj = {k: 1,};\nconst arr = [1,];');
  }
});

test('evaluatePermission blocks multiline newline command injection under terminalPolicy auto', () => {
  const safeSingle = evaluatePermission({
    action: 'shell',
    resource: 'git status',
    rules: [],
    terminalPolicy: 'auto',
    sessionAllowedKeys: new Set(),
  });
  assert.equal(safeSingle.effect, 'allow');

  const multilineInjected = evaluatePermission({
    action: 'shell',
    resource: 'git status\nrm -rf /tmp/should-not-auto-run',
    rules: [],
    terminalPolicy: 'auto',
    sessionAllowedKeys: new Set(),
  });
  assert.equal(multilineInjected.effect, 'ask');

  const crInjected = evaluatePermission({
    action: 'shell',
    resource: 'ls -la\rwhoami',
    rules: [],
    terminalPolicy: 'auto',
    sessionAllowedKeys: new Set(),
  });
  assert.equal(crInjected.effect, 'ask');
});

test('searchWorkspaceText finds matches when subPath is a single file and patchWorkspaceFile preserves CRLF on exact single-line match', () => {
  const dir = makeTempDir('llamero-ws-test-');
  try {
    const filePath = path.join(dir, 'sample.ts');
    fs.writeFileSync(filePath, 'const a = 1;\r\nconst targetNeedle = 42;\r\n', 'utf8');

    const foundSingle = findWorkspaceFiles(dir, { subPath: 'sample.ts' });
    assert.deepEqual(foundSingle.matches, ['sample.ts']);

    const hits = searchWorkspaceText(dir, 'targetNeedle', { subPath: 'sample.ts' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].file, 'sample.ts');
    assert.equal(hits[0].line, 2);

    patchWorkspaceFile(dir, 'sample.ts', 'const a = 1;', 'const a = 1;\nconst b = 2;');
    const updated = fs.readFileSync(filePath, 'utf8');
    assert.equal(updated, 'const a = 1;\r\nconst b = 2;\r\nconst targetNeedle = 42;\r\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getWorkspaceGitInfo handles unborn HEAD repositories and renamed files cleanly', () => {
  const dir = makeTempDir('llamero-git-test-');
  try {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    fs.writeFileSync(path.join(dir, 'first.txt'), 'hello\n', 'utf8');
    execFileSync('git', ['add', 'first.txt'], { cwd: dir, stdio: 'ignore' });

    const unborn = getWorkspaceGitInfo(dir);
    assert.equal(unborn.isGitRepo, true);
    assert.equal(unborn.branch, 'main');
    assert.equal(unborn.changes.length, 1);
    assert.equal(unborn.changes[0].path, 'first.txt');

    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['mv', 'first.txt', 'renamed.txt'], { cwd: dir, stdio: 'ignore' });

    const renamed = getWorkspaceGitInfo(dir);
    assert.equal(renamed.isGitRepo, true);
    assert.equal(renamed.changes.length, 1);
    assert.equal(renamed.changes[0].path, 'renamed.txt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codeIntelligenceService blocks sibling-prefix path escapes and supports single-file findSymbolInWorkspace', () => {
  const parent = makeTempDir('llamero-ci-parent-');
  const root = path.join(parent, 'proj');
  const sibling = path.join(parent, 'proj-secret');
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(root, 'alpha.ts'), 'export function uniqueSymbolAlpha() { return 1; }\n', 'utf8');
    fs.writeFileSync(path.join(sibling, 'leak.ts'), 'export const secret = 1;\n', 'utf8');

    assert.throws(() => generateRepoMap(root, { subPath: '../proj-secret' }), /escapes workspace root/i);
    assert.throws(
      () => findSymbolInWorkspace(root, 'secret', { subPath: '../proj-secret' }),
      /escapes workspace root/i
    );
    assert.throws(
      () => runWorkspaceDiagnostics(root, { subPath: '../proj-secret/leak.ts' }),
      /escapes workspace root/i
    );

    const symResult = findSymbolInWorkspace(root, 'uniqueSymbolAlpha', { subPath: 'alpha.ts' });
    assert.match(symResult, /alpha\.ts:1 \[function\]/);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('parseJsonc preserves ,} and ,] inside string literals while stripping comments and real trailing commas', () => {
  const raw = `{
    // line comment
    "pattern": "keep ,} and ,] intact",
    "url": "http://127.0.0.1:8787/mcp", /* block comment */
    "arr": [1, 2,],
  }`;
  const parsed = parseJsonc(raw) as { pattern: string; url: string; arr: number[] };
  assert.equal(parsed.pattern, 'keep ,} and ,] intact');
  assert.equal(parsed.url, 'http://127.0.0.1:8787/mcp');
  assert.deepEqual(parsed.arr, [1, 2]);
});

test('mmproj auto-pairing does not attach a generic mmproj to unrelated sharded or multi-model files in the same folder', () => {
  const dir = makeTempDir('llamero-mmproj-test-');
  try {
    const modelA = path.join(dir, 'ModelAlpha-Q4_K_M-00001-of-00002.gguf');
    const modelA2 = path.join(dir, 'ModelAlpha-Q4_K_M-00002-of-00002.gguf');
    const modelB = path.join(dir, 'ModelBeta-Q4_K_M-00001-of-00002.gguf');
    const modelB2 = path.join(dir, 'ModelBeta-Q4_K_M-00002-of-00002.gguf');
    const genericMmproj = path.join(dir, 'mmproj-F16.gguf');
    for (const p of [modelA, modelA2, modelB, modelB2, genericMmproj]) {
      fs.writeFileSync(p, 'GGUF', 'utf8');
    }

    assert.equal(findSiblingMmprojPath(modelA), null);
    assert.equal(findSiblingMmprojPath(modelB), null);

    const scanConfig: DaemonConfig = {
      version: 1,
      listenHost: '127.0.0.1',
      upstreamPort: 8081,
      llamaServerBin: 'llama-server',
      modelsDir: dir,
      defaultKeepAliveSec: 300,
      healthCheckTimeoutMs: 120000,
      healthPollIntervalMs: 250,
      gracefulStopTimeoutMs: 5000,
      executionMode: 'auto',
      ggufSecurityScan: false,
      models: {},
    };
    const scan = scanLocalGgufFiles(scanConfig);
    const scannedA = scan.files.find((f) => f.filename === 'ModelAlpha-Q4_K_M-00001-of-00002.gguf');
    const scannedB = scan.files.find((f) => f.filename === 'ModelBeta-Q4_K_M-00001-of-00002.gguf');
    assert.ok(scannedA, 'Expected ModelAlpha shard 1 to be scanned');
    assert.ok(scannedB, 'Expected ModelBeta shard 1 to be scanned');
    assert.equal(scannedA.detectedMmprojPath, undefined);
    assert.equal(scannedB.detectedMmprojPath, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateLlamaBinaryName expands leading tilde paths and rejects non-llama-server binaries', () => {
  const expanded = validateLlamaBinaryName('~/llama.cpp/build/bin/llama-server');
  assert.equal(expanded, path.join(os.homedir(), 'llama.cpp/build/bin/llama-server'));
  assert.throws(() => validateLlamaBinaryName('/bin/sh'), /llama-server/i);
  assert.throws(() => validateLlamaBinaryName('rm'), /llama-server/i);
});

test('convertOpenAiMessagesToAnthropic normalizes image/jpg and skips unsupported image/bmp', () => {
  const converted = convertOpenAiMessagesToAnthropic([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Inspect these' },
        { type: 'image_url', image_url: { url: 'data:image/jpg;base64,AAAA' } },
        { type: 'image_url', image_url: { url: 'data:image/bmp;base64,BBBB' } },
      ],
    },
  ]);
  assert.equal(converted.messages.length, 1);
  const content = converted.messages[0].content;
  assert.ok(Array.isArray(content));
  assert.equal(content.length, 2);
  assert.equal(content[1].type, 'image');
  if (content[1].type === 'image') {
    assert.equal(content[1].source.media_type, 'image/jpeg');
  }
});

test('isLoopbackIp fails closed on missing IP and allows loopback addresses', () => {
  assert.equal(isLoopbackIp(undefined), false);
  assert.equal(isLoopbackIp(''), false);
  assert.equal(isLoopbackIp('192.168.1.50'), false);
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
});

// =========================================================================
// Second-pass audit regressions
// =========================================================================

test('formatCliToken escapes $ and backticks safely and filterProxyManagedFlags preserves flags after bare --port', () => {
  const dollarWithSingleQuote = "it's $HOME `id`";
  const formatted = formatCliToken(dollarWithSingleQuote);
  assert.match(formatted, /\\\$HOME/);
  assert.match(formatted, /\\`id\\`/);
  assert.deepEqual(tokenizeCliArgs(formatted), [dollarWithSingleQuote]);

  const dollarOnly = 'value-$VAR';
  const formattedSingle = formatCliToken(dollarOnly);
  assert.equal(formattedSingle, "'value-$VAR'");
  assert.deepEqual(tokenizeCliArgs(formattedSingle), [dollarOnly]);

  assert.deepEqual(
    filterProxyManagedFlags(['--port', '--ctx-size', '8192', '--host', '0.0.0.0', '--flash-attn']),
    ['--ctx-size', '8192', '--flash-attn']
  );
  assert.deepEqual(
    filterProxyManagedFlags(['--port=8080', '--host=127.0.0.1', '--threads', '8']),
    ['--threads', '8']
  );
});

test('resolveContextBudget clamps autoCompactThresholdTokens strictly below small context windows', () => {
  const smallLocal = resolveContextBudget({
    autoCompactEnabled: true,
    isRemote: false,
    model: {
      alias: 'tiny',
      source: 'local',
      ggufPath: 'tiny.gguf',
      description: '',
      capabilities: ['chat'],
      keepAliveSec: 300,
      llamaArgs: {
        ctxSize: 512,
        gpuLayers: 0,
        threads: 4,
        batchSize: 512,
        flashAttn: 'auto',
        parallel: 2,
      },
    },
  });
  assert.equal(smallLocal.maxContextTokens, 256);
  assert.ok(smallLocal.autoCompactThresholdTokens < smallLocal.maxContextTokens);
  assert.ok(smallLocal.autoCompactRatio < 1);

  const smallRemote = resolveContextBudget({
    autoCompactEnabled: true,
    isRemote: true,
    remoteCtxSize: 1024,
  });
  assert.equal(smallRemote.maxContextTokens, 1024);
  assert.ok(smallRemote.autoCompactThresholdTokens < 1024);
  assert.ok(smallRemote.autoCompactRatio <= 0.8);
});

test('detectModelCapabilities ignores parent directory names in ggufPath to avoid false classification', () => {
  const inFluxDir = detectModelCapabilities({
    alias: 'qwen3-8b',
    ggufPath: '/home/user/flux/e5/base/Qwen3-8B-Q4_K_M.gguf',
  });
  assert.equal(inFluxDir.isEmbedding, false);
  assert.equal(inFluxDir.isTextToImage, false);
  assert.equal(inFluxDir.capabilities.includes('chat'), true);
  assert.equal(inFluxDir.supportsTools, true);

  const realFlux = detectModelCapabilities({
    alias: 'flux-dev',
    ggufPath: '/models/flux.1-dev-Q4_K_S.gguf',
  });
  assert.equal(realFlux.isTextToImage, true);
  assert.deepEqual(realFlux.capabilities, ['image']);

  const vlWithNoMmproj = detectModelCapabilities({
    alias: 'qwen2.5-vl-7b',
    ggufPath: '/models/Qwen2.5-VL-7B-Q4_K_M.gguf',
    hasSiblingMmproj: true,
    extraArgs: ['--no-mmproj'],
  });
  assert.equal(vlWithNoMmproj.isVision, false);
  assert.equal(vlWithNoMmproj.capabilities.includes('vision'), false);
});

test('checkpointService protects .llamad runtime files and unlinks post-checkpoint symlinks on restore', () => {
  const dir = makeTempDir('llamero-chk-test-');
  const outsideFile = path.join(os.tmpdir(), `llamero-outside-${Date.now()}.txt`);
  try {
    fs.writeFileSync(outsideFile, 'do-not-delete', 'utf8');
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    fs.writeFileSync(path.join(dir, 'app.ts'), 'export const v = 1;\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.llamad', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.llamad', 'sessions', 's1.json'), '{"turn":1}', 'utf8');
    execFileSync('git', ['add', 'app.ts'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

    const chk = captureWorkspaceCheckpoint(dir, 'msg-1', 'Before edit');
    assert.ok(chk.treeSha, 'checkpoint treeSha should be captured');

    // Mutate workspace, update .llamad session state, and add a new file + symlink after checkpoint
    fs.writeFileSync(path.join(dir, 'app.ts'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'extra.ts'), 'extra\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.llamad', 'sessions', 's1.json'), '{"turn":2}', 'utf8');
    fs.writeFileSync(path.join(dir, '.llamad', 'sessions', 's2.json'), '{"turn":3}', 'utf8');
    fs.symlinkSync(outsideFile, path.join(dir, 'post-link.txt'));

    const res = restoreWorkspaceCheckpoint(dir, chk.treeSha!);
    assert.equal(res.restored, true);
    assert.equal(fs.readFileSync(path.join(dir, 'app.ts'), 'utf8'), 'export const v = 1;\n');
    assert.equal(fs.existsSync(path.join(dir, 'extra.ts')), false);
    assert.equal(fs.existsSync(path.join(dir, 'post-link.txt')), false);
    // Target of symlink and .llamad files must remain untouched
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'do-not-delete');
    assert.equal(fs.readFileSync(path.join(dir, '.llamad', 'sessions', 's1.json'), 'utf8'), '{"turn":2}');
    assert.equal(fs.readFileSync(path.join(dir, '.llamad', 'sessions', 's2.json'), 'utf8'), '{"turn":3}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test('resolveHookShell selects cmd.exe on win32, /bin/bash when present, and /bin/sh fallback otherwise', () => {
  const win = resolveHookShell('echo hi', 'win32', false);
  assert.ok(win.shell.toLowerCase().includes('cmd'));
  assert.deepEqual(win.args.slice(0, 3), ['/d', '/s', '/c']);

  const linuxBash = resolveHookShell('echo hi', 'linux', true);
  assert.equal(linuxBash.shell, '/bin/bash');
  assert.deepEqual(linuxBash.args, ['-lc', 'echo hi']);

  const linuxSh = resolveHookShell('echo hi', 'linux', false);
  assert.equal(linuxSh.shell, '/bin/sh');
  assert.deepEqual(linuxSh.args, ['-c', 'echo hi']);
});

test('resolveSafeCacheBinPath rejects directory traversal and null bytes and accepts flat cache filenames', () => {
  const dir = '/tmp/llamero-kv-test';
  assert.equal(resolveSafeCacheBinPath(dir, '../secret.bin'), null);
  assert.equal(resolveSafeCacheBinPath(dir, 'sub/file.bin'), null);
  assert.equal(resolveSafeCacheBinPath(dir, 'sub\\file.bin'), null);
  assert.equal(resolveSafeCacheBinPath(dir, 'sess\0.bin'), null);
  assert.equal(resolveSafeCacheBinPath(dir, '..'), null);
  assert.equal(resolveSafeCacheBinPath(dir, ''), null);
  assert.equal(resolveSafeCacheBinPath(dir, 'sess_1.slot.bin'), path.resolve(dir, 'sess_1.slot.bin'));
});

test('computeAutoTuneRecommendation excludes embedding, image, and mmproj models from draft candidates and handles 1-layer MoE', () => {
  const hostInfo: HostEnvironmentInfo = {
    llamaServerFound: true,
    llamaServerPath: '/usr/local/bin/llama-server',
    hfCliFound: false,
    hfCliPath: null,
    numactlFound: false,
    tasksetFound: false,
    totalMemGb: 64,
    freeMemGb: 48,
    cpuCount: 16,
    platform: 'linux',
    arch: 'x64',
    hfTokenConfigured: false,
  };
  const telemetry: HostTelemetrySnapshot = {
    timestamp: Date.now(),
    ramTotalGb: 64,
    ramUsedGb: 16,
    ramFreeGb: 48,
    ramUsedPct: 25,
    cpuPct: 10,
    loadAvg1m: 0.5,
    cpuCount: 16,
    gpus: [
      {
        index: 0,
        name: 'Test GPU',
        vendor: 'nvidia',
        vramTotalMb: 24576,
        vramUsedMb: 1024,
        vramFreeMb: 23552,
        vramUsedPct: 4,
        utilPct: 0,
        tempC: 40,
      },
    ],
    childRssMb: null,
    lastTokensPerSec: null,
    lastPromptTokPerSec: null,
    history: [],
    swapHistory: [],
  };

  const makeModel = (
    alias: string,
    ggufPath: string,
    sizeGb: number,
    capabilities: ModelEntry['capabilities']
  ): ModelEntry => ({
    alias,
    source: 'local',
    ggufPath,
    sizeBytes: Math.round(sizeGb * 1024 * 1024 * 1024),
    description: '',
    capabilities,
    keepAliveSec: 300,
    llamaArgs: {
      ctxSize: 8192,
      gpuLayers: 999,
      threads: 8,
      batchSize: 2048,
      flashAttn: 'on',
      parallel: 1,
    },
  });

  const target = makeModel('qwen3-32b', 'Qwen3-32B-Q4_K_M.gguf', 18, ['chat', 'tools']);
  const config: DaemonConfig = {
    version: 1,
    listenHost: '127.0.0.1',
    upstreamPort: 8081,
    llamaServerBin: 'llama-server',
    modelsDir: '/nonexistent-test-models-dir',
    defaultKeepAliveSec: 300,
    healthCheckTimeoutMs: 120000,
    healthPollIntervalMs: 250,
    gracefulStopTimeoutMs: 5000,
    executionMode: 'auto',
    ggufSecurityScan: false,
    models: {
      'qwen3-32b': target,
      'qwen3-embed': makeModel('qwen3-embed', 'Qwen3-Embedding-0.6B-Q8_0.gguf', 0.6, ['embeddings']),
      'qwen3-mmproj': makeModel('qwen3-mmproj', 'Qwen3-mmproj-F16.gguf', 0.8, ['chat']),
      'qwen3-image': makeModel('qwen3-image', 'Qwen3-Image-Q4.gguf', 1.2, ['image']),
      'qwen3-0.6b': makeModel('qwen3-0.6b', 'Qwen3-0.6B-Q8_0.gguf', 0.6, ['chat', 'tools']),
    },
  };

  const rec = computeAutoTuneRecommendation(target, config, telemetry, hostInfo);
  const aliases = rec.draftCandidates.map((d) => d.alias);
  assert.deepEqual(aliases, ['qwen3-0.6b']);

  // Single MoE layer barely missing full-GPU must use --cpu-moe, never --n-cpu-moe claiming 0/1 layers on GPU
  const singleMoeTarget = makeModel('moe-1layer', 'MoE-SingleLayer-Q4.gguf', 21.8, ['chat']);
  const singleMoeRec = computeAutoTuneRecommendation(
    singleMoeTarget,
    config,
    telemetry,
    hostInfo,
    {
      ggufMetadataOverride: {
        architecture: 'qwen3moe',
        modelName: 'MoE-SingleLayer',
        contextLength: 32768,
        blockCount: 4,
        embeddingLength: 4096,
        headCount: 32,
        headCountKv: 4,
        kvLayerCount: 4,
        keyLength: 64,
        valueLength: 64,
        expertCount: 8,
        expertUsedCount: 2,
        leadingDenseBlockCount: 3,
        splitCount: null,
        splitNo: null,
        fileType: null,
        expertWeightFraction: 0.2,
        nonLayerWeightFraction: 0.05,
      },
    }
  );
  assert.equal(singleMoeRec.fitStatus, 'partial-gpu');
  assert.ok(singleMoeRec.recommendedExtraArgs.includes('--cpu-moe'));
  assert.equal(singleMoeRec.recommendedExtraArgs.includes('--n-cpu-moe'), false);
});

test('inspectGgufBuffers detects big-endian Mach-O binaries in unaccounted regions', () => {
  // Build a minimal invalid-GGUF head buffer containing a big-endian 64-bit Mach-O MH_EXECUTE(2) header
  const headBuf = Buffer.alloc(64, 0);
  // Magic: 0xfeedfacf (big-endian 64-bit Mach-O)
  headBuf[0] = 0xfe;
  headBuf[1] = 0xed;
  headBuf[2] = 0xfa;
  headBuf[3] = 0xcf;
  // fileType at offset +12 in big-endian = 2 (MH_EXECUTE)
  headBuf.writeUInt32BE(2, 12);

  const report = inspectGgufBuffers({
    filename: 'malicious.gguf',
    filePath: '/tmp/malicious.gguf',
    fileSizeBytes: headBuf.length,
    headBuf,
    tailBuf: headBuf,
    tailOffset: 0,
  });

  const machoFinding = report.findings.find((f) => f.id === 'macho-binary');
  assert.ok(machoFinding, 'Expected big-endian Mach-O binary to be flagged');
  assert.equal(machoFinding?.severity, 'critical');
});

