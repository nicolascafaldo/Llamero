import React, { useMemo, useState } from 'react';
import { Send, Copy, Check, RefreshCw, Download } from 'lucide-react';
import type { DaemonConfig, RuntimeStatus } from '../../shared/types';
import { downloadTextFile } from '../utils/format';

interface ProxyPlaygroundViewProps {
  config: DaemonConfig;
  status: RuntimeStatus;
}

type EndpointType = 'chat' | 'embeddings' | 'models' | 'ollama-tags';

export function ProxyPlaygroundView({ config, status }: ProxyPlaygroundViewProps) {
  const aliases = useMemo(() => Object.keys(config.models), [config.models]);
  const [selectedModel, setSelectedModel] = useState<string>(aliases[0] || '');
  const [endpoint, setEndpoint] = useState<EndpointType>('chat');
  const [stream, setStream] = useState(true);
  const [prompt, setPrompt] = useState(
    'Explain how --override-tensor routes MoE FFN experts to CPU RAM while keeping attention layers on GPU.'
  );
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState('');
  const [meta, setMeta] = useState<{
    httpStatus: number;
    swapped: string | null;
    swapMs: string | null;
    totalMs: number;
    tokPerSec: number | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<'opencode' | 'curl' | 'python' | 'node'>('opencode');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const activeAlias = aliases.includes(selectedModel) ? selectedModel : aliases[0] || '';
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setOutput('');
    setMeta(null);
    setError(null);
    const start = performance.now();

    try {
      if (endpoint === 'models' || endpoint === 'ollama-tags') {
        const path = endpoint === 'models' ? '/v1/models' : '/api/tags';
        const res = await fetch(path);
        const text = JSON.stringify(await res.json(), null, 2);
        setOutput(text);
        setMeta({
          httpStatus: res.status,
          swapped: null,
          swapMs: null,
          totalMs: Math.round(performance.now() - start),
          tokPerSec: null,
        });
        return;
      }

      if (endpoint === 'embeddings') {
        const res = await fetch('/v1/embeddings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: activeAlias,
            input: prompt,
          }),
        });
        const data = await res.json();
        setMeta({
          httpStatus: res.status,
          swapped: res.headers.get('X-Llamad-Swapped'),
          swapMs: res.headers.get('X-Llamad-Swap-Ms'),
          totalMs: Math.round(performance.now() - start),
          tokPerSec: null,
        });
        if (!res.ok) {
          throw new Error(data.error?.message || `HTTP ${res.status}`);
        }
        setOutput(JSON.stringify(data, null, 2));
        return;
      }

      // POST /v1/chat/completions
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: activeAlias,
          stream,
          messages: [
            { role: 'system', content: 'You are a concise systems engineer.' },
            { role: 'user', content: prompt },
          ],
        }),
      });

      const swapped = res.headers.get('X-Llamad-Swapped');
      const swapMs = res.headers.get('X-Llamad-Swap-Ms');

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setMeta({
          httpStatus: res.status,
          swapped,
          swapMs,
          totalMs: Math.round(performance.now() - start),
          tokPerSec: null,
        });
        throw new Error(errData.error?.message || `HTTP ${res.status}`);
      }

      if (stream && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let tokPerSec: number | null = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload);
              const delta = parsed.choices?.[0]?.delta?.content;
              if (typeof delta === 'string') {
                accumulated += delta;
                setOutput(accumulated);
              }
              if (typeof parsed.timings?.predicted_per_second === 'number') {
                tokPerSec = Number(parsed.timings.predicted_per_second.toFixed(1));
              }
            } catch {
              // ignore partial SSE
            }
          }
        }

        setMeta({
          httpStatus: res.status,
          swapped,
          swapMs,
          totalMs: Math.round(performance.now() - start),
          tokPerSec,
        });
      } else {
        const data = await res.json();
        setOutput(data.choices?.[0]?.message?.content || JSON.stringify(data, null, 2));
        setMeta({
          httpStatus: res.status,
          swapped,
          swapMs,
          totalMs: Math.round(performance.now() - start),
          tokPerSec:
            typeof data.timings?.predicted_per_second === 'number'
              ? Number(data.timings.predicted_per_second.toFixed(1))
              : null,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setRunning(false);
    }
  };

  const snippet = useMemo(() => {
    const model = activeAlias || 'qwen4-35b-moe';
    if (snippetTab === 'opencode') {
      const modelsMap: Record<string, { name: string; limit: { context: number; output: number } }> = {};
      for (const m of Object.values(config.models)) {
        if (m.llamaArgs.embeddings && !m.capabilities.includes('chat')) continue;
        modelsMap[m.alias] = {
          name: m.architecture ? `${m.alias} (${m.architecture})` : m.alias,
          limit: {
            context: m.llamaArgs.ctxSize,
            output: Math.min(16384, Math.max(4096, Math.floor(m.llamaArgs.ctxSize / 4))),
          },
        };
      }
      return JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          provider: {
            llamad: {
              npm: '@ai-sdk/openai-compatible',
              name: 'Llamad (local llama.cpp)',
              options: {
                baseURL: `${origin}/v1`,
                apiKey: 'local-llamad',
              },
              models: modelsMap,
            },
          },
        },
        null,
        2
      );
    }
    if (snippetTab === 'curl') {
      return `curl ${origin}/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "stream": true,
    "messages": [
      {"role": "user", "content": "Hello from llama.cpp proxy"}
    ]
  }'`;
    }
    if (snippetTab === 'python') {
      return `from openai import OpenAI

client = OpenAI(
    base_url="${origin}/v1",
    api_key="local-llamad"
)

stream = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "Summarize MoE expert offloading."}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="", flush=True)`;
    }
    return `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${origin}/v1",
  apiKey: "local-llamad",
});

const res = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "Summarize MoE expert offloading." }],
});
console.log(res.choices[0].message.content);`;
  }, [snippetTab, activeAlias, origin, config.models]);

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Live Request Console */}
      <section className="lg:col-span-7 rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="border-b border-border-subtle px-5 py-3.5 flex items-center justify-between gap-4">
          <div className="inline-flex rounded-lg bg-elevated p-0.5 overflow-x-auto">
            {(
              [
                { id: 'chat', label: '/v1/chat/completions' },
                { id: 'embeddings', label: '/v1/embeddings' },
                { id: 'models', label: '/v1/models' },
                { id: 'ollama-tags', label: '/api/tags' },
              ] as const
            ).map((ep) => (
              <button
                key={ep.id}
                type="button"
                onClick={() => setEndpoint(ep.id)}
                className={`px-2.5 py-1 rounded-md font-mono text-xs transition-colors whitespace-nowrap ${
                  endpoint === ep.id
                    ? 'bg-surface text-ink shadow-xs font-medium'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {ep.label}
              </button>
            ))}
          </div>
          <span className="font-mono text-xs text-ink-muted shrink-0 hidden sm:inline">
            {status.activeAlias || 'idle'}
          </span>
        </div>

        <form onSubmit={handleSend} className="p-5 space-y-4">
          {(endpoint === 'chat' || endpoint === 'embeddings') && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Model
                  </label>
                  <select
                    value={activeAlias}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  >
                    {aliases.map((a) => (
                      <option key={a} value={a}>
                        {a} {status.activeAlias === a ? '(active)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {endpoint === 'chat' && (
                  <div className="flex items-end pb-2">
                    <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={stream}
                        onChange={(e) => setStream(e.target.checked)}
                        className="h-4 w-4 rounded border-border-strong text-blue-600 focus:ring-blue-600"
                      />
                      Stream response (SSE)
                    </label>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                  {endpoint === 'embeddings' ? 'Input' : 'Prompt'}
                </label>
                <textarea
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="flex items-center justify-between gap-3">
            <button
              type="submit"
              disabled={running || ((endpoint === 'chat' || endpoint === 'embeddings') && !activeAlias)}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {running ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {running ? 'Sending...' : 'Send'}
            </button>

            {meta && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-ink-muted tabular-nums">
                <span className={meta.httpStatus < 400 ? 'text-status-ok font-semibold' : 'text-status-err font-semibold'}>
                  {meta.httpStatus}
                </span>
                {meta.swapped !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {meta.swapped === 'true' ? `Swapped ${meta.swapMs} ms` : 'Warm'}
                    </span>
                  </>
                )}
                {meta.tokPerSec !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-accent font-semibold">{meta.tokPerSec} tok/s</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{meta.totalMs} ms</span>
              </div>
            )}
          </div>
        </form>

        {(error || output) && (
          <div className="border-t border-border-subtle bg-elevated/50 p-5">
            {error ? (
              <div className="rounded-lg border border-status-err/40 bg-status-err/10 p-3 text-xs text-status-err font-mono">
                {error}
              </div>
            ) : (
              <pre className="rounded-lg border border-border-subtle bg-surface p-4 font-mono text-xs text-ink whitespace-pre-wrap break-words max-h-96 overflow-y-auto leading-relaxed">
                {output}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Right: OpenCode & Client Config Snippets */}
      <section className="lg:col-span-5 rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
          <div className="inline-flex rounded-lg bg-elevated p-0.5 overflow-x-auto">
            {(
              [
                { id: 'opencode', label: 'opencode.json' },
                { id: 'curl', label: 'cURL' },
                { id: 'python', label: 'Python' },
                { id: 'node', label: 'Node' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSnippetTab(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  snippetTab === tab.id
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {snippetTab === 'opencode' && (
              <button
                type="button"
                onClick={() => downloadTextFile('opencode.json', snippet, 'application/json')}
                className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
              >
                <Download className="h-3.5 w-3.5" />
                Save
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCopySnippet()}
              className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
            >
              {copiedSnippet ? <Check className="h-3.5 w-3.5 text-status-ok" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedSnippet ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
        <pre className="p-4 bg-code-bg text-ink font-mono text-xs overflow-x-auto leading-relaxed max-h-[460px] overflow-y-auto">
          {snippet}
        </pre>
      </section>
    </div>
  );
}
