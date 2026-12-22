import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { verifyAppBuild, verifyVaporScript } from '../scripts/verify-app-build.mjs'
import { verifyAndroidWgt } from '../scripts/package-app-update.mjs'
import { assertUnsignedInput, verifyAndroidIdentity, verifyNativeClasses, verifyReleaseSignature, verifyVaporApk } from '../scripts/package-android-beta.mjs'
import { canInstallResourceUpdate } from '../src/services/app-update-rules.ts'

const target = {
  appId: '__UNI__1234567', packageName: 'cn.coderf.togethernotes', version: '1.5.1', versionCode: 45,
  abis: ['arm64-v8a', 'armeabi-v7a'], nativeRuntimeVersion: '5.39', compilerRuleVersion: 2,
}
const compiler = { vapor: true, compilerVersion: '5.39', minRuntimeVersion: '5.31', compilerRuleVersion: 2 }
const built = { id: target.appId, version: { name: target.version, code: target.versionCode }, 'uni-app-x': compiler }

function fixture(manifest = built, root = 'www/') {
  const zip = new AdmZip()
  zip.addFile(root + 'manifest.json', Buffer.from(JSON.stringify(manifest)))
  for (const name of ['app-service.js', 'app-config.js', 'bytes/page.cpp.bytes']) zip.addFile(root + name, Buffer.from(name))
  return zip
}

test('Android rejects unsupported regex literals before they can break startup in an APK or WGT', () => {
  const broken = 'function unusedReader(c) { return /\\p{Mark}/u.test(c) }'
  const file = 'app-service.js'
  assert.throws(() => verifyVaporScript(broken, file), /app-service\.js.*Unicode/)
  assert.throws(() => verifyVaporScript('const x = /[\\P{L}]/gu', file), /Unicode/)
  assert.doesNotThrow(() => verifyVaporScript("try { new RegExp('\\\\p{Mark}', 'u') } catch {}", file))
  const wgt = fixture()
  wgt.updateFile('www/' + file, Buffer.from(broken))
  assert.throws(() => verifyAndroidWgt(zstdCompressSync(wgt.toBuffer()), target), /Unicode/)
  const root = 'assets/apps/' + target.appId + '/www/'
  const apk = fixture(built, root)
  for (const abi of target.abis) apk.addFile('lib/' + abi + '/libmgba_libretro.so', Buffer.from(abi))
  apk.updateFile(root + file, Buffer.from(broken))
  assert.throws(() => verifyVaporApk(apk, target), /Unicode/)
})

test('Android Vapor requires compatible runtime, compiler rule, version and app identity', () => {
  assert.doesNotThrow(() => verifyAppBuild(built, target))
  for (const mismatch of [
    { vapor: false }, { compilerRuleVersion: 1 }, { compilerRuleVersion: undefined }, { compilerVersion: '5.26' },
    { minRuntimeVersion: '5.41' }, { minRuntimeVersion: undefined },
  ]) assert.throws(() => verifyAppBuild({ ...built, 'uni-app-x': { ...compiler, ...mismatch } }, target))
  for (const mismatch of [
    { id: '__UNI__7654321' }, { version: { name: '0.11.3', code: 39 } }, { version: { ...built.version, code: 39 } },
    { 'app-wgtu': { baseVersion: '1.0.0' } }, { 'app-ios': {} }, { plus: { 'uni-app': {} } },
  ]) assert.throws(() => verifyAppBuild({ ...built, ...mismatch }, target))
})

test('only complete Zstandard Vapor WGTs with the expected embedded manifest are accepted', () => {
  const zip = fixture()
  assert.deepEqual(verifyAndroidWgt(zstdCompressSync(zip.toBuffer()), target), compiler)
  assert.throws(() => verifyAndroidWgt(zip.toBuffer(), target), /Zstandard/)
  assert.throws(() => verifyAndroidWgt(zstdCompressSync(Buffer.from('not an archive')), target))
  assert.throws(() => verifyAndroidWgt(zstdCompressSync(fixture({ ...built, id: '__UNI__OTHER' }).toBuffer()), target), /AppID/)
  for (const name of ['app-service.js', 'app-config.js', 'bytes/page.cpp.bytes', 'manifest.json']) {
    const missing = fixture()
    missing.deleteFile('www/' + name)
    assert.throws(() => verifyAndroidWgt(zstdCompressSync(missing.toBuffer()), target), /缺失/)
  }
})

