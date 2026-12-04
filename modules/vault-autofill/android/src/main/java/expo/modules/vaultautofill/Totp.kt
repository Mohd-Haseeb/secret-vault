package expo.modules.vaultautofill

import java.net.URLDecoder
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** RFC 6238 TOTP generator. Pure JVM so it can be unit tested. */
object Totp {
  private const val BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

  class Params(
    val secret: ByteArray,
    val algorithm: String,
    val digits: Int,
    val period: Int,
  )

  fun base32Decode(input: String): ByteArray? {
    val clean = input.uppercase().filter { it != ' ' && it != '-' && it != '=' }
    if (clean.isEmpty()) return null
    val out = java.io.ByteArrayOutputStream()
    var buffer = 0
    var bits = 0
    for (ch in clean) {
      val v = BASE32.indexOf(ch)
      if (v < 0) return null
      buffer = (buffer shl 5) or v
      bits += 5
      if (bits >= 8) {
        bits -= 8
        out.write((buffer shr bits) and 0xFF)
        buffer = buffer and ((1 shl bits) - 1)
      }
    }
    return out.toByteArray()
  }

  /** Parses an otpauth://totp/... URI. Returns null when unusable. */
  fun parse(uri: CharSequence): Params? {
    val s = uri.toString().trim()
    if (!s.startsWith("otpauth://", ignoreCase = true)) return null
    val q = s.indexOf('?')
    if (q < 0) return null
    val query = HashMap<String, String>()
    for (pair in s.substring(q + 1).substringBefore('#').split('&')) {
      if (pair.isEmpty()) continue
      val k = pair.substringBefore('=')
      val v = if (pair.contains('=')) pair.substringAfter('=') else ""
      try {
        query[URLDecoder.decode(k, "UTF-8").lowercase()] = URLDecoder.decode(v, "UTF-8")
      } catch (_: Exception) {
      }
    }
    val secret = base32Decode(query["secret"] ?: return null) ?: return null
    val algo = when ((query["algorithm"] ?: "SHA1").uppercase()) {
      "SHA1" -> "HmacSHA1"
      "SHA256" -> "HmacSHA256"
      "SHA512" -> "HmacSHA512"
      else -> return null
    }
    val digits = (query["digits"]?.toIntOrNull() ?: 6).takeIf { it in 6..8 } ?: return null
    val period = (query["period"]?.toIntOrNull() ?: 30).takeIf { it > 0 } ?: return null
    return Params(secret, algo, digits, period)
  }

  fun generate(secret: ByteArray, hmacAlgorithm: String, digits: Int, period: Int, timeMs: Long): String {
    val counter = Math.floorDiv(timeMs / 1000, period.toLong())
    val msg = ByteArray(8)
    var c = counter
    for (i in 7 downTo 0) { msg[i] = (c and 0xFF).toByte(); c = c shr 8 }
    val mac = Mac.getInstance(hmacAlgorithm)
    mac.init(SecretKeySpec(secret, hmacAlgorithm))
    val h = mac.doFinal(msg)
    val offset = h[h.size - 1].toInt() and 0x0F
    val bin = ((h[offset].toInt() and 0x7F) shl 24) or
      ((h[offset + 1].toInt() and 0xFF) shl 16) or
      ((h[offset + 2].toInt() and 0xFF) shl 8) or
      (h[offset + 3].toInt() and 0xFF)
    var mod = 1L
    repeat(digits) { mod *= 10 }
    return (bin.toLong() % mod).toString().padStart(digits, '0')
  }

  /** Current code for an otpauth URI, or null if the URI is invalid. */
  fun codeFor(uri: CharSequence, timeMs: Long = System.currentTimeMillis()): String? {
    val p = parse(uri) ?: return null
    return try {
      generate(p.secret, p.algorithm, p.digits, p.period, timeMs).also { p.secret.fill(0) }
    } catch (_: Exception) {
      null
    }
  }
}
