// #ifdef APP-ANDROID && VUE3-VAPOR
import { apiAssetUrl } from './api'
import { VAPOR_UPDATE_PATH, canInstallResourceUpdate, type AppUpdateMetadata } from './app-update-rules'

// @dcloudio/types also serves Web and mini programs and lacks the Vapor-only APIs.
declare global {
  namespace UniNamespace {
    interface GetAppBaseInfoResult {
      uniCompilerRuleVersion?: number
      isUniAppX?: boolean
    }
  }
  interface Uni {
    installWgt(options: { filePath: string; success: () => void; fail: (error: unknown) => void }): void
  }
}

const LAST_CHECK_KEY = 'vapor-android-resource-update-last-check'
const CHECK_INTERVAL = 15 * 60 * 1000
let checking = false
let restartPending = false

function metadata(): Promise<AppUpdateMetadata> {
  return new Promise((resolve, reject) => uni.request({
    url: apiAssetUrl(`${VAPOR_UPDATE_PATH}/latest.json`),
    timeout: 10000,
    success: response => response.statusCode === 200 ? resolve(response.data as AppUpdateMetadata) : reject(new Error('UPDATE_METADATA_UNAVAILABLE')),
    fail: () => reject(new Error('UPDATE_METADATA_UNAVAILABLE')),
  }))
}

function download(url: string): Promise<string> {
  return new Promise((resolve, reject) => uni.downloadFile({
    url: apiAssetUrl(url),
    timeout: 60000,
    success: result => result.statusCode === 200 ? resolve(result.tempFilePath) : reject(new Error('UPDATE_DOWNLOAD_FAILED')),
    fail: () => reject(new Error('UPDATE_DOWNLOAD_FAILED')),
  }))
}

function verifyDownload(filePath: string, update: AppUpdateMetadata): Promise<void> {
  return new Promise((resolve, reject) => uni.getFileSystemManager().getFileInfo({
    filePath,
    digestAlgorithm: 'sha256',
    success: info => {
      if (info.size === update.size && info.digest.toLowerCase() === update.sha256) resolve()
      else reject(new Error('UPDATE_CHECKSUM_MISMATCH'))
    },
    fail: reject,
  }))
}

function install(filePath: string): Promise<void> {
  // Leave native appId, minRuntimeVersion, compiler rule and upgrade-only checks enabled.
  return new Promise((resolve, reject) => uni.installWgt({ filePath, success: () => resolve(), fail: reject }))
}
// #endif

export async function checkForAppResourceUpdate(force = false) {
  // #ifdef APP-ANDROID && VUE3-VAPOR
  if (checking || restartPending) return false
  checking = true
  try {
    const info = uni.getAppBaseInfo()
    if (!info.isUniAppX || !info.uniCompilerRuleVersion) return false
    const lastCheck = Number(uni.getStorageSync(LAST_CHECK_KEY) || 0)
    const now = Date.now()
    if (!force && now >= lastCheck && now - lastCheck < CHECK_INTERVAL) return false
    uni.setStorageSync(LAST_CHECK_KEY, now)
    const update = await metadata()
    const current = {
      appId: info.appId || '',
      nativeVersion: info.appVersion || '',
      resourceVersion: info.appWgtVersion || '',
      compilerRuleVersion: info.uniCompilerRuleVersion,
    }
    if (!canInstallResourceUpdate(update, current)) return false
    const path = await download(update.wgtUrl)
    await verifyDownload(path, update)
    await install(path)
    restartPending = true
    uni.showModal({
      title: '更新已完成',
      content: update.releaseNotes || '已下载并安装最新资源，重新打开后生效。',
      showCancel: !update.mandatory,
      cancelText: '稍后',
      confirmText: '立即重启',
      success: result => { if (result.confirm) (getApp() as { restart(): void }).restart() },
    })
    return true
  } catch {
    return false
  } finally {
    checking = false
  }
  // #endif
  return false
}
