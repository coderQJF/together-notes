import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'acorn'
import { transformSync } from 'esbuild'

// WeChat rejects newer syntax such as ?? at upload time. Its ES6 compiler
// also hoists block-scoped variables in the generated login code. Keep
// lexical scope and CommonJS intact, lowering only incompatible scripts.
const root = 'dist/build/mp-weixin'
const scripts = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.js'))
const syntax = { ecmaVersion: 2017, sourceType: 'script' }
let changed = 0
for (const name of scripts) {
  const path = join(root, name)
  const source = readFileSync(path, 'utf8')
  try {
    parse(source, syntax)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    const { code } = transformSync(source, {
      sourcefile: name, target: 'es2017', charset: 'utf8',
      minifyWhitespace: true, legalComments: 'inline',
    })
    parse(code, { ...syntax, sourceFile: name })
    writeFileSync(path, code)
    changed++
  }
}
console.log(`微信 ES2017 语法检查通过，共 ${scripts.length} 个脚本，转换 ${changed} 个`)
