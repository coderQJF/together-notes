import { readFileSync, writeFileSync, mkdirSync, rmSync, globSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'

// vue-tsc 1.x ignores .uvue even in include/extension lists. Give it a mirror
// with .vue filenames. Only the original .uvue is fed to the DCloud compiler.
const root = resolve('dist/typecheck')
rmSync(root, { recursive: true, force: true })
const read = file => readFileSync(file, 'utf8')
const write = (name, text) => {
  const file = resolve(root,name)
  mkdirSync(dirname(file), {recursive:true})
  writeFileSync(file,text)
}
const config = JSON.parse(read('tsconfig.json'))
delete config.vueCompilerOptions
config.include = config.include.map(pattern => pattern.replace('.uvue','.vue'))
write('tsconfig.json', JSON.stringify(config))
let count = 0
for (const file of globSync(['src/**/*.ts','src/**/*.uvue','src/main.uts','server/novel-chapters.d.mts'])) {
  if (file.endsWith('.uvue')) count++
  write(file.replace(/\.uvue$/,'.vue').replace(/main\.uts$/,'main.ts'),read(file).replace(/\.uvue\b/g,'.vue'))
}
const result = spawnSync(process.execPath, ['node_modules/vue-tsc/bin/vue-tsc.js','--noEmit','--project',root,'--listFiles'], {
  encoding:'utf8', windowsHide:true, maxBuffer: 16 * 1024 * 1024
})
if (result.error) throw result.error
const lines = result.stdout.split(/\r?\n/)
const checked = lines.filter(line => /[/\\]typecheck[/\\]src[/\\].+\.vue(?:\.ts)?$/.test(line)).length
console.log('vue-tsc checked ' + checked + '/' + count + ' uvue files')
if (checked !== count || !count) throw new Error('vue-tsc 未检查完整的 uvue 页面和组件')
if (result.status) {
  console.error(lines.filter(line=> !/^(?:[A-Za-z]:)?[\\/]/.test(line)).join('\n').replaceAll('dist/typecheck/src/', 'src/').replaceAll('.vue(','.uvue('))
  if (result.stderr) console.error(result.stderr)
  process.exitCode = result.status
}
