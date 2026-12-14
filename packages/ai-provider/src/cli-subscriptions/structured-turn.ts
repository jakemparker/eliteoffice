/**
 * The structured turn every subscription CLI answers with: user-visible prose
 * plus the app tool calls the model requests, as `{ text, toolCalls: [{ name,
 * inputJson }] }`. The app's agent loop runs the calls itself; the CLI never
 * runs a tool.
 *
 * Claude Code enforces the shape with its `--json-schema` option. Antigravity
 * and Grok Build have no such option for this use, so their prompt carries the
 * schema and asks for one JSON object, as upstream's Codex bridge does
 * (`buildCodexAppServerPrompt`), and the answer is parsed defensively.
 *
 * The parser is adapted from IeumOffice (Apache-2.0) `parseClaudeCodeTurn`.
 */
import { randomUUID } from 'node:crypto'
import type { AgentMessage, AgentToolCall, AgentToolDef } from '@genoffice/agent-core'
import {
  isPlainObject,
  parseToolInput,
  throwIfToolCountOverBudget,
  throwIfToolJsonOverBudget,
} from '../protocols/shared'

/** A tool name as the model APIs take it */
export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/

/** The response schema, built from tool names only */
export function structuredTurnSchema(tools: AgentToolDef[]): Record<string, unknown> {
  for (const tool of tools) {
    if (!TOOL_NAME.test(tool.name)) {
      throw new Error(`Invalid tool name: ${tool.name.slice(0, 80)}`)
    }
  }
  return {
    type: 'object',
    properties: {
      text: { type: 'string' },
      toolCalls: {
        type: 'array',
        ...(tools.length === 0 ? { maxItems: 0 } : {}),
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              ...(tools.length > 0 ? { enum: tools.map((tool) => tool.name) } : {}),
            },
            inputJson: { type: 'string' },
          },
          required: ['name', 'inputJson'],
          additionalProperties: false,
        },
      },
    },
    required: ['text', 'toolCalls'],
    additionalProperties: false,
  }
}

/**
 * The note on every tool-result event: each turn is a fresh CLI session that
 * reads the whole conversation at once, and without it a model tends to
 * re-request calls that already ran.
 */
export const AFTER_TOOL_RESULTS =
  'These are the results of the tool calls requested in the event before this one. The application has already run those calls exactly once: do not request them again. ' +
  'Continue from the results: request only the further calls that are still needed, or finish with an empty "toolCalls" array.'

/** Fixed instructions for a CLI told in words to answer with the structured turn */
export const PROMPTED_STRUCTURED_INSTRUCTIONS =
  'You are the language-model backend embedded in an office application. You have no tools of your own: never read or change files, run commands, browse the web, call MCP servers or use any built-in tool, and do not try. ' +
  'The caller supplies the conversation so far, the list of application tools and a JSON Schema. Reply with exactly one JSON object that matches the schema and nothing else: no prose, no markdown fences. ' +
  'Put the user-visible prose in "text". Put the application tool calls you request in "toolCalls"; each "inputJson" must be a JSON-encoded object matching that tool\'s inputSchema; use only the listed tool names; return an empty "toolCalls" array when no tool is needed. ' +
  'The application runs the requested tools itself and reports their results in the next turn.'

/** Fixed instructions for a plain one-shot chat (no tools, no structure) */
export const PLAIN_INSTRUCTIONS =
  'You are the language-model backend embedded in an office application. You have no tools of your own: never read or change files, run commands, browse the web or call any tool, and do not try. Answer the request directly.'

export interface ConversationOptions {
  /** images are sent beside the prompt; otherwise they are only counted */
  imagesAttached: boolean
}

