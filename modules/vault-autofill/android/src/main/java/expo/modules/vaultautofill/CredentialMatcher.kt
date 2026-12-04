package expo.modules.vaultautofill

/** Pure matching logic; the exact-or-subdomain rule is the anti-phishing boundary. */
object CredentialMatcher {
  fun normalizeHost(raw: String): String {
    var h = raw.trim().lowercase()
    h = when {
      // [::1]:8080 -> [::1]
      h.startsWith("[") -> h.substringBefore(']', "").let { if (it.isEmpty()) h else "$it]" }
      // host:port -> host (a bare IPv6 literal has several colons and is left alone)
      h.count { it == ':' } == 1 -> h.substringBefore(':')
      else -> h
    }
    if (h.startsWith("www.")) h = h.substring(4)
    return h.trimEnd('.')
  }

  /**
   * `websites` mixes web domains ("github.com") and Android package names
   * ("com.instagram.android") with no type tag. Each value is classified first, so a
   * package request only ever matches app values and a web request only domain values:
   * an app named "github.com" never gets the github.com website login, and a site at
   * host "com.mybank.app" never gets the login saved for that app.
   *
   * @param webDomain web domain reported by a browser, or null for native apps.
   * @param packageName requesting app package (ignored when [webDomain] is set).
   * @param appCerts the entry's stored app certs; a value that is a key here is always an app.
   */
  fun matches(
    websites: List<String>,
    webDomain: String?,
    packageName: String?,
    appCerts: Map<String, List<String>> = emptyMap(),
  ): Boolean {
    if (!webDomain.isNullOrBlank()) {
      val host = normalizeHost(webDomain)
      if (host.isEmpty()) return false
      return websites.any { raw ->
        if (isAppValue(raw, appCerts)) return@any false
        val w = normalizeHost(raw)
        w.contains('.') && (host == w || host.endsWith(".$w"))
      }
    }
    if (packageName.isNullOrBlank()) return false
    val pkg = normalizePackage(packageName)
    return websites.any { raw -> isAppValue(raw, appCerts) && normalizePackage(raw) == pkg }
  }

  fun matches(meta: StoredMeta, webDomain: String?, packageName: String?): Boolean =
    matches(meta.websites, webDomain, packageName, meta.appCerts)

  // Port of isAppPackage in src/components/entry/sites.ts. Keep the lists identical.
  private val REVERSE_DNS_PREFIXES = setOf(
    "com", "org", "net", "io", "me", "co", "de", "uk", "fr", "in", "edu", "gov", "info", "us",
    "ca", "au", "jp", "ch", "nl", "se", "ru", "br", "it", "es", "kr", "cn", "tw", "nz", "be",
    "at", "dk", "no", "fi", "pl", "cz", "il", "za", "mx", "ar", "tv", "ai",
  )

  private val COMMON_TLDS = setOf(
    "com", "org", "net", "io", "me", "co", "dev", "app", "ai", "gov", "edu", "info", "uk", "de",
    "in", "us", "ca", "au", "fr", "jp",
  )

  /** True when [site] looks like an Android package name (com.whatsapp, com.x.y) rather than a domain. */
  fun isAppPackage(site: String): Boolean {
    val parts = site.lowercase().split('.')
    if (parts.size < 2 || parts[0] !in REVERSE_DNS_PREFIXES) return false
    // "me.com", "in.gov": two segments ending in a TLD are domains.
    if (parts.size == 2 && parts[1] in COMMON_TLDS) return false
    return true
  }

  /** A stored value is an app when the entry holds certs for it, or when it looks like a package. */
  fun isAppValue(raw: String, appCerts: Map<String, List<String>> = emptyMap()): Boolean {
    val v = normalizePackage(raw)
    if (v.isEmpty()) return false
    return appCerts.containsKey(v) || isAppPackage(v)
  }

  /** Android package names are case-sensitive, but everything in the store is lowercased. */
  fun normalizePackage(raw: String): String = raw.trim().lowercase()

  /**
   * Cert hashes are base64url SHA-256 (43 chars). Anything else is dropped so a bad value
   * from JS can never make an entry unmatchable by accident or match everything.
   */
  private val CERT_HASH = Regex("^[A-Za-z0-9_-]{43}$")

  fun isCertHash(s: String): Boolean = CERT_HASH.matches(s)

  /** Keeps only well-formed package -> hashes pairs whose package is one of [websites]. */
  fun sanitizeAppCerts(raw: Map<String, List<String>>, websites: List<String>): Map<String, List<String>> {
    val sites = websites.map { normalizePackage(it) }.toSet()
    val out = LinkedHashMap<String, List<String>>()
    for ((pkg, hashes) in raw) {
      val key = normalizePackage(pkg)
      val good = hashes.filter { isCertHash(it) }.distinct()
      if (key in sites && good.isNotEmpty()) out[key] = good
    }
    return out
  }

  /**
   * Certs a native upsert should keep: the incoming ones, plus certs the native side recorded
   * (user accepted "Remember this app") that the JS vault has not synced yet, for packages
   * the entry still lists.
   */
  fun mergeAppCerts(
    incoming: Map<String, List<String>>,
    existing: Map<String, List<String>>,
    websites: List<String>,
  ): Map<String, List<String>> =
    sanitizeAppCerts(existing + incoming, websites)

  enum class AppVerdict {
    /** Stored certs and the app's current signers agree. */
    Verified,
    /** No certs stored for this package (legacy entry): ask the user once. */
    NeedsRemember,
    /** Certs stored but the app's signers don't match (or can't be read): never fill. */
    Rejected,
  }

  /**
   * @param stored certs recorded for the package, or null/empty for legacy entries.
   * @param acceptableNow the app's current signers plus its signing-lineage ancestors, or null
   *   when they can't be read.
   */
  fun appVerdict(stored: List<String>?, acceptableNow: Set<String>?): AppVerdict {
    if (stored.isNullOrEmpty()) return AppVerdict.NeedsRemember
    if (acceptableNow.isNullOrEmpty()) return AppVerdict.Rejected
    return if (stored.all { it in acceptableNow }) AppVerdict.Verified else AppVerdict.Rejected
  }
}
