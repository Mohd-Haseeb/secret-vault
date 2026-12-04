package expo.modules.vaultautofill

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyFactory
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.X509EncodedKeySpec

private fun hex(s: String): ByteArray = s.replace(" ", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }

class PasskeyCoreTest {
  private val certA = "cert-a-sha"
  private val certB = "cert-b-sha"

  private fun passkey(
    rpId: String = "example.com",
    credentialId: String = "Y3JlZDE",
    appPackage: String? = null,
    cert: String? = null,
    origin: String? = null,
  ) = StoredPasskey(
    id = "id-$credentialId", rpId = rpId, rpName = "Example", userName = "alice", userDisplayName = null,
    userHandle = "dXNlcg", credentialId = credentialId, createdAt = 1L,
    appPackage = appPackage, appCertSha256 = cert, origin = origin,
  )

  // ---- base64url ----

  @Test fun base64urlRoundTripAndStrictness() {
    for (n in 0..9) {
      val data = ByteArray(n) { (it * 37 + 11).toByte() }
      val enc = B64Url.encode(data)
      assertFalse(enc.contains('=') || enc.contains('+') || enc.contains('/'))
      assertArrayEquals(data, B64Url.decode(enc))
    }
    assertEquals("-_8", B64Url.encode(byteArrayOf(0xfb.toByte(), 0xff.toByte())))
    assertArrayEquals(byteArrayOf(0xfb.toByte(), 0xff.toByte()), B64Url.decode("-_8="))
    assertNull(B64Url.decode("ab+/"))
    assertNull(B64Url.decode("a"))
    assertEquals("Zm9v", B64Url.encode("foo".toByteArray()))
  }

  // ---- CBOR ----

  @Test fun attestationObjectMatchesHandComputedVector() {
    // {"fmt":"none","attStmt":{},"authData":h'010203'}
    // a3 | 63 "fmt" | 64 "none" | 67 "attStmt" | a0 | 68 "authData" | 43 010203
    val expected = hex(
      "a3" + "63666d74" + "646e6f6e65" + "6761747453746d74" + "a0" + "686175746844617461" + "43010203",
    )
    assertEquals(expected.toHex(), WebAuthn.attestationObjectNone(byteArrayOf(1, 2, 3)).toHex())
  }

  @Test fun coseKeyMatchesHandComputedVector() {
    val x = ByteArray(32) { 0x11 }
    val y = ByteArray(32) { 0x22 }
    // a5 | 01 02 | 03 26 (alg -7) | 20 01 (crv 1) | 21 5820 x | 22 5820 y
    val expected = hex("a5 0102 0326 2001 21 5820 ${"11".repeat(32)} 22 5820 ${"22".repeat(32)}")
    assertEquals(expected.toHex(), WebAuthn.coseEs256Key(x, y).toHex())
  }

  @Test fun cborIntegersAndOrdering() {
    assertEquals("00", Cbor.encode(0).toHex())
    assertEquals("17", Cbor.encode(23).toHex())
    assertEquals("1818", Cbor.encode(24).toHex())
    assertEquals("190100", Cbor.encode(256).toHex())
    assertEquals("20", Cbor.encode(-1).toHex())
    assertEquals("26", Cbor.encode(-7).toHex())
    assertEquals("3863", Cbor.encode(-100).toHex())
    // Keys are sorted canonically (length first) regardless of insertion order.
    assertEquals("a2 0101 6161 02".replace(" ", ""), Cbor.encode(linkedMapOf<Any, Any>("a" to 2, 1 to 1)).toHex())
  }

  // ---- authenticator data ----

