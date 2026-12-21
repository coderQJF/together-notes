// Isolated CI probe for the dependency lock on the 5.26 compatibility branch only.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

if (process.env.GITHUB_REF !== 'refs/heads/fix/app-sdk-526-0.11.3') process.exit(0)
const before = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const target = '3.0.0-5020620260917001'
for (const deps of [pkg.dependencies, pkg.devDependencies]) {
  for (const key of Object.keys(deps)) {
    if (key.startsWith('@dcloudio/') && deps[key].includes('5020420260813003')) deps[key] = target
  }
}
delete pkg.scripts['pretype-check']
writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n')
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {stdio:'inherit'})
const raw = readFileSync('package-lock.json', 'utf8')
const after = JSON.parse(raw)
const keys = new Set([...Object.keys(after.packages), ...Object.keys(before.packages)])
for (const k of keys) {
  if (!k || JSON.stringify(after.packages[k]) === JSON.stringify(before.packages[k])) continue
  const item = after.packages[k] || null
  if (item?.resolved) assert.equal(new URL(item.resolved).origin, 'https://registry.npmjs.org')
  console.log('LOCKDELTA ' + JSON.stringify([k,item]))
}
console.log('LOCKORDER '+ JSON.stringify(Object.keys(after.packages).filter(k=>!before.packages[k]).map(k=>[k,Object.keys(after.packages).indexOf(k)])))
console.log('LOCKCHECK ' + createHash('sha256').update(raw).digest('hex'))
execFileSync('npm', ['ci','--no-audit','--no-fund'], {stdio:'inherit'})
const plugin = JSON.parse(readFileSync('node_modules/@dcloudio/vite-plugin-uni/package.json', 'utf8'))
console.log('COMPILER', plugin.version, plugin['uni-app']?.compilerVersion)
assert.equal(plugin['uni-app']?.compilerVersion, '5.26')
