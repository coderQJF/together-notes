package uts.sdk.modules.togetherLocalReminder

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.HashSet
import java.util.concurrent.atomic.AtomicReference

private const val PREFS_NAME = "together_local_reminders"
private const val INDEX_KEY = "scheduled_ids"
private const val RECORD_PREFIX = "reminder:"
private const val CHANNEL_ID = "together_reminders"
private const val CHANNEL_NAME = "小记提醒"
private const val EXTRA_ID = "reminder_id"
private const val EXTRA_ROUTE = "local_reminder_route"
private val pendingRoute = AtomicReference("")
private const val DAY_MS = 24L * 60L * 60L * 1000L
private const val SYNC_INTERVAL_MS = 15L * 60L * 1000L
private const val SYNC_API_KEY = "sync_api_base"
private const val SYNC_TOKEN_KEY = "sync_session_token"
private const val SYNC_ACTION = "together_reminder_sync"

private data class ReminderRecord(
    val id: String,
    val title: String,
    val content: String,
    val triggerAt: Long,
    val repeat: String,
    val route: String,
) {
    fun toJson(): String = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("content", content)
        .put("triggerAt", triggerAt)
        .put("repeat", repeat)
        .put("route", route)
        .toString()

    fun nextAfter(now: Long): ReminderRecord? {
        if (triggerAt > now) return this
        val interval = when (repeat) {
            "daily" -> DAY_MS
            "weekly" -> 7L * DAY_MS
            else -> return null
        }
        var next = triggerAt
        while (next <= now) next += interval
        return copy(triggerAt = next)
    }

    companion object {
        fun fromJson(raw: String?): ReminderRecord? = try {
            if (raw.isNullOrBlank()) null else JSONObject(raw).let { json ->
                ReminderRecord(
                    id = json.optString("id").take(200),
                    title = json.optString("title").take(100),
                    content = json.optString("content").take(500),
                    triggerAt = json.optLong("triggerAt"),
                    repeat = json.optString("repeat", "none"),
                    route = json.optString("route").take(500),
                ).takeIf { it.id.isNotBlank() && it.triggerAt > 0L }
            }
        } catch (_: Exception) {
            null
        }
    }
}

