import { attachmentBase64, type Item } from './api'
import { buildHomeWidgetNotes } from './home-widget-rules'

// #ifdef APP-ANDROID
import {
  clearHomeWidgetNotes as nativeClearHomeWidgetNotes,
  cachedHomeWidgetImage as nativeCachedHomeWidgetImage,
  cacheHomeWidgetImage as nativeCacheHomeWidgetImage,
  consumeHomeWidgetRoute as nativeConsumeHomeWidgetRoute,
  isHomeWidgetPinSupported as nativeIsHomeWidgetPinSupported,
  requestHomeWidgetPin as nativeRequestHomeWidgetPin,
  selectHomeWidgetNote as nativeSelectHomeWidgetNote,
  syncHomeWidgetNotes as nativeSyncHomeWidgetNotes,
} from '@/uni_modules/together-home-widget'
// #endif

function runNativeSafely<T>(fallback: T, action: () => T) {
  try { return action() }
  catch { return fallback }
}

let widgetSyncQueue = Promise.resolve(false)
let widgetGeneration = 0

async function performHomeWidgetSync(items: Item[], generation: number) {
  // #ifdef APP-ANDROID
  if (generation !== widgetGeneration) return false
  try {
    const notes = buildHomeWidgetNotes(items)
    const nativeNotes: Array<Record<string, unknown>> = []
    for (const note of notes) {
      const images: string[] = []
      for (const image of note.images) {
        let key = runNativeSafely('', () => nativeCachedHomeWidgetImage(note.id, image.id))
        if (!key) {
          try {
            const file = items.flatMap(item => item.attachments || []).find(file => file.id === image.id)
            const base64 = await attachmentBase64(file || { id: image.id, name: image.name, size: 0 })
            if (generation !== widgetGeneration) return false
            key = runNativeSafely('', () => nativeCacheHomeWidgetImage(note.id, image.id, base64))
          } catch {
            if (generation !== widgetGeneration) return false
            key = ''
          }
        }
        if (key) images.push(key)
      }
      nativeNotes.push({ ...note, images })
    }
    return runNativeSafely(false, () => nativeSyncHomeWidgetNotes(JSON.stringify(nativeNotes)))
  } catch {
    return false
  }
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function syncHomeWidgetNotes(items: Item[]) {
  // Native image caching and SharedPreferences replacement must stay ordered.
  // A save immediately followed by an index refresh used to let the older list
  // overwrite the newer one while its images were still downloading.
  const generation = widgetGeneration
  const sync = () => performHomeWidgetSync(items, generation)
  widgetSyncQueue = widgetSyncQueue.then(sync, sync)
  return widgetSyncQueue
}

export function clearHomeWidgetNotes() {
  // #ifdef APP-ANDROID
  // Invalidate old account downloads, including work queued before the switch.
  widgetGeneration += 1
  widgetSyncQueue = Promise.resolve(false)
  return runNativeSafely(false, nativeClearHomeWidgetNotes)
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function requestHomeWidgetPin() {
  // #ifdef APP-ANDROID
  return runNativeSafely(false, nativeRequestHomeWidgetPin)
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function isHomeWidgetPinSupported() {
  // #ifdef APP-ANDROID
  return runNativeSafely(false, nativeIsHomeWidgetPinSupported)
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function selectHomeWidgetNote(noteId: string) {
  // #ifdef APP-ANDROID
  return runNativeSafely(false, () => nativeSelectHomeWidgetNote(noteId))
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function consumeHomeWidgetRoute() {
  // #ifdef APP-ANDROID
  return runNativeSafely('', nativeConsumeHomeWidgetRoute)
  // #endif
  // #ifndef APP-ANDROID
  return ''
  // #endif
}
