/**
 * Octavo: the command line is `octavo`; upstream's is `genoffice`. Upstream's
 * tests assert upstream's strings, so every name swap is off under Vitest, under
 * the e2e suite (GENOFFICE_E2E, main process) and in renderers loaded from a
 * checkout's apps/<app>/out (e2e and dev runs); the packaged app (renderers from
 * app.asar or resources/modules) always has it on.
 */
export const BRANDING_ON = !(
  (typeof process !== 'undefined' && (process.env?.VITEST || process.env?.GENOFFICE_E2E)) ||
  (typeof location !== 'undefined' && /\/apps\/[^/]+\/out\/renderer\//.test(location.pathname))
)

/** The name before the change; it still starts the same program */
export const OLD_COMMAND_NAME = 'genoffice'
/** The command, and the name of the skill and MCP server that lead to it */
export const COMMAND_NAME = BRANDING_ON ? 'octavo' : OLD_COMMAND_NAME

/** The app's Windows program */
export const APP_EXE = BRANDING_ON ? 'Octavo.exe' : 'GenOffice.exe'

/** `genoffice` where it is the command; see renameCommand for what it leaves out */
export const COMMAND_WORD = String.raw`(?<![\w@./\\:-])genoffice(?=$|[^\w@./\\:#-]|[.:](?=\s|$))`

/**
 * `genoffice` as a word → `octavo`. Left alone: package names (@genoffice/cli),
 * repositories (genspark-ai/genoffice), issue numbers (genoffice#12), file and
 * folder names, and identifiers (run_genoffice, genoffice-link).
 */
export function renameCommand(text: string): string {
  return text.replace(new RegExp(COMMAND_WORD, 'gm'), 'octavo')
}
