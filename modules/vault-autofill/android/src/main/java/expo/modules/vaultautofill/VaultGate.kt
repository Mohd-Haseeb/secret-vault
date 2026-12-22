package expo.modules.vaultautofill

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import java.text.Normalizer
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** PBKDF2 verifier of the vault password; the password itself is never stored. */
class GateVerifier(val salt: ByteArray, val iterations: Int, val hash: ByteArray)

/** Same rules as src/vault/vaultGateLogic.ts: keep both in step. */
object GateRules {
  fun penaltyMs(failures: Int): Long = when {
    failures < 5 -> 0L
    failures == 5 -> 30_000L
    failures == 6 -> 60_000L
    failures == 7 -> 5 * 60_000L
    else -> 15 * 60_000L
  }

  /**
   * [now] and [failedAt] are elapsedRealtime, which the date settings can't move. It restarts at
   * a reboot: a failure "in the future" means that happened, and the whole wait starts again.
   */
  fun remainingMs(failures: Int, failedAt: Long, now: Long): Long {
    val penalty = penaltyMs(failures)
    if (penalty == 0L) return 0L
    if (failedAt > now) return penalty
    return (penalty - (now - failedAt)).coerceAtLeast(0L)
  }

  fun verify(verifier: GateVerifier, password: String): Boolean {
    val bytes = Normalizer.normalize(password, Normalizer.Form.NFKC).toByteArray(Charsets.UTF_8)
    val derived = Pbkdf2.deriveSha256(bytes, verifier.salt, verifier.iterations, 32)
    try {
      return MessageDigest.isEqual(derived, verifier.hash)
    } finally {
      bytes.fill(0)
      derived.fill(0)
    }
  }
}

/** The Keystore key that only currently enrolled strong biometrics can use. */
internal interface BiometricKey {
  fun create()
  /** A cipher for BiometricPrompt, or null when the key is missing or was invalidated. */
  fun cipher(): Cipher?
  fun delete()
}

internal class KeystoreBiometricKey : BiometricKey {
  companion object {
    private const val ALIAS = "secret_vault_gate_bio"
  }

  private fun keystore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  override fun create() {
    delete()
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(true)
      // A fingerprint added later (by someone who knows the phone's PIN) must not open the vault.
      .setInvalidatedByBiometricEnrollment(true)
    if (Build.VERSION.SDK_INT >= 30) {
      spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    }
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(spec.build())
      generateKey()
    }
  }

  override fun cipher(): Cipher? = try {
    (keystore().getKey(ALIAS, null) as? SecretKey)?.let { key ->
      Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key) }
    }
  } catch (_: KeyPermanentlyInvalidatedException) {
    null
  } catch (_: Exception) {
    // Keystore trouble of any kind: the password still works, so just don't offer biometrics.
    null
  }

  override fun delete() {
    keystore().deleteEntry(ALIAS)
  }
}

/**
 * Autofill's copy of the optional vault password (docs/VAULT_PASSWORD.md). While it is on, the
 * phone's PIN never releases anything: see [VaultAuthenticator]. Separate from [AutofillStore]
 * on purpose, whose key is deleted whenever autofill is turned off.
 */
