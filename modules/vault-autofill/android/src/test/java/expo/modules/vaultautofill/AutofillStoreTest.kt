package expo.modules.vaultautofill

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.ProviderException
import java.util.Base64
import javax.crypto.AEADBadTagException

/** In-memory SharedPreferences; [failCommits] makes every commit report failure without writing. */
private class MemPrefs : SharedPreferences {
  val map = LinkedHashMap<String, Any?>()
  var failCommits = false
  /** After this many successful commits exactly one commit fails (-1: off). */
  var failOnceAfter = -1

  override fun getAll(): MutableMap<String, *> = LinkedHashMap(map)
  override fun getString(key: String, defValue: String?) = map[key] as? String ?: defValue
  override fun getStringSet(key: String, defValues: MutableSet<String>?) = defValues
  override fun getInt(key: String, defValue: Int) = map[key] as? Int ?: defValue
  override fun getLong(key: String, defValue: Long) = map[key] as? Long ?: defValue
  override fun getFloat(key: String, defValue: Float) = map[key] as? Float ?: defValue
  override fun getBoolean(key: String, defValue: Boolean) = map[key] as? Boolean ?: defValue
  override fun contains(key: String) = map.containsKey(key)
  override fun edit(): SharedPreferences.Editor = Ed()
  override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
  override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

  inner class Ed : SharedPreferences.Editor {
    private val puts = LinkedHashMap<String, Any?>()
    private val removes = HashSet<String>()
    private var clear = false
    override fun putString(key: String, value: String?) = apply { puts[key] = value }
    override fun putStringSet(key: String, values: MutableSet<String>?) = apply { puts[key] = values }
    override fun putInt(key: String, value: Int) = apply { puts[key] = value }
    override fun putLong(key: String, value: Long) = apply { puts[key] = value }
    override fun putFloat(key: String, value: Float) = apply { puts[key] = value }
    override fun putBoolean(key: String, value: Boolean) = apply { puts[key] = value }
    override fun remove(key: String) = apply { removes += key }
    override fun clear() = apply { clear = true }
    override fun commit(): Boolean {
      if (failCommits) return false
      if (failOnceAfter == 0) { failOnceAfter = -1; return false }
      if (failOnceAfter > 0) failOnceAfter--
      if (clear) map.clear()
      removes.forEach { map.remove(it) }
      map.putAll(puts)
      return true
    }
    override fun apply() {
      commit()
    }
  }
}

/** Reversible "cipher" with an integrity check, so tests can corrupt blobs and fake Keystore failures. */
private class FakeCipher : BlobCipher {
  var transientFailure = false
  var keyLost = false
  var deletes = 0

  override fun encrypt(plain: ByteArray): String {
    if (transientFailure) throw ProviderException("Keystore busy")
    val body = Base64.getEncoder().encodeToString(plain)
    return "$body.${body.hashCode()}"
  }

  override fun decrypt(encoded: String): ByteArray {
    val dot = encoded.lastIndexOf('.')
    if (dot < 0) throw CorruptBlobException("malformed")
    if (transientFailure) throw ProviderException("Keystore busy")
    if (keyLost) throw KeyLostException("gone")
    val body = encoded.substring(0, dot)
    if (body.hashCode().toString() != encoded.substring(dot + 1)) throw AEADBadTagException("tag")
    return Base64.getDecoder().decode(body)
  }

  override fun deleteKey() {
    deletes++
    keyLost = false
  }
}

class AutofillStoreTest {
  private val prefs = MemPrefs()
  private val plain = MemPrefs()
  private val cipher = FakeCipher()
  private val store = AutofillStore(prefs, plain, cipher)

  private fun login(id: String, site: String = "$id.com") =
    CredentialInput(id, "Label $id", "user-$id", "pw-$id", listOf(site), totp = null)

  private fun passkey(id: String, synced: Boolean) = StoredPasskey(
    id = id, rpId = "example.com", rpName = null, userName = "u", userDisplayName = null,
    userHandle = "aGFuZGxl", credentialId = "Y3JlZA", createdAt = 1L, synced = synced,
  )

  private fun pending(id: String) = PendingSave(id, "user", "secret-$id", "site.com", null, "site.com", 5L)

