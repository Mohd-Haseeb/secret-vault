package expo.modules.vaultautofill

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * PBKDF2-HMAC-SHA256 built on Mac so it behaves identically on the JVM and Android and matches
 * @noble/hashes pbkdf2(sha256, utf8(password), salt, { c, dkLen }). Password bytes are UTF-8.
 */
object Pbkdf2 {
  fun deriveSha256(password: ByteArray, salt: ByteArray, iterations: Int, dkLen: Int = 32): ByteArray {
    require(iterations >= 1) { "iterations" }
    require(dkLen >= 1) { "dkLen" }
    // HMAC rejects empty keys in SecretKeySpec; an empty password is equivalent to one zero byte.
    val keyBytes = if (password.isEmpty()) ByteArray(1) else password
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(keyBytes, "HmacSHA256"))
    val hLen = mac.macLength
    val blocks = (dkLen + hLen - 1) / hLen
    val out = ByteArray(dkLen)
    for (block in 1..blocks) {
      mac.update(salt)
      mac.update(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
      var u = mac.doFinal()
      val t = u.copyOf()
      for (i in 1 until iterations) {
        u = mac.doFinal(u)
        for (j in t.indices) t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
      }
      val off = (block - 1) * hLen
      System.arraycopy(t, 0, out, off, minOf(hLen, dkLen - off))
      t.fill(0); u.fill(0)
    }
    return out
  }
}
