/**
 * EliteOffice: one-time carry-over from the folder it used to share with
 * GenOffice. EliteOffice keeps its command-line and sign-in state in
 * ~/.eliteoffice; a copy installed before that change had its Genspark
 * sign-in in ~/.genoffice/auth.json. The first start after the change copies
 * that file across (never overwriting), so the user stays signed in. Nothing
 * is removed from ~/.genoffice, which GenOffice keeps using.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { brandHomeDirName } from '@genoffice/electron-utils/brand'

export function carryOverGenofficeSignIn(home = homedir()): void {
  if (process.env.GENOFFICE_AUTH_DIR) return
  const own = join(home, brandHomeDirName())
  const shared = join(home, '.genoffice')
  if (own === shared) return
  const from = join(shared, 'auth.json')
  const to = join(own, 'auth.json')
  try {
    if (existsSync(to) || !existsSync(from)) return
    mkdirSync(own, { recursive: true, mode: 0o700 })
    copyFileSync(from, to)
  } catch {
    // best effort: the user can sign in again from Settings
  }
}
