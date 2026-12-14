/**
 * The empty working folder each CLI run gets, so no project file, rule or
 * configuration of another folder applies to it. Folders still present when
 * the app exits are removed synchronously.
 *
 * Simplified from IeumOffice (Apache-2.0) `subscription/temp-dirs.ts`.
 */
import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const liveDirs = new Set<string>()
let exitHookInstalled = false

function removeAllSync(): void {
  for (const dir of liveDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  }
  liveDirs.clear()
}

export async function createCliTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  liveDirs.add(dir)
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', removeAllSync)
  }
  return dir
}

export async function removeCliTempDir(dir: string): Promise<void> {
  liveDirs.delete(dir)
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
