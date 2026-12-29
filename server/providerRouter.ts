import type { Response } from 'express';
import type { ModelProviderId } from '../shared/oauthTypes.ts';
import { MODEL_PROVIDER_CATALOG, type OAuthManager } from './oauthManager.ts';

const VALID_PROVIDER_IDS = new Set<string>(MODEL_PROVIDER_CATALOG.map((p) => p.id));

export function parseProviderModelAlias(
  modelAlias: string
): { providerId: ModelProviderId; remoteModelId: string } | null {
  const slashIdx = modelAlias.indexOf('/');
  if (slashIdx <= 0) return null;
  const prefix = modelAlias.slice(0, slashIdx).toLowerCase();
  if (!VALID_PROVIDER_IDS.has(prefix)) return null;
  const remoteModelId = modelAlias.slice(slashIdx + 1).trim();
  if (!remoteModelId) return null;
  return {
    providerId: prefix as ModelProviderId,
    remoteModelId,
  };
}

/**
 * Forward OpenAI-compatible /v1/chat/completions requests to a signed-in external model provider.
 * Supports OpenRouter, GitHub Models, Hugging Face, OpenAI, Google Gemini (OpenAI endpoint),
 * and Anthropic (translated to OpenAI format).
 */
export async function proxyRemoteProviderChat(
  oauth: OAuthManager,
  providerId: ModelProviderId,
  remoteModelId: string,
  body: Record<string, unknown>,
  res: Response
): Promise<void> {
  const cred = oauth.getProviderCredential(providerId);
  if (!cred) {
    res.status(401).json({
      error: {
        message: `Provider "${providerId}" is not signed in. Connect it under Settings -> Providers.`,
        type: 'authentication_error',
      },
    });
    return;
  }

  if (providerId === 'anthropic') {
    await proxyAnthropicAsOpenAI(cred.token, remoteModelId, body, res);
    return;
  }

  const endpoint = `${cred.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cred.token}`,
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://llamero.local';
    headers['X-Title'] = 'Llamero';
  }

  const upstreamBody: Record<string, unknown> = {
    ...body,
    model: remoteModelId,
  };
  // Some providers (e.g. GitHub Models) reject stream_options on non-streaming or older APIs
  if (!upstreamBody.stream) {
    delete upstreamBody.stream_options;
  }

  const abortCtrl = new AbortController();
  const onClientClose = () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  };
  res.on('close', onClientClose);

  try {
    const upstreamRes = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(upstreamBody),
      signal: AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(120_000)]),
    });

    const contentType = upstreamRes.headers.get('content-type') || 'application/json';
    res.status(upstreamRes.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Llamad-Provider', providerId);

    if (contentType.includes('text/event-stream')) {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.socket?.setNoDelay(true);
      res.flushHeaders?.();
    }

    if (!upstreamRes.body) {
      const text = await upstreamRes.text();
      if (!res.writableEnded) res.send(text);
      return;
    }

    const reader = upstreamRes.body.getReader();
    let chunkTimer: NodeJS.Timeout | null = null;
    const resetChunkTimer = () => {
      if (chunkTimer) clearTimeout(chunkTimer);
      chunkTimer = setTimeout(() => {
        abortCtrl.abort();
        void reader.cancel().catch(() => {});
      }, 90_000);
    };
    resetChunkTimer();
    try {
      while (!abortCtrl.signal.aborted && !res.writableEnded) {
        const { done, value } = await reader.read();
        if (done) break;
        resetChunkTimer();
        if (!res.writableEnded) {
          res.write(Buffer.from(value));
        }
      }
    } finally {
      if (chunkTimer) clearTimeout(chunkTimer);
      await reader.cancel().catch(() => {});
      if (!res.writableEnded) {
        res.end();
      }
    }
  } catch (err) {
    if (abortCtrl.signal.aborted || res.writableEnded) {
      return;
    }
    throw err;
  } finally {
    res.off('close', onClientClose);
  }
}

export interface AnthropicToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source: { type: 'base64'; media_type: string; data: string };
    }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    };

function parseToolInputObject(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return {};
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { _raw: trimmed.slice(0, 400) };
    }
  }
  return {};
}

