/**
 * Bridge to Google Antigravity (Gemini models) through the official `agy acp`
 * Agent Client Protocol server, signed in with a Google account.
 *
 * As with upstream's Codex bridge, the app keeps its own agent loop and tools:
 * every turn starts one `agy acp` process in an empty folder of its own with
 * an isolated `--gemini-dir` (so the user's hooks, plugins, settings and MCP
 * servers under `~/.gemini` are not loaded, while the OS keyring sign-in is
 * kept), opens one ACP session with no MCP server, and sends one prompt that
 * asks for the structured turn as JSON (Antigravity has no response-schema
 * option). Every permission request is rejected, and a tool that runs anyway
 * ends the run.
 *
 * The ACP client, the launch flags, the isolated settings and the model
 * parsing are adapted from IeumOffice (Apache-2.0,
 * https://github.com/pblsketch/ieumoffice) `antigravity-acp.ts` and
 * `antigravity-panel.ts`. Its live-MCP panel mode was not ported: it needs a
 * different agent loop.
 */
import type { ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentImage, AgentMessage, AgentToolDef } from '@genoffice/agent-core'
import { isPlainObject, type StreamCallbacks } from '../protocols/shared'
import type { AiChatResponse, AiProviderConfig, CodexModelCatalog } from '../types'
import {
  CliRunError,
  appendDiagnostic,
  cancelledError,
  signedOutError,
  startFailure,
  unsafeToolsError,
} from './errors'
import { readLines } from './lines'
import { resolveCliProgram, type CliSubscriptionProgram } from './locate'
import { killProcessTree, spawnCliProgram, type CliSpawn } from './process'
import {
  PLAIN_INSTRUCTIONS,
  PROMPTED_STRUCTURED_INSTRUCTIONS,
  StructuredTurnError,
  buildPromptedStructuredTurn,
  parseStructuredTurn,
} from './structured-turn'
import { createCliTempDir, removeCliTempDir } from './temp-dirs'

const PROVIDER = 'antigravity' as const
const BUDGET_LABEL = 'antigravity-acp'
const TEMP_PREFIX = 'eliteoffice-antigravity-acp-'
const CLIENT_NAME = 'eliteoffice'
const CLIENT_VERSION = '1.0.0'
const REQUEST_TIMEOUT_MS = 30_000
/** A turn that goes silent is ended by the stream watchdog well before this */
const PROMPT_TIMEOUT_MS = 30 * 60_000
const EXIT_GRACE_MS = 600
const ACP_AUTH_REQUIRED_CODE = -32000
const ACP_METHOD_NOT_FOUND = -32601

/** A model id as ACP takes it; checked before it is sent */
export const ANTIGRAVITY_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

/**
 * Fixed launch arguments. Never user text, never
 * `--dangerously-skip-permissions`.
 */
export function antigravityAcpLaunchArgs(geminiDir: string): string[] {
  return [
    'acp',
    '--sandbox',
    '--disable-telemetry',
    '--include-default-customizations=false',
    '--gemini-dir',
    geminiDir,
  ]
}

/**
 * The isolated `settings.json` written inside the run's own `--gemini-dir`:
 * every tool needs review (which the bridge always refuses), no access outside
 * the empty workspace, terminal sandbox on, no AI credits spent.
 */
