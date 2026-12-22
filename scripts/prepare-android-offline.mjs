/**
 * Generate a private Gradle project from an Android Vapor resource build.
 * Run with Node 20+ after npm run build:app. Requires the matching 5.39 Vapor
 * SDK directory (SDK/libs, plugins), Android SDK 36 and JDK 17+.
 *   node scripts/prepare-android-offline.mjs --sdk <extracted-sdk> [--output <folder>] [--assemble]
 * --assemble uses Gradle 9.2.1 from GRADLE_HOME. The APK stays unsigned.
 */
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  sdk: { type: 'string' },
  output: { type: 'string' },
  assemble: { type: 'boolean' },
  offline: { type: 'boolean' },
} })
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist/build/app')
const env = process.env
const dcloudPath = values.sdk || env.UNI_APP_X_ANDROID_SDK
const androidPath = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
if (!dcloudPath) throw Error('Pass --sdk <extracted Android 5.39 Vapor SDK> or set UNI_APP_X_ANDROID_SDK')
if (!androidPath) throw Error('Set ANDROID_HOME to the Android SDK directory')
const sdk = resolve(dcloudPath)
const android = resolve(androidPath)
const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const requireFile = file => {
  if (!existsSync(file)) throw Error('Missing file or folder: ' + file)
  return file
}
const gradlePath = file => file.replaceAll('\\', '/').replaceAll("'", "\\'")
const sdkDir = gradlePath(sdk)
const sdkLibs = join(sdk, 'SDK/libs')
for (const jar of ['uts-kotlin-gradle-plugin-0.0.1', 'uts-kotlin-compiler-plugin-0.0.1', 'auto-register-gradle-plugin-1.0.0', 'auto-register-processor-1.0.0']) {
  requireFile(join(sdk, 'plugins', jar + '.jar'))
}
for (const part of ['manifest.json', 'app-service.js', 'app-config.js', 'bytes', 'static', 'uni_modules']) requireFile(join(dist, part))
const manifest = json(join(dist, 'manifest.json'))
const source = json(join(root, 'src/manifest.json'))
const version = manifest.version
const config = source.app.distribute.android
const compiler = manifest['uni-app-x']
if (!compiler?.vapor || compiler.compilerVersion !== '5.39') throw Error('Expected the matching 5.39 Vapor compiler')
if (manifest.id !== source.appid || version.name !== source.versionName || +version.code !== +source.versionCode ||
    (manifest.app?.distribute?.android?.packagename && manifest.app.distribute.android.packagename !== config.packagename)) throw Error('Stale App resources, rerun npm run build:app')
if (!/^__UNI__[A-Za-z0-9]+$/.test(manifest.id) || !/^[a-zA-Z0-9_.]+$/.test(config.packagename) ||
    !/^[0-9.]+$/.test(version.name) || !Number.isInteger(+version.code)) throw Error('Invalid release identity')
if (existsSync(join(root, 'src/AndroidManifest.xml'))) throw Error('Custom app manifest requires explicit merging')
requireFile(join(android, 'platforms/android-36/android.jar'))
const buildTools = ['36.1.0','36.0.0'].find(v => existsSync(join(android, 'build-tools', v)))
if (!buildTools) throw Error('Install Android build tools 36.1.0 or 36.0.0')
const modules = readdirSync(join(dist, 'uni_modules')).filter(id => existsSync(join(dist, 'uni_modules', id, 'utssdk/app-android/src/index.kt')))
for (const id of readdirSync(join(root, 'src/uni_modules'))) {
  if (existsSync(join(root, 'src/uni_modules', id, 'utssdk/app-android/index.uts')) && !modules.includes(id)) throw Error('Missing UTS output: ' + id)
}
if (!modules.length || !modules.every(id => /^[-\w]+$/.test(id))) throw Error('No valid Android UTS modules')

