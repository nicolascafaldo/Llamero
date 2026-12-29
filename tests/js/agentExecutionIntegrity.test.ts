import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  accumulateStreamToolCallDeltas,
  canonicalizeToolCallSignature,
  detectToolCallLoop,
  detectUnbackedActionResponse,
  extractFallbackTextToolCalls,
  extractInlineReasoningTags,
  parseManualToolDirective,
  resolveWorkspaceForManualAction,
  serializeToolCallsToLlmMessages,
  stripSpecialStopTokens,
  tryParseToolArgsJson,
  TurnReadDeduplicator,
  type AccumulatedToolCall,
} from '../../server/agentOrchestrator.ts';
import {
  normalizeWorkspaceKey,
  pickSessionForWorkspace,
  toSchemaToolName,
} from '../../shared/harnessTypes.ts';
import {
  buildInitAgentsPrompt,
  buildManualToolPrompt,
  buildSlashCatalog,
  resolveClosestSlashItem,
} from '../../src/utils/slashCommands.ts';
import {
  convertAnthropicResponseToOpenAi,
  convertOpenAiMessagesToAnthropic,
  convertOpenAiToolsToAnthropic,
} from '../../server/providerRouter.ts';
import { BUILTIN_AGENTS, DEFAULT_PERMISSIONS, evaluatePermission } from '../../server/harnessStore.ts';
import { getHostEnvironmentSummary } from '../../server/hostEnvironment.ts';
import {
  findWorkspaceFiles,
  isPathOutsideWorkspace,
  listWorkspaceDirectory,
  patchWorkspaceFile,
  readWorkspaceFile,
  resolveConfinedWorkspacePath,
  searchWorkspaceText,
  writeWorkspaceFile,
} from '../../server/workspaceService.ts';

describe('extractFallbackTextToolCalls multi-model recovery', () => {
  const allowed = new Set(['run_command', 'read_file', 'patch_file', 'list_files']);

  it('extracts fenced ```json tool calls for active tools while ignoring ordinary JSON snippets', () => {
    const toolReply = [
      'Running the command now:',
      '```json',
      '{"name": "run_command", "arguments": {"command": "ls -la ~/llamero", "cwd": "~"}}',
      '```',
    ].join('\n');
    const hit = extractFallbackTextToolCalls(toolReply, allowed);
    assert.equal(hit.calls.length, 1);
    assert.equal(hit.calls[0].name, 'run_command');
    assert.deepEqual(JSON.parse(hit.calls[0].argsText), {
      command: 'ls -la ~/llamero',
      cwd: '~',
    });

    // Regular JSON data in a code block MUST NOT be misclassified as a tool call
    const dataReply = [
      'Here is your config:',
      '```json',
      '{"name": "my-app", "version": "1.0.0"}',
      '```',
    ].join('\n');
    const miss = extractFallbackTextToolCalls(dataReply, allowed);
    assert.equal(miss.calls.length, 0);
  });

  it('extracts Gemma <|call:...|>, DeepSeek, XML <invoke>, and unclosed <tool_call> formats', () => {
    const gemma = '<|call:run_command{command:<|"|>uname -a<|"|>, timeout_sec:30}|>';
    const gemmaHit = extractFallbackTextToolCalls(gemma, allowed);
    assert.equal(gemmaHit.calls.length, 1);
    assert.equal(gemmaHit.calls[0].name, 'run_command');
    assert.deepEqual(JSON.parse(gemmaHit.calls[0].argsText), {
      command: 'uname -a',
      timeout_sec: 30,
    });

    const deepseek =
      '<｜tool▁call▁begin｜>function<｜tool▁sep｜>run_command\n```json\n{"command":"pwd"}\n```<｜tool▁call▁end｜>';
    const dsHit = extractFallbackTextToolCalls(deepseek, allowed);
    assert.equal(dsHit.calls.length, 1);
    assert.equal(dsHit.calls[0].name, 'run_command');
    assert.deepEqual(JSON.parse(dsHit.calls[0].argsText), { command: 'pwd' });

    const xmlInvoke =
      '<invoke name="read_file"><parameter name="path">package.json</parameter><parameter name="start_line">1</parameter></invoke>';
    const xmlHit = extractFallbackTextToolCalls(xmlInvoke, allowed);
    assert.equal(xmlHit.calls.length, 1);
    assert.equal(xmlHit.calls[0].name, 'read_file');
    assert.deepEqual(JSON.parse(xmlHit.calls[0].argsText), {
      path: 'package.json',
      start_line: 1,
    });

    const unclosed = '<tool_call>{"name":"list_files","arguments":{"path":"."}}';
    const unclosedHit = extractFallbackTextToolCalls(unclosed, allowed);
    assert.equal(unclosedHit.calls.length, 1);
    assert.equal(unclosedHit.calls[0].name, 'list_files');
  });
});

