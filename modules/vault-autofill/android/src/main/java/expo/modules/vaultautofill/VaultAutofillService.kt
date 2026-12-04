package expo.modules.vaultautofill

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.content.Intent
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.widget.RemoteViews
import android.widget.Toast
import android.view.autofill.AutofillId
import android.view.inputmethod.InlineSuggestionsRequest
import android.service.autofill.InlinePresentation
import android.service.autofill.SaveInfo
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.autofill.inline.UiVersions
import androidx.autofill.inline.v1.InlineSuggestionUi
import androidx.core.os.BundleCompat
import java.util.UUID
import androidx.annotation.RequiresApi
import java.util.concurrent.atomic.AtomicInteger

@RequiresApi(Build.VERSION_CODES.O)
class VaultAutofillService : AutofillService() {
  companion object {
    private const val STATE_WEB_DOMAIN = "vault_web_domain"
    private const val STATE_PACKAGE = "vault_package"
    private const val STATE_DISPLAY = "vault_display"
    private const val STATE_PASSWORD_ID = "vault_password_id"
    private const val STATE_USERNAME_ID = "vault_username_id"
    // Random start: a counter restarting at 1 after process death could reuse a code and let
    // FLAG_UPDATE_CURRENT / CANCEL_CURRENT touch the extras of a still-open sheet's PendingIntent.
    private val requestCodes = AtomicInteger(java.security.SecureRandom().nextInt(1 shl 30) + 10_000)

  }

  @Suppress("DEPRECATION")
  override fun onFillRequest(request: FillRequest, signal: CancellationSignal, callback: FillCallback) {
    val built: FillResponse? = run build@{ try {
      val store = AutofillStore.get(applicationContext)
      // Autofill switched off in the app: offer nothing, even if Android still has us selected.
      if (!store.isEnabled()) return@build null
      val structure: AssistStructure = request.fillContexts.lastOrNull()?.structure
        ?: return@build null
      val parsed = StructureParser.parse(structure) ?: return@build null
      if (parsed.webDomain == null && parsed.packageName == applicationContext.packageName) {
        return@build null
      }

      val requester = requesterLabel(parsed)
      val allMatches = store.listMeta().filter {
        CredentialMatcher.matches(it, parsed.webDomain, parsed.packageName) &&
          appVerdict(it, parsed) != CredentialMatcher.AppVerdict.Rejected
      }
      if (signal.isCanceled) return

      val otpMode = parsed.passwordId == null
      // Code-only logins have no password to fill; they only answer 2FA fields.
      val matches = if (otpMode) allMatches.filter { it.hasTotp } else allMatches.filter { it.hasPassword }
      if (otpMode && matches.isEmpty()) return@build null

      val inline = if (Build.VERSION.SDK_INT >= 30) request.inlineSuggestionsRequest else null
      val ids = if (otpMode) listOfNotNull(parsed.otpId) else listOfNotNull(parsed.usernameId, parsed.passwordId)
      val maxInline = inline?.maxSuggestionCount ?: 0

      val response = FillResponse.Builder()
      matches.forEachIndexed { i, m ->
        val title = if (otpMode) "2FA code · ${m.label}" else m.label
        val subtitle = m.username.ifEmpty { null }
        response.addDataset(
          authDataset(
            parsed, requester, m.id, title, subtitle, ids, otpMode,
            inlineFor(inline, i, maxInline, title, subtitle),
          ),
        )
      }
      if (!otpMode) {
        val searchTitle = "Search Secret Vault…"
        response.addDataset(
          authDataset(
            parsed, requester, null, searchTitle, null, ids, false,
            inlineFor(inline, matches.size, maxInline, searchTitle, null),
          ),
        )
        if (store.offerSave()) {
          saveInfo(parsed)?.let { response.setSaveInfo(it) }
          response.setClientState(
            Bundle().apply {
              putString(STATE_WEB_DOMAIN, parsed.webDomain)
              putString(STATE_PACKAGE, parsed.packageName)
              putString(STATE_DISPLAY, requester)
              putParcelable(STATE_PASSWORD_ID, parsed.passwordId)
              putParcelable(STATE_USERNAME_ID, parsed.usernameId)
            },
          )
        }
      }
      if (signal.isCanceled) return
      response.build()
    } catch (_: Exception) {
      null
    } }
    // Outside the try: a throw from onSuccess must not lead to a second onSuccess call.
    callback.onSuccess(built)
  }

