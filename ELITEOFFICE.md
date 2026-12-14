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

## Building the Mac app

```bash
npm ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac
```

The app is not signed by Apple; open it the first time with right-click → Open.
