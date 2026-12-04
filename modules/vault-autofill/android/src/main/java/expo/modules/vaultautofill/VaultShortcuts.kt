package expo.modules.vaultautofill

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

/** Dynamic launcher shortcuts. Intents are pinned to our own package so dev and prod never cross. */
object VaultShortcuts {
  private class Def(val id: String, val label: String, val uri: String, val icon: Int)

  private val defs = listOf(
    Def("vault_search", "Search vault", "secretvault://search", R.drawable.vault_ic_shortcut_search),
    Def("vault_new_login", "New login", "secretvault://new/login", R.drawable.vault_ic_shortcut_add),
    Def("vault_generate", "Generate password", "secretvault://generate", R.drawable.vault_ic_shortcut_key),
  )

  fun publishIfNeeded(context: Context) {
    try {
      val existing = ShortcutManagerCompat.getDynamicShortcuts(context).map { it.id }.toSet()
      if (existing.containsAll(defs.map { it.id })) return
      val shortcuts = defs.map { d ->
        ShortcutInfoCompat.Builder(context, d.id)
          .setShortLabel(d.label)
          .setLongLabel(d.label)
          .setIcon(IconCompat.createWithResource(context, d.icon))
          .setIntent(
            Intent(Intent.ACTION_VIEW, Uri.parse(d.uri)).setPackage(context.packageName),
          )
          .build()
      }
      ShortcutManagerCompat.addDynamicShortcuts(context, shortcuts)
    } catch (_: Exception) {
      // Shortcuts are a convenience only.
    }
  }
}
