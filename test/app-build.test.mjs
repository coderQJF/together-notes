import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyAppBuild } from '../scripts/verify-app-build.mjs'

const target = { appId: '__UNI__1234567', version: '0.11.3', nativeRuntimeVersion: '5.26' }
const built = {
  id: target.appId,
  version: { name: target.version },
  plus: { 'uni-app': { compilerVersion: '5.26' } },
}

test('WGT requires the compiler used for the supported native SDK', () => {
  assert.doesNotThrow(() => verifyAppBuild(built, target))
  for (const compilerVersion of ['5.24', '5.34', undefined]) {
    const artifact = { ...built, plus: { 'uni-app': { compilerVersion } } }
    assert.throws(() => verifyAppBuild(artifact, target), /原生 SDK/)
  }
  assert.throws(() => verifyAppBuild({ ...built, plus: {} }, target), /原生 SDK/)
  assert.throws(() => verifyAppBuild(built, { ...target, nativeRuntimeVersion: '' }), /原生 SDK/)
})

test('WGT rejects stale build outputs even when the compiler matches', () => {
  assert.throws(() => verifyAppBuild({ ...built, id: '__UNI__7654321' }, target), /AppID/)
  assert.throws(() => verifyAppBuild({ ...built, version: { name: '0.11.2' } }, target), /资源版本/)
})