  private fun seed() {
    store.replaceAll(listOf(login("a"), login("b")))
    store.addPasskey(passkey("pk1", synced = false), byteArrayOf(1, 2, 3))
    store.addPendingSave(pending("p1"))
  }

  private fun tamper(key: String) {
    prefs.map[key] = (prefs.map[key] as String).replaceFirst(Regex("^."), "Z") + "x"
  }

  @Test fun codeOnlyLoginIsStoredWithoutPassword() {
    store.replaceAll(
      listOf(login("a"), CredentialInput("c", "Code only", "me", "", listOf("c.com"), "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP")),
    )
    val byId = store.listMeta().associateBy { it.id }
    assertTrue(byId.getValue("a").hasPassword)
    assertFalse(byId.getValue("c").hasPassword)
    assertTrue(byId.getValue("c").hasTotp)
    // Survives a fresh read of the encrypted index (not just the cache).
    val fresh = AutofillStore(prefs, plain, cipher)
    assertFalse(fresh.listMeta().first { it.id == "c" }.hasPassword)
  }

  @Test fun capturedLoginIsSavedInPlaceOrUpdatesTheMatchingLogin() {
    store.replaceAll(
      listOf(
        CredentialInput("a", "GitHub", "me", "old", listOf("github.com"), "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP"),
        CredentialInput("c", "Code only", "me", "", listOf("code.com")),
      ),
    )
    // Same site + username: the password changes, label and 2FA stay, no new login.
    assertEquals(Pair("a", true), store.saveCaptured("new1", "Github.com", "github.com", null, "me", "new"))
    val a = store.getCredential("a")!!
    assertEquals("new", String(a.password))
    assertEquals("GitHub", a.meta.label)
    assertNotNull(a.totp)
    // A code-only login gains its password.
    assertEquals(Pair("c", true), store.saveCaptured("new2", "Code.com", "code.com", null, "me", "pw"))
    assertTrue(store.listMeta().first { it.id == "c" }.hasPassword)
    // Different username: a new login under the given id, fillable at once.
    assertEquals(Pair("new3", false), store.saveCaptured("new3", "Github.com", "github.com", null, "other", "pw3"))
    val fresh = AutofillStore(prefs, plain, cipher)
    val added = fresh.getCredential("new3")!!
    assertEquals(listOf("github.com"), added.meta.websites)
    assertEquals("other", added.meta.username)
    assertEquals("pw3", String(added.password))
    // A native app login is stored under its package.
    store.saveCaptured("new4", "Instagram", null, "com.instagram.android", "me", "pw4", listOf(CERT))
    assertEquals(listOf("com.instagram.android"), store.listMeta().first { it.id == "new4" }.websites)
  }

  private val CERT = "A".repeat(43)

  @Test fun appCaptureStoresCertsSoThePackageIsAnAppEvenWithAnOddName() {
    store.replaceAll(emptyList())
    // "dev." is not a reverse-DNS prefix: without certs this would classify as a web domain.
    assertEquals(Pair("n1", false), store.saveCaptured("n1", "App", null, "Dev.Foo.App", "me", "pw", listOf(CERT)))
    val m = store.listMeta().single()
    assertEquals(mapOf("dev.foo.app" to listOf(CERT)), m.appCerts)
    assertTrue(CredentialMatcher.matches(m, null, "dev.foo.app"))
    assertFalse(CredentialMatcher.matches(m, "dev.foo.app", null))
    // A second capture from the app updates it rather than duplicating.
    assertEquals(Pair("n1", true), store.saveCaptured("n2", "App", null, "dev.foo.app", "me", "pw2", listOf(CERT)))
    assertEquals(1, store.listMeta().size)
  }

  @Test fun appCaptureWithoutCertsOrWithoutAnySiteIsNotSaved() {
    store.replaceAll(emptyList())
    assertNull(store.saveCaptured("n1", "App", null, "com.foo", "me", "pw"))
    assertNull(store.saveCaptured("n1", "App", null, "com.foo", "me", "pw", listOf("short")))
    assertNull(store.saveCaptured("n1", "x", null, null, "me", "pw", listOf(CERT)))
    assertNull(store.saveCaptured("n1", "x", " ", "", "me", "pw", listOf(CERT)))
    assertTrue(store.listMeta().isEmpty())
  }