class VaultGate internal constructor(
  private val prefs: SharedPreferences,
  private val cipher: BlobCipher,
  private val biometricKey: BiometricKey,
  private val clock: () -> Long,
) {
  /** [unchecked]: the password couldn't be compared at all, which is not the same as wrong. */
  class Check(val ok: Boolean, val waitMs: Long, val unchecked: Boolean = false)

  companion object {
    private const val PREFS = "secret_vault_gate"
    private const val KEY_ON = "on"
    private const val KEY_VERIFIER = "verifier"
    private const val KEY_BIO = "bio"
    private const val KEY_FAILURES = "failures"
    private const val KEY_FAILED_AT = "failed_at"

    @Volatile private var instance: VaultGate? = null

    fun get(context: Context): VaultGate = instance ?: synchronized(this) {
      instance ?: VaultGate(
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE),
        KeystoreBlobCipher("secret_vault_gate_key"),
        KeystoreBiometricKey(),
        SystemClock::elapsedRealtime,
      ).also { instance = it }
    }

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    private fun unhex(text: String) = ByteArray(text.length / 2) {
      text.substring(it * 2, it * 2 + 2).toInt(16).toByte()
    }
  }

  private val lock = Any()

  fun isOn(): Boolean = prefs.getBoolean(KEY_ON, false)

  private fun commit(ed: SharedPreferences.Editor) {
    check(ed.commit()) { "Could not store the vault password" }
  }

  /** Null when it can't be read: then no password is accepted (never "any password"). */
  private fun readVerifier(): GateVerifier? = try {
    prefs.getString(KEY_VERIFIER, null)?.let { blob ->
      val o = JSONObject(String(cipher.decrypt(blob), Charsets.UTF_8))
      GateVerifier(unhex(o.getString("salt")), o.getInt("iterations"), unhex(o.getString("hash")))
    }
  } catch (_: Exception) {
    null
  }

  /** Turns the gate on (or replaces the password). Throws, leaving the old state, on failure. */
  fun set(verifier: GateVerifier, biometrics: String) = synchronized(lock) {
    require(verifier.iterations >= 1 && verifier.salt.size >= 8 && verifier.hash.size == 32)
    val same = readVerifier()?.let {
      it.salt.contentEquals(verifier.salt) && it.hash.contentEquals(verifier.hash)
    } == true
    val json = JSONObject()
      .put("salt", hex(verifier.salt))
      .put("iterations", verifier.iterations)
      .put("hash", hex(verifier.hash))
    val ed = prefs.edit()
      .putString(KEY_VERIFIER, cipher.encrypt(json.toString().toByteArray(Charsets.UTF_8)))
      .putBoolean(KEY_ON, true)
    // The app re-sends the same verifier on every launch: that must not clear wrong tries.
    if (!same) ed.remove(KEY_FAILURES).remove(KEY_FAILED_AT)
    if (biometrics != "keep") ed.putBoolean(KEY_BIO, false)
    commit(ed)
    when (biometrics) {
      "create" -> {
        biometricKey.create()
        commit(prefs.edit().putBoolean(KEY_BIO, true))
      }
      "off" -> try {
        biometricKey.delete()
      } catch (_: Exception) {
        // KEY_BIO is off, so the key is never used.
      }
    }
  }

  fun clear() = synchronized(lock) {
    commit(prefs.edit().clear())
    try {
      biometricKey.delete()
      cipher.deleteKey()
    } catch (_: Exception) {
      // Nothing is left to decrypt with them.
    }
  }

  /** A cipher that proves a currently trusted fingerprint or face, or null: use the password. */
  fun biometricCipher(): Cipher? = if (prefs.getBoolean(KEY_BIO, false)) biometricKey.cipher() else null

  /** Slow (PBKDF2): call off the main thread. */
  fun check(password: String): Check = synchronized(lock) {
    val failures = prefs.getInt(KEY_FAILURES, 0)
    val failedAt = prefs.getLong(KEY_FAILED_AT, 0L)
    val now = clock()
    val wait = GateRules.remainingMs(failures, failedAt, now)
    if (wait > 0) {
      // After a reboot the wait starts over; remember from when.
      if (failedAt > now) prefs.edit().putLong(KEY_FAILED_AT, now).commit()
      return Check(false, wait)
    }
    val verifier = readVerifier() ?: return Check(false, 0L, unchecked = true)
    // Counted before the check, so killing the process mid-check doesn't save a try.
    if (!prefs.edit().putInt(KEY_FAILURES, failures + 1).putLong(KEY_FAILED_AT, now).commit()) {
      return Check(false, 0L, unchecked = true)
    }
    if (!GateRules.verify(verifier, password)) {
      val after = clock()
      prefs.edit().putLong(KEY_FAILED_AT, after).commit()
      return Check(false, GateRules.remainingMs(failures + 1, after, after))
    }
    prefs.edit().remove(KEY_FAILURES).remove(KEY_FAILED_AT).commit()
    Check(true, 0L)
  }
}
