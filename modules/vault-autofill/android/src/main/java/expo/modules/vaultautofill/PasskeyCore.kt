package expo.modules.vaultautofill

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.net.IDN
import java.net.URI
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec

/*
 * Pure-Kotlin passkey building blocks (no Android framework classes) so they
 * run in JVM unit tests. See docs/PASSKEYS.md for the design.
 */

/** Passkey metadata. The private key lives in its own encrypted blob, never here. */
data class StoredPasskey(
  /** Our uuid; the JS vault uses it to link a vault entry to this passkey. */
  val id: String,
  val rpId: String,
  val rpName: String?,
  val userName: String,
  val userDisplayName: String?,
  /** user.id from the registration request, base64url. */
  val userHandle: String,
  /** Credential id, base64url. */
  val credentialId: String,
  val createdAt: Long,
  val lastUsedAt: Long? = null,
  /** Set when created by a native app: the passkey is bound to this package + signing cert. */
  val appPackage: String? = null,
  /** base64url (no padding) SHA-256 of the creating app's signing certificate. */
  val appCertSha256: String? = null,
  /** Set when created by a privileged browser: the origin the browser reported. */
  val origin: String? = null,
  /** False until the JS vault has confirmed it stored this (natively created) passkey. */
  val synced: Boolean = true,
)

class PasskeyWithKey(val meta: StoredPasskey, val pkcs8: ByteArray)

/** Who is asking. [origin] is non-null only for a browser that is on the privileged allowlist. */
data class PasskeyCaller(val packageName: String, val certSha256: String?, val origin: String?)

object B64Url {
  private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

  fun encode(data: ByteArray): String {
    val sb = StringBuilder((data.size * 4 + 2) / 3)
    var i = 0
    while (i + 2 < data.size) {
      val n = ((data[i].toInt() and 0xff) shl 16) or ((data[i + 1].toInt() and 0xff) shl 8) or (data[i + 2].toInt() and 0xff)
      sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63])
        .append(ALPHABET[(n shr 6) and 63]).append(ALPHABET[n and 63])
      i += 3
    }
    when (data.size - i) {
      1 -> {
        val n = (data[i].toInt() and 0xff) shl 16
        sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63])
      }
      2 -> {
        val n = ((data[i].toInt() and 0xff) shl 16) or ((data[i + 1].toInt() and 0xff) shl 8)
        sb.append(ALPHABET[(n shr 18) and 63]).append(ALPHABET[(n shr 12) and 63]).append(ALPHABET[(n shr 6) and 63])
      }
    }
    return sb.toString()
  }

  /** Strict: URL-safe alphabet, optional '=' padding. Null on anything else. */
  fun decode(input: String): ByteArray? {
    val s = input.trimEnd('=')
    if (s.length % 4 == 1) return null
    val out = ByteArrayOutputStream(s.length * 3 / 4)
    var buf = 0
    var bits = 0
    for (ch in s) {
      val v = ALPHABET.indexOf(ch)
      if (v < 0) return null
      buf = (buf shl 6) or v
      bits += 6
      if (bits >= 8) {
        bits -= 8
        out.write((buf shr bits) and 0xff)
      }
    }
    return out.toByteArray()
  }

  /** Canonical form of a base64url id so "abc=" and "abc" compare equal. */
  fun normalize(s: String): String = decode(s)?.let { encode(it) } ?: s
}

/** Minimal CBOR encoder: ints, byte strings, text strings, arrays and maps. Maps use CTAP2 canonical key order. */
object Cbor {
  fun encode(value: Any): ByteArray = ByteArrayOutputStream().also { write(it, value) }.toByteArray()

  private fun head(o: ByteArrayOutputStream, major: Int, n: Long) {
    val m = major shl 5
    when {
      n < 24 -> o.write(m or n.toInt())
      n < 0x100 -> { o.write(m or 24); o.write(n.toInt()) }
      n < 0x10000 -> { o.write(m or 25); o.write((n shr 8).toInt() and 0xff); o.write(n.toInt() and 0xff) }
      n < 0x100000000L -> {
        o.write(m or 26)
        for (s in intArrayOf(24, 16, 8, 0)) o.write((n shr s).toInt() and 0xff)
      }
      else -> {
        o.write(m or 27)
        for (s in intArrayOf(56, 48, 40, 32, 24, 16, 8, 0)) o.write((n shr s).toInt() and 0xff)
      }
    }
  }

