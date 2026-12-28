/**
 * Octavo: Linux package identity, applied on top of upstream's
 * electron-builder config so an Octavo deb/rpm/AppImage installs beside
 * GenOffice instead of replacing or colliding with it.
 *
 * - package name and launcher `octavo` (upstream: `genoffice`), installed
 *   under /opt/Octavo (electron-builder derives the folder from
 *   productName);
 * - artifacts named octavo_<v>_<arch>.deb / octavo-<v>.<arch>.rpm;
 * - upstream's post-install/remove scripts, generated at build time with their
 *   install folder, AppArmor profile, MIME file and template names pointed at
 *   Octavo. The `genoffice` command-line link is left as upstream's (the
 *   bundled CLI is still called genoffice; the script only creates it when
 *   /usr/bin/genoffice is free).
 *
 * The scripts are rebuilt from upstream's files on every build, so upstream
 * fixes to them flow in with the weekly merge.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const REPO_URL = 'https://github.com/jakemparker/octavo'
const MAINTAINER = 'Octavo <jakemparker@users.noreply.github.com>'

/** Upstream script text with the package's own paths and names moved to Octavo */
function octavoLinuxScript(text) {
  return text
    .split('/opt/GenOffice')
    .join('/opt/Octavo')
    .split('/etc/apparmor.d/genoffice')
    .join('/etc/apparmor.d/octavo')
    .split('/usr/share/mime/packages/genoffice.xml')
    .join('/usr/share/mime/packages/octavo.xml')
    .split('GenOffice Document.docx')
    .join('Octavo Document.docx')
    .split('GenOffice Spreadsheet.xlsx')
    .join('Octavo Spreadsheet.xlsx')
    .split('GenOffice Presentation.pptx')
    .join('Octavo Presentation.pptx')
}

function generatedScript(buildDir, name) {
  const outDir = join(tmpdir(), 'octavo-linux-scripts')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, name)
  writeFileSync(out, octavoLinuxScript(readFileSync(join(buildDir, name), 'utf-8')), {
    mode: 0o755,
  })
  return out
}

/**
 * The package was called `eliteoffice` before the rename: installing this one
 * takes that one away, so an update does not leave two copies behind.
 */
function replacesOldPackage(target) {
  const old = 'eliteoffice'
  // fpm writes an rpm's --replaces as Obsoletes, which already removes it
  return target === 'deb'
    ? ['--replaces', old, '--conflicts', old, '--provides', old]
    : ['--replaces', old]
}

/** Rewrite the linux/deb/rpm blocks of `config` in place */
function applyOctavoLinux(config, buildDir) {
  if (config.linux) {
    config.linux.executableName = 'octavo'
    config.linux.maintainer = MAINTAINER
    config.linux.vendor = MAINTAINER
  }
  // AppImage managers (AppImageUpdate, AppManager…) read these: upstream's
  // would offer GenOffice as the update for an Octavo AppImage
  const appImageEntry = config.appImage?.desktop?.entry
  if (appImageEntry) {
    for (const key of ['X-AppImage-Homepage', 'X-AppImage-UpdateURL']) {
      if (appImageEntry[key]) appImageEntry[key] = REPO_URL
    }
  }
  const afterInstall = generatedScript(buildDir, 'linux-after-install.sh')
  const afterRemove = generatedScript(buildDir, 'linux-after-remove.sh')
  if (config.deb) {
    Object.assign(config.deb, {
      packageName: 'octavo',
      artifactName: 'octavo_${version}_${arch}.deb',
      afterInstall,
      afterRemove,
      fpm: [...(config.deb.fpm ?? []), ...replacesOldPackage('deb')],
    })
  }
  if (config.rpm) {
    Object.assign(config.rpm, {
      packageName: 'octavo',
      artifactName: 'octavo-${version}.${arch}.rpm',
      afterInstall,
      afterRemove,
      fpm: [...(config.rpm.fpm ?? []), ...replacesOldPackage('rpm')],
    })
  }
}

module.exports = { applyOctavoLinux, octavoLinuxScript }
