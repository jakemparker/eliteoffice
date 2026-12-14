import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentToolDef } from '@genoffice/agent-core'
import {
  antigravityAcpLaunchArgs,
  antigravityTier,
  chatAntigravity,
  listAntigravityModels,
  parseAntigravityModels,
  rejectOption,
  streamAntigravity,
} from '../src/cli-subscriptions/antigravity'
import { collector, fakeDeps, fakeSpawn, type FakeChild } from './cli-fake'

const tools: AgentToolDef[] = [
  { name: 'set_cell', description: 'Set a cell', inputSchema: { type: 'object' } },
]

const SESSION_NEW = {
  sessionId: 'sess-1',
  _meta: { antigravity: { tier: { id: 'g1-pro-tier' } } },
  configOptions: [
    {
      id: 'model',
      currentValue: 'gemini-3-pro',
      options: [
        { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
        { value: 'gemini-3-flash', name: 'Gemini 3 Flash' },
      ],
    },
  ],
}

interface ServerScript {
  sessionNew?: unknown
  sessionNewError?: { code: number; message: string }
  /** notifications sent while the prompt runs, before its answer */
  updates?: unknown[]
  /** a permission request sent during the prompt; its answer is recorded */
  permission?: unknown
  stopReason?: string
}

/** A fake `agy acp` that answers the bridge's JSON-RPC requests */
function scriptedAgy(child: FakeChild, script: ServerScript, seen: unknown[]): void {
  child.onInput((line) => {
    const msg = JSON.parse(line) as {
      id?: number
      method?: string
      params?: unknown
      result?: unknown
    }
    seen.push(msg)
    if (msg.method === undefined) return // a response of ours
    const reply = (result: unknown) => child.send({ jsonrpc: '2.0', id: msg.id, result })
    switch (msg.method) {
      case 'initialize':
        reply({ protocolVersion: 1, agentCapabilities: {} })
        return
      case 'session/new':
        if (script.sessionNewError) {
          child.send({ jsonrpc: '2.0', id: msg.id, error: script.sessionNewError })
          return
        }
        reply(script.sessionNew ?? SESSION_NEW)
        return
      case 'session/set_config_option':
      case 'session/close':
        reply({})
        return
      case 'session/prompt':
        if (script.permission) {
          child.send({
            jsonrpc: '2.0',
            id: 99,
            method: 'session/request_permission',
            params: script.permission,
          })
        }
        for (const update of script.updates ?? []) {
          child.send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 'sess-1', update },
          })
        }
        setImmediate(() => reply({ stopReason: script.stopReason ?? 'end_turn' }))
        return
    }
  })
  // stdin closed: the fake leaves
  child.stdin.on('finish', () => child.exit(0))
}

const chunk = (text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
})