describe('detectUnbackedActionResponse execution integrity guard', () => {
  it('flags phantom completion claims when no shell or edit tool actually ran', () => {
    const res = detectUnbackedActionResponse({
      userPrompt: 'Move models.yaml into ~/llamero and restart the server.',
      assistantText: 'Done! I have moved models.yaml into ~/llamero and restarted the server.',
      mode: 'build',
      hasShellTool: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
    });
    assert.equal(res?.reason, 'phantom_claim');
  });

  it('flags stalled future-intent announcements that stop without calling any tool', () => {
    const res = detectUnbackedActionResponse({
      userPrompt: 'Check why vulkan is failing.',
      assistantText: 'Let me check your Vulkan drivers and run vulkaninfo first:',
      mode: 'build',
      hasShellTool: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
    });
    assert.equal(res?.reason, 'stalled_intent');
  });

  it('flags pasted bash commands both with 0 tools and after read-only inspection without executing', () => {
    const zeroTools = detectUnbackedActionResponse({
      userPrompt: 'Install ripgrep and verify the version.',
      assistantText: 'You can install it like this:\n```bash\ndnf install -y ripgrep\nrg --version\n```',
      mode: 'build',
      hasShellTool: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
    });
    assert.equal(zeroTools?.reason, 'narrated_shell');

    const afterReadOnly = detectUnbackedActionResponse({
      userPrompt: 'Move the four files into ~/llamero',
      assistantText: 'I found the files. Run this command to move them:\n```bash\nmv models.yaml ~/llamero/\n```',
      mode: 'build',
      hasShellTool: true,
      turnToolCallsExecuted: 1,
      turnMutatingOrShellCalls: 0,
    });
    assert.equal(afterReadOnly?.reason, 'narrated_shell');
  });

  it('allows honest responses, real executed turns, explanation-only prompts, and plan mode', () => {
    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Move models.yaml into ~/llamero',
        assistantText: 'I moved models.yaml into ~/llamero and verified with ls.',
        mode: 'build',
        hasShellTool: true,
        turnToolCallsExecuted: 2,
        turnMutatingOrShellCalls: 2,
      }),
      null
    );

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Install vulkan-tools',
        assistantText:
          'I have not run this because it requires sudo password input:\n```bash\nsudo dnf install -y vulkan-tools\n```',
        mode: 'build',
        hasShellTool: true,
        turnToolCallsExecuted: 0,
        turnMutatingOrShellCalls: 0,
      }),
      null
    );

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'How do I check my GPU with vulkaninfo?',
        assistantText: 'Run:\n```bash\nvulkaninfo --summary\n```',
        mode: 'build',
        hasShellTool: true,
        turnToolCallsExecuted: 0,
        turnMutatingOrShellCalls: 0,
      }),
      null
    );

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Fix the build',
        assistantText: 'I have updated the plan.',
        mode: 'plan',
        hasShellTool: false,
        turnToolCallsExecuted: 0,
        turnMutatingOrShellCalls: 0,
      }),
      null
    );
  });

  it('flags Build-mode code dumps into chat when no file edit tool ran (even after inspection)', () => {
    const multiLineDump = detectUnbackedActionResponse({
      userPrompt: 'Update src/App.tsx to add a keyboard shortcut for saving.',
      assistantText: [
        'Here is the updated handler for `src/App.tsx`:',
        '```tsx',
        'useEffect(() => {',
        '  const onKeyDown = (e: KeyboardEvent) => {',
        '    if ((e.metaKey || e.ctrlKey) && e.key === "s") {',
        '      e.preventDefault();',
        '      handleSave();',
        '    }',
        '  };',
        '  window.addEventListener("keydown", onKeyDown);',
        '  return () => window.removeEventListener("keydown", onKeyDown);',
        '}, [handleSave]);',
        '```',
      ].join('\n'),
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 1,
      turnMutatingOrShellCalls: 1,
      turnEditedFiles: false,
    });
    assert.equal(multiLineDump?.reason, 'narrated_code');

    const diffDump = detectUnbackedActionResponse({
      userPrompt: 'Fix the timeout bug in server/lifecycle.ts',
      assistantText: [
        'Apply this change:',
        '```diff',
        '-const timeoutMs = 5000;',
        '+const timeoutMs = 15000;',
        '```',
      ].join('\n'),
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 2,
      turnMutatingOrShellCalls: 0,
      turnEditedFiles: false,
    });
    assert.equal(diffDump?.reason, 'narrated_code');

    const shortHandoffDump = detectUnbackedActionResponse({
      userPrompt: 'Change the port in config.ts to 4000',
      assistantText: 'Replace the port line with:\n```ts\nexport const PORT = 4000;\n```',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 1,
      turnMutatingOrShellCalls: 0,
      turnEditedFiles: false,
    });
    assert.equal(shortHandoffDump?.reason, 'narrated_code');
  });

  it('does not flag code blocks after a real file edit, on explanation-only prompts, or in plan mode', () => {
    const codeReply = [
      'Here is the updated snippet:',
      '```ts',
      'export function greet(name: string): string {',
      '  const cleaned = name.trim() || "world";',
      '  return `Hello, ${cleaned}!`;',
      '}',
      '```',
    ].join('\n');

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Update greet() in src/greet.ts to trim whitespace.',
        assistantText: codeReply,
        mode: 'build',
        hasShellTool: true,
        hasEditTools: true,
        turnToolCallsExecuted: 2,
        turnMutatingOrShellCalls: 1,
        turnEditedFiles: true,
      }),
      null
    );

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Show me an example of a TypeScript greet function without editing any files.',
        assistantText: codeReply,
        mode: 'build',
        hasShellTool: true,
        hasEditTools: true,
        turnToolCallsExecuted: 0,
        turnMutatingOrShellCalls: 0,
        turnEditedFiles: false,
      }),
      null
    );

    assert.equal(
      detectUnbackedActionResponse({
        userPrompt: 'Update greet() in src/greet.ts to trim whitespace.',
        assistantText: codeReply,
        mode: 'plan',
        hasShellTool: false,
        hasEditTools: false,
        turnToolCallsExecuted: 0,
        turnMutatingOrShellCalls: 0,
        turnEditedFiles: false,
      }),
      null
    );
  });
});

