import { access, constants, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import AdmZip from 'adm-zip'
import { readAppTarget, verifyAppBuild, verifyVaporScript } from './verify-app-build.mjs'

const projectPath = resolve(process.env.VAPOR_PROJECT_DIR || 'dist/vapor/project')
const privateDirectory = resolve('.private/android')
const releaseDirectory = resolve(projectPath, 'unpackage/release')
const apkDirectory = resolve('dist/release/apk')
const home = resolve(process.env.HBUILDERX_HOME || (existsSync('.toolchain/HBuilderX/plugins/app-safe-pack/apksigner.jar') ? '.toolchain/HBuilderX' : '../hx/HBuilderX'))
const cliPath = resolve(home, 'cli.exe')
const javaPath = resolve(process.env.JAVA_64_HOME || resolve(home, 'plugins/amazon-corretto'), 'bin/java.exe')
const keytoolPath = process.env.KEYTOOL_PATH || resolve(dirname(javaPath), 'keytool.exe')
const apktoolPath = process.env.APKTOOL_JAR || resolve(home, 'plugins/app-safe-pack/apktool.jar')
const apksignerPath = process.env.APKSIGNER_JAR || resolve(home, 'plugins/app-safe-pack/apksigner.jar')
const zipalignPath = process.env.ZIPALIGN_PATH || resolve(home, 'plugins/app-safe-pack/zipalign/zipalign.exe')
const apktoolJavaHeap = process.env.APKTOOL_JAVA_HEAP || '4096m'

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options })
  // Do not log raw CLI output. Pack logs may contain signing data and download links.
  if (result.error || result.status !== 0) throw new Error(`${basename(command)} ${args[0]} 执行失败（${result.error?.code || result.status}）`)
  return `${result.stdout || ''}\n${result.stderr || ''}`
}

function digest(value) {
  return String(value || '').replace(/:/g, '').toLowerCase()
}

export function verifyReleaseSignature(report, fingerprint) {
  const signers = [...report.matchAll(/^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-f:]+)/gim)]
  if (!/^[a-f0-9]{64}$/.test(digest(fingerprint)) || signers.length !== 1 || digest(signers[0][1]) !== digest(fingerprint)) {
    throw new Error('APK 签名与原发布证书不一致，无法覆盖安装')
  }
}

export function verifyAndroidIdentity(manifest, apktool, target) {
  // Apktool moves Android version attributes to apktool.yml in some releases.
  const name = manifest.match(/<manifest\b[^>]*\bpackage="([^"]+)"/)?.[1]
  const versionName = manifest.match(/android:versionName="([^"]+)"/)?.[1] || apktool.match(/^\s*versionName:\s*['"]?([^'"\s]+)/m)?.[1]
  const versionCode = manifest.match(/android:versionCode="([^"]+)"/)?.[1] || apktool.match(/^\s*versionCode:\s*['"]?(\d+)/m)?.[1]
  const appIdTag = manifest.match(/<meta-data\b[^>]*\bandroid:name="DCLOUD_UNI_APPID"[^>]*>/)?.[0]
  const appId = appIdTag?.match(/android:value="([^"]+)"/)?.[1]
  if (appId !== target.appId) throw new Error('Android 清单中的 DCloud AppID 与运行资源不一致')
  if (name !== target.packageName) throw new Error('APK 包名与原应用不一致')
  if (versionName !== target.version || versionCode !== String(target.versionCode)) throw new Error('APK Android 版本与应用版本不一致')
}

export function verifyVaporApk(apk, target) {
  const entries = apk.getEntries().filter(entry => !entry.isDirectory && entry.header.size > 0)
  const names = new Set(entries.map(entry => entry.entryName))
  const root = `assets/apps/${target.appId}/www/`
  if (!names.has(root + 'app-service.js') || !names.has(root + 'app-config.js')
      || !entries.some(entry => entry.entryName.startsWith(root + 'bytes/') && entry.entryName.endsWith('.bytes'))) {
    throw new Error('APK 缺少 Vapor 启动资源或字节码')
  }
  for (const file of ['app-service.js', 'app-config.js']) verifyVaporScript(apk.readAsText(root + file), file)
  const abis = new Set(entries.map(entry => entry.entryName.match(/^lib\/([^/]+)\/.+\.so$/)?.[1]).filter(Boolean))
  if (abis.size !== target.abis.length || !target.abis.every(abi => abis.has(abi) && names.has(`lib/${abi}/libmgba_libretro.so`))) {
    throw new Error('APK ABI 或 mGBA 核心与目标配置不一致')
  }
  for (const abi of target.abis) {
    for (const library of ['libUasmUniZstdDecompress.so', 'libc++_shared.so']) {
      if (!names.has(`lib/${abi}/${library}`)) throw new Error(`APK 缺少 WGT 解压依赖 ${abi}/${library}`)
    }
  }
  const manifest = apk.readFile(root + 'manifest.json')
  if (!manifest) throw new Error('APK 缺少小记运行清单')
  const compiled = JSON.parse(manifest.toString('utf8'))
  verifyAppBuild(compiled, target)
  return compiled
}

