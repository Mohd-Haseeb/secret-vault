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
    store.saveCaptured("new4", "Instagram", null, "com.instagram.android", "me", "pw4")
    assertEquals(listOf("com.instagram.android"), store.listMeta().first { it.id == "new4" }.websites)
  }

  @Test fun pendingSaveKeepsItsTargetId() {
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
}
