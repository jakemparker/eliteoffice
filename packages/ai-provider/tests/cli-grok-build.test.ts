import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AgentToolDef } from '@genoffice/agent-core'
import {
  chatGrokBuild,
  grokBuildLaunchArgs,
  grokFailure,
  listGrokModels,
  parseGrokModels,
  streamGrokBuild,
} from '../src/cli-subscriptions/grok-build'
import { collector, fakeDeps, fakeSpawn, type FakeChild } from './cli-fake'

const tools: AgentToolDef[] = [
  { name: 'add_slide', description: 'Add a slide', inputSchema: { type: 'object' } },
]

function argAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

/** A fake headless `grok` that emits streaming-json `events`, then exits */
function scriptedGrok(child: FakeChild, events: unknown[], code = 0): void {
  setImmediate(() => {
    for (const event of events) child.send(event)
    child.exit(code)
  })
}

describe('grok build launch args', () => {
  const args = grokBuildLaunchArgs('grok-4.6', '/tmp/run/work/prompt.txt', '/tmp/run/work')

  it('reads the prompt from a file and streams JSON', () => {
    expect(argAfter(args, '--prompt-file')).toBe('/tmp/run/work/prompt.txt')
    expect(argAfter(args, '--output-format')).toBe('streaming-json')
    expect(argAfter(args, '--cwd')).toBe('/tmp/run/work')
    expect(argAfter(args, '--model')).toBe('grok-4.6')
    expect(args).not.toContain('-p')
  })

  it('denies every built-in tool family and turns off agents, web and memory', () => {
    const denied = args.flatMap((arg, i) => (args[i - 1] === '--deny' ? [arg] : []))
    expect(denied).toEqual(['Bash', 'Edit', 'Write', 'Read', 'Grep', 'WebFetch', 'MCPTool'])
    expect(argAfter(args, '--permission-mode')).toBe('dontAsk')
    expect(argAfter(args, '--disallowed-tools')).toContain('run_terminal_cmd')
    expect(argAfter(args, '--disallowed-tools')).toContain('Agent')
    expect(argAfter(args, '--sandbox')).toBe('strict')
    expect(argAfter(args, '--max-turns')).toBe('1')
    for (const flag of [
      '--disable-web-search',
      '--no-subagents',
      '--no-plan',
      '--no-memory',
      '--no-auto-update',
    ]) {
      expect(args).toContain(flag)
    }
    expect(args).not.toContain('--yolo')
    expect(args).not.toContain('--always-approve')
  })

  it('validates the model name', () => {
    expect(grokBuildLaunchArgs('', '/p', '/c')).not.toContain('--model')
    expect(() => grokBuildLaunchArgs('--yolo', '/p', '/c')).toThrow(/Invalid Grok model/)
  })
})

