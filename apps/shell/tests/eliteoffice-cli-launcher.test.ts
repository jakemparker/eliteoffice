import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const SHELL_DIR = resolve(import.meta.dirname, '..')
const CLI_BIN = resolve(SHELL_DIR, '../../packages/cli/bin')
const { applyEliteOfficeCli, eliteofficeCliLauncher, generatedLaunchers } =
  require('../build/eliteoffice-cli.cjs') as {
    applyEliteOfficeCli: (
      config: { extraResources: Array<{ from: string; to: string }> },
      cliBinDir: string,
    ) => { posix: string; cmd: string }
    eliteofficeCliLauncher: (text: string) => string
    generatedLaunchers: (cliBinDir: string) => { posix: string; cmd: string }
  }

/** PATH with the launcher's helpers, and without a system node to fall back to. */
function pathWithoutNode(root: string): string {
  const bin = join(root, 'stub-bin')
  mkdirSync(bin, { recursive: true })
  for (const tool of ['readlink', 'dirname']) {
    const dest = join(bin, tool)
    if (!existsSync(dest)) symlinkSync(`/usr/bin/${tool}`, dest)
  }
  return bin
}

function writeDummyApp(path: string): void {
  writeFileSync(
    path,
    '#!/bin/sh\nprintf "ran-as-node=%s\\n" "$ELECTRON_RUN_AS_NODE"\nprintf "script=%s\\n" "$1"\nprintf "arg=%s\\n" "$2"\n',
  )
  chmodSync(path, 0o755)
}

function runLauncher(launcher: string, root: string, args: string[] = ['--version']) {
  return spawnSync(launcher, args, {
    encoding: 'utf-8',
    env: { PATH: pathWithoutNode(root), ELECTRON_RUN_AS_NODE: '' },
  })
}

describe('EliteOffice packaged CLI launchers', () => {
  it('leaves upstream launcher sources on GenOffice binary names', () => {
    const posix = readFileSync(join(CLI_BIN, 'genoffice'), 'utf-8')
    const cmd = readFileSync(join(CLI_BIN, 'genoffice.cmd'), 'utf-8')
    expect(posix).toContain('MacOS/GenOffice')
    expect(posix).toContain('../../genoffice')
    expect(cmd).toContain('GenOffice.exe')
  })

  it('rewrites only the packaged app binary names', () => {
    const posix = eliteofficeCliLauncher(readFileSync(join(CLI_BIN, 'genoffice'), 'utf-8'))
    const cmd = eliteofficeCliLauncher(readFileSync(join(CLI_BIN, 'genoffice.cmd'), 'utf-8'))
    expect(posix).toContain('MacOS/EliteOffice')
    expect(posix).toContain('../../eliteoffice')
    expect(posix).toContain('../../EliteOffice.exe')
    expect(posix).toContain('genoffice.cjs')
    expect(posix).not.toContain('MacOS/GenOffice')
    expect(posix).not.toMatch(/\.\.\/\.\.\/genoffice(?!\.)/)
    expect(cmd).toContain('EliteOffice.exe')
    expect(cmd).not.toContain('GenOffice.exe')
  })

  it('points electron-builder extraResources at the generated launchers', () => {
    const config = {
      extraResources: [
        { from: '../../packages/cli/bin/genoffice', to: 'cli/genoffice' },
        { from: '../../packages/cli/bin/genoffice.cmd', to: 'cli/genoffice.cmd' },
        { from: '../../packages/cli/dist/genoffice.cjs', to: 'cli/genoffice.cjs' },
      ],
    }
    const generated = applyEliteOfficeCli(config, CLI_BIN)
    expect(config.extraResources[0].from).toBe(generated.posix)
    expect(config.extraResources[1].from).toBe(generated.cmd)
    expect(config.extraResources[2].from).toBe('../../packages/cli/dist/genoffice.cjs')
    expect(readFileSync(generated.posix, 'utf-8')).toContain('../../eliteoffice')
  })

  it.skipIf(process.platform === 'win32')(
    'runs the Linux CLI on the eliteoffice binary with no system node',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'eliteoffice-cli-linux-'))
      const app = join(root, 'opt', 'EliteOffice')
      mkdirSync(join(app, 'resources', 'cli'), { recursive: true })
      writeDummyApp(join(app, 'eliteoffice'))
      writeFileSync(join(app, 'resources', 'cli', 'genoffice.cjs'), '')
      const generated = generatedLaunchers(CLI_BIN)
      const launcher = join(app, 'resources', 'cli', 'genoffice')
      writeFileSync(launcher, readFileSync(generated.posix))
      chmodSync(launcher, 0o755)

      const direct = runLauncher(launcher, root)
      expect(direct.status, direct.stderr).toBe(0)
      expect(direct.stdout).toContain('ran-as-node=1')
      expect(direct.stdout).toContain(`script=${join(app, 'resources', 'cli', 'genoffice.cjs')}`)
      expect(direct.stdout).toContain('arg=--version')

      const linkDir = join(root, 'local-bin')
      mkdirSync(linkDir)
      const link = join(linkDir, 'genoffice')
      symlinkSync(launcher, link)
      const linked = runLauncher(link, root)
      expect(linked.status, linked.stderr).toBe(0)
      expect(linked.stdout).toContain('ran-as-node=1')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'runs the macOS CLI on Contents/MacOS/EliteOffice with no system node',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'eliteoffice-cli-mac-'))
      const contents = join(root, 'EliteOffice.app', 'Contents')
      mkdirSync(join(contents, 'Resources', 'cli'), { recursive: true })
      mkdirSync(join(contents, 'MacOS'), { recursive: true })
      writeDummyApp(join(contents, 'MacOS', 'EliteOffice'))
      writeFileSync(join(contents, 'Resources', 'cli', 'genoffice.cjs'), '')
      const generated = generatedLaunchers(CLI_BIN)
      const launcher = join(contents, 'Resources', 'cli', 'genoffice')
      writeFileSync(launcher, readFileSync(generated.posix))
      chmodSync(launcher, 0o755)

      const result = runLauncher(launcher, root)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('ran-as-node=1')
      expect(result.stdout).toContain(
        `script=${join(contents, 'Resources', 'cli', 'genoffice.cjs')}`,
      )
    },
  )

  it.skipIf(process.platform === 'win32')(
    'does not start a leftover GenOffice Linux binary when eliteoffice is present',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'eliteoffice-cli-linux-pref-'))
      const app = join(root, 'opt', 'EliteOffice')
      mkdirSync(join(app, 'resources', 'cli'), { recursive: true })
      writeDummyApp(join(app, 'eliteoffice'))
      writeFileSync(join(app, 'genoffice'), '#!/bin/sh\necho started-genoffice\n')
      chmodSync(join(app, 'genoffice'), 0o755)
      writeFileSync(join(app, 'resources', 'cli', 'genoffice.cjs'), '')
      const generated = generatedLaunchers(CLI_BIN)
      const launcher = join(app, 'resources', 'cli', 'genoffice')
      writeFileSync(launcher, readFileSync(generated.posix))
      chmodSync(launcher, 0o755)

      const result = runLauncher(launcher, root)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('ran-as-node=1')
      expect(result.stdout).not.toContain('started-genoffice')
    },
  )
})
