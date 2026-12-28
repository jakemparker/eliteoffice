/**
 * Octavo: the fork's product name in place of upstream's, in UI text and
 * in the folders and program paths that would otherwise be shared with an
 * installed GenOffice. Off under Vitest (as in @genoffice/i18n's brandName)
 * so upstream's tests keep asserting upstream's strings and paths.
 */
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { COMMAND_WORD, renameCommand } from '@genoffice/i18n'
import { OLD_HOME_DIR, currentFolder } from './adopt-old-folder'

function brandingOn(): boolean {
  // off under upstream's unit tests (Vitest) and e2e suite (GENOFFICE_E2E)
  return !(process.env.VITEST || process.env.GENOFFICE_E2E)
}

/** `GenOffice` → `Octavo` (the command name has its own swap, in brandMessage) */
export function brandText<T>(value: T): T {
  if (typeof value !== 'string' || !brandingOn()) return value
  return value.split('GenOffice').join('Octavo') as T
}

/** An absolute path up to its extension or, without one, to the next space */
const PATH = String.raw`(?<![\w.)\]}<>-])(?:[A-Za-z]:\\|~?/)(?:[^\n"'\`]*?\.[A-Za-z0-9]{2,5}(?![\w.])|[^\s"'\`]*)`

/**
 * brandText for a sentence that may name the command line (`genoffice help` →
 * `octavo help`) or quote a path: a folder or file called
 * GenOffice keeps its name (`~/Documents/GenOffice/My GenOffice notes.docx`).
 */
export function brandMessage(text: string): string {
  if (!brandingOn()) return text
  const names = `(?<![\\\\/])GenOffice(?![\\\\/])|${COMMAND_WORD}`
  return text
    .replace(new RegExp(`${PATH}|${names}`, 'gm'), (found) =>
      found === 'GenOffice' ? 'Octavo' : found === 'genoffice' ? 'octavo' : found,
    )
    .replace(/\b([Aa]) (?=Octavo\b)/g, '$1n ')
}

/**
 * The folder in the home directory that holds the command line's launcher
 * record, its audit log and the Genspark sign-in file: `.octavo`, so
 * Octavo and GenOffice never overwrite each other's (upstream: `.genoffice`).
 */
export function brandHomeDirName(): string {
  if (!brandingOn()) return '.genoffice'
  return basename(currentFolder(join(homedir(), OLD_HOME_DIR), join(homedir(), '.octavo')))
}

/** The Linux executable / package name: `octavo` (upstream: `genoffice`) */
export function brandExecutableName(): string {
  return brandingOn() ? 'octavo' : 'genoffice'
}

/**
 * The bundled agent skill's text with Octavo's product name, install
 * paths and state folder, so an agent that follows it drives Octavo's
 * command line and app rather than GenOffice's.
 */
export function brandSkillText(text: string): string {
  if (!brandingOn()) return text
  // its MCP server listens on 3094 so it can run beside GenOffice's on 3093
  return renameCommand(brandText(text.replace(/\b([Aa]) (?=GenOffice)/g, '$1n ')))
    .replace(/(<dir>[\\/])genoffice\b/g, '$1octavo')
    .split('.genoffice')
    .join(brandHomeDirName())
    .split(':3093')
    .join(':3094')
}