  @Test fun assertionAuthDataLayout() {
    val ad = WebAuthn.authenticatorData("example.com", WebAuthn.ASSERTION_FLAGS)
    assertEquals(37, ad.size)
    assertArrayEquals(WebAuthn.sha256("example.com".toByteArray()), ad.copyOfRange(0, 32))
    val flags = ad[32].toInt() and 0xff
    assertEquals(0x0d, flags) // UP | UV | BE
    assertTrue(flags and WebAuthn.FLAG_UP != 0)
    assertTrue(flags and WebAuthn.FLAG_UV != 0)
    assertTrue(flags and WebAuthn.FLAG_BE != 0)
    assertEquals(0, flags and WebAuthn.FLAG_BS) // not "backed up": backups are manual
    assertEquals(0, flags and WebAuthn.FLAG_AT)
    assertArrayEquals(ByteArray(4), ad.copyOfRange(33, 37)) // sign count 0
  }

  @Test fun registrationAuthDataContainsAttestedCredential() {
    val pair = WebAuthn.generateKeyPair()
    val (x, y) = WebAuthn.xy(pair.public as ECPublicKey)
    assertEquals(32, x.size)
    assertEquals(32, y.size)
    val credId = ByteArray(16) { (it + 1).toByte() }
    val cose = WebAuthn.coseEs256Key(x, y)
    val attested = WebAuthn.attestedCredentialData(ByteArray(16), credId, cose)
    val ad = WebAuthn.authenticatorData("example.com", WebAuthn.REGISTRATION_FLAGS, 0, attested)
    assertEquals(0x4d, ad[32].toInt() and 0xff)
    assertArrayEquals(ByteArray(16), ad.copyOfRange(37, 53)) // AAGUID
    assertEquals(0, ad[53].toInt()); assertEquals(16, ad[54].toInt()) // credential id length
    assertArrayEquals(credId, ad.copyOfRange(55, 71))
    assertArrayEquals(cose, ad.copyOfRange(71, ad.size))
  }

  @Test fun clientDataJsonShape() {
    val web = JSONObject(String(WebAuthn.clientDataJson("webauthn.get", "Y2g", "https://example.com", null)))
    assertEquals("webauthn.get", web.getString("type"))
    assertEquals("Y2g", web.getString("challenge"))
    assertEquals("https://example.com", web.getString("origin"))
    assertFalse(web.has("androidPackageName"))
    val app = JSONObject(String(WebAuthn.clientDataJson("webauthn.create", "Y2g", WebAuthn.androidOrigin("AbC-_9"), "com.example")))
    assertEquals("android:apk-key-hash:AbC-_9", app.getString("origin"))
    assertEquals("com.example", app.getString("androidPackageName"))
  }

  @Test fun clientDataJsonDoesNotEscapeSlashes() {
    val raw = String(WebAuthn.clientDataJson("webauthn.get", "Y2g", "https://example.com", null))
    assertTrue(raw, raw.contains("\"origin\":\"https://example.com\""))
    val tricky = String(WebAuthn.clientDataJson("webauthn.get", "a\\/b", "https://x.com", null))
    assertEquals("a\\/b", JSONObject(tricky).getString("challenge"))
  }

  // ---- signatures ----