describe('grok build turn', () => {
  it('writes the prompt to a file, not argv, and parses the structured answer', async () => {
    let promptText = ''
    let argv: string[] = []
    let env: NodeJS.ProcessEnv = {}
    const fake = fakeSpawn((child, record) => {
      argv = record.args
      env = record.options.env ?? {}
      promptText = readFileSync(argAfter(record.args, '--prompt-file')!, 'utf8')
      scriptedGrok(child, [
        { type: 'thought', data: 'thinking' },
        { type: 'text', data: 'Here you go: {"text":"Added a slide.",' },
        {
          type: 'text',
          data: '"toolCalls":[{"name":"add_slide","inputJson":"{\\"title\\":\\"Q3\\"}"}]}',
        },
        { type: 'usage', usage: { input_tokens: 5, output_tokens: 7 } },
        { type: 'end', stopReason: 'end_turn', sessionId: 's' },
      ])
    })
    const out = collector()
    const deps = fakeDeps('grok-build', fake.spawn)
    deps.baseEnv = { ...deps.baseEnv, XAI_API_KEY: 'xai-should-not-pass' }
    await streamGrokBuild(
      { apiKey: '', model: '' },
      'DOC SYSTEM PROMPT',
      [{ role: 'user', text: 'add a Q3 slide' }],
      tools,
      1000,
      out.cb,
      deps,
    )
    expect(out.deltas.join('')).toBe('Added a slide.')
    expect(out.calls).toMatchObject([{ name: 'add_slide', input: { title: 'Q3' } }])
    expect(out.stops).toEqual(['end_turn'])
    expect(promptText).toContain('DOC SYSTEM PROMPT')
    expect(promptText).toContain('add a Q3 slide')
    expect(argv.join(' ')).not.toContain('DOC SYSTEM PROMPT')
    expect(env.XAI_API_KEY).toBeUndefined()
    expect(env.GROK_DISABLE_AUTOUPDATER).toBe('1')
    expect(fake.calls[0]!.child.stdinEnded).toBe(true)
  })

  it('stops the run on any tool call event', async () => {
    const fake = fakeSpawn((child) =>
      scriptedGrok(child, [
        { type: 'tool_call', toolCallId: 'c1', toolName: 'read_file', status: 'in_progress' },
        { type: 'end', stopReason: 'end_turn' },
      ]),
    )
    const out = collector()
    await expect(
      streamGrokBuild(
        { apiKey: '', model: '' },
        's',
        [{ role: 'user', text: 'x' }],
        tools,
        100,
        out.cb,
        fakeDeps('grok-build', fake.spawn),
      ),
    ).rejects.toMatchObject({ kind: 'unsafe-tools' })
  })

  it('reports a signed-out CLI with the login command', async () => {
    const fake = fakeSpawn((child) =>
      scriptedGrok(
        child,
        [
          {
            type: 'error',
            message: "Couldn't start session: Run `grok login` first, or set XAI_API_KEY.",
          },
        ],
        1,
      ),
    )
    const run = chatGrokBuild(
      { apiKey: '', model: '' },
      's',
      'hi',
      new AbortController().signal,
      fakeDeps('grok-build', fake.spawn),
    )
    await expect(run).rejects.toMatchObject({ kind: 'signed-out' })
    await expect(run).rejects.toThrow(/run `grok login`/)
  })

  it('reads an exit without events through stderr', async () => {
    const fake = fakeSpawn((child) => {
      setImmediate(() => {
        child.stderr.write("error: unexpected argument '--no-memory' found\n")
        child.exit(2)
      })
    })
    await expect(
      chatGrokBuild(
        { apiKey: '', model: '' },
        's',
        'hi',
        new AbortController().signal,
        fakeDeps('grok-build', fake.spawn),
      ),
    ).rejects.toMatchObject({ kind: 'needs-update' })
  })

  it('answers a plain chat', async () => {
    const fake = fakeSpawn((child) =>
      scriptedGrok(child, [
        { type: 'text', data: 'OK' },
        { type: 'end', stopReason: 'end_turn' },
      ]),
    )
    await expect(
      chatGrokBuild(
        { apiKey: '', model: 'grok-4.6' },
        's',
        'say ok',
        new AbortController().signal,
        fakeDeps('grok-build', fake.spawn),
      ),
    ).resolves.toEqual({ ok: true, content: 'OK' })
  })

  it('reports a missing CLI', async () => {
    const fake = fakeSpawn((child) => {
      child.pid = undefined
      setImmediate(() =>
        child.emit('error', Object.assign(new Error('spawn grok'), { code: 'ENOENT' })),
      )
    })
    const run = chatGrokBuild(
      { apiKey: '', model: '' },
      's',
      'hi',
      new AbortController().signal,
      fakeDeps('grok-build', fake.spawn),
    )
    await expect(run).rejects.toMatchObject({ kind: 'not-installed' })
    await expect(run).rejects.toThrow(/Grok Build CLI was not found/)
  })

  it('classifies failure text', () => {
    expect(grokFailure('Authentication failed')).toMatchObject({ kind: 'signed-out' })
    expect(grokFailure('429 Too Many Requests')).toMatchObject({ kind: 'rate-limit' })
    expect(grokFailure('', 3).message).toMatch(/exited \(3\)/)
  })
})

describe('grok build model list', () => {
  it('parses text output', () => {
    expect(
      parseGrokModels(
        'Available models:\n* grok-4.6 (default)\n  grok-4.6-fast\n  grok-code-2  Fast coding model\n',
      ),
    ).toEqual({ models: ['grok-4.6', 'grok-4.6-fast', 'grok-code-2'], defaultModel: 'grok-4.6' })
  })

  it('parses JSON output', () => {
    expect(
      parseGrokModels(
        JSON.stringify({ models: [{ id: 'grok-4.6', default: true }, { id: 'grok-5' }] }),
      ),
    ).toEqual({ models: ['grok-4.6', 'grok-5'], defaultModel: 'grok-4.6' })
  })

  it('runs `grok models`', async () => {
    const fake = fakeSpawn((child) => {
      setImmediate(() => {
        child.stdout.write('grok-4.6\ngrok-4.6-fast\n')
        child.exit(0)
      })
    })
    const catalog = await listGrokModels(
      undefined,
      new AbortController().signal,
      fakeDeps('grok-build', fake.spawn),
    )
    expect(fake.calls[0]!.args).toEqual(['models'])
    expect(catalog.models).toEqual(['grok-4.6', 'grok-4.6-fast'])
  })
})
