package expo.modules.vaultautofill

import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.credentials.provider.CallingAppInfo

/** Works out who is calling the Credential Manager provider, or null when that can't be verified. */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
internal object CredentialCallers {
  @Volatile private var allowlist: String? = null

  /** Google's privileged-browser allowlist (res/raw), release signatures only. */
  private fun allowlist(context: Context): String =
    allowlist ?: synchronized(this) {
      allowlist ?: context.resources.openRawResource(R.raw.privileged_browsers)
        .use { PrivilegedBrowsers.releaseOnly(String(it.readBytes(), Charsets.UTF_8)) }
        .also { allowlist = it }
    }

  fun resolve(context: Context, info: CallingAppInfo): PasskeyCaller? {
    val pkg = info.packageName
    if (info.isOriginPopulated()) {
      // The OS only lets privileged callers set an origin; we additionally require
      // the browser to be on our bundled allowlist (package + signing cert).
      val origin = try {
        info.getOrigin(allowlist(context))
      } catch (_: Exception) {
        null
      } ?: return null
      return PasskeyCaller(pkg, null, origin)
    }
    return PasskeyCaller(pkg, certSha256(info), null)
  }

  /** SHA-256 of the app's single signing certificate (base64url), or null for multi-signer / unknown. */
  private fun certSha256(info: CallingAppInfo): String? = try {
    val s = info.signingInfoCompat
    if (s.hasMultipleSigners) null
    else s.apkContentsSigners.singleOrNull()?.toByteArray()?.let { WebAuthn.certSha256(it) }
  } catch (_: Exception) {
    null
  }
}
