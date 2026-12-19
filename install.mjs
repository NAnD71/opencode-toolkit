import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode')
const file = path.join(dir, 'opencode.json')
const desktop = process.argv.includes('--desktop')
const names = desktop ? ['session-scroll-memory', 'session-math-fix'] : ['session-handoff', 'imagegen']
const plugins = names.filter(name => {
  const local = path.join(dir, 'plugins', name)
  if (!desktop || !fs.existsSync(local)) return true
  console.log('Using existing plugin:', local)
  return false
}).map(name => path.join(root, name))
const skills = desktop ? [] : ['tripo', 'imagegen'].map(name => path.join(root, name, 'skills'))
if (!desktop && !fs.existsSync(path.join(root, 'imagegen/node_modules/sharp'))) throw Error('Run npm ci --prefix imagegen first')
if (!plugins.length) process.exit(0)
if (!fs.existsSync(file) && fs.existsSync(file + 'c')) throw Error('JSONC: follow the manual setup in README.md')
let config = { $schema: 'https://opencode.ai/config.json' }
if (fs.existsSync(file)) {
  try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw Error('Cannot parse opencode.json. No changes made.') }
}
const before = JSON.stringify(config)
config.plugins ??= []
if (!desktop) config.skills ??= []
const old = path.resolve(root, '../opencode-session-handoff')
for (const [i, entry] of config.plugins.entries()) {
  const pkg = typeof entry === 'string' ? entry : entry.package
  if (!desktop && pkg === old) config.plugins[i] = typeof entry === 'string' ? plugins[0] : { ...entry, package: plugins[0] }
}
for (const pkg of plugins) {
  if (!config.plugins.some(e => (e.package ?? e) === pkg)) config.plugins.push(pkg)
}
for (const folder of skills) if (!config.skills.includes(folder)) config.skills.push(folder)
if (JSON.stringify(config) !== before) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
  console.log('Updated', file)
} else console.log('Already configured:', file)