describe('antigravity launch', () => {
  it('uses ACP with sandbox, no telemetry, no default customizations and an isolated gemini dir', () => {
    expect(antigravityAcpLaunchArgs('/tmp/x/gemini')).toEqual([
      'acp',
      '--sandbox',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--gemini-dir',
      '/tmp/x/gemini',
    ])
    expect(antigravityAcpLaunchArgs('/g')).not.toContain('--dangerously-skip-permissions')
  })

  it('never picks an allow option', () => {
    expect(
      rejectOption([
        { kind: 'allow_once', optionId: 'a' },
        { kind: 'reject_once', optionId: 'r' },
      ]),
    ).toEqual({ outcome: 'selected', optionId: 'r' })
    expect(rejectOption([{ kind: 'allow_always', optionId: 'a' }])).toEqual({
      outcome: 'cancelled',
    })
  })

  it('reads models and tier from session/new', () => {
    expect(parseAntigravityModels(SESSION_NEW)).toEqual({
      models: ['gemini-3-pro', 'gemini-3-flash'],
      defaultModel: 'gemini-3-pro',
      labels: { 'gemini-3-pro': 'Gemini 3 Pro', 'gemini-3-flash': 'Gemini 3 Flash' },
    })
    expect(
      parseAntigravityModels({
        models: { currentModelId: 'b', availableModels: [{ modelId: 'a' }, { modelId: 'b' }] },
      }),
    ).toEqual({ models: ['a', 'b'], defaultModel: 'b' })
    // EliteOffice: the thinking-level variants follow the config option's models
    expect(
      parseAntigravityModels({
        configOptions: [
          {
            id: 'model',
            currentValue: 'gemini-4-hydrogen',
            options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
          },
        ],
        models: {
          currentModelId: 'gemini-4-hydrogen-high',
          availableModels: [
            { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
            { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
            { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
            { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
          ],
        },
      }),
    ).toEqual({
      models: [
        'gemini-4-hydrogen',
        'gemini-4-hydrogen-low',
        'gemini-4-hydrogen-medium',
        'gemini-4-hydrogen-high',
        'gemini-4-hydrogen-xhigh',
      ],
      defaultModel: 'gemini-4-hydrogen',
      labels: {
        'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
        'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
        'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)',
        'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
        'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (XHigh)',
      },
    })
    expect(antigravityTier(SESSION_NEW._meta)).toEqual({ id: 'g1-pro-tier', subscription: true })
    expect(antigravityTier({ antigravity: { tier: { id: 'gcp-standard' } } })?.subscription).toBe(
      false,
    )
  })
})

describe('antigravity turn', () => {
  it('runs a prompted structured turn and refuses every tool permission', async () => {
    const seen: unknown[] = []
    let gemDir = ''
    const fake = fakeSpawn((child, record) => {
      gemDir = record.args[record.args.indexOf('--gemini-dir') + 1]!
      scriptedAgy(
        child,
        {
          permission: {
            toolCall: { title: 'read_file' },
            options: [
              { kind: 'allow_once', optionId: 'yes' },
              { kind: 'reject_once', optionId: 'no' },
            ],
          },
          updates: [
            chunk('```json\n{"text":"Filled A1.","toolCalls":[{"name":"set_cell",'),
            chunk('"inputJson":"{\\"ref\\":\\"A1\\"}"}]}\n```'),
          ],
        },
        seen,
      )
      // the isolated settings were written before the CLI started
      const settings = JSON.parse(
        readFileSync(join(gemDir, 'antigravity-cli', 'settings.json'), 'utf8'),
      ) as Record<string, unknown>
      expect(settings.toolPermission).toBe('request-review')
      expect(settings.allowNonWorkspaceAccess).toBe(false)
    })
    const out = collector()
    await streamAntigravity(
      { apiKey: '', model: 'gemini-3-flash' },
      'You edit sheets',
      [{ role: 'user', text: 'fill A1' }],
      tools,
      2000,
      out.cb,
      fakeDeps('antigravity', fake.spawn),
    )
    expect(out.deltas.join('')).toBe('Filled A1.')
    expect(out.calls).toMatchObject([{ name: 'set_cell', input: { ref: 'A1' } }])
    const permissionAnswer = seen.find((m) => (m as { id?: number }).id === 99) as {
      result: { outcome: unknown }
    }
    expect(permissionAnswer.result.outcome).toEqual({ outcome: 'selected', optionId: 'no' })
    const modelSet = seen.find(
      (m) => (m as { method?: string }).method === 'session/set_config_option',
    ) as { params: Record<string, unknown> }
    expect(modelSet.params).toMatchObject({ configId: 'model', value: 'gemini-3-flash' })
    const sessionNew = seen.find((m) => (m as { method?: string }).method === 'session/new') as {
      params: { mcpServers: unknown[] }
    }
    expect(sessionNew.params.mcpServers).toEqual([])
    const prompt = seen.find((m) => (m as { method?: string }).method === 'session/prompt') as {
      params: { prompt: Array<{ text?: string }> }
    }
    expect(prompt.params.prompt[0]!.text).toContain('You edit sheets')
    // the run's folder is gone once it ended
    await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(gemDir)).toBe(false)
  })

  it('stops the run when a tool runs anyway', async () => {
    const fake = fakeSpawn((child) =>
      scriptedAgy(
        child,
        {
          updates: [
            {
              sessionUpdate: 'tool_call',
              toolCallId: 't1',
              title: 'run_command',
              status: 'completed',
            },
          ],
        },
        [],
      ),
    )
    const out = collector()
    await expect(
      streamAntigravity(
        { apiKey: '', model: '' },
        's',
        [{ role: 'user', text: 'x' }],
        tools,
        100,
        out.cb,
        fakeDeps('antigravity', fake.spawn),
      ),
    ).rejects.toMatchObject({ kind: 'unsafe-tools' })
  })

  it('reports a signed-out CLI with the sign-in step', async () => {
    const fake = fakeSpawn((child) =>
      scriptedAgy(
        child,
        { sessionNewError: { code: -32000, message: 'Authentication required' } },
        [],
      ),
    )
    const run = chatAntigravity(
      { apiKey: '', model: '' },
      's',
      'hi',
      new AbortController().signal,
      fakeDeps('antigravity', fake.spawn),
    )
    await expect(run).rejects.toMatchObject({ kind: 'signed-out' })
    await expect(run).rejects.toThrow(/sign in with your Google account/)
  })

  it('uses a login that is not a consumer subscription (work account)', async () => {
    const fake = fakeSpawn((child) =>
      scriptedAgy(
        child,
        {
          sessionNew: {
            ...SESSION_NEW,
            _meta: { antigravity: { tier: { id: 'workspace-tier' } } },
          },
          updates: [chunk('hello')],
        },
        [],
      ),
    )
    await expect(
      chatAntigravity(
        { apiKey: '', model: '' },
        's',
        'hi',
        new AbortController().signal,
        fakeDeps('antigravity', fake.spawn),
      ),
    ).resolves.toMatchObject({ ok: true, content: 'hello' })
  })

  it('rejects an invalid structured answer', async () => {
    const fake = fakeSpawn((child) => scriptedAgy(child, { updates: [chunk('{"text": 5}')] }, []))
    const out = collector()
    await expect(
      streamAntigravity(
        { apiKey: '', model: '' },
        's',
        [{ role: 'user', text: 'x' }],
        tools,
        100,
        out.cb,
        fakeDeps('antigravity', fake.spawn),
      ),
    ).rejects.toThrow(/invalid structured response/)
  })

  it('lists models without sending a prompt', async () => {
    const seen: unknown[] = []
    const fake = fakeSpawn((child) => scriptedAgy(child, {}, seen))
    const catalog = await listAntigravityModels(
      undefined,
      new AbortController().signal,
      fakeDeps('antigravity', fake.spawn),
    )
    expect(catalog.models).toEqual(['gemini-3-pro', 'gemini-3-flash'])
    expect(seen.some((m) => (m as { method?: string }).method === 'session/prompt')).toBe(false)
  })

  it('reports a missing CLI', async () => {
    const fake = fakeSpawn((child) => {
      child.pid = undefined
      setImmediate(() =>
        child.emit('error', Object.assign(new Error('spawn agy'), { code: 'ENOENT' })),
      )
    })
    await expect(
      chatAntigravity(
        { apiKey: '', model: '' },
        's',
        'hi',
        new AbortController().signal,
        fakeDeps('antigravity', fake.spawn),
      ),
    ).rejects.toMatchObject({ kind: 'not-installed' })
  })
})
