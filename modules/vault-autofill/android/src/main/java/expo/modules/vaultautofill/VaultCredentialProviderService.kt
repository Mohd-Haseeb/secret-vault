package expo.modules.vaultautofill

import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.provider.Action
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePasswordCredentialRequest
import androidx.credentials.provider.BeginCreatePublicKeyCredentialRequest
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPasswordOption
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.PasswordCredentialEntry
import androidx.credentials.provider.ProviderClearCredentialStateRequest
import androidx.credentials.provider.PublicKeyCredentialEntry
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger

/**
 * Credential Manager provider (Android 14+): passkeys and saved passwords in the
 * system sign-in sheet. Offers entries only; the actual secret is released by
 * [CredentialProviderActivity] after device auth. See docs/PASSKEYS.md.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class VaultCredentialProviderService : CredentialProviderService() {
  companion object {
    // Random start: a counter restarting at 1 after process death could reuse a code and let
    // FLAG_UPDATE_CURRENT / CANCEL_CURRENT touch the extras of a still-open sheet's PendingIntent.
    private val requestCodes = AtomicInteger(java.security.SecureRandom().nextInt(1 shl 30) + 10_000)
  }

  private fun ready(store: AutofillStore): Boolean {
    // Mirrors the in-app Autofill switch, and a device without a screen lock can't authenticate.
    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    return store.isEnabled() && km.isDeviceSecure
  }

  // The app's launcher icon on each entry, so the sheet shows where a sign-in comes from.
  private val icon: Icon by lazy { VaultBrandIcon.icon(this) }

  private fun entryIntent(flow: String, id: String?): PendingIntent {
    val i = Intent(this, CredentialProviderActivity::class.java)
      .putExtra(CredentialProviderActivity.EXTRA_FLOW, flow)
      .putExtra(CredentialProviderActivity.EXTRA_ENTRY_ID, id)
    // The system adds the request to this intent, so it must be mutable.
    return PendingIntent.getActivity(
      this, requestCodes.getAndIncrement(), i,
      PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  override fun onBeginGetCredentialRequest(
    request: BeginGetCredentialRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>,
  ) {
    // Built inside the try, delivered outside it: a throw from onResult must not cause a second call.
    val response = try {
      buildGetResponse(request, cancellationSignal)
    } catch (_: Exception) {
      BeginGetCredentialResponse()
    }
    if (response != null) callback.onResult(response)
  }

  /** Null when the request was cancelled (nothing to deliver). */
  private fun buildGetResponse(
    request: BeginGetCredentialRequest,
    cancellationSignal: CancellationSignal,
  ): BeginGetCredentialResponse? {
    val store = AutofillStore.get(applicationContext)
    if (!ready(store)) return BeginGetCredentialResponse()
    val info = request.callingAppInfo ?: return BeginGetCredentialResponse()
    val caller = CredentialCallers.resolve(this, info) ?: return BeginGetCredentialResponse()

    val entries = mutableListOf<CredentialEntry>()
    val actions = mutableListOf<Action>()
    val metas by lazy { store.listMeta() }
    var offerSearchPassword = false
    for (option in request.beginGetCredentialOptions) {
      when (option) {
        is BeginGetPasswordOption -> {
          val host = PasskeyPolicy.passwordHost(caller)
          val usePackage = caller.origin == null
          if (!usePackage && host == null) continue
          offerSearchPassword = true
          metas
            .filter {
              // Code-only logins (2FA only) have no password to offer.
              it.hasPassword && (
                if (usePackage) CredentialMatcher.matches(it, null, caller.packageName) &&
                  AppCerts.allowed(packageManager, it, caller.packageName)
                else CredentialMatcher.matches(it, host, null)
                )
            }
            .forEach { m ->
              entries += PasswordCredentialEntry(
                this,
                m.username.ifEmpty { m.label },
                entryIntent(CredentialProviderActivity.FLOW_GET_PASSWORD, m.id),
                option,
                m.label,
                null,
                icon,
                false,
              )
            }
        }
        is BeginGetPublicKeyCredentialOption -> {
          val req = PasskeyRequests.parseGet(option.requestJson) ?: continue
          store.listPasskeys()
            .filter { PasskeyPolicy.usable(it, req.rpId, caller, req.allowIds) }
            .sortedByDescending { it.lastUsedAt ?: it.createdAt }
            .forEach { p ->
              entries += PublicKeyCredentialEntry(
                this,
                p.userName,
                entryIntent(CredentialProviderActivity.FLOW_GET_PASSKEY, p.id),
                option,
                p.userDisplayName ?: p.rpName ?: p.rpId,
                (p.lastUsedAt ?: p.createdAt).let { Instant.ofEpochMilli(it) },
                icon,
                false,
              )
            }
        }
      }
    }
    if (offerSearchPassword && metas.any { it.hasPassword }) {
      actions += Action(
        "Search Secret Vault…",
        entryIntent(CredentialProviderActivity.FLOW_SEARCH_PASSWORD, null),
        "Pick another saved login",
      )
    }
    if (cancellationSignal.isCanceled) return null
    return BeginGetCredentialResponse(entries, actions)
  }

  override fun onBeginCreateCredentialRequest(
    request: BeginCreateCredentialRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>,
  ) {
    val response = try {
      buildCreateResponse(request, cancellationSignal)
    } catch (_: Exception) {
      BeginCreateCredentialResponse()
    }
    if (response != null) callback.onResult(response)
  }

  /** Null when the request was cancelled (nothing to deliver). */
  private fun buildCreateResponse(
    request: BeginCreateCredentialRequest,
    cancellationSignal: CancellationSignal,
  ): BeginCreateCredentialResponse? {
    val store = AutofillStore.get(applicationContext)
    val none = BeginCreateCredentialResponse()
    if (!ready(store)) return none
    val info = request.callingAppInfo ?: return none
    val caller = CredentialCallers.resolve(this, info) ?: return none
    val account = applicationInfo.loadLabel(packageManager)

    val entry = when (request) {
      is BeginCreatePublicKeyCredentialRequest -> {
        val req = PasskeyRequests.parseCreate(request.requestJson) ?: return none
        if (!req.allowsEs256) return none
        val rpId = (req.rpId ?: caller.origin?.let { PasskeyPolicy.hostOfOrigin(it) })?.lowercase()
          ?: return none
        if (!PasskeyPolicy.rpIdAllowedForCreate(rpId, caller)) return none
        if (caller.origin == null && caller.certSha256 == null) return none
        CreateEntry(
          account,
          entryIntent(CredentialProviderActivity.FLOW_CREATE_PASSKEY, null),
          "Passkey for ${req.userName} on $rpId",
          null, null, null, null, null, false,
        )
      }
      is BeginCreatePasswordCredentialRequest -> {
        if (!store.offerSave()) return none
        val host = PasskeyPolicy.passwordHost(caller)
        if (caller.origin != null && host == null) return none
        // Same derivation as planCreatePassword: no "save" for a site/app the user said Never to.
        val pkg = if (caller.origin == null) caller.packageName else null
        if (store.isSaveExcluded(host, pkg)) return none
        CreateEntry(
          account,
          entryIntent(CredentialProviderActivity.FLOW_CREATE_PASSWORD, null),
          "Save this login to review in the app",
          null, null, null, null, null, false,
        )
      }
      else -> return none
    }
    if (cancellationSignal.isCanceled) return null
    return BeginCreateCredentialResponse(listOf(entry))
  }

  override fun onClearCredentialStateRequest(
    request: ProviderClearCredentialStateRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<Void?, ClearCredentialException>,
  ) {
    callback.onResult(null)
  }
}
