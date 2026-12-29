#!/usr/bin/env node
/**
 * Deterministic Mutation Testing Runner for Llamero.
 *
 * Systematically injects realistic logic, boundary, operator, and safety-guard
 * mutations across 22 core shared/ and server/ modules, runs the unit test suite
 * against each mutant, restores the original file immediately (even on crash
 * or SIGINT), and computes the exact mutation kill score.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const MUTANT_TIMEOUT_MS = 15_000;

/**
 * @typedef {{
 *   id: string;
 *   file: string;
 *   description: string;
 *   find: string;
 *   replace: string;
 *   tests: string[];
 * }} MutantSpec
 */

/** @type {MutantSpec[]} */
const MUTANTS = [
  // --- 1. shared/cliArgs.ts ---
  {
    id: 'cliArgs:escape-dollar',
    file: 'shared/cliArgs.ts',
    description: 'Drop $ and backtick escaping in double-quoted formatCliToken',
    find: 'return `"${token.replace(/([\\\\"$`])/g, \'\\\\$1\')}"`;',
    replace: 'return `"${token.replace(/([\\\\"])/g, \'\\\\$1\')}"`;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'cliArgs:prefer-single-quote-dollar',
    file: 'shared/cliArgs.ts',
    description: 'Stop preferring single quotes for $ tokens',
    find: 'if ((token.includes(\'"\') || token.includes(\'$\') || token.includes(\'`\')) && !token.includes("\'")) {',
    replace: 'if (token.includes(\'"\') && !token.includes("\'")) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'cliArgs:filter-dangling-port',
    file: 'shared/cliArgs.ts',
    description: 'Unconditionally skip next token after --host/--port even when it is a flag',
    find: 'if (next && !next.startsWith(\'-\')) {\n        i += 1; // skip value only if it isn\'t another flag\n      }',
    replace: 'i += 1;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'cliArgs:filter-equals-form',
    file: 'shared/cliArgs.ts',
    description: 'Stop filtering --port=value form in filterProxyManagedFlags',
    find: 'if (tok.startsWith(\'--host=\') || tok.startsWith(\'--port=\')) {',
    replace: 'if (tok.startsWith(\'--host=\')) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'cliArgs:tokenize-dollar-escape',
    file: 'shared/cliArgs.ts',
    description: 'Break double-quote $ and backtick escape handling in tokenizeCliArgs',
    find: 'else if (ch === \'\\\\\' && i + 1 < input.length && [\'"\', \'\\\\\', \'$\', \'`\'].includes(input[i + 1])) {',
    replace: 'else if (ch === \'\\\\\' && i + 1 < input.length && [\'"\', \'\\\\\'].includes(input[i + 1])) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 2. shared/contextBudget.ts ---
  {
    id: 'contextBudget:output-reserve-clamp',
    file: 'shared/contextBudget.ts',
    description: 'Force threshold to exceed small context windows (>= 1024)',
    find: 'return Math.max(128, rawThreshold);',
    replace: 'return Math.max(1024, rawThreshold);',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'contextBudget:per-slot-min-clamp',
    file: 'shared/contextBudget.ts',
    description: 'Inflate per-slot context to 1024 on tiny explicit context with parallel > 1',
    find: '? Math.min(explicitCtx, Math.max(256, Math.floor(explicitCtx / parallelSlots)))',
    replace: '? Math.max(1024, Math.floor(explicitCtx / parallelSlots))',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'contextBudget:remote-default-ctx',
    file: 'shared/contextBudget.ts',
    description: 'Ignore explicit remoteCtxSize and always use 128000',
    find: 'params.remoteCtxSize && params.remoteCtxSize > 0 ? params.remoteCtxSize : 128000;',
    replace: '128000;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 3. shared/modelCapabilities.ts ---
  {
    id: 'modelCaps:parent-dir-leak',
    file: 'shared/modelCapabilities.ts',
    description: 'Include full ggufPath parent folders in capability detection',
    find: 'ggufBasename,',
    replace: 'input.ggufPath,',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/visionPipeline.test.ts'],
  },
  {
    id: 'modelCaps:no-mmproj-flag',
    file: 'shared/modelCapabilities.ts',
    description: 'Ignore --no-mmproj flag when determining vision capability',
    find: 'const noMmprojFlag = Boolean(\n    Array.isArray(input.extraArgs) && input.extraArgs.some((a) => a.trim() === \'--no-mmproj\')\n  );',
    replace: 'const noMmprojFlag = false;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/visionPipeline.test.ts'],
  },
  {
    id: 'modelCaps:image-gen-branch',
    file: 'shared/modelCapabilities.ts',
    description: 'Disable text-to-image capability classification',
    find: 'if (isTextToImage) {',
    replace: 'if (false && isTextToImage) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 4. server/agentOrchestrator.ts ---
  {
    id: 'agentOrch:trailing-comma-in-strings',
    file: 'server/agentOrchestrator.ts',
    description: 'Corrupt ,} inside JSON string literals via naive regex in tryParseToolArgsJson',
    find: 'const strippedCommas = stripTrailingCommasOutsideJsonStrings(escapedCtrlDirect);',
    replace: 'const strippedCommas = escapedCtrlDirect.replace(/,\\s*([}\\]])/g, \'$1\');',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:escape-ctrl-in-strings',
    file: 'server/agentOrchestrator.ts',
    description: 'Skip escaping raw newlines inside JSON string literals',
    find: 'const escapedCtrlDirect = escapeControlCharsInJsonStrings(unfenced);',
    replace: 'const escapedCtrlDirect = unfenced;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:balanced-block-depth',
    file: 'server/agentOrchestrator.ts',
    description: 'Break balanced brace/bracket depth decrement for Gemma/Mistral tool calls',
    find: '      depth -= 1;',
    replace: '      depth = 0;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'agentOrch:known-tool-guard',
    file: 'server/agentOrchestrator.ts',
    description: 'Allow unknown fenced JSON objects to be misinterpreted as tool calls',
    find: 'if (requireKnownToolName && !isKnownToolName(rawName)) return;',
    replace: 'if (false && requireKnownToolName && !isKnownToolName(rawName)) return;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:canonical-sort-keys',
    file: 'server/agentOrchestrator.ts',
    description: 'Stop sorting object keys in canonicalizeJsonValue so reordered args evade loop detection',
    find: 'for (const key of Object.keys(value as Record<string, unknown>).sort()) {',
    replace: 'for (const key of Object.keys(value as Record<string, unknown>)) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:loop-cycle-2',
    file: 'server/agentOrchestrator.ts',
    description: 'Disable 2-step ping-pong cycle (A -> B -> A -> B) detection in detectToolCallLoop',
    find: 'if (a && b && a !== b && historyWithCurrent[n - 2] === a && historyWithCurrent[n - 1] === b) {',
    replace: 'if (false && a && b && a !== b && historyWithCurrent[n - 2] === a && historyWithCurrent[n - 1] === b) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:loop-cycle-3',
    file: 'server/agentOrchestrator.ts',
    description: 'Disable 3-step cycle (A -> B -> C -> A -> B -> C) detection in detectToolCallLoop',
    find: 'historyWithCurrent[n - 3] === a &&\n      historyWithCurrent[n - 2] === b &&\n      historyWithCurrent[n - 1] === c',
    replace: 'false &&\n      historyWithCurrent[n - 3] === a &&\n      historyWithCurrent[n - 2] === b &&\n      historyWithCurrent[n - 1] === c',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:loop-total-repeat-cap',
    file: 'server/agentOrchestrator.ts',
    description: 'Disable non-consecutive per-turn repetition ceiling in detectToolCallLoop',
    find: 'if (totalCount >= 4) {',
    replace: 'if (totalCount >= 99) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:read-dedup-invalidation',
    file: 'server/agentOrchestrator.ts',
    description: 'Stop clearing TurnReadDeduplicator cache when a workspace mutation occurs',
    find: '      if (this.seen.size > 0) {\n        this.seen.clear();\n        return true;\n      }',
    replace: '      if (this.seen.size > 0) {\n        return false;\n      }',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:replay-skill-tool-name',
    file: 'server/agentOrchestrator.ts',
    description: 'Replay raw skill:name instead of use_skill schema name in serializeToolCallsToLlmMessages',
    find: "if (tc.sourceKind === 'skill') return 'use_skill';",
    replace: "if (false && tc.sourceKind === 'skill') return 'use_skill';",
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:followup-prior-work-guard',
    file: 'server/agentOrchestrator.ts',
    description: 'Re-introduce false-positive phantom_claim on Turn 2 follow-up questions about prior work',
    find: 'if (params.turnMutatingOrShellCalls === 0 && !isFollowUpAboutPriorWork) {',
    replace: 'if (params.turnMutatingOrShellCalls === 0) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'agentOrch:polite-closing-stalled-guard',
    file: 'server/agentOrchestrator.ts',
    description: 'Re-introduce false-positive stalled_intent on polite closing offers',
    find: '!POLITE_CLOSING_OFFER_RX.test(lastPara) &&',
    replace: 'true &&',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },

  // --- 5. server/harnessStore.ts ---
  {
    id: 'harnessStore:newline-shell-injection',
    file: 'server/harnessStore.ts',
    description: 'Allow newline/CR characters inside auto-approved shell commands',
    find: 'const SHELL_CHAIN_OR_REDIRECT_PATTERN = /[;&|`<>]|\\$\\(|\\r|\\n/;',
    replace: 'const SHELL_CHAIN_OR_REDIRECT_PATTERN = /[;&|`<>]|\\$\\(/;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'harnessStore:deny-precedence',
    file: 'server/harnessStore.ts',
    description: 'Allow session/turbo overrides to bypass explicit deny rules',
    find: 'if (effect === \'deny\') {\n    return { effect: \'deny\', matchedRule };\n  }',
    replace: 'if (false && effect === \'deny\') {\n    return { effect: \'deny\', matchedRule };\n  }',
    tests: ['tests/js/agentExecutionIntegrity.test.ts', 'tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'harnessStore:auto-readonly-allow',
    file: 'server/harnessStore.ts',
    description: 'Stop auto-allowing safe read-only shell commands under terminalPolicy auto',
    find: 'if (terminalPolicy === \'auto\' && !SHELL_CHAIN_OR_REDIRECT_PATTERN.test(normalized)) {',
    replace: 'if (false && terminalPolicy === \'auto\' && !SHELL_CHAIN_OR_REDIRECT_PATTERN.test(normalized)) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'harnessStore:outside-workspace-gate',
    file: 'server/harnessStore.ts',
    description: 'Bypass outside-workspace approval gate for wildcard read/edit rules',
    find: '  if (\n    isOutsideWorkspace &&\n    (action === \'read\' || action === \'edit\') &&\n    effect === \'allow\' &&\n    matchedRuleResource.trim() === \'*\'\n  ) {',
    replace: '  if (false && isOutsideWorkspace) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },

  // --- 6. server/workspaceService.ts ---
  {
    id: 'workspace:default-confined',
    file: 'server/workspaceService.ts',
    description: 'Default resolveWorkspacePath to allow outside-workspace paths even when opt-in is false',
    find: '  const allowOutside = Boolean(options?.allowOutsideWorkspace);',
    replace: '  const allowOutside = true;',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'workspace:rg-crlf-strip',
    file: 'server/workspaceService.ts',
    description: 'Stop normalizing CRLF in ripgrep stdout before regex line matching',
    find: "const lines = (res.stdout || '').replace(/\\r\\n/g, '\\n').split('\\n').filter(Boolean);",
    replace: "const lines = (res.stdout || '').split('\\n').filter(Boolean);",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'workspace:single-file-search',
    file: 'server/workspaceService.ts',
    description: 'Drop single-file subPath support in searchWorkspaceText',
    find: 'if (fs.statSync(absolutePath).isFile()) {',
    replace: 'if (false && fs.statSync(absolutePath).isFile()) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'workspace:crlf-preservation',
    file: 'server/workspaceService.ts',
    description: 'Stop normalizing replacement line endings to CRLF on CRLF files',
    find: 'usesCrlf && !newText.includes(\'\\r\\n\') && newText.includes(\'\\n\')\n        ? newText.replace(/\\n/g, \'\\r\\n\')',
    replace: 'false\n        ? newText.replace(/\\n/g, \'\\r\\n\')',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'workspace:git-unborn-head',
    file: 'server/workspaceService.ts',
    description: 'Break unborn HEAD git branch lookup via symbolic-ref',
    find: "const symRef = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], {",
    replace: "const symRef = spawnSync('git', ['rev-parse', '--abbrev-ref', 'NONEXISTENT_REF'], {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'workspace:git-rename-target',
    file: 'server/workspaceService.ts',
    description: 'Return raw old -> new string instead of destination path for renamed files',
    find: "if ((code.includes('R') || code.includes('C')) && rawPath.includes(' -> ')) {",
    replace: "if (false && (code.includes('R') || code.includes('C')) && rawPath.includes(' -> ')) {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 7. server/codeIntelligenceService.ts ---
  {
    id: 'codeIntel:repomap-sibling-escape',
    file: 'server/codeIntelligenceService.ts',
    description: 'Allow sibling-prefix path escape in generateRepoMap',
    find: '  if (targetDir !== root && !targetDir.startsWith(root + path.sep)) {\n    throw new Error(\'subPath escapes workspace root.\');\n  }\n  if (!fs.existsSync(targetDir)) {\n    throw new Error(`Path not found: ${options?.subPath || workspacePath}`);\n  }\n\n  const maxFiles',
    replace: '  if (targetDir !== root && !targetDir.startsWith(root)) {\n    throw new Error(\'subPath escapes workspace root.\');\n  }\n  if (!fs.existsSync(targetDir)) {\n    throw new Error(`Path not found: ${options?.subPath || workspacePath}`);\n  }\n\n  const maxFiles',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'codeIntel:findsymbol-single-file',
    file: 'server/codeIntelligenceService.ts',
    description: 'Drop single-file subPath handling in findSymbolInWorkspace',
    find: '  const files = fs.statSync(targetDir).isFile()\n    ? [targetDir]\n    : walkSourceFiles(root, targetDir, 400);',
    replace: '  const files = walkSourceFiles(root, targetDir, 400);',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 8. server/extensionsStore.ts ---
  {
    id: 'extStore:jsonc-string-commas',
    file: 'server/extensionsStore.ts',
    description: 'Corrupt ,} inside JSONC string literals via naive trailing comma regex',
    find: '  return JSON.parse(cleaned);',
    replace: '  return JSON.parse(out.replace(/,\\s*([}\\]])/g, \'$1\'));',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'extStore:jsonc-block-comment',
    file: 'server/extensionsStore.ts',
    description: 'Stop stripping /* block comments */ in parseJsonc',
    find: "if (ch === '/' && next === '*') {",
    replace: "if (false && ch === '/' && next === '*') {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 9. server/visionService.ts ---
  {
    id: 'vision:generic-mmproj-multi-model',
    file: 'server/visionService.ts',
    description: 'Attach generic mmproj even when multiple distinct models share a directory',
    find: 'if (otherModels.length <= 1) {',
    replace: 'if (otherModels.length <= 99) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/visionPipeline.test.ts'],
  },
  {
    id: 'vision:shard-secondary-skip',
    file: 'server/visionService.ts',
    description: 'Count secondary shards as separate model families',
    find: 'if (shardMatch && Number.parseInt(shardMatch[1], 10) > 1) return false;',
    replace: 'if (shardMatch && Number.parseInt(shardMatch[1], 10) >= 1) return false;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts', 'tests/js/visionPipeline.test.ts'],
  },

  // --- 10. server/localScanner.ts ---
  {
    id: 'localScanner:multi-model-mmproj',
    file: 'server/localScanner.ts',
    description: 'Pair generic mmproj in multi-model directories during local GGUF scan',
    find: 'if (best && (bestScore >= 1 || (candidates.length === 1 && dirModelFamilies <= 1))) {',
    replace: 'if (best && (bestScore >= 1 || candidates.length === 1)) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 11. server/configStore.ts ---
  {
    id: 'configStore:tilde-expansion',
    file: 'server/configStore.ts',
    description: 'Skip leading ~/ expansion in validateLlamaBinaryName',
    find: "cleaned.startsWith('~/') || cleaned.startsWith('~\\\\')",
    replace: 'false',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'configStore:binary-allowlist',
    file: 'server/configStore.ts',
    description: 'Allow arbitrary binary names in validateLlamaBinaryName',
    find: "if (base !== 'llama-server' && base !== 'llama-server.exe') {",
    replace: "if (false && base !== 'llama-server' && base !== 'llama-server.exe') {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 12. server/providerRouter.ts ---
  {
    id: 'providerRouter:jpg-mime-normalize',
    file: 'server/providerRouter.ts',
    description: 'Stop normalizing image/jpg to image/jpeg for Anthropic API',
    find: "match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();",
    replace: 'match[1].toLowerCase();',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'providerRouter:unsupported-mime-filter',
    file: 'server/providerRouter.ts',
    description: 'Allow unsupported image/bmp through to Anthropic API',
    find: "normalizedMediaType === 'image/webp'\n          ) {",
    replace: "normalizedMediaType === 'image/webp' || true\n          ) {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 13. server/networkManager.ts ---
  {
    id: 'networkMgr:loopback-fail-closed',
    file: 'server/networkManager.ts',
    description: 'Fail open when remote IP is missing in isLoopbackIp',
    find: 'if (!ip) return false;',
    replace: 'if (!ip) return true;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'networkMgr:ipv4-mapped-loopback',
    file: 'server/networkManager.ts',
    description: 'Reject IPv4-mapped ::ffff:127.0.0.1 loopback addresses',
    find: "const clean = ip.replace(/^::ffff:/, '').trim();",
    replace: 'const clean = ip.trim();',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 14. server/checkpointService.ts ---
  {
    id: 'checkpoint:exclude-llamad-capture',
    file: 'server/checkpointService.ts',
    description: 'Stage .llamad runtime files into checkpoint snapshot',
    find: "runGit(workspacePath, ['add', '-A', '--', '.', ':(exclude).llamad'], {",
    replace: "runGit(workspacePath, ['add', '-A'], {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'checkpoint:protect-llamad-restore',
    file: 'server/checkpointService.ts',
    description: 'Delete .llamad runtime files created after checkpoint on restore',
    find: 'if (targetFiles.has(rel) || isProtectedRuntimePath(rel)) continue;',
    replace: 'if (targetFiles.has(rel)) continue;',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'checkpoint:symlink-lstat',
    file: 'server/checkpointService.ts',
    description: 'Skip unlinking symlinks created after checkpoint by using isFile only',
    find: 'if (st.isFile() || st.isSymbolicLink()) {',
    replace: 'if (st.isFile()) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 15. server/hooksService.ts ---
  {
    id: 'hooks:win32-shell',
    file: 'server/hooksService.ts',
    description: 'Ignore win32 platform and return /bin/sh on Windows',
    find: "if (platform === 'win32') {",
    replace: "if (false && platform === 'win32') {",
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'hooks:bash-fallback',
    file: 'server/hooksService.ts',
    description: 'Always force /bin/bash even when bash is absent',
    find: 'if (hasBash) {',
    replace: 'if (true || hasBash) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 16. server/kvCacheService.ts ---
  {
    id: 'kvCache:basename-check',
    file: 'server/kvCacheService.ts',
    description: 'Drop separator checks in resolveSafeCacheBinPath',
    find: "trimmed.includes('/') ||\n    trimmed.includes('\\\\') ||",
    replace: 'false ||',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'kvCache:null-byte-check',
    file: 'server/kvCacheService.ts',
    description: 'Allow NUL byte inside filename in resolveSafeCacheBinPath',
    find: "trimmed.includes('\\0') ||",
    replace: 'false ||',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 17. server/autoTunerService.ts ---
  {
    id: 'autoTuner:moe-single-layer',
    file: 'server/autoTunerService.ts',
    description: 'Drop moeLayers > 1 guard in MoE partial offload branch',
    find: 'if (moeLayers > 1 && vramForMoeExpertsGb >= perMoeLayerExpertGb) {',
    replace: 'if (vramForMoeExpertsGb >= perMoeLayerExpertGb) {',
    tests: ['tests/js/autoTuner.test.ts', 'tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'autoTuner:exclude-embed-draft',
    file: 'server/autoTunerService.ts',
    description: 'Allow embedding models as speculative decoding draft candidates',
    find: "entry.capabilities?.includes('embeddings') ||",
    replace: 'false ||',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'autoTuner:exclude-mmproj-draft',
    file: 'server/autoTunerService.ts',
    description: 'Allow mmproj projector files as speculative decoding draft candidates',
    find: '/(?:^|[-_./\\\\])mmproj(?:$|[-_./\\\\])/i.test(`${otherAlias} ${entry.ggufPath}`)',
    replace: 'false',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 18. server/ggufSecurityScanner.ts ---
  {
    id: 'ggufSec:macho-big-endian',
    file: 'server/ggufSecurityScanner.ts',
    description: 'Read big-endian Mach-O fileType as little-endian',
    find: 'const fileType = bigEndian ? buf.readUInt32BE(idx + 12) : buf.readUInt32LE(idx + 12);',
    replace: 'const fileType = buf.readUInt32LE(idx + 12);',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },
  {
    id: 'ggufSec:macho-filetype-upper',
    file: 'server/ggufSecurityScanner.ts',
    description: 'Break Mach-O fileType range check upper bound',
    find: 'if (fileType >= 1 && fileType <= 12) {',
    replace: 'if (fileType >= 100 && fileType <= 200) {',
    tests: ['tests/js/codebaseAuditRegressions.test.ts'],
  },

  // --- 19. server/storeService.ts ---
  {
    id: 'storeService:persona-sha-mismatch',
    file: 'server/storeService.ts',
    description: 'Skip SHA-256 mismatch blocking on persona packages',
    find: 'if (entry.sha256 && entry.sha256.toLowerCase() !== computedSha256.toLowerCase()) {\n          sha256Verified = false;\n          blocked = true;\n          blockReason = \'SHA-256 mismatch on persona manifest.\';',
    replace: 'if (false && entry.sha256 && entry.sha256.toLowerCase() !== computedSha256.toLowerCase()) {\n          sha256Verified = false;\n          blocked = true;\n          blockReason = \'SHA-256 mismatch on persona manifest.\';',
    tests: ['tests/js/storeIntegrity.test.ts'],
  },
  {
    id: 'storeService:unhashed-not-verified',
    file: 'server/storeService.ts',
    description: 'Incorrectly mark packages without SHA-256 as verified',
    find: 'if (!entry.sha256 && !blocked) {\n        sha256Verified = false;',
    replace: 'if (false && !entry.sha256 && !blocked) {\n        sha256Verified = false;',
    tests: ['tests/js/storeIntegrity.test.ts'],
  },

  // --- 20. server/appRoot.ts ---
  {
    id: 'appRoot:env-override',
    file: 'server/appRoot.ts',
    description: 'Ignore LLAMERO_APP_DIR override environment variable',
    find: 'const explicit = process.env.LLAMERO_APP_DIR?.trim();',
    replace: 'const explicit = "";',
    tests: ['tests/js/appRoot.test.ts'],
  },

  // --- 21. server/mcpManager.ts ---
  {
    id: 'mcpManager:isError-throw',
    file: 'server/mcpManager.ts',
    description: 'Swallow MCP tool isError flag instead of throwing',
    find: 'if (obj.isError) {\n        throw new Error(`MCP tool "${wireName}" reported an error: ${text || \'(no details)\'}`);\n      }',
    replace: 'if (false && obj.isError) {\n        throw new Error(`MCP tool "${wireName}" reported an error: ${text || \'(no details)\'}`);\n      }',
    tests: ['tests/js/mcpManager.test.ts'],
  },
  {
    id: 'mcpManager:isError-no-content',
    file: 'server/mcpManager.ts',
    description: 'Swallow MCP isError when result has no content array',
    find: 'if (obj?.isError) {\n      throw new Error(`MCP tool "${wireName}" reported an error: ${JSON.stringify(result)}`);\n    }',
    replace: 'if (false && obj?.isError) {\n      throw new Error(`MCP tool "${wireName}" reported an error: ${JSON.stringify(result)}`);\n    }',
    tests: ['tests/js/mcpManager.test.ts'],
  },

  // --- 22. server/swarmManager.ts ---
  {
    id: 'swarmMgr:conflict-abort',
    file: 'server/swarmManager.ts',
    description: 'Skip git merge --abort on merge conflict',
    find: "['merge', '--abort']",
    replace: "['status']",
    tests: ['tests/js/swarmMerge.test.ts'],
  },

  // --- 23. Workspace-session isolation, /init, and manual tool invocations ---
  {
    id: 'harnessTypes:pickSession-no-old-fallback',
    file: 'shared/harnessTypes.ts',
    description: 'Fall back to an old workspace session when active workspace has no sessions',
    find: 'if (matching.length === 0) return null;',
    replace: 'if (matching.length === 0) return sessions[0] || null;',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'slashCommands:snake-tool-name',
    file: 'src/utils/slashCommands.ts',
    description: 'Expose kebab-case tool.name instead of snake_case OpenAI schemaName',
    find: '      toolName: schemaName,\n      requiresArgs: TOOLS_REQUIRING_ARGS.has(schemaName),',
    replace: '      toolName: tool.name,\n      requiresArgs: TOOLS_REQUIRING_ARGS.has(schemaName),',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'slashCommands:requires-args-flag',
    file: 'src/utils/slashCommands.ts',
    description: 'Always set requiresArgs to false for built-in tools',
    find: '      requiresArgs: TOOLS_REQUIRING_ARGS.has(schemaName),',
    replace: '      requiresArgs: false,',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'orch:rebind-empty-session-workspace',
    file: 'server/agentOrchestrator.ts',
    description: 'Leave empty session bound to old workspace during manual action',
    find: 'if (session && isEmptySession && active && normalizeWorkspaceKey(sessWs) !== normalizeWorkspaceKey(active)) {',
    replace: 'if (false && session && isEmptySession && active && normalizeWorkspaceKey(sessWs) !== normalizeWorkspaceKey(active)) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'orch:enforce-manual-tool-zero-calls',
    file: 'server/agentOrchestrator.ts',
    description: 'Allow model to skip manual tool invocation with zero tool calls',
    find: 'if (manualDirective && hasAnyTools && !EXPLAINS_WHY_NOT_RUN_RX.test(proseOnly)) {',
    replace: 'if (false && manualDirective && hasAnyTools && !EXPLAINS_WHY_NOT_RUN_RX.test(proseOnly)) {',
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
  {
    id: 'orch:enforce-init-file-write',
    file: 'server/agentOrchestrator.ts',
    description: 'Allow /init to finish after read-only calls without writing AGENTS.md',
    find: "      manualDirective.kind === 'init' &&\n      params.mode === 'build' &&\n      (params.hasEditTools ?? params.hasShellTool) &&\n      !params.turnEditedFiles",
    replace: "      false &&\n      manualDirective.kind === 'init' &&\n      params.mode === 'build' &&\n      (params.hasEditTools ?? params.hasShellTool) &&\n      !params.turnEditedFiles",
    tests: ['tests/js/agentExecutionIntegrity.test.ts'],
  },
];

let activeBackup = null;

function restoreActiveBackup() {
  if (!activeBackup) return;
  try {
    fs.writeFileSync(activeBackup.absPath, activeBackup.original, 'utf8');
  } catch {
    // best-effort restore
  } finally {
    activeBackup = null;
  }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    restoreActiveBackup();
    process.exit(130);
  });
}
process.on('uncaughtException', (err) => {
  restoreActiveBackup();
  console.error(err);
  process.exit(1);
});

function runTests(testFiles) {
  const args = ['--import', 'tsx', '--test', ...testFiles];
  const res = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: MUTANT_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error && /** @type {NodeJS.ErrnoException} */ (res.error).code === 'ETIMEDOUT') {
    return { status: 'timeout', exitCode: 124 };
  }
  return {
    status: res.status === 0 ? 'survived' : 'killed',
    exitCode: res.status ?? 1,
  };
}

function main() {
  console.log('=== Llamero Mutation Testing ===');
  console.log(`Loaded ${MUTANTS.length} targeted mutants across 22 core shared/ and server/ modules.`);

  const baseline = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--test', 'tests/js/*.test.ts'],
    { cwd: ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  if (baseline.status !== 0) {
    console.error('Baseline unit tests FAILED — aborting mutation run.');
    console.error(baseline.stdout);
    console.error(baseline.stderr);
    process.exit(1);
  }
  console.log('Baseline unit suite: PASS\n');

  let killed = 0;
  let survived = 0;
  let timedOut = 0;
  let skipped = 0;
  /** @type {Array<{ id: string; file: string; description: string; reason: string }>} */
  const survivors = [];
  /** @type {Array<{ id: string; file: string; reason: string }>} */
  const skippedList = [];

  const startedAt = Date.now();

  for (const mutant of MUTANTS) {
    const absPath = path.resolve(ROOT, mutant.file);
    if (!fs.existsSync(absPath)) {
      skipped += 1;
      skippedList.push({ id: mutant.id, file: mutant.file, reason: 'file not found' });
      continue;
    }

    const original = fs.readFileSync(absPath, 'utf8');
    const matchCount = original.split(mutant.find).length - 1;
    if (matchCount === 0) {
      skipped += 1;
      skippedList.push({ id: mutant.id, file: mutant.file, reason: 'target snippet not found' });
      continue;
    }

    const mutated = original.replace(mutant.find, mutant.replace);
    if (mutated === original) {
      skipped += 1;
      skippedList.push({ id: mutant.id, file: mutant.file, reason: 'no-op mutation' });
      continue;
    }

    activeBackup = { absPath, original };
    let outcome;
    try {
      fs.writeFileSync(absPath, mutated, 'utf8');
      outcome = runTests(mutant.tests);
    } finally {
      restoreActiveBackup();
    }

    if (outcome.status === 'killed') {
      killed += 1;
      console.log(`  [KILLED]   ${mutant.id} (${mutant.file})`);
    } else if (outcome.status === 'timeout') {
      timedOut += 1;
      killed += 1;
      console.log(`  [TIMEOUT]  ${mutant.id} (${mutant.file})`);
    } else {
      survived += 1;
      survivors.push({
        id: mutant.id,
        file: mutant.file,
        description: mutant.description,
        reason: 'tests still passed',
      });
      console.log(`  [SURVIVED] ${mutant.id} (${mutant.file}) — ${mutant.description}`);
    }
  }

  const executed = killed + survived;
  const score = executed > 0 ? ((killed / executed) * 100).toFixed(1) : '0.0';
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log('\n=== Mutation Testing Summary ===');
  console.log(`Executed: ${executed} | Killed: ${killed} (Timeouts: ${timedOut}) | Survived: ${survived} | Skipped: ${skipped}`);
  console.log(`Mutation Score: ${score}% (in ${elapsedSec}s)`);

  if (skippedList.length > 0) {
    console.log('\nSkipped mutants (check snippet targets):');
    for (const s of skippedList) {
      console.log(`  - ${s.id} (${s.file}): ${s.reason}`);
    }
    process.exitCode = 1;
  }

  if (survivors.length > 0) {
    console.log('\nSurviving mutants:');
    for (const s of survivors) {
      console.log(`  - ${s.id} (${s.file}): ${s.description}`);
    }
    process.exitCode = 1;
  }
}

main();