  @Test fun nothingIsCapturedWhileOff() {
    assertNull(store.saveCaptured("n1", "Site", "site.com", null, "me", "pw"))
    assertFalse(store.addPendingSave(pending("p1")))
    assertFalse(store.addSaveExclusion("example.com"))
    assertTrue(store.getPendingSaves().isEmpty())
    assertTrue(store.saveExclusions().isEmpty())
  }

  @Test fun addPendingSaveReportsFailure() {
    store.replaceAll(emptyList())
    assertTrue(store.addPendingSave(pending("p1")))
    prefs.failCommits = true
    assertFalse(store.addPendingSave(pending("p2")))
  }

  @Test fun pendingSaveKeepsAppCerts() {
    store.replaceAll(emptyList())
    store.addPendingSave(
      PendingSave("p1", "me", "pw", null, "dev.foo.app", "App", 1L, "secret_x", mapOf("dev.foo.app" to listOf(CERT))),
    )
    val saved = AutofillStore(prefs, plain, cipher).getPendingSaves().single()
    assertEquals(mapOf("dev.foo.app" to listOf(CERT)), saved.appCerts)
  }

  @Test fun pendingCapNeverEvictsOneTapSavesAndOnlyRefusesAtTheHardCap() {
    store.replaceAll(emptyList())
    // One-tap saves may exceed the soft cap; a review capture is still accepted (never lost).
    for (i in 1..20) {
      assertTrue(store.addPendingSave(PendingSave("t$i", "u$i", "pw$i", "s.com", null, "s", i.toLong(), "secret_$i")))
    }
    assertTrue(store.addPendingSave(PendingSave("r1", "u", "pw", "s.com", null, "s", 99L)))
    assertEquals(21, store.getPendingSaves().size)
    assertEquals("t1", store.getPendingSaves().first().id)
    // Fill to the hard cap with one-tap saves; then everything is refused, nothing evicted.
    for (i in 21..100) {
      assertTrue(store.addPendingSave(PendingSave("t$i", "u$i", "pw$i", "s.com", null, "s", i.toLong(), "secret_$i")))
    }
    val before = store.getPendingSaves().map { it.id }
    assertFalse(store.addPendingSave(PendingSave("x", "ux", "pwx", "s.com", null, "s", 500L)))
    assertFalse(store.addPendingSave(PendingSave("y", "uy", "pwy", "s.com", null, "s", 501L, "secret_y")))
    assertEquals(before, store.getPendingSaves().map { it.id })
    assertTrue(before.size <= AutofillStore.MAX_PENDING_HARD)
  }

  @Test fun oneTapSavePendingIsWrittenFirstAndKeepsAppCerts() {
    store.replaceAll(emptyList())
    assertEquals(
      AutofillStore.Capture.SAVED,
      store.saveCapturedWithPending("n1", "p1", "App", null, "dev.foo.app", "me", "pw", listOf(CERT), "App"),
    )
    val p = store.getPendingSaves().single()
    assertEquals("p1", p.id)
    assertEquals("n1", p.targetId)
    assertEquals(mapOf("dev.foo.app" to listOf(CERT)), p.appCerts)
    assertEquals(1, store.listMeta().size)
    // An update targets the existing credential.
    assertEquals(
      AutofillStore.Capture.UPDATED,
      store.saveCapturedWithPending("n2", "p2", "App", null, "dev.foo.app", "me", "pw2", listOf(CERT), "App"),
    )
    assertEquals("n1", store.getPendingSaves().first { it.id == "p2" }.targetId)
  }

  @Test fun failedPendingWriteMeansNoNativeCredentialAndNoSuccess() {
    store.replaceAll(emptyList())
    prefs.failCommits = true
    assertEquals(
      AutofillStore.Capture.FAILED,
      store.saveCapturedWithPending("n1", "p1", "Site", "site.com", null, "me", "pw", null, "site.com"),
    )
    prefs.failCommits = false
    assertTrue(store.listMeta().isEmpty())
    assertTrue(store.getPendingSaves().isEmpty())
  }

