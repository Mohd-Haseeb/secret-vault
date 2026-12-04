package expo.modules.vaultautofill

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CredentialMatcherTest {
  private val sites = listOf("github.com", "com.instagram.android")

  @Test fun exactAndSubdomain() {
    assertTrue(CredentialMatcher.matches(sites, "github.com", "com.android.chrome"))
    assertTrue(CredentialMatcher.matches(sites, "www.GitHub.com", "com.android.chrome"))
    assertTrue(CredentialMatcher.matches(sites, "gist.github.com", null))
  }

  @Test fun rejectsLookalikes() {
    assertFalse(CredentialMatcher.matches(sites, "evilgithub.com", null))
    assertFalse(CredentialMatcher.matches(sites, "github.com.evil.io", null))
    assertFalse(CredentialMatcher.matches(sites, "com", null))
  }

  @Test fun packageNotUsedWhenWebDomainPresent() {
    assertFalse(CredentialMatcher.matches(sites, "example.com", "com.instagram.android"))
    assertTrue(CredentialMatcher.matches(sites, null, "com.instagram.android"))
    assertFalse(CredentialMatcher.matches(sites, null, "com.instagram.androidx"))
  }

  @Test fun packageNamedLikeADomainNeverGetsTheWebsiteLogin() {
    // A valid package name can equal a domain; it must not count as an app match.
    assertFalse(CredentialMatcher.matches(listOf("github.com"), null, "github.com"))
    assertFalse(CredentialMatcher.matches(listOf("accounts.google.com"), null, "accounts.google.com"))
    assertFalse(CredentialMatcher.matches(listOf("me.com"), null, "me.com"))
  }

  @Test fun hostNamedLikeAPackageNeverGetsTheAppLogin() {
    val app = listOf("com.mybank.app")
    assertFalse(CredentialMatcher.matches(app, "com.mybank.app", "com.android.chrome"))
    assertFalse(CredentialMatcher.matches(app, "x.com.mybank.app", "com.android.chrome"))
    assertTrue(CredentialMatcher.matches(app, null, "com.mybank.app"))
    assertTrue(CredentialMatcher.matches(app, null, "Com.MyBank.App"))
  }

  @Test fun appCertsKeyIsAlwaysAnApp() {
    val h = "A".repeat(43)
    // "app.vanadium.browser" doesn't look like a package, but a stored cert says it is one.
    val sites = listOf("app.vanadium.browser", "example.com")
    val certs = mapOf("app.vanadium.browser" to listOf(h))
    assertTrue(CredentialMatcher.matches(sites, null, "app.vanadium.browser", certs))
    assertFalse(CredentialMatcher.matches(sites, "app.vanadium.browser", "com.android.chrome", certs))
    assertFalse(CredentialMatcher.matches(sites, null, "app.vanadium.browser"))
    assertTrue(CredentialMatcher.matches(sites, "login.example.com", null, certs))
  }

  @Test fun mixedEntryStillMatchesBothWays() {
    val mixed = listOf("github.com", "com.github.android")
    assertTrue(CredentialMatcher.matches(mixed, "github.com", "com.android.chrome"))
    assertTrue(CredentialMatcher.matches(mixed, null, "com.github.android"))
    assertFalse(CredentialMatcher.matches(mixed, null, "github.com"))
    assertFalse(CredentialMatcher.matches(mixed, "com.github.android", null))
  }

  @Test fun isAppPackageMatchesTheJsHeuristic() {
    assertTrue(CredentialMatcher.isAppPackage("com.whatsapp"))
    assertTrue(CredentialMatcher.isAppPackage("com.instagram.android"))
    assertTrue(CredentialMatcher.isAppPackage("org.mozilla.firefox"))
    assertTrue(CredentialMatcher.isAppPackage("com.mybank.app"))
    assertFalse(CredentialMatcher.isAppPackage("github.com"))
    assertFalse(CredentialMatcher.isAppPackage("me.com"))
    assertFalse(CredentialMatcher.isAppPackage("in.gov"))
    assertFalse(CredentialMatcher.isAppPackage("localhost"))
    assertFalse(CredentialMatcher.isAppPackage("app.vanadium.browser"))
  }
}

class AppCertTest {
  private val h1 = "A".repeat(43)
  private val h2 = "B".repeat(43)

  @Test fun verdicts() {
    assertTrue(CredentialMatcher.appVerdict(null, setOf(h1)) == CredentialMatcher.AppVerdict.NeedsRemember)
    assertTrue(CredentialMatcher.appVerdict(emptyList(), null) == CredentialMatcher.AppVerdict.NeedsRemember)
    assertTrue(CredentialMatcher.appVerdict(listOf(h1), setOf(h1, h2)) == CredentialMatcher.AppVerdict.Verified)
    assertTrue(CredentialMatcher.appVerdict(listOf(h1), setOf(h2)) == CredentialMatcher.AppVerdict.Rejected)
    assertTrue(CredentialMatcher.appVerdict(listOf(h1), null) == CredentialMatcher.AppVerdict.Rejected)
    assertTrue(CredentialMatcher.appVerdict(listOf(h1, h2), setOf(h1)) == CredentialMatcher.AppVerdict.Rejected)
  }

  @Test fun sanitizeDropsBadValuesAndForeignPackages() {
    val out = CredentialMatcher.sanitizeAppCerts(
      mapOf("Com.Foo" to listOf(h1, "bad", h1), "com.other" to listOf(h2), "com.bar" to listOf("x")),
      listOf("com.foo", "com.bar", "github.com"),
    )
    assertTrue(out == mapOf("com.foo" to listOf(h1)))
  }

  @Test fun mergeKeepsNativeCertsUntilJsSyncs() {
    val out = CredentialMatcher.mergeAppCerts(
      mapOf("com.foo" to listOf(h2)),
      mapOf("com.foo" to listOf(h1), "com.bar" to listOf(h1)),
      listOf("com.foo", "com.bar"),
    )
    assertTrue(out == mapOf("com.foo" to listOf(h2), "com.bar" to listOf(h1)))
    assertFalse(CredentialMatcher.isCertHash("short"))
  }
}
