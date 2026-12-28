// Octavo is a fork of GenOffice and was called EliteOffice: finds text that would
// show either name in the app. Upstream merges bring new strings with "GenOffice"
// in them. A string is fine when it runs through brandName / brandText /
// brandSkillText, sits in a dictionary read through createI18n, or is only written
// to the log. Everything else is listed in ALLOWED with the reason, or is an error.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'

const BRANDING = new Set(['brandName', 'brandText', 'brandSkillText'])
const LOGGING = /^(console\.\w+|log|warn|logger\.\w+)$/

/** file (or folder ending in /) → why its strings may say GenOffice */
const ALLOWED = JSON.parse(
  readFileSync(new URL('./product-name-allowed.json', import.meta.url), 'utf8'),
)

const files = spawnSync('git', ['ls-files', '-z', 'apps', 'packages'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .stdout.split('\0')
  .filter((f) => /^(apps|packages)\/[^/]+\/src\/.+\.(ts|tsx|html)$/.test(f))

if (files.length < 500) {
  console.error(`Only ${files.length} source files found: run this in the full checkout.`)
  process.exit(1)
}

const allowedBy = (file) =>
  Object.keys(ALLOWED).find((key) => (key.endsWith('/') ? file.startsWith(key) : file === key))

const found = []
const used = new Set()

function report(file, line, text) {
  const key = allowedBy(file)
  if (key) used.add(key)
  else found.push(`${file}:${line}  ${text.trim().replace(/\s+/g, ' ').slice(0, 110)}`)
}

function isHandled(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isCallExpression(at)) continue
    const callee = at.expression.getText()
    if (BRANDING.has(callee) || LOGGING.test(callee)) return true
  }
  return false
}

const NAMES = /GenOffice|EliteOffice/

for (const file of files) {
  const source = readFileSync(file, 'utf8')
  if (!NAMES.test(source)) continue
  if (file.endsWith('.html')) {
    source.split('\n').forEach((text, i) => {
      if (NAMES.test(text.replace(/<!--.*?-->/g, ''))) report(file, i + 1, text)
    })
    continue
  }
  // a dictionary's strings are branded as createI18n hands them out
  const isDictionary = /\bcreateI18n\b/.test(source) || /\/i18n\//.test(file)
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const visit = (node) => {
    const text =
      ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)
        ? node.text
        : null
    if (text !== null && NAMES.test(text) && !isHandled(node)) {
      const upstreamOnly = !text.includes('EliteOffice')
      if (!(isDictionary && upstreamOnly))
        report(file, tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
}

for (const key of Object.keys(ALLOWED))
  if (!used.has(key))
    found.push(`tools/product-name-allowed.json: "${key}" allows nothing any more`)

if (found.length > 0) {
  console.error('Text that would show the GenOffice or EliteOffice name in Octavo:\n')
  for (const item of found) console.error(`  ${item}`)
  console.error(
    '\nWrap it in brandName() (@genoffice/i18n) or brandText() (@genoffice/electron-utils/brand),\n' +
      'or add the file to tools/product-name-allowed.json with the reason.',
  )
  process.exit(1)
}
console.log('No stray product names.')
