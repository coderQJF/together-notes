import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { VAPOR_UPDATE_PATH, canInstallResourceUpdate, compareVersions } from '../src/services/app-update-rules.ts'

const current = {
  appId: '__UNI__10E8CA8', nativeVersion: '1.0.0', resourceVersion: '1.0.9', compilerRuleVersion: 2,
}
const update = {
  appId: current.appId, resourceVersion: '1.0.10', nativeMinVersion: '1.0.0', compilerRuleVersion: 2,
  sha256: 'a'.repeat(64), size: 100,
  wgtUrl: '/app-updates/vapor/android/__UNI__10E8CA8-1.0.10-aaaaaaaaaaaa.wgt',
}

test('resource update versions compare numerically', () => {
  assert.equal(compareVersions('1.0.10', '1.0.9'), 1)
  assert.equal(compareVersions('1.0.8', '1.0.8'), 0)
})

test('Android Vapor requires the same app, compatible native base and bytecode rules', () => {
  assert.equal(canInstallResourceUpdate(update, current), true)
  for (const mismatch of [
    { appId: '__UNI__OTHER' }, { nativeVersion: '0.11.3' }, { nativeVersion: '1.1.0' },
    { resourceVersion: '1.0.10' }, { resourceVersion: '1.0.11' }, { resourceVersion: '' },
    { compilerRuleVersion: 1 }, { compilerRuleVersion: 0 },
  ]) assert.equal(canInstallResourceUpdate(update, { ...current, ...mismatch }), false)
  for (const mismatch of [
    { nativeMinVersion: '0.11.3' }, { nativeMinVersion: '1.1.0' }, { nativeMinVersion: '1.0.0-beta' },
    { compilerRuleVersion: 1 }, { size: 0 }, { size: 0.5 }, { sha256: 'b'.repeat(64) }, { sha256: 'invalid' },
  ]) assert.equal(canInstallResourceUpdate({ ...update, ...mismatch }, current), false)
})

test('classic zip, iOS, cross-origin, traversal, mismatched and missing checksums are rejected', () => {
  for (const wgtUrl of [
    '/app-updates/update.wgt', update.wgtUrl.replace('android', 'ios'), 'https://untrusted.example' + update.wgtUrl,
    update.wgtUrl.replace('/android/', '/android/../'), update.wgtUrl.replace('1.0.10', '1.0.11'),
  ]) assert.equal(canInstallResourceUpdate({ ...update, wgtUrl }, current), false)
  const incomplete = JSON.parse(JSON.stringify(update))
  delete incomplete.sha256
  assert.equal(canInstallResourceUpdate(incomplete, current), false)
  delete incomplete.compilerRuleVersion
  assert.equal(canInstallResourceUpdate(incomplete, current), false)
})

test('Vapor checks the downloaded SHA-256 before install and only restarts on confirmation', async () => {
  const source = await readFile(new URL('../src/services/app-update.ts', import.meta.url), 'utf8')
  const service = stripTypeScriptTypes(source).replace(/^import .*$/gm, '').replace('export async function', 'async function')
  const calls: string[] = []
  let digest = '0'.repeat(64)
  let cached = 0
  let confirm: ((result: { confirm: boolean }) => void) | undefined
  const uni = {
    getAppBaseInfo: () => ({
      appId: current.appId, isUniAppX: true, uniCompilerRuleVersion: current.compilerRuleVersion,
      appVersion: current.nativeVersion, appWgtVersion: current.resourceVersion,
    }),
    getStorageSync: () => cached,
    setStorageSync: (_key: string, value: number) => { cached = value },
    request: ({ url, success }) => { calls.push(url); success({ statusCode: 200, data: update }) },
    downloadFile: ({ url, success }) => { calls.push(url); success({ statusCode: 200, tempFilePath: '/tmp/test.wgt' }) },
    getFileSystemManager: () => ({
      getFileInfo: ({ digestAlgorithm, success }) => { calls.push(digestAlgorithm); success({ size: update.size, digest }) },
    }),
    installWgt: ({ filePath, success }) => { calls.push(filePath); success() },
    showModal: ({ success }) => { confirm = success },
  }
  const check = runInNewContext(service + '\ncheckForAppResourceUpdate', {
    uni, apiAssetUrl: (path: string) => path, VAPOR_UPDATE_PATH, canInstallResourceUpdate,
    getApp: () => ({ restart: () => calls.push('restart') }),
  })
  assert.equal(await check(), false)
  assert.deepEqual(calls, ['/app-updates/vapor/android/latest.json', update.wgtUrl, 'sha256'])
  assert.equal(await check(), false)
  assert.equal(calls.length, 3)
  digest = update.sha256.toUpperCase()
  assert.equal(await check(true), true)
  assert.equal(calls.at(-1), '/tmp/test.wgt')
  assert.equal(await check(true), false)
  confirm?.({ confirm: true })
  assert.equal(calls.at(-1), 'restart')
})
