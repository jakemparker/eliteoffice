/**
 * Bridge to xAI's Grok Build CLI (`grok`), signed in with SuperGrok / X
 * Premium+ (`grok login`). Designed by analogy with the Codex and Claude Code
 * bridges: the app keeps its own agent loop and tools, and each model turn is
 * one headless `grok` run that is told to answer with the structured turn as
 * JSON (Grok's headless mode has no response-schema option for this use), as
 * upstream's Codex bridge does in `buildCodexAppServerPrompt`.
 *
 * Isolation, per the CLI's headless and permissions docs
 * (docs.x.ai/build/cli/headless-scripting, the grok-build user guide
 * 14-headless-mode / 18-sandbox / 22-permissions-and-safety):
 * - the prompt (system prompt, conversation, tool list) goes in a file read
 *   with `--prompt-file`, never on the command line (headless mode does not
 *   read stdin); the file lives in the run's own empty working folder;
 * - the agent system prompt is replaced by a fixed one (`--system-prompt-override`);
 * - every built-in tool family is denied (`--deny Bash`, `Read`, `Edit`, …;
 *   deny rules win over everything except hooks), the known built-in tools
 *   are removed (`--disallowed-tools`), web search, subagents, plan mode and
 *   memory are off, `--permission-mode dontAsk` refuses anything not
 *   pre-approved, `--sandbox strict` confines the process, `--max-turns 1`;
 * - API-key and endpoint variables are stripped, so only the `grok login`
 *   session is used; auto-update is off;
 * - and the flags are not trusted: a `tool_call` event in the stream ends the
 *   run.
 */
import type { ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentMessage, AgentToolDef } from '@genoffice/agent-core'
import { isPlainObject, usageCount, type StreamCallbacks } from '../protocols/shared'
import type { AiChatResponse, AiProviderConfig, AiTokenUsage, CodexModelCatalog } from '../types'
import {
  CliRunError,
  appendDiagnostic,
  cancelledError,
  needsUpdateError,
  signedOutError,
  startFailure,
  unsafeToolsError,
} from './errors'
import { readLines } from './lines'
import { resolveCliProgram, type CliSubscriptionProgram } from './locate'
import { killProcessTree, spawnCliProgram, type CliSpawn } from './process'
import {
  StructuredTurnError,
  buildPlainPrompt,
  buildPromptedStructuredTurn,
  parseStructuredTurn,
} from './structured-turn'
import { createCliTempDir, removeCliTempDir } from './temp-dirs'

const PROVIDER = 'grok-build' as const
const BUDGET_LABEL = 'grok-build-cli'
const TEMP_PREFIX = 'eliteoffice-grok-build-'
const PROMPT_FILE = 'prompt.txt'
const MODEL_LIST_TIMEOUT_MS = 20_000
const MAX_MODEL_LIST_OUTPUT = 256 * 1024

/** A model id as `-m` takes it; never something that could read as an option */
export const GROK_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

/** Built-in tool families, each denied outright (`ToolPrefix` rule syntax) */
const DENIED_TOOL_FAMILIES = ['Bash', 'Edit', 'Write', 'Read', 'Grep', 'WebFetch', 'MCPTool']

/** Built-in tool names the docs list, removed from the toolset; `Agent` disables subagents */
const DISALLOWED_TOOLS = [
  'read_file',
  'write_file',
  'search_replace',
  'edit',
  'list_dir',
  'grep',
  'run_terminal_cmd',
  'bash',
  'web_search',
  'web_fetch',
  'todo_write',
  'memory',
  'session_search',
  'Agent',
]

/** Background work and discovery a per-turn run has no use for */
const GROK_RUN_ENV: Readonly<Record<string, string>> = {
  GROK_DISABLE_AUTOUPDATER: '1',
  GROK_MEMORY: '0',
  GROK_CLAUDE_SKILLS_ENABLED: 'false',
  GROK_CURSOR_SKILLS_ENABLED: 'false',
}

const SYSTEM_PROMPT_OVERRIDE =
  'You are the language-model backend embedded in an office application. You have no tools: never read or change files, run commands, search or browse the web, call MCP servers or spawn agents. Follow the instructions in the user message exactly.'

/**
 * The whole command line: fixed flags, the prompt file's path, the run's own
 * working folder and the validated model name. Nothing a person or document
 * wrote is on it.
 */
