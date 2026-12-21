// #ifdef APP-ANDROID
import { gameFileMatches, deleteGameFile, saveGameFile } from '@/uni_modules/together-media-files'
// #endif
import { cloudGameDownloadUrl } from '../../services/api'

export interface StoredCloudGbaRom {
  gameId: string
  name: string
  size: number
  sha256: string
  absolutePath: string
  localUrl: string
  savedFilePath: string
  downloadedAt: string
}

type DownloadProgress = (percent: number) => void
const STORAGE_KEY = 'together-notes.cloud-gba.v1'

function records(): Record<string, StoredCloudGbaRom> {
  try {
    const value = uni.getStorageSync(STORAGE_KEY)
    return value && typeof value === 'object' ? value as Record<string, StoredCloudGbaRom> : {}
  } catch { return {} }
}

export function getStoredCloudGbaRom(gameId: string, sha256 = ''): StoredCloudGbaRom | null {
  // #ifdef APP-ANDROID
  const record = records()[gameId]
  if (record?.absolutePath && (!sha256 || record.sha256.toLowerCase() === sha256.toLowerCase())
    && gameFileMatches(record.absolutePath, record.size)) return record
  // #endif
  // Preserve old metadata if a platform, temporary storage failure or catalog change makes a file unavailable.
  return null
}

export function downloadAndStoreCloudGba(
  game: { id: string; romFilename?: string; romBytes?: number; romSha256?: string },
  onProgress?: DownloadProgress,
): Promise<StoredCloudGbaRom> {
  return new Promise((resolve, reject) => {
    // #ifdef APP-ANDROID
    const task = uni.downloadFile({
      url: cloudGameDownloadUrl(game.id),
      header: { Authorization: 'Bearer ' + (uni.getStorageSync('session') || '') },
      success(download) {
        if (download.statusCode !== 200) {
          reject(new Error(download.statusCode === 401 ? '登录已失效，请重新登录' : '游戏下载失败'))
          return
        }
        try {
          const file = uni.convert2AbsFullPath(download.tempFilePath)
          const expectedSize = Math.max(0, Number(game.romBytes) || 0)
          saveGameFile(file, expectedSize, game.romSha256 || '', true, () => {},
            (error, absolutePath, size, sha256) => {
              if (error) { reject(new Error(error)); return }
              try {
                const all = records()
                const previous = all[game.id]
                const record: StoredCloudGbaRom = {
                  gameId: game.id,
                  name: game.romFilename || game.id + '.gba',
                  size, sha256, absolutePath,
                  localUrl: 'file://' + absolutePath,
                  savedFilePath: absolutePath,
                  downloadedAt: new Date().toISOString(),
                }
                all[game.id] = record
                uni.setStorageSync(STORAGE_KEY, all)
                if (previous?.absolutePath && !Object.values(all).some(item => item.absolutePath === previous.absolutePath)) {
                  deleteGameFile(previous.absolutePath)
                }
                resolve(record)
              } catch { reject(new Error('无法保存游戏索引，请检查手机存储空间')) }
            })
        } catch { reject(new Error('无法读取下载的游戏文件')) }
      },
      fail: () => reject(new Error('游戏下载失败，请检查网络后重试')),
    })
    task.onProgressUpdate(progress => onProgress?.(Math.max(0, Math.min(100, progress.progress))))
    // #endif
    // #ifndef APP-ANDROID
    reject(new Error('当前平台不支持 GBA 游戏'))
    // #endif
  })
}
