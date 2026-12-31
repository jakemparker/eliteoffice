/**
 * Octavo: the decisions behind `npm run release:mac`, kept free of side effects
 * and dependencies so vitest can require them directly. The command itself is
 * scripts/octavo-release-mac.mjs.
 */
const { basename } = require('node:path')

const REPO = 'jakemparker/octavo'
const FEED_URL = `https://github.com/${REPO}/releases/latest/download`

/** The version release-mac.yml gives a run: GenOffice's X.Y.Z as X.Y.(Z*10000 + run number). */
function releaseVersion(base, runNumber) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/.exec(base)
  if (!m || !Number.isInteger(runNumber) || runNumber < 1)
    throw new Error(`Cannot work out a version from "${base}" and run ${runNumber}`)
  return `${m[1]}.${m[2]}.${Number(m[3]) * 10000 + runNumber}`
}

/** The release run that merging `sha` started, the newest one if there are several. */
function pickRun(runs, sha) {
  return (
    runs
      .filter((run) => run.event === 'push' && run.head_sha === sha)
      .sort((a, b) => b.run_number - a.run_number)[0] ?? null
  )
}

/**
 * What GitHub's own release run leaves for this Mac to do:
 * wait (it may still publish), published (nothing to do), ready (it had no Mac
 * and its Linux packages are there) or stop (someone has to look first).
 */
function runState(run, jobs, artifacts) {
  const job = (name) => jobs.find((j) => j.name === name)
  if (run.status !== 'completed') {
    const gotMac = ['in_progress', 'completed'].includes(job('mac')?.status)
    return {
      kind: 'wait',
      message:
        gotMac && job('mac').conclusion !== 'cancelled'
          ? 'GitHub got a Mac and is building the release itself'
          : 'GitHub is still looking for a Mac or building the Linux versions',
    }
  }
  if (run.conclusion === 'success')
    return { kind: 'published', message: 'GitHub got a Mac and published this version itself.' }
  const mac = job('mac')?.conclusion
  if (mac === 'success')
    return {
      kind: 'stop',
      message:
        'GitHub built the Mac version but did not finish publishing. Re-run the failed job on GitHub instead.',
    }
  if (mac !== 'cancelled')
    return {
      kind: 'stop',
      message: `GitHub's Mac build ended as "${mac ?? 'missing'}", which is not the usual "no Mac available". Look at that run first.`,
    }
  if (job('linux')?.conclusion !== 'success')
    return {
      kind: 'stop',
      message:
        'GitHub did not finish the Linux versions. Publishing without them would break updates on Linux.',
    }
  if (!artifacts.some((a) => a.name === 'octavo-linux' && !a.expired))
    return {
      kind: 'stop',
      message: "GitHub no longer has this run's Linux versions. Re-run its linux job first.",
    }
  return { kind: 'ready', message: 'GitHub had no Mac for this version.' }
}

/** The files of a release, in upload order. */
function releaseFiles(version) {
  return {
    mac: [`Octavo-${version}-arm64.dmg`, `Octavo-${version}-arm64-mac.zip`, 'latest-mac.yml'],
    linux: [
      `Octavo-${version}.AppImage`,
      `octavo_${version}_amd64.deb`,
      `octavo-${version}.x86_64.rpm`,
      'latest-linux.yml',
    ],
  }
}

/** The files an update listing (latest*.yml) names, with the hash and size it promises. */
function feedFiles(text) {
  return [...text.matchAll(/^\s*- url: (\S+)\n\s+sha512: (\S+)\n\s+size: (\d+)/gm)].map((m) => ({
    name: basename(m[1]),
    sha512: m[2],
    size: Number(m[3]),
  }))
}

/**
 * Problems with an update listing: a wrong version, a file it should name and
 * does not, or a file whose real hash or size differs. `actual` maps a file
 * name to its { sha512, size }.
 */
function feedProblems(text, version, expected, actual) {
  const problems = []
  if (!new RegExp(`^version: ${version.replaceAll('.', '\\.')}$`, 'm').test(text))
    problems.push(`the listing is not for ${version}`)
  const listed = feedFiles(text)
  for (const name of expected)
    if (!listed.some((f) => f.name === name)) problems.push(`${name} is not listed`)
  for (const file of listed) {
    const real = actual[file.name]
    if (!real) problems.push(`${file.name} is listed but was not built`)
    else if (real.sha512 !== file.sha512 || real.size !== file.size)
      problems.push(`${file.name} does not match the listing`)
  }
  return problems
}

/** Differences between the local files and what GitHub says it received. */
function uploadProblems(local, assets) {
  const problems = []
  for (const [name, file] of Object.entries(local)) {
    const asset = assets.find((a) => a.name === name)
    if (!asset) problems.push(`${name} is missing`)
    else if (asset.size !== file.size || asset.digest !== `sha256:${file.sha256}`)
      problems.push(`${name} arrived different`)
  }
  for (const asset of assets)
    if (!(asset.name in local)) problems.push(`${asset.name} should not be there`)
  return problems
}

/** The release text; release-mac.yml writes the same one (a test keeps them equal). */
function releaseNotes(version, sha) {
  return `Octavo ${version}, built from ${sha.slice(0, 9)}. Installed copies update themselves.

**Mac (Apple Silicon):** download \`Octavo-${version}-arm64.dmg\`, drag Octavo to Applications, then right-click it and choose Open the first time (it is signed with the Octavo self-signed certificate, not an Apple Developer ID).

**Linux (x64):** \`octavo_${version}_amd64.deb\` for Debian/Ubuntu (\`sudo apt install ./octavo_${version}_amd64.deb\`), \`octavo-${version}.x86_64.rpm\` for Fedora/RHEL/openSUSE, or \`Octavo-${version}.AppImage\` for any distro (\`chmod +x\`, then run it). The deb and AppImage update themselves; the rpm is upgraded by installing the next one.

The \`.zip\` and \`latest-*.yml\` files are for the updater.
`
}

/**
 * The environment for the build: the caller's, without anything that would
 * change how the app is built, signed or notarized, or npm's own settings.
 */
function buildEnv(env, root) {
  const out = {}
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(npm_|CSC_|WIN_CSC_|APPLE_|GENOFFICE_|OCTAVO_|ELECTRON_|NODE_OPTIONS$|NODE_ENV$)/i.test(key)
    )
      continue
    out[key] = value
  }
  // npm run puts this checkout's tools first; the build has its own
  out.PATH = (env.PATH ?? '')
    .split(':')
    .filter((dir) => !dir.startsWith(`${root}/`))
    .join(':')
  return out
}

module.exports = {
  REPO,
  FEED_URL,
  releaseVersion,
  pickRun,
  runState,
  releaseFiles,
  feedFiles,
  feedProblems,
  uploadProblems,
  releaseNotes,
  buildEnv,
}