export function grokBuildLaunchArgs(model: string, promptFile: string, cwd: string): string[] {
  const name = model.trim()
  if (name && !GROK_MODEL_NAME.test(name)) {
    throw new Error(`Invalid Grok model name: ${name.slice(0, 80)}`)
  }
  return [
    '--prompt-file',
    promptFile,
    '--verbatim',
    '--output-format',
    'streaming-json',
    '--cwd',
    cwd,
    '--system-prompt-override',
    SYSTEM_PROMPT_OVERRIDE,
    '--permission-mode',
    'dontAsk',
    ...DENIED_TOOL_FAMILIES.flatMap((family) => ['--deny', family]),
    '--disallowed-tools',
    DISALLOWED_TOOLS.join(','),
    '--disable-web-search',
    '--no-subagents',
    '--no-plan',
    '--no-memory',
    '--max-turns',
    '1',
    '--sandbox',
    'strict',
    '--no-auto-update',
    ...(name ? ['--model', name] : []),
  ]
}

// ── Failures ──

const UNKNOWN_OPTION = /unexpected argument|unknown option|unrecognized option|unknown argument|invalid value/i
const SIGNED_OUT_TEXT =
  /grok login|not (?:logged|signed) in|authentication failed|unauthori[sz]ed|\b401\b|XAI_API_KEY|no (?:credentials|auth)/i
const RATE_LIMIT_TEXT = /rate.?limit|quota|usage limit|\b429\b|too many requests/i

/** The error for a message the CLI reported (an `error` event or its stderr) */
export function grokFailure(message: string, code: number | null = null): Error {
  const detail = message.trim()
  if (UNKNOWN_OPTION.test(detail)) {
    return needsUpdateError(PROVIDER, 'it does not know an option it is started with')
  }
  if (SIGNED_OUT_TEXT.test(detail)) return signedOutError(PROVIDER)
  if (RATE_LIMIT_TEXT.test(detail)) {
    return new CliRunError('rate-limit', `Grok usage limit reached: ${detail}`, PROVIDER)
  }
  if (detail) return new Error(`Grok Build failed: ${detail}`)
  return new Error(`Grok Build exited (${code ?? 'unknown'}) before answering`)
}

