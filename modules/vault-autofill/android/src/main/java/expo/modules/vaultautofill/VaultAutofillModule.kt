package expo.modules.vaultautofill

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.autofill.AutofillManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.atomic.AtomicReference

class VaultAutofillModule : Module() {
  /** Set on the module queue, taken on the main thread (activity result): guarded by [wifiLock]. */
  private var pendingWifiPromise: Promise? = null
  private val wifiLock = Any()

  /** Swaps in [next] and returns the previous pending promise, atomically. */
  private fun swapWifiPromise(next: Promise?): Promise? = synchronized(wifiLock) {
    val prev = pendingWifiPromise
    pendingWifiPromise = next
    prev
  }

  private class PendingSave(val source: File, val promise: Promise)

  /** Set on the module queue, taken on the main thread (activity result). */
  private val pendingSave = AtomicReference<PendingSave?>(null)

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable")

  private fun parse(raw: Map<String, Any?>): CredentialInput? {
    val id = raw["id"] as? String ?: return null
    if (id.isEmpty()) return null
    val sites = (raw["websites"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
    return CredentialInput(
      id = id,
      label = raw["label"] as? String ?: "",
      username = raw["username"] as? String ?: "",
      password = raw["password"] as? String ?: "",
      websites = sites,
      totp = (raw["totp"] as? String)?.takeIf { it.isNotBlank() },
      appCerts = parseAppCerts(raw["appCerts"], sites),
    )
  }

  private fun parseAppCerts(raw: Any?, sites: List<String>): Map<String, List<String>> {
    val map = raw as? Map<*, *> ?: return emptyMap()
    val parsed = LinkedHashMap<String, List<String>>()
    for ((k, v) in map) {
      val pkg = k as? String ?: continue
      parsed[pkg] = (v as? List<*>)?.mapNotNull { it as? String } ?: continue
    }
    return CredentialMatcher.sanitizeAppCerts(parsed, sites.map { it.trim().lowercase() })
  }

  private fun parseCard(raw: Map<String, Any?>): CardInput? {
    fun str(key: String) = raw[key] as? String ?: ""
    val id = str("id").ifEmpty { return null }
    return CardInput(id, str("label"), str("number"), str("holder"), str("expiry"), str("cvv"), str("revision"))
  }

  private fun parsePasskey(raw: Map<String, Any?>): PasskeyWithKey? {
    fun str(k: String) = (raw[k] as? String)?.takeIf { it.isNotEmpty() }
    val id = str("id") ?: return null
    val rpId = str("rpId") ?: return null
    val userHandle = str("userHandle") ?: return null
    val credentialId = str("credentialId") ?: return null
    val pkcs8 = try {
      android.util.Base64.decode(str("privateKey") ?: return null, android.util.Base64.DEFAULT)
    } catch (_: Exception) {
      return null
    }
    // Reject anything that is not a usable EC key rather than store a passkey that can never sign.
    try {
      WebAuthn.loadPrivateKey(pkcs8)
    } catch (_: Exception) {
      return null
    }
    val meta = StoredPasskey(
      id = id,
      rpId = rpId,
      rpName = str("rpName"),
      userName = raw["userName"] as? String ?: "",
      userDisplayName = str("userDisplayName"),
      userHandle = userHandle,
      credentialId = credentialId,
      createdAt = (raw["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis(),
      lastUsedAt = (raw["lastUsedAt"] as? Number)?.toLong(),
      appPackage = str("appPackage"),
      appCertSha256 = str("appCertSha256"),
      origin = str("origin"),
      synced = true,
    )
    return PasskeyWithKey(meta, pkcs8)
  }

  private fun passkeyToMap(p: PasskeyWithKey): Map<String, Any?> {
    val m = p.meta
    return mapOf(
      "id" to m.id,
      "rpId" to m.rpId,
      "rpName" to m.rpName,
      "userName" to m.userName,
      "userDisplayName" to m.userDisplayName,
      "userHandle" to m.userHandle,
      "credentialId" to m.credentialId,
      "privateKey" to android.util.Base64.encodeToString(p.pkcs8, android.util.Base64.NO_WRAP),
      "createdAt" to m.createdAt.toDouble(),
      "lastUsedAt" to m.lastUsedAt?.toDouble(),
      "appPackage" to m.appPackage,
      "appCertSha256" to m.appCertSha256,
      "origin" to m.origin,
    )
  }

  /** By name: the service class only exists to load on API 34+. */
  private fun providerComponent() =
    ComponentName(context.packageName, "expo.modules.vaultautofill.VaultCredentialProviderService")

  override fun definition() = ModuleDefinition {
    Name("VaultAutofill")

    OnCreate {
      appContext.reactContext?.let { ctx ->
        Thread { VaultShortcuts.publishIfNeeded(ctx.applicationContext) }.start()
      }
    }

    Function("isSupported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.O }

    // For the vault password's waits: keeps counting while the phone sleeps (clock.ts).
    Function("elapsedRealtimeMs") { SystemClock.elapsedRealtime().toDouble() }

    Function("canAddWifiNetwork") { WifiJoin.isSupported() }

    AsyncFunction("addWifiNetwork") { network: Map<String, Any?>, promise: Promise ->
      val activity = appContext.currentActivity
      val intent = WifiJoin.buildIntent(
        ssid = network["ssid"] as? String ?: "",
        password = network["password"] as? String ?: "",
        security = network["security"] as? String ?: "WPA",
        hidden = network["hidden"] as? Boolean ?: false,
      )
      if (activity == null || intent == null) {
        promise.resolve("unsupported")
        return@AsyncFunction
      }
      // One dialog at a time; a second tap while it's open just reports "cancelled".
      swapWifiPromise(promise)?.resolve("cancelled")
      try {
        activity.startActivityForResult(intent, WifiJoin.REQUEST_CODE)
      } catch (e: Exception) {
        // Only resolve if a result handler hasn't already taken it.
        val mine = synchronized(wifiLock) {
          if (pendingWifiPromise === promise) { pendingWifiPromise = null; true } else false
        }
        if (mine) promise.resolve("unsupported")
      }
    }

    // Saves a file from the app's cache where the user picks (SaveCopy.kt).
    AsyncFunction("saveCopy") { uri: String, name: String, mimeType: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve("unsupported")
        return@AsyncFunction
      }
      val source = SaveCopy.sourceFile(context.cacheDir, Uri.parse(uri).path)
      if (source == null) {
        promise.resolve("failed")
        return@AsyncFunction
      }
      val pending = PendingSave(source, promise)
      pendingSave.getAndSet(pending)?.promise?.resolve("cancelled")
      try {
        activity.startActivityForResult(SaveCopy.buildIntent(name, mimeType), SaveCopy.REQUEST_CODE)
      } catch (_: Exception) {
        // No app handles the save dialog.
        if (pendingSave.compareAndSet(pending, null)) promise.resolve("unsupported")
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == SaveCopy.REQUEST_CODE) {
        val pending = pendingSave.getAndSet(null) ?: return@OnActivityResult
        val target = payload.data?.data?.takeIf { payload.resultCode == Activity.RESULT_OK }
        if (target == null) {
          pending.promise.resolve("cancelled")
          return@OnActivityResult
        }
        val ctx = context.applicationContext
        Thread { pending.promise.resolve(SaveCopy.save(ctx, pending.source, target)) }.start()
        return@OnActivityResult
      }
      if (payload.requestCode != WifiJoin.REQUEST_CODE) return@OnActivityResult
      val promise = swapWifiPromise(null) ?: return@OnActivityResult
      promise.resolve(WifiJoin.parseResult(payload.resultCode, payload.data))
    }

    AsyncFunction("isServiceSelected") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@AsyncFunction false
      val afm = context.getSystemService(AutofillManager::class.java)
      afm?.hasEnabledAutofillServices() ?: false
    }

    AsyncFunction("openSettings") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@AsyncFunction false
      val ctx: Context = appContext.currentActivity ?: context
      fun launch(i: Intent): Boolean = try {
        if (ctx !is android.app.Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
        true
      } catch (_: Exception) {
        false
      }
      launch(
        Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${context.packageName}")),
      ) || launch(Intent(Settings.ACTION_SETTINGS))
    }

    // Stop being the system autofill service (Android then has no service
    // until the user picks one). Apps can't select another app's service;
    // only the user can, in the system picker.
    AsyncFunction("disableService") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@AsyncFunction false
      val afm = context.getSystemService(AutofillManager::class.java) ?: return@AsyncFunction false
      if (!afm.hasEnabledAutofillServices()) return@AsyncFunction true
      try {
        afm.disableAutofillServices()
      } catch (_: Exception) {
        return@AsyncFunction false
      }
      !afm.hasEnabledAutofillServices()
    }

    // Switch away from Secret Vault (e.g. back to Google). Android 14+ has the
    // "Passwords, passkeys & autofill" screen with a "Preferred service" picker.
    // Older versions only expose the picker via REQUEST_SET_AUTOFILL_SERVICE,
    // which returns immediately while we are the selected service, so we
    // release the selection first; Android then shows the full list.
    AsyncFunction("openServicePicker") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@AsyncFunction false
      val ctx: Context = appContext.currentActivity ?: context
      fun launch(i: Intent): Boolean = try {
        if (ctx !is android.app.Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
        true
      } catch (_: Exception) {
        false
      }
      if (Build.VERSION.SDK_INT >= 34 && launch(Intent("android.settings.CREDENTIAL_PROVIDER"))) {
        return@AsyncFunction true
      }
      val afm = context.getSystemService(AutofillManager::class.java)
      if (afm?.hasEnabledAutofillServices() == true) afm.disableAutofillServices()
      launch(
        Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${context.packageName}")),
      ) || launch(Intent(Settings.ACTION_SETTINGS))
    }

    // Chrome 135+ only forwards forms to Android autofill when the user picks
    // "Autofill using another service" in Chrome. Each channel reports that
    // through a content provider: 1 = on, 0 = off, no provider = older Chrome.
    AsyncFunction("getBrowserAutofillModes") {
      val pm = context.packageManager
      BrowserAutofill.CHANNELS.mapNotNull { (pkg, name) ->
        val installed = try {
          pm.getPackageInfo(pkg, 0)
          true
        } catch (_: Exception) {
          false
        }
        if (!installed) return@mapNotNull null
        mapOf("packageName" to pkg, "name" to name, "mode" to BrowserAutofill.readMode(context, pkg))
      }
    }

    AsyncFunction("openBrowserAutofillSettings") { packageName: String ->
      val ctx: Context = appContext.currentActivity ?: context
      val intent = Intent(Intent.ACTION_APPLICATION_PREFERENCES).apply {
        addCategory(Intent.CATEGORY_DEFAULT)
        addCategory(Intent.CATEGORY_APP_BROWSER)
        addCategory(Intent.CATEGORY_PREFERENCE)
        setPackage(packageName)
        if (ctx !is android.app.Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      try {
        ctx.startActivity(intent)
        true
      } catch (_: Exception) {
        false
      }
    }

    AsyncFunction("replaceAll") { credentials: List<Map<String, Any?>> ->
      AutofillStore.get(context).replaceAll(credentials.mapNotNull { parse(it) })
    }

    AsyncFunction("upsert") { credential: Map<String, Any?> ->
      parse(credential)?.let { AutofillStore.get(context).upsert(it) }
      Unit
    }

    AsyncFunction("upsertMany") { credentials: List<Map<String, Any?>> ->
      AutofillStore.get(context).upsertMany(credentials.mapNotNull { parse(it) })
    }

    AsyncFunction("remove") { id: String ->
      AutofillStore.get(context).remove(id)
    }

    AsyncFunction("clear") {
      AutofillStore.get(context).clear()
    }

    // ---- payment cards (autofill only; never the PIN) ----

    AsyncFunction("replaceCards") { cards: List<Map<String, Any?>> ->
      AutofillStore.get(context).replaceCards(cards.mapNotNull { parseCard(it) })
    }

    AsyncFunction("upsertCard") { card: Map<String, Any?> ->
      parseCard(card)?.let { AutofillStore.get(context).upsertCard(it) }
      Unit
    }

    AsyncFunction("removeCard") { id: String ->
      AutofillStore.get(context).removeCard(id)
    }

    AsyncFunction("clearCards") {
      AutofillStore.get(context).clearCards()
    }

    // Ids and revisions only; rejects on a read failure.
    AsyncFunction("listCards") {
      AutofillStore.get(context).listCardsStrict().map { mapOf("id" to it.id, "revision" to it.revision) }
    }

    // ---- Credential Manager provider (passkeys + passwords, Android 14+) ----

    Function("isCredentialProviderSupported") { Build.VERSION.SDK_INT >= 34 }

    AsyncFunction("isCredentialProviderEnabled") {
      if (Build.VERSION.SDK_INT < 34) return@AsyncFunction false
      val cn = providerComponent()
      // CredentialManager#isEnabledCredentialProviderService is not public API; try it, then
      // the secure setting the system keeps the enabled providers in. Unknown means false.
      try {
        val cm = context.getSystemService(Context.CREDENTIAL_SERVICE)
        if (cm != null) {
          val m = cm.javaClass.getMethod("isEnabledCredentialProviderService", ComponentName::class.java)
          (m.invoke(cm, cn) as? Boolean)?.let { return@AsyncFunction it }
        }
      } catch (_: Throwable) {
      }
      try {
        listOf("credential_service", "credential_service_primary").any { key ->
          val v = Settings.Secure.getString(context.contentResolver, key) ?: return@any false
          v.split(':').any { it == cn.flattenToString() || it == cn.flattenToShortString() }
        }
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("openCredentialProviderSettings") {
      if (Build.VERSION.SDK_INT < 34) return@AsyncFunction false
      val ctx: Context = appContext.currentActivity ?: context
      fun launch(i: Intent): Boolean = try {
        if (ctx !is android.app.Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
        true
      } catch (_: Exception) {
        false
      }
      launch(Intent("android.settings.CREDENTIAL_PROVIDER", Uri.parse("package:${context.packageName}"))) ||
        launch(Intent("android.settings.CREDENTIAL_PROVIDER")) ||
        launch(Intent(Settings.ACTION_SETTINGS))
    }

    // Two-step so a crash between the calls loses nothing: read, store in the vault, then mark.
    AsyncFunction("getUnsyncedPasskeys") {
      AutofillStore.get(context).unsyncedPasskeys().map { passkeyToMap(it) }
    }

    AsyncFunction("markPasskeysSynced") { ids: List<String> ->
      AutofillStore.get(context).markPasskeysSynced(ids.toSet())
    }

    AsyncFunction("upsertPasskeys") { passkeys: List<Map<String, Any?>> ->
      AutofillStore.get(context).upsertPasskeys(passkeys.mapNotNull { parsePasskey(it) })
    }

    AsyncFunction("removePasskey") { id: String ->
      AutofillStore.get(context).removePasskey(id)
    }

    // ---- expiry reminders (only times cross over; the notification text is fixed) ----

    AsyncFunction("scheduleReminders") { times: List<Double> ->
      Reminders.schedule(context.applicationContext, times.map { it.toLong() })
    }

    AsyncFunction("cancelReminders") {
      Reminders.cancel(context.applicationContext)
    }

    AsyncFunction("getNotificationPermission") {
      Reminders.permission(context.applicationContext)
    }

    AsyncFunction("copySensitive") { text: String, clearAfterMs: Double, promise: Promise ->
      val ctx = context
      Handler(Looper.getMainLooper()).post {
        try {
          SensitiveClipboard.copy(ctx, text, clearAfterMs.toLong())
          promise.resolve(true)
        } catch (e: Exception) {
          promise.resolve(false)
        }
      }
    }

    AsyncFunction("clearSensitive") { promise: Promise ->
      val ctx = context
      Handler(Looper.getMainLooper()).post {
        try {
          promise.resolve(SensitiveClipboard.clearNow(ctx))
        } catch (e: Exception) {
          promise.resolve(false)
        }
      }
    }

    AsyncFunction("setOptions") { options: Map<String, Any?> ->
      AutofillStore.get(context).setOptions(
        copyTotp = options["copyTotpAfterFill"] as? Boolean ?: true,
        offerSave = options["offerSave"] as? Boolean ?: true,
        enabled = options["enabled"] as? Boolean,
      )
    }

    // Null turns the vault password off for autofill. Rejects when it can't be stored.
    AsyncFunction("setVaultGate") { verifier: Map<String, Any?>?, biometrics: String ->
      val gate = VaultGate.get(context)
      if (verifier == null) {
        gate.clear()
      } else {
        fun bytes(key: String) =
          android.util.Base64.decode(verifier[key] as String, android.util.Base64.DEFAULT)
        gate.set(
          GateVerifier(bytes("salt"), (verifier["iterations"] as Number).toInt(), bytes("hash")),
          biometrics,
        )
      }
    }

    AsyncFunction("getPendingSaves") {
      AutofillStore.get(context).getPendingSaves().map { p ->
        mapOf(
          "id" to p.id,
          "username" to p.username,
          "password" to p.password,
          "webDomain" to p.webDomain,
          "packageName" to p.packageName,
          "displayName" to p.displayName,
          "createdAt" to p.createdAt.toDouble(),
          "targetId" to p.targetId,
          "appCerts" to p.appCerts,
        )
      }
    }

    // Strict: a store read failure rejects (nothing is swallowed into "empty").
    AsyncFunction("listPendingSaves") {
      AutofillStore.get(context).listPendingSaves().map { p ->
        mapOf(
          "id" to p.id,
          "username" to p.username,
          "webDomain" to p.webDomain,
          "packageName" to p.packageName,
          "displayName" to p.displayName,
          "createdAt" to p.createdAt.toDouble(),
          "targetId" to p.targetId,
          "appCerts" to p.appCerts,
        )
      }
    }

    AsyncFunction("getPendingSavePassword") { id: String ->
      AutofillStore.get(context).getPendingSavePassword(id)
    }

    AsyncFunction("getSaveExclusions") {
      AutofillStore.get(context).saveExclusions()
    }

    AsyncFunction("addSaveExclusion") { value: String ->
      AutofillStore.get(context).addSaveExclusion(value)
    }

    AsyncFunction("removeSaveExclusion") { value: String ->
      AutofillStore.get(context).removeSaveExclusion(value)
    }

    AsyncFunction("discardPendingSave") { id: String ->
      AutofillStore.get(context).discardPendingSave(id)
    }

    AsyncFunction("listLaunchableApps") {
      val pm = context.packageManager
      val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      @Suppress("DEPRECATION")
      pm.queryIntentActivities(intent, 0)
        .mapNotNull { ri ->
          val pkg = ri.activityInfo?.packageName ?: return@mapNotNull null
          if (pkg == context.packageName) return@mapNotNull null
          pkg to (try { ri.loadLabel(pm).toString() } catch (_: Exception) { pkg })
        }
        .distinctBy { it.first }
        .sortedBy { it.second.lowercase() }
        .map { mapOf("packageName" to it.first, "label" to it.second) }
    }

    AsyncFunction("getAppSigningCertHashes") { packageName: String ->
      AppCerts.current(context.packageManager, packageName.trim()) ?: emptyList<String>()
    }

    AsyncFunction("consumeVerifiedAppEvents") {
      AutofillStore.get(context).consumeVerifiedApps().map {
        mapOf(
          "id" to it.id,
          "packageName" to it.packageName,
          "certs" to it.certs,
          "at" to it.at.toDouble(),
        )
      }
    }

    AsyncFunction("consumeUsageEvents") {
      AutofillStore.get(context).consumeUsage().map { mapOf("id" to it.id, "at" to it.at.toDouble()) }
    }

    AsyncFunction("deriveKeyPbkdf2") { password: String, saltBase64: String, iterations: Int, promise: Promise ->
      // Off the main thread; 600k+ iterations take a noticeable fraction of a second.
      Thread {
        var pw: ByteArray? = null
        try {
          if (iterations < 1) throw IllegalArgumentException("iterations")
          pw = password.toByteArray(Charsets.UTF_8)
          val salt = android.util.Base64.decode(saltBase64, android.util.Base64.DEFAULT)
          val key = Pbkdf2.deriveSha256(pw, salt, iterations, 32)
          promise.resolve(android.util.Base64.encodeToString(key, android.util.Base64.NO_WRAP))
          key.fill(0)
        } catch (e: Exception) {
          promise.reject("ERR_PBKDF2", "PBKDF2 failed", e)
        } finally {
          pw?.fill(0)
        }
      }.start()
    }

    AsyncFunction("deriveKeyArgon2id") { password: String, saltBase64: String, t: Int, m: Int, p: Int, promise: Promise ->
      // Off the main thread: t=3, m=64 MiB takes about a second and allocates m KiB.
      Thread {
        var pw: ByteArray? = null
        try {
          pw = password.toByteArray(Charsets.UTF_8)
          val salt = android.util.Base64.decode(saltBase64, android.util.Base64.DEFAULT)
          val key = Argon2id.derive(pw, salt, t, m, p, 32)
          promise.resolve(android.util.Base64.encodeToString(key, android.util.Base64.NO_WRAP))
          key.fill(0)
        } catch (e: OutOfMemoryError) {
          // JS falls back to its own implementation; nothing else is affected.
          promise.reject("ERR_ARGON2", "Argon2id ran out of memory", null)
        } catch (e: Exception) {
          promise.reject("ERR_ARGON2", "Argon2id failed", e)
        } finally {
          pw?.fill(0)
        }
      }.start()
    }
  }
}
