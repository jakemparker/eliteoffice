#!/usr/bin/env node
/**
 * Octavo: build, sign, check and publish a release on this Mac, for the times
 * GitHub has no Mac for release-mac.yml. See "Releases and auto-update" in
 * OCTAVO.md.
 *
 *   npm run release:mac              asks before anything is published
 *   npm run release:mac -- --practice    does everything except publish
 *
 * It builds the newest commit on GitHub's main in a temporary folder, takes the
 * Linux packages from GitHub's own run, and never touches this checkout.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const lib = require('./octavo-release-lib.cjs')
const { semverNewer } = require('./update-feed-utils.cjs')

const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'))
const { REPO, FEED_URL } = lib
const APP_ID = 'com.jakemparker.eliteoffice'
// Installed copies only accept an update signed with this one certificate.
const SIGNING = {
  dir: join(homedir(), '.eliteoffice-signing'),
  fingerprint: '2DD02BF858583B73277C27940622D317A1ED3FE6',
}
const FREE_SPACE_NEEDED = 12e9
const GITHUB_WAIT = 100 * 60_000

// rustup installs here, and not every terminal has it on its PATH
process.env.PATH = `${process.env.PATH}:${join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'bin')}`

/** A problem to tell the user about as it stands, without a stack trace. */
class Stop extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (text = '') => console.log(text)

/** Everything to undo, newest first; runs once, whichever way the command ends. */
const undo = []
const children = new Set()
let cleaned = false
let logs = null
function cleanUp() {
  if (cleaned) return
  cleaned = true
  for (const step of undo.reverse()) {
    try {
      step()
    } catch (error) {
      console.error(`Could not clean up: ${error.message}`)
    }
  }
}
// a crash must not leave the signing key behind either; every step is synchronous
process.on('exit', cleanUp)
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
]) {
  process.on(signal, () => {
    if (cleaned) return
    say('\nStopping and cleaning up...')
    for (const child of children) child.kill('SIGTERM')
    cleanUp()
    if (logs) rmSync(logs, { recursive: true, force: true })
    process.exit(code)
  })
}

/** Runs a quick command and returns its output; it must succeed. */
function read(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64e6, ...options })
  if (result.error) throw new Stop(`${command} could not start: ${result.error.message}`)
  if (result.status !== 0)
    throw new Stop(`${command} ${args[0] ?? ''} failed: ${(result.stderr || result.stdout).trim()}`)
  return result.stdout.trim()
}

const api = (path) => JSON.parse(read('gh', ['api', path]))

/** Runs a long command with its output in a log file. */
function run(log, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(log, { flags: 'a' })
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    child.stdout.pipe(out, { end: false })
    child.stderr.pipe(out, { end: false })
    out.on('error', (error) => {
      child.kill('SIGTERM')
      reject(new Stop(`The log could not be written: ${error.message}`))
    })
    child.on('error', reject)
    child.on('close', (code) => {
      children.delete(child)
      out.end()
      if (code === 0) resolve()
      else reject(new Stop(`${command} ${args.slice(0, 3).join(' ')} failed (see ${log})`))
    })
  })
}

async function step(title, work) {
  const from = Date.now()
  process.stdout.write(`${title}... `)
  try {
    const result = await work()
    const seconds = Math.round((Date.now() - from) / 1000)
    say(
      seconds < 60 ? `done (${seconds}s)` : `done (${Math.floor(seconds / 60)}m ${seconds % 60}s)`,
    )
    return result
  } catch (error) {
    say('failed')
    throw error
  }
}

async function hashes(path) {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  for await (const chunk of createReadStream(path)) {
    sha256.update(chunk)
    sha512.update(chunk)
  }
  return {
    sha256: sha256.digest('hex'),
    sha512: sha512.digest('base64'),
    size: statSync(path).size,
  }
}

