/**
 * Failures of a subscription CLI run, with the next step the user should take
 * written into the message (the editors show `error.message` as is).
 */
import {
  CLI_SUBSCRIPTION_INSTALL_HINTS,
  CLI_SUBSCRIPTION_LABELS,
  CLI_SUBSCRIPTION_LOGIN_HINTS,
  type CliSubscriptionProviderId,
} from './meta'

export type CliRunErrorKind =
  | 'not-installed'
  | 'signed-out'
  | 'needs-update'
  | 'rate-limit'
  | 'unsafe-tools'
  | 'failed'

export class CliRunError extends Error {
  constructor(
    readonly kind: CliRunErrorKind,
    message: string,
    readonly provider: CliSubscriptionProviderId,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'CliRunError'
  }
}

export function notInstalledError(
  provider: CliSubscriptionProviderId,
  detail?: string,
): CliRunError {
  const label = CLI_SUBSCRIPTION_LABELS[provider]
  return new CliRunError(
    'not-installed',
    `${label} CLI was not found${detail ? ` (${detail})` : ''}. ${CLI_SUBSCRIPTION_INSTALL_HINTS[provider]}`,
    provider,
  )
}

export function signedOutError(provider: CliSubscriptionProviderId, detail?: string): CliRunError {
  const label = CLI_SUBSCRIPTION_LABELS[provider]
  return new CliRunError(
    'signed-out',
    `${label} is not signed in${detail ? ` (${detail})` : ''}. ${CLI_SUBSCRIPTION_LOGIN_HINTS[provider]} Then try again.`,
    provider,
  )
}

export function needsUpdateError(provider: CliSubscriptionProviderId, detail: string): CliRunError {
  return new CliRunError(
    'needs-update',
    `${CLI_SUBSCRIPTION_LABELS[provider]} CLI is too old for this app: ${detail}. Update it and try again.`,
    provider,
  )
}

export function unsafeToolsError(provider: CliSubscriptionProviderId, reason: string): CliRunError {
  return new CliRunError('unsafe-tools', `${reason}; the run was stopped`, provider)
}

/** A spawn failure: ENOENT means the configured or found file is not there */
export function startFailure(provider: CliSubscriptionProviderId, error: unknown): Error {
  if ((error as { code?: unknown } | null)?.code === 'ENOENT') {
    return notInstalledError(provider, 'it could not be started')
  }
  return new CliRunError(
    'failed',
    `${CLI_SUBSCRIPTION_LABELS[provider]} could not be run: ${error instanceof Error ? error.message : String(error)}`,
    provider,
    { cause: error },
  )
}

export function cancelledError(provider: CliSubscriptionProviderId): Error {
  const error = new Error(`${CLI_SUBSCRIPTION_LABELS[provider]} request was cancelled`)
  error.name = 'AbortError'
  return error
}

const DIAGNOSTIC_LIMIT = 4_000

export function appendDiagnostic(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString()
  return next.length <= DIAGNOSTIC_LIMIT ? next : next.slice(-DIAGNOSTIC_LIMIT)
}