async function verifyNativeCapabilities(decodedDirectory, target) {
  const androidManifestPath = resolve(decodedDirectory, 'AndroidManifest.xml')
  const androidManifest = await readFile(androidManifestPath, 'utf8')
  verifyAndroidIdentity(androidManifest, await readFile(resolve(decodedDirectory, 'apktool.yml'), 'utf8'), target)
  const expectedManifestEntries = [
    'uts.sdk.modules.togetherHomeWidget.TogetherNoteWidgetProvider',
    'android.appwidget.action.APPWIDGET_UPDATE',
    'uts.sdk.modules.togetherLocalReminder.ReminderAlarmReceiver',
    'uts.sdk.modules.togetherLocalReminder.ReminderSyncReceiver',
    'uts.sdk.modules.togetherLocalReminder.ReminderBootReceiver',
    'uts.sdk.modules.togetherNativeGba.NativeGbaActivity',
  ]
  for (const entry of expectedManifestEntries) {
    if (!androidManifest.includes(entry)) throw new Error(`APK 缺少原生能力声明：${entry}`)
  }
  await access(resolve(decodedDirectory, 'res/xml/together_note_widget_info.xml'))
  await access(resolve(decodedDirectory, 'res/layout/together_note_widget.xml'))
  await access(resolve(decodedDirectory, 'res/layout/together_note_widget_text.xml'))
  await access(resolve(decodedDirectory, 'res/layout/together_quote_widget.xml'))
  const resourceRoot = resolve(decodedDirectory, 'res')
  const drawableDirectories = (await readdir(resourceRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.startsWith('drawable'))
    .map(entry => resolve(resourceRoot, entry.name))
  let settingsDrawableFound = false
  for (const directory of drawableDirectories) {
    try { await access(resolve(directory, 'together_widget_settings.xml')); settingsDrawableFound = true; break }
    catch {}
  }
  if (!settingsDrawableFound) throw new Error('APK 缺少桌面小工具设置图标')
  const xmlDirectories = (await readdir(resourceRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.startsWith('xml'))
    .map(entry => resolve(resourceRoot, entry.name))
  let reconfigurable = false
  let thirtyMinuteQuoteRefresh = false
  for (const directory of xmlDirectories) {
    try {
      const widgetInfo = await readFile(resolve(directory, 'together_note_widget_info.xml'), 'utf8')
      const featureValue = widgetInfo.match(/widgetFeatures="([^"]+)"/)?.[1] || ''
      const numericValue = featureValue.match(/0x[0-9a-f]+|\d+/i)?.[0] || ''
      const numericFeatures = numericValue ? Number(numericValue) : Number.NaN
      if (/(?:^|\W)reconfigurable(?:$|\W)/.test(featureValue)
        || (Number.isFinite(numericFeatures) && (numericFeatures & 1) === 1)) {
        reconfigurable = true
      }
      const refreshValue = widgetInfo.match(/updatePeriodMillis="([^"]+)"/)?.[1] || ''
      const numericRefresh = refreshValue.match(/0x[0-9a-f]+|\d+/i)?.[0] || ''
      if (numericRefresh && Number(numericRefresh) === 1_800_000) thirtyMinuteQuoteRefresh = true
    } catch {}
  }
  if (!reconfigurable) throw new Error('APK 缺少 Android 12+ 桌面小工具重新配置声明')
  if (!thirtyMinuteQuoteRefresh) throw new Error('APK 桌面小工具缺少 30 分钟句读刷新配置')
  await verifyNativeClasses(decodedDirectory)
  console.log('已验证 APK 包含 WGT 解压能力、相册写入、桌面小工具、本地提醒、原生操作/存档管理及 ARM64/ARMv7 mGBA 核心。')
}

