/**
 * EliteOffice: Linux package identity, applied on top of upstream's
 * electron-builder config so an EliteOffice deb/rpm/AppImage installs beside
 * GenOffice instead of replacing or colliding with it.
 *
 * - package name and launcher `eliteoffice` (upstream: `genoffice`), installed
 *   under /opt/EliteOffice (electron-builder derives the folder from
 *   productName);
 * - artifacts named eliteoffice_<v>_<arch>.deb / eliteoffice-<v>.<arch>.rpm;
 * - upstream's post-install/remove scripts, generated at build time with their
 *   install folder, AppArmor profile, MIME file and template names pointed at
 *   EliteOffice. The `genoffice` command-line link is left as upstream's (the
 *   bundled CLI is still called genoffice; the script only creates it when
 *   /usr/bin/genoffice is free).
 *
 * The scripts are rebuilt from upstream's files on every build, so upstream
 * fixes to them flow in with the weekly merge.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const MAINTAINER = 'EliteOffice <jakemparker@users.noreply.github.com>'

/** Upstream script text with the package's own paths and names moved to EliteOffice */
function eliteofficeLinuxScript(text) {
  return text
    .split('/opt/GenOffice')
    .join('/opt/EliteOffice')
    .split('/etc/apparmor.d/genoffice')
    .join('/etc/apparmor.d/eliteoffice')
    .split('/usr/share/mime/packages/genoffice.xml')
    .join('/usr/share/mime/packages/eliteoffice.xml')
    .split('GenOffice Document.docx')
    .join('EliteOffice Document.docx')
    .split('GenOffice Spreadsheet.xlsx')
    .join('EliteOffice Spreadsheet.xlsx')
    .split('GenOffice Presentation.pptx')
    .join('EliteOffice Presentation.pptx')
}

function generatedScript(buildDir, name) {
  const outDir = join(tmpdir(), 'eliteoffice-linux-scripts')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, name)
  writeFileSync(out, eliteofficeLinuxScript(readFileSync(join(buildDir, name), 'utf-8')), {
    mode: 0o755,
  })
  return out
}

/** Rewrite the linux/deb/rpm blocks of `config` in place */
function applyEliteOfficeLinux(config, buildDir) {
  if (config.linux) {
    config.linux.executableName = 'eliteoffice'
    config.linux.maintainer = MAINTAINER
    config.linux.vendor = MAINTAINER
  }
  const afterInstall = generatedScript(buildDir, 'linux-after-install.sh')
  const afterRemove = generatedScript(buildDir, 'linux-after-remove.sh')
  if (config.deb) {
    Object.assign(config.deb, {
      packageName: 'eliteoffice',
      artifactName: 'eliteoffice_${version}_${arch}.deb',
      afterInstall,
      afterRemove,
    })
  }
  if (config.rpm) {
    Object.assign(config.rpm, {
      packageName: 'eliteoffice',
      artifactName: 'eliteoffice-${version}.${arch}.rpm',
      afterInstall,
      afterRemove,
    })
  }
}

module.exports = { applyEliteOfficeLinux, eliteofficeLinuxScript }
