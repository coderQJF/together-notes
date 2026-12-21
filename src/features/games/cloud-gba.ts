// #ifdef APP-ANDROID
import { gameFileMatches, deleteGameFile, downloadGameFile, onGameFileProgress } from '@/uni_modules/together-media-files'
// #endif
import { ref } from 'vue'
import { cloudGameDownloadUrl, readStoredObject } from '../../services/api'
import type { GameDefinition } from './game-catalog'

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

const STORAGE_KEY = 'together-notes.cloud-gba.v1'
type Records = Record<string, StoredCloudGbaRom>

// Owned by the application, not a page. Leaving the hub only detaches its view.
export const downloadProgress = ref<Record<string, number>>({})
export const downloadErrors = ref<Record<string, string>>({})
export const downloadedGames = ref<Record<string, string>>({})

// #ifdef APP-ANDROID
let listening = false
function observeProgress() {
  if (listening) return
  onGameFileProgress((id, percent) => {
    if (downloadProgress.value[id] === undefined) return
    const value = Math.max(0, Math.min(100, Math.floor(Number(percent) || 0)))
    if (downloadProgress.value[id] !== value) downloadProgress.value = { ...downloadProgress.value, [id]: value }
  })
  listening = true
}
// #endif

function records(): Records {
  const value = readStoredObject(STORAGE_KEY)
  if (value == null || value === '') return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无法读取本机游戏索引')
  return value as Records
}

function verifiedRecord(record: StoredCloudGbaRom | undefined, sha256: string) {
  // #ifdef APP-ANDROID
  if (!record?.absolutePath || !record.sha256 || !record.size) return null
  if (sha256 && record.sha256.toLowerCase() !== sha256.toLowerCase()) return null
  if (gameFileMatches(record.absolutePath, record.size)) return record
  // #endif
  return null
}

export function getStoredCloudGbaRom(gameId: string, sha256 = ''): StoredCloudGbaRom | null {
  try { return verifiedRecord(records()[gameId], sha256) } catch { return null }
}

export function refreshDownloadedGames(games: GameDefinition[]) {
  const ready: Record<string, string> = {}
  try {
    const all = records()
    for (const game of games) {
      if (game.runtime !== 'local-gba') continue
      const record = verifiedRecord(all[game.id], game.romSha256 || '')
      if (record) ready[game.id] = record.sha256
    }
    downloadedGames.value = ready
  } catch { /* Keep the last known state on a temporary storage failure. */ }
}

function indexGame(game: GameDefinition, absolutePath: string, size: number, sha256: string) {
  // #ifdef APP-ANDROID
  const all = records()
  const previous = all[game.id]
  const record: StoredCloudGbaRom = {
    gameId: game.id, name: game.romFilename || game.id + '.gba', size, sha256, absolutePath,
    localUrl: 'file://' + absolutePath, savedFilePath: absolutePath,
    downloadedAt: new Date().toISOString(),
  }
  uni.setStorageSync(STORAGE_KEY, { ...all, [game.id]: record })
  // A silent storage failure must not discard the previous version.
  const saved = records()
  if (verifiedRecord(saved[game.id], sha256)?.absolutePath !== absolutePath) throw new Error('游戏索引写入失败')
  downloadedGames.value = { ...downloadedGames.value, [game.id]: sha256 }
  if (previous?.absolutePath && !Object.values(saved).some(item => item?.absolutePath === previous.absolutePath)) {
    deleteGameFile(previous.absolutePath)
  }
  // #endif
}

export function downloadAndStoreCloudGba(game: GameDefinition) {
  // #ifdef APP-ANDROID
  const id = game.id
  if (downloadProgress.value[id] !== undefined) return
  downloadedGames.value = { ...downloadedGames.value, [id]: '' }
  downloadErrors.value = { ...downloadErrors.value, [id]: '' }
  downloadProgress.value = { ...downloadProgress.value, [id]: 0 }
  function finish(error = '') {
    if (error) downloadErrors.value = { ...downloadErrors.value, [id]: error }
    const { [id]: _done, ...remaining } = downloadProgress.value
    downloadProgress.value = remaining
  }
  try {
    const session = String(uni.getStorageSync('session') || '')
    if (!session) return finish('请登录后下载')
    observeProgress()
    downloadGameFile(id, cloudGameDownloadUrl(id), session, Number(game.romBytes) || 0, game.romSha256 || '',
      (error, path, size, sha256) => {
        if (error) return finish(error)
        try {
          if (uni.getStorageSync('session') !== session) return finish('账号已切换，请重试')
          indexGame(game, path, size, sha256)
          finish()
        } catch { finish('无法保存游戏索引，请检查手机存储空间') }
      })
  } catch { finish('无法启动下载，请重试') }
  // #endif
}
