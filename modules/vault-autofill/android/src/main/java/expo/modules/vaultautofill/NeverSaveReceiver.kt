package expo.modules.vaultautofill

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Target of the save prompt's "Never" button. Not exported: only the PendingIntent built in
 * [VaultAutofillService] reaches it. The extra is a site or package, never a credential.
 */
class NeverSaveReceiver : BroadcastReceiver() {
  companion object {
    const val EXTRA_VALUE = "vault_never_value"
  }

  override fun onReceive(context: Context, intent: Intent) {
    val value = intent.getStringExtra(EXTRA_VALUE) ?: return
    // Keystore + commit(): off the main thread. goAsync keeps the process alive until finish().
    val pending = goAsync()
    val app = context.applicationContext
    Thread {
      try {
        // addSaveExclusion re-checks the enabled flag under the store lock.
        AutofillStore.get(app).addSaveExclusion(value)
      } catch (_: Exception) {
      } finally {
        pending.finish()
      }
    }.start()
  }
}
