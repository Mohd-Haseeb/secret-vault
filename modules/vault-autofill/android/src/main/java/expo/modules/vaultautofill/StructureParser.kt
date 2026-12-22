package expo.modules.vaultautofill

import android.app.assist.AssistStructure
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId
import androidx.annotation.RequiresApi

class ParsedStructure internal constructor(
  val usernameId: AutofillId?,
  /** Null on OTP-only forms. */
  val passwordId: AutofillId?,
  /** Set only on forms without a password field. */
  val otpId: AutofillId?,
  val webDomain: String?,
  val packageName: String?,
  /** Payment card fields, which may sit beside a login or be the only thing on the form. */
  internal val card: ParsedCard? = null,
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

  /** An editable field or drop-down as the card rules see it. */
  private class CardCandidate(
    val target: CardTargetField,
    val node: CardNode,
    val domain: String?,
    val scheme: String?,
  )

  /**
   * @param relaxed ignore visibility/enabled, for the structure delivered with a save request,
   * where the form may already be hidden.
   */
  fun parse(structure: AssistStructure, relaxed: Boolean = false): ParsedStructure? {
    val fields = ArrayList<Field>()
    val domains = ArrayList<String>()
    val candidates = ArrayList<CardCandidate>()
    for (i in 0 until structure.windowNodeCount) {
      walk(structure.getWindowNodeAt(i).rootViewNode, fields, domains, candidates, relaxed)
    }
    val pkg = structure.activityComponent?.packageName
    val roles = CardRules.form(candidates.map { it.node })
    // A card's security code is often a password input: it must never be taken for a login
    // password (or saved as one), nor for a one-time code.
    val securityCodes = roles.filterValues { it == CardRole.CVC }.keys.map { candidates[it].target.id }.toSet()
    val login = parseLogin(fields.filter { it.id !in securityCodes }, domains, pkg)
    val card = cardOf(candidates, roles, domains, pkg) ?: return login
    return ParsedStructure(
      login?.usernameId, login?.passwordId, login?.otpId,
      if (login != null) login.webDomain else card.webDomain, pkg, card,
    )
  }

  private fun cardOf(
    candidates: List<CardCandidate>,
    roles: Map<Int, CardRole>,
    domains: List<String>,
    pkg: String?,
  ): ParsedCard? {
    val page = domains.firstOrNull()
    fun host(domain: String?) = domain?.let { CredentialMatcher.normalizeHost(it) }
    val hosts = candidates.map { host(it.domain) }
    val anchor = CardRules.anchor(roles, hosts, host(page))?.let { candidates[it] } ?: return null
    val scoped = CardRules.inScope(roles, hosts, host(page))
    val targets = scoped.entries.sortedBy { it.key }.map { (index, role) ->
      val t = candidates[index].target
      CardTargetField(t.id, role, t.type, t.maxLength, t.hint, t.htmlType, t.options)
    }
    // Without a frame domain, a browser's page domain counts only when there is just one.
    val single = pkg != null && pkg in KNOWN_BROWSERS && domains.map { host(it) }.distinct().size == 1
    return ParsedCard(
      targets,
      anchor.domain ?: page.takeIf { single },
      page,
      insecure = anchor.scheme == "http" || candidates.any { it.domain == page && it.scheme == "http" },
    )
  }

  private fun parseLogin(fields: List<Field>, domains: List<String>, pkg: String?): ParsedStructure? {
    val pwIndex = fields.indexOfFirst { it.password }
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
    cards: MutableList<CardCandidate>,
    relaxed: Boolean,
    inherited: String? = null,
    inheritedScheme: String? = null,
  ) {
    val own = node.webDomain?.takeIf { it.isNotBlank() }
    own?.let { domains.add(it) }
    val domain = own ?: inherited
    val scheme = (if (Build.VERSION.SDK_INT >= 28) node.webScheme else null) ?: inheritedScheme
    classify(node, relaxed, domain)?.let { out.add(it) }
    cardCandidate(node, relaxed, domain, scheme)?.let { cards.add(it) }
    for (i in 0 until node.childCount) walk(node.getChildAt(i), out, domains, cards, relaxed, domain, scheme)
  }

  private fun cardCandidate(
    node: AssistStructure.ViewNode,
    relaxed: Boolean,
    domain: String?,
    scheme: String?,
  ): CardCandidate? {
    val id = node.autofillId ?: return null
    val type = node.autofillType
    if (type != View.AUTOFILL_TYPE_TEXT && type != View.AUTOFILL_TYPE_LIST && type != View.AUTOFILL_TYPE_DATE) {
      return null
    }
    if (!relaxed && (node.visibility != View.VISIBLE || !node.isEnabled)) return null
    val html = node.htmlInfo
    val tag = html?.tag?.lowercase()
    val attrs = HashMap<String, String>()
    html?.attributes?.forEach { attrs[it.first.lowercase()] = it.second }
    val cls = node.inputType and InputType.TYPE_MASK_CLASS
    val variation = node.inputType and InputType.TYPE_MASK_VARIATION
    if (type == View.AUTOFILL_TYPE_TEXT &&
      !(node.className?.contains("EditText") == true || tag == "input" || tag == "textarea" || cls != 0)
    ) return null

    val htmlType = attrs["type"]?.lowercase().orEmpty()
    val text = cls == InputType.TYPE_CLASS_TEXT
    val card = CardNode(
      hints = node.autofillHints?.toList() ?: emptyList(),
      autocomplete = attrs["autocomplete"].orEmpty(),
      names = listOfNotNull(
        node.idEntry, node.hint, attrs["name"], attrs["id"], attrs["placeholder"], attrs["aria-label"],
      ),
      isEmail = htmlType == "email" || (
        text && (
          variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
          )
        ),
      isPassword = htmlType == "password" || (
        text && (
          variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
          )
        ) || (cls == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD),
    )
    val maxLength = (if (Build.VERSION.SDK_INT >= 28) node.maxTextLength else -1)
      .takeIf { it > 0 } ?: attrs["maxlength"]?.toIntOrNull() ?: -1
    val hint = listOfNotNull(attrs["placeholder"], node.hint, attrs["aria-label"]).joinToString(" ").lowercase()
    val options = node.autofillOptions?.map { it.toString() } ?: emptyList()
    // The role is filled in once the whole form is known.
    val target = CardTargetField(id, CardRole.NUMBER, type, maxLength, hint, htmlType, options)
    return CardCandidate(target, card, domain, scheme?.lowercase())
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
