import { hasPendingOfflineItems, reminderSyncApiBase, type Item, type Message, type User } from './api'
import { localReminderPlan, stockSystemNotificationPlans } from './local-reminder-rules'

const STOCK_SYSTEM_NOTIFICATION_IDS_KEY = 'stock-system-notification-ids'

// #ifdef APP-ANDROID
import {
  cancelAllLocalReminders as nativeCancelAll,
  cancelLocalReminder as nativeCancel,
  canScheduleExactLocalReminders,
  configureReminderSync as nativeConfigureSync,
  consumeLocalReminderRoute as nativeConsumeLocalReminderRoute,
  disableReminderSync as nativeDisableSync,
  hasLocalNotificationPermission,
  onNativeRouteResume as nativeOnRouteResume,
  openExactLocalReminderSettings,
  requestLocalNotificationPermission,
  scheduleLocalReminder as nativeSchedule,
} from '@/uni_modules/together-local-reminder'
// #endif

function runNativeSafely<T>(fallback: T, action: () => T) {
  try { return action() }
  catch { return fallback }
}

export function scheduleLocalReminderForUser(item: Item, user: User) {
  // #ifdef APP-ANDROID
  if (!item.id) return false
  const plan = localReminderPlan(item, user)
  if (!plan) return runNativeSafely(false, () => nativeCancel(item.id!))
  return runNativeSafely(false, () => nativeSchedule(plan.id, plan.title, plan.content, plan.triggerAt, plan.repeat, plan.route))
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function syncLocalReminders(items: Item[], user: User) {
  // #ifdef APP-ANDROID
  return runNativeSafely(0, () => {
    nativeCancelAll()
    let scheduled = 0
    for (const item of items) {
      const plan = localReminderPlan(item, user)
      if (plan && nativeSchedule(plan.id, plan.title, plan.content, plan.triggerAt, plan.repeat, plan.route)) scheduled += 1
    }
    return scheduled
  })
  // #endif
  // #ifndef APP-ANDROID
  return 0
  // #endif
}

export function configureBackgroundReminderSync() {
  // #ifdef APP-ANDROID
  const session = String(uni.getStorageSync('session') || '')
  if (!session || hasPendingOfflineItems()) return runNativeSafely(false, nativeDisableSync)
  return runNativeSafely(false, () => nativeConfigureSync(reminderSyncApiBase(), session))
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function syncStockSystemNotifications(items: Item[], messages: Message[]) {
  // #ifdef APP-ANDROID
  return runNativeSafely(0, () => {
    if (!hasLocalNotificationPermission()) {
      requestLocalNotificationPermission()
      return 0
    }
    const stored = uni.getStorageSync(STOCK_SYSTEM_NOTIFICATION_IDS_KEY)
    const deliveredIds = Array.isArray(stored) ? stored.map(value => String(value)) : []
    const plans = stockSystemNotificationPlans(items, messages, deliveredIds)
    const delivered = new Set(deliveredIds)
    let scheduled = 0
    for (const plan of plans) {
      if (!nativeSchedule(plan.id, plan.title, plan.content, plan.triggerAt, plan.repeat, plan.route)) continue
      delivered.add(plan.messageId)
      scheduled += 1
    }
    if (scheduled) uni.setStorageSync(STOCK_SYSTEM_NOTIFICATION_IDS_KEY, [...delivered].slice(-200))
    return scheduled
  })
  // #endif
  // #ifndef APP-ANDROID
  return 0
  // #endif
}

export function cancelLocalReminder(id?: string) {
  // #ifdef APP-ANDROID
  return id ? runNativeSafely(false, () => nativeCancel(id)) : false
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function clearLocalReminders() {
  // #ifdef APP-ANDROID
  return runNativeSafely(false, () => {
    const cancelled = nativeCancelAll()
    nativeDisableSync()
    return cancelled
  })
  // #endif
  // #ifndef APP-ANDROID
  return false
  // #endif
}

export function requestLocalReminderPermissions() {
  // #ifdef APP-ANDROID
  return runNativeSafely({ notification: false, exact: false }, () => {
    const notification = hasLocalNotificationPermission() || requestLocalNotificationPermission()
    const exact = canScheduleExactLocalReminders() || openExactLocalReminderSettings()
    return { notification, exact }
  })
  // #endif
  // #ifndef APP-ANDROID
  return { notification: false, exact: false }
  // #endif
}

export function consumeLocalReminderRoute() {
  // #ifdef APP-ANDROID
  return runNativeSafely('', nativeConsumeLocalReminderRoute)
  // #endif
  // #ifndef APP-ANDROID
  return ''
  // #endif
}

// Register once at launch. A notification tapped over an already visible
// activity can resume a page without another application-level onShow.
export function onNativeRouteResume(callback: () => void) {
  // #ifdef APP-ANDROID
  runNativeSafely(undefined, () => nativeOnRouteResume(callback))
  // #endif
}