  @Test fun failedNativeWriteTurnsThePendingSaveIntoAReviewOne() {
    store.replaceAll(emptyList())
    // Pending write succeeds, the credential write fails: the commit counter lets the first pass.
    prefs.failOnceAfter = 1
    val r = store.saveCapturedWithPending("n1", "p1", "Site", "site.com", null, "me", "pw", null, "site.com")
    assertEquals(AutofillStore.Capture.REVIEW, r)
    val p = store.getPendingSaves().single()
    assertEquals("p1", p.id)
    assertNull(p.targetId)
    assertTrue(store.listMeta().isEmpty())
  }

  @Test fun appCaptureWithoutCertsGoesToReviewAndTurnedOffIsSilent() {
    store.replaceAll(emptyList())
    assertEquals(
      AutofillStore.Capture.REVIEW,
      store.saveCapturedWithPending("n1", "p1", "App", null, "com.foo", "me", "pw", null, "App"),
    )
    assertNull(store.getPendingSaves().single().targetId)
    store.clear()
    assertEquals(
      AutofillStore.Capture.DISABLED,
      store.saveCapturedWithPending("n2", "p2", "Site", "site.com", null, "me", "pw", null, "site.com"),
    )
  }

  @Test fun listPendingSavesHasNoPasswordsAndPasswordsReadByIdAndFailuresThrow() {
    store.replaceAll(emptyList())
    store.addPendingSave(PendingSave("p1", "me", "secret-pw", "s.com", null, "s", 1L, "secret_1", mapOf("a.b.c" to listOf(CERT))))
    val l = store.listPendingSaves().single()
    assertEquals("", l.password)
    assertEquals("secret_1", l.targetId)
    assertEquals(mapOf("a.b.c" to listOf(CERT)), l.appCerts)
    assertEquals("secret-pw", store.getPendingSavePassword("p1"))
    assertNull(store.getPendingSavePassword("nope"))
    // A transient Keystore error is a rejection, not "empty".
    cipher.transientFailure = true
    val flaky = store
    assertThrows(Exception::class.java) { flaky.listPendingSaves() }
    assertThrows(Exception::class.java) { flaky.getPendingSavePassword("p1") }
  }

  @Test fun pendingCapEvictsOnlyReviewSaves() {
    store.replaceAll(emptyList())
    store.addPendingSave(PendingSave("t1", "u", "pw", "s.com", null, "s", 1L, "secret_1"))
    for (i in 2..20) assertTrue(store.addPendingSave(PendingSave("r$i", "u$i", "pw$i", "s.com", null, "s", i.toLong())))
    assertTrue(store.addPendingSave(PendingSave("r21", "u21", "pw21", "s.com", null, "s", 21L)))
    val ids = store.getPendingSaves().map { it.id }
    assertEquals(20, ids.size)
    assertTrue("t1" in ids)
    assertFalse("r2" in ids)
  }

  @Test fun hostsLoseTheirPortForMatchingAndExclusions() {
    assertEquals("example.com", CredentialMatcher.normalizeHost("Example.com:8443"))
    assertEquals("example.com", CredentialMatcher.normalizeHost("www.example.com:80"))
    assertEquals("[::1]", CredentialMatcher.normalizeHost("[::1]:8080"))
    assertEquals("::1", CredentialMatcher.normalizeHost("::1"))
    assertTrue(CredentialMatcher.matches(listOf("example.com"), "example.com:8443", null))
    store.replaceAll(emptyList())
    assertTrue(store.addSaveExclusion("example.com:8443", null))
    assertEquals(listOf("web:example.com"), store.saveExclusions())
    assertTrue(store.isSaveExcluded("example.com:3000", null))
  }

  @Test fun pendingSaveKeepsItsTargetId() {
    store.replaceAll(emptyList())
    store.addPendingSave(PendingSave("p1", "me", "pw", "github.com", null, "github.com", 1L, targetId = "secret_x"))
    store.addPendingSave(PendingSave("p2", "me", "pw2", null, "com.app", "App", 2L))
    val saves = AutofillStore(prefs, plain, cipher).getPendingSaves()
    assertEquals(listOf("secret_x", null), saves.map { it.targetId })
  }

  @Test fun enabledDefaultsToOffAndReplaceAllTurnsItOn() {
    assertFalse(store.isEnabled())
    store.replaceAll(listOf(login("a")))
    assertTrue(store.isEnabled())
  }

