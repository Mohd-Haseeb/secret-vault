package expo.modules.vaultautofill

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.TypedValue
import android.view.ContextThemeWrapper
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlin.math.ceil

/**
 * "Is this the owner?" for the fill and sign-in activities.
 *
 * No vault password: the phone's biometrics or screen lock, as always. With one
 * (docs/VAULT_PASSWORD.md): biometrics bound to the fingerprints enrolled when they were turned
 * on, else the vault password. The phone's PIN is never accepted then.
 *
 * Exactly one of [onAuthenticated] / [onCancelled] is called per [start], on the main thread.
 */
internal class VaultAuthenticator(
  private val activity: FragmentActivity,
  private val onAuthenticated: () -> Unit,
  private val onCancelled: () -> Unit,
) {
  private val gate = VaultGate.get(activity)
  private val main = Handler(Looper.getMainLooper())
  private var dialog: AlertDialog? = null
  private var finished = false

  fun start(subtitle: String) {
    if (!gate.isOn()) return promptDevice(subtitle)
    val cipher = gate.biometricCipher()
    val strong = BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG) ==
      BiometricManager.BIOMETRIC_SUCCESS
    if (cipher != null && strong) promptBiometric(subtitle, BiometricPrompt.CryptoObject(cipher))
    else askPassword(subtitle)
  }

  /** Call from onDestroy. */
  fun dismiss() {
    finished = true
    main.removeCallbacksAndMessages(null)
    dialog?.dismiss()
    dialog = null
  }

  private fun finish(ok: Boolean) {
    if (finished) return
    finished = true
    if (ok) onAuthenticated() else onCancelled()
  }

  private fun promptDevice(subtitle: String) {
    val allowed = if (Build.VERSION.SDK_INT >= 30) BIOMETRIC_STRONG or DEVICE_CREDENTIAL
    else BIOMETRIC_WEAK or DEVICE_CREDENTIAL
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Secret Vault")
      .setSubtitle(subtitle)
      .setAllowedAuthenticators(allowed)
      .build()
    BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(true)
        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = finish(false)
      },
    ).authenticate(info)
  }

  private fun promptBiometric(subtitle: String, crypto: BiometricPrompt.CryptoObject) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Secret Vault")
      .setSubtitle(subtitle)
      .setAllowedAuthenticators(BIOMETRIC_STRONG)
      .setNegativeButtonText("Use vault password")
      .build()
    BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          // The Keystore only runs this if a trusted fingerprint or face really unlocked the key.
          val proven = try {
            result.cryptoObject?.cipher?.doFinal(ByteArray(16)) != null
          } catch (_: Exception) {
            false
          }
          if (proven) finish(true) else askPassword(subtitle)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          when (errorCode) {
            BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_CANCELED -> finish(false)
            // "Use vault password", too many failed scans, sensor trouble.
            else -> askPassword(subtitle)
          }
        }
      },
    ).authenticate(info, crypto)
  }

  private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density + 0.5f).toInt()

  private fun askPassword(subtitle: String) {
    if (finished || activity.isFinishing || activity.isDestroyed) return
    val ctx = ContextThemeWrapper(activity, R.style.SecretVault_AlertDialog)
    val textColor = ContextCompat.getColor(activity, R.color.secret_vault_dialog_text)
    val dangerColor = ContextCompat.getColor(activity, R.color.secret_vault_dialog_danger)
    val field = EditText(ctx).apply {
      hint = "Vault password"
      contentDescription = "Vault password"
      setSingleLine(true)
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
      setTextColor(textColor)
      setHintTextColor(ContextCompat.getColor(activity, R.color.secret_vault_dialog_text_muted))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      minHeight = dp(48)
      if (Build.VERSION.SDK_INT >= 26) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
    }
    val message = TextView(ctx).apply {
      setTextColor(dangerColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setPadding(dp(4), dp(8), dp(4), 0)
      visibility = View.GONE
      accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    val content = LinearLayout(ctx).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20), dp(8), dp(20), 0)
      addView(field)
      addView(message)
    }
    val shown = AlertDialog.Builder(activity, R.style.SecretVault_AlertDialog)
      .setTitle("Enter your vault password")
      .setMessage(subtitle)
      .setView(content)
      .setPositiveButton("Continue", null) // set below: a wrong password must not close the dialog
      .setNegativeButton("Cancel") { _, _ -> finish(false) }
      .setOnCancelListener { finish(false) }
      .create()
    dialog = shown
    shown.window?.apply {
      setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
      setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
    }
    shown.show()
    val button = shown.getButton(AlertDialog.BUTTON_POSITIVE)

    fun fail(result: VaultGate.Check) {
      val waitMs = result.waitMs
      message.visibility = View.VISIBLE
      if (waitMs <= 0) {
        // The app sends its copy again on every launch, which repairs an unreadable one here.
        message.text = if (result.unchecked) {
          "Couldn’t check your vault password. Open Secret Vault, then try again."
        } else {
          "That password isn’t right. Try again."
        }
        button.isEnabled = true
        field.requestFocus()
        return
      }
      val seconds = ceil(waitMs / 1000.0).toLong()
      message.text = if (seconds >= 60) {
        "Too many wrong tries. Try again in ${ceil(seconds / 60.0).toLong()} min."
      } else {
        "Too many wrong tries. Try again in $seconds s."
      }
      button.isEnabled = false
      main.postDelayed({ message.visibility = View.GONE; button.isEnabled = true }, waitMs)
    }

    fun submit() {
      val typed = field.text.toString()
      if (typed.isEmpty() || !button.isEnabled) return
      button.isEnabled = false
      field.text.clear()
      Thread {
        val result = try {
          gate.check(typed)
        } catch (_: Exception) {
          VaultGate.Check(false, 0L, unchecked = true)
        }
        main.post {
          if (finished) return@post
          if (result.ok) {
            shown.setOnCancelListener(null)
            shown.dismiss()
            dialog = null
            finish(true)
          } else {
            fail(result)
          }
        }
      }.start()
    }

    button.setOnClickListener { submit() }
    field.setOnEditorActionListener { _, action, _ ->
      if (action == EditorInfo.IME_ACTION_DONE) submit()
      true
    }
    field.requestFocus()
  }
}
