import { remoteGeneratedImage } from '@/services/api'
// #ifdef APP-ANDROID
import { saveAlbumJpeg } from '@/uni_modules/together-media-files'
// #endif

export type LocalImage = { url: string; release(): void }

// #ifndef WEB
import { removeTemporaryMedia } from '@/services/local-images'
// #endif

const DOWNLOAD_TIMEOUT = 120_000

// Keep full-resolution files out of JS strings, including while saving to the album.
async function downloadImage(id: string): Promise<LocalImage> {
  const { url, header, checkStatus } = remoteGeneratedImage(id)
  // #ifdef WEB
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT)
  try {
    const response = await fetch(url, {
      headers: header, cache: 'no-store', redirect: 'error', signal: controller.signal,
    })
    checkStatus(response.status)
    const blob = await response.blob()
    if (blob.type !== 'image/jpeg' || !blob.size) throw new Error('图片格式无效')
    const preview = URL.createObjectURL(blob)
    return { url: preview, release: () => URL.revokeObjectURL(preview) }
  } finally {
    clearTimeout(timer)
  }
  // #endif
  // #ifndef WEB
  const result = await new Promise<UniApp.DownloadSuccessData>((resolve, reject) => uni.downloadFile({
    url, header, timeout: DOWNLOAD_TIMEOUT, success: resolve,
    fail: () => reject(new Error('图片下载失败，请检查网络和可用空间')),
  }))
  const release = () => removeTemporaryMedia(result.tempFilePath)
  try {
    checkStatus(result.statusCode)
    if (!result.tempFilePath) throw new Error('无法缓存图片，请检查可用空间')
    return { url: result.tempFilePath, release }
  } catch (error) {
    release()
    throw error
  }
  // #endif
}

let running = 0
const waiting: (() => void)[] = []

// All generated images share two download slots.
export async function loadGeneratedImage(imageId: string, current: () => boolean) {
  const session = uni.getStorageSync('session')
  const active = () => current() && session === uni.getStorageSync('session')
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve))
  else running++
  try {
    if (!active()) return
    const file = await downloadImage(imageId)
    if (active()) return file
    file.release()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

export async function saveGeneratedImage(url: string) {
  // #ifdef WEB
  const link = document.createElement('a')
  link.href = url
  link.download = `小记-AI-${Date.now()}.jpg`
  document.body.appendChild(link)
  try { link.click() } finally { link.remove() }
  return
  // #endif
  // #ifndef WEB
  const saved = () => uni.showToast({ title: '已保存到相册', icon: 'success' })
  // #ifdef APP-ANDROID
  const result = await new Promise<string>(resolve => saveAlbumJpeg(url, resolve))
  if (!result) {
    saved()
    return
  }
  // Android 9 and earlier still need the system write permission.
  if (result !== 'legacy') throw new Error(result)
  // #endif
  return new Promise<void>((resolve, reject) => uni.saveImageToPhotosAlbum({
    filePath: url,
    success: () => { saved(); resolve() },
    fail: error => {
      const message = error.errMsg || ''
      if (/cancel|取消/i.test(message)) return resolve()
      // #ifdef APP-ANDROID
      if (Number(error.errCode) === 1101005 || /permission|denied|权限/i.test(message)) {
        return reject(new Error('保存图片需要存储权限，请在系统设置中允许小记写入存储空间。'))
      }
      if (Number(error.errCode) === 1101003) {
        return reject(new Error('图片缓存已失效，请重新打开对话加载原图'))
      }
      // #endif
      // #ifdef MP-WEIXIN
      if (Number((error as {errno?: number}).errno) === 112 || /not declared in the privacy|隐私.*未声明/i.test(message)) {
        return reject(new Error('请联系管理员在微信小程序《用户隐私保护指引》中声明保存到相册的用途。'))
      }
      if (/privacy|隐私/i.test(message)) return reject(new Error('请按微信提示同意小程序《用户隐私保护指引》后重试。'))
      if (/auth|permission|denied|授权|权限/i.test(message)) {
        return reject(new Error('请在微信小程序设置中允许保存到相册，并检查微信的系统相册权限。'))
      }
      // #endif
      reject(new Error('保存失败，请检查手机可用空间后重试。'))
    },
  }))
  // #endif
}
