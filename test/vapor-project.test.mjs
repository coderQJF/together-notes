import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import { adaptView } from '../scripts/vapor-styles.mjs'

const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))

test('native app identity, Android version, compiler and release channels stay consistent', () => {
  const m = json('src/manifest.json')
  const version = json('package.json').version
  assert.equal(m.appid,'__UNI__10E8CA8')
  assert.equal(m.app.distribute.android.packagename,'cn.coderf.togethernotes')
  assert.equal(m['mp-weixin'].appid,'wx17ba49fc142c1e40')
  assert.equal(m.versionName,version)
  assert.ok(Number.isInteger(m.versionCode) && m.versionCode > 39)
  assert.equal(json('package-lock.json').version,version)
  assert.equal(m['uni-app-x'].vapor,true)
  assert.equal(m['uni-app-x']['vapor-render-target'],'bytecode')
  assert.equal(m['uni-app-x'].styleIsolationVersion,'2')
  assert.equal(m['app-plus'],undefined)
  const excluded = m['app-android'].distribute.excludePermissions.join('\n')
  for (const name of ['ACCESS_FINE_LOCATION','READ_PHONE_STATE','READ_MEDIA_IMAGES','READ_MEDIA_VIDEO','READ_EXTERNAL_STORAGE']) assert.ok(excluded.includes(name))
  assert.match(m.app.distribute.android.permissions.find(p=>p.includes('WRITE_EXTERNAL_STORAGE')), /maxSdkVersion="28"/)
  assert.equal(json('app-update.json').compilerRuleVersion,2)
  assert.ok(parseInt(json('app-update.json').nativeMinVersion,10) >= 1)
})

test('all page and component sources target x and produce parseable templates on all platforms', () => {
  const routes = [...read('src/pages.json').matchAll(/"path"\s*:\s*"([^"]+)"/g)].map(x=>x[1])
  assert.ok(routes.length >= 20)
  assert.equal(routes[0],'pages/privacy/privacy')
  for (const route of routes) assert.ok(read('src/'+route+'.uvue').includes('<template>'),route)
  assert.deepEqual(globSync('src/**/*.vue'),[])
  const files = globSync('src/**/*.uvue')
  for (const file of files) {
    const source = read(file)
    assert.doesNotMatch(source, /<script(?![^>]*\bsetup\b)|\bplus\.(?:runtime|android|io|webview)|\bAPP-PLUS\b|\brenderjs\b/, file)
    for (const platform of ['app','h5','mp-weixin']) {
      const compiled = adaptView(source,file,platform)
      const result = parse(compiled,{filename:file})
      assert.equal(result.errors.length,0,file)
      if (platform === 'mp-weixin') assert.equal(compiled,source)
    }
  }
})

test('Android text, line limits, grid widths and icon layout have native equivalents', () => {
  const sample = '<template><view class="pair"><view>你好{{ name }}</view><text class="description">正文</text></view></template>\n' +
    '<style scoped>.pair{display:grid;grid-template-columns:1fr 1.5fr;gap:8px}.description{-webkit-line-clamp:2}.pair text{color:#494032}</style>'
  const result = adaptView(sample,'example.uvue','app')
  assert.match(result,/<text [^>]*>你好\{\{ name \}\}<\/text>/)
  assert.match(result,/max-lines="2"/)
  assert.match(result,/flex:1\.5/)
  assert.match(result,/margin-left:8px/)
  assert.match(result,/\.tn-scope-\d+\{color:#494032/)
  assert.doesNotMatch(result,/\.pair \.tn-text/)
  assert.doesNotMatch(result,/display:grid|grid-template-columns|-webkit-line-clamp/)
})

test('Android initializes background work only after privacy authorization', () => {
  const app = read('src/App.uvue')
  assert.match(app,/uni\.\$once\('notes:privacy-ready', activate\)/)
  const privacy = read('src/pages/privacy/privacy.uvue')
  assert.match(privacy,/if \(result\.needAuthorization\) visible\.value = true/)
  assert.match(privacy,/open-type="agreePrivacyAuthorization"/)
  assert.match(privacy,/uni\.onPrivacyAuthorizationChange\(/)
  assert.match(privacy,/uni\.offPrivacyAuthorizationChange\(privacyListener\)/)
  assert.match(privacy,/uni\.\$emit\('notes:privacy-ready'\)/)
  assert.match(privacy,/uni\.exit\(\)/)
})
