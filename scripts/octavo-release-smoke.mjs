/**
 * Octavo: open the packaged app the way a user would, away from the user's own
 * data, and check that Docs, Sheets and Slides each come up.
 *
 *   node octavo-release-smoke.mjs <Octavo.app> <empty folder> <version> <build checkout>
 *
 * A packaged app ignores GENOFFICE_USER_DATA, so the whole home folder is a
 * temporary one; the keychain is a stand-in and the network is off.
 */
import { createRequire } from 'node:module'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

const [app, base, version, checkout] = process.argv.slice(2)
const { _electron } = createRequire(join(checkout, 'package.json'))('playwright')

const EDITORS = [
  ['Docs', '/docs/', 'References'],
  ['Sheets', '/sheets/', 'Formulas'],
  ['Slides', '/slides/', 'Transitions'],
]

async function until(check, what, ms = 40_000) {
  const end = Date.now() + ms
  for (;;) {
    const found = await check().catch(() => null)
    if (found) return found
    if (Date.now() > end) throw new Error(`${what} did not happen within ${ms / 1000} seconds`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

async function openEditor([name, address, tab]) {
  const home = join(base, name)
  mkdirSync(join(home, 'Library/Application Support'), { recursive: true })
  mkdirSync(join(home, 'tmp'), { recursive: true })
  const running = await _electron.launch({
    executablePath: join(app, 'Contents/MacOS/Octavo'),
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: join(home, 'tmp'),
      HOME: home,
      CFFIXED_USER_HOME: home,
      LANG: 'en_US.UTF-8',
    },
    args: [
      '--lang=en-US',
      '--use-mock-keychain',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
    timeout: 60_000,
  })
  try {
    const info = await running.evaluate(({ app: main }) => ({
      version: main.getVersion(),
      userData: main.getPath('userData'),
      packaged: main.isPackaged,
    }))
    if (!realpathSync(info.userData).startsWith(`${realpathSync(home)}/`))
      throw new Error('the test copy is not using its own settings folder')
    if (!info.packaged || info.version !== version)
      throw new Error(`the app says it is ${info.version}, not ${version}`)
    const errors = []
    const watch = (page) => page.on('pageerror', (error) => errors.push(String(error)))
    running.context().pages().forEach(watch)
    running.context().on('page', watch)
    const start = await running.firstWindow({ timeout: 40_000 })
    const tile = start.getByText(`AI ${name}`, { exact: true }).first()
    const skip = start.getByText('Skip', { exact: true }).first()
    await tile.waitFor({ timeout: 40_000 })
    if (await skip.isVisible().catch(() => false)) await skip.click()
    await tile.click({ timeout: 20_000 })
    await until(async () => {
      for (const page of running.context().pages()) {
        if (!page.url().includes(address)) continue
        if ((await page.locator('body').innerText()).includes(tab)) return true
      }
      return false
    }, `${name} opening`)
    // late errors show up just after the first paint
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    if (errors.length) throw new Error(`${name} reported: ${errors[0]}`)
    console.log(`${name} opened`)
  } finally {
    await running.close()
  }
}

for (const editor of EDITORS) await openEditor(editor)