  private fun write(o: ByteArrayOutputStream, v: Any) {
    when (v) {
      is Int -> write(o, v.toLong())
      is Long -> if (v >= 0) head(o, 0, v) else head(o, 1, -1 - v)
      is ByteArray -> { head(o, 2, v.size.toLong()); o.write(v) }
      is String -> { val b = v.toByteArray(Charsets.UTF_8); head(o, 3, b.size.toLong()); o.write(b) }
      is List<*> -> { head(o, 4, v.size.toLong()); v.forEach { write(o, it ?: error("null")) } }
      is Map<*, *> -> {
        head(o, 5, v.size.toLong())
        v.entries
          .map { encode(it.key ?: error("null key")) to (it.value ?: error("null value")) }
          .sortedWith { a, b ->
            if (a.first.size != b.first.size) a.first.size - b.first.size
            else {
              var c = 0
              for (i in a.first.indices) {
                c = (a.first[i].toInt() and 0xff) - (b.first[i].toInt() and 0xff)
                if (c != 0) break
              }
              c
            }
          }
          .forEach { (k, value) -> o.write(k); write(o, value) }
      }
      else -> throw IllegalArgumentException("Unsupported CBOR type ${v::class}")
    }
  }
}

object WebAuthn {
  const val FLAG_UP = 0x01
  const val FLAG_UV = 0x04
  /** Backup eligible: the private key is a software key that the vault backs up. */
  const val FLAG_BE = 0x08
  /** Backed up. Deliberately NOT set: backups are manual files, we never know one exists. */
  const val FLAG_BS = 0x10
  const val FLAG_AT = 0x40
  const val ASSERTION_FLAGS = FLAG_UP or FLAG_UV or FLAG_BE
  const val REGISTRATION_FLAGS = ASSERTION_FLAGS or FLAG_AT
  const val ALG_ES256 = -7L

  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  /** rpIdHash(32) | flags(1) | signCount(4, big endian) | attestedCredentialData? */
  fun authenticatorData(rpId: String, flags: Int, signCount: Long = 0, attested: ByteArray? = null): ByteArray {
    val o = ByteArrayOutputStream()
    o.write(sha256(rpId.toByteArray(Charsets.UTF_8)))
    o.write(flags)
    for (s in intArrayOf(24, 16, 8, 0)) o.write((signCount shr s).toInt() and 0xff)
    attested?.let { o.write(it) }
    return o.toByteArray()
  }

  /** aaguid(16) | credentialIdLength(2, big endian) | credentialId | COSE_Key */
  fun attestedCredentialData(aaguid: ByteArray, credentialId: ByteArray, coseKey: ByteArray): ByteArray {
    require(aaguid.size == 16 && credentialId.size in 1..1023)
    val o = ByteArrayOutputStream()
    o.write(aaguid)
    o.write(credentialId.size shr 8)
    o.write(credentialId.size and 0xff)
    o.write(credentialId)
    o.write(coseKey)
    return o.toByteArray()
  }

  /** COSE_Key for ES256: {1: 2, 3: -7, -1: 1, -2: x, -3: y}. */
  fun coseEs256Key(x: ByteArray, y: ByteArray): ByteArray {
    require(x.size == 32 && y.size == 32)
    return Cbor.encode(mapOf<Any, Any>(1 to 2, 3 to ALG_ES256, -1 to 1, -2 to x, -3 to y))
  }

  /** {"fmt":"none","attStmt":{},"authData":h'..'} */
  fun attestationObjectNone(authData: ByteArray): ByteArray =
    Cbor.encode(mapOf<Any, Any>("fmt" to "none", "attStmt" to emptyMap<Any, Any>(), "authData" to authData))

  fun androidOrigin(certSha256B64Url: String) = "android:apk-key-hash:$certSha256B64Url"

  fun certSha256(certBytes: ByteArray): String = B64Url.encode(sha256(certBytes))

