/**
 * Octavo was called EliteOffice up to 0.15.x. Its folders carry the product's
 * name, so an installed copy that updates finds its settings under the old one.
 */
import {
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { basename, join } from 'node:path'

/** the product's name before the rename: only for finding what it left behind */
export const OLD_PRODUCT_NAME = 'EliteOffice'
export const OLD_HOME_DIR = '.eliteoffice'

/** A folder, or a link to one: people keep these on another disk */
function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isEmptyDir(path: string): boolean {
  try {
    return readdirSync(path).length === 0
  } catch {
    return false
  }
}

/** Chromium's lock of a profile: a link to `<host>-<pid>` for as long as an app has it open */
function inUse(profile: string): boolean {
  try {
    const pid = Number(/-(\d+)$/.exec(readlinkSync(join(profile, 'SingletonLock')))?.[1])
    if (!pid) return false
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Moves a folder from its old name to its new one, once, and leaves a link at
 * the old path: settings hold absolute paths into it, and so may a shell's PATH.
 * Returns the folder to use. That is the old one while a copy that has it open
 * is still running, or when the move failed: it is tried again at the next start.
 */
export function adoptOldFolder(oldDir: string, newDir: string): string {
  if (!isDir(oldDir)) return newDir
  // already moved (the old path is the link left behind), or a profile of its own
  if (isDir(newDir) && (realpathSync(oldDir) === realpathSync(newDir) || !isEmptyDir(newDir)))
    return newDir
  if (inUse(oldDir)) return oldDir
  try {
    if (isDir(newDir)) rmdirSync(newDir)
    renameSync(oldDir, newDir)
  } catch {
    return oldDir
  }
  try {
    symlinkSync(basename(newDir), oldDir, 'dir')
  } catch {
    // the settings have moved; only a stored path into the old folder is lost
  }
  return newDir
}

/** The folder a name stands for without moving anything: the old one while only that is there */
export function currentFolder(oldDir: string, newDir: string): string {
  return !isDir(newDir) && isDir(oldDir) ? oldDir : newDir
}
