import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adoptOldFolder, currentFolder } from '../src/adopt-old-folder'

let root: string
let oldDir: string
let newDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'octavo-adopt-'))
  oldDir = join(root, 'EliteOffice')
  newDir = join(root, 'Octavo')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const settings = (dir: string, text = 'mine') => {
  mkdirSync(dir)
  writeFileSync(join(dir, 'app-settings.json'), text)
}

describe('adoptOldFolder', () => {
  it('moves the settings and keeps the old path working', () => {
    settings(oldDir)
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(readFileSync(join(newDir, 'app-settings.json'), 'utf8')).toBe('mine')
    expect(lstatSync(oldDir).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(oldDir, 'app-settings.json'), 'utf8')).toBe('mine')
  })

  it('does nothing the second time', () => {
    settings(oldDir)
    adoptOldFolder(oldDir, newDir)
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(readFileSync(join(newDir, 'app-settings.json'), 'utf8')).toBe('mine')
  })

  it('replaces an empty new folder but never one with something in it', () => {
    settings(oldDir)
    mkdirSync(newDir)
    adoptOldFolder(oldDir, newDir)
    expect(readFileSync(join(newDir, 'app-settings.json'), 'utf8')).toBe('mine')

    rmSync(oldDir)
    settings(oldDir, 'other')
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(readFileSync(join(newDir, 'app-settings.json'), 'utf8')).toBe('mine')
    expect(readFileSync(join(oldDir, 'app-settings.json'), 'utf8')).toBe('other')
  })

  it('moves the link when the old folder is one', () => {
    const elsewhere = join(root, 'other-disk')
    settings(elsewhere)
    symlinkSync(elsewhere, oldDir)
    expect(currentFolder(oldDir, newDir)).toBe(oldDir)
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(readFileSync(join(newDir, 'app-settings.json'), 'utf8')).toBe('mine')
    expect(readFileSync(join(oldDir, 'app-settings.json'), 'utf8')).toBe('mine')
  })

  it('uses the new name on a first install', () => {
    expect(adoptOldFolder(oldDir, newDir)).toBe(newDir)
    expect(existsSync(oldDir)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('stays put while the old app is running', () => {
    settings(oldDir)
    symlinkSync(`some-host.local-${process.pid}`, join(oldDir, 'SingletonLock'))
    expect(adoptOldFolder(oldDir, newDir)).toBe(oldDir)
    expect(existsSync(newDir)).toBe(false)
  })
})

describe('currentFolder', () => {
  it('is the old folder only while there is no new one', () => {
    expect(currentFolder(oldDir, newDir)).toBe(newDir)
    mkdirSync(oldDir)
    expect(currentFolder(oldDir, newDir)).toBe(oldDir)
    mkdirSync(newDir)
    expect(currentFolder(oldDir, newDir)).toBe(newDir)
  })
})
