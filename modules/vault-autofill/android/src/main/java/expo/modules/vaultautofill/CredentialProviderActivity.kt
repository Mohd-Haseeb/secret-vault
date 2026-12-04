package expo.modules.vaultautofill

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.credentials.CreatePasswordRequest
import androidx.credentials.CreatePasswordResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PasswordCredential
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.domerrors.DomError
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.NotSupportedError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import androidx.credentials.provider.PendingIntentHandler
import androidx.fragment.app.FragmentActivity
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.util.UUID

/**
 * Runs when the user picks a Secret Vault entry in the system sign-in sheet:
 * device auth, then the passkey signature / password / new passkey is handed back
 * through PendingIntentHandler. Every decision is re-derived from the system's
 * request (not from our own extras) so a spoofed intent can't widen access.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class CredentialProviderActivity : FragmentActivity() {
  companion object {
    const val EXTRA_FLOW = "vault_cp_flow"
    const val EXTRA_ENTRY_ID = "vault_cp_entry_id"
    const val FLOW_GET_PASSKEY = "get_passkey"
    const val FLOW_GET_PASSWORD = "get_password"
    const val FLOW_CREATE_PASSKEY = "create_passkey"
    const val FLOW_CREATE_PASSWORD = "create_password"
  }

  /** What to do once the user is authenticated; built (and validated) in onCreate. */
  private var onAuthenticated: (() -> Unit)? = null
  private lateinit var prompt: BiometricPrompt
  private var isCreate = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)

    val store = AutofillStore.get(this)
    val flow = intent.getStringExtra(EXTRA_FLOW)
    isCreate = flow == FLOW_CREATE_PASSKEY || flow == FLOW_CREATE_PASSWORD
    // Recreated (process death, or a config change we don't handle): the earlier prompt and
    // its result are gone, so never leave an invisible activity behind or reuse an old auth.
    // The user simply picks the entry again.
    if (savedInstanceState != null) return cancelled()

    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (!store.isEnabled()) return fail("Secret Vault autofill is turned off")
    if (!km.isDeviceSecure) {
      Toast.makeText(this, "Set up a screen lock to use Secret Vault passkeys", Toast.LENGTH_LONG).show()
      return fail("No screen lock set")
    }

    val plan = try {
      when (flow) {
        FLOW_GET_PASSKEY -> planGetPasskey(store)
        FLOW_GET_PASSWORD -> planGetPassword(store)
        FLOW_CREATE_PASSKEY -> planCreatePasskey(store)
        FLOW_CREATE_PASSWORD -> planCreatePassword(store)
        else -> null
      }
    } catch (e: Exception) {
      fail("Secret Vault could not read the request")
      null
    } ?: return // the plan already reported its own failure

    onAuthenticated = plan.run
    prompt = createPrompt()
    if (plan.needsAuth) {
      authenticate(plan.subtitle)
    } else {
      try {
        plan.run()
      } catch (e: Exception) {
        fail("Secret Vault could not complete the request")
      }
    }
  }

  /**
   * The hash of a clientDataJSON the caller built itself is only trusted from a privileged
   * browser on the allowlist (it sets the web origin). Any other app could otherwise make
   * us sign a clientDataJSON claiming e.g. "https://bank.com" as its origin, defeating the
   * android:apk-key-hash binding; for those we always build clientDataJSON ourselves.
   */
  private fun trustedClientDataHash(caller: PasskeyCaller, supplied: ByteArray?): ByteArray? =
    if (caller.origin != null) supplied else null

  private class Plan(val subtitle: String, val needsAuth: Boolean = true, val run: () -> Unit)

  // ---- result helpers ----

  private fun fail(message: String, domError: DomError? = null) {
    val result = Intent()
    if (isCreate) {
      val ex: CreateCredentialException =
        if (domError != null && intent.getStringExtra(EXTRA_FLOW) == FLOW_CREATE_PASSKEY) CreatePublicKeyCredentialDomException(domError, message)
        else CreateCredentialUnknownException(message)
      PendingIntentHandler.setCreateCredentialException(result, ex)
    } else {
      val ex: GetCredentialException =
        if (domError != null && intent.getStringExtra(EXTRA_FLOW) == FLOW_GET_PASSKEY) GetPublicKeyCredentialDomException(domError, message)
        else GetCredentialUnknownException(message)
      PendingIntentHandler.setGetCredentialException(result, ex)
    }
    setResult(RESULT_OK, result)
    finish()
  }

  private fun cancelled() {
    val result = Intent()
    if (isCreate) PendingIntentHandler.setCreateCredentialException(result, CreateCredentialCancellationException())
    else PendingIntentHandler.setGetCredentialException(result, GetCredentialCancellationException())
    setResult(RESULT_OK, result)
    finish()
  }

  private fun authenticate(subtitle: String) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Secret Vault")
      .setSubtitle(subtitle)
      .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
      .build()
    prompt.authenticate(info)
  }

  private fun createPrompt() = BiometricPrompt(
    this,
    ContextCompat.getMainExecutor(this),
    object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        val run = onAuthenticated ?: return cancelled()
        onAuthenticated = null // one use
        try {
          run()
        } catch (e: Exception) {
          fail("Secret Vault could not complete the request")
        }
      }

      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
        cancelled()
      }
    },
  )

  private fun appLabel(pkg: String): String = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
  } catch (_: Exception) {
    pkg
  }

  private fun requesterLabel(caller: PasskeyCaller): String =
    caller.origin?.let { PasskeyPolicy.hostOfOrigin(it) ?: PasskeyPolicy.hostOfWebOrigin(it) }
      ?: appLabel(caller.packageName)

  // ---- get passkey ----

  private fun planGetPasskey(store: AutofillStore): Plan? {
    val request = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)
      ?: return failNull("Missing request")
    val caller = CredentialCallers.resolve(this, request.callingAppInfo)
      ?: return failNull("Could not verify the requesting app", NotAllowedError())
    val id = intent.getStringExtra(EXTRA_ENTRY_ID) ?: return failNull("Missing passkey")
    val meta = store.listPasskeys().firstOrNull { it.id == id } ?: return failNull("Passkey not found")

    val option = request.credentialOptions.filterIsInstance<GetPublicKeyCredentialOption>().firstOrNull { o ->
      PasskeyRequests.parseGet(o.requestJson)?.let { PasskeyPolicy.usable(meta, it.rpId, caller, it.allowIds) } == true
    } ?: return failNull("This passkey can't be used here", NotAllowedError())
    val req = PasskeyRequests.parseGet(option.requestJson)!!

    return Plan("Sign in to ${requesterLabel(caller)} as ${meta.userName}") {
      val pkcs8 = store.getPasskeyPrivateKey(meta.id) ?: return@Plan fail("Passkey is unavailable")
      try {
        val authData = WebAuthn.authenticatorData(meta.rpId, WebAuthn.ASSERTION_FLAGS)
        val suppliedHash = trustedClientDataHash(caller, option.clientDataHash)
        val clientDataJson = if (suppliedHash == null) {
          WebAuthn.clientDataJson(
            "webauthn.get", req.challenge,
            caller.origin ?: WebAuthn.androidOrigin(caller.certSha256!!),
            if (caller.origin == null) caller.packageName else null,
          )
        } else null
        val hash = suppliedHash ?: WebAuthn.sha256(clientDataJson!!)
        val signature = WebAuthn.sign(WebAuthn.loadPrivateKey(pkcs8), authData, hash)
        val json = WebAuthn.assertionResponseJson(meta.credentialId, clientDataJson, authData, signature, meta.userHandle)
        val result = Intent()
        PendingIntentHandler.setGetCredentialResponse(result, GetCredentialResponse(PublicKeyCredential(json)))
        store.recordUsage(meta.id)
        setResult(RESULT_OK, result)
        finish()
      } finally {
        pkcs8.fill(0)
      }
    }
  }

  // ---- get password ----

  private fun planGetPassword(store: AutofillStore): Plan? {
    val request = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)
      ?: return failNull("Missing request")
    val caller = CredentialCallers.resolve(this, request.callingAppInfo)
      ?: return failNull("Could not verify the requesting app", NotAllowedError())
    val id = intent.getStringExtra(EXTRA_ENTRY_ID) ?: return failNull("Missing login")
    val meta = store.listMeta().firstOrNull { it.id == id && it.hasPassword }
      ?: return failNull("Login not found")
    val allowed = if (caller.origin != null) {
      CredentialMatcher.matches(meta, PasskeyPolicy.passwordHost(caller), null)
    } else {
      CredentialMatcher.matches(meta, null, caller.packageName) &&
        AppCerts.allowed(packageManager, meta, caller.packageName)
    }
    if (!allowed) return failNull("This login isn't saved for ${requesterLabel(caller)}", NotAllowedError())

    return Plan("Fill ${meta.label} into ${requesterLabel(caller)}") {
      val cred = store.getCredential(id) ?: return@Plan fail("Login is unavailable")
      try {
        val result = Intent()
        PendingIntentHandler.setGetCredentialResponse(
          result,
          GetCredentialResponse(PasswordCredential(cred.meta.username, String(cred.password))),
        )
        store.recordUsage(id)
        setResult(RESULT_OK, result)
        finish()
      } finally {
        cred.password.fill('\u0000')
        cred.totp?.fill('\u0000')
      }
    }
  }

  // ---- create passkey ----

  private fun planCreatePasskey(store: AutofillStore): Plan? {
    val request = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)
      ?: return failNull("Missing request")
    val caller = CredentialCallers.resolve(this, request.callingAppInfo)
      ?: return failNull("Could not verify the requesting app", NotAllowedError())
    val pk = request.callingRequest as? CreatePublicKeyCredentialRequest ?: return failNull("Unsupported request")
    val req = PasskeyRequests.parseCreate(pk.requestJson) ?: return failNull("Invalid passkey request")
    if (!req.allowsEs256) {
      return failNull("Secret Vault only supports ES256 (alg -7) passkeys", NotSupportedError())
    }
    val rpId = (req.rpId ?: caller.origin?.let { PasskeyPolicy.hostOfOrigin(it) })?.lowercase()
      ?: return failNull("Missing relying party id", NotAllowedError())
    if (!PasskeyPolicy.rpIdAllowedForCreate(rpId, caller)) {
      return failNull("${requesterLabel(caller)} can't create a passkey for $rpId", NotAllowedError())
    }
    if (caller.origin == null && caller.certSha256 == null) {
      return failNull("Could not verify the app's signing certificate", NotAllowedError())
    }
    if (store.listPasskeys().any { it.rpId == rpId && B64Url.normalize(it.credentialId) in req.excludeIds }) {
      return failNull("A passkey for this account already exists in Secret Vault", InvalidStateError())
    }

    return Plan("Create a passkey for ${req.userName} on $rpId") {
      val rnd = SecureRandom()
      val credentialId = ByteArray(16).also { rnd.nextBytes(it) }
      val pair = WebAuthn.generateKeyPair()
      val (x, y) = WebAuthn.xy(pair.public as ECPublicKey)
      val attested = WebAuthn.attestedCredentialData(ByteArray(16), credentialId, WebAuthn.coseEs256Key(x, y))
      val authData = WebAuthn.authenticatorData(rpId, WebAuthn.REGISTRATION_FLAGS, 0, attested)
      val attestationObject = WebAuthn.attestationObjectNone(authData)
      val clientDataJson = if (trustedClientDataHash(caller, pk.clientDataHash) == null) {
        WebAuthn.clientDataJson(
          "webauthn.create", req.challenge,
          caller.origin ?: WebAuthn.androidOrigin(caller.certSha256!!),
          if (caller.origin == null) caller.packageName else null,
        )
      } else null
      val credentialIdB64 = B64Url.encode(credentialId)
      val now = System.currentTimeMillis()
      val pkcs8 = pair.private.encoded
      try {
        // Saved before the response goes out, so a passkey the site accepted always exists here.
        store.addPasskey(
          StoredPasskey(
            id = UUID.randomUUID().toString(),
            rpId = rpId,
            rpName = req.rpName,
            userName = req.userName,
            userDisplayName = req.userDisplayName,
            userHandle = B64Url.normalize(req.userId),
            credentialId = credentialIdB64,
            createdAt = now,
            appPackage = if (caller.origin == null) caller.packageName else null,
            appCertSha256 = if (caller.origin == null) caller.certSha256 else null,
            origin = caller.origin,
            synced = false,
          ),
          pkcs8,
        )
      } finally {
        pkcs8.fill(0)
      }
      val json = WebAuthn.registrationResponseJson(
        credentialIdB64, clientDataJson, attestationObject, authData, pair.public.encoded,
      )
      val result = Intent()
      PendingIntentHandler.setCreateCredentialResponse(result, CreatePublicKeyCredentialResponse(json))
      setResult(RESULT_OK, result)
      finish()
    }
  }

  // ---- create password ----

  private fun planCreatePassword(store: AutofillStore): Plan? {
    val request = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)
      ?: return failNull("Missing request")
    val caller = CredentialCallers.resolve(this, request.callingAppInfo)
      ?: return failNull("Could not verify the requesting app", NotAllowedError())
    val pw = request.callingRequest as? CreatePasswordRequest ?: return failNull("Unsupported request")
    if (!store.offerSave() || pw.password.isEmpty()) return failNull("Nothing to save")
    val host = PasskeyPolicy.passwordHost(caller)
    if (caller.origin != null && host == null) return failNull("Unsupported site", NotAllowedError())
    val packageName = if (caller.origin == null) caller.packageName else null
    if (packageName == applicationContext.packageName) return failNull("Nothing to save")

    // Saving only queues a pending save; the app's own "Save this login?" sheet does the rest,
    // so no device auth is needed (nothing is released).
    return Plan("", needsAuth = false) {
      if (!store.hasExactCredential(host, packageName, pw.id, pw.password)) {
        store.addPendingSave(
          PendingSave(
            UUID.randomUUID().toString(), pw.id, pw.password, host, packageName,
            requesterLabel(caller), System.currentTimeMillis(),
          ),
        )
        Toast.makeText(this, "Open Secret Vault to review the saved login", Toast.LENGTH_LONG).show()
      }
      val result = Intent()
      PendingIntentHandler.setCreateCredentialResponse(result, CreatePasswordResponse())
      setResult(RESULT_OK, result)
      finish()
    }
  }

  private fun failNull(message: String, domError: DomError? = null): Plan? {
    fail(message, domError)
    return null
  }
}
