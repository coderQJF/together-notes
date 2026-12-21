import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {wechatCompileSettings} from './wechat-compile-settings.mjs'
const root='dist/build/mp-weixin/'
const project = JSON.parse(await readFile(root+'project.config.json','utf8'))
assert.equal(wechatCompileSettings.es6, false)
assert.equal(project.setting.es6, wechatCompileSettings.es6, '开发工具与上传任务都应保留 uni-app x 已编译的 JS 作用域')
const header = await readFile(root+'components/SubpageHeader.wxss','utf8')
assert.match(header,/\.subpage-header[^{]*\{[^}]*position:fixed/, '小程序长页滚动时保留胶囊与状态栏遮挡层')
assert.match(await readFile(root+'components/SubpageHeader.wxml','utf8'), /header-spacer/)
const [wxml,css,js,water,cover]=await Promise.all(['components/SelectableCard.wxml','components/SelectableCard.wxss','components/SelectableCard.js','services/water-share.js','static/share/water-card.png'].map(path=>readFile(root+path,path.endsWith('.png')?undefined:'utf8')))
// A web build can inherit these styles from the page; a mini-program cannot rely on that.
assert.match(String(wxml),/selectable-card/)
assert.match(String(wxml),/['"]butter['"]/)
assert.match(String(wxml),/['"]completed['"]/)
assert.match(String(css),/\.selectable-card[^}]*background:#fff[^}]*border:1px solid #ece5d6[^}]*border-radius:21px[^}]*padding:21px/)
assert.match(String(css),/\.selectable-card\.butter[^}]*background:#f7e7ad/)
assert.match(String(js),/virtualHost\s*:\s*(?:true|!0)/)
assert.match(String(water),/\/pages\/water\/water/)
assert.match(String(water),/\/static\/share\/water-card\.png/)
assert.equal(cover.readUInt32BE(16),1000);assert.equal(cover.readUInt32BE(20),800)
const waterPage=await readFile(root+'pages/water/water.js','utf8')
assert.match(waterPage,/onShareAppMessage\([\w$]+\.createPageShareHandler\(/)
assert.match(waterPage,/onShareTimeline\([\w$]+\.createPageShareHandler\(/)
console.log('已验证小程序卡片自带完整样式与状态，分享封面和饮水落地路径已打包')
