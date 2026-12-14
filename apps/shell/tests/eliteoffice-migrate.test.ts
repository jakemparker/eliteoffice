import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { carryOverGenofficeSignIn } from '../src/main/eliteoffice-migrate'

describe('carryOverGenofficeSignIn', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('copies the shared Genspark sign-in into the EliteOffice folder once', () => {
    // branding is off under Vitest; turn it on to exercise the real folder name
    vi.stubEnv('VITEST', '')
    const home = mkdtempSync(join(tmpdir(), 'eo-migrate-'))
    mkdirSync(join(home, '.genoffice'))
    writeFileSync(join(home, '.genoffice', 'auth.json'), '{"token":"a"}')
    carryOverGenofficeSignIn(home)
    expect(readFileSync(join(home, '.eliteoffice', 'auth.json'), 'utf-8')).toBe('{"token":"a"}')
    // never overwrites a sign-in EliteOffice already has
    writeFileSync(join(home, '.genoffice', 'auth.json'), '{"token":"b"}')
    carryOverGenofficeSignIn(home)
    expect(readFileSync(join(home, '.eliteoffice', 'auth.json'), 'utf-8')).toBe('{"token":"a"}')
  })

  it('does nothing without a shared sign-in', () => {
    vi.stubEnv('VITEST', '')
    const home = mkdtempSync(join(tmpdir(), 'eo-migrate-'))
    carryOverGenofficeSignIn(home)
    expect(existsSync(join(home, '.eliteoffice'))).toBe(false)
  })
})
