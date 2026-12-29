import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  compareAlphaNum,
  normalizeUniversalName,
  normalizeWorkspaceKey,
  toSchemaToolName,
  type AgentMessage,
  type AgentMode,
  type AgentProfile,
  type AgentQuestionItem,
  type AgentSession,
  type ArtifactType,
  type CompactionMetadata,
  type ContextSourceKind,
  type HarnessConfig,
  type PendingApproval,
  type PendingQuestion,
  type PermissionAction,
  type QuestionAnswerPayload,
  type ReviewComment,
  type SessionContextBudget,
  type TaskChecklistItem,
  type ToolCallRecord,
  type ToolSourceKind,
} from '../shared/harnessTypes.ts';
import {
  DEFAULT_BASE_CONTEXT_FALLBACK,
  resolveContextBudget as resolveSharedContextBudget,
  resolveModelParallelSlots,
} from '../shared/contextBudget.ts';
import type { LlamaLifecycleManager } from './lifecycle.ts';
import type { OAuthManager } from './oauthManager.ts';
import {
  deleteSessionFromDisk,
  evaluatePermission,
  listSessionsFromDisk,
  loadHarnessConfig,
  reloadExtensionsIntoConfig,
  saveHarnessConfig,
  saveSessionToDisk,
} from './harnessStore.ts';
import {
  createCustomToolScript,
  deleteCustomToolFile,
  runCustomTool,
} from './extensionsStore.ts';
import { parseProviderModelAlias } from './providerRouter.ts';
import type { McpManager } from './mcpManager.ts';
import {
  findWorkspaceFiles,
  flattenWorkspaceFiles,
  generateAgentsMdDraft,
  getWorkspaceOrientationSummary,
  isPathOutsideWorkspace,
  listWorkspaceDirectory,
  listWorkspaceTree,
  patchWorkspaceFile,
  readAgentsMd,
  readWorkspaceFile,
  resolveWorkspaceRoot,
  searchWorkspaceText,
  writeWorkspaceFile,
} from './workspaceService.ts';
import {
  getEnrichedEnv,
  getHostEnvironmentSummary,
  inspectInstalledTargets,
} from './hostEnvironment.ts';
import {
  captureWorkspaceCheckpoint,
  restoreWorkspaceCheckpoint,
} from './checkpointService.ts';
import {
  deleteSessionKvCache,
  getSessionKvCacheStatus,
  restoreSessionKvCache,
  saveSessionKvCache,
} from './kvCacheService.ts';
import {
  findSymbolInWorkspace,
  generateRepoMap,
  runQuickFileSyntaxCheck,
  runWorkspaceDiagnostics,
} from './codeIntelligenceService.ts';
import { runLifecycleHooks } from './hooksService.ts';
import { detectModelCapabilities } from '../shared/modelCapabilities.ts';
import {
  deleteSessionAttachments,
  formatAttachmentDisplayName,
  formatLoadedImageSummary,
  isImageFilePath,
  isUploadedAttachmentRef,
  loadWorkspaceImageForVision,
  readAttachmentTextFile,
  type LoadedVisionImage,
} from './visionService.ts';

/**
 * Resolves total prompt tokens for a turn, including KV-cached prefix tokens.
 * llama-server reports newly evaluated tokens in `timings.prompt_n` and cached prefix tokens
 * in `timings.cache_n`; taking the max against `usage.prompt_tokens` ensures cached tokens
 * are never dropped from context-window accounting.
 */
function extractExactPromptTokens(
  usage?: { prompt_tokens?: number },
  timings?: { prompt_n?: number; cache_n?: number }
): number | null {
  const fromUsage =
    typeof usage?.prompt_tokens === 'number' && Number.isFinite(usage.prompt_tokens)
      ? usage.prompt_tokens
      : null;
  const hasPromptN =
    typeof timings?.prompt_n === 'number' && Number.isFinite(timings.prompt_n);
  const hasCacheN =
    typeof timings?.cache_n === 'number' && Number.isFinite(timings.cache_n);
  const fromTimings =
    hasPromptN || hasCacheN
      ? (hasPromptN ? timings!.prompt_n! : 0) + (hasCacheN ? timings!.cache_n! : 0)
      : null;

  if (fromUsage !== null && fromTimings !== null) {
    return Math.max(fromUsage, fromTimings);
  }
  return fromUsage ?? fromTimings;
}

interface ApprovalResolver {
  approval: PendingApproval;
  resolve: (decision: 'once' | 'session' | 'deny', note?: string) => void;
}

interface QuestionResolver {
  question: PendingQuestion;
  resolve: (result: { payload?: QuestionAnswerPayload; interrupted?: boolean }) => void;
}

export interface SwarmToolDelegate {
  getSwarmPromptBlock(session: AgentSession): string;
  postMessage(
    swarmId: string,
    memberName: string,
    text: string,
    channel?: string
  ): { messageId: string; totalCount: number; wokenMembers: string[] };
  readBoard(
    swarmId: string,
    memberName: string,
    options?: { last?: number; channel?: string; sinceId?: string }
  ): string;
  waitBoard(
    swarmId: string,
    memberName: string,
    options?: { timeoutSec?: number; channel?: string; signal?: AbortSignal }
  ): Promise<string>;
  getSwarmStatusText(swarmId: string, memberName: string): string;
  mergeBranches(swarmId: string): string;
  addMember(
    swarmId: string,
    req: { name: string; brief: string; role?: 'coordinator' | 'worker' | 'peer' | 'verifier'; modelAlias?: string }
  ): { member: { name: string; role: string; modelAlias: string; worktreePath: string | null } };
  createChannel(
    swarmId: string,
    name: string,
    description?: string
  ): { channel: { name: string; description: string } };
}

function normalizeQuestionItems(args: Record<string, unknown>): AgentQuestionItem[] {
  const rawList: Array<Record<string, unknown>> = Array.isArray(args.questions)
    ? args.questions.filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
    : typeof args.question === 'string'
      ? [args]
      : [];

  const normalized: AgentQuestionItem[] = [];
  for (let i = 0; i < Math.min(rawList.length, 6); i += 1) {
    const raw = rawList[i];
    const qText = String(raw.question || raw.prompt || raw.text || '')
      .trim()
      .slice(0, 400);
    if (!qText) continue;

    const rawOptions = Array.isArray(raw.options)
      ? raw.options
      : Array.isArray(raw.choices)
        ? raw.choices
        : [];
    const seen = new Set<string>();
    const options: string[] = [];
    for (const opt of rawOptions) {
      const label = (
        typeof opt === 'string'
          ? opt
          : opt && typeof opt === 'object' && 'label' in opt
            ? String((opt as { label?: unknown }).label || '')
            : ''
      )
        .trim()
        .slice(0, 160);
      if (!label) continue;
      // Strip redundant "Other" options since the modal always provides a dedicated write-in field
      if (/^(other|custom|write[- ]?in|something else)$/i.test(label)) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      options.push(label);
      if (options.length >= 6) break;
    }

    if (options.length < 2) {
      options.push(...['Proceed with recommended default', 'Keep scope minimal', 'Prioritize full feature set'].slice(0, 3 - options.length));
    }

    normalized.push({
      id: `q_${i + 1}`,
      question: qText,
      options,
      isMultiSelect: Boolean(raw.is_multi_select ?? raw.isMultiSelect ?? raw.multiSelect),
    });
  }

  return normalized;
}

interface BuiltinToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Strip JSON Schema keywords that cause llama.cpp's GBNF grammar converter to stall,
 * blow up combinatorially (nested minItems/maxItems), or reject valid MCP/built-in schemas.
 */
function sanitizeSchemaForLlama(node: unknown, depth = 0): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 8) {
    return { type: 'object', properties: {} };
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof src.type === 'string') {
    out.type = src.type;
  } else if (Array.isArray(src.type)) {
    const nonNull = src.type.find((t) => typeof t === 'string' && t !== 'null');
    out.type = typeof nonNull === 'string' ? nonNull : 'string';
  }
  if (typeof src.description === 'string' && src.description.trim()) {
    out.description = src.description.trim().slice(0, 320);
  }
  if (Array.isArray(src.enum) && src.enum.length > 0 && src.enum.length <= 32) {
    out.enum = src.enum.filter(
      (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    );
  }
  if (src.properties && typeof src.properties === 'object' && !Array.isArray(src.properties)) {
    const cleanProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        cleanProps[k] = sanitizeSchemaForLlama(v, depth + 1);
      }
    }
    out.properties = cleanProps;
    if (!out.type) out.type = 'object';
  }
  if (Array.isArray(src.required)) {
    const propKeys =
      out.properties && typeof out.properties === 'object'
        ? new Set(Object.keys(out.properties as Record<string, unknown>))
        : null;
    const req = src.required.filter(
      (k): k is string => typeof k === 'string' && (!propKeys || propKeys.has(k))
    );
    if (req.length > 0) out.required = req;
  }
  if (src.items && typeof src.items === 'object' && !Array.isArray(src.items)) {
    out.items = sanitizeSchemaForLlama(src.items, depth + 1);
    if (!out.type) out.type = 'array';
  }
  if (!out.type) {
    out.type = depth === 0 ? 'object' : 'string';
  }
  if (depth === 0 && out.type === 'object' && !out.properties) {
    out.properties = {};
  }
  return out;
}

function buildTextToolPromptFallback(tools: BuiltinToolSpec[]): string {
  const listed = tools
    .slice(0, 28)
    .map((t) => {
      const props = (t.function.parameters?.properties || {}) as Record<string, { type?: string }>;
      const req = new Set(
        Array.isArray(t.function.parameters?.required)
          ? (t.function.parameters.required as string[])
          : []
      );
      const argSig = Object.entries(props)
        .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${v?.type || 'any'}`)
        .join(', ');
      return `- \`${t.function.name}(${argSig})\`: ${t.function.description.slice(0, 140)}`;
    })
    .join('\n');
  return [
    '\n## Text Tool-Calling Fallback',
    'Native JSON tool calling was unavailable for this model template. When you need to call a tool, output a tag block using exact JSON:',
    '<tool_call>{"name": "tool_name", "arguments": {"arg": "value"}}</tool_call>',
    'NEVER paste code blocks or shell commands into chat instead of calling patch_file, write_file, or run_command.',
    'Wait for the tool result before continuing. Available tools:',
    listed,
  ].join('\n');
}

function isToolCompatError(errTxt: string): boolean {
  const lower = errTxt.toLowerCase();
  return (
    lower.includes('tool') ||
    lower.includes('grammar') ||
    lower.includes('gbnf') ||
    lower.includes('jinja') ||
    lower.includes('peg-native') ||
    lower.includes('peg_native') ||
    lower.includes('peg parser') ||
    lower.includes('autoparser') ||
    lower.includes('chat format') ||
    lower.includes('chat template') ||
    lower.includes('stream_options') ||
    lower.includes('json schema') ||
    lower.includes('json_schema') ||
    lower.includes('failed to convert') ||
    lower.includes('unsupported')
  );
}

interface LocalHttpStreamResponse {
  ok: boolean;
  status: number;
  contentType: string;
  stream: http.IncomingMessage;
  readText: () => Promise<string>;
}

/**
 * Direct Node http.request client for local proxy calls.
 * Eliminates Node undici fetch()'s 300s headersTimeout/bodyTimeout and ensures immediate unbuffered SSE delivery.
 */
function httpPostLocalStream(
  port: number,
  urlPath: string,
  payload: unknown,
  signal?: AbortSignal,
  isMakingProgress?: () => boolean
): Promise<LocalHttpStreamResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    const bodyStr = JSON.stringify(payload);
    let settled = false;
    const headerStartedAt = Date.now();
    const MAX_HEADER_WAIT_MS = 900_000; // 15m absolute ceiling
    let headerTimer: NodeJS.Timeout | null = null;
    const armHeaderTimer = (waitMs: number) => {
      if (headerTimer) clearTimeout(headerTimer);
      headerTimer = setTimeout(() => {
        if (settled) return;
        if (isMakingProgress?.() && Date.now() - headerStartedAt < MAX_HEADER_WAIT_MS) {
          armHeaderTimer(120_000);
          return;
        }
        const elapsedSec = Math.round((Date.now() - headerStartedAt) / 1000);
        const timeoutErr = new Error(
          `Timed out waiting for response headers from local proxy (${urlPath}) after ${elapsedSec}s.`
        );
        req.destroy(timeoutErr);
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(timeoutErr);
      }, waitMs);
    };
    armHeaderTimer(360_000);

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
          'Content-Length': Buffer.byteLength(bodyStr),
          ...(process.env.LLAMERO_DESKTOP_TOKEN
            ? { 'X-Llamero-Desktop-Token': process.env.LLAMERO_DESKTOP_TOKEN }
            : {}),
        },
      },
      (res) => {
        if (headerTimer) clearTimeout(headerTimer);
        const cleanupAbort = () => {
          signal?.removeEventListener('abort', onAbort);
        };
        res.once('end', cleanupAbort);
        res.once('close', cleanupAbort);
        res.once('error', cleanupAbort);

        const status = res.statusCode || 500;
        const rawCt = res.headers['content-type'];
        const contentType = (Array.isArray(rawCt) ? rawCt[0] : rawCt || '').toLowerCase();

        settled = true;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          contentType,
          stream: res,
          readText: () =>
            new Promise<string>((resText, rejText) => {
              let doneText = false;
              const chunks: Buffer[] = [];
              const finishText = (err?: Error) => {
                if (doneText) return;
                doneText = true;
                if (err) rejText(err);
                else resText(Buffer.concat(chunks).toString('utf8'));
              };
              res.on('data', (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
              res.once('end', () => finishText());
              res.once('close', () => finishText());
              res.once('error', (err) => finishText(err));
            }),
        });
      }
    );

    req.setTimeout(0);
    req.on('socket', (socket) => {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15_000);
    });

    const onAbort = () => {
      if (headerTimer) clearTimeout(headerTimer);
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      req.destroy(abortErr);
      if (!settled) {
        settled = true;
        reject(abortErr);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      if (headerTimer) clearTimeout(headerTimer);
      signal?.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.end(bodyStr);
  });
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function toSnakeToolName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'tool';
}

const LLAMERO_COMPACTION_SYSTEM_PROMPT = `You are Llamero's context compaction specialist. Produce a clean, scannable, high-signal continuation handoff so the next turn resumes seamlessly with zero context loss.

Rules:
- Do NOT call any tools, do NOT add conversational preamble or sign-off, and do NOT answer the pending request — ONLY output the structured markdown handoff.
- Use concise bullet points (\`-\`) under each heading and wrap file paths, commands, and symbols in backticks.
- Preserve exact file paths, function/type names, CLI commands, error messages, user preferences, and verified architectural decisions.
- Omit raw file dumps, repetitive logs, and empty/placeholder sections.

Use this exact markdown structure:
## Goal
- Concise statement of what the user is accomplishing, plus active constraints/preferences.

## Instructions & Constraints
- Workspace rules, AGENTS.md requirements, or explicit user constraints to keep following.

## Discoveries & Decisions
- Verified findings from inspecting code, root causes identified, and design decisions already made.

## Accomplished
- Completed edits (with exact file paths), created files, and verification results.

## Relevant Files & Symbols
- Exact file paths and key symbols needed for the next steps.

## Remaining Work & Next Step
- Exact next action to execute, open checklist items, or unresolved errors.`;

/**
 * Structure-aware BPE token estimator calibrated for Qwen, Llama 3, DeepSeek, and Gemma tokenizers.
 * Plain `chars / 3.8` underestimates code, JSON tool schemas, diffs, and line-numbered files by 30–45%
 * because punctuation, operators, digits, newlines, and multi-byte UTF-8 each emit dense BPE tokens.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const len = text.length;
  // Fast sampling on very large strings (> 32 KB) so estimation stays < 0.2ms
  const stride = len > 32768 ? Math.ceil(len / 16384) : 1;
  let alphaNum = 0;
  let punctOrSymbol = 0;
  let newlines = 0;
  let nonAscii = 0;
  let sampled = 0;

  for (let i = 0; i < len; i += stride) {
    sampled += 1;
    const code = text.charCodeAt(i);
    if (code > 127) {
      nonAscii += 1;
    } else if (code === 10) {
      newlines += 1;
    } else if (
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57)
    ) {
      alphaNum += 1;
    } else if (code > 32) {
      punctOrSymbol += 1;
    }
  }

  const scale = len / Math.max(1, sampled);
  const whitespace = Math.max(0, sampled - alphaNum - punctOrSymbol - newlines - nonAscii);
  const rawEst =
    (alphaNum / 3.9 +
      whitespace / 4.5 +
      punctOrSymbol * 0.62 +
      newlines * 0.85 +
      nonAscii * 0.95) *
    scale;
  return Math.max(1, Math.round(rawEst));
}

function getActiveWindowSlice(messages: AgentMessage[]): {
  checkpoint: AgentMessage | null;
  checkpointIndex: number;
  activeMessages: AgentMessage[];
  postMessages: AgentMessage[];
} {
  let checkpointIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].compacted) {
      checkpointIndex = i;
      break;
    }
  }
  if (checkpointIndex >= 0) {
    return {
      checkpoint: messages[checkpointIndex],
      checkpointIndex,
      activeMessages: messages.slice(checkpointIndex),
      postMessages: messages.slice(checkpointIndex + 1),
    };
  }
  return {
    checkpoint: null,
    checkpointIndex: -1,
    activeMessages: messages,
    postMessages: messages,
  };
}

function estimateTokens(messages: AgentMessage[]): number {
  const { activeMessages } = getActiveWindowSlice(messages);
  let total = 0;
  for (const m of activeMessages) {
    if (m.compactedIntoId) continue;
    total += 4 + estimateTextTokens(m.content || '');
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        total += 6 + estimateTextTokens(JSON.stringify(tc.args || {}));
        total += tc.prunedOutput ? 28 : estimateTextTokens(tc.output || '');
      }
    }
  }
  return total;
}

function estimateNodeTokens(node: unknown): number {
  if (node === null || node === undefined) return 0;
  if (typeof node === 'string') {
    if (node.startsWith('data:image/')) {
      return 768;
    }
    return estimateTextTokens(node);
  }
  if (typeof node === 'number' || typeof node === 'boolean') return 1;
  if (Array.isArray(node)) {
    let sum = 0;
    for (const item of node) {
      sum += estimateNodeTokens(item);
    }
    return sum;
  }
  if (typeof node === 'object') {
    const rec = node as Record<string, unknown>;
    if (rec.type === 'image_url') {
      return 768;
    }
    let sum = 2;
    for (const [k, v] of Object.entries(rec)) {
      sum += estimateTextTokens(k) + estimateNodeTokens(v);
    }
    return sum;
  }
  return 0;
}

export function estimatePayloadTokens(payload: unknown): number {
  try {
    return estimateNodeTokens(payload);
  } catch {
    return 0;
  }
}

export function isVisionUnsupportedError(errText: string): boolean {
  return /image input is not supported|does not support image|vision (?:is )?not (?:enabled|supported)|no mmproj|mmproj.*(?:missing|required|not loaded)|multimodal.*not (?:enabled|supported)|image_url.*not supported|cannot process image|mtmd.*not|clip.*not (?:loaded|initialized)|media.*not supported/i.test(
    errText
  );
}

function stripImagesFromConversation(
  conversation: Array<Record<string, unknown>>,
  note?: string
): Array<Record<string, unknown>> {
  const replacementNote =
    note ||
    '[Image attachment omitted: the active llama-server instance does not have vision/mmproj enabled.]';
  return conversation.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const textParts: string[] = [];
    let strippedCount = 0;
    for (const part of msg.content as Array<Record<string, unknown>>) {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
        textParts.push(part.text);
      } else if (part?.type === 'image_url') {
        strippedCount += 1;
      }
    }
    if (strippedCount > 0) {
      textParts.push(replacementNote);
    }
    return {
      ...msg,
      content: textParts.join('\n\n') || replacementNote,
    };
  });
}

export function isContextOverflowError(errText: string): boolean {
  return /exceeds the available context size|context_length_exceeded|maximum context length|context window|context size exceeded|prompt is too (?:long|large)|input(?:\s+length)?\s+(?:exceeds|is too long)|too many tokens|tokens?\s+exceed|failed to find free space in the kv cache|not enough space in (?:the )?kv cache|kv cache is full|no kv slot|n_ctx/i.test(
    errText
  );
}

/**
 * Extracts the server's true per-slot context size when llama-server or an OpenAI-compatible
 * endpoint rejects a prompt with e.g. "exceeds the available context size (8192 tokens)".
 */
export function extractContextLimitFromError(errText: string): number | null {
  const patterns = [
    /available context size\s*\(?\s*(\d{3,8})\s*(?:tokens?)?\s*\)?/i,
    /context (?:window|length|size)(?: is| of)?\s*\(?\s*(\d{3,8})\s*(?:tokens?)?\s*\)?/i,
    /maximum context length is\s*(\d{3,8})/i,
    /\bn_ctx\s*[=:]\s*(\d{3,8})/i,
  ];
  for (const re of patterns) {
    const m = errText.match(re);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (Number.isFinite(val) && val >= 256 && val <= 2_097_152) {
        return val;
      }
    }
  }
  return null;
}

/**
 * Caps a single tool result proportionally to the active model's per-slot context window
 * so no single MCP, custom tool, skill, or file dump can overflow `n_ctx` before compaction runs.
 */
export function capToolOutputForContext(
  output: string | undefined,
  toolLabel: string,
  maxContextTokens: number
): string {
  if (!output) return '';
  // Allow ~28–32% of the slot's context window in characters (clamped between 3,200 and 24,000 chars)
  const maxChars = Math.min(24_000, Math.max(3_200, Math.floor(maxContextTokens * 0.9)));
  if (output.length <= maxChars) return output;
  const headChars = Math.floor(maxChars * 0.78);
  const tailChars = Math.max(400, maxChars - headChars - 220);
  const omitted = output.length - headChars - tailChars;
  return [
    output.slice(0, headChars),
    `\n... [${omitted.toLocaleString()} chars truncated from ${toolLabel} output to fit ${maxContextTokens.toLocaleString()}-token model context window — narrow your query or read specific line ranges] ...\n`,
    output.slice(-tailChars),
  ].join('');
}

function resolveShellCommandCwd(workspacePath: string, explicitCwd?: string): string {
  const wsRoot = resolveWorkspaceRoot(workspacePath);
  const raw = typeof explicitCwd === 'string' ? explicitCwd.trim() : '';
  if (!raw || raw === '.') return wsRoot;
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return path.resolve(os.homedir(), raw.slice(2));
  if (path.isAbsolute(raw)) return path.resolve(raw);
  return path.resolve(wsRoot, raw);
}

function runWorkspaceShellCommand(
  workspacePath: string,
  command: string,
  timeoutMs = 120_000,
  signal?: AbortSignal,
  explicitCwd?: string
): Promise<{ exitCode: number; output: string }> {
  const trimmedCmd = String(command || '').trim();
  if (!trimmedCmd) {
    return Promise.resolve({
      exitCode: 2,
      output: 'Error: run_command requires a non-empty shell command string.',
    });
  }
  const cwd = resolveShellCommandCwd(workspacePath, explicitCwd);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return Promise.resolve({
      exitCode: 1,
      output: `Error: working directory does not exist: ${cwd}`,
    });
  }
  const env = getEnrichedEnv();
  if (signal?.aborted) {
    return Promise.resolve({ exitCode: 130, output: '[Cancelled before execution]' });
  }
  const idleLimitMs = Math.max(10_000, Math.min(600_000, timeoutMs));
  const hardCeilingMs = Math.max(idleLimitMs, 600_000);
  return new Promise((resolve) => {
    const isPosix = process.platform !== 'win32';
    const shellBin = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
    const shellArgs = shellBin.endsWith('bash') ? ['-lc', trimmedCmd] : ['-c', trimmedCmd];
    const child = spawn(shellBin, shellArgs, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      shell: false,
      detached: isPosix,
    });

    let settled = false;
    let combined = '';
    const cap = 24000;
    const startedAt = Date.now();
    let idleTimer: NodeJS.Timeout | null = null;

    const killTree = (sig: NodeJS.Signals) => {
      if (isPosix && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // fall back to direct child kill
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };

    const terminateChild = () => {
      killTree('SIGTERM');
      const killFallback = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          killTree('SIGKILL');
        }
      }, 1500);
      killFallback.unref();
    };

    const finish = (result: { exitCode: number; output: string }) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const resetIdleTimer = () => {
      if (settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        terminateChild();
        finish({
          exitCode: 124,
          output: `${combined}\n[Timed out after ${Math.round(idleLimitMs / 1000)}s with no output — pass timeout_sec up to 600 if a longer silent command is expected]`.trim(),
        });
      }, idleLimitMs);
    };

    const append = (chunk: Buffer) => {
      resetIdleTimer();
      if (combined.length < cap) {
        combined += chunk.toString('utf8');
        if (combined.length > cap) {
          combined = `${combined.slice(0, cap)}\n... (output truncated)`;
        }
      }
    };

    const onAbort = () => {
      terminateChild();
      finish({ exitCode: 130, output: `${combined}\n[Cancelled by user]`.trim() });
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    resetIdleTimer();
    const hardTimer = setTimeout(() => {
      terminateChild();
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      finish({
        exitCode: 124,
        output: `${combined}\n[Timed out after ${elapsedSec}s hard limit]`.trim(),
      });
    }, hardCeilingMs);

    child.on('close', (code) => {
      finish({ exitCode: code ?? 0, output: combined.trim() || '(no output)' });
    });

    child.on('error', (err) => {
      finish({ exitCode: 1, output: err.message });
    });
  });
}

/**
 * Removes leaked special chat/EOS stop tokens emitted by non-PEG or custom GGUF templates
 * so they never clutter the user-facing response or break tool parsing.
 */
export function stripSpecialStopTokens(text: string): string {
  if (!text) return '';
  return text
    .replace(
      /<\|(?:im_end|im_start|eot_id|eom_id|endoftext|end|end_of_text|end_of_turn|turn|assistant|finetune_right_pad_id)\|>/gi,
      ''
    )
    .replace(/<\|start_header_id\|>[^<]*<\|end_header_id\|>/gi, '')
    .replace(/<turn\|>/gi, '')
    .replace(/<[|｜]end▁of▁sentence[|｜]>/gi, '')
    .replace(/<\/?end_of_turn>/gi, '')
    .replace(/<\/s>\s*$/g, '')
    .trim();
}

/**
 * Extracts leaked inline reasoning blocks (`<think>...</think>`, `<thought>...</thought>`,
 * `<reasoning>...</reasoning>`, Gemma `<|thought|>...<|end_thought|>` / `<|channel>thought...<channel|>`,
 * or unclosed thinking blocks truncated at `n_ctx`) from plain content when a non-PEG-native GGUF
 * template does not populate `delta.reasoning_content`.
 */
export function extractInlineReasoningTags(content: string): {
  reasoning: string;
  cleanedContent: string;
  hadUnclosedThink: boolean;
} {
  if (
    !content ||
    (!/<(?:think|thought|reasoning)\b/i.test(content) &&
      !content.includes('<|thought|>') &&
      !content.includes('<|channel>thought'))
  ) {
    return { reasoning: '', cleanedContent: content, hadUnclosedThink: false };
  }
  const chunks: string[] = [];
  let hadUnclosedThink = false;
  let cleaned = content.replace(
    /<(think|thought|reasoning)>([\s\S]*?)<\/\1>/gi,
    (_full, _tag: string, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed) chunks.push(trimmed);
      return '';
    }
  );
  // Gemma 4 style <|thought|>...<|end_thought|> and <|channel>thought\n...<channel|>
  cleaned = cleaned.replace(
    /<\|thought\|>([\s\S]*?)<\|end_thought\|>/gi,
    (_full, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed) chunks.push(trimmed);
      return '';
    }
  );
  cleaned = cleaned.replace(
    /<\|channel>thought\b\s*([\s\S]*?)<channel\|>/gi,
    (_full, inner: string) => {
      const trimmed = inner.trim();
      if (trimmed) chunks.push(trimmed);
      return '';
    }
  );
  // Handle unclosed <think> / <thought> / <reasoning> / <|thought|> / <|channel>thought (common when hitting finish_reason=length)
  const unclosedPatterns = [
    /<(think|thought|reasoning)>([\s\S]*)$/i,
    /<\|thought\|>([\s\S]*)$/i,
    /<\|channel>thought\b\s*([\s\S]*)$/i,
  ];
  for (const unclosedRe of unclosedPatterns) {
    const unclosedMatch = cleaned.match(unclosedRe);
    if (unclosedMatch) {
      hadUnclosedThink = true;
      const body = (unclosedMatch[2] ?? unclosedMatch[1] ?? '').trim();
      if (body) chunks.push(body);
      cleaned = cleaned.replace(unclosedRe, '');
    }
  }
  return {
    reasoning: chunks.join('\n\n'),
    cleanedContent: cleaned.trim(),
    hadUnclosedThink,
  };
}

/**
 * Escapes literal control characters (newlines, carriage returns, tabs) that local LLMs
 * occasionally emit unescaped inside double-quoted JSON string values.
 */
function escapeControlCharsInJsonStrings(src: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

/**
 * Resilient JSON argument parser for local models: handles double-encoded JSON strings,
 * stray markdown code fences, trailing commas, and unescaped literal newlines inside strings.
 */
export function tryParseToolArgsJson(
  rawText: string
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const attempt = (src: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } => {
    try {
      const parsed: unknown = JSON.parse(src);
      if (typeof parsed === 'string') {
        const inner = parsed.trim();
        if (inner.startsWith('{') && inner.endsWith('}')) {
          const innerParsed: unknown = JSON.parse(inner);
          if (innerParsed && typeof innerParsed === 'object' && !Array.isArray(innerParsed)) {
            return { ok: true, value: innerParsed as Record<string, unknown> };
          }
        }
        return { ok: false, error: 'Tool arguments decoded to a string instead of a JSON object.' };
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: parsed as Record<string, unknown> };
      }
      if (parsed === null || parsed === undefined) {
        return { ok: true, value: {} };
      }
      return { ok: false, error: 'Tool arguments must be a JSON object.' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
  };

  const trimmed = (rawText || '').trim();
  if (!trimmed) return { ok: true, value: {} };

  const direct = attempt(trimmed);
  if (direct.ok) return direct;

  // Strip accidental markdown fence wrapper and trailing commas before } or ]
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // First try escaping unescaped literal newlines/tabs inside JSON strings without mutating code contents
  const escapedCtrlDirect = escapeControlCharsInJsonStrings(unfenced);
  if (escapedCtrlDirect !== trimmed) {
    const second = attempt(escapedCtrlDirect);
    if (second.ok) return second;
  }

  // Next strip trailing commas outside quoted JSON strings (safe for code containing `,}` or `,]`)
  const strippedCommas = stripTrailingCommasOutsideJsonStrings(escapedCtrlDirect);
  if (strippedCommas !== escapedCtrlDirect) {
    const third = attempt(strippedCommas);
    if (third.ok) return third;
  }

  return direct;
}

/**
 * Strips trailing commas before `}` or `]` strictly outside JSON string literals
 * so code payloads containing `,}` or `,]` inside string arguments are never corrupted.
 */
function stripTrailingCommasOutsideJsonStrings(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j += 1;
      if (raw[j] === '}' || raw[j] === ']') {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Scans a balanced `{...}` or `[...]` block starting at `startIdx`, respecting
 * JSON double-quoted strings and Gemma `<|"|>` string delimiters so nested braces
 * or brackets inside code payloads never truncate tool arguments.
 */
function findBalancedBlockEnd(
  text: string,
  startIdx: number,
  openChar: '{' | '[',
  closeChar: '}' | ']'
): number {
  if (text[startIdx] !== openChar) return -1;
  let depth = 0;
  let inDoubleQuote = false;
  let inGemmaQuote = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i += 1) {
    if (inGemmaQuote) {
      if (text.startsWith('<|"|>', i)) {
        inGemmaQuote = false;
        i += 4;
      }
      continue;
    }
    const ch = text[i];
    if (inDoubleQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }
    if (text.startsWith('<|"|>', i)) {
      inGemmaQuote = true;
      i += 4;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export interface AccumulatedToolCall {
  id: string;
  name: string;
  argsText: string;
  hasExplicitId?: boolean;
}

/**
 * Safely accumulates OpenAI streaming `tool_calls` deltas across heterogeneous backends
 * (llama-server, OpenAI, Gemini, Anthropic proxy, Ollama, OpenRouter):
 * - Prevents colliding multiple tool calls when `index` is omitted or reused with a new `id`.
 * - Avoids duplicating `function.name` when a server repeats the full name on every chunk.
 * - Handles object-typed `function.arguments` without stringifying to "[object Object]".
 */
export function accumulateStreamToolCallDeltas(
  tcAccum: Map<number, AccumulatedToolCall>,
  deltas: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: unknown };
  }>,
  idFactory: () => string = () => makeId('tc')
): string {
  let latestToolName = '';
  for (let pos = 0; pos < deltas.length; pos += 1) {
    const tc = deltas[pos];
    const incomingId = typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : '';
    let slotIdx: number;

    if (typeof tc.index === 'number' && Number.isInteger(tc.index) && tc.index >= 0) {
      slotIdx = tc.index;
      const existingAtIdx = tcAccum.get(slotIdx);
      if (
        existingAtIdx &&
        incomingId &&
        existingAtIdx.hasExplicitId &&
        existingAtIdx.id !== incomingId &&
        existingAtIdx.name
      ) {
        // Server emitted a distinct tool call reusing index 0 — place it in a fresh slot
        let matchedKey: number | null = null;
        for (const [k, v] of tcAccum.entries()) {
          if (v.id === incomingId) {
            matchedKey = k;
            break;
          }
        }
        slotIdx = matchedKey !== null ? matchedKey : tcAccum.size;
      }
    } else if (incomingId) {
      let matchedKey: number | null = null;
      for (const [k, v] of tcAccum.entries()) {
        if (v.id === incomingId) {
          matchedKey = k;
          break;
        }
      }
      slotIdx = matchedKey !== null ? matchedKey : tcAccum.size;
    } else {
      slotIdx = tcAccum.has(pos) ? pos : tcAccum.size > 0 && deltas.length === 1 ? tcAccum.size - 1 : pos;
    }

    const curr: AccumulatedToolCall = tcAccum.get(slotIdx) || {
      id: incomingId || idFactory(),
      name: '',
      argsText: '',
      hasExplicitId: Boolean(incomingId),
    };
    if (incomingId) {
      curr.id = incomingId;
      curr.hasExplicitId = true;
    }
    if (typeof tc.function?.name === 'string' && tc.function.name.length > 0) {
      const incomingName = tc.function.name;
      if (!curr.name) {
        curr.name = incomingName;
      } else if (curr.name !== incomingName) {
        curr.name += incomingName;
      }
    }
    const rawArgs = tc.function?.arguments;
    if (typeof rawArgs === 'string' && rawArgs.length > 0) {
      curr.argsText += rawArgs;
    } else if (rawArgs && typeof rawArgs === 'object') {
      curr.argsText = JSON.stringify(rawArgs);
    }
    tcAccum.set(slotIdx, curr);
    if (curr.name) latestToolName = curr.name;
  }
  return latestToolName;
}

function parseXmlParametersBlock(body: string): Record<string, unknown> | null {
  const params: Record<string, unknown> = {};
  let found = 0;
  const paramRe = /<parameter=([a-zA-Z0-9_.:-]+)>([\s\S]*?)<\/parameter>/gi;
  let m: RegExpExecArray | null;
  while ((m = paramRe.exec(body)) !== null) {
    found += 1;
    const key = m[1].trim();
    const rawVal = m[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    const trimmedVal = rawVal.trim();
    if (trimmedVal === 'true') params[key] = true;
    else if (trimmedVal === 'false') params[key] = false;
    else if (/^-?\d+(?:\.\d+)?$/.test(trimmedVal) && trimmedVal.length <= 15) {
      params[key] = Number(trimmedVal);
    } else if (
      (trimmedVal.startsWith('{') && trimmedVal.endsWith('}')) ||
      (trimmedVal.startsWith('[') && trimmedVal.endsWith(']'))
    ) {
      try {
        params[key] = JSON.parse(trimmedVal);
      } catch {
        params[key] = rawVal;
      }
    } else {
      params[key] = rawVal;
    }
  }
  return found > 0 ? params : null;
}

const DEFAULT_KNOWN_FALLBACK_TOOL_NAMES = new Set([
  'list_files',
  'list_dir',
  'find_files',
  'glob',
  'read_file',
  'view_file',
  'view_image',
  'view_images',
  'inspect_image',
  'search_files',
  'grep',
  'check_installed',
  'repo_map',
  'find_symbol',
  'get_diagnostics',
  'manage_mcp',
  'write_file',
  'patch_file',
  'edit_file',
  'run_command',
  'bash',
  'shell',
  'execute_command',
  'terminal',
  'use_skill',
  'update_task_list',
  'save_implementation_plan',
  'save_walkthrough',
  'ask_question',
  'post_message',
  'read_board',
  'swarm_wait',
  'swarm_status',
  'swarm_merge',
  'swarm_add_member',
  'swarm_create_channel',
]);

function parseLooseObjectArgs(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const strict = tryParseToolArgsJson(trimmed);
  if (strict.ok) return strict.value;
  // Support Gemma-style unquoted keys & <|"|> string delimiters: {command:<|"|>ls -la<|"|>, timeout_sec:30}
  let normalized = '';
  let inGemma = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.startsWith('<|"|>', i)) {
      inGemma = !inGemma;
      normalized += '"';
      i += 4;
      continue;
    }
    const ch = trimmed[i];
    if (inGemma) {
      if (ch === '\\') normalized += '\\\\';
      else if (ch === '"') normalized += '\\"';
      else if (ch === '\n') normalized += '\\n';
      else if (ch === '\r') normalized += '\\r';
      else if (ch === '\t') normalized += '\\t';
      else normalized += ch;
    } else {
      normalized += ch;
    }
  }
  // Quote unquoted object keys only outside string literals
  let quotedKeys = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inStr) {
      quotedKeys += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      quotedKeys += ch;
      continue;
    }
    if (ch === '{' || ch === ',') {
      quotedKeys += ch;
      const rest = normalized.slice(i + 1);
      const m = rest.match(/^(\s*)([a-zA-Z_][a-zA-Z0-9_-]*)(\s*:)/);
      if (m) {
        quotedKeys += `${m[1]}"${m[2]}"${m[3]}`;
        i += m[0].length;
      }
      continue;
    }
    quotedKeys += ch;
  }
  const second = tryParseToolArgsJson(stripTrailingCommasOutsideJsonStrings(quotedKeys));
  return second.ok ? second.value : null;
}

function parseInvokeParametersXml(body: string): Record<string, unknown> | null {
  const params: Record<string, unknown> = {};
  let found = 0;
  const rx = /<parameter\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(body)) !== null) {
    const key = m[1].trim();
    const rawVal = m[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    if (!key) continue;
    found += 1;
    const trimmed = rawVal.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
      trimmed === 'true' ||
      trimmed === 'false' ||
      /^-?\d+(?:\.\d+)?$/.test(trimmed)
    ) {
      try {
        params[key] = JSON.parse(trimmed);
        continue;
      } catch {
        // fall back to string
      }
    }
    params[key] = rawVal;
  }
  return found > 0 ? params : null;
}