export function antigravitySessionSettings(): Record<string, unknown> {
  return {
    agentMode: '',
    toolPermission: 'request-review',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    useG1Credits: false,
    notifications: false,
    showTips: false,
    showFeedbackSurvey: false,
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isPlainObject(value) ? value : undefined
}

/** Whether an ACP JSON-RPC error says the CLI is signed out */
export function isAcpAuthRequiredError(error: unknown): boolean {
  const rec = asRecord(error)
  if (!rec) return false
  if (rec.code === ACP_AUTH_REQUIRED_CODE) return true
  return typeof rec.message === 'string' && /auth(?:entication)? required/i.test(rec.message)
}

/**
 * The login kind from `session/new`'s `_meta`: a consumer Google AI
 * subscription tier has an id `g1-…`. Absent means the CLI did not say.
 */
export function antigravityTier(meta: unknown): { id: string; subscription: boolean } | undefined {
  const tier = asRecord(asRecord(asRecord(meta)?.antigravity)?.tier)
  const id = typeof tier?.id === 'string' ? tier.id.trim() : ''
  if (!id) return undefined
  return { id: id.slice(0, 40), subscription: /^g1-[a-z0-9_-]{1,28}$/i.test(id) }
}

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** low before high, so a model's thinking levels read in order */
function effortRank(id: string): number {
  const suffix = /-([a-z]+)$/i.exec(id)?.[1]?.toLowerCase() ?? ''
  const rank = EFFORT_ORDER.indexOf(suffix)
  return rank === -1 ? EFFORT_ORDER.length : rank
}

/**
 * Model ids from `session/new`: the `model` config option's values when
 * listed (followed by the `models.availableModels` thinking-level variants),
 * else `models.availableModels`. The default is the current value.
 */
export function parseAntigravityModels(sessionNew: unknown): CodexModelCatalog {
  const result = asRecord(sessionNew)
  const models: string[] = []
  const labels: Record<string, string> = {}
  let defaultModel = ''
  if (!result) return { models, defaultModel }
  const add = (id: unknown, name?: unknown): string => {
    if (typeof id !== 'string') return ''
    const value = id.trim()
    if (!ANTIGRAVITY_MODEL_NAME.test(value)) return ''
    if (!models.includes(value)) models.push(value)
    // EliteOffice: the display name the CLI gives, for pickers
    const label = typeof name === 'string' ? name.trim().slice(0, 80) : ''
    if (label && label !== value && !labels[value]) labels[value] = label
    return value
  }
  const configOptions = Array.isArray(result.configOptions) ? result.configOptions : []
  const modelOption = asRecord(configOptions.find((entry) => asRecord(entry)?.id === 'model'))
  const options = Array.isArray(modelOption?.options) ? modelOption.options : []
  for (const option of options) add(asRecord(option)?.value, asRecord(option)?.name)
  const modelsObj = asRecord(result.models)
  const available = Array.isArray(modelsObj?.availableModels) ? modelsObj.availableModels : []
  if (models.length > 0) {
    const current = modelOption?.currentValue
    if (typeof current === 'string' && models.includes(current.trim())) {
      defaultModel = current.trim()
    }
    // EliteOffice: `availableModels` also names each model at every thinking
    // level (`gemini-4-hydrogen-low` … `-xhigh`); choosing one sets the level
    const variants = available
      .map((item) => asRecord(item))
      .filter((item) => typeof item?.modelId === 'string')
      .sort((a, b) => effortRank(String(a!.modelId)) - effortRank(String(b!.modelId)))
    for (const item of variants) add(item!.modelId, item!.name)
  } else {
    for (const item of available) add(asRecord(item)?.modelId, asRecord(item)?.name)
    const current = modelsObj?.currentModelId
    if (typeof current === 'string' && models.includes(current.trim())) {
      defaultModel = current.trim()
    }
  }
  return Object.keys(labels).length > 0
    ? { models, defaultModel, labels }
    : { models, defaultModel }
}

/** Picks the reject option of a permission request (never an allow one) */
export function rejectOption(
  optionsRaw: unknown,
): { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } {
  const options = Array.isArray(optionsRaw) ? optionsRaw : []
  for (const kind of ['reject_once', 'reject_always', 'reject']) {
    const id = asRecord(options.find((opt) => asRecord(opt)?.kind === kind))?.optionId
    if (typeof id === 'string' && id) return { outcome: 'selected', optionId: id }
  }
  return { outcome: 'cancelled' }
}

// ── Bounded JSON-RPC stdio client ──

export class AcpRpcRejection extends Error {
  constructor(
    readonly method: string,
    message: string,
    readonly rpcError?: Record<string, unknown> | undefined,
  ) {
    super(message)
    this.name = 'AcpRpcRejection'
  }
}

interface AcpHandlers {
  onNotification?: ((method: string, params: unknown) => void) | undefined
  onRequest?: ((id: unknown, method: string, params: unknown) => void) | undefined
}

interface AcpClient {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  respond(id: unknown, result: unknown): void
  respondError(id: unknown, code: number, message: string): void
  notify(method: string, params?: unknown): void
  /** stderr seen so far (bounded) */
  stderr(): string
}

function attachAcpClient(
  child: ChildProcess,
  handlers: AcpHandlers,
  onProtocolError: (error: Error) => void,
): AcpClient {
  const pending = new Map<
    number,
    {
      method: string
      resolve: (v: unknown) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let nextId = 1
  let closed = false
  let stderr = ''
  const failAll = (error: Error): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
  }
  const writeLine = (payload: Record<string, unknown>): void => {
    if (closed || !child.stdin?.writable) return
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`)
    } catch {
      // a broken pipe is reported by the close handler
    }
  }
  const handleLine = (line: string): void => {
    let parsed: Record<string, unknown>
    try {
      const value: unknown = JSON.parse(line)
      if (!isPlainObject(value)) return
      parsed = value
    } catch {
      return
    }
    if (parsed.id !== undefined && parsed.method === undefined) {
      const id = typeof parsed.id === 'number' ? parsed.id : Number(parsed.id)
      const entry = pending.get(id)
      if (!entry) return
      clearTimeout(entry.timer)
      pending.delete(id)
      if (parsed.error !== undefined) {
        const err = asRecord(parsed.error)
        const msg =
          typeof err?.message === 'string' && err.message
            ? err.message
            : `ACP ${entry.method} failed`
        entry.reject(new AcpRpcRejection(entry.method, msg, err))
      } else {
        entry.resolve(parsed.result)
      }
      return
    }
    if (typeof parsed.method !== 'string') return
    if (parsed.id !== undefined) handlers.onRequest?.(parsed.id, parsed.method, parsed.params)
    else handlers.onNotification?.(parsed.method, parsed.params)
  }
  if (child.stdout) {
    readLines(
      child.stdout,
      (line) => {
        try {
          handleLine(line)
        } catch (error) {
          onProtocolError(error instanceof Error ? error : new Error(String(error)))
        }
      },
      () => {
        const error = new AcpRpcRejection('stdout', 'Antigravity wrote an endless line')
        failAll(error)
        onProtocolError(error)
      },
    )
  }
  child.stdin?.on('error', () => undefined)
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = appendDiagnostic(stderr, chunk)
  })
  child.once('error', (error) => {
    closed = true
    failAll(error)
  })
  child.once('close', (code) => {
    closed = true
    const detail = stderr.trim()
    failAll(
      new AcpRpcRejection(
        'process',
        `Antigravity exited${code !== null ? ` with code ${code}` : ''}${detail ? `: ${detail}` : ''}`,
      ),
    )
  })
  return {
    request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
      if (closed) return Promise.reject(new AcpRpcRejection(method, 'Antigravity is not running'))
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new AcpRpcRejection(method, `Antigravity timed out on ${method}`))
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { method, resolve, reject, timer })
        writeLine({ id, method, params })
      })
    },
    respond(id, result) {
      writeLine({ id, result })
    },
    respondError(id, code, message) {
      writeLine({ id, error: { code, message } })
    },
    notify(method, params) {
      writeLine(params === undefined ? { method } : { method, params })
    },
    stderr: () => stderr,
  }
}

// ── One session ──

export interface AntigravityDeps {
  resolveProgram?:
    ((configuredPath: string | undefined) => Promise<CliSubscriptionProgram>) | undefined
  spawn?: CliSpawn | undefined
  baseEnv?: NodeJS.ProcessEnv | undefined
  killTree?: ((child: { readonly pid?: number | undefined }) => void) | undefined
  track?: boolean | undefined
}

interface AcpSession {
  client: AcpClient
  sessionId: string
  sessionNew: unknown
  /** set while a prompt runs: what the notifications feed */
  turn?:
    | {
        onText: (text: string) => void
        onThought: (text: string) => void
        onActivity: () => void
        onUnsafe: (reason: string) => void
      }
    | undefined
  close(): Promise<void>
  kill(): void
}

function mapAcpError(error: unknown): Error {
  if (error instanceof AcpRpcRejection && isAcpAuthRequiredError(error.rpcError)) {
    return signedOutError(PROVIDER)
  }
  if (error instanceof AcpRpcRejection && /auth|sign.?in|log.?in/i.test(error.message)) {
    return signedOutError(PROVIDER)
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/rate.?limit|quota|429|resource_exhausted/i.test(message)) {
    return new CliRunError('rate-limit', `Antigravity usage limit reached: ${message}`, PROVIDER)
  }
  return error instanceof Error ? error : new Error(message)
}

/**
 * Start `agy acp`, initialize, and open a session with no MCP server. Throws
 * a signed-out error when the CLI needs a login, and refuses a login that is
 * not a consumer Google AI subscription (which could bill a Cloud project).
 */
async function openSession(
  cliPath: string | undefined,
  systemAppend: string,
  signal: AbortSignal,
  deps: AntigravityDeps,
): Promise<AcpSession> {
  const program = await (
    deps.resolveProgram ?? ((configuredPath) => resolveCliProgram(PROVIDER, { configuredPath }))
  )(cliPath)
  if (signal.aborted) throw cancelledError(PROVIDER)
  const root = await createCliTempDir(TEMP_PREFIX)
  const workDir = join(root, 'work')
  const geminiDir = join(root, 'gemini')
  const cliDir = join(geminiDir, 'antigravity-cli')
  const killTree = deps.killTree ?? ((target) => killProcessTree(target, { force: true }))
  let child: ChildProcess | undefined
  let exited = false
  const removeRoot = (): void => {
    void removeCliTempDir(root)
  }
  try {
    await Promise.all([mkdir(workDir, { recursive: true }), mkdir(cliDir, { recursive: true })])
    await writeFile(join(cliDir, 'settings.json'), JSON.stringify(antigravitySessionSettings()), {
      encoding: 'utf8',
      mode: 0o600,
    })
    if (signal.aborted) throw cancelledError(PROVIDER)
    try {
      child = spawnCliProgram(program, antigravityAcpLaunchArgs(geminiDir), {
        cwd: workDir,
        baseEnv: deps.baseEnv,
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
  const proc = child
  let startError: Error | undefined
  proc.once('error', (error) => {
    startError = startFailure(PROVIDER, error)
    if (proc.pid === undefined) {
      exited = true
      removeRoot()
    }
  })
  proc.once('close', () => {
    exited = true
    removeRoot()
  })
  let session: AcpSession | undefined
  const client = attachAcpClient(
    proc,
    {
      onRequest(id, method, params) {
        if (method !== 'session/request_permission') {
          // no file system or terminal capability was offered, so nothing else is expected
          client.respondError(id, ACP_METHOD_NOT_FOUND, `Unsupported client method: ${method}`)
          return
        }
        // the app runs every tool itself: the CLI's own tools are always refused
        client.respond(id, { outcome: rejectOption(asRecord(params)?.options) })
      },
      onNotification(method, params) {
        if (method !== 'session/update') return
        const turn = session?.turn
        if (!turn) return
        const update = asRecord(asRecord(params)?.update)
        if (!update) return
        turn.onActivity()
        const kind = update.sessionUpdate
        if (kind === 'agent_message_chunk') {
          const text = asRecord(update.content)?.text
          if (typeof text === 'string' && text) turn.onText(text)
        } else if (kind === 'agent_thought_chunk') {
          const text = asRecord(update.content)?.text
          if (typeof text === 'string' && text) turn.onThought(text)
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          // a tool that runs although every permission was refused ends the run
          const status = update.status
          if (status === 'in_progress' || status === 'completed') {
            const name =
              (typeof update.title === 'string' && update.title) ||
              (typeof update.kind === 'string' && update.kind) ||
              'a tool'
            turn.onUnsafe(`Antigravity ran ${String(name).slice(0, 80)}`)
          }
        }
      },
    },
    (error) => {
      session?.turn?.onUnsafe(error.message)
      killTree(proc)
    },
  )
  const kill = (): void => {
    if (!exited) killTree(proc)
  }
  const close = async (): Promise<void> => {
    if (exited) return
    try {
      proc.stdin?.end()
    } catch {
      /* already ended */
    }
    await new Promise<void>((resolve) => {
      if (exited) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        kill()
        resolve()
      }, EXIT_GRACE_MS)
      timer.unref?.()
      proc.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
  const onAbort = (): void => kill()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await client.request('initialize', {
      protocolVersion: 1,
      // no file system, no terminal: the CLI gets nothing of the app's machine through ACP
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
    })
    const sessionNew = await client.request('session/new', {
      cwd: workDir,
      mcpServers: [],
      _meta: { antigravity: { systemPrompt: { append: systemAppend } } },
    })
    const sessionId = asRecord(sessionNew)?.sessionId
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('Antigravity did not return a session id')
    }
    // EliteOffice: any Google login Antigravity accepts is used, a work
    // (Workspace) account included; the account owner's plan decides billing.
    const opened: AcpSession = { client, sessionId, sessionNew, close, kill }
    session = opened
    return opened
  } catch (error) {
    kill()
    if (signal.aborted) throw cancelledError(PROVIDER)
    if (startError) throw startError
    throw mapAcpError(error)
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

async function selectModel(session: AcpSession, model: string): Promise<void> {
  const name = model.trim()
  if (!name) return
  if (!ANTIGRAVITY_MODEL_NAME.test(name)) {
    throw new Error(`Invalid Antigravity model name: ${name.slice(0, 80)}`)
  }
  const { client, sessionId } = session
  try {
    await client.request('session/set_config_option', { sessionId, configId: 'model', value: name })
  } catch {
    await client.request('session/set_model', { sessionId, modelId: name })
  }
}

type PromptBlock =
  { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

function promptBlocks(text: string, images: AgentImage[]): PromptBlock[] {
  return [
    { type: 'text', text },
    ...images.map((image) => ({
      type: 'image' as const,
      data: image.base64,
      mimeType: image.mime,
    })),
  ]
}

/** Run one prompt; resolves with the model's whole text and the stop reason */
async function runPrompt(
  config: AiProviderConfig,
  systemAppend: string,
  blocks: PromptBlock[],
  cb: Pick<StreamCallbacks, 'signal' | 'onActivity' | 'onReasoningDelta'> & {
    onText?: ((text: string) => void) | undefined
  },
  deps: AntigravityDeps,
): Promise<{ text: string; stopReason: string }> {
  if (cb.signal.aborted) throw cancelledError(PROVIDER)
  const session = await openSession(config.cliPath, systemAppend, cb.signal, deps)
  let text = ''
  let unsafe: Error | undefined
  const onAbort = (): void => {
    session.client.notify('session/cancel', { sessionId: session.sessionId })
    session.kill()
  }
  cb.signal.addEventListener('abort', onAbort, { once: true })
  try {
    await selectModel(session, config.model)
    session.turn = {
      onText: (piece) => {
        if (unsafe) return
        text += piece
        cb.onText?.(piece)
      },
      onThought: (piece) => {
        if (!unsafe) cb.onReasoningDelta?.(piece)
      },
      onActivity: () => cb.onActivity?.(),
      onUnsafe: (reason) => {
        if (unsafe) return
        unsafe = unsafeToolsError(PROVIDER, reason)
        session.kill()
      },
    }
    const result = await session.client.request(
      'session/prompt',
      { sessionId: session.sessionId, prompt: blocks },
      PROMPT_TIMEOUT_MS,
    )
    if (unsafe) throw unsafe
    const stopReason = asRecord(result)?.stopReason
    return { text, stopReason: typeof stopReason === 'string' ? stopReason : '' }
  } catch (error) {
    if (unsafe) throw unsafe
    if (cb.signal.aborted) throw cancelledError(PROVIDER)
    throw mapAcpError(error)
  } finally {
    cb.signal.removeEventListener('abort', onAbort)
    session.turn = undefined
    await session.close()
  }
}

// ── Entry points ──

/** One turn of the agent loop: the structured answer's text, then its tool calls */
export async function streamAntigravity(
  config: AiProviderConfig,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  cb: StreamCallbacks,
  deps: AntigravityDeps = {},
): Promise<void> {
  const images = messages.flatMap((message) =>
    message.role === 'user' ? (message.images ?? []) : [],
  )
  const prompt = buildPromptedStructuredTurn(system, messages, tools, maxTokens, {
    imagesAttached: true,
  })
  const { text, stopReason } = await runPrompt(
    config,
    PROMPTED_STRUCTURED_INSTRUCTIONS,
    promptBlocks(prompt, images),
    cb,
    deps,
  )
  let turn
  try {
    turn = parseStructuredTurn(text, tools, 'agy', BUDGET_LABEL)
  } catch (error) {
    if (error instanceof StructuredTurnError) {
      throw new Error(
        `Antigravity returned an invalid structured response: ${error.message} (empty stream)`,
        { cause: error },
      )
    }
    throw error
  }
  if (turn.text) cb.onDelta(turn.text)
  for (const call of turn.toolCalls) cb.onToolCall(call)
  if (stopReason) cb.onStopReason?.(stopReason === 'max_tokens' ? 'max_tokens' : stopReason)
}

/** One-shot text chat */
export async function chatAntigravity(
  config: AiProviderConfig,
  system: string,
  user: string,
  signal: AbortSignal,
  deps: AntigravityDeps = {},
): Promise<AiChatResponse> {
  const { text } = await runPrompt(
    config,
    [PLAIN_INSTRUCTIONS, system].filter((part) => part.trim()).join('\n\n'),
    promptBlocks(user, []),
    { signal },
    deps,
  )
  return text.trim()
    ? { ok: true, content: text }
    : { ok: false, error: 'Antigravity returned no content' }
}

/**
 * The models the signed-in account can use, read from a session that is
 * opened and closed without a prompt (no quota is spent).
 */
export async function listAntigravityModels(
  cliPath: string | undefined,
  signal: AbortSignal,
  deps: AntigravityDeps = {},
): Promise<CodexModelCatalog> {
  const session = await openSession(cliPath, PLAIN_INSTRUCTIONS, signal, deps)
  try {
    await session.client
      .request('session/close', { sessionId: session.sessionId }, 1_000)
      .catch(() => undefined)
    return parseAntigravityModels(session.sessionNew)
  } finally {
    await session.close()
  }
}
