import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renameCommandInSource } from '../build.mjs'

// The command's new name, as the packaged app has it: branding is off under
// Vitest, so it is switched on before the modules load.
let dir: string
beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITEST', '')
  vi.stubEnv('GENOFFICE_E2E', '')
  dir = mkdtempSync(join(tmpdir(), 'octavo-command-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

describe('assistants set up under the old command name', () => {
  const launch = {
    command: '/Applications/Octavo.app/Contents/Resources/cli/octavo',
    args: ['mcp'],
  }
  const app = (name: string) => ({
    command: `/Applications/${name}.app/Contents/Resources/cli/genoffice`,
    args: ['mcp'],
  })

  async function run(args: string[]) {
    const { runCli } = await import('../src/cli')
    const out: string[] = []
    const code = await runCli([...args, '--json'], {
      env: { ...process.env, GENOFFICE_HOME: dir, HOME: dir },
      io: { stdout: (t) => out.push(t), stderr: (t) => out.push(t) },
    })
    return { code, json: JSON.parse(out.join('\n')) }
  }

  it('moves this app’s entry to the new name and leaves the other servers', async () => {
    const file = join(dir, '.claude.json')
    mkdirSync(join(dir, '.claude'))
    put(file, JSON.stringify({ mcpServers: { genoffice: app('Octavo'), other: { command: 'x' } } }))
    const listed = await run(['mcp', 'list'])
    expect(
      listed.json.detail.agents.find((a: { agent: string }) => a.agent === 'claude-code'),
    ).toMatchObject({ registered: true, status: 'stale' })
    const done = await run(['mcp', 'install', 'claude-code'])
    expect(done.json.summary).toBe('registered octavo mcp for claude-code (updated)')
    const { mcpServers } = JSON.parse(readFileSync(file, 'utf-8'))
    expect(Object.keys(mcpServers).sort()).toEqual(['octavo', 'other'])
    await run(['mcp', 'uninstall', 'claude-code'])
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf-8')).mcpServers)).toEqual(['other'])
  })

  it('never touches the entry of an installed GenOffice', async () => {
    const file = join(dir, '.claude.json')
    mkdirSync(join(dir, '.claude'))
    put(file, JSON.stringify({ mcpServers: { genoffice: app('GenOffice') } }))
    await run(['mcp', 'install', 'claude-code'])
    await run(['mcp', 'uninstall', 'claude-code'])
    expect(JSON.parse(readFileSync(file, 'utf-8')).mcpServers).toEqual({
      genoffice: app('GenOffice'),
    })
  })

  it('knows the old entry in Codex and DSH files too', async () => {
    const m = await import('../src/agent-mcp')
    const toml = put(
      join(dir, 'config.toml'),
      `model = "x"\n\n[mcp_servers.genoffice]\ncommand = "${app('EliteOffice').command}"\nargs = ["mcp"]\n`,
    )
    const yaml = put(
      join(dir, 'cordis.patch.yml'),
      `- insert:\n  - id: mcp-genoffice\n    config:\n      serverName: genoffice\n      command: ${app('EliteOffice').command}\n      args: ['mcp']\n`,
    )
    for (const [id, file] of [
      ['codex', toml],
      ['dsh', yaml],
    ] as const) {
      expect(m.readOldMcpEntry(id, file, launch)).toBe(true)
      expect(m.readMcpEntry(id, file, launch).status).toBe('absent')
      m.writeMcpEntry(id, file, launch)
      expect(m.removeMcpEntry(id, file, 'genoffice')).toBe(true)
      expect(m.readMcpEntry(id, file, launch).status).toBe('registered')
      expect(readFileSync(file, 'utf-8')).not.toContain('genoffice')
    }
    expect(readFileSync(toml, 'utf-8')).toContain('model = "x"')
  })
})

describe('the skill under its old name', () => {
  const raw = Buffer.from(
    '---\nname: genoffice\nmetadata:\n  version: 1.2.3\n---\nRun `genoffice --version` or `"<dir>/genoffice"`; see genoffice#12.\n',
  )

  it('is replaced by an update, and an edited or foreign copy stays', async () => {
    const s = await import('../src/agent-skills')
    const bundled = s.bundledSkillFrom(raw)
    expect(bundled.text).toContain('name: octavo')
    expect(bundled.text).toContain('Run `octavo --version` or `"<dir>/octavo"`; see genoffice#12.')

    const old = put(join(dir, 'genoffice', 'SKILL.md'), 'old text')
    const ledger = {
      [old]: { version: '1.0.0', sha256: s.sha256('old text'), at: '', channel: 'app' as const },
    }
    expect(s.readInstallState(dir, bundled, ledger)).toMatchObject({
      status: 'outdated',
      older: true,
    })
    s.installSkill(dir, bundled, ledger)
    expect(existsSync(join(dir, 'genoffice'))).toBe(false)
    expect(Object.keys(ledger)).toEqual([join(dir, 'octavo', 'SKILL.md')])
    expect(s.readInstallState(dir, bundled, ledger).status).toBe('installed')

    put(old, 'somebody else’s')
    expect(s.uninstallSkill(dir, ledger)).toBe(true)
    expect(readFileSync(old, 'utf-8')).toBe('somebody else’s')
  })
  it('counts as the current copy while old per-tool ones are cleaned up', async () => {
    const s = await import('../src/agent-skills')
    const shared = put(join(dir, '.agents', 'skills', 'genoffice', 'SKILL.md'), 'old text')
    const entry = {
      version: '1.0.0',
      sha256: s.sha256('old text'),
      at: '',
      channel: 'app' as const,
    }
    expect(s.currentSkillInstalled({ [shared]: entry }, {}, dir)).toBe(true)
    expect(s.currentSkillInstalled({}, {}, dir)).toBe(false)
  })
})

describe('the command', () => {
  it('is renamed in the messages the bundle prints, not in code or data', () => {
    expect(
      renameCommandInSource(
        "say('run `genoffice docs read <file>`'); const NAME = 'genoffice'; import x from '@genoffice/i18n'; join(dir, 'genoffice.cjs')",
      ),
    ).toBe(
      "say('run `octavo docs read <file>`'); const NAME = 'genoffice'; import x from '@genoffice/i18n'; join(dir, 'genoffice.cjs')",
    )
  })

  it('names itself octavo, and picks the launcher the folder has', async () => {
    const { runCli } = await import('../src/cli')
    const out: string[] = []
    await runCli(['--help'], { io: { stdout: (t) => out.push(t), stderr: () => {} } })
    await runCli(['guide', 'slides'], { io: { stdout: (t) => out.push(t), stderr: () => {} } })
    expect(out.join('\n')).toContain('Usage: octavo <command>')
    expect(out.join('\n')).toContain('octavo guide slides design')
    expect(out.join('\n')).not.toContain('genoffice')
    const { launcherIn } = await import('../src/install')
    expect(launcherIn(dir, 'darwin')).toBe(join(dir, 'genoffice'))
    put(join(dir, 'octavo'), '')
    expect(launcherIn(dir, 'darwin')).toBe(join(dir, 'octavo'))
  })
})
