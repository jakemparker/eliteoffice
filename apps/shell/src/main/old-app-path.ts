import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defaultCandidateDirs } from '@genoffice/cli/install'
import { mcpAgentIds, mcpConfigFile, saveConfigFile } from '@genoffice/cli/agent-mcp'
import { OLD_PRODUCT_NAME } from '@genoffice/electron-utils/adopt-old-folder'

/**
 * Octavo: the macOS updater renames EliteOffice.app to Octavo.app, so the
 * genoffice entry that assistants keep (Claude Code, Codex, …) would start a
 * program that is gone. Only paths into that one renamed app change; the rest
 * of each file stays as it is. Returns the files changed.
 */
export function repointOldAppPath(
  appBundle: string,
  files: Array<string | null> = mcpAgentIds().map((id) => mcpConfigFile(id)),
): string[] {
  const oldBundle = join(dirname(appBundle), `${OLD_PRODUCT_NAME}.app`)
  if (oldBundle === appBundle || existsSync(oldBundle)) return []
  const changed: string[] = []
  for (const file of new Set(files)) {
    if (!file) continue
    try {
      const text = readFileSync(file, 'utf-8')
      const next = text.replaceAll(`${oldBundle}/Contents/`, `${appBundle}/Contents/`)
      if (next === text) continue
      saveConfigFile(file, next)
      changed.push(file)
    } catch {
      // no such file, or not ours to write
    }
  }
  return changed
}

/**
 * The command was `genoffice` before; a link the app made for it goes on working
 * after the updater renames the app. Only a link into the renamed app changes. One
 * that needs admin rights (made with sudo in /usr/local/bin) stays as it is, and a
 * working one goes into the next folder. A new installation has just `octavo`.
 */
export function repointOldCommandLinks(
  appBundle: string,
  dirs: string[] = defaultCandidateDirs('darwin'),
): void {
  const oldBundle = join(dirname(appBundle), `${OLD_PRODUCT_NAME}.app`)
  if (oldBundle === appBundle || existsSync(oldBundle)) return
  let stuck: string | null = null
  let moved = false
  for (const dir of dirs) {
    const link = join(dir, 'genoffice')
    try {
      const target = readlinkSync(link)
      if (!target.startsWith(`${oldBundle}/Contents/`)) continue
      stuck ??= target.replace(oldBundle, appBundle)
      unlinkSync(link)
      symlinkSync(target.replace(oldBundle, appBundle), link)
      moved = true
    } catch {
      // no such link, or not ours to write
    }
  }
  // existsSync follows links: one that works is there
  if (!stuck || moved || dirs.some((dir) => existsSync(join(dir, 'genoffice')))) return
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true })
      symlinkSync(stuck, join(dir, 'genoffice'))
      return
    } catch {
      // not ours to write: the next folder
    }
  }
}
