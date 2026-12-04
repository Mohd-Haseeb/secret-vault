package expo.modules.vaultautofill

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import javax.crypto.AEADBadTagException

data class StoredMeta(
  val id: String,
  val label: String,
  val username: String,
  val websites: List<String>,
  /** True when an encrypted TOTP entry exists. Lets matching know without decrypting anything. */
  val hasTotp: Boolean = false,
  /** Lowercase package -> base64url SHA-256 signing certs the app must present to be filled. */
  val appCerts: Map<String, List<String>> = emptyMap(),
  /**
   * False for a "code-only" login (saved for its 2FA code; the password is kept elsewhere):
   * offered for 2FA fills, never for password fills. Missing in older data: true.
   */
  val hasPassword: Boolean = true,
)

/** "Remember this app" accepted natively; JS copies it into the entry's metadata. */
data class VerifiedAppEvent(val id: String, val packageName: String, val certs: List<String>, val at: Long)

data class StoredCredential(val meta: StoredMeta, val password: CharArray, val totp: CharArray? = null)

data class PendingSave(
  val id: String,
  val username: String,
  val password: String,
  val webDomain: String?,
  val packageName: String?,
  val displayName: String,
  val createdAt: Long,
  /**
   * Credential this capture was already saved to natively ([AutofillStore.saveCaptured]), so
   * JS copies it into the vault under that id without asking. Null: the user reviews it in
   * the app (older captures, embedded WebViews).
   */
  val targetId: String? = null,
)

data class UsageEvent(val id: String, val at: Long)

/**
 * Encrypted native store for autofill. Metadata index and passwords are encrypted
 * separately with a non-exportable Keystore AES-GCM key, so matching never decrypts passwords.
 *
 * Corruption is handled per blob, and only on proof:
 * - a damaged password/TOTP blob drops that entry only;
 * - a damaged credential index drops the credential index and its password/TOTP blobs, never
 *   passkeys or pending saves;
 * - a damaged passkey index drops passkeys only; a damaged pending index drops pending saves only;
 * - everything (and the key) goes only when the key itself is proven gone or unusable, at which
 *   point nothing encrypted with it can be read anyway.
 * Transient Keystore errors drop nothing. Whenever logins are dropped, [needsResync] turns true
 * so the app can re-mirror them from the vault.
 */
