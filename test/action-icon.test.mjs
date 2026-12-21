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

test('classic and paper use the same thumbnails with separate preview and edit-only removal targets', async () => {
  for (const platform of ['app', 'h5', 'mp-weixin']) {
    const view = path => parse(adapted('src/' + path + '.uvue', platform)).descriptor.template.content
    assert.match(view('pages/editor/editor'), /<ImageAttachmentGallery\b[^>]*removable[^>]*@remove="removeAttachment"/)
    assert.match(view('components/StructuredNoteEditor'), /<ImageAttachmentGallery\b[^>]*inline removable[^>]*@remove="removeBlock\(block.id\)"/)
    for (const path of ['pages/detail/detail', 'components/StructuredNoteContent']) {
      assert.match(view(path), /<ImageAttachmentGallery\b/)
      assert.doesNotMatch(view(path), /<ImageAttachmentGallery\b[^>]*removable/)
    }
    const render = compile(view('components/ImageAttachmentGallery'), { isCustomElement: tag => tag === tag.toLowerCase() })
    const component = {
      render,
      props: ['removable'],
      components: { ImageRemoveButton: { template: '<button class="remove-hit" />' }, ActionIcon: {} },
      setup: () => ({
        images: [{ id: 'a', name: 'A.jpg' }, { id: 'b', name: 'B.png' }],
        sources: { a: '/a.jpg', b: '/b.png' }, failed: {}, previewOpen: false, disabled: false, inline: false,
      }),
    }
    for (const removable of [false, true]) {
      const html = await renderToString(createSSRApp(component, { removable }))
      assert.equal(html.match(/class="[^"]*thumbnail-image/g)?.length, 2)
      assert.equal(html.match(/class="[^"]*remove-hit/g)?.length || 0, removable ? 2 : 0)
      assert.ok(html.includes('src="/a.jpg"') && html.includes('src="/b.png"'))
    }
  }
})