  /**
   * Native-app fills are bound to the app's signing certificate once one is stored. Web domains
   * (browsers, WebViews) are unaffected. Legacy entries (no cert) are NeedsRemember: offered,
   * and the auth activity asks the user once.
   */
  private fun appVerdict(meta: StoredMeta, parsed: ParsedStructure): CredentialMatcher.AppVerdict {
    val pkg = parsed.packageName
    if (parsed.webDomain != null || pkg == null) return CredentialMatcher.AppVerdict.Verified
    val key = CredentialMatcher.normalizePackage(pkg)
    val stored = meta.appCerts[key]
    if (stored.isNullOrEmpty()) return CredentialMatcher.AppVerdict.NeedsRemember
    return CredentialMatcher.appVerdict(stored, AppCerts.acceptable(packageManager, pkg))
  }

  private fun saveInfo(parsed: ParsedStructure): SaveInfo? {
    val pw = parsed.passwordId ?: return null
    var type = SaveInfo.SAVE_DATA_TYPE_PASSWORD
    if (parsed.usernameId != null) type = type or SaveInfo.SAVE_DATA_TYPE_USERNAME
    val b = SaveInfo.Builder(type, arrayOf(pw))
    parsed.usernameId?.let { b.setOptionalIds(arrayOf(it)) }
    if (Build.VERSION.SDK_INT >= 28) b.setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
    return b.build()
  }

  /** Inline (keyboard chip) presentation for dataset slot [index], or null when not applicable. */
  private fun inlineFor(
    req: InlineSuggestionsRequest?,
    index: Int,
    max: Int,
    title: String,
    subtitle: String?,
  ): InlinePresentation? {
    if (Build.VERSION.SDK_INT < 30 || req == null || index >= max) return null
    return try {
      val specs = req.inlinePresentationSpecs
      if (specs.isEmpty()) return null
      val spec = specs[minOf(index, specs.size - 1)]
      if (!UiVersions.getVersions(spec.style).contains(UiVersions.INLINE_UI_VERSION_1)) return null
      val content = InlineSuggestionUi.newContentBuilder(attributionIntent()).setTitle(title)
      subtitle?.let { content.setSubtitle(it) }
      content.setStartIcon(VaultBrandIcon.icon(this))
      InlinePresentation(content.build().slice, spec, false)
    } catch (_: Throwable) {
      null
    }
  }

  private fun attributionIntent(): PendingIntent {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
      ?: Intent(Settings.ACTION_SETTINGS)
    return PendingIntent.getActivity(
      this, 0, launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
    )
  }

  @Suppress("DEPRECATION")
  private fun authDataset(
    parsed: ParsedStructure,
    requester: String,
    credentialId: String?,
    title: String,
    subtitle: String?,
    ids: List<android.view.autofill.AutofillId>,
    otpMode: Boolean,
    inlinePresentation: InlinePresentation?,
  ): Dataset {
    val views = RemoteViews(packageName, R.layout.vault_autofill_item)
    views.setImageViewResource(R.id.vault_autofill_icon, VaultBrandIcon.resId(this))
    views.setTextViewText(R.id.vault_autofill_title, title)
    if (subtitle != null) {
      views.setTextViewText(R.id.vault_autofill_subtitle, subtitle)
    } else {
      views.setViewVisibility(R.id.vault_autofill_subtitle, android.view.View.GONE)
    }
    val intent = Intent(this, AutofillAuthActivity::class.java).apply {
      putExtra(AutofillAuthActivity.EXTRA_CREDENTIAL_ID, credentialId)
      putExtra(AutofillAuthActivity.EXTRA_USERNAME_ID, parsed.usernameId)
      putExtra(AutofillAuthActivity.EXTRA_PASSWORD_ID, parsed.passwordId)
      putExtra(AutofillAuthActivity.EXTRA_OTP_ID, parsed.otpId)
      putExtra(AutofillAuthActivity.EXTRA_OTP_MODE, otpMode)
      putExtra(AutofillAuthActivity.EXTRA_REQUESTER, requester)
      putExtra(AutofillAuthActivity.EXTRA_WEB_DOMAIN, parsed.webDomain)
      putExtra(AutofillAuthActivity.EXTRA_PACKAGE, parsed.packageName)
    }
    val flags = PendingIntent.FLAG_CANCEL_CURRENT or
      (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
    val sender = PendingIntent.getActivity(this, requestCodes.getAndIncrement(), intent, flags).intentSender
    val b = Dataset.Builder()
    ids.forEach { id -> DatasetFields.setPresentation(b, id, views, inlinePresentation) }
    b.setAuthentication(sender)
    return b.build()
  }

  private fun requesterLabel(p: ParsedStructure): String {
    val pkg = p.packageName
    p.webDomain?.let { domain ->
      val host = CredentialMatcher.normalizeHost(domain)
      // A web domain reported by a non-browser app comes from an embedded WebView, which
      // that app can script. Name the app too, so the auth prompt can't be passed off as
      // the real site.
      return if (pkg == null || pkg in StructureParser.KNOWN_BROWSERS) host else "$host in ${appLabel(pkg)}"
    }
    return pkg?.let { appLabel(it) } ?: "this app"
  }

  private fun appLabel(pkg: String): String = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
  } catch (_: Exception) {
    pkg
  }

