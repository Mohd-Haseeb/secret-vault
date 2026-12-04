package expo.modules.vaultautofill

import android.app.assist.AssistStructure
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId
import androidx.annotation.RequiresApi

class ParsedStructure(
  val usernameId: AutofillId?,
  /** Null on OTP-only forms. */
  val passwordId: AutofillId?,
  /** Set only on forms without a password field. */
  val otpId: AutofillId?,
  val webDomain: String?,
  val packageName: String?,
)

@RequiresApi(Build.VERSION_CODES.O)
object StructureParser {
  /**
   * Browsers whose whole window is web content. Only here may a field outside any reported
   * frame fall back to the page's domain; anywhere else it is a native field and is matched by
   * package (an app's own login must not be matched to some WebView's site).
   */
  val KNOWN_BROWSERS = setOf(
    "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary",
    "org.chromium.chrome", "org.mozilla.firefox", "org.mozilla.firefox_beta",
    "org.mozilla.fenix", "com.brave.browser", "com.microsoft.emmx",
    "com.opera.browser", "com.sec.android.app.sbrowser", "com.duckduckgo.mobile.android",
    "com.vivaldi.browser", "app.vanadium.browser", "com.kiwibrowser.browser",
  )

  private class Field(
    val id: AutofillId,
    val editable: Boolean,
    val password: Boolean,
    val username: Boolean,
    val otp: Boolean = false,
    /** webDomain of the nearest ancestor that reports one (the field's frame). */
    val domain: String? = null,
  )

  /**
   * @param relaxed ignore visibility/enabled, for the structure delivered with a save request,
   * where the form may already be hidden.
   */
  fun parse(structure: AssistStructure, relaxed: Boolean = false): ParsedStructure? {
    val fields = ArrayList<Field>()
    val domains = ArrayList<String>()
    for (i in 0 until structure.windowNodeCount) {
      walk(structure.getWindowNodeAt(i).rootViewNode, fields, domains, relaxed)
    }
    val pwIndex = fields.indexOfFirst { it.password }
    val pkg = structure.activityComponent?.packageName
    val distinctDomains = domains.map { CredentialMatcher.normalizeHost(it) }.distinct()

    // The domain a credential is matched against is the one of the frame that
    // holds the target field, so a cross-origin iframe never inherits the page's
    // domain. A field outside any reported frame only falls back to the page's
    // domain in a known browser, and only when the page reports exactly one (with
    // several, refuse). In other apps such a field is native: matched by package.
    val browser = pkg != null && pkg in KNOWN_BROWSERS
    val ambiguous = browser && distinctDomains.size > 1
    val fallback = if (browser) domains.firstOrNull() else null

    if (pwIndex < 0) {
      val otp = fields.firstOrNull { it.otp } ?: return null
      if (otp.domain == null && ambiguous) return null
      return ParsedStructure(null, null, otp.id, otp.domain ?: fallback, pkg)
    }
    val passwordField = fields[pwIndex]
    if (passwordField.domain == null && ambiguous) return null
    val webDomain = passwordField.domain ?: fallback
    // Only a username in the same frame as the password is filled with it.
    val before = fields.subList(0, pwIndex).filter { it.domain == passwordField.domain }
    val usernameField = before.lastOrNull { it.username && !it.password && !it.otp }
      ?: before.lastOrNull { it.editable && !it.password && !it.otp }
    return ParsedStructure(usernameField?.id, passwordField.id, null, webDomain, pkg)
  }

  /** Text values of every node that has one, keyed by autofill id. Never log the result. */
  fun textValues(structure: AssistStructure): Map<AutofillId, String> {
    val out = HashMap<AutofillId, String>()
    fun visit(n: AssistStructure.ViewNode) {
      val id = n.autofillId
      val v = n.autofillValue
      if (id != null && v != null && v.isText) out[id] = v.textValue.toString()
      for (i in 0 until n.childCount) visit(n.getChildAt(i))
    }
    for (i in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(i).rootViewNode)
    return out
  }