const output = values.output ? resolve(values.output) : join(root, 'artifacts')
if (output === dist || output.startsWith(dist + '/') || output.startsWith(dist + '\\')) {
  throw Error('Keep the generated project outside dist/build/app')
}
mkdirSync(output, { recursive: true })
const project = mkdtempSync(join(output, 'android-vapor-'))
const write = (name, body) => {
  const file = join(project, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body)
}
const copy = (from, name) => {
  const file = join(project, name)
  mkdirSync(dirname(file), { recursive: true })
  cpSync(from, file, { recursive: true })
}
const libs = names => {
  const aars = [...new Set(names)].map(name => {
    if (!/^[-\w]+$/.test(name)) throw Error('Unexpected SDK module: ' + name)
    requireFile(join(sdkLibs, name + '-release.aar'))
    return "'" + name + "-release.aar'"
  })
  return "fileTree(dir:'" + sdkDir + "/SDK/libs', include:[" + aars.join(', ') + "])"
}
const foundation = ['app-common','app-runtime','breakpad-build','uts-runtime','ext-component',
  'uni-dialogPage','uni-event','uni-crash','uni-getElementById','uni-pullDownRefresh','uni-storage',
  'uni-exit','uni-theme','uni-getAppBaseInfo','uni-getDeviceInfo','uni-getSystemInfo','uni-getAccessibilityInfo',
  'uni-getAppAuthorizeSetting','uni-getSystemSetting','uni-openAppAuthorizeSetting','uni-prompt','uni-rpx2px',
  'uni-secure-network','uni-uasm','uni-convert2AbsFullPath']
const required = Object.keys(manifest['app-android'].distribute.modules)
// Vapor integrates swiper. Canvas and audio have platform-specific AAR names.
const appAars = libs([...foundation, ...required.filter(name => !['uni-canvas','uni-audio','uni-swiper'].includes(name)),
  // The offline SDK ships the WGT worker's Zstandard decoder separately.
  ...(required.includes('uni-install-wgt') ? ['uni-zstd-decompress'] : []),
  'uni-canvas-component','uni-canvas-dom2','uni-createInnerAudioContext','nativeobj-preview','audio-mp3aac',
  'uni-base64ToArrayBuffer','uni-modal','uni-actionSheet','uni-showLoading','uni-loading','uni-requestSystemPermission'])
const pluginAars = libs(['app-common','uts-runtime','app-runtime','ext-component','uni-uasm','uni-storage',
  'uni-getAppBaseInfo','uni-getDeviceInfo','uni-event','uni-convert2AbsFullPath'])

const repositories = `
    google { content {
      includeGroupByRegex "com[.]android.*"
      includeGroupByRegex "androidx.*"
      includeGroupByRegex "com[.]google[.]android.*"
      includeGroupByRegex "com[.]google[.]testing.*"
      includeGroupByRegex "com[.]google[.]firebase.*"
      includeGroupByRegex "com[.]google[.]mlkit.*"
    } }
    mavenCentral()`