  /** What a save request led to: saved in place (toast), or handed to the app for review. */
  private sealed class SaveOutcome {
    data class Saved(val updated: Boolean) : SaveOutcome()
    data class Review(val sender: android.content.IntentSender?) : SaveOutcome()
  }

  override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
    // Outside the try: a throw from onSuccess must not lead to a second onSuccess call.
    val outcome = try {
      handleSave(request)
    } catch (_: Exception) {
      null
    }
    val sender = (outcome as? SaveOutcome.Review)?.sender
    if (sender != null) callback.onSuccess(sender) else callback.onSuccess()
    // Saving doesn't take the user out of the app or site they are signing up to: a short
    // confirmation is all they see (like Google Password Manager).
    if (outcome is SaveOutcome.Saved) {
      val text = if (outcome.updated) R.string.vault_autofill_password_updated else R.string.vault_autofill_password_saved
      try {
        Toast.makeText(applicationContext, text, Toast.LENGTH_SHORT).show()
      } catch (_: Exception) {
      }
    }
  }

  /**
   * Stores the submitted login. From a browser or a native app it is saved at once, natively
   * (fillable immediately) and as a pending save JS copies into the vault on its next run.
   * A web domain reported by a non-browser app (embedded WebView, which that app controls)
   * is not trusted to overwrite a site's login: that capture waits for review in the app.
   */
  private fun handleSave(request: SaveRequest): SaveOutcome? {
    val store = AutofillStore.get(applicationContext)
    if (!store.isEnabled() || !store.offerSave()) return null
    val state = request.clientState
    val webDomain = state?.getString(STATE_WEB_DOMAIN)
    val pkg = state?.getString(STATE_PACKAGE)
    val display = state?.getString(STATE_DISPLAY) ?: pkg ?: webDomain ?: "this app"
    if (webDomain == null && pkg == applicationContext.packageName) return null

    var username: String? = null
    var password: String? = null
    val pwId = state?.let { BundleCompat.getParcelable(it, STATE_PASSWORD_ID, AutofillId::class.java) }
    val userId = state?.let { BundleCompat.getParcelable(it, STATE_USERNAME_ID, AutofillId::class.java) }
    // Newest context first; the last one holds the submitted values.
    for (ctx in request.fillContexts.reversed()) {
      val structure = ctx.structure
      val values = StructureParser.textValues(structure)
      var pw = pwId
      var user = userId
      if (pw == null || values[pw] == null) {
        val parsed = StructureParser.parse(structure, relaxed = true)
        pw = parsed?.passwordId
        user = parsed?.usernameId
      }
      val pwValue = pw?.let { values[it] }
      if (!pwValue.isNullOrEmpty()) {
        password = pwValue
        username = user?.let { values[it] } ?: ""
        break
      }
    }
    val pass = password
    if (pass.isNullOrEmpty()) return null
    val user = username ?: ""

    if (store.hasExactCredential(webDomain, pkg, user, pass)) return null

    val trusted = webDomain == null || pkg == null || pkg in StructureParser.KNOWN_BROWSERS
    if (trusted) {
      val label = display.replaceFirstChar { it.uppercase() }
      val saved = try {
        store.saveCaptured("secret_${UUID.randomUUID()}", label, webDomain, pkg, user, pass)
      } catch (_: Exception) {
        null // Native write failed: the pending save below still brings it into the vault.
      }
      store.addPendingSave(
        PendingSave(
          UUID.randomUUID().toString(), user, pass, webDomain, pkg, display, System.currentTimeMillis(),
          targetId = saved?.first ?: "secret_${UUID.randomUUID()}",
        ),
      )
      return SaveOutcome.Saved(updated = saved?.second == true)
    }

    store.addPendingSave(
      PendingSave(UUID.randomUUID().toString(), user, pass, webDomain, pkg, display, System.currentTimeMillis()),
    )
    if (Build.VERSION.SDK_INT < 28) return SaveOutcome.Review(null)
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launch.data = Uri.parse("secretvault://pending-save")
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return SaveOutcome.Review(
      PendingIntent.getActivity(
        this, 7001, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      ).intentSender,
    )
  }
}
