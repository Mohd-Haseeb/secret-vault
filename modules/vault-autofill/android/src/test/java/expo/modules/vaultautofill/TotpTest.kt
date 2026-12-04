package expo.modules.vaultautofill

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TotpTest {
  private val sha1 = "12345678901234567890".toByteArray()
  private val sha256 = "12345678901234567890123456789012".toByteArray()
  private val sha512 = "1234567890123456789012345678901234567890123456789012345678901234".toByteArray()

  @Test fun rfc6238Sha1() {
    assertEquals("94287082", Totp.generate(sha1, "HmacSHA1", 8, 30, 59_000))
    assertEquals("07081804", Totp.generate(sha1, "HmacSHA1", 8, 30, 1111111109_000))
    assertEquals("14050471", Totp.generate(sha1, "HmacSHA1", 8, 30, 1111111111_000))
    assertEquals("89005924", Totp.generate(sha1, "HmacSHA1", 8, 30, 1234567890_000))
  }

  @Test fun rfc6238Sha256And512() {
    assertEquals("46119246", Totp.generate(sha256, "HmacSHA256", 8, 30, 59_000))
    assertEquals("90693936", Totp.generate(sha512, "HmacSHA512", 8, 30, 59_000))
  }

  @Test fun parsesOtpauthUri() {
    // base32("12345678901234567890") = GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    val uri = "otpauth://totp/Example:alice%40example.com?secret=gezd gnbv-GY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example&digits=8"
    assertEquals("94287082", Totp.codeFor(uri.replace(" ", "%20"), 59_000))
    assertEquals("287082", Totp.codeFor("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000))
  }

  @Test fun rejectsBadInput() {
    assertNull(Totp.codeFor("https://example.com", 0))
    assertNull(Totp.codeFor("otpauth://totp/x?secret=!!!", 0))
    assertNull(Totp.codeFor("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&algorithm=MD5", 0))
    assertNull(Totp.codeFor("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&digits=12", 0))
  }
}
