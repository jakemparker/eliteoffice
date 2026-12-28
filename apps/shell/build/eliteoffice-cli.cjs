/**
 * EliteOffice: packaged CLI launchers, generated from upstream's at build time.
 *
 * The `genoffice` command shipped in Resources/cli runs the bundled CLI on the
 * app binary (ELECTRON_RUN_AS_NODE). Upstream's launchers look for that binary
 * under GenOffice's names (`MacOS/GenOffice`, `GenOffice.exe`, `genoffice`).
 * EliteOffice's Linux package executable is `eliteoffice`, and mac/win take the
 * binary name from productName (`EliteOffice` / `EliteOffice.exe`), so the
 * shipped launchers miss the bundled runtime and fall back to a system `node`.
 *
 * The generated copies keep upstream's files unchanged, so weekly merges still
 * pick up launcher fixes; only the app-binary names move to EliteOffice's.
 */
const { chmodSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

/** Upstream launcher text with the packaged app binary pointed at EliteOffice */
function eliteofficeCliLauncher(text) {
  return text
    .split('MacOS/GenOffice')
    .join('MacOS/EliteOffice')
    .split('GenOffice.exe')
    .join('EliteOffice.exe')
    .split('../../genoffice')
    .join('../../eliteoffice')
}

function generatedLaunchers(cliBinDir) {
  const outDir = join(tmpdir(), 'eliteoffice-cli-launchers')
  mkdirSync(outDir, { recursive: true })
  const posix = join(outDir, 'genoffice')
  const cmd = join(outDir, 'genoffice.cmd')
  writeFileSync(posix, eliteofficeCliLauncher(readFileSync(join(cliBinDir, 'genoffice'), 'utf-8')), {
    mode: 0o755,
  })
  chmodSync(posix, 0o755)
  writeFileSync(cmd, eliteofficeCliLauncher(readFileSync(join(cliBinDir, 'genoffice.cmd'), 'utf-8')))
  return { posix, cmd }
}

function rewriteCliLaunchers(entries, generated) {
  if (!Array.isArray(entries)) return
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.to === 'cli/genoffice') entry.from = generated.posix
    if (entry.to === 'cli/genoffice.cmd') entry.from = generated.cmd
  }
}

/** Point every extraResources CLI launcher at the EliteOffice copies */
function applyEliteOfficeCli(config, cliBinDir) {
  const generated = generatedLaunchers(cliBinDir)
  rewriteCliLaunchers(config.extraResources, generated)
  rewriteCliLaunchers(config.mac?.extraResources, generated)
  rewriteCliLaunchers(config.win?.extraResources, generated)
  rewriteCliLaunchers(config.linux?.extraResources, generated)
  return generated
}

module.exports = { applyEliteOfficeCli, eliteofficeCliLauncher, generatedLaunchers }
