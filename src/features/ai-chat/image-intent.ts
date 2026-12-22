import type { ChatImage } from './media'
import type { Message } from './types'

export type DrawingCall = {
  source: 'new' | 'upload' | 'previous' | 'original'
  prompt: string
}

// Never start a draw based on a keyword or an assistant's prose. Only withhold
// the optional tool for empty input, explicit opt-outs and text-only requests.
export function canOfferDrawing(text: string) {
  const input = text.trim()
  return Boolean(input) &&
    !/(?:不要|不用|别|无需|不必|不需要|禁止|停止|取消)(?:再|帮我|给我|直接)*(?:生图|画图|出图|绘制|生成图|生成照片|改图|修图)|只(?:要|用|需|回复|给我|输出)(?:文字|文本|提示词|关键词)|\b(?:don't|do not|never) (?:draw|generate|edit|paint)\b/i.test(input) &&
    !/(?:生成|出图|绘制|生图)[^，。]{0,24}(?:失败|报错|没反应|没成功|超时|保存不了|无法保存|没出来|了吗)(?:了|呢|啊)?[。？?！!]*$/.test(input)
}

// The model chooses a source category, never an image id, device path or URL.
export function resolveDrawing(call: DrawingCall, messages: Message[], upload?: ChatImage, original?: ChatImage) {
  if (!call || typeof call.prompt !== 'string' || !call.prompt.trim() || call.prompt.length > 4000 ||
      Object.keys(call).some(key => key !== 'source' && key !== 'prompt') ||
      Boolean(upload) !== (call.source === 'upload')) {
    throw new Error('绘图要求无效，本次未生成图片。')
  }
  let image: ChatImage | undefined
  let referenceId: string | undefined
  switch (call.source) {
    case 'upload':
      image = upload
      break
    case 'previous':
      referenceId = messages.slice().reverse().find(row => row.role === 'assistant' && row.generatedImage)?.generatedImage
      if (!referenceId) throw new Error('当前对话没有可用的生成图，请重新选择图片。')
      break
    case 'original':
      if (!original || !messages.some(row => row.role === 'user' && row.image)) {
        throw new Error('请重新选择要参考的照片。上传的原图不会保存在对话历史里。')
      }
      image = original
      break
    case 'new':
      break
    default:
      throw new Error('未找到指定的参考图，本次未生成图片。')
  }
  return { prompt: call.prompt.trim(), image, referenceId }
}