function grokUsage(usage: unknown): AiTokenUsage | null {
  if (!isPlainObject(usage)) return null
  const uncached = usageCount(usage.input_tokens)
  const cacheRead = usageCount(usage.cache_read_input_tokens)
  const cacheWrite = usageCount(usage.cache_creation_input_tokens)
  const output = usageCount(usage.output_tokens)
  const result: AiTokenUsage = {}
  if ([uncached, cacheRead, cacheWrite].some((n) => n !== undefined)) {
    result.inputTokens = (uncached ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
  }
  if (cacheRead !== undefined) result.cacheReadTokens = cacheRead
  if (cacheWrite !== undefined) result.cacheWriteTokens = cacheWrite
  if (output !== undefined) result.outputTokens = output
  return result.inputTokens !== undefined || output !== undefined ? result : null
}

// ── One run ──

export interface GrokBuildDeps {
  resolveProgram?:
    | ((configuredPath: string | undefined) => Promise<CliSubscriptionProgram>)
    | undefined
  spawn?: CliSpawn | undefined
  baseEnv?: NodeJS.ProcessEnv | undefined
  killTree?: ((child: { readonly pid?: number | undefined }) => void) | undefined
  track?: boolean | undefined
}

interface RunResult {
  text: string
  stopReason: string
}

async function resolveGrok(
  cliPath: string | undefined,
  deps: GrokBuildDeps,
): Promise<CliSubscriptionProgram> {
  return (
    deps.resolveProgram ?? ((configuredPath) => resolveCliProgram(PROVIDER, { configuredPath }))
  )(cliPath)
}

/** Run one headless prompt and read its streaming-json events */
async function runGrok(
  config: AiProviderConfig,
  prompt: string,
  cb: Pick<StreamCallbacks, 'signal' | 'onActivity' | 'onReasoningDelta' | 'onUsage'>,
  deps: GrokBuildDeps,
): Promise<RunResult> {
  if (cb.signal.aborted) throw cancelledError(PROVIDER)
  const program = await resolveGrok(config.cliPath, deps)
  if (cb.signal.aborted) throw cancelledError(PROVIDER)
  const root = await createCliTempDir(TEMP_PREFIX)
  const cwd = join(root, 'work')
  const promptFile = join(cwd, PROMPT_FILE)
  const removeRoot = (): void => {
    void removeCliTempDir(root)
  }
  let child: ChildProcess
  try {
    const args = grokBuildLaunchArgs(config.model, promptFile, cwd)
    await mkdir(cwd, { recursive: true })
    await writeFile(promptFile, prompt, { encoding: 'utf8', mode: 0o600 })
    if (cb.signal.aborted) throw cancelledError(PROVIDER)
    try {
      child = spawnCliProgram(program, args, {
        cwd,
        baseEnv: deps.baseEnv,
        env: { ...GROK_RUN_ENV },
        spawn: deps.spawn,
        track: deps.track,
      })
    } catch (error) {
      throw startFailure(PROVIDER, error)
    }
  } catch (error) {
    removeRoot()
    throw error
  }
  const killTree = deps.killTree ?? ((target) => killProcessTree(target, { force: true }))
  return new Promise<RunResult>((resolve, reject) => {
    let settled = false
    let exited = false
    let stderr = ''
    let text = ''
    let stopReason = ''
    let ended = false
    let reportedError = ''
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      cb.signal.removeEventListener('abort', onAbort)
      if (error && !exited) killTree(child)
      if (error) reject(error)
      else resolve({ text, stopReason })
    }
    const onAbort = (): void => finish(cancelledError(PROVIDER))
    const onLine = (line: string): void => {
      if (settled) return
      cb.onActivity?.()
      let event: unknown
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (!isPlainObject(event)) return
      switch (event.type) {
        case 'text':
          if (typeof event.data === 'string') text += event.data
          return
        case 'thought':
          if (typeof event.data === 'string' && event.data) cb.onReasoningDelta?.(event.data)
          return
        case 'tool_call':
        case 'tool_call_update': {
          const name =
            (typeof event.toolName === 'string' && event.toolName) ||
            (typeof event.title === 'string' && event.title) ||
            ''
          finish(
            unsafeToolsError(
              PROVIDER,
              `Grok Build started a tool${name ? ` (${name.slice(0, 80)})` : ''}`,
            ),
          )
          return
        }
        case 'usage': {
          const usage = grokUsage(event.usage)
          if (usage) cb.onUsage?.(usage)
          return
        }
        case 'error':
          reportedError = typeof event.message === 'string' ? event.message : 'unknown error'
          finish(grokFailure(reportedError))
          return
        case 'end':
          ended = true
          if (typeof event.stopReason === 'string') stopReason = event.stopReason
          return
        default:
          // plan, available_commands, max_turns_reached, auto_compact_*: not needed
          return
      }
    }
    child.stdin?.on('error', () => undefined)
    // headless mode does not read stdin; close it so the CLI never waits on it
    child.stdin?.end()
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendDiagnostic(stderr, chunk)
    })
    if (child.stdout) {
      readLines(
        child.stdout,
        (line) => {
          try {
            onLine(line)
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)))
          }
        },
        () => finish(new Error('Grok Build wrote an endless line; it was stopped')),
      )
    }
    child.once('error', (error) => {
      if (child.pid === undefined) {
        exited = true
        removeRoot()
      }
      finish(startFailure(PROVIDER, error))
    })
    child.once('close', (code) => {
      exited = true
      removeRoot()
      if (ended && (code === 0 || code === null)) finish()
      else if (ended && text) finish()
      else finish(grokFailure(reportedError || stderr, code))
    })
    cb.signal.addEventListener('abort', onAbort, { once: true })
  })
}

// ── Entry points ──

/** One turn of the agent loop: the structured answer's text, then its tool calls */
export async function streamGrokBuild(
  config: AiProviderConfig,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  cb: StreamCallbacks,
  deps: GrokBuildDeps = {},
): Promise<void> {
  const prompt = buildPromptedStructuredTurn(system, messages, tools, maxTokens, {
    imagesAttached: false,
  })
  const { text, stopReason } = await runGrok(config, prompt, cb, deps)
  let turn
  try {
    turn = parseStructuredTurn(text, tools, 'grok', BUDGET_LABEL)
  } catch (error) {
    if (error instanceof StructuredTurnError) {
      throw new Error(
        `Grok Build returned an invalid structured response: ${error.message}${text.trim() ? '' : ' (empty stream)'}`,
        { cause: error },
      )
    }
    throw error
  }
  if (turn.text) cb.onDelta(turn.text)
  for (const call of turn.toolCalls) cb.onToolCall(call)
  if (stopReason) cb.onStopReason?.(stopReason)
}

