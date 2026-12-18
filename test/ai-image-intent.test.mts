import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imageIntent } from '../src/features/ai-chat/image-intent.ts'

test('image commands suggest a separately confirmed drawing', () => {
  for (const text of [
    '帮我生成动漫卡通可爱图', '帮我画一只狗', '请把这张照片转成水彩风格', '做一张海报',
    '生成一张图片，内容是夕阳下的海滩', '请给我出图', 'Generate an image of a lake',
  ]) assert.equal(imageIntent(text), true, text)
})

test('questions about uploaded pictures, prompt writing and ordinary messages stay in chat', () => {
  for (const text of [
    '', '这张图里有什么？', '请介绍照片里的狗', '帮我生成一个日程', '写一句生成图片的提示词',
    '如何生成这张图片？', '不用生成图片，告诉我思路', 'keep this as a drawing prompt',
  ]) assert.equal(imageIntent(text), false, text)
})
