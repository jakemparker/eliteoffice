import { describe, expect, it } from 'vitest'
import { eliteofficeHelpBody } from '../src/renderer/src/i18n/help/eliteoffice-help'
import { helpBody } from '../src/renderer/src/i18n/help/help-registry'

describe('EliteOffice help bodies', () => {
  it('replaces the install topic with the fork release instructions', () => {
    const body = eliteofficeHelpBody('install', '# Installing GenOffice\nupstream text')
    expect(body).toContain('# Installing EliteOffice')
    expect(body).toContain('https://github.com/jakemparker/eliteoffice/releases/latest')
    expect(body).not.toContain('genspark-ai/genoffice')
  })

  it("points other topics' repository links at the fork", () => {
    expect(eliteofficeHelpBody('mcp', 'see https://github.com/genspark-ai/genoffice/issues')).toBe(
      'see https://github.com/jakemparker/eliteoffice/issues',
    )
  })

  it('serves the fork install topic in every language', async () => {
    for (const lang of ['en', 'zh', 'ja']) {
      expect(await helpBody('install', lang)).toContain('# Installing EliteOffice')
    }
  })
})
