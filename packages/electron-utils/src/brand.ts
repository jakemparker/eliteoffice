/**
 * EliteOffice: the fork's product name in place of upstream's, in UI text and
 * in the folders and program paths that would otherwise be shared with an
 * installed GenOffice. Off under Vitest (as in @genoffice/i18n's brandName)
 * so upstream's tests keep asserting upstream's strings and paths.
 */
function brandingOn(): boolean {
  // off under upstream's unit tests (Vitest) and e2e suite (GENOFFICE_E2E)
  return !(process.env.VITEST || process.env.GENOFFICE_E2E)
}

/** `GenOffice` → `EliteOffice` (case-sensitive: `genoffice` commands stay) */
export function brandText<T>(value: T): T {
  if (typeof value !== 'string' || !brandingOn()) return value
  return value.split('GenOffice').join('EliteOffice') as T
}

/**
 * The folder in the home directory that holds the command line's launcher
 * record, its audit log and the Genspark sign-in file: `.eliteoffice`, so
 * EliteOffice and GenOffice never overwrite each other's (upstream: `.genoffice`).
 */
export function brandHomeDirName(): string {
  return brandingOn() ? '.eliteoffice' : '.genoffice'
}

/** The Linux executable / package name: `eliteoffice` (upstream: `genoffice`) */
export function brandExecutableName(): string {
  return brandingOn() ? 'eliteoffice' : 'genoffice'
}

/**
 * The bundled agent skill's text with EliteOffice's product name, install
 * paths and state folder, so an agent that follows it drives EliteOffice's
 * command line and app rather than GenOffice's. The skill and command keep
 * their `genoffice` name.
 */
export function brandSkillText(text: string): string {
  if (!brandingOn()) return text
  // its MCP server listens on 3094 so it can run beside GenOffice's on 3093
  return brandText(text).split('.genoffice').join(brandHomeDirName()).split(':3093').join(':3094')
}
