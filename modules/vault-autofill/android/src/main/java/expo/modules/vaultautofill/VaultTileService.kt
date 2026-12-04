package expo.modules.vaultautofill

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class VaultTileService : TileService() {
  override fun onStartListening() {
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      updateTile()
    }
  }

  @Suppress("DEPRECATION")
  override fun onClick() {
    val open = {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("secretvault://search"))
        .setPackage(packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        if (Build.VERSION.SDK_INT >= 34) {
          startActivityAndCollapse(
            PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
          )
        } else {
          startActivityAndCollapse(intent)
        }
      } catch (_: Exception) {
      }
    }
    if (isLocked) unlockAndRun(open) else open()
  }
}