  @Test fun oneBadPasswordBlobDropsOnlyThatLogin() {
    seed()
    tamper("pw.a")
    assertNull(store.getCredential("a"))
    assertEquals(listOf("b"), store.listMeta().map { it.id })
    assertEquals("pw-b", String(store.getCredential("b")!!.password))
    assertEquals(1, store.unsyncedPasskeys().size)
    assertEquals(1, store.getPendingSaves().size)
    assertTrue(store.needsResync())
    assertEquals(0, cipher.deletes)
  }

  @Test fun corruptCredentialIndexKeepsPasskeysAndPendingSaves() {
    seed()
    tamper("index")
    assertTrue(store.listMeta().isEmpty())
    assertFalse(prefs.map.keys.any { it.startsWith("pw.") })
    val unsynced = store.unsyncedPasskeys()
    assertEquals(listOf("pk1"), unsynced.map { it.meta.id })
    assertEquals(listOf<Byte>(1, 2, 3), unsynced[0].pkcs8.toList())
    assertEquals(listOf("p1"), store.getPendingSaves().map { it.id })
    assertTrue(store.needsResync())
    assertEquals(0, cipher.deletes)
    // The app re-mirrors; that clears the flag.
    store.replaceAll(listOf(login("a")))
    assertFalse(store.needsResync())
    assertNotNull(store.getCredential("a"))
  }

  @Test fun corruptPasskeyIndexKeepsLogins() {
    seed()
    tamper("passkey_index")
    assertTrue(store.listPasskeys().isEmpty())
    assertEquals(listOf("a", "b"), store.listMeta().map { it.id })
    assertEquals(1, store.getPendingSaves().size)
  }

  @Test fun transientKeystoreErrorDropsNothing() {
    seed()
    val before = HashMap(prefs.map)
    cipher.transientFailure = true
    // Force a real decrypt instead of the in-memory caches.
    val fresh = AutofillStore(prefs, plain, cipher)
    assertTrue(fresh.listMeta().isEmpty())
    assertNull(fresh.getCredential("a"))
    assertThrows(ProviderException::class.java) { fresh.unsyncedPasskeys() }
    assertTrue(fresh.getPendingSaves().isEmpty())
    assertEquals(before, prefs.map)
    assertEquals(0, cipher.deletes)
    assertFalse(fresh.needsResync())

    cipher.transientFailure = false
    assertEquals(listOf("pk1"), fresh.unsyncedPasskeys().map { it.meta.id })
  }

  @Test fun lostKeyResetsEverythingAndAsksForResync() {
    seed()
    cipher.keyLost = true
    val fresh = AutofillStore(prefs, plain, cipher)
    assertTrue(fresh.listMeta().isEmpty())
    assertTrue(prefs.map.isEmpty())
    assertEquals(1, cipher.deletes)
    assertTrue(fresh.needsResync())
    assertTrue(fresh.unsyncedPasskeys().isEmpty())
  }

  @Test fun clearReportsAFailedWipeAndKeepsTheSwitchOn() {
    seed()
    prefs.failCommits = true
    assertThrows(IllegalStateException::class.java) { store.clear() }
    assertTrue(store.isEnabled())
    prefs.failCommits = false
    store.clear()
    assertFalse(store.isEnabled())
    assertTrue(prefs.map.isEmpty())
    assertTrue(store.listMeta().isEmpty())
  }

  @Test fun failedWritesThrow() {
    prefs.failCommits = true
    assertThrows(IllegalStateException::class.java) { store.upsert(login("a")) }
    assertThrows(IllegalStateException::class.java) { store.replaceAll(listOf(login("a"))) }
  }

  @Test fun rememberAppNeverWipes() {
    seed()
    tamper("index")
    assertFalse(store.rememberApp("a", "com.foo.app", listOf("A".repeat(43))))
    assertEquals(1, store.listPasskeys().size)
    assertEquals(1, store.getPendingSaves().size)
  }

