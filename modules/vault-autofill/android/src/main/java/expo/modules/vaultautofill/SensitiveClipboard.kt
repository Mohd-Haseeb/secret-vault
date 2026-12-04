package expo.modules.vaultautofill

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock
import java.security.MessageDigest

/**
 * Copies text marked sensitive and clears it after a delay.
 *
 * Two timers: an in-process [Handler] that fires on time while the process lives, and an
 * inexact [AlarmManager] backstop (no permission needed) that survives process death. Only the
 * deadline is persisted, never the text or a hash of it (a stored hash of a short password could
 * be guessed offline).
 *
 * "Only clear if it's still ours": while the process holds the copied text's hash and Android
 * lets us read the clipboard, a clip that changed is left alone. Android 10+ hides the clipboard
 * (content and description) from background apps, so a clear that runs in the background, or
 * after process death, can't check and clears blind, as the JS fallback always did.
 */
object SensitiveClipboard {
  private const val PREFS = "secret_vault_clipboard"
  private const val KEY_DEADLINE = "clear_at_elapsed"
  private const val REQUEST_CODE = 0x5ec1

  private val main = Handler(Looper.getMainLooper())
  private var pendingClear: Runnable? = null
  private var copiedHash: ByteArray? = null

  private fun sha(text: CharSequence): ByteArray =
    MessageDigest.getInstance("SHA-256").digest(text.toString().toByteArray(Charsets.UTF_8))

  /** Must be called on the main thread. */
  fun copy(context: Context, text: String, clearAfterMs: Long) {
    val app = context.applicationContext
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val clip = ClipData.newPlainText("Secret Vault", text)
    val extras = PersistableBundle()
    val key = if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE
    else "android.content.extra.IS_SENSITIVE"
    extras.putBoolean(key, true)
    clip.description.extras = extras
    cm.setPrimaryClip(clip)

    pendingClear?.let { main.removeCallbacks(it) }
    pendingClear = null
    copiedHash = sha(text)
    cancelAlarm(app)

    if (clearAfterMs > 0) {
      val r = Runnable { clearIfOurs(app) }
      pendingClear = r
      main.postDelayed(r, clearAfterMs)
      scheduleAlarm(app, clearAfterMs)
    }
  }

  /** True when the clipboard currently holds [text]. Only works while the app has focus. */
  fun holds(context: Context, text: String): Boolean = try {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val current = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text
    current != null && MessageDigest.isEqual(sha(current), sha(text))
  } catch (_: Exception) {
    false
  }

  /** The alarm backstop fired (possibly in a fresh process). */
  internal fun onAlarm(context: Context) {
    val app = context.applicationContext
    val deadline = prefs(app).getLong(KEY_DEADLINE, -1L)
    // Superseded or already cleared in-process.
    if (deadline < 0) return
    // onReceive runs on the main thread; clear now, before the process may be reclaimed.
    clearIfOurs(app)
  }

  /**
   * Immediately cancels any scheduled clear and wipes the clipboard if our deadline was active
   * or we hold a copy hash. Never clobbers unrelated user text when our in-memory hash proves
   * the clipboard changed since our copy. Must be called on the main thread.
   */
  fun clearNow(context: Context): Boolean {
    val app = context.applicationContext
    val hadActive =
      pendingClear != null || copiedHash != null || prefs(app).getLong(KEY_DEADLINE, -1L) >= 0L
    pendingClear?.let { main.removeCallbacks(it) }
    pendingClear = null
    cancelAlarm(app)
    val expected = copiedHash
    copiedHash = null
    if (!hadActive) return true
    return clearPrimaryClipIfOurs(app, expected)
  }

  private fun clearIfOurs(context: Context) {
    pendingClear?.let { main.removeCallbacks(it) }
    pendingClear = null
    cancelAlarm(context)
    val expected = copiedHash
    copiedHash = null
    clearPrimaryClipIfOurs(context, expected)
  }

  private fun clearPrimaryClipIfOurs(context: Context, expected: ByteArray?): Boolean {
    return try {
      val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
      if (expected != null) {
        val current = try {
          cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text
        } catch (_: Exception) {
          null
        }
        // Readable and changed since our copy: the user copied something else, keep it.
        if (current != null && !MessageDigest.isEqual(sha(current), expected)) return true
      }
      if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip()
      else cm.setPrimaryClip(ClipData.newPlainText("", ""))
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun alarmIntent(context: Context, create: Boolean): PendingIntent? {
    val intent = Intent(context, ClipboardClearReceiver::class.java)
    val flags = PendingIntent.FLAG_IMMUTABLE or
      (if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE)
    return PendingIntent.getBroadcast(context, REQUEST_CODE, intent, flags)
  }

  private fun scheduleAlarm(context: Context, delayMs: Long) {
    val at = SystemClock.elapsedRealtime() + delayMs
    prefs(context).edit().putLong(KEY_DEADLINE, at).apply()
    try {
      val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val pi = alarmIntent(context, true) ?: return
      // Inexact and allowed in Doze; no SCHEDULE_EXACT_ALARM permission needed. The in-process
      // Handler covers the on-time case.
      am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
    } catch (_: Exception) {
    }
  }

  private fun cancelAlarm(context: Context) {
    prefs(context).edit().remove(KEY_DEADLINE).apply()
    try {
      val pi = alarmIntent(context, false) ?: return
      (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pi)
      pi.cancel()
    } catch (_: Exception) {
    }
  }
}

/** Not exported: only our own PendingIntent can trigger it. */
class ClipboardClearReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    SensitiveClipboard.onAlarm(context)
  }
}
