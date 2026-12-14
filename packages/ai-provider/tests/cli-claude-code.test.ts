import { describe, expect, it } from 'vitest'
import type { AgentToolDef } from '@genoffice/agent-core'
import {
  MODEL_NAME,
  buildClaudeCodeInput,
  chatClaudeCodeCli,
  claudeCodeCliLaunchArgs,
  claudeCodeModels,
  listClaudeCodeModels,
  streamClaudeCodeCli,
} from '../src/cli-subscriptions/claude-code'
import { CliRunError, notInstalledError } from '../src/cli-subscriptions/errors'
import { collector, fakeDeps, fakeSpawn, type FakeChild } from './cli-fake'

const tools: AgentToolDef[] = [
  {
    name: 'insert_text',
    description: 'Insert text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
]
const config = { apiKey: '', model: 'sonnet' }

/** A CLI that accepts the setup, reports `toolsListed`, then answers with `answer` */
function scriptedClaude(
  child: FakeChild,
  options: {
    toolsListed?: string[]
    structured?: unknown
    plainText?: string
    result?: Record<string, unknown>
    assistantError?: { code: string; text: string }
  },
): void {
  child.onInput((line) => {
    const message = JSON.parse(line) as { type: string }
    if (message.type === 'control_request') {
      child.send({
        type: 'control_response',
        response: { subtype: 'success', request_id: 'initialize', response: {} },
      })
      return
    }
    if (message.type !== 'user') return
    child.send({
      type: 'system',
      subtype: 'init',
      tools: options.toolsListed ?? ['StructuredOutput'],
      mcp_servers: [],
    })
    if (options.assistantError) {
      child.send({
        type: 'assistant',
        error: options.assistantError.code,
        message: { content: [{ type: 'text', text: options.assistantError.text }] },
      })
    }
    if (options.plainText) {
      child.send({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: options.plainText },
        },
      })
    }
    child.send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
      ...(options.structured !== undefined ? { structured_output: options.structured } : {}),
      ...options.result,
    })
    child.exit(0)
  })
}

describe('claude code launch args', () => {
  it('disables tools, settings, MCP and slash commands, and never uses --bare', () => {
    const args = claudeCodeCliLaunchArgs('opus', { type: 'object' })
    expect(args).not.toContain('--bare')
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual([
      '--tools',
      '',
    ])
    expect(args).toContain('--restricted')
    expect(args).toContain('--strict-mcp-config')
    expect(
      args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2),
    ).toEqual(['--setting-sources', ''])
    expect(args).toContain('--no-session-persistence')
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual([
      '--model',
      'opus',
    ])
    expect(args.at(-2)).toBe('--json-schema')
  })

  it('leaves the model out when none is set and refuses option-like names', () => {
    expect(claudeCodeCliLaunchArgs('')).not.toContain('--model')
    expect(() => claudeCodeCliLaunchArgs('--dangerously-skip-permissions')).toThrow(/Invalid/)
    expect(MODEL_NAME.test('claude-sonnet-5-5[1m]')).toBe(true)
  })

  it('sends the system prompt and conversation over stdin, not argv', () => {
    const input = buildClaudeCodeInput(
      'SECRET SYSTEM',
      [{ role: 'user', text: 'hello doc', images: [{ base64: 'AAA', mime: 'image/png' }] }],
      tools,
      1000,
    )
    expect(input.initialize.request.systemPrompt[0]).toBe('SECRET SYSTEM')
    const blocks = input.user.message.content
    expect(blocks.some((b) => b.type === 'image')).toBe(true)
    expect(JSON.stringify(blocks)).toContain('hello doc')
    expect(claudeCodeCliLaunchArgs('', { type: 'object' }).join(' ')).not.toContain('SECRET')
  })
})

