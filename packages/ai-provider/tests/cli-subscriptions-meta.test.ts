import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { AgentToolDef } from '@genoffice/agent-core'
import { sanitizeAiSettings } from '../src/ai-settings-guard'
import { CLI_SUBSCRIPTION_PROVIDER_IDS, providerUsesCliLogin } from '../src/cli-subscriptions/meta'
import { cliChildEnv } from '../src/cli-subscriptions/process'
import { locateCliProgram, resolveCliProgram } from '../src/cli-subscriptions/locate'
import {
  buildPromptedStructuredTurn,
  parseStructuredTurn,
  StructuredTurnError,
} from '../src/cli-subscriptions/structured-turn'
import { activeProvider, AI_PROVIDERS, defaultAiSettings } from '../src/providers'
import { AI_PROVIDER_ADAPTERS } from '../src/registry'

describe('subscription CLI providers in the catalog', () => {
  it('are listed after Codex, need a CLI path and no key', () => {
    const ids = AI_PROVIDERS.map((meta) => meta.id)
    expect(ids.slice(ids.indexOf('codex'), ids.indexOf('codex') + 4)).toEqual([
      'codex',
      'claude-code',
      'antigravity',
      'grok-build',
    ])
    for (const id of CLI_SUBSCRIPTION_PROVIDER_IDS) {
      const meta = AI_PROVIDERS.find((m) => m.id === id)!
      expect(meta.needsCliPath).toBe(true)
      expect(meta.models).toEqual([])
      expect(AI_PROVIDER_ADAPTERS[id].capabilities.auth).toBe('cli-login')
      expect(AI_PROVIDER_ADAPTERS[id].resolveEndpoint({ apiKey: '', model: '' }).protocol).toBe(
        'cli-subscription',
      )
    }
    const cliLogin = Object.entries(AI_PROVIDER_ADAPTERS)
      .filter(([, adapter]) => adapter.capabilities.auth === 'cli-login')
      .map(([id]) => id)
    expect(cliLogin).toEqual([...CLI_SUBSCRIPTION_PROVIDER_IDS])
  })

  it('can be selected without an API key or model', () => {
    for (const id of CLI_SUBSCRIPTION_PROVIDER_IDS) {
      const settings = { ...defaultAiSettings(), provider: id }
      expect(activeProvider(settings)).toBe(id)
      expect(providerUsesCliLogin(id)).toBe(true)
    }
    expect(providerUsesCliLogin('codex')).toBe(true)
    expect(providerUsesCliLogin('anthropic')).toBe(false)
  })

  it('pass the settings guard, with an invalid CLI path dropped', () => {
    const settings = defaultAiSettings()
    const sanitized = sanitizeAiSettings({
      ...settings,
      provider: 'grok-build',
      providers: {
        ...settings.providers,
        'grok-build': { apiKey: '', model: 'grok-4.6', cliPath: '/no/such/dir/grok' },
        'claude-code': { apiKey: '', model: '', cliPath: 'claude' },
      },
    })
    expect(sanitized?.provider).toBe('grok-build')
    expect(sanitized?.providers['grok-build']?.cliPath).toBeUndefined()
    expect(sanitized?.providers['claude-code']?.cliPath).toBe('claude')
  })
})

describe('child environment', () => {
  it('strips API keys so the subscription login is used', () => {
    const env = cliChildEnv({
      base: {
        PATH: '/usr/bin',
        ANTHROPIC_API_KEY: 'k',
        XAI_API_KEY: 'x',
        GEMINI_API_KEY: 'g',
        HOME: '/h',
      },
      platform: 'linux',
      command: '/opt/cli/bin/grok',
      extra: { GROK_MEMORY: '0' },
    })
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.XAI_API_KEY).toBeUndefined()
    expect(env.GEMINI_API_KEY).toBeUndefined()
    expect(env.PATH).toBe('/opt/cli/bin:/usr/bin')
    expect(env.GROK_MEMORY).toBe('0')
  })
})

const tools: AgentToolDef[] = [
  { name: 'insert', description: 'Insert', inputSchema: { type: 'object' } },
]

