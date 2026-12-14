/**
 * Bridge to the Claude Code CLI (`claude`), signed in with a Claude Pro/Max
 * plan. The locally installed, already signed-in CLI answers one model turn;
 * the app keeps its own agent loop and runs its own tools, as with upstream's
 * Codex bridge.
 *
 * One CLI process serves one turn and then ends. Everything the model reads
 * (system prompt, conversation, images) goes over stdin as stream-json; the
 * command line carries fixed flags, the validated model name and, for a
 * structured turn, the output schema, which holds nothing but tool names.
 *
 * A structured turn passes the schema to the CLI's own `--json-schema`: the
 * model answers through the CLI's `StructuredOutput` tool, which the CLI
 * validates and acknowledges itself. That tool is the only one a structured
 * turn may run with: the CLI must report exactly it, and any other tool, tool
 * block or permission request ends the run. A plain turn and the model list
 * run with no tool at all. Never `--bare`: that mode ignores the subscription
 * login.
 *
 * Ported from IeumOffice (Apache-2.0, https://github.com/pblsketch/ieumoffice)
 * `packages/ai-provider/src/claude-code-cli.ts`. Left out: effort levels,
 * subscription-usage reporting, image truncation callbacks and the status
 * service hooks.
 */
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AgentMessage, AgentToolCall, AgentToolDef } from '@genoffice/agent-core'
import { isAiNetworkError } from '../network-error'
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
import { readLines, MAX_CLI_LINE_BYTES } from './lines'
import { resolveCliProgram, type CliSubscriptionProgram } from './locate'
import { killProcessTree, spawnCliProgram, type CliSpawn } from './process'
import {
  AFTER_TOOL_RESULTS,
  PLAIN_INSTRUCTIONS,
  StructuredTurnError,
  parseStructuredTurn,
  structuredTurnSchema,
} from './structured-turn'
import { createCliTempDir, removeCliTempDir } from './temp-dirs'

const PROVIDER = 'claude-code' as const
const BUDGET_LABEL = 'claude-code-cli'
const TEMP_PREFIX = 'eliteoffice-claude-code-'
const INITIALIZE_REQUEST_ID = 'initialize'
/** How long a CLI may take to leave after its stdin was closed, before its process tree is ended */
const EXIT_GRACE_MS = 5_000

/** Background work a per-turn run has no use for; neither touches the login or billing */
const CLAUDE_CODE_RUN_ENV: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
}

/** Most images one request may carry; older ones beyond it are left out */
export const MAX_CLAUDE_CODE_IMAGES = 100

/** Marks the agent loop treats as "replay this turn" (see agent-core loop.ts) */
const EMPTY_STREAM_MARK = '(empty stream)'
const TOOL_ARGS_DROP_MARK = 'while sending tool arguments'

/** The CLI's own tool that `--json-schema` adds */
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

const STRUCTURED_INSTRUCTIONS =
  'You are the language-model backend embedded in an office application. You cannot read or change files, run commands or browse the web yourself, and you must not try. ' +
  `The caller supplies the conversation so far and the list of application tools. Give your whole answer by calling ${STRUCTURED_OUTPUT_TOOL} exactly once; write nothing outside that call. ` +
  'Write the "text" property first and put the user-visible prose there. ' +
  'Put the application tool calls you request in "toolCalls"; each "inputJson" must be a JSON-encoded object matching that tool\'s inputSchema; use only the listed tool names; return an empty "toolCalls" array when no tool is needed. ' +
  'Never write a tool call into "text": a call written as text is never run. ' +
  `The application tools are not tools of yours: do not call them directly, request them in "toolCalls" of the ${STRUCTURED_OUTPUT_TOOL} call. ` +
  'The application runs the requested tools itself and reports their results in the next turn.'

// ── What the CLI is started with ──

/** A model alias or id as the CLI takes it; never something that could read as an option */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,127}$/

/**
 * The whole command line. Built-in tools off (`--tools ""`), user/project/local
 * settings and with them hooks and plugins ignored (`--setting-sources ""`,
 * `--restricted`), no MCP server from any configuration
 * (`--strict-mcp-config`), no slash commands, nothing written to the session
 * store. The flags are not trusted: the run checks the tool list the CLI
 * reports.
 */
export function claudeCodeCliLaunchArgs(
  model: string,
  outputSchema?: Record<string, unknown>,
): string[] {
  const name = model.trim()
  if (name && !MODEL_NAME.test(name)) {
    throw new Error(`Invalid Claude Code model name: ${name.slice(0, 80)}`)
  }
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--restricted',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(name ? ['--model', name] : []),
    ...(outputSchema ? ['--json-schema', JSON.stringify(outputSchema)] : []),
  ]
}

// ── What goes over stdin ──