function checkThisMac(signing) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Stop('This needs an Apple Silicon Mac.')
  for (const [tool, args] of [
    ['git', ['--version']],
    ['npm', ['--version']],
    ['cargo', ['--version']],
    ['gh', ['auth', 'status', '--hostname', 'github.com']],
  ])
    if (spawnSync(tool, args, { stdio: 'ignore' }).status !== 0)
      throw new Stop(
        tool === 'gh'
          ? 'GitHub is not signed in here. Run: gh auth login'
          : `${tool} is not installed.`,
      )
  const targets = read('rustup', ['target', 'list', '--installed']).split('\n')
  for (const target of ['aarch64-apple-darwin', 'x86_64-apple-darwin'])
    if (!targets.includes(target)) throw new Stop(`Run this first: rustup target add ${target}`)
  for (const file of ['cert.p12', 'p12-password.txt'])
    if (!existsSync(join(signing.dir, file)))
      throw new Stop(`The signing certificate is missing: ${join(signing.dir, file)}`)
  const disk = statfsSync(tmpdir())
  const free = disk.bavail * disk.bsize
  if (free < FREE_SPACE_NEEDED)
    throw new Stop(
      `Only ${Math.floor(free / 1e9)} GB is free on this Mac. The build needs ${FREE_SPACE_NEEDED / 1e9} GB for a while.`,
    )
}

/** The newest merged version and the release run that merging it started. */
function findRelease() {
  const sha = api(`repos/${REPO}/commits/main`).sha
  const runs = api(
    `repos/${REPO}/actions/workflows/release-mac.yml/runs?head_sha=${sha}&per_page=50`,
  ).workflow_runs
  const release = lib.pickRun(runs, sha)
  if (!release)
    throw new Stop(
      'GitHub has not started a release for the newest merged version. If it was merged just now, try again in a minute.',
    )
  read('git', ['fetch', '--quiet', `https://github.com/${REPO}.git`, sha], { cwd: ROOT })
  const base = JSON.parse(read('git', ['show', `${sha}:apps/shell/package.json`], { cwd: ROOT }))
  return {
    sha,
    runId: release.id,
    version: lib.releaseVersion(base.version, release.run_number),
  }
}

const latestVersion = () => api(`repos/${REPO}/releases/latest`).tag_name.replace(/^v/, '')

/** Includes drafts, which only the full list shows. */
const releaseFor = (version) =>
  api(`repos/${REPO}/releases?per_page=100`).find((r) => r.tag_name === `v${version}`)

function assertUnpublished(version) {
  const existing = releaseFor(version)
  if (existing?.draft)
    throw new Stop(
      `GitHub has an unfinished draft of ${version}. Delete it, then run this again: ${existing.html_url}`,
    )
  if (existing) throw new Stop(`Octavo ${version} is already published. There is nothing to do.`)
  const latest = latestVersion()
  if (!semverNewer(version, latest))
    throw new Stop(`Octavo ${latest} is already out and is newer than ${version}.`)
}

function githubState(runId) {
  const base = `repos/${REPO}/actions/runs/${runId}`
  return lib.runState(
    api(base),
    api(`${base}/jobs?per_page=100`).jobs,
    api(`${base}/artifacts?per_page=100`).artifacts,
  )
}

async function waitForGitHub(runId) {
  const end = Date.now() + GITHUB_WAIT
  let shown = ''
  let misses = 0
  for (;;) {
    let state
    try {
      state = githubState(runId)
      misses = 0
    } catch (error) {
      // a short network drop should not throw away a finished build
      if (++misses > 5) throw error
    }
    if (state && state.kind !== 'wait') return state
    if (state && state.message !== shown) {
      shown = state.message
      say(`${shown}. Waiting...`)
    }
    if (Date.now() > end)
      throw new Stop('GitHub is still working on this release. Try again later.')
    await sleep(30_000)
  }
}

/**
 * Loads the certificate into a keychain that exists only for this run. The
 * password goes to `security` on its input, never on a command line, where
 * other programs could see it, and nothing it prints is shown.
 */