describe('claude code turn', () => {
  it('runs a structured turn and delivers text and tool calls', async () => {
    const fake = fakeSpawn((child) =>
      scriptedClaude(child, {
        structured: {
          text: 'Done.',
          toolCalls: [{ name: 'insert_text', inputJson: '{"text":"hi"}' }],
        },
      }),
    )
    const out = collector()
    await streamClaudeCodeCli(
      config,
      'system',
      [{ role: 'user', text: 'insert hi' }],
      tools,
      1000,
      out.cb,
      fakeDeps('claude-code', fake.spawn),
    )
    expect(out.deltas.join('')).toBe('Done.')
    expect(out.calls).toHaveLength(1)
    expect(out.calls[0]).toMatchObject({ name: 'insert_text', input: { text: 'hi' } })
    const record = fake.calls[0]!
    expect(record.options.cwd).toMatch(/eliteoffice-claude-code-/)
    expect(record.options.shell).toBe(false)
    // the system prompt went first, the user message only after it was accepted
    expect(JSON.parse(record.child.written[0]!).type).toBe('control_request')
    expect(JSON.parse(record.child.written[1]!).type).toBe('user')
  })

  it('stops the run when the CLI reports a tool other than StructuredOutput', async () => {
    const fake = fakeSpawn((child) =>
      scriptedClaude(child, { toolsListed: ['StructuredOutput', 'Bash'], structured: {} }),
    )
    const out = collector()
    const run = streamClaudeCodeCli(
      config,
      's',
      [{ role: 'user', text: 'x' }],
      tools,
      1000,
      out.cb,
      fakeDeps('claude-code', fake.spawn),
    )
    await expect(run).rejects.toMatchObject({ kind: 'unsafe-tools' })
    expect(fake.calls[0]!.child.killed).toBe(true)
  })

  it('reports a signed-out CLI with the login steps', async () => {
    const fake = fakeSpawn((child) =>
      scriptedClaude(child, {
        assistantError: { code: 'authentication_failed', text: 'Please run /login' },
        result: { subtype: 'error_during_execution', is_error: true, result: 'Not logged in' },
      }),
    )
    const out = collector()
    const run = streamClaudeCodeCli(
      config,
      's',
      [{ role: 'user', text: 'x' }],
      tools,
      1000,
      out.cb,
      fakeDeps('claude-code', fake.spawn),
    )
    await expect(run).rejects.toBeInstanceOf(CliRunError)
    await expect(run).rejects.toThrow(/run `claude`, type \/login/)
  })

  it('answers a plain chat with the streamed text', async () => {
    const fake = fakeSpawn((child) => scriptedClaude(child, { toolsListed: [], plainText: 'OK' }))
    const result = await chatClaudeCodeCli(
      config,
      'test',
      'say ok',
      new AbortController().signal,
      fakeDeps('claude-code', fake.spawn),
    )
    expect(result).toEqual({ ok: true, content: 'OK' })
  })

  it('reports a CLI that cannot be found', async () => {
    const out = collector()
    const run = streamClaudeCodeCli(
      config,
      's',
      [{ role: 'user', text: 'x' }],
      tools,
      1000,
      out.cb,
      {
        resolveProgram: async () => {
          throw notInstalledError('claude-code')
        },
      },
    )
    await expect(run).rejects.toMatchObject({ kind: 'not-installed' })
    await expect(run).rejects.toThrow(/Claude Code CLI was not found/)
  })

  it('maps a spawn ENOENT to not-installed', async () => {
    const fake = fakeSpawn((child) => {
      child.pid = undefined
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' })))
    })
    const out = collector()
    const run = streamClaudeCodeCli(
      config,
      's',
      [{ role: 'user', text: 'x' }],
      tools,
      1000,
      out.cb,
      fakeDeps('claude-code', fake.spawn),
    )
    await expect(run).rejects.toMatchObject({ kind: 'not-installed' })
  })
})

describe('claude code model list', () => {
  it('reads the models from the setup answer without sending a prompt', async () => {
    const fake = fakeSpawn((child) =>
      child.onInput(() => {
        child.send({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: 'initialize',
            response: {
              account: { email: 'someone@example.com' },
              models: [
                { value: 'default', resolvedModel: 'sonnet' },
                { value: 'sonnet', displayName: 'Sonnet' },
                { value: 'opus', displayName: 'Opus' },
                { value: '--bad', displayName: 'Bad' },
              ],
            },
          },
        })
        setImmediate(() => child.exit(0))
      }),
    )
    const catalog = await listClaudeCodeModels(
      { signal: new AbortController().signal },
      fakeDeps('claude-code', fake.spawn),
    )
    expect(catalog).toEqual({
      models: ['sonnet', 'opus'],
      defaultModel: 'sonnet',
      labels: { sonnet: 'Sonnet', opus: 'Opus' },
    })
    expect(fake.calls[0]!.child.written).toHaveLength(1)
  })

  it('labels shortcuts with their newest model and picks the default by its exact id', () => {
    expect(
      claudeCodeModels({
        models: [
          { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' },
          { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' },
          { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
          { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8' },
        ],
      }),
    ).toEqual({
      models: ['opus', 'sonnet', 'claude-opus-4-8'],
      defaultModel: 'opus',
      labels: {
        opus: 'Opus 5.5 (newest)',
        sonnet: 'Sonnet 5.5 (newest)',
        'claude-opus-4-8': 'Opus 4.8',
      },
    })
  })

  it('names subscription entries by the version in their description', () => {
    expect(
      claudeCodeModels({
        models: [
          {
            value: 'default',
            resolvedModel: 'claude-opus-5-5',
            displayName: 'Default (recommended)',
          },
          {
            value: 'opus',
            resolvedModel: 'claude-opus-5-5',
            displayName: 'Opus',
            description: 'Opus 5.5 · For complex work and everyday tasks',
          },
          {
            value: 'claude-fable-5-2[1m]',
            resolvedModel: 'claude-fable-5-2',
            displayName: 'Fable',
            description: 'Fable 5.2 · Most capable for your hardest tasks',
          },
        ],
      }),
    ).toEqual({
      models: ['opus', 'claude-fable-5-2[1m]'],
      defaultModel: 'opus',
      labels: { opus: 'Opus 5.5 (newest)', 'claude-fable-5-2[1m]': 'Fable 5.2 (1M context)' },
    })
  })

  it('ignores entries that could not go on the command line', () => {
    expect(claudeCodeModels({ models: [{ value: 'a b' }, { value: 'haiku' }] })).toEqual({
      models: ['haiku'],
      defaultModel: '',
    })
  })
})
