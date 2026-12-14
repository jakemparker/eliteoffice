import { StringDecoder } from 'node:string_decoder'

/** Longest line a CLI may write before the run is stopped */
export const MAX_CLI_LINE_BYTES = 16 * 1024 * 1024

/**
 * Split a stream into lines, giving up on a line that grows past the cap. A
 * trailing line without a newline is still delivered when the stream ends.
 * From IeumOffice (Apache-2.0) `claude-code-cli.ts` `readLines`.
 */
export function readLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
  onOverflow: () => void,
  maxBytes = MAX_CLI_LINE_BYTES,
): void {
  // a StringDecoder keeps a multi-byte character that straddles two chunks intact
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let pendingBytes = 0
  let stopped = false
  const flush = (): void => {
    if (stopped) return
    stopped = true
    const tail = pending + decoder.end()
    pending = ''
    if (tail.trim()) onLine(tail)
  }
  stream.on('end', flush)
  stream.on('close', flush)
  stream.on('data', (chunk: Buffer) => {
    if (stopped) return
    pending += decoder.write(chunk)
    const parts = pending.split('\n')
    pending = parts.pop() ?? ''
    if (parts.length === 0) pendingBytes += chunk.length
    else pendingBytes = Buffer.byteLength(pending, 'utf8')
    for (const part of parts) {
      if (stopped) return
      const line = part.endsWith('\r') ? part.slice(0, -1) : part
      if (line.trim()) onLine(line)
    }
    if (pendingBytes > maxBytes) {
      stopped = true
      pending = ''
      onOverflow()
    }
  })
}