function openKeychain(work, signing) {
  const keychain = join(work, 'octavo-sign.keychain-db')
  const own = randomBytes(24).toString('hex')
  const password = readFileSync(join(signing.dir, 'p12-password.txt'), 'utf8').replace(/\r?\n$/, '')
  const quote = (text) => `"${text.replace(/[\\"]/g, '\\$&')}"`
  const security = (...args) =>
    spawnSync('security', ['-i'], {
      input: `${args.map(quote).join(' ')}\n`,
      stdio: ['pipe', 'ignore', 'ignore'],
    })
  undo.push(() => {
    if (existsSync(keychain)) read('security', ['delete-keychain', keychain])
  })
  security('create-keychain', '-p', own, keychain)
  security('set-keychain-settings', keychain)
  security('unlock-keychain', '-p', own, keychain)
  security(
    'import',
    join(signing.dir, 'cert.p12'),
    '-k',
    keychain,
    '-P',
    password,
    '-T',
    '/usr/bin/codesign',
  )
  security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', own, keychain)
  const found = existsSync(keychain)
    ? spawnSync('security', ['find-identity', '-p', 'codesigning', keychain], { encoding: 'utf8' })
    : null
  if (!found?.stdout.includes(signing.fingerprint))
    throw new Stop(
      'The signing certificate did not load, or it is not the one installed copies trust.',
    )
  // codesign only finds identities in keychains on the search list
  const list = read('security', ['list-keychains', '-d', 'user'])
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  read('security', ['list-keychains', '-d', 'user', '-s', ...list, keychain])
  return keychain
}

async function build({ work, checkout, version, keychain, signing, log }) {
  const env = lib.buildEnv(process.env, ROOT)
  const npm = (...args) => run(log, 'npm', args, { cwd: checkout, env })
  await step('Installing what the build needs', () => npm('ci'))
  await step('Building Octavo', async () => {
    await npm('run', 'notices')
    await npm('run', 'build:all')
    await npm('run', 'native:build:universal', '-w', '@genoffice/sheets')
  })
  const shell = join(checkout, 'apps/shell')
  await step('Packaging and signing', () =>
    run(
      log,
      'npx',
      [
        '--no-install',
        'electron-builder',
        '--mac',
        '--publish',
        'never',
        `-c.extraMetadata.version=${version}`,
      ],
      {
        cwd: shell,
        env: {
          ...env,
          CSC_IDENTITY_AUTO_DISCOVERY: 'false',
          OCTAVO_SIGN_IDENTITY: signing.fingerprint,
          OCTAVO_SIGN_KEYCHAIN: keychain,
          GENOFFICE_UPDATE_URL: FEED_URL,
        },
      },
    ),
  )
  const out = join(work, 'files')
  mkdirSync(out)
  for (const name of lib.releaseFiles(version).mac)
    copyFileSync(join(shell, 'release', name), join(out, name))
  return out
}

function checkApp(app, version, signing) {
  read('codesign', ['--verify', '--deep', '--strict', app])
  const hash = signing.fingerprint.toLowerCase()
  // the rule an installed copy applies to an update, checked by macOS itself
  const rule = `identifier "${APP_ID}" and certificate root = H"${hash}"`
  if (spawnSync('codesign', ['--verify', '--strict', `-R=${rule}`, app]).status !== 0)
    throw new Stop(
      'Installed copies would refuse this app: it is not signed with their certificate.',
    )
  // and the rule this app will apply to the next one; for a self-signed
  // certificate codesign calls the same certificate either root or leaf
  const next =
    /designated => identifier "([^"]+)" and certificate (?:root|leaf) = H"(\w+)"\s*$/.exec(
      read('codesign', ['-d', '-r-', app]),
    )
  if (next?.[1] !== APP_ID || next[2] !== hash)
    throw new Stop('This app would refuse the next update.')
  const plist = (key) => read('plutil', ['-extract', key, 'raw', join(app, 'Contents/Info.plist')])
  if (plist('CFBundleShortVersionString') !== version || plist('CFBundleIdentifier') !== APP_ID)
    throw new Stop('The app has the wrong version or app ID.')
  const resources = join(app, 'Contents/Resources')
  if (!readFileSync(join(resources, 'app-update.yml'), 'utf8').includes(`url: ${FEED_URL}\n`))
    throw new Stop('The app would look for updates in the wrong place.')
  if (statSync(join(resources, 'Assets.car')).size === 0) throw new Stop('The app icon is missing.')
}

async function checkListing(folder, listing, version, names) {
  const packages = names.filter((name) => name !== listing)
  const actual = {}
  for (const name of names) {
    if (!existsSync(join(folder, name))) throw new Stop(`${name} was not built.`)
    actual[name] = await hashes(join(folder, name))
  }
  // the rpm is not updated by the app, so its listing leaves it out
  const listed = packages.filter((name) => !name.endsWith('.rpm'))
  const problems = lib.feedProblems(
    readFileSync(join(folder, listing), 'utf8'),
    version,
    listed,
    actual,
  )
  if (problems.length) throw new Stop(`${listing}: ${problems.join('; ')}`)
  return actual
}

