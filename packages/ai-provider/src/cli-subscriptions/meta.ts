/**
 * EliteOffice: the subscription CLI providers as catalog entries. Browser-safe
 * (no Node imports): the settings UI, the model picker and the provider
 * registry all read these.
 *
 * Each provider drives a CLI the user already installed and signed in to with
 * a consumer subscription, the way upstream drives the Codex CLI: no API key,
 * the app keeps its own agent loop and tools, and the CLI's own tools are off.
 */
import type { ProviderAdapter } from '../registry'
import type { AiProviderId, AiProviderMeta } from '../types'

export type CliSubscriptionProviderId = 'claude-code' | 'antigravity' | 'grok-build'

export const CLI_SUBSCRIPTION_PROVIDER_IDS: readonly CliSubscriptionProviderId[] = [
  'claude-code',
  'antigravity',
  'grok-build',
]

export const CLI_SUBSCRIPTION_PROVIDER_METAS: AiProviderMeta[] = [
  {
    id: 'claude-code',
    label: 'Claude Code (Pro/Max)',
    // filled at runtime from the CLI's own model list; empty runs the CLI's default
    models: [],
    defaultModel: '',
    keyPlaceholder: '',
    needsCliPath: true,
  },
  {
    id: 'antigravity',
    label: 'Antigravity (Gemini)',
    models: [],
    defaultModel: '',
    keyPlaceholder: '',
    needsCliPath: true,
  },
  {
    id: 'grok-build',
    label: 'Grok Build (SuperGrok)',
    models: [],
    defaultModel: '',
    keyPlaceholder: '',
    needsCliPath: true,
  },
]

/** Display names for messages */
export const CLI_SUBSCRIPTION_LABELS: Record<CliSubscriptionProviderId, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  'grok-build': 'Grok Build',
}

/** What the user runs to sign in, quoted in "not signed in" errors and the settings hint */
export const CLI_SUBSCRIPTION_LOGIN_HINTS: Record<CliSubscriptionProviderId, string> = {
  'claude-code':
    'Open a terminal, run `claude`, type /login and sign in with your Claude Pro or Max account.',
  antigravity:
    'Open the Antigravity CLI (`agy`) in a terminal and sign in with your Google account.',
  'grok-build':
    'Open a terminal and run `grok login` (or `grok login --device-auth`) to sign in with your SuperGrok / X Premium+ account.',
}

/** How the user installs the CLI, quoted in "not installed" errors */
export const CLI_SUBSCRIPTION_INSTALL_HINTS: Record<CliSubscriptionProviderId, string> = {
  'claude-code': 'Install Claude Code (https://claude.com/claude-code), or set its path here.',
  antigravity:
    'Install the Antigravity CLI (`agy`, https://antigravity.google), or set its path here.',
  'grok-build':
    'Install the Grok Build CLI (`grok`, https://docs.x.ai/build/cli), or set its path here.',
}

export function isCliSubscriptionProvider(id: unknown): id is CliSubscriptionProviderId {
  return (CLI_SUBSCRIPTION_PROVIDER_IDS as readonly unknown[]).includes(id)
}

/**
 * True for every provider that signs in through a local CLI instead of an API
 * key (upstream's Codex plus the subscription CLIs): such a provider needs
 * neither a key nor a model id before a request.
 */
export function providerUsesCliLogin(id: AiProviderId | string): boolean {
  return id === 'codex' || isCliSubscriptionProvider(id)
}

/** Registry entries; `metaOf` is the registry's own lookup, passed in to avoid an import cycle */
export function cliSubscriptionAdapters(
  metaOf: (id: AiProviderId) => AiProviderMeta,
): Record<CliSubscriptionProviderId, ProviderAdapter> {
  const adapter = (id: CliSubscriptionProviderId): ProviderAdapter => ({
    meta: metaOf(id),
    capabilities: { auth: 'cli-login', vision: id !== 'grok-build' },
    resolveEndpoint() {
      return { protocol: 'cli-subscription', baseUrl: '' }
    },
  })
  return {
    'claude-code': adapter('claude-code'),
    antigravity: adapter('antigravity'),
    'grok-build': adapter('grok-build'),
  }
}