test('WGT packaging never fabricates an artifact or changes the classic update channel', async t => {
  const dir = await mkdtemp(resolve('.vapor-update-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = resolve(dir, 'generated')
  const release = resolve(project, 'unpackage/release/app-android')
  const web = resolve(dir, 'dist/build/h5')
  const output = resolve(web, 'app-updates/vapor/android/latest.json')
  const classic = resolve(web, 'app-updates/latest.json')
  const path = resolve(release, target.appId + '.wgt')
  for (const folder of [release, resolve(dir, 'src'), resolve(web, 'app-updates')]) await mkdir(folder, { recursive: true })
  await writeFile(resolve(dir, 'package.json'), JSON.stringify({ version: target.version }))
  await writeFile(resolve(dir, 'src/manifest.json'), JSON.stringify({
    appid: target.appId, versionName: target.version, versionCode: target.versionCode, 'uni-app-x': { vapor: true },
  }))
  await writeFile(resolve(dir, 'app-update.json'), JSON.stringify({
    nativeMinVersion: '1.5.0', nativeRuntimeVersion: target.nativeRuntimeVersion, compilerRuleVersion: target.compilerRuleVersion,
  }))
  await writeFile(classic, '0.11.3')
  const run = () => spawnSync(process.execPath, [resolve('scripts/package-app-update.mjs')], {
    cwd: dir, env: { ...process.env, VAPOR_PROJECT_DIR: project }, encoding: 'utf8', windowsHide: true,
  })
  const missing = run()
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /找不到.*\.wgt/)
  await assert.rejects(readFile(output), { code: 'ENOENT' })
  const bytes = zstdCompressSync(fixture().toBuffer())
  await writeFile(path, bytes)
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr)
  const latest = JSON.parse(await readFile(output, 'utf8'))
  assert.equal(latest.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(latest.size, bytes.length)
  assert.deepEqual(await readFile(resolve(web, latest.wgtUrl.slice(1))), bytes)
  assert.equal(canInstallResourceUpdate(latest, {
    appId: target.appId, compilerRuleVersion: 2, nativeVersion: '1.5.0', resourceVersion: '1.5.0',
  }), true)
  assert.equal(canInstallResourceUpdate(latest, {
    appId: target.appId, compilerRuleVersion: 2, nativeVersion: '1.4.0', resourceVersion: '1.4.0',
  }), false)
  await writeFile(path, fixture().toBuffer())
  assert.notEqual(run().status, 0)
  await writeFile(path, bytes)
  await writeFile(resolve(dir, 'app-update.json'), JSON.stringify({
    nativeMinVersion: '1.4.0', nativeRuntimeVersion: target.nativeRuntimeVersion, compilerRuleVersion: target.compilerRuleVersion,
  }))
  const incompatible = run()
  assert.notEqual(incompatible.status, 0)
  assert.match(incompatible.stderr, /相册写入组件/)
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), latest)
  assert.equal(await readFile(classic, 'utf8'), '0.11.3')
})

test('Android APK must retain the original release signature and package identity', () => {
  const fingerprint = 'AB:'.repeat(31) + 'AB'
  const signer = 'Signer #1 certificate SHA-256 digest: ' + 'ab'.repeat(32)
  assert.doesNotThrow(() => verifyReleaseSignature(signer, fingerprint))
  assert.throws(() => verifyReleaseSignature(signer, 'cd'.repeat(32)), /证书/)
  assert.throws(() => verifyReleaseSignature(signer + '\n' + signer, fingerprint), /证书/)
  const manifest = `<manifest package="${target.packageName}"><meta-data android:name="DCLOUD_UNI_APPID" android:value="${target.appId}"/>`
  const yml = "versionInfo:\n  versionCode: '45'\n  versionName: 1.5.1"
  assert.doesNotThrow(() => verifyAndroidIdentity(manifest, yml, target))
  assert.throws(() => verifyAndroidIdentity(manifest.replace(target.packageName, 'cn.other'), yml, target), /包名/)
  assert.throws(() => verifyAndroidIdentity(manifest.replace(target.appId, '__UNI__OTHER'), yml, target), /AppID/)
  assert.throws(() => verifyAndroidIdentity(manifest, yml.replace('45', '44'), target), /版本/)
  assert.throws(() => verifyAndroidIdentity(manifest, yml.replace('1.5.1', '0.11.3'), target), /版本/)
})

test('Android APK must carry Vapor bytecode, mGBA and WGT decompression for every target ABI', () => {
  const root = `assets/apps/${target.appId}/www/`
  const apk = fixture(built, root)
  apk.addFile('lib/arm64-v8a/libmgba_libretro.so', Buffer.from('arm64'))
  assert.throws(() => verifyVaporApk(apk, target), /ABI/)
  apk.addFile('lib/armeabi-v7a/libmgba_libretro.so', Buffer.from('arm32'))
  for (const abi of target.abis) {
    assert.throws(() => verifyVaporApk(apk, target), /libUasmUniZstdDecompress/)
    apk.addFile('lib/' + abi + '/libUasmUniZstdDecompress.so', Buffer.from(abi))
    assert.throws(() => verifyVaporApk(apk, target), /libc\+\+_shared/)
    apk.addFile('lib/' + abi + '/libc++_shared.so', Buffer.from(abi))
  }
  assert.deepEqual(verifyVaporApk(apk, target), built)
  apk.deleteFile(root + 'bytes/page.cpp.bytes')
  assert.throws(() => verifyVaporApk(apk, target), /字节码/)
})

