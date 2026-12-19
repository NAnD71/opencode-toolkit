const fs = require('node:fs')
const path = require('node:path')
const dist = path.dirname(require.resolve('katex'))
const license = fs.readFileSync(path.join(dist, '../LICENSE'), 'utf8')
const katex = fs.readFileSync(path.join(dist, 'katex.min.js'), 'utf8')
const plugin = fs.readFileSync(path.join(__dirname, 'plugin.cjs'), 'utf8')
// Desktop's GUI loader accepts one self-contained CommonJS entry point.
fs.writeFileSync(path.join(__dirname, 'desktop.cjs'), `/* KaTeX\n${license}*/
function loadKatex() {
  const module = {exports:{}}
  const exports = module.exports
  ${katex}
  return module.exports
}
${plugin}`)
