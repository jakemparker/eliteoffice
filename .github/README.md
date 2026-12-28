# Octavo

**An AI office suite for Mac and Linux that runs its AI on the subscriptions you already pay for.**

Octavo is a personal fork of [GenOffice](https://github.com/genspark-ai/genoffice), the open-source AI
office suite (Docs, Sheets, Slides, PDF, Markdown, HTML and Whiteboard, each with a built-in AI agent).
It keeps everything GenOffice ships, follows its new releases every week, and adds one thing: the AI can
run through the official command-line programs you are already signed in to — **Claude Code, Codex,
Antigravity (Gemini) and Grok Build** — instead of an API key.

It was called EliteOffice until December 2026. Installed copies of EliteOffice update to Octavo by themselves
and keep their settings.

## ⬇ Download

**[Get the latest Octavo release](https://github.com/jakemparker/octavo/releases/latest)**, then
pick the file for your computer:

| Computer                             | File                          |
| ------------------------------------ | ----------------------------- |
| Mac with Apple Silicon (M1 or newer) | `Octavo-<version>-arm64.dmg`  |
| Linux, Debian / Ubuntu (x64)         | `octavo_<version>_amd64.deb`  |
| Linux, Fedora / RHEL / openSUSE      | `octavo-<version>.x86_64.rpm` |
| Linux, any other distro (x64)        | `Octavo-<version>.AppImage`   |

There are no Windows or Intel Mac builds. The `.zip` and `latest-*.yml` files on each release are for the
built-in updater; you don't need them.

**First install on a Mac:** open the dmg, drag Octavo into Applications, then right-click it and
choose **Open**. On newer macOS you may instead need **System Settings → Privacy & Security → Open
Anyway**. macOS asks once because Octavo is signed with its own self-signed certificate, not an Apple
Developer ID.

**First install on Linux:** `sudo apt install ./octavo_<version>_amd64.deb`, or
`sudo dnf install ./octavo-<version>.x86_64.rpm`, or make the AppImage executable
(`chmod +x`) and run it. The deb and rpm install as `octavo` under `/opt/Octavo`, so
they sit beside an installed GenOffice.

**Updates are automatic** on the Mac, the deb and the AppImage: Octavo checks for a new release when
it starts and every 4 hours, shows an update card, downloads the new version and restarts into it (the deb
asks for your password to install). The rpm is upgraded by installing the next release.

## AI with your own subscriptions

Pick one under **Settings → AI Model**. Install the program and sign in to it once in a terminal; no API key
is needed.

| Provider             | Program it runs | Sign in with                                |
| -------------------- | --------------- | ------------------------------------------- |
| Claude Code          | `claude`        | Claude Pro or Max (`claude`, then `/login`) |
| Codex CLI            | `codex`         | ChatGPT plan (`codex login`)                |
| Antigravity (Gemini) | `agy`           | Google account (sign in inside `agy`)       |
| Grok Build           | `grok`          | SuperGrok or X Premium+ (`grok login`)      |

Each AI turn starts the program in an empty temporary folder with its own tools, settings, plugins and MCP
servers turned off and API-key variables removed; Octavo keeps its own agent loop and makes the
document edits itself. Your use stays under each provider's own terms. Images are not sent to Grok.

GenOffice's other providers (Genspark sign-in and API keys for Anthropic, OpenAI, Gemini, DeepSeek and
others) are still available.

## How Octavo differs from GenOffice

|                     | GenOffice                              | Octavo                                                   |
| ------------------- | -------------------------------------- | -------------------------------------------------------- |
| AI subscriptions    | Codex CLI                              | Codex CLI, Claude Code, Antigravity (Gemini), Grok Build |
| Platforms           | macOS, Windows, Linux                  | Apple Silicon Macs and x64 Linux                         |
| Signing             | Apple Developer ID                     | Self-signed certificate (Mac); Linux packages unsigned   |
| Updates             | Genspark's update feed                 | This repository's Releases                               |
| Usage analytics     | Anonymous analytics in official builds | None: release builds carry no analytics credentials      |
| Downloadable fonts  | Curated font catalog                   | Not included (local font files still work)               |
| Default save folder | `~/Documents/GenOffice`                | `~/Documents/Octavo`                                     |

Everything else — the editors, file formats, the `genoffice` command-line tool and agent skill, the MCP
server — is GenOffice's, kept current by a weekly merge.

## Privacy

- **AI:** prompts and document content go to the provider you pick: through the Claude Code, Codex,
  Antigravity or Grok program on your Mac, to an API provider with your key, or to Genspark if you use the
  Genspark provider or its cloud tools.
- **Updates:** the app asks this repository's GitHub Releases for new versions.
- **No analytics:** Octavo release builds send no usage analytics.

GenOffice's own [privacy notice](../PRIVACY.md) describes its official builds; the analytics and font
catalog it mentions are not part of Octavo.

## Staying in step with GenOffice

Every Monday a workflow merges the latest GenOffice into a pull request. Once it is merged, a new
Octavo release is built and installed copies update themselves. Fork changes live in their own files
where possible, so upstream merges stay clean. Maintainer details — signing, versions, secrets, building
locally — are in [OCTAVO.md](../OCTAVO.md).

## Credits and license

- [GenOffice](https://github.com/genspark-ai/genoffice) by Genspark — the application this fork is built on.
- [IeumOffice](https://github.com/pblsketch/ieumoffice) — the Claude Code and Antigravity bridges are
  adapted from it.

Octavo is not affiliated with or endorsed by Genspark, Anthropic, OpenAI, Google or xAI. Like
GenOffice it is licensed under [Apache-2.0](../LICENSE); see [NOTICE](../NOTICE). GenOffice's `ee/`
folder, which carries its separate enterprise license, holds no code.