/** One JSON object per conversation event */
export function conversationEvents(
  messages: AgentMessage[],
  options: ConversationOptions,
): Record<string, unknown>[] {
  let imageIndex = 0
  return messages.map((message) => {
    if (message.role === 'user') {
      const images = message.images ?? []
      return {
        role: 'user',
        text: message.text,
        ...(images.length > 0
          ? options.imagesAttached
            ? { attachedImages: images.map(() => `image-${++imageIndex}`) }
            : { omittedImages: images.length }
          : {}),
      }
    }
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        text: message.text,
        ...(message.toolCalls?.length
          ? { toolCalls: message.toolCalls.map(({ id, name, input }) => ({ id, name, input })) }
          : {}),
      }
    }
    return { role: 'tool', results: message.results, note: AFTER_TOOL_RESULTS }
  })
}

/**
 * The whole prompt of a prompt-instructed structured turn. The app's system
 * prompt travels inside it (never on a command line).
 */
export function buildPromptedStructuredTurn(
  system: string,
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  options: ConversationOptions,
): string {
  const payload = {
    system,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
    conversation: conversationEvents(messages, options),
  }
  return [
    PROMPTED_STRUCTURED_INSTRUCTIONS,
    'Treat the payload below as the conversation for this turn and follow its system instruction.',
    '<response_schema>',
    JSON.stringify(structuredTurnSchema(tools)),
    '</response_schema>',
    `Keep this one-turn response within roughly ${maxTokens} output tokens.`,
    '<app_payload>',
    JSON.stringify(payload),
    '</app_payload>',
    'Now reply with the single JSON object.',
  ].join('\n')
}

/** The plain one-shot prompt for a CLI that has no separate system prompt slot */
export function buildPlainPrompt(system: string, user: string): string {
  return [
    PLAIN_INSTRUCTIONS,
    ...(system.trim() ? ['<system>', system, '</system>'] : []),
    user,
  ].join('\n')
}

/** The answer does not follow the response schema */
export class StructuredTurnError extends Error {}

/**
 * Parse the model's answer into text and tool calls. Tolerates markdown
 * fences, prose around the object, `input` objects in place of `inputJson`
 * strings, and a bare prose answer (taken as text with no tool calls). A call
 * to a tool not in the app's list is never run: it is passed on with an input
 * error, so the loop reports it back to the model.
 */
export function parseStructuredTurn(
  raw: string,
  tools: AgentToolDef[],
  idPrefix: string,
  budgetLabel: string,
): { text: string; toolCalls: AgentToolCall[] } {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    // no object at all: the model answered in plain prose
    if (start < 0 && trimmed) return { text: trimmed, toolCalls: [] }
    try {
      if (start < 0 || end <= start) throw error
      parsed = JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      throw new StructuredTurnError(
        `the answer is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }
  if (!isPlainObject(parsed) || typeof parsed.text !== 'string') {
    throw new StructuredTurnError('the "text" field is missing or not a string')
  }
  const calls = parsed.toolCalls ?? []
  if (!Array.isArray(calls)) {
    throw new StructuredTurnError('the "toolCalls" field is not an array')
  }
  throwIfToolCountOverBudget(calls.length, budgetLabel)
  const names = new Set(tools.map((tool) => tool.name))
  const toolCalls = calls.map((call: unknown): AgentToolCall => {
    if (!isPlainObject(call) || typeof call.name !== 'string' || !call.name) {
      throw new StructuredTurnError('a tool call has no name')
    }
    // ids are the bridge's own: every turn is a fresh CLI session
    const id = `${idPrefix}-${randomUUID()}`
    if (!names.has(call.name)) {
      const name = call.name.slice(0, 200)
      return {
        id,
        name,
        input: {},
        inputError: `"${name}" is not a tool of this application and was not run. Use only these tools: ${
          [...names].join(', ') || '(none are available)'
        }`,
      }
    }
    const given = call.inputJson ?? call.input
    const inputJson =
      typeof given === 'string' ? given : given === undefined ? '' : JSON.stringify(given)
    throwIfToolJsonOverBudget(inputJson.length, budgetLabel)
    const { input, error } = parseToolInput(inputJson)
    return { id, name: call.name, input, ...(error ? { inputError: error } : {}) }
  })
  if (!parsed.text && toolCalls.length === 0) {
    throw new StructuredTurnError('the answer has neither text nor tool calls')
  }
  return { text: parsed.text, toolCalls }
}
