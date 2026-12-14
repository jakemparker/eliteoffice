/**
 * EliteOffice: the in-app manual is upstream's, shown with the fork's name
 * and links. Every topic body passes through `eliteofficeHelpBody` as it is
 * loaded, so upstream's 23-language topic files stay untouched and merge
 * cleanly. The install topic, whose platforms, signing and download page are
 * upstream's, is replaced outright (English in every language).
 */
import { brandName } from '@genoffice/i18n'

const FORK_REPO = 'jakemparker/eliteoffice'

const INSTALL_TOPIC = `# Installing EliteOffice

EliteOffice is published on the [Releases page](https://github.com/${FORK_REPO}/releases/latest) of its GitHub repository. Each release is built from \`main\` for **Apple Silicon Macs** (M1 or newer, macOS 11+). There are no Windows, Linux or Intel Mac builds.

## First install

1. Download \`EliteOffice-<version>-arm64.dmg\` from the latest release (the \`.zip\` and \`latest-mac.yml\` files are for the updater).
2. Open the \`.dmg\` and drag **EliteOffice** into Applications.
3. The first time, right-click EliteOffice in Applications and choose **Open**. On newer macOS you may instead need **System Settings ▸ Privacy & Security ▸ Open Anyway**. EliteOffice is signed with its own self-signed certificate rather than an Apple Developer ID, so macOS asks once.

## Updates

EliteOffice checks its Releases page when it starts and every four hours. When a newer build is out it shows the update card: **Update Now** downloads it and the app restarts into the new version. Releases follow GenOffice: new GenOffice features are merged in, then published as a new EliteOffice build.

## AI with your own subscriptions

Settings ▸ AI Model can run the AI through programs you already have installed and signed in to: **Claude Code** (Claude Pro or Max), **Codex** (ChatGPT plan), **Antigravity** (Gemini, any Google account it accepts) and **Grok Build** (SuperGrok or X Premium+). Install the program, sign in to it once in a terminal, then pick it as the provider.
`

/** A topic body with the fork's name and links; the install topic is the fork's own */
export function eliteofficeHelpBody(id: string, body: string): string {
  if (id === 'install') return INSTALL_TOPIC
  return brandName(body.split('genspark-ai/genoffice').join(FORK_REPO))
}
