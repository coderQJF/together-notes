// #ifndef H5
import { attachmentBase64 } from '@/services/api'
// #endif
// #ifdef APP-PLUS
import { copyAndroidImage } from '@/services/local-images'
// #endif

export type ChatImage = { data: string; mime: string; preview?: string }
export type ChatVoice = { data: string; extension: string }
export type VoiceRecorder = {
  start(): Promise<void>
  stop(): Promise<ChatVoice>
  cancel(): void
}

const MAX_IMAGE_BYTES = 1280 * 1024
const MAX_AUDIO_BYTES = Math.floor(1.4 * 1024 * 1024)
const IMAGE_TOO_LARGE = '图片压缩后仍然过大，请裁剪后再试'
const AUDIO_TOO_LARGE = '录音文件过大，请缩短语音再试'
const MIC_ERROR = '无法录音，请允许麦克风权限并确认未被占用'
const SIZES = [[1600, 86], [1280, 76], [960, 68]] as const

function cancelled() {
  const error = new Error('已取消')
  error.name = 'AbortError'
  return error
}

// #ifdef MP-WEIXIN
function wechatPermissionMessage(error: unknown, permission: '相机' | '相册' | '麦克风') {
  const detail = error as { errno?: number; errMsg?: string; message?: string } | undefined
  const message = detail?.errMsg || detail?.message || String(error || '')
  if (Number(detail?.errno) === 112 || /not declared in the privacy|隐私.*未声明|未声明.*隐私/i.test(message)) {
    return `小程序尚未声明${permission}用途，请联系管理员补充微信小程序《用户隐私保护指引》。`
  }
  if (/privacy|隐私/i.test(message)) {
    return '尚未同意小程序《用户隐私保护指引》，请重试并按微信提示授权，或用文字提问。'
  }
  if (/auth(?:orization)? deny|denied|not authori[sz]ed|not granted|拒绝|未授权/i.test(message)) {
    return `${permission}未授权，请检查小程序设置和手机系统中微信的${permission}权限。`
  }
}
// #endif

function byteCount(data: string) {
  return data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
}

export async function chooseChatImage(source: 'camera' | 'album'): Promise<ChatImage> {
  const selected = await new Promise<UniApp.ChooseImageSuccessCallbackResult>((resolve, reject) => {
    uni.chooseImage({
      count: 1, sourceType: [source], sizeType: ['compressed'],
      success: resolve,
      fail: error => {
        if (/cancel|取消/i.test(error.errMsg)) return reject(cancelled())
        // #ifdef MP-WEIXIN
        const message = wechatPermissionMessage(error, source === 'camera' ? '相机' : '相册')
        if (message) return reject(new Error(message))
        // #endif
        reject(new Error(source === 'camera' ? '无法拍照，请检查相机权限或从相册选择' : '无法选择图片，请检查相册权限'))
      },
    })
  })
  const file = Array.isArray(selected.tempFiles) ? selected.tempFiles[0] : selected.tempFiles
  if (!file) throw cancelled()
  // #ifdef H5
  return imageFromFile(file as File)
  // #endif
  // #ifndef H5
  const path = Array.isArray(selected.tempFilePaths) ? selected.tempFilePaths[0] : String(selected.tempFilePaths || '')
  if (!path) throw cancelled()
  return { ...await nativeImage(path, file.size), preview: path }
  // #endif
}

export async function imageFromFile(file: File): Promise<ChatImage> {
  // #ifdef H5
  if (!file.size || file.type === 'image/svg+xml' || (file.type && !file.type.startsWith('image/'))) {
    throw new Error('请选择照片或截图')
  }
  if (file.size > 24 * 1024 * 1024) throw new Error('原图超过 24 MB，请选择较小的图片')
  const url = URL.createObjectURL(file)
  const image = new Image()
  const canvas = document.createElement('canvas')
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('无法读取图片，请尝试 JPG、PNG 或 WebP 格式'))
      image.src = url
    })
    // Browser decoding applies EXIF orientation. Re-encoding removes location metadata.
    const ctx = canvas.getContext('2d')
    if (!ctx || !image.naturalWidth || !image.naturalHeight) throw new Error('无法处理图片')
    for (const [edge, quality] of SIZES) {
      const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', quality / 100).split(',')[1]
      if (data && byteCount(data) <= MAX_IMAGE_BYTES) return { mime: 'image/jpeg', data }
    }
    throw new Error(IMAGE_TOO_LARGE)
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
  // #endif
  // #ifndef H5
  throw new Error('请从相册选择图片')
  // #endif
}

