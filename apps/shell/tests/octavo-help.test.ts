import { describe, expect, it } from 'vitest'
import { octavoHelpBody } from '../src/renderer/src/i18n/help/octavo-help'
import { helpBody } from '../src/renderer/src/i18n/help/help-registry'

describe('Octavo help bodies', () => {
  it('replaces the install topic with the fork release instructions', () => {
    const body = octavoHelpBody('install', '# Installing GenOffice\nupstream text')
    expect(body).toContain('# Installing Octavo')
    expect(body).toContain('https://github.com/jakemparker/octavo/releases/latest')
    expect(body).not.toContain('genspark-ai/genoffice')
  })

  it("points other topics' repository links at the fork", () => {
    expect(octavoHelpBody('mcp', 'see https://github.com/genspark-ai/genoffice/issues')).toBe(
      'see https://github.com/jakemparker/octavo/issues',
    )
  })

  it('serves the fork install topic in every language', async () => {
    for (const lang of ['en', 'zh', 'ja']) {
      expect(await helpBody('install', lang)).toContain('# Installing Octavo')
    }
  })
})
