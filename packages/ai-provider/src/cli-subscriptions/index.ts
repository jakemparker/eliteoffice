/**
 * EliteOffice: routing for the subscription CLI providers (Claude Code,
 * Antigravity, Grok Build). `stream.ts` and `chat.ts` hand every request whose
 * endpoint protocol is `cli-subscription` to these two functions.
 */
import type { AgentMessage, AgentToolDef } from '@genoffice/agent-core'
import type { StreamCallbacks } from '../protocols/shared'
import type { AiChatResponse, AiProviderConfig, AiProviderId, CodexModelCatalog } from '../types'
import { AI_IDLE_TIMEOUT_MS, createStreamWatchdog } from '../watchdog'
import { chatAntigravity, listAntigravityModels, streamAntigravity } from './antigravity'
import { chatClaudeCodeCli, listClaudeCodeModels, streamClaudeCodeCli } from './claude-code'
import { chatGrokBuild, listGrokModels, streamGrokBuild } from './grok-build'
import { isCliSubscriptionProvider, type CliSubscriptionProviderId } from './meta'

export {
  CLI_SUBSCRIPTION_LABELS,
  CLI_SUBSCRIPTION_LOGIN_HINTS,
  CLI_SUBSCRIPTION_PROVIDER_IDS,
  isCliSubscriptionProvider,
  providerUsesCliLogin,
  type CliSubscriptionProviderId,
} from './meta'
export { CliRunError, type CliRunErrorKind } from './errors'
export { shutdownCliSubscriptionChildren } from './process'

function providerOf(provider: AiProviderId): CliSubscriptionProviderId {
  if (!isCliSubscriptionProvider(provider)) {
    throw new Error(`Not a subscription CLI provider: ${provider}`)
  }
  return provider
}

/** One streamed, tool-calling turn of the agent loop */
export async function streamCliSubscription(
  provider: AiProviderId,
  config: AiProviderConfig,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  cb: StreamCallbacks,
): Promise<void> {
  const id = providerOf(provider)
  // a CLI that goes silent is ended like a stalled HTTP stream; starting the
  // CLI and its sign-in check count against the first-output budget, so that
  // budget is the idle one rather than the HTTP connect one
  const wd = createStreamWatchdog(cb.signal, AI_IDLE_TIMEOUT_MS, AI_IDLE_TIMEOUT_MS)
  const guarded: StreamCallbacks = {
    ...cb,
    signal: wd.signal,
    onActivity: () => {
      wd.touch()
      cb.onActivity?.()
    },
  }
  return wd.guard(() => {
    switch (id) {
      case 'claude-code':
        return streamClaudeCodeCli(config, system, messages, tools, maxTokens, guarded)
      case 'antigravity':
        return streamAntigravity(config, system, messages, tools, maxTokens, guarded)
      case 'grok-build':
        return streamGrokBuild(config, system, messages, tools, maxTokens, guarded)
    }
  })
}

/** One-shot chat (connection test, naming, summaries) */
export async function chatCliSubscription(
  provider: AiProviderId,
  config: AiProviderConfig,
  system: string,
  user: string,
  signal: AbortSignal,
): Promise<AiChatResponse> {
  const id = providerOf(provider)
  switch (id) {
    case 'claude-code':
      return chatClaudeCodeCli(config, system, user, signal)
    case 'antigravity':
      return chatAntigravity(config, system, user, signal)
    case 'grok-build':
      return chatGrokBuild(config, system, user, signal)
  }
}

const MODEL_LIST_LIMIT_MS = 30_000

/**
 * The live model list of a subscription CLI, for the settings page. Rejects
 * with an actionable message when the CLI is missing or signed out. `cliPath`
 * must already be sanitised (`sanitizeCliPath`).
 */
export async function listCliSubscriptionModels(
  provider: unknown,
  cliPath?: string,
): Promise<CodexModelCatalog> {
  if (!isCliSubscriptionProvider(provider)) {
    throw new Error('Not a subscription CLI provider')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MODEL_LIST_LIMIT_MS)
  timer.unref?.()
  try {
    switch (provider) {
      case 'claude-code':
        return await listClaudeCodeModels({ cliPath, signal: controller.signal })
      case 'antigravity':
        return await listAntigravityModels(cliPath, controller.signal)
      case 'grok-build':
        return await listGrokModels(cliPath, controller.signal)
    }
  } finally {
    clearTimeout(timer)
  }
}