// #ifndef H5
async function readLocal(path: string) {
  if (!path) throw new Error('文件读取失败')
  return attachmentBase64({ localPath: path, id: '', name: '', size: 0 })
}

function releaseTemp(path: string) {
  if (!path) return
  // #ifdef APP-PLUS
  plus.io.resolveLocalFileSystemURL(path, entry => entry.remove())
  // #endif
  // #ifdef MP-WEIXIN
  uni.getFileSystemManager().unlink({ filePath: path, fail: () => {} })
  // #endif
}

function imageMime(data: string) {
  if (data.startsWith('/9j/')) return 'image/jpeg'
  if (data.startsWith('iVBORw0KGgo')) return 'image/png'
  if (data.startsWith('UklGR') && data.slice(11, 16) === 'XRUJQ') return 'image/webp'
  throw new Error('请选择 JPG、PNG 或 WebP 格式的图片')
}

async function nativeImage(original: string, size: number): Promise<ChatImage> {
  let path = original
  // #ifdef APP-PLUS
  if (path.startsWith('content://')) {
    const copy = await copyAndroidImage(path, 'chat.jpg')
    path = copy.localPath!
  }
  // #endif
  try {
    const info = await new Promise<{width: number; height: number}>((resolve, reject) =>
      uni.getImageInfo({src: path, success: resolve, fail: () => reject(new Error('图片无法打开，请换一张再试'))}))
    for (const [edge, quality] of SIZES) {
      const target = Math.min(edge, Math.max(info.width, info.height))
      const compressed = await new Promise<string>(resolve => uni.compressImage({
        src: path, quality,
        ...(info.width >= info.height ? {compressedWidth: target} : {compressedHeight: target}),
        success: result => resolve(result.tempFilePath),
        fail: () => resolve(''),
      }))
      if (!compressed && size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
      try {
        const data = await readLocal(compressed || path)
        if (byteCount(data) <= MAX_IMAGE_BYTES) return { data, mime: imageMime(data) }
      } finally {
        if (compressed && compressed !== path) releaseTemp(compressed)
      }
    }
    throw new Error(IMAGE_TOO_LARGE)
  } finally {
    if (path !== original) releaseTemp(path)
  }
}
// #endif

type VoiceSession = {
  open(): Promise<void>
  finish(): Promise<ChatVoice>
  abort(): void
}

// #ifdef H5
function browserVoice(): VoiceSession {
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let aborted = false
  let failed = false
  const chunks: Blob[] = []
  function release() {
    stream?.getTracks().forEach(track => track.stop())
    stream = undefined
  }
  return {
    async open() {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('当前浏览器不支持录音，请使用支持录音的浏览器并通过 HTTPS 访问')
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
        if (aborted) throw cancelled()
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(
          mime => MediaRecorder.isTypeSupported(mime))
        recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48000 })
        recorder.ondataavailable = event => {
          if (!aborted && event.data.size) chunks.push(event.data)
        }
        recorder.onerror = () => { failed = true; release() }
        recorder.onstop = release
        recorder.start()
      } catch {
        release()
        throw aborted ? cancelled() : new Error(MIC_ERROR)
      }
    },
    async finish() {
      const active = recorder
      if (!active || failed || active.state === 'inactive') throw new Error('录音已中断，请重新录音')
      try {
        await new Promise<void>((resolve, reject) => {
          active.onerror = () => reject(new Error(MIC_ERROR))
          active.onstop = () => resolve()
          active.stop()
        })
      } finally {
        release()
      }
      if (aborted) throw cancelled()
      const blob = new Blob(chunks, { type: active.mimeType || chunks[0]?.type })
      if (!blob.size) throw new Error('录音为空，请多说几秒')
      if (blob.size > MAX_AUDIO_BYTES) throw new Error(AUDIO_TOO_LARGE)
      const extension = blob.type.match(/^audio\/(webm|mp4|ogg|wav)/i)?.[1]
      if (!extension) throw new Error('浏览器录音格式不支持，请更换浏览器')
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(new Error('读取录音失败'))
        reader.readAsDataURL(blob)
      })
      return { data, extension }
    },
    abort() {
      aborted = true
      if (recorder && recorder.state !== 'inactive') recorder.stop()
      release()
    },
  }
}
// #endif

