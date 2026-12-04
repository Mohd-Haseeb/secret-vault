package expo.modules.vaultautofill

import android.content.Context
import android.graphics.BlendMode
import android.graphics.drawable.Icon
import android.os.Build

/**
 * The app's own launcher icon for system UI that shows our suggestions (autofill dropdown,
 * keyboard chips, the Credential Manager sign-in sheet), so users can tell which app a
 * suggestion comes from, as with Google Password Manager.
 *
 * Passed by resource id, never as a bitmap: the other process loads it from our package
 * like a launcher does (adaptive icons get the device's mask), and a FillResponse stays small.
 */
internal object VaultBrandIcon {
  /** Launcher icon resource, or the plain key glyph if the app has none. */
  fun resId(context: Context): Int =
    context.applicationInfo.icon.takeIf { it != 0 } ?: R.drawable.vault_inline_icon

  /**
   * Icon for keyboard chips and sign-in sheet entries. Keyboards (Gboard) tint chip start
   * icons, which turns a full-colour icon into a solid blob; BlendMode.DST ignores the tint
   * and keeps the icon's own colours.
   */
  fun icon(context: Context): Icon {
    val icon = Icon.createWithResource(context, resId(context))
    if (Build.VERSION.SDK_INT >= 29) icon.setTintBlendMode(BlendMode.DST)
    return icon
  }
}
