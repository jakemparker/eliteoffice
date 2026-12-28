/**
 * Octavo: the command line's launchers, generated from upstream's at build time.
 *
 * - `octavo` is the command; `genoffice`, its name before, ships beside it so
 *   links and assistants set up earlier keep working.
 * - upstream's launchers run the CLI on the app's own program and look for it
 *   under GenOffice's names (`MacOS/GenOffice`, `GenOffice.exe`, `genoffice`);
 *   missing it, they need a `node` on the machine. They are pointed at Octavo's.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

/** What upstream's launchers call the app's program, and what Octavo's is called */
const PROGRAMS = {
  genoffice: [
    ['MacOS/GenOffice"', 'MacOS/Octavo"'],
    ['../../GenOffice.exe', '../../Octavo.exe'],
    ['../../genoffice"', '../../octavo"'],
  ],
  'genoffice.cmd': [['..\\..\\GenOffice.exe', '..\\..\\Octavo.exe']],
}

/** Upstream's launcher (`genoffice` or `genoffice.cmd`) starting Octavo's program */
function octavoLauncher(name, text) {
  return PROGRAMS[name].reduce((out, [from, to]) => {
    if (!out.includes(from)) throw new Error(`${name} changed: update octavo-cli.cjs (${from})`)
    return out.split(from).join(to)
  }, text)
}

/** Ship each launcher of `config` pointed at Octavo's program, under both names */
function applyOctavoCli(config, cliBinDir) {
  const outDir = join(tmpdir(), 'octavo-cli-launchers')
  mkdirSync(outDir, { recursive: true })
  for (const name of Object.keys(PROGRAMS)) {
    const entry = config.extraResources.find((e) => e.to === `cli/${name}`)
    if (!entry) throw new Error(`electron-builder.cjs changed: no cli/${name}`)
    const out = join(outDir, name)
    writeFileSync(out, octavoLauncher(name, readFileSync(join(cliBinDir, name), 'utf-8')), {
      mode: 0o755,
    })
    entry.from = out
    config.extraResources.push({ from: out, to: `cli/${name.replace('genoffice', 'octavo')}` })
  }
}

module.exports = { applyOctavoCli, octavoLauncher }