write('settings.gradle', `pluginManagement {
  repositories {${repositories}
    gradlePluginPortal()
  }
}
dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    flatDir { dirs('${sdkDir}/plugins') }
    ${repositories}
    maven { url = uri("https://jitpack.io"); content { includeGroup 'com.github.getActivity' } }
  }
}
rootProject.name = 'notes-vapor'
include ':app'
${modules.map(id => "include ':" + id + "'").join('\n')}
`)
write('build.gradle', `buildscript {
  dependencies {
    classpath(files('${sdkDir}/plugins/uts-kotlin-compiler-plugin-0.0.1.jar'))
    classpath(files('${sdkDir}/plugins/uts-kotlin-gradle-plugin-0.0.1.jar'))
    classpath(files('${sdkDir}/plugins/auto-register-gradle-plugin-1.0.0.jar'))
  }
}
plugins {
  id 'com.android.application' version '9.0.1' apply false
  id 'com.android.library' version '9.0.1' apply false
  id 'org.jetbrains.kotlin.android' version '2.2.0' apply false
  id 'com.google.devtools.ksp' version '2.3.11' apply false
}
`)
write('local.properties', 'sdk.dir=' + android.replaceAll('\\', '/') + '\n')
write('gradle.properties', `org.gradle.jvmargs=-Xmx2400m -XX:MaxMetaspaceSize=784m -XX:ActiveProcessorCount=4 -Dfile.encoding=UTF-8
org.gradle.workers.max=3
kotlin.compiler.execution.strategy=in-process
android.useAndroidX=true
android.enableJetifier=true
android.builder.sdkDownload=false
`)
const base = (ns, kind) => `plugins {
  id 'com.android.${kind}'
  id 'io.dcloud.uts.kotlin'
  id 'io.dcloud.uts.auto-register'
}
android {
  namespace '${ns}'
  compileSdk 36
  buildToolsVersion '${buildTools}'
  compileOptions {
    sourceCompatibility JavaVersion.VERSION_17
    targetCompatibility JavaVersion.VERSION_17
  }
`
const appDeps = [
  'androidx.tracing:tracing-ktx:1.3.0','androidx.core:core-ktx:1.10.1','androidx.appcompat:appcompat:1.6.1',
  'androidx.constraintlayout:constraintlayout:2.2.1','androidx.exifinterface:exifinterface:1.3.6',
  'com.google.android.material:material:1.10.0','org.jetbrains.kotlin:kotlin-reflect:2.2.0',
  'org.jetbrains.kotlinx:kotlinx-coroutines-core:1.7.3','org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3',
  ...['fresco','animated-base','animated-gif','animated-webp','webpsupport','imagepipeline','drawee','middleware']
    .map(lib => 'com.facebook.fresco:' + lib + ':3.4.0'),
  'com.caverock:androidsvg:1.4','com.alibaba:fastjson:1.2.83','com.github.getActivity:XXPermissions:18.63',
  'androidx.profileinstaller:profileinstaller:1.4.1','com.squareup.okhttp3:okhttp:3.12.12',
  'org.brotli:dec:0.1.2','androidx.webkit:webkit:1.6.0','androidx.activity:activity-ktx:1.9.2',
  'androidx.recyclerview:recyclerview:1.0.0','com.github.bumptech.glide:glide:4.16.0',
  'com.google.android.exoplayer:exoplayer-core:2.18.0',
]
write('app/build.gradle', base(config.packagename, 'application') + `
  defaultConfig {
    applicationId '${config.packagename}'
    minSdk 23
    targetSdk 36
    versionCode ${+version.code}
    versionName '${version.name}'
    ndk { abiFilters 'armeabi-v7a', 'arm64-v8a' }
  }
  buildTypes { release { minifyEnabled false } }
  androidResources {
    noCompress 'uni-app-x-framework-vapor', 'uni-app-x-framework-vapor-dev', 'js'
    ignoreAssetsPattern '!.svn:!.git:.*:!CVS:!thumbs.db:!picasa.ini:!*.scc:*~'
  }
  aaptOptions { additionalParameters '--auto-add-overlay' }
  packagingOptions {
    pickFirst 'lib/*/libstlport_shared.so'
    pickFirst 'lib/*/libc++_shared.so'
    jniLibs { useLegacyPackaging false }
  }
}
dependencies {
  implementation ${appAars}
  ${modules.map(id => "implementation project(':" + id + "')").join('\n  ')}
  ${appDeps.map(dep => "implementation '" + dep + "'").join('\n  ')}
}
`)

const appMain = 'app/src/main'
write(appMain + '/res/values/strings.xml', '<resources><string name="app_name">小记</string></resources>\n')
for (const [density, icon] of Object.entries(source.app.distribute.icons.android)) {
  if (!/^[a-z]+dpi$/.test(density) || !/^static\/app-icons\/[\w-]+\.png$/.test(icon)) throw Error('Unsupported icon path')
  copy(existsSync(join(dist, icon)) ? join(dist, icon) : join(root, 'src', icon), appMain + '/res/mipmap-' + density + '/ic_launcher.png')
}
// The app uses the Android system picker. Exclude broad OEM permissions
// pulled in by the runtime and media AARs, including old storage grants.
const exclusions = new Set(['READ_PHONE_STATE', 'ACCESS_FINE_LOCATION', 'READ_EXTERNAL_STORAGE',
  'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_VISUAL_USER_SELECTED']
  .map(name => 'android.permission.' + name))
for (const item of manifest['app-android'].distribute.excludePermissions || []) {
  const permission = item.match(/android:name="([\w.]+)"/)?.[1]
  if (!permission) throw Error('Invalid permission exclusion: ' + item)
  exclusions.add(permission)
}
// Saving generated images to the gallery requires this grant on Android 6–9.
exclusions.delete('android.permission.WRITE_EXTERNAL_STORAGE')
const additionalPermissions = [...new Set([...config.permissions, ...(manifest['app-android'].distribute.permissions || [])])]
  .filter(item => !item.includes('android.permission.WRITE_EXTERNAL_STORAGE') && !item.includes('android.permission.ACCESS_NETWORK_STATE'))