export function convertOpenAiToolsToAnthropic(
  rawTools: unknown,
  rawToolChoice: unknown
): {
  tools?: AnthropicToolDef[];
  tool_choice?: { type: 'auto' | 'any' | 'none' } | { type: 'tool'; name: string };
} {
  if (!Array.isArray(rawTools) || rawTools.length === 0) {
    return {};
  }
  const tools: AnthropicToolDef[] = [];
  for (const item of rawTools) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      type?: string;
      name?: string;
      description?: string;
      parameters?: Record<string, unknown>;
      function?: {
        name?: string;
        description?: string;
        parameters?: Record<string, unknown>;
      };
    };
    const fn = rec.function || rec;
    const name = typeof fn.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    const schema =
      fn.parameters && typeof fn.parameters === 'object' && !Array.isArray(fn.parameters)
        ? { ...fn.parameters }
        : { type: 'object', properties: {} };
    if (!schema.type) schema.type = 'object';
    if (schema.type === 'object' && (!schema.properties || typeof schema.properties !== 'object')) {
      schema.properties = {};
    }
    tools.push({
      name,
      description: typeof fn.description === 'string' ? fn.description : '',
      input_schema: schema,
    });
  }
  if (tools.length === 0) return {};

  let toolChoice: { type: 'auto' | 'any' | 'none' } | { type: 'tool'; name: string } | undefined;
  if (rawToolChoice === 'auto') {
    toolChoice = { type: 'auto' };
  } else if (rawToolChoice === 'required') {
    toolChoice = { type: 'any' };
  } else if (rawToolChoice === 'none') {
    toolChoice = { type: 'none' };
  } else if (
    rawToolChoice &&
    typeof rawToolChoice === 'object' &&
    typeof (rawToolChoice as { function?: { name?: unknown } }).function?.name === 'string'
  ) {
    toolChoice = {
      type: 'tool',
      name: String((rawToolChoice as { function: { name: string } }).function.name),
    };
  }

  return {
    tools,
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
}

export function convertOpenAiMessagesToAnthropic(rawMessagesInput: unknown): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicContentBlock[] }>;
} {
  const rawMessages = Array.isArray(rawMessagesInput)
    ? (rawMessagesInput as Array<{
        role: string;
        content?: string | Array<Record<string, unknown>> | null;
        tool_call_id?: string;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: unknown };
        }>;
      }>)
    : [];

  const systemParts: string[] = [];
  const anthropicMessages: Array<{
    role: 'user' | 'assistant';
    content: string | AnthropicContentBlock[];
  }> = [];

  const toAnthropicBlocks = (
    rawContent: string | Array<Record<string, unknown>> | null | undefined
  ): AnthropicContentBlock[] => {
    if (typeof rawContent === 'string') {
      const trimmed = rawContent.trim();
      return trimmed ? [{ type: 'text', text: trimmed }] : [];
    }
    if (!Array.isArray(rawContent)) return [];
    const blocks: AnthropicContentBlock[] = [];
    for (const part of rawContent) {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
        blocks.push({ type: 'text', text: part.text });
      } else if (part?.type === 'image_url') {
        const imgUrl =
          typeof part.image_url === 'string'
            ? part.image_url
            : typeof (part.image_url as { url?: unknown } | undefined)?.url === 'string'
              ? String((part.image_url as { url: string }).url)
              : '';
        const match = imgUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
        if (match) {
          const normalizedMediaType =
            match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
          if (
            normalizedMediaType === 'image/jpeg' ||
            normalizedMediaType === 'image/png' ||
            normalizedMediaType === 'image/gif' ||
            normalizedMediaType === 'image/webp'
          ) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: normalizedMediaType,
                data: match[2],
              },
            });
          }
        }
      }
    }
    return blocks;
  };

  const pushRoleBlocks = (role: 'user' | 'assistant', incoming: AnthropicContentBlock[]) => {
    const blocks: AnthropicContentBlock[] =
      incoming.length > 0 ? incoming : [{ type: 'text', text: '...' }];
    const prev = anthropicMessages[anthropicMessages.length - 1];
    if (prev && prev.role === role) {
      // Anthropic Messages API strictly requires alternating user/assistant turns
      const prevBlocks: AnthropicContentBlock[] =
        typeof prev.content === 'string'
          ? [{ type: 'text', text: prev.content }]
          : prev.content;
      prev.content = [...prevBlocks, ...blocks];
    } else if (blocks.length === 1 && blocks[0].type === 'text') {
      anthropicMessages.push({ role, content: blocks[0].text });
    } else {
      anthropicMessages.push({ role, content: blocks });
    }
  };

  // Track active tool_use IDs from the immediately preceding assistant message so orphan tool results degrade safely
  let lastAssistantToolUseIds = new Set<string>();
  let syntheticToolSeq = 0;

  for (const m of rawMessages) {
    const blocks = toAnthropicBlocks(m.content);
    const plainText = blocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    if (m.role === 'system') {
      if (plainText) systemParts.push(plainText);
    } else if (m.role === 'assistant') {
      const assistantBlocks: AnthropicContentBlock[] = [...blocks];
      const nextToolIds = new Set<string>();
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) {
          const name = typeof tc.function?.name === 'string' ? tc.function.name.trim() : '';
          if (!name) continue;
          const id =
            typeof tc.id === 'string' && tc.id.trim()
              ? tc.id.trim()
              : `toolu_${++syntheticToolSeq}`;
          nextToolIds.add(id);
          assistantBlocks.push({
            type: 'tool_use',
            id,
            name,
            input: parseToolInputObject(tc.function?.arguments),
          });
        }
      }
      lastAssistantToolUseIds = nextToolIds;
      pushRoleBlocks('assistant', assistantBlocks);
    } else if (m.role === 'tool') {
      const toolUseId = typeof m.tool_call_id === 'string' ? m.tool_call_id.trim() : '';
      const resultText =
        typeof m.content === 'string' ? m.content : plainText || '(no output)';
      if (toolUseId && lastAssistantToolUseIds.has(toolUseId)) {
        pushRoleBlocks('user', [
          {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: resultText || '(no output)',
          },
        ]);
      } else {
        pushRoleBlocks('user', [{ type: 'text', text: `[Tool Result]\n${resultText}` }]);
      }
    } else {
      lastAssistantToolUseIds = new Set<string>();
      pushRoleBlocks('user', blocks);
    }
  }

  if (anthropicMessages.length === 0 || anthropicMessages[0].role !== 'user') {
    anthropicMessages.unshift({ role: 'user', content: 'Continue.' });
  }

  return {
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    messages: anthropicMessages,
  };
}

