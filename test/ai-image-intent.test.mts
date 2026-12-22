import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canOfferDrawing, resolveDrawing, type DrawingCall } from '../src/features/ai-chat/image-intent.ts'
import type { Message } from '../src/features/ai-chat/types.ts'
import { chatSendBody } from '../src/features/ai-chat/requests.ts'

const original = { data: 'original', mime: 'image/jpeg' }
const upload = { data: 'upload', mime: 'image/jpeg' }
const messages: Message[] = [
  { role: 'user', text: '画一个小熊', image: true },
  { role: 'assistant', text: '图片已生成。', generatedImage: 'first' },
  { role: 'user', text: '换个姿势' },
  { role: 'assistant', text: '图片已生成。', generatedImage: 'second' },
  { role: 'user', text: '取个名字吧' },
  { role: 'assistant', text: '小棕' },
]
const call = (source: DrawingCall['source']) => ({ source, prompt: '让小熊和小鹿击掌，绘本风' })

test('natural requests and styles are sent to the conversation model first', () => {
  for (const text of [
    '把这张照片改成可爱的卡通插画', '萌萌的卡通图', '照片转卡通', '画只兔子', '帮我转卡通图片',
    '再给我生成卡通图', '来一版同款，只留左边那个', '让它俩在草地上击个掌，像童话书里那样',
    '和刚才一样，不过这回是傍晚', '这张图里有什么？', '为什么没有生成图片？', '你能生成图片吗？',
    '画一只狗，不要有文字', '照着这张图生成，不用画背景', 'Make the puppy look happier',
  ]) {
    assert.equal(canOfferDrawing(text), true, text)
    const model = 'gpt-5.4-mini'
    assert.deepEqual(chatSendBody({ text, model, autoDraw: canOfferDrawing(text) }), { text, model, autoDraw: true })
  }
})

test('empty messages, explicit opt-outs and failure reports do not enable drawing', () => {
  for (const text of [
    '', '   ', '不要生成图片，只给我讲思路', '别出图', '取消生图', '只要提示词', '只输出文字',
    '生成卡通图失败了', '生成图片一直没反应', '生成的卡通图保存不了', '出图报错', 'Do not draw a cat',
  ]) assert.equal(canOfferDrawing(text), false, text)
})

test('the current upload overrides every other source, without a default to another photo', () => {
  assert.equal(resolveDrawing(call('upload'), messages, upload, original).image, upload)
  for (const source of ['previous', 'original', 'new'] as const) {
    assert.throws(() => resolveDrawing(call(source), messages, upload, original))
  }
  assert.throws(() => resolveDrawing(call('upload'), messages))
})

test('a new picture carries no old attachment, and references resolve only within this conversation', () => {
  assert.deepEqual(resolveDrawing(call('new'), messages, undefined, original),
    { image: undefined, referenceId: undefined, prompt: call('new').prompt })
  assert.equal(resolveDrawing(call('previous'), messages, undefined, original).referenceId, 'second')
  assert.equal(resolveDrawing(call('original'), messages, undefined, original).image, original)
  assert.throws(() => resolveDrawing(call('previous'), []))
  assert.throws(() => resolveDrawing(call('original'), [], undefined, original), /重新选择/)
  assert.throws(() => resolveDrawing(call('original'), messages), /重新选择/)
})

test('prose and malformed tool results cannot supply arbitrary images or start jobs', () => {
  for (const payload of [
    null, 'draw_image', { text: JSON.stringify(call('new')) }, { source: 'new', prompt: ' ' },
    { source: 'new', prompt: 'x'.repeat(4001) }, { source: 'unknown', prompt: 'x' },
    { ...call('previous'), referenceId: 'another-thread' }, { ...call('new'), url: 'https://example.org' },
  ]) assert.throws(() => resolveDrawing(payload as DrawingCall, messages))
})
