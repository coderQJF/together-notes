import type { Attachment } from './api'

const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const TOO_LARGE = '单张图片不能超过 12MB'
const READ_ERROR = '读取图片失败，请重新选择'
const SAVE_ERROR = '图片保存到本机失败，请检查可用空间'

function checkSize(size: number) {
  if (!Number.isFinite(size) || size <= 0) throw new Error('图片内容为空')
  if (size > MAX_IMAGE_BYTES) throw new Error(TOO_LARGE)
}

export function imageMime(name: string) {
  const extension = name.split('.').pop()?.toLowerCase()
  return extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : extension === 'gif' ? 'image/gif' : 'image/jpeg'
}

// #ifdef WEB
export async function webImageBytes(path: string) {
  if (!/^(blob:|data:image\/)/i.test(path)) throw new Error(READ_ERROR)
  const response = await fetch(path)
  if (!response.ok) throw new Error(READ_ERROR)
  const bytes = await response.arrayBuffer()
  checkSize(bytes.byteLength)
  return bytes
}
// #endif

// #ifndef WEB
// The classic @dcloudio/types declarations omit uni-app x's filesystem roots.
type FileRoots = { USER_DATA_PATH: string; CACHE_PATH: string; SANDBOX_PATH: string; ANDROID_INTERNAL_SANDBOX_PATH: string }
const roots = () => (uni as typeof uni & { env: FileRoots }).env
function userDirectory() {
  // #ifdef MP-WEIXIN
  return wx.env.USER_DATA_PATH
  // #endif
  // #ifdef APP
  return roots().USER_DATA_PATH
  // #endif
}
// #ifdef MP-WEIXIN
declare const wx: { env: { USER_DATA_PATH: string } }
// #endif
export function imageCacheDirectory() {
  // #ifdef APP
  return roots().CACHE_PATH
  // #endif
  // #ifdef MP-WEIXIN
  return userDirectory()
  // #endif
}

export function removeTemporaryMedia(filePath: string) {
  if (!filePath) return
  try { uni.getFileSystemManager().unlink({ filePath, fail: () => {} }) } catch {}
}

export function writeBase64(filePath: string, data: string) {
  return new Promise<void>((resolve, reject) => uni.getFileSystemManager().writeFile({
    filePath, data, encoding: 'base64', success: () => resolve(),
    fail: () => reject(new Error(SAVE_ERROR)),
  }))
}

export function readMediaBase64(filePath: string) {
  return new Promise<string>((resolve, reject) => uni.getFileSystemManager().readFile({
    filePath, encoding: 'base64',
    success: result => typeof result.data === 'string' ? resolve(result.data) : reject(new Error(READ_ERROR)),
    fail: () => reject(new Error(READ_ERROR)),
  }))
}

export function copyMedia(srcPath: string, destPath: string) {
  return new Promise<void>((resolve, reject) => uni.getFileSystemManager().copyFile({
    srcPath, destPath, success: () => resolve(), fail: () => reject(new Error(SAVE_ERROR)),
  }))
}

function fileSize(path: string) {
  return new Promise<number>((resolve, reject) => uni.getFileSystemManager().stat({
    path, recursive: false,
    success: result => {
      // Vapor returns FileStats[], whereas WeChat may return a single Stats object.
      const stats = Array.isArray(result.stats) ? result.stats[0]?.stats : result.stats
      resolve(Number(stats?.size))
    },
    fail: () => reject(new Error(READ_ERROR)),
  }))
}

async function canRead(path: string) {
  return new Promise<boolean>(resolve => uni.getFileSystemManager().access({
    path, success: () => resolve(true), fail: () => resolve(false),
  }))
}

// Older Android builds persisted either a private note-images URI or a
// _doc/uniapp_save path. Resolve only this app's known roots and never move
// the original. Keeping the saved value unchanged also allows rollback.
export async function resolveImagePath(path: string) {
  // #ifdef APP-ANDROID
  const file = path.match(/^file:\/\/\/data\/(?:user\/\d+|data)\/cn\.coderf\.togethernotes\/files\/note-images\/(local-file-[\w.-]+)$/i)
  if (file) return roots().ANDROID_INTERNAL_SANDBOX_PATH + '/files/note-images/' + file[1]
  if (/^_doc\//.test(path)) {
    if (!/^_doc\/uniapp_save\/[\w.-]+$/.test(path) || path.includes('..')) throw new Error(READ_ERROR)
    const appId = uni.getAppBaseInfo().appId
    if (!/^__UNI__[\w-]+$/.test(appId)) throw new Error(READ_ERROR)
    const suffix = '/apps/' + appId + '/doc/' + path.slice(5)
    for (const directory of [roots().ANDROID_INTERNAL_SANDBOX_PATH + '/files', roots().USER_DATA_PATH, roots().SANDBOX_PATH]) {
      if (await canRead(directory + suffix)) return directory + suffix
    }
    throw new Error('未找到旧版图片，请保留原应用数据')
  }
  // #endif
  return path
}

export async function availableImage(file: Attachment) {
  if (!file.localPath) return ''
  try {
    const path = await resolveImagePath(file.localPath)
    if (await canRead(path)) return path
  } catch {}
  if (file.id.startsWith('local-file-')) throw new Error('未找到本机图片，请保留原应用数据')
  return '' // A synchronized item can still load its authorized server copy.
}
// #endif

export async function saveNoteImage(path: string, name: string, reportedSize = 0): Promise<Attachment> {
  if (!path) throw new Error(READ_ERROR)
  if (reportedSize > MAX_IMAGE_BYTES) throw new Error(TOO_LARGE)
  const id = 'local-file-' + Date.now() + '-' + Math.random().toString(16).slice(2)
  // #ifdef WEB
  const bytes = await webImageBytes(path)
  return { id, name, size: bytes.byteLength, localPath: 'data:' + imageMime(name) + ';base64,' + uni.arrayBufferToBase64(bytes) }
  // #endif
  // #ifndef WEB
  const extension = name.match(/\.([a-z0-9]{2,5})$/i)?.[1] || 'jpg'
  const localPath = userDirectory() + '/' + id + '.' + extension
  try {
    if (path.startsWith('data:')) {
      const prefix = 'data:image/png;base64,'
      if (!path.startsWith(prefix + 'iVBORw0KGgo')) throw new Error(READ_ERROR)
      if (path.length - prefix.length > MAX_IMAGE_BYTES / 3 * 4) throw new Error(TOO_LARGE)
      await writeBase64(localPath, path.slice(prefix.length))
    } else {
      // Copy content:// while its temporary picker permission is still valid.
      await copyMedia(path, localPath)
    }
    const size = await fileSize(localPath)
    checkSize(size)
    return { id, name, size, localPath }
  } catch (error) {
    removeTemporaryMedia(localPath)
    throw error
  }
  // #endif
}
