import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// plain CommonJS, shared with scripts/octavo-release-mac.mjs
const lib = createRequire(import.meta.url)('../../../scripts/octavo-release-lib.cjs')
const workflow = readFileSync(
  resolve(import.meta.dirname, '../../../.github/workflows/release-mac.yml'),
  'utf-8',
)

const sha = '432e5cb6866a04599d24165ebe04b14bfb289100'
const job = (name: string, conclusion: string | null, status = 'completed') => ({
  name,
  status,
  conclusion,
})
const linux = [{ name: 'octavo-linux', expired: false }]
const failed = { status: 'completed', conclusion: 'failure' }

describe('release:mac', () => {
  it('numbers a release the way the workflow does', () => {
    expect(lib.releaseVersion('0.15.0', 22)).toBe('0.15.22')
    expect(lib.releaseVersion('0.15.3', 22)).toBe('0.15.30022')
    expect(lib.releaseVersion('1.2.3-beta.1', 7)).toBe('1.2.30007')
    expect(() => lib.releaseVersion('0.15', 22)).toThrow()
    expect(workflow).toContain('$((PATCH * 10000 + GITHUB_RUN_NUMBER))')
  })

  it('takes the newest run that merging this commit started', () => {
    const runs = [
      { run_number: 20, event: 'push', head_sha: sha },
      { run_number: 22, event: 'push', head_sha: sha },
      { run_number: 23, event: 'workflow_dispatch', head_sha: sha },
      { run_number: 24, event: 'push', head_sha: 'other' },
    ]
    expect(lib.pickRun(runs, sha).run_number).toBe(22)
    expect(lib.pickRun(runs, 'none')).toBeNull()
  })

  it('only takes over once GitHub has given up on a Mac and has the Linux files', () => {
    const kind = (run: object, jobs: object[], artifacts: object[] = linux) =>
      lib.runState(run, jobs, artifacts).kind
    expect(kind(failed, [job('mac', 'cancelled'), job('linux', 'success')])).toBe('ready')
    expect(kind({ status: 'queued', conclusion: null }, [job('mac', null, 'queued')])).toBe('wait')
    expect(
      kind({ status: 'in_progress', conclusion: null }, [
        job('mac', 'cancelled'),
        job('linux', null, 'in_progress'),
      ]),
    ).toBe('wait')
    expect(kind({ status: 'completed', conclusion: 'success' }, [])).toBe('published')
    // a Mac that built it, or a build that really failed, needs a look
    expect(kind(failed, [job('mac', 'success'), job('linux', 'success')])).toBe('stop')
    expect(kind(failed, [job('mac', 'failure'), job('linux', 'success')])).toBe('stop')
    expect(kind(failed, [job('mac', 'cancelled'), job('linux', 'failure')])).toBe('stop')
    expect(kind(failed, [job('mac', 'cancelled'), job('linux', 'success')], [])).toBe('stop')
  })

  it('finds a listing that does not match the files', () => {
    const listing =
      'version: 0.15.22\nfiles:\n  - url: a.zip\n    sha512: AA==\n    size: 10\n  - url: a.dmg\n    sha512: BB==\n    size: 20\npath: a.zip\nsha512: AA==\n'
    const real = { 'a.zip': { sha512: 'AA==', size: 10 }, 'a.dmg': { sha512: 'BB==', size: 20 } }
    const check = (version: string, files: object, names = ['a.zip', 'a.dmg']) =>
      lib.feedProblems(listing, version, names, files)
    expect(check('0.15.22', real)).toEqual([])
    expect(check('0.15.2', real)).toHaveLength(1)
    expect(check('0.15.22', { ...real, 'a.zip': { sha512: 'CC==', size: 10 } })).toHaveLength(1)
    expect(check('0.15.22', real, ['a.zip', 'a.dmg', 'a.deb'])).toEqual(['a.deb is not listed'])
  })

  it('finds an upload that is missing, damaged or extra', () => {
    const local = { a: { sha256: '11', size: 1 } }
    const asset = { name: 'a', size: 1, digest: 'sha256:11' }
    expect(lib.uploadProblems(local, [asset])).toEqual([])
    expect(lib.uploadProblems(local, [])).toHaveLength(1)
    expect(lib.uploadProblems(local, [{ ...asset, digest: 'sha256:22' }])).toHaveLength(1)
    expect(lib.uploadProblems(local, [{ ...asset, digest: null }])).toHaveLength(1)
    expect(lib.uploadProblems(local, [asset, { ...asset, name: 'b' }])).toHaveLength(1)
  })

  it('publishes the same files, text and address as the workflow', () => {
    const text = /cat > notes\.md <<EOF\n([\s\S]*?)\n\s*EOF\n/.exec(workflow)![1]!
    const version = '0.15.22'
    const fill = (s: string) =>
      s
        .replace(/^ {10}/gm, '')
        .replaceAll('\\`', '`')
        .replaceAll('${GITHUB_SHA:0:9}', sha.slice(0, 9))
        .replaceAll('${VERSION}', version)
        .replaceAll('$VERSION', version)
    expect(lib.releaseNotes(version, sha)).toBe(`${fill(text)}\n`)
    const uploads = workflow.slice(workflow.indexOf('--latest \\'))
    const names = [...uploads.matchAll(/^\s+"?([^\s"]+\.(?:dmg|zip|yml|AppImage|deb|rpm))"?/gm)]
    const { mac, linux: rest } = lib.releaseFiles(version)
    expect(names.map((m) => fill(m[1]!)).sort()).toEqual([...mac, ...rest].sort())
    expect(workflow).toContain('/releases/latest/download')
    expect(lib.FEED_URL).toBe('https://github.com/jakemparker/octavo/releases/latest/download')
  })

  it('keeps settings from the caller out of the build', () => {
    const env = lib.buildEnv(
      {
        HOME: '/h',
        PATH: '/repo/node_modules/.bin:/usr/bin',
        npm_config_x: '1',
        APPLE_ID: 'a',
        CSC_LINK: 'b',
        GENOFFICE_E2E: '1',
        NODE_ENV: 'test',
      },
      '/repo',
    )
    expect(env).toEqual({ HOME: '/h', PATH: '/usr/bin' })
  })
})