export function convertAnthropicResponseToOpenAi(
  data: {
    id?: string;
    stop_reason?: string | null;
    content?: Array<{
      type: string;
      text?: string;
      thinking?: string;
      id?: string;
      name?: string;
      input?: unknown;
    }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  },
  model: string,
  stream: boolean
): Record<string, unknown> {
  const blocks = Array.isArray(data.content) ? data.content : [];
  const content = blocks
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('');

  const reasoningContent = blocks
    .filter((c) => c.type === 'thinking' && typeof c.thinking === 'string')
    .map((c) => c.thinking)
    .join('\n\n');

  const toolCalls = blocks
    .filter((c) => c.type === 'tool_use' && typeof c.name === 'string' && c.name.trim().length > 0)
    .map((c, idx) => ({
      index: idx,
      id: typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `call_${Date.now()}_${idx}`,
      type: 'function' as const,
      function: {
        name: c.name!.trim(),
        arguments: JSON.stringify(
          c.input && typeof c.input === 'object' && !Array.isArray(c.input) ? c.input : {}
        ),
      },
    }));

  const finishReason =
    toolCalls.length > 0 || data.stop_reason === 'tool_use'
      ? 'tool_calls'
      : data.stop_reason === 'max_tokens'
        ? 'length'
        : 'stop';

  const totalPromptTokens =
    (data.usage?.input_tokens ?? 0) +
    (data.usage?.cache_read_input_tokens ?? 0) +
    (data.usage?.cache_creation_input_tokens ?? 0);
  const totalCompletionTokens = data.usage?.output_tokens ?? 0;
  const usage = {
    prompt_tokens: totalPromptTokens,
    completion_tokens: totalCompletionTokens,
    total_tokens: totalPromptTokens + totalCompletionTokens,
  };

  const payloadCore: Record<string, unknown> = {
    role: 'assistant',
    content: content || (toolCalls.length > 0 ? null : ''),
    ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };

  if (stream) {
    return {
      id: data.id || `chatcmpl-${Date.now()}`,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: payloadCore, finish_reason: finishReason }],
      usage,
    };
  }

  return {
    id: data.id || `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: payloadCore, finish_reason: finishReason }],
    usage,
  };
}

async function proxyAnthropicAsOpenAI(
  apiKey: string,
  model: string,
  body: Record<string, unknown>,
  res: Response
): Promise<void> {
  const abortCtrl = new AbortController();
  const onClientClose = () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  };
  res.on('close', onClientClose);

  const translatedMessages = convertOpenAiMessagesToAnthropic(body.messages);
  const translatedTools = convertOpenAiToolsToAnthropic(body.tools, body.tool_choice);

  try {
    const upstreamRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens:
          typeof body.max_tokens === 'number'
            ? body.max_tokens
            : typeof body.max_completion_tokens === 'number'
              ? body.max_completion_tokens
              : 8192,
        ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
        ...(typeof body.top_p === 'number' ? { top_p: body.top_p } : {}),
        ...(typeof body.stop === 'string' && body.stop.length > 0
          ? { stop_sequences: [body.stop] }
          : Array.isArray(body.stop)
            ? {
                stop_sequences: body.stop.filter(
                  (s): s is string => typeof s === 'string' && s.length > 0
                ),
              }
            : {}),
        ...(translatedMessages.system ? { system: translatedMessages.system } : {}),
        ...(translatedTools.tools ? { tools: translatedTools.tools } : {}),
        ...(translatedTools.tool_choice ? { tool_choice: translatedTools.tool_choice } : {}),
        messages: translatedMessages.messages,
      }),
      signal: AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(120_000)]),
    });

    const data = (await upstreamRes.json().catch(() => ({}))) as {
      id?: string;
      stop_reason?: string | null;
      content?: Array<{
        type: string;
        text?: string;
        thinking?: string;
        id?: string;
        name?: string;
        input?: unknown;
      }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      error?: { message?: string };
    };

    if (abortCtrl.signal.aborted || res.writableEnded) return;

    if (!upstreamRes.ok) {
      res.status(upstreamRes.status).json({
        error: { message: data.error?.message || `Anthropic HTTP ${upstreamRes.status}` },
      });
      return;
    }

    const openAiPayload = convertAnthropicResponseToOpenAi(data, model, Boolean(body.stream));

    if (body.stream) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.write(`data: ${JSON.stringify(openAiPayload)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.status(200).json(openAiPayload);
  } catch (err) {
    if (abortCtrl.signal.aborted || res.writableEnded) return;
    throw err;
  } finally {
    res.off('close', onClientClose);
  }
}
