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
 *   install folder, AppArmor profile, MIME file, template and command names
 *   pointed at Octavo. The command is /usr/bin/octavo; /usr/bin/genoffice, its
 *   name before, stays only where an earlier version had made it.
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
    .split('/usr/bin/genoffice')
    .join('/usr/bin/octavo')
    .split('resources/cli/genoffice')
    .join('resources/cli/octavo')
    .split('GenOffice Document.docx')
    .join('Octavo Document.docx')
    .split('GenOffice Spreadsheet.xlsx')
    .join('Octavo Spreadsheet.xlsx')
    .split('GenOffice Presentation.pptx')
    .join('Octavo Presentation.pptx')
}

/**
 * EliteOffice becoming Octavo. The app that installs the update restarts itself
 * from /opt/EliteOffice, and agents' settings may name the program there, so
 * those paths lead to the new folder. The `genoffice` command of an earlier
 * version keeps working: dpkg has removed its link by now, rpm removes it later
 * if it still points at the old folder.
 */
function takeOverOldInstall(text) {
  const app = 'app="/opt/Octavo"\n'
  const launcher = 'launcher="$app/resources/cli/octavo"\n'
  if (!text.includes(app) || !text.includes(launcher))
    throw new Error('linux-after-install.sh changed: update takeOverOldInstall')
  return text
    .replace(
      app,
      `${app}case "$(dpkg-query -W -f='\${db:Status-Status}' eliteoffice 2>/dev/null)" in
  installed|config-files|half-installed) replaced=1 ;;
  *) replaced= ;;
esac
if [ -n "$replaced" ] && [ ! -e /opt/EliteOffice ]; then
  ln -sfn "$app" /opt/EliteOffice && ln -sfn octavo "$app/eliteoffice" || true
fi
`,
    )
    .replace(
      launcher,
      `old_command=/usr/bin/genoffice
case "$(readlink "$old_command" 2>/dev/null)" in
  /opt/Octavo/*|/opt/EliteOffice/*) old_ours=1 ;;
  *) old_ours= ;;
esac
if [ -n "$old_ours" ] || { [ -n "$replaced" ] && [ ! -e "$old_command" ] && [ ! -L "$old_command" ]; }; then
  ln -sfn "$app/resources/cli/genoffice" "$old_command" || true
fi
${launcher}`,
    )
}

/** The links takeOverOldInstall made go with the package */
function dropOldLinks(text) {
  const start = 'profile="/etc/apparmor.d/octavo"\n'
  if (!text.includes(start))
    throw new Error('linux-after-remove.sh changed: update dropOldLinks')
  return text.replace(
    start,
    `if [ "$(readlink /opt/EliteOffice 2>/dev/null)" = /opt/Octavo ]; then
  rm -f /opt/EliteOffice /opt/Octavo/eliteoffice
  rmdir /opt/Octavo 2>/dev/null || true
fi
case "$(readlink /usr/bin/genoffice 2>/dev/null)" in
  /opt/Octavo/*) rm -f /usr/bin/genoffice ;;
esac
${start}`,
  )
}

function generatedScript(buildDir, name, adjust) {
  const outDir = join(tmpdir(), 'octavo-linux-scripts')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, name)
  writeFileSync(out, adjust(octavoLinuxScript(readFileSync(join(buildDir, name), 'utf-8'))), {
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
  const afterInstall = generatedScript(buildDir, 'linux-after-install.sh', takeOverOldInstall)
  const afterRemove = generatedScript(buildDir, 'linux-after-remove.sh', dropOldLinks)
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