class AutofillStore internal constructor(
  private val prefs: SharedPreferences,
  /** Non-secret toggles and opaque usage events; deliberately survives the encrypted store being wiped. */
  private val plain: SharedPreferences,
  private val cipher: BlobCipher,
) {
  private val lock = Any()

  companion object {
    private const val PREFS = "secret_vault_autofill"
    private const val KEY_INDEX = "index"
    private const val PW_PREFIX = "pw."
    private const val TOTP_PREFIX = "totp."
    private const val PENDING_PREFIX = "pending."
    private const val KEY_PENDING_INDEX = "pending_index"
    private const val MAX_PENDING = 20
    private const val KEY_PASSKEYS = "passkey_index"
    private const val PK_PREFIX = "pk."

    private const val PLAIN_PREFS = "secret_vault_autofill_plain"
    private const val OPT_COPY_TOTP = "opt_copy_totp"
    private const val OPT_OFFER_SAVE = "opt_offer_save"
    private const val OPT_ENABLED = "opt_enabled"
    private const val KEY_USAGE = "usage"
    private const val MAX_USAGE = 200
    private const val KEY_VERIFIED = "verified_apps"
    private const val MAX_VERIFIED = 200
    private const val KEY_RESYNC = "needs_resync"

    @Volatile private var instance: AutofillStore? = null

    fun get(context: Context): AutofillStore =
      instance ?: synchronized(this) {
        instance ?: context.applicationContext.let { app ->
          AutofillStore(
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE),
            app.getSharedPreferences(PLAIN_PREFS, Context.MODE_PRIVATE),
            KeystoreBlobCipher(),
          )
        }.also { instance = it }
      }
  }

  /**
   * Decrypted metadata index (labels, usernames, websites; never passwords), so
   * each fill request matches without a Keystore decrypt. Dropped on every
   * index write and on wipe.
   */
  @Volatile private var cachedIndex: List<StoredMeta>? = null

  /** Decrypted passkey metadata (never private keys). Dropped on every passkey write and on wipe. */
  @Volatile private var cachedPasskeys: List<StoredPasskey>? = null

  // ---- crypto + corruption handling ----

  /** Proof that this one blob (or the JSON inside it) is damaged. */
  private fun isBlobCorrupt(e: Throwable): Boolean =
    e is AEADBadTagException || e is CorruptBlobException || e is JSONException

  private sealed class Opened<out T> {
    class Ok<T>(val value: T) : Opened<T>()
    object Corrupt : Opened<Nothing>()
    /** The key is gone; the store has already been reset. */
    object KeyLost : Opened<Nothing>()
  }

  /**
   * Decrypts and parses one blob. The decrypted bytes are wiped after [parse], so it
   * must copy whatever it keeps. Transient errors throw and change nothing.
   */
  private fun <T> open(enc: String, parse: (ByteArray) -> T): Opened<T> = try {
    val bytes = cipher.decrypt(enc)
    try {
      Opened.Ok(parse(bytes))
    } finally {
      bytes.fill(0)
    }
  } catch (e: KeyLostException) {
    keyLostLocked()
    Opened.KeyLost
  } catch (e: Exception) {
    if (isBlobCorrupt(e)) Opened.Corrupt else throw e
  }

  private fun encrypt(plain: ByteArray): String = try {
    cipher.encrypt(plain)
  } catch (e: KeyLostException) {
    keyLostLocked()
    throw e
  }

  private fun clearCaches() {
    cachedIndex = null
    cachedPasskeys = null
  }

  /**
   * The key is proven gone: every blob is unreadable for good (natively created passkeys
   * included, so there is nothing left to sync). Drop them and the key so a fresh key can
   * be made; the app re-mirrors logins and passkeys from the vault.
   */
  private fun keyLostLocked() {
    prefs.edit().clear().commit()
    clearCaches()
    try {
      cipher.deleteKey()
    } catch (_: Exception) {
    }
    markResyncNeeded()
  }

  private fun markResyncNeeded() {
    plain.edit().putBoolean(KEY_RESYNC, true).commit()
  }

  // ---- credential index ----

  private fun parseIndex(bytes: ByteArray): List<StoredMeta> {
    val arr = JSONArray(String(bytes, Charsets.UTF_8))
    return (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
      val w = o.optJSONArray("websites") ?: JSONArray()
      val certObj = o.optJSONObject("appCerts")
      val certs = LinkedHashMap<String, List<String>>()
      certObj?.keys()?.forEach { pkg ->
        val a = certObj.optJSONArray(pkg) ?: return@forEach
        val list = (0 until a.length()).mapNotNull { a.optString(it).takeIf { h -> CredentialMatcher.isCertHash(h) } }
        if (list.isNotEmpty()) certs[pkg] = list
      }
      StoredMeta(
        o.getString("id"),
        o.optString("label"),
        o.optString("username"),
        (0 until w.length()).map { w.getString(it) },
        o.optBoolean("hasTotp", false),
        certs,
        o.optBoolean("hasPassword", true),
      )
    }
  }

  /**
   * The credential index; empty when there is none or it was proven corrupt (then dropped).
   * Transient failures throw and leave the store alone.
   */
  private fun readIndex(): List<StoredMeta> {
    cachedIndex?.let { return it }
    val enc = prefs.getString(KEY_INDEX, null) ?: return emptyList()
    return when (val r = open(enc) { parseIndex(it) }) {
      is Opened.Ok -> r.value.also { cachedIndex = it }
      Opened.Corrupt -> {
        dropCredentialsLocked()
        emptyList()
      }
      Opened.KeyLost -> emptyList()
    }
  }

  private fun writeIndex(list: List<StoredMeta>, editor: SharedPreferences.Editor) {
    val arr = JSONArray()
    list.forEach { m ->
      arr.put(
        JSONObject()
          .put("id", m.id)
          .put("label", m.label)
          .put("username", m.username)
          .put("websites", JSONArray(m.websites))
          .put("hasTotp", m.hasTotp)
          .put("hasPassword", m.hasPassword)
          .put(
            "appCerts",
            JSONObject().also { c -> m.appCerts.forEach { (pkg, h) -> c.put(pkg, JSONArray(h)) } },
          ),
      )
    }
    editor.putString(KEY_INDEX, encrypt(arr.toString().toByteArray(Charsets.UTF_8)))
    cachedIndex = null
  }

  /**
   * Proof the credential index is corrupt: drop it and the password/TOTP blobs (meaningless
   * without it). Passkeys and pending saves are untouched.
   */
  private fun dropCredentialsLocked() {
    val ed = prefs.edit()
    StoreKeys.credentialKeys(prefs.all.keys).forEach { ed.remove(it) }
    ed.commit()
    cachedIndex = null
    markResyncNeeded()
  }

  /** Proof one login's password blob is corrupt: drop that login only. */
  private fun dropEntryLocked(id: String) {
    val ed = prefs.edit().remove(PW_PREFIX + id).remove(TOTP_PREFIX + id)
    try {
      writeIndex(readIndex().filter { it.id != id }, ed)
    } catch (_: Exception) {
      // Index rewrite failed (transient): the blobs still go, so the entry just can't fill.
    }
    ed.commit()
    cachedIndex = null
    markResyncNeeded()
  }

  private fun commitOrThrow(ed: SharedPreferences.Editor, what: String) {
    check(ed.commit()) { "Could not save $what" }
  }

  // ---- public API ----

  /** True after logins were dropped (corruption or a lost key): the app should mirror them again. */
  fun needsResync(): Boolean = plain.getBoolean(KEY_RESYNC, false)

  fun listMeta(): List<StoredMeta> = synchronized(lock) {
    try { readIndex() } catch (_: Exception) { emptyList() }
  }

  fun getCredential(id: String): StoredCredential? = synchronized(lock) {
    try {
      val meta = readIndex().firstOrNull { it.id == id } ?: return null
      val enc = prefs.getString(PW_PREFIX + id, null) ?: return null
      when (val r = open(enc) { String(it, Charsets.UTF_8).toCharArray() }) {
        is Opened.Ok -> StoredCredential(meta, r.value, if (meta.hasTotp) readTotpLocked(id) else null)
        Opened.Corrupt -> {
          dropEntryLocked(id)
          null
        }
        Opened.KeyLost -> null
      }
    } catch (_: Exception) {
      null
    }
  }

  /** Decrypts one TOTP URI; any failure means "no TOTP" (never crashes, never touches the password). */
  private fun readTotpLocked(id: String): CharArray? = try {
    val enc = prefs.getString(TOTP_PREFIX + id, null)
    if (enc == null) null else when (val r = open(enc) { String(it, Charsets.UTF_8).toCharArray() }) {
      is Opened.Ok -> r.value
      Opened.Corrupt -> {
        prefs.edit().remove(TOTP_PREFIX + id).commit()
        null
      }
      Opened.KeyLost -> null
    }
  } catch (_: Exception) {
    null
  }

  private fun putSecrets(ed: SharedPreferences.Editor, item: CredentialInput) {
    ed.putString(PW_PREFIX + item.id, encrypt(item.password.toByteArray(Charsets.UTF_8)))
    if (item.totp.isNullOrBlank()) ed.remove(TOTP_PREFIX + item.id)
    else ed.putString(TOTP_PREFIX + item.id, encrypt(item.totp.toByteArray(Charsets.UTF_8)))
  }

  fun replaceAll(items: List<CredentialInput>) = synchronized(lock) {
    val metas = items.distinctBy { it.id }
    val current = readIndex().associateBy { it.id }
    val ed = prefs.edit()
    prefs.all.keys.filter { it.startsWith(PW_PREFIX) || it.startsWith(TOTP_PREFIX) }.forEach { ed.remove(it) }
    metas.forEach { putSecrets(ed, it) }
    writeIndex(metas.map { item -> item.meta(current[item.id]?.appCerts ?: emptyMap()) }, ed)
    commitOrThrow(ed, "autofill logins")
    plain.edit().remove(KEY_RESYNC).commit()
    setEnabled(true)
    Unit
  }

  fun upsert(item: CredentialInput) = upsertMany(listOf(item))

  /** Adds or replaces several credentials with one index rewrite (backup import). */
  fun upsertMany(items: List<CredentialInput>) = synchronized(lock) {
    if (items.isEmpty()) return@synchronized Unit
    val incoming = items.distinctBy { it.id }
    val ids = incoming.map { it.id }.toSet()
    val current = readIndex()
    val byId = current.associateBy { it.id }
    val list = current.filter { it.id !in ids } + incoming.map { item ->
      item.meta(byId[item.id]?.appCerts ?: emptyMap())
    }
    val ed = prefs.edit()
    incoming.forEach { putSecrets(ed, it) }
    writeIndex(list, ed)
    commitOrThrow(ed, "autofill logins")
    Unit
  }

  fun remove(id: String) = synchronized(lock) {
    val list = readIndex().filter { it.id != id }
    val ed = prefs.edit().remove(PW_PREFIX + id).remove(TOTP_PREFIX + id)
    writeIndex(list, ed)
    commitOrThrow(ed, "autofill logins")
    Unit
  }

  /**
   * Wipes credentials, TOTP secrets, passkeys (including private keys), pending saves,
   * usage events and the key. Options stay. The JS vault must pull unsynced passkeys
   * ([unsyncedPasskeys]) BEFORE calling this, or natively created passkeys are lost.
   *
   * Throws when the wipe could not be written, with the enabled flag restored, so the app
   * keeps its Autofill switch on (AGENTS.md: if the wipe fails, the switch stays on).
   */
  fun clear() = synchronized(lock) {
    val wasEnabled = isEnabled()
    // Fail closed while wiping: nothing is offered from a half-wiped store.
    setEnabled(false)
    val wiped = prefs.edit().clear().commit()
    clearCaches()
    if (!wiped) {
      setEnabled(wasEnabled)
      throw IllegalStateException("Could not wipe the autofill store")
    }
    try {
      cipher.deleteKey()
    } catch (_: Exception) {
      // The data is gone; a leftover key encrypts nothing.
    }
    plain.edit().remove(KEY_USAGE).remove(KEY_VERIFIED).remove(KEY_RESYNC).commit()
    Unit
  }

  // ---- options (plain) ----

  fun copyTotpAfterFill(): Boolean = plain.getBoolean(OPT_COPY_TOTP, true)
  fun offerSave(): Boolean = plain.getBoolean(OPT_OFFER_SAVE, true)

  /**
   * Mirrors the app's Autofill switch. While off, the service offers nothing
   * and captures nothing, even if Android still has it selected. Off until the app says
   * otherwise (fails closed on a fresh install or lost prefs); the app sends it on every
   * load and [replaceAll] turns it on.
   */
  fun isEnabled(): Boolean = plain.getBoolean(OPT_ENABLED, false)

  fun setOptions(copyTotp: Boolean, offerSave: Boolean, enabled: Boolean? = null) {
    val ed = plain.edit().putBoolean(OPT_COPY_TOTP, copyTotp).putBoolean(OPT_OFFER_SAVE, offerSave)
    enabled?.let { ed.putBoolean(OPT_ENABLED, it) }
    ed.commit()
  }

  fun setEnabled(enabled: Boolean) {
    plain.edit().putBoolean(OPT_ENABLED, enabled).commit()
  }

  // ---- usage events (plain, opaque ids) ----

  fun recordUsage(id: String) = synchronized(lock) {
    touchPasskey(id)
    try {
      val arr = JSONArray(plain.getString(KEY_USAGE, "[]"))
      arr.put(JSONObject().put("id", id).put("at", System.currentTimeMillis()))
      val trimmed = JSONArray()
      for (i in maxOf(0, arr.length() - MAX_USAGE) until arr.length()) trimmed.put(arr.get(i))
      plain.edit().putString(KEY_USAGE, trimmed.toString()).commit()
    } catch (_: Exception) {
      plain.edit().remove(KEY_USAGE).commit()
    }
    Unit
  }

  fun consumeUsage(): List<UsageEvent> = synchronized(lock) {
    val raw = plain.getString(KEY_USAGE, null) ?: return emptyList()
    plain.edit().remove(KEY_USAGE).commit()
    try {
      val arr = JSONArray(raw)
      (0 until arr.length()).map { val o = arr.getJSONObject(it); UsageEvent(o.getString("id"), o.getLong("at")) }
    } catch (_: Exception) {
      emptyList()
    }
  }

  // ---- verified apps (trust on first use) ----

  /**
   * Records that the user accepted [packageName] (signed by [certs]) for login [id], and queues
   * an event so the JS vault can copy it into the entry's metadata. False if the login is gone
   * or the store couldn't be written (nothing is dropped for that).
   */
  fun rememberApp(id: String, packageName: String, certs: List<String>): Boolean = synchronized(lock) {
    val pkg = CredentialMatcher.normalizePackage(packageName)
    val good = certs.filter { CredentialMatcher.isCertHash(it) }.distinct()
    if (good.isEmpty()) return@synchronized false
    try {
      val list = readIndex()
      val meta = list.firstOrNull { it.id == id } ?: return@synchronized false
      val ed = prefs.edit()
      writeIndex(list.map { if (it.id == id) it.copy(appCerts = it.appCerts + (pkg to good)) else it }, ed)
      if (!ed.commit()) return@synchronized false
      val arr = try { JSONArray(plain.getString(KEY_VERIFIED, "[]")) } catch (_: Exception) { JSONArray() }
      arr.put(
        JSONObject().put("id", meta.id).put("packageName", pkg).put("certs", JSONArray(good))
          .put("at", System.currentTimeMillis()),
      )
      val trimmed = JSONArray()
      for (i in maxOf(0, arr.length() - MAX_VERIFIED) until arr.length()) trimmed.put(arr.get(i))
      plain.edit().putString(KEY_VERIFIED, trimmed.toString()).commit()
      true
    } catch (_: Exception) {
      false
    }
  }

  fun consumeVerifiedApps(): List<VerifiedAppEvent> = synchronized(lock) {
    val raw = plain.getString(KEY_VERIFIED, null) ?: return emptyList()
    plain.edit().remove(KEY_VERIFIED).commit()
    try {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull {
        val o = arr.getJSONObject(it)
        val c = o.getJSONArray("certs")
        val certs = (0 until c.length()).map { i -> c.getString(i) }
        if (certs.isEmpty()) null else VerifiedAppEvent(o.getString("id"), o.getString("packageName"), certs, o.getLong("at"))
      }
    } catch (_: Exception) {
      emptyList()
    }
  }

  // ---- passkeys (encrypted with the same key; metadata and private keys in separate blobs) ----

  private fun passkeyToJson(p: StoredPasskey) = JSONObject()
    .put("id", p.id).put("rpId", p.rpId).put("rpName", p.rpName ?: JSONObject.NULL)
    .put("userName", p.userName).put("userDisplayName", p.userDisplayName ?: JSONObject.NULL)
    .put("userHandle", p.userHandle).put("credentialId", p.credentialId)
    .put("createdAt", p.createdAt).put("lastUsedAt", p.lastUsedAt ?: JSONObject.NULL)
    .put("appPackage", p.appPackage ?: JSONObject.NULL)
    .put("appCertSha256", p.appCertSha256 ?: JSONObject.NULL)
    .put("origin", p.origin ?: JSONObject.NULL)
    .put("synced", p.synced)

  private fun JSONObject.optStr(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }

  private fun passkeyFromJson(o: JSONObject) = StoredPasskey(
    id = o.getString("id"),
    rpId = o.getString("rpId"),
    rpName = o.optStr("rpName"),
    userName = o.optString("userName"),
    userDisplayName = o.optStr("userDisplayName"),
    userHandle = o.getString("userHandle"),
    credentialId = o.getString("credentialId"),
    createdAt = o.getLong("createdAt"),
    lastUsedAt = if (o.isNull("lastUsedAt")) null else o.getLong("lastUsedAt"),
    appPackage = o.optStr("appPackage"),
    appCertSha256 = o.optStr("appCertSha256"),
    origin = o.optStr("origin"),
    synced = o.optBoolean("synced", true),
  )

  /**
   * Passkey metadata; empty when there is none, the index was proven corrupt (dropped: its
   * private keys can't be matched to anything without it) or the key is gone. Transient
   * failures throw and leave everything alone.
   */
  private fun readPasskeys(): List<StoredPasskey> {
    cachedPasskeys?.let { return it }
    val enc = prefs.getString(KEY_PASSKEYS, null) ?: return emptyList()
    val r = open(enc) { bytes ->
      val arr = JSONArray(String(bytes, Charsets.UTF_8))
      (0 until arr.length()).map { passkeyFromJson(arr.getJSONObject(it)) }
    }
    return when (r) {
      is Opened.Ok -> r.value.also { cachedPasskeys = it }
      Opened.Corrupt -> {
        dropAllPasskeysLocked()
        emptyList()
      }
      Opened.KeyLost -> emptyList()
    }
  }

  /** Proof of corruption: drop only passkey data; passwords and pending saves are untouched. */
  private fun dropAllPasskeysLocked() {
    val ed = prefs.edit()
    StoreKeys.passkeyKeys(prefs.all.keys).forEach { ed.remove(it) }
    ed.commit()
    cachedPasskeys = null
  }

  private fun writePasskeys(list: List<StoredPasskey>, ed: SharedPreferences.Editor) {
    val arr = JSONArray()
    list.forEach { arr.put(passkeyToJson(it)) }
    ed.putString(KEY_PASSKEYS, encrypt(arr.toString().toByteArray(Charsets.UTF_8)))
    cachedPasskeys = null
  }

  /** Metadata only; never decrypts a private key. Empty on any failure. */
  fun listPasskeys(): List<StoredPasskey> = synchronized(lock) {
    try { readPasskeys() } catch (_: Exception) { emptyList() }
  }

  /** PKCS#8 bytes of one passkey's private key (caller wipes them), or null. */
  fun getPasskeyPrivateKey(id: String): ByteArray? = synchronized(lock) {
    try {
      if (readPasskeys().none { it.id == id }) return null
      val enc = prefs.getString(PK_PREFIX + id, null) ?: return null
      when (val r = open(enc) { it.copyOf() }) {
        is Opened.Ok -> r.value
        Opened.Corrupt -> {
          prefs.edit().remove(PK_PREFIX + id).commit()
          null
        }
        Opened.KeyLost -> null
      }
    } catch (_: Exception) {
      null
    }
  }

  /** Adds a passkey. Throws on storage failure so the caller never reports a passkey that was not saved. */
  fun addPasskey(meta: StoredPasskey, pkcs8: ByteArray) = synchronized(lock) {
    val list = readPasskeys().filter { it.id != meta.id } + meta
    val ed = prefs.edit().putString(PK_PREFIX + meta.id, encrypt(pkcs8))
    writePasskeys(list, ed)
    commitOrThrow(ed, "passkey")
  }

  /** Passkeys from the JS vault (restore / re-enable). JS is the source of truth, so they count as synced. */
  fun upsertPasskeys(items: List<PasskeyWithKey>) = synchronized(lock) {
    if (items.isEmpty()) return@synchronized Unit
    val incoming = items.distinctBy { it.meta.id }
    val existing = readPasskeys().associateBy { it.id }
    val ids = incoming.map { it.meta.id }.toSet()
    val merged = incoming.map { i ->
      val old = existing[i.meta.id]
      // Keep the newer last-used time: native may have used it since JS last synced.
      i.meta.copy(synced = true, lastUsedAt = listOfNotNull(i.meta.lastUsedAt, old?.lastUsedAt).maxOrNull())
    }
    val ed = prefs.edit()
    incoming.forEach { ed.putString(PK_PREFIX + it.meta.id, encrypt(it.pkcs8)) }
    writePasskeys(existing.values.filter { it.id !in ids } + merged, ed)
    commitOrThrow(ed, "passkeys")
  }

  fun removePasskey(id: String) = synchronized(lock) {
    val list = readPasskeys().filter { it.id != id }
    val ed = prefs.edit().remove(PK_PREFIX + id)
    writePasskeys(list, ed)
    commitOrThrow(ed, "passkeys")
    Unit
  }

  /**
   * Passkeys created natively that the JS vault has not confirmed yet, with their private keys.
   *
   * Throws on transient errors (e.g. Keystore busy) instead of returning an empty
   * list: JS clears this store right after a successful sync, so "couldn't read"
   * must never look like "nothing to sync". Proven corruption is still dropped.
   */
  fun unsyncedPasskeys(): List<PasskeyWithKey> = synchronized(lock) {
    val out = ArrayList<PasskeyWithKey>()
    for (m in readPasskeys().filter { !it.synced }) {
      val enc = prefs.getString(PK_PREFIX + m.id, null) ?: continue
      when (val r = open(enc) { it.copyOf() }) {
        is Opened.Ok -> out += PasskeyWithKey(m, r.value)
        Opened.Corrupt -> Unit
        // The store was reset: those keys can never be read again, so there is nothing to sync.
        Opened.KeyLost -> {
          out.forEach { it.pkcs8.fill(0) }
          return@synchronized emptyList()
        }
      }
    }
    out
  }

  fun markPasskeysSynced(ids: Set<String>) = synchronized(lock) {
    val list = readPasskeys()
    if (list.none { it.id in ids && !it.synced }) return@synchronized Unit
    val ed = prefs.edit()
    writePasskeys(list.map { if (it.id in ids) it.copy(synced = true) else it }, ed)
    commitOrThrow(ed, "passkeys")
    Unit
  }

  /** Records "used now" for a passkey id; no-op for ids that are not passkeys. */
  private fun touchPasskey(id: String) {
    try {
      val list = readPasskeys()
      if (list.none { it.id == id }) return
      val ed = prefs.edit()
      writePasskeys(list.map { if (it.id == id) it.copy(lastUsedAt = System.currentTimeMillis()) else it }, ed)
      ed.commit()
    } catch (_: Exception) {
    }
  }

  // ---- pending saves (encrypted with the same key) ----

  private class PendingRef(val id: String, val createdAt: Long)

  /** Empty when there is none or it was proven corrupt (pending saves dropped). Transient errors throw. */
  private fun readPendingIndex(): MutableList<PendingRef> {
    val enc = prefs.getString(KEY_PENDING_INDEX, null) ?: return mutableListOf()
    val r = open(enc) { bytes ->
      val arr = JSONArray(String(bytes, Charsets.UTF_8))
      (0 until arr.length()).map {
        val o = arr.getJSONObject(it)
        PendingRef(o.getString("id"), o.getLong("createdAt"))
      }
    }
    return when (r) {
      is Opened.Ok -> r.value.toMutableList()
      Opened.Corrupt -> {
        dropAllPendingLocked()
        mutableListOf()
      }
      Opened.KeyLost -> mutableListOf()
    }
  }

  private fun dropAllPendingLocked() {
    val ed = prefs.edit()
    StoreKeys.pendingKeys(prefs.all.keys).forEach { ed.remove(it) }
    ed.commit()
  }

  private fun writePendingIndex(list: List<PendingRef>, ed: SharedPreferences.Editor) {
    val arr = JSONArray()
    list.forEach { arr.put(JSONObject().put("id", it.id).put("createdAt", it.createdAt)) }
    ed.putString(KEY_PENDING_INDEX, encrypt(arr.toString().toByteArray(Charsets.UTF_8)))
  }

  /** Null when the entry is missing or proven corrupt (caller drops it). Transient errors throw. */
  private fun readPending(ref: PendingRef): PendingSave? {
    val enc = prefs.getString(PENDING_PREFIX + ref.id, null) ?: return null
    val r = open(enc) { bytes ->
      val o = JSONObject(String(bytes, Charsets.UTF_8))
      PendingSave(
        ref.id,
        o.optString("username"),
        o.getString("password"),
        o.optString("webDomain").ifEmpty { null },
        o.optString("packageName").ifEmpty { null },
        o.optString("displayName"),
        ref.createdAt,
        o.optString("targetId").ifEmpty { null },
      )
    }
    return when (r) {
      is Opened.Ok -> r.value
      Opened.Corrupt -> null
      Opened.KeyLost -> throw KeyLostException("Autofill store was reset")
    }
  }

  /** Oldest first. Undecryptable entries are dropped. */
  fun getPendingSaves(): List<PendingSave> = synchronized(lock) {
    try {
      val refs = readPendingIndex()
      val out = refs.mapNotNull { readPending(it) }
      if (out.size != refs.size) {
        val ed = prefs.edit()
        refs.filter { r -> out.none { it.id == r.id } }.forEach { ed.remove(PENDING_PREFIX + it.id) }
        writePendingIndex(refs.filter { r -> out.any { it.id == r.id } }, ed)
        ed.commit()
      }
      out.sortedBy { it.createdAt }
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun addPendingSave(save: PendingSave) = synchronized(lock) {
    try {
      val refs = readPendingIndex()
      val ed = prefs.edit()
      // An identical capture replaces the earlier one instead of piling up.
      refs.toList().forEach { r ->
        val e = readPending(r)
        if (e != null && e.username == save.username && e.password == save.password &&
          e.webDomain == save.webDomain && e.packageName == save.packageName
        ) {
          refs.remove(r); ed.remove(PENDING_PREFIX + r.id)
        }
      }
      refs.add(PendingRef(save.id, save.createdAt))
      refs.sortBy { it.createdAt }
      while (refs.size > MAX_PENDING) ed.remove(PENDING_PREFIX + refs.removeAt(0).id)
      val o = JSONObject()
        .put("username", save.username)
        .put("password", save.password)
        .put("webDomain", save.webDomain ?: "")
        .put("packageName", save.packageName ?: "")
        .put("displayName", save.displayName)
        .put("targetId", save.targetId ?: "")
      ed.putString(PENDING_PREFIX + save.id, encrypt(o.toString().toByteArray(Charsets.UTF_8)))
      writePendingIndex(refs, ed)
      ed.commit()
    } catch (_: Exception) {
      // Not saved; nothing existing is dropped for a failure here.
    }
    Unit
  }

  fun discardPendingSave(id: String) = synchronized(lock) {
    try {
      val refs = readPendingIndex().filter { it.id != id }
      val ed = prefs.edit().remove(PENDING_PREFIX + id)
      writePendingIndex(refs, ed)
      ed.commit()
    } catch (_: Exception) {
    }
    Unit
  }

  /**
   * Saves a login the user captured with the system "Save" prompt straight into the store, so
   * it fills right away, before the app is opened. Same site/app and username as a stored
   * login: that login's password is replaced (its label, websites, 2FA and certs stay);
   * otherwise a new login is added under [newId]. Returns the id written and whether it was
   * an update. JS later copies it into the vault under that id (pending save `targetId`).
   */
  fun saveCaptured(
    newId: String,
    label: String,
    webDomain: String?,
    packageName: String?,
    username: String,
    password: String,
  ): Pair<String, Boolean> = synchronized(lock) {
    val current = readIndex()
    val match = current.firstOrNull {
      it.username == username && CredentialMatcher.matches(it, webDomain, packageName)
    }
    val ed = prefs.edit()
    ed.putString(PW_PREFIX + (match?.id ?: newId), encrypt(password.toByteArray(Charsets.UTF_8)))
    val list = if (match != null) {
      // A code-only login gains a password; nothing else changes.
      if (match.hasPassword) null else current.map { if (it.id == match.id) it.copy(hasPassword = true) else it }
    } else {
      val site = (webDomain ?: packageName ?: "").trim().lowercase()
      current + StoredMeta(newId, label, username, if (site.isEmpty()) emptyList() else listOf(site))
    }
    list?.let { writeIndex(it, ed) }
    commitOrThrow(ed, "captured login")
    Pair(match?.id ?: newId, match != null)
  }

  /**
   * True when a stored credential for this site/app already has exactly this username and password.
   * Passwords are compared in memory and wiped.
   */
  fun hasExactCredential(webDomain: String?, packageName: String?, username: String, password: String): Boolean =
    synchronized(lock) {
      try {
        readIndex()
          .filter { it.username == username && CredentialMatcher.matches(it, webDomain, packageName) }
          .any { m ->
            val enc = prefs.getString(PW_PREFIX + m.id, null) ?: return@any false
            val r = open(enc) { String(it, Charsets.UTF_8) == password }
            r is Opened.Ok && r.value
          }
      } catch (_: Exception) {
        false
      }
    }
}

/** Which stored keys belong to which part of the store (pure, so the scoping is testable). */
internal object StoreKeys {
  fun credentialKeys(all: Collection<String>): List<String> =
    all.filter { it == "index" || it.startsWith("pw.") || it.startsWith("totp.") }

  fun passkeyKeys(all: Collection<String>): List<String> =
    all.filter { it == "passkey_index" || it.startsWith("pk.") }

  fun pendingKeys(all: Collection<String>): List<String> =
    all.filter { it == "pending_index" || it.startsWith("pending.") }
}

data class CredentialInput(
  val id: String,
  val label: String,
  val username: String,
  val password: String,
  val websites: List<String>,
  val totp: String? = null,
  val appCerts: Map<String, List<String>> = emptyMap(),
) {
  /** [nativeCerts]: certs the native side already holds for this id (merged, not lost, before JS syncs them). */
  fun meta(nativeCerts: Map<String, List<String>> = emptyMap()): StoredMeta {
    val sites = websites.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
    return StoredMeta(
      id, label, username, sites, !totp.isNullOrBlank(),
      CredentialMatcher.mergeAppCerts(appCerts, nativeCerts, sites),
      hasPassword = password.isNotEmpty(),
    )
  }
}
