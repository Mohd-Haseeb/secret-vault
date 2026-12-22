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
    /** Keystore + commit() work for save requests runs here, never on the main thread. */
    private val saveExecutor: java.util.concurrent.Executor =
      java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "vault-autofill-save").apply { isDaemon = true }
      }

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
      val loginForm = parsed.passwordId != null || parsed.otpId != null
      // Only when the user copied cards here ("Fill payment cards").
      val card = parsed.card?.takeIf { it.fields.isNotEmpty() }
      val cards = if (card != null) store.listCards() else emptyList()
      if (!loginForm && cards.isEmpty()) return@build null

      val requester = requesterLabel(parsed)
      // Signer lookups (PackageManager) are per package, so do one per request, and only once a
      // credential has matched.
      var certLookup: Pair<Boolean, Set<String>?>? = null
      val acceptableCerts = {
        val c = certLookup ?: (true to parsed.packageName?.let { AppCerts.acceptable(packageManager, it) })
        certLookup = c
        c.second
      }
      val allMatches = if (!loginForm) emptyList() else store.listMeta().filter {
        CredentialMatcher.matches(it, parsed.webDomain, parsed.packageName) &&
          appVerdict(it, parsed, acceptableCerts) != CredentialMatcher.AppVerdict.Rejected
      }
      if (signal.isCanceled) return

      val otpMode = loginForm && parsed.passwordId == null
      // Code-only logins have no password to fill; they only answer 2FA fields.
      val matches = if (otpMode) allMatches.filter { it.hasTotp } else allMatches.filter { it.hasPassword }
      if (otpMode && matches.isEmpty() && cards.isEmpty()) return@build null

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
      var datasets = matches.size
      if (loginForm && !otpMode) {
        datasets += 1
        val searchTitle = "Search Secret Vault…"
        response.addDataset(
          authDataset(
            parsed, requester, null, searchTitle, null, ids, false,
            inlineFor(inline, matches.size, maxInline, searchTitle, null),
          ),
        )
        if (store.offerSave() && !store.isSaveExcluded(parsed.webDomain, parsed.packageName)) {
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
      if (card != null && cards.isNotEmpty()) {
        addCardDatasets(response, card, cards, parsed.packageName, inline, datasets, maxInline)
      }
      if (signal.isCanceled) return
      response.build()
    } catch (_: Exception) {
      null
    } }
    // Outside the try: a throw from onSuccess must not lead to a second onSuccess call.
    callback.onSuccess(built)
  }

  /** One suggestion per card: label and last four digits. Cards aren't tied to a site. */
  private fun addCardDatasets(
    response: FillResponse.Builder,
    card: ParsedCard,
    cards: List<CardMeta>,
    packageName: String?,
    inline: InlineSuggestionsRequest?,
    firstSlot: Int,
    maxInline: Int,
  ) {
    val requester = cardRequester(card, packageName)
    val now = java.util.Calendar.getInstance()
    val year = now.get(java.util.Calendar.YEAR)
    val month = now.get(java.util.Calendar.MONTH) + 1
    var slot = firstSlot
    cards.sortedBy { it.label.lowercase() }.forEach { meta ->
      val fields = card.fields.filter { CardTargets.canFill(it, meta) }
      if (fields.isEmpty()) return@forEach
      val subtitle = CardFormat.describe(meta.last4, meta.expiry, year, month)
      val intent = Intent(this, AutofillAuthActivity::class.java).apply {
        putExtra(AutofillAuthActivity.EXTRA_CARD_ID, meta.id)
        putParcelableArrayListExtra(
          AutofillAuthActivity.EXTRA_CARD_FIELDS, ArrayList(fields.map { CardTargets.toBundle(it) }),
        )
        putExtra(AutofillAuthActivity.EXTRA_CARD_INSECURE, card.insecure)
        putExtra(AutofillAuthActivity.EXTRA_REQUESTER, requester)
      }
      response.addDataset(
        dataset(
          meta.label, subtitle, fields.map { it.id }, intent,
          inlineFor(inline, slot, maxInline, meta.label, subtitle),
        ),
      )
      slot += 1
    }
  }

  /** Who gets the card: the number's frame (and the page it sits in), else the app. */
  private fun cardRequester(card: ParsedCard, pkg: String?): String {
    val domain = card.webDomain ?: return pkg?.let { appLabel(it) } ?: "this app"
    val host = CredentialMatcher.normalizeHost(domain)
    val page = card.pageDomain?.let { CredentialMatcher.normalizeHost(it) }
    val site = if (page == null || page == host) host else "$host (on $page)"
    return if (pkg == null || pkg in StructureParser.KNOWN_BROWSERS) site else "$site in ${appLabel(pkg)}"
  }

  /**
   * Native-app fills are bound to the app's signing certificate once one is stored. Web domains
   * (browsers, WebViews) are unaffected. Legacy entries (no cert) are NeedsRemember: offered,
   * and the auth activity asks the user once.
   */
  private fun appVerdict(
    meta: StoredMeta,
    parsed: ParsedStructure,
    acceptable: () -> Set<String>?,
  ): CredentialMatcher.AppVerdict {
    val pkg = parsed.packageName
    if (parsed.webDomain != null || pkg == null) return CredentialMatcher.AppVerdict.Verified
    val key = CredentialMatcher.normalizePackage(pkg)
    val stored = meta.appCerts[key]
    if (stored.isNullOrEmpty()) return CredentialMatcher.AppVerdict.NeedsRemember
    return CredentialMatcher.appVerdict(stored, acceptable())
  }

  private fun saveInfo(parsed: ParsedStructure): SaveInfo? {
    val pw = parsed.passwordId ?: return null
    var type = SaveInfo.SAVE_DATA_TYPE_PASSWORD
    if (parsed.usernameId != null) type = type or SaveInfo.SAVE_DATA_TYPE_USERNAME
    val b = SaveInfo.Builder(type, arrayOf(pw))
    parsed.usernameId?.let { b.setOptionalIds(arrayOf(it)) }
    if (Build.VERSION.SDK_INT >= 28) b.setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
    // NEGATIVE_BUTTON_STYLE_NEVER is API 30+; below that there is no "Never" action at all.
    if (Build.VERSION.SDK_INT >= 30) {
      neverSender(parsed)?.let { b.setNegativeAction(SaveInfo.NEGATIVE_BUTTON_STYLE_NEVER, it) }
    }
    return b.build()
  }

  /**
   * "Never" button of the save UI: a broadcast to our non-exported receiver carrying only the
   * site or package (never a username or password). Immutable, explicit component; the data
   * URI keeps one PendingIntent per site.
   */
  private fun neverSender(parsed: ParsedStructure): android.content.IntentSender? = try {
    val value = AutofillStore.get(applicationContext).exclusionKey(parsed.webDomain, parsed.packageName)
    if (value == null) null else {
      val intent = Intent(this, NeverSaveReceiver::class.java)
        .setData(Uri.fromParts("vaultnever", value, null))
        .putExtra(NeverSaveReceiver.EXTRA_VALUE, value)
      PendingIntent.getBroadcast(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT).intentSender
    }
  } catch (_: Exception) {
    null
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
    return dataset(title, subtitle, ids, intent, inlinePresentation)
  }

  /** A suggestion that only opens the auth activity: it holds no value itself. */
  @Suppress("DEPRECATION")
  private fun dataset(
    title: String,
    subtitle: String?,
    ids: List<AutofillId>,
    intent: Intent,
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

  /** What a save request led to: saved in place (toast), handed to the app for review, or lost. */
  private sealed class SaveOutcome {
    data class Saved(val updated: Boolean) : SaveOutcome()
    data class Review(val sender: android.content.IntentSender?) : SaveOutcome()
    /** Nothing was persisted (storage failed). */
    object Failed : SaveOutcome()
  }

  override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
    // Keystore and disk work: off the main thread (the callback may be called from any thread).
    saveExecutor.execute {
      // Outside the try: a throw from onSuccess must not lead to a second onSuccess call.
      val outcome = try {
        handleSave(request)
      } catch (_: Throwable) {
        null
      }
      val sender = (outcome as? SaveOutcome.Review)?.sender
      try {
        if (sender != null) callback.onSuccess(sender) else callback.onSuccess()
      } catch (_: Exception) {
      }
      // Saving doesn't take the user out of the app or site they are signing up to: a short
      // confirmation is all they see (like Google Password Manager).
      val text = when (outcome) {
        is SaveOutcome.Saved ->
          if (outcome.updated) R.string.vault_autofill_password_updated else R.string.vault_autofill_password_saved
        SaveOutcome.Failed -> R.string.vault_autofill_save_failed
        else -> null
      }
      if (text != null) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
          try {
            Toast.makeText(applicationContext, text, Toast.LENGTH_SHORT).show()
          } catch (_: Exception) {
          }
        }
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
    if (store.isSaveExcluded(webDomain, pkg)) return null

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

    // A capture with neither a site nor an app can never match anything: review it.
    val trusted = (webDomain != null || pkg != null) &&
      (webDomain == null || pkg == null || pkg in StructureParser.KNOWN_BROWSERS)
    var reviewCerts: List<String>? = null
    if (trusted && pkg != null && webDomain == null) {
      // An app login is saved natively only with the app's signing certs (they bind it to the
      // app), and never when the login it would update is bound to a different signer.
      val certs = AppCerts.current(packageManager, pkg)
      val key = CredentialMatcher.normalizePackage(pkg)
      val rejected = certs != null && store.listMeta().any {
        it.username == user && CredentialMatcher.matches(it, webDomain, pkg) &&
          CredentialMatcher.appVerdict(it.appCerts[key], AppCerts.acceptable(packageManager, pkg)) ==
          CredentialMatcher.AppVerdict.Rejected && !it.appCerts[key].isNullOrEmpty()
      }
      if (certs != null && !rejected) return saveNatively(store, webDomain, pkg, display, user, pass, certs)
      // Review path: carry readable certs (not a mismatching signer's) so the package stays an app.
      if (!rejected) reviewCerts = certs
    } else if (trusted) {
      return saveNatively(store, webDomain, pkg, display, user, pass, null)
    }
    return queueForReview(store, webDomain, pkg, display, user, pass, reviewCerts)
  }

  private fun saveNatively(
    store: AutofillStore, webDomain: String?, pkg: String?, display: String,
    user: String, pass: String, certs: List<String>?,
  ): SaveOutcome? {
    val label = display.replaceFirstChar { it.uppercase() }
    val result = try {
      store.saveCapturedWithPending(
        "secret_${UUID.randomUUID()}", UUID.randomUUID().toString(), label, webDomain, pkg, user, pass, certs, display,
      )
    } catch (_: Exception) {
      AutofillStore.Capture.FAILED
    }
    return when (result) {
      AutofillStore.Capture.SAVED -> SaveOutcome.Saved(updated = false)
      AutofillStore.Capture.UPDATED -> SaveOutcome.Saved(updated = true)
      AutofillStore.Capture.REVIEW -> reviewOutcome()
      AutofillStore.Capture.DISABLED -> null // turned off mid-save: stay silent
      AutofillStore.Capture.FAILED -> SaveOutcome.Failed
    }
  }

  private fun queueForReview(
    store: AutofillStore, webDomain: String?, pkg: String?, display: String, user: String, pass: String,
    certs: List<String>? = null,
  ): SaveOutcome? {
    val appCerts = if (webDomain == null && pkg != null && !certs.isNullOrEmpty()) {
      mapOf(CredentialMatcher.normalizePackage(pkg) to certs)
    } else null
    val queued = store.addPendingSave(
      PendingSave(
        UUID.randomUUID().toString(), user, pass, webDomain, pkg, display, System.currentTimeMillis(),
        appCerts = appCerts,
      ),
    )
    return when {
      queued -> reviewOutcome()
      !store.isEnabled() -> null
      else -> SaveOutcome.Failed
    }
  }

  private fun reviewOutcome(): SaveOutcome {
    if (Build.VERSION.SDK_INT < 28) return SaveOutcome.Review(null)
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return SaveOutcome.Review(null)
    launch.data = Uri.parse("secretvault://pending-save")
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return SaveOutcome.Review(
      PendingIntent.getActivity(
        this, 7001, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      ).intentSender,
    )
  }
}
