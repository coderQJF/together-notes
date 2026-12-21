import { adaptView } from './vapor-styles.mjs'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'

const [mode, target] = process.argv.slice(2)
const platform = { app: 'app-android', h5: 'h5', 'mp-weixin': 'mp-weixin' }[target]
if (!platform || !['dev','prepare','build'].includes(mode)) throw new Error('需要指定 build/dev/prepare 和 app/h5/mp-weixin')
const qa = target === 'h5' && process.env.NOTES_QA_BUILD === '1'
const reader = qa && process.env.NOTES_QA_READER === '1'
const project = resolve('dist/vapor', target === 'app' ? 'project' : reader ? 'reader' : qa ? 'qa' : target)
const out = resolve('dist', qa ? 'qa' : mode === 'dev' ? 'dev' : 'build', reader ? 'reader' : target)
const read = f => readFileSync(f, 'utf8')
const manifest = JSON.parse(read('src/manifest.json'))
const version = JSON.parse(read('package.json')).version
if (!manifest['uni-app-x']?.vapor || manifest.versionName !== version) throw new Error('请检查 Vapor 配置和版本号')
const api = process.env.VITE_API_BASE?.trim() || (target === 'h5' ? '/api' : 'https://notes.coder-f-nowork.cn/api')
if (target !== 'h5' && mode !== 'dev' && !/^https:\/\//.test(api)) throw new Error('移动端需要 HTTPS API 地址')
const defines = {
  VITE_APP_VERSION: version, VITE_API_BASE: api, VITE_PUBLIC_BASE_URL: process.env.VITE_PUBLIC_BASE_URL || '',
  VITE_QA_APP_LOGIN: '', VITE_QA_MP_CREDENTIAL: '', VITE_QA_READER_SAMPLE: ''
}
if (mode === 'dev' || qa) for (const key of Object.keys(defines)) if (key.startsWith('VITE_QA_')) defines[key] = process.env[key] || ''
mkdirSync(project, { recursive: true })
// Only replace generated source. Keep cloud packaging output in unpackage/release.
for (const name of readdirSync(project)) {
  if (name !== 'unpackage') rmSync(join(project, name), { recursive: true, force: true })
}
cpSync('src', project, { recursive: true, filter: file => !file.endsWith('.d.ts') && !file.endsWith('androidPrivacy.json') })
mkdirSync(join(project,'shared'),{recursive:true})
cpSync('server/novel-chapters.mjs',join(project,'shared/novel-chapters.mjs'))
cpSync('index.html', join(project, 'index.html'))
if (reader) {
  const pages = join(project,'pages.json')
  const config = read(pages).replace(/\/\/ #ifdef APP-ANDROID(?=\s*\{\s*"path": "pages\/library\/library")/, '// #ifdef H5')
  // Limit the reader fixture to its own two routes. The native game player
  // and its web-view dependencies do not belong in the mobile Web preview.
  writeFileSync(pages,config.replace(/(?=\s*\{\s*"path": "pages\/games\/games")/, '\n    // #endif\n    // #ifdef APP-ANDROID\n'))
}
if (target === 'h5') writeFileSync(join(project, '.vapor'), '')
const report = []
for (const file of readdirSync(project, {recursive: true})) {
  if (!/\.(?:[u]?vue|ts|uts)$/.test(file) || file.startsWith('unpackage')) continue
  const src = join(project, file)
  const dest = src.replace(/\.vue$/, '.uvue')
  if (src !== dest) renameSync(src, dest)
  const contents = read(dest).replaceAll('../../server/novel-chapters.mjs','../shared/novel-chapters.mjs').replace(/\.vue(?=['"])/g,'.uvue')
    .replace(/import\.meta\.env\??\.(VITE_\w+)/g, (_, key) => {
      if (!(key in defines)) throw new Error('未声明的编译参数 ' + key)
      return JSON.stringify(defines[key])
    })
  writeFileSync(dest, dest.endsWith('.uvue') ? adaptView(contents, dest, target, report) : contents)
}
if (target === 'app') writeFileSync(resolve('dist/vapor/android-css-review.json'), JSON.stringify(report,null,2))
console.log('小记', version, platform, relative('.',project))
if (mode === 'prepare') process.exit(0)
const home = process.env.HBUILDERX_HOME || (existsSync('.toolchain/HBuilderX') ? resolve('.toolchain/HBuilderX') : resolve('../hx/HBuilderX'))
const plugins = join(home, 'plugins')
const cli = join(plugins, 'uniapp-cli-vite')
const bin = join(cli,'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js')
if (!existsSync(bin)) throw new Error('请用 HBUILDERX_HOME 指向已安装 uniapp-cli-vite 和 uniapp-uts-v1 的 HBuilderX 5.39 目录')
const node = join(plugins, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
const env = { ...process.env, UNI_INPUT_DIR: project, UNI_OUTPUT_DIR: out, UNI_HBUILDERX_PLUGINS: plugins,
  ...(target === 'app' ? {UNI_APP_PLATFORM:'android', UNI_APP_X_DOM2_DYNAMIC:'true'} : {}), UNI_APP_X:'true', UNI_APP_X_VAPOR_RENDER_TARGET: 'bytecode', UNI_APP_X_VAPOR:target === 'mp-weixin' ? 'false' : 'true' }
const result = spawnSync(existsSync(node) ? node : process.execPath, [bin, ...(mode === 'build' ? ['build'] : []), '-p', platform], {
  cwd: cli, env, stdio: 'inherit', windowsHide: true
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
