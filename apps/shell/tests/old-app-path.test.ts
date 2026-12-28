import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { repointOldAppPath, repointOldCommandLinks } from '../src/main/old-app-path'

let dir: string
let app: string
let file: string
const entry = (bundle: string) =>
  `{ "other":1, "mcpServers": {"genoffice":{"command":"${dir}/${bundle}/Contents/Resources/cli/genoffice"},"x":{"command":"/opt/EliteOffice.app/Contents/x"}}}`

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'old-app-'))
  app = join(dir, 'Octavo.app')
  file = join(dir, 'config.json')
  mkdirSync(app)
  writeFileSync(file, entry('EliteOffice.app'))
  chmodSync(file, 0o600)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('repointOldAppPath', () => {
  it('changes only paths into the renamed app, once', () => {
    expect(repointOldAppPath(app, [file, null, join(dir, 'missing.toml')])).toEqual([file])
    expect(readFileSync(file, 'utf-8')).toBe(entry('Octavo.app'))
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(repointOldAppPath(app, [file])).toEqual([])
  })

  it('leaves the entry alone while the old app is still there', () => {
    mkdirSync(join(dir, 'EliteOffice.app'))
    expect(repointOldAppPath(app, [file])).toEqual([])
    expect(readFileSync(file, 'utf-8')).toBe(entry('EliteOffice.app'))
  })
})

describe('repointOldCommandLinks', () => {
  it('moves only a link into the renamed app, and makes none', () => {
    const [ours, other, none] = ['a', 'b', 'c'].map((d) => join(dir, d))
    for (const d of [ours, other, none]) mkdirSync(d!)
    symlinkSync(
      join(dir, 'EliteOffice.app/Contents/Resources/cli/genoffice'),
      join(ours!, 'genoffice'),
    )
    symlinkSync(
      join(dir, 'GenOffice.app/Contents/Resources/cli/genoffice'),
      join(other!, 'genoffice'),
    )
    repointOldCommandLinks(app, [ours!, other!, none!])
    expect(readlinkSync(join(ours!, 'genoffice'))).toBe(
      join(app, 'Contents/Resources/cli/genoffice'),
    )
    expect(readlinkSync(join(other!, 'genoffice'))).toContain('GenOffice.app')
    expect(() => readlinkSync(join(none!, 'genoffice'))).toThrow()
  })
  it('puts a working one in the next folder when the link needs admin rights', () => {
    const [locked, free] = ['locked', 'home/bin'].map((d) => join(dir, d))
    const old = join(dir, 'EliteOffice.app/Contents/Resources/cli/genoffice')
    const launcher = join(app, 'Contents/Resources/cli/genoffice')
    mkdirSync(join(launcher, '..'), { recursive: true })
    writeFileSync(launcher, '')
    mkdirSync(locked!)
    symlinkSync(old, join(locked!, 'genoffice'))
    chmodSync(locked!, 0o500)
    try {
      for (let start = 0; start < 2; start++) repointOldCommandLinks(app, [locked!, free!])
      expect(readlinkSync(join(locked!, 'genoffice'))).toBe(old)
      expect(readlinkSync(join(free!, 'genoffice'))).toBe(launcher)
    } finally {
      chmodSync(locked!, 0o700)
    }
  })
})
