# EliteOffice

EliteOffice is a personal fork of [GenOffice](https://github.com/genspark-ai/genoffice) that keeps
everything upstream ships and adds one thing: running the AI on your own **subscriptions** through the
official command-line programs you already have signed in, instead of API keys.

| Provider in Settings | Program it runs | Sign in with           |
| -------------------- | --------------- | ---------------------- |
| Codex CLI (upstream) | `codex`         | ChatGPT plan           |
| Claude Code          | `claude`        | Claude Pro / Max plan  |
| Gemini (Antigravity) | Antigravity     | Google account         |
| Grok Build           | `grok`          | SuperGrok / X Premium+ |

The Claude Code and Antigravity bridges are adapted from
[IeumOffice](https://github.com/pblsketch/ieumoffice) (Apache-2.0). Grok Build is new here.

## Staying in step with GenOffice

`.github/workflows/sync-upstream.yml` runs every Monday (or from the Actions tab). It merges
`genspark-ai/genoffice` main into a `sync/upstream-…` branch and opens a PR. If the merge conflicts it
opens an issue (or fails the run) listing the files. Add a repository secret `SYNC_TOKEN` (a fine-grained
token for this repo with Contents, Pull requests, Issues and Workflows read/write) so it can push
upstream's workflow changes and start CI on its PRs.

To keep merges easy, fork changes live in new files where possible; edits to upstream files stay small.

Locally:

```bash
git fetch upstream && git merge upstream/main
```

## Releases and auto-update

`.github/workflows/release-mac.yml` runs on every push to `main`. It builds the Apple Silicon app (signed
with the EliteOffice self-signed certificate) and the x64 Linux AppImage, deb and rpm (installed as
`eliteoffice` under `/opt/EliteOffice`, see `apps/shell/build/eliteoffice-linux.cjs`), then publishes them
as one GitHub Release with `latest-mac.yml` and `latest-linux.yml`. Run it by hand with "publish" off to
build and check without releasing. The Mac job runs on an Intel machine (`macos-15-intel`), because GitHub
often had no Apple Silicon one free; it still builds the Apple Silicon app and fails if any program inside
lacks Apple Silicon code. Installed copies use GenOffice's own updater pointed at
`https://github.com/jakemparker/eliteoffice/releases/latest/download`: on launch and every 4 hours they
check for a newer version, show the "A new version is available" card, download it and restart into it.

Versions are GenOffice's `X.Y.Z` turned into `X.Y.(Z*10000 + run number)`, so every release is newer than
the last.

Signing uses a self-signed certificate (no Apple Developer ID). The build skips electron-builder's own
signing and `apps/shell/build/eliteoffice-self-sign.cjs` signs the app before the dmg and zip are made.
macOS only lets an update replace the app when it is signed with the **same** certificate, so keep the
certificate: losing it means every installed copy has to be reinstalled by hand once.

Repository secrets:

| Secret                          | Value                                |
| ------------------------------- | ------------------------------------ |
| `ELITEOFFICE_SIGN_P12`          | base64 of the certificate's `.p12`   |
| `ELITEOFFICE_SIGN_P12_PASSWORD` | the `.p12` password                  |
| `SYNC_TOKEN`                    | see "Staying in step with GenOffice" |

First install on a Mac: open the dmg, drag EliteOffice to Applications, then right-click it and choose
Open (macOS may instead ask you to allow it under System Settings → Privacy & Security). Updates after
that install themselves.

## Building the Mac app locally

```bash
npm ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac
```

A local build is unsigned and has no update feed unless `ELITEOFFICE_SIGN_IDENTITY`,
`ELITEOFFICE_SIGN_KEYCHAIN` and `GENOFFICE_UPDATE_URL` are set as in the release workflow.

## Running beside GenOffice

EliteOffice keeps nothing in common with an installed GenOffice:

| What                                               | GenOffice                                 | EliteOffice                                 |
| -------------------------------------------------- | ----------------------------------------- | ------------------------------------------- |
| App settings and open-documents registry           | `~/Library/Application Support/GenOffice` | `~/Library/Application Support/EliteOffice` |
| Command-line launcher, audit log, Genspark sign-in | `~/.genoffice`                            | `~/.eliteoffice`                            |
| Default save folder                                | `~/Documents/GenOffice`                   | `~/Documents/EliteOffice`                   |
| Local MCP server port                              | 3093                                      | 3094                                        |
| Linux package / install folder                     | `genoffice`, `/opt/GenOffice`             | `eliteoffice`, `/opt/EliteOffice`           |

EliteOffice's `genoffice` command line finds and starts EliteOffice (not GenOffice) for `open`, `render` and
PDF export, and the agent skill it installs names EliteOffice's paths. These names come from
`packages/electron-utils/src/brand.ts` and `@genoffice/i18n`'s `brandName`; both switch off under Vitest and
the e2e suite (`GENOFFICE_E2E`) so upstream's tests keep their expectations. The Genspark sign-in is not
copied from `~/.genoffice` (two apps holding one session could log each other out); sign in to Genspark in
EliteOffice once if you use it.