const excludedXml = [...exclusions].map(name => '<uses-permission android:name="' + name + '" tools:node="remove" />').join('\n    ')
write(appMain + '/AndroidManifest.xml', `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
    ${excludedXml}
    ${additionalPermissions.join('\n    ')}
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" tools:node="replace" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <application android:name="io.dcloud.uniappxv.UniApplication" android:allowBackup="false"
        android:icon="@mipmap/ic_launcher" android:label="@string/app_name" android:theme="@style/Theme.AppCompat.DayNight.NoActionBar">
        <meta-data android:name="DCLOUD_UNI_APPID" android:value="${manifest.id}"/>
        <activity android:name="io.dcloud.uniappxv.UniAppActivity"
            android:configChanges="orientation|keyboardHidden|screenSize|mcc|mnc|fontScale|keyboard|smallestScreenSize|screenLayout|uiMode"
            android:exported="true" android:label="@string/app_name"
            android:theme="@style/Theme.AppCompat.DayNight.NoActionBar" android:windowSoftInputMode="adjustResize">
            <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
        </activity>
    </application>
</manifest>`)
const www = appMain + '/assets/apps/' + manifest.id + '/www/'
for (const entry of readdirSync(dist)) {
  if (entry !== 'uni_modules') copy(join(dist, entry), www + entry)
}
for (const id of modules) {
  const dir = join(dist, 'uni_modules', id, 'utssdk/app-android')
  const main = id + '/src/main'
  const cfg = json(join(dir, 'config.json'))
  const manifestPath = join(dir, 'AndroidManifest.xml')
  const xml = existsSync(manifestPath) ? read(manifestPath) : '<manifest xmlns:android="http://schemas.android.com/apk/res/android" />'
  const ns = xml.match(/package="([^"]+)"/)?.[1] || cfg.utsMethodRegister?.replace(/\.UniUTSMethodRegister$/, '')
  if (!ns || !/^[a-zA-Z0-9_.]+$/.test(ns)) throw Error('Invalid namespace for ' + id)
  const deps = cfg.dependencies || []
  if (!deps.every(dep => typeof dep === 'string' && /^[-.\w:@]+$/.test(dep))) throw Error('Unsupported Gradle dependency in ' + id)
  write(main + '/AndroidManifest.xml', xml.replace(/\s*package="[^"]+"/, ''))
  copy(join(dir, 'src'), main + '/java')
  for (const asset of ['res','assets']) if (existsSync(join(dir, asset))) copy(join(dir, asset), main + '/' + asset)
  if (existsSync(join(dir, 'libs'))) copy(join(dir, 'libs'), main + '/jniLibs')
  write(id + '/build.gradle', base(ns, 'library') + `
  defaultConfig { minSdk 23 }
}
dependencies {
  compileOnly ${pluginAars}
  compileOnly 'com.alibaba:fastjson:1.2.83'
  compileOnly 'androidx.core:core-ktx:1.10.1'
  compileOnly 'org.jetbrains.kotlin:kotlin-reflect:2.2.0'
  compileOnly 'org.jetbrains.kotlinx:kotlinx-coroutines-core:1.7.3'
  compileOnly 'org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3'
  ${deps.map(dep => "implementation '" + dep + "'").join('\n  ')}
}
`)
}
console.log('Prepared Android Vapor project', project, 'with', modules.length, 'native modules')
if (values.assemble) {
  if (!env.GRADLE_HOME || !env.JAVA_HOME) throw Error('Set GRADLE_HOME (9.2.1) and JAVA_HOME (17+) to assemble')
  const java = join(env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  const gradle = join(env.GRADLE_HOME, 'lib')
  const cli = requireFile(join(gradle, 'gradle-gradle-cli-main-9.2.1.jar'))
  const agent = requireFile(join(gradle, 'agents/gradle-instrumentation-agent-9.2.1.jar'))
  const result = spawnSync(java, ['-javaagent:' + agent, '-jar', cli, '-p', project,
    ':app:assembleRelease', '--console=plain', '--no-configuration-cache', ...(values.offline ? ['--offline'] : [])],
    { cwd: project, stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error('Gradle assembleRelease failed')
  const apk = requireFile(join(project, 'app/build/outputs/apk/release/app-release-unsigned.apk'))
  console.log('ANDROID_UNSIGNED_APK_PATH=' + apk)
}