export type ClaudeCodeContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export interface ClaudeCodeInput {
  /** first line: sets the system prompt, in place of the CLI's own */
  initialize: {
    type: 'control_request'
    request_id: string
    request: { subtype: 'initialize'; systemPrompt: string[] }
  }
  /** second line, sent once the first was accepted: the turn's input */
  user: { type: 'user'; message: { role: 'user'; content: ClaudeCodeContentBlock[] } }
}

export const claudeCodeOutputSchema = structuredTurnSchema

function initializeRequest(system: string, instructions: string): ClaudeCodeInput['initialize'] {
  return {
    type: 'control_request',
    request_id: INITIALIZE_REQUEST_ID,
    request: {
      subtype: 'initialize',
      systemPrompt: [system, instructions].filter((part) => part.trim()),
    },
  }
}

/**
 * The two stdin lines of a structured turn: the tool list and schema first,
 * then one JSON object per conversation event with a user event's images
 * right after it. A later turn repeats the earlier blocks unchanged, so the
 * provider's prompt cache can serve the common prefix.
 */
export function buildClaudeCodeInput(
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
): ClaudeCodeInput {
  const imageCount = messages.reduce(
    (count, message) => count + (message.role === 'user' ? (message.images?.length ?? 0) : 0),
    0,
  )
  // the oldest images go first: the newest are the ones the user is asking about
  let toOmit = Math.max(0, imageCount - MAX_CLAUDE_CODE_IMAGES)
  const content: ClaudeCodeContentBlock[] = [
    {
      type: 'text',
      text: [
        '<app_tools>',
        JSON.stringify(
          tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        ),
        '</app_tools>',
        '<response_schema>',
        JSON.stringify(claudeCodeOutputSchema(tools)),
        '</response_schema>',
        'The content blocks after this one are the conversation so far, in order: one JSON object per event, and the images attached to a user event right after it.',
        `Answer the conversation with one ${STRUCTURED_OUTPUT_TOOL} call whose input matches response_schema, "text" first, and nothing outside it.`,
        `Keep this one-turn response within roughly ${maxTokens} output tokens.`,
      ].join('\n'),
    },
  ]
  let imageIndex = 0
  for (const message of messages) {
    if (message.role === 'user') {
      const images = message.images ?? []
      const omitted = Math.min(toOmit, images.length)
      toOmit -= omitted
      const kept = images.slice(omitted)
      content.push({
        type: 'text',
        text: JSON.stringify({
          role: 'user',
          text: message.text,
          ...(kept.length > 0 ? { attachedImages: kept.map(() => `image-${++imageIndex}`) } : {}),
          ...(omitted > 0 ? { omittedImages: omitted } : {}),
        }),
      })
      for (const image of kept) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: image.mime, data: image.base64 },
        })
      }
    } else if (message.role === 'assistant') {
      content.push({
        type: 'text',
        text: JSON.stringify({
          role: 'assistant',
          text: message.text,
          ...(message.toolCalls?.length
            ? { toolCalls: message.toolCalls.map(({ id, name, input }) => ({ id, name, input })) }
            : {}),
        }),
      })
    } else {
      content.push({
        type: 'text',
        text: JSON.stringify({ role: 'tool', results: message.results, note: AFTER_TOOL_RESULTS }),
      })
    }
  }
  return {
    initialize: initializeRequest(system, STRUCTURED_INSTRUCTIONS),
    user: { type: 'user', message: { role: 'user', content } },
  }
}

/** Parse the model's structured answer (see `parseStructuredTurn`) */
export function parseClaudeCodeTurn(
  raw: string,
  tools: AgentToolDef[],
): { text: string; toolCalls: AgentToolCall[] } {
  return parseStructuredTurn(raw, tools, 'claude', BUDGET_LABEL)
}

