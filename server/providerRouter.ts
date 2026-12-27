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

  type AnthropicBlock =
    | { type: 'text'; text: string }
    | {
        type: 'image';
        source: { type: 'base64'; media_type: string; data: string };
      };

  const rawMessages = Array.isArray(body.messages)
    ? (body.messages as Array<{
        role: string;
        content?: string | Array<Record<string, unknown>> | null;
        tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
      }>)
    : [];
  const systemParts: string[] = [];
  const anthropicMessages: Array<{
    role: 'user' | 'assistant';
    content: string | AnthropicBlock[];
  }> = [];

  const toAnthropicBlocks = (
    rawContent: string | Array<Record<string, unknown>> | null | undefined
  ): AnthropicBlock[] => {
    if (typeof rawContent === 'string') {
      const trimmed = rawContent.trim();
      return trimmed ? [{ type: 'text', text: trimmed }] : [];
    }
    if (!Array.isArray(rawContent)) return [];
    const blocks: AnthropicBlock[] = [];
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
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: match[1],
              data: match[2],
            },
          });
        }
      }
    }
    return blocks;
  };

  const pushRoleBlocks = (role: 'user' | 'assistant', incoming: AnthropicBlock[]) => {
    const blocks: AnthropicBlock[] =
      incoming.length > 0 ? incoming : [{ type: 'text', text: '...' }];
    const prev = anthropicMessages[anthropicMessages.length - 1];
    if (prev && prev.role === role) {
      // Anthropic Messages API strictly requires alternating user/assistant turns
      const prevBlocks: AnthropicBlock[] =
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

  for (const m of rawMessages) {
    const blocks = toAnthropicBlocks(m.content);
    const plainText = blocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    if (m.role === 'system') {
      if (plainText) systemParts.push(plainText);
    } else if (m.role === 'assistant') {
      const tcText = Array.isArray(m.tool_calls)
        ? m.tool_calls
            .map((tc) => `[Called tool ${tc.function?.name || 'tool'}(${tc.function?.arguments || '{}'})]`)
            .join('\n')
        : '';
      const combined = [plainText, tcText].filter(Boolean).join('\n');
      pushRoleBlocks('assistant', combined ? [{ type: 'text', text: combined }] : []);
    } else if (m.role === 'tool') {
      pushRoleBlocks('user', [{ type: 'text', text: `[Tool Result]\n${plainText}` }]);
    } else {
      pushRoleBlocks('user', blocks);
    }
  }

  if (anthropicMessages.length === 0 || anthropicMessages[0].role !== 'user') {
    anthropicMessages.unshift({ role: 'user', content: 'Continue.' });
  }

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
        max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : 4096,
        ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
        messages: anthropicMessages,
      }),
      signal: AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(120_000)]),
    });

    const data = (await upstreamRes.json().catch(() => ({}))) as {
      id?: string;
      content?: Array<{ type: string; text?: string }>;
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

    const content = (data.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');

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

    if (body.stream) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      const chunk = {
        id: data.id || `chatcmpl-${Date.now()}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage,
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.status(200).json({
      id: data.id || `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage,
    });
  } catch (err) {
    if (abortCtrl.signal.aborted || res.writableEnded) return;
    throw err;
  } finally {
    res.off('close', onClientClose);
  }
}
