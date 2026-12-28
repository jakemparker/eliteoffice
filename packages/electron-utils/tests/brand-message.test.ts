import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandMessage } from '../src/brand'

// branding is off under Vitest, so these turn it on
beforeEach(() => void vi.stubEnv('VITEST', ''))
afterEach(() => void vi.unstubAllEnvs())

describe('brandMessage', () => {
  it.each([
    [
      'GenOffice has this file open: /a/GenOffice/x.docx',
      'Octavo has this file open: /a/GenOffice/x.docx',
    ],
    ['file not found: /x/My GenOffice notes.docx', 'file not found: /x/My GenOffice notes.docx'],
    ['genoffice open ~/Documents/GenOffice/a.docx', 'genoffice open ~/Documents/GenOffice/a.docx'],
    [
      'C:\\Docs\\Old GenOffice b.xlsx is open in GenOffice',
      'C:\\Docs\\Old GenOffice b.xlsx is open in Octavo',
    ],
    [
      'output exists: /tmp/out (close GenOffice first)',
      'output exists: /tmp/out (close Octavo first)',
    ],
    [
      'apply/links/recalc: write while GenOffice has the file open',
      'apply/links/recalc: write while Octavo has the file open',
    ],
    [
      'compare <a>/<b>: GenOffice engines (docx/xlsx)',
      'compare <a>/<b>: Octavo engines (docx/xlsx)',
    ],
  ])('%s', (text, expected) => {
    expect(brandMessage(text)).toBe(expected)
  })
})