/**
 * Fallback parser for local GGUF models (Qwen3/Qwen3-Coder, Gemma 3/4, Llama 3/4, Hermes,
 * Mistral, DeepSeek, and custom non-PEG-native fine-tunes) that emit XML/JSON/tag tool calls
 * in assistant text content when llama-server chat templates do not extract delta.tool_calls.
 */
export function extractFallbackTextToolCalls(
  content: string,
  allowedToolNames?: ReadonlySet<string>
): {
  calls: Array<{ id: string; name: string; argsText: string }>;
  cleanedContent: string;
} {
  if (!content) {
    return { calls: [], cleanedContent: content };
  }
  const hasExplicitTag =
    content.includes('<tool_call') ||
    content.includes('[TOOL_CALLS]') ||
    content.includes('<function=') ||
    content.includes('<|tool_call_start|>') ||
    content.includes('<|call:') ||
    content.includes('<call:') ||
    content.includes('<invoke ') ||
    content.includes('tool▁call▁begin') ||
    content.includes('```tool_call') ||
    content.includes('```tool_code');

  const hasPotentialJsonCall =
    content.includes('```json') ||
    (content.trim().startsWith('{') && content.trim().endsWith('}')) ||
    (content.trim().startsWith('[') && content.trim().endsWith(']'));

  if (!hasExplicitTag && !hasPotentialJsonCall) {
    return { calls: [], cleanedContent: content };
  }

  const calls: Array<{ id: string; name: string; argsText: string }> = [];
  let cleaned = content;

  const isKnownToolName = (name: string): boolean => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const snake = toSnakeToolName(trimmed);
    if (allowedToolNames && allowedToolNames.size > 0) {
      if (allowedToolNames.has(trimmed) || allowedToolNames.has(snake)) return true;
    }
    return DEFAULT_KNOWN_FALLBACK_TOOL_NAMES.has(snake) || trimmed.startsWith('mcp__');
  };

  const pushParsed = (obj: unknown, requireKnownToolName = false) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    const rec = obj as Record<string, unknown>;
    const fnObj =
      rec.function && typeof rec.function === 'object' && !Array.isArray(rec.function)
        ? (rec.function as Record<string, unknown>)
        : null;
    const rawName =
      typeof rec.name === 'string'
        ? rec.name.trim()
        : typeof rec.tool === 'string'
          ? rec.tool.trim()
          : typeof rec.tool_name === 'string'
            ? rec.tool_name.trim()
            : typeof fnObj?.name === 'string'
              ? fnObj.name.trim()
              : '';
    if (!rawName || rawName.length > 120) return;
    if (requireKnownToolName && !isKnownToolName(rawName)) return;
    const rawArgs =
      rec.arguments ??
      fnObj?.arguments ??
      rec.parameters ??
      rec.params ??
      rec.args ??
      rec.input;
    if (requireKnownToolName && rawArgs === undefined) return;
    const argsText =
      typeof rawArgs === 'string'
        ? rawArgs.trim() || '{}'
        : JSON.stringify(rawArgs && typeof rawArgs === 'object' ? rawArgs : {});
    calls.push({ id: makeId('tc'), name: rawName, argsText });
  };

  const tryParseJsonBlock = (raw: string, requireKnownToolName = false): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const candidates = [
      trimmed,
      escapeControlCharsInJsonStrings(trimmed),
      stripTrailingCommasOutsideJsonStrings(escapeControlCharsInJsonStrings(trimmed)),
    ];
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        const before = calls.length;
        if (Array.isArray(parsed)) {
          for (const item of parsed) pushParsed(item, requireKnownToolName);
        } else {
          pushParsed(parsed, requireKnownToolName);
        }
        return calls.length > before;
      } catch {
        // try next repair pass
      }
    }
    return false;
  };

  // 1. <tool_call>...</tool_call> (supports JSON and Qwen3-Coder <function=name><parameter=k>v</parameter></function>)
  cleaned = cleaned.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner: string) => {
    if (tryParseJsonBlock(inner)) return '';
    const fnMatch = inner.match(/<function=([a-zA-Z0-9_.:/-]+)>([\s\S]*?)<\/function>/i);
    if (fnMatch) {
      const fnName = fnMatch[1].trim();
      const fnBody = fnMatch[2].trim();
      const xmlParams = parseXmlParametersBlock(fnBody);
      if (xmlParams) {
        pushParsed({ name: fnName, arguments: xmlParams });
        return '';
      }
      const jsonArgs = tryParseToolArgsJson(fnBody);
      if (jsonArgs.ok) {
        pushParsed({ name: fnName, arguments: jsonArgs.value });
        return '';
      }
    }
    return full;
  });

  // 1b. Unclosed trailing <tool_call>...</tool_call> truncated by a stop token
  cleaned = cleaned.replace(/<tool_call>\s*(\{[\s\S]*\})\s*$/i, (full, inner: string) => {
    return tryParseJsonBlock(inner) ? '' : full;
  });

  // 2. ```tool_call ... ``` or ```tool_code ... ``` fenced blocks
  cleaned = cleaned.replace(/```(?:tool_call|tool_code)\s*\n([\s\S]*?)```/gi, (full, inner: string) => {
    return tryParseJsonBlock(inner) ? '' : full;
  });

  // 3. <|tool_call_start|>...<|tool_call_end|>
  cleaned = cleaned.replace(
    /<\|tool_call_start\|>\s*([\s\S]*?)\s*<\|tool_call_end\|>/gi,
    (full, inner: string) => (tryParseJsonBlock(inner) ? '' : full)
  );

  // 4. [TOOL_CALLS] [...] (balanced bracket scan so `]` inside code payloads never truncates)
  if (cleaned.includes('[TOOL_CALLS]')) {
    let out = '';
    let cursor = 0;
    while (cursor < cleaned.length) {
      const idx = cleaned.indexOf('[TOOL_CALLS]', cursor);
      if (idx === -1) {
        out += cleaned.slice(cursor);
        break;
      }
      let arrStart = idx + '[TOOL_CALLS]'.length;
      while (arrStart < cleaned.length && /\s/.test(cleaned[arrStart])) arrStart += 1;
      const arrEnd =
        arrStart < cleaned.length && cleaned[arrStart] === '['
          ? findBalancedBlockEnd(cleaned, arrStart, '[', ']')
          : -1;
      if (arrEnd !== -1 && tryParseJsonBlock(cleaned.slice(arrStart, arrEnd + 1))) {
        out += cleaned.slice(cursor, idx);
        cursor = arrEnd + 1;
      } else {
        out += cleaned.slice(cursor, idx + '[TOOL_CALLS]'.length);
        cursor = idx + '[TOOL_CALLS]'.length;
      }
    }
    cleaned = out;
  }

  // 5. Gemma 3 / Gemma 4 native call syntax: <|call:name{...}|> or <call:name{...}>
  //    Uses balanced brace scanning so `}` inside code payloads never truncates.
  if (cleaned.includes('<|call:') || cleaned.includes('<call:')) {
    const startRe = /<\|?call:([a-zA-Z0-9_.:/-]+)\s*(?=\{)/gi;
    let out = '';
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = startRe.exec(cleaned)) !== null) {
      const matchStart = match.index;
      if (matchStart < cursor) continue;
      const braceStart = matchStart + match[0].length;
      const braceEnd = findBalancedBlockEnd(cleaned, braceStart, '{', '}');
      if (braceEnd === -1) continue;
      const tail = cleaned.slice(braceEnd + 1);
      const closeMatch = tail.match(/^\s*\|?>/);
      if (!closeMatch) continue;
      const fullEnd = braceEnd + 1 + closeMatch[0].length;
      const body = cleaned.slice(braceStart, braceEnd + 1);
      const parsedArgs = parseLooseObjectArgs(body);
      if (parsedArgs) {
        pushParsed({ name: match[1].trim(), arguments: parsedArgs });
        out += cleaned.slice(cursor, matchStart);
        cursor = fullEnd;
        startRe.lastIndex = fullEnd;
      }
    }
    out += cleaned.slice(cursor);
    cleaned = out;
  }

  // 6. DeepSeek R1/V3 tool call tags
  cleaned = cleaned.replace(
    /<[|｜]tool▁call▁begin[|｜]>[^<]*?<[|｜]tool▁sep[|｜]>([a-zA-Z0-9_.:/-]+)\s*(?:```json\s*)?([\s\S]*?)(?:```)?\s*<[|｜]tool▁call▁end[|｜]>/gi,
    (full, name: string, body: string) => {
      const parsedArgs = parseLooseObjectArgs(body);
      if (parsedArgs) {
        pushParsed({ name: name.trim(), arguments: parsedArgs });
        return '';
      }
      return full;
    }
  );

  // 7. XML <invoke name="tool_name"><parameter name="k">v</parameter></invoke>
  cleaned = cleaned.replace(
    /<invoke\s+name=["']([a-zA-Z0-9_.:/-]+)["']\s*>([\s\S]*?)<\/invoke>/gi,
    (full, name: string, body: string) => {
      const xmlParams = parseInvokeParametersXml(body) || parseXmlParametersBlock(body);
      if (xmlParams) {
        pushParsed({ name: name.trim(), arguments: xmlParams });
        return '';
      }
      const parsedArgs = parseLooseObjectArgs(body);
      if (parsedArgs) {
        pushParsed({ name: name.trim(), arguments: parsedArgs });
        return '';
      }
      return full;
    }
  );

  // 8. Standalone <function=name>...</function> (JSON or XML <parameter=...>)
  cleaned = cleaned.replace(
    /<function=([a-zA-Z0-9_.:/-]+)>([\s\S]*?)<\/function>/gi,
    (full, name: string, body: string) => {
      const trimmed = body.trim();
      const xmlParams = parseXmlParametersBlock(trimmed);
      if (xmlParams) {
        pushParsed({ name, arguments: xmlParams });
        return '';
      }
      const parsed = tryParseToolArgsJson(trimmed);
      if (parsed.ok) {
        pushParsed({ name, arguments: parsed.value });
        return '';
      }
      return full;
    }
  );

  // 9. Strict tool-name-verified ```json { "name": "run_command", "arguments": {...} } ``` fallback
  if (calls.length === 0 && cleaned.includes('```json')) {
    cleaned = cleaned.replace(/```json\s*\n([\s\S]*?)```/gi, (full, inner: string) => {
      return tryParseJsonBlock(inner, true) ? '' : full;
    });
  }

  // 10. Bare top-level JSON tool call object (only when the entire reply is a JSON tool call for a known tool)
  if (calls.length === 0) {
    const trimmed = cleaned.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      if (tryParseJsonBlock(trimmed, true)) {
        cleaned = '';
      }
    }
  }

  return { calls, cleanedContent: cleaned.trim() };
}

export interface UnbackedActionDetection {
  reason: 'phantom_claim' | 'stalled_intent' | 'narrated_shell' | 'narrated_code' | 'manual_tool_skipped';
  detail: string;
}

export interface ManualToolDirective {
  kind: 'tool' | 'init';
  toolName?: string;
}