  private fun walk(
    node: AssistStructure.ViewNode,
    out: MutableList<Field>,
    domains: MutableList<String>,
    relaxed: Boolean,
    inherited: String? = null,
  ) {
    val own = node.webDomain?.takeIf { it.isNotBlank() }
    own?.let { domains.add(it) }
    val domain = own ?: inherited
    classify(node, relaxed, domain)?.let { out.add(it) }
    for (i in 0 until node.childCount) walk(node.getChildAt(i), out, domains, relaxed, domain)
  }

  private fun classify(node: AssistStructure.ViewNode, relaxed: Boolean, domain: String?): Field? {
    val id = node.autofillId ?: return null
    if (node.autofillType != View.AUTOFILL_TYPE_TEXT) return null
    if (!relaxed && (node.visibility != View.VISIBLE || !node.isEnabled)) return null

    val html = node.htmlInfo
    val tag = html?.tag?.lowercase()
    val attrs = HashMap<String, String>()
    html?.attributes?.forEach { attrs[it.first.lowercase()] = it.second.lowercase() }
    val inputType = node.inputType
    val cls = inputType and InputType.TYPE_MASK_CLASS
    val variation = inputType and InputType.TYPE_MASK_VARIATION

    val editable = (node.className?.contains("EditText") == true) ||
      tag == "input" || tag == "textarea" || cls != 0
    if (!editable) return null

    val hints = node.autofillHints?.map { it.lowercase() } ?: emptyList()

    // Password
    var password = hints.any { it == "password" || it == "newpassword" || it == "current-password" || it == "new-password" || it == "passwordauto" }
    if (!password && cls == InputType.TYPE_CLASS_TEXT) {
      password = variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    }
    if (!password && cls == InputType.TYPE_CLASS_NUMBER) {
      password = variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
    }
    if (!password && attrs["type"] == "password") password = true
    if (!password && attrs["autocomplete"]?.contains("password") == true) password = true

    val keyText = listOfNotNull(node.idEntry, node.hint, attrs["name"], attrs["id"], attrs["placeholder"])
      .joinToString(" ").lowercase()
    if (!password && hints.isEmpty() && attrs["type"] != "email" &&
      (keyText.contains("pass") || keyText.contains("pwd")) && !keyText.contains("passport")
    ) password = true

    if (password) return Field(id, true, password = true, username = false, domain = domain)

    // One-time code (only used on forms without a password field)
    if (isOtp(hints, attrs, keyText)) return Field(id, true, password = false, username = false, otp = true, domain = domain)

    // Username
    var username = hints.any {
      it == "username" || it == "emailaddress" || it == "email" || it == "phone" ||
        it == "phonenumber" || it == "new-username"
    }
    if (!username && cls == InputType.TYPE_CLASS_TEXT) {
      username = variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
        variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
    }
    if (!username && cls == InputType.TYPE_CLASS_PHONE) username = true
    if (!username && attrs["type"] == "email") username = true
    if (!username) {
      val ac = attrs["autocomplete"]
      if (ac != null && (ac.contains("username") || ac.contains("email") || ac.contains("tel"))) username = true
    }
    if (!username && hints.isEmpty()) {
      val kw = listOf("user", "email", "login", "phone")
      if (kw.any { keyText.contains(it) }) username = true
    }
    return Field(id, true, password = false, username = username, domain = domain)
  }

  private val OTP_HINTS = setOf("smsotpcode", "onetimecode", "one-time-code", "otp", "sms_otp", "otpcode")
  private val OTP_TOKENS = setOf("otp", "2fa", "totp", "mfa", "authcode", "verificationcode", "twofactor")
  private val OTP_PHRASES = listOf("verification code", "auth code", "authentication code", "security code", "one-time code", "one time code")

  internal fun isOtp(hints: List<String>, attrs: Map<String, String>, keyText: String): Boolean {
    if (hints.any { it in OTP_HINTS }) return true
    if (attrs["autocomplete"]?.contains("one-time-code") == true) return true
    if (hints.isNotEmpty()) return false
    if (OTP_PHRASES.any { keyText.contains(it) }) return true
    return keyText.split(Regex("[^a-z0-9]+")).any { t ->
      t in OTP_TOKENS || t.startsWith("otp") || t.startsWith("totp") || t.endsWith("otp")
    }
  }
}