  @Test fun storeKeyScopesDoNotOverlap() {
    val all = listOf("index", "pw.1", "totp.1", "passkey_index", "pk.1", "pending_index", "pending.1")
    assertEquals(listOf("index", "pw.1", "totp.1"), StoreKeys.credentialKeys(all))
    assertEquals(listOf("passkey_index", "pk.1"), StoreKeys.passkeyKeys(all))
    assertEquals(listOf("pending_index", "pending.1"), StoreKeys.pendingKeys(all))
  }

  // ---- never save for this site ----

  @Test fun saveExclusionsAddRemovePersistAndMatchSubdomains() {
    store.replaceAll(emptyList())
    assertTrue(store.addSaveExclusion("https-less.Example.com"))
    assertTrue(store.addSaveExclusion(null, "com.Foo.App"))
    assertTrue(store.addSaveExclusion("www.example.com")) // normalised duplicate of a new site
    assertEquals(listOf("web:https-less.example.com", "app:com.foo.app", "web:example.com"), store.saveExclusions())
    assertTrue(store.isSaveExcluded("login.example.com", null))
    assertTrue(store.isSaveExcluded("example.com", "com.other"))
    assertFalse(store.isSaveExcluded("notexample.com", null))
    assertTrue(store.isSaveExcluded(null, "com.foo.app"))
    assertFalse(store.isSaveExcluded(null, "example.com")) // an app id never matches a domain
    // Persisted and encrypted: a new instance reads it, the plain text is not in prefs.
    assertEquals(3, AutofillStore(prefs, plain, cipher).saveExclusions().size)
    assertTrue(store.removeSaveExclusion("web:example.com"))
    assertFalse(store.isSaveExcluded("login.example.com", null))
    assertTrue(store.removeSaveExclusion("app:com.foo.app"))
    assertTrue(store.removeSaveExclusion("https-less.example.com"))
    assertTrue(store.saveExclusions().isEmpty())
    assertFalse(prefs.map.containsKey("save_exclusions"))
  }

  @Test fun corruptExclusionListDropsOnlyTheList() {
    seed()
    store.addSaveExclusion("example.com")
    tamper("save_exclusions")
    val fresh = AutofillStore(prefs, plain, cipher)
    assertTrue(fresh.saveExclusions().isEmpty())
    assertFalse(prefs.map.containsKey("save_exclusions"))
    assertEquals(listOf("a", "b"), fresh.listMeta().map { it.id })
    assertEquals(listOf("pk1"), fresh.unsyncedPasskeys().map { it.meta.id })
    assertEquals(1, fresh.getPendingSaves().size)
    assertEquals(0, cipher.deletes)
    assertFalse(fresh.needsResync())
  }

  @Test fun clearAndReplaceAllHandleExclusions() {
    seed()
    store.addSaveExclusion("example.com")
    store.replaceAll(listOf(login("a")))
    assertEquals(listOf("web:example.com"), store.saveExclusions())
    store.clear()
    assertTrue(store.saveExclusions().isEmpty())
  }

  @Test fun invalidExclusionsAreRejected() {
    store.replaceAll(emptyList())
    assertFalse(store.addSaveExclusion("  "))
    assertFalse(store.addSaveExclusion(null, null))
    assertFalse(store.isSaveExcluded(null, null))
  }

  // ---- passkey replacement on re-registration ----

  @Test fun reRegisteringWebPasskeyReplacesMatchingSlotAtomically() {
    val oldPk = StoredPasskey(
      id = "pk-old", rpId = "example.com", rpName = "Example", userName = "alice", userDisplayName = "Alice",
      userHandle = "dXNlcg", credentialId = "Y3JlZDE", createdAt = 10L, origin = "https://example.com", synced = true,
    )
    val newPk = StoredPasskey(
      id = "pk-new", rpId = "Example.COM", rpName = "Example", userName = "alice2", userDisplayName = "Alice 2",
      userHandle = "dXNlcg==", credentialId = "Y3JlZDI", createdAt = 20L, origin = "https://Example.com", synced = false,
    )
    store.addPasskey(oldPk, byteArrayOf(1, 2, 3))
    store.addPasskey(newPk, byteArrayOf(4, 5, 6))

    val fresh = AutofillStore(prefs, plain, cipher)
    assertEquals(listOf("pk-new"), fresh.listPasskeys().map { it.id })
    assertEquals(listOf<Byte>(4, 5, 6), fresh.getPasskeyPrivateKey("pk-new")!!.toList())
    assertNull(fresh.getPasskeyPrivateKey("pk-old"))
    assertFalse(prefs.map.containsKey("pk.pk-old"))
  }