export async function verifyNativeClasses(decodedDirectory) {
  const dexDirectories = (await readdir(decodedDirectory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^smali(?:_|$)/.test(entry.name))
    .map(entry => resolve(decodedDirectory, entry.name))
  // A DEX string may only reference a missing class. Require its definition
  // in one of the decoded DEX files before shipping a WGT-capable APK.
  const albumClass = 'uts/sdk/modules/togetherMediaFiles/AlbumJpeg'
  const classes = [
    'io/dcloud/uniapp/extapi/UniInstallWgtKt',
    'io/dcloud/uniapp/extapi/UniFileSystemManagerKt',
    'io/dcloud/uniapp/extapi/UniUasmKt',
    'io/dcloud/uniapp/extapi/UniZstdDecompressKt',
    'uts/sdk/modules/DCloudUniZstdDecompress/UniZstdDecompress',
    ...['NativeGbaView', 'GbaPlayerMenu', 'GbaSaveStore', 'GbaInput'].map(name => 'uts/sdk/modules/togetherNativeGba/' + name),
    albumClass,
  ]
  for (const path of classes) {
    const directory = dexDirectories.find(dir => existsSync(resolve(dir, path + '.smali')))
    if (!directory) {
      throw new Error(`APK 缺少原生实现类 ${path}`)
    }
    if (path === albumClass) {
      // Require the actual scoped-storage calls in AlbumJpeg, not references in a bundled SDK.
      const smali = await readFile(resolve(directory, path + '.smali'), 'utf8')
      if (!/^\s*sget-object .*, Landroid\/provider\/MediaStore\$Images\$Media;->EXTERNAL_CONTENT_URI:/m.test(smali)) {
        throw new Error('APK 的 AlbumJpeg 缺少 MediaStore 图片集合')
      }
      const calls = new Set(Array.from(smali.matchAll(/^\s*invoke-virtual(?:\/range)? \{[^}]*\}, Landroid\/content\/ContentResolver;->(\w+)\(/gm), match => match[1]))
      for (const method of ['insert', 'openOutputStream', 'update', 'delete']) {
        if (!calls.has(method)) throw new Error('APK 的 AlbumJpeg 缺少 MediaStore 写入操作 ' + method)
      }
    }
  }
}

function extractCloudDownloadUrl(text) {
  const compact = text.replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\s+/g, '')
  return compact.match(/https:\/\/app\.liuyingyong\.cn\/build\/download\/[0-9a-f-]{36}/i)?.[0] || ''
}

