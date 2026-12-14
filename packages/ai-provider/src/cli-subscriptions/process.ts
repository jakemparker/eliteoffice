/**
 * Starting and stopping the subscription CLIs. A CLI is always started from
 * its resolved file with an argument list, never through a shell, with a
 * sanitised environment, and every child is registered so that quitting ends
 * it together with whatever it started itself.
 *
 * Adapted from IeumOffice (Apache-2.0, https://github.com/pblsketch/ieumoffice)
 * `packages/ai-provider/src/subscription/process.ts` and `subscription/env.ts`;
 * the leftover-record persistence was left out.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { delimiter, dirname, isAbsolute, win32 } from 'node:path'
import type { CliSubscriptionProgram } from './locate'

/** The part of a child process this module needs; lets tests pass a stand-in */
export interface CliChildLike {
  readonly pid?: number | undefined
  kill(signal?: NodeJS.Signals | number): boolean
  once(event: string, listener: (...args: any[]) => void): unknown
  unref?(): void
}

export type CliSpawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess

/**
 * Variables a subscription CLI is never started with: each one moves the CLI
 * from the user's subscription login to an API key or another billing route.
 */
export const CLI_STRIPPED_ENV_VARS: readonly string[] = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GEMINI_BASE_URL',
  'AGY_ADC_AUTH',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_VERTEXAI',
  // Grok Build: an API key is used when no session token is active, and the
  // endpoint variables point the CLI at another inference service
  'XAI_API_KEY',
  'GROK_CODE_XAI_API_KEY',
  'GROK_MODELS_BASE_URL',
  'GROK_MODELS_LIST_URL',
  'GROK_AUTH_PROVIDER_COMMAND',
]

export interface CliEnvOptions {
  /** the environment to copy; the app's own when absent. Never modified. */
  base?: NodeJS.ProcessEnv | undefined
  platform?: NodeJS.Platform | undefined
  /** the file that will be started; its directory goes to the front of PATH when absolute */
  command?: string | undefined
  /** variables for this run, applied last */
  extra?: Record<string, string> | undefined
}

/** A copy of `base` without `CLI_STRIPPED_ENV_VARS` (case-insensitive on Windows) */
export function cliChildEnv(options: CliEnvOptions = {}): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const env: NodeJS.ProcessEnv = { ...(options.base ?? process.env) }
  const stripped = new Set(CLI_STRIPPED_ENV_VARS)
  for (const name of Object.keys(env)) {
    if (stripped.has(platform === 'win32' ? name.toUpperCase() : name)) delete env[name]
  }
  // Electron on Windows can omit HOME even though USERPROFILE is present; the
  // CLIs use HOME to find their login.
  if (platform === 'win32' && !env.HOME && env.USERPROFILE) env.HOME = env.USERPROFILE
  const command = options.command
  if (command && isAbsolute(command)) {
    const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
    const separator = platform === 'win32' ? ';' : delimiter
    env[key] = `${dirname(command)}${separator}${env[key] ?? ''}`
  }
  return { ...env, ...options.extra }
}

const KILL_GRACE_MS = 2_000

function validPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0
}

const WINDOWS_ROOT_PATTERN = /^[A-Za-z]:(?:\\[^\\/:*?"<>|%\r\n]+)+\\?$/

function windowsSystemDir(env: NodeJS.ProcessEnv): string {
  const root = [env.SystemRoot, env.SYSTEMROOT, env.windir].find(
    (value) => value !== undefined && WINDOWS_ROOT_PATTERN.test(value),
  )
  return win32.join(root ?? 'C:\\Windows', 'System32')
}

export interface KillTreeOptions {
  /** POSIX: SIGKILL at once instead of SIGTERM first. Windows always forces. */
  force?: boolean | undefined
  platform?: NodeJS.Platform | undefined
  kill?: ((pid: number, signal?: NodeJS.Signals | number) => void) | undefined
}

/**
 * End a process and everything it started. Windows: `taskkill /T /F`.
 * Elsewhere: a signal to the child's own process group (it is started
 * detached). Never throws; a process already gone is fine.
 */
export function killProcessTree(
  target: number | { readonly pid?: number | undefined },
  options: KillTreeOptions = {},
): void {
  const pid = typeof target === 'number' ? target : target.pid
  if (!validPid(pid)) return
  const platform = options.platform ?? process.platform
  const kill = options.kill ?? ((id, signal) => void process.kill(id, signal))
  const killSingle = (signal?: NodeJS.Signals): void => {
    try {
      kill(pid, signal)
    } catch {
      /* already gone */
    }
  }
  if (platform === 'win32') {
    try {
      const killer = nodeSpawn(
        win32.join(windowsSystemDir(process.env), 'taskkill.exe'),
        ['/PID', String(pid), '/T', '/F'],
        { cwd: windowsSystemDir(process.env), stdio: 'ignore', windowsHide: true },
      )
      killer.once('error', () => killSingle())
      killer.unref()
    } catch {
      killSingle()
    }
    return
  }
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      kill(-pid, signal)
    } catch {
      killSingle(signal)
    }
  }
  if (options.force) {
    signalGroup('SIGKILL')
    return
  }
  signalGroup('SIGTERM')
  const timer = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS)
  timer.unref?.()
}

const liveChildren = new Set<number>()
let exitHookInstalled = false

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  // children lead their own process group, so they would outlive the app otherwise
  process.once('exit', shutdownCliSubscriptionChildren)
}

/** End every subscription CLI this app started. Synchronous; safe to call more than once. */
export function shutdownCliSubscriptionChildren(): void {
  const pids = [...liveChildren]
  liveChildren.clear()
  for (const pid of pids) killProcessTree(pid, { force: true })
}

export function trackedCliChildCount(): number {
  return liveChildren.size
}

export interface CliSpawnOptions {
  cwd?: string | undefined
  /** environment to sanitise; the app's own when absent */
  baseEnv?: NodeJS.ProcessEnv | undefined
  /** variables for this run, applied after the sanitising */
  env?: Record<string, string> | undefined
  platform?: NodeJS.Platform | undefined
  /** stand-in for tests */
  spawn?: CliSpawn | undefined
  /** false: do not register for shutdown (tests) */
  track?: boolean | undefined
}

/**
 * Start a located CLI: its resolved file, an argument list, the sanitised
 * environment, three pipes, no shell. On POSIX it leads its own process group
 * so the whole group can be ended.
 */
export function spawnCliProgram(
  program: CliSubscriptionProgram,
  args: string[],
  options: CliSpawnOptions = {},
): ChildProcess {
  const platform = options.platform ?? process.platform
  const spawn = options.spawn ?? nodeSpawn
  const child = spawn(program.command, [...program.prefixArgs, ...args], {
    cwd: options.cwd,
    env: cliChildEnv({
      base: options.baseEnv,
      platform,
      command: program.command,
      extra: { ...program.env, ...options.env },
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    detached: platform !== 'win32',
  })
  const pid = child.pid
  if (options.track !== false && validPid(pid)) {
    installExitHook()
    liveChildren.add(pid)
    child.once('exit', () => liveChildren.delete(pid))
  }
  return child
}
