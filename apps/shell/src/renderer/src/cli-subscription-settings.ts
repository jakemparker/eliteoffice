/**
 * EliteOffice: settings-page copy and helpers for the subscription CLI
 * providers (Claude Code, Antigravity, Grok Build). Kept out of strings.ts so
 * upstream's dictionaries merge untouched; the copy is English in every
 * language for now. Codex keeps upstream's localized strings.
 */
import {
  CLI_SUBSCRIPTION_LOGIN_HINTS,
  isCliSubscriptionProvider,
} from '@genoffice/ai-provider/browser'

export interface CliSubscriptionCopy {
  hint: string
  pathLabel: string
  pathHint: string
  placeholder: string
}

const COPY = {
  'claude-code': {
    hint: `Uses the Claude Code CLI you have installed and signed in to with a Claude Pro or Max plan; no API key is needed. ${CLI_SUBSCRIPTION_LOGIN_HINTS['claude-code']} Claude Code runs with its own tools, settings and MCP servers turned off.`,
    pathLabel: 'Claude Code executable',
    pathHint: 'Only set this for a custom install; leave blank to find `claude` automatically.',
    placeholder: 'Auto-detect (recommended)',
  },
  antigravity: {
    hint: `Uses Google Antigravity (Gemini models) through its ACP server mode, signed in with your Google account; no API key is needed. ${CLI_SUBSCRIPTION_LOGIN_HINTS.antigravity} Antigravity runs sandboxed with every tool refused.`,
    pathLabel: 'Antigravity CLI executable',
    pathHint: 'Only set this for a custom install; leave blank to find `agy` automatically.',
    placeholder: 'Auto-detect (recommended)',
  },
  'grok-build': {
    hint: `Uses the Grok Build CLI signed in with SuperGrok or X Premium+; no API key is needed. ${CLI_SUBSCRIPTION_LOGIN_HINTS['grok-build']} Grok runs headless with its tools denied and a strict sandbox. Images are not sent to Grok.`,
    pathLabel: 'Grok Build executable',
    pathHint: 'Only set this for a custom install; leave blank to find `grok` automatically.',
    placeholder: 'Auto-detect (recommended)',
  },
} satisfies Record<string, CliSubscriptionCopy>

/** The copy of a subscription CLI provider, or undefined for every other provider (Codex included) */
export function cliSubscriptionCopy(provider: string): CliSubscriptionCopy | undefined {
  return isCliSubscriptionProvider(provider) ? COPY[provider] : undefined
}

/** The main process's own message, without Electron's "Error invoking remote method …" wrapper */
export function cliModelsErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^\w*Error:\s*/, '')
}