describe('structured turn', () => {
  it('builds a prompt carrying the system prompt, tools, schema and conversation', () => {
    const prompt = buildPromptedStructuredTurn(
      'SYS',
      [
        { role: 'user', text: 'hello', images: [{ base64: 'A', mime: 'image/png' }] },
        { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'insert', input: {} }] },
        { role: 'tool', results: [{ id: 'c1', name: 'insert', output: 'ok' }] },
      ],
      tools,
      500,
      { imagesAttached: false },
    )
    expect(prompt).toContain('<response_schema>')
    expect(prompt).toContain('"enum":["insert"]')
    expect(prompt).toContain('"system":"SYS"')
    expect(prompt).toContain('"omittedImages":1')
    expect(prompt).toContain('do not request them again')
  })

  it('parses fenced, embedded and plain answers defensively', () => {
    expect(
      parseStructuredTurn('```json\n{"text":"a","toolCalls":[]}\n```', tools, 'x', 'x'),
    ).toEqual({
      text: 'a',
      toolCalls: [],
    })
    const embedded = parseStructuredTurn(
      'Sure! {"text":"b","toolCalls":[{"name":"insert","input":{"at":1}}]} hope that helps',
      tools,
      'x',
      'x',
    )
    expect(embedded.toolCalls[0]).toMatchObject({ name: 'insert', input: { at: 1 } })
    expect(parseStructuredTurn('just prose', tools, 'x', 'x')).toEqual({
      text: 'just prose',
      toolCalls: [],
    })
  })

  it('never runs an unknown tool and flags bad input', () => {
    const turn = parseStructuredTurn(
      '{"text":"","toolCalls":[{"name":"rm_rf","inputJson":"{}"},{"name":"insert","inputJson":"{bad"}]}',
      tools,
      'x',
      'x',
    )
    expect(turn.toolCalls[0]!.inputError).toMatch(/not a tool of this application/)
    expect(turn.toolCalls[1]!.inputError).toBeDefined()
  })

  it('throws on a broken structure', () => {
    expect(() => parseStructuredTurn('{"text": 1}', tools, 'x', 'x')).toThrow(StructuredTurnError)
    expect(() => parseStructuredTurn('{"text":"a","toolCalls":{}}', tools, 'x', 'x')).toThrow(
      StructuredTurnError,
    )
    expect(() => parseStructuredTurn('{"text":"", "toolCalls":[]}', tools, 'x', 'x')).toThrow(
      StructuredTurnError,
    )
  })
})

describe('locating the CLIs', () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-locate-test-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const executable = (path: string) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '#!/bin/sh\n')
    chmodSync(path, 0o755)
  }
  const isPosix = process.platform !== 'win32'

  it.runIf(isPosix)('finds a CLI on PATH and in the vendor folder', async () => {
    const bin = join(root, 'bin')
    executable(join(bin, 'claude'))
    const home = join(root, 'home')
    executable(join(home, '.grok', 'bin', 'grok'))
    const env = { PATH: bin, HOME: home }
    expect((await locateCliProgram('claude-code', { env, commonDirs: [] }))?.command).toBe(
      join(bin, 'claude'),
    )
    expect((await locateCliProgram('grok-build', { env, commonDirs: [] }))?.command).toBe(
      join(home, '.grok', 'bin', 'grok'),
    )
  })

  it.runIf(isPosix)(
    'honours a configured file or folder, and falls back when it is gone',
    async () => {
      const custom = join(root, 'custom', 'agy')
      executable(custom)
      const env = { PATH: '', HOME: join(root, 'nohome') }
      expect(
        (await locateCliProgram('antigravity', { env, configuredPath: custom }))?.command,
      ).toBe(custom)
      expect(
        (await locateCliProgram('antigravity', { env, configuredPath: join(root, 'custom') }))
          ?.command,
      ).toBe(custom)
      expect(
        await locateCliProgram('antigravity', {
          env,
          configuredPath: join(root, 'gone', 'agy'),
          commonDirs: [],
        }),
      ).toBeNull()
    },
  )

  it('reports a missing CLI with an install hint', async () => {
    await expect(
      resolveCliProgram('grok-build', {
        env: { PATH: '', HOME: join(root, 'empty') },
        commonDirs: [],
        platform: 'linux',
      }),
    ).rejects.toThrow(/Grok Build CLI was not found\. Install/)
  })
})
