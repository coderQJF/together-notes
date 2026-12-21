import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { VAPOR_UPDATE_PATH } from '../src/services/app-update-rules.ts'
import { readAppTarget, verifyAppBuild, verifyVaporScript } from './verify-app-build.mjs'

// HBuilder's Vapor exporter wraps the www/ ZIP in Zstandard. Read it in memory
// and publish the original bytes unchanged. A classic ZIP is never a fallback.
export function verifyAndroidWgt(bytes, target) {
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0xfd2fb528) throw new Error('需要 HBuilder 导出的 Zstandard 格式 Vapor WGT')
  const zip = new AdmZip(zstdDecompressSync(bytes, { maxOutputLength: 256 * 1024 * 1024 }))
  const names = new Set()
  let bytecode = false
  for (const entry of zip.getEntries()) {
    const name = entry.entryName
    if (!name.startsWith('www/') || name.includes('\\') || name.split('/').includes('..') || names.has(name)) {
      throw new Error(`WGT 文件路径异常：${name}`)
    }
    names.add(name)
    if (/^www\/bytes\/.+\.bytes$/.test(name) && entry.header.size > 0) bytecode = true
  }
  if (!bytecode) throw new Error('WGT 缺失 Vapor 字节码')
  for (const file of ['app-service.js', 'app-config.js']) {
    verifyVaporScript(zip.readAsText('www/' + file), file)
  }
  const manifest = zip.readFile('www/manifest.json')
  if (!manifest?.length) throw new Error('WGT 缺失 manifest.json')
  const compiled = JSON.parse(manifest.toString('utf8'))
  verifyAppBuild(compiled, target)
  return compiled['uni-app-x']
}

export async function packageAppUpdate() {
  const target = await readAppTarget()
  const { appId, version, updateConfig } = target
  const project = resolve(process.env.VAPOR_PROJECT_DIR || 'dist/vapor/project')
  const source = resolve(project, 'unpackage/release/app-android', appId + '.wgt')
  const bytes = await readFile(source).catch(error => {
    if (error.code !== 'ENOENT') throw error
    throw new Error(`找不到 ${source}，请先在 HBuilder 中为 Android 发行 Vapor WGT`)
  })
  const compiler = verifyAndroidWgt(bytes, target)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const name = `${appId}-${version}-${sha256.slice(0, 12)}.wgt`
  const latest = {
    appId,
    resourceVersion: version,
    compilerVersion: compiler.compilerVersion,
    compilerRuleVersion: compiler.compilerRuleVersion,
    minRuntimeVersion: compiler.minRuntimeVersion,
    nativeMinVersion: updateConfig.nativeMinVersion,
    wgtUrl: `${VAPOR_UPDATE_PATH}/${name}`,
    sha256,
    size: bytes.length,
    releaseNotes: String(updateConfig.releaseNotes || ''),
    mandatory: updateConfig.mandatory === true,
  }
  const output = resolve('dist/build/h5', VAPOR_UPDATE_PATH.slice(1))
  await mkdir(output, { recursive: true })
  await writeFile(resolve(output, name), bytes)
  const temp = resolve(output, `latest.${process.pid}.tmp`)
  await writeFile(temp, `${JSON.stringify(latest, null, 2)}\n`)
  await rename(temp, resolve(output, 'latest.json'))
  console.log(`已校验并复制 Android Vapor WGT：${name} (${bytes.length} bytes)`)
}

if (import.meta.main) await packageAppUpdate()
