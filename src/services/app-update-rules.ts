export const VAPOR_UPDATE_PATH = '/app-updates/vapor/android'

export interface AppUpdateMetadata {
  appId: string
  resourceVersion: string
  nativeMinVersion: string
  compilerRuleVersion: number
  wgtUrl: string
  sha256: string
  size: number
  releaseNotes?: string
  mandatory?: boolean
}

interface AppBase {
  appId: string
  nativeVersion: string
  resourceVersion: string
  compilerRuleVersion: number
}

export function compareVersions(left: string, right: string) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0)
    if (difference) return difference
  }
  return 0
}

function isVersion(value: string) {
  return typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value)
}

export function canInstallResourceUpdate(metadata: AppUpdateMetadata, current: AppBase) {
  if (!metadata || typeof metadata !== 'object') return false
  return /^__UNI__[A-Z0-9]{6,32}$/i.test(current.appId)
    && metadata.appId === current.appId
    && Number.isSafeInteger(metadata.compilerRuleVersion)
    && metadata.compilerRuleVersion > 0
    && metadata.compilerRuleVersion === current.compilerRuleVersion
    && isVersion(metadata.nativeMinVersion) && isVersion(current.nativeVersion)
    && isVersion(metadata.resourceVersion) && isVersion(current.resourceVersion)
    && compareVersions(metadata.nativeMinVersion, '1.0.0') >= 0
    && compareVersions(metadata.nativeMinVersion, current.nativeVersion) <= 0
    && compareVersions(metadata.resourceVersion, current.nativeVersion) > 0
    && compareVersions(metadata.resourceVersion, current.resourceVersion) > 0
    && Number.isSafeInteger(metadata.size) && metadata.size > 0
    && typeof metadata.sha256 === 'string' && /^[a-f0-9]{64}$/.test(metadata.sha256)
    && metadata.wgtUrl === `${VAPOR_UPDATE_PATH}/${metadata.appId}-${metadata.resourceVersion}-${metadata.sha256.slice(0, 12)}.wgt`
}
