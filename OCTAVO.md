# Octavo

Octavo is a personal fork of [GenOffice](https://github.com/genspark-ai/genoffice) that keeps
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

`.github/workflows/sync-upstream.yml` runs every day (or from the Actions tab). It merges
`genspark-ai/genoffice` main into a `sync/upstream-…` branch and opens a PR. If the merge conflicts it
opens an issue (or fails the run) listing the files. Add a repository secret `SYNC_TOKEN` (a fine-grained
token for this repo with Contents, Pull requests, Issues and Workflows read/write) so it can push
upstream's workflow changes and start CI on its PRs.

To keep merges easy, fork changes live in new files where possible; edits to upstream files stay small.

Locally:

```bash
git fetch upstream && git merge upstream/main
```

## App icon

The Mac app icon follows the light or dark icon setting of macOS 26 and later. Its source is
`apps/shell/build/icon-mac.icon`; the packaged app ships the compiled `icon-mac.car`, so a build needs no
Xcode 26. After changing the source, compile it again (Xcode 26 or later):

```bash
cd apps/shell/build && T=$(mktemp -d) && cp -R icon-mac.icon "$T/Icon.icon" && xcrun actool "$T/Icon.icon" --compile "$T" --app-icon Icon --include-all-app-icons --output-partial-info-plist "$T/i.plist" --target-device mac --platform macosx --minimum-deployment-target 26.0 && cp "$T/Assets.car" icon-mac.car
```

Windows and Linux have one app icon for both themes. The logo inside the app has a light and a dark version.

## Releases and auto-update

`.github/workflows/release-mac.yml` runs on every push to `main`. It builds the Apple Silicon app (signed
with the "EliteOffice Self-Signed" certificate) and the x64 Linux AppImage, deb and rpm (installed as
`octavo` under `/opt/Octavo`, see `apps/shell/build/octavo-linux.cjs`), then publishes them
as one GitHub Release with `latest-mac.yml` and `latest-linux.yml`. Run it by hand with "publish" off to
build and check without releasing. Installed copies use GenOffice's own updater pointed at
`https://github.com/jakemparker/octavo/releases/latest/download`: on launch and every 4 hours they
check for a newer version, show the "A new version is available" card, download it and restart into it.

Versions are GenOffice's `X.Y.Z` turned into `X.Y.(Z*10000 + run number)`, so every release is newer than
the last.

Signing uses a self-signed certificate (no Apple Developer ID). The build skips electron-builder's own
signing and `apps/shell/build/octavo-self-sign.cjs` signs the app before the dmg and zip are made.
macOS only lets an update replace the app when it is signed with the **same** certificate, so keep the
certificate: losing it means every installed copy has to be reinstalled by hand once.

Repository secrets:

| Secret                          | Value                                |
| ------------------------------- | ------------------------------------ |
| `ELITEOFFICE_SIGN_P12`          | base64 of the certificate's `.p12`   |
| `ELITEOFFICE_SIGN_P12_PASSWORD` | the `.p12` password                  |
| `SYNC_TOKEN`                    | see "Staying in step with GenOffice" |

First install on a Mac: open the dmg, drag Octavo to Applications, then right-click it and choose
Open (macOS may instead ask you to allow it under System Settings → Privacy & Security). Updates after
that install themselves.

### When GitHub has no Mac

GitHub often has no Mac free for this public repository. The run then gives up after about 15 minutes and
publishes nothing. In that case, release from an Apple Silicon Mac that has the certificate in
`~/.eliteoffice-signing` (`cert.p12` and `p12-password.txt`) and is signed in with `gh`:

```bash
npm run release:mac
```

It builds the newest merged commit in a temporary folder, signs it, takes the Linux packages from GitHub's
run, checks every file and opens the app with a temporary home folder. It waits for GitHub's run to give up,
so the two never both publish, and it asks for the version number before publishing. Files go to a draft
first, which only becomes the latest release once GitHub has all of them intact. The build, the temporary
keychain and an unfinished draft are removed however it ends.

`npm run release:mac -- --practice` does the same without publishing. The code is
`scripts/octavo-release-mac.mjs`; the release text and file names must stay the same as in the workflow,
which `apps/shell/tests/octavo-release.test.ts` checks.

## Building the Mac app locally

```bash
npm ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac
```

A local build is unsigned and has no update feed unless `OCTAVO_SIGN_IDENTITY`,
`OCTAVO_SIGN_KEYCHAIN` and `GENOFFICE_UPDATE_URL` are set as in the release workflow.

## The old name

Octavo was called EliteOffice until December 2026. These keep the old name on purpose: installed copies
only accept an update that has the same app ID and certificate.

- app ID `com.jakemparker.eliteoffice` (`apps/shell/electron-builder.cjs`)
- the certificate "EliteOffice Self-Signed" and the two `ELITEOFFICE_SIGN_…` repository secrets

At its first start Octavo moves the settings folders to the new name and leaves links at the old paths
(`packages/electron-utils/src/adopt-old-folder.ts`). `~/Documents/EliteOffice` is never moved: it stays the
default save folder where it exists. The Linux packages replace the `eliteoffice` package.

The macOS updater renames `EliteOffice.app` to `Octavo.app`. At its next start Octavo points the `genoffice`
command and the entries in Claude Code, Codex and other assistants at the new path
(`apps/shell/src/main/old-app-path.ts`).

The command line is `octavo`. Its name before, `genoffice`, ships beside it, so links and assistants set up
earlier keep working; a new installation only links `octavo`. The skill and the MCP server entry carry the new
name too: updating the skill, or `octavo mcp install`, replaces the entry Octavo wrote under the old one and
never touches GenOffice's. The launchers are made from upstream's at build time (`apps/shell/build/octavo-cli.cjs`);
the names shown come from `packages/i18n/src/command-name.ts`.

Never create a new repository called `eliteoffice` in this account: installed copies look for updates at the
old address, which GitHub redirects here only while that name is unused.

`npm run check:product-name` (also in CI) looks for text that would show either old name in the app.

## Running beside GenOffice

Octavo keeps nothing in common with an installed GenOffice:

| What                                               | GenOffice                                 | Octavo                                 |
| -------------------------------------------------- | ----------------------------------------- | -------------------------------------- |
| App settings and open-documents registry           | `~/Library/Application Support/GenOffice` | `~/Library/Application Support/Octavo` |
| Command-line launcher, audit log, Genspark sign-in | `~/.genoffice`                            | `~/.octavo`                            |
| Default save folder                                | `~/Documents/GenOffice`                   | `~/Documents/Octavo`                   |
| Local MCP server port                              | 3093                                      | 3094                                   |
| Linux package / install folder                     | `genoffice`, `/opt/GenOffice`             | `octavo`, `/opt/Octavo`                |
| Command, agent skill and MCP server name           | `genoffice`                               | `octavo`                               |

Octavo's command line finds and starts Octavo (not GenOffice) for `open`, `render` and
PDF export, and the agent skill it installs names Octavo's paths. These names come from
`packages/electron-utils/src/brand.ts` and `@genoffice/i18n`'s `brandName`; both switch off under Vitest and
the e2e suite (`GENOFFICE_E2E`) so upstream's tests keep their expectations. The Genspark sign-in is not
copied from `~/.genoffice` (two apps holding one session could log each other out); sign in to Genspark in
Octavo once if you use it.
