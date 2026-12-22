import type { ApiError, request } from '@/services/api'
import type { ChatImage } from './media'
import type { Thread } from './types'

type JobResult = { state: 'pending' } | { state: 'done'; thread: Thread }
type Notice = { title?: string; message: string; code?: string }

type ChatSend = {
  text: string
  model: string
  threadId?: string
  image?: ChatImage
  autoDraw?: boolean
  attempt?: { requestId: string; referenceId?: string; prompt: string }
}

// Native transports can turn an undefined property into JSON null. Send just
// one image source and never include a device path or preview in the payload.
export function chatSendBody({ text, model, threadId, image, autoDraw, attempt }: ChatSend) {
  return {
    text, model,
    ...(threadId ? { threadId } : {}),
    ...(attempt ? { draw: true, async: true, requestId: attempt.requestId, drawPrompt: attempt.prompt } :
      autoDraw && text.trim() ? { autoDraw: true } : {}),
    ...(image ? { image: { data: image.data, mime: image.mime } } :
      attempt?.referenceId ? { referenceId: attempt.referenceId } : {}),
  }
}

const issues: Record<string, [string, string]> = {
  quota_exhausted: ['OpenAI API 额度已用完', '请检查账户余额和项目用量上限，或在模型设置里更换 Key。'],
  relay_offline: ['电脑中转已断开', '请确认中转电脑已联网，并打开中转助手。'],
  relay_proxy_unavailable: ['电脑代理连接失败', '中转助手在线，请检查代理服务和端口。'],
  relay_busy: ['电脑中转正忙', '请等当前请求完成后再试。'],
  relay_blocked: ['中转权限已暂停', '请联系站长恢复权限。'],
  invalid_key: ['OpenAI API Key 无效', '请在模型设置里更新密钥。'],
  network_error: ['中转网络连接异常', '请检查中转服务和电脑到 OpenAI 的网络连接。'],
  provider_slow: ['OpenAI 暂未返回结果', '本次没有自动重发。请稍后查看对话历史。'],
  job_not_found: ['暂时查不到这次生图任务', '请先查看对话历史，避免重复生成。'],
  request_conflict: ['绘图请求已变更', '请先查看对话历史，确认上一次的结果。'],
  image_pending: ['图片仍在生成中', '稍后再次发送原消息可继续查看进度。'],
  save_failed: ['生成结果保存失败', '本次没有自动重发，请先查看对话历史。'],
  REQUEST_TIMEOUT: ['暂时没有收到小记的回复', '请检查网络，稍后查看对话历史。'],
  NETWORK_ERROR: ['无法连接小记服务', '请检查设备的网络连接。'],
  HTTP_502: ['小记服务暂时无法连接', '请稍后查看对话历史。'],
  HTTP_503: ['小记服务暂不可用', '请稍后查看对话历史。'],
  HTTP_504: ['暂时没有收到小记的回复', '请稍后查看对话历史。'],
}

export function chatNotice(error: unknown): Notice {
  const { code, message } = (error || {}) as Partial<ApiError>
  if (code === 'quota_exhausted' && message && /已达上限|余额已用完/.test(message)) {
    return { code, title: issues[code][0], message }
  }
  const issue = code && Object.prototype.hasOwnProperty.call(issues, code) && issues[code]
  if (issue) return { code, title: issue[0], message: issue[1] }
  if (code === 'rate_limited') return { code, title: '请求过于频繁', message: message && message !== '请求失败' ? message : '请稍后再试。' }
  return { code, message: message || '未收到结果，请检查网络连接。' }
}

// Only retry transport errors. Typed failures from the relay are final even on a 5xx response.
const transient = new Set(['NETWORK_ERROR', 'REQUEST_TIMEOUT', 'HTTP_502', 'HTTP_503', 'HTTP_504', 'image_pending'])
export function isTransientChatError(reason: unknown): boolean {
  return transient.has((reason as ApiError | null)?.code || '')
}

// Retry only the read-only job endpoint. Replaying /send could start a second generation.
export async function waitForImage(jobId: string, current: () => boolean, read: typeof request): Promise<Thread | undefined> {
  const path = '/ai-chat/jobs/' + encodeURIComponent(jobId)
  // The 4K drawing service can run for 620 seconds before reporting a timeout.
  const deadline = Date.now() + 635_000
  let failures = 0
  while (current()) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (!current()) return
    try {
      const result = await read<JobResult>(path, 'GET', undefined, { timeout: 10000 })
      if (!current()) return
      if (result.state === 'done') return result.thread
      failures = 0
    } catch (error) {
      if (!current()) return
      if (!isTransientChatError(error) || ++failures >= 3) throw error
    }
    // Poll at least once after the app resumes, even if the deadline passed in the background.
    if (Date.now() >= deadline) throw Object.assign(new Error('图片仍在生成中'), { code: 'image_pending' })
  }
}
