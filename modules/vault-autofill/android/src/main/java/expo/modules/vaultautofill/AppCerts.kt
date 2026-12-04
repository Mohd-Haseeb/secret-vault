package expo.modules.vaultautofill

import android.content.pm.PackageManager
import android.os.Build

/** Signing-certificate lookups for installed apps (base64url SHA-256, same encoding as the passkey code). */
internal object AppCerts {
  private fun hash(sig: android.content.pm.Signature) = WebAuthn.certSha256(sig.toByteArray())

  /** Hashes of the app's current signers, or null when the app isn't visible/installed. */
  fun current(pm: PackageManager, pkg: String): List<String>? = read(pm, pkg)?.first

  /** Current signers plus signing-lineage ancestors (a rotated key stays trusted), or null. */
  fun acceptable(pm: PackageManager, pkg: String): Set<String>? =
    read(pm, pkg)?.let { (now, history) -> (now + history).toSet() }

  /**
   * Credential Manager fills have no "remember" dialog: an entry without a stored cert keeps
   * the old package-name behaviour; one with certs requires a match.
   */
  fun allowed(pm: PackageManager, meta: StoredMeta, pkg: String): Boolean {
    val stored = meta.appCerts[CredentialMatcher.normalizePackage(pkg)]
    if (stored.isNullOrEmpty()) return true
    return CredentialMatcher.appVerdict(stored, acceptable(pm, pkg)) == CredentialMatcher.AppVerdict.Verified
  }

  @Suppress("DEPRECATION")
  private fun read(pm: PackageManager, pkg: String): Pair<List<String>, List<String>>? = try {
    if (Build.VERSION.SDK_INT >= 28) {
      val info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
      if (info == null) null else {
        val now = info.apkContentsSigners.map { hash(it) }
        val history = if (info.hasMultipleSigners()) emptyList()
        else info.signingCertificateHistory.orEmpty().map { hash(it) }
        if (now.isEmpty()) null else now to history
      }
    } else {
      val sigs = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures
      if (sigs.isNullOrEmpty()) null else sigs.map { hash(it) } to emptyList()
    }
  } catch (_: Exception) {
    null
  }
}
