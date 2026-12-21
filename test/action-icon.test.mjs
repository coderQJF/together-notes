import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import { compile, createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { adaptView } from '../scripts/vapor-styles.mjs'

function adapted(file, platform) {
  return adaptView(readFileSync(file, 'utf8'), file, platform)
}

test('shared actions render colored shapes on all three targets without glyphs or pseudo-elements', async () => {
  const file = 'src/components/ActionIcon.uvue'
  for (const platform of ['app', 'h5', 'mp-weixin']) {
    const source = adapted(file, platform)
    assert.doesNotMatch(source, /::(?:before|after)|<text\b/)
    const template = parse(source, { filename: file }).descriptor.template.content
    const render = compile(template, { isCustomElement: tag => tag === 'view' })
    const component = { props: ['kind', 'size', 'color'], render }
    for (const [kind, strokes] of Object.entries({
      add: 2, minus: 1, close: 2, cancel: 2, remove: 2, delete: 3, send: 2, lock: 3,
    })) {
      const html = await renderToString(createSSRApp(component, { kind, size: 18, color: '#ae4b3b' }))
      assert.match(html, /width:18px;height:18px/)
      assert.equal(html.match(/(?:background|border)-color:#ae4b3b/g)?.length, strokes, kind)
      assert.equal(html.includes('diagonal'), ['close', 'cancel', 'remove'].includes(kind), kind)
    }
  }
})

test('native editing and bulk actions retain their icon components inside tappable controls', () => {
  for (const [path, kinds] of Object.entries({
    'pages/editor/editor': ['add', 'close'],
    'components/StructuredNoteEditor': ['remove', 'close'],
    'components/ImageAttachmentGallery': ['close'],
    'components/BulkSelectionBar': ['cancel'],
    'components/BulkSelectionToolbar': ['delete'],
  })) {
    const source = adapted('src/' + path + '.uvue', 'app')
    const template = parse(source).descriptor.template.content
    for (const kind of kinds) assert.match(template, new RegExp('<ActionIcon[^>]*kind="' + kind + '"'), path)
    assert.doesNotMatch(template, /<button\b[^>]*>\s*<ActionIcon/)
  }
})
