import { request } from '@/services/api'

export type LocalImage = { url: string; release(): void }

// #ifndef WEB
import { imageCacheDirectory, removeTemporaryMedia, writeBase64 } from '@/services/local-images'
// #endif

async function localImage(data: string): Promise<LocalImage> {
  // #ifdef WEB
  const url = URL.createObjectURL(new Blob([uni.base64ToArrayBuffer(data)], { type: 'image/jpeg' }))
  return { url, release: () => URL.revokeObjectURL(url) }
  // #endif
  // #ifndef WEB
  const name = `notes-ai-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`
  const path = imageCacheDirectory() + '/' + name
  const release = () => removeTemporaryMedia(path)
  try {
    await writeBase64(path, data)
    return { url: path, release }
  } catch {
    release()
    throw new Error('无法缓存图片，请检查可用空间')
  }
  // #endif
}

let running = 0
const waiting: (() => void)[] = []

// All generated images share two slots. Never put the base64 in reactive state.
export async function loadGeneratedImage(imageId: string, current: () => boolean) {
  const session = uni.getStorageSync('session')
  const active = () => current() && session === uni.getStorageSync('session')
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve))
  else running++
  try {
    if (!active()) return
    const image = await request<{data: string; mime: string}>('/ai-chat/images/' + encodeURIComponent(imageId))
    if (!active()) return
    if (image.mime !== 'image/jpeg' || !image.data?.startsWith('/9j/')) throw new Error('图片格式无效')
    const file = await localImage(image.data)
    if (active()) return file
    file.release()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

export function saveGeneratedImage(url: string) {
  // #ifdef WEB
  const link = document.createElement('a')
  link.href = url
  link.download = `小记-AI-${Date.now()}.jpg`
  document.body.appendChild(link)
  try { link.click() } finally { link.remove() }
  return Promise.resolve()
  // #endif
  // #ifndef WEB
  return new Promise<void>((resolve, reject) => uni.saveImageToPhotosAlbum({
    filePath: url,
    success: () => { uni.showToast({ title: '已保存到相册', icon: 'success' }); resolve() },
    fail: error => {
      const message = error.errMsg || ''
      if (/cancel|取消/i.test(message)) return resolve()
      // #ifdef MP-WEIXIN
      if (Number((error as {errno?: number}).errno) === 112 || /not declared in the privacy|隐私.*未声明/i.test(message)) {
        return reject(new Error('请联系管理员在微信小程序《用户隐私保护指引》中声明保存到相册的用途。'))
      }
      if (/privacy|隐私/i.test(message)) return reject(new Error('请按微信提示同意小程序《用户隐私保护指引》后重试。'))
      if (/auth|permission|denied|授权|权限/i.test(message)) {
        return reject(new Error('请在微信小程序设置中允许保存到相册，并检查微信的系统相册权限。'))
      }
      // #endif
      reject(new Error('保存失败，请检查系统相册权限和手机可用空间后重试。'))
    },
  }))
  // #endif
}
