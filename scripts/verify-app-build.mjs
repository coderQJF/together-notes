import { readFile } from 'node:fs/promises'

export function verifyAppBuild(compiled, { appId, version, nativeRuntimeVersion }) {
  if (!appId || compiled?.id !== appId) throw new Error('构建产物的 AppID 与源清单不一致')
  if (!version || compiled.version?.name !== version) throw new Error('构建产物的资源版本不一致，请重新构建 App')
  const compiler = compiled.plus?.['uni-app']?.compilerVersion
  if (!nativeRuntimeVersion || compiler !== nativeRuntimeVersion) {
    throw new Error(`App 编译器 ${compiler || '未知'} 与目标原生 SDK ${nativeRuntimeVersion || '未配置'} 不一致，已停止打包`)
  }
}

export async function readVerifiedAppBuild() {
  const [pkg, source, updateConfig, compiled] = await Promise.all(
    ['package.json', 'src/manifest.json', 'app-update.json', 'dist/build/app/manifest.json']
      .map(async path => JSON.parse(await readFile(path, 'utf8'))),
  )
  const appId = source.appid
  const version = pkg.version
  if (!/^__UNI__[A-Z0-9]{6,32}$/i.test(appId)) throw new Error('无效的 DCloud AppID')
  if (version !== source.versionName) throw new Error('package.json 与 manifest.json 版本不一致')
  const { nativeRuntimeVersion } = updateConfig
  verifyAppBuild(compiled, { appId, version, nativeRuntimeVersion })
  console.log(`App 资源 ${version} 编译器与目标原生 SDK 均为 ${nativeRuntimeVersion}`)
  return { appId, version, updateConfig }
}

if (import.meta.main) await readVerifiedAppBuild()
