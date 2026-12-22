package expo.modules.vaultautofill

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** Which of the given times to set alarms for, and whether one was missed. Pure. */
internal object ReminderTimes {
  const val MAX = 20

  fun upcoming(times: Collection<Long>, now: Long): List<Long> =
    times.filter { it > now }.distinct().sorted().take(MAX)

  fun missed(times: Collection<Long>, now: Long): Boolean = times.any { it <= now }

  fun encode(times: List<Long>): String = times.joinToString(",")

  fun decode(raw: String?): List<Long> = raw?.split(',')?.mapNotNull { it.toLongOrNull() } ?: emptyList()
}

/**
 * Expiry reminders: inexact alarms (no exact-alarm permission) that post one fixed, value-free
 * notification. Only the times are stored, so alarms survive a reboot or an app update; nothing
 * here knows what they are for.
 */
internal object Reminders {
  private const val PREFS = "secret_vault_reminders"
  private const val KEY_TIMES = "times"
  private const val CHANNEL = "secret_vault_reminders"
  private const val NOTIFICATION_ID = 7_100
  private const val REQUEST_BASE = 7_200
  /** Without a window, Android may put off an alarm set months ahead for days. */
  private const val WINDOW_MS = 60 * 60_000L
  private const val TEXT = "Something in your vault expires soon. Open Secret Vault to see what."

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun alarm(context: Context, slot: Int): PendingIntent = PendingIntent.getBroadcast(
    context,
    REQUEST_BASE + slot,
    Intent(context, ReminderReceiver::class.java),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  @Synchronized
  fun schedule(context: Context, times: List<Long>) {
    val upcoming = ReminderTimes.upcoming(times, System.currentTimeMillis())
    check(prefs(context).edit().putString(KEY_TIMES, ReminderTimes.encode(upcoming)).commit()) {
      "Could not save reminders"
    }
    setAlarms(context, upcoming)
    if (upcoming.isNotEmpty()) ensureChannel(context)
  }

  private fun setAlarms(context: Context, times: List<Long>) {
    val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    for (slot in 0 until ReminderTimes.MAX) manager.cancel(alarm(context, slot))
    // Non-waking and inexact: a day-level reminder can wait until the phone is next awake.
    times.forEachIndexed { slot, time -> manager.setWindow(AlarmManager.RTC, time, WINDOW_MS, alarm(context, slot)) }
  }

  @Synchronized
  fun cancel(context: Context) {
    setAlarms(context, emptyList())
    prefs(context).edit().clear().commit()
    NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
  }

  /** An alarm fired. */
  @Synchronized
  fun onDue(context: Context) {
    val stored = ReminderTimes.decode(prefs(context).getString(KEY_TIMES, null))
    // Cancelled while the alarm was on its way.
    if (stored.isEmpty()) return
    // Inexact alarms can fire a little early or late: the one that is due is spent either way.
    val rest = ReminderTimes.upcoming(stored, System.currentTimeMillis() + 60_000)
    prefs(context).edit().putString(KEY_TIMES, ReminderTimes.encode(rest)).commit()
    notify(context)
  }

  /** After a reboot or an update, which drop every alarm. */
  @Synchronized
  fun restore(context: Context) {
    val stored = ReminderTimes.decode(prefs(context).getString(KEY_TIMES, null))
    if (stored.isEmpty()) return
    val now = System.currentTimeMillis()
    val upcoming = ReminderTimes.upcoming(stored, now)
    prefs(context).edit().putString(KEY_TIMES, ReminderTimes.encode(upcoming)).commit()
    setAlarms(context, upcoming)
    if (ReminderTimes.missed(stored, now)) notify(context)
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val channel = NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_LOW)
    context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
  }

  /** "granted" only when a reminder would actually show. */
  fun permission(context: Context): String {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return "denied"
    if (Build.VERSION.SDK_INT >= 26) {
      val channel = context.getSystemService(NotificationManager::class.java)?.getNotificationChannel(CHANNEL)
      if (channel?.importance == NotificationManager.IMPORTANCE_NONE) return "denied"
    }
    return "granted"
  }

  /** Just opens the app: once unlocked, a banner on the vault list says what is due. */
  private fun openApp(context: Context): PendingIntent? {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    return PendingIntent.getActivity(
      context, REQUEST_BASE, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  @SuppressLint("MissingPermission")
  private fun notify(context: Context) {
    ensureChannel(context)
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.vault_ic_tile_lock)
      .setContentTitle("Secret Vault")
      .setContentText(TEXT)
      .setStyle(NotificationCompat.BigTextStyle().bigText(TEXT))
      .setContentIntent(openApp(context))
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setAutoCancel(true)
      .build()
    try {
      NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
    } catch (_: SecurityException) {
      // The permission was taken away.
    }
  }
}

/** A reminder alarm. Not exported: only our own PendingIntent reaches it. */
class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    Reminders.onDue(context.applicationContext)
  }
}

/** Sets the alarms again after a reboot or an app update. */
class ReminderBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      Reminders.restore(context.applicationContext)
    }
  }
}
