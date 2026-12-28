import { copyFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/**
 * The shell nudges a new sheets tab until the tab picks up its queued file, and
 * the last nudge can arrive once the file is already open. That must not count
 * as File > Open: it put up a file dialog, and the opening screen stayed over
 * the workbook, with Save ignored, until someone answered it.
 */
const FIXTURE = resolve(__dirname, '../apps/sheets/fixtures/generated/compatibility-basic.xlsx')

interface Probe {
  nudges: unknown[]
  dialogs: number
}

test('sheets: an open nudge that arrives late asks for no file', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'genoffice-late-nudge-')), 'late.xlsx')
  await copyFile(FIXTURE, path)
  const launched = await launchShell({ onboardingSeen: true, videoDir: 'sheets-late-open-nudge' })
  try {
    // keep what the shell itself sends, and leave a file dialog unanswered
    await launched.app.evaluate(({ app, dialog }) => {
      const probe: Probe = { nudges: [], dialogs: 0 }
      ;(globalThis as unknown as { nudgeProbe: Probe }).nudgeProbe = probe
      dialog.showOpenDialog = (() => {
        probe.dialogs += 1
        return new Promise(() => {})
      }) as unknown as typeof dialog.showOpenDialog
      app.on('web-contents-created', (_event, contents) => {
        const send = contents.send.bind(contents)
        contents.send = (channel: string, ...args: unknown[]) => {
          if (channel === 'menu:action') probe.nudges.push(args[0])
          send(channel, ...args)
        }
      })
    })
    await launched.app.evaluate(({ app }, file) => {
      app.emit('open-file', { preventDefault() {} }, file)
    }, path)

    const sheets = await waitForPageWithUrl(launched.app, '://sheets/')
    const opening = sheets.locator('.workbook-opening-screen')
    await expect(sheets.locator('body')).toContainText('Sheet1', { timeout: 30_000 })
    await expect(opening).toHaveCount(0, { timeout: 30_000 })

    // the shell's own nudge once more, now that the file is open
    const nudges = await launched.app.evaluate(({ webContents }) => {
      const { nudges } = (globalThis as unknown as { nudgeProbe: Probe }).nudgeProbe
      const contents = webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL().includes('://sheets/'))
      const sent = nudges.length
      if (sent > 0) contents?.send('menu:action', nudges[0])
      return sent
    })
    expect(nudges).toBeGreaterThan(0)
    await sheets.waitForTimeout(1_500)

    await expect(opening).toHaveCount(0)
    expect(
      await launched.app.evaluate(
        () => (globalThis as unknown as { nudgeProbe: Probe }).nudgeProbe.dialogs,
      ),
    ).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'sheets-late-open-nudge')
  }
})
