/**
 * Finding a subscription CLI as a file that can be spawned without a shell.
 * A Finder/Dock-launched Electron app inherits a minimal PATH, so the places
 * npm, Homebrew, version managers and the vendor installers put the CLIs are
 * searched as well. On Windows an npm `.cmd` shim is resolved to the program
 * behind it, since Node does not spawn `.cmd` files without a shell.
 *
 * Adapted from IeumOffice (Apache-2.0, https://github.com/pblsketch/ieumoffice)
 * `packages/ai-provider/src/subscription/locate.ts`: the Codex-specific
 * lookups and the version probe were left out, Grok Build was added.
 */
import { constants } from 'node:fs'
import { access, open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { notInstalledError } from './errors'
import type { CliSubscriptionProviderId } from './meta'

export interface CliSubscriptionProgram {
  provider: CliSubscriptionProviderId
  /** absolute path (or bare name, when configured so) of the file to start; never a `.cmd` shim */
  command: string
  /** arguments that go before the CLI's own (the JS entry, when `command` is a Node runtime) */
  prefixArgs: string[]
  /** variables the launch needs on top of the sanitised environment */
  env: Record<string, string>
}

interface Layout {
  /** command names, without extension, in order of preference */
  names: string[]
  /** package directory under an npm prefix's node_modules */
  npmPackage: string[]
  /** the package's bin file candidates, relative to the package */
  npmEntries: string[][]
}

const LAYOUTS: Record<CliSubscriptionProviderId, Layout> = {
  'claude-code': {
    names: ['claude'],
    npmPackage: ['@anthropic-ai', 'claude-code'],
    npmEntries: [['bin', 'claude.exe'], ['cli.js']],
  },
  antigravity: { names: ['agy'], npmPackage: [], npmEntries: [] },
  'grok-build': { names: ['grok'], npmPackage: [], npmEntries: [] },
}

export interface CliLocateOptions {
  /** the user's own path from settings; wins over the automatic lookup */
  configuredPath?: string | undefined
  env?: NodeJS.ProcessEnv | undefined
  platform?: NodeJS.Platform | undefined
  /** directories searched after PATH and the vendor folders, in place of the usual ones (tests) */
  commonDirs?: string[] | undefined
}

const SHIM_READ_LIMIT = 64 * 1024
const JS_EXTENSIONS = new Set(['.js', '.cjs', '.mjs'])

interface Context {
  provider: CliSubscriptionProviderId
  layout: Layout
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}

function cleanCliPath(value: string | undefined): string {
  const trimmed = (value ?? '').trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function homeOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const fromEnv = platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME
  return fromEnv || homedir()
}

function expandHome(value: string, home: string): string {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** A directory named in full: a relative one would be completed from the working directory */
function isFullDir(dir: string): boolean {
  return isAbsolute(dir) && !(sep === '\\' && /^[\\/](?![\\/])/.test(dir))
}

function pathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const value = env.PATH ?? env.Path ?? env.path ?? ''
  if (!value) return []
  return value
    .split(platform === 'win32' ? ';' : delimiter)
    .map((dir) => cleanCliPath(dir))
    .filter(isFullDir)
}

function native(context: Context, command: string): CliSubscriptionProgram {
  return { provider: context.provider, command, prefixArgs: [], env: {} }
}

async function jsEntryProgram(
  context: Context,
  entry: string,
  shimDir: string | undefined,
): Promise<CliSubscriptionProgram> {
  // npm's shim prefers a node.exe sitting next to it
  const adjacent = shimDir
    ? join(shimDir, context.platform === 'win32' ? 'node.exe' : 'node')
    : undefined
  if (adjacent && (await fileExists(adjacent))) {
    return { provider: context.provider, command: adjacent, prefixArgs: [entry], env: {} }
  }
  // this process: Electron acting as Node, or Node itself
  return {
    provider: context.provider,
    command: process.execPath,
    prefixArgs: [entry],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
  }
}

/** Targets a cmd-shim names relative to its own directory (`%dp0%\…` or `%~dp0\…`) */
async function shimTargets(shim: string): Promise<string[]> {
  let text: string
  let handle
  try {
    handle = await open(shim, 'r')
    const buffer = Buffer.alloc(SHIM_READ_LIMIT)
    const { bytesRead } = await handle.read(buffer, 0, SHIM_READ_LIMIT, 0)
    text = buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return []
  } finally {
    await handle?.close().catch(() => undefined)
  }
  const targets: string[] = []
  for (const match of text.matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"\r\n%]+)"/gi)) {
    const relative = match[1]!.split(/[\\/]+/).filter(Boolean)
    if (relative.length === 0 || relative.includes('..')) continue
    targets.push(join(dirname(shim), ...relative))
  }
  return targets
}