  fun clientDataJson(type: String, challenge: String, origin: String, androidPackage: String?): ByteArray {
    // Built by hand so the field order is fixed (type, challenge, origin, ...). The origin is
    // written with a plain '/', not org.json's "\/", which servers comparing raw bytes could reject.
    fun quote(v: String): String {
      val q = StringBuilder("\"")
      for (ch in v) when {
        ch == '"' -> q.append("\\\"")
        ch == '\\' -> q.append("\\\\")
        ch < ' ' -> q.append(String.format("\\u%04x", ch.code))
        else -> q.append(ch)
      }
      return q.append('"').toString()
    }
    val sb = StringBuilder()
    sb.append("{\"type\":").append(quote(type))
    sb.append(",\"challenge\":").append(quote(challenge))
    sb.append(",\"origin\":").append(quote(origin))
    sb.append(",\"crossOrigin\":false")
    if (androidPackage != null) sb.append(",\"androidPackageName\":").append(quote(androidPackage))
    sb.append('}')
    return sb.toString().toByteArray(Charsets.UTF_8)
  }

  private fun fixed32(v: BigInteger): ByteArray {
    val b = v.toByteArray()
    return when {
      b.size == 32 -> b
      b.size > 32 -> b.copyOfRange(b.size - 32, b.size) // leading sign byte
      else -> ByteArray(32 - b.size) + b
    }
  }

  fun generateKeyPair(): KeyPair =
    KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

  fun xy(pub: ECPublicKey): Pair<ByteArray, ByteArray> = fixed32(pub.w.affineX) to fixed32(pub.w.affineY)

  fun loadPrivateKey(pkcs8: ByteArray): PrivateKey =
    KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(pkcs8))

  /** ECDSA-SHA256, DER-encoded, over authData || clientDataHash. */
  fun sign(key: PrivateKey, authData: ByteArray, clientDataHash: ByteArray): ByteArray =
    Signature.getInstance("SHA256withECDSA").run {
      initSign(key)
      update(authData)
      update(clientDataHash)
      sign()
    }

  /** AuthenticationResponseJSON. [clientDataJson] is empty when the browser supplied its own clientDataHash. */
  fun assertionResponseJson(
    credentialId: String,
    clientDataJson: ByteArray?,
    authData: ByteArray,
    signature: ByteArray,
    userHandle: String,
  ): String = JSONObject()
    .put("id", credentialId)
    .put("rawId", credentialId)
    .put("type", "public-key")
    .put("authenticatorAttachment", "platform")
    .put(
      "response",
      JSONObject()
        .put("clientDataJSON", clientDataJson?.let { B64Url.encode(it) } ?: "")
        .put("authenticatorData", B64Url.encode(authData))
        .put("signature", B64Url.encode(signature))
        .put("userHandle", userHandle),
    )
    .put("clientExtensionResults", JSONObject())
    .toString()

  /** RegistrationResponseJSON. */
  fun registrationResponseJson(
    credentialId: String,
    clientDataJson: ByteArray?,
    attestationObject: ByteArray,
    authData: ByteArray,
    spki: ByteArray,
  ): String = JSONObject()
    .put("id", credentialId)
    .put("rawId", credentialId)
    .put("type", "public-key")
    .put("authenticatorAttachment", "platform")
    .put(
      "response",
      JSONObject()
        .put("clientDataJSON", clientDataJson?.let { B64Url.encode(it) } ?: "")
        .put("attestationObject", B64Url.encode(attestationObject))
        .put("transports", JSONArray(listOf("internal", "hybrid")))
        .put("authenticatorData", B64Url.encode(authData))
        .put("publicKey", B64Url.encode(spki))
        .put("publicKeyAlgorithm", ALG_ES256),
    )
    .put("clientExtensionResults", JSONObject())
    .toString()
}

data class PasskeyGetRequest(val rpId: String, val challenge: String, val allowIds: List<String>)

data class PasskeyCreateRequest(
  /** Null when the request omits rp.id (browser: defaults to the origin's host). */
  val rpId: String?,
  val rpName: String?,
  val userId: String,
  val userName: String,
  val userDisplayName: String?,
  val challenge: String,
  val excludeIds: List<String>,
  val allowsEs256: Boolean,
)

object PasskeyRequests {
  fun parseGet(json: String): PasskeyGetRequest? = try {
    val o = JSONObject(json)
    val rpId = o.optString("rpId").trim()
    val challenge = o.optString("challenge")
    if (rpId.isEmpty() || challenge.isEmpty()) null
    else PasskeyGetRequest(rpId, challenge, credentialIds(o.optJSONArray("allowCredentials")))
  } catch (_: Exception) {
    null
  }

