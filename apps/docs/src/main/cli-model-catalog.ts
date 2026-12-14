/**
 * EliteOffice: the models every subscription CLI (Claude Code, Antigravity,
 * Grok Build) and Codex can run, asked in the background and remembered, so
 * the model picker in every app can list them all at once.
 *
 * Each program is asked without a prompt (no usage is spent). The answer is
 * kept in memory and in a small cache file so the picker is filled right
 * after launch; it is asked again once the answer is stale. The main process
 * adds the snapshot to the settings it hands out (`AiSettings.cliCatalogs`);
 * it is never written to ai-settings.json.
 */
import type {
  AiSettings,
  CliModelCatalogEntry,
  CliModelCatalogStatus,
  CliModelCatalogs,
  CodexModelCatalog,
} from '@genoffice/ai-provider'

export const CATALOG_PROVIDERS = ['claude-code', 'antigravity', 'grok-build', 'codex'] as const
export type CatalogProviderId = (typeof CATALOG_PROVIDERS)[number]

/** a list is asked again after this long */
export const CATALOG_READY_STALE_MS = 10 * 60_000
/** a missing or signed-out program is asked again sooner, so a new sign-in shows up quickly */
export const CATALOG_UNAVAILABLE_STALE_MS = 60_000

const MAX_MODELS = 200
const MAX_MODEL_LENGTH = 128
const MAX_LABEL_LENGTH = 80

export function isCatalogProvider(id: unknown): id is CatalogProviderId {
  return typeof id === 'string' && (CATALOG_PROVIDERS as readonly string[]).includes(id)
}

/** What a failed listing means for the picker */
export function catalogErrorStatus(error: unknown): CliModelCatalogStatus {
  const kind = (error as { kind?: unknown } | null)?.kind
  if (kind === 'not-installed') return 'not-installed'
  if (kind === 'signed-out') return 'signed-out'
  // any other kind of CLI error was already classified: its message may quote
  // the program's own output, which must not read as missing or signed out
  if (typeof kind === 'string') return 'error'
  const message = error instanceof Error ? error.message : String(error)
  // Codex reports through plain errors
  if (/ENOENT|not found|could not be found|not installed/i.test(message)) return 'not-installed'
  if (/not (?:signed|logged) in|sign in|log ?in|unauthori[sz]ed|authentication/i.test(message)) {
    return 'signed-out'
  }
  return 'error'
}

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** A catalog entry built from a successful listing, bounded and de-duplicated */
export function readyEntry(catalog: CodexModelCatalog, checkedAt: number): CliModelCatalogEntry {
  const models: string[] = []
  for (const m of Array.isArray(catalog.models) ? catalog.models : []) {
    const id = cleanString(m, MAX_MODEL_LENGTH)
    if (id && !models.includes(id)) models.push(id)
    if (models.length >= MAX_MODELS) break
  }
  const labels: Record<string, string> = {}
  for (const id of models) {
    const label = cleanString(catalog.labels?.[id], MAX_LABEL_LENGTH)
    if (label) labels[id] = label
  }
  const defaultModel = models.includes(catalog.defaultModel) ? catalog.defaultModel : ''
  const entry: CliModelCatalogEntry = { status: 'ready', models, defaultModel, checkedAt }
  if (Object.keys(labels).length > 0) entry.labels = labels
  return entry
}

/** The cache file's content, checked: anything malformed is dropped */
export function sanitizeCatalogs(input: unknown): CliModelCatalogs {
  const out: CliModelCatalogs = {}
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return out
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!isCatalogProvider(id) || typeof raw !== 'object' || raw === null) continue
    const rec = raw as Record<string, unknown>
    const checkedAt =
      typeof rec.checkedAt === 'number' && Number.isFinite(rec.checkedAt) ? rec.checkedAt : 0
    const status = rec.status
    if (status === 'ready') {
      const labels =
        typeof rec.labels === 'object' && rec.labels !== null && !Array.isArray(rec.labels)
          ? (rec.labels as Record<string, string>)
          : undefined
      out[id] = readyEntry(
        {
          models: Array.isArray(rec.models) ? (rec.models as string[]) : [],
          defaultModel: typeof rec.defaultModel === 'string' ? rec.defaultModel : '',
          labels,
        },
        checkedAt,
      )
    } else if (status === 'signed-out' || status === 'not-installed' || status === 'error') {
      out[id] = { status, models: [], defaultModel: '', checkedAt }
    }
  }
  return out
}