  @Test fun reRegisteringAppPasskeyReplacesOnlySamePackageCertUserHandleAndRpId() {
    val appA = StoredPasskey(
      id = "app-old", rpId = "example.com", rpName = null, userName = "alice", userDisplayName = null,
      userHandle = "dXNlcg", credentialId = "Y3JlZDE", createdAt = 10L,
      appPackage = "com.example", appCertSha256 = CERT, synced = true,
    )
    val appAReplaced = appA.copy(id = "app-new", credentialId = "Y3JlZDI", createdAt = 20L, synced = false)
    val diffUser = appA.copy(id = "diff-user", userHandle = "b3RoZXI", credentialId = "Y3JlZDM")
    val diffRp = appA.copy(id = "diff-rp", rpId = "other.com", credentialId = "Y3JlZDQ")
    val webSameUser = StoredPasskey(
      id = "web-same", rpId = "example.com", rpName = null, userName = "alice", userDisplayName = null,
      userHandle = "dXNlcg", credentialId = "Y3JlZDU", createdAt = 15L, origin = "https://example.com", synced = true,
    )
    val diffCert = appA.copy(id = "diff-cert", appCertSha256 = "B".repeat(43), credentialId = "Y3JlZDY")

    store.addPasskey(appA, byteArrayOf(1))
    store.addPasskey(diffUser, byteArrayOf(2))
    store.addPasskey(diffRp, byteArrayOf(3))
    store.addPasskey(webSameUser, byteArrayOf(4))
    store.addPasskey(diffCert, byteArrayOf(5))
    store.addPasskey(appAReplaced, byteArrayOf(6))

    val ids = store.listPasskeys().map { it.id }.toSet()
    assertEquals(setOf("diff-user", "diff-rp", "web-same", "diff-cert", "app-new"), ids)
    assertFalse(prefs.map.containsKey("pk.app-old"))
    assertEquals(listOf<Byte>(6), store.getPasskeyPrivateKey("app-new")!!.toList())
  }

  @Test fun passkeyReplacementPreservesOldPasskeyWhenCommitFails() {
    val oldPk = StoredPasskey(
      id = "pk-old", rpId = "example.com", rpName = null, userName = "alice", userDisplayName = null,
      userHandle = "dXNlcg", credentialId = "Y3JlZDE", createdAt = 10L, origin = "https://example.com", synced = true,
    )
    val newPk = oldPk.copy(id = "pk-new", credentialId = "Y3JlZDI", createdAt = 20L, synced = false)
    store.addPasskey(oldPk, byteArrayOf(1, 2, 3))

    prefs.failCommits = true
    assertThrows(IllegalStateException::class.java) { store.addPasskey(newPk, byteArrayOf(4, 5, 6)) }
    prefs.failCommits = false

    assertEquals(listOf("pk-old"), store.listPasskeys().map { it.id })
    assertEquals(listOf<Byte>(1, 2, 3), store.getPasskeyPrivateKey("pk-old")!!.toList())
    assertFalse(prefs.map.containsKey("pk.pk-new"))

    // If the index + new key commit succeeds and only the old-blob cleanup fails, the new passkey still wins.
    prefs.failOnceAfter = 1
    store.addPasskey(newPk, byteArrayOf(4, 5, 6))
    assertEquals(listOf("pk-new"), store.listPasskeys().map { it.id })
    assertEquals(listOf<Byte>(4, 5, 6), store.getPasskeyPrivateKey("pk-new")!!.toList())
  }

  // ---- payment cards ----

  private fun card(id: String, number: String = "4111 1111 1111 1234", cvv: String = "987", revision: String = "r1") =
    CardInput(id, "Card $id", number, "A Holder", "08/27", cvv, revision)

  private fun enabled() = store.setEnabled(true)