async function programBehindShim(
  context: Context,
  shim: string,
): Promise<CliSubscriptionProgram | null> {
  const shimDir = dirname(shim)
  const { layout } = context
  const candidates = [
    ...(await shimTargets(shim)),
    ...layout.npmEntries.map((entry) =>
      join(shimDir, 'node_modules', ...layout.npmPackage, ...entry),
    ),
  ]
  for (const candidate of candidates) {
    const extension = extname(candidate).toLowerCase()
    const name = basename(candidate).toLowerCase()
    // the shim's own Node runtime is not the CLI
    if (name === 'node.exe' || name === 'node') continue
    if (!(await fileExists(candidate))) continue
    if (extension === '.exe') return native(context, candidate)
    if (JS_EXTENSIONS.has(extension)) return jsEntryProgram(context, candidate, shimDir)
  }
  return null
}

/** Turn an existing file into something spawnable, or null when it is not a program we can start */
async function programFromFile(
  context: Context,
  file: string,
): Promise<CliSubscriptionProgram | null> {
  const extension = extname(file).toLowerCase()
  if (context.platform === 'win32') {
    if (extension === '.exe') return native(context, file)
    if (extension === '.cmd' || extension === '.bat') return programBehindShim(context, file)
    if (JS_EXTENSIONS.has(extension)) return jsEntryProgram(context, file, undefined)
    // npm also writes a `.ps1` and an extension-less sh shim next to the `.cmd` one
    const sibling = join(dirname(file), `${basename(file, extname(file))}.cmd`)
    if ((extension === '.ps1' || extension === '') && (await fileExists(sibling))) {
      return programBehindShim(context, sibling)
    }
    return null
  }
  return native(context, file)
}

async function programInDir(
  context: Context,
  dir: string,
  name: string,
): Promise<CliSubscriptionProgram | null> {
  if (context.platform === 'win32') {
    for (const extension of ['.exe', '.cmd']) {
      const candidate = join(dir, `${name}${extension}`)
      if (!(await fileExists(candidate))) continue
      const program = await programFromFile(context, candidate)
      if (program) return program
    }
    return null
  }
  const candidate = join(dir, name)
  if (!(await fileExists(candidate))) return null
  try {
    await access(candidate, constants.X_OK)
  } catch {
    return null
  }
  return programFromFile(context, candidate)
}

/** nvm installs under `~/.nvm/versions/node/vX.Y.Z`; newest first */
function compareNvmVersionDirsNewestFirst(a: string, b: string): number {
  const parts = (name: string): number[] => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(name.trim())
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [-1, -1, -1]
  }
  const pa = parts(a)
  const pb = parts(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pb[i]! - pa[i]!
  }
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * The bin directory of a global npm prefix the user moved (`npm config set
 * prefix`, `NPM_CONFIG_PREFIX`), which PATH may not list for a GUI app.
 */