  @Test fun signatureVerifiesWithPublicKey() {
    val pair = WebAuthn.generateKeyPair()
    val authData = WebAuthn.authenticatorData("example.com", WebAuthn.ASSERTION_FLAGS)
    val clientData = WebAuthn.clientDataJson("webauthn.get", "Y2g", "https://example.com", null)
    val hash = WebAuthn.sha256(clientData)
    // Round-trip through the stored PKCS#8 form, as the store does.
    val sig = WebAuthn.sign(WebAuthn.loadPrivateKey(pair.private.encoded), authData, hash)
    val spki = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(pair.public.encoded))
    val v = Signature.getInstance("SHA256withECDSA")
    v.initVerify(spki); v.update(authData + hash)
    assertTrue(v.verify(sig))
    assertEquals(0x30, sig[0].toInt() and 0xff) // DER SEQUENCE
    v.initVerify(spki); v.update(authData + WebAuthn.sha256("other".toByteArray()))
    assertFalse(v.verify(sig))
  }

  @Test fun responseJsonShapes() {
    val a = JSONObject(WebAuthn.assertionResponseJson("Y3JlZDE", byteArrayOf(1), byteArrayOf(2), byteArrayOf(3), "dXNlcg"))
    assertEquals("public-key", a.getString("type"))
    assertEquals("Y3JlZDE", a.getString("rawId"))
    assertEquals("platform", a.getString("authenticatorAttachment"))
    assertEquals("dXNlcg", a.getJSONObject("response").getString("userHandle"))
    assertEquals(0, a.getJSONObject("clientExtensionResults").length())
    val noCd = JSONObject(WebAuthn.assertionResponseJson("Y3JlZDE", null, byteArrayOf(2), byteArrayOf(3), "dXNlcg"))
    assertEquals("", noCd.getJSONObject("response").getString("clientDataJSON"))
    val r = JSONObject(WebAuthn.registrationResponseJson("Y3JlZDE", null, byteArrayOf(1), byteArrayOf(2), byteArrayOf(3)))
    val resp = r.getJSONObject("response")
    assertEquals(-7, resp.getInt("publicKeyAlgorithm"))
    assertEquals("internal", resp.getJSONArray("transports").getString(0))
    assertEquals("hybrid", resp.getJSONArray("transports").getString(1))
    assertTrue(resp.has("attestationObject") && resp.has("authenticatorData") && resp.has("publicKey"))
  }

  // ---- rpId / origin rules ----

  @Test fun rpIdMustMatchOriginHostOrBeRegistrableSuffix() {
    assertTrue(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "https://example.com"))
    assertTrue(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "https://login.example.com"))
    assertTrue(PasskeyPolicy.rpIdAllowedForOrigin("login.example.com", "https://a.login.example.com:8443"))
    assertTrue(PasskeyPolicy.rpIdAllowedForOrigin("example.co.uk", "https://www.example.co.uk"))
    assertTrue(PasskeyPolicy.rpIdAllowedForOrigin("user.github.io", "https://user.github.io"))
  }

  @Test fun rejectsPublicSuffixesAndUnrelatedDomains() {
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("com", "https://example.com"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("co.uk", "https://example.co.uk"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("github.io", "https://user.github.io"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("localhost", "https://localhost"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "https://evil.com"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "https://notexample.com"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "https://example.com.evil.io"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("login.example.com", "https://example.com")) // wrong direction
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "http://example.com")) // not a secure context
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("example.com", "android:apk-key-hash:abc"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("127.0.0.1", "https://127.0.0.1"))
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("Example.com", "https://example.com")) // must already be canonical
    assertFalse(PasskeyPolicy.rpIdAllowedForOrigin("", "https://example.com"))
  }

  @Test fun createRpIdRulesPerCaller() {
    val app = PasskeyCaller("com.example", certA, null)
    val browser = PasskeyCaller("com.android.chrome", null, "https://login.example.com")
    assertTrue(PasskeyPolicy.rpIdAllowedForCreate("example.com", app))
    assertFalse(PasskeyPolicy.rpIdAllowedForCreate("com", app))
    assertTrue(PasskeyPolicy.rpIdAllowedForCreate("example.com", browser))
    assertFalse(PasskeyPolicy.rpIdAllowedForCreate("other.com", browser))
  }

  @Test fun originHosts() {
    assertEquals("example.com", PasskeyPolicy.hostOfOrigin("https://Example.com:443"))
    assertNull(PasskeyPolicy.hostOfOrigin("http://example.com"))
    assertEquals("example.com", PasskeyPolicy.hostOfWebOrigin("http://example.com"))
    assertNull(PasskeyPolicy.hostOfWebOrigin("ftp://example.com"))
    assertNull(PasskeyPolicy.hostOfWebOrigin("not a url"))
  }

  // ---- binding + allowCredentials ----

  @Test fun appBindingRequiresSamePackageAndCertificate() {
    val p = passkey(appPackage = "com.example", cert = certA)
    assertTrue(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.example", certA, null), emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.example", certB, null), emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.other", certA, null), emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.example", null, null), emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "other.com", PasskeyCaller("com.example", certA, null), emptyList()))
    // An app passkey is not offered to a browser, even for the same rpId.
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.android.chrome", null, "https://example.com"), emptyList()))
  }

  @Test fun browserPasskeysNeedAVerifiedMatchingOrigin() {
    val p = passkey(origin = "https://example.com")
    val chrome = PasskeyCaller("com.android.chrome", null, "https://login.example.com")
    assertTrue(PasskeyPolicy.usable(p, "example.com", chrome, emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.android.chrome", null, "https://evil.com"), emptyList()))
    assertFalse(PasskeyPolicy.usable(p, "example.com", PasskeyCaller("com.example", certA, null), emptyList()))
    // A passkey with no binding at all is never offered.
    assertFalse(PasskeyPolicy.usable(passkey(), "example.com", chrome, emptyList()))
    assertFalse(PasskeyPolicy.usable(passkey(), "example.com", PasskeyCaller("com.example", certA, null), emptyList()))
  }

  @Test fun allowCredentialsFiltering() {
    val caller = PasskeyCaller("com.android.chrome", null, "https://example.com")
    val one = passkey(credentialId = "Y3JlZDE", origin = "https://example.com")
    val two = passkey(credentialId = "Y3JlZDI", origin = "https://example.com")
    val all = listOf(one, two)
    assertEquals(2, all.count { PasskeyPolicy.usable(it, "example.com", caller, emptyList()) })
    val allowed = listOf("Y3JlZDI=").map { B64Url.normalize(it) } // padding is normalised away
    assertEquals(listOf(two), all.filter { PasskeyPolicy.usable(it, "example.com", caller, allowed) })
    assertEquals(0, all.count { PasskeyPolicy.usable(it, "example.com", caller, listOf("bm9wZQ")) })
  }

  @Test fun certHashIsBase64urlSha256() {
    val h = WebAuthn.certSha256(byteArrayOf(1, 2, 3))
    assertEquals(43, h.length)
    assertEquals(B64Url.encode(WebAuthn.sha256(byteArrayOf(1, 2, 3))), h)
  }

  // ---- request parsing ----

  @Test fun parsesGetRequest() {
    val r = PasskeyRequests.parseGet(
      """{"rpId":"example.com","challenge":"Y2g","allowCredentials":[{"type":"public-key","id":"Y3JlZDI="}],"userVerification":"preferred"}""",
    )!!
    assertEquals("example.com", r.rpId)
    assertEquals("Y2g", r.challenge)
    assertEquals(listOf("Y3JlZDI"), r.allowIds)
    assertNull(PasskeyRequests.parseGet("""{"challenge":"Y2g"}"""))
    assertNull(PasskeyRequests.parseGet("not json"))
    assertEquals(emptyList<String>(), PasskeyRequests.parseGet("""{"rpId":"a.com","challenge":"x"}""")!!.allowIds)
  }

  @Test fun parsesCreateRequest() {
    val json = """{"rp":{"id":"example.com","name":"Example"},"user":{"id":"dXNlcg","name":"alice","displayName":"Alice"},
      "challenge":"Y2g","pubKeyCredParams":[{"type":"public-key","alg":-257},{"type":"public-key","alg":-7}],
      "excludeCredentials":[{"type":"public-key","id":"Y3JlZDE"}]}"""
    val r = PasskeyRequests.parseCreate(json)!!
    assertEquals("example.com", r.rpId)
    assertEquals("Example", r.rpName)
    assertEquals("dXNlcg", r.userId)
    assertEquals("alice", r.userName)
    assertEquals("Alice", r.userDisplayName)
    assertTrue(r.allowsEs256)
    assertEquals(listOf("Y3JlZDE"), r.excludeIds)
  }

  @Test fun createRequestWithoutEs256IsFlagged() {
    val rsaOnly = """{"rp":{"id":"example.com"},"user":{"id":"dXNlcg","name":"a"},"challenge":"c","pubKeyCredParams":[{"type":"public-key","alg":-257}]}"""
    assertFalse(PasskeyRequests.parseCreate(rsaOnly)!!.allowsEs256)
    val none = """{"rp":{"id":"example.com"},"user":{"id":"dXNlcg","name":"a"},"challenge":"c"}"""
    assertTrue(PasskeyRequests.parseCreate(none)!!.allowsEs256) // spec default list includes ES256
    assertNull(PasskeyRequests.parseCreate("""{"rp":{"id":"example.com"},"challenge":"c"}"""))
    assertNull(PasskeyRequests.parseCreate("""{"user":{"id":"!!","name":"a"},"challenge":"c"}"""))
    assertNull(PasskeyRequests.parseCreate(none)!!.rpName)
  }

  // ---- privileged browser allowlist ----

  @Test fun releaseOnlyDropsUserdebugSignatures() {
    val json = """{"apps":[
      {"type":"android","info":{"package_name":"a.b","signatures":[{"build":"release","cert_fingerprint_sha256":"AA"},{"build":"userdebug","cert_fingerprint_sha256":"BB"}]}},
      {"type":"android","info":{"package_name":"c.d","signatures":[{"build":"userdebug","cert_fingerprint_sha256":"CC"}]}}]}"""
    val out = JSONObject(PrivilegedBrowsers.releaseOnly(json)).getJSONArray("apps")
    assertEquals(1, out.length())
    val sigs = out.getJSONObject(0).getJSONObject("info").getJSONArray("signatures")
    assertEquals(1, sigs.length())
    assertEquals("AA", sigs.getJSONObject(0).getString("cert_fingerprint_sha256"))
    assertNotNull(out.getJSONObject(0).getJSONObject("info").getString("package_name"))
  }

  @Test fun sameSlotMatchesRpIdUserHandleAndBinding() {
    val webA = StoredPasskey(
      id = "1", rpId = "example.com", rpName = null, userName = "alice", userDisplayName = null,
      userHandle = "dXNlcg", credentialId = "Y3JlZDE", createdAt = 1L, origin = "https://example.com",
    )
    val webASameSlot = webA.copy(id = "2", rpId = "Example.COM", userHandle = "dXNlcg==", origin = "https://Example.com", credentialId = "Y3JlZDI")
    assertTrue(PasskeyPolicy.sameSlot(webA, webASameSlot))

    // Different origin, userHandle, or rpId do not collide.
    assertFalse(PasskeyPolicy.sameSlot(webA, webA.copy(id = "3", origin = "https://sub.example.com")))
    assertFalse(PasskeyPolicy.sameSlot(webA, webA.copy(id = "4", userHandle = "b3RoZXI")))
    assertFalse(PasskeyPolicy.sameSlot(webA, webA.copy(id = "5", rpId = "other.com")))

    val appA = StoredPasskey(
      id = "6", rpId = "example.com", rpName = null, userName = "alice", userDisplayName = null,
      userHandle = "dXNlcg", credentialId = "Y3JlZDM", createdAt = 1L, appPackage = "com.example", appCertSha256 = certA,
    )
    assertTrue(PasskeyPolicy.sameSlot(appA, appA.copy(id = "7", rpId = "Example.COM", userHandle = "dXNlcg==", credentialId = "Y3JlZDQ")))
    assertFalse(PasskeyPolicy.sameSlot(appA, appA.copy(id = "8", appPackage = "com.other")))
    assertFalse(PasskeyPolicy.sameSlot(appA, appA.copy(id = "9", appCertSha256 = certB)))
    assertFalse(PasskeyPolicy.sameSlot(appA, webA))
    assertFalse(PasskeyPolicy.sameSlot(passkey(), passkey()))
  }
}
