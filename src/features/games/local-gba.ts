// #ifdef APP-ANDROID
import { gameFileMatches, deleteGameFile, saveGameFile } from '@/uni_modules/together-media-files'
// #endif

export interface StoredLocalGbaRom {
  name: string
  size: number
  sha256: string
  absolutePath: string
  localUrl: string
  importedAt: string
}

export type LocalGbaImportPhase = 'choosing' | 'copying'

export interface LocalGbaImportProgress {
  phase: LocalGbaImportPhase
  name?: string
  bytesCopied?: number
  totalBytes?: number
}

export type LocalGbaImportProgressHandler = (progress: LocalGbaImportProgress) => void

const STORAGE_KEY = 'together-notes.local-gba.v1'
const MAX_ROM_BYTES = 64 * 1024 * 1024

function readStoredRecord(): StoredLocalGbaRom | null {
  try {
    const value = uni.getStorageSync(STORAGE_KEY)
    if (!value || typeof value !== 'object') return null
    const candidate = value as Partial<StoredLocalGbaRom>
    if (!candidate.absolutePath || !candidate.localUrl || !candidate.name || !candidate.sha256) return null
    return {
      name: String(candidate.name),
      size: Math.max(0, Number(candidate.size) || 0),
      sha256: String(candidate.sha256),
      absolutePath: String(candidate.absolutePath),
      localUrl: String(candidate.localUrl),
      importedAt: String(candidate.importedAt || ''),
    }
  } catch {
    return null
  }
}

export function getStoredLocalGbaRom(): StoredLocalGbaRom | null {
  // #ifdef APP-ANDROID
  const record = readStoredRecord()
  if (record && gameFileMatches(record.absolutePath, record.size)) return record
  // #endif
  return null
}

export function chooseAndStoreLocalGbaRom(onProgress?: LocalGbaImportProgressHandler): Promise<StoredLocalGbaRom | null> {
  return new Promise((resolve, reject) => {
    // #ifdef APP-ANDROID
    onProgress?.({ phase: 'choosing' })
    let waiting = true
    const timer = setTimeout(() => {
      waiting = false
      reject(new Error('等待系统文件选择结果超时，请重新选择'))
    }, 120000)
    uni.chooseFile({
      count: 1,
      // Android providers disagree on MIME types for ROMs. Filter the returned name instead.
      type: 'all',
      success(result) {
        clearTimeout(timer)
        if (!waiting) return
        const file = Array.isArray(result.tempFiles) ? result.tempFiles[0] : result.tempFiles
        if (!file) { resolve(null); return }
        if (!('path' in file) || !file.path) { reject(new Error('无法读取所选文件')); return }
        const name = 'name' in file && typeof file.name === 'string' ? file.name : ''
        if (!/\.gba$/i.test(name)) { reject(new Error('请选择扩展名为 .gba 的游戏文件')); return }
        if (file.size > MAX_ROM_BYTES) { reject(new Error('这个 GBA 文件超过 64MB，无法导入')); return }
        const progress = (bytesCopied: number) => onProgress?.({ phase: 'copying', name, bytesCopied, totalBytes: file.size || undefined })
        progress(0)
        try {
          saveGameFile(file.path, file.size || 0, '', false, progress, (error, absolutePath, size, sha256) => {
            if (error) { reject(new Error(error)); return }
            try {
              const previous = readStoredRecord()
              const record: StoredLocalGbaRom = {
                name, size, sha256, absolutePath,
                localUrl: 'file://' + absolutePath,
                importedAt: new Date().toISOString(),
              }
              uni.setStorageSync(STORAGE_KEY, record)
              if (previous && previous.absolutePath !== absolutePath) deleteGameFile(previous.absolutePath)
              resolve(record)
            } catch { reject(new Error('无法保存本机游戏索引，请检查手机存储空间')) }
          })
        } catch { reject(new Error('无法导入这个 GBA 文件')) }
      },
      fail(result) {
        clearTimeout(timer)
        if (!waiting) return
        if (('errCode' in result && Number(result.errCode) === 1101001) || /cancel|取消/i.test(result.errMsg)) resolve(null)
        else reject(new Error('无法选择 GBA 文件'))
      },
    })
    // #endif
    // #ifndef APP-ANDROID
    reject(new Error('当前平台不支持本机 GBA 游戏'))
    // #endif
  })
}