  @Test
  fun cardsKeepOnlyTheLastFourInTheIndex() {
    enabled()
    store.replaceCards(listOf(card("c1"), card("c2", number = "5500-0000-0000-0004", cvv = "")))
    val metas = store.listCards()
    assertEquals(listOf("1234", "0004"), metas.map { it.last4 })
    assertEquals(listOf(true, false), metas.map { it.hasCvv })
    assertEquals("A Holder", metas[0].holder)
    // The index never holds the number or code.
    val index = String(cipher.decrypt(prefs.map["card_index"] as String), Charsets.UTF_8)
    assertFalse(index.contains("411111") || index.contains("987"))
    val secret = store.getCardSecret("c1")!!
    assertEquals("4111111111111234", String(secret.number))
    assertEquals("987", String(secret.cvv!!))
    assertNull(store.getCardSecret("c2")!!.cvv)
  }

  @Test
  fun listingCardsDecryptsNoNumber() {
    enabled()
    store.replaceCards(listOf(card("c1")))
    // A damaged number blob isn't noticed until a fill asks for it.
    prefs.map["card.c1"] = "damaged"
    assertEquals(listOf("c1"), AutofillStore(prefs, plain, cipher).listCards().map { it.id })
  }

  @Test
  fun aDamagedCardBlobDropsOnlyThatCard() {
    enabled()
    store.upsert(login("a"))
    store.replaceCards(listOf(card("c1"), card("c2")))
    prefs.map["card.c1"] = "damaged"
    assertNull(store.getCardSecret("c1"))
    assertEquals(listOf("c2"), store.listCards().map { it.id })
    assertFalse(prefs.contains("card.c1"))
    assertEquals(listOf("a"), store.listMeta().map { it.id })
    assertTrue(store.needsResync())
  }

  @Test
  fun aDamagedCardIndexDropsOnlyCards() {
    enabled()
    store.upsert(login("a"))
    store.replaceCards(listOf(card("c1")))
    prefs.map["card_index"] = "damaged"
    val fresh = AutofillStore(prefs, plain, cipher)
    assertTrue(fresh.listCards().isEmpty())
    assertFalse(prefs.contains("card.c1"))
    assertEquals(listOf("a"), fresh.listMeta().map { it.id })
  }

  @Test
  fun unreadableCardsAreNotReportedAsNoneToTheApp() {
    enabled()
    store.replaceCards(listOf(card("c1")))
    cipher.transientFailure = true
    val fresh = AutofillStore(prefs, plain, cipher)
    assertTrue(fresh.listCards().isEmpty())
    assertThrows(ProviderException::class.java) { fresh.listCardsStrict() }
    assertTrue(prefs.contains("card.c1"))
  }

  @Test
  fun upsertAndRemoveKeepOtherCards() {
    enabled()
    store.replaceCards(listOf(card("c1"), card("c2")))
    store.upsertCard(card("c1", number = "4000000000009999", revision = "r2"))
    assertEquals("9999", store.listCards().first { it.id == "c1" }.last4)
    assertEquals("r2", store.listCards().first { it.id == "c1" }.revision)
    store.removeCard("c1")
    assertEquals(listOf("c2"), store.listCards().map { it.id })
    assertFalse(prefs.contains("card.c1"))
    // A card without a number is not kept.
    store.upsertCard(card("c2", number = " "))
    assertTrue(store.listCards().isEmpty())
  }

  @Test
  fun nothingIsStoredWhileAutofillIsOff() {
    store.upsertCard(card("c1"))
    assertThrows(IllegalStateException::class.java) { store.replaceCards(listOf(card("c1"))) }
    assertTrue(prefs.map.keys.none { it.startsWith("card") })
  }

  @Test
  fun cardWipeLeavesLoginsAndFailsLoudly() {
    enabled()
    store.upsert(login("a"))
    store.replaceCards(listOf(card("c1")))
    prefs.failCommits = true
    assertThrows(IllegalStateException::class.java) { store.clearCards() }
    prefs.failCommits = false
    store.clearCards()
    assertTrue(prefs.map.keys.none { it.startsWith("card") })
    assertEquals(listOf("a"), store.listMeta().map { it.id })
  }

  @Test
  fun turningAutofillOffWipesCards() {
    enabled()
    store.replaceCards(listOf(card("c1")))
    store.clear()
    assertTrue(prefs.map.isEmpty())
    assertTrue(store.listCards().isEmpty())
  }
}