  fun parseCreate(json: String): PasskeyCreateRequest? = try {
    val o = JSONObject(json)
    val rp = o.optJSONObject("rp")
    val user = o.optJSONObject("user") ?: return null
    val userId = user.optString("id")
    val userName = user.optString("name")
    val challenge = o.optString("challenge")
    if (userId.isEmpty() || userName.isEmpty() || challenge.isEmpty() || B64Url.decode(userId) == null) null
    else {
      val params = o.optJSONArray("pubKeyCredParams")
      // WebAuthn: an empty/missing list means the defaults (ES256 and RS256).
      val es256 = params == null || params.length() == 0 ||
        (0 until params.length()).any { params.optJSONObject(it)?.optLong("alg", 0L) == WebAuthn.ALG_ES256 }
      PasskeyCreateRequest(
        rpId = rp?.optString("id")?.trim()?.ifEmpty { null },
        rpName = rp?.optString("name")?.ifEmpty { null },
        userId = userId,
        userName = userName,
        userDisplayName = user.optString("displayName").ifEmpty { null },
        challenge = challenge,
        excludeIds = credentialIds(o.optJSONArray("excludeCredentials")),
        allowsEs256 = es256,
      )
    }
  } catch (_: Exception) {
    null
  }

  private fun credentialIds(arr: JSONArray?): List<String> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.optString("id")?.takeIf { s -> s.isNotEmpty() } }
      .map { B64Url.normalize(it) }
  }
}

object PasskeyPolicy {
  /**
   * Multi-part public suffixes a registrable rpId must never equal. This is a
   * small hand-picked list, NOT the full Public Suffix List (see docs/PASSKEYS.md).
   */
  private val PUBLIC_SUFFIXES = setOf(
    "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "sch.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au", "co.nz", "org.nz", "net.nz", "govt.nz",
    "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp", "co.kr", "or.kr", "ne.kr", "go.kr",
    "co.in", "net.in", "org.in", "gov.in", "ac.in", "com.br", "net.br", "org.br", "gov.br",
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "com.hk", "com.tw", "com.sg", "com.my",
    "co.za", "org.za", "com.mx", "com.ar", "com.tr", "com.ua", "com.pl", "co.il", "co.id",
    "com.ph", "com.vn", "com.pk", "com.ng", "co.ke", "com.eg", "com.sa", "com.co", "com.pe",
    // Hosting platforms that hand out subdomains to unrelated parties.
    "github.io", "gitlab.io", "pages.dev", "workers.dev", "vercel.app", "netlify.app",
    "herokuapp.com", "appspot.com", "web.app", "firebaseapp.com", "blogspot.com",
    "azurewebsites.net", "cloudfront.net", "amazonaws.com", "s3.amazonaws.com",
    "fly.dev", "onrender.com", "glitch.me", "repl.co", "ngrok.io", "ngrok-free.app",
    "wordpress.com", "myshopify.com", "weebly.com", "wixsite.com", "duckdns.org", "dyndns.org",
  )

  private val HOST_LABEL = Regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
  private val IPV4 = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")

  /** Lower-cased ASCII (punycode) form of a host, or null when it is not a plausible DNS name. */
  fun normalizeHost(raw: String): String? {
    val h = try {
      IDN.toASCII(raw.trim().trimEnd('.'), IDN.ALLOW_UNASSIGNED).lowercase()
    } catch (_: Exception) {
      return null
    }
    if (h.isEmpty() || h.length > 253 || h.contains(':')) return null
    if (h.split('.').any { it.length > 63 || !HOST_LABEL.matches(it) }) return null
    return h
  }

  /** https origin -> host, or null. WebAuthn needs a secure context, so plain http is refused. */
  fun hostOfOrigin(origin: String): String? = hostOf(origin, httpsOnly = true)

  /** For saved passwords the origin may be http (autofill matches http sites too). */
  fun hostOfWebOrigin(origin: String): String? = hostOf(origin, httpsOnly = false)

  private fun hostOf(origin: String, httpsOnly: Boolean): String? = try {
    val u = URI(origin.trim())
    val scheme = u.scheme?.lowercase()
    if (scheme == "https" || (!httpsOnly && scheme == "http")) u.host?.let { normalizeHost(it) } else null
  } catch (_: Exception) {
    null
  }

