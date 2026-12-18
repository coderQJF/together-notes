import { request } from '@/services/api'

export type LocalImage = { url: string; release(): void }

// #ifdef MP-WEIXIN
declare const wx: { env: { USER_DATA_PATH: string } }
// #endif

async function localImage(data: string): Promise<LocalImage> {
  // #ifdef H5
  const url = URL.createObjectURL(new Blob([uni.base64ToArrayBuffer(data)], { type: 'image/jpeg' }))
  return { url, release: () => URL.revokeObjectURL(url) }
  // #endif
  // #ifndef H5
  const name = `notes-ai-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`
  // #ifdef MP-WEIXIN
  const fs = uni.getFileSystemManager()
  const path = wx.env.USER_DATA_PATH + '/' + name
  const remove = () => fs.unlink({ filePath: path, fail: () => {} })
  await new Promise<void>((resolve, reject) => fs.writeFile({
    filePath: path, data, encoding: 'base64', success: () => resolve(),
    fail: () => { remove(); reject(new Error('图片缓存失败，请检查微信可用空间')) },
  }))
  return { url: path, release: remove }
  // #endif
  // #ifdef APP-PLUS
  if (plus.os.name === 'Android') {
    // Write the exact JPEG to the app's private cache, without gallery access.
    const android = plus.android as any
    const cache = android.invoke(android.runtimeMainActivity(), 'getCacheDir')
    const file = android.newObject('java.io.File', cache, name)
    const removeFile = () => { android.invoke(file, 'delete') }
    try {
      const bytes = android.invoke('android.util.Base64', 'decode', data, 0)
      const output = android.newObject('java.io.FileOutputStream', file)
      try { android.invoke(output, 'write', bytes) }
      finally { android.invoke(output, 'close') }
      return { url: 'file://' + android.invoke(file, 'getAbsolutePath'), release: removeFile }
    } catch {
      removeFile()
      throw new Error('无法缓存图片，请检查手机可用空间')
    }
  }
  const appPath = '_doc/' + name
  if (!plus.nativeObj?.Bitmap) throw new Error('当前版本不支持图片预览，请更新应用')
  const bitmap = new plus.nativeObj.Bitmap!(name)
  const discard = () => plus.io.resolveLocalFileSystemURL(appPath, entry => entry.remove())
  try {
    await new Promise<void>((resolve, reject) => bitmap.loadBase64Data('data:image/jpeg;base64,' + data, resolve, reject))
    await new Promise<void>((resolve, reject) => bitmap.save(appPath, { format: 'jpg', quality: 100 }, () => resolve(), reject))
    return { url: appPath, release: discard }
  } catch {
    discard()
    throw new Error('无法缓存图片，请检查手机可用空间')
  } finally {
    bitmap.clear()
  }
  // #endif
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
  // #ifdef H5
  const link = document.createElement('a')
  link.href = url
  link.download = `小记-AI-${Date.now()}.jpg`
  document.body.appendChild(link)
  try { link.click() } finally { link.remove() }
  return Promise.resolve()
  // #endif
  // #ifndef H5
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