/** Checks both ways the app reaches a Mac: the zip (updates) and the dmg (first install). */
async function checkMac({ work, checkout, files, version, signing, log }) {
  const names = lib.releaseFiles(version).mac
  const actual = await checkListing(files, 'latest-mac.yml', version, names)
  const unzipped = join(work, 'unzipped')
  mkdirSync(unzipped)
  await run(log, 'ditto', ['-xk', join(files, names[1]), unzipped])
  checkApp(join(unzipped, 'Octavo.app'), version, signing)
  rmSync(unzipped, { recursive: true, force: true })

  const attached = read('hdiutil', ['attach', '-nobrowse', '-readonly', join(files, names[0])])
  const mount = /\t(\/Volumes\/[^\n]+)$/m.exec(attached)?.[1]
  if (!mount) throw new Stop('The dmg did not open.')
  let open = true
  const detach = () => {
    if (!open) return
    read('hdiutil', ['detach', '-force', mount])
    open = false
  }
  undo.push(detach)
  const app = join(mount, 'Octavo.app')
  checkApp(app, version, signing)
  await run(log, process.execPath, [
    join(ROOT, 'scripts/octavo-release-smoke.mjs'),
    app,
    join(work, 'homes'),
    version,
    checkout,
  ])
  detach()
  return actual
}

async function addLinux({ work, files, runId, version, log }) {
  const folder = join(work, 'linux')
  mkdirSync(folder)
  await run(log, 'gh', [
    'run',
    'download',
    String(runId),
    '-R',
    REPO,
    '-n',
    'octavo-linux',
    '-D',
    folder,
  ])
  const names = lib.releaseFiles(version).linux
  const actual = await checkListing(folder, 'latest-linux.yml', version, names)
  for (const name of names) copyFileSync(join(folder, name), join(files, name))
  return actual
}

/** What GitHub's tests say about this commit, for the question before publishing. */
function testsState(sha) {
  const ci = api(`repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=20`)
    .workflow_runs.filter((r) => r.event === 'push')
    .sort((a, b) => b.run_number - a.run_number)[0]
  if (!ci) return 'not started'
  if (ci.status !== 'completed') return 'still running'
  return ci.conclusion === 'success' ? 'passed' : `NOT PASSED (${ci.conclusion})`
}

function ask(question) {
  return new Promise((resolve) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    prompt.on('SIGINT', () => process.kill(process.pid, 'SIGINT'))
    prompt.on('close', () => resolve(''))
    prompt.question(question, (answer) => {
      resolve(answer.trim())
      prompt.close()
    })
  })
}

/** Uploads to a draft nobody sees, checks it, and only then makes it the latest release. */
async function publish({ work, files, runId, sha, version, actual, log }) {
  const notes = join(work, 'notes.md')
  writeFileSync(notes, lib.releaseNotes(version, sha))
  const { mac, linux } = lib.releaseFiles(version)
  const tag = `v${version}`
  let draft = null
  const dropDraft = () => {
    const mine = draft ?? releaseFor(version)
    if (!mine) return
    if (api(`repos/${REPO}/releases/${mine.id}`).draft)
      read('gh', ['api', '-X', 'DELETE', `repos/${REPO}/releases/${mine.id}`])
  }
  let live = false
  undo.push(() => {
    if (!live) dropDraft()
  })
  await step('Uploading to a hidden draft', async () => {
    await run(log, 'gh', [
      'release',
      'create',
      tag,
      '-R',
      REPO,
      '--draft',
      '--target',
      sha,
      '--title',
      `Octavo ${version}`,
      '--notes-file',
      notes,
      ...[...mac, ...linux].map((name) => join(files, name)),
    ])
    draft = releaseFor(version)
    if (!draft?.draft) throw new Stop('The draft release did not appear on GitHub.')
    const problems = lib.uploadProblems(actual, draft.assets)
    if (problems.length) throw new Stop(`The upload is not right: ${problems.join('; ')}`)
  })
  await step('Making it the latest release', async () => {
    // someone may have re-run GitHub's release, or published another, meanwhile
    const state = githubState(runId)
    if (state.kind !== 'ready') throw new Stop(state.message)
    const latest = latestVersion()
    if (!semverNewer(version, latest)) throw new Stop(`Octavo ${latest} came out meanwhile.`)
    read('gh', ['release', 'edit', tag, '-R', REPO, '--draft=false', '--latest'])
    live = true
  })
  await step('Checking what installed copies will see', async () => {
    for (const listing of ['latest-mac.yml', 'latest-linux.yml']) {
      const mine = readFileSync(join(files, listing), 'utf8')
      let same = false
      for (let i = 0; i < 10 && !same; i++) {
        if (i) await sleep(3_000)
        same = await fetch(`${FEED_URL}/${listing}`, { cache: 'no-store' }).then(
          async (r) => r.ok && (await r.text()) === mine,
          () => false,
        )
      }
      if (!same)
        throw new Stop(
          `Octavo ${version} is published, but ${listing} does not show it yet. Look at https://github.com/${REPO}/releases/latest`,
        )
    }
  })
}

