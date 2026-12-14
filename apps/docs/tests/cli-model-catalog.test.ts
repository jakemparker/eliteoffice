import { describe, expect, it, vi } from 'vitest'
import type { AiSettings, CliModelCatalogs, CodexModelCatalog } from '@genoffice/ai-provider'
import {
  CATALOG_READY_STALE_MS,
  CATALOG_UNAVAILABLE_STALE_MS,
  CliModelCatalog,
  catalogErrorStatus,
  sanitizeCatalogs,
  type CatalogProviderId,
} from '../src/main/cli-model-catalog'

const SETTINGS = { provider: 'genspark', providers: {} } as unknown as AiSettings

function setup(
  list: (provider: CatalogProviderId) => Promise<CodexModelCatalog>,
  stored: unknown = {},
) {
  let now = 1_000_000
  const saved: CliModelCatalogs[] = []
  const onChange = vi.fn()
  const catalog = new CliModelCatalog({
    list: (provider) => list(provider),
    cliPathOf: () => undefined,
    load: () => stored,
    save: (c) => saved.push(c),
    onChange,
    now: () => now,
  })
  return { catalog, saved, onChange, advance: (ms: number) => (now += ms) }
}

function errorOfKind(kind: string): Error {
  return Object.assign(new Error(kind), { kind })
}

describe('CLI model catalog', () => {
  it('asks every program once and keeps the lists with their names', async () => {
    const list = vi.fn(async (provider: CatalogProviderId): Promise<CodexModelCatalog> => {
      if (provider === 'claude-code') {
        return {
          models: ['opus', 'sonnet'],
          defaultModel: 'opus',
          labels: { opus: 'Opus 5.5 (newest)' },
        }
      }
      if (provider === 'antigravity') return { models: ['gemini-4-hydrogen'], defaultModel: '' }
      if (provider === 'grok-build') throw errorOfKind('signed-out')
      throw errorOfKind('not-installed')
    })
    const { catalog, onChange } = setup(list)
    catalog.refreshStale(SETTINGS)
    catalog.refreshStale(SETTINGS) // joins the running checks
    await vi.waitFor(() => expect(Object.keys(catalog.snapshot())).toHaveLength(4))
    expect(list).toHaveBeenCalledTimes(4)
    const snap = catalog.snapshot()
    expect(snap['claude-code']).toMatchObject({
      status: 'ready',
      models: ['opus', 'sonnet'],
      defaultModel: 'opus',
      labels: { opus: 'Opus 5.5 (newest)' },
    })
    expect(snap['antigravity']?.models).toEqual(['gemini-4-hydrogen'])
    expect(snap['grok-build']?.status).toBe('signed-out')
    expect(snap['codex']?.status).toBe('not-installed')
    expect(onChange).toHaveBeenCalledTimes(4)
  })

  it('asks again only when an answer is stale, sooner for a missing sign-in', async () => {
    const list = vi.fn(async (provider: CatalogProviderId): Promise<CodexModelCatalog> => {
      if (provider === 'grok-build') throw errorOfKind('signed-out')
      return { models: ['m'], defaultModel: '' }
    })
    const { catalog, advance } = setup(list)
    catalog.refreshStale(SETTINGS)
    await vi.waitFor(() => expect(Object.keys(catalog.snapshot())).toHaveLength(4))
    list.mockClear()
    catalog.refreshStale(SETTINGS)
    expect(list).not.toHaveBeenCalled()
    advance(CATALOG_UNAVAILABLE_STALE_MS + 1)
    catalog.refreshStale(SETTINGS)
    expect(list.mock.calls.map((c) => c[0])).toEqual(['grok-build'])
    await vi.waitFor(() => expect(catalog.isStale('grok-build')).toBe(false))
    list.mockClear()
    advance(CATALOG_READY_STALE_MS)
    catalog.refreshStale(SETTINGS)
    expect(list).toHaveBeenCalledTimes(4)
  })

  it('keeps the last good list through a one-off failure and does not announce it', async () => {
    let fail = false
    const { catalog, onChange, advance } = setup(async () => {
      if (fail) throw new Error('timed out')
      return { models: ['opus'], defaultModel: '' }
    })
    await catalog.refresh('claude-code', undefined)
    onChange.mockClear()
    fail = true
    advance(CATALOG_READY_STALE_MS + 1)
    await catalog.refresh('claude-code', undefined)
    expect(catalog.snapshot()['claude-code']?.models).toEqual(['opus'])
    expect(onChange).not.toHaveBeenCalled()
    // and it is retried soon rather than in ten minutes
    advance(CATALOG_UNAVAILABLE_STALE_MS + 1)
    expect(catalog.isStale('claude-code')).toBe(true)
  })

  it('starts from the cache file and drops anything malformed in it', () => {
    const { catalog } = setup(async () => ({ models: [], defaultModel: '' }), {
      'claude-code': {
        status: 'ready',
        models: ['opus', 7, 'opus'],
        defaultModel: 'gone',
        checkedAt: 5,
      },
      antigravity: { status: 'weird', checkedAt: 5 },
      notaprovider: { status: 'ready', models: ['x'] },
    })
    expect(catalog.snapshot()).toEqual({
      'claude-code': { status: 'ready', models: ['opus'], defaultModel: '', checkedAt: 5 },
    })
    expect(sanitizeCatalogs('nope')).toEqual({})
  })

  it('reads plain errors from Codex', () => {
    expect(catalogErrorStatus(new Error('spawn codex ENOENT'))).toBe('not-installed')
    expect(catalogErrorStatus(new Error('Not logged in. Run codex login'))).toBe('signed-out')
    expect(catalogErrorStatus(new Error('boom'))).toBe('error')
    // a classified CLI failure is not re-read from its message
    expect(
      catalogErrorStatus(Object.assign(new Error('config not found'), { kind: 'failed' })),
    ).toBe('error')
  })
})
