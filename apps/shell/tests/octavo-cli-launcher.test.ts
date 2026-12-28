import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const { applyOctavoCli } = createRequire(import.meta.url)('../build/octavo-cli.cjs') as {
  applyOctavoCli: (
    config: { extraResources: Array<{ from: string; to: string }> },
    dir: string,
  ) => void
}
const CLI_BIN = resolve(import.meta.dirname, '../../../packages/cli/bin')
const config = {
  extraResources: ['genoffice', 'genoffice.cmd'].map((n) => ({
    from: join(CLI_BIN, n),
    to: `cli/${n}`,
  })),
}
applyOctavoCli(config, CLI_BIN)
const shipped = (to: string) =>
  readFileSync(config.extraResources.find((e) => e.to === to)!.from, 'utf-8')

describe('packaged command-line launchers', () => {
  it('starts Octavo’s program on Windows', () => {
    for (const name of ['cli/octavo.cmd', 'cli/genoffice.cmd'])
      expect(shipped(name)).toContain('"%~dp0..\\..\\Octavo.exe" "%~dp0genoffice.cjs"')
  })

  it.skipIf(process.platform === 'win32').each([
    ['macOS', 'Octavo.app/Contents/Resources/cli', 'Octavo.app/Contents/MacOS/Octavo'],
    ['Linux', 'opt/Octavo/resources/cli', 'opt/Octavo/octavo'],
  ])('runs on the app itself, without Node, on %s', (_os, cli, program) => {
    const root = mkdtempSync(join(tmpdir(), 'octavo-cli-'))
    try {
      mkdirSync(join(root, cli), { recursive: true })
      mkdirSync(dirname(join(root, program)), { recursive: true })
      writeFileSync(join(root, program), '#!/bin/sh\necho "node=$ELECTRON_RUN_AS_NODE $2"\n', {
        mode: 0o755,
      })
      const tools = join(root, 'tools')
      mkdirSync(tools)
      for (const t of ['readlink', 'dirname']) symlinkSync(`/usr/bin/${t}`, join(tools, t))
      for (const name of ['octavo', 'genoffice']) {
        writeFileSync(join(root, cli, name), shipped(`cli/${name}`), { mode: 0o755 })
        const link = join(root, name)
        symlinkSync(join(root, cli, name), link)
        const run = spawnSync(link, ['--version'], { encoding: 'utf-8', env: { PATH: tools } })
        expect(run.stdout, run.stderr).toBe('node=1 --version\n')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