/** One-shot text chat */
export async function chatGrokBuild(
  config: AiProviderConfig,
  system: string,
  user: string,
  signal: AbortSignal,
  deps: GrokBuildDeps = {},
): Promise<AiChatResponse> {
  const { text } = await runGrok(config, buildPlainPrompt(system, user), { signal }, deps)
  return text.trim()
    ? { ok: true, content: text }
    : { ok: false, error: 'Grok Build returned no content' }
}

/**
 * Model ids from `grok models` output. The output format is not documented,
 * so JSON (a list of ids or of `{ id }` objects, bare or under `models` /
 * `data`) is read when present, else one id per line: the first word of each
 * line that looks like a model id. A line marked `*`, `default` or `current`
 * names the default.
 */
export function parseGrokModels(output: string): CodexModelCatalog {
  const models: string[] = []
  let defaultModel = ''
  const add = (value: unknown, isDefault = false): void => {
    if (typeof value !== 'string') return
    const id = value.trim()
    if (!GROK_MODEL_NAME.test(id) || models.includes(id)) return
    models.push(id)
    if (isDefault && !defaultModel) defaultModel = id
  }
  const trimmed = output.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const list = Array.isArray(parsed)
        ? parsed
        : isPlainObject(parsed) && Array.isArray(parsed.models)
          ? parsed.models
          : isPlainObject(parsed) && Array.isArray(parsed.data)
            ? parsed.data
            : []
      for (const entry of list) {
        if (typeof entry === 'string') add(entry)
        else if (isPlainObject(entry)) {
          add(
            entry.id ?? entry.model ?? entry.name,
            entry.default === true || entry.isDefault === true || entry.current === true,
          )
        }
      }
      return { models, defaultModel }
    } catch {
      // not JSON after all: read it as text
    }
  }
  for (const rawLine of output.split(/\r?\n/)) {
    // eslint-disable-next-line no-control-regex -- strip terminal colour codes
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim()
    if (!line) continue
    const marked = /^[*>•]/.test(line) || /\((?:default|current)\)|\bdefault\b/i.test(line)
    const word = line.replace(/^[*>•\-\s]+/, '').split(/[\s,|]+/)[0] ?? ''
    // a heading ("Available models:") is not an id; ids carry a digit, dash or
    // dot and start with a letter; a banner or version line is skipped
    if (!/[-.\d]/.test(word) || word.endsWith(':') || !/^[A-Za-z]/.test(word)) continue
    if (/\bv?\d+\.\d+\.\d+\b/.test(line) || /^grok(?:-build)?$/i.test(word)) continue
    add(word, marked)
  }
  return { models, defaultModel }
}

/** The models `grok models` lists for the signed-in account */
export async function listGrokModels(
  cliPath: string | undefined,
  signal: AbortSignal,
  deps: GrokBuildDeps = {},
): Promise<CodexModelCatalog> {
  if (signal.aborted) throw cancelledError(PROVIDER)
  const program = await resolveGrok(cliPath, deps)
  const root = await createCliTempDir(TEMP_PREFIX)
  let child: ChildProcess
  try {
    child = spawnCliProgram(program, ['models'], {
      cwd: root,
      baseEnv: deps.baseEnv,
      env: { ...GROK_RUN_ENV },
      spawn: deps.spawn,
      track: deps.track,
    })
  } catch (error) {
    void removeCliTempDir(root)
    throw startFailure(PROVIDER, error)
  }
  const killTree = deps.killTree ?? ((target) => killProcessTree(target, { force: true }))
  return new Promise<CodexModelCatalog>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let exited = false
    const finish = (catalog?: CodexModelCatalog, error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (!exited) killTree(child)
      if (error) reject(error)
      else resolve(catalog ?? { models: [], defaultModel: '' })
    }
    const onAbort = (): void => finish(undefined, cancelledError(PROVIDER))
    const timer = setTimeout(
      () => finish(undefined, new Error('Grok Build did not list its models in time')),
      MODEL_LIST_TIMEOUT_MS,
    )
    timer.unref?.()
    child.stdin?.on('error', () => undefined)
    child.stdin?.end()
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_MODEL_LIST_OUTPUT) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendDiagnostic(stderr, chunk)
    })
    child.once('error', (error) => {
      if (child.pid === undefined) {
        exited = true
        void removeCliTempDir(root)
      }
      finish(undefined, startFailure(PROVIDER, error))
    })
    child.once('close', (code) => {
      exited = true
      void removeCliTempDir(root)
      if (code !== 0) {
        finish(undefined, grokFailure(stderr || stdout, code))
        return
      }
      finish(parseGrokModels(stdout))
    })
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
