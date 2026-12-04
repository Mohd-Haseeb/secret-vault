package expo.modules.vaultautofill

import android.app.Activity
import android.content.Intent
import android.net.wifi.WifiNetworkSuggestion
import android.os.Build
import android.provider.Settings

/**
 * "Join on this phone" for Wi-Fi entries: hands the network to Android's own
 * "Save this network?" dialog (Settings.ACTION_WIFI_ADD_NETWORKS, API 30+).
 * The system shows the network name, the user approves, and Android saves it
 * like one added in Settings. No location or Wi-Fi permissions are needed and the
 * app never sees nearby networks.
 */
object WifiJoin {
  const val REQUEST_CODE = 0x5717

  fun isSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

  /** Builds the intent, or null when this network can't be added (WEP, bad passphrase). */
  fun buildIntent(ssid: String, password: String, security: String, hidden: Boolean): Intent? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || ssid.isEmpty()) return null
    val builder = WifiNetworkSuggestion.Builder().setSsid(ssid).setIsHiddenSsid(hidden)
    when (security) {
      "nopass" -> Unit
      // WPA/WPA2 passphrase; WPA2/WPA3 transition networks accept it too.
      "WPA" -> builder.setWpa2Passphrase(password)
      else -> return null // WEP: Android dropped support for adding WEP networks this way.
    }
    val suggestion = try {
      builder.build()
    } catch (e: IllegalArgumentException) {
      return null // passphrase not 8–63 ASCII characters, SSID too long, ...
    }
    return Intent(Settings.ACTION_WIFI_ADD_NETWORKS).apply {
      putParcelableArrayListExtra(Settings.EXTRA_WIFI_NETWORK_LIST, arrayListOf(suggestion))
    }
  }

  /** Maps the dialog's result to "saved" | "exists" | "cancelled" | "failed". */
  fun parseResult(resultCode: Int, data: Intent?): String {
    if (resultCode != Activity.RESULT_OK) return "cancelled"
    val codes = data?.getIntegerArrayListExtra(Settings.EXTRA_WIFI_NETWORK_RESULT_LIST)
    return when (codes?.firstOrNull()) {
      Settings.ADD_WIFI_RESULT_SUCCESS, null -> "saved"
      Settings.ADD_WIFI_RESULT_ALREADY_EXISTS -> "exists"
      else -> "failed"
    }
  }
}