const TEXT_OPENING = /^\s*(?:```[A-Za-z]*\s*)?\{\s*"text"\s*:\s*"/
const TEXT_OPENING_SEARCH_LIMIT = 256

const SIMPLE_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * Decodes the `text` string of a structured turn while its JSON is still
 * arriving, so prose reaches the user as it is written. Only an answer that
 * opens with the `text` property is followed.
 */
export class TurnTextScanner {
  private pending = ''
  private state: 'opening' | 'text' | 'complete' | 'off' = 'opening'

  get started(): boolean {
    return this.state === 'text' || this.state === 'complete'
  }

  get complete(): boolean {
    return this.state === 'complete'
  }

  /** Feed more of the answer; returns the piece of `text` it completes */
  push(chunk: string): string {
    if (this.state === 'complete' || this.state === 'off') return ''
    let raw = this.pending + chunk
    if (this.state === 'opening') {
      const opening = TEXT_OPENING.exec(raw)
      if (!opening) {
        if (raw.length > TEXT_OPENING_SEARCH_LIMIT) this.state = 'off'
        this.pending = this.state === 'off' ? '' : raw
        return ''
      }
      raw = raw.slice(opening[0].length)
      this.state = 'text'
    }
    let out = ''
    let index = 0
    while (index < raw.length) {
      const char = raw[index]!
      if (char === '"') {
        this.state = 'complete'
        this.pending = ''
        return out
      }
      if (char !== '\\') {
        if (isHighSurrogate(char.charCodeAt(0)) && index + 1 >= raw.length) break
        out += char
        index++
        continue
      }
      if (index + 1 >= raw.length) break
      const escape = raw[index + 1]!
      if (escape !== 'u') {
        out += SIMPLE_ESCAPES[escape] ?? escape
        index += 2
        continue
      }
      if (index + 6 > raw.length) break
      const code = Number.parseInt(raw.slice(index + 2, index + 6), 16)
      if (Number.isNaN(code)) {
        out += 'u'
        index += 2
        continue
      }
      if (isHighSurrogate(code)) {
        const rest = raw.slice(index + 6, index + 12)
        if (rest.length < 6 && '\\u'.startsWith(rest.slice(0, 2))) break
        const low = rest.startsWith('\\u') ? Number.parseInt(rest.slice(2), 16) : Number.NaN
        if (low >= 0xdc00 && low <= 0xdfff) {
          out += String.fromCharCode(code, low)
          index += 12
          continue
        }
      }
      out += String.fromCharCode(code)
      index += 6
    }
    this.pending = raw.slice(index)
    return out
  }
}

// ── Failures ──

const UNKNOWN_OPTION = /unknown option|unknown argument|unrecognized option/i
const SIGNED_OUT_TEXT = /not logged in|please run \/login|invalid api key|authentication|\/login/i

/**
 * The error for a failure the CLI reported itself. `code` is the `error`
 * field of its synthetic assistant message, `status` the `api_error_status`
 * of its result, `text` what it would have printed.
 */
export function reportedFailure(code: string | undefined, status: unknown, text: string): Error {
  const message = text.trim() || 'Claude Code reported an error'
  if (code === 'authentication_failed' || status === 401) return signedOutError(PROVIDER)
  if (code === 'rate_limit' || status === 429) {
    return new CliRunError(
      'rate-limit',
      `Claude Code usage limit reached for your plan: ${message}`,
      PROVIDER,
    )
  }
  if (isAiNetworkError(message)) return new Error(message)
  if ((!code || code === 'unknown') && SIGNED_OUT_TEXT.test(message)) {
    return signedOutError(PROVIDER)
  }
  return new Error(message)
}

/** The error for a CLI that ended without a result */
export function exitFailure(code: number | null, stderr: string): Error {
  const detail = stderr.trim()
  if (UNKNOWN_OPTION.test(detail)) {
    return needsUpdateError(PROVIDER, 'it does not know an option it is started with')
  }
  // the text itself is not passed on: it can name the account
  if (SIGNED_OUT_TEXT.test(detail)) return signedOutError(PROVIDER)
  return new Error(
    `Claude Code exited (${code ?? 'unknown'}) before answering${detail ? `: ${detail}` : ''}`,
  )
}

// ── One turn ──

/** Stand-ins for tests; none of them relaxes what a run requires of the CLI */
export interface ClaudeCodeCliDeps {
  resolveProgram?:
    ((configuredPath: string | undefined) => Promise<CliSubscriptionProgram>) | undefined
  spawn?: CliSpawn | undefined
  baseEnv?: NodeJS.ProcessEnv | undefined
  killTree?: ((child: { readonly pid?: number | undefined }) => void) | undefined
  exitGraceMs?: number | undefined
  /** false: do not register the child for shutdown (tests) */
  track?: boolean | undefined
}

interface TurnRequest {
  mode: 'structured' | 'plain'
  input: ClaudeCodeInput
  tools: AgentToolDef[]
}

function isStructuredOutputUse(block: unknown): block is Record<string, unknown> {
  return isPlainObject(block) && block.type === 'tool_use' && block.name === STRUCTURED_OUTPUT_TOOL
}

/**
 * The input of a direct app-tool call, in the shape the parser takes. The CLI
 * does not know the tool, so the model guesses the input's shape: it may wrap
 * the real input as an `"inputJson"` string, or write an array, object or
 * yes/no field as a JSON string. These are undone against the tool's schema.
 */
export function directCallInput(
  tool: AgentToolDef | undefined,
  input: unknown,
): { inputJson: string } | { input: Record<string, unknown> } {
  if (!isPlainObject(input)) return { input: {} }
  const keys = Object.keys(input)
  if (keys.length === 1 && keys[0] === 'inputJson' && typeof input.inputJson === 'string') {
    return { inputJson: input.inputJson }
  }
  const properties = tool?.inputSchema?.properties
  if (!isPlainObject(properties)) return { input }
  let out = input
  for (const [field, schema] of Object.entries(properties)) {
    const value = input[field]
    if (typeof value !== 'string' || !isPlainObject(schema)) continue
    const declared = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(
      (type): type is string => typeof type === 'string',
    )
    if (declared.includes('string')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      continue
    }
    const fits =
      (declared.includes('array') && Array.isArray(parsed)) ||
      (declared.includes('object') && isPlainObject(parsed)) ||
      (declared.includes('boolean') && typeof parsed === 'boolean')
    if (!fits) continue
    if (out === input) out = { ...input }
    out[field] = parsed
  }
  return { input: out }
}

function tokenUsage(usage: unknown): AiTokenUsage | null {
  if (!isPlainObject(usage)) return null
  const input = [
    usage.input_tokens,
    usage.cache_creation_input_tokens,
    usage.cache_read_input_tokens,
  ].map(usageCount)
  const output = usageCount(usage.output_tokens)
  const result: AiTokenUsage = {}
  if (input.some((count) => count !== undefined)) {
    result.inputTokens = input.reduce<number>((sum, count) => sum + (count ?? 0), 0)
  }
  if (output !== undefined) result.outputTokens = output
  const cacheRead = usageCount(usage.cache_read_input_tokens)
  if (cacheRead !== undefined) result.cacheReadTokens = cacheRead
  const cacheWrite = usageCount(usage.cache_creation_input_tokens)
  if (cacheWrite !== undefined) result.cacheWriteTokens = cacheWrite
  return result.inputTokens !== undefined || result.outputTokens !== undefined ? result : null
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) =>
      isPlainObject(block) && block.type === 'text' && typeof block.text === 'string'
        ? block.text
        : '',
    )
    .join('')
}

/** `tool_use`, `server_tool_use`, `mcp_tool_use`, and their results */
function isToolBlock(block: unknown): boolean {
  return (
    isPlainObject(block) &&
    typeof block.type === 'string' &&
    /tool_use$|tool_result$/.test(block.type)
  )
}

async function startClaude(
  config: { cliPath?: string | undefined },
  args: string[],
  signal: AbortSignal,
  deps: ClaudeCodeCliDeps,
): Promise<{ child: ChildProcess; removeCwd: () => void }> {
  const program = await (
    deps.resolveProgram ?? ((configuredPath) => resolveCliProgram(PROVIDER, { configuredPath }))
  )(config.cliPath)
  if (signal.aborted) throw cancelledError(PROVIDER)
  // an empty directory of the run's own: no project file of some other directory applies
  const cwd = await createCliTempDir(TEMP_PREFIX)
  const removeCwd = (): void => {
    void removeCliTempDir(cwd)
  }
  try {
    if (signal.aborted) throw cancelledError(PROVIDER)
    const child = spawnCliProgram(program, args, {
      cwd,
      baseEnv: deps.baseEnv,
      env: { ...CLAUDE_CODE_RUN_ENV },
      spawn: deps.spawn,
      track: deps.track,
    })
    return { child, removeCwd }
  } catch (error) {
    removeCwd()
    throw error instanceof Error && error.name === 'AbortError'
      ? error
      : startFailure(PROVIDER, error)
  }
}

async function runClaudeCodeTurn(
  config: AiProviderConfig,
  request: TurnRequest,
  cb: StreamCallbacks,
  deps: ClaudeCodeCliDeps,
): Promise<void> {
  if (cb.signal.aborted) throw cancelledError(PROVIDER)
  const { mode, tools } = request
  const args = claudeCodeCliLaunchArgs(
    config.model,
    mode === 'structured' ? claudeCodeOutputSchema(tools) : undefined,
  )
  const { child, removeCwd } = await startClaude(config, args, cb.signal, deps)

  const killTree = deps.killTree ?? ((target) => killProcessTree(target, { force: true }))
  const allowed = mode === 'structured' ? [STRUCTURED_OUTPUT_TOOL] : []
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let exited = false
    let stderr = ''
    let initialized = false
    /** the CLI reported its tool list, and the list is exactly what the turn may run with */
    let verified = false
    /** the answer as streamed: the text of a plain turn, the StructuredOutput input of a structured one */
    let raw = ''
    /** the answer as carried by whole assistant messages */
    let whole = ''
    const structuredBlocks = new Set<number>()
    const structuredIds = new Set<string>()
    // a structured turn's model may call an app tool directly instead of naming it in
    // "toolCalls"; the CLI has no such tool, so the call is taken as the turn's request
    const appToolNames = new Set(mode === 'structured' ? tools.map((tool) => tool.name) : [])
    const appToolBlocks = new Set<number>()
    const appToolIds = new Set<string>()
    const isAppToolUse = (block: unknown): block is Record<string, unknown> =>
      isPlainObject(block) &&
      block.type === 'tool_use' &&
      typeof block.name === 'string' &&
      block.name !== STRUCTURED_OUTPUT_TOOL &&
      appToolNames.has(block.name)
    const toolNameOf = (block: unknown): string =>
      isPlainObject(block) && typeof block.name === 'string' ? ` (${block.name.slice(0, 80)})` : ''
    let structuredOutput: unknown
    let emitted = ''
    let skip = 0
    let scanner = new TurnTextScanner()
    let failureCode: string | undefined
    let failureText = ''

    const stop = (force: boolean): void => {
      if (exited) return
      if (force) {
        killTree(child)
        return
      }
      child.stdin?.end()
      const timer = setTimeout(() => {
        if (!exited) killTree(child)
      }, deps.exitGraceMs ?? EXIT_GRACE_MS)
      timer.unref?.()
      child.once('close', () => clearTimeout(timer))
    }
    const finish = (error?: Error, end = false): void => {
      if (settled) return
      settled = true
      cb.signal.removeEventListener('abort', onAbort)
      stop(error !== undefined || end)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = (): void => finish(cancelledError(PROVIDER))
    const refuse = (reason: string): void => finish(unsafeToolsError(PROVIDER, reason))
    const requireVerified = (): boolean => {
      if (!verified) refuse('Claude Code started answering before it reported its tool list')
      return verified
    }
    const write = (message: unknown): void => {
      if (child.stdin?.writable) child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    const deliver = (piece: string): void => {
      if (skip > 0) {
        const repeated = Math.min(skip, piece.length)
        skip -= repeated
        piece = piece.slice(repeated)
      }
      if (!piece) return
      emitted += piece
      cb.onDelta(piece)
    }
    const deliverRest = (text: string): void => {
      if (text.length > emitted.length && text.startsWith(emitted)) {
        const rest = text.slice(emitted.length)
        emitted = text
        cb.onDelta(rest)
      }
    }

    const checkTools = (event: Record<string, unknown>): void => {
      const listed = event.tools
      if (!Array.isArray(listed)) {
        refuse('Claude Code did not report its tool list')
        return
      }
      const exact =
        listed.length === allowed.length && allowed.every((name) => listed.includes(name))
      if (!exact) {
        const names = listed
          .filter((name): name is string => typeof name === 'string')
          .slice(0, 5)
          .map((name) => name.slice(0, 80))
        refuse(
          `Claude Code started with ${listed.length} tool(s) available (${names.join(', ')}${
            listed.length > names.length ? ', …' : ''
          }) instead of ${allowed.length ? allowed.join(', ') : 'none'}`,
        )
        return
      }
      const servers = event.mcp_servers
      if (Array.isArray(servers) ? servers.length > 0 : servers != null) {
        refuse('Claude Code started with an MCP server attached')
        return
      }
      verified = true
    }

    const onStreamEvent = (event: Record<string, unknown>): void => {
      if (event.type === 'content_block_start') {
        const block = event.content_block
        if (mode === 'structured' && isStructuredOutputUse(block)) {
          if (typeof event.index === 'number') structuredBlocks.add(event.index)
          if (typeof block.id === 'string') structuredIds.add(block.id)
          return
        }
        if (isAppToolUse(block)) {
          if (typeof event.index === 'number') appToolBlocks.add(event.index)
          if (typeof block.id === 'string') appToolIds.add(block.id)
          return
        }
        if (isToolBlock(block)) refuse(`Claude Code started to call a tool${toolNameOf(block)}`)
        return
      }
      if (event.type === 'message_start') {
        structuredBlocks.clear()
        appToolBlocks.clear()
        // the CLI is sending the answer again (a retried request): skip what was already passed on
        if (raw) {
          raw = ''
          whole = ''
          skip = emitted.length
          scanner = new TurnTextScanner()
        }
        return
      }
      if (event.type !== 'content_block_delta' || !isPlainObject(event.delta)) return
      const delta = event.delta
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        if (mode === 'plain') {
          raw += delta.text
          deliver(delta.text)
        }
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        if (delta.thinking) cb.onReasoningDelta?.(delta.thinking)
      } else if (delta.type === 'input_json_delta') {
        if (typeof event.index === 'number' && appToolBlocks.has(event.index)) return
        if (
          typeof event.index !== 'number' ||
          !structuredBlocks.has(event.index) ||
          typeof delta.partial_json !== 'string'
        ) {
          refuse('Claude Code started to call a tool')
          return
        }
        raw += delta.partial_json
        deliver(scanner.push(delta.partial_json))
      }
    }

    const deliverStructured = (answer: string, stopReason: string): void => {
      try {
        const turn = parseClaudeCodeTurn(answer, tools)
        deliverRest(turn.text)
        for (const call of turn.toolCalls) cb.onToolCall(call)
        return
      } catch (error) {
        if (!(error instanceof StructuredTurnError)) throw error
        const partial = new TurnTextScanner()
        const text = partial.push(answer)
        if (stopReason === 'max_tokens' && partial.started) {
          // cut by the output limit: the text so far stands, and a call that was being written
          // goes on as truncated so the loop asks for smaller calls
          deliverRest(text)
          if (!partial.complete) return
          const name = [...answer.matchAll(/"name"\s*:\s*"([^"\\]+)"/g)].at(-1)?.[1]
          if (name && tools.some((tool) => tool.name === name)) {
            cb.onToolCall({ id: `claude-${randomUUID()}`, name, input: {}, truncated: true })
            return
          }
          throw new Error(
            'Claude Code reached the output limit before its tool calls were complete. Ask for the output in several smaller parts.',
            { cause: error },
          )
        }
        if (emitted) {
          throw new Error(
            `Claude Code returned a structured response that broke off ${TOOL_ARGS_DROP_MARK}: ${error.message}`,
            { cause: error },
          )
        }
        throw new Error(
          `Claude Code returned an invalid structured response: ${error.message} ${EMPTY_STREAM_MARK}`,
          { cause: error },
        )
      }
    }

    const takeDirectCalls = (
      content: unknown,
      calls: Record<string, unknown>[],
      message: unknown,
    ): void => {
      const turn = {
        text: textOf(content).trim(),
        toolCalls: calls.map((call) => {
          const tool = tools.find((entry) => entry.name === call.name)
          return { name: call.name, ...directCallInput(tool, call.input) }
        }),
      }
      try {
        deliverStructured(JSON.stringify(turn), 'tool_use')
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        return
      }
      const usage = tokenUsage(isPlainObject(message) ? message.usage : undefined)
      if (usage) cb.onUsage?.(usage)
      finish(undefined, true)
    }

    const onResult = (event: Record<string, unknown>): void => {
      const text = typeof event.result === 'string' ? event.result : ''
      if (event.is_error === true || event.subtype !== 'success') {
        const errors = Array.isArray(event.errors) ? event.errors.join('; ') : ''
        finish(reportedFailure(failureCode, event.api_error_status, text || failureText || errors))
        return
      }
      if (!requireVerified()) return
      let stopReason = typeof event.stop_reason === 'string' ? event.stop_reason : ''
      let answer = raw || whole || text
      if (mode === 'structured') {
        if (isPlainObject(event.structured_output)) structuredOutput = event.structured_output
        answer = structuredOutput !== undefined ? JSON.stringify(structuredOutput) : raw || whole
        if (stopReason === 'tool_use' && structuredOutput !== undefined) stopReason = 'end_turn'
      }
      try {
        if (mode === 'plain') deliverRest(answer)
        else deliverStructured(answer, stopReason)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (stopReason) cb.onStopReason?.(stopReason)
      const usage = tokenUsage(event.usage)
      if (usage) cb.onUsage?.(usage)
      finish()
    }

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
        case 'control_response': {
          const response = event.response
          if (!isPlainObject(response) || response.request_id !== INITIALIZE_REQUEST_ID) return
          if (initialized) return
          if (response.subtype !== 'success') {
            finish(needsUpdateError(PROVIDER, 'it did not accept the setup request of this app'))
            return
          }
          // only now does the conversation leave the app: the system prompt is in place
          initialized = true
          write(request.input.user)
          return
        }
        case 'control_request': {
          const subtype = isPlainObject(event.request) ? event.request.subtype : undefined
          if (subtype === 'can_use_tool') {
            refuse('Claude Code asked for permission to use a tool')
            return
          }
          write({
            type: 'control_response',
            response: {
              subtype: 'error',
              request_id: event.request_id,
              error: `Unsupported request: ${String(subtype)}`,
            },
          })
          return
        }
        case 'system':
          if (event.subtype === 'init') checkTools(event)
          return
        case 'stream_event':
          if (requireVerified() && isPlainObject(event.event)) onStreamEvent(event.event)
          return
        case 'assistant': {
          const content = isPlainObject(event.message) ? event.message.content : undefined
          if (typeof event.error === 'string') {
            // the CLI's own report of a failed request; the result that follows ends the run
            failureCode = event.error
            failureText = textOf(content)
            return
          }
          if (!requireVerified()) return
          const blocks = Array.isArray(content) ? content : []
          const direct: Record<string, unknown>[] = []
          let answered = false
          for (const block of blocks) {
            if (mode === 'structured' && isStructuredOutputUse(block)) {
              answered = true
              if (typeof block.id === 'string') structuredIds.add(block.id)
              if (isPlainObject(block.input)) whole = JSON.stringify(block.input)
            } else if (isAppToolUse(block)) {
              if (typeof block.id === 'string') appToolIds.add(block.id)
              direct.push(block)
            } else if (isToolBlock(block)) {
              refuse(`Claude Code called a tool${toolNameOf(block)}`)
              return
            }
          }
          if (mode === 'plain') whole += textOf(content)
          if (direct.length > 0 && !answered) takeDirectCalls(content, direct, event.message)
          return
        }
        case 'user': {
          const content = isPlainObject(event.message) ? event.message.content : undefined
          // the only tool results a run may see: the CLI's acknowledgement of a StructuredOutput
          // call, and its error for a direct call to an app tool it does not have
          const expected = (block: unknown): boolean =>
            mode === 'structured' &&
            isPlainObject(block) &&
            block.type === 'tool_result' &&
            typeof block.tool_use_id === 'string' &&
            (structuredIds.has(block.tool_use_id) ||
              (appToolIds.has(block.tool_use_id) && block.is_error === true))
          const ranTool =
            Array.isArray(content) &&
            content.some((block) => isToolBlock(block) && !expected(block))
          if (ranTool) refuse('Claude Code ran a tool')
          return
        }
        case 'result':
          onResult(event)
          return
      }
    }

    child.stdin?.on('error', () => undefined)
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
        () =>
          finish(
            new Error(
              `Claude Code wrote a line of more than ${MAX_CLI_LINE_BYTES} bytes without a newline; it was stopped`,
            ),
          ),
      )
    }
    child.once('error', (error) => {
      if (child.pid === undefined) {
        exited = true
        removeCwd()
      }
      finish(startFailure(PROVIDER, error))
    })
    child.once('close', (code) => {
      exited = true
      removeCwd()
      finish(
        failureCode
          ? reportedFailure(failureCode, undefined, failureText)
          : exitFailure(code, stderr),
      )
    })
    cb.signal.addEventListener('abort', onAbort, { once: true })
    write(request.input.initialize)
  })
}

// ── Entry points ──

/** One streamed turn of the agent loop: text deltas, then the tool calls the model requests */
export async function streamClaudeCodeCli(
  config: AiProviderConfig,
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  cb: StreamCallbacks,
  deps: ClaudeCodeCliDeps = {},
): Promise<void> {
  return runClaudeCodeTurn(
    config,
    { mode: 'structured', input: buildClaudeCodeInput(system, messages, tools, maxTokens), tools },
    cb,
    deps,
  )
}

/** One-shot text chat: the answer is the model's text as it is */
export async function chatClaudeCodeCli(
  config: AiProviderConfig,
  system: string,
  user: string,
  signal: AbortSignal,
  deps: ClaudeCodeCliDeps = {},
): Promise<AiChatResponse> {
  let content = ''
  await runClaudeCodeTurn(
    config,
    {
      mode: 'plain',
      input: {
        initialize: initializeRequest(system, PLAIN_INSTRUCTIONS),
        user: { type: 'user', message: { role: 'user', content: [{ type: 'text', text: user }] } },
      },
      tools: [],
    },
    {
      signal,
      onDelta: (text) => {
        content += text
      },
      onToolCall: () => undefined,
    },
    deps,
  )
  return content ? { ok: true, content } : { ok: false, error: 'Claude Code returned no content' }
}

// ── The model list ──

const MODEL_LIST_TIMEOUT_MS = 15_000
/** The CLI's entry for its own default, which an empty selection runs */
const DEFAULT_MODEL_VALUE = 'default'

/**
 * The models named in the CLI's answer to the setup request (`{ value,
 * displayName, resolvedModel }` each). `value` is what `--model` takes; an
 * entry whose value could not be passed there is left out. A shortcut such as
 * `opus` follows the newest model of its family, so its label says so; an
 * exact id is labelled with its display name. Only the `models` field is
 * read: the answer also names the account, which is not touched.
 */
export function claudeCodeModelLabel(
  value: string,
  resolved: string,
  displayName: unknown,
  description: unknown,
): string {
  let name = typeof displayName === 'string' ? displayName.trim().slice(0, 80) : ''
  if (!name) return ''
  // a subscription lists bare family names ("Opus") and puts the version first
  // in the description ("Opus 5.5 · For complex work"): prefer the versioned one
  const lead = typeof description === 'string' ? description.split('·')[0]!.trim() : ''
  if (lead && lead !== name && lead.length <= 40 && lead.startsWith(`${name} `)) name = lead
  const longContext = /\[1m\]$/i.test(value)
  const base = longContext ? value.replace(/\[1m\]$/i, '') : value
  const notes: string[] = []
  // a shortcut such as `opus` runs whatever the newest model of its family is
  if (resolved && resolved !== base) notes.push('newest')
  if (longContext) notes.push('1M context')
  return notes.length > 0 ? `${name} (${notes.join(', ')})` : name
}

export function claudeCodeModels(initialized: unknown): CodexModelCatalog {
  const listed = isPlainObject(initialized) ? initialized.models : undefined
  const models: string[] = []
  const labels: Record<string, string> = {}
  const resolvedOf = new Map<string, string>()
  let defaultResolved = ''
  if (!Array.isArray(listed)) return { models, defaultModel: '' }
  for (const entry of listed) {
    if (!isPlainObject(entry) || typeof entry.value !== 'string') continue
    const value = entry.value.trim()
    if (!MODEL_NAME.test(value)) continue
    const resolved = typeof entry.resolvedModel === 'string' ? entry.resolvedModel.trim() : ''
    if (value === DEFAULT_MODEL_VALUE) {
      // the default runs when no model is set; its resolved id names it for the picker
      if (resolved && MODEL_NAME.test(resolved)) defaultResolved = resolved
      continue
    }
    if (models.includes(value)) continue
    models.push(value)
    if (resolved) resolvedOf.set(value, resolved)
    const label = claudeCodeModelLabel(value, resolved, entry.displayName, entry.description)
    if (label) labels[value] = label
  }
  // the default is reported by its exact id; pick the entry that runs that model,
  // preferring a shortcut so the choice keeps following the newest release
  let defaultModel = ''
  if (defaultResolved) {
    defaultModel =
      models.find((m) => m !== resolvedOf.get(m) && resolvedOf.get(m) === defaultResolved) ??
      models.find((m) => m === defaultResolved || resolvedOf.get(m) === defaultResolved) ??
      ''
  }
  return Object.keys(labels).length > 0
    ? { models, defaultModel, labels }
    : { models, defaultModel }
}

export interface ClaudeCodeModelsRequest {
  cliPath?: string | undefined
  signal: AbortSignal
  timeoutMs?: number | undefined
}

/**
 * Ask the CLI which models it offers, without asking a model anything: it is
 * started exactly as for a turn, sent the setup request and nothing else, and
 * told to leave as soon as it answered. No usage is spent.
 */
export async function listClaudeCodeModels(
  request: ClaudeCodeModelsRequest,
  deps: ClaudeCodeCliDeps = {},
): Promise<CodexModelCatalog> {
  const { signal } = request
  if (signal.aborted) throw cancelledError(PROVIDER)
  const { child, removeCwd } = await startClaude(
    { cliPath: request.cliPath },
    claudeCodeCliLaunchArgs(''),
    signal,
    deps,
  )
  const killTree = deps.killTree ?? ((target) => killProcessTree(target, { force: true }))
  return new Promise<CodexModelCatalog>((resolve, reject) => {
    let settled = false
    let exited = false
    let stderr = ''
    const finish = (catalog: CodexModelCatalog | undefined, error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (!exited) {
        if (error) {
          killTree(child)
        } else {
          child.stdin?.end()
          const grace = setTimeout(() => {
            if (!exited) killTree(child)
          }, deps.exitGraceMs ?? EXIT_GRACE_MS)
          grace.unref?.()
          child.once('close', () => clearTimeout(grace))
        }
      }
      if (error) reject(error)
      else resolve(catalog ?? { models: [], defaultModel: '' })
    }
    const onAbort = (): void => finish(undefined, cancelledError(PROVIDER))
    const timer = setTimeout(
      () => finish(undefined, new Error('Claude Code did not list its models in time')),
      request.timeoutMs ?? MODEL_LIST_TIMEOUT_MS,
    )
    timer.unref?.()
    const onLine = (line: string): void => {
      if (settled) return
      let event: unknown
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (!isPlainObject(event)) return
      if (event.type === 'control_response') {
        const response = event.response
        if (!isPlainObject(response) || response.request_id !== INITIALIZE_REQUEST_ID) return
        finish(
          response.subtype === 'success'
            ? claudeCodeModels(response.response)
            : { models: [], defaultModel: '' },
        )
        return
      }
      if (
        event.type === 'control_request' ||
        event.type === 'stream_event' ||
        event.type === 'assistant' ||
        event.type === 'user' ||
        event.type === 'result'
      ) {
        finish(undefined, new Error('Claude Code did more than list its models; it was stopped'))
      }
    }
    child.stdin?.on('error', () => undefined)
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendDiagnostic(stderr, chunk)
    })
    if (child.stdout) {
      readLines(child.stdout, onLine, () =>
        finish(undefined, new Error('Claude Code wrote an endless line; it was stopped')),
      )
    }
    child.once('error', (error) => {
      if (child.pid === undefined) {
        exited = true
        removeCwd()
      }
      finish(undefined, startFailure(PROVIDER, error))
    })
    child.once('close', (code) => {
      exited = true
      removeCwd()
      finish(undefined, exitFailure(code, stderr))
    })
    signal.addEventListener('abort', onAbort, { once: true })
    if (child.stdin?.writable) {
      child.stdin.write(`${JSON.stringify(initializeRequest(PLAIN_INSTRUCTIONS, ''))}\n`)
    }
  })
}