describe('Anthropic OpenAI-bridge tool-calling translation', () => {
  it('translates OpenAI tools and tool_choice into Anthropic Messages API schema', () => {
    const out = convertOpenAiToolsToAnthropic(
      [
        {
          type: 'function',
          function: {
            name: 'run_command',
            description: 'Execute a shell command',
            parameters: {
              type: 'object',
              properties: { command: { type: 'string' } },
              required: ['command'],
            },
          },
        },
      ],
      'auto'
    );
    assert.equal(out.tools?.length, 1);
    assert.equal(out.tools?.[0].name, 'run_command');
    assert.deepEqual(out.tools?.[0].input_schema, {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    });
    assert.deepEqual(out.tool_choice, { type: 'auto' });
  });

  it('translates assistant tool_calls and tool results into real Anthropic tool_use / tool_result blocks', () => {
    const translated = convertOpenAiMessagesToAnthropic([
      { role: 'system', content: 'You are Build.' },
      { role: 'user', content: 'List files' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'toolu_1', function: { name: 'run_command', arguments: '{"command":"ls -la"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'exit 0\nREADME.md' },
    ]);
    assert.equal(translated.system, 'You are Build.');
    assert.equal(translated.messages.length, 3);
    assert.equal(translated.messages[1].role, 'assistant');
    assert.ok(Array.isArray(translated.messages[1].content));
    assert.deepEqual(translated.messages[1].content[0], {
      type: 'tool_use',
      id: 'toolu_1',
      name: 'run_command',
      input: { command: 'ls -la' },
    });
    assert.equal(translated.messages[2].role, 'user');
    assert.ok(Array.isArray(translated.messages[2].content));
    assert.deepEqual(translated.messages[2].content[0], {
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      content: 'exit 0\nREADME.md',
    });
  });

  it('converts Anthropic tool_use and thinking response blocks back to OpenAI tool_calls', () => {
    const chunk = convertAnthropicResponseToOpenAi(
      {
        id: 'msg_123',
        stop_reason: 'tool_use',
        content: [
          { type: 'thinking', thinking: 'Need to inspect ~/llamero' },
          { type: 'tool_use', id: 'toolu_9', name: 'run_command', input: { command: 'ls ~/llamero' } },
        ],
        usage: { input_tokens: 100, output_tokens: 25 },
      },
      'claude-sonnet-4-5',
      true
    ) as {
      choices: Array<{
        finish_reason: string;
        delta: {
          reasoning_content?: string;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
    };
    assert.equal(chunk.choices[0].finish_reason, 'tool_calls');
    assert.equal(chunk.choices[0].delta.reasoning_content, 'Need to inspect ~/llamero');
    assert.equal(chunk.choices[0].delta.tool_calls?.length, 1);
    assert.equal(chunk.choices[0].delta.tool_calls?.[0].id, 'toolu_9');
    assert.equal(chunk.choices[0].delta.tool_calls?.[0].function.name, 'run_command');
    assert.deepEqual(JSON.parse(chunk.choices[0].delta.tool_calls?.[0].function.arguments || '{}'), {
      command: 'ls ~/llamero',
    });
  });
});

describe('streaming tool-call accumulation, JSON repair, and Gemma/DeepSeek tag cleanup', () => {
  it('does not collide distinct tool calls when index is omitted or reused, and avoids duplicating repeated names', () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateStreamToolCallDeltas(acc, [
      { index: 0, id: 'call_1', function: { name: 'run_command', arguments: '{"command":"ls"}' } },
    ]);
    // Repeated full name on subsequent chunk for same call
    accumulateStreamToolCallDeltas(acc, [
      { index: 0, id: 'call_1', function: { name: 'run_command', arguments: '' } },
    ]);
    // Distinct call ID reusing index 0 (seen on some OpenAI-compat backends)
    accumulateStreamToolCallDeltas(acc, [
      { index: 0, id: 'call_2', function: { name: 'read_file', arguments: { path: 'models.yaml' } } },
    ]);
    const list = Array.from(acc.values());
    assert.equal(list.length, 2);
    assert.equal(list[0].name, 'run_command');
    assert.equal(list[0].argsText, '{"command":"ls"}');
    assert.equal(list[1].name, 'read_file');
    assert.equal(list[1].argsText, '{"path":"models.yaml"}');
  });

  it('repairs unescaped literal newlines inside JSON string arguments', () => {
    const raw = '{"command":"echo hello\necho world","cwd":"~"}';
    const parsed = tryParseToolArgsJson(raw);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.command, 'echo hello\necho world');
      assert.equal(parsed.value.cwd, '~');
    }
  });

  it('extracts Gemma 4 <|thought|> / <|channel>thought blocks and strips DeepSeek/Llama stop tokens', () => {
    const gemmaThink = extractInlineReasoningTags(
      '<|thought|>Checking files first.<|end_thought|>Running ls now.'
    );
    assert.equal(gemmaThink.reasoning, 'Checking files first.');
    assert.equal(gemmaThink.cleanedContent, 'Running ls now.');

    const gemmaChan = extractInlineReasoningTags(
      '<|channel>thought\nLet me inspect.<channel|>Done.'
    );
    assert.equal(gemmaChan.reasoning, 'Let me inspect.');
    assert.equal(gemmaChan.cleanedContent, 'Done.');

    assert.equal(
      stripSpecialStopTokens('Hello world<｜end▁of▁sentence｜><|end_of_turn|>'),
      'Hello world'
    );
  });
});

describe('workspaceService patching, tilde paths, and multi-line shell permissions', () => {
  it('prevents $& / $$ corruption, rejects empty oldText, and preserves CRLF in patchWorkspaceFile', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-patch-test-'));
    try {
      const shPath = path.join(tmpDir, 'script.sh');
      fs.writeFileSync(shPath, 'echo old\n', 'utf8');
      patchWorkspaceFile(tmpDir, 'script.sh', 'echo old', 'echo "$$" "$&" "$1"');
      assert.equal(fs.readFileSync(shPath, 'utf8'), 'echo "$$" "$&" "$1"\n');

      assert.throws(() => patchWorkspaceFile(tmpDir, 'script.sh', '', 'x'), /non-empty oldText/);

      const crlfPath = path.join(tmpDir, 'win.txt');
      fs.writeFileSync(crlfPath, 'line1\r\nline2\r\nline3\r\n', 'utf8');
      patchWorkspaceFile(tmpDir, 'win.txt', 'line1\nline2', 'line1\nLINE2');
      assert.equal(fs.readFileSync(crlfPath, 'utf8'), 'line1\r\nLINE2\r\nline3\r\n');

      // Trailing-whitespace-tolerant unique line-block fallback
      const wsPath = path.join(tmpDir, 'ws.ts');
      fs.writeFileSync(wsPath, 'const a = 1;   \nconst b = 2;\t\nconst c = 3;\n', 'utf8');
      patchWorkspaceFile(tmpDir, 'ws.ts', 'const a = 1;\nconst b = 2;', 'const a = 10;\nconst b = 20;');
      assert.equal(fs.readFileSync(wsPath, 'utf8'), 'const a = 10;\nconst b = 20;\nconst c = 3;\n');

      // Ambiguous trailing-whitespace matches must NOT silently apply
      const ambigPath = path.join(tmpDir, 'ambig.ts');
      fs.writeFileSync(ambigPath, 'const x = 1;  \nconst y = 2;\nconst x = 1; \nconst y = 2;\n', 'utf8');
      assert.throws(
        () => patchWorkspaceFile(tmpDir, 'ambig.ts', 'const x = 1;\nconst y = 2;', 'const x = 9;\nconst y = 2;'),
        /Could not find target snippet.*line-number/i
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('expands leading ~/ in resolveConfinedWorkspacePath when pointing inside workspace', () => {
    const home = os.homedir();
    const res = resolveConfinedWorkspacePath(home, '~', false);
    assert.equal(res.relativePath, '');
  });

  it('matches multi-line shell commands against permission rules accurately', () => {
    const denyRes = evaluatePermission({
      action: 'shell',
      resource: 'echo start\nrm -rf /',
      rules: [
        { id: 'r1', action: 'shell', resource: '*', effect: 'allow' },
        { id: 'r2', action: 'shell', resource: '*rm -rf /*', effect: 'deny' },
      ],
      terminalPolicy: 'turbo',
      sessionAllowedKeys: new Set(),
    });
    assert.equal(denyRes.effect, 'deny');

    const allowRes = evaluatePermission({
      action: 'shell',
      resource: 'ls -la\npwd',
      rules: [{ id: 'r1', action: 'shell', resource: '*', effect: 'allow' }],
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(),
    });
    assert.equal(allowRes.effect, 'allow');
  });
});

describe('hostEnvironment computer awareness summary', () => {
  it('populates real machine identity fields (username, hostname, shell, homeDir)', () => {
    const summary = getHostEnvironmentSummary();
    assert.ok(summary.username.length > 0);
    assert.ok(summary.hostname.length > 0);
    assert.ok(summary.homeDir.length > 0);
    assert.ok(summary.osName.length > 0);
    assert.ok(Array.isArray(summary.gpuSummary));
    assert.ok(Array.isArray(summary.commonUserDirs));
  });
});

describe('anti-repetition loop guard, read deduplication, and structured tool replay', () => {
  it('canonicalizes tool call signatures regardless of JSON key ordering or nested objects', () => {
    const sigA = canonicalizeToolCallSignature('read-file', {
      end_line: 80,
      path: 'server.ts',
      start_line: 1,
      meta: { b: 2, a: 1 },
    });
    const sigB = canonicalizeToolCallSignature('read-file', {
      meta: { a: 1, b: 2 },
      start_line: 1,
      path: 'server.ts',
      end_line: 80,
    });
    const sigDifferent = canonicalizeToolCallSignature('read-file', {
      path: 'server.ts',
      start_line: 81,
      end_line: 160,
    });
    assert.equal(sigA, sigB);
    assert.notEqual(sigA, sigDifferent);
  });

  it('detects consecutive identical calls, 2-step cycles, 3-step cycles, and non-consecutive repeats', () => {
    assert.equal(detectToolCallLoop(['read:a', 'patch:a', 'cmd:test']).action, 'allow');

    // Warn on 2nd consecutive identical call, stop on 3rd
    const warn2 = detectToolCallLoop(['read:a', 'read:a']);
    assert.equal(warn2.action, 'warn');
    assert.equal(warn2.kind, 'consecutive_identical');

    const stop3 = detectToolCallLoop(['read:a', 'read:a', 'read:a']);
    assert.equal(stop3.action, 'stop');
    assert.equal(stop3.kind, 'consecutive_identical');

    // 2-step ping-pong cycle (A -> B -> A -> B)
    const cycle2 = detectToolCallLoop(['read:a', 'search:b', 'read:a', 'search:b']);
    assert.equal(cycle2.action, 'stop');
    assert.equal(cycle2.kind, 'cycle_2');

    // 3-step cycle (A -> B -> C -> A -> B -> C)
    const cycle3 = detectToolCallLoop(['read:a', 'search:b', 'list:c', 'read:a', 'search:b', 'list:c']);
    assert.equal(cycle3.action, 'stop');
    assert.equal(cycle3.kind, 'cycle_3');

    // Non-consecutive repetition of the same call across a turn (warn at 3, stop at 4)
    const warnTotal = detectToolCallLoop(['read:a', 'list:x', 'read:a', 'list:y', 'read:a']);
    assert.equal(warnTotal.action, 'warn');
    assert.equal(warnTotal.kind, 'repeated_signature');

    const stopTotal = detectToolCallLoop(['read:a', 'list:x', 'read:a', 'list:y', 'read:a', 'list:z', 'read:a']);
    assert.equal(stopTotal.action, 'stop');
    assert.equal(stopTotal.kind, 'repeated_signature');
  });

  it('deduplicates unchanged read-only calls within a turn and invalidates immediately after mutations', () => {
    const dedup = new TurnReadDeduplicator();
    const readSig = canonicalizeToolCallSignature('read-file', { path: 'src/App.tsx' });
    assert.equal(dedup.checkDuplicate('read-file', readSig).duplicate, false);

    dedup.recordCompleted('read-file', readSig, 1, 'read_file');
    const second = dedup.checkDuplicate('read-file', readSig);
    assert.equal(second.duplicate, true);
    if (second.duplicate) {
      assert.equal(second.priorStep, 1);
      assert.match(second.shortCircuitOutput, /Already Executed at Step 1/);
    }

    // Mutating calls are never cached/short-circuited
    const cmdSig = canonicalizeToolCallSignature('run-command', { command: 'npm test' });
    dedup.recordCompleted('run-command', cmdSig, 2, 'run_command');
    assert.equal(dedup.checkDuplicate('run-command', cmdSig).duplicate, false);

    // Mutating action clears read cache so post-edit reads execute fresh
    assert.equal(dedup.invalidateIfMutating('patch-file', 'builtin'), true);
    assert.equal(dedup.checkDuplicate('read-file', readSig).duplicate, false);
  });

  it('replays structured OpenAI tool_calls + tool results (and paired text-fallback turns) without flattening', () => {
    const msg = {
      id: 'm1',
      role: 'assistant' as const,
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        {
          id: 'tc_1',
          name: 'read_file',
          displayName: 'read_file',
          sourceKind: 'builtin' as const,
          args: { path: 'server.ts' },
          status: 'completed' as const,
          output: '1: export const PORT = 3000;',
        },
        {
          id: 'tc_2',
          name: 'mcp__git__status',
          displayName: 'status',
          sourceKind: 'mcp' as const,
          args: {},
          status: 'completed' as const,
          output: 'clean',
        },
        {
          id: 'tc_3',
          name: 'skill:audit',
          displayName: 'audit',
          sourceKind: 'skill' as const,
          args: { name: 'audit' },
          status: 'completed' as const,
          output: 'loaded skill',
        },
      ],
    };

    const nativeEntries = serializeToolCallsToLlmMessages(msg, {
      nativeToolsDisabled: false,
      keepFullOutputs: true,
    });
    assert.equal(nativeEntries.length, 4);
    assert.equal(nativeEntries[0].role, 'assistant');
    const tcs = nativeEntries[0].tool_calls as Array<{ id: string; function: { name: string } }>;
    assert.equal(tcs.length, 3);
    assert.equal(tcs[0].function.name, 'read_file');
    assert.equal(tcs[1].function.name, 'mcp__git__status');
    assert.equal(tcs[2].function.name, 'use_skill');
    assert.equal(nativeEntries[1].role, 'tool');
    assert.equal(nativeEntries[1].tool_call_id, 'tc_1');
    assert.equal(nativeEntries[3].role, 'tool');
    assert.equal(nativeEntries[3].tool_call_id, 'tc_3');

    const fallbackEntries = serializeToolCallsToLlmMessages(msg, {
      nativeToolsDisabled: true,
      keepFullOutputs: true,
    });
    assert.equal(fallbackEntries.length, 2);
    assert.equal(fallbackEntries[0].role, 'assistant');
    assert.equal(fallbackEntries[1].role, 'user');
    assert.match(String(fallbackEntries[0].content), /<tool_call>/);
    assert.match(String(fallbackEntries[1].content), /\[Tool Result: read_file/);
  });

  it('does not trigger false-positive execution-guard retries on follow-up questions or polite closings', () => {
    // Turn 2 follow-up asking what was changed in Turn 1 must NOT trigger phantom_claim
    const followUp = detectUnbackedActionResponse({
      userPrompt: 'What did you change in server.ts?',
      assistantText: 'I updated server.ts to fix the timeout and ran the unit tests.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
      hasPriorSessionToolCalls: true,
      hasPriorSessionMutations: true,
    });
    assert.equal(followUp, null);

    // Polite closing offer (even when matching STALLED_INTENT_RX phrasing) must NOT trigger stalled_intent
    const politeClosing = detectUnbackedActionResponse({
      userPrompt: 'Review app.ts for issues',
      assistantText: 'The function looks clean and handles empty strings.\n\nI will check the test suite next — let me know if you would like me to run it.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 1,
      turnMutatingOrShellCalls: 0,
      turnEditedFiles: false,
    });
    assert.equal(politeClosing, null);

    // Completed mutating turn without a trailing cut-off colon must NOT trigger stalled_intent
    const completedMutating = detectUnbackedActionResponse({
      userPrompt: 'Fix the bug in app.ts',
      assistantText: 'I patched app.ts and verified the build passes.\n\nNext, I will leave the E2E suite up to you.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      turnToolCallsExecuted: 2,
      turnMutatingOrShellCalls: 2,
      turnEditedFiles: true,
    });
    assert.equal(completedMutating, null);

    // Build agent prompt enforces autonomous decision-making and non-repetition
    const buildAgent = BUILTIN_AGENTS.find((a) => a.id === 'build');
    assert.ok(buildAgent);
    assert.match(buildAgent.systemPrompt, /decisions independently/i);
    assert.match(buildAgent.systemPrompt, /NEVER repeat unchanged/i);
    assert.match(buildAgent.systemPrompt, /STOP calling tools once done/i);
  });
});

describe('Workspace-bound sessions, /init, and manual tool invocations', () => {
  it('picks only sessions belonging to the active workspace and returns null for a fresh workspace', () => {
    const sessions = [
      { id: 'sess-old', workspacePath: '/home/dev/old-project/' },
      { id: 'sess-other', workspacePath: '/home/dev/other-project' },
    ];
    assert.equal(normalizeWorkspaceKey('/home/dev/old-project///'), '/home/dev/old-project');
    assert.equal(normalizeWorkspaceKey('/'), '/');

    // Switching to a brand-new workspace with no sessions must NOT fall back to an old workspace session
    const fresh = pickSessionForWorkspace(sessions, '/home/dev/new-project', 'sess-old');
    assert.equal(fresh, null);

    // Matching workspace normalizes trailing slashes and respects preferred session when it matches
    const matched = pickSessionForWorkspace(sessions, '/home/dev/old-project', 'sess-old');
    assert.equal(matched?.id, 'sess-old');

    // Preferred session from a DIFFERENT workspace is ignored in favor of the active workspace's session
    const preferredMismatch = pickSessionForWorkspace(sessions, '/home/dev/other-project', 'sess-old');
    assert.equal(preferredMismatch?.id, 'sess-other');
  });

  it('rebinds empty sessions to the current active workspace for manual actions and respects overrides', () => {
    const emptyOldSession = { workspacePath: '/home/dev/old-project', messages: [] };
    const rebound = resolveWorkspaceForManualAction(emptyOldSession, '/home/dev/new-project');
    assert.equal(rebound.workspacePath, '/home/dev/new-project');
    assert.equal(rebound.shouldRebindSession, true);

    const explicitOverride = resolveWorkspaceForManualAction(
      emptyOldSession,
      '/home/dev/active',
      '/home/dev/explicit'
    );
    assert.equal(explicitOverride.workspacePath, '/home/dev/explicit');
    assert.equal(explicitOverride.shouldRebindSession, true);

    const populatedSession = {
      workspacePath: '/home/dev/old-project',
      messages: [{ id: 'm1', role: 'user' as const, content: 'hi', timestamp: 1 }],
    };
    const keepPopulated = resolveWorkspaceForManualAction(populatedSession, '/home/dev/new-project');
    assert.equal(keepPopulated.workspacePath, '/home/dev/old-project');
    assert.equal(keepPopulated.shouldRebindSession, false);
  });

  it('exposes exact snake_case OpenAI schema tool names, argument flags, and workspace-scoped prompts', () => {
    assert.equal(toSchemaToolName('read-file'), 'read_file');
    assert.equal(toSchemaToolName('mcp__github__list_issues'), 'mcp__github__list_issues');

    const catalog = buildSlashCatalog(
      [],
      [
        {
          id: 'gh',
          name: 'GitHub',
          type: 'stdio',
          enabled: true,
          status: 'connected',
          tools: [
            {
              name: 'get_issue',
              namespacedName: 'mcp__gh__get_issue',
              description: 'Get issue',
              inputSchema: { type: 'object', required: ['number'] },
            },
          ],
        },
      ],
      [],
      [
        {
          id: 'ct1',
          name: 'deploy-preview',
          description: 'Deploy preview',
          filePath: 'extensions/tools/deploy-preview.sh',
          absPath: '/tmp/deploy-preview.sh',
          runtime: 'bash',
          command: '/tmp/deploy-preview.sh',
          args: [],
          source: 'file',
        },
      ]
    );

    const readTool = resolveClosestSlashItem('read_file', catalog);
    assert.ok(readTool);
    assert.equal(readTool.toolName, 'read_file');
    assert.equal(readTool.requiresArgs, true);
    assert.equal(readTool.requiresBuildMode, false);

    const runTool = resolveClosestSlashItem('run-command', catalog);
    assert.ok(runTool);
    assert.equal(runTool.toolName, 'run_command');
    assert.equal(runTool.requiresArgs, true);
    assert.equal(runTool.requiresBuildMode, true);

    const listTool = resolveClosestSlashItem('list_files', catalog);
    assert.ok(listTool);
    assert.equal(listTool.toolName, 'list_files');
    assert.equal(listTool.requiresArgs, false);

    const customTool = resolveClosestSlashItem('deploy-preview', catalog);
    assert.ok(customTool);
    assert.equal(customTool.toolName, 'deploy_preview');

    const mcpTool = resolveClosestSlashItem('gh:get_issue', catalog);
    assert.ok(mcpTool);
    assert.equal(mcpTool.toolName, 'mcp__gh__get_issue');
    assert.equal(mcpTool.requiresArgs, true);

    const initPrompt = buildInitAgentsPrompt('/home/dev/new-project', 'include Rust build steps');
    assert.match(initPrompt, /\[Manual Slash Command: \/init\]/);
    assert.match(initPrompt, /\/home\/dev\/new-project/);
    assert.match(initPrompt, /write_file/);
    assert.match(initPrompt, /include Rust build steps/);

    const manualPrompt = buildManualToolPrompt(readTool, 'package.json', '/home/dev/new-project');
    assert.match(manualPrompt, /\[Manual Tool Call: `read_file`\]/);
    assert.match(manualPrompt, /`read_file`/);
    assert.match(manualPrompt, /\/home\/dev\/new-project/);
    assert.match(manualPrompt, /package\.json/);
  });

  it('enforces manual tool and /init execution in detectUnbackedActionResponse across Build and Plan modes', () => {
    const parsedTool = parseManualToolDirective(
      '[Manual Tool Call: `read_file`] Invoke the `read_file` tool right now with: package.json'
    );
    assert.deepEqual(parsedTool, { kind: 'tool', toolName: 'read_file' });

    const parsedLegacy = parseManualToolDirective('Invoke the `list-files` tool now.');
    assert.deepEqual(parsedLegacy, { kind: 'tool', toolName: 'list_files' });

    const parsedInit = parseManualToolDirective(buildInitAgentsPrompt('/home/dev/new-project'));
    assert.deepEqual(parsedInit, { kind: 'init', toolName: 'write_file' });

    // Ignored manual tool call in Plan mode (0 tools run) MUST be caught as manual_tool_skipped
    const skippedReadInPlan = detectUnbackedActionResponse({
      userPrompt: '[Manual Tool Call: `read_file`] Invoke the `read_file` tool right now with: README.md',
      assistantText: 'README.md usually contains documentation about the project.',
      mode: 'plan',
      hasShellTool: false,
      hasEditTools: false,
      hasAnyTools: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
    });
    assert.equal(skippedReadInPlan?.reason, 'manual_tool_skipped');

    // /init with 0 tools run MUST be caught
    const skippedInit = detectUnbackedActionResponse({
      userPrompt: buildInitAgentsPrompt('/home/dev/new-project'),
      assistantText: 'Sure, here is a template for AGENTS.md.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      hasAnyTools: true,
      turnToolCallsExecuted: 0,
      turnMutatingOrShellCalls: 0,
      turnEditedFiles: false,
    });
    assert.equal(skippedInit?.reason, 'manual_tool_skipped');

    // /init where agent only read files and never wrote AGENTS.md MUST be caught
    const readOnlyInit = detectUnbackedActionResponse({
      userPrompt: buildInitAgentsPrompt('/home/dev/new-project'),
      assistantText: 'I inspected the project structure. It is a Node.js app.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      hasAnyTools: true,
      turnToolCallsExecuted: 2,
      turnMutatingOrShellCalls: 0,
      turnEditedFiles: false,
    });
    assert.equal(readOnlyInit?.reason, 'manual_tool_skipped');

    // /init that actually wrote AGENTS.md passes cleanly
    const completedInit = detectUnbackedActionResponse({
      userPrompt: buildInitAgentsPrompt('/home/dev/new-project'),
      assistantText: 'Created AGENTS.md in /home/dev/new-project based on the repository layout and scripts.',
      mode: 'build',
      hasShellTool: true,
      hasEditTools: true,
      hasAnyTools: true,
      turnToolCallsExecuted: 3,
      turnMutatingOrShellCalls: 1,
      turnEditedFiles: true,
    });
    assert.equal(completedInit, null);
  });
});

describe('permission-gated external file access', () => {
  it('detects outside-workspace paths and confines tools unless allowOutsideWorkspace is true', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-ext-'));
    const wsDir = path.join(tmpBase, 'workspace');
    const extDir = path.join(tmpBase, 'external');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'inside.txt'), 'inside\n', 'utf8');
    const extFile = path.join(extDir, 'notes.txt');
    fs.writeFileSync(extFile, 'external needle line\n', 'utf8');

    try {
      const insideCheck = isPathOutsideWorkspace(wsDir, 'inside.txt');
      assert.equal(insideCheck.outside, false);
      assert.equal(insideCheck.resolvedPath, 'inside.txt');

      const outsideCheck = isPathOutsideWorkspace(wsDir, extFile);
      assert.equal(outsideCheck.outside, true);
      assert.equal(outsideCheck.resolvedPath, fs.realpathSync(extFile).split(path.sep).join('/'));

      // Default confined mode blocks external access
      assert.throws(() => listWorkspaceDirectory(wsDir, { subPath: extDir }), /Access denied/);
      assert.throws(() => findWorkspaceFiles(wsDir, { subPath: extDir }), /Access denied/);
      assert.throws(() => readWorkspaceFile(wsDir, extFile), /Access denied/);
      assert.throws(() => searchWorkspaceText(wsDir, 'needle', { subPath: extDir }), /Access denied/);
      assert.throws(() => writeWorkspaceFile(wsDir, path.join(extDir, 'new.txt'), 'hi'), /Access denied/);
      assert.throws(() => patchWorkspaceFile(wsDir, extFile, 'needle', 'updated'), /Access denied/);

      // Opt-in allowOutsideWorkspace succeeds across all file tools
      const listed = listWorkspaceDirectory(wsDir, { subPath: extDir, allowOutsideWorkspace: true });
      assert.ok(listed.entries.some((e) => e.path.endsWith('/notes.txt')));

      const found = findWorkspaceFiles(wsDir, { subPath: extDir, pattern: '*.txt', allowOutsideWorkspace: true });
      assert.equal(found.matches.length, 1);
      assert.ok(found.matches[0].endsWith('/notes.txt'));

      const read = readWorkspaceFile(wsDir, extFile, { allowOutsideWorkspace: true });
      assert.equal(read.isOutsideWorkspace, true);
      assert.match(read.content, /external needle line/);

      const hits = searchWorkspaceText(wsDir, 'needle', { subPath: extDir, allowOutsideWorkspace: true });
      assert.equal(hits.length, 1);
      assert.ok(hits[0].file.endsWith('/notes.txt'));

      const patched = patchWorkspaceFile(wsDir, extFile, 'needle', 'patched', {
        allowOutsideWorkspace: true,
      });
      assert.equal(patched.isOutsideWorkspace, true);
      assert.match(fs.readFileSync(extFile, 'utf8'), /external patched line/);

      const createdExt = path.join(extDir, 'created.txt');
      const written = writeWorkspaceFile(wsDir, createdExt, 'hello external\n', {
        allowOutsideWorkspace: true,
      });
      assert.equal(written.isOutsideWorkspace, true);
      assert.equal(written.created, true);
      assert.equal(fs.readFileSync(createdExt, 'utf8'), 'hello external\n');
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('gates outside-workspace read and edit behind ask unless explicitly allowed by rule or session', () => {
    // Inside workspace uses default wildcard allow
    const insideRead = evaluatePermission({
      action: 'read',
      resource: 'src/index.ts',
      rules: DEFAULT_PERMISSIONS,
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(),
      isOutsideWorkspace: false,
    });
    assert.equal(insideRead.effect, 'allow');

    // Outside workspace downgrades wildcard allow to ask
    const outsideRead = evaluatePermission({
      action: 'read',
      resource: '/home/user/Downloads/notes.txt',
      rules: DEFAULT_PERMISSIONS,
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(),
      isOutsideWorkspace: true,
    });
    assert.equal(outsideRead.effect, 'ask');
    assert.equal(outsideRead.matchedRule, 'outside-workspace (read)');

    const outsideEdit = evaluatePermission({
      action: 'edit',
      resource: '/home/user/Downloads/notes.txt',
      rules: DEFAULT_PERMISSIONS,
      terminalPolicy: 'turbo',
      sessionAllowedKeys: new Set(),
      isOutsideWorkspace: true,
    });
    assert.equal(outsideEdit.effect, 'ask');
    assert.equal(outsideEdit.matchedRule, 'outside-workspace (edit)');

    // Explicit deny still wins over outside-workspace ask
    const outsideEnv = evaluatePermission({
      action: 'read',
      resource: '/home/user/other/.env',
      rules: DEFAULT_PERMISSIONS,
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(),
      isOutsideWorkspace: true,
    });
    assert.equal(outsideEnv.effect, 'deny');

    // Session-level approval allows subsequent external access to that resource
    const sessionAllowed = evaluatePermission({
      action: 'read',
      resource: '/home/user/Downloads/notes.txt',
      rules: DEFAULT_PERMISSIONS,
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(['read:/home/user/Downloads/notes.txt']),
      isOutsideWorkspace: true,
    });
    assert.equal(sessionAllowed.effect, 'allow');
    assert.equal(sessionAllowed.matchedRule, 'session-allowed');

    // Explicit non-wildcard allow rule permits external path without prompting
    const explicitRuleAllow = evaluatePermission({
      action: 'read',
      resource: '/home/user/Downloads/notes.txt',
      rules: [
        ...DEFAULT_PERMISSIONS,
        { id: 'allow-dl', action: 'read', resource: '/home/user/Downloads/**', effect: 'allow' },
      ],
      terminalPolicy: 'auto',
      sessionAllowedKeys: new Set(),
      isOutsideWorkspace: true,
    });
    assert.equal(explicitRuleAllow.effect, 'allow');
  });
});


