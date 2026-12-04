package expo.modules.vaultautofill

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** Expected values come from @noble/hashes argon2id (the JS fallback), so both paths agree. */
class Argon2idTest {
  private fun derive(pw: String, saltB64: String, t: Int, m: Int, p: Int): String =
    Base64.getEncoder().encodeToString(
      Argon2id.derive(pw.toByteArray(Charsets.UTF_8), Base64.getDecoder().decode(saltB64), t, m, p),
    )

  @Test
  fun matchesNobleWithV2Defaults() {
    assertEquals(
      "DRo8ZSPI8G5OCvnFFapbVEjP69aDjy1Sw9i2743cPC4=",
      derive("correct horse battery staple", "AAECAwQFBgcICQoLDA0ODw==", 3, 65536, 1),
    )
  }

  @Test
  fun matchesNobleWithUnicodePasswordAndLanes() {
    assertEquals(
      "nZ4xxAVWglNIUHZCH0FUvNtV+t1gPtYhf5vi/vD+oeU=",
      derive("pässwörd 🔐", "/ty6mHZUMhD+3LqYdlQyEA==", 2, 1024, 2),
    )
    assertEquals(
      "jEoLS7Yi5EIVPnRUp/25ik0npHPNvMvdA/RGiz1pNSw=",
      derive("x", "AQEBAQEBAQE=", 1, 2048, 4),
    )
  }

  @Test
  fun rejectsOutOfRangeParameters() {
    val salt = ByteArray(16)
    assertThrows(IllegalArgumentException::class.java) { Argon2id.derive(ByteArray(1), salt, 0, 65536, 1) }
    assertThrows(IllegalArgumentException::class.java) { Argon2id.derive(ByteArray(1), salt, 3, 512, 1) }
    assertThrows(IllegalArgumentException::class.java) { Argon2id.derive(ByteArray(1), salt, 3, 65536, 9) }
    assertThrows(IllegalArgumentException::class.java) { Argon2id.derive(ByteArray(1), ByteArray(4), 3, 65536, 1) }
  }
}
