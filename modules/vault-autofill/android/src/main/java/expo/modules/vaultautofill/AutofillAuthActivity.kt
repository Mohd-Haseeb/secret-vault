package expo.modules.vaultautofill

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.autofill.Dataset
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.fragment.app.FragmentActivity

class AutofillAuthActivity : FragmentActivity() {
  companion object {
    const val EXTRA_CREDENTIAL_ID = "vault_credential_id"
    const val EXTRA_USERNAME_ID = "vault_username_id"
    const val EXTRA_PASSWORD_ID = "vault_password_id"
    const val EXTRA_OTP_ID = "vault_otp_id"
    const val EXTRA_OTP_MODE = "vault_otp_mode"
    const val EXTRA_REQUESTER = "vault_requester"
    const val EXTRA_WEB_DOMAIN = "vault_web_domain"
    const val EXTRA_PACKAGE = "vault_package"
    const val EXTRA_CARD_ID = "vault_card_id"
    const val EXTRA_CARD_FIELDS = "vault_card_fields"
    const val EXTRA_CARD_INSECURE = "vault_card_insecure"
  }

  private var credentialId: String? = null
  private var usernameId: AutofillId? = null
  private var passwordId: AutofillId? = null
  private var otpId: AutofillId? = null
  private var otpMode = false
  private var requester: String = "this app"
  private var webDomain: String? = null
  private var requesterPackage: String? = null
  /** Set when a payment card, not a login, was picked. */
  private var cardId: String? = null
  private var cardFields: List<CardTargetField> = emptyList()
  private var picker: AlertDialog? = null
  /** Set once device auth succeeded in this activity instance. Never saved: a recreated activity re-prompts. */
  private var authenticated = false
  private lateinit var authenticator: VaultAuthenticator

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)

    credentialId = intent.getStringExtra(EXTRA_CREDENTIAL_ID)
    usernameId = IntentCompat.getParcelableExtra(intent, EXTRA_USERNAME_ID, AutofillId::class.java)
    passwordId = IntentCompat.getParcelableExtra(intent, EXTRA_PASSWORD_ID, AutofillId::class.java)
    otpId = IntentCompat.getParcelableExtra(intent, EXTRA_OTP_ID, AutofillId::class.java)
    otpMode = intent.getBooleanExtra(EXTRA_OTP_MODE, false)
    requester = intent.getStringExtra(EXTRA_REQUESTER) ?: "this app"
    webDomain = intent.getStringExtra(EXTRA_WEB_DOMAIN)
    requesterPackage = intent.getStringExtra(EXTRA_PACKAGE)
    cardId = intent.getStringExtra(EXTRA_CARD_ID)
    if (cardId != null) {
      cardFields = IntentCompat.getParcelableArrayListExtra(intent, EXTRA_CARD_FIELDS, Bundle::class.java)
        ?.mapNotNull { CardTargets.fromBundle(it) } ?: emptyList()
    }

    // Recreated (process death, or a config change we don't handle): whatever was on screen
    // (prompt, login list, "Remember this app?") is gone, and an earlier auth must not be
    // reused. Finish instead of leaving an invisible activity; the user taps the entry again.
    if (savedInstanceState != null) return cancel()

    val nothingToFill = when {
      cardId != null -> cardFields.isEmpty()
      otpMode -> otpId == null || credentialId == null
      else -> passwordId == null
    }
    if (nothingToFill) return cancel()

    // A dataset built before autofill was switched off (or before a failed wipe) fills nothing.
    if (!AutofillStore.get(this).isEnabled()) return cancel()

    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (!km.isDeviceSecure) {
      Toast.makeText(this, "Set up a screen lock to use Secret Vault autofill", Toast.LENGTH_LONG).show()
      return cancel()
    }
    authenticator = VaultAuthenticator(this, ::onAuthenticated, ::cancel)
    authenticate()
  }

  private fun cancel() {
    setResult(RESULT_CANCELED)
    finish()
  }

  private fun authenticate() {
    cardId?.let { id ->
      val card = cardMeta(id) ?: return cancel()
      return authenticator.start("Fill ${card.label} •••• ${card.last4} into $requester")
    }
    val label = credentialId?.let { AutofillStore.get(this).listMeta().firstOrNull { m -> m.id == it }?.label }
    val subtitle = if (otpMode) "Fill 2FA code for ${label ?: "login"} into $requester"
    else if (credentialId != null) "Fill ${label ?: "login"} into $requester"
    else "Choose a login for $requester"

    authenticator.start(subtitle)
  }

  private fun onAuthenticated() {
    authenticated = true
    if (!AutofillStore.get(this).isEnabled()) return cancel()
    cardId?.let { return fillCardOrWarn(it) }
    val id = credentialId ?: return showPicker()
    val meta = AutofillStore.get(this).listMeta()
      .firstOrNull { it.id == id && (otpMode || it.hasPassword) }
      ?: return cancel()
    // Re-checked here: the dataset was built before the entry was edited or the app replaced.
    if (!matchesRequester(meta)) return cancel()
    fillOrRemember(meta)
  }

  private fun cardMeta(id: String): CardMeta? = AutofillStore.get(this).listCards().firstOrNull { it.id == id }

  /** On a plain-http page, card details can be read on the way: ask first. */
  private fun fillCardOrWarn(id: String) {
    if (!intent.getBooleanExtra(EXTRA_CARD_INSECURE, false)) return fillCardAndFinish(id)
    picker = AlertDialog.Builder(this, R.style.SecretVault_AlertDialog)
      .setTitle("This page isn’t secure")
      .setMessage(
        "$requester doesn’t use HTTPS, so others on the way could read your card details. " +
          "Only continue if you trust it.",
      )
      .setPositiveButton("Fill anyway") { _, _ -> fillCardAndFinish(id) }
      .setNegativeButton("Cancel") { _, _ -> cancel() }
      .setOnCancelListener { cancel() }
      .show()
      .also {
        it.getButton(AlertDialog.BUTTON_POSITIVE)
          ?.setTextColor(ContextCompat.getColor(this, R.color.secret_vault_dialog_danger))
      }
  }

  private fun fillCardAndFinish(id: String) {
    // Only ever reached from a successful prompt in this activity instance.
    if (!authenticated) return cancel()
    val store = AutofillStore.get(this)
    val card = cardMeta(id) ?: return cancel()
    val secret = store.getCardSecret(id) ?: return cancel()
    try {
      val b = Dataset.Builder()
      var filled = 0
      cardFields.forEach { field ->
        CardTargets.value(field, card, secret)?.let {
          DatasetFields.setValue(b, field.id, it)
          filled += 1
        }
      }
      if (filled == 0) return cancel()
      setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, b.build()))
      store.recordUsage(id)
    } finally {
      secret.wipe()
    }
    finish()
  }

  private val isAppRequest: Boolean get() = webDomain == null && requesterPackage != null

  private fun verdictFor(meta: StoredMeta): CredentialMatcher.AppVerdict {
    val pkg = requesterPackage
    if (!isAppRequest || pkg == null) return CredentialMatcher.AppVerdict.Verified
    val stored = meta.appCerts[CredentialMatcher.normalizePackage(pkg)]
    if (stored.isNullOrEmpty()) return CredentialMatcher.AppVerdict.NeedsRemember
    return CredentialMatcher.appVerdict(stored, AppCerts.acceptable(packageManager, pkg))
  }

  /** Saved for this site/app; for an app with a stored cert, also signed by that cert. */
  private fun matchesRequester(meta: StoredMeta): Boolean =
    CredentialMatcher.matches(meta, webDomain, requesterPackage) &&
      verdictFor(meta) != CredentialMatcher.AppVerdict.Rejected

  /**
   * Trust on first use: a login matched to an app by package name alone is bound to the app's
   * signing certificate once the user confirms (after device auth, before anything is filled).
   */
  private fun fillOrRemember(meta: StoredMeta) {
    val pkg = requesterPackage
    if (pkg == null || verdictFor(meta) != CredentialMatcher.AppVerdict.NeedsRemember) {
      return fillAndFinish(meta.id)
    }
    // Signers unreadable (app not visible to us): behave as before, nothing to remember.
    val certs = AppCerts.current(packageManager, pkg) ?: return fillAndFinish(meta.id)
    picker = AlertDialog.Builder(this, R.style.SecretVault_AlertDialog)
      .setTitle("Remember this app?")
      .setMessage(
        "Secret Vault will only fill ${meta.label} into $requester ($pkg) from now on, " +
          "and only while it is signed by the same developer.",
      )
      .setPositiveButton("Remember and fill") { _, _ ->
        AutofillStore.get(this).rememberApp(meta.id, pkg, certs)
        fillAndFinish(meta.id)
      }
      .setNegativeButton("Cancel") { _, _ -> cancel() }
      .setOnCancelListener { cancel() }
      .show()
  }

  private fun showPicker() {
    // Password fills only: code-only logins have no password.
    val metas = AutofillStore.get(this).listMeta().filter { it.hasPassword }
    if (metas.isEmpty()) {
      Toast.makeText(this, "No logins saved in Secret Vault", Toast.LENGTH_LONG).show()
      return cancel()
    }
    // Logins saved for this site or app first, then the rest alphabetically.
    val sorted = metas.sortedWith(
      compareByDescending<StoredMeta> { matchesRequester(it) }.thenBy { it.label.lowercase() },
    )
    val items = sorted.map { if (it.username.isNotEmpty()) "${it.label} — ${it.username}" else it.label }
    picker = AlertDialog.Builder(this, R.style.SecretVault_AlertDialog)
      .setTitle("Choose a login")
      .setItems(items.toTypedArray()) { _, which -> confirmAndFill(sorted[which]) }
      .setOnCancelListener { cancel() }
      .show()
  }

  /**
   * Filling a login into a site or app it isn't saved for is how phishing
   * pages get passwords, so that case asks first.
   */
  private fun confirmAndFill(meta: StoredMeta) {
    if (matchesRequester(meta)) return fillOrRemember(meta)
    if (CredentialMatcher.matches(meta, webDomain, requesterPackage)) {
      // Saved for this package but signed by a different certificate: never fill, even on request.
      Toast.makeText(this, "This app isn't signed by the developer you saved ${meta.label} for", Toast.LENGTH_LONG).show()
      return cancel()
    }
    picker = AlertDialog.Builder(this, R.style.SecretVault_AlertDialog)
      .setTitle("Fill ${meta.label} into $requester?")
      .setMessage(
        "This login isn't saved for $requester. If you didn't expect to sign in here, " +
          "it may be a fake page. Only continue if you trust it.",
      )
      .setPositiveButton("Fill anyway") { _, _ -> fillAndFinish(meta.id) }
      .setNegativeButton("Cancel") { _, _ -> cancel() }
      .setOnCancelListener { cancel() }
      .show()
      .also {
        // The risky choice reads as a warning, not as the primary action.
        it.getButton(AlertDialog.BUTTON_POSITIVE)
          ?.setTextColor(ContextCompat.getColor(this, R.color.secret_vault_dialog_danger))
      }
  }

  private fun fillAndFinish(id: String) {
    // Only ever reached from a successful prompt in this activity instance.
    if (!authenticated) return cancel()
    val store = AutofillStore.get(this)
    val cred = store.getCredential(id) ?: return cancel()
    var code: String? = null
    try {
      val b = Dataset.Builder()
      if (otpMode) {
        val uri = cred.totp ?: return cancel()
        code = Totp.codeFor(String(uri)) ?: return cancel()
        DatasetFields.setValue(b, otpId!!, AutofillValue.forText(code))
      } else {
        usernameId?.let { DatasetFields.setValue(b, it, AutofillValue.forText(cred.meta.username)) }
        DatasetFields.setValue(b, passwordId!!, AutofillValue.forText(String(cred.password)))
      }
      val result = Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, b.build())
      setResult(RESULT_OK, result)
      store.recordUsage(id)
      if (!otpMode && cred.totp != null && store.copyTotpAfterFill()) {
        code = Totp.codeFor(String(cred.totp))
      }
    } finally {
      cred.password.fill('\u0000')
      cred.totp?.fill('\u0000')
    }
    val totpCode = code
    if (totpCode == null || otpMode) return finish()
    // Android 10+ only lets the focused app use the clipboard. Right after the
    // biometric prompt closes this translucent activity may not have window
    // focus yet, and the copy would be silently dropped; wait for focus.
    if (hasWindowFocus()) return copyTotpAndFinish(totpCode)
    pendingTotp = totpCode
    window.decorView.postDelayed({ if (pendingTotp != null) { pendingTotp = null; finish() } }, 1_000L)
  }

  private var pendingTotp: String? = null

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    val c = pendingTotp
    if (hasFocus && c != null) {
      pendingTotp = null
      copyTotpAndFinish(c)
    }
  }

  private fun copyTotpAndFinish(code: String) {
    try {
      SensitiveClipboard.copy(this, code, 60_000L)
      if (SensitiveClipboard.holds(this, code)) {
        Toast.makeText(this, "2FA code copied", Toast.LENGTH_SHORT).show()
      }
    } catch (_: Exception) {
    }
    finish()
  }

  override fun onDestroy() {
    pendingTotp = null
    if (::authenticator.isInitialized) authenticator.dismiss()
    picker?.dismiss()
    picker = null
    super.onDestroy()
  }
}