const MANUAL_TOOL_HEADER_RX = /^\s*\[Manual Tool Call:\s*`([^`]+)`\]/i;
const MANUAL_TOOL_INVOKE_RX = /^\s*Invoke the `([^`]+)` tool\b/i;
const MANUAL_INIT_HEADER_RX = /^\s*\[Manual Slash Command:\s*\/init\]/i;

export function parseManualToolDirective(userPrompt: string): ManualToolDirective | null {
  const trimmed = (userPrompt || '').trim();
  if (!trimmed) return null;
  if (MANUAL_INIT_HEADER_RX.test(trimmed)) {
    return { kind: 'init', toolName: 'write_file' };
  }
  const headerMatch = MANUAL_TOOL_HEADER_RX.exec(trimmed);
  if (headerMatch?.[1]) {
    const raw = headerMatch[1].trim();
    return {
      kind: 'tool',
      toolName: raw.startsWith('mcp__') ? raw : toSchemaToolName(raw) || raw,
    };
  }
  const invokeMatch = MANUAL_TOOL_INVOKE_RX.exec(trimmed);
  if (invokeMatch?.[1]) {
    const raw = invokeMatch[1].trim();
    return {
      kind: 'tool',
      toolName: raw.startsWith('mcp__') ? raw : toSchemaToolName(raw) || raw,
    };
  }
  return null;
}

export function resolveWorkspaceForManualAction(
  session: Pick<AgentSession, 'workspacePath' | 'messages'> | null | undefined,
  activeWorkspace: string,
  requestedWorkspace?: string | null
): { workspacePath: string; shouldRebindSession: boolean } {
  const explicit = (requestedWorkspace || '').trim();
  const active = (activeWorkspace || '').trim();
  const sessWs = (session?.workspacePath || '').trim();
  const isEmptySession = Boolean(session && session.messages.length === 0);

  if (explicit) {
    return {
      workspacePath: explicit,
      shouldRebindSession: Boolean(
        session && isEmptySession && normalizeWorkspaceKey(sessWs) !== normalizeWorkspaceKey(explicit)
      ),
    };
  }

  if (session && isEmptySession && active && normalizeWorkspaceKey(sessWs) !== normalizeWorkspaceKey(active)) {
    return {
      workspacePath: active,
      shouldRebindSession: true,
    };
  }

  return {
    workspacePath: sessWs || active,
    shouldRebindSession: false,
  };
}

const NEGATIVE_CLAIM_PREFIX_RX =
  /\b(?:haven't|have not|did not|didn't|cannot|can't|could not|couldn't|unable to|wasn't able to|not yet|won't|will not|don't|do not|would need to|if i)\s+(?:actually\s+)?$/i;

const MUTATION_CLAIM_RX =
  /\b(?:i(?:'ve| have)?|just)\s+(?:successfully\s+)?(?:ran|executed|moved|copied|deleted|removed|installed|uninstalled|restarted|started|stopped|killed|built|compiled|created|wrote|written|edited|modified|updated|patched|fixed|changed|configured|applied|migrated|synced|committed|pushed|pulled)\b/i;

const COMPLETION_CLAIM_RX =
  /\b(?:done[!.]|all set[!.]|successfully)\s+(?:i(?:'ve| have)?\s+)?(?:moved|installed|created|updated|edited|fixed|ran|executed|built|compiled|deleted|removed|restarted|copied|configured|patched)\b/i;

const INSPECTION_CLAIM_RX =
  /\b(?:i(?:'ve| have)?|just)\s+(?:checked|inspected|verified|searched|listed|examined|scanned|looked at|read)\s+(?:the|your|this|these|all|current)\s+(?:files?|directory|directories|folder|folders|system|machine|computer|gpu|logs?|config|status|packages?|services?|processes?|repo|repository|codebase|workspace|setup)\b/i;

const STALLED_INTENT_RX =
  /^(?:let me|i(?:'ll| will| am going to|'m going to)|now\s+(?:let(?:'s| me)|i(?:'ll| will))|first,?\s*(?:let me|i(?:'ll| will))|next,?\s*(?:let me|i(?:'ll| will))|going to)\s+(?:first\s+)?(?:check|inspect|run|execute|list|look|read|search|find|open|move|copy|edit|update|patch|write|create|fix|install|build|test|verify|examine|investigate|start by|re-?run)\b/i;

const USER_WANTS_EXPLANATION_ONLY_RX =
  /^\s*(?:how do i|how can i|how to|what command|which command|show me (?:a |the |an )?(?:command|example|snippet|code)|give me (?:a |an )?(?:example|snippet)|write (?:a |an )?example|explain|can you explain|why does|don't (?:run|edit|modify|change)|do not (?:run|edit|modify|change)|just (?:tell|show) me|without (?:editing|modifying|changing|running))\b/i;

const USER_ACTION_VERB_RX =
  /\b(?:run|execute|check|inspect|verify|fix|install|uninstall|move|copy|delete|remove|create|write|edit|update|patch|build|compile|rebuild|restart|start|stop|kill|clean|cleanup|list|find|search|configure|set up|setup|test|debug|diagnose|migrate|sync|apply|do it|go ahead|make sure|ensure)\b/i;

const USER_EDIT_INTENT_RX =
  /\b(?:fix|edit|update|patch|modify|change|refactor|implement|add|remove|delete|replace|rewrite|create|write|build|make|wire|integrate|migrate|convert|port|upgrade|clean ?up|apply|rectify|resolve|save|set|enable|disable|rename|move|put)\b/i;

const SHELL_FENCE_RX = /```(?:bash|sh|shell|zsh)\s*\n([\s\S]+?)```/i;

const NON_CODE_FENCE_LANGS = new Set([
  'bash',
  'sh',
  'shell',
  'zsh',
  'console',
  'output',
  'text',
  'txt',
  'plaintext',
  'log',
]);

const CODE_DUMP_PROSE_RX =
  /\b(?:here(?:'s| is) the (?:updated|modified|fixed|new|full|complete|corrected|revised) (?:code|file|implementation|version|snippet|function|component|config|script)|here(?:'s| is) the fix|replace (?:it|this|the|lines?|that|your)[\s\S]{0,60}\bwith\b|change (?:it|this|the|lines?)[\s\S]{0,60}\bto\b|update [^\n]{1,60} (?:to|with):|add (?:this|the following) to\b|paste (?:this|the following) into\b|you can (?:update|change|replace|edit|modify|add|paste|save))\b/i;

const EXPLAINS_WHY_NOT_RUN_RX =
  /\b(?:sudo|root password|interactive password|requires interactive|cannot run|can't run|cannot edit|can't edit|read-only|plan mode|switch to build|permission denied|denied by user)\b/i;

function hasDumpedCodeBlock(assistantText: string, proseOnly: string): boolean {
  const fenceRe = /```([a-zA-Z0-9_+#.-]*)\s*\n([\s\S]*?)```/g;
  const hasCodeDumpProse = CODE_DUMP_PROSE_RX.test(proseOnly);
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(assistantText)) !== null) {
    const lang = (match[1] || '').trim().toLowerCase();
    const body = (match[2] || '').trim();
    if (!body) continue;
    if (lang && NON_CODE_FENCE_LANGS.has(lang)) continue;
    if (lang === 'diff' || lang === 'patch') return true;
    const nonEmptyLines = body.split('\n').filter((l) => l.trim().length > 0).length;
    if (nonEmptyLines >= 4 || body.length >= 140) return true;
    if (hasCodeDumpProse && nonEmptyLines >= 1) return true;
  }
  return false;
}

/**
 * Detects when a Build-mode model finishes a turn without executing the required tools:
 * 1) hallucinating that it already ran commands / modified / checked the computer (`phantom_claim`),
 * 2) announcing "Let me run / check..." and stopping without calling any tool (`stalled_intent`),
 * 3) pasting bash commands for an action request instead of invoking `run_command` (`narrated_shell`), or
 * 4) dumping code blocks / diffs into chat instead of editing files with `patch_file` / `write_file` (`narrated_code`).
 */
const USER_FOLLOWUP_STATUS_OR_QUESTION_RX =
  /^\s*(?:what did you|what have you|did you|have you|can you summarize|summarize|recap|tell me what|which files? did you|why did you|what was changed|what changed|where did you)\b/i;

const POLITE_CLOSING_OFFER_RX =
  /\b(?:let me know if|if you(?:'d| would)? like me to|feel free to|want me to|should i proceed|ready when you are|happy to help)\b/i;

export function detectUnbackedActionResponse(params: {
  userPrompt: string;
  assistantText: string;
  mode: AgentMode;
  hasShellTool: boolean;
  hasEditTools?: boolean;
  hasAnyTools?: boolean;
  turnToolCallsExecuted: number;
  turnMutatingOrShellCalls: number;
  turnEditedFiles?: boolean;
  hasPriorSessionToolCalls?: boolean;
  hasPriorSessionMutations?: boolean;
}): UnbackedActionDetection | null {
  const text = params.assistantText.trim();
  const proseOnly = text.replace(/```[\s\S]*?```/g, ' ').trim();

  // 0. Explicit manual tool / slash command invocation (e.g. /read_file, /list_files, /run_command, /init):
  // If the user explicitly invoked a tool or /init, the agent MUST actually invoke it instead of replying in prose.
  const manualDirective = parseManualToolDirective(params.userPrompt);
  const hasAnyTools =
    params.hasAnyTools ?? (params.hasShellTool || Boolean(params.hasEditTools) || params.mode === 'plan');
  if (manualDirective && hasAnyTools && !EXPLAINS_WHY_NOT_RUN_RX.test(proseOnly)) {
    if (params.turnToolCallsExecuted === 0) {
      return {
        reason: 'manual_tool_skipped',
        detail:
          manualDirective.kind === 'init'
            ? 'User invoked /init to inspect the current workspace and create/update AGENTS.md, but the model ran zero tools.'
            : `User explicitly invoked tool \`${manualDirective.toolName}\`, but the model ran zero tools.`,
      };
    }
    if (
      manualDirective.kind === 'init' &&
      params.mode === 'build' &&
      (params.hasEditTools ?? params.hasShellTool) &&
      !params.turnEditedFiles
    ) {
      return {
        reason: 'manual_tool_skipped',
        detail:
          'User invoked /init to create/update AGENTS.md in the active workspace, but no write_file or patch_file call was executed.',
      };
    }
  }

  if (params.mode !== 'build' || (!params.hasShellTool && !params.hasEditTools)) return null;
  if (!text) return null;

  // If the user is asking a follow-up question about work already performed in earlier turns
  // (e.g. "what did you change?" / "did you fix server.ts?"), do not force the agent to re-run it.
  const isFollowUpAboutPriorWork =
    USER_FOLLOWUP_STATUS_OR_QUESTION_RX.test(params.userPrompt) &&
    Boolean(params.hasPriorSessionMutations || params.hasPriorSessionToolCalls);

  const matchesUnnegated = (rx: RegExp, source: string): RegExpExecArray | null => {
    const match = rx.exec(source);
    if (!match) return null;
    const prefix = source.slice(Math.max(0, match.index - 40), match.index);
    if (NEGATIVE_CLAIM_PREFIX_RX.test(prefix)) return null;
    return match;
  };

  // 1. Phantom completion / action claim without any mutating or shell tool actually running
  if (params.turnMutatingOrShellCalls === 0 && !isFollowUpAboutPriorWork) {
    const mutHit =
      matchesUnnegated(MUTATION_CLAIM_RX, proseOnly) ||
      matchesUnnegated(COMPLETION_CLAIM_RX, proseOnly);
    if (mutHit) {
      return {
        reason: 'phantom_claim',
        detail: `Model claimed "${mutHit[0]}" without running any shell or file-editing tool.`,
      };
    }
  }

  if (params.turnToolCallsExecuted === 0 && !isFollowUpAboutPriorWork) {
    const inspectHit = matchesUnnegated(INSPECTION_CLAIM_RX, proseOnly);
    if (inspectHit) {
      return {
        reason: 'phantom_claim',
        detail: `Model claimed "${inspectHit[0]}" without invoking any inspection tool.`,
      };
    }
  }

  // 2. Stalled future-intent announcement ("Let me check..." / "I'll run..." with no tool call)
  // Ignore polite closing offers ("Let me know if you want me to...") and completed turns that
  // already ran mutating tools unless the final line explicitly cuts off with ':' or '...'.
  const paragraphs = proseOnly
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const lastPara = paragraphs[paragraphs.length - 1] || '';
  const endsWithCutOff = lastPara.endsWith(':') || lastPara.endsWith('...') || lastPara.endsWith('…');
  if (
    lastPara.length > 0 &&
    lastPara.length <= 420 &&
    !POLITE_CLOSING_OFFER_RX.test(lastPara) &&
    STALLED_INTENT_RX.test(lastPara) &&
    (endsWithCutOff || (params.turnMutatingOrShellCalls === 0 && paragraphs.length <= 2))
  ) {
    return {
      reason: 'stalled_intent',
      detail: `Model announced "${lastPara.slice(0, 90)}" and stopped without calling a tool.`,
    };
  }

  // 3. Dumped code/diff blocks in chat instead of calling patch_file / write_file in Build mode
  const canEdit = params.hasEditTools ?? params.hasShellTool;
  const editedFiles = params.turnEditedFiles ?? false;
  if (
    canEdit &&
    !editedFiles &&
    !isFollowUpAboutPriorWork &&
    !USER_WANTS_EXPLANATION_ONLY_RX.test(params.userPrompt) &&
    USER_EDIT_INTENT_RX.test(params.userPrompt) &&
    !EXPLAINS_WHY_NOT_RUN_RX.test(proseOnly) &&
    hasDumpedCodeBlock(text, proseOnly)
  ) {
    return {
      reason: 'narrated_code',
      detail:
        'Model dumped code or diff blocks into the chat reply instead of editing the file on disk with patch_file or write_file.',
    };
  }

  // 4. Pasted bash commands instead of executing them when user requested an action in Build mode
  // Triggers both on 0 tool calls AND when the model only ran read-only tools without executing any command/edit
  if (
    params.hasShellTool &&
    params.turnMutatingOrShellCalls === 0 &&
    !isFollowUpAboutPriorWork &&
    !USER_WANTS_EXPLANATION_ONLY_RX.test(params.userPrompt) &&
    USER_ACTION_VERB_RX.test(params.userPrompt) &&
    SHELL_FENCE_RX.test(text) &&
    !EXPLAINS_WHY_NOT_RUN_RX.test(proseOnly)
  ) {
    return {
      reason: 'narrated_shell',
      detail: 'Model printed a bash command block instead of invoking run_command in Build mode.',
    };
  }

  return null;
}

export const MAX_AGENT_STEPS_PER_TURN = 40;
export const MAX_SWARM_STEPS_PER_TURN = 25;

export const READ_ONLY_CACHEABLE_TOOL_KEYS = new Set([
  'list-files',
  'find-files',
  'read-file',
  'search-files',
  'repo-map',
  'find-symbol',
  'check-installed',
  'view-image',
]);

export const MUTATING_TOOL_KEYS = new Set([
  'write-file',
  'patch-file',
  'run-command',
]);

export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeJsonValue(v);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeToolCallSignature(
  canonicalToolKey: string,
  parsedArgs: Record<string, unknown> | null,
  fallbackRawArgs = ''
): string {
  const key = normalizeUniversalName(canonicalToolKey, canonicalToolKey);
  if (parsedArgs && typeof parsedArgs === 'object') {
    return `${key}:${JSON.stringify(canonicalizeJsonValue(parsedArgs))}`;
  }
  return `${key}:${fallbackRawArgs.replace(/\s+/g, ' ').trim()}`;
}

export interface ToolLoopDetectionResult {
  action: 'allow' | 'warn' | 'stop';
  kind?: 'consecutive_identical' | 'cycle_2' | 'cycle_3' | 'repeated_signature';
  count: number;
  reason?: string;
}

/**
 * Detects repetitive tool-call loops across a turn:
 * - Consecutive identical batches (warn at 2, stop at 3)
 * - 2-step ping-pong cycles (A -> B -> A -> B)
 * - 3-step cycles (A -> B -> C -> A -> B -> C)
 * - Non-consecutive identical signature repetition (warn at 3, stop at 4)
 */
export function detectToolCallLoop(historyWithCurrent: string[]): ToolLoopDetectionResult {
  const n = historyWithCurrent.length;
  if (n === 0) return { action: 'allow', count: 0 };
  const current = historyWithCurrent[n - 1];
  if (!current) return { action: 'allow', count: 0 };

  let consecutiveCount = 1;
  for (let i = n - 2; i >= 0; i -= 1) {
    if (historyWithCurrent[i] === current) {
      consecutiveCount += 1;
    } else {
      break;
    }
  }

  let totalCount = 0;
  for (let i = 0; i < n; i += 1) {
    if (historyWithCurrent[i] === current) totalCount += 1;
  }

  if (consecutiveCount >= 3) {
    return {
      action: 'stop',
      kind: 'consecutive_identical',
      count: consecutiveCount,
      reason: `model called the exact same tool with identical arguments ${consecutiveCount} times in a row`,
    };
  }

  if (n >= 4) {
    const a = historyWithCurrent[n - 4];
    const b = historyWithCurrent[n - 3];
    if (a && b && a !== b && historyWithCurrent[n - 2] === a && historyWithCurrent[n - 1] === b) {
      return {
        action: 'stop',
        kind: 'cycle_2',
        count: 2,
        reason: 'model alternated between the same two identical tool calls twice in a row (A -> B -> A -> B)',
      };
    }
  }

  if (n >= 6) {
    const a = historyWithCurrent[n - 6];
    const b = historyWithCurrent[n - 5];
    const c = historyWithCurrent[n - 4];
    if (
      a &&
      b &&
      c &&
      !(a === b && b === c) &&
      historyWithCurrent[n - 3] === a &&
      historyWithCurrent[n - 2] === b &&
      historyWithCurrent[n - 1] === c
    ) {
      return {
        action: 'stop',
        kind: 'cycle_3',
        count: 2,
        reason: 'model repeated the same 3-step tool sequence twice in a row (A -> B -> C -> A -> B -> C)',
      };
    }
  }

  if (totalCount >= 4) {
    return {
      action: 'stop',
      kind: 'repeated_signature',
      count: totalCount,
      reason: `model repeated the exact same tool call ${totalCount} times during a single turn`,
    };
  }

  if (consecutiveCount === 2) {
    return {
      action: 'warn',
      kind: 'consecutive_identical',
      count: 2,
      reason: 'model repeated the exact same tool call twice in a row',
    };
  }

  if (totalCount === 3) {
    return {
      action: 'warn',
      kind: 'repeated_signature',
      count: 3,
      reason: 'model has called this exact tool 3 times during this turn',
    };
  }

  return { action: 'allow', count: consecutiveCount };
}

/**
 * Tracks completed read-only tool calls within a turn and invalidates whenever
 * any file mutation or shell/MCP/custom action runs. Prevents models from endlessly
 * re-reading unchanged files or re-running identical searches.
 */
export class TurnReadDeduplicator {
  private seen = new Map<string, { step: number; toolName: string }>();

  public isCacheable(canonicalKey: string): boolean {
    return READ_ONLY_CACHEABLE_TOOL_KEYS.has(canonicalKey);
  }

  public invalidateIfMutating(canonicalKey: string, sourceKind: ToolSourceKind): boolean {
    if (
      MUTATING_TOOL_KEYS.has(canonicalKey) ||
      sourceKind === 'mcp' ||
      sourceKind === 'custom'
    ) {
      if (this.seen.size > 0) {
        this.seen.clear();
        return true;
      }
    }
    return false;
  }

  public checkDuplicate(
    canonicalKey: string,
    signature: string
  ): { duplicate: true; priorStep: number; shortCircuitOutput: string } | { duplicate: false } {
    if (!this.isCacheable(canonicalKey)) return { duplicate: false };
    const hit = this.seen.get(signature);
    if (!hit) return { duplicate: false };
    return {
      duplicate: true,
      priorStep: hit.step,
      shortCircuitOutput:
        `[Already Executed at Step ${hit.step} — Unchanged] You already ran ${hit.toolName} with these exact arguments earlier in this turn and no workspace mutations have occurred since. ` +
        `Use the result already in your conversation history—do NOT repeat this call. Move on to editing, running a different check, or giving your final response now.`,
    };
  }

  public recordCompleted(
    canonicalKey: string,
    signature: string,
    step: number,
    toolName: string
  ): void {
    if (!this.isCacheable(canonicalKey)) return;
    this.seen.set(signature, { step, toolName });
  }
}

/**
 * Serializes an assistant message containing recorded tool calls back into structured
 * OpenAI tool_calls + role:"tool" pairs (or paired text <tool_call> + role:"user" results
 * when native tools are disabled), preserving exact tool history across turns and rebuilds.
 */
export function serializeToolCallsToLlmMessages(
  msg: AgentMessage,
  options: { nativeToolsDisabled: boolean; keepFullOutputs: boolean }
): Array<Record<string, unknown>> {
  const calls = msg.toolCalls || [];
  if (calls.length === 0) {
    return msg.content.trim() ? [{ role: 'assistant', content: msg.content }] : [];
  }

  const formatOutput = (tc: ToolCallRecord): string => {
    const raw = tc.output || (tc.status === 'completed' ? '(completed with no output)' : `(${tc.status})`);
    if (tc.prunedOutput) {
      return raw.slice(0, 260);
    }
    const maxLen = options.keepFullOutputs ? 6000 : 1200;
    return raw.length > maxLen ? `${raw.slice(0, maxLen)}\n...[truncated]` : raw;
  };

  const resolveSchemaToolName = (tc: ToolCallRecord): string => {
    if (tc.sourceKind === 'skill') return 'use_skill';
    if (tc.sourceKind === 'mcp') return tc.name;
    return tc.displayName || tc.name;
  };

  if (options.nativeToolsDisabled) {
    const textCallBlocks = calls
      .map((tc) => {
        const name = resolveSchemaToolName(tc);
        const safeArgsJson = JSON.stringify(tc.args || {});
        return `<tool_call>{"name":${JSON.stringify(name)},"arguments":${safeArgsJson}}</tool_call>`;
      })
      .join('\n');
    const resultsText = calls
      .map((tc) => `[Tool Result: ${resolveSchemaToolName(tc)} (${tc.status})]\n${formatOutput(tc)}`)
      .join('\n\n');
    return [
      {
        role: 'assistant',
        content: [msg.content.trim(), textCallBlocks].filter(Boolean).join('\n'),
      },
      {
        role: 'user',
        content: resultsText,
      },
    ];
  }

  const assistantEntry: Record<string, unknown> = {
    role: 'assistant',
    content: msg.content.trim() ? msg.content : null,
    tool_calls: calls.map((tc) => ({
      id: tc.id,
      type: 'function',
      function: {
        name: resolveSchemaToolName(tc),
        arguments: JSON.stringify(tc.args || {}),
      },
    })),
  };

  const toolEntries: Array<Record<string, unknown>> = calls.map((tc) => ({
    role: 'tool',
    tool_call_id: tc.id,
    content: formatOutput(tc),
  }));

  return [assistantEntry, ...toolEntries];
}

export class AgentOrchestrator extends EventEmitter {
  private config: HarnessConfig;
  private sessions = new Map<string, AgentSession>();
  private sessionAllowedPermissions = new Map<string, Set<string>>();
  private restoredKvBySession = new Map<string, string>();
  private pendingApprovals = new Map<string, ApprovalResolver>();
  private pendingQuestions = new Map<string, QuestionResolver>();
  private abortControllers = new Map<string, AbortController>();
  private lifecycle: LlamaLifecycleManager;
  private mcp: McpManager;
  private oauth?: OAuthManager;
  private localPort: number;
  private swarmDelegate: SwarmToolDelegate | null = null;

  // Model-aware VRAM-safe GPU semaphore: allows up to `-np` concurrent turns on the SAME loaded model,
  // while draining to 0 before swapping to a different local model alias.
  private gpuActiveModel: string | null = null;
  private gpuInFlight = 0;
  private gpuWaiters: Array<{ modelAlias: string; grant: () => void }> = [];

  constructor(
    lifecycle: LlamaLifecycleManager,
    mcp: McpManager,
    localPort: number,
    oauth?: OAuthManager
  ) {
    super();
    this.lifecycle = lifecycle;
    this.mcp = mcp;
    this.oauth = oauth;
    this.localPort = localPort;
    this.config = loadHarnessConfig();
    for (const s of listSessionsFromDisk()) {
      s.contextBudget = this.resolveContextBudget(s.modelAlias);
      this.sessions.set(s.id, s);
    }
  }

  public setSwarmDelegate(delegate: SwarmToolDelegate): void {
    this.swarmDelegate = delegate;
  }

  public getModelParallelSlots(modelAlias: string | null | undefined): number {
    const alias = (modelAlias || '').trim();
    if (!alias) return 1;
    const isRemote = Boolean(parseProviderModelAlias(alias));
    const model = isRemote ? null : this.lifecycle.getConfig().models[alias];
    return resolveModelParallelSlots({ isRemote, model });
  }

  public resolveContextBudget(modelAlias: string | null | undefined): SessionContextBudget {
    const autoCompactEnabled = this.config.autoCompact !== false;
    const alias = (modelAlias || '').trim();
    const isRemote = Boolean(alias && parseProviderModelAlias(alias));
    if (isRemote) {
      const remoteModel = this.oauth?.listConnectedProviderModels().find((m) => m.id === alias);
      return resolveSharedContextBudget({
        autoCompactEnabled,
        isRemote: true,
        remoteCtxSize: remoteModel?.ctxSize ?? null,
      });
    }
    const model = alias ? this.lifecycle.getConfig().models[alias] : undefined;
    const detected = alias
      ? this.lifecycle.getDetectedModelContext(alias)
      : { runtimeCtxSize: null, baseModelCtxSize: null };
    return resolveSharedContextBudget({
      autoCompactEnabled,
      isRemote: false,
      model,
      detected,
    });
  }

  private refreshSessionBudget(session: AgentSession): SessionContextBudget {
    const budget = this.resolveContextBudget(session.modelAlias);
    session.contextBudget = budget;
    return budget;
  }

  public refreshAllSessionBudgets(): void {
    for (const s of this.sessions.values()) {
      const prev = s.contextBudget;
      const next = this.resolveContextBudget(s.modelAlias);
      const changed =
        !prev ||
        prev.maxContextTokens !== next.maxContextTokens ||
        prev.autoCompactThresholdTokens !== next.autoCompactThresholdTokens ||
        prev.source !== next.source ||
        prev.autoCompactEnabled !== next.autoCompactEnabled;
      if (changed) {
        s.contextBudget = next;
        this.emit('session-update', s);
      }
    }
  }

  public getConfig(): HarnessConfig {
    return this.config;
  }

  public updateConfig(patch: Partial<HarnessConfig>): HarnessConfig {
    const next: HarnessConfig = {
      ...this.config,
      ...patch,
      workspacePrefs: patch.workspacePrefs
        ? { ...(this.config.workspacePrefs || {}), ...patch.workspacePrefs }
        : this.config.workspacePrefs,
    };
    if (patch.showReasoningStream !== undefined) {
      next.showReasoningStream = Boolean(patch.showReasoningStream);
    }
    if (patch.autoCompact !== undefined) {
      next.autoCompact = Boolean(patch.autoCompact);
    }
    if (patch.activeWorkspace) {
      const resolved = resolveWorkspaceRoot(patch.activeWorkspace);
      next.activeWorkspace = resolved;
      next.recentWorkspaces = [
        resolved,
        ...next.recentWorkspaces.filter((w) => w !== resolved),
      ].slice(0, 8);
    }
    this.config = saveHarnessConfig(next, {
      syncMcps: patch.mcpServers !== undefined,
      syncPlugins: patch.slashCommands !== undefined,
      syncDisabledTools: patch.disabledTools !== undefined,
      syncHooks: patch.hooks !== undefined,
    });
    if (patch.activeWorkspace) {
      const resolvedKey = normalizeWorkspaceKey(this.config.activeWorkspace);
      const lastId = this.config.workspacePrefs?.lastSessionId;
      const lastSession = lastId ? this.sessions.get(lastId) : undefined;
      if (
        lastSession &&
        lastSession.status === 'idle' &&
        lastSession.messages.length === 0 &&
        normalizeWorkspaceKey(lastSession.workspacePath) !== resolvedKey
      ) {
        lastSession.workspacePath = this.config.activeWorkspace;
        lastSession.updatedAt = Date.now();
        this.restoredKvBySession.delete(lastSession.id);
        this.refreshSessionBudget(lastSession);
        saveSessionToDisk(lastSession);
        this.emit('session-update', lastSession);
      }
    }
    if (patch.autoCompact !== undefined) {
      for (const s of this.sessions.values()) {
        this.refreshSessionBudget(s);
        this.emit('session-update', s);
      }
    }
    if (patch.mcpServers) {
      void this.mcp.syncServers(this.config.mcpServers);
    }
    if (this.config.terminalPolicy === 'turbo' && this.pendingQuestions.size > 0) {
      for (const questionId of Array.from(this.pendingQuestions.keys())) {
        this.resolveQuestion(questionId, { answers: [], skipped: true });
      }
    }
    this.emit('harness-config', this.config);
    return this.config;
  }

  public setMcpConnectedPersisted(serverId: string, connected: boolean): void {
    const current = new Set(this.config.connectedMcpIds || []);
    if (connected) {
      current.add(serverId);
    } else {
      current.delete(serverId);
    }
    this.updateConfig({ connectedMcpIds: Array.from(current) });
  }

  public syncActiveModelAlias(alias: string): void {
    const trimmed = alias.trim();
    if (!trimmed) return;
    const prevLast = this.config.workspacePrefs?.lastModelAlias;
    if (prevLast !== trimmed) {
      this.updateConfig({
        workspacePrefs: {
          ...(this.config.workspacePrefs || {}),
          lastModelAlias: trimmed,
        },
      });
    }
    // Sync the currently selected (or most recent) idle local session so switching models
    // immediately registers in Workspaces and allows seamless continuation.
    const preferredId = this.config.workspacePrefs?.lastSessionId;
    const candidate =
      (preferredId ? this.sessions.get(preferredId) : null) ||
      this.listSessions().find((s) => s.status !== 'running' && s.status !== 'queued');
    if (
      candidate &&
      candidate.status !== 'running' &&
      candidate.status !== 'queued' &&
      !parseProviderModelAlias(candidate.modelAlias || '') &&
      candidate.modelAlias !== trimmed
    ) {
      candidate.modelAlias = trimmed;
      candidate.error = null;
      candidate.updatedAt = Date.now();
      saveSessionToDisk(candidate);
      this.emit('session-update', candidate);
    }
  }

  public handleModelUnloaded(): void {
    // Gracefully pause any active local-model session before unloading so switching models never errors out
    for (const session of this.sessions.values()) {
      const isLocal = !parseProviderModelAlias(session.modelAlias || '');
      if (
        isLocal &&
        (session.status === 'running' ||
          session.status === 'queued' ||
          session.status === 'compacting' ||
          session.status === 'awaiting_approval' ||
          session.status === 'awaiting_question')
      ) {
        this.stopSession(session.id);
      }
    }
  }

  public rescanExtensions(): HarnessConfig {
    this.config = reloadExtensionsIntoConfig(this.config);
    void this.mcp.syncServers(this.config.mcpServers);
    this.emit('harness-config', this.config);
    return this.config;
  }

  public createCustomTool(params: {
    name: string;
    description: string;
    language: 'sh' | 'py' | 'js';
    code: string;
  }): HarnessConfig {
    createCustomToolScript(params);
    return this.rescanExtensions();
  }

  public deleteCustomTool(filePath: string): HarnessConfig {
    deleteCustomToolFile(filePath);
    return this.rescanExtensions();
  }

  public listSessions(): AgentSession[] {
    return Array.from(this.sessions.values())
      .map((s) => {
        this.refreshSessionBudget(s);
        return s;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public getSession(id: string): AgentSession | null {
    const s = this.sessions.get(id) || null;
    if (s) this.refreshSessionBudget(s);
    return s;
  }

  public listPendingApprovals(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map((r) => r.approval);
  }

  public listPendingQuestions(): PendingQuestion[] {
    return Array.from(this.pendingQuestions.values()).map((r) => r.question);
  }

  private resolvePersonaProfile(personaId: string | null | undefined): AgentProfile | null {
    if (!personaId) return null;
    const trimmed = personaId.trim();
    if (!trimmed || trimmed === 'build' || trimmed === 'plan') return null;
    return this.config.agents.find((a) => a.id === trimmed) || null;
  }

  public createSession(options?: {
    title?: string;
    workspacePath?: string;
    agentId?: string;
    mode?: AgentMode;
    personaId?: string | null;
    modelAlias?: string;
    swarmContext?: AgentSession['swarmContext'];
  }): AgentSession {
    const daemonCfg = this.lifecycle.getConfig();
    const prefs = this.config.workspacePrefs || {};
    const defaultModel =
      this.lifecycle.getStatus().activeAlias ||
      (prefs.lastModelAlias && (daemonCfg.models[prefs.lastModelAlias] || parseProviderModelAlias(prefs.lastModelAlias))
        ? prefs.lastModelAlias
        : '') ||
      Object.keys(daemonCfg.models)[0] ||
      '';

    const resolvedMode: AgentMode =
      options?.mode ||
      (options?.agentId === 'plan'
        ? 'plan'
        : options?.agentId === 'build'
          ? 'build'
          : prefs.lastMode || 'build');
    const coreAgentId: AgentMode = resolvedMode === 'plan' ? 'plan' : 'build';
    const modeAgent =
      this.config.agents.find((a) => a.id === coreAgentId) || this.config.agents[0];

    const rawPersonaId =
      options?.personaId !== undefined
        ? options.personaId
        : options?.agentId && options.agentId !== 'build' && options.agentId !== 'plan'
          ? options.agentId
          : options?.swarmContext
            ? null
            : prefs.lastPersonaId ?? null;
    const persona = this.resolvePersonaProfile(rawPersonaId);
    const workspacePath = resolveWorkspaceRoot(options?.workspacePath || this.config.activeWorkspace);

    const now = Date.now();
    const session: AgentSession = {
      id: makeId('ses'),
      title: options?.title?.trim() || 'New Session',
      workspacePath,
      agentId: coreAgentId,
      mode: resolvedMode,
      personaId: persona?.id ?? null,
      modelAlias: options?.modelAlias || persona?.modelAlias || modeAgent?.modelAlias || defaultModel,
      status: 'idle',
      messages: [],
      artifacts: {
        taskItems: [],
        planMarkdown: '',
        planUpdatedAt: null,
        walkthroughMarkdown: '',
        walkthroughUpdatedAt: null,
        comments: [],
      },
      tokenEstimate: 0,
      usage: {
        totalInputTokens: 0,
        totalOutputTokens: 0,
        contextTokens: 0,
        lastTurnInputTokens: 0,
        lastTurnOutputTokens: 0,
        exact: false,
      },
      contextBudget: undefined,
      touchedFiles: [],
      error: null,
      swarmContext: options?.swarmContext ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.refreshSessionBudget(session);

    this.sessions.set(session.id, session);
    saveSessionToDisk(session);
    if (!options?.swarmContext) {
      this.updateConfig({
        workspacePrefs: {
          ...prefs,
          lastSessionId: session.id,
          lastAgentId: session.agentId,
          lastMode: session.mode,
          lastPersonaId: session.personaId ?? null,
          lastModelAlias: session.modelAlias || prefs.lastModelAlias,
        },
      });
    }
    this.emit('session-update', session);
    if (this.config.hooks && this.config.hooks.some((h) => h.enabled && h.event === 'SessionStart')) {
      void runLifecycleHooks(this.config.hooks, {
        event: 'SessionStart',
        workspacePath: session.workspacePath,
        sessionId: session.id,
      }).catch((e) => this.lifecycle.addLog("warn", "agent", `Background task failed: ${e instanceof Error ? e.message : String(e)}`));
    }
    return session;
  }

  public updateSessionMeta(
    sessionId: string,
    patch: Partial<
      Pick<
        AgentSession,
        'title' | 'workspacePath' | 'agentId' | 'personaId' | 'mode' | 'modelAlias' | 'verification'
      >
    >
  ): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');

    if (patch.title !== undefined) session.title = patch.title.trim() || session.title;
    if (patch.workspacePath !== undefined && patch.workspacePath.trim()) {
      const resolved = resolveWorkspaceRoot(patch.workspacePath);
      if (
        normalizeWorkspaceKey(session.workspacePath) !== normalizeWorkspaceKey(resolved) &&
        session.messages.length === 0 &&
        session.status === 'idle'
      ) {
        session.workspacePath = resolved;
        this.restoredKvBySession.delete(session.id);
      }
    }

    // 1. Build / Plan mode updates ONLY affect mode & core agentId — never personaId
    if (patch.mode === 'build' || patch.mode === 'plan') {
      session.mode = patch.mode;
      session.agentId = patch.mode;
      const modeProfile = this.config.agents.find((a) => a.id === patch.mode);
      if (
        patch.modelAlias === undefined &&
        modeProfile?.modelAlias &&
        this.lifecycle.getConfig().models[modeProfile.modelAlias]
      ) {
        session.modelAlias = modeProfile.modelAlias;
      }
    } else if (patch.agentId === 'build' || patch.agentId === 'plan') {
      session.agentId = patch.agentId;
      session.mode = patch.agentId;
      const modeProfile = this.config.agents.find((a) => a.id === patch.agentId);
      if (
        patch.modelAlias === undefined &&
        modeProfile?.modelAlias &&
        this.lifecycle.getConfig().models[modeProfile.modelAlias]
      ) {
        session.modelAlias = modeProfile.modelAlias;
      }
    } else if (patch.agentId !== undefined && patch.personaId === undefined) {
      // Legacy fallback: non-core agentId selects a persona without overriding Build/Plan mode
      const legacyPersona = this.resolvePersonaProfile(patch.agentId);
      session.personaId = legacyPersona?.id ?? null;
    }

    // 2. Persona updates ONLY affect personaId (system-prompt refinement) — never Build/Plan mode
    if (patch.personaId !== undefined) {
      const persona = this.resolvePersonaProfile(patch.personaId);
      session.personaId = persona?.id ?? null;
      if (
        patch.modelAlias === undefined &&
        persona?.modelAlias &&
        this.lifecycle.getConfig().models[persona.modelAlias]
      ) {
        session.modelAlias = persona.modelAlias;
      }
    }

    if (patch.modelAlias !== undefined) {
      const switchedModel = patch.modelAlias !== session.modelAlias;
      session.modelAlias = patch.modelAlias;
      session.error = null;
      if (switchedModel) {
        // Token counts were measured by the previous model's tokenizer/context; re-estimate for the new model
        // so pre-turn auto-compaction decisions aren't driven by stale numbers.
        const est = estimateTokens(getActiveWindowSlice(session.messages).activeMessages);
        session.tokenEstimate = est;
        if (session.usage) session.usage = { ...session.usage, contextTokens: est, exact: false };
        this.restoredKvBySession.delete(session.id);
      }
    }

    if (patch.verification !== undefined) {
      if (patch.verification === null) {
        session.verification = null;
      } else {
        const prev = session.verification;
        session.verification = {
          enabled: Boolean(patch.verification.enabled),
          command: String(patch.verification.command || '').trim().slice(0, 400),
          maxAttempts: Math.max(
            1,
            Math.min(8, Number(patch.verification.maxAttempts ?? prev?.maxAttempts ?? 3) || 3)
          ),
          autoRewindOnExhausted: Boolean(
            patch.verification.autoRewindOnExhausted ?? prev?.autoRewindOnExhausted ?? false
          ),
          lastStatus: prev?.lastStatus || 'idle',
          lastRunAt: prev?.lastRunAt ?? null,
          lastOutput: prev?.lastOutput,
          attemptsUsed: prev?.attemptsUsed ?? 0,
        };
      }
    }

    this.refreshSessionBudget(session);
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.updateConfig({
      workspacePrefs: {
        ...(this.config.workspacePrefs || {}),
        lastSessionId: session.id,
        lastAgentId: session.agentId,
        lastMode: session.mode,
        lastPersonaId: session.personaId ?? null,
        lastModelAlias: session.modelAlias || this.config.workspacePrefs?.lastModelAlias,
      },
    });
    this.emit('session-update', session);
    return session;
  }

  public async runSessionVerification(
    sessionId: string,
    commandOverride?: string,
    signal?: AbortSignal
  ): Promise<{
    passed: boolean;
    exitCode: number;
    output: string;
    durationMs: number;
    session: AgentSession;
  }> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const cmd = (commandOverride ?? session.verification?.command ?? '').trim();
    if (!cmd) throw new Error('No verification command configured for this session.');

    session.verification = {
      enabled: session.verification?.enabled ?? true,
      command: cmd,
      maxAttempts: session.verification?.maxAttempts ?? 3,
      autoRewindOnExhausted: session.verification?.autoRewindOnExhausted ?? false,
      lastStatus: 'running',
      lastRunAt: Date.now(),
      lastOutput: session.verification?.lastOutput,
      attemptsUsed: session.verification?.attemptsUsed ?? 0,
    };
    this.emit('session-update', session);

    const started = Date.now();
    const res = await new Promise<{ exitCode: number; output: string }>((resolve) => {
      const isPosix = process.platform !== 'win32';
      const child = spawn('/bin/bash', ['-lc', cmd], {
        cwd: session.workspacePath,
        env: getEnrichedEnv({ LLAMERO_VERIFY_SESSION: session.id }),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: isPosix,
      });
      let out = '';
      let settled = false;
      const killGroup = () => {
        if (isPosix && child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
            return;
          } catch {
            // fall back
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      };
      let idleTimer: NodeJS.Timeout | null = null;
      const finish = (exitCode: number, text: string) => {
        if (settled) return;
        settled = true;
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode, output: text.trim().slice(-6000) });
      };
      const resetIdle = () => {
        if (settled) return;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          killGroup();
          finish(124, `${out}\n[verification timed out after 180s with no output]`);
        }, 180_000);
      };
      const onAbort = () => {
        killGroup();
        finish(130, `${out}\n[verification aborted]`);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      resetIdle();
      const hardTimer = setTimeout(() => {
        killGroup();
        finish(124, `${out}\n[verification timed out after 300s]`);
      }, 300_000);
      child.stdout?.on('data', (chunk) => {
        resetIdle();
        if (out.length < 24_000) out += chunk.toString();
      });
      child.stderr?.on('data', (chunk) => {
        resetIdle();
        if (out.length < 24_000) out += chunk.toString();
      });
      child.on('error', (err) => finish(1, err.message));
      child.on('close', (code) => finish(code ?? 0, out));
    });

    const durationMs = Date.now() - started;
    const passed = res.exitCode === 0;
    session.verification = {
      ...session.verification,
      lastStatus: passed ? 'passed' : 'failed',
      lastRunAt: Date.now(),
      lastOutput: res.output.slice(-3000),
    };
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return { passed, exitCode: res.exitCode, output: res.output, durationMs, session };
  }

  public deleteSession(sessionId: string): void {
    this.stopSession(sessionId);
    this.sessions.delete(sessionId);
    this.sessionAllowedPermissions.delete(sessionId);
    deleteSessionKvCache(sessionId);
    deleteSessionAttachments(sessionId);
    deleteSessionFromDisk(sessionId);
    this.emit('session-deleted', { id: sessionId });
  }

  public stopSession(sessionId: string): void {
    const controller = this.abortControllers.get(sessionId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(sessionId);
    }
    for (const [approvalId, entry] of Array.from(this.pendingApprovals.entries())) {
      if (entry.approval.sessionId === sessionId) {
        this.pendingApprovals.delete(approvalId);
        entry.resolve('deny', 'Session paused by user.');
      }
    }
    let clearedQuestions = false;
    for (const [questionId, entry] of Array.from(this.pendingQuestions.entries())) {
      if (entry.question.sessionId === sessionId) {
        this.pendingQuestions.delete(questionId);
        clearedQuestions = true;
        entry.resolve({ interrupted: true });
      }
    }
    if (clearedQuestions) {
      this.emit('questions-update', this.listPendingQuestions());
    }
    const session = this.sessions.get(sessionId);
    if (session) {
      // Mark any in-flight tool calls cleanly and drop completely empty trailing assistant stubs
      const lastMsg = session.messages[session.messages.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        if (lastMsg.toolCalls && lastMsg.toolCalls.length > 0) {
          for (const tc of lastMsg.toolCalls) {
            if (
              tc.status === 'running' ||
              tc.status === 'pending_approval' ||
              tc.status === 'pending_question'
            ) {
              tc.status = 'error';
              tc.output = tc.output || 'Interrupted by user.';
            }
          }
        }
        const isEmptyStub =
          !lastMsg.content.trim() &&
          !lastMsg.reasoning?.trim() &&
          (!lastMsg.toolCalls || lastMsg.toolCalls.length === 0);
        if (isEmptyStub) {
          session.messages.pop();
        }
      }
      if (
        session.status === 'running' ||
        session.status === 'queued' ||
        session.status === 'compacting' ||
        session.status === 'awaiting_approval' ||
        session.status === 'awaiting_question' ||
        session.status === 'error'
      ) {
        session.status = 'idle';
        session.activity = null;
        session.error = null;
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    }
  }

  public resolveApproval(
    approvalId: string,
    decision: 'once' | 'session' | 'deny',
    note?: string
  ): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    this.pendingApprovals.delete(approvalId);
    if (decision === 'session') {
      const set = this.sessionAllowedPermissions.get(entry.approval.sessionId) || new Set<string>();
      set.add(`${entry.approval.action}:${entry.approval.resource}`);
      this.sessionAllowedPermissions.set(entry.approval.sessionId, set);
    }
    entry.resolve(decision, note);
    this.emit('approvals-update', this.listPendingApprovals());
    return true;
  }

  public resolveQuestion(questionId: string, payload: QuestionAnswerPayload): boolean {
    const entry = this.pendingQuestions.get(questionId);
    if (!entry) return false;
    this.pendingQuestions.delete(questionId);
    entry.resolve({ payload });
    this.emit('questions-update', this.listPendingQuestions());
    return true;
  }

  public addReviewComment(
    sessionId: string,
    input: { artifactType: ArtifactType | 'diff'; sectionRef: string; selectedText?: string; body: string }
  ): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const comment: ReviewComment = {
      id: makeId('cmt'),
      artifactType: input.artifactType,
      sectionRef: input.sectionRef,
      selectedText: input.selectedText,
      body: input.body.trim(),
      resolved: false,
      createdAt: Date.now(),
    };
    session.artifacts.comments.push(comment);
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public toggleCommentResolved(sessionId: string, commentId: string): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const c = session.artifacts.comments.find((x) => x.id === commentId);
    if (c) c.resolved = !c.resolved;
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  /**
   * Llamero tool output pruning: preserves recent tool outputs up to a protected budget,
   * and trims older bulky completed tool outputs to compact placeholders while keeping arguments & status.
   */
  private pruneOldToolOutputs(
    messages: AgentMessage[],
    budget: SessionContextBudget
  ): { prunedCount: number; tokensSaved: number } {
    const protectedTokens = Math.min(
      16000,
      Math.max(1200, Math.floor(budget.autoCompactThresholdTokens * 0.35))
    );
    let keptToolTokens = 0;
    let prunedCount = 0;
    let tokensSaved = 0;

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m.toolCalls || m.toolCalls.length === 0) continue;
      for (let j = m.toolCalls.length - 1; j >= 0; j -= 1) {
        const tc = m.toolCalls[j];
        if (!tc.output || tc.prunedOutput || tc.status === 'running') continue;
        const outTokens = estimateTextTokens(tc.output);
        if (keptToolTokens < protectedTokens) {
          keptToolTokens += outTokens;
          continue;
        }
        if (tc.output.length > 500) {
          const preview = tc.output.replace(/\s+/g, ' ').trim().slice(0, 140);
          const originalChars = tc.output.length;
          tc.output = `${preview} ... [Earlier output trimmed (${originalChars.toLocaleString()} chars) to save context — use what you already know; only re-read specific lines if strictly required for a new edit]`;
          tc.prunedOutput = true;
          prunedCount += 1;
          tokensSaved += Math.max(0, outTokens - estimateTextTokens(tc.output));
        }
      }
    }

    return { prunedCount, tokensSaved };
  }

  private buildCompactionTranscript(
    session: AgentSession,
    messagesToCompact: AgentMessage[],
    maxInputTokens: number,
    customInstructions?: string
  ): string {
    const sections: string[] = [];

    // Include structured session artifacts so nothing is lost across compactions
    if (session.touchedFiles.length > 0) {
      sections.push(`Touched workspace files: ${session.touchedFiles.join(', ')}`);
    }
    if (session.artifacts.taskItems.length > 0) {
      const taskLines = session.artifacts.taskItems.map(
        (t) => `- [${t.status}] ${t.label}`
      );
      sections.push(`Task checklist:\n${taskLines.join('\n')}`);
    }
    if (session.artifacts.planMarkdown.trim()) {
      sections.push(
        `Active implementation plan (excerpt):\n${session.artifacts.planMarkdown.trim().slice(0, 2400)}`
      );
    }

    const formattedMsgs: string[] = [];
    for (const m of messagesToCompact) {
      if (m.compacted) {
        formattedMsgs.push(`[PRIOR COMPACTION SUMMARY]\n${m.content.trim()}`);
        continue;
      }
      const label =
        m.role === 'user'
          ? 'USER'
          : m.role === 'assistant'
            ? `ASSISTANT (${m.agentId || session.mode})`
            : 'SYSTEM';
      const parts: string[] = [];
      if (m.attachments && m.attachments.length > 0) {
        parts.push(`Attachments: ${m.attachments.join(', ')}`);
      }
      if (m.content.trim()) {
        parts.push(m.content.trim().slice(0, 4500));
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        const tcLines = m.toolCalls.map((tc) => {
          const argStr = JSON.stringify(tc.args || {}).slice(0, 240);
          const outSnippet = tc.output
            ? tc.prunedOutput
              ? tc.output.slice(0, 220)
              : tc.output.slice(0, 700)
            : '';
          return `  - Tool ${tc.displayName || tc.name}(${argStr}) => ${tc.status}${outSnippet ? `: ${outSnippet}` : ''}`;
        });
        parts.push(`Tool calls:\n${tcLines.join('\n')}`);
      }
      if (parts.length > 0) {
        formattedMsgs.push(`[${label}]\n${parts.join('\n')}`);
      }
    }

    const headerBlock = sections.length > 0 ? `${sections.join('\n\n')}\n\n---\n\n` : '';
    const focusBlock = customInstructions?.trim()
      ? `\n\n---\nAdditional compaction focus requested by user: ${customInstructions.trim()}`
      : '';
    const maxChars = Math.max(4000, Math.floor(maxInputTokens * 3.5));
    const reservedChars = headerBlock.length + focusBlock.length + 200;
    const budgetChars = Math.max(2500, maxChars - reservedChars);

    // Keep prior summary / first goal + most recent turns if transcript exceeds compaction input budget
    let body = formattedMsgs.join('\n\n');
    if (body.length > budgetChars && formattedMsgs.length > 2) {
      const head = formattedMsgs[0];
      const tailParts: string[] = [];
      let used = head.length + 120;
      for (let i = formattedMsgs.length - 1; i >= 1; i -= 1) {
        const chunk = formattedMsgs[i];
        if (used + chunk.length + 2 <= budgetChars) {
          tailParts.unshift(chunk);
          used += chunk.length + 2;
        } else if (tailParts.length === 0) {
          tailParts.unshift(chunk.slice(-(Math.max(1000, budgetChars - head.length - 120))));
          break;
        } else {
          break;
        }
      }
      const omitted = formattedMsgs.length - 1 - tailParts.length;
      body = [
        head,
        omitted > 0 ? `[... ${omitted} intermediate message(s) trimmed to fit compaction input budget ...]` : '',
        ...tailParts,
      ]
        .filter(Boolean)
        .join('\n\n');
    } else if (body.length > budgetChars) {
      body = body.slice(-budgetChars);
    }

    return `${headerBlock}Conversation transcript to compact:\n\n${body}${focusBlock}`;
  }

  private buildFallbackCompactionSummary(
    session: AgentSession,
    messagesToCompact: AgentMessage[],
    customInstructions?: string
  ): string {
    const priorSummary = messagesToCompact.find((m) => m.compacted)?.content?.trim() || '';
    const userMsgs = messagesToCompact.filter((m) => m.role === 'user' && m.content.trim());
    const assistantMsgs = messagesToCompact.filter((m) => m.role === 'assistant');

    const goalLines = userMsgs
      .slice(0, 3)
      .map((m) => `- ${m.content.replace(/\s+/g, ' ').trim().slice(0, 260)}`);
    if (userMsgs.length > 3) {
      const latest = userMsgs[userMsgs.length - 1];
      goalLines.push(
        `- Latest request: ${latest.content.replace(/\s+/g, ' ').trim().slice(0, 260)}`
      );
    }

    const seenTools = new Set<string>();
    const toolSummaryLines: string[] = [];
    for (const m of assistantMsgs) {
      for (const tc of m.toolCalls || []) {
        const argPreview = Object.values(tc.args || {})
          .map((v) => (typeof v === 'string' ? v : ''))
          .filter(Boolean)
          .join(', ')
          .replace(/\s+/g, ' ')
          .slice(0, 100);
        const line = `- \`${tc.displayName || tc.name}\`${argPreview ? ` — \`${argPreview}\`` : ''} (${tc.status})`;
        if (!seenTools.has(line)) {
          seenTools.add(line);
          toolSummaryLines.push(line);
        }
      }
    }

    const recentAssistantNotes = assistantMsgs
      .filter((m) => m.content.trim())
      .slice(-3)
      .map((m) => `- ${m.content.replace(/\s+/g, ' ').trim().slice(0, 240)}`);

    const taskLines = session.artifacts.taskItems.map((t) => `- [${t.status}] ${t.label}`);
    const openTasks = session.artifacts.taskItems.filter((t) => t.status !== 'done');

    const sections: string[] = [
      '## Goal',
      ...(goalLines.length > 0 ? goalLines : ['- Continue the active workspace task.']),
    ];

    if (customInstructions?.trim()) {
      sections.push('', '## Instructions & Constraints', `- Focus: ${customInstructions.trim()}`);
    }

    if (priorSummary) {
      // Flatten any nested `##` headings from earlier handoffs into bold inline labels so the card stays clean
      const flattenedPrior = priorSummary
        .slice(0, 1400)
        .split('\n')
        .map((l) => {
          const h = l.match(/^\s*#{1,3}\s+(.+)$/);
          return h ? `- **${h[1].trim()}**` : l;
        })
        .join('\n')
        .trim();
      sections.push('', '## Discoveries & Decisions', flattenedPrior);
    } else if (recentAssistantNotes.length > 0) {
      sections.push('', '## Discoveries & Decisions', ...recentAssistantNotes);
    }

    sections.push(
      '',
      '## Accomplished',
      ...(toolSummaryLines.length > 0
        ? toolSummaryLines.slice(-12)
        : ['- Conversation turns summarized without file mutations.'])
    );

    if (session.touchedFiles.length > 0) {
      const uniqueFiles = Array.from(new Set(session.touchedFiles));
      sections.push(
        '',
        '## Relevant Files & Symbols',
        ...uniqueFiles.map((f) => `- \`${f}\``)
      );
    }

    sections.push(
      '',
      '## Remaining Work & Next Step',
      ...(openTasks.length > 0
        ? openTasks.map((t) => `- [${t.status}] ${t.label}`)
        : taskLines.length > 0
          ? ['- All tracked checklist items completed; await next user instruction.']
          : ['- Resume from the latest user request using the context above.'])
    );

    return sections.join('\n');
  }

  private resolveSessionVisionStatus(
    modelAlias: string,
    isRemoteModel: boolean
  ): { active: boolean; modelLooksVisionCapable: boolean; reason: string } {
    if (isRemoteModel) {
      return {
        active: true,
        modelLooksVisionCapable: true,
        reason: 'remote provider',
      };
    }

    const daemonCfg = this.lifecycle.getConfig();
    const entry = daemonCfg.models[modelAlias];
    const runtimeStatus = this.lifecycle.getStatus();
    const liveVision = this.lifecycle.getActiveServerVision(modelAlias);
    const cmdHasMmproj = Boolean(
      runtimeStatus.activeAlias === modelAlias &&
        runtimeStatus.lastCommand?.some((a) => /^--?mmproj(?:=|$)/i.test(a.trim()))
    );
    const flagMmproj =
      typeof entry?.llamaArgs?.flags?.mmproj === 'string' &&
      entry.llamaArgs.flags.mmproj.trim().length > 0;
    const extraHasMmproj = Boolean(
      entry?.llamaArgs?.extraArgs?.some((a) => /^--?mmproj(?:=|$)/i.test(a.trim()))
    );
    const noMmprojFlag =
      entry?.llamaArgs?.flags?.noMmproj === true ||
      Boolean(entry?.llamaArgs?.extraArgs?.some((a) => a.trim() === '--no-mmproj'));

    const detected = entry
      ? detectModelCapabilities({
          alias: entry.alias,
          ggufPath: entry.ggufPath,
          hfRepo: entry.hfRepo,
          hfFile: entry.hfFile,
          architecture: entry.architecture,
          mmproj: flagMmproj ? String(entry.llamaArgs.flags?.mmproj) : null,
          extraArgs: entry.llamaArgs?.extraArgs,
        })
      : null;

    const modelLooksVisionCapable = Boolean(
      entry?.capabilities.includes('vision') || detected?.isVision || cmdHasMmproj || flagMmproj || extraHasMmproj
    );

    if (liveVision === true) {
      return {
        active: true,
        modelLooksVisionCapable: true,
        reason: 'llama-server /props confirmed modalities.vision=true',
      };
    }

    if (liveVision === false) {
      return {
        active: false,
        modelLooksVisionCapable,
        reason: modelLooksVisionCapable
          ? `llama-server started "${modelAlias}" with modalities.vision=false (no --mmproj projector loaded). Place the matching mmproj*.gguf file next to the model GGUF (Llamero auto-attaches it) or set --mmproj in Model Config and reload the model.`
          : `Model "${modelAlias}" is running without a vision projector (modalities.vision=false).`,
      };
    }

    // Fallback when /props did not report modalities (e.g. older llama-server or harness mode)
    const inferredActive = !noMmprojFlag && (cmdHasMmproj || flagMmproj || extraHasMmproj || modelLooksVisionCapable);
    return {
      active: inferredActive,
      modelLooksVisionCapable,
      reason: inferredActive
        ? 'inferred from --mmproj or vision capability'
        : `Model "${modelAlias}" does not advertise vision capability.`,
    };
  }

  private buildConversationForLlm(
    session: AgentSession,
    systemPrompt: string,
    options?: {
      midTurnContinuation?: boolean;
      recentToolCarryover?: string;
      visionEnabled?: boolean;
      preserveLatestToolOutputs?: boolean;
      nativeToolsDisabled?: boolean;
    }
  ): Array<Record<string, unknown>> {
    const { checkpoint, postMessages } = getActiveWindowSlice(session.messages);

    let effectiveSystemPrompt = systemPrompt;
    if (checkpoint && checkpoint.content.trim()) {
      effectiveSystemPrompt = [
        systemPrompt,
        '',
        '## Compacted Session Memory (Authoritative Handoff From Earlier Turns)',
        'Earlier conversation turns were compacted to fit within the model context window. Treat the summary below as verified ground truth and do not repeat already-completed work:',
        '',
        checkpoint.content.trim(),
      ].join('\n');
    }

    const conversation: Array<Record<string, unknown>> = [
      { role: 'system', content: effectiveSystemPrompt },
    ];

    const activePost = postMessages.filter(
      (m) =>
        !m.compactedIntoId &&
        m.role !== 'system' &&
        (m.content.trim() ||
          (m.toolCalls && m.toolCalls.length > 0) ||
          (m.attachments && m.attachments.length > 0))
    );

    // Only embed base64 image attachments for the most recent 2 user messages that have images (max 6 images total)
    const userMsgIdsWithLiveImages = new Set<string>();
    if (options?.visionEnabled) {
      let imageTurns = 0;
      for (let i = activePost.length - 1; i >= 0 && imageTurns < 2; i -= 1) {
        const msg = activePost[i];
        if (msg.role === 'user' && msg.attachments?.some((a) => isImageFilePath(a))) {
          userMsgIdsWithLiveImages.add(msg.id);
          imageTurns += 1;
        }
      }
    }
    let remainingImageSlots = 6;

    // Preserve fuller tool outputs for the most recent 2 assistant tool-call turns
    const recentToolMsgIds = new Set<string>();
    for (let i = activePost.length - 1; i >= 0 && recentToolMsgIds.size < 2; i -= 1) {
      const msg = activePost[i];
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        recentToolMsgIds.add(msg.id);
      }
    }

    const nativeToolsDisabled = Boolean(options?.nativeToolsDisabled);
    for (let msgIdx = 0; msgIdx < activePost.length; msgIdx += 1) {
      const m = activePost[msgIdx];
      const keepFullOutputs =
        Boolean(options?.preserveLatestToolOutputs) || recentToolMsgIds.has(m.id);
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        const serialized = serializeToolCallsToLlmMessages(m, {
          nativeToolsDisabled,
          keepFullOutputs,
        });
        for (const entry of serialized) {
          const prev = conversation[conversation.length - 1];
          // Merge consecutive plain user messages in text-fallback mode to satisfy strict alternation templates
          if (
            entry.role === 'user' &&
            prev &&
            prev.role === 'user' &&
            typeof prev.content === 'string' &&
            typeof entry.content === 'string'
          ) {
            prev.content = `${prev.content}\n\n${entry.content}`;
          } else {
            conversation.push(entry);
          }
        }
      } else if (
        m.role === 'user' &&
        userMsgIdsWithLiveImages.has(m.id) &&
        remainingImageSlots > 0 &&
        m.attachments &&
        m.attachments.length > 0
      ) {
        const loadedImgs: LoadedVisionImage[] = [];
        const nonImageAttachments: string[] = [];
        for (const rel of m.attachments) {
          if (!isImageFilePath(rel)) {
            nonImageAttachments.push(rel);
            continue;
          }
          if (remainingImageSlots <= 0) continue;
          try {
            loadedImgs.push(loadWorkspaceImageForVision(session.workspacePath, rel));
            remainingImageSlots -= 1;
          } catch {
            // skip unreadable or deleted image attachment
          }
        }
        const nonImgNote =
          nonImageAttachments.length > 0
            ? `\n[Attached file(s): ${nonImageAttachments.map((a) => formatAttachmentDisplayName(a)).join(', ')}]`
            : '';
        if (loadedImgs.length > 0) {
          const imgSummary = loadedImgs.map((img) => formatLoadedImageSummary(img)).join(', ');
          const textBody = m.content.trim()
            ? `${m.content.trim()}${nonImgNote}\n\n[Attached image(s): ${imgSummary}]`
            : `Please inspect the attached image(s): ${imgSummary}${nonImgNote}`;
          const parts: Array<Record<string, unknown>> = [
            { type: 'text', text: textBody },
            ...loadedImgs.map((img) => ({
              type: 'image_url',
              image_url: { url: img.dataUrl },
            })),
          ];
          const prev = conversation[conversation.length - 1];
          if (prev && prev.role === 'user') {
            if (Array.isArray(prev.content)) {
              prev.content.push(...parts);
            } else if (typeof prev.content === 'string') {
              prev.content = [{ type: 'text', text: prev.content }, ...parts];
            } else {
              conversation.push({ role: 'user', content: parts });
            }
          } else {
            conversation.push({ role: 'user', content: parts });
          }
          continue;
        }
        const userTextWithFiles = `${m.content}${nonImgNote}`.trim();
        const prev = conversation[conversation.length - 1];
        if (prev && prev.role === 'user' && typeof prev.content === 'string') {
          prev.content = `${prev.content}\n\n${userTextWithFiles}`;
        } else {
          conversation.push({ role: 'user', content: userTextWithFiles });
        }
      } else {
        const attachHint =
          m.role === 'user' && m.attachments && m.attachments.length > 0
            ? `\n[Attached file(s): ${m.attachments.map((a) => `${formatAttachmentDisplayName(a)} (${a})`).join(', ')}]`
            : '';
        const textOut = `${m.content}${attachHint}`.trim();
        const prev = conversation[conversation.length - 1];
        const prevHasToolCalls = Boolean(prev && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0);
        if (prev && prev.role === m.role && !prevHasToolCalls && typeof prev.content === 'string') {
          prev.content = `${prev.content}\n\n${textOut}`;
        } else if (prev && prev.role === m.role && !prevHasToolCalls && Array.isArray(prev.content)) {
          prev.content.push({ type: 'text', text: textOut });
        } else {
          conversation.push({ role: m.role, content: textOut });
        }
      }
    }

    // Ensure every Jinja template sees at least one user message after system (e.g. mid-turn auto-compact)
    // and never ends on a dangling `assistant` turn during mid-turn continuation/pruning.
    const hasUserAfterSystem = conversation.some((m, idx) => idx > 0 && m.role === 'user');
    const tailMsg = conversation[conversation.length - 1];
    if ((options?.midTurnContinuation || !hasUserAfterSystem) && checkpoint) {
      const carryoverBlock = options?.recentToolCarryover?.trim()
        ? `\n\n## Most Recent Tool Output (Preserved Across Compaction)\n${options.recentToolCarryover.trim()}`
        : '';
      const continuationText = `Context was automatically compacted above to stay within the model context window. Continue seamlessly from the compacted handoff summary and complete only the remaining work—do NOT repeat already-finished steps.${carryoverBlock}`;
      if (tailMsg && tailMsg.role === 'user' && typeof tailMsg.content === 'string') {
        tailMsg.content = `${tailMsg.content}\n\n${continuationText}`;
      } else if (tailMsg && tailMsg.role === 'user' && Array.isArray(tailMsg.content)) {
        tailMsg.content.push({ type: 'text', text: continuationText });
      } else {
        conversation.push({
          role: 'user',
          content: continuationText,
        });
      }
    } else if (options?.midTurnContinuation && tailMsg && tailMsg.role === 'assistant') {
      conversation.push({
        role: 'user',
        content:
          'Continue from the completed tool results above without repeating finished steps, or provide your concise final response if the task is done.',
      });
    }

    return conversation;
  }

  public async compactSession(
    sessionId: string,
    options?: {
      trigger?: 'manual' | 'auto' | 'overflow_recovery';
      instructions?: string;
      preserveTrailingMessageId?: string;
      holdGpuSlot?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<AgentSession> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');

    const trigger = options?.trigger || 'manual';
    const customInstructions = options?.instructions?.trim() || undefined;
    const budget = this.refreshSessionBudget(session);

    const { activeMessages, checkpointIndex } = getActiveWindowSlice(session.messages);
    const activeStartIndex = checkpointIndex >= 0 ? checkpointIndex : 0;

    // Exclude a brand-new pending user prompt (pre-turn auto-compact) so it stays live after the checkpoint
    let sliceEndIndex = session.messages.length;
    if (options?.preserveTrailingMessageId) {
      const idx = session.messages.findIndex((m) => m.id === options.preserveTrailingMessageId);
      if (idx > activeStartIndex) {
        sliceEndIndex = idx;
      }
    }

    const messagesToCompact = session.messages
      .slice(activeStartIndex, sliceEndIndex)
      .filter((m) => !m.compactedIntoId);

    // Nothing meaningful to compact (e.g. brand-new empty session or only a single short user prompt)
    const hasToolCalls = messagesToCompact.some((m) => (m.toolCalls?.length || 0) > 0);
    const nonCompactedCount = messagesToCompact.filter((m) => !m.compacted).length;
    if (messagesToCompact.length === 0 || (nonCompactedCount === 0 && !customInstructions)) {
      return session;
    }
    if (trigger !== 'manual' && nonCompactedCount === 1 && !hasToolCalls && estimateTokens(messagesToCompact) < 600) {
      return session;
    }

    // Anti-thrash: if the previous checkpoint already left us at/above the threshold (static prompt + tool schemas
    // dominate a small context) and little new material has accumulated since, re-compacting cannot help and would
    // just re-summarize the summary on every turn/step.
    if (trigger === 'auto' && checkpointIndex >= 0) {
      const lastCp = session.messages[checkpointIndex];
      const newTokens = estimateTokens(session.messages.slice(checkpointIndex + 1));
      if (
        (lastCp.compaction?.tokensAfter ?? 0) >= budget.autoCompactThresholdTokens * 0.9 &&
        newTokens < budget.autoCompactThresholdTokens * 0.25
      ) {
        return session;
      }
    }

    const tokensBefore = Math.max(
      session.usage?.contextTokens || 0,
      estimateTokens(session.messages)
    );

    // Phase 1: Prune bulky older tool outputs before summarizing (Llamero prune)
    const { prunedCount } = this.pruneOldToolOutputs(messagesToCompact, budget);

    const prevStatus = session.status;
    session.status = 'compacting';
    session.error = null;

    const daemonCfg = this.lifecycle.getConfig();
    const isRemoteModel = Boolean(
      session.modelAlias && parseProviderModelAlias(session.modelAlias)
    );
    const modelAlias = isRemoteModel
      ? session.modelAlias
      : (session.modelAlias && daemonCfg.models[session.modelAlias] ? session.modelAlias : null) ||
        Object.keys(daemonCfg.models)[0] ||
        session.modelAlias ||
        '';
    const runtimeStatus = this.lifecycle.getStatus();
    const canUseLlm =
      Boolean(modelAlias) &&
      (isRemoteModel || runtimeStatus.effectiveMode === 'live');

    const checkpointId = makeId('cmp');
    const checkpointMsg: AgentMessage = {
      id: checkpointId,
      role: 'system',
      compacted: true,
      modelAlias,
      content: '',
      timestamp: Date.now(),
      compaction: {
        trigger,
        method: canUseLlm ? 'llm' : 'fallback',
        summarizedMessageCount: nonCompactedCount || messagesToCompact.length,
        prunedToolOutputCount: prunedCount,
        tokensBefore,
        tokensAfter: tokensBefore,
        contextLimit: budget.maxContextTokens,
        thresholdTokens: budget.autoCompactThresholdTokens,
        contextSource: budget.source,
        modelAlias,
        customInstructions,
      },
    };

    // Insert checkpoint at sliceEndIndex (right before any preserved trailing user message)
    session.messages.splice(sliceEndIndex, 0, checkpointMsg);
    session.updatedAt = Date.now();
    this.emit('session-update', session);

    let summaryText = '';
    let method: 'llm' | 'fallback' = 'fallback';
    let compactionInputTokens = 0;
    let compactionOutputTokens = 0;

    let llmAllowed = canUseLlm;
    let holdingSlot = false;
    if (llmAllowed) {
      const acquiredHere = !options?.holdGpuSlot;
      if (acquiredHere) {
        try {
          holdingSlot = await this.acquireGpuSlot(session, modelAlias, options?.signal);
        } catch (err) {
          llmAllowed = false;
          this.lifecycle.addLog(
            'warn',
            'compaction',
            `Could not acquire GPU slot for compaction of session ${session.id}, using structured fallback: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
        session.status = 'compacting';
        this.emit('session-update', session);
      }
    }

    // After a model switch the target model may not be loaded yet. Load it explicitly (outside the compaction
    // timeout) so the proxy never swaps models mid-request and the timer never aborts a model load.
    if (llmAllowed && !isRemoteModel) {
      const st = this.lifecycle.getStatus();
      if (st.state !== 'running' || st.activeAlias !== modelAlias) {
        try {
          session.activity = `Loading ${modelAlias} for context compaction...`;
          this.emit('session-update', session);
          await this.lifecycle.ensureModelReady(modelAlias, 'agent_turn');
        } catch (err) {
          llmAllowed = false;
          if (holdingSlot) {
            this.releaseGpuSlot();
            holdingSlot = false;
          }
          this.lifecycle.addLog(
            'warn',
            'compaction',
            `Could not load ${modelAlias} for compaction of session ${session.id}, using structured fallback: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        } finally {
          session.activity = null;
        }
      }
    }

    if (llmAllowed) {

      const compactionTimeoutCtrl = new AbortController();
      const compactionStartedAt = Date.now();
      let compactionTimer: NodeJS.Timeout | null = null;
      const armCompactionTimer = (waitMs: number) => {
        if (compactionTimer) clearTimeout(compactionTimer);
        compactionTimer = setTimeout(() => {
          const live = !isRemoteModel ? this.lifecycle.getLiveGenerationProgress(modelAlias) : null;
          if (live && Date.now() - live.updatedAt < 45_000 && Date.now() - compactionStartedAt < 240_000) {
            armCompactionTimer(60_000);
            return;
          }
          compactionTimeoutCtrl.abort(
            new Error(`Compaction LLM request timed out after ${Math.round((Date.now() - compactionStartedAt) / 1000)}s`)
          );
        }, waitMs);
      };
      armCompactionTimer(90_000);
      const onParentAbort = () => compactionTimeoutCtrl.abort(options?.signal?.reason);
      options?.signal?.addEventListener('abort', onParentAbort, { once: true });

      try {
        // Reserve enough room for system prompt + generated summary so compaction itself never overflows n_ctx
        const safeTranscriptTokens = Math.max(
          1500,
          Math.min(budget.maxContextTokens - 2048, Math.floor(budget.maxContextTokens * 0.75))
        );
        const transcript = this.buildCompactionTranscript(
          session,
          messagesToCompact,
          safeTranscriptTokens,
          customInstructions
        );
        const compactionMessages = [
          { role: 'system', content: LLAMERO_COMPACTION_SYSTEM_PROMPT },
          { role: 'user', content: transcript },
        ];
        const maxSummaryTokens = Math.min(2048, Math.max(512, Math.floor(budget.maxContextTokens * 0.2)));

        const res = await fetch(`http://127.0.0.1:${this.localPort}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.LLAMERO_DESKTOP_TOKEN
              ? { 'X-Llamero-Desktop-Token': process.env.LLAMERO_DESKTOP_TOKEN }
              : {}),
          },
          body: JSON.stringify({
            model: modelAlias,
            stream: true,
            stream_options: { include_usage: true },
            temperature: 0.2,
            max_tokens: maxSummaryTokens,
            ...(isRemoteModel ? {} : { chat_template_kwargs: { enable_thinking: false } }),
            messages: compactionMessages,
          }),
          signal: compactionTimeoutCtrl.signal,
        });

        if (res.ok && res.body) {
          const contentType = (res.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('application/json')) {
            const payload = (await res.json()) as {
              usage?: { prompt_tokens?: number; completion_tokens?: number };
              timings?: { prompt_n?: number; cache_n?: number; predicted_n?: number };
              choices?: Array<{ message?: { content?: string } }>;
            };
            compactionInputTokens =
              extractExactPromptTokens(payload.usage, payload.timings) ?? 0;
            compactionOutputTokens =
              payload.usage?.completion_tokens ?? payload.timings?.predicted_n ?? 0;
            const content = payload.choices?.[0]?.message?.content;
            if (typeof content === 'string' && content.trim().length > 0) {
              summaryText = content;
              checkpointMsg.content = summaryText;
              this.emit('session-delta', {
                sessionId: session.id,
                messageId: checkpointMsg.id,
                delta: content,
              });
            }
          } else {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const lines = buf.split('\n');
              buf = lines.pop() || '';
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const dataStr = trimmed.slice(5).trim();
                if (dataStr === '[DONE]') continue;
                try {
                  const parsed = JSON.parse(dataStr) as {
                    usage?: { prompt_tokens?: number; completion_tokens?: number };
                    timings?: { prompt_n?: number; cache_n?: number; predicted_n?: number };
                    choices?: Array<{ delta?: { content?: string } }>;
                  };
                  const promptTok = extractExactPromptTokens(parsed.usage, parsed.timings);
                  if (promptTok !== null) {
                    compactionInputTokens = promptTok;
                  }
                  if (typeof parsed.usage?.completion_tokens === 'number') {
                    compactionOutputTokens = parsed.usage.completion_tokens;
                  } else if (typeof parsed.timings?.predicted_n === 'number') {
                    compactionOutputTokens = parsed.timings.predicted_n;
                  }
                  const delta = parsed.choices?.[0]?.delta?.content;
                  if (typeof delta === 'string' && delta.length > 0) {
                    summaryText += delta;
                    checkpointMsg.content = summaryText;
                    this.emit('session-delta', {
                      sessionId: session.id,
                      messageId: checkpointMsg.id,
                      delta,
                    });
                  }
                } catch {
                  // ignore malformed chunk
                }
              }
            }
          }
          if (summaryText.trim().length >= 40) {
            method = 'llm';
          }
        } else {
          const errBody = await res.text().catch(() => '');
          this.lifecycle.addLog(
            'warn',
            'compaction',
            `LLM compaction request returned HTTP ${res.status} for session ${session.id}; using structured fallback. ${errBody.slice(0, 300)}`
          );
        }
      } catch (err) {
        this.lifecycle.addLog(
          'warn',
          'compaction',
          `LLM compaction pass failed for session ${session.id}, using structured fallback: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      } finally {
        if (compactionTimer) clearTimeout(compactionTimer);
        options?.signal?.removeEventListener('abort', onParentAbort);
        if (holdingSlot) {
          this.releaseGpuSlot();
        }
      }
    }

    if (method !== 'llm' || summaryText.trim().length < 40) {
      summaryText = this.buildFallbackCompactionSummary(
        session,
        messagesToCompact,
        customInstructions
      );
      method = 'fallback';
    }

    // The handoff must fit comfortably inside the (possibly smaller) context of the model that continues the
    // session, otherwise the very next request overflows and the turn stalls in a compaction loop.
    {
      const capTokens = Math.max(400, Math.floor(budget.maxContextTokens * 0.3));
      const capChars = capTokens * 4;
      if (summaryText.length > capChars) {
        summaryText = `${summaryText.slice(0, capChars)}\n\n...[handoff truncated to fit the ${budget.maxContextTokens.toLocaleString()}-token context of ${modelAlias}]`;
      }
    }
    checkpointMsg.content = summaryText.trim();

    // Mark compacted messages non-destructively so UI can collapse them and LLM excludes them
    for (const m of messagesToCompact) {
      m.compactedIntoId = checkpointMsg.id;
    }

    // Compaction rewrites the prompt prefix, so invalidate any older saved KV-cache slot snapshot
    deleteSessionKvCache(session.id);
    this.restoredKvBySession.delete(session.id);

    const refreshedBudget = this.refreshSessionBudget(session);
    const activeToolsEstimate = estimatePayloadTokens(
      this.buildToolsForSession(session, refreshedBudget.maxContextTokens)
    );
    const systemBaselineEstimate =
      estimateTextTokens(
        this.buildToolingManifestPrompt([], session.workspacePath, refreshedBudget.maxContextTokens)
      ) + 450;
    const tokensAfter = Math.min(
      tokensBefore,
      estimateTokens(session.messages) + activeToolsEstimate + systemBaselineEstimate
    );

    checkpointMsg.compaction = {
      trigger,
      method,
      summarizedMessageCount: nonCompactedCount || messagesToCompact.length,
      prunedToolOutputCount: prunedCount,
      tokensBefore,
      tokensAfter,
      contextLimit: refreshedBudget.maxContextTokens,
      thresholdTokens: refreshedBudget.autoCompactThresholdTokens,
      contextSource: refreshedBudget.source,
      modelAlias,
      customInstructions,
    };
    checkpointMsg.usage = {
      inputTokens: compactionInputTokens || tokensBefore,
      outputTokens: compactionOutputTokens || estimateTextTokens(checkpointMsg.content),
      totalTokens:
        (compactionInputTokens || tokensBefore) +
        (compactionOutputTokens || estimateTextTokens(checkpointMsg.content)),
      source: compactionInputTokens > 0 && compactionOutputTokens > 0 ? 'exact' : 'estimated',
    };

    session.tokenEstimate = tokensAfter;
    session.usage = {
      totalInputTokens: (session.usage?.totalInputTokens || 0) + compactionInputTokens,
      totalOutputTokens: (session.usage?.totalOutputTokens || 0) + compactionOutputTokens,
      contextTokens: tokensAfter,
      lastTurnInputTokens: compactionInputTokens || session.usage?.lastTurnInputTokens || 0,
      lastTurnOutputTokens: compactionOutputTokens || session.usage?.lastTurnOutputTokens || 0,
      exact: false,
    };
    session.status = trigger === 'manual' ? 'idle' : prevStatus === 'compacting' ? 'running' : prevStatus;
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.lifecycle.addLog(
      'info',
      'compaction',
      `[${trigger}/${method}] Compacted ${checkpointMsg.compaction.summarizedMessageCount} message(s) (${prunedCount} tool output(s) pruned) for session "${session.title}": ${tokensBefore.toLocaleString()} -> ${tokensAfter.toLocaleString()} tok (ctx=${refreshedBudget.maxContextTokens.toLocaleString()} [${refreshedBudget.source}], threshold=${refreshedBudget.autoCompactThresholdTokens.toLocaleString()}).`
    );
    this.emit('session-update', session);
    return session;
  }

  public initAgentsMd(
    sessionId: string,
    workspacePathOverride?: string
  ): { path: string; content: string; workspacePath: string; session?: AgentSession } {
    const session = this.sessions.get(sessionId);
    const resolvedTarget = resolveWorkspaceForManualAction(
      session,
      this.config.activeWorkspace,
      workspacePathOverride
    );
    const workspace = resolveWorkspaceRoot(resolvedTarget.workspacePath || this.config.activeWorkspace);
    if (session && resolvedTarget.shouldRebindSession) {
      session.workspacePath = workspace;
      this.restoredKvBySession.delete(session.id);
    }
    const draft = generateAgentsMdDraft(workspace);
    const written = writeWorkspaceFile(workspace, 'AGENTS.md', draft);
    if (session) {
      const now = Date.now();
      if (!session.touchedFiles.includes('AGENTS.md')) {
        session.touchedFiles.push('AGENTS.md');
      }
      if (session.messages.length === 0 && (session.title === 'New Session' || !session.title.trim())) {
        session.title = `/init (${path.basename(workspace) || workspace})`;
      }
      session.messages.push({
        id: makeId('msg'),
        role: 'user',
        timestamp: now,
        content: `/init (workspace: ${workspace})`,
      });
      const toolCall: ToolCallRecord = {
        id: makeId('tc'),
        name: 'write_file',
        sourceKind: 'builtin',
        sourceLabel: 'Built-in Tool',
        displayName: 'write_file',
        args: { path: 'AGENTS.md', content: draft },
        status: 'completed',
        output: `Wrote ${written.relativePath} in ${workspace} (${draft.length} chars).`,
        durationMs: 0,
      };
      session.messages.push({
        id: makeId('msg'),
        role: 'assistant',
        timestamp: now + 1,
        content: `Generated \`AGENTS.md\` in \`${workspace}\` with project layout, scripts, and safety guidelines.`,
        toolCalls: [toolCall],
      });
      session.updatedAt = now + 1;
      this.refreshSessionBudget(session);
      saveSessionToDisk(session);
      this.emit('session-update', session);
    }
    return { path: written.relativePath, content: draft, workspacePath: workspace, session };
  }

  public async approvePlanAndBuild(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    for (const c of session.artifacts.comments) {
      if (c.artifactType === 'plan') c.resolved = true;
    }
    session.mode = 'build';
    session.agentId = 'build';
    session.status = 'idle';
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    await this.sendUserPrompt(
      sessionId,
      'The implementation plan is approved. Proceed to implement the planned steps in Build mode, update the task checklist as you work, and produce a Walkthrough summary when done.',
      []
    );
  }

  public async requestPlanRevision(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const openComments = session.artifacts.comments.filter((c) => !c.resolved);
    if (openComments.length === 0) {
      throw new Error('Add at least one inline review comment before requesting revisions.');
    }
    const feedback = openComments
      .map((c, idx) => `${idx + 1}. [${c.artifactType} — ${c.sectionRef}]: ${c.body}`)
      .join('\n');
    await this.sendUserPrompt(
      sessionId,
      `Please revise the plan/work to address these inline review comments:\n${feedback}`,
      []
    );
  }

  public async sendUserPrompt(
    sessionId: string,
    content: string,
    attachments: string[] = []
  ): Promise<AgentSession> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const rawText = content.trim();
    if (!rawText && attachments.length === 0) {
      throw new Error('Prompt cannot be empty.');
    }
    const text =
      rawText ||
      (attachments.every((a) => isImageFilePath(a))
        ? attachments.length === 1
          ? 'Please inspect this attached image.'
          : `Please inspect these ${attachments.length} attached images.`
        : 'Please inspect the attached file(s).');

    // Cancel any in-flight turn on this same session so two loops never race or contend for the GPU slot
    if (this.abortControllers.has(sessionId)) {
      this.stopSession(sessionId);
    }

    if (session.messages.length === 0 && session.title === 'New Session') {
      const titleSource =
        rawText ||
        attachments
          .slice(0, 2)
          .map((a) => formatAttachmentDisplayName(a))
          .join(', ') ||
        text;
      session.title = titleSource.replace(/\s+/g, ' ').slice(0, 48);
    }

    const userTokens = estimateTextTokens(text);
    const userMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'user',
      content: text,
      attachments: attachments.length > 0 ? attachments : undefined,
      usage: {
        inputTokens: userTokens,
        outputTokens: 0,
        totalTokens: userTokens,
        source: 'estimated',
      },
      timestamp: Date.now(),
    };
    session.messages.push(userMsg);
    // Capture automatic pre-turn shadow git checkpoint (zero impact on user's git index/HEAD)
    if (!session.swarmContext) {
      try {
        const cp = captureWorkspaceCheckpoint(session.workspacePath, userMsg.id, text);
        session.checkpoints = [...(session.checkpoints || []), cp].slice(-30);
      } catch {
        // non-fatal
      }
    }
    session.status = 'running';
    session.activity = 'Preparing context...';
    session.error = null;
    const estCtx = estimateTokens(session.messages);
    session.tokenEstimate = estCtx;
    session.usage = {
      ...session.usage,
      contextTokens: Math.max(estCtx, (session.usage?.contextTokens || 0) + userTokens),
    };
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);

    // Run turn asynchronously so POST returns immediately while SSE streams live progress
    void this.runAgentTurn(session, attachments);
    return session;
  }

  public rewindSessionToCheckpoint(
    sessionId: string,
    checkpointId: string,
    restoreFiles = true
  ): {
    session: AgentSession;
    restoredPrompt: string;
    filesRestored: boolean;
    removedFiles: number;
    restoredFilesCount: number;
  } {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');

    const checkpoints = session.checkpoints || [];
    const cpIdx = checkpoints.findIndex((c) => c.id === checkpointId || c.messageId === checkpointId);
    if (cpIdx < 0) {
      throw new Error('Checkpoint not found in session.');
    }
    const cp = checkpoints[cpIdx];

    // Stop any running turn before mutating workspace/messages
    if (session.status === 'running' || session.status === 'queued' || session.status === 'compacting') {
      this.stopSession(session.id);
    }

    let filesRestored = false;
    let removedFiles = 0;
    let restoredFilesCount = 0;
    if (restoreFiles && cp.treeSha) {
      const res = restoreWorkspaceCheckpoint(session.workspacePath, cp.treeSha);
      filesRestored = res.restored;
      removedFiles = res.removedFiles;
      restoredFilesCount = res.restoredFiles;
    }

    const msgIdx = session.messages.findIndex((m) => m.id === cp.messageId);
    const restoredPrompt = msgIdx >= 0 ? session.messages[msgIdx].content : '';
    if (msgIdx >= 0) {
      session.messages = session.messages.slice(0, msgIdx);
    }
    session.checkpoints = checkpoints.slice(0, cpIdx);
    deleteSessionKvCache(session.id);
    this.restoredKvBySession.delete(session.id);
    session.status = 'idle';
    session.activity = null;
    session.error = null;
    const estCtx = estimateTokens(session.messages);
    session.tokenEstimate = estCtx;
    session.usage = {
      ...session.usage,
      contextTokens: estCtx,
    };
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);

    return {
      session,
      restoredPrompt,
      filesRestored,
      removedFiles,
      restoredFilesCount,
    };
  }

  private hasCompactableHistory(session: AgentSession, excludeMessageId?: string): boolean {
    const { activeMessages } = getActiveWindowSlice(session.messages);
    const eligible = activeMessages.filter(
      (m) => !m.compacted && !m.compactedIntoId && (!excludeMessageId || m.id !== excludeMessageId)
    );
    if (eligible.length === 0) return false;
    const hasToolCalls = eligible.some((m) => (m.toolCalls?.length || 0) > 0);
    if (eligible.length >= 2) return true;
    if (hasToolCalls) return true;
    return estimateTokens(eligible) >= 800;
  }

  private acquireGpuSlot(
    session: AgentSession,
    modelAlias: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Aborted while waiting for GPU slot.'));
    }
    // Remote cloud provider models do not consume local VRAM or llama-server slots
    if (modelAlias && parseProviderModelAlias(modelAlias)) {
      return Promise.resolve(false);
    }

    const slotLimit = this.getModelParallelSlots(modelAlias);
    const canJoinActiveModel =
      this.gpuInFlight === 0 ||
      (this.gpuActiveModel === modelAlias &&
        this.gpuInFlight < slotLimit &&
        (this.gpuWaiters.length === 0 || this.gpuWaiters[0].modelAlias === modelAlias));

    if (canJoinActiveModel) {
      this.gpuActiveModel = modelAlias;
      this.gpuInFlight += 1;
      return Promise.resolve(true);
    }

    session.status = 'queued';
    session.activity =
      this.gpuActiveModel && this.gpuActiveModel !== modelAlias
        ? `Waiting for ${this.gpuActiveModel} to finish before loading ${modelAlias}...`
        : `Waiting for parallel slot (${this.gpuInFlight}/${slotLimit} active)...`;
    this.emit('session-update', session);

    return new Promise<boolean>((resolve, reject) => {
      const waiter = {
        modelAlias,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          if (signal?.aborted) {
            this.releaseGpuSlot();
            reject(new Error('Aborted while waiting for GPU slot.'));
            return;
          }
          resolve(true);
        },
      };
      const onAbort = () => {
        const idx = this.gpuWaiters.indexOf(waiter);
        if (idx >= 0) {
          this.gpuWaiters.splice(idx, 1);
          this.pumpGpuWaiters();
        }
        reject(new Error('Aborted while waiting for GPU slot.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.gpuWaiters.push(waiter);
    });
  }

  private releaseGpuSlot(): void {
    if (this.gpuInFlight > 0) {
      this.gpuInFlight -= 1;
    }
    if (this.gpuInFlight === 0) {
      this.gpuActiveModel = null;
    }
    this.pumpGpuWaiters();
  }

  private pumpGpuWaiters(): void {
    while (this.gpuWaiters.length > 0) {
      const head = this.gpuWaiters[0];
      const limit = this.getModelParallelSlots(head.modelAlias);
      if (this.gpuInFlight === 0) {
        this.gpuActiveModel = head.modelAlias;
        this.gpuInFlight = 1;
        this.gpuWaiters.shift();
        head.grant();
        continue;
      }
      if (this.gpuActiveModel === head.modelAlias && this.gpuInFlight < limit) {
        this.gpuInFlight += 1;
        this.gpuWaiters.shift();
        head.grant();
        continue;
      }
      break;
    }
  }

  private buildToolsForSession(
    session: AgentSession,
    maxContextTokens?: number
  ): BuiltinToolSpec[] {
    const isBuild = session.mode === 'build';
    const isTurbo = this.config.terminalPolicy === 'turbo';
    const isSwarm = Boolean(session.swarmContext);
    const isVerifier = session.swarmContext?.role === 'verifier';

    const tools: BuiltinToolSpec[] = [
      ...(!isTurbo && !isSwarm
        ? [
            {
              type: 'function' as const,
              function: {
                name: 'ask_question',
                description: isBuild
                  ? 'LAST RESORT ONLY in Build mode: ask the user clarifying multiple-choice questions ONLY when requirements have genuinely ambiguous, mutually exclusive product meanings or irreversible destructive impact. Do NOT use for routine technical decisions, coding/architecture choices, or asking permission to execute the requested task—decide autonomously and act.'
                  : 'Ask the user clarifying multiple-choice questions when planning requirements are underspecified. Provide 3 short options per question; the UI automatically includes a write-in Other option.',
                parameters: {
                  type: 'object',
                  properties: {
                    title: {
                      type: 'string',
                      description: 'Optional short heading summarizing what needs clarification',
                    },
                    questions: {
                      type: 'array',
                      description: '1 to 6 clarifying questions to present to the user',
                      items: {
                        type: 'object',
                        properties: {
                          question: {
                            type: 'string',
                            description: 'Short, clear plain-text question (1-2 sentences max)',
                          },
                          options: {
                            type: 'array',
                            items: { type: 'string' },
                            description:
                              'Provide 3 concise suggested choices (do not include an Other option; a write-in input is added automatically)',
                          },
                          is_multi_select: {
                            type: 'boolean',
                            description:
                              'Set true to let the user check multiple options; defaults to false (single choice)',
                          },
                        },
                        required: ['question', 'options'],
                      },
                    },
                  },
                  required: ['questions'],
                },
              },
            },
          ]
        : []),
      {
        type: 'function',
        function: {
          name: 'list_files',
          description:
            'List subdirectories and files in the active workspace root, a subdirectory, or an external directory path (~/... or absolute path, permission-gated).',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Optional directory path (workspace-relative, "~/...", or absolute path; defaults to workspace root ".")',
              },
              depth: {
                type: 'number',
                description: 'Optional directory traversal depth from 1 to 6 (defaults to 2 for root, 3 for subdirectories)',
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'find_files',
          description:
            'Deeply find files in the workspace or an external directory (~/... or absolute path, permission-gated) by glob pattern (e.g. "*.tsx", "**/mcp*") or filename/path substring.',
          parameters: {
            type: 'object',
            properties: {
              pattern: {
                type: 'string',
                description: 'Glob pattern or case-insensitive filename/path substring to match (omit to list all files)',
              },
              path: {
                type: 'string',
                description: 'Optional directory to search (workspace-relative, "~/...", or absolute path such as "~" or "~/Downloads")',
              },
              max_results: {
                type: 'number',
                description: 'Maximum file paths to return (default 120)',
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_file',
          description:
            'Read a file with line numbers (supports optional start_line and end_line, workspace-relative or ~/.../absolute paths outside the workspace). Also visually inspects image files (.jpg, .jpeg, .png, .webp, .gif, .bmp) directly when vision is enabled.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path (workspace-relative, "~/...", or absolute path outside the workspace)' },
              start_line: { type: 'number', description: 'Optional 1-indexed starting line number (text files only)' },
              end_line: { type: 'number', description: 'Optional 1-indexed ending line number (inclusive, text files only)' },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'view_image',
          description:
            'Visually inspect one or more image files (.jpg, .jpeg, .png, .webp, .gif, .bmp) in the workspace or at an external path. Loads the image(s) directly into your multimodal vision input so you can see photos, diagrams, UI screenshots, and text inside images without needing OCR.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Path to a single image file (workspace-relative, "~/...", or absolute path)',
              },
              paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional list of up to 6 image file paths to inspect together in one turn',
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search_files',
          description:
            'Deeply search text or regex patterns across the workspace or an external directory (returns file:line:text matches). Supports optional directory path and glob filters.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Text substring or regex pattern to search for across files' },
              path: { type: 'string', description: 'Optional directory or file path (workspace-relative, "~/...", or absolute path)' },
              glob: { type: 'string', description: 'Optional filename glob filter (for example "*.ts" or "*.py")' },
              regex: { type: 'boolean', description: 'Set true to force regex matching or false for literal matching' },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'check_installed',
          description:
            'Verify whether CLI binaries, desktop apps, distro packages (rpm/dpkg/pacman/brew/flatpak/snap), Python modules, Node packages, or native libraries are installed on this host or workspace. ALWAYS call this before claiming any tool, app, or library is not installed.',
          parameters: {
            type: 'object',
            properties: {
              names: {
                type: 'array',
                items: { type: 'string' },
                description: 'List of 1 to 16 binary, app, package, or library names to check (e.g. ["ffmpeg", "torch", "blender", "express"])',
              },
              kind: {
                type: 'string',
                enum: ['any', 'cli', 'package', 'python', 'node', 'library', 'app'],
                description: 'Optional scope filter; defaults to "any" (checks PATH, desktop apps, OS packages, Flatpak, Python, Node, and shared libs)',
              },
            },
            required: ['names'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'repo_map',
          description:
            'Generate a compact structural symbol map (classes, interfaces, types, exported functions, methods with line numbers) across the workspace or a subdirectory. Use this to orient quickly without reading whole files.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Optional relative file or subdirectory path (defaults to workspace root)',
              },
              max_files: {
                type: 'number',
                description: 'Max source files to scan (default 50, max 120)',
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'find_symbol',
          description:
            'Find definitions and references of a function, class, interface, type, or method across the workspace with exact file:line citations.',
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Exact symbol name to locate',
              },
              path: {
                type: 'string',
                description: 'Optional relative subdirectory to scope the search',
              },
            },
            required: ['name'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'get_diagnostics',
          description:
            'Run fast language diagnostics (tsc --noEmit, python py_compile/ruff, cargo check, go vet) on the workspace or a specific file and return structured file:line errors.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Optional relative file or directory path to filter diagnostics',
              },
            },
          },
        },
      },
      ...(!isVerifier
        ? [
            {
              type: 'function' as const,
              function: {
                name: 'manage_mcp',
                description:
                  'List all configured MCP servers (connected, disconnected, or errored) and connect any enabled MCP server on demand to expose its tools.',
                parameters: {
                  type: 'object',
                  properties: {
                    action: {
                      type: 'string',
                      enum: ['list', 'connect'],
                      description: 'Use "list" to inspect all configured MCP servers and their tools, or "connect" to start/connect a disconnected server.',
                    },
                    server: {
                      type: 'string',
                      description: 'MCP server ID or name to connect (required when action is "connect")',
                    },
                  },
                  required: ['action'],
                },
              },
            },
          ]
        : []),
      {
        type: 'function',
        function: {
          name: 'use_skill',
          description: 'Load full workflow instructions for an installed skill or plugin by name.',
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Skill or plugin name (for example "audit" or "test")',
              },
            },
            required: ['name'],
          },
        },
      },
      ...(!isVerifier
        ? [
            {
              type: 'function' as const,
              function: {
                name: 'update_task_list',
                description: 'Update the structured task checklist artifact shown in the Tasks panel.',
                parameters: {
                  type: 'object',
                  properties: {
                    items: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string' },
                          status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
                        },
                        required: ['label', 'status'],
                      },
                    },
                  },
                  required: ['items'],
                },
              },
            },
            ...(!isBuild
              ? [
                  {
                    type: 'function' as const,
                    function: {
                      name: 'save_implementation_plan',
                      description: 'Publish or update the structured implementation_plan.md artifact for human review.',
                      parameters: {
                        type: 'object',
                        properties: { markdown: { type: 'string' } },
                        required: ['markdown'],
                      },
                    },
                  },
                ]
              : []),
            {
              type: 'function' as const,
              function: {
                name: 'save_walkthrough',
                description: 'Publish or update the walkthrough.md artifact summarizing completed edits and verification.',
                parameters: {
                  type: 'object',
                  properties: { markdown: { type: 'string' } },
                  required: ['markdown'],
                },
              },
            },
          ]
        : []),
    ];

    if (isSwarm && this.swarmDelegate) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'post_message',
            description:
              'Post a message to the shared swarm board under your agent identity. Use @agent-name, @all, or @#channel to wake teammates.',
            parameters: {
              type: 'object',
              properties: {
                text: {
                  type: 'string',
                  description: 'Message text to post to the swarm board',
                },
                channel: {
                  type: 'string',
                  description: 'Optional channel name (default "general")',
                },
              },
              required: ['text'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'read_board',
            description:
              'Read recent messages posted to the shared swarm board across all agents.',
            parameters: {
              type: 'object',
              properties: {
                last: {
                  type: 'number',
                  description: 'Maximum number of recent messages to read (default 25)',
                },
                channel: {
                  type: 'string',
                  description: 'Optional channel name filter',
                },
              },
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'swarm_wait',
            description:
              'Wait briefly for a new message from another swarm agent on the shared board before continuing.',
            parameters: {
              type: 'object',
              properties: {
                timeout_sec: {
                  type: 'number',
                  description: 'Seconds to wait for new board activity (default 30, max 120)',
                },
                channel: {
                  type: 'string',
                  description: 'Optional channel name filter',
                },
              },
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'swarm_status',
            description:
              'Inspect current swarm members, roles, states, turn counts, and worktree paths.',
            parameters: {
              type: 'object',
              properties: {},
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'swarm_merge',
            description:
              'Integrate all swarm members\' git worktree branches back into the primary workspace (auto-commits pending work, merges each branch, aborts and reports on conflicts). Call once workers are finished.',
            parameters: {
              type: 'object',
              properties: {},
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'swarm_add_member',
            description:
              'Dynamically spawn a new helper worker inside the active swarm with a specific brief and optional role/model.',
            parameters: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Short lowercase slug name for the worker (e.g. "tests", "refactor-1").' },
                brief: { type: 'string', description: 'Clear assignment describing what this worker owns and what done looks like.' },
                role: { type: 'string', enum: ['worker', 'peer', 'verifier'], description: 'Optional worker role.' },
                model: { type: 'string', description: 'Optional model alias override.' },
              },
              required: ['name', 'brief'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'swarm_create_channel',
            description:
              'Create a dedicated channel on the swarm board (e.g. "backend", "tests") to organize sub-team discussion.',
            parameters: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Channel slug name without leading #.' },
                description: { type: 'string', description: 'Short topic description for the channel.' },
              },
              required: ['name'],
            },
          },
        }
      );
    }

    if (isBuild && !isVerifier) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'write_file',
            description:
              'Create or overwrite a file on disk (workspace-relative or ~/.../absolute path outside the workspace, permission-gated). ALWAYS call write_file or patch_file to apply code changes directly to files instead of pasting code blocks into your chat response.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'File path (workspace-relative, "~/...", or absolute path)' },
                content: { type: 'string', description: 'Full file contents to write' },
              },
              required: ['path', 'content'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'patch_file',
            description:
              'Edit an existing file on disk by replacing an exact text snippet (omit "N: " line numbers from read_file; supports workspace-relative or ~/.../absolute paths, permission-gated). ALWAYS call patch_file directly instead of pasting updated code or diffs in chat.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'File path (workspace-relative, "~/...", or absolute path)' },
                oldText: { type: 'string', description: 'Exact existing snippet to match (without line numbers)' },
                newText: { type: 'string', description: 'Replacement text' },
              },
              required: ['path', 'oldText', 'newText'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'run_command',
            description: 'Execute a real non-interactive bash shell command on this computer (starts in the active workspace by default, or in an optional cwd such as "~/Downloads" or any path). Use this to run builds, tests, git, file operations outside the workspace, package managers, and system inspection.',
            parameters: {
              type: 'object',
              properties: {
                command: { type: 'string', description: 'Non-interactive shell command to execute' },
                cwd: {
                  type: 'string',
                  description: 'Optional working directory (supports relative paths, "~/...", or absolute paths; defaults to active workspace)',
                },
                timeout_sec: {
                  type: 'number',
                  description: 'Optional idle timeout in seconds (10-600, default 120).',
                },
              },
              required: ['command'],
            },
          },
        }
      );
    } else if (isVerifier) {
      // Verifier is strictly read-only on files (no write_file/patch_file), but can run test/lint commands to verify outputs.
      tools.push({
        type: 'function',
        function: {
          name: 'run_command',
          description:
            'Run verification, test, lint, or read-only inspection commands inside the workspace (file editing tools are disabled for Verifier).',
          parameters: {
            type: 'object',
            properties: {
              command: { type: 'string', description: 'Verification shell command to execute' },
              cwd: {
                type: 'string',
                description: 'Optional working directory (defaults to active workspace)',
              },
              timeout_sec: {
                type: 'number',
                description: 'Optional idle timeout in seconds (10-600, default 120).',
              },
            },
            required: ['command'],
          },
        },
      });
    }

    // Append connected MCP tools using `mcp__<server>__<tool>` convention.
    // Skip for read-only verifiers, and omit duplicate `mcp__swarm__*` tools inside native swarm sessions.
    if (!isVerifier) {
      const ctxCap = maxContextTokens ?? session.contextBudget?.maxContextTokens ?? 32768;
      const MAX_ACTIVE_MCP_TOOLS =
        ctxCap <= 6144 ? 0 : ctxCap <= 8192 ? 4 : ctxCap <= 10240 ? 10 : ctxCap <= 16384 ? 16 : 24;
      for (const mcpTool of this.mcp.listAllTools().slice(0, MAX_ACTIVE_MCP_TOOLS)) {
        if (isSwarm && mcpTool.serverId.toLowerCase() === 'swarm') continue;
        const compactDesc =
          mcpTool.description.length > 160
            ? `${mcpTool.description.slice(0, 157).trimEnd()}...`
            : mcpTool.description;
        tools.push({
          type: 'function',
          function: {
            name: mcpTool.namespacedName,
            description: `[MCP:${mcpTool.serverId}] ${compactDesc}`,
            parameters: mcpTool.inputSchema,
          },
        });
      }

      // Append custom executable tools dropped into extensions/tools/ in snake_case
      for (const customTool of this.config.customTools || []) {
        const compactDesc =
          customTool.description.length > 160
            ? `${customTool.description.slice(0, 157).trimEnd()}...`
            : customTool.description;
        tools.push({
          type: 'function',
          function: {
            name: toSnakeToolName(customTool.name),
            description: `[Custom:${customTool.name}] ${compactDesc}`,
            parameters: {
              type: 'object',
              properties: {
                args: {
                  type: 'string',
                  description: 'Optional CLI arguments',
                },
                input: {
                  type: 'string',
                  description: 'Optional stdin text or JSON',
                },
              },
            },
          },
        });
      }
    }

    const disabled = new Set(
      (this.config.disabledTools || []).map((t) => normalizeUniversalName(t, t))
    );
    const active =
      disabled.size > 0
        ? tools.filter((t) => !disabled.has(normalizeUniversalName(t.function.name, t.function.name)))
        : tools;
    return active
      .map((t) => ({
        ...t,
        function: {
          ...t.function,
          parameters: sanitizeSchemaForLlama(t.function.parameters),
        },
      }))
      .sort((a, b) => {
        // In Build mode, never place ask_question at index 0 where small models over-attend to it
        if (isBuild) {
          if (a.function.name === 'ask_question' && b.function.name !== 'ask_question') return 1;
          if (b.function.name === 'ask_question' && a.function.name !== 'ask_question') return -1;
        }
        return compareAlphaNum(a.function.name, b.function.name);
      });
  }

  private buildToolingManifestPrompt(
    tools: BuiltinToolSpec[],
    workspacePath: string,
    maxContextTokens?: number,
    visionStatus?: { active: boolean; modelLooksVisionCapable: boolean; reason: string },
    sessionMode: AgentMode = 'build'
  ): string {
    const hasShellTool = tools.some((t) => t.function.name === 'run_command');
    const host = getHostEnvironmentSummary();
    const visionLines: string[] = [];
    if (visionStatus?.active) {
      visionLines.push(
        '',
        '## Multimodal Vision (Active)',
        '- You HAVE native multimodal vision enabled and CAN directly see images (.jpg, .jpeg, .png, .webp, .gif, .bmp).',
        '- Call `view_image({ path })` or `view_image({ paths: ["img1.jpg", "img2.jpg"] })` (or `read_file({ path })`) to visually inspect image files in the workspace. Never claim you cannot see images or fall back to OCR/tesseract when you can view them directly.'
      );
    } else if (visionStatus && !visionStatus.active && visionStatus.modelLooksVisionCapable) {
      visionLines.push(
        '',
        '## Multimodal Vision (Projector Not Loaded)',
        `- ${visionStatus.reason}`
      );
    }

    const executionContractLines: string[] =
      sessionMode === 'build' && hasShellTool
        ? [
            '',
            '## Real Computer & Tool Execution Contract (CRITICAL)',
            `- You are running LIVE on ${host.username}@${host.hostname} (${host.osName}, home ${host.homeDir}). Plain text in your reply NEVER runs commands or changes files.`,
            '- ACT FIRST via tools: do NOT narrate "Let me run..." and stop, do NOT paste bash snippets instead of calling `run_command`, and NEVER dump code blocks, diffs, or file contents into chat for the user to copy-paste when you can edit the file directly.',
            '- EDIT FILES ON DISK: for every requested code or config change, call `patch_file` or `write_file` directly (supports workspace-relative paths as well as `~/...` or absolute paths outside the workspace, subject to approval), then summarize concisely what you changed. Never ask the user to manually replace code in a file.',
            '- NEVER claim you ran a command, checked a file/directory, moved/created/edited/deleted/installed something, or verified an output unless a tool call in this conversation actually executed and returned that output.',
            '- FOLLOW THROUGH end-to-end: chain multiple tool calls until the full task is actually done AND verified on the real machine (e.g., verify file moves with `ls`, edits with tests/diagnostics, services with status checks), then report only observed exit codes and outputs.',
            `- Scope of tools: \`list_files\`, \`find_files\`, \`search_files\`, \`read_file\`, \`view_image\`, \`write_file\`, and \`patch_file\` default to Active Workspace (\`${workspacePath}\`) and also accept \`~/...\` or absolute paths outside the workspace when needed (permission-gated). Use \`run_command\` (with optional \`cwd\`, e.g. \`~/Downloads\` or \`~/llamero\`) for shell pipelines, git, moving/copying files, system services, or hardware inspection.`,
            '- Shell rules: `run_command` is non-interactive (`/bin/bash -lc` with enriched PATH). Never run interactive TTY commands (`vim`, `less`, `top` without `-b -n1`, password-prompting `sudo`); use non-interactive flags (`--no-pager`, `-y`, `sudo -n` to check passwordless sudo).',
            '',
            '## Autonomous Decision-Making & Stop-When-Done Discipline',
            '- DECIDE AUTONOMOUSLY: Make reasonable engineering, architecture, naming, and implementation choices yourself using codebase conventions. Do NOT bounce routine technical decisions back to the user or ask permission to execute what the user already asked for. Only call `ask_question` when requirements have genuinely ambiguous, mutually exclusive goals or high-risk irreversible impact.',
            '- DO NOT REPEAT COMPLETED WORK: Remember what you already inspected, edited, and verified in this conversation. Never re-read unchanged files, never repeat identical searches/directory listings, and never re-run passing builds or tests unless you made a new edit since the last run.',
            '- STOP WHEN DONE: As soon as the requested work is complete and verified, stop calling tools immediately and deliver a concise summary of what changed and what passed.',
          ]
        : [
            '',
            '## Read-Only Mode Rules',
            '- You are in READ-ONLY mode (`run_command`, `write_file`, and `patch_file` are disabled). Inspect files via read/search tools, and NEVER claim you ran shell commands or modified files—tell the user to switch to Build mode (`Tab`) if execution or edits are needed.',
          ];

    if (maxContextTokens !== undefined && maxContextTokens <= 6144) {
      return [
        '## Environment (Compact Context Mode)',
        `- Machine: ${host.username}@${host.hostname} | OS: ${host.osName} (${host.arch}) | Home: ${host.homeDir} | Workspace: ${workspacePath}`,
        `- Model context is ${maxContextTokens.toLocaleString()} tokens; verbose host inventory is omitted. Use \`list_files\`, \`search_files\`, \`read_file\`, \`view_image\`, \`patch_file\`, and \`run_command\` concisely.`,
        ...executionContractLines,
        ...visionLines,
      ].join('\n');
    }
    const wsOrientation = getWorkspaceOrientationSummary(workspacePath);
    const lines: string[] = [
      '## Host & Workspace Environment',
      `- Machine: ${host.username}@${host.hostname} | OS: ${host.osName} (${host.arch}) | Display: ${host.displayServer}${host.desktopEnvironment ? ` (${host.desktopEnvironment})` : ''} | Home: ${host.homeDir} | Shell: ${host.shell}`,
      ...(host.gpuSummary.length > 0 ? [`- GPUs: ${host.gpuSummary.join(' ; ')}`] : []),
      ...(host.commonUserDirs.length > 0 ? [`- Existing Home Dirs: ${host.commonUserDirs.join(', ')}`] : []),
      ...(host.osPackageManagers.length > 0
        ? [`- OS Package Managers: ${host.osPackageManagers.join(', ')}`]
        : []),
      ...(host.appPackageManagers.length > 0
        ? [`- Desktop App Managers: ${host.appPackageManagers.join(', ')}`]
        : []),
      ...(host.languageManagers.length > 0
        ? [`- Language Package Managers: ${host.languageManagers.join(', ')}`]
        : []),
      ...(host.containerRuntimes.length > 0
        ? [`- Container Runtimes: ${host.containerRuntimes.join(', ')}`]
        : []),
      ...(host.runtimes.length > 0 ? [`- Core CLIs: ${host.runtimes.join(', ')}`] : []),
      ...(wsOrientation ? wsOrientation.split('\n').map((l) => `- ${l}`) : []),
      ...executionContractLines,
      '',
      '## Package & Environment Disambiguation Rules',
      ...host.packageManagerGuide.map((rule) => `- ${rule}`),
      '- Never claim a file, app, binary, package, library, or MCP server is missing without checking first.',
      '- Always call `check_installed` first to verify installed software — it automatically inspects PATH binaries, OS packages (`rpm`/`dpkg`/`pacman`/`brew`), Flatpaks, Snaps, standalone `/opt` & AppImage installs, `.desktop` app launchers, Python venvs, Node `node_modules` / global npm, and native libraries in one call.',
      '- Navigate workspace files with `find_files`, `list_files`, `search_files`, `read_file` (with `start_line`/`end_line`), and `view_image` (for `.jpg`/`.png`/`.webp`/`.gif` files).',
      ...visionLines,
    ];

    // Keep skills compact (names only) — full instructions load on demand via `use_skill`
    const skills = this.config.slashCommands || [];
    if (skills.length > 0) {
      lines.push(
        `- Installed skills (load via \`use_skill({ name })\`): ${skills.map((s) => s.name).join(', ')}`
      );
    }

    // Summarize MCP servers compactly without duplicating full JSON tool schemas already passed in `tools`
    const mcpRuntimes = this.mcp.listRuntimes().filter((r) => r.enabled);
    const connectedMcps = mcpRuntimes.filter((r) => r.status === 'connected');
    const availableMcps = mcpRuntimes.filter((r) => r.status !== 'connected');
    if (connectedMcps.length > 0) {
      const summary = connectedMcps
        .map((r) => `${r.id} (${r.tools.length} tools)`)
        .join(', ');
      lines.push(`- Connected MCP servers (tools active as \`mcp__<server>__<tool>\`): ${summary}`);
    }
    if (availableMcps.length > 0) {
      const summary = availableMcps
        .map((r) => (r.authRequired ? `${r.id} [needs OAuth]` : r.id))
        .join(', ');
      lines.push(
        `- Available MCP servers (connect on demand via \`manage_mcp({ action: "connect", server: "<id>" })\`): ${summary}`
      );
    }

    return lines.join('\n');
  }

  private async runAgentTurn(session: AgentSession, attachments: string[]): Promise<void> {
    const controller = new AbortController();
    this.abortControllers.set(session.id, controller);

    try {
      const runtimeStatus = this.lifecycle.getStatus();
      const daemonCfg = this.lifecycle.getConfig();
      const isRemoteModel = Boolean(
        session.modelAlias && parseProviderModelAlias(session.modelAlias)
      );
      const modelAlias = isRemoteModel
        ? session.modelAlias
        : (session.modelAlias && daemonCfg.models[session.modelAlias] ? session.modelAlias : null) ||
          Object.keys(daemonCfg.models)[0];

      if (!modelAlias) {
        throw new Error('No model configured. Add a local GGUF in Model Config or sign in to a cloud provider in Settings.');
      }
      session.modelAlias = modelAlias;

      // If running on the local test harness (no physical llama-server binary yet) AND using a local model,
      // execute the local tool-driven harness; remote signed-in providers always execute live!
      if (!isRemoteModel && runtimeStatus.effectiveMode === 'harness') {
        await this.runLocalHarnessTurn(session, attachments, controller.signal);
        return;
      }

      // Live llama-server multi-turn OpenAI tool-calling loop
      const modeAgent =
        this.config.agents.find((a) => a.id === session.mode) ||
        this.config.agents.find((a) => a.id === session.agentId) ||
        this.config.agents[0];
      const persona = this.resolvePersonaProfile(session.personaId);
      if (
        !isRemoteModel &&
        runtimeStatus.effectiveMode === 'live' &&
        (runtimeStatus.state !== 'running' || runtimeStatus.activeAlias !== modelAlias)
      ) {
        let bootSlot = false;
        try {
          bootSlot = await this.acquireGpuSlot(session, modelAlias, controller.signal);
          session.activity = `Loading ${modelAlias} into llama-server...`;
          this.emit('session-update', session);
          await this.lifecycle.ensureModelReady(modelAlias, 'agent_turn');
        } finally {
          if (bootSlot) this.releaseGpuSlot();
        }
      }
      const preBudget = this.refreshSessionBudget(session);
      let inlineCharBudget = Math.min(48_000, Math.max(3_500, Math.floor(preBudget.maxContextTokens * 0.75)));
      const agentsMd = readAgentsMd(session.workspacePath);
      const attachmentBlocks: string[] = [];
      const agentsMdCap = Math.min(4000, Math.floor(inlineCharBudget * 0.3));
      inlineCharBudget -= agentsMd.exists ? Math.min(agentsMd.content.length, agentsMdCap) : 0;
      for (const rel of attachments.slice(0, 8)) {
        if (isImageFilePath(rel)) {
          // Image attachments are delivered as multimodal image_url content parts, never dumped as UTF-8 bytes
          continue;
        }
        try {
          const file = isUploadedAttachmentRef(rel)
            ? readAttachmentTextFile(session.workspacePath, rel)
            : readWorkspaceFile(session.workspacePath, rel);
          const take = Math.min(8000, Math.max(0, inlineCharBudget));
          if (take < 300) break;
          inlineCharBudget -= Math.min(take, file.content.length);
          const label = formatAttachmentDisplayName(file.relativePath);
          attachmentBlocks.push(`### Attached File: ${label} (${file.relativePath})\n\`\`\`\n${file.content.slice(0, take)}\n\`\`\``);
        } catch {
          // skip unreadable attachment
        }
      }

      const visionStatus = this.resolveSessionVisionStatus(modelAlias, isRemoteModel);
      let visionRuntimeDisabled = !visionStatus.active;

      const personaBlock = persona
        ? [
            '',
            `## Active Persona: ${persona.name}`,
            persona.systemPrompt,
            `Apply the "${persona.name}" persona's domain expertise, framing, and priorities to refine your work while strictly obeying the active ${session.mode.toUpperCase()} mode and its tool permissions.`,
          ].join('\n')
        : '';

      const agentsMdSnippet = agentsMd.exists
        ? agentsMd.content.length > agentsMdCap
          ? `${agentsMd.content.slice(0, agentsMdCap)}\n...[truncated — call read_file("AGENTS.md") for full contents]`
          : agentsMd.content
        : '';

      const swarmPromptBlock =
        session.swarmContext && this.swarmDelegate
          ? this.swarmDelegate.getSwarmPromptBlock(session)
          : '';

      const composeSystemPrompt = (currentTools: BuiltinToolSpec[]) =>
        [
          modeAgent?.systemPrompt || 'You are a helpful local coding agent.',
          personaBlock,
          swarmPromptBlock,
          `Active Workspace: ${session.workspacePath}`,
          `Current Mode: ${session.mode.toUpperCase()}`,
          persona ? `Active Persona: ${persona.name}` : '',
          this.config.terminalPolicy === 'turbo' || session.swarmContext
            ? 'Autonomous Execution: Active — do not pause to ask clarifying questions; execute and coordinate via tools.'
            : '',
          this.buildToolingManifestPrompt(
            currentTools,
            session.workspacePath,
            preBudget.maxContextTokens,
            visionRuntimeDisabled
              ? { ...visionStatus, active: false }
              : visionStatus,
            session.mode
          ),
          agentsMdSnippet ? `\n## Workspace AGENTS.md\n${agentsMdSnippet}` : '',
          attachmentBlocks.length > 0 ? `\n## Referenced Files\n${attachmentBlocks.join('\n\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n');

      let tools = this.buildToolsForSession(session, preBudget.maxContextTokens);
      let systemPrompt = composeSystemPrompt(tools);

      let budget = this.refreshSessionBudget(session);
      const lastUserMsg = [...session.messages].reverse().find((m) => m.role === 'user');

      // Build active LLM conversation starting strictly from the latest compaction checkpoint
      let nativeToolsDisabled = false;
      let conversation = this.buildConversationForLlm(session, systemPrompt, {
        visionEnabled: !visionRuntimeDisabled,
        nativeToolsDisabled,
      });
      let toolSchemaTokens = estimatePayloadTokens(tools);
      const preTurnTokens = Math.max(
        session.usage?.contextTokens || 0,
        estimatePayloadTokens(conversation) + toolSchemaTokens
      );

      // Pre-turn auto-compaction ONLY when there is actual compactable prior history (never stall Turn 1 on static overhead)
      if (
        budget.autoCompactEnabled &&
        preTurnTokens >= budget.autoCompactThresholdTokens &&
        this.hasCompactableHistory(session, lastUserMsg?.id) &&
        !controller.signal.aborted
      ) {
        await this.compactSession(session.id, {
          trigger: 'auto',
          preserveTrailingMessageId: lastUserMsg?.id,
          signal: controller.signal,
        });
        budget = this.refreshSessionBudget(session);
        conversation = this.buildConversationForLlm(session, systemPrompt, {
          visionEnabled: !visionRuntimeDisabled,
          nativeToolsDisabled,
        });
      }

      // Inspect earlier turns in this session so follow-up questions ("what did you change?")
      // are never misclassified as unbacked claims from Turn 1.
      let hasPriorSessionToolCalls = false;
      let hasPriorSessionMutations = false;
      for (const priorMsg of session.messages) {
        if (priorMsg.role !== 'assistant' || !priorMsg.toolCalls?.length) continue;
        for (const tc of priorMsg.toolCalls) {
          if (tc.status !== 'completed') continue;
          hasPriorSessionToolCalls = true;
          const resolvedPrior = this.resolveToolTarget(tc.name, tc.args || {});
          if (
            MUTATING_TOOL_KEYS.has(resolvedPrior.canonicalKey) ||
            resolvedPrior.sourceKind === 'mcp' ||
            resolvedPrior.sourceKind === 'custom'
          ) {
            hasPriorSessionMutations = true;
          }
        }
      }

      // Bounded tool/skill/MCP calling loop with loop-guard, cycle detection, and read deduplication
      const maxTurnSteps = session.swarmContext ? MAX_SWARM_STEPS_PER_TURN : MAX_AGENT_STEPS_PER_TURN;
      let turnStepCount = 0;
      let overflowRetries = 0;
      let stepsSinceLastCompact = 2;
      let turnEditedFiles = false;
      let turnToolCallsExecuted = 0;
      let turnMutatingOrShellCalls = 0;
      let executionGuardRetries = 0;
      let verifyAttempts = 0;
      const recentToolSignatures: string[] = [];
      const readDeduplicator = new TurnReadDeduplicator();
      let consecutiveErrorSteps = 0;
      let forceNoToolsWrapUp = false;
      while (!controller.signal.aborted) {
        let holdsGpuSlot = false;
        let rawToolCalls: Array<{ id: string; name: string; argsText: string }> = [];
        let exactInputTokens: number | null = null;
        let exactOutputTokens: number | null = null;
        let overflowErrorText: string | null = null;
        let toolCompatFallbackReason: string | null = null;
        let visionCompatFallbackReason: string | null = null;
        let capturedReasoning = '';
        let finishReason: string | null = null;
        let assistantMsg: AgentMessage | null = null;
        let lastActivityEmitAt = 0;

        const setActivity = (text: string | null, force = false) => {
          const now = Date.now();
          if (!force && session.activity === text) return;
          if (!force && now - lastActivityEmitAt < 320) return;
          lastActivityEmitAt = now;
          session.activity = text;
          this.emit('session-delta', {
            sessionId: session.id,
            messageId: assistantMsg?.id || '',
            delta: '',
            activity: text,
          });
        };

        try {
          holdsGpuSlot = await this.acquireGpuSlot(session, modelAlias, controller.signal);
          session.status = 'running';
          const estPromptTokens =
            estimatePayloadTokens(conversation) + (nativeToolsDisabled ? 0 : toolSchemaTokens);
          const curStatus = this.lifecycle.getStatus();
          const needsModelLoad =
            !isRemoteModel && (curStatus.state !== 'running' || curStatus.activeAlias !== modelAlias);
          if (
            !isRemoteModel &&
            !needsModelLoad &&
            this.getModelParallelSlots(modelAlias) === 1 &&
            this.lifecycle.getEffectiveMode() === 'live'
          ) {
            const kvKey = `${modelAlias}:${curStatus.readyAt ?? 0}`;
            if (this.restoredKvBySession.get(session.id) !== kvKey) {
              const kvStatus = getSessionKvCacheStatus(session.id, modelAlias);
              if (kvStatus.available && kvStatus.matchesModel) {
                session.activity = `Restoring warm KV cache (${(kvStatus.meta?.nSavedTokens || 0).toLocaleString()} tok)...`;
                this.emit('session-update', session);
                const restored = await restoreSessionKvCache(
                  this.lifecycle.getConfig().upstreamPort,
                  session.id,
                  modelAlias,
                  0,
                  controller.signal
                );
                if (restored.ok && restored.restored) {
                  this.lifecycle.addLog(
                    'info',
                    'kv-cache',
                    `Restored KV cache for session ${session.id} (${restored.nRestoredTokens ?? 0} tok in ${restored.timingMs ?? 0}ms)`
                  );
                }
              }
              this.restoredKvBySession.set(session.id, kvKey);
            }
          }
          session.activity = needsModelLoad
            ? `Loading ${modelAlias} into llama-server...`
            : `Processing prompt (~${estPromptTokens.toLocaleString()} tok)...`;

          assistantMsg = {
            id: makeId('msg'),
            role: 'assistant',
            content: '',
            agentId: session.mode,
            personaId: persona?.id ?? null,
            modelAlias,
            toolCalls: [],
            timestamp: Date.now(),
          };
          session.messages.push(assistantMsg);
          this.emit('session-update', session);

          const activeToolsPayload =
            forceNoToolsWrapUp || nativeToolsDisabled || tools.length === 0 ? undefined : tools;
          this.lifecycle.addLog(
            'info',
            'agent',
            `Dispatching turn for "${modelAlias}" (step=${turnStepCount + 1}/${maxTurnSteps}, messages=${conversation.length}, tools=${activeToolsPayload?.length ?? 0}${nativeToolsDisabled ? ' [text-fallback]' : ''}${forceNoToolsWrapUp ? ' [wrap-up]' : ''}, estTokens=${estPromptTokens.toLocaleString()}, ctxLimit=${budget.maxContextTokens.toLocaleString()})`
          );

          const requestPayload: Record<string, unknown> = {
            model: modelAlias,
            stream: true,
            messages: conversation,
          };
          if (!nativeToolsDisabled) {
            requestPayload.stream_options = { include_usage: true };
          }
          if (activeToolsPayload && activeToolsPayload.length > 0) {
            requestPayload.tools = activeToolsPayload;
            requestPayload.tool_choice = 'auto';
          }

          const res = await httpPostLocalStream(
            this.localPort,
            '/v1/chat/completions',
            requestPayload,
            controller.signal,
            !isRemoteModel
              ? () => {
                  const live = this.lifecycle.getLiveGenerationProgress(modelAlias);
                  return Boolean(live && Date.now() - live.updatedAt < 45_000);
                }
              : undefined
          );

          if (!res.ok) {
            const errTxt = (await res.readText().catch(() => `HTTP ${res.status}`)) || `HTTP ${res.status}`;
            if (isContextOverflowError(errTxt) && overflowRetries < 2) {
              overflowErrorText = errTxt;
            } else if (!visionRuntimeDisabled && isVisionUnsupportedError(errTxt)) {
              visionCompatFallbackReason = errTxt.slice(0, 260);
            } else if (
              !isRemoteModel &&
              !nativeToolsDisabled &&
              tools.length > 0 &&
              (res.status === 400 || res.status === 422 || res.status === 500) &&
              isToolCompatError(errTxt)
            ) {
              toolCompatFallbackReason = errTxt.slice(0, 260);
            } else {
              throw new Error(`llama-server proxy error (HTTP ${res.status}): ${errTxt}`);
            }
          }

          if (!overflowErrorText && !toolCompatFallbackReason && !visionCompatFallbackReason) {
            if (res.contentType.includes('application/json')) {
              // Handle non-streaming JSON responses cleanly instead of dropping them in the SSE parser
              const rawJson = await res.readText();
              const payload = JSON.parse(rawJson) as {
                error?: { message?: string } | string;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
                timings?: { prompt_n?: number; cache_n?: number; predicted_n?: number };
                choices?: Array<{
                  text?: string | null;
                  message?: {
                    content?: string | null;
                    reasoning_content?: string | null;
                    reasoning?: string | null;
                    thinking?: string | null;
                    tool_calls?: Array<{
                      id?: string;
                      function?: { name?: string; arguments?: string };
                    }>;
                  };
                }>;
              };
              if (payload.error) {
                const errMsg =
                  typeof payload.error === 'string'
                    ? payload.error
                    : payload.error.message || JSON.stringify(payload.error);
                if (isContextOverflowError(errMsg) && overflowRetries < 2) {
                  overflowErrorText = errMsg;
                } else if (!visionRuntimeDisabled && isVisionUnsupportedError(errMsg)) {
                  visionCompatFallbackReason = errMsg.slice(0, 260);
                } else if (
                  !isRemoteModel &&
                  !nativeToolsDisabled &&
                  tools.length > 0 &&
                  isToolCompatError(errMsg)
                ) {
                  toolCompatFallbackReason = errMsg.slice(0, 260);
                } else {
                  throw new Error(errMsg);
                }
              } else {
                const promptTok = extractExactPromptTokens(payload.usage, payload.timings);
                if (promptTok !== null) {
                  exactInputTokens = promptTok;
                }
                if (typeof payload.usage?.completion_tokens === 'number') {
                  exactOutputTokens = payload.usage.completion_tokens;
                } else if (typeof payload.timings?.predicted_n === 'number') {
                  exactOutputTokens = payload.timings.predicted_n;
                }
                const fr0 = (payload.choices?.[0] as { finish_reason?: string | null } | undefined)?.finish_reason;
                if (typeof fr0 === 'string') finishReason = fr0;
                const msg = payload.choices?.[0]?.message;
                const rText =
                  typeof msg?.reasoning_content === 'string'
                    ? msg.reasoning_content
                    : typeof msg?.reasoning === 'string'
                      ? msg.reasoning
                      : typeof msg?.thinking === 'string'
                        ? msg.thinking
                        : '';
                if (rText) {
                  capturedReasoning = rText;
                  if (this.config.showReasoningStream !== false) {
                    assistantMsg.reasoning = rText;
                    this.emit('session-delta', {
                      sessionId: session.id,
                      messageId: assistantMsg.id,
                      delta: '',
                      reasoningDelta: rText,
                    });
                  }
                }
                const msgContent =
                  typeof msg?.content === 'string'
                    ? msg.content
                    : typeof payload.choices?.[0]?.text === 'string'
                      ? payload.choices[0].text
                      : '';
                if (msgContent.length > 0) {
                  setActivity(null, true);
                  assistantMsg.content = msgContent;
                  this.emit('session-delta', {
                    sessionId: session.id,
                    messageId: assistantMsg.id,
                    delta: msgContent,
                  });
                }
                if (Array.isArray(msg?.tool_calls)) {
                  rawToolCalls = msg.tool_calls
                    .filter((tc) => Boolean(tc.function?.name))
                    .map((tc) => {
                      const rawArgs = (tc.function as { arguments?: unknown } | undefined)?.arguments;
                      const argsText =
                        typeof rawArgs === 'string'
                          ? rawArgs || '{}'
                          : rawArgs && typeof rawArgs === 'object'
                            ? JSON.stringify(rawArgs)
                            : '{}';
                      return {
                        id: tc.id || makeId('tc'),
                        name: tc.function?.name || '',
                        argsText,
                      };
                    });
                }
              }
            } else {
              const decoder = new TextDecoder();
              let buf = '';
              const tcAccum = new Map<number, AccumulatedToolCall>();
              let hasVisibleContent = false;

              const processSseLine = (line: string): boolean => {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) return false;
                const dataStr = trimmed.slice(5).trim();
                if (!dataStr || dataStr === '[DONE]') return false;
                let parsed: {
                  error?: { message?: string } | string;
                  usage?: {
                    prompt_tokens?: number;
                    completion_tokens?: number;
                    total_tokens?: number;
                  };
                  timings?: {
                    prompt_n?: number;
                    cache_n?: number;
                    predicted_n?: number;
                  };
                  choices?: Array<{
                    text?: string;
                    message?: {
                      content?: string;
                      reasoning_content?: string;
                      reasoning?: string;
                      thinking?: string;
                      tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        function?: { name?: string; arguments?: unknown };
                      }>;
                    };
                    delta?: {
                      content?: string;
                      reasoning_content?: string;
                      reasoning?: string;
                      thinking?: string;
                      tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        function?: { name?: string; arguments?: unknown };
                      }>;
                    };
                  }>;
                };
                try {
                  parsed = JSON.parse(dataStr);
                } catch {
                  return false;
                }
                if (parsed.error) {
                  const errMsg =
                    typeof parsed.error === 'string'
                      ? parsed.error
                      : parsed.error.message || JSON.stringify(parsed.error);
                  if (
                    isContextOverflowError(errMsg) &&
                    overflowRetries < 2
                  ) {
                    overflowErrorText = errMsg;
                    return true;
                  }
                  if (!visionRuntimeDisabled && isVisionUnsupportedError(errMsg)) {
                    visionCompatFallbackReason = errMsg.slice(0, 260);
                    return true;
                  }
                  if (
                    !isRemoteModel &&
                    !nativeToolsDisabled &&
                    tools.length > 0 &&
                    isToolCompatError(errMsg)
                  ) {
                    toolCompatFallbackReason = errMsg.slice(0, 260);
                    return true;
                  }
                  throw new Error(errMsg);
                }
                const promptTok = extractExactPromptTokens(parsed.usage, parsed.timings);
                if (promptTok !== null) {
                  exactInputTokens = promptTok;
                }
                if (typeof parsed.usage?.completion_tokens === 'number') {
                  exactOutputTokens = parsed.usage.completion_tokens;
                } else if (typeof parsed.timings?.predicted_n === 'number') {
                  exactOutputTokens = parsed.timings.predicted_n;
                }

                const choice = parsed.choices?.[0];
                const frS = (choice as { finish_reason?: string | null } | undefined)?.finish_reason;
                if (typeof frS === 'string') finishReason = frS;
                const delta = choice?.delta;
                const rChunk =
                  typeof delta?.reasoning_content === 'string'
                    ? delta.reasoning_content
                    : typeof delta?.reasoning === 'string'
                      ? delta.reasoning
                      : typeof delta?.thinking === 'string'
                        ? delta.thinking
                        : typeof choice?.message?.reasoning_content === 'string'
                          ? choice.message.reasoning_content
                          : '';
                if (rChunk) {
                  capturedReasoning += rChunk;
                  const estReasonTok = Math.max(1, Math.round(capturedReasoning.length / 4));
                  const thinkingLabel = `Thinking... (~${estReasonTok} tok)`;
                  if (this.config.showReasoningStream !== false) {
                    assistantMsg!.reasoning = (assistantMsg!.reasoning || '') + rChunk;
                    const now = Date.now();
                    const emitActivity =
                      !hasVisibleContent &&
                      (session.activity !== thinkingLabel && now - lastActivityEmitAt >= 320);
                    if (emitActivity) {
                      lastActivityEmitAt = now;
                      session.activity = thinkingLabel;
                    }
                    this.emit('session-delta', {
                      sessionId: session.id,
                      messageId: assistantMsg!.id,
                      delta: '',
                      reasoningDelta: rChunk,
                      ...(emitActivity ? { activity: thinkingLabel } : {}),
                    });
                  } else if (!hasVisibleContent) {
                    setActivity(thinkingLabel);
                  }
                }

                const contentChunk =
                  typeof delta?.content === 'string'
                    ? delta.content
                    : typeof choice?.message?.content === 'string'
                      ? choice.message.content
                      : typeof choice?.text === 'string'
                        ? choice.text
                        : '';
                if (contentChunk.length > 0) {
                  if (!hasVisibleContent) {
                    hasVisibleContent = true;
                    session.activity = null;
                  }
                  assistantMsg!.content += contentChunk;
                  this.emit('session-delta', {
                    sessionId: session.id,
                    messageId: assistantMsg!.id,
                    delta: contentChunk,
                    activity: null,
                  });
                }

                const incomingToolCalls = Array.isArray(delta?.tool_calls)
                  ? delta.tool_calls
                  : Array.isArray(choice?.message?.tool_calls)
                    ? choice.message.tool_calls
                    : null;
                if (incomingToolCalls && incomingToolCalls.length > 0) {
                  const latestToolName = accumulateStreamToolCallDeltas(tcAccum, incomingToolCalls);
                  if (latestToolName) {
                    setActivity(`Preparing tool call: ${latestToolName}...`);
                  }
                }
                return false;
              };

              let sawFirstChunk = false;
              let streamStalled = false;
              let stallTimer: NodeJS.Timeout | null = null;
              const resetStallTimer = () => {
                if (stallTimer) clearTimeout(stallTimer);
                const limitMs = sawFirstChunk ? 120_000 : 300_000;
                stallTimer = setTimeout(() => {
                  // If local llama-server is actively generating or evaluating prompt (e.g. buffering a --jinja tool call),
                  // re-arm the watchdog instead of killing a live slow generation!
                  if (!isRemoteModel) {
                    const live = this.lifecycle.getLiveGenerationProgress(modelAlias);
                    if (live && Date.now() - live.updatedAt < 45_000) {
                      resetStallTimer();
                      return;
                    }
                  }
                  streamStalled = true;
                  try {
                    res.stream.destroy(
                      new Error(
                        `Model "${modelAlias}" stream stalled with no tokens for ${Math.round(limitMs / 1000)}s — releasing GPU slot.`
                      )
                    );
                  } catch {
                    // ignore
                  }
                }, limitMs);
              };

              const onGenProgress = (prog: {
                alias: string;
                updatedAt: number;
                phase: 'prompt' | 'generate';
                tokensGenerated?: number;
                tokPerSec?: number;
                promptProgress?: number;
                promptTokens?: number;
              }) => {
                if (prog.alias !== modelAlias || controller.signal.aborted) return;
                resetStallTimer();
                if (prog.phase === 'prompt' && prog.promptProgress !== undefined) {
                  const pct = Math.min(100, Math.max(0, Math.round(prog.promptProgress * 100)));
                  const tokLabel = prog.promptTokens ? ` · ${prog.promptTokens.toLocaleString()} tok` : '';
                  setActivity(`Evaluating prompt (${pct}%${tokLabel})...`);
                } else if (prog.phase === 'generate' && prog.tokensGenerated !== undefined) {
                  const speedLabel = prog.tokPerSec ? ` · ${prog.tokPerSec.toFixed(1)} t/s` : '';
                  const activeTc = Array.from(tcAccum.values()).reverse().find((t) => t.name.length > 0);
                  if (activeTc) {
                    setActivity(`Preparing tool call: ${activeTc.name} (${prog.tokensGenerated} tok${speedLabel})...`);
                  } else {
                    setActivity(`Generating with ${modelAlias} (${prog.tokensGenerated} tok${speedLabel})...`);
                  }
                }
              };
              const onLifecycleStatus = (st: { state: string; activeAlias: string | null; lastError: string | null }) => {
                if (controller.signal.aborted) return;
                if (st.state !== 'running' || (st.activeAlias && st.activeAlias !== modelAlias)) {
                  try {
                    res.stream.destroy(
                      new Error(
                        st.lastError ||
                          `Model "${modelAlias}" stopped or unloaded mid-stream (state=${st.state}).`
                      )
                    );
                  } catch {
                    // ignore
                  }
                }
              };
              if (!isRemoteModel) {
                this.lifecycle.on('generation-progress', onGenProgress);
                this.lifecycle.on('status', onLifecycleStatus);
              }

              resetStallTimer();
              try {
                for await (const chunk of res.stream) {
                  sawFirstChunk = true;
                  resetStallTimer();
                  buf += decoder.decode(chunk as Buffer, { stream: true });
                  const lines = buf.split('\n');
                  buf = lines.pop() || '';
                  let shouldStop = false;
                  for (const line of lines) {
                    if (processSseLine(line)) {
                      shouldStop = true;
                      break;
                    }
                  }
                  if (
                    shouldStop ||
                    overflowErrorText ||
                    toolCompatFallbackReason ||
                    visionCompatFallbackReason
                  ) {
                    break;
                  }
                }
              } finally {
                if (stallTimer) clearTimeout(stallTimer);
                if (!isRemoteModel) {
                  this.lifecycle.off('generation-progress', onGenProgress);
                  this.lifecycle.off('status', onLifecycleStatus);
                }
              }
              if (streamStalled) {
                throw new Error(
                  `Model "${modelAlias}" stream stalled — aborted turn and released GPU slot.`
                );
              }
              buf += decoder.decode();
              if (
                !overflowErrorText &&
                !toolCompatFallbackReason &&
                !visionCompatFallbackReason &&
                buf.trim()
              ) {
                for (const line of buf.split('\n')) {
                  if (processSseLine(line)) break;
                }
              }
              rawToolCalls = Array.from(tcAccum.values()).filter((t) => t.name.length > 0);
            }

            if (assistantMsg.content) {
              assistantMsg.content = stripSpecialStopTokens(assistantMsg.content);
              const inlineThink = extractInlineReasoningTags(assistantMsg.content);
              if (inlineThink.reasoning) {
                capturedReasoning = capturedReasoning
                  ? `${capturedReasoning}\n\n${inlineThink.reasoning}`
                  : inlineThink.reasoning;
                assistantMsg.reasoning = capturedReasoning;
                assistantMsg.content = inlineThink.cleanedContent;
              }
            }

            if (rawToolCalls.length === 0 && assistantMsg.content) {
              const allowedNames = new Set(tools.map((t) => t.function.name));
              const fallback = extractFallbackTextToolCalls(assistantMsg.content, allowedNames);
              if (fallback.calls.length > 0) {
                rawToolCalls = fallback.calls;
                assistantMsg.content = fallback.cleanedContent;
              }
            }

            // finish_reason=length: generation hit n_ctx mid-<think> or mid tool-call JSON -> compact and retry
            // IMPORTANT: runs BEFORE reasoning-only fallback promotion so truncated <think> triggers compaction!
            if (
              !overflowErrorText &&
              !toolCompatFallbackReason &&
              !visionCompatFallbackReason &&
              !controller.signal.aborted &&
              finishReason === 'length' &&
              overflowRetries < 2
            ) {
              const brokenArgs = rawToolCalls.some((tc) => !tryParseToolArgsJson(tc.argsText || '{}').ok);
              if (
                brokenArgs ||
                (rawToolCalls.length === 0 && !assistantMsg.content.trim() && capturedReasoning.trim().length > 0)
              ) {
                overflowErrorText = 'Generation hit context window limit (finish_reason=length)';
                rawToolCalls = [];
              }
            }

            // If a reasoning model finished normally (not truncated by n_ctx) with only reasoning_content
            // and zero visible content/tools, surface the reasoning instead of leaving an empty bubble.
            if (
              !overflowErrorText &&
              !toolCompatFallbackReason &&
              !visionCompatFallbackReason &&
              rawToolCalls.length === 0 &&
              !assistantMsg.content.trim() &&
              capturedReasoning.trim()
            ) {
              assistantMsg.reasoning = capturedReasoning;
              assistantMsg.content = capturedReasoning.trim();
              this.emit('session-delta', {
                sessionId: session.id,
                messageId: assistantMsg.id,
                delta: assistantMsg.content,
                activity: null,
              });
            }

            // If a local llama-server returned HTTP 200 with 0 tokens while native tools were attached,
            // retry once in text tool-calling fallback mode before failing loudly.
            if (
              !overflowErrorText &&
              !toolCompatFallbackReason &&
              !visionCompatFallbackReason &&
              !controller.signal.aborted &&
              rawToolCalls.length === 0 &&
              !assistantMsg.content.trim() &&
              !capturedReasoning.trim()
            ) {
              if (!isRemoteModel && !nativeToolsDisabled && tools.length > 0) {
                toolCompatFallbackReason =
                  'llama-server returned an empty 0-token completion with native JSON tool definitions';
              } else {
                if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
                  session.messages.pop();
                }
                throw new Error(
                  `Model "${modelAlias}" returned an empty response (0 tokens). Open Logs to inspect llama-server output, or verify the GGUF chat template and context size.`
                );
              }
            }
          }
        } finally {
          if (holdsGpuSlot) {
            this.releaseGpuSlot();
          }
        }

        if (!assistantMsg) break;

        // Automatic fallback if upstream llama-server rejected image_url multimodal input (e.g. missing --mmproj)
        if (visionCompatFallbackReason) {
          visionRuntimeDisabled = true;
          if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
            session.messages.pop();
          }
          this.lifecycle.addLog(
            'warn',
            'vision',
            `Upstream rejected multimodal image input for "${modelAlias}" (${visionCompatFallbackReason}). Stripping image parts and retrying — verify --mmproj is configured for this model.`
          );
          const note =
            `[Vision unavailable on active server: "${modelAlias}" rejected image input (${visionCompatFallbackReason}). ` +
            `To enable direct image viewing, place the matching mmproj*.gguf alongside the model GGUF or configure --mmproj in Model Config and reload.]`;
          conversation = stripImagesFromConversation(conversation, note);
          session.activity = `Retrying ${modelAlias} without image input (missing --mmproj)...`;
          this.emit('session-update', session);
          continue;
        }

        // Automatic fallback retry if llama-server rejected native tools/GBNF or emitted 0 tokens with tools
        if (toolCompatFallbackReason) {
          nativeToolsDisabled = true;
          if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
            session.messages.pop();
          }
          this.lifecycle.addLog(
            'warn',
            'agent',
            `Native tool calling fallback triggered for "${modelAlias}" (${toolCompatFallbackReason}). Retrying with text tool-calling instructions.`
          );
          const fallbackSystem = `${systemPrompt}\n${buildTextToolPromptFallback(tools)}`;
          conversation = this.buildConversationForLlm(session, fallbackSystem, {
            midTurnContinuation: conversation.length > 2,
            visionEnabled: !visionRuntimeDisabled,
            nativeToolsDisabled: true,
          });
          session.activity = `Retrying ${modelAlias} in compatible tool mode...`;
          this.emit('session-update', session);
          continue;
        }

        // Automatic overflow recovery if upstream model rejected prompt for exceeding n_ctx
        if (overflowErrorText) {
          overflowRetries += 1;
          const observedCtx = extractContextLimitFromError(overflowErrorText);
          if (observedCtx && !isRemoteModel) {
            this.lifecycle.recordObservedRuntimeContext(modelAlias, observedCtx);
          }
          if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
            session.messages.pop();
          }
          this.lifecycle.addLog(
            'warn',
            'compaction',
            `Context overflow detected for "${modelAlias}" — running automatic compaction and retrying (${overflowRetries}/2).`
          );
          await this.compactSession(session.id, {
            trigger: 'overflow_recovery',
            preserveTrailingMessageId: overflowRetries === 1 ? lastUserMsg?.id : undefined,
            signal: controller.signal,
          });
          budget = this.refreshSessionBudget(session);
          const overflowSystem = nativeToolsDisabled
            ? `${systemPrompt}\n${buildTextToolPromptFallback(tools)}`
            : systemPrompt;
          conversation = this.buildConversationForLlm(session, overflowSystem, {
            midTurnContinuation: true,
            visionEnabled: !visionRuntimeDisabled,
            nativeToolsDisabled,
          });
          continue;
        }
        overflowRetries = 0;

        // Refresh budget after inference (captures real n_ctx / n_ctx_train probed on first model load)
        budget = this.refreshSessionBudget(session);

        const isExact = exactInputTokens !== null && exactOutputTokens !== null;
        const turnInput =
          exactInputTokens !== null
            ? exactInputTokens
            : estimatePayloadTokens(conversation) + (nativeToolsDisabled ? 0 : toolSchemaTokens);
        const turnOutput =
          exactOutputTokens !== null
            ? exactOutputTokens
            : estimateTextTokens(assistantMsg.content) +
              estimateTextTokens(capturedReasoning) +
              estimatePayloadTokens(rawToolCalls);
        assistantMsg.usage = {
          inputTokens: turnInput,
          outputTokens: turnOutput,
          totalTokens: turnInput + turnOutput,
          source: isExact ? 'exact' : 'estimated',
        };
        session.usage = {
          totalInputTokens: (session.usage?.totalInputTokens || 0) + turnInput,
          totalOutputTokens: (session.usage?.totalOutputTokens || 0) + turnOutput,
          contextTokens: turnInput + turnOutput,
          lastTurnInputTokens: turnInput,
          lastTurnOutputTokens: turnOutput,
          exact: isExact,
        };
        session.tokenEstimate = session.usage.contextTokens;

        if (rawToolCalls.length === 0 || forceNoToolsWrapUp) {
          // Execution Integrity & Follow-Through Guard: catch models that claim they ran commands/edits
          // without calling tools, announce "Let me check..." and stop, dump code blocks instead of editing files,
          // or paste bash instead of running it. Never fire during a forced loop/budget wrap-up turn.
          const hasShellTool = tools.some((t) => t.function.name === 'run_command');
          const hasEditTools = tools.some(
            (t) => t.function.name === 'patch_file' || t.function.name === 'write_file'
          );
          const unbacked =
            !forceNoToolsWrapUp && !controller.signal.aborted
              ? detectUnbackedActionResponse({
                  userPrompt: lastUserMsg?.content || '',
                  assistantText: assistantMsg.content || '',
                  mode: session.mode,
                  hasShellTool,
                  hasEditTools,
                  hasAnyTools: tools.length > 0,
                  turnToolCallsExecuted,
                  turnMutatingOrShellCalls,
                  turnEditedFiles,
                  hasPriorSessionToolCalls,
                  hasPriorSessionMutations,
                })
              : null;
          if (unbacked) {
            if (executionGuardRetries < 2) {
              executionGuardRetries += 1;
              this.lifecycle.addLog(
                'warn',
                'agent',
                `Execution guard triggered (${unbacked.reason}, retry ${executionGuardRetries}/2) for "${modelAlias}": ${unbacked.detail}`
              );
              const discardedText = assistantMsg.content || '';
              if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
                session.messages.pop();
              }
              conversation.push({ role: 'assistant', content: discardedText });
              const manualDirective = parseManualToolDirective(lastUserMsg?.content || '');
              const requestedToolName = manualDirective?.toolName || 'list_files';
              const guardPrompt =
                unbacked.reason === 'manual_tool_skipped'
                  ? manualDirective?.kind === 'init'
                    ? `[EXECUTION GUARD — /init MUST INSPECT & WRITE AGENTS.md] ${unbacked.detail} You are operating in \`${session.workspacePath}\`. Inspect the workspace with \`list_files\`/\`read_file\` if you have not already, then call \`write_file\` (or \`patch_file\`) right now to create or update \`AGENTS.md\` on disk in \`${session.workspacePath}\`.`
                    : `[EXECUTION GUARD — MANUAL TOOL INVOCATION REQUIRED] ${unbacked.detail} The user explicitly invoked \`${requestedToolName}\` in \`${session.workspacePath}\`. Call the \`${requestedToolName}\` tool right now and report its actual output instead of replying in prose.`
                  : unbacked.reason === 'phantom_claim'
                    ? `[EXECUTION GUARD — NO TOOLS WERE ACTUALLY RUN] ${unbacked.detail} Writing text NEVER executes commands or modifies files on this computer. You MUST actually invoke your tools (run_command, read_file, patch_file, write_file, list_files, check_installed) right now to perform the requested work and verify the real result. Do NOT report completion until the tools have actually executed.`
                    : unbacked.reason === 'stalled_intent'
                      ? `[EXECUTION GUARD — FOLLOW THROUGH] ${unbacked.detail} Do not stop after announcing your next step—invoke the required tool right now and carry the task all the way to verified completion.`
                      : unbacked.reason === 'narrated_code'
                        ? `[EXECUTION GUARD — EDIT THE FILE DIRECTLY, DO NOT PASTE CODE] ${unbacked.detail} You are in Build mode with live patch_file and write_file tools. Do NOT dump code blocks or diffs into chat for the user to copy-paste. Call patch_file or write_file right now to apply your changes directly to the file on disk (or run_command if the file is outside the active workspace), then briefly report what you changed.`
                        : `[EXECUTION GUARD — EXECUTE INSTEAD OF PRINTING] ${unbacked.detail} You are in Build mode with live run_command access on this computer. Invoke run_command right now to execute and verify the requested task instead of pasting shell commands for the user (unless interactive sudo/password input is genuinely required, in which case state that explicitly).`;
              const fallbackTagHint =
                unbacked.reason === 'manual_tool_skipped'
                  ? `<tool_call>{"name":"${requestedToolName}","arguments":{...}}</tool_call>`
                  : unbacked.reason === 'narrated_code'
                    ? `<tool_call>{"name":"patch_file","arguments":{"path":"...","oldText":"...","newText":"..."}}</tool_call> (or write_file with {"path":"...","content":"..."})`
                    : `<tool_call>{"name":"run_command","arguments":{"command":"..."}}</tool_call>`;
              conversation.push({
                role: 'user',
                content:
                  executionGuardRetries === 2 && !nativeToolsDisabled
                    ? `${guardPrompt}\nIf native tool calls are not triggering, emit a tool call block directly like: ${fallbackTagHint}`
                    : guardPrompt,
              });
              session.activity =
                unbacked.reason === 'manual_tool_skipped'
                  ? `Invoking ${requestedToolName} (${executionGuardRetries}/2)...`
                  : unbacked.reason === 'narrated_code'
                    ? `Applying code changes to disk (${executionGuardRetries}/2)...`
                    : `Enforcing real tool execution (${executionGuardRetries}/2)...`;
              this.emit('session-update', session);
              continue;
            }
            if (
              unbacked.reason === 'phantom_claim' ||
              unbacked.reason === 'narrated_code' ||
              unbacked.reason === 'manual_tool_skipped'
            ) {
              this.lifecycle.addLog(
                'warn',
                'agent',
                `Execution guard exhausted retries for "${modelAlias}" (${unbacked.detail}); flagging response.`
              );
              const notice =
                unbacked.reason === 'narrated_code'
                  ? '> **Execution Notice:** Code was shown above, but no workspace files were actually modified on disk during this turn.'
                  : '> **Execution Notice:** No shell commands or file edits were actually executed during this turn — verify before assuming any changes were applied.';
              assistantMsg.content = `${assistantMsg.content}\n\n---\n${notice}`.trim();
            }
          }

          // Bounded "Fix-Until-Green" Verification Loop (Build mode only, after file edits)
          if (
            session.mode === 'build' &&
            session.verification?.enabled &&
            session.verification.command.trim() &&
            turnEditedFiles &&
            !controller.signal.aborted
          ) {
            const maxAttempts = Math.max(1, Math.min(8, session.verification.maxAttempts || 3));
            session.activity = `Running verification: ${session.verification.command}`;
            this.emit('session-update', session);
            const vRes = await this.runSessionVerification(
              session.id,
              session.verification.command,
              controller.signal
            );
            if (vRes.passed) {
              session.verification = {
                ...session.verification,
                attemptsUsed: verifyAttempts,
              };
              if (assistantMsg) {
                assistantMsg.content = `${assistantMsg.content}\n\n---\n**Verification passed** (\`${session.verification.command}\`, ${vRes.durationMs}ms)`.trim();
              }
            } else {
              verifyAttempts += 1;
              session.verification = {
                ...session.verification,
                attemptsUsed: verifyAttempts,
              };
              if (verifyAttempts <= maxAttempts && !controller.signal.aborted) {
                const failFeedback = [
                  `[Fix-Until-Green Verification Failed — Attempt ${verifyAttempts}/${maxAttempts}]`,
                  `Command: \`${session.verification.command}\``,
                  `Exit code: ${vRes.exitCode}`,
                  '',
                  vRes.output || '(no output)',
                  '',
                  'Please inspect the failure above, fix the root cause, and ensure verification passes.',
                ].join('\n');
                if (assistantMsg) {
                  conversation.push({
                    role: 'assistant',
                    content: assistantMsg.content || '(completed edits)',
                  });
                }
                conversation.push({ role: 'user', content: failFeedback });
                saveSessionToDisk(session);
                this.emit('session-update', session);
                continue;
              }

              // Attempts exhausted
              if (session.verification.autoRewindOnExhausted) {
                const latestCp = [...(session.checkpoints || [])].reverse().find((c) => Boolean(c.treeSha));
                if (latestCp?.treeSha) {
                  const rew = restoreWorkspaceCheckpoint(session.workspacePath, latestCp.treeSha);
                  if (rew.restored && assistantMsg) {
                    assistantMsg.content = `${assistantMsg.content}\n\n---\n**Verification failed after ${maxAttempts} attempt(s)** (\`${session.verification.command}\`). Workspace files were automatically rewound to the pre-turn checkpoint.`.trim();
                  }
                }
              } else if (assistantMsg) {
                assistantMsg.content = `${assistantMsg.content}\n\n---\n**Verification failed after ${maxAttempts} attempt(s)** (\`${session.verification.command}\`, exit ${vRes.exitCode}).`.trim();
              }
            }
          }

          session.status = 'idle';
          session.activity = null;
          session.updatedAt = Date.now();
          saveSessionToDisk(session);
          this.emit('session-update', session);

          // Post-turn auto-compaction if this turn crossed the model's threshold AND there is compactable history
          if (
            budget.autoCompactEnabled &&
            session.usage.contextTokens >= budget.autoCompactThresholdTokens &&
            this.hasCompactableHistory(session) &&
            !controller.signal.aborted
          ) {
            await this.compactSession(session.id, {
              trigger: 'auto',
              signal: controller.signal,
            });
          }

          break;
        }

        // Pre-parse tool arguments FIRST so loop detection, read deduplication, and assistant.tool_calls
        // all operate on canonical sorted-key JSON and normalized tool identities.
        const preparedCalls = rawToolCalls.map((tc) => {
          const parsedResult = tryParseToolArgsJson(tc.argsText || '{}');
          const safeArgsJson = parsedResult.ok
            ? JSON.stringify(parsedResult.value)
            : JSON.stringify({ _invalid_json: (tc.argsText || '').slice(0, 300) });
          const resolvedTool = this.resolveToolTarget(
            tc.name,
            parsedResult.ok ? parsedResult.value : {}
          );
          const callSignature = canonicalizeToolCallSignature(
            resolvedTool.canonicalKey,
            parsedResult.ok ? parsedResult.value : null,
            tc.argsText || ''
          );
          return { tc, parsedResult, safeArgsJson, resolvedTool, callSignature };
        });

        turnStepCount += 1;

        // Canonical loop, cycle (A->B->A->B, A->B->C->A->B->C), & turn-step ceiling guard
        const batchSignature = preparedCalls.map((p) => p.callSignature).join('|');
        if (batchSignature) {
          recentToolSignatures.push(batchSignature);
        }
        const loopCheck = detectToolCallLoop(recentToolSignatures);
        const hitStepLimit = turnStepCount > maxTurnSteps;

        if (loopCheck.action === 'stop' || hitStepLimit) {
          const reasonLabel = hitStepLimit
            ? `reached the ${maxTurnSteps}-step per-turn safety limit`
            : loopCheck.reason || 'repeated tool call loop detected';
          this.lifecycle.addLog(
            'warn',
            'agent',
            `Loop/step guard triggered for session ${session.id}: ${reasonLabel} (${batchSignature.slice(0, 120)}).`
          );
          if (session.messages[session.messages.length - 1]?.id === assistantMsg.id) {
            session.messages.pop();
          }
          forceNoToolsWrapUp = true;
          const wrapPrompt = `[Harness Guard — Tools Disabled] Stopped further tool execution because: ${reasonLabel}. Do NOT attempt any more tool calls. Provide a concise, honest final response summarizing what was already completed, verified, or blocked.`;
          const lastConv = conversation[conversation.length - 1];
          if (lastConv && lastConv.role === 'user' && typeof lastConv.content === 'string') {
            lastConv.content = `${lastConv.content}\n\n${wrapPrompt}`;
          } else {
            conversation.push({ role: 'user', content: wrapPrompt });
          }
          session.activity = 'Wrapping up final response...';
          this.emit('session-update', session);
          continue;
        }

        // Execute requested tool calls with permission checks & unchanged-read deduplication
        if (nativeToolsDisabled) {
          const textCallBlocks = preparedCalls
            .map(
              ({ tc, safeArgsJson }) =>
                `<tool_call>{"name":${JSON.stringify(tc.name)},"arguments":${safeArgsJson}}<\/tool_call>`
            )
            .join('\n');
          conversation.push({
            role: 'assistant',
            content: [assistantMsg.content, textCallBlocks].filter(Boolean).join('\n'),
          });
        } else {
          conversation.push({
            role: 'assistant',
            content: assistantMsg.content || null,
            tool_calls: preparedCalls.map(({ tc, safeArgsJson }) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: safeArgsJson },
            })),
          });
        }

        let pausedForPlanReview = false;
        const pendingBatchImages: LoadedVisionImage[] = [];
        const fallbackUserResults: string[] = [];
        for (const { tc, parsedResult, resolvedTool, callSignature } of preparedCalls) {
          if (controller.signal.aborted) break;
          if (!parsedResult.ok) {
            const badRec: ToolCallRecord = {
              id: tc.id,
              name: tc.name,
              displayName: tc.name,
              args: {},
              status: 'error',
              output: `Invalid JSON tool arguments (${parsedResult.error}). Re-issue this tool call with valid JSON; for large edits use patch_file in smaller chunks.`,
            } as ToolCallRecord;
            assistantMsg.toolCalls = assistantMsg.toolCalls || [];
            assistantMsg.toolCalls.push(badRec);
            if (nativeToolsDisabled) {
              fallbackUserResults.push(`[Tool Result: ${tc.name}]\n${badRec.output}`);
            } else {
              conversation.push({ role: 'tool', tool_call_id: tc.id, content: badRec.output || '' });
            }
            continue;
          }

          const parsedArgs = parsedResult.value;
          const dupCheck = readDeduplicator.checkDuplicate(resolvedTool.canonicalKey, callSignature);
          let rec: ToolCallRecord;
          if (dupCheck.duplicate) {
            rec = {
              id: tc.id,
              name: tc.name,
              displayName: resolvedTool.displayName,
              sourceKind: resolvedTool.sourceKind,
              sourceLabel: resolvedTool.sourceLabel,
              args: parsedArgs,
              status: 'completed',
              output: dupCheck.shortCircuitOutput,
              durationMs: 0,
            };
            assistantMsg.toolCalls = assistantMsg.toolCalls || [];
            assistantMsg.toolCalls.push(rec);
            this.emit('session-update', session);
          } else {
            rec = await this.executeToolWithPolicy(
              session,
              assistantMsg,
              tc.id,
              tc.name,
              parsedArgs,
              controller.signal,
              pendingBatchImages,
              !visionRuntimeDisabled
            );
            if (rec.status === 'completed') {
              turnToolCallsExecuted += 1;
              readDeduplicator.invalidateIfMutating(resolvedTool.canonicalKey, resolvedTool.sourceKind);
              readDeduplicator.recordCompleted(
                resolvedTool.canonicalKey,
                callSignature,
                turnStepCount,
                resolvedTool.displayName
              );
              if (
                MUTATING_TOOL_KEYS.has(resolvedTool.canonicalKey) ||
                resolvedTool.sourceKind === 'mcp' ||
                resolvedTool.sourceKind === 'custom'
              ) {
                turnMutatingOrShellCalls += 1;
              }
            }
            if (
              rec.status === 'completed' &&
              (resolvedTool.canonicalKey === 'write-file' || resolvedTool.canonicalKey === 'patch-file')
            ) {
              turnEditedFiles = true;
            }
          }

          const loopNudge =
            loopCheck.action === 'warn'
              ? `\n\n[Loop Guard Warning] ${loopCheck.reason}. Do NOT repeat this exact call again — either take a different next action or deliver your concise final response now.`
              : turnStepCount === maxTurnSteps - 1
                ? '\n\n[Step Budget Notice] You have 1 tool step remaining in this turn. Wrap up and deliver your final response immediately after this.'
                : '';
          if (nativeToolsDisabled) {
            fallbackUserResults.push(`[Tool Result: ${tc.name}]\n${rec.output || '(no output)'}${loopNudge}`);
          } else {
            conversation.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: `${rec.output || ''}${loopNudge}`,
            });
          }
          if (
            resolvedTool.canonicalKey === 'save-implementation-plan' &&
            session.mode === 'plan'
          ) {
            pausedForPlanReview = true;
          }
        }

        if (nativeToolsDisabled && fallbackUserResults.length > 0) {
          conversation.push({
            role: 'user',
            content: fallbackUserResults.join('\n\n'),
          });
        }

        // Inject any images loaded by view_image / read_file in a single follow-up multimodal user turn
        // (after all role:"tool" messages for this assistant batch, matching llama-server & OpenAI specs)
        if (pendingBatchImages.length > 0 && !visionRuntimeDisabled) {
          const cappedImgs = pendingBatchImages.slice(0, 6);
          const summaryLines = cappedImgs.map((img) => `- ${formatLoadedImageSummary(img)}`).join('\n');
          conversation.push({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `[Visual inspection — ${cappedImgs.length} image(s) loaded by your tool call above]\n${summaryLines}\n\nExamine the image(s) directly and continue answering the user's request.`,
              },
              ...cappedImgs.map((img) => ({
                type: 'image_url',
                image_url: { url: img.dataUrl },
              })),
            ],
          });
        }

        const batchToolCalls = assistantMsg.toolCalls || [];
        if (batchToolCalls.length > 0 && batchToolCalls.every((r) => r.status === 'error')) {
          consecutiveErrorSteps += 1;
        } else {
          consecutiveErrorSteps = 0;
        }
        if (consecutiveErrorSteps >= 4) {
          this.lifecycle.addLog(
            'warn',
            'agent',
            `Error-streak guard triggered for session ${session.id}: ${consecutiveErrorSteps} consecutive tool batches failed.`
          );
          forceNoToolsWrapUp = true;
          const errWrapPrompt = `[Harness Guard — Tools Disabled] ${consecutiveErrorSteps} consecutive tool calls failed without progress. Stop calling tools and concisely report the blocker and what was already completed.`;
          const lastConvErr = conversation[conversation.length - 1];
          if (lastConvErr && lastConvErr.role === 'user' && typeof lastConvErr.content === 'string') {
            lastConvErr.content = `${lastConvErr.content}\n\n${errWrapPrompt}`;
          } else {
            conversation.push({ role: 'user', content: errWrapPrompt });
          }
          saveSessionToDisk(session);
          this.emit('session-update', session);
          continue;
        }

        // Refresh tools & system prompt manifest in case manage_mcp or lazy MCP execution connected new MCP tools mid-turn
        const refreshedTools = this.buildToolsForSession(session);
        if (refreshedTools.length !== tools.length) {
          tools = refreshedTools;
          toolSchemaTokens = estimatePayloadTokens(tools);
          systemPrompt = composeSystemPrompt(tools);
          const effectiveSys = nativeToolsDisabled
            ? `${systemPrompt}\n${buildTextToolPromptFallback(tools)}`
            : systemPrompt;
          if (conversation[0] && conversation[0].role === 'system') {
            const rebuiltHead = this.buildConversationForLlm(session, effectiveSys, {
              nativeToolsDisabled,
            })[0];
            if (rebuiltHead) conversation[0] = rebuiltHead;
          }
        }

        const nextPayloadTokens =
          estimatePayloadTokens(conversation) + (nativeToolsDisabled ? 0 : toolSchemaTokens);
        stepsSinceLastCompact += 1;
        const exactBase = (exactInputTokens ?? 0) + (exactOutputTokens ?? 0);
        const addedToolTokens = rawToolCalls.reduce((sum, tc) => {
          const r = assistantMsg?.toolCalls?.find((x) => x.id === tc.id);
          return sum + estimateTextTokens(r?.output || '');
        }, 0);
        const updatedCtx = Math.max(
          exactBase > 0 ? exactBase + addedToolTokens : 0,
          estimateTokens(session.messages),
          nextPayloadTokens
        );
        const lastRec = assistantMsg.toolCalls?.[assistantMsg.toolCalls.length - 1];
        const carryChars = Math.min(2800, Math.floor(budget.maxContextTokens * 0.25));
        const latestToolCarryover = lastRec?.output
          ? `[${lastRec.name}] ${lastRec.output.slice(0, carryChars)}`
          : undefined;
        session.tokenEstimate = updatedCtx;
        session.usage.contextTokens = updatedCtx;
        session.updatedAt = Date.now();
        if (pausedForPlanReview) {
          session.status = 'awaiting_plan_review';
          session.activity = null;
          saveSessionToDisk(session);
          this.emit('session-update', session);
          break;
        }

        // Mid-turn Llamero auto-compaction: prune old tool outputs first, then compact with LLM if over threshold
        budget = this.refreshSessionBudget(session);
        if (
          budget.autoCompactEnabled &&
          updatedCtx >= budget.autoCompactThresholdTokens &&
          (stepsSinceLastCompact >= 2 || updatedCtx >= Math.floor(budget.maxContextTokens * 0.9)) &&
          this.hasCompactableHistory(session) &&
          !controller.signal.aborted
        ) {
          stepsSinceLastCompact = 0;
          const { activeMessages } = getActiveWindowSlice(session.messages);
          const { prunedCount } = this.pruneOldToolOutputs(activeMessages, budget);
          const reattachPendingImages = (conv: Array<Record<string, unknown>>) => {
            if (pendingBatchImages.length === 0 || visionRuntimeDisabled) return conv;
            const cappedImgs = pendingBatchImages.slice(0, 6);
            const summaryLines = cappedImgs.map((img) => `- ${formatLoadedImageSummary(img)}`).join('\n');
            conv.push({
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `[Visual inspection — ${cappedImgs.length} image(s) loaded by your tool call above]\n${summaryLines}\n\nExamine the image(s) directly and continue answering the user's request.`,
                },
                ...cappedImgs.map((img) => ({
                  type: 'image_url',
                  image_url: { url: img.dataUrl },
                })),
              ],
            });
            return conv;
          };
          const midTurnSys = nativeToolsDisabled
            ? `${systemPrompt}\n${buildTextToolPromptFallback(tools)}`
            : systemPrompt;
          if (prunedCount > 0) {
            const rebuilt = reattachPendingImages(
              this.buildConversationForLlm(session, midTurnSys, {
                midTurnContinuation: true,
                visionEnabled: !visionRuntimeDisabled,
                preserveLatestToolOutputs: true,
                nativeToolsDisabled,
              })
            );
            const afterPruneTokens = estimatePayloadTokens(rebuilt) + (nativeToolsDisabled ? 0 : toolSchemaTokens);
            if (afterPruneTokens < Math.floor(budget.autoCompactThresholdTokens * 0.85)) {
              conversation = rebuilt;
              session.usage.contextTokens = afterPruneTokens;
              session.tokenEstimate = afterPruneTokens;
              saveSessionToDisk(session);
              this.emit('session-update', session);
              continue;
            }
          }
          await this.compactSession(session.id, {
            trigger: 'auto',
            signal: controller.signal,
          });
          budget = this.refreshSessionBudget(session);
          conversation = reattachPendingImages(
            this.buildConversationForLlm(session, midTurnSys, {
              midTurnContinuation: true,
              recentToolCarryover: latestToolCarryover,
              visionEnabled: !visionRuntimeDisabled,
              nativeToolsDisabled,
            })
          );
        }

        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const lastMsg = session.messages[session.messages.length - 1];
        if (
          lastMsg &&
          lastMsg.role === 'assistant' &&
          !lastMsg.content.trim() &&
          !lastMsg.reasoning?.trim() &&
          (!lastMsg.toolCalls || lastMsg.toolCalls.length === 0)
        ) {
          session.messages.pop();
        }
        session.status = 'error';
        session.activity = null;
        session.error = err instanceof Error ? err.message : 'Agent execution error.';
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    } finally {
      if (this.abortControllers.get(session.id) === controller) {
        this.abortControllers.delete(session.id);
      }
      // Defensive guardrail: never leave a session stuck in running/queued/compacting once the turn exits
      if (
        session.status === 'running' ||
        session.status === 'queued' ||
        session.status === 'compacting'
      ) {
        session.status = 'idle';
        session.activity = null;
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
      this.emit('session-turn-complete', {
        sessionId: session.id,
        status: session.status,
        error: session.error || null,
        aborted: controller.signal.aborted,
        usage: session.usage,
      });
      if (this.config.hooks && this.config.hooks.some((h) => h.enabled && h.event === 'TurnComplete')) {
        void runLifecycleHooks(this.config.hooks, {
          event: 'TurnComplete',
          workspacePath: session.workspacePath,
          sessionId: session.id,
          turnStatus: controller.signal.aborted ? 'aborted' : session.status,
        }).catch((e) => this.lifecycle.addLog("warn", "agent", `Background task failed: ${e instanceof Error ? e.message : String(e)}`));
      }
      if (
        !controller.signal.aborted &&
        session.status === 'idle' &&
        !parseProviderModelAlias(session.modelAlias) &&
        this.lifecycle.getEffectiveMode() === 'live' &&
        this.lifecycle.getStatus().state === 'running' &&
        this.lifecycle.getStatus().activeAlias === session.modelAlias &&
        this.getModelParallelSlots(session.modelAlias) === 1 &&
        (session.usage?.contextTokens || 0) >= 2048
      ) {
        const upPort = this.lifecycle.getConfig().upstreamPort;
        void saveSessionKvCache(upPort, session.id, session.modelAlias).catch((e) => this.lifecycle.addLog("warn", "kv-cache", `KV cache save failed: ${e instanceof Error ? e.message : String(e)}`));
      }
    }
  }

  /**
   * Deterministic real-workspace workflow when llama-server binary is not installed yet
   * (local subprocess harness mode). Actually reads real workspace files, exercises
   * Llamero permission rules, updates Llamero artifacts, and streams via the
   * local harness /v1/chat/completions endpoint.
   */
  private async runLocalHarnessTurn(
    session: AgentSession,
    attachments: string[],
    signal: AbortSignal
  ): Promise<void> {
    let holdsGpuSlot = false;
    holdsGpuSlot = await this.acquireGpuSlot(session, session.modelAlias, signal);
    try {
      session.status = 'running';
      this.emit('session-update', session);

      const lastUser = [...session.messages].reverse().find((m) => m.role === 'user');
      let budget = this.refreshSessionBudget(session);
      const preHarnessTokens = Math.max(
        session.usage?.contextTokens || 0,
        estimateTokens(session.messages)
      );
      if (
        budget.autoCompactEnabled &&
        preHarnessTokens >= budget.autoCompactThresholdTokens &&
        this.hasCompactableHistory(session, lastUser?.id) &&
        !signal.aborted
      ) {
        await this.compactSession(session.id, {
          trigger: 'auto',
          preserveTrailingMessageId: lastUser?.id,
          holdGpuSlot: true,
          signal,
        });
        budget = this.refreshSessionBudget(session);
        session.status = 'running';
      }

      const prompt = lastUser?.content || '';
      const activePersona = this.resolvePersonaProfile(session.personaId);
      const assistantMsg: AgentMessage = {
        id: makeId('msg'),
        role: 'assistant',
        content: '',
        agentId: session.mode,
        personaId: activePersona?.id ?? null,
        modelAlias: session.modelAlias,
        toolCalls: [],
        timestamp: Date.now(),
      };
      session.messages.push(assistantMsg);
      this.emit('session-update', session);

      // 1. Always inspect the real local workspace first
      await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'list-files', {});

      // If user attached files, read the first attached file via real read-file tool
      if (attachments.length > 0) {
        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'read-file', {
          path: attachments[0],
        });
      }

      // If running in Plan mode on an initial request or when the prompt asks for clarifying questions,
      // exercise the real multi-question interactive popup (3 options + write-in per question) before drafting the plan.
      const lower = prompt.toLowerCase();
      const userTurnCount = session.messages.filter((m) => m.role === 'user').length;
      const shouldAskClarifying =
        !session.swarmContext &&
        this.config.terminalPolicy !== 'turbo' &&
        ((session.mode === 'plan' && userTurnCount === 1 && !lower.includes('approved')) ||
          lower.includes('ask me') ||
          lower.includes('clarify') ||
          lower.includes('multi-question') ||
          lower.includes('multiple choice')) &&
        !signal.aborted;

      let clarifiedNotes = '';
      if (shouldAskClarifying) {
        // Release GPU slot while awaiting human input so other sessions are never blocked
        if (holdsGpuSlot) {
          holdsGpuSlot = false;
          this.releaseGpuSlot();
        }
        try {
          const qRec = await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'ask-question', {
            title: 'Clarify Scope Before Planning',
            questions: [
              {
                question: 'Which delivery approach should we prioritize for this task?',
                options: [
                  '(Recommended) Balanced minimal diff with tests',
                  'Fast prototype first, refine later',
                  'Comprehensive refactor with full documentation',
                ],
                is_multi_select: false,
              },
              {
                question: 'Which areas should be included in verification?',
                options: [
                  'Typecheck & production build',
                  'UI layout & responsive polish',
                  'Security & edge-case checks',
                ],
                is_multi_select: true,
              },
            ],
          });
          if (signal.aborted || qRec.status === 'error') {
            return;
          }
          if (qRec.output) {
            clarifiedNotes = qRec.output;
          }
        } finally {
          if (!signal.aborted) {
            holdsGpuSlot = await this.acquireGpuSlot(session, session.modelAlias, signal);
            session.status = 'running';
            this.emit('session-update', session);
          }
        }
      }

      // Check if user asked to run a shell command (exercises real workspace approval gate)
      if (
        !session.swarmContext &&
        session.mode === 'build' &&
        (lower.includes('git status') || lower.includes('test') || lower.includes('build') || lower.includes('run '))
      ) {
        const cmd = lower.includes('git status') ? 'git status -s' : 'npm run lint';
        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'run-command', {
          command: cmd,
        }, signal);
      }

      // In Swarm harness mode, read and post an initial status message to the shared board
      if (session.swarmContext && this.swarmDelegate && !signal.aborted) {
        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'read_board', { last: 10 }, signal);
      }

      // Update live Task Checklist artifact (only enter Plan Review halt in Plan mode)
      const isPlanFlow = !session.swarmContext && session.mode === 'plan';

      const tasks: TaskChecklistItem[] = isPlanFlow
        ? [
            { id: 't1', label: 'Inspect workspace layout and referenced files', status: 'done' },
            { id: 't2', label: 'Draft implementation plan artifact for review', status: 'done' },
            { id: 't3', label: 'Await human review comments or Build approval', status: 'in_progress' },
          ]
        : [
            { id: 't1', label: 'Inspect workspace layout and active context', status: 'done' },
            { id: 't2', label: 'Execute requested build & verification checks', status: 'done' },
            { id: 't3', label: 'Publish Walkthrough artifact summary', status: 'done' },
          ];

      await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'update-task-list', {
        items: tasks,
      });

      if (isPlanFlow) {
        const tree = flattenWorkspaceFiles(listWorkspaceTree(session.workspacePath)).slice(0, 10);
        const planMd = [
          `# Implementation Plan — ${session.title}`,
          ...(activePersona ? ['', `**Persona Refinement:** ${activePersona.name}`] : []),
          '',
          '## Request Summary',
          prompt,
          ...(clarifiedNotes ? ['', '## User Preferences & Answers', clarifiedNotes] : []),
          '',
          '## Inspected Workspace Context',
          ...tree.map((f) => `- \`${f}\``),
          '',
          '## Proposed Execution Steps',
          '1. Review target files and verify existing interfaces before editing.',
          '2. Apply focused, minimal diffs confined strictly to the active workspace.',
          '3. Run build/typecheck verification and publish a Walkthrough artifact.',
          '',
          '## Verification Strategy',
          '- Inspect pending changes in the Changes diff tab and run project verification commands.',
        ].join('\n');

        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'save-implementation-plan', {
          markdown: planMd,
        });
      } else {
        const walkMd = [
          `# Walkthrough — ${session.title}`,
          '',
          '## Summary',
          `Completed turn in **Build** mode${activePersona ? ` with the **${activePersona.name}** persona` : ''} against \`${session.workspacePath}\` using model \`${session.modelAlias}\`.`,
          '',
          '## Actions Executed',
          ...(assistantMsg.toolCalls || []).map(
            (tc) => `- \`${tc.name}\` — ${tc.status}${tc.durationMs !== undefined ? ` (${tc.durationMs} ms)` : ''}`
          ),
          '',
          '## Next Steps',
          '- Connect your local `llama-server` binary on Fedora 45 (or switch Execution Mode to Live) for full GGUF inference.',
        ].join('\n');

        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'save-walkthrough', {
          markdown: walkMd,
        });
      }

      // Stream response through Llamad's local /v1/chat/completions proxy so lifecycle + tok/s telemetry stay active
      let exactInputTokens: number | null = null;
      let exactOutputTokens: number | null = null;

      const modeAgent =
        this.config.agents.find((a) => a.id === session.mode) || this.config.agents[0];
      const harnessSystemPrompt = [
        modeAgent?.systemPrompt || '',
        activePersona ? `\n## Active Persona: ${activePersona.name}\n${activePersona.systemPrompt}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const res = await fetch(`http://127.0.0.1:${this.localPort}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.LLAMERO_DESKTOP_TOKEN
            ? { 'X-Llamero-Desktop-Token': process.env.LLAMERO_DESKTOP_TOKEN }
            : {}),
        },
        body: JSON.stringify({
          model: session.modelAlias,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            ...(harnessSystemPrompt ? [{ role: 'system', content: harnessSystemPrompt }] : []),
            { role: 'user', content: prompt },
          ],
        }),
        signal,
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as {
                usage?: { prompt_tokens?: number; completion_tokens?: number };
                timings?: { prompt_n?: number; cache_n?: number; predicted_n?: number };
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const promptTok = extractExactPromptTokens(parsed.usage, parsed.timings);
              if (promptTok !== null) {
                exactInputTokens = promptTok;
              }
              if (typeof parsed.usage?.completion_tokens === 'number') {
                exactOutputTokens = parsed.usage.completion_tokens;
              } else if (typeof parsed.timings?.predicted_n === 'number') {
                exactOutputTokens = parsed.timings.predicted_n;
              }
              const delta = parsed.choices?.[0]?.delta?.content;
              if (typeof delta === 'string') {
                assistantMsg.content += delta;
                this.emit('session-delta', {
                  sessionId: session.id,
                  messageId: assistantMsg.id,
                  delta,
                });
              }
            } catch {
              // ignore
            }
          }
        }
      }

      if (session.swarmContext && this.swarmDelegate && !signal.aborted) {
        const summaryLine =
          assistantMsg.content.trim().split('\n')[0]?.slice(0, 260) ||
          `Completed harness inspection for ${session.swarmContext.memberName}.`;
        await this.executeToolWithPolicy(
          session,
          assistantMsg,
          makeId('tc'),
          'post_message',
          { text: `[${session.swarmContext.role}] ${summaryLine}` },
          signal
        );
      }

      if (isPlanFlow) {
        assistantMsg.content +=
          '\n\nI have published an **Implementation Plan** in the Artifacts panel. Click any section to leave inline review comments, or click **Approve & Build** to proceed.';
        session.status = 'awaiting_plan_review';
      } else {
        session.status = 'idle';
      }

      const toolContextTokens = (assistantMsg.toolCalls || []).reduce(
        (sum, tc) => sum + estimateTextTokens(tc.output || ''),
        0
      );
      const priorCtx = estimateTokens(session.messages.slice(0, -1));
      const isExact = exactInputTokens !== null && exactOutputTokens !== null;
      const turnInput = exactInputTokens !== null ? exactInputTokens : priorCtx + toolContextTokens;
      const turnOutput =
        exactOutputTokens !== null ? exactOutputTokens : estimateTextTokens(assistantMsg.content);

      assistantMsg.usage = {
        inputTokens: turnInput,
        outputTokens: turnOutput,
        totalTokens: turnInput + turnOutput,
        source: isExact ? 'exact' : 'estimated',
      };
      session.usage = {
        totalInputTokens: (session.usage?.totalInputTokens || 0) + turnInput,
        totalOutputTokens: (session.usage?.totalOutputTokens || 0) + turnOutput,
        contextTokens: Math.max(turnInput + turnOutput, estimateTokens(session.messages)),
        lastTurnInputTokens: turnInput,
        lastTurnOutputTokens: turnOutput,
        exact: isExact,
      };
      session.tokenEstimate = session.usage.contextTokens;
      budget = this.refreshSessionBudget(session);
      session.updatedAt = Date.now();
      saveSessionToDisk(session);
      this.emit('session-update', session);

      if (
        budget.autoCompactEnabled &&
        session.usage.contextTokens >= budget.autoCompactThresholdTokens &&
        this.hasCompactableHistory(session) &&
        !signal.aborted &&
        !isPlanFlow
      ) {
        await this.compactSession(session.id, {
          trigger: 'auto',
          holdGpuSlot: true,
          signal,
        });
      }
    } finally {
      if (holdsGpuSlot) {
        this.releaseGpuSlot();
      }
    }
  }

  private resolveToolTarget(
    toolName: string,
    args: Record<string, unknown>
  ): {
    canonicalKey: string;
    sourceKind: ToolSourceKind;
    sourceLabel: string;
    displayName: string;
    mcpTool?: ReturnType<McpManager['findTool']>;
    customTool?: NonNullable<HarnessConfig['customTools']>[number];
  } {
    const rawTrimmed = toolName.trim();
    const normKebab = normalizeUniversalName(rawTrimmed, rawTrimmed);
    const normSnake = toSnakeToolName(rawTrimmed);

    // 1. Built-in tool canonicalization + standard cross-client aliases (Llamero, llama.cpp)
    const builtinAliasMap: Record<string, { key: string; label: string }> = {
      list_files: { key: 'list-files', label: 'list_files' },
      list_dir: { key: 'list-files', label: 'list_files' },
      ls: { key: 'list-files', label: 'list_files' },
      find_files: { key: 'find-files', label: 'find_files' },
      glob: { key: 'find-files', label: 'find_files' },
      find_by_name: { key: 'find-files', label: 'find_files' },
      find: { key: 'find-files', label: 'find_files' },
      read_file: { key: 'read-file', label: 'read_file' },
      read: { key: 'read-file', label: 'read_file' },
      view_file: { key: 'read-file', label: 'read_file' },
      cat: { key: 'read-file', label: 'read_file' },
      view_image: { key: 'view-image', label: 'view_image' },
      view_images: { key: 'view-image', label: 'view_image' },
      inspect_image: { key: 'view-image', label: 'view_image' },
      read_image: { key: 'view-image', label: 'view_image' },
      see_image: { key: 'view-image', label: 'view_image' },
      open_image: { key: 'view-image', label: 'view_image' },
      show_image: { key: 'view-image', label: 'view_image' },
      search_files: { key: 'search-files', label: 'search_files' },
      grep: { key: 'search-files', label: 'search_files' },
      grep_search: { key: 'search-files', label: 'search_files' },
      rg: { key: 'search-files', label: 'search_files' },
      find_in_files: { key: 'search-files', label: 'search_files' },
      check_installed: { key: 'check-installed', label: 'check_installed' },
      repo_map: { key: 'repo-map', label: 'repo_map' },
      symbol_map: { key: 'repo-map', label: 'repo_map' },
      find_symbol: { key: 'find-symbol', label: 'find_symbol' },
      goto_definition: { key: 'find-symbol', label: 'find_symbol' },
      get_diagnostics: { key: 'get-diagnostics', label: 'get_diagnostics' },
      diagnostics: { key: 'get-diagnostics', label: 'get_diagnostics' },
      inspect_environment: { key: 'check-installed', label: 'check_installed' },
      check_environment: { key: 'check-installed', label: 'check_installed' },
      verify_installed: { key: 'check-installed', label: 'check_installed' },
      manage_mcp: { key: 'manage-mcp', label: 'manage_mcp' },
      list_mcps: { key: 'manage-mcp', label: 'manage_mcp' },
      list_mcp_servers: { key: 'manage-mcp', label: 'manage_mcp' },
      connect_mcp: { key: 'manage-mcp', label: 'manage_mcp' },
      discover_mcps: { key: 'manage-mcp', label: 'manage_mcp' },
      write_file: { key: 'write-file', label: 'write_file' },
      write: { key: 'write-file', label: 'write_file' },
      create_file: { key: 'write-file', label: 'write_file' },
      patch_file: { key: 'patch-file', label: 'patch_file' },
      edit_file: { key: 'patch-file', label: 'patch_file' },
      edit: { key: 'patch-file', label: 'patch_file' },
      str_replace: { key: 'patch-file', label: 'patch_file' },
      replace_file_content: { key: 'patch-file', label: 'patch_file' },
      run_command: { key: 'run-command', label: 'run_command' },
      bash: { key: 'run-command', label: 'run_command' },
      shell: { key: 'run-command', label: 'run_command' },
      execute_command: { key: 'run-command', label: 'run_command' },
      terminal: { key: 'run-command', label: 'run_command' },
      use_skill: { key: 'use-skill', label: 'use_skill' },
      load_skill: { key: 'use-skill', label: 'use_skill' },
      invoke_skill: { key: 'use-skill', label: 'use_skill' },
      skill: { key: 'use-skill', label: 'use_skill' },
      update_task_list: { key: 'update-task-list', label: 'update_task_list' },
      save_implementation_plan: { key: 'save-implementation-plan', label: 'save_implementation_plan' },
      save_walkthrough: { key: 'save-walkthrough', label: 'save_walkthrough' },
      ask_question: { key: 'ask-question', label: 'ask_question' },
      ask_questions: { key: 'ask-question', label: 'ask_question' },
      ask_user: { key: 'ask-question', label: 'ask_question' },
      ask_user_question: { key: 'ask-question', label: 'ask_question' },
      request_user_input: { key: 'ask-question', label: 'ask_question' },
      clarify_with_user: { key: 'ask-question', label: 'ask_question' },
      post_message: { key: 'swarm-post', label: 'post_message' },
      swarm_post: { key: 'swarm-post', label: 'post_message' },
      message_board_post: { key: 'swarm-post', label: 'post_message' },
      board_post: { key: 'swarm-post', label: 'post_message' },
      read_board: { key: 'swarm-read', label: 'read_board' },
      swarm_read: { key: 'swarm-read', label: 'read_board' },
      message_board_read: { key: 'swarm-read', label: 'read_board' },
      board_read: { key: 'swarm-read', label: 'read_board' },
      swarm_wait: { key: 'swarm-wait', label: 'swarm_wait' },
      message_board_wait: { key: 'swarm-wait', label: 'swarm_wait' },
      board_wait: { key: 'swarm-wait', label: 'swarm_wait' },
      swarm_status: { key: 'swarm-status', label: 'swarm_status' },
      swarm_merge: { key: 'swarm-merge', label: 'swarm_merge' },
      swarm_merge_branches: { key: 'swarm-merge', label: 'swarm_merge' },
      swarm_add_member: { key: 'swarm-add-member', label: 'swarm_add_member' },
      swarm_create_channel: { key: 'swarm-create-channel', label: 'swarm_create_channel' },
    };

    const builtinHit = builtinAliasMap[normSnake];
    if (builtinHit) {
      if (builtinHit.key === 'use-skill') {
        const pickedSkill = String(args.name || args.skill || '').trim();
        return {
          canonicalKey: 'use-skill',
          sourceKind: 'skill',
          sourceLabel: 'Skill',
          displayName: pickedSkill || 'use_skill',
        };
      }
      return {
        canonicalKey: builtinHit.key,
        sourceKind: 'builtin',
        sourceLabel: 'Tool',
        displayName: builtinHit.label,
      };
    }

    // 2. Connected MCP server tools (`mcp__server__tool`, `mcp-server-tool`, `server:tool`, or bare name)
    const mcpTool = this.mcp.findTool(rawTrimmed);
    if (mcpTool) {
      return {
        canonicalKey: mcpTool.namespacedName,
        sourceKind: 'mcp',
        sourceLabel: `MCP · ${mcpTool.serverName}`,
        displayName: mcpTool.rawName || mcpTool.name,
        mcpTool,
      };
    }

    // 2b. Configured (possibly disconnected) MCP server tool call -> allow lazy on-demand connection in mcp.callTool
    const inferredMcpServerId = this.mcp.inferServerIdFromToolName(rawTrimmed);
    if (inferredMcpServerId) {
      const rt = this.mcp.findServerByQuery(inferredMcpServerId);
      return {
        canonicalKey: rawTrimmed,
        sourceKind: 'mcp',
        sourceLabel: `MCP · ${rt?.name || inferredMcpServerId}`,
        displayName: rawTrimmed,
      };
    }

    // 3. Custom executable tools in extensions/tools/
    const customTool = (this.config.customTools || []).find(
      (t) =>
        t.name === rawTrimmed ||
        t.name === normKebab ||
        toSnakeToolName(t.name) === normSnake
    );
    if (customTool) {
      return {
        canonicalKey: customTool.name,
        sourceKind: 'custom',
        sourceLabel: 'Custom Tool',
        displayName: customTool.name,
        customTool,
      };
    }

    // 4. Direct skill name call fallback (if a model calls a skill name directly as a tool)
    const directSkill = (this.config.slashCommands || []).find(
      (s) =>
        s.name.toLowerCase() === rawTrimmed.toLowerCase() ||
        normalizeUniversalName(s.name, s.name) === normKebab ||
        toSnakeToolName(s.name) === normSnake
    );
    if (directSkill) {
      return {
        canonicalKey: 'use-skill',
        sourceKind: 'skill',
        sourceLabel: 'Skill',
        displayName: directSkill.name,
      };
    }

    return {
      canonicalKey: normKebab,
      sourceKind: normKebab.startsWith('mcp-') ? 'mcp' : 'builtin',
      sourceLabel: normKebab.startsWith('mcp-') ? 'MCP' : 'Tool',
      displayName: rawTrimmed,
    };
  }

  private mapToolToPermission(
    resolved: ReturnType<AgentOrchestrator['resolveToolTarget']>,
    args: Record<string, unknown>,
    workspacePath: string
  ): { action: PermissionAction; resource: string; isOutsideWorkspace?: boolean } | null {
    const checkPath = (rawTarget: string): { resource: string; outside: boolean } => {
      const trimmed = rawTarget.trim();
      if (!trimmed || trimmed === '.' || trimmed === './') {
        return { resource: '*', outside: false };
      }
      if (isUploadedAttachmentRef(trimmed)) {
        return { resource: trimmed, outside: false };
      }
      try {
        const res = isPathOutsideWorkspace(workspacePath, trimmed);
        return {
          resource: res.resolvedPath || trimmed,
          outside: res.outside,
        };
      } catch {
        return { resource: trimmed, outside: false };
      }
    };

    const key = resolved.canonicalKey;
    if (key === 'read-file' || key === 'view-image') {
      const candidatePaths: string[] = [];
      if (Array.isArray(args.paths)) {
        for (const p of args.paths) {
          const s = String(p || '').trim();
          if (s) candidatePaths.push(s);
        }
      }
      const single = String(
        args.path || args.file_path || args.image_path || args.filename || ''
      ).trim();
      if (single && !candidatePaths.includes(single)) {
        candidatePaths.unshift(single);
      }
      if (candidatePaths.length === 0) {
        return { action: 'read', resource: '*', isOutsideWorkspace: false };
      }
      const checked = candidatePaths.map(checkPath);
      const firstOutside = checked.find((c) => c.outside);
      if (firstOutside) {
        return { action: 'read', resource: firstOutside.resource, isOutsideWorkspace: true };
      }
      return { action: 'read', resource: checked[0].resource, isOutsideWorkspace: false };
    }
    if (key === 'list-files' || key === 'find-files' || key === 'search-files') {
      const subPath = String(
        args.path || args.file_path || args.filename || args.dir || args.directory || '.'
      ).trim();
      const checked = checkPath(subPath);
      return {
        action: 'read',
        resource: checked.resource,
        isOutsideWorkspace: checked.outside,
      };
    }
    if (
      key === 'check-installed' ||
      key === 'manage-mcp' ||
      key === 'use-skill'
    ) {
      return { action: 'read', resource: '*' };
    }
    if (key === 'write-file' || key === 'patch-file') {
      const target = String(args.path || args.file_path || args.filename || '').trim();
      if (!target) {
        return { action: 'edit', resource: '*', isOutsideWorkspace: false };
      }
      const checked = checkPath(target);
      return {
        action: 'edit',
        resource: checked.resource,
        isOutsideWorkspace: checked.outside,
      };
    }
    if (key === 'run-command') {
      return { action: 'shell', resource: String(args.command || args.cmd || args.script || '*') };
    }
    if (resolved.sourceKind === 'mcp') {
      return { action: 'mcp', resource: resolved.mcpTool?.namespacedName || key };
    }
    if (resolved.customTool) {
      return { action: 'shell', resource: `tool:${resolved.customTool.name}` };
    }
    // Artifact updates (update-task-list, save-implementation-plan, save-walkthrough) are internal state updates
    return null;
  }

  private async executeToolWithPolicy(
    session: AgentSession,
    assistantMsg: AgentMessage,
    toolCallId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    pendingImages?: LoadedVisionImage[],
    visionEnabledOverride?: boolean
  ): Promise<ToolCallRecord> {
    const resolved = this.resolveToolTarget(toolName, args);
    const rec: ToolCallRecord = {
      id: toolCallId,
      name: resolved.canonicalKey === 'use-skill' ? `skill:${resolved.displayName}` : toolName,
      displayName: resolved.displayName,
      sourceKind: resolved.sourceKind,
      sourceLabel: resolved.sourceLabel,
      args,
      status: 'running',
    };
    assistantMsg.toolCalls = assistantMsg.toolCalls || [];
    assistantMsg.toolCalls.push(rec);

    // Defense-in-depth: read-only Verifier role in a Swarm cannot edit workspace files, publish mutating artifacts, or invoke MCP/custom script tools
    if (
      session.swarmContext?.role === 'verifier' &&
      (resolved.canonicalKey === 'write-file' ||
        resolved.canonicalKey === 'patch-file' ||
        resolved.canonicalKey === 'save-implementation-plan' ||
        resolved.canonicalKey === 'save-walkthrough' ||
        Boolean(resolved.mcpTool) ||
        resolved.sourceKind === 'mcp' ||
        Boolean(resolved.customTool))
    ) {
      rec.status = 'denied';
      rec.output =
        'Blocked: Verifier swarm agents are strictly read-only on files and cannot invoke MCP or custom tools. Report issues to the board via post_message instead.';
      this.emit('session-update', session);
      return rec;
    }

    // Defense-in-depth: Plan mode is strictly read-only on workspace files and shell execution
    // even if a model emits raw fallback text tool calls for write_file, patch_file, or run_command.
    if (
      session.mode === 'plan' &&
      (resolved.canonicalKey === 'write-file' ||
        resolved.canonicalKey === 'patch-file' ||
        resolved.canonicalKey === 'run-command')
    ) {
      rec.status = 'denied';
      rec.output =
        'Blocked: Plan mode is strictly read-only and cannot modify workspace files or run shell commands. Use save_implementation_plan to propose your plan, or ask the user to switch to Build mode.';
      this.emit('session-update', session);
      return rec;
    }

    // Declarative PreToolUse lifecycle hooks (exit code 2 blocks tool execution)
    if (this.config.hooks && this.config.hooks.length > 0) {
      const preHook = await runLifecycleHooks(this.config.hooks, {
        event: 'PreToolUse',
        workspacePath: session.workspacePath,
        sessionId: session.id,
        toolName,
        canonicalKey: resolved.canonicalKey,
        toolArgs: args,
      });
      if (preHook.blocked) {
        rec.status = 'denied';
        rec.output = preHook.blockReason || 'Blocked by PreToolUse hook.';
        this.emit('session-update', session);
        return rec;
      }
    }

    const permTarget = this.mapToolToPermission(resolved, args, session.workspacePath);
    if (permTarget) {
      const sessionAllowed = this.sessionAllowedPermissions.get(session.id) || new Set<string>();
      const verdict = evaluatePermission({
        action: permTarget.action,
        resource: permTarget.resource,
        rules: this.config.permissions,
        terminalPolicy: this.config.terminalPolicy,
        sessionAllowedKeys: sessionAllowed,
        isOutsideWorkspace: permTarget.isOutsideWorkspace,
      });

      rec.matchedRule = verdict.matchedRule;

      if (verdict.effect === 'deny') {
        rec.status = 'denied';
        rec.output = `Blocked by permission rule (${verdict.matchedRule}).`;
        this.emit('session-update', session);
        return rec;
      }

      if (verdict.effect === 'ask') {
        const approvalId = makeId('apr');
        rec.status = 'pending_approval';
        rec.approvalId = approvalId;
        rec.approvalReason = `Requires confirmation (${verdict.matchedRule})`;
        session.status = 'awaiting_approval';

        const approval: PendingApproval = {
          id: approvalId,
          sessionId: session.id,
          toolCallId,
          toolName: `${resolved.sourceLabel}: ${resolved.displayName}`,
          action: permTarget.action,
          resource: permTarget.resource,
          args,
          reason: rec.approvalReason,
          matchedRule: verdict.matchedRule,
        };

        this.emit('session-update', session);

        const decisionResult = await new Promise<{ decision: 'once' | 'session' | 'deny'; note?: string }>((resolve) => {
          if (signal?.aborted) {
            resolve({ decision: 'deny', note: 'Cancelled by user.' });
            return;
          }
          let done = false;
          const finish = (decision: 'once' | 'session' | 'deny', note?: string) => {
            if (done) return;
            done = true;
            signal?.removeEventListener('abort', onAbort);
            this.pendingApprovals.delete(approvalId);
            this.emit('approvals-update', this.listPendingApprovals());
            resolve({ decision, note });
          };
          const onAbort = () => finish('deny', 'Cancelled by user.');
          signal?.addEventListener('abort', onAbort, { once: true });
          this.pendingApprovals.set(approvalId, {
            approval,
            resolve: (decision, note) => finish(decision, note),
          });
          this.emit('approvals-update', this.listPendingApprovals());
        });

        if (decisionResult.decision === 'deny') {
          rec.status = 'denied';
          rec.output = decisionResult.note ? `Denied by user: ${decisionResult.note}` : 'Denied by user.';
          session.status = 'running';
          this.emit('session-update', session);
          return rec;
        }

        rec.status = 'running';
        session.status = 'running';
        this.emit('session-update', session);
      }
    }

    const started = Date.now();
    this.emit('session-update', session);

    try {
      const key = resolved.canonicalKey;
      const filePathArg = String(args.path || args.file_path || args.filename || args.dir || args.directory || '');

      if (key === 'list-files') {
        const depthNum =
          typeof args.depth === 'number'
            ? args.depth
            : typeof args.depth === 'string' && args.depth.trim()
              ? Number.parseInt(args.depth, 10)
              : undefined;
        const listed = listWorkspaceDirectory(session.workspacePath, {
          subPath: filePathArg || '.',
          depth: Number.isFinite(depthNum) ? depthNum : undefined,
          allowOutsideWorkspace: true,
        });
        const body = listed.entries.map((e) => e.path).join('\n');
        const footer = listed.truncated
          ? `\n[Showing ${listed.entries.length} of ${listed.totalDiscovered} entries in "${listed.baseRelative}". Pass path="<subdir>" or use find_files(pattern="...") to inspect deeper.]`
          : `\n[${listed.entries.length} entries in "${listed.baseRelative}". Pass path="<subdir>" or use find_files to inspect deeper subdirectories.]`;
        rec.output = body ? `${body}${footer}` : `(empty directory: ${listed.baseRelative})`;
      } else if (key === 'find-files') {
        const pattern = String(args.pattern || args.glob || args.query || args.name || '');
        const subPath = String(args.path || args.dir || args.directory || '.');
        const maxResults =
          typeof args.max_results === 'number'
            ? args.max_results
            : typeof args.maxResults === 'number'
              ? args.maxResults
              : 120;
        const found = findWorkspaceFiles(session.workspacePath, {
          pattern,
          subPath,
          maxResults,
          allowOutsideWorkspace: true,
        });
        if (found.matches.length === 0) {
          rec.output = `No files matched "${pattern || '*'}" under "${found.baseRelative}" (scanned ${found.scannedFiles} files).`;
        } else {
          const footer =
            found.totalMatched > found.matches.length
              ? `\n[Showing ${found.matches.length} of ${found.totalMatched} matches across ${found.scannedFiles} files. Narrow with a more specific pattern or path.]`
              : `\n[${found.matches.length} match(es) across ${found.scannedFiles} files under "${found.baseRelative}".]`;
          rec.output = `${found.matches.join('\n')}${footer}`;
        }
      } else if (key === 'view-image' || (key === 'read-file' && isImageFilePath(filePathArg))) {
        const rawPaths: string[] = [];
        if (Array.isArray(args.paths)) {
          for (const p of args.paths) {
            const s = String(p || '').trim();
            if (s) rawPaths.push(s);
          }
        }
        const singlePath = String(
          args.path || args.file_path || args.image_path || args.filename || ''
        ).trim();
        if (singlePath && !rawPaths.includes(singlePath)) {
          rawPaths.unshift(singlePath);
        }
        if (rawPaths.length === 0) {
          throw new Error('view_image requires "path" (string) or "paths" (array of image paths).');
        }

        const targetPaths = rawPaths.slice(0, 6);
        const isRemoteModel = Boolean(
          session.modelAlias && parseProviderModelAlias(session.modelAlias)
        );
        const visionStatus = this.resolveSessionVisionStatus(session.modelAlias, isRemoteModel);
        const canAttachVision =
          (visionEnabledOverride !== undefined ? visionEnabledOverride : visionStatus.active) &&
          Array.isArray(pendingImages);

        const loaded: LoadedVisionImage[] = [];
        const errors: string[] = [];
        for (const p of targetPaths) {
          try {
            loaded.push(
              loadWorkspaceImageForVision(session.workspacePath, p, {
                allowOutsideWorkspace: true,
              })
            );
          } catch (imgErr) {
            errors.push(`${p}: ${imgErr instanceof Error ? imgErr.message : String(imgErr)}`);
          }
        }

        if (loaded.length === 0) {
          throw new Error(`Could not load image(s): ${errors.join('; ')}`);
        }

        const summaries = loaded.map((img) => `- ${formatLoadedImageSummary(img)}`).join('\n');
        if (canAttachVision && pendingImages) {
          for (const img of loaded) {
            pendingImages.push(img);
          }
          rec.output = [
            `Loaded ${loaded.length} image(s) for direct visual inspection:`,
            summaries,
            errors.length > 0 ? `\nSkipped:\n- ${errors.join('\n- ')}` : '',
            '\nThe image(s) are attached in the immediately following user message — examine them directly.',
          ]
            .filter(Boolean)
            .join('\n');
        } else {
          rec.output = [
            `Inspected image metadata (${loaded.length} file(s)), but direct vision input is NOT currently active on "${session.modelAlias}":`,
            summaries,
            '',
            `Reason: ${visionStatus.reason}`,
            errors.length > 0 ? `\nSkipped:\n- ${errors.join('\n- ')}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        }
      } else if (key === 'read-file') {
        const rawStart = args.start_line ?? args.startLine;
        const rawEnd = args.end_line ?? args.endLine;
        const startLine =
          typeof rawStart === 'number'
            ? rawStart
            : typeof rawStart === 'string' && rawStart.trim()
              ? Number.parseInt(rawStart, 10)
              : undefined;
        const endLine =
          typeof rawEnd === 'number'
            ? rawEnd
            : typeof rawEnd === 'string' && rawEnd.trim()
              ? Number.parseInt(rawEnd, 10)
              : undefined;
        const read = isUploadedAttachmentRef(filePathArg)
          ? readAttachmentTextFile(session.workspacePath, filePathArg, {
              startLine: Number.isFinite(startLine) ? startLine : undefined,
              endLine: Number.isFinite(endLine) ? endLine : undefined,
            })
          : readWorkspaceFile(session.workspacePath, filePathArg, {
              startLine: Number.isFinite(startLine) ? startLine : undefined,
              endLine: Number.isFinite(endLine) ? endLine : undefined,
              allowOutsideWorkspace: true,
            });
        const maxOutputChars = 24000;
        const lines = read.content.split('\n');
        const numbered: string[] = [];
        let charBudget = 0;
        let lastIncludedLine = read.startLine - 1;
        let hitCharCap = false;
        for (let i = 0; i < lines.length; i += 1) {
          const lineNo = read.startLine + i;
          const formatted = `${lineNo}: ${lines[i]}`;
          if (charBudget + formatted.length + 1 > maxOutputChars && numbered.length > 0) {
            hitCharCap = true;
            break;
          }
          numbered.push(formatted);
          charBudget += formatted.length + 1;
          lastIncludedLine = lineNo;
        }
        const header = `${read.relativePath} (lines ${read.startLine}-${lastIncludedLine} of ${read.lineCount})`;
        const footer =
          hitCharCap || lastIncludedLine < read.lineCount
            ? `\n[Truncated at line ${lastIncludedLine} of ${read.lineCount}. Call read_file with path="${read.relativePath}" and start_line=${lastIncludedLine + 1} to read more.]`
            : '';
        rec.output = `${header}\n${numbered.join('\n')}${footer}`;
      } else if (key === 'search-files') {
        const q = String(args.query || args.pattern || args.text || '');
        const subPath = String(args.path || args.dir || args.directory || '.');
        const glob = typeof args.glob === 'string' ? args.glob : typeof args.include === 'string' ? args.include : undefined;
        const regex = typeof args.regex === 'boolean' ? args.regex : undefined;
        const hits = searchWorkspaceText(session.workspacePath, q, {
          subPath,
          glob,
          regex,
          maxMatches: 80,
          allowOutsideWorkspace: true,
        });
        rec.output =
          hits.length > 0
            ? `${hits.map((h) => `${h.file}:${h.line}: ${h.text.length > 320 ? h.text.slice(0, 320) + "…" : h.text}`).join('\n')}${hits.length >= 80 ? '\n[Showing first 80 matches. Narrow with path or glob.]' : ''}`
            : `No matches found for "${q}" under "${subPath}"${glob ? ` (glob: ${glob})` : ''}.`;
      } else if (key === 'check-installed') {
        const rawNames = Array.isArray(args.names)
          ? args.names.map(String)
          : typeof args.name === 'string'
            ? [args.name]
            : typeof args.target === 'string'
              ? [args.target]
              : typeof args.query === 'string'
                ? [args.query]
                : [];
        if (rawNames.length === 0) {
          throw new Error('check_installed requires a non-empty "names" array of binaries, apps, packages, or libraries to verify.');
        }
        const rawKind = typeof args.kind === 'string' ? args.kind : 'any';
        const validKind =
          rawKind === 'cli' ||
          rawKind === 'package' ||
          rawKind === 'python' ||
          rawKind === 'node' ||
          rawKind === 'library' ||
          rawKind === 'app'
            ? rawKind
            : 'any';
        const checks = inspectInstalledTargets(rawNames, {
          kind: validKind,
          workspacePath: session.workspacePath,
        });
        rec.output = checks
          .map((c) => {
            if (c.installed) {
              return `INSTALLED: ${c.query}\n${c.details.map((d) => `  - ${d}`).join('\n')}`;
            }
            return `NOT FOUND: ${c.query} (checked enriched PATH, desktop apps, OS package managers, Flatpak/Snap/Homebrew, workspace manifests, Python environments, and native shared libraries)`;
          })
          .join('\n\n');
      } else if (key === 'manage-mcp') {
        const rawAction = String(
          args.action || (args.server || args.name || args.id ? 'connect' : 'list')
        )
          .trim()
          .toLowerCase();
        if (rawAction === 'connect') {
          const targetQuery = String(args.server || args.name || args.id || '').trim();
          if (!targetQuery) {
            throw new Error('manage_mcp with action="connect" requires a "server" ID or name.');
          }
          const rt = this.mcp.findServerByQuery(targetQuery);
          if (!rt) {
            const avail = this.mcp.listRuntimes().map((r) => `${r.id} (${r.status})`).join(', ') || '(none configured)';
            throw new Error(`MCP server "${targetQuery}" not found. Configured servers: ${avail}`);
          }
          const connected = await this.mcp.ensureServerConnected(rt.id);
          if (connected.status === 'connected') {
            this.setMcpConnectedPersisted(rt.id, true);
            const toolLines =
              connected.tools.length > 0
                ? connected.tools
                    .map((t) => {
                      const props = Object.keys(
                        ((t.inputSchema as { properties?: Record<string, unknown> })?.properties || {})
                      );
                      return `  - ${t.namespacedName}${props.length > 0 ? `(${props.join(', ')})` : '()'}: ${t.description}`;
                    })
                    .join('\n')
                : '  (server connected but exposes 0 tools)';
            rec.output = `Connected MCP server "${connected.id}" (${connected.tools.length} tool(s) now available in your tool list):\n${toolLines}`;
          } else {
            rec.output = `Failed to connect MCP server "${connected.id}": ${connected.error || 'Unknown error'}${connected.hint ? `\nHint: ${connected.hint}` : ''}`;
          }
        } else {
          const runtimes = this.mcp.listRuntimes();
          if (runtimes.length === 0) {
            rec.output = 'No MCP servers are configured in llamero.jsonc or extensions/mcps/.';
          } else {
            rec.output = runtimes
              .map((r) => {
                const head = `- ${r.id} [${r.type}, ${r.enabled ? r.status : 'disabled'}]`;
                if (r.status === 'connected') {
                  const toolsList =
                    r.tools.length > 0
                      ? r.tools.map((t) => `    * ${t.namespacedName}: ${t.description}`).join('\n')
                      : '    (0 tools)';
                  return `${head} (${r.tools.length} tools)\n${toolsList}`;
                }
                const detail = r.authRequired
                  ? ' — requires OAuth sign-in in Tooling'
                  : r.error
                    ? ` — error: ${r.error}`
                    : r.enabled
                      ? ' — call manage_mcp({ action: "connect", server: "' + r.id + '" }) to connect'
                      : '';
                return `${head}${detail}`;
              })
              .join('\n');
          }
        }
      } else if (key === 'repo-map') {
        const subPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
        const maxFiles = typeof args.max_files === 'number' ? args.max_files : undefined;
        rec.output = generateRepoMap(session.workspacePath, { subPath, maxFiles });
      } else if (key === 'find-symbol') {
        const symName = String(args.name || args.symbol || args.query || '').trim();
        const subPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
        rec.output = findSymbolInWorkspace(session.workspacePath, symName, { subPath });
      } else if (key === 'get-diagnostics') {
        const subPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
        rec.output = runWorkspaceDiagnostics(session.workspacePath, { subPath });
      } else if (key === 'write-file') {
        if (!filePathArg.trim()) {
          throw new Error('write_file requires a non-empty "path" argument.');
        }
        const rawContent = args.content ?? args.text ?? args.code ?? args.body;
        if (typeof rawContent !== 'string') {
          throw new Error(
            'write_file requires a string "content" argument (refusing to overwrite file with empty content when "content" is missing).'
          );
        }
        const res = writeWorkspaceFile(
          session.workspacePath,
          filePathArg,
          rawContent,
          { allowOutsideWorkspace: true }
        );
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        const quickDiag = runQuickFileSyntaxCheck(session.workspacePath, res.relativePath);
        rec.output = quickDiag
          ? `${res.created ? 'Created' : 'Updated'} ${res.relativePath}\n\n[Post-Edit Diagnostics]\n${quickDiag}`
          : `${res.created ? 'Created' : 'Updated'} ${res.relativePath}`;
      } else if (key === 'patch-file') {
        if (!filePathArg.trim()) {
          throw new Error('patch_file requires a non-empty "path" argument.');
        }
        const oldStr = String(
          args.oldText ?? args.old_text ?? args.old_string ?? args.search ?? args.target ?? ''
        );
        const newStr = String(
          args.newText ?? args.new_text ?? args.new_string ?? args.replace ?? args.replacement ?? ''
        );
        const res = patchWorkspaceFile(session.workspacePath, filePathArg, oldStr, newStr, {
          allowOutsideWorkspace: true,
        });
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        const quickDiag = runQuickFileSyntaxCheck(session.workspacePath, res.relativePath);
        rec.output = quickDiag
          ? `Patched ${res.relativePath}\n\n[Post-Edit Diagnostics]\n${quickDiag}`
          : `Patched ${res.relativePath}`;
      } else if (key === 'run-command') {
        const cmd = String(args.command || args.cmd || args.script || '');
        const rawCwd =
          typeof args.cwd === 'string'
            ? args.cwd
            : typeof args.working_directory === 'string'
              ? args.working_directory
              : typeof args.dir === 'string'
                ? args.dir
                : undefined;
        const rawSec = Number(args.timeout_sec ?? args.timeout);
        const timeoutMs =
          Number.isFinite(rawSec) && rawSec > 0
            ? Math.max(10_000, Math.min(600_000, Math.round(rawSec * 1000)))
            : 120_000;
        const res = await runWorkspaceShellCommand(
          session.workspacePath,
          cmd,
          timeoutMs,
          signal,
          rawCwd
        );
        const outText = res.output.trim() || '(command completed with no output)';
        rec.output = `exit ${res.exitCode}\n${outText}`;
      } else if (key === 'use-skill') {
        const requested = String(args.name || args.skill || resolved.displayName || '').trim();
        const normReq = normalizeUniversalName(requested, requested);
        const match = (this.config.slashCommands || []).find(
          (s) =>
            s.name.toLowerCase() === requested.toLowerCase() ||
            normalizeUniversalName(s.name, s.name) === normReq ||
            toSnakeToolName(s.name) === toSnakeToolName(requested)
        );
        if (!match) {
          const avail = (this.config.slashCommands || []).map((s) => s.name).join(', ') || '(none)';
          throw new Error(`Skill "${requested}" not found. Available skills: ${avail}`);
        }
        rec.displayName = match.name;
        rec.sourceKind = 'skill';
        rec.sourceLabel = 'Skill';
        rec.output = `# Skill: ${match.name}\n${match.description ? `${match.description}\n\n` : ''}${match.promptTemplate}`;
      } else if (key === 'update-task-list') {
        const rawItems = Array.isArray(args.items) ? args.items : [];
        session.artifacts.taskItems = rawItems.map((item: Record<string, unknown>, i: number) => ({
          id: `task-${i + 1}`,
          label: String(item.label || ''),
          status:
            item.status === 'done' || item.status === 'in_progress' ? item.status : 'pending',
        }));
        rec.output = `Updated task.md (${session.artifacts.taskItems.length} items)`;
      } else if (key === 'save-implementation-plan') {
        session.artifacts.planMarkdown = String(args.markdown || '');
        session.artifacts.planUpdatedAt = Date.now();
        rec.output = 'Published implementation_plan.md artifact.';
      } else if (key === 'save-walkthrough') {
        session.artifacts.walkthroughMarkdown = String(args.markdown || '');
        session.artifacts.walkthroughUpdatedAt = Date.now();
        rec.output = 'Published walkthrough.md artifact.';
      } else if (key === 'ask-question') {
        if (this.config.terminalPolicy === 'turbo') {
          rec.output =
            'Turbo mode is active: clarifying question popups are disabled. Proceed autonomously using reasonable defaults.';
        } else {
        const questions = normalizeQuestionItems(args);
        if (questions.length === 0) {
          throw new Error('ask_question requires at least one question with options.');
        }
        const questionId = makeId('qst');
        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim().slice(0, 120)
            : undefined;
        const pending: PendingQuestion = {
          id: questionId,
          sessionId: session.id,
          toolCallId,
          agentId: session.agentId,
          title,
          questions,
          createdAt: Date.now(),
        };

        rec.status = 'pending_question';
        rec.questionId = questionId;
        session.status = 'awaiting_question';
        saveSessionToDisk(session);
        this.emit('session-update', session);

        const outcome = await new Promise<{
          payload?: QuestionAnswerPayload;
          interrupted?: boolean;
        }>((resolve) => {
          if (signal?.aborted) {
            resolve({ interrupted: true });
            return;
          }
          let done = false;
          const finish = (val: { payload?: QuestionAnswerPayload; interrupted?: boolean }) => {
            if (done) return;
            done = true;
            signal?.removeEventListener('abort', onAbort);
            this.pendingQuestions.delete(questionId);
            this.emit('questions-update', this.listPendingQuestions());
            resolve(val);
          };
          const onAbort = () => finish({ interrupted: true });
          signal?.addEventListener('abort', onAbort, { once: true });
          this.pendingQuestions.set(questionId, {
            question: pending,
            resolve: finish,
          });
          this.emit('questions-update', this.listPendingQuestions());
        });

        if (outcome.interrupted) {
          rec.status = 'error';
          rec.output = 'Questions cancelled because the session was paused.';
          return rec;
        }

        const payload = outcome.payload;
        session.status = 'running';
        if (!payload || payload.skipped) {
          rec.output =
            'User skipped the clarifying questions. Proceed with reasonable defaults and state any assumptions clearly.';
        } else {
          const lines = pending.questions.map((q, idx) => {
            const ans = payload.answers.find((a) => a.questionId === q.id);
            const parts: string[] = [];
            if (ans && Array.isArray(ans.selectedOptions) && ans.selectedOptions.length > 0) {
              parts.push(...ans.selectedOptions);
            }
            if (ans?.customAnswer && ans.customAnswer.trim()) {
              parts.push(`Write-in: ${ans.customAnswer.trim()}`);
            }
            const formatted = parts.length > 0 ? parts.join('; ') : '(no answer selected)';
            return `${idx + 1}. ${q.question}\n   Answer: ${formatted}`;
          });
          rec.output = lines.join('\n');
        }
        }
      } else if (key === 'swarm-post') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('post_message is only available inside an active Swarm session.');
        }
        const msgText = String(args.text ?? args.message ?? args.content ?? '').trim();
        if (!msgText) {
          throw new Error('post_message requires a non-empty "text" string.');
        }
        const channel = typeof args.channel === 'string' && args.channel.trim() ? args.channel.trim() : undefined;
        const posted = this.swarmDelegate.postMessage(
          session.swarmContext.swarmId,
          session.swarmContext.memberName,
          msgText,
          channel
        );
        rec.output = `Posted to swarm board (#${channel || 'general'}, id=${posted.messageId}, total=${posted.totalCount}${
          posted.wokenMembers.length > 0 ? `, woke: ${posted.wokenMembers.join(', ')}` : ''
        }).`;
      } else if (key === 'swarm-read') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('read_board is only available inside an active Swarm session.');
        }
        const rawLast = args.last ?? args.limit;
        const last =
          typeof rawLast === 'number'
            ? rawLast
            : typeof rawLast === 'string' && rawLast.trim()
              ? Number.parseInt(rawLast, 10)
              : undefined;
        const channel = typeof args.channel === 'string' && args.channel.trim() ? args.channel.trim() : undefined;
        const sinceId = typeof args.since_id === 'string' ? args.since_id : typeof args.sinceId === 'string' ? args.sinceId : undefined;
        rec.output = this.swarmDelegate.readBoard(
          session.swarmContext.swarmId,
          session.swarmContext.memberName,
          { last: Number.isFinite(last) ? last : undefined, channel, sinceId }
        );
      } else if (key === 'swarm-wait') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('swarm_wait is only available inside an active Swarm session.');
        }
        const rawTimeout = args.timeout_sec ?? args.timeout ?? args.seconds;
        const timeoutSec =
          typeof rawTimeout === 'number'
            ? rawTimeout
            : typeof rawTimeout === 'string' && rawTimeout.trim()
              ? Number.parseInt(rawTimeout, 10)
              : 30;
        const channel = typeof args.channel === 'string' && args.channel.trim() ? args.channel.trim() : undefined;
        rec.output = await this.swarmDelegate.waitBoard(
          session.swarmContext.swarmId,
          session.swarmContext.memberName,
          { timeoutSec: Number.isFinite(timeoutSec) ? timeoutSec : 30, channel, signal }
        );
      } else if (key === 'swarm-merge') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('swarm_merge is only available inside an active Swarm session.');
        }
        if (session.swarmContext.role === 'verifier') {
          throw new Error('swarm_merge is not available to read-only verifiers.');
        }
        rec.output = this.swarmDelegate.mergeBranches(session.swarmContext.swarmId);
      } else if (key === 'swarm-status') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('swarm_status is only available inside an active Swarm session.');
        }
        rec.output = this.swarmDelegate.getSwarmStatusText(
          session.swarmContext.swarmId,
          session.swarmContext.memberName
        );
      } else if (key === 'swarm-add-member') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('swarm_add_member is only available inside an active Swarm session.');
        }
        const added = this.swarmDelegate.addMember(session.swarmContext.swarmId, {
          name: String(args.name || ''),
          brief: String(args.brief || ''),
          role:
            args.role === 'worker' || args.role === 'peer' || args.role === 'verifier'
              ? args.role
              : undefined,
          modelAlias: typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined,
        });
        rec.output = `Spawned swarm member @${added.member.name} (role=${added.member.role}, model=${added.member.modelAlias}${added.member.worktreePath ? `, worktree=${added.member.worktreePath}` : ''}) and posted its brief to #general.`;
      } else if (key === 'swarm-create-channel') {
        if (!session.swarmContext || !this.swarmDelegate) {
          throw new Error('swarm_create_channel is only available inside an active Swarm session.');
        }
        const created = this.swarmDelegate.createChannel(
          session.swarmContext.swarmId,
          String(args.name || ''),
          typeof args.description === 'string' ? args.description : undefined
        );
        rec.output = `Channel #${created.channel.name} ready (${created.channel.description}).`;
      } else if (resolved.mcpTool || resolved.sourceKind === 'mcp') {
        rec.output = await this.mcp.callTool(resolved.mcpTool?.namespacedName || toolName, args, signal);
      } else if (resolved.customTool) {
        const res = await runCustomTool(resolved.customTool, session.workspacePath, args, 120_000, signal);
        rec.output = `exit ${res.exitCode}\n${res.output}`;
      } else {
        throw new Error(
          `Unknown tool "${toolName}". Check the Tooling Reference in the system prompt for exact tool, skill, or MCP names.`
        );
      }

      if (this.config.hooks && this.config.hooks.some((h) => h.enabled && h.event === 'PostToolUse')) {
        const postHookRes = await runLifecycleHooks(this.config.hooks, {
          event: 'PostToolUse',
          workspacePath: session.workspacePath,
          sessionId: session.id,
          toolName,
          canonicalKey: key,
          toolArgs: args,
          toolStatus: 'completed',
        });
        const hookNotes = postHookRes.outputs
          .filter((o) => o.output.trim().length > 0 || o.exitCode !== 0)
          .map((o) => `[Hook ${o.hookId} (exit ${o.exitCode})]\n${o.output || '(no output)'}`);
        if (hookNotes.length > 0) {
          rec.output = `${rec.output || ''}\n\n${hookNotes.join('\n\n')}`.trim();
        }
      }

      rec.output = capToolOutputForContext(
        rec.output,
        toolName,
        session.contextBudget?.maxContextTokens || DEFAULT_BASE_CONTEXT_FALLBACK
      );
      rec.status = 'completed';
    } catch (err) {
      rec.status = 'error';
      rec.output = err instanceof Error ? err.message : 'Tool execution failed.';
    } finally {
      rec.durationMs = Date.now() - started;
      saveSessionToDisk(session);
      this.emit('session-update', session);
    }

    return rec;
  }
}
