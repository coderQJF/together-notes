import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imageIntent, needsPhotoIntent, reuseImageIntent } from '../src/features/ai-chat/image-intent.ts'

const attached = { hasPhoto: true }
const history = { hasPreviousImage: true }

test('reports of failed generations and capability questions do not trigger another charge', () => {
  for (const text of [
    '生成图片失败了', '上次生成的图片在哪', '上一张生成失败了', '出图一直没反应',
    '我想知道能不能生成图片', '你能生成一张图片吗', '我上次生成图片花了多少',
    '帮我生成一张图片，不要画了', '取消生成图片', '画蛇添足的意思', '给待办加一条提醒',
  ]) {
    for (const ctx of [{}, attached, history]) assert.equal(imageIntent(text, ctx), false, text)
  }
})

test('short photo edits need an active photo, while a fresh portrait needs none', () => {
  for (const text of [
    '把狗狗变成戴斗笠的侠客', '给它加个斗笠', '把它变成小熊猫',
    '帮我转卡通图片', '请你帮我做卡通图片', '画成卡通图片', '做成萌萌的治愈系卡通插画',
  ]) {
    assert.equal(imageIntent(text), false, text)
    assert.equal(imageIntent(text, history), true, text)
    assert.equal(imageIntent(text, attached), true, text)
    assert.equal(reuseImageIntent(text), true, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
  assert.equal(needsPhotoIntent('在原图上加一顶帽子'), true)
  assert.equal(imageIntent('帮我出一张图'), true)
  assert.equal(imageIntent('帮我生成一张白底证件照'), true)
})

test('cartoon capability questions and failure reports never start a job or attach history', () => {
  for (const text of [
    '你能生成卡通图片吗？', '可以生成卡通图片吗？', '支持生成卡通图片吗？', '你能不能生成卡通图片',
    '你可以把照片变成卡通图片吗？', '这张照片能生成卡通图吗？', '请问生成卡通图吗？',
    '没有生成卡通图', '不能生成卡通图片', '目前无法直接将照片生成卡通图片', '你没给我生成卡通图',
    '生成卡通图失败了', '生成卡通图报错', '生成的卡通图保存不了', '生成卡通图了吗',
    '不要再给我生成卡通图', '不要把这张图转换成卡通图片', '推荐适合这张照片的卡通画风',
  ]) {
    for (const ctx of [{}, attached, history, { ...attached, ...history }]) {
      assert.equal(imageIntent(text, ctx), false, text)
    }
    assert.equal(reuseImageIntent(text), false, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
})

test('explicit drawing commands work without a mode switch', () => {
  for (const text of [
    '帮我生成动漫卡通可爱图', '帮我画一只狗', '请把这张照片转成水彩风格', '做一张海报',
    '生成一张图片，内容是夕阳下的海滩', '请给我出图', 'Generate an image of a lake',
    '能不能帮我画个蓝色的小猫呀？', '画一只狗，不要有文字', '给我一张可爱的猫咪壁纸',
    '帮我做个头像吧', '想要一幅风景画', '麻烦你帮我画只兔子', '来张可爱小猫图！',
    '帮我画一只猫，背景不要画人', '照着这张图生成，不用画背景',
    'Can you draw a cat?', 'Please paint a sunset', 'Create a watercolor portrait of a dog.',
  ]) assert.equal(imageIntent(text), true, text)
})

test('questions, negation, requests for prompts and non-image outputs stay in chat even with a photo', () => {
  for (const text of [
    '', '这张图里有什么？', '请介绍照片里的狗', '帮我生成一个日程', '写一句生成图片的提示词',
    '如何生成这张图片？', '不用生成图片，告诉我思路', 'keep this as a drawing prompt',
    '不要画图，只回答我', '不用给我画一只狗', '别出图', '你可以生成图片吗？', '能画图吗？',
    '请帮我分析这张图片', '这张照片是什么风格？', '能把背景换成雪山吗，怎么操作？',
    '帮我画一张表格', '生成图表', '生成一张日程表', '生成一段画图的 Python 代码',
    '帮我画个流程图', '帮我生成图片标题和文案', '只给关键词', '这幅画是谁画的？',
    '请把这张照片中的文字提取出来', '把上面的回答换成英文', '这张图改成动漫风好看吗？',
    '做一张计划表', '换成英文', '改成表格', '把这句话改成更通顺的表达', '换成简短的说法',
    '画一张表', '你支持图片生成吗', '这张图是 AI 生成的吗？', '不用把这张照片改成手绘',
    '帮我看一下这张照片，不要生成图片', '这张照片生成的配色方案', '把这张图里的句子换成其他说法',
    'Can you generate images?', 'How can I turn this photo into a cartoon?', 'Explain this image.',
    'Please do not generate an image.', 'Draw a chart', 'Generate a table from this photo',
    'What would you change about this photo?', 'Make a prompt for a cute cartoon', 'change the subject',
  ]) {
    for (const context of [{}, attached, history]) assert.equal(imageIntent(text, context), false, text)
    assert.equal(reuseImageIntent(text), false, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
})

test('a bare style is meaningful on a fresh upload only', () => {
  for (const text of [
    '动漫风', '日系漫画风格', 'Q版', '卡通风吧', '水彩', 'anime style', 'Watercolor please!',
    '卡通图', '动漫图', '卡通动漫图', '萌萌的卡通图片', '萌萌的治愈系卡通插画', '卡通图片，萌萌的',
    '日系Q版手绘风', '萌萌哒的卡通图', '可爱的卡通插画',
  ]) {
    assert.equal(imageIntent(text, attached), true, text)
    assert.equal(imageIntent(text, { ...attached, ...history }), true, text)
    assert.equal(imageIntent(text), false, text)
    assert.equal(imageIntent(text, history), false, text)
    assert.equal(reuseImageIntent(text), false, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
})

test('edits and variants can use the preceding image, with no cross-topic carryover', () => {
  for (const text of [
    '再来一张卡通图', '再来一张', '换成水彩', '把背景换成雪山', '去掉背景', '改成Q版吧',
    '再画一张', '再可爱一点', 'change the background to blue', 'make it brighter', 'one more',
    '再帮我生成一张卡通图', '再来一个卡通头像', 'Turn this into anime',
    '再给我生成卡通图', '重新生成萌萌的卡通图片',
  ]) {
    assert.equal(imageIntent(text, attached), true, text)
    assert.equal(imageIntent(text, history), true, text)
    assert.equal(reuseImageIntent(text), true, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
  for (const text of ['再来一张', '换成水彩', '把背景换成雪山', 'one more']) {
    assert.equal(imageIntent(text), false, text)
  }
  for (const text of [
    '画一只狗', '帮我生成动漫卡通可爱图', '给我画一张星空图', '做一张海报',
    '生成卡通动漫图', '帮我生成卡通图片', '生成萌萌的治愈系卡通插画',
    '帮我生成一张没有背景的卡通画',
    '不用原图，生成一张猫咪图', '不要用上一张图，帮我生成一张新图',
    'generate a new image of a mountain', 'please draw another cat',
  ]) {
    assert.equal(imageIntent(text), true, text)
    assert.equal(imageIntent(text, attached), true, text)
    assert.equal(imageIntent(text, history), true, text)
    assert.equal(reuseImageIntent(text), false, text)
    assert.equal(needsPhotoIntent(text), false, text)
  }
})

test('an explicit request to work from a specific picture requires that picture even after reopening history', () => {
  for (const text of [
    '按原图', '请按原图再生成一张', '基于上图画个头像', '帮我把这张照片转成水彩风格',
    '照片转卡通', '把这张照片弄成卡通图', '帮我把照片变卡通', '将照片生成卡通图片',
    '我要把这张照片变卡通', '把这张照片改成可爱的卡通插画',
    '把上一张改成Q版', '用我上传的图片做个头像', '将这张图转成动漫风',
    '基于原图，重新帮我画一只猫', '把图中的人变成动漫角色', '把上图改得可爱一些',
    '照着这张图生成，不用画背景', 'Based on the previous photo, draw a girl',
    'Turn this photo into a cartoon', 'Create an illustration based on the previous image.',
  ]) {
    assert.equal(imageIntent(text), true, text)
    assert.equal(imageIntent(text, attached), true, text)
    assert.equal(imageIntent(text, history), true, text)
    assert.equal(reuseImageIntent(text), true, text)
    assert.equal(needsPhotoIntent(text), true, text)
  }
})