async function npmPrefixDirs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): Promise<string[]> {
  const values = [env.npm_config_prefix, env.NPM_CONFIG_PREFIX]
  if (home) {
    const npmrc = await readFile(join(home, '.npmrc'), 'utf8').catch(() => '')
    for (const line of npmrc.split(/\r?\n/)) {
      const match = /^\s*prefix\s*=\s*(.*)$/.exec(line)
      if (match) values.push(match[1])
    }
  }
  const dirs: string[] = []
  for (const value of values) {
    const prefix = expandHome(cleanCliPath(value), home)
    if (!isFullDir(prefix)) continue
    const dir = platform === 'win32' ? prefix : join(prefix, 'bin')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

/** Where the vendor installers put the CLIs, on every platform */
function vendorDirs(context: Context, home: string): string[] {
  const { env, provider, platform } = context
  const dirs: string[] = []
  if (provider === 'grok-build') {
    // the managed install: `$GROK_HOME/bin/grok`, `~/.grok/bin/grok` by default
    const grokHome = cleanCliPath(env.GROK_HOME)
    if (grokHome && isFullDir(grokHome)) dirs.push(join(grokHome, 'bin'))
    if (home) dirs.push(join(home, '.grok', 'bin'))
  }
  if (provider === 'antigravity' && platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? env.LocalAppData
    if (localAppData) dirs.push(join(localAppData, 'agy', 'bin'))
  }
  if (provider === 'antigravity' && home) dirs.push(join(home, '.agy', 'bin'))
  if (provider === 'claude-code' && home) dirs.push(join(home, '.claude', 'local'))
  return dirs
}

/** POSIX directories a GUI app's PATH usually misses */
async function commonUnixBinDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string[]> {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
  if (home) {
    const dataHome = cleanCliPath(env.XDG_DATA_HOME) || join(home, '.local', 'share')
    const pnpmHome =
      cleanCliPath(env.PNPM_HOME) ||
      (platform === 'darwin' ? join(home, 'Library', 'pnpm') : join(dataHome, 'pnpm'))
    dirs.push(
      join(home, '.local', 'bin'),
      join(home, '.npm-global', 'bin'),
      join(home, '.volta', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, '.yarn', 'bin'),
      join(home, '.asdf', 'shims'),
      join(dataHome, 'mise', 'shims'),
      pnpmHome,
      ...(await npmPrefixDirs(env, platform, home)),
    )
    const nvmRoot = join(home, '.nvm', 'versions', 'node')
    const versions = await readdir(nvmRoot).catch(() => [] as string[])
    for (const version of versions.sort(compareNvmVersionDirsNewestFirst)) {
      dirs.push(join(nvmRoot, version, 'bin'))
    }
  }
  return dirs
}

/** Places a CLI can be on Windows without being on the PATH the app inherited */
async function windowsFallbackDirs(context: Context, home: string): Promise<string[]> {
  const { env, provider } = context
  const appData = env.APPDATA ?? (home ? join(home, 'AppData', 'Roaming') : undefined)
  const localAppData = env.LOCALAPPDATA ?? env.LocalAppData
  const dirs: string[] = []
  // where the Claude native installer (`claude install`) puts claude.exe
  if (provider === 'claude-code' && home) dirs.push(join(home, '.local', 'bin'))
  if (appData) dirs.push(join(appData, 'npm'))
  dirs.push(...(await npmPrefixDirs(env, 'win32', home)))
  if (localAppData) dirs.push(join(localAppData, 'Microsoft', 'WinGet', 'Links'))
  return dirs
}

async function searchDirs(context: Context, commonDirs?: string[]): Promise<string[]> {
  const { env, platform } = context
  const home = homeOf(env, platform)
  const dirs = [...pathDirs(env, platform), ...vendorDirs(context, home)]
  if (commonDirs) dirs.push(...commonDirs)
  else if (platform === 'win32') dirs.push(...(await windowsFallbackDirs(context, home)))
  else dirs.push(...(await commonUnixBinDirs(home, env, platform)))
  return dirs
}

async function searchByName(
  context: Context,
  names: string[],
  commonDirs?: string[],
): Promise<CliSubscriptionProgram | null> {
  const dirs = await searchDirs(context, commonDirs)
  const seen = new Set<string>()
  for (const dir of dirs) {
    const key = context.platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    for (const name of names) {
      const program = await programInDir(context, dir, name)
      if (program) return program
    }
  }
  return null
}

/**
 * The CLI of `provider` as a directly spawnable program, or null when none is
 * installed. Order: the configured path (an executable, its directory, an npm
 * shim or a bare command name), then PATH, the vendor installers' folders and
 * the usual package-manager folders. A configured path that no longer exists
 * falls back to the automatic lookup.
 */
export async function locateCliProgram(
  provider: CliSubscriptionProviderId,
  options: CliLocateOptions = {},
): Promise<CliSubscriptionProgram | null> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const context: Context = { provider, layout: LAYOUTS[provider], env, platform }
  const configured = expandHome(cleanCliPath(options.configuredPath), homeOf(env, platform))
  if (configured) {
    if (isAbsolute(configured) || /[\\/]/.test(configured)) {
      const absolute = resolve(configured)
      let program: CliSubscriptionProgram | null = null
      if (await isDirectory(absolute)) {
        for (const name of context.layout.names) {
          program = await programInDir(context, absolute, name)
          if (program) break
        }
      } else if (await fileExists(absolute)) {
        program = await programFromFile(context, await realpathOr(absolute, platform))
      }
      if (program) return program
    } else {
      const bare = /\.(exe|cmd|bat)$/i.test(configured)
        ? configured.slice(0, -extname(configured).length)
        : configured
      const program = await searchByName(context, [bare], options.commonDirs)
      if (program) return program
    }
  }
  return searchByName(context, context.layout.names, options.commonDirs)
}

/** POSIX keeps the link (its directory may matter to the CLI); Windows needs the real file for shims */
async function realpathOr(path: string, platform: NodeJS.Platform): Promise<string> {
  if (platform !== 'win32') return path
  return realpath(path).catch(() => path)
}

/** `locateCliProgram`, with a missing program reported as a not-installed error */
export async function resolveCliProgram(
  provider: CliSubscriptionProviderId,
  options: CliLocateOptions = {},
): Promise<CliSubscriptionProgram> {
  const program = await locateCliProgram(provider, options)
  if (program) return program
  throw notInstalledError(provider)
}
