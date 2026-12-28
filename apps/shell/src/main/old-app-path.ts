import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