test('release DEX files must define the WGT decoder and implement MediaStore album writes', async t => {
  const dir = await mkdtemp(resolve('.vapor-classes-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const api = resolve(dir, 'smali_classes3/io/dcloud/uniapp/extapi')
  const zstd = resolve(dir, 'smali_classes4/uts/sdk/modules/DCloudUniZstdDecompress')
  const game = resolve(dir, 'smali/uts/sdk/modules/togetherNativeGba')
  for (const folder of [api, zstd, game]) await mkdir(folder, { recursive: true })
  for (const name of ['NativeGbaView', 'GbaPlayerMenu', 'GbaSaveStore', 'GbaInput']) {
    await writeFile(resolve(game, name + '.smali'), name)
  }
  await writeFile(resolve(api, 'UniInstallWgtKt.smali'), 'Lio/dcloud/uniapp/extapi/UniZstdDecompressKt;')
  await writeFile(resolve(api, 'UniFileSystemManagerKt.smali'), 'UniFileSystemManagerKt')
  await writeFile(resolve(api, 'UniUasmKt.smali'), 'UniUasmKt')
  await assert.rejects(verifyNativeClasses(dir), /UniZstdDecompressKt/)
  await writeFile(resolve(api, 'UniZstdDecompressKt.smali'), 'UniZstdDecompressKt')
  await assert.rejects(verifyNativeClasses(dir), /DCloudUniZstdDecompress/)
  await writeFile(resolve(zstd, 'UniZstdDecompress.smali'), 'UniZstdDecompress')
  const media = resolve(dir, 'smali_classes2/uts/sdk/modules/togetherMediaFiles')
  await mkdir(media, { recursive: true })
  const album = resolve(media, 'AlbumJpeg.smali')
  const instructions = [
    'sget-object v0, Landroid/provider/MediaStore$Images$Media;->EXTERNAL_CONTENT_URI:Landroid/net/Uri;',
    'invoke-virtual {v1, v0, v2}, Landroid/content/ContentResolver;->insert(Landroid/net/Uri;Landroid/content/ContentValues;)Landroid/net/Uri;',
    'invoke-virtual/range {v1 .. v5}, Landroid/content/ContentResolver;->update(Landroid/net/Uri;Landroid/content/ContentValues;Ljava/lang/String;[Ljava/lang/String;)I',
    'invoke-virtual {v1, v0, v2, v3}, Landroid/content/ContentResolver;->delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I',
    'invoke-virtual {v1, v0, v2}, Landroid/content/ContentResolver;->openOutputStream(Landroid/net/Uri;Ljava/lang/String;)Ljava/io/OutputStream;',
  ]
  await writeFile(resolve(media, 'Unrelated.smali'), instructions.join('\n'))
  await assert.rejects(verifyNativeClasses(dir), /togetherMediaFiles\/AlbumJpeg/)
  await writeFile(album, instructions.slice(1).join('\n'))
  await assert.rejects(verifyNativeClasses(dir), /MediaStore 图片集合/)
  await writeFile(album, instructions.slice(0, -1).join('\n'))
  await assert.rejects(verifyNativeClasses(dir), /MediaStore 写入操作 openOutputStream/)
  await writeFile(album, instructions.join('\n'))
  await verifyNativeClasses(dir)
})

test('local signing requires a verified unsigned input and rejects all prior signatures', () => {
  const zip = fixture()
  const unsigned = 'DOES NOT VERIFY\nERROR: Missing META-INF/MANIFEST.MF'
  assert.doesNotThrow(() => assertUnsignedInput(1, unsigned, zip.toBuffer()))
  assert.throws(() => assertUnsignedInput(0, 'Verifies', zip.toBuffer()), /拒绝/)
  assert.throws(() => assertUnsignedInput(1, 'DOES NOT VERIFY\nERROR: broken signature', zip.toBuffer()), /拒绝/)
  assert.throws(() => assertUnsignedInput(1, unsigned, Buffer.from('APK Sig Block 42')), /拒绝/)
  zip.addFile('META-INF/RELEASE.RSA', Buffer.from('signed'))
  assert.throws(() => assertUnsignedInput(1, unsigned, zip.toBuffer()), /拒绝/)
})
