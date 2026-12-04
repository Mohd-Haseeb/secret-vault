package expo.modules.vaultautofill

import android.content.Context
import android.net.Uri

/**
 * Chrome's "Autofill using another service" setting (Chrome 135+). Without it
 * Chrome keeps using Google Password Manager and never asks Android autofill,
 * so Secret Vault would silently do nothing in the browser.
 *
 * https://android-developers.googleblog.com/2025/02/chrome-3p-autofill-services-update.html
 */
internal object BrowserAutofill {
  val CHANNELS = listOf(
    "com.android.chrome" to "Chrome",
    "com.chrome.beta" to "Chrome Beta",
    "com.chrome.dev" to "Chrome Dev",
    "com.chrome.canary" to "Chrome Canary",
  )

  /** "on", "off", or "unknown" (older Chrome without the provider, or unreadable). */
  fun readMode(context: Context, packageName: String): String {
    val uri = Uri.Builder()
      .scheme("content")
      .authority("$packageName.AutofillThirdPartyModeContentProvider")
      .path("autofill_third_party_mode")
      .build()
    return try {
      context.contentResolver.query(uri, arrayOf("autofill_third_party_state"), null, null, null)
        ?.use { cursor ->
          if (!cursor.moveToFirst()) return@use "unknown"
          val column = cursor.getColumnIndex("autofill_third_party_state")
          if (column < 0) "unknown" else if (cursor.getInt(column) == 1) "on" else "off"
        } ?: "unknown"
    } catch (_: Exception) {
      "unknown"
    }
  }
}