object LocalReminderNative {
    @JvmStatic
    fun configureSync(context: Context, apiBase: String, sessionToken: String): Boolean {
        return try {
            val base = apiBase.trim().trimEnd('/')
            val token = sessionToken.trim()
            if ((!base.startsWith("https://") && !base.startsWith("http://")) || token.isBlank()) false
            else {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val changed = prefs.getString(SYNC_API_KEY, "") != base || prefs.getString(SYNC_TOKEN_KEY, "") != token
                prefs.edit().putString(SYNC_API_KEY, base).putString(SYNC_TOKEN_KEY, token).apply()
                scheduleSync(context, if (changed) 5_000L else SYNC_INTERVAL_MS)
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    @JvmStatic
    fun disableSync(context: Context): Boolean = try {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        manager.cancel(syncPendingIntent(context))
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .remove(SYNC_API_KEY).remove(SYNC_TOKEN_KEY).apply()
        true
    } catch (_: Exception) {
        false
    }

    @JvmStatic
    fun schedule(
        context: Context,
        id: String,
        title: String,
        content: String,
        triggerAt: Number,
        repeat: String,
        route: String,
    ): Boolean {
        return try {
            val safeRepeat = if (repeat == "daily" || repeat == "weekly") repeat else "none"
            val record = ReminderRecord(
                id = id.trim().take(200),
                title = title.trim().take(100),
                content = content.trim().take(500),
                triggerAt = triggerAt.toLong(),
                repeat = safeRepeat,
                route = route.trim().take(500),
            ).nextAfter(System.currentTimeMillis()) ?: return false
            if (record.id.isBlank()) return false
            saveRecord(context, record)
            scheduleRecord(context, record)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JvmStatic
    fun cancel(context: Context, id: String): Boolean = try {
        cancelAlarm(context, id)
        removeRecord(context, id)
        true
    } catch (_: Exception) {
        false
    }

    @JvmStatic
    fun cancelAll(context: Context): Boolean = try {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val ids = HashSet(prefs.getStringSet(INDEX_KEY, emptySet()) ?: emptySet())
        ids.forEach { cancelAlarm(context, it) }
        val editor = prefs.edit().remove(INDEX_KEY)
        ids.forEach { editor.remove(RECORD_PREFIX + it) }
        editor.apply()
        true
    } catch (_: Exception) {
        false
    }

    @JvmStatic
    fun hasNotificationPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    @JvmStatic
    fun requestNotificationPermission(activity: Activity): Boolean {
        if (Build.VERSION.SDK_INT < 33 || hasNotificationPermission(activity)) return true
        if (activity.isFinishing || activity.isDestroyed) return false
        activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 42031)
        return false
    }

    @JvmStatic
    fun canScheduleExact(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        return manager.canScheduleExactAlarms()
    }

    @JvmStatic
    fun openExactAlarmSettings(activity: Activity): Boolean {
        return try {
            if (canScheduleExact(activity)) return true
            if (activity.isFinishing || activity.isDestroyed) return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                activity.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    data = Uri.parse("package:${activity.packageName}")
                })
            }
            false
        } catch (_: Exception) {
            false
        }
    }

    @JvmStatic
    fun takePendingRoute(): String = pendingRoute.getAndSet("")

    @JvmStatic
    fun consumeRoute(activity: Activity): String {
        // Before 1.0 the PendingIntent targeted the launcher directly.
        val route = activity.intent?.getStringExtra(EXTRA_ROUTE).orEmpty().take(500)
        if (route.isNotBlank()) activity.intent?.removeExtra(EXTRA_ROUTE)
        return takePendingRoute().ifBlank { route }
    }

    internal fun rescheduleAll(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val ids = HashSet(prefs.getStringSet(INDEX_KEY, emptySet()) ?: emptySet())
        val now = System.currentTimeMillis()
        ids.forEach { id ->
            val original = ReminderRecord.fromJson(prefs.getString(RECORD_PREFIX + id, null))
            val record = when {
                original == null -> null
                original.triggerAt > now -> original
                original.repeat == "none" && now - original.triggerAt <= DAY_MS -> original.copy(triggerAt = now + 2000L)
                else -> original.nextAfter(now)
            }
            if (record == null) removeRecord(context, id)
            else {
                saveRecord(context, record)
                scheduleRecord(context, record)
            }
        }
        scheduleSync(context, 10_000L)
    }

    internal fun syncFromServer(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val base = prefs.getString(SYNC_API_KEY, "").orEmpty()
        val token = prefs.getString(SYNC_TOKEN_KEY, "").orEmpty()
        if (base.isBlank() || token.isBlank()) return
        fun stillActive() = prefs.getString(SYNC_API_KEY, "") == base && prefs.getString(SYNC_TOKEN_KEY, "") == token
        var connection: HttpURLConnection? = null
        try {
            connection = URL("$base/reminders/sync").openConnection() as HttpURLConnection
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 10_000
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Accept", "application/json")
            val status = connection.responseCode
            if (status == 401) {
                if (stillActive()) disableSync(context)
                return
            }
            if (status !in 200..299) return
            val payload = connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val reminders = JSONObject(payload).optJSONArray("reminders") ?: return
            // A background request from the previous account can finish after
            // a logout or after offline edits have suspended server sync.
            if (!stillActive()) return
            val existingIds = HashSet(prefs.getStringSet(INDEX_KEY, emptySet()) ?: emptySet())
            existingIds.filterNot { it.startsWith("stock-message:") }.forEach { id ->
                cancelAlarm(context, id)
                removeRecord(context, id)
            }
            for (index in 0 until reminders.length()) {
                val record = ReminderRecord.fromJson(reminders.optJSONObject(index)?.toString())?.nextAfter(System.currentTimeMillis()) ?: continue
                saveRecord(context, record)
                scheduleRecord(context, record)
            }
        } catch (_: Exception) {
            // Keep the last successfully synced alarms when the device is offline.
        } finally {
            connection?.disconnect()
        }
    }

    internal fun scheduleNextSync(context: Context) {
        scheduleSync(context, SYNC_INTERVAL_MS)
    }

    internal fun handleAlarm(context: Context, id: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val record = ReminderRecord.fromJson(prefs.getString(RECORD_PREFIX + id, null)) ?: return
        postNotification(context, record)
        val next = when (record.repeat) {
            "daily" -> record.copy(triggerAt = record.triggerAt + DAY_MS).nextAfter(System.currentTimeMillis())
            "weekly" -> record.copy(triggerAt = record.triggerAt + 7L * DAY_MS).nextAfter(System.currentTimeMillis())
            else -> null
        }
        if (next == null) removeRecord(context, id)
        else {
            saveRecord(context, next)
            scheduleRecord(context, next)
        }
    }

    private fun scheduleRecord(context: Context, record: ReminderRecord) {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val operation = alarmPendingIntent(context, record.id)
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms() ->
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, record.triggerAt, operation)
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ->
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, record.triggerAt, operation)
            else -> manager.setExact(AlarmManager.RTC_WAKEUP, record.triggerAt, operation)
        }
    }

    private fun cancelAlarm(context: Context, id: String) {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        manager.cancel(alarmPendingIntent(context, id))
    }

    private fun alarmPendingIntent(context: Context, id: String): PendingIntent {
        val intent = Intent(context, ReminderAlarmReceiver::class.java)
            .setAction("${context.packageName}.LOCAL_REMINDER.${id.hashCode()}")
            .putExtra(EXTRA_ID, id)
        return PendingIntent.getBroadcast(
            context,
            id.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun scheduleSync(context: Context, delay: Long) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (prefs.getString(SYNC_API_KEY, "").isNullOrBlank() || prefs.getString(SYNC_TOKEN_KEY, "").isNullOrBlank()) return
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val at = System.currentTimeMillis() + delay.coerceAtLeast(2_000L)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, syncPendingIntent(context))
        else manager.set(AlarmManager.RTC_WAKEUP, at, syncPendingIntent(context))
    }

    private fun syncPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, ReminderSyncReceiver::class.java).setAction("${context.packageName}.$SYNC_ACTION")
        return PendingIntent.getBroadcast(context, 42032, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun saveRecord(context: Context, record: ReminderRecord) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val ids = HashSet(prefs.getStringSet(INDEX_KEY, emptySet()) ?: emptySet())
        ids.add(record.id)
        prefs.edit()
            .putStringSet(INDEX_KEY, ids)
            .putString(RECORD_PREFIX + record.id, record.toJson())
            .apply()
    }

    private fun removeRecord(context: Context, id: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val ids = HashSet(prefs.getStringSet(INDEX_KEY, emptySet()) ?: emptySet())
        ids.remove(id)
        prefs.edit().putStringSet(INDEX_KEY, ids).remove(RECORD_PREFIX + id).apply()
    }

    private fun postNotification(context: Context, record: ReminderRecord) {
        if (!hasNotificationPermission(context)) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                description = "你在小记中设置的本地提醒"
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            })
        }
        val contentIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launcher ->
            // Keep the existing Vapor page stack. The final intent receives
            // the route even when the launcher is already running.
            val detail = Intent(context, ReminderRouteActivity::class.java).apply {
                data = Uri.parse("together-notes://reminder/${Uri.encode(record.id)}")
                putExtra(EXTRA_ROUTE, record.route)
            }
            PendingIntent.getActivities(
                context,
                record.id.hashCode(),
                arrayOf(launcher, detail),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val body = record.content.ifBlank { "这是你设置的提醒" }
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            Notification.Builder(context).setDefaults(Notification.DEFAULT_ALL)
        }
        builder
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle(record.title.ifBlank { "小记提醒" })
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
        if (contentIntent != null) builder.setContentIntent(contentIntent)
        manager.notify(record.id.hashCode() and Int.MAX_VALUE, builder.build())
    }
}

class ReminderRouteActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        pendingRoute.set(intent.getStringExtra(EXTRA_ROUTE).orEmpty().take(500))
        finish()
    }
}

class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(EXTRA_ID)?.trim().orEmpty()
        if (id.isNotBlank()) LocalReminderNative.handleAlarm(context.applicationContext, id)
    }
}

class ReminderSyncReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        Thread {
            try {
                LocalReminderNative.syncFromServer(context.applicationContext)
            } finally {
                LocalReminderNative.scheduleNextSync(context.applicationContext)
                pending.finish()
            }
        }.start()
    }
}

class ReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            LocalReminderNative.rescheduleAll(context.applicationContext)
        }
    }
}