  /**
   * True when [rpId] could be a registrable domain: DNS name with 2+ labels,
   * not an IP address, and not one of the known public suffixes.
   */
  fun isPlausibleRpId(rpId: String): Boolean {
    val id = normalizeHost(rpId) ?: return false
    if (id != rpId) return false // must already be canonical lower-case ASCII (punycode)
    if (!id.contains('.') || IPV4.matches(id)) return false
    return id !in PUBLIC_SUFFIXES
  }

  /** The WebAuthn rule: rpId must equal the origin's host or be a registrable suffix of it. */
  fun rpIdAllowedForOrigin(rpId: String, origin: String): Boolean {
    if (!isPlausibleRpId(rpId)) return false
    val host = hostOfOrigin(origin) ?: return false
    if (IPV4.matches(host)) return false
    val id = rpId.trim().lowercase()
    return host == id || host.endsWith(".$id")
  }

  /** Whether the stored passkey may be offered/used for this request (everything except user auth). */
  fun usable(p: StoredPasskey, rpId: String, caller: PasskeyCaller, allowedIds: List<String>): Boolean {
    if (!p.rpId.equals(rpId.trim(), ignoreCase = true)) return false
    if (allowedIds.isNotEmpty() && B64Url.normalize(p.credentialId) !in allowedIds) return false
    return if (caller.origin != null) {
      // Browser: only passkeys created in a browser, and only for an rpId this origin may use.
      p.appPackage == null && p.appCertSha256 == null && p.origin != null &&
        rpIdAllowedForOrigin(rpId, caller.origin)
    } else {
      // Native app: bound to the creating app's package and signing certificate.
      p.origin == null && p.appPackage != null && p.appCertSha256 != null &&
        caller.certSha256 != null && p.appPackage == caller.packageName &&
        MessageDigest.isEqual(p.appCertSha256.toByteArray(), caller.certSha256.toByteArray())
    }
  }

  /** Same check for a creation request's rpId, whichever caller type it is. */
  fun rpIdAllowedForCreate(rpId: String, caller: PasskeyCaller): Boolean =
    if (caller.origin != null) rpIdAllowedForOrigin(rpId, caller.origin) else isPlausibleRpId(rpId)

  /**
   * True when [a] and [b] represent the same passkey slot (same rpId case-insensitively, same
   * normalized userHandle, and same caller binding: equal origin for browsers, or equal
   * appPackage + appCertSha256 for apps). Unbound passkeys never match.
   */
  fun sameSlot(a: StoredPasskey, b: StoredPasskey): Boolean {
    if (!a.rpId.equals(b.rpId, ignoreCase = true)) return false
    if (B64Url.normalize(a.userHandle) != B64Url.normalize(b.userHandle)) return false
    return when {
      a.origin != null && a.appPackage == null && a.appCertSha256 == null ->
        b.appPackage == null && b.appCertSha256 == null && b.origin != null &&
          a.origin.equals(b.origin, ignoreCase = true)
      a.origin == null && a.appPackage != null && a.appCertSha256 != null ->
        b.origin == null && b.appPackage == a.appPackage && b.appCertSha256 != null &&
          MessageDigest.isEqual(a.appCertSha256.toByteArray(), b.appCertSha256.toByteArray())
      else -> false
    }
  }

  /** Saved-password host for a browser caller (origin already verified) or null. */
  fun passwordHost(caller: PasskeyCaller): String? = caller.origin?.let { hostOfWebOrigin(it) }
}

object PrivilegedBrowsers {
  /**
   * Google's allowlist lists "release" and "userdebug" signing certs. Userdebug
   * builds are for AOSP images/emulators, so only release signatures are trusted.
   * Output keeps the same schema so CallingAppInfo.getOrigin can consume it.
   */
  fun releaseOnly(json: String): String {
    val root = JSONObject(json)
    val apps = root.getJSONArray("apps")
    val kept = JSONArray()
    for (i in 0 until apps.length()) {
      val app = apps.getJSONObject(i)
      val info = app.getJSONObject("info")
      val sigs = info.getJSONArray("signatures")
      val rel = JSONArray()
      for (j in 0 until sigs.length()) {
        val s = sigs.getJSONObject(j)
        if (s.optString("build") == "release") rel.put(s)
      }
      if (rel.length() == 0) continue
      info.put("signatures", rel)
      kept.put(app)
    }
    return JSONObject().put("apps", kept).toString()
  }
}
