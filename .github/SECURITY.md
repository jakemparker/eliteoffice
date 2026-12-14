# Security

EliteOffice is a personal fork of [GenOffice](https://github.com/genspark-ai/genoffice), maintained by one
person on a best-effort basis.

- **A problem in EliteOffice's own additions** — the Claude Code, Antigravity and Grok Build bridges
  (`packages/ai-provider/src/cli-subscriptions/`), the release and signing workflow, or the update feed:
  report it privately through this repository's
  [security advisory form](https://github.com/jakemparker/eliteoffice/security/advisories/new). Please
  don't open a public issue or pull request with exploit details.
- **A problem in GenOffice itself** (the editors, file parsing, the `genoffice` command line, the MCP
  server): report it to GenOffice through
  [its security policy](https://github.com/genspark-ai/genoffice/blob/main/SECURITY.md); EliteOffice picks
  up the fix in its weekly merge.

Only the latest EliteOffice release is supported. Installed copies update themselves, so a fix reaches
them with the next release.