function sameContent(a: CliModelCatalogEntry | undefined, b: CliModelCatalogEntry): boolean {
  if (!a) return false
  const strip = (e: CliModelCatalogEntry) => JSON.stringify({ ...e, checkedAt: 0 })
  return strip(a) === strip(b)
}

export interface CliModelCatalogDeps {
  /** ask one program for its models; rejects when it is missing or signed out */
  list: (provider: CatalogProviderId, cliPath: string | undefined) => Promise<CodexModelCatalog>
  /** the stored program path from settings, already sanitized ('' = find it) */
  cliPathOf: (settings: AiSettings, provider: CatalogProviderId) => string | undefined
  load: () => unknown
  save: (catalogs: CliModelCatalogs) => void
  /** a list changed: every window should re-read its settings */
  onChange: () => void
  now?: () => number
}

export class CliModelCatalog {
  private entries: CliModelCatalogs
  private readonly running = new Map<CatalogProviderId, Promise<void>>()
  private readonly now: () => number

  constructor(private readonly deps: CliModelCatalogDeps) {
    this.now = deps.now ?? Date.now
    let loaded: unknown
    try {
      loaded = deps.load()
    } catch {
      loaded = undefined
    }
    this.entries = sanitizeCatalogs(loaded)
  }

  /** a copy for one settings answer */
  snapshot(): CliModelCatalogs {
    return structuredClone(this.entries)
  }

  isStale(provider: CatalogProviderId): boolean {
    const entry = this.entries[provider]
    if (!entry) return true
    const age = this.now() - entry.checkedAt
    return (
      age < 0 ||
      age > (entry.status === 'ready' ? CATALOG_READY_STALE_MS : CATALOG_UNAVAILABLE_STALE_MS)
    )
  }

  /** ask, in the background, every program whose answer is missing or stale */
  refreshStale(settings: AiSettings): void {
    for (const provider of CATALOG_PROVIDERS) {
      if (this.isStale(provider))
        void this.refresh(provider, this.deps.cliPathOf(settings, provider))
    }
  }

  /** ask one program now; a second call while one runs joins it */
  refresh(provider: CatalogProviderId, cliPath: string | undefined): Promise<void> {
    const pending = this.running.get(provider)
    if (pending) return pending
    const run = this.deps
      .list(provider, cliPath)
      .then(
        (catalog) => this.record(provider, catalog),
        (error: unknown) => this.recordError(provider, error),
      )
      .finally(() => this.running.delete(provider))
    this.running.set(provider, run)
    return run
  }

  /** keep a successful listing (also from the settings page's own probe) */
  record(provider: CatalogProviderId, catalog: CodexModelCatalog): void {
    this.put(provider, readyEntry(catalog, this.now()))
  }

  recordError(provider: CatalogProviderId, error: unknown): void {
    const status = catalogErrorStatus(error)
    const previous = this.entries[provider]
    // a one-off failure (timeout, busy CLI) keeps the last good list
    if (status === 'error' && previous?.status === 'ready') {
      this.put(provider, {
        ...previous,
        checkedAt: this.now() - CATALOG_READY_STALE_MS + CATALOG_UNAVAILABLE_STALE_MS,
      })
      return
    }
    this.put(provider, { status, models: [], defaultModel: '', checkedAt: this.now() })
  }

  private put(provider: CatalogProviderId, entry: CliModelCatalogEntry): void {
    const changed = !sameContent(this.entries[provider], entry)
    this.entries = { ...this.entries, [provider]: entry }
    try {
      this.deps.save(this.entries)
    } catch {
      // the cache file only speeds up the next launch
    }
    if (changed) this.deps.onChange()
  }
}