// #ifndef H5
// UniApp exposes one recorder for the whole runtime. Bind listeners just once,
// including on WeChat versions that expose no way to unregister them.
let manager: UniApp.RecorderManager | undefined
let owner: { start(): void; end(path?: string, error?: unknown): void } | undefined

function nativeManager() {
  if (manager) return manager
  if (!uni.getRecorderManager) throw new Error('当前版本不支持录音，请更新应用')
  const device = uni.getRecorderManager()
  device.onStart(() => owner ? owner.start() : device.stop())
  device.onStop(({ tempFilePath }) => owner?.end(tempFilePath))
  device.onError(error => owner?.end(undefined, error))
  manager = device
  return device
}

function nativeVoice(): VoiceSession {
  const device = nativeManager()
  let failureMessage = MIC_ERROR
  let aborted = false
  let recording = false
  let ended = false
  let stopping = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let resolveStart: () => void
  let rejectStart: (error: Error) => void
  let resolvePath: (path: string) => void
  const result = new Promise<string>(resolve => { resolvePath = resolve })
  const events = {
    start() {
      recording = true
      if (aborted) requestStop()
      else resolveStart()
    },
    end(path = '', error?: unknown) {
      if (ended) return
      if (timeout !== undefined) clearTimeout(timeout)
      owner = undefined
      ended = true
      // APP-PLUS retains its recording flag if a native error follows onStart.
      // #ifdef APP-PLUS
      if (!path && recording && !stopping) {
        try { device.stop() } catch {}
      }
      // #endif
      // #ifdef MP-WEIXIN
      failureMessage = wechatPermissionMessage(error, '麦克风') || MIC_ERROR
      // #endif
      if (!recording) rejectStart(aborted ? cancelled() : new Error(failureMessage))
      if (aborted) releaseTemp(path)
      resolvePath(path)
    },
  }

  function requestStop() {
    if (ended || stopping) return
    stopping = true
    if (timeout !== undefined) clearTimeout(timeout)
    // Some old native builds do not report a failed stop.
    timeout = setTimeout(() => events.end(), 5000)
    try { device.stop() } catch { events.end() }
  }

  return {
    async open() {
      if (owner) throw new Error('上一次录音正在结束，请稍后再试')
      const started = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject })
      owner = events
      try {
        device.start({ duration: 50000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000 })
      } catch (error) {
        events.end(undefined, error)
      }
      return started
    },
    async finish() {
      requestStop()
      const path = await result
      if (aborted) throw cancelled()
      if (!path) throw new Error(failureMessage)
      try {
        const data = await readLocal(path).catch(() => { throw new Error('读取录音失败') })
        if (!data) throw new Error('录音为空，请多说几秒')
        if (byteCount(data) > MAX_AUDIO_BYTES) throw new Error(AUDIO_TOO_LARGE)
        return { data, extension: 'mp3' }
      } finally {
        releaseTemp(path)
      }
    },
    abort() {
      aborted = true
      if (owner === events) {
        rejectStart(cancelled())
        if (recording) requestStop()
        else timeout = setTimeout(() => events.end(), 5000)
      } else if (ended && !stopping) {
        void result.then(releaseTemp)
      }
    },
  }
}
// #endif

export function createVoiceRecorder(): VoiceRecorder {
  let pending: VoiceSession | undefined
  let active = false
  return {
    async start() {
      if (pending) throw new Error('请先结束当前录音')
      // #ifdef H5
      pending = browserVoice()
      // #endif
      // #ifndef H5
      pending = nativeVoice()
      // #endif
      const session = pending
      try {
        await session.open()
        if (pending !== session) throw cancelled()
        active = true
      } catch (error) {
        if (pending === session) pending = undefined
        throw error
      }
    },
    async stop() {
      if (!pending || !active) throw new Error('录音尚未开始')
      active = false
      const session = pending
      try {
        const output = await session.finish()
        if (pending !== session) throw cancelled()
        return output
      } finally {
        if (pending === session) pending = undefined
      }
    },
    cancel() {
      const session = pending
      pending = undefined
      active = false
      session?.abort()
    },
  }
}
