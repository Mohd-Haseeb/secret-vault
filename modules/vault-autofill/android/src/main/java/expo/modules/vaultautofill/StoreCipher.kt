package expo.modules.vaultautofill

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** A stored blob is malformed (bad base64, too short): that blob is corrupt, nothing else. */
class CorruptBlobException(message: String) : Exception(message)

/**
 * The Keystore key is proven gone or unusable (missing while data exists, permanently
 * invalidated, or reported corrupt by the Keystore). Everything encrypted with it is
 * unreadable for good.
 */
class KeyLostException(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * Encrypts the autofill store's blobs.
 *
 * [decrypt] throws [AEADBadTagException] or [CorruptBlobException] when that one blob is
 * damaged, and [KeyLostException] when the key is proven unusable. Any other exception is
 * transient (Keystore busy, IPC failure) and must never cause data to be dropped.
 */
interface BlobCipher {
  fun encrypt(plain: ByteArray): String
  fun decrypt(encoded: String): ByteArray
  /** Throws when the key could not be deleted. */
  fun deleteKey()
}

/** AES-256-GCM with a non-exportable Android Keystore key. */
internal class KeystoreBlobCipher : BlobCipher {
  companion object {
    private const val ALIAS = "secret_vault_autofill_key"
    private const val IV_BYTES = 12
    private const val TAG_BYTES = 16
  }

  /**
   * Handle to the Keystore key (not key material: that never leaves the Keystore).
   * Loading the Keystore and looking the alias up is an IPC each time, so it's done once
   * per process instead of once per encrypt/decrypt. Cleared whenever the key is deleted.
   */
  @Volatile private var cachedKey: SecretKey? = null

  private fun keystore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  /**
   * The existing key, or null when there is none. Errors throw (and are classified by
   * [keyOp]). A null is double-checked with a fresh Keystore handle, because on Android 11
   * and older an IPC failure can make the alias look absent.
   */
  private fun existingKey(): SecretKey? {
    cachedKey?.let { return it }
    return synchronized(this) {
      cachedKey ?: ((keystore().getKey(ALIAS, null) ?: keystore().getKey(ALIAS, null)) as? SecretKey)
        ?.also { cachedKey = it }
    }
  }

  private fun keyForEncrypt(): SecretKey =
    existingKey() ?: synchronized(this) { cachedKey ?: generate().also { cachedKey = it } }

  private fun generate(): SecretKey {
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return gen.generateKey()
  }

  override fun encrypt(plain: ByteArray): String = keyOp {
    // Keystore keys reject caller-supplied nonces (randomized encryption is required),
    // so let the keystore pick a fresh random 12-byte IV and read it back.
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, keyForEncrypt())
    val iv = c.iv
    check(iv != null && iv.size == IV_BYTES) { "Unexpected GCM IV" }
    val ct = c.doFinal(plain)
    Base64.encodeToString(iv + ct, Base64.NO_WRAP)
  }

  override fun decrypt(encoded: String): ByteArray {
    val raw = try {
      Base64.decode(encoded, Base64.NO_WRAP)
    } catch (_: IllegalArgumentException) {
      throw CorruptBlobException("Not base64")
    }
    if (raw.size < IV_BYTES + TAG_BYTES) throw CorruptBlobException("Too short")
    return keyOp {
      // Data exists but its key doesn't: it was deleted (e.g. app data restored to another
      // device, or a Keystore reset). Nothing encrypted with it can ever be read again.
      val key = existingKey() ?: throw KeyLostException("Autofill key missing")
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, raw, 0, IV_BYTES))
      c.doFinal(raw, IV_BYTES, raw.size - IV_BYTES)
    }
  }

  override fun deleteKey() {
    cachedKey = null
    keystore().deleteEntry(ALIAS)
  }

  private inline fun <T> keyOp(block: () -> T): T = try {
    block()
  } catch (e: KeyLostException) {
    cachedKey = null
    throw e
  } catch (e: AEADBadTagException) {
    throw e
  } catch (e: Exception) {
    if (!KeystoreErrors.keyUnusable(e)) throw e
    cachedKey = null
    throw KeyLostException("Autofill key unusable", e)
  }
}

internal object KeystoreErrors {
  /**
   * True only when the exception proves the key itself is unusable. On Android 12+ the
   * Keystore wraps every error other than "not found" in UnrecoverableKeyException,
   * transient SYSTEM_ERROR/BUSY included, so the exception type alone proves nothing:
   * only a permanently invalidated key or a non-transient "key corrupted / does not
   * exist" Keystore code count. Everything else is treated as transient.
   */
  fun keyUnusable(e: Throwable): Boolean {
    var c: Throwable? = e
    var depth = 0
    while (c != null && depth++ < 8) {
      if (c is KeyPermanentlyInvalidatedException) return true
      if (Build.VERSION.SDK_INT >= 33 && c is android.security.KeyStoreException) {
        return !c.isTransientFailure && (
          c.numericErrorCode == android.security.KeyStoreException.ERROR_KEY_CORRUPTED ||
            c.numericErrorCode == android.security.KeyStoreException.ERROR_KEY_DOES_NOT_EXIST
          )
      }
      c = c.cause
    }
    return false
  }
}
