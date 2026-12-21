import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// DCloud release 5.39.2026120809 bundles both compiler plugins on these platforms.
// Keep URLs and hashes pinned together so a new release cannot change CI output.
const release = '5.39.2026120809'
const windows = process.platform === 'win32'
if (!['linux', 'win32'].includes(process.platform) || process.arch !== 'x64') {
  throw new Error('自动安装仅支持 Linux x64 和 Windows x64，其他平台请设置 HBUILDERX_HOME')
}

const root = fileURLToPath(new URL('../.toolchain/', import.meta.url))
const target = join(root, 'HBuilderX')
const suffix = windows ? 'zip' : 'linux_x64.full.tar.gz'
const url = `https://download1.dcloud.net.cn/download/HBuilderX.${release}.${suffix}`
const sha256 = windows
  ? '64ef4051c34146a79343255bff1f6e6e1201a7b6accecbbe1e7eff90d70b94cc'
  : '1b65437fd076fe4cefb1b29f6bd6bcc097250560c185cdc137f6df39a3883c51'

function check(home) {
  const plugins = join(home, 'plugins')
  const versions = {
    about: release,
    'uniapp-cli-vite': '5.39.2026120713.2644',
    'uniapp-uts-v1': '5.39.2026120819.5854'
  }
  for (const [name, version] of Object.entries(versions)) {
    const pkg = JSON.parse(readFileSync(join(plugins, name, 'package.json'), 'utf8'))
    if (pkg.version !== version) throw new Error(name + ' 版本不匹配，需要 ' + version)
  }
  for (const file of [
    'uniapp-cli-vite/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
    'uniapp-uts-v1/node_modules/@dcloudio/uni-uts-v1/package.json',
    windows ? 'node/node.exe' : 'node/node'
  ]) {
    if (!existsSync(join(plugins, file))) throw new Error('工具链缺少 ' + file)
  }
}

async function install() {
  mkdirSync(root, { recursive: true })
  const stage = mkdtempSync(join(root, 'hbuilder-'))
  const archive = join(stage, 'hx.' + suffix)
  const home = join(stage, 'HBuilderX')
  const options = { stdio: 'inherit', windowsHide: true }
  try {
    console.log('下载', url)
    execFileSync(windows ? 'curl.exe' : 'curl', [
      '--fail', '--location', '--silent', '--show-error', '--proto', '=https',
      '--retry', '3', '--connect-timeout', '30', '--output', archive, url
    ], options)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    if (hash.digest('hex') !== sha256) throw new Error('HBuilderX SHA-256 校验未通过，已停止安装')
    execFileSync(windows ? 'tar.exe' : 'tar', ['-xf', archive, '-C', stage], options)
    check(home)
    renameSync(home, target)
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (existsSync(target)) check(target)
else await install()
console.log('HBuilderX', release, target)
