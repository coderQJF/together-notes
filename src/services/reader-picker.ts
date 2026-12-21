import { normalizeReaderText, type ReaderImportProgressHandler, type ReaderTextFile } from './reader-import'
// #ifdef WEB
import { decodeReaderText } from './reader-import'
// #endif
// #ifdef APP-ANDROID
import { importReaderText } from '@/uni_modules/together-media-files'
// #endif

type SelectedFile = { name: string; path: string; size: number; arrayBuffer?: () => Promise<ArrayBuffer> }

async function readFile(file: SelectedFile, onProgress?: ReaderImportProgressHandler): Promise<ReaderTextFile> {
  const name = file.name.trim()
  if (!/\.txt$/i.test(name)) throw new Error('目前只支持导入 TXT 文件')
  const totalBytes = Number(file.size) || undefined
  onProgress?.({ phase: 'reading', name, bytesRead: 0, totalBytes })
  // #ifdef APP-ANDROID
  return new Promise<ReaderTextFile>((resolve, reject) => {
    importReaderText(file.path, (bytesRead, decoding) => {
      onProgress?.({ phase: decoding ? 'decoding' : 'reading', name, bytesRead, totalBytes: decoding ? bytesRead : totalBytes })
    }, (error, text, size) => {
      if (error) { reject(new Error(error)); return }
      try {
        resolve({ name, size, text: normalizeReaderText(text) })
      } catch (reason) { reject(reason) }
    })
  })
  // #endif
  // #ifdef WEB
  const source = await (file.arrayBuffer?.() ?? fetch(file.path).then(response => response.arrayBuffer()))
  onProgress?.({ phase: 'decoding', name, bytesRead: source.byteLength, totalBytes: source.byteLength })
  return { name, size: source.byteLength, text: decodeReaderText(source) }
  // #endif
  // #ifndef APP-ANDROID || WEB
  throw new Error('当前平台暂不支持本机文件导入')
  // #endif
}

export function chooseReaderTextFile(onProgress?: ReaderImportProgressHandler): Promise<ReaderTextFile | null> {
  // #ifdef APP-ANDROID || WEB
  return new Promise((resolve, reject) => {
    onProgress?.({ phase: 'choosing' })
    let waiting = true
    const timer = setTimeout(() => {
      waiting = false
      reject(new Error('等待系统文件选择结果超时，请重新选择'))
    }, 120000)
    uni.chooseFile({
      count: 1,
      extension: ['.txt'],
      success(result) {
        clearTimeout(timer)
        if (!waiting) return
        const file = (Array.isArray(result.tempFiles) ? result.tempFiles[0] : result.tempFiles) as SelectedFile | undefined
        if (!file) { resolve(null); return }
        readFile(file, onProgress).then(resolve, reject)
      },
      fail(result) {
        clearTimeout(timer)
        if (!waiting) return
        if (('errCode' in result && Number(result.errCode) === 1101001) || /cancel|取消/i.test(result.errMsg)) resolve(null)
        else reject(new Error('无法选择 TXT 文件'))
      },
    })
  })
  // #endif
  // #ifndef APP-ANDROID || WEB
  return Promise.reject(new Error('当前平台暂不支持本机文件导入'))
  // #endif
}