async function downloadCloudApk(downloadUrl, workDirectory) {
  const url = new URL(downloadUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'app.liuyingyong.cn' || !/^\/build\/download\/[0-9a-f-]{36}$/i.test(url.pathname)) {
    throw new Error('云打包下载地址不可信')
  }
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`云打包 APK 下载失败：HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length < 1_000_000 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('云打包下载内容不是有效 APK')
  const rawApk = resolve(workDirectory, 'cloud.apk')
  await writeFile(rawApk, bytes)
  return rawApk
}

async function snapshotApks() {
  const snapshot = new Map()
  let entries
  try { entries = await readdir(releaseDirectory, { withFileTypes: true }) }
  catch (error) { if (error.code === 'ENOENT') return snapshot; throw error }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.apk')) continue
    const file = resolve(releaseDirectory, entry.name)
    const info = await stat(file)
    snapshot.set(file, `${info.size}-${info.mtimeMs}`)
  }
  return snapshot
}

async function cloudPack(target, secrets, workDirectory) {
  const supplied = process.env.ANDROID_CLOUD_APK_PATH?.trim()
  if (supplied) return resolve(supplied)
  const url = process.env.ANDROID_CLOUD_APK_URL?.trim()
  if (url) return downloadCloudApk(url, workDirectory)
  const about = JSON.parse(await readFile(resolve(home, 'plugins/about/package.json'), 'utf8'))
  if (about.version?.split('.').slice(0, 2).join('.') !== target.nativeRuntimeVersion) {
    throw new Error('HBuilderX 版本与 app-update.json 的原生 SDK 不一致')
  }
  await access(resolve(home, 'plugins/uniapp-cli-vite/package.json'))
  await access(resolve(home, 'plugins/uniapp-uts-v1/package.json'))
  const info = spawnSync(cliPath, ['user', 'info'], { encoding: 'utf8', windowsHide: true })
  if (info.status !== 0 || /未检测到已打开|not running/i.test(info.stdout + info.stderr)) {
    runChecked(cliPath, ['open'])
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise(ready => setTimeout(ready, 1000))
      const current = spawnSync(cliPath, ['user', 'info'], { encoding: 'utf8', windowsHide: true })
      if (current.status === 0 && !/未检测到已打开|not running/i.test(current.stdout + current.stderr)) break
      if (attempt === 19) throw new Error('HBuilderX 启动超时，请打开并登录后重试')
    }
  }
  const open = spawnSync(cliPath, ['project', 'open', '--path', projectPath], { encoding: 'utf8', windowsHide: true })
  if (open.status !== 0 && !/已经存在|已导入|导入成功/.test(open.stdout + open.stderr)) throw new Error('HBuilderX 导入项目失败')
  const configPath = resolve(workDirectory, 'hbuilderx-pack.local.json')
  await writeFile(configPath, JSON.stringify({
    project: projectPath, platform: 'android', iscustom: false, safemode: false,
    sourceMap: false, isconfusion: false, splashads: false, rpads: false, unimpads: false,
    android: {
      packagename: target.packageName, androidpacktype: '0', certalias: secrets.alias,
      certfile: secrets.keystorePath, certpassword: secrets.keyPassword, storepassword: secrets.storePassword, channels: '',
    },
  }), { mode: 0o600 })
  const before = await snapshotApks()
  console.log('正在使用原证书申请 Android Vapor 云打包')
  const output = runChecked(cliPath, ['pack', '--config', configPath], { cwd: projectPath })
  if (/\[Error\]|user not login|未检测到已打开|文件不存在|尚未开通|打包失败|packaging failed|提交失败/i.test(output)) {
    throw new Error('Android 云打包失败，请检查 HBuilderX 发行控制台')
  }
  const link = extractCloudDownloadUrl(output)
  if (link) return downloadCloudApk(link, workDirectory)
  const changed = [...await snapshotApks()].filter(([file, value]) => before.get(file) !== value)
  if (changed.length !== 1) throw new Error('未找到唯一的新 APK。请用 ANDROID_CLOUD_APK_PATH 指定本次打包文件')
  return changed[0][0]
}

export function assertUnsignedInput(status, report, bytes) {
  // Treat verifier errors, damaged signatures and already-signed APKs as failures.
  const missingSignature = /^ERROR: (Missing META-INF\/MANIFEST\.MF|No JAR signatures)\s*$/im
  if (status !== 1 || !/DOES NOT VERIFY/i.test(report) || !missingSignature.test(report)
      || bytes.includes('APK Sig Block 42')
      || new AdmZip(bytes).getEntries().some(entry => /^META-INF\/(?:SIG-|[^/]+\.(?:SF|RSA|DSA|EC)$)/i.test(entry.entryName))) {
    throw new Error('本地输入已签名或无法确认为未签名 APK，已拒绝重新签名')
  }
}

async function loadUnsignedInput(path, work, target) {
  // Use one private snapshot for every check and for signing.
  const raw = resolve(work, 'unsigned.apk')
  await copyFile(resolve(path), raw, constants.COPYFILE_EXCL)
  const result = spawnSync(javaPath, ['-jar', apksignerPath, 'verify', '--verbose', '--print-certs', raw], {
    encoding: 'utf8', windowsHide: true,
  })
  const bytes = await readFile(raw)
  assertUnsignedInput(result.status, result.stdout + '\n' + result.stderr, bytes)
  const apk = new AdmZip(bytes)
  const runtime = verifyVaporApk(apk, target)
  const manifest = apk.readFile('AndroidManifest.xml')
  if (!manifest?.length) throw new Error('未签名 APK 缺少 AndroidManifest.xml')
  return { raw, runtime, manifest }
}

function verifySignedApk(path, target, secrets) {
  const report = runChecked(javaPath, ['-jar', apksignerPath, 'verify', '--verbose', '--print-certs', path])
  verifyReleaseSignature(report, secrets.certificateSha256)
  return verifyVaporApk(new AdmZip(path), target)
}

const sensitive = /^(aliasname|password|storepwd|keypwd|keystore|certalias|certfile|certpassword|storepassword|keypassword|keystorepath)$/i

async function packageAndroid() {
  const localPath = process.env.ANDROID_UNSIGNED_APK_PATH?.trim()
  if (localPath !== undefined && (!localPath || process.env.ANDROID_CLOUD_APK_PATH || process.env.ANDROID_CLOUD_APK_URL)) {
    throw new Error('ANDROID_UNSIGNED_APK_PATH 需单独指定未签名 APK 路径')
  }
  const target = await readAppTarget()
  const secrets = JSON.parse(await readFile(resolve(privateDirectory, 'app-release-secrets.local.json'), 'utf8'))
  const source = JSON.parse(await readFile('src/manifest.json', 'utf8'))
  const project = JSON.parse(await readFile(resolve(projectPath, 'manifest.json'), 'utf8'))
  if (JSON.stringify(source) !== JSON.stringify(project) || !project['uni-app-x']?.vapor) throw new Error('Vapor 工程未同步，请重新生成')
  const android = project.app?.distribute?.android
  if (target.appId !== '__UNI__10E8CA8' || android?.packagename !== 'cn.coderf.togethernotes' || android.packagename !== secrets.packageName) {
    throw new Error('AppID 或包名不属于原小记应用')
  }
  target.packageName = android.packagename
  target.abis = android.abiFilters
  if (!target.abis?.length || !target.abis.includes('arm64-v8a')) throw new Error('缺少 ARM64 目标 ABI')
  await Promise.all([javaPath, keytoolPath, apktoolPath, apksignerPath, secrets.keystorePath].map(path => access(path)))
  const cert = runChecked(keytoolPath, ['-exportcert', '-rfc', '-alias', secrets.alias, '-keystore', secrets.keystorePath,
    '-storepass:env', 'TOGETHER_STORE_PASS'], { env: { ...process.env, TOGETHER_STORE_PASS: secrets.storePassword } })
  if (digest(new X509Certificate(cert).fingerprint256) !== digest(secrets.certificateSha256)) throw new Error('本地签名证书指纹不匹配')

  const work = await mkdtemp(resolve(privateDirectory, 'apk-verify-'))
  if (!work.startsWith(privateDirectory + sep)) throw new Error('APK 校验临时目录非法')
  try {
    const local = localPath ? await loadUnsignedInput(localPath, work, target) : null
    const raw = local?.raw ?? await cloudPack(target, secrets, work)
    const runtime = local?.runtime ?? verifySignedApk(raw, target, secrets)
    const decoded = resolve(work, 'decoded')
    runChecked(javaPath, [`-Xmx${apktoolJavaHeap}`, '-jar', apktoolPath, 'd', '-p', resolve(work, 'framework'), raw, '-o', decoded])
    await verifyNativeCapabilities(decoded, target)
    const clean = JSON.stringify(runtime, (key, value) => sensitive.test(key) ? undefined : value)
    if ([secrets.storePassword, secrets.keyPassword, secrets.keystorePath].some(value => value && clean.includes(JSON.stringify(value)))) {
      throw new Error('APK 清单包含签名资料，拒绝导出')
    }
    let verified = raw
    let input = raw
    if (clean !== JSON.stringify(runtime)) {
      if (local) throw new Error('未签名 APK 的运行清单不应包含任何签名配置')
      await writeFile(resolve(decoded, `assets/apps/${target.appId}/www/manifest.json`), clean)
      input = resolve(work, 'rebuilt.apk')
      runChecked(javaPath, [`-Xmx${apktoolJavaHeap}`, '-jar', apktoolPath, 'b', '-p', resolve(work, 'framework'), decoded, '-o', input])
    }
    if (local || input !== raw) {
      // Preserve Gradle's library alignment when the APK is already aligned.
      const check = spawnSync(zipalignPath, ['-c', '-p', '4', input], { windowsHide: true })
      if (check.status !== 0) {
        const aligned = resolve(work, 'aligned.apk')
        runChecked(zipalignPath, ['-f', '-p', '4', input, aligned])
        input = aligned
      }
      verified = resolve(work, 'signed.apk')
      runChecked(javaPath, ['-jar', apksignerPath, 'sign', '--ks', secrets.keystorePath, '--ks-key-alias', secrets.alias,
        '--ks-pass', 'env:TOGETHER_STORE_PASS', '--key-pass', 'env:TOGETHER_KEY_PASS', '--out', verified, input], {
        env: { ...process.env, TOGETHER_STORE_PASS: secrets.storePassword, TOGETHER_KEY_PASS: secrets.keyPassword },
      })
      if (JSON.stringify(verifySignedApk(verified, target, secrets)) !== clean) throw new Error('签名后的运行清单异常')
      runChecked(zipalignPath, ['-c', '-p', '4', verified])
      if (local && !local.manifest.equals(new AdmZip(verified).readFile('AndroidManifest.xml'))) {
        throw new Error('签名后的 Android 清单发生变化')
      }
    }
    await mkdir(apkDirectory, { recursive: true })
    const output = resolve(apkDirectory, `together-notes-${target.version}-beta.apk`)
    await copyFile(verified, output, constants.COPYFILE_EXCL)
    console.log(`已验证原签名、应用版本、Vapor 字节码、Android ABI 和原生插件：${output}`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

if (import.meta.main) await packageAndroid()