/** Exported for a rehearsal with a throwaway certificate, which is only allowed in practice. */
export async function release({ practice, signing = SIGNING }) {
  if (!practice && signing !== SIGNING) throw new Stop('Only the real certificate can publish.')
  if (!practice && !process.stdin.isTTY)
    throw new Stop('Run this in a terminal: it has to ask you before publishing.')
  logs = mkdtempSync(join(realpathSync(tmpdir()), 'octavo-release-log-'))
  const log = join(logs, 'release.log')
  let finished = false
  try {
    checkThisMac(signing)
    const { sha, runId, version } = findRelease()
    if (!practice) {
      assertUnpublished(version)
      const state = githubState(runId)
      if (state.kind === 'published' || state.kind === 'stop') throw new Stop(state.message)
    }
    say(
      `Octavo ${version}, from ${sha.slice(0, 9)}${practice ? ' (practice: nothing will be published)' : ''}`,
    )

    // building while the Mac sleeps would stall half way
    children.add(
      spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on(
        'error',
        () => {},
      ),
    )
    const work = mkdtempSync(join(realpathSync(tmpdir()), 'octavo-release-'))
    undo.push(() => rmSync(work, { recursive: true, force: true, maxRetries: 5 }))
    const keychain = await step('Loading the signing certificate', () =>
      openKeychain(work, signing),
    )
    const checkout = join(work, 'octavo')
    undo.push(() => {
      if (existsSync(checkout))
        read('git', ['worktree', 'remove', '--force', checkout], { cwd: ROOT })
    })
    read('git', ['worktree', 'add', '--quiet', '--detach', checkout, sha], { cwd: ROOT })

    const job = { work, checkout, version, keychain, signing, runId, sha, log }
    job.files = await build(job)
    job.actual = await step('Checking the Mac version and opening it', () => checkMac(job))

    const state = practice ? githubState(runId) : await waitForGitHub(runId)
    if (!practice && state.kind !== 'ready') throw new Stop(state.message)
    if (state.kind === 'ready')
      Object.assign(
        job.actual,
        await step('Adding the Linux versions from GitHub', () => addLinux(job)),
      )
    else say(`Skipping the Linux versions: ${state.message}`)

    if (practice) {
      say(
        `\nPractice finished: Octavo ${version} built, signed and checked. Nothing was published.`,
      )
      finished = true
      return
    }
    say(`\nOctavo ${version} is ready. GitHub's own tests on it: ${testsState(sha)}.`)
    say('Publishing offers it to every installed copy, and it cannot be taken back.')
    const answer = await ask(`Type ${version} to publish it, or press Return to stop: `)
    if (answer !== version) {
      say('Nothing was published.')
      finished = true
      return
    }
    assertUnpublished(version)
    await publish(job)
    say(`\nPublished: https://github.com/${REPO}/releases/tag/v${version}`)
    finished = true
  } finally {
    say('Cleaning up...')
    cleanUp()
    if (!finished && existsSync(log)) say(`The full log is in ${log}`)
    else rmSync(logs, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => arg !== '--practice')
  if (unknown.length) {
    console.error(`Unknown option: ${unknown.join(' ')}. The only one is --practice.`)
    process.exit(2)
  }
  release({ practice: args.includes('--practice') }).then(
    () => process.exit(0),
    (error) => {
      console.error(`\n${error instanceof Stop ? error.message : error.stack}`)
      process.exit(1)
    },
  )
}
