/**
 * A stand-in for a spawned subscription CLI: the test reads what the bridge
 * writes to stdin line by line and answers on stdout.
 */
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { CliSubscriptionProgram } from '../src/cli-subscriptions/locate'

export class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  readonly written: string[] = []
  pid: number | undefined = 4242
  killed = false
  stdinEnded = false
  private buffer = ''
  private lineListeners: Array<(line: string) => void> = []

  constructor() {
    super()
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.buffer += chunk.toString('utf8')
        let index = this.buffer.indexOf('\n')
        while (index >= 0) {
          const line = this.buffer.slice(0, index)
          this.buffer = this.buffer.slice(index + 1)
          this.written.push(line)
          for (const listener of this.lineListeners) listener(line)
          index = this.buffer.indexOf('\n')
        }
        callback()
      },
      final: (callback) => {
        this.stdinEnded = true
        callback()
      },
    })
  }

  /** called for every line the bridge writes */
  onInput(listener: (line: string) => void): void {
    this.lineListeners.push(listener)
  }

  send(value: unknown): void {
    if (this.stdout.writableEnded) return
    this.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
  }

  private exited = false

  exit(code: number | null = 0): void {
    if (this.exited) return
    this.exited = true
    this.stdout.end()
    this.stderr.end()
    setImmediate(() => {
      this.emit('exit', code, null)
      this.emit('close', code, null)
    })
  }

  kill(): boolean {
    this.killed = true
    this.exit(null)
    return true
  }
}

export interface SpawnRecord {
  command: string
  args: string[]
  options: SpawnOptions
  child: FakeChild
}

/** A spawn stand-in; `setup` scripts each child as it starts */
export function fakeSpawn(setup: (child: FakeChild, record: SpawnRecord) => void): {
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess
  calls: SpawnRecord[]
} {
  const calls: SpawnRecord[] = []
  return {
    calls,
    spawn(command, args, options) {
      const child = new FakeChild()
      const record = { command, args, options, child }
      calls.push(record)
      setup(child, record)
      return child as unknown as ChildProcess
    },
  }
}

export function fakeProgram(
  provider: CliSubscriptionProgram['provider'],
  command = `/fake/bin/${provider}`,
): CliSubscriptionProgram {
  return { provider, command, prefixArgs: [], env: {} }
}

/** Shared deps: a fixed program, no shutdown registry, a kill that ends the fake */
export function fakeDeps(
  provider: CliSubscriptionProgram['provider'],
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess,
) {
  return {
    resolveProgram: async () => fakeProgram(provider),
    spawn,
    track: false,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/test' } as NodeJS.ProcessEnv,
    killTree: (child: { readonly pid?: number | undefined }) => {
      ;(child as unknown as FakeChild).kill()
    },
    exitGraceMs: 10,
  }
}

export function collector(signal = new AbortController().signal) {
  const deltas: string[] = []
  const calls: Array<{ id: string; name: string; input: Record<string, unknown> }> = []
  const stops: string[] = []
  return {
    deltas,
    calls,
    stops,
    cb: {
      signal,
      onDelta: (text: string) => deltas.push(text),
      onToolCall: (call: { id: string; name: string; input: Record<string, unknown> }) =>
        calls.push(call),
      onStopReason: (reason: string) => stops.push(reason),
    },
  }
}
