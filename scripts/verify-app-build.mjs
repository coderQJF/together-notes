import { readFile, readdir } from 'node:fs/promises'
import ts from 'typescript'
import { resolve } from 'node:path'
import { compareVersions } from '../src/services/app-update-rules.ts'

const appVersion = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/
const sdkVersion = /^\d+\.\d+(?:\.\d+)*$/

// Vapor's default Android engine cannot parse Unicode property escapes.
// Inspect literals in the emitted JS, not strings used for feature detection.
export function verifyVaporScript(source, file) {
  if (!source) throw new Error('缺失 Android Vapor 启动资源 ' + file)
  if (!/\\[pP]\{/.test(source)) return
  const script = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  function visit(node) {
    if (ts.isRegularExpressionLiteral(node) && /\/[a-z]*[uv][a-z]*$/.test(node.text)
        && /(?:^|[^\\])(?:\\\\)*\\[pP]\{/.test(node.text)) {
      throw new Error(file + ' 含有 Android Vapor 无法解析的 Unicode 属性正则表达式')
    }
    ts.forEachChild(node, visit)
  }
  visit(script)
}

export function verifyAppBuild(compiled, { appId, version, versionCode, nativeRuntimeVersion, compilerRuleVersion }) {
  if (!appId || compiled?.id !== appId) throw new Error('构建产物的 AppID 与源清单不一致')
  if (!version || compiled.version?.name !== version || String(compiled.version.code) !== String(versionCode)) {
    throw new Error('构建产物的资源版本不一致，请重新构建 App')
  }
  const x = compiled['uni-app-x']
  if (x?.vapor !== true || compiled.plus || compiled['app-ios'] || compiled['app-harmony'] || compiled['app-wgtu']) {
    throw new Error('仅支持 Android Vapor 完整资源包')
  }
  if (!Number.isSafeInteger(compilerRuleVersion) || compilerRuleVersion <= 0 || x.compilerRuleVersion !== compilerRuleVersion) {
    throw new Error('Vapor 字节码编译规则版本与原生基座不匹配')
  }
  if (!sdkVersion.test(nativeRuntimeVersion) || x.compilerVersion !== nativeRuntimeVersion
      || !sdkVersion.test(x.minRuntimeVersion) || compareVersions(x.minRuntimeVersion, nativeRuntimeVersion) > 0) {
    throw new Error(`App 编译器 ${x.compilerVersion || '未知'} 与目标原生 SDK ${nativeRuntimeVersion || '未配置'} 不兼容`)
  }
}

export async function readAppTarget() {
  const [pkg, source, updateConfig] = await Promise.all(
    ['package.json', 'src/manifest.json', 'app-update.json'].map(async path => JSON.parse(await readFile(path, 'utf8'))),
  )
  const { appid: appId, versionName: version, versionCode } = source
  if (!/^__UNI__[A-Z0-9]{6,32}$/i.test(appId)) throw new Error('无效的 DCloud AppID')
  if (source['uni-app-x']?.vapor !== true) throw new Error('manifest.json 未启用 Vapor')
  if (!appVersion.test(version) || version !== pkg.version || !/^[1-9]\d*$/.test(versionCode)) {
    throw new Error('请核对 package.json 和 manifest.json 中的版本号')
  }
  const { nativeMinVersion, nativeRuntimeVersion, compilerRuleVersion } = updateConfig
  if (!appVersion.test(nativeMinVersion) || compareVersions(nativeMinVersion, '1.4.0') < 0 || compareVersions(nativeMinVersion, version) > 0) {
    throw new Error('安卓 1.4.0 之前的基座缺少 WGT 解压组件，最低原生版本必须在 1.4.0 与当前资源版本之间')
  }
  return { appId, version, versionCode, nativeRuntimeVersion, compilerRuleVersion, updateConfig }
}

export async function readVerifiedAppBuild() {
  const target = await readAppTarget()
  const dir = resolve('dist/build/app')
  const compiled = JSON.parse(await readFile(resolve(dir, 'manifest.json'), 'utf8'))
  verifyAppBuild(compiled, target)
  for (const file of ['app-service.js', 'app-config.js']) {
    verifyVaporScript(await readFile(resolve(dir, file), 'utf8'), file)
  }
  const bytecode = await readdir(resolve(dir, 'bytes'), { recursive: true, withFileTypes: true })
  if (!bytecode.some(file => file.isFile() && file.name.endsWith('.bytes'))) throw new Error('未生成 Android Vapor 字节码')
  console.log(`Android Vapor ${target.version}，编译器 ${target.nativeRuntimeVersion}，编译规则版本 ${target.compilerRuleVersion}`)
  return target
}

if (import.meta.main) await readVerifiedAppBuild()
